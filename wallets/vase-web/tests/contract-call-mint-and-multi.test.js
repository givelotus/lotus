import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import {
  LOTUS_REGTEST,
  decodeLotusTransaction,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  validateContractCallIntent,
} from '@givelotus/browser-connect';

const hexToUint8 = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const uint8ToHex = (bytes) => Buffer.from(bytes).toString('hex');

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const contractCallMod = await server.ssrLoadModule('/src/contract-call.js');
    const intentMod = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const compilerGenericMod = await server.ssrLoadModule('@givelotus/compiler/generic');
    const compilerVmMod = await server.ssrLoadModule('@givelotus/compiler/vm');
    await fn({
      walletMod,
      networkMod,
      contractCallMod,
      intentMod,
      compilerGenericMod,
      compilerVmMod,
    });
  } finally {
    await server.close();
  }
}

function makeMockIndexer(utxosByRoot, txOutputsByTxid = new Map()) {
  const broadcasted = [];
  return {
    broadcasted,
    txOutputsByTxid,
    async tipHeight() {
      return 200;
    },
    async feeRate() {
      return { relayAtomsPerKcu: 10_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 };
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
    async transactionState(txid) {
      return txOutputsByTxid.has(txid) ? 'confirmed' : 'unknown';
    },
    async broadcast(rawHex) {
      broadcasted.push(rawHex);
    },
  };
}

async function createFundedTestWallet(
  { walletMod, networkMod },
  { nativeCoins = [5_000_000n, 3_000_000n], seedByte = 19, txOutputsByTxid = new Map() } = {},
) {
  const seed = new Uint8Array(64).fill(seedByte);
  const checkpoint = { height: 1, hash: '11'.repeat(32) };
  const utxosByRoot = new Map();
  const indexer = makeMockIndexer(utxosByRoot, txOutputsByTxid);
  const store = walletMod.memoryLotusWalletStore();

  const wallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed,
    checkpoint,
    indexer,
    storeFor: () => store,
  });

  const firstAddr = wallet.localReceiveAddress().raw;
  const receiveRoot = networkMod.lotusAddressRoot('regtest', firstAddr);
  const utxos = nativeCoins.map((value, idx) => ({
    txid: `${(idx + 1).toString(16).padStart(2, '0')}`.repeat(32),
    outIdx: idx,
    value,
    height: 150,
    coinbase: false,
  }));
  utxosByRoot.set(receiveRoot, utxos);
  await wallet.sync();
  return { wallet, indexer, utxos, receiveRoot };
}

function toVmOutput(o) {
  const flags = (o.tokenId ? 1 : 0) | (o.burn ? 2 : 0) | (o.stateRoot ? 4 : 0);
  return {
    flags,
    value: o.value,
    ...(o.tokenId ? { tokenId: o.tokenId } : {}),
    ...(o.stateRoot ? { stateRoot: o.stateRoot } : {}),
    branches: o.branches,
    paths: o.paths,
  };
}

test('Path A fund+mint: mintInputs + requiredWalletOutpoints + stateRoot produces consensus-valid P01/P03 mint tx', async () => {
  await withViteModules(async (mods) => {
    const { wallet } = await createFundedTestWallet(mods, {
      nativeCoins: [2_000_000n, 15_000_000n],
      seedByte: 23,
    });

    // 1. wallet_getFundingOutpoint selects the largest native coin >= minAtoms
    const outpointRes = await mods.intentMod.handleGetFundingOutpointRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'req-funding-1',
        method: 'wallet_getFundingOutpoint',
        caip2: LOTUS_REGTEST_CAIP2,
        minAtoms: '10000000',
      },
      {},
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => wallet,
      },
    );
    assert.ok('result' in outpointRes, `expected result, got ${JSON.stringify(outpointRes)}`);
    assert.equal(outpointRes.result.txid, '02'.repeat(32));
    assert.equal(outpointRes.result.vout, 1);
    assert.equal(outpointRes.result.valueAtoms, '15000000');

    // 2. Compile a real singleton token mint contract + waiting game contract
    const source = `
pragma edition "2026.5";
pragma optimizer "v2";

contract GameBox<owner: PublicKey> {
    function open(sig: Signature) {
        require(checksig(sig, owner));
    }
}

token SingletonMint<genesis_txid: TxId, genesis_vout: Int> {
    function mint(amount: Amount, game_root: BranchRoot, thread_root: BranchRoot) {
        require(bin2num(num2bin(amount, 16)) == 1);
        has_genesis = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.txid == genesis_txid && inp.vout == genesis_vout {
                has_genesis += 1;
            }
        }
        require(has_genesis == 1);
        require(tx.outputs[0].exclusive_branch(game_root));
        require(tx.outputs[0].flags == 0);
        require(tx.outputs[1].token_id == this.root);
        require(bin2num(num2bin(tx.outputs[1].value, 16)) == 1);
        require(tx.outputs[1].exclusive_branch(thread_root));
        require(tx.outputs[1].flags == 5);
    }
}
`;
    const { compileContract } = mods.compilerGenericMod;
    const gameArtifact = compileContract(source, {
      contract: 'GameBox',
      bindings: {
        GameBox: { owner: wallet.primaryPublicKeyHex },
        SingletonMint: {
          genesis_txid: outpointRes.result.txid,
          genesis_vout: BigInt(outpointRes.result.vout),
        },
      },
    });
    const mintArtifact = compileContract(source, {
      contract: 'SingletonMint',
      bindings: {
        GameBox: { owner: wallet.primaryPublicKeyHex },
        SingletonMint: {
          genesis_txid: outpointRes.result.txid,
          genesis_vout: BigInt(outpointRes.result.vout),
        },
      },
    });
    const threadRootHex = 'aa'.repeat(32);
    const initStateRootHex = 'bb'.repeat(32);
    const matchTokenId = mintArtifact.policy.root.toLowerCase();

    const validatedIntent = validateContractCallIntent(
      {
        kind: 'contractCall',
        artifact: gameArtifact,
        method: 'open',
        args: {},
        mintInputs: [
          {
            artifact: mintArtifact,
            method: 'mint',
            args: {
              game_root: gameArtifact.policy.root.toLowerCase(),
              thread_root: threadRootHex,
            },
          },
        ],
        requiredWalletOutpoints: [
          {
            prevTxid: outpointRes.result.txid,
            prevIndex: outpointRes.result.vout,
          },
        ],
        outputs: [
          {
            value: 10_000_000n,
            branches: [gameArtifact.policy.root.toLowerCase()],
            paths: [[0]],
          },
          {
            value: 1n,
            asset: matchTokenId,
            stateRoot: initStateRootHex,
            branches: [threadRootHex],
            paths: [[0]],
          },
        ],
      },
      LOTUS_REGTEST_CAIP2,
    );

    const prepared = await mods.contractCallMod.prepareVerifiedContractCall({
      intent: validatedIntent,
      caip2: LOTUS_REGTEST_CAIP2,
      wallet,
    });
    assert.equal(prepared.summary.mode, 'fund');
    assert.ok(prepared.summary.feeAtoms > 0n);

    const executed = await prepared.execute({ broadcast: false });
    assert.ok(executed.rawTx instanceof Uint8Array);

    const decoded = decodeLotusTransaction(LOTUS_REGTEST, executed.rawTx);
    assert.equal(decoded.inputs.length, 2, 'expected 1 wallet spend input + 1 mint input');
    assert.equal(decoded.inputs[0].kind, 'spend');
    assert.equal(uint8ToHex(decoded.inputs[0].prevTxid), outpointRes.result.txid);
    assert.equal(decoded.inputs[0].prevIndex, outpointRes.result.vout);
    assert.equal(decoded.inputs[1].kind, 'mint');
    assert.equal(uint8ToHex(decoded.inputs[1].tokenId), matchTokenId);
    assert.equal(decoded.outputs.length, 3, 'expected GameBox + ThreadOpen + wallet change');
    assert.equal(decoded.outputs[0].value, 10_000_000n);
    assert.equal(decoded.outputs[1].value, 1n);
    assert.equal(uint8ToHex(decoded.outputs[1].tokenId), matchTokenId);
    assert.equal(uint8ToHex(decoded.outputs[1].stateRoot), initStateRootHex);

    // 3. Evaluate SingletonMint.mint in the P03 VM against the actual decoded transaction!
    const ids = lotusTransactionIdentities(LOTUS_REGTEST, decoded);
    const vmOutputs = decoded.outputs.map(toVmOutput);
    const mintWitness = decoded.inputs[1].witness;
    const vmRes = mods.compilerVmMod.evaluateScript(
      mintWitness.script,
      mintWitness.arguments,
      {
        invocation: {
          invocationKind: 'mint',
          mintDelta: 1n,
          inputIndex: 1,
          branchRoot: hexToUint8(matchTokenId),
          selectedPathIndex: 0,
          selectedBranchIndex: 0,
          inputs: [
            {
              flags: 1,
              coin: {
                flags: 0,
                value: 15_000_000n,
                branches: [hexToUint8(wallet.rootAt(0, 0))],
                paths: [[0]],
              },
            },
            { flags: 3 },
          ],
          outputs: vmOutputs,
          transaction: {
            lock: 0n,
            inputs: [
              {
                prevTxid: decoded.inputs[0].prevTxid,
                prevIndex: decoded.inputs[0].prevIndex,
                sequence: decoded.inputs[0].sequence,
                flags: 1,
              },
              {
                prevTxid: decoded.inputs[1].tokenId,
                prevIndex: 0,
                sequence: 0xffffffff,
                flags: 3,
              },
            ],
            outputs: vmOutputs,
          },
          chainId: hexToUint8(wallet.chainId),
          txid: ids.txid,
        },
      },
    );
    assert.ok(vmRes !== undefined, 'SingletonMint.mint must succeed in P03 VM');
  });
});

test('Path B2 multi-contract: 2 contractInputs with per-input spend + wallet co-funding evaluates cleanly in P03 VM', async () => {
  await withViteModules(async (mods) => {
    const txOutputsByTxid = new Map();
    const { wallet } = await createFundedTestWallet(mods, {
      nativeCoins: [20_000_000n],
      seedByte: 31,
      txOutputsByTxid,
    });

    const source = `
pragma edition "2026.5";
pragma optimizer "v2";

contract GameVault<player: PublicKey, match_token_id: Bytes32> {
    function step(sig: Signature) {
        require(checksig(sig, player));
        require(bytes32(tx.inputs[1].coin.token_id) == match_token_id);
        require(tx.outputs[0].exclusive_branch(this.root));
        require(tx.outputs[0].value == this.coin.value * 2);
    }
}

contract ThreadVault<game_root: BranchRoot> {
    function advance() {
        require(tx.inputs[0].is_spend);
        require(tx.inputs[0].coin.requires_branch(game_root));
        require(tx.outputs[1].exclusive_branch(this.root));
        require(tx.outputs[1].token_id == this.coin.token_id);
        require(bin2num(num2bin(tx.outputs[1].value, 16)) == 1);
    }
}
`;
    const { compileContract } = mods.compilerGenericMod;
    const tokenIdHex = 'cc'.repeat(32);
    const gameArtifact = compileContract(source, {
      contract: 'GameVault',
      bindings: {
        GameVault: {
          player: wallet.primaryPublicKeyHex,
          match_token_id: tokenIdHex,
        },
        ThreadVault: {
          game_root: '00'.repeat(32),
        },
      },
    });
    const gameRootHex = gameArtifact.policy.root.toLowerCase();

    const threadArtifact = compileContract(source, {
      contract: 'ThreadVault',
      bindings: {
        GameVault: {
          player: wallet.primaryPublicKeyHex,
          match_token_id: tokenIdHex,
        },
        ThreadVault: {
          game_root: gameRootHex,
        },
      },
    });
    const threadRootHex = threadArtifact.policy.root.toLowerCase();

    const prevTxid = '44'.repeat(32);
    const gameCoinSpec = {
      value: 5_000_000n,
      branches: [gameRootHex],
      paths: [[0]],
    };
    const threadCoinSpec = {
      value: 1n,
      asset: tokenIdHex,
      stateRoot: '11'.repeat(32),
      branches: [threadRootHex],
      paths: [[0]],
    };
    txOutputsByTxid.set(prevTxid, [
      {
        outIdx: 0,
        value: 5_000_000n,
        branches: [gameRootHex],
        paths: [[0]],
        spent: false,
      },
      {
        outIdx: 1,
        value: 1n,
        tokenId: tokenIdHex,
        stateRoot: '11'.repeat(32),
        branches: [threadRootHex],
        paths: [[0]],
        spent: false,
      },
    ]);

    const validatedIntent = validateContractCallIntent(
      {
        kind: 'contractCall',
        artifact: gameArtifact,
        method: 'step',
        args: { sig: null },
        contractInputs: [
          {
            prevTxid,
            prevIndex: 0,
            coin: gameCoinSpec,
          },
          {
            prevTxid,
            prevIndex: 1,
            coin: threadCoinSpec,
            spend: {
              path: [0],
              witnesses: [
                {
                  artifact: threadArtifact,
                  method: 'advance',
                  args: {},
                },
              ],
            },
          },
        ],
        outputs: [
          {
            value: 10_000_000n,
            branches: [gameRootHex],
            paths: [[0]],
          },
          {
            value: 1n,
            asset: tokenIdHex,
            branches: [threadRootHex],
            paths: [[0]],
          },
        ],
      },
      LOTUS_REGTEST_CAIP2,
    );

    const prepared = await mods.contractCallMod.prepareVerifiedContractCall({
      intent: validatedIntent,
      caip2: LOTUS_REGTEST_CAIP2,
      wallet,
    });
    assert.equal(prepared.summary.mode, 'cofund');
    assert.equal(prepared.summary.contractSpendAtoms, 5_000_000n);
    assert.equal(prepared.summary.contractContinuationAtoms, 10_000_000n);

    const executed = await prepared.execute({ broadcast: false });
    const decoded = decodeLotusTransaction(LOTUS_REGTEST, executed.rawTx);
    assert.equal(decoded.inputs.length, 3, 'expected GameVault + ThreadVault + wallet funding input');
    assert.equal(uint8ToHex(decoded.inputs[0].prevTxid), prevTxid);
    assert.equal(decoded.inputs[0].prevIndex, 0);
    assert.equal(uint8ToHex(decoded.inputs[1].prevTxid), prevTxid);
    assert.equal(decoded.inputs[1].prevIndex, 1);

    // Evaluate ThreadVault.advance (input 1) in P03 VM to prove multi-contract input ordering & witness
    const ids = lotusTransactionIdentities(LOTUS_REGTEST, decoded);
    const vmOutputs = decoded.outputs.map(toVmOutput);
    const vmInputs = [
      {
        flags: 1,
        coin: {
          flags: 0,
          value: 5_000_000n,
          branches: [hexToUint8(gameRootHex)],
          paths: [[0]],
        },
      },
      {
        flags: 1,
        coin: {
          flags: 5,
          value: 1n,
          tokenId: hexToUint8(tokenIdHex),
          stateRoot: hexToUint8('11'.repeat(32)),
          branches: [hexToUint8(threadRootHex)],
          paths: [[0]],
        },
      },
      {
        flags: 1,
        coin: {
          flags: 0,
          value: 20_000_000n,
          branches: [hexToUint8(wallet.rootAt(0, 0))],
          paths: [[0]],
        },
      },
    ];
    const vmTx = {
      lock: 0n,
      inputs: decoded.inputs.map((inp) => ({
        prevTxid: inp.prevTxid,
        prevIndex: inp.prevIndex,
        sequence: inp.sequence,
        flags: 1,
      })),
      outputs: vmOutputs,
    };

    const threadWitness = decoded.inputs[1].witnesses[0];
    mods.compilerVmMod.evaluateScript(threadWitness.script, threadWitness.arguments, {
      invocation: {
        invocationKind: 'spend',
        inputIndex: 1,
        branchRoot: hexToUint8(threadRootHex),
        selectedPathIndex: 0,
        selectedBranchIndex: 0,
        inputs: vmInputs,
        outputs: vmOutputs,
        transaction: vmTx,
        chainId: hexToUint8(wallet.chainId),
        txid: ids.txid,
      },
    });
  });
});
