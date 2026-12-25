package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/chronikpb"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zeebo/blake3"
	"google.golang.org/protobuf/proto"
)

// Matched validateaddress and the native Chronik record of a browser-mined
// testnet reward on the isolated 3249a74ce93f Linux candidate.
const minedTestAddress = "txpi1py3ne5vhyr8ffdyemxeag3yzmgc26ada4ja8um2lsg2u7nk6yj7vq3zgpmcvy"
const minedTestBranch = "1512f44495c940c04bc0874789a76c3d0f99b5f5a2d67d3b5edea772001f21d9"

func TestPayoutSigningProfilesMatchCanonicalRegistry(t *testing.T) {
	data, err := os.ReadFile("../../../../../docs/lotus/network-profiles/v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var registry struct {
		ActiveProfiles  map[string]string `json:"active_profiles"`
		SigningProfiles map[string]string `json:"signing_profiles"`
		Profiles        map[string]struct {
			Name string `json:"signing_network_name"`
			ID   string `json:"signing_chain_id_hex"`
		} `json:"profiles"`
	}
	if err := json.Unmarshal(data, &registry); err != nil {
		t.Fatal(err)
	}
	reset := registry.Profiles[registry.SigningProfiles["testnet"]]
	derived := blake3.Sum256([]byte("Lotus/chain\x00" + reset.Name))
	if resetPayoutChainID != reset.ID || hex.EncodeToString(derived[:]) != reset.ID {
		t.Fatal("reset payout signing ID differs from the registry or the network name")
	}
	if historicalPayoutChainID != registry.Profiles["lotus-public-testnet-2"].ID {
		t.Fatal("historical payout signing ID differs from the registry")
	}
	if activeTestnetProfileID != registry.ActiveProfiles["testnet"] || walletNetworks["testnet"].ID != activeTestnetProfileID {
		t.Fatal("wallet links, the wallet gateway and the mining worker must name the registry's active testnet profile")
	}
	mainnet := registry.Profiles[registry.SigningProfiles["mainnet"]]
	derived = blake3.Sum256([]byte("Lotus/chain\x00" + mainnet.Name))
	if mainnetChainID != mainnet.ID || hex.EncodeToString(derived[:]) != mainnet.ID ||
		mainnetProfileID != registry.SigningProfiles["mainnet"] || walletNetworks["mainnet"].ID != mainnetProfileID {
		t.Fatal("the mainnet profile or chain ID differs from the registry or the network name")
	}
	for name, id := range map[string]string{"mainnet": mainnetChainID, "testnet": resetPayoutChainID, "regtest": regtestChainID} {
		if hex.EncodeToString(func() []byte { raw := lotusNetworks[name].ChainID; return raw[:] }()) != id ||
			id != registry.Profiles[registry.SigningProfiles[name]].ID {
			t.Fatalf("signed messages on %s use a chain ID other than the registry's", name)
		}
	}
}

// Mainnet payouts use the current branch tag, and only on the mainnet chain.
func TestMiningRewardBranchOnMainnet(t *testing.T) {
	mainnet, testnet := walletNetworks["mainnet"], walletNetworks["testnet"]
	root, valid := miningRewardBranch(typedMainnetAddress, mainnet, mustDecodeHex(t, mainnetChainID))
	if !valid || hex.EncodeToString(root[:]) != typedMainnetBranch {
		t.Fatalf("mainnet branch = %x, valid = %v", root, valid)
	}
	for name, chainID := range map[string]string{"testnet": resetPayoutChainID, "earlier testnet": historicalPayoutChainID, "regtest": regtestChainID, "none": ""} {
		if _, valid := miningRewardBranch(typedMainnetAddress, mainnet, mustDecodeHex(t, chainID)); valid {
			t.Errorf("mainnet payouts were read from a node on %s", name)
		}
	}
	if _, valid := miningRewardBranch(minedTestAddress, mainnet, mustDecodeHex(t, mainnetChainID)); valid {
		t.Error("a testnet address was looked up on mainnet")
	}
	if _, valid := miningRewardBranch(typedMainnetAddress, testnet, mustDecodeHex(t, resetPayoutChainID)); valid {
		t.Error("a mainnet address was looked up on the testnet")
	}
}

func mustDecodeHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestMiningRewardBranchMatchesDaemon(t *testing.T) {
	profile := walletNetworks["testnet"]
	chainID := mustDecodeHex(t, historicalPayoutChainID)
	root, valid := miningRewardBranch(minedTestAddress, profile, chainID)
	if !valid || hex.EncodeToString(root[:]) != minedTestBranch {
		t.Fatalf("wallet branch = %s, valid = %v", root, valid)
	}
	if _, valid := miningRewardBranch("rxpi"+minedTestAddress[4:], profile, chainID); valid {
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
	profile := walletNetworks["testnet"]
	chainID := mustDecodeHex(t, historicalPayoutChainID)
	for _, v := range fixture.Vectors {
		canonical, accepted := canonicalWalletLinkAddress(strings.ToUpper(v.Address), profile)
		root, valid := miningRewardBranch(v.Address, profile, chainID)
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
		if !found || !valid || hex.EncodeToString(root[:]) != want {
			t.Errorf("payout branch for %s = %q, want %q", v.Address, root, want)
		}
	}
}

// The page follows the configured node's checkpoint and uses the signing
// chain ID of that snapshot to choose a supported branch domain.
func TestPayoutPageReadsOneSnapshotAndCountsMaturity(t *testing.T) {
	network := walletNetworks["testnet"]
	network.coinbaseMaturity = 100
	profile := network
	profile.Checkpoint = strings.Repeat("d5", 31) + "34"
	reversedCheckpoint := "34" + strings.Repeat("d5", 31)
	branchBytes := mustDecodeHex(t, minedTestBranch)
	for _, name := range []string{"valid", "valid-reverse-native", "chain-reset", "different-generation", "unsupported-chain", "redirect"} {
		t.Run(name, func(t *testing.T) {
			txid := "12" + strings.Repeat("34", 31)
			reversedTxid := strings.Repeat("34", 31) + "12"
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
					Genesis:      mustDecodeHex(t, strings.Repeat("a", 64)),
					ChainId:      mustDecodeHex(t, historicalPayoutChainID),
					ProfileId:    mustDecodeHex(t, strings.Repeat("c", 64)),
					Tip:          mustDecodeHex(t, strings.Repeat("e", 64)),
					Height:       2,
					ServiceEpoch: []byte("0123456789abcdef"),
					Generation:   7,
				}
				if name == "unsupported-chain" {
					snapshot.ChainId = bytes.Repeat([]byte{0xbb}, 32)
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
					checkpoint := profile.Checkpoint
					if name == "chain-reset" {
						checkpoint = reversedCheckpoint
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
			runProfile := profile
			if name == "valid-reverse-native" {
				runProfile.rpcHashOrder = "reverse-native"
			}
			index, err := newMiningPayoutIndex(server.URL, &network)
			if err != nil {
				t.Fatal(err)
			}
			page, err := index.page(t.Context(), runProfile, minedTestAddress, "")
			if name == "valid" || name == "valid-reverse-native" {
				wantTxID := txid
				if runProfile.rpcHashOrder == "reverse-native" {
					wantTxID = reversedTxid
				}
				if err != nil || len(page.Payouts) != 1 || page.Payouts[0].TxID != wantTxID ||
					page.Payouts[0].Wait == nil || *page.Payouts[0].Wait != 99 {
					t.Fatalf("wrong payout: %+v (%v)", page, err)
				}
			} else if err == nil {
				t.Fatal("accepted an inconsistent index read")
			}
			if (name == "chain-reset" || name == "different-generation") && !errors.Is(err, errMiningSnapshotChanged) {
				t.Fatal("a changed chain was not reported as such:", err)
			}
			if (name == "chain-reset" || name == "unsupported-chain" || name == "redirect") && calls.Load() != 1 {
				t.Fatal("made a follow-up request after failing initial admission")
			}
			// The chain the index reports is the one Citizens serves.
			if served, err := index.chain.profile(t.Context()); name == "valid" &&
				(err != nil || served.Checkpoint != profile.Checkpoint || served.ID != network.ID) {
				t.Fatalf("chain not read from the node: %#v, %v", served, err)
			}
		})
	}
}

func TestMiningRewardBranchMatchesStagedVector(t *testing.T) {
	address, expected := stagedRewardVector(t)
	profile := walletNetworks["testnet"]
	chainID := mustDecodeHex(t, resetPayoutChainID)
	branch, valid := miningRewardBranch(address, profile, chainID)
	if !valid || !bytes.Equal(branch[:], expected) {
		t.Fatalf("renamed payout branch = %x, want %x", branch, expected)
	}
	profile.Network = "regtest"
	if _, valid := miningRewardBranch(address, profile, chainID); valid {
		t.Fatal("accepted a payout on an unsupported network")
	}
}

func stagedRewardVector(t *testing.T) (string, []byte) {
	t.Helper()
	data, err := os.ReadFile("../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Schema  string `json:"schema"`
		Vectors []struct {
			Name       string `json:"name"`
			Wire       string `json:"transaction_hex"`
			SpentCoins []struct {
				Output string `json:"coin_output_hex"`
			} `json:"spent_coins"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	if fixture.Schema != "lotus/fee-vectors/11" {
		t.Fatalf("unexpected fee vector schema %q", fixture.Schema)
	}
	// This address uses the key hash in the shared vector's spend witness.
	const address = "txpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlms9cnlnqw2"
	const keyHashScript = "7aba20f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f792bb"
	for _, v := range fixture.Vectors {
		if v.Name != "keyhash-payment-1in-2out" {
			continue
		}
		if len(v.SpentCoins) != 1 || !strings.Contains(v.Wire, keyHashScript) {
			t.Fatal("unexpected shared key-hash payment witness")
		}
		output := mustDecodeHex(t, v.SpentCoins[0].Output)
		if len(output) != 45 || output[0] != 0 || output[9] != 1 || !bytes.Equal(output[42:], []byte{1, 1, 0}) {
			t.Fatal("expected the shared vector's one-branch plain output")
		}
		return address, output[10:42]
	}
	t.Fatal("missing shared key-hash payment vector")
	return "", nil
}

func TestMiningPayoutRouteUsesSessionChainDomain(t *testing.T) {
	dsn := os.Getenv("LOTUS_CITIZENS_HOSTED_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable PostgreSQL")
	}
	pool, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := migrateSignup(t.Context(), pool); err != nil {
		t.Fatal(err)
	}
	origin, err := url.Parse("https://lotus.example.test")
	if err != nil {
		t.Fatal(err)
	}
	// Admitting mainnet addresses is a migration that may run again.
	for range 2 {
		if _, err := pool.Exec(t.Context(), walletLinkNetworksMigration); err != nil {
			t.Fatal(err)
		}
	}
	service := &signup{pool: pool, origin: origin}
	stagedAddress, stagedBranch := stagedRewardVector(t)
	for _, example := range []struct {
		name, network, chainID, address string
		branch                          []byte
	}{
		{"historical", "testnet", historicalPayoutChainID, minedTestAddress, mustDecodeHex(t, minedTestBranch)},
		{"renamed", "testnet", resetPayoutChainID, stagedAddress, stagedBranch},
		{"foreign", "testnet", "244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a", stagedAddress, nil},
		{"mainnet", "mainnet", mainnetChainID, typedMainnetAddress, mustDecodeHex(t, typedMainnetBranch)},
		{"mainnet-node-on-testnet", "mainnet", resetPayoutChainID, typedMainnetAddress, nil},
	} {
		t.Run(example.name, func(t *testing.T) {
			ctx := t.Context()
			profile := walletNetworks[example.network]
			profile.Checkpoint = "01" + strings.Repeat("ac", 31)
			var account string
			err := pool.QueryRow(ctx, `INSERT INTO citizens.accounts (id,email,name,password_hash,created_at,email_verified_at)
				VALUES (gen_random_uuid(),$1,'Payout test','fixture',now(),now()) RETURNING id::text`, "mining-domain-"+example.name+"@example.test").Scan(&account)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if _, err := pool.Exec(context.Background(), `DELETE FROM citizens.accounts WHERE id=$1::text::uuid`, account); err != nil {
					t.Error(err)
				}
			})
			var token [32]byte
			rand.Read(token[:])
			digest := sha256.Sum256(token[:])
			if _, err := pool.Exec(ctx, `INSERT INTO citizens.sessions (token_digest,account_id,created_at,expires_at)
				VALUES ($1,$2::text::uuid,now(),now()+interval '1 hour')`, digest[:], account); err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(ctx, `INSERT INTO citizens.wallet_links (account_id,profile_id,checkpoint,address,revision)
				VALUES ($1::text::uuid,$2,$3,$4,1)`, account, profile.ID, profile.Checkpoint, example.address); err != nil {
				t.Fatal(err)
			}
			checkpoint := mustDecodeHex(t, profile.Checkpoint)
			snapshot := &chronikpb.LotusSnapshot{ChainId: mustDecodeHex(t, example.chainID), Genesis: bytes.Repeat([]byte{2}, 32),
				ProfileId: bytes.Repeat([]byte{3}, 32), Height: 1, Tip: checkpoint, ServiceEpoch: bytes.Repeat([]byte{4}, 16)}
			coverage := &chronikpb.LotusCoverage{Complete: true, ThroughHeight: 1, Scope: "canonical_confirmed"}
			txid := append([]byte{5}, bytes.Repeat([]byte{6}, 31)...)
			var branchReads atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var msg proto.Message
				switch r.URL.Path {
				case "/explorer/blocks/by-height/1":
					msg = &chronikpb.LotusBlockResponse{SnapshotToken: "domain-snapshot", Snapshot: snapshot, Coverage: coverage,
						Block: &chronikpb.LotusBlockDetail{Summary: &chronikpb.LotusBlockSummary{BlockId: checkpoint, Height: 1, Status: "confirmed"}}}
				case "/branches/outputs":
					branchReads.Add(1)
					var query chronikpb.BranchQueryRequest
					body, err := io.ReadAll(r.Body)
					if err != nil || proto.Unmarshal(body, &query) != nil || r.Method != "POST" || r.URL.Query().Get("snapshot_token") != "domain-snapshot" ||
						len(query.AnyBranch) != 1 || !bytes.Equal(query.AnyBranch[0], example.branch) {
						t.Error("the payout query did not use the session address's expected branch and snapshot")
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					msg = &chronikpb.BranchQueryResponse{SnapshotToken: "domain-snapshot", Snapshot: snapshot, Coverage: coverage, Exhausted: true,
						Items: []*chronikpb.BranchMatch{{Record: &chronikpb.LotusOutputRecord{Branches: [][]byte{example.branch},
							Paths: []*chronikpb.LotusBranchPath{{Indices: []uint32{0}}}, Value: 1234, Txid: txid,
							Creation: &chronikpb.LotusTxLocation{Txid: txid, Height: 1, TxIndex: 0}}}}}
				default:
					t.Error("unexpected Chronik route", r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
					return
				}
				encoded, err := proto.Marshal(msg)
				if err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusInternalServerError)
					return
				}
				w.Header().Set("Content-Type", miningProtobufContentType)
				_, _ = w.Write(encoded)
			}))
			defer upstream.Close()
			index, err := newMiningPayoutIndex(upstream.URL, &profile)
			if err != nil {
				t.Fatal(err)
			}
			mux := http.NewServeMux()
			// The testnet is the default here; the mainnet examples name theirs.
			query := ""
			if example.network != "testnet" {
				query = "?network=" + example.network
			}
			service.registerMiningPayouts(mux, &walletChains{fallback: "testnet",
				chains:  map[string]*walletChain{example.network: index.chain},
				payouts: map[string]*miningPayoutIndex{example.network: index}})
			request := httptest.NewRequest(http.MethodGet, origin.String()+miningPayoutPath+query, nil)
			reply := httptest.NewRecorder()
			mux.ServeHTTP(reply, request)
			if reply.Code != http.StatusUnauthorized || branchReads.Load() != 0 {
				t.Fatal("the payout route allowed a request without a session")
			}
			request.AddCookie(&http.Cookie{Name: service.sessionCookieName(), Value: tokenEncoding.EncodeToString(token[:])})
			reply = httptest.NewRecorder()
			mux.ServeHTTP(reply, request)
			if example.branch == nil {
				if reply.Code != http.StatusServiceUnavailable || branchReads.Load() != 0 {
					t.Fatalf("the payout route queried an unsupported chain: %d, reads=%d", reply.Code, branchReads.Load())
				}
				return
			}
			var page miningPayoutPage
			if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &page) != nil || branchReads.Load() != 1 ||
				len(page.Payouts) != 1 || page.Payouts[0].TxID != formatMiningTxID(txid, profile.rpcHashOrder) || page.Payouts[0].Atoms != "1234" || page.Scope == "" {
				t.Fatalf("payout route did not confirm the session's payout: %d %s", reply.Code, reply.Body)
			}
		})
	}
}
