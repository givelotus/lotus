const DEFAULT_SITE_ORIGIN = 'https://lotus.net'
const DEFAULT_CITIZENS_ORIGIN = 'https://citizens.lotus.net'
const RETIRED_CITIZENS_ORIGIN = 'https://citizens-origin.lotus.net'
const DEFAULT_EXPLORER_ORIGIN = 'https://explorer.lotus.net'
const DEFAULT_SAMPLES_ORIGIN = 'https://samples.lotus.net'
const NETWORK_PULSE_TIMEOUT_MS = 2500
const NETWORK_PULSE_SSR_TIMEOUT_MS = 1200
const NETWORK_PULSE_CACHE_SECONDS = 20
const UPDATES_TIMEOUT_MS = 1200
const UPDATES_FEED_PATH = '/updates/feed.xml'
const HOUR_MS = 3_600_000
const SUPPORTED_HOMEPAGE_LOCALES = new Set([
  'en',
  'es',
  'vi',
  'th',
  'tl',
  'zh',
  'ja',
  'ko',
  'id',
  'pt',
  'ru',
  'fr',
  'de',
  'hi',
])
const SESSION_COOKIE_NAME = '__Host-lotus.citizens_session'
const PASSKEY_COOKIE_NAME = '__Host-lotus.passkey_ceremony'
const VASE_POLL_COOKIE_NAME = '__Host-lotus.vase_poll'
const EDGE_SECRET_HEADER = 'X-Lotus-Citizens-Edge'
const CLIENT_IP_HEADER = 'X-Lotus-Client-Ip'

const EDGE_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/
const HOSTNAME_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const IPV4_PATTERN = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/

const ALLOWED_NO_QUERY_ROUTES = new Set([
  // Auth & mailbox enrollment
  'POST /api/auth/start-enrollment',
  'POST /api/auth/enrollment-details',
  'POST /api/auth/complete-enrollment',
  'POST /api/auth/sign-up/email',
  'POST /api/auth/send-verification-email',
  'POST /api/auth/sign-in/email',
  'POST /api/auth/request-password-reset',
  'POST /api/auth/reset-password',
  'POST /api/auth/sign-out',
  'GET /api/auth/account',
  'GET /api/auth/sessions',
  'POST /api/auth/sessions/revoke',
  'POST /api/auth/email-change/start',
  'POST /api/auth/email-change/finish',
  'POST /api/auth/opaque/login/start',
  'POST /api/auth/opaque/login/finish',
  'POST /api/auth/opaque/register/start',
  'POST /api/auth/opaque/register/finish',
  'POST /api/auth/opaque/register/cancel',
  'POST /api/auth/passkey/register/begin',
  'POST /api/auth/passkey/register/finish',
  'POST /api/auth/passkey/login/begin',
  'POST /api/auth/passkey/login/finish',
  'GET /api/auth/passkey/list',
  'POST /api/auth/passkey/remove',
  'POST /api/auth/vase-assertion',
  'POST /api/member/vase-auth/challenge',
  'POST /api/member/vase-auth/verify',

  // Member profile, wallet link, test funds & distribution
  'GET /api/member',
  'PUT /api/member',
  'GET /api/member/wallet-address',
  'PUT /api/member/wallet-address',
  'GET /api/member/test-funds',
  'POST /api/member/test-funds',
  'GET /api/member/distribution-address',
  'PUT /api/member/distribution-address',
  'POST /api/member/distribution-address',

  // Mining
  'GET /api/member/mining',
  'PUT /api/member/mining',

  // Sponsorship
  'POST /api/member/sponsorship/checkout',
  'POST /api/member/sponsorship/portal',
  'POST /api/member/sponsorship/refresh',
  'POST /api/member/sponsorship/title',

  // Patreon OAuth tier sync
  'GET /api/member/patreon',
  'POST /api/member/patreon/connect',
  'POST /api/member/patreon/title',
  'POST /api/member/patreon/disconnect',

  // Citizen link profile
  'GET /api/member/profile',
  'PUT /api/member/profile',

  // Physical glossy card pack orders (tier-sponsored with cooldown)
  'GET /api/member/card-orders',
  'POST /api/member/card-orders',

  // Genesis launch collaborative search
  'GET /api/v1/citizens/genesis/job',
  'POST /api/v1/citizens/genesis/assignments',
  'POST /api/v1/citizens/genesis/shares',
  'POST /api/v1/citizens/genesis/progress',
  'GET /api/v1/citizens/genesis/leaderboard',
  'GET /api/v1/citizens/handles/me',
  'POST /api/v1/citizens/handles/me/challenge',
  'POST /api/v1/citizens/handles/me/bind',
  'DELETE /api/v1/citizens/handles/me/bind',

  // Citizens admin area. The account service answers 404 to everyone else.
  'GET /api/v1/admin/people',
  'GET /api/v1/admin/posts',
  'PUT /api/v1/admin/posts',
  'DELETE /api/v1/admin/posts',
  'POST /api/v1/admin/posts/preview',
  'POST /api/v1/admin/posts/test',
  'POST /api/v1/admin/posts/send',
])

const SCOPE_HEADER_BY_ROUTE = new Map([
  ['PUT /api/member', 'x-lotus-updates-session'],
  ['GET /api/member/distribution-address', 'x-lotus-distribution-session'],
  ['PUT /api/member/distribution-address', 'x-lotus-distribution-session'],
  ['POST /api/member/distribution-address', 'x-lotus-distribution-session'],
  ['GET /api/member/mining', 'x-lotus-mining-session'],
  ['PUT /api/member/mining', 'x-lotus-mining-session'],
  ['GET /api/member/mining/payouts', 'x-lotus-mining-session'],
  ['POST /api/member/sponsorship/checkout', 'x-lotus-sponsorship-session'],
  ['POST /api/member/sponsorship/portal', 'x-lotus-sponsorship-session'],
  ['POST /api/member/sponsorship/refresh', 'x-lotus-sponsorship-session'],
  ['POST /api/member/sponsorship/title', 'x-lotus-sponsorship-session'],
])

function isValidHostname(host) {
  if (!host || host.length > 253 || host !== host.toLowerCase() || !host.includes('.')) {
    return false
  }
  if (IPV4_PATTERN.test(host)) return false
  return host.split('.').every(label => HOSTNAME_LABEL_PATTERN.test(label))
}

function parseExactHttpsOrigin(value) {
  if (typeof value !== 'string' || !value) return null
  try {
    const parsed = new URL(value)
    if (
      parsed.protocol !== 'https:'
      || parsed.port !== ''
      || parsed.username !== ''
      || parsed.password !== ''
      || value !== `https://${parsed.hostname}`
      || !isValidHostname(parsed.hostname)
    ) {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

// Account routes work when the Citizens origin and the shared edge secret are
// both configured, and cannot work when either is missing. Nothing else turns
// them on or off.
function citizensUpstream(env, siteOrigin) {
  const origin = parseExactHttpsOrigin(env.LOTUS_CITIZENS_ORIGIN)
  const secret = env.LOTUS_CITIZENS_EDGE_SECRET
  if (!origin || origin === siteOrigin || !EDGE_SECRET_PATTERN.test(secret ?? '')) return null
  return { origin, secret }
}

function mediaType(contentType) {
  return contentType?.split(';', 1)[0].trim().toLowerCase() ?? ''
}

function apiHeaders() {
  return new Headers({
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
}

function jsonError(status, message) {
  return Response.json({ error: message }, { status, headers: apiHeaders() })
}

function parseNonNegativeSafeInt(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^(0|[1-9]\d{0,15})$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function parsePositiveNumber(value) {
  return typeof value === 'string' && /^\d{1,20}(\.\d{1,40})?$/.test(value) && Number(value) > 0 ? Number(value) : null
}

// What the Explorer's own overview shows: `stats` is its /stats answer, null when
// it is unavailable, and `history` the hours of the last day.
function buildNetworkPulsePayload(stats, history) {
  const height = parseNonNegativeSafeInt(stats?.snapshot?.height)
  const live = height !== null
  const counts = Array.isArray(history?.data?.items)
    ? history.data.items.map(hour => parseNonNegativeSafeInt(hour?.non_coinbase_tx_count))
    : [null]
  return {
    live,
    height,
    hashrate: live ? parsePositiveNumber(stats.data?.hashrate_hs) : null,
    blockSeconds: live ? parsePositiveNumber(stats.data?.avg_block_interval_secs) : null,
    transactions: live && !counts.includes(null) ? counts.reduce((sum, count) => sum + count, 0) : null,
    updatedAt: new Date().toISOString(),
  }
}

function networkPulseResponse(payload) {
  const headers = new Headers({
    'cache-control': 'public, max-age=15, s-maxage=30',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
  return Response.json(payload, { status: 200, headers })
}

export function matchHomepageLocale(pathname) {
  if (pathname === '/') return 'en'
  const match = pathname.match(/^\/([a-z]{2})\/?$/i)
  if (!match) return null
  const code = match[1].toLowerCase()
  return SUPPORTED_HOMEPAGE_LOCALES.has(code) ? code : null
}

export function serializeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function formatPulseHeight(height, locale) {
  try {
    return new Intl.NumberFormat(locale || 'en').format(height)
  } catch {
    return String(height)
  }
}

async function fetchNetworkPulsePayload(env, ctx, { timeoutMs = NETWORK_PULSE_TIMEOUT_MS } = {}) {
  const rawExplorerOrigin = typeof env.LOTUS_EXPLORER_ORIGIN === 'string'
    ? env.LOTUS_EXPLORER_ORIGIN.replace(/\/+$/, '')
    : DEFAULT_EXPLORER_ORIGIN
  const explorerOrigin = parseExactHttpsOrigin(rawExplorerOrigin)
  if (!explorerOrigin) {
    return buildNetworkPulsePayload(null, null)
  }

  const cache = typeof caches !== 'undefined' ? caches?.default : null
  const cacheKey = cache
    ? new Request(
      `https://lotus.net/__internal/network-pulse?origin=${encodeURIComponent(explorerOrigin)}`,
      { method: 'GET' },
    )
    : null

  if (cache && cacheKey) {
    try {
      const cached = await cache.match(cacheKey)
      if (cached) {
        const data = await cached.json()
        if (data && typeof data === 'object' && typeof data.live === 'boolean') {
          return data
        }
      }
    } catch {
      // Ignore cache read failures and fall through to upstream fetch.
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const read = async (path) => {
    try {
      const upstream = await fetch(new URL(path, explorerOrigin), {
        method: 'GET',
        headers: new Headers({ accept: 'application/json' }),
        redirect: 'manual',
        signal: controller.signal,
      })
      return upstream.ok ? await upstream.json() : null
    } catch {
      return null
    }
  }
  const to = (Math.floor(Date.now() / HOUR_MS) + 1) * HOUR_MS
  const hour = time => new Date(time).toISOString().replace('.000Z', 'Z')
  const [stats, history] = await Promise.all([
    read('/api/v1/explorer/stats'),
    read(`/api/v1/explorer/stats/history?interval=1h&page_size=100&from=${hour(to - 24 * HOUR_MS)}&to=${hour(to)}`),
  ])
  clearTimeout(timer)
  const payload = buildNetworkPulsePayload(stats, history)

  if (cache && cacheKey) {
    const cacheResponse = Response.json(payload, {
      status: 200,
      headers: {
        'cache-control': `public, max-age=${NETWORK_PULSE_CACHE_SECONDS}`,
      },
    })
    const putPromise = cache.put(cacheKey, cacheResponse).catch(() => {})
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(putPromise)
    } else {
      await putPromise
    }
  }

  return payload
}

async function handleNetworkPulse(request, env, url, ctx) {
  if (request.method !== 'GET') {
    const headers = apiHeaders()
    headers.set('allow', 'GET')
    return Response.json({ error: 'Method not allowed.' }, { status: 405, headers })
  }

  if (url.search) {
    return jsonError(404, 'Route unavailable.')
  }

  const payload = await fetchNetworkPulsePayload(env, ctx, {
    timeoutMs: NETWORK_PULSE_TIMEOUT_MS,
  })
  return networkPulseResponse(payload)
}

// The built page and feed carry the posts of the last build. Put the posts that
// are published now in their place, so that search engines, feed readers and
// visitors without scripts see them too. Whatever goes wrong, the built one is
// the answer.
async function handleUpdates(request, env, url) {
  // Asked without the reader's own conditions: "not modified" would be about
  // the built file, and not about the posts.
  const asset = await env.ASSETS.fetch(new Request(request.url))
  const isFeed = url.pathname === UPDATES_FEED_PATH
  if (asset.status !== 200 || (!isFeed && typeof HTMLRewriter !== 'function')) return asset
  try {
    const upstream = citizensOgRequest(env, parseExactHttpsOrigin(env.LOTUS_SITE_ORIGIN ?? DEFAULT_SITE_ORIGIN), request.headers.get('cf-connecting-ip')?.trim() ?? '')
    const reply = await fetch(`${upstream.origin}/api/v1/updates`, {
      headers: upstream.headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(UPDATES_TIMEOUT_MS),
      cf: { cacheEverything: true }, // for as long as the service's own header says
    })
    const updates = reply.ok ? await reply.json() : null
    if (typeof updates?.html !== 'string' || typeof updates.feed !== 'string') return asset
    const headers = new Headers(asset.headers)
    headers.set('cache-control', 'public, max-age=60')
    headers.delete('content-length')
    headers.delete('etag')
    if (isFeed) {
      headers.set('content-type', 'application/rss+xml; charset=utf-8')
      return new Response(updates.feed, { headers })
    }
    return new HTMLRewriter()
      .on('[data-update-posts]', { element(el) { el.setInnerContent(updates.html, { html: true }) } })
      .transform(new Response(asset.body, { headers }))
  } catch {
    return asset
  }
}

async function handleHomepagePulseSsr(request, env, ctx, locale) {
  const asset = await env.ASSETS.fetch(request)
  if (
    asset.status !== 200
    || mediaType(asset.headers.get('content-type')) !== 'text/html'
    || typeof HTMLRewriter !== 'function'
  ) {
    return asset
  }

  try {
    const pulse = await fetchNetworkPulsePayload(env, ctx, {
      timeoutMs: NETWORK_PULSE_SSR_TIMEOUT_MS,
    })
    if (
      pulse.live !== true
      || typeof pulse.height !== 'number'
      || !Number.isSafeInteger(pulse.height)
      || pulse.height < 0
    ) {
      return asset
    }

    const formattedHeight = formatPulseHeight(pulse.height, locale)
    const serializedPulse = serializeJsonForScript(pulse)
    const rewriter = new HTMLRewriter()
      .on('head', {
        element(el) {
          el.append(`<script>window.__LOTUS_PULSE__=${serializedPulse};</script>`, { html: true })
        },
      })
      .on('[data-pulse-status]', {
        element(el) {
          const current = el.getAttribute('class') ?? ''
          const classes = current.split(/\s+/).filter(Boolean)
          if (!classes.includes('is-live')) {
            classes.push('is-live')
            el.setAttribute('class', classes.join(' '))
          }
        },
      })
      .on('[data-pulse-status-text]', {
        element(el) {
          const liveLabel = el.getAttribute('data-live-label')
          if (liveLabel) {
            el.setInnerContent(liveLabel)
          }
        },
      })
      .on('[data-pulse-height]', {
        element(el) {
          const template = el.getAttribute('data-height-template') || '#{height}'
          el.setInnerContent(template.replace('{height}', () => formattedHeight))
        },
      })

    const headers = new Headers(asset.headers)
    headers.set('cache-control', 'public, max-age=15, s-maxage=30')
    headers.delete('content-length')
    headers.delete('etag')

    return rewriter.transform(
      new Response(asset.body, {
        status: asset.status,
        statusText: asset.statusText,
        headers,
      }),
    )
  } catch {
    return asset
  }
}

function extractSessionCookie(cookieHeader) {
  if (!cookieHeader) return null
  const prefix = `${SESSION_COOKIE_NAME}=`
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix) && trimmed.length > prefix.length) {
      return trimmed
    }
  }
  return null
}

function isPasskeyRoute(matched) {
  return /^POST \/api\/auth\/passkey\/(?:login|register)\/(?:begin|finish)$/.test(matched.route)
}
function isVaseAuthRoute(matched) {
  return matched.route === 'POST /api/member/vase-auth/challenge'
    || matched.route === 'GET /api/member/vase-auth/status'
}
function extractVasePollCookie(cookieHeader) {
  if (!cookieHeader) return { value: null }
  const prefix = `${VASE_POLL_COOKIE_NAME}=`
  const matches = cookieHeader.split(';').map(part => part.trim()).filter(part => part.startsWith(prefix))
  if (!matches.length) return { value: null }
  if (matches.length !== 1 || !/^[A-Za-z0-9_-]{32,128}$/.test(matches[0].slice(prefix.length))) return { invalid: true }
  return { value: matches[0] }
}
function isValidVasePollSetCookie(headerValue) {
  const prefix = `${VASE_POLL_COOKIE_NAME}=`
  if (!headerValue.startsWith(prefix)) return false
  if (!/;\s*Secure(?:;|$)/i.test(headerValue)) return false
  if (!/;\s*HttpOnly(?:;|$)/i.test(headerValue)) return false
  if (!/;\s*Path=\/(?:;|$)/i.test(headerValue)) return false
  if (/;\s*Domain\s*=/i.test(headerValue)) return false
  return true
}
function extractPasskeyCookie(cookieHeader) {
  if (!cookieHeader) return { value: null }
  const prefix = PASSKEY_COOKIE_NAME + '='
  const matches = cookieHeader.split(';').map(part => part.trim()).filter(part => part.startsWith(prefix))
  if (!matches.length) return { value: null }
  if (matches.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(matches[0].slice(prefix.length))) return { invalid: true }
  return { value: matches[0] }
}
function isValidPasskeySetCookie(headerValue) {
  const fields = headerValue.split(';').map(part => part.trim())
  const prefix = PASSKEY_COOKIE_NAME + '='
  if (fields.length < 5 || !fields[0].startsWith(prefix) || !/^[A-Za-z0-9_-]{43}$/.test(fields[0].slice(prefix.length))) return false
  const normalized = fields.slice(1).map(field => field.toLowerCase())
  // Only one exact, short-lived, host-only cookie may pass from the authority.
  const required = ['path=/', 'secure', 'httponly', 'samesite=strict', 'max-age=300']
  return normalized.length === required.length && required.every(field => normalized.includes(field))
}

function isValidSessionSetCookie(headerValue) {
  const prefix = `${SESSION_COOKIE_NAME}=`
  if (!headerValue.startsWith(prefix)) return false
  if (!/;\s*Secure(?:;|$)/i.test(headerValue)) return false
  if (!/;\s*HttpOnly(?:;|$)/i.test(headerValue)) return false
  if (!/;\s*Path=\/(?:;|$)/i.test(headerValue)) return false
  if (/;\s*Domain\s*=/i.test(headerValue)) return false
  return true
}

function getSetCookies(headers) {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie()
  }
  if (typeof headers.getAll === 'function') {
    return headers.getAll('Set-Cookie')
  }
  const single = headers.get('set-cookie')
  return single ? [single] : []
}

const CITIZEN_HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$/
const CITIZEN_AT_ROUTE_PATTERN = /^\/citizens\/@([^/]*)\/?$/i
const PAIRING_DIRECT_PATH_PATTERN = /^\/api\/v1\/pair\/[0-9a-f]{32}$/
const PAIRING_SESSION_PATH_PATTERN = /^\/api\/v1\/pair\/sessions\/[0-9a-f]{32}$/
const PAIRING_SESSION_MESSAGES_PATH_PATTERN = /^\/api\/v1\/pair\/sessions\/[0-9a-f]{32}\/messages$/

function isValidPairingPollQuery(url) {
  if (!url.search) return true
  const entries = Array.from(url.searchParams)
  if (entries.length > 2) return false
  let hasAfter = false
  let hasRole = false
  for (const [k, v] of entries) {
    if (k === 'after' && !hasAfter && /^\d{1,6}$/.test(v)) {
      hasAfter = true
    } else if (k === 'role' && !hasRole && (v === 'sender' || v === 'receiver')) {
      hasRole = true
    } else {
      return false
    }
  }
  return true
}

function matchPairingRoute(url, method) {
  const { pathname } = url
  if (pathname === '/api/v1/pair/sessions') {
    if ((method === 'POST' || method === 'OPTIONS') && !url.search) {
      return { kind: 'pairing', route: `${method} ${pathname}` }
    }
    return null
  }
  if (PAIRING_SESSION_PATH_PATTERN.test(pathname)) {
    if ((method === 'DELETE' || method === 'OPTIONS') && !url.search) {
      return { kind: 'pairing', route: `${method} /api/v1/pair/sessions/:sessionId` }
    }
    return null
  }
  if (PAIRING_SESSION_MESSAGES_PATH_PATTERN.test(pathname)) {
    if ((method === 'POST' || method === 'OPTIONS') && !url.search) {
      return { kind: 'pairing', route: `${method} /api/v1/pair/sessions/:sessionId/messages` }
    }
    if (method === 'GET' && isValidPairingPollQuery(url)) {
      return { kind: 'pairing', route: 'GET /api/v1/pair/sessions/:sessionId/messages' }
    }
    return null
  }
  if (PAIRING_DIRECT_PATH_PATTERN.test(pathname)) {
    if ((method === 'POST' || method === 'DELETE' || method === 'OPTIONS') && !url.search) {
      return { kind: 'pairing', route: `${method} /api/v1/pair/:sessionId` }
    }
    if (method === 'GET' && isValidPairingPollQuery(url)) {
      return { kind: 'pairing', route: 'GET /api/v1/pair/:sessionId' }
    }
    return null
  }
  return null
}

const WALLET_NETWORK_ROUTES = new Set([
  'GET /api/member/wallet-address',
  'PUT /api/member/wallet-address',
  'GET /api/member/mining/payouts',
])
const HANDLE_LOOKUP_PATH = '/api/v1/citizens/handles'
const HANDLE_LOOKUP_NAME_PATTERN = /^(?:@|%40)?[A-Za-z0-9][A-Za-z0-9_-]{1,22}[A-Za-z0-9]$/
const HANDLE_LOOKUP_ADDRESS_PATTERN = /^[A-Za-z0-9]{1,8}1[A-Za-z0-9]{50,80}$/
// Where a wallet posts its answer to a Sign in with Vase QR code. The wallet is
// on another device: the app sends no Origin, and Vase in a browser sends its
// own. The answer carries no cookies and signs in only the browser that shows
// the code.
const VASE_VERIFY_PATH = '/api/member/vase-auth/verify'
const WALLET_ORIGIN = 'https://wallet.lotus.net'
const WALLET_CORS_HEADERS = {
  'access-control-allow-origin': WALLET_ORIGIN,
  'access-control-allow-methods': 'POST',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '600',
  vary: 'Origin',
}

function isWalletAnswer(request, url) {
  return url.pathname === VASE_VERIFY_PATH && request.headers.get('origin') === WALLET_ORIGIN
}

const HANDLE_LOOKUP_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-max-age': '600',
  'cross-origin-resource-policy': 'cross-origin',
}

// Public, read-only @handle <-> wallet lookups. Any web origin may read them, so
// they never carry cookies or credentials in either direction.
function matchHandleLookupRoute(url, method) {
  if (method !== 'GET' && method !== 'OPTIONS') return null
  const { pathname } = url
  if (pathname === HANDLE_LOOKUP_PATH) {
    if (method === 'OPTIONS') return url.search ? null : { kind: 'handle-lookup', route: `OPTIONS ${pathname}` }
    const entries = Array.from(url.searchParams)
    if (entries.length !== 1) return null
    const [key, value] = entries[0]
    if (key === 'owner_pkh' && /^[0-9a-fA-F]{64}$/.test(value)) return { kind: 'handle-lookup', route: `GET ${pathname}` }
    if (key === 'address' && HANDLE_LOOKUP_ADDRESS_PATTERN.test(value)) return { kind: 'handle-lookup', route: `GET ${pathname}` }
    return null
  }
  if (pathname.startsWith(`${HANDLE_LOOKUP_PATH}/`) && !url.search) {
    const name = pathname.slice(HANDLE_LOOKUP_PATH.length + 1)
    if (HANDLE_LOOKUP_NAME_PATTERN.test(name)) {
      return { kind: 'handle-lookup', route: `${method} ${HANDLE_LOOKUP_PATH}/:handle` }
    }
  }
  return null
}

function matchAllowedRoute(url, method) {
  const pairing = matchPairingRoute(url, method)
  if (pairing) return pairing

  const handleLookup = matchHandleLookupRoute(url, method)
  if (handleLookup) return handleLookup

  const route = `${method} ${url.pathname}`

  if (route === 'GET /api/citizens/profile') {
    const entries = Array.from(url.searchParams)
    if (entries.length === 0 || entries.length > 2) return null
    let hasHandle = false
    let hasOg = false
    for (const [k, v] of entries) {
      if (k === 'handle' && !hasHandle && CITIZEN_HANDLE_PATTERN.test(v.toLowerCase())) {
        hasHandle = true
      } else if (k === 'og' && !hasOg && v === '1') {
        hasOg = true
      } else {
        return null
      }
    }
    return hasHandle ? { kind: 'browser', route } : null
  }

  if (route === 'GET /api/auth/verify-email') {
    return { kind: 'browser', route }
  }

  // A member has a receiving address and payout history on each Lotus
  // network. The page names the network it is showing; without a name the
  // account service answers for its default network.
  if (WALLET_NETWORK_ROUTES.has(route)) {
    const seen = new Set()
    for (const [key, value] of url.searchParams) {
      if (seen.has(key)) return null
      seen.add(key)
      if (key === 'network' && (value === 'mainnet' || value === 'testnet')) continue
      if (key === 'cursor' && route === 'GET /api/member/mining/payouts' && value.length > 0 && value.length <= 2048) continue
      return null
    }
    return { kind: 'browser', route }
  }

  if (route === 'GET /api/member/vase-auth/status') {
    const entries = Array.from(url.searchParams)
    if (
      entries.length === 1
      && entries[0][0] === 'challengeId'
      && /^[0-9a-f]{32}$/.test(entries[0][1])
    ) {
      return { kind: 'browser', route }
    }
    return null
  }

  if (route === 'GET /api/member/patreon/callback') {
    const entries = Array.from(url.searchParams)
    if (entries.length === 0 || entries.length > 4) return null
    const allowedKeys = new Set(['code', 'state', 'error', 'error_description'])
    for (const [k, v] of entries) {
      if (!allowedKeys.has(k) || v.length === 0 || v.length > 512) return null
    }
    return { kind: 'browser', route }
  }

  if (route === 'GET /api/v1/citizens/genesis/candidates') {
    if (!url.search) return { kind: 'browser', route }
    const entries = Array.from(url.searchParams)
    if (entries.length > 4) return null
    const seen = new Set()
    for (const [k, v] of entries) {
      if (seen.has(k)) return null
      seen.add(k)
      if (k === 'limit' && /^\d{1,3}$/.test(v)) continue
      if (k === 'offset' && /^\d{1,6}$/.test(v)) continue
      if (k === 'sort' && /^(best|worst|recent|oldest|finder_asc|finder_desc)$/.test(v)) continue
      if (k === 'q' && /^[0-9a-fA-F]{1,64}$/.test(v)) continue
      return null
    }
    return { kind: 'browser', route }
  }

  if (url.search) return null

  if (ALLOWED_NO_QUERY_ROUTES.has(route)) {
    return { kind: 'browser', route }
  }

  // The account service accepts a webhook only when its signing secret is set
  // and the signature verifies, so these routes need no switch here.
  if (route === 'POST /api/member/webhooks/resend') {
    return { kind: 'resend-webhook', route }
  }

  if (route === 'POST /api/member/sponsorship/webhook') {
    return { kind: 'stripe-webhook', route }
  }

  return null
}

function buildUpstreamHeaders(request, env, matched, clientIp, siteOrigin) {
  // Construct a fresh allowlisted header map so client-spoofed forwarding headers
  // (X-Lotus-Client-Ip, X-Forwarded-For, Forwarded, X-Real-IP, etc.) are never forwarded.
  const headers = new Headers()
  headers.set(EDGE_SECRET_HEADER, env.LOTUS_CITIZENS_EDGE_SECRET)
  headers.set(CLIENT_IP_HEADER, clientIp)

  if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
    headers.set('CF-Access-Client-Id', env.CF_ACCESS_CLIENT_ID)
    headers.set('CF-Access-Client-Secret', env.CF_ACCESS_CLIENT_SECRET)
  }

  if (matched.kind === 'resend-webhook') {
    headers.set('content-type', request.headers.get('content-type'))
    for (const name of ['svix-id', 'svix-timestamp', 'svix-signature']) {
      const value = request.headers.get(name)
      if (value) headers.set(name, value)
    }
    return headers
  }

  if (matched.kind === 'stripe-webhook') {
    headers.set('content-type', request.headers.get('content-type'))
    const signature = request.headers.get('stripe-signature')
    if (signature) headers.set('stripe-signature', signature)
    return headers
  }

  if (matched.kind === 'handle-lookup') {
    const accept = request.headers.get('accept')
    if (accept) headers.set('accept', accept)
    return headers
  }

  if (matched.kind === 'pairing') {
    for (const name of ['accept', 'origin', 'content-type', 'access-control-request-method', 'access-control-request-headers']) {
      const value = request.headers.get(name)
      if (value) headers.set(name, value)
    }
    return headers
  }

  for (const name of ['accept', 'origin', 'content-type', 'user-agent']) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  // The account service takes an answer without an Origin as another device's.
  if (isWalletAnswer(request, new URL(request.url))) {
    headers.delete('origin')
    return headers
  }
  // Safari may send `Origin: null` on same-origin POSTs; the edge has verified
  // Sec-Fetch-Site: same-origin, so present the canonical site origin upstream.
  if (matched.kind === 'browser' && request.method !== 'GET' && siteOrigin && request.headers.get('origin') === 'null') {
    headers.set('origin', siteOrigin)
  }

  const cookies = [extractSessionCookie(request.headers.get('cookie'))]
  if (isPasskeyRoute(matched)) cookies.push(extractPasskeyCookie(request.headers.get('cookie')).value)
  if (isVaseAuthRoute(matched)) {
    cookies.push(extractVasePollCookie(request.headers.get('cookie')).value)
    const pollHeader = request.headers.get('x-lotus-vase-poll')
    if (pollHeader && /^[A-Za-z0-9_-]{32,128}$/.test(pollHeader.trim())) {
      headers.set('x-lotus-vase-poll', pollHeader.trim())
    }
  }
  const forwarded = cookies.filter(Boolean).join('; ')
  if (forwarded) headers.set('cookie', forwarded)

  const scopeHeader = SCOPE_HEADER_BY_ROUTE.get(matched.route)
  if (scopeHeader) {
    const scopeValue = request.headers.get(scopeHeader)
    if (scopeValue) headers.set(scopeHeader, scopeValue)
  }

  return headers
}

function buildApiResponse(upstream, requestUrl, siteOrigin, matched) {
  const headers = apiHeaders()

  if (upstream.headers.has('location')) {
    let target
    try {
      target = new URL(upstream.headers.get('location'), requestUrl)
    } catch {
      return jsonError(502, 'The account service returned an invalid redirect.')
    }
    if (target.origin !== siteOrigin || target.username || target.password) {
      return jsonError(502, 'The account service returned an invalid redirect.')
    }
    headers.set('location', target.href)
  } else if (upstream.status !== 204) {
    const contentType = upstream.headers.get('content-type')
    const type = mediaType(contentType)
    if (matched.kind === 'resend-webhook') {
      if (upstream.status === 200 && !contentType) {
        // Go's serveResendNewsletterWebhook returns 200 with an empty body and no Content-Type.
      } else if (type === 'text/plain' || type === 'application/json') {
        headers.set('content-type', contentType)
      } else {
        return jsonError(502, 'The account service is temporarily unavailable.')
      }
    } else if (type !== 'application/json') {
      return jsonError(502, 'The account service is temporarily unavailable.')
    } else {
      headers.set('content-type', contentType)
    }
  }

  if (upstream.status === 429) {
    const retryAfter = upstream.headers.get('retry-after') ?? upstream.headers.get('x-retry-after')
    if (/^\d{1,4}$/.test(retryAfter ?? '')) {
      headers.set('retry-after', retryAfter)
    }
  }

  if (matched.kind === 'handle-lookup') {
    for (const [name, value] of Object.entries(HANDLE_LOOKUP_CORS_HEADERS)) headers.set(name, value)
    const cacheControl = upstream.headers.get('cache-control')
    if (/^public, max-age=\d{1,4}$/.test(cacheControl ?? '')) headers.set('cache-control', cacheControl)
  }

  if (matched.kind === 'pairing') {
    for (const name of [
      'access-control-allow-origin',
      'access-control-allow-methods',
      'access-control-allow-headers',
      'access-control-max-age',
      'vary',
    ]) {
      const value = upstream.headers.get(name)
      if (value) headers.set(name, value)
    }
  }

  if (matched.kind === 'browser') {
    for (const cookie of getSetCookies(upstream.headers)) {
      if (
        isValidSessionSetCookie(cookie)
        || (isPasskeyRoute(matched) && isValidPasskeySetCookie(cookie))
        || (isVaseAuthRoute(matched) && isValidVasePollSetCookie(cookie))
      ) {
        headers.append('set-cookie', cookie)
      }
    }
  }

  return new Response(upstream.body, { status: upstream.status, headers })
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/[\r\n\0]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function injectCitizenHandleMeta(html, handle) {
  const safeHandle = escapeHtml(handle)
  if (!safeHandle) return html
  const metaTag = `<meta name="lotus-citizen-handle" content="${safeHandle}">`
  return html.replace(/<\/head>/i, () => `${metaTag}</head>`)
}

export function injectProfileOgTags(html, { title, description, url }) {
  const safeTitle = escapeHtml(title)
  const safeDescription = escapeHtml(description)
  const safeUrl = escapeHtml(url)

  let hasTitle = false
  let out = html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, () => {
    hasTitle = true
    return `<title>${safeTitle}</title>`
  })

  out = out.replace(
    /<meta\s+(?:name=["']robots["']\s+content=["']noindex[^"']*["']|content=["']noindex[^"']*["']\s+name=["']robots["'])\s*\/?>/gi,
    '',
  )

  const tags = [
    ...(hasTitle ? [] : [`<title>${safeTitle}</title>`]),
    '<meta property="og:type" content="profile">',
    `<meta property="og:title" content="${safeTitle}">`,
    `<meta property="og:description" content="${safeDescription}">`,
    `<meta property="og:url" content="${safeUrl}">`,
    '<meta name="twitter:card" content="summary">',
    `<meta name="twitter:title" content="${safeTitle}">`,
    `<meta name="twitter:description" content="${safeDescription}">`,
  ].join('')

  return out.replace(/<\/head>/i, () => `${tags}</head>`)
}

export function injectGuestAttribute(html) {
  return html.replace(/<html\b([^>]*)>/i, (tag, attrs) =>
    /\bdata-citizens-guest(?:\s*=|[\s>]|$)/i.test(attrs)
      ? tag
      : `<html${attrs} data-citizens-guest="">`,
  )
}

export function stripGuestAttribute(html) {
  return html.replace(/<html\b([^>]*)>/i, (_tag, attrs) =>
    `<html${attrs.replace(/\s+data-citizens-guest(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?/gi, '')}>`,
  )
}

function citizensOgRequest(env, siteOrigin, clientIp) {
  const rawOrigin = typeof env.LOTUS_CITIZENS_ORIGIN === 'string'
    ? env.LOTUS_CITIZENS_ORIGIN.trim()
    : ''

  if (!rawOrigin) {
    if (DEFAULT_CITIZENS_ORIGIN === siteOrigin) return null
    const headers = new Headers({ accept: 'application/json' })
    if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
      headers.set('CF-Access-Client-Id', env.CF_ACCESS_CLIENT_ID)
      headers.set('CF-Access-Client-Secret', env.CF_ACCESS_CLIENT_SECRET)
    }
    return { origin: DEFAULT_CITIZENS_ORIGIN, headers }
  }

  const parsedOrigin = parseExactHttpsOrigin(rawOrigin)
  if (!parsedOrigin || parsedOrigin === siteOrigin) {
    return null
  }

  if (parsedOrigin === DEFAULT_CITIZENS_ORIGIN || parsedOrigin === RETIRED_CITIZENS_ORIGIN) {
    const headers = new Headers({ accept: 'application/json' })
    if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
      headers.set('CF-Access-Client-Id', env.CF_ACCESS_CLIENT_ID)
      headers.set('CF-Access-Client-Secret', env.CF_ACCESS_CLIENT_SECRET)
    }
    return { origin: DEFAULT_CITIZENS_ORIGIN, headers }
  }

  const upstream = citizensUpstream(env, siteOrigin)
  if (!upstream) return null

  const headers = new Headers({
    [EDGE_SECRET_HEADER]: upstream.secret,
    [CLIENT_IP_HEADER]: clientIp,
    accept: 'application/json',
  })
  if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
    headers.set('CF-Access-Client-Id', env.CF_ACCESS_CLIENT_ID)
    headers.set('CF-Access-Client-Secret', env.CF_ACCESS_CLIENT_SECRET)
  }
  return { origin: upstream.origin, headers }
}

async function handleCitizensPage(request, env, url) {
  const atRouteMatch = url.pathname.match(CITIZEN_AT_ROUTE_PATTERN)
  if (atRouteMatch && (request.method === 'GET' || request.method === 'HEAD')) {
    const profileUrl = new URL('/citizens/profile/', url.origin)
    const asset = await env.ASSETS.fetch(new Request(profileUrl, request))

    const headers = new Headers(asset.headers)
    headers.set('cache-control', 'no-store')
    headers.delete('content-length')
    headers.delete('etag')

    if (request.method === 'HEAD') {
      return new Response(null, { status: asset.status, headers })
    }

    if (asset.status !== 200 || mediaType(asset.headers.get('content-type')) !== 'text/html') {
      return asset
    }

    let rawSegment = atRouteMatch[1] ?? ''
    try {
      rawSegment = decodeURIComponent(rawSegment)
    } catch {
      // Keep raw segment if percent-encoding is malformed.
    }
    const normalizedHandle = rawSegment.trim().replace(/^@/, '').toLowerCase()
    const isValidHandle = CITIZEN_HANDLE_PATTERN.test(normalizedHandle)

    const siteOrigin = parseExactHttpsOrigin(env.LOTUS_SITE_ORIGIN ?? DEFAULT_SITE_ORIGIN)
    const clientIp = request.headers.get('cf-connecting-ip')?.trim() ?? ''
    const ogTarget = isValidHandle && siteOrigin ? citizensOgRequest(env, siteOrigin, clientIp) : null

    if (isValidHandle && ogTarget && url.origin === siteOrigin) {
      try {
        const ogUrl = new URL('/api/citizens/profile', ogTarget.origin)
        ogUrl.searchParams.set('handle', normalizedHandle)
        ogUrl.searchParams.set('og', '1')

        const res = await fetch(ogUrl, {
          method: 'GET',
          headers: ogTarget.headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(1500),
        })

        if (res.ok && mediaType(res.headers.get('content-type')) === 'application/json') {
          const data = await res.json()
          if (data && typeof data === 'object') {
            const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : ''
            const bio = typeof data.bio === 'string' ? data.bio.trim() : ''
            const city = typeof data.city === 'string' ? data.city.trim() : ''
            const canonicalHandle = typeof data.handle === 'string' && CITIZEN_HANDLE_PATTERN.test(data.handle.toLowerCase())
              ? data.handle.toLowerCase()
              : normalizedHandle
            const title = `${displayName || `@${canonicalHandle}`} · Lotusia Citizen`
            const description = bio || (city ? `Lotusia Citizen in ${city}` : 'Lotusia Citizen card & links on lotus.net')
            const canonicalUrl = `${siteOrigin}/citizens/@${canonicalHandle}`
            const html = await asset.text()
            const withHandleMeta = injectCitizenHandleMeta(html, canonicalHandle)
            const rewritten = injectProfileOgTags(withHandleMeta, { title, description, url: canonicalUrl })
            return new Response(rewritten, { status: asset.status, headers })
          }
        }
      } catch {
        // Fail open cleanly to the static profile shell with cache-control: no-store.
      }
    }

    const html = await asset.text()
    const rewritten = injectCitizenHandleMeta(html, normalizedHandle)
    return new Response(rewritten, { status: asset.status, headers })
  }
  const asset = await env.ASSETS.fetch(request)
  if (!citizensUpstream(env, parseExactHttpsOrigin(env.LOTUS_SITE_ORIGIN ?? DEFAULT_SITE_ORIGIN))) {
    return asset
  }
  if (
    (url.pathname !== '/citizens' && url.pathname !== '/citizens/')
    || (request.method !== 'GET' && request.method !== 'HEAD')
    || asset.status !== 200
    || mediaType(asset.headers.get('content-type')) !== 'text/html'
  ) {
    return asset
  }

  const hasSession = extractSessionCookie(request.headers.get('cookie')) !== null
  const headers = new Headers(asset.headers)
  headers.set('cache-control', 'private, no-store')
  const existingVary = headers.get('vary')
  if (!existingVary) {
    headers.set('vary', 'Cookie')
  } else if (!existingVary.split(',').some(value => value.trim().toLowerCase() === 'cookie')) {
    headers.set('vary', `${existingVary}, Cookie`)
  }
  headers.delete('content-length')
  headers.delete('etag')

  if (request.method === 'HEAD') {
    return new Response(null, { status: asset.status, headers })
  }

  const html = await asset.text()
  const rewritten = hasSession ? stripGuestAttribute(html) : injectGuestAttribute(html)
  return new Response(rewritten, { status: asset.status, headers })
}

function handleSamplesGamesRedirect(env, url) {
  const samplesOrigin = parseExactHttpsOrigin(env.LOTUS_SAMPLES_ORIGIN ?? DEFAULT_SAMPLES_ORIGIN)
  if (!samplesOrigin) {
    return jsonError(503, 'Lotus Games Parlor is temporarily unavailable.')
  }
  const target = new URL(samplesOrigin)
  target.pathname = url.pathname.replace(/^\/samples(?=\/games(?:\/|$))/, '') || '/games/'
  target.search = url.search
  return Response.redirect(target.toString(), 302)
}

export default {
  async fetch(request, env = {}, ctx = null) {
    const url = new URL(request.url)
    if (!isWalletAnswer(request, url)) return handleRequest(request, env, ctx, url)
    const reply = request.method === 'OPTIONS'
      ? new Response(null, { status: 204, headers: apiHeaders() })
      : await handleRequest(request, env, ctx, url)
    for (const [name, value] of Object.entries(WALLET_CORS_HEADERS)) reply.headers.set(name, value)
    return reply
  },
}

async function handleRequest(request, env, ctx, url) {
  if (url.pathname === '/samples/games' || url.pathname.startsWith('/samples/games/')) {
    return handleSamplesGamesRedirect(env, url)
  }

  if (url.pathname === '/citizens' || url.pathname.startsWith('/citizens/')) {
    return handleCitizensPage(request, env, url)
  }

  if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) {
    const homepageLocale = matchHomepageLocale(url.pathname)
    if (homepageLocale && request.method === 'GET') {
      return handleHomepagePulseSsr(request, env, ctx, homepageLocale)
    }
    const section = url.pathname.match(/^(?:\/([a-z]{2}))?\/updates\/$/)
    if (request.method === 'GET' && (url.pathname === UPDATES_FEED_PATH || (section && (!section[1] || SUPPORTED_HOMEPAGE_LOCALES.has(section[1]))))) {
      return handleUpdates(request, env, url)
    }
    return env.ASSETS.fetch(request)
  }

  const siteOrigin = parseExactHttpsOrigin(env.LOTUS_SITE_ORIGIN ?? DEFAULT_SITE_ORIGIN)
  if (!siteOrigin || url.origin !== siteOrigin) {
    return jsonError(404, 'Account route unavailable.')
  }

  if (url.pathname === '/api/network-pulse') {
    return handleNetworkPulse(request, env, url, ctx)
  }

  const matched = matchAllowedRoute(url, request.method, env)
  if (!matched) {
    return jsonError(404, 'Account route unavailable.')
  }

  if (matched.kind === 'handle-lookup' && request.method === 'OPTIONS') {
    const headers = apiHeaders()
    for (const [name, value] of Object.entries(HANDLE_LOOKUP_CORS_HEADERS)) headers.set(name, value)
    headers.set('cache-control', 'public, max-age=600')
    return new Response(null, { status: 204, headers })
  }

  const upstream = citizensUpstream(env, siteOrigin)
  if (!upstream) {
    return jsonError(503, 'The account service is temporarily unavailable.')
  }

  if (matched.kind === 'browser') {
    if (isPasskeyRoute(matched) && extractPasskeyCookie(request.headers.get('cookie')).invalid) return jsonError(403, 'Invalid passkey ceremony cookie.')
    if (isVaseAuthRoute(matched) && extractVasePollCookie(request.headers.get('cookie')).invalid) return jsonError(403, 'Invalid Vase poll cookie.')
    const origin = request.headers.get('origin')
    if (request.method !== 'GET') {
      const allowNativeCrossDevice = url.pathname === VASE_VERIFY_PATH && (origin === null || origin === WALLET_ORIGIN)
      const safariSameOrigin = (origin === null || origin === 'null') && request.headers.get('sec-fetch-site') === 'same-origin'
      if ((!allowNativeCrossDevice && origin !== siteOrigin && !safariSameOrigin) || mediaType(request.headers.get('content-type')) !== 'application/json') {
        return jsonError(403, 'Use lotus.net to make this change.')
      }
    } else if (origin !== null && origin !== siteOrigin) {
      return jsonError(403, 'Use lotus.net to make this change.')
    }
  } else if (matched.kind === 'resend-webhook') {
    if (
      mediaType(request.headers.get('content-type')) !== 'application/json'
      || !request.headers.get('svix-id')
      || !request.headers.get('svix-timestamp')
      || !request.headers.get('svix-signature')
    ) {
      return jsonError(400, 'An authenticated Resend webhook event is required.')
    }
  } else if (matched.kind === 'stripe-webhook') {
    const signature = request.headers.get('stripe-signature')
    if (
      !signature
      || signature.length > 2048
      || mediaType(request.headers.get('content-type')) !== 'application/json'
    ) {
      return jsonError(400, 'An authenticated Stripe webhook event is required.')
    }
  } else if (matched.kind === 'pairing') {
    if (
      request.method === 'POST'
      && url.pathname !== '/api/v1/pair/sessions'
      && mediaType(request.headers.get('content-type')) !== 'application/json'
    ) {
      return jsonError(400, 'Pairing envelopes must use application/json.')
    }
  }

  const clientIp = request.headers.get('cf-connecting-ip')?.trim() ?? ''

  const target = new URL(upstream.origin)
  target.pathname = url.pathname
  target.search = url.search

  try {
    const response = await fetch(target, {
      method: request.method,
      headers: buildUpstreamHeaders(request, env, matched, clientIp, siteOrigin),
      redirect: 'manual',
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    })
    return buildApiResponse(response, url, siteOrigin, matched)
  } catch {
    return jsonError(502, 'The account service is temporarily unavailable.')
  }
}
