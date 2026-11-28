import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node'
import { openSponsorship } from './sponsorship.mjs'

const { LOTUS_MEMBER_STATE, LOTUS_MEMBER_ORIGIN, BETTER_AUTH_SECRET } = process.env
const origin = new URL(LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183')
if (origin.origin !== origin.href.slice(0, -1) || origin.hostname !== '127.0.0.1' || origin.protocol !== 'http:') {
  throw new Error('The member pilot requires a loopback HTTP origin.')
}
if (!LOTUS_MEMBER_STATE || !BETTER_AUTH_SECRET || BETTER_AUTH_SECRET.length < 32) {
  throw new Error('Set LOTUS_MEMBER_STATE and a random BETTER_AUTH_SECRET of at least 32 characters.')
}

process.umask(0o077)
const outbox = path.resolve(LOTUS_MEMBER_STATE, 'outbox')
await mkdir(outbox, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(path.resolve(LOTUS_MEMBER_STATE, 'members.sqlite'))
db.exec('PRAGMA journal_mode = WAL')

const options = {
  database: db,
  baseURL: origin.origin,
  secret: BETTER_AUTH_SECRET,
  appName: 'Lotus',
  rateLimit: {
    enabled: true,
    customRules: { '/sign-in/email': { window: 10, max: 6 } },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    requireEmailVerification: true,
  },
  emailVerification: {
    sendOnSignUp: true,
    expiresIn: 900,
    async sendVerificationEmail({ user, url }) {
      await writeFile(path.join(outbox, randomUUID() + '.json'), JSON.stringify({
        to: user.email,
        url,
      }), { mode: 0o600, flag: 'wx' })
    },
  },
}
await (await getMigrations(options)).runMigrations()
const sponsorship = await openSponsorship({ db, origin: origin.origin, env: process.env })
db.exec(`
  CREATE TABLE IF NOT EXISTS newsletter_preference (
    user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
    subscribed INTEGER NOT NULL CHECK (subscribed IN (0, 1)),
    consent_version TEXT NOT NULL,
    changed_at TEXT NOT NULL
  ) STRICT;
`)
const readPreference = db.prepare('SELECT subscribed FROM newsletter_preference WHERE user_id = ?')
const savePreference = db.prepare(`
  INSERT INTO newsletter_preference (user_id, subscribed, consent_version, changed_at)
  VALUES (?, ?, 'lotus-updates-pilot/1', CURRENT_TIMESTAMP)
  ON CONFLICT (user_id) DO UPDATE SET
    subscribed = excluded.subscribed,
    consent_version = excluded.consent_version,
    changed_at = excluded.changed_at
  WHERE newsletter_preference.subscribed != excluded.subscribed
     OR newsletter_preference.consent_version != excluded.consent_version
`)
const auth = betterAuth(options)
const authHandler = toNodeHandler(auth)
const authRoutes = new Set([
  'POST /api/auth/sign-up/email',
  'POST /api/auth/send-verification-email',
  'GET /api/auth/verify-email',
  'POST /api/auth/sign-in/email',
  'POST /api/auth/sign-out',
])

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
    const { pathname } = new URL(req.url, origin)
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
      res.setHeader('Cache-Control', 'no-store')
      return await authHandler(req, res)
    }
    const memberRequest = pathname === '/api/member' && ['GET', 'PUT'].includes(req.method)
    const sponsorshipAction = pathname.startsWith('/api/member/sponsorship/') && req.method === 'POST'
    if (!memberRequest && !sponsorshipAction) {
      return respond(res, 404, { error: 'Page unavailable.' })
    }
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
    if (!session?.user.emailVerified) {
      return respond(res, 401, { error: 'Sign in with a verified email first.' })
    }
    const user = session.user
    if (sponsorshipAction) {
      if (!sponsorship) return respond(res, 404, { error: 'Sponsorship is unavailable.' })
      const action = pathname.split('/').at(-1)
      if (action === 'checkout' || action === 'portal') {
        await readBody(req, 128)
        const result = await (action === 'checkout' ? sponsorship.checkout(user) : sponsorship.portal(user.id))
        return respond(res, result.error ? 409 : 200, result)
      }
      if (action === 'title') {
        const value = await readBody(req, 128)
        let show
        try { show = JSON.parse(value)?.show } catch { /* malformed JSON */ }
        if (typeof show !== 'boolean') return respond(res, 400, { error: 'Choose whether to show your title.' })
        if (!sponsorship.setTitle(user.id, show)) return respond(res, 409, { error: 'An active sponsorship is required.' })
        return respond(res, 200, sponsorship.state(user.id))
      }
      return respond(res, 404, { error: 'Page unavailable.' })
    }
    if (req.method === 'PUT') {
      let input = ''
      for await (const chunk of req) {
        input += chunk
        if (input.length > 128) return respond(res, 413, { error: 'Request is too large.' })
      }
      let preference
      try { preference = JSON.parse(input) } catch { /* malformed JSON */ }
      if (typeof preference?.subscribed !== 'boolean') {
        return respond(res, 400, { error: 'Choose whether to receive Lotus Updates.' })
      }
      savePreference.run(user.id, Number(preference.subscribed))
    }
    return respond(res, 200, {
      email: user.email,
      subscribed: readPreference.get(user.id)?.subscribed === 1,
      sponsorship: sponsorship?.state(user.id) ?? null,
    })
  } catch (error) {
    if (error instanceof RangeError && !res.headersSent) return respond(res, 413, { error: 'Request is too large.' })
    if (!res.headersSent) respond(res, 500, { error: 'The member service is unavailable.' })
    else res.destroy()
  }
})

server.listen(Number(process.env.PORT ?? '4184'), '127.0.0.1', () => {
  console.log('Lotus member pilot listening on ' + server.address().port)
})
