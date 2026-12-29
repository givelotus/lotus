package chronik

import (
	"bytes"
	"context"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/protobuf/encoding/protowire"

	"github.com/givelotus/lotus/sdk/go/address"
)

func buildOutPointProto(txidRaw []byte, idx uint32) []byte {
	var b []byte
	b = protowire.AppendTag(b, 1, protowire.BytesType)
	b = protowire.AppendBytes(b, txidRaw)
	b = protowire.AppendTag(b, 2, protowire.VarintType)
	b = protowire.AppendVarint(b, uint64(idx))
	return b
}

func buildTokenProto(tokenID string, atoms uint64) []byte {
	var b []byte
	b = protowire.AppendTag(b, 1, protowire.BytesType)
	b = protowire.AppendString(b, tokenID)
	b = protowire.AppendTag(b, 4, protowire.VarintType)
	b = protowire.AppendVarint(b, atoms)
	return b
}

func TestChronikHTTPClient(t *testing.T) {
	tipHashRaw, _ := hex.DecodeString("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f")
	tipHashRev, _ := ReverseHex32("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f")
	txidRaw, _ := hex.DecodeString("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
	tokenIDHex := "1f97bf81ae375cabbc7364d9f40d5ebc5d2e91f4ec01b4837c3acbedeccf4a8c"

	var infoAttempts atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/blockchain-info":
			// Simulate transient 503 on first attempt to verify retry.
			if infoAttempts.Add(1) == 1 {
				w.Header().Set("Content-Type", protobufContentType)
				w.WriteHeader(http.StatusServiceUnavailable)
				var errMsg []byte
				errMsg = protowire.AppendTag(errMsg, 2, protowire.BytesType)
				errMsg = protowire.AppendString(errMsg, "index_unavailable")
				_, _ = w.Write(errMsg)
				return
			}
			var b []byte
			b = protowire.AppendTag(b, 1, protowire.BytesType)
			b = protowire.AppendBytes(b, tipHashRaw)
			b = protowire.AppendTag(b, 2, protowire.VarintType)
			b = protowire.AppendVarint(b, 12345)
			w.Header().Set("Content-Type", protobufContentType)
			_, _ = w.Write(b)

		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/script/branch/"):
			var su []byte
			su = protowire.AppendTag(su, 1, protowire.BytesType)
			su = protowire.AppendBytes(su, buildOutPointProto(txidRaw, 2))
			su = protowire.AppendTag(su, 2, protowire.VarintType)
			su = protowire.AppendVarint(su, 100)
			su = protowire.AppendTag(su, 5, protowire.VarintType)
			su = protowire.AppendVarint(su, 500000)
			su = protowire.AppendTag(su, 14, protowire.VarintType)
			su = protowire.AppendVarint(su, 381407)
			su = protowire.AppendTag(su, 15, protowire.VarintType)
			su = protowire.AppendVarint(su, uint64(TxStatusConfirmed))

			var resp []byte
			resp = protowire.AppendTag(resp, 1, protowire.BytesType)
			resp = protowire.AppendBytes(resp, []byte{0x01, 0x02})
			resp = protowire.AppendTag(resp, 2, protowire.BytesType)
			resp = protowire.AppendBytes(resp, su)
			w.Header().Set("Content-Type", protobufContentType)
			_, _ = w.Write(resp)

		case r.Method == http.MethodGet && r.URL.Path == "/token-id/"+tokenIDHex+"/utxos":
			var u []byte
			u = protowire.AppendTag(u, 1, protowire.BytesType)
			u = protowire.AppendBytes(u, buildOutPointProto(txidRaw, 0))
			u = protowire.AppendTag(u, 2, protowire.VarintType)
			u = protowire.AppendVarint(u, 101)
			u = protowire.AppendTag(u, 4, protowire.VarintType)
			u = protowire.AppendVarint(u, 0)
			u = protowire.AppendTag(u, 7, protowire.BytesType)
			u = protowire.AppendBytes(u, buildTokenProto(tokenIDHex, 250))

			var resp []byte
			resp = protowire.AppendTag(resp, 1, protowire.BytesType)
			resp = protowire.AppendBytes(resp, u)
			w.Header().Set("Content-Type", protobufContentType)
			_, _ = w.Write(resp)

		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/tx/"):
			var bm []byte
			bm = protowire.AppendTag(bm, 1, protowire.VarintType)
			bm = protowire.AppendVarint(bm, 105)
			bm = protowire.AppendTag(bm, 2, protowire.BytesType)
			bm = protowire.AppendBytes(bm, tipHashRaw)
			bm = protowire.AppendTag(bm, 3, protowire.VarintType)
			bm = protowire.AppendVarint(bm, 1797097717)

			var out []byte
			out = protowire.AppendTag(out, 1, protowire.VarintType)
			out = protowire.AppendVarint(out, 1000)
			out = protowire.AppendTag(out, 7, protowire.BytesType)
			out = protowire.AppendBytes(out, tipHashRaw)

			var tx []byte
			tx = protowire.AppendTag(tx, 1, protowire.BytesType)
			tx = protowire.AppendBytes(tx, txidRaw)
			tx = protowire.AppendTag(tx, 2, protowire.VarintType)
			tx = protowire.AppendVarint(tx, 7)
			tx = protowire.AppendTag(tx, 4, protowire.BytesType)
			tx = protowire.AppendBytes(tx, out)
			tx = protowire.AppendTag(tx, 8, protowire.BytesType)
			tx = protowire.AppendBytes(tx, bm)
			tx = protowire.AppendTag(tx, 17, protowire.VarintType)
			tx = protowire.AppendVarint(tx, uint64(TxStatusConfirmed))

			w.Header().Set("Content-Type", protobufContentType)
			_, _ = w.Write(tx)

		case r.Method == http.MethodPost && r.URL.Path == "/broadcast-tx":
			rawReq, _ := io.ReadAll(r.Body)
			if len(rawReq) == 0 {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			var resp []byte
			resp = protowire.AppendTag(resp, 1, protowire.BytesType)
			resp = protowire.AppendBytes(resp, txidRaw)
			w.Header().Set("Content-Type", protobufContentType)
			_, _ = w.Write(resp)

		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := NewClient(srv.URL)
	ctx := context.Background()

	// 1. BlockchainInfo (verifies 503 retry + reverse-native hash order).
	info, err := client.BlockchainInfo(ctx)
	if err != nil {
		t.Fatalf("BlockchainInfo: %v", err)
	}
	if info.TipHeight != 12345 || info.TipHash != tipHashRev {
		t.Fatalf("BlockchainInfo = %+v, want height=12345 hash=%s", info, tipHashRev)
	}
	if infoAttempts.Load() != 2 {
		t.Fatalf("expected 2 attempts after 503 retry, got %d", infoAttempts.Load())
	}

	// 2. AddressUTXOs / BranchUTXOs.
	addr, err := address.Decode("xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx")
	if err != nil {
		t.Fatal(err)
	}
	utxos, err := client.AddressUTXOs(ctx, addr)
	if err != nil {
		t.Fatalf("AddressUTXOs: %v", err)
	}
	if len(utxos) != 1 || utxos[0].Sats != 500000 || utxos[0].OutPoint.OutIdx != 2 || utxos[0].ExpiryHeight == nil || *utxos[0].ExpiryHeight != 381407 {
		t.Fatalf("unexpected AddressUTXOs: %+v", utxos)
	}

	// 3. TokenUTXOs.
	tokUtxos, err := client.TokenUTXOs(ctx, tokenIDHex)
	if err != nil {
		t.Fatalf("TokenUTXOs: %v", err)
	}
	if len(tokUtxos) != 1 || tokUtxos[0].Token == nil || tokUtxos[0].Token.Atoms != 250 || tokUtxos[0].Token.TokenID != tokenIDHex {
		t.Fatalf("unexpected TokenUTXOs: %+v", tokUtxos)
	}

	// 4. Tx lookup.
	tx, err := client.Tx(ctx, hex.EncodeToString(txidRaw))
	if err != nil {
		t.Fatalf("Tx: %v", err)
	}
	if tx.Version != 7 || tx.Block == nil || tx.Block.Height != 105 || len(tx.Outputs) != 1 || len(tx.Outputs[0].StateRoot) != 32 {
		t.Fatalf("unexpected Tx: %+v", tx)
	}

	// 5. BroadcastTx.
	broadcastTxID, err := client.BroadcastTx(ctx, []byte{0x07, 0x00, 0x00, 0x00}, false)
	if err != nil {
		t.Fatalf("BroadcastTx: %v", err)
	}
	if broadcastTxID != hex.EncodeToString(txidRaw) {
		t.Fatalf("BroadcastTx txid = %s, want %x", broadcastTxID, txidRaw)
	}
}

func TestChronikWebSocketAndReorgEvents(t *testing.T) {
	blkHashRaw, _ := hex.DecodeString("1111111111111111111111111111111111111111111111111111111111111111")
	txHashRaw, _ := hex.DecodeString("2222222222222222222222222222222222222222222222222222222222222222")

	var subCount atomic.Int32
	var unsubSeen atomic.Bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/ws" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.CloseNow() }()

		// Read 3 subscriptions (blocks, branch, token), then the branch unsubscription.
		for i := 0; i < 4; i++ {
			_, frame, err := conn.Read(r.Context())
			if err != nil {
				return
			}
			if i == 3 {
				var root [32]byte
				root[0] = 0xcd
				if !bytes.Equal(frame, encodeWsSubScript(ScriptTypeBranch, root[:], true)) {
					return
				}
				unsubSeen.Store(true)
				continue
			}
			subCount.Add(1)
		}

		// Push BLK_CONNECTED, BLK_DISCONNECTED (reorg!), and TX_STATUS_CHANGED (frozen)
		sendBlock := func(msgType BlockMsgType, height int32) {
			var inner []byte
			inner = protowire.AppendTag(inner, 1, protowire.VarintType)
			inner = protowire.AppendVarint(inner, uint64(msgType))
			inner = protowire.AppendTag(inner, 2, protowire.BytesType)
			inner = protowire.AppendBytes(inner, blkHashRaw)
			inner = protowire.AppendTag(inner, 3, protowire.VarintType)
			inner = protowire.AppendVarint(inner, uint64(height))
			var frame []byte
			frame = protowire.AppendTag(frame, 2, protowire.BytesType)
			frame = protowire.AppendBytes(frame, inner)
			_ = conn.Write(r.Context(), websocket.MessageBinary, frame)
		}

		sendBlock(BlockConnected, 500)
		sendBlock(BlockDisconnected, 500)

		var txInner []byte
		txInner = protowire.AppendTag(txInner, 1, protowire.VarintType)
		txInner = protowire.AppendVarint(txInner, uint64(TxStatusChanged))
		txInner = protowire.AppendTag(txInner, 2, protowire.BytesType)
		txInner = protowire.AppendBytes(txInner, txHashRaw)
		txInner = protowire.AppendTag(txInner, 4, protowire.VarintType)
		txInner = protowire.AppendVarint(txInner, uint64(TxStatusFrozen))
		var txFrame []byte
		txFrame = protowire.AppendTag(txFrame, 3, protowire.BytesType)
		txFrame = protowire.AppendBytes(txFrame, txInner)
		_ = conn.Write(r.Context(), websocket.MessageBinary, txFrame)

		// Keep socket open until client closes.
		_, _, _ = conn.Read(r.Context())
	}))
	defer srv.Close()

	reorgCh := make(chan BlockEvent, 1)
	txCh := make(chan TxEvent, 1)

	client := NewClient(srv.URL)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	sub, err := client.Subscribe(ctx, WsConfig{
		DisableAutoReconnect: true,
		OnBlockDisconnected: func(ev BlockEvent) {
			reorgCh <- ev
		},
		OnTx: func(ev TxEvent) {
			txCh <- ev
		},
	})
	if err != nil {
		t.Fatalf("Subscribe: %v", err)
	}
	defer func() { _ = sub.Close() }()

	if err := sub.SubscribeBlocks(ctx); err != nil {
		t.Fatal(err)
	}
	var root [32]byte
	root[0] = 0xab
	if err := sub.SubscribeBranch(ctx, root); err != nil {
		t.Fatal(err)
	}
	if err := sub.SubscribeTokenID(ctx, "1f97bf81ae375cabbc7364d9f40d5ebc5d2e91f4ec01b4837c3acbedeccf4a8c"); err != nil {
		t.Fatal(err)
	}
	// Dropping a branch that was never added still sends the unsubscription and
	// leaves the three live subscriptions in place.
	var other [32]byte
	other[0] = 0xcd
	if err := sub.UnsubscribeBranch(ctx, other); err != nil {
		t.Fatal(err)
	}

	select {
	case ev := <-reorgCh:
		if ev.Type != BlockDisconnected || ev.Type.EventName() != "block.disconnected" || ev.BlockHeight != 500 {
			t.Fatalf("unexpected reorg event: %+v", ev)
		}
	case <-ctx.Done():
		t.Fatalf("timed out waiting for block.disconnected reorg event")
	}

	select {
	case ev := <-txCh:
		if ev.Type != TxStatusChanged || ev.TxStatus != TxStatusFrozen {
			t.Fatalf("unexpected tx event: %+v", ev)
		}
	case <-ctx.Done():
		t.Fatalf("timed out waiting for tx event")
	}

	if subCount.Load() != 3 {
		t.Fatalf("expected 3 subscriptions sent, got %d", subCount.Load())
	}
	if !unsubSeen.Load() {
		t.Fatal("branch unsubscription was not sent")
	}
}

func TestBranchRootURLOrder(t *testing.T) {
	addr, err := address.Decode("xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx")
	if err != nil {
		t.Fatal(err)
	}
	root := addr.BranchRoot()
	var display [32]byte
	for i, b := range root {
		display[31-i] = b
	}
	want := "/script/branch/" + hex.EncodeToString(display[:]) + "/utxos"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != want {
			t.Errorf("got %s, want %s", r.URL.Path, want)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	c := NewClient(srv.URL)
	if _, err := c.AddressUTXOs(context.Background(), addr); err != nil {
		t.Fatal(err)
	}
	if _, err := c.BranchUTXOs(context.Background(), root); err != nil {
		t.Fatal(err)
	}
}
