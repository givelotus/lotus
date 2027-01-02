package main

import (
	"bufio"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/givelotus/lotus/explorer/stats/chronikpb"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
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
	addressStoreTime   = 30 * time.Second
	spentPerQuery      = 10_000
	blockTxsPageSize   = 128
	// A page of transactions has no size limit, because one transaction may take
	// 32 MiB of a block and more in the answer. It is read as it arrives, one
	// input or output at a time, and no single one is longer than this: an input
	// comes with the coin it spends, and each can take all of its transaction.
	maxTxPart = 72 << 20
	// How long such a page may take.
	blockTxsTime = 2 * time.Minute

	addressTables = "lotus_stats.address_blocks, lotus_stats.address_finders, lotus_stats.address_balances, lotus_stats.address_changes"

	rankingCacheFor = 10 * time.Second

	addressStatsPath = "/api/v1/stats/addresses"
	addressesRoute   = "/addresses/top"
)

// addressCountVersion names the rules by which coins are counted. Raise it with
// every change to them: the count, stopped or not, then begins again by itself.
const addressCountVersion = 1

var (
	errAddressSupply    = errors.New("address balances disagree with the circulating supply")
	errAddressUnchecked = errors.New("the supply of the last block read is not known now")
	errReadsBusy        = errors.New("statistics API is busy")
	errAddressStopped   = errors.New("the count is stopped: it disagreed with the circulating supply twice (see stats/README.md, Address balances)")
)

// addressChange is what one block did to the native coins of one key.
type addressChange struct{ atoms, mined, minedIn int64 }

// coinSpend is a spent coin; only its transaction tells whether it was mined.
type coinSpend struct {
	from  *addressChange
	txid  [32]byte
	atoms int64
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

// blockTx is a transaction as far as it has been read. Whether it is the
// coinbase comes after its coins.
type blockTx struct {
	txid     string
	coinbase bool
	received map[string]int64
	paid     []paidOutput // The coins in order, as far as a coinbase matters.
	spends   []coinSpend
}

func (b *addressBlock) output(tx *blockTx, o *chronikpb.TxOutput) error {
	key, ok, err := coinKey(o.GetOutputScript(), o.GetSats(), o.GetIsLegacy())
	if err != nil || !ok {
		return err
	}
	tx.received[key] += o.GetSats()
	if len(tx.spends) == 0 { // A coinbase spends no coin.
		tx.paid = append(tx.paid, paidOutput{o.GetSats(), key})
	}
	return nil
}

func (b *addressBlock) input(tx *blockTx, in *chronikpb.TxInput) error {
	if in.GetIsMint() || len(in.GetOutputScript()) == 0 { // An issuance, or the coinbase's own input.
		return nil
	}
	key, ok, err := coinKey(in.GetOutputScript(), in.GetSats(), in.GetIsLegacy())
	if err != nil || !ok {
		return err
	}
	spend := coinSpend{from: b.change(key), atoms: in.GetSats()}
	if copy(spend.txid[:], in.GetPrevOut().GetTxid()) != len(spend.txid) {
		return errors.New("unreadable spent coin")
	}
	tx.spends = append(tx.spends, spend)
	return nil
}

func (b *addressBlock) add(tx *blockTx) error {
	if tx.txid == "" {
		return errors.New("transaction without an id")
	}
	if b.block.height == 0 {
		b.coinbase = tx.txid
		clear(b.changes)
		return nil // No genesis output ever enters the coin set.
	}
	for key, atoms := range tx.received {
		c := b.change(key)
		c.atoms += atoms
		if tx.coinbase {
			c.minedIn += atoms
		}
	}
	for _, spend := range tx.spends {
		spend.from.atoms -= spend.atoms
	}
	b.spends = append(b.spends, tx.spends...)
	if tx.coinbase {
		if b.coinbase != "" || len(tx.spends) > 0 {
			return errors.New("block has two coinbases, or one that spends coins")
		}
		finder := blockFinder(tx.paid)
		b.coinbase, b.finder = tx.txid, &finder
	}
	return nil
}

// readTx reads one Tx message (chronik.proto) of a TxHistoryPage.
func (b *addressBlock) readTx(r *protoStream, size int64) error {
	tx := &blockTx{received: make(map[string]int64)}
	if err := r.fields(size, func(field protowire.Number, value uint64) error {
		switch field {
		case 1, 3, 4: // txid, inputs, outputs
			raw, err := r.bytes(value, maxTxPart)
			if err != nil {
				return err
			}
			switch field {
			case 1:
				tx.txid, _ = pbHash(raw)
			case 3:
				var in chronikpb.TxInput
				return errors.Join(proto.Unmarshal(raw, &in), b.input(tx, &in))
			case 4:
				var out chronikpb.TxOutput
				return errors.Join(proto.Unmarshal(raw, &out), b.output(tx, &out))
			}
		case 12:
			tx.coinbase = value != 0
		}
		return nil
	}); err != nil {
		return err
	}
	return b.add(tx)
}

// blockAddresses reads a block by its hash, so a replaced block is an error and
// never another block's content.
func (s source) blockAddresses(ctx context.Context, b block) (*addressBlock, error) {
	result := &addressBlock{block: b, changes: make(map[string]*addressChange)}
	client := *s.http
	client.Timeout = blockTxsTime
	for read := int64(0); read < b.txs; {
		var total, txs int64
		err := s.read(ctx, &client, "/block-txs/"+s.urlHash(b.hash), url.Values{
			"page": {strconv.FormatInt(read/blockTxsPageSize, 10)}, "page_size": {strconv.Itoa(blockTxsPageSize)},
		}, func(body io.Reader) error {
			r := &protoStream{r: bufio.NewReaderSize(body, 1<<16)}
			return r.fields(-1, func(field protowire.Number, value uint64) error {
				switch field {
				case 1: // txs
					txs++
					return result.readTx(r, int64(value))
				case 3: // num_txs
					total = int64(value)
				}
				return nil
			})
		})
		if err != nil {
			return nil, err
		}
		if total != b.txs || txs != min(blockTxsPageSize, b.txs-read) {
			return nil, errors.New("incomplete page of block transactions")
		}
		read += txs
	}
	if result.coinbase == "" {
		return nil, errors.New("block has no coinbase")
	}
	return result, nil
}

type addressPosition struct {
	height int64
	hash   string
	rules  int // The addressCountVersion that counted it.
}

// addressWork finds where the balances stand, the last of their blocks that is
// still in the served chain (-1: none that can be reached by undoing), and the
// next blocks to add. A block whose supply is not known yet waits for it, because
// nothing could check its balances.
func (s store) addressWork(ctx context.Context, budget int) (at addressPosition, ancestor int64, next []block, err error) {
	err = pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		v, err := s.load(ctx, tx, false)
		if err != nil {
			return err
		}
		var stoppedBy int
		if err := tx.QueryRow(ctx, `SELECT height, hash, count_version, CASE WHEN stopped THEN COALESCE(mismatch_version, 0) ELSE -1 END FROM lotus_stats.address_state`).
			Scan(&at.height, &at.hash, &at.rules, &stoppedBy); err != nil {
			return err
		}
		if stoppedBy == addressCountVersion {
			return errAddressStopped
		}
		if ancestor = at.height; v.tipHeight < 0 {
			return nil
		}
		if stoppedBy >= 0 || at.rules != addressCountVersion {
			ancestor = -1 // Stopped or counted under other rules: count again.
		} else if err := tx.QueryRow(ctx, `
SELECT COALESCE(max(a.height), -1) FROM lotus_stats.address_blocks a
JOIN lotus_stats.blocks b ON b.slot = $1 AND b.height = a.height AND b.hash = a.hash
WHERE a.height >= $2`, v.activeSlot, at.height-blockBudget).Scan(&ancestor); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
SELECT height, timestamp_seconds, transactions, hash, parent FROM lotus_stats.blocks
WHERE slot = $1 AND height > $2 AND issued_total_atoms IS NOT NULL ORDER BY height LIMIT $3`, v.activeSlot, ancestor, budget)
		if err != nil {
			return err
		}
		records, err := pgx.CollectRows(rows, pgx.RowToStructByPos[retainedBlock])
		for _, r := range records {
			if r.Height != ancestor+1+int64(len(next)) {
				break
			}
			next = append(next, block{r.Height, r.Time, r.Txs, r.Hash, r.Parent})
		}
		return err
	})
	return at, ancestor, next, err
}

// addressCount is the one writer of the balances.
type addressCount struct {
	db        store
	upstream  source
	budget    int           // Blocks per transaction.
	storeTime time.Duration // For a transaction of more than one block.
}

func newAddressCount(db store, upstream source) *addressCount {
	return &addressCount{db, upstream, addressBlockBudget, addressStoreTime}
}

// follow brings the balances up to the served chain: it undoes the blocks that
// left it and adds the new ones, in one transaction. A long gap is closed over
// several calls. Blocks that take too long to store together are stored in
// smaller groups, and a single block may take as long as it needs.
func (c *addressCount) follow(ctx context.Context) error {
	at, ancestor, next, err := c.db.addressWork(ctx, c.budget)
	if err != nil || (ancestor == at.height && len(next) == 0) {
		return err
	}
	if ancestor < 0 && len(next) == 0 {
		return nil // Nothing to begin with yet.
	}
	var blocks []*addressBlock
	var readErr error
	for start := time.Now(); len(blocks) < len(next) && time.Since(start) < addressReadTime; {
		b := next[len(blocks)]
		read, err := c.upstream.blockAddresses(ctx, b)
		if err != nil {
			readErr = fmt.Errorf("transactions at height %d: %w", b.height, err)
			break
		}
		blocks = append(blocks, read)
	}
	if len(blocks) == 0 && readErr != nil {
		return readErr
	}
	for {
		tooLong, err := c.store(ctx, at, ancestor, blocks)
		if tooLong {
			blocks = blocks[:len(blocks)/2]
			c.budget = len(blocks)
			log.Printf("addresses: storing took over %s, now %d blocks at a time", c.storeTime, c.budget)
			continue
		}
		if err == nil {
			c.budget = min(c.budget*2, addressBlockBudget)
		} else if errors.Is(err, errAddressSupply) {
			err = errors.Join(err, c.db.mismatchedAddresses(ctx, at, ancestor+int64(len(blocks))))
		}
		return errors.Join(readErr, err)
	}
}

func (c *addressCount) store(ctx context.Context, at addressPosition, ancestor int64, blocks []*addressBlock) (tooLong bool, err error) {
	if len(blocks) < 2 {
		return false, c.db.storeAddresses(ctx, at, ancestor, blocks)
	}
	limited, cancel := context.WithTimeout(ctx, c.storeTime)
	defer cancel()
	err = c.db.storeAddresses(limited, at, ancestor, blocks)
	return err != nil && limited.Err() != nil && ctx.Err() == nil, err
}

// mismatchedAddresses begins the count again at genesis, once. If that does not
// get past the same height either, the count stops, until addressCountVersion
// changes, instead of repeating itself.
func (s store) mismatchedAddresses(ctx context.Context, at addressPosition, height int64) error {
	stopped := false
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var now addressPosition
		var version int
		if err := tx.QueryRow(ctx, `SELECT height, hash, count_version, COALESCE(mismatch_version, 0) FROM lotus_stats.address_state FOR UPDATE`).Scan(&now.height, &now.hash, &now.rules, &version); err != nil {
			return err
		}
		if now != at {
			return errOtherWriter
		}
		if stopped = version == addressCountVersion; stopped {
			_, err := tx.Exec(ctx, `UPDATE lotus_stats.address_state SET mismatch_height = $1, stopped = true, complete = false`, height)
			return err
		}
		if err := resetAddresses(ctx, tx); err != nil {
			return err
		}
		log.Printf("addresses: counting again from genesis, because of height %d", height)
		_, err := tx.Exec(ctx, `UPDATE lotus_stats.address_state SET mismatch_height = $1, mismatch_version = $2`, height, addressCountVersion)
		return err
	})
	if err == nil && stopped {
		return errAddressStopped
	}
	return err
}

func (s store) storeAddresses(ctx context.Context, at addressPosition, ancestor int64, blocks []*addressBlock) error {
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		v, err := s.load(ctx, tx, false)
		if err != nil {
			return err
		}
		var now addressPosition
		if err := tx.QueryRow(ctx, `SELECT height, hash, count_version FROM lotus_stats.address_state FOR UPDATE`).Scan(&now.height, &now.hash, &now.rules); err != nil {
			return err
		}
		if now != at {
			return errOtherWriter
		}
		if ancestor < 0 && at.height >= 0 {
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
UPDATE lotus_stats.address_state SET height = $1, complete = complete OR $2, stopped = false, count_version = $3,
    mismatch_version = CASE WHEN $1 < mismatch_height THEN mismatch_version END,
    mismatch_height = CASE WHEN $1 < mismatch_height THEN mismatch_height END,
    hash = (SELECT hash FROM lotus_stats.address_blocks WHERE height = $1)`, height, v.freshness == "current" && height >= v.tipHeight, addressCountVersion); err != nil {
			return err
		}
		// The supply of the same block is counted from other facts (supply.go).
		var agrees bool
		err = tx.QueryRow(ctx, `
SELECT b.issued_total_atoms - b.protocol_burned_total_atoms - b.output_burned_total_atoms = a.total_atoms
FROM lotus_stats.address_state a JOIN lotus_stats.blocks b ON b.slot = $1 AND b.height = a.height AND b.hash = a.hash
WHERE b.issued_total_atoms IS NOT NULL`, v.activeSlot).Scan(&agrees)
		if errors.Is(err, pgx.ErrNoRows) {
			return errAddressUnchecked
		}
		if err == nil && !agrees {
			return fmt.Errorf("%w at height %d", errAddressSupply, height)
		}
		return err
	})
	// The CHECKs of these tables refuse what no right count can reach, such as a
	// balance below zero.
	var refused *pgconn.PgError
	if errors.As(err, &refused) && refused.Code == "23514" {
		return fmt.Errorf("%w: %w", errAddressSupply, err)
	}
	return err
}

// resetAddresses begins again at genesis.
func resetAddresses(ctx context.Context, tx pgx.Tx) error {
	if _, err := tx.Exec(ctx, "TRUNCATE "+addressTables); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE lotus_stats.address_state SET height = -1, hash = '', addresses = 0, total_atoms = 0, complete = false,
    mismatch_height = NULL, mismatch_version = NULL, stopped = false`)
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

// markMinedSpends works out the mined part of each change: the block's own
// rewards, less the spent coins that were rewards.
func markMinedSpends(ctx context.Context, tx pgx.Tx, blocks []*addressBlock) error {
	mined := make(map[string]bool)
	for _, b := range blocks {
		for start := 0; start < len(b.spends); start += spentPerQuery {
			var spent []string
			for _, spend := range b.spends[start:min(start+spentPerQuery, len(b.spends))] {
				spent = append(spent, hex.EncodeToString(spend.txid[:]))
			}
			rows, err := tx.Query(ctx, `SELECT coinbase_txid FROM lotus_stats.address_blocks WHERE coinbase_txid = ANY($1)`, spent)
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
		}
	}
	for _, b := range blocks {
		mined[b.coinbase] = true
		for _, c := range b.changes {
			c.mined = c.minedIn
		}
		for _, spend := range b.spends {
			if mined[hex.EncodeToString(spend.txid[:])] {
				spend.from.mined -= spend.atoms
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
	// The count still holds blocks that another branch has replaced, and is not
	// below the tip. It goes back once the supply of the block before them is known.
	Replaced bool `json:"replaced"`
	// The count disagreed with the supply twice and waits for a repair.
	Stopped bool `json:"stopped"`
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
SELECT height, hash, stopped, complete, addresses::text, total_atoms::text,
       COALESCE((SELECT atoms::text FROM lotus_stats.address_balances WHERE key = $1), '0')
FROM lotus_stats.address_state`, otherCoins).Scan(&at.height, &at.hash, &result.Stopped, &result.Complete, &addresses, &total, &other); err != nil {
			return err
		}
		result.AsOf = anchor{convertNodeHash(at.hash, order), strconv.FormatInt(at.height, 10)}
		result.TipHeight = strconv.FormatInt(v.tipHeight, 10)
		result.Replaced = at.height > v.tipHeight || at.height == v.tipHeight && at.hash != v.tipHash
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

// rankingReader reuses an answer younger than rankingCacheFor, so many open
// pages take one of the read slots the other statistics need, and not all.
type rankingReader struct {
	read func(context.Context) (addressRanking, error)
	now  func() time.Time

	mu     sync.Mutex
	at     time.Time
	cached []byte
}

func (r *rankingReader) body(ctx context.Context, active chan struct{}) ([]byte, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cached != nil && r.now().Sub(r.at) < rankingCacheFor {
		return r.cached, nil
	}
	select {
	case active <- struct{}{}:
		defer func() { <-active }()
	default:
		return nil, errReadsBusy
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	ranking, err := r.read(ctx)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(ranking)
	if err == nil {
		r.cached, r.at = raw, r.now()
	}
	return raw, err
}

func (r *rankingReader) serve(w http.ResponseWriter, req *http.Request, active chan struct{}) {
	w.Header().Set("Cache-Control", "no-store")
	raw, err := r.body(req.Context(), active)
	if err != nil {
		if !errors.Is(err, errNoRevision) && !errors.Is(err, errReadsBusy) {
			log.Print("could not read the address ranking")
		}
		http.Error(w, "statistics unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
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
