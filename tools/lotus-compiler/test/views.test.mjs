import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePackage, generateLock } from '../dist/packages.js';
import { compileContract, compileContractTemplate, instantiateContractArtifact, parseModuleSource, verifyArtifactSource } from '../dist/generic.js';
import { runView, evaluateViewScript, ViewError } from '../dist/views.js';
import { encodeCallValue } from '../dist/call-runtime.js';
import { heightLock, referenceViews, referenceVm, runSpend, under } from './view-support.mjs';

const gallery = (name) => readFileSync(new URL(`../examples/gallery/${name}`, import.meta.url), 'utf8');
const OWNER = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const BENEFICIARY = '11'.repeat(32), SELLER = '22'.repeat(32), TOKEN = '33'.repeat(32);
const VESTING = { beneficiary: BENEFICIARY, total: 1000000n, start: 100n, end: 1107n };
const SALE = { owner: OWNER, seller: SELLER, price_num: 7n, price_den: 3n };
const vesting = (source = gallery('vesting.lotus'), options = {}) =>
  compileContract(source, { contract: 'LinearVesting', bindings: { LinearVesting: VESTING }, ...options });
const sale = (source = gallery('fixed-price-sale.lotus'), options = {}) =>
  compileContract(source, { contract: 'FixedPriceSale', bindings: { FixedPriceSale: SALE }, ...options });
const code = (fn) => { try { fn(); } catch (error) { return error.diagnostics?.[0]?.code ?? error.message; } return 'compiled'; };

// Everything a coin commits to: the policy and every method script and proof.
const consensus = (artifact) => JSON.stringify({ policy: artifact.policy,
  methods: artifact.methods.map(m => ({ name: m.name, scriptHex: m.scriptHex, leaf: m.leaf, proof: m.proof, root: m.root })) });
const withoutViews = (artifact) => { const { views: _views, source: _source, ...rest } = artifact; return JSON.stringify(rest); };
const stripViews = (source) => source.replace(/\n( {4}\/\/[^\n]*\n)* {4}view [\s\S]*?\n {4}\}/g, '');

test('adding, changing or removing a view leaves every script byte and the root unchanged', () => {
  for (const [file, build] of [['vesting.lotus', vesting], ['fixed-price-sale.lotus', sale]]) {
    const source = gallery(file);
    const full = build(source), bare = build(stripViews(source));
    assert.ok(full.views.length >= 3, file);
    assert.equal(bare.views, undefined, `${file}: a contract without views has no views field`);
    const changed = build(source.replace(/(view [a-z_]+\([^)]*\): [A-Za-z]+ \{\n\s+return )/, '$1(0 * 1) + '));
    assert.notEqual(JSON.stringify(changed.views), JSON.stringify(full.views), `${file}: the edit changed a view`);
    const added = build(source.replace(/\n\}\s*$/, '\n    view extra(x: Int): Int { return x * 2; }\n}\n'));
    const first = build(source.replace(/(contract [A-Za-z]+<[^>]*> \{\n)/, '$1    view first(x: Int): Int { return x; }\n'));
    for (const variant of [bare, changed, added, first]) assert.equal(consensus(variant), consensus(full), file);
    // Views after the methods do not move method source spans either: the rest is identical.
    for (const variant of [bare, changed, added]) assert.equal(withoutViews(variant), withoutViews(full), file);
  }
});

function dummy(type, index) {
  if (type === 'PublicKey') return OWNER;
  if (type === 'Signature') return '00'.repeat(64);
  if (type === 'Bool') return true;
  if (type === 'Int' || type === 'Amount') return BigInt(100 + index);
  if (type.startsWith('Bytes(')) return 'aa'.repeat(Math.min(Number(type.slice(6, -1)), 32));
  return (index + 1).toString(16).padStart(2, '0').repeat(32);
}

test('a view added to every gallery and standard contract leaves its root unchanged', () => {
  const dirs = [new URL('../examples/gallery/', import.meta.url), ...['custody', 'defi', 'nft', 'tokens'].map(d => new URL(`../std/${d}/`, import.meta.url))];
  let checked = 0;
  for (const dir of dirs) {
    for (const file of readdirSync(dir).filter(f => f.endsWith('.lotus'))) {
      const source = readFileSync(new URL(file, dir), 'utf8');
      let program;
      try { program = parseModuleSource(source, true); } catch { continue; }
      const bindings = Object.fromEntries([...program.contracts.values()].map(c => [c.name, Object.fromEntries(c.params.map((p, i) => [p.name, dummy(p.type, i)]))]));
      for (const contract of program.contracts.values()) {
        let before;
        try { before = compileContract(source, { contract: contract.name, bindings }); } catch { continue; }
        const end = Buffer.from(source).subarray(0, contract.span.end).toString().lastIndexOf('}');
        const probe = `\n    view probe_view(x: Int, y: Amount): Amount { return y * x / 3 + 1; }\n`;
        const after = compileContract(source.slice(0, end) + probe + source.slice(end), { contract: contract.name, bindings });
        assert.equal(consensus(after), consensus(before), `${file} ${contract.name}`);
        assert.equal(after.views.length, (before.views?.length ?? 0) + 1);
        checked++;
      }
    }
  }
  assert.ok(checked >= 20, `checked ${checked} contracts`);
});

test('the language rejects a view used as a rule and a view that reads the transaction', () => {
  const base = (body, extra = '') => `function f(x: Int): Int { return x + 1; }
${extra}
contract C<k: Int> {
    function spend(x: Int) { require(x > 0); }
    ${body}
}`;
  const compile = (src) => compileContract(src, { contract: 'C', bindings: { C: { k: 5n } } });
  assert.equal(code(() => compile(base('view v(x: Int): Int { return f(x) + k; }'))), 'compiled');
  // Nothing calls a view: not a method, not a helper, not another view.
  assert.equal(code(() => compile(base('view v(x: Int): Int { return x; }').replace('require(x > 0)', 'require(v(x) > 0)'))), 'E0426');
  assert.equal(code(() => compile(base('view v(x: Int): Int { return x; }', 'function g(x: Int): Int { return v(x); }').replace('require(x > 0)', 'require(g(x) > 0)'))), 'E0426');
  assert.equal(code(() => compile(base('view v(x: Int): Int { return x; }\n    view w(x: Int): Int { return v(x); }'))), 'E0426');
  // A view reads only its arguments and constructor values.
  for (const [type, expr] of [['Amount', 'this.coin.value'], ['Amount', 'tx.outputs[0].value'], ['Int', 'tx.mint_count'],
    ['Int', 'this.input_index'], ['ContractRootHash', 'this.root'], ['TxId', 'tx.id']]) {
    assert.equal(code(() => compile(base(`view v(x: Int): ${type} { return ${expr}; }`))), 'E0427', expr);
  }
  const keyed = (body) => compileContract(base(body).replace('<k: Int>', '<k: Int, pk: PublicKey>'), { contract: 'C', bindings: { C: { k: 5n, pk: OWNER } } });
  assert.equal(code(() => keyed('view v(s: Signature): Bool { return checksig(s, pk); }')), 'E0427');
  assert.equal(code(() => keyed('view v(s: Bytes(64), m: Bytes32): Bool { return checkdatasig(s, m, pk, 0); }')), 'E0427');
  assert.equal(code(() => keyed('view v(h: Int): Bool { return check_lock(1, h); }')), 'E0427');
  assert.equal(code(() => keyed('view v(m: Int): SigHash { return sighash(m); }')), 'E0427');
  // Read-input opcodes under edition 2026.5 are also rejected in views with E0427.
  const ed20265 = (body) => compileContract(`pragma edition "2026.5";
contract C<k: Int> {
    function spend(x: Int) { require(x > 0); }
    ${body}
}`, { contract: 'C', bindings: { C: { k: 5n } } });
  assert.equal(code(() => ed20265('view v(): Int { return tx.read_count; }')), 'E0427');
  assert.equal(code(() => ed20265('view v(): Amount { return tx.reads[0].value; }')), 'E0427');
  assert.throws(
    () => ed20265('view v(): Int { return tx.read_count; }'),
    /view v cannot use TXREADCOUNT/,
  );
  assert.throws(
    () => ed20265('view v(): Amount { return tx.reads[0].value; }'),
    /view v cannot use READCOIN/,
  );
  // Raw read opcodes 0x85 / 0x86 are rejected by evaluateViewScript with named ViewErrors.
  assert.throws(
    () => evaluateViewScript(Uint8Array.of(0x85), []),
    (err) => err instanceof ViewError && /TXREADCOUNT \(0x85\) is not available to a view/.test(err.message),
  );
  assert.throws(
    () => evaluateViewScript(Uint8Array.of(0x00, 0x4e, 0x86), []),
    (err) => err instanceof ViewError && /READCOIN \(0x86\) is not available to a view/.test(err.message),
  );
  // Bounded like a helper: no loop exists in a view body.
  assert.equal(code(() => compile(base('view v(x: Int): Int { for i in tx.inputs { } return x; }'))), 'E0122');
  // Declarations.
  assert.equal(code(() => compile(base('view spend(x: Int): Int { return x; }'))), 'E0203');
  assert.equal(code(() => compile(base('view v(x: Int): Int { return x; }\n    view V(x: Int): Int { return x; }'))), 'E0203');
  assert.equal(code(() => compile(base('view v(k: Int): Int { return k; }'))), 'E0205');
  assert.equal(code(() => compile(base('view v(x: Int): Bool { return x; }'))), 'E0407');
  // `view` stays an ordinary name everywhere else.
  assert.equal(code(() => compileContract('function view(view: Int): Int { return view; }\ncontract C { function spend(view: Int) { require(view(view) > 0); } }', { contract: 'C', bindings: { C: {} } })), 'compiled');
});

test('runView evaluates the published script and rejects an artifact whose view was altered', () => {
  const a = vesting();
  assert.equal(runView(a, 'fully_vested_at', {}), 1107n);
  assert.equal(runView(a, 'claim_open', { value: 1000000n, height: 50n }), false);
  assert.equal(runView(a, 'claim_open', { value: 1000000n, height: 101n }), true);
  assert.throws(() => runView(a, 'claimable', { value: 1n }), /needs height/);
  assert.throws(() => runView(a, 'claimable', { value: 1n, height: 2n, extra: 3n }), /no parameter extra/);
  assert.throws(() => runView(a, 'nope', {}), /no view nope/);
  const tampered = structuredClone(a);
  const quote = tampered.views.find(v => v.name === 'fully_vested_at');
  quote.scriptHex = Buffer.from(encodeCallValue('Int', 1n)).toString('hex').replace(/^/, '10');
  assert.throws(() => runView(tampered, 'fully_vested_at', {}), /does not match its source: views/);
  assert.throws(() => verifyArtifactSource(tampered), /views/);
  // A script failure is an error, not a value.
  const s = sale();
  assert.throws(() => evaluateViewScript(Buffer.from(s.views[0].scriptHex, 'hex'), []), ViewError);
});

test('a template instantiation rebinds the constructor values inside views', () => {
  const source = gallery('fixed-price-sale.lotus');
  const template = compileContractTemplate(source, { contract: 'FixedPriceSale' });
  const bound = instantiateContractArtifact(template, SALE);
  const direct = compileContract(source, { contract: 'FixedPriceSale', bindings: { FixedPriceSale: SALE }, includeTemplateSlots: true });
  assert.deepEqual(bound.views, direct.views);
  assert.equal(runView(bound, 'quote', { tokens: 10n }), 24n);
});

// Arithmetic edge cases and every pure builtin, so the wallet's evaluator is compared
// with the reference VM over each opcode a view can contain.
const KITCHEN = `
state inline S { a: Int, b: Bool }
function cost(n: Amount, num: Int, den: Int): Amount { return (n * num + den - 1) / den; }
contract K<k: Int, salt: Bytes32> {
    function spend(x: Int) { require(x == k); }
    view div(a: Int, b: Int): Int { return a / b; }
    view rem(a: Int, b: Int): Int { return a % b; }
    view arith(a: Int, b: Int): Int { return -a + b * k - abs(a) + min(a, b) - max(a, b); }
    view product(a: Int, b: Int): Int { return a * b / k; }
    view compare(a: Int, b: Int): Bool { return (a < b || a >= b + k) && a != b && !(a == k) && within(a, -k, k); }
    view roots(a: Int): Int { return sqrt(a) + log(a) + mulpow2(a, -3) + mulpow2(a, 2); }
    view quote(n: Amount): Amount { return cost(n, 7, 3); }
    view bytes(x: Bytes(64), n: Int): Bytes(8192) {
        let (l, r) = split(x, 2);
        return cat(cat(r, l), cat(num2bin(n, 4), num_bytes(bin2num(r) + size(x))));
    }
    view bits(x: Bytes32, y: Bytes32): Bytes(8192) { return cat(bit_xor(bit_and(x, y), bit_or(x, bit_not(y))), bit_shl(x, 3)); }
    view hashes(x: Bytes32): Bytes32 { return blake3(cat(sha256(x), hash256(cat(x, salt)))); }
    view wide(a: Int, b: Int): Bytes(8192) {
        let (hi, lo) = mul128_wide(a, b);
        let (s, c) = add_carry(hi, lo, 1);
        let (d, e) = sub_carry(lo, hi, 0);
        let (p, q) = less_swap(s, d);
        return cat(cat(p, q), num_bytes(c + e));
    }
    view state(a: Int, b: Bool): StateRoot { return S.hash(a, b); }
    view long_bits(x: Bytes(2000), y: Bytes(2000), n: Int): Bytes(8192) {
        let (p, q) = less_swap(x, y);
        return cat(cat(p, q), bit_shl(x, n));
    }
    view guarded(a: Int): Int { require(a > 0); if a > 10 { require(a < 1000); } return a; }
}`;

test('the wallet evaluator matches the reference VM on every view opcode, results and failures alike', (t) => {
  const vm = referenceVm();
  if (!vm) return t.skip('set LOTUS_V2_PYTHON to a Python with blake3 and coincurve to run the reference VM');
  const cases = [];
  for (const optimizerVersion of ['v1', 'v2', 'none']) {
    const a = compileContract(KITCHEN, { contract: 'K', bindings: { K: { k: 7n, salt: '5a'.repeat(32) } }, optimizerVersion });
    const view = (name) => a.views.find(v => v.name === name);
    const ints = [0n, 1n, -1n, 7n, -7n, 13n, -13n, 1000n, (1n << 126n), -(1n << 127n), (1n << 127n) - 1n];
    const add = (name, values) => {
      const v = view(name);
      cases.push({ name, script: v.scriptHex, args: v.params.map((p, i) => encodeCallValue(p.type, values[i])) });
    };
    for (const a1 of ints) for (const b1 of ints) {
      add('div', [a1, b1]); add('rem', [a1, b1]); add('arith', [a1, b1]); add('product', [a1, b1]); add('compare', [a1, b1]);
    }
    for (const a1 of ints) { add('roots', [a1]); add('guarded', [a1]); add('state', [a1, a1 > 0n]); add('quote', [a1]); }
    for (const n of [0n, 1n, -1n, 70000n, 1n << 40n]) add('bytes', [Buffer.from('00ff' + 'ab'.repeat(30), 'hex'), n]);
    add('bytes', [Buffer.from('01', 'hex'), 3n]);
    add('bits', [Buffer.from('0f'.repeat(32), 'hex'), Buffer.from('f3'.repeat(32), 'hex')]);
    add('hashes', [Buffer.from('42'.repeat(32), 'hex')]);
    for (const n of [0n, 3n, -9n, 16000n]) add('long_bits', [Buffer.alloc(2000, 0x81), Buffer.alloc(1999, 0xff), n]);
    for (const [x, y] of [[0n, 0n], [-1n, -1n], [1n << 100n, 3n], [5n, -(1n << 127n)]]) add('wide', [x, y]);
  }
  // The evaluator's result (or failure) for each case; the reference VM must agree.
  const mine = cases.map(c => {
    try { return Buffer.from(evaluateViewScript(Buffer.from(c.script, 'hex'), c.args)).toString('hex'); }
    catch (error) { assert.ok(error instanceof ViewError, `${c.name}: ${error}`); return undefined; }
  });
  const reference = referenceViews(vm, cases.map((c, i) => ({ ...c, ...(mine[i] !== undefined ? { expect: mine[i] } : {}) })));
  let ok = 0, failed = 0;
  cases.forEach((c, i) => {
    const expected = mine[i] !== undefined ? 'accepted' : 'rejected';
    assert.equal(reference[i].status, expected, `${c.name} #${i} (${c.args.map(a => Buffer.from(a).toString('hex')).join(' ')}): evaluator ${mine[i] ?? 'failed'}, reference ${JSON.stringify(reference[i])}`);
    if (mine[i] !== undefined) ok++; else failed++;
  });
  assert.ok(ok > 300 && failed > 30, `compared ${ok} results and ${failed} failures`);
});

test('vesting: what the views build, the claim method accepts; one atom off is rejected', (t) => {
  const vm = referenceVm();
  if (!vm) return t.skip('set LOTUS_V2_PYTHON to a Python with blake3 and coincurve to run the reference VM');
  const a = vesting();
  const root = a.policy.root;
  for (const [value, height] of [[1000000n, 433n], [1000000n, 101n], [669316n, 777n], [1000000n, 5000n]]) {
    const pay = runView(a, 'claimable', { value, height });
    const keep = runView(a, 'successor_value', { height });
    assert.equal(runView(a, 'claim_open', { value, height }), pay > 0n);
    assert.equal(pay + keep, value);
    const outputs = (p, k) => [under(BENEFICIARY, p), ...(keep > 0n ? [under(root, k)] : [])];
    const spend = (p, k, h = height) => runSpend(vm, { artifact: a, method: 'claim', values: { height: h },
      coin: under(root, value), outputs: outputs(p, k), lock: heightLock(h) });
    assert.equal(spend(pay, keep).status, 'accepted', `value ${value} height ${height}: ${JSON.stringify(spend(pay, keep))}`);
    assert.equal(spend(pay + 1n, keep - 1n).status, 'rejected', 'one atom too much paid out');
    if (keep > 0n) assert.equal(spend(pay - 1n, keep + 1n).status, 'rejected', 'one atom too much kept');
    assert.equal(runSpend(vm, { artifact: a, method: 'claim', values: { height }, coin: under(root, value),
      outputs: outputs(pay, keep), lock: heightLock(height - 1n) }).status, 'rejected', 'a lock below the claimed height');
  }
  // Rounding is the script's: 1e6 * 333 / 1007 is not whole.
  assert.equal(runView(a, 'claimable', { value: 1000000n, height: 433n }), 330685n);
});

test('fixed-price sale: the quote and successor the views build are accepted; one off is rejected', (t) => {
  const vm = referenceVm();
  if (!vm) return t.skip('set LOTUS_V2_PYTHON to a Python with blake3 and coincurve to run the reference VM');
  const a = sale();
  const root = a.policy.root;
  const available = 1000n;
  for (const tokens of [1n, 2n, 3n, 10n, 999n, 1000n]) {
    const price = runView(a, 'quote', { tokens });
    const left = runView(a, 'remaining', { available, tokens });
    const outputs = (p, l) => [under(SELLER, p), ...(l > 0n ? [under(root, l, TOKEN)] : [])];
    const spend = (p, l) => runSpend(vm, { artifact: a, method: 'buy', values: { tokens },
      coin: under(root, available, TOKEN), outputs: outputs(p, l) });
    assert.equal(spend(price, left).status, 'accepted', `${tokens} tokens at ${price}`);
    assert.equal(spend(price - 1n, left).status, 'rejected', 'one atom short');
    if (left > 0n) assert.equal(spend(price, left - 1n).status, 'rejected', 'one token short in the successor');
  }
  // "Put in X, get out Y": the tokens a payment buys cost no more than the payment.
  for (const atoms of [3n, 7n, 8n, 100n, 2333n]) {
    const tokens = runView(a, 'tokens_for', { atoms, available });
    if (tokens === 0n) continue;
    assert.ok(runView(a, 'quote', { tokens }) <= atoms);
    assert.equal(runSpend(vm, { artifact: a, method: 'buy', values: { tokens }, coin: under(root, available, TOKEN),
      outputs: [under(SELLER, atoms), under(root, available - tokens, TOKEN)] }).status, 'accepted', `${atoms} atoms`);
  }
  assert.equal(runView(a, 'quote', { tokens: 10n }), 24n); // 70 / 3 rounds up
});

test('a package contract may declare views that call imported and local helpers', async () => {
  const fixture = fileURLToPath(new URL('../examples/packages/diamond/', import.meta.url));
  const options = JSON.parse(readFileSync(join(fixture, 'options.json'), 'utf8'));
  const base = mkdtempSync(join(tmpdir(), 'lotus-views-pkg-'));
  try {
    const dir = join(base, 'project');
    cpSync(fixture, dir, { recursive: true });
    const main = join(dir, 'src/main.lotus');
    const before = (await compilePackage(dir, options)).artifact;
    writeFileSync(main, readFileSync(main, 'utf8').replace(/\n\}\s*$/, `
    view within(spent: Amount, extra: Amount): Bool {
        return budgetOk(spent, extra, budget);
    }
    view paid(value: Amount, fee: Amount): Bool {
        return digests::paid(value, fee, budget);
    }
}
`));
    writeFileSync(join(dir, 'lotus.lock'), generateLock(dir));
    const after = (await compilePackage(dir, options)).artifact;
    assert.equal(consensus(after), consensus(before));
    assert.deepEqual(after.links, before.links);
    assert.deepEqual(after.views.map(v => v.name), ['within', 'paid']);
    assert.equal(typeof runView(after, 'within', { spent: 1n, extra: 1n }), 'boolean');
    assert.ok(after.views[0].sourceMap.some(entry => entry.source.module), 'view source spans name their module');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('a view that pushes another contract root reports no extra link', () => {
  const source = `contract Other { function spend(x: Int) { require(x == 1); } }
contract C<k: Int> {
    function spend(x: Int) { require(x == k); }
    view other_root(): ContractRootHash { return contract_root(Other); }
}`;
  const compile = (src) => compileContract(src, { contract: 'C', bindings: { C: { k: 5n }, Other: {} } });
  const withView = compile(source), without = compile(source.replace(/\n {4}view [^\n]*/, ''));
  assert.equal(consensus(withView), consensus(without));
  assert.equal(withView.views.length, 1);
  assert.deepEqual(Object.keys(withView).filter(k => k !== 'views' && k !== 'source').map(k => JSON.stringify(withView[k])),
    Object.keys(without).filter(k => k !== 'source').map(k => JSON.stringify(without[k])));
});
