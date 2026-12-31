package main

import (
	"context"
	"errors"
	"log"
	"slices"
	"time"
)

const blockBudget = 512

// An economic batch adds several native reads per block. Bound it separately
// from cheap block summaries so the ingestion deadline is meaningful.
const economicBlockBudget = 32

// Supply facts are optional to a publication: slow ones must not hold it up.
const supplyReadTime = 3 * time.Second

func reconcile(ctx context.Context, db store, upstream source) error {
	old, retained, err := db.retained(ctx)
	if err != nil {
		return err
	}
	if old.rebuildPhase == "clearing" {
		return db.clearInactive(ctx, old.attempt)
	}
	p, err := upstream.prepare(ctx, old, retained)
	reason := "source_unavailable"
	switch {
	case err == nil:
		err = db.publish(ctx, old, p)
		if err == nil {
			if old.retiredPending {
				// Use a separate guarded transaction so a cleanup error
				// cannot roll back the successfully published revision.
				return db.clearInactive(ctx, old.attempt+1)
			}
			return nil
		}
		if errors.Is(err, errOtherWriter) {
			return err
		}
		reason = "storage_error"
	case errors.Is(err, errIdentity):
		reason = "identity_mismatch"
	case errors.Is(err, errStalePin):
		reason = "source_pin_changed"
	case errors.Is(err, errBudget):
		return db.resetStaging(ctx, old)
	}
	// A source read can use all of its budget. Reporting the last revision as
	// stale still gets its own short deadline.
	reportCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	return errors.Join(err, db.markStale(reportCtx, old, reason))
}

func (s source) prepare(ctx context.Context, old state, retained map[int64]block) (plan, error) {
	at := time.Now().UTC()
	obs, err := s.open(ctx)
	if err != nil {
		return plan{}, err
	}
	if old.economicVersion > 0 && !obs.economic {
		return plan{}, errors.New("economic source capabilities unavailable")
	}
	if old.rebuildPhase == "idle" && old.revision > 0 && old.economicVersion == 0 && obs.economic {
		return plan{}, errBudget // Build the upgraded facts in the inactive slot.
	}
	if old.rebuildPhase == "building" && old.stagedHeight >= 0 && (old.stagedEconomicVersion > 0) != obs.economic {
		return plan{}, errBudget // Never combine daily-only and economic staging batches.
	}
	ancestor, knownHash, err := s.commonAncestor(ctx, obs, old, retained)
	if err != nil {
		return plan{}, err
	}
	_, workHeight, _ := old.workPosition()
	target := obs.height
	budget := int64(blockBudget)
	if obs.economic {
		budget = economicBlockBudget
	}
	if target-ancestor > budget {
		if ancestor != workHeight {
			return plan{}, errBudget
		}
		target = ancestor + budget
	}
	suffix, err := s.suffix(ctx, obs, target, ancestor, knownHash)
	if err != nil {
		return plan{}, err
	}
	if len(suffix) == 0 && (target != obs.height || knownHash != obs.snapshot.Tip) {
		return plan{}, errors.New("source tip disagrees with the common ancestor")
	}
	var facts map[int64]economicFact
	var supply []supplyFact
	if obs.economic {
		facts, err = s.collectEconomic(ctx, obs, suffix)
		if err != nil {
			return plan{}, err
		}
		ascending := slices.Clone(suffix)
		slices.Reverse(ascending)
		supplyCtx, cancel := context.WithTimeout(ctx, supplyReadTime)
		supply, err = s.collectSupply(supplyCtx, obs, ascending)
		cancel()
		if err != nil {
			log.Printf("%v; the blocks are published without them for now", err)
		}
	}
	// Recheck the exact pin at its tip, including when all fetched pages were
	// historical or when the tip was a duplicate observation.
	if _, _, err := s.page(ctx, obs, obs.height, 1); err != nil {
		return plan{}, err
	}
	if obs.economic {
		latest, err := s.open(ctx)
		if err != nil {
			return plan{}, err
		}
		if latest != obs {
			return plan{}, errStalePin
		}
	}
	return plan{ancestor: ancestor, suffix: suffix, source: obs, economic: facts, supply: supply,
		observed: at, validated: time.Now().UTC()}, nil
}

func (s source) commonAncestor(ctx context.Context, obs observation, old state, retained map[int64]block) (int64, string, error) {
	_, workHeight, _ := old.workPosition()
	if workHeight < 0 {
		return -1, zeroHash, nil
	}
	top := min(obs.height, workHeight)
	bottom := max(0, workHeight-blockBudget)
	previousParent := ""
	for size := 1; top >= bottom; size = pageSize {
		n := int(min(int64(size), top-bottom+1))
		blocks, _, err := s.page(ctx, obs, top, n)
		if err != nil {
			return 0, "", err
		}
		if previousParent != "" && blocks[0].hash != previousParent {
			return 0, "", errors.New("source ancestry breaks between ancestor pages")
		}
		for _, b := range blocks {
			if local := retained[b.height]; local.hash == b.hash {
				if local != b {
					return 0, "", errors.New("source changed facts at a retained block hash")
				}
				return b.height, b.hash, nil
			}
		}
		top -= int64(n)
		previousParent = blocks[n-1].parent
	}
	return 0, "", errBudget
}

func (s source) suffix(ctx context.Context, obs observation, top, ancestor int64, ancestorHash string) ([]block, error) {
	blocks := make([]block, 0, top-ancestor)
	for top > ancestor {
		size := int(min(int64(pageSize), top-ancestor))
		page, _, err := s.page(ctx, obs, top, size)
		if err != nil {
			return nil, err
		}
		if len(blocks) != 0 && blocks[len(blocks)-1].parent != page[0].hash {
			return nil, errors.New("source ancestry breaks between suffix pages")
		}
		blocks = append(blocks, page...)
		top -= int64(size)
	}
	if len(blocks) != 0 && blocks[len(blocks)-1].parent != ancestorHash {
		return nil, errors.New("source suffix misses common ancestor")
	}
	return blocks, nil
}
