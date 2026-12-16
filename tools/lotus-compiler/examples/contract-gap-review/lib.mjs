// Shared helpers for the contract gap review. Every contract is compiled from
// contracts/*.lotus, funded on a MockChain and spent at least once validly and
// once invalidly. Results are collected into results.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { compileContract } from '../../dist/generic.js';
import { hex, unhex } from '../../dist/compiler.js';
import {
  MockChain,
  TestWallet,
  computeBudgetReport,
  expectReject,
  expectSuccess,
} from '../../dist/testing.js';

export { MockChain, TestWallet, hex, unhex, expectReject, expectSuccess };

const here = new URL('.', import.meta.url);
export const results = [];

export function source(file) {
  // Single-file builds reject `import`, so shared helpers are spliced in.
  return readFileSync(new URL(`./contracts/${file}`, here), 'utf8').replace(
    /^\/\/#include (\S+)$/gm,
    (_, inc) => readFileSync(new URL(`./contracts/${inc}`, here), 'utf8'),
  );
}

export function compile(file, contract, bindings, extra = {}) {
  const artifact = compileContract(source(file), { contract, bindings: { [contract]: bindings }, ...extra }, file);
  return artifact;
}

export function budget(artifact, inputCount = 2, outputCount = 2) {
  return computeBudgetReport(artifact, { inputCount, outputCount }).methods.map((m) => ({
    method: m.name,
    scriptBytes: m.scriptBytes,
    staticCu: Number(m.staticCu),
  }));
}

export function contractOutput(artifact, value, extra = {}) {
  return { flags: 0, value, branches: [artifact.policy.root], paths: [[0]], ...extra };
}

// Fund a contract coin from a wallet and return the created UTXO.
export function fundContract(chain, wallet, output) {
  const res = expectSuccess(chain.send(wallet, [output]), 'fund contract');
  return res.createdUtxos[0];
}

export function record(entry) {
  results.push(entry);
  const ok = entry.pass && entry.reject;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${entry.name}${entry.note ? ` -- ${entry.note}` : ''}`);
}

// Run a pass case and a reject case; returns measured cost of the pass.
export function passReject(name, pass, reject, rejectPattern) {
  let passRes;
  let passOk = false;
  let err = '';
  try {
    passRes = expectSuccess(pass, `${name} pass`);
    passOk = true;
  } catch (e) {
    err = e.message;
  }
  let rejectOk = false;
  let rejectReason = '';
  try {
    const r = expectReject(reject, rejectPattern, `${name} reject`);
    rejectOk = true;
    rejectReason = r.reason.slice(0, 160);
  } catch (e) {
    err += ` | ${e.message}`;
  }
  return { passOk, rejectOk, passRes, rejectReason, err };
}

export function saveResults(file = 'results.json') {
  writeFileSync(
    new URL(`./${file}`, here),
    JSON.stringify(results, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n',
  );
}

import { prepareTransactionCall, finalizeTransactionCall } from '../../dist/transaction-runtime.js';

export function spendInput(utxo, artifact, methodName, args, extra = {}) {
  return {
    kind: 'spend',
    prevTxid: utxo.txid,
    prevIndex: utxo.vout,
    sequence: extra.sequence ?? 0xffffffff,
    coin: utxo.output,
    pathIndex: extra.pathIndex ?? 0,
    witnesses: extra.witnesses ?? [{ artifact, methodName, args }],
  };
}

export function mintInput(artifact, methodName, args) {
  return { kind: 'mint', artifact, methodName, args };
}

// Build, fund (payer covers native deficit + fee), sign and submit an
// arbitrary multi-input transaction.
export function submitIntent(chain, payer, inputs, outputs, opts = {}) {
  try {
    return submitIntentUnchecked(chain, payer, inputs, outputs, opts);
  } catch (e) {
    // planner refusals (e.g. unbacked token outputs) count as rejections
    return { ok: false, reason: `planner: ${e.message}`, error: e };
  }
}

function submitIntentUnchecked(chain, payer, inputs, outputs, opts) {
  const used = new Set(inputs.filter((i) => i.kind === 'spend').map((i) => `${i.prevTxid}:${i.prevIndex}`));
  const nativeIn = inputs.reduce(
    (a, i) => a + (i.kind === 'spend' && (i.coin.flags & 1) === 0 ? i.coin.value : 0n), 0n);
  const nativeOut = outputs.reduce((a, o) => a + ((o.flags & 1) === 0 ? o.value : 0n), 0n);
  const all = [...inputs];
  const deficit = nativeOut + (opts.feeBuffer ?? 200_000n) - nativeIn;
  if (deficit > 0n) all.push(...chain.selectFundingInputs(payer, deficit, used).inputs);
  const intent = {
    profile: 'P01-P02-P03-candidate-2026-10-14',
    chainId: chain.chainId,
    ...(opts.lock !== undefined ? { lock: opts.lock } : {}),
    fee: { parameters: chain.feeParameters },
    inputs: all,
    outputs,
    change: { output: { flags: 0, branches: [payer.payoutRoot], paths: [[0]] } },
  };
  const plan = prepareTransactionCall(intent);
  const sigs = payer.signPlan(plan, opts.signers);
  if (opts.mutateSigs) opts.mutateSigs(sigs, plan);
  const final = finalizeTransactionCall(plan, sigs);
  return chain.submit(final, { artifacts: [payer.artifact, ...(opts.artifacts ?? [])] });
}

export const heightLock = (h) => (BigInt(h) << 8n) | 1n;
