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

func TestCountMempoolPage(t *testing.T) {
	page := &chronikpb.TxHistoryPage{NumPages: 1, NumTxs: 3, Txs: []*chronikpb.Tx{
		{Txid: bytes.Repeat([]byte{1}, 32), Size: 225, Inputs: []*chronikpb.TxInput{{InputScript: bytes.Repeat([]byte{9}, 300)}}},
		{Txid: bytes.Repeat([]byte{2}, 32), Size: 1000, TimeFirstSeen: 1797886200},
		{Txid: bytes.Repeat([]byte{3}, 32), Size: 70000},
	}}
	raw, err := proto.Marshal(page)
	if err != nil {
		t.Fatal(err)
	}
	count, size, err := countMempool(bufio.NewReader(bytes.NewReader(raw)))
	if err != nil || count != 3 || size != 71225 {
		t.Fatalf("count %d size %d err %v", count, size, err)
	}
	if count, size, err := countMempool(bufio.NewReader(bytes.NewReader(nil))); err != nil || count != 0 || size != 0 {
		t.Fatalf("empty mempool: %d %d %v", count, size, err)
	}
	for _, cut := range []int{1, len(raw) / 2, len(raw) - 1} {
		if _, _, err := countMempool(bufio.NewReader(bytes.NewReader(raw[:cut]))); err == nil {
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
