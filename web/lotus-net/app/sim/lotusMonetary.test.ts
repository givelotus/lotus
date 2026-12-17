import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOTUS_CONSENSUS,
  bigintIsqrt,
  createLotusMonetaryState,
  exactBootstrapAdvance,
  exactMovingTail,
  p05FeeBurnPerBlockXpi,
  stepLotusMonetaryMonth,
} from './lotusMonetary.ts';

describe('lotusMonetary (accepted P05/P06 consensus schedule)', () => {
  it('matches accepted constants: 42T reserve, k_boot=22 (~11.06yr half-life), T_g=2.4M, k_ref=19 (~2yr)', () => {
    assert.equal(LOTUS_CONSENSUS.RESERVE_0_XPI, 42_000_000_000_000);
    assert.equal(LOTUS_CONSENSUS.K_BOOT, 22);
    assert.ok(
      LOTUS_CONSENSUS.BOOT_HALF_LIFE_YEARS > 11.0 && LOTUS_CONSENSUS.BOOT_HALF_LIFE_YEARS < 11.1,
      `expected ~11.06 yr half-life, got ${LOTUS_CONSENSUS.BOOT_HALF_LIFE_YEARS}`,
    );
    assert.equal(LOTUS_CONSENSUS.T_G_XPI, 2_400_000);
    assert.equal(LOTUS_CONSENSUS.K_REF, 19);
    assert.ok(
      LOTUS_CONSENSUS.REF_WINDOW_YEARS > 1.98 && LOTUS_CONSENSUS.REF_WINDOW_YEARS < 2.01,
      `expected ~1.994 yr ref window, got ${LOTUS_CONSENSUS.REF_WINDOW_YEARS}`,
    );
  });

  it('float64 monthly bootstrap matches exact BigInt per-block recurrence within 1e-6 over 1 year', () => {
    const reserveAtoms = BigInt(LOTUS_CONSENSUS.RESERVE_0_XPI) * BigInt(LOTUS_CONSENSUS.ATOMS_PER_XPI);
    // Account for the initial day-0 bootstrap float already drawn from the reserve in createLotusMonetaryState.
    const day0 = exactBootstrapAdvance(
      reserveAtoms,
      LOTUS_CONSENSUS.K_BOOT,
      LOTUS_CONSENSUS.BLOCKS_PER_DAY,
    );
    const exact1Yr = exactBootstrapAdvance(
      day0.reserveAtoms,
      LOTUS_CONSENSUS.K_BOOT,
      LOTUS_CONSENSUS.BLOCKS_PER_YEAR,
    );
    const exactIssuedXpi = Number(exact1Yr.issuedAtoms) / LOTUS_CONSENSUS.ATOMS_PER_XPI;

    let state = createLotusMonetaryState();
    let floatIssuedXpi = 0;
    for (let m = 0; m < 12; m += 1) {
      const res = stepLotusMonetaryMonth(state, { workMultiple: 1 });
      floatIssuedXpi += res.bootstrapIssuedXpi;
      state = res.state;
    }

    const relDiff = Math.abs(floatIssuedXpi - exactIssuedXpi) / exactIssuedXpi;
    assert.ok(relDiff < 1e-6, `bootstrap float vs exact diff too large: ${relDiff}`);
  });

  it('moving-reference tail pays T_g at ANY steady work level (1x, 100x, 10,000x)', () => {
    for (const workMult of [1, 100, 10_000]) {
      const state = createLotusMonetaryState({ initialWorkMultiple: workMult });
      const res = stepLotusMonetaryMonth(state, { workMultiple: workMult });
      assert.ok(
        Math.abs(res.state.tailPerBlockXpi - LOTUS_CONSENSUS.T_G_XPI) < 1e-6,
        `expected steady tail = T_g at ${workMult}x work, got ${res.state.tailPerBlockXpi}`,
      );
    }

    // Exact integer check: isqrt(T_g^2 * W // A) == T_g when W == A
    const tgAtoms = BigInt(LOTUS_CONSENSUS.T_G_XPI) * BigInt(LOTUS_CONSENSUS.ATOMS_PER_XPI);
    assert.equal(exactMovingTail(tgAtoms, 123456789n, 123456789n), tgAtoms);
    assert.equal(exactMovingTail(tgAtoms, 400n, 100n), tgAtoms * 2n);
    assert.equal(bigintIsqrt(0n), 0n);
    assert.equal(bigintIsqrt(1n), 1n);
  });

  it('moving-reference tail responds transiently to a work jump and relaxes back to T_g over ~2 years', () => {
    let state = createLotusMonetaryState({ initialWorkMultiple: 1 });
    // Jump work 16x; tail should surge above T_g immediately, then relax back toward T_g
    const m1 = stepLotusMonetaryMonth(state, { workMultiple: 16 });
    assert.ok(
      m1.state.tailPerBlockXpi > LOTUS_CONSENSUS.T_G_XPI * 3.0,
      `expected transient tail surge on 16x work jump, got ${m1.state.tailPerBlockXpi}`,
    );
    state = m1.state;
    for (let m = 0; m < 120; m += 1) {
      state = stepLotusMonetaryMonth(state, { workMultiple: 16 }).state;
    }
    const relErr = Math.abs(state.tailPerBlockXpi - LOTUS_CONSENSUS.T_G_XPI) / LOTUS_CONSENSUS.T_G_XPI;
    assert.ok(relErr < 0.01, `expected tail to relax back to T_g after 10y, relErr=${relErr}`);
  });

  it('P05 fee burn stays <5% of gross issuance near tipping and <1% of tail at maturity', () => {
    // Near tipping: ~5 years in, 500k tx/day, 10x work
    const tipState = createLotusMonetaryState({ initialChainMonths: 60, initialWorkMultiple: 10 });
    const tipStep = stepLotusMonetaryMonth(tipState, { workMultiple: 10, txPerDay: 500_000 });
    assert.ok(
      tipStep.burnShareOfGrossPct < 5,
      `expected burn <5% of gross issuance near tipping, got ${tipStep.burnShareOfGrossPct}%`,
    );

    // At maturity: 40 years in, 50M tx/day, 1000x work
    const matState = createLotusMonetaryState({ initialChainMonths: 480, initialWorkMultiple: 1000 });
    const matStep = stepLotusMonetaryMonth(matState, { workMultiple: 1000, txPerDay: 50_000_000 });
    const burnShareOfTailPct = (matStep.feeBurnXpi / matStep.tailIssuedXpi) * 100;
    assert.ok(
      burnShareOfTailPct < 1,
      `expected burn <1% of tail at maturity, got ${burnShareOfTailPct}%`,
    );
    assert.equal(p05FeeBurnPerBlockXpi(0, 10_000_000, 1), 0);
  });

  it('bootstrap reserve conserves total bootstrap issuance <= R_0 and approaches R_0 asymptotically', () => {
    let state = createLotusMonetaryState();
    for (let m = 0; m < 12 * 100; m += 1) {
      state = stepLotusMonetaryMonth(state, { workMultiple: 1 }).state;
    }
    // After 100 years (~9 half-lives), >99.5% of R_0 issued, and reserve + cumulativeBootstrap === R_0 exactly
    const conserved = state.reserveXpi + state.cumulativeBootstrapXpi;
    assert.ok(
      Math.abs(conserved - LOTUS_CONSENSUS.RESERVE_0_XPI) / LOTUS_CONSENSUS.RESERVE_0_XPI < 1e-9,
      'bootstrap reserve + cumulativeBootstrap must conserve R_0 exactly',
    );
    assert.ok(state.reserveXpi < LOTUS_CONSENSUS.RESERVE_0_XPI * 0.005);
  });
});
