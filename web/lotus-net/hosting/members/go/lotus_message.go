package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math/big"
	"strings"

	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
	"github.com/zeebo/blake3"
)

// Lotus application message signing (`lotus-chain-bound-compact-ecdsa-v1`,
// docs/lotus/message-signing.md) and type-1 address decoding
// (docs/lotus/addresses.md). Verification only: the server never holds a key.

const lotusMessageSigningScheme = "lotus-chain-bound-compact-ecdsa-v1"

// lotusNetwork is one Lotus network as far as message proofs are concerned.
type lotusNetwork struct {
	Name     string
	HRP      string
	ChainID  [32]byte // raw digest order, as in docs/lotus/network-parameters.md
	checksum uint64   // address checksum constant K[hrp]
}

func mustChainID(hexID string) [32]byte {
	raw, err := hex.DecodeString(hexID)
	if err != nil || len(raw) != 32 {
		panic("invalid chain id")
	}
	var id [32]byte
	copy(id[:], raw)
	return id
}

// Prefixes and chain IDs are the network registry's
// (network_profiles.generated.go). The checksum constants are
// docs/lotus/addresses.md's.
var lotusNetworks = map[string]lotusNetwork{
	"mainnet": {Name: "mainnet", HRP: mainnetAddressHRP, checksum: 0xb70061479e, ChainID: mustChainID(mainnetChainID)},
	"testnet": {Name: "testnet", HRP: testnetAddressHRP, checksum: 0xadda0f1635, ChainID: mustChainID(resetPayoutChainID)},
	"regtest": {Name: "regtest", HRP: regtestAddressHRP, checksum: 0x8172b45d63, ChainID: mustChainID(regtestChainID)},
}

var errLotusAddress = errors.New("Enter a valid Lotus address for this network.")

// decodeLotusKeyhashAddress validates a type-1 address on network and returns
// the canonical lowercase string and the 32-byte BLAKE3 key hash.
func decodeLotusKeyhashAddress(input string, network lotusNetwork) (string, [32]byte, error) {
	var keyhash [32]byte
	address := strings.TrimSpace(input)
	if address == "" || len(address) > 80 {
		return "", keyhash, errLotusAddress
	}
	lower, upper := strings.ToLower(address), strings.ToUpper(address)
	if address != lower && address != upper {
		return "", keyhash, errLotusAddress
	}
	address = lower
	split := strings.LastIndexByte(address, '1')
	if split < 0 || address[:split] != network.HRP {
		return "", keyhash, errLotusAddress
	}
	body := address[split+1:]
	if len(body) != 61 || body[0] != 'p' { // 'p' = symbol 1 = type 1
		return "", keyhash, errLotusAddress
	}
	generators := [...]uint64{0x98f2bc8e61, 0x79b76d99e2, 0xf33e5fb3c4, 0xae2eabe2a8, 0x1e4f43e470}
	var checksum uint64 = 1
	payload := new(big.Int)
	for i := range len(body) {
		symbol := strings.IndexByte(walletAddressAlphabet, body[i])
		if symbol < 0 {
			return "", keyhash, errLotusAddress
		}
		if i >= 1 && i <= 52 {
			payload.Lsh(payload, 5)
			payload.Or(payload, big.NewInt(int64(symbol)))
		}
		high := checksum >> 35
		checksum = (checksum&0x07ffffffff)<<5 ^ uint64(symbol)
		for j, generator := range generators {
			if high&(1<<j) != 0 {
				checksum ^= generator
			}
		}
	}
	if checksum != network.checksum {
		return "", keyhash, errLotusAddress
	}
	if payload.Bit(0)|payload.Bit(1)|payload.Bit(2)|payload.Bit(3) != 0 {
		return "", keyhash, errLotusAddress
	}
	payload.Rsh(payload, 4)
	payload.FillBytes(keyhash[:])
	return address, keyhash, nil
}

func compactSize(n int) []byte {
	switch {
	case n < 253:
		return []byte{byte(n)}
	case n <= 0xffff:
		out := []byte{253, 0, 0}
		binary.LittleEndian.PutUint16(out[1:], uint16(n))
		return out
	default:
		out := []byte{254, 0, 0, 0, 0}
		binary.LittleEndian.PutUint32(out[1:], uint32(n))
		return out
	}
}

// lotusMessageDigest is SHA256d(CompactSize(22) || "Lotus Signed Message:\n" ||
// 0x01 || ChainID || CompactSize(len) || message).
func lotusMessageDigest(chainID [32]byte, message string) [32]byte {
	var preimage bytes.Buffer
	preimage.Write(compactSize(22))
	preimage.WriteString("Lotus Signed Message:\n")
	preimage.WriteByte(0x01)
	preimage.Write(chainID[:])
	preimage.Write(compactSize(len(message)))
	preimage.WriteString(message)
	first := sha256.Sum256(preimage.Bytes())
	return sha256.Sum256(first[:])
}

var secp256k1HalfOrder = new(big.Int).Rsh(secp256k1.S256().N, 1)

var errMessageProof = errors.New("The signature is not a valid Lotus message proof for this address.")

// verifyLotusMessageProof checks a canonical Base64 65-byte compact proof of
// message on network against the type-1 key hash, and returns the recovered
// x-only public key (hex).
func verifyLotusMessageProof(network lotusNetwork, keyhash [32]byte, message, proofB64 string) (string, error) {
	if len(proofB64) != 88 {
		return "", errMessageProof
	}
	proof, err := base64.StdEncoding.Strict().DecodeString(proofB64)
	if err != nil || len(proof) != 65 || base64.StdEncoding.EncodeToString(proof) != proofB64 {
		return "", errMessageProof
	}
	if proof[0] < 31 || proof[0] > 34 { // compressed-key headers only
		return "", errMessageProof
	}
	s := new(big.Int).SetBytes(proof[33:])
	if s.Sign() == 0 || s.Cmp(secp256k1HalfOrder) > 0 { // low-S only
		return "", errMessageProof
	}
	digest := lotusMessageDigest(network.ChainID, message)
	pub, _, err := ecdsa.RecoverCompact(proof, digest[:])
	if err != nil || pub == nil {
		return "", errMessageProof
	}
	xonly := pub.SerializeCompressed()[1:]
	sum := blake3.Sum256(xonly)
	if sum != keyhash {
		return "", errMessageProof
	}
	return hex.EncodeToString(xonly), nil
}
