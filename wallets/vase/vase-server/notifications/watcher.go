// Package notifications watches Chronik for activity on registered addresses
// and asks the Lotus push service to alert the wallet's devices.
//
// The push service owns device registration and delivery. This package only
// tells it which topic to alert, so no device token or message text lives here.
package notifications

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/chronik"

	"vase.lotus.net/server/storage"
)

// Sender asks for a push alert on a topic.
type Sender interface {
	Notify(ctx context.Context, topic string) error
}

// PushService sends through POST /api/v1/push/notify on the Lotus push service.
type PushService struct {
	Origin string
	Token  string
}

var pushHTTP = &http.Client{Timeout: 15 * time.Second}

// Notify asks the push service to alert every device subscribed to topic.
func (p PushService) Notify(ctx context.Context, topic string) error {
	body, err := json.Marshal(map[string]string{"topicHash": topic, "kind": "account"})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(p.Origin, "/")+"/api/v1/push/notify", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+p.Token)
	resp, err := pushHTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("push service answered HTTP %d", resp.StatusCode)
	}
	return nil
}

// Watcher alerts the registered topics of one network's addresses.
type Watcher struct {
	Store   storage.PushAlertStore
	Sender  Sender
	Network address.Network
	Chronik *chronik.Client
	// Poll is how often registrations are re-read; RetryDelay is the first wait
	// before retrying Chronik or the push service. Zero means 5s and 1s.
	Poll       time.Duration
	RetryDelay time.Duration
}

const (
	sendAttempts = 3
	// recentTxs bounds the memory used to alert once per transaction.
	recentTxs = 4096
)

func pause(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

// Run blocks until ctx is cancelled. Chronik has no replay, so activity that
// happens while the connection is down is not alerted; wallets still refresh
// their balance on their own.
func (w *Watcher) Run(ctx context.Context) {
	poll, retry := w.Poll, w.RetryDelay
	if poll <= 0 {
		poll = 5 * time.Second
	}
	if retry <= 0 {
		retry = time.Second
	}

	events := make(chan string, 1024)
	cfg := chronik.WsConfig{OnTx: func(ev chronik.TxEvent) {
		if ev.Type != chronik.TxAddedToMempool && ev.Type != chronik.TxConfirmed {
			return
		}
		select {
		case events <- ev.TxID:
		default: // Never stall the socket reader; a full queue drops the alert.
		}
	}}
	var sub *chronik.Subscription
	for wait := retry; ; wait = min(wait*2, time.Minute) {
		var err error
		if sub, err = w.Chronik.Subscribe(ctx, cfg); err == nil {
			break
		}
		if wait == retry {
			log.Printf("push alerts: cannot reach Chronik for %s yet; retrying", w.Network)
		}
		if !pause(ctx, wait) {
			return
		}
	}
	defer func() { _ = sub.Close() }()

	watched := w.reconcile(ctx, sub, nil)
	seen := make(map[string]struct{}, recentTxs)
	order := make([]string, 0, recentTxs)
	tick := time.NewTicker(poll)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			watched = w.reconcile(ctx, sub, watched)
		case txid := <-events:
			// A transaction is seen in the mempool and again when it confirms.
			if _, dup := seen[txid]; dup || !w.alert(ctx, watched, txid, retry) {
				continue
			}
			if len(order) == recentTxs {
				delete(seen, order[0])
				order = order[1:]
			}
			seen[txid] = struct{}{}
			order = append(order, txid)
		}
	}
}

// reconcile subscribes to newly registered addresses, drops removed ones, and
// returns the topics to alert for each watched branch root.
func (w *Watcher) reconcile(ctx context.Context, sub *chronik.Subscription, old map[[32]byte][]string) map[[32]byte][]string {
	alerts, err := w.Store.PushAlerts(ctx)
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("push alerts: could not read %s registrations; keeping the current ones", w.Network)
		}
		return old
	}
	fresh := make(map[[32]byte][]string)
	for _, a := range alerts {
		if addr, err := address.DecodeForNetwork(a.Address, w.Network); err == nil {
			root := addr.BranchRoot()
			fresh[root] = append(fresh[root], a.Topic)
		}
	}
	// A failed write means the socket dropped; the subscription re-sends its
	// whole set when it reconnects, so the errors need no handling here.
	for root := range old {
		if _, ok := fresh[root]; !ok {
			_ = sub.UnsubscribeBranch(ctx, root)
		}
	}
	for root := range fresh {
		if _, ok := old[root]; !ok {
			_ = sub.SubscribeBranch(ctx, root)
		}
	}
	return fresh
}

// alert sends one alert to each topic registered for an address txid spends
// from or pays to. It reports whether the transaction could be loaded.
func (w *Watcher) alert(ctx context.Context, watched map[[32]byte][]string, txid string, retry time.Duration) bool {
	loadCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	tx, err := w.Chronik.Tx(loadCtx, txid)
	cancel()
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("push alerts: could not load a %s transaction from Chronik", w.Network)
		}
		return false
	}
	topics := make(map[string]struct{})
	// Chronik reports a Lotus output as bytes that contain its 32-byte branch
	// roots. Checking every 32-byte window finds the watched ones without a
	// second copy of the output layout here.
	scan := func(script []byte) {
		for i := 0; i+32 <= len(script); i++ {
			for _, topic := range watched[[32]byte(script[i:i+32])] {
				topics[topic] = struct{}{}
			}
		}
	}
	for _, in := range tx.Inputs {
		scan(in.OutputScript)
	}
	for _, out := range tx.Outputs {
		scan(out.OutputScript)
	}
	for topic := range topics {
		for attempt := 1; ; attempt++ {
			sendCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			err := w.Sender.Notify(sendCtx, topic)
			cancel()
			if err == nil {
				break
			}
			if attempt == sendAttempts || !pause(ctx, retry<<(attempt-1)) {
				if ctx.Err() == nil {
					log.Printf("push alerts: alert not sent: %v", err)
				}
				break
			}
		}
	}
	return true
}
