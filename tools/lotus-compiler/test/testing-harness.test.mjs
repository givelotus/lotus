import test from 'node:test';
import assert from 'node:assert/strict';
import { compileContract } from '../dist/generic.js';
import { hex } from '../dist/compiler.js';
import {
  assetOutputToVmOutput,
  MockChain,
  TestWallet,
  computeBudgetReport,
  expectReject,
  expectSuccess,
  formatBudgetReport,
} from '../dist/testing.js';
import { recoverOutputState, stateHash, vmNumber } from '../dist/vm.js';

// Two-phase stateful contract (mirrors ChessGame's IMPCD Catch #1 & #2 lifecycle!)
const ESCROW_GAME_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";

state inline MatchState {
  counter: Int,
  bob_pk: PublicKey,
  bob_payout: BranchRoot,
}

function state_tpl(pot: Int, next_state: StateRoot, self_root: BranchRoot): Bytes(8192) {
  return cat(
    cat(
      cat(cat(num2bin(21, 1), num2bin(pot, 8)), num2bin(1, 1)),
      cat(cat(num2bin(1, 2), num2bin(0, 2)), cat(num2bin(1, 1), num2bin(1, 1)))
    ),
    cat(
      bytes32(next_state),
      cat(cat(num2bin(0, 2), bytes32(self_root)), cat(num2bin(1, 1), cat(num2bin(1, 1), num2bin(0, 1))))
    )
  );
}

contract EscrowMatch<
  alice_pk: PublicKey,
  alice_payout: BranchRoot,
  stake: Int,
  timeout_blocks: Int,
  zero32: StateRoot
> {
  function cancel(alice_sig: Signature) {
    require(this.coin.state_root == zero32);
    require(checksig(alice_sig, alice_pk));
    require(tx.outputs[0].value >= stake);
    require(tx.outputs[0].requires_branch(alice_payout));
  }

  function join(bob_pk: PublicKey, bob_payout: BranchRoot, bob_sig: Signature) {
    require(this.coin.state_root == zero32);
    require(bob_pk != alice_pk);
    require(checksig(bob_sig, bob_pk));
    pot = stake + stake;
    require(enforce_output(state_tpl(pot, MatchState.hash(0, bob_pk, bob_payout), this.root), pot));
  }

  function step(sig: Signature, counter: Int, bob_pk: PublicKey, bob_payout: BranchRoot) {
    require(MatchState.verify(counter, bob_pk, bob_payout));
    if counter % 2 == 0 {
      require(checksig(sig, alice_pk));
    } else {
      require(checksig(sig, bob_pk));
    }
    pot = stake + stake;
    require(enforce_output(state_tpl(pot, MatchState.hash(counter + 1, bob_pk, bob_payout), this.root), pot));
  }

  function claim_timeout(sig: Signature, counter: Int, bob_pk: PublicKey, bob_payout: BranchRoot) {
    require(MatchState.verify(counter, bob_pk, bob_payout));
    require(check_sequence(1, timeout_blocks));
    pot = stake + stake;
    if counter % 2 == 0 {
      require(checksig(sig, bob_pk));
      require(tx.outputs[0].value >= pot);
      require(tx.outputs[0].exclusive_branch(bob_payout));
    } else {
      require(checksig(sig, alice_pk));
      require(tx.outputs[0].value >= pot);
      require(tx.outputs[0].exclusive_branch(alice_payout));
    }
  }
}
`;

test('MockChain + TestWallet full two-phase stateful lifecycle, timeout, sourceMap, and budget report', () => {
  const chain = new MockChain({ height: 500 });
  const alice = TestWallet.fromSeed('alice');
  const bob = TestWallet.fromSeed('bob');
  const stake = 100_000n;
  const timeoutBlocks = 10n;

  chain.fund(alice, 1_000_000n);
  chain.fund(bob, 1_000_000n);
  assert.equal(chain.balanceOf(alice), 1_000_000n);
  assert.equal(chain.balanceOf(bob), 1_000_000n);

  const artifact = compileContract(
    ESCROW_GAME_SOURCE,
    {
      contract: 'EscrowMatch',
      bindings: {
        EscrowMatch: {
          alice_pk: alice.publicKeyHex,
          alice_payout: alice.payoutRoot,
          stake,
          timeout_blocks: timeoutBlocks,
          zero32: '00'.repeat(32),
        },
      },
    },
    'EscrowMatch.lotus',
  );

  // Budget report check
  const budget = computeBudgetReport(artifact);
  assert.equal(budget.allWithinLimits, true);
  assert.equal(budget.methods.length, 4);
  const formatted = formatBudgetReport(artifact);
  assert.match(formatted, /Budget Report: EscrowMatch/);
  assert.match(formatted, /bytes: \d+\/10000/);
  assert.match(formatted, /opcodes: \d+\/4096/);
  assert.match(formatted, /staticCu: \d+\/1000000/);

  // Phase 1: Alice funds stateless contract UTXO
  const createRes = expectSuccess(
    chain.send(alice, [
      {
        flags: 0,
        value: stake,
        branches: [artifact.policy.root],
        paths: [[0]],
      },
    ]),
    'Phase 1 creation',
  );
  const phase1Utxo = createRes.createdUtxos[0];
  assert.equal(phase1Utxo.output.value, stake);

  // Snapshot before join to also test cancel() path
  const snapBeforeJoin = chain.snapshot();

  // Negative test: Alice cannot directly create a HAS_STATE output without ENFORCEOUTPUT
  expectReject(
    () =>
      chain.send(alice, [
        {
          flags: 4,
          value: stake,
          stateRoot: hex(stateHash([vmNumber(0n), bob.publicKey, bob.payoutRootBytes])),
          branches: [artifact.policy.root],
          paths: [[0]],
        },
      ]),
    /state-output-unauthorized/,
  );

  // Test cancel() on Phase 1 UTXO
  expectSuccess(
    chain.call({
      artifact,
      method: 'cancel',
      utxo: phase1Utxo,
      args: { alice_sig: null },
      outputs: [alice.output(stake)],
      payer: alice,
      signers: { alice_sig: alice },
    }),
    'cancel Phase 1',
  );

  // Restore to before cancel and proceed with Phase 2 join!
  chain.restore(snapBeforeJoin);

  const bobFundingUtxo = chain.utxosOf(bob)[0];
  const initialStateRoot = hex(stateHash([vmNumber(0n), bob.publicKey, bob.payoutRootBytes]));
  const joinRes = expectSuccess(
    chain.call({
      artifact,
      method: 'join',
      utxo: phase1Utxo,
      args: {
        bob_pk: bob.publicKey,
        bob_payout: bob.payoutRootBytes,
        bob_sig: null,
      },
      outputs: [
        {
          flags: 4,
          value: stake * 2n,
          stateRoot: initialStateRoot,
          branches: [artifact.policy.root],
          paths: [[0]],
        },
      ],
      payer: bob,
      signers: { bob_sig: bob },
    }),
    'Phase 2 join (co-funded by Bob)',
  );
  const activeUtxo = joinRes.createdUtxos[0];
  assert.equal(activeUtxo.output.flags, 4);
  assert.equal(activeUtxo.output.value, stake * 2n);

  // Trustless generic state recovery from prevTx (`joinRes.wire`) + artifact (no app-specific decoder!)
  const recoveredJoin = recoverOutputState(
    artifact,
    joinRes.wire,
    chain.chainId,
    [assetOutputToVmOutput(phase1Utxo.output), assetOutputToVmOutput(bobFundingUtxo.output)],
    0,
  );
  assert.equal(recoveredJoin.kind, 'recovered');
  assert.equal(recoveredJoin.stateName, 'MatchState');
  assert.equal(recoveredJoin.stateRoot, initialStateRoot);
  assert.equal(recoveredJoin.fields.counter, 0n);
  assert.equal(recoveredJoin.state.counter, 0n);
  assert.equal(hex(recoveredJoin.fields.bob_pk), bob.publicKeyHex);
  assert.equal(hex(recoveredJoin.fields.bob_payout), bob.payoutRoot);
  assert.equal(recoveredJoin.authorizedBy.length, 1);
  assert.equal(recoveredJoin.authorizedBy[0].inputIndex, 0);

  // Adversarial test: Bob cannot step on Alice's turn (counter == 0) — check sourceMap mapping!
  const nextStateRoot1 = hex(stateHash([vmNumber(1n), bob.publicKey, bob.payoutRootBytes]));
  const wrongTurnRej = expectReject(
    chain.call({
      artifact,
      method: 'step',
      utxo: activeUtxo,
      args: {
        sig: null,
        counter: 0n,
        bob_pk: bob.publicKey,
        bob_payout: bob.payoutRootBytes,
      },
      outputs: [
        {
          flags: 4,
          value: stake * 2n,
          stateRoot: nextStateRoot1,
          branches: [artifact.policy.root],
          paths: [[0]],
        },
      ],
      payer: bob,
      signers: { sig: bob },
    }),
    /EscrowMatch\.step \(EscrowMatch\.lotus:\d+:\d+/,
  );
  assert.ok(wrongTurnRej.sourceLocation, 'expected sourceMap resolution on rejection');
  assert.equal(wrongTurnRej.sourceLocation.contract, 'EscrowMatch');
  assert.equal(wrongTurnRej.sourceLocation.method, 'step');
  assert.ok(wrongTurnRej.sourceLocation.line >= 45, 'line should point inside step()');

  // Alice plays step 0 -> counter becomes 1 (co-funded fee by Alice so pot stays 2 * stake)
  const aliceFundingUtxo = chain.utxosOf(alice)[0];
  const step1Res = expectSuccess(
    chain.call({
      artifact,
      method: 'step',
      utxo: activeUtxo,
      args: {
        sig: null,
        counter: 0n,
        bob_pk: bob.publicKey,
        bob_payout: bob.payoutRootBytes,
      },
      outputs: [
        {
          flags: 4,
          value: stake * 2n,
          stateRoot: nextStateRoot1,
          branches: [artifact.policy.root],
          paths: [[0]],
        },
      ],
      payer: alice,
      signers: { sig: alice },
    }),
    'Alice step 0',
  );
  const step1Utxo = step1Res.createdUtxos[0];

  // Trustless generic state recovery from step1Res.wire verifies counter incremented to 1!
  const recoveredStep1 = recoverOutputState(
    artifact,
    step1Res.wire,
    chain.chainId,
    [assetOutputToVmOutput(activeUtxo.output), assetOutputToVmOutput(aliceFundingUtxo.output)],
    0,
  );
  assert.equal(recoveredStep1.kind, 'recovered');
  assert.equal(recoveredStep1.stateRoot, nextStateRoot1);
  assert.equal(recoveredStep1.fields.counter, 1n);
  assert.equal(hex(recoveredStep1.fields.bob_pk), bob.publicKeyHex);
  assert.equal(hex(recoveredStep1.fields.bob_payout), bob.payoutRoot);

  // Timeout before 10 blocks must fail relative height lock
  chain.advanceBlocks(9);
  expectReject(
    chain.call({
      artifact,
      method: 'claim_timeout',
      utxo: step1Utxo,
      sequence: Number(timeoutBlocks),
      args: {
        sig: null,
        counter: 1n,
        bob_pk: bob.publicKey,
        bob_payout: bob.payoutRootBytes,
      },
      outputs: [alice.output(stake * 2n)],
      payer: alice,
      signers: { sig: alice },
    }),
    /relative height lock/,
  );

  // Advance 1 more block (total 10) -> Alice (waiting player since counter==1 is Bob's turn) sweeps pot!
  chain.advanceBlocks(1);
  const aliceBefore = chain.balanceOf(alice);
  const sweepRes = expectSuccess(
    chain.call({
      artifact,
      method: 'claim_timeout',
      utxo: step1Utxo,
      sequence: Number(timeoutBlocks),
      args: {
        sig: null,
        counter: 1n,
        bob_pk: bob.publicKey,
        bob_payout: bob.payoutRootBytes,
      },
      outputs: [alice.output(stake * 2n)],
      payer: alice,
      signers: { sig: alice },
    }),
    'Alice claims timeout after 10 blocks',
  );
  assert.equal(chain.balanceOf(alice), aliceBefore + stake * 2n - sweepRes.feeAtoms);
});

const MERGED_STATE_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";

state inline PoolState {
  total: Int,
  tag: Bytes32,
}

function pool_tpl(val: Int, st: StateRoot, root: BranchRoot): Bytes(8192) {
  return cat(
    cat(
      cat(cat(num2bin(21, 1), num2bin(val, 8)), num2bin(1, 1)),
      cat(cat(num2bin(1, 2), num2bin(0, 2)), cat(num2bin(1, 1), num2bin(1, 1)))
    ),
    cat(
      bytes32(st),
      cat(cat(num2bin(0, 2), bytes32(root)), cat(num2bin(1, 1), cat(num2bin(1, 1), num2bin(0, 1))))
    )
  );
}

contract PoolShard<owner: PublicKey> {
  // Primary merger computes STATEHASH(my_total + other_total, tag) and authorizes output 0
  function merge_primary(sig: Signature, my_total: Int, other_total: Int, tag: Bytes32, out_val: Int) {
    require(PoolState.verify(my_total, tag));
    require(checksig(sig, owner));
    require(enforce_output(pool_tpl(out_val, PoolState.hash(my_total + other_total, tag), this.root), 0));
  }

  // Secondary shard authorizes output 0 with the merged root directly (no STATEHASH in this input)
  function merge_secondary(sig: Signature, my_total: Int, tag: Bytes32, merged_root: StateRoot, out_val: Int) {
    require(this.input_index >= 1);
    require(PoolState.verify(my_total, tag));
    require(checksig(sig, owner));
    require(enforce_output(pool_tpl(out_val, merged_root, this.root), 0));
  }

  // Cooperative opaque fast-path (like coop_move): authorizes raw new_state_root without STATEHASH
  function opaque_update(sig: Signature, old_total: Int, tag: Bytes32, new_root: StateRoot, out_val: Int) {
    require(PoolState.verify(old_total, tag));
    require(checksig(sig, owner));
    require(enforce_output(pool_tpl(out_val, new_root, this.root), 0));
  }
}
`;

test('recoverOutputState handles multi-input merged state and opaque_root cooperative updates', () => {
  const chain = new MockChain({ height: 200 });
  const owner = TestWallet.fromSeed('pool-owner');
  chain.fund(owner, 1_000_000n);

  const artifact = compileContract(
    MERGED_STATE_SOURCE,
    { contract: 'PoolShard', bindings: { PoolShard: { owner: owner.publicKeyHex } } },
    'PoolShard.lotus',
  );

  const tag = new Uint8Array(32).fill(0xab);
  const stateA = hex(stateHash([vmNumber(300n), tag]));
  const stateB = hex(stateHash([vmNumber(700n), tag]));
  const mergedState = hex(stateHash([vmNumber(1000n), tag]));

  // Seed two stateful shard UTXOs directly into MockChain
  const shardA = chain.fund({
    flags: 4,
    value: 50_000n,
    stateRoot: stateA,
    branches: [artifact.policy.root],
    paths: [[0]],
  });
  const shardB = chain.fund({
    flags: 4,
    value: 50_000n,
    stateRoot: stateB,
    branches: [artifact.policy.root],
    paths: [[0]],
  });

  const snapBeforeMerge = chain.snapshot();

  // Merge shardA (input 0, merge_primary) + shardB (input 1, merge_secondary) -> output 0 (total=1000)
  const feeUtxo = chain.utxosOf(owner)[0];
  const mergeRes = expectSuccess(
    chain.call({
      artifact,
      method: 'merge_primary',
      utxo: shardA,
      args: { sig: null, my_total: 300n, other_total: 700n, tag, out_val: 100_000n },
      otherInputs: [
        {
          kind: 'spend',
          prevTxid: shardB.txid,
          prevIndex: shardB.vout,
          sequence: 0xffffffff,
          coin: shardB.output,
          pathIndex: 0,
          witnesses: [
            {
              artifact,
              methodName: 'merge_secondary',
              args: {
                sig: null,
                my_total: 700n,
                tag,
                merged_root: unhexMerged(mergedState),
                out_val: 100_000n,
              },
            },
          ],
        },
      ],
      outputs: [
        {
          flags: 4,
          value: 100_000n,
          stateRoot: mergedState,
          branches: [artifact.policy.root],
          paths: [[0]],
        },
      ],
      payer: owner,
      signers: [owner],
    }),
    'multi-input merged state transaction',
  );

  const recoveredMerge = recoverOutputState(
    artifact,
    mergeRes.wire,
    chain.chainId,
    [
      assetOutputToVmOutput(shardA.output),
      assetOutputToVmOutput(shardB.output),
      assetOutputToVmOutput(feeUtxo.output),
    ],
    0,
  );
  assert.equal(recoveredMerge.kind, 'recovered');
  assert.equal(recoveredMerge.stateName, 'PoolState');
  assert.equal(recoveredMerge.stateRoot, mergedState);
  assert.equal(recoveredMerge.fields.total, 1000n);
  assert.equal(recoveredMerge.authorizedBy.length, 2);
  assert.deepEqual(
    recoveredMerge.authorizedBy.map((a) => a.inputIndex),
    [0, 1],
  );

  // Restore and test opaque_root (e.g. 2-of-2 coop_move passing raw 32-byte root without STATEHASH)
  chain.restore(snapBeforeMerge);
  const opaqueRoot = new Uint8Array(32).fill(0xcd);
  const feeUtxo2 = chain.utxosOf(owner)[0];
  const opaqueRes = expectSuccess(
    chain.call({
      artifact,
      method: 'opaque_update',
      utxo: shardA,
      args: { sig: null, old_total: 300n, tag, new_root: opaqueRoot, out_val: 50_000n },
      outputs: [
        {
          flags: 4,
          value: 50_000n,
          stateRoot: hex(opaqueRoot),
          branches: [artifact.policy.root],
          paths: [[0]],
        },
      ],
      payer: owner,
      signers: [owner],
    }),
    'opaque_update transaction',
  );

  const recoveredOpaque = recoverOutputState(
    artifact,
    opaqueRes.wire,
    chain.chainId,
    [assetOutputToVmOutput(shardA.output), assetOutputToVmOutput(feeUtxo2.output)],
    0,
  );
  assert.equal(recoveredOpaque.kind, 'opaque_root');
  assert.equal(recoveredOpaque.stateRoot, hex(opaqueRoot));
  assert.equal(recoveredOpaque.authorizedBy.length, 1);
  assert.equal(recoveredOpaque.authorizedBy[0].inputIndex, 0);
});

function unhexMerged(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
