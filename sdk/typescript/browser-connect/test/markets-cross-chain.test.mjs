import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BROWSER_CONNECT_PROTOCOL,
  CAIP2_CHAINS,
  CROSS_CHAIN_RPC_METHODS,
  CrossChainUnsupportedError,
  LotusConnectCrossChainError,
  MIN_CLTV_TIMESTAMP_UNIX,
  MIN_SWAP_TIMELOCK_MARGIN_SECONDS,
  SCHNORR_UTXO_CHAINS,
  adaptorComplete,
  adaptorPreSign,
  adaptorPreparePoint,
  assertSafeSwapTimelocks,
  checkSessionAllowanceScope,
  computeSha256Hex,
  connectWallet,
  getExternalWalletFallback,
  getMultiChainAccounts,
  htlcClaim,
  htlcCreateLock,
  htlcGetStatus,
  htlcPrepareSecret,
  htlcRefund,
  isCrossChainUnsupportedError,
  isExternalWalletFallbackChain,
  isSafeSwapTimelocks,
  isSchnorrUtxoChain,
  matchesSessionAllowanceScope,
  validateContractCallIntent,
  validateContractCallTradePreview,
  validateSessionAllowancePayload,
  verifyHtlcPreimage,
} from '../dist/index.js'

const POOL_ROOT = 'aa'.repeat(32)
const EVIL_ROOT = 'ff'.repeat(32)
const PREIMAGE = '11'.repeat(32)
const ADAPTOR_POINT = `02${'ab'.repeat(32)}`
const SIGHASH = '22'.repeat(32)
const SCALAR = '33'.repeat(32)

function createMockArtifact(root = POOL_ROOT, method = 'swap') {
  return {
    schema: 'lotus/contract-artifact/2',
    contract: 'PadmaPool',
    methods: [{ name: method }],
    policy: { root },
  }
}

function createMockWalletWindow(onHandshakeInit) {
  const targetWindow = {
    location: { origin: 'https://padma.lotus.net' },
    postMessage(message, targetOrigin, transfer = []) {
      if (message?.protocol === BROWSER_CONNECT_PROTOCOL && message?.type === 'handshake-init') {
        const port2 = transfer[0]
        queueMicrotask(() => onHandshakeInit(message, targetOrigin, port2))
      }
    },
  }
  return { targetWindow }
}

describe('structured market tradePreview metadata', () => {
  it('validates swap and prediction tradePreview payloads and forwards them via callContract', async () => {
    const swapPreview = validateContractCallTradePreview({
      kind: 'swap',
      payAsset: 'XPI',
      payAmountAtoms: 10_000_000_000n,
      payDisplay: '10,000 XPI',
      receiveAsset: 'bb'.repeat(32),
      receiveAmountAtoms: '420500000',
      receiveMinAtoms: 418_400_000,
      receiveDisplay: '~420.50 TOKEN',
      slippageBps: 50,
      poolFeeBps: 30,
      routeLabel: 'AMM',
      verifiedToken: true,
      safetySummary: 'No freeze · No transfer tax',
    })
    assert.equal(swapPreview.kind, 'swap')
    assert.equal(swapPreview.payAmountAtoms, '10000000000')
    assert.equal(swapPreview.receiveMinAtoms, '418400000')
    assert.equal(swapPreview.routeLabel, 'AMM')
    assert.equal(swapPreview.verifiedToken, true)

    const predPreview = validateContractCallTradePreview({
      kind: 'prediction',
      marketTitle: 'Will BTC exceed $150k by Dec 31?',
      side: 'YES',
      action: 'buy',
      priceCents: 41,
      costAtoms: '100000000',
      maxPayoutAtoms: 243_900_000n,
      resolvesAtUnix: 1_800_000_000,
      oracleName: 'ClearForecasts Quorum',
      refundAfterUnix: 1_800_086_400,
    })
    assert.equal(predPreview.kind, 'prediction')
    assert.equal(predPreview.costAtoms, '100000000')
    assert.equal(predPreview.maxPayoutAtoms, '243900000')

    // Redeem allows zero costAtoms
    const redeemPreview = validateContractCallTradePreview({
      kind: 'prediction',
      marketTitle: 'Will BTC exceed $150k by Dec 31?',
      side: 'YES',
      action: 'redeem',
      priceCents: 100,
      costAtoms: 0,
      maxPayoutAtoms: '243900000',
      resolvesAtUnix: 1_800_000_000,
      oracleName: 'ClearForecasts Quorum',
      refundAfterUnix: 1_800_000_000,
    })
    assert.equal(redeemPreview.costAtoms, '0')

    // Forwarding through session.callContract
    const received = []
    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.start?.()
      port2.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-ack' })
      port2.onmessage = ({ data }) => {
        if (data?.type === 'connection-closed') return
        received.push(data)
        port2.postMessage({
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: data.id,
          result: { txid: 'cc'.repeat(32), broadcast: true },
        })
      }
    })

    const session = await connectWallet({ targetWindow, timeoutMs: 500 })
    try {
      await session.callContract({
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        artifact: createMockArtifact(),
        method: 'swap',
        outputs: [{ value: 10_000_000_000n, branches: [POOL_ROOT] }],
        tradePreview: swapPreview,
      })
      assert.equal(received[0].intent.tradePreview.kind, 'swap')
      assert.equal(received[0].intent.tradePreview.payDisplay, '10,000 XPI')
    } finally {
      session.close()
    }
  })

  it('rejects malformed or unsafe tradePreview metadata', () => {
    assert.throws(() =>
      validateContractCallTradePreview({
        kind: 'swap',
        payAsset: 'XPI',
        payAmountAtoms: '1000',
        payDisplay: '1 XPI',
        receiveAsset: 'TOK',
        receiveAmountAtoms: '100',
        receiveMinAtoms: '101', // exceeds receiveAmountAtoms
        receiveDisplay: '100 TOK',
        slippageBps: 50,
        poolFeeBps: 30,
        routeLabel: 'AMM',
      }),
    )

    assert.throws(() =>
      validateContractCallTradePreview({
        kind: 'swap',
        payAsset: 'XPI',
        payAmountAtoms: '1000',
        payDisplay: '1 XPI',
        receiveAsset: 'TOK',
        receiveAmountAtoms: '100',
        receiveMinAtoms: '99',
        receiveDisplay: '100 TOK',
        slippageBps: 10_001, // > 10000 bps
        poolFeeBps: 30,
        routeLabel: 'AMM',
      }),
    )

    assert.throws(() =>
      validateContractCallTradePreview({
        kind: 'swap',
        payAsset: 'XPI',
        payAmountAtoms: '1000',
        payDisplay: '1 XPI\nInjected', // control char / newline rejected
        receiveAsset: 'TOK',
        receiveAmountAtoms: '100',
        receiveMinAtoms: '99',
        receiveDisplay: '100 TOK',
        slippageBps: 50,
        poolFeeBps: 30,
        routeLabel: 'AMM',
      }),
    )

    assert.throws(() =>
      validateContractCallIntent({
        kind: 'contractCall',
        artifact: createMockArtifact(),
        method: 'buy',
        tradePreview: {
          kind: 'prediction',
          marketTitle: 'Test',
          side: 'YES',
          action: 'buy',
          priceCents: 50,
          costAtoms: '1000',
          maxPayoutAtoms: '2000',
          resolvesAtUnix: 1_800_086_400,
          oracleName: 'Oracle',
          refundAfterUnix: 1_800_000_000, // earlier than resolvesAtUnix
        },
      }),
    )
  })
})

describe('contract-root-scoped SessionAllowance & matchesSessionAllowanceScope', () => {
  const now = 1_750_000_000_000
  const baseGrant = {
    origin: 'https://padma.lotus.net',
    caip2: CAIP2_CHAINS.LOTUS_TESTNET,
    maxPerTxAtoms: 500_000n,
    maxPerCallAtoms: '250000',
    maxTotalAtoms: 1_000_000n,
    allowedKinds: ['contractCall'],
    allowedContractRoots: [POOL_ROOT.toUpperCase()],
    allowedMethods: ['swap', 'place_order', 'cancel'],
    grantedAt: now - 10_000,
    expiresAt: now + 3_600_000,
  }

  const validSwapIntent = {
    kind: 'contractCall',
    artifact: createMockArtifact(POOL_ROOT, 'swap'),
    method: 'swap',
    outputs: [{ value: 200_000n, branches: [POOL_ROOT] }],
    maxFeeAtoms: 5_000n,
  }

  it('validates allowedContractRoots and maxPerCallAtoms in validateSessionAllowancePayload', () => {
    const validated = validateSessionAllowancePayload(
      {
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        maxPerTxAtoms: 500_000n,
        maxPerCallAtoms: '250000',
        maxTotalAtoms: 1_000_000n,
        allowedKinds: ['contractCall'],
        allowedContractRoots: [POOL_ROOT.toUpperCase()],
        allowedMethods: ['swap', 'place_order', 'cancel'],
      },
      now,
      { requireScopedContractCall: true },
    )
    assert.deepEqual(validated.allowedContractRoots, [POOL_ROOT])
    assert.equal(validated.maxPerCallAtoms, 250_000n)
    assert.deepEqual(validated.allowedMethods, ['swap', 'place_order', 'cancel'])

    // Rejects maxPerCallAtoms > maxTotalAtoms
    assert.throws(() =>
      validateSessionAllowancePayload(
        {
          maxPerTxAtoms: 500_000n,
          maxPerCallAtoms: 2_000_000n,
          maxTotalAtoms: 1_000_000n,
          allowedKinds: ['contractCall'],
          allowedContractRoots: [POOL_ROOT],
          allowedMethods: ['swap'],
        },
        now,
        { requireScopedContractCall: true },
      ),
    )
  })

  it('allows matching contractCall intents within root, method, cap, and expiry bounds', () => {
    assert.equal(
      matchesSessionAllowanceScope(baseGrant, validSwapIntent, {
        now,
        origin: 'https://padma.lotus.net',
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        spentTotalAtoms: 100_000n,
      }),
      true,
    )
  })

  it('strictly rejects XSS / unverified contract roots, unscoped grants, and prototype pollution', () => {
    // Different/unverified contract root
    const evilIntent = {
      ...validSwapIntent,
      artifact: createMockArtifact(EVIL_ROOT, 'swap'),
    }
    const resRoot = checkSessionAllowanceScope(baseGrant, evilIntent, { now })
    assert.equal(resRoot.allowed, false)
    assert.match(resRoot.reason ?? '', /allowedContractRoots/)

    // Unscoped grant (no allowedContractRoots and no allowedBranchRoots)
    const unscopedGrant = {
      ...baseGrant,
      allowedContractRoots: undefined,
      allowedBranchRoots: undefined,
    }
    assert.equal(matchesSessionAllowanceScope(unscopedGrant, validSwapIntent, { now }), false)

    // Prototype pollution in artifact
    const pollutedArtifact = Object.create(null)
    pollutedArtifact.schema = 'lotus/contract-artifact/2'
    pollutedArtifact.policy = { root: POOL_ROOT }
    Object.defineProperty(pollutedArtifact, '__proto__', { value: {}, enumerable: true })
    assert.equal(
      matchesSessionAllowanceScope(
        baseGrant,
        { ...validSwapIntent, artifact: pollutedArtifact },
        { now },
      ),
      false,
    )
  })

  it('rejects disallowed methods, exceeded caps, expired grants, and origin/chain mismatches', () => {
    // Disallowed method
    assert.equal(
      matchesSessionAllowanceScope(
        baseGrant,
        { ...validSwapIntent, method: 'drain_all' },
        { now },
      ),
      false,
    )

    // Exceeds maxPerCallAtoms (250_000) even though under maxPerTxAtoms (500_000)
    const overPerCall = {
      ...validSwapIntent,
      outputs: [{ value: 300_000n, branches: [POOL_ROOT] }],
    }
    const resPerCall = checkSessionAllowanceScope(baseGrant, overPerCall, { now })
    assert.equal(resPerCall.allowed, false)
    assert.match(resPerCall.reason ?? '', /maxPerCallAtoms/)

    // Under-reported outputs but tradePreview.payAmountAtoms exceeds maxPerCallAtoms
    const spoofedOutputs = {
      ...validSwapIntent,
      outputs: [{ value: 1_000n, branches: [POOL_ROOT] }],
      tradePreview: {
        kind: 'swap',
        payAmountAtoms: '300000',
      },
    }
    assert.equal(matchesSessionAllowanceScope(baseGrant, spoofedOutputs, { now }), false)

    // Exceeds remaining cap
    assert.equal(
      matchesSessionAllowanceScope(baseGrant, validSwapIntent, {
        now,
        spentTotalAtoms: 850_000n, // only 150_000 left vs 205_000 spend
      }),
      false,
    )

    // Expired grant
    assert.equal(
      matchesSessionAllowanceScope(baseGrant, validSwapIntent, {
        now: baseGrant.expiresAt,
      }),
      false,
    )

    // Origin mismatch
    assert.equal(
      matchesSessionAllowanceScope(baseGrant, validSwapIntent, {
        now,
        origin: 'https://evil.example',
      }),
      false,
    )

    // CAIP-2 mismatch
    assert.equal(
      matchesSessionAllowanceScope(baseGrant, validSwapIntent, {
        now,
        caip2: CAIP2_CHAINS.LOTUS_REGTEST,
      }),
      false,
    )
  })
})

describe('cross-chain HTLC, Schnorr adaptor RPCs, fallbacks & timelock safety', () => {
  it('enforces timelock safety margins (T_A >= T_B + 14_400s)', () => {
    const nowUnix = 1_750_000_000
    const tB = nowUnix + 7_200
    const tASafeExact = tB + MIN_SWAP_TIMELOCK_MARGIN_SECONDS

    assert.doesNotThrow(() => assertSafeSwapTimelocks(tASafeExact, tB, { nowUnix }))
    assert.equal(isSafeSwapTimelocks(tASafeExact, tB, { nowUnix }), true)

    // 1 second short of 4h margin -> rejected
    assert.throws(
      () => assertSafeSwapTimelocks(tASafeExact - 1, tB, { nowUnix }),
      (err) => err instanceof LotusConnectCrossChainError && err.code === 'UNSAFE_TIMELOCK',
    )
    assert.equal(isSafeSwapTimelocks(tASafeExact - 1, tB, { nowUnix }), false)

    // T_B already expired
    assert.throws(
      () => assertSafeSwapTimelocks(nowUnix + 20_000, nowUnix - 1, { nowUnix }),
      (err) => err instanceof LotusConnectCrossChainError && err.code === 'UNSAFE_TIMELOCK',
    )

    // Block height instead of Unix timestamp (< 500_000_000)
    assert.throws(
      () => assertSafeSwapTimelocks(MIN_CLTV_TIMESTAMP_UNIX - 1, 100_000),
      (err) => err instanceof LotusConnectCrossChainError && err.code === 'UNSAFE_TIMELOCK',
    )

    // Cannot weaken margin below 4h
    assert.throws(
      () => assertSafeSwapTimelocks(tASafeExact, tB, { minMarginSeconds: 3_600 }),
      (err) => err instanceof LotusConnectCrossChainError && err.code === 'UNSAFE_TIMELOCK',
    )
  })

  it('executes all 6 HTLC RPCs and 3 Schnorr adaptor RPCs over BrowserConnectSession and MessagePort', async () => {
    const hashLockHex = await computeSha256Hex(PREIMAGE)
    assert.equal(await verifyHtlcPreimage(PREIMAGE, hashLockHex), true)
    assert.equal(await verifyHtlcPreimage('22'.repeat(32), hashLockHex), false)
    const prepareParams = []
    const claimParams = []

    const { targetWindow } = createMockWalletWindow((_msg, _origin, port2) => {
      port2.start?.()
      port2.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-ack' })
      port2.onmessage = ({ data }) => {
        if (data?.type === 'connection-closed') return
        const reply = (result) =>
          port2.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, id: data.id, result })

        switch (data.method) {
          case CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS:
            return reply({
              accounts: [
                {
                  chain: 'lotus',
                  caip2: CAIP2_CHAINS.LOTUS_TESTNET,
                  address: 'txpi1qexample',
                  publicKeyHex: ADAPTOR_POINT,
                },
                {
                  chain: 'bitcoincash',
                  caip2: 'bip122:000000000000000000651ef99cb9fcbe',
                  address: 'bitcoincash:qpexample',
                  publicKeyHex: ADAPTOR_POINT,
                },
              ],
            })
          case CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET:
            prepareParams.push(data.params)
            return reply({ swapId: 'wallet-swap-1', hashLockHex, algorithm: 'sha256' })
          case CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK:
            return reply({
              txid: 'aa'.repeat(32),
              lockId: 'lock-1',
              broadcasted: true,
            })
          case CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM:
            claimParams.push(data.params)
            return reply({ txid: 'bb'.repeat(32), broadcasted: true })
          case CROSS_CHAIN_RPC_METHODS.HTLC_REFUND:
            return reply({ txid: 'cc'.repeat(32), refundedAtUnix: 1_800_000_000, broadcasted: true })
          case CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS:
            return reply({
              state: 'claimed',
              confirmations: 2,
              revealedPreimageHex: PREIMAGE,
              ...(data.params.lockId === 'lock-mined' ? { spendConfirmed: true } : {}),
            })
          case CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT:
            return reply({
              swapId: data.params.swapId,
              adaptorPointHex: ADAPTOR_POINT,
              secretScalarHex: data.params.exportSecretScalar ? SCALAR : undefined,
            })
          case CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN:
            return reply({
              preSignatureHex: '44'.repeat(64),
              adaptorPointHex: ADAPTOR_POINT,
              signerPubkeyHex: ADAPTOR_POINT,
            })
          case CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE:
            return reply({
              txid: 'dd'.repeat(32),
              completedSignatureHex: '55'.repeat(64),
              extractedSecretScalarHex: SCALAR,
              broadcasted: true,
            })
        }
      }
    })

    const session = await connectWallet({ targetWindow, timeoutMs: 500 })
    try {
      const accounts = await getMultiChainAccounts(session, {
        chains: ['lotus', 'bitcoincash'],
      })
      assert.equal(accounts.length, 2)

      // The wallet chooses the swap id and keeps the preimage; the page sends nothing.
      const secret = await htlcPrepareSecret(session)
      assert.deepEqual(prepareParams, [{}])
      assert.deepEqual(secret, { swapId: 'wallet-swap-1', hashLockHex, algorithm: 'sha256' })

      const lock = await htlcCreateLock(session, {
        terms: {
          swapId: 'swap-1',
          chain: 'lotus',
          caip2: CAIP2_CHAINS.LOTUS_TESTNET,
          hashLockHex,
          amountAtoms: '100000000',
          senderAddress: 'txpi1sender',
          recipientAddress: 'txpi1recipient',
          refundTimeUnix: 1_800_000_000,
        },
      })
      assert.equal(lock.txid, 'aa'.repeat(32))
      assert.equal(lock.lockId, 'lock-1')

      // The initiator claims without a preimage: its wallet holds it.
      const claim = await htlcClaim(session, {
        swapId: 'swap-1',
        chain: 'lotus',
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        lockId: 'lock-1',
        hashLockHex,
      })
      assert.equal(claim.txid, 'bb'.repeat(32))
      assert.equal('preimageHex' in claim, false)
      // The responder passes the preimage it read from chain.
      await htlcClaim(session, {
        swapId: 'swap-1',
        chain: 'lotus',
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        lockId: 'lock-1',
        hashLockHex,
        preimageHex: PREIMAGE,
      })
      assert.equal('preimageHex' in claimParams[0], false)
      assert.equal(claimParams[1].preimageHex, PREIMAGE)

      const refund = await htlcRefund(session, {
        swapId: 'swap-1',
        chain: 'lotus',
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        lockId: 'lock-1',
      })
      assert.equal(refund.txid, 'cc'.repeat(32))

      const status = await htlcGetStatus(session, {
        swapId: 'swap-1',
        chain: 'lotus',
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        lockId: 'lock-1',
      })
      assert.equal(status.state, 'claimed')
      assert.equal(status.revealedPreimageHex, PREIMAGE)
      // An older wallet does not say whether the claim is in a block: then it is not final.
      assert.equal(status.spendConfirmed, false)
      const mined = await htlcGetStatus(session, {
        swapId: 'swap-1',
        chain: 'lotus',
        caip2: CAIP2_CHAINS.LOTUS_TESTNET,
        lockId: 'lock-mined',
      })
      assert.equal(mined.spendConfirmed, true)

      // Scriptless Schnorr adaptor methods across UTXO chains
      for (const chain of SCHNORR_UTXO_CHAINS) {
        assert.equal(isSchnorrUtxoChain(chain), true)
      }
      const point = await adaptorPreparePoint(session, {
        swapId: 'swap-adaptor-1',
        chain: 'ecash',
        exportSecretScalar: true,
      })
      assert.equal(point.adaptorPointHex, ADAPTOR_POINT)
      assert.equal(point.secretScalarHex, SCALAR)
      assert.equal(point.curve, 'secp256k1')

      const preSig = await adaptorPreSign(session, {
        swapId: 'swap-adaptor-1',
        chain: 'bitcoin',
        caip2: 'bip122:000000000019d6689c085ae165831e93',
        lockId: 'adaptor-lock-1',
        sighashHex: SIGHASH,
        adaptorPointHex: ADAPTOR_POINT,
      })
      assert.equal(preSig.preSignatureHex, '44'.repeat(64))

      const completed = await adaptorComplete(session, {
        swapId: 'swap-adaptor-1',
        chain: 'dogecoin',
        caip2: 'bip122:1a91e3dace36e2be3bf030a65679fe82',
        lockId: 'adaptor-lock-1',
        preSignatureHex: preSig.preSignatureHex,
        adaptorPointHex: ADAPTOR_POINT,
        secretScalarHex: SCALAR,
      })
      assert.equal(completed.txid, 'dd'.repeat(32))
      assert.equal(completed.extractedSecretScalarHex, SCALAR)
    } finally {
      session.close()
    }
  })

  it('throws typed CrossChainUnsupportedError with EVM (EIP-1193) and Solana (Wallet Standard) fallbacks', async () => {
    const channel = new MessageChannel()
    channel.port2.onmessage = ({ data }) => {
      channel.port2.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: data.id,
        error: { code: -32601, message: 'Method not found' },
      })
    }
    channel.port2.start()

    try {
      const hashLockHex = await computeSha256Hex(PREIMAGE)

      // EVM HTLC lock on a UTXO-only wallet -> CrossChainUnsupportedError with EIP-1193 fallback
      await assert.rejects(
        () =>
          htlcCreateLock(channel.port1, {
            terms: {
              swapId: 'swap-evm',
              chain: 'evm',
              caip2: 'eip155:8453',
              hashLockHex,
              amountAtoms: '1000000',
              senderAddress: '0x1111111111111111111111111111111111111111',
              recipientAddress: '0x2222222222222222222222222222222222222222',
              refundTimeUnix: 1_800_000_000,
            },
          }),
        (err) => {
          assert.equal(err instanceof CrossChainUnsupportedError, true)
          assert.equal(isCrossChainUnsupportedError(err), true)
          assert.equal(err.code, 'CROSS_CHAIN_UNSUPPORTED')
          assert.equal(err.chain, 'evm')
          assert.equal(err.fallback?.standard, 'eip-1193')
          assert.equal(err.fallback?.suggestedWallets.includes('MetaMask'), true)
          return true
        },
      )

      // Solana HTLC lock -> CrossChainUnsupportedError with Wallet Standard / Phantom fallback
      await assert.rejects(
        () =>
          htlcCreateLock(channel.port1, {
            terms: {
              swapId: 'swap-sol',
              chain: 'solana',
              caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
              hashLockHex,
              amountAtoms: '1000000',
              senderAddress: 'So11111111111111111111111111111111111111112',
              recipientAddress: 'So11111111111111111111111111111111111111113',
              refundTimeUnix: 1_800_000_000,
            },
          }),
        (err) => {
          assert.equal(err instanceof CrossChainUnsupportedError, true)
          assert.equal(err.code, 'CROSS_CHAIN_UNSUPPORTED')
          assert.equal(err.fallback?.standard, 'solana-wallet-standard')
          assert.equal(err.fallback?.suggestedWallets.includes('Phantom'), true)
          return true
        },
      )

      // Attempting Schnorr adaptor pre-sign on EVM fails locally with CrossChainUnsupportedError
      await assert.rejects(
        () =>
          adaptorPreSign(channel.port1, {
            swapId: 'swap-bad-adaptor',
            chain: /** @type {any} */ ('evm'),
            caip2: 'eip155:8453',
            lockId: 'lock-evm',
            sighashHex: SIGHASH,
            adaptorPointHex: ADAPTOR_POINT,
          }),
        (err) =>
          err instanceof CrossChainUnsupportedError &&
          err.code === 'CROSS_CHAIN_UNSUPPORTED' &&
          err.fallback?.standard === 'eip-1193',
      )

      assert.equal(isExternalWalletFallbackChain('evm'), true)
      assert.equal(isExternalWalletFallbackChain('solana'), true)
      assert.equal(isExternalWalletFallbackChain('lotus'), false)
      assert.equal(getExternalWalletFallback('bitcoin'), null)
      assert.equal(getExternalWalletFallback('evm')?.standard, 'eip-1193')
      assert.equal(getExternalWalletFallback('solana')?.standard, 'solana-wallet-standard')
    } finally {
      channel.port1.close()
      channel.port2.close()
    }
  })
})
