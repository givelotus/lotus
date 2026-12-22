package wallet

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/crypto"
	"github.com/givelotus/lotus/sdk/go/statehash"
)

func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatalf("bad hex %q: %v", s, err)
	}
	return b
}

func mustHex32(t *testing.T, s string) [32]byte {
	t.Helper()
	b := mustHex(t, s)
	if len(b) != 32 {
		t.Fatalf("want 32 bytes, got %d", len(b))
	}
	var out [32]byte
	copy(out[:], b)
	return out
}

func TestReferenceSignedPaymentV1(t *testing.T) {
	path := filepath.Join("..", "..", "..", "tools", "lotus-compiler", "fixtures", "reference-signed-payment-v1.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fx struct {
		ChainID          string `json:"chain_id"`
		PublicKey        string `json:"public_key"`
		ResolvedCoin     string `json:"resolved_coin"`
		Wire             string `json:"wire"`
		TxID             string `json:"txid"`
		TxHash           string `json:"txhash"`
		CoinsRoot        string `json:"coins_root"`
		OwnInputHash     string `json:"own_input_hash"`
		SigningMessage00 string `json:"signing_message_00"`
		SigningMessage01 string `json:"signing_message_01"`
		SigningMessage02 string `json:"signing_message_02"`
		Signature00      string `json:"signature_00"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("unmarshal fixture: %v", err)
	}

	chainID := mustHex32(t, fx.ChainID)
	pub := mustHex32(t, fx.PublicKey)
	sig := mustHex(t, fx.Signature00)
	resolvedCoin := mustHex(t, fx.ResolvedCoin)

	// Script: PUSH32(pubkey) CHECKSIG (34 bytes)
	script := make([]byte, 0, 34)
	script = append(script, 0x20)
	script = append(script, pub[:]...)
	script = append(script, 0xbb)

	branchRoot := address.BranchLeaf(script)
	prevTxID := mustHex32(t, "1111111111111111111111111111111111111111111111111111111111111111")

	tx := &Tx{
		Version: TxVersion,
		Lock:    0,
		Inputs: []Input{{
			PrevTxID:  prevTxID,
			PrevIndex: 0,
			Sequence:  SequenceNone,
			Flags:     InputSpend,
			PathIndex: 0,
			Witnesses: []BranchWitness{{
				Script: script,
				Args:   [][]byte{sig},
			}},
		}},
		Outputs: []Output{NativeOutput(1000, branchRoot)},
	}

	wire, err := tx.Serialize()
	if err != nil {
		t.Fatalf("Serialize: %v", err)
	}
	if hex.EncodeToString(wire) != fx.Wire {
		t.Fatalf("wire mismatch:\ngot  %x\nwant %s", wire, fx.Wire)
	}

	txid, err := tx.TxID(chainID)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(txid[:]) != fx.TxID {
		t.Fatalf("txid = %x, want %s", txid, fx.TxID)
	}

	txhash, err := tx.TxHash(chainID)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(txhash[:]) != fx.TxHash {
		t.Fatalf("txhash = %x, want %s", txhash, fx.TxHash)
	}

	coinsRoot, err := tx.CoinsRoot([][]byte{resolvedCoin})
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(coinsRoot[:]) != fx.CoinsRoot {
		t.Fatalf("coins_root = %x, want %s", coinsRoot, fx.CoinsRoot)
	}

	ownHash, err := tx.OwnInputHash(0, resolvedCoin)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(ownHash[:]) != fx.OwnInputHash {
		t.Fatalf("own_input_hash = %x, want %s", ownHash, fx.OwnInputHash)
	}

	m00, err := tx.SpendSigningMessage(chainID, crypto.SigModeFull, 0, 0, script, [][]byte{resolvedCoin})
	if err != nil || hex.EncodeToString(m00[:]) != fx.SigningMessage00 {
		t.Fatalf("sighash 00 = %x, want %s (err=%v)", m00, fx.SigningMessage00, err)
	}
	m01, err := tx.SpendSigningMessage(chainID, crypto.SigModeAllOutputs, 0, 0, script, [][]byte{resolvedCoin})
	if err != nil || hex.EncodeToString(m01[:]) != fx.SigningMessage01 {
		t.Fatalf("sighash 01 = %x, want %s (err=%v)", m01, fx.SigningMessage01, err)
	}
	m02, err := tx.SpendSigningMessage(chainID, crypto.SigModeSingleOutput, 0, 0, script, [][]byte{resolvedCoin})
	if err != nil || hex.EncodeToString(m02[:]) != fx.SigningMessage02 {
		t.Fatalf("sighash 02 = %x, want %s (err=%v)", m02, fx.SigningMessage02, err)
	}
}

func TestReadInputVectorFromSerializationSpec(t *testing.T) {
	// Official ReadInputVector from docs/lotus/serialization.md.
	chainID := mustHex32(t, "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f")
	script := []byte{0x4e}
	branchRoot := address.BranchLeaf(script)

	resolvedCoin, err := NativeOutput(2000, branchRoot).Encode()
	if err != nil {
		t.Fatal(err)
	}

	tx := &Tx{
		Version: TxVersion,
		Lock:    0,
		Inputs: []Input{
			{
				PrevTxID:  mustHex32(t, "1111111111111111111111111111111111111111111111111111111111111111"),
				PrevIndex: 0,
				Sequence:  SequenceNone,
				Flags:     InputSpend,
				PathIndex: 0,
				Witnesses: []BranchWitness{{Script: script}},
			},
			{
				PrevTxID:  mustHex32(t, "2222222222222222222222222222222222222222222222222222222222222222"),
				PrevIndex: 1,
				Sequence:  SequenceNone,
				Flags:     InputRead,
			},
			{
				PrevTxID:  mustHex32(t, "3333333333333333333333333333333333333333333333333333333333333333"),
				PrevIndex: 2,
				Sequence:  SequenceNone,
				Flags:     InputRead,
			},
		},
		Outputs: []Output{NativeOutput(1000, branchRoot)},
	}

	txid, err := tx.TxID(chainID)
	if err != nil || hex.EncodeToString(txid[:]) != "73cf20d92415fc0f48c34deec623c6008a6a9602172c4ae896b890e35dca5fc7" {
		t.Fatalf("TxID = %x (err=%v)", txid, err)
	}
	txhash, err := tx.TxHash(chainID)
	if err != nil || hex.EncodeToString(txhash[:]) != "5ee318d87056d9e81e3ba5f821634c6356e179c39e3b98c00be31bd57e390abc" {
		t.Fatalf("TxHash = %x (err=%v)", txhash, err)
	}
	resolved := [][]byte{resolvedCoin, nil, nil}
	m00, err := tx.SpendSigningMessage(chainID, crypto.SigModeFull, 0, 0, script, resolved)
	if err != nil || hex.EncodeToString(m00[:]) != "96c71d37bcd8fbe63b564fb0dfcca3e03a88d4c5190813dcbda4eb8d7a69ba18" {
		t.Fatalf("sighash 00 = %x (err=%v)", m00, err)
	}
	m01, err := tx.SpendSigningMessage(chainID, crypto.SigModeAllOutputs, 0, 0, script, resolved)
	if err != nil || hex.EncodeToString(m01[:]) != "6e2c9291932a9953b16ca203e757de5a8dd4306b6bd5b3a1b3db5e9a55594028" {
		t.Fatalf("sighash 01 = %x (err=%v)", m01, err)
	}
	m02, err := tx.SpendSigningMessage(chainID, crypto.SigModeSingleOutput, 0, 0, script, resolved)
	if err != nil || hex.EncodeToString(m02[:]) != "9bcd3ab39222ac3da1a3106f2a395beb19d982fb7b07d9ca3dd581a912a030aa" {
		t.Fatalf("sighash 02 = %x (err=%v)", m02, err)
	}
}

func TestSharedFeeRuleVectors(t *testing.T) {
	path := filepath.Join("..", "..", "..", "tools", "lotus-v2-reference", "vectors", "fee_vectors.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read fee_vectors.json: %v", err)
	}
	var fx struct {
		Schema         string `json:"schema"`
		FeeRuleVectors []struct {
			RatePerKcu        string `json:"rate_per_kcu"`
			FloorRatePerKcu   string `json:"floor_rate_per_kcu"`
			DustLimitAtoms    string `json:"dust_limit_atoms"`
			TransactionCostCu string `json:"transaction_cost_cu"`
			TokenOutputs      uint16 `json:"token_outputs"`
			CoinsSpent        uint16 `json:"coins_spent"`
			CoinsCreated      uint16 `json:"coins_created"`
			FeeAtoms          string `json:"fee_atoms"`
		} `json:"fee_rule_vectors"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("unmarshal fee_vectors.json: %v", err)
	}
	if len(fx.FeeRuleVectors) == 0 {
		t.Fatalf("no fee vectors found")
	}

	parseU64 := func(s string) uint64 {
		v, err := strconv.ParseUint(s, 10, 64)
		if err != nil {
			t.Fatalf("parse uint64 %q: %v", s, err)
		}
		return v
	}

	for i, row := range fx.FeeRuleVectors {
		rates := FeeRates{
			RelayAtomsPerKcu: parseU64(row.RatePerKcu),
			FloorAtomsPerKcu: parseU64(row.FloorRatePerKcu),
			DustLimitAtoms:   parseU64(row.DustLimitAtoms),
		}
		got := rates.RelayFeeBig(parseU64(row.TransactionCostCu), row.TokenOutputs, row.CoinsSpent, row.CoinsCreated)
		if got.String() != row.FeeAtoms {
			t.Fatalf("fee vector %d: got %s, want %s", i, got.String(), row.FeeAtoms)
		}
	}
}

func TestHotWalletPaymentMintAndTokenSend(t *testing.T) {
	key, err := crypto.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	w, err := NewHotWallet(key, address.Regtest, nil)
	if err != nil {
		t.Fatal(err)
	}

	destKey, err := crypto.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	destAddrStr, err := destKey.Address(address.Regtest)
	if err != nil {
		t.Fatal(err)
	}
	destAddr, err := address.Decode(destAddrStr)
	if err != nil {
		t.Fatal(err)
	}

	coin1, err := NativeCoinFromHex(
		"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		false, 0, 1_000_000, w.BranchRoot(),
	)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Native XPI Payment.
	pay, err := w.BuildPaymentTx([]Coin{coin1}, destAddr, 250_000)
	if err != nil {
		t.Fatalf("BuildPaymentTx: %v", err)
	}
	if len(pay.Tx.Outputs) != 2 {
		t.Fatalf("expected payment + change outputs, got %d", len(pay.Tx.Outputs))
	}
	if pay.Tx.Outputs[0].Value != 250_000 || pay.Tx.Outputs[1].Value+pay.Fee+250_000 != 1_000_000 {
		t.Fatalf("value conservation mismatch: out0=%d out1=%d fee=%d", pay.Tx.Outputs[0].Value, pay.Tx.Outputs[1].Value, pay.Fee)
	}
	// Independently verify BIP340 signature in input 0 witness.
	sigMsg, err := pay.Tx.SpendSigningMessage(w.ChainID(), crypto.SigModeFull, 0, 0, w.program, [][]byte{coin1.OutputWire})
	if err != nil {
		t.Fatal(err)
	}
	args := pay.Tx.Inputs[0].Witnesses[0].Args
	if len(args) != 2 || len(args[0]) != 64 || len(args[1]) != 32 {
		t.Fatalf("unexpected Type-1 witness args shape")
	}
	var sig64 [64]byte
	copy(sig64[:], args[0])
	if !crypto.VerifyBIP340(w.XOnlyPubKey(), sigMsg, sig64) {
		t.Fatalf("payment BIP340 witness signature failed verification")
	}

	// 2. Native Token Mint with inline STATEHASH commitment.
	pub := w.XOnlyPubKey()
	mintScript := append([]byte{0x20}, pub[:]...)
	mintScript = append(mintScript, 0xbb) // PUSH32(pk) CHECKSIG
	tokenID := address.BranchLeaf(mintScript)
	stateRoot, err := statehash.NewTuple().Int64(1).Uint64(500).Bool(true).Hash()
	if err != nil {
		t.Fatal(err)
	}

	mintTx, err := w.BuildTokenMintTx([]Coin{coin1}, MintParams{
		TokenID:    tokenID,
		MintScript: mintScript,
		SignMint:   true,
		Amount:     1000,
		DestAddr:   destAddr,
		StateRoot:  &stateRoot,
	})
	if err != nil {
		t.Fatalf("BuildTokenMintTx: %v", err)
	}
	if len(mintTx.Tx.Inputs) != 2 || mintTx.Tx.Inputs[1].Flags != InputMint {
		t.Fatalf("expected 1 spend + 1 mint input, got %+v", mintTx.Tx.Inputs)
	}
	if mintTx.Tx.Outputs[0].Flags != (OutputHasToken|OutputHasState) || mintTx.Tx.Outputs[0].StateRoot != stateRoot {
		t.Fatalf("minted output missing HAS_TOKEN|HAS_STATE or stateRoot")
	}
	// Verify the mint input's BIP340 signature against MintSigningMessage.
	mintMsg, err := mintTx.Tx.MintSigningMessage(w.ChainID(), tokenID, 1000, mintScript, [][]byte{coin1.OutputWire, nil})
	if err != nil {
		t.Fatal(err)
	}
	var mintSig [64]byte
	copy(mintSig[:], mintTx.Tx.Inputs[1].MintWitness.Args[0])
	if !crypto.VerifyBIP340(w.XOnlyPubKey(), mintMsg, mintSig) {
		t.Fatalf("mint BIP340 witness signature failed verification")
	}

	// 3. Native Token Send with token change + native change.
	tokCoin, err := TokenCoinFromHex(
		"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		false, 0, tokenID, 1000, w.BranchRoot(),
	)
	if err != nil {
		t.Fatal(err)
	}
	sendTx, err := w.BuildTokenSendTx([]Coin{coin1}, []Coin{tokCoin}, tokenID, destAddr, 400)
	if err != nil {
		t.Fatalf("BuildTokenSendTx: %v", err)
	}
	// Expect: token dest (400), token change (600), native change
	if len(sendTx.Tx.Outputs) != 3 {
		t.Fatalf("expected 3 outputs, got %d", len(sendTx.Tx.Outputs))
	}
	if sendTx.Tx.Outputs[0].Value != 400 || sendTx.Tx.Outputs[1].Value != 600 {
		t.Fatalf("unexpected token outputs: %d, %d", sendTx.Tx.Outputs[0].Value, sendTx.Tx.Outputs[1].Value)
	}
	// Verify both spend signatures (native fee input + token input).
	resolved := [][]byte{coin1.OutputWire, tokCoin.OutputWire}
	for i := 0; i < 2; i++ {
		msg, err := sendTx.Tx.SpendSigningMessage(w.ChainID(), crypto.SigModeFull, uint32(i), 0, w.program, resolved)
		if err != nil {
			t.Fatal(err)
		}
		var s [64]byte
		copy(s[:], sendTx.Tx.Inputs[i].Witnesses[0].Args[0])
		if !crypto.VerifyBIP340(w.XOnlyPubKey(), msg, s) {
			t.Fatalf("token send input %d BIP340 signature failed", i)
		}
	}
}
