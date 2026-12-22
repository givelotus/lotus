import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
export const VASE_WEB_DIR = resolve(__dirname, '..');
export const DEFAULT_DESKTOP_WALLET_ORIGIN = 'https://wallet.lotus.net';
export const DEFAULT_DESKTOP_TESTNET_PROFILE = 'lotus-testnet';
export const CHRONIK_CLIENT_DIR = resolve(VASE_WEB_DIR, '../../sdk/typescript/chronik-client');
export const CHRONIK_CLIENT_DIST = resolve(CHRONIK_CLIENT_DIR, 'dist/index.js');

export const DESKTOP_PROFILES = Object.freeze({
  store: {
    profile: 'store',
    miningEnabled: false,
    defaultOutDir: 'dist-desktop-store',
  },
  direct: {
    profile: 'direct',
    miningEnabled: true,
    defaultOutDir: 'dist-desktop-direct',
  },
});

export const REQUIRED_DESKTOP_PUBLIC_ASSETS = Object.freeze([
  'icon-192.png',
  'icon-512.png',
  'lotus-icon.png',
]);

export const DESKTOP_STORE_FORBIDDEN_MINING_PATTERNS = Object.freeze([
  'BrowserPoolMiner',
  '/pool/',
  'blake3.wgsl',
  'Direct browser mining',
  'native-mining-pool',
  'mining-display',
]);

const TEXT_AUDIT_EXTENSIONS = /\.(js|mjs|cjs|css|html|htm|wgsl|json|xml|plist|txt|map|svg)$/i;

export function resolveDesktopProfile(profileName, env = process.env) {
  const normalized = String(profileName ?? env.VASE_DESKTOP_PROFILE ?? '').trim().toLowerCase();
  const config = DESKTOP_PROFILES[normalized];
  if (!config) {
    throw new Error(
      `Invalid desktop build profile "${normalized || '(empty)'}". Expected --profile store or --profile direct.`,
    );
  }
  if (config.profile === 'store' && env.VITE_VASE_ENABLE_MINING === '1') {
    throw new Error(
      'Refusing to build the "store" desktop profile with VITE_VASE_ENABLE_MINING=1 (store builds must disable mining).',
    );
  }
  return config;
}

export async function collectDirectoryEntries(dirPath, baseDir = dirPath) {
  const entries = [];
  const dirents = await readdir(dirPath, { withFileTypes: true });
  for (const dirent of dirents) {
    const fullPath = join(dirPath, dirent.name);
    if (dirent.isDirectory()) {
      entries.push(...(await collectDirectoryEntries(fullPath, baseDir)));
    } else if (dirent.isFile()) {
      const rel = relative(baseDir, fullPath).replaceAll('\\', '/');
      entries.push({ name: rel, data: await readFile(fullPath) });
    }
  }
  return entries;
}

export function auditNoMiningInEntries(entries, contextLabel = 'Desktop store bundle') {
  const violations = [];
  for (const { name, data } of entries) {
    for (const pattern of DESKTOP_STORE_FORBIDDEN_MINING_PATTERNS) {
      if (name.includes(pattern)) {
        violations.push(`${contextLabel} filename "${name}" matches forbidden mining pattern "${pattern}".`);
      }
    }
    if (!TEXT_AUDIT_EXTENSIONS.test(name)) continue;
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    for (const pattern of DESKTOP_STORE_FORBIDDEN_MINING_PATTERNS) {
      if (text.includes(pattern)) {
        violations.push(
          `${contextLabel} "${name}" contains forbidden mining pattern "${pattern}" (must be built with VITE_VASE_ENABLE_MINING=0).`,
        );
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(violations.join('\n'));
  }
  return { checkedFiles: entries.length };
}

export async function auditNoMiningInDirectory(dirPath, contextLabel = 'Desktop store bundle') {
  const resolved = resolve(dirPath);
  const entries = await collectDirectoryEntries(resolved);
  if (entries.length === 0) {
    throw new Error(`${contextLabel} directory "${resolved}" is empty.`);
  }
  return auditNoMiningInEntries(entries, contextLabel);
}

export async function verifyRequiredDesktopAssets(outDir) {
  const resolved = resolve(outDir);
  for (const asset of REQUIRED_DESKTOP_PUBLIC_ASSETS) {
    const assetPath = join(resolved, asset);
    try {
      await access(assetPath);
    } catch {
      throw new Error(`Desktop build output "${resolved}" is missing required public asset "${asset}".`);
    }
  }
}

export function ensureChronikClientBuilt(env = process.env) {
  if (existsSync(CHRONIK_CLIENT_DIST)) return;
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  if (!existsSync(resolve(CHRONIK_CLIENT_DIR, 'node_modules'))) {
    const install = spawnSync(npmCmd, ['install', '--no-package-lock', '--silent'], {
      cwd: CHRONIK_CLIENT_DIR,
      env,
      encoding: 'utf8',
    });
    if (install.status !== 0) {
      throw new Error(
        `Missing ${CHRONIK_CLIENT_DIST} and failed to install @givelotus/chronik-client dependencies (exit ${install.status}).\n` +
        `Run manually: npm --prefix sdk/typescript/chronik-client install && npm --prefix sdk/typescript/chronik-client run build\n` +
        `${install.stderr || install.stdout}`,
      );
    }
  }
  const build = spawnSync(npmCmd, ['run', 'build'], {
    cwd: CHRONIK_CLIENT_DIR,
    env,
    encoding: 'utf8',
  });
  if (build.status !== 0 || !existsSync(CHRONIK_CLIENT_DIST)) {
    throw new Error(
      `Missing ${CHRONIK_CLIENT_DIST} and failed to build @givelotus/chronik-client (exit ${build.status}).\n` +
      `Run manually: npm --prefix sdk/typescript/chronik-client install && npm --prefix sdk/typescript/chronik-client run build\n` +
      `${build.stderr || build.stdout}`,
    );
  }
}

export function resolveDesktopBuildEnv(config, targetOutDir, env = process.env) {
  const hostedPayments = env.VITE_VASE_HOSTED_PAYMENTS ?? '1';
  const hostedEnv = hostedPayments === '1'
    ? {
        VITE_VASE_HOSTED_TESTNET: env.VITE_VASE_HOSTED_TESTNET ?? '1',
        VITE_VASE_TESTNET_REVIEW_PROFILE:
          env.VITE_VASE_TESTNET_REVIEW_PROFILE || DEFAULT_DESKTOP_TESTNET_PROFILE,
      }
    : {};
  return {
    ...env,
    VASE_DESKTOP_BUILD: '1',
    VASE_LIVE_OUT_DIR: targetOutDir,
    VITE_VASE_ENABLE_MINING: config.miningEnabled ? '1' : '0',
    VITE_VASE_WALLET_ORIGIN: env.VITE_VASE_WALLET_ORIGIN || DEFAULT_DESKTOP_WALLET_ORIGIN,
    VITE_VASE_HOSTED_PAYMENTS: hostedPayments,
    ...hostedEnv,
  };
}

export async function buildDesktopWeb({
  profile,
  outDir,
  env = process.env,
  cwd = VASE_WEB_DIR,
} = {}) {
  const config = resolveDesktopProfile(profile, env);
  const targetOutDir = outDir
    ? resolve(cwd, outDir)
    : resolve(cwd, env.VASE_DESKTOP_OUT_DIR ?? config.defaultOutDir);

  const ensureCompiler = spawnSync(
    process.execPath,
    [resolve(VASE_WEB_DIR, 'scripts/ensure-compiler.mjs')],
    { cwd: VASE_WEB_DIR, env, encoding: 'utf8' },
  );
  if (ensureCompiler.status !== 0) {
    throw new Error(
      `ensure-compiler failed (exit ${ensureCompiler.status}):\n${ensureCompiler.stderr || ensureCompiler.stdout}`,
    );
  }

  ensureChronikClientBuilt(env);

  const viteBin = resolve(VASE_WEB_DIR, 'node_modules/.bin/vite');
  const buildEnv = resolveDesktopBuildEnv(config, targetOutDir, env);

  const result = spawnSync(viteBin, ['build', '--config', 'vite.live.config.js'], {
    cwd: VASE_WEB_DIR,
    env: buildEnv,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(
      `Desktop web build (${config.profile}) failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
    );
  }

  await verifyRequiredDesktopAssets(targetOutDir);

  if (config.profile === 'store') {
    await auditNoMiningInDirectory(targetOutDir, 'Desktop store dist');
  }

  return {
    profile: config.profile,
    miningEnabled: config.miningEnabled,
    outDir: targetOutDir,
  };
}

function parseCliArgs(argv) {
  const opts = { profile: undefined, outDir: undefined, auditDirs: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--profile' && argv[i + 1]) {
      opts.profile = argv[++i];
    } else if (arg.startsWith('--profile=')) {
      opts.profile = arg.slice('--profile='.length);
    } else if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = argv[++i];
    } else if (arg.startsWith('--out-dir=')) {
      opts.outDir = arg.slice('--out-dir='.length);
    } else if (arg === '--audit' && argv[i + 1]) {
      opts.auditDirs.push(argv[++i]);
    } else if (arg.startsWith('--audit=')) {
      opts.auditDirs.push(arg.slice('--audit='.length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.auditDirs.length > 0 && !opts.profile) {
    for (const dir of opts.auditDirs) {
      const { checkedFiles } = await auditNoMiningInDirectory(dir, `Store bundle (${dir})`);
      console.log(`Store mining-strip audit passed for ${dir} (${checkedFiles} files checked).`);
    }
  } else {
    const built = await buildDesktopWeb({ profile: opts.profile, outDir: opts.outDir });
    console.log(
      `Built Vase desktop web (${built.profile}, mining=${built.miningEnabled ? 'enabled' : 'stripped'}) -> ${built.outDir}`,
    );
    for (const dir of opts.auditDirs) {
      const { checkedFiles } = await auditNoMiningInDirectory(dir, `Store bundle (${dir})`);
      console.log(`Store mining-strip audit passed for ${dir} (${checkedFiles} files checked).`);
    }
  }
}
