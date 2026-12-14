package push

import (
	"context"
	"errors"
	"sync"
	"time"
)

const (
	// DefaultTopicCooldown enforces at most 1 blind push wake-up per 30 seconds
	// per topicHash so bursts (even from distributed IPs) coalesce cleanly.
	DefaultTopicCooldown = 30 * time.Second
	// DefaultTopicHourlyCap enforces a hard ceiling of 12 blind pushes per hour
	// per topicHash so no recipient's phone can ever be flooded.
	DefaultTopicHourlyCap = 12
)

type Dispatcher struct {
	Store          Store
	VAPID          *VAPIDDispatcher
	APNS           *APNSDispatcher
	FCM            *FCMDispatcher
	UnifiedPush    *UnifiedPushDispatcher
	MaxWorkers     int
	TopicCooldown  time.Duration
	TopicHourlyCap int
	Now            func() time.Time

	throttleMu   sync.Mutex
	topicHistory map[string][]time.Time
}

func (d *Dispatcher) nowUTC() time.Time {
	if d.Now != nil {
		return d.Now().UTC()
	}
	return time.Now().UTC()
}

func (d *Dispatcher) cooldownDuration() time.Duration {
	if d.TopicCooldown > 0 {
		return d.TopicCooldown
	}
	return DefaultTopicCooldown
}

func (d *Dispatcher) hourlyCapLimit() int {
	if d.TopicHourlyCap > 0 {
		return d.TopicHourlyCap
	}
	return DefaultTopicHourlyCap
}

// allowTopicPush enforces the per-topicHash cooldown and rolling 1-hour hard cap.
func (d *Dispatcher) allowTopicPush(topicHash string, now time.Time) bool {
	cooldown := d.cooldownDuration()
	hourlyCap := d.hourlyCapLimit()
	cutoff := now.Add(-time.Hour)

	d.throttleMu.Lock()
	defer d.throttleMu.Unlock()

	if d.topicHistory == nil {
		d.topicHistory = make(map[string][]time.Time)
	} else if len(d.topicHistory) > 4096 {
		for k, stamps := range d.topicHistory {
			if len(stamps) == 0 || !stamps[len(stamps)-1].After(cutoff) {
				delete(d.topicHistory, k)
			}
		}
	}

	stamps := d.topicHistory[topicHash]
	// Prune timestamps older than 1 hour.
	kept := stamps[:0]
	for _, ts := range stamps {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) > 0 {
		last := kept[len(kept)-1]
		if now.Sub(last) < cooldown {
			d.topicHistory[topicHash] = kept
			return false
		}
		if len(kept) >= hourlyCap {
			d.topicHistory[topicHash] = kept
			return false
		}
	}

	kept = append(kept, now)
	d.topicHistory[topicHash] = kept
	return true
}

func (d *Dispatcher) ConfiguredTransports() []Transport {
	var out []Transport
	if d.VAPID != nil {
		out = append(out, TransportVAPID)
	}
	if d.APNS != nil {
		out = append(out, TransportAPNS)
	}
	if d.FCM != nil {
		out = append(out, TransportFCM)
	}
	if d.UnifiedPush != nil {
		out = append(out, TransportUnifiedPush)
	}
	return out
}

func (d *Dispatcher) VAPIDPublicKey() string {
	if d.VAPID == nil {
		return ""
	}
	return d.VAPID.PublicKey()
}

func (d *Dispatcher) sendOne(ctx context.Context, sub Subscription, payload NotifyPayload) error {
	switch sub.Transport {
	case TransportVAPID:
		if d.VAPID == nil {
			return ErrTransportDisabled
		}
		return d.VAPID.Send(ctx, sub, payload)
	case TransportAPNS:
		if d.APNS == nil {
			return ErrTransportDisabled
		}
		return d.APNS.Send(ctx, sub, payload)
	case TransportFCM:
		if d.FCM == nil {
			return ErrTransportDisabled
		}
		return d.FCM.Send(ctx, sub, payload)
	case TransportUnifiedPush:
		if d.UnifiedPush == nil {
			return ErrTransportDisabled
		}
		return d.UnifiedPush.Send(ctx, sub, payload)
	default:
		return ErrTransportDisabled
	}
}

// SendSubscription delivers a single push payload to a specific subscription,
// automatically pruning permanently dead endpoints from Store.
func (d *Dispatcher) SendSubscription(ctx context.Context, sub Subscription, payload NotifyPayload) error {
	err := d.sendOne(ctx, sub, payload)
	if errors.Is(err, ErrDeadSubscription) && d.Store != nil {
		_, _ = d.Store.DeleteDeadEndpoint(ctx, sub.Transport, sub.Endpoint)
	}
	return err
}

// FanOut delivers payload concurrently across all subscriptions, pruning permanently
// dead endpoints automatically and never logging tokens or endpoints.
func (d *Dispatcher) FanOut(ctx context.Context, subs []Subscription, payload NotifyPayload) NotifySummary {
	if len(subs) == 0 {
		return NotifySummary{}
	}
	workers := d.MaxWorkers
	if workers <= 0 {
		workers = 16
	}
	sem := make(chan struct{}, workers)

	var (
		mu      sync.Mutex
		wg      sync.WaitGroup
		summary NotifySummary
	)

	for _, sub := range subs {
		sub := sub
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()

			err := d.sendOne(ctx, sub, payload)
			mu.Lock()
			defer mu.Unlock()
			switch {
			case err == nil:
				summary.Sent++
			case errors.Is(err, ErrTransportDisabled):
				summary.Skipped++
			case errors.Is(err, ErrDeadSubscription):
				summary.Pruned++
				if d.Store != nil {
					_, _ = d.Store.DeleteDeadEndpoint(ctx, sub.Transport, sub.Endpoint)
				}
			default:
				summary.Failed++
			}
		}()
	}
	wg.Wait()
	return summary
}

// NotifyTopic sends a strictly blind wake-up nudge to every active subscription
// registered for topicHash, enforcing per-topic cooldown coalescing (default 30s)
// and rolling hourly cap (default 12/hr).
func (d *Dispatcher) NotifyTopic(ctx context.Context, topicHash string, kind NotifyKind) (NotifySummary, error) {
	if d == nil || d.Store == nil {
		return NotifySummary{}, nil
	}
	now := d.nowUTC()
	subs, err := d.Store.ListByTopic(ctx, topicHash, now)
	if err != nil {
		return NotifySummary{}, err
	}
	if len(subs) == 0 {
		return NotifySummary{}, nil
	}
	if !d.allowTopicPush(topicHash, now) {
		return NotifySummary{Throttled: len(subs)}, nil
	}
	return d.FanOut(ctx, subs, NotifyPayload{Kind: kind}), nil
}
