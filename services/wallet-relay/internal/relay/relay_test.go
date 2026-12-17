package relay

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func testLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func makeTopicHex(seed byte) string {
	var b [TopicByteLen]byte
	for i := range b {
		b[i] = seed + byte(i)
	}
	return FormatTopicHex(b)
}

func dialWS(t *testing.T, srv *httptest.Server, origin string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/relay/ws"
	hdr := http.Header{}
	if origin != "" {
		hdr.Set("Origin", origin)
	}
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL, hdr)
	if err != nil {
		t.Fatalf("dial ws failed: %v", err)
	}
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func writeFrame(t *testing.T, conn *websocket.Conn, f ClientFrame) {
	t.Helper()
	if err := conn.SetWriteDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatalf("set write deadline: %v", err)
	}
	if err := conn.WriteJSON(f); err != nil {
		t.Fatalf("write frame %s: %v", f.Type, err)
	}
}

func readFrame(t *testing.T, conn *websocket.Conn) ServerFrame {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatalf("set read deadline: %v", err)
	}
	var f ServerFrame
	if err := conn.ReadJSON(&f); err != nil {
		t.Fatalf("read frame: %v", err)
	}
	return f
}

func TestHealthz(t *testing.T) {
	broker := NewMemoryBroker()
	defer func() { _ = broker.Close() }()

	srv, err := NewServer(ServerConfig{Broker: broker, Logger: testLogger()})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	const want = `{"ok":true,"service":"lotus-wallet-relay"}`
	if string(body) != want {
		t.Fatalf("unexpected healthz body: got %q want %q", string(body), want)
	}
}

func TestOriginAgnosticPingPongAndSpecVectorDelivery(t *testing.T) {
	broker := NewMemoryBroker()
	defer func() { _ = broker.Close() }()

	srv, err := NewServer(ServerConfig{
		Broker:     broker,
		Logger:     testLogger(),
		PingPeriod: 40 * time.Millisecond,
		PongWait:   2 * time.Second,
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// Verify arbitrary origins are accepted (blind relay).
	dappConn := dialWS(t, ts, "https://samples.lotus.net")
	walletConn := dialWS(t, ts, "https://wallet.lotus.net")

	// Verify WebSocket control ping/pong keepalive fires.
	pingReceived := make(chan struct{}, 1)
	walletConn.SetPingHandler(func(appData string) error {
		select {
		case pingReceived <- struct{}{}:
		default:
		}
		return walletConn.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(time.Second))
	})

	// Application-level ping/pong.
	const pingTS = int64(1765999000000)
	writeFrame(t, dappConn, ClientFrame{Type: "ping", TS: pingTS})
	pong := readFrame(t, dappConn)
	if pong.Type != "pong" || pong.TS != pingTS {
		t.Fatalf("unexpected pong: %+v", pong)
	}

	// Deterministic spec vector from docs/lotus/wallet-relay-connect-vectors.json.
	const (
		sessionTopic = "cae4034c30777958d0f1f2523f8a243dbd4be50e7ba175ed688357c1eebfbcf4"
		wireEnvelope = "AQEAAAAAAAAAAAAAAQudezDuaGHQvlkQmySyHX2P3O_1lF1mYwxRrExDJPeoVu7k-6gtmSpKdDC7c_MXNa-N_uIxr1IiDgovs6jQGXQ19QPbg9X45cbuRoXIA56HK6yqUsAiazWh78VEpudA45hEe9qLQIURiCAsRXdWJVTrWp8-B3kB6q-l2akjZfsUkd9GnRNVq1LJ5ihiL-7-5eunoi2lfhJ457q0FFcuCpzr5Rlh0cPDyhc_MKzUWpLbuqwgEMorAgKoT7rGI3GlGEh9Tt_7Wdz6IgamveGdvjjmwIlefOlR898UKcKkibbnVZc8obeWkS1vn0AAV6jAaWv5gGpxcJ673zEPhJpMHEWxLljVe6NhSnnIuvagoCYU"
		kRelayAuth   = "2fe12f9e5cf0655ee2a8098ca2b9705cf5db480781029f5d9cdd22963b766b61"
	)

	writeFrame(t, walletConn, ClientFrame{Type: "subscribe", ID: "sub-1", Topic: sessionTopic, AfterSeq: 0})
	subOK := readFrame(t, walletConn)
	if subOK.Type != "ok" || subOK.ID != "sub-1" {
		t.Fatalf("unexpected subscribe response: %+v", subOK)
	}

	writeFrame(t, dappConn, ClientFrame{
		Type:    "publish",
		ID:      "pub-1",
		Topic:   sessionTopic,
		Payload: wireEnvelope,
		TTLSec:  300,
	})
	pubOK := readFrame(t, dappConn)
	if pubOK.Type != "ok" || pubOK.ID != "pub-1" || pubOK.RelaySeq <= 0 {
		t.Fatalf("unexpected publish response: %+v", pubOK)
	}

	delivered := readFrame(t, walletConn)
	if delivered.Type != "message" || delivered.Topic != sessionTopic || delivered.RelaySeq != pubOK.RelaySeq || delivered.Payload != wireEnvelope || delivered.PublishedAt == 0 {
		t.Fatalf("unexpected delivered message: %+v", delivered)
	}

	// Compute spec-compliant HMAC-SHA256 auth tag and ack.
	authKey, _ := hex.DecodeString(kRelayAuth)
	topicBytes, _ := hex.DecodeString(sessionTopic)
	mac := hmac.New(sha256.New, authKey)
	mac.Write([]byte("lotus-relay/v1/ack"))
	mac.Write(topicBytes)
	var seqBuf [8]byte
	binary.BigEndian.PutUint64(seqBuf[:], uint64(delivered.RelaySeq))
	mac.Write(seqBuf[:])
	authTag := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))

	writeFrame(t, walletConn, ClientFrame{
		Type:     "ack",
		ID:       "ack-1",
		Topic:    sessionTopic,
		RelaySeq: delivered.RelaySeq,
		Auth:     authTag,
	})
	ackOK := readFrame(t, walletConn)
	if ackOK.Type != "ok" || ackOK.ID != "ack-1" || ackOK.RelaySeq != delivered.RelaySeq {
		t.Fatalf("unexpected ack response: %+v", ackOK)
	}

	// Wait past PingPeriod (40ms) then trigger a read so gorilla processes the
	// server-initiated WebSocket control Ping frame.
	time.Sleep(80 * time.Millisecond)
	writeFrame(t, walletConn, ClientFrame{Type: "ping", TS: 1})
	_ = readFrame(t, walletConn)
	select {
	case <-pingReceived:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("expected control ping frame within 500ms")
	}
}

// simulatedReplicaStore models a shared Postgres table + 64-shard LISTEN/NOTIFY
// bus shared across two independent RelayBroker replicas (Pod A and Pod B).
type simulatedReplicaStore struct {
	mu       sync.Mutex
	nextSeq  int64
	messages map[[TopicByteLen]byte][]Message
	shards   [NumNotifyShards][]chan string
}

func newSimulatedReplicaStore() *simulatedReplicaStore {
	return &simulatedReplicaStore{
		messages: make(map[[TopicByteLen]byte][]Message),
	}
}

type simulatedReplicaBroker struct {
	store  *simulatedReplicaStore
	mu     sync.RWMutex
	subs   map[[TopicByteLen]byte]map[chan Message]struct{}
	closed bool
	stopCh chan struct{}
	wg     sync.WaitGroup
}

func newSimulatedReplicaBroker(store *simulatedReplicaStore) *simulatedReplicaBroker {
	b := &simulatedReplicaBroker{
		store:  store,
		subs:   make(map[[TopicByteLen]byte]map[chan Message]struct{}),
		stopCh: make(chan struct{}),
	}
	// Listen on all 64 hash-sharded channels just like PostgresBroker.
	notifCh := make(chan string, 128)
	store.mu.Lock()
	for shard := 0; shard < NumNotifyShards; shard++ {
		store.shards[shard] = append(store.shards[shard], notifCh)
	}
	store.mu.Unlock()

	b.wg.Add(1)
	go func() {
		defer b.wg.Done()
		for {
			select {
			case <-b.stopCh:
				return
			case payload := <-notifCh:
				topic, seq, err := ParseNotifyPayload(payload)
				if err != nil {
					continue
				}
				b.mu.RLock()
				hasSubs := len(b.subs[topic]) > 0
				b.mu.RUnlock()
				if !hasSubs {
					continue
				}
				msgs, err := b.FetchAfter(context.Background(), topic, seq-1)
				if err != nil {
					continue
				}
				for _, m := range msgs {
					if m.Seq != seq {
						continue
					}
					b.mu.RLock()
					for ch := range b.subs[topic] {
						select {
						case ch <- cloneMessage(m):
						default:
						}
					}
					b.mu.RUnlock()
				}
			}
		}
	}()
	return b
}

func (b *simulatedReplicaBroker) Publish(ctx context.Context, topic [TopicByteLen]byte, ciphertext []byte, ttl time.Duration) (Message, error) {
	now := time.Now().UTC()
	b.store.mu.Lock()
	b.store.nextSeq++
	msg := Message{
		Topic:       topic,
		Seq:         b.store.nextSeq,
		Ciphertext:  append([]byte(nil), ciphertext...),
		PublishedAt: now,
		ExpiresAt:   now.Add(ttl),
	}
	b.store.messages[topic] = append(b.store.messages[topic], msg)
	shard := ShardForTopic(topic)
	notifyPayload := FormatNotifyPayload(topic, msg.Seq)
	listeners := append([]chan string(nil), b.store.shards[shard]...)
	b.store.mu.Unlock()

	for _, ch := range listeners {
		select {
		case ch <- notifyPayload:
		default:
		}
	}
	return cloneMessage(msg), nil
}

func (b *simulatedReplicaBroker) Subscribe(ctx context.Context, topic [TopicByteLen]byte) (<-chan Message, func(), error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	ch := make(chan Message, 64)
	if b.subs[topic] == nil {
		b.subs[topic] = make(map[chan Message]struct{})
	}
	b.subs[topic][ch] = struct{}{}
	var once sync.Once
	return ch, func() {
		once.Do(func() {
			b.mu.Lock()
			defer b.mu.Unlock()
			if set, ok := b.subs[topic]; ok {
				if _, exists := set[ch]; exists {
					delete(set, ch)
					close(ch)
				}
			}
		})
	}, nil
}

func (b *simulatedReplicaBroker) FetchAfter(ctx context.Context, topic [TopicByteLen]byte, afterSeq int64) ([]Message, error) {
	now := time.Now().UTC()
	b.store.mu.Lock()
	defer b.store.mu.Unlock()
	var out []Message
	for _, m := range b.store.messages[topic] {
		if m.Seq > afterSeq && m.ExpiresAt.After(now) {
			out = append(out, cloneMessage(m))
		}
	}
	return out, nil
}

func (b *simulatedReplicaBroker) Close() error {
	b.mu.Lock()
	if !b.closed {
		b.closed = true
		close(b.stopCh)
	}
	b.mu.Unlock()
	b.wg.Wait()
	return nil
}

func TestTwoBrokerMultiReplicaDelivery(t *testing.T) {
	store := newSimulatedReplicaStore()
	brokerA := newSimulatedReplicaBroker(store)
	brokerB := newSimulatedReplicaBroker(store)
	defer func() { _ = brokerA.Close() }()
	defer func() { _ = brokerB.Close() }()

	podA, err := NewServer(ServerConfig{Broker: brokerA, Logger: testLogger()})
	if err != nil {
		t.Fatalf("NewServer podA: %v", err)
	}
	podB, err := NewServer(ServerConfig{Broker: brokerB, Logger: testLogger()})
	if err != nil {
		t.Fatalf("NewServer podB: %v", err)
	}

	tsA := httptest.NewServer(podA.Handler())
	defer tsA.Close()
	tsB := httptest.NewServer(podB.Handler())
	defer tsB.Close()

	topic := makeTopicHex(0x42)
	payload := EncodePayload([]byte("opaque-encrypted-envelope-across-replicas"))

	// Subscriber connects to Pod B.
	subConn := dialWS(t, tsB, "https://wallet.lotus.net")
	writeFrame(t, subConn, ClientFrame{Type: "subscribe", ID: "sub-b", Topic: topic, AfterSeq: 0})
	if f := readFrame(t, subConn); f.Type != "ok" {
		t.Fatalf("expected ok from Pod B, got %+v", f)
	}

	// Publisher connects to Pod A.
	pubConn := dialWS(t, tsA, "https://samples.lotus.net")
	writeFrame(t, pubConn, ClientFrame{Type: "publish", ID: "pub-a", Topic: topic, Payload: payload, TTLSec: 300})
	pubResp := readFrame(t, pubConn)
	if pubResp.Type != "ok" || pubResp.RelaySeq <= 0 {
		t.Fatalf("expected ok from Pod A, got %+v", pubResp)
	}

	// Subscriber on Pod B receives the message published on Pod A.
	delivered := readFrame(t, subConn)
	if delivered.Type != "message" || delivered.Topic != topic || delivered.RelaySeq != pubResp.RelaySeq || delivered.Payload != payload {
		t.Fatalf("unexpected cross-replica delivery: %+v", delivered)
	}
}

func TestOfflineMailboxReplayAndTTLClamping(t *testing.T) {
	var mu sync.Mutex
	now := time.Date(2026, 12, 17, 20, 0, 0, 0, time.UTC)
	clock := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}
	advance := func(d time.Duration) {
		mu.Lock()
		now = now.Add(d)
		mu.Unlock()
	}

	broker := NewMemoryBroker(WithClock(clock))
	defer func() { _ = broker.Close() }()

	srv, err := NewServer(ServerConfig{Broker: broker, Logger: testLogger(), Clock: clock})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	topic := makeTopicHex(0x11)
	pubConn := dialWS(t, ts, "")

	// Message 1: ttlSec=1 -> clamped to 5s.
	p1 := EncodePayload([]byte("short-lived"))
	writeFrame(t, pubConn, ClientFrame{Type: "publish", ID: "p1", Topic: topic, Payload: p1, TTLSec: 1})
	ok1 := readFrame(t, pubConn)
	if ok1.Type != "ok" {
		t.Fatalf("p1 failed: %+v", ok1)
	}

	// Message 2: ttlSec=0 -> default 300s.
	p2 := EncodePayload([]byte("default-5min"))
	writeFrame(t, pubConn, ClientFrame{Type: "publish", ID: "p2", Topic: topic, Payload: p2})
	ok2 := readFrame(t, pubConn)
	if ok2.Type != "ok" {
		t.Fatalf("p2 failed: %+v", ok2)
	}

	// Message 3: ttlSec=9999 -> clamped to 300s.
	p3 := EncodePayload([]byte("clamped-5min"))
	writeFrame(t, pubConn, ClientFrame{Type: "publish", ID: "p3", Topic: topic, Payload: p3, TTLSec: 9999})
	ok3 := readFrame(t, pubConn)
	if ok3.Type != "ok" {
		t.Fatalf("p3 failed: %+v", ok3)
	}

	// Advance 4m59s: message 1 (5s TTL) expired; messages 2 and 3 (300s TTL) still buffered.
	advance(4*time.Minute + 59*time.Second)

	subConn := dialWS(t, ts, "")
	writeFrame(t, subConn, ClientFrame{Type: "subscribe", ID: "s1", Topic: topic, AfterSeq: 0})
	if f := readFrame(t, subConn); f.Type != "ok" {
		t.Fatalf("subscribe failed: %+v", f)
	}
	m2 := readFrame(t, subConn)
	m3 := readFrame(t, subConn)
	if m2.RelaySeq != ok2.RelaySeq || m2.Payload != p2 {
		t.Fatalf("expected p2 replay, got %+v", m2)
	}
	if m3.RelaySeq != ok3.RelaySeq || m3.Payload != p3 {
		t.Fatalf("expected p3 replay, got %+v", m3)
	}

	// Second subscriber with afterSeq = ok2.RelaySeq receives only p3.
	subConn2 := dialWS(t, ts, "")
	writeFrame(t, subConn2, ClientFrame{Type: "subscribe", ID: "s2", Topic: topic, AfterSeq: ok2.RelaySeq})
	if f := readFrame(t, subConn2); f.Type != "ok" {
		t.Fatalf("subscribe2 failed: %+v", f)
	}
	m3Only := readFrame(t, subConn2)
	if m3Only.RelaySeq != ok3.RelaySeq || m3Only.Payload != p3 {
		t.Fatalf("expected only p3, got %+v", m3Only)
	}

	// Advance past 5m total: all messages expire and are reaped.
	advance(2 * time.Second)
	if removed := broker.ReapExpired(); removed < 2 {
		t.Fatalf("expected at least 2 expired messages reaped, got %d", removed)
	}
	topicBytes, _ := ParseTopicHex(topic)
	remaining, err := broker.FetchAfter(context.Background(), topicBytes, 0)
	if err != nil {
		t.Fatalf("FetchAfter: %v", err)
	}
	if len(remaining) != 0 {
		t.Fatalf("expected 0 remaining messages after 5m expiry, got %d", len(remaining))
	}
}

func TestQuotasFrameSizeMessagesBytesAndSubscriptions(t *testing.T) {
	broker := NewMemoryBroker()
	defer func() { _ = broker.Close() }()

	srv, err := NewServer(ServerConfig{
		Broker:           broker,
		Logger:           testLogger(),
		PublishRateLimit: 1000,
		PublishBurst:     1000,
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Max 64 KiB frame limit.
	oversizeConn := dialWS(t, ts, "")
	oversizeFrame := bytes.Repeat([]byte("a"), MaxFrameBytes+1024)
	_ = oversizeConn.WriteMessage(websocket.TextMessage, oversizeFrame)
	_ = oversizeConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, err := oversizeConn.ReadMessage(); err == nil {
		t.Fatal("expected server to close connection on >64 KiB frame")
	}

	// 2. Max 32 buffered messages per topic.
	conn := dialWS(t, ts, "")
	topicCount := makeTopicHex(0x21)
	smallPayload := EncodePayload([]byte("small"))
	for i := 0; i < MaxTopicMessages; i++ {
		writeFrame(t, conn, ClientFrame{Type: "publish", ID: "m", Topic: topicCount, Payload: smallPayload})
		if f := readFrame(t, conn); f.Type != "ok" {
			t.Fatalf("publish %d failed: %+v", i, f)
		}
	}
	writeFrame(t, conn, ClientFrame{Type: "publish", ID: "m-over", Topic: topicCount, Payload: smallPayload})
	errFrame := readFrame(t, conn)
	if errFrame.Type != "error" || errFrame.Code != ErrCodeQuotaExceeded {
		t.Fatalf("expected QUOTA_EXCEEDED on 33rd message, got %+v", errFrame)
	}

	// 3. Max 256 KiB buffered bytes per topic (8 x 32 KiB = 256 KiB).
	topicBytes := makeTopicHex(0x22)
	chunk32K := EncodePayload(bytes.Repeat([]byte{0xAB}, 32*1024))
	for i := 0; i < 8; i++ {
		writeFrame(t, conn, ClientFrame{Type: "publish", ID: "b", Topic: topicBytes, Payload: chunk32K})
		if f := readFrame(t, conn); f.Type != "ok" {
			t.Fatalf("32KiB publish %d failed: %+v", i, f)
		}
	}
	writeFrame(t, conn, ClientFrame{Type: "publish", ID: "b-over", Topic: topicBytes, Payload: smallPayload})
	errBytes := readFrame(t, conn)
	if errBytes.Type != "error" || errBytes.Code != ErrCodeQuotaExceeded {
		t.Fatalf("expected QUOTA_EXCEEDED on >256 KiB topic bytes, got %+v", errBytes)
	}

	// 4. Max 16 concurrent subscriptions per WS connection.
	for i := 0; i < MaxSubsPerConn; i++ {
		writeFrame(t, conn, ClientFrame{Type: "subscribe", ID: "sub", Topic: makeTopicHex(byte(0x50 + i))})
		if f := readFrame(t, conn); f.Type != "ok" {
			t.Fatalf("subscribe %d failed: %+v", i, f)
		}
	}
	topic17 := makeTopicHex(0x70)
	writeFrame(t, conn, ClientFrame{Type: "subscribe", ID: "sub-17", Topic: topic17})
	errSub := readFrame(t, conn)
	if errSub.Type != "error" || errSub.Code != ErrCodeQuotaExceeded {
		t.Fatalf("expected QUOTA_EXCEEDED on 17th subscription, got %+v", errSub)
	}

	// Unsubscribing one frees a slot for topic17.
	writeFrame(t, conn, ClientFrame{Type: "unsubscribe", ID: "unsub-0", Topic: makeTopicHex(0x50)})
	if f := readFrame(t, conn); f.Type != "ok" {
		t.Fatalf("unsubscribe failed: %+v", f)
	}
	writeFrame(t, conn, ClientFrame{Type: "subscribe", ID: "sub-17-retry", Topic: topic17})
	if f := readFrame(t, conn); f.Type != "ok" {
		t.Fatalf("expected 17th subscribe to succeed after unsubscribe, got %+v", f)
	}
}

func TestPerTopicRateLimiting(t *testing.T) {
	var mu sync.Mutex
	now := time.Date(2026, 12, 17, 20, 0, 0, 0, time.UTC)
	clock := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}

	broker := NewMemoryBroker(WithClock(clock))
	defer func() { _ = broker.Close() }()

	srv, err := NewServer(ServerConfig{
		Broker:           broker,
		Logger:           testLogger(),
		PublishRateLimit: 1.0, // 1 msg/sec
		PublishBurst:     3,   // burst of 3
		Clock:            clock,
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	conn := dialWS(t, ts, "")
	topic := makeTopicHex(0x33)
	payload := EncodePayload([]byte("rate-test"))

	for i := 0; i < 3; i++ {
		writeFrame(t, conn, ClientFrame{Type: "publish", ID: "r", Topic: topic, Payload: payload})
		if f := readFrame(t, conn); f.Type != "ok" {
			t.Fatalf("burst publish %d failed: %+v", i, f)
		}
	}

	// 4th immediate publish is rate-limited.
	writeFrame(t, conn, ClientFrame{Type: "publish", ID: "r-limited", Topic: topic, Payload: payload})
	rlFrame := readFrame(t, conn)
	if rlFrame.Type != "error" || rlFrame.Code != ErrCodeRateLimited {
		t.Fatalf("expected RATE_LIMITED, got %+v", rlFrame)
	}

	// Advancing clock by 1s refills 1 token.
	mu.Lock()
	now = now.Add(time.Second)
	mu.Unlock()

	writeFrame(t, conn, ClientFrame{Type: "publish", ID: "r-after", Topic: topic, Payload: payload})
	if f := readFrame(t, conn); f.Type != "ok" {
		t.Fatalf("expected publish after refill to succeed, got %+v", f)
	}
}

func TestConnectionScopedAck(t *testing.T) {
	broker := NewMemoryBroker()
	defer func() { _ = broker.Close() }()

	srv, err := NewServer(ServerConfig{Broker: broker, Logger: testLogger()})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	topic := makeTopicHex(0x99)
	payload := EncodePayload([]byte("scoped-ack-payload"))

	connA := dialWS(t, ts, "")
	connB := dialWS(t, ts, "")

	// Subscribe connA and publish 1 message.
	writeFrame(t, connA, ClientFrame{Type: "subscribe", ID: "sA", Topic: topic})
	if f := readFrame(t, connA); f.Type != "ok" {
		t.Fatalf("subA failed: %+v", f)
	}
	writeFrame(t, connB, ClientFrame{Type: "publish", ID: "p1", Topic: topic, Payload: payload})
	pubResp := readFrame(t, connB)
	if pubResp.Type != "ok" {
		t.Fatalf("publish failed: %+v", pubResp)
	}
	delivered := readFrame(t, connA)
	if delivered.RelaySeq != pubResp.RelaySeq {
		t.Fatalf("unexpected delivered seq: %+v", delivered)
	}

	// Unsubscribed connB cannot ack topic.
	writeFrame(t, connB, ClientFrame{Type: "ack", ID: "ack-b", Topic: topic, RelaySeq: delivered.RelaySeq})
	errB := readFrame(t, connB)
	if errB.Type != "error" || errB.Code != ErrCodeNotSubscribed {
		t.Fatalf("expected NOT_SUBSCRIBED for unsubscribed connB, got %+v", errB)
	}

	// Subscribed connA cannot ack an undelivered future seq.
	writeFrame(t, connA, ClientFrame{Type: "ack", ID: "ack-future", Topic: topic, RelaySeq: delivered.RelaySeq + 10})
	errFuture := readFrame(t, connA)
	if errFuture.Type != "error" || errFuture.Code != ErrCodeNotSubscribed {
		t.Fatalf("expected NOT_SUBSCRIBED for undelivered seq, got %+v", errFuture)
	}

	// Malformed auth tag rejected with INVALID_FRAME.
	writeFrame(t, connA, ClientFrame{Type: "ack", ID: "ack-bad-auth", Topic: topic, RelaySeq: delivered.RelaySeq, Auth: "not-32-bytes"})
	errAuth := readFrame(t, connA)
	if errAuth.Type != "error" || errAuth.Code != ErrCodeInvalidFrame {
		t.Fatalf("expected INVALID_FRAME for malformed auth, got %+v", errAuth)
	}

	// Valid ack from connA succeeds, and does NOT delete the message for connC.
	writeFrame(t, connA, ClientFrame{Type: "ack", ID: "ack-ok", Topic: topic, RelaySeq: delivered.RelaySeq})
	if f := readFrame(t, connA); f.Type != "ok" || f.RelaySeq != delivered.RelaySeq {
		t.Fatalf("expected ok ack on connA, got %+v", f)
	}

	connC := dialWS(t, ts, "")
	writeFrame(t, connC, ClientFrame{Type: "subscribe", ID: "sC", Topic: topic, AfterSeq: 0})
	if f := readFrame(t, connC); f.Type != "ok" {
		t.Fatalf("subC failed: %+v", f)
	}
	replayC := readFrame(t, connC)
	if replayC.Type != "message" || replayC.RelaySeq != delivered.RelaySeq || replayC.Payload != payload {
		t.Fatalf("expected connC to still receive buffered message after connA ack, got %+v", replayC)
	}
}

func TestGracefulShutdown(t *testing.T) {
	broker := NewMemoryBroker()
	defer func() { _ = broker.Close() }()

	srv, err := NewServer(ServerConfig{Broker: broker, Logger: testLogger()})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	conn := dialWS(t, ts, "")
	writeFrame(t, conn, ClientFrame{Type: "subscribe", ID: "s1", Topic: makeTopicHex(0xAA)})
	if f := readFrame(t, conn); f.Type != "ok" {
		t.Fatalf("subscribe failed: %+v", f)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown returned error: %v", err)
	}

	// Verify JSON encoding never leaks unused fields.
	raw, _ := json.Marshal(ServerFrame{Type: "ok", ID: "s1"})
	if strings.Contains(string(raw), "payload") {
		t.Fatalf("unexpected payload field in ok frame: %s", string(raw))
	}
}
