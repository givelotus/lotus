import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chainDiscovery } from '../../../../wallets/node-pwa/test/helpers/chain-discovery.mjs'
import { freePort, startNode } from '../../../../wallets/node-pwa/test/smoke/regtest.mjs'
import { v2BlockHash } from '../../../../wallets/node-pwa/src/lib/mining-hashes.js'
import { BrowserPoolMiner } from '../../../../wallets/node-pwa/src/lib/browser-pool-miner.js'
import { encodeLotusRpcHash } from '../../../../wallets/node-pwa/src/lib/lotus-rpc-hash.js'
import { decodePoolJob, POOL_JOB_RETRY, validatePoolCandidate } from '../../../../wallets/node-pwa/src/lib/pool-mining.js'
import { RPC_IN_WARMUP } from '../../../../wallets/node-pwa/src/lib/rpc.js'
import { encode, encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'
import { fetchLoopbackNode } from '../../../../wallets/vase-web/scripts/loopback-node-fetch.mjs'
import { openMemberPool } from './member-pool.mjs'
import { selectMiningProfile } from './mining-profile.mjs'
import registry from '../../../../docs/lotus/network-profiles/v1.json' with { type: 'json' }
import regtestFixture from '../../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' }

const binary = process.env.LOTUS_MEMBER_POOL_TEST_BINARY
const selected = registry.profiles[registry.active_profiles.regtest]
const profile = { id: registry.active_profiles.regtest, network: selected.rpc_network, genesis: selected.genesis_rpc_hex,
  signingChainId: selected.signing_chain_id_hex, addressHrp: selected.native_address_hrp }

function blockNonce(work, start = work.nonceStart) {
  let nonce = start
  while (nonce < start + 1000n) {
    try { if (validatePoolCandidate(work, nonce).blockCandidate) break } catch { /* next nonce */ }
    nonce++
  }
  assert.ok(nonce < start + 1000n, 'find a regtest block candidate')
  return String(nonce)
}

function convertRpcHash(hash, rpcHashOrder) {
  return rpcHashOrder === 'reverse-native' ? Buffer.from(hash, 'hex').reverse().toString('hex') : hash
}

async function assertCanonicalPayout(rpc, reward, address) {
  assert.ok(reward, 'Expected to find the member payout in the indexed history')
  const height = Number(reward.height)
  const [blockHash, destination] = await Promise.all([
    rpc('getblockhash', [height]),
    rpc('validateaddress', [address]),
  ])
  const block = await rpc('getblock', [blockHash, 2])
  assert.equal(block.height, height)
  const coinbase = block.tx[0]
  assert.equal(coinbase.txid, reward.txid)
  const output = coinbase.vout.find(({ n }) => String(n) === reward.output)
  assert.ok(output, 'The canonical coinbase must contain the claimed output index')
  const wire = output.scriptPubKey.hex
  assert.match(wire, /^00[0-9a-f]{16}/)
  assert.equal(wire.slice(18), destination.scriptPubKey.slice(18))
  const atoms = Buffer.from(wire.slice(2, 18), 'hex').readBigUInt64LE()
  assert.ok(atoms > 0n)
  assert.equal(reward.atoms, atoms.toString())
}

test('pool configuration is disabled by default and rejects incomplete configuration', () => {
  assert.equal(openMemberPool({ env: {} }), null)
  assert.throws(() => openMemberPool({ env: { LOTUS_MEMBER_POOL_RPC_PORT: '8332' } }), /requires a loopback/)
})

test('hosted pool verifies the established native testnet', t => verifyHostedPool(t, false))
test('hosted pool accepts staged work and refuses a different signing identity', t => verifyHostedPool(t, true))
test('hosted pool returns the confirmed share to the browser with reversed RPC', t => verifyHostedPool(t, true, true))

async function verifyHostedPool(t, reset, reverseRpc = false) {
  const id = 'lotus-v2-public-testnet-1'
  const genesis = 'ab' + 'cd'.repeat(31)
  const checkpoint = 'a1' + 'b2'.repeat(31)
  const chainId = 'c3'.repeat(32)
  const indexId = 'd4'.repeat(32)
  const block = '12' + '34'.repeat(31)
  const receipt = '98' + '76'.repeat(31)
  const rpcHash = digest => reverseRpc ? Buffer.from(digest, 'hex').reverse().toString('hex') : digest
  const profiles = {
    schema: 'lotus-v2/network-profiles/1', active_profiles: { testnet: id }, profiles: {
      [id]: { status: 'implemented-testnet', owner_approved: true, release_eligible: true,
        rpc_network: 'test', native_address_hrp: 'txpi', extension_signing_enabled: true,
        native_transaction_version: 7, rpc_genesis_byte_order: reverseRpc ? 'reverse-native' : 'native',
        genesis_rpc_hex: rpcHash(genesis),
        genesis_chronik_hex: genesis, signing_chain_id_hex: chainId, chronik_index_profile_id: indexId,
        block_1_rpc_hex: rpcHash(checkpoint), daemon_sha256: 'a9'.repeat(32), source_commit: 'b8'.repeat(20),
        source_tree: 'c7'.repeat(20), caip2: 'bip122:' + rpcHash(genesis).slice(0, 32) },
    },
  }
  const selected = selectMiningProfile(id, { hosted: true, checkpoint: rpcHash(checkpoint), profiles })
  const address = encodeTyped('txpi', new Uint8Array(32).fill(2), 1)
  const config = chainDiscovery({ native: true, reset, nativeMessageSigning: reset, network: 'test', genesis: rpcHash(genesis) })
  config.chain.chainid = config.mining.pow.chainid = chainId
  const terms = { enabled: true, payout_ready: true, pool_address: address, operator_address: '',
    operator_fee_bps: 0, unpaid_weight: '9007199254740997', block_held: true, blocks_found: 2, pool_hashrate: 3 }
  const policy = '01' + ('e6'.repeat(31) + '19') + '010100'
  const branchRoot = policy.slice(2, 66)
  const header = Buffer.alloc(134)
  header.write(checkpoint, 'hex')
  header.writeUInt32LE(0x207fffff, 32)
  header.writeBigUInt64LE(1n << 40n, 42)
  const target = '7fffff' + '00'.repeat(29)
  let indexedTip = checkpoint
  let jobParent = checkpoint
  let retryNextJob = false
  let rpcFailure
  let submissions = 0
  let heldShare = false
  let alternateNonce = null
  let reportedBlock
  let headerReads = 0
  let payoutReads = 0
  const directory = await mkdtemp(join(tmpdir(), 'lotus-hosted-pool-test-'))
  const cookie = join(directory, 'cookie')
  await writeFile(cookie, 'fixture:token')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rpc = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, 'Basic ' + Buffer.from('fixture:token').toString('base64'))
    const parts = []
    for await (const chunk of request) parts.push(chunk)
    const { id, method, params } = JSON.parse(Buffer.concat(parts))
    if (method === 'getminingjob' && retryNextJob) {
      retryNextJob = false
      response.statusCode = 503
      response.end(JSON.stringify({ id, error: { code: RPC_IN_WARMUP, message: 'Fixture job refusal' } }))
      return
    }
    if (method === rpcFailure?.method) {
      response.statusCode = 500
      response.end(JSON.stringify({ id, error: rpcFailure.error }))
      return
    }
    const result = {
      getchainconfig: () => config,
      getblockhash: () => rpcHash(params[0] === 0 ? genesis : checkpoint),
      getnetworkinfo: () => ({ networkactive: true, connections: 1 }),
      getblockchaininfo: () => ({ blocks: 1, bestblockhash: rpcHash(checkpoint) }),
      getpoolinfo: () => terms,
      getpoolworker: () => ({ accepted_shares: 2, rejected_shares: 0,
        unpaid_weight: '9007199254740995', paid_next_block: true, expected_payment_sats: '9007199254740993' }),
      validateaddress: () => ({ isvalid: true, native: true, type: 1, scriptPubKey: '0'.repeat(18) + policy }),
      getminingjob: () => ({ ...terms, protocol: reset ? 1 : 'v2', header_hex: header.toString('hex'), job_id: '1',
        worker_id: params[0], chain_id: chainId, nonce_prefix: 1, network_target: target, share_target: target,
        coinbase_outputs: [{ value_sats: '9007199254740993', script_hex: '', branch_root: rpcHash(branchRoot) }],
        worker_reward_sats: '9007199254740993', operator_commission_sats: 0, prev_block_hash: rpcHash(jobParent) }),
      submitminingshare: () => {
        submissions++
        if (heldShare) return { accepted: true, block_found: false, block_hash: null }
        const minedHeader = Buffer.from(header)
        minedHeader.writeBigUInt64LE(BigInt(alternateNonce ?? params[2]), 42)
        const digest = v2BlockHash(minedHeader, Buffer.from(chainId, 'hex'), config.mining.pow.algorithm)
        const hash = rpcHash(Buffer.from(digest).toString('hex'))
        reportedBlock = { hash, header: minedHeader.toString('hex') }
        return { accepted: true, block_found: true, block_hash: hash }
      },
      getblockheader: () => {
        headerReads++
        assert.deepEqual(params, [reportedBlock.hash, false])
        return reportedBlock.header
      },
      getblock: () => {
        payoutReads++
        assert.deepEqual(params, [reportedBlock.hash, 2])
        return { hash: reportedBlock.hash, height: 2, confirmations: 1, tx: [{ version: 7, txid: rpcHash(receipt),
          vin: [{ coinbase: '00' }], vout: [{ n: 0, scriptPubKey: { hex: '000100000000000000' + policy } }] }] }
      },
    }[method]()
    const json = JSON.stringify({ id, result })
    response.end(json.replaceAll('"9007199254740993"', '9007199254740993'))
  }).listen(0, '127.0.0.1')
  const chronik = createServer(async (request, response) => {
    const base64 = hex => Buffer.from(hex, 'hex').toString('base64')
    const snapshot = {
      genesis: base64(rpcHash(genesis)), chain_id: base64(chainId), profile_id: base64(indexId),
      height: '1', tip: base64(rpcHash(indexedTip)),
    }
    const coverage = { complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: '1' }
    if (request.url.startsWith('/branches/outputs')) {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      assert.deepEqual(body.any_branch, [base64(rpcHash(branchRoot))])
      response.end(JSON.stringify({
        snapshot_token: 'token',
        snapshot,
        coverage,
        exhausted: true,
        items: [{
          record: {
            txid: base64(rpcHash(receipt)),
            out_idx: 0,
            value: '1',
            flags: 0,
            branches: [base64(rpcHash(branchRoot))],
            paths: [{ indices: [0] }],
            creation: { txid: base64(rpcHash(receipt)), height: '1', tx_index: 0 },
          },
        }],
      }))
      return
    }
    response.end(JSON.stringify({
      snapshot_token: 'token',
      snapshot,
      coverage,
      block: { summary: { status: 'confirmed', block_id: base64(rpcHash(checkpoint)), height: '1' } },
    }))
  }).listen(0, '127.0.0.1')
  t.after(() => { rpc.close(); chronik.close() })
  await Promise.all([once(rpc, 'listening'), once(chronik, 'listening')])
  const env = {
    LOTUS_MEMBER_POOL_HOSTED: '1', LOTUS_MEMBER_POOL_PROFILE: id, LOTUS_MEMBER_POOL_CHECKPOINT: rpcHash(checkpoint),
    LOTUS_MEMBER_POOL_RPC_PORT: String(rpc.address().port), LOTUS_MEMBER_POOL_COOKIE: cookie,
    LOTUS_MEMBER_POOL_CHRONIK_PORT: String(chronik.address().port),
  }
  const options = { env, hosted: true, profiles, getAddress: () => ({ profile: selected, address }) }
  assert.throws(() => openMemberPool({ ...options, profiles: registry }), /qualified public testnet/)
  assert.throws(() => openMemberPool({ ...options, env: { ...env, LOTUS_MEMBER_POOL_CHECKPOINT: block } }), /checkpoint differs/)
  assert.equal(openMemberPool({ ...options, env: { ...env, LOTUS_MEMBER_POOL_HOSTED: '' } }), null)
  const pool = openMemberPool(options)
  const review = await pool.review('member')
  assert.equal(convertRpcHash(env.LOTUS_MEMBER_POOL_CHECKPOINT, selected.rpcHashOrder), checkpoint)
  assert.equal(review.checkpoint, checkpoint)
  config.chain.chainid = config.mining.pow.chainid = 'ef'.repeat(32)
  await assert.rejects(pool.review('member'), /no longer matches this private chain/)
  config.chain.chainid = config.mining.pow.chainid = chainId
  const firstSession = await pool.change('member', { action: 'start', ...review }, 'old-account-scope')
  await assert.rejects(pool.change('member', { action: 'start', ...review }, 'old-account-scope'), /already active/)
  await assert.rejects(pool.change('member', { action: 'getminingjob', sessionId: firstSession.sessionId }, 'new-account-scope'),
    /Start mining/)
  await assert.rejects(pool.change('member', { action: 'start', ...review,
    terms: { ...review.terms, feeBps: 1 } }, 'new-account-scope'), /terms changed/)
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
  const poolWork = job => decodePoolJob(job, session.descriptor, session.workerId, session.terms)
  const submit = (job, nonce = blockNonce(poolWork(job))) => pool.change('member', {
    action: 'submitminingshare', sessionId: session.sessionId, jobId: job.job_id, nonce,
  }, 'new-account-scope')
  jobParent = block
  header.write(block, 'hex')
  await assert.rejects(getJob(), /job on the verified tip/)
  jobParent = checkpoint
  header.write(checkpoint, 'hex')
  retryNextJob = true
  await assert.rejects(getJob(), error => error.status === 503 && error.code === POOL_JOB_RETRY)
  const job = await getJob()
  assert.equal(job.protocol, reset ? 1 : 'v2')
  const poolInfo = await pool.change('member', { action: 'getpoolinfo', sessionId: session.sessionId }, 'new-account-scope')
  assert.equal(JSON.stringify(poolInfo), JSON.stringify({
    enabled: true, payout_ready: true, pool_address: address, operator_address: '', operator_fee_bps: 0,
    unpaid_weight: '9007199254740997', block_held: true, blocks_found: 2,
  }))
  assert.equal(job.worker_reward_sats, '9007199254740993')
  assert.equal(job.operator_commission_sats, '0')
  assert.equal(job.coinbase_outputs[0].value_sats, '9007199254740993')
  const stats = await pool.change('member', { action: 'getpoolworker', sessionId: session.sessionId }, 'new-account-scope')
  assert.equal(stats.unpaid_weight, '9007199254740995')
  assert.equal(stats.paid_next_block, true)
  assert.equal(stats.expected_payment_sats, '9007199254740993')
  assert.equal(job.prev_block_hash, 'b2'.repeat(31) + 'a1')
  indexedTip = block
  await assert.rejects(submit(job), /payout index does not match/)
  assert.equal(submissions, 0)
  await assert.rejects(getJob(), /payout index does not match/)
  indexedTip = checkpoint

  heldShare = true
  const held = await submit(await getJob())
  assert.equal(held.accepted, true)
  assert.equal(held.block_found, false)
  assert.equal(held.payout, null)
  assert.equal(headerReads, 0)
  assert.equal(payoutReads, 0)
  heldShare = false

  const nextJob = await getJob()
  const work = poolWork(nextJob)
  const submittedNonce = blockNonce(work)
  alternateNonce = blockNonce(work, BigInt(submittedNonce) + 1n)
  await assert.rejects(submit(nextJob, submittedNonce), /accepted block could not be verified/)
  assert.equal(headerReads, 1)
  assert.equal(payoutReads, 0, 'An unrelated block paying the same address does not publish earnings')

  alternateNonce = null
  const memberAction = (action, fields = {}) => pool.change('member', {
    action, sessionId: session.sessionId, ...fields,
  }, 'new-account-scope')
  for (const [method, state, code] of [
    ['getpoolinfo', 'disabled', 'disabled'],
    ['getpoolworker', 'unavailable', 'unavailable'],
    ['getminingjob', 'unavailable', 'unavailable'],
    ['getminingjob', 'unavailable during verification', undefined],
  ]) {
    rpcFailure = { method, error: { code: -1, message: 'Built-in mining pool is ' + state } }
    await assert.rejects(memberAction(method), error => error.status === 503 && error.code === code)
  }
  rpcFailure = undefined
  retryNextJob = true
  await assert.rejects(memberAction('getminingjob'), error => error.status === 503 && error.code === POOL_JOB_RETRY)
  let browserJob, gpu, result, finalStatus
  const browser = new BrowserPoolMiner({
    rpc: { async call(action, params) {
      const fields = action === 'submitminingshare' ? { jobId: params[0], nonce: params[2] } : {}
      const response = await memberAction(action, fields)
      if (action === 'getminingjob') browserJob = response
      return response
    } },
    createWorker() {
      return (gpu = {
        terminate() {},
        postMessage(message) { if (message?.work) this.work = message.work },
      })
    },
    onState(state) {
      result = state.shareResult ?? result
      finalStatus = state.status ?? finalStatus
    },
    onBlock() { browser.stop() },
  })
  t.after(() => browser.stop())
  await browser.start(session.workerId, session.descriptor, session.terms)
  const browserWork = poolWork(browserJob)
  const nonce = blockNonce(browserWork)
  const candidate = validatePoolCandidate(browserWork, BigInt(nonce))
  await gpu.onmessage({
    data: { type: 'candidate', dispatchId: gpu.work.dispatchId, nonceStart: gpu.work.nonceStart, nonce, hashes: 1024 },
  })
  assert.ok(result?.block_found, finalStatus)
  assert.equal(submissions, 3)
  assert.equal(headerReads, 2)
  assert.equal(payoutReads, 1)
  assert.equal(result.block_hash, encodeLotusRpcHash(candidate.digest, session.descriptor.algorithm))
  assert.equal(result.payout.blockHash, reportedBlock.hash)
  assert.equal(result.payout.txid, rpcHash(receipt))
  assert.equal(result.payout.rpcTxid, rpcHash(receipt))
  assert.equal(result.payout.atoms, '1')
  const history = await pool.payoutHistory('member', null)
  assert.deepEqual(history.payouts, [{
    txid: rpcHash(receipt), output: '0', height: '1', atoms: '1', blocksToMaturity: null,
  }])
}

test('member scope, checkpoint and receipt agree with an isolated Lotus V2 node', { skip: !binary }, async (t) => {
  const operator = encode(profile.addressHrp, new Uint8Array(32).fill(1))
  const chronik = await freePort()
  const node = await startNode(binary, {
    launchRules: true,
    extraArgs: ['-networkactive=0', '-gbtwithoutpeers=1', '-acceptnonstdtxn=0',
      '-poolfeepercent=1.25', '-pooladdress=' + operator, '-poolfeeaddress=' + operator,
      '-chronik=1', '-chronikbind=127.0.0.1:' + chronik],
  })
  t.after(() => node.stop())
  await node.rpc('createwallet', ['member'])
  const address = await node.rpc('getnewaddress', ['', 'native'], 'member')
  const checkpoint = (await node.rpc('generatetoaddress', [1, operator]))[0]
  const indexedBlock = async port => {
    const response = await fetch('http://127.0.0.1:' + port + '/explorer/blocks/by-height/1', {
      headers: { Accept: 'application/json' },
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const genesis = await node.rpc('getblockhash', [0])
  const genesisHeader = await node.rpc('getblockheader', [genesis, false])
  const chainConfig = await node.rpc('getchainconfig')
  const { snapshot } = await indexedBlock(chronik)
  const hex = value => Buffer.from(value, 'base64').toString('hex')
  const computedGenesisDigest = Buffer.from(
    v2BlockHash(Buffer.from(genesisHeader, 'hex'), Buffer.from(chainConfig.chain.chainid, 'hex'), chainConfig.mining.pow.algorithm),
  ).toString('hex')
  assert.equal(hex(snapshot.chain_id), chainConfig.chain.chainid)
  assert.ok([computedGenesisDigest, convertRpcHash(computedGenesisDigest, 'reverse-native')].includes(genesis))
  const localGenesisOrder = computedGenesisDigest === genesis ? 'native' : 'reverse-native'
  const indexedGenesis = computedGenesisDigest
  assert.equal(hex(snapshot.genesis), genesis)
  const rpcBlockHash = browserHash => localGenesisOrder === 'native'
    ? convertRpcHash(browserHash, 'reverse-native') : browserHash
  const localProfile = { ...profile, genesis, signingChainId: hex(snapshot.chain_id) }
  const profiles = { ...registry, profiles: {
    ...registry.profiles, [profile.id]: {
      ...selected, genesis_rpc_hex: genesis, genesis_chronik_hex: indexedGenesis,
      signing_chain_id_hex: localProfile.signingChainId, chronik_index_profile_id: hex(snapshot.profile_id),
      rpc_genesis_byte_order: localGenesisOrder,
      coinbase_maturity_blocks: regtestFixture.coinbase_maturity_blocks,
    },
  } }
  const env = {
    LOTUS_MEMBER_POOL_RPC_PORT: String(node.rpcPort),
    LOTUS_MEMBER_POOL_COOKIE: node.cookieFile,
    LOTUS_MEMBER_POOL_CHECKPOINT: checkpoint,
    LOTUS_MEMBER_POOL_CHRONIK_PORT: String(chronik),
  }
  const links = new Map([['member', address], ['different', encodeTyped(profile.addressHrp, new Uint8Array(32).fill(3), 1)],
    ['root-only', operator]])
  const getAddress = (user) => ({ address: links.get(user), profile: localProfile })
  const pool = openMemberPool({ env, getAddress, profiles })
  const otherChain = openMemberPool({ env: { ...env, LOTUS_MEMBER_POOL_CHECKPOINT: 'e'.repeat(64) }, getAddress, profiles })
  await assert.rejects(otherChain.review('member'), /no longer matches/)
  await assert.rejects(pool.review('root-only'), /key-hash/)
  await assert.rejects(pool.review('unlinked'), /key-hash/)
  const review = await pool.review('member')
  assert.equal(review.terms.feeBps, 125)
  assert.equal((await node.rpc('getpoolinfo')).blocks_found, 0)
  await assert.rejects(pool.change('member', { action: 'start', ...review,
    terms: { ...review.terms, feeBps: 1 } }), /changed/)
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
  assert.equal(rpcBlockHash(result.block_hash), result.payout.blockHash)
  const block = await node.rpc('getblock', [result.payout.blockHash, 2])
  const script = (await node.rpc('validateaddress', [address])).scriptPubKey
  assert.equal(result.payout.rpcTxid, block.tx[0].txid)
  assert.equal(result.payout.txid, block.tx[0].txid)
  const [index] = result.payout.outputIndexes
  const output = block.tx[0].vout[index].scriptPubKey.hex
  assert.equal(output.slice(18), script.slice(18))
  assert.equal(Buffer.from(output.slice(2, 18), 'hex').readBigUInt64LE().toString(), result.payout.atoms)
  await assert.rejects(change('getminingjob'), /Start mining/)

  // The next block can pay another address's carried work.
  const secondReview = await pool.review('different')
  const second = await pool.change('different', { action: 'start', ...secondReview })
  const secondAction = (action, input) => pool.change('different', { action, sessionId: second.sessionId, ...input })
  const secondJob = await secondAction('getminingjob')
  const secondStats = await secondAction('getpoolworker')
  assert.equal(secondStats.paid_next_block, false)
  assert.equal(secondStats.expected_payment_sats, '0')
  const secondWork = decodePoolJob(secondJob, second.descriptor, second.workerId, second.terms)
  const secondResult = await secondAction('submitminingshare', { jobId: secondJob.job_id, nonce: blockNonce(secondWork) })
  assert.equal(secondResult.accepted, true)
  assert.equal(secondResult.block_found, true)
  assert.equal(secondResult.payoutStatus, 'none')
  assert.equal(secondResult.payout, null)
  const firstHistory = await pool.payoutHistory('member', null)
  assert.equal(firstHistory.throughHeight, '3')
  assert.equal(firstHistory.payouts.length, 2, 'A second miner’s block paid the first member')
  const firstPayout = firstHistory.payouts.find((payout) => payout.height === '2')
  assert.deepEqual(firstPayout, { txid: result.payout.txid, output: String(index),
    height: '2', atoms: result.payout.atoms, blocksToMaturity: 98 })
  await assertCanonicalPayout(node.rpc, firstPayout, address)
  const secondBlockHash = rpcBlockHash(secondResult.block_hash)
  const paidBySecond = await node.rpc('getblock', [secondBlockHash, 2])
  assert.equal(firstHistory.payouts.find((payout) => payout.height === '3').txid, paidBySecond.tx[0].txid)
  assert.deepEqual((await pool.payoutHistory('different', null)).payouts, [])
  await assert.rejects(pool.payoutHistory('unlinked', null), /key-hash/)

  await node.rpc('invalidateblock', [secondBlockHash])
  const reorganized = await pool.payoutHistory('member', null)
  assert.equal(reorganized.throughHeight, '2')
  assert.deepEqual(reorganized.payouts, firstHistory.payouts.filter((payout) => payout.height === '2')
    .map((payout) => ({ ...payout, blocksToMaturity: 99 })))
  const beforeRestart = await pool.change('member', { action: 'start', ...review })
  const active = { sessionId: beforeRestart.sessionId }
  const jobBeforeRestart = await pool.change('member', { action: 'getminingjob', ...active })
  const previousCookie = await readFile(node.cookieFile, 'utf8')
  await node.restart()
  assert.ok(await readFile(node.cookieFile, 'utf8') !== previousCookie, 'the node issued a new cookie')
  const nonce = blockNonce(decodePoolJob(jobBeforeRestart, beforeRestart.descriptor, beforeRestart.workerId, beforeRestart.terms))
  await assert.rejects(pool.change('member', { action: 'submitminingshare', ...active, jobId: jobBeforeRestart.job_id, nonce }), {
    status: 409, code: 'mining-node-changed',
  })
  assert.equal(await node.rpc('getblockcount'), 2, 'The previous session did not change the chain after restart')
  await assert.rejects(pool.change('member', { action: 'getminingjob', ...active }), /Start mining/)
  await node.rpc('loadwallet', ['member'])
  assert.deepEqual(await pool.payoutHistory('member', null), reorganized)

  const checkpointBlock = await node.rpc('getblock', [checkpoint, 0])
  const mainTip = await node.rpc('getbestblockhash')
  const mainHeight = await node.rpc('getblockcount')
  await node.stop()

  // Capture both competing Chronik views with one running node at a time.
  const unrelatedChronik = await freePort()
  const unrelated = await startNode(binary, {
    launchRules: true,
    extraArgs: ['-networkactive=0', '-acceptnonstdtxn=0',
      '-chronik=1', '-chronikbind=127.0.0.1:' + unrelatedChronik],
  })
  t.after(() => unrelated.stop())
  const otherCheckpoint = (await unrelated.rpc('generatetoaddress', [1, address]))[0]
  assert.notEqual(otherCheckpoint, checkpoint)
  const otherCheckpointView = await indexedBlock(unrelatedChronik)

  await unrelated.rpc('invalidateblock', [otherCheckpoint])
  assert.equal(await unrelated.rpc('submitblock', [checkpointBlock]), null)
  const foreignTip = (await unrelated.rpc('generatetoaddress', [1, address]))[0]
  assert.equal(await unrelated.rpc('getblockhash', [1]), checkpoint)
  assert.equal(await unrelated.rpc('getblockcount'), mainHeight)
  assert.notEqual(foreignTip, mainTip)
  const foreignTipView = await indexedBlock(unrelatedChronik)
  await unrelated.stop()

  await node.restart()
  await node.rpc('loadwallet', ['member'])
  let competingView = otherCheckpointView
  const replay = createServer((request, response) => {
    assert.equal(request.url, '/explorer/blocks/by-height/1')
    response.end(JSON.stringify(competingView))
  }).listen(0, '127.0.0.1')
  t.after(() => replay.close())
  await once(replay, 'listening')
  const wrongIndex = openMemberPool({
    env: { ...env, LOTUS_MEMBER_POOL_CHRONIK_PORT: String(replay.address().port) },
    getAddress, profiles,
  })
  await assert.rejects(wrongIndex.payoutHistory('member', null), /payout index does not match/)
  competingView = foreignTipView
  await assert.rejects(wrongIndex.payoutHistory('member', null), /different chain tips/)

  const replacement = await pool.change('member', { action: 'start', ...review })
  await change('stop')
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
  const address = env.LOTUS_MEMBER_POOL_TEST_ADDRESS ||
    encodeTyped(selected.addressHrp, new Uint8Array(32).fill(9), 1)
  const getAddress = () => ({ profile: selected, address })
  const pool = openMemberPool({ env, getAddress })
  assert.match(env.LOTUS_MEMBER_POOL_TEST_PAYOUT ?? '', /^[0-9a-f]{64}$/,
    'Provide the digest of a known payout to the test address')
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
  assert.equal(review.checkpoint, convertRpcHash(env.LOTUS_MEMBER_POOL_CHECKPOINT, selected.rpcHashOrder))
  await assert.rejects(wrongIndex.change('member', { action: 'start', ...review }), /different chain tips/)
  const session = await pool.change('member', { action: 'start', ...review })
  try {
    const job = await pool.change('member', { action: 'getminingjob', sessionId: session.sessionId })
    const work = decodePoolJob(job, session.descriptor, session.workerId, session.terms)
    assert.equal(work.descriptor.chainid, selected.signingChainId)
    const history = await pool.payoutHistory('member', null)
    const reward = history.payouts.find(payout => payout.txid === env.LOTUS_MEMBER_POOL_TEST_PAYOUT)
    // Read the output from the admitted local node independently of payout history.
    const rpc = async (method, params = []) => {
      const cookie = (await readFile(env.LOTUS_MEMBER_POOL_COOKIE, 'utf8')).trim()
      const response = await fetchLoopbackNode('http://127.0.0.1:' + env.LOTUS_MEMBER_POOL_RPC_PORT + '/', {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(cookie).toString('base64'),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '1.0', id: 'peer-payout-proof', method, params }),
        signal: AbortSignal.timeout(5000),
      })
      const reply = await response.json()
      assert.ok(response.ok && reply.id === 'peer-payout-proof' && !reply.error, method + ' failed')
      return reply.result
    }
    await assertCanonicalPayout(rpc, reward, address)
    const height = Number(reward.height)
    const tip = Number(history.throughHeight)
    assert.ok(tip >= height && tip <= await rpc('getblockcount'))
    const maturity = selected.coinbaseMaturityBlocks
    assert.equal(reward.blocksToMaturity, maturity === null ? null : Math.max(0, height + maturity - (tip + 1)))
  } finally {
    await pool.change('member', { action: 'stop', sessionId: session.sessionId })
  }
})
