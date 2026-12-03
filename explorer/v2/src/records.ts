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

export function networkOverview(blocks: ObjectValue[], height: string) {
  const summary = node('div');
  summary.className = 'network-summary';
  const format = new Intl.NumberFormat();
  const card = (title: string, text: string) => {
    const section = node('section');
    section.append(node('h3', title), node('p', text));
    summary.append(section);
  };
  card('Indexed height', format.format(BigInt(height)));
  const latest = blocks[0];
  const earliest = blocks.at(-1);
  if (latest) {
    card('Latest block', blockTime(latest.time));
    const transactions = blocks.reduce((sum, block) => sum + BigInt(String(block.tx_count)), 0n);
    card('Transactions in latest ' + blocks.length + ' blocks', format.format(transactions));
  }
  if (latest && earliest && blocks.length > 1) {
    const span = Number(latest.time) - Number(earliest.time);
    if (span > 0) card('Recent average block interval', format.format(Math.round(span / (blocks.length - 1))) + ' seconds');
  }
  return summary;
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
  const list = node('ul');
  list.className = 'block-list';
  for (const block of items) {
    const row = node('li');
    const id = String(block.block_id);
    row.append(link('/blocks/' + id, 'Block ' + String(block.height)),
      node('span', String(block.tx_count) + (block.tx_count === '1' ? ' transaction' : ' transactions')),
      node('span', blockTime(block.time)),
      node('code', id));
    list.append(row);
  }
  return list;
}

export function blockSummary(record: ObjectValue) {
  const confirmations = String(record.confirmations);
  return [fields([
    ['Block height', String(record.height)],
    ['Block time', blockTime(record.time)],
    ['Transactions', String(record.tx_count)],
    ['Confirmations', confirmations],
  ])];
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
    ' · ' + confirmations + (confirmations === '1' ? ' confirmation' : ' confirmations'));
  const technical = node('div');
  technical.append(fields([
    ['Inputs and outputs', String(record.input_count) + ' inputs · ' + String(record.output_count) + ' outputs'],
    ['Encoded size', String(record.wire_size) + ' bytes'],
    ['Wire hash', wireIdentity('Wire hash', record.txhash, '/transactions/by-hash/')],
  ]), raw);
  return [
    status,
    node('p', 'Network fee unavailable. This explorer can’t check finality yet.'),
    fields([['Transaction ID', wireIdentity('Transaction ID', record.txid, '/transactions/by-id/')]]),
    details('Technical details', technical),
  ];
}

const NULL_HASH = /^0{64}$/;

export function inputCard(record: ObjectValue, raw: HTMLElement, witness: HTMLElement) {
  const card = node('article');
  card.className = 'flow-card';
  const desc: [string, string | HTMLElement][] = [];
  const previous = String(record.prev_txid);
  const index = String(record.prev_index);
  let title = 'Block reward';
  if (record.kind === 'spend') {
    title = 'Spends a previous output';
    const coin = object(object(record.resolved_coin).output);
    desc.push(['Previous output', link('/outputs/' + previous + '/' + index, previous + ':' + index)],
      ['Value carried in', amount(coin)], ['Selected spending path', String(record.path_index)]);
  } else if (record.kind === 'mint') {
    title = 'Mints a native asset';
    desc.push(['Asset selector', wireIdentity('Asset', previous, '/assets/')], ['Selector index', index]);
  } else {
    const parentSelector = NULL_HASH.test(previous)
      ? node('code', 'None (coinbase)')
      : wireIdentity('Parent block', previous, '/blocks/');
    desc.push(['Parent block selector', parentSelector], ['Height selector', index]);
  }
  desc.push(['Public witnesses', String(record.witness_count)]);
  card.append(node('h4', 'Input ' + String(record.input_index) + ' · ' + title), fields(desc));
  const expanded = details('All input fields', raw);
  if (record.witness_count !== '0') card.append(witness);
  card.append(expanded);
  return card;
}

export function outputCard(record: ObjectValue, raw: HTMLElement, detailLink?: HTMLAnchorElement) {
  const card = node('article');
  card.className = 'flow-card';
  const spend = record.spend === null ? undefined : object(record.spend);
  const paths = record.paths as Json[][];
  const branches = record.branches as string[];
  const rows: [string, string | HTMLElement][] = [
    ['Value', amount(record)],
    ['Spend status', record.is_burn ? 'Burned' : spend ? wireIdentity('Spending transaction', object(spend.transaction).txid, '/transactions/by-id/') : 'Unspent in this snapshot'],
    ['Spending paths', paths.length ? paths.map((path, index) => index + ': [' + path.join(', ') + ']').join(' · ') : 'None'],
  ];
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
