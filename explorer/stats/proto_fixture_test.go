package main

import (
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/proto"
)

func mustHex(s string) []byte {
	b, err := hex.DecodeString(s)
	if err != nil {
		panic(err)
	}
	return b
}

func epochBytes(s string) []byte {
	if b, err := hex.DecodeString(s); err == nil && len(b) > 0 && len(s)%2 == 0 {
		return b
	}
	return []byte(s)
}

func writeProto(w http.ResponseWriter, msg proto.Message) {
	raw, err := proto.Marshal(msg)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/x-protobuf")
	_, _ = w.Write(raw)
}

func toPBBinding(b binding) *chronikpb.LotusBinding {
	return &chronikpb.LotusBinding{
		ChainId:   mustHex(b.ChainID),
		Genesis:   mustHex(b.Genesis),
		ProfileId: mustHex(b.IndexProfile),
	}
}

func toPBAnchor(a anchor) *chronikpb.LotusAnchor {
	h, _ := strconv.ParseUint(a.Height, 10, 64)
	return &chronikpb.LotusAnchor{
		BlockId: mustHex(a.Hash),
		Height:  h,
	}
}

func toPBCoverage(c coverage) *chronikpb.LotusCoverage {
	from, _ := strconv.ParseUint(c.From, 10, 64)
	through, _ := strconv.ParseUint(c.Through, 10, 64)
	return &chronikpb.LotusCoverage{
		FromHeight:    from,
		ThroughHeight: through,
		Complete:      c.Complete,
		Scope:         c.Scope,
	}
}

func toPBSnapshot(s snapshot) *chronikpb.LotusSnapshot {
	h, _ := strconv.ParseUint(s.Height, 10, 64)
	gen, _ := strconv.ParseUint(s.Generation, 10, 64)
	return &chronikpb.LotusSnapshot{
		ChainId:      mustHex(s.ChainID),
		Genesis:      mustHex(s.Genesis),
		ProfileId:    mustHex(s.IndexProfile),
		Tip:          mustHex(s.Tip),
		Height:       h,
		ServiceEpoch: epochBytes(s.Epoch),
		Generation:   gen,
	}
}

func parseU64(v any) uint64 {
	if s, ok := v.(string); ok {
		n, _ := strconv.ParseUint(s, 10, 64)
		return n
	}
	return 0
}

func parseU32(v any) uint32 { return uint32(parseU64(v)) }

func parseStr(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func parseBool(v any) bool {
	if b, ok := v.(bool); ok {
		return b
	}
	return false
}

func jsonBlockSummaryToPB(m map[string]any) *chronikpb.LotusBlockSummary {
	return &chronikpb.LotusBlockSummary{
		BlockId:       mustHex(parseStr(m["block_id"])),
		PrevId:        mustHex(parseStr(m["prev_id"])),
		Height:        parseU64(m["height"]),
		Time:          parseU64(m["time"]),
		Size:          parseU64(m["size"]),
		TxCount:       parseU32(m["tx_count"]),
		Status:        parseStr(m["status"]),
		Confirmations: parseU64(m["confirmations"]),
	}
}

func toAnyMap(v any) map[string]any {
	switch m := v.(type) {
	case map[string]any:
		return m
	case map[string]string:
		out := make(map[string]any, len(m))
		for k, val := range m {
			out[k] = val
		}
		return out
	default:
		return nil
	}
}

func jsonBlockDetailToPB(m map[string]any) *chronikpb.LotusBlockDetail {
	h := toAnyMap(m["header"])
	return &chronikpb.LotusBlockDetail{
		Summary:          jsonBlockSummaryToPB(m),
		HeaderWire:       mustHex(parseStr(m["header_wire"])),
		BodyAvailability: parseStr(m["body_availability"]),
		Finality:         parseStr(m["finality"]),
		Header: &chronikpb.LotusBlockHeader{
			PrevId:    mustHex(parseStr(h["prev_id"])),
			Bits:      parseU32(h["bits"]),
			Time:      parseU64(h["time"]),
			Nonce:     parseU64(h["nonce"]),
			Version:   parseU32(h["version"]),
			Size:      parseU64(h["size"]),
			Height:    parseU64(h["height"]),
			TxRoot:    mustHex(parseStr(h["tx_root"])),
			StateRoot: mustHex(parseStr(h["state_root"])),
		},
	}
}

func jsonTxSummaryToPB(m map[string]any) *chronikpb.LotusTxSummary {
	loc := toAnyMap(m["location"])
	return &chronikpb.LotusTxSummary{
		Txid:   mustHex(parseStr(m["txid"])),
		Txhash: mustHex(parseStr(m["txhash"])),
		Location: &chronikpb.LotusBlockTxLocation{
			BlockId: mustHex(parseStr(loc["block_id"])),
			Height:  parseU64(loc["height"]),
			TxIndex: parseU32(loc["tx_index"]),
		},
		Status:        parseStr(m["status"]),
		Confirmations: parseU64(m["confirmations"]),
		InputCount:    parseU32(m["input_count"]),
		OutputCount:   parseU32(m["output_count"]),
		WireSize:      parseU64(m["wire_size"]),
	}
}

func jsonInputToPB(m map[string]any) *chronikpb.LotusTxInputRecord {
	rec := &chronikpb.LotusTxInputRecord{
		InputIndex:   parseU32(m["input_index"]),
		Flags:        parseU32(m["flags"]),
		Kind:         parseStr(m["kind"]),
		PrevTxid:     mustHex(parseStr(m["prev_txid"])),
		PrevIndex:    parseU32(m["prev_index"]),
		Sequence:     parseU32(m["sequence"]),
		WitnessCount: parseU32(m["witness_count"]),
	}
	if m["path_index"] != nil {
		p := parseU32(m["path_index"])
		rec.PathIndex = &p
	}
	if cb, ok := m["coinbase_data"].(map[string]any); ok {
		cbd := &chronikpb.LotusCoinbaseData{Present: parseBool(cb["present"])}
		if wr, ok := cb["wire_ref"].(map[string]any); ok {
			cbd.WireRef = &chronikpb.LotusWireRange{Offset: parseU64(wr["offset"]), Length: parseU64(wr["length"])}
		}
		rec.CoinbaseData = cbd
	}
	if rc, ok := m["resolved_coin"].(map[string]any); ok {
		rec.ResolvedCoin = &chronikpb.LotusResolvedCoin{Availability: parseStr(rc["availability"])}
	}
	return rec
}

func jsonOutputToPB(m map[string]any) *chronikpb.LotusOutputRecord {
	rec := &chronikpb.LotusOutputRecord{
		Txid:      mustHex(parseStr(m["txid"])),
		OutIdx:    parseU32(m["out_idx"]),
		Flags:     parseU32(m["flags"]),
		Value:     parseU64(m["value"]),
		HasToken:  parseBool(m["has_token"]),
		TokenId:   mustHex(parseStr(m["token_id"])),
		IsBurn:    parseBool(m["is_burn"]),
		HasState:  parseBool(m["has_state"]),
		StateRoot: mustHex(parseStr(m["state_root"])),
	}
	if br, ok := m["branches"].([]any); ok {
		for _, v := range br {
			rec.Branches = append(rec.Branches, mustHex(parseStr(v)))
		}
	}
	if ps, ok := m["paths"].([]any); ok {
		for _, p := range ps {
			bp := &chronikpb.LotusBranchPath{}
			if arr, ok := p.([]any); ok {
				for _, idx := range arr {
					bp.Indices = append(bp.Indices, parseU32(idx))
				}
			}
			rec.Paths = append(rec.Paths, bp)
		}
	}
	if parseBool(m["is_legacy"]) {
		rec.IsLegacy = true
		rec.LegacyScript = mustHex(parseStr(m["legacy_script"]))
	}
	if cre, ok := m["creation"].(map[string]any); ok {
		rec.Creation = &chronikpb.LotusTxLocation{
			BlockId: mustHex(parseStr(cre["block_id"])),
			Height:  parseU64(cre["height"]),
			TxIndex: parseU32(cre["tx_index"]),
			Txid:    mustHex(parseStr(cre["txid"])),
			Txhash:  mustHex(parseStr(cre["txhash"])),
		}
	}
	return rec
}

func capturedRecordToProto(path string, raw json.RawMessage) proto.Message {
	var env struct {
		Token    string         `json:"snapshot_token"`
		Snapshot snapshot       `json:"snapshot"`
		Coverage coverage       `json:"coverage"`
		Data     map[string]any `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		panic(err)
	}
	snap := toPBSnapshot(env.Snapshot)
	cov := toPBCoverage(env.Coverage)
	switch {
	case strings.HasSuffix(path, "/transactions"):
		resp := &chronikpb.LotusBlockTxsResponse{
			SnapshotToken: env.Token, Snapshot: snap, Coverage: cov,
			NextCursor: parseStr(env.Data["next_cursor"]), Exhausted: parseBool(env.Data["exhausted"]),
		}
		if items, ok := env.Data["items"].([]any); ok {
			for _, it := range items {
				resp.Items = append(resp.Items, jsonTxSummaryToPB(it.(map[string]any)))
			}
		}
		return resp
	case strings.HasSuffix(path, "/inputs"):
		resp := &chronikpb.LotusTxInputsResponse{
			SnapshotToken: env.Token, Snapshot: snap, Coverage: cov,
			NextCursor: parseStr(env.Data["next_cursor"]), Exhausted: parseBool(env.Data["exhausted"]),
		}
		if items, ok := env.Data["items"].([]any); ok {
			for _, it := range items {
				resp.Items = append(resp.Items, jsonInputToPB(it.(map[string]any)))
			}
		}
		return resp
	case strings.HasSuffix(path, "/outputs"):
		resp := &chronikpb.LotusTxOutputsResponse{
			SnapshotToken: env.Token, Snapshot: snap, Coverage: cov,
			NextCursor: parseStr(env.Data["next_cursor"]), Exhausted: parseBool(env.Data["exhausted"]),
		}
		if items, ok := env.Data["items"].([]any); ok {
			for _, it := range items {
				resp.Items = append(resp.Items, jsonOutputToPB(it.(map[string]any)))
			}
		}
		return resp
	default:
		return &chronikpb.LotusBlockResponse{
			SnapshotToken: env.Token, Snapshot: snap, Coverage: cov,
			Block: jsonBlockDetailToPB(env.Data),
		}
	}
}
