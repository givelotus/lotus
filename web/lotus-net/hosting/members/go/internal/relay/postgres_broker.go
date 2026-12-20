package relay

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// RelayMessagesSchemaSQL defines the UNLOGGED Postgres table and indexes used
// by PostgresBroker for ephemeral blind message buffering.
const RelayMessagesSchemaSQL = `
CREATE UNLOGGED TABLE IF NOT EXISTS relay_messages (
	topic      BYTEA       NOT NULL,
	seq        BIGSERIAL   PRIMARY KEY,
	ciphertext BYTEA       NOT NULL,
	created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
	expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_relay_messages_topic_seq
	ON relay_messages (topic, seq);

CREATE INDEX IF NOT EXISTS idx_relay_messages_expires_at
	ON relay_messages (expires_at);
`

// ShardForTopic maps a 32-byte topic deterministically and uniformly into
// [0, NumNotifyShards).
func ShardForTopic(topic [TopicByteLen]byte) int {
	sum := sha256.Sum256(topic[:])
	return int(sum[0] % NumNotifyShards)
}

// ShardChannel returns the Postgres LISTEN/NOTIFY channel name for shard.
func ShardChannel(shard int) string {
	return fmt.Sprintf("relay_shard_%d", shard)
}

// FormatNotifyPayload encodes a topic and sequence number into a compact
// Postgres NOTIFY payload (<64-hex>:<seq>). Ciphertext is never placed in
// NOTIFY payloads.
func FormatNotifyPayload(topic [TopicByteLen]byte, seq int64) string {
	return FormatTopicHex(topic) + ":" + strconv.FormatInt(seq, 10)
}

// ParseNotifyPayload decodes a Postgres NOTIFY payload produced by
// FormatNotifyPayload.
func ParseNotifyPayload(payload string) ([TopicByteLen]byte, int64, error) {
	var zero [TopicByteLen]byte
	sep := strings.IndexByte(payload, ':')
	if sep != TopicHexLen || sep == len(payload)-1 {
		return zero, 0, errors.New("malformed notify payload")
	}
	topic, err := ParseTopicHex(payload[:sep])
	if err != nil {
		return zero, 0, err
	}
	seq, err := strconv.ParseInt(payload[sep+1:], 10, 64)
	if err != nil || seq <= 0 {
		return zero, 0, errors.New("invalid notify sequence")
	}
	return topic, seq, nil
}

func topicAdvisoryLockKey(topic [TopicByteLen]byte) int64 {
	return int64(binary.BigEndian.Uint64(topic[:8]))
}

// PostgresBrokerConfig configures a PostgresBroker.
type PostgresBrokerConfig struct {
	DatabaseURL    string
	ReaperInterval time.Duration
	Logger         *slog.Logger
}

// PostgresBroker is a multi-replica RelayBroker backed by a Postgres UNLOGGED
// table (`relay_messages`) and 64 hash-sharded `LISTEN/NOTIFY` channels
// (`relay_shard_0..63`) with a background TTL reaper.
type PostgresBroker struct {
	pool           *pgxpool.Pool
	connString     string
	reaperInterval time.Duration
	logger         *slog.Logger

	mu     sync.RWMutex
	closed bool
	subs   map[[TopicByteLen]byte]map[chan Message]struct{}

	cancel context.CancelFunc
	wg     sync.WaitGroup
}

// NewPostgresBroker connects to Postgres, ensures the UNLOGGED schema exists,
// and starts the 64-shard LISTEN loop and TTL reaper goroutine.
func NewPostgresBroker(ctx context.Context, cfg PostgresBrokerConfig) (*PostgresBroker, error) {
	if cfg.DatabaseURL == "" {
		return nil, errors.New("database URL is required")
	}
	if cfg.ReaperInterval <= 0 {
		cfg.ReaperInterval = 30 * time.Second
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}

	pool, err := pgxpool.New(ctx, cfg.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("create pgx pool: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping postgres: %w", err)
	}

	var tableExists bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('public.relay_messages') IS NOT NULL`).Scan(&tableExists); err != nil {
		pool.Close()
		return nil, fmt.Errorf("check relay_messages schema: %w", err)
	}
	if !tableExists {
		if _, err := pool.Exec(ctx, RelayMessagesSchemaSQL); err != nil {
			pool.Close()
			return nil, fmt.Errorf("ensure relay_messages schema: %w", err)
		}
	}

	runCtx, cancel := context.WithCancel(context.Background())
	b := &PostgresBroker{
		pool:           pool,
		connString:     cfg.DatabaseURL,
		reaperInterval: cfg.ReaperInterval,
		logger:         logger,
		subs:           make(map[[TopicByteLen]byte]map[chan Message]struct{}),
		cancel:         cancel,
	}

	b.wg.Add(2)
	go b.listenLoop(runCtx)
	go b.reaperLoop(runCtx)

	return b, nil
}

// Publish persists ciphertext in `relay_messages`, enforcing the per-topic
// 32-message and 256 KiB quotas under a per-topic transaction advisory lock,
// and emits a compact `pg_notify` on `relay_shard_<h>`.
func (b *PostgresBroker) Publish(ctx context.Context, topic [TopicByteLen]byte, ciphertext []byte, ttl time.Duration) (Message, error) {
	b.mu.RLock()
	closed := b.closed
	b.mu.RUnlock()
	if closed {
		return Message{}, ErrBrokerClosed
	}

	tx, err := b.pool.Begin(ctx)
	if err != nil {
		return Message{}, fmt.Errorf("begin publish tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, topicAdvisoryLockKey(topic)); err != nil {
		return Message{}, fmt.Errorf("advisory lock: %w", err)
	}

	if _, err := tx.Exec(ctx, `DELETE FROM relay_messages WHERE topic = $1 AND expires_at < now()`, topic[:]); err != nil {
		return Message{}, fmt.Errorf("prune expired topic messages: %w", err)
	}

	var count int
	var totalBytes int
	if err := tx.QueryRow(
		ctx,
		`SELECT COUNT(*), COALESCE(SUM(octet_length(ciphertext)), 0) FROM relay_messages WHERE topic = $1 AND expires_at >= now()`,
		topic[:],
	).Scan(&count, &totalBytes); err != nil {
		return Message{}, fmt.Errorf("check topic quota: %w", err)
	}
	if count >= MaxTopicMessages || totalBytes+len(ciphertext) > MaxTopicBytes {
		return Message{}, ErrQuotaExceeded
	}

	ttlMs := ttl.Milliseconds()
	if ttlMs <= 0 {
		ttlMs = int64(MinTTLSec) * 1000
	}

	var seq int64
	var publishedAt, expiresAt time.Time
	if err := tx.QueryRow(
		ctx,
		`INSERT INTO relay_messages (topic, ciphertext, expires_at)
		 VALUES ($1, $2, now() + ($3 * interval '1 millisecond'))
		 RETURNING seq, created_at, expires_at`,
		topic[:],
		ciphertext,
		ttlMs,
	).Scan(&seq, &publishedAt, &expiresAt); err != nil {
		return Message{}, fmt.Errorf("insert relay message: %w", err)
	}

	channel := ShardChannel(ShardForTopic(topic))
	notifyPayload := FormatNotifyPayload(topic, seq)
	if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, channel, notifyPayload); err != nil {
		return Message{}, fmt.Errorf("pg_notify: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return Message{}, fmt.Errorf("commit publish tx: %w", err)
	}

	payloadCopy := make([]byte, len(ciphertext))
	copy(payloadCopy, ciphertext)

	return Message{
		Topic:       topic,
		Seq:         seq,
		Ciphertext:  payloadCopy,
		PublishedAt: publishedAt.UTC(),
		ExpiresAt:   expiresAt.UTC(),
	}, nil
}

// Subscribe registers a local delivery channel for topic. Notifications arriving
// on the topic's Postgres LISTEN shard are fetched and fanned out to subscribers.
func (b *PostgresBroker) Subscribe(ctx context.Context, topic [TopicByteLen]byte) (<-chan Message, func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	if b.closed {
		return nil, nil, ErrBrokerClosed
	}

	ch := make(chan Message, subscriberBufferSize)
	if b.subs[topic] == nil {
		b.subs[topic] = make(map[chan Message]struct{})
	}
	b.subs[topic][ch] = struct{}{}

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			b.mu.Lock()
			defer b.mu.Unlock()
			if set, ok := b.subs[topic]; ok {
				if _, exists := set[ch]; exists {
					delete(set, ch)
					close(ch)
				}
				if len(set) == 0 {
					delete(b.subs, topic)
				}
			}
		})
	}

	return ch, unsub, nil
}

// FetchAfter retrieves non-expired buffered messages for topic with Seq > afterSeq.
func (b *PostgresBroker) FetchAfter(ctx context.Context, topic [TopicByteLen]byte, afterSeq int64) ([]Message, error) {
	b.mu.RLock()
	closed := b.closed
	b.mu.RUnlock()
	if closed {
		return nil, ErrBrokerClosed
	}

	rows, err := b.pool.Query(
		ctx,
		`SELECT seq, ciphertext, created_at, expires_at
		 FROM relay_messages
		 WHERE topic = $1 AND seq > $2 AND expires_at >= now()
		 ORDER BY seq ASC
		 LIMIT $3`,
		topic[:],
		afterSeq,
		MaxTopicMessages,
	)
	if err != nil {
		return nil, fmt.Errorf("fetch messages: %w", err)
	}
	defer rows.Close()

	var msgs []Message
	for rows.Next() {
		var seq int64
		var ct []byte
		var publishedAt, expiresAt time.Time
		if err := rows.Scan(&seq, &ct, &publishedAt, &expiresAt); err != nil {
			return nil, fmt.Errorf("scan message: %w", err)
		}
		msgs = append(msgs, Message{
			Topic:       topic,
			Seq:         seq,
			Ciphertext:  ct,
			PublishedAt: publishedAt.UTC(),
			ExpiresAt:   expiresAt.UTC(),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate messages: %w", err)
	}
	return msgs, nil
}

// Close shuts down the listener, TTL reaper, subscriber channels, and connection pool.
func (b *PostgresBroker) Close() error {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return nil
	}
	b.closed = true
	for topic, set := range b.subs {
		for ch := range set {
			close(ch)
		}
		delete(b.subs, topic)
	}
	b.mu.Unlock()

	b.cancel()
	b.wg.Wait()
	b.pool.Close()
	return nil
}

func (b *PostgresBroker) hasSubscribers(topic [TopicByteLen]byte) bool {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return len(b.subs[topic]) > 0
}

func (b *PostgresBroker) dispatchLocal(msg Message) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	if b.closed {
		return
	}
	for ch := range b.subs[msg.Topic] {
		select {
		case ch <- cloneMessage(msg):
		default:
		}
	}
}

func (b *PostgresBroker) listenLoop(ctx context.Context) {
	defer b.wg.Done()
	backoff := 250 * time.Millisecond
	const maxBackoff = 5 * time.Second

	for {
		if ctx.Err() != nil {
			return
		}
		err := b.runListenSession(ctx)
		if ctx.Err() != nil {
			return
		}
		b.logger.Warn("postgres LISTEN session interrupted, reconnecting", "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		backoff *= 2
		if backoff > maxBackoff {
			backoff = maxBackoff
		}
	}
}

func (b *PostgresBroker) runListenSession(ctx context.Context) error {
	conn, err := pgx.Connect(ctx, b.connString)
	if err != nil {
		return fmt.Errorf("connect listener: %w", err)
	}
	defer func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = conn.Close(closeCtx)
	}()

	for shard := 0; shard < NumNotifyShards; shard++ {
		if _, err := conn.Exec(ctx, "LISTEN "+ShardChannel(shard)); err != nil {
			return fmt.Errorf("listen shard %d: %w", shard, err)
		}
	}

	for {
		notif, err := conn.WaitForNotification(ctx)
		if err != nil {
			return err
		}
		topic, seq, err := ParseNotifyPayload(notif.Payload)
		if err != nil {
			continue
		}
		if !b.hasSubscribers(topic) {
			continue
		}
		msg, ok, err := b.fetchSingle(ctx, topic, seq)
		if err != nil {
			b.logger.Warn("failed fetching notified message", "err", err)
			continue
		}
		if ok {
			b.dispatchLocal(msg)
		}
	}
}

func (b *PostgresBroker) fetchSingle(ctx context.Context, topic [TopicByteLen]byte, seq int64) (Message, bool, error) {
	fetchCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	var ct []byte
	var publishedAt, expiresAt time.Time
	err := b.pool.QueryRow(
		fetchCtx,
		`SELECT ciphertext, created_at, expires_at
		 FROM relay_messages
		 WHERE topic = $1 AND seq = $2 AND expires_at >= now()`,
		topic[:],
		seq,
	).Scan(&ct, &publishedAt, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Message{}, false, nil
	}
	if err != nil {
		return Message{}, false, err
	}
	return Message{
		Topic:       topic,
		Seq:         seq,
		Ciphertext:  ct,
		PublishedAt: publishedAt.UTC(),
		ExpiresAt:   expiresAt.UTC(),
	}, true, nil
}

func (b *PostgresBroker) reaperLoop(ctx context.Context) {
	defer b.wg.Done()
	ticker := time.NewTicker(b.reaperInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			reapCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			if _, err := b.pool.Exec(reapCtx, `DELETE FROM relay_messages WHERE expires_at < now()`); err != nil && ctx.Err() == nil {
				b.logger.Warn("ttl reaper delete failed", "err", err)
			}
			cancel()
		}
	}
}
