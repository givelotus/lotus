package main

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
)

func TestLiveFeedSharedUpstreamAndKillSwitch(t *testing.T) {
	order := "reverse-native"
	id, header, coinbase := testBindingAndHeader(t)
	fixture := makeSyntheticChronik(t, id, header, coinbase, order)
	defer fixture.Close()

	txidWire := "11" + strings.Repeat("22", 30) + "33"
	txidDisplay := convertNodeHash(txidWire, order)
	blockWire := "aa" + strings.Repeat("bb", 30) + "cc"

	var wsSessions atomic.Int32
	sendCh := make(chan []byte, 8)
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/tx/"+txidDisplay {
			tx := &chronikpb.Tx{
				Txid:   mustHex(txidWire),
				Size:   220,
				Inputs: []*chronikpb.TxInput{{Sats: 5_000_000}},
				Outputs: []*chronikpb.TxOutput{{
					Sats:      4_990_000,
					Token:     &chronikpb.Token{},
					StateRoot: make([]byte, 32),
				}},
			}
			raw, _ := proto.Marshal(tx)
			w.Header().Set("Content-Type", "application/x-protobuf")
			_, _ = w.Write(raw)
			return
		}
		if r.URL.Path != "/ws" {
			fixture.Config.Handler.ServeHTTP(w, r)
			return
		}
		upgrader := websocket.Upgrader{}
		socket, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer socket.Close()
		wsSessions.Add(1)
		for range 2 {
			if _, _, err := socket.ReadMessage(); err != nil {
				return
			}
		}
		for payload := range sendCh {
			if socket.WriteMessage(websocket.BinaryMessage, payload) != nil {
				return
			}
		}
	}))
	defer func() {
		close(sendCh)
		source.Close()
	}()

	origin, _ := url.Parse(source.URL)
	memFS := fstest.MapFS{
		"index.html": {Data: []byte(`<body data-watch-scope="" data-watch-hrp="" data-watch-branch-domain="" data-hash-order="" data-daily-stats="" data-live-traffic=""><div aria-label="Network" hidden></div><p>LOTUS EXPLORER</p><form id="connect"></form></body>`)},
	}

	// 1. Disabled mode -> 404 on /live-events and data-live-traffic="0"
	disabledCfg := webConfig{
		pinned:         true,
		chronikOrigin:  origin,
		binding:        id.Binding,
		checkpointWire: id.BlockOne,
		nodeHashOrder:  order,
		networkLabel:   "LOTUS",
		liveTraffic:    false,
	}
	disabledSrv := httptest.NewServer(newExplorerHandler(disabledCfg, memFS, nil))
	defer disabledSrv.Close()

	resp, err := http.Get(disabledSrv.URL + "/api/v1/explorer/live-events")
	if err != nil {
		t.Fatalf("GET disabled live-events: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 when disabled, got %d", resp.StatusCode)
	}
	indexResp, err := http.Get(disabledSrv.URL + "/live")
	if err != nil {
		t.Fatalf("GET /live: %v", err)
	}
	defer indexResp.Body.Close()
	buf := make([]byte, 1024)
	n, _ := indexResp.Body.Read(buf)
	if !strings.Contains(string(buf[:n]), `data-live-traffic="0"`) {
		t.Fatalf("expected data-live-traffic=\"0\" in index.html, got %s", string(buf[:n]))
	}

	// 2. Enabled mode -> shares ONE upstream WS across 2 SSE clients, relays tx + tx_meta + block
	enabledCfg := disabledCfg
	enabledCfg.liveTraffic = true
	enabledSrv := httptest.NewServer(newExplorerHandler(enabledCfg, memFS, nil))
	defer enabledSrv.Close()

	// Cross-site rejected
	crossReq, _ := http.NewRequest(http.MethodGet, enabledSrv.URL+"/api/v1/explorer/live-events", nil)
	crossReq.Header.Set("Sec-Fetch-Site", "cross-site")
	crossResp, err := http.DefaultClient.Do(crossReq)
	if err != nil {
		t.Fatalf("cross-site request: %v", err)
	}
	crossResp.Body.Close()
	if crossResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on cross-site, got %d", crossResp.StatusCode)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	openClient := func() (*http.Response, *bufio.Scanner) {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, enabledSrv.URL+"/api/v1/explorer/live-events", nil)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("open SSE client: %v", err)
		}
		if r.StatusCode != http.StatusOK {
			t.Fatalf("expected 200 SSE, got %d", r.StatusCode)
		}
		return r, bufio.NewScanner(r.Body)
	}

	r1, s1 := openClient()
	defer r1.Body.Close()
	r2, s2 := openClient()
	defer r2.Body.Close()

	if wsSessions.Load() != 1 {
		t.Fatalf("expected 1 shared upstream WS session, got %d", wsSessions.Load())
	}

	// Emit tx added + block connected
	txMsg, _ := proto.Marshal(&chronikpb.WsMsg{
		MsgType: &chronikpb.WsMsg_Tx{Tx: &chronikpb.MsgTx{
			MsgType: chronikpb.TxMsgType_TX_ADDED_TO_MEMPOOL,
			Txid:    mustHex(txidWire),
		}},
	})
	blkMsg, _ := proto.Marshal(&chronikpb.WsMsg{
		MsgType: &chronikpb.WsMsg_Block{Block: &chronikpb.MsgBlock{
			MsgType:        chronikpb.BlockMsgType_BLK_CONNECTED,
			BlockHash:      mustHex(blockWire),
			BlockHeight:    100,
			BlockTimestamp: 1700000100,
		}},
	})
	sendCh <- txMsg
	sendCh <- blkMsg

	readUntil := func(sc *bufio.Scanner, want ...string) {
		found := make(map[string]bool)
		for sc.Scan() {
			line := sc.Text()
			for _, w := range want {
				if strings.Contains(line, w) {
					found[w] = true
				}
			}
			if len(found) == len(want) {
				return
			}
		}
		t.Fatalf("did not receive all expected SSE markers %v (got %v)", want, found)
	}
	readUntil(s1, "event: snapshot", "event: tx", "event: tx_meta", "event: block")
	readUntil(s2, "event: snapshot", "event: tx", "event: block")
}
