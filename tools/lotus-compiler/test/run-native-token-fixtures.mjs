const testRates = { relayAtomsPerKcu: 400n, floorAtomsPerKcu: 100n, dustLimitAtoms: 546n };
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const executable = process.argv[2];
const baselineOnly = process.argv[3] === '--baseline-only';
if (!executable || (process.argv[3] && !baselineOnly))
  throw new Error('usage: node test/run-native-token-fixtures.mjs NATIVE_CHECK_EXECUTABLE [--baseline-only]');

function deltaHex(value) {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)) return value;
  const amount = BigInt(value);
  if (amount <= 0n || amount >= (1n << 128n)) throw new Error('positive delta out of u128 range');
  return Array.from({ length: 16 }, (_, i) => Number((amount >> (8n * BigInt(i))) & 255n)
    .toString(16).padStart(2, '0')).join('');
}

function run(testCase, expectedFailure) {
  const args = [testCase.wire, testCase.chainId, testCase.txid, testCase.txhash,
    String(testCase.coinWires.length), ...testCase.coinWires.map(coin => coin ?? '-'),
    String(testCase.requests.length)];
  for (const request of testCase.requests) {
    args.push(String(request.inputIndex), String(request.witnessIndex), String(request.argumentIndex ?? 0),
      request.publicKey, request.digest, request.branchIndex === null || request.branchIndex === undefined ? '-' : String(request.branchIndex),
      deltaHex(request.positiveDelta));
  }
  const result = spawnSync(executable, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (expectedFailure) {
    if (result.status === 0 || !result.stderr.includes(expectedFailure))
      throw new Error(`expected ${expectedFailure}, got status=${result.status}: ${result.stderr}`);
    if (process.env.LOTUS_NATIVE_TRACE_REJECTIONS === '1') console.log(result.stderr.trim());
  } else if (result.status !== 0) {
    throw new Error(result.stderr || `native checker exited ${result.status}`);
  } else {
    console.log(result.stdout.trim());
  }
}

const generic = JSON.parse(readFileSync(new URL('../fixtures/generic-payment-v2.json', import.meta.url)));
const payment = { ...generic.valid, chainId: generic.context.chainId,
  coinWires: [generic.context.coinWire], requests: [{ inputIndex: 0, witnessIndex: 0,
    argumentIndex: 0, publicKey: generic.publicTestKey, digest: generic.valid.message,
    branchIndex: 0 }] };
run(payment);
run({ ...payment, chainId: '45'.repeat(32) }, 'core TxID mismatch');
run({ ...payment, requests: [{ ...payment.requests[0], branchIndex: 1 }] }, 'spend selector branch index mismatch');
run({ ...payment, requests: [{ ...payment.requests[0], digest: '00'.repeat(32) }] }, 'FULL signing message mismatch');
const changedSignature = (generic.valid.signature[0] === 'f' ? 'e' : 'f') + generic.valid.signature.slice(1);
if (!payment.wire.includes(generic.valid.signature)) throw new Error('generic fixture signature not found');
run({ ...payment, wire: payment.wire.replace(generic.valid.signature, changedSignature),
  txhash: '-' }, 'BIP340 signature mismatch');
// Same canonical framing, altered script leaf, and therefore a false membership proof.
const scriptPrefix = '2320' + generic.publicTestKey;
const alteredScript = '2320' + (generic.publicTestKey[0] === 'f' ? 'e' : 'f') + generic.publicTestKey.slice(1);
if (!payment.wire.includes(scriptPrefix)) throw new Error('generic fixture script not found');
run({ ...payment, wire: payment.wire.replace(scriptPrefix, alteredScript),
  txid: '-', txhash: '-' }, 'selected branch proof mismatch');

const tokenFixture = new URL('../fixtures/fungible-token-v2.json', import.meta.url);
if (existsSync(tokenFixture)) {
  const fixture = JSON.parse(readFileSync(tokenFixture));
  const transactions = fixture.transactions ?? {};
  const { prepareTransactionCall, finalizeTransactionCall, MAX_MONEY } = await import('../dist/transaction-runtime.js');
  const { schnorr } = await import('@noble/curves/secp256k1');
  const { hex, unhex } = await import('../dist/compiler.js');
  const asOutput = output => ({ flags: output.flags, value: BigInt(output.valueAtoms),
    ...(output.tokenId === null || output.tokenId === undefined ? {} : { tokenId: output.tokenId }),
    branches: output.branches, paths: output.paths });
  const asInput = input => input.kind === 'mint' ?
    { kind: 'mint', artifact: fixture.artifacts[input.artifact], methodName: input.methodName,
      args: input.args } :
    { kind: 'spend', prevTxid: input.prevTxid, prevIndex: input.prevIndex,
      sequence: input.sequence, coin: asOutput(input.coin), pathIndex: input.pathIndex,
      witnesses: input.witnesses.map(witness => ({ artifact: fixture.artifacts[witness.artifact],
        methodName: witness.methodName, args: witness.args })) };
  for (const [name, tx] of Object.entries(transactions)) {
    run(tx);
    const proofScript = (name === 'mint' ? fixture.artifacts.FungibleToken : fixture.artifacts.FungibleRules).methods[0].scriptHex;
    if (!tx.wire.includes(proofScript)) throw new Error(`${name}: proof script not found in wire`);
    const modifiedScript = (proofScript[0] === 'f' ? 'e' : 'f') + proofScript.slice(1);
    run({ ...tx, wire: tx.wire.replace(proofScript, modifiedScript), txid: '-', txhash: '-' },
      name === 'mint' ? 'mint branch proof mismatch' : 'selected branch proof mismatch');
    const spendRequest = tx.requests.find(request => request.branchIndex !== null && request.branchIndex !== undefined);
    if (spendRequest) {
      const requests = tx.requests.map(request => request === spendRequest ?
        { ...request, branchIndex: request.branchIndex + 1 } : request);
      run({ ...tx, requests }, 'spend selector branch index mismatch');
    }
    if (tx.requests.some(request => request.positiveDelta)) {
      const requests = tx.requests.map(request => ({ ...request }));
      const request = requests.find(item => item.positiveDelta);
      const original = deltaHex(request.positiveDelta);
      request.positiveDelta = (original.slice(0, 2) === '01' ? '02' : '01') + original.slice(2);
      run({ ...tx, requests }, 'mint positive delta mismatch');
      const issuer = tx.requests.find(request => request.positiveDelta);
      const badSignature = (issuer.signature[0] === 'f' ? 'e' : 'f') + issuer.signature.slice(1);
      if (!tx.wire.includes(issuer.signature)) throw new Error('issuer signature not in mint wire');
      run({ ...tx, wire: tx.wire.replace(issuer.signature, badSignature), txhash: '-', requests: [] },
        'VM invocation rejected: CHECKSIGVERIFY false');
    }
    if (name === 'transfer' || name === 'merge') {
      const tokenOutput = tx.outputs.find(output => output.flags & 1);
      if (!tokenOutput) throw new Error(`${name} token output missing`);
      const resigned = changed => {
        const intent = { profile: tx.profile, chainId: tx.chainId,
          fee: { parameters: { ...testRates, dustLimitAtoms: BigInt(tx.dustLimitAtoms) }, maxFeeAtoms: MAX_MONEY }, inputs: tx.inputs.map(asInput),
          outputs: tx.outputs.map(output => asOutput(output === tokenOutput ? { ...output, ...changed } : output)) };
        const plan = prepareTransactionCall(intent);
        const secret = unhex('00'.repeat(31) + '03');
        const signatures = Object.fromEntries(plan.requests.map(request => [request.key,
          schnorr.sign(unhex(request.digest), secret, new Uint8Array(32))]));
        const signed = finalizeTransactionCall(plan, signatures);
        return { ...tx, wire: hex(signed.wire), txid: signed.txid, txhash: signed.txhash,
          requests: plan.requests.map(request => ({ ...request, publicKey: fixture.publicTestKey,
            argumentIndex: 0, positiveDelta: request.positiveDelta === null || request.positiveDelta === undefined ? undefined :
              request.positiveDelta.toString() })) };
      };
      run(resigned({ paths: [[0]] }), 'VM invocation rejected: VERIFY false');
      const rulesRoot = fixture.artifacts.FungibleRules.policy.root;
      run(resigned({ branches: [rulesRoot], paths: [[0]] }), 'VM invocation rejected: VERIFY false');
    }
    console.log(`${name}: native fixture verified`);
  }
  const mint = transactions.mint;
  if (!mint) throw new Error('token fixture requires mint transaction');
  const probe = spawnSync(executable, ['--probe-mint-coin-read', mint.wire,
    mint.chainId, String(mint.coinWires.length), ...mint.coinWires.map(coin => coin ?? '-')],
  { encoding: 'utf8' });
  if (probe.status !== 0) throw new Error(probe.stderr || 'mint coin read probe failed');
  console.log(probe.stdout.trim());
} else {
  if (!baselineOnly) throw new Error('required fungible-token-v2.json fixture missing');
  console.log('generic native checker baseline passed');
}
