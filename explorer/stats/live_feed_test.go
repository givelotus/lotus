package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"testing/synctest"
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

// liveNode is a Chronik node with a mempool the test controls.
type liveNode struct {
	*httptest.Server
	mu           sync.Mutex
	waiting      []*chronikpb.Tx
	down         bool
	mempoolReads int
	statusReads  int
	dials        int
	slow         time.Duration // how long a mempool read takes
	proxy        *chronikProxy
	send         chan *chronikpb.WsMsg
}

func newLiveNode(t *testing.T, waiting ...*chronikpb.Tx) (*liveNode, *httptest.Server) {
	t.Helper()
	const order = "native"
	id, header, coinbase := testBindingAndHeader(t)
	fixture := makeSyntheticChronik(t, id, header, coinbase, order)
	t.Cleanup(fixture.Close)
	n := &liveNode{waiting: waiting, send: make(chan *chronikpb.WsMsg, 512)}
	n.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/unconfirmed-txs":
			n.mu.Lock()
			n.mempoolReads++
			page, down, slow := &chronikpb.TxHistoryPage{Txs: n.waiting}, n.down, n.slow
			n.mu.Unlock()
			if down {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			time.Sleep(slow)
			writeProto(w, page)
		case "/ws":
			n.mu.Lock()
			n.dials++
			n.mu.Unlock()
			socket, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer socket.Close()
			for range 2 {
				if _, _, err := socket.ReadMessage(); err != nil {
					return
				}
			}
			for {
				select {
				case <-t.Context().Done():
					return
				case msg := <-n.send:
					raw, _ := proto.Marshal(msg)
					if socket.WriteMessage(websocket.BinaryMessage, raw) != nil {
						return
					}
				}
			}
		default:
			if r.URL.Path == "/status" {
				n.mu.Lock()
				n.statusReads++
				n.mu.Unlock()
			}
			fixture.Config.Handler.ServeHTTP(w, r)
		}
	}))
	origin, _ := url.Parse(n.URL)
	n.proxy = newChronikProxy(webConfig{
		pinned: true, chronikOrigin: origin, binding: id.Binding, checkpointWire: id.BlockOne,
		nodeHashOrder: order, networkLabel: "LOTUS", liveTraffic: true,
	}, nil)
	explorer := httptest.NewServer(http.HandlerFunc(n.proxy.serveLiveFeed))
	t.Cleanup(explorer.Close)
	return n, explorer
}

func liveTxID(n int) []byte { return binary.BigEndian.AppendUint64(make([]byte, 24), uint64(n)) }

func waitingTx(n int, status chronikpb.TxStatus) *chronikpb.Tx {
	return &chronikpb.Tx{Txid: liveTxID(n), Size: 694, TxStatus: status, TimeFirstSeen: int64(n),
		Inputs: []*chronikpb.TxInput{{Sats: 3000}}, Outputs: []*chronikpb.TxOutput{{Sats: 2000}}}
}

func liveTxMsg(kind chronikpb.TxMsgType, n int) *chronikpb.WsMsg {
	return &chronikpb.WsMsg{MsgType: &chronikpb.WsMsg_Tx{Tx: &chronikpb.MsgTx{MsgType: kind, Txid: liveTxID(n)}}}
}

// openLive opens the stream and returns a reader of the next frame of a kind.
func openLive(t *testing.T, explorer string) (next func(event string, out any), leave func()) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, explorer+"/api/v1/explorer/live-events", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("open live stream: %v %v", resp, err)
	}
	lines := bufio.NewScanner(resp.Body)
	lines.Buffer(nil, 1<<20)
	leave = func() { cancel(); resp.Body.Close() }
	t.Cleanup(leave)
	return func(event string, out any) {
		t.Helper()
		for lines.Scan() {
			if lines.Text() != "event: "+event {
				continue
			}
			lines.Scan()
			if err := json.Unmarshal([]byte(strings.TrimPrefix(lines.Text(), "data: ")), out); err != nil {
				t.Fatal(err)
			}
			return
		}
		t.Fatalf("stream ended before %q: %v", event, lines.Err())
	}, leave
}

func TestLiveFeedShowsWhatIsAlreadyWaiting(t *testing.T) {
	node, explorer := newLiveNode(t,
		waitingTx(1, chronikpb.TxStatus_TX_STATUS_FROZEN), waitingTx(2, chronikpb.TxStatus_TX_STATUS_UNCONFIRMED))
	id := func(n int) string { return hex.EncodeToString(liveTxID(n)) }

	var next func(string, any)
	// A visitor who reconnects gets the same list, without another node read.
	for range 3 {
		var leave func()
		next, leave = openLive(t, explorer.URL)
		var snap liveSnapshot
		var waiting liveWaiting
		next("snapshot", &snap)
		next("waiting", &waiting)
		if snap.Mempool == nil || *snap.Mempool != (liveMempool{2, 1388}) {
			t.Fatalf("mempool %+v", snap.Mempool)
		}
		if len(waiting.Txs) != 2 || waiting.Txs[0].TxID != id(2) || waiting.Txs[0].TxStatus != "unconfirmed" ||
			waiting.Txs[1].TxID != id(1) || waiting.Txs[1].TxStatus != "frozen" || waiting.Txs[1].TotalOutputAtoms != "2000" {
			t.Fatalf("waiting %+v", waiting)
		}
		defer leave()
	}
	if node.mempoolReads != 1 {
		t.Fatalf("one reading must serve every visitor, node read %d times", node.mempoolReads)
	}

	// One is mined, one stays, one arrives and is dropped.
	node.send <- &chronikpb.WsMsg{MsgType: &chronikpb.WsMsg_Block{Block: &chronikpb.MsgBlock{
		MsgType: chronikpb.BlockMsgType_BLK_CONNECTED, BlockHash: liveTxID(100), BlockHeight: 100}}}
	node.send <- liveTxMsg(chronikpb.TxMsgType_TX_CONFIRMED, 99) // the block reward
	node.send <- liveTxMsg(chronikpb.TxMsgType_TX_CONFIRMED, 1)
	node.send <- liveTxMsg(chronikpb.TxMsgType_TX_ADDED_TO_MEMPOOL, 3)
	node.send <- liveTxMsg(chronikpb.TxMsgType_TX_REMOVED_FROM_MEMPOOL, 3)
	var ev liveTxEvent
	if next("tx", &ev); ev.Type != "added" || ev.TxID != id(3) || ev.Mempool.TxCount != 2 {
		t.Fatalf("added %+v %+v", ev, ev.Mempool)
	}
	if next("tx", &ev); ev.Type != "removed" || ev.Mempool.TxCount != 1 {
		t.Fatalf("removed %+v %+v", ev, ev.Mempool)
	}
	var mined liveMined
	if next("mined", &mined); len(mined.TxIDs) != 1 || mined.TxIDs[0] != id(1) || *mined.Mempool != (liveMempool{1, 694}) {
		t.Fatalf("mined %+v %+v", mined, mined.Mempool)
	}
	later, _ := openLive(t, explorer.URL)
	var waiting liveWaiting
	if later("waiting", &waiting); len(waiting.Txs) != 1 || waiting.Txs[0].TxID != id(2) {
		t.Fatalf("after the block %+v", waiting)
	}
}

func TestHomeAndLiveShareOneMempoolReading(t *testing.T) {
	origin, _ := url.Parse("http://127.0.0.1:1")
	p := newChronikProxy(webConfig{pinned: true, chronikOrigin: origin, liveTraffic: true}, nil)
	if p.mempool == nil || p.oracle.mempool != p.mempool || p.liveHub.proxy.mempool != p.mempool {
		t.Fatal("/stats and /live must read the mempool through the same reader")
	}
}

func TestLiveFeedBusyMempool(t *testing.T) {
	txs := make([]*chronikpb.Tx, 4312)
	for i := range txs {
		txs[i] = waitingTx(i, chronikpb.TxStatus_TX_STATUS_UNCONFIRMED)
	}
	node, explorer := newLiveNode(t, txs...)
	next, _ := openLive(t, explorer.URL)
	var snap liveSnapshot
	var waiting liveWaiting
	next("snapshot", &snap)
	next("waiting", &waiting)
	if snap.Mempool.TxCount != 4312 || len(waiting.Txs) != mempoolNewest ||
		waiting.Txs[0].TxID != hex.EncodeToString(liveTxID(4311)) || waiting.Txs[249].TxID != hex.EncodeToString(liveTxID(4062)) {
		t.Fatalf("%d waiting, %d listed", snap.Mempool.TxCount, len(waiting.Txs))
	}
	// A block takes all that are listed: older ones take their place.
	node.mu.Lock()
	node.waiting = txs[:4000]
	node.mu.Unlock()
	for i := 4000; i < 4312; i++ {
		node.send <- liveTxMsg(chronikpb.TxMsgType_TX_CONFIRMED, i)
	}
	var mined liveMined
	if next("mined", &mined); len(mined.TxIDs) != mempoolNewest {
		t.Fatalf("%d mined", len(mined.TxIDs))
	}
	next("stats", &snap)
	next("waiting", &waiting)
	if snap.Mempool.TxCount != 4000 || len(waiting.Txs) != mempoolNewest || waiting.Txs[0].TxID != hex.EncodeToString(liveTxID(3999)) || node.mempoolReads != 2 {
		t.Fatalf("after the block: %d waiting, %d listed, %d reads", snap.Mempool.TxCount, len(waiting.Txs), node.mempoolReads)
	}
}

func TestLiveFeedMempoolUnavailable(t *testing.T) {
	node, explorer := newLiveNode(t)
	node.down = true
	next, _ := openLive(t, explorer.URL)
	snap := liveSnapshot{Mempool: &liveMempool{}}
	if next("snapshot", &snap); snap.Mempool != nil {
		t.Fatalf("an unread mempool must be null, got %+v", snap.Mempool)
	}
}

// Events that arrive while the node builds its reply are newer than the reply.
func TestLiveFeedEventsDuringMempoolRead(t *testing.T) {
	var h *liveFeedHub
	reads := 0
	h = newLiveFeedHub(&chronikProxy{nodeHashOrder: "native", mempool: &mempoolReader{now: time.Now, read: func(context.Context) (*mempoolReading, error) {
		reads++
		for _, msg := range []*chronikpb.WsMsg{
			liveTxMsg(chronikpb.TxMsgType_TX_ADDED_TO_MEMPOOL, 2), // already in the reply
			liveTxMsg(chronikpb.TxMsgType_TX_ADDED_TO_MEMPOOL, 3),
			liveTxMsg(chronikpb.TxMsgType_TX_CONFIRMED, 1),
		} {
			h.handleMessage(context.Background(), msg)
		}
		return &mempoolReading{count: 2, size: 1388, newest: []liveTxMeta{
			{TxID: hex.EncodeToString(liveTxID(1)), Size: 694}, {TxID: hex.EncodeToString(liveTxID(2)), Size: 694}}}, nil
	}}})
	h.refreshMempool(context.Background(), time.Time{})
	if len(h.waiting) != 2 || h.waiting[0].TxID != hex.EncodeToString(liveTxID(2)) || h.waiting[1].TxID != hex.EncodeToString(liveTxID(3)) || h.mempool.TxCount != 2 {
		t.Fatalf("waiting %+v count %+v", h.waiting, h.mempool)
	}
	// Applying the same reading again must not undo newer events.
	h.handleMessage(context.Background(), liveTxMsg(chronikpb.TxMsgType_TX_REMOVED_FROM_MEMPOOL, 2))
	h.refreshMempool(context.Background(), time.Time{})
	if len(h.waiting) != 1 || h.mempool.TxCount != 1 || reads != 1 {
		t.Fatalf("waiting %+v count %+v reads %d", h.waiting, h.mempool, reads)
	}
	// A reading that ends after the feed was torn down leaves nothing behind.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	h.teardownUpstreamLocked(false, false)
	h.refreshMempool(ctx, time.Time{})
	if h.mempool != nil || h.waiting != nil {
		t.Fatalf("torn down, yet waiting %+v count %+v", h.waiting, h.mempool)
	}
}

// Everyone who arrives while the feed is starting shares one connect and gets
// the first reading.
func TestLiveFeedSharesOneConnect(t *testing.T) {
	node, explorer := newLiveNode(t, waitingTx(1, chronikpb.TxStatus_TX_STATUS_UNCONFIRMED))
	node.slow = 300 * time.Millisecond
	snaps := make([]liveSnapshot, 40)
	var visitors sync.WaitGroup
	for i := range snaps {
		visitors.Go(func() {
			resp, err := http.Get(explorer.URL)
			if err != nil {
				return
			}
			defer resp.Body.Close()
			for lines := bufio.NewScanner(resp.Body); lines.Scan(); {
				if data, ok := strings.CutPrefix(lines.Text(), "data: "); ok {
					_ = json.Unmarshal([]byte(data), &snaps[i])
					return
				}
			}
		})
	}
	visitors.Wait()
	for i, snap := range snaps {
		if snap.Mempool == nil || snap.Mempool.TxCount != 1 {
			t.Errorf("visitor %d got mempool %+v", i, snap.Mempool)
		}
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	// One connect checks /status before and after it subscribes.
	if node.dials != 1 || node.statusReads != 2 || node.mempoolReads != 1 {
		t.Fatalf("%d dials, %d status reads, %d mempool reads", node.dials, node.statusReads, node.mempoolReads)
	}
}

func TestLiveFeedConnectOutlivesItsFirstVisitor(t *testing.T) {
	node, explorer := newLiveNode(t, waitingTx(1, chronikpb.TxStatus_TX_STATUS_UNCONFIRMED))
	node.slow = 300 * time.Millisecond
	first, leave := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer leave()
	req, _ := http.NewRequestWithContext(first, http.MethodGet, explorer.URL, nil)
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
		t.Fatal("the stream opened before the first reading")
	}
	next, _ := openLive(t, explorer.URL)
	var snap liveSnapshot
	next("snapshot", &snap)
	node.mu.Lock()
	defer node.mu.Unlock()
	if snap.Mempool == nil || snap.Mempool.TxCount != 1 || node.dials != 1 || node.mempoolReads != 1 {
		t.Fatalf("mempool %+v, %d dials, %d mempool reads", snap.Mempool, node.dials, node.mempoolReads)
	}
}

// Nobody told us about a transaction mined between an earlier reading (made
// for the home page) and the subscription.
func TestLiveFeedReadsTheMempoolAfterSubscribing(t *testing.T) {
	node, explorer := newLiveNode(t, waitingTx(1, chronikpb.TxStatus_TX_STATUS_UNCONFIRMED))
	if stats, ok := node.proxy.mempool.stats(t.Context()); !ok || stats["tx_count"] != "1" {
		t.Fatalf("home %v", stats)
	}
	node.mu.Lock()
	node.waiting = nil
	node.mu.Unlock()
	next, _ := openLive(t, explorer.URL)
	var snap liveSnapshot
	var waiting liveWaiting
	next("snapshot", &snap)
	next("waiting", &waiting)
	if snap.Mempool.TxCount != 0 || len(waiting.Txs) != 0 {
		t.Fatalf("a mined transaction is still listed: %+v %+v", snap.Mempool, waiting)
	}
}

// The visitor who started the connect left before it was done, and nobody else
// came: the feed must not go on reading the node for no one.
func TestLiveFeedStopsWhenNobodyIsLeft(t *testing.T) {
	node, explorer := newLiveNode(t)
	node.slow = 200 * time.Millisecond
	ctx, leave := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer leave()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, explorer.URL, nil)
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
		t.Fatal("the stream opened before the first reading")
	}
	h := node.proxy.liveHub
	if !h.ensureUpstream(t.Context()) {
		t.Fatal("the connect did not finish")
	}
	h.mu.Lock()
	timer := h.idleTimer
	h.mu.Unlock()
	if timer == nil {
		t.Fatal("the feed runs with no visitor and will not stop")
	}
	timer.Reset(0)
	time.Sleep(100 * time.Millisecond)
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.upstreamActive {
		t.Fatal("the feed did not stop")
	}
}

// The reader of a stream that was shut down must not shut down the next one.
func TestLiveFeedOldReaderLeavesTheNextConnectAlone(t *testing.T) {
	node, _ := newLiveNode(t)
	h := node.proxy.liveHub
	if !h.ensureUpstream(t.Context()) {
		t.Fatal("no first connect")
	}
	h.mu.Lock()
	h.teardownUpstreamLocked(false, false)
	time.Sleep(100 * time.Millisecond) // The old reader fails and waits for the lock.
	h.upstreamActive, h.upstreamCancel = true, func() {}
	h.mu.Unlock()
	time.Sleep(100 * time.Millisecond)
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.upstreamActive {
		t.Fatal("the old reader shut down the next connect")
	}
}

func TestLiveFeedDoesNotWaitForAHangingMempoolRead(t *testing.T) {
	node, explorer := newLiveNode(t)
	node.slow = liveMempoolWait + 2*time.Second
	started := time.Now()
	next, _ := openLive(t, explorer.URL)
	snap := liveSnapshot{Mempool: &liveMempool{}}
	next("snapshot", &snap)
	if waited := time.Since(started); waited > liveMempoolWait+time.Second || snap.Mempool != nil || snap.Height == nil {
		t.Fatalf("waited %v, snapshot %+v", waited, snap)
	}
	// The read goes on, and its result is sent when it is there.
	if next("stats", &snap); snap.Mempool == nil || time.Since(started) > node.slow+time.Second || node.mempoolReads != 1 {
		t.Fatalf("after %v: %+v, %d reads", time.Since(started), snap.Mempool, node.mempoolReads)
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// A mempool that takes 7 seconds to read, for 5 minutes: the count stays, the
// stream stays open and every other page can still read the node.
func TestLiveFeedWithSlowMempoolReads(t *testing.T) {
	id, header, coinbase := testBindingAndHeader(t)
	fixture := makeSyntheticChronik(t, id, header, coinbase, "native")
	t.Cleanup(fixture.Close)
	synctest.Test(t, func(t *testing.T) {
		origin, _ := url.Parse("http://node.test")
		p := newChronikProxy(webConfig{pinned: true, chronikOrigin: origin, binding: id.Binding,
			checkpointWire: id.BlockOne, nodeHashOrder: "native", liveTraffic: true}, nil)
		var reading, overlapping atomic.Int32
		p.client.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
			w := httptest.NewRecorder()
			if r.URL.Path != "/unconfirmed-txs" {
				fixture.Config.Handler.ServeHTTP(w, r)
				return w.Result(), nil
			}
			if reading.Add(1) > 1 {
				overlapping.Add(1)
			}
			defer reading.Add(-1)
			select {
			case <-r.Context().Done():
				return nil, r.Context().Err()
			case <-time.After(7 * time.Second):
			}
			writeProto(w, &chronikpb.TxHistoryPage{Txs: []*chronikpb.Tx{waitingTx(1, chronikpb.TxStatus_TX_STATUS_UNCONFIRMED)}})
			return w.Result(), nil
		})

		ctx, cancel := context.WithCancel(t.Context())
		defer func() {
			cancel()
			time.Sleep(proxyRequestDeadline) // Let the last read end.
		}()
		h, visitor := p.liveHub, &liveClient{ch: make(chan string, liveClientQueueSize)}
		h.refreshMempool(ctx, time.Time{})
		node, ok := p.ready(ctx)
		if !ok {
			t.Fatal("the node is not ready")
		}
		h.upstreamActive, h.upstreamCancel, h.upstreamEpoch = true, cancel, node.state.Epoch
		h.clients[visitor] = struct{}{}
		go h.keepFresh(ctx)

		// Meanwhile the home page asks for the count, and some give up early.
		go func() {
			for ctx.Err() == nil {
				hurry, giveUp := context.WithTimeout(ctx, 3*time.Second)
				p.mempool.stats(hurry)
				giveUp()
				time.Sleep(time.Second)
			}
		}()
		pageFailures := 0
		go func() {
			for ctx.Err() == nil {
				if _, ok := p.ready(ctx); !ok && ctx.Err() == nil {
					pageFailures++
				}
				time.Sleep(time.Second)
			}
		}()

		counts, checks := 0, 0
		for end := time.After(5 * time.Minute); ; {
			select {
			case frame, open := <-visitor.ch:
				if !open {
					t.Fatalf("the stream closed after %d counts and %d checks", counts, checks)
				}
				if strings.HasPrefix(frame, "event: stats") {
					if counts++; !strings.Contains(frame, `"mempool":{"tx_count":1,`) {
						t.Fatalf("count %d is gone: %s", counts, frame)
					}
				} else {
					checks++
				}
				continue
			case <-end:
			}
			break
		}
		cancel()
		synctest.Wait()
		if counts < 15 || checks < 10 || pageFailures != 0 || overlapping.Load() != 0 {
			t.Fatalf("%d counts, %d checks, %d failed page reads, %d overlapping mempool reads", counts, checks, pageFailures, overlapping.Load())
		}
	})
}
