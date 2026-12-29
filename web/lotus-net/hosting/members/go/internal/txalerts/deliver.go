package txalerts

import (
	"context"
	"log"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/bip340"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
)

// Inbox is the blind encrypted inbox alerts are put in.
type Inbox interface {
	Put(ctx context.Context, topicHash string, rawCiphertext []byte, ttl time.Duration, now time.Time) (payreq.Item, error)
}

// Notifier sends the inbox's blind wake-up to a wallet's devices.
type Notifier interface {
	NotifyTopic(ctx context.Context, topicHash string, kind push.NotifyKind) (push.NotifySummary, error)
}

// Deliverer works through the alert queue.
type Deliverer struct {
	Store    Store
	Inbox    Inbox
	Notifier Notifier
	Now      func() time.Time
	// Idle is how long to wait when nothing is due. Zero means one second.
	Idle time.Duration
}

// maxBackoff caps the wait between attempts at a little over an hour.
const maxBackoff = 4096 * time.Second

// Backoff is the wait after a failed attempt: 2s, 4s, 8s and so on, capped.
func Backoff(attempts int) time.Duration {
	if attempts >= 11 {
		return maxBackoff
	}
	return time.Duration(2<<attempts) * time.Second
}

func (d *Deliverer) now() time.Time {
	if d.Now != nil {
		return d.Now().UTC()
	}
	return time.Now().UTC()
}

// Run blocks until ctx is cancelled.
func (d *Deliverer) Run(ctx context.Context) {
	idle := d.Idle
	if idle <= 0 {
		idle = time.Second
	}
	lastPrune := time.Time{}
	for ctx.Err() == nil {
		if now := d.now(); now.Sub(lastPrune) >= time.Hour {
			_ = d.Store.Prune(ctx, now)
			lastPrune = now
		}
		worked, err := d.DeliverNext(ctx)
		if err != nil && ctx.Err() == nil {
			log.Print("transaction alerts: the alert queue is unavailable; retrying")
		}
		if (!worked || err != nil) && !pause(ctx, idle) {
			return
		}
	}
}

// DeliverNext makes one attempt on the alert that has been due longest and
// reports whether there was one.
//
// An attempt encrypts the alert to the wallet and puts it in the inbox, unless
// an earlier attempt already did, and then sends the wake-up. A failed attempt
// is retried with a growing wait until Horizon after the transaction was seen.
func (d *Deliverer) DeliverNext(ctx context.Context) (bool, error) {
	now := d.now()
	alert, err := d.Store.Next(ctx, now)
	if err != nil || alert == nil {
		return false, err
	}
	attemptCtx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	topic := bip340.TopicHash("payreq", alert.Pubkey)
	deadline := alert.CreatedAt.Add(Horizon)

	dropped := alert.Dropped
	if !dropped {
		if blob, err := Seal(alert.Pubkey, alert.TxID, now, deadline); err != nil {
			// Only a malformed key or transaction id fails here; retrying cannot help.
			return true, d.Store.Settle(ctx, alert.ID, false, true, now)
		} else if _, err := d.Inbox.Put(attemptCtx, topic, blob, max(deadline.Sub(now), payreq.MinTTL), now); err == nil {
			dropped = true
		}
	}
	done := false
	if dropped {
		summary, err := d.Notifier.NotifyTopic(attemptCtx, topic, push.KindPayReq)
		done = err == nil && summary.Failed == 0 && summary.Throttled == 0
	}
	next := now.Add(Backoff(alert.Attempts))
	if !done && next.After(deadline) {
		done = true // Seven days of trying is the limit.
	}
	return true, d.Store.Settle(ctx, alert.ID, dropped, done, next)
}
