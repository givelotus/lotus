package push

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func generateTestECKeyPEM(t *testing.T) string {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate p256 key: %v", err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatalf("marshal pkcs8: %v", err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

func generateTestRSAKeyPEM(t *testing.T) string {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate rsa key: %v", err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatalf("marshal rsa pkcs8: %v", err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

func generateTestWebPushKeys(t *testing.T) (p256dh, auth string) {
	t.Helper()
	priv, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ua key: %v", err)
	}
	secret := make([]byte, 16)
	_, _ = rand.Read(secret)
	return base64.RawURLEncoding.EncodeToString(priv.PublicKey().Bytes()),
		base64.RawURLEncoding.EncodeToString(secret)
}

func TestMultiDeviceFanOutAllTransportsBlindPayload(t *testing.T) {
	var (
		mu             sync.Mutex
		vapidAuth      string
		vapidEncoding  string
		vapidBodyLen   int
		apnsAuth       string
		apnsPushType   string
		apnsBody       map[string]any
		fcmAuth        string
		fcmBody        map[string]any
		upBody         map[string]any
		oauthExchanges int
	)

	vapidSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		vapidAuth = r.Header.Get("Authorization")
		vapidEncoding = r.Header.Get("Content-Encoding")
		vapidBodyLen = len(raw)
		mu.Unlock()
		w.WriteHeader(http.StatusCreated)
	}))
	defer vapidSrv.Close()

	apnsSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		apnsAuth = r.Header.Get("authorization")
		apnsPushType = r.Header.Get("apns-push-type")
		apnsBody = body
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer apnsSrv.Close()

	fcmOAuthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		oauthExchanges++
		mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": "test-fcm-access-token",
			"expires_in":   3600,
		})
	}))
	defer fcmOAuthSrv.Close()

	fcmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		fcmAuth = r.Header.Get("Authorization")
		fcmBody = body
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"name":"projects/lotus-test/messages/1"}`))
	}))
	defer fcmSrv.Close()

	upSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		upBody = body
		mu.Unlock()
		w.WriteHeader(http.StatusCreated)
	}))
	defer upSrv.Close()

	store := NewMemoryStore()
	vapidDisp, err := NewVAPIDDispatcher(VAPIDConfig{
		PrivateKey:            generateTestECKeyPEM(t),
		Subject:               "mailto:ops@lotus.net",
		AllowPrivateEndpoints: true,
	})
	if err != nil {
		t.Fatalf("NewVAPIDDispatcher: %v", err)
	}
	apnsDisp, err := NewAPNSDispatcher(APNSConfig{
		KeyPEM:     generateTestECKeyPEM(t),
		KeyID:      "KEYID12345",
		TeamID:     "TEAMID1234",
		BundleID:   "net.lotus.vase",
		ProdURL:    apnsSrv.URL,
		SandboxURL: apnsSrv.URL,
	})
	if err != nil {
		t.Fatalf("NewAPNSDispatcher: %v", err)
	}
	saJSON, _ := json.Marshal(map[string]string{
		"project_id":   "lotus-test",
		"client_email": "push@lotus-test.iam.gserviceaccount.com",
		"private_key":  generateTestRSAKeyPEM(t),
		"token_uri":    fcmOAuthSrv.URL,
	})
	fcmDisp, err := NewFCMDispatcher(FCMConfig{
		ProjectID:          "lotus-test",
		ServiceAccountJSON: string(saJSON),
		TokenURL:           fcmOAuthSrv.URL,
		EndpointBase:       fcmSrv.URL,
	})
	if err != nil {
		t.Fatalf("NewFCMDispatcher: %v", err)
	}
	upDisp := NewUnifiedPushDispatcher(UnifiedPushConfig{AllowPrivateEndpoints: true})

	h := NewHandler(HandlerConfig{
		Store: store,
		Dispatcher: &Dispatcher{
			Store:       store,
			VAPID:       vapidDisp,
			APNS:        apnsDisp,
			FCM:         fcmDisp,
			UnifiedPush: upDisp,
		},
		NotifyToken:           "super-secret-notify-token",
		AllowPrivateEndpoints: true,
	})
	mux := http.NewServeMux()
	h.Register(mux)

	// 1. Check GET /api/v1/push/vapid-public-key advertises key and all 4 transports
	keyRec := httptest.NewRecorder()
	mux.ServeHTTP(keyRec, httptest.NewRequest(http.MethodGet, "/api/v1/push/vapid-public-key", nil))
	if keyRec.Code != http.StatusOK {
		t.Fatalf("vapid-public-key status = %d", keyRec.Code)
	}
	var keyResp struct {
		VAPIDPublicKey string      `json:"vapidPublicKey"`
		Transports     []Transport `json:"transports"`
	}
	_ = json.NewDecoder(keyRec.Body).Decode(&keyResp)
	if keyResp.VAPIDPublicKey == "" || len(keyResp.Transports) != 4 {
		t.Fatalf("unexpected vapid-public-key response: %+v", keyResp)
	}

	// 2. Register 4 devices (VAPID, APNs, FCM, UnifiedPush) on the same ACN topicHash
	acnTopic := strings.Repeat("a", 64)
	p256dh, authSec := generateTestWebPushKeys(t)
	regs := []map[string]any{
		{
			"deviceId":   "web-pwa-device-1",
			"transport":  "vapid",
			"endpoint":   vapidSrv.URL + "/webpush/1",
			"p256dh":     p256dh,
			"authSecret": authSec,
			"topics":     []string{acnTopic},
		},
		{
			"deviceId":    "ios-dart-device-1",
			"transport":   "apns",
			"endpoint":    strings.Repeat("b", 64),
			"apnsSandbox": true,
			"topics":      []string{acnTopic},
		},
		{
			"deviceId":  "android-dart-device-1",
			"transport": "fcm",
			"endpoint":  "fcm-token-android-1234567890",
			"topics":    []string{acnTopic},
		},
		{
			"deviceId":  "unifiedpush-device-1",
			"transport": "unifiedpush",
			"endpoint":  upSrv.URL + "/up/1",
			"topics":    []string{acnTopic},
		},
	}
	for _, reg := range regs {
		raw, _ := json.Marshal(reg)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/push/subscriptions", bytes.NewReader(raw)))
		if rec.Code != http.StatusOK {
			t.Fatalf("register %v failed: %d %s", reg["deviceId"], rec.Code, rec.Body.String())
		}
	}

	// 3. Fan-out blind ACN nudge across all 4 devices
	notifyReqBody, _ := json.Marshal(map[string]any{
		"topicHash": acnTopic,
		"kind":      "acn",
	})
	notifyReq := httptest.NewRequest(http.MethodPost, "/api/v1/push/notify", bytes.NewReader(notifyReqBody))
	notifyReq.Header.Set("Authorization", "Bearer super-secret-notify-token")
	notifyRec := httptest.NewRecorder()
	mux.ServeHTTP(notifyRec, notifyReq)
	if notifyRec.Code != http.StatusOK {
		t.Fatalf("notify failed: %d %s", notifyRec.Code, notifyRec.Body.String())
	}
	var summary NotifySummary
	_ = json.NewDecoder(notifyRec.Body).Decode(&summary)
	if summary.Sent != 4 || summary.Pruned != 0 || summary.Failed != 0 || summary.Skipped != 0 {
		t.Fatalf("expected 4 sent, got %+v", summary)
	}

	// Verify VAPID JWT + aes128gcm encryption
	if !strings.HasPrefix(vapidAuth, "vapid t=") || vapidEncoding != "aes128gcm" || vapidBodyLen < 90 {
		t.Fatalf("unexpected VAPID delivery: auth=%q enc=%q len=%d", vapidAuth, vapidEncoding, vapidBodyLen)
	}
	// Verify APNs blind background push
	if !strings.HasPrefix(apnsAuth, "bearer ") || apnsPushType != "background" {
		t.Fatalf("unexpected APNs headers: auth=%q type=%q", apnsAuth, apnsPushType)
	}
	aps, _ := apnsBody["aps"].(map[string]any)
	if aps["content-available"] != float64(1) || aps["alert"] != nil {
		t.Fatalf("expected blind APNs content-available payload, got %+v", apnsBody)
	}
	// Verify FCM OAuth2 + blind data-only payload
	if fcmAuth != "Bearer test-fcm-access-token" || oauthExchanges != 1 {
		t.Fatalf("unexpected FCM auth: %q exchanges=%d", fcmAuth, oauthExchanges)
	}
	fcmMsg, _ := fcmBody["message"].(map[string]any)
	if fcmMsg["notification"] != nil {
		t.Fatalf("expected blind FCM data-only payload, got %+v", fcmBody)
	}
	// Verify UnifiedPush blind wake-up
	if upBody["event"] != "new_activity" || upBody["kind"] != "acn" {
		t.Fatalf("unexpected UnifiedPush payload: %+v", upBody)
	}
}

func TestDeadSubscriptionPruning(t *testing.T) {
	goneSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusGone)
	}))
	defer goneSrv.Close()

	apnsUnregSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"reason":"Unregistered"}`))
	}))
	defer apnsUnregSrv.Close()

	fcmOAuthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "tok", "expires_in": 3600})
	}))
	defer fcmOAuthSrv.Close()

	fcmUnregSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}`))
	}))
	defer fcmUnregSrv.Close()

	store := NewMemoryStore()
	vapidDisp, _ := NewVAPIDDispatcher(VAPIDConfig{
		PrivateKey:            generateTestECKeyPEM(t),
		AllowPrivateEndpoints: true,
	})
	apnsDisp, _ := NewAPNSDispatcher(APNSConfig{
		KeyPEM:     generateTestECKeyPEM(t),
		KeyID:      "KEYID12345",
		TeamID:     "TEAMID1234",
		BundleID:   "net.lotus.vase",
		ProdURL:    apnsUnregSrv.URL,
		SandboxURL: apnsUnregSrv.URL,
	})
	saJSON, _ := json.Marshal(map[string]string{
		"project_id":   "lotus-test",
		"client_email": "push@lotus-test.iam.gserviceaccount.com",
		"private_key":  generateTestRSAKeyPEM(t),
		"token_uri":    fcmOAuthSrv.URL,
	})
	fcmDisp, _ := NewFCMDispatcher(FCMConfig{
		ProjectID:          "lotus-test",
		ServiceAccountJSON: string(saJSON),
		TokenURL:           fcmOAuthSrv.URL,
		EndpointBase:       fcmUnregSrv.URL,
	})
	upDisp := NewUnifiedPushDispatcher(UnifiedPushConfig{AllowPrivateEndpoints: true})

	disp := &Dispatcher{
		Store:       store,
		VAPID:       vapidDisp,
		APNS:        apnsDisp,
		FCM:         fcmDisp,
		UnifiedPush: upDisp,
	}

	topic := strings.Repeat("c", 64)
	h := NewHandler(HandlerConfig{
		Store:                 store,
		Dispatcher:            disp,
		NotifyToken:           "tok",
		AllowPrivateEndpoints: true,
	})
	mux := http.NewServeMux()
	h.Register(mux)

	for _, reg := range []map[string]any{
		{"deviceId": "dead-vapid-1", "transport": "vapid", "endpoint": goneSrv.URL + "/v1", "topics": []string{topic}},
		{"deviceId": "dead-apns-1", "transport": "apns", "endpoint": strings.Repeat("d", 64), "topics": []string{topic}},
		{"deviceId": "dead-fcm-1", "transport": "fcm", "endpoint": "dead-fcm-token-12345678", "topics": []string{topic}},
		{"deviceId": "dead-up-1", "transport": "unifiedpush", "endpoint": goneSrv.URL + "/up1", "topics": []string{topic}},
	} {
		raw, _ := json.Marshal(reg)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/push/subscriptions", bytes.NewReader(raw)))
		if rec.Code != http.StatusOK {
			t.Fatalf("register failed: %d %s", rec.Code, rec.Body.String())
		}
	}

	notifyBody, _ := json.Marshal(map[string]any{"topicHash": topic, "kind": "sync"})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/push/notify", bytes.NewReader(notifyBody))
	req.Header.Set("Authorization", "Bearer tok")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	var summary NotifySummary
	_ = json.NewDecoder(rec.Body).Decode(&summary)
	if summary.Pruned != 4 || summary.Sent != 0 {
		t.Fatalf("expected 4 pruned, got %+v", summary)
	}
	remaining, _ := store.ListByTopic(context.Background(), topic, h.now())
	if len(remaining) != 0 {
		t.Fatalf("expected 0 remaining after pruning, got %d", len(remaining))
	}
}

func TestSSRFRejectionOnPushEndpoints(t *testing.T) {
	store := NewMemoryStore()
	h := NewHandler(HandlerConfig{
		Store:                 store,
		Dispatcher:            &Dispatcher{Store: store, UnifiedPush: NewUnifiedPushDispatcher(UnifiedPushConfig{})},
		NotifyToken:           "tok",
		AllowPrivateEndpoints: false, // Production SSRF enforcement enabled
	})
	mux := http.NewServeMux()
	h.Register(mux)

	badEndpoints := []string{
		"http://push.example.com/notify",
		"https://127.0.0.1/notify",
		"https://10.0.0.5/notify",
		"https://169.254.169.254/latest/meta-data",
		"https://localhost:8443/notify",
		"https://citizens.lotus-staging.svc.cluster.local/notify",
		"https://user:pass@push.example.com/notify",
	}
	topic := strings.Repeat("e", 64)
	for _, ep := range badEndpoints {
		raw, _ := json.Marshal(map[string]any{
			"deviceId":  "ssrf-device-1",
			"transport": "unifiedpush",
			"endpoint":  ep,
			"topics":    []string{topic},
		})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/push/subscriptions", bytes.NewReader(raw)))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for SSRF endpoint %q, got %d", ep, rec.Code)
		}
	}
}

func TestPostGISLocationRadiusBatSignalAndBlindInvariant(t *testing.T) {
	// Verify pure-Postgres lat/lon schema declarations (no PostGIS superuser extension required)
	if strings.Contains(strings.ToLower(SchemaSQL), "postgis") {
		t.Fatalf("SchemaSQL must not require postgis superuser extension")
	}
	for _, want := range []string{
		"lat DOUBLE PRECISION NOT NULL",
		"lon DOUBLE PRECISION NOT NULL",
		"idx_push_device_locations_lat_lon",
	} {
		if !strings.Contains(SchemaSQL, want) {
			t.Fatalf("SchemaSQL missing %q", want)
		}
	}

	var (
		mu       sync.Mutex
		received []string
		payloads []map[string]any
	)
	upSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		received = append(received, r.URL.Path)
		payloads = append(payloads, body)
		mu.Unlock()
		w.WriteHeader(http.StatusCreated)
	}))
	defer upSrv.Close()

	store := NewMemoryStore()
	h := NewHandler(HandlerConfig{
		Store:                 store,
		Dispatcher:            &Dispatcher{Store: store, UnifiedPush: NewUnifiedPushDispatcher(UnifiedPushConfig{AllowPrivateEndpoints: true})},
		NotifyToken:           "secret-tok",
		AllowPrivateEndpoints: true,
	})
	mux := http.NewServeMux()
	h.Register(mux)

	topic := strings.Repeat("f", 64)

	// (a) Out-of-range coordinates MUST be rejected with 400
	for _, badLoc := range []map[string]float64{
		{"lat": 91, "lon": -122.4},
		{"lat": -91, "lon": 0},
		{"lat": 37.7, "lon": 181},
		{"lat": 37.7, "lon": -181},
	} {
		raw, _ := json.Marshal(map[string]any{
			"deviceId":  "loc-bad-device-1",
			"transport": "unifiedpush",
			"endpoint":  upSrv.URL + "/bad",
			"topics":    []string{topic},
			"location":  badLoc,
		})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/push/subscriptions", bytes.NewReader(raw)))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for invalid location %v, got %d", badLoc, rec.Code)
		}
	}

	// Register:
	// - SF device (37.7749, -122.4194) with 2 topics -> inside 50 km radius, receives 1 bat-signal
	// - Oakland device (37.8044, -122.2712, ~13 km away) location-only -> inside 50 km radius, receives 1 bat-signal
	// - LA device (34.0522, -118.2437, ~559 km away) -> outside 50 km radius, receives 0
	// - Opted-out device (no location) -> receives 0
	for _, reg := range []map[string]any{
		{
			"deviceId":  "loc-sf-device-1",
			"transport": "unifiedpush",
			"endpoint":  upSrv.URL + "/sf",
			"topics":    []string{topic, strings.Repeat("1", 64)},
			"location":  map[string]float64{"lat": 37.7749, "lon": -122.4194},
		},
		{
			"deviceId":  "loc-oak-device-1",
			"transport": "unifiedpush",
			"endpoint":  upSrv.URL + "/oakland",
			"location":  map[string]float64{"lat": 37.8044, "lon": -122.2712},
		},
		{
			"deviceId":  "loc-la-device-1",
			"transport": "unifiedpush",
			"endpoint":  upSrv.URL + "/la",
			"location":  map[string]float64{"lat": 34.0522, "lon": -118.2437},
		},
		{
			"deviceId":  "loc-optout-1",
			"transport": "unifiedpush",
			"endpoint":  upSrv.URL + "/optout",
			"topics":    []string{topic},
		},
	} {
		raw, _ := json.Marshal(reg)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/push/subscriptions", bytes.NewReader(raw)))
		if rec.Code != http.StatusOK {
			t.Fatalf("register %v failed: %d %s", reg["deviceId"], rec.Code, rec.Body.String())
		}
	}

	// (b) Bat-signal event within 50 km of downtown SF reaches SF + Oakland ONLY (not LA or opt-out)
	eventBody, _ := json.Marshal(map[string]any{
		"area": map[string]float64{
			"lat":          37.78,
			"lon":          -122.42,
			"radiusMeters": 50_000,
		},
		"kind": "event",
		"announcement": map[string]string{
			"title": "Lotus SF Meetup",
			"body":  "Join builders tonight at 7pm.",
			"url":   "https://lotus.net/events/sf",
		},
	})
	eventReq := httptest.NewRequest(http.MethodPost, "/api/v1/push/notify", bytes.NewReader(eventBody))
	eventReq.Header.Set("Authorization", "Bearer secret-tok")
	eventRec := httptest.NewRecorder()
	mux.ServeHTTP(eventRec, eventReq)
	if eventRec.Code != http.StatusOK {
		t.Fatalf("event notify failed: %d %s", eventRec.Code, eventRec.Body.String())
	}
	var summary NotifySummary
	_ = json.NewDecoder(eventRec.Body).Decode(&summary)
	if summary.Sent != 2 || len(received) != 2 {
		t.Fatalf("expected 2 deliveries (/sf and /oakland), got summary=%+v received=%v", summary, received)
	}
	gotSet := map[string]bool{received[0]: true, received[1]: true}
	if !gotSet["/sf"] || !gotSet["/oakland"] {
		t.Fatalf("expected /sf and /oakland, got %v", received)
	}
	if payloads[0]["title"] != "Lotus SF Meetup" || payloads[0]["url"] != "https://lotus.net/events/sf" {
		t.Fatalf("unexpected announcement payload: %+v", payloads[0])
	}

	// (c) Invalid radiusMeters rejected with 400
	for _, badRadius := range []float64{0, -100, MaxRadiusMeters + 1} {
		badArea, _ := json.Marshal(map[string]any{
			"area": map[string]float64{"lat": 37.78, "lon": -122.42, "radiusMeters": badRadius},
			"kind": "event",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/push/notify", bytes.NewReader(badArea))
		req.Header.Set("Authorization", "Bearer secret-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for radiusMeters=%v, got %d", badRadius, rec.Code)
		}
	}

	// (d) Non-event notifications (acn/sync/account) MUST reject any announcement or area
	for _, kind := range []string{"acn", "sync", "account"} {
		badNotify, _ := json.Marshal(map[string]any{
			"topicHash": topic,
			"kind":      kind,
			"announcement": map[string]string{
				"title": "You received 100 XPI",
				"body":  "Should be rejected",
			},
		})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/push/notify", bytes.NewReader(badNotify))
		req.Header.Set("Authorization", "Bearer secret-tok")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for announcement on kind=%s, got %d", kind, rec.Code)
		}
	}

	// (e) Event announcement with non-https URL MUST be rejected
	badURLNotify, _ := json.Marshal(map[string]any{
		"area": map[string]float64{"lat": 37.78, "lon": -122.42, "radiusMeters": 10_000},
		"kind": "event",
		"announcement": map[string]string{
			"title": "Bad link",
			"body":  "Insecure",
			"url":   "http://lotus.net/events/sf",
		},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/push/notify", bytes.NewReader(badURLNotify))
	req.Header.Set("Authorization", "Bearer secret-tok")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for non-https announcement url, got %d", rec.Code)
	}

	// (f) Unauthorized notify returns 401
	unauthReq := httptest.NewRequest(http.MethodPost, "/api/v1/push/notify", bytes.NewReader(eventBody))
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without bearer token, got %d", unauthRec.Code)
	}

	// (g) DELETE unregisters device and its location
	delRec := httptest.NewRecorder()
	mux.ServeHTTP(delRec, httptest.NewRequest(http.MethodDelete, "/api/v1/push/subscriptions/loc-sf-device-1", nil))
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete failed: %d %s", delRec.Code, delRec.Body.String())
	}
	remaining, _ := store.ListWithinRadius(context.Background(), NotifyArea{Lat: 37.78, Lon: -122.42, RadiusMeters: 50_000}, h.now())
	if len(remaining) != 1 || remaining[0].DeviceID != "loc-oak-device-1" {
		t.Fatalf("expected only loc-oak-device-1 remaining after DELETE, got %+v", remaining)
	}
}
