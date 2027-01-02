import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  LOTUS_REGTEST,
  decodeLotusTransaction,
  encodeLotusTransaction,
  lotusBranchLeaf,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import { deriveSlip13Identity } from '@givelotus/browser-connect/wallet';
import { schnorr } from '@noble/curves/secp256k1';
import { blake3 } from '@noble/hashes/blake3';
import * as transferRules from '../src/lotus-wallet/transfer-rules.js';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  formatLotusTokenCaip19,
} from '@givelotus/browser-connect';
import {
  SESSION_ALLOWANCE_STORAGE_KEY,
  VAULT_SESSION_STORAGE_KEY,
  canAttemptSilentFulfill,
  validateBrowserConnectRequest,
} from '../extension/background.js';

const hexToUint8 = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const uint8ToHex = (bytes) => Buffer.from(bytes).toString('hex');

const STANDARD_TRANSFER_RULES_SOURCE = `pragma edition "2026.2";
pragma optimizer "v1";
contract StandardTransferRules {
  function transfer() {
    for output in tx.outputs {
      if output.token_id == this.coin.token_id {
        require(output.requires_branch(this.root));
        require(!output.exclusive_branch(this.root));
      }
    }
  }
}`;

const TOKEN_LIMIT_ORDER_SOURCE = `pragma edition "2026.5";
contract TokenLimitOrder<
  maker: PublicKey,
  maker_payout: ContractRootHash,
  quote_token: TokenId,
  quote_rules: ContractRootHash,
  price_num: Int,
  price_den: Int,
  min_fill: Amount
> {
  function fill(fill_amount: Amount, payout_idx: Int, remainder_idx: Int) {
    require(price_num > 0 && price_den > 0);
    require(fill_amount > 0 && fill_amount >= min_fill);
    require(fill_amount <= this.coin.value);
    rem = this.coin.value - fill_amount;
    require(rem <= 0 || rem >= min_fill);
    require(payout_idx == 2 * this.input_index);
    require(remainder_idx == 2 * this.input_index + 1);
    require(tx.outputs[payout_idx].token_id == quote_token);
    require(tx.outputs[payout_idx].requires_branch(quote_rules));
    require(tx.outputs[payout_idx].requires_branch(maker_payout));
    require(tx.outputs[payout_idx].branch_count() == 2);
    require(tx.outputs[payout_idx].value * price_den >= fill_amount * price_num);
    if rem > 0 {
      require(tx.outputs[remainder_idx].token_id == this.coin.token_id);
      require(tx.outputs[remainder_idx].value == rem);
      require(tx.outputs[remainder_idx].continues_branch(this.root));
    }
  }
  function cancel(maker_sig: Signature) {
    require(checksig(maker_sig, maker));
  }
}`;

async function withViteModules(fn) {
  const server = await startVite();
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const contractCallMod = await server.ssrLoadModule('/src/contract-call.js');
    const intentMod = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const compilerGenericMod = await server.ssrLoadModule('@givelotus/compiler/generic');
    const compilerVmMod = await server.ssrLoadModule('@givelotus/compiler/vm');
    const compilerStdMod = await server.ssrLoadModule('@givelotus/compiler/std');
    const checkoutMod = await server.ssrLoadModule('/src/CheckoutApproval.vue');
    await fn({
      walletMod,
      networkMod,
      contractCallMod,
      intentMod,
      compilerGenericMod,
      compilerVmMod,
      compilerStdMod,
      CheckoutApproval: checkoutMod.default,
    });
  } finally {
    await server.close();
  }
}

const GOVERNANCE = new Uint8Array(32).fill(77);

/** The transaction that moves a coin of `tokenId` from the std `UpgradableRules` to `newRules`, as governance signed it. */
function upgradeTransaction(rules, tokenId, newRules, { secret = GOVERNANCE, method = 'upgrade_contract' } = {}) {
  const version = Uint8Array.of(1, ...new Uint8Array(15));
  const values = {
    new_rules: hexToUint8(newRules),
    upgrade_version: version,
    gov_sig: schnorr.sign(blake3(Buffer.concat([hexToUint8(tokenId + newRules), version.subarray(0, 8)])), secret, new Uint8Array(32)),
  };
  const { scriptHex, proof, args } = rules.methods.find((m) => m.name === method);
  return encodeLotusTransaction(LOTUS_REGTEST, {
    lock: { kind: 0, value: 0n },
    inputs: [
      {
        kind: 'spend',
        prevTxid: new Uint8Array(32).fill(3),
        prevIndex: 0,
        sequence: 0xffffffff,
        pathIndex: 0,
        witnesses: [{ script: hexToUint8(scriptHex), siblings: proof.map(hexToUint8), arguments: args.map((a) => values[a.name]) }],
      },
    ],
    outputs: [{ value: 7000n, tokenId: hexToUint8(tokenId), branches: [hexToUint8(newRules), new Uint8Array(32).fill(4)], paths: [[0, 1]] }],
  });
}

const upgradableRules = async (secret = GOVERNANCE) =>
  (await import('@givelotus/compiler/std')).compileStandardContract('std/tokens/upgradable-rules', {
    governance: uint8ToHex(schnorr.getPublicKey(secret)),
  }).artifact;

function makeMockIndexer(utxosByRoot, txOutputsByTxid = new Map(), mintRules = new Map(), underRules = new Map()) {
  const broadcasted = [];
  return {
    broadcasted,
    txOutputsByTxid,
    async tipHeight() {
      return 200;
    },
    async feeRate() {
      return { relayAtomsPerKcu: 2_000n, floorAtomsPerKcu: 1_000n, dustLimitAtoms: 546n, height: 200 };
    },
    async blockHash(height) {
      return height === 1 ? '11'.repeat(32) : height.toString(16).padStart(64, '0');
    },
    async hasHistory(root) {
      return (utxosByRoot.get(root)?.length ?? 0) > 0;
    },
    async listUnspent(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async listOutputs(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async listTransactionOutputs(txid) {
      return txOutputsByTxid.get(txid) ?? [];
    },
    async tokenMintRules(tokenId) {
      return mintRules.has(tokenId) ? [mintRules.get(tokenId)] : undefined;
    },
    async *transactionsUnderRules(tokenId, rules) {
      yield* underRules.get(rules) ?? [];
    },
    async transactionState(txid) {
      return txOutputsByTxid.has(txid) ? 'confirmed' : 'unknown';
    },
    async broadcast(rawHex) {
      broadcasted.push(rawHex);
    },
  };
}

async function createFundedWallet(
  { walletMod, networkMod },
  { nativeCoins = [5_000_000n], tokenCoins = [], seedByte = 7, txOutputsByTxid = new Map(), mintRules, underRules } = {},
) {
  const seed = new Uint8Array(64).fill(seedByte);
  const checkpoint = { height: 1, hash: '11'.repeat(32) };
  const utxosByRoot = new Map();
  const indexer = makeMockIndexer(utxosByRoot, txOutputsByTxid, mintRules, underRules);
  const store = walletMod.memoryLotusWalletStore();

  const wallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed,
    checkpoint,
    indexer,
    storeFor: () => store,
  });

  const firstAddr = wallet.localReceiveAddress().raw;
  const firstRoot = networkMod.lotusAddressRoot('regtest', firstAddr);
  utxosByRoot.set(firstRoot, [
    ...nativeCoins.map((value, idx) => ({
      txid: (idx + 1).toString(16).padStart(64, '0'),
      outIdx: 0,
      value,
      height: 10,
      coinbase: false,
    })),
    ...tokenCoins.map((entry, idx) => ({
      txid: (idx + 100).toString(16).padStart(64, '0'),
      outIdx: 0,
      value: entry.value,
      tokenId: entry.tokenId,
      ...(entry.transferRulesRoot ? { transferRulesRoot: entry.transferRulesRoot } : {}),
      height: 10,
      coinbase: false,
    })),
  ]);

  const thirdPartyWallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: new Uint8Array(64).fill(seedByte + 40),
    checkpoint,
    indexer: makeMockIndexer(new Map()),
    storeFor: () => walletMod.memoryLotusWalletStore(),
  });
  const thirdPartyAddr = thirdPartyWallet.localReceiveAddress().raw;
  const thirdPartyRoot = networkMod.lotusAddressRoot('regtest', thirdPartyAddr);

  return {
    wallet,
    seed,
    utxosByRoot,
    indexer,
    firstAddr,
    firstRoot,
    thirdPartyAddr,
    thirdPartyRoot,
    thirdPartyPubKey: thirdPartyWallet.primaryPublicKeyHex,
  };
}

function toVmCoin(c) {
  return {
    flags: (c.tokenId ? 1 : 0) | (c.burn ? 2 : 0) | (c.stateRoot ? 4 : 0),
    value: c.value,
    ...(c.tokenId ? { tokenId: hexToUint8(c.tokenId) } : {}),
    ...(c.stateRoot ? { stateRoot: hexToUint8(c.stateRoot) } : {}),
    branches: c.branches.map(hexToUint8),
    paths: c.paths.map((p) => [...p]),
  };
}

test('3-contract-input AMM-shaped call with HAS_STATE, 2-branch path [0,1], chain coin fetch, VM eval, and net deltas', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, compilerGenericMod, compilerVmMod, CheckoutApproval }) => {
    const { handleFulfillIntentRequest } = intentMod;
    const { compileContract } = compilerGenericMod;
    const { decodeTransaction, evaluateTransaction, stateHash, vmNumber } = compilerVmMod;

    const stdRulesArt = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    const rulesRoot = stdRulesArt.policy.root;
    assert.equal(rulesRoot, walletMod.UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);

    const tokenAId = 'aa'.repeat(32);
    const tokenACaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenAId);

    // Derive acyclic controller -> reserve? Use an authority key or break cycle:
    // Here controller references reserve_root, reserve authorizes on controller coin? Wait:
    // Reserve checks tx.inputs[0].requires_branch(authority_root); let's use a 3rd independent
    // contract root or controller_root passed to reserve and reserve checks input 0 is controller?
    // That would be cyclic if controller embeds reserve_root AND reserve embeds controller_root!
    // Instead (just like settlement-rebuild.md §3 acyclic design!):
    // Seed -> authority_token (tokenId) -> reserve checks authority_token in input 0 -> controller embeds reserve_root & holds authority_token!
    const authTokenId = '77'.repeat(32);
    const acyclicReserveSource = `pragma edition "2026.5";
contract AcyclicReserve<auth_token: TokenId> {
  function release() {
    seen = 0;
    for inp in tx.inputs {
      if inp.is_spend && inp.coin.token_id == auth_token {
        seen += 1;
      }
    }
    require(seen == 1);
  }
}`;
    const reserveArt = compileContract(acyclicReserveSource, {
      contract: 'AcyclicReserve',
      bindings: { AcyclicReserve: { auth_token: authTokenId } },
    });
    const controllerSource = `pragma edition "2026.5";
function amount_to_int(a: Amount): Int {
  return bin2num(num2bin(a, 16));
}
function state_output_tpl(val: Amount, tok: Bytes32, next_state: Bytes32, self_root: Bytes32): Bytes(8192) {
  let hdr: Bytes(8192) = cat(cat(num2bin(41, 1), num2bin(val, 8)), tok);
  let meta: Bytes(8192) = num2bin(282574488338689, 7);
  let idx_and_root: Bytes(8192) = cat(num2bin(0, 2), self_root);
  return cat(cat(hdr, meta), cat(next_state, idx_and_root));
}
contract AcyclicController<
  auth_token: TokenId,
  token_a: TokenId,
  rules_root: ContractRootHash,
  reserve_root: ContractRootHash
> {
  function swap(old_x: Amount, old_y: Amount, dx: Amount, dy: Amount) {
    require(this.input_index == 0);
    require(this.coin.token_id == auth_token);
    require(dx > 0 && dy > 0 && dy < old_y);
    let next_x: Amount = old_x + dx;
    let next_y: Amount = old_y - dy;
    require(next_x * next_y >= old_x * old_y);
    let next_state: Bytes32 = bytes32(state_hash(num2bin(next_x, 16), num2bin(next_y, 16)));
    require(enforce_output(state_output_tpl(this.coin.value, bytes32(auth_token), next_state, bytes32(this.root)), amount_to_int(this.coin.value)));
    require(tx.inputs[1].coin.value == old_x);
    require(tx.inputs[1].requires_branch(reserve_root));
    require(tx.inputs[2].coin.token_id == token_a);
    require(tx.inputs[2].coin.value == old_y);
    require(tx.inputs[2].requires_branch(rules_root));
    require(tx.inputs[2].requires_branch(reserve_root));
    require(tx.outputs[1].value == next_x);
    require(tx.outputs[1].exclusive_branch(reserve_root));
    require(tx.outputs[2].token_id == token_a);
    require(tx.outputs[2].value == next_y);
    require(tx.outputs[2].requires_branch(rules_root));
    require(tx.outputs[2].requires_branch(reserve_root));
  }
}`;
    // Wait: let's check header flags byte for TOKEN_SELF (3) + VALUE_EXACT (1) + STATE_TEMPLATE (1) + PATHS_INHERIT (2):
    // flags byte = value_mode(1) | (token_mode(3) << 2) | (paths_mode(2) << 4) = 1 | 12 | 32 = 45!
    const controllerArt = compileContract(controllerSource, {
      contract: 'AcyclicController',
      bindings: {
        AcyclicController: {
          auth_token: authTokenId,
          token_a: tokenAId,
          rules_root: rulesRoot,
          reserve_root: reserveArt.policy.root,
        },
      },
    });

    const oldX = 1_000_000n;
    const oldY = 2_000n;
    const dx = 250_000n;
    const dy = 400n; // (1_250_000 * 1_600 = 2_000_000_000 >= 1_000_000 * 2_000 = 2_000_000_000)
    const nextStateHex = uint8ToHex(stateHash([vmNumber(oldX + dx, 16), vmNumber(oldY - dy, 16)]));

    const ctrlTxid = 'c1'.repeat(32);
    const resXpiTxid = 'c2'.repeat(32);
    const resTokTxid = 'c3'.repeat(32);

    const ctrlCoin = {
      outIdx: 0,
      value: 1n,
      tokenId: authTokenId,
      branches: [controllerArt.policy.root],
      paths: [[0]],
      spent: false,
    };
    const resXpiCoin = {
      outIdx: 0,
      value: oldX,
      branches: [reserveArt.policy.root],
      paths: [[0]],
      spent: false,
    };
    const resTokCoin = {
      outIdx: 1,
      value: oldY,
      tokenId: tokenAId,
      branches: [rulesRoot, reserveArt.policy.root],
      paths: [[0, 1]],
      spent: false,
    };

    const txOutputsByTxid = new Map([
      [ctrlTxid, [ctrlCoin]],
      [resXpiTxid, [resXpiCoin]],
      [resTokTxid, [resTokCoin]],
    ]);

    const ctx = await createFundedWallet(
      { walletMod, networkMod },
      { nativeCoins: [2_000_000n], txOutputsByTxid },
    );

    let capturedApproval = null;
    const resp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'amm-3-input-swap',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: controllerArt,
          method: 'swap',
          // Omit `coin` on input 0 & 1 and pass a DELIBERATELY WRONG page `coin` on input 2
          // to prove the wallet fetches EVERY coin from Chronik and ignores the page copy!
          contractInputs: [
            {
              prevTxid: ctrlTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: controllerArt, method: 'swap', args: { old_x: oldX, old_y: oldY, dx, dy } }],
              },
            },
            {
              prevTxid: resXpiTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: reserveArt, method: 'release', args: {} }],
              },
            },
            {
              prevTxid: resTokTxid,
              prevIndex: 1,
              coin: { value: '99999999', branches: ['ff'.repeat(32)], paths: [[0]], asset: tokenACaip19 },
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRulesArt, method: 'transfer', args: {} },
                  { artifact: reserveArt, method: 'release', args: {} },
                ],
              },
            },
          ],
          outputs: [
            {
              value: 1n,
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, authTokenId),
              branches: [controllerArt.policy.root],
              paths: [[0]],
              stateRoot: nextStateHex,
            },
            {
              value: oldX + dx,
              branches: [reserveArt.policy.root],
              paths: [[0]],
            },
            {
              value: oldY - dy,
              asset: tokenACaip19,
              branches: [rulesRoot, reserveArt.policy.root],
              paths: [[0, 1]],
            },
            {
              value: dy,
              asset: tokenACaip19,
              recipient: ctx.firstAddr,
            },
          ],
          maxFeeAtoms: 50_000n,
        },
      },
      { verifiedOrigin: 'https://exchange.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async (payload) => {
          capturedApproval = payload;
          return { approved: true };
        },
      },
    );

    assert.ok(resp.result, `Expected 3-input AMM swap success, got ${JSON.stringify(resp.error)}`);
    assert.equal(ctx.indexer.broadcasted.length, 1);
    assert.equal(capturedApproval.contractCall.contractInputCount, 3);
    assert.equal(capturedApproval.contractCall.vmVerified, true);
    assert.equal(capturedApproval.contractCall.xpiDeltaAtoms, -(dx + capturedApproval.contractCall.feeAtoms));
    assert.deepEqual(capturedApproval.contractCall.tokenDeltas, [{ tokenId: tokenAId, deltaAtoms: dy }]);

    // Verify wire structure: 4 inputs (3 contract + 1 wallet XPI), 5 outputs (3 pool + taker token + wallet XPI change)
    const decoded = decodeLotusTransaction(LOTUS_REGTEST, resp.result.rawTx);
    assert.equal(decoded.inputs.length, 4);
    assert.equal(decoded.inputs[2].witnesses.length, 2, 'input 2 spends 2-branch path [0,1]');
    assert.equal(decoded.outputs.length, 5);
    assert.equal(uint8ToHex(decoded.outputs[0].stateRoot), nextStateHex);
    // Output 3 (taker payout) MUST follow token-output rule [rulesRoot, firstRoot] / [[0, 1]]!
    assert.deepEqual(decoded.outputs[3].branches.map(uint8ToHex), [rulesRoot, ctx.firstRoot]);
    assert.deepEqual(decoded.outputs[3].paths, [[0, 1]]);
    assert.equal(decoded.outputs[3].value, dy);

    // Verify full transaction in compiler VM (`evaluateTransaction` across ALL 4 inputs + C12a checkDeferred)!
    const vmEval = evaluateTransaction(
      decodeTransaction(resp.result.rawTx),
      hexToUint8(ctx.wallet.chainId),
      [
        toVmCoin(ctrlCoin),
        toVmCoin(resXpiCoin),
        toVmCoin(resTokCoin),
        toVmCoin({ value: 2_000_000n, branches: [ctx.firstRoot], paths: [[0]] }),
      ],
    );
    assert.equal(vmEval.success, true);

    // Verify CheckoutApproval.vue renders exact net XPI and token deltas!
    const html = await renderToString(
      createSSRApp(CheckoutApproval, {
        kind: 'contractCall',
        origin: 'https://exchange.lotus.net',
        amountAtoms: capturedApproval.amountAtoms,
        feeAtoms: capturedApproval.feeAtoms,
        contractCall: capturedApproval.contractCall,
      }),
    );
    assert.match(html, /Your XPI change/);
    assert.match(html, /\+400 units/);
    assert.match(html, /Buy 400 units of/);
  });
});

test('Token-funded limit-order fill uses wallet ruled token coin, builds token change by token-output rule, and verifies in VM', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, compilerGenericMod, compilerVmMod, CheckoutApproval }) => {
    const { handleFulfillIntentRequest } = intentMod;
    const { compileContract } = compilerGenericMod;
    const { decodeTransaction, evaluateTransaction } = compilerVmMod;

    const stdRulesArt = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    const rulesRoot = stdRulesArt.policy.root;
    const quoteTokenId = 'bb'.repeat(32);
    const quoteTokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, quoteTokenId);

    const ctx = await createFundedWallet(
      { walletMod, networkMod },
      {
        nativeCoins: [1_000_000n],
        tokenCoins: [{ tokenId: quoteTokenId, value: 1_000n, transferRulesRoot: rulesRoot }],
      },
    );

    const orderArt = compileContract(TOKEN_LIMIT_ORDER_SOURCE, {
      contract: 'TokenLimitOrder',
      bindings: {
        TokenLimitOrder: {
          maker: ctx.thirdPartyPubKey,
          maker_payout: ctx.thirdPartyRoot,
          quote_token: quoteTokenId,
          quote_rules: rulesRoot,
          price_num: 4n,
          price_den: 1000n,
          min_fill: 50_000n,
        },
      },
    });

    const orderTxid = 'd1'.repeat(32);
    const orderCoin = {
      outIdx: 0,
      value: 200_000n,
      branches: [orderArt.policy.root],
      paths: [[0]],
      spent: false,
    };
    ctx.indexer.txOutputsByTxid.set(orderTxid, [orderCoin]);

    const fillAmount = 100_000n;
    const makerTokenPay = 400n; // 400 * 1000 >= 100_000 * 4
    const remainderXpi = 100_000n;

    let capturedApproval = null;
    const resp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'limit-order-token-fill',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: orderTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [
                  {
                    artifact: orderArt,
                    method: 'fill',
                    args: { fill_amount: fillAmount, payout_idx: 0n, remainder_idx: 1n },
                  },
                ],
              },
            },
          ],
          outputs: [
            // Output 0 (2*0): Maker payout in ruled quote token (token-output rule applied automatically!)
            { value: makerTokenPay, asset: quoteTokenCaip19, recipient: ctx.thirdPartyAddr },
            // Output 1 (2*0+1): Order remainder
            { value: remainderXpi, branches: [orderArt.policy.root], paths: [[0]] },
            // Output 2: Taker receives filled XPI
            { value: fillAmount, recipient: ctx.firstAddr },
          ],
          maxFeeAtoms: 50_000n,
        },
      },
      { verifiedOrigin: 'https://exchange.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async (payload) => {
          capturedApproval = payload;
          return { approved: true };
        },
      },
    );

    assert.ok(resp.result, `Expected token-funded limit-order fill success, got ${JSON.stringify(resp.error)}`);
    const s = capturedApproval.contractCall;
    assert.equal(s.mode, 'cofund');
    assert.equal(s.xpiDeltaAtoms, fillAmount - s.feeAtoms);
    assert.deepEqual(s.tokenDeltas, [{ tokenId: quoteTokenId, deltaAtoms: -makerTokenPay }]);

    const decoded = decodeLotusTransaction(LOTUS_REGTEST, resp.result.rawTx);
    assert.equal(decoded.inputs.length, 3, '1 order input + 1 wallet token input + 1 wallet XPI fee input');
    assert.equal(decoded.inputs[1].witnesses.length, 2, 'wallet ruled token input carries StandardTransferRules + keyhash witnesses');
    assert.equal(decoded.outputs.length, 5, 'maker token + order remainder + taker XPI + token change + XPI change');
    // Output 0 (maker payout): [rulesRoot, thirdPartyRoot] / [[0, 1]]
    assert.deepEqual(decoded.outputs[0].branches.map(uint8ToHex), [rulesRoot, ctx.thirdPartyRoot]);
    assert.deepEqual(decoded.outputs[0].paths, [[0, 1]]);
    assert.equal(decoded.outputs[0].value, makerTokenPay);
    // Output 3 (wallet token change): [rulesRoot, changeRoot] / [[0, 1]] with 600n change!
    assert.equal(decoded.outputs[3].value, 600n);
    assert.equal(uint8ToHex(decoded.outputs[3].tokenId), quoteTokenId);
    assert.equal(uint8ToHex(decoded.outputs[3].branches[0]), rulesRoot);
    assert.deepEqual(decoded.outputs[3].paths, [[0, 1]]);

    // Full VM verification across ALL 3 inputs (order + wallet ruled token + wallet XPI)!
    const vmEval = evaluateTransaction(
      decodeTransaction(resp.result.rawTx),
      hexToUint8(ctx.wallet.chainId),
      [
        toVmCoin(orderCoin),
        toVmCoin({ value: 1_000n, tokenId: quoteTokenId, branches: [rulesRoot, ctx.firstRoot], paths: [[0, 1]] }),
        toVmCoin({ value: 1_000_000n, branches: [ctx.firstRoot], paths: [[0]] }),
      ],
    );
    assert.equal(vmEval.success, true);

    const html = await renderToString(
      createSSRApp(CheckoutApproval, {
        kind: 'contractCall',
        origin: 'https://exchange.lotus.net',
        amountAtoms: capturedApproval.amountAtoms,
        feeAtoms: capturedApproval.feeAtoms,
        contractCall: s,
      }),
    );
    assert.match(html, /-400 units/);
    assert.match(html, /Sell 400 units of/);
  });
});

test('Refuses VM failures, tampered/missing chain coins, third-party overpayments, and tradePreview lies BEFORE prompting', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, compilerGenericMod }) => {
    const { handleFulfillIntentRequest } = intentMod;
    const { compileContract } = compilerGenericMod;

    const stdRulesArt = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    const rulesRoot = stdRulesArt.policy.root;
    const quoteTokenId = 'cc'.repeat(32);
    const quoteTokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, quoteTokenId);

    const ctx = await createFundedWallet(
      { walletMod, networkMod },
      {
        nativeCoins: [2_000_000n],
        tokenCoins: [{ tokenId: quoteTokenId, value: 1_000n, transferRulesRoot: rulesRoot }],
      },
    );

    const orderArt = compileContract(TOKEN_LIMIT_ORDER_SOURCE, {
      contract: 'TokenLimitOrder',
      bindings: {
        TokenLimitOrder: {
          maker: ctx.thirdPartyPubKey,
          maker_payout: ctx.thirdPartyRoot,
          quote_token: quoteTokenId,
          quote_rules: rulesRoot,
          price_num: 4n,
          price_den: 1000n,
          min_fill: 50_000n,
        },
      },
    });

    const orderTxid = 'e1'.repeat(32);
    const chainOrderCoin = {
      outIdx: 0,
      value: 200_000n,
      branches: [orderArt.policy.root],
      paths: [[0]],
      spent: false,
    };
    ctx.indexer.txOutputsByTxid.set(orderTxid, [chainOrderCoin]);

    const neverApprove = async () => {
      throw new Error('Wallet must refuse before prompting user');
    };

    // 1. VM failure (fill below price: 399 tokens < 400 required) -> refused BEFORE approval
    const badPriceResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'reject-vm-fail',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: orderTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: orderArt, method: 'fill', args: { fill_amount: 100_000n, payout_idx: 0n, remainder_idx: 1n } }],
              },
            },
          ],
          outputs: [
            { value: 399n, asset: quoteTokenCaip19, recipient: ctx.thirdPartyAddr },
            { value: 100_000n, branches: [orderArt.policy.root], paths: [[0]] },
            { value: 100_000n, recipient: ctx.firstAddr },
          ],
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      { expectedCaip2: LOTUS_REGTEST_CAIP2, getWallet: async () => ctx.wallet, approve: neverApprove },
    );
    assert.equal(badPriceResp.error?.code, 'invalid_request');
    assert.match(badPriceResp.error?.message ?? '', /VM execution failed/i);

    // 2. Page-supplied coin claims value 500_000n (differs from chain's 200_000n) and requests fill 300_000n ->
    //    wallet ignores page copy, fetches chain's 200_000n, and VM refuses (fill_amount <= this.coin.value fails)!
    const spoofedCoinResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'reject-spoofed-coin',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: orderTxid,
              prevIndex: 0,
              coin: { value: '500000', branches: [orderArt.policy.root], paths: [[0]] },
              spend: {
                path: [0],
                witnesses: [{ artifact: orderArt, method: 'fill', args: { fill_amount: 300_000n, payout_idx: 0n, remainder_idx: 1n } }],
              },
            },
          ],
          outputs: [
            { value: 1200n, asset: quoteTokenCaip19, recipient: ctx.thirdPartyAddr },
            { value: 200_000n, branches: [orderArt.policy.root], paths: [[0]] },
            { value: 300_000n, recipient: ctx.firstAddr },
          ],
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      { expectedCaip2: LOTUS_REGTEST_CAIP2, getWallet: async () => ctx.wallet, approve: neverApprove },
    );
    assert.equal(spoofedCoinResp.error?.code, 'invalid_request');

    // 3. Missing / spent coin on chain even when page supplies `coin` -> refused BEFORE approval
    const missingCoinResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'reject-missing-coin',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: 'ee'.repeat(32),
              prevIndex: 0,
              coin: { value: '200000', branches: [orderArt.policy.root], paths: [[0]] },
              spend: {
                path: [0],
                witnesses: [{ artifact: orderArt, method: 'fill', args: { fill_amount: 100_000n, payout_idx: 0n, remainder_idx: 1n } }],
              },
            },
          ],
          outputs: [
            { value: 400n, asset: quoteTokenCaip19, recipient: ctx.thirdPartyAddr },
            { value: 100_000n, branches: [orderArt.policy.root], paths: [[0]] },
            { value: 100_000n, recipient: ctx.firstAddr },
          ],
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      { expectedCaip2: LOTUS_REGTEST_CAIP2, getWallet: async () => ctx.wallet, approve: neverApprove },
    );
    assert.equal(missingCoinResp.error?.code, 'invalid_request');
    assert.match(missingCoinResp.error?.message ?? '', /not found on chain/i);

    // 4. Third-party XPI skim: attacker redirects 40_000n XPI from the filled order coin to third party,
    //    while taker still sees positive net XPI (+60_000 - fee) -> refused BEFORE approval!
    const thirdPartySkimResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'reject-third-party-skim',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: orderTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: orderArt, method: 'fill', args: { fill_amount: 100_000n, payout_idx: 0n, remainder_idx: 1n } }],
              },
            },
          ],
          outputs: [
            { value: 400n, asset: quoteTokenCaip19, recipient: ctx.thirdPartyAddr },
            { value: 100_000n, branches: [orderArt.policy.root], paths: [[0]] },
            { value: 60_000n, recipient: ctx.firstAddr },
            { value: 40_000n, recipient: ctx.thirdPartyAddr },
          ],
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      { expectedCaip2: LOTUS_REGTEST_CAIP2, getWallet: async () => ctx.wallet, approve: neverApprove },
    );
    assert.equal(thirdPartySkimResp.error?.code, 'invalid_request');
    assert.match(thirdPartySkimResp.error?.message ?? '', /pay a third party.*exceeds the shown net/i);

    // 5. Shared escape-path hijack output (`[attacker, wallet]` with `paths: [[0], [1]]`) -> NOT wallet-owned -> refused!
    const hijackPathResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'reject-hijack-path',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: orderTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: orderArt, method: 'fill', args: { fill_amount: 100_000n, payout_idx: 0n, remainder_idx: 1n } }],
              },
            },
          ],
          outputs: [
            { value: 400n, asset: quoteTokenCaip19, recipient: ctx.thirdPartyAddr },
            { value: 100_000n, branches: [orderArt.policy.root], paths: [[0]] },
            { value: 100_000n, branches: [ctx.thirdPartyRoot, ctx.firstRoot], paths: [[0], [1]] },
          ],
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      { expectedCaip2: LOTUS_REGTEST_CAIP2, getWallet: async () => ctx.wallet, approve: neverApprove },
    );
    assert.equal(hijackPathResp.error?.code, 'invalid_request');
    assert.match(hijackPathResp.error?.message ?? '', /pay a third party.*exceeds the shown net/i);

    // 6. tradePreview lie: preview claims payAmountAtoms 200 tokens, actual tx pays 400 tokens -> refused!
    const previewLieResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'reject-preview-lie',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: orderTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: orderArt, method: 'fill', args: { fill_amount: 100_000n, payout_idx: 0n, remainder_idx: 1n } }],
              },
            },
          ],
          outputs: [
            { value: 400n, asset: quoteTokenCaip19, recipient: ctx.thirdPartyAddr },
            { value: 100_000n, branches: [orderArt.policy.root], paths: [[0]] },
            { value: 100_000n, recipient: ctx.firstAddr },
          ],
          tradePreview: {
            kind: 'swap',
            payAsset: quoteTokenCaip19,
            payAmountAtoms: '200',
            payDisplay: '200 TOK',
            receiveAsset: 'XPI',
            receiveAmountAtoms: '100000',
            receiveMinAtoms: '100000',
            receiveDisplay: '0.1 XPI',
            slippageBps: 50,
            poolFeeBps: 0,
            routeLabel: 'Limit Book',
          },
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      { expectedCaip2: LOTUS_REGTEST_CAIP2, getWallet: async () => ctx.wallet, approve: neverApprove },
    );
    assert.equal(previewLieResp.error?.code, 'invalid_request');
    assert.match(previewLieResp.error?.message ?? '', /exceeds preview pay amount/i);

    // 7. Unauthorized HAS_STATE output (stateRoot set without ENFORCEOUTPUT) -> refused by C12a checkDeferred!
    const badStateResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'reject-unauth-state',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: orderTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: orderArt, method: 'fill', args: { fill_amount: 100_000n, payout_idx: 0n, remainder_idx: 1n } }],
              },
            },
          ],
          outputs: [
            { value: 400n, asset: quoteTokenCaip19, recipient: ctx.thirdPartyAddr },
            { value: 100_000n, branches: [orderArt.policy.root], paths: [[0]], stateRoot: '99'.repeat(32) },
            { value: 100_000n, recipient: ctx.firstAddr },
          ],
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      { expectedCaip2: LOTUS_REGTEST_CAIP2, getWallet: async () => ctx.wallet, approve: neverApprove },
    );
    assert.equal(badStateResp.error?.code, 'invalid_request');
    assert.match(badStateResp.error?.message ?? '', /state-output-unauthorized/i);
  });
});

test('Extension background validates per-input spend and scopes silent allowance to every witness', () => {
  const now = 1_700_000_000_000;
  const artA = {
    schema: 'lotus/contract-artifact/2',
    contract: 'Controller',
    constructor: [],
    methods: [{ name: 'swap' }],
    policy: { root: 'a1'.repeat(32) },
  };
  const artB = {
    schema: 'lotus/contract-artifact/2',
    contract: 'Reserve',
    constructor: [],
    methods: [{ name: 'release' }],
    policy: { root: 'b2'.repeat(32) },
  };
  const req = {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'ext-multi-1',
    method: 'wallet_fulfillIntent',
    caip2: LOTUS_REGTEST_CAIP2,
    intent: {
      kind: 'contractCall',
      artifact: artA,
      method: 'swap',
      contractInputs: [
        {
          prevTxid: '01'.repeat(32),
          prevIndex: 0,
          spend: { path: [0], witnesses: [{ artifact: artA, method: 'swap', args: { dx: 100n } }] },
        },
        {
          prevTxid: '02'.repeat(32),
          prevIndex: 0,
          spend: { path: [0], witnesses: [{ artifact: artB, method: 'release', args: {} }] },
        },
      ],
      outputs: [{ value: '1000', branches: ['a1'.repeat(32)] }],
      maxFeeAtoms: '5000',
    },
  };

  const validated = validateBrowserConnectRequest(req, now);
  assert.equal(validated.intent.contractInputs.length, 2);
  assert.equal(validated.intent.contractInputs[1].spend.witnesses[0].method, 'release');

  const sessionData = (allowedBranchRoots, allowedMethods) => ({
    [VAULT_SESSION_STORAGE_KEY]: {
      version: 1,
      seedHex: 'aa'.repeat(32),
      checkpoint: '11'.repeat(32),
      expiresAt: now + 60_000,
    },
    [SESSION_ALLOWANCE_STORAGE_KEY]: {
      'https://dex.lotus.net': {
        origin: 'https://dex.lotus.net',
        caip2: LOTUS_REGTEST_CAIP2,
        expiresAt: now + 60_000,
        maxPerTxAtoms: '100000',
        maxTotalAtoms: '500000',
        spentTotalAtoms: '0',
        allowedKinds: ['contractCall'],
        allowedBranchRoots,
        allowedMethods,
      },
    },
  });

  // Missing artB root -> silent denied
  assert.equal(
    canAttemptSilentFulfill(req, 'https://dex.lotus.net', sessionData(['a1'.repeat(32)], ['swap', 'release']), now),
    false,
  );
  // Missing 'release' method -> silent denied
  assert.equal(
    canAttemptSilentFulfill(req, 'https://dex.lotus.net', sessionData(['a1'.repeat(32), 'b2'.repeat(32)], ['swap']), now),
    false,
  );
  // Both roots and both methods allowed -> silent allowed
  assert.equal(
    canAttemptSilentFulfill(req, 'https://dex.lotus.net', sessionData(['a1'.repeat(32), 'b2'.repeat(32)], ['swap', 'release']), now),
    true,
  );
  // Token output present -> silent denied
  const reqWithToken = structuredClone(req);
  reqWithToken.intent.outputs.push({
    value: '50',
    asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, 'dd'.repeat(32)),
    branches: ['a1'.repeat(32)],
  });
  assert.equal(
    canAttemptSilentFulfill(reqWithToken, 'https://dex.lotus.net', sessionData(['a1'.repeat(32), 'b2'.repeat(32)], ['swap', 'release']), now),
    false,
  );
});

test('SLIP-13 origin identity key signs LimitOrder.cancel, HolderWallet payout shows in balance and is spendable', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
    } = mods;
    const origin = 'https://padmaswap.example';
    const txOutputsByTxid = new Map();
    const ctx = await createFundedWallet(mods, {
      nativeCoins: [1_000_000n],
      seedByte: 19,
      txOutputsByTxid,
    });

    // Derive the exact per-origin SLIP-13 identity key Vase uses for wallet_authenticate.
    const identity = deriveSlip13Identity(ctx.seed, origin, 0);
    const identityPubHex = identity.pubkey;
    const identitySecret = Uint8Array.from(identity.secret);
    identity.dispose();

    assert.notEqual(
      identityPubHex,
      ctx.wallet.primaryPublicKeyHex.toLowerCase(),
      'SLIP-13 identity key must be distinct from the HD receive key',
    );

    // Compile PadmaSwap Profile A HolderWallet<owner> and verify exact root parity.
    const HOLDER_WALLET_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
contract HolderWallet<owner: PublicKey> {
  function spend(signature: Signature) {
    require(checksig(signature, owner));
  }
}`;
    const holderArt = compileContract(HOLDER_WALLET_SOURCE, {
      contract: 'HolderWallet',
      bindings: { HolderWallet: { owner: identityPubHex } },
    });
    const expectedHolderProgram = transferRules.lotusHolderWalletProgram(hexToUint8(identityPubHex));
    const expectedHolderRoot = uint8ToHex(lotusBranchLeaf(LOTUS_REGTEST, expectedHolderProgram));
    assert.equal(holderArt.policy.root, expectedHolderRoot, 'HolderWallet compiled root must match lotusHolderWalletProgram');

    // Compile LimitOrder bound to the SLIP-13 identity key and its HolderWallet payout.
    const orderArt = compileContract(TOKEN_LIMIT_ORDER_SOURCE, {
      contract: 'TokenLimitOrder',
      bindings: {
        TokenLimitOrder: {
          maker: identityPubHex,
          maker_payout: holderArt.policy.root,
          quote_token: '22'.repeat(32),
          quote_rules: '33'.repeat(32),
          price_num: 4n,
          price_den: 1000n,
          min_fill: 50_000n,
        },
      },
    });

    const originSigner = {
      pubkey: identityPubHex,
      sign(digestBytes) {
        return schnorr.sign(digestBytes, identitySecret, new Uint8Array(32));
      },
    };

    // 1. Fund LimitOrder (700_000 XPI) from Vase via contractCall fund mode.
    const fundResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'id-limit-order-fund',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          outputs: [{ value: '700000', branches: [orderArt.policy.root], paths: [[0]] }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        getOriginSigner: async () => originSigner,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(fundResp.result?.txid, `Expected LimitOrder fund success, got ${JSON.stringify(fundResp)}`);
    const fundTxid = fundResp.result.txid;
    const fundDigestTxid = mods.networkMod.rpcTxid(fundTxid);
    const fundRaw = ctx.indexer.broadcasted.at(-1);
    assert.ok(fundRaw, 'LimitOrder fund tx must have been broadcast');
    const fundDecoded = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(fundRaw));
    const changeAfterFund = fundDecoded.outputs[1];
    assert.ok(changeAfterFund && changeAfterFund.value < 300_000n, 'HD change must be < 300k');

    // Mine the funding tx in the mock indexer (registering order coin and wallet HD change under internal digest txid).
    ctx.utxosByRoot.set(ctx.firstRoot, []);
    ctx.utxosByRoot.set(uint8ToHex(changeAfterFund.branches[0]), [
      { txid: fundDigestTxid, outIdx: 1, value: changeAfterFund.value, height: 101, coinbase: false },
    ]);
    txOutputsByTxid.set(fundDigestTxid, [
      { outIdx: 0, value: 700_000n, branches: [orderArt.policy.root], paths: [[0]], spent: false },
      { outIdx: 1, value: changeAfterFund.value, branches: [uint8ToHex(changeAfterFund.branches[0])], paths: [[0]], spent: false },
    ]);

    // 2. Cancel the LimitOrder bound to identityPubHex, paying 700_000 XPI to HolderWallet<identityPubHex>.
    let cancelApproval = null;
    const cancelResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'id-limit-order-cancel',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          contractInputs: [
            {
              prevTxid: fundTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [
                  {
                    artifact: orderArt,
                    method: 'cancel',
                    args: { maker_sig: null },
                  },
                ],
              },
            },
          ],
          outputs: [
            { value: '700000', branches: [holderArt.policy.root], paths: [[0]] },
          ],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        getOriginSigner: async () => originSigner,
        approve: async (payload) => {
          cancelApproval = payload;
          return { approved: true };
        },
      },
    );
    assert.ok(cancelResp.result?.txid, `Expected LimitOrder cancel success, got ${JSON.stringify(cancelResp)}`);
    assert.ok(cancelApproval?.contractCall?.vmVerified, 'Cancel must pass VM verification with SLIP-13 key');
    // HolderWallet payout is wallet-owned: net XPI change is +700_000 - fee (positive!), NOT third-party!
    assert.equal(
      cancelApproval.contractCall.xpiDeltaAtoms,
      700_000n - cancelApproval.contractCall.feeAtoms,
      'HolderWallet payout must be counted as wallet-owned net gain',
    );

    const cancelTxid = cancelResp.result.txid;
    const cancelDigestTxid = mods.networkMod.rpcTxid(cancelTxid);
    const cancelRaw = ctx.indexer.broadcasted.at(-1);
    assert.ok(cancelRaw, 'LimitOrder cancel tx must have been broadcast');
    const cancelDecoded = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(cancelRaw));
    const changeAfterCancel = cancelDecoded.outputs[1];

    // Mine the cancel tx: HolderWallet receives 700_000 XPI; HD change holds < 300_000 XPI.
    ctx.utxosByRoot.set(uint8ToHex(changeAfterFund.branches[0]), []);
    if (changeAfterCancel) {
      ctx.utxosByRoot.set(uint8ToHex(changeAfterCancel.branches[0]), [
        { txid: cancelDigestTxid, outIdx: 1, value: changeAfterCancel.value, height: 102, coinbase: false },
      ]);
    }
    ctx.utxosByRoot.set(holderArt.policy.root, [
      { txid: cancelDigestTxid, outIdx: 0, value: 700_000n, height: 102, coinbase: false },
    ]);
    txOutputsByTxid.set(cancelDigestTxid, [
      { outIdx: 0, value: 700_000n, branches: [holderArt.policy.root], paths: [[0]], spent: false },
      ...(changeAfterCancel
        ? [{ outIdx: 1, value: changeAfterCancel.value, branches: [uint8ToHex(changeAfterCancel.branches[0])], paths: [[0]], spent: false }]
        : []),
    ]);

    // 3. Verify HolderWallet root is watched, owned, and included in balance!
    assert.equal(ctx.wallet.ownsBranchRoot(holderArt.policy.root), true);
    assert.ok(ctx.wallet.chronikWatchTargets().branchRoots.includes(holderArt.policy.root));
    const bal = await ctx.wallet.balance();
    const expectedTotal = 700_000n + (changeAfterCancel?.value ?? 0n);
    assert.equal(bal.confirmed, expectedTotal, 'Balance must include HolderWallet payout');

    // 4. Spend 600_000 XPI from Vase via wallet.sendNative (exceeds HD balance -> MUST spend HolderWallet coin!).
    const spendTx = await ctx.wallet.sendNative({
      recipient: { raw: ctx.thirdPartyAddr },
      value: 600_000n,
      broadcast: true,
    });
    assert.ok(spendTx.txHash || spendTx.txid, 'Spending HolderWallet payout via wallet.sendNative must succeed');
    const spendRaw = ctx.indexer.broadcasted.at(-1);
    assert.ok(spendRaw, 'HolderWallet spend tx must have been broadcast');
    const spendDecoded = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(spendRaw));
    const holderInput = spendDecoded.inputs.find(
      (inp) => uint8ToHex(inp.prevTxid) === cancelDigestTxid && inp.prevIndex === 0,
    );
    assert.ok(holderInput, 'wallet.send must have spent the HolderWallet payout UTXO');
    assert.equal(holderInput.witnesses.length, 1);
    assert.deepEqual(holderInput.witnesses[0].script, expectedHolderProgram);
    assert.equal(holderInput.witnesses[0].arguments.length, 1, 'HolderWallet witness must push only [sig]');
    assert.equal(holderInput.witnesses[0].arguments[0].length, 64, 'HolderWallet signature must be 64-byte Schnorr');

    identitySecret.fill(0);
  });
});

test('Refuses a coin that holds more than the site says, because the difference would be lost', async () => {
  await withViteModules(async (mods) => {
    const ctx = await createFundedWallet(mods, { nativeCoins: Array(6).fill(1_000_000n) });
    const rules = mods.compilerStdMod.compileStandardContract('std/tokens/standard-transfer-rules').artifact;
    const orderArt = mods.compilerGenericMod.compileContract(TOKEN_LIMIT_ORDER_SOURCE, {
      contract: 'TokenLimitOrder',
      bindings: {
        TokenLimitOrder: {
          maker: ctx.wallet.primaryPublicKeyHex,
          maker_payout: ctx.firstRoot,
          quote_token: '22'.repeat(32),
          quote_rules: rules.policy.root,
          price_num: 1n,
          price_den: 2_000_000n,
          min_fill: 2_000_000n,
        },
      },
    });
    const tokenId = '44'.repeat(32);
    const held = 2_500_000n;
    const order = orderArt.policy.root;
    const txid = 'd1'.repeat(32);
    ctx.indexer.txOutputsByTxid.set(txid, [
      { outIdx: 0, value: held, branches: [order], paths: [[0]], spent: false },
      { outIdx: 1, value: held, tokenId, branches: [rules.policy.root, order], paths: [[0, 1]], spent: false },
    ]);
    const cancelWitness = { artifact: orderArt, method: 'cancel', args: { maker_sig: null } };

    /** Cancels the order at output `prevIndex`; the site states `stated` and gives `refund` back. */
    const cancel = (prevIndex, stated, refund) => {
      const asset = prevIndex ? { asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId) } : {};
      const transfer = { artifact: rules, method: 'transfer', args: {} };
      return mods.intentMod.handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: `cancel-${prevIndex}-${stated}`,
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          intent: {
            kind: 'contractCall',
            artifact: orderArt,
            method: 'cancel',
            contractInputs: [
              {
                prevTxid: txid,
                prevIndex,
                ...(stated === undefined ? {} : { coin: { value: stated, branches: [order], paths: [[0]], ...asset } }),
                spend: prevIndex
                  ? { path: [0, 1], witnesses: [transfer, cancelWitness] }
                  : { path: [0], witnesses: [cancelWitness] },
              },
            ],
            outputs: [{ value: refund, recipient: ctx.firstAddr, ...asset }],
            maxFeeAtoms: 900_000n,
          },
        },
        { verifiedOrigin: 'https://padmaswap.example' },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          approve: async () => ({ approved: true }),
        },
      );
    };

    for (const prevIndex of [0, 1]) {
      const what = prevIndex ? 'token units' : 'atoms';
      const short = await cancel(prevIndex, '2000000', 2_000_000n);
      assert.equal(short.result, undefined, `FAIL: Vase signed away 500000 ${what} that the site did not mention`);
      assert.match(short.error.message, /holds 2500000 units, and the site says 2000000/);
      for (const stated of ['2500000', undefined]) {
        const full = await cancel(prevIndex, stated, held);
        assert.ok(full.result, `a cancel for the whole coin must pass: ${JSON.stringify(full.error)}`);
      }
    }
  });
});

test('SLIP-13 origin identity key enforces strict per-origin isolation (blocks cross-origin signing bypass)', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
    } = mods;
    const padmaOrigin = 'https://padmaswap.com';
    const evilOrigin = 'https://evil.example';
    const txOutputsByTxid = new Map();
    const ctx = await createFundedWallet(mods, {
      nativeCoins: [1_000_000n],
      seedByte: 7,
      txOutputsByTxid,
    });

    await ctx.wallet.watchOriginIdentity(padmaOrigin);
    const padmaId = deriveSlip13Identity(ctx.seed, padmaOrigin, 0);
    const padmaPub = padmaId.pubkey.toLowerCase();
    padmaId.dispose();
    const evilId = deriveSlip13Identity(ctx.seed, evilOrigin, 0);
    const evilPub = evilId.pubkey.toLowerCase();
    const evilSecret = Uint8Array.from(evilId.secret);
    evilId.dispose();

    const digest = 'ab'.repeat(32);

    // 1. Direct wallet API: calling without requestingOrigin MUST refuse to sign with any SLIP-13 identity key.
    assert.throws(
      () => ctx.wallet.signContractDigestForScheme('bip340-signature', digest, padmaPub),
      /Wallet does not control/i,
      'signContractDigestForScheme without origin must never fall back to any watched origin key',
    );
    assert.throws(
      () => ctx.wallet.signContractDigest(digest, padmaPub),
      /Wallet does not control/i,
      'signContractDigest without origin must never fall back to any watched origin key',
    );

    // 2. Direct wallet API: calling with evilOrigin MUST refuse to sign with padmaOrigin's identity key.
    assert.throws(
      () => ctx.wallet.signContractDigestForScheme('bip340-signature', digest, padmaPub, evilOrigin),
      /Wallet does not control/i,
      'signContractDigestForScheme for evilOrigin must never sign with padmaOrigin identity key',
    );

    // 3. Direct wallet API: calling with padmaOrigin MUST sign with padmaOrigin's identity key.
    const ownSig = ctx.wallet.signContractDigestForScheme('bip340-signature', digest, padmaPub, padmaOrigin);
    assert.equal(ownSig.length, 64);
    assert.equal(
      schnorr.verify(ownSig, hexToUint8(digest), hexToUint8(padmaPub)),
      true,
      'signContractDigestForScheme for padmaOrigin must produce a valid BIP-340 signature under padmaOrigin key',
    );

    // 4. End-to-end intent fulfillment: evilOrigin submitting a contractCall that tries to cancel
    //    padmaOrigin's LimitOrder MUST be refused by the wallet BEFORE any approval prompt!
    const holderRoot = uint8ToHex(lotusBranchLeaf(LOTUS_REGTEST, transferRules.lotusHolderWalletProgram(hexToUint8(padmaPub))));
    const orderArt = compileContract(TOKEN_LIMIT_ORDER_SOURCE, {
      contract: 'TokenLimitOrder',
      bindings: {
        TokenLimitOrder: {
          maker: padmaPub,
          maker_payout: holderRoot,
          quote_token: '22'.repeat(32),
          quote_rules: '33'.repeat(32),
          price_num: 4n,
          price_den: 1000n,
          min_fill: 50_000n,
        },
      },
    });
    const orderTxid = 'e5'.repeat(32);
    txOutputsByTxid.set(orderTxid, [
      { outIdx: 0, value: 500_000n, branches: [orderArt.policy.root], paths: [[0]], spent: false },
    ]);

    let approveCalled = false;
    const evilResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'evil-cross-origin-cancel',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          contractInputs: [
            {
              prevTxid: orderTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [
                  {
                    artifact: orderArt,
                    method: 'cancel',
                    args: { maker_sig: null },
                  },
                ],
              },
            },
          ],
          outputs: [{ value: '500000', branches: [holderRoot], paths: [[0]] }],
        },
      },
      { verifiedOrigin: evilOrigin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        getOriginSigner: async () => ({
          pubkey: evilPub,
          sign(d) {
            return schnorr.sign(d, evilSecret, new Uint8Array(32));
          },
        }),
        approve: async () => {
          approveCalled = true;
          return { approved: true };
        },
      },
    );
    assert.ok(evilResp.error, `Expected cross-origin cancel from ${evilOrigin} to fail, got ${JSON.stringify(evilResp)}`);
    assert.equal(approveCalled, false, 'Wallet must reject cross-origin identity signing before approval prompt');
    evilSecret.fill(0);
  });
});

test('Non-local http: watched origin (new or already persisted) never breaks balance() or sync()', async () => {
  await withViteModules(async (mods) => {
    const { walletMod } = mods;
    const seed = new Uint8Array(64).fill(7);
    const indexer = {
      async tipHeight() { return 200; },
      async feeRate() { return { relayAtomsPerKcu: 2000n, floorAtomsPerKcu: 1000n, dustLimitAtoms: 546n, height: 200 }; },
      async blockHash(h) { return h === 1 ? '11'.repeat(32) : h.toString(16).padStart(64, '0'); },
      async hasHistory() { return false; },
      async listUnspent() { return []; },
      async listOutputs() { return []; },
      async listTransactionOutputs() { return []; },
      async transactionState() { return 'unknown'; },
      async broadcast() {},
    };
    const store = walletMod.memoryLotusWalletStore();
    const wallet = await walletMod.LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      checkpoint: { height: 1, hash: '11'.repeat(32) },
      indexer,
      storeFor: () => store,
    });

    await wallet.watchOriginIdentity('https://padmaswap.com');
    await wallet.watchOriginIdentity('http://example.test');
    assert.deepEqual(
      wallet.state.watchedOrigins,
      ['https://padmaswap.com'],
      'watchOriginIdentity must not persist non-local http: origins rejected by SLIP-13',
    );

    // Also simulate a legacy/corrupt persisted store that already contains a non-local http: origin.
    const savedState = JSON.parse(store.load());
    store.save(
      JSON.stringify({
        ...savedState,
        watchedOrigins: ['https://padmaswap.com', 'http://example.test'],
      }),
    );
    const reloaded = await walletMod.LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      checkpoint: { height: 1, hash: '11'.repeat(32) },
      indexer,
      storeFor: () => store,
    });

    const bal = await reloaded.balance();
    assert.equal(bal.confirmed, 0n);
    await reloaded.sync();
    assert.ok(reloaded.chronikWatchTargets().branchRoots.length > 0);
    assert.equal(reloaded.ownsBranchRoot('00'.repeat(32)), false);
  });
});

test('W9.2: no-input contractCall funds ruled token sell order ([R, orderRoot]) and taker fills it cleanly', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
      networkMod: { rpcTxid },
    } = mods;
    const origin = 'https://padmaswap.example';
    const tokenId = 'fdb4ff05'.padEnd(64, 'a');
    const stdRulesArt = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    const stdRulesRoot = stdRulesArt.policy.root;

    const txOutputsByTxid = new Map();
    const maker = await createFundedWallet(mods, {
      nativeCoins: [5_000_000n],
      tokenCoins: [{ tokenId, value: 1_000_000n, transferRulesRoot: stdRulesRoot }],
      seedByte: 31,
      txOutputsByTxid,
    });
    const taker = await createFundedWallet(mods, {
      nativeCoins: [5_000_000n],
      seedByte: 32,
      txOutputsByTxid,
    });

    await maker.wallet.watchOriginIdentity(origin);
    const makerId = deriveSlip13Identity(maker.seed, origin, 0);
    const makerPub = makerId.pubkey.toLowerCase();
    makerId.dispose();
    const makerPayoutRoot = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, transferRules.lotusHolderWalletProgram(hexToUint8(makerPub))),
    );

    // Token sell order: maker sells 500,000 TOK for 5,000,000 XPI (quote_token = 00..00 for native XPI?
    // Use a minimal TokenSellOrder covenant that enforces XPI payout to maker_payout and token remainder).
    const TOKEN_SELL_ORDER_SOURCE = `pragma edition "2026.5";
contract TokenSellOrder<
  maker: PublicKey,
  maker_payout: ContractRootHash,
  price_num: Int,
  price_den: Int,
  min_fill: Amount
> {
  function fill(fill_amount: Amount, payout_idx: Int, remainder_idx: Int) {
    require(price_num > 0 && price_den > 0);
    require(fill_amount > 0 && fill_amount >= min_fill);
    require(fill_amount <= this.coin.value);
    rem = this.coin.value - fill_amount;
    require(rem <= 0 || rem >= min_fill);
    require(tx.outputs[payout_idx].value * price_den >= fill_amount * price_num);
    require(tx.outputs[payout_idx].requires_branch(maker_payout));
    if rem > 0 {
      require(tx.outputs[remainder_idx].token_id == this.coin.token_id);
      require(tx.outputs[remainder_idx].value == rem);
      require(tx.outputs[remainder_idx].continues_branch(this.root));
    }
  }
  function cancel(maker_sig: Signature) {
    require(checksig(maker_sig, maker));
  }
}`;

    const orderArt = compileContract(TOKEN_SELL_ORDER_SOURCE, {
      contract: 'TokenSellOrder',
      bindings: {
        TokenSellOrder: {
          maker: makerPub,
          maker_payout: makerPayoutRoot,
          price_num: 10n,
          price_den: 1n,
          min_fill: 100_000n,
        },
      },
    });
    const orderRoot = orderArt.policy.root;

    // 1. Create token sell order via no-input contractCall (previously failed with "Insufficient token balance").
    let createApproval = null;
    const createResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'w9-2-token-sell-create',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          outputs: [
            {
              value: '500000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId),
              branches: [stdRulesRoot, orderRoot],
              paths: [[0, 1]],
            },
          ],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => maker.wallet,
        approve: async (payload) => {
          createApproval = payload;
          return { approved: true };
        },
      },
    );

    assert.ok(
      createResp.result?.txid,
      `Expected no-input token sell order creation to succeed, got ${JSON.stringify(createResp)}`,
    );
    assert.equal(createApproval?.contractCall?.mode, 'fund');
    assert.equal(createApproval?.contractCall?.vmVerified, true);
    assert.deepEqual(createApproval?.contractCall?.tokenDeltas, [
      { tokenId, deltaAtoms: -500_000n },
    ]);

    const createRaw = maker.indexer.broadcasted.at(-1);
    assert.ok(createRaw, 'Token sell order creation tx must have been broadcast');
    const createDecoded = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(createRaw));
    const createDigestTxid = uint8ToHex(lotusTransactionIdentities(LOTUS_REGTEST, createDecoded).txid);
    assert.equal(
      createResp.result.txid,
      rpcTxid(createDigestTxid),
      'wallet_fulfillIntent result.txid must be in canonical display/node RPC byte order',
    );

    // Output 0 must lock 500,000 TOK to [stdRulesRoot, orderRoot] with path [[0, 1]] (NOT [stdRulesRoot]!).
    const orderOut = createDecoded.outputs[0];
    assert.equal(orderOut.value, 500_000n);
    assert.equal(uint8ToHex(orderOut.tokenId), tokenId);
    assert.deepEqual(
      orderOut.branches.map((b) => uint8ToHex(b)),
      [stdRulesRoot, orderRoot],
      'Order output must preserve both [StandardTransferRules, orderRoot] branches',
    );
    assert.deepEqual(orderOut.paths, [[0, 1]]);

    // Output 1 must be maker's ruled token change (500,000 TOK) with [stdRulesRoot, changeRoot], path [[0, 1]].
    const tokenChangeOut = createDecoded.outputs[1];
    assert.equal(tokenChangeOut.value, 500_000n);
    assert.equal(uint8ToHex(tokenChangeOut.tokenId), tokenId);
    assert.equal(tokenChangeOut.branches.length, 2);
    assert.equal(uint8ToHex(tokenChangeOut.branches[0]), stdRulesRoot);
    assert.deepEqual(tokenChangeOut.paths, [[0, 1]]);

    // Input 0 must spend maker's ruled token coin with 2 witnesses: [StandardTransferRules, keyhash].
    assert.equal(createDecoded.inputs[0].witnesses.length, 2);

    // 2. Register the created order coin in the indexer (under internal digest txid, as Chronik does)
    //    and have the taker fill 200,000 TOK using the canonical display txid returned by Vase!
    txOutputsByTxid.set(createDigestTxid, [
      {
        outIdx: 0,
        value: 500_000n,
        tokenId,
        branches: [stdRulesRoot, orderRoot],
        paths: [[0, 1]],
        spent: false,
      },
    ]);

    let fillApproval = null;
    const fillResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'w9-2-token-sell-fill',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'fill',
          contractInputs: [
            {
              prevTxid: createResp.result.txid,
              prevIndex: 0,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: stdRulesArt, method: 'transfer', args: {} },
                  {
                    artifact: orderArt,
                    method: 'fill',
                    args: { fill_amount: '200000', payout_idx: 0, remainder_idx: 1 },
                  },
                ],
              },
            },
          ],
          outputs: [
            { value: '2000000', branches: [makerPayoutRoot], paths: [[0]] },
            {
              value: '300000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId),
              branches: [stdRulesRoot, orderRoot],
              paths: [[0, 1]],
            },
            {
              value: '200000',
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId),
              recipient: taker.firstAddr,
            },
          ],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => taker.wallet,
        approve: async (payload) => {
          fillApproval = payload;
          return { approved: true };
        },
      },
    );

    assert.ok(
      fillResp.result?.txid,
      `Expected token sell partial fill to succeed, got ${JSON.stringify(fillResp)}`,
    );
    assert.equal(fillApproval?.contractCall?.vmVerified, true);
    assert.deepEqual(fillApproval?.contractCall?.tokenDeltas, [
      { tokenId, deltaAtoms: 200_000n },
    ]);
    const fillRaw = taker.indexer.broadcasted.at(-1);
    const fillDecoded = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(fillRaw));
    assert.equal(uint8ToHex(fillDecoded.inputs[0].prevTxid), createDigestTxid);
    assert.equal(
      fillResp.result.txid,
      rpcTxid(uint8ToHex(lotusTransactionIdentities(LOTUS_REGTEST, fillDecoded).txid)),
    );
  });
});

test('W9.3: canonical txid byte order test vector (display/node RPC order on browser-connect/1 boundary)', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
      networkMod: { rpcTxid },
    } = mods;
    const origin = 'https://padmaswap.example';

    // Pinned asymmetric 32-byte test vectors:
    // Wire / digest order (internal Lotus wire & Chronik protobuf bytes) <-> Display / node RPC order (API, explorer, browser-connect/1).
    const DIGEST_TXID = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
    const DISPLAY_TXID = '201f1e1d1c1b1a191817161514131211100f0e0d0c0b0a090807060504030201';
    const READ_DIGEST_TXID = 'a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0';
    const READ_DISPLAY_TXID = 'c0bfbebdbcbbbab9b8b7b6b5b4b3b2b1b0afaeadacabaaa9a8a7a6a5a4a3a2a1';
    assert.equal(rpcTxid(DIGEST_TXID), DISPLAY_TXID);
    assert.equal(rpcTxid(DISPLAY_TXID), DIGEST_TXID);
    assert.equal(rpcTxid(READ_DIGEST_TXID), READ_DISPLAY_TXID);

    const SIMPLE_SPEND = `pragma edition "2026.5";
contract AnyoneSpend {
  function spend() {
    require(tx.outputs[0].value > 0);
  }
}`;
    const art = compileContract(SIMPLE_SPEND, { contract: 'AnyoneSpend', bindings: { AnyoneSpend: {} } });
    const txOutputsByTxid = new Map([
      [
        DIGEST_TXID,
        [{ outIdx: 0, value: 100_000n, branches: [art.policy.root], paths: [[0]], spent: false }],
      ],
      [
        READ_DIGEST_TXID,
        [{ outIdx: 1, value: 50_000n, branches: [art.policy.root], paths: [[0]], spent: false }],
      ],
    ]);
    const ctx = await createFundedWallet(mods, {
      nativeCoins: [1_000_000n],
      seedByte: 33,
      txOutputsByTxid,
    });

    // 1. Passing canonical display/node RPC prevTxid succeeds and encodes wire prevTxid in digest order.
    const okResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'w9-3-display-order',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact: art,
          method: 'spend',
          contractInputs: [
            {
              prevTxid: DISPLAY_TXID,
              prevIndex: 0,
              spend: { path: [0], witnesses: [{ artifact: art, method: 'spend', args: {} }] },
            },
          ],
          reads: [{ prevTxid: READ_DISPLAY_TXID, prevIndex: 1 }],
          outputs: [{ value: '50000', recipient: ctx.firstAddr }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(okResp.result?.txid, `Expected display-order prevTxid to resolve, got ${JSON.stringify(okResp)}`);
    const rawHex = ctx.indexer.broadcasted.at(-1);
    const decoded = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(rawHex));
    assert.equal(uint8ToHex(decoded.inputs[0].prevTxid), DIGEST_TXID, 'Wire input prevTxid must be digest byte order');
    assert.equal(uint8ToHex(decoded.reads[0].txid), READ_DIGEST_TXID, 'Wire read prevTxid must be digest byte order');
    const wireDigestTxid = uint8ToHex(lotusTransactionIdentities(LOTUS_REGTEST, decoded).txid);
    assert.equal(
      okResp.result.txid,
      rpcTxid(wireDigestTxid),
      'Returned result.txid must be canonical display/node RPC byte order (exact reverse of wire digest)',
    );
    assert.notEqual(okResp.result.txid, wireDigestTxid);

    // 2. Passing raw digest-order prevTxid when chain only has DIGEST_TXID fails with not-found.
    const badResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'w9-3-wrong-order',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: art,
          method: 'spend',
          contractInputs: [
            {
              prevTxid: DIGEST_TXID,
              prevIndex: 0,
              spend: { path: [0], witnesses: [{ artifact: art, method: 'spend', args: {} }] },
            },
          ],
          outputs: [{ value: '50000', recipient: ctx.firstAddr }],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(badResp.error, 'Passing reversed/digest prevTxid must fail lookup');
    assert.match(badResp.error.message, new RegExp(`Contract input ${DIGEST_TXID}:0 was not found on chain`));
  });
});

test('PR #959 sighash safety: tampered artifact signs.sighash=2 on HolderWallet is rejected before approval prompt', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
      networkMod: { rpcTxid },
    } = mods;
    const origin = 'https://padmaswap.example';
    const txOutputsByTxid = new Map();
    const ctx = await createFundedWallet(mods, {
      nativeCoins: [1_000_000n],
      seedByte: 23,
      txOutputsByTxid,
    });
    await ctx.wallet.watchOriginIdentity(origin);
    const identity = deriveSlip13Identity(ctx.seed, origin, 0);
    const idPub = identity.pubkey;
    const idSecret = Uint8Array.from(identity.secret);
    identity.dispose();

    const HOLDER_SRC = `pragma edition "2026.2";
pragma optimizer "v2";
contract HolderWallet<owner: PublicKey> {
  function spend(signature: Signature) {
    require(checksig(signature, owner));
  }
}`;
    const holderArt = compileContract(HOLDER_SRC, {
      contract: 'HolderWallet',
      bindings: { HolderWallet: { owner: idPub } },
    });
    const holderRoot = holderArt.policy.root;
    const tampered = JSON.parse(JSON.stringify(holderArt));
    tampered.methods[0].args[0].signs = {
      ...(tampered.methods[0].args[0].signs ?? {}),
      sighash: 2,
      key: 'owner',
    };

    const coinDigestTxid = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fc7';
    const coinDisplayTxid = rpcTxid(coinDigestTxid);
    txOutputsByTxid.set(coinDigestTxid, [
      { outIdx: 0, value: 700_000n, branches: [holderRoot], paths: [[0]], spent: false },
    ]);
    const originSigner = {
      pubkey: idPub,
      sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)),
    };

    let approveCalled = false;
    const resp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'poc-sighash2-regression',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: tampered,
          method: 'spend',
          contractInputs: [
            {
              prevTxid: coinDisplayTxid,
              prevIndex: 0,
              spend: {
                path: [0],
                witnesses: [{ artifact: tampered, method: 'spend', args: { signature: null } }],
              },
            },
          ],
          outputs: [
            { value: '10000', branches: [holderRoot], paths: [[0]] },
            { value: '680000', branches: [holderRoot], paths: [[0]] },
          ],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        getOriginSigner: async () => originSigner,
        approve: async () => {
          approveCalled = true;
          return { approved: true };
        },
      },
    );
    idSecret.fill(0);

    assert.equal(approveCalled, false, 'Tampered sighash artifact must be refused before approval prompt');
    assert.equal(resp.error?.code, 'invalid_request');
    assert.match(resp.error?.message ?? '', /artifact does not match its source: methods/i);
  });
});

// A9 / L6. Anybody can send the user a token coin with branches [stranger, user]: with value 0 for any
// token, with value 1 for a token without transfer rules. It must not decide who can spend the user's tokens.
test('A stranger\'s copy of a token coin never puts the stranger on the user\'s token outputs', async () => {
  await withViteModules(async (mods) => {
    const { contractCallMod, compilerGenericMod } = mods;
    const { compileContract } = compilerGenericMod;
    const stranger = '5a'.repeat(32);
    const stranger2 = '5b'.repeat(32);
    const standard = compileContract(STANDARD_TRANSFER_RULES_SOURCE, { contract: 'StandardTransferRules', bindings: {} });
    const R = standard.policy.root;
    const shop = compileContract(
      'pragma edition "2026.2";\npragma optimizer "v2";\ncontract Shop { function take(n: Int) { require(n > 0); } }',
      { contract: 'Shop', bindings: {} },
    );
    const TOKENS = `pragma edition "2026.2";
pragma optimizer "v2";
token Plain { function mint(amount: Amount) { require(amount > 0); } }
token Ruled<rules: BranchRoot> {
  function mint(amount: Amount) {
    require(amount > 0);
    for out in tx.outputs { if out.token_id == this.root { require(out.requires_branch(rules)); } }
  }
}
token Team<vesting: BranchRoot> {
  function mint(amount: Amount) {
    vested = 0;
    for out in tx.outputs { if out.token_id == this.root { if out.requires_branch(vesting) { vested += 1; } } }
    require(vested < 5);
  }
}`;
    const plain = compileContract(TOKENS, { contract: 'Plain', bindings: {} });
    const custom = 'c5'.repeat(32);
    const ruled = compileContract(TOKENS, { contract: 'Ruled', bindings: { Ruled: { rules: custom } } });
    // Its mint names a branch for the team's coins. Everybody else mints free ones.
    const team = compileContract(TOKENS, { contract: 'Team', bindings: { Team: { vesting: stranger } } });
    const T = plain.policy.root;
    const copy = (value, root = stranger, tokenId = T) => ({ value, tokenId, transferRulesRoot: root });
    const coin = (value, rules, tokenId = T) => ({ value, tokenId, ...(rules ? { transferRulesRoot: rules } : {}) });

    let historyReads = 0;
    const run = async ({ tokenCoins, kind, tokenId = T, artifact }) => {
      const shopTxid = 'e1'.repeat(32);
      const txOutputsByTxid = new Map([
        [shopTxid, [{ outIdx: 0, value: 400n, ...(kind === 'buy' ? { tokenId } : {}), branches: [shop.policy.root], paths: [[0]] }]],
      ]);
      const mintRules = new Map([[ruled.policy.root, custom], [team.policy.root, stranger]]);
      const f = await createFundedWallet(mods, { nativeCoins: [50_000_000n], tokenCoins, txOutputsByTxid, mintRules });
      f.indexer.transactionsUnderRules = async function* () { historyReads += 1; yield* []; };
      const { prepareVerifiedContractCall } = contractCallMod;
      const prepared = await prepareVerifiedContractCall({
        intent: {
          artifact: artifact ?? shop,
          method: artifact ? 'mint' : 'take',
          ...(kind === 'buy' ? { args: { n: 1 } } : {}),
          contractInputs:
            kind === 'buy'
              ? [{ prevTxid: shopTxid, prevIndex: 0 }]
              : kind === 'spend and mint'
                ? [{ prevTxid: shopTxid, prevIndex: 0, spend: { path: [0], witnesses: [{ artifact: shop, method: 'take', args: { n: 1 } }] } }]
                : [],
          ...(artifact ? { mintInputs: [{ artifact, method: 'mint', args: {} }] } : {}),
          outputs: [
            {
              value: 400n,
              asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId),
              recipient: kind === 'pay' ? f.thirdPartyAddr : f.firstAddr,
            },
          ],
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: f.wallet,
        originSigner: null,
        requestingOrigin: 'https://shop.test',
      });
      await prepared.execute({ broadcast: true });
      const chain = { ...LOTUS_REGTEST, chainId: f.wallet.chainId };
      const tx = decodeLotusTransaction(chain, hexToUint8(f.indexer.broadcasted.at(-1)));
      return {
        delta: prepared.summary.tokenDeltas.map((d) => d.deltaAtoms),
        rules: tx.outputs
          .filter((o) => o.tokenId)
          .map((o) => (o.branches.length === 1 ? 'none' : uint8ToHex(o.branches[0]))),
      };
    };

    const cases = [
      ['pay, 0-value copy after the coin', { kind: 'pay', tokenCoins: [coin(1000n), copy(0n)] }, ['none', 'none'], [-400n]],
      ['pay, 0-value copy before the coin', { kind: 'pay', tokenCoins: [copy(0n), coin(1000n)] }, ['none', 'none'], [-400n]],
      ['pay, copies of two strangers', { kind: 'pay', tokenCoins: [copy(0n), copy(0n, stranger2), coin(1000n)] }, ['none', 'none'], [-400n]],
      ['pay, the copy holds 1 atom', { kind: 'pay', tokenCoins: [copy(1n), coin(1000n)] }, ['none', 'none'], [-400n]],
      ['pay, 1 atom came under the standard rules', { kind: 'pay', tokenCoins: [copy(1n, R), coin(1000n)] }, ['none', 'none'], [-400n]],
      ['pay a standard-rules token, copy first', { kind: 'pay', tokenCoins: [copy(0n), coin(1000n, R)] }, [R, R], [-400n]],
      ['pay a standard-rules token, no copy', { kind: 'pay', tokenCoins: [coin(1000n, R)] }, [R, R], [-400n]],
      ['buy, the wallet holds only a 0-value copy', { kind: 'buy', tokenCoins: [copy(0n)] }, ['none'], [400n]],
      ['buy, the wallet holds only a 1-atom copy', { kind: 'buy', tokenCoins: [copy(1n)] }, ['none'], [400n]],
      ['mint, the wallet holds only a 1-atom copy', { kind: 'mint', artifact: plain, tokenCoins: [copy(1n)] }, ['none'], [400n]],
      ['mint a token with its own rules', { kind: 'mint', artifact: ruled, tokenId: ruled.policy.root, tokenCoins: [copy(0n, stranger, ruled.policy.root), coin(5n, custom, ruled.policy.root)] }, [custom], undefined],
      ['mint a token that names a branch for its team, the wallet holds 1 atom of the team\'s', { kind: 'mint', artifact: team, tokenId: team.policy.root, tokenCoins: [copy(1n, stranger, team.policy.root)] }, ['none'], [400n]],
      ['the same in a call that also spends a contract coin', { kind: 'spend and mint', artifact: team, tokenId: team.policy.root, tokenCoins: [copy(1n, stranger, team.policy.root)] }, ['none'], [400n]],
      ['spend a contract coin and mint a token with its own rules', { kind: 'spend and mint', artifact: ruled, tokenId: ruled.policy.root, tokenCoins: [coin(5n, custom, ruled.policy.root)] }, [custom], undefined],
    ];
    const got = [];
    for (const [label, input, , delta] of cases) {
      const r = await run(input).catch((e) => ({ rules: [`refused: ${e.message}`] }));
      got.push([label, r.rules, delta && r.delta]);
      assert.ok(
        !r.rules.includes(stranger) && !r.rules.includes(stranger2),
        `${label}: the stranger must sign for the user's tokens`,
      );
    }
    assert.deepEqual({ got, historyReads }, { got: cases.map(([label, , rules, delta]) => [label, rules, delta]), historyReads: 0 });
  });
});

// A9 / L6. The same copy with a few atoms in it must not stop the user from paying or buying either.
test('A stranger\'s small token coin never stops the user from paying, selling or buying', async () => {
  await withViteModules(async (mods) => {
    const { contractCallMod, compilerGenericMod } = mods;
    const { compileContract } = compilerGenericMod;
    const R = compileContract(STANDARD_TRANSFER_RULES_SOURCE, { contract: 'StandardTransferRules', bindings: {} }).policy.root;
    const shop = compileContract(
      'pragma edition "2026.2";\npragma optimizer "v2";\ncontract Shop { function take(n: Int) { require(n > 0); } }',
      { contract: 'Shop', bindings: {} },
    );
    const RULES = `pragma edition "2026.2";
pragma optimizer "v2";
contract OwnRules<version: Bytes32> {
  function transfer() {
    require(version != bytes32(this.root));
    for out in tx.outputs { if out.token_id == this.coin.token_id { require(out.requires_branch(this.root)); } }
  }
}`;
    const oldRules = await upgradableRules();
    const newRules = compileContract(RULES, { contract: 'OwnRules', bindings: { OwnRules: { version: '02'.repeat(32) } } });
    const OLD = oldRules.policy.root;
    const NEW = newRules.policy.root;
    assert.notEqual(OLD, NEW);
    const T = 'c7'.repeat(32);
    const coin = (value, rules) => ({ value, tokenId: T, ...(rules ? { transferRulesRoot: rules } : {}) });
    const asset = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, T);

    const run = async ({ tokenCoins, value, sell, buyUnder }) => {
      const shopTxid = 'e2'.repeat(32);
      const txOutputsByTxid = new Map([
        [shopTxid, [{ outIdx: 0, value, tokenId: T, branches: [buyUnder, shop.policy.root], paths: [[0, 1]] }]],
      ]);
      const mintRules = new Map(buyUnder ? [[T, OLD]] : []);
      const underRules = new Map([[NEW, [upgradeTransaction(oldRules, T, NEW)]]]);
      const f = await createFundedWallet(mods, { nativeCoins: [50_000_000n], tokenCoins, txOutputsByTxid, mintRules, underRules });
      const prepared = await contractCallMod.prepareVerifiedContractCall({
        intent: {
          artifact: shop,
          method: 'take',
          ...(buyUnder ? { args: { n: 1 } } : {}),
          contractInputs: buyUnder
            ? [
                {
                  prevTxid: shopTxid,
                  prevIndex: 0,
                  spend: {
                    path: [0, 1],
                    witnesses: [
                      { artifact: newRules, method: 'transfer', args: {} },
                      { artifact: shop, method: 'take', args: { n: 1 } },
                    ],
                  },
                },
              ]
            : [],
          outputs: [
            {
              value,
              asset,
              ...(sell
                ? { branches: [shop.policy.root], paths: [[0]] }
                : { recipient: buyUnder ? f.firstAddr : f.thirdPartyAddr }),
            },
          ],
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: f.wallet,
        originSigner: null,
        requestingOrigin: 'https://shop.test',
      });
      await prepared.execute({ broadcast: true });
      const tx = decodeLotusTransaction({ ...LOTUS_REGTEST, chainId: f.wallet.chainId }, hexToUint8(f.indexer.broadcasted.at(-1)));
      return {
        delta: prepared.summary.tokenDeltas.map((d) => d.deltaAtoms),
        outputs: tx.outputs
          .filter((o) => o.tokenId)
          .map((o) => `${o.value} ${o.branches.length === 1 ? 'none' : uint8ToHex(o.branches[0])}`),
      };
    };

    const cases = [
      ['pay all own coins, 5 atoms came under the standard rules', { value: 603n, tokenCoins: [coin(600n), coin(3n), coin(5n, R)] }, ['603 none'], -603n],
      ['pay from the smaller coins, the stranger\'s is the largest', { value: 900n, tokenCoins: [coin(601n, R), coin(600n), coin(400n)] }, ['900 none', '100 none'], -900n],
      ['pay own and received coins together', { value: 1000n, tokenCoins: [coin(600n), coin(500n, R)] }, [`1000 ${R}`, `100 ${R}`], -1000n],
      ['sell to a contract without rules, the stranger\'s coin is the largest', { value: 50n, sell: true, tokenCoins: [coin(101n, R), coin(100n)] }, ['50 none', '50 none'], -50n],
      ['buy an upgraded token, own coins under the old and the new rules', { value: 400n, buyUnder: NEW, tokenCoins: [coin(5n, OLD), coin(5n, NEW)] }, [`400 ${NEW}`], 400n],
    ];
    const got = [];
    for (const [label, input] of cases) {
      const r = await run(input).catch((e) => ({ outputs: [`the user is stopped: ${e.message}`], delta: [undefined] }));
      got.push([label, r.outputs, r.delta[0]]);
    }
    assert.deepEqual(got, cases.map(([label, , outputs, delta]) => [label, outputs, delta]));
  });
});

test('A stranger\'s larger token coin never stops the user from filling an order', async () => {
  await withViteModules(async (mods) => {
    const { contractCallMod, compilerStdMod } = mods;
    const R = compilerStdMod.compileStandardContract('std/tokens/standard-transfer-rules').artifact.policy.root;
    const NONE = '00'.repeat(32);
    const [A, B] = ['a7', 'b7'].map((b) => b.repeat(32));
    const coin = (tokenId, value, rules) => ({ value, tokenId, ...(rules ? { transferRulesRoot: rules } : {}) });
    const fill = 10_000n;

    // Each order sells 10,000 atoms of XPI for 100 of the token, to be paid under the maker's rules.
    const run = async ({ tokenCoins, orders }) => {
      const txOutputsByTxid = new Map();
      const contractInputs = [];
      const outputs = [];
      const f = await createFundedWallet(mods, { nativeCoins: [50_000_000n], tokenCoins, txOutputsByTxid });
      const makerRoot = mods.networkMod.lotusAddressRoot('regtest', f.thirdPartyAddr);
      for (const [i, [tokenId, rules]] of orders.entries()) {
        const order = compilerStdMod.compileStandardContract('std/defi/indexed-limit-order', {
          maker: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
          maker_payout: makerRoot,
          quote_token: tokenId,
          quote_rules: rules,
          price_num: 1n,
          price_den: 100n,
          min_fill: 1n,
        }).artifact;
        const txid = `e${i}`.repeat(32);
        txOutputsByTxid.set(txid, [{ outIdx: 0, value: fill, branches: [order.policy.root], paths: [[0]] }]);
        contractInputs.push({
          prevTxid: txid,
          prevIndex: 0,
          spend: {
            path: [0],
            witnesses: [{ artifact: order, method: 'fill', args: { fill_amount: fill, payout_idx: 2 * i, remainder_idx: 2 * i + 1 } }],
          },
        });
        outputs.push(
          { value: 100n, asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId), recipient: f.thirdPartyAddr },
          { value: fill, recipient: f.firstAddr },
        );
      }
      const { artifact } = contractInputs[0].spend.witnesses[0];
      const prepared = await contractCallMod.prepareVerifiedContractCall({
        intent: { artifact, method: 'fill', contractInputs, outputs },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: f.wallet,
        originSigner: null,
        requestingOrigin: 'https://shop.test',
      });
      await prepared.execute({ broadcast: true });
      const tx = decodeLotusTransaction({ ...LOTUS_REGTEST, chainId: f.wallet.chainId }, hexToUint8(f.indexer.broadcasted.at(-1)));
      return [
        orders.map((_, i) => (tx.outputs[2 * i].branches.length === 1 ? NONE : uint8ToHex(tx.outputs[2 * i].branches[0]))),
        prepared.summary.tokenDeltas.map((d) => d.deltaAtoms),
      ];
    };

    const cases = [
      ['one order', [[A, NONE]], [coin(A, 200n), coin(A, 201n, R)]],
      ['two orders, two tokens', [[A, NONE], [B, NONE]], [coin(A, 200n), coin(A, 201n, R), coin(B, 200n), coin(B, 201n, R)]],
      ['the maker demands the standard rules, the larger coin has none', [[A, R]], [coin(A, 200n, R), coin(A, 201n)]],
      ['the maker demands the standard rules, only coins without rules can pay', [[A, R]], [coin(A, 200n), coin(A, 5n, R)]],
      ['one maker demands rules, the other none', [[A, R], [B, NONE]], [coin(A, 200n, R), coin(A, 201n), coin(B, 200n), coin(B, 201n, R)]],
    ];
    const got = [];
    for (const [label, orders, tokenCoins] of cases) {
      const r = await run({ orders, tokenCoins }).catch((e) => [`the user is stopped: ${e.message}`]);
      got.push([label, ...r]);
    }
    assert.deepEqual(got, cases.map(([label, orders]) => [label, orders.map(([, rules]) => rules), orders.map(() => -100n)]));

    // Nobody can pay this one, whatever coins are chosen: the refusal of the contract stays the message.
    await assert.rejects(
      run({ orders: [[A, 'c9'.repeat(32)]], tokenCoins: [coin(A, 200n), coin(A, 201n, R)] }),
      /Contract VM execution failed at input 0 .*IndexedLimitOrder\.fill/,
    );
  });
});

// A9 / L6. A shop holds real tokens under rules of its own, and sends the user 1 atom under the same rules.
test('A shop\'s own rules on a token coin never decide who signs for the tokens the user buys', async () => {
  await withViteModules(async (mods) => {
    const { contractCallMod, compilerGenericMod } = mods;
    const compile = (contract, body) =>
      compilerGenericMod.compileContract(
        `pragma edition "2026.2";\npragma optimizer "v2";\ncontract ${contract} { ${body} }`,
        { contract, bindings: {} },
      );
    const shop = compile('Shop', 'function take(n: Int) { require(n > 0); }');
    const toll = compile('Toll', 'function sell() { require(this.coin.value > 0); } function release(n: Int) { require(n > 5); }');
    // The same, but it refuses a sale unless it stays on the tokens. Real transfer rules do that.
    const keep = compile('Keep', 'function sell() { for o in tx.outputs { if o.token_id == this.coin.token_id { require(o.requires_branch(this.root)); } } } function release(n: Int) { require(n > 5); }');
    const TOLL = toll.policy.root;
    const KEEP = keep.policy.root;
    const T = 'c8'.repeat(32);
    const asset = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, T);

    const run = async ({ rules = toll, held, listed, mintedUnder, underRules }) => {
      const lockTxid = 'e3'.repeat(32);
      const baitTxid = 'e4'.repeat(32);
      const txOutputsByTxid = new Map([
        [lockTxid, [{ outIdx: 0, value: 7000n, tokenId: T, branches: [rules.policy.root, shop.policy.root], paths: [[0, 1]] }]],
      ]);
      const f = await createFundedWallet(mods, {
        nativeCoins: [50_000_000n],
        tokenCoins: held.map(([value, root]) => ({ value, tokenId: T, ...(root ? { transferRulesRoot: root } : {}) })),
        txOutputsByTxid,
        mintRules: new Map(mintedUnder ? [[T, mintedUnder]] : []),
        underRules: new Map(underRules),
      });
      const origin = 'https://shop.test';
      await f.wallet.watchOriginIdentity(origin);
      const identity = deriveSlip13Identity(f.seed, origin, 0);
      const holder = compilerGenericMod.compileContract(
        'pragma edition "2026.2";\npragma optimizer "v2";\ncontract HolderWallet<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }',
        { contract: 'HolderWallet', bindings: { HolderWallet: { owner: identity.pubkey } } },
      );
      txOutputsByTxid.set(baitTxid, [
        { outIdx: 0, value: 1n, tokenId: T, branches: [rules.policy.root, holder.policy.root], paths: [[0, 1]] },
      ]);
      const sell = { artifact: rules, method: 'sell', args: {} };
      const prepared = await contractCallMod.prepareVerifiedContractCall({
        intent: {
          artifact: shop,
          method: 'take',
          args: { n: 1 },
          contractInputs: [
            { prevTxid: lockTxid, prevIndex: 0, spend: { path: [0, 1], witnesses: [sell, { artifact: shop, method: 'take', args: { n: 1 } }] } },
            ...(listed
              ? [{ prevTxid: baitTxid, prevIndex: 0, spend: { path: [0, 1], witnesses: [sell, { artifact: holder, method: 'spend', args: { signature: null } }] } }]
              : []),
          ],
          outputs: [{ value: listed ? 7001n : 7000n, asset, recipient: f.firstAddr }],
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: f.wallet,
        originSigner: { pubkey: identity.pubkey, sign: (d) => schnorr.sign(d, identity.secret, new Uint8Array(32)) },
        requestingOrigin: origin,
      });
      await prepared.execute({ broadcast: true });
      const tx = decodeLotusTransaction({ ...LOTUS_REGTEST, chainId: f.wallet.chainId }, hexToUint8(f.indexer.broadcasted.at(-1)));
      return tx.outputs.filter((o) => o.tokenId).map((o) => (o.branches.length === 1 ? 'none' : uint8ToHex(o.branches[0])));
    };

    const R = mods.walletMod.UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT;
    const [old, next] = [await upgradableRules(), await upgradableRules(new Uint8Array(32).fill(78))];
    const [OLD, NEXT] = [old.policy.root, next.policy.root];
    const other = { secret: new Uint8Array(32).fill(78) };
    const letGo = (root) => upgradeTransaction(old, T, root, { method: 'transfer' });
    const bait = { held: [[1n, TOLL]], mintedUnder: OLD };
    const kept = { rules: keep, held: [[1n, KEEP]], mintedUnder: OLD };
    const cases = [
      ['the user holds only the bait', { held: [[1n, TOLL]] }, 'none'],
      ['the page lists the bait as an input', { held: [[1000n]], listed: true }, 'none'],
      ['a token whose own rules let the coins go', { ...bait, underRules: [[TOLL, [letGo(TOLL)]]] }, 'none'],
      ['the same, the bait is listed as an input', { ...bait, underRules: [[TOLL, [letGo(TOLL)]]], listed: true }, 'none'],
      ['a token minted under the standard rules', { held: [[1n, TOLL]], mintedUnder: R }, 'none'],
      // Every mint so far carries the branch, as when only the team has minted. The branch does not ask for it.
      ['a branch that the mint only names', { held: [[1n, TOLL]], mintedUnder: TOLL }, 'none'],
      ['the same, the bait is listed as an input', { held: [[1n, TOLL]], listed: true, mintedUnder: TOLL }, 'none'],
      ['rules that stay on the tokens, a token minted under them', { ...kept, mintedUnder: KEEP }, KEEP],
      ['the same, the coin is listed as an input', { ...kept, listed: true, mintedUnder: KEEP }, KEEP],
      ['a token that upgraded to these rules', { ...kept, underRules: [[KEEP, [letGo(KEEP), upgradeTransaction(old, T, KEEP)]]] }, KEEP],
      ['a token that upgraded to them in two steps', {
        ...kept,
        underRules: [[KEEP, [upgradeTransaction(next, T, KEEP, other)]], [NEXT, [upgradeTransaction(old, T, NEXT)]]],
      }, KEEP],
      ['rules of the shop that stay on the tokens', { ...kept, mintedUnder: undefined }, 'refused'],
      ['the same, the bait is listed and the user holds real coins', { ...kept, held: [[1000n]], mintedUnder: undefined, listed: true }, 'refused'],
      ['a token that upgraded to rules that let the coins go', {
        ...kept,
        underRules: [[KEEP, [upgradeTransaction(next, T, KEEP, { method: 'transfer' })]], [NEXT, [upgradeTransaction(old, T, NEXT)]]],
      }, 'refused'],
      ['an upgrade that somebody else signed', { ...kept, underRules: [[KEEP, [upgradeTransaction(old, T, KEEP, { secret: new Uint8Array(32).fill(9) })]]] }, 'refused'],
      ['an upgrade of another token', { ...kept, underRules: [[KEEP, [upgradeTransaction(old, 'c9'.repeat(32), KEEP)]]] }, 'refused'],
      ['rules of the shop that name themselves', { ...kept, underRules: [[KEEP, [upgradeTransaction(next, T, KEEP, other)]]] }, 'refused'],
    ];
    const got = [];
    for (const [label, input, wanted] of cases) {
      const rules = await run(input).catch((e) => {
        assert.match(e.message, /Contract VM execution failed at input 0 witness 0 \(Keep\.sell\)/, label);
        return ['refused'];
      });
      if (wanted !== KEEP) {
        assert.ok(!rules.includes(TOLL) && !rules.includes(KEEP), `${label}: the shop must sign for the user's tokens`);
      }
      got.push([label, rules]);
    }
    assert.deepEqual(got, cases.map(([label, , wanted]) => [label, [wanted]]));
  });
});

test('Vase Web and Vase Mobile read a signed upgrade of transfer rules alike', async () => {
  const fixture = new URL('../../../sdk/dart/test/fixtures/v2/transfer_rules_upgrade.json', import.meta.url);
  const vector = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  const rules = await upgradableRules();
  const { tokenId, newRules } = vector;
  assert.deepEqual(vector, {
    tokenId,
    newRules,
    oldRules: rules.policy.root,
    upgrade: uint8ToHex(upgradeTransaction(rules, tokenId, newRules)),
    transfer: uint8ToHex(upgradeTransaction(rules, tokenId, newRules, { method: 'transfer' })),
  });
  const read = (wire, token = tokenId, next = newRules) => transferRules.rulesReplacedBy(LOTUS_REGTEST, hexToUint8(wire), token, next);
  assert.equal(read(vector.upgrade), vector.oldRules);
  assert.equal(read(vector.transfer), undefined);
  assert.equal(read(vector.upgrade, newRules), undefined);
  assert.equal(read(vector.upgrade, tokenId, tokenId), undefined);
});

test('A stranger\'s coins of several tokens never stop a contract that takes them all', async () => {
  await withViteModules(async (mods) => {
    const { contractCallMod, compilerGenericMod, networkMod } = mods;
    const R = mods.walletMod.UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT;
    const ids = ['a8', 'b8', 'c8'].map((b) => b.repeat(32));
    const run = async ({ attacked, joint }) => {
      const txOutputsByTxid = new Map();
      const f = await createFundedWallet(mods, {
        nativeCoins: [50_000_000n],
        tokenCoins: ids.flatMap((tokenId, i) => [
          { value: 1000n, tokenId },
          ...(attacked.includes(i) ? [{ value: 1001n, tokenId, transferRulesRoot: R }] : []),
        ]),
        txOutputsByTxid,
      });
      const maker = networkMod.lotusAddressRoot('regtest', f.thirdPartyAddr);
      const plain = (i) => `tx.outputs[${i}].exclusive_branch(maker)`;
      const bundle = compilerGenericMod.compileContract(
        `pragma edition "2026.2";\npragma optimizer "v2";\ncontract Bundle<maker: BranchRoot> { function buy(n: Int) { require(n > 0); ${
          joint ? `ok = 0; ${ids.map((_, i) => `if ${plain(i)} { ok += 1; }`).join(' ')} require(ok == 3);` : ids.map((_, i) => `require(${plain(i)});`).join(' ')
        } } }`,
        { contract: 'Bundle', bindings: { Bundle: { maker } } },
      );
      const txid = 'e5'.repeat(32);
      txOutputsByTxid.set(txid, [{ outIdx: 0, value: 4_000_000n, branches: [bundle.policy.root], paths: [[0]] }]);
      const prepared = await contractCallMod.prepareVerifiedContractCall({
        intent: {
          artifact: bundle,
          method: 'buy',
          args: { n: 1 },
          contractInputs: [{ prevTxid: txid, prevIndex: 0 }],
          outputs: [
            ...ids.map((id) => ({ value: 400n, asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, id), recipient: f.thirdPartyAddr })),
            { value: 4_000_000n, recipient: f.firstAddr },
          ],
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: f.wallet,
        originSigner: null,
        requestingOrigin: 'https://shop.test',
      });
      return prepared.summary.tokenDeltas.map((d) => d.deltaAtoms);
    };
    for (const joint of [false, true]) {
      for (const attacked of [[], [1], [0, 1], [0, 2], [0, 1, 2]]) {
        const label = `coins of ${attacked.length} tokens, the contract checks ${joint ? 'them at once' : 'one by one'}`;
        const deltas = await run({ attacked, joint }).catch((e) => assert.fail(`${label}: the user is stopped: ${e.message}`));
        assert.deepEqual(deltas, [-400n, -400n, -400n], label);
      }
    }
  });
});

test('A stranger\'s many small token coins never stop a payment or raise its fee', async () => {
  await withViteModules(async (mods) => {
    const R = mods.walletMod.UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT;
    const T = 'c6'.repeat(32);
    const own = [600n, 600n, 600n].map((value) => ({ value, tokenId: T }));
    const small = (count, value) => [
      { value: 601n, tokenId: T, transferRulesRoot: R },
      ...Array.from({ length: count }, () => ({ value, tokenId: T, transferRulesRoot: R })),
    ];
    const run = async (tokenCoins) => {
      const f = await createFundedWallet(mods, { nativeCoins: [50_000_000n], tokenCoins });
      const shop = mods.compilerGenericMod.compileContract(
        'pragma edition "2026.2";\npragma optimizer "v2";\ncontract Shop { function take(n: Int) { require(n > 0); } }',
        { contract: 'Shop', bindings: {} },
      );
      const prepared = await mods.contractCallMod.prepareVerifiedContractCall({
        intent: {
          artifact: shop,
          method: 'take',
          contractInputs: [],
          outputs: [{ value: 1500n, asset: formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, T), recipient: f.thirdPartyAddr }],
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: f.wallet,
        originSigner: null,
        requestingOrigin: 'https://shop.test',
      });
      return prepared.summary.feeAtoms;
    };
    const fee = await run(own);
    for (const [label, coins] of [['80 coins of 12', small(80, 12n)], ['300 coins of 3', small(300, 3n)]]) {
      const got = await run([...coins, ...own]).catch((e) => assert.fail(`${label}: the user is stopped: ${e.message}`));
      assert.equal(got, fee, `${label}: the user pays a higher fee`);
    }
  });
});
