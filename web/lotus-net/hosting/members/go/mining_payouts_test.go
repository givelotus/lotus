package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/chronikpb"
	"google.golang.org/protobuf/proto"
)

// Matched validateaddress and the native Chronik record of a browser-mined
// testnet reward on the isolated 3249a74ce93f Linux candidate.
const minedTestAddress = "txpi1py3ne5vhyr8ffdyemxeag3yzmgc26ada4ja8um2lsg2u7nk6yj7vq3zgpmcvy"
const minedTestBranch = "1512f44495c940c04bc0874789a76c3d0f99b5f5a2d67d3b5edea772001f21d9"

func mustDecodeHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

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

func TestMiningRewardBranchMatchesSharedAddressVectors(t *testing.T) {
	data, err := os.ReadFile("../../../../../wallets/node-pwa/test/fixtures/xpiaddr_type1_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		BranchRoots map[string]string `json:"branch_roots"`
		Vectors     []struct {
			Address string `json:"address"`
			HRP     string `json:"hrp"`
			Payload string `json:"payload"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Vectors) != 9 {
		t.Fatalf("expected nine address vectors, got %d", len(fixture.Vectors))
	}
	profile := walletLinkProfile{AddressHRP: "txpi"}
	for _, v := range fixture.Vectors {
		canonical, accepted := canonicalWalletLinkAddress(strings.ToUpper(v.Address), profile)
		root, valid := miningRewardBranch(v.Address, profile)
		if v.HRP != profile.AddressHRP {
			if accepted || valid {
				t.Errorf("accepted %s on %s", v.Address, profile.AddressHRP)
			}
			continue
		}
		if !accepted || canonical != v.Address {
			t.Errorf("could not canonicalize %s: %q", v.Address, canonical)
		}
		want, found := fixture.BranchRoots[v.Payload]
		if !found || !valid || root != want {
			t.Errorf("payout branch for %s = %q, want %q", v.Address, root, want)
		}
	}
}

func TestPayoutPagePinsChronikAndCountsMaturity(t *testing.T) {
	profile := walletLinkProfile{
		ID: "testnet", Checkpoint: "34" + strings.Repeat("d5", 31), AddressHRP: "txpi",
		checkpointWire: strings.Repeat("d5", 31) + "34",
		genesis:        strings.Repeat("a", 64), chainID: strings.Repeat("b", 64),
		indexID: strings.Repeat("c", 64), coinbaseMaturity: 100,
	}
	branchBytes := mustDecodeHex(t, minedTestBranch)
	for _, name := range []string{"valid", "wrong-checkpoint", "different-generation", "redirect"} {
		t.Run(name, func(t *testing.T) {
			txid := strings.Repeat("f", 64)
			txidBytes := mustDecodeHex(t, txid)
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if name == "redirect" {
					http.Redirect(w, r, "/redirected", http.StatusFound)
					return
				}
				if r.Header.Get("Accept") != miningProtobufContentType {
					t.Errorf("expected Accept %q, got %q", miningProtobufContentType, r.Header.Get("Accept"))
				}
				snapshot := &chronikpb.LotusSnapshot{
					Genesis:      mustDecodeHex(t, profile.genesis),
					ChainId:      mustDecodeHex(t, profile.chainID),
					ProfileId:    mustDecodeHex(t, profile.indexID),
					Tip:          mustDecodeHex(t, strings.Repeat("e", 64)),
					Height:       2,
					ServiceEpoch: []byte("0123456789abcdef"),
					Generation:   7,
				}
				coverage := &chronikpb.LotusCoverage{
					Complete:      true,
					FromHeight:    0,
					Scope:         "canonical_confirmed",
					ThroughHeight: snapshot.Height,
				}
				var msg proto.Message
				isAnchor := r.Method == "GET" && r.URL.Path == "/explorer/blocks/by-height/1"
				if isAnchor {
					checkpoint := profile.checkpointWire
					if name == "wrong-checkpoint" {
						checkpoint = profile.Checkpoint
					}
					msg = &chronikpb.LotusBlockResponse{
						SnapshotToken: "same-snapshot",
						Snapshot:      snapshot,
						Coverage:      coverage,
						Block: &chronikpb.LotusBlockDetail{
							Summary: &chronikpb.LotusBlockSummary{
								BlockId: mustDecodeHex(t, checkpoint),
								Height:  1,
								Status:  "confirmed",
							},
						},
					}
				} else {
					if r.Method != "POST" || r.URL.Path != "/branches/outputs" ||
						r.URL.Query().Get("snapshot_token") != "same-snapshot" ||
						r.Header.Get("Content-Type") != miningProtobufContentType {
						t.Error("unexpected index request", r.Method, r.URL, r.Header.Get("Content-Type"))
					}
					rawBody, err := io.ReadAll(r.Body)
					var query chronikpb.BranchQueryRequest
					if err != nil || proto.Unmarshal(rawBody, &query) != nil ||
						len(query.AnyBranch) != 1 || !bytes.Equal(query.AnyBranch[0], branchBytes) ||
						query.GetPageSize() != 25 {
						t.Error("incorrect branch query", &query)
					}
					if name == "different-generation" {
						snapshot.Generation = 8
					}
					record := func(index uint32) *chronikpb.BranchMatch {
						return &chronikpb.BranchMatch{
							Record: &chronikpb.LotusOutputRecord{
								Txid:     txidBytes,
								OutIdx:   0,
								Value:    5000000000,
								Flags:    0,
								Branches: [][]byte{branchBytes},
								Paths:    []*chronikpb.LotusBranchPath{{Indices: []uint32{0}}},
								Creation: &chronikpb.LotusTxLocation{
									Txid:    txidBytes,
									Height:  2,
									TxIndex: index,
								},
							},
						}
					}
					msg = &chronikpb.BranchQueryResponse{
						SnapshotToken: "same-snapshot",
						Snapshot:      snapshot,
						Coverage:      coverage,
						Items:         []*chronikpb.BranchMatch{record(0), record(1)},
						NextCursor:    "",
						Exhausted:     true,
					}
				}
				raw, err := proto.Marshal(msg)
				if err != nil {
					t.Fatal(err)
				}
				w.Header().Set("Content-Type", miningProtobufContentType)
				_, _ = w.Write(raw)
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
