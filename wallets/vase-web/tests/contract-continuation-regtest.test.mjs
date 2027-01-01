import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';
import {
  LOTUS_REGTEST,
  decodeLotusTransaction,
  encodeLotusAddress,
  lotusBranchLeaf,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  formatLotusTokenCaip19,
  rpcTxidToWireHex,
  wireTxidToRpcHex,
} from '@givelotus/browser-connect';
import { deriveSlip13Identity } from '@givelotus/browser-connect/wallet';
import { schnorr } from '@noble/curves/secp256k1';
import { lotusHolderWalletProgram } from '../src/lotus-wallet/transfer-rules.js';

const hexToUint8 = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const uint8ToHex = (bytes) => Buffer.from(bytes).toString('hex');

const INDEXED_LIMIT_ORDER_SRC = [
  '../../../tools/lotus-compiler/std/defi/indexed-limit-order.lotus',
  '../../../tools/lotus-compiler/std/tokens/token-output.lotus',
]
  .map((rel) => new URL(rel, import.meta.url))
  .filter((url) => fs.existsSync(url))
  .map((url) => fs.readFileSync(url, 'utf8'))
  .join('');
const INDEXED_LIMIT_ORDER_HAS_QUOTE_RULES = /\bquote_rules\s*:/.test(INDEXED_LIMIT_ORDER_SRC);

function compileIndexedLimitOrder(compileContract, bindings) {
  return compileContract(INDEXED_LIMIT_ORDER_SRC, {
    contract: 'IndexedLimitOrder',
    bindings: {
      IndexedLimitOrder: {
        ...(INDEXED_LIMIT_ORDER_HAS_QUOTE_RULES ? { quote_rules: '00'.repeat(32) } : {}),
        ...bindings,
      },
    },
  });
}

const OPEN_MINT_TOKEN_SRC = `pragma edition "2026.5";
pragma optimizer "v2";
token TestRegtestToken {
  function mint(amount: Amount) {
    require(amount > 0);
  }
}`;

function findLotusdBin() {
  const candidates = [
    process.env.LOTUS_BIN,
    process.env.LOTUS_REGTEST_BIN,
    path.join(os.homedir(), 'lotus-mainnet-reward-node/bin/lotusd'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(
    `lotusd binary not found (checked LOTUS_BIN, LOTUS_REGTEST_BIN, ~/lotus-mainnet-reward-node/bin/lotusd).`,
  );
}

async function startRegtestNode() {
  const lotusd = findLotusdBin();
  const datadir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotus-f1-regtest-'));
  const rpcPort = 19443 + Math.floor(Math.random() * 1000);
  const p2pPort = rpcPort + 1000;
  const proc = spawn(
    lotusd,
    [
      '-regtest',
      `-datadir=${datadir}`,
      `-rpcport=${rpcPort}`,
      `-port=${p2pPort}`,
      '-rpcuser=f1',
      '-rpcpassword=f1',
      '-server=1',
      '-listen=0',
      '-txindex=1',
    ],
    { stdio: 'ignore' },
  );

  async function rpc(method, params = []) {
    const res = await fetch(`http://127.0.0.1:${rpcPort}/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Basic ' + Buffer.from('f1:f1').toString('base64'),
      },
      body: JSON.stringify({ jsonrpc: '1.0', id: 1, method, params }),
    });
    const json = await res.json();
    if (json.error) throw new Error(`RPC ${method}: ${JSON.stringify(json.error)}`);
    return json.result;
  }

  for (let i = 0; i < 80; i++) {
    try {
      await rpc('getblockcount');
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  return {
    rpc,
    async stop() {
      // The node still writes files while it shuts down.
      const ended = new Promise((resolve) => proc.once('exit', resolve));
      if (proc.exitCode === null && proc.signalCode === null && proc.kill('SIGTERM')) await ended;
      fs.rmSync(datadir, { recursive: true, force: true });
    },
  };
}

/** Lightweight RPC-backed indexer adapter for LotusWallet on local regtest lotusd. */
function makeRpcIndexer(rpc) {
  const txOutputsByWireTxid = new Map();
  const utxosByRoot = new Map();
  const spentOutpoints = new Set();

  async function indexBlock(blockHash) {
    const block = await rpc('getblock', [blockHash, 2]);
    for (const tx of block.tx) {
      const decoded = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(tx.hex));
      const ids = lotusTransactionIdentities(LOTUS_REGTEST, decoded);
      const wireTxid = uint8ToHex(ids.txid);
      for (const inp of decoded.inputs) {
        if (inp.kind === 'spend') {
          spentOutpoints.add(`${uint8ToHex(inp.prevTxid)}:${inp.prevIndex}`);
        }
      }
      const outList = decoded.outputs.map((o, outIdx) => ({
        txid: wireTxid,
        outIdx,
        value: o.value,
        ...(o.tokenId ? { tokenId: uint8ToHex(o.tokenId) } : {}),
        ...(o.stateRoot ? { stateRoot: uint8ToHex(o.stateRoot) } : {}),
        ...(o.burn ? { burn: true } : {}),
        branches: o.branches.map(uint8ToHex),
        paths: o.paths.map((p) => [...p]),
        height: block.height,
        coinbase: decoded.inputs.length === 1 && decoded.inputs[0].kind === 'coinbase',
        spent: false,
      }));
      txOutputsByWireTxid.set(wireTxid, outList);
      for (const entry of outList) {
        for (const root of entry.branches) {
          const list = utxosByRoot.get(root) ?? [];
          list.push(entry);
          utxosByRoot.set(root, list);
        }
      }
    }
    // Mark spent entries
    for (const entries of txOutputsByWireTxid.values()) {
      for (const e of entries) {
        if (spentOutpoints.has(`${e.txid}:${e.outIdx}`)) e.spent = true;
      }
    }
    return block;
  }

  return {
    indexBlock,
    async tipHeight() {
      return await rpc('getblockcount');
    },
    async feeRate() {
      return {
        relayAtomsPerKcu: 40_000n,
        floorAtomsPerKcu: 20_000n,
        dustLimitAtoms: 546n,
        height: await rpc('getblockcount'),
      };
    },
    async blockHash(height) {
      return rpcTxidToWireHex(await rpc('getblockhash', [height]));
    },
    async hasHistory(root) {
      return (utxosByRoot.get(root)?.length ?? 0) > 0;
    },
    async listUnspent(root) {
      return (utxosByRoot.get(root) ?? []).filter((u) => !spentOutpoints.has(`${u.txid}:${u.outIdx}`));
    },
    async listOutputs(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async listTransactionOutputs(wireTxid) {
      return txOutputsByWireTxid.get(wireTxid) ?? [];
    },
    async transactionState(wireTxid) {
      return txOutputsByWireTxid.has(wireTxid) ? 'confirmed' : 'unknown';
    },
    async broadcast(rawHex) {
      return await rpc('sendrawtransaction', [rawHex]);
    },
  };
}

test('F1 regtest: mines honest IndexedLimitOrder cancel AND honest partial fill on real lotusd, and a declined cancel that pays someone else sends nothing', async () => {
  const node = await startRegtestNode();
  const server = await startVite();
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const intentMod = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const compilerGenericMod = await server.ssrLoadModule('@givelotus/compiler/generic');
    const { compileContract } = compilerGenericMod;
    const { handleFulfillIntentRequest } = intentMod;

    const indexer = makeRpcIndexer(node.rpc);
    const burnAddr = encodeLotusAddress(LOTUS_REGTEST, 0, new Uint8Array(32).fill(0x99));
    // Mine block 1 so checkpoint exists
    const [h1] = await node.rpc('generatetoaddress', [1, burnAddr]);
    await indexer.indexBlock(h1);
    const checkpoint = { height: 1, hash: rpcTxidToWireHex(h1) };

    const makerSeed = new Uint8Array(64).fill(51);
    const takerSeed = new Uint8Array(64).fill(73);
    const makerWallet = await walletMod.LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: makerSeed,
      checkpoint,
      indexer,
      storeFor: () => walletMod.memoryLotusWalletStore(),
    });
    const takerWallet = await walletMod.LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: takerSeed,
      checkpoint,
      indexer,
      storeFor: () => walletMod.memoryLotusWalletStore(),
    });

    const makerAddr = makerWallet.localReceiveAddress().raw;
    const takerAddr = takerWallet.localReceiveAddress().raw;

    // Fund maker & taker and mature coinbases (100 blocks)
    const makerBlocks = await node.rpc('generatetoaddress', [2, makerAddr]);
    const takerBlocks = await node.rpc('generatetoaddress', [2, takerAddr]);
    const matureBlocks = await node.rpc('generatetoaddress', [100, burnAddr]);
    for (const bh of [...makerBlocks, ...takerBlocks, ...matureBlocks]) {
      await indexer.indexBlock(bh);
    }
    await makerWallet.sync();
    await takerWallet.sync();

    const origin = 'https://padmaswap.example';
    await makerWallet.watchOriginIdentity(origin);
    const identity = deriveSlip13Identity(makerSeed, origin, 0);
    const idPub = identity.pubkey;
    const idSecret = Uint8Array.from(identity.secret);
    identity.dispose();
    const payoutRoot = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
    );
    const originSigner = { pubkey: idPub, sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)) };

    const orderArt = compileIndexedLimitOrder(compileContract, {
      maker: idPub,
      maker_payout: payoutRoot,
      quote_token: '00'.repeat(32),
      price_num: 1n,
      price_den: 1n,
      min_fill: 1000n,
    });
    const orderRoot = orderArt.policy.root.toLowerCase();
    // The user declines a call that pays someone else: the screen named the amount and nothing is sent.
    const decline = (shown) => async (request) => {
      shown.push(request.contractCall);
      return { approved: false };
    };
    const assertDeclined = async (resp, shown, label) => {
      assert.equal(resp.error?.code, 'user_rejected', label);
      assert.equal(shown.length, 1, label);
      assert.equal(shown[0].thirdPartyNativeOutAtoms, 950_000n, label);
      assert.ok(
        shown[0].terms.some((t) => t.label === 'Goes to someone else or to another contract' && t.value === '0.95 XPI'),
        label,
      );
      assert.deepEqual(await node.rpc('getrawmempool'), [], label);
    };

    // --- 1. Create XPI order & mine honest cancel on real lotusd ---
    const fundXpiRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'regtest-f1-fund-xpi',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          outputs: [{ value: '1000000', branches: [orderRoot], paths: [[0]] }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => makerWallet,
        getOriginSigner: async () => originSigner,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(fundXpiRes.result?.txid, `fundXpi failed: ${JSON.stringify(fundXpiRes)}`);
    const [bFundXpi] = await node.rpc('generatetoaddress', [1, burnAddr]);
    const blkFundXpi = await indexer.indexBlock(bFundXpi);
    assert.ok(
      blkFundXpi.tx.some((t) => t.txid === fundXpiRes.result.txid),
      'XPI order creation tx must be mined with exact canonical node RPC txid',
    );
    await makerWallet.sync();

    // A cancel of the live mined order that pays someone else.
    const attackerRoot = uint8ToHex(
      lotusBranchLeaf(
        LOTUS_REGTEST,
        lotusHolderWalletProgram(
          hexToUint8(
            takerWallet.primaryPublicKeyHex.length === 66
              ? takerWallet.primaryPublicKeyHex.slice(2)
              : takerWallet.primaryPublicKeyHex,
          ),
        ),
      ),
    );
    const badCancelShown = [];
    const badCancel = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'regtest-f1-malicious-cancel',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          args: { maker_sig: null },
          contractInputs: [{ prevTxid: fundXpiRes.result.txid, prevIndex: 0 }],
          outputs: [{ value: '950000', branches: [attackerRoot, orderRoot], paths: [[0]] }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => makerWallet,
        getOriginSigner: async () => originSigner,
        approve: decline(badCancelShown),
      },
    );
    await assertDeclined(badCancel, badCancelShown, 'F1 cancel that pays someone else');

    // F5 mined-theft PoC (Variant A2): page sets top-level artifact to an attacker-bound
    // IndexedLimitOrder.cancel (never spent), cancels the user's real order via
    // contractInputs[0].spend.witnesses, and pays 950,000 atoms to [grabArt.policy.root].
    // The user has to see that.
    const disguisedGrabSrc = `pragma edition "2026.2";
contract IndexedLimitOrder<maker: PublicKey> {
  function cancel(maker_sig: Signature) {
    require(checksig(maker_sig, maker));
  }
}`;
    const takerPubX =
      takerWallet.primaryPublicKeyHex.length === 66
        ? takerWallet.primaryPublicKeyHex.slice(2)
        : takerWallet.primaryPublicKeyHex;
    const grabArt = compileContract(disguisedGrabSrc, {
      contract: 'IndexedLimitOrder',
      bindings: { IndexedLimitOrder: { maker: takerPubX } },
    });
    const f5TopLevelStealShown = [];
    const f5TopLevelSteal = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'regtest-f5-top-level-steal',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: grabArt,
          method: 'cancel',
          args: { maker_sig: null },
          contractInputs: [
            {
              prevTxid: fundXpiRes.result.txid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: orderArt, method: 'cancel', args: { maker_sig: null } }],
              },
            },
          ],
          outputs: [{ value: '950000', branches: [grabArt.policy.root], paths: [[0]] }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => makerWallet,
        getOriginSigner: async () => originSigner,
        approve: decline(f5TopLevelStealShown),
      },
    );
    await assertDeclined(f5TopLevelSteal, f5TopLevelStealShown, 'F5 top-level artifact that is never spent');

    // A1 Variant H mined-theft PoC: attacker funds a real keyless Bait coin on regtest, then
    // adds it as a second contract input while cancelling the maker's mined order, routing
    // 950,000 atoms to [orderRoot, baitRoot] with paths [[0], [1]]. The user has to see that.
    const baitSrc = `pragma edition "2026.2";
contract Bait {
  function poke(x: Int) {
    require(x == 7);
  }
}`;
    const baitArt = compileContract(baitSrc, { contract: 'Bait', bindings: { Bait: {} } });
    const baitRoot = baitArt.policy.root.toLowerCase();
    const baitFundRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'regtest-a1-fund-bait',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: baitArt,
          method: 'poke',
          outputs: [{ value: '100000', branches: [baitRoot], paths: [[0]] }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => takerWallet,
        getOriginSigner: async () => originSigner,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(baitFundRes.result?.txid, `baitFundRes failed: ${JSON.stringify(baitFundRes)}`);
    const [bBait] = await node.rpc('generatetoaddress', [1, burnAddr]);
    await indexer.indexBlock(bBait);
    await makerWallet.sync();

    const variantHStealShown = [];
    const variantHSteal = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'regtest-a1-variant-h-steal',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          args: { maker_sig: null },
          contractInputs: [
            { prevTxid: fundXpiRes.result.txid, prevIndex: 0 },
            {
              prevTxid: baitFundRes.result.txid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: baitArt, method: 'poke', args: { x: 7n } }],
              },
            },
          ],
          outputs: [{ value: '950000', branches: [orderRoot, baitRoot], paths: [[0], [1]] }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => makerWallet,
        getOriginSigner: async () => originSigner,
        approve: decline(variantHStealShown),
      },
    );
    await assertDeclined(variantHSteal, variantHStealShown, 'A1 Variant H');

    // Honest cancel returning funds to maker's own HolderWallet payoutRoot MUST mine cleanly!
    const honestCancel = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'regtest-f1-honest-cancel',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          args: { maker_sig: null },
          contractInputs: [{ prevTxid: fundXpiRes.result.txid, prevIndex: 0 }],
          outputs: [{ value: '950000', branches: [payoutRoot], paths: [[0]] }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => makerWallet,
        getOriginSigner: async () => originSigner,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(honestCancel.result?.txid, `honestCancel failed: ${JSON.stringify(honestCancel)}`);
    const [bCancel] = await node.rpc('generatetoaddress', [1, burnAddr]);
    const blkCancel = await indexer.indexBlock(bCancel);
    assert.ok(
      blkCancel.tx.some((t) => t.txid === honestCancel.result.txid),
      'Honest cancel tx must be mined on real lotusd',
    );
    await makerWallet.sync();

    // --- 2. Mint token directly into IndexedLimitOrder & mine honest partial fill (real continuation!) ---
    const tokenMintArt = compileContract(OPEN_MINT_TOKEN_SRC, {
      contract: 'TestRegtestToken',
      bindings: {},
    });
    const tokenId = tokenMintArt.policy.root.toLowerCase();
    const tokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId);

    const fundTokenOrderRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'regtest-f1-fund-token-order',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          mintInputs: [{ artifact: tokenMintArt, method: 'mint', args: {} }],
          outputs: [{ value: '1000000', asset: tokenCaip19, branches: [orderRoot], paths: [[0]] }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => makerWallet,
        getOriginSigner: async () => originSigner,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(
      fundTokenOrderRes.result?.txid,
      `fundTokenOrder failed: ${JSON.stringify(fundTokenOrderRes)}`,
    );
    const [bTokenOrder] = await node.rpc('generatetoaddress', [1, burnAddr]);
    const blkTokenOrder = await indexer.indexBlock(bTokenOrder);
    assert.ok(
      blkTokenOrder.tx.some((t) => t.txid === fundTokenOrderRes.result.txid),
      'Token sell order creation tx must be mined',
    );
    await takerWallet.sync();

    // Honest partial fill by taker: pays 400,000 XPI to maker_payout, continues 600,000 tokens in [orderRoot], takes 400,000 tokens!
    const partialFillRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'regtest-f1-honest-partial-fill',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          args: { fill_amount: '400000', payout_idx: '0', remainder_idx: '1' },
          contractInputs: [{ prevTxid: fundTokenOrderRes.result.txid, prevIndex: 0 }],
          outputs: [
            { value: '400000', branches: [payoutRoot], paths: [[0]] },
            { value: '600000', asset: tokenCaip19, branches: [orderRoot], paths: [[0]] },
            { value: '400000', asset: tokenCaip19, recipient: takerAddr },
          ],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => takerWallet,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(
      partialFillRes.result?.txid,
      `Honest partial fill MUST succeed, got ${JSON.stringify(partialFillRes)}`,
    );
    const [bFill] = await node.rpc('generatetoaddress', [1, burnAddr]);
    const blkFill = await indexer.indexBlock(bFill);
    assert.ok(
      blkFill.tx.some((t) => t.txid === partialFillRes.result.txid),
      'Honest partial fill tx with real continuation must be mined on real lotusd',
    );

    // Double-check returned txid matches consensus wire txid reversed!
    const fillDecoded = decodeLotusTransaction(LOTUS_REGTEST, partialFillRes.result.rawTx);
    const fillWireTxid = uint8ToHex(lotusTransactionIdentities(LOTUS_REGTEST, fillDecoded).txid);
    assert.equal(partialFillRes.result.txid, wireTxidToRpcHex(fillWireTxid));

    idSecret.fill(0);
  } finally {
    await server.close();
    await node.stop();
  }
});
