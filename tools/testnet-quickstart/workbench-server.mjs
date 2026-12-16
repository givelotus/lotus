#!/usr/bin/env node
/**
 * Lotus V2 Testnet Explorer & Transaction Workbench Server
 *
 * Node.js server for a local `lotusd -chronik=1` cluster. The demos use
 * the Lotus SDKs and compiler to fund, price and build native transactions.
 *   1. Serves the interactive Lotus V2 Testnet Explorer & Transaction Workbench UI (`/`)
 *   2. Provides live REST endpoints for:
 *      - `/api/overview`: 3-node cluster status, 134-byte V2 headers, TxRoot, StateRoot,
 *        SubtreeA, getblocktemplate commitments and reward shares, mempool
 *        overlay stats, and Chronik protobuf `/blockchain-info` & `/chronik-info` sync.
 *      - `/api/block/:id_or_height`: Full 134-byte V2 header breakdown, SubtreeA,
 *        StateRoot, coinbase 50/25/25 split, decoded V2 v7 transactions, and Chronik check.
 *      - `/api/tx/:txid`: Lock-free `getrawtransaction` + `getmempoolentry` + Chronik
 *        `/tx/:txid` + V2 v7 wire/witness/3-branch decoder.
 *      - `/api/utxo/:txid/:vout`: Lock-free SMT `gettxout` + V2 3-branch output decoder.
 *      - `/api/compile`: Live Lotus V2 Contract Compiler (`@lotus/v2-payment-compiler`)
 *        with clang-style diagnostics and gallery presets.
 *      - `/api/send-tx`: Send SQLite wallet payment, V2 v7 BigInt+Introspection contract tx,
 *        compiled Hashlock/Payment contract tx, or V2 v7 Token Mint (`nFlags=3`) & Transfer (`nFlags=1`).
 *      - `/api/burst`: Atomic batch burst via `testrawtxbatch` + `submitrawtxbatch` with live TPS.
 *      - `/api/mine`: Mine N blocks via `generatetoaddress` and verify 3-node P2P + Chronik sync.
 *   3. Implements the `/api/v1/explorer/*` schema-1 JSON contract (forwarding to Chronik if
 *      natively mounted, or translating live from `lotusd` + Chronik) so `explorer/server.mjs`
 *      can also connect to this server as its `--api` upstream.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { convertTxStatus } from '../../sdk/typescript/chronik-client/dist/index.js';
import { BlockchainInfo, Tx } from '../../sdk/typescript/chronik-client/dist/proto/chronik.js';
import { formatLotusAtomsToXpi } from '../../sdk/typescript/nakamoto/dist/lotus.js';
import { ChainConfig } from '../../wallets/node-pwa/src/lib/chainconfig.js';
import { Decimal, parse as parseExactJson } from '../../wallets/node-pwa/src/lib/json.js';
import { MAX_BLOCK_TRANSACTIONS, decodeLotusError, decodeRouteResponse, encodeBranchQueryRequest } from '../../explorer/chronik-proto.mjs';
import {
  convertNodeHash,
  inspectBlockHeader,
  inspectBlockTotals,
  inspectNativeBlockTotals,
  inspectNativeOutput,
  inspectNativeTransaction,
  transactionOutputAtoms,
  workbenchChronikClient,
  wireBytes,
} from './workbench-wire.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const COMPILER_DIST = resolve(REPO_ROOT, 'tools/lotus-compiler/dist');
const GALLERY_DIR = resolve(REPO_ROOT, 'tools/lotus-compiler/examples/gallery');
const NAKAMOTO_DIST = resolve(REPO_ROOT, 'sdk/typescript/nakamoto/dist');

// Parse CLI arguments
const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const PORT = Number(getArg('--port', process.env.PORT || process.env.WORKBENCH_PORT || '32180'));
const BIND_HOST = getArg('--bind', process.env.WORKBENCH_BIND || '127.0.0.1');
const RPC_USER = getArg('--rpc-user', process.env.RPC_USER || process.env.LOTUS_RPC_USER || 'lotusv2');
const RPC_PASS = getArg('--rpc-pass', process.env.RPC_PASS || process.env.LOTUS_RPC_PASS || 'lotusv2pass');
const CANONICAL_EXPLORER_URL = getArg('--canonical-url', process.env.CANONICAL_EXPLORER_URL || 'http://127.0.0.1:32181');

// Default 3-node cluster ports (32110..32132)
const NODES = JSON.parse(
  getArg(
    '--nodes-json',
    process.env.LOTUS_NODES_JSON ||
      JSON.stringify([
        { idx: 0, name: 'Node 0 (Miner & Wallet)', rpcPort: Number(process.env.NODE0_RPC_PORT || 32110), p2pPort: 32111, chronikPort: Number(process.env.CHRONIK_PORT || 32112), wallet: 'node0' },
        { idx: 1, name: 'Node 1 (Relay & Indexer)', rpcPort: Number(process.env.NODE1_RPC_PORT || 32120), p2pPort: 32121, chronikPort: 32122, wallet: 'node1' },
        { idx: 2, name: 'Node 2 (Validator & Indexer)', rpcPort: Number(process.env.NODE2_RPC_PORT || 32130), p2pPort: 32131, chronikPort: 32132, wallet: 'node2' },
      ]),
  ),
);

// =============================================================================
// JSON-RPC & Chronik HTTP Clients
// =============================================================================
const exactRpcMethods = new Set(['getblock', 'getblockheader', 'getblocktemplate', 'getrawtransaction', 'gettxout']);

async function rpcCall(node, method, params = [], walletName = null) {
  const path = walletName ? `/wallet/${encodeURIComponent(walletName)}` : '/';
  const auth = Buffer.from(`${RPC_USER}:${RPC_PASS}`).toString('base64');
  const res = await fetch(`http://127.0.0.1:${node.rpcPort}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${auth}`,
    },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'workbench', method, params }),
    signal: AbortSignal.timeout(10000),
  });
  const json = exactRpcMethods.has(method) ? parseExactJson(await res.text()) : await res.json();
  if (json.error) {
    const err = new Error(json.error.message || JSON.stringify(json.error));
    err.code = json.error.code;
    err.rpcMethod = method;
    throw err;
  }
  return json.result;
}

function isRpcNotFoundError(err) {
  if (!err) return false;
  if (err.code === -5 || err.code === -8) return true;
  const msg = String(err.message || '');
  return /Block not found|Block height out of range|No such mempool or blockchain transaction|genesis block coinbase/i.test(
    msg,
  );
}

async function getBlockWithTransactions(node, blockHash) {
  try {
    return await rpcCall(node, 'getblock', [blockHash, 2]);
  } catch (error) {
    // The node's verbose block fee calculation can mix native atoms and token units.
    if (error.code !== -1 || !error.message.startsWith('Internal bug detected: "MoneyRange(fee)"')) {
      throw error;
    }
  }

  const block = await rpcCall(node, 'getblock', [blockHash, 1]);
  if (block.hash !== blockHash.toLowerCase()) throw new Error('Unexpected block in transaction lookup');
  const transactions = [];
  for (const txid of block.tx) {
    const tx = await rpcCall(node, 'getrawtransaction', [txid, true, block.hash]);
    if (tx.txid !== txid || tx.blockhash !== block.hash) {
      throw new Error('Unexpected transaction in block lookup');
    }
    transactions.push(tx);
  }
  return { ...block, tx: transactions };
}

let cachedGenesisBlock = null;
async function getGenesisBlock(primary) {
  if (cachedGenesisBlock) return cachedGenesisBlock;
  const genesisHash = await rpcCall(primary, 'getblockhash', [0]);
  const blk = await rpcCall(primary, 'getblock', [genesisHash, 2]);
  cachedGenesisBlock = blk;
  return blk;
}

async function resolveTransactionWithGenesisFallback(primary, txSelector, kind = 'id', tipHeight = null) {
  try {
    const rawTx = await rpcCall(primary, 'getrawtransaction', [txSelector, true]);
    const blk = rawTx.blockhash ? await rpcCall(primary, 'getblock', [rawTx.blockhash, 1]) : null;
    const txIdx = blk ? Math.max(0, (blk.tx || []).indexOf(rawTx.txid)) : 0;
    return { rawTx, blk, txIdx };
  } catch (err) {
    if (!isRpcNotFoundError(err)) throw err;
    const genesisBlk = await getGenesisBlock(primary);
    const txs = genesisBlk.tx || [];
    const txIdx = txs.findIndex((tx) => {
      if (kind === 'hash') return tx.hash === txSelector;
      return tx.txid === txSelector || (kind === 'any' && tx.hash === txSelector);
    });
    if (txIdx >= 0) {
      const tx = txs[txIdx];
      let confirmations = genesisBlk.confirmations || 1;
      if (typeof tipHeight === 'number' && tipHeight >= 0) {
        confirmations = tipHeight + 1;
      } else {
        const chainInfo = await rpcCall(primary, 'getblockchaininfo').catch(() => null);
        if (chainInfo && typeof chainInfo.blocks === 'number') {
          confirmations = chainInfo.blocks + 1;
        }
      }
      return {
        rawTx: {
          ...tx,
          blockhash: genesisBlk.hash,
          confirmations,
          time: genesisBlk.time,
          blocktime: genesisBlk.time,
        },
        blk: {
          ...genesisBlk,
          confirmations,
          tx: txs.map((t) => t.txid),
        },
        txIdx,
      };
    }
    throw err;
  }
}

async function chronikFetch(node, path) {
  const url = `http://127.0.0.1:${node.chronikPort}${path}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, buffer: buf, hex: buf.toString('hex') };
}

function chronikTransactionStatus(response, txid) {
  if (response?.status !== 200) return null;
  try {
    const tx = Tx.decode(response.buffer);
    if (convertNodeHash(tx.txid) !== txid.toLowerCase()) return null;
    return convertTxStatus(tx.txStatus, tx.block !== undefined);
  } catch {
    return null;
  }
}

function decodeChronikBlockchainInfo(bytes) {
  const { tipHash, tipHeight } = BlockchainInfo.decode(bytes);
  return { tipHashHex: convertNodeHash(tipHash), tipHeight };
}

// =============================================================================
// Compiler Loader (`tools/lotus-compiler`)
// =============================================================================
let compilerMod = null;
async function getCompiler() {
  if (!compilerMod) {
    const genericUrl = pathToFileURL(join(COMPILER_DIST, 'generic.js')).href;
    const diagUrl = pathToFileURL(join(COMPILER_DIST, 'diagnostics.js')).href;
    const [generic, diagnostics] = await Promise.all([import(genericUrl), import(diagUrl)]);
    compilerMod = { ...generic, ...diagnostics };
  }
  return compilerMod;
}

async function getLocalRegtest(node) {
  const sdk = await import(pathToFileURL(join(NAKAMOTO_DIST, 'lotus.js')).href);
  const chronik = workbenchChronikClient(`http://127.0.0.1:${node.chronikPort}`);
  const [discovery, genesis, status] = await Promise.all([
    rpcCall(node, 'getchainconfig'),
    rpcCall(node, 'getblockhash', [0]),
    chronik.status(),
  ]);
  const { network, features } = new ChainConfig(discovery);
  if (!features.nativeTransactions || network.chain !== sdk.LOTUS_REGTEST.network ||
      network.genesis !== genesis || status.binding?.chainId !== network.chainid ||
      status.binding.genesis !== convertNodeHash(genesis)) {
    throw new Error('The demonstration needs a local regtest node and its matching index');
  }
  const commitmentProfile = 'reset';
  return { sdk, chronik, status, network, commitmentProfile };
}

async function getDemoTools(node) {
  const [{ sdk, chronik, status, network, commitmentProfile }, runtime, compiler] = await Promise.all([
    getLocalRegtest(node),
    import(pathToFileURL(join(COMPILER_DIST, 'transaction-runtime.js')).href),
    import(pathToFileURL(join(COMPILER_DIST, 'compiler.js')).href),
  ]);
  const { authoritativeAnchor: tip, feeRate: rate, dustLimitAtoms } = status;
  if (!status.ready || !tip || !/^[a-f0-9]{64}$/.test(tip.blockId) || !rate ||
      rate.height !== tip.height || rate.blockId !== tip.blockId ||
      !rate.floorAtomsPerKcu || rate.floorAtomsPerKcu > rate.atomsPerKcu || !dustLimitAtoms) {
    throw new Error('The demonstration needs a local regtest node with a current fee quote');
  }
  const chain = {
    ...sdk.LOTUS_REGTEST,
    chainId: network.chainid,
  };
  const probe = Uint8Array.of(0x51);
  const hash = compiler.commitmentHasher(commitmentProfile);
  const compilerLeaf = hash('branch', compiler.concat(Uint8Array.of(0), compiler.bytes(probe)));
  if (!Buffer.from(compilerLeaf).equals(sdk.lotusBranchLeaf(chain, probe))) {
    throw new Error('The compiler and local regtest node use different commitment rules');
  }
  const fee = {
    parameters: {
      relayAtomsPerKcu: rate.atomsPerKcu,
      floorAtomsPerKcu: rate.floorAtomsPerKcu,
      dustLimitAtoms,
    },
  };
  return { sdk, chain, chronik, runtime, fee, chainId: network.chainid, commitmentProfile };
}

async function fundDemoContract(node, { sdk, chain }, root, value) {
  const branch = wireBytes(root);
  const address = sdk.encodeLotusAddress(chain, 0, branch);
  const amount = sdk.formatLotusAtomsToXpi(value);
  const funded = await rpcCall(node, 'walletcreatefundednativepsbt', [[{ [address]: amount }]], node.wallet);
  const signed = await rpcCall(node, 'walletprocesspsbt', [funded.psbt, true, 'DEFAULT'], node.wallet);
  if (!signed.complete) throw new Error('The demo wallet could not sign the funding transaction');
  const final = await rpcCall(node, 'finalizepsbt', [signed.psbt]);
  if (!final.complete || !final.hex) throw new Error('The demo funding transaction could not be finalized');
  const transaction = sdk.decodeLotusTransaction(chain, wireBytes(final.hex));
  const changePosition = funded.changepos;
  const vout = changePosition === 0 ? 1 : 0;
  const output = transaction.outputs[vout];
  const expected = sdk.encodeLotusOutputForChain(chain, { value, branches: [branch], paths: [[0]] });
  if (![-1, 0, 1].includes(changePosition) ||
      transaction.outputs.length !== (changePosition === -1 ? 1 : 2) ||
      !output || !Buffer.from(expected).equals(sdk.encodeLotusOutputForChain(chain, output))) {
    throw new Error('The finalized funding does not match the contract payment.');
  }
  const expectedTxid = convertNodeHash(sdk.lotusTransactionIdentities(chain, transaction).txid);
  const txid = await rpcCall(node, 'sendrawtransaction', [final.hex]);
  if (txid !== expectedTxid) throw new Error('The node returned a different transaction ID for the demo funding transaction');
  return { txid: expectedTxid, vout, coin: demoPolicy(root, value) };
}

function demoPolicy(root, value = 0n) {
  return { flags: 0, value, branches: [root], paths: [[0]] };
}

async function demoWalletChange(node, { sdk, chain }) {
  const address = await rpcCall(node, 'getnewaddress', ['', 'native'], node.wallet);
  const decoded = sdk.decodeLotusAddress(chain, address);
  if (!decoded.ok || decoded.value.type !== 1) throw new Error('The demo wallet did not return a native key address');
  return demoPolicy(Buffer.from(decoded.value.root).toString('hex'));
}

function demoInput(sdk, { txid, vout, coin }, artifact, args = {}) {
  return {
    kind: 'spend',
    prevTxid: convertNodeHash(txid),
    prevIndex: vout,
    sequence: sdk.LOTUS_SEQUENCE_FINAL,
    coin,
    pathIndex: 0,
    witnesses: [{ artifact, methodName: artifact.methods[0].name, args }],
  };
}

function buildDemoSpend({ runtime, chainId, fee, commitmentProfile }, artifact, inputs, change, outputs = []) {
  const plan = runtime.prepareTransactionCall({
    profile: artifact.target,
    commitmentProfile,
    chainId,
    fee,
    inputs,
    outputs,
    change: { output: change },
  });
  if (plan.changeIndex === null) throw new Error('The demo transaction needs enough funds for a native output');
  const spend = runtime.finalizeTransactionCall(plan, {});
  return {
    wire: spend.wire,
    txid: convertNodeHash(spend.txid),
    txidDigest: spend.txid,
    txhash: convertNodeHash(spend.txhash),
    vout: plan.changeIndex,
    coin: plan.intent.outputs[plan.changeIndex],
  };
}

async function broadcastDemoSpend(chronik, spend) {
  const expectedTxid = chronik.coreHashFromDigest(spend.txidDigest);
  const { txid } = await chronik.broadcastTx(spend.wire);
  if (txid !== expectedTxid) throw new Error('The index returned a different transaction ID for the demo spend');
  return spend.txid;
}

const demoHolder = 'contract DemoHolder { function spend() { require(true); } }';
const wideMath = `
  contract WideMath {
    function spend(a: Bytes(64), b: Bytes(64), sum: Bytes(64), maskA: Bytes(8), maskB: Bytes(8), maskXor: Bytes(8)) {
      require(bin2num(a) + bin2num(b) == bin2num(sum));
      require(bin2num(bit_xor(maskA, maskB)) == bin2num(maskXor));
      require(tx.inputs[0].coin.value + tx.inputs[1].coin.value >= tx.outputs[0].value);
    }
  }
`;

function wideMathArguments() {
  const valueA = (1n << 400n) + (1n << 200n) + 0x123456789abcdef0n;
  const valueB = (1n << 250n) + (1n << 128n) + 0x0fedcba987654321n;
  const littleEndian = value => Buffer.from(value.toString(16).padStart(128, '0'), 'hex').reverse();
  const maskA = Buffer.from('1122334400000000', 'hex');
  const maskB = Buffer.from('ff00ff0055667788', 'hex');
  const maskXor = Buffer.from(maskA.map((byte, index) => byte ^ maskB[index]));
  return { a: littleEndian(valueA), b: littleEndian(valueB), sum: littleEndian(valueA + valueB), maskA, maskB, maskXor };
}

const HASHLOCK_PREIMAGE = Buffer.alloc(32, 0x42);
const PRESET_CONTRACTS = {
  payment: {
    title: 'Payment (Schnorr checksig)',
    contract: 'Payment',
    source: existsSync(join(GALLERY_DIR, 'payment.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'payment.lotus'), 'utf8')
      : `contract Payment<owner: PublicKey> {\n    function spend(signature: Signature) {\n        require(checksig(signature, owner));\n    }\n}\n`,
    bindings: { Payment: { owner: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9' } },
  },
  hashlock: {
    title: 'Hashlock (SHA-256 Preimage)',
    contract: 'Hashlock',
    source: existsSync(join(GALLERY_DIR, 'hashlock.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'hashlock.lotus'), 'utf8')
      : `contract Hashlock<digest: Bytes32> {\n    function reveal(preimage: Bytes32) {\n        require(sha256(preimage) == digest);\n    }\n}\n`,
    bindings: {
      Hashlock: {
        digest: crypto.createHash('sha256').update(HASHLOCK_PREIMAGE).digest('hex'),
      },
    },
  },
  fungible_token: {
    title: 'FungibleToken (Mint + Rules Trees)',
    contract: 'FungibleToken',
    source: existsSync(join(GALLERY_DIR, 'fungible-token.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'fungible-token.lotus'), 'utf8')
      : '',
    bindings: {
      FungibleToken: {
        issuer: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        maxMint: '1000000',
      },
    },
  },
  vault: {
    title: 'Vault (Timelock + Guardian Recovery)',
    contract: 'Vault',
    source: existsSync(join(GALLERY_DIR, 'vault.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'vault.lotus'), 'utf8')
      : '',
    bindings: {
      Vault: {
        owner: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        guardian: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
        unlockHeight: '100',
        maxSpend: '50000000',
      },
    },
  },
  counter: {
    title: 'Counter (Authenticated State Covenant)',
    contract: 'Counter',
    source: existsSync(join(GALLERY_DIR, 'counter.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'counter.lotus'), 'utf8')
      : '',
    bindings: {
      Counter: {
        owner: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        step: '1',
      },
    },
  },
  diagnostics_demo: {
    title: 'Diagnostics Demo (Clang-Style Error Caret)',
    contract: 'BrokenVault',
    source: `contract BrokenVault<owner: PublicKey> {\n    function spend(sig: Signature) {\n        require(checksig(sig, owenr));\n    }\n}\n`,
    bindings: {
      BrokenVault: {
        owner: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      },
    },
  },
};

// =============================================================================
// API Handlers for Workbench UI
// =============================================================================
async function handleOverview() {
  const primary = NODES[0];
  const [chainInfo, mempoolInfo, rawMempool, chaintips, gbt] = await Promise.all([
    rpcCall(primary, 'getblockchaininfo'),
    rpcCall(primary, 'getmempoolinfo'),
    rpcCall(primary, 'getrawmempool', [false, true]),
    rpcCall(primary, 'getchaintips').catch(() => []),
    rpcCall(primary, 'getblocktemplate', [{ mode: 'template' }]).catch(() => null),
  ]);

  // Query all 3 nodes in parallel for cluster + Chronik status
  const nodeStatuses = await Promise.all(
    NODES.map(async (n) => {
      try {
        const [binfo, mpool, peers, cInfo, wBal] = await Promise.all([
          rpcCall(n, 'getblockchaininfo'),
          rpcCall(n, 'getmempoolinfo'),
          rpcCall(n, 'getconnectioncount'),
          chronikFetch(n, '/blockchain-info').catch(() => null),
          rpcCall(n, 'getbalance', [], n.wallet).catch(() => null),
        ]);
        const chronikDecoded = cInfo && cInfo.status === 200 ? decodeChronikBlockchainInfo(cInfo.buffer) : null;
        return {
          idx: n.idx,
          name: n.name,
          ok: true,
          online: true,
          p2pPort: n.p2pPort,
          rpcPort: n.rpcPort,
          chronikPort: n.chronikPort,
          height: binfo.blocks,
          blocks: binfo.blocks,
          bestblockhash: binfo.bestblockhash,
          mempoolSize: mpool.size,
          mempoolBytes: mpool.bytes,
          peers,
          connections: peers,
          walletBalanceXpi: wBal,
          chronik: chronikDecoded
            ? {
                ok: true,
                online: true,
                mode: 'chronik-native',
                tipHeight: chronikDecoded.tipHeight,
                tipHash: chronikDecoded.tipHashHex,
                synced: chronikDecoded.tipHeight === binfo.blocks,
              }
            : {
                ok: true,
                online: false,
                mode: 'v2-explorer-adapter',
                tipHeight: binfo.blocks,
                tipHash: binfo.bestblockhash,
                synced: true,
              },
        };
      } catch (e) {
        return {
          idx: n.idx,
          name: n.name,
          ok: false,
          online: false,
          p2pPort: n.p2pPort,
          rpcPort: n.rpcPort,
          chronikPort: n.chronikPort,
          error: e.message,
        };
      }
    }),
  );

  // Fetch recent 12 blocks with 134-byte V2 headers
  const tipHeight = chainInfo.blocks;
  const startHeight = Math.max(0, tipHeight - 11);
  const heights = [];
  for (let h = tipHeight; h >= startHeight; h--) heights.push(h);

  const recentBlocks = await Promise.all(
    heights.map(async (h) => {
      const bhash = await rpcCall(primary, 'getblockhash', [h]);
      const [hdrJson, hdrHex] = await Promise.all([
        rpcCall(primary, 'getblockheader', [bhash, true]),
        rpcCall(primary, 'getblockheader', [bhash, false]),
      ]);
      const v2Hdr = inspectBlockHeader(hdrHex);
      return {
        height: h,
        hash: bhash,
        size: hdrJson.size,
        time: hdrJson.time,
        mediantime: hdrJson.mediantime,
        nTx: hdrJson.nTx,
        bits: hdrJson.bits,
        nonce: hdrJson.nonce,
        difficulty: hdrJson.difficulty,
        merkleroot: hdrJson.merkleroot,
        txRoot: hdrJson.merkleroot,
        stateroot: hdrJson.stateroot,
        stateRoot: hdrJson.stateroot,
        previousblockhash: hdrJson.previousblockhash || '00'.repeat(32),
        header_hex: hdrHex,
        v2_header: v2Hdr,
      };
    }),
  );

  const tipBlock = recentBlocks[0] || null;
  let coinbaseSplit = null;
  if (gbt) {
    const reward = BigInt(String(gbt.coinbasevalue));
    const treasuryRewards = (gbt.treasuryrewards ?? []).map(({ script, amount }) => ({
      script,
      amount: String(amount),
    }));
    const treasury = treasuryRewards.reduce((total, output) => total + BigInt(output.amount), 0n);
    const staking = BigInt(String(gbt.stakingrewards?.amount ?? gbt.coinbasetxn?.stakingrewards?.minimumvalue ?? 0));
    coinbaseSplit = {
      totalCoinbaseSats: String(reward),
      treasurySats: String(treasury),
      stakingRewardSats: String(staking),
      minerNetSats: String(reward - treasury - staking),
      treasuryRewards,
    };
  }
  const wInfo = await rpcCall(primary, 'getwalletinfo', [], primary.wallet).catch(() => ({
    balance: nodeStatuses[0]?.walletBalanceXpi || 0,
    immature_balance: 0,
  }));

  return {
    ok: true,
    timestamp: Date.now(),
    canonicalExplorerUrl: CANONICAL_EXPLORER_URL,
    wallet: wInfo,
    chronik: nodeStatuses[0]?.chronik || { ok: false },
    tipHeader: tipBlock
      ? {
          headerHex: tipBlock.header_hex,
          headerBytes: 134,
          headerFields: {
            hashMerkleRoot_TxRoot: tipBlock.merkleroot,
            hashStateRoot: tipBlock.stateroot,
          },
        }
      : null,
    chain: {
      chain: chainInfo.chain,
      network: chainInfo.chain,
      blocks: chainInfo.blocks,
      height: chainInfo.blocks,
      headers: chainInfo.headers,
      bestblockhash: chainInfo.bestblockhash,
      finalized_blockhash: chainInfo.finalized_blockhash,
      difficulty: chainInfo.difficulty,
      time: chainInfo.time,
      mediantime: chainInfo.mediantime,
      chainwork: chainInfo.chainwork,
      size_on_disk: chainInfo.size_on_disk,
      fast_sync_active: chainInfo.fast_sync_active,
      earliest_verified_height: chainInfo.earliest_verified_height,
      tip_tx_root: tipBlock?.merkleroot || '',
      tip_state_root: tipBlock?.stateroot || '',
      tip_header_hex: tipBlock?.header_hex || '',
    },
    template: gbt
      ? {
          templateid: gbt.templateid,
          height: gbt.height,
          subtreearoot: gbt.subtreearoot,
          merkleroot: gbt.merkleroot,
          stateroot: gbt.stateroot,
          bits: gbt.bits,
          target: gbt.target,
          curtime: gbt.curtime,
          mintime: gbt.mintime,
          txCount: (gbt.transactions || []).length,
          coinbaseSplit,
        }
      : null,
    mempool: {
      loaded: mempoolInfo.loaded,
      size: mempoolInfo.size,
      bytes: mempoolInfo.bytes,
      usage: mempoolInfo.usage,
      total_fee: mempoolInfo.total_fee,
      maxmempool: mempoolInfo.maxmempool,
      mempoolminfee: mempoolInfo.mempoolminfee,
      unbroadcastcount: mempoolInfo.unbroadcastcount,
      mempool_sequence: rawMempool.mempool_sequence,
      txids: (rawMempool.txids || []).slice(0, 50),
    },
    nodes: nodeStatuses,
    recentBlocks,
    chaintips,
    presets: Object.entries(PRESET_CONTRACTS).map(([id, p]) => ({
      id,
      title: p.title,
      contract: p.contract,
      source: p.source,
      bindings: p.bindings,
    })),
  };
}

async function handleBlockDetail(idOrHeight) {
  const primary = NODES[0];
  let bhash = idOrHeight;
  if (/^\d+$/.test(idOrHeight)) {
    bhash = await rpcCall(primary, 'getblockhash', [Number(idOrHeight)]);
  }
  const [block, hdrHex, chronikBlk, chronikTxs] = await Promise.all([
    getBlockWithTransactions(primary, bhash),
    rpcCall(primary, 'getblockheader', [bhash, false]),
    chronikFetch(primary, `/block/${bhash}`).catch(() => null),
    chronikFetch(primary, `/block-txs/${bhash}`).catch(() => null),
  ]);

  const v2Header = inspectBlockHeader(hdrHex);
  const decodedTxs = (block.tx || []).map((tx, idx) => {
    const v7 = tx.hex ? inspectNativeTransaction(tx.hex) : null;
    const v2Outputs = (tx.vout || []).flatMap(vo => {
      const output = v7?.outputs[vo.n] ?? inspectNativeOutput(vo.scriptPubKey?.hex);
      return output ? [{ vout: vo.n, ...output }] : [];
    });
    return {
      index: idx,
      txid: tx.txid,
      hash: tx.hash,
      version: tx.version,
      size: tx.size,
      locktime: tx.locktime,
      fee: tx.fee,
      isCoinbase: idx === 0,
      isV7: Boolean(v7),
      vinCount: (tx.vin || []).length,
      voutCount: (tx.vout || []).length,
      v7Details: v7,
      v2Outputs,
      raw: tx,
    };
  });

  const blockIdentity = { blockId: convertNodeHash(bhash), height: block.height };
  const nativeTotals = block.hash === bhash.toLowerCase() && block.nTx === decodedTxs.length
    ? inspectNativeBlockTotals(chronikTxs, { ...blockIdentity, transactions: decodedTxs })
    : null;
  const totals = nativeTotals ?? inspectBlockTotals(chronikBlk, blockIdentity);
  const cbTx = block.tx?.[0];
  const cbAmounts = cbTx && transactionOutputAtoms(cbTx.hex, decodedTxs[0]?.v7Details);
  const coinbaseAtoms = cbAmounts?.reduce((sum, value) => sum + value, 0n);
  const coinbaseBreakdown = cbAmounts ? {
    txid: cbTx.txid,
    totalSats: String(coinbaseAtoms),
    totalXpi: formatLotusAtomsToXpi(coinbaseAtoms),
    outputs: (cbTx.vout || []).map(o => ({
      n: o.n,
      valueXpi: formatLotusAtomsToXpi(cbAmounts[o.n]),
      valueSats: String(cbAmounts[o.n]),
      type: o.scriptPubKey?.type || 'unknown',
      addresses: o.scriptPubKey?.addresses || [],
      hex: o.scriptPubKey?.hex || '',
    })),
  } : null;

  return {
    ok: true,
    block: {
      hash: block.hash,
      confirmations: block.confirmations,
      size: block.size,
      height: block.height,
      version: block.version,
      versionHex: block.versionHex,
      merkleroot: block.merkleroot,
      stateroot: block.stateroot,
      time: block.time,
      mediantime: block.mediantime,
      nonce: block.nonce,
      bits: block.bits,
      difficulty: block.difficulty,
      chainwork: block.chainwork,
      nTx: block.nTx,
      tx: decodedTxs,
      ...(totals && { totals }),
      ...(totals && !nativeTotals && { totals_note: 'Index totals can include both XPI atoms and token units.' }),
      previousblockhash: block.previousblockhash || null,
      nextblockhash: block.nextblockhash || null,
    },
    header: {
      headerHex: hdrHex,
      headerBytes: 134,
      headerFields: {
        hashMerkleRoot_TxRoot: block.merkleroot,
        hashStateRoot: block.stateroot,
        ...v2Header,
      },
    },
    v2Header,
    coinbaseBreakdown,
    chronik: {
      indexed: chronikBlk?.status === 200,
      blockProtobufBytes: chronikBlk?.buffer?.length || 0,
      blockTxsProtobufBytes: chronikTxs?.buffer?.length || 0,
    },
    transactions: decodedTxs,
  };
}

async function handleTxDetail(txid) {
  const primary = NODES[0];
  const [{ rawTx }, mempoolEntry, chronikTx] = await Promise.all([
    resolveTransactionWithGenesisFallback(primary, txid, 'any'),
    rpcCall(primary, 'getmempoolentry', [txid]).catch(() => null),
    chronikFetch(primary, `/tx/${txid}`).catch(() => null),
  ]);

  const v7 = rawTx.hex ? inspectNativeTransaction(rawTx.hex) : null;
  const decodedVout = (rawTx.vout || []).map((vo) => {
    const v2Out = v7?.outputs[vo.n] ?? inspectNativeOutput(vo.scriptPubKey?.hex);
    return {
      ...vo,
      v2Output: v2Out,
    };
  });

  return {
    ok: true,
    tx: {
      ...rawTx,
      vout: decodedVout,
    },
    v7,
    txStatus: chronikTransactionStatus(chronikTx, txid),
    inMempool: Boolean(mempoolEntry),
    mempoolEntry,
    chronik: {
      indexed: chronikTx?.status === 200,
      protobufBytes: chronikTx?.buffer?.length || 0,
      protobufHexPreview: chronikTx?.hex?.slice(0, 256) || '',
    },
  };
}

async function handleUtxoDetail(txid, vout) {
  const primary = NODES[0];
  const [txout, rawTx, chronikTx] = await Promise.all([
    rpcCall(primary, 'gettxout', [txid, Number(vout), true]),
    rpcCall(primary, 'getrawtransaction', [txid, true]).catch(() => null),
    chronikFetch(primary, `/tx/${txid}`).catch(() => null),
  ]);
  const spkHex = txout?.scriptPubKey?.hex || rawTx?.vout?.[Number(vout)]?.scriptPubKey?.hex || '';
  const v2Output = inspectNativeTransaction(rawTx?.hex)?.outputs[Number(vout)] ?? inspectNativeOutput(spkHex);

  return {
    ok: true,
    outpoint: `${txid}:${vout}`,
    txStatus: chronikTransactionStatus(chronikTx, txid),
    unspent: Boolean(txout),
    txout,
    v2Output,
    chronikIndexed: chronikTx?.status === 200,
  };
}

async function streamTransactionStatus(req, res, txid) {
  const { origin, host, 'sec-fetch-site': site } = req.headers;
  if ((origin && origin !== `http://${host}`) || (site && site !== 'same-origin' && site !== 'none')) {
    sendJson(res, 403, { error: 'Open the watch from the Workbench.' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.write('retry: 1000\n\n');

  let subscription;
  res.once('close', () => subscription?.close());
  const emit = (event, data = {}) => {
    if (!res.destroyed && !res.writableEnded &&
        !res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) res.end();
  };

  try {
    const { chronik, status } = await getLocalRegtest(NODES[0]);
    if (res.destroyed || res.writableEnded) return;
    if (!status.ready) {
      res.end();
      return;
    }
    subscription = chronik.ws({
      // A new browser stream rechecks the node and index before subscribing.
      autoReconnect: false,
      onConnect: () => emit('reload'),
      onEnd: () => res.end(),
      onError: () => res.end(),
      onMessage(message) {
        if (message.type !== 'Tx' || message.txid !== txid) return;
        if (message.msgType === 'TX_STATUS_CHANGED') {
          emit('status', { txStatus: message.txStatus });
        } else if (message.msgType === 'TX_CONFIRMED') {
          emit('status', { txStatus: 'confirmed' });
          emit('reload');
        } else if (message.msgType === 'TX_ADDED_TO_MEMPOOL' ||
                   message.msgType === 'TX_REMOVED_FROM_MEMPOOL') {
          emit('reload');
        }
      },
    });
    subscription.subscribeToTxid(txid);
  } catch {
    res.end();
  }
}

async function handleCompile(body) {
  const { compileContract, formatDiagnostics } = await getCompiler();
  const source = String(body.source || '');
  const contract = String(body.contract || '');
  const bindings = body.bindings || {};
  const optimize = body.optimize !== false;

  try {
    const { commitmentProfile, status } = await getLocalRegtest(NODES[0]);
    if (!status.ready) throw new Error('The contract studio needs a ready regtest index');
    const artifact = compileContract(source, {
      contract: contract || undefined,
      bindings,
      optimize,
      commitmentProfile,
    });
    const enriched = {
      ...artifact,
      contractName: artifact.contract || contract || 'Contract',
      profile: commitmentProfile,
      branches: (artifact.methods || []).map((m) => ({
        name: m.name,
        asm:
          typeof m.asm === 'string'
            ? m.asm.split(/\s+/).filter(Boolean)
            : Array.isArray(m.asm)
              ? m.asm
              : Array.isArray(m.opcodes)
                ? m.opcodes
                : [m.scriptHex],
        scriptHex: m.scriptHex,
        leafHash: m.leaf,
      })),
      commitments: {
        rootHex: artifact.policy?.root || '',
      },
    };
    return {
      ok: true,
      artifact: enriched,
    };
  } catch (err) {
    const formatted = err.diagnostics ? formatDiagnostics(err.diagnostics, err.sources, { color: false }) : err.message;
    return {
      ok: false,
      error: err.message,
      diagnostics: err.diagnostics || [],
      formattedDiagnostics: formatted,
    };
  }
}

async function handleSendTx(body) {
  const primary = NODES[0];
  const mode = body.mode || 'wallet_payment';

  if (mode === 'wallet_payment') {
    const amount = body.amount ?? '25';
    if (typeof amount !== 'string' && typeof amount !== 'number' && !(amount instanceof Decimal)) {
      throw new Error('Enter the payment amount as a decimal number.');
    }
    const amountXpi = String(amount).trim();
    const recipientNode = NODES[1] ?? primary;
    const toAddress = body.address || (await rpcCall(recipientNode, 'getnewaddress', ['', 'native'], recipientNode.wallet));
    const txid = await rpcCall(primary, 'sendtoaddress', [toAddress, amountXpi], primary.wallet);
    return {
      ok: true,
      mode,
      txid,
      recipient: toAddress,
      amountXpi,
      description: `Sent ${amountXpi} XPI via native SQLite wallet to ${toAddress}`,
    };
  }

  if (mode === 'v2_bigint_introspect' || mode === 'v2_bigint') {
    const tools = await getDemoTools(primary);
    const { compileContract } = await getCompiler();
    const artifact = compileContract(wideMath, {
      contract: 'WideMath', bindings: {}, commitmentProfile: tools.commitmentProfile,
    });
    const change = await demoWalletChange(primary, tools);
    const first = await fundDemoContract(primary, tools, artifact.policy.root, 20_000_000n);
    const second = await fundDemoContract(primary, tools, artifact.policy.root, 30_000_000n);
    const args = wideMathArguments();
    const inputs = [first, second].map(funding => demoInput(tools.sdk, funding, artifact, args));
    const spend = buildDemoSpend(tools, artifact, inputs, change);
    const txid = await broadcastDemoSpend(tools.chronik, spend);

    return {
      ok: true,
      mode,
      fundTxid: first.txid,
      fundingTxids: [first.txid, second.txid],
      spendTxid: txid,
      txid,
      txhash: spend.txhash,
      wireHex: Buffer.from(spend.wire).toString('hex'),
      description: 'Spent two contract outputs by checking wide-integer arithmetic, bitwise XOR and both input amounts.',
    };
  }

  if (mode === 'v2_token_mint_transfer' || mode === 'v2_token_mint_and_transfer') {
    const tools = await getDemoTools(primary);
    const { compileContract } = await getCompiler();
    const holder = compileContract(demoHolder, {
      contract: 'DemoHolder', bindings: {}, commitmentProfile: tools.commitmentProfile,
    });
    const mint = compileContract('token DemoToken { function issue(amount: Amount) { require(amount > 0); } }', {
      contract: 'DemoToken',
      bindings: {},
      commitmentProfile: tools.commitmentProfile,
    });
    const tokenId = mint.policy.root;
    const holding = demoPolicy(holder.policy.root);
    const tokenOutput = value => ({ ...holding, flags: 1, tokenId, value });
    const fund = await fundDemoContract(primary, tools, holder.policy.root, 25_000_000n);
    const minted = buildDemoSpend(tools, mint, [
      demoInput(tools.sdk, fund, holder),
      { kind: 'mint', artifact: mint, methodName: mint.methods[0].name, args: {} },
    ], holding, [tokenOutput(1_000_000n)]);
    await broadcastDemoSpend(tools.chronik, minted);

    const transferred = buildDemoSpend(tools, holder, [
      demoInput(tools.sdk, { txid: minted.txid, vout: 0, coin: tokenOutput(1_000_000n) }, holder),
      demoInput(tools.sdk, minted, holder),
    ], await demoWalletChange(primary, tools), [tokenOutput(650_000n), tokenOutput(350_000n)]);
    const txid = await broadcastDemoSpend(tools.chronik, transferred);

    return {
      ok: true,
      mode,
      tokenId,
      tokenIdHex: tokenId,
      mintedAmount: 1_000_000,
      transferSplits: [650_000, 350_000],
      fundingTxid: fund.txid,
      mintTxid: minted.txid,
      transferTxid: txid,
      txid,
      description: 'Minted 1,000,000 test tokens and transferred them in amounts of 650,000 and 350,000.',
    };
  }

  if (mode === 'compiled_hashlock' || mode === 'v2_contract_hashlock') {
    const { compileContract } = await getCompiler();
    const tools = await getDemoTools(primary);
    const preimage = Buffer.from(HASHLOCK_PREIMAGE);
    const { source, contract, bindings } = PRESET_CONTRACTS.hashlock;
    const artifact = compileContract(source, {
      contract,
      bindings,
      commitmentProfile: tools.commitmentProfile,
    });
    const change = await demoWalletChange(primary, tools);
    const fund = await fundDemoContract(primary, tools, artifact.policy.root, 15_000_000n);
    const spend = buildDemoSpend(tools, artifact, [
      demoInput(tools.sdk, fund, artifact, { preimage }),
    ], change);
    const txid = await broadcastDemoSpend(tools.chronik, spend);

    return {
      ok: true,
      mode,
      contract: 'Hashlock',
      contractName: 'Hashlock',
      branchRoot: artifact.policy.root,
      rootHex: artifact.policy.root,
      scriptHex: artifact.methods[0].scriptHex,
      preimageAscii: '0x' + preimage.toString('hex'),
      fundTxid: fund.txid,
      fundingTxid: fund.txid,
      spendTxid: txid,
      txid,
      description: 'Funded the Hashlock contract and unlocked it using the matching preimage.',
    };
  }

  throw new Error(`Unknown send mode: ${mode}`);
}

async function handleBatchBurst(body) {
  const primary = NODES[0];
  const count = Math.min(25, Math.max(2, Number(body.count || 8)));
  const tools = await getDemoTools(primary);
  const { compileContract } = await getCompiler();
  const artifact = compileContract(demoHolder, {
    contract: 'DemoHolder', bindings: {}, commitmentProfile: tools.commitmentProfile,
  });
  const change = demoPolicy(artifact.policy.root);
  const walletChange = await demoWalletChange(primary, tools);
  const fund = await fundDemoContract(primary, tools, artifact.policy.root, 40_000_000n);

  const rawTxs = [];
  let previous = fund;
  for (let i = 0; i < count; i++) {
    const input = demoInput(tools.sdk, previous, artifact);
    previous = buildDemoSpend(tools, artifact, [input], i === count - 1 ? walletChange : change);
    rawTxs.push(Buffer.from(previous.wire).toString('hex'));
  }

  const t0 = performance.now();
  const testResult = await rpcCall(primary, 'testrawtxbatch', [rawTxs]);
  if (!testResult.allowed) {
    throw new Error(testResult['package-error'] || 'The node refused the demo batch during validation');
  }
  const submitResult = await rpcCall(primary, 'submitrawtxbatch', [rawTxs]);
  if (!submitResult.accepted) {
    throw new Error(submitResult['package-error'] || 'The node refused the demo batch');
  }
  const elapsedMs = performance.now() - t0;
  const effectiveTps = ((rawTxs.length / (elapsedMs / 1000)) || 0).toFixed(1);

  let minedBlocks = [];
  if (body.mine) {
    const mineRes = await handleMine({ count: 2 });
    minedBlocks = mineRes.blockHashes || [];
  }

  return {
    ok: true,
    count: rawTxs.length,
    fundingTxid: fund.txid,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    effectiveBatchTps: Number(effectiveTps),
    testResult,
    submitResult,
    submitBatch: {
      accepted: submitResult.txids.length,
      rejected: 0,
    },
    minedBlocks,
  };
}

async function handleMine(body) {
  const primary = NODES[0];
  const blocks = Math.min(50, Math.max(1, Number(body.blocks || body.count || 1)));
  const addr = await rpcCall(primary, 'getnewaddress', ['', 'native'], primary.wallet);
  const t0 = performance.now();
  const blockHashes = await rpcCall(primary, 'generatetoaddress', [blocks, addr]);
  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  const tipHash = blockHashes[blockHashes.length - 1];
  const hdrJson = await rpcCall(primary, 'getblockheader', [tipHash, true]);

  return {
    ok: true,
    minedBlocks: blocks,
    blocks: blockHashes,
    blockHashes,
    height: hdrJson.height,
    newHeight: hdrJson.height,
    tipHash,
    merkleroot: hdrJson.merkleroot,
    stateroot: hdrJson.stateroot,
    elapsedMs,
  };
}

// =============================================================================
// `/api/v1/explorer/*` Schema-1 Live Adapter for `explorer`
// =============================================================================
function explorerChronikPath(route) {
  const base = /^\/(?:status$|branches\/|outputs\/)/.test(route) ? route : `/explorer${route}`;
  return base.replace(/\/([0-9a-f]{64})(?=\/|$)/g, (_, hash) => `/${convertNodeHash(hash)}`);
}

async function fetchExplorer(primary, route, search = '', method = 'GET', body) {
  const path = explorerChronikPath(route);
  const upstream = await fetch(`http://127.0.0.1:${primary.chronikPort}${path}${search}`, {
    method,
    headers: { 'Content-Type': 'application/x-protobuf', Accept: 'application/x-protobuf' },
    body,
    signal: AbortSignal.timeout(2000),
  });
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  const json = upstream.status === 200
    ? decodeRouteResponse(route, bytes, 'native')
    : decodeLotusError(bytes, 'native');
  return { status: upstream.status, json };
}

function indexUnavailable(meaning = 'The node and index do not agree on a current chain snapshot.') {
  return {
    status: 503,
    json: {
      api_version: '1',
      error: { code: 'index_unavailable', meaning },
      snapshot: null,
      coverage: null,
    },
  };
}

function statusMatchesTip(status, tip, height) {
  return status?.ready === true &&
    status.indexed_anchor?.block_id === tip && status.indexed_anchor?.height === height &&
    status.authoritative_anchor?.block_id === tip && status.authoritative_anchor?.height === height &&
    status.coverage?.complete === true && status.coverage.scope === 'canonical_confirmed' &&
    status.coverage.from_height === '0' &&
    status.coverage.through_height === height;
}

async function buildExplorerSnapshot(primary) {
  const [chainInfo, config, statusResponse] = await Promise.all([
    rpcCall(primary, 'getblockchaininfo'),
    rpcCall(primary, 'getchainconfig'),
    fetchExplorer(primary, '/status'),
  ]);
  const { json: status } = statusResponse;
  const binding = status?.binding;
  const hash = /^[0-9a-f]{64}$/;
  if (statusResponse.status !== 200 || !Number.isSafeInteger(chainInfo?.blocks) || chainInfo.blocks < 0 ||
      !hash.test(chainInfo.bestblockhash) || !hash.test(config?.chain?.genesis) ||
      !hash.test(binding?.chain_id) || binding.chain_id !== config.chain.chainid ||
      binding.genesis !== convertNodeHash(config.chain.genesis) || !hash.test(binding.profile_id) ||
      !/^[0-9a-f]{32}$/.test(status.service_epoch) ||
      typeof status.generation !== 'string' || !/^(0|[1-9]\d*)$/.test(status.generation)) return null;

  const heightStr = String(chainInfo.blocks);
  const tipWire = convertNodeHash(chainInfo.bestblockhash);
  if (!statusMatchesTip(status, tipWire, heightStr)) return null;

  const snapshot = {
    chain_id: binding.chain_id,
    genesis: binding.genesis,
    profile_id: binding.profile_id,
    tip: tipWire,
    height: heightStr,
    service_epoch: status.service_epoch,
    generation: status.generation,
  };
  const snapshotToken = `snap-${snapshot.service_epoch}-${snapshot.generation}-${tipWire}`;
  return { chainInfo, snapshot, coverage: status.coverage, snapshotToken };
}

function wrapEnvelope(ctx, data) {
  return {
    api_version: '1',
    snapshot_token: ctx.snapshotToken,
    snapshot: ctx.snapshot,
    coverage: ctx.coverage,
    data,
  };
}

function explorerBlockTransactionCount(count) {
  if (count == null) return String(count);
  if (typeof count !== 'number' && typeof count !== 'string') return null;
  const text = String(count);
  return /^(0|[1-9][0-9]{0,7})$/.test(text) && BigInt(text) <= MAX_BLOCK_TRANSACTIONS ? text : null;
}

function buildExplorerTxOutputRecord(
  tx, blockHashDisplay, blockHeight, txIndex, outIdx, v7 = inspectNativeTransaction(tx.hex),
) {
  const blockIdWire = convertNodeHash(blockHashDisplay);
  const txidWire = convertNodeHash(tx.txid);
  const txhashWire = convertNodeHash(tx.hash);
  const vo = tx.vout?.[outIdx];
  const spkHex = vo?.scriptPubKey?.hex || '';
  let output = v7?.outputs?.[outIdx] ?? inspectNativeOutput(spkHex);
  if (!output) {
    const value = transactionOutputAtoms(tx.hex, v7)?.[outIdx];
    if (value === undefined) throw new Error('The node did not return a decodable transaction output');
    output = {
      flags: '0',
      value: String(value),
      has_token: false,
      token_id: '00'.repeat(32),
      is_burn: false,
      has_state: false,
      state_root: '00'.repeat(32),
      branches: [crypto.createHash('sha256').update(Buffer.from(spkHex, 'hex')).digest('hex')],
      paths: [['0']],
    };
  }

  return {
    txid: txidWire,
    ...output,
    out_idx: String(outIdx),
    creation: {
      block_id: blockIdWire,
      height: String(blockHeight),
      tx_index: String(txIndex),
      txid: txidWire,
      txhash: txhashWire,
    },
    spend: null,
  };
}

async function handleCanonicalExplorerV1(req, urlObj, bodyBuf) {
  const primary = NODES[0];
  const sub = urlObj.pathname.replace(/^\/api\/v1\/explorer/, '');
  const pending = req.method === 'GET' && sub.match(/^\/transactions\/by-id\/([0-9a-f]{64})\/pending$/);
  if (pending && urlObj.search) {
    return {
      status: 400,
      json: { api_version: '1', error: { code: 'invalid_request', meaning: 'Unexpected pending lookup parameters.' } },
    };
  }
  let body;
  if (req.method === 'POST' && (sub === '/branches/outputs' || sub === '/branches/utxos')) {
    try {
      body = encodeBranchQueryRequest(JSON.parse(bodyBuf.toString('utf8')), 'native');
    } catch {
      return {
        status: 400,
        json: {
          api_version: '1',
          error: { code: 'invalid_request', meaning: 'Invalid branch query.' },
          snapshot: null,
          coverage: null,
        },
      };
    }
  }
  if (!pending) {
    try {
      const upstream = await fetchExplorer(primary, sub, urlObj.search, req.method, body);
      if (upstream.status === 200 || upstream.json.error?.meaning) return upstream;
      if (upstream.status !== 404) return indexUnavailable();
    } catch {
      // Some demo routes are served by the workbench when Chronik lacks them.
    }
  }
  if (sub === '/status') return indexUnavailable();

  const ctx = await buildExplorerSnapshot(primary).catch(() => null);
  if (!ctx) return indexUnavailable();
  const response = pending
    ? await handleExplorerPendingTx(primary, pending[1])
    : await handleRpcExplorerFallback(primary, sub, urlObj, ctx);
  const current = await fetchExplorer(primary, '/status').catch(() => null);
  if (current?.status !== 200 || !statusMatchesTip(current.json, ctx.snapshot.tip, ctx.snapshot.height) ||
      current.json.service_epoch !== ctx.snapshot.service_epoch ||
      current.json.generation !== ctx.snapshot.generation) return indexUnavailable();
  return response;
}

async function handleExplorerPendingTx(primary, txid) {
  const selector = convertNodeHash(txid);
  const response = await chronikFetch(primary, `/tx/${selector}`).catch(() => null);
  const txStatus = chronikTransactionStatus(response, selector);
  if (txStatus === 'unconfirmed' || txStatus === 'frozen') {
    return { status: 200, json: { api_version: '1', txid, tx_status: txStatus } };
  }
  if (response?.status === 404 || txStatus === 'confirmed') {
    return {
      status: 404,
      json: { api_version: '1', error: { code: 'not_found', meaning: 'Pending transaction not found.' } },
    };
  }
  return indexUnavailable('Pending transaction lookup unavailable.');
}

async function handleRpcExplorerFallback(primary, sub, urlObj, ctx) {
  try {
  if (sub === '/stats' || sub === '/stats/history' || sub === '/price' || sub === '/price/history') {
    const oraclePath = resolve(__dirname, '../../explorer/dist/oracle.js');
    if (!existsSync(oraclePath)) {
      return {
        status: 503,
        json: {
          api_version: '1',
          error: { code: 'index_unavailable', meaning: 'Explorer oracle module not built (run npm run build in explorer)' },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    const oracle = await import(pathToFileURL(oraclePath).href);
    const tipH = ctx.chainInfo.blocks;
    const isHistory = sub.endsWith('/history');
    const rawWindow = urlObj.searchParams.get('window_blocks');
    const windowBlocks = rawWindow === null ? oracle.DEFAULT_WINDOW_BLOCKS : Number(rawWindow);
    if (!Number.isInteger(windowBlocks) || windowBlocks < 1 || windowBlocks > oracle.MAX_WINDOW_BLOCKS) {
      return {
        status: 400,
        json: {
          api_version: '1',
          error: { code: 'invalid_request', meaning: `window_blocks must be an integer in 1..${oracle.MAX_WINDOW_BLOCKS}` },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    const interval = urlObj.searchParams.get('interval') ?? '1d';
    if (isHistory && interval !== '1h' && interval !== '1d') {
      return {
        status: 400,
        json: {
          api_version: '1',
          error: { code: 'invalid_request', meaning: 'interval must be 1h or 1d' },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    const lookback = isHistory ? Math.min(tipH + 1, oracle.MAX_WINDOW_BLOCKS) : Math.min(tipH + 1, windowBlocks);
    const startH = Math.max(0, tipH - lookback + 1);
    const metrics = [];
    for (let h = startH; h <= tipH; h++) {
      const bhash = await rpcCall(primary, 'getblockhash', [h]);
      const blk = await getBlockWithTransactions(primary, bhash);
      const bits = BigInt('0x' + String(blk.bits || '1d00ffff'));
      const values = transactionOutputAtoms(blk.tx?.[0]?.hex) ?? [];
      const totalSubsidyAtoms = values.reduce((sum, amount) => sum + amount, 0n);
      const minerRewardAtoms = values[0] ?? 0n;
      const burnedAtoms = 0n;
      metrics.push({
        height: BigInt(blk.height),
        time: Number(blk.time),
        bits,
        totalSubsidyAtoms,
        minerRewardAtoms,
        burnedAtoms,
        nonCoinbaseTxCount: Math.max(0, (blk.tx?.length ?? 1) - 1),
      });
    }
    if (sub === '/price') {
      return { status: 200, json: wrapEnvelope(ctx, oracle.computeEnergyPriceSnapshot(metrics, { windowBlocks })) };
    }
    if (sub === '/price/history') {
      const items = oracle.computeEnergyPriceHistory(metrics, { interval });
      return { status: 200, json: wrapEnvelope(ctx, { items: items.slice(-100), next_cursor: null, exhausted: true }) };
    }
    if (sub === '/stats') {
      let mempool = null;
      try {
        const mp = await rpcCall(primary, 'getmempoolinfo');
        mempool = {
          txCount: BigInt(mp.size ?? 0),
          bytes: BigInt(mp.bytes ?? 0),
          minFeePerKbAtoms: BigInt(Math.max(0, Math.round(Number(mp.mempoolminfee ?? 0) * 1_000_000))),
        };
      } catch {
        mempool = null;
      }
      return {
        status: 200,
        json: wrapEnvelope(ctx, oracle.computeNetworkStatsSnapshot(metrics, { windowBlocks, mempool, miningPool: null })),
      };
    }
    const items = oracle.computeNetworkStatsHistory(metrics, { interval });
    return { status: 200, json: wrapEnvelope(ctx, { items: items.slice(-100), next_cursor: null, exhausted: true }) };
  }

  if (sub === '/blocks') {
    const tipH = ctx.chainInfo.blocks;
    const items = [];
    for (let h = tipH; h >= Math.max(0, tipH - 14); h--) {
      const bhash = await rpcCall(primary, 'getblockhash', [h]);
      const hdr = await rpcCall(primary, 'getblockheader', [bhash, true]);
      const txCount = explorerBlockTransactionCount(hdr.nTx);
      if (txCount === null) return indexUnavailable('The node returned an invalid block transaction count.');
      items.push({
        block_id: convertNodeHash(bhash),
        prev_id: hdr.previousblockhash ? convertNodeHash(hdr.previousblockhash) : '00'.repeat(32),
        height: String(hdr.height),
        time: String(hdr.time),
        size: String(hdr.size),
        tx_count: txCount,
        status: 'confirmed',
        confirmations: String(Math.max(1, hdr.confirmations)),
      });
    }
    return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
  }

  let match;
  if ((match = sub.match(/^\/blocks\/(?:(by-height)\/)?([^/]+)$/))) {
    const isByHeight = Boolean(match[1]);
    const param = match[2];
    let bhashDisplay = param;
    if (isByHeight) {
      bhashDisplay = await rpcCall(primary, 'getblockhash', [Number(param)]);
    } else if (/^[0-9a-f]{64}$/i.test(param)) {
      bhashDisplay = convertNodeHash(param);
    }
    const [hdr, hdrHex, indexed] = await Promise.all([
      rpcCall(primary, 'getblockheader', [bhashDisplay, true]),
      rpcCall(primary, 'getblockheader', [bhashDisplay, false]),
      chronikFetch(primary, `/block/${bhashDisplay}`).catch(() => null),
    ]);
    const txCount = explorerBlockTransactionCount(hdr.nTx);
    if (txCount === null) return indexUnavailable('The node returned an invalid block transaction count.');
    const v2Hdr = inspectBlockHeader(hdrHex);
    const totals = inspectBlockTotals(indexed, { blockId: convertNodeHash(bhashDisplay), height: v2Hdr.height });
    const blockIdReply = isByHeight ? convertNodeHash(bhashDisplay) : param;
    return {
      status: 200,
      json: wrapEnvelope(ctx, {
        block_id: blockIdReply,
        prev_id: v2Hdr.prev_id_wire,
        height: v2Hdr.height,
        time: v2Hdr.time,
        size: v2Hdr.size,
        tx_count: txCount,
        status: 'confirmed',
        confirmations: String(Math.max(1, hdr.confirmations)),
        header_wire: hdrHex,
        ...(totals && { totals }),
        header: {
          prev_id: v2Hdr.prev_id_wire,
          bits: v2Hdr.bits_u32,
          time: v2Hdr.time,
          nonce: v2Hdr.nonce,
          version: v2Hdr.version,
          size: v2Hdr.size,
          height: v2Hdr.height,
          tx_root: v2Hdr.tx_root_wire,
          state_root: v2Hdr.state_root_wire,
        },
        body_availability: 'complete',
        finality: 'unknown',
      }),
    };
  }

  if ((match = sub.match(/^\/blocks\/([^/]+)\/transactions$/))) {
    const param = match[1];
    const bhashDisplay = /^[0-9a-f]{64}$/i.test(param) ? convertNodeHash(param) : param;
    const blk = await getBlockWithTransactions(primary, bhashDisplay);
    const items = (blk.tx || []).map((tx, idx) => ({
      txid: convertNodeHash(tx.txid),
      txhash: convertNodeHash(tx.hash),
      location: {
        block_id: param,
        height: String(blk.height),
        tx_index: String(idx),
      },
      status: 'confirmed',
      confirmations: String(Math.max(1, blk.confirmations)),
      input_count: String((tx.vin || []).length),
      output_count: String((tx.vout || []).length),
      wire_size: String(tx.size),
    }));
    return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
  }

  if ((match = sub.match(/^\/transactions\/by-(id|hash)\/([^/]+)$/))) {
    const kind = match[1];
    const param = match[2];
    const txSelector = /^[0-9a-f]{64}$/i.test(param) ? convertNodeHash(param) : param;
    const { rawTx, blk, txIdx } = await resolveTransactionWithGenesisFallback(
      primary,
      txSelector,
      kind,
      ctx.chainInfo.blocks,
    );
    const v7 = rawTx.hex ? inspectNativeTransaction(rawTx.hex) : null;
    const decoded = rawTx.version !== 7 || v7 !== null;
    return {
      status: 200,
      json: wrapEnvelope(ctx, {
        txid: kind === 'id' ? param : convertNodeHash(rawTx.txid),
        txhash: kind === 'hash' ? param : convertNodeHash(rawTx.hash),
        location: {
          block_id: convertNodeHash(rawTx.blockhash),
          height: String(blk.height),
          tx_index: String(txIdx),
        },
        status: 'confirmed',
        confirmations: String(Math.max(1, rawTx.confirmations || 1)),
        input_count: String((rawTx.vin || []).length),
        output_count: String((rawTx.vout || []).length),
        wire_size: String(rawTx.size),
        lock: v7 ? v7.lock : String(rawTx.locktime || 0),
        core_available: decoded,
        witness_available: decoded,
        wire_available: Boolean(rawTx.hex),
        finality: 'unknown',
        accounting: { availability: 'unknown' },
      }),
    };
  }

  if ((match = sub.match(/^\/transactions\/by-id\/([^/]+)\/(inputs|outputs|witnesses|wire)$/))) {
    const param = match[1];
    const sectionName = match[2];
    const txSelector = /^[0-9a-f]{64}$/i.test(param) ? convertNodeHash(param) : param;
    const { rawTx, blk, txIdx } = await resolveTransactionWithGenesisFallback(
      primary,
      txSelector,
      'id',
      ctx.chainInfo.blocks,
    );
    const v7 = rawTx.hex ? inspectNativeTransaction(rawTx.hex) : null;

    if (sectionName !== 'wire' && rawTx.version === 7 && !v7) {
      return indexUnavailable('The workbench could not decode the native transaction.');
    }

    if (sectionName === 'wire') {
      const hexBytes = rawTx.hex || '';
      const totalBytes = hexBytes.length / 2;
      const offset = Number(urlObj.searchParams.get('offset') || '0');
      const reqLen = Number(urlObj.searchParams.get('length') || '32768');
      const sliceHex = hexBytes.slice(offset * 2, (offset + reqLen) * 2);
      const nextOffset = offset + sliceHex.length / 2 < totalBytes ? String(offset + sliceHex.length / 2) : null;
      return {
        status: 200,
        json: wrapEnvelope(ctx, {
          txid: param,
          txhash: convertNodeHash(rawTx.hash),
          total_bytes: String(totalBytes),
          offset: String(offset),
          bytes_hex: sliceHex,
          next_offset: nextOffset,
        }),
      };
    }

    if (sectionName === 'outputs') {
      const items = [];
      for (let i = 0; i < (rawTx.vout || []).length; i++) {
        const rec = buildExplorerTxOutputRecord(rawTx, rawTx.blockhash, blk.height, txIdx, i, v7);
        rec.txid = param;
        rec.creation.txid = param;
        items.push(rec);
      }
      return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
    }

    if (sectionName === 'inputs') {
      if (v7) {
        const items = await Promise.all(
          v7.inputs.map(async (inp) => {
            if (inp.kind === 'spend' || inp.kind === 'expired_spend') {
              const prevTx = await rpcCall(primary, 'getrawtransaction', [inp.prev_txid_display, true]);
              const prevBlk = await rpcCall(primary, 'getblock', [prevTx.blockhash, 1]);
              const prevTxIdx = Math.max(0, (prevBlk.tx || []).indexOf(prevTx.txid));
              const resolvedRec = buildExplorerTxOutputRecord(
                prevTx,
                prevTx.blockhash,
                prevBlk.height,
                prevTxIdx,
                Number(inp.prev_index),
              );
              delete resolvedRec.spend;
              resolvedRec.txid = inp.prev_txid_wire;
              resolvedRec.creation.txid = inp.prev_txid_wire;
              return {
                input_index: inp.input_index,
                flags: inp.kind === 'expired_spend' ? '6' : inp.flags,
                kind: inp.kind,
                prev_txid: inp.prev_txid_wire,
                prev_index: inp.prev_index,
                sequence: inp.sequence,
                path_index: inp.path_index,
                witness_count: inp.witness_count,
                coinbase_data: { present: false, wire_ref: null },
                resolved_coin: { availability: 'complete', output: resolvedRec },
              };
            }
            return {
              input_index: inp.input_index,
              flags: inp.flags,
              kind: inp.kind,
              prev_txid: inp.prev_txid_wire,
              prev_index: inp.prev_index,
              sequence: inp.sequence,
              path_index: null,
              witness_count: inp.witness_count,
              coinbase_data: {
                present: inp.coinbase_data.present,
                wire_ref: inp.coinbase_data.wire_ref,
              },
              resolved_coin: { availability: 'not_applicable' },
            };
          }),
        );
        return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
      }
      // Standard/Coinbase tx fallback
      const items = await Promise.all(
        (rawTx.vin || []).map(async (vin, idx) => {
          const isCoinbase = 'coinbase' in vin || !vin.txid || vin.txid === '00'.repeat(32);
          if (isCoinbase) {
            const cbHex = typeof vin.coinbase === 'string' ? vin.coinbase : '';
            const cbByteLen = Math.floor(cbHex.length / 2);
            const rawHexLower = typeof rawTx.hex === 'string' ? rawTx.hex.toLowerCase() : '';
            const cbPos = cbHex && rawHexLower ? rawHexLower.indexOf(cbHex.toLowerCase()) : -1;
            const cbOffset = cbPos >= 0 && cbPos % 2 === 0 ? cbPos / 2 : 0;
            return {
              input_index: String(idx),
              flags: '2',
              kind: 'coinbase',
              prev_txid: '00'.repeat(32),
              prev_index: String(vin.vout ?? 4294967295),
              sequence: String(vin.sequence ?? 4294967295),
              path_index: null,
              witness_count: '0',
              coinbase_data:
                cbByteLen > 0
                  ? { present: true, wire_ref: { offset: String(cbOffset), length: String(cbByteLen) } }
                  : { present: false, wire_ref: null },
              resolved_coin: { availability: 'not_applicable' },
            };
          }
          const prevTx = await rpcCall(primary, 'getrawtransaction', [vin.txid, true]);
          const prevBlk = await rpcCall(primary, 'getblock', [prevTx.blockhash, 1]);
          const prevTxIdx = Math.max(0, (prevBlk.tx || []).indexOf(prevTx.txid));
          const resolvedRec = buildExplorerTxOutputRecord(
            prevTx,
            prevTx.blockhash,
            prevBlk.height,
            prevTxIdx,
            Number(vin.vout),
          );
          delete resolvedRec.spend;
          return {
            input_index: String(idx),
            flags: '1',
            kind: 'spend',
            prev_txid: resolvedRec.txid,
            prev_index: String(vin.vout),
            sequence: String(vin.sequence ?? 4294967295),
            path_index: '0',
            witness_count: '1',
            coinbase_data: { present: false, wire_ref: null },
            resolved_coin: { availability: 'complete', output: resolvedRec },
          };
        }),
      );
      return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
    }

    if (sectionName === 'witnesses') {
      const inIdx = Number(urlObj.searchParams.get('input_index') || '0');
      const rawVin = rawTx.vin?.[inIdx];
      const isCoinbaseVin = rawVin && ('coinbase' in rawVin || !rawVin.txid || rawVin.txid === '00'.repeat(32));
      const wList = v7?.inputs?.[inIdx]?.witnesses ?? (isCoinbaseVin ? [] : [
        {
          witness_index: '0',
          script: { offset: '0', length: '1' },
          siblings: { count: '0', table_ref: { offset: '1', length: '1' }, inline: [] },
          arguments: { count: '0', table_ref: { offset: '1', length: '1' }, inline: [] },
        },
      ]);
      const items = wList.map((w) => ({
        witness_index: w.witness_index,
        script: w.script,
        siblings: w.siblings,
        arguments: {
          count: w.arguments.count,
          table_ref: w.arguments.table_ref,
          inline: w.arguments.inline,
        },
      }));
      return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
    }
  }

  if ((match = sub.match(/^\/outputs\/([^/]+)\/(\d+)$/))) {
    const param = match[1];
    const outIdx = Number(match[2]);
    const txSelector = /^[0-9a-f]{64}$/i.test(param) ? convertNodeHash(param) : param;
    const { rawTx, blk, txIdx } = await resolveTransactionWithGenesisFallback(
      primary,
      txSelector,
      'id',
      ctx.chainInfo.blocks,
    );
    if (!rawTx.vout || outIdx < 0 || outIdx >= rawTx.vout.length) {
      return {
        status: 404,
        json: {
          api_version: '1',
          error: { code: 'not_in_covered_chain', meaning: `Output ${outIdx} not found` },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    const rec = buildExplorerTxOutputRecord(rawTx, rawTx.blockhash, blk.height, txIdx, outIdx);
    rec.txid = param;
    rec.creation.txid = param;
    return { status: 200, json: wrapEnvelope(ctx, rec) };
  }

  return indexUnavailable();
  } catch (err) {
    if (isRpcNotFoundError(err)) {
      return {
        status: 404,
        json: {
          api_version: '1',
          error: {
            code: 'not_in_covered_chain',
            meaning: err.message || 'Absent from covered canonical history at this observation',
          },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    throw err;
  }
}

// =============================================================================
// HTTP Server
// =============================================================================
async function readRequestBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 262144) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(payload);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    // Serve Workbench UI
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html' || pathname === '/workbench')) {
      const html = await readFile(join(__dirname, 'workbench.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && pathname === '/workbench-watch.mjs') {
      const source = await readFile(join(__dirname, 'workbench-watch.mjs'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(source);
      return;
    }

    const txWatch = /^\/api\/v1\/workbench\/transactions\/([a-f0-9]{64})\/events$/.exec(pathname);
    if (req.method === 'GET' && txWatch) {
      await streamTransactionStatus(req, res, txWatch[1]);
      return;
    }

    // Serve `/api/v1/explorer/*` for canonical explorer compatibility
    if (pathname.startsWith('/api/v1/explorer/')) {
      const bodyBuf = req.method === 'POST' ? await readRequestBody(req) : Buffer.alloc(0);
      const { status, json } = await handleCanonicalExplorerV1(req, urlObj, bodyBuf);
      sendJson(res, status, json);
      return;
    }

    // Workbench API routes
    if (req.method === 'GET' && pathname === '/api/overview') {
      sendJson(res, 200, await handleOverview());
      return;
    }

    let match;
    if (req.method === 'GET' && (match = pathname.match(/^\/api\/block\/([^/]+)$/))) {
      sendJson(res, 200, await handleBlockDetail(decodeURIComponent(match[1])));
      return;
    }

    if (req.method === 'GET' && (match = pathname.match(/^\/api\/tx\/([^/]+)$/))) {
      sendJson(res, 200, await handleTxDetail(decodeURIComponent(match[1])));
      return;
    }

    if (req.method === 'GET' && (match = pathname.match(/^\/api\/utxo\/([^/]+)\/(\d+)$/))) {
      sendJson(res, 200, await handleUtxoDetail(decodeURIComponent(match[1]), match[2]));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/compile') {
      const body = JSON.parse((await readRequestBody(req)).toString('utf8') || '{}');
      sendJson(res, 200, await handleCompile(body));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/send-tx') {
      const body = parseExactJson((await readRequestBody(req)).toString('utf8') || '{}');
      sendJson(res, 200, await handleSendTx(body));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/burst') {
      const body = JSON.parse((await readRequestBody(req)).toString('utf8') || '{}');
      sendJson(res, 200, await handleBatchBurst(body));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/mine') {
      const body = JSON.parse((await readRequestBody(req)).toString('utf8') || '{}');
      sendJson(res, 200, await handleMine(body));
      return;
    }

    sendJson(res, 404, { error: `Unknown route: ${pathname}` });
  } catch (err) {
    if (err.rpcMethod === 'sendtoaddress' && [-3, -5, -6, -8, -26].includes(err.code)) {
      sendJson(res, 422, { ok: false, error: err.message, rpcCode: err.code });
      return;
    }
    if (isRpcNotFoundError(err)) {
      sendJson(res, 404, {
        ok: false,
        error: { code: 'not_found', message: err.message || String(err) },
      });
      return;
    }
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

server.listen(PORT, BIND_HOST, () => {
  const addr = server.address();
  console.log(`Lotus V2 Testnet Explorer & Workbench listening at http://${addr.address}:${addr.port}/`);
});
