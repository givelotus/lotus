package vasehandles

import (
	"math"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"
)

const (
	defaultBucketIdleTTL   = 10 * time.Minute
	defaultCleanupInterval = 2 * time.Minute
	maxTrackedIPBuckets    = 65536
)

type tokenBucket struct {
	tokens   float64
	lastSeen time.Time
}

// RateLimiter implements a concurrency-safe per-IP token-bucket rate limiter.
type RateLimiter struct {
	rate  float64
	burst float64
	now   func() time.Time
	// clientIP names the caller; it defaults to the connection's address.
	clientIP func(*http.Request) string

	mu          sync.Mutex
	buckets     map[string]*tokenBucket
	lastCleanup time.Time
}

// NewRateLimiter creates a per-IP token-bucket rate limiter allowing rate tokens/second
// with a maximum burst capacity.
func NewRateLimiter(rate, burst float64, now func() time.Time) *RateLimiter {
	if now == nil {
		now = time.Now
	}
	if rate <= 0 {
		rate = 10
	}
	if burst < 1 {
		burst = 1
	}
	return &RateLimiter{
		rate:        rate,
		clientIP:    clientIP,
		burst:       burst,
		now:         now,
		buckets:     make(map[string]*tokenBucket),
		lastCleanup: now(),
	}
}

// Allow consumes one token for the given IP if available. When denied, retryAfter
// indicates how long the caller should wait before retrying.
func (rl *RateLimiter) Allow(ip string) (bool, time.Duration) {
	now := rl.now()

	rl.mu.Lock()
	defer rl.mu.Unlock()

	if now.Sub(rl.lastCleanup) >= defaultCleanupInterval {
		rl.evictStaleLocked(now)
	}

	b, ok := rl.buckets[ip]
	if !ok {
		if len(rl.buckets) >= maxTrackedIPBuckets {
			rl.evictStaleLocked(now)
			if len(rl.buckets) >= maxTrackedIPBuckets {
				// Hard cap reached under flood: evict one entry to bound memory.
				for k := range rl.buckets {
					delete(rl.buckets, k)
					break
				}
			}
		}
		b = &tokenBucket{
			tokens:   rl.burst,
			lastSeen: now,
		}
		rl.buckets[ip] = b
	} else {
		elapsed := now.Sub(b.lastSeen).Seconds()
		if elapsed > 0 {
			b.tokens = math.Min(rl.burst, b.tokens+elapsed*rl.rate)
		}
		b.lastSeen = now
	}

	if b.tokens >= 1.0 {
		b.tokens -= 1.0
		return true, 0
	}

	needed := 1.0 - b.tokens
	retrySeconds := needed / rl.rate
	retryAfter := time.Duration(math.Ceil(retrySeconds * float64(time.Second)))
	if retryAfter < time.Second {
		retryAfter = time.Second
	}
	return false, retryAfter
}

func (rl *RateLimiter) evictStaleLocked(now time.Time) {
	for ip, b := range rl.buckets {
		if now.Sub(b.lastSeen) > defaultBucketIdleTTL {
			delete(rl.buckets, ip)
		}
	}
	rl.lastCleanup = now
}

// Middleware enforces the per-IP rate limit on next.
func (rl *RateLimiter) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		allowed, retryAfter := rl.Allow(rl.clientIP(r))
		if !allowed {
			secs := int(math.Ceil(retryAfter.Seconds()))
			if secs < 1 {
				secs = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limit exceeded"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil && host != "" {
		return host
	}
	if r.RemoteAddr != "" {
		return r.RemoteAddr
	}
	return "unknown"
}
