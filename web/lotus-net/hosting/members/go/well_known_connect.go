package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

const (
	wellKnownConnectPath     = "/api/v1/well-known-connect"
	wellKnownConnectTimeout  = 5 * time.Second
	wellKnownConnectMaxBytes = 8192
)

var blockedWellKnownPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"), // CGNAT
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("169.254.0.0/16"), // link-local / cloud metadata
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("224.0.0.0/4"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("::/128"),
	netip.MustParsePrefix("::1/128"),
	netip.MustParsePrefix("100::/64"),
	netip.MustParsePrefix("2001::/32"),     // Teredo
	netip.MustParsePrefix("2001:db8::/32"), // documentation
	netip.MustParsePrefix("2002::/16"),     // 6to4
	netip.MustParsePrefix("fc00::/7"),      // ULA
	netip.MustParsePrefix("fe80::/10"),     // link-local
	netip.MustParsePrefix("fec0::/10"),     // site-local
	netip.MustParsePrefix("ff00::/8"),      // multicast
}

type wellKnownConnectKey struct {
	Kid       string `json:"kid"`
	Alg       string `json:"alg"`
	PublicKey string `json:"publicKey"`
}

type wellKnownConnectDoc struct {
	Version int                   `json:"version"`
	Keys    []wellKnownConnectKey `json:"keys"`
}

type wellKnownConnectHandler struct {
	lookupIPAddr    func(ctx context.Context, host string) ([]net.IPAddr, error)
	httpClient      *http.Client
	allowIPLiterals bool
}

func newWellKnownConnectHandler() *wellKnownConnectHandler {
	dialer := &net.Dialer{Timeout: wellKnownConnectTimeout}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil || len(addrs) == 0 {
				return nil, errors.New("unable to resolve origin host")
			}
			var firstAllowed string
			for _, ipAddr := range addrs {
				addr, ok := netip.AddrFromSlice(ipAddr.IP)
				if !ok || isBlockedWellKnownIP(addr) {
					return nil, errors.New("origin resolves to a forbidden IP address")
				}
				if firstAllowed == "" {
					firstAllowed = addr.Unmap().String()
				}
			}
			if firstAllowed == "" {
				return nil, errors.New("unable to resolve origin host")
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(firstAllowed, port))
		},
	}
	client := &http.Client{
		Timeout:   wellKnownConnectTimeout,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errors.New("redirects are not allowed")
		},
	}
	return &wellKnownConnectHandler{
		lookupIPAddr: net.DefaultResolver.LookupIPAddr,
		httpClient:   client,
	}
}

func (h *wellKnownConnectHandler) register(mux *http.ServeMux) {
	mux.HandleFunc(wellKnownConnectPath, h.handle)
}

func (h *wellKnownConnectHandler) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeWellKnownJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Method not allowed."})
		return
	}

	origins := r.URL.Query()["origin"]
	if len(origins) != 1 {
		writeWellKnownJSON(w, http.StatusBadRequest, map[string]string{"error": "Missing or ambiguous origin parameter."})
		return
	}

	parsed, status, errMsg := parseWellKnownOrigin(origins[0], h.allowIPLiterals)
	if errMsg != "" {
		writeWellKnownJSON(w, status, map[string]string{"error": errMsg})
		return
	}

	if !parsed.isIPLiteral {
		lookupCtx, cancel := context.WithTimeout(r.Context(), wellKnownConnectTimeout)
		defer cancel()
		addrs, err := h.lookupIPAddr(lookupCtx, parsed.hostname)
		if err != nil || len(addrs) == 0 {
			writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to resolve origin host."})
			return
		}
		for _, ipAddr := range addrs {
			addr, ok := netip.AddrFromSlice(ipAddr.IP)
			if !ok || isBlockedWellKnownIP(addr) {
				writeWellKnownJSON(w, http.StatusForbidden, map[string]string{"error": "Origin resolves to a forbidden IP address."})
				return
			}
		}
	}

	upstreamURL := parsed.origin + "/.well-known/lotus-connect.json"
	reqCtx, cancel := context.WithTimeout(r.Context(), wellKnownConnectTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, upstreamURL, nil)
	if err != nil {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Upstream well-known connect fetch failed."})
		return
	}
	req.Header.Set("Accept", "application/json")

	resp, err := h.httpClient.Do(req)
	if err != nil {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Upstream well-known connect fetch failed."})
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		writeWellKnownJSON(w, http.StatusNotFound, map[string]string{"error": "Well-known connect document not found."})
		return
	}
	if resp.StatusCode != http.StatusOK {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Upstream well-known connect fetch failed."})
		return
	}

	contentType := strings.ToLower(resp.Header.Get("Content-Type"))
	if !strings.Contains(contentType, "application/json") {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Upstream well-known connect response must be JSON."})
		return
	}

	if resp.ContentLength > wellKnownConnectMaxBytes {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Upstream well-known connect document exceeds size limit."})
		return
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, wellKnownConnectMaxBytes+1))
	if err != nil {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Failed to read upstream well-known connect response."})
		return
	}
	if len(body) > wellKnownConnectMaxBytes {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Upstream well-known connect document exceeds size limit."})
		return
	}

	var doc wellKnownConnectDoc
	if err := json.Unmarshal(body, &doc); err != nil {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Upstream well-known connect document is invalid JSON."})
		return
	}
	if doc.Version != 1 || len(doc.Keys) == 0 {
		writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Invalid well-known connect document schema."})
		return
	}

	sanitizedKeys := make([]wellKnownConnectKey, 0, len(doc.Keys))
	for _, entry := range doc.Keys {
		kid := strings.TrimSpace(entry.Kid)
		pub := strings.TrimSpace(entry.PublicKey)
		if kid == "" || entry.Alg != "Ed25519" || !isValidEd25519PublicKey(pub) {
			writeWellKnownJSON(w, http.StatusBadGateway, map[string]string{"error": "Invalid well-known connect key entry."})
			return
		}
		sanitizedKeys = append(sanitizedKeys, wellKnownConnectKey{
			Kid:       kid,
			Alg:       "Ed25519",
			PublicKey: pub,
		})
	}

	writeWellKnownJSON(w, http.StatusOK, wellKnownConnectDoc{
		Version: 1,
		Keys:    sanitizedKeys,
	})
}

type parsedWellKnownOrigin struct {
	origin      string
	hostname    string
	isIPLiteral bool
}

func parseWellKnownOrigin(rawOrigin string, allowIPLiterals bool) (parsedWellKnownOrigin, int, string) {
	if rawOrigin == "" || len(rawOrigin) > 256 {
		return parsedWellKnownOrigin{}, http.StatusBadRequest, "Invalid origin parameter."
	}
	u, err := url.Parse(rawOrigin)
	if err != nil {
		return parsedWellKnownOrigin{}, http.StatusBadRequest, "Invalid origin parameter."
	}
	if u.Scheme != "https" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.Host == "" || rawOrigin != "https://"+u.Host {
		return parsedWellKnownOrigin{}, http.StatusBadRequest, "Origin must be a strict https:// origin."
	}

	host := strings.ToLower(u.Hostname())
	if host == "" {
		return parsedWellKnownOrigin{}, http.StatusBadRequest, "Invalid origin hostname."
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return parsedWellKnownOrigin{}, http.StatusForbidden, "Private or loopback origins are forbidden."
	}

	if addr, err := netip.ParseAddr(host); err == nil {
		if isBlockedWellKnownIP(addr) {
			return parsedWellKnownOrigin{}, http.StatusForbidden, "Private or reserved IP origins are forbidden."
		}
		if !allowIPLiterals {
			return parsedWellKnownOrigin{}, http.StatusBadRequest, "IP literal origins are not allowed."
		}
		return parsedWellKnownOrigin{origin: "https://" + u.Host, hostname: host, isIPLiteral: true}, 0, ""
	}

	if len(host) > 253 || !isValidWellKnownHostname(host) {
		return parsedWellKnownOrigin{}, http.StatusBadRequest, "Invalid origin hostname."
	}
	return parsedWellKnownOrigin{origin: "https://" + u.Host, hostname: host, isIPLiteral: false}, 0, ""
}

func isValidWellKnownHostname(host string) bool {
	if !strings.Contains(host, ".") {
		return false
	}
	for label := range strings.SplitSeq(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, ch := range label {
			if !((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-') {
				return false
			}
		}
	}
	return true
}

func isBlockedWellKnownIP(addr netip.Addr) bool {
	if !addr.IsValid() {
		return true
	}
	addr = addr.Unmap()
	if addr.Zone() != "" {
		return true
	}
	if addr.IsUnspecified() || addr.IsLoopback() || addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() || addr.IsMulticast() ||
		!addr.IsGlobalUnicast() {
		return true
	}
	for _, prefix := range blockedWellKnownPrefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

func isValidEd25519PublicKey(raw string) bool {
	if raw == "" {
		return false
	}
	trimmed := strings.TrimRight(raw, "=")
	decoded, err := base64.RawURLEncoding.DecodeString(trimmed)
	return err == nil && len(decoded) == ed25519.PublicKeySize
}

func writeWellKnownJSON(w http.ResponseWriter, status int, value any) {
	body, err := json.Marshal(value)
	if err != nil {
		http.Error(w, "internal server error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}
