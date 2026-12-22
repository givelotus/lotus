// Read inputs (input kind 05), TXREADCOUNT (0x85) and READCOIN (0x86), as built
// in lotusd (src/lotus_v2/transaction.cpp, signing.cpp, vm.cpp, vm_cost.inc).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { compileContract } from '../dist/generic.js';
import { hex, unhex } from '../dist/compiler.js';
import { P03_OPCODES } from '../dist/opcodes.js';
import {
  authenticatedContext,
  branchLeafHash,
  decodeTransaction,
  encodeTransaction,
  encodeVmOutput,
  evaluateScript,
  evaluateTransaction,
  identityDigests,
  isAssignedOpcode,
  readsRoot,
  signingMessage,
  UnsupportedFeature,
  vmNumber,
} from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { READ_INPUT_WIRE_BYTES, estimateTransactionCuAndFee, finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';
import { TestWallet, assetOutputToVmOutput } from '../dist/testing.js';
import { pythonWith } from './support.mjs';

const fill = (x) => new Uint8Array(32).fill(x);
const CHAIN = Uint8Array.from({ length: 32 }, (_, i) => i);
const LEAF = branchLeafHash(Uint8Array.of(0x4e));
const out = (value) => ({ flags: 0, value, branches: [LEAF], paths: [[0]] });
const spend = {
  prevTxid: fill(0x11), prevIndex: 0, sequence: 0xffffffff, flags: 1, pathIndex: 0,
  witnesses: [{ script: Uint8Array.of(0x4e), siblings: [], arguments: [] }],
};
const READS = [{ prevTxid: fill(0x22), prevIndex: 1 }, { prevTxid: fill(0x33), prevIndex: 2 }];
const VECTOR = { lock: 0n, inputs: [spend], outputs: [out(1000n)], reads: READS };
const PLAIN = { lock: 0n, inputs: [spend], outputs: [out(1000n)] };

// brief.md / src/lotus_v2/test_vm.cpp ReadInputVector.
const WIRE = '07000000000000000000000003000100111111111111111111111111111111111111111111111111111111111111111100000000ffffffff010001014e0000222222222222222222222222222222222222222222222222222222222222222201000000ffffffff05333333333333333333333333333333333333333333333333333333333333333302000000ffffffff0500e80300000000000001469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100';
const PLAIN_WIRE = '07000000000000000000000001000100111111111111111111111111111111111111111111111111111111111111111100000000ffffffff010001014e000000e80300000000000001469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100';

test('the read input vector: wire, TxID, TxHash, ReadsRoot and sighashes match the node', () => {
  assert.equal(hex(encodeTransaction(VECTOR)), WIRE);
  const ids = identityDigests(VECTOR, CHAIN);
  assert.equal(hex(ids.txid), '73cf20d92415fc0f48c34deec623c6008a6a9602172c4ae896b890e35dca5fc7');
  assert.equal(hex(ids.txhash), '5ee318d87056d9e81e3ba5f821634c6356e179c39e3b98c00be31bd57e390abc');
  assert.equal(hex(ids.readsRoot), '3da5ae603c55a50b917c1180905d7a76a8989a29a26c612eaade38f6e59fb37d');
  assert.equal(hex(readsRoot(VECTOR)), hex(ids.readsRoot));
  const spent = [out(2000n)];
  const expected = {
    0: '96c71d37bcd8fbe63b564fb0dfcca3e03a88d4c5190813dcbda4eb8d7a69ba18',
    1: '6e2c9291932a9953b16ca203e757de5a8dd4306b6bd5b3a1b3db5e9a55594028',
    2: '9bcd3ab39222ac3da1a3106f2a395beb19d982fb7b07d9ca3dd581a912a030aa',
  };
  for (const mode of [0, 1, 2]) assert.equal(hex(signingMessage(VECTOR, CHAIN, spent, 0, 0, mode)), expected[mode], `mode ${mode}`);
  // The read coins may follow the spent coins without changing a sighash:
  // CoinsRoot covers only the consuming inputs' coins.
  const withReads = [out(2000n), out(5n), out(6n)];
  for (const mode of [0, 1, 2]) assert.equal(hex(signingMessage(VECTOR, CHAIN, withReads, 0, 0, mode)), expected[mode]);
  const decoded = decodeTransaction(unhex(WIRE));
  assert.equal(decoded.inputs.length, 1);
  assert.deepEqual(decoded.reads.map((r) => [hex(r.prevTxid), r.prevIndex]), READS.map((r) => [hex(r.prevTxid), r.prevIndex]));
  assert.equal(hex(encodeTransaction(decoded)), WIRE);
});

test('a transaction without reads keeps its bytes, identities and signatures', () => {
  assert.equal(hex(encodeTransaction(PLAIN)), PLAIN_WIRE);
  assert.equal(hex(encodeTransaction({ ...PLAIN, reads: [] })), PLAIN_WIRE);
  const ids = identityDigests(PLAIN, CHAIN);
  assert.equal(hex(ids.txid), '7fec5dcfaf236d7e0a3d26f6cfdd2c5d441ff59b51a4299d6d0e112be5cfd666');
  assert.equal(ids.readsRoot, undefined);
  const expected = {
    0: 'd9b061fa60971d9ee3b7b42b275d76d01e01ad518116ae31e12e5656c3e178ee',
    1: 'ceb08021a20f4603065262153c83046888b0b2deefc8fc2f8ccfd59f7f073c94',
    2: '3fde237981bd371a9067a5869d7c27329cf065d1295bc5463845e74143af2729',
  };
  for (const mode of [0, 1, 2]) assert.equal(hex(signingMessage(PLAIN, CHAIN, [out(2000n)], 0, 0, mode)), expected[mode]);
  const decoded = decodeTransaction(unhex(PLAIN_WIRE));
  assert.equal(decoded.reads, undefined);
});

test('every existing fixture transaction decodes and re-encodes to the same bytes, with no reads', () => {
  const wires = [];
  const collect = (value) => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (typeof item === 'string' && /^(wire|wireHex)$/.test(key) && /^07000000/.test(item)) wires.push(item);
        else collect(item);
      }
    }
  };
  for (const dir of ['../fixtures/', './fixtures/']) {
    const base = new URL(dir, import.meta.url);
    for (const name of readdirSync(base).filter((n) => n.endsWith('.json'))) {
      collect(JSON.parse(readFileSync(new URL(name, base), 'utf8')));
    }
  }
  assert.ok(wires.length >= 10, `found ${wires.length} fixture transactions`);
  for (const wire of wires) {
    const tx = decodeTransaction(unhex(wire));
    assert.equal(tx.reads, undefined);
    assert.equal(hex(encodeTransaction(tx)), wire);
    assert.equal(identityDigests(tx, CHAIN).readsRoot, undefined);
  }
});

test('the codec refuses misplaced, malformed and repeated reads', () => {
  const bytes = unhex(WIRE);
  const readAt = 16 + 47; // header, then the 47-byte spend
  const spendBytes = bytes.slice(16, readAt);
  const read0 = bytes.slice(readAt, readAt + 41);
  const read1 = bytes.slice(readAt + 41, readAt + 82);
  const tail = bytes.slice(readAt + 82);
  const header = bytes.slice(0, 16);
  const join = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));
  // A read before a spend.
  assert.throws(() => decodeTransaction(join(header, read0, spendBytes, read1, tail)), /read input order/);
  // A read whose sequence is not ffffffff.
  const badSequence = read0.slice(); badSequence[36] = 0xfe;
  assert.throws(() => decodeTransaction(join(header, spendBytes, badSequence, read1, tail)), /read input sequence/);
  // A read of a coin the transaction spends, or two reads of one coin.
  const readOfSpend = join(spend.prevTxid, [0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 5]);
  assert.throws(() => decodeTransaction(join(header, spendBytes, readOfSpend, read1, tail)), /repeated outpoint/);
  assert.throws(() => decodeTransaction(join(header, spendBytes, read0, read0, tail)), /repeated outpoint/);
  assert.throws(() => encodeTransaction({ ...VECTOR, reads: [READS[0], READS[0]] }), /repeated outpoint/);
  assert.throws(() => encodeTransaction({ ...VECTOR, reads: [{ prevTxid: spend.prevTxid, prevIndex: 0 }] }), /repeated outpoint/);
  // Reads alone do not make a transaction: it needs a consuming input.
  const readsOnly = join([7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0], read0, read1, tail);
  assert.throws(() => decodeTransaction(readsOnly), /consuming input/);
});

test('TXREADCOUNT and READCOIN are assigned 85 and 86, as in the opcode registry', () => {
  const registry = JSON.parse(readFileSync(new URL('../../../docs/lotus/tools/opcodes.json', import.meta.url), 'utf8'));
  const byName = new Map(registry.opcodes.map((o) => [o.name, o.byte]));
  assert.equal(byName.get('TXREADCOUNT'), '85');
  assert.equal(byName.get('READCOIN'), '86');
  assert.equal(P03_OPCODES.TXREADCOUNT.byte, 0x85);
  assert.equal(P03_OPCODES.READCOIN.byte, 0x86);
  assert.ok(isAssignedOpcode(0x85) && isAssignedOpcode(0x86));
});

// --- READCOIN ---------------------------------------------------------------

const tokenId = fill(0xaa), stateRoot = fill(0xbb), branchA = fill(0xc1), branchB = fill(0xc2);
const READ_COINS = [
  { flags: 5, value: 7n, tokenId, stateRoot, branches: [branchA, branchB], paths: [[0], [0, 1]] },
  { flags: 0, value: 1234n, branches: [branchA], paths: [[0]] },
];
function context(readCoins = READ_COINS) {
  const coins = readCoins ? [out(2000n), ...readCoins] : [out(2000n)];
  return authenticatedContext(VECTOR, CHAIN, coins, 0, 0);
}
const push = (data) => {
  const d = [...data];
  return d.length <= 75 ? [d.length, ...d] : [0x4c, ...(d.length < 0xfd ? [d.length] : [0xfd, d.length & 255, d.length >> 8]), ...d];
};
const small = (n) => (n === 0 ? [0x00] : n >= 1 && n <= 16 ? [0x4d + n] : push(vmNumber(BigInt(n))));
/** `j field READCOIN <expected> EQUALVERIFY 1`. */
const readcoinScript = (j, field, expected) => Uint8Array.from([...small(j), ...small(field), 0x86, ...push(expected), 0x92, 0x4e]);
const run = (script, readCoins) => {
  const { invocation } = context(readCoins);
  return evaluateScript(script, [], { invocation });
};

test('READCOIN pushes each field of a read coin', () => {
  const [a, b] = READ_COINS;
  const cases = [
    [0, 0, vmNumber(5n)], [0, 1, vmNumber(7n)], [0, 2, tokenId], [0, 3, stateRoot], [0, 4, vmNumber(2n)],
    [0, 5, branchA], [0, 6, branchB], [0, 9, vmNumber(2n)], [0, 10, encodeVmOutput(a)],
    [0, 11, READS[0].prevTxid], [0, 12, vmNumber(1n)],
    // No token and no state: 32 zero bytes.
    [1, 0, vmNumber(0n)], [1, 1, vmNumber(1234n)], [1, 2, new Uint8Array(32)], [1, 3, new Uint8Array(32)],
    [1, 4, vmNumber(1n)], [1, 5, branchA], [1, 9, vmNumber(1n)], [1, 10, encodeVmOutput(b)],
    [1, 11, READS[1].prevTxid], [1, 12, vmNumber(2n)],
  ];
  for (const [j, field, expected] of cases) {
    assert.equal(run(readcoinScript(j, field, expected)).success, true, `read ${j} field ${field}`);
  }
  // TXREADCOUNT counts the reads; TXINPUTCOUNT and the input opcodes see only the inputs.
  assert.equal(run(Uint8Array.of(0x85, 0x4f, 0x92, 0xc9, 0x4e, 0x92, 0x4e)).success, true);
  assert.throws(() => run(Uint8Array.of(0x4e, 0xd6, 0x79, 0x4e)), /input index out of range/);
});

test('READCOIN fails for a missing read, branch or field', () => {
  const fails = [
    [2, 0, /read index out of range/],
    [-1, 0, /read index out of range/],
    [0, 7, /read coin branch out of range/], // branch 2 of a two-branch coin
    [1, 6, /read coin branch out of range/],
    [0, 13, /read coin field/],
    [0, -1, /read coin field/],
  ];
  for (const [j, field, pattern] of fails) {
    const script = Uint8Array.from([...small(j), ...small(field), 0x86, 0x79, 0x4e]);
    assert.throws(() => run(script), pattern, `read ${j} field ${field}`);
  }
  // Given only the inputs' coins, the reads have none: READCOIN cannot run.
  assert.throws(() => run(Uint8Array.of(0x00, 0x4e, 0x86, 0x79, 0x4e), null), (e) => e instanceof UnsupportedFeature);
});

test('a compiled contract reads tx.reads through READCOIN with literal fields', () => {
  const source = `pragma edition "2026.5";
pragma optimizer "v2";
contract Reader<feed: TokenId, root: Bytes32> {
  function check(price: Amount) {
    require(tx.read_count == 2);
    require(tx.reads[0].token_id == feed);
    require(tx.reads[0].state_root == state_hash(num2bin(price, 16)) || true);
    require(tx.reads[0].value == price);
    require(tx.reads[0].flags == 5 && tx.reads[0].vout == 1);
    require(tx.reads[1].branch(0) == root && tx.reads[0].branch(1) == root || tx.reads[0].branch_count() == 2);
    require(tx.reads[1].path_count() == 1 && tx.reads[1].txid == tx.reads[1].txid);
    require(size(tx.reads[1].output_bytes) > 0);
  }
}`;
  const artifact = compileContract(source, { contract: 'Reader', bindings: { Reader: { feed: hex(tokenId), root: hex(branchA) } } });
  const [method] = artifact.methods;
  const ops = method.sourceMap.map((x) => x.op);
  assert.ok(ops.includes('TXREADCOUNT') && ops.includes('READCOIN'));
  // Every READCOIN follows a literal field.
  method.sourceMap.forEach((x, i) => { if (x.op === 'READCOIN') assert.match(method.sourceMap[i - 1].op, /^(ZERO|N\(\d+\))$/); });
  const script = unhex(method.scriptHex);
  const { invocation } = context();
  assert.equal(evaluateScript(script, [vmNumber(7n)], { invocation }).success, true);
  assert.throws(() => evaluateScript(script, [vmNumber(8n)], { invocation }), /VERIFY/);
  // Misuse is a compile error.
  const bad = (body, pattern) => assert.throws(() => compileContract(`pragma edition "2026.5";
contract R { function m(k: Int) { ${body} } }`, { contract: 'R', bindings: {} }), pattern);
  bad('require(tx.reads[0].path(0) == tx.reads[0].path(0));', /unknown method \.path\(\.\.\.\) on a read coin/);
  bad('require(tx.reads[0].is_spend);', /unknown field \.is_spend on a read coin/);
  bad('require(tx.reads[0].branch(4) == tx.reads[0].branch(0));', /branch index 4 is outside 0\.\.3/);
  bad('require(tx.reads[0].branch(k) == tx.reads[0].branch(0));', /compile-time constant 0\.\.3/);
  bad('require(tx.reads[0] == 0);', /./);
  // Reads are an edition 2026.5 feature; earlier editions refuse them.
  for (const edition of ['2026.2', '2026.3', '2026.4']) {
    for (const expr of ['tx.read_count == 1', 'tx.reads[0].value == 1']) {
      assert.throws(() => compileContract(`pragma edition "${edition}";
contract E { function m() { require(${expr}); } }`, { contract: 'E', bindings: {} }), /requires compiler edition "2026\.5"/);
    }
  }
  // A view reads only its arguments and constructor values, never the transaction.
  for (const [expr, op] of [['tx.read_count', 'TXREADCOUNT'], ['tx.reads[0].flags', 'READCOIN']]) {
    assert.throws(() => compileContract(`pragma edition "2026.5";
contract V { function m() { require(true); } view v(): Int { return ${expr}; } }`, { contract: 'V', bindings: {} }), new RegExp(`view v cannot use ${op}`));
  }
});

// --- static size pass -------------------------------------------------------

test('the size pass bounds READCOIN by its literal field, else by the element limit', () => {
  const cost = (hexScript) => staticInvocationCu(unhex(hexScript), [], 1, 1);
  // Field n is pushed as 0x4d + n (OP_1 = 0x4e), field 0 as OP_0.
  const fieldOp = (n) => (n === 0 ? '00' : (0x4d + n).toString(16));
  // `0 field READCOIN LOG DROP 1`: LOG charges by its operand's limbs, so a
  // 16-byte and a 32-byte bound differ.
  const viaLog = (ops) => cost(`00${ops}86b3794e`);
  const number = viaLog(fieldOp(0));
  for (const n of [0, 1, 4, 9, 12]) assert.equal(viaLog(fieldOp(n)), number, `field ${n}`);
  const hash = viaLog(fieldOp(2));
  for (const n of [2, 3, 5, 6, 7, 8, 11]) assert.equal(viaLog(fieldOp(n)), hash, `field ${n}`);
  const limit = viaLog(fieldOp(10));
  assert.ok(number < hash && hash < limit);
  // An unknown field and a computed one (`1 1 MAX`) are bounded by the element limit.
  assert.equal(viaLog(fieldOp(13)), limit);
  assert.equal(viaLog('4d'), limit);
  assert.equal(viaLog('4e4ead'), limit + 7n); // two more bytes, one more push (2) and MAX (3)
  // Exact charges of `0 field READCOIN DROP 1`: 5 bytes; default charge
  // 1 + ceil((operand + result bytes) / 1024) per instruction.
  const charge = (bytes) => 1 + Math.ceil(bytes / 1024);
  const exact = (size) => BigInt(5 + charge(16) * 3 + charge(32 + size) + charge(size));
  assert.equal(cost(`00${fieldOp(1)}86794e`), exact(16));
  assert.equal(cost(`00${fieldOp(2)}86794e`), exact(32));
  assert.equal(cost(`00${fieldOp(10)}86794e`), exact(8192));
  // TXREADCOUNT pushes a 16-byte number: `TXREADCOUNT DROP 1`.
  assert.equal(cost('85794e'), BigInt(3 + charge(16) * 3));
});

test('the Python size pass matches the TypeScript one for READCOIN and TXREADCOUNT', (t) => {
  const python = pythonWith([]);
  if (!python) { t.skip('python3 unavailable'); return; }
  const scripts = ['85794e', '0000867988', '004f86b3794e', '005786b3794e', '004e4ead86b3794e', '0053867b4e', '005986794e', '0060869c', '005a86b3794e', '005886b3794e'];
  const proc = spawnSync(python, ['-c', `
import json, sys
sys.path.insert(0, 'python')
from lotus_v2_vm_cost import static_invocation_cu
out = []
for s in json.load(sys.stdin):
    try: out.append(str(static_invocation_cu(bytes.fromhex(s), [], 1, 1)))
    except Exception as e: out.append('error')
print(json.dumps(out))
`], { input: JSON.stringify(scripts), encoding: 'utf8', cwd: new URL('..', import.meta.url) });
  assert.equal(proc.status, 0, proc.stderr);
  const expected = scripts.map((s) => { try { return String(staticInvocationCu(unhex(s), [], 1, 1)); } catch { return 'error'; } });
  assert.deepEqual(JSON.parse(proc.stdout), expected);
});

// --- planner, fees and signatures -------------------------------------------

const payer = TestWallet.fromSeed('read inputs payer');
const fee = { parameters: { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 1000n, dustLimitAtoms: 546n } };
const coin = payer.output(100_000n);
const plannedIntent = (reads, sig = null) => ({
  profile: 'P01-P02-P03-candidate-2026-10-14',
  chainId: hex(CHAIN),
  fee,
  inputs: [{ ...payer.spendInput({ txid: '11'.repeat(32), vout: 0, output: coin }), witnesses: [{ artifact: payer.artifact, methodName: 'spend', args: { sig } }] }],
  ...(reads ? { reads } : {}),
  outputs: [payer.output(90_000n)],
});
const plannedReads = [{ prevTxid: '22'.repeat(32), prevIndex: 1 }, { prevTxid: '33'.repeat(32), prevIndex: 2 }];

test('a read adds its 41 wire bytes to the fee estimate and no script charge', () => {
  const without = estimateTransactionCuAndFee(plannedIntent());
  const one = estimateTransactionCuAndFee(plannedIntent(plannedReads.slice(0, 1)));
  const two = estimateTransactionCuAndFee(plannedIntent(plannedReads));
  assert.equal(READ_INPUT_WIRE_BYTES, 41);
  assert.equal(one.wireBytes - without.wireBytes, 41);
  assert.equal(two.wireBytes - without.wireBytes, 82);
  assert.equal(one.transactionCostCu - without.transactionCostCu, 82n);
  assert.equal(two.transactionCostCu - without.transactionCostCu, 164n);
  // Nothing is spent, so no dust discount for a read.
  assert.equal(two.removalDiscountAtoms, without.removalDiscountAtoms);
  assert.deepEqual(estimateTransactionCuAndFee(plannedIntent([])), without);
});

test('the planner writes reads after the inputs and signs ReadsRoot in modes 01 and 02', () => {
  for (const mode of [null, 'OWN_INPUT_ALL_OUTPUTS', 'OWN_INPUT_ONE_OUTPUT']) {
    const plan = prepareTransactionCall(plannedIntent(plannedReads, mode));
    const final = finalizeTransactionCall(plan, payer.signPlan(plan));
    const tx = decodeTransaction(final.wire);
    assert.deepEqual(tx.reads.map((r) => [hex(r.prevTxid), r.prevIndex]), plannedReads.map((r) => [r.prevTxid, r.prevIndex]));
    const ids = identityDigests(tx, CHAIN);
    assert.equal(hex(ids.txid), final.txid);
    assert.equal(hex(ids.txhash), final.txhash);
    const [request] = plan.requests;
    const vmCoin = assetOutputToVmOutput(coin);
    assert.equal(request.digest, hex(signingMessage(tx, CHAIN, [vmCoin], 0, 0, request.mode)));
    // The signed transaction runs: reads do not disturb the spend.
    const readCoins = [out(1n), out(2n)];
    assert.equal(evaluateTransaction(tx, CHAIN, [vmCoin, ...readCoins]).success, true);
    // Dropping a read changes what modes 01 and 02 sign.
    const fewer = prepareTransactionCall(plannedIntent(plannedReads.slice(1), mode));
    assert.notEqual(fewer.requests[0].digest, request.digest);
  }
  // A plan without reads is the plan it was before.
  const plain = prepareTransactionCall(plannedIntent(undefined, 'OWN_INPUT_ALL_OUTPUTS'));
  assert.deepEqual(prepareTransactionCall(plannedIntent([], 'OWN_INPUT_ALL_OUTPUTS')).requests, plain.requests);
  // An outpoint appears once across inputs and reads; reads count in the 256 cap.
  assert.throws(() => prepareTransactionCall(plannedIntent([{ prevTxid: '11'.repeat(32), prevIndex: 0 }])), /duplicate input outpoint/);
  assert.throws(() => prepareTransactionCall(plannedIntent([plannedReads[0], plannedReads[0]])), /duplicate input outpoint/);
  const many = Array.from({ length: 256 }, (_, i) => ({ prevTxid: '44'.repeat(32), prevIndex: i }));
  assert.throws(() => prepareTransactionCall(plannedIntent(many)), /cap of 256/);
});

test('the Python planner matches the TypeScript planner with reads', (t) => {
  const python = pythonWith(['blake3']);
  if (!python) { t.skip('install python/requirements.txt and set LOTUS_V2_PYTHON'); return; }
  for (const mode of [null, 'OWN_INPUT_ALL_OUTPUTS', 'OWN_INPUT_ONE_OUTPUT']) {
    const intent = plannedIntent(plannedReads, mode);
    const plan = prepareTransactionCall(intent);
    const signatures = payer.signPlan(plan);
    const final = finalizeTransactionCall(plan, signatures);
    const input = JSON.stringify({ intent, signatures: Object.fromEntries(Object.entries(signatures).map(([k, v]) => [k, hex(v)])) },
      (_, value) => (typeof value === 'bigint' ? value.toString() : value));
    const proc = spawnSync(python, ['test/python-transaction-run.py'], { input, encoding: 'utf8', cwd: new URL('..', import.meta.url) });
    assert.equal(proc.status, 0, proc.stderr);
    const result = JSON.parse(proc.stdout);
    assert.equal(result.wire, hex(final.wire));
    assert.equal(result.txid, final.txid);
    assert.equal(result.txhash, final.txhash);
    assert.equal(result.minimumFeeAtoms, plan.minimumFeeAtoms.toString());
    assert.deepEqual(result.requests.map((r) => r.digest), plan.requests.map((r) => r.digest));
  }
});
