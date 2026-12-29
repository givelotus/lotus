package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/proto"
)

const (
	defaultNativeGateMaxWaiting = 64
	proxyMaxRequestBodyBytes    = 32768
	proxyMaxResponseBytes       = 262144
	statsMaxResponseBytes       = 2_097_152
	proxyRequestDeadline        = 15 * time.Second
	readyCheckDeadline          = 1500 * time.Millisecond
)

var (
	errNativeReadQueueFull   = errors.New("native read queue is full")
	errUpstreamResponseLimit = errors.New("upstream response limit")

	// Paths under which this server offers the Explorer API. The page and the
	// documentation use /api/v1/explorer. /v1/explorer is the path this server
	// offered before and services outside this repository still call it, so
	// both answer alike.
	explorerAPIPrefixes = []string{"/api/v1/explorer", "/v1/explorer"}
	// Where the node's Chronik API may be mounted behind a reverse proxy.
	chronikMountPrefixes = map[string]bool{"": true, "/chronik": true}
	branchQueryRoutes    = map[string]bool{
		"/branches/outputs": true,
		"/branches/utxos":   true,
	}
	pendingTxRoute       = regexp.MustCompile(`^/transactions/by-id/([0-9a-f]{64})/pending$`)
	coreTxRoute          = regexp.MustCompile(`^/tx/[0-9a-f]{64}$`)
	explorerReadPatterns = []*regexp.Regexp{
		regexp.MustCompile(`^/(?:status|stats(?:/history)?|price(?:/history)?|electricity/history|mining/efficiency/history|oracle/methodology|blocks|assets|branches/(?:outputs|utxos))$`),
		regexp.MustCompile(`^/blocks/(?:by-height/[0-9]+|[0-9a-f]{64}(?:/transactions)?)$`),
		regexp.MustCompile(`^/transactions/(?:by-hash/[0-9a-f]{64}|by-id/[0-9a-f]{64}(?:/(?:inputs|outputs|witnesses|wire))?)$`),
		pendingTxRoute,
		regexp.MustCompile(`^/outputs/[0-9a-f]{64}/[0-9]+$`),
		regexp.MustCompile(`^/assets/[0-9a-f]{64}(?:/(?:events|outputs))?$`),
	}
)

// nativeReadGate serializes pinned reads against the qualified native Chronik
// index (which admits a single pinned detail read at a time), with a bounded
// FIFO waiting queue and context cancellation.
type nativeReadGate struct {
	mu         sync.Mutex
	busy       bool
	maxWaiting int
	waiters    []chan struct{}
}

func newNativeReadGate(maxWaiting int) *nativeReadGate {
	if maxWaiting <= 0 {
		maxWaiting = defaultNativeGateMaxWaiting
	}
	return &nativeReadGate{maxWaiting: maxWaiting}
}

func (g *nativeReadGate) acquire(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	g.mu.Lock()
	if !g.busy {
		g.busy = true
		g.mu.Unlock()
		return nil
	}
	if len(g.waiters) >= g.maxWaiting {
		g.mu.Unlock()
		return errNativeReadQueueFull
	}
	ch := make(chan struct{})
	g.waiters = append(g.waiters, ch)
	g.mu.Unlock()

	select {
	case <-ch:
		if err := ctx.Err(); err != nil {
			g.release()
			return err
		}
		return nil
	case <-ctx.Done():
		g.mu.Lock()
		idx := slices.Index(g.waiters, ch)
		if idx >= 0 {
			g.waiters = append(g.waiters[:idx], g.waiters[idx+1:]...)
			g.mu.Unlock()
			return ctx.Err()
		}
		// release() already popped and closed ch; hand the slot off cleanly.
		g.mu.Unlock()
		g.release()
		return ctx.Err()
	}
}

func (g *nativeReadGate) release() {
	g.mu.Lock()
	if len(g.waiters) == 0 {
		g.busy = false
		g.mu.Unlock()
		return
	}
	next := g.waiters[0]
	g.waiters = g.waiters[1:]
	g.mu.Unlock()
	close(next)
}

func (g *nativeReadGate) run(ctx context.Context, fn func() error) error {
	if err := g.acquire(ctx); err != nil {
		return err
	}
	defer g.release()
	if err := ctx.Err(); err != nil {
		return err
	}
	return fn()
}

func isLoopbackHostname(host string) bool {
	return host == "127.0.0.1" || host == "localhost" || host == "::1"
}

func validateOriginBase(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
		u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" ||
		(u.Path != "" && u.Path != "/") {
		return nil, errors.New("origin must be an HTTP(S) origin without credentials, path, or query")
	}
	u.Path = ""
	return u, nil
}

func validateChronikOrigin(raw string, deployed bool) (*url.URL, error) {
	u, err := validateOriginBase(raw)
	if err != nil {
		return nil, errors.New("Chronik must use an HTTP(S) origin without credentials, a path, or a query")
	}
	if !deployed && (u.Scheme != "http" || !isLoopbackHostname(u.Hostname())) {
		return nil, errors.New("private proxy requires a loopback HTTP origin without credentials")
	}
	return u, nil
}

func validateStatsOrigin(raw string, pinned, deployed bool) (*url.URL, error) {
	u, err := validateOriginBase(raw)
	if err != nil || !pinned || (!deployed && !isLoopbackHostname(u.Hostname())) {
		return nil, errors.New("daily statistics require a pinned Explorer and a trusted HTTP(S) origin")
	}
	return u, nil
}

type upstreamResponse struct {
	status int
	bytes  []byte
}

type sourceStatus struct {
	Version    string   `json:"api_version"`
	Ready      bool     `json:"ready"`
	Reason     string   `json:"reason"`
	Indexed    anchor   `json:"indexed_anchor"`
	Authority  anchor   `json:"authoritative_anchor"`
	Epoch      string   `json:"service_epoch"`
	Generation string   `json:"generation"`
	Binding    binding  `json:"binding"`
	Coverage   coverage `json:"coverage"`
	Caps       struct {
		Blocks       bool `json:"blocks"`
		Transactions bool `json:"transactions"`
		Outputs      bool `json:"outputs"`
	} `json:"capabilities"`
}

// statusFromPB reads a status reply into the fields the proxy and the oracle
// compare. A missing or malformed part stays zero and so never equals a
// configured or previously verified value.
func statusFromPB(s *chronikpb.LotusStatusResponse) sourceStatus {
	out := sourceStatus{Version: "1", Ready: s.GetReady(), Reason: s.GetReason()}
	out.Indexed, _ = pbAnchor(s.GetIndexedAnchor())
	out.Authority, _ = pbAnchor(s.GetAuthoritativeAnchor())
	out.Epoch, _ = pbEpoch(s.GetServiceEpoch())
	if s.Generation != nil {
		out.Generation = strconv.FormatUint(s.GetGeneration(), 10)
	}
	out.Binding, _ = pbBinding(s.GetBinding())
	out.Coverage, _ = pbCoverage(s.GetCoverage())
	out.Caps.Blocks = s.GetCapabilities().GetBlocks()
	out.Caps.Transactions = s.GetCapabilities().GetTransactions()
	out.Caps.Outputs = s.GetCapabilities().GetOutputs()
	return out
}

type readyResult struct {
	state sourceStatus
}

type chronikProxy struct {
	origin           *url.URL
	client           *http.Client
	gate             *nativeReadGate
	pinned           bool
	canonicalHost    bool
	testnetReference bool
	rewardBasis      rewardBasis
	binding          binding
	checkpointWire   string
	nodeHashOrder    string
	watchResetBranch bool
	mountPrefix      string
	liveTraffic      bool

	oracle  *oracleService
	mempool *mempoolReader // The one mempool figure, for /stats and /live.
	liveHub *liveFeedHub
}

func (p *chronikProxy) hashOrder() string {
	if p.nodeHashOrder != "" {
		return p.nodeHashOrder
	}
	return defaultNodeHashOrder
}

func newChronikProxy(cfg webConfig, statsRead statsReadFunc) *chronikProxy {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	client := &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errors.New("redirects are disabled")
		},
	}
	order := cfg.hashOrder()
	p := &chronikProxy{
		origin:           cfg.chronikOrigin,
		client:           client,
		gate:             newNativeReadGate(defaultNativeGateMaxWaiting),
		pinned:           cfg.pinned,
		canonicalHost:    cfg.canonicalHost,
		testnetReference: cfg.testnetReference,
		rewardBasis:      cfg.rewardBasis,
		binding:          cfg.binding,
		checkpointWire:   cfg.checkpointWire,
		nodeHashOrder:    order,
		watchResetBranch: cfg.watchResetBranch,
		mountPrefix:      cfg.chronikAPIPrefix,
		liveTraffic:      cfg.liveTraffic,
	}
	p.mempool = &mempoolReader{read: p.readMempool, now: time.Now}
	if cfg.liveTraffic && cfg.chronikOrigin != nil {
		p.liveHub = newLiveFeedHub(p)
	}
	if cfg.pinned && cfg.chronikOrigin != nil {
		p.oracle = newOracleService(
			displayIdentity(cfg.statsIdentity, order),
			order,
			cfg.testnetReference,
			cfg.rewardBasis,
			func(ctx context.Context, route string) ([]byte, error) {
				routePath, rawQuery, _ := strings.Cut(route, "?")
				status, reply, err := p.readChronik(ctx, routePath, rawQuery, http.MethodGet, nil)
				if err != nil {
					return nil, err
				}
				if status != http.StatusOK {
					return nil, fmt.Errorf("native oracle source unavailable (HTTP %d)", status)
				}
				return json.Marshal(reply.body)
			},
			statsRead,
			func(ctx context.Context, snap snapshot) bool {
				fresh, ok := p.ready(ctx)
				return ok &&
					fresh.state.Epoch == snap.Epoch &&
					fresh.state.Generation == snap.Generation &&
					convertNodeHash(fresh.state.Indexed.Hash, order) == snap.Tip &&
					fresh.state.Indexed.Height == snap.Height
			},
		)
		p.oracle.mempool = p.mempool
	}
	return p
}

func readBoundedHTTP(ctx context.Context, client *http.Client, origin *url.URL, pathAndQuery, method string, body []byte, maxBytes int64) (upstreamResponse, error) {
	u := *origin
	if p, q, ok := strings.Cut(pathAndQuery, "?"); ok {
		u.Path = p
		u.RawQuery = q
	} else {
		u.Path = pathAndQuery
		u.RawQuery = ""
	}
	u.RawPath = ""
	u.Fragment = ""
	return readBoundedURL(ctx, client, &u, method, body, maxBytes, nil)
}

func readBoundedURL(ctx context.Context, client *http.Client, target *url.URL, method string, body []byte, maxBytes int64, header http.Header) (upstreamResponse, error) {
	var bodyReader io.Reader
	if method == http.MethodPost && body != nil {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, target.String(), bodyReader)
	if err != nil {
		return upstreamResponse{}, err
	}
	for name, values := range header {
		req.Header[name] = values
	}
	resp, err := client.Do(req)
	if err != nil {
		return upstreamResponse{}, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return upstreamResponse{}, err
	}
	if int64(len(data)) > maxBytes {
		return upstreamResponse{}, errUpstreamResponseLimit
	}
	return upstreamResponse{status: resp.StatusCode, bytes: data}, nil
}

// mapUpstreamPath places a browser route on the node: status, branch queries
// single outputs and block totals are served at the root of the Chronik API, everything
// else under its /explorer tree.
func mapUpstreamPath(mountPrefix, routePath string) string {
	if routePath == "/status" || strings.HasPrefix(routePath, "/branches/") ||
		strings.HasPrefix(routePath, "/outputs/") || strings.HasPrefix(routePath, "/block/") || coreTxRoute.MatchString(routePath) {
		return mountPrefix + routePath
	}
	return mountPrefix + "/explorer" + routePath
}

// readUpstream fetches one route from the node as binary protobuf.
func (p *chronikProxy) readUpstream(ctx context.Context, routePath, rawQuery, method string, body []byte) (upstreamResponse, error) {
	u := *p.origin
	u.Path = mapUpstreamPath(p.mountPrefix, routePath)
	u.RawPath = ""
	u.RawQuery = rawQuery
	u.Fragment = ""
	header := http.Header{"Accept": {"application/x-protobuf"}}
	if method == http.MethodPost {
		header.Set("Content-Type", "application/x-protobuf")
	}
	if !p.pinned {
		return readBoundedURL(ctx, p.client, &u, method, body, proxyMaxResponseBytes, header)
	}
	var out upstreamResponse
	err := retryWhileBusy(ctx, func() error {
		return p.gate.run(ctx, func() error {
			var readErr error
			out, readErr = readBoundedURL(ctx, p.client, &u, method, body, proxyMaxResponseBytes, header)
			if readErr == nil && out.status == http.StatusServiceUnavailable {
				return errSourceBusy
			}
			return readErr
		})
	})
	if errors.Is(err, errSourceBusy) {
		return out, nil // Still busy: the caller answers with the node's own reply.
	}
	return out, err
}

// readChronik fetches one route and decodes its reply, or the node's error
// for any status other than 200, into the browser's JSON.
func (p *chronikProxy) readChronik(ctx context.Context, routePath, rawQuery, method string, body []byte) (int, chronikReply, error) {
	remote, err := p.readUpstream(ctx, routePath, rawQuery, method, body)
	if err != nil {
		return 0, chronikReply{}, err
	}
	var reply chronikReply
	order := p.hashOrder()
	if remote.status == http.StatusOK {
		reply, err = decodeRouteResponse(routePath, remote.bytes, order)
	} else {
		reply, err = decodeLotusError(remote.bytes, order)
	}
	return remote.status, reply, err
}

func (p *chronikProxy) readProto(ctx context.Context, routePath string, out proto.Message) bool {
	remote, err := p.readUpstream(ctx, routePath, "", http.MethodGet, nil)
	return err == nil && remote.status == http.StatusOK && proto.Unmarshal(remote.bytes, out) == nil
}

func (p *chronikProxy) ready(ctx context.Context) (readyResult, bool) {
	if p.origin == nil {
		return readyResult{}, false
	}
	readyCtx, cancel := context.WithTimeout(ctx, readyCheckDeadline)
	defer cancel()

	var status chronikpb.LotusStatusResponse
	var blockOne chronikpb.LotusBlockResponse
	pinHeight := identity{Binding: p.binding, BlockOne: p.checkpointWire}.checkpointHeight()
	if !p.readProto(readyCtx, "/status", &status) ||
		!p.readProto(readyCtx, "/blocks/by-height/"+strconv.FormatInt(pinHeight, 10), &blockOne) {
		return readyResult{}, false
	}
	state := statusFromPB(&status)
	// A snapshot that converts has a 32-byte tip and a non-empty epoch.
	snap, snapOK := pbSnapshot(blockOne.GetSnapshot())
	summary := blockOne.GetBlock().GetSummary()
	blockID, _ := pbHash(summary.GetBlockId())
	valid := state.Ready && snapOK &&
		summary.GetHeight() == uint64(pinHeight) && blockID == p.checkpointWire &&
		state.Binding == p.binding && snap.binding == p.binding &&
		state.Epoch != "" && state.Epoch == snap.Epoch &&
		state.Generation != "" && state.Generation == snap.Generation
	if !valid {
		return readyResult{}, false
	}
	if p.canonicalHost {
		tip := anchor{Hash: snap.Tip, Height: snap.Height}
		if state.Indexed != tip || state.Authority != tip {
			return readyResult{}, false
		}
	}
	return readyResult{state: state}, true
}

func isAllowedCanonicalRoute(routePath string) bool {
	for _, pat := range explorerReadPatterns {
		if pat.MatchString(routePath) {
			return true
		}
	}
	return false
}

func writeErrorJSON(w http.ResponseWriter, status int, code, meaning string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"api_version": "1",
		"error": map[string]string{
			"code":    code,
			"meaning": meaning,
		},
		"snapshot": nil,
		"coverage": nil,
	})
}

func writeUnavailableJSON(w http.ResponseWriter, meaning, code string) {
	if code == "" {
		code = "index_unavailable"
	}
	writeErrorJSON(w, http.StatusServiceUnavailable, code, meaning)
}

// The core route does not carry the confirmed-index snapshot. Recheck the
// qualified publication after reading it and expose only the exact pending ID.
func (p *chronikProxy) handlePendingTx(w http.ResponseWriter, ctx context.Context, txid string, verified sourceStatus) {
	upstream, err := p.readUpstream(ctx, "/tx/"+txid, "", http.MethodGet, nil)
	if err != nil || (upstream.status != http.StatusOK && upstream.status != http.StatusNotFound) {
		writeUnavailableJSON(w, "Pending transaction lookup unavailable", "index_unavailable")
		return
	}
	state := ""
	if upstream.status == http.StatusOK {
		var tx chronikpb.Tx
		if err := proto.Unmarshal(upstream.bytes, &tx); err != nil || formatHashBytes(tx.GetTxid(), p.hashOrder()) != txid {
			writeUnavailableJSON(w, "Chronik returned a different pending transaction", "index_unavailable")
			return
		}
		hasBlock := tx.GetBlock() != nil
		state = txStatus(tx.GetTxStatus(), hasBlock)
		if state == "unknown" || hasBlock != (state == "confirmed") {
			writeUnavailableJSON(w, "Chronik returned inconsistent transaction status", "index_unavailable")
			return
		}
	}
	fresh, ok := p.ready(ctx)
	if !ok || fresh.state.Epoch != verified.Epoch || fresh.state.Generation != verified.Generation || fresh.state.Indexed != verified.Indexed {
		writeUnavailableJSON(w, "Chronik changed publication while serving the pending lookup", "index_unavailable")
		return
	}
	if state == "" || state == "confirmed" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(jsonObject{"api_version": "1", "txid": txid, "tx_status": state})
}

func (p *chronikProxy) handleProxy(w http.ResponseWriter, r *http.Request, routePath string) {
	if routePath == watchFeedPath {
		p.serveWatchFeed(w, r)
		return
	}
	if routePath == liveFeedPath {
		p.serveLiveFeed(w, r)
		return
	}
	if r.Method != http.MethodGet && (r.Method != http.MethodPost || !branchQueryRoutes[routePath]) {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if p.canonicalHost && !isAllowedCanonicalRoute(routePath) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	pending := pendingTxRoute.FindStringSubmatch(routePath)
	if pending != nil && !p.pinned {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if pending != nil && r.URL.RawQuery != "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}

	var readyState readyResult
	if p.pinned {
		var ok bool
		readyState, ok = p.ready(r.Context())
		if !ok {
			writeUnavailableJSON(w, "Chronik network or instance checkpoint unavailable", "index_unavailable")
			return
		}
	}

	var reqBody []byte
	if r.Body != nil {
		bodyCtx, cancelBody := context.WithTimeout(r.Context(), proxyRequestDeadline)
		defer cancelBody()
		rc := http.NewResponseController(w)
		_ = rc.SetReadDeadline(time.Now().Add(proxyRequestDeadline))
		limited := io.LimitReader(r.Body, proxyMaxRequestBodyBytes+1)
		data, err := io.ReadAll(limited)
		_ = rc.SetReadDeadline(time.Time{})
		if err != nil {
			if bodyCtx.Err() != nil {
				writeUnavailableJSON(w, "Explorer proxy incoming body deadline exceeded", "index_unavailable")
				return
			}
			writeUnavailableJSON(w, "Explorer proxy unavailable", "index_unavailable")
			return
		}
		if len(data) > proxyMaxRequestBodyBytes {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			return
		}
		reqBody = data
	}
	// Browsers post branch queries as JSON; the node reads protobuf.
	if r.Method == http.MethodPost &&
		!strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/x-protobuf") {
		encoded, err := encodeBranchQueryRequest(reqBody, p.hashOrder())
		if err != nil {
			writeErrorJSON(w, http.StatusBadRequest, "invalid_request", "Malformed branch query request")
			return
		}
		reqBody = encoded
	}

	upstreamCtx, cancel := context.WithTimeout(r.Context(), proxyRequestDeadline)
	defer cancel()
	if pending != nil {
		p.handlePendingTx(w, upstreamCtx, pending[1], readyState.state)
		return
	}

	if p.oracle != nil && isOracleRoute(routePath) {
		resp := p.oracle.read(upstreamCtx, routePath, r.URL.Query(), displayStatus(readyState.state, p.hashOrder()))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.status)
		_, _ = w.Write(resp.bytes)
		return
	}

	status, reply, err := p.readChronik(upstreamCtx, routePath, r.URL.RawQuery, r.Method, reqBody)
	if err != nil {
		writeUnavailableJSON(w, "Explorer proxy unavailable", "index_unavailable")
		return
	}

	// A 404 from the node claims absence from one covered chain snapshot.
	if p.pinned && (status == http.StatusOK || (p.canonicalHost && status == http.StatusNotFound)) {
		if !p.verifyPinnedResponse(reply, readyState.state) {
			writeUnavailableJSON(w, "Chronik changed identity or publication while serving the request", "index_unavailable")
			return
		}
	}

	if status == http.StatusOK && routeBlock.MatchString(routePath) {
		if data, ok := reply.body["data"].(jsonObject); ok {
			totalsCtx, cancelTotals := context.WithTimeout(upstreamCtx, readyCheckDeadline)
			defer cancelTotals()
			p.addBlockTotals(totalsCtx, data)
		}
	}

	if p.oracle != nil && reply.status != nil && status == http.StatusOK {
		injectStatusCapabilities(reply.body, p.rewardBasis)
	}

	out, err := json.Marshal(reply.body)
	if err != nil {
		writeUnavailableJSON(w, "Explorer proxy unavailable", "index_unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(out)
}

// Read the core totals by height and check the digest in case that height was reorganized.
func (p *chronikProxy) addBlockTotals(ctx context.Context, data jsonObject) {
	idHex, _ := data["block_id"].(string)
	heightText, _ := data["height"].(string)
	height, err := strconv.ParseUint(heightText, 10, 31)
	if !hashPattern.MatchString(idHex) || err != nil || strconv.FormatUint(height, 10) != heightText {
		return
	}
	var block chronikpb.Block
	if !p.readProto(ctx, "/block/"+heightText, &block) {
		return
	}
	info := block.GetBlockInfo()
	if formatHashBytes(info.GetHash(), p.hashOrder()) != idHex || info.GetHeight() != int32(height) {
		return
	}
	totals := map[string]string{
		"spent_atoms": info.GetSumInputSats(), "reward_atoms": info.GetSumCoinbaseOutputSats(),
		"sent_atoms": info.GetSumNormalOutputSats(), "burned_atoms": info.GetSumBurnedSats(),
	}
	for _, amount := range totals {
		if len(amount) > 39 || !digits.MatchString(amount) {
			return
		}
		if n, ok := new(big.Int).SetString(amount, 10); !ok || n.BitLen() > 128 {
			return
		}
	}
	out := make(jsonObject, len(totals)+1)
	for name, amount := range totals {
		out[name] = amount
	}
	// Genesis outputs are not issuance and never enter the coin set, so the
	// genesis block reports them under their own name and no reward.
	if height == 0 {
		out["genesis_output_atoms"] = out["reward_atoms"]
		out["reward_atoms"] = nil
	}
	data["totals"] = out
}

// verifyPinnedResponse checks that a reply still describes the network and
// service instance the readiness check verified, and on the canonical host
// also the same publication.
func (p *chronikProxy) verifyPinnedResponse(reply chronikReply, verified sourceStatus) bool {
	if reply.status != nil {
		result := statusFromPB(reply.status)
		if !result.Ready || result.Epoch != verified.Epoch || result.Binding != p.binding {
			return false
		}
		if p.canonicalHost {
			tip := verified.Indexed
			if result.Generation != verified.Generation || result.Indexed != tip || result.Authority != tip {
				return false
			}
		}
		return true
	}

	snap, ok := pbSnapshot(reply.snapshot)
	if !ok || snap.Epoch != verified.Epoch || snap.binding != p.binding {
		return false
	}
	if p.canonicalHost {
		tip := verified.Indexed
		if snap.Generation != verified.Generation || snap.Tip != tip.Hash || snap.Height != tip.Height {
			return false
		}
	}
	return true
}

// injectStatusCapabilities advertises the metrics this server derives from
// the node's blocks, transactions and outputs.
func injectStatusCapabilities(state jsonObject, basis rewardBasis) {
	caps, _ := state["capabilities"].(jsonObject)
	if caps == nil {
		caps = jsonObject{}
	}
	blocks, _ := caps["blocks"].(bool)
	txs, _ := caps["transactions"].(bool)
	outputs, _ := caps["outputs"].(bool)
	nativeMetrics := blocks && txs && outputs
	caps["stats"] = nativeMetrics
	caps["price_oracle"] = nativeMetrics && basis.usesPayout()
	state["capabilities"] = caps
}
