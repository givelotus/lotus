import test from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  canonicalizeJcs,
  computeOpenHandleRecordDigest,
  computeOpenHandleRecordJcsBytes,
  createDohDnsClient,
  decodeDnsResponse,
  discoverOpenHandleDomain,
  DNS_TYPE_SRV,
  DNS_TYPE_TXT,
  encodeDnsQuery,
  InMemoryOpenHandlePinStore,
  isPrivateOrReservedIp,
  MAX_HANDLE_JSON_BYTES,
  MAX_HANDLE_RECORD_BYTES,
  normalizeOpenHandle,
  OPEN_HANDLE_RECORD_TAG_HASH,
  OpenHandleError,
  parseOpenHandleTxtRecords,
  projectOpenHandleToNip05,
  resolveOpenHandle,
  selectOrderedSrvRelays,
  signOpenHandleRecord,
  verifyOpenHandleSignature,
} from '../dist/index.js';

function encodeDnsNameBytes(name) {
  const trimmed = name.replace(/\.+$/, '');
  if (!trimmed) return new Uint8Array([0]);
  const labels = trimmed.split('.');
  const out = [];
  for (const label of labels) {
    const encoded = new TextEncoder().encode(label);
    out.push(encoded.length, ...encoded);
  }
  out.push(0);
  return new Uint8Array(out);
}

function buildDohResponsePacket(opts) {
  const qnameBytes = encodeDnsNameBytes(opts.qname);
  const ancount = (opts.txtAnswers?.length ?? 0) + (opts.srvAnswers?.length ?? 0);
  const parts = [];

  const header = new Uint8Array(12);
  const hv = new DataView(header.buffer);
  hv.setUint16(0, 0);
  const flags = 0x8180 | (opts.ad ? 0x0020 : 0) | ((opts.rcode ?? 0) & 0x0f);
  hv.setUint16(2, flags);
  hv.setUint16(4, 1);
  hv.setUint16(6, ancount);
  parts.push(header);

  const qtail = new Uint8Array(4);
  new DataView(qtail.buffer).setUint16(0, opts.qtype);
  new DataView(qtail.buffer).setUint16(2, 1);
  parts.push(qnameBytes, qtail);

  for (const chunks of opts.txtAnswers ?? []) {
    const rdataBytes = [];
    for (const chunk of chunks) {
      const encoded = new TextEncoder().encode(chunk);
      rdataBytes.push(encoded.length, ...encoded);
    }
    const rrHeader = new Uint8Array(12);
    const rv = new DataView(rrHeader.buffer);
    rv.setUint16(0, 0xc00c);
    rv.setUint16(2, DNS_TYPE_TXT);
    rv.setUint16(4, 1);
    rv.setUint32(6, 3600);
    rv.setUint16(10, rdataBytes.length);
    parts.push(rrHeader, new Uint8Array(rdataBytes));
  }

  for (const srv of opts.srvAnswers ?? []) {
    const targetBytes = encodeDnsNameBytes(srv.target);
    const rdata = new Uint8Array(6 + targetBytes.length);
    const sv = new DataView(rdata.buffer);
    sv.setUint16(0, srv.priority);
    sv.setUint16(2, srv.weight);
    sv.setUint16(4, srv.port);
    rdata.set(targetBytes, 6);

    const rrHeader = new Uint8Array(12);
    const rv = new DataView(rrHeader.buffer);
    rv.setUint16(0, 0xc00c);
    rv.setUint16(2, DNS_TYPE_SRV);
    rv.setUint16(4, 1);
    rv.setUint32(6, 3600);
    rv.setUint16(10, rdata.length);
    parts.push(rrHeader, rdata);
  }

  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const packet = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    packet.set(p, offset);
    offset += p.length;
  }
  return packet;
}

function makeJsonResponse(body, status = 200, extraHeaders = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  return {
    ok: status >= 200 && status < 300,
    status,
    type: 'basic',
    headers: new Headers({
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(bytes.byteLength),
      ...extraHeaders,
    }),
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

const VECTOR3_PRIV_HEX = '0000000000000000000000000000000000000000000000000000000000000001';
const VECTOR3_PUB_HEX = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const VECTOR3_EXPECTED_JCS =
  '{"handle":"alice@example.com","identity":{"alg":"secp256k1-schnorr-bip340","pubkey":"79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"},"messaging":{"cashweb":{"dksap_stamp_pubkey":"02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9","encryption_pubkey":"02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5","relay":"https://relay.example.com"},"email":{"address":"alice@example.com","gateway":true},"nostr":{"pubkey":"c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5","relays":["wss://relay.example.com"]}},"payments":{"bip122:000000000019d6689c085ae165831e93":{"silent_payment":"sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv"},"eip155:1":{"address":"0x000000000000000000000000000000000000dEaD"},"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp":{"address":"11111111111111111111111111111111"}},"seq":1,"updated_at":"2026-12-06T00:00:00Z","version":1}';
const VECTOR3_EXPECTED_TAG_HASH =
  'b270dbae8fbf33ce767aab0086a042c0e1e6868822a09db97ca8e2109ea8b7ba';
const VECTOR3_EXPECTED_DIGEST = '5f636365c2aa8021f6284896d89c210d4c983116a21fe0aaf125c6e56ca38287';
const VECTOR3_EXPECTED_SIGNATURE =
  '79d1ba3183a7d726aebdb1e99262efcae855b73382df36c11a5f361236fd711b084e9209627d6ee2c6a91cb5610c959254514d1d37be088c9febe9a2a4a1020e';

function makeVector3Unsigned() {
  return {
    version: 1,
    handle: 'alice@example.com',
    seq: 1,
    updated_at: '2026-12-06T00:00:00Z',
    identity: {
      pubkey: VECTOR3_PUB_HEX,
      alg: 'secp256k1-schnorr-bip340',
    },
    payments: {
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': {
        address: '11111111111111111111111111111111',
      },
      'eip155:1': {
        address: '0x000000000000000000000000000000000000dEaD',
      },
      'bip122:000000000019d6689c085ae165831e93': {
        silent_payment:
          'sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv',
      },
    },
    messaging: {
      nostr: {
        relays: ['wss://relay.example.com'],
        pubkey: 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
      },
      email: {
        gateway: true,
        address: 'alice@example.com',
      },
      cashweb: {
        relay: 'https://relay.example.com',
        encryption_pubkey: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
        dksap_stamp_pubkey: '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      },
    },
  };
}

test('§2 Handle normalization, IDNA2008 Punycode, and invalid syntax rejection', () => {
  assert.deepEqual(normalizeOpenHandle('example.com'), {
    handle: '_@example.com',
    local: '_',
    domain: 'example.com',
    isBareDomain: true,
  });
  assert.deepEqual(normalizeOpenHandle('  Alice.Smith_1-2@EXAMPLE.COM. \r\n'), {
    handle: 'alice.smith_1-2@example.com',
    local: 'alice.smith_1-2',
    domain: 'example.com',
    isBareDomain: false,
  });
  assert.deepEqual(normalizeOpenHandle('münchen.de'), {
    handle: '_@xn--mnchen-3ya.de',
    local: '_',
    domain: 'xn--mnchen-3ya.de',
    isBareDomain: true,
  });
  assert.equal(normalizeOpenHandle('日本語.jp').domain, 'xn--wgv71a119e.jp');

  for (const bad of [
    '',
    'localhost',
    'alice@localhost',
    '192.0.2.1',
    'alice@[::1]',
    'a..b@example.com',
    '.alice@example.com',
    `${'a'.repeat(65)}@example.com`,
    'alice@example.com..',
    'alice@example.com/path',
  ]) {
    assert.throws(
      () => normalizeOpenHandle(bad),
      (err) => err instanceof OpenHandleError && err.code === 'INVALID_HANDLE',
    );
  }
});

test('Vector 1: resolves Level 1 DNS TXT & SRV via RFC 8484 DoH wire format', async () => {
  const txtPacket = buildDohResponsePacket({
    qname: '_handle.example.com',
    qtype: DNS_TYPE_TXT,
    ad: true,
    txtAnswers: [['v=oh1 dir=https://dir.example.com ', 'relay=https://relay.example.com']],
  });
  const srvPacket = buildDohResponsePacket({
    qname: '_handle._tcp.example.com',
    qtype: DNS_TYPE_SRV,
    ad: true,
    srvAnswers: [
      { priority: 20, weight: 0, port: 443, target: 'backup-relay.example.com.' },
      { priority: 10, weight: 50, port: 443, target: 'relay1.example.com.' },
      { priority: 10, weight: 50, port: 443, target: 'relay2.example.com.' },
    ],
  });

  const qTxt = encodeDnsQuery('_handle.example.com', DNS_TYPE_TXT);
  assert.ok(qTxt.length > 12);
  const decodedTxt = decodeDnsResponse(txtPacket);
  assert.equal(decodedTxt.dnssecValidated, true);
  assert.deepEqual(decodedTxt.txtRecords, [
    'v=oh1 dir=https://dir.example.com relay=https://relay.example.com',
  ]);

  const mockFetch = async (_url, init) => {
    const body = init.body;
    const qtype = new DataView(body.buffer, body.byteOffset + body.byteLength - 4, 2).getUint16(0);
    const packet = qtype === DNS_TYPE_TXT ? txtPacket : srvPacket;
    return {
      ok: true,
      status: 200,
      type: 'basic',
      headers: new Headers({
        'content-type': 'application/dns-message',
        'content-length': String(packet.byteLength),
      }),
      arrayBuffer: async () =>
        packet.buffer.slice(packet.byteOffset, packet.byteOffset + packet.byteLength),
    };
  };

  const discovery = await discoverOpenHandleDomain('example.com', {
    dohEndpoint: 'https://cloudflare-dns.com/dns-query',
    fetch: mockFetch,
    deterministicSrvOrder: true,
  });

  assert.deepEqual(discovery, {
    version: 1,
    domain: 'example.com',
    source: 'dns-txt',
    positiveOpenHandle: true,
    directory: 'https://dir.example.com',
    relay: 'https://relay.example.com',
    relays: [
      { endpoint: 'https://relay1.example.com', priority: 10, weight: 50 },
      { endpoint: 'https://relay2.example.com', priority: 10, weight: 50 },
      { endpoint: 'https://backup-relay.example.com', priority: 20, weight: 0 },
    ],
    dnssecValidated: true,
  });
});

test('Vector 2: resolves Level 1 /.well-known/handle.json', async () => {
  const mockFetch = async (url) => {
    assert.equal(String(url), 'https://example.com/.well-known/handle.json');
    return makeJsonResponse({
      version: 1,
      directory: 'https://dir.example.com',
      relay: 'https://relay.example.com',
      mail_gateway: 'mail.example.com',
      network: 'mainnet',
    });
  };

  const discovery = await discoverOpenHandleDomain('example.com', {
    mode: 'https-first',
    fetch: mockFetch,
  });

  assert.deepEqual(discovery, {
    version: 1,
    domain: 'example.com',
    source: 'well-known-handle',
    positiveOpenHandle: true,
    directory: 'https://dir.example.com',
    relay: 'https://relay.example.com',
    mail_gateway: 'mail.example.com',
    network: 'mainnet',
  });
});

test('Vector 3 & Vector 4: canonical JCS (977B), tag_hash, digest, BIP-340 sig & NIP-05 projection', () => {
  const unsigned = makeVector3Unsigned();
  const jcsBytes = computeOpenHandleRecordJcsBytes(unsigned);
  const jcsText = new TextDecoder().decode(jcsBytes);

  assert.equal(jcsBytes.byteLength, 977);
  assert.equal(jcsText, VECTOR3_EXPECTED_JCS);
  assert.equal(bytesToHex(OPEN_HANDLE_RECORD_TAG_HASH), VECTOR3_EXPECTED_TAG_HASH);
  assert.equal(bytesToHex(computeOpenHandleRecordDigest(unsigned)), VECTOR3_EXPECTED_DIGEST);

  const signed = signOpenHandleRecord(unsigned, VECTOR3_PRIV_HEX, {
    auxRand: new Uint8Array(32),
  });
  assert.equal(signed.signature, VECTOR3_EXPECTED_SIGNATURE);
  assert.equal(verifyOpenHandleSignature(signed), true);

  assert.deepEqual(projectOpenHandleToNip05(signed), {
    names: {
      alice: 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
    },
    relays: {
      c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5: [
        'wss://relay.example.com',
      ],
    },
  });
});

test('Multi-algorithm signatures (ECDSA low-S + Ed25519) and JCS edge cases', () => {
  const priv = hexToBytes(VECTOR3_PRIV_HEX);
  const pub33 = bytesToHex(secp256k1.getPublicKey(priv, true));
  const signedEcdsa = signOpenHandleRecord(
    { ...makeVector3Unsigned(), identity: { alg: 'secp256k1-ecdsa-low-s', pubkey: pub33 } },
    priv,
  );
  assert.equal(verifyOpenHandleSignature(signedEcdsa), true);

  const parsed = secp256k1.Signature.fromCompact(hexToBytes(signedEcdsa.signature));
  const highS = new secp256k1.Signature(parsed.r, secp256k1.CURVE.n - parsed.s);
  assert.equal(
    verifyOpenHandleSignature({ ...signedEcdsa, signature: bytesToHex(highS.toCompactRawBytes()) }),
    false,
  );

  const edPriv = hexToBytes('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
  const edPub = bytesToHex(ed25519.getPublicKey(edPriv));
  const signedEd = signOpenHandleRecord(
    { ...makeVector3Unsigned(), identity: { alg: 'ed25519', pubkey: edPub } },
    edPriv,
  );
  assert.equal(verifyOpenHandleSignature(signedEd), true);
  assert.equal(verifyOpenHandleSignature({ ...signedEd, seq: 2 }), false);
  assert.equal(
    verifyOpenHandleSignature({
      ...signedEd,
      identity: { alg: 'ed25519', pubkey: '01' + '00'.repeat(31) },
    }),
    false,
  );

  assert.equal(canonicalizeJcs({ b: -0, a: [1, true, null, 'hi'] }), '{"a":[1,true,null,"hi"],"b":0}');
  assert.throws(() => canonicalizeJcs({ bad: Number.NaN }), OpenHandleError);
});

test('Discovery fail-closed, static /.well-known/handles/, and legacy cashweb.json fallback', async () => {
  assert.throws(
    () =>
      parseOpenHandleTxtRecords([
        'v=oh1 dir=https://dir1.example.com',
        'v=oh1 dir=https://dir2.example.com',
      ]),
    (err) => err instanceof OpenHandleError && err.code === 'DISCOVERY_AMBIGUOUS',
  );

  assert.deepEqual(selectOrderedSrvRelays([{ target: '.', port: 0, priority: 0, weight: 0 }]), {
    optedOut: true,
    relays: [],
  });

  // Zero-server static /.well-known/handles/_.json
  const bareSigned = signOpenHandleRecord(
    { ...makeVector3Unsigned(), handle: '_@example.com' },
    VECTOR3_PRIV_HEX,
    { auxRand: new Uint8Array(32) },
  );
  const staticResolved = await resolveOpenHandle('example.com', {
    fetch: async (input) => {
      const url = String(input);
      if (url === 'https://example.com/.well-known/handle.json') {
        return makeJsonResponse({ version: 1, relay: 'https://relay.example.com' });
      }
      if (url === 'https://example.com/.well-known/handles/_.json') {
        return makeJsonResponse(bareSigned);
      }
      return makeJsonResponse({}, 404);
    },
  });
  assert.equal(staticResolved.handle.handle, '_@example.com');

  // Legacy cashweb.json fallback ONLY when 404 + NXDOMAIN
  const legacy = await discoverOpenHandleDomain('legacy.example', {
    dns: {
      async resolveTxt() {
        return { status: 'nxdomain', records: [] };
      },
      async resolveSrv() {
        return { status: 'nxdomain', records: [] };
      },
    },
    fetch: async (input) => {
      const url = String(input);
      if (url === 'https://legacy.example/.well-known/handle.json') return makeJsonResponse({}, 404);
      if (url === 'https://legacy.example/.well-known/cashweb.json') {
        return makeJsonResponse({ version: 1, relay: 'https://relay.legacy.example' });
      }
      return makeJsonResponse({}, 404);
    },
  });
  assert.equal(legacy?.source, 'legacy-cashweb');
  assert.equal(legacy?.positiveOpenHandle, false);
});

test('Transport bounds (redirect, size limit, timeout, private IP) & DoH client', async () => {
  await assert.rejects(
    () =>
      discoverOpenHandleDomain('example.com', {
        mode: 'https-first',
        fetch: async (_url, init) => {
          assert.equal(init?.redirect, 'error');
          return makeJsonResponse({}, 302, { location: 'https://evil.example/handle.json' });
        },
      }),
    (err) => err instanceof OpenHandleError && err.code === 'REDIRECT_BLOCKED',
  );

  assert.equal(MAX_HANDLE_JSON_BYTES, 4096);
  assert.equal(MAX_HANDLE_RECORD_BYTES, 16384);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);

  await assert.rejects(
    () =>
      discoverOpenHandleDomain('rebind.example.com', {
        mode: 'https-first',
        fetch: async () => {
          throw new Error('should not fetch');
        },
        resolveHostIps: async () => ['169.254.169.254'],
      }),
    (err) => err instanceof OpenHandleError && err.code === 'PRIVATE_IP_BLOCKED',
  );

  const nxPacket = buildDohResponsePacket({
    qname: '_handle.none.example',
    qtype: DNS_TYPE_TXT,
    rcode: 3,
  });
  const dohClient = createDohDnsClient('https://dns.google/dns-query', {
    fetch: async () => ({
      ok: true,
      status: 200,
      type: 'basic',
      headers: new Headers({
        'content-type': 'application/dns-message',
        'content-length': String(nxPacket.byteLength),
      }),
      arrayBuffer: async () =>
        nxPacket.buffer.slice(nxPacket.byteOffset, nxPacket.byteOffset + nxPacket.byteLength),
    }),
  });
  const nxRes = await dohClient.resolveTxt('_handle.none.example');
  assert.equal(nxRes.status, 'nxdomain');
});

test('TOFU pinning, anti-rollback, planned next_identity rotation, and signed tombstones', async () => {
  const key1Priv = hexToBytes(VECTOR3_PRIV_HEX);
  const key2Priv = hexToBytes('0000000000000000000000000000000000000000000000000000000000000002');
  const key2Pub = bytesToHex(schnorr.getPublicKey(key2Priv));

  const mockFetchFor = (record) => async (input) => {
    const url = String(input);
    if (url === 'https://example.com/.well-known/handle.json') {
      return makeJsonResponse({ version: 1, directory: 'https://dir.example.com' });
    }
    if (url === 'https://dir.example.com/api/v1/handles/alice') {
      return makeJsonResponse(record);
    }
    return makeJsonResponse({}, 404);
  };

  const pinStore = new InMemoryOpenHandlePinStore();
  const rec2 = signOpenHandleRecord({ ...makeVector3Unsigned(), seq: 2 }, key1Priv, {
    auxRand: new Uint8Array(32),
  });
  const res1 = await resolveOpenHandle('alice@example.com', {
    fetch: mockFetchFor(rec2),
    pinStore,
  });
  assert.equal(res1.pin?.max_seq, 2);

  // Rollback -> ERR_SEQ_ROLLBACK
  const rec1 = signOpenHandleRecord({ ...makeVector3Unsigned(), seq: 1 }, key1Priv, {
    auxRand: new Uint8Array(32),
  });
  await assert.rejects(
    () => resolveOpenHandle('alice@example.com', { fetch: mockFetchFor(rec1), pinStore }),
    (err) => err instanceof OpenHandleError && err.code === 'ERR_SEQ_ROLLBACK',
  );

  // Unexplained key change -> KEY_CHANGED
  const attacker = signOpenHandleRecord(
    {
      ...makeVector3Unsigned(),
      seq: 3,
      identity: { alg: 'secp256k1-schnorr-bip340', pubkey: key2Pub },
    },
    key2Priv,
    { auxRand: new Uint8Array(32) },
  );
  await assert.rejects(
    () => resolveOpenHandle('alice@example.com', { fetch: mockFetchFor(attacker), pinStore }),
    (err) => err instanceof OpenHandleError && err.code === 'KEY_CHANGED',
  );

  // Planned rotation via next_identity
  const rotate = signOpenHandleRecord(
    {
      ...makeVector3Unsigned(),
      seq: 3,
      next_identity: { alg: 'secp256k1-schnorr-bip340', pubkey: key2Pub },
    },
    key1Priv,
    { auxRand: new Uint8Array(32) },
  );
  const rotRes = await resolveOpenHandle('alice@example.com', {
    fetch: mockFetchFor(rotate),
    pinStore,
  });
  assert.equal(rotRes.pin?.pubkey, key2Pub);

  // Signed tombstone at seq=4 by key2 -> HANDLE_REVOKED
  const tombstone = signOpenHandleRecord(
    {
      version: 1,
      handle: 'alice@example.com',
      seq: 4,
      updated_at: '2026-12-07T00:00:00Z',
      identity: { alg: 'secp256k1-schnorr-bip340', pubkey: key2Pub },
      payments: {},
      messaging: {},
      status: 'revoked',
    },
    key2Priv,
    { auxRand: new Uint8Array(32) },
  );
  await assert.rejects(
    () => resolveOpenHandle('alice@example.com', { fetch: mockFetchFor(tombstone), pinStore }),
    (err) => err instanceof OpenHandleError && err.code === 'HANDLE_REVOKED',
  );
});
