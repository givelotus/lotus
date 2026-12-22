import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CoreProto, LotusProto, fromHex } from '@givelotus/chronik-client';
import {
  decodeLotusAddress, decodeLotusTransaction, encodeLotusAddress, lotusBranchLeaf,
  lotusKeyhashTemplate, lotusTransactionIdentities, verifyLotusSignature,
} from '@givelotus/nakamoto/lotus';
import { LOTUS_MINING_ALGORITHM, v2BlockHash } from '../../node-pwa/src/lib/mining-hashes.js';
import { liveConnectOrigin } from '../src/connect-check.js';
import { capturedRegtestPaymentChain } from '../src/payment-chain.js';

// Genesis also appears in staging 44f3357c73's chain_parameters_keep_their_bytes.
// Block one is the offline reference model's first funded block
// (test_block_rules.py: mine(genesis_tip(), (coinbase(genesis, native(CLAIM)),))).
// Index profile, tip and wallet funding after that checkpoint are fixture data.
const genesis = 'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440';
const blockOne = '843cbbbbe87998c4ce58275b8bfc302b9edea2bfef4edb4819d15882f2a02138';
const genesisHeader = '0000000000000000000000000000000000000000000000000000000000000000ffff7f20dae5494d0000010000000000000002000000fe000000000000000000000000000000c4d11d3dea01f1f8504bd7eda30ef112c3c4ad928cc1fb0d908f559a33bc48b4e4296fc83db7d7299f9a7a0f0c1b3db04b2932b6af2e818f321da0c0907ef638';
const blockOneHeader = 'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440ffff7f20dbe5494d0000000000000000000002000000f200000000000000010000000000000009702a999a422162bc34abd03002649266ab89b53312dbe6d4cf09ca78dcbac7423c17c5edb820b56ae8cc85acf68b4478e43fe87524aa5c68db4606f5a84115';
const chainId = '244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a';
const indexProfile = 'ab'.repeat(32);
const tip = '01' + 'b2'.repeat(31);
const fundingTxid = '03' + 'cd'.repeat(31);
const snapshotToken = 'extension-digest-view';
const amount = 1_234_567n;
const balance = 5_000_000n;
const protobuf = 'application/x-protobuf';
const hex = bytes => Buffer.from(bytes).toString('hex');
const reverse = hash => Buffer.from(hash, 'hex').reverse().toString('hex');

export const digestCapture = {
  profile_pins: {
    rpc_chain_kind: 'lotus', rpc_network: 'regtest', native_address_hrp: 'rxpi',
    native_transaction_version: 7, rpc_genesis_byte_order: 'native',
    genesis_rpc_hex: genesis, genesis_chronik_hex: genesis, caip2: `bip122:${genesis.slice(0, 32)}`,
    signing_chain_id_hex: chainId, chronik_index_profile_id: indexProfile,
  },
  block_one: { height: 1, block_id_hex: blockOne, rpc_block_id_hex: blockOne },
};

const message = (codec, fields) => ({ ...codec.decode(new Uint8Array()), ...fields });

function protobufReply(response, codec, value, status = 200) {
  const payload = codec.encode(message(codec, value)).finish();
  response.writeHead(status, { 'content-type': protobuf });
  response.end(payload);
}

async function requestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export function digestExtensionFixture(capture) {
  assert.deepEqual(capture, {
    profile: Object.fromEntries(Object.entries(digestCapture.profile_pins).filter(([name]) => name !== 'native_transaction_version')),
    checkpoint: { height: 1, hash: blockOne },
  });
  for (const [height, id, header] of [[0n, genesis, genesisHeader], [1n, blockOne, blockOneHeader]]) {
    const raw = Buffer.from(header, 'hex');
    assert.equal(hex(v2BlockHash(raw, fromHex(chainId), LOTUS_MINING_ALGORITHM)), id);
    assert.equal(raw.readBigUInt64LE(62), height);
    assert.notEqual(id, reverse(id));
  }
  assert.equal(blockOneHeader.slice(0, 64), genesis);

  const chain = capturedRegtestPaymentChain(capture);
  const recipient = encodeLotusAddress(chain, 1, new Uint8Array(32).fill(7));
  const recipientRoot = decodeLotusAddress(chain, recipient).value.root;
  const binding = { chainId: fromHex(chainId), genesis: fromHex(genesis), profileId: fromHex(indexProfile) };
  const anchor = { height: 2n, blockId: fromHex(tip) };
  const snapshot = { ...binding, tip: anchor.blockId, height: anchor.height, serviceEpoch: Buffer.alloc(16, 3), generation: 1n };
  const coverage = { complete: true, scope: 'canonical_confirmed', fromHeight: 0n, throughHeight: 2n };
  const view = { snapshotToken, snapshot, coverage };
  const calls = [];
  const errors = [];
  let scenario = 'wrong-block-one';
  let root;
  let accepted;
  let gateway;
  let gatewayLog = '';

  const node = createServer((request, response) => void handle(request, response).catch(error => {
    errors.push(error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }));

  async function handle(request, response) {
    const url = new URL(request.url, liveConnectOrigin);
    const path = url.pathname;
    calls.push([request.method, path]);
    if (path === '/') {
      const { method, params } = JSON.parse(await requestBody(request));
      const results = {
        getblockchaininfo: { chain: 'regtest', blocks: 2, bestblockhash: tip },
        getchainconfig: { version: 1, address: { nativehrp: 'rxpi' }, chain: {
          family: 'bitcoin', kind: 'lotus', network: 'regtest', identifier: `lotus-regtest:${genesis}`,
          genesis, chainid: chainId,
        } },
        getnetworkinfo: { networkactive: false, connections: 0 },
        getblockhash: params?.[0] === 0 ? genesis : scenario === 'wrong-block-one' ? reverse(blockOne) : blockOne,
      };
      assert.ok(Object.hasOwn(results, method), method);
      return response.end(JSON.stringify({ error: null, result: results[method] }));
    }
    if (path === '/status') {
      if (request.headers.accept === 'application/json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        return response.end(JSON.stringify({ ready: true, capabilities: { branches: true, outputs: true },
          binding: { chain_id: chainId, genesis } }));
      }
      const published = scenario === 'foreign-chain' ? { ...binding, chainId: new Uint8Array(32).fill(9) } : binding;
      return protobufReply(response, LotusProto.LotusStatusResponse, {
        ready: true, binding: published, capabilities: { branches: true, outputs: true },
        indexedAnchor: anchor, authoritativeAnchor: anchor,
        serviceEpoch: snapshot.serviceEpoch, generation: snapshot.generation,
        feeRate: { atomsPerKcu: 14_800n, floorAtomsPerKcu: 3_701n, height: anchor.height, blockId: anchor.blockId },
        dustLimitAtoms: 10_000n,
      });
    }
    if (path === '/block/0' || path === '/block/1') {
      const height = Number(path.at(-1));
      return protobufReply(response, CoreProto.Block, {
        blockInfo: message(CoreProto.BlockInfo, {
          height, hash: fromHex(height ? blockOne : genesis), prevHash: fromHex(height ? genesis : '00'.repeat(32)),
          sumInputSats: '0', sumCoinbaseOutputSats: '0', sumNormalOutputSats: '0', sumBurnedSats: '0',
        }),
      });
    }
    if (path === '/explorer/blocks/by-height/1') {
      return protobufReply(response, LotusProto.LotusBlockResponse, {
        ...view, block: { headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown',
          summary: { blockId: fromHex(blockOne), prevId: binding.genesis, height: 1n,
            time: 1_296_688_603n, size: 242n, txCount: 1, confirmations: 2n, status: 'confirmed' } },
      });
    }
    if (path === '/branches/utxos' || path === '/branches/outputs') {
      const query = LotusProto.BranchQueryRequest.decode(await requestBody(request));
      const items = root && query.anyBranch.some(branch => hex(branch) === hex(root)) ? [{
        record: message(LotusProto.LotusOutputRecord, {
          txid: fromHex(fundingTxid), outIdx: 0, value: balance, tokenId: new Uint8Array(32),
          branches: [root], paths: [{ indices: [0] }],
          creation: { blockId: anchor.blockId, height: 2n, txIndex: 1, txid: fromHex(fundingTxid), txhash: fromHex(fundingTxid) },
        }),
        matchingPositions: [0],
      }] : [];
      return protobufReply(response, LotusProto.BranchQueryResponse, { ...view, exhausted: true, items, unconfirmedItems: [] });
    }
    if (path === '/broadcast-tx') {
      assert.equal(request.method, 'POST');
      assert.equal(accepted, undefined, 'broadcast must happen once');
      const { rawTx } = CoreProto.BroadcastTxRequest.decode(await requestBody(request));
      const tx = decodeLotusTransaction(chain, Uint8Array.from(rawTx));
      assert.equal(tx.inputs.length, 1);
      assert.equal(tx.outputs.length, 2);
      const [input] = tx.inputs;
      assert.equal(input.kind, 'spend');
      assert.equal(hex(input.prevTxid), fundingTxid);
      assert.equal(input.prevIndex, 0);
      assert.equal(tx.outputs[0].value, amount);
      assert.equal(hex(tx.outputs[0].branches[0]), hex(recipientRoot));
      const [{ script, arguments: [signature, key] }] = input.witnesses;
      assert.equal(hex(script), hex(lotusKeyhashTemplate(key).script));
      assert.equal(hex(lotusBranchLeaf(chain, script)), hex(root));
      assert.equal(verifyLotusSignature(chain, tx, [{ value: balance, branches: [root], paths: [[0]] }],
        { inputIndex: 0, witnessIndex: 0 }, signature, key), true);
      accepted = hex(lotusTransactionIdentities(chain, tx).txid);
      assert.notEqual(accepted, reverse(accepted));
      return protobufReply(response, CoreProto.BroadcastTxResponse, { txid: fromHex(accepted) });
    }
    if (accepted && path === '/explorer/transactions/by-id/' + accepted) {
      assert.equal(url.searchParams.get('snapshot_token'), snapshotToken);
      return protobufReply(response, LotusProto.LotusError, {
        code: 'not_in_covered_chain', message: 'Pending', snapshot, coverage,
      }, 404);
    }
    if (accepted && path === '/tx/' + accepted) {
      return protobufReply(response, CoreProto.Tx, { txid: fromHex(accepted) });
    }
    response.writeHead(404).end();
  }

  return {
    recipient,
    calls,
    errors,
    set scenario(value) { scenario = value; },
    get accepted() { return accepted; },
    fund(address) {
      const decoded = decodeLotusAddress(chain, address);
      assert.ok(decoded.ok && decoded.value.type === 1);
      root = decoded.value.root;
    },
    async start({ directory, extensionOrigin, output }) {
      node.listen(0, '127.0.0.1');
      await once(node, 'listening');
      const cookie = join(directory, 'rpc.cookie');
      await writeFile(cookie, '__cookie__:extension-fixture', { mode: 0o600 });
      gateway = spawn(process.execPath, ['scripts/live-server.mjs'], {
        env: {
          PATH: process.env.PATH, VITE_VASE_LIVE_PORT: new URL(liveConnectOrigin).port,
          VASE_REGTEST_PROFILE: JSON.stringify(digestCapture), VASE_REGTEST_COOKIE: cookie,
          VASE_RPC_PORT: String(node.address().port), VASE_CHRONIK_PORT: String(node.address().port),
          VASE_REGTEST_EXTENSION_ORIGIN: extensionOrigin, VASE_LIVE_OUT_DIR: output,
        },
      });
      for (const stream of [gateway.stdout, gateway.stderr]) stream.on('data', chunk => { gatewayLog += chunk; });
      for (let attempt = 0; attempt < 100 && gateway.exitCode === null; attempt++) {
        const response = await fetch(liveConnectOrigin + '/node-profile').catch(() => undefined);
        if (response) return;
        await delay(40);
      }
      assert.fail('Vase fixture gateway failed to listen. ' + gatewayLog);
    },
    async close() {
      if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
        const exit = once(gateway, 'exit');
        gateway.kill();
        await exit;
      }
      if (node.listening) await new Promise(resolve => node.close(resolve));
    },
  };
}
