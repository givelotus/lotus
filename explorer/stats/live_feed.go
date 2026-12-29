package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
)

const (
	liveFeedPath            = "/live-events"
	liveMaxClients          = 64
	liveMaxStreamAge        = 4 * time.Minute
	liveIdleTeardown        = 5 * time.Second
	liveSnapshotInterval    = 12 * time.Second
	liveEpochCheckInterval  = 20 * time.Second
	liveBackoffInitial      = 2 * time.Second
	liveBackoffMax          = 30 * time.Second
	liveCircuitOpenDuration = 30 * time.Second
	liveMempoolWait         = 5 * time.Second
	liveMinedBatch          = time.Second
	liveMaxChanges          = 20_000
	liveMaxEventsPerSec     = 20
	liveMaxEnrichPerSec     = 2
	liveMaxEnrichLatency    = 400 * time.Millisecond
	liveEnrichMaxTPS        = 10.0
	liveLRUCap              = 256
	liveClientQueueSize     = 32
)

type liveSnapshot struct {
	Height       *string      `json:"height"`
	BlockID      *string      `json:"block_id"`
	BlockTime    *int64       `json:"block_time"`
	Mempool      *liveMempool `json:"mempool"` // null: the node's mempool could not be read
	TPS10s       float64      `json:"tps_10s"`
	Sampled      bool         `json:"sampled"`
	ServerTimeMs int64        `json:"server_time_ms"`
}

// liveMempool counts every waiting transaction, shown on the page or not.
type liveMempool struct {
	TxCount uint64 `json:"tx_count"`
	Bytes   uint64 `json:"bytes"`
}

// liveWaiting is the newest mempoolNewest waiting transactions, newest first.
// It replaces what the page shows.
type liveWaiting struct {
	Txs []liveTxMeta `json:"txs"`
}

type liveMined struct {
	TxIDs   []string     `json:"txids"`
	Mempool *liveMempool `json:"mempool"`
}

type liveTxEvent struct {
	Kind   string `json:"kind"`
	Type   string `json:"type"`
	TxID   string `json:"txid"`
	Status string `json:"status,omitempty"`
	// The count once this event is applied.
	Mempool *liveMempool `json:"mempool"`
}

// liveChange is a transaction event, kept so that one that arrived while the
// mempool was being read is not undone by that reading.
type liveChange struct {
	at time.Time
	ev liveTxEvent
}

type liveBlockEvent struct {
	Kind      string  `json:"kind"`
	Type      string  `json:"type"`
	BlockID   *string `json:"block_id"`
	Height    string  `json:"height"`
	Timestamp int64   `json:"timestamp,omitempty"`
}

type liveTxMeta struct {
	TxID             string  `json:"txid"`
	TotalOutputAtoms string  `json:"total_output_atoms"`
	FeeAtoms         *string `json:"fee_atoms"`
	Size             uint32  `json:"size"`
	HasToken         bool    `json:"has_token"`
	HasCovenant      bool    `json:"has_covenant"`
	IsCoinbase       bool    `json:"is_coinbase"`
	TxStatus         string  `json:"tx_status"`
}

type liveClient struct {
	ch     chan string
	closed bool
}

type tpsBucket struct {
	sec   int64
	count int
}

type liveFeedHub struct {
	proxy *chronikProxy

	mu                   sync.Mutex
	clients              map[*liveClient]struct{}
	upstreamCancel       context.CancelFunc
	upstreamEpoch        string
	upstreamActive       bool
	connecting           chan struct{} // closed when the connect in progress ends
	idleTimer            *time.Timer
	backoff              time.Duration
	nextAllowedConnectAt time.Time

	tpsBuckets         [60]tpsBucket
	cachedSnapshot     *liveSnapshot
	mempool            *liveMempool // nil while unknown
	waiting            []liveTxMeta // newest last, at most mempoolNewest
	changes            []liveChange
	mined              []string // waiting transactions confirmed, not yet announced
	reread             chan time.Time
	rateSec            int64
	sentThisSec        int
	sampledThisSec     bool
	enrichSec          int64
	enrichCountThisSec int
	enrichInFlight     int
	circuitOpenUntil   time.Time
	enrichCache        map[string]liveTxMeta
	enrichOrder        []string
}

func newLiveFeedHub(proxy *chronikProxy) *liveFeedHub {
	return &liveFeedHub{
		proxy:       proxy,
		clients:     make(map[*liveClient]struct{}),
		backoff:     liveBackoffInitial,
		enrichCache: make(map[string]liveTxMeta),
		reread:      make(chan time.Time, 1),
	}
}

func formatSSEFrame(eventName string, payload any) (string, bool) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", false
	}
	return "event: " + eventName + "\ndata: " + string(raw) + "\n\n", true
}

func (h *liveFeedHub) recordTxRateLocked(now time.Time) {
	sec := now.Unix()
	slot := &h.tpsBuckets[sec%60]
	if slot.sec != sec {
		slot.sec = sec
		slot.count = 0
	}
	slot.count++
}

func (h *liveFeedHub) rollingTPSLocked(now time.Time, windowSec int64) float64 {
	cur := now.Unix()
	total := 0
	for i := range h.tpsBuckets {
		s := h.tpsBuckets[i]
		if s.sec > cur-windowSec && s.sec <= cur {
			total += s.count
		}
	}
	return math.Round((float64(total)/float64(windowSec))*10) / 10
}

func (h *liveFeedHub) cachePutLocked(txid string, meta liveTxMeta) {
	if _, exists := h.enrichCache[txid]; !exists {
		h.enrichOrder = append(h.enrichOrder, txid)
	}
	h.enrichCache[txid] = meta
	for len(h.enrichCache) > liveLRUCap && len(h.enrichOrder) > 0 {
		oldest := h.enrichOrder[0]
		h.enrichOrder = h.enrichOrder[1:]
		delete(h.enrichCache, oldest)
	}
}

func (h *liveFeedHub) broadcastFrameLocked(frame string) {
	for c := range h.clients {
		select {
		case c.ch <- frame:
		default:
			// Drop slow consumers rather than buffering unboundedly.
			delete(h.clients, c)
			if !c.closed {
				c.closed = true
				close(c.ch)
			}
		}
	}
	if len(h.clients) == 0 {
		h.scheduleIdleTeardownLocked()
	}
}

func (h *liveFeedHub) scheduleIdleTeardownLocked() {
	if h.idleTimer != nil || len(h.clients) > 0 || !h.upstreamActive {
		return
	}
	h.idleTimer = time.AfterFunc(liveIdleTeardown, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.idleTimer = nil
		if len(h.clients) == 0 {
			h.teardownUpstreamLocked(false, false)
		}
	})
}

func (h *liveFeedHub) teardownUpstreamLocked(closeClients, applyBackoff bool) {
	if h.idleTimer != nil {
		h.idleTimer.Stop()
		h.idleTimer = nil
	}
	if h.upstreamCancel != nil {
		h.upstreamCancel()
		h.upstreamCancel = nil
	}
	h.upstreamActive = false
	h.upstreamEpoch = ""
	// Without the event stream the waiting list goes stale.
	h.mempool, h.waiting, h.changes, h.mined = nil, nil, nil, nil
	if applyBackoff {
		h.nextAllowedConnectAt = time.Now().Add(h.backoff)
		h.backoff *= 2
		if h.backoff > liveBackoffMax {
			h.backoff = liveBackoffMax
		}
	}
	if closeClients {
		for c := range h.clients {
			delete(h.clients, c)
			if !c.closed {
				c.closed = true
				close(c.ch)
			}
		}
	}
}

// changeLocked applies one transaction event to the waiting list and count.
// It reports whether the transaction is, or was, on the list.
func (h *liveFeedHub) changeLocked(ev liveTxEvent) bool {
	i := slices.IndexFunc(h.waiting, func(tx liveTxMeta) bool { return tx.TxID == ev.TxID })
	switch ev.Type {
	case "added":
		if i >= 0 {
			return true
		}
		h.waiting = append(h.waiting, liveTxMeta{TxID: ev.TxID, TxStatus: "unconfirmed"})
		if len(h.waiting) > mempoolNewest {
			h.waiting = slices.Delete(h.waiting, 0, 1)
		}
		if h.mempool != nil {
			h.mempool.TxCount++
		}
		return true
	case "status":
		if i >= 0 {
			h.waiting[i].TxStatus = ev.Status
		}
		return i >= 0
	}
	if i >= 0 {
		size := uint64(h.waiting[i].Size)
		h.waiting = slices.Delete(h.waiting, i, i+1)
		if h.mempool != nil {
			h.mempool.TxCount--
			h.mempool.Bytes -= min(size, h.mempool.Bytes)
		}
	} else if ev.Type == "removed" && h.mempool != nil && h.mempool.TxCount > uint64(len(h.waiting)) {
		h.mempool.TxCount-- // One of those not listed.
	}
	return i >= 0
}

// mempoolLocked copies the count for a frame.
func (h *liveFeedHub) mempoolLocked() *liveMempool {
	if h.mempool == nil {
		return nil
	}
	cp := *h.mempool
	return &cp
}

// refreshMempool replaces the waiting list with the shared mempool reading,
// then applies the events that arrived since that reading began.
func (h *liveFeedHub) refreshMempool(ctx context.Context, notBefore time.Time) {
	// A hanging read is not waited for: it goes on, and the next refresh uses it.
	waitCtx, cancel := context.WithTimeout(ctx, liveMempoolWait)
	defer cancel()
	type result struct {
		reading *mempoolReading
		err     error
	}
	done := make(chan result, 1)
	go func() {
		reading, err := h.proxy.mempool.reading(waitCtx, notBefore)
		done <- result{reading, err}
	}()
	var got result
	select {
	case got = <-done:
	case <-waitCtx.Done():
		got.err = waitCtx.Err()
	}
	reading, err := got.reading, got.err
	h.mu.Lock()
	defer h.mu.Unlock()
	if ctx.Err() != nil {
		return // Torn down meanwhile.
	}
	if err != nil {
		h.mempool = nil
		return
	}
	h.mempool = &liveMempool{TxCount: reading.count, Bytes: reading.size}
	h.waiting = slices.Clone(reading.newest[max(0, len(reading.newest)-mempoolNewest):])
	h.changes = slices.DeleteFunc(h.changes, func(c liveChange) bool { return c.at.Before(reading.startedAt) })
	for _, c := range h.changes {
		h.changeLocked(c.ev)
	}
}

func (h *liveFeedHub) refreshTip(ctx context.Context) {
	snapCtx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()
	status, reply, err := h.proxy.readChronik(snapCtx, "/blocks", "page_size=1", http.MethodGet, nil)
	if err != nil || status != http.StatusOK || reply.body == nil {
		return
	}
	data, _ := reply.body["data"].(jsonObject)
	snap := &liveSnapshot{}
	if items, ok := data["items"].([]any); ok && len(items) > 0 {
		if tip, ok := items[0].(jsonObject); ok {
			if height, ok := tip["height"].(string); ok {
				snap.Height = &height
			}
			if bid, ok := tip["block_id"].(string); ok {
				snap.BlockID = &bid
			}
			if tStr, ok := tip["time"].(string); ok {
				if parsed, err := strconv.ParseInt(tStr, 10, 64); err == nil {
					snap.BlockTime = &parsed
				}
			}
		}
	}
	h.mu.Lock()
	h.cachedSnapshot = snap
	h.mu.Unlock()
}

// stateFramesLocked renders the whole state: tip and counts under eventName,
// then the waiting list. The list is left out while it is unknown.
func (h *liveFeedHub) stateFramesLocked(eventName string) string {
	snap := liveSnapshot{}
	if h.cachedSnapshot != nil {
		snap = *h.cachedSnapshot
	}
	now := time.Now()
	snap.Mempool = h.mempoolLocked()
	snap.TPS10s = h.rollingTPSLocked(now, 10)
	snap.Sampled = h.sampledThisSec
	snap.ServerTimeMs = now.UnixMilli()
	frames, _ := formatSSEFrame(eventName, snap)
	if h.mempool != nil {
		newestFirst := append([]liveTxMeta{}, h.waiting...)
		slices.Reverse(newestFirst)
		waiting, _ := formatSSEFrame("waiting", liveWaiting{Txs: newestFirst})
		frames += waiting
	}
	return frames
}

// announceMinedLocked sends the waiting transactions a block confirmed as one frame,
// however many there are.
func (h *liveFeedHub) announceMinedLocked() {
	if len(h.mined) == 0 {
		return
	}
	if frame, ok := formatSSEFrame("mined", liveMined{TxIDs: h.mined, Mempool: h.mempoolLocked()}); ok {
		h.broadcastFrameLocked(frame)
	}
	h.mined = nil
	// The block also confirmed transactions that were not listed, and older
	// ones may now take their place: only a new reading knows which.
	if h.mempool != nil && h.mempool.TxCount > uint64(len(h.waiting)) {
		select {
		case h.reread <- time.Now():
		default:
		}
	}
}

func summarizeTx(tx *chronikpb.Tx, order string) liveTxMeta {
	var totalIn, totalOut int64
	hasToken := len(tx.GetTokenEntries()) > 0
	hasCovenant := false
	for _, in := range tx.GetInputs() {
		if s := in.GetSats(); s > 0 {
			totalIn += s
		}
		if in.GetToken() != nil {
			hasToken = true
		}
	}
	for _, out := range tx.GetOutputs() {
		if s := out.GetSats(); s > 0 {
			totalOut += s
		}
		if out.GetToken() != nil {
			hasToken = true
		}
		if len(out.GetStateRoot()) > 0 {
			hasCovenant = true
		}
	}
	var feePtr *string
	if !tx.GetIsCoinbase() && totalIn >= totalOut {
		f := strconv.FormatInt(totalIn-totalOut, 10)
		feePtr = &f
	}
	statusStr := "unconfirmed"
	if tx.GetBlock() != nil {
		statusStr = "confirmed"
	} else if tx.GetTxStatus() == chronikpb.TxStatus_TX_STATUS_FROZEN {
		statusStr = "frozen"
	}
	return liveTxMeta{
		TxID:             formatHashBytes(tx.GetTxid(), order),
		TotalOutputAtoms: strconv.FormatInt(totalOut, 10),
		FeeAtoms:         feePtr,
		Size:             tx.GetSize(),
		HasToken:         hasToken,
		HasCovenant:      hasCovenant,
		IsCoinbase:       tx.GetIsCoinbase(),
		TxStatus:         statusStr,
	}
}

func (h *liveFeedHub) maybeEnrichTx(ctx context.Context, txid string) {
	h.mu.Lock()
	if len(h.clients) == 0 {
		h.mu.Unlock()
		return
	}
	if cached, ok := h.enrichCache[txid]; ok {
		if frame, ok := formatSSEFrame("tx_meta", cached); ok {
			h.broadcastFrameLocked(frame)
		}
		h.mu.Unlock()
		return
	}
	now := time.Now()
	if now.Before(h.circuitOpenUntil) || h.enrichInFlight >= 1 || h.rollingTPSLocked(now, 10) > liveEnrichMaxTPS {
		h.mu.Unlock()
		return
	}
	sec := now.Unix()
	if h.enrichSec != sec {
		h.enrichSec = sec
		h.enrichCountThisSec = 0
	}
	if h.enrichCountThisSec >= liveMaxEnrichPerSec {
		h.mu.Unlock()
		return
	}
	h.enrichCountThisSec++
	h.enrichInFlight++
	h.mu.Unlock()

	go func() {
		defer func() {
			h.mu.Lock()
			h.enrichInFlight--
			h.mu.Unlock()
		}()
		enrichCtx, cancel := context.WithTimeout(ctx, liveMaxEnrichLatency+200*time.Millisecond)
		defer cancel()
		started := time.Now()
		resp, err := h.proxy.readUpstream(enrichCtx, "/tx/"+txid, "", http.MethodGet, nil)
		elapsed := time.Since(started)
		if err != nil || elapsed > liveMaxEnrichLatency || resp.status >= 500 {
			h.mu.Lock()
			h.circuitOpenUntil = time.Now().Add(liveCircuitOpenDuration)
			h.mu.Unlock()
			return
		}
		if resp.status != http.StatusOK {
			return
		}
		var tx chronikpb.Tx
		if proto.Unmarshal(resp.bytes, &tx) != nil {
			return
		}
		order := h.proxy.hashOrder()
		gotID := formatHashBytes(tx.GetTxid(), order)
		if gotID != txid {
			return
		}
		meta := summarizeTx(&tx, order)
		h.mu.Lock()
		h.cachePutLocked(txid, meta)
		if i := slices.IndexFunc(h.waiting, func(tx liveTxMeta) bool { return tx.TxID == txid }); i >= 0 {
			if h.waiting[i].Size == 0 && h.mempool != nil {
				h.mempool.Bytes += uint64(meta.Size)
			}
			meta.TxStatus = h.waiting[i].TxStatus // Events are newer than the fetched copy.
			h.waiting[i] = meta
		}
		if frame, ok := formatSSEFrame("tx_meta", meta); ok {
			h.broadcastFrameLocked(frame)
		}
		h.mu.Unlock()
	}()
}

func (h *liveFeedHub) handleMessage(ctx context.Context, msg *chronikpb.WsMsg) {
	order := h.proxy.hashOrder()
	now := time.Now()
	if block := msg.GetBlock(); block != nil {
		var bid *string
		if len(block.GetBlockHash()) == 32 {
			formatted := formatHashBytes(block.GetBlockHash(), order)
			bid = &formatted
		}
		height := strconv.Itoa(int(block.GetBlockHeight()))
		var ev liveBlockEvent
		switch block.GetMsgType() {
		case chronikpb.BlockMsgType_BLK_CONNECTED:
			ev = liveBlockEvent{Kind: "block", Type: "connected", BlockID: bid, Height: height, Timestamp: block.GetBlockTimestamp()}
		case chronikpb.BlockMsgType_BLK_DISCONNECTED:
			ev = liveBlockEvent{Kind: "block", Type: "disconnected", BlockID: bid, Height: height}
		case chronikpb.BlockMsgType_BLK_INVALIDATED:
			ev = liveBlockEvent{Kind: "block", Type: "invalidated", BlockID: bid, Height: height}
		default:
			return
		}
		frame, ok := formatSSEFrame("block", ev)
		if !ok {
			return
		}
		h.mu.Lock()
		if ev.Type == "connected" {
			if h.cachedSnapshot != nil {
				cp := *h.cachedSnapshot
				cp.Height = &ev.Height
				if ev.BlockID != nil {
					cp.BlockID = ev.BlockID
				}
				ts := ev.Timestamp
				if ts == 0 {
					ts = now.Unix()
				}
				cp.BlockTime = &ts
				cp.ServerTimeMs = now.UnixMilli()
				h.cachedSnapshot = &cp
			}
		}
		h.broadcastFrameLocked(frame)
		h.mu.Unlock()
		return
	}

	tx := msg.GetTx()
	if tx == nil || len(tx.GetTxid()) != 32 {
		return
	}
	id := formatHashBytes(tx.GetTxid(), order)
	var ev liveTxEvent
	switch tx.GetMsgType() {
	case chronikpb.TxMsgType_TX_ADDED_TO_MEMPOOL:
		ev = liveTxEvent{Kind: "tx", Type: "added", TxID: id}
	case chronikpb.TxMsgType_TX_REMOVED_FROM_MEMPOOL:
		ev = liveTxEvent{Kind: "tx", Type: "removed", TxID: id}
	case chronikpb.TxMsgType_TX_CONFIRMED:
		ev = liveTxEvent{Kind: "tx", Type: "confirmed", TxID: id}
	case chronikpb.TxMsgType_TX_INVALIDATED:
		ev = liveTxEvent{Kind: "tx", Type: "invalidated", TxID: id}
	case chronikpb.TxMsgType_TX_STATUS_CHANGED:
		switch tx.GetTxStatus() {
		case chronikpb.TxStatus_TX_STATUS_FROZEN:
			ev = liveTxEvent{Kind: "tx", Type: "status", TxID: id, Status: "frozen"}
		case chronikpb.TxStatus_TX_STATUS_UNCONFIRMED:
			ev = liveTxEvent{Kind: "tx", Type: "status", TxID: id, Status: "unconfirmed"}
		default:
			return
		}
	default:
		return
	}

	h.mu.Lock()
	if ev.Type == "added" {
		h.recordTxRateLocked(now)
	}
	if len(h.changes) >= liveMaxChanges {
		h.changes = slices.Delete(h.changes, 0, liveMaxChanges/2)
	}
	h.changes = append(h.changes, liveChange{at: now, ev: ev})
	listed := h.changeLocked(ev)
	if ev.Type == "confirmed" {
		if listed {
			if len(h.mined) == 0 {
				time.AfterFunc(liveMinedBatch, func() {
					h.mu.Lock()
					defer h.mu.Unlock()
					h.announceMinedLocked()
				})
			}
			h.mined = append(h.mined, id)
		}
		h.mu.Unlock()
		return
	}
	if ev.Type == "status" && !listed && h.mempool != nil {
		h.mu.Unlock() // An older transaction, counted but not listed.
		return
	}
	ev.Mempool = h.mempoolLocked()
	sec := now.Unix()
	if h.rateSec != sec {
		h.rateSec = sec
		h.sentThisSec = 0
		h.sampledThisSec = false
	}
	if h.sentThisSec >= liveMaxEventsPerSec {
		h.sampledThisSec = true
		h.mu.Unlock()
		return
	}
	h.sentThisSec++
	frame, ok := formatSSEFrame("tx", ev)
	if ok {
		h.broadcastFrameLocked(frame)
	}
	h.mu.Unlock()

	if ev.Type == "added" {
		h.maybeEnrichTx(ctx, id)
	}
}

func (h *liveFeedHub) broadcastState(ctx context.Context) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if ctx.Err() == nil {
		h.announceMinedLocked()
		h.broadcastFrameLocked(h.stateFramesLocked("stats"))
	}
}

// ensureUpstream waits until the feed is running and has its first mempool
// reading. Everyone who arrives meanwhile waits for the same connect, which
// goes on if the visitor who started it leaves.
func (h *liveFeedHub) ensureUpstream(ctx context.Context) bool {
	h.mu.Lock()
	if h.upstreamActive {
		h.mu.Unlock()
		return true
	}
	if h.connecting == nil {
		if time.Now().Before(h.nextAllowedConnectAt) {
			h.mu.Unlock()
			return false
		}
		h.connecting = make(chan struct{})
		go func() {
			h.connectUpstream()
			h.mu.Lock()
			defer h.mu.Unlock()
			close(h.connecting)
			h.connecting = nil
			h.scheduleIdleTeardownLocked() // In case everyone left meanwhile.
		}()
	}
	connected := h.connecting
	h.mu.Unlock()
	select {
	case <-ctx.Done():
		return false
	case <-connected:
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.upstreamActive
}

func (h *liveFeedHub) connectUpstream() {
	dialCtx, dialCancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer dialCancel()
	admitted, ok := h.proxy.ready(dialCtx)
	if !ok {
		h.mu.Lock()
		h.teardownUpstreamLocked(false, true)
		h.mu.Unlock()
		return
	}

	target := *h.proxy.origin
	switch target.Scheme {
	case "http":
		target.Scheme = "ws"
	case "https":
		target.Scheme = "wss"
	}
	target.Path = h.proxy.mountPrefix + "/ws"
	dialer := websocket.Dialer{HandshakeTimeout: 4 * time.Second}
	socket, resp, err := dialer.DialContext(dialCtx, target.String(), nil)
	if err != nil {
		if resp != nil {
			_ = resp.Body.Close()
		}
		h.mu.Lock()
		h.teardownUpstreamLocked(false, true)
		h.mu.Unlock()
		return
	}
	socket.SetReadLimit(65536)

	fresh, ok := h.proxy.ready(dialCtx)
	if !ok || fresh.state.Epoch != admitted.state.Epoch {
		_ = socket.Close()
		h.mu.Lock()
		h.teardownUpstreamLocked(false, true)
		h.mu.Unlock()
		return
	}

	subs := []*chronikpb.WsSub{
		{SubType: &chronikpb.WsSub_Txs{Txs: &chronikpb.WsSubTxs{}}},
		{SubType: &chronikpb.WsSub_Blocks{Blocks: &chronikpb.WsSubBlocks{}}},
	}
	_ = socket.SetWriteDeadline(time.Now().Add(4 * time.Second))
	for _, sub := range subs {
		data, err := proto.Marshal(sub)
		if err != nil || socket.WriteMessage(websocket.BinaryMessage, data) != nil {
			_ = socket.Close()
			h.mu.Lock()
			h.teardownUpstreamLocked(false, true)
			h.mu.Unlock()
			return
		}
	}
	_ = socket.SetWriteDeadline(time.Time{})

	hubCtx, hubCancel := context.WithCancel(context.Background())

	// A reading from before the subscription may list transactions whose
	// confirmation was never announced to us.
	subscribed := time.Now()
	h.refreshTip(hubCtx)
	h.refreshMempool(hubCtx, subscribed)

	h.mu.Lock()
	h.upstreamActive = true
	h.upstreamCancel = hubCancel
	h.upstreamEpoch = fresh.state.Epoch
	h.backoff = liveBackoffInitial
	h.nextAllowedConnectAt = time.Time{}
	h.mu.Unlock()

	go func() {
		defer socket.Close()
		<-hubCtx.Done()
		_ = socket.Close()
	}()

	// Reader loop for shared upstream WS.
	go func() {
		for {
			kind, data, err := socket.ReadMessage()
			if err != nil || kind != websocket.BinaryMessage {
				h.mu.Lock()
				if hubCtx.Err() == nil { // Else a later connect may be active.
					h.teardownUpstreamLocked(true, true)
				}
				h.mu.Unlock()
				return
			}
			var message chronikpb.WsMsg
			if proto.Unmarshal(data, &message) != nil {
				continue
			}
			h.handleMessage(hubCtx, &message)
		}
	}()

	// Periodic snapshot + epoch verification loop (gated on active upstream).
	go func() {
		snapTicker := time.NewTicker(liveSnapshotInterval)
		epochTicker := time.NewTicker(liveEpochCheckInterval)
		defer snapTicker.Stop()
		defer epochTicker.Stop()
		for {
			select {
			case <-hubCtx.Done():
				return
			case <-snapTicker.C:
				h.refreshTip(hubCtx)
				h.refreshMempool(hubCtx, time.Time{})
				h.broadcastState(hubCtx)
			case minedAt := <-h.reread:
				h.refreshMempool(hubCtx, minedAt)
				h.broadcastState(hubCtx)
			case <-epochTicker.C:
				checkCtx, cancel := context.WithTimeout(hubCtx, 2*time.Second)
				state, ok := h.proxy.ready(checkCtx)
				cancel()
				h.mu.Lock()
				if !ok || state.state.Epoch != h.upstreamEpoch {
					h.teardownUpstreamLocked(true, !ok)
					h.mu.Unlock()
					return
				}
				h.broadcastFrameLocked(": connected\n\n")
				h.mu.Unlock()
			}
		}
	}()
}

func (p *chronikProxy) serveLiveFeed(w http.ResponseWriter, r *http.Request) {
	if !p.liveTraffic || p.origin == nil || p.liveHub == nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
		w.WriteHeader(http.StatusForbidden)
		return
	}

	h := p.liveHub
	h.mu.Lock()
	if len(h.clients) >= liveMaxClients {
		h.mu.Unlock()
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	if h.idleTimer != nil {
		h.idleTimer.Stop()
		h.idleTimer = nil
	}
	h.mu.Unlock()

	if !h.ensureUpstream(r.Context()) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}

	client := &liveClient{ch: make(chan string, liveClientQueueSize)}
	h.mu.Lock()
	if len(h.clients) >= liveMaxClients {
		h.mu.Unlock()
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	h.clients[client] = struct{}{}
	initial := h.stateFramesLocked("snapshot")
	h.mu.Unlock()

	defer func() {
		h.mu.Lock()
		delete(h.clients, client)
		if !client.closed {
			client.closed = true
			close(client.ch)
		}
		if len(h.clients) == 0 {
			h.scheduleIdleTeardownLocked()
		}
		h.mu.Unlock()
	}()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	write := func(payload string) bool {
		_ = controller.SetWriteDeadline(time.Now().Add(5 * time.Second))
		_, err := fmt.Fprint(w, payload)
		ok := err == nil && controller.Flush() == nil
		_ = controller.SetWriteDeadline(time.Time{})
		return ok
	}
	if !write("retry: 5000\n: connected\n\n" + initial) {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), liveMaxStreamAge)
	defer cancel()
	for {
		select {
		case <-ctx.Done():
			return
		case frame, open := <-client.ch:
			if !open || !write(frame) {
				return
			}
		}
	}
}
