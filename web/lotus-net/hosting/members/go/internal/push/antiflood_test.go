package push_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
)

func TestDispatcherTopicCooldownCoalescingAndHourlyCap(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)

	var delivered atomic.Int32
	upServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		delivered.Add(1)
		w.WriteHeader(http.StatusCreated)
	}))
	defer upServer.Close()

	topic := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	store := push.NewMemoryStore()
	if err := store.UpsertDevice(context.Background(), push.Subscription{
		DeviceID:  "vase-antiflood-device-01",
		Transport: push.TransportUnifiedPush,
		Endpoint:  upServer.URL + "/push",
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}, []string{topic}); err != nil {
		t.Fatalf("upsert device: %v", err)
	}

	dispatcher := &push.Dispatcher{
		Store:          store,
		UnifiedPush:    push.NewUnifiedPushDispatcher(push.UnifiedPushConfig{AllowPrivateEndpoints: true}),
		TopicCooldown:  30 * time.Second,
		TopicHourlyCap: 12,
		Now:            func() time.Time { return now },
	}

	// 1. Burst of 100 calls within 30s -> only 1 push dispatched, 99 throttled.
	throttledTotal := 0
	for i := 0; i < 100; i++ {
		summary, err := dispatcher.NotifyTopic(context.Background(), topic, push.KindPayReq)
		if err != nil {
			t.Fatalf("NotifyTopic #%d failed: %v", i, err)
		}
		throttledTotal += summary.Throttled
	}
	if delivered.Load() != 1 {
		t.Fatalf("expected exactly 1 push during 30s burst, got %d", delivered.Load())
	}
	if throttledTotal != 99 {
		t.Fatalf("expected 99 throttled deliveries, got %d", throttledTotal)
	}

	// 2. Advance past cooldown 11 more times (total 12/hr) -> all 11 succeed.
	for i := 0; i < 11; i++ {
		now = now.Add(31 * time.Second)
		summary, err := dispatcher.NotifyTopic(context.Background(), topic, push.KindPayReq)
		if err != nil {
			t.Fatalf("NotifyTopic hourly #%d failed: %v", i, err)
		}
		if summary.Sent != 1 || summary.Throttled != 0 {
			t.Fatalf("expected Sent=1 Throttled=0 on hourly #%d, got %+v", i, summary)
		}
	}
	if delivered.Load() != 12 {
		t.Fatalf("expected 12 total pushes at hourly cap, got %d", delivered.Load())
	}

	// 3. 13th push within the same hour (even after 31s cooldown) MUST be throttled.
	now = now.Add(31 * time.Second)
	cappedSummary, err := dispatcher.NotifyTopic(context.Background(), topic, push.KindPayReq)
	if err != nil {
		t.Fatalf("NotifyTopic over hourly cap failed: %v", err)
	}
	if cappedSummary.Sent != 0 || cappedSummary.Throttled != 1 {
		t.Fatalf("expected hourly cap throttle (Sent=0, Throttled=1), got %+v", cappedSummary)
	}
	if delivered.Load() != 12 {
		t.Fatalf("expected delivery count to remain 12, got %d", delivered.Load())
	}

	// 4. Advance > 1 hour past the first push -> window slides and next push succeeds.
	now = now.Add(61 * time.Minute)
	recovered, err := dispatcher.NotifyTopic(context.Background(), topic, push.KindPayReq)
	if err != nil {
		t.Fatalf("NotifyTopic after hourly window reset failed: %v", err)
	}
	if recovered.Sent != 1 || delivered.Load() != 13 {
		t.Fatalf("expected recovery after 1h window, got summary=%+v delivered=%d", recovered, delivered.Load())
	}
}
