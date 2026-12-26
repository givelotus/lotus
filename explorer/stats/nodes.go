package main

import (
	"bytes"
	"compress/gzip"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/oschwald/maxminddb-golang/v2"
)

// The seed's private relay serves the nodes the seed knows at /nodes, beside
// Chronik. This server adds each node's country and answers the page at
// GET /api/v1/explorer/nodes. Health and readiness never read the list.

const (
	nodesRoute         = "/nodes"
	nodesReadDeadline  = 3 * time.Second
	nodesCacheFor      = 30 * time.Second
	nodesRetryAfter    = 5 * time.Second
	nodesStaleAfter    = 10 * time.Minute // the seed writes its list every minute
	nodesResponseLimit = 4 << 20
)

// IP to Country Lite by DB-IP (https://db-ip.com), CC BY 4.0. README.md says
// how to update it.
//
//go:embed country.mmdb.gz
var countryDatabase []byte

var openCountries = sync.OnceValues(func() (*maxminddb.Reader, error) {
	unzip, err := gzip.NewReader(bytes.NewReader(countryDatabase))
	if err != nil {
		return nil, err
	}
	data, err := io.ReadAll(unzip)
	if err != nil {
		return nil, err
	}
	return maxminddb.OpenBytes(data)
})

// countryOf returns the ISO 3166 code of the country an address is in, or "".
func countryOf(address netip.Addr) string {
	countries, err := openCountries()
	if err != nil {
		return ""
	}
	var code string
	if countries.Lookup(address).DecodePath(&code, "country", "iso_code") != nil {
		return ""
	}
	return code
}

// networkNode is one node: Name is the DNS name it announces, Version is empty
// when the seed knows its address but is not connected to it.
type networkNode struct {
	Address        string `json:"address"`
	Name           string `json:"name,omitempty"`
	Version        string `json:"version,omitempty"`
	ConnectedSince int64  `json:"connected_since,omitempty"`
	Country        string `json:"country,omitempty"`
}

type nodeList struct {
	ObservedAt int64         `json:"observed_at"`
	Nodes      []networkNode `json:"nodes"`
}

type nodesReader struct {
	origin *url.URL
	client *http.Client
	now    func() time.Time

	mu     sync.Mutex
	cached *nodeList
	err    error
	until  time.Time
}

func newNodesReader(origin *url.URL) *nodesReader {
	return &nodesReader{origin: origin, client: newPoolReader(origin).client, now: time.Now}
}

func (n *nodesReader) read(ctx context.Context) (*nodeList, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.now().Before(n.until) {
		return n.cached, n.err
	}
	// Everyone waiting shares this answer, a failure too, so one reader leaving
	// must not end it.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), nodesReadDeadline)
	defer cancel()
	n.cached, n.err = n.fetch(ctx)
	n.until = n.now().Add(nodesCacheFor)
	if n.err != nil {
		n.until = n.now().Add(nodesRetryAfter)
	}
	return n.cached, n.err
}

func (n *nodesReader) fetch(ctx context.Context) (*nodeList, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, n.origin.String()+nodesRoute, nil)
	if err != nil {
		return nil, err
	}
	resp, err := n.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("node list answered HTTP " + strconv.Itoa(resp.StatusCode))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, nodesResponseLimit+1))
	if err != nil {
		return nil, err
	}
	if len(body) > nodesResponseLimit {
		return nil, errors.New("node list too large")
	}
	var list nodeList
	if err := json.Unmarshal(body, &list); err != nil || list.ObservedAt <= 0 || list.Nodes == nil {
		return nil, errors.New("invalid node list")
	}
	if n.now().Sub(time.Unix(list.ObservedAt, 0)) > nodesStaleAfter {
		return nil, errors.New("the seed stopped updating its node list")
	}
	for i := range list.Nodes {
		address, err := netip.ParseAddr(list.Nodes[i].Address)
		if err != nil {
			return nil, errors.New("invalid node address")
		}
		list.Nodes[i].Country = countryOf(address)
	}
	return &list, nil
}

func (s *explorerServer) handleNodes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if s.nodes == nil {
		writeErrorJSON(w, http.StatusNotFound, "nodes_not_configured", "No node list is configured")
		return
	}
	list, err := s.nodes.read(r.Context())
	if err != nil {
		writeUnavailableJSON(w, "The node list is unreachable", "nodes_unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_ = json.NewEncoder(w).Encode(map[string]any{"api_version": "1", "data": list})
	}
}
