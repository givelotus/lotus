import { object, type Json, type ObjectValue } from './client.js';

export function node(tag: string, text?: string): HTMLElement {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

export function link(route: string, text: string): HTMLAnchorElement {
  const element = document.createElement('a');
  element.href = '#' + route;
  element.textContent = text;
  return element;
}

function fields(entries: [string, string | HTMLElement][]) {
  const list = node('dl');
  for (const [label, value] of entries) {
    const detail = node('dd');
    detail.append(value);
    list.append(node('dt', label), detail);
  }
  return list;
}

function wireIdentity(label: string, value: Json | undefined, route: string) {
  const id = String(value);
  const anchor = link(route + id, id);
  anchor.setAttribute('aria-label', label + ' ' + id);
  return anchor;
}

function nativeAmount(atoms: Json | undefined): string {
  const exact = BigInt(String(atoms));
  const fraction = (exact % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return (exact / 1_000_000n).toString() + (fraction ? '.' + fraction : '') + ' XPI';
}

function amount(record: ObjectValue) {
  return record.has_token ? String(record.value) + ' asset units' : nativeAmount(record.value);
}

function details(title: string, content: HTMLElement) {
  const disclosure = node('details');
  disclosure.append(node('summary', title), content);
  return disclosure;
}

function blockTime(seconds: Json | undefined): string {
  const timestamp = new Date(Number(seconds) * 1000);
  return Number.isFinite(timestamp.getTime())
    ? timestamp.toISOString().replace('T', ' ').split('.')[0] + ' UTC'
    : String(seconds) + ' Unix seconds';
}

export function recentBlockActivity(blocks: ObjectValue[]) {
  if (blocks.length === 0) return [node('p', 'No blocks on this page.')];

  const transactions = blocks.reduce((count, block) => count + BigInt(String(block.tx_count)), 0n);
  const blockCount = blocks.length === 1 ? '1 block' : blocks.length + ' blocks';
  const transactionCount = transactions + (transactions === 1n ? ' transaction' : ' transactions');
  return [
    node('p', blockCount + ' shown · ' + transactionCount + ' including block rewards'),
    blockRows(blocks),
  ];
}

function blockRows(items: ObjectValue[]) {
  const table = node('table');
  table.className = 'block-list';
  table.setAttribute('aria-label', 'Blocks');
  const head = node('thead');
  const headings = node('tr');
  for (const label of ['Height', 'Transactions', 'Time (UTC)', 'Block hash']) {
    const cell = node('th', label);
    cell.setAttribute('scope', 'col');
    headings.append(cell);
  }
  head.append(headings);
  const body = node('tbody');
  for (const block of items) {
    const row = node('tr');
    const id = String(block.block_id);
    const height = node('td');
    const anchor = link('/blocks/' + id, String(block.height));
    anchor.setAttribute('aria-label', 'Block ' + String(block.height));
    height.append(anchor);
    const hash = node('td');
    const code = node('code', id);
    code.title = id;
    hash.append(code);
    row.append(height, node('td', String(block.tx_count)),
      node('td', blockTime(block.time).replace(/ UTC$/, '')), hash);
    body.append(row);
  }
  table.append(head, body);
  return table;
}

export function blockSummary(record: ObjectValue) {
  const summary: [string, string][] = [
    ['Block height', String(record.height)],
    ['Block time', blockTime(record.time)],
    ['Transactions', String(record.tx_count)],
    ['Confirmations', String(record.confirmations)],
    ['Block finalized', record.finality === 'finalized' ? 'Yes' : 'Unknown'],
  ];
  if (!record.totals) return [fields(summary)];

  const totals = object(record.totals);
  summary.push(
    ['Amount spent', String(totals.spent_atoms)],
    ['Block reward', String(totals.reward_atoms)],
    ['Transaction outputs (including burns)', String(totals.sent_atoms)],
    ['Amount burned', String(totals.burned_atoms)],
  );
  return [fields(summary), node('p', 'Totals can include both Lotus amounts and token units.')];
}

export function blockTransactions(items: ObjectValue[]) {
  const list = node('ul');
  list.className = 'block-transactions';
  for (const transaction of items) {
    const item = node('li');
    const index = String(object(transaction.location).tx_index);
    const label = index === '0' ? 'Block reward transaction' : 'Transaction ' + index;
    const id = String(transaction.txid);
    item.append(link('/transactions/by-id/' + id, label), node('code', id));
    list.append(item);
  }
  return list;
}

export function transactionSummary(record: ObjectValue, raw: HTMLElement) {
  const location = object(record.location);
  const confirmations = String(record.confirmations);
  const status = node('p');
  status.append('Included in ', link('/blocks/' + String(location.block_id), 'block ' + String(location.height)),
    ' · ' + confirmations + (confirmations === '1' ? ' confirmation' : ' confirmations'),
    record.finality === 'finalized' ? ' · Block finalized' : ' · Block finalization unknown');
  const technical = node('div');
  technical.append(fields([
    ['Inputs and outputs', String(record.input_count) + ' inputs · ' + String(record.output_count) + ' outputs'],
    ['Encoded size', String(record.wire_size) + ' bytes'],
    ['Wire hash', wireIdentity('Wire hash', record.txhash, '/transactions/by-hash/')],
  ]), raw);
  return [
    status,
    node('p', 'Network fee unavailable.'),
    fields([['Transaction ID', wireIdentity('Transaction ID', record.txid, '/transactions/by-id/')]]),
    details('Technical details', technical),
  ];
}

const NULL_HASH = /^0{64}$/;

export function hasNormalizedCoinbaseSelector(record: ObjectValue): boolean {
  return record.kind === 'coinbase' && record.prev_index === '4294967295' &&
    typeof record.prev_txid === 'string' && NULL_HASH.test(record.prev_txid);
}

export function inputCard(record: ObjectValue, raw: HTMLElement, witness: HTMLElement, blockHeight?: string) {
  const card = node('article');
  card.className = 'flow-card';
  const desc: [string, string | HTMLElement][] = [];
  const previous = String(record.prev_txid);
  const index = String(record.prev_index);
  let title = 'Block reward';
  if (record.kind === 'spend' || record.kind === 'expired_spend' || record.kind === 'legacy_spend') {
    title = record.kind === 'expired_spend' ? 'Claims an expired coin' : 'Spends a previous output';
    const coin = object(object(record.resolved_coin).output);
    desc.push(['Previous output', link('/outputs/' + previous + '/' + index, previous + ':' + index)],
      ['Value carried in', amount(coin)]);
    if (record.kind === 'spend') desc.push(['Selected spending path', String(record.path_index)]);
  } else if (record.kind === 'mint') {
    title = 'Mints a native asset';
    desc.push(['Asset selector', wireIdentity('Asset', previous, '/assets/')], ['Selector index', index]);
  } else if (hasNormalizedCoinbaseSelector(record)) {
    desc.push(['Block height', blockHeight ?? 'Unknown']);
  } else {
    const parentSelector = NULL_HASH.test(previous)
      ? node('code', 'None (coinbase)')
      : wireIdentity('Parent block', previous, '/blocks/');
    desc.push(['Parent block selector', parentSelector], ['Height selector', index]);
  }
  if (record.kind !== 'expired_spend') desc.push(['Public witnesses', String(record.witness_count)]);
  card.append(node('h4', 'Input ' + String(record.input_index) + ' · ' + title), fields(desc));
  const expanded = details('All input fields', raw);
  if (record.witness_count !== '0') card.append(witness);
  card.append(expanded);
  return card;
}

export function transactionStatusLabel(value: Json | undefined) {
  if (value === 'frozen') return 'Frozen by Snowstorm';
  if (value === 'unconfirmed') return 'Unconfirmed';
  return 'Confirmed';
}

export function outputCard(record: ObjectValue, raw: HTMLElement, detailLink?: HTMLAnchorElement) {
  const card = node('article');
  card.className = 'flow-card';
  const spend = record.spend === null ? undefined : object(record.spend);
  const pendingSpend = record.unconfirmed_spend === undefined ? undefined : object(record.unconfirmed_spend);
  const paths = record.paths as Json[][];
  const branches = record.branches as string[];
  const rows: [string, string | HTMLElement][] = [
    ['Value', amount(record)],
    ['Transaction status', transactionStatusLabel(record.tx_status)],
    ['Spend status', record.is_burn ? 'Burned' : spend
      ? wireIdentity('Spending transaction', object(spend.transaction).txid, '/transactions/by-id/')
      : pendingSpend ? 'A pending transaction spends this output'
      : record.creation === null ? 'No spend observed' : 'Unspent in this snapshot'],
    ['Spending paths', paths.length ? paths.map((path, index) => index + ': [' + path.join(', ') + ']').join(' · ') : 'None'],
  ];
  if (pendingSpend) {
    rows.push(['Pending spend', wireIdentity('Spending transaction', pendingSpend.txid, '/transactions/by-id/')],
      ['Pending spend status', transactionStatusLabel(pendingSpend.tx_status)]);
  }
  if (spend?.expired === true) rows.push(['How it was spent', 'Claimed after expiry']);
  if (record.expiry_height !== undefined) rows.push(['Expires at block', String(record.expiry_height)]);
  if (record.has_token) rows.push(['Asset', wireIdentity('Asset', record.token_id, '/assets/')]);
  if (record.has_state) rows.push(['State root', node('code', String(record.state_root))]);
  const branchList = node('ol');
  branchList.setAttribute('start', '0');
  for (const branch of branches) {
    const item = node('li');
    item.append(node('code', branch));
    branchList.append(item);
  }
  const title = node('h4', detailLink ? undefined : 'Output ' + String(record.out_idx));
  if (detailLink) title.append(detailLink);
  card.append(title, fields(rows),
    details('Ordered branch roots (' + branches.length + ')', branchList),
    details('All output fields', raw));
  return card;
}

const labelAcronyms: Readonly<Record<string, string>> = {
  api: 'API',
  avu: 'AVU',
  bps: 'bps',
  gh: 'GH',
  hs: 'H/s',
  id: 'ID',
  kb: 'kB',
  kwh: 'kWh',
  pct: '%',
  secs: 'seconds',
  tx: 'Tx',
  txhash: 'Wire hash',
  txid: 'TxID',
  usd: 'USD',
  utxos: 'UTXOs',
  xpi: 'XPI',
};

export function formatFieldLabel(key: string): string {
  const words = key.split('_').filter(Boolean);
  if (!words.length) return key;
  return words.map((word, index) => {
    const lower = word.toLowerCase();
    const acronym = Object.hasOwn(labelAcronyms, lower) ? labelAcronyms[lower] : undefined;
    if (acronym !== undefined) return acronym;
    return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
  }).join(' ');
}

export function assetList(data: ObjectValue): HTMLElement[] {
  const items = (data.items as Json[]).map(object);
  if (items.length === 0) return [node('p', 'No tokens or assets indexed yet.')];

  const count = items.length === 1 ? '1 asset shown' : items.length + ' assets shown';
  const summary = node('p', data.exhausted === true ? count : count + ' · More pages available');
  const list = node('ul');
  list.className = 'asset-list';
  for (const item of items) {
    const row = node('li');
    const id = String(item.token_id);
    const firstSeen = object(item.first_seen);
    const events = String(item.event_count);
    const outputs = String(item.output_count);
    const seen = node('span');
    seen.append('First seen in ', link('/blocks/' + String(firstSeen.block_id), 'Block ' + String(firstSeen.height)));
    row.append(
      wireIdentity('Asset', id, '/assets/'),
      seen,
      node('span', events + (events === '1' ? ' event' : ' events')),
      node('span', outputs + (outputs === '1' ? ' output' : ' outputs')),
    );
    list.append(row);
  }
  return [summary, list];
}

const statusReasonLabels: Readonly<Record<string, string>> = {
  ready: 'Ready',
  initializing: 'Initializing',
  catching_up: 'Catching up',
  authority_unknown: 'Authority unknown',
  recovery: 'Recovery',
  busy: 'Busy',
  schema_incomplete: 'Schema incomplete',
  index_error: 'Index error',
};

const capabilityLabels: Readonly<Record<string, string>> = {
  blocks: 'Blocks',
  transactions: 'Transactions',
  transaction_wire: 'Transaction wire',
  outputs: 'Outputs',
  assets: 'Assets',
  asset_events: 'Asset events',
  branches: 'Branches',
  accepted_pool: 'Accepted pool',
  detached_history: 'Detached history',
  finality: 'Finality',
  stats: 'Network stats',
  pool_telemetry: 'Pool telemetry',
  price_oracle: 'Price oracle',
};

function formatAnchor(value: Json | undefined, format: Intl.NumberFormat): string | HTMLElement {
  if (value === null || value === undefined) return 'Unknown / not applicable';
  const anchor = object(value);
  const id = String(anchor.block_id);
  const wrap = node('span');
  wrap.append(link('/blocks/' + id, 'Block ' + format.format(BigInt(String(anchor.height)))), ' · ', node('code', id));
  return wrap;
}

export function indexStatusView(status: ObjectValue): HTMLElement[] {
  const format = new Intl.NumberFormat();
  const formatCount = (value: Json | undefined, unit?: string) => {
    const formatted = format.format(BigInt(String(value)));
    return unit ? formatted + ' ' + unit : formatted;
  };
  const card = (heading: string, rows: [string, string | HTMLElement][]) => {
    const s = node('section');
    s.append(node('h3', heading), fields(rows));
    return s;
  };

  const reason = String(status.reason);
  const reasonLabel = (Object.hasOwn(statusReasonLabels, reason) ? statusReasonLabels[reason] : undefined) ?? formatFieldLabel(reason);
  const readiness = card('Service readiness', [
    ['Status', status.ready === true ? 'Ready' : 'Unavailable'],
    ['Reason', reasonLabel],
    ['API version', String(status.api_version)],
    ['Service epoch', node('code', String(status.service_epoch))],
    ['Generation', status.generation === null ? 'Unknown / not applicable' : formatCount(status.generation)],
  ]);

  const cov = status.coverage === null ? null : object(status.coverage);
  const anchors = card('Chain anchors & coverage', [
    ['Indexed anchor', formatAnchor(status.indexed_anchor, format)],
    ['Authoritative anchor', formatAnchor(status.authoritative_anchor, format)],
    ['Coverage range', cov ? 'Blocks ' + formatCount(cov.from_height) + '–' + formatCount(cov.through_height) : 'Unknown / not applicable'],
    ['Coverage status', cov ? (cov.complete === true ? 'Complete' : 'Incomplete') + ' (' + formatFieldLabel(String(cov.scope)).toLowerCase() + ')' : 'Unknown / not applicable'],
  ]);

  const bind = object(status.binding);
  const bindingCard = card('Network binding', [
    ['Chain ID', node('code', String(bind.chain_id))],
    ['Genesis block', wireIdentity('Genesis block', bind.genesis, '/blocks/')],
    ['Index profile ID', node('code', String(bind.profile_id))],
  ]);

  const caps = object(status.capabilities);
  const capRows: [string, string | HTMLElement][] = Object.entries(caps).map(([key, enabled]) => [
    (Object.hasOwn(capabilityLabels, key) ? capabilityLabels[key] : undefined) ?? formatFieldLabel(key),
    enabled === true ? 'Enabled' : 'Disabled',
  ]);
  const capabilitiesCard = card('Capabilities', capRows);

  const limits = object(status.limits);
  const blockLimit = status.block_size_limit ? object(status.block_size_limit) : null;
  const limitsCard = card('Service limits', [
    ...(blockLimit ? [['Max next block size', formatCount(blockLimit.limit, 'bytes')] as [string, string]] : []),
    ['Max request size', formatCount(limits.request_bytes, 'bytes')],
    ['Max response size', formatCount(limits.response_bytes, 'bytes')],
    ['Max page size', formatCount(limits.page_size, 'records')],
    ['Max cursor size', formatCount(limits.cursor_bytes, 'bytes')],
    ['Max wire chunk', formatCount(limits.wire_chunk_bytes, 'bytes')],
    ['Max examined records', formatCount(limits.examined_records)],
    ['Max key reads', formatCount(limits.key_reads)],
  ]);

  return [readiness, anchors, bindingCard, capabilitiesCard, limitsCard];
}
