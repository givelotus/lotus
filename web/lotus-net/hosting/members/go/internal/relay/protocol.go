package relay

import (
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"time"
)

// Protocol & quota constants defined by docs/lotus/wallet-relay-connect.md §3.2.
const (
	MaxFrameBytes      = 65536            // 64 KiB max WebSocket frame & ciphertext size
	MaxTopicMessages   = 32               // Max buffered messages per topic
	MaxTopicBytes      = 262144           // 256 KiB max buffered ciphertext bytes per topic
	MaxSubsPerConn     = 16               // Max concurrent topic subscriptions per WS connection
	DefaultTTLSec      = 300              // 5 minutes default TTL
	MinTTLSec          = 5                // Minimum clamped TTL in seconds
	MaxTTLSec          = 300              // Maximum clamped TTL in seconds
	DefaultPingPeriod  = 25 * time.Second // 25s ping/pong heartbeat interval
	DefaultPongWait    = 60 * time.Second // Read deadline extension on pong
	DefaultWriteWait   = 10 * time.Second // Write deadline per frame
	TopicByteLen       = 32               // 32-byte topic
	TopicHexLen        = 64               // 64 lowercase hex characters
	AuthTagByteLen     = 32               // 32-byte HMAC-SHA256 auth tag
	NumNotifyShards    = 64               // 64 hash-sharded Postgres LISTEN/NOTIFY channels
	DefaultServiceName = "lotus-wallet-relay"
)

// Error codes returned in relay error frames.
const (
	ErrCodeInvalidFrame  = "INVALID_FRAME"
	ErrCodeQuotaExceeded = "QUOTA_EXCEEDED"
	ErrCodeRateLimited   = "RATE_LIMITED"
	ErrCodeNotSubscribed = "NOT_SUBSCRIBED"
	ErrCodeInternalError = "INTERNAL_ERROR"
)

// Sentinel errors returned by brokers and validators.
var (
	ErrQuotaExceeded = errors.New("topic buffer limit reached")
	ErrBrokerClosed  = errors.New("relay broker closed")
)

// ClientFrame represents an inbound JSON frame from a WebSocket client.
type ClientFrame struct {
	Type     string `json:"type"`
	ID       string `json:"id,omitempty"`
	Topic    string `json:"topic,omitempty"`
	AfterSeq int64  `json:"afterSeq,omitempty"`
	Payload  string `json:"payload,omitempty"`
	TTLSec   int    `json:"ttlSec,omitempty"`
	RelaySeq int64  `json:"relaySeq,omitempty"`
	Auth     string `json:"auth,omitempty"`
	TS       int64  `json:"ts,omitempty"`
}

// ServerFrame represents an outbound JSON frame from the relay to a client.
type ServerFrame struct {
	Type        string `json:"type"`
	ID          string `json:"id,omitempty"`
	Topic       string `json:"topic,omitempty"`
	RelaySeq    int64  `json:"relaySeq,omitempty"`
	Payload     string `json:"payload,omitempty"`
	PublishedAt int64  `json:"publishedAt,omitempty"`
	TS          int64  `json:"ts,omitempty"`
	Code        string `json:"code,omitempty"`
	Message     string `json:"message,omitempty"`
}

// ParseTopicHex validates that s is exactly 64 lowercase hexadecimal characters
// and decodes it into a 32-byte topic array.
func ParseTopicHex(s string) ([TopicByteLen]byte, error) {
	var out [TopicByteLen]byte
	if len(s) != TopicHexLen {
		return out, fmt.Errorf("topic must be %d lowercase hex characters", TopicHexLen)
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return out, errors.New("topic must contain only lowercase hex characters")
		}
	}
	if _, err := hex.Decode(out[:], []byte(s)); err != nil {
		return out, err
	}
	return out, nil
}

// FormatTopicHex encodes a 32-byte topic as 64 lowercase hex characters.
func FormatTopicHex(topic [TopicByteLen]byte) string {
	return hex.EncodeToString(topic[:])
}

// DecodePayload decodes an unpadded base64url wire envelope and enforces the
// 64 KiB ciphertext size ceiling.
func DecodePayload(encoded string) ([]byte, error) {
	if encoded == "" {
		return nil, errors.New("payload is required")
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return nil, errors.New("payload must be valid unpadded base64url")
	}
	if len(raw) == 0 {
		return nil, errors.New("payload must not be empty")
	}
	if len(raw) > MaxFrameBytes {
		return nil, fmt.Errorf("payload exceeds maximum %d bytes", MaxFrameBytes)
	}
	return raw, nil
}

// EncodePayload encodes raw ciphertext bytes as unpadded base64url.
func EncodePayload(raw []byte) string {
	return base64.RawURLEncoding.EncodeToString(raw)
}

// ValidateAuthTag verifies that an optional ack auth tag is a valid unpadded
// base64url encoding of a 32-byte HMAC-SHA256 digest.
func ValidateAuthTag(encoded string) error {
	if encoded == "" {
		return nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || len(raw) != AuthTagByteLen {
		return errors.New("auth must be valid unpadded base64url encoding of 32 bytes")
	}
	return nil
}

// ClampTTL normalizes ttlSec to the spec-mandated [5s, 300s] range, defaulting
// to 300s when omitted (0).
func ClampTTL(ttlSec int) time.Duration {
	if ttlSec == 0 {
		return time.Duration(DefaultTTLSec) * time.Second
	}
	if ttlSec < MinTTLSec {
		return time.Duration(MinTTLSec) * time.Second
	}
	if ttlSec > MaxTTLSec {
		return time.Duration(MaxTTLSec) * time.Second
	}
	return time.Duration(ttlSec) * time.Second
}
