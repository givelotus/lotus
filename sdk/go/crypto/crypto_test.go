package crypto

import (
	"encoding/hex"
	"testing"
)

func mustHex32(t *testing.T, s string) [32]byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil || len(b) != 32 {
		t.Fatalf("bad hex32 %q: %v", s, err)
	}
	var out [32]byte
	copy(out[:], b)
	return out
}

func mustHex64(t *testing.T, s string) [64]byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil || len(b) != 64 {
		t.Fatalf("bad hex64 %q: %v", s, err)
	}
	var out [64]byte
	copy(out[:], b)
	return out
}

func TestBIP340OfficialVectors(t *testing.T) {
	// Official BIP-340 test vectors 0, 1, 2 (from bitcoin/bips/bip-0340/test-vectors.csv).
	vectors := []struct {
		name string
		priv string
		pub  string
		aux  string
		msg  string
		sig  string
	}{
		{
			name: "vector0",
			priv: "0000000000000000000000000000000000000000000000000000000000000003",
			pub:  "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
			aux:  "0000000000000000000000000000000000000000000000000000000000000000",
			msg:  "0000000000000000000000000000000000000000000000000000000000000000",
			sig:  "e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0",
		},
		{
			name: "vector1",
			priv: "b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef",
			pub:  "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659",
			aux:  "0000000000000000000000000000000000000000000000000000000000000001",
			msg:  "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89",
			sig:  "6896bd60eeae296db48a229ff71dfe071bde413e6d43f917dc8dcf8c78de33418906d11ac976abccb20b091292bff4ea897efcb639ea871cfa95f6de339e4b0a",
		},
		{
			name: "vector2_odd_y_privkey",
			priv: "c90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b14e5c9",
			pub:  "dd308afec5777e13121fa72b9cc1b7cc0139715309b086c960e18fd969774eb8",
			aux:  "c87aa53824b4d7ae2eb035a2b5bbbccc080e76cdc6d1692c4b0b62d798e6d906",
			msg:  "7e2d58d8b3bcdf1abadec7829054f90dda9805aab56c77333024b9d0a508b75c",
			sig:  "5831aaeed7b44bb74e5eab94ba9d4294c49bcf2a60728d8b4c200f50dd313c1bab745879a5ad954a72c45a91c3a51d3c7adea98d82f8481e0e1e03674a6f3fb7",
		},
	}

	for _, tc := range vectors {
		t.Run(tc.name, func(t *testing.T) {
			privBytes := mustHex32(t, tc.priv)
			priv, err := PrivateKeyFromBytes(privBytes[:])
			if err != nil {
				t.Fatalf("PrivateKeyFromBytes: %v", err)
			}
			gotPub := priv.XOnlyPubKey()
			wantPub := mustHex32(t, tc.pub)
			if gotPub != wantPub {
				t.Fatalf("pubkey = %x, want %x", gotPub, wantPub)
			}

			aux := mustHex32(t, tc.aux)
			msg := mustHex32(t, tc.msg)
			wantSig := mustHex64(t, tc.sig)

			gotSig, err := SignBIP340(priv, msg, &aux)
			if err != nil {
				t.Fatalf("SignBIP340: %v", err)
			}
			if gotSig != wantSig {
				t.Fatalf("sig = %x, want %x", gotSig, wantSig)
			}
			if !VerifyBIP340(wantPub, msg, gotSig) {
				t.Fatalf("VerifyBIP340 returned false for valid sig")
			}

			// Mutate 1 bit -> must fail.
			badSig := gotSig
			badSig[63] ^= 1
			if VerifyBIP340(wantPub, msg, badSig) {
				t.Fatalf("VerifyBIP340 returned true for mutated sig")
			}
		})
	}
}

func TestLotusReferencePaymentSignature(t *testing.T) {
	// From tools/lotus-compiler/fixtures/reference-signed-payment-v1.json
	pub := mustHex32(t, "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9")
	msg := mustHex32(t, "551c4c733bda31a7e540bda0f31461371fa904806781bc580916c0f56099fb23")
	sig := mustHex64(t, "09e6e53f26ae3e88e7285ccd2b575765701337b6768ba6d3101ccd313160d9785036a837fcf9870de0bf5f32bdd94a016518ada0623ccfd164ef9a0f85f63ae0")

	if !VerifyBIP340(pub, msg, sig) {
		t.Fatalf("VerifyBIP340 failed on Lotus reference-signed-payment-v1")
	}
}

func TestCheckDataSigOracleAttestation(t *testing.T) {
	priv, err := GenerateKey()
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	pub := priv.XOnlyPubKey()
	if err := ValidateXOnlyPubKey(pub); err != nil {
		t.Fatalf("ValidateXOnlyPubKey: %v", err)
	}

	outcomeBlob := []byte("bastion_outpoint|raid_nonce=7|breach_pct=42|replay_hash=abc")
	sig, digest, err := SignDataBlake3(priv, outcomeBlob)
	if err != nil {
		t.Fatalf("SignDataBlake3: %v", err)
	}
	if !VerifyDataBlake3(pub, outcomeBlob, sig[:]) {
		t.Fatalf("VerifyDataBlake3 failed")
	}
	if !VerifyCheckDataSig(pub, digest, sig[:]) {
		t.Fatalf("VerifyCheckDataSig failed")
	}
	if VerifyDataBlake3(pub, []byte("tampered"), sig[:]) {
		t.Fatalf("VerifyDataBlake3 accepted tampered blob")
	}
	if VerifyCheckDataSig(pub, digest, nil) {
		t.Fatalf("VerifyCheckDataSig accepted empty sig")
	}

	domSig, _, err := SignDomainData(priv, "lotusia/siege/v1", outcomeBlob)
	if err != nil {
		t.Fatalf("SignDomainData: %v", err)
	}
	if !VerifyDomainData(pub, "lotusia/siege/v1", outcomeBlob, domSig[:]) {
		t.Fatalf("VerifyDomainData failed")
	}
	if VerifyDomainData(pub, "lotusia/other/v1", outcomeBlob, domSig[:]) {
		t.Fatalf("VerifyDomainData accepted wrong domain")
	}
}
