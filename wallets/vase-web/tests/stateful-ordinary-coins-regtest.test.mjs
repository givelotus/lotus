import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';
import { schnorr } from '@noble/curves/secp256k1';
import { blake3 } from '@noble/hashes/blake3';
import {
  LOTUS_NO_LOCK,
  LOTUS_REGTEST,
  decodeLotusTransaction,
  encodeLotusAddress,
  encodeLotusTransaction,
  lotusBranchLeaf,
  lotusSignatureMessage,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import {
  LOTUS_REGTEST_CAIP2,
  wireTxidToRpcHex,
} from '@givelotus/browser-connect';
import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  lotusHolderWalletProgram,
} from '../src/lotus-wallet/transfer-rules.js';

const hexToUint8 = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const uint8ToHex = (bytes) => Buffer.from(bytes).toString('hex');

const STAMP_CONTRACT_SRC = `pragma edition "2026.2";
pragma optimizer "v2";
contract StateStamper<owner: PublicKey> {
  function stamp(signature: Signature, root: Bytes32) {
    require(checksig(signature, owner));
    let a: Bytes(8192) = cat(num2bin(0, 1), num2bin(0, 5));
    let t: Bytes(8192) = cat(cat(a, num2bin(1, 2)), root);
    require(enforce_output(t, 0));
  }
}`;

const OPEN_MINT_TOKEN_SRC = `pragma edition "2026.5";
pragma optimizer "v2";
token TestA5Token {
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
    'lotusd binary not found (checked LOTUS_BIN, LOTUS_REGTEST_BIN, ~/lotus-mainnet-reward-node/bin/lotusd).',
  );
}

async function startRegtestNodeWithChronik() {
  const lotusd = findLotusdBin();
  const datadir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotus-a5-regtest-'));
  const basePort = 22443 + Math.floor(Math.random() * 2000);
  const rpcPort = basePort;
  const p2pPort = basePort + 2000;
  const chronikPort = basePort + 4000;

  const proc = spawn(
    lotusd,
    [
      '-regtest',
      `-datadir=${datadir}`,
      `-rpcport=${rpcPort}`,
      `-port=${p2pPort}`,
      '-rpcuser=a5',
      '-rpcpassword=a5',
      '-server=1',
      '-listen=0',
      '-txindex=1',
      '-chronik=1',
      `-chronikbind=127.0.0.1:${chronikPort}`,
    ],
    { stdio: 'ignore' },
  );

  async function rpc(method, params = []) {
    const res = await fetch(`http://127.0.0.1:${rpcPort}/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Basic ' + Buffer.from('a5:a5').toString('base64'),
      },
      body: JSON.stringify({ jsonrpc: '1.0', id: 1, method, params }),
    });
    const json = await res.json();
    if (json.error) throw new Error(`RPC ${method}: ${JSON.stringify(json.error)}`);
    return json.result;
  }

  const chronikUrl = `http://127.0.0.1:${chronikPort}`;

  for (let i = 0; i < 100; i++) {
    try {
      await rpc('getblockcount');
      const r = await fetch(`${chronikUrl}/status`);
      if (r.ok) break;
    } catch {
      // waiting for lotusd + chronik startup
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  return {
    rpc,
    chronikUrl,
    async stop() {
      // The node still writes files while it shuts down.
      const ended = new Promise((resolve) => proc.once('exit', resolve));
      if (proc.exitCode === null && proc.signalCode === null && proc.kill('SIGTERM')) await ended;
      fs.rmSync(datadir, { recursive: true, force: true });
    },
  };
}

function signAndEncode({ chain, inputs, resolvedCoins, outputs, signers, lock = LOTUS_NO_LOCK }) {
  const tx = {
    lock,
    inputs: inputs.map((inp) => ({
      ...inp,
      ...(inp.kind === 'spend'
        ? {
            witnesses: inp.witnesses.map((w) => ({
              script: w.script,
              siblings: w.siblings,
              arguments: w.arguments.map((a) => (a === null ? new Uint8Array(64) : a)),
            })),
          }
        : inp.kind === 'mint'
          ? {
              witness: {
                script: inp.witness.script,
                siblings: inp.witness.siblings,
                arguments: inp.witness.arguments.map((a) => (a === null ? new Uint8Array(64) : a)),
              },
            }
          : {}),
    })),
    outputs,
  };

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i];
    if (inp.kind === 'spend') {
      for (let w = 0; w < inp.witnesses.length; w++) {
        const origArgs = inp.witnesses[w].arguments;
        const sigIdx = origArgs.indexOf(null);
        if (sigIdx !== -1) {
          const digest = lotusSignatureMessage(chain, tx, resolvedCoins, {
            inputIndex: i,
            witnessIndex: w,
            mode: 0,
          });
          const secret = signers[i][w];
          tx.inputs[i].witnesses[w].arguments[sigIdx] = schnorr.sign(digest, secret);
        }
      }
    } else if (inp.kind === 'mint') {
      const origArgs = inp.witness.arguments;
      const sigIdx = origArgs.indexOf(null);
      if (sigIdx !== -1) {
        const digest = lotusSignatureMessage(chain, tx, resolvedCoins, {
          inputIndex: i,
          witnessIndex: 0,
          mode: 0,
        });
        const secret = signers[i][0];
        tx.inputs[i].witness.arguments[sigIdx] = schnorr.sign(digest, secret);
      }
    }
  }

  const raw = encodeLotusTransaction(chain, tx);
  const ids = lotusTransactionIdentities(chain, tx);
  return { raw, rawHex: uint8ToHex(raw), wireTxid: uint8ToHex(ids.txid), rpcTxid: wireTxidToRpcHex(uint8ToHex(ids.txid)) };
}

test('A5 regtest: stamped ordinary XPI (flags=4) and ruled-token (flags=5) coins show in Vase balance and spend cleanly on lotusd v20.0.0', async () => {
  const node = await startRegtestNodeWithChronik();
  const vite = await startVite();

  try {
    const { LotusWallet, memoryLotusWalletStore } = await vite.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const { chronikLotusIndexer } = await vite.ssrLoadModule('/src/lotus-wallet/chronik.ts');
    const net = await vite.ssrLoadModule('/src/lotus-wallet/network.ts');
    const { prepareVerifiedContractCall } = await vite.ssrLoadModule('/src/contract-call.js');
    const { compileContract } = await vite.ssrLoadModule('@givelotus/compiler/generic');
    const stdMod = await vite.ssrLoadModule('@givelotus/compiler/std');
    const { compileStandardContract } = stdMod;

    const rpc = node.rpc;
    const chainConfig = await rpc('getchainconfig');
    const chainId = chainConfig.chain.chainid;
    const genesisHash = await rpc('getblockhash', [0]);
    const chain = { ...LOTUS_REGTEST, chainId, genesisHash };

    // Attacker / funder keypair (HolderWallet-style contract for easy spending)
    const funderSecret = new Uint8Array(32).fill(5);
    const funderPub = schnorr.getPublicKey(funderSecret);
    const funderProg = lotusHolderWalletProgram(funderPub);
    const funderRoot = uint8ToHex(lotusBranchLeaf(chain, funderProg));
    const funderAddr = encodeLotusAddress(chain, 0, hexToUint8(funderRoot));

    // Compile stamper contract and LRC-20 token
    const stampArtifact = compileContract(STAMP_CONTRACT_SRC, {
      contract: 'StateStamper',
      bindings: { StateStamper: { owner: uint8ToHex(funderPub) } },
    });
    const stampMethod = stampArtifact.methods.find((m) => m.name === 'stamp');
    const stampRoot = stampArtifact.policy.root;

    const rulesArtifact = compileStandardContract('std/tokens/standard-transfer-rules').artifact;
    assert.equal(rulesArtifact.policy.root, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);

    const tokenArtifact = compileContract(OPEN_MINT_TOKEN_SRC, { contract: 'TestA5Token', bindings: {} });
    const tokenId = tokenArtifact.policy.root;
    const tokenMintMethod = tokenArtifact.methods.find((m) => m.name === 'mint');

    // Mine 105 blocks to funder so coinbase is mature
    const minedHashes = await rpc('generatetoaddress', [105, funderAddr]);
    await rpc('syncwithvalidationinterfacequeue');

    const checkpoint = { height: 1, hash: await rpc('getblockhash', [1]) };
    const { paymentCodeApi: _unused, ...indexer } = chronikLotusIndexer({ url: node.chronikUrl });

    // Create real Vase wallet
    const vaseSeed = new Uint8Array(32).fill(17);
    const vaseWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: vaseSeed,
      checkpoint,
      indexer,
      storeFor: () => memoryLotusWalletStore(),
    });

    try {
      const vaseReceiveAddr = (await vaseWallet.getReceiveAddress()).raw;
      const vaseReceiveRoot = net.lotusAddressRoot('regtest', vaseReceiveAddr);

      // Extract coinbase #1 from block 1
      const block1 = await rpc('getblock', [minedHashes[0], 2]);
      const cbTxDecoded = decodeLotusTransaction(chain, hexToUint8(block1.tx[0].hex));
      const cbIds = lotusTransactionIdentities(chain, cbTxDecoded);
      const cbCoin = cbTxDecoded.outputs[0];

      // Tx 1: Fund the stamper contract coin (50_000_000 atoms) + funder change
      const stampFundingAmount = 50_000_000n;
      const funderChangeAmount = cbCoin.value - stampFundingAmount - 500_000n;
      const tx1 = signAndEncode({
        chain,
        inputs: [
          {
            kind: 'spend',
            prevTxid: cbIds.txid,
            prevIndex: 0,
            sequence: 0xffffffff,
            pathIndex: 0,
            witnesses: [{ script: funderProg, siblings: [], arguments: [null] }],
          },
        ],
        resolvedCoins: [cbCoin],
        outputs: [
          { value: stampFundingAmount, branches: [hexToUint8(stampRoot)], paths: [[0]] },
          { value: funderChangeAmount, branches: [hexToUint8(funderRoot)], paths: [[0]] },
        ],
        signers: [[funderSecret]],
      });
      await rpc('sendrawtransaction', [tx1.rawHex]);
      await rpc('generatetoaddress', [1, funderAddr]);
      await rpc('syncwithvalidationinterfacequeue');

      // Tx 2: Spend stamper coin + mint LRC-20 token -> send Vase:
      //   out 0: Stamped ordinary native XPI (2_000_000 atoms, flags=4, stateRoot=0x11..11) to vaseReceiveRoot
      //   out 1: Stamped ordinary ruled token (1_000 units, flags=5, stateRoot=0x11..11, [R, vaseReceiveRoot])
      //   out 2: Funder change
      const attackerStateRoot = hexToUint8('11'.repeat(32));
      const stampedXpiAmount = 2_000_000n;
      const stampedTokenAmount = 1_000n;
      const stampCoin = { value: stampFundingAmount, branches: [hexToUint8(stampRoot)], paths: [[0]] };

      const tx2 = signAndEncode({
        chain,
        inputs: [
          {
            kind: 'spend',
            prevTxid: hexToUint8(tx1.wireTxid),
            prevIndex: 0,
            sequence: 0xffffffff,
            pathIndex: 0,
            witnesses: [
              {
                script: hexToUint8(stampMethod.scriptHex),
                siblings: stampMethod.proof.map(hexToUint8),
                arguments: [null, attackerStateRoot],
              },
            ],
          },
          {
            kind: 'mint',
            tokenId: hexToUint8(tokenId),
            witness: {
              script: hexToUint8(tokenMintMethod.scriptHex),
              siblings: tokenMintMethod.proof.map(hexToUint8),
              arguments: [],
            },
          },
        ],
        resolvedCoins: [stampCoin, null],
        outputs: [
          {
            value: stampedXpiAmount,
            stateRoot: attackerStateRoot,
            branches: [hexToUint8(vaseReceiveRoot)],
            paths: [[0]],
          },
          {
            value: stampedTokenAmount,
            tokenId: hexToUint8(tokenId),
            stateRoot: attackerStateRoot,
            branches: [hexToUint8(UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT), hexToUint8(vaseReceiveRoot)],
            paths: [[0, 1]],
          },
          {
            value: stampFundingAmount - stampedXpiAmount - 500_000n,
            branches: [hexToUint8(funderRoot)],
            paths: [[0]],
          },
        ],
        signers: [[funderSecret], [funderSecret]],
      });
      await rpc('sendrawtransaction', [tx2.rawHex]);
      await rpc('generatetoaddress', [1, funderAddr]);
      await rpc('syncwithvalidationinterfacequeue');

      // 1. Assert Vase sees the stamped native XPI coin AND stamped ruled token coin in balance!
      const bal = await vaseWallet.getBalance();
      assert.equal(
        bal,
        stampedXpiAmount,
        'Vase confirmed XPI balance must include the flags=4 stamped ordinary coin',
      );
      const tokenBals = await vaseWallet.getTokenBalances();
      assert.equal(
        tokenBals.get(tokenId),
        stampedTokenAmount,
        'Vase token balances must include the flags=5 stamped ruled token coin',
      );

      // 2. Assert Vase spends the stamped native XPI coin cleanly in a mined transaction!
      const spendXpiAmount = 500_000n;
      const sendResult = await vaseWallet.send({
        to: funderAddr,
        amount: spendXpiAmount,
      });
      assert.ok(sendResult.txid, 'Vase must broadcast spend of flags=4 stamped native XPI coin');
      await rpc('generatetoaddress', [1, funderAddr]);
      await rpc('syncwithvalidationinterfacequeue');

      const minedSpend = await rpc('getrawtransaction', [wireTxidToRpcHex(sendResult.txid), true]);
      assert.ok(minedSpend.confirmations >= 1, 'Spend of stamped native XPI coin must be mined on regtest');

      // 3. Assert Vase spends the stamped ruled-token coin cleanly via prepareVerifiedContractCall in a mined tx!
      const bobAddr = encodeLotusAddress(chain, 0, hexToUint8(funderRoot));
      const prepared = await prepareVerifiedContractCall({
        intent: {
          artifact: rulesArtifact,
          method: 'transfer',
          contractInputs: [],
          outputs: [
            {
              value: 400n,
              tokenId,
              branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, funderRoot],
              paths: [[0, 1]],
            },
          ],
          tradePreview: {
            summary: 'Transfer 400 stamped tokens',
            spent: [{ asset: `${LOTUS_REGTEST_CAIP2}/lrc20:${tokenId}`, amountAtoms: '400' }],
            received: [],
          },
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: vaseWallet,
        originSigner: null,
        requestingOrigin: 'https://padmaswap.test',
      });
      const tokenSpendRes = await prepared.execute({ broadcast: true });
      assert.ok(tokenSpendRes.txid, 'Vase must broadcast spend of flags=5 stamped ruled token coin');
      await rpc('generatetoaddress', [1, funderAddr]);
      await rpc('syncwithvalidationinterfacequeue');

      const minedTokenSpend = await rpc('getrawtransaction', [wireTxidToRpcHex(tokenSpendRes.txid), true]);
      assert.ok(
        minedTokenSpend.confirmations >= 1,
        `Spend of stamped ruled token coin (to ${bobAddr}) must be mined on regtest`,
      );
    } finally {
      vaseWallet.dispose?.();
    }
  } finally {
    await vite.close();
    await node.stop();
  }
});

// A9 / L6. Anybody can send the user a coin [stranger, user] of any token, with value 0. The wallet used
// to take the stranger's branch for the token's transfer rules, and the next tokens the user bought were
// mined under a branch that only the stranger can sign for.
/** A mined regtest chain with Vase wallets and a stranger who sends coins and sells tokens. */
async function withStrangerRegtest(run) {
  const node = await startRegtestNodeWithChronik();
  const vite = await startVite();
  const wallets = [];
  try {
    const { LotusWallet, memoryLotusWalletStore } = await vite.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const { chronikLotusIndexer } = await vite.ssrLoadModule('/src/lotus-wallet/chronik.ts');
    const net = await vite.ssrLoadModule('/src/lotus-wallet/network.ts');
    const { prepareVerifiedContractCall } = await vite.ssrLoadModule('/src/contract-call.js');
    const { compileContract } = await vite.ssrLoadModule('@givelotus/compiler/generic');
    const { compileStandardContract } = await vite.ssrLoadModule('@givelotus/compiler/std');
    const standardRules = compileStandardContract('std/tokens/standard-transfer-rules').artifact;
    const { rpc } = node;
    const chain = {
      ...LOTUS_REGTEST,
      chainId: (await rpc('getchainconfig')).chain.chainid,
      genesisHash: await rpc('getblockhash', [0]),
    };
    const R = UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT;
    const secret = new Uint8Array(32).fill(5);
    const program = lotusHolderWalletProgram(schnorr.getPublicKey(secret));
    const stranger = uint8ToHex(lotusBranchLeaf(chain, program));
    const strangerAddr = encodeLotusAddress(chain, 0, hexToUint8(stranger));
    const friendProgram = lotusHolderWalletProgram(schnorr.getPublicKey(new Uint8Array(32).fill(6)));
    const friend = uint8ToHex(lotusBranchLeaf(chain, friendProgram));
    const friendAddr = encodeLotusAddress(chain, 0, hexToUint8(friend));
    const mine = async (blocks = 1) => {
      const hashes = await rpc('generatetoaddress', [blocks, strangerAddr]);
      await rpc('syncwithvalidationinterfacequeue');
      return hashes;
    };
    const blocks = await mine(130);
    const shop = compileContract(
      'pragma edition "2026.2";\npragma optimizer "v2";\ncontract Shop { function take(n: Int) { require(n > 0); } }',
      { contract: 'Shop', bindings: {} },
    );
    const out = (tokenId, value, branches) => ({
      value,
      ...(tokenId ? { tokenId: hexToUint8(tokenId) } : {}),
      branches: branches.map(hexToUint8),
      paths: [branches.map((_, i) => i)],
    });
    // One mined transaction of the stranger. `mint` is a token artifact when an output holds new tokens.
    // `move` spends the stranger's coin `[rules, stranger]`, the first output of an earlier one.
    const send = async (outputs, mint, move) => {
      const block = await rpc('getblock', [blocks.shift(), 2]);
      const coinbase = decodeLotusTransaction(chain, hexToUint8(block.tx[0].hex));
      const spent = outputs.reduce((sum, o) => (o.tokenId ? sum : sum + o.value), 0n);
      const method = mint?.methods.find((m) => m.name === 'mint');
      const tx = signAndEncode({
        chain,
        inputs: [
          {
            kind: 'spend',
            prevTxid: lotusTransactionIdentities(chain, coinbase).txid,
            prevIndex: 0,
            sequence: 0xffffffff,
            pathIndex: 0,
            witnesses: [{ script: program, siblings: [], arguments: [null] }],
          },
          ...(mint
            ? [
                {
                  kind: 'mint',
                  tokenId: hexToUint8(mint.policy.root),
                  witness: {
                    script: hexToUint8(method.scriptHex),
                    siblings: method.proof.map(hexToUint8),
                    arguments: [],
                  },
                },
              ]
            : []),
          ...(move
            ? [
                {
                  kind: 'spend',
                  prevTxid: hexToUint8(move.from.wireTxid),
                  prevIndex: 0,
                  sequence: move.lock ? 0 : 0xffffffff,
                  pathIndex: 0,
                  witnesses: [move.witness, { script: program, siblings: [], arguments: [null] }],
                },
              ]
            : []),
        ],
        lock: move?.lock,
        resolvedCoins: [coinbase.outputs[0], ...(mint ? [null] : []), ...(move ? [move.coin] : [])],
        outputs: [...outputs, out(null, coinbase.outputs[0].value - spent - (outputs.length > 9 ? 10_000_000n : 500_000n), [stranger])],
        signers: [[secret], ...(mint ? [[]] : []), [null, secret]],
      });
      await rpc('sendrawtransaction', [tx.rawHex]);
      await mine();
      return tx;
    };
    // `count` strangers mint one atom each to `branches`, all in one block.
    const mintMany = async (token, branches, count) => {
      const each = 2_000_000n;
      const fan = await send(Array.from({ length: count }, () => out(null, each, [stranger])));
      const method = token.methods.find((m) => m.name === 'mint');
      for (let i = 0; i < count; i++) {
        const tx = signAndEncode({
          chain,
          inputs: [
            { kind: 'spend', prevTxid: hexToUint8(fan.wireTxid), prevIndex: i, sequence: 0xffffffff, pathIndex: 0, witnesses: [{ script: program, siblings: [], arguments: [null] }] },
            { kind: 'mint', tokenId: hexToUint8(token.policy.root), witness: { script: hexToUint8(method.scriptHex), siblings: method.proof.map(hexToUint8), arguments: [] } },
          ],
          resolvedCoins: [out(null, each, [stranger]), null],
          outputs: [out(token.policy.root, 1n, branches), out(null, each - 500_000n, [stranger])],
          signers: [[secret], []],
        });
        await rpc('sendrawtransaction', [tx.rawHex]);
      }
      await mine();
    };
    const newWallet = async (seed, url = node.chronikUrl, reader = {}) => {
      const { paymentCodeApi: _unused, ...indexer } = chronikLotusIndexer({ url, ...reader });
      const wallet = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: new Uint8Array(32).fill(seed),
        checkpoint: { height: 1, hash: await rpc('getblockhash', [1]) },
        indexer,
        storeFor: () => memoryLotusWalletStore(),
      });
      wallets.push(wallet);
      const addr = (await wallet.getReceiveAddress()).raw;
      return { wallet, addr, root: net.lotusAddressRoot('regtest', addr) };
    };
    // Rules that need the stranger's signature to let the coins go.
    const toll = compileContract(
      `pragma edition "2026.2";
pragma optimizer "v2";
contract Toll<boss: PublicKey, shop: BranchRoot> {
  function sell() { require(this.coin.branch(1) == bytes32(shop)); }
  function release(signature: Signature) { require(checksig(signature, boss)); }
}`,
      { contract: 'Toll', bindings: { Toll: { boss: uint8ToHex(schnorr.getPublicKey(secret)), shop: shop.policy.root } } },
    );
    // Its mint names a branch for the coins of the team. Everybody else mints free ones.
    const teamToken = compileContract(
      `pragma edition "2026.2";
pragma optimizer "v2";
token Team<vesting: BranchRoot> {
  function mint(amount: Amount) {
    require(amount > 0);
    vested = 0;
    for out in tx.outputs { if out.token_id == this.root { if out.requires_branch(vesting) { vested += 1; } } }
    require(vested < 5);
  }
}`,
      { contract: 'Team', bindings: { Team: { vesting: toll.policy.root } } },
    );
    await run({ vite, rpc, chronikUrl: node.chronikUrl, chain, compileContract, compileStandardContract, standardRules, prepareVerifiedContractCall, R, secret, stranger, strangerAddr, friend, friendAddr, mine, shop, toll, teamToken, out, send, mintMany, newWallet });
  } finally {
    for (const wallet of wallets) wallet.dispose?.();
    await vite.close();
    await node.stop();
  }
}

test('A9 regtest: a stranger\'s copy of a token coin cannot lock the tokens a Vase user buys or pays with', () =>
  withStrangerRegtest(async ({ rpc, chain, compileContract, compileStandardContract, standardRules, prepareVerifiedContractCall, R, secret, stranger, strangerAddr, friend, friendAddr, mine, shop, toll, teamToken, out, send, newWallet }) => {
    const cases = [
      { label: 'no rules, 0-value copy', copy: [stranger, 0n] },
      { label: 'no rules, 1-atom copy', copy: [stranger, 1n] },
      { label: 'no rules, 1 atom under the standard rules', copy: [R, 1n] },
      { label: 'standard rules, 0-value copy', rules: R, copy: [stranger, 0n] },
      { label: 'no rules, 2000 atoms under the standard rules', copy: [R, 2_000n], payAll: true },
      { label: 'no rules, 9000 atoms under the standard rules', copy: [R, 9_000n] },
    ];
    for (const [i, { label, rules, copy, payAll }] of cases.entries()) {
      const name = `CopyToken${i}`;
      const token = compileContract(OPEN_MINT_TOKEN_SRC.replace('TestA5Token', name), { contract: name, bindings: {} });
      const tokenId = token.policy.root;
      const { wallet, addr, root } = await newWallet(40 + i);
      const under = (r) => (rules ? [rules, r] : [r]);
      const offer = await send(
        [out(null, 50_000_000n, [root]), out(tokenId, 7_000n, under(shop.policy.root))],
        token,
      );
      await send([out(tokenId, copy[1], [copy[0], root])], copy[1] > 0n ? token : undefined);

      const asset = `${LOTUS_REGTEST_CAIP2}/lrc20:${tokenId}`;
      const call = async (intent) => {
        const prepared = await prepareVerifiedContractCall({
          intent: { artifact: shop, method: 'take', contractInputs: [], ...intent },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet,
          originSigner: null,
          requestingOrigin: 'https://shop.test',
        });
        const sent = await prepared.execute({ broadcast: true });
        await mine();
        const mined = await rpc('getrawtransaction', [wireTxidToRpcHex(sent.txid), true]);
        assert.ok(mined.confirmations >= 1, `${label}: the transaction must be mined`);
        for (const o of decodeLotusTransaction(chain, hexToUint8(mined.hex)).outputs) {
          if (!o.tokenId) continue;
          assert.ok(
            !o.branches.some((b) => uint8ToHex(b) === stranger),
            `${label}: ${o.value} of the user's tokens were mined under the stranger's key`,
          );
        }
        return prepared.summary;
      };

      // Buy from the shop, then pay the tokens out in two steps: all of it stays the user's to spend.
      const spend = rules
        ? { path: [0, 1], witnesses: [{ artifact: standardRules, method: 'transfer', args: {} }, { artifact: shop, method: 'take', args: { n: 1 } }] }
        : { path: [0], witnesses: [{ artifact: shop, method: 'take', args: { n: 1 } }] };
      const bought = await call({
        contractInputs: [{ prevTxid: offer.rpcTxid, prevIndex: 1, spend }],
        outputs: [{ value: 7_000n, asset, recipient: addr }],
      });
      assert.deepEqual(bought.tokenDeltas.map((d) => d.deltaAtoms), [7_000n], `${label}: the approval shows what the user gets`);
      const own = 7_000n + copy[1];
      assert.equal((await wallet.getTokenBalances()).get(tokenId), own, `${label}: balance`);
      // A standard limit order: the maker takes the token only as its mint makes it.
      const order = compileStandardContract('std/defi/indexed-limit-order', {
        maker: uint8ToHex(schnorr.getPublicKey(new Uint8Array(32).fill(6))),
        maker_payout: friend,
        quote_token: tokenId,
        quote_rules: rules ?? '00'.repeat(32),
        price_num: 1n,
        price_den: 1_000n,
        min_fill: 1n,
      }).artifact;
      const sale = await send([out(null, 1_000_000n, [order.policy.root])]);
      const traded = await call({
        artifact: order,
        method: 'fill',
        args: { fill_amount: 1_000_000n, payout_idx: 0, remainder_idx: 1 },
        contractInputs: [{ prevTxid: sale.rpcTxid, prevIndex: 0 }],
        outputs: [{ value: 1_000n, asset, recipient: friendAddr }, { value: 1_000_000n, recipient: addr }],
      }).catch((e) => assert.fail(`${label}: the user cannot fill an order with own tokens: ${e.message}`));
      assert.deepEqual(traded.tokenDeltas.map((d) => d.deltaAtoms), [-1_000n], `${label}: the approval shows the price`);
      const paid = await call({ outputs: [{ value: 2_000n, asset, recipient: friendAddr }] });
      assert.deepEqual(paid.tokenDeltas.map((d) => d.deltaAtoms), [-2_000n], `${label}: the approval shows what the user pays`);
      await call({ outputs: [{ value: 4_000n, asset, recipient: addr }] });
      if (!payAll) continue;
      // Own coins of 3000 and 1000 with the stranger's 2000 between them: the user pays the 4000, then the rest.
      await call({ outputs: [{ value: 1_000n, asset, recipient: addr }] });
      for (const value of [4_000n, copy[1]]) {
        const all = await call({ outputs: [{ value, asset, recipient: friendAddr }] }).catch((e) =>
          assert.fail(`${label}: the user cannot pay ${value} of the own tokens: ${e.message}`),
        );
        assert.deepEqual(all.tokenDeltas.map((d) => d.deltaAtoms), [-value], `${label}: the approval shows what the user pays`);
      }
    }

    // The stranger sells real tokens that lie under the stranger's own rules, and first sends the user a few
    // under them. Only the mint tells whether those are the token's rules.
    const ruledSource = `pragma edition "2026.2";
pragma optimizer "v2";
token Ruled<rules: BranchRoot> {
  function mint(amount: Amount) {
    require(amount > 9);
    for out in tx.outputs { if out.token_id == this.root { require(out.requires_branch(rules)); } }
  }
}`;
    // Rules that stay on the tokens, as real ones do.
    const keep = compileContract(
      `pragma edition "2026.2";
pragma optimizer "v2";
contract Keep { function sell() { for o in tx.outputs { if o.token_id == this.coin.token_id { require(o.requires_branch(this.root)); } } } }`,
      { contract: 'Keep', bindings: {} },
    );
    // Rules of the token itself that let the coins go: a launch lock, and rules without any condition.
    const launchLock = compileContract(
      `pragma edition "2026.2";
pragma optimizer "v2";
contract LaunchLock<until: Int> {
  function transfer() { for out in tx.outputs { if out.token_id == this.coin.token_id { require(out.requires_branch(this.root)); } } }
  function open() { require(check_lock(1, until)); }
}`,
      { contract: 'LaunchLock', bindings: { LaunchLock: { until: 100n } } },
    );
    const noRules = compileContract(
      'pragma edition "2026.2";\npragma optimizer "v2";\ncontract NoRules { function transfer() { require(this.coin.value > 0); } }',
      { contract: 'NoRules', bindings: {} },
    );
    const governance = new Uint8Array(32).fill(77);
    const [upgradable, upgraded] = [governance, secret].map(
      (key) =>
        compileStandardContract('std/tokens/upgradable-rules', { governance: uint8ToHex(schnorr.getPublicKey(key)) }).artifact,
    );
    const witness = (artifact, name, values = {}) => {
      const { scriptHex, proof, args } = artifact.methods.find((m) => m.name === name);
      return { script: hexToUint8(scriptHex), siblings: proof.map(hexToUint8), arguments: args.map((a) => values[a.name]) };
    };
    const openToken = compileContract(OPEN_MINT_TOKEN_SRC.replace('amount > 0', 'amount > 7'), { contract: 'TestA5Token', bindings: {} });
    const ruledToken = compileContract(ruledSource, { contract: 'Ruled', bindings: { Ruled: { rules: keep.policy.root } } });
    for (const [i, [label, token, wanted, { minted, next, sold = toll } = {}]] of [
      ['a token without rules', openToken, 1],
      ['a token minted under these rules', ruledToken, 2, { sold: keep }],
      ['a token whose launch lock has ended', null, 1, { minted: launchLock }],
      ['a token that upgraded to rules without any condition', null, 1, { minted: upgradable, next: noRules }],
      ['a token that upgraded to new rules', null, 2, { minted: upgradable, next: upgraded, sold: upgraded }],
      ['a token whose team has coins under these rules', teamToken, 1],
    ].entries()) {
      const ruled = minted && compileContract(ruledSource.replace('amount > 9', `amount > ${10 + i}`), {
        contract: 'Ruled', bindings: { Ruled: { rules: minted.policy.root } },
      });
      const tokenId = (token ?? ruled).policy.root;
      const { wallet, addr, root } = await newWallet(80 + i);
      await send([out(tokenId, 0n, [stranger])]); // an event of the token before its first mint
      const SOLD = sold.policy.root;
      const goods = [out(null, 50_000_000n, [root]), out(tokenId, 7_000n, [SOLD, shop.policy.root])];
      let lock;
      if (minted) {
        // The stranger's own coins leave the rules, or go into the next ones as governance signed it.
        let coin = out(tokenId, 9_000n, [minted.policy.root, stranger]);
        let from = await send([coin], ruled);
        if (next) {
          const version = Uint8Array.of(1, ...new Uint8Array(15));
          const newRules = hexToUint8(next.policy.root);
          const attested = blake3(Buffer.concat([hexToUint8(tokenId), newRules, version.subarray(0, 8)]));
          const values = { new_rules: newRules, upgrade_version: version, gov_sig: schnorr.sign(attested, governance) };
          const to = out(tokenId, 9_000n, [next.policy.root, stranger]);
          from = await send([to], null, { from, coin, witness: witness(minted, 'upgrade_contract', values) });
          coin = to;
        }
        lock = await send(
          [...goods, out(tokenId, 10n, [SOLD, root]), out(tokenId, 1_990n, next === sold ? [SOLD, stranger] : [stranger])],
          null,
          { from, coin, witness: witness(next ?? minted, next ? 'transfer' : 'open'), ...(next ? {} : { lock: { kind: 1, value: 100n } }) },
        );
      } else {
        lock = await send(goods, token);
        await send([out(tokenId, 10n, [SOLD, root])], token);
      }
      const prepared = await prepareVerifiedContractCall({
        intent: {
          artifact: shop,
          method: 'take',
          args: { n: 1 },
          contractInputs: [
            {
              prevTxid: lock.rpcTxid,
              prevIndex: 1,
              spend: { path: [0, 1], witnesses: [{ artifact: sold, method: sold === upgraded ? 'transfer' : 'sell', args: {} }, { artifact: shop, method: 'take', args: { n: 1 } }] },
            },
          ],
          outputs: [
            { value: 7_000n, asset: `${LOTUS_REGTEST_CAIP2}/lrc20:${tokenId}`, recipient: addr },
            { value: 4_000_000n, recipient: strangerAddr },
          ],
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet,
        originSigner: null,
        requestingOrigin: 'https://shop.test',
      });
      assert.deepEqual(prepared.summary.tokenDeltas.map((d) => d.deltaAtoms), [7_000n], `${label}: the approval shows what the user buys`);
      const sent = await prepared.execute({ broadcast: true });
      await mine();
      const mined = await rpc('getrawtransaction', [wireTxidToRpcHex(sent.txid), true]);
      assert.ok(mined.confirmations >= 1);
      const [bought] = decodeLotusTransaction(chain, hexToUint8(mined.hex)).outputs;
      assert.equal(bought.branches.length, wanted, `${label}: the shop must sign for the ${bought.value} tokens the user paid for`);
    }
  }));

test('A9 mint regtest: the approval counts tokens under other rules only when every coin must carry them', () =>
  withStrangerRegtest(async ({ rpc, chain, compileContract, prepareVerifiedContractCall, stranger, friend, mine, toll, out, send, newWallet }) => {
    // The page writes the user's output as [rules, user] and calls the rules `transfer_rules`. The name of
    // a parameter is not part of the token id.
    const mint = (body) => compileContract(
      `pragma edition "2026.2";
pragma optimizer "v2";
token Open<transfer_rules: BranchRoot> { function mint(amount: Amount) { require(amount > 0); ${body} } }`,
      { contract: 'Open', bindings: { Open: { transfer_rules: toll.policy.root } } },
    );
    const every = 'for out in tx.outputs { if out.token_id == this.root { require(out.requires_branch(transfer_rules)); } }';
    const vested = (max) => `n = 0; for out in tx.outputs { if out.token_id == this.root { if out.requires_branch(transfer_rules) { n += 1; } } } require(n < ${max});`;
    const rules = toll.policy.root;
    const got = [];
    const wanted = [];
    for (const [i, [label, token, earlier, shown]] of [
      ['public coins are free, others hold some', mint(vested(5)), [friend], '0'],
      ['public coins are free, nobody has minted', mint(vested(6)), null, '0'],
      ['public coins are free, only the team has minted', mint(vested(7)), [rules, stranger], '0'],
      ['only the first coin must be vested, nobody has minted', mint('require(tx.outputs[0].requires_branch(transfer_rules));'), null, '0'],
      ['every coin is under the rules', mint(every), [rules, friend], '7000'],
      ['every coin is under the rules, nobody has minted', mint(`${every} require(1 > 0);`), null, '7000'],
    ].entries()) {
      const tokenId = token.policy.root;
      const { wallet, root } = await newWallet(120 + i);
      await send([out(null, 50_000_000n, [root])]);
      if (earlier) await send([out(tokenId, 9_000n, earlier)], token);
      wanted.push(`${label}: approval +${shown}`);
      try {
        const prepared = await prepareVerifiedContractCall({
          intent: {
            artifact: token,
            method: 'mint',
            contractInputs: [],
            mintInputs: [{ artifact: token, method: 'mint', args: {} }],
            outputs: [{ value: 7_000n, asset: `${LOTUS_REGTEST_CAIP2}/lrc20:${tokenId}`, branches: [rules, root], paths: [[0, 1]] }],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet,
          originSigner: null,
          requestingOrigin: 'https://shop.test',
        });
        const sent = await prepared.execute({ broadcast: true });
        await mine();
        const mined = await rpc('getrawtransaction', [wireTxidToRpcHex(sent.txid), true]);
        assert.ok(mined.confirmations >= 1);
        assert.equal(decodeLotusTransaction(chain, hexToUint8(mined.hex)).outputs[0].branches.length, 2);
        got.push(`${label}: approval +${prepared.summary.tokenDeltas[0]?.deltaAtoms ?? 0}`);
      } catch (error) {
        got.push(`${label}: ${error.message}`);
      }
    }
    assert.deepEqual(got, wanted);
  }));

test('A9 mint regtest: the branch of a token\'s team never locks the tokens a Vase user mints', () =>
  withStrangerRegtest(async ({ rpc, chain, prepareVerifiedContractCall, stranger, mine, shop, toll, teamToken, out, send, newWallet }) => {
    // The user mints. All coins so far are the team's, and the team sent the user one of them.
    const { wallet, addr, root } = await newWallet(90);
    const tokenId = teamToken.policy.root;
    const asset = `${LOTUS_REGTEST_CAIP2}/lrc20:${tokenId}`;
    const sale = await send(
      [out(null, 50_000_000n, [root]), out(null, 3_000_000n, [shop.policy.root]), out(tokenId, 9_000n, [toll.policy.root, stranger]), out(tokenId, 1n, [toll.policy.root, root])],
      teamToken,
    );
    const got = [];
    for (const [label, intent] of [
      ['mint', { artifact: teamToken, method: 'mint', contractInputs: [] }],
      ['spend a contract coin and mint', {
        artifact: shop,
        method: 'take',
        args: { n: 1 },
        contractInputs: [{ prevTxid: sale.rpcTxid, prevIndex: 1, spend: { path: [0], witnesses: [{ artifact: shop, method: 'take', args: { n: 1 } }] } }],
      }],
    ]) {
      try {
        const prepared = await prepareVerifiedContractCall({
          intent: {
            ...intent,
            mintInputs: [{ artifact: teamToken, method: 'mint', args: {} }],
            outputs: [{ value: 7_000n, asset, recipient: addr }],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet,
          originSigner: null,
          requestingOrigin: 'https://shop.test',
        });
        const sent = await prepared.execute({ broadcast: true });
        await mine();
        const mined = await rpc('getrawtransaction', [wireTxidToRpcHex(sent.txid), true]);
        assert.ok(mined.confirmations >= 1);
        const [minted] = decodeLotusTransaction(chain, hexToUint8(mined.hex)).outputs;
        got.push([label, String(prepared.summary.tokenDeltas[0]?.deltaAtoms), minted.branches.length === 1 ? 'the user\'s' : 'the team must sign']);
      } catch (error) {
        got.push([label, error.message]);
      }
    }
    assert.deepEqual(got, [
      ['mint', '7000', 'the user\'s'],
      ['spend a contract coin and mint', '7000', 'the user\'s'],
    ]);
  }));

test('A9 gateway regtest: a stranger\'s own mint never stops the purchase of a token with real rules', () =>
  withStrangerRegtest(async ({ rpc, chronikUrl, chain, compileContract, prepareVerifiedContractCall, stranger, strangerAddr, mine, shop, out, send, mintMany, newWallet }) => {
    // The wallet reads the chain as the hosted one does: through the live gateway.
    const { createLiveGateway } = await import('../scripts/live-server.mjs');
    let blocksWhileReading = 0;
    const gateway = createLiveGateway({
      output: 'dist-live', hosted: true, networks: 'testnet', testnetProfileId: 'lotus-testnet', paymentMarker: '<meta>',
      readIdentity: async () => ({ network: 'test' }),
      fetchChronik: async (route, options) => {
        const response = await fetch(chronikUrl + route, options);
        if (blocksWhileReading > 0 && /\/explorer\/assets\/[0-9a-f]{64}\/events/.test(route)) {
          blocksWhileReading -= 1;
          await mine();
        }
        return response;
      },
    });
    const server = createHttpServer((request, response) => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      Object.assign(request.headers, { origin, 'sec-fetch-site': 'same-origin' });
      gateway(request, response, () => response.writeHead(404).end(), origin, null);
    });
    await new Promise((listening) => server.listen(0, '127.0.0.1', listening));
    try {
      const got = [];
      for (const [i, [label, strangersMint, mints]] of [
        ['no stranger', null],
        ['a coin under the rules alone', (id, rules) => [out(id, 1n, [rules])]],
        ['101 coins', (id, rules) => Array.from({ length: 101 }, () => out(id, 1n, [rules, stranger]))],
        ['a burned coin', (id, rules) => [{ ...out(id, 5n, [rules]), paths: [], burn: true }]],
        ['101 mints and two blocks while Vase reads them', null, 101],
      ].entries()) {
        const keep = compileContract(
          `pragma edition "2026.2";
pragma optimizer "v2";
contract Keep { function sell() { require(this.coin.value * ${i + 2} > 0); for o in tx.outputs { if o.token_id == this.coin.token_id { require(o.requires_branch(this.root)); } } } }`,
          { contract: 'Keep', bindings: {} },
        );
        const rules = keep.policy.root;
        const token = compileContract(
          `pragma edition "2026.2";
pragma optimizer "v2";
token Ruled<rules: BranchRoot> {
  function mint(amount: Amount) {
    require(amount > 0);
    for out in tx.outputs { if out.token_id == this.root { if (out.flags / 2) % 2 == 0 { require(out.requires_branch(rules)); } } }
  }
}`,
          { contract: 'Ruled', bindings: { Ruled: { rules } } },
        );
        const tokenId = token.policy.root;
        const { port } = server.address();
        const { wallet, addr, root } = await newWallet(100 + i, `http://127.0.0.1:${port}/api/v1/chronik`);
        const offer = await send(
          [out(null, 50_000_000n, [root]), out(tokenId, 7_000n, [rules, shop.policy.root]), out(tokenId, 10n, [rules, root])],
          token,
        );
        if (strangersMint) await send(strangersMint(tokenId, rules), token);
        if (mints) {
          await mintMany(token, [rules, stranger], mints);
          blocksWhileReading = 2;
        }
        try {
          const prepared = await prepareVerifiedContractCall({
            intent: {
              artifact: shop,
              method: 'take',
              args: { n: 1 },
              contractInputs: [{
                prevTxid: offer.rpcTxid,
                prevIndex: 1,
                spend: { path: [0, 1], witnesses: [{ artifact: keep, method: 'sell', args: {} }, { artifact: shop, method: 'take', args: { n: 1 } }] },
              }],
              outputs: [
                { value: 7_000n, asset: `${LOTUS_REGTEST_CAIP2}/lrc20:${tokenId}`, recipient: addr },
                { value: 4_000_000n, recipient: strangerAddr },
              ],
            },
            caip2: LOTUS_REGTEST_CAIP2,
            wallet,
            originSigner: null,
            requestingOrigin: 'https://shop.test',
          });
          const sent = await prepared.execute({ broadcast: true });
          await mine();
          const mined = await rpc('getrawtransaction', [wireTxidToRpcHex(sent.txid), true]);
          assert.ok(mined.confirmations >= 1);
          const [bought] = decodeLotusTransaction(chain, hexToUint8(mined.hex)).outputs;
          got.push(`${label}: bought ${bought.value} under ${bought.branches.length} branches`);
        } catch (error) {
          got.push(`${label}: the user is stopped: ${error.message}`);
        }
      }
      assert.deepEqual(got, ['no stranger', 'a coin under the rules alone', '101 coins', 'a burned coin', '101 mints and two blocks while Vase reads them'].map((label) => `${label}: bought 7000 under 2 branches`));
    } finally {
      server.closeAllConnections();
      await new Promise((closed) => server.close(closed));
    }
  }));

test('A9 expiry regtest: a 0-value copy from a stranger never sets a date for the funds of a Vase user', () =>
  withStrangerRegtest(async ({ vite, compileContract, R, out, send, newWallet }) => {
    const { rememberExpiry, lockedExpiryPrompt } = await vite.ssrLoadModule('/src/coin-expiry.js');
    const memory = new Map();
    globalThis.localStorage = {
      getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k),
    };
    const tokenId = compileContract(OPEN_MINT_TOKEN_SRC, { contract: 'TestA5Token', bindings: {} }).policy.root;
    const { wallet, root } = await newWallet(90);
    const lockedInTenYears = async () => {
      memory.clear();
      await wallet.getBalance();
      const outcome = await wallet.renewCoins();
      rememberExpiry(outcome);
      return { says: lockedExpiryPrompt(Date.now() + 10 * 365 * 86_400_000), seconds: outcome.earliestExpirySeconds };
    };
    await send([out(tokenId, 0n, [root]), out(tokenId, 0n, [R, root])]);
    assert.deepEqual([...(await wallet.getTokenBalances()).values()], [0n], 'the wallet reads both mined copies');
    assert.deepEqual(await lockedInTenYears(), { says: '', seconds: undefined }, 'the user holds nothing, and the wallet has a date for it');
    // The control: XPI of the user has a date, and the locked screen says so.
    await send([out(null, 50_000_000n, [root])]);
    assert.match((await lockedInTenYears()).says, /^Some of your funds passed their expiry date/);
  }));

/** `count` times 250 mined 0-value copies of a token under `root`, in chains of transactions that each spend the change of the one before. */
async function floodWithCopies({ rpc, chain, secret, stranger, mine, out }, root, tokenId, count) {
  const program = lotusHolderWalletProgram(schnorr.getPublicKey(secret));
  const fee = 5_700_000n;
  const purse = [];
  for (const hash of (await mine(112)).slice(0, 12)) {
    const coinbase = decodeLotusTransaction(chain, hexToUint8((await rpc('getblock', [hash, 2])).tx[0].hex));
    purse.push({ txid: lotusTransactionIdentities(chain, coinbase).txid, index: 0, coin: coinbase.outputs[0] });
  }
  for (let sent = 0; sent < count; sent++) {
    const { txid, index, coin } = purse[sent % purse.length];
    const outputs = [...Array.from({ length: 250 }, () => out(tokenId, 0n, [root])), out(null, coin.value - fee, [stranger])];
    const tx = signAndEncode({
      chain,
      inputs: [{ kind: 'spend', prevTxid: txid, prevIndex: index, sequence: 0xffffffff, pathIndex: 0, witnesses: [{ script: program, siblings: [], arguments: [null] }] }],
      resolvedCoins: [coin],
      outputs,
      signers: [[secret]],
    });
    await rpc('sendrawtransaction', [tx.rawHex]);
    purse[sent % purse.length] = { txid: hexToUint8(tx.wireTxid), index: 250, coin: outputs[250] };
    if (sent % purse.length === purse.length - 1) await mine();
  }
  await mine();
}

test('A9 flood regtest: however many 0-value copies a stranger sends, the wallet of a Vase user opens and pays', () =>
  withStrangerRegtest(async (regtest) => {
    const { rpc, compileContract, prepareVerifiedContractCall, friendAddr, mine, shop, out, send, newWallet } = regtest;
    const tokenId = compileContract(OPEN_MINT_TOKEN_SRC, { contract: 'TestA5Token', bindings: {} }).policy.root;
    const { wallet, root } = await newWallet(95);
    await send([out(null, 50_000_000n, [root])]);
    assert.equal(await wallet.getBalance(), 50_000_000n);

    // 30,250 copies. They cost the stranger less than 700 XPI, and the user cannot get rid of them.
    await floodWithCopies(regtest, root, tokenId, 121);

    const stopped = (error) => assert.fail(`a stranger's copies stop the wallet: ${error.message}`);
    assert.equal(await wallet.getBalance().catch(stopped), 50_000_000n);
    assert.equal(wallet.coins().filter((coin) => coin.tokenId).length, 30_250, 'the wallet reads every mined copy');
    const { wallet: newDevice } = await newWallet(95).catch(stopped);
    assert.equal(await newDevice.getBalance(), 50_000_000n, 'a new device with the same seed');
    const prepared = await prepareVerifiedContractCall({
      intent: { artifact: shop, method: 'take', contractInputs: [], outputs: [{ value: 5_000_000n, recipient: friendAddr }] },
      caip2: LOTUS_REGTEST_CAIP2,
      wallet,
      originSigner: null,
      requestingOrigin: 'https://shop.test',
    });
    const sent = await prepared.execute({ broadcast: true });
    await mine();
    assert.ok((await rpc('getrawtransaction', [wireTxidToRpcHex(sent.txid), true])).confirmations >= 1, 'the payment is mined');
  }));

test('A9 flood regtest: a block that comes while the copies are read does not stop a payment', () =>
  withStrangerRegtest(async (regtest) => {
    const { vite, rpc, chronikUrl, compileContract, prepareVerifiedContractCall, friendAddr, mine, shop, out, send, newWallet } = regtest;
    const tokenId = compileContract(OPEN_MINT_TOKEN_SRC, { contract: 'TestA5Token', bindings: {} }).policy.root;
    // The reader of the live wallet belongs to one view of the chain. Its service needs about 0.1 s for a
    // request. Here it is 0.4 s, so that fewer copies make a reading of the same length.
    const { ChronikClient } = await vite.ssrLoadModule('@givelotus/chronik-client');
    const { binding } = await new ChronikClient({ baseUrl: chronikUrl }).status();
    let delay = 0;
    const { wallet, root } = await newWallet(96, chronikUrl, {
      nativeRead: { chainId: binding.chainId, genesis: binding.genesis, indexProfile: binding.profileId, rpcOrder: 'reverse-native' },
      fetch: async (...request) => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        return fetch(...request);
      },
    });
    await send([out(null, 50_000_000n, [root])]);
    await floodWithCopies(regtest, root, tokenId, 15);
    await wallet.getBalance();

    delay = 400;
    const block = new Promise((resolve, reject) => setTimeout(() => mine().then(resolve, reject), 3_000));
    const prepared = await prepareVerifiedContractCall({
      intent: { artifact: shop, method: 'take', contractInputs: [], outputs: [{ value: 5_000_000n, recipient: friendAddr }] },
      caip2: LOTUS_REGTEST_CAIP2,
      wallet,
      originSigner: null,
      requestingOrigin: 'https://shop.test',
    }).catch((error) => assert.fail(`one new block stops the payment: ${error.message}`));
    await block;
    delay = 0;
    const sent = await prepared.execute({ broadcast: true });
    await mine();
    assert.ok((await rpc('getrawtransaction', [wireTxidToRpcHex(sent.txid), true])).confirmations >= 1, 'the payment is mined');
  }));

// A user with 100 XPI who makes payment links, and a stranger who sees their addresses in a block.
async function withPaymentLinks({ vite, chain, out, send, mine, newWallet }, seed, amounts, reader) {
  const links = await vite.ssrLoadModule('/src/gift-claim.js');
  const memory = () => {
    const entries = new Map();
    return { getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, String(value)), removeItem: (key) => entries.delete(key) };
  };
  const { wallet, root } = await newWallet(seed, undefined, reader);
  await send([out(null, 100_000_000n, [root])]);
  const secret = new Uint8Array(32).fill(seed);
  const storage = memory();
  const made = [];
  for (const giftAtoms of amounts) {
    const { gift, shareUrl } = await links.createAndFundGift({ wallet, chain, seed: secret, checkpoint: 'first device', giftAtoms, useShortLink: false, storage });
    const artifact = links.buildGiftClaimArtifact({ claimKeyHex: gift.claimPubkeyHex, refundKeyHex: gift.refundPubkeyHex, refundHeight: gift.refundHeight });
    made.push({ gift, shareUrl, artifact, root: artifact.policy.root });
    await mine();
  }
  // What a new device with the same seed lists.
  const search = async () => {
    const device = await newWallet(seed, undefined, reader);
    const find = () => links.discoverPendingGifts({ wallet: device.wallet, chain, seed: secret, checkpoint: 'new device', storage: memory(), maxExpiryScan: 0 });
    return Object.assign(find, { wallet: device.wallet });
  };
  const listed = ({ unclaimed }) => unclaimed.map((gift) => `${gift.id} ${gift.giftAtoms}`).sort();
  const expected = made.map(({ gift }) => `${gift.id} ${gift.giftAtoms}`).sort();
  return { links, made, root, changeRoot: wallet.rootAt(1, 0), search, listed, expected };
}

test('A9 regtest: a stranger\'s coins at the address of a payment link never hide it and are never XPI', () =>
  withStrangerRegtest(async (regtest) => {
    const { chain, compileContract, out, send, newWallet } = regtest;
    const token = compileContract(OPEN_MINT_TOKEN_SRC, { contract: 'TestA5Token', bindings: {} });
    const tokenId = token.policy.root;
    // The second link is paid from the change of the first one. So the stranger's transactions, which pay
    // the same change address, come before it in the list.
    const { links, made, changeRoot, search, listed, expected } = await withPaymentLinks(regtest, 97, [20_000_000n, 30_000_000n]);
    const [, { gift, root, artifact, shareUrl }] = made;
    // Coins of XPI are worth something to the user, so the wallet lists them beside the links.
    const coins = await send([
      out(tokenId, 1_000_000_000_000n, [root]),
      out(tokenId, 0n, [root]),
      out(null, 1_000_000n, [root]),
      out(null, 1_000_000n, [root]),
      out(tokenId, 0n, [changeRoot]),
    ], token);
    // The node lists transactions by their id. The stranger sends copies until one comes first.
    for (let copies = coins, sent = 0; copies.wireTxid > gift.txid && sent < 40; sent++) {
      copies = await send([out(tokenId, 0n, [changeRoot]), ...Array.from({ length: 5 }, () => out(tokenId, 0n, [root]))]);
    }
    const found = listed(await (await search())());
    const worth = [...expected, `${coins.wireTxid}:2 1000000`, `${coins.wireTxid}:3 1000000`].sort();
    assert.deepEqual(found, worth, `a new device lists [${found}] and not the links [${worth}]`);

    // A link of the stranger that names such a coin.
    const taker = await newWallet(98);
    for (const vout of [0, 1]) {
      const named = { indexer: taker.wallet.indexer, txid: coins.wireTxid, vout };
      const status = await links.checkGiftUtxoStatus({ ...named, artifact });
      assert.equal(status.valueAtoms, undefined, `a token coin: the wallet offers ${status.valueAtoms} atoms of XPI`);
      await assert.rejects(
        links.claimGift({ chain, indexer: named.indexer, parsedLink: { ...links.parseGiftClaimFragment(shareUrl), txid: named.txid, vout }, destinationAddress: taker.addr }),
        /This payment link holds no XPI/,
      );
    }
    const claimed = await links.claimGift({ chain, indexer: taker.wallet.indexer, parsedLink: links.parseGiftClaimFragment(shareUrl), destinationAddress: taker.addr });
    await regtest.mine();
    assert.equal(await taker.wallet.getBalance(), claimed.sweptAtoms, 'the real link pays');
  }));

test('A9 flood regtest: a block that comes while the copies at a payment link are read does not stop it', () =>
  withStrangerRegtest(async (regtest) => {
    const { vite, chain, chronikUrl, compileContract, mine, newWallet } = regtest;
    const tokenId = compileContract(OPEN_MINT_TOKEN_SRC, { contract: 'TestA5Token', bindings: {} }).policy.root;
    const { ChronikClient } = await vite.ssrLoadModule('@givelotus/chronik-client');
    const { binding } = await new ChronikClient({ baseUrl: chronikUrl }).status();
    let delay = 0;
    const reader = {
      nativeRead: { chainId: binding.chainId, genesis: binding.genesis, indexProfile: binding.profileId, rpcOrder: 'reverse-native' },
      fetch: async (...request) => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        return fetch(...request);
      },
    };
    const { links, made, root, search, listed, expected } = await withPaymentLinks(regtest, 99, [20_000_000n], reader);
    await floodWithCopies(regtest, root, tokenId, 8);
    await floodWithCopies(regtest, made[0].root, tokenId, 8);
    const taker = await newWallet(100, undefined, reader);
    const find = await search();
    const during = async (what, run) => {
      delay = 400;
      let block;
      const wait = new Promise((resolve) => {
        block = run(() => setTimeout(() => resolve(mine()), 2_000)).catch((error) => assert.fail(`one new block stops ${what}: ${error.message}`));
      });
      const result = await block;
      await wait;
      delay = 0;
      return result;
    };
    // The search reads the wallet first, which starts again by itself. The block comes after that.
    const { wallet } = find;
    const sync = wallet.sync.bind(wallet);
    const found = await during('the search for payment links', (blockSoon) => {
      wallet.sync = async () => {
        wallet.sync = sync;
        const state = await sync();
        blockSoon();
        return state;
      };
      return find();
    });
    assert.deepEqual(listed(found), expected);
    const claimed = await during('the claim', (blockSoon) => {
      blockSoon();
      return links.claimGift({ chain, indexer: taker.wallet.indexer, parsedLink: links.parseGiftClaimFragment(made[0].shareUrl), destinationAddress: taker.addr });
    });
    await mine();
    assert.equal(await taker.wallet.getBalance(), claimed.sweptAtoms);
  }));

// Runs an action again and again, with one block before its first request, then before its second, and so on.
async function withBlockAtEveryRequest({ vite, chronikUrl, mine }, run) {
  const { ChronikClient } = await vite.ssrLoadModule('@givelotus/chronik-client');
  const { binding } = await new ChronikClient({ baseUrl: chronikUrl }).status();
  let requests = 0;
  let blockBefore = 0;
  const reader = {
    nativeRead: { chainId: binding.chainId, genesis: binding.genesis, indexProfile: binding.profileId, rpcOrder: 'reverse-native' },
    fetch: async (...request) => {
      requests += 1;
      if (requests === blockBefore) await mine();
      return fetch(...request);
    },
  };
  /** `prepare` gives a fresh action each time. Its result must be `right`, wherever the block comes. */
  const check = async (prepare, right) => {
    const during = async (at) => {
      const action = await prepare();
      [requests, blockBefore] = [0, at];
      const result = await action().catch((error) => `stopped: ${error.message}`);
      blockBefore = 0;
      return result;
    };
    assert.deepEqual(await during(0), right);
    const count = requests;
    for (let at = 1; at <= count; at++) {
      const found = await during(at);
      assert.deepEqual(found, right, `a block before request ${at} of ${count}: [${found}] and not [${right}]`);
    }
  };
  await run({ reader, check });
}

test('A9 regtest: one block at any moment of the search hides no payment link', () =>
  withStrangerRegtest((regtest) => withBlockAtEveryRequest(regtest, async ({ reader, check }) => {
    const { compileContract, out, send } = regtest;
    const tokenId = compileContract(OPEN_MINT_TOKEN_SRC, { contract: 'TestA5Token', bindings: {} }).policy.root;
    const { made, changeRoot, search, listed, expected } = await withPaymentLinks(regtest, 101, [20_000_000n], reader);
    await send([out(tokenId, 0n, [changeRoot]), ...Array.from({ length: 150 }, () => out(tokenId, 0n, [made[0].root]))]);
    await check(async () => {
      const find = await search();
      return async () => listed(await find());
    }, expected);
  })));

test('A9 regtest: one block at any moment stops no contract call whose coin lies behind copies', () =>
  withStrangerRegtest((regtest) => withBlockAtEveryRequest(regtest, async ({ reader, check }) => {
    const { compileContract, out, send, shop, newWallet } = regtest;
    const tokenId = compileContract(OPEN_MINT_TOKEN_SRC, { contract: 'TestA5Token', bindings: {} }).policy.root;
    const copies = Array.from({ length: 150 }, () => out(tokenId, 0n, [shop.policy.root]));
    const coin = await send([...copies, out(null, 7_000_000n, [shop.policy.root])]);
    for (const read of ['resolveInputCoin', 'resolveReadCoin']) {
      await check(async () => {
        const { wallet } = await newWallet(102, undefined, reader);
        return async () => (await wallet[read](coin.wireTxid, 150, [shop.policy.root])).value;
      }, 7_000_000n);
    }
  })));
