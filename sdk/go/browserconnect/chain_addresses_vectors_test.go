package browserconnect

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type sharedAuthVectorsFile struct {
	Schema  string             `json:"schema"`
	Vectors []sharedAuthVector `json:"vectors"`
}

type sharedAuthVector struct {
	Name               string            `json:"name"`
	Origin             string            `json:"origin"`
	Privkey            string            `json:"privkey"`
	Pubkey             string            `json:"pubkey"`
	Nonce              string            `json:"nonce"`
	IssuedAt           string            `json:"issuedAt"`
	ExpiresAt          string            `json:"expiresAt"`
	Action             string            `json:"action"`
	ChainAddresses     map[string]string `json:"chainAddresses,omitempty"`
	CanonicalChallenge string            `json:"canonicalChallenge"`
	Digest             string            `json:"digest"`
	Signature          string            `json:"signature"`
}

func loadSharedAuthVectors(t *testing.T) sharedAuthVectorsFile {
	t.Helper()
	vectorsPath := filepath.Join("..", "..", "typescript", "browser-connect", "vectors", "auth.json")
	raw, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatalf("read shared vectors %s: %v", vectorsPath, err)
	}
	var parsed sharedAuthVectorsFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal shared vectors: %v", err)
	}
	if parsed.Schema != "browser-connect/auth-vectors/1" {
		t.Fatalf("unexpected vectors schema: %q", parsed.Schema)
	}
	if len(parsed.Vectors) < 3 {
		t.Fatalf("expected at least 3 shared auth vectors, got %d", len(parsed.Vectors))
	}
	return parsed
}

func TestSharedAuthVectorsByteForByte(t *testing.T) {
	file := loadSharedAuthVectors(t)
	now := time.Date(2026, 12, 8, 0, 1, 0, 0, time.UTC)

	for _, vec := range file.Vectors {
		t.Run(vec.Name, func(t *testing.T) {
			canonical, err := BuildCanonicalChallengeWithAddresses(
				vec.Origin, vec.Nonce, vec.IssuedAt, vec.ExpiresAt, vec.Action, vec.ChainAddresses, false,
			)
			if err != nil {
				t.Fatalf("BuildCanonicalChallengeWithAddresses: %v", err)
			}
			if canonical != vec.CanonicalChallenge {
				t.Fatalf("canonical challenge mismatch:\ngot:\n%s\nwant:\n%s", canonical, vec.CanonicalChallenge)
			}

			digest, err := ChallengeDigestWithAddresses(
				vec.Origin, vec.Nonce, vec.IssuedAt, vec.ExpiresAt, vec.Action, vec.ChainAddresses, false,
			)
			if err != nil {
				t.Fatalf("ChallengeDigestWithAddresses: %v", err)
			}
			if got := hex.EncodeToString(digest[:]); got != vec.Digest {
				t.Fatalf("digest mismatch: got %s want %s", got, vec.Digest)
			}

			// Verify deterministic zero-aux signature reproduction.
			privSlice, err := hex.DecodeString(vec.Privkey)
			if err != nil || len(privSlice) != 32 {
				t.Fatalf("invalid vector privkey: %v", err)
			}
			var sk [32]byte
			copy(sk[:], privSlice)
			gotPub, gotSig := signBIP340TestHelper(sk, digest)
			if hex.EncodeToString(gotPub[:]) != vec.Pubkey {
				t.Fatalf("pubkey mismatch: got %x want %s", gotPub, vec.Pubkey)
			}
			if hex.EncodeToString(gotSig[:]) != vec.Signature {
				t.Fatalf("signature mismatch: got %x want %s", gotSig, vec.Signature)
			}

			payloadMap := map[string]any{
				"scheme":    AuthScheme,
				"pubkey":    vec.Pubkey,
				"signature": vec.Signature,
				"origin":    vec.Origin,
				"nonce":     vec.Nonce,
				"issuedAt":  vec.IssuedAt,
				"expiresAt": vec.ExpiresAt,
				"action":    vec.Action,
			}
			if vec.ChainAddresses != nil {
				payloadMap["chainAddresses"] = vec.ChainAddresses
			}
			rawJSON, err := json.Marshal(payloadMap)
			if err != nil {
				t.Fatalf("marshal vector payload: %v", err)
			}

			verified, err := VerifyAuth(rawJSON, VerifyAuthOptions{
				ExpectedOrigin: vec.Origin,
				ExpectedNonce:  vec.Nonce,
				ExpectedAction: vec.Action,
				Now:            now,
			})
			if err != nil {
				t.Fatalf("VerifyAuth failed for %s: %v", vec.Name, err)
			}
			if verified.Pubkey != vec.Pubkey || verified.DigestHex != vec.Digest {
				t.Fatalf("unexpected verified auth: %+v", verified)
			}
			if len(verified.ChainAddresses) != len(vec.ChainAddresses) {
				t.Fatalf("chainAddresses length mismatch: got %v want %v", verified.ChainAddresses, vec.ChainAddresses)
			}
			for k, wantAddr := range vec.ChainAddresses {
				if verified.ChainAddresses[k] != wantAddr {
					t.Fatalf("chainAddresses[%q] = %q, want %q", k, verified.ChainAddresses[k], wantAddr)
				}
			}
		})
	}
}

// Permanent regression test derived from review5 PoC (r5-poc-wallet-993-go-verifier_test.go).
// Fails before the Go verifier signs/verifies chainAddresses canonically; passes after.
func TestChainAddressesTamperProtection(t *testing.T) {
	file := loadSharedAuthVectors(t)
	vec1 := file.Vectors[0] // signed WITHOUT chainAddresses
	vec3 := file.Vectors[2] // signed WITH chainAddresses

	opts := VerifyAuthOptions{
		ExpectedOrigin: "https://lotus.net",
		ExpectedNonce:  "0123456789abcdef0123456789abcdef",
		ExpectedAction: "login",
		Now:            time.Date(2026, 12, 8, 0, 1, 0, 0, time.UTC),
	}

	t.Run("rejects unsigned chainAddresses added to Vector 1", func(t *testing.T) {
		res := AuthResult{
			Scheme:    AuthScheme,
			Origin:    vec1.Origin,
			Nonce:     vec1.Nonce,
			IssuedAt:  vec1.IssuedAt,
			ExpiresAt: vec1.ExpiresAt,
			Action:    vec1.Action,
			Pubkey:    vec1.Pubkey,
			Signature: vec1.Signature,
			ChainAddresses: map[string]string{
				LotusMainnetCAIP2: "lotus_16PSJLkXR5e6XrC1jNHxaeu1EvvNkYFYGdtuRUajm",
			},
		}
		_, err := VerifyAuthResult(res, opts)
		if err == nil {
			t.Fatal("expected VerifyAuthResult to reject unsigned chainAddresses added after signing")
		}
		if code, ok := ErrorCodeOf(err); !ok || code != ErrSignatureInvalid {
			t.Fatalf("expected ErrSignatureInvalid, got %v", err)
		}
	})

	t.Run("accepts Vector 3 signed with canonical chainAddresses", func(t *testing.T) {
		res := AuthResult{
			Scheme:         AuthScheme,
			Origin:         vec3.Origin,
			Nonce:          vec3.Nonce,
			IssuedAt:       vec3.IssuedAt,
			ExpiresAt:      vec3.ExpiresAt,
			Action:         vec3.Action,
			Pubkey:         vec3.Pubkey,
			Signature:      vec3.Signature,
			ChainAddresses: vec3.ChainAddresses,
		}
		v, err := VerifyAuthResult(res, opts)
		if err != nil {
			t.Fatalf("expected VerifyAuthResult to accept Vector 3, got %v", err)
		}
		if v.DigestHex != vec3.Digest {
			t.Fatalf("digest mismatch: got %s want %s", v.DigestHex, vec3.Digest)
		}
		if v.ChainAddresses["eip155:1"] != "0x000000000000000000000000000000000000dEaD" {
			t.Fatalf("unexpected eip155:1 address: %v", v.ChainAddresses)
		}
	})

	t.Run("rejects edited address in Vector 3", func(t *testing.T) {
		tampered := map[string]string{
			"eip155:1": "0x000000000000000000000000000000000000BEEF",
			"bip122:00000000000079514549e150a0954d63": "lotus_16PSJMStv9sve3DfhDpiwUCa7RtqkyNBoS8RjFZSt",
		}
		res := AuthResult{
			Scheme: AuthScheme, Origin: vec3.Origin, Nonce: vec3.Nonce,
			IssuedAt: vec3.IssuedAt, ExpiresAt: vec3.ExpiresAt, Action: vec3.Action,
			Pubkey: vec3.Pubkey, Signature: vec3.Signature,
			ChainAddresses: tampered,
		}
		_, err := VerifyAuthResult(res, opts)
		if code, ok := ErrorCodeOf(err); !ok || code != ErrSignatureInvalid {
			t.Fatalf("expected ErrSignatureInvalid for edited address, got %v", err)
		}
	})

	t.Run("rejects removed chainAddresses from Vector 3", func(t *testing.T) {
		res := AuthResult{
			Scheme: AuthScheme, Origin: vec3.Origin, Nonce: vec3.Nonce,
			IssuedAt: vec3.IssuedAt, ExpiresAt: vec3.ExpiresAt, Action: vec3.Action,
			Pubkey: vec3.Pubkey, Signature: vec3.Signature,
		}
		_, err := VerifyAuthResult(res, opts)
		if code, ok := ErrorCodeOf(err); !ok || code != ErrSignatureInvalid {
			t.Fatalf("expected ErrSignatureInvalid when chainAddresses removed, got %v", err)
		}
	})

	t.Run("rejects extra chain added to Vector 3", func(t *testing.T) {
		tampered := map[string]string{
			"eip155:1":  "0x000000000000000000000000000000000000dEaD",
			"eip155:10": "0x000000000000000000000000000000000000dEaD",
			"bip122:00000000000079514549e150a0954d63": "lotus_16PSJMStv9sve3DfhDpiwUCa7RtqkyNBoS8RjFZSt",
		}
		res := AuthResult{
			Scheme: AuthScheme, Origin: vec3.Origin, Nonce: vec3.Nonce,
			IssuedAt: vec3.IssuedAt, ExpiresAt: vec3.ExpiresAt, Action: vec3.Action,
			Pubkey: vec3.Pubkey, Signature: vec3.Signature,
			ChainAddresses: tampered,
		}
		_, err := VerifyAuthResult(res, opts)
		if code, ok := ErrorCodeOf(err); !ok || code != ErrSignatureInvalid {
			t.Fatalf("expected ErrSignatureInvalid when extra chain added, got %v", err)
		}
	})

	t.Run("rejects newline injection and trailing whitespace in chainAddresses", func(t *testing.T) {
		for _, badAddr := range []string{
			"lotus_16PSJMStv9sve3DfhDpiwUCa7RtqkyNBoS8RjFZSt\nchainAddress:eip155:1=0x0",
			"lotus_16PSJMStv9sve3DfhDpiwUCa7RtqkyNBoS8RjFZSt ",
		} {
			res := AuthResult{
				Scheme: AuthScheme, Origin: vec3.Origin, Nonce: vec3.Nonce,
				IssuedAt: vec3.IssuedAt, ExpiresAt: vec3.ExpiresAt, Action: vec3.Action,
				Pubkey: vec3.Pubkey, Signature: vec3.Signature,
				ChainAddresses: map[string]string{
					"bip122:00000000000079514549e150a0954d63": badAddr,
				},
			}
			_, err := VerifyAuthResult(res, opts)
			if code, ok := ErrorCodeOf(err); !ok || code != ErrInvalidChallenge {
				t.Fatalf("expected ErrInvalidChallenge for %q, got %v", badAddr, err)
			}
		}
	})

	t.Run("rejects empty chainAddresses object", func(t *testing.T) {
		raw := []byte(`{"scheme":"browser-connect-auth/1","pubkey":"` + vec1.Pubkey + `","signature":"` + vec1.Signature + `","origin":"` + vec1.Origin + `","nonce":"` + vec1.Nonce + `","issuedAt":"` + vec1.IssuedAt + `","expiresAt":"` + vec1.ExpiresAt + `","action":"` + vec1.Action + `","chainAddresses":{}}`)
		_, err := VerifyAuth(raw, opts)
		if code, ok := ErrorCodeOf(err); !ok || code != ErrInvalidChallenge {
			t.Fatalf("expected ErrInvalidChallenge for empty chainAddresses, got %v", err)
		}
	})
}
