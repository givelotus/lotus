import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_VASE_SERVER_ORIGIN,
  LEGACY_PAIRING_BOUNCER_STORAGE_KEY,
  VASE_SERVER_ORIGIN_STORAGE_KEY,
  formatVaseServerDisplayHost,
  getVaseServerEndpoints,
  getVaseServerOrigin,
  resetVaseServerOrigin,
  sanitizeVaseServerOrigin,
  setVaseServerOrigin,
} from '../src/server-config.js';
import { createBackupClient } from '../src/account-backup-client.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const APP_DIR = resolve(__dirname, '..');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function listSourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (/\.(js|ts|vue|mjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

test('sanitizeVaseServerOrigin validates HTTPS and loopback HTTP origins only', () => {
  assert.equal(sanitizeVaseServerOrigin('https://wallet.lotus.net/'), 'https://wallet.lotus.net');
  assert.equal(sanitizeVaseServerOrigin('wallet.lotus.net'), 'https://wallet.lotus.net');
  assert.equal(sanitizeVaseServerOrigin('https://custom.example:8443/'), 'https://custom.example:8443');
  assert.equal(sanitizeVaseServerOrigin('http://localhost:8080/'), 'http://localhost:8080');
  assert.equal(sanitizeVaseServerOrigin('http://127.0.0.1:4180'), 'http://127.0.0.1:4180');

  assert.equal(sanitizeVaseServerOrigin('http://wallet.lotus.net'), null);
  assert.equal(sanitizeVaseServerOrigin('javascript:alert(1)'), null);
  assert.equal(sanitizeVaseServerOrigin('https://user:pass@wallet.lotus.net'), null);
  assert.equal(sanitizeVaseServerOrigin('https://wallet.lotus.net/subpath'), null);
  assert.equal(sanitizeVaseServerOrigin('https://wallet.lotus.net?foo=1'), null);
  assert.equal(sanitizeVaseServerOrigin('https://wallet.lotus.net#frag'), null);
});

test('unified Server setting defaults to wallet.lotus.net, migrates legacy bouncer key, and resets cleanly', () => {
  const storage = createMemoryStorage();
  assert.equal(getVaseServerOrigin(storage), DEFAULT_VASE_SERVER_ORIGIN);
  assert.equal(formatVaseServerDisplayHost(), 'wallet.lotus.net');

  // Legacy key fallback
  storage.setItem(LEGACY_PAIRING_BOUNCER_STORAGE_KEY, 'https://legacy.example.org');
  assert.equal(getVaseServerOrigin(storage), 'https://legacy.example.org');

  // Setting a custom origin persists under unified key and removes legacy key
  assert.equal(setVaseServerOrigin('https://node.example.org/', storage), 'https://node.example.org');
  assert.equal(storage.getItem(VASE_SERVER_ORIGIN_STORAGE_KEY), 'https://node.example.org');
  assert.equal(storage.getItem(LEGACY_PAIRING_BOUNCER_STORAGE_KEY), null);
  assert.equal(getVaseServerOrigin(storage), 'https://node.example.org');

  // Setting default resets storage
  assert.equal(setVaseServerOrigin(DEFAULT_VASE_SERVER_ORIGIN, storage), DEFAULT_VASE_SERVER_ORIGIN);
  assert.equal(storage.getItem(VASE_SERVER_ORIGIN_STORAGE_KEY), null);

  // Invalid URL throws
  assert.throws(() => setVaseServerOrigin('http://evil.example', storage), /HTTPS server URL/);

  // Explicit reset
  setVaseServerOrigin('https://node.example.org', storage);
  assert.equal(resetVaseServerOrigin(storage), DEFAULT_VASE_SERVER_ORIGIN);
  assert.equal(getVaseServerOrigin(storage), DEFAULT_VASE_SERVER_ORIGIN);
});

test('getVaseServerEndpoints produces canonical /api/v1/{oracle,pair,push,payreq,backups} routes', () => {
  const ep = getVaseServerEndpoints('https://custom.lotus.example/');
  assert.equal(ep.origin, 'https://custom.lotus.example');
  assert.equal(ep.displayHost, 'custom.lotus.example');
  assert.equal(ep.oracleRates, 'https://custom.lotus.example/api/v1/oracle/rates');
  assert.equal(ep.oracleRatesAt(1700000000), 'https://custom.lotus.example/api/v1/oracle/rates?at=1700000000');
  assert.equal(ep.pairBase, 'https://custom.lotus.example/api/v1/pair');
  assert.equal(ep.pairSession('0123456789abcdef0123456789abcdef'), 'https://custom.lotus.example/api/v1/pair/0123456789abcdef0123456789abcdef');
  assert.equal(ep.pushVapidPublicKey, 'https://custom.lotus.example/api/v1/push/vapid-public-key');
  assert.equal(ep.pushChallenge, 'https://custom.lotus.example/api/v1/push/challenge');
  assert.equal(ep.pushSubscriptions, 'https://custom.lotus.example/api/v1/push/subscriptions');
  assert.equal(ep.pushSubscription('vase-123', 'aa'.repeat(32)), `https://custom.lotus.example/api/v1/push/subscriptions/vase-123?topicHash=${'aa'.repeat(32)}`);
  assert.equal(ep.payreqInbox, 'https://custom.lotus.example/api/v1/payreq/inbox');
  assert.equal(ep.payreqTokens, 'https://custom.lotus.example/api/v1/payreq/tokens');
  assert.equal(ep.backups, 'https://custom.lotus.example/api/v1/backups');
  assert.equal(ep.backupProfiles, 'https://custom.lotus.example/api/v1/backup-profiles');
  assert.equal(ep.backupRecord('lotus-main', 'wallet-1'), 'https://custom.lotus.example/api/v1/backups/lotus-main/wallet-1');
});

test('account-backup-client supports optional unified serverOrigin over /api/v1/backups', async () => {
  const accountId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const scope = {
    AccountID: accountId,
    WalletID: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
    ProfileID: 'lotus-main',
    ChainID: '12'.repeat(32),
    Genesis: '34'.repeat(32),
    Checkpoint: '56'.repeat(32),
  };
  const chain = {
    ProfileID: scope.ProfileID,
    ChainID: scope.ChainID,
    Genesis: scope.Genesis,
    Checkpoint: scope.Checkpoint,
  };
  const identity = { accountId, credentialEpoch: 1 };
  const sessionId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';
  const authority = {
    account: async () => ({ ...identity, sessionId }),
    assertion: async () => ({
      ...identity,
      sessionId,
      token: 'bearer-tok',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }),
  };
  const urls = [];
  const client = createBackupClient(authority, identity, chain, {
    serverOrigin: 'https://wallet.lotus.net/',
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ profiles: [chain] }), {
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  await client.qualify();
  assert.deepEqual(urls, ['https://wallet.lotus.net/api/v1/backup-profiles']);

  assert.throws(
    () => createBackupClient(authority, identity, chain, { serverOrigin: 'http://insecure.example' }),
    /Invalid backup server origin/,
  );
});

test('audit: zero legacy /api/<service>/v1/* routes exist in vase-web/src or sync-pairing/src', () => {
  const legacyPattern = /\/api\/(oracle|pair|push|payreq|backups)\/v1\b/;
  const dirs = [
    resolve(APP_DIR, 'src'),
    resolve(APP_DIR, '../../sdk/typescript/sync-pairing/src'),
  ];
  for (const dir of dirs) {
    for (const file of listSourceFiles(dir)) {
      const content = readFileSync(file, 'utf8');
      assert.equal(
        legacyPattern.test(content),
        false,
        `Legacy /api/<service>/v1 route found in ${file}`,
      );
    }
  }
});
