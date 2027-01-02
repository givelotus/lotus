package main

import (
	"crypto/subtle"
	"errors"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
)

const (
	hostedSessionCookie     = "__Host-lotus.citizens_session"
	hostedEdgeHeader        = "X-Lotus-Citizens-Edge"
	hostedVisitorHeader     = "X-Lotus-Client-Ip"
	cloudflareVisitorHeader = "CF-Connecting-IP"
)

type hostedEdge struct {
	browserOrigin      *url.URL
	walletOrigin       *url.URL
	localQualification bool
	upstreamHosts      map[string]struct{}
	directHosts        map[string]struct{}
	secret             [32]byte
}

func newHostedEdge(browserOrigin, upstreamHost, secret string) (*hostedEdge, error) {
	return newHostedEdgeQualified(browserOrigin, upstreamHost, secret, false)
}
func newHostedEdgeQualified(browserOrigin, upstreamHost, secret string, local bool) (*hostedEdge, error) {
	origin, err := url.Parse(browserOrigin)
	if err != nil || origin.Scheme != "https" || browserOrigin != "https://"+origin.Host ||
		((!local && !hostname(origin.Host)) || (local && browserOrigin != "https://localhost:18444")) {
		return nil, errors.New("Citizens requires an exact hosted HTTPS browser origin")
	}
	upstreamHosts, err := parseUpstreamHosts(upstreamHost, origin.Host)
	if err != nil {
		return nil, err
	}
	raw, err := tokenEncoding.Strict().DecodeString(secret)
	if err != nil || len(raw) != 32 {
		return nil, errors.New("Citizens requires a 32-byte base64url edge secret")
	}
	return &hostedEdge{browserOrigin: origin, upstreamHosts: upstreamHosts, secret: [32]byte(raw), localQualification: local}, nil
}

func parseUpstreamHosts(raw, browserHost string) (map[string]struct{}, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, errors.New("Citizens requires a separate hosted upstream hostname")
	}
	hosts := make(map[string]struct{})
	for part := range strings.SplitSeq(raw, ",") {
		host := strings.TrimSpace(part)
		if !hostname(host) || host == browserHost {
			return nil, errors.New("Citizens requires a separate hosted upstream hostname")
		}
		hosts[host] = struct{}{}
	}
	if len(hosts) == 0 {
		return nil, errors.New("Citizens requires a separate hosted upstream hostname")
	}
	return hosts, nil
}

func hostname(host string) bool {
	if len(host) > 253 || host != strings.ToLower(host) || !strings.Contains(host, ".") || net.ParseIP(host) != nil {
		return false
	}
	for label := range strings.SplitSeq(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, character := range label {
			if (character < 'a' || character > 'z') && (character < '0' || character > '9') && character != '-' {
				return false
			}
		}
	}
	return true
}

func (edge *hostedEdge) configureDirectHosts(raw string) error {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	hosts, err := parseUpstreamHosts(raw, edge.browserOrigin.Host)
	if err != nil {
		return errors.New("Citizens requires a separate hosted direct API hostname")
	}
	edge.directHosts = hosts
	return nil
}

// apiOrigin is where a program that is not our page, such as a mail provider,
// reaches this service. Of several direct hosts it is the first by name.
func (edge *hostedEdge) apiOrigin() string {
	if len(edge.directHosts) > 0 {
		return "https://" + slices.Min(slices.Collect(maps.Keys(edge.directHosts)))
	}
	return edge.browserOrigin.String()
}

func (edge *hostedEdge) isDirectHost(host string) bool {
	if edge == nil || len(edge.directHosts) == 0 {
		return false
	}
	_, ok := edge.directHosts[host]
	return ok
}

func (edge *hostedEdge) originAllowedForPath(origin, path string) bool {
	if origin == edge.browserOrigin.String() {
		return true
	}
	return edge.walletOrigin != nil && origin == edge.walletOrigin.String() &&
		(strings.HasPrefix(path, "/api/auth/") || path == walletLinkPath)
}

func parseDirectVisitorIP(r *http.Request) (netip.Addr, bool) {
	if cfHeaders := r.Header.Values(cloudflareVisitorHeader); len(cfHeaders) > 0 {
		if len(cfHeaders) != 1 || len(cfHeaders[0]) > 45 {
			return netip.Addr{}, false
		}
		visitor, err := netip.ParseAddr(strings.TrimSpace(cfHeaders[0]))
		if err != nil || visitor.Zone() != "" {
			return netip.Addr{}, false
		}
		return visitor.Unmap(), true
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		host = strings.TrimSpace(r.RemoteAddr)
	}
	visitor, err := netip.ParseAddr(host)
	if err != nil || visitor.Zone() != "" {
		return netip.Addr{}, false
	}
	return visitor.Unmap(), true
}

func (edge *hostedEdge) authorize(r *http.Request) (netip.Addr, bool) {
	var visitor netip.Addr
	_, isUpstreamHost := edge.upstreamHosts[r.Host]
	isWalletDirect := edge.walletOrigin != nil && r.Host == edge.walletOrigin.Host &&
		(strings.HasPrefix(r.URL.Path, "/api/auth/") || r.URL.Path == walletLinkPath)
	if isUpstreamHost && (!isWalletDirect || len(r.Header.Values(hostedEdgeHeader)) > 0) {
		secrets := r.Header.Values(hostedEdgeHeader)
		visitors := r.Header.Values(hostedVisitorHeader)
		if len(secrets) != 1 || len(secrets[0]) != 43 || len(visitors) != 1 || len(visitors[0]) > 45 {
			return netip.Addr{}, false
		}
		raw, err := tokenEncoding.Strict().DecodeString(secrets[0])
		if err != nil || subtle.ConstantTimeCompare(raw, edge.secret[:]) != 1 {
			return netip.Addr{}, false
		}
		parsed, err := netip.ParseAddr(visitors[0])
		if err != nil || parsed.Zone() != "" {
			return netip.Addr{}, false
		}
		visitor = parsed.Unmap()
	} else if edge.isDirectHost(r.Host) || isWalletDirect {
		parsed, ok := parseDirectVisitorIP(r)
		if !ok {
			return netip.Addr{}, false
		}
		visitor = parsed
	} else {
		return netip.Addr{}, false
	}

	origins := r.Header.Values("Origin")
	if len(origins) == 0 && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		return visitor, true
	}
	// A phone answering a Sign in with Vase QR code is not a browser and has no
	// Origin. Its signature is the proof, and it gets no session.
	if len(origins) == 0 && r.Method == http.MethodPost && r.URL.Path == vaseAuthVerifyPath {
		return visitor, true
	}
	if len(origins) == 1 && edge.originAllowedForPath(origins[0], r.URL.Path) {
		return visitor, true
	}
	return netip.Addr{}, false
}

func (edge *hostedEdge) corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !edge.isDirectHost(r.Host) {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Add("Vary", "Origin")
		origins := r.Header.Values("Origin")
		allowed := len(origins) == 1 && edge.originAllowedForPath(origins[0], r.URL.Path)
		if allowed {
			w.Header().Set("Access-Control-Allow-Origin", origins[0])
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			if r.Method == http.MethodOptions {
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Lotus-Vase-Poll, X-Lotus-Updates-Session, X-Lotus-Distribution-Session, X-Lotus-Mining-Session, X-Lotus-Sponsorship-Session")
				w.Header().Set("Access-Control-Max-Age", "86400")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		} else if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (edge *hostedEdge) originAllowed(origin string) bool {
	return origin == edge.browserOrigin.String() || (edge.walletOrigin != nil && origin == edge.walletOrigin.String())
}

func (edge *hostedEdge) configureWalletOrigin(raw string) error {
	if raw == "" {
		if edge.localQualification {
			return errors.New("qualified staging wallet origin required")
		}
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || raw != "https://"+u.Host || ((!edge.localQualification && !hostname(u.Host)) || (edge.localQualification && raw != "https://localhost:18443")) || u.Host == edge.browserOrigin.Host {
		return errors.New("Citizens requires an exact separate HTTPS wallet origin")
	}
	edge.walletOrigin = u
	return nil
}
