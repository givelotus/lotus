package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	sourcePrefix = "/v2/explorer/v1/"
	maxBody      = 262144
	pageSize     = 100
	zeroHash     = "0000000000000000000000000000000000000000000000000000000000000000"
)

var (
	hashPattern    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	profilePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	digits         = regexp.MustCompile(`^(0|[1-9][0-9]*)$`)
	errIdentity    = errors.New("source identity mismatch")
	errStalePin    = errors.New("source pin expired or changed")
	errBudget      = errors.New("fork exceeds reconciliation budget")
	errSourceBusy  = errors.New("native source HTTP 503")
)

type binding struct {
	ChainID      string `json:"chain_id"`
	Genesis      string `json:"genesis"`
	IndexProfile string `json:"profile_id"`
}

type identity struct {
	Profile  string  `json:"profile"`
	Binding  binding `json:"binding"`
	BlockOne string  `json:"block_one"`
}

func (id identity) valid() bool {
	return profilePattern.MatchString(id.Profile) && hashPattern.MatchString(id.Binding.ChainID) &&
		hashPattern.MatchString(id.Binding.Genesis) && hashPattern.MatchString(id.Binding.IndexProfile) &&
		hashPattern.MatchString(id.BlockOne) && id.BlockOne != zeroHash && id.BlockOne != id.Binding.Genesis
}

type anchor struct {
	Hash   string `json:"block_id"`
	Height string `json:"height"`
}

type coverage struct {
	From     string `json:"from_height"`
	Through  string `json:"through_height"`
	Complete bool   `json:"complete"`
	Scope    string `json:"scope"`
}

func (c coverage) covers(height string) bool {
	return c.Complete && c.From == "0" && c.Through == height && c.Scope == "canonical_confirmed"
}

type snapshot struct {
	binding
	Tip        string `json:"tip"`
	Height     string `json:"height"`
	Epoch      string `json:"service_epoch"`
	Generation string `json:"generation"`
}

type sourceStatus struct {
	Version    string   `json:"api_version"`
	Ready      bool     `json:"ready"`
	Reason     string   `json:"reason"`
	Indexed    anchor   `json:"indexed_anchor"`
	Authority  anchor   `json:"authoritative_anchor"`
	Epoch      string   `json:"service_epoch"`
	Generation string   `json:"generation"`
	Binding    binding  `json:"binding"`
	Coverage   coverage `json:"coverage"`
	Caps       struct {
		Blocks       bool `json:"blocks"`
		Transactions bool `json:"transactions"`
		Outputs      bool `json:"outputs"`
	} `json:"capabilities"`
}

type sourcePage struct {
	Version  string   `json:"api_version"`
	Token    string   `json:"snapshot_token"`
	Snapshot snapshot `json:"snapshot"`
	Coverage coverage `json:"coverage"`
	Data     struct {
		Items []struct {
			Hash   string `json:"block_id"`
			Parent string `json:"prev_id"`
			Height string `json:"height"`
			Time   string `json:"time"`
			Txs    string `json:"tx_count"`
			Status string `json:"status"`
		} `json:"items"`
		Next      json.RawMessage `json:"next_cursor"`
		Exhausted *bool           `json:"exhausted"`
	} `json:"data"`
}

type block struct {
	height, timestamp, txs int64
	hash, parent           string
}

type source struct {
	base *url.URL
	http *http.Client
	id   identity
}

type observation struct {
	snapshot snapshot
	token    string
	height   int64
	economic bool
}

func unsigned(value string, max uint64) (int64, bool) {
	n, err := strconv.ParseUint(value, 10, 64)
	return int64(n), err == nil && n <= max && digits.MatchString(value)
}

func (s source) get(ctx context.Context, route string, query url.Values, out any) error {
	// Native pinned reads are serialized by the index across clients. Brief
	// contention with the Explorer is retriable within the polling deadline;
	// never retry a stale pin or convert failed reads into qualified facts.
	for retry := 0; ; retry++ {
		err := s.getOnce(ctx, route, query, out)
		if !errors.Is(err, errSourceBusy) || retry == 3 {
			return err
		}
		timer := time.NewTimer(time.Duration(50<<retry) * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

func (s source) getOnce(ctx context.Context, route string, query url.Values, out any) error {
	u := s.base.ResolveReference(&url.URL{Path: sourcePrefix + route, RawQuery: query.Encode()})
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return err
	}
	res, err := s.http.Do(req)
	if err != nil {
		// Transport errors can include a full URL with an opaque source token.
		return errors.New("source request failed")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusConflict:
		return errStalePin
	case http.StatusServiceUnavailable:
		return errSourceBusy
	case http.StatusOK:
	default:
		return fmt.Errorf("source %s returned HTTP %d", route, res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxBody+1))
	if err != nil || len(body) > maxBody || json.Unmarshal(body, out) != nil {
		return fmt.Errorf("source %s returned an unreadable or oversized response", route)
	}
	return nil
}

func (s source) open(ctx context.Context) (observation, error) {
	var status sourceStatus
	if err := s.get(ctx, "status", nil, &status); err != nil {
		return observation{}, err
	}
	if status.Binding != s.id.Binding {
		return observation{}, errIdentity
	}
	height, validHeight := unsigned(status.Indexed.Height, math.MaxInt64-1)
	_, generationErr := strconv.ParseUint(status.Generation, 10, 64)
	if status.Version != "1" || !status.Ready || status.Reason != "ready" || !status.Caps.Blocks ||
		status.Indexed != status.Authority || !status.Coverage.covers(status.Indexed.Height) ||
		!validHeight || height < 1 || !hashPattern.MatchString(status.Indexed.Hash) ||
		status.Epoch == "" || len(status.Epoch) > 2048 || generationErr != nil || !digits.MatchString(status.Generation) {
		return observation{}, errors.New("source lacks a ready observation covering block one")
	}
	obs := observation{snapshot: snapshot{s.id.Binding, status.Indexed.Hash, status.Indexed.Height,
		status.Epoch, status.Generation}, height: height, economic: status.Caps.Transactions && status.Caps.Outputs}
	checkpoint, token, err := s.page(ctx, obs, 1, 2)
	if err != nil {
		return observation{}, err
	}
	if checkpoint[0].hash != s.id.BlockOne || checkpoint[0].parent != s.id.Binding.Genesis ||
		checkpoint[1].hash != s.id.Binding.Genesis {
		return observation{}, errIdentity
	}
	obs.token = token
	return obs, nil
}

// page reads a known inclusive top height and exact number of descending records.
func (s source) page(ctx context.Context, obs observation, top int64, size int) ([]block, string, error) {
	query := url.Values{
		"before_height": {strconv.FormatInt(top+1, 10)},
		"page_size":     {strconv.Itoa(size)},
	}
	if obs.token != "" {
		query.Set("snapshot_token", obs.token)
	}
	var page sourcePage
	if err := s.get(ctx, "blocks", query, &page); err != nil {
		return nil, "", err
	}
	if page.Snapshot.binding != s.id.Binding {
		return nil, "", errIdentity
	}
	if page.Snapshot != obs.snapshot || (obs.token != "" && page.Token != obs.token) {
		return nil, "", errStalePin
	}
	if page.Version != "1" || !page.Coverage.covers(obs.snapshot.Height) ||
		page.Token == "" || len(page.Token) > 2048 || len(page.Data.Items) != size || page.Data.Exhausted == nil {
		return nil, "", errors.New("invalid or incomplete source page")
	}
	exhausted := top-int64(size)+1 == 0
	if *page.Data.Exhausted != exhausted || (exhausted && string(page.Data.Next) != "null") {
		return nil, "", errors.New("contradictory source page exhaustion")
	}
	if !exhausted {
		var next string
		if json.Unmarshal(page.Data.Next, &next) != nil || strings.TrimSpace(next) == "" || len(next) > 2048 {
			return nil, "", errors.New("missing source page continuation")
		}
	}
	blocks := make([]block, 0, size)
	for i, item := range page.Data.Items {
		height, validHeight := unsigned(item.Height, math.MaxInt64-1)
		timestamp, validTime := unsigned(item.Time, 1<<48-1)
		txs, validCount := unsigned(item.Txs, math.MaxUint32)
		if !validHeight || height != top-int64(i) || !validTime || !validCount || txs == 0 || item.Status != "confirmed" ||
			!hashPattern.MatchString(item.Hash) || item.Hash == zeroHash || !hashPattern.MatchString(item.Parent) ||
			(height > 0 && item.Parent == zeroHash) ||
			(height == obs.height && item.Hash != obs.snapshot.Tip) ||
			(height == 0 && (item.Hash != s.id.Binding.Genesis || item.Parent != zeroHash)) ||
			(i > 0 && blocks[i-1].parent != item.Hash) {
			return nil, "", errors.New("source block violates identity, order or ancestry")
		}
		blocks = append(blocks, block{height, timestamp, txs, item.Hash, item.Parent})
	}
	return blocks, page.Token, nil
}
