package main

import (
	"bytes"
	"compress/gzip"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/oschwald/maxminddb-golang/v2"
)

// This server asks each network's seed which nodes it knows, adds each node's
// country and answers the page at GET /api/v1/explorer/nodes. The seed's
// private relay passes /rpc to its node, where the login nodesRPCUser may only
// call the methods in nodesRequest. Health and readiness never read the list.

const (
	nodesRoute         = "/nodes"
	nodesRPCPath       = "/rpc"
	nodesRPCUser       = "explorer"
	nodesReadDeadline  = 5 * time.Second
	nodesLookupTime    = 2 * time.Second        // names still unresolved then are left out
	nodesLookupEach    = 500 * time.Millisecond // so stalled names cannot hold back the rest
	nodesLookups       = 32
	nodesCacheFor      = 30 * time.Second
	nodesRetryAfter    = 5 * time.Second
	nodesResponseLimit = 16 << 20

	nodesRequest = `[{"id":0,"method":"getnetworkinfo"},{"id":1,"method":"getpeerinfo"},{"id":2,"method":"getnodeaddresses","params":[0]}]`
	nodeNetwork  = 1 // the service bit of a node that serves blocks; wallets lack it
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
	origin   *url.URL
	password string
	client   *http.Client
	lookup   func(context.Context, string) ([]netip.Addr, error)
	now      func() time.Time

	mu     sync.Mutex
	cached *nodeList
	err    error
	until  time.Time
}

func newNodesReader(origin *url.URL, password string) *nodesReader {
	return &nodesReader{
		origin: origin, password: password, client: newPoolReader(origin).client, now: time.Now,
		lookup: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		},
	}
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

// advertised is an address a node announces: a DNS name or an IP address.
type advertised struct {
	Address string `json:"address"`
}

func (n *nodesReader) fetch(ctx context.Context) (*nodeList, error) {
	var info struct {
		Subversion     string       `json:"subversion"`
		LocalAddresses []advertised `json:"localaddresses"`
	}
	var peers []struct {
		Addr     string `json:"addr"`
		Subver   string `json:"subver"`
		Services string `json:"services"`
		ConnTime int64  `json:"conntime"`
	}
	var known []advertised
	if err := n.call(ctx, &info, &peers, &known); err != nil {
		return nil, err
	}

	list := &nodeList{ObservedAt: n.now().Unix(), Nodes: []networkNode{}}
	index := map[netip.Addr]int{}
	add := func(address netip.Addr) *networkNode {
		i, ok := index[address]
		if !ok {
			i = len(list.Nodes)
			index[address] = i
			list.Nodes = append(list.Nodes, networkNode{Address: address.String(), Country: countryOf(address)})
		}
		return &list.Nodes[i]
	}

	// The seed itself, the full nodes connected to it, then those it has heard of.
	entries := slices.Clone(info.LocalAddresses)
	for _, peer := range peers {
		// The seed names a peer it dialed by name: "host:port".
		host, _, _ := net.SplitHostPort(peer.Addr)
		entries = append(entries, advertised{host})
	}
	entries = append(entries, known...)
	addresses := n.resolve(ctx, entries)
	for i, local := range info.LocalAddresses {
		if addresses[i].IsValid() {
			node := add(addresses[i])
			node.Name, node.Version = local.Address, strings.Trim(info.Subversion, "/")
		}
	}
	for i, peer := range peers {
		address := addresses[len(info.LocalAddresses)+i]
		services, err := strconv.ParseUint(peer.Services, 16, 64)
		// A peer without a version is still connecting.
		if err != nil || services&nodeNetwork == 0 || peer.Subver == "" || !address.IsValid() {
			continue
		}
		node := add(address)
		node.Version = strings.Trim(peer.Subver, "/")
		if node.ConnectedSince == 0 || peer.ConnTime < node.ConnectedSince {
			node.ConnectedSince = peer.ConnTime
		}
	}
	for i, address := range addresses[len(info.LocalAddresses)+len(peers):] {
		if address.IsValid() {
			// A name is only what some node claims: it never replaces one.
			if node := add(address); node.Name == "" && known[i].Address != node.Address {
				node.Name = known[i].Address
			}
		}
	}
	return list, nil
}

// call makes the calls in nodesRequest and decodes their results in order.
func (n *nodesReader) call(ctx context.Context, results ...any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.origin.String()+nodesRPCPath, strings.NewReader(nodesRequest))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.SetBasicAuth(nodesRPCUser, n.password)
	resp, err := n.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New("the node answered HTTP " + strconv.Itoa(resp.StatusCode))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, nodesResponseLimit+1))
	if err != nil {
		return err
	}
	if len(body) > nodesResponseLimit {
		return errors.New("the node's answer is too large")
	}
	var replies []struct {
		ID     *int            `json:"id"`
		Result json.RawMessage `json:"result"`
	}
	if json.Unmarshal(body, &replies) != nil || len(replies) != len(results) {
		return errors.New("invalid answer from the node")
	}
	for _, reply := range replies {
		if reply.ID == nil || *reply.ID < 0 || *reply.ID >= len(results) || results[*reply.ID] == nil ||
			len(reply.Result) == 0 || string(reply.Result) == "null" || json.Unmarshal(reply.Result, results[*reply.ID]) != nil {
			return errors.New("invalid answer from the node")
		}
		results[*reply.ID] = nil
	}
	return nil
}

// resolve finds each entry's public address, or leaves it invalid.
func (n *nodesReader) resolve(ctx context.Context, entries []advertised) []netip.Addr {
	ctx, cancel := context.WithTimeout(ctx, nodesLookupTime)
	defer cancel()
	found := make([]netip.Addr, len(entries))
	var group sync.WaitGroup
	slots := make(chan struct{}, nodesLookups)
	for i, entry := range entries {
		addresses := []netip.Addr{}
		if address, err := netip.ParseAddr(entry.Address); err == nil {
			addresses = append(addresses, address)
		}
		slots <- struct{}{}
		group.Go(func() {
			defer func() { <-slots }()
			if len(addresses) == 0 && entry.Address != "" && ctx.Err() == nil {
				one, cancel := context.WithTimeout(ctx, nodesLookupEach)
				defer cancel()
				addresses, _ = n.lookup(one, entry.Address)
			}
			for _, address := range addresses {
				if address = address.Unmap(); publicAddress(address) {
					found[i] = address
					return
				}
			}
		})
	}
	group.Wait()
	return found
}

func publicAddress(address netip.Addr) bool {
	return address.IsGlobalUnicast() && !address.IsPrivate()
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
