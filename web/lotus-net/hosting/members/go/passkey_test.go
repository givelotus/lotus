package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/fxamacker/cbor/v2"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	passkeyTestOrigin = "https://lotus.example.test"
	passkeyTestWallet = "https://wallet.lotus.example.test"
	passkeyTestRPID   = "lotus.example.test"
	testAuthCookie    = hostedSessionCookie
)

// A disposable software authenticator with synthetic keys, used only by
// integration tests. It exercises real WebAuthn verification of a valid
// attestation object and signature by the maintained library.
type syntheticPasskey struct {
	key     *ecdsa.PrivateKey
	rawID   []byte
	userID  string
	counter uint32
}

func newSyntheticPasskey(t *testing.T) *syntheticPasskey {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		t.Fatal(err)
	}
	return &syntheticPasskey{key: key, rawID: raw[:]}
}

type mockOptions struct {
	Challenge string `json:"challenge"`
	User      struct {
		ID string `json:"id"`
	} `json:"user"`
	RelyingPartyID   string `json:"rpId"`
	UserVerification string `json:"userVerification"`
	Extensions       struct {
		PRF struct {
			Eval struct {
				First string `json:"first"`
			} `json:"eval"`
		} `json:"prf"`
	} `json:"extensions"`
}

func decodePasskeyOptions(t *testing.T, begin passkeyBeginResponse) mockOptions {
	t.Helper()
	var options mockOptions
	if err := json.Unmarshal(begin.PublicKey, &options); err != nil || options.Challenge == "" || begin.ChallengeID == "" {
		t.Fatal("missing WebAuthn ceremony options", err)
	}
	wantPRF := tokenEncoding.EncodeToString(passkeyPRFInput().First)
	if options.Extensions.PRF.Eval.First != wantPRF {
		t.Fatal("wrong WebAuthn PRF input")
	}
	return options
}

func (a *syntheticPasskey) registration(t *testing.T, origin string, begin passkeyBeginResponse) passkeyFinishRequest {
	t.Helper()
	options := decodePasskeyOptions(t, begin)
	a.userID = options.User.ID
	if a.userID == "" {
		t.Fatal("missing immutable user handle")
	}
	client, err := json.Marshal(map[string]any{
		"type": "webauthn.create", "challenge": options.Challenge, "origin": origin, "crossOrigin": false,
	})
	if err != nil {
		t.Fatal(err)
	}
	rawID := tokenEncoding.EncodeToString(a.rawID)
	rpHash := sha256.Sum256([]byte(passkeyTestRPID))
	pub, err := cbor.Marshal(map[int]any{
		1: 2, 3: -7, -1: 1,
		-2: a.key.X.FillBytes(make([]byte, 32)), -3: a.key.Y.FillBytes(make([]byte, 32)),
	})
	if err != nil {
		t.Fatal(err)
	}
	authenticatorData := append(rpHash[:], 0x45) // UP, UV, attested credential data
	authenticatorData = binary.BigEndian.AppendUint32(authenticatorData, 0)
	authenticatorData = append(authenticatorData, make([]byte, 16)...)
	authenticatorData = binary.BigEndian.AppendUint16(authenticatorData, uint16(len(a.rawID)))
	authenticatorData = append(authenticatorData, a.rawID...)
	authenticatorData = append(authenticatorData, pub...)
	attestation, err := cbor.Marshal(map[string]any{"fmt": "none", "authData": authenticatorData, "attStmt": map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	response, err := json.Marshal(map[string]any{
		"id": rawID, "rawId": rawID, "type": "public-key",
		"response": map[string]any{
			"clientDataJSON": tokenEncoding.EncodeToString(client), "attestationObject": tokenEncoding.EncodeToString(attestation),
			"transports": []string{"internal"},
		},
		"clientExtensionResults": map[string]any{
			"credProps": map[string]bool{"rk": true},
			"prf":       map[string]bool{"enabled": true},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return passkeyFinishRequest{ChallengeID: begin.ChallengeID, Credential: response}
}

func (a *syntheticPasskey) assertion(t *testing.T, origin string, begin passkeyBeginResponse) passkeyFinishRequest {
	t.Helper()
	options := decodePasskeyOptions(t, begin)
	if options.UserVerification != "required" || options.RelyingPartyID != passkeyTestRPID {
		t.Fatal("passkey login failed to request user verification and RP binding")
	}
	client, err := json.Marshal(map[string]any{
		"type": "webauthn.get", "challenge": options.Challenge, "origin": origin, "crossOrigin": false,
	})
	if err != nil {
		t.Fatal(err)
	}
	a.counter++
	rpHash := sha256.Sum256([]byte(passkeyTestRPID))
	data := append(rpHash[:], 0x05) // UP, UV
	data = binary.BigEndian.AppendUint32(data, a.counter)
	clientHash := sha256.Sum256(client)
	digest := sha256.Sum256(append(bytes.Clone(data), clientHash[:]...))
	signature, err := ecdsa.SignASN1(rand.Reader, a.key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	rawID := tokenEncoding.EncodeToString(a.rawID)
	response, err := json.Marshal(map[string]any{
		"id": rawID, "rawId": rawID, "type": "public-key",
		"response": map[string]any{
			"clientDataJSON":    tokenEncoding.EncodeToString(client),
			"authenticatorData": tokenEncoding.EncodeToString(data),
			"signature":         tokenEncoding.EncodeToString(signature),
			"userHandle":        a.userID,
		},
		"clientExtensionResults": map[string]any{},
	})
	if err != nil {
		t.Fatal(err)
	}
	return passkeyFinishRequest{ChallengeID: begin.ChallengeID, Credential: response}
}

func passkeyTestAuthority(pool *pgxpool.Pool) *signup {
	origin, _ := url.Parse(passkeyTestOrigin)
	return &signup{pool: pool, origin: origin, passkeyRPID: passkeyTestRPID}
}

func passkeyTestHooks(pool *pgxpool.Pool) passkeyHooks {
	authority := passkeyTestAuthority(pool)
	return passkeyHooks{
		current: func(ctx context.Context, r *http.Request, fresh bool) (passkeyPrincipal, error) {
			session, err := authority.authSession(ctx, r, fresh)
			if err != nil {
				return passkeyPrincipal{}, err
			}
			return passkeyPrincipal{AccountID: session.AccountID, Epoch: session.CredentialEpoch, Digest: session.Digest}, nil
		},
		login: newAuthoritySession,
		setCookie: func(w http.ResponseWriter, token string) {
			authority.setSessionCookie(w, token, int(sessionLifetime/time.Second))
		},
		clearCookie:    func(w http.ResponseWriter) { authority.setSessionCookie(w, "", -1) },
		previousDigest: authority.sessionDigest,
		authorize: func(r *http.Request, origin string) ([32]byte, bool) {
			if r.Header.Get("Test-Trusted-Edge") != "yes" {
				return [32]byte{}, false
			}
			return sha256.Sum256([]byte(r.Header.Get("Test-Visitor"))), true
		},
	}
}

func newPasskeyTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("LOTUS_CITIZENS_PASSKEY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_PASSKEY_TEST_DATABASE_URL to an empty disposable Unix socket PostgreSQL database named lotus_passkey_test*")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil || !filepath.IsAbs(config.ConnConfig.Host) || !strings.HasPrefix(config.ConnConfig.Database, "lotus_passkey_test") || len(config.ConnConfig.Fallbacks) != 0 {
		t.Fatal("passkey integration test requires a disposable Unix socket PostgreSQL database named lotus_passkey_test*")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	// Exercise the actual ordered migration and prepared schema, not a
	// hand-built approximation. No destructive cleanup: require a new DB.
	var empty bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('citizens.accounts') IS NULL`).Scan(&empty); err != nil || !empty {
		t.Fatal("passkey integration fixture is not empty", err)
	}
	if err = migrateSignup(ctx, pool); err != nil {
		t.Fatal("prepare isolated passkey schema:", err)
	}
	if err := preparedCitizensSchema(ctx, pool); err != nil {
		t.Fatal("check isolated passkey schema:", err)
	}
	return pool
}

type passkeyTestBrowser struct {
	routes  http.Handler
	origin  string
	visitor string
	cookies map[string]*http.Cookie
}

func (b *passkeyTestBrowser) request(method, path string, body any) *httptest.ResponseRecorder {
	reqBody, err := json.Marshal(body)
	if err != nil {
		panic(err)
	}
	req := httptest.NewRequest(method, b.origin+passkeyPrefix+path, bytes.NewReader(reqBody))
	req.Header.Set("Origin", b.origin)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Test-Trusted-Edge", "yes")
	req.Header.Set("Test-Visitor", b.visitor)
	for _, cookie := range b.cookies {
		req.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	b.routes.ServeHTTP(w, req)
	for _, cookie := range w.Result().Cookies() {
		if cookie.MaxAge < 0 {
			delete(b.cookies, cookie.Name)
		} else {
			b.cookies[cookie.Name] = cookie
		}
	}
	return w
}

func newTestBrowser(routes http.Handler, origin, visitor string) *passkeyTestBrowser {
	return &passkeyTestBrowser{routes: routes, origin: origin, visitor: visitor, cookies: make(map[string]*http.Cookie)}
}

func requirePasskeyStatus(t *testing.T, r *httptest.ResponseRecorder, status int) {
	t.Helper()
	if r.Code != status {
		t.Fatalf("expected status %d, got %d: %s", status, r.Code, r.Body.String())
	}
}

func beginPasskey(t *testing.T, b *passkeyTestBrowser, register bool) passkeyBeginResponse {
	t.Helper()
	path, body := "login/begin", any(struct{}{})
	if register {
		path, body = "register/begin", map[string]string{"label": "Shared device"}
	}
	res := b.request(http.MethodPost, path, body)
	requirePasskeyStatus(t, res, http.StatusOK)
	var begin passkeyBeginResponse
	if err := json.Unmarshal(res.Body.Bytes(), &begin); err != nil {
		t.Fatal(err)
	}
	return begin
}

func finishPasskey(t *testing.T, b *passkeyTestBrowser, path string, finish passkeyFinishRequest) passkeyFinishResponse {
	t.Helper()
	res := b.request(http.MethodPost, path, finish)
	requirePasskeyStatus(t, res, http.StatusOK)
	var response passkeyFinishResponse
	if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.KeyEpoch != 1 || response.AccountID == "" || response.CredentialID == "" || response.PublicCredentialID == "" {
		t.Fatal("missing wallet wrap binding metadata")
	}
	return response
}

func seedTestAccount(t *testing.T, pool *pgxpool.Pool, b *passkeyTestBrowser, verified bool) pgtype.UUID {
	t.Helper()
	id, err := newPasskeyID()
	if err != nil {
		t.Fatal(err)
	}
	token, hash, err := newPasskeyHandle()
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	_, err = pool.Exec(ctx, `
		INSERT INTO citizens.accounts(id,email,name,password_hash,created_at,email_verified_at)
		VALUES ($1,$2,'Test account','test-legacy-hash',statement_timestamp(),CASE WHEN $3 THEN statement_timestamp() ELSE NULL END)`,
		id, id.String()+"@example.test", verified)
	if err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `INSERT INTO citizens.sessions(token_digest,account_id,created_at,expires_at) VALUES ($1,$2,statement_timestamp(),statement_timestamp()+interval '1 hour')`, hash[:], id)
	if err != nil {
		t.Fatal(err)
	}
	b.cookies[testAuthCookie] = &http.Cookie{Name: testAuthCookie, Value: token}
	return id
}

func TestPasskeyConfigRejectsUntrustedDomains(t *testing.T) {
	pool := new(pgxpool.Pool) // no queries in config construction
	hooks := passkeyTestHooks(pool)
	for _, cfg := range []passkeyConfig{
		{RPID: "test", Origins: []string{"https://lotus.test"}},
		{RPID: "co.uk", Origins: []string{"https://lotus.co.uk"}},
		{RPID: passkeyTestRPID, Origins: []string{"https://" + passkeyTestRPID + ".evil.test"}},
		{RPID: passkeyTestRPID, Origins: []string{"http://" + passkeyTestRPID}},
		{RPID: passkeyTestRPID, Origins: []string{passkeyTestOrigin + "/"}},
		{RPID: passkeyTestRPID, Origins: []string{"https://user@" + passkeyTestRPID}},
		{RPID: passkeyTestRPID, Origins: []string{passkeyTestOrigin, passkeyTestOrigin}},
		{RPID: "localhost", Origins: []string{passkeyTestOrigin}},
	} {
		if _, err := newPasskeyService(pool, cfg, hooks); err == nil {
			t.Errorf("accepted untrusted configuration: %+v", cfg)
		}
	}
	for _, cfg := range []passkeyConfig{
		{RPID: passkeyTestRPID, Origins: []string{passkeyTestOrigin, passkeyTestWallet}},
		{RPID: "localhost", Origins: []string{"https://localhost:8541"}},
	} {
		if _, err := newPasskeyService(pool, cfg, hooks); err != nil {
			t.Errorf("rejected explicit trusted configuration: %v", err)
		}
	}
}

func TestPasskeyPostgreSQLCeremonies(t *testing.T) {
	pool := newPasskeyTestPool(t)
	service, err := newPasskeyService(pool, passkeyConfig{RPID: passkeyTestRPID, Origins: []string{passkeyTestOrigin, passkeyTestWallet}}, passkeyTestHooks(pool))
	if err != nil {
		t.Fatal(err)
	}
	routes := http.NewServeMux()
	service.register(routes)
	accountBrowser := newTestBrowser(routes, passkeyTestOrigin, "a")
	accountID := seedTestAccount(t, pool, accountBrowser, true)
	secondBrowser := newTestBrowser(routes, passkeyTestWallet, "b")
	otherBrowser := newTestBrowser(routes, passkeyTestOrigin, "other")
	otherID := seedTestAccount(t, pool, otherBrowser, true)
	unverifiedBrowser := newTestBrowser(routes, passkeyTestOrigin, "unverified")
	seedTestAccount(t, pool, unverifiedBrowser, false)
	requirePasskeyStatus(t, unverifiedBrowser.request(http.MethodPost, "register/begin", map[string]string{"label": "No"}), http.StatusUnauthorized)
	requirePasskeyStatus(t, newTestBrowser(routes, "https://evil.test", "evil").request(http.MethodPost, "login/begin", struct{}{}), http.StatusForbidden)
	requirePasskeyStatus(t, secondBrowser.request(http.MethodPost, "register/begin", map[string]string{"label": "No session"}), http.StatusUnauthorized)

	authenticator := newSyntheticPasskey(t)
	register := beginPasskey(t, accountBrowser, true)
	finish := authenticator.registration(t, passkeyTestOrigin, register)
	// A fresh authenticated but different account cannot finish this registration.
	otherBrowser.cookies[passkeyBrowserCookie(passkeyTestOrigin)] = accountBrowser.cookies[passkeyBrowserCookie(passkeyTestOrigin)]
	requirePasskeyStatus(t, otherBrowser.request(http.MethodPost, "register/finish", finish), http.StatusBadRequest)
	first := finishPasskey(t, accountBrowser, "register/finish", finish)
	if first.AccountID != accountID.String() || first.PublicCredentialID != tokenEncoding.EncodeToString(authenticator.rawID) || first.CredentialID == first.PublicCredentialID || first.CredentialEpoch != 1 {
		t.Fatal("registration binding mismatch")
	}
	// Once a real shared credential is enrolled, the final authority must
	// remain ready; the legacy preactivation bridge intentionally would not.
	requireActivatedAuthorityReadiness(t, pool)
	testActivatedAuthorityMigrationLedger(t, pool)
	requirePasskeyStatus(t, accountBrowser.request(http.MethodPost, "register/finish", finish), http.StatusBadRequest)
	list := accountBrowser.request(http.MethodGet, "list", nil)
	requirePasskeyStatus(t, list, http.StatusOK)
	if !strings.Contains(list.Body.String(), first.CredentialID) || strings.Contains(list.Body.String(), "publicKey") {
		t.Fatal("unsafe credential list")
	}
	if strings.Contains(otherBrowser.request(http.MethodGet, "list", nil).Body.String(), first.CredentialID) {
		t.Fatal("cross-account credential disclosure")
	}
	requirePasskeyStatus(t, otherBrowser.request(http.MethodPost, "remove", map[string]string{"credentialId": first.CredentialID}), http.StatusBadRequest)

	// Discoverable login uses RP-scoped credential data and the account's
	// immutable WebAuthn handle; a second allowed origin can authenticate it.
	login := beginPasskey(t, secondBrowser, false)
	assertion := authenticator.assertion(t, passkeyTestWallet, login)
	// A different browser (same origin) cannot consume this ceremony.
	thirdBrowser := newTestBrowser(routes, passkeyTestWallet, "three")
	requirePasskeyStatus(t, thirdBrowser.request(http.MethodPost, "login/finish", assertion), http.StatusBadRequest)
	// Another allowed origin cannot use the ceremony even with its token+cookie.
	cross := newTestBrowser(routes, passkeyTestOrigin, "cross")
	cross.cookies[passkeyBrowserCookie(passkeyTestOrigin)] = secondBrowser.cookies[passkeyBrowserCookie(passkeyTestWallet)]
	requirePasskeyStatus(t, cross.request(http.MethodPost, "login/finish", assertion), http.StatusBadRequest)
	restored := finishPasskey(t, secondBrowser, "login/finish", assertion)
	if restored != first {
		t.Fatal("shared cross-origin login returned different account/wrap identity")
	}
	requirePasskeyStatus(t, secondBrowser.request(http.MethodPost, "login/finish", assertion), http.StatusBadRequest)

	// The passkey login must produce a strong session in the single account
	// authority, with a Vase assertion exposing its stable wrapper identity.
	authority := passkeyTestAuthority(pool)
	issueReq := httptest.NewRequest(http.MethodPost, passkeyTestWallet+"/api/auth/vase/assertion", strings.NewReader(`{"scopes":["wallet-backup:write"]}`))
	issueReq.AddCookie(secondBrowser.cookies[testAuthCookie])
	issueRes := httptest.NewRecorder()
	authority.issueVaseAssertion(issueRes, issueReq)
	requirePasskeyStatus(t, issueRes, http.StatusOK)
	var issued struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(issueRes.Body.Bytes(), &issued); err != nil || issued.Token == "" {
		t.Fatal("missing wallet assertion", err)
	}
	introspect := func() *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"token": issued.Token})
		req := httptest.NewRequest(http.MethodPost, "https://internal.example.test/api/internal/vase-assertion/introspect", bytes.NewReader(body))
		res := httptest.NewRecorder()
		authority.introspectVaseAssertion(res, req)
		return res
	}
	claimsRes := introspect()
	requirePasskeyStatus(t, claimsRes, http.StatusOK)
	var claims vaseAssertionClaims
	if err := json.Unmarshal(claimsRes.Body.Bytes(), &claims); err != nil || claims.Subject != first.AccountID ||
		claims.CredentialEpoch != first.CredentialEpoch || len(claims.Credentials) != 1 ||
		claims.Credentials[0] != (authorityWrappingCredential{"webauthn-prf", first.CredentialID, 1, false}) {
		t.Fatal("shared authority did not attest enrolled passkey", err)
	}

	// An expired ceremony and an assertion signed at the wrong allowed
	// origin must fail even when the request's Origin header is trusted.
	expired := beginPasskey(t, secondBrowser, false)
	digest, _ := passkeyDigest(expired.ChallengeID)
	if _, err := pool.Exec(context.Background(), `UPDATE citizens.passkey_ceremonies SET expires_at=clock_timestamp()-interval '1 second' WHERE token_digest=$1`, digest[:]); err != nil {
		t.Fatal(err)
	}
	requirePasskeyStatus(t, secondBrowser.request(http.MethodPost, "login/finish", authenticator.assertion(t, passkeyTestWallet, expired)), http.StatusBadRequest)
	wrongOrigin := beginPasskey(t, secondBrowser, false)
	requirePasskeyStatus(t, secondBrowser.request(http.MethodPost, "login/finish", authenticator.assertion(t, passkeyTestOrigin, wrongOrigin)), http.StatusBadRequest)
	requirePasskeyStatus(t, secondBrowser.request(http.MethodPost, "login/finish", authenticator.assertion(t, passkeyTestWallet, wrongOrigin)), http.StatusBadRequest)

	// This is a deliberate defensive test: reject the prohibited PRF output
	// field before persistence; no real secret material participates.
	secretProbe := beginPasskey(t, secondBrowser, false)
	probe := authenticator.assertion(t, passkeyTestWallet, secretProbe)
	var raw map[string]any
	if json.Unmarshal(probe.Credential, &raw) != nil {
		t.Fatal("fixture JSON")
	}
	raw["clientExtensionResults"] = map[string]any{"prf": map[string]any{"results": map[string]string{"first": tokenEncoding.EncodeToString(bytes.Repeat([]byte{17}, 32))}}}
	probe.Credential, _ = json.Marshal(raw)
	requirePasskeyStatus(t, secondBrowser.request(http.MethodPost, "login/finish", probe), http.StatusBadRequest)

	// Race two legitimate replicas of a single finished ceremony. Only one
	// may issue a session; cookie snapshots avoid fixture races.
	raceLogin := beginPasskey(t, secondBrowser, false)
	raceAssertion := authenticator.assertion(t, passkeyTestWallet, raceLogin)
	var wg sync.WaitGroup
	statuses := make(chan int, 2)
	for i := 0; i < 2; i++ {
		clone := newTestBrowser(routes, passkeyTestWallet, fmt.Sprintf("race-%d", i))
		for k, v := range secondBrowser.cookies {
			clone.cookies[k] = v
		}
		wg.Go(func() { statuses <- clone.request(http.MethodPost, "login/finish", raceAssertion).Code })
	}
	wg.Wait()
	close(statuses)
	ok, bad := 0, 0
	for status := range statuses {
		if status == 200 {
			ok++
		} else if status == 400 {
			bad++
		}
	}
	if ok != 1 || bad != 1 {
		t.Fatalf("expected one winner and one consumed challenge; got %d/%d", ok, bad)
	}

	// Listing tolerates a long-lived authenticated account session, but
	// enrollment/removal require fresh authentication. Reauthentication
	// retires the old session and changes the ceremony browser context.
	token, _ := passkeyDigest(accountBrowser.cookies[testAuthCookie].Value)
	if _, err := pool.Exec(context.Background(), `UPDATE citizens.sessions SET created_at=clock_timestamp()-interval '10 minutes' WHERE token_digest=$1`, token[:]); err != nil {
		t.Fatal(err)
	}
	requirePasskeyStatus(t, accountBrowser.request(http.MethodGet, "list", nil), http.StatusOK)
	requirePasskeyStatus(t, accountBrowser.request(http.MethodPost, "register/begin", map[string]string{"label": "Stale"}), http.StatusUnauthorized)
	requirePasskeyStatus(t, accountBrowser.request(http.MethodPost, "remove", map[string]string{"credentialId": first.CredentialID}), http.StatusUnauthorized)
	finishPasskey(t, accountBrowser, "login/finish", authenticator.assertion(t, passkeyTestOrigin, beginPasskey(t, accountBrowser, false)))

	// A second distinct credential remains in the same authority account, with
	// stable independent UUIDs for wallet encryption wrappers.
	secondAuth := newSyntheticPasskey(t)
	second := finishPasskey(t, accountBrowser, "register/finish", secondAuth.registration(t, passkeyTestOrigin, beginPasskey(t, accountBrowser, true)))
	if first.AccountID != second.AccountID || first.CredentialID == second.CredentialID {
		t.Fatal("second passkey identity collision")
	}
	// A durable (even expired) pending OPAQUE change holds the account
	// epoch until its remotely frozen wallet backup is reconciled. Guard
	// removal under the same account row lock as pending change creation.
	ctx := context.Background()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT 1 FROM citizens.accounts WHERE id=$1 FOR UPDATE`, accountID); err != nil {
		t.Fatal(err)
	}
	status := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		status <- accountBrowser.request(http.MethodPost, "remove", map[string]string{"credentialId": first.CredentialID})
	}()
	_, pendingDigest, err := newPasskeyHandle()
	if err != nil {
		t.Fatal(err)
	}
	pendingID, err := newPasskeyID()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO citizens.opaque_flows (token_digest,kind,account_id,credential_id,epoch,origin,expires_at)
		VALUES ($1,'change',$2,$3,2,$4,clock_timestamp()-interval '1 second')`, pendingDigest[:], accountID, pendingID, passkeyTestOrigin); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	requirePasskeyStatus(t, <-status, http.StatusConflict)
	var unchangedEpoch int64
	var unchangedCredentials, unchangedRotation int
	if err := pool.QueryRow(ctx, `
		SELECT credential_epoch, (SELECT count(*) FROM citizens.passkeys WHERE account_id=$1),
		       (SELECT count(*) FROM citizens.opaque_flows WHERE account_id=$1 AND kind='change')
		FROM citizens.accounts WHERE id=$1`, accountID).Scan(&unchangedEpoch, &unchangedCredentials, &unchangedRotation); err != nil ||
		unchangedEpoch != 1 || unchangedCredentials != 2 || unchangedRotation != 1 {
		t.Fatal("removal disturbed a pending rotation", err)
	}
	requirePasskeyStatus(t, accountBrowser.request(http.MethodGet, "list", nil), http.StatusOK)
	if _, err := pool.Exec(ctx, `DELETE FROM citizens.opaque_flows WHERE account_id=$1`, accountID); err != nil {
		t.Fatal(err)
	}
	// Issue an assertion from this current session immediately before
	// removal, so its later rejection proves the epoch/session mutation.
	freshIssue := httptest.NewRequest(http.MethodPost, passkeyTestOrigin+"/api/auth/vase/assertion", strings.NewReader(`{"scopes":["wallet-backup:read"]}`))
	freshIssue.AddCookie(accountBrowser.cookies[testAuthCookie])
	freshResponse := httptest.NewRecorder()
	authority.issueVaseAssertion(freshResponse, freshIssue)
	requirePasskeyStatus(t, freshResponse, http.StatusOK)
	if err := json.Unmarshal(freshResponse.Body.Bytes(), &issued); err != nil {
		t.Fatal(err)
	}
	requirePasskeyStatus(t, introspect(), http.StatusOK)
	oldRegistration := beginPasskey(t, accountBrowser, true)
	thirdAuth := newSyntheticPasskey(t)
	oldFinish := thirdAuth.registration(t, passkeyTestOrigin, oldRegistration)
	requirePasskeyStatus(t, accountBrowser.request(http.MethodPost, "remove", map[string]string{"credentialId": first.CredentialID}), http.StatusOK)
	requirePasskeyStatus(t, accountBrowser.request(http.MethodPost, "register/finish", oldFinish), http.StatusUnauthorized)
	requirePasskeyStatus(t, secondBrowser.request(http.MethodGet, "list", nil), http.StatusUnauthorized)
	requirePasskeyStatus(t, introspect(), http.StatusUnauthorized)
	// Revoked credential fails, remaining credential succeeds at new epoch.
	denied := authenticator.assertion(t, passkeyTestWallet, beginPasskey(t, secondBrowser, false))
	requirePasskeyStatus(t, secondBrowser.request(http.MethodPost, "login/finish", denied), http.StatusBadRequest)
	recovered := finishPasskey(t, accountBrowser, "login/finish", secondAuth.assertion(t, passkeyTestOrigin, beginPasskey(t, accountBrowser, false)))
	if recovered.CredentialEpoch != 2 || recovered.CredentialID != second.CredentialID {
		t.Fatal("removal did not rotate credential epoch")
	}
	var count int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM citizens.passkeys WHERE account_id=$1`, otherID).Scan(&count); err != nil || count != 0 {
		t.Fatal("cross-account mutation")
	}
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM citizens.passkeys WHERE account_id=$1`, accountID).Scan(&count); err != nil || count != 1 {
		t.Fatal("unexpected passkey count")
	}

	// A passkey-only account cannot remove its final method of signing in.
	if _, err := pool.Exec(context.Background(), `UPDATE citizens.accounts SET password_hash='' WHERE id=$1`, accountID); err != nil {
		t.Fatal(err)
	}
	requirePasskeyStatus(t, accountBrowser.request(http.MethodPost, "remove", map[string]string{"credentialId": second.CredentialID}), http.StatusConflict)
	// Real route adapter must verify the authenticated hosted edge before
	// starting any ceremony; exact RP-origin set is shared with the authority.
	var syntheticEdgeSecret [32]byte
	if _, err := rand.Read(syntheticEdgeSecret[:]); err != nil {
		t.Fatal(err)
	}
	edge, err := newHostedEdge(passkeyTestOrigin, "internal.auth.example.test", tokenEncoding.EncodeToString(syntheticEdgeSecret[:]))
	if err != nil {
		t.Fatal(err)
	}
	if err := edge.configureWalletOrigin(passkeyTestWallet); err != nil {
		t.Fatal(err)
	}
	adapted := &signup{pool: pool, origin: edge.browserOrigin, edge: edge}
	adapterMux := http.NewServeMux()
	if err := adapted.registerPasskeys(adapterMux, &sharedAuthConfig{rateKey: bytes.Repeat([]byte{7}, 32)}, passkeyTestRPID); err != nil {
		t.Fatal(err)
	}
	adapterRequest := func(origin string, authenticated bool) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, "https://internal.auth.example.test"+passkeyPrefix+"login/begin", strings.NewReader("{}"))
		request.Header.Set("Origin", origin)
		request.Header.Set("Content-Type", "application/json")
		if authenticated {
			request.Header.Set(hostedEdgeHeader, tokenEncoding.EncodeToString(syntheticEdgeSecret[:]))
			request.Header.Set(hostedVisitorHeader, "192.0.2.23")
		}
		response := httptest.NewRecorder()
		adapterMux.ServeHTTP(response, request)
		return response
	}
	requirePasskeyStatus(t, adapterRequest(passkeyTestWallet, false), http.StatusForbidden)
	requirePasskeyStatus(t, adapterRequest("https://other.lotus.example.test", true), http.StatusForbidden)
	response := adapterRequest(passkeyTestWallet, true)
	requirePasskeyStatus(t, response, http.StatusOK)
	var begin passkeyBeginResponse
	if err := json.Unmarshal(response.Body.Bytes(), &begin); err != nil {
		t.Fatal(err)
	}
	options := decodePasskeyOptions(t, begin)
	if options.RelyingPartyID != passkeyTestRPID {
		t.Fatal("wrong adapter RP")
	}
	cookies := response.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != "__Host-lotus.passkey_ceremony" || !cookies[0].HttpOnly || !cookies[0].Secure || cookies[0].Domain != "" || cookies[0].Path != "/" {
		t.Fatal("invalid challenge binding cookie")
	}

}
