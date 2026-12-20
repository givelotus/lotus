package relay

import (
	"context"
	"sync"
	"time"
)

const subscriberBufferSize = 64

// MemoryBroker is an in-process RelayBroker implementation for unit tests and
// single-node local development.
type MemoryBroker struct {
	mu       sync.Mutex
	closed   bool
	nextSeq  int64
	messages map[[TopicByteLen]byte][]Message
	subs     map[[TopicByteLen]byte]map[chan Message]struct{}
	now      func() time.Time

	reaperCancel context.CancelFunc
	reaperWG     sync.WaitGroup
}

// MemoryBrokerOption configures a MemoryBroker.
type MemoryBrokerOption func(*MemoryBroker)

// WithClock overrides the clock used for message timestamps and TTL expiry.
func WithClock(now func() time.Time) MemoryBrokerOption {
	return func(b *MemoryBroker) {
		if now != nil {
			b.now = now
		}
	}
}

// NewMemoryBroker creates a new in-memory RelayBroker.
func NewMemoryBroker(opts ...MemoryBrokerOption) *MemoryBroker {
	b := &MemoryBroker{
		messages: make(map[[TopicByteLen]byte][]Message),
		subs:     make(map[[TopicByteLen]byte]map[chan Message]struct{}),
		now:      time.Now,
	}
	for _, opt := range opts {
		opt(b)
	}
	return b
}

// StartReaper starts a background goroutine that periodically removes expired
// messages from all topics until Close is called or ctx is cancelled.
func (b *MemoryBroker) StartReaper(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 30 * time.Second
	}
	rctx, cancel := context.WithCancel(ctx)
	b.mu.Lock()
	b.reaperCancel = cancel
	b.mu.Unlock()

	b.reaperWG.Add(1)
	go func() {
		defer b.reaperWG.Done()
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-rctx.Done():
				return
			case <-ticker.C:
				b.ReapExpired()
			}
		}
	}()
}

// ReapExpired deletes all expired messages across all topics.
func (b *MemoryBroker) ReapExpired() int {
	b.mu.Lock()
	defer b.mu.Unlock()

	now := b.now().UTC()
	removed := 0
	for topic, msgs := range b.messages {
		kept := pruneExpiredLocked(msgs, now)
		removed += len(msgs) - len(kept)
		if len(kept) == 0 {
			delete(b.messages, topic)
		} else {
			b.messages[topic] = kept
		}
	}
	return removed
}

// Publish stores ciphertext on topic (enforcing per-topic quotas) and delivers
// to all active subscribers.
func (b *MemoryBroker) Publish(ctx context.Context, topic [TopicByteLen]byte, ciphertext []byte, ttl time.Duration) (Message, error) {
	if err := ctx.Err(); err != nil {
		return Message{}, err
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	if b.closed {
		return Message{}, ErrBrokerClosed
	}

	now := b.now().UTC()
	msgs := pruneExpiredLocked(b.messages[topic], now)

	totalBytes := 0
	for _, m := range msgs {
		totalBytes += len(m.Ciphertext)
	}
	if len(msgs) >= MaxTopicMessages || totalBytes+len(ciphertext) > MaxTopicBytes {
		b.messages[topic] = msgs
		return Message{}, ErrQuotaExceeded
	}

	b.nextSeq++
	payloadCopy := make([]byte, len(ciphertext))
	copy(payloadCopy, ciphertext)

	msg := Message{
		Topic:       topic,
		Seq:         b.nextSeq,
		Ciphertext:  payloadCopy,
		PublishedAt: now,
		ExpiresAt:   now.Add(ttl),
	}
	b.messages[topic] = append(msgs, msg)

	for ch := range b.subs[topic] {
		select {
		case ch <- cloneMessage(msg):
		default:
			// Slow consumer; client will catch up via afterSeq on reconnect.
		}
	}

	return cloneMessage(msg), nil
}

// Subscribe registers a live delivery channel for topic.
func (b *MemoryBroker) Subscribe(ctx context.Context, topic [TopicByteLen]byte) (<-chan Message, func(), error) {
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

// FetchAfter returns all non-expired messages for topic with Seq > afterSeq.
func (b *MemoryBroker) FetchAfter(ctx context.Context, topic [TopicByteLen]byte, afterSeq int64) ([]Message, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	b.mu.Lock()
	defer b.mu.Unlock()

	if b.closed {
		return nil, ErrBrokerClosed
	}

	now := b.now().UTC()
	msgs := pruneExpiredLocked(b.messages[topic], now)
	if len(msgs) == 0 {
		delete(b.messages, topic)
		return nil, nil
	}
	b.messages[topic] = msgs

	var out []Message
	for _, m := range msgs {
		if m.Seq > afterSeq {
			out = append(out, cloneMessage(m))
		}
	}
	return out, nil
}

// Close stops the reaper and closes all active subscriber channels.
func (b *MemoryBroker) Close() error {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return nil
	}
	b.closed = true
	cancel := b.reaperCancel
	for topic, set := range b.subs {
		for ch := range set {
			close(ch)
		}
		delete(b.subs, topic)
	}
	b.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	b.reaperWG.Wait()
	return nil
}

func pruneExpiredLocked(msgs []Message, now time.Time) []Message {
	if len(msgs) == 0 {
		return nil
	}
	kept := msgs[:0]
	for _, m := range msgs {
		if m.ExpiresAt.After(now) {
			kept = append(kept, m)
		}
	}
	return kept
}

func cloneMessage(m Message) Message {
	cp := make([]byte, len(m.Ciphertext))
	copy(cp, m.Ciphertext)
	m.Ciphertext = cp
	return m
}
