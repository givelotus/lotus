// Package vasehandles is the Vase signed @handle directory: self-authenticating
// records that a wallet key signs and anyone can verify. It moved here from the
// retired standalone Vase server and keeps that server's wire format and paths.
package vasehandles

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"math"
	"net/http"
	"strings"
	"time"
)

const (
	// DefaultMaxBodyBytes strictly bounds request payloads on write endpoints.
	DefaultMaxBodyBytes int64 = 4096
	// DefaultMaxClockSkew is the maximum allowed difference between request timestamp and server time.
	DefaultMaxClockSkew = 5 * time.Minute
	// DefaultRateLimit is the default sustained requests/second allowed per client IP.
	DefaultRateLimit float64 = 10
	// DefaultRateBurst is the default token-bucket burst size per client IP.
	DefaultRateBurst float64 = 20
)

// Config configures the handle directory routes.
type Config struct {
	Store        HandleStore
	Now          func() time.Time
	MaxClockSkew time.Duration
	MaxBodyBytes int64
	RateLimit    float64
	RateBurst    float64
	// ClientIP names the caller for rate limiting. Nil uses the connection's address.
	ClientIP func(*http.Request) string
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	body, err := json.Marshal(value)
	if err != nil {
		http.Error(w, "unable to encode response", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// Register mounts the handle directory:
//   - GET /v1/handles/{handle} -> returns stored signed HandleRecord (rate-limited)
//   - PUT /v1/handles/{handle} -> validates & stores signed HandleRecord (rate-limited, 4096B body cap)
func Register(mux *http.ServeMux, cfg Config) {
	if cfg.Store == nil {
		cfg.Store = NewMemoryStore()
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.MaxClockSkew <= 0 {
		cfg.MaxClockSkew = DefaultMaxClockSkew
	}
	if cfg.MaxBodyBytes <= 0 {
		cfg.MaxBodyBytes = DefaultMaxBodyBytes
	}
	if cfg.RateLimit <= 0 {
		cfg.RateLimit = DefaultRateLimit
	}
	if cfg.RateBurst <= 0 {
		cfg.RateBurst = DefaultRateBurst
	}

	limiter := NewRateLimiter(cfg.RateLimit, cfg.RateBurst, cfg.Now)
	if cfg.ClientIP != nil {
		limiter.clientIP = cfg.ClientIP
	}

	getHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Handle records are public, signed directory data. Allow credential-free
		// browser GETs from the wallet's separately hosted origin.
		w.Header().Set("Access-Control-Allow-Origin", "*")
		handle := r.PathValue("handle")
		if err := ValidateHandleFormat(handle); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		rec, err := cfg.Store.GetHandle(ctx, handle)
		if errors.Is(err, ErrHandleNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "handle not found"})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "unable to load handle"})
			return
		}
		writeJSON(w, http.StatusOK, rec)
	})

	putHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pathHandle := r.PathValue("handle")
		if err := ValidateHandleForRegistration(pathHandle); err != nil {
			if errors.Is(err, ErrReservedHandle) {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, cfg.MaxBodyBytes)
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()

		var rec HandleRecord
		if err := dec.Decode(&rec); err != nil {
			var maxBytesErr *http.MaxBytesError
			if errors.As(err, &maxBytesErr) {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "request body too large"})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON payload"})
			return
		}
		// Reject trailing tokens after the first JSON object.
		if err := dec.Decode(&struct{}{}); err != io.EOF {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON payload"})
			return
		}

		if rec.Handle != pathHandle {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "body handle must match path handle"})
			return
		}
		if err := ValidatePaymentCode(rec.PaymentCode); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		if rec.Version > 2 || (rec.Version < 2 && rec.PaymentAddress != "") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported handle record version"})
			return
		}
		if rec.Version == 2 {
			if err := ValidatePaymentCode(rec.PaymentAddress); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid payment address"})
				return
			}
		}
		if rec.Seq == 0 || rec.Seq > math.MaxInt64 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "seq must be a positive integer"})
			return
		}

		if rec.Timestamp <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "timestamp outside allowed clock skew window"})
			return
		}
		nowUnix := cfg.Now().UTC().Unix()
		skewSecs := int64(cfg.MaxClockSkew.Seconds())
		if rec.Timestamp < nowUnix-skewSecs || rec.Timestamp > nowUnix+skewSecs {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "timestamp outside allowed clock skew window"})
			return
		}

		rec.PubkeyHex = strings.ToLower(rec.PubkeyHex)
		rec.SignatureHex = strings.ToLower(rec.SignatureHex)

		if err := VerifyHandleSignature(rec); err != nil {
			if errors.Is(err, ErrInvalidPubkey) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid signature"})
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		if err := cfg.Store.UpsertHandle(ctx, rec); err != nil {
			switch {
			case errors.Is(err, ErrHandleOwnerMismatch):
				writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
			case errors.Is(err, ErrHandleReplay):
				writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
			default:
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "unable to store handle"})
			}
			return
		}

		writeJSON(w, http.StatusOK, rec)
	})

	mux.Handle("GET /v1/handles/{handle}", recoverMiddleware(limiter.Middleware(getHandler)))
	mux.Handle("PUT /v1/handles/{handle}", recoverMiddleware(limiter.Middleware(putHandler)))
}

func recoverMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recover() != nil {
				log.Print("request handler panicked")
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal server error"})
			}
		}()
		next.ServeHTTP(w, r)
	})
}
