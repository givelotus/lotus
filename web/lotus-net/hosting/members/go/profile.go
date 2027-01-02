package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image/png"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/014_citizen_profile.sql
var citizenProfileMigration string

//go:embed migrations/016_citizen_profile_v2.sql
var citizenProfileV2Migration string

const citizenProfileSchemaProbe = `
	SELECT account_id, handle, display_name, bio, city, preferred_edition, links,
	       public_enabled, show_receive_address,
	       avatar_mode, avatar_data, back_mode, card_tagline, accepts_xpi, show_stamps,
	       updated_at
	FROM citizens.profiles LIMIT 0
`

const (
	memberProfilePath  = "/api/member/profile"
	publicProfilePath  = "/api/citizens/profile"
	maxProfileLinks    = 8
	maxAvatarBytes     = 65536
	maxAvatarDataChars = 90000
	maxAvatarDimension = 512
	pngDataURLPrefix   = "data:image/png;base64,"
	webpDataURLPrefix  = "data:image/webp;base64,"
)

var pngMagicHeader = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}

var citizenHandlePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$`)

var reservedCitizenHandles = map[string]struct{}{
	"admin":          {},
	"api":            {},
	"auth":           {},
	"citizens":       {},
	"community":      {},
	"developers":     {},
	"explorer":       {},
	"lotus":          {},
	"lotusia":        {},
	"member":         {},
	"membership":     {},
	"profile":        {},
	"rapture":        {},
	"reset-password": {},
	"support":        {},
	"system":         {},
	"vase":           {},
	"wallet":         {},
	"www":            {},
}

var validCardEditions = map[string]struct{}{
	"":           {},
	"citizen":    {},
	"supporter":  {},
	"steward":    {},
	"patron":     {},
	"benefactor": {},
}

var validAvatarModes = map[string]struct{}{
	"lotus":    {},
	"gravatar": {},
	"upload":   {},
}

var validBackModes = map[string]struct{}{
	"standard": {},
	"handout":  {},
}

var allowedWebPChunks = map[string]struct{}{
	"VP8 ": {},
	"VP8L": {},
	"VP8X": {},
	"ALPH": {},
}

type profileLink struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

type memberProfilePayload struct {
	Handle             string        `json:"handle"`
	DisplayName        string        `json:"displayName"`
	Bio                string        `json:"bio"`
	City               string        `json:"city"`
	PreferredEdition   string        `json:"preferredEdition"`
	Links              []profileLink `json:"links"`
	PublicEnabled      bool          `json:"publicEnabled"`
	ShowReceiveAddress bool          `json:"showReceiveAddress"`
	AvatarMode         string        `json:"avatarMode"`
	AvatarData         string        `json:"avatarData"`
	BackMode           string        `json:"backMode"`
	CardTagline        string        `json:"cardTagline"`
	AcceptsXpi         bool          `json:"acceptsXpi"`
	ShowStamps         bool          `json:"showStamps"`
}

type memberProfileResponse struct {
	Configured         bool          `json:"configured"`
	Handle             string        `json:"handle"`
	DisplayName        string        `json:"displayName"`
	Bio                string        `json:"bio"`
	City               string        `json:"city"`
	PreferredEdition   string        `json:"preferredEdition"`
	Links              []profileLink `json:"links"`
	PublicEnabled      bool          `json:"publicEnabled"`
	ShowReceiveAddress bool          `json:"showReceiveAddress"`
	PublicURL          string        `json:"publicUrl,omitempty"`
	AvatarMode         string        `json:"avatarMode"`
	AvatarURL          string        `json:"avatarUrl,omitempty"`
	BackMode           string        `json:"backMode"`
	CardTagline        string        `json:"cardTagline"`
	AcceptsXpi         bool          `json:"acceptsXpi"`
	ShowStamps         bool          `json:"showStamps"`
	Stamps             []string      `json:"stamps"`
}

type publicProfileResponse struct {
	Handle           string        `json:"handle"`
	DisplayName      string        `json:"displayName"`
	Bio              string        `json:"bio,omitempty"`
	City             string        `json:"city,omitempty"`
	CardTitle        string        `json:"cardTitle,omitempty"`
	EntitledCents    int           `json:"entitledCents,omitempty"`
	ShowTitle        bool          `json:"showTitle"`
	PreferredEdition string        `json:"preferredEdition,omitempty"`
	ReceiveAddress   string        `json:"receiveAddress,omitempty"`
	Links            []profileLink `json:"links"`
	CohortYear       string        `json:"cohortYear"`
	AvatarMode       string        `json:"avatarMode"`
	AvatarURL        string        `json:"avatarUrl,omitempty"`
	BackMode         string        `json:"backMode"`
	CardTagline      string        `json:"cardTagline,omitempty"`
	AcceptsXpi       bool          `json:"acceptsXpi"`
	ShowStamps       bool          `json:"showStamps"`
	Stamps           []string      `json:"stamps"`
}

func runProfileMigration(ctx context.Context) error {
	config, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize the profile migration pool")
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, citizenProfileMigration); err != nil {
		return errors.New("Citizens profile schema migration failed")
	}
	if _, err := pool.Exec(ctx, citizenProfileV2Migration); err != nil {
		return errors.New("Citizens profile v2 schema migration failed")
	}
	return nil
}

func (s *signup) profileSchemaReady(ctx context.Context) bool {
	_, err := s.pool.Exec(ctx, citizenProfileSchemaProbe)
	return err == nil
}

func (s *signup) registerProfile(mux *http.ServeMux) {
	mux.HandleFunc("GET "+memberProfilePath, s.protect("GET", s.getMemberProfile))
	mux.HandleFunc("PUT "+memberProfilePath, s.protect("PUT", s.putMemberProfile))
	mux.HandleFunc("GET "+publicProfilePath, s.protect("GET", s.getPublicProfile))
}

func hasControlChars(s string) bool {
	for _, r := range s {
		if unicode.IsControl(r) {
			return true
		}
	}
	return false
}

func hasNonNewlineControlChars(s string) bool {
	for _, r := range s {
		if r != '\n' && unicode.IsControl(r) {
			return true
		}
	}
	return false
}

func gravatarURL(email string) string {
	normalized := strings.ToLower(strings.TrimSpace(email))
	if normalized == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(normalized))
	return "https://gravatar.com/avatar/" + hex.EncodeToString(sum[:]) + "?s=256&d=404"
}

func resolveAvatarURL(avatarMode, avatarData, email string, omitDataURL bool) string {
	switch avatarMode {
	case "gravatar":
		return gravatarURL(email)
	case "upload":
		if omitDataURL && strings.HasPrefix(avatarData, "data:") {
			return ""
		}
		return avatarData
	default:
		return ""
	}
}

func validateWebPBytes(raw []byte) error {
	if len(raw) < 12 {
		return errors.New("Uploaded WebP image is truncated.")
	}
	if string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WEBP" {
		return errors.New("Uploaded WebP image has an invalid header.")
	}
	riffSize := uint64(binary.LittleEndian.Uint32(raw[4:8]))
	if riffSize != uint64(len(raw)-8) {
		return errors.New("Uploaded WebP image has an invalid RIFF length.")
	}
	offset := 12
	if offset >= len(raw) {
		return errors.New("Uploaded WebP image has no chunks.")
	}
	hasImageChunk := false
	for offset < len(raw) {
		if len(raw)-offset < 8 {
			return errors.New("Uploaded WebP image has a truncated chunk header.")
		}
		fourCC := string(raw[offset : offset+4])
		if _, ok := allowedWebPChunks[fourCC]; !ok {
			return errors.New("Uploaded WebP image contains a disallowed chunk.")
		}
		if fourCC == "VP8 " || fourCC == "VP8L" {
			hasImageChunk = true
		}
		chunkSize := uint64(binary.LittleEndian.Uint32(raw[offset+4 : offset+8]))
		paddedSize := chunkSize + (chunkSize & 1)
		if uint64(offset)+8+paddedSize > uint64(len(raw)) {
			return errors.New("Uploaded WebP image has a truncated chunk payload.")
		}
		offset += 8 + int(paddedSize)
	}
	if !hasImageChunk {
		return errors.New("Uploaded WebP image does not contain image data.")
	}
	return nil
}

func validateAndNormalizeAvatarData(raw string) (string, error) {
	if raw == "" {
		return "", errors.New("Upload a PNG or WebP image when using custom avatar mode.")
	}
	if len(raw) > maxAvatarDataChars {
		return "", errors.New("Uploaded avatar exceeds the maximum allowed size.")
	}
	if strings.IndexFunc(raw, unicode.IsSpace) >= 0 {
		return "", errors.New("Uploaded avatar data must not contain whitespace.")
	}

	var isPNG bool
	var payload string
	switch {
	case strings.HasPrefix(raw, pngDataURLPrefix):
		isPNG = true
		payload = strings.TrimPrefix(raw, pngDataURLPrefix)
	case strings.HasPrefix(raw, webpDataURLPrefix):
		isPNG = false
		payload = strings.TrimPrefix(raw, webpDataURLPrefix)
	default:
		return "", errors.New("Uploaded avatar must be a PNG or WebP data URL.")
	}

	decoded, err := base64.StdEncoding.Strict().DecodeString(payload)
	if err != nil {
		return "", errors.New("Uploaded avatar has invalid base64 encoding.")
	}
	if len(decoded) == 0 || len(decoded) > maxAvatarBytes {
		return "", errors.New("Uploaded avatar must be between 1 byte and 64 KiB.")
	}

	if isPNG {
		if len(decoded) < len(pngMagicHeader) || !bytes.Equal(decoded[:len(pngMagicHeader)], pngMagicHeader) {
			return "", errors.New("Uploaded PNG image has an invalid header.")
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(decoded))
		if err != nil || cfg.Width < 1 || cfg.Width > maxAvatarDimension || cfg.Height < 1 || cfg.Height > maxAvatarDimension {
			return "", errors.New("Uploaded PNG image dimensions must be between 1×1 and 512×512.")
		}
		img, err := png.Decode(bytes.NewReader(decoded))
		if err != nil {
			return "", errors.New("Uploaded PNG image could not be decoded.")
		}
		var buf bytes.Buffer
		enc := png.Encoder{CompressionLevel: png.BestCompression}
		if err := enc.Encode(&buf, img); err != nil {
			return "", errors.New("Uploaded PNG image could not be normalized.")
		}
		if buf.Len() == 0 || buf.Len() > maxAvatarBytes {
			return "", errors.New("Normalized PNG avatar exceeds the 64 KiB limit.")
		}
		out := pngDataURLPrefix + base64.StdEncoding.EncodeToString(buf.Bytes())
		if len(out) > maxAvatarDataChars {
			return "", errors.New("Normalized PNG avatar exceeds the maximum allowed size.")
		}
		return out, nil
	}

	if err := validateWebPBytes(decoded); err != nil {
		return "", err
	}
	out := webpDataURLPrefix + base64.StdEncoding.EncodeToString(decoded)
	if len(out) > maxAvatarDataChars {
		return "", errors.New("Uploaded WebP avatar exceeds the maximum allowed size.")
	}
	return out, nil
}

func normalizeCitizenHandle(raw string) (string, error) {
	h := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(raw), "@")))
	if h == "" {
		return "", nil
	}
	if !citizenHandlePattern.MatchString(h) {
		return "", errors.New("Handle must be 3–24 characters using lowercase letters, numbers, hyphens, or underscores.")
	}
	if _, reserved := reservedCitizenHandles[h]; reserved {
		return "", errors.New("That handle is reserved. Please choose another.")
	}
	return h, nil
}

func validateProfilePayload(p memberProfilePayload) (memberProfilePayload, error) {
	handle, err := normalizeCitizenHandle(p.Handle)
	if err != nil {
		return memberProfilePayload{}, err
	}
	displayName := strings.TrimSpace(p.DisplayName)
	if hasControlChars(displayName) {
		return memberProfilePayload{}, errors.New("Display name must not contain control characters.")
	}
	if utf8.RuneCountInString(displayName) > 60 {
		return memberProfilePayload{}, errors.New("Display name must be 60 characters or fewer.")
	}
	bio := strings.TrimSpace(strings.ReplaceAll(p.Bio, "\r", ""))
	if hasNonNewlineControlChars(bio) {
		return memberProfilePayload{}, errors.New("Bio must not contain control characters.")
	}
	if utf8.RuneCountInString(bio) > 220 {
		return memberProfilePayload{}, errors.New("Bio must be 220 characters or fewer.")
	}
	city := strings.TrimSpace(p.City)
	if hasControlChars(city) {
		return memberProfilePayload{}, errors.New("City or chapter must not contain control characters.")
	}
	if utf8.RuneCountInString(city) > 60 {
		return memberProfilePayload{}, errors.New("City or chapter must be 60 characters or fewer.")
	}
	cardTagline := strings.TrimSpace(p.CardTagline)
	if hasControlChars(cardTagline) {
		return memberProfilePayload{}, errors.New("Card tagline must not contain control characters.")
	}
	if utf8.RuneCountInString(cardTagline) > 90 {
		return memberProfilePayload{}, errors.New("Card tagline must be 90 characters or fewer.")
	}
	edition := strings.ToLower(strings.TrimSpace(p.PreferredEdition))
	if _, ok := validCardEditions[edition]; !ok {
		return memberProfilePayload{}, errors.New("Unknown card edition.")
	}
	avatarMode := strings.ToLower(strings.TrimSpace(p.AvatarMode))
	if avatarMode == "" || avatarMode == "seal" {
		avatarMode = "lotus"
	}
	if _, ok := validAvatarModes[avatarMode]; !ok {
		return memberProfilePayload{}, errors.New("Unknown avatar mode.")
	}
	avatarData := ""
	if avatarMode == "upload" {
		normalizedAvatar, err := validateAndNormalizeAvatarData(p.AvatarData)
		if err != nil {
			return memberProfilePayload{}, err
		}
		avatarData = normalizedAvatar
	}
	backMode := strings.ToLower(strings.TrimSpace(p.BackMode))
	if backMode == "" {
		backMode = "standard"
	}
	if _, ok := validBackModes[backMode]; !ok {
		return memberProfilePayload{}, errors.New("Unknown card back mode.")
	}
	if p.PublicEnabled && handle == "" {
		return memberProfilePayload{}, errors.New("Choose a handle before publishing your public Citizen link page.")
	}
	if len(p.Links) > maxProfileLinks {
		return memberProfilePayload{}, errors.New("You can add up to 8 links.")
	}
	cleanLinks := make([]profileLink, 0, len(p.Links))
	for _, item := range p.Links {
		label := strings.TrimSpace(item.Label)
		rawURL := strings.TrimSpace(item.URL)
		if label == "" && rawURL == "" {
			continue
		}
		if hasControlChars(label) {
			return memberProfilePayload{}, errors.New("Link labels must not contain control characters.")
		}
		if label == "" || utf8.RuneCountInString(label) > 40 {
			return memberProfilePayload{}, errors.New("Each link label must be 1–40 characters.")
		}
		if len(rawURL) < 8 || len(rawURL) > 300 {
			return memberProfilePayload{}, errors.New("Each link URL must be a valid https:// address.")
		}
		parsed, err := url.Parse(rawURL)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
			return memberProfilePayload{}, errors.New("Links must use https:// URLs.")
		}
		cleanLinks = append(cleanLinks, profileLink{Label: label, URL: parsed.String()})
	}
	return memberProfilePayload{
		Handle:             handle,
		DisplayName:        displayName,
		Bio:                bio,
		City:               city,
		PreferredEdition:   edition,
		Links:              cleanLinks,
		PublicEnabled:      p.PublicEnabled,
		ShowReceiveAddress: p.ShowReceiveAddress,
		AvatarMode:         avatarMode,
		AvatarData:         avatarData,
		BackMode:           backMode,
		CardTagline:        cardTagline,
		AcceptsXpi:         p.AcceptsXpi,
		ShowStamps:         p.ShowStamps,
	}, nil
}

func (s *signup) latestWalletAddress(ctx context.Context, accountID string) string {
	var addr string
	err := s.pool.QueryRow(ctx, `
		SELECT address
		FROM citizens.wallet_links
		WHERE account_id = $1::uuid AND address IS NOT NULL
		ORDER BY revision DESC
		LIMIT 1
	`, accountID).Scan(&addr)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(addr)
}

func (s *signup) computeEarnedStamps(ctx context.Context, accountID, cohortYear, walletAddr string) []string {
	stamps := make([]string, 0, 3)
	if cohortYear != "" {
		stamps = append(stamps, cohortYear+" Cohort")
	}
	if walletAddr != "" {
		stamps = append(stamps, "Wallet Linked")
	}
	var hasTables bool
	if err := s.pool.QueryRow(ctx, `
		SELECT to_regclass('citizens.test_funds_payouts') IS NOT NULL
		   AND to_regclass('citizens.test_funds_requests') IS NOT NULL
	`).Scan(&hasTables); err == nil && hasTables {
		var hasPayout bool
		if err := s.pool.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1
				FROM citizens.test_funds_payouts p
				JOIN citizens.test_funds_requests r ON r.id = p.request_id
				WHERE r.account_id = $1::uuid
			)
		`, accountID).Scan(&hasPayout); err == nil && hasPayout {
			stamps = append(stamps, "Testnet Miner")
		}
	}
	return stamps
}

func (s *signup) getMemberProfile(w http.ResponseWriter, r *http.Request) {
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not load account session."})
		return
	}
	if !ok {
		authJSON(w, http.StatusUnauthorized, map[string]string{"error": "Sign in to manage your Citizen profile."})
		return
	}
	if !s.profileSchemaReady(r.Context()) {
		authJSON(w, http.StatusOK, memberProfileResponse{
			Configured: false,
			Links:      []profileLink{},
			AvatarMode: "lotus",
			BackMode:   "standard",
			Stamps:     []string{},
		})
		return
	}
	resp, err := s.loadMemberProfile(r.Context(), accountID)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not load your Citizen profile."})
		return
	}
	authJSON(w, http.StatusOK, resp)
}

func (s *signup) loadMemberProfile(ctx context.Context, accountID string) (memberProfileResponse, error) {
	resp := memberProfileResponse{
		Configured: true,
		Links:      []profileLink{},
		AvatarMode: "lotus",
		BackMode:   "standard",
		Stamps:     []string{},
	}
	var handle pgtype.Text
	var linksRaw []byte
	var avatarData, email string
	var createdAt time.Time
	err := s.pool.QueryRow(ctx, `
		SELECT
			p.handle, p.display_name, p.bio, p.city, p.preferred_edition, p.links,
			p.public_enabled, p.show_receive_address,
			p.avatar_mode, p.avatar_data, p.back_mode, p.card_tagline, p.accepts_xpi, p.show_stamps,
			a.email, a.created_at
		FROM citizens.profiles p
		JOIN citizens.accounts a ON a.id = p.account_id
		WHERE p.account_id = $1::uuid
	`, accountID).Scan(
		&handle,
		&resp.DisplayName,
		&resp.Bio,
		&resp.City,
		&resp.PreferredEdition,
		&linksRaw,
		&resp.PublicEnabled,
		&resp.ShowReceiveAddress,
		&resp.AvatarMode,
		&avatarData,
		&resp.BackMode,
		&resp.CardTagline,
		&resp.AcceptsXpi,
		&resp.ShowStamps,
		&email,
		&createdAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return resp, nil
	}
	if err != nil {
		return resp, err
	}
	if handle.Valid {
		resp.Handle = handle.String
		if resp.PublicEnabled && resp.Handle != "" {
			resp.PublicURL = strings.TrimRight(s.origin.String(), "/") + "/citizens/@" + resp.Handle
		}
	}
	if len(linksRaw) > 0 {
		_ = json.Unmarshal(linksRaw, &resp.Links)
	}
	if resp.Links == nil {
		resp.Links = []profileLink{}
	}
	resp.AvatarURL = resolveAvatarURL(resp.AvatarMode, avatarData, email, false)
	if resp.ShowStamps {
		walletAddr := s.latestWalletAddress(ctx, accountID)
		resp.Stamps = s.computeEarnedStamps(ctx, accountID, createdAt.UTC().Format("2006"), walletAddr)
	}
	return resp, nil
}

func (s *signup) putMemberProfile(w http.ResponseWriter, r *http.Request) {
	accountID, ok, err := s.verifiedAccountID(r)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not load account session."})
		return
	}
	if !ok {
		authJSON(w, http.StatusUnauthorized, map[string]string{"error": "Sign in to update your Citizen profile."})
		return
	}
	if !s.profileSchemaReady(r.Context()) {
		authJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Citizen link profiles are being prepared. Please try again shortly."})
		return
	}
	var raw memberProfilePayload
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&raw); err != nil {
		authJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid profile update payload."})
		return
	}
	clean, err := validateProfilePayload(raw)
	if err != nil {
		authJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	linksJSON, err := json.Marshal(clean.Links)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not encode links."})
		return
	}
	var handleParam any
	if clean.Handle != "" {
		handleParam = clean.Handle
	}
	_, err = s.pool.Exec(r.Context(), `
		INSERT INTO citizens.profiles (
			account_id, handle, display_name, bio, city, preferred_edition, links,
			public_enabled, show_receive_address,
			avatar_mode, avatar_data, back_mode, card_tagline, accepts_xpi, show_stamps,
			updated_at
		) VALUES (
			$1::uuid, $2, $3, $4, $5, $6, $7::jsonb,
			$8, $9,
			$10, $11, $12, $13, $14, $15,
			statement_timestamp()
		)
		ON CONFLICT (account_id) DO UPDATE SET
			handle = EXCLUDED.handle,
			display_name = EXCLUDED.display_name,
			bio = EXCLUDED.bio,
			city = EXCLUDED.city,
			preferred_edition = EXCLUDED.preferred_edition,
			links = EXCLUDED.links,
			public_enabled = EXCLUDED.public_enabled,
			show_receive_address = EXCLUDED.show_receive_address,
			avatar_mode = EXCLUDED.avatar_mode,
			avatar_data = EXCLUDED.avatar_data,
			back_mode = EXCLUDED.back_mode,
			card_tagline = EXCLUDED.card_tagline,
			accepts_xpi = EXCLUDED.accepts_xpi,
			show_stamps = EXCLUDED.show_stamps,
			updated_at = statement_timestamp()
	`,
		accountID, handleParam, clean.DisplayName, clean.Bio, clean.City, clean.PreferredEdition, string(linksJSON),
		clean.PublicEnabled, clean.ShowReceiveAddress,
		clean.AvatarMode, clean.AvatarData, clean.BackMode, clean.CardTagline, clean.AcceptsXpi, clean.ShowStamps,
	)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			authJSON(w, http.StatusConflict, map[string]string{"error": "That handle is already taken. Please choose another."})
			return
		}
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not save your Citizen profile."})
		return
	}
	resp, err := s.loadMemberProfile(r.Context(), accountID)
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Saved, but could not reload profile."})
		return
	}
	authJSON(w, http.StatusOK, resp)
}

func (s *signup) getPublicProfile(w http.ResponseWriter, r *http.Request) {
	handle, err := normalizeCitizenHandle(r.URL.Query().Get("handle"))
	if err != nil || handle == "" {
		authJSON(w, http.StatusNotFound, map[string]string{"error": "Citizen profile not found."})
		return
	}
	if !s.profileSchemaReady(r.Context()) {
		authJSON(w, http.StatusNotFound, map[string]string{"error": "Citizen profile not found."})
		return
	}
	var accountID string
	var displayName, bio, city, preferredEdition string
	var avatarMode, avatarData, backMode, cardTagline, email string
	var linksRaw []byte
	var showReceive, acceptsXpi, showStamps bool
	var createdAt time.Time
	err = s.pool.QueryRow(r.Context(), `
		SELECT
			p.account_id::text, p.display_name, p.bio, p.city, p.preferred_edition, p.links,
			p.show_receive_address, p.avatar_mode, p.avatar_data, p.back_mode, p.card_tagline,
			p.accepts_xpi, p.show_stamps, a.email, a.created_at
		FROM citizens.profiles p
		JOIN citizens.accounts a ON a.id = p.account_id
		WHERE p.handle = $1 AND p.public_enabled = true AND a.email_verified_at IS NOT NULL
	`, handle).Scan(
		&accountID, &displayName, &bio, &city, &preferredEdition, &linksRaw,
		&showReceive, &avatarMode, &avatarData, &backMode, &cardTagline,
		&acceptsXpi, &showStamps, &email, &createdAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		authJSON(w, http.StatusNotFound, map[string]string{"error": "Citizen profile not found."})
		return
	}
	if err != nil {
		authJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not load Citizen profile."})
		return
	}

	ogMode := r.URL.Query().Get("og") == "1"
	cohortYear := createdAt.UTC().Format("2006")
	resp := publicProfileResponse{
		Handle:           handle,
		DisplayName:      displayName,
		Bio:              bio,
		City:             city,
		PreferredEdition: preferredEdition,
		Links:            []profileLink{},
		CohortYear:       cohortYear,
		AvatarMode:       avatarMode,
		AvatarURL:        resolveAvatarURL(avatarMode, avatarData, email, ogMode),
		BackMode:         backMode,
		CardTagline:      cardTagline,
		AcceptsXpi:       acceptsXpi,
		ShowStamps:       showStamps,
		Stamps:           []string{},
	}
	if len(linksRaw) > 0 {
		_ = json.Unmarshal(linksRaw, &resp.Links)
	}
	if resp.Links == nil {
		resp.Links = []profileLink{}
	}

	// Only expose Patreon tier if active_patron AND show_title = true (zero-leak privacy).
	if s.patreonSchemaReady(r.Context()) {
		var status string
		var tierTitle pgtype.Text
		var entitledCents int
		var showTitle bool
		pErr := s.pool.QueryRow(r.Context(), `
			SELECT patron_status, tier_title, entitled_cents, show_title
			FROM citizens.patreon_links
			WHERE account_id = $1::uuid
		`, accountID).Scan(&status, &tierTitle, &entitledCents, &showTitle)
		if pErr == nil && status == "active_patron" && showTitle {
			resp.ShowTitle = true
			resp.EntitledCents = entitledCents
			if tierTitle.Valid {
				resp.CardTitle = tierTitle.String
			}
		}
	}
	if !resp.ShowTitle {
		resp.PreferredEdition = "citizen"
	}

	var walletAddr string
	if showReceive || showStamps {
		walletAddr = s.latestWalletAddress(r.Context(), accountID)
	}
	// Only expose linked receiving address if explicitly opted in.
	if showReceive && walletAddr != "" {
		resp.ReceiveAddress = walletAddr
	}
	// Only expose earned stamps if explicitly opted in.
	if showStamps {
		resp.Stamps = s.computeEarnedStamps(r.Context(), accountID, cohortYear, walletAddr)
	}

	authJSON(w, http.StatusOK, resp)
}
