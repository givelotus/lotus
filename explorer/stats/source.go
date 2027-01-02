package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/proto"
)

const (
	maxBody  = 262144
	pageSize = 100
	zeroHash = "0000000000000000000000000000000000000000000000000000000000000000"
)

var (
	hashPattern    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	profilePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	digits         = regexp.MustCompile(`^(0|[1-9][0-9]*)$`)
	errIdentity    = errors.New("source identity mismatch")
	errStalePin    = errors.New("source pin expired or changed")
	errBudget      = errors.New("fork exceeds reconciliation budget")
	errSourceBusy  = errors.New("native source HTTP 503")
)

type binding struct {
	ChainID      string `json:"chain_id"`
	Genesis      string `json:"genesis"`
	IndexProfile string `json:"profile_id"`
}

type identity struct {
	Profile  string  `json:"profile"`
	Binding  binding `json:"binding"`
	BlockOne string  `json:"block_one"`
}

func (id identity) valid() bool {
	return profilePattern.MatchString(id.Profile) && hashPattern.MatchString(id.Binding.ChainID) &&
		hashPattern.MatchString(id.Binding.Genesis) && hashPattern.MatchString(id.Binding.IndexProfile) &&
		hashPattern.MatchString(id.BlockOne) && id.BlockOne != zeroHash
}

// checkpointHeight is the height of the block that pins this chain. Mainnet
// is pinned to its genesis block, so BlockOne holds the genesis and a replaced
// block 1 is an ordinary reorganisation. Every other network is pinned to
// block 1. Only registryProfile.pinsGenesis decides which networks may carry
// the genesis here.
func (id identity) checkpointHeight() int64 {
	if id.BlockOne == id.Binding.Genesis {
		return 0
	}
	return 1
}

type anchor struct {
	Hash   string `json:"block_id"`
	Height string `json:"height"`
}

type coverage struct {
	From     string `json:"from_height"`
	Through  string `json:"through_height"`
	Complete bool   `json:"complete"`
	Scope    string `json:"scope"`
}

func (c coverage) covers(height string) bool {
	return c.Complete && c.From == "0" && c.Through == height && c.Scope == "canonical_confirmed"
}

type snapshot struct {
	binding
	Tip        string `json:"tip"`
	Height     string `json:"height"`
	Epoch      string `json:"service_epoch"`
	Generation string `json:"generation"`
}

type block struct {
	height, timestamp, txs int64
	hash, parent           string
}

type source struct {
	base      *url.URL
	http      *http.Client
	id        identity
	hashOrder string
}

func (s source) nodeHashOrder() string {
	if s.hashOrder != "" {
		return s.hashOrder
	}
	return defaultNodeHashOrder
}

func (s source) urlHash(digestHex string) string {
	return convertNodeHash(digestHex, s.nodeHashOrder())
}

type observation struct {
	snapshot snapshot
	token    string
	height   int64
	economic bool
}

func unsigned(value string, max uint64) (int64, bool) {
	n, err := strconv.ParseUint(value, 10, 64)
	return int64(n), err == nil && n <= max && digits.MatchString(value)
}

func pbHash(b []byte) (string, bool) {
	if len(b) != 32 {
		return "", false
	}
	return hex.EncodeToString(b), true
}

func pbEpoch(b []byte) (string, bool) {
	if len(b) == 0 || len(b) > 1024 {
		return "", false
	}
	return hex.EncodeToString(b), true
}

func pbBinding(b *chronikpb.LotusBinding) (binding, bool) {
	if b == nil {
		return binding{}, false
	}
	chainID, ok1 := pbHash(b.GetChainId())
	genesis, ok2 := pbHash(b.GetGenesis())
	profileID, ok3 := pbHash(b.GetProfileId())
	if !ok1 || !ok2 || !ok3 {
		return binding{}, false
	}
	return binding{ChainID: chainID, Genesis: genesis, IndexProfile: profileID}, true
}

func pbAnchor(a *chronikpb.LotusAnchor) (anchor, bool) {
	if a == nil {
		return anchor{}, false
	}
	hash, ok := pbHash(a.GetBlockId())
	if !ok {
		return anchor{}, false
	}
	return anchor{Hash: hash, Height: strconv.FormatUint(a.GetHeight(), 10)}, true
}

func pbCoverage(c *chronikpb.LotusCoverage) (coverage, bool) {
	if c == nil {
		return coverage{}, false
	}
	return coverage{
		From:     strconv.FormatUint(c.GetFromHeight(), 10),
		Through:  strconv.FormatUint(c.GetThroughHeight(), 10),
		Complete: c.GetComplete(),
		Scope:    c.GetScope(),
	}, true
}

func pbSnapshot(sn *chronikpb.LotusSnapshot) (snapshot, bool) {
	if sn == nil {
		return snapshot{}, false
	}
	chainID, ok1 := pbHash(sn.GetChainId())
	genesis, ok2 := pbHash(sn.GetGenesis())
	profileID, ok3 := pbHash(sn.GetProfileId())
	tip, ok4 := pbHash(sn.GetTip())
	epoch, ok5 := pbEpoch(sn.GetServiceEpoch())
	if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 {
		return snapshot{}, false
	}
	return snapshot{
		binding:    binding{ChainID: chainID, Genesis: genesis, IndexProfile: profileID},
		Tip:        tip,
		Height:     strconv.FormatUint(sn.GetHeight(), 10),
		Epoch:      epoch,
		Generation: strconv.FormatUint(sn.GetGeneration(), 10),
	}, true
}

func (s source) get(ctx context.Context, route string, query url.Values, out proto.Message) error {
	return s.read(ctx, s.http, route, query, func(body io.Reader) error {
		raw, err := io.ReadAll(io.LimitReader(body, maxBody+1))
		if err != nil || len(raw) > maxBody {
			return errors.New("incomplete or oversized")
		}
		return proto.Unmarshal(raw, out)
	})
}

// read hands the body of a successful answer to decode.
func (s source) read(ctx context.Context, client *http.Client, route string, query url.Values, decode func(io.Reader) error) error {
	return retryWhileBusy(ctx, func() error { return s.readOnce(ctx, client, route, query, decode) })
}

// retryWhileBusy repeats a read the node refused with errSourceBusy. The node
// serves pinned reads one client at a time, so a collision with another reader
// is brief; every other answer, a stale pin included, is returned as it is.
func retryWhileBusy(ctx context.Context, read func() error) error {
	for retry := 0; ; retry++ {
		err := read()
		if !errors.Is(err, errSourceBusy) || retry == 3 {
			return err
		}
		timer := time.NewTimer(time.Duration(50<<retry) * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

func (s source) readOnce(ctx context.Context, client *http.Client, route string, query url.Values, decode func(io.Reader) error) error {
	u := s.base.ResolveReference(&url.URL{Path: route, RawQuery: query.Encode()})
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/x-protobuf")
	res, err := client.Do(req)
	if err != nil {
		// Transport errors can include a full URL with an opaque source token.
		return errors.New("source request failed")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusConflict:
		return errStalePin
	case http.StatusServiceUnavailable:
		return errSourceBusy
	case http.StatusOK:
	default:
		return fmt.Errorf("source %s returned HTTP %d", route, res.StatusCode)
	}
	if err := decode(res.Body); err != nil {
		return fmt.Errorf("source %s returned an unreadable response: %w", route, err)
	}
	return nil
}

func (s source) open(ctx context.Context) (observation, error) {
	var status chronikpb.LotusStatusResponse
	if err := s.get(ctx, "/status", nil, &status); err != nil {
		return observation{}, err
	}
	b, bOK := pbBinding(status.GetBinding())
	if !bOK || b != s.id.Binding {
		return observation{}, errIdentity
	}
	indexed, idxOK := pbAnchor(status.GetIndexedAnchor())
	authority, authOK := pbAnchor(status.GetAuthoritativeAnchor())
	cov, covOK := pbCoverage(status.GetCoverage())
	epoch, epochOK := pbEpoch(status.GetServiceEpoch())
	caps := status.GetCapabilities()
	heightVal := status.GetIndexedAnchor().GetHeight()
	if !status.GetReady() || status.GetReason() != "ready" || caps == nil || !caps.GetBlocks() ||
		!idxOK || !authOK || indexed != authority || !covOK || !cov.covers(indexed.Height) ||
		heightVal > math.MaxInt64-1 || int64(heightVal) < s.id.checkpointHeight() || status.Generation == nil || !epochOK {
		return observation{}, errors.New("source lacks a ready observation covering its checkpoint block")
	}
	obs := observation{
		snapshot: snapshot{
			binding:    s.id.Binding,
			Tip:        indexed.Hash,
			Height:     indexed.Height,
			Epoch:      epoch,
			Generation: strconv.FormatUint(status.GetGeneration(), 10),
		},
		height:   int64(heightVal),
		economic: caps.GetTransactions() && caps.GetOutputs(),
	}
	// The page runs from the checkpoint down to the genesis, and page verifies
	// that each block is the parent of the one above it.
	top := s.id.checkpointHeight()
	checkpoint, token, err := s.page(ctx, obs, top, int(top)+1)
	if err != nil {
		return observation{}, err
	}
	if checkpoint[0].hash != s.id.BlockOne || checkpoint[top].hash != s.id.Binding.Genesis {
		return observation{}, errIdentity
	}
	obs.token = token
	return obs, nil
}

// page reads a known inclusive top height and exact number of descending records.
func (s source) page(ctx context.Context, obs observation, top int64, size int) ([]block, string, error) {
	query := url.Values{
		"before_height": {strconv.FormatInt(top+1, 10)},
		"page_size":     {strconv.Itoa(size)},
	}
	if obs.token != "" {
		query.Set("snapshot_token", obs.token)
	}
	var page chronikpb.LotusBlocksResponse
	if err := s.get(ctx, "/explorer/blocks", query, &page); err != nil {
		return nil, "", err
	}
	snap, snapOK := pbSnapshot(page.GetSnapshot())
	if !snapOK || snap.binding != s.id.Binding {
		return nil, "", errIdentity
	}
	if snap != obs.snapshot || (obs.token != "" && page.GetSnapshotToken() != obs.token) {
		return nil, "", errStalePin
	}
	cov, covOK := pbCoverage(page.GetCoverage())
	token := page.GetSnapshotToken()
	if !covOK || !cov.covers(obs.snapshot.Height) ||
		token == "" || len(token) > 2048 || len(page.GetItems()) != size {
		return nil, "", errors.New("invalid or incomplete source page")
	}
	exhausted := top-int64(size)+1 == 0
	if page.GetExhausted() != exhausted || (exhausted && page.GetNextCursor() != "") {
		return nil, "", errors.New("contradictory source page exhaustion")
	}
	if !exhausted {
		next := page.GetNextCursor()
		if strings.TrimSpace(next) == "" || len(next) > 2048 {
			return nil, "", errors.New("missing source page continuation")
		}
	}
	blocks := make([]block, 0, size)
	for i, item := range page.GetItems() {
		itemHash, hashOK := pbHash(item.GetBlockId())
		parentHash, parentOK := pbHash(item.GetPrevId())
		h := item.GetHeight()
		ts := item.GetTime()
		txs := item.GetTxCount()
		if !hashOK || !parentOK || h > math.MaxInt64-1 || int64(h) != top-int64(i) ||
			ts > (1<<48-1) || txs == 0 || item.GetStatus() != "confirmed" ||
			itemHash == zeroHash ||
			(h > 0 && parentHash == zeroHash) ||
			(int64(h) == obs.height && itemHash != obs.snapshot.Tip) ||
			(h == 0 && (itemHash != s.id.Binding.Genesis || parentHash != zeroHash)) ||
			(i > 0 && blocks[i-1].parent != itemHash) {
			return nil, "", errors.New("source block violates identity, order or ancestry")
		}
		blocks = append(blocks, block{int64(h), int64(ts), int64(txs), itemHash, parentHash})
	}
	return blocks, token, nil
}
