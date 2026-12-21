package browserconnect

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"strings"
	"testing"
	"time"
)

// signBIP340TestHelper implements deterministic zero-aux BIP-340 signing for unit tests.
func signBIP340TestHelper(skBytes [32]byte, msg32 [32]byte) ([32]byte, [64]byte) {
	d0 := new(big.Int).SetBytes(skBytes[:])
	G := secpPoint{x: secpGx, y: secpGy}
	P := secpScalarMul(G, d0)
	d := new(big.Int).Set(d0)
	if P.y.Bit(0) != 0 {
		d.Sub(secpN, d)
	}
	var pubkey [32]byte
	P.x.FillBytes(pubkey[:])

	var aux [32]byte
	tHash := TaggedHash("BIP0340/aux", aux[:])
	var dBytes [32]byte
	d.FillBytes(dBytes[:])
	var t [32]byte
	for i := 0; i < 32; i++ {
		t[i] = dBytes[i] ^ tHash[i]
	}
	randHash := TaggedHash("BIP0340/nonce", t[:], pubkey[:], msg32[:])
	k0 := new(big.Int).SetBytes(randHash[:])
	k0.Mod(k0, secpN)
	R := secpScalarMul(G, k0)
	k := new(big.Int).Set(k0)
	if R.y.Bit(0) != 0 {
		k.Sub(secpN, k)
	}
	var rxBytes [32]byte
	R.x.FillBytes(rxBytes[:])

	eHash := TaggedHash("BIP0340/challenge", rxBytes[:], pubkey[:], msg32[:])
	e := new(big.Int).SetBytes(eHash[:])
	e.Mod(e, secpN)

	s := new(big.Int).Mul(e, d)
	s.Add(s, k)
	s.Mod(s, secpN)

	var sig [64]byte
	copy(sig[:32], rxBytes[:])
	s.FillBytes(sig[32:])
	return pubkey, sig
}

func TestVerifyBIP340OfficialVector0(t *testing.T) {
	pubSlice, _ := hex.DecodeString("F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9")
	msgSlice, _ := hex.DecodeString("0000000000000000000000000000000000000000000000000000000000000000")
	sigSlice, _ := hex.DecodeString("E907831F80848D1069A5371B402410364BDF1C5F8307B0084C55F1CE2DCA821525F66A4A85EA8B71E482A74F382D2CE5EBEEE8FDB2172F477DF4900D310536C0")
	var pub, msg [32]byte
	var sig [64]byte
	copy(pub[:], pubSlice)
	copy(msg[:], msgSlice)
	copy(sig[:], sigSlice)

	if !VerifyBIP340(pub, msg, sig) {
		t.Fatal("expected official BIP-340 vector 0 to verify")
	}
	sig[63] ^= 0x01
	if VerifyBIP340(pub, msg, sig) {
		t.Fatal("expected tampered signature to fail")
	}
}

func TestCanonical64ByteBIP39Vector(t *testing.T) {
	const (
		origin        = "https://lotus.net"
		nonce         = "0123456789abcdef0123456789abcdef"
		issuedAt      = "2026-12-08T00:00:00Z"
		expiresAt     = "2026-12-08T00:05:00Z"
		action        = "login"
		wantPubHex    = "879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a"
		wantDigestHex = "f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978"
		wantSigHex    = "c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f"
	)

	digest, err := ChallengeDigest(origin, nonce, issuedAt, expiresAt, action, false)
	if err != nil {
		t.Fatalf("ChallengeDigest: %v", err)
	}
	if hex.EncodeToString(digest[:]) != wantDigestHex {
		t.Fatalf("digest mismatch: got %x want %s", digest, wantDigestHex)
	}

	payload, _ := json.Marshal(map[string]any{
		"scheme":    AuthScheme,
		"pubkey":    wantPubHex,
		"signature": wantSigHex,
		"origin":    origin,
		"nonce":     nonce,
		"issuedAt":  issuedAt,
		"expiresAt": expiresAt,
		"action":    action,
		"chainAddresses": map[string]string{
			"eip155:1": "0x0000000000000000000000000000000000000001",
		},
		"customerInfo": map[string]any{
			"name":  "Ada Lovelace",
			"email": "ada@example.org",
		},
	})

	verified, err := VerifyAuth(payload, VerifyAuthOptions{
		ExpectedOrigin: origin,
		Now:            time.Date(2026, 12, 8, 0, 1, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("VerifyAuth failed: %v", err)
	}
	if verified.Pubkey != wantPubHex || verified.DigestHex != wantDigestHex {
		t.Fatalf("unexpected verified result: %+v", verified)
	}
	if verified.ChainAddresses["eip155:1"] == "" {
		t.Fatal("expected unauthenticated chainAddresses to be preserved")
	}
	if verified.CustomerInfo == nil || verified.CustomerInfo.Email != "ada@example.org" {
		t.Fatal("expected unauthenticated customerInfo to be preserved")
	}
}

func TestCanonical32ByteRoot32Vector(t *testing.T) {
	// Canonical 32-byte root32 golden vector from docs/lotus/browser-connect.md
	// Seed: 000102...1f, origin: https://example.org, index: 0
	// Path: m/13'/1487562129'/1744981026'/2145194563'/2089401305'
	const (
		origin        = "https://example.org"
		nonce         = "r0ot32_Test-Nonce_0123456789abcdef012345678"
		issuedAt      = "2026-12-08T00:00:00Z"
		expiresAt     = "2026-12-08T00:05:00Z"
		action        = "login"
		wantPrivHex   = "5625fa4f6c532fba755a3013e48ad20c37804f5e09d65de555b2ad6d52976903"
		wantPubHex    = "afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e"
		wantDigestHex = "dea092c32ade201e1d0406e345bfa4e358c9230e7a45a3d97f48e9d19eda51e6"
		wantSigHex    = "b48f6341eb49ee75b823f36ed396cc4e0695b313c7f272016bd460f063405f726992242034ba8bd8570db3678411ff6d6fed06fad16be6962e999b9f043f5ce3"
	)

	digest, err := ChallengeDigest(origin, nonce, issuedAt, expiresAt, action, false)
	if err != nil {
		t.Fatalf("ChallengeDigest: %v", err)
	}
	if hex.EncodeToString(digest[:]) != wantDigestHex {
		t.Fatalf("digest mismatch: got %x want %s", digest, wantDigestHex)
	}

	privSlice, _ := hex.DecodeString(wantPrivHex)
	var sk [32]byte
	copy(sk[:], privSlice)
	gotPub, gotSig := signBIP340TestHelper(sk, digest)
	if hex.EncodeToString(gotPub[:]) != wantPubHex {
		t.Fatalf("pubkey mismatch: got %x want %s", gotPub, wantPubHex)
	}
	if hex.EncodeToString(gotSig[:]) != wantSigHex {
		t.Fatalf("sig mismatch: got %x want %s", gotSig, wantSigHex)
	}

	payload, _ := json.Marshal(map[string]any{
		"scheme":    AuthScheme,
		"pubkey":    wantPubHex,
		"signature": wantSigHex,
		"origin":    origin,
		"nonce":     nonce,
		"issuedAt":  issuedAt,
		"expiresAt": expiresAt,
		"action":    action,
	})
	verified, err := VerifyAuth(payload, VerifyAuthOptions{
		ExpectedOrigin: origin,
		Now:            time.Date(2026, 12, 8, 0, 1, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("VerifyAuth failed: %v", err)
	}
	if verified.Pubkey != wantPubHex || verified.DigestHex != wantDigestHex {
		t.Fatalf("unexpected verified result: %+v", verified)
	}
}

func TestStrictJSONHardening(t *testing.T) {
	validBase := `{"scheme":"browser-connect-auth/1","pubkey":"879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a","signature":"c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f","origin":"https://lotus.net","nonce":"0123456789abcdef0123456789abcdef","issuedAt":"2026-12-08T00:00:00Z","expiresAt":"2026-12-08T00:05:00Z","action":"login"}`

	cases := []struct {
		name string
		raw  []byte
	}{
		{
			name: "duplicate key",
			raw:  []byte(strings.Replace(validBase, `"action":"login"`, `"action":"login","action":"signup"`, 1)),
		},
		{
			name: "escaped duplicate key",
			raw:  []byte(strings.Replace(validBase, `"action":"login"`, `"action":"login","\u0061ction":"login"`, 1)),
		},
		{
			name: "unknown field",
			raw:  []byte(strings.Replace(validBase, `"action":"login"`, `"action":"login","extra":true`, 1)),
		},
		{
			name: "proto key",
			raw:  []byte(strings.Replace(validBase, `"action":"login"`, `"action":"login","__proto__":{}`, 1)),
		},
		{
			name: "oversized > 4096 bytes",
			raw:  []byte(strings.Repeat(" ", 4097)),
		},
		{
			name: "invalid UTF-8",
			raw:  []byte{'{', '"', 'a', '"', ':', '"', 0xff, 0xfe, '"', '}'},
		},
		{
			name: "trailing garbage",
			raw:  []byte(validBase + " {}"),
		},
		{
			name: "legacy bip122:lotus shorthand rejected",
			raw:  []byte(strings.Replace(validBase, `"action":"login"`, `"action":"login","chainAddresses":{"bip122:lotus":"xpi1abc"}`, 1)),
		},
		{
			name: "whitespace around nonce rejected (no TrimSpace)",
			raw:  []byte(strings.Replace(validBase, `"0123456789abcdef0123456789abcdef"`, `" 0123456789abcdef0123456789abcdef "`, 1)),
		},
		{
			name: "whitespace around origin rejected (no TrimSpace)",
			raw:  []byte(strings.Replace(validBase, `"https://lotus.net"`, `" https://lotus.net"`, 1)),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := VerifyAuth(tc.raw, VerifyAuthOptions{
				ExpectedOrigin: "https://lotus.net",
				Now:            time.Date(2026, 12, 8, 0, 1, 0, 0, time.UTC),
			})
			if err == nil {
				t.Fatalf("expected error for case %q, got nil", tc.name)
			}
		})
	}
}

func TestTimestampsAndChallengeValidation(t *testing.T) {
	// Emit canonical integer-second RFC 3339 Z
	ch, err := CreateChallenge(CreateChallengeOptions{
		Origin:          "https://lotus.net",
		Action:          ActionSignup,
		RequestedChains: []string{"eip155:1"},
		RequestedFields: []string{"name", "email"},
		RequiredFields:  []string{"email"},
		Now:             time.Date(2026, 12, 8, 1, 2, 3, 987654321, time.UTC),
	})
	if err != nil {
		t.Fatalf("CreateChallenge: %v", err)
	}
	if ch.IssuedAt != "2026-12-08T01:02:03Z" || ch.ExpiresAt != "2026-12-08T01:07:03Z" {
		t.Fatalf("expected integer-second Z timestamps, got issuedAt=%q expiresAt=%q", ch.IssuedAt, ch.ExpiresAt)
	}
	if err := ValidateNonce(ch.Nonce); err != nil {
		t.Fatalf("generated nonce invalid: %v", err)
	}

	// Parse 0..6 fractional digits
	for _, ts := range []string{
		"2026-12-08T00:00:00Z",
		"2026-12-08T00:00:00.1Z",
		"2026-12-08T00:00:00.123Z",
		"2026-12-08T00:00:00.123456Z",
	} {
		if _, err := ParseTimestamp(ts); err != nil {
			t.Fatalf("expected valid timestamp %q, got %v", ts, err)
		}
	}
	// Reject >6 fractional digits, offset, lowercase z
	for _, bad := range []string{
		"2026-12-08T00:00:00.1234567Z",
		"2026-12-08T00:00:00+00:00",
		"2026-12-08T00:00:00z",
		"2026-02-30T00:00:00Z",
	} {
		if _, err := ParseTimestamp(bad); err == nil {
			t.Fatalf("expected invalid timestamp %q to fail", bad)
		}
	}

	// Reject TTL > 10m
	if _, err := CreateChallenge(CreateChallengeOptions{
		Origin: "https://lotus.net",
		TTL:    11 * time.Minute,
	}); err == nil {
		t.Fatal("expected TTL > 10m to fail")
	}

	// Reject requiredFields not in requestedFields
	if _, err := CreateChallenge(CreateChallengeOptions{
		Origin:          "https://lotus.net",
		RequestedFields: []string{"name"},
		RequiredFields:  []string{"email"},
	}); err == nil {
		t.Fatal("expected requiredFields not subset of requestedFields to fail")
	}

	// Reject unknown customerInfo field
	if _, err := CreateChallenge(CreateChallengeOptions{
		Origin:          "https://lotus.net",
		RequestedFields: []string{"ssn"},
	}); err == nil {
		t.Fatal("expected unknown requestedField to fail")
	}
}

func TestRejectRetiredLotusMainnetAddressScope(t *testing.T) {
	if err := ValidateCAIP2(LotusMainnetCAIP2); err != nil {
		t.Fatalf("expected the Lotus mainnet identifier to be valid, got %v", err)
	}
	for _, chain := range []string{"bip122:lotus", retiredLotusMainnetCAIP2} {
		err := ValidateCAIP2(chain)
		code, ok := ErrorCodeOf(err)
		if !ok || code != ErrInvalidChallenge {
			t.Fatalf("expected invalid challenge for %q, got %v", chain, err)
		}
	}
}

func TestVerifyAuthWithStoreAtomicConsumptionAndReplayProtection(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	store := NewMemoryChallengeStore()
	store.nowFn = func() time.Time { return now }

	ch, err := CreateChallenge(CreateChallengeOptions{
		Origin: "https://lotus.net",
		Now:    now,
	})
	if err != nil {
		t.Fatalf("CreateChallenge: %v", err)
	}
	if err := store.Put(ctx, ch); err != nil {
		t.Fatalf("Put: %v", err)
	}

	sk := sha256.Sum256([]byte("go-sdk-store-test"))
	digest, err := ChallengeDigest(ch.Origin, ch.Nonce, ch.IssuedAt, ch.ExpiresAt, ch.Action, false)
	if err != nil {
		t.Fatalf("ChallengeDigest: %v", err)
	}
	pub, sig := signBIP340TestHelper(sk, digest)

	raw, _ := json.Marshal(AuthResult{
		Scheme:    AuthScheme,
		Pubkey:    hex.EncodeToString(pub[:]),
		Signature: hex.EncodeToString(sig[:]),
		Origin:    ch.Origin,
		Nonce:     ch.Nonce,
		IssuedAt:  ch.IssuedAt,
		ExpiresAt: ch.ExpiresAt,
		Action:    ch.Action,
	})

	verified, err := VerifyAuthWithStore(ctx, store, raw, VerifyAuthOptions{
		ExpectedOrigin: ch.Origin,
		Now:            now.Add(10 * time.Second),
	})
	if err != nil {
		t.Fatalf("VerifyAuthWithStore: %v", err)
	}
	if verified.Pubkey != hex.EncodeToString(pub[:]) {
		t.Fatalf("pubkey mismatch")
	}

	// Replay MUST fail because nonce was atomically consumed.
	if _, err := VerifyAuthWithStore(ctx, store, raw, VerifyAuthOptions{
		ExpectedOrigin: ch.Origin,
		Now:            now.Add(11 * time.Second),
	}); err == nil {
		t.Fatal("expected replayed auth payload to fail")
	} else if code, ok := ErrorCodeOf(err); !ok || code != ErrChallengeNotFound {
		t.Fatalf("expected ErrChallengeNotFound, got %v", err)
	}
}

func TestQrSessionStoreEndToEndAndSecurityInvariants(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	store := NewMemoryQrSessionStore()
	store.nowFn = func() time.Time { return now }

	created, err := store.CreateSession(ctx, CreateQrSessionOptions{
		CreateChallengeOptions: CreateChallengeOptions{
			Origin: "https://lotus.net",
			Now:    now,
		},
		CallbackURL: "https://lotus.net/api/auth/callback",
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}

	// pollToken MUST NEVER appear in the lotus-auth:// URI.
	if strings.Contains(created.AuthURI, created.PollToken) || strings.Contains(created.AuthURI, "pollToken") {
		t.Fatalf("pollToken leaked into AuthURI: %s", created.AuthURI)
	}
	if !strings.HasPrefix(created.AuthURI, "lotus-auth://auth/v1?") {
		t.Fatalf("unexpected AuthURI prefix: %s", created.AuthURI)
	}

	// Wrong pollToken MUST be rejected on Poll.
	if _, err := store.Poll(ctx, created.SessionID, "wrong-poll-token", now); err == nil {
		t.Fatal("expected Poll with wrong pollToken to fail")
	} else if code, _ := ErrorCodeOf(err); code != ErrUnauthorized {
		t.Fatalf("expected ErrUnauthorized, got %v", err)
	}

	// Valid pollToken sees pending.
	poll1, err := store.Poll(ctx, created.SessionID, created.PollToken, now)
	if err != nil || poll1.Status != QrStatusPending {
		t.Fatalf("expected pending, got %+v err=%v", poll1, err)
	}

	// Mobile wallet POSTs callback authenticated SOLELY via nonce + BIP-340 proof (no pollToken).
	sk := sha256.Sum256([]byte("mobile-wallet-key"))
	digest, err := ChallengeDigest(
		created.Challenge.Origin,
		created.Challenge.Nonce,
		created.Challenge.IssuedAt,
		created.Challenge.ExpiresAt,
		created.Challenge.Action,
		false,
	)
	if err != nil {
		t.Fatalf("ChallengeDigest: %v", err)
	}
	pub, sig := signBIP340TestHelper(sk, digest)
	callbackJSON, _ := json.Marshal(AuthResult{
		Scheme:    AuthScheme,
		Pubkey:    hex.EncodeToString(pub[:]),
		Signature: hex.EncodeToString(sig[:]),
		Origin:    created.Challenge.Origin,
		Nonce:     created.Challenge.Nonce,
		IssuedAt:  created.Challenge.IssuedAt,
		ExpiresAt: created.Challenge.ExpiresAt,
		Action:    created.Challenge.Action,
	})

	cbAuth, err := store.CompleteCallback(ctx, callbackJSON, VerifyAuthOptions{
		ExpectedOrigin: "https://lotus.net",
		Now:            now.Add(15 * time.Second),
	})
	if err != nil {
		t.Fatalf("CompleteCallback: %v", err)
	}
	if cbAuth.Pubkey != hex.EncodeToString(pub[:]) {
		t.Fatalf("callback pubkey mismatch")
	}

	// Replay of mobile callback MUST fail.
	if _, err := store.CompleteCallback(ctx, callbackJSON, VerifyAuthOptions{
		ExpectedOrigin: "https://lotus.net",
		Now:            now.Add(16 * time.Second),
	}); err == nil {
		t.Fatal("expected replayed callback to fail")
	}

	// Desktop polls with pollToken and gets approved + completionToken.
	poll2, err := store.Poll(ctx, created.SessionID, created.PollToken, now.Add(17*time.Second))
	if err != nil || poll2.Status != QrStatusApproved || poll2.CompletionToken == "" {
		t.Fatalf("expected approved with completionToken, got %+v err=%v", poll2, err)
	}

	// Redeem with wrong pollToken MUST fail.
	if _, err := store.Redeem(ctx, created.SessionID, "wrong-poll-token", poll2.CompletionToken, now.Add(18*time.Second)); err == nil {
		t.Fatal("expected Redeem with wrong pollToken to fail")
	}

	// Redeem with valid pollToken + completionToken succeeds once.
	redeemed, err := store.Redeem(ctx, created.SessionID, created.PollToken, poll2.CompletionToken, now.Add(19*time.Second))
	if err != nil {
		t.Fatalf("Redeem: %v", err)
	}
	if redeemed.Pubkey != hex.EncodeToString(pub[:]) {
		t.Fatalf("redeemed pubkey mismatch")
	}

	// Second redeem MUST fail (single-use).
	if _, err := store.Redeem(ctx, created.SessionID, created.PollToken, poll2.CompletionToken, now.Add(20*time.Second)); err == nil {
		t.Fatal("expected second Redeem to fail")
	}
}
