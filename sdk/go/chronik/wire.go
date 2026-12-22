package chronik

import (
	"fmt"

	"google.golang.org/protobuf/encoding/protowire"
)

// Protobuf wire codecs matching sdk/typescript/chronik-client/proto/chronik.proto.

func decodeErrorProto(b []byte) string {
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return ""
		}
		b = b[n:]
		if num == 2 && typ == protowire.BytesType {
			v, m := protowire.ConsumeString(b)
			if m < 0 {
				return ""
			}
			return v
		}
		m := protowire.ConsumeFieldValue(num, typ, b)
		if m < 0 {
			return ""
		}
		b = b[m:]
	}
	return ""
}

func decodeBlockchainInfo(b []byte, order HashOrder) (BlockchainInfo, error) {
	var info BlockchainInfo
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return info, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return info, protowire.ParseError(m)
			}
			info.TipHash = FormatHash(v, order)
			b = b[m:]
		case num == 2 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return info, protowire.ParseError(m)
			}
			info.TipHeight = int32(v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return info, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return info, nil
}

func decodeOutPoint(b []byte, order HashOrder) (OutPoint, error) {
	var op OutPoint
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return op, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return op, protowire.ParseError(m)
			}
			op.TxID = FormatHash(v, order)
			b = b[m:]
		case num == 2 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return op, protowire.ParseError(m)
			}
			op.OutIdx = uint32(v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return op, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return op, nil
}

func decodeToken(b []byte) (*Token, error) {
	tok := &Token{}
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeString(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			tok.TokenID = v
			b = b[m:]
		case num == 3 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			tok.EntryIdx = int32(v)
			b = b[m:]
		case num == 4 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			tok.Atoms = v
			b = b[m:]
		case num == 5 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			tok.IsMintBaton = v != 0
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return tok, nil
}

func decodeScriptUtxo(b []byte, script []byte, order HashOrder) (UTXO, error) {
	u := UTXO{Script: append([]byte(nil), script...)}
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return u, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			op, err := decodeOutPoint(v, order)
			if err != nil {
				return u, err
			}
			u.OutPoint = op
			b = b[m:]
		case num == 2 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.BlockHeight = int32(v)
			b = b[m:]
		case num == 3 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.IsCoinbase = v != 0
			b = b[m:]
		case num == 5 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.Sats = v
			b = b[m:]
		case num == 10 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.IsFinal = v != 0
			b = b[m:]
		case num == 11 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			tok, err := decodeToken(v)
			if err != nil {
				return u, err
			}
			u.Token = tok
			b = b[m:]
		case num == 13 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.IsLegacy = v != 0
			b = b[m:]
		case num == 14 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			exp := v
			u.ExpiryHeight = &exp
			b = b[m:]
		case num == 15 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.TxStatus = TxStatus(v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return u, nil
}

func decodeScriptUtxos(b []byte, order HashOrder) ([]UTXO, error) {
	var script []byte
	var rawUtxos [][]byte
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			script = append([]byte(nil), v...)
			b = b[m:]
		case num == 2 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			rawUtxos = append(rawUtxos, v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	out := make([]UTXO, 0, len(rawUtxos))
	for _, raw := range rawUtxos {
		u, err := decodeScriptUtxo(raw, script, order)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, nil
}

func decodeUtxo(b []byte, order HashOrder) (UTXO, error) {
	var u UTXO
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return u, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			op, err := decodeOutPoint(v, order)
			if err != nil {
				return u, err
			}
			u.OutPoint = op
			b = b[m:]
		case num == 2 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.BlockHeight = int32(v)
			b = b[m:]
		case num == 3 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.IsCoinbase = v != 0
			b = b[m:]
		case num == 4 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.Sats = v
			b = b[m:]
		case num == 5 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.Script = append([]byte(nil), v...)
			b = b[m:]
		case num == 6 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.IsFinal = v != 0
			b = b[m:]
		case num == 7 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			tok, err := decodeToken(v)
			if err != nil {
				return u, err
			}
			u.Token = tok
			b = b[m:]
		case num == 9 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.IsLegacy = v != 0
			b = b[m:]
		case num == 10 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			exp := v
			u.ExpiryHeight = &exp
			b = b[m:]
		case num == 11 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			u.TxStatus = TxStatus(v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return u, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return u, nil
}

func decodeUtxos(b []byte, order HashOrder) ([]UTXO, error) {
	var out []UTXO
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		if num == 1 && typ == protowire.BytesType {
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			u, err := decodeUtxo(v, order)
			if err != nil {
				return nil, err
			}
			out = append(out, u)
			b = b[m:]
		} else {
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return out, nil
}

func decodeBlockMetadata(b []byte, order HashOrder) (*BlockMetadata, error) {
	bm := &BlockMetadata{}
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			bm.Height = int32(v)
			b = b[m:]
		case num == 2 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			bm.Hash = FormatHash(v, order)
			b = b[m:]
		case num == 3 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			bm.Timestamp = int64(v)
			b = b[m:]
		case num == 4 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			bm.IsFinal = v != 0
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return bm, nil
}

func decodeSpentBy(b []byte, order HashOrder) (*SpentBy, error) {
	sb := &SpentBy{}
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			sb.TxID = FormatHash(v, order)
			b = b[m:]
		case num == 2 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			sb.InputIdx = uint32(v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return sb, nil
}

func decodeTxInput(b []byte, order HashOrder) (TxInput, error) {
	var in TxInput
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return in, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			op, err := decodeOutPoint(v, order)
			if err != nil {
				return in, err
			}
			in.PrevOut = op
			b = b[m:]
		case num == 2 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			in.InputScript = append([]byte(nil), v...)
			b = b[m:]
		case num == 3 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			in.OutputScript = append([]byte(nil), v...)
			b = b[m:]
		case num == 4 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			in.Sats = v
			b = b[m:]
		case num == 5 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			in.SequenceNo = uint32(v)
			b = b[m:]
		case num == 8 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			tok, err := decodeToken(v)
			if err != nil {
				return in, err
			}
			in.Token = tok
			b = b[m:]
		case num == 10 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			in.IsLegacy = v != 0
			b = b[m:]
		case num == 11 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			in.ExpiredSpend = v != 0
			b = b[m:]
		case num == 12 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			in.IsMint = v != 0
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return in, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return in, nil
}

func decodeTxOutput(b []byte, order HashOrder) (TxOutput, error) {
	var out TxOutput
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return out, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return out, protowire.ParseError(m)
			}
			out.Sats = v
			b = b[m:]
		case num == 2 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return out, protowire.ParseError(m)
			}
			out.OutputScript = append([]byte(nil), v...)
			b = b[m:]
		case num == 4 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return out, protowire.ParseError(m)
			}
			sb, err := decodeSpentBy(v, order)
			if err != nil {
				return out, err
			}
			out.SpentBy = sb
			b = b[m:]
		case num == 5 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return out, protowire.ParseError(m)
			}
			tok, err := decodeToken(v)
			if err != nil {
				return out, err
			}
			out.Token = tok
			b = b[m:]
		case num == 7 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return out, protowire.ParseError(m)
			}
			out.StateRoot = append([]byte(nil), v...)
			b = b[m:]
		case num == 8 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return out, protowire.ParseError(m)
			}
			out.IsLegacy = v != 0
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return out, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return out, nil
}

func decodeTx(b []byte, order HashOrder) (Tx, error) {
	var tx Tx
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return tx, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			tx.TxID = FormatHash(v, order)
			b = b[m:]
		case num == 2 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			tx.Version = uint32(v)
			b = b[m:]
		case num == 3 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			in, err := decodeTxInput(v, order)
			if err != nil {
				return tx, err
			}
			tx.Inputs = append(tx.Inputs, in)
			b = b[m:]
		case num == 4 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			out, err := decodeTxOutput(v, order)
			if err != nil {
				return tx, err
			}
			tx.Outputs = append(tx.Outputs, out)
			b = b[m:]
		case num == 5 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			tx.LockTime = uint32(v)
			b = b[m:]
		case num == 8 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			bm, err := decodeBlockMetadata(v, order)
			if err != nil {
				return tx, err
			}
			tx.Block = bm
			b = b[m:]
		case num == 9 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			tx.TimeFirstSeen = int64(v)
			b = b[m:]
		case num == 11 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			tx.Size = uint32(v)
			b = b[m:]
		case num == 12 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			tx.IsCoinbase = v != 0
			b = b[m:]
		case num == 16 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			tx.IsFinal = v != 0
			b = b[m:]
		case num == 17 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			tx.TxStatus = TxStatus(v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return tx, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return tx, nil
}

func encodeBroadcastTxRequest(rawTx []byte, skipTokenChecks bool, finalizationTimeoutSecs uint64) []byte {
	var b []byte
	b = protowire.AppendTag(b, 1, protowire.BytesType)
	b = protowire.AppendBytes(b, rawTx)
	if skipTokenChecks {
		b = protowire.AppendTag(b, 2, protowire.VarintType)
		b = protowire.AppendVarint(b, 1)
	}
	if finalizationTimeoutSecs > 0 {
		b = protowire.AppendTag(b, 3, protowire.VarintType)
		b = protowire.AppendVarint(b, finalizationTimeoutSecs)
	}
	return b
}

func decodeBroadcastTxResponse(b []byte, order HashOrder) (string, error) {
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return "", protowire.ParseError(n)
		}
		b = b[n:]
		if num == 1 && typ == protowire.BytesType {
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return "", protowire.ParseError(m)
			}
			return FormatHash(v, order), nil
		}
		m := protowire.ConsumeFieldValue(num, typ, b)
		if m < 0 {
			return "", protowire.ParseError(m)
		}
		b = b[m:]
	}
	return "", fmt.Errorf("chronik: BroadcastTxResponse missing txid")
}

// WebSocket protobuf framing (WsSub / WsMsg).

func encodeWsSubBlocks(isUnsub bool) []byte {
	var b []byte
	if isUnsub {
		b = protowire.AppendTag(b, 1, protowire.VarintType)
		b = protowire.AppendVarint(b, 1)
	}
	b = protowire.AppendTag(b, 2, protowire.BytesType)
	b = protowire.AppendBytes(b, nil)
	return b
}

func encodeWsSubScript(scriptType ScriptType, payload []byte, isUnsub bool) []byte {
	var inner []byte
	inner = protowire.AppendTag(inner, 1, protowire.BytesType)
	inner = protowire.AppendString(inner, string(scriptType))
	inner = protowire.AppendTag(inner, 2, protowire.BytesType)
	inner = protowire.AppendBytes(inner, payload)

	var b []byte
	if isUnsub {
		b = protowire.AppendTag(b, 1, protowire.VarintType)
		b = protowire.AppendVarint(b, 1)
	}
	b = protowire.AppendTag(b, 3, protowire.BytesType)
	b = protowire.AppendBytes(b, inner)
	return b
}

func encodeWsSubTokenID(tokenID string, isUnsub bool) []byte {
	var inner []byte
	inner = protowire.AppendTag(inner, 1, protowire.BytesType)
	inner = protowire.AppendString(inner, tokenID)

	var b []byte
	if isUnsub {
		b = protowire.AppendTag(b, 1, protowire.VarintType)
		b = protowire.AppendVarint(b, 1)
	}
	b = protowire.AppendTag(b, 4, protowire.BytesType)
	b = protowire.AppendBytes(b, inner)
	return b
}

func encodeWsSubTxID(txid string, isUnsub bool) []byte {
	var inner []byte
	inner = protowire.AppendTag(inner, 1, protowire.BytesType)
	inner = protowire.AppendString(inner, txid)

	var b []byte
	if isUnsub {
		b = protowire.AppendTag(b, 1, protowire.VarintType)
		b = protowire.AppendVarint(b, 1)
	}
	b = protowire.AppendTag(b, 7, protowire.BytesType)
	b = protowire.AppendBytes(b, inner)
	return b
}

func decodeWsMsg(b []byte, order HashOrder) (WsEvent, error) {
	var ev WsEvent
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return ev, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return ev, protowire.ParseError(m)
			}
			ev.Error = decodeErrorProto(v)
			b = b[m:]
		case num == 2 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return ev, protowire.ParseError(m)
			}
			be, err := decodeMsgBlock(v, order)
			if err != nil {
				return ev, err
			}
			ev.Block = be
			b = b[m:]
		case num == 3 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return ev, protowire.ParseError(m)
			}
			te, err := decodeMsgTx(v, order)
			if err != nil {
				return ev, err
			}
			ev.Tx = te
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return ev, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return ev, nil
}

func decodeMsgBlock(b []byte, order HashOrder) (*BlockEvent, error) {
	be := &BlockEvent{}
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			be.Type = BlockMsgType(v)
			b = b[m:]
		case num == 2 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			be.BlockHash = FormatHash(v, order)
			b = b[m:]
		case num == 3 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			be.BlockHeight = int32(v)
			b = b[m:]
		case num == 4 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			be.BlockTimestamp = int64(v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return be, nil
}

func decodeMsgTx(b []byte, order HashOrder) (*TxEvent, error) {
	te := &TxEvent{}
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		switch {
		case num == 1 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			te.Type = TxMsgType(v)
			b = b[m:]
		case num == 2 && typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			te.TxID = FormatHash(v, order)
			b = b[m:]
		case num == 4 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			te.TxStatus = TxStatus(v)
			b = b[m:]
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return nil, protowire.ParseError(m)
			}
			b = b[m:]
		}
	}
	return te, nil
}
