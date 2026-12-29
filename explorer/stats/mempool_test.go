package main

import (
	"bufio"
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/proto"
)

func TestDecodeMempoolPage(t *testing.T) {
	page := &chronikpb.TxHistoryPage{NumPages: 1, NumTxs: 3, Txs: []*chronikpb.Tx{
		{Txid: bytes.Repeat([]byte{1}, 32), Size: 225, Inputs: []*chronikpb.TxInput{{InputScript: bytes.Repeat([]byte{9}, 300)}}},
		{Txid: bytes.Repeat([]byte{2}, 32), Size: 1000, TimeFirstSeen: 1797886200},
		{Txid: bytes.Repeat([]byte{3}, 32), Size: 70000},
	}}
	raw, err := proto.Marshal(page)
	if err != nil {
		t.Fatal(err)
	}
	got, err := decodeMempool(bufio.NewReader(bytes.NewReader(raw)), "native")
	if err != nil || got.count != 3 || got.size != 71225 || len(got.newest) != 3 || got.newest[2].TxID != strings.Repeat("03", 32) {
		t.Fatalf("reading %+v err %v", got, err)
	}
	if got, err := decodeMempool(bufio.NewReader(bytes.NewReader(nil)), "native"); err != nil || got.count != 0 || got.size != 0 {
		t.Fatalf("empty mempool: %+v %v", got, err)
	}
	for _, cut := range []int{1, len(raw) / 2, len(raw) - 1} {
		if _, err := decodeMempool(bufio.NewReader(bytes.NewReader(raw[:cut])), "native"); err == nil {
			t.Fatalf("truncated page at %d accepted", cut)
		}
	}
}

func TestStatsMempoolFromUnconfirmedTxs(t *testing.T) {
	var reads int
	node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chronik/unconfirmed-txs" || r.Header.Get("Accept") != "application/x-protobuf" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		reads++
		writeProto(w, &chronikpb.TxHistoryPage{NumPages: 1, NumTxs: 2, Txs: []*chronikpb.Tx{{Size: 200}, {Size: 300}}})
	}))
	defer node.Close()
	origin, _ := url.Parse(node.URL)
	p := &chronikProxy{origin: origin, client: node.Client(), mountPrefix: "/chronik", gate: newNativeReadGate(1), pinned: true}
	now := time.Unix(1797886200, 0)
	m := &mempoolReader{read: p.readMempool, now: func() time.Time { return now }}
	want := map[string]any{"tx_count": "2", "bytes": "500", "min_fee_per_kb_atoms": nil}
	for range 2 {
		got, ok := m.stats(context.Background())
		if !ok || !reflect.DeepEqual(got, want) {
			t.Fatalf("mempool %v %v", got, ok)
		}
	}
	if reads != 1 {
		t.Fatalf("a fresh reading must be reused, node read %d times", reads)
	}
	now = now.Add(mempoolCacheFor)
	if _, ok := m.stats(context.Background()); !ok || reads != 2 {
		t.Fatalf("an old reading must be refreshed, node read %d times", reads)
	}
	served, busy := node.Config.Handler, true
	node.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if busy {
			busy = false
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		served.ServeHTTP(w, r)
	})
	now = now.Add(mempoolCacheFor)
	if got, ok := m.stats(context.Background()); !ok || !reflect.DeepEqual(got, want) {
		t.Fatalf("a busy node must be asked again, got %v %v", got, ok)
	}
	node.Config.Handler = http.NotFoundHandler()
	now = now.Add(mempoolCacheFor)
	if got, ok := m.stats(context.Background()); ok || got != nil {
		t.Fatalf("an unavailable node must leave the figure null, got %v", got)
	}
}

func TestGenesisBlockTotalsAreNotReward(t *testing.T) {
	ids := map[int32]string{0: strings.Repeat("ab", 32), 7: strings.Repeat("cd", 32)}
	node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for height, id := range ids {
			if r.URL.Path == "/block/"+strconv.Itoa(int(height)) {
				writeProto(w, &chronikpb.Block{BlockInfo: &chronikpb.BlockInfo{
					Hash: mustHex(id), Height: height, SumInputSats: "0", SumCoinbaseOutputSats: "100000000",
					SumNormalOutputSats: "0", SumBurnedSats: "0",
				}})
				return
			}
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer node.Close()
	origin, _ := url.Parse(node.URL)
	p := &chronikProxy{origin: origin, client: node.Client(), nodeHashOrder: "native"}

	genesis := jsonObject{"block_id": ids[0], "height": "0"}
	p.addBlockTotals(context.Background(), genesis)
	want := jsonObject{"spent_atoms": "0", "reward_atoms": nil, "genesis_output_atoms": "100000000", "sent_atoms": "0", "burned_atoms": "0"}
	if !reflect.DeepEqual(genesis["totals"], want) {
		t.Fatalf("genesis totals %v", genesis["totals"])
	}
	block := jsonObject{"block_id": ids[7], "height": "7"}
	p.addBlockTotals(context.Background(), block)
	want = jsonObject{"spent_atoms": "0", "reward_atoms": "100000000", "sent_atoms": "0", "burned_atoms": "0"}
	if !reflect.DeepEqual(block["totals"], want) {
		t.Fatalf("block totals %v", block["totals"])
	}
}

// The node serves pinned reads one client at a time and answers 503 to the
// rest, so a page read that collides with another reader is asked again.
func TestPinnedReadRetriesWhileTheNodeIsBusy(t *testing.T) {
	for _, c := range []struct {
		name          string
		busy, after   int
		status, calls int
	}{
		{"brief collision", 2, http.StatusOK, http.StatusOK, 3},
		{"still busy", 9, http.StatusOK, http.StatusServiceUnavailable, 4},
		{"stale pin", 0, http.StatusConflict, http.StatusConflict, 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			calls := 0
			node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if calls++; calls <= c.busy {
					w.WriteHeader(http.StatusServiceUnavailable)
					return
				}
				w.WriteHeader(c.after)
			}))
			defer node.Close()
			origin, err := url.Parse(node.URL)
			if err != nil {
				t.Fatal(err)
			}
			p := &chronikProxy{origin: origin, client: node.Client(), gate: newNativeReadGate(1), pinned: true}
			got, err := p.readUpstream(context.Background(), "/blocks", "", http.MethodGet, nil)
			if err != nil || got.status != c.status || calls != c.calls {
				t.Fatalf("status %d after %d calls (%v), want %d after %d", got.status, calls, err, c.status, c.calls)
			}
		})
	}
}

func TestFailedMempoolReadIsShared(t *testing.T) {
	now, reads := time.Unix(1797886200, 0), 0
	failure := errSourceBusy
	m := &mempoolReader{now: func() time.Time { return now }, read: func(ctx context.Context) (*mempoolReading, error) {
		reads++
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return &mempoolReading{count: 1}, failure
	}}
	for range 5 {
		if got, ok := m.stats(context.Background()); ok {
			t.Fatalf("a failed read returned %v", got)
		}
	}
	if reads != 1 {
		t.Fatalf("a failing node was asked %d times", reads)
	}
	now, failure = now.Add(mempoolCacheFor), nil
	left, leave := context.WithCancel(context.Background())
	leave()
	m.stats(left)
	if _, ok := m.stats(context.Background()); !ok || reads != 2 {
		t.Fatalf("a visitor who leaves must not end the shared read (%d reads)", reads)
	}
}
