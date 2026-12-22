import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { schnorr } from '@noble/curves/secp256k1';
import { compileContract, lintContract, verifyArtifactSource } from '../dist/generic.js';
import { assertContractArtifact } from '../dist/call-runtime.js';
import { hex, tagged, concat, uint, unhex } from '../dist/compiler.js';
import {
  compileStandardContract,
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
} from '../dist/std.js';
import { hashTokenMetadata } from '../dist/token-metadata.js';
import {
  finalizeTransactionCall,
  prepareTransactionCall,
} from '../dist/transaction-runtime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GALLERY_DIR = path.resolve(__dirname, '../examples/gallery');

const PROFILE = 'P01-P02-P03-candidate-2026-10-14';
const CHAIN_ID = '44'.repeat(32);
const FEE_POLICY = {
  parameters: { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n },
};

const secretIssuer = unhex('00'.repeat(31) + '02');
const secretAlice = unhex('00'.repeat(31) + '03');
const secretBob = unhex('00'.repeat(31) + '04');
const pkIssuer = hex(schnorr.getPublicKey(secretIssuer));
const pkAlice = hex(schnorr.getPublicKey(secretAlice));
const pkBob = hex(schnorr.getPublicKey(secretBob));

const walletSrc =
  'pragma edition "2026.2"; pragma optimizer "v2"; ' +
  'contract HolderWallet<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }';
const aliceWallet = compileContract(walletSrc, {
  contract: 'HolderWallet',
  bindings: { HolderWallet: { owner: pkAlice } },
});
const bobWallet = compileContract(walletSrc, {
  contract: 'HolderWallet',
  bindings: { HolderWallet: { owner: pkBob } },
});

function stateHash(...items) {
  return hex(tagged('state', concat(...items)));
}

function int128Bytes(n) {
  const v = n < 0n ? (1n << 128n) + n : n;
  return uint(v, 16);
}

function signPlan(plan, keyForRequest) {
  const sigs = {};
  for (const req of plan.requests) {
    sigs[req.key] = schnorr.sign(
      unhex(req.digest),
      keyForRequest(req),
      new Uint8Array(32),
    );
  }
  return sigs;
}

test('1. Stateless LRC-20: StandardTransferRules + MetadataFungibleToken mint and multi-branch transfer', () => {
  const { artifact: rules, warnings: rulesWarnings } = compileStandardContract(
    'std/tokens/standard-transfer-rules',
  );
  assert.equal(rulesWarnings.length, 0);
  assert.equal(rules.policy.root, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);

  const metaHash = hashTokenMetadata({
    name: 'Lotus USD',
    symbol: 'LUSD',
    decimals: 6,
  });
  const { artifact: token, warnings: tokenWarnings } = compileStandardContract(
    'std/tokens/lrc20',
    {
      issuer: pkIssuer,
      metadata_hash: metaHash,
      transfer_rules: rules.policy.root,
    },
  );
  assert.equal(tokenWarnings.length, 0);
  assertContractArtifact(rules);
  assertContractArtifact(token);
  verifyArtifactSource(rules);
  verifyArtifactSource(token);

  const tokenId = token.policy.root;
  const aliceNative = {
    flags: 0,
    value: 50000n,
    branches: [aliceWallet.policy.root],
    paths: [[0]],
  };
  const aliceTokenOut = {
    flags: 1,
    value: 1000n,
    tokenId,
    branches: [aliceWallet.policy.root, rules.policy.root],
    paths: [[0, 1]],
  };

  // Mint transaction: native fee spend + token mint input -> [owner, transfer_rules] token output
  const mintPlan = prepareTransactionCall({
    profile: PROFILE,
    chainId: CHAIN_ID,
    fee: FEE_POLICY,
    inputs: [
      {
        kind: 'spend',
        prevTxid: '10'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: aliceNative,
        pathIndex: 0,
        witnesses: [{ artifact: aliceWallet, methodName: 'spend', args: { signature: null } }],
      },
      {
        kind: 'mint',
        artifact: token,
        methodName: 'issue',
        args: { commitment: unhex(metaHash), signature: null },
      },
    ],
    outputs: [
      aliceTokenOut,
      { flags: 0, value: 40000n, branches: [aliceWallet.policy.root], paths: [[0]] },
    ],
  });
  assert.equal(mintPlan.tokenDeltas[tokenId], 1000n);
  const mintFinal = finalizeTransactionCall(
    mintPlan,
    signPlan(mintPlan, (r) => (r.tokenId ? secretIssuer : secretAlice)),
  );
  assert.equal(mintFinal.txid, mintPlan.txid);

  // Transfer transaction: multi-branch [owner, transfer_rules] spend with 2 witnesses
  const transferPlan = prepareTransactionCall({
    profile: PROFILE,
    chainId: CHAIN_ID,
    fee: FEE_POLICY,
    inputs: [
      {
        kind: 'spend',
        prevTxid: mintFinal.txid,
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: aliceTokenOut,
        pathIndex: 0,
        witnesses: [
          { artifact: aliceWallet, methodName: 'spend', args: { signature: null } },
          { artifact: rules, methodName: 'transfer', args: {} },
        ],
      },
      {
        kind: 'spend',
        prevTxid: mintFinal.txid,
        prevIndex: 1,
        sequence: 0xffffffff,
        coin: { flags: 0, value: 40000n, branches: [aliceWallet.policy.root], paths: [[0]] },
        pathIndex: 0,
        witnesses: [{ artifact: aliceWallet, methodName: 'spend', args: { signature: null } }],
      },
    ],
    outputs: [
      {
        flags: 1,
        value: 600n,
        tokenId,
        branches: [bobWallet.policy.root, rules.policy.root],
        paths: [[0, 1]],
      },
      {
        flags: 1,
        value: 400n,
        tokenId,
        branches: [aliceWallet.policy.root, rules.policy.root],
        paths: [[0, 1]],
      },
      { flags: 0, value: 30000n, branches: [aliceWallet.policy.root], paths: [[0]] },
    ],
  });
  const transferFinal = finalizeTransactionCall(
    transferPlan,
    signPlan(transferPlan, () => secretAlice),
  );
  assert.equal(transferFinal.txid, transferPlan.txid);
});

test('2. Stateful LRC-20: StatefulTokenRules transfer, split, and 2-to-1 merge', () => {
  const { artifact: rules } = compileStandardContract(
    'std/tokens/stateful-token-rules',
  );
  const { artifact: token, warnings: tokenWarnings } = compileStandardContract(
    'std/tokens/stateful-token',
    { issuer: pkIssuer },
  );
  assert.equal(tokenWarnings.length, 0);
  assert.deepEqual(rules.methods.map((m) => m.name).sort(), ['merge', 'split', 'transfer']);

  const tokenId = token.policy.root;
  const state100 = stateHash(int128Bytes(100n), int128Bytes(10n));
  const state60 = stateHash(int128Bytes(60n), int128Bytes(10n));
  const state40 = stateHash(int128Bytes(40n), int128Bytes(10n));

  const coinA = {
    flags: 5, // hasToken | hasState
    value: 600n,
    tokenId,
    stateRoot: state60,
    branches: [aliceWallet.policy.root, rules.policy.root],
    paths: [[0, 1]],
  };
  const coinB = {
    flags: 5,
    value: 400n,
    tokenId,
    stateRoot: state40,
    branches: [aliceWallet.policy.root, rules.policy.root],
    paths: [[0, 1]],
  };
  const mergedOut = {
    flags: 5,
    value: 1000n,
    tokenId,
    stateRoot: state100,
    branches: [aliceWallet.policy.root, rules.policy.root],
    paths: [[0, 1]],
  };

  // 2-to-1 merge in 1 atomic transaction (2 multi-branch token inputs + 1 native fee input)
  const mergePlan = prepareTransactionCall({
    profile: PROFILE,
    chainId: CHAIN_ID,
    fee: FEE_POLICY,
    inputs: [
      {
        kind: 'spend',
        prevTxid: '21'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: coinA,
        pathIndex: 0,
        witnesses: [
          { artifact: aliceWallet, methodName: 'spend', args: { signature: null } },
          {
            artifact: rules,
            methodName: 'merge',
            args: { weight_a: 60n, lock_a: 10n, weight_b: 40n, lock_b: 10n },
          },
        ],
      },
      {
        kind: 'spend',
        prevTxid: '22'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: coinB,
        pathIndex: 0,
        witnesses: [
          { artifact: aliceWallet, methodName: 'spend', args: { signature: null } },
          {
            artifact: rules,
            methodName: 'merge',
            args: { weight_a: 60n, lock_a: 10n, weight_b: 40n, lock_b: 10n },
          },
        ],
      },
      {
        kind: 'spend',
        prevTxid: '23'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: { flags: 0, value: 50000n, branches: [aliceWallet.policy.root], paths: [[0]] },
        pathIndex: 0,
        witnesses: [{ artifact: aliceWallet, methodName: 'spend', args: { signature: null } }],
      },
    ],
    outputs: [
      mergedOut,
      { flags: 0, value: 40000n, branches: [aliceWallet.policy.root], paths: [[0]] },
    ],
  });
  assert.equal(mergePlan.requests.length, 3);
  const mergeFinal = finalizeTransactionCall(
    mergePlan,
    signPlan(mergePlan, () => secretAlice),
  );
  assert.equal(mergeFinal.txid, mergePlan.txid);
});

test('3. Wrapped-Token Vault: atomic deposit+mint in 1 tx and burn+withdraw in 1 tx (no approve)', () => {
  const src = readFileSync(path.join(GALLERY_DIR, 'wrapped-token-vault.lotus'), 'utf8');
  const { artifact: stdRules } = compileStandardContract('std/tokens/standard-transfer-rules');
  const underlyingTokenId = 'aa'.repeat(32);

  const vaultOpts = {
    contract: 'WrappedVault',
    bindings: {
      WrappedVault: {
        underlying_token: underlyingTokenId,
        underlying_rules: stdRules.policy.root,
      },
    },
  };
  const vault = compileContract(src, vaultOpts);
  const wrappedOpts = {
    contract: 'WrappedToken',
    bindings: {
      WrappedToken: {
        underlying_token: underlyingTokenId,
        vault_branch: vault.policy.root,
        underlying_rules: stdRules.policy.root,
        wrapped_rules: stdRules.policy.root,
      },
    },
  };
  const wrappedToken = compileContract(src, wrappedOpts);

  assert.equal(lintContract(src, vaultOpts).length, 0);
  assert.equal(lintContract(src, wrappedOpts).length, 0);
  assertContractArtifact(vault);
  assertContractArtifact(wrappedToken);
  verifyArtifactSource(vault);
  verifyArtifactSource(wrappedToken);

  const wrappedTokenId = wrappedToken.policy.root;
  const vaultStateRoot = stateHash(unhex(wrappedTokenId));

  // Atomic Deposit + Mint in 1 tx
  const userUnderlyingCoin = {
    flags: 1,
    value: 1000n,
    tokenId: underlyingTokenId,
    branches: [aliceWallet.policy.root, stdRules.policy.root],
    paths: [[0, 1]],
  };
  const vaultCustodyOut = {
    flags: 5, // hasToken | hasState
    value: 1000n,
    tokenId: underlyingTokenId,
    stateRoot: vaultStateRoot,
    branches: [vault.policy.root, stdRules.policy.root],
    paths: [[0, 1]],
  };
  const userWrappedOut = {
    flags: 1,
    value: 1000n,
    tokenId: wrappedTokenId,
    branches: [aliceWallet.policy.root, stdRules.policy.root],
    paths: [[0, 1]],
  };

  const depositMintPlan = prepareTransactionCall({
    profile: PROFILE,
    chainId: CHAIN_ID,
    fee: FEE_POLICY,
    inputs: [
      {
        kind: 'spend',
        prevTxid: '31'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: userUnderlyingCoin,
        pathIndex: 0,
        witnesses: [
          { artifact: aliceWallet, methodName: 'spend', args: { signature: null } },
          { artifact: stdRules, methodName: 'transfer', args: {} },
        ],
      },
      {
        kind: 'mint',
        artifact: wrappedToken,
        methodName: 'mint_wrapped',
        args: {},
      },
      {
        kind: 'spend',
        prevTxid: '32'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: { flags: 0, value: 50000n, branches: [aliceWallet.policy.root], paths: [[0]] },
        pathIndex: 0,
        witnesses: [{ artifact: aliceWallet, methodName: 'spend', args: { signature: null } }],
      },
    ],
    outputs: [
      vaultCustodyOut,
      userWrappedOut,
      { flags: 0, value: 40000n, branches: [aliceWallet.policy.root], paths: [[0]] },
    ],
  });
  assert.equal(depositMintPlan.tokenDeltas[wrappedTokenId], 1000n);
  const depositMintFinal = finalizeTransactionCall(
    depositMintPlan,
    signPlan(depositMintPlan, () => secretAlice),
  );
  assert.equal(depositMintFinal.txid, depositMintPlan.txid);

  // Atomic Burn + Withdraw in 1 tx (implicit burn of 400 wrapped tokens -> withdraw 400 underlying)
  const burnWithdrawPlan = prepareTransactionCall({
    profile: PROFILE,
    chainId: CHAIN_ID,
    fee: FEE_POLICY,
    inputs: [
      {
        kind: 'spend',
        prevTxid: depositMintFinal.txid,
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: vaultCustodyOut,
        pathIndex: 0,
        witnesses: [
          {
            artifact: vault,
            methodName: 'withdraw',
            args: { wrapped_token: unhex(wrappedTokenId), withdraw_amount: 400n },
          },
          { artifact: stdRules, methodName: 'transfer', args: {} },
        ],
      },
      {
        kind: 'spend',
        prevTxid: depositMintFinal.txid,
        prevIndex: 1,
        sequence: 0xffffffff,
        coin: userWrappedOut,
        pathIndex: 0,
        witnesses: [
          { artifact: aliceWallet, methodName: 'spend', args: { signature: null } },
          { artifact: stdRules, methodName: 'transfer', args: {} },
        ],
      },
      {
        kind: 'spend',
        prevTxid: depositMintFinal.txid,
        prevIndex: 2,
        sequence: 0xffffffff,
        coin: { flags: 0, value: 40000n, branches: [aliceWallet.policy.root], paths: [[0]] },
        pathIndex: 0,
        witnesses: [{ artifact: aliceWallet, methodName: 'spend', args: { signature: null } }],
      },
    ],
    outputs: [
      {
        flags: 5,
        value: 600n,
        tokenId: underlyingTokenId,
        stateRoot: vaultStateRoot,
        branches: [vault.policy.root, stdRules.policy.root],
        paths: [[0, 1]],
      },
      {
        flags: 1,
        value: 400n,
        tokenId: underlyingTokenId,
        branches: [aliceWallet.policy.root, stdRules.policy.root],
        paths: [[0, 1]],
      },
      {
        flags: 1,
        value: 600n,
        tokenId: wrappedTokenId,
        branches: [aliceWallet.policy.root, stdRules.policy.root],
        paths: [[0, 1]],
      },
      { flags: 0, value: 30000n, branches: [aliceWallet.policy.root], paths: [[0]] },
    ],
  });
  const burnWithdrawFinal = finalizeTransactionCall(
    burnWithdrawPlan,
    signPlan(burnWithdrawPlan, () => secretAlice),
  );
  assert.equal(burnWithdrawFinal.txid, burnWithdrawPlan.txid);
});

test('4. Atomic DEX Swap: spend user token UTXO + pool reserve UTXOs in 1 atomic tx', () => {
  const src = readFileSync(path.join(GALLERY_DIR, 'atomic-dex-swap.lotus'), 'utf8');
  const { artifact: stdRules } = compileStandardContract('std/tokens/standard-transfer-rules');
  const tokenA = 'aa'.repeat(32);
  const tokenB = 'bb'.repeat(32);

  const poolOpts = {
    contract: 'AtomicDexPool',
    bindings: {
      AtomicDexPool: {
        token_a: tokenA,
        token_b: tokenB,
        rules_a: stdRules.policy.root,
        rules_b: stdRules.policy.root,
        fee_bps: 30n,
      },
    },
  };
  const pool = compileContract(src, poolOpts);

  assert.equal(lintContract(src, poolOpts).length, 0);
  assertContractArtifact(pool);
  verifyArtifactSource(pool);
  assert.deepEqual(pool.methods.map((m) => m.name).sort(), ['swap_a_for_b', 'swap_b_for_a']);

  const poolACoin = {
    flags: 1,
    value: 100000n,
    tokenId: tokenA,
    branches: [pool.policy.root, stdRules.policy.root],
    paths: [[0, 1]],
  };
  const poolBCoin = {
    flags: 1,
    value: 100000n,
    tokenId: tokenB,
    branches: [pool.policy.root, stdRules.policy.root],
    paths: [[0, 1]],
  };
  const userACoin = {
    flags: 1,
    value: 10000n,
    tokenId: tokenA,
    branches: [aliceWallet.policy.root, stdRules.policy.root],
    paths: [[0, 1]],
  };

  // Swap 10,000 tokenA -> 9,066 tokenB (0.3% fee: 10000 * 9970 * 100000 / (100000 * 10000 + 10000 * 9970) = 9066)
  const swapPlan = prepareTransactionCall({
    profile: PROFILE,
    chainId: CHAIN_ID,
    fee: FEE_POLICY,
    inputs: [
      {
        kind: 'spend',
        prevTxid: '41'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: poolACoin,
        pathIndex: 0,
        witnesses: [
          { artifact: pool, methodName: 'swap_a_for_b', args: { min_out: 9000n } },
          { artifact: stdRules, methodName: 'transfer', args: {} },
        ],
      },
      {
        kind: 'spend',
        prevTxid: '42'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: poolBCoin,
        pathIndex: 0,
        witnesses: [
          { artifact: pool, methodName: 'swap_a_for_b', args: { min_out: 9000n } },
          { artifact: stdRules, methodName: 'transfer', args: {} },
        ],
      },
      {
        kind: 'spend',
        prevTxid: '43'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: userACoin,
        pathIndex: 0,
        witnesses: [
          { artifact: aliceWallet, methodName: 'spend', args: { signature: null } },
          { artifact: stdRules, methodName: 'transfer', args: {} },
        ],
      },
      {
        kind: 'spend',
        prevTxid: '44'.repeat(32),
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: { flags: 0, value: 50000n, branches: [aliceWallet.policy.root], paths: [[0]] },
        pathIndex: 0,
        witnesses: [{ artifact: aliceWallet, methodName: 'spend', args: { signature: null } }],
      },
    ],
    outputs: [
      {
        flags: 1,
        value: 110000n,
        tokenId: tokenA,
        branches: [pool.policy.root, stdRules.policy.root],
        paths: [[0, 1]],
      },
      {
        flags: 1,
        value: 90934n,
        tokenId: tokenB,
        branches: [pool.policy.root, stdRules.policy.root],
        paths: [[0, 1]],
      },
      {
        flags: 1,
        value: 9066n,
        tokenId: tokenB,
        branches: [aliceWallet.policy.root, stdRules.policy.root],
        paths: [[0, 1]],
      },
      { flags: 0, value: 35000n, branches: [aliceWallet.policy.root], paths: [[0]] },
    ],
  });
  const swapFinal = finalizeTransactionCall(
    swapPlan,
    signPlan(swapPlan, () => secretAlice),
  );
  assert.equal(swapFinal.txid, swapPlan.txid);
});
