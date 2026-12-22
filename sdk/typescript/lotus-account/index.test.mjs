import assert from 'node:assert/strict'
import test from 'node:test'
import { webcrypto } from 'node:crypto'
import { createAccountClient } from './index.mjs'

const loadOpaque = () => import('../../../web/lotus-net/node_modules/@serenity-kit/opaque/esm/index.js')
const accountId = '10000000-0000-4000-8000-000000000001'
const credentialId = '10000000-0000-4000-8000-000000000002'
const nextCredentialId = '10000000-0000-4000-8000-000000000003'
const email = 'synthetic@example.test'
const password = 'a-high-entropy-synthetic-password'
const nextPassword = 'a-different-synthetic-password'
const bytes = (...values) => new Uint8Array(values).buffer

test('real OPAQUE library interoperates with client protocol; no plaintext password or export key is sent', async () => {
  const opaque = await loadOpaque()
  await opaque.ready
  const serverSetup = opaque.server.createSetup()
  let registered, epoch = 1, id = credentialId, authState
  const flow = 'synthetic-flow'
  const bodies = []
  const fakeFetch = async (url, init) => {
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    assert.equal(init.cache, 'no-store')
    const body = init.body ? JSON.parse(init.body) : undefined
    if (body) bodies.push(body)
    let payload
    if (url.endsWith('/opaque/register/start')) {
      id = body.purpose === 'change' ? nextCredentialId : credentialId
      payload = { ...identity(id, body.purpose === 'change' ? epoch + 1 : epoch),
        flowId: flow,
        response: opaque.server.createRegistrationResponse({ serverSetup, userIdentifier: accountId, registrationRequest: body.request }).registrationResponse }
    } else if (url.endsWith('/opaque/register/finish')) {
      registered = body.record
      if (body.recoveryAcknowledged) epoch++
      payload = identity(id, epoch)
    } else if (url.endsWith('/opaque/login/start')) {
      assert.equal(body.email, email)
      const state = opaque.server.startLogin({ serverSetup, registrationRecord: registered, startLoginRequest: body.request, userIdentifier: accountId })
      authState = state.serverLoginState
      payload = { flowId: flow, response: state.loginResponse }
    } else if (url.endsWith('/opaque/login/finish')) {
      opaque.server.finishLogin({ finishLoginRequest: body.request, serverLoginState: authState })
      payload = identity(id, epoch)
    } else throw new Error('Unexpected endpoint')
    return Response.json(payload)
  }
  const client = createAccountClient({ fetchImpl: fakeFetch, opaqueLoader: loadOpaque, cryptoImpl: webcrypto })
  const initial = await client.registerOpaque(password, { purpose: 'enroll', token: 'fixture' })
  const login = await client.loginOpaque(email, password)
  assert.deepEqual(login.exportKey, initial.exportKey)
  await assert.rejects(client.loginOpaque(email, 'wrong-password'))
  assert.equal(bodies.filter(body => body.flowId && body.request).length, 1, 'wrong password did not finish login')
  await assert.rejects(client.registerOpaque(nextPassword, { purpose: 'change' }), { statusCode: 400 })
  const prepared = await client.prepareOpaqueRegistration(nextPassword, { purpose: 'change' })
  assert.equal(prepared.credentialEpoch, 2)
  assert.equal(prepared.credentialId, nextCredentialId)
  assert.notDeepEqual(prepared.exportKey, initial.exportKey)
  assert.equal(bodies.filter(body => body.record).length, 1, 'prepare did not change credential before durable wrap')
  await assert.rejects(prepared.activate(), { statusCode: 400 })
  await prepared.activate({ recoveryAcknowledged: true })
  await assert.rejects(prepared.activate({ recoveryAcknowledged: true }), { statusCode: 409 })
  const after = await client.loginOpaque(email, nextPassword)
  assert.deepEqual(after.exportKey, prepared.exportKey)
  const wire = JSON.stringify(bodies)
  for (const secret of [password, nextPassword, Buffer.from(initial.exportKey).toString('base64url'), Buffer.from(prepared.exportKey).toString('base64url')]) {
    assert.ok(!wire.includes(secret), 'secret was never sent as an account request')
  }
  initial.exportKey.fill(0)
  login.exportKey.fill(0)
  after.exportKey.fill(0)
  prepared.dispose()
})
function identity(id = credentialId, epoch = 1) {
  return { accountId, credentialId: id, credentialEpoch: epoch, keyEpoch: 1 }
}
test('server trust pin is fail-closed before activating an OPAQUE credential', async () => {
  const opaque = await loadOpaque()
  await opaque.ready
  const setup = opaque.server.createSetup()
  let calls = 0
  const client = createAccountClient({
    opaqueLoader: loadOpaque,
    expectedServerKey: () => undefined,
    fetchImpl: async (url, init) => {
      calls++
      const body = JSON.parse(init.body)
      assert.ok(url.endsWith('/start'))
      return Response.json({ ...identity(), flowId: 'one', response: opaque.server.createRegistrationResponse({ serverSetup: setup, userIdentifier: accountId, registrationRequest: body.request }).registrationResponse })
    },
  })
  await assert.rejects(client.registerOpaque(password, { purpose: 'enroll' }), { statusCode: 401 })
  assert.equal(calls, 1)
})
test('WebAuthn extension secret is returned only locally, never serialized to authority', async () => {
  const result = new Uint8Array(32).fill(0x85)
  const rawId = 'AQID'
  let lastOptions
  let calls = 0
  const credential = {
    type: 'public-key', id: rawId, rawId: bytes(1,2,3),
    toJSON() { throw new Error('Unsafe serialization path') },
    getClientExtensionResults() { return { prf: { enabled: true, results: { first: result.buffer } }, credProps: { rk: false }, unrelated: 'private' } },
    response: { clientDataJSON: bytes(1), authenticatorData: bytes(2), signature: bytes(3), userHandle: bytes(4), attestationObject: bytes(5), getTransports: () => ['internal'] },
  }
  const client = createAccountClient({
    cryptoImpl: webcrypto,
    credentials: { get: async options => { lastOptions = options.publicKey; return credential }, create: async options => { lastOptions = options.publicKey; return credential } },
    fetchImpl: async (url, init) => {
      calls++
      const body = JSON.parse(init.body)
      if (url.endsWith('/begin')) return Response.json({ challengeId: 'one', publicKey: { challenge: 'AQID', rpId: 'lotus.net', user: { id: rawId }, extensions: { prf: {} } } })
      assert.deepEqual(body.credential.clientExtensionResults, { prf: { enabled: true }, ...(url.includes('/register/') ? { credProps: { rk: false } } : {}) })
      assert.ok(!JSON.stringify(body).includes(Buffer.from(result).toString('base64url')))
      return Response.json({ ...identity(), publicCredentialId: rawId })
    },
  })
  for (const value of [await client.loginPasskey(), await client.registerPasskey('Fixture')]) {
    assert.deepEqual(value.prfKey, result)
    assert.equal(value.publicCredentialId, rawId)
    value.prfKey.fill(0)
  }
  assert.ok(lastOptions.extensions.prf.eval.first instanceof Uint8Array)
  const local = await client.evaluatePasskeyPRF(rawId, { rpId: 'lotus.net' })
  assert.deepEqual(local, result)
  assert.equal(calls, 4, 'offline PRF did not call authority')
  credential.getClientExtensionResults = () => ({ prf: { enabled: false } })
  const unsupported = await client.evaluatePasskeyPRF(rawId, { rpId: 'lotus.net' })
  assert.equal(unsupported, undefined)
})

test('session listing and revocation use validated public IDs and never persist credentials', async () => {
  const sessionId = '10000000-0000-4000-8000-000000000040'
  const session = { sessionId, authenticatedAt: '2026-12-05T00:00:00Z', expiresAt: '2026-12-06T00:00:00Z', method: 'strong', current: true }
  const client = createAccountClient({
    fetchImpl: async (url, init) => {
      assert.equal(init.credentials, 'same-origin')
      assert.equal(init.cache, 'no-store')
      if (url.endsWith('/sessions/revoke')) {
        assert.equal(init.method, 'POST')
        assert.deepEqual(JSON.parse(init.body), { sessionId })
        return Response.json({ status: true, current: true })
      }
      assert.ok(url.endsWith('/sessions'))
      assert.equal(init.method, 'GET')
      assert.equal(init.body, undefined)
      return Response.json({ sessions: [{...session, unrecognized: 'ignored'}] })
    },
  })
  assert.deepEqual(await client.listSessions(), [session])
  assert.deepEqual(await client.revokeSession(sessionId), { status: true, current: true })
  await assert.rejects(client.revokeSession('not-a-session'), TypeError)
})

test('account and wallet assertion must identify the exact current session UUID', async () => {
  const sessionId = '10000000-0000-4000-8000-000000000040'
  const info = { sessionId, accountId, email, credentialEpoch: 1, authMethod: 'strong', hasLegacyPassword: false,
    authenticatedAt: '2026-12-05T00:00:00Z', opaqueCredentialId: credentialId }
  const assertion = { sessionId, accountId, credentialEpoch: 1, token: 'A'.repeat(43), expiresAt: '2026-12-05T00:05:00Z' }
  let malformed = false
  const client = createAccountClient({ fetchImpl: async (url, init) => {
    const payload = url.endsWith('/account') ? info : assertion
    return Response.json({ ...payload, ...(malformed ? {sessionId: 'unbound'} : {}), unexpected: 'ignored' })
  }})
  assert.deepEqual(await client.account(), info)
  assert.deepEqual(await client.assertion(['wallet-backup:read']), assertion)
  malformed = true
  await assert.rejects(client.account(), TypeError)
  await assert.rejects(client.assertion(['wallet-backup:read']), TypeError)
})

test('AccountError surfaces sanitized server error messages instead of generic failure', async () => {
  const client = createAccountClient({
    credentials: { get: async () => null },
    fetchImpl: async url => {
      if (url.endsWith('/passkey/login/begin')) {
        return Response.json({ error: 'Passkey sign-in is not enabled on the Lotus account service.' }, { status: 404 })
      }
      return Response.json({ code: 'PASSKEY_UNAVAILABLE' }, { status: 400 })
    },
  })
  await assert.rejects(client.loginPasskey(), error => {
    assert.equal(error.name, 'AccountError')
    assert.equal(error.statusCode, 404)
    assert.equal(error.message, 'Passkey sign-in is not enabled on the Lotus account service.')
    assert.equal(error.data.error, 'Passkey sign-in is not enabled on the Lotus account service.')
    return true
  })
  await assert.rejects(client.account(), error => {
    assert.equal(error.name, 'AccountError')
    assert.equal(error.statusCode, 400)
    assert.equal(error.message, 'Account request failed')
    assert.equal(error.data.code, 'PASSKEY_UNAVAILABLE')
    return true
  })
})

test('createAccountClient allows trusted HTTPS subdomain with CORS credentials and rejects unrelated origins', async () => {
  const prevLocation = globalThis.location
  globalThis.location = { origin: 'https://lotus.net' }
  try {
    assert.throws(() => createAccountClient({ baseURL: 'https://evil.example' }), TypeError)
    assert.throws(() => createAccountClient({ baseURL: 'http://citizens.lotus.net' }), TypeError)
    let seen
    const session = {
      sessionId: '10000000-0000-4000-8000-000000000040',
      authenticatedAt: '2026-12-05T00:00:00Z',
      expiresAt: '2026-12-06T00:00:00Z',
      method: 'strong',
      current: true,
    }
    const client = createAccountClient({
      baseURL: 'https://citizens.lotus.net',
      fetchImpl: async (url, init) => {
        seen = { url, init }
        return Response.json({ sessions: [session] })
      },
    })
    assert.deepEqual(await client.listSessions(), [session])
    assert.equal(seen.url, 'https://citizens.lotus.net/api/auth/sessions')
    assert.equal(seen.init.mode, 'cors')
    assert.equal(seen.init.credentials, 'include')
  } finally {
    if (prevLocation === undefined) delete globalThis.location
    else globalThis.location = prevLocation
  }
})
