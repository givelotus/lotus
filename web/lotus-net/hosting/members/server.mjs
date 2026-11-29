import { createHmac, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node'
import { createBrevoAccountMail } from './account-mail.mjs'
import { openSponsorship } from './sponsorship.mjs'
import { createBrevoNewsletterProvider, createNewsletter } from './newsletter.mjs'
import { createMiningProfileStore, InvalidMiningLink } from './mining-profile.mjs'
import { DistributionAddressError, distributionWallet, openDistributionAddress } from './distribution-address.mjs'
import { openFirstFunds } from './first-funds.mjs'
import { MemberPoolError, openMemberPool } from './member-pool.mjs'
import { createTradeCircles, TradeCircleError } from './trade-circles.mjs'
import { createMeetups, MeetupError } from './meetups.mjs'

const { LOTUS_MEMBER_STATE, LOTUS_MEMBER_ORIGIN, BETTER_AUTH_SECRET } = process.env
const bindHost = process.env.LOTUS_MEMBER_BIND_HOST ?? '127.0.0.1'
if (!['127.0.0.1', '0.0.0.0'].includes(bindHost)) throw new Error('Invalid member listener address.')
const origin = new URL(LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183')
const hosted = origin.origin === 'https://lotus.net'
const local = origin.hostname === '127.0.0.1' && origin.protocol === 'http:'
if (origin.href !== origin.origin + '/' || (!hosted && !local)) {
  throw new Error('Set the member origin to loopback HTTP or https://lotus.net.')
}
const accountMail = hosted ? createBrevoAccountMail({
  apiKey: process.env.LOTUS_MEMBER_ACCOUNT_BREVO_KEY,
  sender: process.env.LOTUS_MEMBER_ACCOUNT_BREVO_SENDER,
  origin: origin.origin,
}) : writeAccountLink
if (!LOTUS_MEMBER_STATE || !BETTER_AUTH_SECRET || BETTER_AUTH_SECRET.length < 32) {
  throw new Error('Set LOTUS_MEMBER_STATE and a random BETTER_AUTH_SECRET of at least 32 characters.')
}

process.umask(0o077)
const outbox = path.resolve(LOTUS_MEMBER_STATE, 'outbox')
await mkdir(hosted ? LOTUS_MEMBER_STATE : outbox, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(path.resolve(LOTUS_MEMBER_STATE, 'members.sqlite'))
db.exec('PRAGMA journal_mode = WAL')

async function writeAccountLink(to, url, kind) {
  await writeFile(path.join(outbox, randomUUID() + '.json'), JSON.stringify({ to, url, kind }), {
    mode: 0o600, flag: 'wx',
  })
}

const options = {
  database: db,
  baseURL: origin.origin,
  secret: BETTER_AUTH_SECRET,
  appName: 'Lotus',
  ...(hosted && {
    advanced: {
      useSecureCookies: true,
      ipAddress: { ipAddressHeaders: ['x-lotus-client-ip'] },
    },
  }),
  rateLimit: {
    enabled: true,
    customRules: {
      '/sign-in/email': { window: 10, max: 6 },
      '/request-password-reset': { window: 60, max: 8 },
      '/reset-password': { window: 60, max: 12 },
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    requireEmailVerification: true,
    resetPasswordTokenExpiresIn: 15 * 60,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword({ user, token }) {
      if (!user.emailVerified) return
      const url = new URL('/review/reset-password/', origin)
      url.hash = new URLSearchParams({ reset: token }).toString()
      void accountMail(user.email, url.href, 'password-reset').catch(() => {
        console.error('Could not deliver the Lotus password reset link.')
      })
    },
    onPasswordReset({ user }) {
      memberPool?.revoke(user.id)
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    expiresIn: 900,
    sendVerificationEmail({ user, url }) {
      const delivery = accountMail(user.email, url, 'verification')
      if (!hosted) return delivery
      // Keep Brevo latency and failure out of the account lookup response.
      void delivery.catch(() => {
        console.error('Could not deliver the Lotus verification link.')
      })
    },
  },
}
await (await getMigrations(options)).runMigrations()
// Better Auth consumes the presented link. Retire earlier links in the same
// SQLite transaction as the credential change.
db.exec(`
  CREATE TRIGGER IF NOT EXISTS lotus_retire_password_reset_links
  AFTER UPDATE OF password ON account
  WHEN NEW.providerId = 'credential' AND OLD.password IS NOT NEW.password
  BEGIN
    DELETE FROM verification
    WHERE value = NEW.userId AND identifier GLOB 'reset-password:*';
  END;
  CREATE TABLE IF NOT EXISTS member_merch_interest (
    user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
    item TEXT NOT NULL CHECK (item IN ('tee', 'cap', 'mug', 'sticker'))
  ) STRICT;
`)
const merchInterestItems = new Set(['tee', 'cap', 'mug', 'sticker'])
const readMerchInterest = db.prepare('SELECT item FROM member_merch_interest WHERE user_id = ?')
const removeMerchInterest = db.prepare('DELETE FROM member_merch_interest WHERE user_id = ?')
const saveMerchInterest = db.prepare(`INSERT INTO member_merch_interest (user_id, item) VALUES (?, ?)
  ON CONFLICT (user_id) DO UPDATE SET item = excluded.item`)
const sponsorship = await openSponsorship({ db, origin: origin.origin, env: process.env })
const newsletter = createNewsletter(db, { provider: createBrevoNewsletterProvider() })
const hostedPool = hosted && process.env.LOTUS_MEMBER_POOL_HOSTED === '1'
const miningProfile = createMiningProfileStore(db, !hosted || hostedPool ? process.env.LOTUS_MEMBER_POOL_PROFILE : undefined, {
  hosted: hostedPool, checkpoint: process.env.LOTUS_MEMBER_POOL_CHECKPOINT,
})
const distributionCheckpoint = process.env.LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT
const distributionProfileId = process.env.LOTUS_MEMBER_DISTRIBUTION_PROFILE
if ((hosted && distributionCheckpoint && !distributionProfileId) || (local && distributionProfileId !== undefined)) {
  throw new Error('Hosted distributions require the qualified testnet profile. Loopback distributions use regtest.')
}
const distributionOptions = { profileId: distributionProfileId }
const distributionAddress = openDistributionAddress(db, distributionCheckpoint, distributionOptions)
const verifyDistributionWallet = distributionWallet(
  distributionCheckpoint, process.env.LOTUS_MEMBER_DISTRIBUTION_VASE_PORT, distributionOptions)
const firstFunds = distributionAddress && process.env.LOTUS_MEMBER_FIRST_FUNDS === '1'
  ? openFirstFunds(db, distributionAddress) : null
const memberPool = openMemberPool({ env: process.env, getAddress: miningProfile.get, hosted })
const tradeCircles = createTradeCircles(db)
const meetups = createMeetups(db)
const auth = betterAuth(options)
const authHandler = toNodeHandler(auth)
const sponsorshipActions = new Set(['checkout', 'portal', 'refresh', 'title'])
const credentialChanges = new Set([
  '/api/auth/sign-in/email', '/api/auth/request-password-reset', '/api/auth/reset-password', '/api/auth/sign-out',
])
const maxQueuedCredentialRequests = 8
let queuedCredentials = 0
let credentialTail = Promise.resolve()
const authRoutes = new Set([
  'POST /api/auth/sign-up/email',
  'POST /api/auth/send-verification-email',
  'GET /api/auth/verify-email',
  'POST /api/auth/sign-in/email',
  'POST /api/auth/request-password-reset',
  'POST /api/auth/reset-password',
  'POST /api/auth/sign-out',
])

function withCredentialOrder(res, action) {
  if (queuedCredentials >= maxQueuedCredentialRequests) {
    return respond(res, 429, { error: 'Give it a moment and try again.' })
  }
  queuedCredentials++
  // A sign-in checking the old hash must finish before reset revokes sessions.
  const current = credentialTail.then(() => {
    if (!res.destroyed) return action()
  }).finally(() => { queuedCredentials-- })
  credentialTail = current.catch(() => {})
  return current
}

function memberSession(req) {
  return auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
}

function miningScope(session) {
  return createHmac('sha256', BETTER_AUTH_SECRET)
    .update('lotus-mining-session:' + JSON.stringify([session.session.id, session.user.email])).digest('base64url')
}

function miningScopeChanged(req, session) {
  const scope = req.headers['x-lotus-mining-session']
  return (hosted || scope !== undefined) && scope !== miningScope(session)
}

function refuseMining(res) {
  return respond(res, 401, { code: 'session_changed', error: 'Sign in again to use testnet mining.' })
}

function distributionSession(session) {
  return createHmac('sha256', BETTER_AUTH_SECRET)
    .update('lotus-distribution-session:' + session.session.id).digest('base64url')
}

function respond(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(value))
}

async function readBody(req, limit) {
  const parts = []
  let length = 0
  for await (const part of req) {
    length += part.length
    if (length > limit) throw new RangeError('Request body too large')
    parts.push(part)
  }
  return Buffer.concat(parts)
}

const server = createServer({ requestTimeout: 10000 }, async (req, res) => {
  try {
    const target = new URL(req.url, origin)
    if (hosted && (req.headers.host !== origin.host || target.origin !== origin.origin)) {
      return respond(res, 421, { error: 'Open your account on lotus.net.' })
    }
    const { pathname, searchParams } = target
    if (pathname === '/api/member/meetups/invite' && req.method === 'GET') {
      return respond(res, 200, meetups.preview(searchParams.get('invite')))
    }
    if (pathname === '/api/member/meetups/discover' && req.method === 'GET') {
      return respond(res, 200, meetups.discover())
    }
    if (pathname === '/api/member/sponsorship/webhook' && req.method === 'POST') {
      if (!sponsorship) return respond(res, 404, { error: 'Sponsorship is unavailable.' })
      const payload = await readBody(req, 256 * 1024)
      let event
      try { event = sponsorship.verify(payload, req.headers['stripe-signature']) }
      catch { return respond(res, 400, { error: 'Invalid Stripe test event.' }) }
      await sponsorship.update(event)
      return respond(res, 200, { received: true })
    }
    if (req.method === 'POST' || req.method === 'PUT') {
      if (req.headers.origin !== origin.origin || req.headers['content-type'] !== 'application/json') {
        return respond(res, 403, { error: 'Use the member site to make this change.' })
      }
    }
    if (authRoutes.has(req.method + ' ' + pathname)) {
      // Only the Access-protected Pages route sets this header. Reject chains and other invalid values.
      if (hosted && !isIP(req.headers['x-lotus-client-ip'] ?? '')) delete req.headers['x-lotus-client-ip']
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Referrer-Policy', 'no-referrer')
      const handleAuth = async () => {
        if (memberPool && pathname === '/api/auth/sign-out') {
          const session = await memberSession(req)
          if (session) memberPool.revoke(session.user.id, miningScope(session))
        }
        return authHandler(req, res)
      }
      return await (credentialChanges.has(pathname) ? withCredentialOrder(res, handleAuth) : handleAuth())
    }

    if (pathname === '/api/member/distribution-address' && ['GET', 'PUT', 'POST'].includes(req.method)) {
      if (!distributionAddress) return respond(res, 404, { error: 'Test distributions are unavailable.' })
      const requesting = req.method === 'POST'
      if (requesting && !firstFunds) return respond(res, 404, { error: 'Test fund requests are unavailable.' })
      const reading = req.method === 'GET'
      let input
      if (!reading) {
        const body = await readBody(req, 512)
        try { input = JSON.parse(body) } catch { return respond(res, 400, { error: 'Enter valid address details.' }) }
      }
      const session = await memberSession(req)
      const expectedSession = req.headers['x-lotus-distribution-session']
      if ((hosted || expectedSession !== undefined) && (!session?.user.emailVerified || expectedSession !== distributionSession(session))) {
        return respond(res, 401, { code: 'session_changed', error: 'Reload to use the current account.' })
      }
      if (!session?.user.emailVerified) return respond(res, 401, { error: 'Sign in with a verified email first.' })
      // Removing a choice needs no live gateway check. The store enforces any payment hold.
      const saving = requesting ? input?.requestId === null : input?.address !== null
      const wallet = reading || saving ? await verifyDistributionWallet() : null
      const latest = await memberSession(req)
      if (!latest?.user.emailVerified || latest.user.id !== session.user.id || latest.user.email !== session.user.email
          || latest.session.id !== session.session.id) {
        return respond(res, 401, { code: 'session_changed', error: 'Sign in with a verified email first.' })
      }
      if (!reading && saving && !wallet) return respond(res, 503, { error: 'Could not verify the Vase test network. Check again before saving.' })
      if (requesting) {
        return respond(res, 200, { request: firstFunds.update(latest.user, input) })
      }
      const state = reading ? distributionAddress.read(latest.user)
        : distributionAddress.update(latest.user, input, firstFunds?.checkAddressChange)
      const request = firstFunds ? { request: firstFunds.get(latest.user, state) } : {}
      return respond(res, 200, { ...state, ...(reading && { wallet }), ...request })
    }
    if (pathname === '/api/member/merch-interest' && ['GET', 'PUT'].includes(req.method)) {
      const input = req.method === 'PUT' ? await readBody(req, 96) : null
      const session = await memberSession(req)
      if (!session?.user.emailVerified) return respond(res, 401, { error: 'Sign in with a verified email first.' })
      const id = session.user.id
      const selectionSession = createHmac('sha256', BETTER_AUTH_SECRET)
        .update('lotus-merch-interest:' + session.session.id).digest('base64url')
      if (input === null) return respond(res, 200, { item: readMerchInterest.get(id)?.item ?? null, selectionSession })
      let choice
      try { choice = JSON.parse(input) } catch { /* malformed JSON */ }
      if (!choice || Object.keys(choice).length !== 2 || (choice.item !== null && !merchInterestItems.has(choice.item))) {
        return respond(res, 400, { error: 'Choose one of the four designs or clear your choice.' })
      }
      if (choice.selectionSession !== selectionSession) return respond(res, 401, { error: 'Reload to use the current account.' })
      if (choice.item === null) removeMerchInterest.run(id)
      else saveMerchInterest.run(id, choice.item)
      return respond(res, 200, { item: choice.item })
    }
    const memberRequest = pathname === '/api/member' && ['GET', 'PUT'].includes(req.method)
    const payoutRequest = pathname === '/api/member/mining/payouts' && req.method === 'GET'
    const poolRequest = pathname === '/api/member/mining/pool' && ['GET', 'POST'].includes(req.method)
    const miningRequest = pathname === '/api/member/mining' && ['GET', 'PUT'].includes(req.method)
    const tradeRequest = pathname === '/api/member/trade' && ['GET', 'POST'].includes(req.method)
    const meetupEmailRequest = pathname === '/api/member/meetup-email' && ['GET', 'PUT'].includes(req.method)
    const meetupInboxRequest = pathname === '/api/member/meetup-inbox' && ['GET', 'PUT'].includes(req.method)
    const meetupRequest = pathname === '/api/member/meetups' && ['GET', 'POST'].includes(req.method)
    const sponsorRoute = '/api/member/sponsorship/'
    const sponsorshipAction = req.method === 'POST' && pathname.startsWith(sponsorRoute)
      && sponsorshipActions.has(pathname.slice(sponsorRoute.length))
    if (!memberRequest && !payoutRequest && !poolRequest && !miningRequest && !tradeRequest && !meetupEmailRequest && !meetupInboxRequest && !meetupRequest && !sponsorshipAction) {
      return respond(res, 404, { error: 'Page unavailable.' })
    }
    const miningRoute = miningRequest || poolRequest || payoutRequest
    if (hosted && miningRoute && !memberPool) {
      return respond(res, 404, { error: 'Testnet mining is unavailable.' })
    }
    if (poolRequest && req.method === 'POST') {
      const body = await readBody(req, 1024)
      let input
      try { input = JSON.parse(body) } catch { return respond(res, 400, { error: 'Enter a valid mining action.' }) }
      const admitted = await withCredentialOrder(res, async () => {
        const session = await memberSession(req)
        if (!session?.user.emailVerified) return respond(res, 401, { error: 'Sign in with a verified email first.' })
        if (miningScopeChanged(req, session)) return refuseMining(res)
        if (!memberPool) return respond(res, 404, { error: 'Private mining is unavailable.' })
        // Reserve the pool session before releasing the lock. Daemon work can
        // finish outside it, where the pool checks that the reservation still exists.
        const pending = memberPool.change(session.user.id, input, miningScope(session))
        void pending.catch(() => {})
        return { pending }
      })
      if (admitted?.pending) return respond(res, 200, await admitted.pending)
      return
    }
    const miningAddressBody = miningRequest && req.method === 'PUT' ? await readBody(req, 256) : null
    const sponsorshipBody = sponsorshipAction ? await readBody(req, 128) : null
    const updatesWrite = memberRequest && req.method === 'PUT'
    const updatesBody = updatesWrite ? await readBody(req, 128) : null
    const session = await memberSession(req)
    if (!session?.user.emailVerified) {
      return respond(res, 401, { error: 'Sign in with a verified email first.' })
    }
    if (miningRoute && miningScopeChanged(req, session)) return refuseMining(res)
    const user = session.user
    const meetupSession = meetupRequest || meetupInboxRequest || meetupEmailRequest || memberRequest
      ? createHmac('sha256', BETTER_AUTH_SECRET).update('lotus-meetup-session:' + session.session.id).digest('base64url')
      : null
    if (meetupRequest || meetupInboxRequest || meetupEmailRequest) {
      const expected = req.headers['x-lotus-meetup-session']
      const scopeRequired = hosted && (!meetupRequest || req.method === 'POST')
      if ((scopeRequired || expected !== undefined) && expected !== meetupSession) {
        return respond(res, 401, { code: 'session_changed', error: 'Sign in again to see your meetups.' })
      }
    }
    if (meetupEmailRequest) {
      if (req.method === 'GET') return respond(res, 200, meetups.emailPreference(user))
      const body = await readBody(req, 128)
      let input
      try { input = JSON.parse(body) } catch { return respond(res, 400, { error: 'Enter a valid meetup email choice.' }) }
      return respond(res, 200, meetups.changeEmailPreference(user, input))
    }
    if (meetupInboxRequest) {
      if (req.method === 'GET') return respond(res, 200, meetups.inbox(user.id))
      const body = await readBody(req, 256)
      let input
      try { input = JSON.parse(body) } catch { return respond(res, 400, { error: 'Enter a valid notification choice.' }) }
      return respond(res, 200, meetups.changeInbox(user.id, input))
    }
    if (tradeRequest || meetupRequest) {
      const feature = meetupRequest ? meetups : tradeCircles
      if (req.method === 'GET') {
        const state = feature.view(user.id)
        return respond(res, 200, meetupRequest ? { ...state, meetupSession } : state)
      }
      const body = await readBody(req, 8192)
      let input
      try { input = JSON.parse(body) } catch { return respond(res, 400, { error: 'Enter valid details.' }) }
      return respond(res, 200, feature.change(user.id, input))
    }
    if (payoutRequest) {
      if (!memberPool?.historyAvailable) return respond(res, 404, { error: 'Payout history is unavailable.' })
      return respond(res, 200, await memberPool.payoutHistory(user.id, searchParams.get('cursor')))
    }
    if (poolRequest) {
      if (!memberPool) return respond(res, 404, { error: 'Private mining is unavailable.' })
      return respond(res, 200, await memberPool.review(user.id))
    }
    if (miningRequest) {
      if (req.method === 'GET') return respond(res, 200, { ...miningProfile.get(user.id), poolAvailable: Boolean(memberPool), historyAvailable: Boolean(memberPool?.historyAvailable) })
      let input
      try { input = JSON.parse(miningAddressBody) } catch { return respond(res, 400, { error: 'Enter a valid receiving address.' }) }
      const previous = miningProfile.get(user.id).address
      const updated = miningProfile.update(user.id, input)
      if (updated.address !== previous) memberPool?.revoke(user.id)
      return respond(res, 200, { ...updated, poolAvailable: Boolean(memberPool), historyAvailable: Boolean(memberPool?.historyAvailable) })
    }
    const sponsorshipSession = sponsorship && (memberRequest || sponsorshipAction)
      ? createHmac('sha256', BETTER_AUTH_SECRET)
          .update('lotus-sponsorship-session:' + JSON.stringify([session.session.id, user.email])).digest('base64url')
      : null
    if (sponsorshipAction) {
      if (!sponsorship) return respond(res, 404, { error: 'Sponsorship is unavailable.' })
      const expected = req.headers['x-lotus-sponsorship-session']
      if ((hosted || expected !== undefined) && expected !== sponsorshipSession) {
        return respond(res, 401, { code: 'session_changed', error: 'Sign in again to manage your sponsorship.' })
      }
      const action = pathname.slice(sponsorRoute.length)
      if (action === 'refresh') {
        return respond(res, 200, await sponsorship.refresh(user.id))
      }
      if (action === 'checkout' || action === 'portal') {
        const value = sponsorshipBody
        let amountCents
        if (action === 'checkout' && value.length) {
          try {
            const body = JSON.parse(value)
            if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'amountCents')) throw new Error()
            amountCents = body.amountCents
            if (amountCents !== undefined && !Number.isSafeInteger(amountCents)) throw new Error()
          } catch {
            return respond(res, 400, { error: 'Choose a valid monthly test sponsorship amount.' })
          }
        }
        const result = await (action === 'checkout' ? sponsorship.checkout(user, amountCents) : sponsorship.portal(user.id))
        return respond(res, result.error ? 409 : 200, result)
      }
      if (action === 'title') {
        const value = sponsorshipBody
        let show
        try { show = JSON.parse(value)?.show } catch { /* malformed JSON */ }
        if (typeof show !== 'boolean') return respond(res, 400, { error: 'Choose whether to show your title.' })
        if (!sponsorship.setTitle(user.id, show)) return respond(res, 409, { error: 'An active sponsorship is required.' })
        return respond(res, 200, sponsorship.state(user.id))
      }
      return respond(res, 404, { error: 'Page unavailable.' })
    }
    const updatesSession = createHmac('sha256', BETTER_AUTH_SECRET)
      .update('lotus-updates-session:' + JSON.stringify([session.session.id, user.email])).digest('base64url')
    if (updatesWrite) {
      const expected = req.headers['x-lotus-updates-session']
      if ((hosted || expected !== undefined) && expected !== updatesSession) {
        return respond(res, 401, { code: 'session_changed', error: 'Sign in again to change Lotus Updates.' })
      }
      let preference
      try { preference = JSON.parse(updatesBody) } catch { /* malformed JSON */ }
      if (typeof preference?.subscribed !== 'boolean') {
        return respond(res, 400, { error: 'Choose whether to receive Lotus Updates.' })
      }
      newsletter.savePreference(user, preference.subscribed)
    }
    return respond(res, 200, {
      email: user.email,
      subscribed: newsletter.isSubscribed(user),
      newsletterDelivery: newsletter.deliveryStatus(user),
      sponsorship: sponsorship?.state(user.id) ?? null,
      ...(sponsorshipSession && { sponsorshipSession }),
      meetupSession,
      updatesSession,
      ...((!hosted || memberPool) && { miningSession: miningScope(session) }),
      ...(distributionAddress && { distributionSession: distributionSession(session) }),
    })
  } catch (error) {
    if ((error instanceof MeetupError || error instanceof TradeCircleError || error instanceof MemberPoolError || error instanceof DistributionAddressError) && !res.headersSent) {
      return respond(res, error.status, { error: error.message, ...(error.code && { code: error.code }) })
    }
    if (error instanceof InvalidMiningLink && !res.headersSent) return respond(res, 400, { error: error.message })
    if (error instanceof RangeError && !res.headersSent) return respond(res, 413, { error: 'Request is too large.' })
    if (!res.headersSent) respond(res, 500, { error: 'The member service is unavailable.' })
    else res.destroy()
  }
})

server.listen(Number(process.env.PORT ?? '4184'), bindHost, () => {
  newsletter.start()
  console.log('Lotus member pilot listening on ' + server.address().port)
})
server.once('close', newsletter.stop)
