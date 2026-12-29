package main

import (
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/proto"
)

const fixtureBits = 0x1d00ffff

func nativeDetail(b block, obsHeight int64) map[string]any {
	wire := make([]byte, 134)
	parent, _ := hex.DecodeString(b.parent)
	copy(wire, parent)
	binary.LittleEndian.PutUint32(wire[32:], fixtureBits)
	for i := 0; i < 6; i++ {
		wire[36+i] = byte(uint64(b.timestamp) >> (8 * i))
	}
	binary.LittleEndian.PutUint64(wire[42:], 123)
	binary.LittleEndian.PutUint32(wire[50:], 2)
	binary.LittleEndian.PutUint64(wire[54:], 250)
	binary.LittleEndian.PutUint64(wire[62:], uint64(b.height))
	copy(wire[70:], []byte{1, 2})
	copy(wire[102:], []byte{3, 4})
	return map[string]any{"block_id": b.hash, "prev_id": b.parent, "height": strconv.FormatInt(b.height, 10), "time": strconv.FormatInt(b.timestamp, 10), "tx_count": strconv.FormatInt(b.txs, 10), "size": "250", "status": "confirmed", "confirmations": strconv.FormatInt(obsHeight-b.height+1, 10), "body_availability": "complete", "header_wire": hex.EncodeToString(wire),
		"header": map[string]string{"prev_id": b.parent, "bits": strconv.Itoa(fixtureBits), "height": strconv.FormatInt(b.height, 10), "time": strconv.FormatInt(b.timestamp, 10), "nonce": "123", "version": "2", "size": "250", "tx_root": hex.EncodeToString(wire[70:102]), "state_root": hex.EncodeToString(wire[102:134])}}
}

func fixtureTxID(b block, index int) string { return digest(10_000 + int(b.height)*100 + index*2) }
func fixtureTx(b block, index int, obsHeight int64) map[string]any {
	return map[string]any{"txid": fixtureTxID(b, index), "txhash": digest(10_001 + int(b.height)*100 + index*2), "location": map[string]string{"block_id": b.hash, "height": strconv.FormatInt(b.height, 10), "tx_index": strconv.Itoa(index)}, "status": "confirmed", "confirmations": strconv.FormatInt(obsHeight-b.height+1, 10), "input_count": "1", "output_count": "1"}
}
func fixtureOutput(b block, index int, mutation string) map[string]any {
	flags := 0
	amount := int64(10)
	if index == 0 {
		amount = 5000 + b.height
		if mutation == "burn_coinbase" {
			flags = 2
		}
	} else if index == 1 {
		flags = 2
		amount = 7
	} else if index == 2 {
		flags = 3
		amount = 9
	}
	id := zeroHash
	if flags&1 != 0 {
		id = digest(333)
	}
	paths := [][]string{{"0"}}
	if flags&2 != 0 {
		paths = [][]string{}
	}
	txid := fixtureTxID(b, index)
	return map[string]any{"txid": txid, "out_idx": "0", "value": strconv.FormatInt(amount, 10), "flags": strconv.Itoa(flags), "has_token": flags&1 != 0, "is_burn": flags&2 != 0, "has_state": false, "token_id": id, "state_root": zeroHash, "branches": []string{digest(48)}, "paths": paths,
		"creation": map[string]string{"txid": txid, "txhash": digest(10_001 + int(b.height)*100 + index*2), "block_id": b.hash, "height": strconv.FormatInt(b.height, 10), "tx_index": strconv.Itoa(index)}}
}

type economicFixture struct {
	fake          *fakeChronik
	enabled       bool
	hashOrder     string
	coinbaseAtOne []uint64
	// money answers a block's totals and what its coinbase paid; false is a
	// node that does not answer.
	money func(block) (blockMoney, bool)
}

type blockMoney struct {
	spent, sent, burned int64
	paid                []paidOutput
}

func (f *economicFixture) urlHash(digestHex string) string {
	order := f.hashOrder
	if order == "" {
		order = defaultNodeHashOrder
	}
	return convertNodeHash(digestHex, order)
}

func (f *economicFixture) paidBy(b block) []paidOutput {
	if f.money == nil {
		return nil
	}
	m, _ := f.money(b)
	return m.paid
}

func (f *economicFixture) setMoney(money func(block) (blockMoney, bool)) {
	f.fake.mu.Lock()
	defer f.fake.mu.Unlock()
	f.money = money
}

func (f *economicFixture) set(chain []block, mutation string, enabled bool) {
	f.fake.set(chain, mutation)
	f.fake.mu.Lock()
	f.enabled = enabled
	f.fake.mu.Unlock()
}
func (f *economicFixture) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/explorer/blocks" {
		f.fake.ServeHTTP(w, r)
		return
	}
	f.fake.mu.Lock()
	defer f.fake.mu.Unlock()
	tip := f.fake.blocks[len(f.fake.blocks)-1]
	height := strconv.FormatInt(tip.height, 10)
	generation := strconv.Itoa(f.fake.generation)
	gen := uint64(f.fake.generation)
	anch := anchor{tip.hash, height}
	c := coverage{"0", height, true, "canonical_confirmed"}
	snap := snapshot{f.fake.binding, tip.hash, height, "fixture-epoch", generation}
	token := "fixture-token-" + generation
	if r.URL.Path == "/status" {
		writeProto(w, &chronikpb.LotusStatusResponse{
			Ready:               true,
			Reason:              "ready",
			IndexedAnchor:       toPBAnchor(anch),
			AuthoritativeAnchor: toPBAnchor(anch),
			ServiceEpoch:        epochBytes(snap.Epoch),
			Generation:          &gen,
			Binding:             toPBBinding(snap.binding),
			Coverage:            toPBCoverage(c),
			Capabilities:        &chronikpb.LotusCapabilities{Blocks: true, Transactions: f.enabled, Outputs: f.enabled},
		})
		return
	}
	if height, ok := strings.CutPrefix(r.URL.Path, "/block/"); ok {
		for _, b := range f.fake.blocks {
			if f.money == nil || strconv.FormatInt(b.height, 10) != height {
				continue
			}
			if m, ok := f.money(b); ok {
				var paid int64
				for _, o := range m.paid {
					paid += o.amount
				}
				writeProto(w, &chronikpb.Block{BlockInfo: &chronikpb.BlockInfo{
					Hash: mustHex(b.hash), Height: int32(b.height), NBits: fixtureBits,
					SumInputSats: strconv.FormatInt(m.spent, 10), SumNormalOutputSats: strconv.FormatInt(m.sent, 10),
					SumCoinbaseOutputSats: strconv.FormatInt(paid, 10), SumBurnedSats: strconv.FormatInt(m.burned, 10),
				}})
				return
			}
		}
		http.NotFound(w, r)
		return
	}
	if r.URL.Query().Get("snapshot_token") != token {
		http.Error(w, "stale", 409)
		return
	}
	if f.fake.mutation == "economic_pin" {
		token = "changed"
	}
	path := strings.TrimPrefix(r.URL.Path, "/explorer/")
	pbSnap := toPBSnapshot(snap)
	pbCov := toPBCoverage(c)
	for _, b := range f.fake.blocks {
		blockURL := f.urlHash(b.hash)
		if path == "blocks/"+blockURL {
			d := jsonBlockDetailToPB(nativeDetail(b, tip.height))
			if f.fake.mutation == "economic_wire" {
				d.HeaderWire = []byte{0}
			}
			writeProto(w, &chronikpb.LotusBlockResponse{
				SnapshotToken: token, Snapshot: pbSnap, Coverage: pbCov, Block: d,
			})
			return
		}
		if path == "blocks/"+blockURL+"/transactions" {
			n, _ := strconv.Atoi(r.URL.Query().Get("page_size"))
			n = min(n, int(b.txs))
			items := make([]*chronikpb.LotusTxSummary, 0, n)
			for idx := 0; idx < n; idx++ {
				rec := jsonTxSummaryToPB(fixtureTx(b, idx, tip.height))
				if idx == 0 && b.height == 1 && len(f.coinbaseAtOne) > 0 {
					rec.OutputCount = uint32(len(f.coinbaseAtOne))
				}
				if paid := f.paidBy(b); idx == 0 && paid != nil {
					rec.OutputCount = uint32(len(paid))
				}
				items = append(items, rec)
			}
			exhausted := int64(n) == b.txs
			next := ""
			if !exhausted {
				next = "more"
			}
			writeProto(w, &chronikpb.LotusBlockTxsResponse{
				SnapshotToken: token, Snapshot: pbSnap, Coverage: pbCov,
				Items: items, NextCursor: next, Exhausted: exhausted,
			})
			return
		}
		for idx := 0; idx < int(b.txs); idx++ {
			prefix := "transactions/by-id/" + f.urlHash(fixtureTxID(b, idx))
			if path == prefix+"/inputs" {
				rec := &chronikpb.LotusTxInputRecord{
					InputIndex:   0,
					Flags:        2,
					Kind:         "coinbase",
					PrevTxid:     mustHex(b.parent),
					PrevIndex:    uint32(b.height),
					Sequence:     4294967295,
					WitnessCount: 0,
					ResolvedCoin: &chronikpb.LotusResolvedCoin{Availability: "not_applicable"},
				}
				switch f.fake.mutation {
				case "economic_input":
					rec.Kind = "spend"
				case "economic_sentinel_coinbase":
					rec.PrevTxid = mustHex(zeroHash)
					rec.PrevIndex = 4294967295
				case "economic_coinbase_height":
					rec.PrevIndex = uint32(b.height + 1)
				}
				writeProto(w, &chronikpb.LotusTxInputsResponse{
					SnapshotToken: token, Snapshot: pbSnap, Coverage: pbCov,
					Items: []*chronikpb.LotusTxInputRecord{rec}, Exhausted: true,
				})
				return
			}
			if path == prefix+"/outputs" {
				rawOut, _ := json.Marshal(fixtureOutput(b, idx, f.fake.mutation))
				var outMap map[string]any
				_ = json.Unmarshal(rawOut, &outMap)
				rec := jsonOutputToPB(outMap)
				if f.fake.mutation == "economic_output" {
					rec.OutIdx = 1
				}
				items := []*chronikpb.LotusOutputRecord{rec}
				if idx == 0 && b.height == 1 && len(f.coinbaseAtOne) > 0 {
					items = make([]*chronikpb.LotusOutputRecord, 0, len(f.coinbaseAtOne))
					for i, value := range f.coinbaseAtOne {
						out := proto.Clone(rec).(*chronikpb.LotusOutputRecord)
						out.OutIdx, out.Value = uint32(i), value
						items = append(items, out)
					}
				}
				if paid := f.paidBy(b); idx == 0 && paid != nil {
					items = make([]*chronikpb.LotusOutputRecord, 0, len(paid))
					for i, o := range paid {
						out := proto.Clone(rec).(*chronikpb.LotusOutputRecord)
						out.OutIdx, out.Value = uint32(i), uint64(o.amount)
						if o.branch != "" {
							out.Branches = [][]byte{mustHex(o.branch)}
						}
						items = append(items, out)
					}
				}
				writeProto(w, &chronikpb.LotusTxOutputsResponse{
					SnapshotToken: token, Snapshot: pbSnap, Coverage: pbCov,
					Items: items, Exhausted: true,
				})
				return
			}
		}
	}
	http.NotFound(w, r)
}

func economicTestSource(t *testing.T) (source, *economicFixture) {
	return economicTestSourceWithOrder(t, defaultNodeHashOrder)
}

func economicTestSourceWithOrder(t *testing.T, order string) (source, *economicFixture) {
	t.Helper()
	id := identity{"fixture-testnet", binding{digest(99), digest(1), digest(100)}, digest(2)}
	fixture := &economicFixture{fake: &fakeChronik{binding: id.Binding}, hashOrder: order}
	fixture.set(testChain(), "", true)
	server := httptest.NewServer(fixture)
	t.Cleanup(server.Close)
	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return source{base: base, http: sourceClient(), id: id, hashOrder: order}, fixture
}

func TestEconomicNativeFacts(t *testing.T) {
	work, diff, err := targetFacts(fixtureBits)
	if err != nil || work.String() != "4295032833" || diff.String() != "1000000000000000000" {
		t.Fatalf("bad target facts %v %v %v", work, diff, err)
	}
	_, regtestDifficulty, err := targetFacts(0x207fffff)
	if err != nil || regtestDifficulty.String() != "465654237" {
		t.Fatalf("regtest difficulty incorrect: %v %v", regtestDifficulty, err)
	}
	for _, bits := range []uint32{0, 0x1d80ffff, 0x2300ffff, 0x02000001, 0x04000080} {
		if _, _, e := targetFacts(bits); e == nil {
			t.Fatalf("accepted invalid target %08x", bits)
		}
	}
	s, fixture := economicTestSource(t)
	ctx := t.Context()
	p, err := s.prepare(ctx, state{tipHeight: -1}, nil)
	if err != nil {
		t.Fatal(err)
	}
	assertDecimal(t, p.economic[0].work, "")
	assertDecimal(t, p.economic[0].payout, "")
	assertDecimal(t, p.economic[0].explicitBurn, "0")
	assertDecimal(t, p.economic[2].work, "4295032833")
	assertDecimal(t, p.economic[2].payout, "5002")
	assertDecimal(t, p.economic[2].explicitBurn, "7") // Token burn of 9 is not native XPI.
	for _, mutation := range []string{"economic_wire", "economic_pin", "economic_input", "economic_sentinel_coinbase", "economic_coinbase_height", "economic_output"} {
		fixture.set(testChain(), mutation, true)
		if _, err = s.prepare(ctx, state{tipHeight: -1}, nil); err == nil {
			t.Fatalf("accepted %s", mutation)
		}
	}
	fixture.set(testChain(), "burn_coinbase", true)
	p, err = s.prepare(ctx, state{tipHeight: -1}, nil)
	if err != nil {
		t.Fatal(err)
	}
	assertDecimal(t, p.economic[1].payout, "")
	assertDecimal(t, p.economic[1].explicitBurn, "5008")
	chain := testChain()
	chain[3].txs = maxBurnTransactions + 1
	fixture.set(chain, "", true)
	p, err = s.prepare(ctx, state{tipHeight: -1}, nil)
	if err != nil {
		t.Fatal(err)
	}
	assertDecimal(t, p.economic[3].payout, "5003")
	assertDecimal(t, p.economic[3].explicitBurn, "")

	// Economic ingestion must match the active node's URL hash byte order in both modes.
	for _, order := range []string{"reverse-native", "native"} {
		t.Run("hash_order="+order, func(t *testing.T) {
			ordered, _ := economicTestSourceWithOrder(t, order)
			plan, err := ordered.prepare(ctx, state{tipHeight: -1}, nil)
			if err != nil {
				t.Fatalf("prepare (%s): %v", order, err)
			}
			assertDecimal(t, plan.economic[2].payout, "5002")
			assertDecimal(t, plan.economic[2].explicitBurn, "7")
			mismatched := ordered
			if order == "reverse-native" {
				mismatched.hashOrder = "native"
			} else {
				mismatched.hashOrder = "reverse-native"
			}
			if _, err := mismatched.prepare(ctx, state{tipHeight: -1}, nil); err == nil {
				t.Fatalf("mismatched order (%s against %s) unexpectedly succeeded", mismatched.hashOrder, order)
			}
		})
	}
}

func TestEconomicCoinbasePayoutAmountRange(t *testing.T) {
	const max = 1 << 62
	for _, tc := range []struct {
		name     string
		outputs  []uint64
		expected string
	}{
		{"exact split limit", []uint64{max - 10000, 10000}, "4611686018427387904"},
		{"split payout above limit", []uint64{max - 9999, 10000}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, fixture := economicTestSource(t)
			fixture.fake.mu.Lock()
			fixture.coinbaseAtOne = tc.outputs
			fixture.fake.mu.Unlock()
			p, err := s.prepare(t.Context(), state{tipHeight: -1}, nil)
			if tc.expected == "" {
				if err == nil || !strings.Contains(err.Error(), "native gross payout overflow") {
					t.Fatalf("oversized coinbase payout: got error %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			assertDecimal(t, p.economic[1].payout, tc.expected)
		})
	}
}

func TestSharedHeaderHistoryWorkVectors(t *testing.T) {
	data, err := os.ReadFile("../../tools/lotus-v2-reference/vectors/header_history_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Leaves []struct {
			Bits   uint32 `json:"bits"`
			Height uint64 `json:"height"`
			Work   string `json:"w"`
		} `json:"leaves"`
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors.Leaves) == 0 {
		t.Fatal("shared header history vectors are empty")
	}
	for _, v := range vectors.Leaves {
		encoded, err := hex.DecodeString(v.Work)
		if err != nil {
			t.Fatal(err)
		}
		slices.Reverse(encoded)
		want := new(big.Int).SetBytes(encoded)
		work, _, err := targetFacts(v.Bits)
		if err != nil {
			t.Fatal(err)
		}
		if work.Cmp(want) != 0 {
			t.Errorf("work at height %d = %s, want %s", v.Height, work, want)
		}
	}
}

func TestPinnedPublicTestnetEconomicFacts(t *testing.T) {
	var fixture struct {
		Seed struct {
			Token    string   `json:"snapshot_token"`
			Snapshot snapshot `json:"snapshot"`
			Data     struct {
				Items []struct {
					Hash   string `json:"block_id"`
					Parent string `json:"prev_id"`
					Height string `json:"height"`
					Time   string `json:"time"`
					Txs    string `json:"tx_count"`
				} `json:"items"`
			} `json:"data"`
		} `json:"seed"`
		Records map[string]json.RawMessage `json:"records"`
	}
	data, err := os.ReadFile("testdata/public-testnet-blocks-0-1.json")
	if err != nil || json.Unmarshal(data, &fixture) != nil {
		t.Fatalf("fixture unreadable: %v", err)
	}
	id := identity{"lotus-public-testnet-2", fixture.Seed.Snapshot.binding, "a84e97d8699152d7f6e785b81a3b52df5fe7178cdc50ce62002e782bca060000"}
	obs := observation{snapshot: fixture.Seed.Snapshot, token: fixture.Seed.Token, economic: true}
	obs.height, _ = strconv.ParseInt(obs.snapshot.Height, 10, 64)
	// Archived pre-reset capture predates Chronik serving coinbase inputs as mined.
	coinbaseSelectors := map[string]struct {
		parent string
		height uint32
	}{
		"transactions/by-id/7884aea8589a013e788d054c1860c9c7287c5abf3c95d4d52f088a425acbfe14/inputs": {zeroHash, 0},
		"transactions/by-id/62e1a87b5cbd0f5372fb7783b9af23d2363b86e61fe630822eb731b5cde959e6/inputs": {id.Binding.Genesis, 1},
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("snapshot_token") != obs.token {
			http.Error(w, "stale", 409)
			return
		}
		path := strings.TrimPrefix(r.URL.Path, "/explorer/")
		body, ok := fixture.Records[path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		msg := capturedRecordToProto(path, body)
		if sel, ok := coinbaseSelectors[path]; ok {
			if resp, ok := msg.(*chronikpb.LotusTxInputsResponse); ok && len(resp.Items) == 1 {
				resp.Items[0].PrevTxid = mustHex(sel.parent)
				resp.Items[0].PrevIndex = sel.height
			}
		}
		writeProto(w, msg)
	}))
	defer server.Close()
	base, _ := url.Parse(server.URL)
	s := source{base: base, http: sourceClient(), id: id, hashOrder: "native"}
	for _, record := range fixture.Seed.Data.Items {
		height, _ := strconv.ParseInt(record.Height, 10, 64)
		timestamp, _ := strconv.ParseInt(record.Time, 10, 64)
		txs, _ := strconv.ParseInt(record.Txs, 10, 64)
		b := block{height, timestamp, txs, record.Hash, record.Parent}
		path := "blocks/" + b.hash
		var envelope economicEnvelope
		if err := json.Unmarshal(fixture.Records[path], &envelope); err != nil {
			t.Fatal(err)
		}
		detail := capturedRecordToProto(path, fixture.Records[path]).(*chronikpb.LotusBlockResponse).GetBlock()
		wireBits, err := verifyOracleBlockHeader(envelope.Data, b.parent, uint64(b.height), b.timestamp, detail.GetSummary().GetSize(), "native")
		if err != nil {
			t.Fatal(err)
		}
		nativeBits, err := readNativeHeader(b, obs, detail)
		if err != nil || wireBits != nativeBits {
			t.Fatalf("header readers disagree at %d: oracle bits %x, native bits %x, error %v", b.height, wireBits, nativeBits, err)
		}
		// Verify reverse-native oracle header check against the same raw header_wire.
		var revData map[string]any
		if err := json.Unmarshal(envelope.Data, &revData); err != nil {
			t.Fatal(err)
		}
		revHeader := revData["header"].(map[string]any)
		revHeader["prev_id"] = convertNodeHash(revHeader["prev_id"].(string), "reverse-native")
		revHeader["tx_root"] = convertNodeHash(revHeader["tx_root"].(string), "reverse-native")
		revHeader["state_root"] = convertNodeHash(revHeader["state_root"].(string), "reverse-native")
		revRaw, _ := json.Marshal(revData)
		if revBits, err := verifyOracleBlockHeader(revRaw, convertNodeHash(b.parent, "reverse-native"), uint64(b.height), b.timestamp, detail.GetSummary().GetSize(), "reverse-native"); err != nil || revBits != nativeBits {
			t.Fatalf("reverse-native header check failed at %d: bits %x err %v", b.height, revBits, err)
		}
		if _, err := verifyOracleBlockHeader(revRaw, convertNodeHash(b.parent, "reverse-native"), uint64(b.height), b.timestamp, detail.GetSummary().GetSize(), "native"); err == nil {
			t.Fatalf("native oracle header check accepted reversed header fields at height %d", b.height)
		}
		for field, replacement := range map[string]string{
			"time": "1", "nonce": "1", "size": "999", "height": "99",
			"tx_root": zeroHash, "state_root": zeroHash,
		} {
			var altered map[string]any
			if err := json.Unmarshal(envelope.Data, &altered); err != nil {
				t.Fatal(err)
			}
			altered["header"].(map[string]any)[field] = replacement
			raw, err := json.Marshal(altered)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := verifyOracleBlockHeader(raw, b.parent, uint64(b.height), b.timestamp, detail.GetSummary().GetSize(), "native"); err == nil {
				t.Errorf("oracle accepted an altered %s at height %d", field, b.height)
			}
			if _, err := readNativeHeader(b, obs, jsonBlockDetailToPB(altered)); err == nil {
				t.Errorf("economic reader accepted an altered %s at height %d", field, b.height)
			}
		}
		fact, err := s.blockEconomic(t.Context(), obs, b)
		if err != nil {
			t.Fatal(err)
		}
		if b.height == 0 {
			assertDecimal(t, fact.work, "")
			assertDecimal(t, fact.payout, "")
		} else {
			assertDecimal(t, fact.payout, "5000000000")
			assertDecimal(t, fact.work, "131072")
		}
		assertDecimal(t, fact.explicitBurn, "0")
	}
}

// The reset testnet's genesis block carries a second, legacy transaction whose
// only output is a legacy script output. The fixture holds the index's own
// protobuf responses for blocks 0 and 1, so field presence is exactly as served.
func TestPinnedResetTestnetGenesisProtobuf(t *testing.T) {
	var fixture struct {
		Seed    []byte            `json:"seed"`
		Records map[string][]byte `json:"records"`
	}
	data, err := os.ReadFile("testdata/public-testnet-reset-blocks-0-1.pb.json")
	if err != nil || json.Unmarshal(data, &fixture) != nil {
		t.Fatalf("fixture unreadable: %v", err)
	}
	var seed chronikpb.LotusBlocksResponse
	if err := proto.Unmarshal(fixture.Seed, &seed); err != nil {
		t.Fatal(err)
	}
	snap, ok := pbSnapshot(seed.GetSnapshot())
	if !ok || len(seed.GetItems()) != 2 {
		t.Fatal("fixture seed is not a two-block page")
	}
	const blockOne = "4256490bb814558c2a5ecea8aa9aeca3840ad9183cd524b400a4ee8b70350000"
	id := identity{"lotus-public-testnet-2", snap.binding, blockOne}
	obs := observation{snapshot: snap, token: seed.GetSnapshotToken(), economic: true}
	obs.height = int64(seed.GetSnapshot().GetHeight())
	// Archived capture predates Chronik serving coinbase inputs as mined.
	coinbaseSelectors := map[string]struct {
		parent string
		height uint32
	}{
		"transactions/by-id/7b22ce0f313449b13728e279b18512c2dd8d68db91386640170c1082614b2aa3/inputs": {zeroHash, 0},
		"transactions/by-id/5969c1021e6298aa3062ad07511f0d2273214a36d02d184eb140220da0b610a3/inputs": {id.Binding.Genesis, 1},
	}
	var legacyPage chronikpb.LotusTxOutputsResponse
	const legacyTx = "aab0549a364feb0ed0cf49eaea8fc7b2d1dcaad866e76f4e1a18b11e2bfd46dd"
	if err := proto.Unmarshal(fixture.Records["transactions/by-id/"+legacyTx+"/outputs"], &legacyPage); err != nil || len(legacyPage.GetItems()) != 1 {
		t.Fatalf("fixture legacy output unreadable: %v", err)
	}
	if o := legacyPage.GetItems()[0]; !o.GetIsLegacy() || len(o.GetLegacyScript()) == 0 || len(o.GetBranches()) != 0 ||
		len(o.GetPaths()) != 0 || len(o.GetTokenId()) != 0 || len(o.GetStateRoot()) != 0 || o.GetValue() != 5000000000 {
		t.Fatal("fixture no longer holds the genesis legacy output as the index served it")
	}

	for _, order := range []string{"native", "reverse-native"} {
		t.Run(order, func(t *testing.T) {
			orderedRecords := make(map[string][]byte, len(fixture.Records))
			orderedCoinbase := make(map[string]struct {
				parent string
				height uint32
			}, len(coinbaseSelectors))
			rewriteKey := func(path string) string {
				parts := strings.Split(path, "/")
				for i, part := range parts {
					if hashPattern.MatchString(part) {
						parts[i] = convertNodeHash(part, order)
					}
				}
				return strings.Join(parts, "/")
			}
			for k, v := range fixture.Records {
				orderedRecords[rewriteKey(k)] = v
			}
			for k, v := range coinbaseSelectors {
				orderedCoinbase[rewriteKey(k)] = v
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				path := strings.TrimPrefix(r.URL.Path, "/explorer/")
				body, ok := orderedRecords[path]
				if !ok || r.URL.Query().Get("snapshot_token") != obs.token {
					http.NotFound(w, r)
					return
				}
				if sel, ok := orderedCoinbase[path]; ok {
					var resp chronikpb.LotusTxInputsResponse
					if err := proto.Unmarshal(body, &resp); err == nil && len(resp.Items) == 1 {
						resp.Items[0].PrevTxid = mustHex(sel.parent)
						resp.Items[0].PrevIndex = sel.height
						writeProto(w, &resp)
						return
					}
				}
				_, _ = w.Write(body)
			}))
			defer server.Close()
			base, _ := url.Parse(server.URL)
			s := source{base: base, http: sourceClient(), id: id, hashOrder: order}

			for _, item := range seed.GetItems() {
				hash, _ := pbHash(item.GetBlockId())
				parent, _ := pbHash(item.GetPrevId())
				b := block{int64(item.GetHeight()), int64(item.GetTime()), int64(item.GetTxCount()), hash, parent}
				fact, err := s.blockEconomic(t.Context(), obs, b)
				if err != nil {
					t.Fatalf("height %d: %v", b.height, err)
				}
				if b.height == 0 {
					if b.hash != id.Binding.Genesis || b.txs != 2 {
						t.Fatalf("fixture genesis is %s with %d transactions", b.hash, b.txs)
					}
					assertDecimal(t, fact.work, "")
					assertDecimal(t, fact.payout, "")
				} else {
					if b.hash != blockOne {
						t.Fatalf("fixture block one is %s", b.hash)
					}
					assertDecimal(t, fact.payout, "12413580322265")
					assertDecimal(t, fact.work, "131072")
				}
				// Every output was qualified; the legacy output is not a native burn.
				assertDecimal(t, fact.explicitBurn, "0")
			}
		})
	}
}

func TestLegacyOutputIsNeitherPayoutNorBurn(t *testing.T) {
	b := block{7, 1, 1, digest(1), digest(2)}
	tx := validatedTx{id: digest(3), hash: digest(4), index: 0, outputs: 1}
	legacy := func() *chronikpb.LotusOutputRecord {
		return &chronikpb.LotusOutputRecord{
			Txid: mustHex(tx.id), Value: 5000000000, IsLegacy: true, LegacyScript: []byte{0x51},
			Creation: &chronikpb.LotusTxLocation{BlockId: mustHex(b.hash), Height: 7, Txid: mustHex(tx.id), Txhash: mustHex(tx.hash)},
		}
	}
	zeroed := legacy()
	zeroed.TokenId, zeroed.StateRoot = mustHex(zeroHash), mustHex(zeroHash)
	for _, o := range []*chronikpb.LotusOutputRecord{legacy(), zeroed} {
		flags, amount, isLegacy, err := readNativeOutput(b, tx, 0, o)
		if err != nil || !isLegacy || flags != 0 || amount != 5000000000 {
			t.Fatalf("legacy output: flags=%d amount=%d legacy=%v err=%v", flags, amount, isLegacy, err)
		}
	}
	for name, mutate := range map[string]func(*chronikpb.LotusOutputRecord){
		"branches":     func(o *chronikpb.LotusOutputRecord) { o.Branches = [][]byte{mustHex(digest(5))} },
		"paths":        func(o *chronikpb.LotusOutputRecord) { o.Paths = []*chronikpb.LotusBranchPath{{Indices: []uint32{0}}} },
		"burn flag":    func(o *chronikpb.LotusOutputRecord) { o.Flags, o.IsBurn = 2, true },
		"token flag":   func(o *chronikpb.LotusOutputRecord) { o.Flags, o.HasToken, o.TokenId = 1, true, mustHex(digest(6)) },
		"token id":     func(o *chronikpb.LotusOutputRecord) { o.TokenId = mustHex(digest(6)) },
		"short state":  func(o *chronikpb.LotusOutputRecord) { o.StateRoot = []byte{0} },
		"empty script": func(o *chronikpb.LotusOutputRecord) { o.LegacyScript = nil },
		"long script":  func(o *chronikpb.LotusOutputRecord) { o.LegacyScript = make([]byte, maxLegacyScript+1) },
		"other tx":     func(o *chronikpb.LotusOutputRecord) { o.Txid = mustHex(digest(7)) },
	} {
		o := legacy()
		mutate(o)
		if _, _, _, err := readNativeOutput(b, tx, 0, o); err == nil {
			t.Fatalf("legacy output with %s was accepted", name)
		}
	}
	// A native output needs its token ID and state root and carries no script.
	native := zeroed
	native.IsLegacy, native.Branches, native.Paths = false, [][]byte{mustHex(digest(5))}, []*chronikpb.LotusBranchPath{{Indices: []uint32{0}}}
	if _, _, _, err := readNativeOutput(b, tx, 0, native); err == nil {
		t.Fatal("native output with a legacy script was accepted")
	}
	native.LegacyScript = nil
	if _, _, isLegacy, err := readNativeOutput(b, tx, 0, native); err != nil || isLegacy {
		t.Fatalf("plain native output: legacy=%v err=%v", isLegacy, err)
	}
	native.TokenId = nil
	if _, _, _, err := readNativeOutput(b, tx, 0, native); err == nil {
		t.Fatal("native output without a token ID was accepted")
	}
}

func assertDecimal(t *testing.T, got *string, want string) {
	t.Helper()
	if want == "" {
		if got != nil {
			t.Fatalf("expected unknown, got %s", *got)
		}
		return
	}
	if got == nil || *got != want {
		t.Fatalf("decimal got %v want %s", got, want)
	}
}

func TestEconomicQueryLimits(t *testing.T) {
	good := "from=2026-11-28T00:00:00Z&to=2027-02-28T00:00:00Z&interval=1d"
	for _, raw := range []string{good, good + "&revision=1", good + "&source_revision=1", good + "&as_known_at=2026-11-28T00:00:00Z", "from=2026-11-28T07:00:00Z&to=2027-02-28T00:00:00Z&interval=block"} {
		q, _ := url.ParseQuery(raw)
		if _, err := parseEconomicQuery(q); err != nil {
			t.Fatalf("valid query failed: %v", err)
		}
	}
	for _, raw := range []string{good + "&revision=0", good + "&source_revision=0", good + "&revision=1&revision=2", good + "&junk=1", strings.Replace(good, "interval=1d", "interval=1h", 1), strings.Replace(good, "00:00:00Z", "00:00:01Z", 1), strings.Replace(good, "2027-02-28", "2028-02-28", 1), good + "&as_known_at=9999-01-01T00:00:00Z"} {
		q, _ := url.ParseQuery(raw)
		if _, err := parseEconomicQuery(q); err == nil {
			t.Fatalf("invalid query accepted: %s", raw)
		}
	}
}

func TestPostgresEconomicMigrationAndReorg(t *testing.T) {
	pg := newTestPostgres(t)
	dbPool := pg.open(t, fixtureAdmin)
	s, fixture := economicTestSource(t)
	db := store{db: dbPool, id: s.id, hashOrder: s.nodeHashOrder()}
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	// Start with actual pre-economic schema and a daily-only publication.
	oldSchema, _, _ := strings.Cut(schema, "-- Version 1 economic facts")
	if _, err := dbPool.Exec(ctx, oldSchema); err != nil {
		t.Fatal(err)
	}
	if _, err := dbPool.Exec(ctx, `INSERT INTO lotus_stats.state(profile,genesis,signing_chain,index_profile,block_one,revision,attempt,tip_height,tip_hash,source_height,source_hash,observed_at,validated_at,freshness) VALUES($1,$2,$3,$4,$5,1,1,3,$6,3,$6,now(),now(),'current')`, s.id.Profile, s.id.Binding.Genesis, s.id.Binding.ChainID, s.id.Binding.IndexProfile, s.id.BlockOne, digest(4)); err != nil {
		t.Fatal(err)
	}
	for _, b := range testChain() {
		if _, err := dbPool.Exec(ctx, `INSERT INTO lotus_stats.blocks(slot,height,hash,parent,timestamp_seconds,transactions) VALUES(0,$1,$2,$3,$4,$5)`, b.height, b.hash, b.parent, b.timestamp, b.txs); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := dbPool.Exec(ctx, `INSERT INTO lotus_stats.daily(slot,utc_day,blocks,transactions) SELECT slot,utc_day,count(*),sum(transactions) FROM lotus_stats.blocks GROUP BY slot,utc_day`); err != nil {
		t.Fatal(err)
	}
	if err := db.init(ctx); err != nil {
		t.Fatal(err)
	}
	if err := db.init(ctx); err != nil {
		t.Fatal("migration must be idempotent", err)
	}
	q, _ := parseEconomicQuery(url.Values{"from": {"2026-11-28T00:00:00Z"}, "to": {"2026-12-02T00:00:00Z"}, "interval": {"1d"}})
	if _, err := db.economicHistory(ctx, q); !errors.Is(err, errNoRevision) {
		t.Fatalf("old daily revision must not qualify economics: %v", err)
	}
	poll := func() {
		t.Helper()
		if err := reconcile(ctx, db, s); err != nil {
			t.Fatal(err)
		}
	}
	poll() // Schedule migration, retaining the published old daily revision.
	poll() // Clear staging slot.
	poll() // Replay from genesis and switch revision atomically.
	first, err := db.economicHistory(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	if first.Revision != "2" || !first.Fresh || first.AsOf.Hash != convertNodeHash(digest(4), db.nodeHashOrder()) || len(first.Items) != 2 || first.Totals.BlockCount != "4" || first.Items[0].PricedBlockCount != "2" {
		t.Fatalf("bad migrated series: %+v", first)
	}
	assertDecimal(t, first.Items[0].ExpectedWork, "8590065666")
	assertDecimal(t, first.Items[0].GrossCoinbasePayoutAtoms, "10003")
	assertDecimal(t, first.Items[0].ExplicitBurnAtoms, "14")
	assertDecimal(t, first.Totals.ExplicitBurnAtoms, "21")
	assertDecimal(t, first.Totals.GrossCoinbasePayoutAtoms, "15006")
	if first.SourceRevision != "1" || first.Sources.Electricity.Revision != "1" || first.Sources.Efficiency.Revision != "1" || len(first.Sources.Electricity.Observations) == 0 || len(first.Sources.Efficiency.Observations) == 0 {
		t.Fatalf("missing transactionally selected source baseline: %+v", first.Sources)
	}
	asKnown := q
	asKnown.asKnownAt = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	known, err := db.economicHistory(ctx, asKnown)
	if err != nil || known.Sources.Electricity.Mode != "as_known" || len(known.Sources.Electricity.Observations) != 0 || len(known.Sources.Efficiency.Observations) != 0 {
		t.Fatalf("as-known source history leaked future observations: %+v %v", known.Sources, err)
	}
	mismatched := q
	mismatched.sourceRevision = "2"
	if _, err := db.economicHistory(ctx, mismatched); !errors.Is(err, errEconomicRevision) {
		t.Fatalf("dataset revision not guarded: %v", err)
	}
	blockQuery := q
	blockQuery.interval = intervalBlock
	perBlock, err := db.economicHistory(ctx, blockQuery)
	if err != nil || len(perBlock.Items) != 0 || len(perBlock.Points) != 4 {
		t.Fatalf("bad block points: %+v %v", perBlock, err)
	}
	for i, b := range testChain() {
		if p := perBlock.Points[i]; p.Time != fmt.Sprint(b.timestamp) || p.ThroughHeight != fmt.Sprint(b.height) || (p.Hashrate == nil) != (i < 3) {
			t.Fatalf("block point %d: %+v", i, p)
		}
	}
	if first.Items[0].Hashrate != nil || first.Items[1].Hashrate == nil || first.Items[1].Hashrate != perBlock.Points[3].Hashrate {
		t.Fatalf("bucket hashrate differs from its last block: %+v", first.Items)
	}
	// The blocks before a range still count towards its first point.
	blockQuery.from = time.Unix(testChain()[3].timestamp, 0).UTC().Truncate(time.Hour)
	if later, err := db.economicHistory(ctx, blockQuery); err != nil || len(later.Points) == 0 || !reflect.DeepEqual(later.Points[len(later.Points)-1], perBlock.Points[3]) {
		t.Fatalf("block points in a shorter range: %+v %v", later.Points, err)
	}
	if first.Totals.NonCoinbaseTxCount != "11" || first.Items[0].NonCoinbaseTxCount != "4" {
		t.Fatalf("bad tx counts: %+v", first)
	}
	// An empty time range still carries genesis-reconciled totals.
	empty := q
	empty.from = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	series, err := db.economicHistory(ctx, empty)
	if err != nil || len(series.Items) != 0 || series.Totals.BlockCount != "4" {
		t.Fatalf("empty range lost totals: %+v %v", series, err)
	}
	// The retired slot can be reclaimed and a duplicate poll must not revise.
	poll()
	again, err := db.economicHistory(ctx, q)
	if err != nil || again.Revision != first.Revision {
		t.Fatalf("duplicate poll: %+v %v", again, err)
	}
	// Fork moves height 2 across a day boundary, and height 3 becomes too
	// expensive to qualify for explicit burns. Reject stale cursor revisions.
	fork := testFork()
	fork[3].txs = maxBurnTransactions + 1
	fixture.set(fork, "", true)
	// Force publication transaction rollback; readers retain complete old data.
	if _, err := dbPool.Exec(ctx, `CREATE FUNCTION lotus_stats.fail_economic() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.revision<>OLD.revision THEN RAISE EXCEPTION 'rollback economic fixture'; END IF; RETURN NEW; END; $$; CREATE CONSTRAINT TRIGGER fail_economic AFTER UPDATE ON lotus_stats.state DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION lotus_stats.fail_economic()`); err != nil {
		t.Fatal(err)
	}
	if err := reconcile(ctx, db, s); err == nil || !strings.Contains(err.Error(), "rollback economic fixture") {
		t.Fatalf("expected rollback, got %v", err)
	}
	old, err := db.economicHistory(ctx, q)
	if err != nil || old.Revision != "2" || old.Fresh {
		t.Fatalf("old revision not preserved: %+v %v", old, err)
	}
	assertDecimal(t, old.Totals.ExplicitBurnAtoms, "21")
	if _, err := dbPool.Exec(ctx, "DROP TRIGGER fail_economic ON lotus_stats.state"); err != nil {
		t.Fatal(err)
	}
	dbPool.Close()
	dbPool = pg.open(t, fixtureAdmin)
	db = store{db: dbPool, id: s.id, hashOrder: s.nodeHashOrder()}
	poll()
	newSeries, err := db.economicHistory(ctx, q)
	if err != nil || newSeries.Revision != "3" || len(newSeries.Items) != 3 || !newSeries.Fresh || newSeries.AsOf.Hash != convertNodeHash(digest(6), db.nodeHashOrder()) {
		t.Fatalf("bad fork revision: %+v %v", newSeries, err)
	}
	assertDecimal(t, newSeries.Items[0].GrossCoinbasePayoutAtoms, "5001")
	assertDecimal(t, newSeries.Items[1].ExplicitBurnAtoms, "7")
	assertDecimal(t, newSeries.Items[2].ExplicitBurnAtoms, "")
	assertDecimal(t, newSeries.Totals.ExplicitBurnAtoms, "")
	assertDecimal(t, newSeries.Totals.GrossCoinbasePayoutAtoms, "15006")
	if newSeries.Totals.BurnKnownBlocks != "3" {
		t.Fatalf("unknown burns hidden: %+v", newSeries.Totals)
	}
	q.revision = "2"
	if _, err := db.economicHistory(ctx, q); !errors.Is(err, errEconomicRevision) {
		t.Fatalf("expected stale revision: %v", err)
	}
	request := httptest.NewRequest("GET", "/api/v1/stats/economic?from=2026-11-28T00:00:00Z&to=2026-12-02T00:00:00Z&interval=1d&revision=3", nil)
	recorder := httptest.NewRecorder()
	db.handler().ServeHTTP(recorder, request)
	if recorder.Code != 200 {
		t.Fatalf("history HTTP: %d %s", recorder.Code, recorder.Body)
	}
	var wire any
	if err := json.Unmarshal(recorder.Body.Bytes(), &wire); err != nil {
		t.Fatal(err)
	}
	assertNoJSONNumbers(t, wire)
	q.revision = ""
	fixture.set(fork, "", false)
	if err := reconcile(ctx, db, s); err == nil {
		t.Fatal("lost economic capabilities should stale last revision")
	}
	stale, err := db.economicHistory(ctx, q)
	if err != nil || stale.Fresh || stale.Revision != "3" {
		t.Fatalf("lost capability not marked stale: %+v %v", stale, err)
	}
	assertBucketsMatchBlocks(ctx, t, dbPool)
	var mismatch int
	if err := dbPool.QueryRow(ctx, `SELECT count(*) FROM lotus_stats.economic_hourly h JOIN (SELECT slot,utc_hour,count(*) blocks,sum(transactions-1) txs FROM lotus_stats.blocks GROUP BY slot,utc_hour) b USING(slot,utc_hour) WHERE h.blocks<>b.blocks OR h.non_coinbase_txs<>b.txs`).Scan(&mismatch); err != nil || mismatch != 0 {
		t.Fatalf("hour aggregates mismatch: %d %v", mismatch, err)
	}
}

func TestPostgresEconomicFullBucket(t *testing.T) {
	pg := newTestPostgres(t)
	pool := pg.open(t, fixtureAdmin)
	s, _ := economicTestSource(t)
	db := store{db: pool, id: s.id, hashOrder: s.nodeHashOrder()}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	if err := db.init(ctx); err != nil {
		t.Fatal(err)
	}
	// Above the old 720-block history cap, all canonical records still
	// contribute to one hourly aggregate. Height order intentionally differs
	// from timestamp order and cannot be treated as a wall-clock timeline.
	const total = 730
	chain := make([]block, total)
	for i := range chain {
		parent := zeroHash
		if i > 0 {
			parent = chain[i-1].hash
		}
		timestamp := int64(firstDay + 3600)
		if i == 0 {
			timestamp = firstDay + 3610
		}
		if i == total-1 {
			timestamp = firstDay + 3601
		}
		chain[i] = block{int64(i), timestamp, 1, digest(i + 1), parent}
	}
	obs := observation{snapshot: snapshot{s.id.Binding, chain[total-1].hash, strconv.Itoa(total - 1), "fixture-epoch", "1"}, token: "fixture-token", height: total - 1, economic: true}
	work, payout, zero, diff := "4295032833", "5000", "0", "1000000000000000000"
	bits := int64(fixtureBits)
	for i := 0; i < total; {
		end := min(i+economicBlockBudget, total)
		facts := make(map[int64]economicFact)
		suffix := make([]block, 0, end-i)
		for j := end - 1; j >= i; j-- {
			b := chain[j]
			f := economicFact{work: &work, payout: &payout, explicitBurn: &zero, difficultyScaled: &diff, bits: &bits}
			if j == 0 {
				f.work, f.payout = nil, nil
			}
			facts[b.height] = f
			suffix = append(suffix, b)
		}
		old, _, err := db.retained(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.publish(ctx, old, plan{ancestor: int64(i - 1), suffix: suffix, source: obs, observed: time.Now(), validated: time.Now(), economic: facts}); err != nil {
			t.Fatal(err)
		}
		i = end
	}
	for _, interval := range []string{"1h", "1d"} {
		q, err := parseEconomicQuery(url.Values{"from": {"2026-11-28T00:00:00Z"}, "to": {"2026-11-29T00:00:00Z"}, "interval": {interval}})
		if err != nil {
			t.Fatal(err)
		}
		series, err := db.economicHistory(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		if len(series.Items) != 1 || series.Items[0].BlockCount != "730" || series.Items[0].PricedBlockCount != "729" || series.Totals.BlockCount != "730" || !series.Fresh {
			t.Fatalf("history cap leaked: %+v", series)
		}
		bucket := series.Items[0]
		assertDecimal(t, bucket.ExpectedWork, "3131078935257")
		if bucket.FirstTime != strconv.Itoa(firstDay+3610) || bucket.LastTime != strconv.Itoa(firstDay+3601) || bucket.FirstHeight != "0" || bucket.LastHeight != "729" {
			t.Fatalf("height/time endpoints lost: %+v", bucket)
		}
	}
}

func TestNativeBusyRetryBound(t *testing.T) {
	var requests atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) <= 3 {
			http.Error(w, "busy", 503)
			return
		}
		writeProto(w, &chronikpb.LotusStatusResponse{Ready: true, Reason: "ready"})
	}))
	defer server.Close()
	base, _ := url.Parse(server.URL)
	s := source{base: base, http: sourceClient()}
	var result chronikpb.LotusStatusResponse
	if err := s.get(t.Context(), "/status", nil, &result); err != nil || requests.Load() != 4 || !result.GetReady() {
		t.Fatalf("retry failed requests=%d ready=%v err=%v", requests.Load(), result.GetReady(), err)
	}
	// Cancellation must not keep waiting for additional retry delays.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := s.get(ctx, "/status", nil, &result); err == nil {
		t.Fatal("canceled read succeeded")
	}
}

// The Explorer's strict native-compatible response parser accepts decimal
// strings, booleans and null, never JSON numbers (including source failures).
func assertNoJSONNumbers(t *testing.T, v any) {
	t.Helper()
	switch x := v.(type) {
	case map[string]any:
		for _, child := range x {
			assertNoJSONNumbers(t, child)
		}
	case []any:
		for _, child := range x {
			assertNoJSONNumbers(t, child)
		}
	case nil, string, bool:
		return
	default:
		t.Fatalf("non-string numeric value in economic history: %T (%v)", v, v)
	}
}
