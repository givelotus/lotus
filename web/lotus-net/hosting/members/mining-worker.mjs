import { AsyncLocalStorage } from 'node:async_hooks'
import { timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import { fetchLoopbackNode } from '../../../../wallets/vase-web/scripts/loopback-node-fetch.mjs'

import { selectMiningProfile } from './mining-profile.mjs'
import { MemberPoolError, openMemberPool } from './member-pool.mjs'
import { decodeTyped, XpiAddrError } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const maxBody = 4096
const endpoint = '/internal/mining/v1'
const token = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const sessionAction = ['activate', 'stop', 'getpoolinfo', 'getpoolworker', 'getminingjob']
const actionFields = new Map([
  ['review', ['action']],
  ['revoke', ['action']],
  ['revoke-wallet', ['action']],
  ['start', ['action', 'address', 'checkpoint', 'terms']],
  ...sessionAction.map(action => [action, ['action', 'sessionId']]),
  ['submitminingshare', ['action', 'sessionId', 'jobId', 'nonce']],
])

function keysMatch(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function validAction(input) {
  const fields = actionFields.get(input?.action)
  return Boolean(fields && keysMatch(input, fields) && (!fields.includes('sessionId') || (typeof input.sessionId === 'string' && uuid.test(input.sessionId))))
}

function send(reply, status, payload) {
  reply.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  reply.end(JSON.stringify(payload))
}

async function requestBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBody) throw new MemberPoolError(413, 'Mining request is too large.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new MemberPoolError(400, 'Enter a valid mining request.')
  }
}

const chainHash = /^[0-9a-f]{64}$/
const reverseHash = hash => Buffer.from(hash, 'hex').reverse().toString('hex')

// The worker runs beside its node and holds no chain identity of its own. It
// asks the node for the genesis and block 1, and the node's index for the same
// two blocks and the index profile, so a testnet reset needs no new setting
// here. Callers still name the chain they expect in every request.
export async function readNodeIdentity({ rpcPort, chronikPort, cookie, fetchNode = fetchLoopbackNode }) {
  const credential = (await readFile(cookie, 'utf8')).trim()
  const rpc = async (method, params) => {
    const response = await fetchNode('http://127.0.0.1:' + rpcPort + '/', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(credential).toString('base64'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '1.0', id: 'mining-worker', method, params }),
      signal: AbortSignal.timeout(3500),
    })
    const body = await response.json()
    if (!response.ok || body.error || body.id !== 'mining-worker') throw new Error('The mining node refused ' + method + '.')
    return body.result
  }
  const [genesisRpc, checkpoint, index] = await Promise.all([
    rpc('getblockhash', [0]), rpc('getblockhash', [1]),
    fetchNode('http://127.0.0.1:' + chronikPort + '/explorer/blocks/by-height/1', {
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(3500),
    }).then(response => response.ok ? response.json() : Promise.reject(new Error('The payout index has no block 1.'))),
  ])
  const hex = value => typeof value === 'string' ? Buffer.from(value, 'base64').toString('hex') : ''
  const genesisChronik = hex(index.snapshot?.genesis)
  const indexProfile = hex(index.snapshot?.profile_id)
  const wireCheckpoint = hex(index.block?.summary?.block_id)
  if (![genesisRpc, checkpoint, genesisChronik, indexProfile, wireCheckpoint].every(hash => chainHash.test(hash))) {
    throw new Error('The mining node returned a malformed chain identity.')
  }
  // The node prints hashes either as the index stores them or byte-reversed.
  const reversed = genesisRpc !== genesisChronik
  if ((reversed ? reverseHash(genesisRpc) : genesisRpc) !== genesisChronik
      || (reversed ? reverseHash(checkpoint) : checkpoint) !== wireCheckpoint) {
    throw new Error('The mining node and its payout index are on different chains.')
  }
  return { checkpoint, wireCheckpoint, genesisRpc, genesisChronik, indexProfile }
}

// This service trusts only the account authority. It has no browser session,
// member database or ability to select a destination different from that
// authority's current address. A single process owns the pool reservations.
// `identity` is the result of readNodeIdentity; without it the checkpoint in
// the environment must match the registered profile.
export function createMiningWorker({ env, secret, hosted = true, profiles, identity }) {
  if (!token.test(secret ?? '')) throw new Error('Mining worker requires a 32-byte base64url service secret.')
  const expected = Buffer.from(secret)
  if (identity) env = { ...env, LOTUS_MEMBER_POOL_CHECKPOINT: identity.checkpoint }
  // Callers name block 1 the way the index stores it.
  const expectedCheckpoint = identity ? identity.wireCheckpoint : env.LOTUS_MEMBER_POOL_CHECKPOINT
  const profile = selectMiningProfile(env.LOTUS_MEMBER_POOL_PROFILE, {
    hosted, checkpoint: env.LOTUS_MEMBER_POOL_CHECKPOINT, profiles, identity,
  })
  const requestLink = new AsyncLocalStorage()
  const pool = openMemberPool({
    env, hosted, profiles, identity,
    getAddress(account) {
      const link = requestLink.getStore()
      return link?.account === account ? { profile, address: link.address, epoch: link.epoch } : { profile, address: null }
    },
  })
  if (!pool) throw new Error('Configure the mining worker pool before starting.')

  return createServer({ requestTimeout: 5000, headersTimeout: 3000, maxHeaderSize: 4096 }, async (request, reply) => {
    if (request.method !== 'POST' || request.url !== endpoint) {
      return send(reply, 404, { error: 'Mining route unavailable.' })
    }
    const [authorization] = request.headersDistinct.authorization ?? []
    const provided = authorization?.startsWith('Bearer ') ? authorization.slice(7) : ''
    if (request.headersDistinct.authorization?.length !== 1 || !token.test(provided) || !timingSafeEqual(Buffer.from(provided), expected)) {
      return send(reply, 401, { error: 'Mining worker authorization required.' })
    }
    if (request.headers.origin !== undefined || request.headers['content-type'] !== 'application/json') {
      return send(reply, 400, { error: 'Use the private mining service.' })
    }

    try {
      const link = await requestBody(request)
      if (!keysMatch(link, ['account', 'scope', 'profile', 'checkpoint', 'address', 'epoch', 'input'])
          || typeof link.account !== 'string' || !uuid.test(link.account)
          || typeof link.scope !== 'string' || !token.test(link.scope)
          || typeof link.epoch !== 'string' || !token.test(link.epoch)
          || link.profile !== profile.id || link.checkpoint !== expectedCheckpoint
          || !validAction(link.input)) {
        return send(reply, 400, { error: 'A valid linked Vase address and mining action are required.' })
      }
      if (reply.destroyed) return
      const { account, scope, address, input } = link
      if (input.action === 'revoke' && address === null) {
        pool.revoke(account, scope)
        return send(reply, 200, { revoked: true })
      }
      if (input.action === 'revoke-wallet' && address === null) {
        pool.revoke(account)
        return send(reply, 200, { revoked: true })
      }
      if (input.action === 'revoke' || input.action === 'revoke-wallet' || typeof address !== 'string' || address !== address.toLowerCase()
          || decodeTyped(address, profile.addressHrp).type !== 1) {
        return send(reply, 400, { error: 'A valid linked Vase address is required.' })
      }
      let reservation = input.sessionId
      if (['start', 'activate', 'getminingjob', 'submitminingshare'].includes(input.action)) {
        reply.once('close', () => {
          if (!reply.writableEnded && reservation) pool.revoke(account, scope)
        })
      }
      const result = await requestLink.run(link, () => input.action === 'review'
        ? pool.review(account) : pool.change(account, input, scope))
      if (input.action === 'start') reservation = result.sessionId
      return send(reply, 200, result)
    } catch (error) {
      if (error instanceof MemberPoolError) return send(reply, error.status, { error: error.message, code: error.code })
      if (error instanceof XpiAddrError) return send(reply, 400, { error: 'A valid linked Vase address is required.' })
      return send(reply, 503, { error: 'The mining worker could not finish this request.' })
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  const port = Number(env.LOTUS_MINING_WORKER_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Configure a mining worker port.')
  // Wait for the node through a restart; give up after a minute so the
  // service manager records the failure and starts the worker again.
  let identity
  for (let attempt = 1; !identity; attempt++) {
    try {
      identity = await readNodeIdentity({
        rpcPort: env.LOTUS_MEMBER_POOL_RPC_PORT, chronikPort: env.LOTUS_MEMBER_POOL_CHRONIK_PORT,
        cookie: env.LOTUS_MEMBER_POOL_COOKIE,
      })
    } catch (failure) {
      if (attempt === 20) throw failure
      await wait(3000)
    }
  }
  console.log('mining worker serving block 1 ' + identity.wireCheckpoint)
  createMiningWorker({ env, secret: env.LOTUS_MINING_WORKER_SECRET, identity }).listen(port, '127.0.0.1')
}
