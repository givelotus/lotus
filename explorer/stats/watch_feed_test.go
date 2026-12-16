package main

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
)

func TestPinnedWatchFeed(t *testing.T) {
	for _, order := range []string{"reverse-native", "native"} {
		t.Run(order, func(t *testing.T) {
			id, header, coinbase := testBindingAndHeader(t)
			fixture := makeSyntheticChronik(t, id, header, coinbase, order)
			defer fixture.Close()
			txidWire := "01" + strings.Repeat("45", 30) + "fe"
			rootWire := "09" + strings.Repeat("55", 30) + "f1"
			txidDisplay := convertNodeHash(txidWire, order)
			rootDisplay := convertNodeHash(rootWire, order)
			var sessions atomic.Int32
			subs := make(chan []*chronikpb.WsSub, 2)
			source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
				sessions.Add(1)
				var subscription []*chronikpb.WsSub
				for range 3 {
					_, raw, err := socket.ReadMessage()
					if err != nil {
						return
					}
					var message chronikpb.WsSub
					if proto.Unmarshal(raw, &message) != nil {
						return
					}
					subscription = append(subscription, &message)
				}
				subs <- subscription
				for _, event := range []struct {
					kind   chronikpb.TxMsgType
					status chronikpb.TxStatus
				}{
					{chronikpb.TxMsgType_TX_STATUS_CHANGED, chronikpb.TxStatus_TX_STATUS_FROZEN},
					{chronikpb.TxMsgType(27), chronikpb.TxStatus_TX_STATUS_UNCONFIRMED},
					{chronikpb.TxMsgType_TX_STATUS_CHANGED, chronikpb.TxStatus_TX_STATUS_UNCONFIRMED},
					{chronikpb.TxMsgType_TX_STATUS_CHANGED, chronikpb.TxStatus_TX_STATUS_FROZEN},
					{chronikpb.TxMsgType_TX_CONFIRMED, chronikpb.TxStatus_TX_STATUS_UNCONFIRMED},
				} {
					wire, _ := proto.Marshal(&chronikpb.WsMsg{MsgType: &chronikpb.WsMsg_Tx{Tx: &chronikpb.MsgTx{
						Txid: mustHex(txidWire), MsgType: event.kind, TxStatus: event.status,
					}}})
					if socket.WriteMessage(websocket.BinaryMessage, wire) != nil {
						return
					}
				}
			}))
			defer source.Close()
			origin, _ := url.Parse(source.URL)
			cfg := webConfig{
				pinned: true, chronikOrigin: origin, binding: id.Binding, checkpointWire: id.BlockOne, nodeHashOrder: order,
				watchResetBranch: true,
			}
			explorer := httptest.NewServer(newExplorerHandler(cfg, fstest.MapFS{}, nil))
			defer explorer.Close()
			const feed = "/api/v1/explorer/watch-events"
			query := "?txid=" + txidDisplay + "&branch=" + rootDisplay
			get := func(site, path string) *http.Response {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				t.Cleanup(cancel)
				req, _ := http.NewRequestWithContext(ctx, "GET", explorer.URL+feed+path, nil)
				req.Header.Set("Sec-Fetch-Site", site)
				response, err := http.DefaultClient.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = response.Body.Close() })
				return response
			}
			if response := get("cross-site", query); response.StatusCode != http.StatusForbidden {
				t.Fatalf("cross-site watch returned %d", response.StatusCode)
			}
			if response := get("same-origin", "?url=https://example.invalid"); response.StatusCode != http.StatusBadRequest {
				t.Fatalf("unexpected watch parameter returned %d", response.StatusCode)
			}
			if sessions.Load() != 0 {
				t.Fatal("invalid requests opened a Chronik watch")
			}
			for range 2 {
				response := get("same-origin", query)
				if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != "text/event-stream" {
					t.Fatalf("watch response status/content type: %d, %s", response.StatusCode, response.Header.Get("Content-Type"))
				}
				var labels []string
				lines := bufio.NewScanner(response.Body)
				for len(labels) < 4 && lines.Scan() {
					if payload, ok := strings.CutPrefix(lines.Text(), "data: "); ok {
						var event watchEvent
						if err := json.Unmarshal([]byte(payload), &event); err != nil || event.TxID != txidDisplay {
							t.Fatalf("unexpected event %s: %v", payload, err)
						}
						labels = append(labels, event.Status)
					}
				}
				_ = response.Body.Close()
				if !reflect.DeepEqual(labels, []string{"frozen", "unconfirmed", "frozen", "confirmed"}) {
					t.Fatalf("watch status sequence %v: %v", labels, lines.Err())
				}
				subscription := <-subs
				if subscription[0].GetBlocks() == nil ||
					subscription[1].GetTxid().GetTxid() != txidDisplay ||
					subscription[2].GetScript().GetScriptType() != "branch" ||
					!reflect.DeepEqual(subscription[2].GetScript().GetPayload(), mustHex(rootWire)) {
					t.Fatalf("unexpected subscription %v", subscription)
				}
			}
		})
	}
}
