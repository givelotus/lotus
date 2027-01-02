package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/jackc/pgx/v5"
)

const (
	topAddresses     = 100
	topFinders       = 10
	recentBlocks     = 100
	coinbaseMaturity = 100

	// Keys that are not a branch.
	otherCoins    = "other"
	finderShared  = "shared"
	finderUnknown = "unknown"

	// Blocks read before they are stored.
	addressBlockBudget = 256
	addressReadTime    = 8 * time.Second
	blockTxsPageSize   = 128
	maxBlockTxsBody    = 16 << 20

	addressTables = "lotus_stats.address_blocks, lotus_stats.address_finders, lotus_stats.address_balances, lotus_stats.address_changes"

	addressStatsPath = "/api/v1/stats/addresses"
	addressesRoute   = "/addresses/top"
)

var errAddressSupply = errors.New("address balances disagree with the circulating supply")

// addressChange is what one block did to the native coins of one key.
type addressChange struct{ atoms, mined, minedIn int64 }

// coinSpend is a spent coin; only its transaction tells whether it was mined.
type coinSpend struct {
	key, txid string
	atoms     int64
}

type addressBlock struct {
	block    block
	coinbase string
	finder   *string // nil for genesis, which nobody mined.
	changes  map[string]*addressChange
	spends   []coinSpend
}

func (b *addressBlock) change(key string) *addressChange {
	c := b.changes[key]
	if c == nil {
		c = &addressChange{}
		b.changes[key] = c
	}
	return c
}

// coinKey groups an output as the Explorer's address pages do
// (src/address-watches.ts): an address holds the plain outputs with that one
// branch. ok is false for an output that holds no native coin.
func coinKey(script []byte, atoms int64, legacy bool) (key string, ok bool, err error) {
	o, err := lotusOutputRecord(script, atoms, legacy)
	if err != nil || o.GetIsBurn() || o.GetHasToken() || atoms == 0 {
		return "", false, err
	}
	if paths := o.GetPaths(); o.GetFlags() == 0 && len(o.GetBranches()) == 1 && len(paths) == 1 && len(paths[0].GetIndices()) == 1 {
		key, _ = pbHash(o.GetBranches()[0])
		return key, true, nil
	}
	return otherCoins, true, nil
}

// blockFinder is the one address a coinbase pays besides the staking reward and
// the treasury. A block that pays several shares its reward, as a pool's does;
// nothing in a block names a pool.
func blockFinder(paid []paidOutput) string {
	split, ok := splitCoinbase(paid)
	if !ok {
		return finderUnknown
	}
	paid = paid[:len(paid)-1]
	if split.staker > 0 {
		paid = paid[:len(paid)-1]
	}
	finder := paid[0].branch
	for _, o := range paid {
		if o.branch == otherCoins {
			return finderUnknown
		}
		if o.branch != finder {
			return finderShared
		}
	}
	return finder
}

func (b *addressBlock) add(tx *chronikpb.Tx) error {
	txid, ok := pbHash(tx.GetTxid())
	if !ok {
		return errors.New("invalid transaction id")
	}
	if b.block.height == 0 {
		b.coinbase = txid
		return nil // No genesis output ever enters the coin set.
	}
	if tx.GetIsCoinbase() {
		if b.coinbase != "" {
			return errors.New("block has two coinbases")
		}
		b.coinbase = txid
	}
	var paid []paidOutput
	for _, o := range tx.GetOutputs() {
		key, ok, err := coinKey(o.GetOutputScript(), o.GetSats(), o.GetIsLegacy())
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		c := b.change(key)
		c.atoms += o.GetSats()
		if tx.GetIsCoinbase() {
			c.mined += o.GetSats()
			c.minedIn += o.GetSats()
			paid = append(paid, paidOutput{o.GetSats(), key})
		}
	}
	if tx.GetIsCoinbase() {
		finder := blockFinder(paid)
		b.finder = &finder
		return nil
	}
	for _, in := range tx.GetInputs() {
		if in.GetIsMint() {
			continue
		}
		key, ok, err := coinKey(in.GetOutputScript(), in.GetSats(), in.GetIsLegacy())
		spent, hashOK := pbHash(in.GetPrevOut().GetTxid())
		if err != nil || !hashOK {
			return errors.Join(err, errors.New("unreadable spent coin"))
		}
		if ok {
			b.change(key).atoms -= in.GetSats()
			b.spends = append(b.spends, coinSpend{key, spent, in.GetSats()})
		}
	}
	return nil
}

// blockAddresses reads a block by its hash, so a replaced block is an error and
// never another block's content.
func (s source) blockAddresses(ctx context.Context, b block) (*addressBlock, error) {
	result := &addressBlock{block: b, changes: make(map[string]*addressChange)}
	size := int64(blockTxsPageSize)
	for read := int64(0); read < b.txs; {
		var page chronikpb.TxHistoryPage
		err := s.getUpTo(ctx, "/block-txs/"+s.urlHash(b.hash), url.Values{
			"page": {strconv.FormatInt(read/size, 10)}, "page_size": {strconv.FormatInt(size, 10)},
		}, &page, maxBlockTxsBody)
		if errors.Is(err, errBodySize) && size > 1 {
			size /= 2 // read stays a multiple of it.
			continue
		}
		if err != nil {
			return nil, err
		}
		if int64(page.GetNumTxs()) != b.txs || int64(len(page.GetTxs())) != min(size, b.txs-read) {
			return nil, errors.New("incomplete page of block transactions")
		}
		for _, tx := range page.GetTxs() {
			if err := result.add(tx); err != nil {
				return nil, err
			}
		}
		read += int64(len(page.GetTxs()))
	}
	if result.coinbase == "" {
		return nil, errors.New("block has no coinbase")
	}
	return result, nil
}

type addressPosition struct {
	height int64
	hash   string
}

// addressWork finds where the balances stand, the last of their blocks that is
// still in the served chain (-1: none that can be reached by undoing), and the
// next blocks to add.
func (s store) addressWork(ctx context.Context) (at addressPosition, ancestor int64, next []block, err error) {
	err = pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		v, err := s.load(ctx, tx, false)
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT height, hash FROM lotus_stats.address_state`).Scan(&at.height, &at.hash); err != nil {
			return err
		}
		if ancestor = at.height; v.tipHeight < 0 {
			return nil
		}
		if err := tx.QueryRow(ctx, `
SELECT COALESCE(max(a.height), -1) FROM lotus_stats.address_blocks a
JOIN lotus_stats.blocks b ON b.slot = $1 AND b.height = a.height AND b.hash = a.hash
WHERE a.height >= $2`, v.activeSlot, at.height-blockBudget).Scan(&ancestor); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
SELECT height, timestamp_seconds, transactions, hash, parent FROM lotus_stats.blocks
WHERE slot = $1 AND height > $2 ORDER BY height LIMIT $3`, v.activeSlot, ancestor, addressBlockBudget)
		if err != nil {
			return err
		}
		records, err := pgx.CollectRows(rows, pgx.RowToStructByPos[retainedBlock])
		for _, r := range records {
			next = append(next, block{r.Height, r.Time, r.Txs, r.Hash, r.Parent})
		}
		return err
	})
	return at, ancestor, next, err
}

// followAddresses brings the balances up to the served chain: it undoes the
// blocks that left it and adds the new ones, in one transaction. A long gap is
// closed over several calls.
func followAddresses(ctx context.Context, db store, upstream source) error {
	at, ancestor, next, err := db.addressWork(ctx)
	if err != nil || (ancestor == at.height && len(next) == 0) {
		return err
	}
	var blocks []*addressBlock
	var readErr error
	for start := time.Now(); len(blocks) < len(next) && time.Since(start) < addressReadTime; {
		b := next[len(blocks)]
		read, err := upstream.blockAddresses(ctx, b)
		if err != nil {
			readErr = fmt.Errorf("transactions at height %d: %w", b.height, err)
			break
		}
		blocks = append(blocks, read)
	}
	if len(blocks) == 0 && readErr != nil {
		return readErr
	}
	storeCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return errors.Join(readErr, db.storeAddresses(storeCtx, at, ancestor, blocks))
}

func (s store) storeAddresses(ctx context.Context, at addressPosition, ancestor int64, blocks []*addressBlock) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		v, err := s.load(ctx, tx, false)
		if err != nil {
			return err
		}
		var now addressPosition
		if err := tx.QueryRow(ctx, `SELECT height, hash FROM lotus_stats.address_state FOR UPDATE`).Scan(&now.height, &now.hash); err != nil {
			return err
		}
		if now != at {
			return errOtherWriter
		}
		if ancestor < 0 {
			if err := resetAddresses(ctx, tx); err != nil {
				return err
			}
		} else if ancestor < at.height {
			if err := undoAddresses(ctx, tx, ancestor); err != nil {
				return err
			}
		}
		if len(blocks) > 0 {
			if err := addAddressBlocks(ctx, tx, blocks); err != nil {
				return err
			}
			if err := applyAddressChanges(ctx, tx, ancestor, 1); err != nil {
				return err
			}
		}
		height := ancestor + int64(len(blocks))
		if _, err := tx.Exec(ctx, `DELETE FROM lotus_stats.address_changes WHERE height <= $1`, height-blockBudget); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
UPDATE lotus_stats.address_state SET height = $1, complete = complete OR $2,
    hash = (SELECT hash FROM lotus_stats.address_blocks WHERE height = $1)`, height, v.freshness == "current" && height >= v.tipHeight); err != nil {
			return err
		}
		// The supply of the same block is counted from other facts (supply.go).
		var agrees bool
		err = tx.QueryRow(ctx, `
SELECT b.issued_total_atoms - b.protocol_burned_total_atoms - b.output_burned_total_atoms = a.total_atoms
FROM lotus_stats.address_state a JOIN lotus_stats.blocks b ON b.slot = $1 AND b.height = a.height AND b.hash = a.hash
WHERE b.issued_total_atoms IS NOT NULL`, v.activeSlot).Scan(&agrees)
		if err == nil && !agrees {
			return fmt.Errorf("%w at height %d", errAddressSupply, height)
		}
		if errors.Is(err, pgx.ErrNoRows) { // The supply is not filled this far yet.
			return nil
		}
		return err
	})
}

// resetAddresses begins again at genesis.
func resetAddresses(ctx context.Context, tx pgx.Tx) error {
	if _, err := tx.Exec(ctx, "TRUNCATE "+addressTables); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE lotus_stats.address_state SET height = -1, hash = '', addresses = 0, total_atoms = 0, complete = false`)
	return err
}

func undoAddresses(ctx context.Context, tx pgx.Tx, ancestor int64) error {
	if err := applyAddressChanges(ctx, tx, ancestor, -1); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM lotus_stats.address_changes WHERE height > $1`, ancestor); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
WITH gone AS (SELECT finder, count(*) AS blocks FROM lotus_stats.address_blocks WHERE height > $1 AND finder IS NOT NULL GROUP BY finder),
     emptied AS (DELETE FROM lotus_stats.address_finders f USING gone WHERE f.finder = gone.finder AND f.blocks = gone.blocks)
UPDATE lotus_stats.address_finders f SET blocks = f.blocks - gone.blocks FROM gone WHERE f.finder = gone.finder AND f.blocks > gone.blocks`, ancestor); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM lotus_stats.address_blocks WHERE height > $1`, ancestor)
	return err
}

// markMinedSpends takes spent rewards off the mined part of their keys.
func markMinedSpends(ctx context.Context, tx pgx.Tx, blocks []*addressBlock) error {
	mined := make(map[string]bool)
	var unknown []string
	for _, b := range blocks {
		for _, spend := range b.spends {
			unknown = append(unknown, spend.txid)
		}
	}
	rows, err := tx.Query(ctx, `SELECT coinbase_txid FROM lotus_stats.address_blocks WHERE coinbase_txid = ANY($1)`, unknown)
	if err != nil {
		return err
	}
	found, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, txid := range found {
		mined[txid] = true
	}
	for _, b := range blocks {
		mined[b.coinbase] = true
		for _, spend := range b.spends {
			if mined[spend.txid] {
				b.change(spend.key).mined -= spend.atoms
			}
		}
	}
	return nil
}

func addAddressBlocks(ctx context.Context, tx pgx.Tx, blocks []*addressBlock) error {
	if err := markMinedSpends(ctx, tx, blocks); err != nil {
		return err
	}
	if _, err := tx.CopyFrom(ctx, pgx.Identifier{"lotus_stats", "address_blocks"}, []string{"height", "hash", "coinbase_txid", "finder"},
		pgx.CopyFromSlice(len(blocks), func(i int) ([]any, error) {
			b := blocks[i]
			return []any{b.block.height, b.block.hash, b.coinbase, b.finder}, nil
		})); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO lotus_stats.address_finders SELECT finder, count(*) FROM lotus_stats.address_blocks WHERE height >= $1 AND finder IS NOT NULL GROUP BY finder
ON CONFLICT (finder) DO UPDATE SET blocks = address_finders.blocks + excluded.blocks`, blocks[0].block.height); err != nil {
		return err
	}
	var changes [][]any
	for _, b := range blocks {
		for key, c := range b.changes {
			if *c != (addressChange{}) {
				changes = append(changes, []any{b.block.height, key, c.atoms, c.mined, c.minedIn})
			}
		}
	}
	_, err := tx.CopyFrom(ctx, pgx.Identifier{"lotus_stats", "address_changes"}, []string{"height", "key", "atoms", "mined_atoms", "mined_in"}, pgx.CopyFromRows(changes))
	return err
}

// applyAddressChanges adds (sign 1) or takes back (sign -1) the recorded
// changes of every block above ancestor.
func applyAddressChanges(ctx context.Context, tx pgx.Tx, ancestor int64, sign int) error {
	const changed = `WITH d AS (SELECT key, $2 * sum(atoms) AS atoms, $2 * sum(mined_atoms) AS mined FROM lotus_stats.address_changes WHERE height > $1 GROUP BY key)`
	for _, query := range []string{
		`UPDATE lotus_stats.address_state SET total_atoms = total_atoms + COALESCE((SELECT sum(atoms) * $2 FROM lotus_stats.address_changes WHERE height > $1), 0)`,
		changed + `
UPDATE lotus_stats.address_balances b SET atoms = b.atoms + d.atoms, mined_atoms = b.mined_atoms + d.mined FROM d WHERE b.key = d.key`,
		changed + `, added AS (
    INSERT INTO lotus_stats.address_balances SELECT key, atoms, mined FROM d
    WHERE atoms <> 0 AND NOT EXISTS (SELECT FROM lotus_stats.address_balances b WHERE b.key = d.key) RETURNING key)
UPDATE lotus_stats.address_state SET addresses = addresses + (SELECT count(*) FROM added WHERE key <> '` + otherCoins + `')`,
		changed + `, emptied AS (
    DELETE FROM lotus_stats.address_balances b USING d WHERE b.key = d.key AND b.atoms = 0 RETURNING b.key)
UPDATE lotus_stats.address_state SET addresses = addresses - (SELECT count(*) FROM emptied WHERE key <> '` + otherCoins + `')`,
	} {
		if _, err := tx.Exec(ctx, query, ancestor, sign); err != nil {
			return err
		}
	}
	return nil
}

// addressHolding is one row of the ranking. The branch is in display order; the
// page shows it as an address.
type addressHolding struct {
	Branch string `json:"branch"`
	Atoms  string `json:"atoms"`
	// The part of Atoms that came straight from block rewards, and the part of
	// those too recent to spend.
	MinedAtoms    string `json:"mined_atoms"`
	ImmatureAtoms string `json:"immature_atoms"`
	Treasury      bool   `json:"treasury"`
}

// blockFinderCount is a share of the blocks: of one address, of the blocks that
// paid several (shared), of those whose coinbase does not show it (unknown), or
// of every address not listed (others).
type blockFinderCount struct {
	Kind   string `json:"kind"`
	Branch string `json:"branch,omitempty"`
	Recent int64  `json:"recent"`
	All    int64  `json:"all"`
}

type addressRanking struct {
	Binding   binding `json:"binding"`
	AsOf      anchor  `json:"as_of"`
	TipHeight string  `json:"tip_height"`
	// Until the count has reached the tip, only the fields above are set.
	Complete     bool               `json:"complete"`
	Addresses    string             `json:"addresses"`
	TotalAtoms   string             `json:"total_atoms"`
	OtherAtoms   string             `json:"other_atoms"` // Coins without a single address.
	Top          []addressHolding   `json:"top"`
	RecentBlocks int64              `json:"recent_blocks"`
	Blocks       int64              `json:"blocks"`
	Finders      []blockFinderCount `json:"finders"`
}

func (s store) topAddresses(ctx context.Context) (addressRanking, error) {
	order := s.nodeHashOrder()
	result := addressRanking{Binding: displayIdentity(s.id, order).Binding, Top: []addressHolding{}, Finders: []blockFinderCount{}}
	err := pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		v, err := s.load(ctx, tx, false)
		if err != nil {
			return err
		}
		if v.revision == 0 || v.tipHeight < 0 {
			return errNoRevision
		}
		var at addressPosition
		var addresses, total, other string
		if err := tx.QueryRow(ctx, `
SELECT height, hash, complete, addresses::text, total_atoms::text,
       COALESCE((SELECT atoms::text FROM lotus_stats.address_balances WHERE key = $1), '0')
FROM lotus_stats.address_state`, otherCoins).Scan(&at.height, &at.hash, &result.Complete, &addresses, &total, &other); err != nil {
			return err
		}
		result.AsOf = anchor{convertNodeHash(at.hash, order), strconv.FormatInt(at.height, 10)}
		result.TipHeight = strconv.FormatInt(v.tipHeight, 10)
		if !result.Complete {
			return nil
		}
		result.Addresses, result.TotalAtoms, result.OtherAtoms = addresses, total, other
		if err := result.readTop(ctx, tx, at.height, order); err != nil {
			return err
		}
		return result.readFinders(ctx, tx, at.height, order)
	})
	return result, err
}

func (r *addressRanking) readTop(ctx context.Context, tx pgx.Tx, height int64, order string) error {
	// A reward can be spent in the block coinbaseMaturity above its own.
	rows, err := tx.Query(ctx, `
WITH top AS (SELECT key, atoms, mined_atoms FROM lotus_stats.address_balances WHERE key <> $1 ORDER BY atoms DESC, key LIMIT $2),
     recent AS (SELECT key, sum(mined_in) AS atoms FROM lotus_stats.address_changes WHERE mined_in > 0 AND height > $3 GROUP BY key)
SELECT top.key, top.atoms::text, top.mined_atoms::text, COALESCE(recent.atoms, 0)::text
FROM top LEFT JOIN recent USING (key) ORDER BY top.atoms DESC, top.key`, otherCoins, topAddresses, height+1-coinbaseMaturity)
	if err != nil {
		return err
	}
	var row addressHolding
	_, err = pgx.ForEachRow(rows, []any{&row.Branch, &row.Atoms, &row.MinedAtoms, &row.ImmatureAtoms}, func() error {
		row.Treasury = row.Branch == defaultTreasuryBranch
		row.Branch = convertNodeHash(row.Branch, order)
		r.Top = append(r.Top, row)
		return nil
	})
	return err
}

func (r *addressRanking) readFinders(ctx context.Context, tx pgx.Tx, height int64, order string) error {
	r.Blocks, r.RecentBlocks = height, min(height, recentBlocks)
	rows, err := tx.Query(ctx, `
WITH recent AS (SELECT finder, count(*) AS blocks FROM lotus_stats.address_blocks WHERE height > $1 AND finder IS NOT NULL GROUP BY finder),
     listed AS (
    (SELECT finder FROM lotus_stats.address_finders ORDER BY blocks DESC, finder LIMIT $2) UNION
    (SELECT finder FROM recent ORDER BY blocks DESC, finder LIMIT $2) UNION VALUES ($3), ($4))
SELECT l.finder, COALESCE(r.blocks, 0), f.blocks FROM listed l
JOIN lotus_stats.address_finders f USING (finder) LEFT JOIN recent r USING (finder)
ORDER BY f.blocks DESC, l.finder`, height-recentBlocks, topFinders, finderShared, finderUnknown)
	if err != nil {
		return err
	}
	others := blockFinderCount{Kind: "others", Recent: r.RecentBlocks, All: r.Blocks}
	var finder string
	var row blockFinderCount
	if _, err = pgx.ForEachRow(rows, []any{&finder, &row.Recent, &row.All}, func() error {
		row.Kind, row.Branch = finder, ""
		if hashPattern.MatchString(finder) {
			row.Kind, row.Branch = "address", convertNodeHash(finder, order)
		}
		others.Recent -= row.Recent
		others.All -= row.All
		r.Finders = append(r.Finders, row)
		return nil
	}); err != nil {
		return err
	}
	if others.All > 0 {
		r.Finders = append(r.Finders, others)
	}
	return nil
}

func (s store) serveTopAddresses(w http.ResponseWriter, r *http.Request, active chan struct{}) {
	w.Header().Set("Cache-Control", "no-store")
	select {
	case active <- struct{}{}:
		defer func() { <-active }()
	default:
		http.Error(w, "statistics API is busy", http.StatusServiceUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	result, err := s.topAddresses(ctx)
	if err != nil {
		if !errors.Is(err, errNoRevision) {
			log.Print("could not read the address ranking")
		}
		http.Error(w, "statistics unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}

// handleTopAddresses serves the ranking the statistics reader keeps.
func (s *explorerServer) handleTopAddresses(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if !s.hasStats {
		writeErrorJSON(w, http.StatusNotFound, "addresses_not_configured", "No statistics are configured")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), proxyRequestDeadline)
	defer cancel()
	raw, err := s.statsRead(ctx, addressStatsPath)
	var ranking addressRanking
	if err != nil || json.Unmarshal(raw, &ranking) != nil ||
		ranking.Binding != displayIdentity(s.cfg.statsIdentity, s.cfg.hashOrder()).Binding {
		writeUnavailableJSON(w, "The address list is temporarily unavailable", "addresses_unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_ = json.NewEncoder(w).Encode(map[string]any{"api_version": "1", "data": ranking})
	}
}
