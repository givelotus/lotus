package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/015_card_orders.sql
var cardOrdersMigration string

const cardOrdersSchemaProbe = `
	SELECT id, account_id, tier_id, edition, pack_size, status, created_at, next_eligible_at
	FROM citizens.card_orders LIMIT 0
`

const memberCardOrdersPath = "/api/member/card-orders"

type cardPackAllowance struct {
	TierID       string
	PackSize     int
	CooldownDays int
}

func resolveCardPackAllowance(tierTitle string, entitledCents int) (cardPackAllowance, bool) {
	lower := strings.ToLower(strings.TrimSpace(tierTitle))
	switch {
	case strings.Contains(lower, "benefactor") || strings.Contains(lower, "founder") || strings.Contains(lower, "sovereign") || entitledCents >= 10000:
		return cardPackAllowance{TierID: "benefactor", PackSize: 100, CooldownDays: 60}, true
	case strings.Contains(lower, "patron") || entitledCents >= 5000:
		return cardPackAllowance{TierID: "patron", PackSize: 100, CooldownDays: 90}, true
	case strings.Contains(lower, "steward") || strings.Contains(lower, "contributor") || entitledCents >= 1500:
		return cardPackAllowance{TierID: "steward", PackSize: 50, CooldownDays: 180}, true
	default:
		return cardPackAllowance{}, false
	}
}

type cardOrderRequest struct {
	Edition       string `json:"edition"`
	DisplayName   string `json:"displayName"`
	CardCity      string `json:"cardCity"`
	RecipientName string `json:"recipientName"`
	AddressLine1  string `json:"addressLine1"`
	AddressLine2  string `json:"addressLine2"`
	CityLocality  string `json:"cityLocality"`
	Region        string `json:"region"`
	PostalCode    string `json:"postalCode"`
	Country       string `json:"country"`
}

type cardOrderSummary struct {
	ID             string `json:"id"`
	TierID         string `json:"tierId"`
	Edition        string `json:"edition"`
	PackSize       int    `json:"packSize"`
	Destination    string `json:"destination"`
	Status         string `json:"status"`
	CreatedAt      string `json:"createdAt"`
	NextEligibleAt string `json:"nextEligibleAt"`
}

type cardOrdersStatusResponse struct {
	Configured     bool               `json:"configured"`
	Eligible       bool               `json:"eligible"`
	CanOrderNow    bool               `json:"canOrderNow"`
	TierID         string             `json:"tierId,omitempty"`
	PackSize       int                `json:"packSize,omitempty"`
	CooldownDays   int                `json:"cooldownDays,omitempty"`
	NextEligibleAt string             `json:"nextEligibleAt,omitempty"`
	Orders         []cardOrderSummary `json:"orders"`
}

func runCardOrdersMigration(ctx context.Context) error {
	config, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize the card orders migration pool")
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, cardOrdersMigration); err != nil {
		return errors.New("Citizens card orders schema migration failed")
	}
	return nil
}

func (s *signup) cardOrdersSchemaReady(ctx context.Context) bool {
	_, err := s.pool.Exec(ctx, cardOrdersSchemaProbe)
	return err == nil
}

func (s *signup) registerCardOrders(mux *http.ServeMux) {
	mux.HandleFunc("GET "+memberCardOrdersPath, s.protect("GET", s.getCardOrders))
	mux.HandleFunc("POST "+memberCardOrdersPath, s.protect("POST", s.postCardOrder))
}

func validateCardOrderRequest(req cardOrderRequest, maxTierID string) (cardOrderRequest, error) {
	edition := strings.ToLower(strings.TrimSpace(req.Edition))
	if edition == "" {
		edition = maxTierID
	}
	tierRank := map[string]int{"citizen": 0, "supporter": 1, "steward": 2, "patron": 3, "benefactor": 4}
	edRank, ok := tierRank[edition]
	if !ok || edRank > tierRank[maxTierID] {
		return cardOrderRequest{}, errors.New("Choose a card edition unlocked by your tier.")
	}
	recipient := strings.TrimSpace(req.RecipientName)
	if n := utf8.RuneCountInString(recipient); n < 2 || n > 100 {
		return cardOrderRequest{}, errors.New("Recipient name must be 2–100 characters.")
	}
	line1 := strings.TrimSpace(req.AddressLine1)
	if n := utf8.RuneCountInString(line1); n < 3 || n > 140 {
		return cardOrderRequest{}, errors.New("Street address must be 3–140 characters.")
	}
	line2 := strings.TrimSpace(req.AddressLine2)
	if utf8.RuneCountInString(line2) > 140 {
		return cardOrderRequest{}, errors.New("Address line 2 must be 140 characters or fewer.")
	}
	city := strings.TrimSpace(req.CityLocality)
	if n := utf8.RuneCountInString(city); n < 2 || n > 80 {
		return cardOrderRequest{}, errors.New("City must be 2–80 characters.")
	}
	region := strings.TrimSpace(req.Region)
	if utf8.RuneCountInString(region) > 80 {
		return cardOrderRequest{}, errors.New("State or region must be 80 characters or fewer.")
	}
	postal := strings.TrimSpace(req.PostalCode)
	if n := utf8.RuneCountInString(postal); n < 2 || n > 24 {
		return cardOrderRequest{}, errors.New("Postal code must be 2–24 characters.")
	}
	country := strings.ToUpper(strings.TrimSpace(req.Country))
	if len(country) != 2 || country[0] < 'A' || country[0] > 'Z' || country[1] < 'A' || country[1] > 'Z' {
		return cardOrderRequest{}, errors.New("Use a 2-letter ISO country code (for example US, CA, GB, DE).")
	}
	displayName := strings.TrimSpace(req.DisplayName)
	if utf8.RuneCountInString(displayName) > 60 {
		displayName = string([]rune(displayName)[:60])
	}
	cardCity := strings.TrimSpace(req.CardCity)
	if utf8.RuneCountInString(cardCity) > 60 {
		cardCity = string([]rune(cardCity)[:60])
	}
	return cardOrderRequest{
		Edition:       edition,
		DisplayName:   displayName,
		CardCity:      cardCity,
		RecipientName: recipient,
		AddressLine1:  line1,
		AddressLine2:  line2,
		CityLocality:  city,
		Region:        region,
		PostalCode:    postal,
		Country:       country,
	}, nil
}

func (s *signup) activeAllowanceForAccount(ctx context.Context, accountID string) (cardPackAllowance, bool) {
	if !s.patreonSchemaReady(ctx) {
		return cardPackAllowance{}, false
	}
	var status string
	var tierTitle pgtype.Text
	var entitledCents int
	err := s.pool.QueryRow(ctx, `
		SELECT patron_status, tier_title, entitled_cents
		FROM citizens.patreon_links
		WHERE account_id = $1::uuid
	`, accountID).Scan(&status, &tierTitle, &entitledCents)
	if err != nil || status != "active_patron" {
		return cardPackAllowance{}, false
	}
	title := ""
	if tierTitle.Valid {
		title = tierTitle.String
	}
	return resolveCardPackAllowance(title, entitledCents)
}

func (s *signup) loadCardOrdersStatus(ctx context.Context, accountID string) (cardOrdersStatusResponse, error) {
	resp := cardOrdersStatusResponse{Configured: true, Orders: []cardOrderSummary{}}
	allowance, eligible := s.activeAllowanceForAccount(ctx, accountID)
	if eligible {
		resp.Eligible = true
		resp.TierID = allowance.TierID
		resp.PackSize = allowance.PackSize
		resp.CooldownDays = allowance.CooldownDays
		resp.CanOrderNow = true
	}

	rows, err := s.pool.Query(ctx, `
		SELECT id::text, tier_id, edition, pack_size, city_locality, country, status, created_at, next_eligible_at
		FROM citizens.card_orders
		WHERE account_id = $1::uuid
		ORDER BY created_at DESC
		LIMIT 10
	`, accountID)
	if err != nil {
		return resp, err
	}
	defer rows.Close()

	now := time.Now().UTC()
	for rows.Next() {
		var o cardOrderSummary
		var city, country string
		var createdAt, nextEligibleAt time.Time
		if err := rows.Scan(&o.ID, &o.TierID, &o.Edition, &o.PackSize, &city, &country, &o.Status, &createdAt, &nextEligibleAt); err != nil {
			return resp, err
		}
		o.Destination = fmt.Sprintf("%s, %s", city, strings.TrimSpace(country))
		o.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		o.NextEligibleAt = nextEligibleAt.UTC().Format(time.RFC3339)
		resp.Orders = append(resp.Orders, o)
		if o.Status != "cancelled" && nextEligibleAt.After(now) && resp.NextEligibleAt == "" {
			resp.NextEligibleAt = o.NextEligibleAt
			resp.CanOrderNow = false
		}
	}
	return resp, rows.Err()
}

func (s *signup) getCardOrders(w http.ResponseWriter, r *http.Request) {
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not verify session."})
		return
	}
	if !ok {
		authJSON(w, http.StatusUnauthorized, map[string]string{"error": "Sign in to view card pack orders."})
		return
	}
	if !s.cardOrdersSchemaReady(r.Context()) {
		authJSON(w, http.StatusOK, cardOrdersStatusResponse{Configured: false, Orders: []cardOrderSummary{}})
		return
	}
	resp, err := s.loadCardOrdersStatus(r.Context(), accountID)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not load card pack orders."})
		return
	}
	authJSON(w, http.StatusOK, resp)
}

func (s *signup) postCardOrder(w http.ResponseWriter, r *http.Request) {
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not verify session."})
		return
	}
	if !ok {
		authJSON(w, http.StatusUnauthorized, map[string]string{"error": "Sign in to request a card pack."})
		return
	}
	if !s.cardOrdersSchemaReady(r.Context()) {
		authJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Physical card pack ordering is being prepared. Download the 300-DPI MOO print files in the meantime."})
		return
	}
	allowance, eligible := s.activeAllowanceForAccount(r.Context(), accountID)
	if !eligible {
		authJSON(w, http.StatusForbidden, map[string]string{"error": "Lotus-paid glossy card packs are included with Contributor ($15/mo), Steward ($25/mo), Patron ($50/mo), Benefactor ($100/mo) and higher tiers. You can still download 300-DPI MOO files free anytime."})
		return
	}

	var raw cardOrderRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&raw); err != nil {
		authJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid card order request."})
		return
	}
	clean, err := validateCardOrderRequest(raw, allowance.TierID)
	if err != nil {
		authJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	// Determine QR target from the member's published profile if available.
	qrURL := strings.TrimRight(s.origin.String(), "/") + "/citizens/"
	if s.profileSchemaReady(r.Context()) {
		if prof, pErr := s.loadMemberProfile(r.Context(), accountID); pErr == nil && prof.PublicEnabled && prof.PublicURL != "" {
			qrURL = prof.PublicURL
		}
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not start card order transaction."})
		return
	}
	defer tx.Rollback(r.Context())

	// Lock the account row to prevent concurrent double-order races.
	var locked string
	if err := tx.QueryRow(r.Context(), `SELECT id::text FROM citizens.accounts WHERE id = $1::uuid FOR UPDATE`, accountID).Scan(&locked); err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not lock account for order."})
		return
	}

	var existingNext time.Time
	err = tx.QueryRow(r.Context(), `
		SELECT next_eligible_at
		FROM citizens.card_orders
		WHERE account_id = $1::uuid AND status <> 'cancelled' AND next_eligible_at > statement_timestamp()
		ORDER BY next_eligible_at DESC
		LIMIT 1
	`, accountID).Scan(&existingNext)
	if err == nil {
		authJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":          fmt.Sprintf("You already have a sponsored card pack within your %d-day reorder window. Next eligible date: %s.", allowance.CooldownDays, existingNext.UTC().Format("2006-01-02")),
			"nextEligibleAt": existingNext.UTC().Format(time.RFC3339),
		})
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not check reorder cooldown."})
		return
	}

	nextEligible := time.Now().UTC().AddDate(0, 0, allowance.CooldownDays)
	_, err = tx.Exec(r.Context(), `
		INSERT INTO citizens.card_orders (
			account_id, tier_id, edition, pack_size, qr_url, display_name, card_city,
			recipient_name, address_line1, address_line2, city_locality, region, postal_code, country,
			status, next_eligible_at
		) VALUES (
			$1::uuid, $2, $3, $4, $5, $6, $7,
			$8, $9, $10, $11, $12, $13, $14,
			'queued', $15
		)
	`, accountID, allowance.TierID, clean.Edition, allowance.PackSize, qrURL, clean.DisplayName, clean.CardCity,
		clean.RecipientName, clean.AddressLine1, clean.AddressLine2, clean.CityLocality, clean.Region, clean.PostalCode, clean.Country,
		nextEligible)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not queue your card pack order."})
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not finalize card pack order."})
		return
	}

	resp, err := s.loadCardOrdersStatus(r.Context(), accountID)
	if err != nil {
		authJSON(w, http.StatusCreated, map[string]string{"status": "queued"})
		return
	}
	authJSON(w, http.StatusCreated, resp)
}
