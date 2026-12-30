import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('LiveWallet.vue never renders Scanner on History/Ledger and collapses Scanner after Send scan', () => {
  const src = readFileSync(resolve(APP_DIR, 'src/LiveWallet.vue'), 'utf8');
  const scannerMatches = src.match(/<Scanner\b/g) ?? [];
  assert.equal(scannerMatches.length, 1, 'Scanner should only be rendered once (on Send)');
  assert.match(src, /const sendScannerOpen = ref\(false\);/);
  assert.match(src, /v-if="showCamera && sendScannerOpen && walletReady && !busy && !unresolved"/);
  assert.match(src, /:auto-start="true"/);
  assert.match(src, /@close="sendScannerOpen = false"/);
  assert.match(src, /function composeScanned\(request\) \{[\s\S]*?sendScannerOpen\.value = false;/);
  assert.equal(/showCamera\.value\s*=/.test(src), false, 'Must not mutate boolean showCamera as a ref');
  assert.match(src, /data-testid="recipient-scan-btn"/);
});

test('the Send scanner opens a scanned Sign in with Vase code', () => {
  const live = readFileSync(resolve(APP_DIR, 'src/LiveWallet.vue'), 'utf8');
  const access = readFileSync(resolve(APP_DIR, 'src/WalletAccess.vue'), 'utf8');
  assert.match(live, /intent\.kind === 'auth'\) \{\s*sendScannerOpen\.value = false;\s*emit\('connect-intent', intent\);/);
  assert.match(access, /intent\?\.kind === 'auth'\) \{[\s\S]{0,80}pendingAuthEntry\.value = intent;/);
});

test('Scanner.vue supports autoStart for single-tap scanning and emits close on cancel', () => {
  const src = readFileSync(resolve(APP_DIR, 'src/Scanner.vue'), 'utf8');
  assert.match(src, /autoStart:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/);
  assert.match(src, /defineEmits\(\['recipient',\s*'intent',\s*'close'\]\)/);
  assert.match(src, /if \(props\.autoStart\)/);
  assert.match(src, /emit\('close'\)/);
});

test('WalletPairing.vue auto-starts Scanner and closes it cleanly', () => {
  const src = readFileSync(resolve(APP_DIR, 'src/WalletPairing.vue'), 'utf8');
  assert.match(src, /<Scanner[\s\S]*?:auto-start="true"[\s\S]*?@close="showScanner = false"/);
});

test('AmountCalculator.vue and style.css disable double-tap zoom via touch-action: manipulation', () => {
  const calc = readFileSync(resolve(APP_DIR, 'src/AmountCalculator.vue'), 'utf8');
  const css = readFileSync(resolve(APP_DIR, 'src/style.css'), 'utf8');
  assert.match(calc, /\.calc-key\s*\{[\s\S]*?touch-action:\s*manipulation;/);
  assert.match(calc, /\.calc-util-btn\s*\{[\s\S]*?touch-action:\s*manipulation;/);
  assert.match(css, /button,\s*input,\s*textarea,\s*select\s*\{[^}]*touch-action:\s*manipulation;/);
});

test('SnowstormStepper.vue adapts grid columns to step count', () => {
  const src = readFileSync(resolve(APP_DIR, 'src/SnowstormStepper.vue'), 'utf8');
  assert.match(src, /--step-count['"]?:\s*progress\.steps\.length/);
  assert.match(src, /grid-template-columns:\s*repeat\(var\(--step-count,\s*3\),\s*minmax\(0,\s*1fr\)\);/);
});

test('wallet-profile.js enforces a network verification timeout and WalletAccess shows loading state', () => {
  const profile = readFileSync(resolve(APP_DIR, 'src/wallet-profile.js'), 'utf8');
  const access = readFileSync(resolve(APP_DIR, 'src/WalletAccess.vue'), 'utf8');
  assert.match(profile, /NODE_PROFILE_FETCH_TIMEOUT_MS\s*=\s*10_000/);
  assert.match(profile, /function fetchWithTimeout\(/);
  assert.match(access, /Connecting to Lotus network…/);
  assert.match(access, /mode !== 'pair'/);
});

test('WalletAccess.vue exposes Switch or reset wallet on account-unlock and archives account wallet', () => {
  const access = readFileSync(resolve(APP_DIR, 'src/WalletAccess.vue'), 'utf8');
  const flow = readFileSync(resolve(APP_DIR, 'src/account-wallet-flow.js'), 'utf8');
  assert.match(access, /mode === 'unlock' \|\| mode === 'account-unlock' \|\| mode === 'account-recover-previous'/);
  assert.match(access, /archiveAccountWallet\(checkpoint\.value,\s*accountRecord\.value\)/);
  assert.match(flow, /belongs to a different Lotus account\. Use “Switch or reset wallet in this browser”/);
  assert.match(flow, /belongs to a different Lotus network\. Use “Switch or reset wallet in this browser”/);
});

test('Vase global button styles do not clobber @givelotus/ui primitives and notification enable has a timeout guard', () => {
  const css = readFileSync(resolve(APP_DIR, 'src/style.css'), 'utf8');
  const live = readFileSync(resolve(APP_DIR, 'src/LiveWallet.vue'), 'utf8');
  assert.match(css, /button:where\(:not\(\[class\*="ui-"\]\)\)\s*\{/);
  assert.match(live, /async function onEnableNotificationsFromBanner\(\)[\s\S]*?Promise\.race\(/);
});

test('Account unlock screen avoids duplicate headings, debug revision copy, and cramped header/banner spacing', () => {
  const access = readFileSync(resolve(APP_DIR, 'src/WalletAccess.vue'), 'utf8');
  const panel = readFileSync(resolve(APP_DIR, 'src/AccountWalletPanel.vue'), 'utf8');
  assert.match(access, /<AccountWalletPanel[\s\S]*?:hide-heading="true"/);
  assert.match(access, /\.network-pill-select\s*\{[\s\S]*?border-radius:\s*999px;/);
  assert.match(access, /\.access-back-btn\s*\{[\s\S]*?margin:\s*0 0 \.6rem;/);
  assert.match(access, /\.ext-auth-banner\s*\{[\s\S]*?margin:\s*0 0 0\.85rem;/);
  assert.match(panel, /v-if="record && unlocked"[\s\S]*?data-testid="lotus-wallet-record"/);
});

test('Browser miner requests high-performance WebGPU adapter and WalletMining displays active GPU', () => {
  const worker = readFileSync(resolve(APP_DIR, '../node-pwa/src/mining/worker.js'), 'utf8');
  const poolMiner = readFileSync(resolve(APP_DIR, '../node-pwa/src/lib/browser-pool-miner.js'), 'utf8');
  const soloMiner = readFileSync(resolve(APP_DIR, '../node-pwa/src/lib/browser-miner.js'), 'utf8');
  const ui = readFileSync(resolve(APP_DIR, 'src/WalletMining.vue'), 'utf8');
  assert.match(worker, /requestAdapter\(\{\s*powerPreference:\s*'high-performance'\s*\}\)/);
  assert.match(worker, /postMessage\(\{\s*type:\s*'adapter',\s*gpu:\s*gpuLabel\s*\}\)/);
  assert.match(poolMiner, /if \(data\.type === 'adapter'\)/);
  assert.match(soloMiner, /if \(data\.type === 'adapter'\) return;/);
  assert.match(ui, /data-testid="mining-gpu-adapter"/);
});

test('WalletAccess surfaces specific startup failure reason and wallet-profile preserves HTTP status', () => {
  const access = readFileSync(resolve(APP_DIR, 'src/WalletAccess.vue'), 'utf8');
  const profile = readFileSync(resolve(APP_DIR, 'src/wallet-profile.js'), 'utf8');
  assert.match(profile, /err\.httpStatus = response\.status;/);
  assert.match(access, /function describeInitFailure\(failure\)/);
  assert.match(access, /data-testid="init-error-detail"/);
});

test('Offline unlock does not crash inspectMode and LiveWallet shows indexer-offline banner with cached balances', () => {
  const access = readFileSync(resolve(APP_DIR, 'src/WalletAccess.vue'), 'utf8');
  const live = readFileSync(resolve(APP_DIR, 'src/LiveWallet.vue'), 'utf8');
  assert.match(access, /try\s*\{\s*accountChain\.value = qualifiedAccountWalletChain/);
  assert.match(access, /lastVerifiedCheckpoint\(\) \?\? \(network\?\.genesis\?\.from === 'constant'/);
  assert.match(live, /data-testid="indexer-offline-banner"/);
  assert.match(live, /Unable to connect to indexer\./);
  assert.match(live, /cacheBalanceSnapshot\(cacheIdentity/);
  assert.match(live, /cachedCheckpointBalanceSnapshot\(props\.checkpoint\)/);
});

test('AccountWalletPanel displays signed-in Lotus email, stays signed in after backup, and auto-downloads single backup', () => {
  const panel = readFileSync(resolve(APP_DIR, 'src/AccountWalletPanel.vue'), 'utf8');
  assert.match(panel, /data-testid="lotus-signed-in-email"/);
  assert.match(panel, /async function loadSignedInAccount\(\)/);
  assert.match(panel, /if \(name === 'backup'\)\s*\{[\s\S]*?void loadSignedInAccount\(\);/);
  assert.match(panel, /availableBackups\.value\.length === 1[\s\S]*?props\.perform\('restore'/);
});

test('AccountWalletPanel uses default receiving address in lieu of wallet name and falls back to Default', () => {
  const panel = readFileSync(resolve(APP_DIR, 'src/AccountWalletPanel.vue'), 'utf8');
  assert.match(panel, /const DEFAULT_WALLET_NAME\s*=\s*'Default'/);
  assert.match(panel, /function walletTitle\(item\)/);
  assert.match(panel, /return name \|\| shortWalletAddress\(item\?\.defaultAddress\) \|\| DEFAULT_WALLET_NAME/);
  assert.match(panel, /activeMatch\?\.walletName \|\| DEFAULT_WALLET_NAME/);
});

test('Pay cannot be clicked while a refresh would make the wallet ignore the click', () => {
  const live = readFileSync(resolve(APP_DIR, 'src/LiveWallet.vue'), 'utf8');
  assert.match(live, /async function update\(action\) \{\n {2}if \(chainBusy\.value/);
  const started = [...live.matchAll(/<button[^>]*@click="(?:send|update\([^"]*\))"[^>]*>/g)].map(([tag]) => tag);
  assert.equal(started.length, 2);
  for (const tag of started) assert.match(tag, /:disabled="chainBusy"/);
});
