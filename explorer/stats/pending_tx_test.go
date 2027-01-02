package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/proto"
)

// Replies of a mainnet node, captured 2026-12-29: /tx of each transaction and
// the confirmed index's inputs and outputs. The first was also read while it
// was still waiting.
func mainnetTxs(t *testing.T) (list []struct{ TxID, Tx, Waiting, Inputs, Outputs string }) {
	t.Helper()
	raw, err := os.ReadFile("testdata/mainnet-txs.json")
	if err != nil || json.Unmarshal(raw, &list) != nil {
		t.Fatal("unreadable mainnet transactions", err)
	}
	return list
}

func decodeTx(t *testing.T, wire string) *chronikpb.Tx {
	t.Helper()
	tx := &chronikpb.Tx{}
	if raw, err := hex.DecodeString(wire); err != nil || proto.Unmarshal(raw, tx) != nil {
		t.Fatal("malformed transaction fixture")
	}
	return tx
}

// A waiting transaction must read as the confirmed index will show it.
func TestPendingRecordsMatchTheConfirmedIndex(t *testing.T) {
	const order = "reverse-native"
	plain := func(value any) (out map[string]any) {
		raw, _ := json.Marshal(value)
		_ = json.Unmarshal(raw, &out)
		return out
	}
	for _, sample := range mainnetTxs(t) {
		for _, wire := range []string{sample.Tx, sample.Waiting} {
			if wire == "" {
				continue
			}
			tx := decodeTx(t, wire)
			tx.TxStatus = chronikpb.TxStatus_TX_STATUS_UNCONFIRMED
			index := func(kind, wire string) []any {
				raw, _ := hex.DecodeString(wire)
				reply, err := decodeRouteResponse("/transactions/by-id/"+sample.TxID+"/"+kind, raw, order)
				if err != nil {
					t.Fatal(err)
				}
				return reply.body["data"].(jsonObject)["items"].([]any)
			}
			inputs, outputs := index("inputs", sample.Inputs), index("outputs", sample.Outputs)
			if len(inputs) != len(tx.GetInputs()) || len(outputs) != len(tx.GetOutputs()) {
				t.Fatal("fixture counts differ")
			}
			for i := range inputs {
				got, err := pendingInputJSON(tx, i, order)
				if err != nil {
					t.Fatal(err)
				}
				have, want := plain(got), plain(inputs[i])
				coin := want["resolved_coin"].(map[string]any)["output"].(map[string]any)
				coin["creation"] = nil
				delete(coin, "tx_status")
				if !reflect.DeepEqual(have, want) {
					t.Fatalf("%s input %d:\n%v\n%v", sample.TxID, i, have, want)
				}
			}
			for i := range outputs {
				got, err := pendingOutputJSON(tx, i, order)
				if err != nil {
					t.Fatal(err)
				}
				have, want := plain(got), plain(outputs[i])
				if have["tx_status"] != "unconfirmed" || have["creation"] != nil || have["spend"] != nil {
					t.Fatalf("a waiting output looks confirmed: %v", have)
				}
				for _, key := range []string{"creation", "spend", "tx_status", "expiry_height", "unconfirmed_spend"} {
					delete(have, key)
					delete(want, key)
				}
				if !reflect.DeepEqual(have, want) {
					t.Fatalf("%s output %d:\n%v\n%v", sample.TxID, i, have, want)
				}
			}
		}
	}
	first := mainnetTxs(t)[0]
	if got := txTotalsJSON(decodeTx(t, first.Waiting)); got["output_atoms"] != "9999949946" || got["fee_atoms"] != "50054" {
		t.Fatalf("wrong totals %v", got)
	}
}

func TestPendingRecordKinds(t *testing.T) {
	const order = "native"
	token, state, branchA, branchB := strings.Repeat("21", 32), strings.Repeat("32", 32), strings.Repeat("43", 32), strings.Repeat("54", 32)
	// A token held by a contract with two branches: spendable by A, or by A and B.
	frame := mustHex("05" + "0900000000000000" + token + state + "02" + branchA + branchB + "02" + "0100" + "020001")
	simple := mustHex("00" + "0700000000000000" + "01" + branchA + "01" + "0100")
	previous := &chronikpb.OutPoint{Txid: mustHex(zeroHash)}
	tx := &chronikpb.Tx{Txid: mustHex(zeroHash), Version: 7, TxStatus: chronikpb.TxStatus_TX_STATUS_FROZEN,
		Inputs: []*chronikpb.TxInput{
			{PrevOut: previous, OutputScript: frame},
			{PrevOut: previous, OutputScript: simple, Sats: 7, ExpiredSpend: true},
			{PrevOut: &chronikpb.OutPoint{Txid: mustHex(token)}, IsMint: true},
			{PrevOut: previous, OutputScript: []byte{0x51}, Sats: 30, IsLegacy: true},
		},
		Outputs: []*chronikpb.TxOutput{{OutputScript: frame, SpentBy: &chronikpb.SpentBy{Txid: mustHex(state), InputIdx: 4}}, {OutputScript: simple, Sats: 7}},
	}
	for i, want := range []struct {
		kind, flags    string
		path, witness  any
		hasCoin        bool
		value, paths   string
		coinIsContract bool
	}{
		{"spend", "1", nil, nil, true, "9", "2", true},
		{"expired_spend", "6", nil, "0", true, "7", "1", false},
		{"mint", "3", nil, "1", false, "", "", false},
		{"spend", "1", "0", "1", true, "30", "0", false},
	} {
		value, err := pendingInputJSON(tx, i, order)
		if err != nil {
			t.Fatal(err)
		}
		got := value.(jsonObject)
		if got["kind"] != want.kind || got["flags"] != want.flags || got["path_index"] != want.path || got["witness_count"] != want.witness {
			t.Fatalf("input %d: %v", i, got)
		}
		coin, hasCoin := got["resolved_coin"].(jsonObject)["output"].(jsonObject)
		if hasCoin != want.hasCoin {
			t.Fatalf("input %d coin: %v", i, got)
		}
		if hasCoin && (coin["value"] != want.value || strconv.Itoa(len(coin["paths"].([]any))) != want.paths || coin["has_state"] != want.coinIsContract) {
			t.Fatalf("input %d coin: %v", i, coin)
		}
	}
	value, err := pendingOutputJSON(tx, 0, order)
	if err != nil {
		t.Fatal(err)
	}
	got := value.(jsonObject)
	if got["token_id"] != token || got["state_root"] != state || got["tx_status"] != "frozen" ||
		!reflect.DeepEqual(got["paths"], []any{[]any{"0"}, []any{"0", "1"}}) ||
		!reflect.DeepEqual(got["unconfirmed_spend"], jsonObject{"txid": state, "input_index": "4"}) {
		t.Fatalf("contract output: %v", got)
	}
	if totals := txTotalsJSON(tx); totals["output_atoms"] != "7" || totals["fee_atoms"] != "30" {
		t.Fatalf("totals: %v", totals)
	}
	// A mainnet message, as the node gives it: OP_RETURN before the burn output.
	burn := mustHex("6a02a086010000000000" + "01" + strings.Repeat("00", 32) + "00")
	if o, err := lotusOutputRecord(burn, 100_000, false); err != nil || !o.GetIsBurn() || o.GetValue() != 100_000 || len(o.GetPaths()) != 0 {
		t.Fatalf("message output: %v %v", o, err)
	}
	if _, err := lotusOutputRecord(append([]byte{0x6a}, simple[:1]...), 0, false); err == nil {
		t.Fatal("accepted a marked coin that is not a burn")
	}
	for end := range frame {
		if _, err := lotusOutputRecord(frame[:end], 0, false); err == nil {
			t.Fatalf("accepted %d of %d output bytes", end, len(frame))
		}
	}
	for _, bad := range [][]byte{append(frame[:len(frame):len(frame)], 0), mustHex("08" + hex.EncodeToString(simple[1:])), mustHex("00" + "0700000000000000" + "01" + branchA + "01" + "0101")} {
		if _, err := lotusOutputRecord(bad, 0, false); err == nil {
			t.Fatalf("accepted %x", bad)
		}
	}
}

func TestPendingPagesCoverEveryItemOnce(t *testing.T) {
	for _, size := range []int{1, 50_000} { // Full by count, then by bytes.
		seen, cursor := 0, ""
		for {
			page, err := pendingPage(cursor, 250, func(i int) (any, error) {
				if i != seen {
					t.Fatalf("item %d after %d", i, seen)
				}
				seen++
				return strings.Repeat("a", size), nil
			})
			if err != nil {
				t.Fatal(err)
			}
			raw, _ := json.Marshal(page)
			if len(raw) > pendingPageBytes+1000 {
				t.Fatalf("page of %d bytes", len(raw))
			}
			if page["exhausted"].(bool) {
				break
			}
			cursor = page["next_cursor"].(string)
			seen, _ = strconv.Atoi(cursor) // An item that did not fit is rendered again.
		}
		if seen != 250 {
			t.Fatalf("saw %d items", seen)
		}
	}
	for _, cursor := range []string{"-1", "250", "01", "x", "99999999999999999999"} {
		if _, err := pendingPage(cursor, 250, nil); !errors.Is(err, errPendingRange) {
			t.Fatalf("cursor %q: %v", cursor, err)
		}
	}
}

func TestPendingReadingIsSharedAndBounded(t *testing.T) {
	var reads atomic.Int32
	now := time.Now()
	reader := &pendingTxReader{now: func() time.Time { return now }, entries: map[string]*pendingTx{},
		read: func(context.Context, string) (*chronikpb.Tx, []byte, error) {
			reads.Add(1)
			time.Sleep(20 * time.Millisecond)
			return &chronikpb.Tx{}, nil, nil
		}}
	var visitors sync.WaitGroup
	for range 50 {
		visitors.Go(func() {
			if _, err := reader.get(context.Background(), "a"); err != nil {
				t.Error(err)
			}
		})
	}
	visitors.Wait()
	if reads.Load() != 1 {
		t.Fatalf("50 visitors made %d reads", reads.Load())
	}
	now = now.Add(pendingTxCacheFor)
	if _, err := reader.get(context.Background(), "a"); err != nil || reads.Load() != 2 {
		t.Fatalf("an old reading was reused: %d reads, %v", reads.Load(), err)
	}
	for i := range 3 * pendingTxCacheMax {
		_, _ = reader.get(context.Background(), strconv.Itoa(i))
	}
	if len(reader.entries) > pendingTxCacheMax+1 {
		t.Fatalf("%d readings kept", len(reader.entries))
	}
	// Leaving does not cancel the reading others wait for.
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := reader.get(gone, "left"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if entry, err := reader.get(context.Background(), "left"); err != nil || entry.tx == nil {
		t.Fatalf("the shared reading failed: %v", err)
	}
}

func TestWaitingTransactionRoutes(t *testing.T) {
	const order = "reverse-native"
	id, header, coinbase := testBindingAndHeader(t)
	inner := makeSyntheticChronik(t, id, header, coinbase, order)
	defer inner.Close()
	sample := mainnetTxs(t)[0]
	waiting := decodeTx(t, sample.Waiting)
	spender := strings.Repeat("0a", 31) + "0b"
	waiting.Outputs[1].SpentBy = &chronikpb.SpentBy{Txid: mustHex(convertNodeHash(spender, order)), InputIdx: 2}
	parent := strings.Repeat("0c", 31) + "0d"
	parentTx := &chronikpb.Tx{Txid: mustHex(convertNodeHash(parent, order)), Block: &chronikpb.BlockMetadata{}, TxStatus: chronikpb.TxStatus_TX_STATUS_CONFIRMED,
		Inputs: []*chronikpb.TxInput{{Sats: 12}},
		Outputs: []*chronikpb.TxOutput{{Sats: 10, SpentBy: &chronikpb.SpentBy{Txid: waiting.GetTxid(), InputIdx: 0}},
			{Sats: 1, SpentBy: &chronikpb.SpentBy{Txid: mustHex(zeroHash)}}}}
	raw := make([]byte, waiting.GetSize())
	for i := range raw {
		raw[i] = byte(i)
	}
	var reads atomic.Int32
	var serveRaw atomic.Bool
	serveRaw.Store(true)
	snap, cov := toPBSnapshot(snapshot{id.Binding, id.BlockOne, "1", "epoch-1", "7"}), toPBCoverage(coverage{"0", "1", true, "canonical_confirmed"})
	record := func(index uint32) proto.Message {
		return &chronikpb.LotusOutputResponse{Snapshot: snap, Coverage: cov, SnapshotToken: "opaque",
			Output: &chronikpb.LotusOutputRecord{Txid: parentTx.GetTxid(), OutIdx: index, Creation: &chronikpb.LotusTxLocation{}}}
	}
	chronik := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/tx/" + sample.TxID:
			reads.Add(1)
			writeProto(w, waiting)
		case "/raw-tx/" + sample.TxID:
			if !serveRaw.Load() {
				http.Error(w, "not passed by the relay", http.StatusNotFound)
				return
			}
			writeProto(w, &chronikpb.RawTx{RawTx: raw})
		case "/tx/" + parent:
			writeProto(w, parentTx)
		case "/explorer/transactions/by-id/" + parent:
			writeProto(w, &chronikpb.LotusTxResponse{Snapshot: snap, Coverage: cov, SnapshotToken: "opaque",
				Tx: &chronikpb.LotusTxDetail{Summary: &chronikpb.LotusTxSummary{Txid: parentTx.GetTxid(), Txhash: mustHex(zeroHash)}}})
		case "/outputs/" + parent + "/0":
			writeProto(w, record(0))
		case "/outputs/" + parent + "/1":
			writeProto(w, record(1))
		default:
			inner.Config.Handler.ServeHTTP(w, r)
		}
	}))
	defer chronik.Close()
	origin, _ := url.Parse(chronik.URL)
	open := func() func(string, int) map[string]any {
		handler := newExplorerHandler(webConfig{
			deployed: true, canonicalHost: true, pinned: true, chronikOrigin: origin,
			binding: id.Binding, statsIdentity: id, checkpointWire: id.BlockOne, nodeHashOrder: order,
		}, fstest.MapFS{"index.html": {Data: []byte("ok")}}, nil)
		return func(route string, status int) (body map[string]any) {
			t.Helper()
			req := httptest.NewRequest(http.MethodGet, "/api/v1/explorer"+route, nil)
			req.Host = "explorer.lotus.net"
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != status {
				t.Fatalf("%s: %d %s", route, rec.Code, rec.Body)
			}
			_ = json.Unmarshal(rec.Body.Bytes(), &body)
			return body
		}
	}
	get := open()
	base := "/transactions/by-id/" + sample.TxID + "/pending"
	main := get(base, http.StatusOK)
	want := map[string]any{"input_count": "1", "output_count": "3", "wire_size": "332", "lock": "0", "wire_available": true,
		"time_first_seen": "1798535298", "totals": map[string]any{"output_atoms": "9999949946", "fee_atoms": "50054"}, "tokens": []any{}}
	if main["txid"] != sample.TxID || main["tx_status"] != "unconfirmed" || !reflect.DeepEqual(main["data"], want) {
		t.Fatalf("waiting transaction: %v", main)
	}
	items := func(route string) []any { return get(route, http.StatusOK)["data"].(map[string]any)["items"].([]any) }
	if got := items(base + "/inputs"); len(got) != 1 {
		t.Fatalf("inputs: %v", got)
	}
	if got := items(base + "/outputs?cursor=1"); len(got) != 2 || got[0].(map[string]any)["out_idx"] != "1" ||
		!reflect.DeepEqual(got[0].(map[string]any)["unconfirmed_spend"], map[string]any{"txid": spender, "input_index": "2"}) {
		t.Fatalf("outputs: %v", got)
	}
	wire := get(base+"/wire?offset=2&length=3", http.StatusOK)["data"].(map[string]any)
	if wire["bytes_hex"] != "020304" || wire["next_offset"] != "5" || wire["total_bytes"] != "332" {
		t.Fatalf("wire: %v", wire)
	}
	if last := get(base+"/wire?offset=330", http.StatusOK)["data"].(map[string]any); last["next_offset"] != nil {
		t.Fatalf("last wire chunk: %v", last)
	}
	// The page's own tests and browser run read these replies.
	const fixture = "../tests/fixtures/waiting-tx.json"
	replies := map[string]any{"": main, "/inputs": get(base+"/inputs", http.StatusOK), "/outputs": get(base+"/outputs", http.StatusOK), "/wire": get(base+"/wire", http.StatusOK)}
	encoded, _ := json.MarshalIndent(replies, "", " ")
	if os.Getenv("UPDATE_FIXTURES") != "" {
		if err := os.WriteFile(fixture, append(encoded, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	var stored map[string]any
	if raw, err := os.ReadFile(fixture); err != nil || json.Unmarshal(raw, &stored) != nil || !reflect.DeepEqual(stored, replies) {
		t.Fatalf("%s is out of date; run this test with UPDATE_FIXTURES=1", fixture)
	}
	for _, bad := range []string{"?x=1", "/outputs?cursor=3", "/wire?offset=333", "/wire?length=0", "/wire?length=32769"} {
		get(base+bad, http.StatusBadRequest)
	}
	get(base+"/witnesses", http.StatusNotFound)
	if reads.Load() != 1 {
		t.Fatalf("one visit read the transaction %d times", reads.Load())
	}

	// A confirmed transaction gets the same totals, and its outputs name the
	// waiting transaction that spends them, but not one that is unknown.
	confirmed := get("/transactions/by-id/"+parent, http.StatusOK)["data"].(map[string]any)
	if !reflect.DeepEqual(confirmed["totals"], map[string]any{"output_atoms": "11", "fee_atoms": "1"}) {
		t.Fatalf("confirmed totals: %v", confirmed)
	}
	spent := get("/outputs/"+parent+"/0", http.StatusOK)["data"].(map[string]any)
	if !reflect.DeepEqual(spent["unconfirmed_spend"], map[string]any{"txid": sample.TxID, "input_index": "0", "tx_status": "unconfirmed"}) {
		t.Fatalf("spent output: %v", spent)
	}
	if other := get("/outputs/"+parent+"/1", http.StatusOK)["data"].(map[string]any); other["unconfirmed_spend"] != nil {
		t.Fatalf("output with an unknown spender: %v", other)
	}

	// Without the raw route everything else still works.
	serveRaw.Store(false)
	get = open()
	if data := get(base, http.StatusOK)["data"].(map[string]any); data["wire_available"] != false {
		t.Fatalf("wire claimed: %v", data)
	}
	get(base+"/wire", http.StatusNotFound)
}

// Replies of a regtest node of release 20.1.3 (2026-12-31): 1,000 units of a
// token minted, then 600 of them paid and 400 kept, each beside native coins.
// `spent` and `sent` are what the node's block totals say about the block that
// holds the transaction and a coinbase.
func TestTokenUnitsStayOutOfNativeTotals(t *testing.T) {
	var sample struct {
		TokenID string `json:"token_id"`
		Txs     []struct{ Name, Tx, Spent, Sent string }
	}
	raw, err := os.ReadFile("testdata/token-txs.json")
	if err != nil || json.Unmarshal(raw, &sample) != nil || len(sample.Txs) != 2 {
		t.Fatal("unreadable token transactions", err)
	}
	for _, item := range sample.Txs {
		tx := decodeTx(t, item.Tx)
		totals := txTotalsJSON(tx)
		if totals["output_atoms"] != item.Sent || totals["fee_atoms"] != "100000" {
			t.Errorf("%s: totals %v, want %s sent", item.Name, totals, item.Sent)
		}
		live := summarizeTx(tx, defaultNodeHashOrder)
		if live.TotalOutputAtoms != item.Sent || live.FeeAtoms == nil || *live.FeeAtoms != "100000" || !live.HasToken {
			t.Errorf("%s: live %+v", item.Name, live)
		}
		// The ID is the one the token's outputs and page have.
		last := len(tx.GetOutputs()) - 1
		output, err := pendingOutputJSON(tx, last, defaultNodeHashOrder)
		if err != nil || output.(jsonObject)["token_id"] != sample.TokenID {
			t.Errorf("%s: output %v %v", item.Name, output, err)
		}
		if got := txTokensJSON(tx, defaultNodeHashOrder); !reflect.DeepEqual(got, []jsonObject{{"token_id": sample.TokenID, "units": "1000"}}) {
			t.Errorf("%s: tokens %v", item.Name, got)
		}
	}
}

func TestTokensAreListedApart(t *testing.T) {
	a, b := strings.Repeat("0a", 31)+"01", strings.Repeat("0b", 32)
	token := func(id string, atoms uint64) *chronikpb.Token { return &chronikpb.Token{TokenId: id, Atoms: atoms} }
	tx := &chronikpb.Tx{
		Inputs:  []*chronikpb.TxInput{{Token: token(b, 9)}, {Sats: 50}},
		Outputs: []*chronikpb.TxOutput{{Token: token(b, 4)}, {Token: token(a, math.MaxUint64)}, {Token: token(a, 1)}, {Sats: 40}},
	}
	// Five units of b were burned. The sum for a does not fit 64 bits.
	want := []jsonObject{{"token_id": a, "units": "18446744073709551616"}, {"token_id": b, "units": "9"}}
	if got := txTokensJSON(tx, "reverse-native"); !reflect.DeepEqual(got, want) {
		t.Fatalf("tokens %v", got)
	}
	want[0]["token_id"] = "01" + strings.Repeat("0a", 31)
	if got := txTokensJSON(tx, "native"); !reflect.DeepEqual(got, want) {
		t.Fatalf("tokens in the node's byte order %v", got)
	}
	if got := txTokensJSON(&chronikpb.Tx{Outputs: []*chronikpb.TxOutput{{Sats: 40}}}, "native"); got == nil || len(got) != 0 {
		t.Fatalf("no token moved, but %v", got)
	}
}

func TestTokensIgnoreZeroValueCopies(t *testing.T) {
	realID := strings.Repeat("0a", 31) + "01"
	decoyID := strings.Repeat("0b", 31) + "02"
	token := func(id string, atoms uint64) *chronikpb.Token { return &chronikpb.Token{TokenId: id, Atoms: atoms} }
	// A 0-value copy output (atoms=0) can be attached for any token ID without moving any units.
	tx := &chronikpb.Tx{
		Outputs: []*chronikpb.TxOutput{
			{Token: token(decoyID, 0)},
			{Token: token(realID, 50)},
			{Sats: 40},
		},
	}
	want := []jsonObject{{"token_id": realID, "units": "50"}}
	if got := txTokensJSON(tx, "reverse-native"); !reflect.DeepEqual(got, want) {
		t.Fatalf("0-value token copy appeared in tokens moved: got %v, want %v", got, want)
	}
	// A transaction with only a 0-value token output moved no tokens.
	onlyDecoy := &chronikpb.Tx{
		Inputs:  []*chronikpb.TxInput{{Token: token(decoyID, 0)}, {Sats: 100}},
		Outputs: []*chronikpb.TxOutput{{Token: token(decoyID, 0)}, {Sats: 40}},
	}
	if got := txTokensJSON(onlyDecoy, "reverse-native"); got == nil || len(got) != 0 {
		t.Fatalf("0-value copy alone listed as tokens moved: got %v", got)
	}
	// The live feed says the same: it shows the badge "Token" when a token moved.
	if summarizeTx(onlyDecoy, "reverse-native").HasToken {
		t.Fatal("the live feed calls a payment with a 0-value copy a token transaction")
	}
	burned := &chronikpb.Tx{Inputs: []*chronikpb.TxInput{{Token: token(realID, 5)}, {Sats: 100}}}
	if !summarizeTx(tx, "reverse-native").HasToken || !summarizeTx(burned, "reverse-native").HasToken {
		t.Fatal("the live feed misses tokens that moved")
	}
}
