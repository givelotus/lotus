import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createServer } from 'vite';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  CLAIM_CREATE_NOTICE,
  CLAIM_UNLOCK_NOTICE,
  claimWalletNotice,
  clearClaimEntryUrl,
} from '../src/claim-entry.js';
import { getContactsMap, listContacts, saveContact } from '../src/contacts.js';
import {
  amountExceedsBalance,
  describeRecipientValidationError,
  formatGroupedAmount,
  normalizeTypedAmount,
  parsePastedAmount,
} from '../src/send-amount.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

async function withVite(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    await fn(server);
  } finally {
    await server.close();
  }
}

// ---------------------------------------------------------------------------
// @givelotus/ui adoption
// ---------------------------------------------------------------------------

test('Vase consumes @givelotus/ui tokens on a lotus-dark root in every HTML entry', () => {
  for (const page of ['index.html', 'connect.html', 'merchant.html', 'preview.html', 'testnet-status.html']) {
    assert.match(read(`../${page}`), /<html lang="en" data-ui-theme="lotus-dark">/, page);
  }
  for (const entry of ['live-main.js', 'main.js', 'connect-check-page.js', 'merchant.js']) {
    const source = read(`../src/${entry}`);
    const tokens = source.indexOf("import '@givelotus/ui/tokens.css';");
    const primitives = source.indexOf("import '@givelotus/ui/primitives.css';");
    const own = source.indexOf("import './style.css';");
    assert.ok(tokens >= 0 && primitives > tokens && own > primitives, `${entry} loads tokens, primitives, then style.css`);
  }
  for (const config of ['vite.live.config.js', 'vite.config.js']) {
    const source = read(`../${config}`);
    for (const alias of ['@givelotus/ui/lotus', '@givelotus/ui/tokens.css', '@givelotus/ui/primitives.css', '@givelotus/ui']) {
      assert.ok(source.includes(`'${alias}':`), `${config} aliases ${alias}`);
    }
  }
  const pkg = JSON.parse(read('../package.json'));
  assert.equal(pkg.dependencies['@givelotus/ui'], 'file:../../web/lotus-ui');
  assert.equal(Object.keys(pkg.dependencies).some((name) => name.startsWith('@zxcvbn-ts/')), false);
});

test('legacy VaseDrawer and the zxcvbn meter are gone from the Vase sources', () => {
  for (const file of ['LiveWallet.vue', 'GiftClaimView.vue', 'AccountWalletPanel.vue', 'WalletAccess.vue']) {
    const source = read(`../src/${file}`);
    assert.doesNotMatch(source, /VaseDrawer|PasswordStrengthMeter|password-strength\.js/, file);
  }
  const live = read('../src/LiveWallet.vue');
  assert.match(live, /<UiDrawer\s+v-if="inboxOpen"[\s\S]*?side="right"[\s\S]*?flush[\s\S]*?teleport[\s\S]*?:width="420"[\s\S]*?data-testid="inbox-drawer"/);
  const gift = read('../src/GiftClaimView.vue');
  assert.equal((gift.match(/<UiDrawer/g) ?? []).length, 2);
  assert.equal((gift.match(/data-testid="gift-claim-view"/g) ?? []).length, 3);
  assert.match(gift, /content-test-id="gift-pending-sheet"/);
});

test('UiPasswordStrength keeps the neutral entropy readout and the password-strength-meter test id', async () => {
  await withVite(async (server) => {
    const { UiPasswordStrength } = await server.ssrLoadModule('@givelotus/ui');
    const { PASSWORD_STRENGTH_PROPS } = await server.ssrLoadModule('/src/password-strength-labels.js');
    const render = (password) => renderToString(createSSRApp(UiPasswordStrength, {
      ...PASSWORD_STRENGTH_PROPS, password, 'data-testid': 'password-strength-meter',
    }));

    const empty = await render('');
    assert.match(empty, /data-testid="password-strength-meter"/);
    assert.match(empty, /At least 12 characters/);

    const short = await render('Ab1!xy');
    assert.match(short, /data-tier="short"/);
    assert.match(short, /6\/12 characters/);

    const repeated = await render('aaaaaaaaaaaa');
    assert.doesNotMatch(repeated, />(?:Weak|Fair|Good|Strong)</);
    assert.match(repeated, /data-ui-password-strength-bits/);

    const strong = await render('K9#vP2!mQ8@rL4$wX7&nZ3*bC6^fG1%hJ5+tY0=qW8~uE');
    assert.match(strong, /data-tier="strong"/);
    assert.match(strong, /128\+ bits/);
    assert.doesNotMatch(strong, />Strong</);
  });
});

test('UiDrawer renders the pending payment links sheet inline during SSR and keeps every test id', async () => {
  await withVite(async (server) => {
    const sdk = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
    const { default: GiftClaimView } = await server.ssrLoadModule('/src/GiftClaimView.vue');
    const html = await renderToString(createSSRApp(GiftClaimView, {
      chain: sdk.LOTUS_TESTNET, open: true, mode: 'pending',
    }));
    assert.match(html, /data-ui-drawer-side="right"/);
    assert.match(html, /ui-drawer--flush/);
    assert.match(html, /data-testid="gift-claim-view"/);
    assert.match(html, /data-testid="gift-pending-sheet"/);
    assert.match(html, /id="gift-claim-title"/);
    assert.match(html, /aria-label="Close Pending Payment Links"/);
    assert.doesNotMatch(html, /vase-drawer/);
  });
});

// ---------------------------------------------------------------------------
// #743: Create Wallet & Claim, instant contacts, /claim URL cleanup, SSR-safe Teleport
// ---------------------------------------------------------------------------

test('#743 Create Wallet & Claim never opens a vault; it points at the create/unlock form', () => {
  const source = read('../src/WalletAccess.vue');
  const start = source.indexOf('async function createQuickWalletForClaim()');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  assert.ok(start > 0 && body.length > 0);
  assert.doesNotMatch(body, /openVault|crypto\.getRandomValues|'new'/);
  assert.match(body, /claimOverlayOpen\.value = false;/);
  assert.match(body, /claimWalletNotice\(vaultStatus\(checkpoint\.value, \{ chainId: activeChainId\(\) \}\)\)/);
  assert.match(source, /@create-wallet-and-claim="createQuickWalletForClaim"/);

  assert.equal(claimWalletNotice('create'), CLAIM_CREATE_NOTICE);
  assert.equal(claimWalletNotice('unlock'), CLAIM_UNLOCK_NOTICE);
  assert.match(CLAIM_CREATE_NOTICE, /^Create or sign in to a wallet/);
  assert.match(CLAIM_UNLOCK_NOTICE, /^Unlock your wallet/);
});

test('#743 consuming or closing a claim removes /claim from the URL', () => {
  const calls = [];
  const win = (pathname, hash = '') => ({
    location: { pathname, hash },
    history: { replaceState: (...args) => calls.push(args) },
  });
  assert.equal(clearClaimEntryUrl(win('/claim/abc123')), true);
  assert.equal(clearClaimEntryUrl(win('/', '#claim=abc')), true);
  assert.deepEqual(calls, [[null, '', '/'], [null, '', '/']]);
  assert.equal(clearClaimEntryUrl(win('/send')), false);
  assert.equal(calls.length, 2);
  assert.equal(clearClaimEntryUrl(undefined), false);

  const source = read('../src/WalletAccess.vue');
  assert.match(source, /@consume-claim-entry="clearClaimEntryFromUrl"/);
  assert.match(source, /@close="clearClaimEntryFromUrl"/);
  assert.match(source, /function clearClaimEntryFromUrl\(\) \{\s*pendingClaimEntry\.value = null;\s*claimOverlayOpen\.value = false;\s*clearClaimEntryUrl\(\);/);
});

test('#743 a claim refreshes saved contacts instantly and consumes the claim entry', () => {
  const checkpoint = 'checkpoint-743';
  const storage = memoryStorage();
  assert.deepEqual(listContacts(checkpoint, storage), []);
  saveContact(checkpoint, 'xpi1qrecipientpaymentcode', 'Alice', storage);
  assert.deepEqual(listContacts(checkpoint, storage).map((c) => c.label), ['Alice']);
  assert.equal(getContactsMap(checkpoint, storage).xpi1qrecipientpaymentcode, 'Alice');

  const live = read('../src/LiveWallet.vue');
  assert.match(live, /function refreshContacts\(\) \{\s*savedContacts\.value = listContacts\(props\.checkpoint\);\s*contactsByAddress\.value = getContactsMap\(props\.checkpoint\);/);
  assert.match(live, /@complete="\(\) => \{ refreshContacts\(\); [^"]*if \(giftMode === 'claim'\) emit\('consume-claim-entry'\);/);
});

test('#743 the claim overlay teleports on mobile but renders inline under SSR', async () => {
  const source = read('../src/GiftClaimView.vue');
  assert.match(source, /<Teleport to="body" :disabled="!isBrowser">/);
  await withVite(async (server) => {
    const sdk = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
    const { default: GiftClaimView } = await server.ssrLoadModule('/src/GiftClaimView.vue');
    const html = await renderToString(createSSRApp(GiftClaimView, {
      chain: sdk.LOTUS_TESTNET,
      open: true,
      mode: 'claim',
      parsedClaim: { network: 'regtest', encryptedClaimSecret: 'unused', refundHeight: 850_000n },
    }));
    // A live Teleport would leave the markers empty during SSR and push the overlay into a buffer.
    assert.match(html, /<!--teleport start--><div class="envelope-claim-backdrop/);
    assert.doesNotMatch(html, /class="ui-drawer /);
  });
});

// ---------------------------------------------------------------------------
// #753: Inbox gift-claimed enrichment
// ---------------------------------------------------------------------------

test('#753 gift-claimed Inbox rows gain the claimed amount and a recipient label', async () => {
  await withVite(async (server) => {
    const { enrichGiftClaimedInboxItem, hasInboxAmount } = await server.ssrLoadModule('/src/gift-claimed-inbox.js');
    const { PAYREQ_KIND_GIFT_CLAIMED } = await server.ssrLoadModule('/src/rapture-cbor.js');
    const base = () => ({
      kind: PAYREQ_KIND_GIFT_CLAIMED,
      title: 'Claim link claimed',
      amountSats: 0n,
      fundingTxid: 'f'.repeat(64),
      claimTxid: 'c'.repeat(64),
    });

    // Amount and label come from the matching pending payment link.
    const viaPending = base();
    const pending = [{ id: 'g1', txid: viaPending.fundingTxid, giftAtoms: '2500000', recipientLabel: 'Bob' }];
    const result = enrichGiftClaimedInboxItem(viaPending, { pending, history: [] });
    assert.equal(result.match.id, 'g1');
    assert.equal(result.label, 'Bob');
    assert.equal(viaPending.amountSats, 2_500_000n);
    assert.equal(viaPending.title, 'Bob claimed your link');
    assert.equal(hasInboxAmount(viaPending), true);

    // Without a pending record the funding transaction in history supplies the amount.
    const viaHistory = { ...base(), recipientName: 'Carol' };
    enrichGiftClaimedInboxItem(viaHistory, {
      pending: [],
      history: [{ txid: viaHistory.fundingTxid, amountAtoms: '1750000' }],
    });
    assert.equal(viaHistory.amountSats, 1_750_000n);
    assert.equal(viaHistory.title, 'Carol claimed your link');

    // A real title is never overwritten, and a claim with nothing known stays at 0.00 and is hidden.
    const custom = { ...base(), title: 'Custom title', recipientName: 'Dan' };
    enrichGiftClaimedInboxItem(custom, { pending: [], history: [] });
    assert.equal(custom.title, 'Custom title');
    const unknown = base();
    enrichGiftClaimedInboxItem(unknown, { pending: [], history: [{ txid: unknown.fundingTxid, amountAtoms: '0' }] });
    assert.equal(unknown.amountSats, 0n);
    assert.equal(unknown.title, 'Claim link claimed');
    assert.equal(hasInboxAmount(unknown), false);
    assert.equal(hasInboxAmount({ amountSats: undefined }), false);
    assert.equal(hasInboxAmount({ amountSats: 1n }), true);

    // Other notice kinds are left alone.
    const request = { kind: 'payment_request', title: 'Pay me', amountSats: 5n };
    assert.deepEqual(enrichGiftClaimedInboxItem(request, { pending, history: [] }), { match: null, label: '' });
    assert.equal(request.amountSats, 5n);
  });

  const live = read('../src/LiveWallet.vue');
  assert.equal((live.match(/v-if="hasInboxAmount\(item\)" class="inbox-card-amount"/g) ?? []).length, 2);
});

// ---------------------------------------------------------------------------
// #754: over-balance guard, localized grouping, fresh Payment Link amount
// ---------------------------------------------------------------------------

const parse = (raw) => {
  const [whole, frac = ''] = raw.split('.');
  if (frac.length > 6) throw new Error('too precise');
  return BigInt(whole || '0') * 1_000_000n + BigInt(frac.padEnd(6, '0') || '0');
};

test('#754 the over-balance guard trips only for positive amounts above the spendable balance', () => {
  const balance = 10_000_000n; // 10 XPI
  assert.equal(amountExceedsBalance('10.000001', balance, parse), true);
  assert.equal(amountExceedsBalance('10', balance, parse), false);
  assert.equal(amountExceedsBalance('1,000', balance, parse), true);
  assert.equal(amountExceedsBalance('', balance, parse), false);
  assert.equal(amountExceedsBalance('.', balance, parse), false);
  assert.equal(amountExceedsBalance('0', balance, parse), false);
  assert.equal(amountExceedsBalance('0.00', balance, parse), false);
  assert.equal(amountExceedsBalance('99', undefined, parse), false);
  // Unparseable but well-formed positive numbers still trip the guard; zero never does.
  assert.equal(amountExceedsBalance('5.1234567', balance, parse), true);
  assert.equal(amountExceedsBalance('0.0000000', balance, parse), false);
});

test('#754 Send and Generate Payment Link are disabled and tinted red when over balance', () => {
  const live = read('../src/LiveWallet.vue');
  assert.match(live, /const amountExceedsBalance = computed\(\(\) => exceedsBalance\(amount\.value, sendableBalance\.value, parseLiveAmount\)\);/);
  assert.match(live, /const linkExceedsBalance = computed\(\(\) => exceedsBalance\(amount\.value, balance\.value, parseLiveAmount\)\);/);
  assert.match(live, /:disabled="!paymentLinksAvailable \|\| !walletReady \|\| busy \|\| !!unresolved \|\| linkExceedsBalance"\s+data-testid="send-primary-btn"\s+@click="giftMode = 'create'; giftOpen = true"/);
  assert.match(live, /:disabled="chainBusy \|\| !!unresolved \|\| !recipientIsValid \|\| !amount\.trim\(\) \|\| amountExceedsBalance"\s+data-testid="send-primary-btn"/);
  assert.match(live, /'send-composer-amount-input--over': amountExceedsBalance/);
  assert.match(live, /'send-composer-amount-unit--over': amountExceedsBalance/);
  assert.match(live, /:over-balance="amountExceedsBalance"/);
  assert.match(live, /send-composer-amount-input--over:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\) \{\s*color: #f87171;/);

  const calc = read('../src/AmountCalculator.vue');
  assert.match(calc, /overBalance: Boolean/);
  assert.match(calc, /'calc-hero--over': overBalance/);
  assert.match(calc, /overBalance \? 'Exceeds spendable balance'/);
  assert.match(calc, /\.calc-hero--over \{\s*color: #f87171;/);
});

test('#754 amounts group with the locale thousands separator and decimal mark', () => {
  assert.equal(formatGroupedAmount('1234567.5', { locale: 'en-US' }), '1,234,567.5');
  assert.equal(formatGroupedAmount('1234567', { locale: 'en-US' }), '1,234,567');
  assert.equal(formatGroupedAmount('1234567.', { locale: 'en-US' }), '1,234,567.');
  assert.equal(formatGroupedAmount('999', { locale: 'en-US' }), '999');
  assert.equal(formatGroupedAmount('', { locale: 'en-US' }), '');
  assert.equal(formatGroupedAmount('', { locale: 'en-US', empty: '0' }), '0');
  assert.equal(formatGroupedAmount('1234567.5', { locale: 'de-DE' }), '1.234.567,5');
  assert.equal(formatGroupedAmount('12345678901234567890', { locale: 'en-US' }), '12,345,678,901,234,567,890');
  // Non-numeric text and (unless signed) negatives pass through untouched.
  assert.equal(formatGroupedAmount('1e5', { locale: 'en-US' }), '1e5');
  assert.equal(formatGroupedAmount('-1234', { locale: 'en-US' }), '-1234');
  assert.equal(formatGroupedAmount('-1234.5', { locale: 'en-US', signed: true }), '-1,234.5');

  // Typing or pasting what the field displays round-trips back to the canonical ASCII amount.
  for (const [locale, shown] of [['en-US', '1,234,567.5'], ['de-DE', '1.234.567,5'], ['fr-FR', '1\u202f234\u202f567,5']]) {
    assert.equal(normalizeTypedAmount(shown, { locale }), '1234567.5', locale);
    assert.equal(normalizeTypedAmount(formatGroupedAmount('1234567.5', { locale }), { locale }), '1234567.5', locale);
  }
  assert.equal(normalizeTypedAmount('1 234_567', { locale: 'en-US' }), '1234567');

  const live = read('../src/LiveWallet.vue');
  assert.match(live, /v-model="formattedAmount" type="text" inputmode="decimal" maxlength="26"/);
  assert.match(live, /get: \(\) => formatGroupedAmount\(amount\.value\),\s*set: \(val\) => \{\s*amount\.value = normalizeTypedAmount\(val\);/);
});

test('#754 opening Payment Link with an amount always syncs XPI and the latest amount', () => {
  const gift = read('../src/GiftClaimView.vue');
  assert.match(gift, /if \(props\.initialAmount\) \{\s*amountUnit\.value = 'XPI';\s*amountInput\.value = props\.initialAmount;\s*\}/);
  assert.match(gift, /if \(props\.initialNote\) giftNote\.value = props\.initialNote;/);
  assert.doesNotMatch(gift, /props\.initialAmount && !amountInput\.value/);
  assert.doesNotMatch(gift, /props\.initialNote && !giftNote\.value/);
});

test('retired pre-reset testnet vault never traps WalletAccess in Wallet storage changed', async () => {
  const access = read('../src/WalletAccess.vue');
  // Every vaultStatus, backup, and archiveVault call in WalletAccess forwards chainId context.
  const bareStatusCalls = access.match(/vaultStatus\([^,)]+\)/g) ?? [];
  assert.deepEqual(bareStatusCalls, [], 'WalletAccess.vue must pass { chainId } to every vaultStatus(...) call');
  const bareBackupCalls = access.match(/\bbackup\([^,)]+\)/g) ?? [];
  assert.deepEqual(bareBackupCalls, [], 'WalletAccess.vue must pass { chainId } to every backup(...) call');
  const bareArchiveCalls = access.match(/\barchiveVault\([^,)]+\)/g) ?? [];
  assert.deepEqual(bareArchiveCalls, [], 'WalletAccess.vue must pass { chainId } to every archiveVault(...) call');

  await withVite(async (server) => {
    const registryMod = await import('../../../docs/lotus/network-profiles/v1.json', { with: { type: 'json' } });
    const registry = registryMod.default;
    const oldCheckpoint = registry.profiles['lotus-public-testnet-2'].block_1_rpc_hex;
    const resetProfile = registry.profiles[registry.signing_profiles.testnet];
    const newTestnetChainId = resetProfile.signing_chain_id_hex;
    const newTestnetCheckpoint = resetProfile.block_1_rpc_hex;

    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const store = new Map([[`vase-vault:1:${oldCheckpoint}`, '{"data":"retired"}']]);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        get length() { return store.size; },
        key(index) { return [...store.keys()][index] ?? null; },
        getItem(key) { return store.has(key) ? store.get(key) : null; },
        setItem(key, value) { store.set(key, String(value)); },
        removeItem(key) { store.delete(key); },
        clear() { store.clear(); },
      },
    });
    try {
      const { openVault, vaultStatus } = await server.ssrLoadModule('/src/vault.js');
      assert.equal(vaultStatus(newTestnetCheckpoint), 'create');
      assert.equal(vaultStatus(newTestnetCheckpoint, { chainId: newTestnetChainId }), 'create');
      const created = await openVault(
        newTestnetCheckpoint,
        'correct-horse-battery',
        'create',
        '',
        { chainId: newTestnetChainId },
      );
      assert.equal(created.length, 32);
      created.fill(0);
    } finally {
      if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
      else delete globalThis.localStorage;
    }
  });
});

test('cross-network vault supports locked backup() and archiveVault() reset back to create', async () => {
  const access = read('../src/WalletAccess.vue');
  const resetStart = access.indexOf('async function resetActiveWallet()');
  const resetBody = access.slice(resetStart, access.indexOf('\n}\n', resetStart));
  assert.ok(resetStart > 0 && resetBody.length > 0);
  assert.match(resetBody, /archiveVault\(checkpoint\.value,\s*\{\s*chainId\s*\}\)/);
  assert.match(resetBody, /inspectMode\(\);/);

  await withVite(async (server) => {
    const registryMod = await import('../../../docs/lotus/network-profiles/v1.json', { with: { type: 'json' } });
    const registry = registryMod.default;
    const resetProfile = registry.profiles[registry.signing_profiles.testnet];
    const activeChainId = resetProfile.signing_chain_id_hex;
    const activeCheckpoint = resetProfile.block_1_rpc_hex;
    // Non-retired cross-network checkpoint (e.g. mainnet or another active network).
    const otherCheckpoint = 'cd'.repeat(32);
    const crossKey = `vase-vault:1:${otherCheckpoint}`;
    const sealedPayload = JSON.stringify({ data: 'cross-network-sealed', iv: '00', salt: '11' });

    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const store = new Map([[crossKey, sealedPayload]]);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        get length() { return store.size; },
        key(index) { return [...store.keys()][index] ?? null; },
        getItem(key) { return store.has(key) ? store.get(key) : null; },
        setItem(key, value) { store.set(key, String(value)); },
        removeItem(key) { store.delete(key); },
        clear() { store.clear(); },
      },
    });
    try {
      const { archiveVault, backup, vaultStatus } = await server.ssrLoadModule('/src/vault.js');
      assert.equal(vaultStatus(activeCheckpoint, { chainId: activeChainId }), 'unlock');

      // Download locked encrypted backup resolves the cross-network vault instead of throwing.
      assert.equal(backup(activeCheckpoint, { chainId: activeChainId }), sealedPayload);
      assert.equal(backup(activeCheckpoint), sealedPayload);

      // Reset active wallet (ERASE) archives and removes the cross-network key so vaultStatus becomes 'create'.
      const archivedKey = archiveVault(activeCheckpoint, { chainId: activeChainId });
      assert.ok(archivedKey && archivedKey.startsWith(`vase-vault-archived:1:${activeCheckpoint}:`));
      assert.equal(store.get(archivedKey), sealedPayload);
      assert.equal(store.has(crossKey), false);
      assert.equal(vaultStatus(activeCheckpoint, { chainId: activeChainId }), 'create');
      assert.equal(archiveVault(activeCheckpoint, { chainId: activeChainId }), null);
    } finally {
      if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
      else delete globalThis.localStorage;
    }
  });
});

test('layout guards: sr-only inputs, long errors and the amount stage cannot widen the document', () => {
  const css = read('../src/style.css');
  // The global 100%-wide input rule would otherwise beat `.sr-only` and add a
  // viewport-wide absolutely positioned input (horizontal scroll on phones).
  assert.match(css, /input\.sr-only:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\)\s*\{[^}]*width:\s*1px/);
  assert.match(css, /\.error\s*\{[^}]*overflow-wrap:\s*anywhere/);
  const wallet = read('../src/LiveWallet.vue');
  assert.match(wallet, /\.send-composer-amount-stage\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  const gift = read('../src/GiftClaimView.vue');
  assert.match(gift, /\.gift-share-box\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

test('bundled local .otf fonts use font-display: block to prevent extension popup FOUT', () => {
  const css = read('../src/style.css');
  const otfFaces = css.match(/@font-face\s*\{[^}]*\.otf[^}]*\}/g) ?? [];
  assert.ok(otfFaces.length >= 2, 'expected Brandon Medium and Bold @font-face declarations');
  for (const face of otfFaces) {
    assert.match(face, /font-display:\s*block\b/);
    assert.doesNotMatch(face, /font-display:\s*swap\b/);
  }
});

test('approval sheets pin Approve/Cancel footer in a 100dvh flex column with scrollable body', async () => {
  const access = read('../src/WalletAccess.vue');
  assert.match(access, /:class="\{\s*'approval-sheet-host':\s*extApproval\s*\}"/);
  assert.match(access, /\.wallet\.panel\.wallet-access\.approval-sheet-host\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*height:\s*100dvh[^}]*overflow:\s*hidden/s);

  const checkout = read('../src/CheckoutApproval.vue');
  assert.match(checkout, /\.checkout-approval\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*overflow:\s*hidden/s);
  assert.match(checkout, /\.checkout-approval-header\s*\{[^}]*flex-shrink:\s*0/s);
  assert.match(checkout, /\.checkout-approval-body\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/s);
  assert.match(checkout, /\.checkout-approval-footer\s*\{[^}]*flex-shrink:\s*0[^}]*border-top:/s);

  const auth = read('../src/AuthApproval.vue');
  assert.match(auth, /\.auth-approval\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*overflow:\s*hidden/s);
  assert.match(auth, /\.auth-approval-header\s*\{[^}]*flex-shrink:\s*0/s);
  assert.match(auth, /\.auth-approval-body\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/s);
  assert.match(auth, /\.auth-approval-footer\s*\{[^}]*flex-shrink:\s*0[^}]*border-top:/s);

  await withVite(async (server) => {
    const { default: CheckoutApproval } = await server.ssrLoadModule('/src/CheckoutApproval.vue');
    const checkoutHtml = await renderToString(createSSRApp(CheckoutApproval, {
      kind: 'contractCall',
      origin: 'http://127.0.0.1:8080',
      amountAtoms: 0n,
      feeAtoms: 12284n,
      contractCall: {
        contractName: 'FlappyPot',
        methodName: 'start',
        contractRoot: 'fab08020977a0000000000000000000026e9537d',
        xpiDeltaAtoms: -5012284n,
        contractContinuationAtoms: 5000000n,
        feeAtoms: 12284n,
        maxFeeAtoms: 32960n,
        walletChecks: { total: 0, passed: 0, checks: [] },
      },
    }));
    assert.match(checkoutHtml, /class="checkout-approval-header"/);
    assert.match(checkoutHtml, /class="checkout-approval-body"/);
    assert.match(checkoutHtml, /class="checkout-approval-footer"/);
    assert.match(checkoutHtml, /Approve FlappyPot\.start\(\)/);

    const { default: AuthApproval } = await server.ssrLoadModule('/src/AuthApproval.vue');
    const authHtml = await renderToString(createSSRApp(AuthApproval, {
      origin: 'https://example.org',
      action: 'login',
      responseMode: 'message-channel',
    }));
    assert.match(authHtml, /class="auth-approval-header"/);
    assert.match(authHtml, /class="auth-approval-body"/);
    assert.match(authHtml, /class="auth-approval-footer"/);
  });
});

test('claim link on existing locked wallet skips pre-init modal flash and prompts unlock directly', () => {
  const access = read('../src/WalletAccess.vue');
  const gift = read('../src/GiftClaimView.vue');

  assert.match(access, /const claimOverlayOpen = ref\(false\);/);
  assert.match(access, /const hasExistingWallet = computed\(/);
  assert.match(access, /if \(pendingClaimEntry\.value && !claimOverlayPrompted\.value\) \{[\s\S]*?if \(hasExistingWallet\.value\) \{[\s\S]*?claimOverlayOpen\.value = false;[\s\S]*?accountNotice\.value = CLAIM_UNLOCK_NOTICE;/);
  assert.match(access, /data-testid="claim-pending-banner"/);
  assert.match(access, /v-if="!seed && claimOverlayOpen && pendingClaimEntry && \(giftPaymentChain \|\| pendingClaimEntry\.error\)"/);
  assert.match(access, /:has-existing-wallet="hasExistingWallet"/);

  assert.match(gift, /hasExistingWallet:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/);
  assert.match(gift, /hasExistingWallet \? 'Unlock Wallet & Claim' : 'Create Wallet & Claim'/);
});

test('session allowance approval renders editable XPI cap inputs and forwards overrides', async () => {
  const access = read('../src/WalletAccess.vue');
  assert.match(access, /extra\?\.sessionAllowance \? \{ sessionAllowance: extra\.sessionAllowance \} : \{\}/);
  assert.match(access, /grantSessionAllowance: extra\.grantSessionAllowance/);
  assert.match(access, /editedSessionAllowance: extra\.editedSessionAllowance/);

  const checkout = read('../src/CheckoutApproval.vue');
  assert.match(checkout, /:disabled="busy \|\| \(shouldValidateAllowanceCaps && !allowanceCapValidation\.valid\)"/);
  assert.match(checkout, /input\.checkout-cap-input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\)/);

  await withVite(async (server) => {
    const { default: CheckoutApproval } = await server.ssrLoadModule('/src/CheckoutApproval.vue');
    const html = await renderToString(createSSRApp(CheckoutApproval, {
      kind: 'sessionAllowance',
      origin: 'https://flappy.lotus.net',
      amountAtoms: 20_000_000n,
      feeAtoms: 0n,
      broadcast: false,
      sessionAllowance: {
        origin: 'https://flappy.lotus.net',
        maxPerTxAtoms: 5_000_000n,
        maxTotalAtoms: 20_000_000n,
        allowedKinds: ['payment', 'contractCall'],
        expiresAt: 1_700_003_600_000,
        label: 'Flappy Session',
      },
    }));
    assert.match(html, /data-testid="session-per-tx-cap-input"/);
    assert.match(html, /data-testid="session-total-cap-input"/);
    assert.match(html, /id="session-per-tx-cap"[^>]*value="5"/);
    assert.match(html, /id="session-total-cap"[^>]*value="20"/);
    assert.match(html, /Approve Session Budget/);
    assert.doesNotMatch(html, /data-testid="session-cap-error"/);
  });
});

test('Send composer prevents clipped recipient placeholder and provides one-tap Paste for address and amount', () => {
  assert.equal(parsePastedAmount('123.45', { locale: 'en-US' }), '123.45');
  assert.equal(parsePastedAmount('1,234,567.89 XPI', { locale: 'en-US' }), '1234567.89');
  assert.equal(parsePastedAmount('$25.50 USD', { locale: 'en-US' }), '25.50');
  assert.equal(parsePastedAmount('≈ 0.05 AVU', { locale: 'en-US' }), '0.05');
  assert.equal(parsePastedAmount('  .5  ', { locale: 'en-US' }), '0.5');
  assert.equal(parsePastedAmount('rxpi1qqqqqqqqqqqqqqqq', { locale: 'en-US' }), null);
  assert.equal(parsePastedAmount('-10', { locale: 'en-US' }), null);
  assert.equal(parsePastedAmount('', { locale: 'en-US' }), null);

  const wallet = read('../src/LiveWallet.vue');
  assert.match(wallet, /<input id="live-recipient"[^>]*type="text"/);
  assert.doesNotMatch(wallet, /<textarea id="live-recipient"/);
  assert.match(wallet, /data-testid="recipient-paste-btn"/);
  assert.match(wallet, /@paste="pasteAmountInput"/);

  const calc = read('../src/AmountCalculator.vue');
  assert.match(calc, /data-testid="calculator-paste-btn"/);
  assert.match(calc, /parsePastedAmount/);

  assert.match(
    describeRecipientValidationError('txpi1pk35kwqcnfkqxpsrv577gn606anx2w66gn6uzgy7f565nwp6efqq4g47nzhl', {
      expectedPrefix: 'rxpi',
      networkName: 'Local Lotus regtest',
    }),
    /Lotus testnet \(txpi1…\).*Local Lotus regtest \(expects rxpi1…\)/,
  );
  assert.match(
    describeRecipientValidationError('lotus_16PSJM5h9', { expectedPrefix: 'txpi', networkName: 'Lotus Testnet' }),
    /Lotus Legacy/,
  );
  assert.equal(
    describeRecipientValidationError('ali', { expectedPrefix: 'rxpi', focused: true, hasSuggestions: true }),
    '',
  );
  assert.match(wallet, /data-testid="recipient-error"/);
  assert.match(wallet, /data-testid="more-network-select"/);
  assert.match(wallet, /Lotus mainnet \(unavailable\)/);
  assert.match(wallet, /\.network-status-screen > \.exact-balance-card/);
});
