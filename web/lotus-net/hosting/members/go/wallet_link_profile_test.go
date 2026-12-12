package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"
)

const typedTestnetAddress = "txpi1pqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurskah8uj7m"

func testWalletRegistry() map[string]any {
	genesis := strings.Repeat("a", 64)
	return map[string]any{
		"schema":          "lotus-v2/network-profiles/1",
		"active_profiles": map[string]string{"testnet": "wallet-fixture"},
		"profiles": map[string]map[string]any{"wallet-fixture": {
			"status": "implemented-testnet", "owner_approved": true, "release_eligible": true,
			"extension_signing_enabled": true, "rpc_network": "test", "native_address_hrp": "txpi",
			"native_transaction_version": 7, "rpc_genesis_byte_order": "native", "genesis_rpc_hex": genesis,
			"genesis_chronik_hex": genesis, "signing_chain_id_hex": strings.Repeat("b", 64),
			"chronik_index_profile_id": strings.Repeat("c", 64), "block_1_rpc_hex": strings.Repeat("d", 64),
			"daemon_sha256": strings.Repeat("e", 64), "source_commit": strings.Repeat("1", 40),
			"source_tree": strings.Repeat("2", 40), "caip2": "bip122:" + genesis[:32],
		}},
	}
}

func encodeWalletRegistry(t *testing.T, registry map[string]any) ([]byte, string) {
	t.Helper()
	raw, err := json.Marshal(registry)
	if err != nil {
		t.Fatal(err)
	}
	hash := sha256.Sum256(raw)
	return raw, hex.EncodeToString(hash[:])
}

func TestQualifiedWalletLinkProfile(t *testing.T) {
	registry := testWalletRegistry()
	entry := registry["profiles"].(map[string]map[string]any)["wallet-fixture"]
	checkpoint := entry["block_1_rpc_hex"].(string)
	raw, digest := encodeWalletRegistry(t, registry)
	profile, err := qualifiedWalletLinkProfile(raw, digest, checkpoint)
	if err != nil || profile.ID != "wallet-fixture" || profile.Checkpoint != checkpoint || profile.AddressHRP != "txpi" {
		t.Fatalf("fixture profile not recognized: %#v, %v", profile, err)
	}
	bad := func(raw []byte, digest, checkpoint string) {
		t.Helper()
		if _, err := qualifiedWalletLinkProfile(raw, digest, checkpoint); err == nil {
			t.Fatal("invalid registry or pin was accepted")
		}
	}
	bad(raw, strings.Repeat("0", 64), checkpoint)
	bad(raw, digest, strings.Repeat("f", 64))
	for field, invalid := range map[string]any{"owner_approved": false, "release_eligible": false,
		"status": "provisional-daemon", "extension_signing_enabled": false, "rpc_genesis_byte_order": "unknown"} {
		formal := entry[field]
		entry[field] = invalid
		raw, digest = encodeWalletRegistry(t, registry)
		bad(raw, digest, checkpoint)
		entry[field] = formal
	}
	registry["profiles"].(map[string]map[string]any)["other"] = map[string]any{"signing_chain_id_hex": entry["signing_chain_id_hex"]}
	raw, digest = encodeWalletRegistry(t, registry)
	bad(raw, digest, checkpoint)
}

func TestQualifiedWalletLinkProfileKeepsBothCheckpointOrders(t *testing.T) {
	registry := testWalletRegistry()
	entry := registry["profiles"].(map[string]map[string]any)["wallet-fixture"]
	entry["rpc_genesis_byte_order"] = "reverse-native"
	genesisRPC := "12" + strings.Repeat("a3", 31)
	entry["genesis_rpc_hex"] = genesisRPC
	entry["genesis_chronik_hex"] = strings.Repeat("a3", 31) + "12"
	entry["caip2"] = "bip122:" + genesisRPC[:32]
	checkpoint := "34" + strings.Repeat("b5", 31)
	entry["block_1_rpc_hex"] = checkpoint
	checkpointWire := strings.Repeat("b5", 31) + "34"
	raw, digest := encodeWalletRegistry(t, registry)
	profile, err := qualifiedWalletLinkProfile(raw, digest, checkpoint)
	if err != nil || profile.Checkpoint != checkpoint || profile.checkpointWire != checkpointWire || profile.genesis != entry["genesis_chronik_hex"] {
		t.Fatalf("wrong RPC and Chronik identities: %#v, %v", profile, err)
	}
	if _, err := qualifiedWalletLinkProfile(raw, digest, checkpointWire); err == nil {
		t.Fatal("accepted a Chronik-order checkpoint as the RPC pin")
	}
	entry["genesis_chronik_hex"] = genesisRPC
	raw, digest = encodeWalletRegistry(t, registry)
	if _, err := qualifiedWalletLinkProfile(raw, digest, checkpoint); err == nil {
		t.Fatal("accepted inconsistent genesis byte orders")
	}
}

func TestWalletLinkNativeAddress(t *testing.T) {
	profile := walletLinkProfile{AddressHRP: "txpi"}
	// Vectors from the shared Node PWA codec using a fixed 32-byte payload.
	for input, want := range map[string]bool{
		strings.Replace(strings.ToUpper(typedTestnetAddress), "K", "K", 1): false,
		typedTestnetAddress: true, " " + strings.ToUpper(typedTestnetAddress) + " ": true,
		"TXPI" + typedTestnetAddress[4:]:                                     false,
		typedTestnetAddress[:len(typedTestnetAddress)-1]:                     false,
		typedTestnetAddress[:len(typedTestnetAddress)-1] + "q":               false,
		"txpi1qqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurslqenyxx2": false,
		"rxpi1pqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qursn0rv2qyd": false,
		"txpi1pqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qur397wv93d6": false,
	} {
		canonical, valid := canonicalWalletLinkAddress(input, profile)
		if valid != want || (want && canonical != typedTestnetAddress) {
			t.Errorf("unexpected validation for %q: %q valid=%v", input, canonical, valid)
		}
	}
}
