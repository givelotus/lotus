package wallet

import (
	"encoding/hex"
	"errors"
	"fmt"
	"sort"

	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/crypto"
)

var (
	// ErrInsufficientFunds is returned when native XPI UTXOs cannot cover amount + fee.
	ErrInsufficientFunds = errors.New("wallet: insufficient native XPI funds")
	// ErrInsufficientTokens is returned when token UTXOs cannot cover the requested amount.
	ErrInsufficientTokens = errors.New("wallet: insufficient token balance")
	// ErrDustOutput is returned when a requested payment output is below the dust limit.
	ErrDustOutput = errors.New("wallet: output amount below dust limit")
)

// Coin represents a spendable UTXO owned by the hot wallet.
type Coin struct {
	TxID       [32]byte // Raw digest-order TxID
	OutIdx     uint32
	Value      uint64   // Native atoms (if !HasToken) or token atoms (if HasToken)
	HasToken   bool
	TokenID    [32]byte
	OutputWire []byte // Exact canonical Output wire bytes; derived automatically if empty
}

// NativeCoinFromHex builds a native Coin owned by branchRoot from a hex TxID
// (in raw digest order or reverse-native if reversed==true).
func NativeCoinFromHex(txidHex string, reversed bool, outIdx uint32, value uint64, branchRoot [32]byte) (Coin, error) {
	txid, err := parseHash32(txidHex, reversed)
	if err != nil {
		return Coin{}, err
	}
	wire, err := NativeOutput(value, branchRoot).Encode()
	if err != nil {
		return Coin{}, err
	}
	return Coin{
		TxID:       txid,
		OutIdx:     outIdx,
		Value:      value,
		OutputWire: wire,
	}, nil
}

// TokenCoinFromHex builds a token Coin owned by branchRoot from hex TxID and TokenID.
func TokenCoinFromHex(txidHex string, reversed bool, outIdx uint32, tokenID [32]byte, amount uint64, branchRoot [32]byte) (Coin, error) {
	txid, err := parseHash32(txidHex, reversed)
	if err != nil {
		return Coin{}, err
	}
	wire, err := TokenOutput(tokenID, amount, branchRoot).Encode()
	if err != nil {
		return Coin{}, err
	}
	return Coin{
		TxID:       txid,
		OutIdx:     outIdx,
		Value:      amount,
		HasToken:   true,
		TokenID:    tokenID,
		OutputWire: wire,
	}, nil
}

// SelectCoins selects a subset of coins covering at least target atoms using
// a deterministic largest-first strategy (minimizing input count and fees).
func SelectCoins(coins []Coin, target uint64) ([]Coin, uint64, error) {
	if target == 0 {
		return nil, 0, nil
	}
	sorted := make([]Coin, len(coins))
	copy(sorted, coins)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].Value != sorted[j].Value {
			return sorted[i].Value > sorted[j].Value
		}
		return sorted[i].OutIdx < sorted[j].OutIdx
	})

	var selected []Coin
	var total uint64
	for _, c := range sorted {
		selected = append(selected, c)
		total += c.Value
		if total >= target {
			return selected, total, nil
		}
	}
	return nil, total, ErrInsufficientFunds
}

// HotWallet is an operational single-key Lotus Type-1 hot wallet helper
// (designed for server-side HOT_OPS_WALLET fee funding and token mint/send).
type HotWallet struct {
	key        *crypto.PrivateKey
	network    address.Network
	chainID    [32]byte
	addr       address.Address
	program    []byte
	branchRoot [32]byte
	rates      FeeRates
}

// NewHotWallet creates a HotWallet from a secp256k1 private key on net.
func NewHotWallet(key *crypto.PrivateKey, net address.Network, rates *FeeRates) (*HotWallet, error) {
	if key == nil {
		return nil, crypto.ErrInvalidPrivateKey
	}
	chainID, err := address.ChainID(net)
	if err != nil {
		return nil, err
	}
	keyHash := key.KeyHash()
	addr := address.Address{
		Network: net,
		Type:    address.TypeKeyHash,
		Payload: keyHash,
	}
	r := DefaultFeeRates()
	if rates != nil {
		r = *rates
	}
	return &HotWallet{
		key:        key,
		network:    net,
		chainID:    chainID,
		addr:       addr,
		program:    address.KeyHashProgram(keyHash),
		branchRoot: addr.BranchRoot(),
		rates:      r,
	}, nil
}

// Address returns the wallet's Type-1 Lotus address.
func (w *HotWallet) Address() address.Address { return w.addr }

// AddressString returns the canonical string form of the wallet's address.
func (w *HotWallet) AddressString() string { return w.addr.String() }

// BranchRoot returns the 32-byte branch root of the wallet's Type-1 program.
func (w *HotWallet) BranchRoot() [32]byte { return w.branchRoot }

// ChainID returns the 32-byte ChainID for the wallet's network.
func (w *HotWallet) ChainID() [32]byte { return w.chainID }

// XOnlyPubKey returns the wallet's 32-byte BIP-340 x-only public key.
func (w *HotWallet) XOnlyPubKey() [32]byte { return w.key.XOnlyPubKey() }

// BuiltTx holds a signed transaction ready for Chronik broadcast.
type BuiltTx struct {
	Tx     *Tx
	Raw    []byte
	TxID   [32]byte
	TxHash [32]byte
	Fee    uint64
}

// BuildPaymentTx builds and signs a native XPI payment transaction from
// nativeCoins to destAddr, automatically computing the exact Lotus relay fee
// and sending any non-dust change back to the wallet.
func (w *HotWallet) BuildPaymentTx(nativeCoins []Coin, destAddr address.Address, amount uint64) (*BuiltTx, error) {
	if amount < w.rates.DustLimitAtoms {
		return nil, ErrDustOutput
	}
	return w.buildAndSign(nativeCoins, nil, []Output{NativeOutput(amount, destAddr.BranchRoot())}, amount, 0, nil)
}

// MintParams specifies a Native Token mint operation.
type MintParams struct {
	TokenID       [32]byte
	MintScript    []byte
	MintSiblings  [][32]byte
	MintArgs      [][]byte // Optional custom args; if SignMintWithKey is true, sig is prepended
	SignMint      bool     // If true, signs MintSigningMessage with the wallet's key as arg[0]
	Amount        uint64
	DestAddr      address.Address
	StateRoot     *[32]byte // Optional HAS_STATE commitment on the minted token output
	MintScriptCU  uint64    // Static CU charge of MintScript (defaults to 500 if 0)
}

// BuildTokenMintTx builds and signs a transaction that mints a Native Token
// (with a 0x03 mint input) and funds native fees from nativeCoins.
func (w *HotWallet) BuildTokenMintTx(nativeCoins []Coin, p MintParams) (*BuiltTx, error) {
	if p.Amount == 0 || p.Amount > MaxMoney {
		return nil, errors.New("wallet: invalid mint amount")
	}
	if len(p.MintScript) == 0 {
		return nil, errors.New("wallet: mint script is required")
	}
	var out Output
	if p.StateRoot != nil {
		out = StatefulTokenOutput(p.TokenID, p.Amount, *p.StateRoot, p.DestAddr.BranchRoot())
	} else {
		out = TokenOutput(p.TokenID, p.Amount, p.DestAddr.BranchRoot())
	}
	mintCU := p.MintScriptCU
	if mintCU == 0 {
		mintCU = 500
	}
	return w.buildAndSign(nativeCoins, nil, []Output{out}, 0, mintCU, &p)
}

// BuildTokenSendTx builds and signs a transaction transferring amount of
// tokenID from tokenCoins to destAddr, returning any token change and native
// XPI change back to the wallet.
func (w *HotWallet) BuildTokenSendTx(
	nativeCoins []Coin,
	tokenCoins []Coin,
	tokenID [32]byte,
	destAddr address.Address,
	amount uint64,
) (*BuiltTx, error) {
	if amount == 0 || amount > MaxMoney {
		return nil, errors.New("wallet: invalid token send amount")
	}
	var matching []Coin
	for _, c := range tokenCoins {
		if c.HasToken && c.TokenID == tokenID {
			matching = append(matching, c)
		}
	}
	selTokens, tokTotal, err := SelectCoins(matching, amount)
	if err != nil {
		return nil, ErrInsufficientTokens
	}
	outs := []Output{TokenOutput(tokenID, amount, destAddr.BranchRoot())}
	if tokTotal > amount {
		outs = append(outs, TokenOutput(tokenID, tokTotal-amount, w.branchRoot))
	}
	return w.buildAndSign(nativeCoins, selTokens, outs, 0, 0, nil)
}

func (w *HotWallet) buildAndSign(
	nativePool []Coin,
	extraSpendCoins []Coin,
	baseOutputs []Output,
	nativeOutSum uint64,
	extraScriptCU uint64,
	mint *MintParams,
) (*BuiltTx, error) {
	var pureNative []Coin
	for _, c := range nativePool {
		if !c.HasToken {
			pureNative = append(pureNative, c)
		}
	}

	// Converge on exact fee in 2-3 iterations (handles adding/removing change output or extra input).
	estFee := uint64(2000)
	for iter := 0; iter < 5; iter++ {
		target := nativeOutSum + estFee
		if target == 0 {
			target = 1
		}
		selNative, nativeInSum, err := SelectCoins(pureNative, target)
		if err != nil {
			return nil, err
		}

		allSpends := make([]Coin, 0, len(selNative)+len(extraSpendCoins))
		allSpends = append(allSpends, selNative...)
		allSpends = append(allSpends, extraSpendCoins...)

		outputs := make([]Output, 0, len(baseOutputs)+1)
		outputs = append(outputs, baseOutputs...)
		change := nativeInSum - nativeOutSum - estFee
		hasChange := change >= w.rates.DustLimitAtoms
		if hasChange {
			outputs = append(outputs, NativeOutput(change, w.branchRoot))
		}

		tx, resolvedCoins, err := w.assembleUnsignedTx(allSpends, outputs, mint)
		if err != nil {
			return nil, err
		}

		// Estimate exact signed wire size (placeholder 64-byte sig + 32-byte pubkey per spend).
		signedSize, err := w.estimateSignedSize(tx, len(allSpends), mint)
		if err != nil {
			return nil, err
		}
		var tokenOuts uint16
		var spendableOuts uint16
		for _, o := range outputs {
			if (o.Flags & OutputHasToken) != 0 {
				tokenOuts++
			}
			if (o.Flags & OutputIsBurn) == 0 {
				spendableOuts++
			}
		}
		totalCU := EstimateTxCost(signedSize, uint64(len(allSpends))*KeyHashInputScriptCharge+extraScriptCU)
		exactFee := w.rates.RelayFee(totalCU, tokenOuts, uint16(len(allSpends)), spendableOuts)

		if nativeInSum < nativeOutSum+exactFee {
			estFee = exactFee
			continue
		}
		// Check if change output status flipped or fee dropped significantly.
		newChange := nativeInSum - nativeOutSum - exactFee
		newHasChange := newChange >= w.rates.DustLimitAtoms
		if newHasChange != hasChange || exactFee != estFee {
			estFee = exactFee
			continue
		}

		// Sign all spend inputs and optional mint input.
		if err := w.signTx(tx, len(allSpends), resolvedCoins, mint); err != nil {
			return nil, err
		}
		raw, err := tx.Serialize()
		if err != nil {
			return nil, err
		}
		txid, err := tx.TxID(w.chainID)
		if err != nil {
			return nil, err
		}
		txhash, err := tx.TxHash(w.chainID)
		if err != nil {
			return nil, err
		}
		actualFee := nativeInSum - nativeOutSum
		if hasChange {
			actualFee -= change
		}
		return &BuiltTx{
			Tx:     tx,
			Raw:    raw,
			TxID:   txid,
			TxHash: txhash,
			Fee:    actualFee,
		}, nil
	}
	return nil, errors.New("wallet: fee estimation did not converge")
}

func (w *HotWallet) assembleUnsignedTx(spends []Coin, outputs []Output, mint *MintParams) (*Tx, [][]byte, error) {
	inputs := make([]Input, 0, len(spends)+1)
	resolved := make([][]byte, 0, len(spends)+1)

	for _, c := range spends {
		wire := c.OutputWire
		if len(wire) == 0 {
			var err error
			if c.HasToken {
				wire, err = TokenOutput(c.TokenID, c.Value, w.branchRoot).Encode()
			} else {
				wire, err = NativeOutput(c.Value, w.branchRoot).Encode()
			}
			if err != nil {
				return nil, nil, err
			}
		}
		inputs = append(inputs, Input{
			PrevTxID:  c.TxID,
			PrevIndex: c.OutIdx,
			Sequence:  SequenceNone,
			Flags:     InputSpend,
			PathIndex: 0,
			Witnesses: []BranchWitness{{
				Script: w.program,
			}},
		})
		resolved = append(resolved, wire)
	}

	if mint != nil {
		inputs = append(inputs, Input{
			PrevTxID:  mint.TokenID,
			PrevIndex: 0,
			Sequence:  SequenceNone,
			Flags:     InputMint,
			MintWitness: BranchWitness{
				Script:   mint.MintScript,
				Siblings: mint.MintSiblings,
				Args:     mint.MintArgs,
			},
		})
		resolved = append(resolved, nil)
	}

	return &Tx{
		Version: TxVersion,
		Lock:    0,
		Inputs:  inputs,
		Outputs: outputs,
	}, resolved, nil
}

func (w *HotWallet) estimateSignedSize(tx *Tx, numSpends int, mint *MintParams) (uint64, error) {
	// Serialize unsigned and add exact witness argument bytes:
	// Per Type-1 spend: 1 byte (count=2 -> replaces count=0) + (1+64 sig) + (1+32 pubkey) = +98 bytes.
	raw, err := tx.Serialize()
	if err != nil {
		return 0, err
	}
	size := uint64(len(raw)) + uint64(numSpends)*98
	if mint != nil && mint.SignMint {
		size += 65
	}
	return size, nil
}

func (w *HotWallet) signTx(tx *Tx, numSpends int, resolvedCoins [][]byte, mint *MintParams) error {
	xonly := w.key.XOnlyPubKey()
	for i := 0; i < numSpends; i++ {
		msg, err := tx.SpendSigningMessage(w.chainID, crypto.SigModeFull, uint32(i), 0, w.program, resolvedCoins)
		if err != nil {
			return err
		}
		sig, err := crypto.SignBIP340(w.key, msg, nil)
		if err != nil {
			return err
		}
		// Type-1 keyhash argument stack: [signature, xonly_public_key] (pubkey on top).
		tx.Inputs[i].Witnesses[0].Args = [][]byte{sig[:], xonly[:]}
	}

	if mint != nil && mint.SignMint {
		mintIdx := numSpends
		msg, err := tx.MintSigningMessage(w.chainID, mint.TokenID, mint.Amount, mint.MintScript, resolvedCoins)
		if err != nil {
			return err
		}
		sig, err := crypto.SignBIP340(w.key, msg, nil)
		if err != nil {
			return err
		}
		args := make([][]byte, 0, 1+len(mint.MintArgs))
		args = append(args, sig[:])
		args = append(args, mint.MintArgs...)
		tx.Inputs[mintIdx].MintWitness.Args = args
	}
	return nil
}

func parseHash32(h string, reversed bool) ([32]byte, error) {
	b, err := hex.DecodeString(h)
	if err != nil || len(b) != 32 {
		return [32]byte{}, fmt.Errorf("wallet: invalid 32-byte hex hash %q", h)
	}
	var out [32]byte
	if reversed {
		for i := 0; i < 32; i++ {
			out[i] = b[31-i]
		}
	} else {
		copy(out[:], b)
	}
	return out, nil
}
