import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import {
  CROSS_CHAIN_RPC_METHODS,
  HTLC_CHAIN_DEPTHS,
  HTLC_HASH_ALGORITHM,
  HTLC_PREIMAGE_BYTES,
  LotusConnectCrossChainError,
  MIN_CLTV_TIMESTAMP_UNIX,
  MIN_SWAP_TIMELOCK_MARGIN_SECONDS,
  buildBitcoinFamilyHtlcScript,
  computeSha256Hex,
  computeSwapDeadlines,
  htlcClaim,
  htlcPrepareSecret,
  isSafeSwapTimelocks,
  isSwapStepOpen,
  meetsHtlcConfirmationDepth,
  verifyHtlcPreimage,
} from '../dist/index.js'

const vectors = JSON.parse(readFileSync(new URL('../vectors/htlc.json', import.meta.url), 'utf8'))
const hex = (bytes) => Buffer.from(bytes).toString('hex')

/** A session whose wallet answers every request with `reply(method, params)`. */
function fakeSession(reply) {
  const seen = []
  return {
    seen,
    async request(req) {
      seen.push(req)
      return reply(req.method, req.params)
    },
  }
}

describe('HTLC rule vectors', () => {
  it('match the SDK constants and depth table', () => {
    assert.equal(vectors.rule.hash, HTLC_HASH_ALGORITHM)
    assert.equal(vectors.rule.preimageBytes, HTLC_PREIMAGE_BYTES)
    assert.equal(vectors.rule.minCltvTimestampUnix, MIN_CLTV_TIMESTAMP_UNIX)
    assert.equal(vectors.rule.minMarginSeconds, MIN_SWAP_TIMELOCK_MARGIN_SECONDS)
    for (const [chain, row] of Object.entries(vectors.depths)) {
      const { finalizedMeetsDepth, ...depth } = row
      assert.deepEqual({ ...HTLC_CHAIN_DEPTHS[chain] }, depth, chain)
      assert.equal(meetsHtlcConfirmationDepth(chain, depth.confirmations), true)
      assert.equal(meetsHtlcConfirmationDepth(chain, depth.confirmations - 1), false)
      assert.equal(meetsHtlcConfirmationDepth(chain, 0, { finalized: true }), finalizedMeetsDepth)
    }
    assert.deepEqual(Object.keys(HTLC_CHAIN_DEPTHS).sort(), Object.keys(vectors.depths).sort())
  })

  it('accept only 32-byte preimages', async () => {
    for (const v of vectors.preimages) {
      assert.equal(await computeSha256Hex(v.preimageHex), v.hashLockHex, v.name)
      assert.equal(await verifyHtlcPreimage(v.preimageHex, v.hashLockHex), v.valid, v.name)
    }
  })

  it('apply the margin rule', () => {
    for (const v of vectors.margins) {
      assert.equal(isSafeSwapTimelocks(v.initiatorRefundTimeUnix, v.responderRefundTimeUnix), v.safe)
    }
  })

  it('give one deadline per step', () => {
    for (const v of vectors.deadlines) {
      const run = () =>
        computeSwapDeadlines({
          initiatorChain: v.initiatorChain,
          responderChain: v.responderChain,
          initiatorRefundTimeUnix: v.initiatorRefundTimeUnix,
          responderRefundTimeUnix: v.responderRefundTimeUnix,
        })
      if (v.error) {
        assert.throws(run, (err) => err instanceof LotusConnectCrossChainError && err.code === v.error, v.name)
        continue
      }
      const d = run()
      for (const [key, value] of Object.entries(v.expected)) {
        assert.deepEqual(typeof value === 'object' ? { ...d[key] } : d[key], value, `${v.name}: ${key}`)
      }
      // Lock/claim windows close at their bound; refunds open at theirs.
      assert.equal(isSwapStepOpen(d.initiatorClaim, d.initiatorClaim.closesAt - 1), true)
      assert.equal(isSwapStepOpen(d.initiatorClaim, d.initiatorClaim.closesAt), false)
      assert.equal(isSwapStepOpen(d.responderRefund, d.responderRefund.opensAt - 1), false)
      assert.equal(isSwapStepOpen(d.responderRefund, d.responderRefund.opensAt), true)
      assert.ok(d.responderLock.closesAt < d.initiatorClaim.closesAt)
      assert.ok(d.initiatorClaim.closesAt < d.responderRefund.opensAt)
      assert.ok(d.responderClaim.closesAt < d.initiatorRefund.opensAt)
    }
  })

  it('build the Bitcoin-family script with OP_SIZE 32 OP_EQUALVERIFY', () => {
    for (const v of vectors.bitcoinFamilyScripts) {
      const script = buildBitcoinFamilyHtlcScript(v)
      assert.equal(hex(script), v.scriptHex, v.name)
      assert.equal(hex(script.subarray(0, 5)), '6382012088', 'OP_IF OP_SIZE 32 OP_EQUALVERIFY')
    }
    const base = vectors.bitcoinFamilyScripts[0]
    for (const bad of [
      { hashLockHex: 'ab'.repeat(31) },
      { recipientPubkeyHex: '04' + 'ab'.repeat(32) },
      { refundTimeUnix: 499_999_999 },
      { refundTimeUnix: 2 ** 32 },
    ]) {
      assert.throws(() => buildBitcoinFamilyHtlcScript({ ...base, ...bad }), LotusConnectCrossChainError)
    }
  })
})

describe('HTLC methods keep the preimage in the wallet', () => {
  const HASH = vectors.preimages[0].hashLockHex

  it('htlcPrepareSecret sends no swap id and returns the wallet-chosen one', async () => {
    const session = fakeSession(() => ({ swapId: 'w-7f3a', hashLockHex: HASH.toUpperCase() }))
    const prep = await htlcPrepareSecret(session)
    assert.deepEqual(session.seen[0].params, {})
    // Unknown fields from a JS caller never reach the wallet.
    await htlcPrepareSecret(session, { chain: 'bitcoin', swapId: 'page-id', exportPreimage: true })
    assert.deepEqual(session.seen[1].params, { chain: 'bitcoin' })
    await assert.rejects(htlcPrepareSecret(session, { chain: 'nope' }), LotusConnectCrossChainError)
    assert.equal(session.seen[0].method, CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET)
    assert.deepEqual(prep, { swapId: 'w-7f3a', hashLockHex: HASH, algorithm: 'sha256' })
    assert.equal('preimageHex' in prep, false)
  })

  it('htlcPrepareSecret refuses a response that carries a preimage or lacks a swap id', async () => {
    for (const result of [
      { swapId: 'w-1', hashLockHex: HASH, preimageHex: vectors.preimages[0].preimageHex },
      { swapId: 'w-1', hashLockHex: HASH, preimage: 'x' },
      { hashLockHex: HASH },
      { swapId: '', hashLockHex: HASH },
      { swapId: 'has space', hashLockHex: HASH },
      { swapId: 'w-1', hashLockHex: 'ab' },
    ]) {
      await assert.rejects(
        htlcPrepareSecret(fakeSession(() => result)),
        (err) => err instanceof LotusConnectCrossChainError && err.code === 'INVALID_RESPONSE',
      )
    }
  })

  it('htlcClaim takes an optional preimage and refuses any but 32 bytes', async () => {
    const session = fakeSession(() => ({ txid: 'bb'.repeat(32), broadcasted: true }))
    const base = { swapId: 'w-1', chain: 'bitcoin', caip2: 'bip122:x', lockId: 'l', hashLockHex: HASH }
    const receipt = await htlcClaim(session, base)
    assert.equal('preimageHex' in session.seen[0].params, false)
    assert.equal('preimageHex' in receipt, false)

    await htlcClaim(session, { ...base, preimageHex: vectors.preimages[0].preimageHex.toUpperCase() })
    assert.equal(session.seen[1].params.preimageHex, vectors.preimages[0].preimageHex)

    const long = vectors.preimages[2]
    await assert.rejects(
      htlcClaim(session, { ...base, hashLockHex: long.hashLockHex, preimageHex: long.preimageHex }),
      (err) => err instanceof LotusConnectCrossChainError && err.code === 'INVALID_PREIMAGE',
    )
    assert.equal(session.seen.length, 2, 'a refused preimage never reaches the wallet')
  })
})
