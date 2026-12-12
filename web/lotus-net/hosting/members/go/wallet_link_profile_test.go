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
		"status": "provisional-daemon", "extension_signing_enabled": false, "rpc_genesis_byte_order": "reverse-native"} {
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

// After a testnet reset the deployment names the new chain. The registry
// entry still records the earlier one, and is otherwise checked as before.
func TestQualifiedWalletLinkProfileOnDeployedChain(t *testing.T) {
	registry := testWalletRegistry()
	entry := registry["profiles"].(map[string]map[string]any)["wallet-fixture"]
	raw, digest := encodeWalletRegistry(t, registry)
	reset := walletChainIdentity{checkpoint: strings.Repeat("7", 64), genesis: strings.Repeat("8", 64), indexID: strings.Repeat("9", 64)}
	profile, err := qualifiedWalletLinkProfileOn(raw, digest, reset)
	if err != nil || profile.ID != "wallet-fixture" || profile.Checkpoint != reset.checkpoint ||
		profile.genesis != reset.genesis || profile.indexID != reset.indexID ||
		profile.chainID != entry["signing_chain_id_hex"] {
		t.Fatalf("deployed chain not bound: %#v, %v", profile, err)
	}
	// Block one alone must still equal the registry entry.
	if _, err := qualifiedWalletLinkProfileOn(raw, digest, walletChainIdentity{checkpoint: reset.checkpoint}); err == nil {
		t.Fatal("a block one that the registry does not record was accepted without the rest of the chain identity")
	}
	for name, chain := range map[string]walletChainIdentity{
		"no index profile": {checkpoint: reset.checkpoint, genesis: reset.genesis},
		"no genesis":       {checkpoint: reset.checkpoint, indexID: reset.indexID},
		"no block one":     {genesis: reset.genesis, indexID: reset.indexID},
		"zero genesis":     {checkpoint: reset.checkpoint, genesis: strings.Repeat("0", 64), indexID: reset.indexID},
		"malformed":        {checkpoint: reset.checkpoint, genesis: "ABC", indexID: reset.indexID},
	} {
		if _, err := qualifiedWalletLinkProfileOn(raw, digest, chain); err == nil {
			t.Fatalf("%s: incomplete or malformed chain identity was accepted", name)
		}
	}
	if _, err := qualifiedWalletLinkProfileOn(raw, strings.Repeat("0", 64), reset); err == nil {
		t.Fatal("a registry with the wrong digest was accepted")
	}
	entry["owner_approved"] = false
	raw, digest = encodeWalletRegistry(t, registry)
	if _, err := qualifiedWalletLinkProfileOn(raw, digest, reset); err == nil {
		t.Fatal("an unapproved registry entry was accepted")
	}
	entry["owner_approved"] = true
	// The deployed chain may not be one that another registry entry records.
	registry["profiles"].(map[string]map[string]any)["other"] = map[string]any{"genesis_chronik_hex": reset.genesis}
	raw, digest = encodeWalletRegistry(t, registry)
	if _, err := qualifiedWalletLinkProfileOn(raw, digest, reset); err == nil {
		t.Fatal("a chain that another profile records was accepted")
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
