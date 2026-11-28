import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startNode } from '../../../../wallets/node-pwa/test/smoke/regtest.mjs'
import { decodePoolJob, validatePoolCandidate } from '../../../../wallets/node-pwa/src/lib/pool-mining.js'
import { encode, encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'
import { openMemberPool } from './member-pool.mjs'
import registry from '../../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' }

const binary = process.env.LOTUS_MEMBER_POOL_TEST_BINARY
const selected = registry.profiles[registry.active_profiles.regtest]
const profile = { network: selected.rpc_network, genesis: selected.genesis_rpc_hex,
  signingChainId: selected.signing_chain_id_hex, addressHrp: selected.native_address_hrp }

function blockNonce(work) {
  let nonce = work.nonceStart
  while (nonce < work.nonceStart + 1000n) {
    try { if (validatePoolCandidate(work, nonce).blockCandidate) break } catch { /* next nonce */ }
    nonce++
  }
  assert.ok(nonce < work.nonceStart + 1000n, 'find a regtest block candidate')
  return String(nonce)
}

test('pool configuration is disabled by default and rejects incomplete configuration', () => {
  assert.equal(openMemberPool({ env: {} }), null)
  assert.throws(() => openMemberPool({ env: { LOTUS_MEMBER_POOL_RPC_PORT: '8332' } }), /requires a loopback/)
})

test('member scope, checkpoint and receipt agree with an isolated Lotus V2 node', { skip: !binary }, async (t) => {
  const operator = encode(profile.addressHrp, new Uint8Array(32).fill(1))
  const node = await startNode(binary, {
    extraArgs: ['-networkactive=0', '-gbtwithoutpeers=1', '-poolfeepercent=1.25', '-pooladdress=' + operator],
  })
  t.after(() => node.stop())
  await node.rpc('createwallet', ['member'])
  const address = await node.rpc('getnewaddress', ['', 'native'], 'member')
  const checkpoint = (await node.rpc('generatetoaddress', [1, operator]))[0]
  const env = {
    LOTUS_MEMBER_POOL_RPC_PORT: String(node.rpcPort),
    LOTUS_MEMBER_POOL_COOKIE: node.cookieFile,
    LOTUS_MEMBER_POOL_CHECKPOINT: checkpoint,
  }
  const links = new Map([['member', address], ['different', encodeTyped(profile.addressHrp, new Uint8Array(32).fill(3), 1)],
    ['root-only', operator]])
  const getAddress = (user) => ({ address: links.get(user), profile })
  const pool = openMemberPool({ env, getAddress })
  const otherChain = openMemberPool({ env: { ...env, LOTUS_MEMBER_POOL_CHECKPOINT: 'e'.repeat(64) }, getAddress })
  await assert.rejects(otherChain.review('member'), /no longer matches/)
  await assert.rejects(pool.review('root-only'), /key-hash/)
  await assert.rejects(pool.review('unlinked'), /key-hash/)
  const review = await pool.review('member')
  assert.equal(review.terms.feeBps, 125)
  assert.equal((await node.rpc('getpoolinfo')).blocks_found, 0)
  await assert.rejects(pool.change('member', { action: 'start', ...review,
    terms: { ...review.terms, window: 1 } }), /changed/)
  const session = await pool.change('member', { action: 'start', ...review })
  const change = (action, input) => pool.change('member', { action, sessionId: session.sessionId, ...input })
  await assert.rejects(pool.change('different', { action: 'getminingjob', sessionId: session.sessionId }), /Start mining/)
  await assert.rejects(pool.change('member', { action: 'start', ...review }), /already active/)
  let raw = await change('getminingjob')
  assert.equal(raw.coinbase_tx_hex, undefined)
  const work = decodePoolJob(raw, session.descriptor, session.workerId, session.terms)
  await assert.rejects(change('submitminingshare', { jobId: raw.job_id, nonce: '0' }), /current mining job/)
  const result = await change('submitminingshare', { jobId: raw.job_id, nonce: blockNonce(work) })
  assert.equal(result.accepted, true)
  assert.equal(result.block_found, true)
  assert.equal(result.payout.height, 2)
  const block = await node.rpc('getblock', [result.block_hash, 2])
  const script = (await node.rpc('validateaddress', [address])).scriptPubKey
  assert.equal(result.payout.rpcTxid, block.tx[0].txid)
  assert.equal(result.payout.txid, Buffer.from(block.tx[0].txid, 'hex').reverse().toString('hex'))
  const [index] = result.payout.outputIndexes
  assert.equal(block.tx[0].vout[index].scriptPubKey.hex.slice(18), script.slice(18))
  assert.equal(Math.round(block.tx[0].vout[index].value * Number(session.atomicUnitsPerCoin)), Number(result.payout.atoms))
  await assert.rejects(change('getminingjob'), /Start mining/)

  // The first block found by a second worker pays the previous window.
  const secondReview = await pool.review('different')
  const second = await pool.change('different', { action: 'start', ...secondReview })
  const secondAction = (action, input) => pool.change('different', { action, sessionId: second.sessionId, ...input })
  const secondJob = await secondAction('getminingjob')
  assert.equal(secondJob.estimatedAtoms, '0')
  const secondWork = decodePoolJob(secondJob, second.descriptor, second.workerId, second.terms)
  const secondResult = await secondAction('submitminingshare', { jobId: secondJob.job_id, nonce: blockNonce(secondWork) })
  assert.equal(secondResult.accepted, true)
  assert.equal(secondResult.block_found, true)
  assert.equal(secondResult.payoutStatus, 'none')
  assert.equal(secondResult.payout, null)

  const replacement = await pool.change('member', { action: 'start', ...review })
  await change('stop')
  raw = await pool.change('member', { action: 'getminingjob', sessionId: replacement.sessionId })
  assert.equal(raw.worker_id, session.workerId)
  links.delete('member')
  await assert.rejects(pool.change('member', { action: 'getminingjob', sessionId: replacement.sessionId }), /session ended/)
  await pool.change('member', { action: 'stop', sessionId: replacement.sessionId })
})
