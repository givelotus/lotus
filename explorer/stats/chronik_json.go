package main

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"strconv"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"google.golang.org/protobuf/proto"
)

// The node's confirmed-index API replies in binary protobuf
// (lotus_index.proto). The browser client reads JSON with hex hashes, decimal
// string integers and explicit nulls. This file converts each route's reply
// into that JSON and must stay shape-identical to decodeRouteResponse,
// decodeLotusError and encodeBranchQueryRequest in explorer/chronik-proto.mjs;
// TestChronikJSONMatchesNodeDecoder feeds the same bytes through both.

type jsonObject = map[string]any

const maxBlockTransactions = 1 << 25

var (
	routeOutput        = regexp.MustCompile(`^/outputs/([0-9a-f]{64})/([0-9]+)$`)
	routeBlockTxs      = regexp.MustCompile(`^/blocks/[^/]+/transactions$`)
	routeBlock         = regexp.MustCompile(`^/blocks/(by-height/)?([^/]+)$`)
	routeTx            = regexp.MustCompile(`^/transactions/by-(id|hash)/([0-9a-f]{64})$`)
	routeTxInputs      = regexp.MustCompile(`^/transactions/by-id/[^/]+/inputs$`)
	routeTxOutputs     = regexp.MustCompile(`^/transactions/by-id/[^/]+/outputs$`)
	routeTxWitnesses   = regexp.MustCompile(`^/transactions/by-id/[^/]+/witnesses$`)
	routeTxWire        = regexp.MustCompile(`^/transactions/by-id/[^/]+/wire$`)
	routeAsset         = regexp.MustCompile(`^/assets/[^/]+$`)
	routeAssetEvents   = regexp.MustCompile(`^/assets/[^/]+/events$`)
	routeAssetOutputs  = regexp.MustCompile(`^/assets/[^/]+/outputs$`)
	lowerHexPattern    = regexp.MustCompile(`^(?:[0-9a-f]{2})*$`)
	errUnknownRoute    = errors.New("unknown confirmed-index route")
	errBranchQueryJSON = errors.New("malformed branch query request")
	errBlockTxCount    = errors.New("block transaction count exceeds the limit")
)

// chronikReply is one decoded upstream reply: the JSON served to the browser
// plus the typed parts the pinned proxy checks before serving it.
type chronikReply struct {
	body     jsonObject
	status   *chronikpb.LotusStatusResponse // set for /status
	snapshot *chronikpb.LotusSnapshot       // set for every other route and for errors
}

func hex32(b []byte) string {
	if len(b) == 0 {
		return zeroHash
	}
	return hex.EncodeToString(b)
}

func dec64(n uint64) string { return strconv.FormatUint(n, 10) }
func dec32(n uint32) string { return strconv.FormatUint(uint64(n), 10) }

func jsonList[T any](items []T, convert func(T) any) []any {
	out := make([]any, 0, len(items))
	for _, item := range items {
		out = append(out, convert(item))
	}
	return out
}

func snapshotJSON(s *chronikpb.LotusSnapshot, order string) any {
	if s == nil {
		return nil
	}
	return jsonObject{
		"chain_id": hex32(s.GetChainId()), "genesis": formatHashBytes32(s.GetGenesis(), order), "profile_id": hex32(s.GetProfileId()),
		"tip": formatHashBytes32(s.GetTip(), order), "height": dec64(s.GetHeight()),
		"service_epoch": hex.EncodeToString(s.GetServiceEpoch()), "generation": dec64(s.GetGeneration()),
	}
}

func coverageJSON(c *chronikpb.LotusCoverage) any {
	if c == nil {
		return nil
	}
	return jsonObject{
		"from_height": dec64(c.GetFromHeight()), "through_height": dec64(c.GetThroughHeight()),
		"complete": c.GetComplete(), "scope": c.GetScope(),
	}
}

func anchorJSON(a *chronikpb.LotusAnchor, order string) any {
	if a == nil {
		return nil
	}
	return jsonObject{"block_id": formatHashBytes32(a.GetBlockId(), order), "height": dec64(a.GetHeight())}
}

func statusJSON(s *chronikpb.LotusStatusResponse, order string) jsonObject {
	out := jsonObject{
		"api_version": "1", "ready": s.GetReady(), "reason": s.GetReason(),
		"indexed_anchor": anchorJSON(s.GetIndexedAnchor(), order), "authoritative_anchor": anchorJSON(s.GetAuthoritativeAnchor(), order),
		"service_epoch": hex.EncodeToString(s.GetServiceEpoch()),
		"generation":    nil, "binding": nil, "coverage": coverageJSON(s.GetCoverage()),
		"capabilities": nil, "limits": nil,
	}
	if s.Generation != nil {
		out["generation"] = dec64(s.GetGeneration())
	}
	if b := s.GetBinding(); b != nil {
		out["binding"] = jsonObject{
			"chain_id": hex32(b.GetChainId()), "genesis": formatHashBytes32(b.GetGenesis(), order), "profile_id": hex32(b.GetProfileId()),
		}
	}
	if c := s.GetCapabilities(); c != nil {
		out["capabilities"] = jsonObject{
			"blocks": c.GetBlocks(), "transactions": c.GetTransactions(), "transaction_wire": c.GetTransactionWire(),
			"outputs": c.GetOutputs(), "assets": c.GetAssets(), "asset_events": c.GetAssetEvents(),
			"branches": c.GetBranches(), "accepted_pool": c.GetAcceptedPool(),
			"detached_history": c.GetDetachedHistory(), "finality": c.GetFinality(),
		}
	}
	if l := s.GetLimits(); l != nil {
		out["limits"] = jsonObject{
			"request_bytes": dec64(l.GetRequestBytes()), "response_bytes": dec64(l.GetResponseBytes()),
			"page_size": dec64(l.GetPageSize()), "cursor_bytes": dec64(l.GetCursorBytes()),
			"wire_chunk_bytes": dec64(l.GetWireChunkBytes()), "examined_records": dec64(l.GetExaminedRecords()),
			"key_reads": dec64(l.GetKeyReads()),
		}
	}
	if f := s.GetFeeRate(); f != nil {
		fee := jsonObject{
			"atoms_per_kcu":       dec64(f.GetAtomsPerKcu()),
			"height":              dec64(f.GetHeight()),
			"floor_atoms_per_kcu": dec64(f.GetFloorAtomsPerKcu()),
		}
		if blockID := f.GetBlockId(); len(blockID) != 0 {
			fee["block_id"] = formatHashBytes(blockID, order)
		}
		out["fee_rate"] = fee
	}
	if l := s.GetCoinLifespan(); l != nil {
		out["coin_lifespan"] = jsonObject{"height": dec64(l.GetHeight()), "target_block_interval_seconds": dec32(l.GetTargetBlockIntervalSeconds()),
			"min_blocks": dec64(l.GetMinBlocks()), "max_blocks": dec64(l.GetMaxBlocks())}
	}
	if l := s.GetBlockSizeLimit(); l != nil {
		out["block_size_limit"] = jsonObject{"limit": dec64(l.GetLimit()), "median": dec64(l.GetMedian()), "window": dec32(l.GetWindow()), "height": dec64(l.GetHeight())}
	}
	if s.DustLimitAtoms != nil {
		out["dust_limit_atoms"] = dec64(s.GetDustLimitAtoms())
	}
	if s.RentAtomsPerBlockQ32 != nil {
		out["rent_atoms_per_block_q32"] = s.GetRentAtomsPerBlockQ32()
	}
	return out
}

func txLocationJSON(l *chronikpb.LotusTxLocation, order string) any {
	if l == nil {
		return nil
	}
	return jsonObject{
		"block_id": formatHashBytes32(l.GetBlockId(), order), "height": dec64(l.GetHeight()), "tx_index": dec32(l.GetTxIndex()),
		"txid": formatHashBytes32(l.GetTxid(), order), "txhash": formatHashBytes32(l.GetTxhash(), order),
	}
}

// Zero was the default for old messages. A block location establishes
// confirmation on those replies.
func txStatus(value chronikpb.TxStatus, hasLocation bool) string {
	switch value {
	case chronikpb.TxStatus_TX_STATUS_UNCONFIRMED:
		if hasLocation {
			return "confirmed"
		}
		return "unconfirmed"
	case chronikpb.TxStatus_TX_STATUS_FROZEN:
		return "frozen"
	case chronikpb.TxStatus_TX_STATUS_CONFIRMED:
		return "confirmed"
	default:
		return "unknown"
	}
}

// An input's resolved coin shows its creation without later spends.
func outputJSON(o *chronikpb.LotusOutputRecord, omitSpend bool, order string) jsonObject {
	out := jsonObject{
		"txid": formatHashBytes32(o.GetTxid(), order), "out_idx": dec32(o.GetOutIdx()), "flags": dec32(o.GetFlags()),
		"value": dec64(o.GetValue()), "has_token": o.GetHasToken(), "token_id": formatHashBytes32(o.GetTokenId(), order),
		"is_burn": o.GetIsBurn(), "has_state": o.GetHasState(), "state_root": formatHashBytes32(o.GetStateRoot(), order),
		"branches": jsonList(o.GetBranches(), func(b []byte) any { return formatHashBytes32(b, order) }),
		"paths": jsonList(o.GetPaths(), func(p *chronikpb.LotusBranchPath) any {
			return jsonList(p.GetIndices(), func(i uint32) any { return dec32(i) })
		}),
		"creation":  txLocationJSON(o.GetCreation(), order),
		"tx_status": txStatus(o.GetTxStatus(), o.GetCreation() != nil),
	}
	if o.GetIsLegacy() {
		out["is_legacy"] = true
		out["legacy_script"] = hex.EncodeToString(o.GetLegacyScript())
	}
	if o.ExpiryHeight != nil {
		out["expiry_height"] = dec64(o.GetExpiryHeight())
	}
	if !omitSpend {
		out["spend"] = nil
		if s := o.GetSpend(); s != nil {
			spend := jsonObject{"transaction": txLocationJSON(s.GetTransaction(), order), "input_index": dec32(s.GetInputIndex())}
			if s.GetExpired() {
				spend["expired"] = true
			}
			out["spend"] = spend
		}
		if spend := o.GetUnconfirmedSpend(); spend != nil {
			out["unconfirmed_spend"] = jsonObject{
				"txid": formatHashBytes(spend.GetTxid(), order), "input_index": dec32(spend.GetInputIndex()),
				"tx_status": txStatus(spend.GetTxStatus(), false),
			}
		}
	}
	return out
}

func liveOutputJSON(order string) func(*chronikpb.LotusOutputRecord) any {
	return func(o *chronikpb.LotusOutputRecord) any { return outputJSON(o, false, order) }
}

func wireRangeJSON(r *chronikpb.LotusWireRange) jsonObject {
	return jsonObject{"offset": dec64(r.GetOffset()), "length": dec64(r.GetLength())}
}

func blockSummaryInto(out jsonObject, s *chronikpb.LotusBlockSummary, order string) jsonObject {
	out["block_id"] = formatHashBytes32(s.GetBlockId(), order)
	out["prev_id"] = formatHashBytes32(s.GetPrevId(), order)
	out["height"] = dec64(s.GetHeight())
	out["time"] = dec64(s.GetTime())
	out["size"] = dec64(s.GetSize())
	out["tx_count"] = dec32(s.GetTxCount())
	out["status"] = s.GetStatus()
	out["confirmations"] = dec64(s.GetConfirmations())
	return out
}

func blockSummaryJSON(order string) func(*chronikpb.LotusBlockSummary) any {
	return func(s *chronikpb.LotusBlockSummary) any { return blockSummaryInto(jsonObject{}, s, order) }
}

func validateBlockDetailHeader(d *chronikpb.LotusBlockDetail) error {
	s := d.GetSummary()
	matchesSummary := func(header nativeBlockHeader) bool {
		return header.prevID == hex32(s.GetPrevId()) && header.time == s.GetTime() &&
			header.size == s.GetSize() && header.height == s.GetHeight()
	}
	h := d.GetHeader()
	var typed nativeBlockHeader
	if h != nil {
		typed = nativeBlockHeader{
			prevID: hex32(h.GetPrevId()), bits: h.GetBits(), time: h.GetTime(), nonce: h.GetNonce(),
			version: h.GetVersion(), size: h.GetSize(), height: h.GetHeight(),
			txRoot: hex32(h.GetTxRoot()), stateRoot: hex32(h.GetStateRoot()),
		}
		if !matchesSummary(typed) {
			return errors.New("native header fields disagree with block summary")
		}
	}
	if raw := d.GetHeaderWire(); len(raw) != 0 {
		wire, err := decodeNativeBlockHeader(raw)
		if err != nil {
			return err
		}
		if !matchesSummary(wire) || (h != nil && wire != typed) {
			return errors.New("native header wire bytes disagree with typed fields or block summary")
		}
	}
	return nil
}

func blockDetailJSON(d *chronikpb.LotusBlockDetail, order string) any {
	out := jsonObject{}
	if s := d.GetSummary(); s != nil {
		blockSummaryInto(out, s, order)
	}
	out["header_wire"] = hex.EncodeToString(d.GetHeaderWire())
	out["body_availability"] = d.GetBodyAvailability()
	out["finality"] = d.GetFinality()
	out["header"] = nil
	if h := d.GetHeader(); h != nil {
		out["header"] = jsonObject{
			"prev_id": formatHashBytes32(h.GetPrevId(), order), "bits": dec32(h.GetBits()), "time": dec64(h.GetTime()),
			"nonce": dec64(h.GetNonce()), "version": dec32(h.GetVersion()), "size": dec64(h.GetSize()),
			"height": dec64(h.GetHeight()), "tx_root": formatHashBytes32(h.GetTxRoot(), order), "state_root": formatHashBytes32(h.GetStateRoot(), order),
		}
	}
	return out
}

func txSummaryInto(out jsonObject, s *chronikpb.LotusTxSummary, order string) jsonObject {
	out["txid"] = formatHashBytes32(s.GetTxid(), order)
	out["txhash"] = formatHashBytes32(s.GetTxhash(), order)
	out["location"] = nil
	if l := s.GetLocation(); l != nil {
		out["location"] = jsonObject{
			"block_id": formatHashBytes32(l.GetBlockId(), order), "height": dec64(l.GetHeight()), "tx_index": dec32(l.GetTxIndex()),
		}
	}
	out["status"] = s.GetStatus()
	out["confirmations"] = dec64(s.GetConfirmations())
	out["input_count"] = dec32(s.GetInputCount())
	out["output_count"] = dec32(s.GetOutputCount())
	out["wire_size"] = dec64(s.GetWireSize())
	return out
}

func txSummaryJSON(order string) func(*chronikpb.LotusTxSummary) any {
	return func(s *chronikpb.LotusTxSummary) any { return txSummaryInto(jsonObject{}, s, order) }
}

func orDefault(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func txDetailJSON(d *chronikpb.LotusTxDetail, order string) any {
	out := jsonObject{}
	if s := d.GetSummary(); s != nil {
		txSummaryInto(out, s, order)
	}
	out["lock"] = dec64(d.GetLock())
	out["core_available"] = d.GetCoreAvailable()
	out["witness_available"] = d.GetWitnessAvailable()
	out["wire_available"] = d.GetWireAvailable()
	out["finality"] = d.GetFinality()
	out["accounting"] = jsonObject{"availability": orDefault(d.GetAccountingAvailability(), "unknown")}
	return out
}

func txInputJSON(order string) func(*chronikpb.LotusTxInputRecord) any {
	return func(in *chronikpb.LotusTxInputRecord) any {
		out := jsonObject{
			"input_index": dec32(in.GetInputIndex()), "flags": dec32(in.GetFlags()), "kind": in.GetKind(),
			"prev_txid": formatHashBytes32(in.GetPrevTxid(), order), "prev_index": dec32(in.GetPrevIndex()),
			"sequence": dec32(in.GetSequence()), "path_index": nil,
			"witness_count": dec32(in.GetWitnessCount()),
		}
		if in.PathIndex != nil {
			out["path_index"] = dec32(in.GetPathIndex())
		}
		coinbase := jsonObject{"present": in.GetCoinbaseData().GetPresent(), "wire_ref": nil}
		if ref := in.GetCoinbaseData().GetWireRef(); ref != nil {
			coinbase["wire_ref"] = wireRangeJSON(ref)
		}
		out["coinbase_data"] = coinbase
		resolved := jsonObject{"availability": "not_applicable"}
		if coin := in.GetResolvedCoin(); coin != nil {
			resolved["availability"] = coin.GetAvailability()
			if coin.GetOutput() != nil {
				resolved["output"] = outputJSON(coin.GetOutput(), true, order)
			}
		}
		out["resolved_coin"] = resolved
		return out
	}
}

func witnessTableJSON(t *chronikpb.LotusWitnessTableRef) jsonObject {
	return jsonObject{"count": dec32(t.GetCount()), "table_ref": wireRangeJSON(t.GetTableRef()), "inline": nil}
}

func witnessJSON(w *chronikpb.LotusWitnessRecord) any {
	return jsonObject{
		"witness_index": dec32(w.GetWitnessIndex()), "script": wireRangeJSON(w.GetScript()),
		"siblings": witnessTableJSON(w.GetSiblings()), "arguments": witnessTableJSON(w.GetArguments()),
	}
}

func optionalString(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}

func assetJSON(order string) func(*chronikpb.LotusAssetSummary) any {
	return func(a *chronikpb.LotusAssetSummary) any {
		meta := a.GetMetadata()
		metadata := jsonObject{
			"availability": orDefault(meta.GetAvailability(), "unknown"),
			"name":         nil, "symbol": nil, "decimals": nil, "issuer": nil, "mint_cap": nil,
		}
		if meta != nil {
			metadata["name"] = optionalString(meta.Name)
			metadata["symbol"] = optionalString(meta.Symbol)
			metadata["issuer"] = optionalString(meta.Issuer)
			metadata["mint_cap"] = optionalString(meta.MintCap)
			if meta.Decimals != nil {
				metadata["decimals"] = dec32(meta.GetDecimals())
			}
		}
		return jsonObject{
			"token_id": formatHashBytes32(a.GetTokenId(), order), "first_seen": txLocationJSON(a.GetFirstSeen(), order),
			"event_count": dec64(a.GetEventCount()), "output_count": dec64(a.GetOutputCount()),
			"metadata": metadata,
			"supply":   jsonObject{"availability": orDefault(a.GetSupply().GetAvailability(), "unknown")},
		}
	}
}

func assetEventJSON(order string) func(*chronikpb.LotusAssetEvent) any {
	return func(e *chronikpb.LotusAssetEvent) any {
		return jsonObject{
			"token_id": formatHashBytes32(e.GetTokenId(), order), "location": txLocationJSON(e.GetLocation(), order),
			"spent_units": orDefault(e.GetSpentUnits(), "0"), "output_units": orDefault(e.GetOutputUnits(), "0"),
			"explicit_burn_units": orDefault(e.GetExplicitBurnUnits(), "0"),
			"minted_units":        orDefault(e.GetMintedUnits(), "0"),
			"implicit_burn_units": orDefault(e.GetImplicitBurnUnits(), "0"),
			"has_mint_input":      e.GetHasMintInput(),
		}
	}
}

func branchMatchJSON(order string) func(*chronikpb.BranchMatch) any {
	return func(m *chronikpb.BranchMatch) any {
		out := jsonObject{
			"record":             nil,
			"matching_positions": jsonList(m.GetMatchingPositions(), func(i uint32) any { return dec32(i) }),
		}
		if m.GetRecord() != nil {
			out["record"] = outputJSON(m.GetRecord(), false, order)
		}
		return out
	}
}

type pinnedEnvelope interface {
	proto.Message
	GetSnapshotToken() string
	GetSnapshot() *chronikpb.LotusSnapshot
	GetCoverage() *chronikpb.LotusCoverage
}

type pagedEnvelope interface {
	pinnedEnvelope
	GetNextCursor() string
	GetExhausted() bool
}

func envelopeReply(m pinnedEnvelope, data any, order string) chronikReply {
	return chronikReply{snapshot: m.GetSnapshot(), body: jsonObject{
		"api_version": "1", "snapshot_token": m.GetSnapshotToken(),
		"snapshot": snapshotJSON(m.GetSnapshot(), order), "coverage": coverageJSON(m.GetCoverage()), "data": data,
	}}
}

func decodeSingle[M pinnedEnvelope, D comparable](raw []byte, m M, data func(M) D, convert func(D) any, order string) (chronikReply, error) {
	if err := proto.Unmarshal(raw, m); err != nil {
		return chronikReply{}, err
	}
	var absent D
	if d := data(m); d != absent {
		return envelopeReply(m, convert(d), order), nil
	}
	return envelopeReply(m, nil, order), nil
}

func decodePaged[M pagedEnvelope, I any](raw []byte, m M, items func(M) []I, convert func(I) any, order string) (chronikReply, error) {
	if err := proto.Unmarshal(raw, m); err != nil {
		return chronikReply{}, err
	}
	data := jsonObject{"items": jsonList(items(m), convert), "next_cursor": nil, "exhausted": m.GetExhausted()}
	if next := m.GetNextCursor(); next != "" {
		data["next_cursor"] = next
	}
	return envelopeReply(m, data, order), nil
}

// decodeRouteResponse converts a 200 reply for a browser route (the path
// after the Explorer API prefix) into the browser's JSON.
func decodeRouteResponse(routePath string, raw []byte, order string) (chronikReply, error) {
	resolved, err := normalizeNodeHashOrder(order)
	if err != nil {
		return chronikReply{}, err
	}
	switch {
	case routePath == "/status":
		status := &chronikpb.LotusStatusResponse{}
		if err := proto.Unmarshal(raw, status); err != nil {
			return chronikReply{}, err
		}
		if blockID := status.GetFeeRate().GetBlockId(); len(blockID) != 0 && len(blockID) != 32 {
			return chronikReply{}, errors.New("invalid fee quote block identity")
		}
		return chronikReply{body: statusJSON(status, resolved), status: status}, nil
	case branchQueryRoutes[routePath]:
		m := &chronikpb.BranchQueryResponse{}
		convert := branchMatchJSON(resolved)
		reply, err := decodePaged(raw, m, (*chronikpb.BranchQueryResponse).GetItems, convert, resolved)
		if err == nil {
			data := reply.body["data"].(jsonObject)
			data["posting_reads"] = dec64(m.GetPostingReads())
			data["work"] = dec64(m.GetWork())
			data["unconfirmed_items"] = jsonList(m.GetUnconfirmedItems(), convert)
		}
		return reply, err
	case routeOutput.MatchString(routePath):
		var response chronikpb.LotusOutputResponse
		if err := proto.Unmarshal(raw, &response); err != nil {
			return chronikReply{}, err
		}
		outpoint := routeOutput.FindStringSubmatch(routePath)
		output := response.GetOutput()
		if formatHashBytes(output.GetTxid(), resolved) != outpoint[1] || dec32(output.GetOutIdx()) != outpoint[2] {
			return chronikReply{}, errors.New("output does not match the requested outpoint")
		}
		return envelopeReply(&response, outputJSON(output, false, resolved), resolved), nil
	case routePath == "/blocks":
		response := &chronikpb.LotusBlocksResponse{}
		reply, err := decodePaged(raw, response, (*chronikpb.LotusBlocksResponse).GetItems, blockSummaryJSON(resolved), resolved)
		if err != nil {
			return reply, err
		}
		for _, item := range response.GetItems() {
			if item.GetTxCount() > maxBlockTransactions {
				return chronikReply{}, errBlockTxCount
			}
		}
		return reply, nil
	case routeBlockTxs.MatchString(routePath):
		return decodePaged(raw, &chronikpb.LotusBlockTxsResponse{}, (*chronikpb.LotusBlockTxsResponse).GetItems, txSummaryJSON(resolved), resolved)
	case routeBlock.MatchString(routePath):
		var response chronikpb.LotusBlockResponse
		if err := proto.Unmarshal(raw, &response); err != nil {
			return chronikReply{}, err
		}
		selector := routeBlock.FindStringSubmatch(routePath)
		block := response.GetBlock()
		summary := block.GetSummary()
		id := summary.GetBlockId()
		actual := formatHashBytes(id, resolved)
		if selector[1] != "" {
			actual = dec64(summary.GetHeight())
		}
		if len(id) != 32 || actual != selector[2] {
			return chronikReply{}, errors.New("block does not match the requested selector")
		}
		if summary.GetTxCount() > maxBlockTransactions {
			return chronikReply{}, errBlockTxCount
		}
		if err := validateBlockDetailHeader(block); err != nil {
			return chronikReply{}, err
		}
		return envelopeReply(&response, blockDetailJSON(block, resolved), resolved), nil
	case routeTx.MatchString(routePath):
		var response chronikpb.LotusTxResponse
		if err := proto.Unmarshal(raw, &response); err != nil {
			return chronikReply{}, err
		}
		selector := routeTx.FindStringSubmatch(routePath)
		tx := response.GetTx()
		summary := tx.GetSummary()
		txID, txHash := summary.GetTxid(), summary.GetTxhash()
		digest := txID
		if selector[1] == "hash" {
			digest = txHash
		}
		if len(txID) != 32 || len(txHash) != 32 || formatHashBytes(digest, resolved) != selector[2] {
			return chronikReply{}, errors.New("transaction does not match the requested selector")
		}
		return envelopeReply(&response, txDetailJSON(tx, resolved), resolved), nil
	case routeTxInputs.MatchString(routePath):
		return decodePaged(raw, &chronikpb.LotusTxInputsResponse{}, (*chronikpb.LotusTxInputsResponse).GetItems, txInputJSON(resolved), resolved)
	case routeTxOutputs.MatchString(routePath):
		return decodePaged(raw, &chronikpb.LotusTxOutputsResponse{}, (*chronikpb.LotusTxOutputsResponse).GetItems, liveOutputJSON(resolved), resolved)
	case routeTxWitnesses.MatchString(routePath):
		return decodePaged(raw, &chronikpb.LotusTxWitnessesResponse{}, (*chronikpb.LotusTxWitnessesResponse).GetItems, witnessJSON, resolved)
	case routeTxWire.MatchString(routePath):
		m := &chronikpb.LotusTxWireResponse{}
		if err := proto.Unmarshal(raw, m); err != nil {
			return chronikReply{}, err
		}
		data := jsonObject{
			"txid": formatHashBytes32(m.GetTxid(), resolved), "txhash": formatHashBytes32(m.GetTxhash(), resolved),
			"total_bytes": dec64(m.GetTotalBytes()), "offset": dec64(m.GetOffset()),
			"bytes_hex": hex.EncodeToString(m.GetWireBytes()), "next_offset": nil,
		}
		if m.NextOffset != nil {
			data["next_offset"] = dec64(m.GetNextOffset())
		}
		return envelopeReply(m, data, resolved), nil
	case routePath == "/assets":
		return decodePaged(raw, &chronikpb.LotusAssetsResponse{}, (*chronikpb.LotusAssetsResponse).GetItems, assetJSON(resolved), resolved)
	case routeAsset.MatchString(routePath):
		return decodeSingle(raw, &chronikpb.LotusAssetResponse{}, (*chronikpb.LotusAssetResponse).GetAsset, assetJSON(resolved), resolved)
	case routeAssetEvents.MatchString(routePath):
		return decodePaged(raw, &chronikpb.LotusAssetEventsResponse{}, (*chronikpb.LotusAssetEventsResponse).GetItems, assetEventJSON(resolved), resolved)
	case routeAssetOutputs.MatchString(routePath):
		return decodePaged(raw, &chronikpb.LotusAssetOutputsResponse{}, (*chronikpb.LotusAssetOutputsResponse).GetItems, liveOutputJSON(resolved), resolved)
	}
	return chronikReply{}, errUnknownRoute
}

// decodeLotusError converts any non-200 reply into the browser's error JSON.
func decodeLotusError(raw []byte, order string) (chronikReply, error) {
	resolved, err := normalizeNodeHashOrder(order)
	if err != nil {
		return chronikReply{}, err
	}
	e := &chronikpb.LotusError{}
	if err := proto.Unmarshal(raw, e); err != nil {
		return chronikReply{}, err
	}
	return chronikReply{snapshot: e.GetSnapshot(), body: jsonObject{
		"api_version": "1",
		"error":       jsonObject{"code": e.GetCode(), "meaning": e.GetMessage()},
		"snapshot":    snapshotJSON(e.GetSnapshot(), resolved), "coverage": coverageJSON(e.GetCoverage()),
	}}, nil
}

func branchRoot(v any, order string) ([]byte, error) {
	s, ok := v.(string)
	if !ok {
		return nil, errBranchQueryJSON
	}
	return parseHashBytes(s, order)
}

func branchRoots(v any, order string) ([][]byte, error) {
	list, ok := v.([]any)
	if !ok {
		return nil, errBranchQueryJSON
	}
	roots := make([][]byte, 0, len(list))
	for _, item := range list {
		root, err := branchRoot(item, order)
		if err != nil {
			return nil, err
		}
		roots = append(roots, root)
	}
	return roots, nil
}

// The browser sends uint32 fields as JSON integers or decimal strings.
func branchUint32(v any) (uint32, error) {
	switch n := v.(type) {
	case float64:
		if n == math.Trunc(n) && n >= 0 && n <= math.MaxUint32 {
			return uint32(n), nil
		}
	case string:
		if digits.MatchString(n) {
			if parsed, err := strconv.ParseUint(n, 10, 32); err == nil {
				return uint32(parsed), nil
			}
		}
	}
	return 0, errBranchQueryJSON
}

// encodeBranchQueryRequest converts the browser's JSON branch query into the
// protobuf body of POST /branches/outputs and /branches/utxos.
func encodeBranchQueryRequest(raw []byte, order string) ([]byte, error) {
	resolved, err := normalizeNodeHashOrder(order)
	if err != nil {
		return nil, err
	}
	var parsed any
	if json.Unmarshal(raw, &parsed) != nil {
		return nil, errBranchQueryJSON
	}
	query, ok := parsed.(map[string]any)
	if !ok {
		return nil, errBranchQueryJSON
	}
	req := &chronikpb.BranchQueryRequest{}
	if v, present := query["any_branch"]; present {
		if req.AnyBranch, err = branchRoots(v, resolved); err != nil {
			return nil, err
		}
	}
	if v, present := query["positions"]; present {
		clauses, ok := v.([]any)
		if !ok {
			return nil, errBranchQueryJSON
		}
		for _, item := range clauses {
			clause, ok := item.(map[string]any)
			if !ok {
				return nil, errBranchQueryJSON
			}
			out := &chronikpb.BranchPositionClause{}
			if out.Position, err = branchUint32(clause["position"]); err != nil {
				return nil, err
			}
			if out.Roots, err = branchRoots(clause["roots"], resolved); err != nil {
				return nil, err
			}
			req.Positions = append(req.Positions, out)
		}
	}
	if v := query["page_size"]; v != nil {
		size, err := branchUint32(v)
		if err != nil {
			return nil, err
		}
		req.PageSize = &size
	}
	if v := query["cursor"]; v != nil {
		if req.Cursor, ok = v.(string); !ok {
			return nil, errBranchQueryJSON
		}
	}
	if v := query["include_burn"]; v != nil {
		include, ok := v.(bool)
		if !ok {
			return nil, errBranchQueryJSON
		}
		req.IncludeBurn = &include
	}
	return proto.MarshalOptions{Deterministic: true}.Marshal(req)
}
