package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// Matched validateaddress and the native Chronik record of a browser-mined
// testnet reward on the isolated 3249a74ce93f Linux candidate.
const minedTestAddress = "txpi1py3ne5vhyr8ffdyemxeag3yzmgc26ada4ja8um2lsg2u7nk6yj7vq3zgpmcvy"
const minedTestBranch = "1512f44495c940c04bc0874789a76c3d0f99b5f5a2d67d3b5edea772001f21d9"

func TestMiningRewardBranchMatchesDaemon(t *testing.T) {
	profile := walletLinkProfile{AddressHRP: "txpi"}
	root, valid := miningRewardBranch(minedTestAddress, profile)
	if !valid || root != minedTestBranch {
		t.Fatalf("wallet branch = %s, valid = %v", root, valid)
	}
	if _, valid := miningRewardBranch("rxpi"+minedTestAddress[4:], profile); valid {
		t.Fatal("accepted address on a different network")
	}
}

func TestPayoutPagePinsChronikAndCountsMaturity(t *testing.T) {
	profile := walletLinkProfile{
		ID: "testnet", Checkpoint: strings.Repeat("d", 64), AddressHRP: "txpi",
		genesis: strings.Repeat("a", 64), chainID: strings.Repeat("b", 64),
		indexID: strings.Repeat("c", 64), coinbaseMaturity: 100,
	}
	for _, name := range []string{"valid", "wrong-checkpoint", "different-generation", "redirect"} {
		t.Run(name, func(t *testing.T) {
			txid := strings.Repeat("f", 64)
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if name == "redirect" {
					http.Redirect(w, r, "/redirected", http.StatusFound)
					return
				}
				snapshot := miningIndexSnapshot{
					Genesis: profile.genesis, ChainID: profile.chainID, Profile: profile.indexID,
					Tip: strings.Repeat("e", 64), Height: "2", Epoch: "test-epoch", Generation: "7",
				}
				isAnchor := r.Method == "GET" && r.URL.Path == "/v2/explorer/v1/blocks/by-height/1"
				var data any
				if isAnchor {
					checkpoint := profile.Checkpoint
					if name == "wrong-checkpoint" {
						checkpoint = strings.Repeat("9", 64)
					}
					data = map[string]any{"block_id": checkpoint, "height": "1", "status": "confirmed"}
				} else {
					if r.Method != "POST" || r.URL.Path != "/v2/explorer/v1/branches/outputs" ||
						r.URL.Query().Get("snapshot_token") != "same-snapshot" {
						t.Error("unexpected index request", r.Method, r.URL)
					}
					var query struct {
						Roots []string `json:"any_branch"`
						Size  string   `json:"page_size"`
					}
					if json.NewDecoder(r.Body).Decode(&query) != nil || len(query.Roots) != 1 ||
						query.Roots[0] != minedTestBranch || query.Size != "25" {
						t.Error("incorrect branch query", query)
					}
					if name == "different-generation" {
						snapshot.Generation = "8"
					}
					record := func(index string) map[string]any {
						return map[string]any{"record": map[string]any{
							"txid": txid, "out_idx": "0", "value": "5000000000", "flags": "0",
							"branches": []string{minedTestBranch}, "paths": [][]string{{"0"}},
							"creation": map[string]any{"txid": txid, "height": "2", "tx_index": index},
						}}
					}
					data = map[string]any{"items": []any{record("0"), record("1")}, "next_cursor": nil, "exhausted": true}
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"api_version": "1", "snapshot_token": "same-snapshot", "snapshot": snapshot, "data": data,
					"coverage": map[string]any{"complete": true, "from_height": "0", "scope": "canonical_confirmed", "through_height": snapshot.Height},
				})
			}))
			defer server.Close()
			index, err := newMiningPayoutIndex(server.URL, &profile)
			if err != nil {
				t.Fatal(err)
			}
			page, err := index.page(t.Context(), minedTestBranch, "")
			if name == "valid" {
				if err != nil || len(page.Payouts) != 1 || page.Payouts[0].TxID != txid ||
					page.Payouts[0].Wait == nil || *page.Payouts[0].Wait != 99 {
					t.Fatalf("wrong payout: %+v (%v)", page, err)
				}
			} else if err == nil {
				t.Fatal("accepted unpinned index read")
			}
			if (name == "wrong-checkpoint" || name == "redirect") && calls.Load() != 1 {
				t.Fatal("made a follow-up request after failing initial admission")
			}
		})
	}
}
