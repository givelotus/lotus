package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestHostedRuntimeRoutesPostgreSQL(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	const (
		origin   = "https://lotus.example.test"
		upstream = "account-upstream.example.test"
		email    = "hosted-runtime@example.test"
		password = "disposable-password"
	)
	edgeSecret := tokenEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32))
	t.Setenv("LOTUS_CITIZENS_HOSTED_AUTH", "1")
	t.Setenv("LOTUS_CITIZENS_PRIVATE_SIGNUP", "0")
	t.Setenv("LOTUS_CITIZENS_ORIGIN", origin)
	t.Setenv("LOTUS_CITIZENS_UPSTREAM_HOST", upstream)
	t.Setenv("LOTUS_CITIZENS_EDGE_SECRET", edgeSecret)
	t.Setenv("LOTUS_CITIZENS_MAIL_QUEUE_KEY", tokenEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32)))
	t.Setenv("LOTUS_CITIZENS_RESEND_API_KEY", "re_fake_unit_test")
	t.Setenv("LOTUS_CITIZENS_RESEND_WEBHOOK_SECRET", testResendWebhookSecret)
	t.Setenv("LOTUS_CITIZENS_RESEND_SENDER", "account@lotus.example.test")
	hosted, err := hostedCitizensFromEnvironment()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("LOTUS_CITIZENS_PRIVATE_SIGNUP", "1")
	if _, err := hostedCitizensFromEnvironment(); err == nil {
		t.Fatal("hosted auth accepted legacy signup mode")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := migrateSignup(ctx, pool); err != nil {
		t.Fatal("prepare hosted runtime fixture:", err)
	}
	if _, err := pool.Exec(ctx, "DELETE FROM citizens.schema_migrations WHERE version = 12"); err != nil {
		t.Fatal(err)
	}
	probe := httptest.NewRecorder()
	readiness(pool, true).ServeHTTP(probe, httptest.NewRequest("GET", "/readyz", nil))
	if probe.Code != http.StatusServiceUnavailable {
		t.Fatal("ready without the full migration sequence:", probe.Code)
	}
	if _, err := pool.Exec(ctx, "INSERT INTO citizens.schema_migrations VALUES (12)"); err != nil {
		t.Fatal("restore wallet link ledger fixture:", err)
	}
	probe = httptest.NewRecorder()
	readiness(pool, true).ServeHTTP(probe, httptest.NewRequest("GET", "/readyz", nil))
	if probe.Code != http.StatusNoContent {
		t.Fatal("full migration sequence was not ready:", probe.Code)
	}
	unconfigured := http.NewServeMux()
	hosted.register(unconfigured, pool)
	unconfiguredReply := httptest.NewRecorder()
	unconfigured.ServeHTTP(unconfiguredReply, httptest.NewRequest("GET", walletLinkPath, nil))
	if unconfiguredReply.Code != http.StatusNotFound {
		t.Fatal("wallet link exposed without a configured profile")
	}
	walletProfile := walletLinkProfile{ID: "wallet-fixture", Checkpoint: strings.Repeat("d", 64), AddressHRP: "txpi", Network: "test", name: "testnet"}
	mainnetProfile := walletLinkProfile{ID: "wallet-fixture-mainnet", Checkpoint: strings.Repeat("e", 64), AddressHRP: "xpi", Network: "main", name: "mainnet"}
	hosted.walletChains = fixedWalletChains(walletProfile, mainnetProfile)
	for range 2 {
		if _, err := pool.Exec(ctx, walletLinkNetworksMigration); err != nil {
			t.Fatal("admit mainnet receiving addresses:", err)
		}
	}
	assertDisabled := httptest.NewRecorder()
	unconfigured = http.NewServeMux()
	hosted.register(unconfigured, pool)
	unconfigured.ServeHTTP(assertDisabled, httptest.NewRequest("POST", testFundsPath, nil))
	if assertDisabled.Code != http.StatusNotFound {
		t.Fatal("starter test funds is exposed by default")
	}
	if _, err := pool.Exec(ctx, testFundsMigration, pgx.QueryExecModeSimpleProtocol); err != nil {
		t.Fatal("prepare starter test funds fixture:", err)
	}
	if _, err := pool.Exec(ctx, testFundsPayoutMigration, pgx.QueryExecModeSimpleProtocol); err != nil {
		t.Fatal("prepare starter test funds payout fixture:", err)
	}
	if err := preparedTestFundsSchema(ctx, pool); err != nil {
		t.Fatal(err)
	}
	profileID, checkpoint := walletProfile.ID, walletProfile.Checkpoint
	clearCampaign := func(ctx context.Context) error {
		if _, err := pool.Exec(ctx, `
			DELETE FROM citizens.test_funds_payouts p USING citizens.test_funds_requests r
			WHERE p.request_id = r.id AND r.profile_id = $1 AND r.checkpoint = $2
		`, profileID, checkpoint); err != nil {
			return err
		}
		if _, err := pool.Exec(ctx, "DELETE FROM citizens.test_funds_requests WHERE profile_id = $1 AND checkpoint = $2", profileID, checkpoint); err != nil {
			return err
		}
		_, err := pool.Exec(ctx, "DELETE FROM citizens.test_funds_campaigns WHERE profile_id = $1 AND checkpoint = $2", profileID, checkpoint)
		return err
	}
	if err := clearCampaign(ctx); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := clearCampaign(ctx); err != nil {
			t.Error("clear starter funds fixture:", err)
		}
	}()
	if _, err := pool.Exec(ctx, `
		INSERT INTO citizens.test_funds_campaigns (profile_id, checkpoint, amount_atoms, budget_atoms, is_open, funding_address)
		VALUES ($1, $2, 10000000, 10000000, true, $3)
	`, profileID, checkpoint, minedTestAddress); err != nil {
		t.Fatal(err)
	}
	hosted.testFundsEnabled = true

	mux := http.NewServeMux()
	hosted.register(mux, pool)

	request := func(method, path, body string, trusted bool, cookie *http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "https://"+upstream+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		if trusted {
			r.Header.Set(hostedEdgeHeader, edgeSecret)
			r.Header.Set(hostedVisitorHeader, "192.0.2.6")
		}
		if cookie != nil {
			r.AddCookie(cookie)
		}
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, r)
		return res
	}

	assertStatus := func(res *httptest.ResponseRecorder, code int) {
		t.Helper()
		if res.Code != code {
			t.Fatalf("status %d, expected %d", res.Code, code)
		}
	}
	readMail := func(kind, key string) string {
		t.Helper()
		var token string
		result, err := hosted.queue.ProcessNext(ctx, pool, func(_ context.Context, entry outboxEntry) error {
			if entry.To != email || entry.Kind != kind {
				t.Fatal("unexpected fake mail")
			}
			link, err := url.Parse(entry.URL)
			if err != nil {
				t.Fatal("invalid fake mail URL")
			}
			fragment, err := url.ParseQuery(link.Fragment)
			if err != nil {
				t.Fatal("invalid fake mail fragment")
			}
			token = fragment.Get(key)
			return nil
		})
		if err != nil || result.Outcome != accountMailAccepted || token == "" {
			t.Fatal("expected one accepted fake mail")
		}
		return token
	}

	identity := `{"email":"` + email + `"}`
	assertStatus(request("POST", startEnrollmentPath, identity, false, nil), http.StatusForbidden)
	assertStatus(request("GET", "/api/auth/verify-email?token=ignored", "", true, nil), http.StatusNotFound)
	assertStatus(request("POST", "/api/auth/sign-up/email", identity, true, nil), http.StatusNotFound)
	assertStatus(request("POST", startEnrollmentPath, identity, true, nil), http.StatusOK)
	token := readMail(enrollmentMailKind, "enroll")
	enrollment, err := json.Marshal(map[string]string{"token": token, "password": password})
	if err != nil {
		t.Fatal(err)
	}
	assertStatus(request("POST", completeEnrollmentPath, string(enrollment), true, nil), http.StatusOK)

	signIn := request("POST", "/api/auth/sign-in/email", `{"email":"`+email+`","password":"`+password+`"}`, true, nil)
	assertStatus(signIn, http.StatusOK)
	cookies := signIn.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != hostedSessionCookie || !cookies[0].Secure ||
		!cookies[0].HttpOnly || cookies[0].Domain != "" || cookies[0].Path != "/" {
		t.Fatal("hosted session cookie did not enforce the scoped attributes")
	}
	cookie := cookies[0]
	assertStatus(request("GET", "/api/member", "", true, cookie), http.StatusOK)
	assertStatus(request("POST", "/api/member/mining/pool", `{"action":"review"}`, true, cookie), http.StatusNotFound)

	assertStatus(request("GET", walletLinkPath, "", true, nil), http.StatusUnauthorized)
	walletReply := func(method, body string) walletLinkFields {
		t.Helper()
		reply := request(method, walletLinkPath, body, true, cookie)
		assertStatus(reply, http.StatusOK)
		if reply.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("wallet address response can be cached")
		}
		var fields walletLinkFields
		if err := json.Unmarshal(reply.Body.Bytes(), &fields); err != nil || fields.Scope == "" {
			t.Fatalf("invalid wallet link response, err=%v", err)
		}
		return fields
	}
	emptyLink := walletReply("GET", "")
	if emptyLink.Address != nil {
		t.Fatal("new account inherited a wallet address")
	}
	invalidLink := `{"address":"rxpi-invalid","scope":"` + emptyLink.Scope + `"}`
	assertStatus(request("PUT", walletLinkPath, invalidLink, true, cookie), http.StatusBadRequest)
	assertStatus(request("PUT", walletLinkPath, `{"address":null,"scope":"`+emptyLink.Scope+`","extra":true}`, true, cookie), http.StatusBadRequest)
	// Even a round trip with unchanged verification timestamp retires the original scope.
	alternate := "wallet-scope-test@example.test"
	for _, values := range [][2]string{{alternate, email}, {email, alternate}} {
		if _, err := pool.Exec(ctx, "UPDATE citizens.accounts SET email = $1 WHERE email = $2", values[0], values[1]); err != nil {
			t.Fatal(err)
		}
		assertStatus(request("PUT", walletLinkPath, `{"address":"`+typedTestnetAddress+`","scope":"`+emptyLink.Scope+`"}`, true, cookie), http.StatusConflict)
	}
	emptyLink = walletReply("GET", "")
	linkBody := `{"address":"` + strings.ToUpper(typedTestnetAddress) + `","scope":"` + emptyLink.Scope + `"}`
	savedLink := walletReply("PUT", linkBody)
	if savedLink.Address == nil || *savedLink.Address != typedTestnetAddress || savedLink.Scope == emptyLink.Scope {
		t.Fatal("canonical receiving address was not saved")
	}
	assertStatus(request("PUT", walletLinkPath, linkBody, true, cookie), http.StatusConflict)
	requestFunds := func(scope string, trusted bool, cookie *http.Cookie) *httptest.ResponseRecorder {
		return request("POST", testFundsPath, `{"scope":"`+scope+`"}`, trusted, cookie)
	}
	assertStatus(requestFunds(savedLink.Scope, false, cookie), http.StatusForbidden)
	assertStatus(requestFunds(savedLink.Scope, true, nil), http.StatusUnauthorized)
	assertStatus(requestFunds(emptyLink.Scope, true, cookie), http.StatusConflict)
	offer := request("GET", testFundsPath, "", true, cookie)
	assertStatus(offer, http.StatusOK)
	if !strings.Contains(offer.Body.String(), `"status":"available"`) {
		t.Fatal("starter funds offer was missing")
	}
	firstClaim := requestFunds(savedLink.Scope, true, cookie)
	assertStatus(firstClaim, http.StatusAccepted)
	var claim struct {
		RequestID   string
		AmountAtoms string
		Status      string
	}
	if err := json.Unmarshal(firstClaim.Body.Bytes(), &claim); err != nil ||
		claim.RequestID == "" || claim.AmountAtoms != "10000000" || claim.Status != "reserved" {
		t.Fatalf("invalid starter funds receipt, err=%v", err)
	}
	retry := requestFunds(savedLink.Scope, true, cookie)
	assertStatus(retry, http.StatusAccepted)
	if retry.Body.String() != firstClaim.Body.String() {
		t.Fatal("retry did not return the original starter funds receipt")
	}
	unlinked := walletReply("PUT", `{"address":null,"scope":"`+savedLink.Scope+`"}`)
	if unlinked.Address != nil || unlinked.Scope == savedLink.Scope {
		t.Fatal("unlink did not retire the prior address and scope")
	}
	relinked := walletReply("PUT", `{"address":"`+typedTestnetAddress+`","scope":"`+unlinked.Scope+`"}`)
	unchanged := walletReply("PUT", `{"address":"`+typedTestnetAddress+`","scope":"`+relinked.Scope+`"}`)
	if unchanged.Scope != relinked.Scope {
		t.Fatal("saving an unchanged address retired the existing scope")
	}
	changed := walletReply("PUT", `{"address":"`+minedTestAddress+`","scope":"`+relinked.Scope+`"}`)
	if changed.Address == nil || *changed.Address != minedTestAddress || changed.Scope == relinked.Scope {
		t.Fatal("wallet replacement did not commit or retire the previous scope")
	}

	// Mainnet is a second link beside the testnet one: its own address, its
	// own scope, and no test funds.
	onMainnet := func(method, body string) (*httptest.ResponseRecorder, walletLinkFields) {
		t.Helper()
		reply := request(method, walletLinkPath+"?network=mainnet", body, true, cookie)
		var fields walletLinkFields
		if reply.Code == http.StatusOK {
			if err := json.Unmarshal(reply.Body.Bytes(), &fields); err != nil || fields.Scope == "" {
				t.Fatalf("invalid mainnet wallet link response, err=%v", err)
			}
		}
		return reply, fields
	}
	reply, mainnetLink := onMainnet("GET", "")
	assertStatus(reply, http.StatusOK)
	if mainnetLink.Address != nil || mainnetLink.Profile.ID != mainnetProfile.ID || mainnetLink.Profile.Network != "main" ||
		mainnetLink.Profile.AddressHRP != "xpi" || mainnetLink.Scope == changed.Scope || mainnetLink.TestFunds || !changed.TestFunds {
		t.Fatalf("mainnet did not start as its own empty link: %+v", mainnetLink)
	}
	reply, _ = onMainnet("PUT", `{"address":"`+minedTestAddress+`","scope":"`+mainnetLink.Scope+`"}`)
	assertStatus(reply, http.StatusBadRequest)
	assertStatus(request("PUT", walletLinkPath, `{"address":"`+typedMainnetAddress+`","scope":"`+changed.Scope+`"}`, true, cookie), http.StatusBadRequest)
	reply, _ = onMainnet("PUT", `{"address":"`+typedMainnetAddress+`","scope":"`+changed.Scope+`"}`)
	assertStatus(reply, http.StatusConflict)
	reply, savedMainnet := onMainnet("PUT", `{"address":"`+strings.ToUpper(typedMainnetAddress)+`","scope":"`+mainnetLink.Scope+`"}`)
	assertStatus(reply, http.StatusOK)
	if savedMainnet.Address == nil || *savedMainnet.Address != typedMainnetAddress || savedMainnet.Scope == mainnetLink.Scope {
		t.Fatal("the mainnet receiving address was not saved")
	}
	if kept := walletReply("GET", ""); kept.Address == nil || *kept.Address != minedTestAddress || kept.Scope != changed.Scope {
		t.Fatal("saving a mainnet address changed the testnet link")
	}
	if kept := request("GET", walletLinkPath+"?network=testnet", "", true, cookie); kept.Code != http.StatusOK || !strings.Contains(kept.Body.String(), minedTestAddress) {
		t.Fatal("the testnet link is not readable by name")
	}
	assertStatus(request("GET", walletLinkPath+"?network=regtest", "", true, cookie), http.StatusNotFound)
	reply, removedMainnet := onMainnet("PUT", `{"address":null,"scope":"`+savedMainnet.Scope+`"}`)
	assertStatus(reply, http.StatusOK)
	if removedMainnet.Address != nil {
		t.Fatal("the mainnet receiving address was not removed")
	}
	if kept := walletReply("GET", ""); kept.Address == nil || *kept.Address != minedTestAddress {
		t.Fatal("removing the mainnet address removed the testnet one")
	}

	receipt := request("GET", testFundsPath, "", true, cookie)
	assertStatus(receipt, http.StatusOK)
	if !strings.Contains(receipt.Body.String(), typedTestnetAddress) ||
		strings.Contains(receipt.Body.String(), minedTestAddress) ||
		!strings.Contains(receipt.Body.String(), `"status":"reserved"`) {
		t.Fatal("starter funds receipt did not retain the original recipient")
	}
	newAddressClaim := requestFunds(changed.Scope, true, cookie)
	assertStatus(newAddressClaim, http.StatusConflict)
	if !strings.Contains(newAddressClaim.Body.String(), "previous receiving address") {
		t.Fatal("the claim appears to apply to a replacement address")
	}

	readPreference := func() newsletterPreferenceFields {
		t.Helper()
		reply := request("GET", "/api/member", "", true, cookie)
		assertStatus(reply, http.StatusOK)
		var result newsletterPreferenceFields
		if err := json.Unmarshal(reply.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	optIn := func(scope string, expectedStatus int) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPut, "https://"+upstream+"/api/member", strings.NewReader(`{"subscribed":true}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		req.Header.Set(hostedEdgeHeader, edgeSecret)
		req.Header.Set(hostedVisitorHeader, "192.0.2.6")
		req.Header.Set("X-Lotus-Updates-Session", scope)
		req.AddCookie(cookie)
		reply := httptest.NewRecorder()
		mux.ServeHTTP(reply, req)
		assertStatus(reply, expectedStatus)
	}
	defaultOff := readPreference()
	if defaultOff.Subscribed {
		t.Fatal("enrollment subscribed the member")
	}
	optIn(defaultOff.UpdatesSession, http.StatusOK)
	on := readPreference()
	if !on.Subscribed {
		t.Fatal("explicit newsletter consent was not saved")
	}

	receive := func(body, message string) {
		t.Helper()
		reply := httptest.NewRecorder()
		mux.ServeHTTP(reply, signedResendEvent(t, body, message, time.Now()))
		assertStatus(reply, http.StatusOK)
	}
	event := resendTestContactEvent(email, "contact.updated", "true")
	receive(event, "msg_unknown")
	if current := readPreference(); current != on {
		t.Fatal("unrelated provider contact changed consent")
	}
	const emptySegment = `{"object":"list","data":[],"has_more":false}`
	const fullSegment = `{"object":"list","data":[{"id":"` + segmentTestLotus + `"}],"has_more":false}`
	contact := `{"object":"contact","id":"` + testResendContactID + `","email":"` + email + `","unsubscribed":false}`
	clear := segmentFixtureStep{"GET", "/suppressions/" + email + "?", 404, ""}
	found := segmentFixtureStep{"GET", "/contacts/" + email + "?", 200, contact}
	list := "/contacts/" + testResendContactID + "/segments"
	absent := segmentFixtureStep{"GET", list + "?limit=100", 200, emptySegment}
	present := segmentFixtureStep{"GET", list + "?limit=100", 200, fullSegment}
	projectionState := func(expectedID string, expectedApplied int) {
		t.Helper()
		var id string
		var applied int
		err := pool.QueryRow(ctx, `
			SELECT COALESCE(resend_contact_id::text, ''), applied_revision
			FROM citizens.newsletter_projection WHERE email = $1
		`, email).Scan(&id, &applied)
		if err != nil || id != expectedID || applied != expectedApplied {
			t.Fatalf("unexpected binding or acknowledgement: id=%q revision=%d err=%v", id, applied, err)
		}
	}
	runProjection := func(steps ...segmentFixtureStep) {
		t.Helper()
		handled, err := reconcileNewsletter(ctx, pool, fixtureSegmentScript(t, steps))
		if err != nil || !handled {
			t.Fatalf("project expected work: handled=%v err=%v", handled, err)
		}
	}
	projectionState("", 0)
	runProjection(clear, found)
	projectionState(testResendContactID, 0)
	runProjection(clear, found, absent, segmentFixtureStep{"POST", list + "/" + segmentTestLotus + "?", 200, "{}"},
		present, clear, found)
	projectionState(testResendContactID, 1)
	receive(event, "msg_unsubscribe")
	blocked := readPreference()
	if blocked.Subscribed || blocked.NewsletterDelivery != "unsubscribed" || blocked.UpdatesSession == on.UpdatesSession {
		t.Fatal("unsubscribe did not revoke the old consent")
	}
	receive(event, "msg_unsubscribe")
	receive(event, "msg_repeat_new_delivery")
	optIn(on.UpdatesSession, http.StatusUnauthorized)
	optIn(blocked.UpdatesSession, http.StatusOK)
	if current := readPreference(); current != blocked {
		t.Fatal("replay or an explicit retry overrode the provider block")
	}
	var revision, receipts int
	if err := pool.QueryRow(ctx, `
		SELECT p.revision, (SELECT count(*) FROM citizens.newsletter_resend_receipts)
		FROM citizens.newsletter_projection p WHERE p.email = $1
	`, email).Scan(&revision, &receipts); err != nil || revision != 2 || receipts != 1 {
		t.Fatalf("expected one durable revocation, revision=%d receipts=%d err=%v", revision, receipts, err)
	}

	runProjection(found, present, segmentFixtureStep{"DELETE", list + "/" + segmentTestLotus + "?", 200, "{}"}, absent)
	projectionState(testResendContactID, 2)

	assertStatus(request("POST", requestResetPath, identity, true, nil), http.StatusOK)
	reset := readMail("password-reset", "reset")
	assertStatus(request("POST", resetPasswordPath, `{"token":"`+reset+`","newPassword":"next-disposable-password"}`, true, nil), http.StatusOK)
	assertStatus(request("GET", "/api/member", "", true, cookie), http.StatusUnauthorized)

	setChoice := func(address string, subscribed bool) {
		t.Helper()
		_, err := pool.Exec(ctx, `
			INSERT INTO citizens.accounts (id,email,name,password_hash,created_at,email_verified_at)
			VALUES (gen_random_uuid(),$1,'Newsletter fixture','unused',now(),now())
			ON CONFLICT (email) DO NOTHING
		`, address)
		if err == nil {
			_, err = pool.Exec(ctx, `
				INSERT INTO citizens.newsletter_preferences
				    (account_id,consent_email,email_verified_at,subscribed,consent_version,changed_at,revision)
				SELECT id,email,email_verified_at,$2,'lotus-updates/1',now(),1
				FROM citizens.accounts WHERE email = $1
				ON CONFLICT (account_id) DO UPDATE SET subscribed = excluded.subscribed
			`, address, subscribed)
		}
		if err != nil {
			t.Fatal(err)
		}
	}

	const suppressedEmail = "before-binding@example.test"
	setChoice(suppressedEmail, true)
	runProjection(segmentFixtureStep{"GET", "/suppressions/" + suppressedEmail + "?", 200,
		`{"object":"suppression","email":"` + suppressedEmail + `"}`})
	var reason string
	err = pool.QueryRow(ctx, `SELECT blocked_reason FROM citizens.newsletter_projection WHERE email = $1`, suppressedEmail).Scan(&reason)
	if err != nil || reason != "suppressed" {
		t.Fatalf("polled suppression was not saved: %q, %v", reason, err)
	}
	suppressedFound := segmentFixtureStep{"GET", "/contacts/" + suppressedEmail + "?", 200, strings.ReplaceAll(contact, email, suppressedEmail)}
	runProjection(suppressedFound)

	const lateEmail = "late-provider-add@example.test"
	setChoice(lateEmail, true)
	lateClear := segmentFixtureStep{"GET", "/suppressions/" + lateEmail + "?", 404, ""}
	lateFound := segmentFixtureStep{"GET", "/contacts/" + lateEmail + "?", 200,
		strings.ReplaceAll(strings.ReplaceAll(contact, email, lateEmail), testResendContactID, segmentTestOther)}
	lateList := "/contacts/" + segmentTestOther + "/segments"
	lateAbsent := segmentFixtureStep{"GET", lateList + "?limit=100", 200, emptySegment}
	latePresent := segmentFixtureStep{"GET", lateList + "?limit=100", 200, fullSegment}
	runProjection(lateClear, lateFound)
	runProjection(lateClear, lateFound, lateAbsent, segmentFixtureStep{"POST", lateList + "/" + segmentTestLotus + "?", 500, ""})
	setChoice(lateEmail, false)
	runProjection(lateFound, lateAbsent)
	var unsettled bool
	var applied int
	err = pool.QueryRow(ctx, `
		SELECT resend_add_unsettled, applied_revision
		FROM citizens.newsletter_projection WHERE email = $1
	`, lateEmail).Scan(&unsettled, &applied)
	if err != nil || !unsettled || applied != 0 {
		t.Fatalf("off acknowledged an unresolved addition: %v, %d, %v", unsettled, applied, err)
	}
	if _, err := pool.Exec(ctx, "UPDATE citizens.newsletter_projection SET retry_at = now() WHERE email = $1", lateEmail); err != nil {
		t.Fatal(err)
	}
	runProjection(lateFound, latePresent, segmentFixtureStep{"DELETE", lateList + "/" + segmentTestLotus + "?", 200, "{}"}, lateAbsent)

	if _, err := pool.Exec(ctx, "UPDATE citizens.accounts SET email_verified_at = NULL WHERE email = $1", email); err != nil {
		t.Fatal(err)
	}
	var retained int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM citizens.wallet_links").Scan(&retained); err != nil || retained != 0 {
		t.Fatalf("verification change retained wallet links: %d, %v", retained, err)
	}
}
