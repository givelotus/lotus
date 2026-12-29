package txalerts

import (
	"context"
	"log"
	"time"

	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/chronik"
)

// Watcher queues an alert for every registered wallet whose address a new
// transaction spends from or pays to, on one network.
type Watcher struct {
	Store   Store
	Network address.Network
	Chronik *chronik.Client
	// Poll is how often registrations are re-read; RetryDelay is the first wait
	// before retrying Chronik. Zero means 5s and 1s.
	Poll       time.Duration
	RetryDelay time.Duration
}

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
			log.Printf("transaction alerts: cannot reach Chronik for %s yet; retrying", w.Network)
		}
		if !pause(ctx, wait) {
			return
		}
	}
	defer func() { _ = sub.Close() }()

	watched := w.reconcile(ctx, sub, nil)
	tick := time.NewTicker(poll)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			watched = w.reconcile(ctx, sub, watched)
		case txid := <-events:
			w.queue(ctx, watched, txid)
		}
	}
}

// reconcile subscribes to newly registered addresses, drops removed ones, and
// returns the wallets to alert for each watched branch root.
func (w *Watcher) reconcile(ctx context.Context, sub *chronik.Subscription, old map[[32]byte][]string) map[[32]byte][]string {
	regs, err := w.Store.Registrations(ctx)
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("transaction alerts: could not read %s registrations; keeping the current ones", w.Network)
		}
		return old
	}
	fresh := make(map[[32]byte][]string)
	for _, reg := range regs {
		if addr, err := address.DecodeForNetwork(reg.Address, w.Network); err == nil {
			root := addr.BranchRoot()
			fresh[root] = append(fresh[root], reg.Pubkey)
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

// queue records one alert for each wallet with an address txid touches. A
// transaction is reported in the mempool and again when it confirms; the queue
// keeps one alert per wallet and transaction.
func (w *Watcher) queue(ctx context.Context, watched map[[32]byte][]string, txid string) {
	loadCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	tx, err := w.Chronik.Tx(loadCtx, txid)
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("transaction alerts: could not load a %s transaction from Chronik", w.Network)
		}
		return
	}
	wallets := make(map[string]struct{})
	// Chronik reports a Lotus output as bytes that contain its 32-byte branch
	// roots. Checking every 32-byte window finds the watched ones without a
	// second copy of the output layout here.
	scan := func(script []byte) {
		for i := 0; i+32 <= len(script); i++ {
			for _, pubkey := range watched[[32]byte(script[i:i+32])] {
				wallets[pubkey] = struct{}{}
			}
		}
	}
	for _, in := range tx.Inputs {
		scan(in.OutputScript)
	}
	for _, out := range tx.Outputs {
		scan(out.OutputScript)
	}
	if len(wallets) == 0 {
		return
	}
	pubkeys := make([]string, 0, len(wallets))
	for pubkey := range wallets {
		pubkeys = append(pubkeys, pubkey)
	}
	if err := w.Store.Enqueue(loadCtx, pubkeys, txid, time.Now().UTC()); err != nil && ctx.Err() == nil {
		log.Printf("transaction alerts: could not queue a %s alert", w.Network)
	}
}
