package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/big"
	"net/url"
	"strconv"
	"strings"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
)

const (
	difficultyScale  int64 = 1_000_000_000_000_000_000
	maxNativeOutputs       = 256
	// The node's output bounds (C09); a path holds at most maxOutputBranches indices.
	maxOutputBranches = 4
	maxOutputPaths    = 6
	outputPageSize    = 32
	// MAX_MONEY applies to each native output and their sum in one transaction.
	maxCoinbasePayoutAtoms = 1 << 62
	// Explicit-burn coverage is separate from gross coinbase payout. Do not
	// let unusually busy blocks hold up all chain history: leave explicit burn
	// unknown unless every output in a safely bounded traversal was verified.
	maxBurnTransactions = 16
	maxBurnOutputs      = 512
	// Consensus script size limit; a longer legacy script is not a valid record.
	maxLegacyScript = 10000
)

// All values are exact decimal integers; nil means not known, not zero.
// Price-work/reward intentionally exclude genesis together.
type economicFact struct {
	work, difficultyScaled, payout, explicitBurn *string
	bits                                         *int64
}

func decimal(n *big.Int) *string { s := n.String(); return &s }

func compactTarget(bits uint32) (*big.Int, error) {
	target := new(big.Int)
	if err := setCompactTarget(target, new(big.Int), bits); err != nil {
		return nil, err
	}
	return target, nil
}

// setCompactTarget decodes bits into target. encoded is scratch space.
func setCompactTarget(target, encoded *big.Int, bits uint32) error {
	exponent := int(bits >> 24)
	mantissa := bits & 0x7fffff
	if mantissa == 0 || bits&0x800000 != 0 {
		return errors.New("invalid native compact target")
	}
	target.SetUint64(uint64(mantissa))
	if exponent <= 3 {
		target.Rsh(target, uint(8*(3-exponent)))
	} else {
		target.Lsh(target, uint(8*(exponent-3)))
	}
	if target.Sign() <= 0 || target.BitLen() > 256 {
		return errors.New("invalid native compact target")
	}
	// Require canonical compact representation, as native target decoding does.
	length := (target.BitLen() + 7) / 8
	encoded.Set(target)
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
		return errors.New("noncanonical native compact target")
	}
	return nil
}

func targetFacts(bits uint32) (*big.Int, *big.Int, error) {
	var m targetMath
	if err := m.set(bits); err != nil {
		return nil, nil, err
	}
	return &m.work, &m.difficulty, nil
}

var (
	twoTo256            = new(big.Int).Lsh(big.NewInt(1), 256)
	difficultyNumerator = func() *big.Int {
		one, _ := compactTarget(0x1d00ffff)
		return one.Mul(one, big.NewInt(difficultyScale))
	}()
	bigOne = big.NewInt(1)
)

// targetMath works out a target's expected work and scaled difficulty. Reusing
// one for many blocks allocates nothing.
type targetMath struct {
	work, difficulty   big.Int
	target, a, scratch big.Int
}

// set leaves both at zero for an invalid target.
func (m *targetMath) set(bits uint32) error {
	if err := setCompactTarget(&m.target, &m.scratch, bits); err != nil {
		m.work.SetInt64(0)
		m.difficulty.SetInt64(0)
		return err
	}
	m.work.QuoRem(twoTo256, m.a.Add(&m.target, bigOne), &m.scratch)
	m.difficulty.QuoRem(difficultyNumerator, &m.target, &m.scratch)
	return nil
}

func (s source) checkPinnedEnvelope(obs observation, token string, pbSnap *chronikpb.LotusSnapshot, pbCov *chronikpb.LotusCoverage) error {
	snap, snapOK := pbSnapshot(pbSnap)
	if !snapOK || snap.binding != s.id.Binding {
		return errIdentity
	}
	if token != obs.token || snap != obs.snapshot {
		return errStalePin
	}
	cov, covOK := pbCoverage(pbCov)
	if !covOK || !cov.covers(obs.snapshot.Height) {
		return errors.New("invalid pinned economic data")
	}
	return nil
}

func readNativeHeader(b block, obs observation, d *chronikpb.LotusBlockDetail) (uint32, error) {
	if d == nil || d.GetSummary() == nil || d.GetHeader() == nil {
		return 0, errors.New("missing native block detail")
	}
	sum := d.GetSummary()
	h := d.GetHeader()
	wire, err := decodeNativeBlockHeader(d.GetHeaderWire())
	if err != nil {
		return 0, err
	}
	sumHash, ok1 := pbHash(sum.GetBlockId())
	sumParent, ok2 := pbHash(sum.GetPrevId())
	hPrev, ok3 := pbHash(h.GetPrevId())
	hTxRoot, ok4 := pbHash(h.GetTxRoot())
	hStateRoot, ok5 := pbHash(h.GetStateRoot())
	bits := h.GetBits()
	size := h.GetSize()
	if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 || size < nativeBlockHeaderSize ||
		sumHash != b.hash || sumParent != b.parent || int64(sum.GetHeight()) != b.height || int64(sum.GetTime()) != b.timestamp ||
		int64(sum.GetTxCount()) != b.txs || sum.GetStatus() != "confirmed" || sum.GetConfirmations() != uint64(obs.height-b.height+1) ||
		d.GetBodyAvailability() != "complete" || sum.GetSize() != size || hPrev != b.parent || h.GetHeight() != uint64(b.height) || h.GetTime() != uint64(b.timestamp) ||
		h.GetVersion() != nativeBlockHeaderVersion || wire.version != nativeBlockHeaderVersion ||
		wire.prevID != hPrev || wire.bits != bits || wire.time != h.GetTime() || wire.nonce != h.GetNonce() ||
		wire.size != size || wire.height != h.GetHeight() || wire.txRoot != hTxRoot || wire.stateRoot != hStateRoot {
		return 0, errors.New("native economic block header disagrees with canonical facts or wire bytes")
	}
	return bits, nil
}

func exactNativePage(itemCount int, exhausted bool, nextCursor string, wantCount int, terminal bool) (string, error) {
	if itemCount != wantCount || exhausted != terminal {
		return "", errors.New("incomplete native economic page")
	}
	if terminal {
		if nextCursor != "" {
			return "", errors.New("native terminal page has cursor")
		}
		return "", nil
	}
	if strings.TrimSpace(nextCursor) == "" || len(nextCursor) > 2048 {
		return "", errors.New("invalid native economic cursor")
	}
	return nextCursor, nil
}

type validatedTx struct {
	id, hash string
	index    int
	outputs  int
}

func validateTx(b block, obs observation, tx *chronikpb.LotusTxSummary, index int) (validatedTx, error) {
	if tx == nil || tx.GetLocation() == nil {
		return validatedTx{}, errors.New("invalid pinned native transaction identity")
	}
	txid, ok1 := pbHash(tx.GetTxid())
	txhash, ok2 := pbHash(tx.GetTxhash())
	locBlock, ok3 := pbHash(tx.GetLocation().GetBlockId())
	outputs := tx.GetOutputCount()
	if !ok1 || !ok2 || !ok3 || txid == zeroHash || txhash == zeroHash ||
		tx.GetStatus() != "confirmed" || tx.GetConfirmations() != uint64(obs.height-b.height+1) ||
		locBlock != b.hash || int64(tx.GetLocation().GetHeight()) != b.height || int(tx.GetLocation().GetTxIndex()) != index ||
		(index == 0 && (tx.GetInputCount() != 1 || outputs == 0)) {
		return validatedTx{}, errors.New("invalid pinned native transaction identity")
	}
	return validatedTx{id: txid, hash: txhash, index: index, outputs: int(outputs)}, nil
}

func validCoinbaseInput(b block, i *chronikpb.LotusTxInputRecord) bool {
	if i == nil || i.GetResolvedCoin() == nil {
		return false
	}
	prev, ok := pbHash(i.GetPrevTxid())
	if !ok {
		return false
	}
	matchesBlock := prev == b.parent && int64(i.GetPrevIndex()) == b.height
	return i.GetInputIndex() == 0 && i.GetFlags() == 2 && i.GetKind() == "coinbase" &&
		matchesBlock && i.GetSequence() == math.MaxUint32 && i.PathIndex == nil &&
		i.GetWitnessCount() == 0 && i.GetResolvedCoin().GetAvailability() == "not_applicable"
}

// readNativeOutput qualifies one indexed output and returns its native flags and
// amount. A legacy output is not a native coin: it has a script instead of
// branches and paths and can carry no token, state or burn flag. It is
// reported with legacy=true so that its value is never counted as a native
// payout or as an explicit native burn.
func readNativeOutput(b block, tx validatedTx, index int, o *chronikpb.LotusOutputRecord) (flags, amount int64, legacy bool, err error) {
	invalid := errors.New("invalid pinned native output")
	if o == nil || o.GetCreation() == nil {
		return 0, 0, false, invalid
	}
	outTxID, ok1 := pbHash(o.GetTxid())
	creTxID, ok2 := pbHash(o.GetCreation().GetTxid())
	creTxHash, ok3 := pbHash(o.GetCreation().GetTxhash())
	creBlock, ok4 := pbHash(o.GetCreation().GetBlockId())
	tokenID, ok5 := pbHash(o.GetTokenId())
	stateRoot, ok6 := pbHash(o.GetStateRoot())
	if o.GetIsLegacy() {
		// The index sends no token ID or state root with a legacy output.
		if len(o.GetTokenId()) == 0 {
			tokenID, ok5 = zeroHash, true
		}
		if len(o.GetStateRoot()) == 0 {
			stateRoot, ok6 = zeroHash, true
		}
	}
	rawFlags := o.GetFlags()
	rawAmount := o.GetValue()
	if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 || !ok6 || rawFlags > 5 || rawAmount > 1<<62 ||
		outTxID != tx.id || int(o.GetOutIdx()) != index || creTxID != tx.id || creTxHash != tx.hash ||
		creBlock != b.hash || int64(o.GetCreation().GetHeight()) != b.height || int(o.GetCreation().GetTxIndex()) != tx.index ||
		o.GetHasToken() != (rawFlags&1 != 0) || o.GetIsBurn() != (rawFlags&2 != 0) || o.GetHasState() != (rawFlags&4 != 0) ||
		(tokenID != zeroHash) != o.GetHasToken() || (stateRoot != zeroHash) != o.GetHasState() {
		return 0, 0, false, invalid
	}
	if o.GetIsLegacy() {
		if rawFlags != 0 || len(o.GetBranches()) != 0 || len(o.GetPaths()) != 0 ||
			len(o.GetLegacyScript()) == 0 || len(o.GetLegacyScript()) > maxLegacyScript {
			return 0, 0, false, invalid
		}
		return 0, int64(rawAmount), true, nil
	}
	if len(o.GetLegacyScript()) != 0 ||
		len(o.GetBranches()) < 1 || len(o.GetBranches()) > maxOutputBranches || len(o.GetPaths()) > maxOutputPaths || (len(o.GetPaths()) == 0) != o.GetIsBurn() {
		return 0, 0, false, invalid
	}
	for _, branch := range o.GetBranches() {
		if _, ok := pbHash(branch); !ok {
			return 0, 0, false, errors.New("invalid native output branch")
		}
	}
	for _, path := range o.GetPaths() {
		if path == nil || len(path.GetIndices()) < 1 || len(path.GetIndices()) > maxOutputBranches {
			return 0, 0, false, errors.New("invalid native output path")
		}
		previous := int64(-1)
		for _, entry := range path.GetIndices() {
			pos := int64(entry)
			if pos >= int64(len(o.GetBranches())) || pos <= previous {
				return 0, 0, false, errors.New("invalid native output path order")
			}
			previous = pos
		}
	}
	return int64(rawFlags), int64(rawAmount), false, nil
}

type txOutputs struct {
	payout, burn *big.Int
	plain        bool
	paid         []paidOutput
}

// paidOutput is one output in order. branch is set when it is a plain native
// output with a single script.
type paidOutput struct {
	amount int64
	branch string
}

// All output pages are pinned to one observation; a partially read transaction
// never contributes a burn or payout value. Burns here are explicit native
// IS_BURN outputs only (flags=2); token units, fees and expiry are distinct.
func (s source) readTxOutputs(ctx context.Context, obs observation, b block, tx validatedTx, count int) (out txOutputs, err error) {
	out = txOutputs{payout: new(big.Int), burn: new(big.Int), plain: true}
	seen := make(map[string]bool)
	cursor := ""
	for offset := 0; offset < count; {
		query := url.Values{
			"page_size":      {strconv.Itoa(min(outputPageSize, count))},
			"snapshot_token": {obs.token},
		}
		if cursor != "" {
			query.Set("cursor", cursor)
		}
		var page chronikpb.LotusTxOutputsResponse
		if err = s.get(ctx, "/explorer/transactions/by-id/"+s.urlHash(tx.id)+"/outputs", query, &page); err != nil {
			return
		}
		if err = s.checkPinnedEnvelope(obs, page.GetSnapshotToken(), page.GetSnapshot(), page.GetCoverage()); err != nil {
			return
		}
		n := min(outputPageSize, count-offset)
		cursor, err = exactNativePage(len(page.GetItems()), page.GetExhausted(), page.GetNextCursor(), n, offset+n == count)
		if err != nil {
			return
		}
		if cursor != "" && seen[cursor] {
			err = errors.New("native output cursor repeated")
			return
		}
		seen[cursor] = true
		for _, o := range page.GetItems() {
			var flags, amount int64
			var legacy bool
			flags, amount, legacy, err = readNativeOutput(b, tx, offset, o)
			if err != nil {
				return
			}
			offset++
			paid := paidOutput{amount: amount}
			if !legacy && flags == 0 && len(o.GetBranches()) == 1 {
				paid.branch, _ = pbHash(o.GetBranches()[0])
			}
			out.paid = append(out.paid, paid)
			if legacy {
				// Not a native coin: neither a plain native payout nor a native burn.
				out.plain = false
				continue
			}
			if flags == 0 {
				out.payout.Add(out.payout, big.NewInt(amount))
			} else {
				out.plain = false
			}
			if flags == 2 {
				out.burn.Add(out.burn, big.NewInt(amount))
			}
		}
	}
	return
}

func (s source) blockEconomic(ctx context.Context, obs observation, b block) (economicFact, error) {
	var fact economicFact
	var blockResp chronikpb.LotusBlockResponse
	if err := s.get(ctx, "/explorer/blocks/"+s.urlHash(b.hash), url.Values{"snapshot_token": {obs.token}}, &blockResp); err != nil {
		return fact, err
	}
	if err := s.checkPinnedEnvelope(obs, blockResp.GetSnapshotToken(), blockResp.GetSnapshot(), blockResp.GetCoverage()); err != nil {
		return fact, err
	}
	bits, err := readNativeHeader(b, obs, blockResp.GetBlock())
	if err != nil {
		return fact, err
	}
	work, difficulty, err := targetFacts(bits)
	if err != nil {
		return fact, err
	}
	bitsInt := int64(bits)
	fact.bits = &bitsInt
	fact.difficultyScaled = decimal(difficulty)
	if b.height > 0 {
		fact.work = decimal(work)
	}
	// Fetch all transaction summaries only when their number fits the explicit
	// burn budget. Coinbase still gets independently qualified on large blocks.
	count := 1
	if b.txs <= maxBurnTransactions {
		count = int(b.txs)
	}
	var txsResp chronikpb.LotusBlockTxsResponse
	if err := s.get(ctx, "/explorer/blocks/"+s.urlHash(b.hash)+"/transactions", url.Values{
		"page_size":      {strconv.Itoa(count)},
		"snapshot_token": {obs.token},
	}, &txsResp); err != nil {
		return fact, err
	}
	if err := s.checkPinnedEnvelope(obs, txsResp.GetSnapshotToken(), txsResp.GetSnapshot(), txsResp.GetCoverage()); err != nil {
		return fact, err
	}
	if _, err := exactNativePage(len(txsResp.GetItems()), txsResp.GetExhausted(), txsResp.GetNextCursor(), count, int64(count) == b.txs); err != nil {
		return fact, err
	}
	txs := make([]validatedTx, count)
	seenTxs := make(map[string]bool, count)
	totalOutputs := 0
	for index, tx := range txsResp.GetItems() {
		vtx, err := validateTx(b, obs, tx, index)
		if err != nil {
			return fact, err
		}
		if seenTxs[vtx.id] {
			return fact, errors.New("duplicate native transaction")
		}
		seenTxs[vtx.id] = true
		txs[index] = vtx
		totalOutputs += vtx.outputs
	}
	coinbase := txs[0]
	var inputsResp chronikpb.LotusTxInputsResponse
	if err := s.get(ctx, "/explorer/transactions/by-id/"+s.urlHash(coinbase.id)+"/inputs", url.Values{
		"page_size":      {"1"},
		"snapshot_token": {obs.token},
	}, &inputsResp); err != nil {
		return fact, err
	}
	if err := s.checkPinnedEnvelope(obs, inputsResp.GetSnapshotToken(), inputsResp.GetSnapshot(), inputsResp.GetCoverage()); err != nil {
		return fact, err
	}
	if _, err := exactNativePage(len(inputsResp.GetItems()), inputsResp.GetExhausted(), inputsResp.GetNextCursor(), 1, true); err != nil {
		return fact, err
	}
	if !validCoinbaseInput(b, inputsResp.GetItems()[0]) {
		return fact, errors.New("invalid pinned native coinbase")
	}
	if coinbase.outputs > maxNativeOutputs {
		return fact, nil
	}
	coinbaseOut, err := s.readTxOutputs(ctx, obs, b, coinbase, coinbase.outputs)
	if err != nil {
		return fact, err
	}
	burn := coinbaseOut.burn
	if coinbaseOut.payout.Cmp(big.NewInt(maxCoinbasePayoutAtoms)) > 0 {
		return fact, errors.New("native gross payout overflow")
	}
	if b.height > 0 && coinbaseOut.plain {
		fact.payout = decimal(coinbaseOut.payout)
	}
	if int64(count) != b.txs || totalOutputs > maxBurnOutputs {
		return fact, nil
	}
	for i := 1; i < count; i++ {
		if txs[i].outputs > maxNativeOutputs {
			return fact, nil
		}
		txOut, err := s.readTxOutputs(ctx, obs, b, txs[i], txs[i].outputs)
		if err != nil {
			return fact, err
		}
		burn.Add(burn, txOut.burn)
	}
	fact.explicitBurn = decimal(burn)
	return fact, nil
}

func (s source) collectEconomic(ctx context.Context, obs observation, suffix []block) (map[int64]economicFact, error) {
	results := make(map[int64]economicFact, len(suffix))
	// The native index admits a single detailed read at a time. Serializing
	// here prevents self-induced HTTP 503 and preserves the pinned source.
	for _, b := range suffix {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		fact, err := s.blockEconomic(ctx, obs, b)
		if err != nil {
			return nil, fmt.Errorf("economic facts at height %d: %w", b.height, err)
		}
		results[b.height] = fact
	}
	return results, nil
}
