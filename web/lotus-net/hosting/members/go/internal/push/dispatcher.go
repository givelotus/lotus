package push

import (
	"context"
	"errors"
	"sync"
	"time"
)

type Dispatcher struct {
	Store       Store
	VAPID       *VAPIDDispatcher
	APNS        *APNSDispatcher
	FCM         *FCMDispatcher
	UnifiedPush *UnifiedPushDispatcher
	MaxWorkers  int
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
// registered for topicHash.
func (d *Dispatcher) NotifyTopic(ctx context.Context, topicHash string, kind NotifyKind) (NotifySummary, error) {
	if d == nil || d.Store == nil {
		return NotifySummary{}, nil
	}
	subs, err := d.Store.ListByTopic(ctx, topicHash, time.Now().UTC())
	if err != nil {
		return NotifySummary{}, err
	}
	return d.FanOut(ctx, subs, NotifyPayload{Kind: kind}), nil
}
