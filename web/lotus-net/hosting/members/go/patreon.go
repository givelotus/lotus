package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/013_patreon_link.sql
var patreonLinkMigration string

const patreonLinkSchemaProbe = `
	SELECT state_digest, account_id, created_at, expires_at FROM citizens.patreon_oauth_states LIMIT 0;
	SELECT account_id, patreon_user_id, patron_status, tier_id, tier_title, entitled_cents, show_title, linked_at, synced_at FROM citizens.patreon_links LIMIT 0
`

const (
	patreonStatusPath     = "/api/member/patreon"
	patreonConnectPath    = "/api/member/patreon/connect"
	patreonCallbackPath   = "/api/member/patreon/callback"
	patreonTitlePath      = "/api/member/patreon/title"
	patreonDisconnectPath = "/api/member/patreon/disconnect"

	defaultPatreonAuthorizeURL = "https://www.patreon.com/oauth2/authorize"
	defaultPatreonTokenURL     = "https://www.patreon.com/api/oauth2/token"
	defaultPatreonIdentityURL  = "https://www.patreon.com/api/oauth2/v2/identity"
	patreonStateLifetime       = 10 * time.Minute
)

type patreonOAuthConfig struct {
	clientID     string
	clientSecret string
	campaignID   string
	redirectURI  string
	authorizeURL string
	tokenURL     string
	identityURL  string
	httpClient   *http.Client
}

type patreonStatusResponse struct {
	Configured    bool    `json:"configured"`
	Linked        bool    `json:"linked"`
	PatronStatus  string  `json:"patronStatus,omitempty"`
	TierTitle     *string `json:"tierTitle,omitempty"`
	EntitledCents int     `json:"entitledCents,omitempty"`
	ShowTitle     bool    `json:"showTitle,omitempty"`
	CardTitle     string  `json:"cardTitle,omitempty"`
	SyncedAt      string  `json:"syncedAt,omitempty"`
}

func patreonOAuthFromEnvironment(origin string) (*patreonOAuthConfig, error) {
	clientID := strings.TrimSpace(os.Getenv("LOTUS_PATREON_CLIENT_ID"))
	clientSecret := strings.TrimSpace(os.Getenv("LOTUS_PATREON_CLIENT_SECRET"))
	campaignID := strings.TrimSpace(os.Getenv("LOTUS_PATREON_CAMPAIGN_ID"))

	if clientID == "" && clientSecret == "" && campaignID == "" {
		return nil, nil
	}
	if clientID == "" || clientSecret == "" || campaignID == "" {
		return nil, errors.New("Patreon OAuth requires LOTUS_PATREON_CLIENT_ID, LOTUS_PATREON_CLIENT_SECRET, and LOTUS_PATREON_CAMPAIGN_ID")
	}
	for _, r := range campaignID {
		if r < '0' || r > '9' {
			return nil, errors.New("LOTUS_PATREON_CAMPAIGN_ID must be numeric")
		}
	}
	return &patreonOAuthConfig{
		clientID:     clientID,
		clientSecret: clientSecret,
		campaignID:   campaignID,
		redirectURI:  strings.TrimRight(origin, "/") + patreonCallbackPath,
		authorizeURL: defaultPatreonAuthorizeURL,
		tokenURL:     defaultPatreonTokenURL,
		identityURL:  defaultPatreonIdentityURL,
		httpClient:   &http.Client{Timeout: 8 * time.Second},
	}, nil
}

func runPatreonMigration(ctx context.Context) error {
	config, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize the Patreon migration pool")
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, patreonLinkMigration); err != nil {
		return errors.New("Citizens Patreon schema migration failed")
	}
	return nil
}

func (s *signup) patreonSchemaReady(ctx context.Context) bool {
	_, err := s.pool.Exec(ctx, patreonLinkSchemaProbe)
	return err == nil
}

func (s *signup) registerPatreon(mux *http.ServeMux, cfg *patreonOAuthConfig) {
	mux.HandleFunc("GET "+patreonStatusPath, s.protect("GET", func(w http.ResponseWriter, r *http.Request) {
		s.patreonStatus(w, r, cfg)
	}))
	mux.HandleFunc("POST "+patreonConnectPath, s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		s.patreonConnect(w, r, cfg)
	}))
	mux.HandleFunc("GET "+patreonCallbackPath, s.protect("GET", func(w http.ResponseWriter, r *http.Request) {
		s.patreonCallback(w, r, cfg)
	}))
	mux.HandleFunc("POST "+patreonTitlePath, s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		s.patreonToggleTitle(w, r, cfg)
	}))
	mux.HandleFunc("POST "+patreonDisconnectPath, s.protect("POST", func(w http.ResponseWriter, r *http.Request) {
		s.patreonDisconnect(w, r, cfg)
	}))
}

func (s *signup) verifiedAccountID(r *http.Request) (string, bool, error) {
	digest, ok := s.sessionDigest(r)
	if !ok {
		return "", false, nil
	}
	var accountID string
	err := s.pool.QueryRow(r.Context(), `
		SELECT a.id::text
		FROM citizens.sessions s JOIN citizens.accounts a ON a.id = s.account_id
		WHERE s.token_digest = $1 AND s.expires_at > statement_timestamp() AND a.email_verified_at IS NOT NULL
	`, digest[:]).Scan(&accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return accountID, true, nil
}

func (s *signup) loadPatreonStatus(ctx context.Context, accountID string, configured bool) (patreonStatusResponse, error) {
	resp := patreonStatusResponse{Configured: configured}
	if !configured || !s.patreonSchemaReady(ctx) {
		resp.Configured = false
		return resp, nil
	}
	var patronStatus string
	var tierTitle pgtype.Text
	var entitledCents int
	var showTitle bool
	var syncedAt time.Time
	err := s.pool.QueryRow(ctx, `
		SELECT patron_status, tier_title, entitled_cents, show_title, synced_at
		FROM citizens.patreon_links
		WHERE account_id = $1::text::uuid
	`, accountID).Scan(&patronStatus, &tierTitle, &entitledCents, &showTitle, &syncedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return resp, nil
	}
	if err != nil {
		return resp, err
	}
	resp.Linked = true
	resp.PatronStatus = patronStatus
	resp.EntitledCents = entitledCents
	resp.ShowTitle = showTitle
	resp.SyncedAt = syncedAt.UTC().Format(time.RFC3339)
	if tierTitle.Valid {
		t := tierTitle.String
		resp.TierTitle = &t
		if showTitle && patronStatus == "active_patron" {
			resp.CardTitle = t
		}
	}
	return resp, nil
}

func (s *signup) patreonStatus(w http.ResponseWriter, r *http.Request, cfg *patreonOAuthConfig) {
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	if !ok {
		memberUnauthorized(w)
		return
	}
	resp, err := s.loadPatreonStatus(r.Context(), accountID, cfg != nil)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	authJSON(w, http.StatusOK, resp)
}

func (s *signup) patreonConnect(w http.ResponseWriter, r *http.Request, cfg *patreonOAuthConfig) {
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	if !ok {
		memberUnauthorized(w)
		return
	}
	if cfg == nil {
		authError(w, http.StatusServiceUnavailable, "Patreon tier sync is not configured.")
		return
	}

	var rawState [32]byte
	if _, err := rand.Read(rawState[:]); err != nil {
		sessionUnavailable(w)
		return
	}
	stateToken := tokenEncoding.EncodeToString(rawState[:])
	stateDigest := sha256.Sum256([]byte(stateToken))

	err = pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(r.Context(), `
			DELETE FROM citizens.patreon_oauth_states
			WHERE account_id = $1::text::uuid OR expires_at <= statement_timestamp()
		`, accountID); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(), `
			INSERT INTO citizens.patreon_oauth_states (state_digest, account_id, expires_at)
			VALUES ($1, $2::text::uuid, statement_timestamp() + ($3 * interval '1 second'))
		`, stateDigest[:], accountID, int(patreonStateLifetime.Seconds()))
		return err
	})
	if err != nil {
		sessionUnavailable(w)
		return
	}

	params := url.Values{
		"response_type": {"code"},
		"client_id":     {cfg.clientID},
		"redirect_uri":  {cfg.redirectURI},
		"scope":         {"identity identity.memberships"},
		"state":         {stateToken},
	}
	authJSON(w, http.StatusOK, map[string]string{
		"authorizeUrl": cfg.authorizeURL + "?" + params.Encode(),
	})
}

func (s *signup) patreonRedirect(w http.ResponseWriter, r *http.Request, status string) {
	target := strings.TrimRight(s.origin.String(), "/") + "/citizens/?patreon=" + url.QueryEscape(status) + "#membership"
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, target, http.StatusSeeOther)
}

func (s *signup) patreonCallback(w http.ResponseWriter, r *http.Request, cfg *patreonOAuthConfig) {
	if cfg == nil {
		s.patreonRedirect(w, r, "unavailable")
		return
	}
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil || !ok {
		s.patreonRedirect(w, r, "auth_required")
		return
	}
	q := r.URL.Query()
	if q.Get("error") != "" {
		s.patreonRedirect(w, r, "cancelled")
		return
	}
	code := strings.TrimSpace(q.Get("code"))
	state := strings.TrimSpace(q.Get("state"))
	if code == "" || state == "" || len(code) > 512 || len(state) > 256 {
		s.patreonRedirect(w, r, "error")
		return
	}

	stateDigest := sha256.Sum256([]byte(state))
	var consumedAccount string
	err = s.pool.QueryRow(r.Context(), `
		DELETE FROM citizens.patreon_oauth_states
		WHERE state_digest = $1 AND account_id = $2::text::uuid AND expires_at > statement_timestamp()
		RETURNING account_id::text
	`, stateDigest[:], accountID).Scan(&consumedAccount)
	if err != nil {
		s.patreonRedirect(w, r, "error")
		return
	}

	accessToken, err := cfg.exchangeCode(r.Context(), code)
	if err != nil {
		s.patreonRedirect(w, r, "error")
		return
	}

	identity, err := cfg.fetchMembership(r.Context(), accessToken)
	if err != nil {
		s.patreonRedirect(w, r, "error")
		return
	}

	var tierID, tierTitle any
	if identity.tierID != "" {
		tierID = identity.tierID
	}
	if identity.tierTitle != "" {
		tierTitle = identity.tierTitle
	}
	_, err = s.pool.Exec(r.Context(), `
		INSERT INTO citizens.patreon_links (
			account_id, patreon_user_id, patron_status, tier_id, tier_title, entitled_cents, synced_at
		)
		VALUES ($1::text::uuid, $2, $3, $4, $5, $6, statement_timestamp())
		ON CONFLICT (account_id) DO UPDATE SET
			patreon_user_id = EXCLUDED.patreon_user_id,
			patron_status = EXCLUDED.patron_status,
			tier_id = EXCLUDED.tier_id,
			tier_title = EXCLUDED.tier_title,
			entitled_cents = EXCLUDED.entitled_cents,
			synced_at = statement_timestamp()
	`, accountID, identity.userID, identity.patronStatus, tierID, tierTitle, identity.entitledCents)
	if err != nil {
		s.patreonRedirect(w, r, "error")
		return
	}
	s.patreonRedirect(w, r, "linked")
}

func (s *signup) patreonToggleTitle(w http.ResponseWriter, r *http.Request, cfg *patreonOAuthConfig) {
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	if !ok {
		memberUnauthorized(w)
		return
	}
	if cfg == nil {
		authError(w, http.StatusServiceUnavailable, "Patreon tier sync is not configured.")
		return
	}
	var body struct {
		ShowTitle *bool `json:"showTitle"`
	}
	if !readSignupJSON(w, r, &body) || body.ShowTitle == nil {
		authError(w, http.StatusBadRequest, "Provide showTitle as true or false.")
		return
	}
	tag, err := s.pool.Exec(r.Context(), `
		UPDATE citizens.patreon_links
		SET show_title = $2
		WHERE account_id = $1::text::uuid
	`, accountID, *body.ShowTitle)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	if tag.RowsAffected() == 0 {
		authError(w, http.StatusNotFound, "Connect your Patreon account first.")
		return
	}
	resp, err := s.loadPatreonStatus(r.Context(), accountID, true)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	authJSON(w, http.StatusOK, resp)
}

func (s *signup) patreonDisconnect(w http.ResponseWriter, r *http.Request, cfg *patreonOAuthConfig) {
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	if !ok {
		memberUnauthorized(w)
		return
	}
	_, err = s.pool.Exec(r.Context(), `
		DELETE FROM citizens.patreon_links WHERE account_id = $1::text::uuid
	`, accountID)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	authJSON(w, http.StatusOK, patreonStatusResponse{Configured: cfg != nil, Linked: false})
}

type patreonMembershipSummary struct {
	userID        string
	patronStatus  string
	tierID        string
	tierTitle     string
	entitledCents int
}

func (c *patreonOAuthConfig) exchangeCode(ctx context.Context, code string) (string, error) {
	form := url.Values{
		"code":          {code},
		"grant_type":    {"authorization_code"},
		"client_id":     {c.clientID},
		"client_secret": {c.clientSecret},
		"redirect_uri":  {c.redirectURI},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	res, err := c.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("patreon token exchange failed: status %d", res.StatusCode)
	}
	var payload struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&payload); err != nil {
		return "", err
	}
	if strings.TrimSpace(payload.AccessToken) == "" {
		return "", errors.New("patreon token exchange returned empty access token")
	}
	return payload.AccessToken, nil
}

func (c *patreonOAuthConfig) fetchMembership(ctx context.Context, accessToken string) (patreonMembershipSummary, error) {
	endpoint := c.identityURL + "?include=memberships,memberships.campaign,memberships.currently_entitled_tiers" +
		"&fields%5Bmember%5D=patron_status,currently_entitled_amount_cents" +
		"&fields%5Btier%5D=title,amount_cents"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return patreonMembershipSummary{}, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Accept", "application/json")
	res, err := c.httpClient.Do(req)
	if err != nil {
		return patreonMembershipSummary{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return patreonMembershipSummary{}, fmt.Errorf("patreon identity lookup failed: status %d", res.StatusCode)
	}
	var payload struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
		Included []struct {
			Type       string `json:"type"`
			ID         string `json:"id"`
			Attributes struct {
				PatronStatus               *string `json:"patron_status"`
				CurrentlyEntitledAmountCnt int     `json:"currently_entitled_amount_cents"`
				Title                      string  `json:"title"`
				AmountCents                int     `json:"amount_cents"`
			} `json:"attributes"`
			Relationships struct {
				Campaign struct {
					Data *struct {
						ID string `json:"id"`
					} `json:"data"`
				} `json:"campaign"`
				CurrentlyEntitledTiers struct {
					Data []struct {
						ID string `json:"id"`
					} `json:"data"`
				} `json:"currently_entitled_tiers"`
			} `json:"relationships"`
		} `json:"included"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&payload); err != nil {
		return patreonMembershipSummary{}, err
	}
	if strings.TrimSpace(payload.Data.ID) == "" {
		return patreonMembershipSummary{}, errors.New("patreon identity missing user id")
	}

	type tierInfo struct {
		title       string
		amountCents int
	}
	tiers := make(map[string]tierInfo)
	for _, item := range payload.Included {
		if item.Type == "tier" {
			tiers[item.ID] = tierInfo{
				title:       strings.TrimSpace(item.Attributes.Title),
				amountCents: item.Attributes.AmountCents,
			}
		}
	}

	summary := patreonMembershipSummary{
		userID:       strings.TrimSpace(payload.Data.ID),
		patronStatus: "none",
	}
	for _, item := range payload.Included {
		if item.Type != "member" {
			continue
		}
		if item.Relationships.Campaign.Data == nil || item.Relationships.Campaign.Data.ID != c.campaignID {
			continue
		}
		if item.Attributes.PatronStatus != nil {
			switch *item.Attributes.PatronStatus {
			case "active_patron", "declined_patron", "former_patron":
				summary.patronStatus = *item.Attributes.PatronStatus
			}
		}
		if item.Attributes.CurrentlyEntitledAmountCnt > 0 {
			summary.entitledCents = item.Attributes.CurrentlyEntitledAmountCnt
		}
		bestCents := -1
		for _, ref := range item.Relationships.CurrentlyEntitledTiers.Data {
			if info, ok := tiers[ref.ID]; ok && info.title != "" && info.amountCents >= bestCents {
				bestCents = info.amountCents
				summary.tierID = ref.ID
				summary.tierTitle = info.title
			}
		}
		break
	}
	return summary, nil
}
