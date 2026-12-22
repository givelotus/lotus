// Package wallet implements Lotus version-7 transaction serialization,
// consensus sighash computation, relay fee calculation, coin selection,
// Native Token mint/send builders, and an operational hot wallet helper.
package wallet

import (
	"encoding/binary"
	"errors"
	"fmt"

	"github.com/givelotus/lotus/sdk/go/address"
	"github.com/givelotus/lotus/sdk/go/crypto"
)

const (
	// TxVersion is the canonical Lotus native transaction version (7).
	TxVersion uint32 = 7
	// SequenceNone disables relative locktime checks (0xffffffff).
	SequenceNone uint32 = 0xffffffff
	// MaxMoney is the Lotus per-output and per-tx maximum amount (2^62 atoms).
	MaxMoney uint64 = 1 << 62
)

// InputFlag identifies the Lotus v7 input kind.
type InputFlag uint8

const (
	InputSpend        InputFlag = 0x01
	InputCoinbase     InputFlag = 0x02
	InputMint         InputFlag = 0x03
	InputExpiredSpend InputFlag = 0x04
	InputRead         InputFlag = 0x05
)

// OutputFlag bitmask for Lotus v7 outputs.
type OutputFlag uint8

const (
	OutputHasToken OutputFlag = 0x01
	OutputIsBurn   OutputFlag = 0x02
	OutputHasState OutputFlag = 0x04
)

// BranchWitness carries the revealed script, Merkle siblings, and stack args.
type BranchWitness struct {
	Script   []byte
	Siblings [][32]byte
	Args     [][]byte
}

// EncodeCore encodes CoreWitness = Bytes(script) || Vec(h32 sibling).
func (w BranchWitness) EncodeCore(dst []byte) []byte {
	dst = address.AppendCompactSize(dst, uint64(len(w.Script)))
	dst = append(dst, w.Script...)
	dst = address.AppendCompactSize(dst, uint64(len(w.Siblings)))
	for _, sib := range w.Siblings {
		dst = append(dst, sib[:]...)
	}
	return dst
}

// EncodeFull encodes BranchWitness = CoreWitness || Vec(Bytes(arg)).
func (w BranchWitness) EncodeFull(dst []byte) []byte {
	dst = w.EncodeCore(dst)
	dst = address.AppendCompactSize(dst, uint64(len(w.Args)))
	for _, arg := range w.Args {
		dst = address.AppendCompactSize(dst, uint64(len(arg)))
		dst = append(dst, arg...)
	}
	return dst
}

// Input represents a Lotus v7 transaction input.
type Input struct {
	PrevTxID     [32]byte
	PrevIndex    uint32
	Sequence     uint32
	Flags        InputFlag
	PathIndex    uint64          // Spend (0x01)
	Witnesses    []BranchWitness // Spend (0x01)
	MintWitness  BranchWitness   // Mint (0x03)
	CoinbaseData [][]byte        // Coinbase (0x02)
}

func (in Input) encode(dst []byte, includeArgs bool) ([]byte, error) {
	dst = append(dst, in.PrevTxID[:]...)
	dst = binary.LittleEndian.AppendUint32(dst, in.PrevIndex)
	dst = binary.LittleEndian.AppendUint32(dst, in.Sequence)
	dst = append(dst, byte(in.Flags))

	switch in.Flags {
	case InputSpend:
		dst = address.AppendCompactSize(dst, in.PathIndex)
		dst = address.AppendCompactSize(dst, uint64(len(in.Witnesses)))
		for _, w := range in.Witnesses {
			if includeArgs {
				dst = w.EncodeFull(dst)
			} else {
				dst = w.EncodeCore(dst)
			}
		}
	case InputCoinbase:
		dst = address.AppendCompactSize(dst, uint64(len(in.CoinbaseData)))
		for _, item := range in.CoinbaseData {
			dst = address.AppendCompactSize(dst, uint64(len(item)))
			dst = append(dst, item...)
		}
	case InputMint:
		if includeArgs {
			dst = in.MintWitness.EncodeFull(dst)
		} else {
			dst = in.MintWitness.EncodeCore(dst)
		}
	case InputExpiredSpend, InputRead:
		// 41-byte common prefix only.
	default:
		return nil, fmt.Errorf("wallet: unsupported input flags 0x%02x", in.Flags)
	}
	return dst, nil
}

// EncodeCore returns InputCore(i) (excluding witness arguments).
func (in Input) EncodeCore() ([]byte, error) {
	return in.encode(nil, false)
}

// EncodeFull returns Input(i) as serialized on the wire.
func (in Input) EncodeFull() ([]byte, error) {
	return in.encode(nil, true)
}

// Output represents a Lotus v7 transaction output.
type Output struct {
	Flags     OutputFlag
	Value     uint64
	TokenID   [32]byte // Present iff OutputHasToken
	StateRoot [32]byte // Present iff OutputHasState
	Branches  [][32]byte
	Paths     [][]uint64
}

// NativeOutput creates a standard single-branch, single-path native XPI output.
func NativeOutput(value uint64, branchRoot [32]byte) Output {
	return Output{
		Flags:    0,
		Value:    value,
		Branches: [][32]byte{branchRoot},
		Paths:    [][]uint64{{0}},
	}
}

// TokenOutput creates a standard single-branch, single-path Native Token output.
func TokenOutput(tokenID [32]byte, amount uint64, branchRoot [32]byte) Output {
	return Output{
		Flags:    OutputHasToken,
		Value:    amount,
		TokenID:  tokenID,
		Branches: [][32]byte{branchRoot},
		Paths:    [][]uint64{{0}},
	}
}

// StatefulTokenOutput creates a Native Token output with an inline STATEHASH commitment.
func StatefulTokenOutput(tokenID [32]byte, amount uint64, stateRoot [32]byte, branchRoot [32]byte) Output {
	return Output{
		Flags:     OutputHasToken | OutputHasState,
		Value:     amount,
		TokenID:   tokenID,
		StateRoot: stateRoot,
		Branches:  [][32]byte{branchRoot},
		Paths:     [][]uint64{{0}},
	}
}

// Encode serializes the output to canonical Lotus wire bytes.
func (o Output) Encode() ([]byte, error) {
	if (o.Flags &^ (OutputHasToken | OutputIsBurn | OutputHasState)) != 0 {
		return nil, fmt.Errorf("wallet: invalid output flags 0x%02x", o.Flags)
	}
	if (o.Flags&OutputHasState) != 0 && (o.Flags&OutputIsBurn) != 0 {
		return nil, errors.New("wallet: HAS_STATE cannot be combined with IS_BURN")
	}
	dst := make([]byte, 0, 77)
	dst = append(dst, byte(o.Flags))
	dst = binary.LittleEndian.AppendUint64(dst, o.Value)
	if (o.Flags & OutputHasToken) != 0 {
		dst = append(dst, o.TokenID[:]...)
	}
	if (o.Flags & OutputHasState) != 0 {
		dst = append(dst, o.StateRoot[:]...)
	}
	dst = address.AppendCompactSize(dst, uint64(len(o.Branches)))
	for _, b := range o.Branches {
		dst = append(dst, b[:]...)
	}
	dst = address.AppendCompactSize(dst, uint64(len(o.Paths)))
	for _, p := range o.Paths {
		dst = address.AppendCompactSize(dst, uint64(len(p)))
		for _, idx := range p {
			dst = address.AppendCompactSize(dst, idx)
		}
	}
	return dst, nil
}

// Tx represents a Lotus version-7 transaction.
type Tx struct {
	Version uint32
	Lock    uint64
	Inputs  []Input
	Outputs []Output
}

// HeaderBytes returns the 16-byte TxHeaderCore.
func (tx *Tx) HeaderBytes() [16]byte {
	v := tx.Version
	if v == 0 {
		v = TxVersion
	}
	var hdr [16]byte
	binary.LittleEndian.PutUint32(hdr[0:4], v)
	binary.LittleEndian.PutUint64(hdr[4:12], tx.Lock)
	binary.LittleEndian.PutUint16(hdr[12:14], uint16(len(tx.Inputs)))
	binary.LittleEndian.PutUint16(hdr[14:16], uint16(len(tx.Outputs)))
	return hdr
}

// Serialize encodes the complete Lotus v7 transaction to wire bytes.
func (tx *Tx) Serialize() ([]byte, error) {
	if len(tx.Inputs) == 0 || len(tx.Inputs) > 256 {
		return nil, fmt.Errorf("wallet: invalid input count %d", len(tx.Inputs))
	}
	if len(tx.Outputs) == 0 || len(tx.Outputs) > 256 {
		return nil, fmt.Errorf("wallet: invalid output count %d", len(tx.Outputs))
	}
	hdr := tx.HeaderBytes()
	out := make([]byte, 0, 256)
	out = append(out, hdr[:]...)
	for _, in := range tx.Inputs {
		var err error
		out, err = in.encode(out, true)
		if err != nil {
			return nil, err
		}
	}
	for _, o := range tx.Outputs {
		ob, err := o.Encode()
		if err != nil {
			return nil, err
		}
		out = append(out, ob...)
	}
	return out, nil
}

// IndexedTreeRoot computes the Lotus indexed Merkle tree root over leaves
// per docs/lotus/serialization.md#indexed-tree.
func IndexedTreeRoot(leaves [][32]byte) [32]byte {
	if len(leaves) == 0 {
		return address.TaggedHash("Lotus/merkleidx", []byte{0x02})
	}
	if len(leaves) == 1 {
		return leaves[0]
	}
	cur := make([][32]byte, len(leaves))
	copy(cur, leaves)
	var zero [32]byte
	var layer uint16
	for len(cur) > 1 {
		next := make([][32]byte, 0, (len(cur)+1)/2)
		var layerBytes [2]byte
		binary.LittleEndian.PutUint16(layerBytes[:], layer)
		for i := 0; i < len(cur); i += 2 {
			left := cur[i]
			right := zero
			if i+1 < len(cur) {
				right = cur[i+1]
			}
			next = append(next, address.TaggedHash("Lotus/merkleidx", []byte{0x01}, layerBytes[:], left[:], right[:]))
		}
		cur = next
		layer++
	}
	return cur[0]
}

// OutputLeaf computes H_output(Bytes(Output)).
func OutputLeaf(outputWire []byte) [32]byte {
	var lenBuf [9]byte
	cs := address.AppendCompactSize(lenBuf[:0], uint64(len(outputWire)))
	return address.TaggedHash("Lotus/output", cs, outputWire)
}

// TxID computes the witness-malleability-free Lotus TxID under chainID.
func (tx *Tx) TxID(chainID [32]byte) ([32]byte, error) {
	inLeaves := make([][32]byte, len(tx.Inputs))
	for i, in := range tx.Inputs {
		core, err := in.EncodeCore()
		if err != nil {
			return [32]byte{}, err
		}
		inLeaves[i] = address.TaggedHash("Lotus/inputcore", core)
	}
	outLeaves, err := tx.outputLeaves()
	if err != nil {
		return [32]byte{}, err
	}
	hdr := tx.HeaderBytes()
	inRoot := IndexedTreeRoot(inLeaves)
	outRoot := IndexedTreeRoot(outLeaves)
	return address.TaggedHash("Lotus/txid", chainID[:], hdr[:], inRoot[:], outRoot[:]), nil
}

// TxHash computes the full Lotus TxHash (including witness args) under chainID.
func (tx *Tx) TxHash(chainID [32]byte) ([32]byte, error) {
	inLeaves := make([][32]byte, len(tx.Inputs))
	for i, in := range tx.Inputs {
		full, err := in.EncodeFull()
		if err != nil {
			return [32]byte{}, err
		}
		inLeaves[i] = address.TaggedHash("Lotus/inputfull", full)
	}
	outLeaves, err := tx.outputLeaves()
	if err != nil {
		return [32]byte{}, err
	}
	hdr := tx.HeaderBytes()
	inRoot := IndexedTreeRoot(inLeaves)
	outRoot := IndexedTreeRoot(outLeaves)
	return address.TaggedHash("Lotus/txhash", chainID[:], hdr[:], inRoot[:], outRoot[:]), nil
}

func (tx *Tx) outputLeaves() ([][32]byte, error) {
	leaves := make([][32]byte, len(tx.Outputs))
	for i, o := range tx.Outputs {
		ob, err := o.Encode()
		if err != nil {
			return nil, err
		}
		leaves[i] = OutputLeaf(ob)
	}
	return leaves, nil
}

func (tx *Tx) readsRoot() ([32]byte, bool, error) {
	var readLeaves [][32]byte
	for _, in := range tx.Inputs {
		if in.Flags == InputRead {
			core, err := in.EncodeCore()
			if err != nil {
				return [32]byte{}, false, err
			}
			readLeaves = append(readLeaves, address.TaggedHash("Lotus/inputcore", core))
		}
	}
	if len(readLeaves) == 0 {
		return [32]byte{}, false, nil
	}
	return IndexedTreeRoot(readLeaves), true, nil
}

// CoinsRoot computes IndexedTreeRoot(H_coinentry(CoinEntry(i))) over all
// non-read inputs. resolvedCoins[i] holds the wire-encoded Output of the coin
// spent by input i (nil/ignored for mint inputs and read inputs).
func (tx *Tx) CoinsRoot(resolvedCoins [][]byte) ([32]byte, error) {
	if len(resolvedCoins) < len(tx.Inputs) {
		return [32]byte{}, fmt.Errorf("wallet: resolvedCoins len %d < inputs len %d", len(resolvedCoins), len(tx.Inputs))
	}
	var leaves [][32]byte
	for i, in := range tx.Inputs {
		if in.Flags == InputRead {
			continue
		}
		if in.Flags == InputMint {
			leaves = append(leaves, address.TaggedHash("Lotus/coinentry", []byte{0x00}))
			continue
		}
		var lenBuf [9]byte
		cs := address.AppendCompactSize(lenBuf[:0], uint64(len(resolvedCoins[i])))
		leaves = append(leaves, address.TaggedHash("Lotus/coinentry", cs, resolvedCoins[i]))
	}
	return IndexedTreeRoot(leaves), nil
}

// OwnInputHash computes H_owninput(InputCore(i) || Bytes(resolvedCoin)).
func (tx *Tx) OwnInputHash(inputIndex int, resolvedCoin []byte) ([32]byte, error) {
	if inputIndex < 0 || inputIndex >= len(tx.Inputs) {
		return [32]byte{}, fmt.Errorf("wallet: input index %d out of range", inputIndex)
	}
	core, err := tx.Inputs[inputIndex].EncodeCore()
	if err != nil {
		return [32]byte{}, err
	}
	var lenBuf [9]byte
	cs := address.AppendCompactSize(lenBuf[:0], uint64(len(resolvedCoin)))
	return address.TaggedHash("Lotus/owninput", core, cs, resolvedCoin), nil
}

// SpendSigningMessage computes the 32-byte H_sighash message for a spend input
// under mode 00, 01, or 02 per docs/lotus/serialization.md#signing-messages.
func (tx *Tx) SpendSigningMessage(
	chainID [32]byte,
	mode crypto.SigMode,
	inputIndex uint32,
	branchIndex uint32,
	script []byte,
	resolvedCoins [][]byte,
) ([32]byte, error) {
	if int(inputIndex) >= len(tx.Inputs) {
		return [32]byte{}, fmt.Errorf("wallet: input index %d out of range", inputIndex)
	}
	leaf := address.BranchLeaf(script)
	var selector [41]byte
	selector[0] = 0x01
	binary.LittleEndian.PutUint32(selector[1:5], inputIndex)
	binary.LittleEndian.PutUint32(selector[5:9], branchIndex)
	copy(selector[9:41], leaf[:])

	switch mode {
	case crypto.SigModeFull:
		txid, err := tx.TxID(chainID)
		if err != nil {
			return [32]byte{}, err
		}
		coinsRoot, err := tx.CoinsRoot(resolvedCoins)
		if err != nil {
			return [32]byte{}, err
		}
		return address.TaggedHash("Lotus/sighash", chainID[:], []byte{0x00}, txid[:], coinsRoot[:], selector[:]), nil

	case crypto.SigModeAllOutputs, crypto.SigModeSingleOutput:
		v := tx.Version
		if v == 0 {
			v = TxVersion
		}
		var verLock [12]byte
		binary.LittleEndian.PutUint32(verLock[0:4], v)
		binary.LittleEndian.PutUint64(verLock[4:12], tx.Lock)

		ownHash, err := tx.OwnInputHash(int(inputIndex), resolvedCoins[inputIndex])
		if err != nil {
			return [32]byte{}, err
		}
		outLeaves, err := tx.outputLeaves()
		if err != nil {
			return [32]byte{}, err
		}
		var outCommit [32]byte
		if mode == crypto.SigModeAllOutputs {
			outCommit = IndexedTreeRoot(outLeaves)
		} else {
			if int(inputIndex) >= len(outLeaves) {
				return [32]byte{}, fmt.Errorf("wallet: mode 02 requires output at index %d", inputIndex)
			}
			outCommit = outLeaves[inputIndex]
		}
		readsRoot, hasReads, err := tx.readsRoot()
		if err != nil {
			return [32]byte{}, err
		}
		if hasReads {
			return address.TaggedHash("Lotus/sighash", chainID[:], []byte{byte(mode)}, verLock[:], ownHash[:], outCommit[:], readsRoot[:], selector[:]), nil
		}
		return address.TaggedHash("Lotus/sighash", chainID[:], []byte{byte(mode)}, verLock[:], ownHash[:], outCommit[:], selector[:]), nil

	default:
		return [32]byte{}, fmt.Errorf("wallet: unknown signing mode 0x%02x", mode)
	}
}

// MintSigningMessage computes the 32-byte H_sighash message for a mint input
// (mode 00 only) per docs/lotus/serialization.md#signing-messages.
func (tx *Tx) MintSigningMessage(
	chainID [32]byte,
	tokenID [32]byte,
	positiveDelta uint64,
	mintScript []byte,
	resolvedCoins [][]byte,
) ([32]byte, error) {
	txid, err := tx.TxID(chainID)
	if err != nil {
		return [32]byte{}, err
	}
	coinsRoot, err := tx.CoinsRoot(resolvedCoins)
	if err != nil {
		return [32]byte{}, err
	}
	leaf := address.BranchLeaf(mintScript)
	var selector [81]byte
	selector[0] = 0x03
	copy(selector[1:33], tokenID[:])
	binary.LittleEndian.PutUint64(selector[33:41], positiveDelta) // u128 LE (high 8 bytes are 0)
	copy(selector[49:81], leaf[:])

	return address.TaggedHash("Lotus/sighash", chainID[:], []byte{0x00}, txid[:], coinsRoot[:], selector[:]), nil
}
