package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func testAuthoritySetup(t *testing.T) *sharedAuthConfig {
	t.Helper()
	path := filepath.Join(t.TempDir(), "setup")
	if err := generateOpaqueSetup(path); err != nil {
		t.Fatal(err)
	}
	if err := generateOpaqueSetup(path); err == nil {
		t.Fatal("setup overwritten")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	mode, err := os.Stat(path)
	if err != nil || mode.Mode().Perm() != 0600 {
		t.Fatal("setup not private")
	}
	t.Setenv("LOTUS_CITIZENS_OPAQUE_SETUP", string(raw))
	t.Setenv("LOTUS_CITIZENS_VASE_ASSERTION_SECRET", tokenEncoding.EncodeToString(bytes.Repeat([]byte{31}, 32)))
	for _, name := range []string{"LOTUS_CITIZENS_VASE_ROTATION_URL", "LOTUS_CITIZENS_VASE_ROTATION_TOKEN", "LOTUS_CITIZENS_VASE_ROTATION_CA"} {
		t.Setenv(name, "")
	}
	c, err := sharedAuthFromEnvironment()
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestSharedAuthoritySetupAndScopes(t *testing.T) {
	c := testAuthoritySetup(t)
	if c.server == nil || c.deserializer == nil {
		t.Fatal("setup unavailable")
	}
	if !validVaseScopes([]string{"wallet-backup:read", "wallet-backup:write", "wallet-backup:delete"}) {
		t.Fatal("scope rejected")
	}
	for _, bad := range [][]string{nil, {"wallet-backup:*"}, {"wallet-backup:read", "wallet-backup:read"}, {"backup:write"}} {
		if validVaseScopes(bad) {
			t.Fatal("unqualified scope accepted")
		}
	}
	if needsFreshVase([]string{"wallet-backup:read"}) || !needsFreshVase([]string{"wallet-backup:delete"}) {
		t.Fatal("freshness incorrect")
	}
	t.Setenv("LOTUS_CITIZENS_OPAQUE_SETUP", "invalid")
	if _, err := sharedAuthFromEnvironment(); err == nil {
		t.Fatal("invalid setup accepted")
	}
}

func TestSharedAuthorityPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_SIGNUP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("disposable Unix socket PostgreSQL fixture required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	database, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal("fixture configuration unavailable")
	}
	origin := "https://localhost:18543"
	outbox := t.TempDir()
	if err = os.Chmod(outbox, 0700); err != nil {
		t.Fatal(err)
	}
	s, err := openSignup(database, "127.0.0.1:18543", origin, outbox)
	if err != nil {
		t.Fatal(err)
	}
	defer s.outbox.Close()
	s.pool, err = pgxpool.NewWithConfig(ctx, database)
	if err != nil {
		t.Fatal(err)
	}
	ownerPool := s.pool
	defer ownerPool.Close()
	if err = migrateSignup(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	role := "authority_fixture_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	identifier := pgx.Identifier{role}.Sanitize()
	if _, err = ownerPool.Exec(ctx, "CREATE ROLE "+identifier+" NOLOGIN"); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = ownerPool.Exec(cleanup, "DROP OWNED BY "+identifier)
		_, _ = ownerPool.Exec(cleanup, "DROP ROLE "+identifier)
	}()
	if _, err = ownerPool.Exec(ctx, "GRANT USAGE ON SCHEMA citizens TO "+identifier); err != nil {
		t.Fatal(err)
	}
	// Model existing application permissions only. New authority grants must
	// come from the reviewed migration path and no table ownership/DDL.
	for _, table := range []string{"accounts", "sessions", "email_verifications", "password_resets", "mailbox_enrollments"} {
		if _, err = ownerPool.Exec(ctx, "GRANT SELECT, INSERT, UPDATE, DELETE ON "+pgx.Identifier{"citizens", table}.Sanitize()+" TO "+identifier); err != nil {
			t.Fatal(err)
		}
	}
	if err = migrateSignupWithRole(ctx, ownerPool, role); err != nil {
		t.Fatal(err)
	}
	runtimeConfig := database.Copy()
	runtimeConfig.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, "SET ROLE "+identifier)
		return err
	}
	s.pool, err = pgxpool.NewWithConfig(ctx, runtimeConfig)
	if err != nil {
		t.Fatal(err)
	}
	defer s.pool.Close()
	var runtimeRole string
	if err = s.pool.QueryRow(ctx, "SELECT current_user").Scan(&runtimeRole); err != nil || runtimeRole != role {
		t.Fatal("fixture did not assume restricted runtime role")
	}
	c := testAuthoritySetup(t)
	s.authorityConfig = c
	if err = c.bindSetup(ctx, s.pool); err != nil {
		t.Fatal(err)
	}
	if err = c.bindSetup(ctx, s.pool); err != nil {
		t.Fatal(err)
	}
	bad := *c
	bad.fingerprint = sha256.Sum256([]byte("different synthetic setup"))
	if err = bad.bindSetup(ctx, s.pool); err == nil {
		t.Fatal("setup continuity not enforced")
	}
	if _, err = s.pool.Exec(ctx, `UPDATE citizens.authority_setup SET fingerprint=fingerprint`); err == nil {
		t.Fatal("runtime may replace setup continuity record")
	}
	if _, err = s.pool.Exec(ctx, `CREATE TABLE citizens.fixture_forbidden_ddl(id integer)`); err == nil {
		t.Fatal("runtime unexpectedly owns schema DDL")
	}
	if err = s.configureLocalWalletOrigin("https://localhost:18544"); err != nil {
		t.Fatal(err)
	}
	if err = s.configureLocalWalletOrigin("https://untrusted.example.test:18544"); err == nil {
		t.Fatal("untrusted fixture origin")
	}
	var checked, cancelled int
	ready := true
	rotation := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-only-rotation-service" {
			http.Error(w, "unauthorized", 401)
			return
		}
		var body struct {
			AccountID, CredentialID          string
			KeyEpoch, CurrentCredentialEpoch int64
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.AccountID == "" || body.CredentialID == "" || body.KeyEpoch != 1 || body.CurrentCredentialEpoch < 1 {
			http.Error(w, "invalid", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/internal/credential-rotation/check":
			checked++
			json.NewEncoder(w).Encode(map[string]bool{"ready": ready})
		case "/api/internal/credential-rotation/cancel":
			cancelled++
			json.NewEncoder(w).Encode(map[string]bool{"cancelled": true})
		default:
			http.NotFound(w, r)
		}
	}))
	defer rotation.Close()
	u, _ := url.Parse(rotation.URL)
	c.rotation = &authorityRotationClient{origin: u, token: "test-only-rotation-service", client: rotation.Client()}
	routes := http.NewServeMux()
	s.registerSessions(routes)
	s.registerSharedAuthority(routes, c.vaseSecret)
	s.registerOpaque(routes, c)
	s.registerInternalAuthority(routes, c.vaseSecret)
	var emailToken string
	s.registerAuthorityEmail(routes, c, func(_ context.Context, _ pgx.Tx, e outboxEntry) (bool, error) {
		link, err := url.Parse(e.URL)
		if err != nil {
			return false, err
		}
		q, _ := url.ParseQuery(link.Fragment)
		emailToken = q.Get("email-change")
		return true, nil
	})
	var cookie *http.Cookie
	request := func(method, path, source string, body any, auth bool, expected int) map[string]any {
		t.Helper()
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest(method, origin+path, bytes.NewReader(raw))
		r.Header.Set("Content-Type", "application/json")
		if source != "" {
			r.Header.Set("Origin", source)
		}
		if auth && cookie != nil {
			r.AddCookie(cookie)
		}
		if strings.HasPrefix(path, "/api/internal/") {
			r.Header.Set("Authorization", "Bearer "+tokenEncoding.EncodeToString(c.vaseSecret[:]))
		}
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, r)
		if w.Code != expected {
			t.Fatalf("%s: got %d want %d", path, w.Code, expected)
		}
		for _, next := range w.Result().Cookies() {
			if next.Name == hostedSessionCookie {
				if !next.HttpOnly || !next.Secure || next.Domain != "" || next.Path != "/" {
					t.Fatal("weak session cookie")
				}
				cookie = next
			}
		}
		var result map[string]any
		if json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal("invalid response")
		}
		return result
	}
	post := func(path string, body any, auth bool, expected int) map[string]any {
		if strings.HasPrefix(path, "/api/internal/") {
			return request("POST", path, "", body, auth, expected)
		}
		return request("POST", path, origin, body, auth, expected)
	}
	getAccount := func(expected int) map[string]any { return request("GET", "/api/auth/account", "", nil, true, expected) }
	newEmail := func() string { return uuid.NewString() + "@example.test" }
	fixtureEmail := newEmail()
	enroll, digest := newAuthorityToken()
	if _, err = s.pool.Exec(ctx, `INSERT INTO citizens.mailbox_enrollments(email,token_digest,expires_at) VALUES($1,$2,clock_timestamp()+interval '15 minutes')`, fixtureEmail, digest[:]); err != nil {
		t.Fatal(err)
	}
	reg := func(purpose, password, token string, auth bool) (map[string]any, string, []byte) {
		t.Helper()
		client, _ := c.configuration.Client()
		req, err := client.RegistrationInit([]byte(password))
		if err != nil {
			t.Fatal(err)
		}
		body := map[string]any{"purpose": purpose, "request": tokenEncoding.EncodeToString(req.Serialize())}
		if token != "" {
			body["token"] = token
		}
		result := post("/api/auth/opaque/register/start", body, auth, 200)
		responseRaw, ok := authorityDecode(result["response"].(string), 64)
		if !ok {
			t.Fatal("registration response shape")
		}
		response, err := c.deserializer.RegistrationResponse(responseRaw)
		if err != nil {
			t.Fatal(err)
		}
		record, export, err := client.RegistrationFinalize(response, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return result, tokenEncoding.EncodeToString(record.Serialize()), export
	}
	finish := func(result map[string]any, record string, auth bool, expected int) map[string]any {
		return post("/api/auth/opaque/register/finish", map[string]any{"flowId": result["flowId"], "record": record, "recoveryAcknowledged": true}, auth, expected)
	}
	login := func(email, password string, expected bool) (map[string]any, []byte) {
		t.Helper()
		client, _ := c.configuration.Client()
		req, err := client.GenerateKE1([]byte(password))
		if err != nil {
			t.Fatal(err)
		}
		result := post("/api/auth/opaque/login/start", map[string]any{"email": email, "request": tokenEncoding.EncodeToString(req.Serialize())}, false, 200)
		if len(result) != 2 {
			t.Fatal("preauthentication leaked identity")
		}
		raw, ok := authorityDecode(result["response"].(string), 320)
		if !ok {
			t.Fatal("login response shape")
		}
		response, err := c.deserializer.KE2(raw)
		if err != nil {
			t.Fatal(err)
		}
		ke3, _, export, err := client.GenerateKE3(response, nil, nil)
		if !expected {
			if err == nil {
				t.Fatal("wrong or unknown password completed")
			}
			post("/api/auth/opaque/login/finish", map[string]any{"flowId": result["flowId"], "request": tokenEncoding.EncodeToString(make([]byte, 64))}, false, 401)
			return nil, nil
		}
		if err != nil {
			t.Fatal("correct credentials could not generate proof")
		}
		body := map[string]any{"flowId": result["flowId"], "request": tokenEncoding.EncodeToString(ke3.Serialize())}
		completed := post("/api/auth/opaque/login/finish", body, false, 200)
		post("/api/auth/opaque/login/finish", body, false, 401)
		return completed, export
	}

	registration, record, export := reg("enroll", "fixture-long-password", enroll, false)
	enrolled := finish(registration, record, false, 200)
	if enrolled["accountId"] != registration["accountId"] || getAccount(200)["hasLegacyPassword"] != false {
		t.Fatal("OPAQUE enrollment identity/migration incorrect")
	}
	// Real OPAQUE enrollment clears the legacy password hash. The final
	// authority must not inherit the bridge's preactivation readiness guard.
	requireActivatedAuthorityReadiness(t, ownerPool)
	oldAssertion := post("/api/auth/vase-assertion", map[string]any{"scopes": []string{"wallet-backup:read"}}, true, 200)
	oldAccount := getAccount(200)
	if oldAssertion["sessionId"] == nil || oldAssertion["sessionId"] != oldAccount["sessionId"] {
		t.Fatal("assertion session binding mismatch")
	}
	_, loggedExport := login(fixtureEmail, "fixture-long-password", true)
	if !bytes.Equal(export, loggedExport) {
		t.Fatal("OPAQUE export continuity")
	}
	sessions := request("GET", "/api/auth/sessions", "", nil, true, 200)["sessions"].([]any)
	if len(sessions) != 2 {
		t.Fatalf("expected independent sessions, got %d", len(sessions))
	}
	var currentSession string
	var oldSession string
	for _, item := range sessions {
		v := item.(map[string]any)
		if len(v) != 5 {
			t.Fatal("session data leak")
		}
		if v["current"] == true {
			currentSession = v["sessionId"].(string)
		} else {
			oldSession = v["sessionId"].(string)
		}
	}
	if currentSession == "" || oldSession == "" {
		t.Fatal("current session not marked")
	}
	if oldSession != oldAssertion["sessionId"] {
		t.Fatal("revocation fixture session mismatch")
	}
	post("/api/auth/sessions/revoke", map[string]any{"sessionId": oldSession}, true, 200)
	post("/api/internal/vase-assertion/introspect", map[string]any{"token": oldAssertion["token"]}, false, 401)
	sessions = request("GET", "/api/auth/sessions", "", nil, true, 200)["sessions"].([]any)
	if len(sessions) != 1 {
		t.Fatal("session revocation ineffective")
	}
	// Account A cannot revoke an unrelated random session.
	post("/api/auth/sessions/revoke", map[string]any{"sessionId": uuid.NewString()}, true, 200)
	login(fixtureEmail, "wrong", false)
	login(newEmail(), "unknown", false)
	assertion := post("/api/auth/vase-assertion", map[string]any{"scopes": []string{"wallet-backup:read", "wallet-backup:write"}}, true, 200)
	claims := post("/api/internal/vase-assertion/introspect", map[string]any{"token": assertion["token"]}, false, 200)
	if claims["issuer"] != authorityIssuer || claims["audience"] != vaseAudience || claims["subject"] != enrolled["accountId"] || len(claims["credentials"].([]any)) != 1 {
		t.Fatal("assertion metadata incorrect")
	}
	// Untrusted origins are rejected before state mutation.
	request("POST", "/api/auth/vase-assertion", "https://untrusted.example.test", map[string]any{"scopes": []string{"wallet-backup:write"}}, true, 403)
	pending, newRecord, newExport := reg("change", "fixture-new-password", "", true)
	pendingClaims := post("/api/internal/vase-assertion/introspect", map[string]any{"token": assertion["token"]}, false, 200)
	if len(pendingClaims["credentials"].([]any)) != 2 {
		t.Fatal("pending wrapper missing")
	}
	ready = false
	finish(pending, newRecord, true, 409)
	if checked != 1 || getAccount(200)["opaqueCredentialId"] != enrolled["credentialId"] {
		t.Fatal("unchecked activation occurred")
	}
	ready = true
	changed := finish(pending, newRecord, true, 200)
	if changed["credentialId"] == enrolled["credentialId"] || changed["credentialEpoch"] == enrolled["credentialEpoch"] || checked != 2 {
		t.Fatal("credential rotation incorrect")
	}
	post("/api/internal/vase-assertion/introspect", map[string]any{"token": assertion["token"]}, false, 401)
	login(fixtureEmail, "fixture-long-password", false)
	if _, ex := login(fixtureEmail, "fixture-new-password", true); !bytes.Equal(ex, newExport) {
		t.Fatal("rotated export mismatch")
	}
	abandoned, _, _ := reg("change", "fixture-abandoned-password", "", true)
	post("/api/auth/opaque/register/cancel", map[string]any{"flowId": abandoned["flowId"]}, true, 200)
	if cancelled != 1 {
		t.Fatal("rotation cancellation not reconciled")
	}
	email2 := newEmail()
	post("/api/auth/email-change/start", map[string]any{"email": email2}, true, 200)
	if emailToken == "" {
		t.Fatal("email verification link missing")
	}
	post("/api/auth/email-change/finish", map[string]any{"token": emailToken}, true, 200)
	login(fixtureEmail, "fixture-new-password", false)
	newIdentity, ex := login(email2, "fixture-new-password", true)
	if newIdentity["accountId"] != enrolled["accountId"] || !bytes.Equal(ex, newExport) {
		t.Fatal("email change altered wallet/key identity")
	}
	// Legacy reset cannot downgrade a migrated account's OPAQUE record.
	reset, resetDigest := newAuthorityToken()
	if _, err = s.pool.Exec(ctx, `INSERT INTO citizens.password_resets(account_id,token_digest,expires_at) VALUES($1,$2,clock_timestamp()+interval '15 minutes')`, enrolled["accountId"], resetDigest[:]); err != nil {
		t.Fatal(err)
	}
	resetRegistration, resetRecord, _ := reg("reset", "fixture-recovery-password", reset, false)
	resetDone := finish(resetRegistration, resetRecord, false, 200)
	if resetDone["credentialId"] == changed["credentialId"] {
		t.Fatal("reset reused wrapping identity")
	}
	login(email2, "fixture-recovery-password", true)
	post("/api/auth/sign-out", map[string]any{}, true, 200)
	getAccount(401)

	// Verified legacy account migrates without changing UUID and old password
	// authorization is removed before a new strong session is issued.
	legacyEmail, legacyID := newEmail(), uuid.NewString()
	legacyPassword := "fixture-legacy-password"
	if _, err = s.pool.Exec(ctx, `INSERT INTO citizens.accounts(id,email,name,password_hash,created_at,email_verified_at) VALUES($1,$2,'Fixture',$3,clock_timestamp(),clock_timestamp())`, legacyID, legacyEmail, passwordHash(legacyPassword)); err != nil {
		t.Fatal(err)
	}
	post("/api/auth/sign-in/email", map[string]any{"email": legacyEmail, "password": legacyPassword}, false, 200)
	post("/api/auth/vase-assertion", map[string]any{"scopes": []string{"wallet-backup:write"}}, true, 401)
	migrate, migrateRecord, _ := reg("migrate", legacyPassword, "", true)
	migrated := finish(migrate, migrateRecord, true, 200)
	if migrated["accountId"] != legacyID || getAccount(200)["hasLegacyPassword"] != false {
		t.Fatal("legacy migration changed identity or retained old credential")
	}
	post("/api/auth/sign-in/email", map[string]any{"email": legacyEmail, "password": legacyPassword}, false, 401)
	login(legacyEmail, legacyPassword, true)
	global := c.digest("authority-global", "all")
	if _, err = s.pool.Exec(ctx, `UPDATE citizens.authority_rate_limits SET hits=1200,expires_at=clock_timestamp()+interval '1 minute' WHERE rate_key=$1`, global[:]); err != nil {
		t.Fatal(err)
	}
	before := c.digest("opaque-login:subject", "new-global-limited@example.test")
	r := httptest.NewRequest("POST", origin+"/api/auth/opaque/login/start", nil)
	allowed, err := s.opaqueRate(ctx, r, c, "opaque-login", "new-global-limited@example.test")
	if err != nil || allowed {
		t.Fatal("global admission limit bypassed")
	}
	var allocated bool
	if err = s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM citizens.authority_rate_limits WHERE rate_key=$1)`, before[:]).Scan(&allocated); err != nil || allocated {
		t.Fatal("global denial allocated a new subject row")
	}
	post("/api/auth/sign-in/email", map[string]any{"email": legacyEmail, "password": legacyPassword}, false, 429)
}

func TestHostedSharedAuthorityQualification(t *testing.T) {
	secret := tokenEncoding.EncodeToString(bytes.Repeat([]byte{12}, 32))
	if _, err := newHostedEdge("https://localhost:18444", "upstream.example.test", secret); err == nil {
		t.Fatal("ordinary hosted edge allowed local origin")
	}
	edge, err := newHostedEdgeQualified("https://localhost:18444", "upstream.example.test", secret, true)
	if err != nil {
		t.Fatal(err)
	}
	if err = edge.configureWalletOrigin("https://localhost:18443"); err != nil {
		t.Fatal(err)
	}
	if err = edge.configureWalletOrigin("https://localhost:9999"); err == nil {
		t.Fatal("arbitrary local origin accepted")
	}
	if !edge.originAllowed("https://localhost:18443") || !edge.originAllowed("https://localhost:18444") || edge.originAllowed("https://wallet.lotus.net") {
		t.Fatal("local origin set not exact")
	}
	t.Setenv("LOTUS_CITIZENS_HOSTED_AUTH", "1")
	t.Setenv("LOTUS_CITIZENS_LOCAL_QUALIFICATION", "1")
	t.Setenv("LOTUS_CITIZENS_TARGET_ENV", "prod")
	t.Setenv("LOTUS_CITIZENS_ORIGIN", "https://localhost:18444")
	t.Setenv("LOTUS_CITIZENS_WALLET_ORIGIN", "https://localhost:18443")
	if _, err = hostedCitizensFromEnvironment(); err == nil {
		t.Fatal("production accepted local qualification")
	}
}

func TestSharedAuthorityHostedNoLegacyRegistration(t *testing.T) {
	s := &signup{sharedAuthEnabled: true}
	for _, handler := range []http.HandlerFunc{s.completeHostedEnrollment, s.resetPassword} {
		// No service or database is needed: activated runtime rejects the
		// obsolete password-bearing operations before decoding their body.
		w := httptest.NewRecorder()
		handler(w, httptest.NewRequest("POST", "https://lotus.net/", strings.NewReader("{}")))
		if w.Code != http.StatusConflict {
			t.Fatal("activated runtime accepted legacy completion")
		}
	}
	secret := tokenEncoding.EncodeToString(bytes.Repeat([]byte{12}, 32))
	edge, err := newHostedEdge("https://lotus.net", "upstream.example.test", secret)
	if err != nil {
		t.Fatal(err)
	}
	if err = edge.configureWalletOrigin("https://wallet.lotus.net"); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]bool{"/api/auth/account": true, "/api/member": false} {
		r := httptest.NewRequest("GET", "https://upstream.example.test"+path, nil)
		r.Header.Set("Origin", "https://wallet.lotus.net")
		r.Header.Set(hostedEdgeHeader, secret)
		r.Header.Set(hostedVisitorHeader, "192.0.2.1")
		if _, ok := edge.authorize(r); ok != want {
			t.Fatal("wallet origin route scope incorrect")
		}
	}
}

func TestSharedAuthorityVaseSecretOptional(t *testing.T) {
	c := testAuthoritySetup(t)
	if !c.hasVaseSecret {
		t.Fatal("configured Vase secret not recorded")
	}
	setup := os.Getenv("LOTUS_CITIZENS_OPAQUE_SETUP")
	t.Setenv("LOTUS_CITIZENS_VASE_ASSERTION_SECRET", "")
	c, err := sharedAuthFromEnvironment()
	if err != nil || c == nil || c.hasVaseSecret {
		t.Fatalf("missing Vase secret must leave introspection disabled: %v", err)
	}
	t.Setenv("LOTUS_CITIZENS_OPAQUE_SETUP", setup)
	t.Setenv("LOTUS_CITIZENS_VASE_ASSERTION_SECRET", "not-valid")
	if _, err := sharedAuthFromEnvironment(); err == nil {
		t.Fatal("invalid Vase secret accepted")
	}
}
