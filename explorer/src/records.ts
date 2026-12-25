import { object, type Json, type ObjectValue } from './client.js';
import { nativeTicker } from './network-base.js';
import { mempoolCloudElement } from './mempool-cloud.js';
import { coinbaseText } from './coinbase-data.js';
import { networkBase } from './network-base.js';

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
  anchor.className = 'id-pill';
  anchor.setAttribute('aria-label', label + ' ' + id);
  return copyableWrap(anchor, id, label);
}

export function nativeAmount(atoms: Json | undefined): string {
  const exact = BigInt(String(atoms));
  const fraction = (exact % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return (exact / 1_000_000n).toString() + (fraction ? '.' + fraction : '') + ' ' + nativeTicker();
}

export function amount(record: ObjectValue) {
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

export function mempoolStripCard(mempool: MempoolSnapshot, capacityBytes = DEFAULT_BLOCK_CAPACITY_BYTES): HTMLElement {
  const card = node('div');
  card.className = 'block-strip-card block-strip-mempool';
  card.dataset.mempoolCard = 'true';
  card.setAttribute('aria-label', 'Next block (Mempool)');

  const top = node('div');
  top.className = 'block-strip-top';
  const title = link('/live', 'Next block');
  title.className = 'block-strip-height mempool-title';
  const pill = node('span', 'Mempool');
  pill.className = 'mempool-pill';
  top.append(title, pill);

  const txCount = new Intl.NumberFormat('en-US').format(BigInt(mempool.tx_count));
  const txLabel = txCount + (mempool.tx_count === '1' ? ' tx' : ' txs');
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

  const cloud = mempoolCloudElement({
    txCount: Number(mempool.tx_count),
    bytes: Number(mempool.bytes),
    minFeePerKbAtoms: mempool.min_fee_per_kb_atoms ?? undefined,
  }, { variant: 'strip', height: 42 });

  card.append(top, cloud, meta, mempoolFillBar(mempool.bytes, capacityBytes), foot);
  return card;
}

export function mempoolOverviewCard(mempool: MempoolSnapshot, capacityBytes = DEFAULT_BLOCK_CAPACITY_BYTES): HTMLElement {
  const card = node('article');
  card.className = 'analytics-card mempool-overview-card';
  card.dataset.mempoolOverview = 'true';
  card.setAttribute('aria-label', 'Next block (Mempool)');

  const head = node('div');
  head.className = 'mempool-overview-head';
  const title = link('/live', 'Next block (Mempool)');
  title.className = 'analytics-card-title';
  const pill = node('span', 'Live');
  pill.className = 'mempool-pill';
  head.append(title, pill);

  const txCount = new Intl.NumberFormat('en-US').format(BigInt(mempool.tx_count));
  const main = node('strong', txCount + (mempool.tx_count === '1' ? ' tx' : ' txs') + ' · ' + formatBytes(mempool.bytes));
  main.className = 'analytics-card-value';

  const cloud = mempoolCloudElement({
    txCount: Number(mempool.tx_count),
    bytes: Number(mempool.bytes),
    minFeePerKbAtoms: mempool.min_fee_per_kb_atoms ?? undefined,
  }, { variant: 'overview', height: 96 });

  card.append(head, main, cloud, mempoolFillBar(mempool.bytes, capacityBytes));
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
    cell.textContent = text;
    cell.title = title;
  }
}

function blockTableRow(block: ObjectValue) {
  const row = node('tr');
  const id = String(block.block_id);
  const height = node('td');
  const anchor = link('/blocks/' + id, String(block.height));
  anchor.setAttribute('aria-label', 'Block ' + String(block.height));
  height.append(anchor);
  const hashCell = node('td');
  const code = node('code', id);
  code.title = id;
  hashCell.append(copyableWrap(code, id, 'block hash'));
  const reward = node('td', '—');
  reward.dataset.rewardFor = id;
  row.append(height, node('td', formatRelativeAge(block.time)), node('td', String(block.tx_count)), node('td', formatBytes(block.size)), reward,
    node('td', blockTime(block.time).replace(/ UTC$/, '')), hashCell);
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
  for (const label of ['Height', 'Age', 'Transactions', 'Size', 'Reward', 'Time (UTC)', 'Block hash']) {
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
  onExpand?: (transaction: ObjectValue, container: HTMLElement) => Promise<void>;
}

function buildTransactionRowPair(transaction: ObjectValue, colCount: number, options?: BlockTransactionsOptions): HTMLElement[] {
  const row = node('tr');
  row.className = options?.onExpand ? 'tx-row is-expandable' : 'tx-row';
  const loc = object(transaction.location);
  const index = String(loc.tx_index);
  const isCoinbase = index === '0';
  const label = isCoinbase ? (String(loc.height) === '0' ? 'Genesis transaction' : 'Block reward transaction') : 'Transaction ' + index;
  const id = String(transaction.txid);
  const txHref = '/transactions/by-id/' + id;

  const cells: HTMLElement[] = [];

  if (options?.onExpand) {
    const toggleCell = node('td');
    toggleCell.className = 'tx-col-toggle';
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'tx-expand-btn';
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.setAttribute('aria-label', 'Inspect transaction ' + id);
    toggleBtn.textContent = '▸';
    toggleCell.append(toggleBtn);
    cells.push(toggleCell);
  }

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
  if (options?.showBlockColumn) {
    const compactLink = link(txHref, isCoinbase ? 'Coinbase' : '#' + index);
    compactLink.className = isCoinbase ? 'tx-badge tx-badge-coinbase tx-badge-link' : 'tx-index-link';
    compactLink.setAttribute('aria-label', label);
    labelWrap.append(compactLink);
  } else {
    labelWrap.append(link(txHref, label));
    if (isCoinbase) labelWrap.append(txBadge('Coinbase', 'coinbase'));
  }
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

  const acct = transaction.accounting && typeof transaction.accounting === 'object' && !Array.isArray(transaction.accounting)
    ? transaction.accounting as ObjectValue
    : undefined;
  let feeText = '—';
  if (acct?.availability === 'known' && acct.fee_atoms !== undefined && acct.fee_atoms !== null) {
    feeText = nativeAmount(acct.fee_atoms);
  }
  const feeCell = node('td', feeText);
  feeCell.className = 'tx-col-fee';
  cells.push(feeCell);

  row.append(...cells);

  if (!options?.onExpand) return [row];

  const drawerRow = node('tr');
  drawerRow.className = 'tx-accordion-row';
  drawerRow.hidden = true;
  const drawerCell = node('td') as HTMLTableCellElement;
  drawerCell.colSpan = colCount;
  const drawerBody = node('div');
  drawerBody.className = 'tx-accordion-body';
  drawerCell.append(drawerBody);
  drawerRow.append(drawerCell);

  let loaded = false;
  let loading = false;
  const toggleBtn = row.querySelector<HTMLButtonElement>('.tx-expand-btn');

  const toggle = () => {
    const nextOpen = Boolean(drawerRow.hidden);
    drawerRow.hidden = !nextOpen;
    row.classList.toggle('is-expanded', nextOpen);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(nextOpen));
      toggleBtn.textContent = nextOpen ? '▾' : '▸';
    }
    if (nextOpen && !loaded && !loading) {
      loading = true;
      drawerBody.replaceChildren(node('p', 'Loading transaction details…'));
      void options.onExpand!(transaction, drawerBody).then(() => {
        loaded = true;
        loading = false;
      }).catch(err => {
        loading = false;
        const msg = err instanceof Error ? err.message : 'Unable to load transaction details.';
        drawerBody.replaceChildren(node('p', msg), link(txHref, 'Open full transaction →'));
      });
    }
  };

  toggleBtn?.addEventListener('click', event => {
    event.stopPropagation();
    toggle();
  });
  row.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('a, button')) return;
    toggle();
  });

  return [row, drawerRow];
}

export function appendTransactionRows(table: HTMLElement, items: ObjectValue[], options?: BlockTransactionsOptions) {
  const body = table.querySelector('tbody');
  if (!body || items.length === 0) return;
  const colCount = table.querySelectorAll('thead th').length || 5;
  for (const transaction of items) {
    body.append(...buildTransactionRowPair(transaction, colCount, options));
  }
}

export function blockTransactions(items: ObjectValue[], options?: BlockTransactionsOptions) {
  if (items.length === 0) return node('p', 'No transactions on this page.');
  const table = node('table');
  table.className = 'block-transactions tx-table' + (options?.showBlockColumn ? ' tx-table-global' : '');
  table.setAttribute('aria-label', 'Transactions');

  const columns: [string, string][] = [];
  if (options?.onExpand) columns.push(['', 'tx-col-toggle']);
  if (options?.showBlockColumn) columns.push(['Block', 'tx-col-block']);
  columns.push(
    [options?.showBlockColumn ? 'Type' : 'Transaction', 'tx-col-label'],
    ['Transaction ID', 'tx-col-id'],
    ['In / Out', 'tx-col-io'],
    ['Size', 'tx-col-size'],
    ['Fee', 'tx-col-fee'],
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

export function renderInlineTxAccordion(transaction: ObjectValue, inputs: ObjectValue[], outputs: ObjectValue[]): HTMLElement[] {
  const id = String(transaction.txid);
  const grid = node('div');
  grid.className = 'tx-accordion-grid';

  const inCol = node('div');
  inCol.className = 'tx-accordion-col';
  inCol.append(node('h4', 'Inputs (' + inputs.length + ')'));
  const inList = node('ul');
  inList.className = 'tx-accordion-list';
  for (const input of inputs) {
    const li = node('li');
    const kind = String(input.kind ?? 'input');
    if (kind === 'coinbase' || kind === 'legacy_coinbase') {
      const genesis = transaction.location && typeof transaction.location === 'object' && !Array.isArray(transaction.location) && object(transaction.location).height === '0';
      li.append(txBadge('Coinbase', 'coinbase'), node('span', genesis ? ' Genesis' : ' Block reward'));
    } else if (kind === 'mint') {
      li.append(txBadge('Token', 'token'), node('span', ' Asset mint'));
    } else if (kind === 'read') {
      const prev = String(input.prev_txid ?? '');
      const idx = String(input.prev_index ?? '0');
      const shortPrev = prev.length > 16 ? prev.slice(0, 10) + '…' + prev.slice(-6) + ':' + idx : prev + ':' + idx;
      const left = node('span');
      left.className = 'tx-accordion-out-left';
      left.append(txBadge('Read', 'read'), link('/outputs/' + prev + '/' + idx, shortPrev));
      li.append(left);
    } else {
      const prev = String(input.prev_txid ?? '');
      const idx = String(input.prev_index ?? '0');
      const shortPrev = prev.length > 16 ? prev.slice(0, 10) + '…' + prev.slice(-6) + ':' + idx : prev + ':' + idx;
      const resolved = input.resolved_coin && typeof input.resolved_coin === 'object' && !Array.isArray(input.resolved_coin)
        ? (input.resolved_coin as ObjectValue).output
        : undefined;
      li.append(link('/outputs/' + prev + '/' + idx, shortPrev));
      if (resolved && typeof resolved === 'object' && !Array.isArray(resolved)) {
        const amt = node('span', amount(resolved as ObjectValue));
        amt.className = 'tx-accordion-amt';
        li.append(amt);
      }
    }
    inList.append(li);
  }
  inCol.append(inList);

  const outCol = node('div');
  outCol.className = 'tx-accordion-col';
  outCol.append(node('h4', 'Outputs (' + outputs.length + ')'));
  const outList = node('ul');
  outList.className = 'tx-accordion-list';
  for (const output of outputs) {
    const li = node('li');
    const outIdx = String(output.out_idx ?? '0');
    const left = node('span');
    left.className = 'tx-accordion-out-left';
    left.append(link('/outputs/' + id + '/' + outIdx, 'Output ' + outIdx));
    if (output.is_burn) left.append(txBadge('Burn', 'burn'));
    else if (output.spend !== null && output.spend !== undefined) left.append(txBadge('Spent', 'spent'));
    else left.append(txBadge('Unspent', 'unspent'));
    if (output.has_token) left.append(txBadge('Token', 'token'));
    const amt = node('span', amount(output));
    amt.className = 'tx-accordion-amt';
    li.append(left, amt);
    outList.append(li);
  }
  outCol.append(outList);

  grid.append(inCol, outCol);

  const foot = node('div');
  foot.className = 'tx-accordion-foot';
  const openLink = link('/transactions/by-id/' + id, 'Open full transaction →');
  openLink.className = 'tx-accordion-open';
  foot.append(openLink);

  return [grid, foot];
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

/** What an input spends or reads, for a summary row. */
export function inputSource(record: ObjectValue, blockHeight?: string): HTMLElement {
  const wrap = node('span');
  wrap.className = 'tx-input-source';
  const previous = String(record.prev_txid), index = String(record.prev_index);
  const outpoint = (label: string) => {
    const anchor = link('/outputs/' + previous + '/' + index, previous.slice(0, 10) + '…' + previous.slice(-6) + ':' + index);
    anchor.className = 'id-pill id-pill-link';
    anchor.title = previous + ':' + index;
    anchor.setAttribute('aria-label', label + ' ' + previous + ':' + index);
    return anchor;
  };
  if (record.kind === 'spend' || record.kind === 'legacy_spend') wrap.append(outpoint('Previous output'));
  else if (record.kind === 'expired_spend') wrap.append(node('span', 'Expired coin '), outpoint('Previous output'));
  else if (record.kind === 'read') wrap.append(txBadge('Read', 'read'), outpoint('Referenced output'));
  else if (record.kind === 'mint') wrap.append(txBadge('Token', 'token'), node('span', ' Mint'));
  else wrap.append(txBadge('Coinbase', 'coinbase'), node('span', blockHeight === '0' ? ' Genesis' : ' Block reward'));
  return wrap;
}

/** The amount an input brings in, when the spent coin is resolved. */
export function inputAmount(record: ObjectValue): string | null {
  const resolved = record.resolved_coin;
  if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) return null;
  const output = (resolved as ObjectValue).output;
  return output && typeof output === 'object' && !Array.isArray(output) ? amount(output as ObjectValue) : null;
}

/** `compact` leaves out the title badges and amount, for a card listed under a summary table that shows them. */
export function inputCard(record: ObjectValue, raw: HTMLElement, witness: HTMLElement, blockHeight?: string, compact = false) {
  const card = node('article');
  card.className = 'flow-card flow-card-input';
  const desc: [string, string | HTMLElement][] = [];
  const previous = String(record.prev_txid);
  const index = String(record.prev_index);
  let title = blockHeight === '0' ? 'Genesis' : 'Block reward';
  const badges: HTMLElement[] = [];
  let headerAmount: string | undefined;
  if (record.kind === 'spend' || record.kind === 'expired_spend' || record.kind === 'legacy_spend') {
    title = record.kind === 'expired_spend' ? 'Claims an expired coin' : 'Spends a previous output';
    const coin = object(object(record.resolved_coin).output);
    const outpoint = previous + ':' + index;
    const outpointLink = link('/outputs/' + previous + '/' + index, outpoint);
    outpointLink.className = 'id-pill';
    headerAmount = amount(coin);
    if (coin.has_token) badges.push(txBadge('Token', 'token'));
    desc.push(['Previous output', copyableWrap(outpointLink, outpoint, 'previous outpoint')]);
    if (record.kind === 'spend') desc.push(['Selected spending path', String(record.path_index)]);
  } else if (record.kind === 'mint') {
    title = 'Mints a native asset';
    badges.push(txBadge('Token', 'token'));
    desc.push(['Asset selector', wireIdentity('Asset', previous, '/assets/')], ['Selector index', index]);
  } else if (record.kind === 'read') {
    title = 'Reads a coin (not spent)';
    badges.push(txBadge('Read', 'read'));
    const outpoint = previous + ':' + index;
    const outpointLink = link('/outputs/' + previous + '/' + index, outpoint);
    outpointLink.className = 'id-pill';
    desc.push(['Referenced output', copyableWrap(outpointLink, outpoint, 'referenced outpoint')]);
  } else if (hasNormalizedCoinbaseSelector(record)) {
    badges.push(txBadge('Coinbase', 'coinbase'));
    desc.push(['Block height', blockHeight ?? 'Unknown']);
  } else {
    badges.push(txBadge('Coinbase', 'coinbase'));
    const parentSelector = NULL_HASH.test(previous)
      ? node('code', 'None (coinbase)')
      : wireIdentity('Parent block', previous, '/blocks/');
    desc.push(['Parent block selector', parentSelector], ['Height selector', index]);
  }
  if (record.kind !== 'expired_spend' && record.kind !== 'read') desc.push(['Public witnesses', String(record.witness_count)]);

  const head = node('div');
  head.className = 'flow-card-head';
  const titleWrap = node('div');
  titleWrap.className = 'flow-card-title';
  titleWrap.append(node('h4', 'Input ' + String(record.input_index) + ' · ' + title), ...(compact ? [] : badges));
  head.append(titleWrap);
  if (headerAmount && !compact) {
    const amt = node('span', headerAmount);
    amt.className = 'flow-card-amount';
    head.append(amt);
  }
  card.append(head, fields(desc));
  const expanded = details('All input fields', raw);
  if (record.witness_count !== '0') card.append(witness);
  card.append(expanded);
  return card;
}

/**
 * Adds the coinbase data (or legacy input script) of an input to its card:
 * readable text first, unless `withText` is false, then the exact hex.
 */
export function appendCoinbaseData(card: HTMLElement, hex: string, label = 'Coinbase data', withText = true) {
  const list = card.querySelector('dl');
  if (!list) return;
  const detail = node('dd');
  detail.className = 'coinbase-data';
  for (const text of withText ? coinbaseText(hex) : []) {
    const line = node('p');
    line.className = 'coinbase-data-text';
    line.append(node('bdi', text));
    detail.append(line);
  }
  const code = node('code', hex || '(empty)');
  code.className = 'coinbase-data-hex';
  detail.append(hex ? copyableWrap(code, hex, label.toLowerCase()) : code);
  list.append(node('dt', label), detail);
}

export function transactionStatusLabel(value: Json | undefined) {
  if (value === 'frozen') return 'Frozen by Snowstorm';
  if (value === 'unconfirmed') return 'Unconfirmed';
  return 'Confirmed';
}

/** `compact` leaves out the badges and amount, for a card listed under a summary table that shows them. */
export function outputCard(record: ObjectValue, raw: HTMLElement, detailLink?: HTMLAnchorElement, compact = false) {
  const card = node('article');
  card.className = 'flow-card flow-card-output';
  const spend = record.spend === null ? undefined : object(record.spend);
  const pendingSpend = record.unconfirmed_spend === undefined ? undefined : object(record.unconfirmed_spend);
  const paths = record.paths as Json[][];
  const branches = record.branches as string[];
  const formattedValue = amount(record);
  const rows: [string, string | HTMLElement][] = [];
  if (record.tx_status === 'unconfirmed' || record.tx_status === 'frozen') {
    rows.push(['Transaction status', transactionStatusLabel(record.tx_status)]);
  }
  if (spend) {
    rows.push(['Spent by', wireIdentity('Spending transaction', object(spend.transaction).txid, '/transactions/by-id/')]);
  }
  if (pendingSpend) {
    rows.push(['Pending spend', wireIdentity('Spending transaction', pendingSpend.txid, '/transactions/by-id/')],
      ['Pending spend status', transactionStatusLabel(pendingSpend.tx_status)]);
  }
  if (spend?.expired === true) rows.push(['How it was spent', 'Claimed after expiry']);
  if (record.expiry_height !== undefined) rows.push(['Expires at block', String(record.expiry_height)]);
  if (record.has_token) rows.push(['Asset', wireIdentity('Asset', record.token_id, '/assets/')]);
  if (record.has_state) rows.push(['State root', copyableWrap(node('code', String(record.state_root)), String(record.state_root), 'state root')]);
  const branchList = node('ol');
  branchList.setAttribute('start', '0');
  for (const branch of branches) {
    const item = node('li');
    const anchor = node('a', branch) as HTMLAnchorElement;
    anchor.href = networkBase() + '/branches?root=' + encodeURIComponent(branch);
    anchor.className = 'id-pill id-pill-link';
    anchor.setAttribute('aria-label', 'Branch root ' + branch);
    item.append(copyableWrap(anchor, branch, 'branch root'));
    branchList.append(item);
  }
  const technical = node('div');
  technical.append(
    fields([['Spending paths', paths.length ? paths.map((path, index) => index + ': [' + path.join(', ') + ']').join(' · ') : 'None']]),
    details('Ordered branch roots (' + branches.length + ')', branchList),
    raw,
  );

  const badges = compact ? [] : outputBadges(record);

  const head = node('div');
  head.className = 'flow-card-head';
  const titleWrap = node('div');
  titleWrap.className = 'flow-card-title';
  const title = node('h4', detailLink ? undefined : 'Output ' + String(record.out_idx));
  if (detailLink) title.append(detailLink);
  titleWrap.append(title, ...badges);
  head.append(titleWrap);
  if (!compact) {
    const amt = node('span', formattedValue);
    amt.className = 'flow-card-amount';
    head.append(amt);
  }

  if (rows.length) card.append(head, fields(rows), details('Technical details', technical));
  else card.append(head, details('Technical details', technical));
  return card;
}

/**
 * Spend state and kind badges of an output. `inTransaction` leaves out what every
 * row of a transaction's table would repeat: that it is a coinbase, and the ordinary kind.
 */
export function outputBadges(record: ObjectValue, inTransaction = false): HTMLElement[] {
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
  } else if (creation) {
    badges.push(txBadge('Unspent', 'unspent'));
  }
  if (!inTransaction && creation?.tx_index === '0') badges.push(txBadge('Coinbase', 'coinbase'));
  if (record.has_token) badges.push(txBadge('Token', 'token'));
  if (branches.length > 1) {
    badges.push(txBadge('MAST covenant (' + branches.length + ' branches)', 'covenant'));
  } else if (!inTransaction && !record.is_burn && branches.length === 1 && record.has_state !== true && !paths.some(path => path.length > 1)) {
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

function formatAnchor(value: Json | undefined, format: Intl.NumberFormat): string | HTMLElement {
  if (value === null || value === undefined) return 'Unknown';
  const anchor = object(value);
  const id = String(anchor.block_id);
  const wrap = node('span');
  const code = node('code', id);
  code.className = 'id-pill';
  wrap.append(link('/blocks/' + id, 'Block ' + format.format(BigInt(String(anchor.height)))), ' · ', copyableWrap(code, id, 'block hash'));
  return wrap;
}

export function indexStatusView(status: ObjectValue): HTMLElement[] {
  const format = new Intl.NumberFormat('en-US');
  const count = (value: Json | undefined, unit?: string) => format.format(BigInt(String(value))) + (unit ? ' ' + unit : '');
  const height = (value: Json | undefined) => value === null || value === undefined ? 'Unknown' : count(object(value).height);
  const card = (heading: string, rows: [string, string | HTMLElement][]) => {
    const s = node('section');
    s.className = 'index-status-card';
    s.append(node('h3', heading), fields(rows));
    return s;
  };

  const reason = String(status.reason);
  const reasonLabel = (Object.hasOwn(statusReasonLabels, reason) ? statusReasonLabels[reason] : undefined) ?? formatFieldLabel(reason);
  const cov = status.coverage === null ? null : object(status.coverage);
  const indexed = status.indexed_anchor;
  const authoritative = status.authoritative_anchor;
  const sameTip = indexed !== null && authoritative !== null && object(indexed).block_id === object(authoritative).block_id;
  const index = card('Index', [
    ['Status', status.ready === true ? 'Ready' : 'Not ready · ' + reasonLabel],
    ['Indexed height', height(indexed)],
    ['Node height', height(authoritative)],
    ['Coverage', cov ? 'Blocks ' + count(cov.from_height) + '–' + count(cov.through_height) + ' · ' + (cov.complete === true ? 'Complete' : 'Incomplete') : 'Unknown'],
    ['Indexed tip', formatAnchor(indexed, format)],
    ...(sameTip ? [] : [['Node tip', formatAnchor(authoritative, format)] as [string, string | HTMLElement]]),
    ['Generation', status.generation === null ? 'Unknown' : count(status.generation)],
    ['Service epoch', node('code', String(status.service_epoch))],
  ]);

  const bind = object(status.binding);
  const caps = Object.entries(object(status.capabilities));
  const capNames = (enabled: boolean) => caps.filter(([, value]) => (value === true) === enabled)
    .map(([key]) => (Object.hasOwn(capabilityLabels, key) ? capabilityLabels[key] : undefined) ?? formatFieldLabel(key)).join(', ') || 'None';
  const network = card('Network', [
    ['Chain ID', node('code', String(bind.chain_id))],
    ['Genesis block', wireIdentity('Genesis block', bind.genesis, '/blocks/')],
    ['Index profile', node('code', String(bind.profile_id))],
    ['Enabled', capNames(true)],
    ['Disabled', capNames(false)],
  ]);

  const limits = object(status.limits);
  const blockLimit = status.block_size_limit ? object(status.block_size_limit) : null;
  const limitsCard = card('Limits', [
    ...(blockLimit ? [['Next block size', count(blockLimit.limit, 'bytes')] as [string, string]] : []),
    ['Request', count(limits.request_bytes, 'bytes')],
    ['Response', count(limits.response_bytes, 'bytes')],
    ['Page size', count(limits.page_size, 'records')],
    ['Cursor', count(limits.cursor_bytes, 'bytes')],
    ['Wire chunk', count(limits.wire_chunk_bytes, 'bytes')],
    ['Examined records', count(limits.examined_records)],
    ['Key reads', count(limits.key_reads)],
  ]);

  return [index, network, limitsCard];
}
