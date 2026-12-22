package relay

import (
	"context"
	"time"
)

// Message represents a single opaque encrypted envelope stored and delivered by
// a RelayBroker.
type Message struct {
	Topic       [TopicByteLen]byte
	Seq         int64
	Ciphertext  []byte
	PublishedAt time.Time
	ExpiresAt   time.Time
}

// RelayBroker is the swappable 3-method storage & pub/sub interface backing the
// blind WebSocket relay.
type RelayBroker interface {
	// Publish persists an opaque ciphertext envelope on topic with the given TTL,
	// enforcing per-topic message count and byte quotas, and fans out a live
	// notification to subscribers.
	Publish(ctx context.Context, topic [TopicByteLen]byte, ciphertext []byte, ttl time.Duration) (Message, error)

	// Subscribe registers a live delivery channel for topic and returns the
	// channel along with an idempotent unsubscribe function.
	Subscribe(ctx context.Context, topic [TopicByteLen]byte) (<-chan Message, func(), error)

	// FetchAfter returns all non-expired buffered messages for topic with
	// Seq > afterSeq in ascending sequence order.
	FetchAfter(ctx context.Context, topic [TopicByteLen]byte, afterSeq int64) ([]Message, error)
}
