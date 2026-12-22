package main

import (
	"encoding/base64"
	"encoding/hex"
	"strings"
	"testing"
)

const (
	vectorRegtestAddress = "rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u"
	vectorMessage        = "  Lotus message\nwith whitespace\t"
	vectorSignature      = "H0ucTgHG3yWQQgBcx3/IZbHdVojDWSUaZdRCW0wGJbZaENsGdUPs4fBQ1iQ/17FWEh4LmrVRAAqTDwTp4vPmtcg="
	vectorPubkey         = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"
)

func TestLotusMessageDigestVector(t *testing.T) {
	digest := lotusMessageDigest(lotusNetworks["regtest"].ChainID, vectorMessage)
	if got := hex.EncodeToString(digest[:]); got != "1180861576413a4c43b9722323aa65ada5c77c4ec307ba4e3bc94f0cff84f583" {
		t.Fatalf("digest = %s", got)
	}
}

func TestDecodeLotusKeyhashAddress(t *testing.T) {
	regtest := lotusNetworks["regtest"]
	canonical, keyhash, err := decodeLotusKeyhashAddress(strings.ToUpper(vectorRegtestAddress), regtest)
	if err != nil || canonical != vectorRegtestAddress {
		t.Fatalf("decode uppercase: %q %v", canonical, err)
	}
	if hex.EncodeToString(keyhash[:]) == strings.Repeat("00", 32) {
		t.Fatal("empty key hash")
	}
	bad := map[string]string{
		"wrong network": strings.Replace(vectorRegtestAddress, "rxpi1", "txpi1", 1),
		"mixed case":    "rxpi1P" + vectorRegtestAddress[6:],
		"bad checksum":  vectorRegtestAddress[:len(vectorRegtestAddress)-1] + "q",
		"truncated":     vectorRegtestAddress[:len(vectorRegtestAddress)-1],
		"empty":         "",
		"type 0":        "rxpi1q" + vectorRegtestAddress[6:],
		"non ascii":     "rxpi1é" + vectorRegtestAddress[6:],
	}
	for name, input := range bad {
		if _, _, err := decodeLotusKeyhashAddress(input, regtest); err == nil {
			t.Errorf("%s: accepted %q", name, input)
		}
	}
	if _, _, err := decodeLotusKeyhashAddress(vectorRegtestAddress, lotusNetworks["testnet"]); err == nil {
		t.Error("regtest address accepted on testnet")
	}
}

func TestVerifyLotusMessageProofVector(t *testing.T) {
	regtest := lotusNetworks["regtest"]
	_, keyhash, err := decodeLotusKeyhashAddress(vectorRegtestAddress, regtest)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := verifyLotusMessageProof(regtest, keyhash, vectorMessage, vectorSignature)
	if err != nil || pub != vectorPubkey {
		t.Fatalf("verify = %q, %v", pub, err)
	}
	if _, err := verifyLotusMessageProof(regtest, keyhash, vectorMessage+" ", vectorSignature); err == nil {
		t.Error("altered message accepted")
	}
	if _, err := verifyLotusMessageProof(lotusNetworks["testnet"], keyhash, vectorMessage, vectorSignature); err == nil {
		t.Error("proof accepted on another chain")
	}
	if _, err := verifyLotusMessageProof(regtest, keyhash, vectorMessage, " "+vectorSignature[1:]); err == nil {
		t.Error("whitespace signature accepted")
	}
	raw, _ := base64.StdEncoding.DecodeString(vectorSignature)
	for name, mutate := range map[string]func([]byte){
		"header 27":  func(b []byte) { b[0] = 27 },
		"header 35":  func(b []byte) { b[0] = 35 },
		"flip r":     func(b []byte) { b[5] ^= 1 },
		"zero s":     func(b []byte) { clear(b[33:]) },
		"high s":     func(b []byte) { b[33] = 0xff },
		"zero r":     func(b []byte) { clear(b[1:33]) },
		"flip s bit": func(b []byte) { b[64] ^= 1 },
	} {
		clone := append([]byte(nil), raw...)
		mutate(clone)
		if _, err := verifyLotusMessageProof(regtest, keyhash, vectorMessage, base64.StdEncoding.EncodeToString(clone)); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}
