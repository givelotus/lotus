package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zeebo/blake3"
)

const miningPayoutPath = "/api/member/mining/payouts"
const miningPayoutPageSize = 25
const miningPayoutMaxBody = 2 << 20

var errMiningSnapshotChanged = errors.New("the chain changed while looking up mining payouts")
var errMiningInvalidResponse = errors.New("invalid mining payout index response")

type miningPayoutIndex struct {
	origin  *url.URL
	client  *http.Client
	profile walletLinkProfile
}

func newMiningPayoutIndex(origin string, profile *walletLinkProfile) (*miningPayoutIndex, error) {
	if origin == "" {
		return nil, nil
	}
	u, err := url.Parse(origin)
	if err != nil || profile == nil || u.Hostname() == "" || origin != u.Scheme+"://"+u.Host ||
		(u.Scheme != "https" && !(u.Scheme == "http" && net.ParseIP(u.Hostname()).IsLoopback())) {
		return nil, errors.New("Citizens mining payouts require a qualified wallet registry and a Chronik HTTPS origin")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &miningPayoutIndex{
		origin: u, profile: *profile,
		client: &http.Client{
			Transport:     transport,
			Timeout:       3500 * time.Millisecond,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

// Type-1 carries the 32-byte key hash. The only branch is the native
// DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG program.
func miningRewardBranch(address string, profile walletLinkProfile) (string, bool) {
	canonical, valid := canonicalWalletLinkAddress(address, profile)
	if !valid {
		return "", false
	}
	payload := canonical[len(profile.AddressHRP)+2 : len(canonical)-8]
	program := []byte("Lotus/v2/branch\x00\x00\x25\x7a\xba\x20")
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
	digest := blake3.Sum256(program)
	return hex.EncodeToString(digest[:]), true
}

type miningIndexSnapshot struct {
	Genesis    string `json:"genesis"`
	ChainID    string `json:"chain_id"`
	Profile    string `json:"profile_id"`
	Tip        string `json:"tip"`
	Height     string `json:"height"`
	Epoch      string `json:"service_epoch"`
	Generation string `json:"generation"`
}

type miningIndexEnvelope struct {
	Version  string              `json:"api_version"`
	Token    string              `json:"snapshot_token"`
	Snapshot miningIndexSnapshot `json:"snapshot"`
	Coverage struct {
		Complete bool   `json:"complete"`
		From     string `json:"from_height"`
		Through  string `json:"through_height"`
		Scope    string `json:"scope"`
	} `json:"coverage"`
	Data json.RawMessage `json:"data"`
}

func (index *miningPayoutIndex) read(ctx context.Context, path, token string, body []byte) (miningIndexEnvelope, error) {
	var result miningIndexEnvelope
	u := *index.origin
	u.Path = "/v2/explorer/v1" + path
	method := http.MethodGet
	if body != nil {
		method = http.MethodPost
		u.RawQuery = url.Values{"snapshot_token": {token}}.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(body))
	if err != nil {
		return result, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := index.client.Do(req)
	if err != nil {
		return result, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusConflict {
		return result, errMiningSnapshotChanged
	}
	if resp.StatusCode != http.StatusOK {
		return result, errMiningInvalidResponse
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, miningPayoutMaxBody+1))
	if err != nil || len(raw) > miningPayoutMaxBody || json.Unmarshal(raw, &result) != nil ||
		result.Version != "1" || result.Token == "" || len(result.Token) > 2048 ||
		!result.Coverage.Complete || result.Coverage.From != "0" || result.Coverage.Scope != "canonical_confirmed" ||
		result.Coverage.Through != result.Snapshot.Height {
		return result, errMiningInvalidResponse
	}
	return result, nil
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

func miningIndexNumber(value string) (uint64, bool) {
	number, err := strconv.ParseUint(value, 10, 64)
	return number, err == nil && strconv.FormatUint(number, 10) == value
}

func (index *miningPayoutIndex) page(ctx context.Context, root, cursor string) (miningPayoutPage, error) {
	p := index.profile
	anchor, err := index.read(ctx, "/blocks/by-height/1", "", nil)
	if err != nil {
		return miningPayoutPage{}, err
	}
	var checkpoint struct {
		ID     string `json:"block_id"`
		Height string `json:"height"`
		Status string `json:"status"`
	}
	tipHeight, canonicalHeight := miningIndexNumber(anchor.Snapshot.Height)
	_, canonicalGeneration := miningIndexNumber(anchor.Snapshot.Generation)
	if json.Unmarshal(anchor.Data, &checkpoint) != nil || checkpoint.ID != p.Checkpoint ||
		checkpoint.Height != "1" || checkpoint.Status != "confirmed" || anchor.Snapshot.Genesis != p.genesis ||
		anchor.Snapshot.ChainID != p.chainID || anchor.Snapshot.Profile != p.indexID ||
		!walletLinkHash.MatchString(anchor.Snapshot.Tip) || !canonicalHeight || tipHeight == 0 ||
		!canonicalGeneration || anchor.Snapshot.Epoch == "" || (tipHeight == 1 && anchor.Snapshot.Tip != p.Checkpoint) {
		return miningPayoutPage{}, errMiningInvalidResponse
	}
	query := struct {
		Branches []string `json:"any_branch"`
		Limit    string   `json:"page_size"`
		Cursor   string   `json:"cursor,omitempty"`
	}{[]string{root}, strconv.Itoa(miningPayoutPageSize), cursor}
	body, err := json.Marshal(query)
	if err != nil {
		return miningPayoutPage{}, err
	}
	reply, err := index.read(ctx, "/branches/outputs", anchor.Token, body)
	if err != nil {
		return miningPayoutPage{}, err
	}
	if reply.Token != anchor.Token || reply.Snapshot != anchor.Snapshot {
		return miningPayoutPage{}, errMiningSnapshotChanged
	}
	var data struct {
		Items []struct {
			Record struct {
				TxID     string     `json:"txid"`
				Index    string     `json:"out_idx"`
				Atoms    string     `json:"value"`
				Flags    string     `json:"flags"`
				Branches []string   `json:"branches"`
				Paths    [][]string `json:"paths"`
				Creation struct {
					TxID   string `json:"txid"`
					Height string `json:"height"`
					Index  string `json:"tx_index"`
				} `json:"creation"`
			} `json:"record"`
		} `json:"items"`
		Cursor    *string `json:"next_cursor"`
		Exhausted *bool   `json:"exhausted"`
	}
	if json.Unmarshal(reply.Data, &data) != nil || data.Items == nil || len(data.Items) > miningPayoutPageSize ||
		data.Exhausted == nil || *data.Exhausted != (data.Cursor == nil) ||
		(data.Cursor != nil && (*data.Cursor == "" || len(*data.Cursor) > 2048 || *data.Cursor == cursor)) {
		return miningPayoutPage{}, errMiningInvalidResponse
	}
	result := miningPayoutPage{
		Payouts: make([]miningPayout, 0, len(data.Items)), NextCursor: data.Cursor,
		Through: anchor.Snapshot.Height, UnitsPerCoin: "1000000",
	}
	for _, item := range data.Items {
		record := item.Record
		if record.Creation.Index != "0" || record.Flags != "0" || len(record.Branches) != 1 ||
			record.Branches[0] != root || len(record.Paths) != 1 || len(record.Paths[0]) != 1 || record.Paths[0][0] != "0" {
			continue
		}
		height, validHeight := miningIndexNumber(record.Creation.Height)
		atoms, validAtoms := miningIndexNumber(record.Atoms)
		_, validOutput := miningIndexNumber(record.Index)
		if !walletLinkHash.MatchString(record.TxID) || record.Creation.TxID != record.TxID ||
			!validHeight || height > tipHeight || !validAtoms || !validOutput {
			return miningPayoutPage{}, errMiningInvalidResponse
		}
		if atoms == 0 {
			continue
		}
		var wait *uint64
		if p.coinbaseMaturity > 0 {
			blocksAfterReward := tipHeight - height
			blocksRequired := p.coinbaseMaturity - 1
			remaining := blocksRequired - min(blocksRequired, blocksAfterReward)
			wait = &remaining
		}
		result.Payouts = append(result.Payouts, miningPayout{record.TxID, record.Index, record.Creation.Height, record.Atoms, wait})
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

func (index *miningPayoutIndex) register(mux *http.ServeMux, service *signup) {
	mux.HandleFunc("GET "+miningPayoutPath, service.protect(http.MethodGet, func(w http.ResponseWriter, r *http.Request) {
		digest, ok := service.sessionDigest(r)
		if !ok {
			memberUnauthorized(w)
			return
		}
		values, err := url.ParseQuery(r.URL.RawQuery)
		cursor := values.Get("cursor")
		if err != nil || (r.URL.RawQuery != "" && (len(values) != 1 || len(values["cursor"]) != 1 || cursor == "" || len(cursor) > 2048)) {
			authError(w, http.StatusBadRequest, "The mining payout page is invalid.")
			return
		}
		link, err := currentMiningLink(r.Context(), service.pool, index.profile, digest)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			memberUnauthorized(w)
			return
		case err != nil:
			sessionUnavailable(w)
			return
		}
		root, valid := miningRewardBranch(link.address, index.profile)
		if !valid {
			authError(w, http.StatusConflict, "Save a Vase receiving address to see mining payouts.")
			return
		}
		page, err := index.page(r.Context(), root, cursor)
		if errors.Is(err, errMiningSnapshotChanged) {
			authError(w, http.StatusConflict, "The chain changed. Refresh mining payouts.")
			return
		}
		if err != nil {
			authError(w, http.StatusServiceUnavailable, "Mining payouts are temporarily unavailable.")
			return
		}
		current, err := currentMiningLink(r.Context(), service.pool, index.profile, digest)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			memberUnauthorized(w)
		case err != nil:
			sessionUnavailable(w)
		case current != link:
			authError(w, http.StatusConflict, "The saved Vase address changed. Refresh your account.")
		default:
			page.Scope = walletLinkScope(index.profile, link.account, link.generation, link.revision, digest)
			authJSON(w, http.StatusOK, page)
		}
	}))
}
