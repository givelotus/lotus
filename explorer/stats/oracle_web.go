package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"math/big"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	oracleMethodologyVersion = "pow-avu-v2"
	oracleDefaultWindow      = 144
	oracleMaxWindow          = 720
	oracleMaxResponseBytes   = 262144
	oracleMaxCacheEntries    = 2048
	atomsPerXPI              = 1_000_000
	joulesPerKwhPerGiga      = 3_600_000_000_000_000
)

var (
	oracleRoutes = map[string]bool{
		"/stats":                     true,
		"/stats/history":             true,
		"/price":                     true,
		"/price/history":             true,
		"/electricity/history":       true,
		"/mining/efficiency/history": true,
		"/oracle/methodology":        true,
	}
	nativeHistoryRoutes = map[string]bool{
		"/stats/history": true,
		"/price/history": true,
	}
	sourceHistoryRoutes = map[string]bool{
		"/electricity/history":       true,
		"/mining/efficiency/history": true,
	}
)

func isOracleRoute(route string) bool {
	return oracleRoutes[route]
}

type nativeReadFunc func(ctx context.Context, route string) ([]byte, error)
type statsReadFunc func(ctx context.Context, pathAndQuery string) ([]byte, error)
type recheckFunc func(ctx context.Context, snap snapshot) bool

type economicEnvelope struct {
	Version  string          `json:"api_version"`
	Token    string          `json:"snapshot_token"`
	Snapshot snapshot        `json:"snapshot"`
	Coverage coverage        `json:"coverage"`
	Data     json.RawMessage `json:"data"`
}

type oracleResponse struct {
	status int
	bytes  []byte
}

func oracleEnvelopeOK(obs oracleObservation, data any) oracleResponse {
	b, _ := json.Marshal(map[string]any{
		"api_version":    "1",
		"snapshot_token": obs.token,
		"snapshot":       obs.snapshot,
		"coverage":       obs.coverage,
		"data":           data,
	})
	return oracleResponse{status: http.StatusOK, bytes: b}
}

func oracleEnvelopeErr(status int, code, meaning string, obs *oracleObservation) oracleResponse {
	var snap any
	var cov any
	if obs != nil {
		snap = obs.snapshot
		cov = obs.coverage
	}
	b, _ := json.Marshal(map[string]any{
		"api_version": "1",
		"error": map[string]string{
			"code":    code,
			"meaning": meaning,
		},
		"snapshot": snap,
		"coverage": cov,
	})
	return oracleResponse{status: status, bytes: b}
}

// decimalTextRat formats a non-negative rational rounded once (half-up) to
// significant decimal digits without exponent notation, matching exact-decimal.ts.
func decimalTextRat(r *big.Rat, significant int) string {
	if r == nil || r.Sign() <= 0 {
		return "0"
	}
	if significant <= 0 {
		significant = 24
	}
	n := new(big.Int).Set(r.Num())
	d := new(big.Int).Set(r.Denom())
	ten := big.NewInt(10)
	two := big.NewInt(2)

	exp := len(n.String()) - len(d.String())
	if exp >= 0 {
		rhs := new(big.Int).Mul(d, new(big.Int).Exp(ten, big.NewInt(int64(exp)), nil))
		if n.Cmp(rhs) < 0 {
			exp--
		}
	} else {
		lhs := new(big.Int).Mul(n, new(big.Int).Exp(ten, big.NewInt(int64(-exp)), nil))
		if lhs.Cmp(d) < 0 {
			exp--
		}
	}
	places := significant - 1 - exp
	if places < 0 {
		scale := new(big.Int).Exp(ten, big.NewInt(int64(-places)), nil)
		unit := new(big.Int).Mul(d, scale)
		num := new(big.Int).Add(new(big.Int).Mul(two, n), unit)
		den := new(big.Int).Mul(two, unit)
		rounded := new(big.Int).Quo(num, den)
		return new(big.Int).Mul(rounded, scale).String()
	}
	scale := new(big.Int).Exp(ten, big.NewInt(int64(places)), nil)
	num := new(big.Int).Add(new(big.Int).Mul(new(big.Int).Mul(two, n), scale), d)
	den := new(big.Int).Mul(two, d)
	rounded := new(big.Int).Quo(num, den)
	if places == 0 {
		return rounded.String()
	}
	s := rounded.String()
	if len(s) < places+1 {
		s = strings.Repeat("0", places+1-len(s)) + s
	}
	intPart := s[:len(s)-places]
	fracPart := strings.TrimRight(s[len(s)-places:], "0")
	if fracPart == "" {
		return intPart
	}
	return intPart + "." + fracPart
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

type oracleBlockMetric struct {
	blockID                    string
	prevID                     string
	height                     uint64
	time                       int64
	bits                       uint32
	nonCoinbaseTxCount         uint64
	grossNativeCoinbasePayout  *big.Int // nil if unknown/unqualified
	singleNativeCoinbasePayout bool
}

type oracleObservation struct {
	snapshot  snapshot
	token     string
	coverage  coverage
	blocksAsc []oracleBlockMetric
}

type oracleCacheEntry struct {
	blockID string
	metric  oracleBlockMetric
}

type oracleService struct {
	id               identity
	hashOrder        string
	testnetReference bool
	basis            rewardBasis
	readNative       nativeReadFunc
	readStats        statsReadFunc
	recheck          recheckFunc
	mempool          *mempoolReader // nil: the stats mempool figure is null
	now              func() time.Time

	cacheMu    sync.Mutex
	cache      map[string]oracleBlockMetric
	cacheOrder []string
}

func newOracleService(id identity, hashOrder string, testnetReference bool, basis rewardBasis, readNative nativeReadFunc, readStats statsReadFunc, recheck recheckFunc) *oracleService {
	if hashOrder == "" {
		hashOrder = defaultNodeHashOrder
	}
	return &oracleService{
		id:               id,
		hashOrder:        hashOrder,
		testnetReference: testnetReference,
		basis:            basis,
		readNative:       readNative,
		readStats:        readStats,
		recheck:          recheck,
		now:              func() time.Time { return time.Now().UTC() },
		cache:            make(map[string]oracleBlockMetric),
	}
}

func (o *oracleService) cacheGet(blockID string) (oracleBlockMetric, bool) {
	o.cacheMu.Lock()
	defer o.cacheMu.Unlock()
	m, ok := o.cache[blockID]
	return m, ok
}

func (o *oracleService) cachePut(m oracleBlockMetric) {
	o.cacheMu.Lock()
	defer o.cacheMu.Unlock()
	if _, exists := o.cache[m.blockID]; !exists {
		o.cacheOrder = append(o.cacheOrder, m.blockID)
	}
	o.cache[m.blockID] = m
	for len(o.cacheOrder) > oracleMaxCacheEntries {
		evict := o.cacheOrder[0]
		o.cacheOrder = o.cacheOrder[1:]
		delete(o.cache, evict)
	}
}

func (o *oracleService) collect(ctx context.Context, windowBlocks int) (oracleObservation, error) {
	if windowBlocks < 1 || windowBlocks > oracleMaxWindow {
		return oracleObservation{}, errors.New("windowBlocks must be in 1..720")
	}
	statusRaw, err := o.readNative(ctx, "/status")
	if err != nil {
		return oracleObservation{}, err
	}
	var st sourceStatus
	if json.Unmarshal(statusRaw, &st) != nil {
		return oracleObservation{}, errors.New("invalid native status")
	}
	if st.Version != "1" || !st.Ready || st.Reason != "ready" ||
		st.Binding != o.id.Binding ||
		!st.Caps.Blocks || !st.Caps.Transactions || !st.Caps.Outputs ||
		st.Indexed != st.Authority || !st.Coverage.covers(st.Indexed.Height) {
		return oracleObservation{}, errors.New("native status unqualified")
	}
	tipHeight, err := strconv.ParseUint(st.Indexed.Height, 10, 64)
	pinHeight := uint64(o.id.checkpointHeight())
	pinParent := zeroHash
	if pinHeight == 1 {
		pinParent = o.id.Binding.Genesis
	}
	if err != nil || tipHeight < pinHeight || !hashPattern.MatchString(st.Indexed.Hash) || st.Indexed.Hash == zeroHash {
		return oracleObservation{}, errors.New("invalid native tip")
	}
	snap := snapshot{
		binding:    st.Binding,
		Tip:        st.Indexed.Hash,
		Height:     st.Indexed.Height,
		Epoch:      st.Epoch,
		Generation: st.Generation,
	}

	b1Raw, err := o.readNative(ctx, "/blocks/by-height/"+strconv.FormatUint(pinHeight, 10))
	if err != nil {
		return oracleObservation{}, err
	}
	var b1Env economicEnvelope
	if json.Unmarshal(b1Raw, &b1Env) != nil || b1Env.Version != "1" || b1Env.Snapshot != snap || b1Env.Token == "" || !b1Env.Coverage.covers(snap.Height) {
		return oracleObservation{}, errors.New("invalid checkpoint envelope")
	}
	var b1Data struct {
		BlockID string `json:"block_id"`
		PrevID  string `json:"prev_id"`
		Height  string `json:"height"`
	}
	if json.Unmarshal(b1Env.Data, &b1Data) != nil || b1Data.Height != strconv.FormatUint(pinHeight, 10) ||
		b1Data.BlockID != o.id.BlockOne || b1Data.PrevID != pinParent {
		return oracleObservation{}, errors.New("checkpoint mismatch")
	}

	token := b1Env.Token
	pinnedGet := func(path string, q url.Values) (json.RawMessage, error) {
		if q == nil {
			q = make(url.Values)
		}
		q.Set("snapshot_token", token)
		raw, err := o.readNative(ctx, path+"?"+q.Encode())
		if err != nil {
			return nil, err
		}
		var env economicEnvelope
		if json.Unmarshal(raw, &env) != nil || env.Version != "1" || env.Snapshot != snap || env.Token != token || !env.Coverage.covers(snap.Height) {
			return nil, errors.New("native snapshot changed")
		}
		return env.Data, nil
	}

	count := uint64(windowBlocks)
	if tipHeight+1 < count {
		count = tipHeight + 1
	}

	type summary struct {
		blockID string
		prevID  string
		height  uint64
		time    int64
		size    uint64
		txCount uint64
	}
	summaries := make([]summary, 0, count)
	top := tipHeight
	expectedHash := snap.Tip
	for uint64(len(summaries)) < count {
		ps := uint64(pageSize)
		if rem := count - uint64(len(summaries)); rem < ps {
			ps = rem
		}
		q := url.Values{
			"before_height": {strconv.FormatUint(top+1, 10)},
			"page_size":     {strconv.FormatUint(ps, 10)},
		}
		rawPage, err := pinnedGet("/blocks", q)
		if err != nil {
			return oracleObservation{}, err
		}
		var page struct {
			Items []struct {
				BlockID string `json:"block_id"`
				PrevID  string `json:"prev_id"`
				Height  string `json:"height"`
				Time    string `json:"time"`
				Size    string `json:"size"`
				TxCount string `json:"tx_count"`
				Status  string `json:"status"`
			} `json:"items"`
			Exhausted *bool `json:"exhausted"`
		}
		if json.Unmarshal(rawPage, &page) != nil || uint64(len(page.Items)) != ps || page.Exhausted == nil {
			return oracleObservation{}, errors.New("invalid native block page")
		}
		for _, item := range page.Items {
			h, err1 := strconv.ParseUint(item.Height, 10, 64)
			tm, err2 := strconv.ParseInt(item.Time, 10, 64)
			sz, err3 := strconv.ParseUint(item.Size, 10, 64)
			txc, err4 := strconv.ParseUint(item.TxCount, 10, 64)
			if err1 != nil || err2 != nil || err3 != nil || err4 != nil ||
				h != top || item.Status != "confirmed" || item.BlockID != expectedHash ||
				txc < 1 || sz < nativeBlockHeaderSize || !hashPattern.MatchString(item.PrevID) {
				return oracleObservation{}, errors.New("native block window ancestry breaks")
			}
			if top == 0 && (item.BlockID != o.id.Binding.Genesis || item.PrevID != zeroHash) {
				return oracleObservation{}, errors.New("native genesis mismatch")
			}
			if top == pinHeight && (item.BlockID != o.id.BlockOne || item.PrevID != pinParent) {
				return oracleObservation{}, errors.New("native checkpoint mismatch")
			}
			summaries = append(summaries, summary{
				blockID: item.BlockID,
				prevID:  item.PrevID,
				height:  h,
				time:    tm,
				size:    sz,
				txCount: txc,
			})
			expectedHash = item.PrevID
			if top > 0 {
				top--
			}
		}
	}

	metricsDesc := make([]oracleBlockMetric, len(summaries))
	for i, s := range summaries {
		if cached, ok := o.cacheGet(s.blockID); ok && cached.height == s.height && cached.prevID == s.prevID && cached.time == s.time {
			metricsDesc[i] = cached
			continue
		}
		rawDetail, err := pinnedGet("/blocks/"+s.blockID, nil)
		if err != nil {
			return oracleObservation{}, err
		}
		bits, err := verifyOracleBlockHeader(rawDetail, s.prevID, s.height, s.time, s.size, o.hashOrder)
		if err != nil {
			return oracleObservation{}, err
		}
		payout, single, err := collectOracleCoinbase(pinnedGet, s.blockID, s.prevID, s.height)
		if err != nil {
			return oracleObservation{}, err
		}
		m := oracleBlockMetric{
			blockID:                    s.blockID,
			prevID:                     s.prevID,
			height:                     s.height,
			time:                       s.time,
			bits:                       bits,
			nonCoinbaseTxCount:         s.txCount - 1,
			grossNativeCoinbasePayout:  payout,
			singleNativeCoinbasePayout: single,
		}
		o.cachePut(m)
		metricsDesc[i] = m
	}

	// Reverse to ascending order.
	blocksAsc := make([]oracleBlockMetric, len(metricsDesc))
	for i := range metricsDesc {
		blocksAsc[i] = metricsDesc[len(metricsDesc)-1-i]
	}

	return oracleObservation{
		snapshot:  snap,
		token:     token,
		coverage:  b1Env.Coverage,
		blocksAsc: blocksAsc,
	}, nil
}

func verifyOracleBlockHeader(raw json.RawMessage, prevID string, height uint64, blockTime int64, size uint64, order string) (uint32, error) {
	if order == "" {
		order = defaultNodeHashOrder
	}
	var detail struct {
		BodyAvailability string `json:"body_availability"`
		HeaderWire       string `json:"header_wire"`
		Header           struct {
			PrevID    string `json:"prev_id"`
			Bits      string `json:"bits"`
			Time      string `json:"time"`
			Nonce     string `json:"nonce"`
			Version   string `json:"version"`
			Size      string `json:"size"`
			Height    string `json:"height"`
			TxRoot    string `json:"tx_root"`
			StateRoot string `json:"state_root"`
		} `json:"header"`
	}
	if json.Unmarshal(raw, &detail) != nil || detail.BodyAvailability != "complete" {
		return 0, errors.New("native block body unavailable")
	}
	encoded, err := hex.DecodeString(detail.HeaderWire)
	if err != nil {
		return 0, errors.New("missing exact native header")
	}
	wire, err := decodeNativeBlockHeader(encoded)
	if err != nil {
		return 0, err
	}
	if _, err := compactTarget(wire.bits); err != nil {
		return 0, err
	}
	wirePrevID := convertNodeHash(wire.prevID, order)
	wireTxRoot := convertNodeHash(wire.txRoot, order)
	wireStateRoot := convertNodeHash(wire.stateRoot, order)
	h := detail.Header
	if wirePrevID != prevID || h.PrevID != wirePrevID ||
		h.Bits != dec32(wire.bits) || wire.version != nativeBlockHeaderVersion || h.Version != dec32(wire.version) ||
		blockTime < 0 || wire.time != uint64(blockTime) || h.Time != dec64(wire.time) || h.Nonce != dec64(wire.nonce) ||
		wire.size != size || h.Size != dec64(wire.size) || wire.height != height || h.Height != dec64(wire.height) ||
		h.TxRoot != wireTxRoot || h.StateRoot != wireStateRoot {
		return 0, errors.New("native header fields disagree with wire bytes")
	}
	return wire.bits, nil
}

func collectOracleCoinbase(pinnedGet func(string, url.Values) (json.RawMessage, error), blockID, prevID string, height uint64) (*big.Int, bool, error) {
	rawTxs, err := pinnedGet("/blocks/"+blockID+"/transactions", url.Values{"page_size": {"1"}})
	if err != nil {
		return nil, false, err
	}
	var txPage struct {
		Items []struct {
			TxID        string `json:"txid"`
			TxHash      string `json:"txhash"`
			OutputCount string `json:"output_count"`
			InputCount  string `json:"input_count"`
			Location    struct {
				BlockID string `json:"block_id"`
				Height  string `json:"height"`
				TxIndex string `json:"tx_index"`
			} `json:"location"`
		} `json:"items"`
	}
	if json.Unmarshal(rawTxs, &txPage) != nil || len(txPage.Items) != 1 {
		return nil, false, errors.New("invalid coinbase transaction page")
	}
	cb := txPage.Items[0]
	outCount, err := strconv.ParseUint(cb.OutputCount, 10, 64)
	if err != nil || outCount == 0 || cb.InputCount != "1" ||
		cb.Location.BlockID != blockID || cb.Location.TxIndex != "0" {
		return nil, false, errors.New("invalid native coinbase transaction")
	}
	if outCount > maxNativeOutputs {
		return nil, false, nil
	}
	txPath := "/transactions/by-id/" + cb.TxID
	rawInputs, err := pinnedGet(txPath+"/inputs", url.Values{"page_size": {"1"}})
	if err != nil {
		return nil, false, err
	}
	var inPage struct {
		Items []struct {
			Kind       string `json:"kind"`
			Flags      string `json:"flags"`
			InputIndex string `json:"input_index"`
		} `json:"items"`
	}
	if json.Unmarshal(rawInputs, &inPage) != nil || len(inPage.Items) != 1 ||
		inPage.Items[0].Kind != "coinbase" || inPage.Items[0].Flags != "2" || inPage.Items[0].InputIndex != "0" {
		return nil, false, errors.New("first native transaction is not a qualified coinbase")
	}
	_ = prevID
	_ = height

	var total int64
	qualified := true
	var index uint64
	cursor := ""
	// The node binds a cursor to the page size that issued it.
	ps := min(uint64(outputPageSize), outCount)
	for index < outCount {
		q := url.Values{"page_size": {strconv.FormatUint(ps, 10)}}
		if cursor != "" {
			q.Set("cursor", cursor)
		}
		rawOuts, err := pinnedGet(txPath+"/outputs", q)
		if err != nil {
			return nil, false, err
		}
		var outPage struct {
			Items []struct {
				TxID     string `json:"txid"`
				OutIdx   string `json:"out_idx"`
				Value    string `json:"value"`
				Flags    string `json:"flags"`
				HasToken bool   `json:"has_token"`
				IsBurn   bool   `json:"is_burn"`
				HasState bool   `json:"has_state"`
			} `json:"items"`
			Exhausted  bool    `json:"exhausted"`
			NextCursor *string `json:"next_cursor"`
		}
		if json.Unmarshal(rawOuts, &outPage) != nil || uint64(len(outPage.Items)) != min(ps, outCount-index) {
			return nil, false, errors.New("invalid coinbase output page")
		}
		for _, out := range outPage.Items {
			if out.TxID != cb.TxID || out.OutIdx != strconv.FormatUint(index, 10) {
				return nil, false, errors.New("coinbase output identity mismatch")
			}
			index++
			if out.Flags == "0" && !out.HasToken && !out.IsBurn && !out.HasState {
				amt, ok := unsigned(out.Value, maxCoinbasePayoutAtoms)
				if !ok {
					return nil, false, errors.New("invalid coinbase output amount")
				}
				if amt > maxCoinbasePayoutAtoms-total {
					return nil, false, errors.New("native gross payout overflow")
				}
				total += amt
			} else {
				qualified = false
			}
		}
		if index < outCount {
			if outPage.NextCursor == nil || *outPage.NextCursor == "" {
				return nil, false, errors.New("missing coinbase output cursor")
			}
			cursor = *outPage.NextCursor
		}
	}
	if !qualified {
		return nil, false, nil
	}
	return big.NewInt(total), outCount == 1, nil
}

type oracleDataset struct {
	revision    string
	origin      string
	electricity []sourceRecord
	efficiency  []sourceRecord
	health      map[string]any
}

func (o *oracleService) loadDatasets(ctx context.Context, asKnownAt string, sourceFrom, sourceTo string, allRevisions bool) (oracleDataset, error) {
	if o.readStats == nil {
		if allRevisions {
			return oracleDataset{}, errors.New("persistent source audit unavailable")
		}
		b, err := readBundledSources()
		if err != nil {
			return oracleDataset{}, err
		}
		return oracleDataset{
			revision:    b.Revision,
			origin:      "bundled",
			electricity: b.Electricity,
			efficiency:  b.Efficiency,
			health:      map[string]any{"electricity": nil, "efficiency": nil},
		}, nil
	}
	q := url.Values{}
	if asKnownAt != "" {
		q.Set("as_known_at", asKnownAt)
	}
	if sourceFrom != "" && sourceTo != "" {
		q.Set("from", sourceFrom)
		q.Set("to", sourceTo)
	}
	if allRevisions {
		q.Set("revisions", "all")
	}
	suffix := ""
	if len(q) > 0 {
		suffix = "?" + q.Encode()
	}
	elecRaw, err := o.readStats(ctx, "/api/v1/stats/sources/electricity"+suffix)
	if err != nil {
		return oracleDataset{}, err
	}
	effRaw, err := o.readStats(ctx, "/api/v1/stats/sources/efficiency"+suffix)
	if err != nil {
		return oracleDataset{}, err
	}
	var elec, eff sourceSeries
	if json.Unmarshal(elecRaw, &elec) != nil || json.Unmarshal(effRaw, &eff) != nil ||
		elec.Revision == "" || elec.Revision != eff.Revision {
		return oracleDataset{}, errors.New("economic source revisions disagree")
	}
	return oracleDataset{
		revision:    elec.Revision,
		origin:      "persistent",
		electricity: elec.Observations,
		efficiency:  eff.Observations,
		health: map[string]any{
			"electricity": elec.Health,
			"efficiency":  eff.Health,
		},
	}, nil
}

func selectSchedule(records []sourceRecord, asKnownAt time.Time) []sourceRecord {
	byDate := make(map[string]sourceRecord)
	for _, r := range records {
		if !asKnownAt.IsZero() && r.FirstVerifiedAt.After(asKnownAt) {
			continue
		}
		prev, exists := byDate[r.EffectiveFrom]
		if exists && prev.Kind == "measured" && r.Kind != "measured" {
			continue
		}
		if !exists || (r.Kind == "measured" && prev.Kind != "measured") ||
			r.FirstVerifiedAt.After(prev.FirstVerifiedAt) ||
			(r.FirstVerifiedAt.Equal(prev.FirstVerifiedAt) && r.ID > prev.ID) {
			byDate[r.EffectiveFrom] = r
		}
	}
	out := make([]sourceRecord, 0, len(byDate))
	for _, r := range byDate {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].EffectiveFrom < out[j].EffectiveFrom })
	return out
}

func selectForUnix(schedule []sourceRecord, unixTime int64) *sourceRecord {
	var chosen *sourceRecord
	var chosenUnix int64
	for i := range schedule {
		t, err := time.Parse(dayLayout, schedule[i].EffectiveFrom)
		if err != nil {
			continue
		}
		u := t.UTC().Unix()
		if u <= unixTime && (chosen == nil || u >= chosenUnix) {
			rec := schedule[i]
			chosen = &rec
			chosenUnix = u
		}
	}
	return chosen
}

// rewardBasis names what an energy-spend reference divides by: a fraction of
// each priced block's native coinbase payout, or a verified miner reward the
// explorer cannot observe (no payout known, so the reference stays null).
type rewardBasis struct {
	name     string
	num, den int64
}

var (
	// rewardShare is the owner's chosen basis for every priced network
	// (mainnet and the public testnet): half of the native coinbase payout.
	rewardShare      = rewardBasis{name: "native_coinbase_payout_share", num: 1, den: 2}
	unobservedReward = rewardBasis{name: "verified_miner_reward"}
)

// usesPayout reports whether the basis prices blocks by their coinbase payout.
func (b rewardBasis) usesPayout() bool { return b.den > 0 }

// share returns floor(payout × num / den), the basis atoms for a summed payout.
func (b rewardBasis) share(payout *big.Int) *big.Int {
	if payout == nil || !b.usesPayout() {
		return nil
	}
	return new(big.Int).Quo(new(big.Int).Mul(payout, big.NewInt(b.num)), big.NewInt(b.den))
}

// describe adds the basis name and, for a payout share, its exact ratio.
func (b rewardBasis) describe(into map[string]any) {
	into["reward_basis"] = b.name
	if b.usesPayout() {
		into["reward_share"] = map[string]any{"numerator": strconv.FormatInt(b.num, 10), "denominator": strconv.FormatInt(b.den, 10)}
	}
}

type workGroup struct {
	time   int64
	work   *big.Int
	payout *big.Int
}

type referenceResult struct {
	energy           *big.Rat
	payout           *big.Int
	hardwareKnown    int
	electricityKnown int
	avu              *string
	usd              *string
	efficiencies     []sourceRecord
	rates            []sourceRecord
	contributions    []map[string]any
}

func computeOracleReference(groups []workGroup, basis rewardBasis, elecSched, effSched []sourceRecord) referenceResult {
	energy := new(big.Rat)
	usd := new(big.Rat)
	payout := big.NewInt(0)
	energyOK := true
	usdOK := true
	payoutOK := true
	hwKnown := 0
	elecKnown := 0

	effMap := make(map[string]sourceRecord)
	effOrder := []string{}
	rateMap := make(map[string]sourceRecord)
	rateOrder := []string{}

	type contribKey struct{ eff, elec string }
	type contribVal struct {
		eff, elec *string
		groups    int64
		work      *big.Int
		payout    *big.Int
	}
	contribs := make(map[contribKey]*contribVal)
	contribOrder := []contribKey{}

	kwhDenom := big.NewInt(joulesPerKwhPerGiga)

	for _, g := range groups {
		eff := selectForUnix(effSched, g.time)
		rate := selectForUnix(elecSched, g.time)
		var effID, rateID *string
		ck := contribKey{}
		if eff != nil {
			id := eff.ID
			if id == "" {
				id = eff.EffectiveFrom
			}
			effID = &id
			ck.eff = id
			if _, ok := effMap[id]; !ok {
				effMap[id] = *eff
				effOrder = append(effOrder, id)
			}
		}
		if rate != nil {
			id := rate.ID
			if id == "" {
				id = rate.EffectiveFrom
			}
			rateID = &id
			ck.elec = id
			if _, ok := rateMap[id]; !ok {
				rateMap[id] = *rate
				rateOrder = append(rateOrder, id)
			}
		}
		c, ok := contribs[ck]
		if !ok {
			c = &contribVal{eff: effID, elec: rateID, work: big.NewInt(0), payout: big.NewInt(0)}
			contribs[ck] = c
			contribOrder = append(contribOrder, ck)
		}
		c.groups++
		if c.work != nil && g.work != nil && g.work.Sign() > 0 {
			c.work.Add(c.work, g.work)
		} else {
			c.work = nil
		}
		if c.payout != nil && g.payout != nil {
			c.payout.Add(c.payout, g.payout)
		} else {
			c.payout = nil
		}

		var eRat *big.Rat
		if eff != nil {
			if eff.Numerator != "" && eff.Denominator != "" {
				n, ok1 := new(big.Int).SetString(eff.Numerator, 10)
				d, ok2 := new(big.Int).SetString(eff.Denominator, 10)
				if ok1 && ok2 && n.Sign() > 0 && d.Sign() > 0 {
					eRat = new(big.Rat).SetFrac(n, d)
				}
			} else if r, err := positiveDecimalRat(eff.Value); err == nil {
				eRat = r
			}
		}
		var rRat *big.Rat
		if rate != nil {
			if r, err := positiveDecimalRat(rate.Value); err == nil {
				rRat = r
			}
		}
		if eRat != nil && eRat.Sign() > 0 {
			hwKnown++
		}
		if rRat != nil && rRat.Sign() > 0 {
			elecKnown++
		}
		if g.work != nil && g.work.Sign() > 0 && eRat != nil && eRat.Sign() > 0 {
			groupEnergy := new(big.Rat).Mul(new(big.Rat).SetFrac(g.work, kwhDenom), eRat)
			if energyOK {
				energy.Add(energy, groupEnergy)
			}
			if usdOK && rRat != nil && rRat.Sign() > 0 {
				usd.Add(usd, new(big.Rat).Mul(groupEnergy, rRat))
			} else {
				usdOK = false
			}
		} else {
			energyOK = false
			usdOK = false
		}
		if payoutOK && g.payout != nil {
			payout.Add(payout, g.payout)
		} else {
			payoutOK = false
		}
	}

	var avu, usdStr *string
	var energyOut *big.Rat
	var payoutOut *big.Int
	if energyOK {
		energyOut = energy
	}
	if payoutOK {
		payout = basis.share(payout)
		payoutOK = payout != nil
		payoutOut = payout
	}
	if payoutOK && payout.Sign() > 0 && len(groups) > 0 {
		denom := new(big.Rat).SetFrac(payout, big.NewInt(atomsPerXPI))
		if energyOK {
			s := decimalTextRat(new(big.Rat).Quo(energy, denom), 24)
			avu = &s
		}
		if usdOK {
			s := decimalTextRat(new(big.Rat).Quo(usd, denom), 24)
			usdStr = &s
		}
	}

	effList := make([]sourceRecord, 0, len(effOrder))
	for _, id := range effOrder {
		effList = append(effList, effMap[id])
	}
	rateList := make([]sourceRecord, 0, len(rateOrder))
	for _, id := range rateOrder {
		rateList = append(rateList, rateMap[id])
	}
	contribList := make([]map[string]any, 0, len(contribOrder))
	for _, k := range contribOrder {
		c := contribs[k]
		var wStr, pStr any
		if c.work != nil {
			wStr = c.work.String()
		}
		if p := basis.share(c.payout); p != nil {
			pStr = p.String()
		}
		contribList = append(contribList, map[string]any{
			"efficiency_observation_id":  c.eff,
			"electricity_observation_id": c.elec,
			"group_count":                strconv.FormatInt(c.groups, 10),
			"expected_work":              wStr,
			"reward_atoms":               pStr,
		})
	}

	return referenceResult{
		energy:           energyOut,
		payout:           payoutOut,
		hardwareKnown:    hwKnown,
		electricityKnown: elecKnown,
		avu:              avu,
		usd:              usdStr,
		efficiencies:     effList,
		rates:            rateList,
		contributions:    contribList,
	}
}

func oracleMethodologyPayload(testnet bool, basis rewardBasis, id identity) map[string]any {
	netName := "other"
	if testnet {
		netName = "testnet"
	}
	var prof, b1 any
	if id.Profile != "" {
		prof = id.Profile
	}
	if id.BlockOne != "" {
		b1 = id.BlockOne
	}
	payload := map[string]any{
		"methodology_version": oracleMethodologyVersion,
		"kind":                "energy_spend_reference",
		"market_price":        false,
		"sources": map[string]any{
			"electricity": map[string]any{
				"series_id":      electricityID,
				"provider":       "U.S. Energy Information Administration",
				"unit":           "USD/kWh",
				"source_url":     "https://www.eia.gov/electricity/monthly/xls/table_5_03.xlsx",
				"provenance_url": "https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_03",
				"kind":           "industrial retail, not wholesale",
			},
			"efficiency": map[string]any{
				"series_id": efficiencyID,
				"unit":      "J/GH",
				"method":    "Curated measured complete Lotus nonce trials and same-boundary energy, or separately labeled versioned testnet scenario; generic BLAKE3 and SHA-256 benchmarks are not comparable.",
			},
		},
		"network_qualification": map[string]any{
			"network":             netName,
			"commercial_eligible": false,
			"profile":             prof,
			"block_one":           b1,
		},
		"formulas": map[string]any{
			"expected_work": "floor(2^256 / (target + 1)) complete Lotus PoW nonce trials",
			"energy_kwh":    "sum(expected_work × efficiency_j_per_gh / 3600000000000000)",
			"avu_per_xpi":   "energy_kwh × 1000000 / matching_reward_atoms",
			"usd_per_xpi":   "sum(block_energy_kwh × dated_usd_per_kwh) × 1000000 / matching_reward_atoms",
		},
		"units": map[string]any{
			"avu":        "1 kWh",
			"xpi":        "1000000 atoms",
			"efficiency": "joules per billion complete Lotus PoW nonce trials",
		},
		"precision":            "Exact integer/rational arithmetic, rounded once to 24 significant decimal digits, no exponent notation.",
		"historical_selection": "UTC native block timestamp; revised observations by default, optional as_known_at restricts to recorded verified availability. Latest prior observation is used with effective date and freshness visible; no future backfill.",
		"source_freshness":     "Monthly retail observation current if effective period end age <=100 days, verified age <=14 days, and persistent source health permits. Baseline is not live ingestion. Measured complete-trial efficiency requires curated source health and an effective date at most 365 days old. Model assumptions are not measured benchmarks.",
		"limits":               "Native coinbase payout share excludes genesis; not miner reward allocation or gross issuance. Unknown accounting remains null.",
		"merchant_policy":      "No market, guarantee, redemption, acceptance discount, markup, treasury limit or quote lock is set by this oracle. Public testnet is noncommercial.",
	}
	basis.describe(payload)
	if basis.usesPayout() {
		payload["reward_basis_rule"] = fmt.Sprintf("matching_reward_atoms = floor(sum of priced native coinbase payout atoms × %d/%d); genesis excluded.", basis.num, basis.den)
	}
	return payload
}

type oracleCursor struct {
	Query    string `json:"query"`
	Snapshot string `json:"snapshot"`
	Revision string `json:"revision"`
	Offset   int    `json:"offset"`
	From     string `json:"from"`
	To       string `json:"to"`
}

func decodeOracleCursor(raw string) (*oracleCursor, bool) {
	if raw == "" || len(raw) > 2048 {
		return nil, false
	}
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return nil, false
	}
	var c oracleCursor
	if json.Unmarshal(b, &c) != nil || c.Query == "" || c.Snapshot == "" || c.Revision == "" || c.Offset < 1 || c.Offset > 1200 {
		return nil, false
	}
	return &c, true
}

func parseOracleRange(q url.Values, interval string, cursor *oracleCursor, now time.Time) (string, string, int, bool) {
	step := 24 * time.Hour
	limit := 366
	switch interval {
	case "1h":
		step, limit = time.Hour, maxHistoryHours
	case intervalBlock:
		step, limit = time.Hour, 24*maxHistoryDays
	}
	parseDT := func(v string) (time.Time, bool) {
		if len(v) == 10 {
			v += "T00:00:00Z"
		}
		t, err := time.Parse(economicLayout, v)
		if err != nil || t.Year() < 1970 || t.Year() > 2200 || t.Format(economicLayout) != v || t.Unix()%int64(step.Seconds()) != 0 {
			return time.Time{}, false
		}
		return t.UTC(), true
	}
	var upper time.Time
	var ok bool
	if q.Has("to") {
		upper, ok = parseDT(q.Get("to"))
	} else if cursor != nil && cursor.To != "" {
		upper, ok = parseDT(cursor.To)
	} else {
		upper = now.UTC().Truncate(step).Add(step)
		ok = true
	}
	if !ok {
		return "", "", 0, false
	}
	var lower time.Time
	if q.Has("from") {
		lower, ok = parseDT(q.Get("from"))
	} else if cursor != nil && cursor.From != "" {
		lower, ok = parseDT(cursor.From)
	} else {
		lower = upper.Add(-time.Duration(limit) * step)
		ok = true
	}
	if !ok || lower.Year() < 1970 || upper.Year() > 2200 || !lower.Before(upper) || upper.Sub(lower) > time.Duration(limit)*step {
		return "", "", 0, false
	}
	return lower.Format(economicLayout), upper.Format(economicLayout), limit, true
}

func (o *oracleService) read(ctx context.Context, route string, q url.Values, verified sourceStatus) oracleResponse {
	history := nativeHistoryRoutes[route]
	observations := sourceHistoryRoutes[route]
	paged := history || observations

	allowed := map[string]bool{"snapshot_token": true}
	switch {
	case route == "/oracle/methodology":
	case paged:
		for _, k := range []string{"interval", "page_size", "cursor", "from", "to", "as_known_at"} {
			allowed[k] = true
		}
		if observations {
			allowed["revisions"] = true
		}
	case route == "/stats":
		allowed["window_blocks"] = true
	default:
		allowed["window_blocks"] = true
		allowed["as_known_at"] = true
		allowed["strict"] = true
	}
	for k, vals := range q {
		if !allowed[k] || len(vals) != 1 {
			return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Unsupported or repeated oracle query parameter.", nil)
		}
	}
	if observations && q.Has("interval") {
		return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Source observations are dated records, not interval aggregates.", nil)
	}

	now := o.now()
	asKnownAtStr := ""
	var asKnownAt time.Time
	if q.Has("as_known_at") {
		asKnownAtStr = q.Get("as_known_at")
		t, err := time.Parse(economicLayout, asKnownAtStr)
		if err != nil || t.Format(economicLayout) != asKnownAtStr || t.Year() < 1900 || t.After(now) {
			return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Invalid as_known_at UTC timestamp.", nil)
		}
		asKnownAt = t.UTC()
	}

	strict := q.Get("strict")
	if q.Has("strict") && strict != "true" && strict != "false" {
		return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "strict must be true or false.", nil)
	}

	token := q.Get("snapshot_token")
	if q.Has("snapshot_token") && (token == "" || len(token) > 2048) {
		return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Invalid snapshot token.", nil)
	}

	interval := "1d"
	if q.Has("interval") {
		interval = q.Get("interval")
	}
	if interval != "1h" && interval != "1d" && (interval != intervalBlock || route != "/stats/history") {
		return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Use 1h or 1d, or block for /stats/history.", nil)
	}

	pageSize := 100
	if interval == intervalBlock {
		pageSize = maxBlockPoints
	}
	if paged && q.Has("page_size") {
		n, err := strconv.Atoi(q.Get("page_size"))
		if err != nil || !digits.MatchString(q.Get("page_size")) || n < 1 || n > pageSize {
			return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", fmt.Sprintf("Use a page_size in 1..%d.", pageSize), nil)
		}
		pageSize = n
	}

	var cursor *oracleCursor
	if q.Has("cursor") {
		var ok bool
		cursor, ok = decodeOracleCursor(q.Get("cursor"))
		if !ok || !q.Has("snapshot_token") || cursor.Snapshot != sha256Hex(token) {
			return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Invalid history cursor.", nil)
		}
	}

	var rangeFrom, rangeTo string
	var rangeLimit int
	if history {
		var ok bool
		rangeFrom, rangeTo, rangeLimit, ok = parseOracleRange(q, interval, cursor, now)
		if !ok {
			return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Use aligned UTC from/to between 1970 and 2200, at most 168 hours or 366 days; to is exclusive.", nil)
		}
	}

	var sourceFrom, sourceTo string
	allRevisions := observations && q.Get("revisions") == "all"
	if observations && q.Has("revisions") && !allRevisions {
		return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Use revisions=all for an explicit source audit.", nil)
	}
	if observations {
		sourceFrom = q.Get("from")
		if sourceFrom == "" && cursor != nil {
			sourceFrom = cursor.From
		}
		sourceTo = q.Get("to")
		if sourceTo == "" && cursor != nil {
			sourceTo = cursor.To
		}
		if sourceFrom != "" || sourceTo != "" {
			sf, err1 := sourceDate(sourceFrom)
			st, err2 := sourceDate(sourceTo)
			maxYears := 20
			if allRevisions {
				maxYears = 2
			}
			if err1 != nil || err2 != nil || !sf.Before(st) || st.After(sf.AddDate(maxYears, 0, 0)) {
				return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "Use inclusive from and exclusive to UTC dates between 1900 and 2200.", nil)
			}
		}
		if allRevisions && (sourceFrom == "" || sourceTo == "" || asKnownAtStr != "") {
			return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "All revisions require an explicit range up to two years without as_known_at.", nil)
		}
	}

	requestedRange := q.Has("from") || q.Has("to")
	durable := history && o.readStats != nil
	if history && requestedRange && !durable {
		return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Durable chain history is not configured.", nil)
	}

	windowBlocks := oracleDefaultWindow
	switch {
	case history:
		if durable {
			windowBlocks = 1
		} else {
			windowBlocks = oracleMaxWindow
		}
	case observations || route == "/oracle/methodology":
		windowBlocks = 1
	case q.Has("window_blocks"):
		n, err := strconv.Atoi(q.Get("window_blocks"))
		if err != nil || !digits.MatchString(q.Get("window_blocks")) || n < 1 || n > oracleMaxWindow {
			return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "window_blocks must be in 1..720.", nil)
		}
		windowBlocks = n
	}

	qkeyRaw, _ := json.Marshal(map[string]any{
		"route":        route,
		"interval":     interval,
		"from":         rangeFrom,
		"to":           rangeTo,
		"sourceFrom":   sourceFrom,
		"sourceTo":     sourceTo,
		"allRevisions": allRevisions,
		"asKnownAt":    asKnownAtStr,
		"method":       oracleMethodologyVersion,
	})
	qkey := sha256Hex(string(qkeyRaw))
	if cursor != nil && cursor.Query != qkey {
		return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "History cursor does not match this query.", nil)
	}

	collected := windowBlocks
	if route == "/stats" || route == "/price" {
		collected = oracleMaxWindow // its hashrate covers a day, whatever the window
	}
	obs, err := o.collect(ctx, collected)
	if err != nil {
		log.Printf("collect %d blocks for %s: %v", collected, route, err)
		return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Qualified economic source or chain history is temporarily unavailable.", nil)
	}
	if obs.snapshot.Epoch != verified.Epoch || obs.snapshot.Generation != verified.Generation ||
		obs.snapshot.Tip != verified.Indexed.Hash || obs.snapshot.Height != verified.Indexed.Height ||
		obs.snapshot.Tip != verified.Authority.Hash || obs.snapshot.Height != verified.Authority.Height ||
		!obs.coverage.Complete {
		return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Chronik changed publication while calculating statistics.", nil)
	}
	if q.Has("snapshot_token") && token != obs.token {
		return oracleEnvelopeErr(http.StatusConflict, "stale_snapshot", "The oracle snapshot changed.", &obs)
	}
	if route == "/oracle/methodology" {
		return oracleEnvelopeOK(obs, oracleMethodologyPayload(o.testnetReference, o.basis, o.id))
	}

	observedAt := now.Format(time.RFC3339Nano)
	rewardBasis := o.basis

	var dataset *oracleDataset
	var singleData any
	var items []any
	var historyCoverage map[string]any
	var historyRevision *string

	if durable {
		sq := url.Values{"from": {rangeFrom}, "to": {rangeTo}, "interval": {interval}}
		if asKnownAtStr != "" {
			sq.Set("as_known_at", asKnownAtStr)
		}
		raw, err := o.readStats(ctx, "/api/v1/stats/economic?"+sq.Encode())
		if err != nil {
			return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Qualified economic source or chain history is temporarily unavailable.", nil)
		}
		var series economicSeries
		if json.Unmarshal(raw, &series) != nil || !validateSeries(series, o.id, obs.snapshot, now, rangeFrom, rangeTo, interval, rangeLimit) ||
			series.AsOf != series.SourceTip || !o.leadsTo(ctx, series.AsOf, obs) {
			return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Durable chain history is not qualified for the live chain.", nil)
		}
		ds := oracleDataset{
			revision:    series.SourceRevision,
			origin:      "persistent",
			electricity: series.Sources.Electricity.Observations,
			efficiency:  series.Sources.Efficiency.Observations,
			health: map[string]any{
				"electricity": series.Sources.Electricity.Health,
				"efficiency":  series.Sources.Efficiency.Health,
			},
		}
		dataset = &ds
		rev := series.Revision
		historyRevision = &rev
		items = buildDurableItems(series, ds, route, o.basis, asKnownAt)
		historyCoverage = buildDurableHistoryCoverage(series, rangeFrom, rangeTo, interval)
	} else if route == "/stats" {
		statsData := computeNetworkStatsData(obs.blocksAsc, windowBlocks, observedAt)
		accounting := map[string]any{
			"scope":  "bounded_native_window",
			"reason": "Native reward allocation, protocol burns and reconciled monetary supply unavailable.",
		}
		if o.readStats != nil {
			toDay := now.UTC().Truncate(24 * time.Hour).Add(24 * time.Hour)
			fromDay := toDay.Add(-24 * time.Hour)
			sq := url.Values{
				"from":     {fromDay.Format(economicLayout)},
				"to":       {toDay.Format(economicLayout)},
				"interval": {"1d"},
			}
			if raw, err := o.readStats(ctx, "/api/v1/stats/economic?"+sq.Encode()); err == nil {
				var series economicSeries
				if json.Unmarshal(raw, &series) == nil && validateSeries(series, o.id, obs.snapshot, now, fromDay.Format(economicLayout), toDay.Format(economicLayout), "1d", 1) {
					if series.Supply != nil {
						statsData["supply"], statsData["rewards"] = series.Supply, series.Rewards
						accounting["reason"] = "Supply includes block rewards that cannot be spent yet."
					}
					if series.atSnapshot(obs.snapshot) {
						accounting["history_revision"] = series.Revision
						accounting["totals"] = series.Totals
						accounting["scope"] = "genesis_reconciled_native_facts"
					} else {
						accounting["history_unavailable"] = true
					}
				} else {
					accounting["history_unavailable"] = true
				}
			} else {
				accounting["history_unavailable"] = true
			}
		}
		statsData["accounting"] = accounting
		if o.mempool != nil {
			if m, ok := o.mempool.stats(ctx); ok {
				statsData["mempool"] = m
			}
		}
		singleData = statsData
	} else {
		ds, err := o.loadDatasets(ctx, asKnownAtStr, sourceFrom, sourceTo, allRevisions)
		if err != nil {
			return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Qualified economic source or chain history is temporarily unavailable.", nil)
		}
		dataset = &ds
		if observations {
			recs := ds.electricity
			if route == "/mining/efficiency/history" {
				recs = ds.efficiency
			}
			filtered := make([]sourceRecord, 0, len(recs))
			for _, r := range recs {
				if sourceFrom != "" && r.EffectiveFrom < sourceFrom {
					continue
				}
				if sourceTo != "" && r.EffectiveFrom >= sourceTo {
					continue
				}
				if !asKnownAt.IsZero() && r.FirstVerifiedAt.After(asKnownAt) {
					continue
				}
				filtered = append(filtered, r)
			}
			sort.Slice(filtered, func(i, j int) bool {
				if filtered[i].EffectiveFrom != filtered[j].EffectiveFrom {
					return filtered[i].EffectiveFrom < filtered[j].EffectiveFrom
				}
				if !filtered[i].FirstVerifiedAt.Equal(filtered[j].FirstVerifiedAt) {
					return filtered[i].FirstVerifiedAt.Before(filtered[j].FirstVerifiedAt)
				}
				return filtered[i].ID < filtered[j].ID
			})
			items = make([]any, len(filtered))
			for i := range filtered {
				items[i] = filtered[i]
			}
		} else {
			elecSched := selectSchedule(ds.electricity, asKnownAt)
			effSched := selectSchedule(ds.efficiency, asKnownAt)
			if route == "/price" {
				priceData := computePriceSnapshotData(obs.blocksAsc, windowBlocks, observedAt, rewardBasis, elecSched, effSched)
				qual := qualifyOracleSnapshot(priceData, o.testnetReference, o.basis, ds, now)
				qual["profile"] = o.id.Profile
				qual["block_one"] = o.id.BlockOne
				priceData["qualification"] = qual
				priceData["dataset_revision"] = ds.revision
				if asKnownAtStr != "" {
					priceData["mode"] = "as_known"
					priceData["as_known_at"] = asKnownAtStr
				} else {
					priceData["mode"] = "revised"
					priceData["as_known_at"] = nil
				}
				priceData["source_health"] = ds.health
				if strict == "true" {
					return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Strict verified commercial reference is unavailable.", nil)
				}
				singleData = priceData
			} else {
				items, historyCoverage = computeRecentHistoryItems(obs.blocksAsc, route, interval, rewardBasis, elecSched, effSched)
			}
		}
	}

	if o.recheck != nil && !o.recheck(ctx, obs.snapshot) {
		return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Chronik changed publication while reading the economic data.", nil)
	}

	if paged {
		itemsJSON, _ := json.Marshal(items)
		var dsRev any
		if dataset != nil {
			dsRev = dataset.revision
		}
		revRaw, _ := json.Marshal(map[string]any{
			"dataset": dsRev,
			"history": historyRevision,
			"method":  oracleMethodologyVersion,
			"content": sha256Hex(string(itemsJSON)),
		})
		revision := sha256Hex(string(revRaw))
		if cursor != nil && cursor.Revision != revision {
			return oracleEnvelopeErr(http.StatusConflict, "stale_snapshot", "The economic dataset revision changed.", &obs)
		}
		offset := 0
		if cursor != nil {
			offset = cursor.Offset
		}
		if offset >= len(items) && offset != 0 {
			return oracleEnvelopeErr(http.StatusBadRequest, "invalid_request", "History cursor exceeds the observation.", nil)
		}
		mode := "revised"
		if allRevisions {
			mode = "all_revisions"
		} else if asKnownAtStr != "" {
			mode = "as_known"
		}
		var asKnownOut any
		if asKnownAtStr != "" {
			asKnownOut = asKnownAtStr
		}
		take := pageSize
		for {
			next := offset + take
			if next > len(items) {
				next = len(items)
			}
			exhausted := next >= len(items)
			var nextCursor any
			if !exhausted {
				cf, ct := sourceFrom, sourceTo
				if history {
					cf, ct = rangeFrom, rangeTo
				}
				cb, _ := json.Marshal(oracleCursor{
					Query:    qkey,
					Snapshot: sha256Hex(obs.token),
					Revision: revision,
					Offset:   next,
					From:     cf,
					To:       ct,
				})
				nextCursor = base64.RawURLEncoding.EncodeToString(cb)
			}
			page := map[string]any{
				"items":            items[offset:next],
				"exhausted":        exhausted,
				"next_cursor":      nextCursor,
				"dataset_revision": dsRev,
				"history_revision": historyRevision,
				"mode":             mode,
				"as_known_at":      asKnownOut,
			}
			if history {
				netName := "other"
				if o.testnetReference {
					netName = "testnet"
				}
				var sh any
				if dataset != nil {
					sh = dataset.health
				}
				page["history_coverage"] = historyCoverage
				page["source_health"] = sh
				page["qualification"] = map[string]any{
					"network":             netName,
					"commercial_eligible": false,
					"chain":               "qualified",
				}
			}
			if observations {
				seriesName := "electricity"
				if route == "/mining/efficiency/history" {
					seriesName = "efficiency"
				}
				page["series"] = seriesName
				page["origin"] = dataset.origin
				page["health"] = dataset.health
			}
			resp := oracleEnvelopeOK(obs, page)
			if len(resp.bytes) <= oracleMaxResponseBytes {
				return resp
			}
			if take <= 1 {
				return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "A source observation exceeds the public response bound.", nil)
			}
			take = max(1, take/2)
		}
	}

	resp := oracleEnvelopeOK(obs, singleData)
	if len(resp.bytes) > oracleMaxResponseBytes {
		return oracleEnvelopeErr(http.StatusServiceUnavailable, "index_unavailable", "Economic response exceeds its public size bound.", nil)
	}
	return resp
}

// leadsTo reports whether the chain that ends at the observed tip contains a
// block. The history follows a new block within seconds; until then it stays
// the complete history through the block it names, if that is still in the chain.
func (o *oracleService) leadsTo(ctx context.Context, through anchor, obs oracleObservation) bool {
	height, err1 := strconv.ParseUint(through.Height, 10, 64)
	tip, err2 := strconv.ParseUint(obs.snapshot.Height, 10, 64)
	if err1 != nil || err2 != nil || height > tip {
		return false
	}
	if height == tip {
		return through.Hash == obs.snapshot.Tip
	}
	if tip-height >= oracleMaxWindow {
		return false
	}
	// collect verifies that each block it returns names the one before it.
	window, err := o.collect(ctx, int(tip-height)+1)
	return err == nil && window.token == obs.token && window.blocksAsc[0].blockID == through.Hash
}

func (s economicSeries) atSnapshot(snap snapshot) bool {
	return s.AsOf.Hash == snap.Tip && s.AsOf.Height == snap.Height &&
		s.SourceTip.Hash == snap.Tip && s.SourceTip.Height == snap.Height
}

// validateSeries accepts a series of an earlier block too: the statistics
// follow a new block within seconds, and values that name their own block stay
// true meanwhile.
func validateSeries(s economicSeries, id identity, snap snapshot, now time.Time, from, to, interval string, limit int) bool {
	through, throughErr := strconv.ParseUint(s.AsOf.Height, 10, 64)
	tip, tipErr := strconv.ParseUint(snap.Height, 10, 64)
	// A block that came while the writer was reading takes nothing from what it
	// published before.
	fresh := s.Fresh || s.Availability == "source_pin_changed" && now.Sub(s.ValidatedAt) <= maxAge
	if throughErr != nil || tipErr != nil || through > tip || s.Genesis != id.Binding.Genesis ||
		s.SigningChain != id.Binding.ChainID || s.IndexProfile != id.Binding.IndexProfile ||
		s.BlockOne != id.BlockOne ||
		!fresh || !s.Coverage.covers(s.AsOf.Height) ||
		s.EconomicVersion != "1" || s.DifficultyScale != "1000000000000000000" ||
		s.From != from || s.To != to || s.Interval != interval ||
		s.Revision == "" || s.Revision == "0" || len(s.Items) > limit {
		return false
	}
	if s.Sources.Electricity.Revision != s.SourceRevision || s.Sources.Efficiency.Revision != s.SourceRevision {
		return false
	}
	return true
}

func buildDurableHistoryCoverage(s economicSeries, from, to, interval string) map[string]any {
	step := int64(86400)
	if interval != "1d" {
		step = 3600
	}
	tFrom, _ := strconv.ParseInt(s.TimestampFrom, 10, 64)
	tThrough, _ := strconv.ParseInt(s.TimestampThrough, 10, 64)
	earliest := (tFrom / step) * step
	latest := (tThrough / step) * step
	rf, _ := time.Parse(economicLayout, from)
	rt, _ := time.Parse(economicLayout, to)
	observed := rf.Unix() >= earliest && rt.Unix() <= latest
	reason := "Requested dates extend beyond observed complete timestamp buckets; canonical heights are covered, gaps are not zero values."
	if observed {
		reason = "Canonical nonempty native timestamp buckets; future blocks may carry earlier timestamps."
	}
	return map[string]any{
		"scope":             "canonical_timestamp_buckets",
		"from":              from,
		"to":                to,
		"complete":          observed,
		"chain_complete":    true,
		"reason":            reason,
		"timestamp_from":    s.TimestampFrom,
		"timestamp_through": s.TimestampThrough,
		"through_height":    s.AsOf.Height,
		"through_block_id":  s.AsOf.Hash,
	}
}

func buildDurableItems(series economicSeries, ds oracleDataset, route string, basis rewardBasis, asKnownAt time.Time) []any {
	elecSched := selectSchedule(ds.electricity, asKnownAt)
	effSched := selectSchedule(ds.efficiency, asKnownAt)
	out := make([]any, 0, len(series.Items))
	for _, p := range series.Points {
		out = append(out, p)
	}
	scale := big.NewInt(difficultyScale)
	for _, b := range series.Items {
		count, _ := new(big.Int).SetString(b.BlockCount, 10)
		priced, _ := new(big.Int).SetString(b.PricedBlockCount, 10)
		firstH, _ := new(big.Int).SetString(b.FirstHeight, 10)
		lastH, _ := new(big.Int).SetString(b.LastHeight, 10)
		firstT, _ := new(big.Int).SetString(b.FirstTime, 10)
		lastT, _ := new(big.Int).SetString(b.LastTime, 10)
		var work, payout, diff *big.Int
		if b.ExpectedWork != nil {
			work, _ = new(big.Int).SetString(*b.ExpectedWork, 10)
		}
		if b.GrossCoinbasePayoutAtoms != nil {
			payout, _ = new(big.Int).SetString(*b.GrossCoinbasePayoutAtoms, 10)
		}
		if b.SumDifficultyScaled != nil {
			diff, _ = new(big.Int).SetString(*b.SumDifficultyScaled, 10)
		}
		elapsed := new(big.Int).Sub(lastT, firstT)
		span := new(big.Int).Add(new(big.Int).Sub(lastH, firstH), big.NewInt(1))
		contiguous := span.Cmp(count) == 0
		var avgInterval any
		if contiguous && elapsed.Sign() > 0 && count.Cmp(big.NewInt(1)) > 0 {
			cMinus1 := new(big.Int).Sub(count, big.NewInt(1))
			avgInterval = decimalTextRat(new(big.Rat).SetFrac(elapsed, cMinus1), 24)
		}
		var avgDiff any
		if diff != nil && count.Sign() > 0 {
			avgDiff = decimalTextRat(new(big.Rat).SetFrac(diff, new(big.Int).Mul(count, scale)), 24)
		}
		item := map[string]any{
			"bucket_start":            b.BucketStart,
			"from_height":             b.FirstHeight,
			"through_height":          b.LastHeight,
			"block_count":             b.BlockCount,
			"provisional":             b.Provisional,
			"avg_difficulty":          avgDiff,
			"hashrate_hs":             b.Hashrate,
			"avg_block_interval_secs": avgInterval,
			"metric_coverage": map[string]any{
				"block_count":         b.BlockCount,
				"priced_block_count":  b.PricedBlockCount,
				"work_known_blocks":   b.WorkKnownBlocks,
				"payout_known_blocks": b.PayoutKnownBlocks,
				"burn_known_blocks":   b.BurnKnownBlocks,
			},
		}
		if route == "/stats/history" {
			item["non_coinbase_tx_count"] = b.NonCoinbaseTxCount
			b.Supply.addTo(item)
			item["gross_coinbase_payout_atoms"] = b.GrossCoinbasePayoutAtoms
			item["explicit_burn_atoms"] = b.ExplicitBurnAtoms
			out = append(out, item)
			continue
		}
		bt, _ := time.Parse(economicLayout, b.BucketStart)
		var pricedPayout *big.Int
		if basis.usesPayout() {
			pricedPayout = payout
		}
		ref := computeOracleReference([]workGroup{{time: bt.Unix(), work: work, payout: pricedPayout}}, basis, elecSched, effSched)
		item["avu_per_xpi"] = ref.avu
		item["usd_per_xpi"] = ref.usd
		item["expected_work"] = b.ExpectedWork
		if ref.payout != nil {
			item["matching_reward_atoms"] = ref.payout.String()
		} else {
			item["matching_reward_atoms"] = nil
		}
		basis.describe(item)
		item["avg_miner_reward_atoms"] = nil
		if payout != nil && priced.Sign() > 0 {
			item["avg_coinbase_payout_atoms"] = new(big.Int).Quo(payout, priced).String()
		} else {
			item["avg_coinbase_payout_atoms"] = nil
		}
		item["gross_coinbase_payout_atoms"] = b.GrossCoinbasePayoutAtoms
		if len(ref.efficiencies) > 0 {
			e := ref.efficiencies[0]
			item["efficiency_j_per_gh"] = e.Value
			item["efficiency_observation_id"] = e.ID
			item["energy_assumption_status"] = e.Status
			item["efficiency_effective_date"] = e.EffectiveFrom
		} else {
			item["efficiency_j_per_gh"] = nil
			item["efficiency_observation_id"] = nil
			item["energy_assumption_status"] = "unavailable"
			item["efficiency_effective_date"] = nil
		}
		if len(ref.rates) > 0 {
			r := ref.rates[0]
			item["usd_per_kwh"] = r.Value
			item["electricity_observation_id"] = r.ID
			item["rate_effective_date"] = r.EffectiveFrom
			item["rate_effective_to"] = r.EffectiveTo
			item["rate_source_status"] = r.Status
			if r.EffectiveTo != nil {
				et, err := time.Parse(dayLayout, *r.EffectiveTo)
				if err == nil {
					item["rate_carried_forward"] = !bt.Before(et)
				} else {
					item["rate_carried_forward"] = nil
				}
			} else {
				item["rate_carried_forward"] = nil
			}
		} else {
			item["usd_per_kwh"] = nil
			item["electricity_observation_id"] = nil
			item["rate_effective_date"] = nil
			item["rate_effective_to"] = nil
			item["rate_source_status"] = "unavailable"
			item["rate_carried_forward"] = nil
		}
		item["electricity_observations"] = formatElectricityObs(ref.rates)
		item["efficiency_observations"] = formatEfficiencyObs(ref.efficiencies)
		out = append(out, item)
	}
	return out
}

func formatElectricityObs(rates []sourceRecord) []map[string]any {
	out := make([]map[string]any, 0, len(rates))
	for _, r := range rates {
		out = append(out, map[string]any{
			"id":                r.ID,
			"effective_date":    r.EffectiveFrom,
			"effective_to":      r.EffectiveTo,
			"first_verified_at": r.FirstVerifiedAt.UTC().Format(time.RFC3339),
			"last_verified_at":  r.LastVerifiedAt.UTC().Format(time.RFC3339),
			"source_url":        r.SourceURL,
			"decimal_value":     r.Value,
			"status":            r.Status,
		})
	}
	return out
}

func formatEfficiencyObs(effs []sourceRecord) []map[string]any {
	out := make([]map[string]any, 0, len(effs))
	for _, e := range effs {
		var exact any
		if e.Numerator != "" && e.Denominator != "" {
			exact = map[string]string{"numerator": e.Numerator, "denominator": e.Denominator}
		}
		out = append(out, map[string]any{
			"id":                e.ID,
			"effective_date":    e.EffectiveFrom,
			"effective_to":      e.EffectiveTo,
			"first_verified_at": e.FirstVerifiedAt.UTC().Format(time.RFC3339),
			"last_verified_at":  e.LastVerifiedAt.UTC().Format(time.RFC3339),
			"source_url":        e.SourceURL,
			"decimal_value":     e.Value,
			"exact_ratio":       exact,
			"status":            e.Status,
		})
	}
	return out
}

// recentHashrate estimates the hashrate now: the work of the last day's blocks
// over the time they took, up to now, so the estimate falls while no block
// arrives. Mirrors recentHashrate in src/oracle.ts.
func recentHashrate(blocksAsc []oracleBlockMetric, now int64) any {
	var chain chainWindow
	for _, b := range blocksAsc[max(0, len(blocksAsc)-oracleMaxWindow):] {
		chain.add(b)
	}
	return chain.hashrate(now)
}

// chainWindow holds the last oracleMaxWindow blocks of a chain read in height
// order, so reading a year of blocks takes no more memory than a day.
type chainWindow struct {
	times [oracleMaxWindow]int64
	works [oracleMaxWindow]big.Int // the work of all blocks up to and including each one
	count int
	facts targetMath // of the last block
}

func (c *chainWindow) add(b oracleBlockMetric) {
	i := c.count % oracleMaxWindow
	c.times[i] = b.time
	c.facts.set(b.bits)
	c.works[i].Add(&c.works[(i+oracleMaxWindow-1)%oracleMaxWindow], &c.facts.work)
	c.count++
}

// hashrate is recentHashrate as of the last block. It counts from the last block
// at least a day old in the window, and always covers at least one block.
func (c *chainWindow) hashrate(now int64) any {
	if c.count < 2 {
		return nil
	}
	last := c.count - 1
	end := max(now, c.times[last%oracleMaxWindow])
	start := last - 1
	for start > max(0, c.count-oracleMaxWindow) && c.times[start%oracleMaxWindow] > end-86400 {
		start--
	}
	span := end - c.times[start%oracleMaxWindow]
	if span <= 0 {
		return nil
	}
	work := new(big.Int).Sub(&c.works[last%oracleMaxWindow], &c.works[start%oracleMaxWindow])
	work.Add(work.Lsh(work, 1), big.NewInt(span))
	return work.Quo(work, big.NewInt(2*span)).String()
}

// historicHashrate is the last block's hashrate at its own time. Without the
// whole day before it a block has none: the first block or two of a chain would
// otherwise draw a spike.
func (c *chainWindow) historicHashrate() any {
	at := c.times[(c.count-1)%oracleMaxWindow]
	if c.count < oracleMaxWindow && c.times[0] > at-86400 {
		return nil
	}
	return c.hashrate(at)
}

// maxBlockPoints is the most points a block series has. A day at the target
// block interval has this many blocks, so it shows each one.
const maxBlockPoints = 720

// blockPoint is a run of consecutive blocks, placed at the time of its last one.
type blockPoint struct {
	Time          string `json:"time"`
	FromHeight    string `json:"from_height"`
	ThroughHeight string `json:"through_height"`
	BlockCount    string `json:"block_count"`
	Difficulty    any    `json:"avg_difficulty"`
	Hashrate      any    `json:"hashrate_hs"`
	Interval      any    `json:"avg_block_interval_secs"`
	blockIssuance
}

// blockIssuance is the mean per block of what a point's blocks created and paid
// out, in whole atoms rounded down: the block's own amounts when it covers one.
// Only durable statistics know them. See readBlockIssuance.
type blockIssuance struct {
	IssuanceAtoms *string `json:"avg_issuance_atoms"`
	MinerAtoms    *string `json:"avg_miner_atoms"`
	TreasuryAtoms *string `json:"avg_treasury_atoms"`
}

// blockSeries builds the points of the blocks low to high, from blocks added in
// height order. Each point is one block, or the same number of consecutive
// blocks when there are more than maxBlockPoints. Runs count back from high, so
// only the oldest can be shorter. Hashrate is recentHashrate as of the point's
// block, once there is a day of blocks to measure. Blocks added before low only
// supply that day and the previous timestamp. A point outside [from, to) is left
// out. Mirrors blockPoints in src/oracle.ts.
type blockSeries struct {
	from, to   int64
	low, high  uint64
	chain      chainWindow
	points     []blockPoint
	since      int64 // when the run's intervals start
	intervals  int64
	count      uint64
	difficulty big.Int
}

// run is how many blocks a point covers.
func (s *blockSeries) run() uint64 {
	return (s.high - s.low + maxBlockPoints) / maxBlockPoints
}

func (s *blockSeries) add(b oracleBlockMetric) {
	first := s.chain.count == 0
	s.chain.add(b)
	if first || b.height < s.low {
		s.since = b.time
	}
	if b.height < s.low {
		return
	}
	if !first {
		s.intervals++
	}
	s.count++
	s.difficulty.Add(&s.difficulty, &s.chain.facts.difficulty)
	if (s.high-b.height)%s.run() != 0 {
		return
	}
	if b.time >= s.from && b.time < s.to {
		p := blockPoint{
			Time:          strconv.FormatInt(b.time, 10),
			FromHeight:    strconv.FormatUint(b.height-s.count+1, 10),
			ThroughHeight: strconv.FormatUint(b.height, 10),
			BlockCount:    strconv.FormatUint(s.count, 10),
			Difficulty:    decimalTextRat(new(big.Rat).SetFrac(&s.difficulty, new(big.Int).Mul(new(big.Int).SetUint64(s.count), big.NewInt(difficultyScale))), 24),
			Hashrate:      s.chain.historicHashrate(),
		}
		// Timestamps can go backwards, so an interval can be negative.
		if s.intervals > 0 {
			elapsed := big.NewRat(b.time-s.since, s.intervals)
			sign := ""
			if elapsed.Sign() < 0 {
				sign = "-"
			}
			p.Interval = sign + decimalTextRat(elapsed.Abs(elapsed), 24)
		}
		s.points = append(s.points, p)
	}
	s.since, s.intervals, s.count = b.time, 0, 0
	s.difficulty.SetInt64(0)
}

func observedUnix(observedAt string, fallback int64) int64 {
	if at, err := time.Parse(time.RFC3339Nano, observedAt); err == nil {
		return at.Unix()
	}
	return fallback
}

func computeNetworkStatsData(blocksAsc []oracleBlockMetric, windowBlocks int, observedAt string) map[string]any {
	start := 0
	if len(blocksAsc) > windowBlocks {
		start = len(blocksAsc) - windowBlocks
	}
	slice := blocksAsc[start:]
	tip := slice[len(slice)-1]

	var nonCoinbaseTx uint64
	for _, b := range slice {
		nonCoinbaseTx += b.nonCoinbaseTxCount
	}
	var avgInterval any
	if len(slice) >= 2 {
		if span := tip.time - slice[0].time; span > 0 {
			avgInterval = fmt.Sprintf("%.2f", float64(span)/float64(len(slice)-1))
		}
	}
	hashrate := recentHashrate(blocksAsc, observedUnix(observedAt, tip.time))
	diffStr := "0"
	if target, err := compactTarget(tip.bits); err == nil {
		diffOne, _ := compactTarget(0x1d00ffff)
		diffStr = decimalTextRat(new(big.Rat).SetFrac(diffOne, target), 24)
	}
	var cbPayout any
	if tip.height > 0 && tip.grossNativeCoinbasePayout != nil {
		cbPayout = tip.grossNativeCoinbasePayout.String()
	}

	return map[string]any{
		"observed_at":             observedAt,
		"window_blocks":           strconv.Itoa(len(slice)),
		"difficulty":              diffStr,
		"hashrate_hs":             hashrate,
		"avg_block_interval_secs": avgInterval,
		"supply": map[string]any{
			"circulating_atoms":        nil,
			"cumulative_burned_atoms":  nil,
			"gross_issuance_atoms":     nil,
			"annualized_inflation_pct": nil,
		},
		"rewards": map[string]any{
			"total_subsidy_atoms":   nil,
			"miner_atoms":           nil,
			"staker_atoms":          nil,
			"treasury_atoms":        nil,
			"net_issuance_atoms":    nil,
			"burned_fees_atoms":     nil,
			"coinbase_payout_atoms": cbPayout,
		},
		"activity": map[string]any{
			"non_coinbase_tx_count": strconv.FormatUint(nonCoinbaseTx, 10),
		},
		"mempool":     nil,
		"mining_pool": nil,
	}
}

func computePriceSnapshotData(blocksAsc []oracleBlockMetric, windowBlocks int, observedAt string, basis rewardBasis, elecSched, effSched []sourceRecord) map[string]any {
	start := 0
	if len(blocksAsc) > windowBlocks {
		start = len(blocksAsc) - windowBlocks
	}
	slice := blocksAsc[start:]
	tip := slice[len(slice)-1]

	groups := make([]workGroup, 0, len(slice))
	totalWork := big.NewInt(0)
	pricedWork := big.NewInt(0)
	workKnown := 0
	payoutKnown := 0
	for _, b := range slice {
		w, _, _ := targetFacts(b.bits)
		if w != nil {
			totalWork.Add(totalWork, w)
		}
		if basis.usesPayout() && b.height == 0 {
			continue
		}
		var payout *big.Int
		if basis.usesPayout() {
			payout = b.grossNativeCoinbasePayout
		}
		if w != nil && w.Sign() > 0 {
			workKnown++
			pricedWork.Add(pricedWork, w)
		}
		if payout != nil {
			payoutKnown++
		}
		groups = append(groups, workGroup{time: b.time, work: w, payout: payout})
	}
	ref := computeOracleReference(groups, basis, elecSched, effSched)
	priceCount := big.NewInt(int64(len(groups)))
	avgExpected := "0"
	if priceCount.Sign() > 0 {
		avgExpected = new(big.Int).Quo(pricedWork, priceCount).String()
	}
	var kwhPerBlock any
	if ref.energy != nil && priceCount.Sign() > 0 {
		kwhPerBlock = decimalTextRat(new(big.Rat).Quo(ref.energy, new(big.Rat).SetInt(priceCount)), 24)
	}
	var effProfile any = "unavailable"
	var effVal any
	if len(ref.efficiencies) == 1 {
		effProfile = ref.efficiencies[0].Hardware
		effVal = ref.efficiencies[0].Value
	} else if len(ref.efficiencies) > 1 {
		effProfile = "multiple"
	}
	var usdPerKwh, rateSource, rateEffDate, rateEffTo, rateCarried any
	if len(ref.rates) == 1 {
		r := ref.rates[0]
		usdPerKwh = r.Value
		rateSource = r.SeriesID
		rateEffDate = r.EffectiveFrom
		rateEffTo = r.EffectiveTo
		if r.EffectiveTo != nil {
			if et, err := time.Parse(dayLayout, *r.EffectiveTo); err == nil {
				rateCarried = tip.time >= et.Unix()
			}
		}
	}

	var expectedWorkSum any
	if workKnown == len(groups) {
		expectedWorkSum = pricedWork.String()
	}
	var matchingReward any
	if ref.payout != nil {
		matchingReward = ref.payout.String()
	}

	res := map[string]any{
		"asset":               "XPI",
		"kind":                "energy_spend_reference",
		"methodology_version": oracleMethodologyVersion,
		"observed_at":         observedAt,
		"window_blocks":       strconv.Itoa(len(slice)),
		"calculation_coverage": map[string]any{
			"from_height":              strconv.FormatUint(slice[0].height, 10),
			"through_height":           strconv.FormatUint(tip.height, 10),
			"priced_blocks":            strconv.Itoa(len(groups)),
			"work_known_blocks":        strconv.Itoa(workKnown),
			"payout_known_blocks":      strconv.Itoa(payoutKnown),
			"hardware_input_blocks":    strconv.Itoa(ref.hardwareKnown),
			"electricity_input_blocks": strconv.Itoa(ref.electricityKnown),
			"expected_work_sum":        expectedWorkSum,
			"matching_reward_atoms":    matchingReward,
			"complete_assumptions":     ref.hardwareKnown == len(groups) && ref.electricityKnown == len(groups) && len(groups) > 0,
		},
		"calculation_inputs":        ref.contributions,
		"avu_per_xpi":               ref.avu,
		"usd_per_xpi":               ref.usd,
		"kwh_per_block":             kwhPerBlock,
		"expected_hashes_per_block": avgExpected,
		"hashrate_hs":               recentHashrate(blocksAsc, observedUnix(observedAt, tip.time)),
		"avg_miner_reward_atoms":    nil,
		"assumptions": map[string]any{
			"algorithm":                "BLAKE3",
			"hardware_profile":         effProfile,
			"efficiency_j_per_gh":      effVal,
			"usd_per_kwh":              usdPerKwh,
			"rate_source":              rateSource,
			"rate_effective_date":      rateEffDate,
			"rate_effective_to":        rateEffTo,
			"rate_carried_forward":     rateCarried,
			"efficiency_observations":  formatEfficiencyObs(ref.efficiencies),
			"electricity_observations": formatElectricityObs(ref.rates),
		},
	}
	basis.describe(res["assumptions"].(map[string]any))
	if basis.usesPayout() {
		gross := big.NewInt(0)
		for _, g := range groups {
			if g.payout == nil {
				gross = nil
				break
			}
			gross.Add(gross, g.payout)
		}
		if gross != nil && priceCount.Sign() > 0 {
			res["avg_coinbase_payout_atoms"] = new(big.Int).Quo(gross, priceCount).String()
		} else {
			res["avg_coinbase_payout_atoms"] = nil
		}
	}
	return res
}

func qualifyOracleSnapshot(data map[string]any, testnet bool, basis rewardBasis, ds oracleDataset, now time.Time) map[string]any {
	assump, _ := data["assumptions"].(map[string]any)
	rateObs, _ := assump["electricity_observations"].([]map[string]any)
	effObs, _ := assump["efficiency_observations"].([]map[string]any)

	elecStatus := "unavailable"
	if len(rateObs) > 0 {
		withinAge := true
		for _, ro := range rateObs {
			id, _ := ro["id"].(string)
			var found *sourceRecord
			for i := range ds.electricity {
				if ds.electricity[i].ID == id {
					found = &ds.electricity[i]
					break
				}
			}
			if found == nil || found.EffectiveTo == nil {
				withinAge = false
				break
			}
			end, err := time.Parse(dayLayout, *found.EffectiveTo)
			if err != nil || now.Sub(end) > 100*24*time.Hour ||
				found.LastVerifiedAt.After(now) || now.Sub(found.LastVerifiedAt) > 14*24*time.Hour {
				withinAge = false
				break
			}
		}
		healthCurrent := ds.origin == "bundled" || ds.origin == "test"
		if ds.origin == "persistent" {
			if h, ok := ds.health["electricity"].(sourceHealth); ok {
				healthCurrent = h.Fresh && (h.Status == "current" || h.Status == "baseline")
			}
		}
		if withinAge && healthCurrent {
			elecStatus = "current"
		} else {
			elecStatus = "stale"
		}
	}

	assumpStatus := "unavailable"
	hwFreshness := "unavailable"
	if len(effObs) > 0 {
		allMeasured := true
		for _, eo := range effObs {
			if eo["status"] != "measured" {
				allMeasured = false
				break
			}
		}
		if allMeasured {
			assumpStatus = "measured"
			hwFreshness = "current"
		} else {
			assumpStatus = "model"
			hwFreshness = "model"
		}
	}

	netName := "other"
	if testnet {
		netName = "testnet"
	}
	avu, _ := data["avu_per_xpi"].(*string)
	usd, _ := data["usd_per_xpi"].(*string)
	refEligible := basis.usesPayout() && elecStatus == "current" && (hwFreshness == "current" || hwFreshness == "model") && avu != nil && usd != nil

	return map[string]any{
		"network":             netName,
		"chain":               "qualified",
		"commercial_eligible": false,
		"assumptions":         assumpStatus,
		"electricity":         elecStatus,
		"hardware_freshness":  hwFreshness,
		"source_origin":       ds.origin,
		"reference_eligible":  refEligible,
		"strict_eligible":     false,
	}
}

func computeRecentHistoryItems(blocksAsc []oracleBlockMetric, route, interval string, basis rewardBasis, elecSched, effSched []sourceRecord) ([]any, map[string]any) {
	step := int64(86400)
	if interval != "1d" {
		step = 3600
	}
	buckets := make(map[int64][]oracleBlockMetric)
	hashrates := make(map[int64]any) // as of each bucket's last block
	var chain chainWindow
	keys := []int64{}
	for _, b := range blocksAsc {
		bs := (b.time / step) * step
		if _, ok := buckets[bs]; !ok {
			keys = append(keys, bs)
		}
		buckets[bs] = append(buckets[bs], b)
		chain.add(b)
		hashrates[bs] = chain.historicHashrate()
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	items := make([]any, 0, len(keys))
	for _, bs := range keys {
		list := buckets[bs]
		bStart := time.Unix(bs, 0).UTC().Format(economicLayout)
		if route == "/stats/history" {
			snap := computeNetworkStatsData(list, len(list), time.Unix(list[len(list)-1].time, 0).UTC().Format(economicLayout))
			act, _ := snap["activity"].(map[string]any)
			item := map[string]any{
				"bucket_start":            bStart,
				"provisional":             true,
				"from_height":             strconv.FormatUint(list[0].height, 10),
				"through_height":          strconv.FormatUint(list[len(list)-1].height, 10),
				"block_count":             strconv.Itoa(len(list)),
				"avg_difficulty":          snap["difficulty"],
				"hashrate_hs":             hashrates[bs],
				"avg_block_interval_secs": snap["avg_block_interval_secs"],
				"non_coinbase_tx_count":   act["non_coinbase_tx_count"],
			}
			(*bucketSupply)(nil).addTo(item)
			items = append(items, item)
		} else {
			snap := computePriceSnapshotData(list, len(list), time.Unix(list[len(list)-1].time, 0).UTC().Format(economicLayout), basis, elecSched, effSched)
			assump, _ := snap["assumptions"].(map[string]any)
			items = append(items, map[string]any{
				"bucket_start":             bStart,
				"provisional":              true,
				"from_height":              strconv.FormatUint(list[0].height, 10),
				"through_height":           strconv.FormatUint(list[len(list)-1].height, 10),
				"block_count":              strconv.Itoa(len(list)),
				"calculation_coverage":     snap["calculation_coverage"],
				"calculation_inputs":       snap["calculation_inputs"],
				"avu_per_xpi":              snap["avu_per_xpi"],
				"usd_per_xpi":              snap["usd_per_xpi"],
				"hashrate_hs":              hashrates[bs],
				"avg_miner_reward_atoms":   nil,
				"efficiency_j_per_gh":      assump["efficiency_j_per_gh"],
				"usd_per_kwh":              assump["usd_per_kwh"],
				"rate_effective_date":      assump["rate_effective_date"],
				"rate_effective_to":        assump["rate_effective_to"],
				"rate_carried_forward":     assump["rate_carried_forward"],
				"electricity_observations": assump["electricity_observations"],
				"efficiency_observations":  assump["efficiency_observations"],
			})
		}
	}
	if interval == intervalBlock && len(blocksAsc) > 0 {
		items = items[:0]
		series := blockSeries{to: math.MaxInt64, low: blocksAsc[0].height, high: blocksAsc[len(blocksAsc)-1].height}
		for _, b := range blocksAsc {
			series.add(b)
		}
		for _, p := range series.points {
			items = append(items, p)
		}
	}
	var fromCov, toCov, fromH, throughH any
	if len(keys) > 0 {
		fromCov = time.Unix(keys[0], 0).UTC().Format(economicLayout)
		toCov = time.Unix(keys[len(keys)-1]+step, 0).UTC().Format(economicLayout)
	}
	if len(blocksAsc) > 0 {
		fromH = strconv.FormatUint(blocksAsc[0].height, 10)
		throughH = strconv.FormatUint(blocksAsc[len(blocksAsc)-1].height, 10)
	}
	cov := map[string]any{
		"scope":          "recent_window",
		"from":           fromCov,
		"to":             toCov,
		"complete":       false,
		"reason":         "Only a bounded recent canonical block window; not durable date-range history.",
		"from_height":    fromH,
		"through_height": throughH,
	}
	return items, cov
}
