// Package chronik provides an HTTP and WebSocket client for the Lotus Chronik
// indexer, speaking the native Chronik Protobuf wire protocol.
package chronik

import (
	"encoding/hex"
	"fmt"
)

// HashOrder controls how 32-byte binary hashes from Chronik Protobuf frames
// are formatted as hex strings.
type HashOrder int

const (
	// HashOrderReverseNative reverses the 32 digest bytes when encoding to hex
	// (standard display/RPC/URL order in Lotus).
	HashOrderReverseNative HashOrder = iota
	// HashOrderNative keeps raw digest byte order in hex.
	HashOrderNative
)

// ScriptType identifies a Chronik script subscription or UTXO query type.
type ScriptType string

const (
	ScriptTypeBranch  ScriptType = "branch"
	ScriptTypeAsset   ScriptType = "asset"
	ScriptTypeTaproot ScriptType = "taproot"
	ScriptTypeP2PKH   ScriptType = "p2pkh"
	ScriptTypeP2SH    ScriptType = "p2sh"
	ScriptTypeP2PK    ScriptType = "p2pk"
	ScriptTypeOther   ScriptType = "other"
)

// TxStatus reports where a transaction stands at the responding Chronik node.
type TxStatus int32

const (
	TxStatusUnconfirmed TxStatus = 0
	TxStatusFrozen      TxStatus = 1
	TxStatusConfirmed   TxStatus = 2
)

func (s TxStatus) String() string {
	switch s {
	case TxStatusUnconfirmed:
		return "unconfirmed"
	case TxStatusFrozen:
		return "frozen"
	case TxStatusConfirmed:
		return "confirmed"
	default:
		return fmt.Sprintf("unknown(%d)", int32(s))
	}
}

// BlockchainInfo is returned by GET /blockchain-info.
type BlockchainInfo struct {
	TipHash   string
	TipHeight int32
}

// OutPoint identifies a specific transaction output.
type OutPoint struct {
	TxID   string
	OutIdx uint32
}

// Token describes native Lotus token metadata attached to a UTXO or TxOutput.
type Token struct {
	TokenID     string
	EntryIdx    int32
	Atoms       uint64
	IsMintBaton bool
}

// UTXO represents an unspent transaction output returned by Chronik.
type UTXO struct {
	OutPoint     OutPoint
	BlockHeight  int32
	IsCoinbase   bool
	Sats         uint64
	Script       []byte
	IsFinal      bool
	Token        *Token
	IsLegacy     bool
	ExpiryHeight *uint64
	TxStatus     TxStatus
}

// BlockMetadata describes the block containing a confirmed transaction.
type BlockMetadata struct {
	Height    int32
	Hash      string
	Timestamp int64
	IsFinal   bool
}

// SpentBy points to the transaction input that spent an output.
type SpentBy struct {
	TxID     string
	InputIdx uint32
}

// TxInput represents an input of a transaction returned by Chronik.
type TxInput struct {
	PrevOut      OutPoint
	InputScript  []byte
	OutputScript []byte
	Sats         uint64
	SequenceNo   uint32
	Token        *Token
	IsLegacy     bool
	ExpiredSpend bool
	IsMint       bool
}

// TxOutput represents an output of a transaction returned by Chronik.
type TxOutput struct {
	Sats         uint64
	OutputScript []byte
	SpentBy      *SpentBy
	Token        *Token
	StateRoot    []byte
	IsLegacy     bool
}

// Tx represents a transaction returned by GET /tx/{txid}.
type Tx struct {
	TxID          string
	Version       uint32
	Inputs        []TxInput
	Outputs       []TxOutput
	LockTime      uint32
	Block         *BlockMetadata
	TimeFirstSeen int64
	Size          uint32
	IsCoinbase    bool
	IsFinal       bool
	TxStatus      TxStatus
}

// BlockMsgType identifies a Chronik WebSocket block notification kind.
type BlockMsgType int32

const (
	BlockConnected    BlockMsgType = 0 // BLK_CONNECTED
	BlockDisconnected BlockMsgType = 1 // BLK_DISCONNECTED (reorg)
	BlockFinalized    BlockMsgType = 2 // BLK_FINALIZED
	BlockInvalidated  BlockMsgType = 3 // BLK_INVALIDATED (reorg)
)

// EventName returns the canonical dotted event name (e.g. "block.disconnected").
func (t BlockMsgType) EventName() string {
	switch t {
	case BlockConnected:
		return "block.connected"
	case BlockDisconnected:
		return "block.disconnected"
	case BlockFinalized:
		return "block.finalized"
	case BlockInvalidated:
		return "block.invalidated"
	default:
		return fmt.Sprintf("block.unknown(%d)", int32(t))
	}
}

// IsReorg reports whether this block event represents a chain reorganization.
func (t BlockMsgType) IsReorg() bool {
	return t == BlockDisconnected || t == BlockInvalidated
}

// TxMsgType identifies a Chronik WebSocket transaction notification kind.
type TxMsgType int32

const (
	TxAddedToMempool     TxMsgType = 0 // TX_ADDED_TO_MEMPOOL
	TxRemovedFromMempool TxMsgType = 1 // TX_REMOVED_FROM_MEMPOOL
	TxConfirmed          TxMsgType = 2 // TX_CONFIRMED
	TxFinalized          TxMsgType = 3 // TX_FINALIZED
	TxInvalidated        TxMsgType = 4 // TX_INVALIDATED
	TxStatusChanged      TxMsgType = 5 // TX_STATUS_CHANGED (Snowstorm freeze/unfreeze)
)

// BlockEvent is emitted on the WebSocket for block connect/disconnect/finalize events.
type BlockEvent struct {
	Type           BlockMsgType
	BlockHash      string
	BlockHeight    int32
	BlockTimestamp int64
}

// TxEvent is emitted on the WebSocket for mempool/confirmation/Snowstorm tx updates.
type TxEvent struct {
	Type     TxMsgType
	TxID     string
	TxStatus TxStatus
}

// WsEvent is a decoded Chronik WebSocket message.
type WsEvent struct {
	Block *BlockEvent
	Tx    *TxEvent
	Error string
}

// FormatHash formats a 32-byte raw hash from Chronik according to order.
func FormatHash(raw []byte, order HashOrder) string {
	if len(raw) == 0 {
		return ""
	}
	if order == HashOrderNative || len(raw) != 32 {
		return hex.EncodeToString(raw)
	}
	var rev [32]byte
	for i := 0; i < 32; i++ {
		rev[i] = raw[31-i]
	}
	return hex.EncodeToString(rev[:])
}

// ReverseHex32 reverses the byte order of a 64-character hex string.
func ReverseHex32(h string) (string, error) {
	b, err := hex.DecodeString(h)
	if err != nil {
		return "", err
	}
	if len(b) != 32 {
		return "", fmt.Errorf("chronik: expected 32-byte hex hash, got %d bytes", len(b))
	}
	for i, j := 0, 31; i < j; i, j = i+1, j-1 {
		b[i], b[j] = b[j], b[i]
	}
	return hex.EncodeToString(b), nil
}
