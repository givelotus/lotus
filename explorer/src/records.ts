import { ApiError, object, type Client, type Json, type ObjectValue } from './client.js';
import { nativeTicker } from './network-base.js';
import { mempoolCloudElement } from './mempool-cloud.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgIcon(paths: string[], size = 14): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

const COPY_PATHS = ['M9 9h10v10H9z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'];
const CHECK_PATHS = ['M20 6 9 17l-5-5'];

export function copyButton(value: string, label: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'copy-btn';
  btn.setAttribute('aria-label', 'Copy ' + label);
  btn.title = 'Copy ' + label;
  btn.append(svgIcon(COPY_PATHS, 14));
  let timer: ReturnType<typeof setTimeout> | undefined;
  btn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const markCopied = () => {
      btn.dataset.copied = 'true';
      btn.replaceChildren(svgIcon(CHECK_PATHS, 14));
      clearTimeout(timer);
      timer = setTimeout(() => {
        delete btn.dataset.copied;
        btn.replaceChildren(svgIcon(COPY_PATHS, 14));
      }, 1600);
    };
    const clip = globalThis.navigator?.clipboard;
    if (clip?.writeText) {
      void clip.writeText(value).then(markCopied, markCopied);
    } else {
      markCopied();
    }
  });
  return btn;
}

export function copyableWrap(content: HTMLElement, value: string, label: string): HTMLElement {
  const wrap = node('span');
  wrap.className = 'copyable-id';
  wrap.append(content, copyButton(value, label));
  return wrap;
}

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

function wireIdentity(label: string, value: Json | undefined, route: string) {
  const id = String(value);
  const anchor = link(route + id, id);
  anchor.className = 'id-pill';
  anchor.setAttribute('aria-label', label + ' ' + id);
  return copyableWrap(anchor, id, label);
}

export function nativeAmount(atoms: Json | undefined, ticker: string = nativeTicker()): string {
  const exact = BigInt(String(atoms));
  const fraction = (exact % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return (exact / 1_000_000n).toLocaleString('en-US') + (fraction ? '.' + fraction : '') + ' ' + ticker;
}

export function amount(record: ObjectValue) {
  return record.has_token ? BigInt(String(record.value)).toLocaleString('en-US') + ' token units' : nativeAmount(record.value);
}

function blockTime(seconds: Json | undefined): string {
  const timestamp = new Date(Number(seconds) * 1000);
  return Number.isFinite(timestamp.getTime())
    ? timestamp.toISOString().replace('T', ' ').split('.')[0] + ' UTC'
    : String(seconds) + ' Unix seconds';
}

const BLOCK_STRIP_KEY = 'lotus-explorer-block-strip';

function readBlockStripPref(): boolean {
  try {
    return globalThis.window?.localStorage?.getItem(BLOCK_STRIP_KEY) === 'on';
  } catch {
    return false;
  }
}

function writeBlockStripPref(enabled: boolean): void {
  try {
    globalThis.window?.localStorage?.setItem(BLOCK_STRIP_KEY, enabled ? 'on' : 'off');
  } catch { /* Ignore unavailable storage. */ }
}

/** "1.2 kB": decimal units, the same on every page. */
export function formatBytes(raw: Json | undefined): string {
  const bytes = Number(raw);
  if (!Number.isFinite(bytes) || bytes < 0) return String(raw ?? '0') + ' B';
  if (bytes < 1000) return Math.round(bytes) + ' B';
  if (bytes < 1_000_000) return (bytes / 1000).toFixed(1) + ' kB';
  return (bytes / 1_000_000).toFixed(2) + ' MB';
}

export function formatRelativeAge(seconds: Json | undefined, now = Date.now()): string {
  const ts = Number(seconds);
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  const diff = Math.floor(now / 1000) - ts;
  if (diff < 0) return 'just now';
  if (diff < 60) return diff + 's ago';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  if (diff < 86400 * 30) return Math.floor(diff / 86400) + 'd ago';
  return blockTime(seconds).split(' ')[0] ?? '—';
}

export interface MempoolSnapshot {
  tx_count: string;
  bytes: string;
  /** Null when the node publishes no minimum fee rate. */
  min_fee_per_kb_atoms: string | null;
}

const DEFAULT_BLOCK_CAPACITY_BYTES = 1_000_000;

export function parseMempool(raw: MempoolSnapshot | Json | undefined): MempoolSnapshot | null {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as ObjectValue;
  const fee = o.min_fee_per_kb_atoms;
  if (typeof o.tx_count !== 'string' || typeof o.bytes !== 'string' || (fee !== null && typeof fee !== 'string')) return null;
  if (!/^(0|[1-9][0-9]*)$/.test(o.tx_count) || !/^(0|[1-9][0-9]*)$/.test(o.bytes) || (fee !== null && !/^(0|[1-9][0-9]*)$/.test(fee))) return null;
  return { tx_count: o.tx_count, bytes: o.bytes, min_fee_per_kb_atoms: fee };
}

export function formatFeeRate(atomsPerKb: string): string {
  const atoms = BigInt(atomsPerKb);
  if (atoms >= 1_000_000n) {
    const whole = atoms / 1_000_000n;
    const fraction = (atoms % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
    return new Intl.NumberFormat('en-US').format(whole) + (fraction ? '.' + fraction : '') + ' ' + nativeTicker() + '/kB';
  }
  return new Intl.NumberFormat('en-US').format(atoms) + ' drops/kB';
}

function mempoolFillPercent(bytesRaw: string, capacityBytes = DEFAULT_BLOCK_CAPACITY_BYTES): number {
  const bytes = Number(bytesRaw);
  if (!Number.isFinite(bytes) || bytes <= 0 || capacityBytes <= 0) return 0;
  return Math.min(100, Math.max(4, Math.round((bytes / capacityBytes) * 100)));
}

function mempoolFillBar(bytesRaw: string, capacityBytes = DEFAULT_BLOCK_CAPACITY_BYTES): HTMLElement {
  const pct = mempoolFillPercent(bytesRaw, capacityBytes);
  const track = node('div');
  track.className = 'mempool-fill-track';
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', 'Queued block fill');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', String(pct));
  track.title = formatBytes(bytesRaw) + ' queued (' + pct + '% of 1 MB reference block)';
  const fill = node('div');
  fill.className = 'mempool-fill-bar';
  fill.style.width = pct + '%';
  track.append(fill);
  return track;
}

function mempoolCloud(mempool: MempoolSnapshot, variant: 'overview' | 'strip', height: number): HTMLElement {
  return mempoolCloudElement({
    txCount: Number(mempool.tx_count),
    bytes: Number(mempool.bytes),
    minFeePerKbAtoms: mempool.min_fee_per_kb_atoms ?? undefined,
  }, { variant, height });
}

export function txCountText(count: string | number): string {
  return new Intl.NumberFormat('en-US').format(BigInt(count)) + (String(count) === '1' ? ' tx' : ' txs');
}

export function mempoolStripCard(mempool: MempoolSnapshot, capacityBytes = DEFAULT_BLOCK_CAPACITY_BYTES): HTMLElement {
  const card = link('/live', '');
  card.className = 'block-strip-card block-strip-mempool';
  card.dataset.mempoolCard = 'true';

  const top = node('div');
  top.className = 'block-strip-top';
  const title = node('span', 'Next block');
  title.className = 'block-strip-height mempool-title';
  const pill = node('span', 'Mempool');
  pill.className = 'mempool-pill';
  top.append(title, pill);

  const txLabel = txCountText(mempool.tx_count);
  const meta = node('div');
  meta.className = 'block-strip-meta';
  meta.append(
    node('span', txLabel),
    node('span', formatBytes(mempool.bytes)),
  );

  const foot = node('div');
  foot.className = 'block-strip-foot';
  if (mempool.min_fee_per_kb_atoms !== null) {
    const fee = node('span', 'Min ' + formatFeeRate(mempool.min_fee_per_kb_atoms));
    fee.className = 'mempool-fee';
    foot.append(fee);
  }

  card.append(top, meta);
  // The dots and the bar only say something when transactions are waiting.
  if (mempool.tx_count !== '0') {
    meta.before(mempoolCloud(mempool, 'strip', 42));
    card.append(mempoolFillBar(mempool.bytes, capacityBytes));
  }
  card.append(foot);
  return card;
}

export function mempoolOverviewCard(mempool: MempoolSnapshot, capacityBytes = DEFAULT_BLOCK_CAPACITY_BYTES): HTMLElement {
  const card = link('/live', '');
  card.className = 'analytics-card mempool-overview-card';
  card.dataset.mempoolOverview = 'true';

  const head = node('div');
  head.className = 'mempool-overview-head';
  const title = node('span', 'Next block (Mempool)');
  title.className = 'analytics-card-title';
  const pill = node('span', 'Live');
  pill.className = 'mempool-pill';
  head.append(title, pill);

  const empty = mempool.tx_count === '0';
  const main = node('strong', empty ? 'No transactions waiting' : txCountText(mempool.tx_count) + ' · ' + formatBytes(mempool.bytes));
  main.className = 'analytics-card-value';

  card.append(head, main);
  if (!empty) card.append(mempoolCloud(mempool, 'overview', 96), mempoolFillBar(mempool.bytes, capacityBytes));
  if (mempool.min_fee_per_kb_atoms !== null) {
    const detail = node('span', 'Min fee ' + formatFeeRate(mempool.min_fee_per_kb_atoms));
    detail.className = 'analytics-card-detail';
    card.append(detail);
  }
  return card;
}

export function setStripMempool(strip: HTMLElement, rawMempool: MempoolSnapshot | Json | null | undefined): void {
  strip.querySelector('[data-mempool-card="true"]')?.remove();
  const mempool = parseMempool(rawMempool);
  if (!mempool) return;
  strip.prepend(mempoolStripCard(mempool));
}

function blockStripCard(block: ObjectValue, isLatest: boolean): HTMLElement {
  const id = String(block.block_id);
  const card = link('/blocks/' + id, '');
  card.className = isLatest ? 'block-strip-card is-latest' : 'block-strip-card';
  card.setAttribute('aria-label', 'Block ' + String(block.height));

  const top = node('div');
  top.className = 'block-strip-top';
  const height = node('span', '#' + String(block.height));
  height.className = 'block-strip-height';
  const age = node('span', formatRelativeAge(block.time));
  age.className = 'block-strip-age';
  top.append(height, age);

  const txCount = String(block.tx_count);
  const meta = node('div');
  meta.className = 'block-strip-meta';
  meta.append(
    node('span', txCount + (txCount === '1' ? ' tx' : ' txs')),
    node('span', formatBytes(block.size)),
  );

  const foot = node('div');
  foot.className = 'block-strip-foot';
  const totals = block.totals && typeof block.totals === 'object' && !Array.isArray(block.totals) ? object(block.totals) : undefined;
  if (totals && typeof totals.reward_atoms === 'string') {
    const reward = node('span', nativeAmount(totals.reward_atoms));
    reward.className = 'block-strip-reward';
    foot.append(reward);
  } else if (totals && typeof totals.genesis_output_atoms === 'string') {
    const genesis = node('span', 'Genesis');
    genesis.className = 'block-strip-reward';
    foot.append(genesis);
  } else {
    const conf = String(block.confirmations ?? '1');
    const confBadge = node('span', conf + (conf === '1' ? ' conf' : ' confs'));
    confBadge.className = 'block-strip-conf';
    foot.append(confBadge);
  }

  card.append(top, meta, foot);
  return card;
}

function blockStrip(items: ObjectValue[], mempool?: MempoolSnapshot | null): HTMLElement {
  const strip = node('div');
  strip.className = 'block-strip';
  strip.setAttribute('role', 'region');
  strip.setAttribute('aria-label', 'Recent blocks visual strip');
  if (mempool) strip.append(mempoolStripCard(mempool));
  for (let i = 0; i < items.length; i++) {
    strip.append(blockStripCard(items[i]!, i === 0));
  }
  return strip;
}

function formatBlockActivitySummary(blockTotal: number, txTotal: bigint) {
  const blockCount = blockTotal === 1 ? '1 block' : blockTotal + ' blocks';
  const transactionCount = txTotal + (txTotal === 1n ? ' transaction' : ' transactions');
  return blockCount + ' shown · ' + transactionCount + ' including block rewards';
}

export function recentBlockActivity(blocks: ObjectValue[], rawMempool?: MempoolSnapshot | Json | null) {
  if (blocks.length === 0) return [node('p', 'No blocks on this page.')];

  const transactions = blocks.reduce((count, block) => count + BigInt(String(block.tx_count)), 0n);

  let stripEnabled = readBlockStripPref();
  const bar = node('div');
  bar.className = 'block-activity-bar';
  bar.dataset.blockCount = String(blocks.length);
  bar.dataset.txCount = String(transactions);
  const summary = node('p', formatBlockActivitySummary(blocks.length, transactions));
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'block-strip-toggle';
  const syncToggle = () => {
    toggle.setAttribute('aria-pressed', String(stripEnabled));
    toggle.textContent = stripEnabled ? 'Block strip: On' : 'Block strip: Off';
  };
  syncToggle();
  const strip = blockStrip(blocks, parseMempool(rawMempool));
  strip.hidden = !stripEnabled;
  toggle.addEventListener('click', () => {
    stripEnabled = !stripEnabled;
    writeBlockStripPref(stripEnabled);
    strip.hidden = !stripEnabled;
    syncToggle();
  });
  bar.append(summary, toggle);

  return [
    bar,
    strip,
    blockRows(blocks),
  ];
}

// "11.81M XPI": a block reward read at a glance; the exact amount is its title.
export function compactNativeAmount(atoms: string): string {
  const whole = Number(BigInt(atoms) / 1_000_000n) + Number(BigInt(atoms) % 1_000_000n) / 1e6;
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 4 }).format(whole) + ' ' + nativeTicker();
}

/**
 * Shows a block's reward in its latest-blocks row once the block detail has it.
 * The genesis block has outputs but no reward: its cell reads "Genesis".
 */
export function setBlockReward(root: ParentNode, blockId: string, totals: Json | undefined): void {
  if (!totals || typeof totals !== 'object' || Array.isArray(totals)) return;
  const reward = totals.reward_atoms, genesis = totals.genesis_output_atoms;
  const amount = /^(0|[1-9][0-9]{0,38})$/;
  let text: string, title: string;
  if (typeof reward === 'string' && amount.test(reward)) [text, title] = [compactNativeAmount(reward), nativeAmount(reward)];
  else if (reward === null && typeof genesis === 'string' && amount.test(genesis)) [text, title] = ['Genesis', 'Genesis outputs ' + nativeAmount(genesis)];
  else return;
  for (const cell of Array.from(root.querySelectorAll<HTMLElement>('[data-reward-for]'))) {
    if (cell.dataset.rewardFor !== blockId) continue;
    const [amount, unit] = text.split(' ');
    cell.replaceChildren(amount!, ...(unit ? [wideOnly(' ' + unit)] : []));
    cell.title = title;
  }
}

/** A block hash that keeps its end when space is short: every block hash starts with zeros. */
function tailHash(id: string): HTMLElement {
  const code = node('code');
  code.className = 'tail-hash';
  code.title = id;
  const start = node('span', id.slice(0, -8));
  start.className = 'tail-hash__start';
  code.append(start, node('span', id.slice(-8)));
  return code;
}

function wideOnly(text: string): HTMLElement {
  const part = node('span', text);
  part.className = 'wide-only';
  return part;
}

/** "2026-12-29 19:05:04"; a phone leaves out the year and the seconds. */
function timeCell(time: string): HTMLElement {
  const cell = node('td');
  cell.append(wideOnly(time.slice(0, 5)), time.slice(5, 16), wideOnly(time.slice(16)));
  return cell;
}

function ageCell(time: Json | undefined): HTMLElement {
  const cell = node('td'), age = formatRelativeAge(time);
  if (age.endsWith(' ago')) cell.append(age.slice(0, -4), wideOnly(' ago'));
  else cell.textContent = age;
  return cell;
}

function blockTableRow(block: ObjectValue) {
  const row = node('tr');
  const id = String(block.block_id);
  const height = node('td');
  const anchor = link('/blocks/' + id, String(block.height));
  anchor.setAttribute('aria-label', 'Block ' + String(block.height));
  height.append(anchor);
  const hashCell = node('td');
  hashCell.append(copyableWrap(tailHash(id), id, 'block hash'));
  const reward = node('td', '—');
  reward.dataset.rewardFor = id;
  row.append(height, ageCell(block.time), node('td', String(block.tx_count)), node('td', formatBytes(block.size)), reward,
    timeCell(blockTime(block.time).replace(/ UTC$/, '')), hashCell);
  (row.children[1] as HTMLElement).title = blockTime(block.time);
  setBlockReward(row, id, block.totals);
  return row;
}

export function appendBlockActivity(section: HTMLElement, blocks: ObjectValue[]) {
  if (blocks.length === 0) return;
  const body = section.querySelector<HTMLTableSectionElement>('table.block-list tbody');
  if (body) {
    for (const block of blocks) body.append(blockTableRow(block));
  }
  const strip = section.querySelector<HTMLElement>('.block-strip');
  if (strip) {
    for (const block of blocks) strip.append(blockStripCard(block, false));
  }
  const bar = section.querySelector<HTMLElement>('.block-activity-bar');
  if (bar) {
    const prevBlocks = Number(bar.dataset.blockCount ?? '0');
    const prevTxs = BigInt(bar.dataset.txCount ?? '0');
    const addedTxs = blocks.reduce((count, block) => count + BigInt(String(block.tx_count)), 0n);
    const nextBlocks = prevBlocks + blocks.length;
    const nextTxs = prevTxs + addedTxs;
    bar.dataset.blockCount = String(nextBlocks);
    bar.dataset.txCount = String(nextTxs);
    const summary = bar.querySelector('p');
    if (summary) summary.textContent = formatBlockActivitySummary(nextBlocks, nextTxs);
  }
}

function blockRows(items: ObjectValue[]) {
  const wrap = node('div');
  wrap.className = 'table-scroll';
  const table = node('table');
  table.className = 'block-list';
  table.setAttribute('aria-label', 'Blocks');
  const head = node('thead');
  const headings = node('tr');
  for (const label of ['Height', 'Age', 'Txs', 'Size', 'Reward', 'Time (UTC)', 'Block hash']) {
    const cell = node('th', label);
    cell.setAttribute('scope', 'col');
    headings.append(cell);
  }
  head.append(headings);
  const body = node('tbody');
  for (const block of items) {
    body.append(blockTableRow(block));
  }
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

export interface BlockTransactionsOptions {
  showBlockColumn?: boolean;
}

function transactionRow(transaction: ObjectValue, options?: BlockTransactionsOptions): HTMLElement {
  const row = node('tr');
  row.className = 'tx-row';
  const loc = object(transaction.location);
  const index = String(loc.tx_index);
  const isCoinbase = index === '0';
  // The row's link opens the transaction; the column only has to tell rows apart.
  const label = isCoinbase ? (String(loc.height) === '0' ? 'Genesis transaction' : 'Block reward transaction') : 'Transaction ' + index;
  const id = String(transaction.txid);
  const txHref = '/transactions/by-id/' + id;

  const cells: HTMLElement[] = [];

  if (options?.showBlockColumn) {
    const blockCell = node('td');
    blockCell.className = 'tx-col-block';
    const blockId = String(loc.block_id);
    const height = String(loc.height);
    const blockLink = link('/blocks/' + blockId, '#' + height);
    blockLink.setAttribute('aria-label', 'Block ' + height);
    blockCell.append(blockLink);
    cells.push(blockCell);
  }

  const labelCell = node('td');
  labelCell.className = 'tx-col-label';
  const labelWrap = node('div');
  labelWrap.className = 'tx-label-cell';
  const typeLink = link(txHref, isCoinbase ? 'Coinbase' : '#' + index);
  typeLink.className = isCoinbase ? 'tx-badge tx-badge-coinbase tx-badge-link' : 'tx-index-link';
  typeLink.setAttribute('aria-label', label);
  labelWrap.append(typeLink);
  labelCell.append(labelWrap);
  cells.push(labelCell);

  const idCell = node('td');
  idCell.className = 'tx-col-id';
  const idLink = link(txHref, id);
  idLink.className = 'id-pill id-pill-link';
  idLink.title = id;
  idCell.append(copyableWrap(idLink, id, 'transaction ID'));
  cells.push(idCell);

  const ioCell = node('td', String(transaction.input_count ?? '—') + ' → ' + String(transaction.output_count ?? '—'));
  ioCell.className = 'tx-col-io';
  cells.push(ioCell);

  const sizeCell = node('td', transaction.wire_size !== undefined ? formatBytes(transaction.wire_size) : '—');
  sizeCell.className = 'tx-col-size';
  cells.push(sizeCell);

  // A coinbase transaction pays no fee. The list leaves the others out: `fillFees` reads them.
  const feeCell = node('td', isCoinbase ? '' : '…');
  if (!isCoinbase) feeCell.dataset.feeFor = id;
  feeCell.className = 'tx-col-fee';
  cells.push(feeCell);

  row.append(...cells);

  return row;
}

export function appendTransactionRows(table: HTMLElement, items: ObjectValue[], options?: BlockTransactionsOptions) {
  const body = table.querySelector('tbody');
  if (!body || items.length === 0) return;
  for (const transaction of items) {
    body.append(transactionRow(transaction, options));
  }
}

export function blockTransactions(items: ObjectValue[], options?: BlockTransactionsOptions) {
  if (items.length === 0) return node('p', 'No transactions on this page.');
  const table = node('table');
  table.className = 'block-transactions tx-table' + (options?.showBlockColumn ? ' tx-table-global' : '');
  table.setAttribute('aria-label', 'Transactions');

  const columns: [string, string][] = [];
  if (options?.showBlockColumn) columns.push(['Block', 'tx-col-block']);
  columns.push(
    ['No.', 'tx-col-label'],
    ['TxID', 'tx-col-id'],
    ['In / Out', 'tx-col-io'],
    ['Size', 'tx-col-size'],
    ['Fee (' + nativeTicker() + ')', 'tx-col-fee'],
  );

  const head = node('thead');
  const headRow = node('tr');
  for (const [label, cls] of columns) {
    const th = node('th', label);
    th.setAttribute('scope', 'col');
    th.className = cls;
    headRow.append(th);
  }
  head.append(headRow);

  const body = node('tbody');
  table.append(head, body);
  appendTransactionRows(table, items, options);
  return table;
}

/**
 * Reads the fee of each listed transaction once its row is on the screen, one at a
 * time: the block's list has no fees, and the node serves one detailed read at a time.
 * A fee never changes, so it is read from the chain as it is now. Tied to the list's
 * snapshot, every read after a new block would be refused.
 */
export function fillFees(table: HTMLElement, client: Pick<Client, 'request'>, signal: AbortSignal, pauseMs = 1000): void {
  const waiting = new Map<Element, string>(), queue: Element[] = [];
  let running = false;
  const show = (cell: Element, text: string) => { waiting.delete(cell); cell.textContent = text; };
  const read = async (id: string, retry = true): Promise<string> => {
    try {
      const { data } = await client.request('/transactions/by-id/' + id, signal);
      const fee = data.totals === undefined ? null : object(data.totals).fee_atoms;
      return typeof fee === 'string' ? nativeAmount(fee).split(' ')[0]! : '—';
    } catch (error) {
      // A new block can interrupt the read, and the node can be busy.
      if (!retry || signal.aborted || !(error instanceof ApiError && [409, 503].includes(error.status))) return '—';
      await new Promise(resolve => setTimeout(resolve, pauseMs));
      return signal.aborted ? '—' : read(id, false);
    }
  };
  const run = async () => {
    if (running) return;
    running = true;
    for (let cell = queue.shift(); cell && !signal.aborted; cell = queue.shift()) show(cell, await read(waiting.get(cell)!));
    running = false;
  };
  const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      seen!.unobserve(entry.target);
      queue.push(entry.target);
    }
    void run();
  }) : null;
  for (const cell of Array.from(table.querySelectorAll<HTMLElement>('[data-fee-for]'))) {
    waiting.set(cell, cell.dataset.feeFor!);
    delete cell.dataset.feeFor; // a later page does not ask again
    if (seen) seen.observe(cell); else queue.push(cell);
  }
  // The rows can outlive the page load that filled them.
  signal.addEventListener('abort', () => {
    seen?.disconnect();
    for (const cell of [...waiting.keys()]) show(cell, '—');
  }, { once: true });
  void run();
}

/** The state of a transaction that is in no block. */
export function waitingBadges(status: 'unconfirmed' | 'frozen'): HTMLElement[] {
  const waiting = txBadge('Waiting for a block', 'unconfirmed');
  return status === 'frozen' ? [waiting, txBadge('Frozen by Snowstorm', 'frozen')] : [waiting];
}

export function transactionFinalityBadge(record: ObjectValue): HTMLElement {
  const txStatus = record.tx_status ?? record.status;
  if (txStatus === 'frozen') return txBadge('Frozen by Snowstorm', 'frozen');
  if (txStatus === 'unconfirmed') return txBadge('Unconfirmed', 'unconfirmed');
  if (record.finality === 'finalized') return txBadge('Finalized', 'finalized');
  const confirmations = String(record.confirmations ?? '1');
  const label = 'Confirmed · ' + confirmations + (confirmations === '1' ? ' block' : ' blocks');
  return txBadge(label, 'confirmed');
}

const NULL_HASH = /^0{64}$/;

export function hasNormalizedCoinbaseSelector(record: ObjectValue): boolean {
  return record.kind === 'coinbase' && record.prev_index === '4294967295' &&
    typeof record.prev_txid === 'string' && NULL_HASH.test(record.prev_txid);
}

type TxBadgeVariant =
  | 'coinbase'
  | 'token'
  | 'burn'
  | 'contract'
  | 'covenant'
  | 'standard'
  | 'read'
  | 'unspent'
  | 'spent'
  | 'finalized'
  | 'confirmed'
  | 'frozen'
  | 'unconfirmed';

function txBadge(label: string, variant: TxBadgeVariant): HTMLElement {
  const el = node('span', label);
  el.className = 'tx-badge tx-badge-' + variant;
  return el;
}

function txLinkBadge(label: string, route: string, variant: TxBadgeVariant, title: string): HTMLAnchorElement {
  const el = link(route, label);
  el.className = 'tx-badge tx-badge-' + variant;
  el.title = title;
  el.setAttribute('aria-label', title);
  return el;
}

/** What an input is, unless it is an ordinary spend. */
export function inputBadges(record: ObjectValue, blockHeight?: string): HTMLElement[] {
  if (record.kind === 'expired_spend') return [txBadge('Claims an expired coin', 'coinbase')];
  if (record.kind === 'read') return [txBadge('Read, not spent', 'read')];
  if (record.kind === 'mint') return [txBadge('Token mint', 'token')];
  if (record.kind === 'spend' || record.kind === 'legacy_spend') {
    const resolved = record.resolved_coin ? object(record.resolved_coin) : {};
    return resolved.output && object(resolved.output).has_token ? [txBadge('Token', 'token')] : [];
  }
  return [txBadge(blockHeight === '0' ? 'Genesis' : 'Block reward', 'coinbase')];
}

/** The amount an input brings in, when the spent coin is resolved. */
export function inputAmount(record: ObjectValue): string | null {
  const resolved = record.resolved_coin;
  if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) return null;
  const output = (resolved as ObjectValue).output;
  return output && typeof output === 'object' && !Array.isArray(output) ? amount(output as ObjectValue) : null;
}

export function transactionStatusLabel(value: Json | undefined) {
  if (value === 'frozen') return 'Frozen by Snowstorm';
  if (value === 'unconfirmed') return 'Unconfirmed';
  return 'Confirmed';
}

/**
 * Spend state and kind badges of an output. A list leaves out the ordinary kind,
 * and the list of one transaction also that it is a coinbase, which all its rows would repeat.
 */
export function outputBadges(record: ObjectValue, listed?: 'list' | 'transaction'): HTMLElement[] {
  const spend = record.spend === null || record.spend === undefined ? undefined : object(record.spend);
  const pendingSpend = record.unconfirmed_spend === undefined ? undefined : object(record.unconfirmed_spend);
  const paths = record.paths as Json[][];
  const branches = record.branches as string[];
  const badges: HTMLElement[] = [];
  const creation = record.creation !== null && typeof record.creation === 'object' && !Array.isArray(record.creation)
    ? record.creation as ObjectValue
    : undefined;
  if (record.is_burn) {
    badges.push(txBadge('Burn', 'burn'));
  } else if (spend) {
    const spendTx = spend.transaction !== null && typeof spend.transaction === 'object' && !Array.isArray(spend.transaction)
      ? (spend.transaction as ObjectValue).txid
      : undefined;
    if (typeof spendTx === 'string' && spendTx.length > 0) {
      badges.push(txLinkBadge('Spent', '/transactions/by-id/' + spendTx, 'spent', 'View spending transaction ' + spendTx));
    } else {
      badges.push(txBadge('Spent', 'spent'));
    }
  } else if (pendingSpend) {
    const pendingTx = typeof pendingSpend.txid === 'string' && pendingSpend.txid.length > 0 ? pendingSpend.txid : undefined;
    if (pendingTx) {
      badges.push(txLinkBadge('Spent (pending)', '/transactions/by-id/' + pendingTx, 'spent', 'View pending spending transaction ' + pendingTx));
    } else {
      badges.push(txBadge('Spent (pending)', 'spent'));
    }
  } else if (creation || record.tx_status === 'unconfirmed' || record.tx_status === 'frozen') {
    badges.push(txBadge('Unspent', 'unspent'));
  }
  if (listed !== 'transaction' && creation?.tx_index === '0') badges.push(txBadge('Coinbase', 'coinbase'));
  if (record.has_token) badges.push(txBadge('Token', 'token'));
  if (branches.length > 1) {
    badges.push(txBadge('MAST covenant (' + branches.length + ' branches)', 'covenant'));
  } else if (!listed && !record.is_burn && branches.length === 1 && record.has_state !== true && !paths.some(path => path.length > 1)) {
    badges.push(txBadge('Standard pay', 'standard'));
  }
  if (record.has_state === true || paths.some(path => path.length > 1)) {
    badges.push(txBadge('Contract', 'contract'));
  }

  return badges;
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
    if (lower === 'xpi') return nativeTicker();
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

export const statusReasonLabel = (reason: string) =>
  (Object.hasOwn(statusReasonLabels, reason) ? statusReasonLabels[reason] : undefined) ?? formatFieldLabel(reason);
export const capabilityLabel = (key: string) =>
  (Object.hasOwn(capabilityLabels, key) ? capabilityLabels[key] : undefined) ?? formatFieldLabel(key);
