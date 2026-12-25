import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync, deflateSync, inflateSync } from 'node:zlib';
import { build as viteBuild } from 'vite';
import { buildExtensionManifest, validateExtensionVersion } from '../extension/manifests.mjs';
import { configuredRegtestCapture, liveConnectOrigin } from '../src/connect-check.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const APP_DIR = resolve(__dirname, '..');

export const EXTENSION_POPUP_WIDTH = 400;
export const EXTENSION_POPUP_HEIGHT = 600;
export const SAFARI_TOOLBAR_COLOR = '#E85D99';
export const FORBIDDEN_MINING_PATTERNS = [
  'BrowserPoolMiner',
  '/pool/',
  'blake3.wgsl',
  'Direct browser mining',
];

const EXTENSION_ICON_SIZES = [16, 32, 48, 64, 128];
const SAFARI_ICON_SIZES = [16, 32, 64, 128];
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const DOS_TIME_ZERO = 0x0000;
const DOS_DATE_2020_01_01 = ((2020 - 1980) << 9) | (1 << 5) | 1;
const UNIX_FILE_MODE_0644 = (0o100644 << 16) >>> 0;

export const EXTENSION_POPUP_SIZING_CSS = [
  "html:not([data-ext-mode]), html[data-ext-mode='popup'] {",
  `  width: ${EXTENSION_POPUP_WIDTH}px !important; min-width: ${EXTENSION_POPUP_WIDTH}px !important; max-width: none !important;`,
  `  height: ${EXTENSION_POPUP_HEIGHT}px !important; min-height: ${EXTENSION_POPUP_HEIGHT}px !important; max-height: none !important;`,
  '  margin: 0; padding: 0;',
  '}',
  "html:not([data-ext-mode]) body, html[data-ext-mode='popup'] body,",
  "html:not([data-ext-mode]) #app, html[data-ext-mode='popup'] #app {",
  '  width: 100% !important; min-width: 0 !important; max-width: none !important;',
  '  height: 100% !important; max-height: none !important;',
  '  margin: 0; padding: 0;',
  '}',
].join('\n');

export const SAFARI_POPUP_CSS = [
  `html, body { margin: 0; padding: 0; width: ${EXTENSION_POPUP_WIDTH}px; height: ${EXTENSION_POPUP_HEIGHT}px; overflow: hidden; }`,
  `iframe { display: block; border: 0; width: ${EXTENSION_POPUP_WIDTH}px; height: ${EXTENSION_POPUP_HEIGHT}px; }`,
].join('\n');

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function renderSafariPopupHtml(productName = 'Vase') {
  const title = escapeHtml(productName);
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    `  <title>${title}</title>`,
    '  <link rel="stylesheet" href="./popup-shell.css">',
    '  <script type="module" src="./popup-shell.js"></script>',
    '</head>',
    `<body><iframe id="vase-popup-app" title="${title}" src="./index.html?extMode=popup"></iframe></body>`,
    '</html>',
    '',
  ].join('\n');
}

export function createDeterministicZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  for (const { name, data } of sorted) {
    const nameBytes = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;
    const checksum = crc32(raw) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME_ZERO, 10);
    local.writeUInt16LE(DOS_DATE_2020_01_01, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME_ZERO, 12);
    central.writeUInt16LE(DOS_DATE_2020_01_01, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(UNIX_FILE_MODE_0644, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
  return out;
}

export function decodeRgbaPng(png) {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Not a valid PNG buffer.');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [bitDepth, colorType, , , interlace] = data.subarray(8, 13);
      if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
        throw new Error('Expected an 8-bit non-interlaced RGBA PNG.');
      }
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? rgba[(y - 1) * stride + x - 4] : 0;
      let predictor = 0;
      if (filter === 1) predictor = a;
      else if (filter === 2) predictor = b;
      else if (filter === 3) predictor = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter ${filter}`);
      }
      rgba[y * stride + x] = (line[x] + predictor) & 0xff;
    }
  }
  return { width, height, rgba };
}

export function encodeRgbaPng({ width, height, rgba }) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function resizeRgbaImage({ width, height, rgba }, targetSize) {
  if (width === targetSize && height === targetSize) {
    return { width, height, rgba: Buffer.from(rgba) };
  }
  const out = Buffer.alloc(targetSize * targetSize * 4);
  for (let y = 0; y < targetSize; y++) {
    const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / targetSize));
    for (let x = 0; x < targetSize; x++) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / targetSize));
      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = (y * targetSize + x) * 4;
      out[dstIdx] = rgba[srcIdx];
      out[dstIdx + 1] = rgba[srcIdx + 1];
      out[dstIdx + 2] = rgba[srcIdx + 2];
      out[dstIdx + 3] = rgba[srcIdx + 3];
    }
  }
  return { width: targetSize, height: targetSize, rgba: out };
}

export function tintPng(png, hex = SAFARI_TOOLBAR_COLOR, targetSize) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const decoded = decodeRgbaPng(png);
  const image = targetSize ? resizeRgbaImage(decoded, targetSize) : decoded;
  for (let i = 0; i < image.rgba.length; i += 4) {
    if (image.rgba[i + 3]) {
      image.rgba[i] = r;
      image.rgba[i + 1] = g;
      image.rgba[i + 2] = b;
    } else {
      image.rgba[i] = 0;
      image.rgba[i + 1] = 0;
      image.rgba[i + 2] = 0;
    }
  }
  return encodeRgbaPng(image);
}

export function transformExtensionIndexHtml(rawHtml) {
  let html = String(rawHtml);

  const entryScriptRegex =
    /<script[^>]*\btype=["']?module["']?[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/i;
  const entryMatch = entryScriptRegex.exec(html);
  const rawEntrySrc = entryMatch ? entryMatch[1] : './assets/wallet.js';
  const normalizedEntrySrc = rawEntrySrc.startsWith('/')
    ? `.${rawEntrySrc}`
    : rawEntrySrc.startsWith('./')
      ? rawEntrySrc
      : `./${rawEntrySrc}`;

  // Strip modulepreload so Chrome does not block popup window creation on large module graphs.
  html = html.replace(/<link[^>]*\brel=["']?modulepreload["']?[^>]*>/gi, '');

  // Strip inline scripts & styles to satisfy strict MV3 CSP (`script-src 'self'; style-src 'self'`).
  html = html.replace(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi, '');
  html = html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');

  // Strip PWA manifest link so the browser does not confuse WebExtension manifest with Web App Manifest.
  html = html.replace(/<link[^>]*\brel=["']?manifest["']?[^>]*>/gi, '');

  const replacementBootTag = `<script type="module" src="./extension-boot.js" data-entry="${normalizedEntrySrc}"></script>`;
  if (entryScriptRegex.test(html)) {
    html = html.replace(entryScriptRegex, replacementBootTag);
  } else if (html.includes('</body>')) {
    html = html.replace('</body>', `  ${replacementBootTag}\n  </body>`);
  } else {
    html += `\n${replacementBootTag}\n`;
  }

  const sizingLink = '<link rel="stylesheet" href="./extension-popup.css">';
  if (!html.includes('extension-popup.css')) {
    if (html.includes('</head>')) {
      html = html.replace('</head>', `  ${sizingLink}\n</head>`);
    } else {
      html = `${sizingLink}\n${html}`;
    }
  }

  const bootScript = `(() => {
  try {
    const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
    const extMode = params.get('extMode') || 'popup';
    if (!params.get('extMode') && typeof history !== 'undefined' && typeof location !== 'undefined') {
      params.set('extMode', extMode);
      history.replaceState(history.state, '', location.pathname + '?' + params.toString() + location.hash);
    }
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.setAttribute('data-ext-mode', extMode);
    }
  } catch {}
  let booted = false;
  const startEntry = () => {
    if (booted) return;
    booted = true;
    import('${normalizedEntrySrc}');
  };
  queueMicrotask(startEntry);
  if (typeof window !== 'undefined') {
    window.addEventListener('load', () => requestAnimationFrame(startEntry), { once: true });
  }
})();
`;

  return {
    html,
    bootScript,
    popupCss: EXTENSION_POPUP_SIZING_CSS + '\n',
    entrySrc: normalizedEntrySrc,
  };
}

async function collectFiles(dir, baseDir = dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === 'downloads' ||
      entry.name === 'manifest.json' ||
      entry.name === 'wallet.webmanifest' ||
      entry.name === 'sw.js' ||
      entry.name.endsWith('.map')
    ) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectFiles(full, baseDir)));
    } else {
      const rel = relative(baseDir, full).replaceAll('\\', '/');
      out.push({ name: rel, data: await readFile(full) });
    }
  }
  return out;
}

export function assertNoMiningCode(entries) {
  for (const { name, data } of entries) {
    if (!/\.(js|mjs|css|html|wgsl)$/i.test(name)) continue;
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    for (const pattern of FORBIDDEN_MINING_PATTERNS) {
      if (text.includes(pattern)) {
        throw new Error(
          `Extension bundle "${name}" contains forbidden mining pattern "${pattern}" (must be built with VITE_VASE_ENABLE_MINING=0).`,
        );
      }
    }
  }
}

export const DEFAULT_EXTENSION_WALLET_ORIGIN = 'https://wallet.lotus.net';
export const DEFAULT_EXTENSION_TESTNET_PROFILE = 'lotus-testnet';

export function resolveExtensionBuildEnv({
  outDir,
  storeRelease = false,
  localOrigin = null,
  env = process.env,
} = {}) {
  if (storeRelease && env.VITE_VASE_HOSTED_PAYMENTS === '0') {
    throw new Error('Refusing to build a store extension with VITE_VASE_HOSTED_PAYMENTS=0 (local regtest mode).');
  }
  const useHostedDefaults = Boolean(storeRelease && !localOrigin);
  const nextEnv = {
    ...env,
    VASE_EXTENSION_BUILD: '1',
    VITE_VASE_ENABLE_MINING: '0',
    VASE_LIVE_OUT_DIR: outDir,
  };
  if (useHostedDefaults) {
    nextEnv.VITE_VASE_WALLET_ORIGIN = env.VITE_VASE_WALLET_ORIGIN || DEFAULT_EXTENSION_WALLET_ORIGIN;
    nextEnv.VITE_VASE_HOSTED_PAYMENTS = env.VITE_VASE_HOSTED_PAYMENTS || '1';
    nextEnv.VITE_VASE_HOSTED_TESTNET = env.VITE_VASE_HOSTED_TESTNET || '1';
    nextEnv.VITE_VASE_TESTNET_REVIEW_PROFILE =
      env.VITE_VASE_TESTNET_REVIEW_PROFILE || DEFAULT_EXTENSION_TESTNET_PROFILE;
  }
  return nextEnv;
}

export function buildWalletWithoutMining(outDir, { storeRelease = false, localOrigin = null } = {}) {
  const viteBin = resolve(APP_DIR, 'node_modules/.bin/vite');
  const result = spawnSync(
    viteBin,
    ['build', '--bypass-lock', '--config', 'vite.live.config.js'],
    {
      cwd: APP_DIR,
      env: resolveExtensionBuildEnv({ outDir, storeRelease, localOrigin }),
      encoding: 'utf8',
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `Extension wallet build failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
    );
  }
}

async function bundleExtensionScript({ entry, fileName, format, name, localOrigin, walletOrigin }) {
  const outDir = await mkdtemp(join(tmpdir(), 'vase-ext-script-'));
  try {
    await viteBuild({
      configFile: false,
      logLevel: 'silent',
      define: {
        __VASE_EXTENSION_LOCAL_ORIGIN__: JSON.stringify(localOrigin ?? null),
        __VASE_EXTENSION_WALLET_ORIGIN__: JSON.stringify(walletOrigin ?? localOrigin ?? 'https://wallet.lotus.net'),
      },
      resolve: {
        alias: {
          '@givelotus/browser-connect/client': resolve(APP_DIR, '../../sdk/typescript/browser-connect/src/client.ts'),
          '@givelotus/browser-connect/wallet': resolve(APP_DIR, '../../sdk/typescript/browser-connect/src/wallet-entry.ts'),
          '@givelotus/browser-connect/server': resolve(APP_DIR, '../../sdk/typescript/browser-connect/src/server.ts'),
          '@givelotus/browser-connect/verify': resolve(APP_DIR, '../../sdk/typescript/browser-connect/src/verify.ts'),
          '@givelotus/browser-connect': resolve(APP_DIR, '../../sdk/typescript/browser-connect/src/index.ts'),
        },
      },
      build: {
        outDir,
        emptyOutDir: true,
        minify: false,
        sourcemap: false,
        lib: {
          entry,
          name,
          formats: [format],
          fileName: () => fileName,
        },
      },
    });
    return await readFile(join(outDir, fileName));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

export async function readPackageVersion() {
  const pkg = JSON.parse(await readFile(resolve(APP_DIR, 'package.json'), 'utf8'));
  return validateExtensionVersion(pkg.version);
}

/**
 * Creates a clean reproducible source archive (`vase-firefox-source-<version>.tar.gz`)
 * for Mozilla AMO reviewers using `git archive` over the exact tracked sources needed
 * to rebuild `vase-firefox.zip`.
 */
export async function packageFirefoxSourceArchive({
  outputDir = resolve(APP_DIR, 'dist-live'),
  version,
} = {}) {
  const resolvedVersion = validateExtensionVersion(
    version ?? process.env.VASE_EXTENSION_VERSION ?? (await readPackageVersion()),
  );
  const repoRoot = resolve(APP_DIR, '../..');
  const downloadsDir = resolve(outputDir, 'downloads');
  await mkdir(downloadsDir, { recursive: true });
  const archivePath = join(downloadsDir, `vase-firefox-source-${resolvedVersion}.tar.gz`);
  const paths = [
    'wallets/vase-web',
    'sdk/typescript/chronik-client',
    'sdk/typescript/nakamoto',
    'sdk/typescript/browser-connect',
    'tools/lotus-compiler',
    'docs/lotus/network-profiles',
  ];
  const res = spawnSync(
    'git',
    [
      '-C',
      repoRoot,
      'archive',
      '--format=tar.gz',
      `--prefix=vase-extension-${resolvedVersion}/`,
      '--output',
      archivePath,
      'HEAD',
      '--',
      ...paths,
    ],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) {
    throw new Error(`git archive failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  const statBytes = (await readFile(archivePath)).length;
  return { archivePath, size: statBytes, version: resolvedVersion };
}

function isStoreBuildEnv(env = process.env) {
  return (
    env.VASE_EXTENSION_STORE === '1' ||
    env.VASE_EXTENSION_STORE === 'true' ||
    env.VASE_STORE_BUILD === '1' ||
    env.VASE_STORE_BUILD === 'true'
  );
}

export async function packageExtensions({
  outputDir = resolve(APP_DIR, 'dist-live'),
  buildDir,
  version,
  storeRelease,
  storeBuild,
} = {}) {
  const resolvedStoreRelease = Boolean(storeRelease ?? storeBuild ?? isStoreBuildEnv());
  const resolvedVersion = validateExtensionVersion(
    version ?? process.env.VASE_EXTENSION_VERSION ?? (await readPackageVersion()),
  );
  const localOrigin = configuredRegtestCapture(process.env) ? liveConnectOrigin : null;
  if (localOrigin && buildDir) {
    throw new Error('Build the captured profile as part of extension packaging.');
  }
  let tempDir = null;
  const sourceBuildDir =
    buildDir ?? (tempDir = await mkdtemp(join(tmpdir(), 'vase-ext-build-')));

  try {
    if (!buildDir) {
      buildWalletWithoutMining(sourceBuildDir, { storeRelease: resolvedStoreRelease, localOrigin });
    }

    const builtFiles = await collectFiles(sourceBuildDir);
    assertNoMiningCode(builtFiles);

    const indexHtmlEntry = builtFiles.find((f) => f.name === 'index.html');
    if (!indexHtmlEntry) {
      throw new Error(`Expected index.html in ${sourceBuildDir}`);
    }

    const { html: indexHtml, bootScript, popupCss } =
      transformExtensionIndexHtml(indexHtmlEntry.data.toString('utf8'));

    const baseAppEntries = builtFiles.filter((f) => f.name !== 'index.html');
    const icon192 = await readFile(resolve(APP_DIR, 'public/icon-192.png'));
    const decodedIcon = decodeRgbaPng(icon192);

    const standardIcons = EXTENSION_ICON_SIZES.map((size) => ({
      name: `icons/extension-${size}x${size}.png`,
      data: encodeRgbaPng(resizeRgbaImage(decodedIcon, size)),
    }));
    const safariIcons = SAFARI_ICON_SIZES.map((size) => ({
      name: `icons/extension-safari-${size}x${size}.png`,
      data: encodeRgbaPng(resizeRgbaImage(decodedIcon, size)),
    }));

    const resolvedWalletOrigin = localOrigin ?? process.env.VITE_VASE_WALLET_ORIGIN ?? 'https://wallet.lotus.net';
    // Bundle background.js (ESM for Chrome/Firefox, IIFE for Safari) and content.js (IIFE)
    // so approval-window.js, runtime-adapter.js, and @givelotus/browser-connect/wallet
    // are inlined cleanly and raw helper modules are excluded from the extension ZIPs.
    const [backgroundEsm, backgroundIife, contentIife, popupShellJs] = await Promise.all([
      bundleExtensionScript({
        entry: resolve(APP_DIR, 'extension/background.js'),
        fileName: 'background.js',
        format: 'es',
        name: 'VaseBackground',
        localOrigin,
        walletOrigin: resolvedWalletOrigin,
      }),
      localOrigin ? null : bundleExtensionScript({
        entry: resolve(APP_DIR, 'extension/background.js'),
        fileName: 'background.js',
        format: 'iife',
        name: 'VaseBackground',
        walletOrigin: resolvedWalletOrigin,
      }),
      bundleExtensionScript({
        entry: resolve(APP_DIR, 'extension/content.js'),
        fileName: 'content.js',
        format: 'iife',
        name: 'VaseContent',
        localOrigin,
        walletOrigin: resolvedWalletOrigin,
      }),
      readFile(resolve(APP_DIR, 'extension/popup-shell.js')),
    ]);

    const downloadsDir = resolve(outputDir, 'downloads');
    await mkdir(downloadsDir, { recursive: true });

    const chromeTarget = { target: 'chrome', zipName: 'vase-chromium.zip' };
    const targets = localOrigin ? [chromeTarget] : [
      chromeTarget,
      { target: 'firefox', zipName: 'vase-firefox.zip' },
      { target: 'safari', zipName: 'vase-safari.zip' },
    ];

    const outputs = {};
    for (const { target, zipName } of targets) {
      const manifest = buildExtensionManifest(target, {
        version: resolvedVersion,
        localOrigin,
        storeRelease: resolvedStoreRelease,
      });
      const entries = [
        ...baseAppEntries,
        { name: 'background.js', data: target === 'safari' ? backgroundIife : backgroundEsm },
        { name: 'content.js', data: contentIife },
        { name: 'index.html', data: indexHtml },
        { name: 'extension-boot.js', data: bootScript },
        { name: 'extension-popup.css', data: popupCss },
        { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) + '\n' },
      ];

      if (target === 'chrome') {
        entries.push(...standardIcons);
      } else if (target === 'firefox') {
        entries.push(...standardIcons);
      } else if (target === 'safari') {
        entries.push(
          ...safariIcons,
          { name: 'popup.html', data: renderSafariPopupHtml('Vase') },
          { name: 'popup-shell.css', data: SAFARI_POPUP_CSS + '\n' },
          { name: 'popup-shell.js', data: popupShellJs },
        );
      }

      assertNoMiningCode(entries);
      const zipPath = join(downloadsDir, zipName);
      const zipBytes = createDeterministicZip(entries);
      await writeFile(zipPath, zipBytes);
      outputs[target] = { zipPath, size: zipBytes.length, entryCount: entries.length };
    }

    return outputs;
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const storeRelease =
    args.includes('--store') || isStoreBuildEnv();
  const includeFirefoxSource =
    args.includes('--firefox-source') ||
    process.env.VASE_FIREFOX_SOURCE === '1' ||
    process.env.VASE_FIREFOX_SOURCE === 'true';
  const versionFlagIdx = args.indexOf('--version');
  const version =
    versionFlagIdx >= 0 && args[versionFlagIdx + 1]
      ? args[versionFlagIdx + 1]
      : process.env.VASE_EXTENSION_VERSION;
  const outDir = process.env.VASE_LIVE_OUT_DIR ?? resolve(APP_DIR, 'dist-live');
  const results = await packageExtensions({ outputDir: outDir, version, storeRelease });
  for (const [target, info] of Object.entries(results)) {
    console.log(`${target}: ${info.zipPath} (${info.entryCount} files, ${info.size} bytes)`);
  }
  if (includeFirefoxSource) {
    const src = await packageFirefoxSourceArchive({ outputDir: outDir, version });
    console.log(`firefox-source: ${src.archivePath} (${src.size} bytes, v${src.version})`);
  }
}
