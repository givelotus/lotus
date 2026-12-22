package notifications

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/chronik"
	"google.golang.org/protobuf/encoding/protowire"

	"vase.lotus.net/server/storage"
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

func topic(c string) string { return strings.Repeat(c, 64) }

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

type pushRequest struct{ auth, body string }

func TestWatcherAlertsRegisteredTopicsOncePerTransaction(t *testing.T) {
	node := newFakeChronik(t)

	requests := make(chan pushRequest, 16)
	var failed atomic.Bool
	push := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/push/notify" {
			t.Errorf("unexpected push request %s %s", r.Method, r.URL.Path)
		}
		requests <- pushRequest{r.Header.Get("Authorization"), string(body)}
		if failed.CompareAndSwap(false, true) {
			http.Error(w, "try again", http.StatusBadGateway)
			return
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer push.Close()
	expectPush := func(wantTopic string) {
		t.Helper()
		select {
		case got := <-requests:
			want := `{"kind":"account","topicHash":"` + wantTopic + `"}`
			if got.auth != "Bearer test-credential" || got.body != want {
				t.Fatalf("push request = %+v, want body %s", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for a push request")
		}
	}

	wallet := testAddress(t, address.Mainnet, 1)
	other := testAddress(t, address.Mainnet, 2)
	later := testAddress(t, address.Mainnet, 3)
	testnet := testAddress(t, address.Testnet, 1)

	ctx := context.Background()
	store := storage.NewMemoryStore()
	for _, alert := range []storage.PushAlert{
		{Address: wallet.String(), Topic: topic("a")},
		// A testnet registration is not this watcher's to subscribe or alert.
		{Address: testnet.String(), Topic: topic("b")},
	} {
		if err := store.AddPushAlert(ctx, alert); err != nil {
			t.Fatal(err)
		}
	}

	runCtx, stop := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		(&Watcher{
			Store:      store,
			Sender:     PushService{Origin: push.URL + "/", Token: "test-credential"},
			Network:    address.Mainnet,
			Chronik:    chronik.NewClient(node.URL),
			Poll:       10 * time.Millisecond,
			RetryDelay: time.Millisecond,
		}).Run(runCtx)
	}()
	node.expectFrame(t, subFrame(wallet.BranchRoot(), false))

	// Incoming payment: the first attempt fails and is retried.
	incoming := node.addTx(0x10, other, wallet)
	node.events <- txFrame(chronik.TxAddedToMempool, incoming)
	expectPush(topic("a"))
	expectPush(topic("a"))

	// The same transaction confirming, a transaction between strangers, and a
	// removal from the mempool send nothing. A later spend by the wallet does.
	node.events <- txFrame(chronik.TxConfirmed, incoming)
	node.events <- txFrame(chronik.TxConfirmed, node.addTx(0x11, other, later))
	spend := node.addTx(0x12, wallet, other)
	node.events <- txFrame(chronik.TxRemovedFromMempool, spend)
	node.events <- txFrame(chronik.TxConfirmed, spend)
	expectPush(topic("a"))

	// Registrations made and removed while running are picked up.
	if err := store.AddPushAlert(ctx, storage.PushAlert{Address: later.String(), Topic: topic("c")}); err != nil {
		t.Fatal(err)
	}
	node.expectFrame(t, subFrame(later.BranchRoot(), false))
	if err := store.RemovePushAlert(ctx, storage.PushAlert{Address: wallet.String(), Topic: topic("a")}); err != nil {
		t.Fatal(err)
	}
	node.expectFrame(t, subFrame(wallet.BranchRoot(), true))
	node.events <- txFrame(chronik.TxAddedToMempool, node.addTx(0x13, wallet, later))
	expectPush(topic("c"))

	stop()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("watcher did not stop")
	}
	select {
	case extra := <-requests:
		t.Fatalf("unexpected extra push request: %+v", extra)
	default:
	}
}

func TestWatcherWaitsForChronik(t *testing.T) {
	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		(&Watcher{
			Store:      storage.NewMemoryStore(),
			Network:    address.Mainnet,
			Chronik:    chronik.NewClient(down.URL),
			RetryDelay: time.Millisecond,
		}).Run(ctx)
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
