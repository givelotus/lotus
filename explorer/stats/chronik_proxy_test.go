package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
)

var routeMessages = []struct {
	route string
	msg   proto.Message
}{
	{"/status", &chronikpb.LotusStatusResponse{}},
	{"/branches/outputs", &chronikpb.BranchQueryResponse{}},
	{"/branches/utxos", &chronikpb.BranchQueryResponse{}},
	{"/outputs/" + zeroHash + "/0", &chronikpb.LotusOutputResponse{}},
	{"/blocks", &chronikpb.LotusBlocksResponse{}},
	{"/blocks/" + zeroHash + "/transactions", &chronikpb.LotusBlockTxsResponse{}},
	{"/blocks/by-height/1", &chronikpb.LotusBlockResponse{}},
	{"/blocks/" + zeroHash, &chronikpb.LotusBlockResponse{}},
	{"/transactions/by-id/" + zeroHash, &chronikpb.LotusTxResponse{}},
	{"/transactions/by-hash/" + zeroHash, &chronikpb.LotusTxResponse{}},
	{"/transactions/by-id/" + zeroHash + "/inputs", &chronikpb.LotusTxInputsResponse{}},
	{"/transactions/by-id/" + zeroHash + "/outputs", &chronikpb.LotusTxOutputsResponse{}},
	{"/transactions/by-id/" + zeroHash + "/witnesses", &chronikpb.LotusTxWitnessesResponse{}},
	{"/transactions/by-id/" + zeroHash + "/wire", &chronikpb.LotusTxWireResponse{}},
	{"/assets", &chronikpb.LotusAssetsResponse{}},
	{"/assets/" + zeroHash, &chronikpb.LotusAssetResponse{}},
	{"/assets/" + zeroHash + "/events", &chronikpb.LotusAssetEventsResponse{}},
	{"/assets/" + zeroHash + "/outputs", &chronikpb.LotusAssetOutputsResponse{}},
}

// fillRandom sets a random subset of a message's fields, so absent, default
// and populated values of every field all occur across seeds.
func fillRandom(rng *rand.Rand, m protoreflect.Message) {
	scalar := func(fd protoreflect.FieldDescriptor) protoreflect.Value {
		switch fd.Kind() {
		case protoreflect.BoolKind:
			return protoreflect.ValueOfBool(rng.Intn(2) == 1)
		case protoreflect.Uint32Kind:
			return protoreflect.ValueOfUint32([]uint32{0, 1, 7, 1 << 31, 1<<32 - 1}[rng.Intn(5)])
		case protoreflect.Uint64Kind:
			return protoreflect.ValueOfUint64([]uint64{0, 1, 300, 1 << 53, 1<<64 - 1}[rng.Intn(5)])
		case protoreflect.EnumKind:
			return protoreflect.ValueOfEnum(protoreflect.EnumNumber(rng.Intn(fd.Enum().Values().Len() + 1)))
		case protoreflect.StringKind:
			return protoreflect.ValueOfString([]string{"", "ready", "cursor/é<&>\"", "12345678901234567890123456789"}[rng.Intn(4)])
		case protoreflect.BytesKind:
			b := make([]byte, []int{0, 1, 16, 32, 32, 32}[rng.Intn(6)])
			rng.Read(b)
			return protoreflect.ValueOfBytes(b)
		}
		panic("unhandled field kind " + fd.Kind().String())
	}
	fields := m.Descriptor().Fields()
	for i := 0; i < fields.Len(); i++ {
		fd := fields.Get(i)
		if rng.Intn(4) == 0 {
			continue
		}
		switch {
		case fd.IsList():
			list := m.Mutable(fd).List()
			for n := rng.Intn(4); n > 0; n-- {
				if fd.Kind() == protoreflect.MessageKind {
					fillRandom(rng, list.AppendMutable().Message())
				} else {
					list.Append(scalar(fd))
				}
			}
		case fd.Kind() == protoreflect.MessageKind:
			fillRandom(rng, m.Mutable(fd).Message())
		default:
			m.Set(fd, scalar(fd))
		}
	}
}

func runNodeCodec(t *testing.T, script string, input any) []json.RawMessage {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed; the reference decoder cannot be run")
	}
	codec, err := filepath.Abs("../chronik-proto.mjs")
	if err != nil {
		t.Fatal(err)
	}
	stdin, _ := json.Marshal(input)
	cmd := exec.Command(node, "--input-type=module", "-e",
		"const codec = await import("+string(mustJSON(t, (&url.URL{Scheme: "file", Path: codec}).String()))+");\n"+
			"let text = ''; for await (const chunk of process.stdin) text += chunk;\n"+
			"const attempt = f => { try { return {ok: f()}; } catch { return {threw: true}; } };\n"+
			"process.stdout.write(JSON.stringify(JSON.parse(text).map(c => attempt(() => {"+script+"}))));")
	cmd.Stdin = bytes.NewReader(stdin)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("node reference codec: %v\n%s", err, stderr.String())
	}
	var results []json.RawMessage
	if err := json.Unmarshal(out, &results); err != nil {
		t.Fatal(err)
	}
	return results
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestPendingBranchOutputProjection(t *testing.T) {
	confirmedID := strings.Repeat("12", 32)
	pendingID := "01" + strings.Repeat("ab", 30) + "02"
	pendingSpend := &chronikpb.LotusUnconfirmedSpend{
		Txid: mustHex(pendingID), InputIndex: 3, TxStatus: chronikpb.TxStatus_TX_STATUS_FROZEN,
	}
	confirmed := &chronikpb.LotusOutputRecord{
		Txid: mustHex(confirmedID), Creation: &chronikpb.LotusTxLocation{Txid: mustHex(confirmedID)},
		UnconfirmedSpend: pendingSpend,
	}
	inMempool := &chronikpb.LotusOutputRecord{
		Txid: mustHex(pendingID), TxStatus: chronikpb.TxStatus_TX_STATUS_FROZEN,
	}
	msg := &chronikpb.BranchQueryResponse{
		Items:            []*chronikpb.BranchMatch{{Record: confirmed}},
		UnconfirmedItems: []*chronikpb.BranchMatch{{Record: inMempool}},
		Exhausted:        true,
	}
	raw, err := proto.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	for _, order := range []string{"reverse-native", "native"} {
		expectedPending := convertNodeHash(pendingID, order)
		for _, route := range []string{"/branches/outputs", "/branches/utxos"} {
			reply, err := decodeRouteResponse(route, raw, order)
			if err != nil {
				t.Fatal(err)
			}
			data := reply.body["data"].(jsonObject)
			confirmedJSON := data["items"].([]any)[0].(jsonObject)["record"].(jsonObject)
			pendingJSON := data["unconfirmed_items"].([]any)[0].(jsonObject)["record"].(jsonObject)
			want := jsonObject{"txid": expectedPending, "input_index": "3", "tx_status": "frozen"}
			if confirmedJSON["tx_status"] != "confirmed" || !reflect.DeepEqual(confirmedJSON["unconfirmed_spend"], want) {
				t.Fatalf("%s (%s): wrong confirmed record: %v", route, order, confirmedJSON)
			}
			if pendingJSON["tx_status"] != "frozen" || pendingJSON["txid"] != expectedPending || pendingJSON["creation"] != nil {
				t.Fatalf("%s (%s): wrong pending record: %v", route, order, pendingJSON)
			}
		}
		resolved := outputJSON(confirmed, true, order)
		for _, field := range []string{"spend", "unconfirmed_spend"} {
			if _, found := resolved[field]; found {
				t.Fatalf("historical resolved coin contains %s", field)
			}
		}
	}
}

// The browser client is written against the JSON the Node server produces.
// Feed the same protobuf bytes through both decoders and require equal JSON.
func TestChronikJSONMatchesNodeDecoder(t *testing.T) {
	type decodeCase struct {
		Route string `json:"route"`
		Order string `json:"order"`
		Error bool   `json:"error"`
		Bytes string `json:"bytes"`
	}
	var cases []decodeCase
	add := func(route, order string, isError bool, msg proto.Message) {
		raw, err := proto.Marshal(msg)
		if err != nil {
			t.Fatal(err)
		}
		cases = append(cases, decodeCase{route, order, isError, base64.StdEncoding.EncodeToString(raw)})
	}
	rng := rand.New(rand.NewSource(1))
	for _, order := range []string{"reverse-native", "native"} {
		for _, rm := range routeMessages {
			add(rm.route, order, false, rm.msg) // every field absent
			for i := 0; i < 25; i++ {
				msg := rm.msg.ProtoReflect().New()
				fillRandom(rng, msg)
				add(rm.route, order, false, msg.Interface())
			}
		}
		// Asymmetric selector routes verify reversed vs raw URL selector checks in both decoders.
		asymID := "01" + strings.Repeat("23", 30) + "fe"
		asymHash := "04" + strings.Repeat("56", 30) + "fd"
		add("/blocks/"+convertNodeHash(asymID, order), order, false, &chronikpb.LotusBlockResponse{
			Block: &chronikpb.LotusBlockDetail{Summary: &chronikpb.LotusBlockSummary{BlockId: mustHex(asymID), PrevId: mustHex(asymHash), Height: 7}},
		})
		add("/transactions/by-id/"+convertNodeHash(asymID, order), order, false, &chronikpb.LotusTxResponse{
			Tx: &chronikpb.LotusTxDetail{Summary: &chronikpb.LotusTxSummary{Txid: mustHex(asymID), Txhash: mustHex(asymHash)}},
		})
		add("/outputs/"+convertNodeHash(asymID, order)+"/2", order, false, &chronikpb.LotusOutputResponse{
			Output: &chronikpb.LotusOutputRecord{Txid: mustHex(asymID), OutIdx: 2, TokenId: mustHex(asymHash), Branches: [][]byte{mustHex(asymHash)}},
		})
		add("", order, true, &chronikpb.LotusError{})
		for i := 0; i < 15; i++ {
			msg := (&chronikpb.LotusError{}).ProtoReflect().New()
			fillRandom(rng, msg)
			add("", order, true, msg.Interface())
		}
		cases = append(cases,
			decodeCase{"/unknown/route", order, false, ""},
			decodeCase{"/status", order, false, base64.StdEncoding.EncodeToString([]byte{0x0a, 0x05, 0x01})}, // truncated
		)
	}

	results := runNodeCodec(t,
		"const b = Buffer.from(c.bytes, 'base64');"+
			"return c.error ? codec.decodeLotusError(b, c.order) : codec.decodeRouteResponse(c.route, b, c.order);", cases)
	if len(results) != len(cases) {
		t.Fatalf("node decoded %d of %d cases", len(results), len(cases))
	}
	for i, c := range cases {
		raw, _ := base64.StdEncoding.DecodeString(c.Bytes)
		var reply chronikReply
		var err error
		if c.Error {
			reply, err = decodeLotusError(raw, c.Order)
		} else {
			reply, err = decodeRouteResponse(c.Route, raw, c.Order)
		}
		var want struct {
			OK    any  `json:"ok"`
			Threw bool `json:"threw"`
		}
		if json.Unmarshal(results[i], &want) != nil {
			t.Fatalf("case %d: unreadable node result %s", i, results[i])
		}
		if want.Threw != (err != nil) {
			t.Fatalf("case %d route %q order %q: node threw=%v, go err=%v", i, c.Route, c.Order, want.Threw, err)
		}
		if err != nil {
			continue
		}
		var got any
		if json.Unmarshal(mustJSON(t, reply.body), &got) != nil {
			t.Fatalf("case %d: go JSON does not parse", i)
		}
		if !reflect.DeepEqual(got, want.OK) {
			t.Fatalf("case %d route %q order %q differs\n go:   %s\n node: %s", i, c.Route, c.Order, mustJSON(t, got), mustJSON(t, want.OK))
		}
	}
}

func TestStatusFeeBlockIdentity(t *testing.T) {
	digest := strings.Repeat("12", 31) + "34"
	for _, order := range []string{"reverse-native", "native"} {
		for _, test := range []struct {
			name    string
			blockID []byte
			want    string
			invalid bool
		}{
			{name: "earlier reply"},
			{name: "exact digest", blockID: append(bytes.Repeat([]byte{0x12}, 31), 0x34), want: convertNodeHash(digest, order)},
			{name: "short digest", blockID: []byte{0x12}, invalid: true},
		} {
			t.Run(order+"/"+test.name, func(t *testing.T) {
				wire, err := proto.Marshal(&chronikpb.LotusStatusResponse{
					FeeRate: &chronikpb.LotusFeeRate{Height: 73, BlockId: test.blockID},
				})
				if err != nil {
					t.Fatal(err)
				}
				reply, err := decodeRouteResponse("/status", wire, order)
				if test.invalid {
					if err == nil {
						t.Fatal("accepted a short fee quote block identity")
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				got, present := reply.body["fee_rate"].(jsonObject)["block_id"]
				if present != (test.want != "") || (present && got != test.want) {
					t.Fatalf("fee quote block identity = %q, present = %t, want %q", got, present, test.want)
				}
			})
		}
	}
}

func TestBranchQueryEncodingMatchesNodeEncoder(t *testing.T) {
	root := "01" + strings.Repeat("ab", 30) + "fe"
	rawCases := []string{
		`{}`,
		`{"any_branch":["` + root + `"],"positions":[{"position":0,"roots":["` + root + `"]},{"position":"3","roots":[]}],"page_size":25,"cursor":"next","include_burn":false}`,
		`{"page_size":"0","include_burn":true,"cursor":"","unknown":1}`,
		`{"page_size":null,"cursor":null,"include_burn":null}`,
		`{"page_size":4294967295}`,
		`{"page_size":1e2}`,
		`{"page_size":4294967296}`,
		`{"page_size":1.5}`,
		`{"page_size":-1}`,
		`{"page_size":"01"}`,
		`{"any_branch":null}`,
		`{"any_branch":["` + strings.ToUpper(root) + `"]}`,
		`{"any_branch":["abcd"]}`,
		`{"positions":[{"roots":[]}]}`,
		`{"positions":[{"position":1}]}`,
		`{"positions":[null]}`,
		`{"cursor":5}`,
		`{"include_burn":"true"}`,
		`[]`,
		`null`,
		`7`,
		``,
		`{} trailing`,
	}
	type encodeCase struct {
		Body  string `json:"body"`
		Order string `json:"order"`
	}
	var cases []encodeCase
	for _, order := range []string{"reverse-native", "native"} {
		for _, body := range rawCases {
			cases = append(cases, encodeCase{Body: body, Order: order})
		}
	}
	results := runNodeCodec(t, "return Buffer.from(codec.encodeBranchQueryRequest(JSON.parse(c.body), c.order)).toString('base64');", cases)
	encodedByOrder := map[string][]byte{}
	for i, c := range cases {
		var want struct {
			OK    string `json:"ok"`
			Threw bool   `json:"threw"`
		}
		if json.Unmarshal(results[i], &want) != nil {
			t.Fatalf("%s (%s): unreadable node result %s", c.Body, c.Order, results[i])
		}
		got, err := encodeBranchQueryRequest([]byte(c.Body), c.Order)
		if want.Threw != (err != nil) {
			t.Fatalf("%s (%s): node threw=%v, go err=%v", c.Body, c.Order, want.Threw, err)
		}
		if err == nil && base64.StdEncoding.EncodeToString(got) != want.OK {
			t.Fatalf("%s (%s): go %x, node %s", c.Body, c.Order, got, want.OK)
		}
		if err == nil && strings.Contains(c.Body, `"any_branch":["`+root+`"]`) {
			encodedByOrder[c.Order] = got
		}
	}
	if bytes.Equal(encodedByOrder["reverse-native"], encodedByOrder["native"]) {
		t.Fatal("asymmetric branch root produced identical protobuf bytes in both orders")
	}
}

type upstreamCall struct {
	method, path, query, accept, contentType string
	body                                     []byte
}

func recordUpstream(inner http.Handler) (*httptest.Server, func() []upstreamCall) {
	var mu sync.Mutex
	var calls []upstreamCall
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		calls = append(calls, upstreamCall{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Accept"), r.Header.Get("Content-Type"), body})
		mu.Unlock()
		inner.ServeHTTP(w, r)
	}))
	return server, func() []upstreamCall {
		mu.Lock()
		defer mu.Unlock()
		out := calls
		calls = nil
		return out
	}
}

func TestConvertNodeHash(t *testing.T) {
	digest := "12" + strings.Repeat("ab", 30) + "00"
	reversed := "00" + strings.Repeat("ab", 30) + "12"
	if got := convertNodeHash(digest, "native"); got != digest {
		t.Errorf("digest order: got %q, want %q", got, digest)
	}
	if got := convertNodeHash(digest, "reverse-native"); got != reversed {
		t.Errorf("display order: got %q, want %q", got, reversed)
	}
	if got := convertNodeHash(reversed, "reverse-native"); got != digest {
		t.Errorf("digest from display order: got %q, want %q", got, digest)
	}
}

func TestProxyQualifiesSupplementalBlockTotals(t *testing.T) {
	var fixture struct {
		Totals  map[string]string
		Invalid []string
	}
	raw, err := os.ReadFile("../../sdk/fixtures/chronik-block-totals.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, order := range []string{"reverse-native", "native"} {
		t.Run(order, func(t *testing.T) {
			id, headerWire, cbTxID := testBindingAndHeader(t)
			id.BlockOne = "12" + strings.Repeat("ab", 30) + "00"
			blockOneDisplay := convertNodeHash(id.BlockOne, order)
			inner := makeSyntheticChronik(t, id, headerWire, cbTxID, order)
			defer inner.Close()
			read := func(t *testing.T, hash string, height int32, spent string) map[string]any {
				t.Helper()
				upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path != "/block/1" {
						inner.Config.Handler.ServeHTTP(w, r)
						return
					}
					writeProto(w, &chronikpb.Block{BlockInfo: &chronikpb.BlockInfo{
						Hash: mustHex(hash), Height: height,
						SumInputSats: spent, SumCoinbaseOutputSats: fixture.Totals["reward_atoms"],
						SumNormalOutputSats: fixture.Totals["sent_atoms"], SumBurnedSats: fixture.Totals["burned_atoms"],
					}})
				}))
				defer upstream.Close()
				origin, _ := url.Parse(upstream.URL)
				handler := newExplorerHandler(webConfig{chronikOrigin: origin, nodeHashOrder: order},
					fstest.MapFS{"index.html": {Data: []byte("ok")}}, nil)
				request := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/api/v1/explorer/blocks/by-height/1", nil)
				recorder := httptest.NewRecorder()
				handler.ServeHTTP(recorder, request)
				var response struct{ Data map[string]any }
				if recorder.Code != http.StatusOK || json.Unmarshal(recorder.Body.Bytes(), &response) != nil || response.Data["block_id"] != blockOneDisplay {
					t.Fatalf("block detail: %d %s", recorder.Code, recorder.Body.String())
				}
				return response.Data
			}
			spent := fixture.Totals["spent_atoms"]
			totals, _ := read(t, id.BlockOne, 1, spent)["totals"].(map[string]any)
			for name, amount := range fixture.Totals {
				if totals[name] != amount {
					t.Fatalf("%s: got %v, want %q", name, totals[name], amount)
				}
			}
			for _, mismatch := range []struct {
				name   string
				hash   string
				height int32
			}{
				{"different fork at the same height", strings.Repeat("ab", 32), 1},
				{"different height", id.BlockOne, 2},
			} {
				t.Run(mismatch.name, func(t *testing.T) {
					if totals, ok := read(t, mismatch.hash, mismatch.height, spent)["totals"]; ok {
						t.Fatalf("forwarded totals from a different block: %v", totals)
					}
				})
			}
			for _, invalid := range fixture.Invalid {
				if totals, ok := read(t, id.BlockOne, 1, invalid)["totals"]; ok {
					t.Errorf("forwarded invalid total %q: %v", invalid, totals)
				}
			}
		})
	}
}

func TestProxyReadsBareRootProtobuf(t *testing.T) {
	for _, order := range []string{"reverse-native", "native"} {
		t.Run(order, func(t *testing.T) {
			id, headerWire, cbTxID := testBindingAndHeader(t)
			genesisDisplay := convertNodeHash(id.Binding.Genesis, order)
			blockOneDisplay := convertNodeHash(id.BlockOne, order)
			cbTxIDDisplay := convertNodeHash(cbTxID, order)
			inner := makeSyntheticChronik(t, id, headerWire, cbTxID, order)
			defer inner.Close()
			// The node may sit behind a reverse proxy that mounts Chronik at /chronik.
			for _, mount := range []string{"", "/chronik"} {
				chronik, calls := recordUpstream(http.StripPrefix(mount, inner.Config.Handler))
				origin, _ := url.Parse(chronik.URL)
				handler := newExplorerHandler(webConfig{chronikOrigin: origin, chronikAPIPrefix: mount, nodeHashOrder: order},
					fstest.MapFS{"index.html": {Data: []byte("ok")}}, nil)
				do := func(method, target, contentType string, body []byte) (*httptest.ResponseRecorder, map[string]any) {
					req := httptest.NewRequest(method, "http://127.0.0.1:8080"+target, bytes.NewReader(body))
					if contentType != "" {
						req.Header.Set("Content-Type", contentType)
					}
					rec := httptest.NewRecorder()
					handler.ServeHTTP(rec, req)
					var decoded map[string]any
					_ = json.Unmarshal(rec.Body.Bytes(), &decoded)
					return rec, decoded
				}
				expectCall := func(method, path, query string) upstreamCall {
					t.Helper()
					got := calls()
					if len(got) != 1 || got[0].method != method || got[0].path != mount+path || got[0].query != query ||
						got[0].accept != "application/x-protobuf" {
						t.Fatalf("mount %q: expected one %s %s?%s accepting protobuf, got %+v", mount, method, mount+path, query, got)
					}
					return got[0]
				}

				rec, body := do(http.MethodGet, "/api/v1/explorer/status", "", nil)
				expectCall(http.MethodGet, "/status", "")
				if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/json" ||
					body["api_version"] != "1" || body["ready"] != true || body["generation"] != "7" ||
					body["binding"].(map[string]any)["genesis"] != genesisDisplay ||
					body["binding"].(map[string]any)["chain_id"] != id.Binding.ChainID ||
					body["binding"].(map[string]any)["profile_id"] != id.Binding.IndexProfile ||
					body["indexed_anchor"].(map[string]any)["block_id"] != blockOneDisplay || body["limits"] != nil {
					t.Fatalf("status: %d %s", rec.Code, rec.Body.String())
				}

				// The earlier public path reaches the same route and gives the same reply.
				earlier, earlierBody := do(http.MethodGet, "/v1/explorer/status", "", nil)
				expectCall(http.MethodGet, "/status", "")
				if earlier.Code != rec.Code || !reflect.DeepEqual(earlierBody, body) {
					t.Fatalf("mount %q: /v1/explorer/status differs from /api/v1/explorer/status: %d %s", mount, earlier.Code, earlier.Body.String())
				}

				rec, body = do(http.MethodGet, "/api/v1/explorer/blocks?page_size=1&before_height=2", "", nil)
				expectCall(http.MethodGet, "/explorer/blocks", "page_size=1&before_height=2")
				data, _ := body["data"].(map[string]any)
				items, _ := data["items"].([]any)
				if rec.Code != http.StatusOK || len(items) != 1 || items[0].(map[string]any)["block_id"] != blockOneDisplay ||
					data["next_cursor"] != nil || data["exhausted"] != false ||
					body["snapshot"].(map[string]any)["service_epoch"] != "65706f63682d31" {
					t.Fatalf("blocks: %d %s", rec.Code, rec.Body.String())
				}

				rec, body = do(http.MethodGet, "/api/v1/explorer/blocks/by-height/1", "", nil)
				blockReads := calls()
				if len(blockReads) != 2 || blockReads[0].path != mount+"/explorer/blocks/by-height/1" ||
					blockReads[1].path != mount+"/block/1" {
					t.Fatalf("expected a block detail and a totals read, got %+v", blockReads)
				}
				data, _ = body["data"].(map[string]any)
				if rec.Code != http.StatusOK || data["height"] != "1" || data["header_wire"] != headerWire ||
					data["block_id"] != blockOneDisplay || data["prev_id"] != genesisDisplay ||
					data["header"].(map[string]any)["prev_id"] != genesisDisplay ||
					data["header"].(map[string]any)["bits"] != "486604799" ||
					data["totals"].(map[string]any)["spent_atoms"] != "42000000000000000001" {
					t.Fatalf("block: %d %s", rec.Code, rec.Body.String())
				}

				// The node answers an absent record with a protobuf error.
				rec, body = do(http.MethodGet, "/api/v1/explorer/outputs/"+cbTxIDDisplay+"/9", "", nil)
				expectCall(http.MethodGet, "/outputs/"+cbTxIDDisplay+"/9", "")
				if rec.Code != http.StatusNotFound || body["error"].(map[string]any)["code"] != "not_in_covered_chain" ||
					body["snapshot"].(map[string]any)["tip"] != blockOneDisplay {
					t.Fatalf("absent output: %d %s", rec.Code, rec.Body.String())
				}

				// Browsers post branch queries as JSON; the node receives protobuf with raw digest bytes.
				rootDigest := "01" + strings.Repeat("ab", 30) + "fe"
				rootDisplay := convertNodeHash(rootDigest, order)
				rec, body = do(http.MethodPost, "/api/v1/explorer/branches/outputs?snapshot_token=tok-1", "application/json",
					[]byte(`{"any_branch":["`+rootDisplay+`"],"page_size":5}`))
				call := expectCall(http.MethodPost, "/branches/outputs", "snapshot_token=tok-1")
				var sent chronikpb.BranchQueryRequest
				if call.contentType != "application/x-protobuf" || proto.Unmarshal(call.body, &sent) != nil ||
					len(sent.GetAnyBranch()) != 1 || !bytes.Equal(sent.GetAnyBranch()[0], mustHex(rootDigest)) || sent.GetPageSize() != 5 {
					t.Fatalf("branch query sent upstream as %q %x", call.contentType, call.body)
				}
				data, _ = body["data"].(map[string]any)
				if rec.Code != http.StatusOK || data["posting_reads"] != "0" || data["work"] != "0" || data["exhausted"] != true {
					t.Fatalf("branch query: %d %s", rec.Code, rec.Body.String())
				}
				// A protobuf body is passed through unchanged.
				do(http.MethodPost, "/api/v1/explorer/branches/outputs", "application/x-protobuf", call.body)
				if again := expectCall(http.MethodPost, "/branches/outputs", ""); !bytes.Equal(again.body, call.body) {
					t.Fatalf("protobuf branch query was rewritten: %x", again.body)
				}
				rec, body = do(http.MethodPost, "/api/v1/explorer/branches/outputs", "application/json", []byte(`{"any_branch":"x"}`))
				if rec.Code != http.StatusBadRequest || body["error"].(map[string]any)["code"] != "invalid_request" || len(calls()) != 0 {
					t.Fatalf("malformed branch query: %d %s", rec.Code, rec.Body.String())
				}
				chronik.Close()
			}
		})
	}
}

func TestChronikPrefixConfiguration(t *testing.T) {
	env := func(values map[string]string) func(string) string {
		return func(key string) string { return values[key] }
	}
	args := []string{"--port", "0", "--api", "http://127.0.0.1:8331"}
	for _, prefix := range []string{"", "/chronik"} {
		cfg, err := parseWebConfig(args, env(map[string]string{"CHRONIK_API_PREFIX": prefix}), fstest.MapFS{})
		if err != nil || cfg.chronikAPIPrefix != prefix {
			t.Fatalf("prefix %q: %v", prefix, err)
		}
	}
	// The retired JSON API prefixes and any other mount are refused.
	for _, prefix := range []string{"/v1/explorer", "/v2/explorer/v1", "/explorer", "/chronik/"} {
		if _, err := parseWebConfig(args, env(map[string]string{"CHRONIK_API_PREFIX": prefix}), fstest.MapFS{}); err == nil {
			t.Fatalf("CHRONIK_API_PREFIX=%q was accepted", prefix)
		}
		if _, err := parseWebConfig(append([]string{"--chronik-api-prefix", prefix}, args...), env(nil), fstest.MapFS{}); err == nil {
			t.Fatalf("--chronik-api-prefix %q was accepted", prefix)
		}
	}
}

func TestPinnedProxyChecksDecodedProtobuf(t *testing.T) {
	for _, order := range []string{"reverse-native", "native"} {
		t.Run(order, func(t *testing.T) {
			testPinnedProxyChecksDecodedProtobufOrder(t, order)
		})
	}
}

func testPinnedProxyChecksDecodedProtobufOrder(t *testing.T, order string) {
	id, headerWire, cbTxID := testBindingAndHeader(t)
	blockOneDisplay := convertNodeHash(id.BlockOne, order)
	inner := makeSyntheticChronik(t, id, headerWire, cbTxID, order)
	defer inner.Close()

	// rewrite, when set, replaces what the node returns for one path.
	var mu sync.Mutex
	var totalsReads atomic.Int32
	rewrite := map[string]proto.Message{}
	set := func(path string, msg proto.Message) {
		mu.Lock()
		defer mu.Unlock()
		clear(rewrite)
		if msg != nil {
			rewrite[path] = msg
		}
	}
	chronik := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/block/") {
			totalsReads.Add(1)
		}
		mu.Lock()
		msg := rewrite[r.URL.Path]
		mu.Unlock()
		if msg != nil {
			writeProto(w, msg)
			return
		}
		inner.Config.Handler.ServeHTTP(w, r)
	}))
	defer chronik.Close()
	origin, _ := url.Parse(chronik.URL)
	handler := newExplorerHandler(webConfig{
		deployed: true, canonicalHost: true, pinned: true, chronikOrigin: origin,
		binding: id.Binding, statsIdentity: id, checkpointWire: id.BlockOne, nodeHashOrder: order,
	}, fstest.MapFS{"index.html": {Data: []byte("ok")}}, nil)
	get := func(target string) (int, string) {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.Host = "explorer.lotus.net"
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String()
	}
	expect := func(target string, status int, contains string) {
		t.Helper()
		if code, body := get(target); code != status || !strings.Contains(body, contains) {
			t.Fatalf("GET %s: want %d containing %q, got %d %s", target, status, contains, code, body)
		}
	}

	good := toPBSnapshot(snapshot{id.Binding, id.BlockOne, "1", "epoch-1", "7"})
	cov := toPBCoverage(coverage{"0", "1", true, "canonical_confirmed"})
	altered := func(change func(*chronikpb.LotusSnapshot)) *chronikpb.LotusSnapshot {
		snap := proto.Clone(good).(*chronikpb.LotusSnapshot)
		change(snap)
		return snap
	}
	blockOne := func(snap *chronikpb.LotusSnapshot, blockID string) *chronikpb.LotusBlockResponse {
		return &chronikpb.LotusBlockResponse{Snapshot: snap, Coverage: cov, Block: &chronikpb.LotusBlockDetail{
			Summary: &chronikpb.LotusBlockSummary{BlockId: mustHex(blockID), Height: 1},
		}}
	}

	expect("/api/v1/explorer/blocks", http.StatusOK, blockOneDisplay)
	beforeMissing := totalsReads.Load()
	expect("/api/v1/explorer/blocks/"+strings.Repeat("99", 32), http.StatusNotFound, "not_in_covered_chain")
	if totalsReads.Load() != beforeMissing {
		t.Fatal("looked up totals after a block was not found")
	}

	// Readiness: block one, binding, epoch, generation and tip must all agree.
	unready := "Chronik network or instance checkpoint unavailable"
	for name, reply := range map[string]*chronikpb.LotusBlockResponse{
		"other block one":  blockOne(good, strings.Repeat("23", 32)),
		"other network":    blockOne(altered(func(s *chronikpb.LotusSnapshot) { s.Genesis = mustHex(strings.Repeat("12", 32)) }), id.BlockOne),
		"other epoch":      blockOne(altered(func(s *chronikpb.LotusSnapshot) { s.ServiceEpoch = []byte("epoch-2") }), id.BlockOne),
		"other generation": blockOne(altered(func(s *chronikpb.LotusSnapshot) { s.Generation = 8 }), id.BlockOne),
		"other tip":        blockOne(altered(func(s *chronikpb.LotusSnapshot) { s.Height = 2 }), id.BlockOne),
		"no snapshot":      blockOne(nil, id.BlockOne),
	} {
		set("/explorer/blocks/by-height/1", reply)
		if code, body := get("/api/v1/explorer/blocks"); code != http.StatusServiceUnavailable || !strings.Contains(body, unready) {
			t.Fatalf("%s: got %d %s", name, code, body)
		}
		if code, _ := get("/readyz"); code != http.StatusServiceUnavailable {
			t.Fatalf("%s: /readyz returned %d", name, code)
		}
	}

	// A reply from another instance or publication than the verified one is withheld.
	changed := "Chronik changed identity or publication"
	for name, snap := range map[string]*chronikpb.LotusSnapshot{
		"other network":    altered(func(s *chronikpb.LotusSnapshot) { s.ChainId = mustHex(strings.Repeat("34", 32)) }),
		"other epoch":      altered(func(s *chronikpb.LotusSnapshot) { s.ServiceEpoch = []byte("epoch-2") }),
		"other generation": altered(func(s *chronikpb.LotusSnapshot) { s.Generation = 8 }),
		"other tip":        altered(func(s *chronikpb.LotusSnapshot) { s.Tip = mustHex(strings.Repeat("23", 32)) }),
		"no snapshot":      nil,
	} {
		set("/explorer/blocks", &chronikpb.LotusBlocksResponse{Snapshot: snap, Coverage: cov})
		if code, body := get("/api/v1/explorer/blocks"); code != http.StatusServiceUnavailable || !strings.Contains(body, changed) {
			t.Fatalf("%s: got %d %s", name, code, body)
		}
	}
	set("", nil)
	expect("/readyz", http.StatusOK, "ready")

	// Each case has its own ID, because a reading is reused for a few seconds.
	pendingWire := func(i int) string { return "06" + strings.Repeat("ab", 30) + "0" + strconv.Itoa(i) }
	for i, tc := range []struct {
		name string
		tx   *chronikpb.Tx
		code int
		body string
	}{
		{"unconfirmed", &chronikpb.Tx{}, http.StatusOK, `"tx_status":"unconfirmed"`},
		{"frozen", &chronikpb.Tx{TxStatus: chronikpb.TxStatus_TX_STATUS_FROZEN}, http.StatusOK, `"tx_status":"frozen"`},
		{"old confirmed wire", &chronikpb.Tx{Block: &chronikpb.BlockMetadata{}}, http.StatusNotFound, ""},
		{"different digest", &chronikpb.Tx{Txid: mustHex(zeroHash)}, http.StatusServiceUnavailable, "index_unavailable"},
		{"confirmed without block", &chronikpb.Tx{TxStatus: chronikpb.TxStatus_TX_STATUS_CONFIRMED}, http.StatusServiceUnavailable, "index_unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			display := convertNodeHash(pendingWire(i), order)
			if tc.tx.Txid == nil {
				tc.tx.Txid = mustHex(pendingWire(i))
			}
			set("/tx/"+display, tc.tx)
			code, body := get("/api/v1/explorer/transactions/by-id/" + display + "/pending")
			if code != tc.code || !strings.Contains(body, tc.body) {
				t.Fatalf("expected %d with %q, got %d %s", tc.code, tc.body, code, body)
			}
			if tc.code == http.StatusOK && (!strings.Contains(body, display) || strings.Contains(body, "snapshot")) {
				t.Fatalf("wrong pending observation: %s", body)
			}
		})
	}
	pendingPath := "/api/v1/explorer/transactions/by-id/" + convertNodeHash(pendingWire(0), order) + "/pending"
	expect(pendingPath+"?snapshot_token=confirmed", http.StatusBadRequest, "")
	set("", nil)

	// A coherent snapshot does not establish that the record is the requested one.
	txIDWire := "01" + strings.Repeat("ab", 30) + "02"
	txHashWire := "03" + strings.Repeat("cd", 30) + "04"
	txIDDisplay := convertNodeHash(txIDWire, order)
	txHashDisplay := convertNodeHash(txHashWire, order)
	outputPath := "/outputs/" + txIDDisplay + "/7"
	zeroOutputPath := "/outputs/" + zeroHash + "/0"
	byIDPath := "/transactions/by-id/" + txIDDisplay
	byHashPath := "/transactions/by-hash/" + txHashDisplay
	blockHeightPath := "/blocks/by-height/0"
	blockDigestPath := "/blocks/" + blockOneDisplay
	blockRecord := func(blockID []byte, height uint64) *chronikpb.LotusBlockResponse {
		return &chronikpb.LotusBlockResponse{SnapshotToken: "opaque", Snapshot: good, Coverage: cov,
			Block: &chronikpb.LotusBlockDetail{Summary: &chronikpb.LotusBlockSummary{BlockId: blockID, Height: height}}}
	}
	blockRequest := httptest.NewRequest(http.MethodGet, "/explorer"+blockDigestPath, nil)
	blockRequest.Header.Set("Accept", "application/x-protobuf")
	blockResponse := httptest.NewRecorder()
	inner.Config.Handler.ServeHTTP(blockResponse, blockRequest)
	var complete chronikpb.LotusBlockResponse
	if err := proto.Unmarshal(blockResponse.Body.Bytes(), &complete); blockResponse.Code != http.StatusOK || err != nil {
		t.Fatalf("failed reading block header fixture: %d %v", blockResponse.Code, err)
	}
	complete.SnapshotToken = "opaque"
	withBlockChange := func(mutate func(*chronikpb.LotusBlockDetail)) proto.Message {
		reply := proto.Clone(&complete).(*chronikpb.LotusBlockResponse)
		mutate(reply.Block)
		return reply
	}
	wrongWire := withBlockChange(func(d *chronikpb.LotusBlockDetail) { d.HeaderWire[42] ^= 1 })
	wrongFields := withBlockChange(func(d *chronikpb.LotusBlockDetail) { d.Header.Nonce++ })
	wrongSummary := withBlockChange(func(d *chronikpb.LotusBlockDetail) { d.Summary.Time++ })
	shortWire := withBlockChange(func(d *chronikpb.LotusBlockDetail) { d.HeaderWire = d.HeaderWire[1:] })
	genesisWithCount := func(count uint32) *chronikpb.LotusBlockResponse {
		reply := blockRecord(mustHex(id.Binding.Genesis), 0)
		reply.Block.Summary.TxCount = count
		return reply
	}
	for _, count := range []uint32{33_554_432, 33_554_433} {
		item := proto.Clone(complete.GetBlock().GetSummary()).(*chronikpb.LotusBlockSummary)
		item.TxCount = count
		set("/explorer/blocks", &chronikpb.LotusBlocksResponse{Snapshot: good, Coverage: cov, Items: []*chronikpb.LotusBlockSummary{item}})
		if count == 33_554_432 {
			expect("/api/v1/explorer/blocks", http.StatusOK, `"tx_count":"33554432"`)
		} else {
			expect("/api/v1/explorer/blocks", http.StatusServiceUnavailable, "index_unavailable")
		}
	}
	pruned := withBlockChange(func(d *chronikpb.LotusBlockDetail) {
		d.HeaderWire, d.Header = nil, nil
		d.BodyAvailability = "pruned"
	})
	output := func(id []byte, index uint32) proto.Message {
		return &chronikpb.LotusOutputResponse{SnapshotToken: "opaque", Snapshot: good, Coverage: cov,
			Output: &chronikpb.LotusOutputRecord{Txid: id, OutIdx: index}}
	}
	transaction := func(id, hash string) proto.Message {
		return &chronikpb.LotusTxResponse{SnapshotToken: "opaque", Snapshot: good, Coverage: cov,
			Tx: &chronikpb.LotusTxDetail{Summary: &chronikpb.LotusTxSummary{Txid: mustHex(id), Txhash: mustHex(hash)}}}
	}
	for _, tc := range []struct {
		name, path, upstreamPath string
		msg                      proto.Message
		status                   int
	}{
		{"matching block height", blockHeightPath, "/explorer" + blockHeightPath, blockRecord(mustHex(id.Binding.Genesis), 0), http.StatusOK},
		{"matching block digest", blockDigestPath, "/explorer" + blockDigestPath, &complete, http.StatusOK},
		{"block transaction count at limit", blockHeightPath, "/explorer" + blockHeightPath, genesisWithCount(33_554_432), http.StatusOK},
		{"block transaction count over limit", blockHeightPath, "/explorer" + blockHeightPath, genesisWithCount(33_554_433), http.StatusServiceUnavailable},
		{"inconsistent header wire", blockDigestPath, "/explorer" + blockDigestPath, wrongWire, http.StatusServiceUnavailable},
		{"inconsistent typed header", blockDigestPath, "/explorer" + blockDigestPath, wrongFields, http.StatusServiceUnavailable},
		{"inconsistent summary", blockDigestPath, "/explorer" + blockDigestPath, wrongSummary, http.StatusServiceUnavailable},
		{"short header wire", blockDigestPath, "/explorer" + blockDigestPath, shortWire, http.StatusServiceUnavailable},
		{"header omitted by pruned response", blockDigestPath, "/explorer" + blockDigestPath, pruned, http.StatusOK},
		{"wrong block height", blockHeightPath, "/explorer" + blockHeightPath, blockRecord(mustHex(id.Binding.Genesis), 1), http.StatusServiceUnavailable},
		{"wrong block digest", blockDigestPath, "/explorer" + blockDigestPath, blockRecord(mustHex(id.Binding.Genesis), 1), http.StatusServiceUnavailable},
		{"missing block digest at genesis", blockHeightPath, "/explorer" + blockHeightPath, blockRecord(nil, 0), http.StatusServiceUnavailable},
		{"matching output", outputPath, outputPath, output(mustHex(txIDWire), 7), http.StatusOK},
		{"wrong output txid", outputPath, outputPath, output(mustHex(txHashWire), 7), http.StatusServiceUnavailable},
		{"wrong output index", outputPath, outputPath, output(mustHex(txIDWire), 8), http.StatusServiceUnavailable},
		{"zero output index", zeroOutputPath, zeroOutputPath, output(mustHex(zeroHash), 0), http.StatusOK},
		{"missing output txid", zeroOutputPath, zeroOutputPath, output(nil, 0), http.StatusServiceUnavailable},
		{"matching txid", byIDPath, "/explorer" + byIDPath, transaction(txIDWire, txHashWire), http.StatusOK},
		{"wrong txid", byIDPath, "/explorer" + byIDPath, transaction(txHashWire, txIDWire), http.StatusServiceUnavailable},
		{"matching txhash", byHashPath, "/explorer" + byHashPath, transaction(txIDWire, txHashWire), http.StatusOK},
		{"wrong txhash", byHashPath, "/explorer" + byHashPath, transaction(txHashWire, txIDWire), http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			set(tc.upstreamPath, tc.msg)
			before := totalsReads.Load()
			want := `"snapshot_token":"opaque"`
			if tc.status == http.StatusServiceUnavailable {
				want = `"code":"index_unavailable"`
			}
			if code, body := get("/api/v1/explorer" + tc.path); code != tc.status || !strings.Contains(body, want) {
				t.Fatalf("want %d containing %s, got %d %s", tc.status, want, code, body)
			}
			var wantTotals int32
			if tc.status == http.StatusOK && strings.HasPrefix(tc.path, "/blocks/") {
				wantTotals = 1
			}
			if got := totalsReads.Load() - before; got != wantTotals {
				t.Fatalf("totals requests: got %d, want %d", got, wantTotals)
			}
		})
	}
	set("", nil)

	// Liveness is local; readiness and reads follow the node.
	chronik.Close()
	expect("/healthz", http.StatusOK, "ok")
	expect("/readyz", http.StatusServiceUnavailable, "index_unavailable")
	expect("/api/v1/explorer/status", http.StatusServiceUnavailable, unready)
}
