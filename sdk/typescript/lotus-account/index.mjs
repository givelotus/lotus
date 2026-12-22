// Shared Lotus browser account client. Consumers provide the audited, pinned OPAQUE library
// loader so static build tools can resolve it from their own dependency tree.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const BASE64URL = /^[A-Za-z0-9_-]+$/
const PRF_CONTEXT = 'lotus.wallet.webauthn.prf:v1'

function fromBase64url(value) {
  if (typeof value !== 'string' || !BASE64URL.test(value) || value.length % 4 === 1) throw new TypeError('Invalid encoded data')
  const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4))
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
  if (toBase64url(bytes) !== value) throw new TypeError('Noncanonical encoded data')
  return bytes
}
function toBase64url(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value)
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}
function positiveEpoch(value) {
  return Number.isSafeInteger(value) && value > 0
}
function identity(value) {
  if (!UUID.test(value?.accountId) || !UUID.test(value?.credentialId) || !positiveEpoch(value?.credentialEpoch) || !positiveEpoch(value?.keyEpoch)) {
    throw new TypeError('Invalid account identity response')
  }
  return { accountId: value.accountId, credentialId: value.credentialId, credentialEpoch: value.credentialEpoch, keyEpoch: value.keyEpoch }
}
function emailIdentity(value) {
  if (!UUID.test(value?.accountId) || !positiveEpoch(value?.credentialEpoch) || typeof value?.email !== 'string') throw new TypeError('Invalid account response')
  return { accountId: value.accountId, email: value.email, credentialEpoch: value.credentialEpoch }
}
function account(value) {
  const result = emailIdentity(value)
  if (!UUID.test(value.sessionId) || !['strong','legacy'].includes(value.authMethod) ||
      typeof value.hasLegacyPassword !== 'boolean' || !Number.isFinite(Date.parse(value.authenticatedAt)) ||
      (value.opaqueCredentialId !== undefined && !UUID.test(value.opaqueCredentialId))) throw new TypeError('Invalid account session')
  return { ...result, sessionId: value.sessionId, authenticatedAt: value.authenticatedAt,
    authMethod: value.authMethod, hasLegacyPassword: value.hasLegacyPassword,
    ...(value.opaqueCredentialId ? { opaqueCredentialId: value.opaqueCredentialId } : {}) }
}
function validFlow(value) {
  if (typeof value?.flowId !== 'string' || !value.flowId || typeof value?.response !== 'string' || !BASE64URL.test(value.response)) throw new TypeError('Invalid authentication protocol response')
  return value
}

function safeServerError(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().replace(/[\r\n\t]+/g, ' ')
  if (!trimmed || trimmed.length > 240) return undefined
  return trimmed
}

export class AccountError extends Error {
  constructor(statusCode, code, detail) {
    const safeDetail = safeServerError(detail)
    super(safeDetail || 'Account request failed')
    this.name = 'AccountError'
    this.statusCode = statusCode
    this.data = {
      code: typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined,
      ...(safeDetail ? { error: safeDetail } : {}),
    }
  }
}
function sanitizedExtensions(credential, registration) {
  const extensions = credential.getClientExtensionResults?.() ?? {}
  // Only capability metadata may leave the browser. In particular, never
  // serialize the credential object or its extension results wholesale.
  const sanitized = {}
  if (typeof extensions.prf?.enabled === 'boolean') sanitized.prf = { enabled: extensions.prf.enabled }
  if (registration && typeof extensions.credProps?.rk === 'boolean') sanitized.credProps = { rk: extensions.credProps.rk }
  return sanitized
}
function extractPRF(credential) {
  const value = credential.getClientExtensionResults?.()?.prf?.results?.first
  if (!(value instanceof ArrayBuffer || ArrayBuffer.isView(value))) return undefined
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return bytes.length === 32 ? new Uint8Array(bytes) : undefined
}
function serializeCredential(credential, registration) {
  if (!credential || credential.type !== 'public-key') throw new AccountError(400, 'PASSKEY_CANCELLED')
  const response = credential.response
  const wire = {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: 'public-key',
    clientExtensionResults: sanitizedExtensions(credential, registration),
    response: { clientDataJSON: toBase64url(response.clientDataJSON) },
  }
  if (credential.authenticatorAttachment) wire.authenticatorAttachment = credential.authenticatorAttachment
  if (registration) {
    wire.response.attestationObject = toBase64url(response.attestationObject)
    if (typeof response.getTransports === 'function') wire.response.transports = response.getTransports()
  } else {
    wire.response.authenticatorData = toBase64url(response.authenticatorData)
    wire.response.signature = toBase64url(response.signature)
    if (response.userHandle) wire.response.userHandle = toBase64url(response.userHandle)
  }
  return wire
}
async function prfInput(cryptoImpl) {
  return new Uint8Array(await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(PRF_CONTEXT)))
}
async function decodeOptions(value, registration, cryptoImpl) {
  if (!value || typeof value.challenge !== 'string') throw new TypeError('Invalid passkey options')
  const options = { ...value, challenge: fromBase64url(value.challenge) }
  if (registration) options.user = { ...value.user, id: fromBase64url(value.user.id) }
  const name = registration ? 'excludeCredentials' : 'allowCredentials'
  if (value[name]) options[name] = value[name].map(item => ({ ...item, id: fromBase64url(item.id) }))
  // The PRF input is stable and public, never returned to the authority along
  // with the secret output. WebAuthn and wallet HKDF domains are independent.
  if (value.extensions?.prf) {
    options.extensions = { ...value.extensions, prf: { eval: { first: await prfInput(cryptoImpl) } } }
  }
  return options
}
export function supportsPasskey() {
  return typeof PublicKeyCredential !== 'undefined' && !!globalThis.navigator?.credentials?.get
}

export function createAccountClient({
  baseURL = '', fetchImpl = (...args) => fetch(...args), opaqueLoader,
  credentials = globalThis.navigator?.credentials, cryptoImpl = globalThis.crypto,
  expectedServerKey,
} = {}) {
  // The account API is either same-origin or an explicit HTTPS subdomain of
  // the current site (e.g. https://citizens.lotus.net from https://lotus.net);
  // never forward session credentials or authentication messages to an
  // unrelated origin.
  let crossOrigin = false
  if (baseURL && globalThis.location?.origin) {
    const parsed = new URL(baseURL, globalThis.location.origin)
    const page = new URL(globalThis.location.origin)
    const sameOrigin = parsed.origin === page.origin
    const trustedSubdomain = page.protocol === 'https:' && parsed.protocol === 'https:'
      && page.port === '' && parsed.port === ''
      && parsed.hostname.endsWith('.' + page.hostname)
    if ((!sameOrigin && !trustedSubdomain) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new TypeError('Account API must be same-origin or a trusted HTTPS subdomain')
    }
    crossOrigin = !sameOrigin
  }
  const base = baseURL.replace(/\/$/, '')
  let opaquePromise
  async function opaque() {
    if (typeof opaqueLoader !== 'function') throw new TypeError('OPAQUE client is not configured')
    opaquePromise ??= Promise.resolve().then(opaqueLoader).then(async lib => { await lib.ready; return lib })
    return opaquePromise
  }
  async function request(path, body) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    try {
      let response
      try {
        response = await fetchImpl(base + '/api/auth/' + path, {
          method: body === undefined ? 'GET' : 'POST',
          mode: crossOrigin ? 'cors' : 'same-origin',
          credentials: crossOrigin ? 'include' : 'same-origin',
          cache: 'no-store',
          redirect: 'error', referrerPolicy: 'same-origin', signal: controller.signal,
          ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        })
      } catch { throw new AccountError(503, 'ACCOUNT_UNAVAILABLE') }
      let result
      try { result = await response.json() } catch {}
      if (!response.ok) throw new AccountError(response.status, result?.code, result?.error || result?.message)
      if (!result || typeof result !== 'object') throw new AccountError(502, 'ACCOUNT_UNAVAILABLE')
      return result
    } finally {
      clearTimeout(timer)
    }
  }
  function checkServerKey(key) {
    if (expectedServerKey !== undefined) {
      const expected = typeof expectedServerKey === 'function' ? expectedServerKey() : expectedServerKey
      if (typeof expected !== 'string' || !expected || key !== expected) throw new AccountError(401, 'ACCOUNT_UNTRUSTED')
    }
  }
  async function loginOpaque(email, password) {
    const lib = await opaque()
    const start = lib.client.startLogin({ password })
    const challenge = validFlow(await request('opaque/login/start', { email: email.trim(), request: start.startLoginRequest }))
    const finish = lib.client.finishLogin({
      clientLoginState: start.clientLoginState,
      loginResponse: challenge.response, password,
      keyStretching: 'memory-constrained',
    })
    if (!finish) throw new AccountError(401, 'AUTHENTICATION_FAILED')
    checkServerKey(finish.serverStaticPublicKey)
    const key = fromBase64url(finish.exportKey)
    try {
      const result = identity(await request('opaque/login/finish', { flowId: challenge.flowId, request: finish.finishLoginRequest }))
      return { ...result, exportKey: key }
    } catch (error) { key.fill(0); throw error }
  }
  async function prepareOpaqueRegistration(password, { purpose, token, lotusUpdates } = {}) {
    if (!['enroll', 'reset', 'migrate', 'change'].includes(purpose)) throw new TypeError('Invalid credential operation')
    const lib = await opaque()
    const start = lib.client.startRegistration({ password })
    const challenge = validFlow(await request('opaque/register/start', {
      request: start.registrationRequest, purpose,
      ...(token === undefined ? {} : { token }),
      ...(lotusUpdates === undefined ? {} : { lotusUpdates: Boolean(lotusUpdates) }),
    }))
    const proposed = identity(challenge)
    const finish = lib.client.finishRegistration({
      clientRegistrationState: start.clientRegistrationState,
      registrationResponse: challenge.response, password, keyStretching: 'memory-constrained',
    })
    checkServerKey(finish.serverStaticPublicKey)
    const key = fromBase64url(finish.exportKey)
    let used = false
    return { ...proposed, exportKey: key,
      // A planned password change must prepare durable, verified wallet wraps
      // before activating the credential. No implicit activation or retries.
      activate: async ({ recoveryAcknowledged } = {}) => {
        if (used) throw new AccountError(409, 'FLOW_USED')
        if (['reset','change'].includes(purpose) && recoveryAcknowledged !== true) throw new AccountError(400, 'RECOVERY_ACKNOWLEDGEMENT_REQUIRED')
        used = true
        try {
          const result = identity(await request('opaque/register/finish', {
            flowId: challenge.flowId, record: finish.registrationRecord,
            ...(recoveryAcknowledged === true ? { recoveryAcknowledged: true } : {}),
          }))
          if (Object.keys(proposed).some(field => proposed[field] !== result[field])) throw new AccountError(401, 'ACCOUNT_UNTRUSTED')
          return result
        } catch (error) { key.fill(0); throw error }
      },
      cancel: async () => {
        if (purpose !== 'change') throw new AccountError(400, 'INVALID_CREDENTIAL_OPERATION')
        try { return await request('opaque/register/cancel', { flowId: challenge.flowId }) }
        finally { used = true; key.fill(0) }
      },
      dispose: () => { used = true; key.fill(0) },
    }
  }
  async function registerOpaque(password, options = {}) {
    if (options.purpose === 'change') throw new AccountError(400, 'BACKUP_REWRAP_REQUIRED')
    const prepared = await prepareOpaqueRegistration(password, options)
    try {
      const result = await prepared.activate({ recoveryAcknowledged: options.recoveryAcknowledged })
      return { ...result, exportKey: prepared.exportKey }
    } catch (error) { prepared.dispose(); throw error }
  }
  // Explicit, one-time transition for existing password accounts only. Do not
  // call as a fallback from an OPAQUE failure.
  async function migrateLegacy(email, password, expectedAccountId) {
    await request('sign-in/email', { email: email.trim(), password })
    try {
      const original = account(await request('account'))
      if ((expectedAccountId && original.accountId !== expectedAccountId) ||
          original.email.toLowerCase() !== email.trim().toLowerCase() ||
          original.opaqueCredentialId || original.authMethod !== 'legacy') {
        throw new AccountError(401, 'ACCOUNT_UNTRUSTED')
      }
      const session = await registerOpaque(password, { purpose: 'migrate' })
      if (session.accountId !== original.accountId) {
        session.exportKey.fill(0)
        throw new AccountError(401, 'ACCOUNT_UNTRUSTED')
      }
      return session
    } catch (error) {
      try { await request('sign-out', {}) } catch {}
      throw error
    }
  }
  async function passkey(registration, label) {
    if (!credentials || typeof credentials[registration ? 'create' : 'get'] !== 'function') throw new AccountError(400, 'PASSKEY_UNSUPPORTED')
    const action = registration ? 'register' : 'login'
    const begin = await request('passkey/' + action + '/begin', registration ? { label } : {})
    if (typeof begin.challengeId !== 'string' || !begin.challengeId) throw new TypeError('Invalid passkey challenge')
    const publicKey = await decodeOptions(begin.publicKey, registration, cryptoImpl)
    let credential
    try { credential = await credentials[registration ? 'create' : 'get']({ publicKey }) }
    catch { throw new AccountError(400, 'PASSKEY_CANCELLED') }
    const wire = serializeCredential(credential, registration)
    const prfKey = extractPRF(credential)
    try {
      const response = await request('passkey/' + action + '/finish', { challengeId: begin.challengeId, credential: wire })
      const result = identity(response)
      if (response.publicCredentialId !== wire.id) throw new AccountError(401, 'ACCOUNT_UNTRUSTED')
      return { ...result, publicCredentialId: response.publicCredentialId, ...(prfKey ? { prfKey } : {}) }
    } catch (error) { prfKey?.fill(0); throw error }
  }
  return {
    account: async () => account(await request('account')),
    loginOpaque, registerOpaque, prepareOpaqueRegistration, migrateLegacy,
    startEnrollment: email => request('start-enrollment', { email: String(email ?? '').trim() }),
    requestPasswordReset: email => request('request-password-reset', { email: String(email ?? '').trim() }),
    enrollmentDetails: async token => {
      const result = await request('enrollment-details', { token: String(token ?? '').trim() })
      if (typeof result?.email !== 'string' || !result.email) throw new TypeError('Invalid enrollment response')
      return { email: result.email }
    },
    logout: () => request('sign-out', {}),
    startEmailChange: email => request('email-change/start', { email }),
    finishEmailChange: async token => emailIdentity(await request('email-change/finish', { token })),
    listSessions: async () => {
      const result = await request('sessions')
      const sessions = result.sessions
      if (!Array.isArray(sessions) || sessions.length > 1000 ||
          sessions.filter(session => session?.current === true).length !== 1 ||
          new Set(sessions.map(session => session?.sessionId)).size !== sessions.length ||
          sessions.some(session => !UUID.test(session?.sessionId) ||
            typeof session.current !== 'boolean' || !['strong','legacy'].includes(session.method) ||
            !Number.isFinite(Date.parse(session.authenticatedAt)) || !Number.isFinite(Date.parse(session.expiresAt)))) {
        throw new TypeError('Invalid account session list')
      }
      return sessions.map(({ sessionId, authenticatedAt, expiresAt, method, current }) =>
        ({ sessionId, authenticatedAt, expiresAt, method, current }))
    },
    revokeSession: async sessionId => {
      if (!UUID.test(sessionId)) throw new TypeError('Invalid session identity')
      const result = await request('sessions/revoke', { sessionId })
      if (result.status !== true || typeof result.current !== 'boolean') throw new TypeError('Invalid session revocation response')
      return { status: true, current: result.current }
    },
    loginPasskey: () => passkey(false),
    registerPasskey: label => passkey(true, label),
    listPasskeys: async () => {
      const result = await request('passkey/list')
      if (!Array.isArray(result.credentials)) throw new TypeError('Invalid passkey list')
      return result.credentials
    },
    removePasskey: credentialId => request('passkey/remove', { credentialId }),
    // Offline wallet-only operation. The verifier is local AEAD unwrap, not an
    // assertion to the account service. The caller must use the enrolled raw ID.
    evaluatePasskeyPRF: async (publicCredentialId, { rpId } = {}) => {
      if (!credentials?.get || !cryptoImpl?.getRandomValues || typeof rpId !== 'string' || !rpId) return undefined
      let result
      try {
        result = await credentials.get({ publicKey: {
          challenge: cryptoImpl.getRandomValues(new Uint8Array(32)),
          rpId, allowCredentials: [{ id: fromBase64url(publicCredentialId), type: 'public-key' }],
          userVerification: 'required', timeout: 60_000,
          extensions: { prf: { eval: { first: await prfInput(cryptoImpl) } } },
        } })
      } catch { return undefined }
      if (result?.id !== publicCredentialId) return undefined
      return extractPRF(result)
    },
    assertion: async scopes => {
      const result = await request('vase-assertion', { scopes })
      if (!UUID.test(result.accountId) || !UUID.test(result.sessionId) || !positiveEpoch(result.credentialEpoch) ||
          typeof result.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.token) || !Number.isFinite(Date.parse(result.expiresAt))) throw new TypeError('Invalid wallet assertion response')
      return { accountId: result.accountId, sessionId: result.sessionId, credentialEpoch: result.credentialEpoch,
        token: result.token, expiresAt: result.expiresAt }
    },
  }
}
