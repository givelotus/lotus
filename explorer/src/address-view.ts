import {
  addressHistory,
  DEFAULT_NODE_HASH_ORDER,
  nativeAddress,
  type AddressEvent,
  type AddressHistoryResult,
  type AddressWatches,
  type NodeHashOrder,
} from './address-watches.js';
import type { PinnedView } from './client.js';
import { nativeTickerForHrp, type NativeTicker } from './network-base.js';
import { copyableWrap, link, node } from './records.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

// ISO/IEC 18004 Versions 1..6, Error Correction Level M
const QR_VERSIONS = [
  { version: 1, size: 21, dataBytes: 16, ecPerBlock: 10, blocks: 1, align: [] as number[] },
  { version: 2, size: 25, dataBytes: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataBytes: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataBytes: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  { version: 5, size: 37, dataBytes: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  { version: 6, size: 41, dataBytes: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
];

function gfMul(a: number, b: number): number {
  let res = 0;
  let x = a;
  let y = b;
  while (y > 0) {
    if (y & 1) res ^= x;
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
    y >>= 1;
  }
  return res;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ (poly[j] ?? 0);
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j] ?? 0, root);
    }
    poly = next;
    root = gfMul(root, 2);
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0);
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor);
    }
  }
  return rem;
}

function encodeQrMatrix(text: string): boolean[][] {
  const upper = text.toUpperCase();
  const isAlpha = [...upper].every(ch => ALPHANUMERIC.includes(ch));
  const rawBytes = new TextEncoder().encode(text);

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  if (isAlpha) {
    pushBits(0b0010, 4);
    pushBits(upper.length, 9);
    for (let i = 0; i < upper.length; i += 2) {
      const a = ALPHANUMERIC.indexOf(upper[i]!);
      if (i + 1 < upper.length) {
        const b = ALPHANUMERIC.indexOf(upper[i + 1]!);
        pushBits(a * 45 + b, 11);
      } else {
        pushBits(a, 6);
      }
    }
  } else {
    pushBits(0b0100, 4);
    pushBits(rawBytes.length, 8);
    for (const byte of rawBytes) pushBits(byte, 8);
  }

  const spec = QR_VERSIONS.find(v => bits.length <= v.dataBytes * 8);
  if (!spec) throw new Error('Input exceeds QR code capacity.');

  const capacityBits = spec.dataBytes * 8;
  pushBits(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data = new Uint8Array(spec.dataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | (bits[i * 8 + b] ?? 0);
    data[i] = byte;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataBytes; i++, p ^= 1) {
    data[i] = padBytes[p]!;
  }

  const blockDataLen = spec.dataBytes / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.subarray(b * blockDataLen, (b + 1) * blockDataLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const codewords: number[] = [];
  for (let i = 0; i < blockDataLen; i++) {
    for (const block of dataBlocks) codewords.push(block[i]!);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) codewords.push(block[i]!);
  }

  const size = spec.size;
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const setFunc = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y]![x] = dark;
    isFunction[y]![x] = true;
  };

  // Finder patterns + separators
  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  // Timing patterns
  for (let i = 0; i < size; i++) {
    if (!isFunction[6]![i]) setFunc(i, 6, i % 2 === 0);
    if (!isFunction[i]![6]) setFunc(6, i, i % 2 === 0);
  }

  // Alignment patterns
  for (const cy of spec.align) {
    for (const cx of spec.align) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunc(cx + dx, cy + dy, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(size - 1 - i, 8, false);
    if (i < 7) setFunc(8, size - 1 - i, false);
  }
  setFunc(8, size - 8, true);

  // Place data bits in upward/downward zigzag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (isFunction[y]![x]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = (((codewords[bitIdx >> 3] ?? 0) >> (7 - (bitIdx & 7))) & 1) === 1;
        }
        modules[y]![x] = dark;
        bitIdx++;
      }
    }
  }

  // Apply mask 0 ((x + y) % 2 === 0) and write format info for ECC Level M (00) + mask 0 (000)
  const maskPattern = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFunction[y]![x] && (x + y) % 2 === 0) {
        modules[y]![x] = !modules[y]![x];
      }
    }
  }

  const formatData = (0b00 << 3) | maskPattern;
  let rem = formatData;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
  const formatBits = ((formatData << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) modules[i]![8] = ((formatBits >> i) & 1) === 1;
  modules[7]![8] = ((formatBits >> 6) & 1) === 1;
  modules[8]![8] = ((formatBits >> 7) & 1) === 1;
  modules[8]![7] = ((formatBits >> 8) & 1) === 1;
  for (let i = 9; i < 15; i++) modules[8]![14 - i] = ((formatBits >> i) & 1) === 1;
  for (let i = 0; i < 8; i++) modules[8]![size - 1 - i] = ((formatBits >> i) & 1) === 1;
  for (let i = 8; i < 15; i++) modules[size - 15 + i]![8] = ((formatBits >> i) & 1) === 1;

  return modules;
}

export function renderQrSvg(text: string, ariaLabel = 'Address QR code'): SVGSVGElement {
  const matrix = encodeQrMatrix(text);
  const quiet = 4;
  const dim = matrix.length + quiet * 2;
  const parts: string[] = [];
  for (let y = 0; y < matrix.length; y++) {
    const row = matrix[y]!;
    for (let x = 0; x < row.length; x++) {
      if (row[x]) parts.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
    }
  }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'address-qr-svg');
  svg.setAttribute('viewBox', `0 0 ${dim} ${dim}`);
  svg.setAttribute('width', '132');
  svg.setAttribute('height', '132');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', ariaLabel);
  svg.setAttribute('shape-rendering', 'crispEdges');

  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('width', String(dim));
  bg.setAttribute('height', String(dim));
  bg.setAttribute('fill', '#ffffff');

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', parts.join(''));
  path.setAttribute('fill', '#0b0e14');

  svg.append(bg, path);
  return svg;
}

export function decodeAddressForView(
  raw: string,
  watches?: AddressWatches,
  resetBranch = false,
  hashOrder: NodeHashOrder = DEFAULT_NODE_HASH_ORDER,
): { address: string; root: string; hrp: 'xpi' | 'txpi' | 'rxpi' } {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  const hrp: 'xpi' | 'txpi' | 'rxpi' | null = lower.startsWith('txpi1')
    ? 'txpi'
    : lower.startsWith('rxpi1')
      ? 'rxpi'
      : lower.startsWith('xpi1')
        ? 'xpi'
        : null;
  if (!hrp) {
    throw new Error('Enter a valid Lotus address starting with xpi1, txpi1, or rxpi1.');
  }
  if (watches && watches.hrp === hrp) {
    const decoded = watches.decode(trimmed);
    return { ...decoded, hrp };
  }
  const decoded = nativeAddress(trimmed, hrp, resetBranch, hashOrder);
  return { ...decoded, hrp };
}

function formatXpi(atoms: bigint, signed = false, ticker: NativeTicker = 'XPI'): string {
  const neg = atoms < 0n;
  const abs = neg ? -atoms : atoms;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  const prefix = neg ? '−' : signed ? '+' : '';
  return prefix + whole.toString() + (frac ? '.' + frac : '') + ' ' + ticker;
}

function networkBadgeLabel(hrp: 'xpi' | 'txpi' | 'rxpi'): string {
  if (hrp === 'txpi') return 'Lotus Testnet';
  if (hrp === 'rxpi') return 'Lotus Regtest';
  return 'Lotus Mainnet';
}

function shortTxid(txid: string): string {
  return txid.slice(0, 12) + '…' + txid.slice(-10);
}

function buildWatchButton(address: string, hrp: string, watches?: AddressWatches): HTMLElement {
  const wrap = node('span');
  wrap.className = 'address-watch-wrap';
  const btn = node('button') as HTMLButtonElement;
  btn.type = 'button';
  btn.className = 'address-watch-btn';
  const status = node('span');
  status.className = 'address-watch-status';
  status.setAttribute('role', 'status');

  const canWatch = Boolean(watches && watches.hrp === hrp);
  const sync = () => {
    if (!canWatch || !watches) {
      btn.textContent = 'Watch this address';
      btn.disabled = true;
      btn.title = 'Address watches require browser storage on a pinned network.';
      return;
    }
    const watched = watches.list().includes(address);
    btn.textContent = watched ? 'Watching address' : 'Watch this address';
    btn.setAttribute('aria-pressed', String(watched));
    btn.classList.toggle('btn-secondary', watched);
  };

  if (canWatch && watches) {
    btn.addEventListener('click', () => {
      try {
        if (watches.list().includes(address)) {
          watches.remove(address);
          status.textContent = 'Removed from watch list.';
        } else {
          watches.add(address);
          status.textContent = 'Added to watch list.';
        }
        sync();
      } catch (err) {
        status.textContent = err instanceof Error ? err.message : 'Could not update watch list.';
      }
    });
  }

  sync();
  wrap.append(btn, status);
  return wrap;
}

function renderActivityRow(ev: AddressEvent, ticker: NativeTicker): HTMLLIElement {
  const li = node('li') as HTMLLIElement;
  li.className = 'address-activity-row';

  const amountEl = node('span', (ev.direction === 'in' ? '+ ' : ev.direction === 'burn' ? 'Burned ' : '− ') + formatXpi(ev.amount, false, ticker));
  amountEl.className = 'address-activity-amount ' + (ev.direction === 'in' ? 'is-in' : 'is-out');

  const meta = node('span');
  meta.className = 'address-activity-meta';
  if (ev.height !== null) {
    meta.append(link('/blocks/by-height/' + ev.height, 'Block ' + ev.height));
  } else {
    const badge = node('span', ev.status === 'frozen' ? 'Frozen' : 'Pending');
    badge.className = 'address-status-badge is-' + ev.status;
    meta.append(badge);
  }

  const txWrap = node('span');
  txWrap.className = 'address-activity-tx';
  const txLink = link('/transactions/by-id/' + ev.txid, shortTxid(ev.txid));
  txLink.className = 'id-pill';
  txLink.title = ev.txid;
  txLink.setAttribute('aria-label', 'Transaction ' + ev.txid);
  txWrap.append(copyableWrap(txLink, ev.txid, 'transaction ID'));

  li.append(amountEl, meta, txWrap);
  return li;
}

export function renderAddressView(
  address: string,
  root: string,
  hrp: 'xpi' | 'txpi' | 'rxpi',
  history: AddressHistoryResult,
  watches?: AddressWatches,
): HTMLElement[] {
  const summary = node('section');
  summary.className = 'address-summary-card';
  summary.append(node('h3', 'Summary'));

  const hero = node('div');
  hero.className = 'address-hero';

  const main = node('div');
  main.className = 'address-hero-main';

  const badge = node('span', networkBadgeLabel(hrp));
  badge.className = 'address-network-badge';

  const addrCode = node('code', address);
  addrCode.className = 'id-pill address-pill';
  const addrRow = node('div');
  addrRow.className = 'address-pill-row';
  addrRow.append(copyableWrap(addrCode, address, 'address'));

  const statsGrid = node('div');
  statsGrid.className = 'address-stats-grid';

  const statCard = (label: string, value: string, sub?: string) => {
    const card = node('div');
    card.className = 'address-stat';
    const dt = node('span', label);
    dt.className = 'address-stat-label';
    const dd = node('strong', value);
    dd.className = 'address-stat-value';
    card.append(dt, dd);
    if (sub) {
      const note = node('span', sub);
      note.className = 'address-stat-sub';
      card.append(note);
    }
    return card;
  };

  const ticker = nativeTickerForHrp(hrp);
  const pendingNote = history.pendingDelta !== 0n
    ? 'Pending: ' + formatXpi(history.pendingDelta, true, ticker)
    : history.pendingCount > 0
      ? history.pendingCount + ' pending'
      : undefined;

  statsGrid.append(
    statCard('Current balance', formatXpi(history.confirmedBalance, false, ticker), pendingNote),
    statCard('Total received', formatXpi(history.totalReceived, false, ticker)),
    statCard('Unspent outputs', String(history.utxoCount) + (history.utxoCount === 1 ? ' UTXO' : ' UTXOs')),
  );

  const actions = node('div');
  actions.className = 'address-actions';
  const branchLink = link('/branches/outputs?root=' + root, 'Inspect MAST branch');
  branchLink.className = 'address-branch-link btn-secondary';
  actions.append(buildWatchButton(address, hrp, watches), branchLink);

  main.append(badge, addrRow, statsGrid, actions);

  const qrBox = node('div');
  qrBox.className = 'address-qr-box';
  qrBox.append(renderQrSvg(address, 'QR code for ' + address));

  hero.append(main, qrBox);
  summary.append(hero);

  if (history.truncated) {
    const note = node('p', 'Showing the first 12 pages of branch history. Totals reflect loaded records only.');
    note.className = 'address-truncated-note';
    summary.append(note);
  }

  const activitySection = node('section');
  activitySection.className = 'address-activity-section';
  activitySection.append(node('h3', 'Activity (' + history.events.length + ')'));

  if (!history.events.length) {
    activitySection.append(node('p', 'No confirmed or pending activity found for this address.'));
  } else {
    const list = node('ul');
    list.className = 'address-activity-list';
    for (const ev of history.events) list.append(renderActivityRow(ev, ticker));
    activitySection.append(list);
  }

  return [summary, activitySection];
}

export async function loadAddressView(
  pinned: PinnedView,
  rawAddress: string,
  watches?: AddressWatches,
  resetBranch = false,
  hashOrder: NodeHashOrder = DEFAULT_NODE_HASH_ORDER,
): Promise<HTMLElement[]> {
  const { address, root, hrp } = decodeAddressForView(rawAddress, watches, resetBranch, hashOrder);
  const history = await addressHistory(pinned, root);
  return renderAddressView(address, root, hrp, history, watches);
}
