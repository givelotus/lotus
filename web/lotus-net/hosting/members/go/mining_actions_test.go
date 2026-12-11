package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestMiningPoolsShareConnectionBudget(t *testing.T) {
	options, err := pgxpool.ParseConfig("pool_max_conns=3 pool_min_conns=3 pool_min_idle_conns=3")
	if err != nil {
		t.Fatal(err)
	}
	controls, err := miningPoolConfig(options)
	if err != nil {
		t.Fatal(err)
	}
	if options.MaxConns != 2 || options.MinConns != 2 || options.MinIdleConns != 2 ||
		controls.MaxConns != 1 || controls.MinConns != 0 || controls.MinIdleConns != 0 {
		t.Fatal("mining pools did not preserve the configured connection limit")
	}
	options.MaxConns = 1
	if _, err := miningPoolConfig(options); err == nil {
		t.Fatal("accepted a configuration without capacity for work and Stop")
	}
}

func TestMiningStopWhenWorkPoolIsOccupied(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable PostgreSQL")
	}
	ctx := t.Context()
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	config.MaxConns = 2
	controlConfig, err := miningPoolConfig(config)
	if err != nil {
		t.Fatal(err)
	}
	work, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer work.Close()
	control, err := pgxpool.NewWithConfig(ctx, controlConfig)
	if err != nil {
		t.Fatal(err)
	}
	defer control.Close()
	if err := migrateSignup(ctx, work); err != nil {
		t.Fatal(err)
	}
	profile := walletLinkProfile{ID: "stop-under-load-test", AddressHRP: "txpi", Checkpoint: strings.Repeat("a", 64)}
	account := "41696206-93ef-4bd3-b856-222cc090e1a4"
	if _, err := work.Exec(ctx, `INSERT INTO citizens.accounts (id,email,name,password_hash,created_at,email_verified_at)
		VALUES ($1::text::uuid,'stop-under-load@example.test','Test account','fixture',now(),now())`, account); err != nil {
		t.Fatal(err)
	}
	rawToken := bytes.Repeat([]byte{73}, 32)
	token := tokenEncoding.EncodeToString(rawToken)
	digest := sha256.Sum256(rawToken)
	if _, err := work.Exec(ctx, `INSERT INTO citizens.sessions (token_digest,account_id,created_at,expires_at)
		VALUES ($1,$2::text::uuid,now(),now()+interval '1 hour')`, digest[:], account); err != nil {
		t.Fatal(err)
	}
	if _, err := work.Exec(ctx, `INSERT INTO citizens.wallet_links (account_id,profile_id,checkpoint,address,revision)
		VALUES ($1::text::uuid,$2,$3,$4,1)`, account, profile.ID, profile.Checkpoint, minedTestAddress); err != nil {
		t.Fatal(err)
	}
	link, err := currentMiningLink(ctx, control, profile, digest)
	if err != nil {
		t.Fatal(err)
	}
	scope := walletLinkScope(profile, link.account, link.generation, link.revision, digest)

	jobEntered, releaseJob := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Account string `json:"account"`
			Address string `json:"address"`
			Scope   string `json:"scope"`
			Input   struct {
				Action string `json:"action"`
			} `json:"input"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil ||
			request.Account != account || request.Address != minedTestAddress || request.Scope != scope {
			t.Error("worker did not receive the binding derived from PostgreSQL")
		}
		switch request.Input.Action {
		case "getminingjob":
			close(jobEntered)
			select {
			case <-releaseJob:
			case <-r.Context().Done():
			}
			_, _ = w.Write([]byte(`{"job_id":"held"}`))
		case "stop":
			_, _ = w.Write([]byte(`{"stopped":true}`))
		default:
			t.Error("unexpected worker action")
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	defer close(releaseJob)

	origin, err := url.Parse("http://127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	service := &signup{pool: work, origin: origin}
	worker := &miningActionWorker{chain: fixedWalletChain(profile), client: upstream.Client(), url: upstream.URL}
	mux := http.NewServeMux()
	worker.register(mux, service, control)
	request := func(action, scope string) *httptest.ResponseRecorder {
		body := `{"action":"` + action + `","sessionId":"d95cbe69-40e9-4b9b-9494-ad5aa7546b1c"}`
		req := httptest.NewRequest(http.MethodPost, origin.String()+miningActionsPath, strings.NewReader(body))
		req.Header.Set("Origin", origin.String())
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(miningScopeHeader, scope)
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
		reply := httptest.NewRecorder()
		mux.ServeHTTP(reply, req)
		return reply
	}
	completedJob := make(chan int, 1)
	go func() { completedJob <- request("getminingjob", scope).Code }()
	select {
	case <-jobEntered:
	case <-time.After(2 * time.Second):
		t.Fatal("work did not reach the delayed worker")
	}
	if work.Stat().AcquiredConns() != 1 {
		t.Fatal("expected the entire normal connection budget to be occupied")
	}
	if stale := request("stop", strings.Repeat("A", 43)); stale.Code != http.StatusConflict {
		t.Fatalf("Stop accepted an unrelated wallet scope: %d %s", stale.Code, stale.Body)
	}
	stop := make(chan *httptest.ResponseRecorder, 1)
	go func() { stop <- request("stop", scope) }()
	select {
	case reply := <-stop:
		if reply.Code != http.StatusOK || !strings.Contains(reply.Body.String(), "stopped") {
			t.Fatalf("Stop failed during saturation: %d %s", reply.Code, reply.Body)
		}
	case <-time.After(time.Second):
		t.Fatal("Stop waited for the occupied work pool")
	}
	select {
	case <-completedJob:
		t.Fatal("the test released the work connection early")
	default:
	}
}
