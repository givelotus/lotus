package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

const adminTestUpstream = "citizens-origin.example.test"

// adminFixture is the hosted account service on a disposable database, with
// helpers to add accounts and to call it as the site does.
type adminFixture struct {
	t       *testing.T
	ctx     context.Context
	pool    *pgxpool.Pool
	mux     *http.ServeMux
	service *signup
}

func newAdminFixture(t *testing.T) *adminFixture {
	t.Helper()
	dsn := os.Getenv("LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	t.Cleanup(cancel)
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := migrateSignup(ctx, pool); err != nil {
		t.Fatal(err)
	}
	f := &adminFixture{t: t, ctx: ctx, pool: pool, mux: http.NewServeMux()}
	// Twice: every deploy runs these again.
	for range 2 {
		for _, migration := range []string{walletLinkNetworksMigration, vaseAuthMigration, loginDaysMigration, loginDaysTriggerMigration, adminsMigration, updatePostsMigration, campaignsMigration, updateBlocksMigration} {
			f.exec(migration)
		}
	}
	edge, err := newHostedEdge("https://members.example.test", adminTestUpstream, tokenEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	service := &signup{pool: pool, edge: edge, origin: edge.browserOrigin, hashes: make(chan struct{}, 2)}
	service.registerSessions(f.mux)
	service.registerAdmin(f.mux)
	if err := edge.configureDirectHosts("api.example.test"); err != nil {
		t.Fatal(err)
	}
	f.service = service
	return f
}

func (f *adminFixture) exec(sql string, args ...any) {
	f.t.Helper()
	if _, err := f.pool.Exec(f.ctx, sql, args...); err != nil {
		f.t.Fatal(err)
	}
}

// account adds a verified account and returns its id and a live session token.
func (f *adminFixture) account(email string) (uuid.UUID, string) {
	f.t.Helper()
	id := uuid.New()
	f.exec(`INSERT INTO citizens.accounts(id, email, name, password_hash, created_at, email_verified_at)
		VALUES ($1, $2, 'Admin Test', 'x', now(), now())`, id, email)
	f.t.Cleanup(func() {
		_, _ = f.pool.Exec(context.Background(), "DELETE FROM citizens.accounts WHERE id = $1", id)
		_, _ = f.pool.Exec(context.Background(), "DELETE FROM citizens.newsletter_projection WHERE email = $1", email)
	})
	raw := sha256.Sum256(id[:])
	digest := sha256.Sum256(raw[:])
	f.exec(`INSERT INTO citizens.sessions(token_digest, account_id, created_at, expires_at)
		VALUES ($1, $2, now(), now() + interval '1 day')`, digest[:], id)
	return id, tokenEncoding.EncodeToString(raw[:])
}

func (f *adminFixture) admin(email string) (uuid.UUID, string) {
	f.t.Helper()
	id, token := f.account(email)
	f.exec("INSERT INTO citizens.admins(account_id) VALUES ($1)", id)
	return id, token
}

func (f *adminFixture) call(method, path, body, token string, change func(*http.Request)) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "https://"+adminTestUpstream+path, strings.NewReader(body))
	r.Header.Set("Origin", "https://members.example.test")
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set(hostedEdgeHeader, tokenEncoding.EncodeToString(make([]byte, 32)))
	r.Header.Set(hostedVisitorHeader, "192.0.2.6")
	if token != "" {
		r.AddCookie(&http.Cookie{Name: hostedSessionCookie, Value: token})
	}
	if change != nil {
		change(r)
	}
	w := httptest.NewRecorder()
	f.mux.ServeHTTP(w, r)
	return w
}

func TestAdminPeoplePostgreSQL(t *testing.T) {
	f := newAdminFixture(t)
	const path = "/api/v1/admin/people"
	mark := uuid.NewString()[:8]
	admin, adminToken := f.admin("owner-" + mark + "@example.test")
	member, memberToken := f.account("member-" + mark + "@example.test")
	us, _ := f.account("us-" + mark + "@example.test")
	blocked, _ := f.account("blocked-" + mark + "@example.test")
	moved, _ := f.account("moved-" + mark + "@example.test")
	f.account("vase-" + mark + placeholderEmailSuffix)
	prefer := func(id uuid.UUID, subscribed bool, version string) {
		f.exec(`INSERT INTO citizens.newsletter_preferences
			(account_id, consent_email, email_verified_at, subscribed, consent_version, changed_at, revision)
			SELECT id, email, email_verified_at, $2, $3, now(), 1 FROM citizens.accounts WHERE id = $1`, id, subscribed, version)
	}
	prefer(member, false, newsletterConsentVersion)
	prefer(us, true, "default-on/1")
	prefer(blocked, true, newsletterConsentVersion)
	f.exec(`UPDATE citizens.newsletter_projection SET blocked_reason = 'unsubscribed', blocked_at = now() WHERE email = $1`, "blocked-"+mark+"@example.test")
	prefer(moved, true, newsletterConsentVersion)
	f.exec("UPDATE citizens.accounts SET email = 'moved2-' || $2 || '@example.test' WHERE id = $1", moved, mark)
	for network, address := range map[string]string{"main": typedMainnetAddress, "test": typedTestnetAddress} {
		f.exec(`INSERT INTO citizens.wallet_links(account_id, profile_id, checkpoint, address, revision)
			VALUES ($1, $2, $3, $4, 1)`, member, network, strings.Repeat("a", 64), address)
	}
	f.exec(`INSERT INTO citizens.wallet_links(account_id, profile_id, checkpoint, address, revision)
		VALUES ($1, 'test', $2, $3, 1)`, us, strings.Repeat("a", 64), typedTestnetAddress)
	f.exec("DELETE FROM citizens.login_days WHERE account_id = $1", us)

	for name, reply := range map[string]*httptest.ResponseRecorder{
		"signed out":    f.call("GET", path, "", "", nil),
		"not an admin":  f.call("GET", path, "", memberToken, nil),
		"wallet origin": f.call("GET", path, "", adminToken, func(r *http.Request) { r.Header.Set("Origin", "https://wallet.example.test") }),
		"not the edge":  f.call("GET", path, "", adminToken, func(r *http.Request) { r.Header.Del(hostedEdgeHeader) }),
	} {
		want := http.StatusNotFound
		if name == "wallet origin" || name == "not the edge" {
			want = http.StatusForbidden
		}
		if reply.Code != want || strings.Contains(reply.Body.String(), mark) {
			t.Errorf("%s: status %d, want %d", name, reply.Code, want)
		}
	}
	for token, want := range map[string]bool{adminToken: true, memberToken: false} {
		if reply := f.call("GET", "/api/member", "", token, nil); reply.Code != http.StatusOK || strings.Contains(reply.Body.String(), `"admin":true`) != want {
			t.Errorf("member answer: status %d, admin shown wrongly (want %v)", reply.Code, want)
		}
	}

	reply := f.call("GET", path, "", adminToken, nil)
	if reply.Code != http.StatusOK || reply.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, cache %q", reply.Code, reply.Header().Get("Cache-Control"))
	}
	var list struct{ People []adminPerson }
	if err := json.Unmarshal(reply.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	people := map[string]adminPerson{}
	vaseOnly := 0
	for _, person := range list.People {
		if person.Email == nil {
			vaseOnly++
		} else {
			people[strings.Split(*person.Email, "-")[0]] = person
		}
	}
	if vaseOnly == 0 || strings.Contains(reply.Body.String(), placeholderEmailSuffix) {
		t.Error("a Vase-only account shows its placeholder address")
	}
	today := time.Now().UTC().Format(time.DateOnly)
	if got := people["member"]; got.Updates || got.UpdatesBy != "member" || got.Address == nil || *got.Address != typedMainnetAddress ||
		!got.Verified || got.LastSignIn == nil || got.LastSignIn.Format(time.DateOnly) != today {
		t.Errorf("member: %+v", got)
	}
	if got := people["us"]; !got.Updates || got.UpdatesBy != "us" || got.Address != nil || got.LastSignIn != nil {
		t.Errorf("switched on by us: %+v", got)
	}
	if got := people["blocked"]; got.Updates || got.UpdatesBlocked != "unsubscribed" {
		t.Errorf("unsubscribed at the provider: %+v", got)
	}
	if got := people["moved2"]; got.Updates || got.UpdatesBy != "" {
		t.Errorf("a choice made for an earlier address still counts: %+v", got)
	}

	f.exec("UPDATE citizens.sessions SET expires_at = created_at + interval '1 microsecond' WHERE account_id = $1", admin)
	if reply := f.call("GET", path, "", adminToken, nil); reply.Code != http.StatusNotFound {
		t.Error("an expired session still opens the list:", reply.Code)
	}
	f.exec("UPDATE citizens.sessions SET expires_at = now() + interval '1 day' WHERE account_id = $1", admin)
	f.exec("DELETE FROM citizens.admins WHERE account_id = $1", admin)
	if reply := f.call("GET", path, "", adminToken, nil); reply.Code != http.StatusNotFound {
		t.Error("a removed admin still opens the list:", reply.Code)
	}
}
