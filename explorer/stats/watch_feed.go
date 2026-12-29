package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
)

const watchFeedPath = "/watch-events"

var explorerWatchSlots = make(chan struct{}, 32)

type watchEvent struct {
	Kind   string `json:"kind"`
	TxID   string `json:"txid,omitempty"`
	Status string `json:"status,omitempty"`
}

func chronikWatchEvent(message *chronikpb.WsMsg, order string) watchEvent {
	if block := message.GetBlock(); block != nil {
		switch block.GetMsgType() {
		case chronikpb.BlockMsgType_BLK_DISCONNECTED, chronikpb.BlockMsgType_BLK_INVALIDATED:
			return watchEvent{Kind: "refresh"}
		}
	}
	tx := message.GetTx()
	if tx == nil || len(tx.GetTxid()) != 32 {
		return watchEvent{}
	}
	id := formatHashBytes(tx.GetTxid(), order)
	switch tx.GetMsgType() {
	case chronikpb.TxMsgType_TX_STATUS_CHANGED:
		switch tx.GetTxStatus() {
		case chronikpb.TxStatus_TX_STATUS_UNCONFIRMED:
			return watchEvent{Kind: "status", TxID: id, Status: "unconfirmed"}
		case chronikpb.TxStatus_TX_STATUS_FROZEN:
			return watchEvent{Kind: "status", TxID: id, Status: "frozen"}
		}
	case chronikpb.TxMsgType_TX_CONFIRMED:
		return watchEvent{Kind: "status", TxID: id, Status: "confirmed"}
	case chronikpb.TxMsgType_TX_ADDED_TO_MEMPOOL, chronikpb.TxMsgType_TX_REMOVED_FROM_MEMPOOL, chronikpb.TxMsgType_TX_INVALIDATED:
		return watchEvent{Kind: "refresh", TxID: id}
	}
	return watchEvent{}
}

func watchDigests(values []string, order string) (map[string][]byte, bool) {
	digests := make(map[string][]byte)
	for _, value := range values {
		digest, err := parseHashBytes(value, order)
		if err != nil {
			return nil, false
		}
		digests[value] = digest
	}
	return digests, true
}

func (p *chronikProxy) serveWatchFeed(w http.ResponseWriter, r *http.Request) {
	if !p.pinned || p.origin == nil {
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
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(query["txid"]) > 12 || len(query["branch"]) > 4 {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	for key := range query {
		if key != "txid" && key != "branch" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	}
	order := p.hashOrder()
	txids, idsOK := watchDigests(query["txid"], order)
	branches, branchesOK := watchDigests(query["branch"], order)
	if !idsOK || !branchesOK || len(txids)+len(branches) == 0 {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	select {
	case explorerWatchSlots <- struct{}{}:
		defer func() { <-explorerWatchSlots }()
	default:
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Minute)
	defer cancel()
	admitted, ok := p.ready(ctx)
	if !ok {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	target := *p.origin
	switch target.Scheme {
	case "http":
		target.Scheme = "ws"
	case "https":
		target.Scheme = "wss"
	}
	target.Path = p.mountPrefix + "/ws"
	dialer := websocket.Dialer{HandshakeTimeout: 4 * time.Second}
	socket, rejection, err := dialer.DialContext(ctx, target.String(), nil)
	if err != nil {
		if rejection != nil {
			_ = rejection.Body.Close()
		}
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	defer socket.Close()
	socket.SetReadLimit(65536)
	sameEpoch := func(fresh readyResult, ready bool) bool {
		return ready && fresh.state.Epoch == admitted.state.Epoch
	}
	if !sameEpoch(p.ready(ctx)) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}

	subs := []*chronikpb.WsSub{{SubType: &chronikpb.WsSub_Blocks{Blocks: &chronikpb.WsSubBlocks{}}}}
	for id := range txids {
		subs = append(subs, &chronikpb.WsSub{
			SubType: &chronikpb.WsSub_Txid{Txid: &chronikpb.WsSubTxId{Txid: id}},
		})
	}
	scriptType := "v2-branch"
	if p.watchResetBranch {
		scriptType = "branch"
	}
	for _, branch := range branches {
		subs = append(subs, &chronikpb.WsSub{
			SubType: &chronikpb.WsSub_Script{Script: &chronikpb.WsSubScript{ScriptType: scriptType, Payload: branch}},
		})
	}
	_ = socket.SetWriteDeadline(time.Now().Add(4 * time.Second))
	for _, sub := range subs {
		data, err := proto.Marshal(sub)
		if err != nil || socket.WriteMessage(websocket.BinaryMessage, data) != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
	}
	// Only socket reads run in the worker. Canceling the handler closes the
	// socket, including when the browser has gone away or the feed is idle.
	events := make(chan watchEvent, 16)
	go func() {
		defer close(events)
		for {
			kind, data, err := socket.ReadMessage()
			if err != nil || kind != websocket.BinaryMessage {
				return
			}
			var message chronikpb.WsMsg
			if proto.Unmarshal(data, &message) != nil {
				return
			}
			event := chronikWatchEvent(&message, order)
			if _, exact := txids[event.TxID]; event.Kind != "" && (event.TxID == "" || exact || len(branches) != 0) {
				select {
				case events <- event:
				case <-ctx.Done():
					return
				}
			}
		}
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
	if !write("retry: 5000\n: connected\n\n") {
		return
	}
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if !sameEpoch(p.recentlyReady(ctx, 10*time.Second)) || !write(": connected\n\n") {
				return
			}
		case event, open := <-events:
			if !open {
				return
			}
			payload, err := json.Marshal(event)
			if err != nil || !write("data: "+string(payload)+"\n\n") {
				return
			}
		}
	}
}
