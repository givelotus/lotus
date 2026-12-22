package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"math/big"
	"math/bits"
	"net"
	"net/http"
	"net/netip"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zeebo/blake3"
)

//go:embed migrations/019_genesis_grind.sql
var genesisGrindMigration string

//go:embed migrations/021_genesis_stateless_shares.sql
var genesisStatelessMigration string

const (
	genesisHeaderLen              = 134
	genesisDefaultNonceOff        = 42
	genesisDefaultNonceLen        = 8
	genesisIDFunctionName         = "blake3:Lotus/header/work+Lotus/blockid"
	genesisDefaultChunkSize       = uint64(1) << 36 // 68,719,476,736 nonces per assignment
	genesisDefaultLeaseTTL        = 10 * time.Minute
	genesisMaxSharesPerReq        = 256
	genesisMaxHashesDeltaPerReq   = int64(1) << 44 // 17.5T hashes per single stateless request cap
	genesisRatchetMarginBits      = 10             // keep share target within 2^10 of current best block ID
	genesisMaxWorkerLabel         = 64
	genesisMaxLeaderboard         = 100
	genesisCandidatesDefaultLimit = 25
	genesisCandidatesMaxLimit     = 100
	genesisCandidatesMaxOffset    = 100000

	genesisJobPath         = "/api/v1/citizens/genesis/job"
	genesisAssignmentsPath = "/api/v1/citizens/genesis/assignments"
	genesisSharesPath      = "/api/v1/citizens/genesis/shares"
	genesisProgressPath    = "/api/v1/citizens/genesis/progress"
	genesisLeaderboardPath = "/api/v1/citizens/genesis/leaderboard"
	genesisCandidatesPath  = "/api/v1/citizens/genesis/candidates"
	genesisClosePath       = "/api/v1/citizens/genesis/operator/close"

	genesisBodyDomain = "Lotus/header/body"
	genesisWorkDomain = "Lotus/header/work"
	genesisIDDomain   = "Lotus/blockid"
)

var (
	errGenesisNoJob               = errors.New("no genesis job available")
	errGenesisJobClosed           = errors.New("genesis job is closed")
	errGenesisJobExists           = errors.New("genesis job for this header already exists")
	errGenesisRangeExhausted      = errors.New("genesis nonce space exhausted")
	errGenesisAssignmentNotFound  = errors.New("genesis assignment not found")
	errGenesisAssignmentForbidden = errors.New("genesis assignment belongs to another account")
	errGenesisAssignmentExpired   = errors.New("genesis assignment expired or reissued")
)

// defaultGenesisShareTarget returns a 32-byte little-endian uint256 share
// target with 25 leading zero bits (~33.5M expected hashes per share, roughly
// one share per minute for a browser).
func defaultGenesisShareTarget() [32]byte {
	var target [32]byte
	for i := 0; i < 28; i++ {
		target[i] = 0xff
	}
	// Bytes 31, 30, 29 are 0x00 (24 leading zero bits); byte 28 = 0x7f adds 1
	// more leading zero bit (25 total).
	target[28] = 0x7f
	return target
}

func reverseBytes32(in [32]byte) [32]byte {
	var out [32]byte
	for i := 0; i < 32; i++ {
		out[i] = in[31-i]
	}
	return out
}

func countLeadingZeroBitsBE(be [32]byte) int {
	total := 0
	for _, b := range be {
		if b == 0 {
			total += 8
			continue
		}
		total += bits.LeadingZeros8(b)
		break
	}
	return total
}

// compareUint256LE compares two 32-byte little-endian unsigned 256-bit integers.
// Returns -1 if a < b, 0 if a == b, +1 if a > b.
func compareUint256LE(a, b [32]byte) int {
	for i := 31; i >= 0; i-- {
		if a[i] < b[i] {
			return -1
		}
		if a[i] > b[i] {
			return 1
		}
	}
	return 0
}

// effectiveGenesisShareTarget ratchets the share target tighter monotonically
// as stronger candidates are found: it requires at least
// (bestLeadingZeroBits - genesisRatchetMarginBits) leading zero bits in
// display (big-endian) order, while never loosening past baseTarget.
func effectiveGenesisShareTarget(baseTarget [32]byte, best *genesisBestShare) [32]byte {
	if best == nil {
		return baseTarget
	}
	bestZeros := countLeadingZeroBitsBE(reverseBytes32(best.BlockID))
	if bestZeros <= genesisRatchetMarginBits {
		return baseTarget
	}
	ratchetZeros := bestZeros - genesisRatchetMarginBits
	if ratchetZeros > 255 {
		ratchetZeros = 255
	}
	var be [32]byte
	fullZeroBytes := ratchetZeros / 8
	remZeroBits := uint(ratchetZeros % 8)
	if fullZeroBytes < 32 {
		be[fullZeroBytes] = byte(0xff >> remZeroBits)
		for i := fullZeroBytes + 1; i < 32; i++ {
			be[i] = 0xff
		}
	}
	ratchetLE := reverseBytes32(be)
	if compareUint256LE(ratchetLE, baseTarget) < 0 {
		return ratchetLE
	}
	return baseTarget
}

// computeGenesisBodyHash computes BLAKE3("Lotus/header/body" || 0x00 || chainID || header[50:134]).
func computeGenesisBodyHash(chainID [32]byte, header []byte) ([32]byte, error) {
	if len(header) != genesisHeaderLen {
		return [32]byte{}, fmt.Errorf("header must be %d bytes, got %d", genesisHeaderLen, len(header))
	}
	h := blake3.New()
	_, _ = h.Write([]byte(genesisBodyDomain))
	_, _ = h.Write([]byte{0x00})
	_, _ = h.Write(chainID[:])
	_, _ = h.Write(header[50:genesisHeaderLen])
	var out [32]byte
	h.Sum(out[:0])
	return out, nil
}

// computeGenesisWorkAndID computes the Lotus header work hash and block ID for
// the given 134-byte header, 32-byte body hash, nonce offset (normally 42), and
// uint64 nonce (encoded little-endian).
func computeGenesisWorkAndID(header []byte, bodyHash [32]byte, nonceOffset int, nonce uint64) (workHash [32]byte, blockID [32]byte, err error) {
	if len(header) != genesisHeaderLen {
		return workHash, blockID, fmt.Errorf("header must be %d bytes, got %d", genesisHeaderLen, len(header))
	}
	if nonceOffset < 32 || nonceOffset+8 > 50 {
		return workHash, blockID, fmt.Errorf("nonce offset %d out of work slice [32..50]", nonceOffset)
	}
	var workInput [50]byte
	copy(workInput[0:18], header[32:50])
	binary.LittleEndian.PutUint64(workInput[nonceOffset-32:nonceOffset-32+8], nonce)
	copy(workInput[18:50], bodyHash[:])

	wh := blake3.New()
	_, _ = wh.Write([]byte(genesisWorkDomain))
	_, _ = wh.Write([]byte{0x00})
	_, _ = wh.Write(workInput[:])
	wh.Sum(workHash[:0])

	bh := blake3.New()
	_, _ = bh.Write([]byte(genesisIDDomain))
	_, _ = bh.Write([]byte{0x00})
	_, _ = bh.Write(header[0:32])
	_, _ = bh.Write(workHash[:])
	bh.Sum(blockID[:0])

	return workHash, blockID, nil
}

type genesisWorkVector struct {
	Nonce    uint64
	WorkHash [32]byte
	BlockID  [32]byte
}

type parsedGenesisWork struct {
	HeaderBytes []byte
	BodyHash    [32]byte
	NonceOffset int
	NonceWidth  int
	Vectors     []genesisWorkVector
}

var (
	genesisNonceRangeRe = regexp.MustCompile(`bytes\s+(\d+)\.\.(\d+)`)
	genesisNonceLineRe  = regexp.MustCompile(`^nonce\s+(\d+)\s*$`)
	genesisWorkHashRe   = regexp.MustCompile(`^work\s+hash\s+([0-9a-fA-F]{64})\s*$`)
	genesisBlockIDRe    = regexp.MustCompile(`^block\s+id\s+([0-9a-fA-F]{64})\s*$`)
)

// parseMainnetGenesisWork parses the stdout of `mainnet_genesis_work`.
func parseMainnetGenesisWork(text string) (*parsedGenesisWork, error) {
	lines := strings.Split(text, "\n")
	out := &parsedGenesisWork{
		NonceOffset: genesisDefaultNonceOff,
		NonceWidth:  genesisDefaultNonceLen,
	}

	section := ""
	var currentVec *genesisWorkVector
	hasWorkHash := false
	hasBlockID := false

	flushVector := func() error {
		if currentVec == nil {
			return nil
		}
		if !hasWorkHash || !hasBlockID {
			return fmt.Errorf("incomplete test vector for nonce %d", currentVec.Nonce)
		}
		out.Vectors = append(out.Vectors, *currentVec)
		currentVec = nil
		hasWorkHash = false
		hasBlockID = false
		return nil
	}

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		lower := strings.ToLower(line)
		switch {
		case strings.HasPrefix(lower, "mainnet genesis header"):
			section = "header"
			continue
		case strings.HasPrefix(lower, "body hash"):
			section = "body"
			continue
		case strings.HasPrefix(lower, "test vectors"):
			section = "vectors"
			continue
		case strings.HasPrefix(lower, "the nonce is"):
			if m := genesisNonceRangeRe.FindStringSubmatch(lower); len(m) == 3 {
				start, err1 := strconv.Atoi(m[1])
				end, err2 := strconv.Atoi(m[2])
				if err1 == nil && err2 == nil && end >= start {
					out.NonceOffset = start
					out.NonceWidth = end - start + 1
				}
			}
			continue
		}

		switch section {
		case "header":
			if len(line) == genesisHeaderLen*2 {
				raw, err := hex.DecodeString(line)
				if err == nil {
					out.HeaderBytes = raw
					section = ""
				}
			}
		case "body":
			if len(line) == 64 {
				raw, err := hex.DecodeString(line)
				if err == nil {
					copy(out.BodyHash[:], raw)
					section = ""
				}
			}
		case "vectors":
			if m := genesisNonceLineRe.FindStringSubmatch(line); len(m) == 2 {
				if err := flushVector(); err != nil {
					return nil, err
				}
				n, err := strconv.ParseUint(m[1], 10, 64)
				if err != nil {
					return nil, fmt.Errorf("invalid vector nonce %q: %w", m[1], err)
				}
				currentVec = &genesisWorkVector{Nonce: n}
				continue
			}
			if currentVec != nil {
				if m := genesisWorkHashRe.FindStringSubmatch(line); len(m) == 2 {
					raw, err := hex.DecodeString(m[1])
					if err != nil || len(raw) != 32 {
						return nil, fmt.Errorf("invalid vector work hash %q", m[1])
					}
					copy(currentVec.WorkHash[:], raw)
					hasWorkHash = true
					continue
				}
				if m := genesisBlockIDRe.FindStringSubmatch(line); len(m) == 2 {
					raw, err := hex.DecodeString(m[1])
					if err != nil || len(raw) != 32 {
						return nil, fmt.Errorf("invalid vector block id %q", m[1])
					}
					currentVec.BlockID = reverseBytes32([32]byte(raw))
					hasBlockID = true
					continue
				}
			}
		}
	}
	if err := flushVector(); err != nil {
		return nil, err
	}
	if len(out.HeaderBytes) != genesisHeaderLen {
		return nil, errors.New("mainnet_genesis_work output missing 134-byte header hex")
	}
	var zero32 [32]byte
	if out.BodyHash == zero32 {
		return nil, errors.New("mainnet_genesis_work output missing 32-byte body hash")
	}
	if out.NonceWidth != genesisDefaultNonceLen {
		return nil, fmt.Errorf("unsupported nonce width %d (expected 8)", out.NonceWidth)
	}
	if len(out.Vectors) == 0 {
		return nil, errors.New("mainnet_genesis_work output missing test vectors")
	}
	return out, nil
}

// verifyMainnetGenesisWork checks that our Go BLAKE3 implementation reproduces
// every printed test vector (work hash and block id) for the given header and
// body hash.
func verifyMainnetGenesisWork(work *parsedGenesisWork) error {
	var zero32 [32]byte
	if work.BodyHash == zero32 {
		return errors.New("body hash is required")
	}
	for _, vec := range work.Vectors {
		gotWork, gotID, err := computeGenesisWorkAndID(work.HeaderBytes, work.BodyHash, work.NonceOffset, vec.Nonce)
		if err != nil {
			return err
		}
		if gotWork != vec.WorkHash {
			return fmt.Errorf("nonce %d work hash mismatch: got %x, want %x", vec.Nonce, gotWork, vec.WorkHash)
		}
		if gotID != vec.BlockID {
			return fmt.Errorf("nonce %d block id mismatch: got %x, want %x", vec.Nonce, gotID, vec.BlockID)
		}
	}
	return nil
}

// Domain types for the store and API.

type genesisJob struct {
	ID              int64
	Network         string
	HeaderBytes     []byte
	BodyHash        [32]byte
	NonceOffset     int
	NonceWidth      int
	IDFunction      string
	HeaderDigest    [32]byte
	ShareTarget     [32]byte
	LotusdCommit    string
	LotusdTree      string
	NextNonceCursor *big.Int
	OpenedAt        time.Time
	ClosesAt        time.Time
	Status          string
	ChosenNonce     *uint64
	ChosenID        *[32]byte
	ChosenAccountID *string
	ChosenAt        *time.Time
}

type genesisCreateJobParams struct {
	Network      string
	HeaderBytes  []byte
	BodyHash     [32]byte
	NonceOffset  int
	NonceWidth   int
	IDFunction   string
	ShareTarget  [32]byte
	LotusdCommit string
	LotusdTree   string
	OpenedAt     time.Time
	ClosesAt     time.Time
}

type genesisAssignment struct {
	ID             int64
	JobID          int64
	AccountID      string
	WorkerLabel    string
	NonceStart     uint64
	NonceEnd       uint64
	IssuedAt       time.Time
	LastSeenAt     time.Time
	ExpiresAt      time.Time
	HashesReported int64
	ReissuedAt     *time.Time
}

type verifiedGenesisShare struct {
	Nonce   uint64
	BlockID [32]byte
}

type genesisBestShare struct {
	BlockID     [32]byte
	Nonce       uint64
	AccountID   string
	DisplayName string
	FoundAt     time.Time
}

type genesisAccountStats struct {
	DisplayName    string
	Shares         int64
	HashesReported int64
	BestID         *[32]byte
	BestNonce      *uint64
}

type genesisLeaderboardEntry struct {
	Rank           int     `json:"rank"`
	DisplayName    string  `json:"display_name"`
	Shares         int64   `json:"shares"`
	HashesReported int64   `json:"hashes_reported"`
	BestID         *string `json:"best_id"`
	BestNonce      *string `json:"best_nonce"`
}

type genesisLeaderboardData struct {
	Job              *genesisJob
	TotalShares      int64
	TotalHashes      int64
	ContributorCount int64
	Best             *genesisBestShare
	Entries          []genesisLeaderboardEntry
}

type genesisCloseResult struct {
	Job               *genesisJob
	FinderDisplayName string
	TotalShares       int64
	ContributorCount  int64
}

type genesisCandidatesParams struct {
	Limit  int
	Offset int
	Sort   string // "best", "worst", "recent", "oldest", "finder_asc", or "finder_desc"
	Query  string // lowercased 0..64 hex chars
}

type genesisCandidateEntry struct {
	Rank            int    `json:"rank"`
	Nonce           string `json:"nonce"`
	BlockID         string `json:"block_id"`
	BlockIDDisplay  string `json:"block_id_display"`
	LeadingZeroBits int    `json:"leading_zero_bits"`
	DisplayName     string `json:"display_name"`
	SubmittedAt     string `json:"submitted_at"`
}

type genesisCandidatesData struct {
	Total      int64
	Candidates []genesisCandidateEntry
}

type genesisGrindStore interface {
	GetCurrentJob(ctx context.Context) (*genesisJob, error)
	GetJobByID(ctx context.Context, jobID int64) (*genesisJob, error)
	CreateJob(ctx context.Context, params genesisCreateJobParams) (*genesisJob, error)
	AcquireAssignment(ctx context.Context, jobID int64, accountID, workerLabel string, chunkSize uint64, leaseDuration time.Duration, now time.Time) (*genesisAssignment, error)
	GetAssignment(ctx context.Context, assignmentID int64) (*genesisAssignment, error)
	RecordProgress(ctx context.Context, assignmentID int64, accountID string, hashesReported int64, leaseDuration time.Duration, now time.Time) (*genesisAssignment, *genesisJob, error)
	SubmitShares(ctx context.Context, jobID, assignmentID int64, accountID string, shares []verifiedGenesisShare, hashesReported int64, leaseDuration time.Duration, now time.Time) (int, error)
	SubmitStatelessShares(ctx context.Context, jobID int64, accountID string, shares []verifiedGenesisShare, hashesDelta int64, now time.Time) (int, error)
	GetAccountStats(ctx context.Context, jobID int64, accountID string) (*genesisAccountStats, error)
	GetJobBest(ctx context.Context, jobID int64) (*genesisBestShare, error)
	GetLeaderboard(ctx context.Context, jobID int64, limit int) (*genesisLeaderboardData, error)
	ListCandidates(ctx context.Context, jobID int64, params genesisCandidatesParams) (*genesisCandidatesData, error)
	CloseJob(ctx context.Context, jobID int64, now time.Time) (*genesisCloseResult, error)
}

func fallbackCitizenDisplayName(accountID string) string {
	clean := strings.ReplaceAll(strings.TrimSpace(accountID), "-", "")
	if len(clean) > 8 {
		clean = clean[:8]
	}
	if clean == "" {
		clean = "unknown"
	}
	return "Citizen #" + clean
}

func numericToUint64(raw string) (uint64, error) {
	return strconv.ParseUint(strings.TrimSpace(raw), 10, 64)
}

func numericToBigInt(raw string) (*big.Int, error) {
	v, ok := new(big.Int).SetString(strings.TrimSpace(raw), 10)
	if !ok {
		return nil, fmt.Errorf("invalid numeric value %q", raw)
	}
	return v, nil
}

// =============================================================================
// PostgreSQL Store
// =============================================================================

type pgGenesisGrindStore struct {
	pool *pgxpool.Pool
}

func newPGGenesisGrindStore(pool *pgxpool.Pool) *pgGenesisGrindStore {
	return &pgGenesisGrindStore{pool: pool}
}

func scanGenesisJob(row pgx.Row) (*genesisJob, error) {
	var j genesisJob
	var bodyHash, headerDigest, shareTarget []byte
	var nextCursorStr string
	var chosenNonceStr pgtype.Text
	var chosenID []byte
	var chosenAccountID pgtype.Text
	var chosenAt pgtype.Timestamptz

	err := row.Scan(
		&j.ID,
		&j.Network,
		&j.HeaderBytes,
		&bodyHash,
		&j.NonceOffset,
		&j.NonceWidth,
		&j.IDFunction,
		&headerDigest,
		&shareTarget,
		&j.LotusdCommit,
		&j.LotusdTree,
		&nextCursorStr,
		&j.OpenedAt,
		&j.ClosesAt,
		&j.Status,
		&chosenNonceStr,
		&chosenID,
		&chosenAccountID,
		&chosenAt,
	)
	if err != nil {
		return nil, err
	}
	if len(bodyHash) != 32 || len(headerDigest) != 32 || len(shareTarget) != 32 {
		return nil, errors.New("corrupt genesis job byte lengths")
	}
	copy(j.BodyHash[:], bodyHash)
	copy(j.HeaderDigest[:], headerDigest)
	copy(j.ShareTarget[:], shareTarget)
	cursor, err := numericToBigInt(nextCursorStr)
	if err != nil {
		return nil, err
	}
	j.NextNonceCursor = cursor
	if chosenNonceStr.Valid {
		n, err := numericToUint64(chosenNonceStr.String)
		if err != nil {
			return nil, err
		}
		j.ChosenNonce = &n
	}
	if len(chosenID) == 32 {
		var id32 [32]byte
		copy(id32[:], chosenID)
		j.ChosenID = &id32
	}
	if chosenAccountID.Valid {
		s := chosenAccountID.String
		j.ChosenAccountID = &s
	}
	if chosenAt.Valid {
		t := chosenAt.Time.UTC()
		j.ChosenAt = &t
	}
	j.OpenedAt = j.OpenedAt.UTC()
	j.ClosesAt = j.ClosesAt.UTC()
	return &j, nil
}

const genesisJobColumns = `
	id, network, header_bytes, body_hash, nonce_offset, nonce_width, id_function,
	header_digest, share_target, lotusd_commit, lotusd_tree,
	next_nonce_cursor::text, opened_at, closes_at, status,
	chosen_nonce::text, chosen_id, chosen_account_id::text, chosen_at
`

func (s *pgGenesisGrindStore) GetCurrentJob(ctx context.Context) (*genesisJob, error) {
	j, err := scanGenesisJob(s.pool.QueryRow(ctx, `
		SELECT `+genesisJobColumns+`
		FROM citizens.genesis_jobs
		ORDER BY (status = 'open') DESC, opened_at DESC, id DESC
		LIMIT 1
	`))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return j, err
}

func (s *pgGenesisGrindStore) GetJobByID(ctx context.Context, jobID int64) (*genesisJob, error) {
	j, err := scanGenesisJob(s.pool.QueryRow(ctx, `
		SELECT `+genesisJobColumns+`
		FROM citizens.genesis_jobs
		WHERE id = $1
	`, jobID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errGenesisNoJob
	}
	return j, err
}

func (s *pgGenesisGrindStore) CreateJob(ctx context.Context, params genesisCreateJobParams) (*genesisJob, error) {
	if len(params.HeaderBytes) != genesisHeaderLen {
		return nil, fmt.Errorf("header must be %d bytes", genesisHeaderLen)
	}
	digest := sha256.Sum256(params.HeaderBytes)
	openedAt := params.OpenedAt.UTC()
	if openedAt.IsZero() {
		openedAt = time.Now().UTC()
	}
	var created *genesisJob
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Close any previously open jobs for the same network so old headers
		// can never receive new assignments or shares once replaced.
		if _, err := tx.Exec(ctx, `
			UPDATE citizens.genesis_jobs
			SET status = 'closed'
			WHERE network = $1 AND status = 'open'
		`, params.Network); err != nil {
			return err
		}
		j, err := scanGenesisJob(tx.QueryRow(ctx, `
			INSERT INTO citizens.genesis_jobs (
				network, header_bytes, body_hash, nonce_offset, nonce_width, id_function,
				header_digest, share_target, lotusd_commit, lotusd_tree,
				next_nonce_cursor, opened_at, closes_at, status
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11, $12, 'open')
			RETURNING `+genesisJobColumns,
			params.Network,
			params.HeaderBytes,
			params.BodyHash[:],
			params.NonceOffset,
			params.NonceWidth,
			params.IDFunction,
			digest[:],
			params.ShareTarget[:],
			params.LotusdCommit,
			params.LotusdTree,
			openedAt,
			params.ClosesAt.UTC(),
		))
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" {
				return errGenesisJobExists
			}
			return err
		}
		created = j
		return nil
	})
	return created, err
}

func (s *pgGenesisGrindStore) AcquireAssignment(ctx context.Context, jobID int64, accountID, workerLabel string, chunkSize uint64, leaseDuration time.Duration, now time.Time) (*genesisAssignment, error) {
	now = now.UTC()
	expiresAt := now.Add(leaseDuration)
	var out *genesisAssignment

	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var status string
		var closesAt time.Time
		var cursorStr string
		err := tx.QueryRow(ctx, `
			SELECT status, closes_at, next_nonce_cursor::text
			FROM citizens.genesis_jobs
			WHERE id = $1
			FOR UPDATE
		`, jobID).Scan(&status, &closesAt, &cursorStr)
		if errors.Is(err, pgx.ErrNoRows) {
			return errGenesisNoJob
		}
		if err != nil {
			return err
		}
		if status != "open" || !now.Before(closesAt) {
			return errGenesisJobClosed
		}

		// Always advance next_nonce_cursor monotonically into fresh disjoint
		// nonces. With 2^64 nonces (~268M 2^36 chunks), reissuing expired
		// leases is unnecessary and caused already-exhausted ranges to be
		// re-mined in a loop after their 10-minute lease elapsed.
		cursor, err := numericToBigInt(cursorStr)
		if err != nil {
			return err
		}
		maxU64 := new(big.Int).SetUint64(math.MaxUint64)
		if cursor.Cmp(maxU64) > 0 {
			return errGenesisRangeExhausted
		}
		nonceStart := cursor.Uint64()
		if chunkSize == 0 {
			chunkSize = genesisDefaultChunkSize
		}
		var nonceEnd uint64
		if math.MaxUint64-nonceStart < chunkSize-1 {
			nonceEnd = math.MaxUint64
		} else {
			nonceEnd = nonceStart + chunkSize - 1
		}
		nextCursor := new(big.Int).Add(new(big.Int).SetUint64(nonceEnd), big.NewInt(1))
		if _, err := tx.Exec(ctx, `
			UPDATE citizens.genesis_jobs
			SET next_nonce_cursor = $1::numeric(20, 0)
			WHERE id = $2
		`, nextCursor.String(), jobID); err != nil {
			return err
		}

		var a genesisAssignment
		err = tx.QueryRow(ctx, `
			INSERT INTO citizens.genesis_assignments (
				job_id, account_id, worker_label, nonce_start, nonce_end,
				issued_at, last_seen_at, expires_at, hashes_reported
			)
			VALUES ($1, $2::uuid, $3, $4::numeric(20, 0), $5::numeric(20, 0), $6, $6, $7, 0)
			RETURNING id, job_id, account_id::text, worker_label, issued_at, last_seen_at, expires_at, hashes_reported
		`, jobID, accountID, workerLabel, strconv.FormatUint(nonceStart, 10), strconv.FormatUint(nonceEnd, 10), now, expiresAt).Scan(
			&a.ID, &a.JobID, &a.AccountID, &a.WorkerLabel, &a.IssuedAt, &a.LastSeenAt, &a.ExpiresAt, &a.HashesReported,
		)
		if err != nil {
			return err
		}
		a.NonceStart = nonceStart
		a.NonceEnd = nonceEnd
		a.IssuedAt = a.IssuedAt.UTC()
		a.LastSeenAt = a.LastSeenAt.UTC()
		a.ExpiresAt = a.ExpiresAt.UTC()
		out = &a
		return nil
	})
	return out, err
}

func (s *pgGenesisGrindStore) GetAssignment(ctx context.Context, assignmentID int64) (*genesisAssignment, error) {
	var a genesisAssignment
	var startStr, endStr string
	var reissuedAt pgtype.Timestamptz
	err := s.pool.QueryRow(ctx, `
		SELECT id, job_id, account_id::text, worker_label, nonce_start::text, nonce_end::text,
		       issued_at, last_seen_at, expires_at, hashes_reported, reissued_at
		FROM citizens.genesis_assignments
		WHERE id = $1
	`, assignmentID).Scan(
		&a.ID, &a.JobID, &a.AccountID, &a.WorkerLabel, &startStr, &endStr,
		&a.IssuedAt, &a.LastSeenAt, &a.ExpiresAt, &a.HashesReported, &reissuedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errGenesisAssignmentNotFound
	}
	if err != nil {
		return nil, err
	}
	var parseErr error
	if a.NonceStart, parseErr = numericToUint64(startStr); parseErr != nil {
		return nil, parseErr
	}
	if a.NonceEnd, parseErr = numericToUint64(endStr); parseErr != nil {
		return nil, parseErr
	}
	a.IssuedAt = a.IssuedAt.UTC()
	a.LastSeenAt = a.LastSeenAt.UTC()
	a.ExpiresAt = a.ExpiresAt.UTC()
	if reissuedAt.Valid {
		t := reissuedAt.Time.UTC()
		a.ReissuedAt = &t
	}
	return &a, nil
}

func (s *pgGenesisGrindStore) RecordProgress(ctx context.Context, assignmentID int64, accountID string, hashesReported int64, leaseDuration time.Duration, now time.Time) (*genesisAssignment, *genesisJob, error) {
	now = now.UTC()
	var updated *genesisAssignment
	var job *genesisJob

	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Lock job FOR SHARE before locking assignment FOR UPDATE to maintain
		// a consistent lock order with AcquireAssignment and CloseJob.
		j, err := scanGenesisJob(tx.QueryRow(ctx, `
			SELECT `+genesisJobColumns+`
			FROM citizens.genesis_jobs
			WHERE id = (SELECT job_id FROM citizens.genesis_assignments WHERE id = $1)
			FOR SHARE
		`, assignmentID))
		if errors.Is(err, pgx.ErrNoRows) {
			return errGenesisAssignmentNotFound
		}
		if err != nil {
			return err
		}

		var a genesisAssignment
		var startStr, endStr string
		var reissuedAt pgtype.Timestamptz
		err = tx.QueryRow(ctx, `
			SELECT id, job_id, account_id::text, worker_label, nonce_start::text, nonce_end::text,
			       issued_at, last_seen_at, expires_at, hashes_reported, reissued_at
			FROM citizens.genesis_assignments
			WHERE id = $1
			FOR UPDATE
		`, assignmentID).Scan(
			&a.ID, &a.JobID, &a.AccountID, &a.WorkerLabel, &startStr, &endStr,
			&a.IssuedAt, &a.LastSeenAt, &a.ExpiresAt, &a.HashesReported, &reissuedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return errGenesisAssignmentNotFound
		}
		if err != nil {
			return err
		}
		if a.AccountID != accountID {
			return errGenesisAssignmentForbidden
		}
		if j.Status != "open" || !now.Before(j.ClosesAt) {
			return errGenesisJobClosed
		}
		if reissuedAt.Valid || !now.Before(a.ExpiresAt) {
			return errGenesisAssignmentExpired
		}
		if a.NonceStart, err = numericToUint64(startStr); err != nil {
			return err
		}
		if a.NonceEnd, err = numericToUint64(endStr); err != nil {
			return err
		}
		job = j

		if hashesReported > a.HashesReported {
			a.HashesReported = hashesReported
		}
		a.LastSeenAt = now
		a.ExpiresAt = now.Add(leaseDuration)
		if _, err := tx.Exec(ctx, `
			UPDATE citizens.genesis_assignments
			SET last_seen_at = $1, expires_at = $2, hashes_reported = $3
			WHERE id = $4
		`, a.LastSeenAt, a.ExpiresAt, a.HashesReported, a.ID); err != nil {
			return err
		}
		a.IssuedAt = a.IssuedAt.UTC()
		updated = &a
		return nil
	})
	return updated, job, err
}

func (s *pgGenesisGrindStore) SubmitShares(ctx context.Context, jobID, assignmentID int64, accountID string, shares []verifiedGenesisShare, hashesReported int64, leaseDuration time.Duration, now time.Time) (int, error) {
	now = now.UTC()
	accepted := 0
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var status string
		var closesAt time.Time
		err := tx.QueryRow(ctx, `
			SELECT status, closes_at
			FROM citizens.genesis_jobs
			WHERE id = $1
			FOR SHARE
		`, jobID).Scan(&status, &closesAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return errGenesisNoJob
		}
		if err != nil {
			return err
		}
		if status != "open" || !now.Before(closesAt) {
			return errGenesisJobClosed
		}

		var aJobID int64
		var aAccountID string
		var expiresAt time.Time
		var reissuedAt pgtype.Timestamptz
		err = tx.QueryRow(ctx, `
			SELECT job_id, account_id::text, expires_at, reissued_at
			FROM citizens.genesis_assignments
			WHERE id = $1
			FOR UPDATE
		`, assignmentID).Scan(&aJobID, &aAccountID, &expiresAt, &reissuedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return errGenesisAssignmentNotFound
		}
		if err != nil {
			return err
		}
		if aJobID != jobID || aAccountID != accountID {
			return errGenesisAssignmentForbidden
		}
		if reissuedAt.Valid || !now.Before(expiresAt) {
			return errGenesisAssignmentExpired
		}

		for _, sh := range shares {
			be := reverseBytes32(sh.BlockID)
			tag, err := tx.Exec(ctx, `
				INSERT INTO citizens.genesis_shares (
					job_id, assignment_id, account_id, nonce, block_id, block_id_be, submitted_at, verified
				)
				VALUES ($1, $2, $3::uuid, $4::numeric(20, 0), $5, $6, $7, true)
				ON CONFLICT (job_id, nonce) DO NOTHING
			`, jobID, assignmentID, accountID, strconv.FormatUint(sh.Nonce, 10), sh.BlockID[:], be[:], now)
			if err != nil {
				return err
			}
			accepted += int(tag.RowsAffected())
		}
		_, err = tx.Exec(ctx, `
			UPDATE citizens.genesis_assignments
			SET last_seen_at = $1,
			    expires_at = GREATEST(expires_at, $2),
			    hashes_reported = GREATEST(hashes_reported, $3)
			WHERE id = $4 AND account_id = $5::uuid
		`, now, now.Add(leaseDuration), hashesReported, assignmentID, accountID)
		return err
	})
	return accepted, err
}

func (s *pgGenesisGrindStore) SubmitStatelessShares(ctx context.Context, jobID int64, accountID string, shares []verifiedGenesisShare, hashesDelta int64, now time.Time) (int, error) {
	now = now.UTC()
	accepted := 0
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var status string
		var closesAt time.Time
		err := tx.QueryRow(ctx, `
			SELECT status, closes_at
			FROM citizens.genesis_jobs
			WHERE id = $1
			FOR SHARE
		`, jobID).Scan(&status, &closesAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return errGenesisNoJob
		}
		if err != nil {
			return err
		}
		if status != "open" || !now.Before(closesAt) {
			return errGenesisJobClosed
		}

		for _, sh := range shares {
			be := reverseBytes32(sh.BlockID)
			tag, err := tx.Exec(ctx, `
				INSERT INTO citizens.genesis_shares (
					job_id, assignment_id, account_id, nonce, block_id, block_id_be, submitted_at, verified
				)
				VALUES ($1, NULL, $2::uuid, $3::numeric(20, 0), $4, $5, $6, true)
				ON CONFLICT (job_id, nonce) DO NOTHING
			`, jobID, accountID, strconv.FormatUint(sh.Nonce, 10), sh.BlockID[:], be[:], now)
			if err != nil {
				return err
			}
			accepted += int(tag.RowsAffected())
		}

		if hashesDelta > 0 {
			if _, err := tx.Exec(ctx, `
				INSERT INTO citizens.genesis_account_hashes (job_id, account_id, hashes_reported, updated_at)
				VALUES ($1, $2::uuid, $3, $4)
				ON CONFLICT (job_id, account_id) DO UPDATE
				SET hashes_reported = citizens.genesis_account_hashes.hashes_reported + EXCLUDED.hashes_reported,
				    updated_at = EXCLUDED.updated_at
			`, jobID, accountID, hashesDelta, now); err != nil {
				return err
			}
		}
		return nil
	})
	return accepted, err
}

func (s *pgGenesisGrindStore) lookupDisplayName(ctx context.Context, accountID string) string {
	var name string
	err := s.pool.QueryRow(ctx, `
		SELECT COALESCE(
			NULLIF(btrim(p.display_name), ''),
			NULLIF(btrim(p.handle), ''),
			'Citizen #' || left(replace($1::text, '-', ''), 8)
		)
		FROM (SELECT $1::uuid AS id) u
		LEFT JOIN citizens.profiles p ON p.account_id = u.id
	`, accountID).Scan(&name)
	if err != nil || strings.TrimSpace(name) == "" {
		return fallbackCitizenDisplayName(accountID)
	}
	return name
}

func (s *pgGenesisGrindStore) GetAccountStats(ctx context.Context, jobID int64, accountID string) (*genesisAccountStats, error) {
	stats := &genesisAccountStats{
		DisplayName: s.lookupDisplayName(ctx, accountID),
	}
	if jobID == 0 {
		return stats, nil
	}
	if err := s.pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM citizens.genesis_shares
		WHERE job_id = $1 AND account_id = $2::uuid AND verified = true
	`, jobID, accountID).Scan(&stats.Shares); err != nil {
		return nil, err
	}
	if err := s.pool.QueryRow(ctx, `
		SELECT (
			COALESCE((SELECT SUM(hashes_reported) FROM citizens.genesis_assignments WHERE job_id = $1 AND account_id = $2::uuid), 0)
			+ COALESCE((SELECT hashes_reported FROM citizens.genesis_account_hashes WHERE job_id = $1 AND account_id = $2::uuid), 0)
		)::bigint
	`, jobID, accountID).Scan(&stats.HashesReported); err != nil {
		return nil, err
	}
	var nonceStr string
	var blockID []byte
	err := s.pool.QueryRow(ctx, `
		SELECT nonce::text, block_id
		FROM citizens.genesis_best
		WHERE job_id = $1 AND account_id = $2::uuid
		LIMIT 1
	`, jobID, accountID).Scan(&nonceStr, &blockID)
	if err == nil && len(blockID) == 32 {
		if n, parseErr := numericToUint64(nonceStr); parseErr == nil {
			var id32 [32]byte
			copy(id32[:], blockID)
			stats.BestID = &id32
			stats.BestNonce = &n
		}
	} else if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	return stats, nil
}

func (s *pgGenesisGrindStore) GetJobBest(ctx context.Context, jobID int64) (*genesisBestShare, error) {
	var nonceStr, accountID, displayName string
	var blockID []byte
	var submittedAt time.Time
	err := s.pool.QueryRow(ctx, `
		SELECT nonce::text, block_id, account_id::text, display_name, submitted_at
		FROM citizens.genesis_best
		WHERE job_id = $1 AND is_job_best = true
		LIMIT 1
	`, jobID).Scan(&nonceStr, &blockID, &accountID, &displayName, &submittedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if len(blockID) != 32 {
		return nil, errors.New("corrupt best block id")
	}
	n, err := numericToUint64(nonceStr)
	if err != nil {
		return nil, err
	}
	var id32 [32]byte
	copy(id32[:], blockID)
	return &genesisBestShare{
		BlockID:     id32,
		Nonce:       n,
		AccountID:   accountID,
		DisplayName: displayName,
		FoundAt:     submittedAt.UTC(),
	}, nil
}

func (s *pgGenesisGrindStore) GetLeaderboard(ctx context.Context, jobID int64, limit int) (*genesisLeaderboardData, error) {
	if limit <= 0 || limit > genesisMaxLeaderboard {
		limit = genesisMaxLeaderboard
	}
	job, err := s.GetJobByID(ctx, jobID)
	if err != nil {
		return nil, err
	}
	data := &genesisLeaderboardData{
		Job:     job,
		Entries: []genesisLeaderboardEntry{},
	}
	if err := s.pool.QueryRow(ctx, `
		SELECT COUNT(*), COUNT(DISTINCT account_id)
		FROM citizens.genesis_shares
		WHERE job_id = $1 AND verified = true
	`, jobID).Scan(&data.TotalShares, &data.ContributorCount); err != nil {
		return nil, err
	}
	if err := s.pool.QueryRow(ctx, `
		SELECT (
			COALESCE((SELECT SUM(hashes_reported) FROM citizens.genesis_assignments WHERE job_id = $1), 0)
			+ COALESCE((SELECT SUM(hashes_reported) FROM citizens.genesis_account_hashes WHERE job_id = $1), 0)
		)::bigint
	`, jobID).Scan(&data.TotalHashes); err != nil {
		return nil, err
	}
	best, err := s.GetJobBest(ctx, jobID)
	if err != nil {
		return nil, err
	}
	data.Best = best

	rows, err := s.pool.Query(ctx, `
		WITH share_counts AS (
			SELECT account_id, COUNT(*) AS shares
			FROM citizens.genesis_shares
			WHERE job_id = $1 AND verified = true
			GROUP BY account_id
		),
		hash_totals AS (
			SELECT account_id, SUM(hashes_reported)::bigint AS hashes_reported
			FROM (
				SELECT account_id, hashes_reported
				FROM citizens.genesis_assignments
				WHERE job_id = $1
				UNION ALL
				SELECT account_id, hashes_reported
				FROM citizens.genesis_account_hashes
				WHERE job_id = $1
			) combined_hashes
			GROUP BY account_id
		)
		SELECT
			COALESCE(
				NULLIF(btrim(gb.display_name), ''),
				'Citizen #' || left(replace(sc.account_id::text, '-', ''), 8)
			) AS display_name,
			sc.shares,
			COALESCE(ht.hashes_reported, 0)::bigint AS hashes_reported,
			gb.block_id,
			gb.nonce::text
		FROM share_counts sc
		LEFT JOIN hash_totals ht ON ht.account_id = sc.account_id
		LEFT JOIN citizens.genesis_best gb ON gb.job_id = $1 AND gb.account_id = sc.account_id
		ORDER BY sc.shares DESC, gb.block_id_be ASC NULLS LAST, sc.account_id ASC
		LIMIT $2
	`, jobID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	rank := 1
	for rows.Next() {
		var displayName string
		var shares, hashes int64
		var blockID []byte
		var nonceStr pgtype.Text
		if err := rows.Scan(&displayName, &shares, &hashes, &blockID, &nonceStr); err != nil {
			return nil, err
		}
		entry := genesisLeaderboardEntry{
			Rank:           rank,
			DisplayName:    displayName,
			Shares:         shares,
			HashesReported: hashes,
		}
		if len(blockID) == 32 {
			h := hex.EncodeToString(blockID)
			entry.BestID = &h
		}
		if nonceStr.Valid {
			ns := nonceStr.String
			entry.BestNonce = &ns
		}
		data.Entries = append(data.Entries, entry)
		rank++
	}
	return data, rows.Err()
}

func (s *pgGenesisGrindStore) ListCandidates(ctx context.Context, jobID int64, params genesisCandidatesParams) (*genesisCandidatesData, error) {
	if params.Limit <= 0 || params.Limit > genesisCandidatesMaxLimit {
		params.Limit = genesisCandidatesDefaultLimit
	}
	if params.Offset < 0 {
		params.Offset = 0
	}
	var orderBy string
	switch params.Sort {
	case "worst":
		orderBy = "block_id_be DESC, submitted_at DESC, id DESC"
	case "recent":
		orderBy = "submitted_at DESC, id DESC"
	case "oldest":
		orderBy = "submitted_at ASC, id ASC"
	case "finder_asc":
		orderBy = "LOWER(display_name) ASC, block_id_be ASC, submitted_at ASC, id ASC"
	case "finder_desc":
		orderBy = "LOWER(display_name) DESC, block_id_be ASC, submitted_at ASC, id ASC"
	default:
		orderBy = "block_id_be ASC, submitted_at ASC, id ASC"
	}

	out := &genesisCandidatesData{
		Candidates: []genesisCandidateEntry{},
	}

	var rows pgx.Rows
	var err error
	if params.Query != "" {
		if err := s.pool.QueryRow(ctx, `
			SELECT COUNT(*)
			FROM citizens.genesis_shares s
			WHERE s.job_id = $1 AND s.verified = true
			  AND strpos(encode(s.block_id_be, 'hex'), $2) > 0
		`, jobID, params.Query).Scan(&out.Total); err != nil {
			return nil, err
		}
		rows, err = s.pool.Query(ctx, `
			WITH candidates AS (
				SELECT
					s.id,
					s.nonce::text AS nonce,
					s.block_id,
					s.block_id_be,
					COALESCE(
						NULLIF(btrim(p.display_name), ''),
						NULLIF(btrim(p.handle), ''),
						'Citizen #' || left(replace(s.account_id::text, '-', ''), 8)
					) AS display_name,
					s.submitted_at
				FROM citizens.genesis_shares s
				LEFT JOIN citizens.profiles p ON p.account_id = s.account_id
				WHERE s.job_id = $1 AND s.verified = true
				  AND strpos(encode(s.block_id_be, 'hex'), $2) > 0
			)
			SELECT nonce, block_id, block_id_be, display_name, submitted_at
			FROM candidates
			ORDER BY `+orderBy+`
			LIMIT $3 OFFSET $4
		`, jobID, params.Query, params.Limit, params.Offset)
	} else {
		if err := s.pool.QueryRow(ctx, `
			SELECT COUNT(*)
			FROM citizens.genesis_shares s
			WHERE s.job_id = $1 AND s.verified = true
		`, jobID).Scan(&out.Total); err != nil {
			return nil, err
		}
		rows, err = s.pool.Query(ctx, `
			WITH candidates AS (
				SELECT
					s.id,
					s.nonce::text AS nonce,
					s.block_id,
					s.block_id_be,
					COALESCE(
						NULLIF(btrim(p.display_name), ''),
						NULLIF(btrim(p.handle), ''),
						'Citizen #' || left(replace(s.account_id::text, '-', ''), 8)
					) AS display_name,
					s.submitted_at
				FROM citizens.genesis_shares s
				LEFT JOIN citizens.profiles p ON p.account_id = s.account_id
				WHERE s.job_id = $1 AND s.verified = true
			)
			SELECT nonce, block_id, block_id_be, display_name, submitted_at
			FROM candidates
			ORDER BY `+orderBy+`
			LIMIT $2 OFFSET $3
		`, jobID, params.Limit, params.Offset)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	rank := params.Offset + 1
	for rows.Next() {
		var nonceStr, displayName string
		var blockID, blockIDBE []byte
		var submittedAt time.Time
		if err := rows.Scan(&nonceStr, &blockID, &blockIDBE, &displayName, &submittedAt); err != nil {
			return nil, err
		}
		if len(blockID) != 32 || len(blockIDBE) != 32 {
			return nil, errors.New("corrupt candidate block id length")
		}
		var be32 [32]byte
		copy(be32[:], blockIDBE)
		out.Candidates = append(out.Candidates, genesisCandidateEntry{
			Rank:            rank,
			Nonce:           nonceStr,
			BlockID:         hex.EncodeToString(blockID),
			BlockIDDisplay:  hex.EncodeToString(be32[:]),
			LeadingZeroBits: countLeadingZeroBitsBE(be32),
			DisplayName:     displayName,
			SubmittedAt:     submittedAt.UTC().Format(time.RFC3339),
		})
		rank++
	}
	return out, rows.Err()
}

func (s *pgGenesisGrindStore) CloseJob(ctx context.Context, jobID int64, now time.Time) (*genesisCloseResult, error) {
	now = now.UTC()
	var result *genesisCloseResult
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var j *genesisJob
		var err error
		if jobID == 0 {
			j, err = scanGenesisJob(tx.QueryRow(ctx, `
				SELECT `+genesisJobColumns+`
				FROM citizens.genesis_jobs
				ORDER BY (status = 'open') DESC, opened_at DESC, id DESC
				LIMIT 1
				FOR UPDATE
			`))
		} else {
			j, err = scanGenesisJob(tx.QueryRow(ctx, `
				SELECT `+genesisJobColumns+`
				FROM citizens.genesis_jobs
				WHERE id = $1
				FOR UPDATE
			`, jobID))
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return errGenesisNoJob
		}
		if err != nil {
			return err
		}

		var totalShares, contributors int64
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*), COUNT(DISTINCT account_id)
			FROM citizens.genesis_shares
			WHERE job_id = $1 AND verified = true
		`, j.ID).Scan(&totalShares, &contributors); err != nil {
			return err
		}

		var nonceStr, accountID, displayName string
		var blockID []byte
		err = tx.QueryRow(ctx, `
			SELECT nonce::text, block_id, account_id::text, display_name
			FROM citizens.genesis_best
			WHERE job_id = $1 AND is_job_best = true
			LIMIT 1
		`, j.ID).Scan(&nonceStr, &blockID, &accountID, &displayName)
		if err == nil && len(blockID) == 32 {
			j, err = scanGenesisJob(tx.QueryRow(ctx, `
				UPDATE citizens.genesis_jobs
				SET status = 'chosen',
				    chosen_nonce = $2::numeric(20, 0),
				    chosen_id = $3,
				    chosen_account_id = $4::uuid,
				    chosen_at = COALESCE(chosen_at, $5)
				WHERE id = $1
				RETURNING `+genesisJobColumns,
				j.ID, nonceStr, blockID, accountID, now,
			))
			if err != nil {
				return err
			}
		} else if errors.Is(err, pgx.ErrNoRows) {
			j, err = scanGenesisJob(tx.QueryRow(ctx, `
				UPDATE citizens.genesis_jobs
				SET status = 'closed',
				    chosen_at = COALESCE(chosen_at, $2)
				WHERE id = $1
				RETURNING `+genesisJobColumns,
				j.ID, now,
			))
			if err != nil {
				return err
			}
			displayName = ""
		} else if err != nil {
			return err
		}

		result = &genesisCloseResult{
			Job:               j,
			FinderDisplayName: displayName,
			TotalShares:       totalShares,
			ContributorCount:  contributors,
		}
		return nil
	})
	return result, err
}

// =============================================================================
// In-Memory Store (for fast deterministic unit tests)
// =============================================================================

type memGenesisShare struct {
	ID           int64
	JobID        int64
	AssignmentID int64
	AccountID    string
	Nonce        uint64
	BlockID      [32]byte
	SubmittedAt  time.Time
}

type memGenesisGrindStore struct {
	mu           sync.Mutex
	nextJobID    int64
	nextAssignID int64
	nextShareID  int64
	jobs         map[int64]*genesisJob
	jobByDigest  map[[32]byte]int64
	assignments   map[int64]*genesisAssignment
	accountHashes map[string]int64
	shares        []memGenesisShare
	shareSeen     map[string]struct{}
	displayNames  map[string]string
}

func newMemGenesisGrindStore() *memGenesisGrindStore {
	return &memGenesisGrindStore{
		nextJobID:     1,
		nextAssignID:  1,
		nextShareID:   1,
		jobs:          make(map[int64]*genesisJob),
		jobByDigest:   make(map[[32]byte]int64),
		assignments:   make(map[int64]*genesisAssignment),
		accountHashes: make(map[string]int64),
		shareSeen:     make(map[string]struct{}),
		displayNames:  make(map[string]string),
	}
}

func (m *memGenesisGrindStore) SetDisplayName(accountID, displayName string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.displayNames[accountID] = strings.TrimSpace(displayName)
}

func (m *memGenesisGrindStore) displayNameLocked(accountID string) string {
	if name := strings.TrimSpace(m.displayNames[accountID]); name != "" {
		return name
	}
	return fallbackCitizenDisplayName(accountID)
}

func cloneGenesisJob(j *genesisJob) *genesisJob {
	if j == nil {
		return nil
	}
	cp := *j
	cp.HeaderBytes = append([]byte(nil), j.HeaderBytes...)
	if j.NextNonceCursor != nil {
		cp.NextNonceCursor = new(big.Int).Set(j.NextNonceCursor)
	}
	if j.ChosenNonce != nil {
		v := *j.ChosenNonce
		cp.ChosenNonce = &v
	}
	if j.ChosenID != nil {
		v := *j.ChosenID
		cp.ChosenID = &v
	}
	if j.ChosenAccountID != nil {
		v := *j.ChosenAccountID
		cp.ChosenAccountID = &v
	}
	if j.ChosenAt != nil {
		v := *j.ChosenAt
		cp.ChosenAt = &v
	}
	return &cp
}

func cloneGenesisAssignment(a *genesisAssignment) *genesisAssignment {
	if a == nil {
		return nil
	}
	cp := *a
	if a.ReissuedAt != nil {
		v := *a.ReissuedAt
		cp.ReissuedAt = &v
	}
	return &cp
}

func (m *memGenesisGrindStore) currentJobLocked() *genesisJob {
	var best *genesisJob
	for _, j := range m.jobs {
		if best == nil {
			best = j
			continue
		}
		jOpen := j.Status == "open"
		bOpen := best.Status == "open"
		if jOpen != bOpen {
			if jOpen {
				best = j
			}
			continue
		}
		if j.OpenedAt.After(best.OpenedAt) || (j.OpenedAt.Equal(best.OpenedAt) && j.ID > best.ID) {
			best = j
		}
	}
	return best
}

func (m *memGenesisGrindStore) GetCurrentJob(_ context.Context) (*genesisJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return cloneGenesisJob(m.currentJobLocked()), nil
}

func (m *memGenesisGrindStore) GetJobByID(_ context.Context, jobID int64) (*genesisJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	j, ok := m.jobs[jobID]
	if !ok {
		return nil, errGenesisNoJob
	}
	return cloneGenesisJob(j), nil
}

func (m *memGenesisGrindStore) CreateJob(_ context.Context, params genesisCreateJobParams) (*genesisJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(params.HeaderBytes) != genesisHeaderLen {
		return nil, fmt.Errorf("header must be %d bytes", genesisHeaderLen)
	}
	digest := sha256.Sum256(params.HeaderBytes)
	if _, exists := m.jobByDigest[digest]; exists {
		return nil, errGenesisJobExists
	}
	for _, existing := range m.jobs {
		if existing.Network == params.Network && existing.Status == "open" {
			existing.Status = "closed"
		}
	}
	openedAt := params.OpenedAt.UTC()
	if openedAt.IsZero() {
		openedAt = time.Now().UTC()
	}
	j := &genesisJob{
		ID:              m.nextJobID,
		Network:         params.Network,
		HeaderBytes:     append([]byte(nil), params.HeaderBytes...),
		BodyHash:        params.BodyHash,
		NonceOffset:     params.NonceOffset,
		NonceWidth:      params.NonceWidth,
		IDFunction:      params.IDFunction,
		HeaderDigest:    digest,
		ShareTarget:     params.ShareTarget,
		LotusdCommit:    params.LotusdCommit,
		LotusdTree:      params.LotusdTree,
		NextNonceCursor: big.NewInt(0),
		OpenedAt:        openedAt,
		ClosesAt:        params.ClosesAt.UTC(),
		Status:          "open",
	}
	m.nextJobID++
	m.jobs[j.ID] = j
	m.jobByDigest[digest] = j.ID
	return cloneGenesisJob(j), nil
}

func (m *memGenesisGrindStore) AcquireAssignment(_ context.Context, jobID int64, accountID, workerLabel string, chunkSize uint64, leaseDuration time.Duration, now time.Time) (*genesisAssignment, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now = now.UTC()
	j, ok := m.jobs[jobID]
	if !ok {
		return nil, errGenesisNoJob
	}
	if j.Status != "open" || !now.Before(j.ClosesAt) {
		return nil, errGenesisJobClosed
	}

	// Always advance NextNonceCursor monotonically into fresh disjoint nonces
	// instead of reissuing expired leases (which caused completed ranges to be
	// re-mined in a loop after their lease elapsed).
	maxU64 := new(big.Int).SetUint64(math.MaxUint64)
	if j.NextNonceCursor.Cmp(maxU64) > 0 {
		return nil, errGenesisRangeExhausted
	}
	nonceStart := j.NextNonceCursor.Uint64()
	if chunkSize == 0 {
		chunkSize = genesisDefaultChunkSize
	}
	var nonceEnd uint64
	if math.MaxUint64-nonceStart < chunkSize-1 {
		nonceEnd = math.MaxUint64
	} else {
		nonceEnd = nonceStart + chunkSize - 1
	}
	j.NextNonceCursor = new(big.Int).Add(new(big.Int).SetUint64(nonceEnd), big.NewInt(1))

	a := &genesisAssignment{
		ID:             m.nextAssignID,
		JobID:          jobID,
		AccountID:      accountID,
		WorkerLabel:    workerLabel,
		NonceStart:     nonceStart,
		NonceEnd:       nonceEnd,
		IssuedAt:       now,
		LastSeenAt:     now,
		ExpiresAt:      now.Add(leaseDuration),
		HashesReported: 0,
	}
	m.nextAssignID++
	m.assignments[a.ID] = a
	return cloneGenesisAssignment(a), nil
}

func (m *memGenesisGrindStore) GetAssignment(_ context.Context, assignmentID int64) (*genesisAssignment, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a, ok := m.assignments[assignmentID]
	if !ok {
		return nil, errGenesisAssignmentNotFound
	}
	return cloneGenesisAssignment(a), nil
}

func (m *memGenesisGrindStore) RecordProgress(_ context.Context, assignmentID int64, accountID string, hashesReported int64, leaseDuration time.Duration, now time.Time) (*genesisAssignment, *genesisJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now = now.UTC()
	a, ok := m.assignments[assignmentID]
	if !ok {
		return nil, nil, errGenesisAssignmentNotFound
	}
	if a.AccountID != accountID {
		return nil, nil, errGenesisAssignmentForbidden
	}
	j, ok := m.jobs[a.JobID]
	if !ok {
		return nil, nil, errGenesisNoJob
	}
	if j.Status != "open" || !now.Before(j.ClosesAt) {
		return nil, nil, errGenesisJobClosed
	}
	if a.ReissuedAt != nil || !now.Before(a.ExpiresAt) {
		return nil, nil, errGenesisAssignmentExpired
	}
	if hashesReported > a.HashesReported {
		a.HashesReported = hashesReported
	}
	a.LastSeenAt = now
	a.ExpiresAt = now.Add(leaseDuration)
	return cloneGenesisAssignment(a), cloneGenesisJob(j), nil
}

func (m *memGenesisGrindStore) SubmitShares(_ context.Context, jobID, assignmentID int64, accountID string, shares []verifiedGenesisShare, hashesReported int64, leaseDuration time.Duration, now time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now = now.UTC()
	j, ok := m.jobs[jobID]
	if !ok {
		return 0, errGenesisNoJob
	}
	if j.Status != "open" || !now.Before(j.ClosesAt) {
		return 0, errGenesisJobClosed
	}
	a, ok := m.assignments[assignmentID]
	if !ok {
		return 0, errGenesisAssignmentNotFound
	}
	if a.JobID != jobID || a.AccountID != accountID {
		return 0, errGenesisAssignmentForbidden
	}
	if a.ReissuedAt != nil || !now.Before(a.ExpiresAt) {
		return 0, errGenesisAssignmentExpired
	}
	accepted := 0
	for _, sh := range shares {
		key := fmt.Sprintf("%d:%d", jobID, sh.Nonce)
		if _, dup := m.shareSeen[key]; dup {
			continue
		}
		m.shareSeen[key] = struct{}{}
		m.shares = append(m.shares, memGenesisShare{
			ID:           m.nextShareID,
			JobID:        jobID,
			AssignmentID: assignmentID,
			AccountID:    accountID,
			Nonce:        sh.Nonce,
			BlockID:      sh.BlockID,
			SubmittedAt:  now,
		})
		m.nextShareID++
		accepted++
	}
	a.LastSeenAt = now
	if exp := now.Add(leaseDuration); exp.After(a.ExpiresAt) {
		a.ExpiresAt = exp
	}
	if hashesReported > a.HashesReported {
		a.HashesReported = hashesReported
	}
	return accepted, nil
}

func (m *memGenesisGrindStore) SubmitStatelessShares(_ context.Context, jobID int64, accountID string, shares []verifiedGenesisShare, hashesDelta int64, now time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now = now.UTC()
	j, ok := m.jobs[jobID]
	if !ok {
		return 0, errGenesisNoJob
	}
	if j.Status != "open" || !now.Before(j.ClosesAt) {
		return 0, errGenesisJobClosed
	}
	accepted := 0
	for _, sh := range shares {
		key := fmt.Sprintf("%d:%d", jobID, sh.Nonce)
		if _, dup := m.shareSeen[key]; dup {
			continue
		}
		m.shareSeen[key] = struct{}{}
		m.shares = append(m.shares, memGenesisShare{
			ID:          m.nextShareID,
			JobID:       jobID,
			AccountID:   accountID,
			Nonce:       sh.Nonce,
			BlockID:     sh.BlockID,
			SubmittedAt: now,
		})
		m.nextShareID++
		accepted++
	}
	if hashesDelta > 0 {
		key := fmt.Sprintf("%d:%s", jobID, accountID)
		m.accountHashes[key] += hashesDelta
	}
	return accepted, nil
}

func (m *memGenesisGrindStore) bestShareLocked(jobID int64, accountID string) *memGenesisShare {
	var best *memGenesisShare
	for i := range m.shares {
		sh := &m.shares[i]
		if sh.JobID != jobID {
			continue
		}
		if accountID != "" && sh.AccountID != accountID {
			continue
		}
		if best == nil {
			best = sh
			continue
		}
		cmp := compareUint256LE(sh.BlockID, best.BlockID)
		if cmp < 0 || (cmp == 0 && (sh.SubmittedAt.Before(best.SubmittedAt) || (sh.SubmittedAt.Equal(best.SubmittedAt) && sh.ID < best.ID))) {
			best = sh
		}
	}
	return best
}

func (m *memGenesisGrindStore) GetAccountStats(_ context.Context, jobID int64, accountID string) (*genesisAccountStats, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	stats := &genesisAccountStats{
		DisplayName: m.displayNameLocked(accountID),
	}
	if jobID == 0 {
		return stats, nil
	}
	for _, sh := range m.shares {
		if sh.JobID == jobID && sh.AccountID == accountID {
			stats.Shares++
		}
	}
	for _, a := range m.assignments {
		if a.JobID == jobID && a.AccountID == accountID {
			stats.HashesReported += a.HashesReported
		}
	}
	stats.HashesReported += m.accountHashes[fmt.Sprintf("%d:%s", jobID, accountID)]
	if best := m.bestShareLocked(jobID, accountID); best != nil {
		id := best.BlockID
		n := best.Nonce
		stats.BestID = &id
		stats.BestNonce = &n
	}
	return stats, nil
}

func (m *memGenesisGrindStore) GetJobBest(_ context.Context, jobID int64) (*genesisBestShare, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	best := m.bestShareLocked(jobID, "")
	if best == nil {
		return nil, nil
	}
	return &genesisBestShare{
		BlockID:     best.BlockID,
		Nonce:       best.Nonce,
		AccountID:   best.AccountID,
		DisplayName: m.displayNameLocked(best.AccountID),
		FoundAt:     best.SubmittedAt,
	}, nil
}

func (m *memGenesisGrindStore) GetLeaderboard(_ context.Context, jobID int64, limit int) (*genesisLeaderboardData, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if limit <= 0 || limit > genesisMaxLeaderboard {
		limit = genesisMaxLeaderboard
	}
	j, ok := m.jobs[jobID]
	if !ok {
		return nil, errGenesisNoJob
	}
	type acctAgg struct {
		accountID string
		shares    int64
		hashes    int64
		best      *memGenesisShare
	}
	byAcct := make(map[string]*acctAgg)
	var totalShares, totalHashes int64
	for i := range m.shares {
		sh := &m.shares[i]
		if sh.JobID != jobID {
			continue
		}
		totalShares++
		agg, ok := byAcct[sh.AccountID]
		if !ok {
			agg = &acctAgg{accountID: sh.AccountID}
			byAcct[sh.AccountID] = agg
		}
		agg.shares++
		if agg.best == nil || compareUint256LE(sh.BlockID, agg.best.BlockID) < 0 {
			agg.best = sh
		}
	}
	for _, a := range m.assignments {
		if a.JobID != jobID {
			continue
		}
		totalHashes += a.HashesReported
		if agg, ok := byAcct[a.AccountID]; ok {
			agg.hashes += a.HashesReported
		}
	}
	prefix := fmt.Sprintf("%d:", jobID)
	for k, h := range m.accountHashes {
		if !strings.HasPrefix(k, prefix) {
			continue
		}
		acctID := strings.TrimPrefix(k, prefix)
		totalHashes += h
		if agg, ok := byAcct[acctID]; ok {
			agg.hashes += h
		}
	}

	list := make([]*acctAgg, 0, len(byAcct))
	for _, agg := range byAcct {
		list = append(list, agg)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].shares != list[j].shares {
			return list[i].shares > list[j].shares
		}
		if list[i].best != nil && list[j].best != nil {
			if cmp := compareUint256LE(list[i].best.BlockID, list[j].best.BlockID); cmp != 0 {
				return cmp < 0
			}
		}
		return list[i].accountID < list[j].accountID
	})
	if len(list) > limit {
		list = list[:limit]
	}

	entries := make([]genesisLeaderboardEntry, 0, len(list))
	for idx, agg := range list {
		entry := genesisLeaderboardEntry{
			Rank:           idx + 1,
			DisplayName:    m.displayNameLocked(agg.accountID),
			Shares:         agg.shares,
			HashesReported: agg.hashes,
		}
		if agg.best != nil {
			idHex := hex.EncodeToString(agg.best.BlockID[:])
			nonceStr := strconv.FormatUint(agg.best.Nonce, 10)
			entry.BestID = &idHex
			entry.BestNonce = &nonceStr
		}
		entries = append(entries, entry)
	}

	var bestOut *genesisBestShare
	if best := m.bestShareLocked(jobID, ""); best != nil {
		bestOut = &genesisBestShare{
			BlockID:     best.BlockID,
			Nonce:       best.Nonce,
			AccountID:   best.AccountID,
			DisplayName: m.displayNameLocked(best.AccountID),
			FoundAt:     best.SubmittedAt,
		}
	}
	return &genesisLeaderboardData{
		Job:              cloneGenesisJob(j),
		TotalShares:      totalShares,
		TotalHashes:      totalHashes,
		ContributorCount: int64(len(byAcct)),
		Best:             bestOut,
		Entries:          entries,
	}, nil
}

func (m *memGenesisGrindStore) ListCandidates(_ context.Context, jobID int64, params genesisCandidatesParams) (*genesisCandidatesData, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if params.Limit <= 0 || params.Limit > genesisCandidatesMaxLimit {
		params.Limit = genesisCandidatesDefaultLimit
	}
	if params.Offset < 0 {
		params.Offset = 0
	}

	type matchedShare struct {
		share            memGenesisShare
		be               [32]byte
		beHex            string
		displayName      string
		displayNameLower string
	}
	matched := make([]matchedShare, 0)
	for _, sh := range m.shares {
		if sh.JobID != jobID {
			continue
		}
		be := reverseBytes32(sh.BlockID)
		beHex := hex.EncodeToString(be[:])
		if params.Query != "" && !strings.Contains(beHex, params.Query) {
			continue
		}
		displayName := m.displayNameLocked(sh.AccountID)
		matched = append(matched, matchedShare{
			share:            sh,
			be:               be,
			beHex:            beHex,
			displayName:      displayName,
			displayNameLower: strings.ToLower(displayName),
		})
	}

	switch params.Sort {
	case "worst":
		sort.Slice(matched, func(i, j int) bool {
			a, b := matched[i].share, matched[j].share
			if cmp := compareUint256LE(a.BlockID, b.BlockID); cmp != 0 {
				return cmp > 0
			}
			if !a.SubmittedAt.Equal(b.SubmittedAt) {
				return a.SubmittedAt.After(b.SubmittedAt)
			}
			return a.ID > b.ID
		})
	case "recent":
		sort.Slice(matched, func(i, j int) bool {
			a, b := matched[i].share, matched[j].share
			if !a.SubmittedAt.Equal(b.SubmittedAt) {
				return a.SubmittedAt.After(b.SubmittedAt)
			}
			return a.ID > b.ID
		})
	case "oldest":
		sort.Slice(matched, func(i, j int) bool {
			a, b := matched[i].share, matched[j].share
			if !a.SubmittedAt.Equal(b.SubmittedAt) {
				return a.SubmittedAt.Before(b.SubmittedAt)
			}
			return a.ID < b.ID
		})
	case "finder_asc":
		sort.Slice(matched, func(i, j int) bool {
			if matched[i].displayNameLower != matched[j].displayNameLower {
				return matched[i].displayNameLower < matched[j].displayNameLower
			}
			a, b := matched[i].share, matched[j].share
			if cmp := compareUint256LE(a.BlockID, b.BlockID); cmp != 0 {
				return cmp < 0
			}
			if !a.SubmittedAt.Equal(b.SubmittedAt) {
				return a.SubmittedAt.Before(b.SubmittedAt)
			}
			return a.ID < b.ID
		})
	case "finder_desc":
		sort.Slice(matched, func(i, j int) bool {
			if matched[i].displayNameLower != matched[j].displayNameLower {
				return matched[i].displayNameLower > matched[j].displayNameLower
			}
			a, b := matched[i].share, matched[j].share
			if cmp := compareUint256LE(a.BlockID, b.BlockID); cmp != 0 {
				return cmp < 0
			}
			if !a.SubmittedAt.Equal(b.SubmittedAt) {
				return a.SubmittedAt.Before(b.SubmittedAt)
			}
			return a.ID < b.ID
		})
	default:
		sort.Slice(matched, func(i, j int) bool {
			a, b := matched[i].share, matched[j].share
			if cmp := compareUint256LE(a.BlockID, b.BlockID); cmp != 0 {
				return cmp < 0
			}
			if !a.SubmittedAt.Equal(b.SubmittedAt) {
				return a.SubmittedAt.Before(b.SubmittedAt)
			}
			return a.ID < b.ID
		})
	}

	total := int64(len(matched))
	entries := []genesisCandidateEntry{}
	if params.Offset < len(matched) {
		end := params.Offset + params.Limit
		if end > len(matched) {
			end = len(matched)
		}
		page := matched[params.Offset:end]
		entries = make([]genesisCandidateEntry, 0, len(page))
		for i, item := range page {
			entries = append(entries, genesisCandidateEntry{
				Rank:            params.Offset + i + 1,
				Nonce:           strconv.FormatUint(item.share.Nonce, 10),
				BlockID:         hex.EncodeToString(item.share.BlockID[:]),
				BlockIDDisplay:  item.beHex,
				LeadingZeroBits: countLeadingZeroBitsBE(item.be),
				DisplayName:     item.displayName,
				SubmittedAt:     item.share.SubmittedAt.UTC().Format(time.RFC3339),
			})
		}
	}

	return &genesisCandidatesData{
		Total:      total,
		Candidates: entries,
	}, nil
}

func (m *memGenesisGrindStore) CloseJob(_ context.Context, jobID int64, now time.Time) (*genesisCloseResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now = now.UTC()
	var j *genesisJob
	if jobID == 0 {
		j = m.currentJobLocked()
	} else {
		j = m.jobs[jobID]
	}
	if j == nil {
		return nil, errGenesisNoJob
	}
	contributors := make(map[string]struct{})
	var totalShares int64
	for _, sh := range m.shares {
		if sh.JobID == j.ID {
			totalShares++
			contributors[sh.AccountID] = struct{}{}
		}
	}
	best := m.bestShareLocked(j.ID, "")
	finderName := ""
	if best != nil {
		j.Status = "chosen"
		n := best.Nonce
		id := best.BlockID
		acct := best.AccountID
		j.ChosenNonce = &n
		j.ChosenID = &id
		j.ChosenAccountID = &acct
		if j.ChosenAt == nil {
			t := now
			j.ChosenAt = &t
		}
		finderName = m.displayNameLocked(best.AccountID)
	} else {
		j.Status = "closed"
		if j.ChosenAt == nil {
			t := now
			j.ChosenAt = &t
		}
	}
	return &genesisCloseResult{
		Job:               cloneGenesisJob(j),
		FinderDisplayName: finderName,
		TotalShares:       totalShares,
		ContributorCount:  int64(len(contributors)),
	}, nil
}

// =============================================================================
// Rate Limiter (per-IP and per-account)
// =============================================================================

type genesisRateBucket struct {
	tokens     float64
	lastRefill time.Time
}

type genesisRateLimiter struct {
	mu          sync.Mutex
	ipPerMin    float64
	ipBurst     float64
	acctPerMin  float64
	acctBurst   float64
	ipBuckets   map[string]*genesisRateBucket
	acctBuckets map[string]*genesisRateBucket
	lastPrune   time.Time
}

func newGenesisRateLimiter(ipPerMin, ipBurst, acctPerMin, acctBurst int) *genesisRateLimiter {
	return &genesisRateLimiter{
		ipPerMin:    float64(ipPerMin),
		ipBurst:     float64(ipBurst),
		acctPerMin:  float64(acctPerMin),
		acctBurst:   float64(acctBurst),
		ipBuckets:   make(map[string]*genesisRateBucket),
		acctBuckets: make(map[string]*genesisRateBucket),
	}
}

func allowTokenBucket(buckets map[string]*genesisRateBucket, key string, perMin, burst float64, now time.Time) bool {
	if perMin <= 0 || burst <= 0 {
		return true
	}
	b, ok := buckets[key]
	if !ok {
		buckets[key] = &genesisRateBucket{tokens: burst - 1, lastRefill: now}
		return true
	}
	elapsed := now.Sub(b.lastRefill).Seconds()
	if elapsed > 0 {
		b.tokens = math.Min(burst, b.tokens+elapsed*(perMin/60.0))
		b.lastRefill = now
	}
	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}

func (l *genesisRateLimiter) allowIP(ip string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.pruneLocked(now)
	return allowTokenBucket(l.ipBuckets, ip, l.ipPerMin, l.ipBurst, now)
}

func (l *genesisRateLimiter) allowAccount(accountID string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.pruneLocked(now)
	return allowTokenBucket(l.acctBuckets, accountID, l.acctPerMin, l.acctBurst, now)
}

func (l *genesisRateLimiter) pruneLocked(now time.Time) {
	if now.Sub(l.lastPrune) < 2*time.Minute {
		return
	}
	l.lastPrune = now
	cutoff := now.Add(-10 * time.Minute)
	for k, b := range l.ipBuckets {
		if b.lastRefill.Before(cutoff) {
			delete(l.ipBuckets, k)
		}
	}
	for k, b := range l.acctBuckets {
		if b.lastRefill.Before(cutoff) {
			delete(l.acctBuckets, k)
		}
	}
}

// =============================================================================
// HTTP Service
// =============================================================================

type genesisGrindConfig struct {
	Store               genesisGrindStore
	AuthAccount         func(r *http.Request) (string, bool, error)
	TrustClientIPHeader bool
	OperatorToken       string
	ChunkSize           uint64
	LeaseTTL            time.Duration
	Now                 func() time.Time
	RateLimiter         *genesisRateLimiter
}

type genesisGrindService struct {
	cfg genesisGrindConfig
}

func newGenesisGrindService(cfg genesisGrindConfig) *genesisGrindService {
	if cfg.ChunkSize == 0 {
		cfg.ChunkSize = genesisDefaultChunkSize
	}
	if cfg.LeaseTTL == 0 {
		cfg.LeaseTTL = genesisDefaultLeaseTTL
	}
	if cfg.Now == nil {
		cfg.Now = func() time.Time { return time.Now().UTC() }
	}
	if cfg.RateLimiter == nil {
		// Generous defaults for fast GPUs and multi-tab/NAT households while
		// still capping abuse.
		cfg.RateLimiter = newGenesisRateLimiter(600, 120, 300, 60)
	}
	return &genesisGrindService{cfg: cfg}
}

func (s *signup) registerGenesisGrind(mux *http.ServeMux) {
	svc := newGenesisGrindService(genesisGrindConfig{
		Store:               newPGGenesisGrindStore(s.pool),
		AuthAccount:         s.verifiedAccountID,
		TrustClientIPHeader: s.edge != nil,
		OperatorToken:       strings.TrimSpace(os.Getenv("LOTUS_CITIZENS_GENESIS_OPERATOR_TOKEN")),
	})
	mux.HandleFunc("GET "+genesisJobPath, s.protect("GET", svc.handleGetJob))
	mux.HandleFunc("POST "+genesisAssignmentsPath, s.protect("POST", svc.handleCreateAssignment))
	mux.HandleFunc("POST "+genesisSharesPath, s.protect("POST", svc.handleSubmitShares))
	mux.HandleFunc("POST "+genesisProgressPath, s.protect("POST", svc.handleProgress))
	mux.HandleFunc("GET "+genesisLeaderboardPath, s.protect("GET", svc.handleLeaderboard))
	mux.HandleFunc("GET "+genesisCandidatesPath, s.protect("GET", svc.handleCandidates))
	mux.HandleFunc("POST "+genesisClosePath, svc.handleOperatorClose)
}

func (g *genesisGrindService) registerRaw(mux *http.ServeMux) {
	mux.HandleFunc("GET "+genesisJobPath, g.handleGetJob)
	mux.HandleFunc("POST "+genesisAssignmentsPath, g.handleCreateAssignment)
	mux.HandleFunc("POST "+genesisSharesPath, g.handleSubmitShares)
	mux.HandleFunc("POST "+genesisProgressPath, g.handleProgress)
	mux.HandleFunc("GET "+genesisLeaderboardPath, g.handleLeaderboard)
	mux.HandleFunc("GET "+genesisCandidatesPath, g.handleCandidates)
	mux.HandleFunc("POST "+genesisClosePath, g.handleOperatorClose)
}

func (g *genesisGrindService) clientIP(r *http.Request) string {
	if g.cfg.TrustClientIPHeader {
		for _, hdr := range []string{hostedVisitorHeader, cloudflareVisitorHeader} {
			if raw := strings.TrimSpace(r.Header.Get(hdr)); raw != "" {
				if addr, err := netip.ParseAddr(raw); err == nil && addr.Zone() == "" {
					return addr.Unmap().String()
				}
			}
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		host = strings.TrimSpace(r.RemoteAddr)
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.Unmap().String()
	}
	if host == "" {
		return "unknown"
	}
	return host
}

func (g *genesisGrindService) checkIPRate(w http.ResponseWriter, r *http.Request) bool {
	if !g.cfg.RateLimiter.allowIP(g.clientIP(r), g.cfg.Now()) {
		w.Header().Set("Retry-After", "5")
		authError(w, http.StatusTooManyRequests, "Too many requests from this address. Try again shortly.")
		return false
	}
	return true
}

func (g *genesisGrindService) checkAccountRate(w http.ResponseWriter, accountID string) bool {
	if !g.cfg.RateLimiter.allowAccount(accountID, g.cfg.Now()) {
		w.Header().Set("Retry-After", "5")
		authError(w, http.StatusTooManyRequests, "Too many requests for this account. Try again shortly.")
		return false
	}
	return true
}

func (g *genesisGrindService) authenticate(w http.ResponseWriter, r *http.Request) (string, bool) {
	if g.cfg.AuthAccount == nil {
		memberUnauthorized(w)
		return "", false
	}
	accountID, ok, err := g.cfg.AuthAccount(r)
	if err != nil {
		sessionUnavailable(w)
		return "", false
	}
	if !ok || accountID == "" {
		memberUnauthorized(w)
		return "", false
	}
	return accountID, true
}

func readGenesisJSON(w http.ResponseWriter, r *http.Request, maxBytes int64, dst any, allowEmpty bool) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	raw, err := io.ReadAll(r.Body)
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		authError(w, http.StatusRequestEntityTooLarge, "The request is too large.")
		return false
	}
	if err != nil || !utf8.Valid(raw) {
		authError(w, http.StatusBadRequest, "Invalid JSON request body.")
		return false
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		if allowEmpty {
			return true
		}
		authError(w, http.StatusBadRequest, "Request body is required.")
		return false
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		authError(w, http.StatusBadRequest, "Invalid JSON request body.")
		return false
	}
	return true
}

// JSON payload types matching the shared API contract.

type genesisJobJSON struct {
	ID             int64   `json:"id"`
	Network        string  `json:"network"`
	HeaderHex      string  `json:"header_hex"`
	BodyHashHex    string  `json:"body_hash_hex"`
	NonceOffset    int     `json:"nonce_offset"`
	NonceWidth     int     `json:"nonce_width"`
	IDFunction     string  `json:"id_function"`
	HeaderDigest   string  `json:"header_digest"`
	ShareTargetHex string  `json:"share_target_hex"`
	LotusdCommit   string  `json:"lotusd_commit"`
	LotusdTree     string  `json:"lotusd_tree"`
	OpenedAt       string  `json:"opened_at"`
	ClosesAt       string  `json:"closes_at"`
	Status         string  `json:"status"`
	ChosenNonce    *string `json:"chosen_nonce"`
	ChosenID       *string `json:"chosen_id"`
}

type genesisAccountJSON struct {
	DisplayName    string  `json:"display_name"`
	Shares         int64   `json:"shares"`
	HashesReported int64   `json:"hashes_reported"`
	BestID         *string `json:"best_id"`
	BestNonce      *string `json:"best_nonce"`
}

type genesisBestJSON struct {
	BlockID     string `json:"block_id"`
	Nonce       string `json:"nonce"`
	DisplayName string `json:"display_name"`
	FoundAt     string `json:"found_at"`
}

func formatGenesisJobJSON(j *genesisJob) *genesisJobJSON {
	if j == nil {
		return nil
	}
	out := &genesisJobJSON{
		ID:             j.ID,
		Network:        j.Network,
		HeaderHex:      hex.EncodeToString(j.HeaderBytes),
		BodyHashHex:    hex.EncodeToString(j.BodyHash[:]),
		NonceOffset:    j.NonceOffset,
		NonceWidth:     j.NonceWidth,
		IDFunction:     j.IDFunction,
		HeaderDigest:   hex.EncodeToString(j.HeaderDigest[:]),
		ShareTargetHex: hex.EncodeToString(j.ShareTarget[:]),
		LotusdCommit:   j.LotusdCommit,
		LotusdTree:     j.LotusdTree,
		OpenedAt:       j.OpenedAt.UTC().Format(time.RFC3339),
		ClosesAt:       j.ClosesAt.UTC().Format(time.RFC3339),
		Status:         j.Status,
	}
	if j.ChosenNonce != nil {
		s := strconv.FormatUint(*j.ChosenNonce, 10)
		out.ChosenNonce = &s
	}
	if j.ChosenID != nil {
		s := hex.EncodeToString(j.ChosenID[:])
		out.ChosenID = &s
	}
	return out
}

func formatGenesisAccountJSON(a *genesisAccountStats) *genesisAccountJSON {
	if a == nil {
		return nil
	}
	out := &genesisAccountJSON{
		DisplayName:    a.DisplayName,
		Shares:         a.Shares,
		HashesReported: a.HashesReported,
	}
	if a.BestID != nil {
		s := hex.EncodeToString(a.BestID[:])
		out.BestID = &s
	}
	if a.BestNonce != nil {
		s := strconv.FormatUint(*a.BestNonce, 10)
		out.BestNonce = &s
	}
	return out
}

func formatGenesisBestJSON(b *genesisBestShare) *genesisBestJSON {
	if b == nil {
		return nil
	}
	return &genesisBestJSON{
		BlockID:     hex.EncodeToString(b.BlockID[:]),
		Nonce:       strconv.FormatUint(b.Nonce, 10),
		DisplayName: b.DisplayName,
		FoundAt:     b.FoundAt.UTC().Format(time.RFC3339),
	}
}

func (g *genesisGrindService) handleGetJob(w http.ResponseWriter, r *http.Request) {
	if !g.checkIPRate(w, r) {
		return
	}
	var accountID string
	var authed bool
	if g.cfg.AuthAccount != nil {
		id, ok, err := g.cfg.AuthAccount(r)
		if err != nil {
			sessionUnavailable(w)
			return
		}
		if ok && id != "" {
			accountID = id
			authed = true
		}
	}
	if authed && !g.checkAccountRate(w, accountID) {
		return
	}
	ctx := r.Context()
	job, err := g.cfg.Store.GetCurrentJob(ctx)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not load the genesis job.")
		return
	}
	var jobID int64
	if job != nil {
		jobID = job.ID
	}
	var acctStats *genesisAccountStats
	if authed {
		acctStats, err = g.cfg.Store.GetAccountStats(ctx, jobID, accountID)
		if err != nil {
			authError(w, http.StatusInternalServerError, "Could not load account statistics.")
			return
		}
	}
	var best *genesisBestShare
	var jobOut *genesisJob
	if job != nil {
		best, err = g.cfg.Store.GetJobBest(ctx, job.ID)
		if err != nil {
			authError(w, http.StatusInternalServerError, "Could not load best share.")
			return
		}
		cp := *job
		cp.ShareTarget = effectiveGenesisShareTarget(job.ShareTarget, best)
		jobOut = &cp
	}
	authJSON(w, http.StatusOK, map[string]any{
		"job":     formatGenesisJobJSON(jobOut),
		"account": formatGenesisAccountJSON(acctStats),
		"best":    formatGenesisBestJSON(best),
	})
}

func genesisCodedError(w http.ResponseWriter, status int, code, message string) {
	authJSON(w, status, map[string]string{
		"error": message,
		"code":  code,
	})
}

func (g *genesisGrindService) handleCreateAssignment(w http.ResponseWriter, r *http.Request) {
	if !g.checkIPRate(w, r) {
		return
	}
	accountID, ok := g.authenticate(w, r)
	if !ok {
		return
	}
	if !g.checkAccountRate(w, accountID) {
		return
	}
	var body struct {
		WorkerLabel string `json:"worker_label"`
	}
	if !readGenesisJSON(w, r, 4<<10, &body, true) {
		return
	}
	label := strings.TrimSpace(body.WorkerLabel)
	if utf8.RuneCountInString(label) > genesisMaxWorkerLabel || hasControlChars(label) {
		authError(w, http.StatusBadRequest, "Invalid worker label.")
		return
	}
	ctx := r.Context()
	job, err := g.cfg.Store.GetCurrentJob(ctx)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not load the genesis job.")
		return
	}
	if job == nil {
		authError(w, http.StatusNotFound, "No genesis job is currently active.")
		return
	}
	assignment, err := g.cfg.Store.AcquireAssignment(ctx, job.ID, accountID, label, g.cfg.ChunkSize, g.cfg.LeaseTTL, g.cfg.Now())
	if errors.Is(err, errGenesisJobClosed) {
		genesisCodedError(w, http.StatusGone, "job_closed", "The genesis job is closed.")
		return
	}
	if errors.Is(err, errGenesisRangeExhausted) {
		authError(w, http.StatusConflict, "No more work ranges are available.")
		return
	}
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not issue a work assignment.")
		return
	}
	authJSON(w, http.StatusOK, map[string]any{
		"assignment_id": assignment.ID,
		"job_id":        assignment.JobID,
		"nonce_start":   strconv.FormatUint(assignment.NonceStart, 10),
		"nonce_end":     strconv.FormatUint(assignment.NonceEnd, 10),
		"issued_at":     assignment.IssuedAt.UTC().Format(time.RFC3339),
		"expires_at":    assignment.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

func (g *genesisGrindService) handleSubmitShares(w http.ResponseWriter, r *http.Request) {
	if !g.checkIPRate(w, r) {
		return
	}
	accountID, ok := g.authenticate(w, r)
	if !ok {
		return
	}
	if !g.checkAccountRate(w, accountID) {
		return
	}
	var body struct {
		AssignmentID   int64 `json:"assignment_id"`
		HashesReported int64 `json:"hashes_reported"`
		HashesDelta    int64 `json:"hashes_delta"`
		Shares         []struct {
			Nonce string `json:"nonce"`
		} `json:"shares"`
	}
	if !readGenesisJSON(w, r, 64<<10, &body, false) {
		return
	}
	if body.AssignmentID < 0 || body.HashesReported < 0 || body.HashesDelta < 0 {
		authError(w, http.StatusBadRequest, "Invalid share submission.")
		return
	}
	if len(body.Shares) > genesisMaxSharesPerReq {
		authError(w, http.StatusBadRequest, fmt.Sprintf("At most %d shares may be submitted per request.", genesisMaxSharesPerReq))
		return
	}

	ctx := r.Context()
	now := g.cfg.Now()

	var job *genesisJob
	var assignment *genesisAssignment
	stateless := body.AssignmentID == 0
	if stateless {
		var err error
		job, err = g.cfg.Store.GetCurrentJob(ctx)
		if errors.Is(err, errGenesisNoJob) {
			authError(w, http.StatusNotFound, "No active genesis job.")
			return
		}
		if err != nil {
			authError(w, http.StatusInternalServerError, "Could not load genesis job.")
			return
		}
		if job.Status != "open" || !now.Before(job.ClosesAt) {
			genesisCodedError(w, http.StatusGone, "job_closed", "The genesis job is closed.")
			return
		}
	} else {
		var err error
		assignment, err = g.cfg.Store.GetAssignment(ctx, body.AssignmentID)
		if errors.Is(err, errGenesisAssignmentNotFound) {
			authError(w, http.StatusNotFound, "Assignment not found.")
			return
		}
		if err != nil {
			authError(w, http.StatusInternalServerError, "Could not load assignment.")
			return
		}
		if assignment.AccountID != accountID {
			authError(w, http.StatusForbidden, "Assignment does not belong to this account.")
			return
		}

		job, err = g.cfg.Store.GetJobByID(ctx, assignment.JobID)
		if err != nil {
			authError(w, http.StatusInternalServerError, "Could not load genesis job.")
			return
		}
		if job.Status != "open" || !now.Before(job.ClosesAt) {
			genesisCodedError(w, http.StatusGone, "job_closed", "The genesis job is closed.")
			return
		}
		if assignment.ReissuedAt != nil || !now.Before(assignment.ExpiresAt) {
			genesisCodedError(w, http.StatusConflict, "assignment_expired", "Assignment has expired; request a new assignment.")
			return
		}
	}

	currentBest, bestErr := g.cfg.Store.GetJobBest(ctx, job.ID)
	if bestErr != nil {
		authError(w, http.StatusInternalServerError, "Could not load best share.")
		return
	}
	effectiveTarget := effectiveGenesisShareTarget(job.ShareTarget, currentBest)

	verified := make([]verifiedGenesisShare, 0, len(body.Shares))
	rejected := 0
	seenInBatch := make(map[uint64]struct{}, len(body.Shares))
	for _, candidate := range body.Shares {
		nonce, parseErr := strconv.ParseUint(strings.TrimSpace(candidate.Nonce), 10, 64)
		if parseErr != nil {
			rejected++
			continue
		}
		if !stateless && (nonce < assignment.NonceStart || nonce > assignment.NonceEnd) {
			rejected++
			continue
		}
		if _, dup := seenInBatch[nonce]; dup {
			rejected++
			continue
		}
		seenInBatch[nonce] = struct{}{}

		// Always recompute block_id on the server; never trust client-claimed IDs.
		_, blockID, computeErr := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, job.NonceOffset, nonce)
		if computeErr != nil {
			rejected++
			continue
		}
		if compareUint256LE(blockID, effectiveTarget) > 0 {
			rejected++
			continue
		}
		verified = append(verified, verifiedGenesisShare{
			Nonce:   nonce,
			BlockID: blockID,
		})
	}

	var accepted int
	var err error
	if stateless {
		hashesDelta := body.HashesDelta
		if hashesDelta == 0 && body.HashesReported > 0 {
			hashesDelta = body.HashesReported
		}
		if hashesDelta > genesisMaxHashesDeltaPerReq {
			hashesDelta = genesisMaxHashesDeltaPerReq
		}
		accepted, err = g.cfg.Store.SubmitStatelessShares(ctx, job.ID, accountID, verified, hashesDelta, now)
	} else {
		accepted, err = g.cfg.Store.SubmitShares(ctx, job.ID, assignment.ID, accountID, verified, body.HashesReported, g.cfg.LeaseTTL, now)
	}
	if errors.Is(err, errGenesisJobClosed) {
		genesisCodedError(w, http.StatusGone, "job_closed", "The genesis job is closed.")
		return
	}
	if errors.Is(err, errGenesisAssignmentNotFound) {
		authError(w, http.StatusNotFound, "Assignment not found.")
		return
	}
	if errors.Is(err, errGenesisAssignmentForbidden) {
		authError(w, http.StatusForbidden, "Assignment does not belong to this account.")
		return
	}
	if errors.Is(err, errGenesisAssignmentExpired) {
		genesisCodedError(w, http.StatusConflict, "assignment_expired", "Assignment has expired; request a new assignment.")
		return
	}
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not record shares.")
		return
	}
	// Duplicate nonces already stored in DB were not newly accepted.
	if dupCount := len(verified) - accepted; dupCount > 0 {
		rejected += dupCount
	}

	acctStats, err := g.cfg.Store.GetAccountStats(ctx, job.ID, accountID)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not load account statistics.")
		return
	}
	best, err := g.cfg.Store.GetJobBest(ctx, job.ID)
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not load best share.")
		return
	}

	var bestID, bestNonce *string
	if best != nil {
		idHex := hex.EncodeToString(best.BlockID[:])
		nStr := strconv.FormatUint(best.Nonce, 10)
		bestID = &idHex
		bestNonce = &nStr
	}
	var acctBestID, acctBestNonce *string
	if acctStats.BestID != nil {
		idHex := hex.EncodeToString(acctStats.BestID[:])
		acctBestID = &idHex
	}
	if acctStats.BestNonce != nil {
		nStr := strconv.FormatUint(*acctStats.BestNonce, 10)
		acctBestNonce = &nStr
	}

	nextTarget := effectiveGenesisShareTarget(job.ShareTarget, best)
	authJSON(w, http.StatusOK, map[string]any{
		"accepted":           accepted,
		"rejected":           rejected,
		"best_id":            bestID,
		"best_nonce":         bestNonce,
		"account_shares":     acctStats.Shares,
		"account_hashes":     acctStats.HashesReported,
		"account_best_id":    acctBestID,
		"account_best_nonce": acctBestNonce,
		"share_target_hex":   hex.EncodeToString(nextTarget[:]),
	})
}

func (g *genesisGrindService) handleProgress(w http.ResponseWriter, r *http.Request) {
	if !g.checkIPRate(w, r) {
		return
	}
	accountID, ok := g.authenticate(w, r)
	if !ok {
		return
	}
	if !g.checkAccountRate(w, accountID) {
		return
	}
	var body struct {
		AssignmentID   int64 `json:"assignment_id"`
		HashesReported int64 `json:"hashes_reported"`
	}
	if !readGenesisJSON(w, r, 4<<10, &body, false) {
		return
	}
	if body.AssignmentID <= 0 || body.HashesReported < 0 {
		authError(w, http.StatusBadRequest, "Invalid progress report.")
		return
	}
	assignment, job, err := g.cfg.Store.RecordProgress(r.Context(), body.AssignmentID, accountID, body.HashesReported, g.cfg.LeaseTTL, g.cfg.Now())
	if errors.Is(err, errGenesisJobClosed) {
		genesisCodedError(w, http.StatusGone, "job_closed", "The genesis job is closed.")
		return
	}
	if errors.Is(err, errGenesisAssignmentNotFound) {
		authError(w, http.StatusNotFound, "Assignment not found.")
		return
	}
	if errors.Is(err, errGenesisAssignmentForbidden) {
		authError(w, http.StatusForbidden, "Assignment does not belong to this account.")
		return
	}
	if errors.Is(err, errGenesisAssignmentExpired) {
		genesisCodedError(w, http.StatusConflict, "assignment_expired", "Assignment has expired; request a new assignment.")
		return
	}
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not record progress.")
		return
	}
	authJSON(w, http.StatusOK, map[string]any{
		"assignment_id":   assignment.ID,
		"hashes_reported": assignment.HashesReported,
		"job_status":      job.Status,
		"closes_at":       job.ClosesAt.UTC().Format(time.RFC3339),
	})
}

func (g *genesisGrindService) handleLeaderboard(w http.ResponseWriter, r *http.Request) {
	if !g.checkIPRate(w, r) {
		return
	}
	ctx := r.Context()
	job, err := g.cfg.Store.GetCurrentJob(ctx)
	if err != nil {
		log.Printf("genesis leaderboard GetCurrentJob error: %v", err)
		authError(w, http.StatusInternalServerError, "Could not load leaderboard.")
		return
	}
	if job == nil {
		authJSON(w, http.StatusOK, map[string]any{
			"job":     nil,
			"best":    nil,
			"entries": []genesisLeaderboardEntry{},
		})
		return
	}
	lb, err := g.cfg.Store.GetLeaderboard(ctx, job.ID, genesisMaxLeaderboard)
	if err != nil {
		log.Printf("genesis leaderboard GetLeaderboard error: %v", err)
		authError(w, http.StatusInternalServerError, "Could not load leaderboard.")
		return
	}
	var chosenNonce, chosenID *string
	if lb.Job.ChosenNonce != nil {
		s := strconv.FormatUint(*lb.Job.ChosenNonce, 10)
		chosenNonce = &s
	}
	if lb.Job.ChosenID != nil {
		s := hex.EncodeToString(lb.Job.ChosenID[:])
		chosenID = &s
	}
	effectiveTarget := effectiveGenesisShareTarget(lb.Job.ShareTarget, lb.Best)
	authJSON(w, http.StatusOK, map[string]any{
		"job": map[string]any{
			"id":                lb.Job.ID,
			"network":           lb.Job.Network,
			"status":            lb.Job.Status,
			"share_target_hex":  hex.EncodeToString(effectiveTarget[:]),
			"opened_at":         lb.Job.OpenedAt.UTC().Format(time.RFC3339),
			"closes_at":         lb.Job.ClosesAt.UTC().Format(time.RFC3339),
			"chosen_nonce":      chosenNonce,
			"chosen_id":         chosenID,
			"total_shares":      lb.TotalShares,
			"total_hashes":      lb.TotalHashes,
			"contributor_count": lb.ContributorCount,
		},
		"best":    formatGenesisBestJSON(lb.Best),
		"entries": lb.Entries,
	})
}

var (
	genesisCandidatesLimitRe  = regexp.MustCompile(`^\d{1,3}$`)
	genesisCandidatesOffsetRe = regexp.MustCompile(`^\d{1,6}$`)
	genesisCandidatesQueryRe  = regexp.MustCompile(`^[0-9a-fA-F]{1,64}$`)
)

func parseGenesisCandidatesParams(r *http.Request) (genesisCandidatesParams, error) {
	params := genesisCandidatesParams{
		Limit:  genesisCandidatesDefaultLimit,
		Offset: 0,
		Sort:   "best",
		Query:  "",
	}
	q := r.URL.Query()
	for key, vals := range q {
		if len(vals) != 1 {
			return params, fmt.Errorf("duplicate query parameter %q", key)
		}
		val := vals[0]
		switch key {
		case "limit":
			if !genesisCandidatesLimitRe.MatchString(val) {
				return params, errors.New("limit must be an integer between 1 and 100")
			}
			n, err := strconv.Atoi(val)
			if err != nil || n < 1 || n > genesisCandidatesMaxLimit {
				return params, errors.New("limit must be an integer between 1 and 100")
			}
			params.Limit = n
		case "offset":
			if !genesisCandidatesOffsetRe.MatchString(val) {
				return params, errors.New("offset must be an integer between 0 and 100000")
			}
			n, err := strconv.Atoi(val)
			if err != nil || n < 0 || n > genesisCandidatesMaxOffset {
				return params, errors.New("offset must be an integer between 0 and 100000")
			}
			params.Offset = n
		case "sort":
			switch val {
			case "best", "worst", "recent", "oldest", "finder_asc", "finder_desc":
				params.Sort = val
			default:
				return params, errors.New("sort must be one of 'best', 'worst', 'recent', 'oldest', 'finder_asc', or 'finder_desc'")
			}
		case "q":
			if !genesisCandidatesQueryRe.MatchString(val) {
				return params, errors.New("q must be 1 to 64 hexadecimal characters")
			}
			params.Query = strings.ToLower(val)
		default:
			return params, fmt.Errorf("unsupported query parameter %q", key)
		}
	}
	return params, nil
}

func (g *genesisGrindService) handleCandidates(w http.ResponseWriter, r *http.Request) {
	if !g.checkIPRate(w, r) {
		return
	}
	params, err := parseGenesisCandidatesParams(r)
	if err != nil {
		authError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx := r.Context()
	job, err := g.cfg.Store.GetCurrentJob(ctx)
	if err != nil {
		log.Printf("genesis candidates GetCurrentJob error: %v", err)
		authError(w, http.StatusInternalServerError, "Could not load candidates.")
		return
	}
	if job == nil {
		authJSON(w, http.StatusOK, map[string]any{
			"job_id":     int64(0),
			"total":      int64(0),
			"limit":      params.Limit,
			"offset":     params.Offset,
			"sort":       params.Sort,
			"q":          params.Query,
			"candidates": []genesisCandidateEntry{},
		})
		return
	}
	data, err := g.cfg.Store.ListCandidates(ctx, job.ID, params)
	if err != nil {
		log.Printf("genesis candidates ListCandidates error: %v", err)
		authError(w, http.StatusInternalServerError, "Could not load candidates.")
		return
	}
	authJSON(w, http.StatusOK, map[string]any{
		"job_id":     job.ID,
		"total":      data.Total,
		"limit":      params.Limit,
		"offset":     params.Offset,
		"sort":       params.Sort,
		"q":          params.Query,
		"candidates": data.Candidates,
	})
}

func (g *genesisGrindService) handleOperatorClose(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		authError(w, http.StatusMethodNotAllowed, "Unsupported request method.")
		return
	}
	if !g.checkIPRate(w, r) {
		return
	}
	expected := strings.TrimSpace(g.cfg.OperatorToken)
	if expected == "" {
		authError(w, http.StatusServiceUnavailable, "Operator close token is not configured.")
		return
	}
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	const prefix = "Bearer "
	if !strings.HasPrefix(authHeader, prefix) {
		authError(w, http.StatusUnauthorized, "Operator authorization required.")
		return
	}
	provided := strings.TrimPrefix(authHeader, prefix)
	if subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) != 1 {
		authError(w, http.StatusUnauthorized, "Operator authorization required.")
		return
	}

	var body struct {
		JobID int64 `json:"job_id"`
	}
	if !readGenesisJSON(w, r, 4<<10, &body, true) {
		return
	}

	res, err := g.cfg.Store.CloseJob(r.Context(), body.JobID, g.cfg.Now())
	if errors.Is(err, errGenesisNoJob) {
		authError(w, http.StatusNotFound, "Genesis job not found.")
		return
	}
	if err != nil {
		authError(w, http.StatusInternalServerError, "Could not close genesis job.")
		return
	}

	var chosenNonce, chosenID, chosenIDDisplay, chosenAt *string
	if res.Job.ChosenNonce != nil {
		s := strconv.FormatUint(*res.Job.ChosenNonce, 10)
		chosenNonce = &s
	}
	if res.Job.ChosenID != nil {
		s := hex.EncodeToString(res.Job.ChosenID[:])
		chosenID = &s
		display := reverseBytes32(*res.Job.ChosenID)
		displayHex := hex.EncodeToString(display[:])
		chosenIDDisplay = &displayHex
	}
	if res.Job.ChosenAt != nil {
		s := res.Job.ChosenAt.UTC().Format(time.RFC3339)
		chosenAt = &s
	}

	authJSON(w, http.StatusOK, map[string]any{
		"job_id":              res.Job.ID,
		"network":             res.Job.Network,
		"status":              res.Job.Status,
		"header_hex":          hex.EncodeToString(res.Job.HeaderBytes),
		"header_digest":       hex.EncodeToString(res.Job.HeaderDigest[:]),
		"lotusd_commit":       res.Job.LotusdCommit,
		"lotusd_tree":         res.Job.LotusdTree,
		"opened_at":           res.Job.OpenedAt.UTC().Format(time.RFC3339),
		"closes_at":           res.Job.ClosesAt.UTC().Format(time.RFC3339),
		"chosen_at":           chosenAt,
		"chosen_nonce":        chosenNonce,
		"chosen_id":           chosenID,
		"chosen_id_display":   chosenIDDisplay,
		"finder_display_name": res.FinderDisplayName,
		"total_shares":        res.TotalShares,
		"contributor_count":   res.ContributorCount,
	})
}

// =============================================================================
// Operator CLI: `citizens genesis-open`
// =============================================================================

func runGenesisOpen(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("genesis-open", flag.ContinueOnError)
	workFile := fs.String("work-file", "", "Path to mainnet_genesis_work output (default: stdin)")
	network := fs.String("network", "mainnet", "Network name")
	closesAtRaw := fs.String("closes-at", "", "RFC3339 close deadline (required)")
	lotusdCommit := fs.String("lotusd-commit", "", "lotusd git commit")
	lotusdTree := fs.String("lotusd-tree", "", "lotusd git tree or branch")
	shareTargetHex := fs.String("share-target", "", "Optional 32-byte little-endian hex share target")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if strings.TrimSpace(*closesAtRaw) == "" {
		return errors.New("--closes-at (RFC3339) is required")
	}
	closesAt, err := time.Parse(time.RFC3339, strings.TrimSpace(*closesAtRaw))
	if err != nil {
		return fmt.Errorf("invalid --closes-at: %w", err)
	}
	shareTarget := defaultGenesisShareTarget()
	if raw := strings.TrimSpace(*shareTargetHex); raw != "" {
		decoded, err := hex.DecodeString(raw)
		if err != nil || len(decoded) != 32 {
			return errors.New("--share-target must be 64 hex characters (32 bytes)")
		}
		copy(shareTarget[:], decoded)
	}

	var input []byte
	if path := strings.TrimSpace(*workFile); path != "" && path != "-" {
		input, err = os.ReadFile(path)
	} else {
		input, err = io.ReadAll(os.Stdin)
	}
	if err != nil {
		return fmt.Errorf("read mainnet_genesis_work output: %w", err)
	}
	parsed, err := parseMainnetGenesisWork(string(input))
	if err != nil {
		return fmt.Errorf("parse mainnet_genesis_work output: %w", err)
	}
	if err := verifyMainnetGenesisWork(parsed); err != nil {
		return fmt.Errorf("verify mainnet_genesis_work vectors: %w", err)
	}

	config, err := databaseConfigFromEnvironment()
	if err != nil {
		return err
	}
	opCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(opCtx, config)
	if err != nil {
		return errors.New("could not initialize the PostgreSQL pool")
	}
	defer pool.Close()

	store := newPGGenesisGrindStore(pool)
	job, err := store.CreateJob(opCtx, genesisCreateJobParams{
		Network:      strings.TrimSpace(*network),
		HeaderBytes:  parsed.HeaderBytes,
		BodyHash:     parsed.BodyHash,
		NonceOffset:  parsed.NonceOffset,
		NonceWidth:   parsed.NonceWidth,
		IDFunction:   genesisIDFunctionName,
		ShareTarget:  shareTarget,
		LotusdCommit: strings.TrimSpace(*lotusdCommit),
		LotusdTree:   strings.TrimSpace(*lotusdTree),
		OpenedAt:     time.Now().UTC(),
		ClosesAt:     closesAt.UTC(),
	})
	if err != nil {
		return fmt.Errorf("create genesis job: %w", err)
	}
	fmt.Printf("opened genesis job id=%d network=%s header_digest=%x closes_at=%s verified_vectors=%d\n",
		job.ID, job.Network, job.HeaderDigest, job.ClosesAt.Format(time.RFC3339), len(parsed.Vectors))
	return nil
}
