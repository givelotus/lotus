package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPatreonOAuthFromEnvironment(t *testing.T) {
	t.Setenv("LOTUS_PATREON_CLIENT_ID", "")
	t.Setenv("LOTUS_PATREON_CLIENT_SECRET", "")
	t.Setenv("LOTUS_PATREON_CAMPAIGN_ID", "")
	cfg, err := patreonOAuthFromEnvironment("https://lotus.net")
	if err != nil || cfg != nil {
		t.Fatalf("expected nil config when unset, got cfg=%v err=%v", cfg, err)
	}

	t.Setenv("LOTUS_PATREON_CLIENT_ID", "client-123")
	if _, err := patreonOAuthFromEnvironment("https://lotus.net"); err == nil {
		t.Fatal("expected error for partial Patreon OAuth environment")
	}

	t.Setenv("LOTUS_PATREON_CLIENT_SECRET", "secret-456")
	t.Setenv("LOTUS_PATREON_CAMPAIGN_ID", "not-numeric")
	if _, err := patreonOAuthFromEnvironment("https://lotus.net"); err == nil {
		t.Fatal("expected error for non-numeric campaign ID")
	}

	t.Setenv("LOTUS_PATREON_CAMPAIGN_ID", "17260860")
	cfg, err = patreonOAuthFromEnvironment("https://lotus.net/")
	if err != nil || cfg == nil {
		t.Fatalf("expected valid config, got cfg=%v err=%v", cfg, err)
	}
	if cfg.redirectURI != "https://lotus.net/api/member/patreon/callback" {
		t.Fatalf("unexpected redirect URI: %q", cfg.redirectURI)
	}
}

func TestPatreonExchangeAndMembershipParsing(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			if err := r.ParseForm(); err != nil {
				t.Errorf("parse form: %v", err)
			}
			if r.Form.Get("code") != "auth-code-1" || r.Form.Get("client_id") != "cid" || r.Form.Get("client_secret") != "csec" {
				http.Error(w, "bad token request", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"access_token": "tok-xyz"})
		case "/identity":
			if r.Header.Get("Authorization") != "Bearer tok-xyz" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"data": { "id": "patron-user-42", "type": "user" },
				"included": [
					{
						"id": "member-other",
						"type": "member",
						"attributes": { "patron_status": "active_patron", "currently_entitled_amount_cents": 500 },
						"relationships": {
							"campaign": { "data": { "id": "999999", "type": "campaign" } },
							"currently_entitled_tiers": { "data": [{ "id": "tier-other", "type": "tier" }] }
						}
					},
					{
						"id": "member-lotus",
						"type": "member",
						"attributes": { "patron_status": "active_patron", "currently_entitled_amount_cents": 1500 },
						"relationships": {
							"campaign": { "data": { "id": "17260860", "type": "campaign" } },
							"currently_entitled_tiers": { "data": [{ "id": "tier-1", "type": "tier" }, { "id": "tier-2", "type": "tier" }] }
						}
					},
					{ "id": "tier-1", "type": "tier", "attributes": { "title": "Supporter", "amount_cents": 500 } },
					{ "id": "tier-2", "type": "tier", "attributes": { "title": "Contributor", "amount_cents": 1500 } }
				]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	cfg := &patreonOAuthConfig{
		clientID:     "cid",
		clientSecret: "csec",
		campaignID:   "17260860",
		redirectURI:  "https://lotus.net/api/member/patreon/callback",
		tokenURL:     server.URL + "/token",
		identityURL:  server.URL + "/identity",
		httpClient:   server.Client(),
	}

	token, err := cfg.exchangeCode(context.Background(), "auth-code-1")
	if err != nil || token != "tok-xyz" {
		t.Fatalf("exchangeCode failed: token=%q err=%v", token, err)
	}

	summary, err := cfg.fetchMembership(context.Background(), token)
	if err != nil {
		t.Fatalf("fetchMembership failed: %v", err)
	}
	if summary.userID != "patron-user-42" || summary.patronStatus != "active_patron" ||
		summary.tierID != "tier-2" || summary.tierTitle != "Contributor" || summary.entitledCents != 1500 {
		t.Fatalf("unexpected membership summary: %+v", summary)
	}
}
