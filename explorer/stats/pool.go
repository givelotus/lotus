package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"sync"
	"time"
)

// The mining pool built into the node publishes its totals at /pool/stats.
// POOL_ORIGIN names the node this Explorer reads them from (per network under
// EXPLORER_NETWORKS: MAINNET_POOL_ORIGIN, ...). The page reads them through
// GET /api/v1/explorer/pool, so the browser stays on this origin. Health and
// readiness never read the pool.

const (
	poolStatsPath      = "/pool/stats"
	poolRoute          = "/pool"
	poolReadDeadline   = 3 * time.Second
	poolCacheFor       = 10 * time.Second
	poolResponseLimit  = 64 << 10
	maxPoolFeeBps      = 10000
	maxPoolHashrateHps = 1e30
)

var poolAddressPattern = regexp.MustCompile(`^[a-z]{1,16}1[02-9ac-hj-np-z]{8,120}$`)

// poolStats is what the page shows: counts are decimal strings, as elsewhere
// in the Explorer API. Disabled pools carry only Host and Enabled.
type poolStats struct {
	Host             string `json:"host"`
	Enabled          bool   `json:"enabled"`
	ObservedAt       string `json:"observed_at"`
	ActiveWorkers    string `json:"active_workers,omitempty"`
	PoolHashrate     string `json:"pool_hashrate,omitempty"`
	BlocksFound      string `json:"blocks_found,omitempty"`
	AcceptedShares   string `json:"accepted_shares,omitempty"`
	RejectedShares   string `json:"rejected_shares,omitempty"`
	FeeBps           string `json:"fee_bps,omitempty"`
	UnpaidRecipients string `json:"unpaid_recipients,omitempty"`
	PoolAddress      string `json:"pool_address,omitempty"`
}

type poolReader struct {
	origin *url.URL
	client *http.Client
	now    func() time.Time

	mu     sync.Mutex
	cached *poolStats
	at     time.Time
}

func newPoolReader(origin *url.URL) *poolReader {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &poolReader{
		origin: origin,
		client: &http.Client{
			Transport:     transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirects are disabled") },
		},
		now: time.Now,
	}
}

// read returns the pool's totals, reusing a reading younger than poolCacheFor
// so many open pages make one request to the node.
func (p *poolReader) read(ctx context.Context) (*poolStats, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.cached != nil && p.now().Sub(p.at) < poolCacheFor {
		return p.cached, nil
	}
	ctx, cancel := context.WithTimeout(ctx, poolReadDeadline)
	defer cancel()
	stats, err := p.fetch(ctx)
	if err != nil {
		return nil, err
	}
	p.cached, p.at = stats, p.now()
	return stats, nil
}

func (p *poolReader) fetch(ctx context.Context) (*poolStats, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.origin.String()+poolStatsPath, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, poolResponseLimit+1))
	if err != nil {
		return nil, err
	}
	if len(body) > poolResponseLimit {
		return nil, errors.New("pool response too large")
	}
	stats := &poolStats{Host: p.origin.Host, ObservedAt: p.now().UTC().Format(time.RFC3339)}
	if resp.StatusCode == http.StatusServiceUnavailable {
		// The node answers 503 {"code":"disabled"} when its pool is switched off.
		var reply struct {
			Code string `json:"code"`
		}
		if json.Unmarshal(body, &reply) == nil && reply.Code == "disabled" {
			return stats, nil
		}
		return nil, errors.New("pool unavailable")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("pool answered HTTP " + strconv.Itoa(resp.StatusCode))
	}
	var raw struct {
		Enabled          *bool    `json:"enabled"`
		ActiveWorkers    *uint64  `json:"active_workers"`
		PoolHashrate     *float64 `json:"pool_hashrate"`
		BlocksFound      *uint64  `json:"blocks_found"`
		AcceptedShares   *uint64  `json:"total_accepted_shares"`
		RejectedShares   *uint64  `json:"total_rejected_shares"`
		FeeBps           *uint64  `json:"operator_fee_bps"`
		UnpaidRecipients *uint64  `json:"unpaid_recipients"`
		PoolAddress      *string  `json:"pool_address"`
	}
	if err := json.Unmarshal(body, &raw); err != nil || raw.Enabled == nil {
		return nil, errors.New("pool sent invalid statistics")
	}
	if !*raw.Enabled {
		return stats, nil
	}
	if raw.ActiveWorkers == nil || raw.PoolHashrate == nil || raw.BlocksFound == nil ||
		raw.AcceptedShares == nil || raw.RejectedShares == nil || raw.FeeBps == nil ||
		raw.UnpaidRecipients == nil || raw.PoolAddress == nil ||
		math.IsNaN(*raw.PoolHashrate) || *raw.PoolHashrate < 0 || *raw.PoolHashrate > maxPoolHashrateHps ||
		*raw.FeeBps > maxPoolFeeBps || !poolAddressPattern.MatchString(*raw.PoolAddress) {
		return nil, errors.New("pool sent invalid statistics")
	}
	u := func(n *uint64) string { return strconv.FormatUint(*n, 10) }
	stats.Enabled = true
	stats.ActiveWorkers = u(raw.ActiveWorkers)
	stats.PoolHashrate = strconv.FormatFloat(math.Round(*raw.PoolHashrate), 'f', 0, 64)
	stats.BlocksFound = u(raw.BlocksFound)
	stats.AcceptedShares = u(raw.AcceptedShares)
	stats.RejectedShares = u(raw.RejectedShares)
	stats.FeeBps = u(raw.FeeBps)
	stats.UnpaidRecipients = u(raw.UnpaidRecipients)
	stats.PoolAddress = *raw.PoolAddress
	return stats, nil
}

func (s *explorerServer) handlePool(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if s.pool == nil {
		writeErrorJSON(w, http.StatusNotFound, "pool_not_configured", "No mining pool is configured")
		return
	}
	stats, err := s.pool.read(r.Context())
	if err != nil {
		writeUnavailableJSON(w, "Mining pool is unreachable", "pool_unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_ = json.NewEncoder(w).Encode(map[string]any{"api_version": "1", "data": stats})
	}
}
