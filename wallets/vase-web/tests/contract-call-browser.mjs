import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { ChronikClient } from '@givelotus/chronik-client';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  formatLotusTokenCaip19,
} from '@givelotus/browser-connect';
import { compileContract } from '@givelotus/compiler/generic';
import {
  finalizeTransactionCall,
  prepareTransactionCall,
} from '@givelotus/compiler/transaction-runtime';
import { stateHash, vmNumber } from '@givelotus/compiler/vm';
import {
  LOTUS_REGTEST,
  LOTUS_SEQUENCE_FINAL,
  decodeLotusAddress,
  decodeLotusBlock,
  decodeLotusTransaction,
  encodeLotusAddress,
  lotusBranchLeaf,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { chromium } from 'playwright';
import { checkIdentity, chronikUrl, rpc } from '../scripts/lab-node.mjs';
import { formatGroupedExactXpi } from '../src/display-xpi.js';
import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  lotusHolderWalletProgram,
} from '../src/lotus-wallet/transfer-rules.js';

const identity = await checkIdentity();
const rpcOrder = identity.rpcGenesis === identity.chronikGenesis ? 'native' : 'reverse-native';
const chronik = new ChronikClient({ baseUrl: chronikUrl, coreHashOrder: rpcOrder });
const vase = new URL(`http://127.0.0.1:${Number(process.env.VITE_VASE_LIVE_PORT ?? 4181)}`);
const dappPort = Number(process.env.VASE_CONTRACT_CALL_DAPP_PORT ?? 4189);
const dappOrigin = `http://127.0.0.1:${dappPort}`;
const password = 'Disposable contract-call browser password';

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

const FIXED_SUPPLY_TOKEN_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
token FixedSupplyToken<
  seed_txid: TxId,
  seed_vout: Int,
  total_supply: Amount,
  transfer_rules: ContractRootHash
> {
  function issue(amount: Amount) {
    require(amount == total_supply);
    seed_spent = 0;
    for inp in tx.inputs {
      if inp.is_spend && inp.txid == seed_txid && inp.vout == seed_vout {
        seed_spent += 1;
      }
    }
    require(seed_spent == 1);
    for out in tx.outputs {
      if out.token_id == this.root {
        require(out.requires_branch(transfer_rules));
        require(!out.exclusive_branch(transfer_rules));
      }
    }
  }
}`;

const AUTHORITY_TOKEN_SOURCE = `pragma edition "2026.5";
token AuthorityToken<seed_txid: TxId, seed_vout: Int, total_supply: Amount> {
  function issue(amount: Amount) {
    require(amount == total_supply);
    seen = 0;
    for inp in tx.inputs {
      if inp.is_spend && inp.txid == seed_txid && inp.vout == seed_vout {
        seen += 1;
      }
    }
    require(seen == 1);
  }
}`;

const ACYCLIC_RESERVE_SOURCE = `pragma edition "2026.5";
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

const ACYCLIC_CONTROLLER_SOURCE = `pragma edition "2026.5";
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

const HOLDER_WALLET_SOURCE = `pragma edition "2026.2";
pragma optimizer "v2";
contract HolderWallet<owner: PublicKey> {
  function spend(signature: Signature) {
    require(checksig(signature, owner));
  }
}`;

function toRpcTxid(wireTxid) {
  return chronik.coreHashFromDigest(wireTxid);
}

async function waitChronikSynced(targetHeight) {
  const want = BigInt(targetHeight);
  for (let attempt = 0; attempt < 150; attempt++) {
    const status = await chronik.status();
    if (
      status.ready &&
      status.indexedAnchor &&
      status.indexedAnchor.height >= want &&
      status.feeRate &&
      status.feeRate.height >= want &&
      status.dustLimitAtoms
    ) {
      return status;
    }
    await delay(100);
  }
  throw new Error(`Chronik did not reach height ${targetHeight} in time.`);
}

async function quotedIntent(chainId) {
  const tip = await rpc('getblockcount');
  const status = await waitChronikSynced(tip);
  return {
    profile: 'P01-P02-P03-candidate-2026-10-14',
    chainId,
    fee: {
      parameters: {
        relayAtomsPerKcu: status.feeRate.atomsPerKcu,
        floorAtomsPerKcu: status.feeRate.floorAtomsPerKcu,
        dustLimitAtoms: status.dustLimitAtoms,
      },
    },
  };
}

const dappHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Contract Call Regtest dApp</title></head>
<body>
  <button id="send-btn" type="button">Send contractCall</button>
  <script>
    window.__callResult = null;
    window.__callRequest = null;
    document.getElementById('send-btn').addEventListener('click', () => {
      window.__callResult = null;
      const req = window.__callRequest;
      const vaseOrigin = ${JSON.stringify(vase.origin)};
      const connectUrl = vaseOrigin + '/connect#origin=' + encodeURIComponent(location.origin);
      const popup = window.open(connectUrl, 'vase-connect', 'width=460,height=740');
      const onReady = (event) => {
        if (event.origin !== vaseOrigin || event.source !== popup) return;
        if (!event.data || event.data.protocol !== 'browser-connect/1' || event.data.type !== 'wallet-ready') return;
        window.removeEventListener('message', onReady);
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = ({ data }) => {
          if (data && data.type === 'handshake-ack') {
            port1.postMessage(req);
          } else if (data && data.id === req.id) {
            window.__callResult = data;
            port1.close();
          }
        };
        port1.start();
        popup.postMessage(
          {
            protocol: 'browser-connect/1',
            type: 'handshake-init',
            requestedChains: req.requestedChains || (req.caip2 ? [req.caip2] : []),
          },
          vaseOrigin,
          [port2],
        );
      };
      window.addEventListener('message', onReady);
    });
  </script>
</body>
</html>`;

const dappServer = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(dappHtml);
});
await new Promise((resolve, reject) => {
  dappServer.once('error', reject);
  dappServer.listen(dappPort, '127.0.0.1', resolve);
});

let browser;
try {
  const discovery = await rpc('getchainconfig');
  const chainId = discovery.chain.chainid;
  const chain = {
    ...LOTUS_REGTEST,
    chainId,
    hash: { ...LOTUS_REGTEST.hash, tagPrefix: 'Lotus/' },
  };

  // Operator / maker key (separate from the browser Vase wallet)
  const operatorSecret = new Uint8Array(32);
  operatorSecret[31] = 29;
  const operatorPubHex = bytesToHex(schnorr.getPublicKey(operatorSecret));
  const operatorPayment = compileContract(
    'contract OperatorPayment<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }',
    { contract: 'OperatorPayment', bindings: { OperatorPayment: { owner: operatorPubHex } } },
  );
  const operatorRoot = operatorPayment.policy.root;
  const operatorAddr = encodeLotusAddress(chain, 0, hexToBytes(operatorRoot));
  const operatorNative = (value) => ({ flags: 0, value, branches: [operatorRoot], paths: [[0]] });
  const operatorSpend = (prevTxid, prevIndex, coin) => ({
    kind: 'spend',
    prevTxid,
    prevIndex,
    sequence: LOTUS_SEQUENCE_FINAL,
    coin,
    pathIndex: 0,
    witnesses: [{ artifact: operatorPayment, methodName: 'spend', args: { signature: null } }],
  });
  const signOperator = (plan) =>
    finalizeTransactionCall(
      plan,
      Object.fromEntries(
        plan.requests.map((r) => [r.key, schnorr.sign(hexToBytes(r.digest), operatorSecret, new Uint8Array(32))]),
      ),
    );
  const broadcastAndMine = async (final) => {
    const rpcId = toRpcTxid(final.txid);
    const [accept] = await rpc('testmempoolaccept', [[bytesToHex(final.wire)]]);
    assert.equal(accept.allowed, true, `Setup tx rejected: ${JSON.stringify(accept)}`);
    const broadcastReply = await chronik.broadcastTx(final.wire);
    assert.equal(broadcastReply.txid, rpcId);
    const [blockHash] = await rpc('generatetoaddress', [1, operatorAddr]);
    const block = await rpc('getblock', [blockHash]);
    assert.ok(block.tx.includes(rpcId), 'Setup tx was not mined');
    await waitChronikSynced(block.height);
    return block;
  };

  // Launch Chromium and create a fresh Vase Web wallet
  browser = await chromium.launch({ executablePath: process.env.VASE_CHROMIUM_PATH || undefined });
  const context = await browser.newContext({ viewport: { width: 960, height: 820 } });
  const walletPage = await context.newPage();
  const browserErrors = [];
  walletPage.on('pageerror', (err) => browserErrors.push(err.message));

  await walletPage.goto(new URL('/', vase).href);
  try {
    await walletPage.getByLabel('Wallet password', { exact: true }).waitFor({ timeout: 15_000 });
  } catch (err) {
    const bodyText = await walletPage.locator('body').innerText().catch(() => '');
    throw new Error(`Wallet password field did not appear. Body:\n${bodyText}\nErrors:\n${browserErrors.join('\n')}`, { cause: err });
  }
  await walletPage.getByLabel('Wallet password', { exact: true }).fill(password);
  await walletPage.getByLabel('Confirm password', { exact: true }).fill(password);
  await walletPage.getByRole('button', { name: 'Create wallet', exact: true }).click();
  await walletPage.getByText(/0(?:\.00)? XPI/).first().waitFor({ timeout: 30_000 });
  await walletPage.getByRole('button', { name: /Receive/ }).first().click();
  const addressTab = walletPage.getByRole('tab', { name: 'Address', exact: true });
  if (await addressTab.count()) await addressTab.click();
  await walletPage.getByRole('button', { name: /Show full/ }).first().click();
  const walletAddr = await walletPage.getByLabel('Full receiving address').inputValue();
  const decodedWalletAddr = decodeLotusAddress(LOTUS_REGTEST, walletAddr);
  assert.equal(decodedWalletAddr.ok, true);
  const walletRoot = bytesToHex(decodedWalletAddr.value.root);

  // Mine mature coinbases: 2 for operator, then 101 blocks to operator so Vase receives
  // one exact 2.0 XPI UTXO below (making HolderWallet balance & spend proofs deterministic).
  const opBlocks = await rpc('generatetoaddress', [2, operatorAddr]);
  await rpc('generatetoaddress', [101, operatorAddr]);
  await waitChronikSynced(await rpc('getblockcount'));

  const readCoinbase = async (blockHash) => {
    const rawBlock = await rpc('getblock', [blockHash, 0]);
    const [{ transaction: cb }] = decodeLotusBlock(chain, hexToBytes(rawBlock)).transactions;
    const txid = bytesToHex(lotusTransactionIdentities(chain, cb).txid);
    return { txid, value: cb.outputs[0].value };
  };
  const cb0 = await readCoinbase(opBlocks[0]);
  const cb1 = await readCoinbase(opBlocks[1]);

  // Compile contracts with REAL bindings (zero placeholders)
  const stdRulesArt = compileContract(STANDARD_TRANSFER_RULES_SOURCE, {
    contract: 'StandardTransferRules',
    bindings: { StandardTransferRules: {} },
  });
  const rulesRoot = stdRulesArt.policy.root;
  assert.equal(rulesRoot, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);

  // TokenA: canonical FixedSupplyToken minted from cb0 with StandardTransferRules
  const tokenAArt = compileContract(FIXED_SUPPLY_TOKEN_SOURCE, {
    contract: 'FixedSupplyToken',
    bindings: {
      FixedSupplyToken: {
        seed_txid: cb0.txid,
        seed_vout: 0n,
        total_supply: 10_000n,
        transfer_rules: rulesRoot,
      },
    },
  });
  const tokenAId = tokenAArt.policy.root;
  const tokenACaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenAId);

  // AuthToken: 1-unit pool authority token minted from cb1
  const authTokenArt = compileContract(AUTHORITY_TOKEN_SOURCE, {
    contract: 'AuthorityToken',
    bindings: {
      AuthorityToken: {
        seed_txid: cb1.txid,
        seed_vout: 0n,
        total_supply: 1n,
      },
    },
  });
  const authTokenId = authTokenArt.policy.root;
  const authTokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, authTokenId);

  const reserveArt = compileContract(ACYCLIC_RESERVE_SOURCE, {
    contract: 'AcyclicReserve',
    bindings: { AcyclicReserve: { auth_token: authTokenId } },
  });
  const controllerArt = compileContract(ACYCLIC_CONTROLLER_SOURCE, {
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
  const orderArt = compileContract(TOKEN_LIMIT_ORDER_SOURCE, {
    contract: 'TokenLimitOrder',
    bindings: {
      TokenLimitOrder: {
        maker: operatorPubHex,
        maker_payout: operatorRoot,
        quote_token: tokenAId,
        quote_rules: rulesRoot,
        price_num: 4n,
        price_den: 5000n,
        min_fill: 100_000n,
      },
    },
  });

  // Setup Tx 1: Mint 10_000 TokenA ->
  //   out 0: 2_000 TokenA to AMM Reserve1 ([rulesRoot, reserveRoot], [[0, 1]])
  //   out 1: 1_000 TokenA to Vase Wallet ([rulesRoot, walletRoot], [[0, 1]])
  //   out 2: 7_000 TokenA to Operator ([rulesRoot, operatorRoot], [[0, 1]])
  const mintTokenAPlan = prepareTransactionCall({
    ...(await quotedIntent(chainId)),
    inputs: [
      operatorSpend(cb0.txid, 0, operatorNative(cb0.value)),
      { kind: 'mint', artifact: tokenAArt, methodName: 'issue', args: {} },
    ],
    outputs: [
      { flags: 1, value: 2_000n, tokenId: tokenAId, branches: [rulesRoot, reserveArt.policy.root], paths: [[0, 1]] },
      { flags: 1, value: 1_000n, tokenId: tokenAId, branches: [rulesRoot, walletRoot], paths: [[0, 1]] },
      { flags: 1, value: 7_000n, tokenId: tokenAId, branches: [rulesRoot, operatorRoot], paths: [[0, 1]] },
    ],
    change: { output: operatorNative(0n) },
  });
  const mintTokenATx = signOperator(mintTokenAPlan);
  await broadcastAndMine(mintTokenATx);

  // Setup Tx 2: Mint 1 AuthToken & fund AMM Controller, AMM Reserve0 (XPI), TokenLimitOrder (XPI),
  // and Vase wallet's exact 2_000_000 XPI (2.0 XPI) initial balance ->
  //   out 0: 1 AuthToken at Controller ([controllerRoot], [[0]])
  //   out 1: 1_000_000 XPI at Reserve0 ([reserveRoot], [[0]])
  //   out 2: 1_000_000 XPI at TokenLimitOrder ([orderRoot], [[0]])
  //   out 3: 2_000_000 XPI at Vase Wallet ([walletRoot], [[0]])
  const setupPoolAndOrderPlan = prepareTransactionCall({
    ...(await quotedIntent(chainId)),
    inputs: [
      operatorSpend(cb1.txid, 0, operatorNative(cb1.value)),
      { kind: 'mint', artifact: authTokenArt, methodName: 'issue', args: {} },
    ],
    outputs: [
      { flags: 1, value: 1n, tokenId: authTokenId, branches: [controllerArt.policy.root], paths: [[0]] },
      { flags: 0, value: 1_000_000n, branches: [reserveArt.policy.root], paths: [[0]] },
      { flags: 0, value: 1_000_000n, branches: [orderArt.policy.root], paths: [[0]] },
      { flags: 0, value: 2_000_000n, branches: [walletRoot], paths: [[0]] },
    ],
    change: { output: operatorNative(0n) },
  });
  const setupPoolAndOrderTx = signOperator(setupPoolAndOrderPlan);
  await broadcastAndMine(setupPoolAndOrderTx);

  // Open dApp page in same browser context
  const dappPage = await context.newPage();
  dappPage.on('pageerror', (err) => browserErrors.push(err.message));
  await dappPage.goto(dappOrigin);

  async function sendRequestViaPopup(
    request,
    { expectApproval = true, approveLabel = 'Approve', inspectApproval, decline = false } = {},
  ) {
    await dappPage.evaluate((req) => {
      window.__callRequest = req;
      window.__callResult = null;
    }, request);

    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      dappPage.getByRole('button', { name: 'Send contractCall' }).click(),
    ]);
    popup.on('pageerror', (err) => browserErrors.push(`popup pageerror: ${err.message}`));

    // Wait for either password unlock or approval sheet or immediate response
    const pwInput = popup.getByLabel('Wallet password', { exact: true });
    const approveBtn = popup.getByRole('button', { name: approveLabel, exact: true });
    const waitResult = dappPage
      .waitForFunction(() => window.__callResult, { timeout: 30_000 })
      .then((h) => h.jsonValue());

    // Unlock popup if locked
    let race = await Promise.race([
      pwInput.waitFor({ timeout: 20_000 }).then(() => 'locked'),
      approveBtn.waitFor({ timeout: 20_000 }).then(() => 'approval'),
      waitResult.then((r) => ({ kind: 'done', result: r })),
    ]);

    if (race === 'locked') {
      await pwInput.fill(password);
      await popup.getByRole('button', { name: 'Unlock wallet', exact: true }).click();
      race = await Promise.race([
        approveBtn.waitFor({ timeout: 30_000 }).then(() => 'approval'),
        waitResult.then((r) => ({ kind: 'done', result: r })),
      ]);
    }

    if (expectApproval) {
      if (typeof race === 'object' && race.kind === 'done') {
        throw new Error(
          `Expected approval sheet (${approveLabel}), but call finished early with ${JSON.stringify(race.result)}. Browser errors: ${browserErrors.join(' | ')}`,
        );
      }
      if (inspectApproval) {
        await inspectApproval(popup);
      }
      await (decline ? popup.getByRole('button', { name: 'Cancel', exact: true }) : approveBtn).click();
    }

    const response = typeof race === 'object' && race.kind === 'done' ? race.result : await waitResult;
    if (!popup.isClosed()) {
      await popup.close().catch(() => {});
    }
    return response;
  }
  const sendContractCallViaPopup = (request, opts) => sendRequestViaPopup(request, opts);

  // -------------------------------------------------------------------------
  // TEST 1: 3-contract-input AMM swap (with HAS_STATE, [R, reserve] path [0,1],
  // AND a deliberately spoofed page coin on input 2 that Vase MUST ignore!)
  // -------------------------------------------------------------------------
  const oldX = 1_000_000n;
  const oldY = 2_000n;
  const dx = 250_000n;
  const dy = 400n;
  const nextStateHex = bytesToHex(stateHash([vmNumber(oldX + dx, 16), vmNumber(oldY - dy, 16)]));

  const swapRequest = {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'regtest-amm-3-input',
    method: 'wallet_fulfillIntent',
    caip2: LOTUS_REGTEST_CAIP2,
    broadcast: true,
    intent: {
      kind: 'contractCall',
      artifact: controllerArt,
      method: 'swap',
      contractInputs: [
        {
          prevTxid: setupPoolAndOrderTx.txid,
          prevIndex: 0,
          spend: {
            path: [0],
            witnesses: [
              {
                artifact: controllerArt,
                method: 'swap',
                args: {
                  old_x: oldX.toString(),
                  old_y: oldY.toString(),
                  dx: dx.toString(),
                  dy: dy.toString(),
                },
              },
            ],
          },
        },
        {
          prevTxid: setupPoolAndOrderTx.txid,
          prevIndex: 1,
          spend: {
            path: [0],
            witnesses: [{ artifact: reserveArt, method: 'release', args: {} }],
          },
        },
        {
          prevTxid: mintTokenATx.txid,
          prevIndex: 0,
          // Deliberately spoofed page coin: wrong value & wrong branch! Must be ignored.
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
          value: '1',
          asset: authTokenCaip19,
          branches: [controllerArt.policy.root],
          paths: [[0]],
          stateRoot: nextStateHex,
        },
        {
          value: (oldX + dx).toString(),
          branches: [reserveArt.policy.root],
          paths: [[0]],
        },
        {
          value: (oldY - dy).toString(),
          asset: tokenACaip19,
          branches: [rulesRoot, reserveArt.policy.root],
          paths: [[0, 1]],
        },
        {
          value: dy.toString(),
          asset: tokenACaip19,
          recipient: walletAddr,
        },
      ],
      maxFeeAtoms: '1000000',
    },
  };

  let swapApprovalText = '';
  const swapResp = await sendContractCallViaPopup(swapRequest, {
    expectApproval: true,
    inspectApproval: async (popup) => {
      await popup.getByRole('heading', { name: /Buy 400 units of .* for 0\.5 XPI/ }).waitFor();
      swapApprovalText = await popup.locator('.checkout-summary-card').innerText();
      // Assert approval sheet displays both net XPI outflow and net +400 token gain!
      assert.match(swapApprovalText, /Your XPI change/);
      assert.match(swapApprovalText, /-0\.\d+ XPI/);
      assert.match(swapApprovalText, /\+400 units/);
    },
  });
  assert.ok(swapResp.result?.txid, `Expected 3-input AMM swap success, got ${JSON.stringify(swapResp)}`);

  const swapRpcTxid = swapResp.result.txid;
  const swapMempool = await rpc('getrawmempool');
  assert.ok(swapMempool.includes(swapRpcTxid), '3-input AMM swap must be in regtest mempool');
  const [swapBlockHash] = await rpc('generatetoaddress', [1, operatorAddr]);
  const swapBlock = await rpc('getblock', [swapBlockHash]);
  assert.ok(swapBlock.tx.includes(swapRpcTxid), '3-input AMM swap must be mined');
  await waitChronikSynced(swapBlock.height);

  const swapMinedRaw = hexToBytes(await rpc('getrawtransaction', [swapRpcTxid]));
  const swapDecoded = decodeLotusTransaction(LOTUS_REGTEST, swapMinedRaw);
  assert.equal(swapDecoded.inputs.length, 4, '3 contract inputs + 1 wallet XPI funding input');
  assert.equal(swapDecoded.inputs[2].witnesses.length, 2, 'Reserve1 spends [StandardTransferRules, AcyclicReserve]');
  assert.equal(bytesToHex(swapDecoded.outputs[0].stateRoot), nextStateHex);
  assert.deepEqual(swapDecoded.outputs[3].branches.map(bytesToHex), [rulesRoot, walletRoot]);
  assert.deepEqual(swapDecoded.outputs[3].paths, [[0, 1]]);
  assert.equal(swapDecoded.outputs[3].value, dy);
  // Assert shown net XPI delta matches built tx exactly!
  const swapFee = (await chronik.tx(swapRpcTxid)).inputs.reduce((s, i) => s + i.sats, 0n)
    - (await chronik.tx(swapRpcTxid)).outputs.reduce((s, o) => s + o.sats, 0n);
  assert.ok(
    swapApprovalText.includes(`-${formatGroupedExactXpi(dx + swapFee)}`),
    `Expected exact XPI delta -${formatGroupedExactXpi(dx + swapFee)} in approval sheet:\n${swapApprovalText}`,
  );

  // -------------------------------------------------------------------------
  // TEST 2: Token-funded Limit-Order Fill (wallet funds 400 TokenA from its
  // ruled 1_000 TokenA coin, creates 600 TokenA change by token-output rule!)
  // -------------------------------------------------------------------------
  const fillAmount = 500_000n;
  const makerPay = 400n;
  const orderFillRequest = {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'regtest-limit-order-fill',
    method: 'wallet_fulfillIntent',
    caip2: LOTUS_REGTEST_CAIP2,
    broadcast: true,
    intent: {
      kind: 'contractCall',
      artifact: orderArt,
      method: 'fill',
      contractInputs: [
        {
          prevTxid: setupPoolAndOrderTx.txid,
          prevIndex: 2,
          spend: {
            path: [0],
            witnesses: [
              {
                artifact: orderArt,
                method: 'fill',
                args: { fill_amount: fillAmount.toString(), payout_idx: '0', remainder_idx: '1' },
              },
            ],
          },
        },
      ],
      outputs: [
        { value: makerPay.toString(), asset: tokenACaip19, recipient: operatorAddr },
        { value: '500000', branches: [orderArt.policy.root], paths: [[0]] },
        { value: fillAmount.toString(), recipient: walletAddr },
      ],
      maxFeeAtoms: '1000000',
    },
  };

  let orderApprovalText = '';
  const orderResp = await sendContractCallViaPopup(orderFillRequest, {
    expectApproval: true,
    inspectApproval: async (popup) => {
      await popup.getByRole('heading', { name: /Sell 400 units of .* for 0\.5 XPI/ }).waitFor();
      orderApprovalText = await popup.locator('.checkout-summary-card').innerText();
      // Assert approval sheet displays positive net XPI gain AND -400 token outflow!
      assert.match(orderApprovalText, /Your XPI change/);
      assert.match(orderApprovalText, /\+0\.\d+ XPI/);
      assert.match(orderApprovalText, /-400 units/);
    },
  });
  assert.ok(orderResp.result?.txid, `Expected token-funded limit-order fill success, got ${JSON.stringify(orderResp)}`);

  const orderRpcTxid = orderResp.result.txid;
  const orderMempool = await rpc('getrawmempool');
  assert.ok(orderMempool.includes(orderRpcTxid), 'Limit-order fill must be in regtest mempool');
  const [orderBlockHash] = await rpc('generatetoaddress', [1, operatorAddr]);
  const orderBlock = await rpc('getblock', [orderBlockHash]);
  assert.ok(orderBlock.tx.includes(orderRpcTxid), 'Limit-order fill must be mined');
  await waitChronikSynced(orderBlock.height);

  const orderMinedRaw = hexToBytes(await rpc('getrawtransaction', [orderRpcTxid]));
  const orderDecoded = decodeLotusTransaction(LOTUS_REGTEST, orderMinedRaw);
  assert.equal(orderDecoded.inputs.length, 3, '1 order input + 1 wallet ruled token input + 1 wallet XPI fee input');
  assert.equal(orderDecoded.inputs[1].witnesses.length, 2, 'wallet ruled token coin spent via [StandardTransferRules, keyhash]');
  assert.deepEqual(orderDecoded.outputs[0].branches.map(bytesToHex), [rulesRoot, operatorRoot]);
  assert.deepEqual(orderDecoded.outputs[0].paths, [[0, 1]]);
  assert.equal(orderDecoded.outputs[0].value, makerPay);
  // Output 3 is wallet token change (1_000 - 400 = 600) obeying token-output rule!
  assert.equal(orderDecoded.outputs[3].value, 600n);
  assert.equal(bytesToHex(orderDecoded.outputs[3].tokenId), tokenAId);
  assert.equal(bytesToHex(orderDecoded.outputs[3].branches[0]), rulesRoot);
  assert.deepEqual(orderDecoded.outputs[3].paths, [[0, 1]]);
  const orderFee = (await chronik.tx(orderRpcTxid)).inputs.reduce((s, i) => s + i.sats, 0n)
    - (await chronik.tx(orderRpcTxid)).outputs.reduce((s, o) => s + o.sats, 0n);
  assert.ok(
    orderApprovalText.includes(`+${formatGroupedExactXpi(fillAmount - orderFee)}`),
    `Expected exact XPI delta +${formatGroupedExactXpi(fillAmount - orderFee)} in approval sheet:\n${orderApprovalText}`,
  );

  // -------------------------------------------------------------------------
  // TEST 3a: Spoofed page-supplied coin differing from chain (remainder is
  // 500_000 XPI on chain, page claims 900_000 XPI) -> MUST BE REFUSED!
  // -------------------------------------------------------------------------
  const mempoolBeforeRejects = await rpc('getrawmempool');
  const spoofedResp = await sendContractCallViaPopup(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'regtest-reject-spoofed-coin',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      broadcast: true,
      intent: {
        kind: 'contractCall',
        artifact: orderArt,
        method: 'fill',
        contractInputs: [
          {
            prevTxid: orderResp.result.txid,
            prevIndex: 1,
            coin: { value: '900000', branches: [orderArt.policy.root], paths: [[0]] },
            spend: {
              path: [0],
              witnesses: [
                {
                  artifact: orderArt,
                  method: 'fill',
                  args: { fill_amount: '700000', payout_idx: '0', remainder_idx: '1' },
                },
              ],
            },
          },
        ],
        outputs: [
          { value: '560', asset: tokenACaip19, recipient: operatorAddr },
          { value: '200000', branches: [orderArt.policy.root], paths: [[0]] },
          { value: '700000', recipient: walletAddr },
        ],
        maxFeeAtoms: '1000000',
      },
    },
    { expectApproval: false },
  );
  assert.equal(spoofedResp.error?.code, 'invalid_request', `Expected refusal for spoofed coin, got ${JSON.stringify(spoofedResp)}`);

  // -------------------------------------------------------------------------
  // TEST 3b: 100_000 atoms of the order coin go to operatorAddr while the user's
  // balance goes up. The screen names the amount; declined, nothing is sent.
  // -------------------------------------------------------------------------
  const thirdPartyResp = await sendContractCallViaPopup(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'regtest-decline-pays-others',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      broadcast: true,
      intent: {
        kind: 'contractCall',
        artifact: orderArt,
        method: 'fill',
        contractInputs: [
          {
            prevTxid: orderResp.result.txid,
            prevIndex: 1,
            spend: {
              path: [0],
              witnesses: [
                {
                  artifact: orderArt,
                  method: 'fill',
                  args: { fill_amount: '300000', payout_idx: '0', remainder_idx: '1' },
                },
              ],
            },
          },
        ],
        outputs: [
          { value: '240', asset: tokenACaip19, recipient: operatorAddr },
          { value: '200000', branches: [orderArt.policy.root], paths: [[0]] },
          { value: '200000', recipient: walletAddr },
          { value: '100000', recipient: operatorAddr },
        ],
        maxFeeAtoms: '1000000',
      },
    },
    {
      decline: true,
      inspectApproval: async (popup) => {
        const line = popup.getByTestId('contract-term').filter({ hasText: 'Goes to someone else or to another contract' });
        assert.match(await line.innerText(), /0\.1 XPI/);
      },
    },
  );
  assert.equal(thirdPartyResp.error?.code, 'user_rejected', `Expected the user to decline, got ${JSON.stringify(thirdPartyResp)}`);

  assert.deepEqual(await rpc('getrawmempool'), mempoolBeforeRejects, 'Refused and declined calls must never broadcast');

  // -------------------------------------------------------------------------
  // TEST 4: Sign in to dappOrigin -> fund LimitOrder bound to SLIP-13 identity
  // key -> cancel to HolderWallet<identityPubkey> -> verify balance -> spend
  // HolderWallet payout on-chain, all from Vase!
  // -------------------------------------------------------------------------
  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + 300_000).toISOString();
  const authResp = await sendRequestViaPopup(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'regtest-sign-in',
      method: 'wallet_authenticate',
      action: 'login',
      nonce: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      issuedAt: nowIso,
      expiresAt: expIso,
      requestedChains: [LOTUS_REGTEST_CAIP2],
    },
    { expectApproval: true, approveLabel: 'Sign in' },
  );
  const identityPubHex = authResp.result?.pubkey?.toLowerCase();
  assert.match(identityPubHex ?? '', /^[0-9a-f]{64}$/, `Expected 32-byte SLIP-13 pubkey, got ${JSON.stringify(authResp)}`);

  const holderArt = compileContract(HOLDER_WALLET_SOURCE, {
    contract: 'HolderWallet',
    bindings: { HolderWallet: { owner: identityPubHex } },
  });
  const expectedHolderProgram = lotusHolderWalletProgram(hexToBytes(identityPubHex));
  assert.equal(
    holderArt.policy.root,
    bytesToHex(lotusBranchLeaf(chain, expectedHolderProgram)),
    'Compiled HolderWallet root must match lotusHolderWalletProgram',
  );

  const identityOrderArt = compileContract(TOKEN_LIMIT_ORDER_SOURCE, {
    contract: 'TokenLimitOrder',
    bindings: {
      TokenLimitOrder: {
        maker: identityPubHex,
        maker_payout: holderArt.policy.root,
        quote_token: tokenAId,
        quote_rules: rulesRoot,
        price_num: 4n,
        price_den: 5000n,
        min_fill: 100_000n,
      },
    },
  });

  // 4a. Fund the identity-key LimitOrder with 1_200_000 atoms (1.2 XPI) from Vase.
  const identityOrderValue = 1_200_000n;
  const fundOrderResp = await sendContractCallViaPopup(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'regtest-identity-order-fund',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      broadcast: true,
      intent: {
        kind: 'contractCall',
        artifact: identityOrderArt,
        method: 'cancel',
        outputs: [
          { value: identityOrderValue.toString(), branches: [identityOrderArt.policy.root], paths: [[0]] },
        ],
        maxFeeAtoms: '1000000',
      },
    },
    { expectApproval: true },
  );
  assert.ok(fundOrderResp.result?.txid, `Expected identity LimitOrder fund success, got ${JSON.stringify(fundOrderResp)}`);
  const fundOrderRpcTxid = fundOrderResp.result.txid;
  const [fundOrderBlockHash] = await rpc('generatetoaddress', [1, operatorAddr]);
  const fundOrderBlock = await rpc('getblock', [fundOrderBlockHash]);
  assert.ok(fundOrderBlock.tx.includes(fundOrderRpcTxid), 'Identity LimitOrder fund tx must be mined');
  await waitChronikSynced(fundOrderBlock.height);

  // 4b. Cancel the identity-key LimitOrder from Vase, paying 1.2 XPI to HolderWallet<identityPubHex>.
  let cancelApprovalText = '';
  const cancelOrderResp = await sendContractCallViaPopup(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'regtest-identity-order-cancel',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      broadcast: true,
      intent: {
        kind: 'contractCall',
        artifact: identityOrderArt,
        method: 'cancel',
        contractInputs: [
          {
            prevTxid: fundOrderResp.result.txid,
            prevIndex: 0,
            spend: {
              path: [0],
              witnesses: [
                {
                  artifact: identityOrderArt,
                  method: 'cancel',
                  args: { maker_sig: null },
                },
              ],
            },
          },
        ],
        outputs: [
          { value: identityOrderValue.toString(), branches: [holderArt.policy.root], paths: [[0]] },
        ],
        maxFeeAtoms: '1000000',
      },
    },
    {
      expectApproval: true,
      inspectApproval: async (popup) => {
        await popup.getByRole('heading', { name: /Cancel order and reclaim 1\.2 XPI|Receive 1\.\d+ XPI from contract/ }).waitFor();
        cancelApprovalText = await popup.locator('.checkout-summary-card').innerText();
        // HolderWallet<identityPubHex> is wallet-owned: net XPI change is positive (+1.2 XPI - fee)!
        assert.match(cancelApprovalText, /Your XPI change/);
        assert.match(cancelApprovalText, /\+1\.\d+ XPI/);
      },
    },
  );
  assert.ok(cancelOrderResp.result?.txid, `Expected identity LimitOrder cancel success, got ${JSON.stringify(cancelOrderResp)}`);
  const cancelOrderRpcTxid = cancelOrderResp.result.txid;
  const [cancelOrderBlockHash] = await rpc('generatetoaddress', [1, operatorAddr]);
  const cancelOrderBlock = await rpc('getblock', [cancelOrderBlockHash]);
  assert.ok(cancelOrderBlock.tx.includes(cancelOrderRpcTxid), 'Identity LimitOrder cancel tx must be mined');
  await waitChronikSynced(cancelOrderBlock.height);

  // 4c. Reload the Vase wallet tab and verify the HolderWallet payout shows in the displayed balance!
  await walletPage.reload();
  const walletPw = walletPage.getByLabel('Wallet password', { exact: true });
  if (await walletPw.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await walletPw.fill(password);
    await walletPage.getByRole('button', { name: 'Unlock wallet', exact: true }).click();
  }
  const fundOrderTxInfo = await chronik.tx(fundOrderRpcTxid);
  const fundOrderFee =
    fundOrderTxInfo.inputs.reduce((s, i) => s + i.sats, 0n)
    - fundOrderTxInfo.outputs.reduce((s, o) => s + o.sats, 0n);
  const cancelOrderTxInfo = await chronik.tx(cancelOrderRpcTxid);
  const cancelOrderFee =
    cancelOrderTxInfo.inputs.reduce((s, i) => s + i.sats, 0n)
    - cancelOrderTxInfo.outputs.reduce((s, o) => s + o.sats, 0n);
  const expectedBalanceAtoms =
    2_000_000n - dx - swapFee + fillAmount - orderFee - fundOrderFee - cancelOrderFee;
  assert.ok(
    expectedBalanceAtoms > 1_200_000n,
    `Expected total balance including HolderWallet payout > 1.2 XPI, got ${expectedBalanceAtoms}`,
  );
  const expectedBalanceText = formatGroupedExactXpi(expectedBalanceAtoms);
  await walletPage.waitForFunction(
    (want) => document.querySelector('#live-balance')?.getAttribute('title')?.includes(want),
    expectedBalanceText,
    { timeout: 20_000 },
  );

  // 4d. Spend 1.0 XPI from Vase via payment intent — HD balance alone (< 0.7 XPI) is insufficient,
  // proving Vase spends the HolderWallet<identityPubHex> UTXO (cancelOrderResp.result.txid:0)!
  const spendHolderResp = await sendRequestViaPopup(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'regtest-spend-holder-wallet',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      broadcast: true,
      intent: {
        kind: 'payment',
        recipient: operatorAddr,
        amountAtoms: '1000000',
      },
    },
    { expectApproval: true, approveLabel: 'Pay' },
  );
  assert.ok(spendHolderResp.result?.txid, `Expected HolderWallet spend success, got ${JSON.stringify(spendHolderResp)}`);
  const spendHolderRpcTxid = spendHolderResp.result.txid;
  const [spendHolderBlockHash] = await rpc('generatetoaddress', [1, operatorAddr]);
  const spendHolderBlock = await rpc('getblock', [spendHolderBlockHash]);
  assert.ok(spendHolderBlock.tx.includes(spendHolderRpcTxid), 'HolderWallet spend tx must be mined');
  await waitChronikSynced(spendHolderBlock.height);

  const spendHolderRaw = hexToBytes(await rpc('getrawtransaction', [spendHolderRpcTxid]));
  const spendHolderDecoded = decodeLotusTransaction(LOTUS_REGTEST, spendHolderRaw);
  const spentHolderInput = spendHolderDecoded.inputs.find(
    (inp) => toRpcTxid(bytesToHex(inp.prevTxid)) === cancelOrderResp.result.txid && inp.prevIndex === 0,
  );
  assert.ok(spentHolderInput, 'Mined spend tx must consume the HolderWallet payout UTXO');
  assert.equal(spentHolderInput.witnesses.length, 1);
  assert.deepEqual(spentHolderInput.witnesses[0].script, expectedHolderProgram);
  assert.equal(spentHolderInput.witnesses[0].arguments.length, 1);
  assert.equal(spentHolderInput.witnesses[0].arguments[0].length, 64);

  assert.deepEqual(browserErrors, [], `Unexpected browser errors: ${browserErrors.join('; ')}`);

  console.log(
    JSON.stringify({
      ok: true,
      ammSwapTxid: swapResp.result.txid,
      ammSwapBlockHeight: swapBlock.height,
      limitOrderFillTxid: orderResp.result.txid,
      limitOrderFillBlockHeight: orderBlock.height,
      identityPubkey: identityPubHex,
      identityOrderFundTxid: fundOrderResp.result.txid,
      identityOrderCancelTxid: cancelOrderResp.result.txid,
      holderWalletSpendTxid: spendHolderResp.result.txid,
      holderWalletSpendBlockHeight: spendHolderBlock.height,
      spoofedCoinRefused: spoofedResp.error.message,
      thirdPartyOverpayRefused: thirdPartyResp.error.message,
    }),
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => dappServer.close(resolve));
}
