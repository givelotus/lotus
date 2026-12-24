package main

import (
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
)

// One web process can serve several networks on one host. EXPLORER_NETWORKS
// lists their names, default first (for example "mainnet,testnet"). The
// default network is served at the root; every other network is served under
// "/<name>", pages and API alike, so a link names its network. Each network
// has its own configuration: the variables `web` reads, prefixed with the
// name in capitals (MAINNET_CHRONIK_ORIGIN, TESTNET_STATS_DATABASE_URL, ...).
// With EXPLORER_NETWORKS unset the process serves one network from the
// unprefixed variables, as before.

// sharedNetworkEnv are process settings, read unprefixed for every network.
// servingPath answers 200 once every served network is open; see ServeHTTP.
const servingPath = "/servingz"

var sharedNetworkEnv = map[string]bool{"PORT": true, "EXPLORER_STATIC_DIR": true, "EXPLORER_PUBLIC_HOST": true}

// reservedNetworkID reports a first path segment the site already uses.
func reservedNetworkID(id string) bool {
	switch id {
	case "api", "v1", "v2", "dist", "healthz", "readyz", "servingz":
		return true
	}
	return slices.ContainsFunc(spaRoutePrefixes, func(prefix string) bool { return strings.Trim(prefix, "/") == id })
}

type servedNetwork struct {
	cfg    webConfig
	getenv func(string) string
}

func parseServedNetworks(args []string, getenv func(string) string, staticFS fs.FS) ([]servedNetwork, error) {
	list := getenv("EXPLORER_NETWORKS")
	if list == "" {
		cfg, err := parseWebConfig(args, getenv, staticFS)
		return []servedNetwork{{cfg, getenv}}, err
	}
	for _, arg := range args {
		switch arg {
		case "--chronik-origin", "--api", "--chronik-api-prefix", "--stats-api", "--profile-registry":
			return nil, fmt.Errorf("%s names one network: with EXPLORER_NETWORKS set each network's prefixed variables", arg)
		}
	}
	var served []servedNetwork
	var infos []networkInfo
	seen := map[string]bool{}
	for _, id := range strings.Split(list, ",") {
		if !networkIDPattern.MatchString(id) || reservedNetworkID(id) || seen[id] {
			return nil, errors.New("EXPLORER_NETWORKS must be distinct lowercase network names separated by commas, default first")
		}
		seen[id] = true
		prefix := strings.ToUpper(id) + "_"
		networkEnv := func(key string) string {
			if sharedNetworkEnv[key] {
				return getenv(key)
			}
			return getenv(prefix + key)
		}
		cfg, err := parseWebConfig(args, networkEnv, staticFS)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", id, err)
		}
		if !cfg.pinned || cfg.networkName == "" {
			return nil, fmt.Errorf("%s: a network served beside others must be pinned to a mainnet, testnet or regtest profile", id)
		}
		cfg.network = networkInfo{ID: id, Name: cfg.networkName}
		if len(served) > 0 {
			cfg.network.Base = "/" + id
		}
		infos = append(infos, cfg.network)
		served = append(served, servedNetwork{cfg, networkEnv})
	}
	for i := range served {
		served[i].cfg.networks = infos
	}
	return served, nil
}

// networkRouter picks the network a request names and hands the request,
// with the network's path prefix removed, to that network's handler.
type networkRouter struct {
	networks []webConfig
	handlers []atomic.Pointer[http.Handler]
}

func newNetworkRouter(served []servedNetwork) *networkRouter {
	router := &networkRouter{handlers: make([]atomic.Pointer[http.Handler], len(served))}
	for _, network := range served {
		router.networks = append(router.networks, network.cfg)
	}
	return router
}

// underPrefix reports whether path is prefix itself or below it, and the rest.
func underPrefix(path, prefix string) (string, bool) {
	rest, ok := strings.CutPrefix(path, prefix)
	if !ok || (rest != "" && rest[0] != '/') {
		return "", false
	}
	if rest == "" {
		rest = "/"
	}
	return rest, true
}

func (n *networkRouter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Local process health only: it never waits for a node or a database.
	if r.Method == http.MethodGet && r.URL.Path == "/healthz" {
		_, _ = w.Write([]byte("ok"))
		return
	}
	// Readiness: every network has opened its handler. Until then its paths
	// answer 503, so the pod must not take traffic. It reads local state only;
	// once a network is open it stays open, whatever its node does later.
	if r.Method == http.MethodGet && r.URL.Path == servingPath {
		var waiting []string
		for i := range n.handlers {
			if n.handlers[i].Load() == nil {
				waiting = append(waiting, n.networks[i].network.ID)
			}
		}
		if len(waiting) > 0 {
			writeUnavailableJSON(w, "Explorer is waiting for its node: "+strings.Join(waiting, ", "), "index_unavailable")
			return
		}
		_, _ = w.Write([]byte("ok"))
		return
	}
	index := 0
	for i := 1; i < len(n.networks); i++ {
		base := n.networks[i].network.Base
		rest, ok := underPrefix(r.URL.Path, base)
		if !ok {
			continue
		}
		u := *r.URL
		u.Path = rest
		if u.RawPath != "" {
			// Keep the escaped form in step, so the path checks still see it.
			if u.RawPath, ok = underPrefix(u.RawPath, base); !ok {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
		}
		r = r.Clone(r.Context())
		r.URL = &u
		index = i
		break
	}
	if len(n.networks) > 1 && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		if target := n.otherNetworkPage(index, r.URL); target != "" {
			w.Header().Set("Cache-Control", "no-store")
			http.Redirect(w, r, target, http.StatusFound)
			return
		}
	}
	handler := n.handlers[index].Load()
	if handler == nil {
		writeUnavailableJSON(w, "Explorer is waiting for its node", "index_unavailable")
		return
	}
	(*handler).ServeHTTP(w, r)
}

// otherNetworkPage returns where a page request belongs when its path names
// another network: the default network spelled out ("/mainnet/blocks"), or an
// address whose prefix is another served network's ("/address/txpi1..." on
// mainnet). Links to the testnet explorer made before mainnet shared its host
// keep working this way. It returns "" for every other request.
func (n *networkRouter) otherNetworkPage(index int, u *url.URL) string {
	target := ""
	if rest, ok := underPrefix(u.Path, "/"+n.networks[0].network.ID); ok && index == 0 {
		target = rest
	} else if address, ok := strings.CutPrefix(u.Path, "/address/"); ok && !strings.Contains(address, "/") {
		address = strings.ToLower(address)
		hrp := address[:max(strings.LastIndex(address, "1"), 0)]
		for i, network := range n.networks {
			if i != index && hrp != "" && hrp == network.nativeHrp && hrp != n.networks[index].nativeHrp {
				target = network.network.Base + u.Path
			}
		}
	}
	if target == "" || hasUnsafeRequestPath(u) || u.RawPath != "" {
		return ""
	}
	if u.RawQuery != "" {
		target += "?" + u.RawQuery
	}
	return target
}
