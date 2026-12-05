package main

import (
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"
	"net/url"
	"strconv"
	"strings"
	"sync"
)

const (
	economicReadConcurrency = 8
	maxNativeOutputs        = 256
	outputPageSize          = 32
	// Explicit-burn coverage is separate from gross coinbase payout. Do not
	// let unusually busy blocks hold up all chain history: leave explicit burn
	// unknown unless every output in a safely bounded traversal was verified.
	maxBurnTransactions = 16
	maxBurnOutputs      = 512
)

// All values are exact decimal integers; nil means not known, not zero.
// Price-work/reward intentionally exclude genesis together.
type economicFact struct {
	work, difficultyMicros, payout, explicitBurn *string
	bits                                         *int64
}

func decimal(n *big.Int) *string { s := n.String(); return &s }

func compactTarget(bits uint32) (*big.Int, error) {
	exponent := int(bits >> 24)
	mantissa := bits & 0x7fffff
	if mantissa == 0 || bits&0x800000 != 0 {
		return nil, errors.New("invalid native compact target")
	}
	target := new(big.Int).SetUint64(uint64(mantissa))
	if exponent <= 3 {
		target.Rsh(target, uint(8*(3-exponent)))
	} else {
		target.Lsh(target, uint(8*(exponent-3)))
	}
	if target.Sign() <= 0 || target.BitLen() > 256 {
		return nil, errors.New("invalid native compact target")
	}
	// Require canonical compact representation, as native target decoding does.
	length := (target.BitLen() + 7) / 8
	encoded := new(big.Int).Set(target)
	if length <= 3 {
		encoded.Lsh(encoded, uint(8*(3-length)))
	} else {
		encoded.Rsh(encoded, uint(8*(length-3)))
	}
	word := uint32(encoded.Uint64())
	if word&0x00800000 != 0 {
		word >>= 8
		length++
	}
	if word|uint32(length)<<24 != bits {
		return nil, errors.New("noncanonical native compact target")
	}
	return target, nil
}

func targetFacts(bits uint32) (*big.Int, *big.Int, error) {
	target, err := compactTarget(bits)
	if err != nil {
		return nil, nil, err
	}
	diffOne, _ := compactTarget(0x1d00ffff)
	work := new(big.Int).Quo(new(big.Int).Lsh(big.NewInt(1), 256), new(big.Int).Add(target, big.NewInt(1)))
	difficulty := new(big.Int).Quo(new(big.Int).Mul(diffOne, big.NewInt(1_000_000)), target)
	return work, difficulty, nil
}

type economicEnvelope struct {
	Version  string          `json:"api_version"`
	Token    string          `json:"snapshot_token"`
	Snapshot snapshot        `json:"snapshot"`
	Coverage coverage        `json:"coverage"`
	Data     json.RawMessage `json:"data"`
}

func (s source) pinned(ctx context.Context, obs observation, route string, query url.Values, out any) error {
	if query == nil {
		query = make(url.Values)
	}
	query.Set("snapshot_token", obs.token)
	var envelope economicEnvelope
	if err := s.get(ctx, route, query, &envelope); err != nil {
		return err
	}
	if envelope.Snapshot.binding != s.id.Binding {
		return errIdentity
	}
	if envelope.Token != obs.token || envelope.Snapshot != obs.snapshot {
		return errStalePin
	}
	if envelope.Version != "1" || !envelope.Coverage.covers(obs.snapshot.Height) || len(envelope.Data) == 0 || json.Unmarshal(envelope.Data, out) != nil {
		return errors.New("invalid pinned economic data")
	}
	return nil
}

type nativeHeader struct {
	Prev      string `json:"prev_id"`
	Bits      string `json:"bits"`
	Time      string `json:"time"`
	Nonce     string `json:"nonce"`
	Version   string `json:"version"`
	Size      string `json:"size"`
	Height    string `json:"height"`
	TxRoot    string `json:"tx_root"`
	StateRoot string `json:"state_root"`
}

type nativeBlockDetail struct {
	Hash          string       `json:"block_id"`
	Parent        string       `json:"prev_id"`
	Height        string       `json:"height"`
	Time          string       `json:"time"`
	Size          string       `json:"size"`
	Txs           string       `json:"tx_count"`
	Status        string       `json:"status"`
	Confirmations string       `json:"confirmations"`
	Body          string       `json:"body_availability"`
	Header        nativeHeader `json:"header"`
	Wire          string       `json:"header_wire"`
}

func readNativeHeader(b block, obs observation, d nativeBlockDetail) (uint32, error) {
	h := d.Header
	wire, err := hex.DecodeString(d.Wire)
	bits, ok := unsigned(h.Bits, math.MaxUint32)
	size, sizeOK := strconv.ParseUint(h.Size, 10, 64)
	if err != nil || len(wire) != 134 || hex.EncodeToString(wire) != d.Wire || !ok || sizeOK != nil || !digits.MatchString(h.Size) || size < 134 ||
		d.Hash != b.hash || d.Parent != b.parent || d.Height != strconv.FormatInt(b.height, 10) || d.Time != strconv.FormatInt(b.timestamp, 10) ||
		d.Txs != strconv.FormatInt(b.txs, 10) || d.Status != "confirmed" || d.Confirmations != strconv.FormatInt(obs.height-b.height+1, 10) ||
		d.Body != "complete" || d.Size != h.Size || h.Prev != b.parent || h.Height != d.Height || h.Time != d.Time ||
		h.Version != "2" || hex.EncodeToString(wire[:32]) != h.Prev || binary.LittleEndian.Uint32(wire[32:36]) != uint32(bits) ||
		int64(binary.LittleEndian.Uint64(append(append([]byte(nil), wire[36:42]...), 0, 0))) != b.timestamp ||
		h.Nonce != strconv.FormatUint(binary.LittleEndian.Uint64(wire[42:50]), 10) || binary.LittleEndian.Uint32(wire[50:54]) != 2 ||
		binary.LittleEndian.Uint64(wire[54:62]) != size || binary.LittleEndian.Uint64(wire[62:70]) != uint64(b.height) ||
		h.TxRoot != hex.EncodeToString(wire[70:102]) || h.StateRoot != hex.EncodeToString(wire[102:134]) {
		return 0, errors.New("native economic block header disagrees with canonical facts or wire bytes")
	}
	return uint32(bits), nil
}

type nativePage[T any] struct {
	Items     []T             `json:"items"`
	Next      json.RawMessage `json:"next_cursor"`
	Exhausted *bool           `json:"exhausted"`
}

func exactNativePage[T any](page nativePage[T], count int, terminal bool) (string, error) {
	if len(page.Items) != count || page.Exhausted == nil || *page.Exhausted != terminal {
		return "", errors.New("incomplete native economic page")
	}
	if terminal {
		if string(page.Next) != "null" {
			return "", errors.New("native terminal page has cursor")
		}
		return "", nil
	}
	var next string
	if json.Unmarshal(page.Next, &next) != nil || strings.TrimSpace(next) == "" || len(next) > 2048 {
		return "", errors.New("invalid native economic cursor")
	}
	return next, nil
}

type nativeTx struct {
	ID            string `json:"txid"`
	Hash          string `json:"txhash"`
	Status        string `json:"status"`
	Confirmations string `json:"confirmations"`
	Inputs        string `json:"input_count"`
	Outputs       string `json:"output_count"`
	Location      struct {
		Block  string `json:"block_id"`
		Height string `json:"height"`
		Index  string `json:"tx_index"`
	} `json:"location"`
}

func validateTx(b block, obs observation, tx nativeTx, index int) (int, error) {
	outputs, ok := unsigned(tx.Outputs, math.MaxUint32)
	_, inputsOK := unsigned(tx.Inputs, math.MaxUint32)
	if !ok || !inputsOK || !hashPattern.MatchString(tx.ID) || tx.ID == zeroHash || !hashPattern.MatchString(tx.Hash) || tx.Hash == zeroHash ||
		tx.Status != "confirmed" || tx.Confirmations != strconv.FormatInt(obs.height-b.height+1, 10) || tx.Location.Block != b.hash ||
		tx.Location.Height != strconv.FormatInt(b.height, 10) || tx.Location.Index != strconv.Itoa(index) ||
		(index == 0 && (tx.Inputs != "1" || outputs == 0)) {
		return 0, errors.New("invalid pinned native transaction identity")
	}
	return int(outputs), nil
}

type nativeInput struct {
	Index     string          `json:"input_index"`
	Flags     string          `json:"flags"`
	Kind      string          `json:"kind"`
	Prev      string          `json:"prev_txid"`
	PrevIndex string          `json:"prev_index"`
	Sequence  string          `json:"sequence"`
	Path      json.RawMessage `json:"path_index"`
	Witnesses string          `json:"witness_count"`
	Resolved  struct {
		Availability string `json:"availability"`
	} `json:"resolved_coin"`
}

func validCoinbaseInput(b block, i nativeInput) bool {
	prevIndex, ok := unsigned(i.PrevIndex, math.MaxUint32)
	sentinel := i.Prev == zeroHash && i.PrevIndex == "4294967295"
	contextual := i.Prev == b.parent && ok && prevIndex == b.height
	return i.Index == "0" && i.Flags == "2" && i.Kind == "coinbase" && (sentinel || contextual) && i.Sequence == "4294967295" && string(i.Path) == "null" && i.Witnesses == "0" && i.Resolved.Availability == "not_applicable"
}

type nativeOutput struct {
	ID        string     `json:"txid"`
	Index     string     `json:"out_idx"`
	Value     string     `json:"value"`
	Flags     string     `json:"flags"`
	HasToken  *bool      `json:"has_token"`
	IsBurn    *bool      `json:"is_burn"`
	HasState  *bool      `json:"has_state"`
	TokenID   string     `json:"token_id"`
	StateRoot string     `json:"state_root"`
	Branches  []string   `json:"branches"`
	Paths     [][]string `json:"paths"`
	Creation  struct {
		ID     string `json:"txid"`
		Hash   string `json:"txhash"`
		Block  string `json:"block_id"`
		Height string `json:"height"`
		Index  string `json:"tx_index"`
	} `json:"creation"`
}

func readNativeOutput(b block, tx nativeTx, index int, o nativeOutput) (int64, int64, error) {
	flags, flagsOK := unsigned(o.Flags, 5)
	amount, amountOK := unsigned(o.Value, 1<<62)
	if !flagsOK || !amountOK || o.ID != tx.ID || o.Index != strconv.Itoa(index) || o.Creation.ID != tx.ID || o.Creation.Hash != tx.Hash ||
		o.Creation.Block != b.hash || o.Creation.Height != strconv.FormatInt(b.height, 10) || o.Creation.Index != tx.Location.Index ||
		o.HasToken == nil || o.HasState == nil || o.IsBurn == nil || *o.HasToken != (flags&1 != 0) || *o.IsBurn != (flags&2 != 0) || *o.HasState != (flags&4 != 0) ||
		!hashPattern.MatchString(o.TokenID) || (o.TokenID != zeroHash) != *o.HasToken || !hashPattern.MatchString(o.StateRoot) || (o.StateRoot != zeroHash) != *o.HasState ||
		len(o.Branches) < 1 || len(o.Branches) > 16 || o.Paths == nil || len(o.Paths) > 16 || (len(o.Paths) == 0) != *o.IsBurn {
		return 0, 0, errors.New("invalid pinned native output")
	}
	for _, branch := range o.Branches {
		if !hashPattern.MatchString(branch) {
			return 0, 0, errors.New("invalid native output branch")
		}
	}
	for _, path := range o.Paths {
		if len(path) < 1 || len(path) > 16 {
			return 0, 0, errors.New("invalid native output path")
		}
		previous := int64(-1)
		for _, entry := range path {
			pos, ok := unsigned(entry, uint64(len(o.Branches)-1))
			if !ok || pos <= previous {
				return 0, 0, errors.New("invalid native output path order")
			}
			previous = pos
		}
	}
	return flags, amount, nil
}

// All output pages are pinned to one observation; a partially read transaction
// never contributes a burn or payout value. Burns here are explicit native
// IS_BURN outputs only (flags=2); token units, fees and expiry are distinct.
func (s source) readTxOutputs(ctx context.Context, obs observation, b block, tx nativeTx, count int) (payout, burn *big.Int, plain bool, err error) {
	payout, burn, plain = new(big.Int), new(big.Int), true
	seen := make(map[string]bool)
	cursor := ""
	for offset := 0; offset < count; {
		query := url.Values{"page_size": {strconv.Itoa(min(outputPageSize, count))}}
		if cursor != "" {
			query.Set("cursor", cursor)
		}
		var page nativePage[nativeOutput]
		if err = s.pinned(ctx, obs, "transactions/by-id/"+tx.ID+"/outputs", query, &page); err != nil {
			return
		}
		n := min(outputPageSize, count-offset)
		cursor, err = exactNativePage(page, n, offset+n == count)
		if err != nil {
			return
		}
		if cursor != "" && seen[cursor] {
			err = errors.New("native output cursor repeated")
			return
		}
		seen[cursor] = true
		for _, o := range page.Items {
			var flags, amount int64
			flags, amount, err = readNativeOutput(b, tx, offset, o)
			if err != nil {
				return
			}
			offset++
			if flags == 0 {
				payout.Add(payout, big.NewInt(amount))
			} else {
				plain = false
			}
			if flags == 2 {
				burn.Add(burn, big.NewInt(amount))
			}
		}
	}
	return
}

func (s source) blockEconomic(ctx context.Context, obs observation, b block) (economicFact, error) {
	var fact economicFact
	var detail nativeBlockDetail
	if err := s.pinned(ctx, obs, "blocks/"+b.hash, nil, &detail); err != nil {
		return fact, err
	}
	bits, err := readNativeHeader(b, obs, detail)
	if err != nil {
		return fact, err
	}
	work, difficulty, err := targetFacts(bits)
	if err != nil {
		return fact, err
	}
	bitsInt := int64(bits)
	fact.bits = &bitsInt
	fact.difficultyMicros = decimal(difficulty)
	if b.height > 0 {
		fact.work = decimal(work)
	}
	// Fetch all transaction summaries only when their number fits the explicit
	// burn budget. Coinbase still gets independently qualified on large blocks.
	count := 1
	if b.txs <= maxBurnTransactions {
		count = int(b.txs)
	}
	var txs nativePage[nativeTx]
	if err := s.pinned(ctx, obs, "blocks/"+b.hash+"/transactions", url.Values{"page_size": {strconv.Itoa(count)}}, &txs); err != nil {
		return fact, err
	}
	if _, err := exactNativePage(txs, count, int64(count) == b.txs); err != nil {
		return fact, err
	}
	outputCounts := make([]int, count)
	seenTxs := make(map[string]bool, count)
	totalOutputs := 0
	for index, tx := range txs.Items {
		n, err := validateTx(b, obs, tx, index)
		if err != nil {
			return fact, err
		}
		if seenTxs[tx.ID] {
			return fact, errors.New("duplicate native transaction")
		}
		seenTxs[tx.ID] = true
		outputCounts[index] = n
		totalOutputs += n
	}
	coinbase := txs.Items[0]
	var inputs nativePage[nativeInput]
	if err := s.pinned(ctx, obs, "transactions/by-id/"+coinbase.ID+"/inputs", url.Values{"page_size": {"1"}}, &inputs); err != nil {
		return fact, err
	}
	if _, err := exactNativePage(inputs, 1, true); err != nil {
		return fact, err
	}
	if !validCoinbaseInput(b, inputs.Items[0]) {
		return fact, errors.New("invalid pinned native coinbase")
	}
	if outputCounts[0] > maxNativeOutputs {
		return fact, nil
	}
	payout, burn, plain, err := s.readTxOutputs(ctx, obs, b, coinbase, outputCounts[0])
	if err != nil {
		return fact, err
	}
	if payout.BitLen() > 63 {
		return fact, errors.New("native gross payout overflow")
	}
	if b.height > 0 && plain {
		fact.payout = decimal(payout)
	}
	if int64(count) != b.txs || totalOutputs > maxBurnOutputs {
		return fact, nil
	}
	for i := 1; i < count; i++ {
		if outputCounts[i] > maxNativeOutputs {
			return fact, nil
		}
		_, txBurn, _, err := s.readTxOutputs(ctx, obs, b, txs.Items[i], outputCounts[i])
		if err != nil {
			return fact, err
		}
		burn.Add(burn, txBurn)
	}
	fact.explicitBurn = decimal(burn)
	return fact, nil
}

func (s source) collectEconomic(ctx context.Context, obs observation, suffix []block) (map[int64]economicFact, error) {
	results := make(map[int64]economicFact, len(suffix))
	if len(suffix) == 0 {
		return results, nil
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var mutex sync.Mutex
	var once sync.Once
	var firstErr error
	var workers sync.WaitGroup
	jobs := make(chan block, len(suffix))
	for _, b := range suffix {
		jobs <- b
	}
	close(jobs)
	for i := 0; i < min(economicReadConcurrency, len(suffix)); i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for b := range jobs {
				if ctx.Err() != nil {
					return
				}
				fact, err := s.blockEconomic(ctx, obs, b)
				if err != nil {
					once.Do(func() { firstErr = fmt.Errorf("economic facts at height %d: %w", b.height, err); cancel() })
					return
				}
				mutex.Lock()
				results[b.height] = fact
				mutex.Unlock()
			}
		}()
	}
	workers.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	if len(results) != len(suffix) {
		return nil, ctx.Err()
	}
	return results, nil
}
