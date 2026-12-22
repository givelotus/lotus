package push

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"go.temporal.io/api/enums/v1"
	"go.temporal.io/api/serviceerror"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/worker"
	"go.temporal.io/sdk/workflow"
)

const (
	DefaultFortuneTaskQueue      = "lotus-push-fortunes"
	FortunePrefsSignalName       = "fortune-prefs-update"
	fortuneMaxIterationsPerRun   = 12
	errTypeSubscriptionGone      = "SubscriptionGone"
	errTypeTransportDisabled     = "TransportDisabled"
)

// FortuneScheduler coordinates durable per-device Lotus Fortune schedules.
type FortuneScheduler interface {
	SyncDevice(ctx context.Context, deviceID string, enabled bool, tzOffsetMinutes int) error
	CancelDevice(ctx context.Context, deviceID string) error
}

// FortuneWorkflowInput is the durable state carried by FortuneScheduleWorkflow.
type FortuneWorkflowInput struct {
	DeviceID        string `json:"deviceId"`
	Enabled         bool   `json:"enabled"`
	TZOffsetMinutes int    `json:"tzOffsetMinutes"`
	RecentIDs       []int  `json:"recentIds,omitempty"`
}

// FortunePrefsSignal updates a running FortuneScheduleWorkflow without resetting its recent history.
type FortunePrefsSignal struct {
	Enabled         bool `json:"enabled"`
	TZOffsetMinutes int  `json:"tzOffsetMinutes"`
}

// SendFortuneRequest is passed to SendFortuneActivity.
type SendFortuneRequest struct {
	DeviceID    string `json:"deviceId"`
	FortuneID   int    `json:"fortuneId"`
	FortuneText string `json:"fortuneText"`
}

// FortuneWorkflowID returns the canonical Temporal WorkflowID for a device's fortune loop.
func FortuneWorkflowID(deviceID string) string {
	return "lotus-fortune:" + strings.TrimSpace(deviceID)
}

type fortuneStepChoice struct {
	Delay     time.Duration `json:"delay"`
	FortuneID int           `json:"fortuneId"`
}

// FortuneScheduleWorkflow durably sleeps 5-9 days (clamped to 10:00-19:00 local daytime),
// sends one curated Lotus Fortune via Web Push, and repeats until disabled or the
// subscription expires/disappears.
func FortuneScheduleWorkflow(ctx workflow.Context, input FortuneWorkflowInput) error {
	if strings.TrimSpace(input.DeviceID) == "" || !input.Enabled {
		return nil
	}

	state := FortuneWorkflowInput{
		DeviceID:        strings.TrimSpace(input.DeviceID),
		Enabled:         input.Enabled,
		TZOffsetMinutes: ClampTZOffsetMinutes(input.TZOffsetMinutes),
		RecentIDs:       append([]int(nil), input.RecentIDs...),
	}

	signalCh := workflow.GetSignalChannel(ctx, FortunePrefsSignalName)
	drainSignals := func() {
		for {
			var sig FortunePrefsSignal
			if !signalCh.ReceiveAsync(&sig) {
				break
			}
			state.Enabled = sig.Enabled
			state.TZOffsetMinutes = ClampTZOffsetMinutes(sig.TZOffsetMinutes)
		}
	}

	actOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 30 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    time.Minute,
			BackoffCoefficient: 2.0,
			MaximumInterval:    30 * time.Minute,
			MaximumAttempts:    5,
			NonRetryableErrorTypes: []string{
				errTypeSubscriptionGone,
				errTypeTransportDisabled,
			},
		},
	}

	for iter := 0; iter < fortuneMaxIterationsPerRun; iter++ {
		drainSignals()
		if !state.Enabled {
			return nil
		}

		// Pick the next delay and fortune via SideEffect so replays are 100% deterministic.
		now := workflow.Now(ctx).UTC()
		tzOffset := state.TZOffsetMinutes
		recentSnapshot := append([]int(nil), state.RecentIDs...)
		var choice fortuneStepChoice
		encoded := workflow.SideEffect(ctx, func(_ workflow.Context) any {
			r1 := cryptoRandFloat64()
			r2 := cryptoRandFloat64()
			nextAt := ComputeNextFortuneTime(now, tzOffset, r1, r2)
			delay := nextAt.Sub(now)
			if delay < time.Minute {
				delay = time.Minute
			}
			fortune := SelectFortune(recentSnapshot, cryptoRandIntn)
			return fortuneStepChoice{
				Delay:     delay,
				FortuneID: fortune.ID,
			}
		})
		if err := encoded.Get(&choice); err != nil {
			return err
		}

		timerCtx, cancelTimer := workflow.WithCancel(ctx)
		timerFuture := workflow.NewTimer(timerCtx, choice.Delay)

		timerFired := false
		for !timerFired {
			sel := workflow.NewSelector(ctx)
			sel.AddFuture(timerFuture, func(f workflow.Future) {
				timerFired = true
			})
			sel.AddReceive(signalCh, func(c workflow.ReceiveChannel, _ bool) {
				var sig FortunePrefsSignal
				c.Receive(ctx, &sig)
				state.Enabled = sig.Enabled
				state.TZOffsetMinutes = ClampTZOffsetMinutes(sig.TZOffsetMinutes)
			})
			sel.Select(ctx)

			if ctx.Err() != nil {
				cancelTimer()
				return ctx.Err()
			}
			if !state.Enabled {
				cancelTimer()
				return nil
			}
		}
		cancelTimer()

		// Drain any preference updates that arrived right as the timer fired.
		drainSignals()
		if !state.Enabled {
			return nil
		}

		fortune := fortuneByID(choice.FortuneID)
		actCtx := workflow.WithActivityOptions(ctx, actOpts)
		err := workflow.ExecuteActivity(actCtx, (*FortuneActivities).SendFortuneActivity, SendFortuneRequest{
			DeviceID:    state.DeviceID,
			FortuneID:   fortune.ID,
			FortuneText: fortune.Text,
		}).Get(ctx, nil)
		if err != nil {
			var appErr *temporal.ApplicationError
			if errors.As(err, &appErr) && appErr.Type() == errTypeSubscriptionGone {
				return nil
			}
			if errors.As(err, &appErr) && appErr.Type() == errTypeTransportDisabled {
				// Push transport not configured yet; sleep again next cycle instead of failing permanently.
				continue
			}
			// Exhausted retries for a transient outage: move to next weekly cycle cleanly.
			continue
		}

		state.RecentIDs = AppendRecentFortuneID(state.RecentIDs, fortune.ID)
	}

	return workflow.NewContinueAsNewError(ctx, FortuneScheduleWorkflow, state)
}

func fortuneByID(id int) LotusFortune {
	for _, f := range LotusFortunes {
		if f.ID == id {
			return f
		}
	}
	return LotusFortunes[0]
}

// FortuneActivities holds dependencies injected into Temporal activities.
type FortuneActivities struct {
	Store      Store
	Dispatcher *Dispatcher
	Now        func() time.Time
	FortuneURL string
}

// SendFortuneActivity looks up the latest active subscription for req.DeviceID and
// dispatches the curated Lotus Fortune via Web Push.
func (a *FortuneActivities) SendFortuneActivity(ctx context.Context, req SendFortuneRequest) error {
	if a == nil || a.Store == nil || a.Dispatcher == nil {
		return temporal.NewNonRetryableApplicationError("push dispatcher unavailable", errTypeTransportDisabled, nil)
	}
	nowFn := a.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	sub, err := a.Store.GetByDevice(ctx, req.DeviceID, nowFn())
	if err != nil {
		return err
	}
	if sub == nil || !sub.FortunesEnabled {
		return temporal.NewNonRetryableApplicationError("subscription absent or fortunes disabled", errTypeSubscriptionGone, nil)
	}

	url := strings.TrimSpace(a.FortuneURL)
	if url == "" {
		url = FortuneDefaultURL
	}
	payload := NotifyPayload{
		Kind: KindFortune,
		Announcement: &Announcement{
			Title: FortuneTitle,
			Body:  req.FortuneText,
			URL:   url,
		},
	}
	err = a.Dispatcher.SendSubscription(ctx, *sub, payload)
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ErrDeadSubscription):
		return temporal.NewNonRetryableApplicationError("push endpoint permanently gone", errTypeSubscriptionGone, err)
	case errors.Is(err, ErrTransportDisabled):
		return temporal.NewNonRetryableApplicationError("push transport disabled", errTypeTransportDisabled, err)
	default:
		return err
	}
}

// TemporalFortuneConfig configures the Temporal client & worker for Lotus Fortunes.
type TemporalFortuneConfig struct {
	Address    string
	Namespace  string
	APIKey     string
	TaskQueue  string
	DisableTLS bool
	FortuneURL string
}

// TemporalFortuneScheduler implements FortuneScheduler backed by Temporal.
type TemporalFortuneScheduler struct {
	client    client.Client
	taskQueue string
}

// StartTemporalFortuneWorker connects to Temporal, registers FortuneScheduleWorkflow
// and FortuneActivities, starts the worker in-process, and returns the scheduler + cleanup.
func StartTemporalFortuneWorker(
	ctx context.Context,
	cfg TemporalFortuneConfig,
	store Store,
	dispatcher *Dispatcher,
) (*TemporalFortuneScheduler, func(), error) {
	addr := strings.TrimSpace(cfg.Address)
	if addr == "" {
		return nil, func() {}, nil
	}
	ns := strings.TrimSpace(cfg.Namespace)
	if ns == "" {
		ns = client.DefaultNamespace
	}
	taskQueue := strings.TrimSpace(cfg.TaskQueue)
	if taskQueue == "" {
		taskQueue = DefaultFortuneTaskQueue
	}

	opts := client.Options{
		HostPort:  addr,
		Namespace: ns,
	}
	if apiKey := strings.TrimSpace(cfg.APIKey); apiKey != "" {
		opts.Credentials = client.NewAPIKeyStaticCredentials(apiKey)
		if !cfg.DisableTLS {
			opts.ConnectionOptions = client.ConnectionOptions{
				TLS: &tls.Config{MinVersion: tls.VersionTLS12},
			}
		}
	} else if !cfg.DisableTLS && !isLocalTemporalAddress(addr) {
		opts.ConnectionOptions = client.ConnectionOptions{
			TLS: &tls.Config{MinVersion: tls.VersionTLS12},
		}
	}

	c, err := client.DialContext(ctx, opts)
	if err != nil {
		return nil, nil, fmt.Errorf("dial temporal (%s, ns=%s): %w", addr, ns, err)
	}

	w := worker.New(c, taskQueue, worker.Options{})
	w.RegisterWorkflow(FortuneScheduleWorkflow)
	w.RegisterActivity(&FortuneActivities{
		Store:      store,
		Dispatcher: dispatcher,
		FortuneURL: cfg.FortuneURL,
	})

	if err := w.Start(); err != nil {
		c.Close()
		return nil, nil, fmt.Errorf("start temporal fortune worker: %w", err)
	}

	cleanup := func() {
		w.Stop()
		c.Close()
	}
	return &TemporalFortuneScheduler{client: c, taskQueue: taskQueue}, cleanup, nil
}

func isLocalTemporalAddress(addr string) bool {
	lower := strings.ToLower(strings.TrimSpace(addr))
	return strings.HasPrefix(lower, "localhost:") ||
		strings.HasPrefix(lower, "127.0.0.1:") ||
		strings.HasPrefix(lower, "[::1]:") ||
		strings.HasPrefix(lower, "temporal:") ||
		strings.HasPrefix(lower, "http://")
}

func (s *TemporalFortuneScheduler) SyncDevice(ctx context.Context, deviceID string, enabled bool, tzOffsetMinutes int) error {
	if s == nil || s.client == nil {
		return nil
	}
	wfID := FortuneWorkflowID(deviceID)
	if !enabled {
		return s.CancelDevice(ctx, deviceID)
	}
	tzOffsetMinutes = ClampTZOffsetMinutes(tzOffsetMinutes)
	startOpts := client.StartWorkflowOptions{
		ID:                    wfID,
		TaskQueue:             s.taskQueue,
		WorkflowIDReusePolicy: enums.WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE,
	}
	_, err := s.client.SignalWithStartWorkflow(
		ctx,
		wfID,
		FortunePrefsSignalName,
		FortunePrefsSignal{
			Enabled:         true,
			TZOffsetMinutes: tzOffsetMinutes,
		},
		startOpts,
		FortuneScheduleWorkflow,
		FortuneWorkflowInput{
			DeviceID:        deviceID,
			Enabled:         true,
			TZOffsetMinutes: tzOffsetMinutes,
		},
	)
	if err != nil {
		log.Printf("temporal fortune sync failed for workflow %s: %v", wfID, err)
	}
	return err
}

func (s *TemporalFortuneScheduler) CancelDevice(ctx context.Context, deviceID string) error {
	if s == nil || s.client == nil {
		return nil
	}
	wfID := FortuneWorkflowID(deviceID)
	err := s.client.CancelWorkflow(ctx, wfID, "")
	if err != nil {
		var notFound *serviceerror.NotFound
		if errors.As(err, &notFound) {
			return nil
		}
		log.Printf("temporal fortune cancel failed for workflow %s: %v", wfID, err)
	}
	return err
}

func cryptoRandFloat64() float64 {
	var buf [8]byte
	_, _ = rand.Read(buf[:])
	// 53-bit uniform float in [0, 1)
	v := binary.BigEndian.Uint64(buf[:]) >> 11
	return float64(v) / float64(uint64(1)<<53)
}

func cryptoRandIntn(n int) int {
	if n <= 1 {
		return 0
	}
	var buf [8]byte
	_, _ = rand.Read(buf[:])
	return int(binary.BigEndian.Uint64(buf[:]) % uint64(n))
}
