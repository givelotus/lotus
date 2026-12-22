package push

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/workflow"
)

func TestLotusFortunesCatalogIntegrity(t *testing.T) {
	if len(LotusFortunes) != 62 {
		t.Fatalf("expected 62 fortunes matching Dart Vase, got %d", len(LotusFortunes))
	}
	v2Re := regexp.MustCompile(`(?i)\bv2\b|lotus-v2`)
	seen := make(map[int]struct{}, len(LotusFortunes))
	for _, f := range LotusFortunes {
		if _, dup := seen[f.ID]; dup {
			t.Fatalf("duplicate fortune id %d", f.ID)
		}
		seen[f.ID] = struct{}{}
		if f.Text == "" {
			t.Fatalf("fortune %d has empty text", f.ID)
		}
		if v2Re.MatchString(f.Text) {
			t.Fatalf("fortune %d contains forbidden v2 terminology: %q", f.ID, f.Text)
		}
	}
}

func TestComputeNextFortuneTimeClampsLocalDaytime(t *testing.T) {
	starts := []time.Time{
		time.Date(2026, 12, 1, 0, 15, 0, 0, time.UTC),
		time.Date(2026, 12, 1, 7, 45, 0, 0, time.UTC),
		time.Date(2026, 12, 1, 15, 30, 0, 0, time.UTC),
		time.Date(2026, 12, 1, 23, 50, 0, 0, time.UTC),
	}
	offsets := []int{-480, -300, 0, 60, 540} // PST, EST, UTC, CET, JST
	for _, offset := range offsets {
		loc := time.FixedZone("test", offset*60)
		for _, start := range starts {
			for i := 0; i < 20; i++ {
				r1 := float64(i) / 20.0
				r2 := float64((i*7)%20) / 20.0
				next := ComputeNextFortuneTime(start, offset, r1, r2)
				localNext := next.In(loc)
				if localNext.Hour() < FortuneEarliestHour || localNext.Hour() >= FortuneLatestHour {
					t.Fatalf("offset=%d start=%s -> localNext=%s outside 10:00-19:00", offset, start, localNext)
				}
				diff := next.Sub(start)
				if diff < 4*24*time.Hour || diff > 10*24*time.Hour {
					t.Fatalf("offset=%d start=%s -> diff=%s outside 4-10d", offset, start, diff)
				}
			}
		}
	}
}

func TestFortuneScheduleWorkflowDeliversAndContinuesAsNew(t *testing.T) {
	var s testsuite.WorkflowTestSuite
	env := s.NewTestWorkflowEnvironment()

	var (
		mu       sync.Mutex
		sentIDs  []int
		sentText []string
	)
	activities := &FortuneActivities{}
	env.RegisterActivity(activities)
	env.OnActivity(activities.SendFortuneActivity, mockContext(), mockAnySendReq()).Return(
		func(_ context.Context, req SendFortuneRequest) error {
			mu.Lock()
			defer mu.Unlock()
			sentIDs = append(sentIDs, req.FortuneID)
			sentText = append(sentText, req.FortuneText)
			return nil
		},
	)

	env.ExecuteWorkflow(FortuneScheduleWorkflow, FortuneWorkflowInput{
		DeviceID:        "vase-web-device-1",
		Enabled:         true,
		TZOffsetMinutes: -480,
	})

	if !env.IsWorkflowCompleted() {
		t.Fatal("expected workflow to complete via ContinueAsNew")
	}
	err := env.GetWorkflowError()
	if !workflow.IsContinueAsNewError(err) {
		t.Fatalf("expected ContinueAsNewError, got: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(sentIDs) != fortuneMaxIterationsPerRun {
		t.Fatalf("expected %d fortunes sent before ContinueAsNew, got %d", fortuneMaxIterationsPerRun, len(sentIDs))
	}
	seen := make(map[int]struct{}, len(sentIDs))
	for i, id := range sentIDs {
		if _, dup := seen[id]; dup {
			t.Fatalf("fortune %d repeated within 12 deliveries", id)
		}
		seen[id] = struct{}{}
		if sentText[i] == "" {
			t.Fatalf("fortune %d had empty text", id)
		}
	}
}

func TestFortuneScheduleWorkflowStopsOnDisableSignal(t *testing.T) {
	var s testsuite.WorkflowTestSuite
	env := s.NewTestWorkflowEnvironment()

	called := 0
	activities := &FortuneActivities{}
	env.RegisterActivity(activities)
	env.OnActivity(activities.SendFortuneActivity, mockContext(), mockAnySendReq()).Return(
		func(_ context.Context, _ SendFortuneRequest) error {
			called++
			return nil
		},
	)

	env.RegisterDelayedCallback(func() {
		env.SignalWorkflow(FortunePrefsSignalName, FortunePrefsSignal{
			Enabled:         false,
			TZOffsetMinutes: -480,
		})
	}, 24*time.Hour)

	env.ExecuteWorkflow(FortuneScheduleWorkflow, FortuneWorkflowInput{
		DeviceID:        "vase-web-device-2",
		Enabled:         true,
		TZOffsetMinutes: -480,
	})

	if !env.IsWorkflowCompleted() {
		t.Fatal("expected workflow to complete after disable signal")
	}
	if err := env.GetWorkflowError(); err != nil {
		t.Fatalf("expected clean nil completion on disable, got: %v", err)
	}
	if called != 0 {
		t.Fatalf("expected 0 deliveries after early disable, got %d", called)
	}
}

func TestFortuneScheduleWorkflowStopsOnSubscriptionGone(t *testing.T) {
	var s testsuite.WorkflowTestSuite
	env := s.NewTestWorkflowEnvironment()

	calls := 0
	activities := &FortuneActivities{}
	env.RegisterActivity(activities)
	env.OnActivity(activities.SendFortuneActivity, mockContext(), mockAnySendReq()).Return(
		func(_ context.Context, _ SendFortuneRequest) error {
			calls++
			return temporal.NewNonRetryableApplicationError("gone", errTypeSubscriptionGone, nil)
		},
	)

	env.ExecuteWorkflow(FortuneScheduleWorkflow, FortuneWorkflowInput{
		DeviceID:        "vase-web-device-3",
		Enabled:         true,
		TZOffsetMinutes: 0,
	})

	if !env.IsWorkflowCompleted() {
		t.Fatal("expected workflow to complete cleanly on SubscriptionGone")
	}
	if err := env.GetWorkflowError(); err != nil {
		t.Fatalf("expected nil completion on SubscriptionGone, got: %v", err)
	}
	if calls != 1 {
		t.Fatalf("expected exactly 1 activity attempt before stopping, got %d", calls)
	}
}

type recordingFortuneScheduler struct {
	mu      sync.Mutex
	synced  []FortuneWorkflowInput
	deleted []string
}

func (r *recordingFortuneScheduler) SyncDevice(_ context.Context, deviceID string, enabled bool, tzOffsetMinutes int) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.synced = append(r.synced, FortuneWorkflowInput{
		DeviceID:        deviceID,
		Enabled:         enabled,
		TZOffsetMinutes: tzOffsetMinutes,
	})
	return nil
}

func (r *recordingFortuneScheduler) CancelDevice(_ context.Context, deviceID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.deleted = append(r.deleted, deviceID)
	return nil
}

func TestPushHandlerSyncsAndCancelsFortuneScheduler(t *testing.T) {
	store := NewMemoryStore()
	sched := &recordingFortuneScheduler{}
	h := NewHandler(HandlerConfig{
		Store:            store,
		Dispatcher:       &Dispatcher{Store: store},
		FortuneScheduler: sched,
		AllowPrivateEndpoints: true,
	})
	mux := http.NewServeMux()
	h.Register(mux)

	// 1. VAPID subscription with empty topics defaults fortunesEnabled=true and uses fallback topic.
	tz := -480
	body, _ := json.Marshal(map[string]any{
		"deviceId":        "web-browser-1234",
		"transport":       "vapid",
		"endpoint":        "https://push.example.com/sub/abc",
		"tzOffsetMinutes": tz,
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/push/subscriptions", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for VAPID fortune-only subscription, got %d: %s", rec.Code, rec.Body.String())
	}

	sub, err := store.GetByDevice(context.Background(), "web-browser-1234", time.Now().UTC())
	if err != nil || sub == nil {
		t.Fatalf("expected stored subscription, got sub=%v err=%v", sub, err)
	}
	if !sub.FortunesEnabled || sub.TZOffsetMinutes != -480 {
		t.Fatalf("expected fortunesEnabled=true tz=-480, got %+v", sub)
	}
	if len(sched.synced) != 1 || !sched.synced[0].Enabled || sched.synced[0].TZOffsetMinutes != -480 {
		t.Fatalf("unexpected scheduler sync calls: %+v", sched.synced)
	}

	// 2. Full device DELETE cancels the Temporal fortune workflow.
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/push/subscriptions/web-browser-1234", nil)
	delRec := httptest.NewRecorder()
	mux.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on DELETE, got %d: %s", delRec.Code, delRec.Body.String())
	}
	if len(sched.deleted) != 1 || sched.deleted[0] != "web-browser-1234" {
		t.Fatalf("expected CancelDevice for web-browser-1234, got %+v", sched.deleted)
	}
}

func mockContext() any {
	return mock.Anything
}

func mockAnySendReq() any {
	return mock.Anything
}
