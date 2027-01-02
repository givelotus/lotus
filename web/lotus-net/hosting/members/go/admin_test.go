package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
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
		for _, migration := range []string{walletLinkNetworksMigration, vaseAuthMigration, loginDaysMigration, loginDaysTriggerMigration, updatePostsMigration, campaignsMigration, updateBlocksMigration, accountRolesMigration} {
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
	f.role(id, "admin")
	return id, token
}

func (f *adminFixture) role(id uuid.UUID, role string) {
	f.t.Helper()
	f.exec("INSERT INTO citizens.account_roles(account_id, role) VALUES ($1, $2)", id, role)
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
	if got := people["owner"].Roles; !slices.Equal(got, []string{"admin"}) {
		t.Errorf("roles of the admin: %v", got)
	}
	if got := people["member"].Roles; got == nil || len(got) != 0 {
		t.Errorf("roles of a citizen: %#v", got)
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
	f.exec("DELETE FROM citizens.account_roles WHERE account_id = $1", admin)
	if reply := f.call("GET", path, "", adminToken, nil); reply.Code != http.StatusNotFound {
		t.Error("a removed admin still opens the list:", reply.Code)
	}
}

// Every route asks for its own permission, whatever the roles are called.
func TestRolePermissionsPostgreSQL(t *testing.T) {
	f := newAdminFixture(t)
	f.service.registerUpdates(f.mux, updatesMailer{})
	t.Cleanup(func() { delete(rolePermissions, "test-people"); delete(rolePermissions, "test-writer") })
	rolePermissions["test-people"] = []permission{seePeople}
	rolePermissions["test-writer"] = []permission{writeUpdates}

	routes := map[string]permission{
		"GET /api/v1/admin/people":         seePeople,
		"GET /api/v1/admin/posts":          writeUpdates,
		"PUT /api/v1/admin/posts":          writeUpdates,
		"DELETE /api/v1/admin/posts":       writeUpdates,
		"POST /api/v1/admin/posts/preview": writeUpdates,
		"POST /api/v1/admin/posts/test":    writeUpdates,
		"POST /api/v1/admin/posts/send":    sendUpdates,
	}
	for name, roles := range map[string][]string{
		"citizen": nil, "unknown": {"no-such-role"}, "people": {"test-people"}, "writer": {"test-writer"},
		"both": {"test-people", "test-writer"}, "admin": {"admin", "test-people"},
	} {
		id, token := f.account(name + "-" + uuid.NewString()[:8] + "@example.test")
		for _, role := range roles {
			f.role(id, role)
		}
		allowed := permissionsOf(roles)
		for route, needed := range routes {
			method, path, _ := strings.Cut(route, " ")
			// An empty body is refused after the permission check.
			if code := f.call(method, path, "", token, nil).Code; (code != http.StatusNotFound) != slices.Contains(allowed, needed) {
				t.Errorf("%s, %s: status %d", name, route, code)
			}
		}
		var member struct {
			Permissions []permission
			Admin       bool
		}
		if err := json.Unmarshal(f.call("GET", "/api/member", "", token, nil).Body.Bytes(), &member); err != nil ||
			!slices.Equal(member.Permissions, allowed) || member.Admin != (len(allowed) > 0) {
			t.Errorf("%s: member answer %+v %v", name, member, err)
		}
		if name == "people" {
			if body := f.call("GET", "/api/v1/admin/people", "", token, nil).Body.String(); strings.Contains(body, "test-people") || !strings.Contains(body, `"roles":null`) {
				t.Error("roles are shown without the permission to see them")
			}
		}
	}
}

// What the previous version of the server runs at each deploy, and asks at
// each admin request.
const (
	previousAdminsMigration = `CREATE TABLE IF NOT EXISTS citizens.admins (
		account_id uuid PRIMARY KEY REFERENCES citizens.accounts(id) ON DELETE CASCADE,
		added_at timestamptz NOT NULL DEFAULT statement_timestamp())`
	previousAdminQuery = `SELECT count(*) FROM citizens.accounts a JOIN citizens.admins ad ON ad.account_id = a.id WHERE a.id = $1`
)

// The admin gets in before, during and after the move from citizens.admins,
// with either version of the server, as the server's own limited role.
func TestAdminsBecomeRolesPostgreSQL(t *testing.T) {
	f := newAdminFixture(t)
	id, token := f.account("carried-" + uuid.NewString()[:8] + "@example.test")
	role := "citizens_roles_" + uuid.NewString()[:8]
	f.exec("DROP VIEW citizens.admins")
	f.exec("DROP TABLE citizens.account_roles")
	f.exec(previousAdminsMigration)
	f.exec("INSERT INTO citizens.admins(account_id, added_at) VALUES ($1, '2026-12-31')", id)
	f.exec("CREATE ROLE " + role)
	t.Cleanup(func() {
		_, _ = f.pool.Exec(context.Background(), "DROP OWNED BY "+role+"; DROP ROLE "+role)
	})
	f.exec("GRANT USAGE ON SCHEMA citizens TO " + role)
	f.exec("GRANT SELECT ON citizens.admins, citizens.accounts TO " + role)

	// A connection of the running server, with the query already prepared.
	running, err := f.pool.Acquire(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer running.Release()
	if _, err := running.Exec(f.ctx, "SET ROLE "+role); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = running.Exec(context.Background(), "RESET ROLE") }()
	asks := func(when, query string) {
		t.Helper()
		var found int
		if err := running.QueryRow(f.ctx, query, id).Scan(&found); err != nil || found != 1 {
			t.Errorf("%s: %d admins, %v", when, found, err)
		}
	}
	asks("before", previousAdminQuery)
	const query = `SELECT count(*) FROM citizens.account_roles WHERE account_id = $1 AND role = 'admin' AND added_at = '2026-12-31'`
	for _, step := range []struct{ name, sql string }{
		{"after the move", accountRolesMigration},
		{"at the next deploy", accountRolesMigration},
		{"after going back", previousAdminsMigration + "; GRANT SELECT ON citizens.admins TO " + role},
		{"after going forward again", accountRolesMigration},
	} {
		f.exec(step.sql)
		asks(step.name+", previous version", previousAdminQuery)
		asks(step.name+", this version", query)
	}
	if code := f.call("GET", "/api/v1/admin/people", "", token, nil).Code; code != http.StatusOK {
		t.Error("the carried admin gets", code)
	}
	if _, err := running.Exec(f.ctx, "INSERT INTO citizens.account_roles(account_id, role) VALUES ($1, 'x')", id); err == nil {
		t.Error("the server can give a role")
	}
	// Taking the role back while the previous version runs works by its name too.
	f.exec("DELETE FROM citizens.admins WHERE account_id = $1", id)
	if code := f.call("GET", "/api/v1/admin/people", "", token, nil).Code; code != http.StatusNotFound {
		t.Error("the removed admin gets", code)
	}
}
