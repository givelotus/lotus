package address

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type addressFixture struct {
	Constants map[string]string `json:"constants"`
	Valid     []struct {
		HRP     string `json:"hrp"`
		Root    string `json:"root"`
		Address string `json:"address"`
		Note    string `json:"note"`
	} `json:"valid"`
	Invalid []struct {
		Address string `json:"address"`
		Reason  string `json:"reason"`
		Note    string `json:"note"`
	} `json:"invalid"`
}

func TestAddressFixtureVectors(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "fixtures", "vase-v2-regtest", "lotus_v2_address.json")
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("read fixture %s: %v", fixturePath, err)
	}
	var fx addressFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("unmarshal fixture: %v", err)
	}

	if len(fx.Valid) == 0 || len(fx.Invalid) == 0 {
		t.Fatalf("fixture has no vectors")
	}

	for _, tc := range fx.Valid {
		t.Run("valid/"+tc.Note+"/"+tc.HRP, func(t *testing.T) {
			addr, err := Decode(tc.Address)
			if err != nil {
				t.Fatalf("Decode(%q) failed: %v", tc.Address, err)
			}
			if string(addr.Network) != tc.HRP {
				t.Fatalf("network = %q, want %q", addr.Network, tc.HRP)
			}
			if addr.Type != TypeBranchRoot {
				t.Fatalf("type = %d, want %d", addr.Type, TypeBranchRoot)
			}
			gotRoot := hex.EncodeToString(addr.Payload[:])
			if gotRoot != tc.Root {
				t.Fatalf("root = %s, want %s", gotRoot, tc.Root)
			}
			if addr.BranchRoot() != addr.Payload {
				t.Fatalf("TypeBranchRoot BranchRoot() mismatch")
			}

			// Re-encode must match lowercase canonical form.
			encoded, err := EncodeBranchRoot(addr.Network, addr.Payload)
			if err != nil {
				t.Fatalf("EncodeBranchRoot failed: %v", err)
			}
			if encoded != strings.ToLower(tc.Address) {
				t.Fatalf("EncodeBranchRoot = %q, want %q", encoded, strings.ToLower(tc.Address))
			}
		})
	}

	for _, tc := range fx.Invalid {
		t.Run("invalid/"+tc.Note, func(t *testing.T) {
			_, err := Decode(tc.Address)
			if err == nil {
				t.Fatalf("Decode(%q) succeeded, want error %q", tc.Address, tc.Reason)
			}
			if !IsDecodeReason(err, tc.Reason) {
				t.Fatalf("Decode(%q) error = %v, want reason %q", tc.Address, err, tc.Reason)
			}
		})
	}
}

func TestType1KeyHashReferenceVector(t *testing.T) {
	// Reference vector (public scalar 1) from docs/lotus/addresses.md.
	xonlyBytes, _ := hex.DecodeString("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798")
	var xonly [32]byte
	copy(xonly[:], xonlyBytes)

	keyHash := KeyHashFromXOnly(xonly)
	wantKeyHash := "f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7"
	if got := hex.EncodeToString(keyHash[:]); got != wantKeyHash {
		t.Fatalf("keyhash = %s, want %s", got, wantKeyHash)
	}

	prog := KeyHashProgram(keyHash)
	if len(prog) != 37 {
		t.Fatalf("program len = %d, want 37", len(prog))
	}
	leaf := BranchLeaf(prog)
	wantLeaf := "ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48"
	if got := hex.EncodeToString(leaf[:]); got != wantLeaf {
		t.Fatalf("BranchLeaf(program) = %s, want %s", got, wantLeaf)
	}

	regtestAddr, err := EncodeXOnlyPubKey(Regtest, xonly)
	if err != nil {
		t.Fatalf("EncodeXOnlyPubKey failed: %v", err)
	}
	wantAddr := "rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u"
	if regtestAddr != wantAddr {
		t.Fatalf("regtest addr = %s, want %s", regtestAddr, wantAddr)
	}

	decoded, err := DecodeForNetwork(regtestAddr, Regtest)
	if err != nil {
		t.Fatalf("DecodeForNetwork failed: %v", err)
	}
	if decoded.Type != TypeKeyHash || decoded.Payload != keyHash || decoded.BranchRoot() != leaf {
		t.Fatalf("decoded Type1 address mismatch: %+v", decoded)
	}
	if _, err := DecodeForNetwork(regtestAddr, Mainnet); !IsDecodeReason(err, "wrong network") {
		t.Fatalf("expected wrong network error, got %v", err)
	}
}

func TestChainIDs(t *testing.T) {
	cases := []struct {
		net  Network
		want string
	}{
		{Mainnet, "36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab"},
		{Testnet, "351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806"},
		{Regtest, "244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a"},
	}
	for _, tc := range cases {
		got, err := ChainID(tc.net)
		if err != nil {
			t.Fatalf("ChainID(%s) error: %v", tc.net, err)
		}
		if hex.EncodeToString(got[:]) != tc.want {
			t.Fatalf("ChainID(%s) = %x, want %s", tc.net, got, tc.want)
		}
	}
}
