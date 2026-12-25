package chronik

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/givelotus/lotus/sdk/go/address"
)

// WsConfig configures a Chronik WebSocket subscription session.
type WsConfig struct {
	// OnBlock is called for every block event (connect, disconnect, finalize, invalidate).
	OnBlock func(BlockEvent)
	// OnBlockDisconnected is called specifically on chain reorgs (BLK_DISCONNECTED / BLK_INVALIDATED).
	OnBlockDisconnected func(BlockEvent)
	// OnTx is called for every transaction event (mempool add/remove, confirm, Snowstorm status change).
	OnTx func(TxEvent)
	// OnEvent is called for every decoded WsEvent (including Error frames).
	OnEvent func(WsEvent)
	// OnError is called on transport or decode errors.
	OnError func(error)
	// OnConnect is called each time the WebSocket connects (initial + reconnects).
	OnConnect func()
	// OnReconnect is called after a successful reconnect following a dropped socket.
	OnReconnect func()
	// AutoReconnect enables exponential-backoff reconnection and automatic re-subscription.
	// Defaults to true when InitialReconnectDelay >= 0 and DisableAutoReconnect is false.
	DisableAutoReconnect bool
	// InitialReconnectDelay defaults to 500ms.
	InitialReconnectDelay time.Duration
	// MaxReconnectDelay defaults to 30s.
	MaxReconnectDelay time.Duration
}

type wsSubKind int

const (
	wsSubBlocks wsSubKind = iota
	wsSubScript
	wsSubTokenID
	wsSubTxID
)

type wsSubEntry struct {
	kind       wsSubKind
	scriptType ScriptType
	payload    []byte
	id         string
}

func (s wsSubEntry) key() string {
	switch s.kind {
	case wsSubBlocks:
		return "blocks"
	case wsSubScript:
		return fmt.Sprintf("script:%s:%x", s.scriptType, s.payload)
	case wsSubTokenID:
		return "token:" + strings.ToLower(s.id)
	case wsSubTxID:
		return "txid:" + strings.ToLower(s.id)
	default:
		return ""
	}
}

func (s wsSubEntry) encode(isUnsub bool) []byte {
	switch s.kind {
	case wsSubBlocks:
		return encodeWsSubBlocks(isUnsub)
	case wsSubScript:
		return encodeWsSubScript(s.scriptType, s.payload, isUnsub)
	case wsSubTokenID:
		return encodeWsSubTokenID(s.id, isUnsub)
	case wsSubTxID:
		return encodeWsSubTxID(s.id, isUnsub)
	default:
		return nil
	}
}

// Subscription manages a live Chronik WebSocket connection with re-subscription on reconnect.
type Subscription struct {
	wsURL     string
	hashOrder HashOrder
	cfg       WsConfig

	ctx    context.Context
	cancel context.CancelFunc

	mu     sync.Mutex
	conn   *websocket.Conn
	subs   map[string]wsSubEntry
	closed bool

	done chan struct{}
}

// Subscribe opens a Chronik WebSocket session to <baseURL>/ws and starts the
// background reader/reconnector loop. Call SubscribeBlocks / SubscribeBranch /
// SubscribeTokenID on the returned *Subscription, and Close() when finished.
func (c *Client) Subscribe(ctx context.Context, cfg WsConfig) (*Subscription, error) {
	wsURL, err := deriveWsURL(c.baseURL)
	if err != nil {
		return nil, err
	}
	if cfg.InitialReconnectDelay <= 0 {
		cfg.InitialReconnectDelay = 500 * time.Millisecond
	}
	if cfg.MaxReconnectDelay <= 0 {
		cfg.MaxReconnectDelay = 30 * time.Second
	}

	subCtx, cancel := context.WithCancel(ctx)
	s := &Subscription{
		wsURL:     wsURL,
		hashOrder: c.hashOrder,
		cfg:       cfg,
		ctx:       subCtx,
		cancel:    cancel,
		subs:      make(map[string]wsSubEntry),
		done:      make(chan struct{}),
	}

	conn, err := s.dial(subCtx)
	if err != nil {
		cancel()
		return nil, err
	}
	s.mu.Lock()
	s.conn = conn
	s.mu.Unlock()
	if s.cfg.OnConnect != nil {
		s.cfg.OnConnect()
	}

	go s.runLoop()
	return s, nil
}

// SubscribeBlocks subscribes to block connect/disconnect/finalize notifications.
func (s *Subscription) SubscribeBlocks(ctx context.Context) error {
	return s.addSub(ctx, wsSubEntry{kind: wsSubBlocks})
}

// UnsubscribeBlocks unsubscribes from block notifications.
func (s *Subscription) UnsubscribeBlocks(ctx context.Context) error {
	return s.removeSub(ctx, wsSubEntry{kind: wsSubBlocks})
}

// SubscribeScript subscribes to transactions touching the given script type and raw payload.
func (s *Subscription) SubscribeScript(ctx context.Context, scriptType ScriptType, payload []byte) error {
	cp := append([]byte(nil), payload...)
	return s.addSub(ctx, wsSubEntry{kind: wsSubScript, scriptType: scriptType, payload: cp})
}

// SubscribeBranch subscribes to transactions touching a 32-byte Lotus branch root.
func (s *Subscription) SubscribeBranch(ctx context.Context, branchRoot [32]byte) error {
	return s.SubscribeScript(ctx, ScriptTypeBranch, branchRoot[:])
}

// UnsubscribeBranch stops notifications for a 32-byte Lotus branch root.
func (s *Subscription) UnsubscribeBranch(ctx context.Context, branchRoot [32]byte) error {
	return s.removeSub(ctx, wsSubEntry{kind: wsSubScript, scriptType: ScriptTypeBranch, payload: branchRoot[:]})
}

// SubscribeAddress subscribes to transactions touching a Lotus address.
func (s *Subscription) SubscribeAddress(ctx context.Context, addr address.Address) error {
	return s.SubscribeBranch(ctx, addr.BranchRoot())
}

// SubscribeTokenID subscribes to transactions minting, sending, or burning tokenID (hex).
func (s *Subscription) SubscribeTokenID(ctx context.Context, tokenID string) error {
	if _, err := hex.DecodeString(tokenID); err != nil {
		return fmt.Errorf("chronik: invalid tokenID hex: %w", err)
	}
	return s.addSub(ctx, wsSubEntry{kind: wsSubTokenID, id: tokenID})
}

// SubscribeTxID subscribes to confirmation and Snowstorm status updates for a txid (hex).
func (s *Subscription) SubscribeTxID(ctx context.Context, txid string) error {
	if _, err := hex.DecodeString(txid); err != nil {
		return fmt.Errorf("chronik: invalid txid hex: %w", err)
	}
	return s.addSub(ctx, wsSubEntry{kind: wsSubTxID, id: txid})
}

// Close shuts down the WebSocket subscription and waits for the loop to exit.
func (s *Subscription) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		<-s.done
		return nil
	}
	s.closed = true
	conn := s.conn
	s.conn = nil
	s.mu.Unlock()

	s.cancel()
	var err error
	if conn != nil {
		err = conn.Close(websocket.StatusNormalClosure, "client closing")
	}
	<-s.done
	return err
}

func (s *Subscription) addSub(ctx context.Context, entry wsSubEntry) error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return errors.New("chronik: subscription closed")
	}
	s.subs[entry.key()] = entry
	conn := s.conn
	s.mu.Unlock()

	if conn == nil {
		return nil
	}
	return conn.Write(ctx, websocket.MessageBinary, entry.encode(false))
}

func (s *Subscription) removeSub(ctx context.Context, entry wsSubEntry) error {
	s.mu.Lock()
	delete(s.subs, entry.key())
	conn := s.conn
	s.mu.Unlock()

	if conn == nil {
		return nil
	}
	return conn.Write(ctx, websocket.MessageBinary, entry.encode(true))
}

func (s *Subscription) dial(ctx context.Context) (*websocket.Conn, error) {
	conn, _, err := websocket.Dial(ctx, s.wsURL, nil)
	if err != nil {
		return nil, err
	}
	return conn, nil
}

func (s *Subscription) runLoop() {
	defer close(s.done)
	delay := s.cfg.InitialReconnectDelay

	for {
		s.mu.Lock()
		conn := s.conn
		closed := s.closed
		s.mu.Unlock()
		if closed || s.ctx.Err() != nil {
			return
		}

		if conn == nil {
			if s.cfg.DisableAutoReconnect {
				return
			}
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(delay):
			}
			newConn, err := s.dial(s.ctx)
			if err != nil {
				if s.cfg.OnError != nil {
					s.cfg.OnError(err)
				}
				delay *= 2
				if delay > s.cfg.MaxReconnectDelay {
					delay = s.cfg.MaxReconnectDelay
				}
				continue
			}
			delay = s.cfg.InitialReconnectDelay
			s.mu.Lock()
			if s.closed {
				s.mu.Unlock()
				_ = newConn.Close(websocket.StatusNormalClosure, "closed")
				return
			}
			s.conn = newConn
			snapshot := make([]wsSubEntry, 0, len(s.subs))
			for _, sub := range s.subs {
				snapshot = append(snapshot, sub)
			}
			s.mu.Unlock()

			// Re-send all active subscriptions after reconnect.
			resubFailed := false
			for _, sub := range snapshot {
				if err := newConn.Write(s.ctx, websocket.MessageBinary, sub.encode(false)); err != nil {
					resubFailed = true
					if s.cfg.OnError != nil {
						s.cfg.OnError(err)
					}
					break
				}
			}
			if resubFailed {
				_ = newConn.Close(websocket.StatusInternalError, "resubscribe failed")
				s.mu.Lock()
				if s.conn == newConn {
					s.conn = nil
				}
				s.mu.Unlock()
				continue
			}
			if s.cfg.OnConnect != nil {
				s.cfg.OnConnect()
			}
			if s.cfg.OnReconnect != nil {
				s.cfg.OnReconnect()
			}
			conn = newConn
		}

		_, data, err := conn.Read(s.ctx)
		if err != nil {
			_ = conn.Close(websocket.StatusNormalClosure, "")
			s.mu.Lock()
			if s.conn == conn {
				s.conn = nil
			}
			closed = s.closed
			s.mu.Unlock()
			if closed || s.ctx.Err() != nil {
				return
			}
			if s.cfg.OnError != nil {
				s.cfg.OnError(err)
			}
			if s.cfg.DisableAutoReconnect {
				return
			}
			continue
		}

		ev, err := decodeWsMsg(data, s.hashOrder)
		if err != nil {
			if s.cfg.OnError != nil {
				s.cfg.OnError(err)
			}
			continue
		}
		s.dispatch(ev)
	}
}

func (s *Subscription) dispatch(ev WsEvent) {
	if s.cfg.OnEvent != nil {
		s.cfg.OnEvent(ev)
	}
	if ev.Block != nil {
		if s.cfg.OnBlock != nil {
			s.cfg.OnBlock(*ev.Block)
		}
		if ev.Block.Type.IsReorg() && s.cfg.OnBlockDisconnected != nil {
			s.cfg.OnBlockDisconnected(*ev.Block)
		}
	}
	if ev.Tx != nil && s.cfg.OnTx != nil {
		s.cfg.OnTx(*ev.Tx)
	}
}

func deriveWsURL(baseURL string) (string, error) {
	u, err := url.Parse(baseURL)
	if err != nil {
		return "", fmt.Errorf("chronik: invalid url %q: %w", baseURL, err)
	}
	switch strings.ToLower(u.Scheme) {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	case "ws", "wss":
	default:
		return "", fmt.Errorf("chronik: unsupported url scheme %q", u.Scheme)
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/ws"
	return u.String(), nil
}
