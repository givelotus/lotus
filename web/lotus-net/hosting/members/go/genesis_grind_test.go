package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const sampleMainnetGenesisWorkOutput = `mainnet genesis header, 134 bytes, nonce 0:
  00000000000000000000000000000000000000000000000000000000000000003008281af890296b0000000000000000000002000000f6010000000000000000000000000000119390bb19df0984475eadf13104e16aa09ae701c2ef6b6d6f75f13ae45d8ad70903891305da0028aab09a31d523ca4fe6eff7c7615d68dea586c50e1c219a20
  the nonce is bytes 42..49, 8 bytes, little-endian
  (bytes 0..31 parent id, 32..35 bits, 36..41 time, 50..53 version, 54..61 size,
   62..69 height, 70..101 transaction root, 102..133 state root)
body hash, 32 bytes, the same for every nonce:
  a6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28
work input, 50 bytes = header bytes 32..49 || body hash; the nonce is its bytes 10..17
work hash = BLAKE3("Lotus/header/work" || 0x00 || work input), 32 bytes
block id  = BLAKE3("Lotus/blockid" || 0x00 || header bytes 0..31 || work hash), 32 bytes
test vectors:
  nonce 0
    work hash  34bfedd6f40398e9b4bf3683273bf6759b79fc7a46e8f0c4aef4eec63abfaa12
    block id   76cebdb55d2c1e8f434fc61fa6a6b8e49638a21b463d054a48813dda4324d7e7
  nonce 1
    work hash  1410bda51db9db5e1ea99bd256ec3e4a61fd356c90e5ae8b3440bc93afd91fc7
    block id   322235eed9aed1f1223a10ebad79076fad32045d72d2cb3229a910c5ad703a69
  nonce 81985529216486895
    work hash  b535243bdba3f01b5d7053c99f5e2c5fe243231b063db1ece4d03c3debc1a3e7
    block id   2742ad953d0c7cb5e16546706fe4f29059cb79a33852cd32786dae3d16f48bcb
  nonce 18446744073709551615
    work hash  f3308fc9f5844447a28eaf34e2f44471777770819a3db67ba32a0afaf5da9120
    block id   ffac38ac01620d50617071cdc63a2035c4260e70b4a68f5f118308f0215bda51
`

func mustParseGenesisWork(t *testing.T) *parsedGenesisWork {
	t.Helper()
	parsed, err := parseMainnetGenesisWork(sampleMainnetGenesisWorkOutput)
	if err != nil {
		t.Fatalf("parseMainnetGenesisWork: %v", err)
	}
	return parsed
}

func TestGenesisGrindVectorsAndParser(t *testing.T) {
	parsed, err := parseMainnetGenesisWork(sampleMainnetGenesisWorkOutput)
	if err != nil {
		t.Fatalf("parseMainnetGenesisWork failed: %v", err)
	}
	if len(parsed.HeaderBytes) != 134 {
		t.Fatalf("header len = %d, want 134", len(parsed.HeaderBytes))
	}
	if parsed.NonceOffset != 42 || parsed.NonceWidth != 8 {
		t.Fatalf("nonce offset/width = %d/%d, want 42/8", parsed.NonceOffset, parsed.NonceWidth)
	}
	if len(parsed.Vectors) != 4 {
		t.Fatalf("vector count = %d, want 4", len(parsed.Vectors))
	}

	const wantBodyHex = "a6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28"
	if got := hex.EncodeToString(parsed.BodyHash[:]); got != wantBodyHex {
		t.Fatalf("parsed body_hash = %s, want %s", got, wantBodyHex)
	}

	if err := verifyMainnetGenesisWork(parsed); err != nil {
		t.Fatalf("verifyMainnetGenesisWork failed: %v", err)
	}

	// Explicit check against all 4 vectors.
	expected := []struct {
		nonce    uint64
		workHash string
		blockID  string
	}{
		{0, "34bfedd6f40398e9b4bf3683273bf6759b79fc7a46e8f0c4aef4eec63abfaa12", "e7d72443da3d81484a053d461ba23896e4b8a6a61fc64f438f1e2c5db5bdce76"},
		{1, "1410bda51db9db5e1ea99bd256ec3e4a61fd356c90e5ae8b3440bc93afd91fc7", "693a70adc510a92932cbd2725d0432ad6f0779adeb103a22f1d1aed9ee352232"},
		{81985529216486895, "b535243bdba3f01b5d7053c99f5e2c5fe243231b063db1ece4d03c3debc1a3e7", "cb8bf4163dae6d7832cd5238a379cb5990f2e46f704665e1b57c0c3d95ad4227"},
		{18446744073709551615, "f3308fc9f5844447a28eaf34e2f44471777770819a3db67ba32a0afaf5da9120", "51da5b21f00883115f8fa6b4700e26c435203ac6cd717061500d6201ac38acff"},
	}
	for _, tc := range expected {
		wh, bid, err := computeGenesisWorkAndID(parsed.HeaderBytes, parsed.BodyHash, 42, tc.nonce)
		if err != nil {
			t.Fatalf("nonce %d error: %v", tc.nonce, err)
		}
		if got := hex.EncodeToString(wh[:]); got != tc.workHash {
			t.Errorf("nonce %d work_hash = %s, want %s", tc.nonce, got, tc.workHash)
		}
		if got := hex.EncodeToString(bid[:]); got != tc.blockID {
			t.Errorf("nonce %d block_id = %s, want %s", tc.nonce, got, tc.blockID)
		}
	}
}

func TestGenesisGrindAssignmentsDisjointAndReissue(t *testing.T) {
	store := newMemGenesisGrindStore()
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	work := mustParseGenesisWork(t)

	job, err := store.CreateJob(context.Background(), genesisCreateJobParams{
		Network:      "mainnet",
		HeaderBytes:  work.HeaderBytes,
		BodyHash:     work.BodyHash,
		NonceOffset:  42,
		NonceWidth:   8,
		IDFunction:   genesisIDFunctionName,
		ShareTarget:  defaultGenesisShareTarget(),
		LotusdCommit: "33cc97a225ee50509a671db54300cb98f66b6aa0",
		LotusdTree:   "staging/testnet-reset",
		OpenedAt:     now,
		ClosesAt:     now.Add(24 * time.Hour),
	})
	if err != nil {
		t.Fatalf("CreateJob: %v", err)
	}

	const chunk = uint64(1000)
	const lease = 10 * time.Minute

	a1, err := store.AcquireAssignment(context.Background(), job.ID, "11111111-1111-1111-1111-111111111111", "gpu-1", chunk, lease, now)
	if err != nil {
		t.Fatalf("AcquireAssignment 1: %v", err)
	}
	a2, err := store.AcquireAssignment(context.Background(), job.ID, "22222222-2222-2222-2222-222222222222", "gpu-2", chunk, lease, now.Add(time.Minute))
	if err != nil {
		t.Fatalf("AcquireAssignment 2: %v", err)
	}
	if a1.NonceStart != 0 || a1.NonceEnd != 999 {
		t.Fatalf("a1 range = [%d,%d], want [0,999]", a1.NonceStart, a1.NonceEnd)
	}
	if a2.NonceStart != 1000 || a2.NonceEnd != 1999 {
		t.Fatalf("a2 range = [%d,%d], want [1000,1999]", a2.NonceStart, a2.NonceEnd)
	}

	// While live (at t+5m), a third request gets a fresh disjoint range, never reissuing a1 or a2.
	a3, err := store.AcquireAssignment(context.Background(), job.ID, "33333333-3333-3333-3333-333333333333", "gpu-3", chunk, lease, now.Add(5*time.Minute))
	if err != nil {
		t.Fatalf("AcquireAssignment 3: %v", err)
	}
	if a3.NonceStart != 2000 || a3.NonceEnd != 2999 {
		t.Fatalf("a3 range = [%d,%d], want [2000,2999]", a3.NonceStart, a3.NonceEnd)
	}

	// Refresh a2 via RecordProgress at t+8m so a2 stays live until t+18m, while a1 expires at t+10m.
	if _, _, err := store.RecordProgress(context.Background(), a2.ID, a2.AccountID, 500, lease, now.Add(8*time.Minute)); err != nil {
		t.Fatalf("RecordProgress a2: %v", err)
	}

	// At t+11m, a1 has expired, but AcquireAssignment MUST keep advancing
	// monotonically into fresh disjoint nonces instead of re-mining expired or
	// already-completed ranges.
	a4, err := store.AcquireAssignment(context.Background(), job.ID, "44444444-4444-4444-4444-444444444444", "gpu-4", chunk, lease, now.Add(11*time.Minute))
	if err != nil {
		t.Fatalf("AcquireAssignment 4: %v", err)
	}
	if a4.NonceStart != 3000 || a4.NonceEnd != 3999 {
		t.Fatalf("a4 range = [%d,%d], want fresh [3000,3999]", a4.NonceStart, a4.NonceEnd)
	}

	// Next request at t+11m continues advancing monotonically to [4000,4999].
	a5, err := store.AcquireAssignment(context.Background(), job.ID, "55555555-5555-5555-5555-555555555555", "gpu-5", chunk, lease, now.Add(11*time.Minute))
	if err != nil {
		t.Fatalf("AcquireAssignment 5: %v", err)
	}
	if a5.NonceStart != 4000 || a5.NonceEnd != 4999 {
		t.Fatalf("a5 range = [%d,%d], want [4000,4999]", a5.NonceStart, a5.NonceEnd)
	}
}

func TestGenesisGrindCompletedAssignmentsNeverReissuedAfterTTL(t *testing.T) {
	store, _, _, now, job := newTestGenesisHarness(t, makeEasyShareTarget(0xff), nil)
	acct := "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
	const chunk uint64 = 100
	const lease = 10 * time.Minute

	seenStarts := make(map[uint64]bool)
	for round := 0; round < 5; round++ {
		a, err := store.AcquireAssignment(context.Background(), job.ID, acct, "gpu-1", chunk, lease, *now)
		if err != nil {
			t.Fatalf("round %d AcquireAssignment: %v", round, err)
		}
		wantStart := uint64(round) * chunk
		if a.NonceStart != wantStart || a.NonceEnd != wantStart+chunk-1 {
			t.Fatalf("round %d range = [%d,%d], want [%d,%d]", round, a.NonceStart, a.NonceEnd, wantStart, wantStart+chunk-1)
		}
		if seenStarts[a.NonceStart] {
			t.Fatalf("round %d reissued already-mined range starting at %d", round, a.NonceStart)
		}
		seenStarts[a.NonceStart] = true

		_, bid, err := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, job.NonceOffset, a.NonceStart)
		if err != nil {
			t.Fatalf("round %d computeGenesisWorkAndID: %v", round, err)
		}
		accepted, err := store.SubmitShares(context.Background(), job.ID, a.ID, acct, []verifiedGenesisShare{{Nonce: a.NonceStart, BlockID: bid}}, int64(chunk), lease, *now)
		if err != nil {
			t.Fatalf("round %d SubmitShares: %v", round, err)
		}
		if accepted != 1 {
			t.Fatalf("round %d accepted = %d, want 1 (duplicate/reissued range would drop to 0)", round, accepted)
		}
		// Advance past the 10-minute lease TTL; the next round must still advance
		// monotonically into fresh nonces rather than re-scanning earlier chunks.
		*now = now.Add(lease + time.Minute)
	}
}

func makeEasyShareTarget(msb uint8) [32]byte {
	var t [32]byte
	for i := 0; i < 31; i++ {
		t[i] = 0xff
	}
	t[31] = msb
	return t
}

func newTestGenesisHarness(t *testing.T, shareTarget [32]byte, rateLimiter *genesisRateLimiter) (*memGenesisGrindStore, *genesisGrindService, *http.ServeMux, *time.Time, *genesisJob) {
	t.Helper()
	store := newMemGenesisGrindStore()
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	work := mustParseGenesisWork(t)

	job, err := store.CreateJob(context.Background(), genesisCreateJobParams{
		Network:      "mainnet",
		HeaderBytes:  work.HeaderBytes,
		BodyHash:     work.BodyHash,
		NonceOffset:  42,
		NonceWidth:   8,
		IDFunction:   genesisIDFunctionName,
		ShareTarget:  shareTarget,
		LotusdCommit: "33cc97a225ee50509a671db54300cb98f66b6aa0",
		LotusdTree:   "staging/testnet-reset",
		OpenedAt:     now,
		ClosesAt:     now.Add(24 * time.Hour),
	})
	if err != nil {
		t.Fatalf("CreateJob: %v", err)
	}

	svc := newGenesisGrindService(genesisGrindConfig{
		Store: store,
		AuthAccount: func(r *http.Request) (string, bool, error) {
			acct := r.Header.Get("X-Test-Account")
			if acct == "" {
				return "", false, nil
			}
			return acct, true, nil
		},
		TrustClientIPHeader: true,
		OperatorToken:       "op-secret-token-123",
		ChunkSize:           500,
		LeaseTTL:            10 * time.Minute,
		Now:                 func() time.Time { return now },
		RateLimiter:         rateLimiter,
	})
	mux := http.NewServeMux()
	svc.registerRaw(mux)
	return store, svc, mux, &now, job
}

func doGenesisReq(t *testing.T, mux *http.ServeMux, method, path, accountID, clientIP, authHeader string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if accountID != "" {
		req.Header.Set("X-Test-Account", accountID)
	}
	if clientIP != "" {
		req.Header.Set(hostedVisitorHeader, clientIP)
	}
	if authHeader != "" {
		req.Header.Set("Authorization", authHeader)
	}
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	return rr
}

func TestGenesisGrindShareVerificationRejectionAndBestSelection(t *testing.T) {
	// Target MSB 0x40 accepts ~25% of hashes so we easily find both qualifying
	// and non-qualifying nonces in [0..499].
	target := makeEasyShareTarget(0x40)
	store, _, mux, _, job := newTestGenesisHarness(t, target, newGenesisRateLimiter(1000, 1000, 1000, 1000))

	acctAlice := "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
	acctBob := "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
	store.SetDisplayName(acctAlice, "Alice Miner")
	// Leave Bob without a profile display_name to verify fallback (and never email).

	// Find two qualifying nonces and one non-qualifying nonce in [0..499],
	// plus one qualifying nonce in [500..999] with an even lower block_id.
	var aliceGood []uint64
	var aliceBad uint64
	var foundAliceBad bool
	var aliceLowestID [32]byte
	var aliceLowestNonce uint64
	for n := uint64(0); n < 500; n++ {
		_, bid, _ := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, 42, n)
		if compareUint256LE(bid, target) <= 0 {
			if len(aliceGood) == 0 || compareUint256LE(bid, aliceLowestID) < 0 {
				aliceLowestID = bid
				aliceLowestNonce = n
			}
			if len(aliceGood) < 5 {
				aliceGood = append(aliceGood, n)
			}
		} else if !foundAliceBad {
			aliceBad = n
			foundAliceBad = true
		}
	}
	if len(aliceGood) < 2 || !foundAliceBad {
		t.Fatalf("failed to find test nonces in [0..499]")
	}

	// Ensure aliceGood includes aliceLowestNonce.
	hasLowest := false
	for _, n := range aliceGood {
		if n == aliceLowestNonce {
			hasLowest = true
		}
	}
	if !hasLowest {
		aliceGood[0] = aliceLowestNonce
	}

	// Find a nonce for Bob in [500..999] whose block_id is strictly lower than Alice's best.
	var bobWinnerNonce uint64
	var bobWinnerID [32]byte
	foundBobWinner := false
	for n := uint64(500); n < 1000; n++ {
		_, bid, _ := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, 42, n)
		if compareUint256LE(bid, aliceLowestID) < 0 {
			bobWinnerNonce = n
			bobWinnerID = bid
			foundBobWinner = true
			break
		}
	}
	// If none in [500..999] beat Alice's overall min in [0..499], just pick Alice's first two
	// non-min nonces so Bob's lowest in [500..999] is guaranteed lower, or vice versa.
	var bobGoodNonce uint64
	var bobGoodID [32]byte
	for n := uint64(500); n < 1000; n++ {
		_, bid, _ := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, 42, n)
		if compareUint256LE(bid, target) <= 0 {
			if !foundBobWinner || compareUint256LE(bid, bobWinnerID) < 0 {
				bobGoodNonce = n
				bobGoodID = bid
				if !foundBobWinner {
					bobWinnerNonce = n
					bobWinnerID = bid
					foundBobWinner = true
				}
			}
		}
	}
	_ = bobGoodNonce
	_ = bobGoodID

	// 1. Alice takes assignment [0..499].
	rr := doGenesisReq(t, mux, http.MethodPost, genesisAssignmentsPath, acctAlice, "198.51.100.1", "", map[string]any{"worker_label": "alice-gpu"})
	if rr.Code != http.StatusOK {
		t.Fatalf("alice assignment status = %d: %s", rr.Code, rr.Body.String())
	}
	var a1 struct {
		AssignmentID int64  `json:"assignment_id"`
		NonceStart   string `json:"nonce_start"`
		NonceEnd     string `json:"nonce_end"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &a1)

	// 2. Bob takes assignment [500..999].
	rr = doGenesisReq(t, mux, http.MethodPost, genesisAssignmentsPath, acctBob, "198.51.100.2", "", map[string]any{"worker_label": "bob-gpu"})
	if rr.Code != http.StatusOK {
		t.Fatalf("bob assignment status = %d: %s", rr.Code, rr.Body.String())
	}
	var a2 struct {
		AssignmentID int64 `json:"assignment_id"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &a2)

	// 3. Alice submits a batch containing:
	//    - two valid nonces (with a spoofed block_id field that must be ignored),
	//    - one above-target nonce (aliceBad),
	//    - one out-of-range nonce (600, which belongs to Bob's range).
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctAlice, "198.51.100.1", "", map[string]any{
		"assignment_id":   a1.AssignmentID,
		"hashes_reported": 500,
		"shares": []map[string]any{
			{"nonce": strconv.FormatUint(aliceGood[0], 10), "block_id": strings.Repeat("00", 32)},
			{"nonce": strconv.FormatUint(aliceGood[1], 10)},
			{"nonce": strconv.FormatUint(aliceBad, 10)},
			{"nonce": "600"},
		},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("alice submit shares status = %d: %s", rr.Code, rr.Body.String())
	}
	var submitResp struct {
		Accepted      int     `json:"accepted"`
		Rejected      int     `json:"rejected"`
		BestID        *string `json:"best_id"`
		BestNonce     *string `json:"best_nonce"`
		AccountShares int64   `json:"account_shares"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &submitResp)
	if submitResp.Accepted != 2 || submitResp.Rejected != 2 {
		t.Fatalf("alice accepted/rejected = %d/%d, want 2/2", submitResp.Accepted, submitResp.Rejected)
	}
	if submitResp.BestID == nil || *submitResp.BestID == strings.Repeat("00", 32) {
		t.Fatalf("server must never trust client-claimed block_id, got %v", submitResp.BestID)
	}

	// 4. Bob tries to submit using Alice's assignment -> 403 Forbidden.
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctBob, "198.51.100.2", "", map[string]any{
		"assignment_id":   a1.AssignmentID,
		"hashes_reported": 100,
		"shares":          []map[string]any{{"nonce": strconv.FormatUint(aliceGood[0], 10)}},
	})
	if rr.Code != http.StatusForbidden {
		t.Fatalf("wrong account assignment status = %d, want 403", rr.Code)
	}

	// 5. Bob submits his valid nonce on his own assignment.
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctBob, "198.51.100.2", "", map[string]any{
		"assignment_id":   a2.AssignmentID,
		"hashes_reported": 500,
		"shares":          []map[string]any{{"nonce": strconv.FormatUint(bobWinnerNonce, 10)}},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("bob submit shares status = %d: %s", rr.Code, rr.Body.String())
	}

	// Determine expected overall winner between aliceGood[0], aliceGood[1], and bobWinnerNonce.
	_, idA0, _ := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, 42, aliceGood[0])
	_, idA1, _ := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, 42, aliceGood[1])
	wantBestID := idA0
	wantBestNonce := aliceGood[0]
	if compareUint256LE(idA1, wantBestID) < 0 {
		wantBestID = idA1
		wantBestNonce = aliceGood[1]
	}
	if compareUint256LE(bobWinnerID, wantBestID) < 0 {
		wantBestID = bobWinnerID
		wantBestNonce = bobWinnerNonce
	}

	// 6. Public leaderboard: verify best, display names only (no emails), fallback name for Bob.
	rr = doGenesisReq(t, mux, http.MethodGet, genesisLeaderboardPath, "", "198.51.100.9", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("leaderboard status = %d: %s", rr.Code, rr.Body.String())
	}
	rawLB := rr.Body.String()
	if strings.Contains(rawLB, "@") {
		t.Fatalf("leaderboard must never contain email addresses: %s", rawLB)
	}
	var lb struct {
		Job struct {
			TotalShares      int64 `json:"total_shares"`
			ContributorCount int64 `json:"contributor_count"`
		} `json:"job"`
		Best    *genesisBestJSON          `json:"best"`
		Entries []genesisLeaderboardEntry `json:"entries"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &lb)
	if lb.Job.TotalShares != 3 || lb.Job.ContributorCount != 2 {
		t.Fatalf("leaderboard totals = %+v, want 3 shares / 2 contributors", lb.Job)
	}
	if lb.Best == nil || lb.Best.BlockID != hex.EncodeToString(wantBestID[:]) || lb.Best.Nonce != strconv.FormatUint(wantBestNonce, 10) {
		t.Fatalf("leaderboard best = %+v, want nonce=%d id=%x", lb.Best, wantBestNonce, wantBestID)
	}
	if len(lb.Entries) != 2 || lb.Entries[0].DisplayName != "Alice Miner" || lb.Entries[1].DisplayName != "Citizen #bbbbbbbb" {
		t.Fatalf("unexpected leaderboard entries: %+v", lb.Entries)
	}

	// 7. Operator close: unauthorized rejected (401), authorized succeeds and exports winner.
	rr = doGenesisReq(t, mux, http.MethodPost, genesisClosePath, "", "198.51.100.10", "Bearer wrong-token", nil)
	if rr.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized close status = %d, want 401", rr.Code)
	}
	rr = doGenesisReq(t, mux, http.MethodPost, genesisClosePath, "", "198.51.100.10", "Bearer op-secret-token-123", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("authorized close status = %d: %s", rr.Code, rr.Body.String())
	}
	var closeResp struct {
		Status       string  `json:"status"`
		ChosenNonce  *string `json:"chosen_nonce"`
		ChosenID     *string `json:"chosen_id"`
		HeaderDigest string  `json:"header_digest"`
		LotusdCommit string  `json:"lotusd_commit"`
		LotusdTree   string  `json:"lotusd_tree"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &closeResp)
	if closeResp.Status != "chosen" {
		t.Fatalf("close status = %q, want chosen", closeResp.Status)
	}
	if closeResp.ChosenNonce == nil || *closeResp.ChosenNonce != strconv.FormatUint(wantBestNonce, 10) {
		t.Fatalf("chosen_nonce = %v, want %d", closeResp.ChosenNonce, wantBestNonce)
	}
	if closeResp.ChosenID == nil || *closeResp.ChosenID != hex.EncodeToString(wantBestID[:]) {
		t.Fatalf("chosen_id = %v, want %x", closeResp.ChosenID, wantBestID)
	}
	if closeResp.LotusdCommit != "33cc97a225ee50509a671db54300cb98f66b6aa0" || closeResp.LotusdTree != "staging/testnet-reset" {
		t.Fatalf("lotusd metadata mismatch: %+v", closeResp)
	}

	// 8. Submitting shares after close is rejected (410 Gone, code=job_closed).
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctAlice, "198.51.100.1", "", map[string]any{
		"assignment_id":   a1.AssignmentID,
		"hashes_reported": 500,
		"shares":          []map[string]any{{"nonce": strconv.FormatUint(aliceGood[0], 10)}},
	})
	if rr.Code != http.StatusGone {
		t.Fatalf("submit after close status = %d, want 410", rr.Code)
	}
	var closedErr struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &closedErr)
	if closedErr.Code != "job_closed" {
		t.Fatalf("submit after close code = %q, want job_closed", closedErr.Code)
	}
}

func TestGenesisGrindJobKeyedByHeaderBytes(t *testing.T) {
	target := makeEasyShareTarget(0xff) // every nonce qualifies
	store, _, mux, now, job1 := newTestGenesisHarness(t, target, newGenesisRateLimiter(1000, 1000, 1000, 1000))
	acct := "cccccccc-cccc-cccc-cccc-cccccccccccc"

	// Duplicate header must fail with errGenesisJobExists.
	if _, err := store.CreateJob(context.Background(), genesisCreateJobParams{
		Network:     "mainnet",
		HeaderBytes: job1.HeaderBytes,
		BodyHash:    job1.BodyHash,
		NonceOffset: 42,
		NonceWidth:  8,
		IDFunction:  genesisIDFunctionName,
		ShareTarget: target,
		OpenedAt:    *now,
		ClosesAt:    now.Add(24 * time.Hour),
	}); err != errGenesisJobExists {
		t.Fatalf("duplicate header CreateJob err = %v, want errGenesisJobExists", err)
	}

	// Acquire assignment on job1 and submit a share.
	rr := doGenesisReq(t, mux, http.MethodPost, genesisAssignmentsPath, acct, "198.51.100.3", "", nil)
	var a1 struct {
		AssignmentID int64 `json:"assignment_id"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &a1)
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acct, "198.51.100.3", "", map[string]any{
		"assignment_id":   a1.AssignmentID,
		"hashes_reported": 10,
		"shares":          []map[string]any{{"nonce": "0"}},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("job1 submit status = %d", rr.Code)
	}

	// Create a new job with a modified header (1 byte changed in tx root).
	header2 := append([]byte(nil), job1.HeaderBytes...)
	header2[80] ^= 0x01
	job2, err := store.CreateJob(context.Background(), genesisCreateJobParams{
		Network:     "mainnet",
		HeaderBytes: header2,
		BodyHash:    job1.BodyHash,
		NonceOffset: 42,
		NonceWidth:  8,
		IDFunction:  genesisIDFunctionName,
		ShareTarget: target,
		OpenedAt:    now.Add(time.Minute),
		ClosesAt:    now.Add(48 * time.Hour),
	})
	if err != nil {
		t.Fatalf("CreateJob header2: %v", err)
	}
	if job2.ID == job1.ID || job2.HeaderDigest == job1.HeaderDigest {
		t.Fatalf("new header must start a new job with distinct digest")
	}

	// Current job is now job2, and job1's shares must NOT appear on job2's leaderboard.
	rr = doGenesisReq(t, mux, http.MethodGet, genesisLeaderboardPath, "", "198.51.100.3", "", nil)
	var lb struct {
		Job struct {
			ID          int64 `json:"id"`
			TotalShares int64 `json:"total_shares"`
		} `json:"job"`
		Best *genesisBestJSON `json:"best"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &lb)
	if lb.Job.ID != job2.ID || lb.Job.TotalShares != 0 || lb.Best != nil {
		t.Fatalf("old header shares leaked into new job: %+v", lb)
	}

	// Trying to submit shares on job1's old assignment must be rejected (410 Gone, job1 closed).
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acct, "198.51.100.3", "", map[string]any{
		"assignment_id":   a1.AssignmentID,
		"hashes_reported": 20,
		"shares":          []map[string]any{{"nonce": "1"}},
	})
	if rr.Code != http.StatusGone {
		t.Fatalf("submitting to old header's assignment status = %d, want 410", rr.Code)
	}
	var closedErr struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &closedErr)
	if closedErr.Code != "job_closed" {
		t.Fatalf("old header submit code = %q, want job_closed", closedErr.Code)
	}
}

func TestGenesisGrindClosedVsExpiredAndSubmitSharesTOCTOU(t *testing.T) {
	target := makeEasyShareTarget(0xff)
	store, _, mux, now, job := newTestGenesisHarness(t, target, newGenesisRateLimiter(1000, 1000, 1000, 1000))
	acctA := "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
	acctB := "ffffffff-ffff-ffff-ffff-ffffffffffff"

	// Acquire an assignment for acctA (10m lease).
	rr := doGenesisReq(t, mux, http.MethodPost, genesisAssignmentsPath, acctA, "198.51.100.1", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("acquire a1 status = %d", rr.Code)
	}
	var a1 struct {
		AssignmentID int64 `json:"assignment_id"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &a1)

	// Advance past a1's lease expiry (11m), while job is still open (closes at +24h).
	*now = now.Add(11 * time.Minute)

	// 1. Expired assignment on open job -> 409 Conflict + code="assignment_expired" on both /shares and /progress.
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctA, "198.51.100.1", "", map[string]any{
		"assignment_id":   a1.AssignmentID,
		"hashes_reported": 100,
		"shares":          []map[string]any{{"nonce": "0"}},
	})
	if rr.Code != http.StatusConflict {
		t.Fatalf("expired assignment /shares status = %d, want 409", rr.Code)
	}
	var errResp struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &errResp)
	if errResp.Code != "assignment_expired" {
		t.Fatalf("expired assignment /shares code = %q, want assignment_expired", errResp.Code)
	}

	rr = doGenesisReq(t, mux, http.MethodPost, genesisProgressPath, acctA, "198.51.100.1", "", map[string]any{
		"assignment_id":   a1.AssignmentID,
		"hashes_reported": 100,
	})
	if rr.Code != http.StatusConflict {
		t.Fatalf("expired assignment /progress status = %d, want 409", rr.Code)
	}
	errResp.Code = ""
	_ = json.Unmarshal(rr.Body.Bytes(), &errResp)
	if errResp.Code != "assignment_expired" {
		t.Fatalf("expired assignment /progress code = %q, want assignment_expired", errResp.Code)
	}

	// 2. Direct store-level TOCTOU check: SubmitShares rejects expired/reissued assignment atomically.
	_, bid0, _ := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, 42, 0)
	if _, err := store.SubmitShares(context.Background(), job.ID, a1.AssignmentID, acctA, []verifiedGenesisShare{{Nonce: 0, BlockID: bid0}}, 123, 10*time.Minute, *now); err != errGenesisAssignmentExpired {
		t.Fatalf("store.SubmitShares on expired assignment err = %v, want errGenesisAssignmentExpired", err)
	}
	// Acquire a fresh disjoint assignment for acctB; expired a1 remains rejected.
	a2, err := store.AcquireAssignment(context.Background(), job.ID, acctB, "b-gpu", 500, 10*time.Minute, *now)
	if err != nil {
		t.Fatalf("AcquireAssignment a2: %v", err)
	}
	if a2.NonceStart == 0 {
		t.Fatalf("a2 should advance to a fresh disjoint range, got start=0")
	}
	// Verify no shares were recorded for acctA.
	statsA, err := store.GetAccountStats(context.Background(), job.ID, acctA)
	if err != nil || statsA.Shares != 0 || statsA.HashesReported != 0 {
		t.Fatalf("rejected SubmitShares mutated state: stats=%+v err=%v", statsA, err)
	}

	// 3. Close the job; direct store.SubmitShares must reject a2 with errGenesisJobClosed.
	if _, err := store.CloseJob(context.Background(), job.ID, *now); err != nil {
		t.Fatalf("CloseJob: %v", err)
	}
	if _, err := store.SubmitShares(context.Background(), job.ID, a2.ID, acctB, []verifiedGenesisShare{{Nonce: 0, BlockID: bid0}}, 200, 10*time.Minute, *now); err != errGenesisJobClosed {
		t.Fatalf("store.SubmitShares on closed job err = %v, want errGenesisJobClosed", err)
	}

	// 4. All three HTTP endpoints return 410 Gone + code="job_closed" when job is closed.
	for _, tc := range []struct {
		name string
		path string
		body any
	}{
		{"assignments", genesisAssignmentsPath, nil},
		{"shares", genesisSharesPath, map[string]any{"assignment_id": a2.ID, "hashes_reported": 50, "shares": []map[string]any{{"nonce": "0"}}}},
		{"progress", genesisProgressPath, map[string]any{"assignment_id": a2.ID, "hashes_reported": 50}},
	} {
		rr = doGenesisReq(t, mux, http.MethodPost, tc.path, acctB, "198.51.100.2", "", tc.body)
		if rr.Code != http.StatusGone {
			t.Fatalf("closed job %s status = %d, want 410", tc.name, rr.Code)
		}
		errResp.Code = ""
		_ = json.Unmarshal(rr.Body.Bytes(), &errResp)
		if errResp.Code != "job_closed" {
			t.Fatalf("closed job %s code = %q, want job_closed", tc.name, errResp.Code)
		}
	}
}

func TestGenesisGrindRateLimitsPerAccountAndPerIP(t *testing.T) {
	// Tight limits: IP burst 3, Account burst 2.
	rl := newGenesisRateLimiter(6, 3, 6, 2)
	_, _, mux, _, _ := newTestGenesisHarness(t, defaultGenesisShareTarget(), rl)

	// Per-account limit: same account from different IPs hits 429 on 3rd request.
	acct := "dddddddd-dddd-dddd-dddd-dddddddddddd"
	for i := 1; i <= 2; i++ {
		rr := doGenesisReq(t, mux, http.MethodGet, genesisJobPath, acct, "198.51.100."+strconv.Itoa(i), "", nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("account req %d status = %d, want 200", i, rr.Code)
		}
	}
	rr := doGenesisReq(t, mux, http.MethodGet, genesisJobPath, acct, "198.51.100.99", "", nil)
	if rr.Code != http.StatusTooManyRequests {
		t.Fatalf("account req 3 status = %d, want 429", rr.Code)
	}

	// Per-IP limit: public leaderboard from same IP hits 429 on 4th request.
	ip := "203.0.113.5"
	for i := 1; i <= 3; i++ {
		rr := doGenesisReq(t, mux, http.MethodGet, genesisLeaderboardPath, "", ip, "", nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("ip req %d status = %d, want 200", i, rr.Code)
		}
	}
	rr = doGenesisReq(t, mux, http.MethodGet, genesisLeaderboardPath, "", ip, "", nil)
	if rr.Code != http.StatusTooManyRequests {
		t.Fatalf("ip req 4 status = %d, want 429", rr.Code)
	}
}

func TestGenesisGrindGuestGetJobReturnsNullAccountWhileMutationsRequireAuth(t *testing.T) {
	_, _, mux, _, job := newTestGenesisHarness(t, defaultGenesisShareTarget(), newGenesisRateLimiter(1000, 1000, 1000, 1000))

	rr := doGenesisReq(t, mux, http.MethodGet, genesisJobPath, "", "198.51.100.77", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("guest GET /job status = %d, want 200: %s", rr.Code, rr.Body.String())
	}
	var resp struct {
		Job     *genesisJobJSON     `json:"job"`
		Account *genesisAccountJSON `json:"account"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal guest GET /job: %v", err)
	}
	if resp.Job == nil || resp.Job.ID != job.ID {
		t.Fatalf("guest GET /job missing job payload: %+v", resp.Job)
	}
	if resp.Account != nil {
		t.Fatalf("guest GET /job account = %+v, want nil", resp.Account)
	}

	rrAssign := doGenesisReq(t, mux, http.MethodPost, genesisAssignmentsPath, "", "198.51.100.77", "", map[string]any{"worker_label": "guest"})
	if rrAssign.Code != http.StatusUnauthorized {
		t.Fatalf("guest POST /assignments status = %d, want 401", rrAssign.Code)
	}
}

func TestGenesisGrindPostgresIntegration(t *testing.T) {
	dbURL := os.Getenv("LOTUS_CITIZENS_GENESIS_TEST_DATABASE_URL")
	if dbURL == "" {
		t.Skip("Set LOTUS_CITIZENS_GENESIS_TEST_DATABASE_URL to an empty disposable PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	// The tables build on those of earlier migrations, so run all of them, as a
	// deploy does. A later deploy runs them again.
	t.Setenv("DATABASE_URL", dbURL)
	for range 2 {
		if err := runMigrations(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var exists bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('citizens.genesis_best') IS NOT NULL`).Scan(&exists); err != nil || !exists {
		t.Fatalf("citizens.genesis_best view not found: exists=%v err=%v", exists, err)
	}
}

// exactMainnetGenesisWorkOutput uses display-order block IDs with the output of `mainnet_genesis_work`
// from lotusd staging/testnet-reset commit 33cc97a225ee50509a671db54300cb98f66b6aa0.
const exactMainnetGenesisWorkOutput = `mainnet genesis header, 134 bytes, nonce 0:
  00000000000000000000000000000000000000000000000000000000000000003008281af890296b0000000000000000000002000000f6010000000000000000000000000000119390bb19df0984475eadf13104e16aa09ae701c2ef6b6d6f75f13ae45d8ad70903891305da0028aab09a31d523ca4fe6eff7c7615d68dea586c50e1c219a20
  the nonce is bytes 42..49, 8 bytes, little-endian
  (bytes 0..31 parent id, 32..35 bits, 36..41 time, 50..53 version, 54..61 size,
   62..69 height, 70..101 transaction root, 102..133 state root)
body hash, 32 bytes, the same for every nonce:
  a6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28
work input, 50 bytes = header bytes 32..49 || body hash; the nonce is its bytes 10..17
work hash = BLAKE3("Lotus/header/work" || 0x00 || work input), 32 bytes
block id  = BLAKE3("Lotus/blockid" || 0x00 || header bytes 0..31 || work hash), 32 bytes
test vectors:
  nonce 0
    header     00000000000000000000000000000000000000000000000000000000000000003008281af890296b0000000000000000000002000000f6010000000000000000000000000000119390bb19df0984475eadf13104e16aa09ae701c2ef6b6d6f75f13ae45d8ad70903891305da0028aab09a31d523ca4fe6eff7c7615d68dea586c50e1c219a20
    work input 3008281af890296b00000000000000000000a6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28
    work hash  34bfedd6f40398e9b4bf3683273bf6759b79fc7a46e8f0c4aef4eec63abfaa12
    block id   76cebdb55d2c1e8f434fc61fa6a6b8e49638a21b463d054a48813dda4324d7e7
  nonce 1
    header     00000000000000000000000000000000000000000000000000000000000000003008281af890296b0000010000000000000002000000f6010000000000000000000000000000119390bb19df0984475eadf13104e16aa09ae701c2ef6b6d6f75f13ae45d8ad70903891305da0028aab09a31d523ca4fe6eff7c7615d68dea586c50e1c219a20
    work input 3008281af890296b00000100000000000000a6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28
    work hash  1410bda51db9db5e1ea99bd256ec3e4a61fd356c90e5ae8b3440bc93afd91fc7
    block id   322235eed9aed1f1223a10ebad79076fad32045d72d2cb3229a910c5ad703a69
  nonce 81985529216486895
    header     00000000000000000000000000000000000000000000000000000000000000003008281af890296b0000efcdab896745230102000000f6010000000000000000000000000000119390bb19df0984475eadf13104e16aa09ae701c2ef6b6d6f75f13ae45d8ad70903891305da0028aab09a31d523ca4fe6eff7c7615d68dea586c50e1c219a20
    work input 3008281af890296b0000efcdab8967452301a6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28
    work hash  b535243bdba3f01b5d7053c99f5e2c5fe243231b063db1ece4d03c3debc1a3e7
    block id   2742ad953d0c7cb5e16546706fe4f29059cb79a33852cd32786dae3d16f48bcb
  nonce 18446744073709551615
    header     00000000000000000000000000000000000000000000000000000000000000003008281af890296b0000ffffffffffffffff02000000f6010000000000000000000000000000119390bb19df0984475eadf13104e16aa09ae701c2ef6b6d6f75f13ae45d8ad70903891305da0028aab09a31d523ca4fe6eff7c7615d68dea586c50e1c219a20
    work input 3008281af890296b0000ffffffffffffffffa6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28
    work hash  f3308fc9f5844447a28eaf34e2f44471777770819a3db67ba32a0afaf5da9120
    block id   ffac38ac01620d50617071cdc63a2035c4260e70b4a68f5f118308f0215bda51
`

// makeLeadingZeroBitsTarget returns a 32-byte little-endian uint256 target with
// the given number of leading zero bits (e.g. 10 -> 0x003fffff... BE / ...ffff3f00 LE).
func makeLeadingZeroBitsTarget(zeroBits int) [32]byte {
	var target [32]byte
	for i := range target {
		target[i] = 0xff
	}
	fullZeroBytes := zeroBits / 8
	remBits := zeroBits % 8
	for i := 0; i < fullZeroBytes && i < 32; i++ {
		target[31-i] = 0x00
	}
	if remBits > 0 && fullZeroBytes < 32 {
		target[31-fullZeroBytes] = byte(0xff >> remBits)
	}
	return target
}

func TestGenesisEndToEndDryRun(t *testing.T) {
	const (
		dryRunCommit = "33cc97a225ee50509a671db54300cb98f66b6aa0"
		dryRunTree   = "staging/testnet-reset"
		opToken      = "dry-run-operator-token-xyz"
		acctAlice    = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
		acctBob      = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
		chunkSize    = uint64(10000)
	)

	parsed, err := parseMainnetGenesisWork(exactMainnetGenesisWorkOutput)
	if err != nil {
		t.Fatalf("parseMainnetGenesisWork: %v", err)
	}
	if err := verifyMainnetGenesisWork(parsed); err != nil {
		t.Fatalf("verifyMainnetGenesisWork: %v", err)
	}

	// 10 leading zero bits: 0x003fffff... BE -> ...ffff3f00 LE (~1/1024 hashes).
	shareTarget := makeLeadingZeroBitsTarget(10)
	if shareTarget[31] != 0x00 || shareTarget[30] != 0x3f || shareTarget[29] != 0xff {
		t.Fatalf("unexpected 10-bit target bytes: %x", shareTarget)
	}

	store := newMemGenesisGrindStore()
	store.SetDisplayName(acctAlice, "Alice")
	store.SetDisplayName(acctBob, "Bob")

	now := time.Date(2026, 12, 17, 18, 0, 0, 0, time.UTC)
	job, err := store.CreateJob(context.Background(), genesisCreateJobParams{
		Network:      "staging-dry-run",
		HeaderBytes:  parsed.HeaderBytes,
		BodyHash:     parsed.BodyHash,
		NonceOffset:  parsed.NonceOffset,
		NonceWidth:   parsed.NonceWidth,
		IDFunction:   genesisIDFunctionName,
		ShareTarget:  shareTarget,
		LotusdCommit: dryRunCommit,
		LotusdTree:   dryRunTree,
		OpenedAt:     now,
		ClosesAt:     now.Add(24 * time.Hour),
	})
	if err != nil {
		t.Fatalf("CreateJob: %v", err)
	}

	svc := newGenesisGrindService(genesisGrindConfig{
		Store: store,
		AuthAccount: func(r *http.Request) (string, bool, error) {
			acct := r.Header.Get("X-Test-Account")
			if acct == "" {
				return "", false, nil
			}
			return acct, true, nil
		},
		TrustClientIPHeader: true,
		OperatorToken:       opToken,
		ChunkSize:           chunkSize,
		LeaseTTL:            10 * time.Minute,
		Now:                 func() time.Time { return now },
		RateLimiter:         newGenesisRateLimiter(1000, 1000, 1000, 1000),
	})
	mux := http.NewServeMux()
	svc.registerRaw(mux)

	// Helper to mine an entire assignment range and submit qualifying shares + progress.
	mineAssignment := func(acctID, ip, workerLabel string) (uint64, uint64, int, uint64, [32]byte) {
		rr := doGenesisReq(t, mux, http.MethodPost, genesisAssignmentsPath, acctID, ip, "", map[string]any{
			"worker_label": workerLabel,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("%s assignment status = %d: %s", workerLabel, rr.Code, rr.Body.String())
		}
		var aResp struct {
			AssignmentID int64  `json:"assignment_id"`
			NonceStart   string `json:"nonce_start"`
			NonceEnd     string `json:"nonce_end"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &aResp); err != nil {
			t.Fatalf("unmarshal assignment: %v", err)
		}
		start, err := strconv.ParseUint(aResp.NonceStart, 10, 64)
		if err != nil {
			t.Fatalf("parse nonce_start: %v", err)
		}
		end, err := strconv.ParseUint(aResp.NonceEnd, 10, 64)
		if err != nil {
			t.Fatalf("parse nonce_end: %v", err)
		}

		var qualifying []map[string]any
		var bestNonce uint64
		var bestID [32]byte
		hasBest := false
		for n := start; n <= end; n++ {
			_, bid, err := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, job.NonceOffset, n)
			if err != nil {
				t.Fatalf("computeGenesisWorkAndID(%d): %v", n, err)
			}
			if compareUint256LE(bid, shareTarget) <= 0 {
				qualifying = append(qualifying, map[string]any{"nonce": strconv.FormatUint(n, 10)})
				if !hasBest || compareUint256LE(bid, bestID) < 0 {
					bestID = bid
					bestNonce = n
					hasBest = true
				}
			}
		}
		if len(qualifying) == 0 {
			t.Fatalf("%s found 0 qualifying shares in [%d..%d]", workerLabel, start, end)
		}

		totalAccepted := 0
		for i := 0; i < len(qualifying); i += genesisMaxSharesPerReq {
			hi := i + genesisMaxSharesPerReq
			if hi > len(qualifying) {
				hi = len(qualifying)
			}
			rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctID, ip, "", map[string]any{
				"assignment_id":   aResp.AssignmentID,
				"hashes_reported": int64(end - start + 1),
				"shares":          qualifying[i:hi],
			})
			if rr.Code != http.StatusOK {
				t.Fatalf("%s submit shares status = %d: %s", workerLabel, rr.Code, rr.Body.String())
			}
			var sResp struct {
				Accepted int `json:"accepted"`
				Rejected int `json:"rejected"`
			}
			if err := json.Unmarshal(rr.Body.Bytes(), &sResp); err != nil {
				t.Fatalf("unmarshal shares resp: %v", err)
			}
			if sResp.Rejected != 0 {
				t.Fatalf("%s had %d rejected shares", workerLabel, sResp.Rejected)
			}
			totalAccepted += sResp.Accepted
		}

		rr = doGenesisReq(t, mux, http.MethodPost, genesisProgressPath, acctID, ip, "", map[string]any{
			"assignment_id":   aResp.AssignmentID,
			"hashes_reported": int64(end - start + 1),
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("%s progress status = %d: %s", workerLabel, rr.Code, rr.Body.String())
		}
		return start, end, totalAccepted, bestNonce, bestID
	}

	aStart, aEnd, aliceShares, aliceBestNonce, aliceBestID := mineAssignment(acctAlice, "198.51.100.11", "alice-browser")
	bStart, bEnd, bobShares, bobBestNonce, bobBestID := mineAssignment(acctBob, "198.51.100.12", "bob-browser")

	// Verify disjoint ranges.
	if aStart != 0 || aEnd != chunkSize-1 || bStart != chunkSize || bEnd != 2*chunkSize-1 {
		t.Fatalf("ranges not disjoint: alice=[%d..%d] bob=[%d..%d]", aStart, aEnd, bStart, bEnd)
	}

	// Verify public leaderboard shows display names only, never emails.
	rr := doGenesisReq(t, mux, http.MethodGet, genesisLeaderboardPath, "", "198.51.100.20", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("leaderboard status = %d: %s", rr.Code, rr.Body.String())
	}
	rawLB := rr.Body.String()
	if strings.Contains(rawLB, "alice@example.com") || strings.Contains(rawLB, "bob@example.com") || strings.Contains(rawLB, "@") {
		t.Fatalf("leaderboard leaked email: %s", rawLB)
	}
	var lbResp struct {
		Entries []genesisLeaderboardEntry `json:"entries"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &lbResp); err != nil {
		t.Fatalf("unmarshal leaderboard: %v", err)
	}
	names := map[string]int64{}
	for _, e := range lbResp.Entries {
		names[e.DisplayName] = e.Shares
	}
	if names["Alice"] != int64(aliceShares) || names["Bob"] != int64(bobShares) {
		t.Fatalf("leaderboard shares mismatch: got %v, want Alice=%d Bob=%d", names, aliceShares, bobShares)
	}

	// Operator closes the job and exports the winner.
	rr = doGenesisReq(t, mux, http.MethodPost, genesisClosePath, "", "198.51.100.99", "Bearer "+opToken, nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("operator close status = %d: %s", rr.Code, rr.Body.String())
	}
	var closeResp struct {
		Status            string  `json:"status"`
		HeaderHex         string  `json:"header_hex"`
		HeaderDigest      string  `json:"header_digest"`
		LotusdCommit      string  `json:"lotusd_commit"`
		LotusdTree        string  `json:"lotusd_tree"`
		ChosenNonce       *string `json:"chosen_nonce"`
		ChosenIDDisplay   *string `json:"chosen_id_display"`
		ChosenID          *string `json:"chosen_id"`
		FinderDisplayName string  `json:"finder_display_name"`
		TotalShares       int64   `json:"total_shares"`
		ContributorCount  int64   `json:"contributor_count"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &closeResp); err != nil {
		t.Fatalf("unmarshal close resp: %v", err)
	}

	wantWinnerNonce := aliceBestNonce
	wantWinnerID := aliceBestID
	wantWinnerName := "Alice"
	if compareUint256LE(bobBestID, wantWinnerID) < 0 {
		wantWinnerNonce = bobBestNonce
		wantWinnerID = bobBestID
		wantWinnerName = "Bob"
	}

	if closeResp.Status != "chosen" {
		t.Fatalf("close status = %q, want chosen", closeResp.Status)
	}
	if closeResp.ChosenNonce == nil || *closeResp.ChosenNonce != strconv.FormatUint(wantWinnerNonce, 10) {
		t.Fatalf("chosen_nonce = %v, want %d", closeResp.ChosenNonce, wantWinnerNonce)
	}
	display := reverseBytes32(wantWinnerID)
	if closeResp.ChosenIDDisplay == nil || *closeResp.ChosenIDDisplay != hex.EncodeToString(display[:]) {
		t.Fatalf("chosen_id_display = %v, want %x", closeResp.ChosenIDDisplay, display)
	}
	if closeResp.ChosenID == nil || *closeResp.ChosenID != hex.EncodeToString(wantWinnerID[:]) {
		t.Fatalf("chosen_id = %v, want %x", closeResp.ChosenID, wantWinnerID)
	}
	if closeResp.FinderDisplayName != wantWinnerName {
		t.Fatalf("finder_display_name = %q, want %q", closeResp.FinderDisplayName, wantWinnerName)
	}
	if closeResp.LotusdCommit != dryRunCommit || closeResp.LotusdTree != dryRunTree {
		t.Fatalf("lotusd metadata mismatch: commit=%q tree=%q", closeResp.LotusdCommit, closeResp.LotusdTree)
	}
	wantDigest := sha256.Sum256(parsed.HeaderBytes)
	if closeResp.HeaderDigest != hex.EncodeToString(wantDigest[:]) {
		t.Fatalf("header_digest = %q, want %x", closeResp.HeaderDigest, wantDigest)
	}

	// Independent recomputation byte-for-byte against mainnet_genesis_work's function.
	recompWork, recompID, err := computeGenesisWorkAndID(parsed.HeaderBytes, parsed.BodyHash, 42, wantWinnerNonce)
	if err != nil {
		t.Fatalf("recompute winner: %v", err)
	}
	if hex.EncodeToString(recompID[:]) != *closeResp.ChosenID {
		t.Fatalf("recomputed chosen_id = %x, want %s", recompID, *closeResp.ChosenID)
	}

	t.Logf("DRY-RUN SUMMARY: commit=%s header_digest=%s chosen_nonce=%s chosen_id=%s work_hash=%x finder=%s alice_shares=%d bob_shares=%d total_shares=%d contributors=%d",
		closeResp.LotusdCommit, closeResp.HeaderDigest, *closeResp.ChosenNonce, *closeResp.ChosenID, recompWork,
		closeResp.FinderDisplayName, aliceShares, bobShares, closeResp.TotalShares, closeResp.ContributorCount)
}

func TestCountLeadingZeroBitsBE(t *testing.T) {
	cases := []struct {
		name string
		hex  string
		want int
	}{
		{"all_zeros", strings.Repeat("00", 32), 256},
		{"msb_set", "80" + strings.Repeat("00", 31), 0},
		{"1_bit", "40" + strings.Repeat("ff", 31), 1},
		{"10_bits", "003f" + strings.Repeat("ff", 30), 10},
		{"25_bits", "0000007f" + strings.Repeat("ff", 28), 25},
		{"29_bits", "00000007" + strings.Repeat("ff", 28), 29},
		{"32_bits", "00000000ff" + strings.Repeat("00", 27), 32},
	}
	for _, tc := range cases {
		raw, err := hex.DecodeString(tc.hex)
		if err != nil || len(raw) != 32 {
			t.Fatalf("%s: bad hex", tc.name)
		}
		var be [32]byte
		copy(be[:], raw)
		if got := countLeadingZeroBitsBE(be); got != tc.want {
			t.Errorf("%s: countLeadingZeroBitsBE = %d, want %d", tc.name, got, tc.want)
		}
	}
}

func TestGenesisCandidatesEndpoint(t *testing.T) {
	// 1. No job exists -> 200 OK with job_id=0, total=0, candidates=[].
	emptyStore := newMemGenesisGrindStore()
	emptySvc := newGenesisGrindService(genesisGrindConfig{
		Store:               emptyStore,
		TrustClientIPHeader: true,
		RateLimiter:         newGenesisRateLimiter(1000, 1000, 1000, 1000),
	})
	emptyMux := http.NewServeMux()
	emptySvc.registerRaw(emptyMux)

	rr := doGenesisReq(t, emptyMux, http.MethodGet, genesisCandidatesPath, "", "198.51.100.1", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("no-job candidates status = %d: %s", rr.Code, rr.Body.String())
	}
	var emptyResp struct {
		JobID      int64                   `json:"job_id"`
		Total      int64                   `json:"total"`
		Limit      int                     `json:"limit"`
		Offset     int                     `json:"offset"`
		Sort       string                  `json:"sort"`
		Q          string                  `json:"q"`
		Candidates []genesisCandidateEntry `json:"candidates"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &emptyResp); err != nil {
		t.Fatalf("unmarshal no-job resp: %v", err)
	}
	if emptyResp.JobID != 0 || emptyResp.Total != 0 || emptyResp.Limit != 25 || emptyResp.Offset != 0 || emptyResp.Sort != "best" || emptyResp.Q != "" || emptyResp.Candidates == nil || len(emptyResp.Candidates) != 0 {
		t.Fatalf("unexpected no-job response: %+v", emptyResp)
	}

	// 2. Populated job with deterministic shares submitted at distinct timestamps.
	target := makeEasyShareTarget(0xff) // accept all nonces so we can submit several shares cleanly
	store, _, mux, now, job := newTestGenesisHarness(t, target, newGenesisRateLimiter(1000, 1000, 1000, 1000))

	acctAlice := "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
	acctBob := "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
	store.SetDisplayName(acctAlice, "Alice")
	// Leave Bob without a profile display name -> must fall back to Citizen #bbbbbbbb (never email).

	aAlice, err := store.AcquireAssignment(context.Background(), job.ID, acctAlice, "a-worker", 500, 10*time.Minute, *now)
	if err != nil {
		t.Fatalf("AcquireAssignment Alice: %v", err)
	}
	aBob, err := store.AcquireAssignment(context.Background(), job.ID, acctBob, "b-worker", 500, 10*time.Minute, *now)
	if err != nil {
		t.Fatalf("AcquireAssignment Bob: %v", err)
	}

	// Submit 6 shares across Alice and Bob at increasing timestamps.
	type submittedItem struct {
		nonce       uint64
		blockID     [32]byte
		blockIDBE   [32]byte
		displayHex  string
		displayName string
		submittedAt time.Time
	}
	submissions := []struct {
		acctID      string
		assignID    int64
		nonce       uint64
		displayName string
		offsetSec   int
	}{
		{acctAlice, aAlice.ID, 10, "Alice", 1},
		{acctBob, aBob.ID, 510, "Citizen #bbbbbbbb", 2},
		{acctAlice, aAlice.ID, 11, "Alice", 3},
		{acctBob, aBob.ID, 511, "Citizen #bbbbbbbb", 4},
		{acctAlice, aAlice.ID, 12, "Alice", 5},
		{acctBob, aBob.ID, 512, "Citizen #bbbbbbbb", 6},
	}
	var items []submittedItem
	for _, sub := range submissions {
		_, bid, err := computeGenesisWorkAndID(job.HeaderBytes, job.BodyHash, job.NonceOffset, sub.nonce)
		if err != nil {
			t.Fatalf("computeGenesisWorkAndID(%d): %v", sub.nonce, err)
		}
		ts := now.Add(time.Duration(sub.offsetSec) * time.Second)
		accepted, err := store.SubmitShares(context.Background(), job.ID, sub.assignID, sub.acctID, []verifiedGenesisShare{{Nonce: sub.nonce, BlockID: bid}}, 100, 10*time.Minute, ts)
		if err != nil || accepted != 1 {
			t.Fatalf("SubmitShares nonce=%d: accepted=%d err=%v", sub.nonce, accepted, err)
		}
		be := reverseBytes32(bid)
		items = append(items, submittedItem{
			nonce:       sub.nonce,
			blockID:     bid,
			blockIDBE:   be,
			displayHex:  hex.EncodeToString(be[:]),
			displayName: sub.displayName,
			submittedAt: ts,
		})
	}

	type candidatesResp struct {
		JobID      int64                   `json:"job_id"`
		Total      int64                   `json:"total"`
		Limit      int                     `json:"limit"`
		Offset     int                     `json:"offset"`
		Sort       string                  `json:"sort"`
		Q          string                  `json:"q"`
		Candidates []genesisCandidateEntry `json:"candidates"`
	}

	// 3. Default sort=best ordering, leading_zero_bits accuracy, and display-name-only privacy.
	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath, "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("sort=best status = %d: %s", rr.Code, rr.Body.String())
	}
	if strings.Contains(rr.Body.String(), "@") {
		t.Fatalf("candidates response must never contain email addresses: %s", rr.Body.String())
	}
	var bestResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &bestResp); err != nil {
		t.Fatalf("unmarshal sort=best: %v", err)
	}
	if bestResp.JobID != job.ID || bestResp.Total != 6 || bestResp.Limit != 25 || bestResp.Offset != 0 || bestResp.Sort != "best" || len(bestResp.Candidates) != 6 {
		t.Fatalf("unexpected sort=best metadata: %+v", bestResp)
	}
	for i, c := range bestResp.Candidates {
		if c.Rank != i+1 {
			t.Fatalf("candidate[%d].rank = %d, want %d", i, c.Rank, i+1)
		}
		if len(c.BlockID) != 64 || len(c.BlockIDDisplay) != 64 {
			t.Fatalf("candidate[%d] invalid hex lengths: id=%d display=%d", i, len(c.BlockID), len(c.BlockIDDisplay))
		}
		rawWire, err := hex.DecodeString(c.BlockID)
		if err != nil || len(rawWire) != 32 {
			t.Fatalf("candidate[%d] invalid wire hex", i)
		}
		var wire32 [32]byte
		copy(wire32[:], rawWire)
		be32 := reverseBytes32(wire32)
		if c.BlockIDDisplay != hex.EncodeToString(be32[:]) {
			t.Fatalf("candidate[%d] block_id_display %s != reversed wire %x", i, c.BlockIDDisplay, be32)
		}
		if wantZeros := countLeadingZeroBitsBE(be32); c.LeadingZeroBits != wantZeros {
			t.Fatalf("candidate[%d] leading_zero_bits = %d, want %d", i, c.LeadingZeroBits, wantZeros)
		}
		if i > 0 && bestResp.Candidates[i-1].BlockIDDisplay > c.BlockIDDisplay {
			t.Fatalf("sort=best not ascending at %d: %s > %s", i, bestResp.Candidates[i-1].BlockIDDisplay, c.BlockIDDisplay)
		}
		if c.DisplayName != "Alice" && c.DisplayName != "Citizen #bbbbbbbb" {
			t.Fatalf("unexpected display_name %q", c.DisplayName)
		}
	}

	// 4. sort=worst ordering (exact reverse of sort=best).
	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+"?sort=worst", "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("sort=worst status = %d: %s", rr.Code, rr.Body.String())
	}
	var worstResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &worstResp); err != nil {
		t.Fatalf("unmarshal sort=worst: %v", err)
	}
	if worstResp.Sort != "worst" || len(worstResp.Candidates) != 6 {
		t.Fatalf("unexpected sort=worst metadata: %+v", worstResp)
	}
	for i, c := range worstResp.Candidates {
		if c.Rank != i+1 {
			t.Fatalf("worst[%d].rank = %d, want %d", i, c.Rank, i+1)
		}
		wantNonce := bestResp.Candidates[len(bestResp.Candidates)-1-i].Nonce
		if c.Nonce != wantNonce {
			t.Fatalf("worst[%d].nonce = %s, want %s", i, c.Nonce, wantNonce)
		}
		if i > 0 && worstResp.Candidates[i-1].BlockIDDisplay < c.BlockIDDisplay {
			t.Fatalf("sort=worst not descending at %d: %s < %s", i, worstResp.Candidates[i-1].BlockIDDisplay, c.BlockIDDisplay)
		}
	}

	// 5. sort=recent ordering (most recent first).
	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+"?sort=recent", "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("sort=recent status = %d: %s", rr.Code, rr.Body.String())
	}
	var recentResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &recentResp); err != nil {
		t.Fatalf("unmarshal sort=recent: %v", err)
	}
	if recentResp.Sort != "recent" || len(recentResp.Candidates) != 6 {
		t.Fatalf("unexpected sort=recent metadata: %+v", recentResp)
	}
	wantRecentNonces := []string{"512", "12", "511", "11", "510", "10"}
	for i, wantNonce := range wantRecentNonces {
		if recentResp.Candidates[i].Nonce != wantNonce {
			t.Fatalf("recent[%d].nonce = %s, want %s", i, recentResp.Candidates[i].Nonce, wantNonce)
		}
	}

	// 6. sort=oldest ordering (oldest first).
	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+"?sort=oldest", "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("sort=oldest status = %d: %s", rr.Code, rr.Body.String())
	}
	var oldestResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &oldestResp); err != nil {
		t.Fatalf("unmarshal sort=oldest: %v", err)
	}
	if oldestResp.Sort != "oldest" || len(oldestResp.Candidates) != 6 {
		t.Fatalf("unexpected sort=oldest metadata: %+v", oldestResp)
	}
	wantOldestNonces := []string{"10", "510", "11", "511", "12", "512"}
	for i, wantNonce := range wantOldestNonces {
		if oldestResp.Candidates[i].Rank != i+1 {
			t.Fatalf("oldest[%d].rank = %d, want %d", i, oldestResp.Candidates[i].Rank, i+1)
		}
		if oldestResp.Candidates[i].Nonce != wantNonce {
			t.Fatalf("oldest[%d].nonce = %s, want %s", i, oldestResp.Candidates[i].Nonce, wantNonce)
		}
	}

	// 7. sort=finder_asc and sort=finder_desc ordering (case-insensitive name, then best block ID).
	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+"?sort=finder_asc", "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("sort=finder_asc status = %d: %s", rr.Code, rr.Body.String())
	}
	var finderAscResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &finderAscResp); err != nil {
		t.Fatalf("unmarshal sort=finder_asc: %v", err)
	}
	if finderAscResp.Sort != "finder_asc" || len(finderAscResp.Candidates) != 6 {
		t.Fatalf("unexpected sort=finder_asc metadata: %+v", finderAscResp)
	}
	for i, c := range finderAscResp.Candidates {
		if c.Rank != i+1 {
			t.Fatalf("finder_asc[%d].rank = %d, want %d", i, c.Rank, i+1)
		}
		wantName := "Alice"
		if i >= 3 {
			wantName = "Citizen #bbbbbbbb"
		}
		if c.DisplayName != wantName {
			t.Fatalf("finder_asc[%d].display_name = %q, want %q", i, c.DisplayName, wantName)
		}
		if i%3 != 0 && finderAscResp.Candidates[i-1].BlockIDDisplay > c.BlockIDDisplay {
			t.Fatalf("finder_asc tie-breaker not ascending at %d: %s > %s", i, finderAscResp.Candidates[i-1].BlockIDDisplay, c.BlockIDDisplay)
		}
	}

	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+"?sort=finder_desc", "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("sort=finder_desc status = %d: %s", rr.Code, rr.Body.String())
	}
	var finderDescResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &finderDescResp); err != nil {
		t.Fatalf("unmarshal sort=finder_desc: %v", err)
	}
	if finderDescResp.Sort != "finder_desc" || len(finderDescResp.Candidates) != 6 {
		t.Fatalf("unexpected sort=finder_desc metadata: %+v", finderDescResp)
	}
	for i, c := range finderDescResp.Candidates {
		if c.Rank != i+1 {
			t.Fatalf("finder_desc[%d].rank = %d, want %d", i, c.Rank, i+1)
		}
		wantName := "Citizen #bbbbbbbb"
		if i >= 3 {
			wantName = "Alice"
		}
		if c.DisplayName != wantName {
			t.Fatalf("finder_desc[%d].display_name = %q, want %q", i, c.DisplayName, wantName)
		}
		if i%3 != 0 && finderDescResp.Candidates[i-1].BlockIDDisplay > c.BlockIDDisplay {
			t.Fatalf("finder_desc tie-breaker not ascending at %d: %s > %s", i, finderDescResp.Candidates[i-1].BlockIDDisplay, c.BlockIDDisplay)
		}
	}

	// 8. limit & offset pagination.
	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+"?sort=best&limit=2&offset=2", "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("pagination status = %d: %s", rr.Code, rr.Body.String())
	}
	var pageResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &pageResp); err != nil {
		t.Fatalf("unmarshal pagination: %v", err)
	}
	if pageResp.Total != 6 || pageResp.Limit != 2 || pageResp.Offset != 2 || len(pageResp.Candidates) != 2 {
		t.Fatalf("unexpected pagination response: %+v", pageResp)
	}
	if pageResp.Candidates[0].Rank != 3 || pageResp.Candidates[1].Rank != 4 {
		t.Fatalf("pagination ranks = [%d,%d], want [3,4]", pageResp.Candidates[0].Rank, pageResp.Candidates[1].Rank)
	}
	if pageResp.Candidates[0].Nonce != bestResp.Candidates[2].Nonce || pageResp.Candidates[1].Nonce != bestResp.Candidates[3].Nonce {
		t.Fatalf("pagination items mismatch: got [%s,%s], want [%s,%s]",
			pageResp.Candidates[0].Nonce, pageResp.Candidates[1].Nonce,
			bestResp.Candidates[2].Nonce, bestResp.Candidates[3].Nonce)
	}

	// Offset past end returns empty slice (not null) with accurate total.
	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+"?limit=2&offset=100", "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("past-end offset status = %d", rr.Code)
	}
	var pastEndResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &pastEndResp); err != nil {
		t.Fatalf("unmarshal past-end: %v", err)
	}
	if pastEndResp.Total != 6 || pastEndResp.Candidates == nil || len(pastEndResp.Candidates) != 0 {
		t.Fatalf("unexpected past-end response: %+v", pastEndResp)
	}

	// 6. Case-insensitive hex substring filtering on block_id_display.
	targetSub := strings.ToUpper(items[2].displayHex[8:20])
	rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+"?q="+targetSub, "", "198.51.100.10", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("q filter status = %d: %s", rr.Code, rr.Body.String())
	}
	var filterResp candidatesResp
	if err := json.Unmarshal(rr.Body.Bytes(), &filterResp); err != nil {
		t.Fatalf("unmarshal q filter: %v", err)
	}
	if filterResp.Q != strings.ToLower(targetSub) || filterResp.Total < 1 || len(filterResp.Candidates) < 1 {
		t.Fatalf("expected match for %q, got %+v", targetSub, filterResp)
	}
	foundTarget := false
	for _, c := range filterResp.Candidates {
		if !strings.Contains(c.BlockIDDisplay, strings.ToLower(targetSub)) {
			t.Fatalf("filtered candidate %s does not contain %s", c.BlockIDDisplay, strings.ToLower(targetSub))
		}
		if c.Nonce == strconv.FormatUint(items[2].nonce, 10) {
			foundTarget = true
		}
	}
	if !foundTarget {
		t.Fatalf("expected nonce %d in filtered results", items[2].nonce)
	}

	// 7. Invalid query parameters -> 400 Bad Request.
	invalidQueries := []string{
		"?limit=0",
		"?limit=101",
		"?limit=-5",
		"?limit=abc",
		"?limit=",
		"?offset=-1",
		"?offset=100001",
		"?offset=xyz",
		"?sort=unknown",
		"?sort=",
		"?q=zzzz",
		"?q=",
		"?q=" + strings.Repeat("a", 65),
		"?foo=bar",
		"?limit=10&limit=20",
	}
	for _, qs := range invalidQueries {
		rr = doGenesisReq(t, mux, http.MethodGet, genesisCandidatesPath+qs, "", "198.51.100.10", "", nil)
		if rr.Code != http.StatusBadRequest {
			t.Errorf("invalid query %q status = %d, want 400 (body=%s)", qs, rr.Code, rr.Body.String())
		}
	}
}

func TestGenesisGrindStatelessRandomNonceShares(t *testing.T) {
	store, _, mux, now, job := newTestGenesisHarness(t, makeEasyShareTarget(0xff), newGenesisRateLimiter(1000, 1000, 1000, 1000))
	acctA := "11111111-1111-1111-1111-111111111111"
	acctB := "22222222-2222-2222-2222-222222222222"

	// 1. Submit arbitrary 64-bit nonces with NO assignment_id at all.
	rr := doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctA, "198.51.100.50", "", map[string]any{
		"hashes_delta": 5000000,
		"shares": []map[string]any{
			{"nonce": "18446744073709551610"},
			{"nonce": "9223372036854775807"},
		},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("stateless submit status = %d: %s", rr.Code, rr.Body.String())
	}
	var resp struct {
		Accepted      int   `json:"accepted"`
		Rejected      int   `json:"rejected"`
		AccountShares int64 `json:"account_shares"`
		AccountHashes int64 `json:"account_hashes"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal stateless resp: %v", err)
	}
	if resp.Accepted != 2 || resp.Rejected != 0 || resp.AccountShares != 2 || resp.AccountHashes != 5000000 {
		t.Fatalf("stateless resp = %+v, want accepted=2 rejected=0 shares=2 hashes=5000000", resp)
	}

	// 2. Duplicate nonce from another account is rejected; fresh nonce is accepted; hashes_delta accumulates.
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctB, "198.51.100.51", "", map[string]any{
		"hashes_delta": 2500000,
		"shares": []map[string]any{
			{"nonce": "18446744073709551610"},
			{"nonce": "1234567890123456789"},
		},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("stateless submit acctB status = %d: %s", rr.Code, rr.Body.String())
	}
	resp = struct {
		Accepted      int   `json:"accepted"`
		Rejected      int   `json:"rejected"`
		AccountShares int64 `json:"account_shares"`
		AccountHashes int64 `json:"account_hashes"`
	}{}
	if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal acctB resp: %v", err)
	}
	if resp.Accepted != 1 || resp.Rejected != 1 || resp.AccountShares != 1 || resp.AccountHashes != 2500000 {
		t.Fatalf("acctB resp = %+v, want accepted=1 rejected=1 shares=1 hashes=2500000", resp)
	}

	// 3. Verify leaderboard totals include stateless hashes and shares.
	lb, err := store.GetLeaderboard(context.Background(), job.ID, 10)
	if err != nil {
		t.Fatalf("GetLeaderboard: %v", err)
	}
	if lb.TotalShares != 3 || lb.TotalHashes != 7500000 || lb.ContributorCount != 2 {
		t.Fatalf("leaderboard totals = (shares=%d hashes=%d contributors=%d), want (3, 7500000, 2)", lb.TotalShares, lb.TotalHashes, lb.ContributorCount)
	}

	// 4. Advance past job deadline -> stateless submit returns 410 job_closed.
	*now = job.ClosesAt.Add(time.Second)
	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acctA, "198.51.100.50", "", map[string]any{
		"hashes_delta": 1000,
		"shares":       []map[string]any{{"nonce": "42"}},
	})
	if rr.Code != http.StatusGone {
		t.Fatalf("closed job stateless submit status = %d, want 410", rr.Code)
	}
}

func TestGenesisGrindShareTargetRatchet(t *testing.T) {
	// Base target = 25 leading zero bits: BE 0000007f ff...ff.
	var baseBE [32]byte
	baseBE[3] = 0x7f
	for i := 4; i < 32; i++ {
		baseBE[i] = 0xff
	}
	baseLE := reverseBytes32(baseBE)

	// No best share -> base target unchanged.
	if got := effectiveGenesisShareTarget(baseLE, nil); got != baseLE {
		t.Fatalf("nil best target changed: got %x, want %x", got, baseLE)
	}

	// Best with 30 leading zero bits -> 30 - 10 = 20 < 25, must NOT loosen past baseTarget.
	var best30BE [32]byte
	best30BE[3] = 0x02 // 24 + 6 = 30 leading zero bits
	best30 := &genesisBestShare{BlockID: reverseBytes32(best30BE)}
	if got := effectiveGenesisShareTarget(baseLE, best30); got != baseLE {
		t.Fatalf("30-bit best loosened target: got %x, want base %x", got, baseLE)
	}

	// Best with 41 leading zero bits (matching live mainnet best 000000000061...) -> ratchets to 31 zero bits.
	var best41BE [32]byte
	best41BE[5] = 0x61 // 40 + 1 = 41 leading zero bits
	best41 := &genesisBestShare{BlockID: reverseBytes32(best41BE)}
	got31LE := effectiveGenesisShareTarget(baseLE, best41)
	got31BE := reverseBytes32(got31LE)
	// 31 leading zero bits -> BE bytes: 00 00 00 01 ff ... ff.
	if got31BE[0] != 0 || got31BE[1] != 0 || got31BE[2] != 0 || got31BE[3] != 0x01 || got31BE[4] != 0xff {
		t.Fatalf("41-bit best ratchet BE = %x, want 00000001ff...", got31BE[:8])
	}

	// A 31-bit block ID passes, a 30-bit block ID fails.
	var pass31BE, fail30BE [32]byte
	pass31BE[3] = 0x01
	fail30BE[3] = 0x02
	if compareUint256LE(reverseBytes32(pass31BE), got31LE) > 0 {
		t.Fatalf("31-bit candidate should pass 31-bit ratcheted target")
	}
	if compareUint256LE(reverseBytes32(fail30BE), got31LE) <= 0 {
		t.Fatalf("30-bit candidate should fail 31-bit ratcheted target")
	}

	// HTTP check: /job, /leaderboard, and /shares all return the ratcheted share_target_hex.
	store, _, mux, now, job := newTestGenesisHarness(t, baseLE, newGenesisRateLimiter(1000, 1000, 1000, 1000))
	acct := "33333333-3333-3333-3333-333333333333"
	if _, err := store.SubmitStatelessShares(context.Background(), job.ID, acct, []verifiedGenesisShare{
		{Nonce: 777, BlockID: reverseBytes32(best41BE)},
	}, 1000, *now); err != nil {
		t.Fatalf("seed 41-bit share: %v", err)
	}
	wantHex := hex.EncodeToString(got31LE[:])

	rr := doGenesisReq(t, mux, http.MethodGet, genesisJobPath, acct, "198.51.100.60", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("GET /job status = %d: %s", rr.Code, rr.Body.String())
	}
	var jobResp struct {
		Job struct {
			ShareTargetHex string `json:"share_target_hex"`
		} `json:"job"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &jobResp)
	if jobResp.Job.ShareTargetHex != wantHex {
		t.Fatalf("GET /job share_target_hex = %q, want %q", jobResp.Job.ShareTargetHex, wantHex)
	}

	rr = doGenesisReq(t, mux, http.MethodGet, genesisLeaderboardPath, "", "198.51.100.60", "", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("GET /leaderboard status = %d: %s", rr.Code, rr.Body.String())
	}
	var lbResp struct {
		Job struct {
			ShareTargetHex string `json:"share_target_hex"`
		} `json:"job"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &lbResp)
	if lbResp.Job.ShareTargetHex != wantHex {
		t.Fatalf("GET /leaderboard share_target_hex = %q, want %q", lbResp.Job.ShareTargetHex, wantHex)
	}

	rr = doGenesisReq(t, mux, http.MethodPost, genesisSharesPath, acct, "198.51.100.60", "", map[string]any{
		"hashes_delta": 500,
		"shares":       []map[string]any{},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("POST /shares status = %d: %s", rr.Code, rr.Body.String())
	}
	var shResp struct {
		ShareTargetHex string `json:"share_target_hex"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &shResp)
	if shResp.ShareTargetHex != wantHex {
		t.Fatalf("POST /shares share_target_hex = %q, want %q", shResp.ShareTargetHex, wantHex)
	}
}
