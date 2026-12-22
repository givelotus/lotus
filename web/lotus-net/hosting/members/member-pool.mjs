import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { fetchLoopbackNode } from '../../../../wallets/vase-web/scripts/loopback-node-fetch.mjs'
import { selectMiningProfile } from './mining-profile.mjs'
import regtestFixture from '../../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' }
import { ChainConfig } from '../../../../wallets/node-pwa/src/lib/chainconfig.js'
import { encodeLotusRpcHash } from '../../../../wallets/node-pwa/src/lib/lotus-rpc-hash.js'
import { bytesToHex, hexToBytes, setHeaderNonce } from '../../../../wallets/node-pwa/src/lib/mining-hashes.js'
import {
  decodePoolJob, decodePoolWorkerReply, memberPoolInfo, memberPoolWorkerStats, POOL_JOB_RETRY, poolTerms, poolWorkerId,
} from '../../../../wallets/node-pwa/src/lib/pool-mining.js'
import { RPC_IN_WARMUP, RPC_MISC_ERROR } from '../../../../wallets/node-pwa/src/lib/rpc.js'
import { parse } from '../../../../wallets/node-pwa/src/lib/json.js'
import { decodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const hashPattern = /^[a-f0-9]{64}$/
const sessionDuration = 10 * 60 * 1000
const maxSessions = 8
const portPattern = /^[1-9][0-9]{0,4}$/
const decimalPattern = /^(0|[1-9][0-9]{0,19})$/
const nativeKeyPolicy = /^01([a-f0-9]{64})010100$/
const poolRpcMethods = new Set(['getpoolinfo', 'getpoolworker', 'getminingjob', 'submitminingshare'])
const terminalPoolErrors = new Map([
  ['Built-in mining pool is disabled', 'disabled'],
  ['Built-in mining pool is unavailable', 'unavailable'],
])

export class MemberPoolError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function openMemberPool({ env, getAddress, hosted = false, profiles, identity }) {
  if (hosted && env.LOTUS_MEMBER_POOL_HOSTED !== '1') return null
  const {
    LOTUS_MEMBER_POOL_PROFILE: profileId,
    LOTUS_MEMBER_POOL_RPC_PORT: port,
    LOTUS_MEMBER_POOL_COOKIE: cookie,
    LOTUS_MEMBER_POOL_CHECKPOINT: checkpoint,
    LOTUS_MEMBER_POOL_CHRONIK_PORT: chronikPort,
  } = env
  if (!hosted && !port && !cookie && !checkpoint && !chronikPort) return null
  if (!portPattern.test(port) || Number(port) > 65535 || !cookie || !isAbsolute(cookie)
      || !hashPattern.test(checkpoint)) {
    throw new Error('The private pool requires a loopback RPC port, cookie path and block 1 checkpoint.')
  }

  if (chronikPort && (!portPattern.test(chronikPort) || Number(chronikPort) > 65535)) {
    throw new Error('The payout history requires a loopback Chronik port.')
  }
  const selected = selectMiningProfile(profileId, { hosted, checkpoint, profiles, identity })
  const peerTestnet = selected.network === 'test'
  if (peerTestnet && (!chronikPort || Number(chronikPort) === Number(port))) {
    throw new Error('A peer-testnet pool requires a separate loopback Chronik port.')
  }
  const reverseHash = hash => Buffer.from(hash, 'hex').reverse().toString('hex')
  const toWireHash = hash => selected.rpcHashOrder === 'reverse-native' ? reverseHash(hash) : hash
  const rpcUrl = 'http://127.0.0.1:' + port + '/'
  const sessions = new Map()
  const starting = new Map()

  async function rpc(method, params = [], beforeDispatch) {
    try {
      const credential = (await readFile(cookie, 'utf8')).trim()
      beforeDispatch?.(credential)
      const response = await fetchLoopbackNode(rpcUrl, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: 'Basic ' + Buffer.from(credential).toString('base64'),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '1.0', id: 'member-pool', method, params }),
        signal: AbortSignal.timeout(3500),
        // The existing local and provisional receipt flow reads a verbose block.
        // Preserve its response range while keeping hosted responses bounded.
        ...(!hosted && method === 'getblock' && { maxResponseBytes: Infinity }),
      })
      if (response.status === 401 && beforeDispatch) beforeDispatch((await readFile(cookie, 'utf8')).trim())
      const body = method === 'getpoolworker'
        ? decodePoolWorkerReply(await response.text())
        : method === 'getminingjob' ? parse(await response.text()) : await response.json()
      if (body.id === 'member-pool' && body.error) {
        if (method === 'getminingjob' && body.error.code === RPC_IN_WARMUP) {
          throw new MemberPoolError(503, 'The private mining node could not answer.', POOL_JOB_RETRY)
        }
        if (body.error.code === RPC_MISC_ERROR && poolRpcMethods.has(method)) {
          const terminal = terminalPoolErrors.get(body.error.message)
          if (terminal) throw new MemberPoolError(503, 'The private pool cannot issue paying work.', terminal)
        }
      }
      if (!response.ok || body.error || body.id !== 'member-pool') throw new Error('Unexpected RPC response')
      return body.result
    } catch (error) {
      if (error instanceof MemberPoolError) throw error
      throw new MemberPoolError(503, 'The private mining node could not answer.')
    }
  }

  async function checkNode(profile, request = rpc) {
    const [chain, genesis, firstBlock, network] = await Promise.all([
      request('getchainconfig'), request('getblockhash', [0]), request('getblockhash', [1]), request('getnetworkinfo'),
    ])
    let config
    try { config = new ChainConfig(chain) }
    catch { throw new MemberPoolError(503, 'The mining node returned an unsupported profile.') }
    const networkReady = peerTestnet
      ? network?.networkactive === true && Number.isInteger(network.connections) && network.connections > 0
      : network?.networkactive === false
    if (profile.id !== selected.id || !config.features.nativeTransactions || !config.mining.supported
        || config.network.chain !== selected.network || config.network.genesis !== selected.genesis
        || genesis !== selected.genesis || config.network.chainid !== selected.signingChainId
        || config.address.nativeHrp !== selected.addressHrp || firstBlock !== checkpoint
        || !networkReady) {
      throw new MemberPoolError(503, 'The mining node no longer matches this private chain.')
    }
    return config
  }

  async function addressPolicy(address, request = rpc) {
    const validated = await request('validateaddress', [address])
    if (!validated.isvalid || validated.native !== true || validated.type !== 1
        || typeof validated.scriptPubKey !== 'string' || !/^0{18}[a-f0-9]+$/.test(validated.scriptPubKey)
        || !nativeKeyPolicy.test(validated.scriptPubKey.slice(18))) {
      throw new MemberPoolError(409, 'The mining node cannot pay this address.')
    }
    return validated.scriptPubKey.slice(18)
  }

  const b64ToHex = value => typeof value === 'string' && value.length > 0 ? Buffer.from(value, 'base64').toString('hex') : ''
  const hexToB64 = value => Buffer.from(value, 'hex').toString('base64')

  async function readHistory(path, body, snapshotToken) {
    try {
      const url = new URL('http://127.0.0.1:' + chronikPort + path)
      if (snapshotToken) url.searchParams.set('snapshot_token', snapshotToken)
      const response = await fetchLoopbackNode(url, {
        method: body ? 'POST' : 'GET',
        headers: body
          ? { 'Content-Type': 'application/json', Accept: 'application/json' }
          : { Accept: 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(3500),
      })
      if (response.status === 409) throw new MemberPoolError(409, 'The chain changed. Reload payout history.')
      if (!response.ok) throw new Error('Unexpected Chronik response')
      const envelope = await response.json()
      if (envelope.coverage?.complete !== true
          || envelope.coverage.scope !== 'canonical_confirmed' || envelope.coverage.from_height !== '0'
          || envelope.coverage.through_height !== envelope.snapshot?.height
          || typeof envelope.snapshot_token !== 'string' || !envelope.snapshot_token
          || envelope.snapshot_token.length > 2048) throw new Error('Invalid Chronik envelope')
      return envelope
    } catch (error) {
      if (error instanceof MemberPoolError) throw error
      throw new MemberPoolError(503, 'Payout history is temporarily unavailable.')
    }
  }

  function checkPayoutIndex(anchor, rpcBefore) {
    const checkpointWire = toWireHash(checkpoint)
    const summary = anchor.block?.summary
    const snap = anchor.snapshot
    const genesisHex = toWireHash(b64ToHex(snap?.genesis))
    const blockIdHex = toWireHash(b64ToHex(summary?.block_id))
    const tipHex = toWireHash(b64ToHex(snap?.tip))
    if (genesisHex !== selected.chronikGenesis
        || b64ToHex(snap?.chain_id) !== selected.signingChainId
        || b64ToHex(snap?.profile_id) !== selected.chronikProfileId
        || blockIdHex !== checkpointWire || summary?.height !== '1' || summary?.status !== 'confirmed'
        || !decimalPattern.test(snap?.height) || BigInt(snap.height) < 1n
        || (snap.height === '1' && tipHex !== checkpointWire)) {
      throw new MemberPoolError(503, 'The payout index does not match this private chain.')
    }

    if (!hashPattern.test(rpcBefore.bestblockhash) || String(rpcBefore.blocks) !== snap.height
        || toWireHash(rpcBefore.bestblockhash) !== tipHex) {
      throw new MemberPoolError(503, 'The payout index and mining node are on different chain tips.')
    }
  }

  async function checkPeerTestnetIndex(request = rpc) {
    const [anchor, tip] = await Promise.all([readHistory('/explorer/blocks/by-height/1'), request('getblockchaininfo')])
    checkPayoutIndex(anchor, tip)
    return toWireHash(b64ToHex(anchor.snapshot.tip))
  }

  async function payoutHistory(userId, cursor) {
    if (!chronikPort) throw new MemberPoolError(404, 'Payout history is unavailable.')
    if (cursor !== null && (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 2048)) {
      throw new MemberPoolError(400, 'The payout history page is invalid.')
    }
    const { profile, address } = reviewLink(userId)
    const [config, policy, anchor, rpcBefore] = await Promise.all([
      checkNode(profile), addressPolicy(address), readHistory('/explorer/blocks/by-height/1'), rpc('getblockchaininfo'),
    ])
    checkPayoutIndex(anchor, rpcBefore)
    const [, root] = nativeKeyPolicy.exec(policy)
    const page = await readHistory('/branches/outputs',
      { any_branch: [hexToB64(toWireHash(root))], page_size: 25, ...(cursor === null ? {} : { cursor }) }, anchor.snapshot_token)
    const items = page.items
    const exhausted = page.exhausted
    const nextCursor = page.next_cursor ? page.next_cursor : null
    if (page.snapshot_token !== anchor.snapshot_token
        || Object.keys(anchor.snapshot).some(key => page.snapshot[key] !== anchor.snapshot[key])
        || !Array.isArray(items) || items.length > 25 || typeof exhausted !== 'boolean'
        || (exhausted ? nextCursor !== null : typeof nextCursor !== 'string' || !nextCursor || nextCursor.length > 2048)) {
      throw new MemberPoolError(503, 'The payout index returned an incomplete page.')
    }
    const payouts = []
    const tipHeight = BigInt(anchor.snapshot.height)
    const maturityBlocks = selected.coinbaseMaturityBlocks ?? (
      selected.network === regtestFixture.network && selected.genesis === regtestFixture.genesis_rpc_hex
        && selected.signingChainId === regtestFixture.signing_chain_id_hex && selected.addressHrp === regtestFixture.address_hrp
        ? regtestFixture.coinbase_maturity_blocks : null
    )
    const maturity = Number.isSafeInteger(maturityBlocks) && maturityBlocks > 0 ? BigInt(maturityBlocks) : null
    for (const item of items) {
      const record = item?.record
      const txidHex = b64ToHex(record?.txid)
      const creationTxidHex = b64ToHex(record?.creation?.txid)
      if (record?.creation?.tx_index !== 0 || record.flags !== 0 || record.branches?.length !== 1
          || toWireHash(b64ToHex(record.branches[0])) !== root || record.paths?.length !== 1
          || record.paths[0]?.indices?.length !== 1 || record.paths[0].indices[0] !== 0) continue
      if (!hashPattern.test(txidHex) || creationTxidHex !== txidHex
          || !decimalPattern.test(record.value) || !Number.isInteger(record.out_idx) || record.out_idx < 0
          || !decimalPattern.test(record.creation.height)
          || BigInt(record.creation.height) > tipHeight) {
        throw new MemberPoolError(503, 'The payout index returned an invalid reward.')
      }
      if (record.value !== '0') {
        // A candidate payment spends at the next height, not at the indexed tip.
        const blocksRemaining = maturity === null ? null : maturity + BigInt(record.creation.height) - (tipHeight + 1n)
        payouts.push({
          txid: txidHex, output: String(record.out_idx), height: record.creation.height, atoms: record.value,
          blocksToMaturity: blocksRemaining === null ? null : Number(blocksRemaining > 0n ? blocksRemaining : 0n),
        })
      }
    }
    const rpcAfter = await rpc('getblockchaininfo')
    if (rpcAfter.bestblockhash !== rpcBefore.bestblockhash || rpcAfter.blocks !== rpcBefore.blocks) {
      throw new MemberPoolError(409, 'The chain changed. Reload payout history.')
    }
    if (getAddress(userId).address !== address) throw new MemberPoolError(409, 'The linked address changed. Reload payout history.')
    return { payouts, nextCursor, throughHeight: anchor.snapshot.height, atomicUnitsPerCoin: config.currency.atomicUnitsPerCoin }
  }

  async function readTerms(request = rpc) {
    const raw = await request('getpoolinfo')
    let terms
    try { terms = poolTerms(raw) }
    catch { throw new MemberPoolError(503, 'The private pool cannot issue paying work.') }
    return { terms, raw }
  }

  function sameTerms(left, right) {
    return right?.poolAddress === left.poolAddress && right?.operatorAddress === left.operatorAddress
      && right?.feeBps === left.feeBps
  }

  function reviewLink(userId) {
    const { profile, address } = getAddress(userId)
    if (!address || decodeTyped(address, profile.addressHrp).type !== 1) {
      throw new MemberPoolError(409, 'Link a native Vase key-hash receiving address before mining.')
    }
    return { profile, address }
  }

  function current(userId, session) {
    if ((sessions.get(userId) !== session && starting.get(userId) !== session) || session.expires <= Date.now()
        || session.address !== getAddress(userId).address) {
      throw new MemberPoolError(409, 'This mining session ended. Review pool terms and start again.')
    }
  }

  function sessionRpc(userId, session) {
    return (method, params) => rpc(method, params, credential => {
      current(userId, session)
      const daemon = createHash('sha256').update(credential).digest('hex')
      session.daemon ??= daemon
      if (session.daemon !== daemon) {
        if (sessions.get(userId) === session) sessions.delete(userId)
        if (starting.get(userId) === session) starting.delete(userId)
        throw new MemberPoolError(409, 'The mining node changed. Review the pool terms to start sharing work again.', 'mining-node-changed')
      }
    })
  }

  // Native output RPC wraps a one-byte asset and u64 LE amount around
  // the policy returned by validateaddress with a zero amount.
  function payoutValue(wire, policy) {
    if (typeof wire !== 'string' || !/^00[0-9a-f]{16}/.test(wire) || wire.slice(18) !== policy) return 0n
    return Buffer.from(wire.slice(2, 18), 'hex').readBigUInt64LE()
  }

  async function confirmPayout(result, policy, request) {
    const block = await request('getblock', [result.block_hash, 2])
    const coinbase = block.tx?.[0]
    if (block.hash !== result.block_hash || block.confirmations < 1 || coinbase?.version !== 7
        || typeof coinbase.vin?.[0]?.coinbase !== 'string' || !hashPattern.test(coinbase.txid)) {
      throw new MemberPoolError(503, 'The accepted block could not be verified.')
    }

    const indexes = []
    let atoms = 0n
    for (const output of coinbase.vout) {
      const value = payoutValue(output.scriptPubKey?.hex, policy)
      if (value === 0n) continue
      indexes.push(output.n)
      atoms += value
    }
    if (!indexes.length || atoms === 0n) return null
    return { blockHash: block.hash, height: block.height, txid: coinbase.txid, rpcTxid: coinbase.txid,
      outputIndexes: indexes, atoms: String(atoms) }
  }

  return {
    historyAvailable: Boolean(chronikPort),
    payoutHistory,
    async review(userId) {
      const link = reviewLink(userId)
      await checkNode(link.profile)
      if (peerTestnet) await checkPeerTestnetIndex()
      const { terms } = await readTerms()
      return { terms, checkpoint: toWireHash(checkpoint), address: link.address }
    },
    revoke(userId, accountScope) {
      for (const reservations of [sessions, starting]) {
        if (accountScope === undefined || reservations.get(userId)?.accountScope === accountScope) reservations.delete(userId)
      }
    },
    async change(userId, input, accountScope) {
      if (input?.action === 'start') {
        const link = reviewLink(userId)
        for (const reservations of [sessions, starting]) {
          for (const [id, entry] of reservations) {
            if (entry.expires <= Date.now()) reservations.delete(id)
          }
        }
        const pending = starting.get(userId)
        if (pending && !pending.awaitingActivation) {
          throw new MemberPoolError(409, 'A mining start is already in progress.')
        }
        const occupied = new Set([...sessions.keys(), ...starting.keys()])
        if (occupied.size >= maxSessions && !occupied.has(userId)) {
          throw new MemberPoolError(503, 'All private mining slots are in use. Try again later.')
        }
        // A successful explicit Start on another login hands work over.
        const previous = sessions.get(userId)
        if (previous && previous.accountScope === accountScope) {
          throw new MemberPoolError(409, 'A mining session is already active for this account.')
        }
        const session = { id: randomUUID(), expires: Date.now() + sessionDuration, accountScope, ...link }
        starting.set(userId, session)
        try {
          const request = sessionRpc(userId, session)
          const config = await checkNode(link.profile, request)
          if (peerTestnet) await checkPeerTestnetIndex(request)
          const { terms } = await readTerms(request)
          if (input.address !== link.address || input.checkpoint !== toWireHash(checkpoint) || !sameTerms(terms, input.terms)) {
            throw new MemberPoolError(409, 'The address or pool terms changed. Review them before starting.')
          }
          const policy = await addressPolicy(link.address, request)
          current(userId, session)
          const label = createHash('sha256').update(userId).digest('hex').slice(0, 24)
          const workerId = poolWorkerId(link.address, label, config)
          const descriptor = config.mining.descriptor
          Object.assign(session, { terms, workerId, descriptor, policy })
          // Keep the first miner running until the new tab confirms it still wants work.
          const awaitingActivation = sessions.has(userId)
          if (awaitingActivation) session.awaitingActivation = true
          else sessions.set(userId, session)
          return { sessionId: session.id, workerId, descriptor, terms, atomicUnitsPerCoin: config.currency.atomicUnitsPerCoin,
            ...(awaitingActivation && { awaitingActivation }) }
        } finally {
          if (!session.awaitingActivation && starting.get(userId) === session) starting.delete(userId)
        }
      }

      if (input?.action === 'activate') {
        const pending = starting.get(userId)
        if (!pending?.awaitingActivation || pending.accountScope !== accountScope || pending.id !== input.sessionId) {
          throw new MemberPoolError(409, 'Review the pool terms and start mining again.')
        }
        current(userId, pending)
        starting.delete(userId)
        sessions.set(userId, pending)
        return { activated: true }
      }
      if (input?.action === 'stop') {
        for (const reservations of [sessions, starting]) {
          const target = reservations.get(userId)
          if (target && target.accountScope === accountScope && target.id === input.sessionId) reservations.delete(userId)
        }
        return { stopped: true }
      }
      const session = sessions.get(userId)
      if (!session?.workerId || session.accountScope !== accountScope || session.id !== input?.sessionId) {
        throw new MemberPoolError(409, 'Start mining in this tab before requesting work.')
      }
      current(userId, session)
      const request = sessionRpc(userId, session)
      switch (input.action) {
        case 'getpoolinfo': {
          const { raw, terms } = await readTerms(request)
          if (!sameTerms(terms, session.terms)) throw new MemberPoolError(409, 'Pool terms changed. Stop and review them.')
          return memberPoolInfo(raw)
        }
        case 'getpoolworker':
          return memberPoolWorkerStats(await request('getpoolworker', [session.workerId]))
        case 'getminingjob': {
          if (session.working || session.submitting) throw new MemberPoolError(409, 'The previous mining request is still active.')
          session.working = true
          try {
            await checkNode(session.profile, request)
            const verifiedTip = hosted ? await checkPeerTestnetIndex(request) : null
            const { terms } = await readTerms(request)
            if (!sameTerms(terms, session.terms)) throw new MemberPoolError(409, 'Pool terms changed. Stop and review them.')
            current(userId, session)
            const raw = await request('getminingjob', [session.workerId, false])
            if (verifiedTip && toWireHash(raw?.prev_block_hash) !== verifiedTip) {
              throw new MemberPoolError(409, 'The mining tip changed. Request a job on the verified tip.')
            }
            // The browser pool-job format compares the parent in display order.
            const job = selected.rpcHashOrder === 'native' && hashPattern.test(raw?.prev_block_hash)
              ? { ...raw, prev_block_hash: reverseHash(raw.prev_block_hash) } : raw
            const { payout } = decodePoolJob(job, session.descriptor, session.workerId, terms)
            current(userId, session)
            session.job = job
            const work = Object.fromEntries(['protocol', 'worker_id', 'job_id', 'header_hex', 'chain_id',
              'nonce_prefix', 'operator_fee_bps', 'operator_address', 'network_target', 'share_target',
              'prev_block_hash'].map((key) => [key, job[key]]))
            return { ...work, ...payout }
          } finally {
            session.working = false
          }
        }
        case 'submitminingshare': {
          if (session.submitting || session.working || !session.job || input.jobId !== session.job.job_id
              || typeof input.nonce !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(input.nonce)
              || BigInt(input.nonce) >= 2n ** 64n || BigInt(input.nonce) >> 40n !== BigInt(session.job.nonce_prefix)) {
            throw new MemberPoolError(400, 'Submit one nonce for this tab’s current mining job.')
          }
          session.submitting = true
          const job = session.job
          session.job = null
          try {
            await checkNode(session.profile, request)
            if (hosted) await checkPeerTestnetIndex(request)
            const { terms } = await readTerms(request)
            if (!sameTerms(terms, session.terms)) throw new MemberPoolError(409, 'Pool terms changed. Stop and review them.')
            current(userId, session)
            const result = await request('submitminingshare', [job.job_id, session.workerId, input.nonce])
            let payout = null
            let payoutStatus = null
            if (result.block_found === true) {
              if (result.accepted !== true || typeof result.block_hash !== 'string' || !hashPattern.test(result.block_hash)) {
                throw new MemberPoolError(503, 'The accepted block could not be verified.')
              }
              const header = bytesToHex(setHeaderNonce(hexToBytes(job.header_hex), BigInt(input.nonce)))
              if (await request('getblockheader', [result.block_hash, false]) !== header) {
                throw new MemberPoolError(503, 'The accepted block could not be verified.')
              }
              try {
                payout = await confirmPayout(result, session.policy, request)
                payoutStatus = payout ? 'confirmed' : 'none'
              } catch (error) {
                if (!(error instanceof MemberPoolError)) throw error
                payoutStatus = error.code === 'mining-node-changed' ? 'node-changed' : 'unavailable'
              }
              if (sessions.get(userId) === session) sessions.delete(userId)
            }
            const { accepted, block_found, accepted_shares, rejected_shares, reason } = result
            // Keep the node's hash for verification above. Match the browser's job format in the reply.
            const block_hash = block_found === true
              ? encodeLotusRpcHash(hexToBytes(toWireHash(result.block_hash)), session.descriptor.algorithm)
              : result.block_hash
            if (payoutStatus === 'node-changed') return { accepted, block_found, block_hash, reason, payout, payoutStatus }
            return { accepted, block_found, block_hash, accepted_shares, rejected_shares, reason, payout, payoutStatus }
          } finally {
            session.submitting = false
          }
        }
        default:
          throw new MemberPoolError(400, 'Unknown mining action.')
      }
    },
  }
}
