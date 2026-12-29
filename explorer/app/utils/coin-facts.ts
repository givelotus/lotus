// What a coin (a transaction output, or the one an input spends) says about
// itself, as facts for FactList. Only what applies is listed: no "no token",
// all-zero hash or "not applicable". The API answer behind each page has the rest.
import { object, type Json, type ObjectValue } from '~~/src/client';
import { hasNormalizedCoinbaseSelector, transactionStatusLabel } from '~~/src/records';
import { outputAddress } from '~~/src/address-watches';
import type { NodeHashOrder } from '~~/src/address-codec';
import type { Fact } from '~/components/FactList.vue';

export interface CoinFacts {
  /** Hashes and addresses, which need the width. */
  hashes: Fact[];
  /** Short facts that sit side by side. */
  short: Fact[];
}
export interface AddressFormat { hrp: string; hashOrder: NodeHashOrder }

const NULL_HASH = /^0{64}$/;
const FINAL_SEQUENCE = '4294967295';
export const grouped = (value: Json | undefined) => BigInt(String(value)).toLocaleString('en-US');
const blockFact = (label: string, at: ObjectValue): Fact => ({ label, value: grouped(at.height), to: '/block/' + String(at.block_id) });

/** Who can spend a coin and what it carries. `omit` is a hash the page names already. */
function coinHashes(coin: ObjectValue, format: AddressFormat, omit?: string): Fact[] {
  const branches = coin.branches as string[];
  const out: Fact[] = [];
  const address = outputAddress(coin, format.hrp, format.hashOrder);
  if (branches.length !== 1 || branches[0] !== omit) {
    if (address) out.push({ label: 'Address', value: address, to: '/address/' + address, mono: true });
    else branches.forEach((root, i) => out.push({ label: branches.length > 1 ? 'Branch ' + i : 'Branch', value: root, to: '/branches?root=' + root, mono: true }));
  }
  // The genesis output that returns Satoshi's coins has no branch: its script holds the key that can spend it.
  if (coin.is_legacy) out.push({ label: 'Spending script', value: String(coin.legacy_script), mono: true });
  if (coin.has_token && coin.token_id !== omit) out.push({ label: 'Token', value: String(coin.token_id), to: '/token/' + String(coin.token_id), mono: true });
  if (coin.has_state) out.push({ label: 'State root', value: String(coin.state_root), mono: true });
  return out;
}

/** The branches each spending path needs, unless there is one path of one branch. */
function pathFacts(coin: ObjectValue): Fact[] {
  const paths = coin.paths as string[][];
  if (!paths.length || (paths.length === 1 && paths[0]!.length === 1 && (coin.branches as Json[]).length === 1)) return [];
  return [{ label: 'Spending paths', value: paths.map((path, i) => i + ': ' + (path.length > 1 ? 'branches ' : 'branch ') + path.join(', ')).join(' · ') }];
}

export function outputFacts(output: ObjectValue, format: AddressFormat, omit?: string): CoinFacts {
  const hashes = coinHashes(output, format, omit), short: Fact[] = [];
  const spend = output.spend ? object(output.spend) : null;
  const pending = output.unconfirmed_spend ? object(output.unconfirmed_spend) : null;
  if (spend) {
    const by = object(spend.transaction);
    hashes.push({ label: 'Spent by', value: String(by.txid), to: '/tx/' + String(by.txid), mono: true });
    short.push({ ...blockFact('Spent in block', by), title: 'By input ' + String(spend.input_index) });
    if (spend.expired === true) short.push({ label: 'How', value: 'Claimed after expiry' });
  }
  if (pending) {
    hashes.push({ label: 'Spent by', value: String(pending.txid), to: '/tx/' + String(pending.txid), mono: true });
    if (pending.tx_status === 'frozen') short.push({ label: 'Spend', value: transactionStatusLabel('frozen') });
  }
  if (output.expiry_height !== undefined) short.push({ label: 'Expires at block', value: grouped(output.expiry_height) });
  short.push(...pathFacts(output));
  return { hashes, short };
}

export function inputFacts(input: ObjectValue, format: AddressFormat, blockHeight?: string): CoinFacts {
  const hashes: Fact[] = [], short: Fact[] = [];
  const previous = String(input.prev_txid), index = String(input.prev_index);
  const outpoint = (label: string): Fact => ({ label, value: previous + ':' + index, to: '/output/' + previous + '/' + index, mono: true });
  const resolved = input.resolved_coin ? object(input.resolved_coin) : {};
  if (resolved.output) {
    const coin = object(resolved.output);
    hashes.push(...coinHashes(coin, format), outpoint('Spends'));
    if (coin.creation) short.push(blockFact('From block', object(coin.creation)));
    const paths = pathFacts(coin);
    short.push(...paths);
    if (paths.length && input.path_index) short.push({ label: 'Path used', value: String(input.path_index) });
  } else if (input.kind === 'read') hashes.push(outpoint('Reads'));
  else if (input.kind === 'mint') {
    hashes.push({ label: 'Token', value: previous, to: '/token/' + previous, mono: true });
    short.push({ label: 'Selector index', value: index });
  } else if (input.kind === 'legacy_coinbase') {
    // A coin of the Bitcoin chain, so there is no page to link to.
    hashes.push({ ...outpoint('Spends'), to: undefined });
  } else {
    if (!NULL_HASH.test(previous)) hashes.push({ label: 'Parent', value: previous, to: '/block/' + previous, mono: true });
    if (!hasNormalizedCoinbaseSelector(input) && index !== FINAL_SEQUENCE && index !== blockHeight) short.push({ label: 'Height selector', value: index });
  }
  if (input.sequence !== FINAL_SEQUENCE) short.push({ label: 'Sequence', value: String(input.sequence) });
  return { hashes, short };
}
