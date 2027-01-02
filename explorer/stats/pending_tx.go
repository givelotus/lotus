package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"math/big"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
)

// The confirmed index knows only transactions in blocks. A waiting one is read
// from the node's core routes, /tx and /raw-tx, and turned into the confirmed
// index's own records, so both kinds share one JSON shape and one page.

const (
	pendingTxCacheFor = 5 * time.Second
	pendingTxCacheMax = 64
	pendingPageItems  = 100
	pendingPageBytes  = 200_000 // The browser reads at most 256 KiB.
	pendingWireChunk  = 32768
)

// pendingTx is one reading of a transaction; tx is nil when it is not waiting.
type pendingTx struct {
	done chan struct{}
	at   time.Time
	err  error
	tx   *chronikpb.Tx
	raw  []byte // nil when the node does not serve it
}

// pendingTxReader shares each reading between everyone who asks for the same
// transaction, so an open page does not cost the node a request per visitor.
type pendingTxReader struct {
	read func(ctx context.Context, txid string) (*chronikpb.Tx, []byte, error)
	now  func() time.Time

	mu      sync.Mutex
	entries map[string]*pendingTx
}

// get returns a reading at most pendingTxCacheFor old. The read goes on if the
// visitor who started it leaves.
func (c *pendingTxReader) get(ctx context.Context, txid string) (*pendingTx, error) {
	c.mu.Lock()
	entry := c.entries[txid]
	if entry == nil || (!entry.at.IsZero() && c.now().Sub(entry.at) >= pendingTxCacheFor) {
		entry = &pendingTx{done: make(chan struct{})}
		c.entries[txid] = entry
		c.dropOldLocked()
		go func() {
			readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), proxyRequestDeadline)
			defer cancel()
			entry.tx, entry.raw, entry.err = c.read(readCtx, txid)
			c.mu.Lock()
			entry.at = c.now()
			c.mu.Unlock()
			close(entry.done)
		}()
	}
	c.mu.Unlock()
	select {
	case <-entry.done:
		return entry, entry.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// dropOldLocked forgets expired readings, and the oldest beyond the limit.
// Readings in progress stay: they are bounded by the requests that wait.
func (c *pendingTxReader) dropOldLocked() {
	for {
		finished, oldest := 0, ""
		for txid, entry := range c.entries {
			if entry.at.IsZero() {
				continue
			}
			if c.now().Sub(entry.at) >= pendingTxCacheFor {
				delete(c.entries, txid)
				continue
			}
			finished++
			if oldest == "" || entry.at.Before(c.entries[oldest].at) {
				oldest = txid
			}
		}
		if finished <= pendingTxCacheMax {
			return
		}
		delete(c.entries, oldest)
	}
}

// readPendingTx reads one transaction from the node. The core routes carry no
// index snapshot, so the network is checked before and after.
func (p *chronikProxy) readPendingTx(ctx context.Context, txid string) (*chronikpb.Tx, []byte, error) {
	verified, ok := p.ready(ctx)
	if !ok {
		return nil, nil, errors.New("Chronik network or instance checkpoint unavailable")
	}
	upstream, err := p.readUpstream(ctx, "/tx/"+txid, "", http.MethodGet, nil)
	if err != nil || (upstream.status != http.StatusOK && upstream.status != http.StatusNotFound) {
		return nil, nil, errors.New("Pending transaction lookup unavailable")
	}
	var tx *chronikpb.Tx
	var raw []byte
	if upstream.status == http.StatusOK {
		tx = &chronikpb.Tx{}
		if err := proto.Unmarshal(upstream.bytes, tx); err != nil || formatHashBytes(tx.GetTxid(), p.hashOrder()) != txid {
			return nil, nil, errors.New("Chronik returned a different pending transaction")
		}
		hasBlock := tx.GetBlock() != nil
		state := txStatus(tx.GetTxStatus(), hasBlock)
		if state == "unknown" || hasBlock != (state == "confirmed") {
			return nil, nil, errors.New("Chronik returned inconsistent transaction status")
		}
		if hasBlock {
			tx = nil
		} else {
			// The relay in front of a hosted node may not pass this route.
			var wire chronikpb.RawTx
			if p.readProto(ctx, "/raw-tx/"+txid, &wire) && uint32(len(wire.GetRawTx())) == tx.GetSize() {
				raw = wire.GetRawTx()
			}
		}
	}
	fresh, ok := p.ready(ctx)
	if !ok || fresh.state.Epoch != verified.state.Epoch || fresh.state.Generation != verified.state.Generation || fresh.state.Indexed != verified.state.Indexed {
		return nil, nil, errors.New("Chronik changed publication while serving the pending lookup")
	}
	return tx, raw, nil
}

// handlePendingTx serves /transactions/by-id/<txid>/pending and, below it, the
// inputs, outputs and wire of a transaction that waits for a block.
func (p *chronikProxy) handlePendingTx(w http.ResponseWriter, r *http.Request, txid, part string) {
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || (part == "" && r.URL.RawQuery != "") {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	reading, err := p.pendingTxs.get(r.Context(), txid)
	if err != nil {
		writeUnavailableJSON(w, err.Error(), "index_unavailable")
		return
	}
	if reading.tx == nil || (part == "wire" && reading.raw == nil) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	tx, order := reading.tx, p.hashOrder()
	var data jsonObject
	switch part {
	case "":
		data = pendingTxJSON(tx, reading.raw != nil, p.hashOrder())
	case "inputs":
		data, err = pendingPage(query.Get("cursor"), len(tx.GetInputs()), func(i int) (any, error) { return pendingInputJSON(tx, i, order) })
	case "outputs":
		data, err = pendingPage(query.Get("cursor"), len(tx.GetOutputs()), func(i int) (any, error) { return pendingOutputJSON(tx, i, order) })
	case "wire":
		data, err = pendingWireJSON(txid, reading.raw, query)
	}
	if errors.Is(err, errPendingRange) {
		writeErrorJSON(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err != nil {
		writeUnavailableJSON(w, "Chronik returned a malformed pending transaction", "index_unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(jsonObject{
		"api_version": "1", "txid": txid, "tx_status": txStatus(tx.GetTxStatus(), false), "data": data,
	})
}

var (
	errPendingRange = errors.New("invalid cursor or range")
	errLotusOutput  = errors.New("malformed Lotus output")
)

func pendingTxJSON(tx *chronikpb.Tx, hasWire bool, order string) jsonObject {
	out := jsonObject{
		"input_count": strconv.Itoa(len(tx.GetInputs())), "output_count": strconv.Itoa(len(tx.GetOutputs())),
		"wire_size": dec32(tx.GetSize()), "lock": dec32(tx.GetLockTime()), "wire_available": hasWire,
		"time_first_seen": nil, "totals": txTotalsJSON(tx), "tokens": txTokensJSON(tx, order),
	}
	if seen := tx.GetTimeFirstSeen(); seen > 0 {
		out["time_first_seen"] = strconv.FormatInt(seen, 10)
	}
	return out
}

// txTotalsJSON adds up a transaction's native coins. Token coins hold none, a
// mint input spends none, and a block reward pays no fee.
func txTotalsJSON(tx *chronikpb.Tx) jsonObject {
	var in, out int64
	for _, input := range tx.GetInputs() {
		in += input.GetSats()
	}
	for _, output := range tx.GetOutputs() {
		out += output.GetSats()
	}
	totals := jsonObject{"output_atoms": strconv.FormatInt(out, 10), "fee_atoms": nil}
	if !tx.GetIsCoinbase() && in >= out {
		totals["fee_atoms"] = strconv.FormatInt(in-out, 10)
	}
	return totals
}

// txTokensJSON lists the tokens a transaction moved, each with its own units:
// what it paid out, or what it spent when that is more, because the rest was
// burned. Units of one token say nothing about another's, or about XPI.
func txTokensJSON(tx *chronikpb.Tx, order string) []jsonObject {
	type units struct{ spent, sent big.Int }
	moved := map[string]*units{}
	of := func(token *chronikpb.Token) *units {
		if moved[token.GetTokenId()] == nil {
			moved[token.GetTokenId()] = new(units)
		}
		return moved[token.GetTokenId()]
	}
	add := func(sum *big.Int, token *chronikpb.Token) {
		sum.Add(sum, new(big.Int).SetUint64(token.GetAtoms()))
	}
	for _, input := range tx.GetInputs() {
		if token := input.GetToken(); token != nil {
			add(&of(token).spent, token)
		}
	}
	for _, output := range tx.GetOutputs() {
		if token := output.GetToken(); token != nil {
			add(&of(token).sent, token)
		}
	}
	out := []jsonObject{}
	for _, id := range slices.Sorted(maps.Keys(moved)) {
		raw, err := hex.DecodeString(id)
		if err != nil || len(raw) != 32 {
			continue // Not a token of this chain.
		}
		slices.Reverse(raw) // The node writes this ID out byte-reversed.
		amount := &moved[id].sent
		if moved[id].spent.Cmp(amount) > 0 {
			amount = &moved[id].spent
		}
		if amount.Sign() == 0 {
			continue // A 0-value copy moves no units of the token.
		}
		out = append(out, jsonObject{"token_id": formatHashBytes(raw, order), "units": amount.String()})
	}
	return out
}

// pendingPage renders items from cursor on, until the page is full.
func pendingPage(cursor string, count int, item func(int) (any, error)) (jsonObject, error) {
	start := 0
	if cursor != "" {
		var err error
		if start, err = strconv.Atoi(cursor); err != nil || start < 0 || start >= count || strconv.Itoa(start) != cursor {
			return nil, errPendingRange
		}
	}
	items, size, next := []any{}, 0, start
	for ; next < count && len(items) < pendingPageItems; next++ {
		value, err := item(next)
		if err != nil {
			return nil, err
		}
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		if size += len(raw) + 1; size > pendingPageBytes && len(items) > 0 {
			break
		}
		items = append(items, json.RawMessage(raw))
	}
	page := jsonObject{"items": items, "next_cursor": nil, "exhausted": next == count}
	if next < count {
		page["next_cursor"] = strconv.Itoa(next)
	}
	return page, nil
}

// pendingInputJSON is the confirmed index's input record without what the core
// route does not say: where the coin was created and, for a coin with several
// spending paths, which one was used.
func pendingInputJSON(tx *chronikpb.Tx, i int, order string) (any, error) {
	in := tx.GetInputs()[i]
	record := &chronikpb.LotusTxInputRecord{
		InputIndex: uint32(i), PrevTxid: in.GetPrevOut().GetTxid(), PrevIndex: in.GetPrevOut().GetOutIdx(),
		Sequence: in.GetSequenceNo(), Flags: 1, Kind: "spend",
	}
	witnessesKnown := true
	if in.GetIsMint() {
		record.Flags, record.Kind, record.WitnessCount = 3, "mint", 1
	} else {
		coin, err := lotusOutputRecord(in.GetOutputScript(), in.GetSats(), in.GetIsLegacy())
		if err != nil {
			return nil, err
		}
		coin.Txid, coin.OutIdx = record.PrevTxid, record.PrevIndex
		record.ResolvedCoin = &chronikpb.LotusResolvedCoin{Availability: "complete", Output: coin}
		switch {
		case in.GetExpiredSpend():
			record.Flags, record.Kind = 6, "expired_spend"
		case tx.GetVersion() != 7:
			record.Flags, record.Kind = 4, "legacy_spend"
		case len(coin.GetPaths()) == 1:
			record.PathIndex, record.WitnessCount = new(uint32), uint32(len(coin.GetPaths()[0].GetIndices()))
		case coin.GetIsLegacy():
			record.PathIndex, record.WitnessCount = new(uint32), 1
		default:
			witnessesKnown = false
		}
	}
	out := txInputJSON(order)(record).(jsonObject)
	if !witnessesKnown {
		out["witness_count"] = nil
	}
	if coin, ok := out["resolved_coin"].(jsonObject)["output"].(jsonObject); ok {
		delete(coin, "tx_status") // Whether that transaction waits too is not known here.
	}
	return out, nil
}

func pendingOutputJSON(tx *chronikpb.Tx, i int, order string) (any, error) {
	output := tx.GetOutputs()[i]
	record, err := lotusOutputRecord(output.GetOutputScript(), output.GetSats(), output.GetIsLegacy())
	if err != nil {
		return nil, err
	}
	record.Txid, record.OutIdx, record.TxStatus = tx.GetTxid(), uint32(i), tx.GetTxStatus()
	out := outputJSON(record, false, order)
	if spend := output.GetSpentBy(); spend != nil {
		out["unconfirmed_spend"] = jsonObject{"txid": formatHashBytes(spend.GetTxid(), order), "input_index": dec32(spend.GetInputIdx())}
	}
	return out, nil
}

// lotusOutputRecord reads a coin as Chronik's core routes give it: an output's
// bytes, or the script and amount of a Lotus Legacy coin
// (Output::Decode in the node's chronik/native/ext/lotus_v2/types.cpp).
func lotusOutputRecord(script []byte, sats int64, legacy bool) (*chronikpb.LotusOutputRecord, error) {
	if legacy {
		flags := uint32(0x80)
		if (len(script) > 0 && script[0] == 0x6a) || len(script) > 10000 {
			flags |= 2
		}
		return &chronikpb.LotusOutputRecord{Flags: flags, Value: uint64(sats), IsBurn: flags&2 != 0, IsLegacy: true, LegacyScript: script}, nil
	}
	// The node marks a burn, which nobody can spend, with OP_RETURN in front.
	rest, marked := bytes.CutPrefix(script, []byte{0x6a})
	short := false
	take := func(n int) []byte {
		if short || n > len(rest) {
			short = true
			return make([]byte, n)
		}
		part := rest[:n]
		rest = rest[n:]
		return part
	}
	count := func() int { return int(min(take(1)[0], 17)) } // At most 16 of anything.
	flags := take(1)[0]
	value, _ := protowire.ConsumeFixed64(take(8))
	record := &chronikpb.LotusOutputRecord{
		Flags: uint32(flags), Value: value, HasToken: flags&1 != 0, IsBurn: flags&2 != 0, HasState: flags&4 != 0,
	}
	if record.HasToken {
		record.TokenId = take(32)
	}
	if record.HasState {
		record.StateRoot = take(32)
	}
	branches := count()
	for range branches {
		record.Branches = append(record.Branches, take(32))
	}
	paths := count()
	for range paths {
		path := &chronikpb.LotusBranchPath{}
		for range count() {
			index := uint32(take(1)[0])
			if index >= uint32(branches) {
				return nil, errLotusOutput
			}
			path.Indices = append(path.Indices, index)
		}
		record.Paths = append(record.Paths, path)
	}
	if short || len(rest) != 0 || flags&0xf8 != 0 || marked && !record.IsBurn || branches == 0 || branches > 16 || paths > 16 {
		return nil, errLotusOutput
	}
	return record, nil
}

func pendingWireJSON(txid string, raw []byte, query url.Values) (jsonObject, error) {
	number := func(name string, fallback int) int {
		if !query.Has(name) {
			return fallback
		}
		n, err := strconv.ParseUint(query.Get(name), 10, 31)
		if err != nil {
			return math.MaxInt32
		}
		return int(n)
	}
	offset, length := number("offset", 0), number("length", pendingWireChunk)
	if offset > len(raw) || length < 1 || length > pendingWireChunk {
		return nil, errPendingRange
	}
	end := min(offset+length, len(raw))
	out := jsonObject{
		"txid": txid, "txhash": nil, "total_bytes": strconv.Itoa(len(raw)), "offset": strconv.Itoa(offset),
		"bytes_hex": hex.EncodeToString(raw[offset:end]), "next_offset": nil,
	}
	if end < len(raw) {
		out["next_offset"] = strconv.Itoa(end)
	}
	return out, nil
}

// addTxTotals adds a confirmed transaction's totals and the tokens it moved,
// which its index record does not have.
func (p *chronikProxy) addTxTotals(ctx context.Context, data jsonObject) {
	txid, _ := data["txid"].(string)
	var tx chronikpb.Tx
	if hashPattern.MatchString(txid) && p.readProto(ctx, "/tx/"+txid, &tx) && formatHashBytes(tx.GetTxid(), p.hashOrder()) == txid {
		data["totals"], data["tokens"] = txTotalsJSON(&tx), txTokensJSON(&tx, p.hashOrder())
	}
}

// addUnconfirmedSpend marks a confirmed output that a waiting transaction
// spends. The /branches routes mark theirs in the node.
func (p *chronikProxy) addUnconfirmedSpend(ctx context.Context, data jsonObject) {
	txid, _ := data["txid"].(string)
	index, err := strconv.ParseUint(data["out_idx"].(string), 10, 32)
	if err != nil || data["spend"] != nil || data["is_burn"] == true {
		return
	}
	var tx, spender chronikpb.Tx
	if !p.readProto(ctx, "/tx/"+txid, &tx) || formatHashBytes(tx.GetTxid(), p.hashOrder()) != txid || index >= uint64(len(tx.GetOutputs())) {
		return
	}
	spend := tx.GetOutputs()[index].GetSpentBy()
	if len(spend.GetTxid()) != 32 {
		return
	}
	spenderID := formatHashBytes(spend.GetTxid(), p.hashOrder())
	if !p.readProto(ctx, "/tx/"+spenderID, &spender) || formatHashBytes(spender.GetTxid(), p.hashOrder()) != spenderID || spender.GetBlock() != nil {
		return
	}
	if status := txStatus(spender.GetTxStatus(), false); status == "unconfirmed" || status == "frozen" {
		data["unconfirmed_spend"] = jsonObject{"txid": spenderID, "input_index": dec32(spend.GetInputIdx()), "tx_status": status}
	}
}
