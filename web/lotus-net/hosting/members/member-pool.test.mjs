import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chainDiscovery } from '../../../../wallets/node-pwa/test/helpers/chain-discovery.mjs'
import { freePort, startNode } from '../../../../wallets/node-pwa/test/smoke/regtest.mjs'
import { decodePoolJob, validatePoolCandidate } from '../../../../wallets/node-pwa/src/lib/pool-mining.js'
import { encode, encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'
import { openMemberPool } from './member-pool.mjs'
import { createMiningWorker } from './mining-worker.mjs'
import { selectMiningProfile } from './mining-profile.mjs'
import registry from '../../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' }
import regtestFixture from '../../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' }

const binary = process.env.LOTUS_MEMBER_POOL_TEST_BINARY
const selected = registry.profiles[registry.active_profiles.regtest]
const profile = { id: registry.active_profiles.regtest, network: selected.rpc_network, genesis: selected.genesis_rpc_hex,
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

test('hosted pool uses the qualified native testnet and rejects a different Chronik view before submitting', async t => {
  const id = 'lotus-v2-public-testnet-1'
  const genesis = 'ab' + 'cd'.repeat(31)
  const checkpoint = 'a1' + 'b2'.repeat(31)
  const chainId = 'c3'.repeat(32)
  const indexId = 'd4'.repeat(32)
  const block = '12' + '34'.repeat(31)
  const receipt = '98' + '76'.repeat(31)
  const profiles = {
    schema: 'lotus-v2/network-profiles/1', active_profiles: { testnet: id }, profiles: {
      [id]: { status: 'implemented-testnet', owner_approved: true, release_eligible: true,
        rpc_network: 'test', native_address_hrp: 'txpi', extension_signing_enabled: false,
        native_transaction_version: 7, rpc_genesis_byte_order: 'native', genesis_rpc_hex: genesis,
        genesis_chronik_hex: genesis, signing_chain_id_hex: chainId, chronik_index_profile_id: indexId,
        block_1_rpc_hex: checkpoint, daemon_sha256: 'a9'.repeat(32), source_commit: 'b8'.repeat(20),
        source_tree: 'c7'.repeat(20), caip2: 'bip122:' + genesis.slice(0, 32) },
    },
  }
  const selected = selectMiningProfile(id, { hosted: true, checkpoint, profiles })
  const address = encodeTyped('txpi', new Uint8Array(32).fill(2), 1)
  const config = chainDiscovery({ native: true, network: 'test', genesis })
  config.chain.chainid = config.mining.pow.chainid = chainId
  const terms = { enabled: true, payout_ready: true, pool_address: address, operator_address: '',
    operator_fee_bps: 0, pplns_window_max: 5 }
  const policy = '01' + 'e6'.repeat(32) + '010100'
  const header = Buffer.alloc(134)
  header.write(checkpoint, 'hex')
  header.writeUInt32LE(0x207fffff, 32)
  header.writeBigUInt64LE(1n << 40n, 42)
  const target = '7fffff' + '00'.repeat(29)
  const poolCheckpoint = 'b2'.repeat(31) + 'a1'
  const poolBlock = '34'.repeat(31) + '12'
  let indexedTip = checkpoint
  let jobParent = poolCheckpoint
  let submissions = 0
  const directory = await mkdtemp(join(tmpdir(), 'lotus-hosted-pool-test-'))
  const cookie = join(directory, 'cookie')
  await writeFile(cookie, 'fixture:token')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rpc = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, 'Basic ' + Buffer.from('fixture:token').toString('base64'))
    const parts = []
    for await (const chunk of request) parts.push(chunk)
    const { id, method, params } = JSON.parse(Buffer.concat(parts))
    const result = {
      getchainconfig: () => config,
      getblockhash: () => params[0] === 0 ? genesis : checkpoint,
      getnetworkinfo: () => ({ networkactive: true, connections: 1 }),
      getblockchaininfo: () => ({ blocks: 1, bestblockhash: checkpoint }),
      getpoolinfo: () => terms,
      validateaddress: () => ({ isvalid: true, native: true, type: 1, scriptPubKey: '0'.repeat(18) + policy }),
      getminingjob: () => ({ ...terms, protocol: 'v2', header_hex: header.toString('hex'), job_id: '1',
        worker_id: params[0], chain_id: chainId, nonce_prefix: 1, network_target: target, share_target: target,
        coinbase_outputs: [], prev_block_hash: jobParent }),
      submitminingshare: () => { submissions++; return { accepted: true, block_found: true, block_hash: poolBlock } },
      getblock: () => ({ hash: params[0], height: 2, confirmations: 1, tx: [{ version: 7, txid: receipt,
        vin: [{ coinbase: '00' }], vout: [{ n: 0, scriptPubKey: { hex: '000100000000000000' + policy } }] }] }),
    }[method]()
    response.end(JSON.stringify({ id, result }))
  }).listen(0, '127.0.0.1')
  const chronik = createServer((_request, response) => {
    response.end(JSON.stringify({ api_version: '1', snapshot_token: 'token',
      snapshot: { genesis, chain_id: chainId, profile_id: indexId, height: '1', tip: indexedTip },
      coverage: { complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: '1' },
      data: { status: 'confirmed', block_id: checkpoint, height: '1' },
    }))
  }).listen(0, '127.0.0.1')
  t.after(() => { rpc.close(); chronik.close() })
  await Promise.all([once(rpc, 'listening'), once(chronik, 'listening')])
  const env = {
    LOTUS_MEMBER_POOL_HOSTED: '1', LOTUS_MEMBER_POOL_PROFILE: id, LOTUS_MEMBER_POOL_CHECKPOINT: checkpoint,
    LOTUS_MEMBER_POOL_RPC_PORT: String(rpc.address().port), LOTUS_MEMBER_POOL_COOKIE: cookie,
    LOTUS_MEMBER_POOL_CHRONIK_PORT: String(chronik.address().port),
  }
  const options = { env, hosted: true, profiles, getAddress: () => ({ profile: selected, address }) }
  assert.throws(() => openMemberPool({ ...options, profiles: registry }), /qualified public testnet/)
  assert.throws(() => openMemberPool({ ...options, env: { ...env, LOTUS_MEMBER_POOL_CHECKPOINT: block } }), /checkpoint differs/)
  assert.equal(openMemberPool({ ...options, env: { ...env, LOTUS_MEMBER_POOL_HOSTED: '' } }), null)
  const pool = openMemberPool(options)
  const review = await pool.review('member')
  const firstSession = await pool.change('member', { action: 'start', ...review }, 'old-account-scope')
  await assert.rejects(pool.change('member', { action: 'start', ...review }, 'old-account-scope'), /already active/)
  await assert.rejects(pool.change('member', { action: 'getminingjob', sessionId: firstSession.sessionId }, 'new-account-scope'),
    /Start mining/)
  await assert.rejects(pool.change('member', { action: 'start', ...review,
    terms: { ...review.terms, window: 1 } }, 'new-account-scope'), /terms changed/)
  assert.equal((await pool.change('member', { action: 'getminingjob', sessionId: firstSession.sessionId },
    'old-account-scope')).worker_id, firstSession.workerId, 'Refused handoff leaves the prior miner running')
  const cancelled = await pool.change('member', { action: 'start', ...review }, 'new-account-scope')
  assert.equal(cancelled.awaitingActivation, true)
  await pool.change('member', { action: 'stop', sessionId: cancelled.sessionId }, 'new-account-scope')
  assert.equal((await pool.change('member', { action: 'getminingjob', sessionId: firstSession.sessionId },
    'old-account-scope')).worker_id, firstSession.workerId, 'Canceling a handoff leaves the prior miner running')
  async function takeOver(scope) {
    const next = await pool.change('member', { action: 'start', ...review }, scope)
    assert.equal(next.awaitingActivation, true)
    assert.deepEqual(await pool.change('member', { action: 'activate', sessionId: next.sessionId }, scope), { activated: true })
    return next
  }
  const abandoned = await pool.change('member', { action: 'start', ...review }, 'new-account-scope')
  const replacement = await takeOver('new-account-scope')
  await assert.rejects(pool.change('member', { action: 'activate', sessionId: abandoned.sessionId }, 'new-account-scope'),
    /start mining again/)
  await assert.rejects(pool.change('member', { action: 'getminingjob', sessionId: firstSession.sessionId }, 'old-account-scope'),
    /Start mining/)
  await takeOver('old-account-scope')
  await assert.rejects(pool.change('member', { action: 'getminingjob', sessionId: replacement.sessionId }, 'new-account-scope'),
    /Start mining/)
  const session = await takeOver('new-account-scope')
  await pool.change('member', { action: 'stop', sessionId: session.sessionId }, 'old-account-scope')
  pool.revoke('member', 'old-account-scope')
  const getJob = () => pool.change('member', { action: 'getminingjob', sessionId: session.sessionId }, 'new-account-scope')
  const submit = job => pool.change('member', { action: 'submitminingshare', sessionId: session.sessionId,
    jobId: job.job_id, nonce: (1n << 40n).toString() }, 'new-account-scope')
  jobParent = poolBlock
  header.write(block, 'hex')
  await assert.rejects(getJob(), /job on the verified tip/)
  jobParent = checkpoint
  header.write(checkpoint, 'hex')
  await assert.rejects(getJob(), /job on the verified tip/)
  jobParent = poolCheckpoint
  const job = await getJob()
  assert.equal(job.prev_block_hash, 'b2'.repeat(31) + 'a1')
  indexedTip = block
  await assert.rejects(submit(job), /payout index does not match/)
  assert.equal(submissions, 0)
  await assert.rejects(getJob(), /payout index does not match/)
  indexedTip = checkpoint
  const result = await submit(await getJob())
  assert.equal(submissions, 1)
  assert.equal(result.payout.blockHash, block)
  assert.equal(result.payout.txid, receipt)
  assert.equal(result.payout.rpcTxid, receipt)
  assert.equal(result.payout.atoms, '1')
})

test('member scope, checkpoint and receipt agree with an isolated Lotus V2 node', { skip: !binary }, async (t) => {
  const operator = encode(profile.addressHrp, new Uint8Array(32).fill(1))
  const chronik = await freePort()
  const node = await startNode(binary, {
    extraArgs: ['-networkactive=0', '-gbtwithoutpeers=1', '-poolfeepercent=1.25', '-pooladdress=' + operator,
      '-chronik=1', '-chronikbind=127.0.0.1:' + chronik],
  })
  t.after(() => node.stop())
  await node.rpc('createwallet', ['member'])
  const address = await node.rpc('getnewaddress', ['', 'native'], 'member')
  const checkpoint = (await node.rpc('generatetoaddress', [1, operator]))[0]
  const env = {
    LOTUS_MEMBER_POOL_RPC_PORT: String(node.rpcPort),
    LOTUS_MEMBER_POOL_COOKIE: node.cookieFile,
    LOTUS_MEMBER_POOL_CHECKPOINT: checkpoint,
    LOTUS_MEMBER_POOL_CHRONIK_PORT: String(chronik),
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
  const firstHistory = await pool.payoutHistory('member', null)
  assert.equal(firstHistory.throughHeight, '3')
  assert.equal(firstHistory.payouts.length, 2, 'A second miner’s block paid the first member')
  assert.deepEqual(firstHistory.payouts.find((payout) => payout.height === '2'), { txid: result.payout.txid, output: String(index),
    height: '2', atoms: result.payout.atoms, blocksToMaturity: 98 })
  const paidBySecond = await node.rpc('getblock', [secondResult.block_hash, 2])
  assert.equal(firstHistory.payouts.find((payout) => payout.height === '3').txid, Buffer.from(paidBySecond.tx[0].txid, 'hex').reverse().toString('hex'))
  assert.deepEqual((await pool.payoutHistory('different', null)).payouts, [])
  await assert.rejects(pool.payoutHistory('unlinked', null), /key-hash/)

  await node.rpc('invalidateblock', [secondResult.block_hash])
  const reorganized = await pool.payoutHistory('member', null)
  assert.equal(reorganized.throughHeight, '2')
  assert.deepEqual(reorganized.payouts, firstHistory.payouts.filter((payout) => payout.height === '2')
    .map((payout) => ({ ...payout, blocksToMaturity: 99 })))
  const beforeRestart = await pool.change('member', { action: 'start', ...review })
  const active = { sessionId: beforeRestart.sessionId }
  const jobBeforeRestart = await pool.change('member', { action: 'getminingjob', ...active })
  const previousCookie = await readFile(node.cookieFile, 'utf8')
  await node.restart()
  assert.notEqual(await readFile(node.cookieFile, 'utf8'), previousCookie)
  const nonce = blockNonce(decodePoolJob(jobBeforeRestart, beforeRestart.descriptor, beforeRestart.workerId, beforeRestart.terms))
  await assert.rejects(pool.change('member', { action: 'submitminingshare', ...active, jobId: jobBeforeRestart.job_id, nonce }), {
    status: 409, code: 'mining-node-changed',
  })
  assert.equal(await node.rpc('getblockcount'), 2, 'The previous session did not change the chain after restart')
  await assert.rejects(pool.change('member', { action: 'getminingjob', ...active }), /Start mining/)
  await node.rpc('loadwallet', ['member'])
  assert.deepEqual(await pool.payoutHistory('member', null), reorganized)

  const unrelatedChronik = await freePort()
  const unrelated = await startNode(binary, {
    extraArgs: ['-networkactive=0', '-chronik=1', '-chronikbind=127.0.0.1:' + unrelatedChronik],
  })
  t.after(() => unrelated.stop())
  const otherCheckpoint = (await unrelated.rpc('generatetoaddress', [1, address]))[0]
  assert.notEqual(otherCheckpoint, checkpoint)
  const wrongIndex = openMemberPool({ env: { ...env, LOTUS_MEMBER_POOL_CHRONIK_PORT: String(unrelatedChronik) }, getAddress })
  await assert.rejects(wrongIndex.payoutHistory('member', null), /payout index does not match/)

  await unrelated.rpc('invalidateblock', [otherCheckpoint])
  assert.equal(await unrelated.rpc('submitblock', [await node.rpc('getblock', [checkpoint, 0])]), null)
  const foreignTip = (await unrelated.rpc('generatetoaddress', [1, address]))[0]
  assert.equal(await unrelated.rpc('getblockhash', [1]), checkpoint)
  assert.equal(await unrelated.rpc('getblockcount'), await node.rpc('getblockcount'))
  assert.notEqual(foreignTip, await node.rpc('getbestblockhash'))
  await assert.rejects(wrongIndex.payoutHistory('member', null), /different chain tips/)



  const replacement = await pool.change('member', { action: 'start', ...review })
  await change('stop')
  pool.revoke('member', undefined, session.sessionId)
  raw = await pool.change('member', { action: 'getminingjob', sessionId: replacement.sessionId })
  assert.equal(raw.worker_id, session.workerId)
  links.delete('member')
  await assert.rejects(pool.change('member', { action: 'getminingjob', sessionId: replacement.sessionId }), /session ended/)
  await pool.change('member', { action: 'stop', sessionId: replacement.sessionId })

  links.set('member', address)
  await node.rpc('generatetoaddress', [26, address])
  const pageOne = await pool.payoutHistory('member', null)
  assert.equal(pageOne.payouts.length, 25)
  assert.ok(pageOne.nextCursor)
  const pageTwo = await pool.payoutHistory('member', pageOne.nextCursor)
  assert.equal(pageTwo.payouts.length, 2)
  assert.equal(pageTwo.nextCursor, null)
  assert.equal(new Set([...pageOne.payouts, ...pageTwo.payouts].map((payout) => payout.txid)).size, 27)
  await node.rpc('generatetoaddress', [1, address])
  await assert.rejects(pool.payoutHistory('member', pageOne.nextCursor), /chain changed/)

  const boundary = Number(result.payout.height) + regtestFixture.coinbase_maturity_blocks - 1
  const tip = await node.rpc('getblockcount')
  await node.rpc('generatetoaddress', [boundary - 1 - tip, operator])
  async function firstReward() {
    const first = await pool.payoutHistory('member', null)
    const last = first.nextCursor ? await pool.payoutHistory('member', first.nextCursor) : null
    const confirmed = [...first.payouts, ...(last?.payouts ?? [])].find((payout) => payout.txid === result.payout.txid)
    assert.ok(confirmed, 'The original payout remains indexed across the maturity boundary')
    return confirmed
  }
  const walletCategory = async () => {
    const entry = await node.rpc('gettransaction', [result.payout.rpcTxid], 'member')
    return entry.details.find(detail => detail.vout === index)?.category
  }
  assert.equal((await firstReward()).blocksToMaturity, 1)
  assert.equal(await walletCategory(), 'immature')
  const [maturityBlock] = await node.rpc('generatetoaddress', [1, operator])
  assert.equal((await firstReward()).blocksToMaturity, 0)
  assert.equal(await walletCategory(), 'immature', 'The legacy daemon wallet waits one extra block')
  await node.rpc('generatetoaddress', [1, operator])
  assert.equal(await walletCategory(), 'generate')
  await node.rpc('invalidateblock', [maturityBlock])
  assert.equal((await firstReward()).blocksToMaturity, 1)
  assert.equal(await walletCategory(), 'immature')
})


test('peer testnet admits the pinned mining node and rejects an index on another tip', {
  skip: process.env.LOTUS_MEMBER_POOL_TEST_PEER !== '1',
}, async () => {
  const env = process.env
  const selected = selectMiningProfile(env.LOTUS_MEMBER_POOL_PROFILE)
  assert.equal(selected.network, 'test')
  const address = encodeTyped(selected.addressHrp, new Uint8Array(32).fill(9), 1)
  const getAddress = () => ({ profile: selected, address })
  const pool = openMemberPool({ env, getAddress })
  const wrongIndex = openMemberPool({
    env: { ...env, LOTUS_MEMBER_POOL_CHRONIK_PORT: env.LOTUS_MEMBER_POOL_TEST_STALE_CHRONIK },
    getAddress,
  })
  await assert.rejects(wrongIndex.review('member'), /different chain tips/)
  const wrongCheckpoint = openMemberPool({
    env: { ...env, LOTUS_MEMBER_POOL_CHECKPOINT: 'e'.repeat(64) },
    getAddress,
  })
  await assert.rejects(wrongCheckpoint.review('member'), /no longer matches/)
  const wrongLink = openMemberPool({ env, getAddress: () => ({ profile, address: encodeTyped(profile.addressHrp, new Uint8Array(32).fill(9), 1) }) })
  await assert.rejects(wrongLink.review('member'), /no longer matches/)
  const review = await pool.review('member')
  assert.equal(review.checkpoint, env.LOTUS_MEMBER_POOL_CHECKPOINT)
  await assert.rejects(wrongIndex.change('member', { action: 'start', ...review }), /different chain tips/)
  const session = await pool.change('member', { action: 'start', ...review })
  try {
    const job = await pool.change('member', { action: 'getminingjob', sessionId: session.sessionId })
    const work = decodePoolJob(job, session.descriptor, session.workerId, session.terms)
    assert.equal(work.descriptor.chainid, selected.signingChainId)
    const history = await pool.payoutHistory('member', null)
    const reward = history.payouts.find(payout => payout.txid === env.LOTUS_MEMBER_POOL_TEST_PAYOUT)
    assert.equal(reward?.atoms, '5000000000')
    assert.equal(reward.height, '6')
    assert.equal(history.throughHeight, '6')
    assert.equal(reward.blocksToMaturity, 99)
  } finally {
    await pool.change('member', { action: 'stop', sessionId: session.sessionId })
  }
})

test('private Citizens worker admits a real job and only the linked account can submit or stop it', { skip: !binary }, async t => {
  const operator = encode(profile.addressHrp, new Uint8Array(32).fill(9))
  const node = await startNode(binary, {
    extraArgs: ['-networkactive=0', '-gbtwithoutpeers=1', '-poolfeepercent=1.25', '-pooladdress=' + operator],
  })
  t.after(() => node.stop())
  await node.rpc('createwallet', ['worker'])
  const address = await node.rpc('getnewaddress', ['', 'native'], 'worker')
  const checkpoint = (await node.rpc('generatetoaddress', [1, operator]))[0]
  const secret = Buffer.alloc(32, 4).toString('base64url')
  const worker = createMiningWorker({
    secret, hosted: false,
    env: {
      LOTUS_MEMBER_POOL_RPC_PORT: String(node.rpcPort),
      LOTUS_MEMBER_POOL_COOKIE: node.cookieFile,
      LOTUS_MEMBER_POOL_CHECKPOINT: checkpoint,
    },
  }).listen(0, '127.0.0.1')
  await once(worker, 'listening')
  t.after(() => worker.close())
  const origin = 'http://127.0.0.1:' + worker.address().port
  const binding = {
    account: '10300000-c000-4a00-b000-000000000000',
    scope: Buffer.alloc(32, 8).toString('base64url'),
    epoch: Buffer.alloc(32, 9).toString('base64url'),
    address, profile: profile.id, checkpoint,
  }
  async function send(input, { identity = binding, authorization = 'Bearer ' + secret, path = '/internal/mining/v1',
    originHeader } = {}) {
    const headers = { authorization, 'content-type': 'application/json' }
    if (originHeader) headers.origin = originHeader
    const response = await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify({ ...identity, input }) })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { status: response.status, body: await response.json() }
  }
  const reviewAction = { action: 'review' }
  assert.equal((await send(reviewAction, { authorization: '' })).status, 401)
  assert.equal((await send(reviewAction, { originHeader: 'https://lotus.net' })).status, 400)
  assert.equal((await send(reviewAction, { path: '/internal/mining/v1?query=true' })).status, 404)
  assert.equal((await send({ action: 'generatetoaddress' })).status, 400)
  assert.equal((await send(reviewAction, { identity: { ...binding, checkpoint: 'f'.repeat(64) } })).status, 400)
  const wrongNetwork = encodeTyped('txpi', new Uint8Array(32).fill(4), 1)
  assert.equal((await send(reviewAction, { identity: { ...binding, address: wrongNetwork } })).status, 400)
  const secondAccount = { ...binding, account: '20300000-c000-4a00-b000-000000000000',
    address: encodeTyped(profile.addressHrp, new Uint8Array(32).fill(6), 1) }
  const [review, otherReview] = await Promise.all([send(reviewAction), send(reviewAction, { identity: secondAccount })])
  assert.equal(review.status, 200)
  assert.equal(review.body.address, address)
  assert.equal(otherReview.status, 200)
  assert.equal(otherReview.body.address, secondAccount.address)
  assert.equal(review.body.terms.feeBps, 125)
  assert.equal((await node.rpc('getpoolinfo')).blocks_found, 0)
  const start = { action: 'start', ...review.body }
  const redirected = encodeTyped(profile.addressHrp, new Uint8Array(32).fill(2), 1)
  assert.equal((await send({ ...start, address: redirected })).status, 409)

  const [first, different] = await Promise.all([send(start),
    send({ action: 'start', ...otherReview.body }, { identity: secondAccount })])
  assert.equal(first.status, 200)
  assert.equal(different.status, 200)
  const job = { action: 'getminingjob', sessionId: first.body.sessionId }
  const differentJob = { action: 'getminingjob', sessionId: different.body.sessionId }
  const [workForFirst, workForDifferent] = await Promise.all([send(job), send(differentJob, { identity: secondAccount })])
  assert.equal(workForFirst.status, 200)
  assert.equal(workForFirst.body.worker_id, first.body.workerId)
  assert.equal(workForDifferent.status, 200)
  assert.equal(workForDifferent.body.worker_id, different.body.workerId)
  assert.notEqual(workForDifferent.body.worker_id, first.body.workerId)
  assert.equal((await send({ action: 'stop', sessionId: different.body.sessionId }, { identity: secondAccount })).status, 200)
  const otherScope = { ...binding, scope: Buffer.alloc(32, 7).toString('base64url') }
  assert.equal((await send(job, { identity: otherScope })).status, 409)
  assert.equal((await send(job, { identity: { ...binding, account: '20300000-c000-4a00-b000-000000000000' } })).status, 409)
  assert.equal((await send({ action: 'stop', sessionId: first.body.sessionId }, { identity: otherScope })).status, 200)
  assert.equal((await send(job)).status, 200, 'other login cannot cancel this job')
  assert.equal((await send({ action: 'stop', sessionId: first.body.sessionId })).status, 200)
  assert.equal((await send(job)).status, 409)

  const revoke = { action: 'revoke' }
  const pending = await send(start)
  const pendingJob = { action: 'getminingjob', sessionId: pending.body.sessionId }
  assert.equal((await send(revoke, { identity: { ...otherScope, address: null } })).status, 200)
  assert.equal((await send(pendingJob)).status, 200, 'Revoking another scope leaves this job active')
  assert.equal((await send(revoke, { identity: { ...binding, address: null } })).status, 200)
  assert.equal((await send(pendingJob)).status, 409, 'Revocation does not require a current address')

  const priorStart = await send(start, { identity: otherScope })
  assert.equal(priorStart.status, 200)
  const priorJob = { action: 'getminingjob', sessionId: priorStart.body.sessionId }
  const retire = { action: 'revoke-wallet' }
  assert.equal((await send(retire, { identity: { ...binding, address: null } })).status, 200)
  assert.equal((await send(priorJob, { identity: otherScope })).status, 409, 'A wallet update retires work from another login')

  const replacement = { ...binding, epoch: Buffer.alloc(32, 10).toString('base64url') }
  const replacementStart = await send(start, { identity: replacement })
  assert.equal(replacementStart.status, 200)
  const replacementJob = { action: 'getminingjob', sessionId: replacementStart.body.sessionId }
  assert.equal((await send(retire, { identity: { ...binding, address: null } })).status, 200)
  assert.equal((await send(replacementJob, { identity: replacement })).status, 200, 'Delayed retirement does not release the new revision')
  assert.equal((await send(replacementJob)).status, 409, 'The old revision cannot obtain the replacement job')
  assert.equal((await send({ action: 'stop', sessionId: replacementStart.body.sessionId }, { identity: replacement })).status, 200)

  const second = await send(start)
  assert.equal(second.status, 200)
  const liveJob = await send({ action: 'getminingjob', sessionId: second.body.sessionId })
  assert.equal(liveJob.status, 200)
  assert.equal(liveJob.body.coinbase_tx_hex, undefined)
  const work = decodePoolJob(liveJob.body, second.body.descriptor, second.body.workerId, second.body.terms)
  const request = { action: 'submitminingshare', sessionId: second.body.sessionId,
    jobId: liveJob.body.job_id, nonce: blockNonce(work) }
  assert.equal((await send(request, { identity: { ...binding, address: redirected } })).status, 409)
  const submitted = await send(request)
  assert.equal(submitted.status, 200)
  assert.equal(submitted.body.accepted, true)
  assert.equal(submitted.body.payoutStatus, 'confirmed')
  assert.equal(submitted.body.payout.height, 2)
  const block = await node.rpc('getblock', [submitted.body.block_hash, 2])
  assert.equal(submitted.body.payout.rpcTxid, block.tx[0].txid)
  const [output] = submitted.body.payout.outputIndexes
  assert.equal(block.tx[0].vout[output].scriptPubKey.hex.slice(18), (await node.rpc('validateaddress', [address])).scriptPubKey.slice(18))
  t.diagnostic(JSON.stringify({ checkpoint, txid: submitted.body.payout.txid,
    atoms: submitted.body.payout.atoms, height: submitted.body.payout.height, output }))
})
