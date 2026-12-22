package push

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"
)

//go:embed schema.sql
var SchemaSQL string

type Transport string

const (
	TransportVAPID       Transport = "vapid"
	TransportAPNS        Transport = "apns"
	TransportFCM         Transport = "fcm"
	TransportUnifiedPush Transport = "unifiedpush"
)

type NotifyKind string

const (
	KindACN     NotifyKind = "acn"
	KindAccount NotifyKind = "account"
	KindSync    NotifyKind = "sync"
	KindEvent   NotifyKind = "event"
	KindPayReq  NotifyKind = "payreq"
	KindFortune NotifyKind = "fortune"
)

const (
	DefaultSubscriptionTTL = 30 * 24 * time.Hour
	MaxTopicsPerDevice     = 64
	MaxRadiusMeters        = 5_000_000 // 5,000 km
	MaxEndpointLength      = 2048
	MaxAnnouncementTitle   = 120
	MaxAnnouncementBody    = 300
	MaxAnnouncementURL     = 512
)

// ErrDeadSubscription signals that the upstream push service permanently rejected
// the endpoint/token (e.g. HTTP 404/410 Gone, APNs Unregistered, FCM UNREGISTERED)
// and the subscription should be pruned immediately.
var ErrDeadSubscription = errors.New("push subscription is permanently gone")

// ErrTransportDisabled signals that the transport has no configured credentials
// and should be skipped gracefully.
var ErrTransportDisabled = errors.New("push transport is not configured")

// Location carries a client-noised WGS-84 coordinate pair for opt-in localized bat-signal events.
type Location struct {
	Lat float64 `json:"lat"`
	Lon float64 `json:"lon"`
}

// NotifyArea defines a center point and radius in meters for PostGIS ST_DWithin bat-signal queries.
type NotifyArea struct {
	Lat          float64 `json:"lat"`
	Lon          float64 `json:"lon"`
	RadiusMeters float64 `json:"radiusMeters"`
}

type Subscription struct {
	ID          string    `json:"id"`
	TopicHash   string    `json:"topicHash"`
	DeviceID    string    `json:"deviceId"`
	Transport   Transport `json:"transport"`
	Endpoint    string    `json:"endpoint"`
	P256DH      string    `json:"p256dh,omitempty"`
	AuthSecret  string    `json:"authSecret,omitempty"`
	APNSSandbox     bool      `json:"apnsSandbox,omitempty"`
	FortunesEnabled bool      `json:"fortunesEnabled,omitempty"`
	TZOffsetMinutes int       `json:"tzOffsetMinutes,omitempty"`
	Location        *Location `json:"location,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
	ExpiresAt   time.Time `json:"expiresAt"`
}

// Announcement is permitted ONLY for public localized event broadcasts (kind == "event")
// targeting a geographic area. Non-event kinds are strictly blind.
type Announcement struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	URL   string `json:"url,omitempty"`
}

type NotifyPayload struct {
	Kind         NotifyKind
	Announcement *Announcement
}

type NotifySummary struct {
	Sent      int `json:"sent"`
	Pruned    int `json:"pruned"`
	Skipped   int `json:"skipped"`
	Failed    int `json:"failed"`
	Throttled int `json:"throttled,omitempty"`
}

var (
	topicHashRe   = regexp.MustCompile(`^[0-9a-f]{16,128}$`)
	deviceIDRe    = regexp.MustCompile(`^[A-Za-z0-9._-]{8,128}$`)
	deviceTokenRe = regexp.MustCompile(`^[A-Za-z0-9._:-]{16,512}$`)
	b64URLRe      = regexp.MustCompile(`^[A-Za-z0-9_-]{16,256}$`)
)

func ValidateTransport(t Transport) error {
	switch t {
	case TransportVAPID, TransportAPNS, TransportFCM, TransportUnifiedPush:
		return nil
	default:
		return errors.New("transport must be one of: vapid, apns, fcm, unifiedpush")
	}
}

func ValidateTopicHash(topic string) error {
	if !topicHashRe.MatchString(topic) {
		return errors.New("topicHash must be 16..128 lowercase hex characters")
	}
	return nil
}

func ValidateDeviceID(id string) error {
	if !deviceIDRe.MatchString(id) {
		return errors.New("deviceId must be 8..128 characters of [A-Za-z0-9._-]")
	}
	return nil
}

func ValidateLocation(loc *Location) error {
	if loc == nil {
		return errors.New("location is required")
	}
	if math.IsNaN(loc.Lat) || math.IsInf(loc.Lat, 0) || loc.Lat < -90 || loc.Lat > 90 {
		return errors.New("location lat must be between -90 and 90")
	}
	if math.IsNaN(loc.Lon) || math.IsInf(loc.Lon, 0) || loc.Lon < -180 || loc.Lon > 180 {
		return errors.New("location lon must be between -180 and 180")
	}
	return nil
}

func ValidateNotifyArea(area *NotifyArea) error {
	if area == nil {
		return errors.New("area is required for event notifications")
	}
	if err := ValidateLocation(&Location{Lat: area.Lat, Lon: area.Lon}); err != nil {
		return err
	}
	if math.IsNaN(area.RadiusMeters) || math.IsInf(area.RadiusMeters, 0) ||
		area.RadiusMeters <= 0 || area.RadiusMeters > MaxRadiusMeters {
		return fmt.Errorf("area radiusMeters must be > 0 and <= %d", MaxRadiusMeters)
	}
	return nil
}

// HaversineMeters returns the great-circle distance in meters between two WGS-84 coordinates.
func HaversineMeters(lat1, lon1, lat2, lon2 float64) float64 {
	const earthRadiusMeters = 6_371_008.8
	const degToRad = math.Pi / 180
	dLat := (lat2 - lat1) * degToRad
	dLon := (lon2 - lon1) * degToRad
	rLat1 := lat1 * degToRad
	rLat2 := lat2 * degToRad
	sinDLat := math.Sin(dLat / 2)
	sinDLon := math.Sin(dLon / 2)
	a := sinDLat*sinDLat + math.Cos(rLat1)*math.Cos(rLat2)*sinDLon*sinDLon
	if a > 1 {
		a = 1
	}
	return 2 * earthRadiusMeters * math.Asin(math.Sqrt(a))
}

func ValidateNotifyKind(kind NotifyKind) error {
	switch kind {
	case KindACN, KindAccount, KindSync, KindEvent, KindPayReq:
		return nil
	default:
		return errors.New("kind must be one of: acn, account, sync, event, payreq")
	}
}

func ValidateAnnouncement(a *Announcement) error {
	if a == nil {
		return nil
	}
	title := strings.TrimSpace(a.Title)
	body := strings.TrimSpace(a.Body)
	if title == "" || len(title) > MaxAnnouncementTitle {
		return fmt.Errorf("announcement title must be 1..%d bytes", MaxAnnouncementTitle)
	}
	if body == "" || len(body) > MaxAnnouncementBody {
		return fmt.Errorf("announcement body must be 1..%d bytes", MaxAnnouncementBody)
	}
	if a.URL != "" {
		if len(a.URL) > MaxAnnouncementURL {
			return fmt.Errorf("announcement url must be <= %d bytes", MaxAnnouncementURL)
		}
		parsed, err := url.Parse(a.URL)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
			return errors.New("announcement url must be a valid https:// URL without credentials")
		}
	}
	return nil
}

func ValidateEndpointForTransport(transport Transport, endpoint, p256dh, authSecret string, allowPrivate bool) error {
	if endpoint == "" || len(endpoint) > MaxEndpointLength {
		return errors.New("endpoint is required and must be <= 2048 bytes")
	}
	switch transport {
	case TransportVAPID, TransportUnifiedPush:
		if err := ValidatePushEndpointURL(endpoint, allowPrivate); err != nil {
			return err
		}
		if (p256dh != "") != (authSecret != "") {
			return errors.New("p256dh and authSecret must both be set or both be omitted")
		}
		if p256dh != "" && !b64URLRe.MatchString(p256dh) {
			return errors.New("p256dh must be base64url encoded")
		}
		if authSecret != "" && !b64URLRe.MatchString(authSecret) {
			return errors.New("authSecret must be base64url encoded")
		}
		return nil
	case TransportAPNS, TransportFCM:
		if !deviceTokenRe.MatchString(endpoint) {
			return errors.New("device token has invalid format")
		}
		return nil
	default:
		return ValidateTransport(transport)
	}
}

// ValidatePushEndpointURL enforces HTTPS and blocks loopback, private, link-local,
// and internal hostnames/IPs to prevent SSRF via user-supplied push endpoints.
func ValidatePushEndpointURL(rawURL string, allowPrivate bool) error {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return errors.New("push endpoint must be a valid URL")
	}
	if parsed.User != nil {
		return errors.New("push endpoint must not contain userinfo")
	}
	if parsed.Host == "" {
		return errors.New("push endpoint must include a host")
	}
	if !allowPrivate && parsed.Scheme != "https" {
		return errors.New("push endpoint must use https://")
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return errors.New("push endpoint must use https://")
	}
	if allowPrivate {
		return nil
	}
	host := strings.ToLower(strings.TrimSuffix(parsed.Hostname(), "."))
	if host == "" || host == "localhost" ||
		strings.HasSuffix(host, ".localhost") ||
		strings.HasSuffix(host, ".local") ||
		strings.HasSuffix(host, ".internal") ||
		strings.HasSuffix(host, ".cluster.local") {
		return errors.New("push endpoint host is not allowed")
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		if isBlockedIP(addr) {
			return errors.New("push endpoint IP address is not allowed")
		}
	}
	return nil
}

func isBlockedIP(addr netip.Addr) bool {
	addr = addr.Unmap()
	return !addr.IsValid() ||
		addr.IsLoopback() ||
		addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() ||
		addr.IsMulticast() ||
		addr.IsUnspecified()
}

// NewSSRFSafeHTTPClient returns an HTTP client whose dialer rejects private/loopback/link-local
// resolved IPs (defense in depth against DNS rebinding SSRF) unless allowPrivate is true.
func NewSSRFSafeHTTPClient(timeout time.Duration, allowPrivate bool) *http.Client {
	dialer := &net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		ForceAttemptHTTP2:   true,
		MaxIdleConns:        64,
		IdleConnTimeout:     60 * time.Second,
		TLSHandshakeTimeout: 5 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if allowPrivate {
				return dialer.DialContext(ctx, network, addr)
			}
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
			if err != nil || len(ips) == 0 {
				return nil, errors.New("push endpoint DNS resolution failed")
			}
			for _, ip := range ips {
				if isBlockedIP(ip) {
					return nil, errors.New("push endpoint resolved to a blocked IP address")
				}
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].String(), port))
		},
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			// Never follow redirects from untrusted push endpoints (prevents redirect-based SSRF).
			return http.ErrUseLastResponse
		},
	}
}

// MarshalPayload produces the canonical JSON payload for Web Push / UnifiedPush.
// Non-event kinds are strictly blind wake-up nudges with zero user/wallet metadata.
func (p NotifyPayload) MarshalPayload() ([]byte, error) {
	if (p.Kind == KindEvent || p.Kind == KindFortune) && p.Announcement != nil {
		eventName := "announcement"
		if p.Kind == KindFortune {
			eventName = "fortune"
		}
		body := map[string]any{
			"v":     1,
			"event": eventName,
			"kind":  string(p.Kind),
			"title": strings.TrimSpace(p.Announcement.Title),
			"body":  strings.TrimSpace(p.Announcement.Body),
		}
		if p.Announcement.URL != "" {
			body["url"] = p.Announcement.URL
		}
		return json.Marshal(body)
	}
	return json.Marshal(map[string]any{
		"v":     1,
		"event": "new_activity",
		"kind":  string(p.Kind),
	})
}
