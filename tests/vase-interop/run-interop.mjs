#!/usr/bin/env node
/**
 * Cross-Platform Vase E2E Interop Test Suite (Zero Mocks)
 *
 * Verifies 100% wire compatibility across:
 *   - Dart Vase (`sdk/dart`: wallet_state_bundle.dart, account_wallet_envelope.dart, codex32.dart, CPace)
 *   - Live Go `citizens` server (`web/lotus-net/hosting/members/go` in `--mode=public`, `/api/v1/pair`)
 *   - Vase PWA JS & TS SDKs (`wallets/vase-web/src/device-pairing.js`,
 *     `wallets/vase-web/src/account-wallet-envelope.js`, `@givelotus/sync-pairing`,
 *     `@givelotus/recovery-code`)
 *
 * Usage:
 *   node tests/vase-interop/run-interop.mjs
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const DART_SDK_DIR = resolve(REPO_ROOT, 'sdk/dart');
const GO_MEMBERS_DIR = resolve(REPO_ROOT, 'web/lotus-net/hosting/members/go');
const VASE_WEB_DIR = resolve(REPO_ROOT, 'wallets/vase-web');

// This file has no package of its own: it takes `@givelotus/*` from Vase Web's.
const vaseWebPkgUrl = pathToFileURL(resolve(VASE_WEB_DIR, 'package.json')).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@givelotus/') && context.parentURL === import.meta.url) {
      return nextResolve(specifier, { ...context, parentURL: vaseWebPkgUrl });
    }
    return nextResolve(specifier, context);
  },
});

// Vase Web's modules import these, and an import of a package without a build stops the suite.
// `nakamoto` is first: others read its build. A package that is built already is left as it is.
for (const name of ['nakamoto', 'browser-connect', 'passkey-envelope', 'passwords', 'recovery-code', 'sync-pairing']) {
  const cwd = resolve(REPO_ROOT, 'sdk/typescript', name);
  if (existsSync(resolve(cwd, 'dist'))) continue;
  console.log(`Building sdk/typescript/${name}`);
  for (const args of [['ci', '--ignore-scripts', '--no-audit', '--no-fund'], ['run', 'build']]) {
    const { status } = spawnSync('npm', args, { cwd, stdio: 'inherit' });
    assert.equal(status, 0, `npm ${args[0]} failed in sdk/typescript/${name}`);
  }
}

const {
  VASE_PAIRING_APP_DOMAIN,
  VASE_PAIRING_BUNDLE_FORMAT,
  buildVaseStateBundleBytes,
  parseVaseStateBundleBytes,
  receiveVaseDeviceBundle,
  sendVaseDeviceBundle,
  startVasePairingSenderSession,
} = await import(pathToFileURL(resolve(VASE_WEB_DIR, 'src/device-pairing.js')).href);

const {
  createWalletEnvelope,
  decodeOpaqueExportKey,
  deriveAccountWalletId,
  unlockWalletEnvelope,
} = await import(pathToFileURL(resolve(VASE_WEB_DIR, 'src/account-wallet-envelope.js')).href);

const { sendAccountOverRelay } = await import('@givelotus/sync-pairing');
const {
  GF32_ALPHABET,
  decodeRecoveryCode,
  encodeRecoveryCode,
  recoverRecoveryCode,
  splitRecoveryCode,
} = await import('@givelotus/recovery-code');

// ---------------------------------------------------------------------------
// Helpers: ephemeral port, live Go server, compiled Dart CLI runner
// ---------------------------------------------------------------------------

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

function buildGoCitizensBinary(tempDir) {
  const binPath = join(tempDir, 'citizens-server');
  // CI's container cannot read the checkout's git objects, and a test server needs no commit stamp.
  const build = spawnSync('go', ['build', '-buildvcs=false', '-o', binPath, '.'], {
    cwd: GO_MEMBERS_DIR,
    encoding: 'utf8',
  });
  if (build.status !== 0) {
    throw new Error(`Failed to build Go citizens server:\n${build.stdout}\n${build.stderr}`);
  }
  return binPath;
}

async function startLiveGoCitizensServer(binPath) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logs = [];
  const proc = spawn(binPath, ['--mode=public'], {
    cwd: GO_MEMBERS_DIR,
    env: {
      ...process.env,
      LOTUS_CITIZENS_LISTEN: `127.0.0.1:${port}`,
      LOTUS_PAIRING_ALLOWED_ORIGINS: '*',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  proc.stderr.on('data', (chunk) => logs.push(chunk.toString()));

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(
        `Go citizens server exited prematurely (code=${proc.exitCode}):\n${logs.join('')}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.status === 204 || res.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // Server still starting.
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  if (!ready) {
    proc.kill('SIGTERM');
    throw new Error(`Timed out waiting for Go citizens server at ${baseUrl}:\n${logs.join('')}`);
  }

  return {
    baseUrl,
    stop: async () => {
      if (proc.exitCode !== null) return;
      proc.kill('SIGTERM');
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {}
          resolveExit();
        }, 3000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    },
  };
}

async function withLiveGoServer(binPath, fn) {
  const srv = await startLiveGoCitizensServer(binPath);
  try {
    return await fn(srv.baseUrl);
  } finally {
    await srv.stop();
  }
}

function compileDartInteropKernel(tempDir) {
  const dillPath = join(tempDir, 'vase_interop_cli.dill');
  const res = spawnSync(
    'dart',
    ['compile', 'kernel', 'tool/vase_interop_cli.dart', '-o', dillPath],
    { cwd: DART_SDK_DIR, encoding: 'utf8' },
  );
  if (res.status !== 0) {
    throw new Error(`Failed to compile Dart interop CLI:\n${res.stdout}\n${res.stderr}`);
  }
  return dillPath;
}

function runDartCli(dillPath, command, payload) {
  return new Promise((resolveCmd, reject) => {
    const proc = spawn('dart', [dillPath, command], {
      cwd: DART_SDK_DIR,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Dart CLI '${command}' failed (code=${code}):\n${stderr}\n${stdout}`));
        return;
      }
      const line = stdout.trim().split('\n').pop();
      try {
        resolveCmd(JSON.parse(line));
      } catch (err) {
        reject(new Error(`Invalid JSON from Dart CLI '${command}': ${stdout}\n${stderr}`));
      }
    });
    proc.stdin.end(JSON.stringify(payload));
  });
}

function toHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function fromHex(hex) {
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

function toBase64UrlNoPad(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

function safeJson(value) {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

async function createBouncerSession(baseUrl) {
  const res = await fetch(`${baseUrl}/api/v1/pair/sessions`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });
  assert.equal(res.status, 201, `POST /api/v1/pair/sessions failed (${res.status})`);
  const data = await res.json();
  assert.match(data.session_id, /^[0-9a-f]{32}$/);
  return data.session_id;
}

// ---------------------------------------------------------------------------
// Shared rich WalletStateBundle fixture
// ---------------------------------------------------------------------------

const CHECKPOINT = '33'.repeat(32);

function makeRichBundleFixture(seedBytes) {
  const seedHex = toHex(seedBytes);
  const refundPrivkey = randomBytes(32);
  const refundPrivkeyHex = toHex(refundPrivkey);
  const exportedAtUnixMs = 1765339200000;

  return {
    seedBytes,
    seedHex,
    exportedAtUnixMs,
    dartBundle: {
      schemaVersion: 1,
      minReaderVersion: 1,
      seedHex,
      contacts: [
        {
          id: 'contact-alice',
          name: 'Alice Nakamura',
          paymentCode: 'PM8TJTLJbPRGxSbc8EJi42Wrr6QbNSaSSvj5Y3E4pbCYiTHUskHg13935Ubb7q8tx9GVbh2UuRnBc3WSyJHhAuDewb3a668d4h5k6g7',
          addresses: ['xpi1qalice0000000000000000000000000000000000', 'xpi1qalice2222222222222222222222222222222222'],
          notes: 'Coffee & weekly splits',
          updatedAtUnixMs: 1765339100000,
        },
        {
          id: 'contact-bob',
          name: 'Bob Rivera',
          paymentCode: '',
          addresses: ['xpi1qbob000000000000000000000000000000000000'],
          notes: 'Hardware supplier',
          updatedAtUnixMs: 1765339150000,
        },
      ],
      txNotes: [
        {
          txid: 'aa'.repeat(32),
          note: 'Espresso beans order #42',
          tags: ['coffee', 'merchant'],
          updatedAtUnixMs: 1765339110000,
        },
        {
          txid: 'bb'.repeat(32),
          note: 'Monthly node hosting',
          tags: ['infra'],
          updatedAtUnixMs: 1765339120000,
        },
      ],
      customerProfile: {
        name: 'Shammah Test',
        email: 'shammah@example.com',
        phone: '+1-555-0199',
        shippingLine1: '100 Lotus Way',
        shippingLine2: 'Suite 404',
        shippingCity: 'Austin',
        shippingRegion: 'TX',
        shippingPostalCode: '78701',
        shippingCountry: 'US',
      },
      pendingGifts: [
        {
          claimId: 'gift-claim-001',
          txid: 'cc'.repeat(32),
          vout: 1,
          amountAtoms: '250000000',
          refundHeight: 912345,
          refundPrivkeyHex,
          theme: 'lotus-gold',
          note: 'Welcome to Lotus!',
          deleteToken: 'del-tok-xyz-9876543210',
          createdAtUnixMs: 1765339000000,
        },
      ],
      blockedSenders: ['spammer-a@evil.test', 'spammer-b@evil.test'],
      preferences: {
        activeNetwork: CHECKPOINT,
        displayUnit: 'XPI',
        customServerUrl: 'https://wallet.lotus.net',
      },
      encryptedRecipeVaultHex: '',
      exportedAtUnixMs,
    },
    jsInput: {
      seed: seedBytes,
      checkpoint: CHECKPOINT,
      contactRecords: [
        {
          id: 'contact-alice',
          name: 'Alice Nakamura',
          paymentCode: 'PM8TJTLJbPRGxSbc8EJi42Wrr6QbNSaSSvj5Y3E4pbCYiTHUskHg13935Ubb7q8tx9GVbh2UuRnBc3WSyJHhAuDewb3a668d4h5k6g7',
          addresses: ['xpi1qalice0000000000000000000000000000000000', 'xpi1qalice2222222222222222222222222222222222'],
          notes: 'Coffee & weekly splits',
          updatedAtUnixMs: 1765339100000,
        },
        {
          id: 'contact-bob',
          name: 'Bob Rivera',
          paymentCode: '',
          addresses: ['xpi1qbob000000000000000000000000000000000000'],
          notes: 'Hardware supplier',
          updatedAtUnixMs: 1765339150000,
        },
      ],
      txNotes: [
        {
          txid: 'aa'.repeat(32),
          note: 'Espresso beans order #42',
          tags: ['coffee', 'merchant'],
          updatedAtUnixMs: 1765339110000,
        },
        {
          txid: 'bb'.repeat(32),
          note: 'Monthly node hosting',
          tags: ['infra'],
          updatedAtUnixMs: 1765339120000,
        },
      ],
      shippingProfile: {
        name: 'Shammah Test',
        email: 'shammah@example.com',
        phone: '+1-555-0199',
        shippingAddress: {
          line1: '100 Lotus Way',
          line2: 'Suite 404',
          city: 'Austin',
          region: 'TX',
          postalCode: '78701',
          country: 'US',
        },
      },
      pendingGifts: [
        {
          claimId: 'gift-claim-001',
          txid: 'cc'.repeat(32),
          vout: 1,
          amountAtoms: 250000000n,
          refundHeight: 912345,
          refundPrivkey,
          theme: 'lotus-gold',
          note: 'Welcome to Lotus!',
          deleteToken: 'del-tok-xyz-9876543210',
          createdAtUnixMs: 1765339000000,
        },
      ],
      blockedSenders: ['spammer-a@evil.test', 'spammer-b@evil.test'],
      preferences: {
        activeNetwork: CHECKPOINT,
        displayUnit: 'XPI',
        customServerUrl: 'https://wallet.lotus.net',
      },
      exportedAtMs: exportedAtUnixMs,
    },
  };
}

function assertJsParsedMatchesFixture(parsed, fixture, { expectSeed = true } = {}) {
  if (expectSeed) {
    assert.equal(toHex(parsed.seed), fixture.seedHex, 'seed mismatch');
  }
  assert.equal(parsed.checkpoint, CHECKPOINT, 'checkpoint mismatch');
  assert.deepEqual(parsed.contactRecords, fixture.dartBundle.contacts, 'contacts mismatch');
  assert.deepEqual(parsed.txNotes, fixture.dartBundle.txNotes, 'txNotes mismatch');
  assert.deepEqual(
    parsed.shippingProfile,
    fixture.jsInput.shippingProfile,
    'customerProfile mismatch',
  );
  assert.equal(parsed.pendingGifts.length, 1, 'pendingGifts length mismatch');
  const g = parsed.pendingGifts[0];
  const expG = fixture.dartBundle.pendingGifts[0];
  assert.equal(g.claimId, expG.claimId);
  assert.equal(g.txid, expG.txid);
  assert.equal(g.vout, expG.vout);
  assert.equal(g.amountAtoms.toString(), expG.amountAtoms);
  assert.equal(g.refundHeight, expG.refundHeight);
  assert.equal(toHex(g.refundPrivkey), expG.refundPrivkeyHex);
  assert.equal(g.theme, expG.theme);
  assert.equal(g.note, expG.note);
  assert.equal(g.deleteToken, expG.deleteToken);
  assert.equal(g.createdAtUnixMs, expG.createdAtUnixMs);
  assert.deepEqual(parsed.blockedSenders, fixture.dartBundle.blockedSenders, 'blockedSenders mismatch');
  assert.deepEqual(parsed.preferences, fixture.dartBundle.preferences, 'preferences mismatch');
}

function assertDartBundleMatchesFixture(dartBundle, fixture, { expectSeed = true } = {}) {
  assert.equal(dartBundle.schemaVersion, 1);
  assert.equal(dartBundle.minReaderVersion, 1);
  if (expectSeed) {
    assert.equal(dartBundle.seedHex, fixture.seedHex, 'seed mismatch');
  }
  assert.deepEqual(dartBundle.contacts, fixture.dartBundle.contacts, 'contacts mismatch');
  assert.deepEqual(dartBundle.txNotes, fixture.dartBundle.txNotes, 'txNotes mismatch');
  assert.deepEqual(dartBundle.customerProfile, fixture.dartBundle.customerProfile, 'customerProfile mismatch');
  assert.deepEqual(dartBundle.pendingGifts, fixture.dartBundle.pendingGifts, 'pendingGifts mismatch');
  assert.deepEqual(dartBundle.blockedSenders, fixture.dartBundle.blockedSenders, 'blockedSenders mismatch');
  assert.deepEqual(dartBundle.preferences, fixture.dartBundle.preferences, 'preferences mismatch');
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

const results = [];
async function runCase(name, fn) {
  const start = Date.now();
  try {
    await fn();
    const ms = Date.now() - start;
    results.push({ name, ok: true, ms });
    console.log(`  PASS  ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - start;
    results.push({ name, ok: false, ms, err });
    console.error(`  FAIL  ${name} (${ms}ms)`);
    console.error(err);
  }
}

async function main() {
  const tempDir = mkdtempSync(join(tmpdir(), 'vase-interop-'));
  try {
    console.log('Compiling Dart interop kernel and Go citizens server binary...');
    const dillPath = compileDartInteropKernel(tempDir);
    const goBinPath = buildGoCitizensBinary(tempDir);
    console.log('Ready.\n');

    // =========================================================================
    // SUITE 1: Live Device Pairing E2E (Dart <-> Go /api/v1/pair <-> Vase PWA)
    // =========================================================================
    console.log('[Suite 1] Live Device Pairing E2E (Dart <-> Go /api/v1/pair <-> Vase PWA JS)');

    await runCase('1.1 Direction A: Dart -> Go /api/v1/pair -> Vase PWA JS (VSB\\x01 full WalletStateBundle)', async () => {
      await withLiveGoServer(goBinPath, async (baseUrl) => {
        const fixture = makeRichBundleFixture(randomBytes(32));
        const sessionId = await createBouncerSession(baseUrl);
        const pin = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');

        const dartSenderPromise = runDartCli(dillPath, 'pair-send', {
          bouncerUrl: baseUrl,
          sessionId,
          pin,
          appDomain: VASE_PAIRING_APP_DOMAIN,
          bundle: fixture.dartBundle,
          timeoutMs: 15_000,
        });

        const jsReceivePromise = receiveVaseDeviceBundle({
          bouncerBaseUrl: baseUrl,
          sessionId,
          pin,
          expectedCheckpoint: CHECKPOINT,
          timeoutMs: 15_000,
        });

        const [dartRes, jsRes] = await Promise.all([dartSenderPromise, jsReceivePromise]);
        assert.equal(dartRes.ok, true, `Dart sender failed: ${safeJson(dartRes)}`);
        assert.equal(dartRes.outcome, 'sent');
        assert.equal(jsRes.ok, true, `JS receiver failed: ${safeJson(jsRes)}`);
        assertJsParsedMatchesFixture(jsRes, fixture, { expectSeed: true });
      });
    });

    await runCase('1.2 Direction B (VSB\\x01): Vase PWA JS -> Go /api/v1/pair -> Dart (full WalletStateBundle)', async () => {
      await withLiveGoServer(goBinPath, async (baseUrl) => {
        const fixture = makeRichBundleFixture(randomBytes(32));
        const session = await startVasePairingSenderSession({
          bouncerBaseUrl: baseUrl,
        });

        const jsSendPromise = sendVaseDeviceBundle({
          client: session.client,
          sessionId: session.sessionId,
          pin: session.pin,
          ...fixture.jsInput,
          timeoutMs: 15_000,
        });

        const dartReceivePromise = runDartCli(dillPath, 'pair-receive', {
          bouncerUrl: baseUrl,
          sessionId: session.sessionId,
          pin: session.pin,
          appDomain: VASE_PAIRING_APP_DOMAIN,
          timeoutMs: 15_000,
        });

        const [jsRes, dartRes] = await Promise.all([jsSendPromise, dartReceivePromise]);
        assert.equal(jsRes.ok, true, `JS sender failed: ${safeJson(jsRes)}`);
        assert.equal(dartRes.ok, true, `Dart receiver failed: ${safeJson(dartRes)}`);
        assert.equal(dartRes.isLegacyJson, false, 'Expected VSB\\x01 protobuf, not legacy JSON');
        assertDartBundleMatchesFixture(dartRes.bundle, fixture, { expectSeed: true });
      });
    });

    await runCase('1.3 Direction B (Legacy JSON): Vase PWA JS -> Go /api/v1/pair -> Dart', async () => {
      await withLiveGoServer(goBinPath, async (baseUrl) => {
        const seedBytes = randomBytes(32);
        const seedHex = toHex(seedBytes);
        const session = await startVasePairingSenderSession({
          bouncerBaseUrl: baseUrl,
        });

        const legacyPayload = {
          format: VASE_PAIRING_BUNDLE_FORMAT,
          version: 1,
          seedHex,
          checkpoint: CHECKPOINT,
          contacts: {
            'xpi1qlegacy00000000000000000000000000000000': 'Legacy Alice',
          },
          shippingProfile: {
            name: 'Legacy User',
            email: 'legacy@example.com',
            phone: '+1-555-0100',
            shippingAddress: {
              line1: '1 Old Road',
              line2: 'Apt 2B',
              city: 'Denver',
              region: 'CO',
              postalCode: '80202',
              country: 'US',
            },
          },
          exportedAtMs: 1765339000000,
        };

        const jsSendPromise = sendAccountOverRelay({
          client: session.client,
          sessionId: session.sessionId,
          pin: session.pin,
          bundle: legacyPayload,
          appDomain: VASE_PAIRING_APP_DOMAIN,
          timeoutMs: 15_000,
        });

        const dartReceivePromise = runDartCli(dillPath, 'pair-receive', {
          bouncerUrl: baseUrl,
          sessionId: session.sessionId,
          pin: session.pin,
          appDomain: VASE_PAIRING_APP_DOMAIN,
          timeoutMs: 15_000,
        });

        const [jsRes, dartRes] = await Promise.all([jsSendPromise, dartReceivePromise]);
        assert.equal(jsRes.ok, true, `JS legacy sender failed: ${safeJson(jsRes)}`);
        assert.equal(dartRes.ok, true, `Dart receiver failed on legacy JSON: ${safeJson(dartRes)}`);
        assert.equal(dartRes.isLegacyJson, true, 'Expected legacy JSON flag');
        assert.equal(dartRes.legacyCheckpoint, CHECKPOINT);
        assert.equal(dartRes.bundle.seedHex, seedHex);
        assert.equal(dartRes.bundle.contacts.length, 1);
        assert.equal(dartRes.bundle.contacts[0].name, 'Legacy Alice');
        assert.deepEqual(dartRes.bundle.contacts[0].addresses, [
          'xpi1qlegacy00000000000000000000000000000000',
        ]);
        assert.equal(dartRes.bundle.customerProfile.name, 'Legacy User');
        assert.equal(dartRes.bundle.customerProfile.email, 'legacy@example.com');
        assert.equal(dartRes.bundle.customerProfile.phone, '+1-555-0100');
        assert.equal(dartRes.bundle.customerProfile.shippingLine1, '1 Old Road');
        assert.equal(dartRes.bundle.customerProfile.shippingLine2, 'Apt 2B');
        assert.equal(dartRes.bundle.customerProfile.shippingCity, 'Denver');
        assert.equal(dartRes.bundle.customerProfile.shippingRegion, 'CO');
        assert.equal(dartRes.bundle.customerProfile.shippingPostalCode, '80202');
        assert.equal(dartRes.bundle.customerProfile.shippingCountry, 'US');
      });
    });

    await runCase('1.4 Negative: Wrong 6-digit PIN fails cleanly in BOTH directions (zero state leaked)', async () => {
      // (a) Dart sender, Vase PWA JS receiver with wrong PIN
      await withLiveGoServer(goBinPath, async (baseUrl) => {
        const fixture = makeRichBundleFixture(randomBytes(32));
        const sessionId = await createBouncerSession(baseUrl);
        const correctPin = '123456';
        const wrongPin = '654321';

        const [dartRes, jsRes] = await Promise.all([
          runDartCli(dillPath, 'pair-send', {
            bouncerUrl: baseUrl,
            sessionId,
            pin: correctPin,
            appDomain: VASE_PAIRING_APP_DOMAIN,
            bundle: fixture.dartBundle,
            timeoutMs: 10_000,
          }),
          receiveVaseDeviceBundle({
            bouncerBaseUrl: baseUrl,
            sessionId,
            pin: wrongPin,
            expectedCheckpoint: CHECKPOINT,
            timeoutMs: 10_000,
          }),
        ]);
        assert.equal(dartRes.ok, false);
        assert.equal(dartRes.reason, 'pin-mismatch');
        assert.equal(jsRes.ok, false);
        assert.equal(jsRes.reason, 'pin-mismatch');
        assert.equal(jsRes.seed, undefined);
      });

      // (b) Vase PWA JS sender, Dart receiver with wrong PIN
      await withLiveGoServer(goBinPath, async (baseUrl) => {
        const fixture = makeRichBundleFixture(randomBytes(32));
        const session = await startVasePairingSenderSession({
          bouncerBaseUrl: baseUrl,
        });
        const wrongPin = session.pin === '000000' ? '999999' : '000000';
        const ac = new AbortController();
        let rotatedPin = null;

        const jsSendPromise = sendVaseDeviceBundle({
          client: session.client,
          sessionId: session.sessionId,
          pin: session.pin,
          ...fixture.jsInput,
          signal: ac.signal,
          timeoutMs: 10_000,
          onNewPin: (nextPin) => {
            rotatedPin = nextPin;
            ac.abort();
          },
        });

        const dartRes = await runDartCli(dillPath, 'pair-receive', {
          bouncerUrl: baseUrl,
          sessionId: session.sessionId,
          pin: wrongPin,
          appDomain: VASE_PAIRING_APP_DOMAIN,
          timeoutMs: 10_000,
        });
        const jsRes = await jsSendPromise;

        assert.equal(dartRes.ok, false);
        assert.equal(dartRes.reason, 'pin-mismatch');
        assert.equal(dartRes.bundle, undefined);
        assert.equal(jsRes.ok, false);
        assert.ok(rotatedPin && rotatedPin !== session.pin, 'Sender should rotate PIN on mismatch');
      });
    });

    // =========================================================================
    // SUITE 2: Cloud Backup Envelope Interop E2E (Vase PWA JS <-> Dart)
    // =========================================================================
    console.log('\n[Suite 2] Cloud Backup Envelope Interop E2E (Vase PWA JS <-> Dart)');

    const envSeed = randomBytes(32);
    const envFixture = makeRichBundleFixture(envSeed);
    const network = {
      AccountID: '11111111-1111-4111-8111-111111111111',
      ProfileID: 'lotus-mainnet',
      ChainID: '11'.repeat(32),
      Genesis: '22'.repeat(32),
      Checkpoint: CHECKPOINT,
    };
    const scope = {
      ...network,
      WalletID: await deriveAccountWalletId(network, envSeed),
    };
    const exportKeyBytes = randomBytes(64);
    const exportKeyB64Url = toBase64UrlNoPad(exportKeyBytes);
    const credentialId = '22222222-2222-4222-8222-222222222222';
    const opaqueCred = {
      kind: 'opaque-export',
      credentialId,
      keyEpoch: 1,
      secret: decodeOpaqueExportKey(exportKeyB64Url),
    };

    const initialStateBytes = buildVaseStateBundleBytes({
      ...envFixture.jsInput,
      seed: undefined, // Cloud Backup StateCiphertext omits seed (SeedCiphertext holds it)
    });
    const jsEnvelope = await createWalletEnvelope(scope, envSeed, opaqueCred, {
      stateBundle: initialStateBytes,
    });

    await runCase('2.1 Vase PWA JS creates v1 envelope -> Dart decrypts, updates state, re-encrypts -> Vase PWA JS decrypts', async () => {
      // Prepare updated bundle in Dart (add a contact + add a tx note).
      const updatedDartBundle = structuredClone(envFixture.dartBundle);
      updatedDartBundle.seedHex = '';
      updatedDartBundle.contacts.push({
        id: 'contact-carol',
        name: 'Carol Chen',
        paymentCode: '',
        addresses: ['xpi1qcarol000000000000000000000000000000000'],
        notes: 'Added on Dart mobile',
        updatedAtUnixMs: 1765339900000,
      });
      updatedDartBundle.txNotes.push({
        txid: 'dd'.repeat(32),
        note: 'Dart mobile synced tx note',
        tags: ['mobile', 'sync'],
        updatedAtUnixMs: 1765339910000,
      });

      const dartRes = await runDartCli(dillPath, 'envelope-unlock', {
        scope,
        envelope: jsEnvelope,
        exportKeyB64Url,
        credentialId,
        keyEpoch: 1,
        updateBundle: updatedDartBundle,
      });

      assert.equal(dartRes.ok, true, `Dart envelope unlock failed: ${JSON.stringify(dartRes)}`);
      assert.equal(dartRes.seedHex, toHex(envSeed));
      assert.equal(dartRes.hasState, true);
      assertDartBundleMatchesFixture(dartRes.bundle, envFixture, { expectSeed: false });
      assert.ok(dartRes.updatedEnvelope, 'Dart did not return updatedEnvelope');

      // Vase PWA JS decrypts Dart's re-encrypted envelope!
      const unlockedJs = await unlockWalletEnvelope(scope, dartRes.updatedEnvelope, opaqueCred);
      try {
        assert.equal(toHex(unlockedJs.seed), toHex(envSeed), 'JS decrypted seed mismatch');
        assert.ok(unlockedJs.stateBundle instanceof Uint8Array, 'Missing stateBundle from Dart envelope');
        const parsedState = parseVaseStateBundleBytes(unlockedJs.stateBundle, CHECKPOINT);
        assert.equal(parsedState.contactRecords.length, 3);
        assert.equal(parsedState.contactRecords[2].id, 'contact-carol');
        assert.equal(parsedState.contactRecords[2].name, 'Carol Chen');
        assert.equal(parsedState.contactRecords[2].notes, 'Added on Dart mobile');
        assert.equal(parsedState.txNotes.length, 3);
        assert.equal(parsedState.txNotes[2].txid, 'dd'.repeat(32));
        assert.equal(parsedState.txNotes[2].note, 'Dart mobile synced tx note');
        assert.deepEqual(parsedState.txNotes[2].tags, ['mobile', 'sync']);
      } finally {
        unlockedJs.seed.fill(0);
        unlockedJs.dek.fill(0);
      }
    });

    await runCase('2.2 Negative: Wrong OPAQUE export key fails closed on both Dart and Vase PWA JS', async () => {
      const wrongKeyB64Url = toBase64UrlNoPad(randomBytes(64));
      const dartRes = await runDartCli(dillPath, 'envelope-unlock', {
        scope,
        envelope: jsEnvelope,
        exportKeyB64Url: wrongKeyB64Url,
        credentialId,
        keyEpoch: 1,
      });
      assert.equal(dartRes.ok, false);
      assert.equal(dartRes.errorType, 'unlock');

      await assert.rejects(
        () =>
          unlockWalletEnvelope(scope, jsEnvelope, {
            ...opaqueCred,
            secret: decodeOpaqueExportKey(wrongKeyB64Url),
          }),
        /Could not unlock/,
      );
    });

    await runCase('2.3 Negative: Tampered StateCiphertext fails AES-GCM auth tag check on both Dart and Vase PWA JS', async () => {
      const tampered = structuredClone(jsEnvelope);
      const ctBytes = Buffer.from(tampered.StateCiphertext, 'base64');
      ctBytes[0] ^= 0xff;
      tampered.StateCiphertext = ctBytes.toString('base64');

      const dartRes = await runDartCli(dillPath, 'envelope-unlock', {
        scope,
        envelope: tampered,
        exportKeyB64Url,
        credentialId,
        keyEpoch: 1,
      });
      assert.equal(dartRes.ok, false);
      assert.equal(dartRes.errorType, 'unlock');

      await assert.rejects(
        () => unlockWalletEnvelope(scope, tampered, opaqueCred),
        /Could not unlock/,
      );
    });

    await runCase('2.4 Backwards compatibility: v1-only envelope (no StateCiphertext) unlocks seed cleanly on both sides', async () => {
      const v1OnlyEnvelope = await createWalletEnvelope(scope, envSeed, opaqueCred);
      assert.equal(v1OnlyEnvelope.StateCiphertext, undefined);
      assert.equal(v1OnlyEnvelope.StateNonce, undefined);

      const dartRes = await runDartCli(dillPath, 'envelope-unlock', {
        scope,
        envelope: v1OnlyEnvelope,
        exportKeyB64Url,
        credentialId,
        keyEpoch: 1,
      });
      assert.equal(dartRes.ok, true);
      assert.equal(dartRes.seedHex, toHex(envSeed));
      assert.equal(dartRes.hasState, false);
      assert.equal(dartRes.bundle, null);

      const jsUnlocked = await unlockWalletEnvelope(scope, v1OnlyEnvelope, opaqueCred);
      try {
        assert.equal(toHex(jsUnlocked.seed), toHex(envSeed));
        assert.equal(jsUnlocked.stateBundle, undefined);
      } finally {
        jsUnlocked.seed.fill(0);
        jsUnlocked.dek.fill(0);
      }
    });

    // =========================================================================
    // SUITE 3: LRC-1 Recovery Code & Split Shares Cross-Platform Parity (TS <-> Dart)
    // =========================================================================
    console.log('\n[Suite 3] LRC-1 Recovery Code & Split Shares Cross-Platform Parity (TS <-> Dart)');

    const shareConfigs = [
      { k: 2, n: 3, indices: ['a', 'c', 'd'] },
      { k: 3, n: 5, indices: ['a', 'c', 'd', 'e', 'f'] },
      { k: 5, n: 7, indices: ['a', 'c', 'd', 'e', 'f', 'g', 'h'] },
      { k: 6, n: 10, indices: ['a', 'c', 'd', 'e', 'f', 'g', 'h', 'j', 'k', 'l'] },
    ];

    await runCase('3.1 TS -> Dart: Single LRC-1 Recovery Code + 2-of-3, 3-of-5, 5-of-7, 6-of-10 split shares', async () => {
      const seed = randomBytes(32);
      const seedHex = toHex(seed);

      // Single LRC-1 code
      const encoded = encodeRecoveryCode({
        threshold: 0,
        identifier: 'vase',
        index: 's',
        secret: seed,
      });
      assert.equal(encoded.ok, true);

      const dartDecoded = await runDartCli(dillPath, 'lrc1-decode', { code: encoded.value });
      assert.equal(dartDecoded.ok, true, `Dart failed to decode TS LRC-1: ${JSON.stringify(dartDecoded)}`);
      assert.equal(dartDecoded.seedHex, seedHex);
      assert.equal(dartDecoded.threshold, 0);
      assert.equal(dartDecoded.identifier, 'vase');
      assert.equal(dartDecoded.index, 's');

      // Split shares
      for (const { k, n, indices } of shareConfigs) {
        const splitSeed = randomBytes(32);
        const splitSeedHex = toHex(splitSeed);
        const split = splitRecoveryCode({
          threshold: k,
          identifier: 'vase',
          indices,
          secret: splitSeed,
          randomBytes: (len) => randomBytes(len),
        });
        assert.equal(split.ok, true, `TS split ${k}-of-${n} failed`);
        assert.equal(split.value.length, n);

        // Verify two distinct k-subsets in Dart (first k and last k)
        const firstK = split.value.slice(0, k);
        const lastK = split.value.slice(n - k);
        for (const subset of [firstK, lastK]) {
          const rec = await runDartCli(dillPath, 'lrc1-recover', { shares: subset });
          assert.equal(rec.ok, true, `Dart failed to recover TS ${k}-of-${n}: ${JSON.stringify(rec)}`);
          assert.equal(rec.seedHex, splitSeedHex, `Seed mismatch for TS->Dart ${k}-of-${n}`);
        }
      }
    });

    await runCase('3.2 Dart -> TS: Single LRC-1 Recovery Code + 2-of-3, 3-of-5, 5-of-7, 6-of-10 split shares', async () => {
      const seed = randomBytes(32);
      const seedHex = toHex(seed);

      // Single LRC-1 code
      const dartEncoded = await runDartCli(dillPath, 'lrc1-encode', {
        seedHex,
        threshold: 0,
        identifier: 'vase',
      });
      assert.equal(dartEncoded.ok, true);

      const tsDecoded = decodeRecoveryCode(dartEncoded.code);
      assert.equal(tsDecoded.ok, true, `TS failed to decode Dart LRC-1: ${JSON.stringify(tsDecoded)}`);
      assert.equal(toHex(tsDecoded.value.seed), seedHex);
      assert.equal(tsDecoded.value.threshold, 0);
      assert.equal(tsDecoded.value.identifier, 'vase');
      assert.equal(tsDecoded.value.index, 's');

      // Split shares
      for (const { k, n, indices } of shareConfigs) {
        const splitSeed = randomBytes(32);
        const splitSeedHex = toHex(splitSeed);
        const dartSplit = await runDartCli(dillPath, 'lrc1-split', {
          seedHex: splitSeedHex,
          threshold: k,
          identifier: 'vase',
          indices,
        });
        assert.equal(dartSplit.ok, true, `Dart split ${k}-of-${n} failed`);
        assert.equal(dartSplit.shares.length, n);

        const firstK = dartSplit.shares.slice(0, k);
        const lastK = dartSplit.shares.slice(n - k);
        for (const subset of [firstK, lastK]) {
          const rec = recoverRecoveryCode(subset);
          assert.equal(rec.ok, true, `TS failed to recover Dart ${k}-of-${n}: ${JSON.stringify(rec)}`);
          assert.equal(toHex(rec.value), splitSeedHex, `Seed mismatch for Dart->TS ${k}-of-${n}`);
        }
      }
    });

    await runCase('3.3 Negative: Corrupted checksum, insufficient shares (k-1), and duplicate shares fail closed in both TS & Dart', async () => {
      const seed = randomBytes(32);
      const single = encodeRecoveryCode({
        threshold: 0,
        identifier: 'vase',
        index: 's',
        secret: seed,
      });
      assert.equal(single.ok, true);

      // Corrupt last checksum character to another valid GF(32) char
      const lastChar = single.value.at(-1);
      const altChar = GF32_ALPHABET[(GF32_ALPHABET.indexOf(lastChar) + 1) % 32];
      const corrupted = single.value.slice(0, -1) + altChar;

      const tsCorrupt = decodeRecoveryCode(corrupted);
      assert.equal(tsCorrupt.ok, false);
      assert.equal(tsCorrupt.error.code, 'bad-checksum');

      const dartCorrupt = await runDartCli(dillPath, 'lrc1-decode', { code: corrupted });
      assert.equal(dartCorrupt.ok, false);
      assert.equal(dartCorrupt.code, 'bad-checksum');

      // Generate 3-of-5 shares for insufficient & duplicate share checks
      const split = splitRecoveryCode({
        threshold: 3,
        identifier: 'vase',
        indices: ['a', 'c', 'd', 'e', 'f'],
        secret: seed,
        randomBytes: (len) => randomBytes(len),
      });
      assert.equal(split.ok, true);

      // Insufficient shares (k-1 = 2)
      const insufficient = split.value.slice(0, 2);
      const tsInsuff = recoverRecoveryCode(insufficient);
      assert.equal(tsInsuff.ok, false);
      const dartInsuff = await runDartCli(dillPath, 'lrc1-recover', { shares: insufficient });
      assert.equal(dartInsuff.ok, false);

      // Duplicate shares ([s0, s0, s1])
      const duplicate = [split.value[0], split.value[0], split.value[1]];
      const tsDup = recoverRecoveryCode(duplicate);
      assert.equal(tsDup.ok, false);
      assert.equal(tsDup.error.code, 'duplicate-share');
      const dartDup = await runDartCli(dillPath, 'lrc1-recover', { shares: duplicate });
      assert.equal(dartDup.ok, false);
      assert.equal(dartDup.code, 'duplicate-share');
    });

    // Summary
    const passed = results.filter((r) => r.ok).length;
    const failed = results.length - passed;
    console.log(`\nSummary: ${passed}/${results.length} passed, ${failed} failed.`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await main();
