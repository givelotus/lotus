package main

import (
	"context"
	"math/big"

	"github.com/jackc/pgx/v5"
)

// Each hour update is proportional to changed block count, not total chain or
// historical hour size. Bounds are inherited from the reconciliation suffix.
type hourDelta struct {
	blocks, priced, workKnown, payoutKnown, burnKnown, difficultyKnown int64
	work, payout, burn, difficulty, nonCoinbase                        big.Int
}

func addMetric(total *big.Int, known *int64, sign int64, value *string) {
	if value == nil {
		return
	}
	n, ok := new(big.Int).SetString(*value, 10)
	if !ok {
		panic("invalid internal economic fact")
	}
	total.Add(total, n.Mul(n, big.NewInt(sign)))
	*known += sign
}

func (d *hourDelta) add(sign, height, signedTxCount int64, fact economicFact) {
	d.blocks += sign
	if height > 0 {
		d.priced += sign
		addMetric(&d.work, &d.workKnown, sign, fact.work)
		addMetric(&d.payout, &d.payoutKnown, sign, fact.payout)
	}
	addMetric(&d.burn, &d.burnKnown, sign, fact.explicitBurn)
	addMetric(&d.difficulty, &d.difficultyKnown, sign, fact.difficultyMicros)
	d.nonCoinbase.Add(&d.nonCoinbase, big.NewInt(signedTxCount-sign))
}

func updateHours(ctx context.Context, tx pgx.Tx, slot int16, changes map[int64]*hourDelta) error {
	totals := &hourDelta{}
	for hour, d := range changes {
		totals.blocks += d.blocks
		totals.priced += d.priced
		totals.workKnown += d.workKnown
		totals.payoutKnown += d.payoutKnown
		totals.burnKnown += d.burnKnown
		totals.difficultyKnown += d.difficultyKnown
		totals.work.Add(&totals.work, &d.work)
		totals.payout.Add(&totals.payout, &d.payout)
		totals.burn.Add(&totals.burn, &d.burn)
		totals.difficulty.Add(&totals.difficulty, &d.difficulty)
		totals.nonCoinbase.Add(&totals.nonCoinbase, &d.nonCoinbase)
		// Recompute min/max height and their native timestamps from the exact
		// indexed endpoints. Timestamps need not be monotone with height.
		if _, err := tx.Exec(ctx, `
INSERT INTO lotus_stats.economic_hourly (slot,utc_hour,blocks,priced_blocks,work_known,payout_known,burn_known,difficulty_known,
    expected_work,gross_payout_atoms,explicit_burn_atoms,difficulty_micros,non_coinbase_txs,first_height,last_height,first_time,last_time)
SELECT $1,$2,COALESCE(prior.blocks,0)+$3,COALESCE(prior.priced_blocks,0)+$4,
       COALESCE(prior.work_known,0)+$5,COALESCE(prior.payout_known,0)+$6,COALESCE(prior.burn_known,0)+$7,COALESCE(prior.difficulty_known,0)+$8,
       COALESCE(prior.expected_work,0)+$9::text::numeric,COALESCE(prior.gross_payout_atoms,0)+$10::text::numeric,
       COALESCE(prior.explicit_burn_atoms,0)+$11::text::numeric,COALESCE(prior.difficulty_micros,0)+$12::text::numeric,
       COALESCE(prior.non_coinbase_txs,0)+$13::text::numeric,first.height,last.height,first.timestamp_seconds,last.timestamp_seconds
FROM (SELECT 1) AS singleton
LEFT JOIN lotus_stats.economic_hourly prior ON prior.slot=$1 AND prior.utc_hour=$2
LEFT JOIN LATERAL (SELECT height,timestamp_seconds FROM lotus_stats.blocks WHERE slot=$1 AND utc_hour=$2 ORDER BY height LIMIT 1) first ON true
LEFT JOIN LATERAL (SELECT height,timestamp_seconds FROM lotus_stats.blocks WHERE slot=$1 AND utc_hour=$2 ORDER BY height DESC LIMIT 1) last ON true
ON CONFLICT (slot,utc_hour) DO UPDATE SET blocks=EXCLUDED.blocks,priced_blocks=EXCLUDED.priced_blocks,
    work_known=EXCLUDED.work_known,payout_known=EXCLUDED.payout_known,burn_known=EXCLUDED.burn_known,difficulty_known=EXCLUDED.difficulty_known,
    expected_work=EXCLUDED.expected_work,gross_payout_atoms=EXCLUDED.gross_payout_atoms,explicit_burn_atoms=EXCLUDED.explicit_burn_atoms,
    difficulty_micros=EXCLUDED.difficulty_micros,non_coinbase_txs=EXCLUDED.non_coinbase_txs,
    first_height=EXCLUDED.first_height,last_height=EXCLUDED.last_height,first_time=EXCLUDED.first_time,last_time=EXCLUDED.last_time
`, slot, hour, d.blocks, d.priced, d.workKnown, d.payoutKnown, d.burnKnown, d.difficultyKnown, d.work.String(), d.payout.String(), d.burn.String(), d.difficulty.String(), d.nonCoinbase.String()); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM lotus_stats.economic_hourly WHERE slot=$1 AND utc_hour=$2 AND blocks=0", slot, hour); err != nil {
			return err
		}
	}
	d := totals
	_, err := tx.Exec(ctx, `
INSERT INTO lotus_stats.economic_totals (slot,blocks,priced_blocks,work_known,payout_known,burn_known,difficulty_known,expected_work,gross_payout_atoms,explicit_burn_atoms,difficulty_micros,non_coinbase_txs)
SELECT $1,COALESCE(prior.blocks,0)+$2,COALESCE(prior.priced_blocks,0)+$3,COALESCE(prior.work_known,0)+$4,
       COALESCE(prior.payout_known,0)+$5,COALESCE(prior.burn_known,0)+$6,COALESCE(prior.difficulty_known,0)+$7,
       COALESCE(prior.expected_work,0)+$8::text::numeric,COALESCE(prior.gross_payout_atoms,0)+$9::text::numeric,
       COALESCE(prior.explicit_burn_atoms,0)+$10::text::numeric,COALESCE(prior.difficulty_micros,0)+$11::text::numeric,
       COALESCE(prior.non_coinbase_txs,0)+$12::text::numeric
FROM (SELECT 1) AS singleton LEFT JOIN lotus_stats.economic_totals prior ON prior.slot=$1
ON CONFLICT(slot) DO UPDATE SET blocks=EXCLUDED.blocks,priced_blocks=EXCLUDED.priced_blocks,work_known=EXCLUDED.work_known,
    payout_known=EXCLUDED.payout_known,burn_known=EXCLUDED.burn_known,difficulty_known=EXCLUDED.difficulty_known,expected_work=EXCLUDED.expected_work,
    gross_payout_atoms=EXCLUDED.gross_payout_atoms,explicit_burn_atoms=EXCLUDED.explicit_burn_atoms,difficulty_micros=EXCLUDED.difficulty_micros,
    non_coinbase_txs=EXCLUDED.non_coinbase_txs
`, slot, d.blocks, d.priced, d.workKnown, d.payoutKnown, d.burnKnown, d.difficultyKnown, d.work.String(), d.payout.String(), d.burn.String(), d.difficulty.String(), d.nonCoinbase.String())
	return err
}
