// Keys, sizes and signing for the extension vault, over the pinned @frank/nakamoto Lotus v2 code.
//
// This mirrors Frank's packages/wallet/lotus (network.ts `signKeyhashTransaction`,
// `keyhashTransactionSize`; wallet.ts `planLotusOutputs`, BIP44 m/44'/10605'/0'). The payment
// outputs come from Frank's commitment module (#frank-lotus-commitment): the payee at index 0
// and, for an x402 lotus-xpi payment, the zero-value IS_BURN output whose only branch is the
// quote commitment at index 1 (x402-lotus C-17). Change follows them.
import {
  deriveHdPath, deriveHdPrivate, hdPrivateFromSeed, privateKeyFromSecretBytes, publicFromPrivate, signingKey,
} from '@frank/nakamoto';
import {
  LOTUS_V2_REGTEST, encodeLotusV2KeyhashAddress, encodeLotusV2Output, lotusV2BranchLeaf, lotusV2Keyhash,
  lotusV2KeyhashTemplate, lotusV2TemplatePaymentSize, signLotusV2Transaction,
} from '@frank/nakamoto/lotus-v2';
import { lotusPaymentOutputs } from '#frank-lotus-commitment';

export const CHAIN = LOTUS_V2_REGTEST;
export const ACCOUNT_PATH = "m/44'/10605'/0'";
/** Atoms per byte of the complete signed transaction (the node's minimum relay fee). */
export const FEE_PER_BYTE = 1n;
/** No spendable output below this is made. */
export const DUST_ATOMS = 546n;
export const COINBASE_MATURITY = 100;

export const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
export function fromHex(text, length) {
  if (typeof text !== 'string' || !/^(?:[0-9a-f]{2})*$/.test(text) || (length !== undefined && text.length !== length * 2)) {
    throw new Error(`Expected lowercase hex${length === undefined ? '' : ` of ${length} bytes`}`);
  }
  return Uint8Array.from(text.match(/../g) ?? [], b => parseInt(b, 16));
}

function xOnlyKey(secret) {
  const key = privateKeyFromSecretBytes(secret, true);
  if (!key.ok) throw new Error(`Invalid Lotus key: ${key.error.code}`);
  const point = publicFromPrivate(key.value);
  key.value.bytes.fill(0);
  if (!point.ok) throw new Error(`Invalid Lotus key: ${point.error.code}`);
  return Uint8Array.from(point.value.xOnly);
}

/** The type-1 keyhash address, branch root (hex) and spend template of an x-only key. */
export function keyhashDestination(xOnly) {
  const template = lotusV2KeyhashTemplate(xOnly);
  return {
    address: encodeLotusV2KeyhashAddress(CHAIN, lotusV2Keyhash(xOnly)),
    root: toHex(lotusV2BranchLeaf(CHAIN, template.script)),
    template,
  };
}

/**
 * The vault's keys: receive `m/44'/10605'/0'/0/0` and change `m/44'/10605'/0'/1/0`, the first
 * receive and change keys of a Frank/Vase Lotus wallet on the same seed. The caller wipes the
 * returned secrets.
 */
export function vaultKeys(seed) {
  const master = hdPrivateFromSeed(seed);
  if (!master.ok) throw new Error('Invalid wallet seed');
  const account = deriveHdPath(master.value, ACCOUNT_PATH);
  if (!account.ok) throw new Error('Invalid account path');
  const at = (chain, index) => {
    const branch = deriveHdPrivate(account.value, chain);
    if (!branch.ok) throw new Error('Derivation failed');
    const node = deriveHdPrivate(branch.value, index);
    if (!node.ok) throw new Error('Derivation failed');
    const secret = Uint8Array.from(node.value.privateKey.bytes);
    return { secret, ...keyhashDestination(xOnlyKey(secret)) };
  };
  return { receive: at(0, 0), change: at(1, 0) };
}

function toNakamotoOutput(spec) {
  if (spec.kind === 'burn') {
    if (spec.branches.length === 0 || spec.branches.length > 16) throw new Error('An IS_BURN output needs 1..16 branches');
    return { value: spec.value, burn: true, branches: spec.branches.map(b => fromHex(b, 32)), paths: [] };
  }
  return { value: spec.value, branches: [fromHex(spec.root, 32)], paths: [[0]] };
}

const ANY_TEMPLATE = lotusV2KeyhashTemplate(new Uint8Array(32));
const ONE_SPENDABLE_BYTES = encodeLotusV2Output({ value: 0n, branches: [new Uint8Array(32)], paths: [[0]] }).length;

/** Exact signed size of `inputCount` keyhash inputs into `outputs` (FULL signatures). */
export function transactionSize(inputCount, outputs) {
  const outputBytes = outputs.reduce((sum, spec) => sum + encodeLotusV2Output(toNakamotoOutput(spec)).length, 0);
  return lotusV2TemplatePaymentSize(ANY_TEMPLATE, inputCount, 1) - ONE_SPENDABLE_BYTES + outputBytes;
}

/** The outputs of one payment before change (Frank's order: payee, then commitment). */
export function paymentOutputs({ payeeRoot, value, commitment }) {
  return lotusPaymentOutputs({ recipientRoot: payeeRoot, value, commitment });
}

/**
 * Largest coins first until the outputs and the fee are covered. With a remainder of at least
 * dust, a change output to `changeRoot` is added; a smaller remainder goes to the fee.
 */
export function planPayment(coins, outputs, changeRoot) {
  let target = 0n;
  for (const output of outputs) {
    if (output.kind !== 'burn' && output.value < DUST_ATOMS) {
      throw new RangeError(`Amount is below the network minimum of ${DUST_ATOMS} atoms`);
    }
    target += output.value;
  }
  const withChange = [...outputs, { kind: 'spendable', value: 0n, root: changeRoot }];
  const inputs = [];
  let total = 0n;
  for (const coin of [...coins].sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1))) {
    inputs.push(coin);
    total += coin.value;
    const feeWithChange = BigInt(transactionSize(inputs.length, withChange)) * FEE_PER_BYTE;
    if (total >= target + feeWithChange + DUST_ATOMS) {
      const change = total - target - feeWithChange;
      return { inputs, fee: feeWithChange, outputs: [...outputs, { kind: 'spendable', value: change, root: changeRoot }] };
    }
    const feeWithout = BigInt(transactionSize(inputs.length, outputs)) * FEE_PER_BYTE;
    if (total >= target + feeWithout) return { inputs, fee: total - target, outputs: [...outputs] };
  }
  throw new Error('Insufficient funds for this amount and its network fee');
}

/**
 * Sign a native v7 transaction: every input a type-1 keyhash coin `{ txid, outIdx, value, secret }`,
 * outputs as specs. Returns the wire-order TxID (what x402 calls `txid`), TxHash and raw hex.
 */
export function signTransaction({ inputs, outputs }, aux = crypto.getRandomValues(new Uint8Array(32))) {
  if (inputs.length === 0 || outputs.length === 0) throw new Error('A transaction needs an input and an output');
  const totalIn = inputs.reduce((sum, input) => sum + input.value, 0n);
  const totalOut = outputs.reduce((sum, output) => sum + output.value, 0n);
  if (totalOut > totalIn) throw new Error('Outputs exceed inputs');
  try {
    const spends = inputs.map(spend => {
      const key = privateKeyFromSecretBytes(spend.secret, true);
      if (!key.ok) throw new Error(`Invalid Lotus key: ${key.error.code}`);
      const signer = signingKey('schnorr', { key: key.value, aux });
      key.value.bytes.fill(0);
      if (!signer.ok) throw new Error(`Invalid Lotus key: ${signer.error.code}`);
      const destination = keyhashDestination(signer.value.publicKey);
      return {
        prevTxid: fromHex(spend.txid, 32),
        prevIndex: spend.outIdx,
        coin: toNakamotoOutput({ kind: 'spendable', value: spend.value, root: destination.root }),
        template: destination.template,
        signer: signer.value,
      };
    });
    const signed = signLotusV2Transaction({ chain: CHAIN, inputs: spends, outputs: outputs.map(toNakamotoOutput) });
    const expected = transactionSize(spends.length, outputs);
    if (signed.raw.length !== expected) throw new Error(`Unexpected transaction size (${signed.raw.length} !== ${expected})`);
    return { txid: toHex(signed.txid), txhash: toHex(signed.txhash), raw: toHex(signed.raw), size: signed.raw.length };
  } finally {
    aux.fill(0);
  }
}
