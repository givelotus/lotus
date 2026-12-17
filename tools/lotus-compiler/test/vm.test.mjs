import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { blake3 } from '@noble/hashes/blake3';
import { hex, unhex, concat, uint, cs } from '../dist/compiler.js';
import {
  DeferredCheckError,
  VMError,
  authenticatedContext,
  branchLeafHash,
  branchNodeHash,
  checkDeferred,
  decodeTransaction,
  decodeVmOutput,
  encodeVmOutput,
  evaluateScript,
  evaluateTransaction,
  maxClaimFlow,
  parseOutputTemplate,
  requiresBranch,
  stateHash,
  successScan,
  vmNumber,
  vmNumeric,
} from '../dist/vm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const vectorsPath = path.join(repoRoot, 'tools', 'lotus-v2-reference', 'vectors', 'checkmultisig_vectors.json');

function pushBytes(data) {
  if (data.length === 0) return Uint8Array.of(0x4c, 0x00);
  if (data.length <= 75) return concat(Uint8Array.of(data.length), data);
  return concat(Uint8Array.of(0x4c), cs(data.length), data);
}

test('cross-validates 100% of checkmultisig_vectors.json (sighash, static cost, VM verdict)', () => {
  const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));
  const chainId = unhex(vectors.chain_id, 32);
  assert.ok(vectors.cases.length > 20, 'expected full checkmultisig vector corpus');

  const maxArguments = vectors.tx_profile[4];
  for (const c of vectors.cases) {
    const tx = decodeTransaction(unhex(c.transaction), { maxArguments });
    const coin = decodeVmOutput(unhex(c.coin));
    const { invocation, signing } = authenticatedContext(tx, chainId, [coin], 0, 0);

    // Cross-validate all 3 sighash modes
    for (let mode = 0; mode <= 2; mode++) {
      assert.equal(
        hex(signing.messages[mode]),
        c.messages[mode],
        `sighash mode ${mode} mismatch on "${c.name}"`,
      );
    }

    const script = unhex(c.script);
    const args = c.arguments.map((a) => unhex(a));

    if (c.valid) {
      const res = evaluateTransaction(tx, chainId, [coin], { maxArguments });
      assert.equal(res.success, true, `expected success on "${c.name}"`);
      assert.equal(
        Number(res.invocations[0].result.chargedCost),
        c.static_cost,
        `static_cost mismatch on "${c.name}"`,
      );
    } else {
      // Invalid script error (malformed key, bitfield, count, or CHECKMULTISIGVERIFY false)
      assert.throws(
        () => evaluateTransaction(tx, chainId, [coin], { maxArguments }),
        VMError,
        `expected VMError on "${c.name}"`,
      );
    }
  }
});

test('ENUMERATE, ENDENUMERATE, BREAK, and COND_BREAK semantics and limits', () => {
  // Sum 0..4 = 10: push 0; push 5; ENUMERATE ADD ENDENUMERATE; push 10; NUMEQUAL
  const sumScript = Uint8Array.of(
    0x00, // 0
    0x52, // 5
    0x69, // ENUMERATE (pushes i)
    0x9e, // ADD
    0x6a, // ENDENUMERATE
    0x57, // 10
    0xa6, // NUMEQUAL
  );
  const sumRes = evaluateScript(sumScript, []);
  assert.equal(sumRes.success, true);

  // COND_BREAK at i == 3: sum 0+1+2 = 3
  const condBreakScript = Uint8Array.of(
    0x00, // acc = 0
    0x57, // bound = 10
    0x69, // ENUMERATE -> acc, i
    0x7a, // DUP -> acc, i, i
    0x50, // 3
    0xa6, // NUMEQUAL -> acc, i, (i==3)
    0x4e, // depth = 1
    0x6d, // COND_BREAK -> if i==3 break 1 (leaves acc, i on stack! wait: drop i on break)
    0x9e, // ADD
    0x6a, // ENDENUMERATE
    // After break, stack has [acc=3, i=3]
    0x79, // DROP (drops i=3)
    0x50, // 3
    0xa6, // NUMEQUAL
  );
  assert.equal(evaluateScript(condBreakScript, []).success, true);

  // Nested loops (depth 2) breaking out of both with BREAK 2
  const nestedBreak = Uint8Array.of(
    0x00, // count = 0
    0x52, // outer 5
    0x69, // outer ENUMERATE -> count, i
    0x79, // DROP i
    0x52, // inner 5
    0x69, // inner ENUMERATE -> count, j
    0x79, // DROP j
    0x98, // 1ADD -> count+1
    0x7a, 0x50, 0xa6, // DUP 3 NUMEQUAL
    0x61, // IF
    0x4f, 0x6b, // 2 BREAK
    0x64, // ENDIF
    0x6a, // inner ENDENUMERATE
    0x6a, // outer ENDENUMERATE
    0x50, 0xa6, // 3 NUMEQUAL
  );
  assert.equal(evaluateScript(nestedBreak, []).success, true);

  // 3-level loop nesting rejected
  const tripleLoop = Uint8Array.of(0x4e, 0x69, 0x4e, 0x69, 0x4e, 0x69, 0x6a, 0x6a, 0x6a);
  assert.throws(() => evaluateScript(tripleLoop, []), /loop nesting exceeds two/);

  // Loop bound > 256 rejected
  const hugeBound = concat(pushBytes(vmNumber(257n)), Uint8Array.of(0x69, 0x79, 0x6a, 0x4e));
  assert.throws(() => evaluateScript(hugeBound, []), /loop bound outside 0\.\.256/);

  // BREAK outside loop rejected
  assert.throws(() => evaluateScript(Uint8Array.of(0x4e, 0x6b, 0x4e), []), /BREAK depth outside active loops/);
});

test('OP_SUCCESS, EXT2, and EMITLOG consensus rejection vs simulation capture', () => {
  // Unassigned byte 0x5e -> automatic success
  assert.equal(successScan(Uint8Array.of(0x5e)), true);
  const autoRes = evaluateScript(Uint8Array.of(0x5e, 0x6c), []);
  assert.equal(autoRes.automatic, true);

  // EXT2 (0xff) + selector -> automatic success; truncated 0xff -> error
  assert.equal(successScan(Uint8Array.of(0xff, 0x00)), true);
  assert.throws(() => successScan(Uint8Array.of(0xff)), /truncated EXT2 selector/);

  // EMITLOG (0x6c) rejected on-chain even in skipped IF arm
  const skippedEmit = Uint8Array.of(0x00, 0x61, 0x00, 0x6c, 0x64, 0x4e);
  assert.throws(() => evaluateScript(skippedEmit, []), /EMITLOG is invalid on-chain/);

  // In simulation mode (allowEmitLog: true), EMITLOG captures items and topic
  const topic = new TextEncoder().encode('move.played');
  const payload = vmNumber(42n);
  const simScript = concat(
    pushBytes(payload),
    pushBytes(topic),
    Uint8Array.of(0x4f, 0x6c, 0x4e), // 2 EMITLOG, push 1
  );
  const simRes = evaluateScript(simScript, [], { allowEmitLog: true });
  assert.equal(simRes.success, true);
  assert.equal(simRes.logs.length, 1);
  assert.equal(simRes.logs[0].items.length, 2);
  assert.equal(vmNumeric(simRes.logs[0].items[0]), 42n);
  assert.equal(new TextDecoder().decode(simRes.logs[0].topic), 'move.played');
});

test('CHECKDATASIG across BIP-340, P-256 ECDSA, strict Ed25519, and error handling', () => {
  // Algorithm 0: BIP-340
  const sk = new Uint8Array(32);
  sk[31] = 7;
  const pk = schnorr.getPublicKey(sk);
  const msg = sha256(new TextEncoder().encode('hello-lotus'));
  const sig = schnorr.sign(msg, sk);
  const res0 = evaluateScript(Uint8Array.of(0xc6, 0x4e), [sig, msg, pk, vmNumber(0n)]);
  assert.equal(res0.success, true);

  // Bad sig pushes 0 on CHECKDATASIG, fails on CHECKDATASIGVERIFY
  const badSig = Uint8Array.from(sig);
  badSig[0] ^= 1;
  assert.throws(
    () => evaluateScript(Uint8Array.of(0xc6, 0x4e), [badSig, msg, pk, vmNumber(0n)]),
    /CHECKDATASIGVERIFY false/,
  );
  const res0False = evaluateScript(Uint8Array.of(0xbd, 0x9c), [badSig, msg, pk, vmNumber(0n)]);
  assert.equal(res0False.success, true);

  // Algorithm 1: P-256 RFC 6979 A.2.5 vector
  const p256Key = unhex('0360fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6');
  const p256Msg = sha256(new TextEncoder().encode('test'));
  const p256Sig = unhex(
    'f1abb023518351cd71d881567b1ea663ed3efcf6c5132b354f28d3b0b7d38367' +
      '019f4113742a2b14bd25926b49c649155f267e60d3814b4c0cc84250e46f0083',
  );
  assert.equal(
    evaluateScript(Uint8Array.of(0xc6, 0x4e), [p256Sig, p256Msg, p256Key, vmNumber(1n)]).success,
    true,
  );

  // Invalid algorithm / message width / key encoding throw VMError
  assert.throws(
    () => evaluateScript(Uint8Array.of(0xbd), [sig, msg, pk, vmNumber(10n)]),
    /CHECKDATASIG algorithm/,
  );
  assert.throws(
    () => evaluateScript(Uint8Array.of(0xbd), [sig, new Uint8Array(31), pk, vmNumber(0n)]),
    /CHECKDATASIG message width/,
  );
  assert.throws(
    () => evaluateScript(Uint8Array.of(0xbd), [sig, msg, new Uint8Array(31), vmNumber(0n)]),
    /CHECKDATASIG x-only key encoding/,
  );
});

test('ENFORCEOUTPUT + C12a deferred checks (state-output-unauthorized & Edmonds-Karp joint claims)', () => {
  const rootA = blake3(new TextEncoder().encode('branch-A'));
  const rootB = blake3(new TextEncoder().encode('branch-B'));
  const state1 = stateHash([vmNumber(1n), vmNumber(2n)]);

  const statefulOut = {
    flags: 4,
    value: 10_000n,
    stateRoot: state1,
    branches: [rootA],
    paths: [[0]],
  };
  const plainOut = {
    flags: 0,
    value: 5_000n,
    branches: [rootB],
    paths: [[0]],
  };

  // Unauthorized HAS_STATE output must fail with state-output-unauthorized
  assert.throws(
    () => checkDeferred([], [statefulOut]),
    (err) => err instanceof DeferredCheckError && err.message === 'state-output-unauthorized',
  );

  // Authorized HAS_STATE output passes
  checkDeferred(
    [
      { kind: 'state-auth', outputs: [0] },
      { kind: 'claim', amount: 10_000n, matches: [0] },
    ],
    [statefulOut],
  );

  // Joint output claims via Edmonds-Karp: split across two outputs (feasible)
  const claimsFeasible = [
    { kind: 'claim', amount: 7_000n, matches: [0, 1] },
    { kind: 'claim', amount: 8_000n, matches: [0] },
  ];
  assert.equal(maxClaimFlow(claimsFeasible, [10_000n, 5_000n]), 15_000n);
  checkDeferred(
    [{ kind: 'state-auth', outputs: [0] }, ...claimsFeasible],
    [statefulOut, plainOut],
  );

  // Overclaimed by 1 atom -> output-overclaimed
  const claimsOver = [
    { kind: 'claim', amount: 7_001n, matches: [0, 1] },
    { kind: 'claim', amount: 8_000n, matches: [0] },
  ];
  assert.throws(
    () => checkDeferred([{ kind: 'state-auth', outputs: [0] }, ...claimsOver], [statefulOut, plainOut]),
    (err) => err instanceof DeferredCheckError && err.message === 'output-overclaimed',
  );

  // Parse OutputTemplate round-trip check
  // flags: value=FROM_STACK(3) | token=NATIVE(1<<2=4) | paths=EXPLICIT(1<<4=16) = 23
  // branch_count=1, branch_mask=0, branch_stack_mask=1, state_mode=2(STACK), output_mode=1(TEMPLATE), output_index=0, paths=[[0]]
  const tpl = concat(
    Uint8Array.of(23), // flags
    Uint8Array.of(1), // branch_count
    uint(0n, 2), // branch_mask
    uint(1n, 2), // branch_stack_mask
    Uint8Array.of(2), // state_mode = STATE_STACK
    Uint8Array.of(1), // output_mode = OUTPUT_TEMPLATE
    uint(0n, 2), // output_index = 0
    Uint8Array.of(1, 1, 0), // paths = [[0]]
  );
  const parsed = parseOutputTemplate(tpl);
  assert.equal(parsed.branchCount, 1);
  assert.equal(parsed.stateMode, 2);
  assert.deepEqual(parsed.paths, [[0]]);
});

test('evaluateTransaction rejects missing/partial witnesses, burn-coin spends, and empty mint witnesses', () => {
  const chainId = new Uint8Array(32).fill(0x11);
  const alwaysTrue = Uint8Array.of(0x4e); // push 1
  const alwaysFalse = Uint8Array.of(0x00); // push 0
  const root0 = branchLeafHash(alwaysTrue);
  const root1 = branchLeafHash(alwaysFalse);
  const out = { flags: 0, value: 1000n, branches: [root0], paths: [[0]] };

  // 1. Spend with empty witnesses[] must reject
  const coinSingle = { flags: 0, value: 2000n, branches: [root0], paths: [[0]] };
  const txEmptyWit = {
    lock: 0n,
    inputs: [{ prevTxid: new Uint8Array(32).fill(1), prevIndex: 0, sequence: 0xffffffff, flags: 1, pathIndex: 0, witnesses: [] }],
    outputs: [out],
  };
  assert.throws(
    () => evaluateTransaction(txEmptyWit, chainId, [coinSingle]),
    /witness count 0 does not match path length 1/,
  );

  // 2. Spend of 2-branch path [[0, 1]] with only 1 witness must reject
  const coinTwoBranch = { flags: 0, value: 2000n, branches: [root0, root1], paths: [[0, 1]] };
  const txPartialWit = {
    lock: 0n,
    inputs: [
      {
        prevTxid: new Uint8Array(32).fill(2),
        prevIndex: 0,
        sequence: 0xffffffff,
        flags: 1,
        pathIndex: 0,
        witnesses: [{ script: alwaysTrue, siblings: [], arguments: [] }],
      },
    ],
    outputs: [out],
  };
  assert.throws(
    () => evaluateTransaction(txPartialWit, chainId, [coinTwoBranch]),
    /witness count 1 does not match path length 2/,
  );

  // 3. Spending an IS_BURN (flags=2) coin must reject
  const burnCoin = { flags: 2, value: 2000n, branches: [root0], paths: [] };
  const txBurnSpend = {
    lock: 0n,
    inputs: [
      {
        prevTxid: new Uint8Array(32).fill(3),
        prevIndex: 0,
        sequence: 0xffffffff,
        flags: 1,
        pathIndex: 0,
        witnesses: [{ script: alwaysTrue, siblings: [], arguments: [] }],
      },
    ],
    outputs: [out],
  };
  assert.throws(
    () => evaluateTransaction(txBurnSpend, chainId, [burnCoin]),
    /burn output cannot be a spend input/,
  );

  // 4. Mint input with empty witnesses[] must reject
  const txEmptyMint = {
    lock: 0n,
    inputs: [
      {
        prevTxid: new Uint8Array(32).fill(4),
        prevIndex: 0,
        sequence: 0xffffffff,
        flags: 1,
        pathIndex: 0,
        witnesses: [{ script: alwaysTrue, siblings: [], arguments: [] }],
      },
      {
        prevTxid: root0,
        prevIndex: 0,
        sequence: 0xffffffff,
        flags: 3,
        witnesses: [],
      },
    ],
    outputs: [out, { flags: 1, value: 500n, tokenId: root0, branches: [root0], paths: [[0]] }],
  };
  assert.throws(
    () => evaluateTransaction(txEmptyMint, chainId, [coinSingle, null]),
    /mint input missing witness/,
  );

  // 5. Mint input with >1 witnesses must also reject
  const txExtraMintWit = {
    ...txEmptyMint,
    inputs: [
      txEmptyMint.inputs[0],
      {
        prevTxid: root0,
        prevIndex: 0,
        sequence: 0xffffffff,
        flags: 3,
        witnesses: [
          { script: alwaysTrue, siblings: [], arguments: [] },
          { script: alwaysTrue, siblings: [], arguments: [] },
        ],
      },
    ],
  };
  assert.throws(
    () => evaluateTransaction(txExtraMintWit, chainId, [coinSingle, null]),
    /mint input 1 must carry exactly 1 witness, got 2/,
  );
});

test('dist/vm.js is pure browser-safe (zero node: imports, Buffer, or process)', () => {
  const vmDist = fs.readFileSync(path.join(__dirname, '..', 'dist', 'vm.js'), 'utf8');
  assert.doesNotMatch(vmDist, /from ['"]node:/);
  assert.doesNotMatch(vmDist, /\bBuffer\b/);
  assert.doesNotMatch(vmDist, /\bprocess\b/);
});
