package relay

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// ServerConfig configures the blind WebSocket relay HTTP server.
type ServerConfig struct {
	Broker           RelayBroker
	Logger           *slog.Logger
	PingPeriod       time.Duration
	PongWait         time.Duration
	WriteWait        time.Duration
	PublishRateLimit float64 // Publishes per second per topic (default 20)
	PublishBurst     int     // Burst allowance per topic (default 32)
	Clock            func() time.Time
}

// Server serves GET /healthz and WS /api/v1/relay/ws.
type Server struct {
	broker     RelayBroker
	logger     *slog.Logger
	pingPeriod time.Duration
	pongWait   time.Duration
	writeWait  time.Duration
	limiter    *TopicRateLimiter
	upgrader   websocket.Upgrader

	mux          *http.ServeMux
	shutdownOnce sync.Once
	shutdownCh   chan struct{}
	connWG       sync.WaitGroup
}

// NewServer creates a new blind relay HTTP/WebSocket server.
func NewServer(cfg ServerConfig) (*Server, error) {
	if cfg.Broker == nil {
		return nil, errors.New("relay broker is required")
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	pingPeriod := cfg.PingPeriod
	if pingPeriod <= 0 {
		pingPeriod = DefaultPingPeriod
	}
	pongWait := cfg.PongWait
	if pongWait <= 0 {
		pongWait = DefaultPongWait
	}
	writeWait := cfg.WriteWait
	if writeWait <= 0 {
		writeWait = DefaultWriteWait
	}
	rateLimit := cfg.PublishRateLimit
	if rateLimit == 0 {
		rateLimit = 20
	}
	burst := cfg.PublishBurst
	if burst == 0 {
		burst = MaxTopicMessages
	}

	s := &Server{
		broker:     cfg.Broker,
		logger:     logger,
		pingPeriod: pingPeriod,
		pongWait:   pongWait,
		writeWait:  writeWait,
		limiter:    NewTopicRateLimiter(rateLimit, burst, cfg.Clock),
		upgrader: websocket.Upgrader{
			ReadBufferSize:  4096,
			WriteBufferSize: 4096,
			// Origin-agnostic blind relay per docs/lotus/wallet-relay-connect.md §3.
			CheckOrigin: func(r *http.Request) bool { return true },
		},
		mux:        http.NewServeMux(),
		shutdownCh: make(chan struct{}),
	}

	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
	s.Register(s.mux)

	return s, nil
}

// Register mounts the blind WebSocket relay endpoints onto mux:
//   - GET /api/v1/relay/ws (canonical path)
//   - GET /relay
//   - GET /ws/relay
func (s *Server) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/relay/ws", s.handleWS)
	mux.HandleFunc("GET /relay", s.handleWS)
	mux.HandleFunc("GET /ws/relay", s.handleWS)
}

// ServeWS upgrades an incoming HTTP request to a blind relay WebSocket session.
func (s *Server) ServeWS(w http.ResponseWriter, r *http.Request) {
	s.handleWS(w, r)
}

// IsWebSocketUpgrade reports whether r is a WebSocket upgrade request.
func IsWebSocketUpgrade(r *http.Request) bool {
	if r == nil {
		return false
	}
	if !strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket") {
		return false
	}
	for _, v := range r.Header.Values("Connection") {
		for _, token := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "upgrade") {
				return true
			}
		}
	}
	return false
}

// Handler returns the http.Handler serving /healthz and /api/v1/relay/ws.
func (s *Server) Handler() http.Handler {
	return s.mux
}

// Shutdown signals all active WebSocket connections to close gracefully and
// waits for them to finish or for ctx to expire.
func (s *Server) Shutdown(ctx context.Context) error {
	s.shutdownOnce.Do(func() {
		close(s.shutdownCh)
	})

	done := make(chan struct{})
	go func() {
		s.connWG.Wait()
		close(done)
	}()

	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// handleHealthz responds strictly with local process health and never probes
// upstream databases or nodes.
func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"ok":true,"service":"lotus-wallet-relay"}`))
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	select {
	case <-s.shutdownCh:
		http.Error(w, "relay shutting down", http.StatusServiceUnavailable)
		return
	default:
	}

	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		s.logger.Debug("websocket upgrade failed", "err", err)
		return
	}

	s.connWG.Add(1)
	defer s.connWG.Done()

	c := &clientConn{
		server:  s,
		conn:    conn,
		writeCh: make(chan ServerFrame, 128),
		done:    make(chan struct{}),
		subs:    make(map[[TopicByteLen]byte]*topicSub),
	}
	c.run(r.Context())
}

type topicSub struct {
	unsub        func()
	cancel       context.CancelFunc
	maxDelivered int64
	ackedSeq     int64
}

type clientConn struct {
	server  *Server
	conn    *websocket.Conn
	writeCh chan ServerFrame

	closeOnce sync.Once
	done      chan struct{}

	subMu sync.Mutex
	subs  map[[TopicByteLen]byte]*topicSub
	subWG sync.WaitGroup
}

func (c *clientConn) closeDone() {
	c.closeOnce.Do(func() {
		close(c.done)
	})
}

func (c *clientConn) send(frame ServerFrame) bool {
	select {
	case <-c.done:
		return false
	case c.writeCh <- frame:
		return true
	}
}

func (c *clientConn) sendError(id, code, msg string) {
	c.send(ServerFrame{
		Type:    "error",
		ID:      id,
		Code:    code,
		Message: msg,
	})
}

func (c *clientConn) run(reqCtx context.Context) {
	var writerWG sync.WaitGroup
	writerWG.Add(1)
	go func() {
		defer writerWG.Done()
		c.writePump()
	}()

	// Close the underlying socket when the server shuts down so ReadMessage unblocks.
	stopShutdownWatch := make(chan struct{})
	go func() {
		select {
		case <-c.server.shutdownCh:
			c.closeDone()
			_ = c.conn.SetReadDeadline(time.Now())
		case <-stopShutdownWatch:
		}
	}()

	c.readPump(reqCtx)

	close(stopShutdownWatch)
	c.closeDone()
	c.cleanupSubs()
	writerWG.Wait()
	_ = c.conn.Close()
}

func (c *clientConn) cleanupSubs() {
	c.subMu.Lock()
	subs := c.subs
	c.subs = make(map[[TopicByteLen]byte]*topicSub)
	c.subMu.Unlock()

	for _, sub := range subs {
		sub.cancel()
		sub.unsub()
	}
	c.subWG.Wait()
}

func (c *clientConn) readPump(reqCtx context.Context) {
	c.conn.SetReadLimit(MaxFrameBytes)
	_ = c.conn.SetReadDeadline(time.Now().Add(c.server.pongWait))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(c.server.pongWait))
	})

	for {
		msgType, data, err := c.conn.ReadMessage()
		if err != nil {
			return
		}
		// Any client traffic proves liveness.
		_ = c.conn.SetReadDeadline(time.Now().Add(c.server.pongWait))

		if msgType != websocket.TextMessage {
			c.sendError("", ErrCodeInvalidFrame, "only UTF-8 JSON text frames are supported")
			continue
		}

		var frame ClientFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			c.sendError("", ErrCodeInvalidFrame, "malformed JSON frame")
			continue
		}

		switch frame.Type {
		case "subscribe":
			c.handleSubscribe(reqCtx, frame)
		case "unsubscribe":
			c.handleUnsubscribe(frame)
		case "publish":
			c.handlePublish(reqCtx, frame)
		case "ack":
			c.handleAck(frame)
		case "ping":
			c.send(ServerFrame{Type: "pong", TS: frame.TS})
		default:
			c.sendError(frame.ID, ErrCodeInvalidFrame, "unknown frame type")
		}
	}
}

func (c *clientConn) writePump() {
	ticker := time.NewTicker(c.server.pingPeriod)
	defer ticker.Stop()

	for {
		select {
		case frame := <-c.writeCh:
			_ = c.conn.SetWriteDeadline(time.Now().Add(c.server.writeWait))
			if err := c.conn.WriteJSON(frame); err != nil {
				c.closeDone()
				_ = c.conn.Close()
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(c.server.writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				c.closeDone()
				_ = c.conn.Close()
				return
			}
		case <-c.done:
			_ = c.conn.SetWriteDeadline(time.Now().Add(c.server.writeWait))
			_ = c.conn.WriteMessage(
				websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseGoingAway, "relay closing"),
			)
			return
		}
	}
}

func (c *clientConn) handleSubscribe(ctx context.Context, frame ClientFrame) {
	topic, err := ParseTopicHex(frame.Topic)
	if err != nil {
		c.sendError(frame.ID, ErrCodeInvalidFrame, err.Error())
		return
	}
	if frame.AfterSeq < 0 {
		c.sendError(frame.ID, ErrCodeInvalidFrame, "afterSeq must be non-negative")
		return
	}

	c.subMu.Lock()
	existing, alreadySub := c.subs[topic]
	if !alreadySub && len(c.subs) >= MaxSubsPerConn {
		c.subMu.Unlock()
		c.sendError(frame.ID, ErrCodeQuotaExceeded, "maximum concurrent subscriptions reached")
		return
	}
	if alreadySub {
		effectiveAfter := frame.AfterSeq
		if existing.ackedSeq > effectiveAfter {
			effectiveAfter = existing.ackedSeq
		}
		if existing.maxDelivered > effectiveAfter {
			effectiveAfter = existing.maxDelivered
		}
		c.subMu.Unlock()

		buffered, err := c.server.broker.FetchAfter(ctx, topic, effectiveAfter)
		if err != nil {
			c.sendError(frame.ID, ErrCodeInternalError, "failed to fetch buffered messages")
			return
		}
		c.send(ServerFrame{Type: "ok", ID: frame.ID})
		for _, m := range buffered {
			c.deliverToSub(existing, m)
		}
		return
	}
	c.subMu.Unlock()

	subCtx, cancel := context.WithCancel(context.Background())
	ch, unsub, err := c.server.broker.Subscribe(subCtx, topic)
	if err != nil {
		cancel()
		c.sendError(frame.ID, ErrCodeInternalError, "failed to subscribe")
		return
	}

	buffered, err := c.server.broker.FetchAfter(ctx, topic, frame.AfterSeq)
	if err != nil {
		cancel()
		unsub()
		c.sendError(frame.ID, ErrCodeInternalError, "failed to fetch buffered messages")
		return
	}

	sub := &topicSub{
		unsub:  unsub,
		cancel: cancel,
	}

	c.subMu.Lock()
	if len(c.subs) >= MaxSubsPerConn {
		c.subMu.Unlock()
		cancel()
		unsub()
		c.sendError(frame.ID, ErrCodeQuotaExceeded, "maximum concurrent subscriptions reached")
		return
	}
	c.subs[topic] = sub
	c.subMu.Unlock()

	c.send(ServerFrame{Type: "ok", ID: frame.ID})

	// Deliver buffered offline mailbox messages first in ascending sequence order.
	for _, m := range buffered {
		c.deliverToSub(sub, m)
	}

	// Start live forwarder after replay; duplicate seqs already delivered are skipped.
	c.subWG.Add(1)
	go func() {
		defer c.subWG.Done()
		for {
			select {
			case <-subCtx.Done():
				return
			case <-c.done:
				return
			case msg, ok := <-ch:
				if !ok {
					return
				}
				c.deliverToSub(sub, msg)
			}
		}
	}()
}

func (c *clientConn) deliverToSub(sub *topicSub, msg Message) {
	c.subMu.Lock()
	if msg.Seq <= sub.maxDelivered || msg.Seq <= sub.ackedSeq {
		c.subMu.Unlock()
		return
	}
	sub.maxDelivered = msg.Seq
	c.subMu.Unlock()

	c.send(ServerFrame{
		Type:        "message",
		Topic:       FormatTopicHex(msg.Topic),
		RelaySeq:    msg.Seq,
		Payload:     EncodePayload(msg.Ciphertext),
		PublishedAt: msg.PublishedAt.UnixMilli(),
	})
}

func (c *clientConn) handleUnsubscribe(frame ClientFrame) {
	topic, err := ParseTopicHex(frame.Topic)
	if err != nil {
		c.sendError(frame.ID, ErrCodeInvalidFrame, err.Error())
		return
	}

	c.subMu.Lock()
	sub, ok := c.subs[topic]
	if ok {
		delete(c.subs, topic)
	}
	c.subMu.Unlock()

	if ok {
		sub.cancel()
		sub.unsub()
	}

	c.send(ServerFrame{Type: "ok", ID: frame.ID})
}

func (c *clientConn) handlePublish(ctx context.Context, frame ClientFrame) {
	topic, err := ParseTopicHex(frame.Topic)
	if err != nil {
		c.sendError(frame.ID, ErrCodeInvalidFrame, err.Error())
		return
	}

	ciphertext, err := DecodePayload(frame.Payload)
	if err != nil {
		c.sendError(frame.ID, ErrCodeInvalidFrame, err.Error())
		return
	}

	if !c.server.limiter.Allow(topic) {
		c.sendError(frame.ID, ErrCodeRateLimited, "topic publish rate limit exceeded")
		return
	}

	ttl := ClampTTL(frame.TTLSec)
	msg, err := c.server.broker.Publish(ctx, topic, ciphertext, ttl)
	if err != nil {
		if errors.Is(err, ErrQuotaExceeded) {
			c.sendError(frame.ID, ErrCodeQuotaExceeded, "topic buffer limit reached")
			return
		}
		c.server.logger.Warn("broker publish failed", "err", err)
		c.sendError(frame.ID, ErrCodeInternalError, "publish failed")
		return
	}

	c.send(ServerFrame{
		Type:     "ok",
		ID:       frame.ID,
		RelaySeq: msg.Seq,
	})
}

func (c *clientConn) handleAck(frame ClientFrame) {
	topic, err := ParseTopicHex(frame.Topic)
	if err != nil {
		c.sendError(frame.ID, ErrCodeInvalidFrame, err.Error())
		return
	}
	if frame.RelaySeq <= 0 {
		c.sendError(frame.ID, ErrCodeInvalidFrame, "relaySeq must be positive")
		return
	}
	if err := ValidateAuthTag(frame.Auth); err != nil {
		c.sendError(frame.ID, ErrCodeInvalidFrame, err.Error())
		return
	}

	// Connection-scoped ack: only advance this connection's cursor for topics
	// subscribed on this connection and sequences already delivered to it.
	c.subMu.Lock()
	sub, ok := c.subs[topic]
	if !ok {
		c.subMu.Unlock()
		c.sendError(frame.ID, ErrCodeNotSubscribed, "topic is not subscribed on this connection")
		return
	}
	if frame.RelaySeq > sub.maxDelivered {
		c.subMu.Unlock()
		c.sendError(frame.ID, ErrCodeNotSubscribed, "relaySeq has not been delivered on this connection")
		return
	}
	if frame.RelaySeq > sub.ackedSeq {
		sub.ackedSeq = frame.RelaySeq
	}
	c.subMu.Unlock()

	if frame.ID != "" {
		c.send(ServerFrame{
			Type:     "ok",
			ID:       frame.ID,
			RelaySeq: frame.RelaySeq,
		})
	}
}
