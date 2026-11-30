import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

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

// This service trusts only the account authority. It has no browser session,
// member database or ability to select a destination different from that
// authority's current address. A single process owns the pool reservations.
export function createMiningWorker({ env, secret, hosted = true, profiles }) {
  if (!token.test(secret ?? '')) throw new Error('Mining worker requires a 32-byte base64url service secret.')
  const expected = Buffer.from(secret)
  const profile = selectMiningProfile(env.LOTUS_MEMBER_POOL_PROFILE, {
    hosted, checkpoint: env.LOTUS_MEMBER_POOL_CHECKPOINT, profiles,
  })
  const requestLink = new AsyncLocalStorage()
  const pool = openMemberPool({
    env, hosted, profiles,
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
          || link.profile !== profile.id || link.checkpoint !== env.LOTUS_MEMBER_POOL_CHECKPOINT
          || !validAction(link.input)) {
        return send(reply, 400, { error: 'A valid linked Vase address and mining action are required.' })
      }
      if (reply.destroyed) return
      const { account, scope, address, epoch, input } = link
      if (input.action === 'revoke' && address === null) {
        pool.revoke(account, scope)
        return send(reply, 200, { revoked: true })
      }
      if (input.action === 'revoke-wallet' && address === null) {
        pool.revokeWallet(account, epoch)
        return send(reply, 200, { revoked: true })
      }
      if (input.action === 'revoke' || input.action === 'revoke-wallet' || typeof address !== 'string' || address !== address.toLowerCase()
          || decodeTyped(address, profile.addressHrp).type !== 1) {
        return send(reply, 400, { error: 'A valid linked Vase address is required.' })
      }
      let reservation = input.sessionId
      if (['start', 'activate', 'getminingjob', 'submitminingshare'].includes(input.action)) {
        reply.once('close', () => {
          if (!reply.writableEnded && reservation) pool.revoke(account, scope, reservation)
        })
      }
      const result = await requestLink.run(link, () => input.action === 'review'
        ? pool.review(account) : pool.change(account, input, scope, id => { reservation = id }))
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
  const registry = readFileSync(env.LOTUS_MINING_WORKER_REGISTRY)
  if (createHash('sha256').update(registry).digest('hex') !== env.LOTUS_MINING_WORKER_REGISTRY_SHA256) {
    throw new Error('Mining worker registry does not match the pinned digest.')
  }
  const profiles = JSON.parse(registry)
  createMiningWorker({ env, secret: env.LOTUS_MINING_WORKER_SECRET, profiles }).listen(port, '127.0.0.1')
}
