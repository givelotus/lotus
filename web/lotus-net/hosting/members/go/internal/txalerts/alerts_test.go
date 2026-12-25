package txalerts

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/chronik"
	"google.golang.org/protobuf/encoding/protowire"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/bip340"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/payreq"
	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/internal/push"
)

func field(b []byte, num protowire.Number, value []byte) []byte {
	return protowire.AppendBytes(protowire.AppendTag(b, num, protowire.BytesType), value)
}

// subFrame is the Chronik WsSub message for a branch root.
func subFrame(root [32]byte, unsub bool) []byte {
	var b []byte
	if unsub {
		b = protowire.AppendVarint(protowire.AppendTag(b, 1, protowire.VarintType), 1)
	}
	return field(b, 3, field(field(nil, 1, []byte("branch")), 2, root[:]))
}

// txFrame is the Chronik WsMsg carrying a MsgTx.
func txFrame(kind chronik.TxMsgType, txid [32]byte) []byte {
	msg := protowire.AppendVarint(protowire.AppendTag(nil, 1, protowire.VarintType), uint64(kind))
	return field(nil, 3, field(msg, 2, txid[:]))
}

func testAddress(t *testing.T, network address.Network, seed byte) address.Address {
	t.Helper()
	text, err := address.EncodeKeyHash(network, [32]byte{seed})
	if err != nil {
		t.Fatal(err)
	}
	addr, err := address.Decode(text)
	if err != nil {
		t.Fatal(err)
	}
	return addr
}

type fakeChronik struct {
	*httptest.Server
	frames chan []byte // subscription frames the watcher sent
	events chan []byte // frames to push to the watcher
	mu     sync.Mutex
	txs    map[string][]byte // display txid -> Tx protobuf
}

func newFakeChronik(t *testing.T) *fakeChronik {
	f := &fakeChronik{frames: make(chan []byte, 16), events: make(chan []byte, 16), txs: map[string][]byte{}}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if id, ok := strings.CutPrefix(r.URL.Path, "/tx/"); ok {
			f.mu.Lock()
			body, found := f.txs[id]
			f.mu.Unlock()
			if !found {
				http.NotFound(w, r)
				return
			}
			_, _ = w.Write(body)
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.CloseNow() }()
		go func() {
			for {
				_, frame, err := conn.Read(r.Context())
				if err != nil {
					return
				}
				f.frames <- frame
			}
		}()
		for {
			select {
			case <-r.Context().Done():
				return
			case frame := <-f.events:
				if conn.Write(r.Context(), websocket.MessageBinary, frame) != nil {
					return
				}
			}
		}
	}))
	t.Cleanup(f.Close)
	return f
}

// addTx stores a transaction that spends a coin of spent and pays paid, and
// returns its txid in wire order.
func (f *fakeChronik) addTx(seed byte, spent, paid address.Address) [32]byte {
	raw := [32]byte{seed}
	display := chronik.FormatHash(raw[:], chronik.HashOrderReverseNative)
	input := field(nil, 3, spent.EncodeOutput(5))
	output := field(nil, 2, paid.EncodeOutput(7))
	f.mu.Lock()
	f.txs[display] = field(field(nil, 3, input), 4, output)
	f.mu.Unlock()
	return raw
}

func (f *fakeChronik) expectFrame(t *testing.T, want []byte) {
	t.Helper()
	select {
	case got := <-f.frames:
		if !bytes.Equal(got, want) {
			t.Fatalf("subscription frame = %x, want %x", got, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for a subscription frame")
	}
}

// waitFor polls until ok reports true.
func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(2 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

// fakePush records wake-ups and fails or throttles on request.
type fakePush struct {
	mu     sync.Mutex
	topics []string
	next   []push.NotifySummary // answers for the coming calls; then success
	err    error
}

func (f *fakePush) NotifyTopic(_ context.Context, topic string, kind push.NotifyKind) (push.NotifySummary, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if kind != push.KindPayReq {
		return push.NotifySummary{}, errors.New("alerts must use the inbox wake-up")
	}
	f.topics = append(f.topics, topic)
	if f.err != nil {
		return push.NotifySummary{}, f.err
	}
	if len(f.next) > 0 {
		summary := f.next[0]
		f.next = f.next[1:]
		return summary, nil
	}
	return push.NotifySummary{Sent: 1}, nil
}

func (f *fakePush) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.topics)
}

func inboxItems(t *testing.T, inbox payreq.Store, pubkey string) []payreq.Item {
	t.Helper()
	items, err := inbox.ListByTopic(context.Background(), bip340.TopicHash("payreq", pubkey), time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	return items
}

func TestWalletActivityReachesTheWalletInboxEncrypted(t *testing.T) {
	node := newFakeChronik(t)
	walletKey, walletPub := testWallet(0x07)
	_, laterPub := testWallet(0x08)
	_, testnetPub := testWallet(0x09)

	wallet := testAddress(t, address.Mainnet, 1)
	other := testAddress(t, address.Mainnet, 2)
	later := testAddress(t, address.Mainnet, 3)
	testnet := testAddress(t, address.Testnet, 1)

	ctx := context.Background()
	store := NewMemoryStore()
	for _, reg := range []Registration{
		{Address: wallet.String(), Pubkey: walletPub},
		// A testnet registration is not this watcher's to subscribe or alert.
		{Address: testnet.String(), Pubkey: testnetPub},
	} {
		if err := store.Register(ctx, reg); err != nil {
			t.Fatal(err)
		}
	}
	inbox := payreq.NewMemoryStore()
	wake := &fakePush{}

	runCtx, stop := context.WithCancel(ctx)
	var running sync.WaitGroup
	running.Go(func() {
		(&Watcher{Store: store, Network: address.Mainnet, Chronik: chronik.NewClient(node.URL), Poll: 10 * time.Millisecond, RetryDelay: time.Millisecond}).Run(runCtx)
	})
	running.Go(func() {
		(&Deliverer{Store: store, Inbox: inbox, Notifier: wake, Idle: 2 * time.Millisecond}).Run(runCtx)
	})
	node.expectFrame(t, subFrame(wallet.BranchRoot(), false))

	// An incoming payment puts one encrypted alert in the wallet's inbox and
	// wakes the wallet.
	incoming := node.addTx(0x10, other, wallet)
	node.events <- txFrame(chronik.TxAddedToMempool, incoming)
	waitFor(t, "the first alert", func() bool { return wake.count() == 1 })
	items := inboxItems(t, inbox, walletPub)
	if len(items) != 1 {
		t.Fatalf("inbox holds %d items, want 1", len(items))
	}
	blob, err := base64.StdEncoding.DecodeString(items[0].Ciphertext)
	if err != nil {
		t.Fatal(err)
	}
	for _, clear := range [][]byte{[]byte(Title), []byte(Body), incoming[:]} {
		if bytes.Contains(blob, clear) {
			t.Fatalf("the stored alert contains %q in the clear", clear)
		}
	}
	outer, inner := decodeAlert(t, open(t, walletKey, walletPub, blob))
	wantTxID := chronik.FormatHash(incoming[:], chronik.HashOrderReverseNative)
	if outer.Type != KindWalletActivity || inner.Body.Title != Title || inner.Body.Note != Body ||
		chronik.FormatHash(inner.Body.TxID, chronik.HashOrderNative) != wantTxID {
		t.Fatalf("alert = %+v %+v, want transaction %s", outer, inner, wantTxID)
	}
	if left := items[0].ExpiresAt.Sub(items[0].CreatedAt); left < Horizon-time.Minute || left > Horizon {
		t.Fatalf("the alert stays in the inbox for %v, want seven days", left)
	}

	// The same transaction confirming, a transaction between strangers, and a
	// removal from the mempool alert nobody. A later spend by the wallet does.
	node.events <- txFrame(chronik.TxConfirmed, incoming)
	node.events <- txFrame(chronik.TxConfirmed, node.addTx(0x11, other, later))
	spend := node.addTx(0x12, wallet, other)
	node.events <- txFrame(chronik.TxRemovedFromMempool, spend)
	node.events <- txFrame(chronik.TxConfirmed, spend)
	waitFor(t, "the alert for the spend", func() bool { return wake.count() == 2 })
	if got := len(inboxItems(t, inbox, walletPub)); got != 2 {
		t.Fatalf("inbox holds %d items, want 2", got)
	}

	// Addresses added and removed while running are picked up.
	if err := store.Register(ctx, Registration{Address: later.String(), Pubkey: laterPub}); err != nil {
		t.Fatal(err)
	}
	node.expectFrame(t, subFrame(later.BranchRoot(), false))
	if err := store.Unregister(ctx, Registration{Address: wallet.String(), Pubkey: walletPub}); err != nil {
		t.Fatal(err)
	}
	node.expectFrame(t, subFrame(wallet.BranchRoot(), true))
	node.events <- txFrame(chronik.TxAddedToMempool, node.addTx(0x13, wallet, later))
	waitFor(t, "the alert for the new address", func() bool { return wake.count() == 3 })
	if a, b := len(inboxItems(t, inbox, walletPub)), len(inboxItems(t, inbox, laterPub)); a != 2 || b != 1 {
		t.Fatalf("inboxes hold %d and %d items, want 2 and 1", a, b)
	}
	if got := len(inboxItems(t, inbox, testnetPub)); got != 0 {
		t.Fatalf("a testnet wallet got %d mainnet alerts", got)
	}

	stop()
	running.Wait()
	if wake.count() != 3 {
		t.Fatalf("%d wake-ups, want 3", wake.count())
	}
}

func TestWatcherWaitsForChronik(t *testing.T) {
	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		(&Watcher{Store: NewMemoryStore(), Network: address.Mainnet, Chronik: chronik.NewClient(down.URL), RetryDelay: time.Millisecond}).Run(ctx)
	}()
	select {
	case <-done:
		t.Fatal("watcher gave up while Chronik was unreachable")
	case <-time.After(50 * time.Millisecond):
	}
	stop()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("watcher did not stop")
	}
}

// failingInbox refuses a number of puts, as a full inbox does.
type failingInbox struct {
	payreq.Store
	failures int
	puts     int
}

func (f *failingInbox) Put(ctx context.Context, topic string, blob []byte, ttl time.Duration, now time.Time) (payreq.Item, error) {
	f.puts++
	if f.failures > 0 {
		f.failures--
		return payreq.Item{}, payreq.ErrTopicFull
	}
	return f.Store.Put(ctx, topic, blob, ttl, now)
}

func TestDeliveryRetriesWithBackoffForSevenDays(t *testing.T) {
	for attempts, want := range map[int]time.Duration{0: 2 * time.Second, 1: 4 * time.Second, 5: 64 * time.Second, 11: 4096 * time.Second, 500: 4096 * time.Second} {
		if got := Backoff(attempts); got != want {
			t.Errorf("Backoff(%d) = %v, want %v", attempts, got, want)
		}
	}

	ctx := context.Background()
	_, pubkey := testWallet(0x07)
	start := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	now := start
	store := NewMemoryStore()
	if err := store.Register(ctx, Registration{Address: "any", Pubkey: pubkey}); err != nil {
		t.Fatal(err)
	}
	inbox := &failingInbox{Store: payreq.NewMemoryStore(), failures: 1}
	wake := &fakePush{next: []push.NotifySummary{{Failed: 1}, {Throttled: 1}}}
	deliverer := &Deliverer{Store: store, Inbox: inbox, Notifier: wake, Now: func() time.Time { return now }}
	attempt := func(wantWork bool) {
		t.Helper()
		if worked, err := deliverer.DeliverNext(ctx); err != nil || worked != wantWork {
			t.Fatalf("DeliverNext = %v, %v; want %v", worked, err, wantWork)
		}
	}

	if err := store.Enqueue(ctx, []string{pubkey}, key("1"), now); err != nil {
		t.Fatal(err)
	}
	attempt(true) // the inbox refuses: nothing stored, no wake-up
	if inbox.puts != 1 || wake.count() != 0 {
		t.Fatalf("after a refused put: %d puts, %d wake-ups", inbox.puts, wake.count())
	}
	attempt(false) // not due yet
	now = now.Add(2 * time.Second)
	attempt(true) // stored; the wake-up fails
	now = now.Add(4 * time.Second)
	attempt(true) // the wake-up is throttled
	now = now.Add(8*time.Second - time.Millisecond)
	attempt(false)
	now = now.Add(time.Millisecond)
	attempt(true) // delivered
	now = now.Add(time.Hour)
	attempt(false)
	// The alert was encrypted and stored once, and only the wake-up was repeated.
	if inbox.puts != 2 || wake.count() != 3 || len(inboxItems(t, inbox.Store, pubkey)) != 1 {
		t.Fatalf("%d puts, %d wake-ups, %d stored", inbox.puts, wake.count(), len(inboxItems(t, inbox.Store, pubkey)))
	}

	// An alert that never gets through is retried for seven days, then dropped.
	wake.err = errors.New("push provider is down")
	created := now
	if err := store.Enqueue(ctx, []string{pubkey}, key("2"), now); err != nil {
		t.Fatal(err)
	}
	tries := 0
	for ; now.Before(created.Add(Horizon + 24*time.Hour)); now = now.Add(time.Second) {
		worked, err := deliverer.DeliverNext(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if worked {
			tries++
			if now.After(created.Add(Horizon)) {
				t.Fatalf("an attempt was made %v after the transaction", now.Sub(created))
			}
			// Skip ahead: nothing can be due sooner than two seconds from now.
			now = now.Add(time.Second)
		}
	}
	// 11 doubling waits reach the cap after about 68 minutes; the rest of the
	// seven days is one attempt every 4096 seconds.
	if tries < 150 || tries > 165 {
		t.Fatalf("%d attempts in seven days, want about 158", tries)
	}

	// A registration that cannot be encrypted to is dropped, not retried.
	if err := store.Register(ctx, Registration{Address: "any", Pubkey: strings.Repeat("0", 64)}); err != nil {
		t.Fatal(err)
	}
	wake.err = nil
	calls := wake.count()
	if err := store.Enqueue(ctx, []string{strings.Repeat("0", 64)}, key("3"), now); err != nil {
		t.Fatal(err)
	}
	attempt(true)
	now = now.Add(Horizon)
	attempt(false)
	if wake.count() != calls {
		t.Fatal("a wake-up was sent for an alert that could not be encrypted")
	}
}
