import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { verifyAuthResponse } from '@givelotus/browser-connect/verify';
import { LotusProto, PROTOBUF_CONTENT_TYPE, fromHex } from '@givelotus/chronik-client';
import { chromium } from 'playwright';
import { liveConnectOrigin, regtestProfile, rpcHashToNative } from '../src/connect-check.js';
import { fixtureIdentity } from './connect-fixture.js';

const output = resolve(process.env.VASE_LIVE_OUT_DIR ?? 'dist-live');
const zip = join(output, 'downloads/vase-chromium.zip');
const identity = fixtureIdentity();
const snapshot = {
  chainId: fromHex(regtestProfile.signing_chain_id_hex),
  genesis: fromHex(regtestProfile.genesis_chronik_hex),
  profileId: fromHex(regtestProfile.chronik_index_profile_id),
  tip: fromHex(identity.snapshot.snapshot.tip),
  height: 2n,
  serviceEpoch: Buffer.from('extension-local0'),
  generation: 1n,
};
const checkpoint = rpcHashToNative(identity.expectedCheckpoint, regtestProfile);
const coverage = { complete: true, scope: 'canonical_confirmed', fromHeight: 0n, throughHeight: 2n };
const view = { snapshotToken: 'extension-local-view', snapshot, coverage };
const paths = [];
let gatewayMatches = false;

function reply(response, encode, value) {
  response.writeHead(200, { 'content-type': PROTOBUF_CONTENT_TYPE });
  response.end(Buffer.from(encode(value).finish()));
}

const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, liveConnectOrigin);
  const { origin } = request.headers;
  if (origin?.startsWith('chrome-extension://')) {
    response.setHeader('access-control-allow-origin', origin);
    response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    response.setHeader('access-control-allow-headers', 'content-type');
  }
  if (request.method === 'OPTIONS') return response.writeHead(204).end();
  paths.push(pathname);
  if (pathname === '/merchant') {
    return response.writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><button>Request local approval</button>');
  }
  if (pathname === '/node-profile') {
    const observed = gatewayMatches ? identity : { ...identity, chronikCheckpoint: identity.rpcGenesis };
    return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(observed));
  }
  if (pathname === '/api/v1/chronik/explorer/blocks/by-height/1') {
    return reply(response, LotusProto.LotusBlockResponse.encode, {
      ...view,
      block: {
        summary: {
          blockId: fromHex(checkpoint), prevId: snapshot.genesis, height: 1n,
          time: 0n, size: 0n, txCount: 1, status: 'confirmed', confirmations: 2n,
        },
        headerWire: new Uint8Array(0), bodyAvailability: 'complete', finality: 'none',
      },
    });
  }
  if (/^\/api\/v1\/chronik\/branches\/(utxos|outputs)$/.test(pathname)) {
    request.resume();
    return reply(response, LotusProto.BranchQueryResponse.encode, {
      ...view, items: [], exhausted: true, nextCursor: '', postingReads: 0n, work: 0n,
    });
  }
  response.writeHead(404).end();
});

const scratch = resolve('artifacts');
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(join(scratch, 'extension-local-'));
let context;
try {
  const extension = join(directory, 'extension');
  execFileSync('unzip', ['-q', zip, '-d', extension]);
  server.listen(Number(new URL(liveConnectOrigin).port), '127.0.0.1');
  await once(server, 'listening');
  context = await chromium.launchPersistentContext(join(directory, 'browser'), {
    executablePath: process.env.VASE_CHROMIUM_PATH || undefined,
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  await context.route(/https?:\/\//, route => new URL(route.request().url()).origin === liveConnectOrigin
    ? route.continue() : route.abort());
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const extensionOrigin = `chrome-extension://${new URL(worker.url()).host}`;
  const vault = context.pages()[0];
  const password = 'Disposable extension fixture password';

  await vault.goto(extensionOrigin + '/index.html');
  await vault.getByText('Cannot reach or verify the wallet or its storage. Nothing has been replaced.').waitFor();
  assert.ok(paths.includes('/node-profile'));
  assert.ok(!paths.some(path => path.startsWith('/api/')));
  assert.deepEqual(await vault.evaluate(() => Object.keys(localStorage)), []);

  gatewayMatches = true;
  await vault.reload();
  await vault.getByLabel('Wallet password', { exact: true }).fill(password);
  await vault.getByLabel('Confirm password', { exact: true }).fill(password);
  const blockOneRead = vault.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/v1/chronik/explorer/blocks/by-height/1');
  const inventoryRead = vault.waitForResponse(response =>
    /^\/api\/v1\/chronik\/branches\/(utxos|outputs)$/.test(new URL(response.url()).pathname));
  await vault.getByRole('button', { name: 'Create wallet', exact: true }).click();
  assert.equal((await blockOneRead).status(), 200);
  assert.equal((await inventoryRead).status(), 200);
  await vault.close();

  const merchant = await context.newPage();
  await merchant.goto(liveConnectOrigin + '/merchant');
  const challenge = {
    protocol: 'browser-connect/1', id: 'local-approval', method: 'wallet_authenticate',
    nonce: randomBytes(32).toString('base64url'), action: 'login',
    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  await merchant.evaluate(request => {
    document.querySelector('button').addEventListener('click', () => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => {
        if (data.type === 'handshake-ack') port1.postMessage(request);
        if (data.id === request.id) window.approvalResponse = data;
      };
      window.postMessage({ protocol: request.protocol, type: 'handshake-init', targetWalletId: 'vase-extension' }, location.origin, [port2]);
    });
  }, challenge);
  const approvalOpened = context.waitForEvent('page');
  await merchant.getByRole('button', { name: 'Request local approval' }).click();
  const approval = await approvalOpened;
  await approval.waitForURL(extensionOrigin + '/index.html?extMode=approval');
  await approval.getByLabel('Wallet password', { exact: true }).fill(password);
  await approval.getByRole('button', { name: 'Unlock wallet', exact: true }).click();
  const consent = approval.getByRole('region', { name: 'Approve Vase sign-in' });
  assert.equal(await consent.getByTitle('Verified site origin').innerText(), liveConnectOrigin);
  await consent.getByRole('button', { name: 'Sign in', exact: true }).click();
  const response = await merchant.waitForFunction(() => window.approvalResponse).then(handle => handle.jsonValue());
  assert.equal(response.id, challenge.id);
  const verified = verifyAuthResponse(response, { ...challenge, origin: liveConnectOrigin });
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.ok(!paths.some(path => /undefined|broadcast-tx|account/.test(path)));
  console.log('Packaged Chrome extension verified the local block-one pin and returned a valid loopback identity approval.');
} finally {
  await context?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
