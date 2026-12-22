package relay

import (
	"sync"
	"time"
)

// TopicRateLimiter enforces a per-topic token-bucket publish rate limit while
// evicting idle buckets to prevent unbounded memory growth.
type TopicRateLimiter struct {
	mu          sync.Mutex
	ratePerSec  float64
	burst       float64
	idleExpiry  time.Duration
	now         func() time.Time
	buckets     map[[TopicByteLen]byte]*tokenBucket
	lastCleanup time.Time
}

type tokenBucket struct {
	tokens   float64
	lastTime time.Time
}

// NewTopicRateLimiter constructs a per-topic token-bucket limiter.
// If ratePerSec <= 0 or burst <= 0, limiting is disabled (always allows).
func NewTopicRateLimiter(ratePerSec float64, burst int, now func() time.Time) *TopicRateLimiter {
	if now == nil {
		now = time.Now
	}
	return &TopicRateLimiter{
		ratePerSec:  ratePerSec,
		burst:       float64(burst),
		idleExpiry:  5 * time.Minute,
		now:         now,
		buckets:     make(map[[TopicByteLen]byte]*tokenBucket),
		lastCleanup: now(),
	}
}

// Allow reports whether a publish to topic is permitted at the current instant.
func (l *TopicRateLimiter) Allow(topic [TopicByteLen]byte) bool {
	if l == nil || l.ratePerSec <= 0 || l.burst <= 0 {
		return true
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	if now.Sub(l.lastCleanup) >= l.idleExpiry {
		for k, b := range l.buckets {
			if now.Sub(b.lastTime) >= l.idleExpiry {
				delete(l.buckets, k)
			}
		}
		l.lastCleanup = now
	}

	b, ok := l.buckets[topic]
	if !ok {
		b = &tokenBucket{
			tokens:   l.burst,
			lastTime: now,
		}
		l.buckets[topic] = b
	} else {
		elapsed := now.Sub(b.lastTime).Seconds()
		if elapsed > 0 {
			b.tokens += elapsed * l.ratePerSec
			if b.tokens > l.burst {
				b.tokens = l.burst
			}
			b.lastTime = now
		}
	}

	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}
