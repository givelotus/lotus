package push

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/crypto/hkdf"
)

type VAPIDConfig struct {
	// PrivateKey may be a PEM-encoded EC/PKCS8 P-256 private key or a raw 32-byte base64url scalar.
	PrivateKey string
	// PublicKey is optional when PrivateKey is provided (derived automatically as 65-byte uncompressed base64url).
	PublicKey string
	// Subject is a mailto: or https:// contact URI (e.g. "mailto:ops@lotus.net").
	Subject               string
	HTTPClient            *http.Client
	AllowPrivateEndpoints bool
}

type VAPIDDispatcher struct {
	privateKey   *ecdsa.PrivateKey
	publicKeyB64 string
	subject      string
	client       *http.Client
	allowPrivate bool
}

func NewVAPIDDispatcher(cfg VAPIDConfig) (*VAPIDDispatcher, error) {
	if strings.TrimSpace(cfg.PrivateKey) == "" {
		return nil, nil
	}
	priv, err := parseP256PrivateKey(cfg.PrivateKey)
	if err != nil {
		return nil, fmt.Errorf("invalid VAPID private key: %w", err)
	}
	ecdhPub, err := priv.PublicKey.ECDH()
	if err != nil {
		return nil, fmt.Errorf("derive VAPID public key: %w", err)
	}
	pubB64 := base64.RawURLEncoding.EncodeToString(ecdhPub.Bytes())
	if cfg.PublicKey != "" && strings.TrimSpace(cfg.PublicKey) != pubB64 {
		return nil, errors.New("VAPID public key does not match private key")
	}
	subject := strings.TrimSpace(cfg.Subject)
	if subject == "" {
		subject = "mailto:ops@lotus.net"
	}
	client := cfg.HTTPClient
	if client == nil {
		client = NewSSRFSafeHTTPClient(10*time.Second, cfg.AllowPrivateEndpoints)
	}
	return &VAPIDDispatcher{
		privateKey:   priv,
		publicKeyB64: pubB64,
		subject:      subject,
		client:       client,
		allowPrivate: cfg.AllowPrivateEndpoints,
	}, nil
}

func (v *VAPIDDispatcher) PublicKey() string {
	if v == nil {
		return ""
	}
	return v.publicKeyB64
}

func (v *VAPIDDispatcher) Send(ctx context.Context, sub Subscription, payload NotifyPayload) error {
	if v == nil {
		return ErrTransportDisabled
	}
	if err := ValidatePushEndpointURL(sub.Endpoint, v.allowPrivate); err != nil {
		return err
	}
	parsed, err := url.Parse(sub.Endpoint)
	if err != nil {
		return err
	}
	aud := parsed.Scheme + "://" + parsed.Host
	jwtToken, err := v.signJWT(aud, time.Now().UTC().Add(12*time.Hour))
	if err != nil {
		return err
	}

	var body []byte
	var contentEncoding string
	if sub.P256DH != "" && sub.AuthSecret != "" {
		plaintext, err := payload.MarshalPayload()
		if err != nil {
			return err
		}
		body, err = encryptWebPushAES128GCM(plaintext, sub.P256DH, sub.AuthSecret)
		if err != nil {
			return err
		}
		contentEncoding = "aes128gcm"
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, sub.Endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("TTL", "86400")
	req.Header.Set("Urgency", "normal")
	req.Header.Set("Authorization", fmt.Sprintf("vapid t=%s, k=%s", jwtToken, v.publicKeyB64))
	if contentEncoding != "" {
		req.Header.Set("Content-Encoding", contentEncoding)
		req.Header.Set("Content-Type", "application/octet-stream")
	}

	resp, err := v.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))

	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
		return ErrDeadSubscription
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("vapid push failed with HTTP %d", resp.StatusCode)
	}
	return nil
}

func (v *VAPIDDispatcher) signJWT(aud string, exp time.Time) (string, error) {
	header, _ := json.Marshal(map[string]string{
		"typ": "JWT",
		"alg": "ES256",
	})
	claims, _ := json.Marshal(map[string]any{
		"aud": aud,
		"exp": exp.Unix(),
		"sub": v.subject,
	})
	return signES256JWT(v.privateKey, header, claims)
}

func signES256JWT(priv *ecdsa.PrivateKey, headerJSON, claimsJSON []byte) (string, error) {
	signingInput := base64.RawURLEncoding.EncodeToString(headerJSON) + "." +
		base64.RawURLEncoding.EncodeToString(claimsJSON)
	digest := sha256.Sum256([]byte(signingInput))
	r, s, err := ecdsa.Sign(rand.Reader, priv, digest[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

// encryptWebPushAES128GCM encrypts plaintext according to RFC 8291 (aes128gcm content coding).
func encryptWebPushAES128GCM(plaintext []byte, p256dhB64, authB64 string) ([]byte, error) {
	uaPubBytes, err := decodeBase64URL(p256dhB64)
	if err != nil {
		return nil, fmt.Errorf("decode p256dh: %w", err)
	}
	authSecret, err := decodeBase64URL(authB64)
	if err != nil {
		return nil, fmt.Errorf("decode authSecret: %w", err)
	}
	if len(authSecret) != 16 {
		return nil, errors.New("authSecret must be 16 bytes")
	}

	curve := ecdh.P256()
	uaPub, err := curve.NewPublicKey(uaPubBytes)
	if err != nil {
		return nil, fmt.Errorf("invalid p256dh public key: %w", err)
	}
	asPriv, err := curve.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	asPubBytes := asPriv.PublicKey().Bytes()

	ecdhSecret, err := asPriv.ECDH(uaPub)
	if err != nil {
		return nil, err
	}

	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}

	// RFC 8291 Section 3.3: IKM = HKDF-SHA-256(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\x00" || ua_public || as_public, L=32)
	keyInfo := make([]byte, 0, len("WebPush: info\x00")+len(uaPubBytes)+len(asPubBytes))
	keyInfo = append(keyInfo, "WebPush: info\x00"...)
	keyInfo = append(keyInfo, uaPubBytes...)
	keyInfo = append(keyInfo, asPubBytes...)
	ikm := make([]byte, 32)
	if _, err := io.ReadFull(hkdf.New(sha256.New, ecdhSecret, authSecret, keyInfo), ikm); err != nil {
		return nil, err
	}

	// RFC 8188 CEK (16 bytes) and Nonce (12 bytes)
	cek := make([]byte, 16)
	if _, err := io.ReadFull(hkdf.New(sha256.New, ikm, salt, []byte("Content-Encoding: aes128gcm\x00")), cek); err != nil {
		return nil, err
	}
	nonce := make([]byte, 12)
	if _, err := io.ReadFull(hkdf.New(sha256.New, ikm, salt, []byte("Content-Encoding: nonce\x00")), nonce); err != nil {
		return nil, err
	}

	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}

	// RFC 8188 record delimiter 0x02 for final record
	padded := make([]byte, len(plaintext)+1)
	copy(padded, plaintext)
	padded[len(plaintext)] = 0x02
	ciphertext := gcm.Seal(nil, nonce, padded, nil)

	// RFC 8188 header: salt (16) || rs (4, uint32be=4096) || idlen (1) || keyid (65) || ciphertext
	out := make([]byte, 0, 16+4+1+len(asPubBytes)+len(ciphertext))
	out = append(out, salt...)
	var rs [4]byte
	binary.BigEndian.PutUint32(rs[:], 4096)
	out = append(out, rs[:]...)
	out = append(out, byte(len(asPubBytes)))
	out = append(out, asPubBytes...)
	out = append(out, ciphertext...)
	return out, nil
}

func decodeBase64URL(raw string) ([]byte, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "=")
	return base64.RawURLEncoding.DecodeString(trimmed)
}

func parseP256PrivateKey(raw string) (*ecdsa.PrivateKey, error) {
	trimmed := strings.TrimSpace(raw)
	if strings.Contains(trimmed, "BEGIN") {
		block, _ := pem.Decode([]byte(trimmed))
		if block == nil {
			return nil, errors.New("invalid PEM block")
		}
		if key, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
			ec, ok := key.(*ecdsa.PrivateKey)
			if !ok || ec.Curve != elliptic.P256() {
				return nil, errors.New("PKCS8 key is not P-256 ECDSA")
			}
			return ec, nil
		}
		ec, err := x509.ParseECPrivateKey(block.Bytes)
		if err != nil {
			return nil, err
		}
		if ec.Curve != elliptic.P256() {
			return nil, errors.New("EC key is not P-256")
		}
		return ec, nil
	}
	dBytes, err := decodeBase64URL(trimmed)
	if err != nil || len(dBytes) != 32 {
		return nil, errors.New("expected 32-byte base64url P-256 private key or PEM")
	}
	ecdhKey, err := ecdh.P256().NewPrivateKey(dBytes)
	if err != nil {
		return nil, err
	}
	pubBytes := ecdhKey.PublicKey().Bytes()
	x := new(big.Int).SetBytes(pubBytes[1:33])
	y := new(big.Int).SetBytes(pubBytes[33:65])
	return &ecdsa.PrivateKey{
		PublicKey: ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y},
		D:         new(big.Int).SetBytes(dBytes),
	}, nil
}
