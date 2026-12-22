package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/relay"
	"github.com/gorilla/websocket"
)

func TestEmbeddedWalletRelayEndpointsAndForwarding(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	mux, err := buildPublicRoutes(ctx, false, "")
	if err != nil {
		t.Fatalf("buildPublicRoutes: %v", err)
	}

	srv := httptest.NewServer(mux)
	defer srv.Close()

	wsBase := "ws" + strings.TrimPrefix(srv.URL, "http")

	paths := []struct {
		name string
		path string
		host string
	}{
		{name: "canonical", path: "/api/v1/relay/ws"},
		{name: "relay", path: "/relay"},
		{name: "ws-relay", path: "/ws/relay"},
		{name: "relay-host-root", path: "/", host: "relay.lotus.net"},
	}

	for _, tc := range paths {
		t.Run(tc.name, func(t *testing.T) {
			dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
			headers := http.Header{}
			if tc.host != "" {
				headers.Set("Host", tc.host)
			}

			subConn, _, err := dialer.Dial(wsBase+tc.path, headers)
			if err != nil {
				t.Fatalf("dial subscriber (%s): %v", tc.path, err)
			}
			defer subConn.Close()

			pubConn, _, err := dialer.Dial(wsBase+tc.path, headers)
			if err != nil {
				t.Fatalf("dial publisher (%s): %v", tc.path, err)
			}
			defer pubConn.Close()

			sum := sha256.Sum256([]byte("test-topic-" + tc.name))
			topic := hex.EncodeToString(sum[:])

			if err := subConn.WriteJSON(relay.ClientFrame{
				Type:  "subscribe",
				ID:    "sub-1",
				Topic: topic,
			}); err != nil {
				t.Fatalf("write subscribe: %v", err)
			}

			var subAck relay.ServerFrame
			if err := subConn.ReadJSON(&subAck); err != nil {
				t.Fatalf("read subscribe ack: %v", err)
			}
			if subAck.Type != "ok" || subAck.ID != "sub-1" {
				t.Fatalf("unexpected subscribe ack: %+v", subAck)
			}

			payload := relay.EncodePayload([]byte("opaque-ciphertext-" + tc.name))
			if err := pubConn.WriteJSON(relay.ClientFrame{
				Type:    "publish",
				ID:      "pub-1",
				Topic:   topic,
				Payload: payload,
				TTLSec:  60,
			}); err != nil {
				t.Fatalf("write publish: %v", err)
			}

			var pubAck relay.ServerFrame
			if err := pubConn.ReadJSON(&pubAck); err != nil {
				t.Fatalf("read publish ack: %v", err)
			}
			if pubAck.Type != "ok" || pubAck.ID != "pub-1" || pubAck.RelaySeq <= 0 {
				t.Fatalf("unexpected publish ack: %+v", pubAck)
			}

			var delivered relay.ServerFrame
			if err := subConn.ReadJSON(&delivered); err != nil {
				t.Fatalf("read delivered message: %v", err)
			}
			if delivered.Type != "message" || delivered.Topic != topic || delivered.Payload != payload || delivered.RelaySeq != pubAck.RelaySeq {
				t.Fatalf("unexpected delivered frame: %+v", delivered)
			}

			if err := subConn.WriteJSON(relay.ClientFrame{
				Type:     "ack",
				ID:       "ack-1",
				Topic:    topic,
				RelaySeq: delivered.RelaySeq,
			}); err != nil {
				t.Fatalf("write ack: %v", err)
			}

			var ackResp relay.ServerFrame
			if err := subConn.ReadJSON(&ackResp); err != nil {
				t.Fatalf("read ack response: %v", err)
			}
			if ackResp.Type != "ok" || ackResp.ID != "ack-1" || ackResp.RelaySeq != delivered.RelaySeq {
				t.Fatalf("unexpected ack response: %+v", ackResp)
			}
		})
	}
}
