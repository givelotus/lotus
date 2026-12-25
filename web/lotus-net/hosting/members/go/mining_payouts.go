package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/givelotus/lotus/web/lotus-net/hosting/members/go/chronikpb"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zeebo/blake3"
	"google.golang.org/protobuf/proto"
)

const miningPayoutPath = "/api/member/mining/payouts"
const miningPayoutPageSize = 25
const miningPayoutMaxBody = 2 << 20

var errMiningSnapshotChanged = errors.New("the chain changed while looking up mining payouts")
var errMiningInvalidResponse = errors.New("invalid mining payout index response")

type miningPayoutIndex struct {
	origin *url.URL
	client *http.Client
	chain  *walletChain
}

// newMiningPayoutIndex reads one network's Chronik index at origin. It is
// also where Citizens learns which chain that network's node is on. The
// origin is HTTPS, or plain HTTP to an address that is loopback or private:
// the seeds' read relays are private endpoints inside the cluster's network.
func newMiningPayoutIndex(origin string, network *walletLinkProfile) (*miningPayoutIndex, error) {
	if origin == "" {
		return nil, nil
	}
	u, err := url.Parse(origin)
	private := func(host net.IP) bool { return host.IsLoopback() || host.IsPrivate() }
	if err != nil || network == nil || u.Hostname() == "" || origin != u.Scheme+"://"+u.Host ||
		(u.Scheme != "https" && !(u.Scheme == "http" && private(net.ParseIP(u.Hostname())))) {
		return nil, errors.New("Citizens mining payouts require LOTUS_CITIZENS_NETWORK and a Chronik origin that is HTTPS or a private address")
	}
	transport, err := miningTransport(u)
	if err != nil {
		return nil, err
	}
	index := &miningPayoutIndex{
		origin: u,
		client: &http.Client{
			Transport:     transport,
			Timeout:       3500 * time.Millisecond,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	index.chain = newWalletChain(*network, func(ctx context.Context) (string, error) {
		anchor, err := index.blockOne(ctx)
		if err != nil {
			return "", err
		}
		return hex.EncodeToString(anchor.GetBlock().GetSummary().GetBlockId()), nil
	})
	return index, nil
}

// blockOne reads block one from the node's index, with the snapshot the read
// was made at. Its shape is checked, and on a network that is one chain
// (mainnet) the node's chain ID as well: which testnet chain the node is on is
// the node's to say.
func (index *miningPayoutIndex) blockOne(ctx context.Context) (*chronikpb.LotusBlockResponse, error) {
	var anchor chronikpb.LotusBlockResponse
	if err := index.readProto(ctx, "/explorer/blocks/by-height/1", "", nil, &anchor); err != nil {
		return nil, err
	}
	summary, snap := anchor.GetBlock().GetSummary(), anchor.Snapshot
	if !validMiningCoverage(anchor.Coverage, snap, anchor.SnapshotToken) ||
		summary == nil || len(summary.BlockId) != 32 || summary.Height != 1 || summary.Status != "confirmed" ||
		len(snap.Tip) != 32 || snap.Height == 0 || len(snap.ServiceEpoch) == 0 ||
		(snap.Height == 1 && !bytes.Equal(snap.Tip, summary.BlockId)) {
		return nil, errMiningInvalidResponse
	}
	if only := index.chain.network.chainID; only != "" && hex.EncodeToString(snap.ChainId) != only {
		return nil, errMiningInvalidResponse
	}
	return &anchor, nil
}

// Type-1 carries the 32-byte key hash. The only branch is the native
// DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG program.
func miningRewardBranch(address string, profile walletLinkProfile, chainID []byte) ([32]byte, bool) {
	canonical, valid := canonicalWalletLinkAddress(address, profile)
	if !valid || (profile.Network != mainnetRpcNetwork && profile.Network != testnetRpcNetwork) {
		return [32]byte{}, false
	}

	// The node changed the signing ChainID and branch tag together. The
	// chain ID in the bound snapshot chooses the corresponding tag. Mainnet
	// is one chain and has only the current tag.
	var branchTag string
	switch id := hex.EncodeToString(chainID); {
	case profile.chainID != "" && id != profile.chainID:
		return [32]byte{}, false
	case id == historicalPayoutChainID:
		branchTag = "Lotus/v2/branch"
	case id == resetPayoutChainID, id == mainnetChainID:
		branchTag = "Lotus/branch"
	default:
		return [32]byte{}, false
	}
	payload := canonical[len(profile.AddressHRP)+2 : len(canonical)-8]
	program := []byte(branchTag + "\x00\x00\x25\x7a\xba\x20")
	var accumulator uint16
	var bits uint
	for i := range len(payload) {
		accumulator = accumulator<<5 | uint16(strings.IndexByte(walletAddressAlphabet, payload[i]))
		bits += 5
		if bits >= 8 {
			bits -= 8
			program = append(program, byte(accumulator>>bits))
		}
	}
	program = append(program, 0x92, 0xbb)
	return blake3.Sum256(program), true
}

const miningProtobufContentType = "application/x-protobuf"

func validMiningCoverage(cov *chronikpb.LotusCoverage, snap *chronikpb.LotusSnapshot, token string) bool {
	return snap != nil && cov != nil &&
		token != "" && len(token) <= 2048 &&
		cov.Complete && cov.FromHeight == 0 && cov.Scope == "canonical_confirmed" &&
		cov.ThroughHeight == snap.Height
}

func (index *miningPayoutIndex) readProto(ctx context.Context, path, token string, reqMsg, respMsg proto.Message) error {
	u := *index.origin
	u.Path = path
	method := http.MethodGet
	var body []byte
	if reqMsg != nil {
		var err error
		body, err = proto.Marshal(reqMsg)
		if err != nil {
			return err
		}
		method = http.MethodPost
		u.RawQuery = url.Values{"snapshot_token": {token}}.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Accept", miningProtobufContentType)
	if reqMsg != nil {
		req.Header.Set("Content-Type", miningProtobufContentType)
	}
	resp, err := index.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusConflict {
		return errMiningSnapshotChanged
	}
	if resp.StatusCode != http.StatusOK {
		return errMiningInvalidResponse
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, miningPayoutMaxBody+1))
	if err != nil || len(raw) > miningPayoutMaxBody || proto.Unmarshal(raw, respMsg) != nil {
		return errMiningInvalidResponse
	}
	return nil
}

func formatMiningTxID(txid []byte, order string) string {
	if order == "reverse-native" {
		reversed := make([]byte, len(txid))
		for i, b := range txid {
			reversed[len(txid)-1-i] = b
		}
		return hex.EncodeToString(reversed)
	}
	return hex.EncodeToString(txid)
}

type miningPayout struct {
	TxID   string  `json:"txid"`
	Output string  `json:"output"`
	Height string  `json:"height"`
	Atoms  string  `json:"atoms"`
	Wait   *uint64 `json:"blocksToMaturity"`
}

type miningPayoutPage struct {
	Payouts      []miningPayout `json:"payouts"`
	NextCursor   *string        `json:"nextCursor"`
	Through      string         `json:"throughHeight"`
	UnitsPerCoin string         `json:"atomicUnitsPerCoin"`
	Scope        string         `json:"scope"`
}

// page lists payouts to address on the chain p was read from. If the node has
// moved to another chain since, the caller is told the chain changed.
func (index *miningPayoutIndex) page(ctx context.Context, p walletLinkProfile, address, cursor string) (miningPayoutPage, error) {
	anchor, err := index.blockOne(ctx)
	if err != nil {
		return miningPayoutPage{}, err
	}
	if hex.EncodeToString(anchor.Block.Summary.BlockId) != p.Checkpoint {
		return miningPayoutPage{}, errMiningSnapshotChanged
	}
	snap := anchor.Snapshot
	root, valid := miningRewardBranch(address, p, snap.ChainId)
	if !valid {
		return miningPayoutPage{}, errMiningInvalidResponse
	}
	tipHeight := snap.Height
	query := &chronikpb.BranchQueryRequest{
		AnyBranch: [][]byte{root[:]},
		PageSize:  proto.Uint32(miningPayoutPageSize),
		Cursor:    cursor,
	}
	var reply chronikpb.BranchQueryResponse
	if err := index.readProto(ctx, "/branches/outputs", anchor.SnapshotToken, query, &reply); err != nil {
		return miningPayoutPage{}, err
	}
	if !validMiningCoverage(reply.Coverage, reply.Snapshot, reply.SnapshotToken) {
		return miningPayoutPage{}, errMiningInvalidResponse
	}
	if reply.SnapshotToken != anchor.SnapshotToken || !proto.Equal(reply.Snapshot, snap) {
		return miningPayoutPage{}, errMiningSnapshotChanged
	}
	if len(reply.Items) > miningPayoutPageSize ||
		reply.Exhausted != (reply.NextCursor == "") ||
		(reply.NextCursor != "" && (len(reply.NextCursor) > 2048 || reply.NextCursor == cursor)) {
		return miningPayoutPage{}, errMiningInvalidResponse
	}
	var nextCursor *string
	if reply.NextCursor != "" {
		c := reply.NextCursor
		nextCursor = &c
	}
	result := miningPayoutPage{
		Payouts: make([]miningPayout, 0, len(reply.Items)), NextCursor: nextCursor,
		Through: strconv.FormatUint(tipHeight, 10), UnitsPerCoin: "1000000",
	}
	for _, item := range reply.Items {
		record := item.GetRecord()
		if record == nil || record.Creation == nil {
			return miningPayoutPage{}, errMiningInvalidResponse
		}
		if record.Creation.TxIndex != 0 || record.Flags != 0 || len(record.Branches) != 1 ||
			!bytes.Equal(record.Branches[0], root[:]) || len(record.Paths) != 1 ||
			len(record.Paths[0].GetIndices()) != 1 || record.Paths[0].Indices[0] != 0 {
			continue
		}
		if len(record.Txid) != 32 || !bytes.Equal(record.Creation.Txid, record.Txid) ||
			record.Creation.Height > tipHeight {
			return miningPayoutPage{}, errMiningInvalidResponse
		}
		if record.Value == 0 {
			continue
		}
		var wait *uint64
		if p.coinbaseMaturity > 0 {
			blocksAfterReward := tipHeight - record.Creation.Height
			blocksRequired := p.coinbaseMaturity - 1
			remaining := blocksRequired - min(blocksRequired, blocksAfterReward)
			wait = &remaining
		}
		result.Payouts = append(result.Payouts, miningPayout{
			TxID:   formatMiningTxID(record.Txid, p.rpcHashOrder),
			Output: strconv.FormatUint(uint64(record.OutIdx), 10),
			Height: strconv.FormatUint(record.Creation.Height, 10),
			Atoms:  strconv.FormatUint(record.Value, 10),
			Wait:   wait,
		})
	}
	return result, nil
}

type miningPayoutLink struct {
	account, generation, address string
	revision                     int64
}

func currentMiningLink(ctx context.Context, pool *pgxpool.Pool, profile walletLinkProfile, digest [32]byte) (miningPayoutLink, error) {
	var link miningPayoutLink
	err := pool.QueryRow(ctx, `
		SELECT a.id::text, a.wallet_link_generation::text, COALESCE(l.address, ''), COALESCE(l.revision, 0)
		FROM citizens.sessions s
		JOIN citizens.accounts a ON a.id = s.account_id
		LEFT JOIN citizens.wallet_links l ON l.account_id = a.id AND l.profile_id = $2 AND l.checkpoint = $3
		WHERE s.token_digest = $1 AND s.expires_at > statement_timestamp() AND a.email_verified_at IS NOT NULL
	`, digest[:], profile.ID, profile.Checkpoint).Scan(&link.account, &link.generation, &link.address, &link.revision)
	return link, err
}

// registerMiningPayouts serves payout history for each network that has an
// index. The request names the network as it does for the wallet link.
func (service *signup) registerMiningPayouts(mux *http.ServeMux, chains *walletChains) {
	mux.HandleFunc("GET "+miningPayoutPath, service.protect(http.MethodGet, func(w http.ResponseWriter, r *http.Request) {
		digest, ok := service.sessionDigest(r)
		if !ok {
			memberUnauthorized(w)
			return
		}
		values, err := url.ParseQuery(r.URL.RawQuery)
		cursor := values.Get("cursor")
		valid := err == nil
		for key, given := range values {
			valid = valid && len(given) == 1 &&
				(key == "network" || (key == "cursor" && cursor != "" && len(cursor) <= 2048))
		}
		if !valid {
			authError(w, http.StatusBadRequest, "The mining payout page is invalid.")
			return
		}
		profile, ok := chains.forRequest(w, r)
		if !ok {
			return
		}
		index := chains.payouts[profile.name]
		if index == nil {
			authError(w, http.StatusNotFound, "This account service does not serve that Lotus network.")
			return
		}
		link, err := currentMiningLink(r.Context(), service.pool, profile, digest)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			memberUnauthorized(w)
			return
		case err != nil:
			sessionUnavailable(w)
			return
		}
		if _, valid := canonicalWalletLinkAddress(link.address, profile); !valid {
			authError(w, http.StatusConflict, "Save a Vase receiving address to see mining payouts.")
			return
		}
		page, err := index.page(r.Context(), profile, link.address, cursor)
		if errors.Is(err, errMiningSnapshotChanged) {
			authError(w, http.StatusConflict, "The chain changed. Refresh mining payouts.")
			return
		}
		if err != nil {
			authError(w, http.StatusServiceUnavailable, "Mining payouts are temporarily unavailable.")
			return
		}
		current, err := currentMiningLink(r.Context(), service.pool, profile, digest)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			memberUnauthorized(w)
		case err != nil:
			sessionUnavailable(w)
		case current != link:
			authError(w, http.StatusConflict, "The saved Vase address changed. Refresh your account.")
		default:
			page.Scope = walletLinkScope(profile, link.account, link.generation, link.revision, digest)
			authJSON(w, http.StatusOK, page)
		}
	}))
}
