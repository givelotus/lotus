package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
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

	explorerAPIPrefixes = []string{"/v1/explorer", "/v2/explorer/v1"}
	branchQueryRoutes   = map[string]bool{
		"/branches/outputs": true,
		"/branches/utxos":   true,
	}
	explorerReadPatterns = []*regexp.Regexp{
		regexp.MustCompile(`^/(?:status|stats(?:/history)?|price(?:/history)?|electricity/history|mining/efficiency/history|oracle/methodology|blocks|assets|branches/(?:outputs|utxos))$`),
		regexp.MustCompile(`^/blocks/(?:by-height/[0-9]+|[0-9a-f]{64}(?:/transactions)?)$`),
		regexp.MustCompile(`^/transactions/(?:by-hash/[0-9a-f]{64}|by-id/[0-9a-f]{64}(?:/(?:inputs|outputs|witnesses|wire))?)$`),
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

type readyResult struct {
	state  sourceStatus
	prefix string
}

type chronikProxy struct {
	origin           *url.URL
	client           *http.Client
	gate             *nativeReadGate
	pinned           bool
	canonicalHost    bool
	testnetReference bool
	binding          binding
	checkpointWire   string
	configuredPrefix string

	prefixMu     sync.RWMutex
	activePrefix string

	oracle *oracleService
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
	activePrefix := cfg.chronikAPIPrefix
	if activePrefix == "" {
		activePrefix = explorerAPIPrefixes[0]
	}
	p := &chronikProxy{
		origin:           cfg.chronikOrigin,
		client:           client,
		gate:             newNativeReadGate(defaultNativeGateMaxWaiting),
		pinned:           cfg.pinned,
		canonicalHost:    cfg.canonicalHost,
		testnetReference: cfg.testnetReference,
		binding:          cfg.binding,
		checkpointWire:   cfg.checkpointWire,
		configuredPrefix: cfg.chronikAPIPrefix,
		activePrefix:     activePrefix,
	}
	if cfg.pinned && cfg.chronikOrigin != nil {
		p.oracle = newOracleService(
			cfg.statsIdentity,
			cfg.testnetReference,
			func(ctx context.Context, route string) ([]byte, error) {
				resp, err := p.readUpstream(ctx, p.getActivePrefix()+route, http.MethodGet, nil)
				if err != nil {
					return nil, err
				}
				if resp.status != http.StatusOK {
					return nil, fmt.Errorf("native oracle source unavailable (HTTP %d)", resp.status)
				}
				return resp.bytes, nil
			},
			statsRead,
			func(ctx context.Context, snap snapshot) bool {
				fresh, ok := p.ready(ctx)
				return ok &&
					fresh.state.Epoch == snap.Epoch &&
					fresh.state.Generation == snap.Generation &&
					fresh.state.Indexed.Hash == snap.Tip &&
					fresh.state.Indexed.Height == snap.Height
			},
		)
	}
	return p
}

func (p *chronikProxy) getActivePrefix() string {
	p.prefixMu.RLock()
	defer p.prefixMu.RUnlock()
	return p.activePrefix
}

func (p *chronikProxy) setActivePrefix(prefix string) {
	p.prefixMu.Lock()
	p.activePrefix = prefix
	p.prefixMu.Unlock()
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
	return readBoundedURL(ctx, client, &u, method, body, maxBytes)
}

func readBoundedURL(ctx context.Context, client *http.Client, target *url.URL, method string, body []byte, maxBytes int64) (upstreamResponse, error) {
	var bodyReader io.Reader
	if method == http.MethodPost && body != nil {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, target.String(), bodyReader)
	if err != nil {
		return upstreamResponse{}, err
	}
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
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

func (p *chronikProxy) readUpstreamURL(ctx context.Context, upstreamPath, rawQuery, method string, body []byte) (upstreamResponse, error) {
	u := *p.origin
	u.Path = upstreamPath
	u.RawPath = ""
	u.RawQuery = rawQuery
	u.Fragment = ""
	if !p.pinned {
		return readBoundedURL(ctx, p.client, &u, method, body, proxyMaxResponseBytes)
	}
	var out upstreamResponse
	err := p.gate.run(ctx, func() error {
		var readErr error
		out, readErr = readBoundedURL(ctx, p.client, &u, method, body, proxyMaxResponseBytes)
		return readErr
	})
	return out, err
}

func (p *chronikProxy) readUpstream(ctx context.Context, path, method string, body []byte) (upstreamResponse, error) {
	if !p.pinned {
		return readBoundedHTTP(ctx, p.client, p.origin, path, method, body, proxyMaxResponseBytes)
	}
	var out upstreamResponse
	err := p.gate.run(ctx, func() error {
		var readErr error
		out, readErr = readBoundedHTTP(ctx, p.client, p.origin, path, method, body, proxyMaxResponseBytes)
		return readErr
	})
	return out, err
}

func (p *chronikProxy) readStatusWithPrefix(ctx context.Context) (string, upstreamResponse, error) {
	var candidates []string
	if p.configuredPrefix != "" {
		candidates = []string{p.configuredPrefix}
	} else {
		cur := p.getActivePrefix()
		candidates = []string{cur}
		for _, prefix := range explorerAPIPrefixes {
			if prefix != cur {
				candidates = append(candidates, prefix)
			}
		}
	}
	lastPrefix := candidates[0]
	lastResp := upstreamResponse{status: http.StatusNotFound}
	for _, prefix := range candidates {
		resp, err := p.readUpstream(ctx, prefix+"/status", http.MethodGet, nil)
		if err != nil {
			return prefix, upstreamResponse{}, err
		}
		if resp.status != http.StatusNotFound {
			p.setActivePrefix(prefix)
			return prefix, resp, nil
		}
		lastPrefix = prefix
		lastResp = resp
	}
	return lastPrefix, lastResp, nil
}

type blockOneEnvelope struct {
	Version  string   `json:"api_version"`
	Snapshot snapshot `json:"snapshot"`
	Data     struct {
		Height  string `json:"height"`
		BlockID string `json:"block_id"`
	} `json:"data"`
}

func (p *chronikProxy) ready(ctx context.Context) (readyResult, bool) {
	if p.origin == nil {
		return readyResult{}, false
	}
	readyCtx, cancel := context.WithTimeout(ctx, readyCheckDeadline)
	defer cancel()

	prefix, statusResp, err := p.readStatusWithPrefix(readyCtx)
	if err != nil || statusResp.status != http.StatusOK {
		return readyResult{}, false
	}
	blockResp, err := p.readUpstream(readyCtx, prefix+"/blocks/by-height/1", http.MethodGet, nil)
	if err != nil || blockResp.status != http.StatusOK {
		return readyResult{}, false
	}
	var state sourceStatus
	var anchorEnv blockOneEnvelope
	if json.Unmarshal(statusResp.bytes, &state) != nil || json.Unmarshal(blockResp.bytes, &anchorEnv) != nil {
		return readyResult{}, false
	}
	valid := state.Version == "1" && state.Ready && anchorEnv.Version == "1" &&
		anchorEnv.Data.Height == "1" && anchorEnv.Data.BlockID == p.checkpointWire &&
		state.Binding == p.binding && anchorEnv.Snapshot.binding == p.binding &&
		state.Epoch != "" && state.Epoch == anchorEnv.Snapshot.Epoch &&
		state.Generation != "" && state.Generation == anchorEnv.Snapshot.Generation
	if !valid {
		return readyResult{}, false
	}
	if p.canonicalHost {
		if state.Indexed.Hash != anchorEnv.Snapshot.Tip ||
			state.Indexed.Height != anchorEnv.Snapshot.Height ||
			state.Authority.Hash != anchorEnv.Snapshot.Tip ||
			state.Authority.Height != anchorEnv.Snapshot.Height ||
			!hashPattern.MatchString(anchorEnv.Snapshot.Tip) ||
			!digits.MatchString(anchorEnv.Snapshot.Height) {
			return readyResult{}, false
		}
	}
	return readyResult{state: state, prefix: prefix}, true
}

func isAllowedCanonicalRoute(routePath string) bool {
	for _, pat := range explorerReadPatterns {
		if pat.MatchString(routePath) {
			return true
		}
	}
	return false
}

func writeUnavailableJSON(w http.ResponseWriter, meaning, code string) {
	if code == "" {
		code = "index_unavailable"
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusServiceUnavailable)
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

func (p *chronikProxy) handleProxy(w http.ResponseWriter, r *http.Request, routePath string) {
	if r.Method != http.MethodGet && (r.Method != http.MethodPost || !branchQueryRoutes[routePath]) {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if p.canonicalHost && !isAllowedCanonicalRoute(routePath) {
		w.WriteHeader(http.StatusNotFound)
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

	upstreamCtx, cancel := context.WithTimeout(r.Context(), proxyRequestDeadline)
	defer cancel()

	if p.oracle != nil && isOracleRoute(routePath) {
		resp := p.oracle.read(upstreamCtx, routePath, r.URL.Query(), readyState.state)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.status)
		_, _ = w.Write(resp.bytes)
		return
	}

	upstreamPrefix := p.getActivePrefix()
	if p.pinned && readyState.prefix != "" {
		upstreamPrefix = readyState.prefix
	}

	remote, err := p.readUpstreamURL(upstreamCtx, upstreamPrefix+routePath, r.URL.RawQuery, r.Method, reqBody)
	if err != nil {
		writeUnavailableJSON(w, "Explorer proxy unavailable", "index_unavailable")
		return
	}
	if !p.pinned && p.configuredPrefix == "" && remote.status == http.StatusNotFound {
		resolvedPrefix, resolvedStatus, resolveErr := p.readStatusWithPrefix(upstreamCtx)
		if resolveErr == nil && resolvedStatus.status == http.StatusOK && resolvedPrefix != upstreamPrefix {
			remote, err = p.readUpstreamURL(upstreamCtx, resolvedPrefix+routePath, r.URL.RawQuery, r.Method, reqBody)
			if err != nil {
				writeUnavailableJSON(w, "Explorer proxy unavailable", "index_unavailable")
				return
			}
		}
	}

	if p.pinned && (remote.status == http.StatusOK || (p.canonicalHost && remote.status == http.StatusNotFound)) {
		if !p.verifyPinnedResponse(routePath, remote.bytes, readyState.state) {
			writeUnavailableJSON(w, "Chronik changed identity or publication while serving the request", "index_unavailable")
			return
		}
	}

	if p.oracle != nil && routePath == "/status" && remote.status == http.StatusOK {
		if patched, ok := injectStatusCapabilities(remote.bytes, p.testnetReference); ok {
			remote.bytes = patched
		}
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(remote.status)
	_, _ = w.Write(remote.bytes)
}

func (p *chronikProxy) verifyPinnedResponse(routePath string, body []byte, verified sourceStatus) bool {
	if routePath == "/status" {
		var result sourceStatus
		if json.Unmarshal(body, &result) != nil {
			return false
		}
		if !result.Ready || result.Epoch != verified.Epoch || result.Binding != p.binding {
			return false
		}
		if p.canonicalHost {
			tip := verified.Indexed
			if result.Version != "1" || result.Generation != verified.Generation ||
				result.Indexed != tip || result.Authority != tip {
				return false
			}
		}
		return true
	}

	var env struct {
		Version  string   `json:"api_version"`
		Snapshot snapshot `json:"snapshot"`
	}
	if json.Unmarshal(body, &env) != nil {
		return false
	}
	if env.Snapshot.Epoch != verified.Epoch || env.Snapshot.binding != p.binding {
		return false
	}
	if p.canonicalHost {
		tip := verified.Indexed
		if env.Version != "1" || env.Snapshot.Generation != verified.Generation ||
			env.Snapshot.Tip != tip.Hash || env.Snapshot.Height != tip.Height {
			return false
		}
	}
	return true
}

func injectStatusCapabilities(raw []byte, testnetReference bool) ([]byte, bool) {
	var state map[string]any
	if json.Unmarshal(raw, &state) != nil {
		return nil, false
	}
	caps, _ := state["capabilities"].(map[string]any)
	if caps == nil {
		caps = make(map[string]any)
	}
	blocks, _ := caps["blocks"].(bool)
	txs, _ := caps["transactions"].(bool)
	outputs, _ := caps["outputs"].(bool)
	nativeMetrics := blocks && txs && outputs
	caps["stats"] = nativeMetrics
	caps["price_oracle"] = nativeMetrics && testnetReference
	state["capabilities"] = caps
	out, err := json.Marshal(state)
	if err != nil {
		return nil, false
	}
	return out, true
}
