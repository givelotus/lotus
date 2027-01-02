import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import worker, { matchHomepageLocale, serializeJsonForScript } from './member-edge.mjs'

const VALID_SECRET = 'A'.repeat(43)
const SITE_ORIGIN = 'https://lotus.net'
const DIRECT_CITIZENS_ORIGIN = 'https://citizens.lotus.net'
const CITIZENS_ORIGIN = 'https://citizens-upstream.lotus.net'

function configuredEnv(overrides = {}) {
  return {
    LOTUS_CITIZENS_ORIGIN: CITIZENS_ORIGIN,
    LOTUS_CITIZENS_EDGE_SECRET: VALID_SECRET,
    ASSETS: {
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === '/citizens/manifest.webmanifest') {
          return new Response('{"name":"Lotusia Citizens"}', {
            status: 200,
            headers: { 'content-type': 'application/manifest+json' },
          })
        }
        return new Response('<!DOCTYPE html><html lang="en"><head></head><body>Citizens</body></html>', {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'public, max-age=300',
          },
        })
      },
    },
    ...overrides,
  }
}

async function withMockFetch(handler, fn) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = handler
  try {
    return await fn()
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('_routes.json only intercepts homepages, the updates page and feed, /api/network-pulse, the Vase sign-in answer, /citizens/@*, and /samples/games routes', async () => {
  const routes = JSON.parse(await readFile(new URL('./_routes.json', import.meta.url), 'utf8'))
  const locales = ['en', 'es', 'vi', 'th', 'tl', 'zh', 'ja', 'ko', 'id', 'pt', 'ru', 'fr', 'de', 'hi']
  assert.equal(routes.version, 1)
  assert.deepEqual(routes.include, [
    '/',
    ...locales.flatMap(code => [`/${code}`, `/${code}/`]),
    '/updates/',
    '/updates/feed.xml',
    ...locales.map(code => `/${code}/updates/`),
    '/api/network-pulse',
    '/api/member/vase-auth/verify',
    '/citizens/@*',
    '/samples/games',
    '/samples/games/*',
  ])
  assert.deepEqual(routes.exclude, [])
})

test('without a Citizens origin and edge secret, /api/member returns 503 no-store and /citizens/ passes to ASSETS', async () => {
  let upstreamCalled = false
  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json({ ok: true })
  }, async () => {
    const unconfiguredVariants = [
      configuredEnv({ LOTUS_CITIZENS_ORIGIN: undefined }),
      configuredEnv({ LOTUS_CITIZENS_ORIGIN: SITE_ORIGIN }),
      configuredEnv({ LOTUS_CITIZENS_EDGE_SECRET: undefined }),
      configuredEnv({ LOTUS_CITIZENS_EDGE_SECRET: 'too-short' }),
    ]

    for (const env of unconfiguredVariants) {
      const apiRes = await worker.fetch(
        new Request(`${SITE_ORIGIN}/api/member`, {
          headers: { 'cf-connecting-ip': '203.0.113.10' },
        }),
        env,
      )
      assert.equal(apiRes.status, 503)
      assert.equal(apiRes.headers.get('cache-control'), 'no-store')
      assert.equal(apiRes.headers.get('content-type')?.split(';', 1)[0], 'application/json')
      const body = await apiRes.json()
      assert.equal(typeof body.error, 'string')
    }

    for (const env of unconfiguredVariants) {
      const pageRes = await worker.fetch(new Request(`${SITE_ORIGIN}/citizens/`), env)
      assert.equal(pageRes.status, 200)
      const html = await pageRes.text()
      assert.equal(html.includes('data-citizens-guest'), false)
      assert.equal(pageRes.headers.get('cache-control'), 'public, max-age=300')
    }

    for (const env of unconfiguredVariants.slice(1)) {
      const profileRes = await worker.fetch(
        new Request(`${SITE_ORIGIN}/citizens/@alice`, { headers: { 'cf-connecting-ip': '203.0.113.10' } }),
        env,
      )
      assert.equal(profileRes.status, 200)
      const profileHtml = await profileRes.text()
      assert.equal(profileHtml.includes('og:title'), false)
      assert.equal(profileHtml.includes('<meta name="lotus-citizen-handle" content="alice">'), true)
    }
    assert.equal(upstreamCalled, false)
  })
})

test('enabled mode strips spoofed IP headers, injects edge secret, enforces no-store, and preserves Set-Cookie verbatim', async () => {
  let capturedUrl = null
  let capturedInit = null
  const sessionSetCookie = '__Host-lotus.citizens_session=tok_123456; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800'

  await withMockFetch(async (url, init) => {
    capturedUrl = String(url)
    capturedInit = init
    const headers = new Headers({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    })
    headers.append('set-cookie', sessionSetCookie)
    headers.append('set-cookie', 'evil_cookie=1; Path=/; Secure; HttpOnly')
    headers.append('set-cookie', '__Host-lotus.citizens_session=bad; Domain=lotus.net; Path=/; Secure; HttpOnly')
    return new Response(JSON.stringify({ email: 'citizen@example.test' }), { status: 200, headers })
  }, async () => {
    const req = new Request(`${SITE_ORIGIN}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: {
        origin: SITE_ORIGIN,
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.42',
        'x-lotus-client-ip': '127.0.0.1',
        'x-forwarded-for': '10.0.0.1, 10.0.0.2',
        'x-real-ip': '10.0.0.9',
        cookie: 'other=abc; __Host-lotus.citizens_session=existing_tok; tracker=xyz',
      },
      body: JSON.stringify({ email: 'citizen@example.test', password: 'a-valid-test-password' }),
    })

    const res = await worker.fetch(req, configuredEnv({
      CF_ACCESS_CLIENT_ID: 'access-id-123',
      CF_ACCESS_CLIENT_SECRET: 'access-secret-456',
    }))

    assert.equal(capturedUrl, `${CITIZENS_ORIGIN}/api/auth/sign-in/email`)
    assert.equal(capturedInit.method, 'POST')
    assert.equal(capturedInit.redirect, 'manual')

    const forwarded = capturedInit.headers
    assert.equal(forwarded.get('x-lotus-client-ip'), '198.51.100.42')
    assert.equal(forwarded.get('x-forwarded-for'), null)
    assert.equal(forwarded.get('x-real-ip'), null)
    assert.equal(forwarded.get('x-lotus-citizens-edge'), VALID_SECRET)
    assert.equal(forwarded.get('cf-access-client-id'), 'access-id-123')
    assert.equal(forwarded.get('cf-access-client-secret'), 'access-secret-456')
    assert.equal(forwarded.get('cookie'), '__Host-lotus.citizens_session=existing_tok')

    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.deepEqual(res.headers.getSetCookie(), [sessionSetCookie])
    assert.deepEqual(await res.json(), { email: 'citizen@example.test' })
  })
})

test('blocks unapproved /api/* paths and non-production origins with 404 no-store', async () => {
  let upstreamCalled = false
  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json({ ok: true })
  }, async () => {
    const blockedRequests = [
      new Request(`${SITE_ORIGIN}/api/admin`, { headers: { 'cf-connecting-ip': '203.0.113.10' } }),
      new Request(`${SITE_ORIGIN}/api/admin/users`, { method: 'POST', headers: { origin: SITE_ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' } }),
      new Request(`${SITE_ORIGIN}/api/healthz`, { headers: { 'cf-connecting-ip': '203.0.113.10' } }),
      new Request(`${SITE_ORIGIN}/api/member?debug=1`, { headers: { 'cf-connecting-ip': '203.0.113.10' } }),
      new Request(`${SITE_ORIGIN}/api/member`, { method: 'DELETE', headers: { origin: SITE_ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' } }),
      new Request('https://preview.lotus-net.pages.dev/api/member', { headers: { 'cf-connecting-ip': '203.0.113.10' } }),
    ]

    for (const req of blockedRequests) {
      const res = await worker.fetch(req, configuredEnv())
      assert.equal(res.status, 404, `expected 404 for ${req.method} ${req.url}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
    assert.equal(upstreamCalled, false)
  })
})

test('enforces Origin and Content-Type on mutations and never forwards a client-supplied visitor address', async () => {
  let upstreamCalls = 0
  let capturedInit = null
  await withMockFetch(async (_url, init) => {
    upstreamCalls += 1
    capturedInit = init
    return Response.json({ error: 'Use the member site to make this change.' }, { status: 403 })
  }, async () => {
    const badOrigin = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/auth/sign-out`, {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.10',
        },
        body: '{}',
      }),
      configuredEnv(),
    )
    assert.equal(badOrigin.status, 403)
    assert.equal(badOrigin.headers.get('cache-control'), 'no-store')

    const badContentType = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/auth/sign-out`, {
        method: 'POST',
        headers: {
          origin: SITE_ORIGIN,
          'content-type': 'text/plain',
          'cf-connecting-ip': '203.0.113.10',
        },
        body: '{}',
      }),
      configuredEnv(),
    )
    assert.equal(badContentType.status, 403)
    assert.equal(badContentType.headers.get('cache-control'), 'no-store')
    assert.equal(upstreamCalls, 0)

    // Cloudflare sets CF-Connecting-IP on every request. The account service
    // parses the visitor address itself and refuses a request without one.
    const missingIp = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member`, {
        headers: { 'x-lotus-client-ip': '203.0.113.10' },
      }),
      configuredEnv(),
    )
    assert.equal(missingIp.status, 403)
    assert.equal(missingIp.headers.get('cache-control'), 'no-store')
    assert.equal(upstreamCalls, 1)
    assert.equal(capturedInit.headers.get('x-lotus-client-ip'), '')
  })
})

test('keeps the retired hosted mining endpoint off the Citizens upstream', async () => {
  await withMockFetch(async () => assert.fail('retired route reached Citizens'), async () => {
    for (const method of ['GET', 'POST']) {
      const response = await worker.fetch(new Request(`${SITE_ORIGIN}/api/member/mining/pool`, { method }), configuredEnv())
      assert.equal(response.status, 404)
    }
  })
})

test('supports approved mining payouts cursor, scope headers, and IPv6 client IP', async () => {
  let capturedHeaders = null
  let capturedUrl = null

  await withMockFetch(async (url, init) => {
    capturedUrl = String(url)
    capturedHeaders = init.headers
    return Response.json({ items: [] })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member/mining/payouts?cursor=next_page_1`, {
        headers: {
          'cf-connecting-ip': '2001:db8::1',
          'x-lotus-mining-session': 'M'.repeat(43),
          'x-lotus-updates-session': 'U'.repeat(43),
        },
      }),
      configuredEnv(),
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(capturedUrl, `${CITIZENS_ORIGIN}/api/member/mining/payouts?cursor=next_page_1`)
    assert.equal(capturedHeaders.get('x-lotus-client-ip'), '2001:db8::1')
    assert.equal(capturedHeaders.get('x-lotus-mining-session'), 'M'.repeat(43))
    assert.equal(capturedHeaders.get('x-lotus-updates-session'), null)
    assert.equal(capturedHeaders.get('cf-access-client-id'), null)
    assert.equal(capturedHeaders.get('cf-access-client-secret'), null)
  })
})

test('passes the named Lotus network to the wallet address and payout routes, and nothing else', async () => {
  const reached = []
  await withMockFetch(async (url, init) => {
    reached.push(`${init.method} ${String(url).slice(CITIZENS_ORIGIN.length)}`)
    return Response.json({})
  }, async () => {
    const send = (method, path) => worker.fetch(new Request(`${SITE_ORIGIN}${path}`, {
      method,
      headers: { 'cf-connecting-ip': '203.0.113.10', origin: SITE_ORIGIN, 'content-type': 'application/json' },
      body: method === 'PUT' ? '{"address":null,"scope":"s"}' : undefined,
    }), configuredEnv())
    const allowed = [
      ['GET', '/api/member/wallet-address'],
      ['GET', '/api/member/wallet-address?network=mainnet'],
      ['GET', '/api/member/wallet-address?network=testnet'],
      ['PUT', '/api/member/wallet-address?network=mainnet'],
      ['GET', '/api/member/mining/payouts?network=testnet'],
      ['GET', '/api/member/mining/payouts?network=mainnet&cursor=next_page_1'],
    ]
    for (const [method, path] of allowed) {
      assert.equal((await send(method, path)).status, 200, `${method} ${path}`)
    }
    assert.deepEqual(reached, allowed.map(([method, path]) => `${method} ${path}`))
    for (const [method, path] of [
      ['GET', '/api/member/wallet-address?network=regtest'],
      ['GET', '/api/member/wallet-address?network='],
      ['GET', '/api/member/wallet-address?network=mainnet&network=testnet'],
      ['GET', '/api/member/wallet-address?cursor=next_page_1'],
      ['PUT', '/api/member/wallet-address?network=mainnet&extra=1'],
      ['GET', '/api/member/mining/payouts?network=mainnet&cursor='],
      ['GET', '/api/member/mining/payouts?cursor=a&cursor=b'],
      ['GET', '/api/member/test-funds?network=testnet'],
    ]) {
      assert.equal((await send(method, path)).status, 404, `${method} ${path}`)
    }
    assert.equal(reached.length, allowed.length)
  })
})

test('rejects non-JSON upstream responses and cross-origin redirects with 502 no-store', async () => {
  await withMockFetch(async () => {
    return new Response('<html>Cloudflare Access Login</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member`, {
        headers: { 'cf-connecting-ip': '203.0.113.10' },
      }),
      configuredEnv(),
    )
    assert.equal(res.status, 502)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  })

  await withMockFetch(async () => {
    return new Response(null, {
      status: 302,
      headers: { location: 'https://evil.example/phish' },
    })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/auth/verify-email?token=abc`, {
        headers: { 'cf-connecting-ip': '203.0.113.10' },
      }),
      configuredEnv(),
    )
    assert.equal(res.status, 502)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  })

  await withMockFetch(async () => {
    return new Response(null, {
      status: 302,
      headers: { location: `${SITE_ORIGIN}/citizens/?verified=1` },
    })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/auth/verify-email?token=abc`, {
        headers: { 'cf-connecting-ip': '203.0.113.10' },
      }),
      configuredEnv(),
    )
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), `${SITE_ORIGIN}/citizens/?verified=1`)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  })
})

test('anonymous /citizens/ HTML gets data-citizens-guest=""; authenticated /citizens/ does not', async () => {
  const env = configuredEnv()

  const anonRes = await worker.fetch(new Request(`${SITE_ORIGIN}/citizens/`), env)
  assert.equal(anonRes.status, 200)
  assert.equal(anonRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(anonRes.headers.get('vary'), 'Cookie')
  const anonHtml = await anonRes.text()
  assert.match(anonHtml, /<html lang="en" data-citizens-guest="">/)

  const authedRes = await worker.fetch(
    new Request(`${SITE_ORIGIN}/citizens/`, {
      headers: { cookie: '__Host-lotus.citizens_session=valid_session_token' },
    }),
    env,
  )
  assert.equal(authedRes.status, 200)
  assert.equal(authedRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(authedRes.headers.get('vary'), 'Cookie')
  const authedHtml = await authedRes.text()
  assert.equal(authedHtml.includes('data-citizens-guest'), false)
  assert.match(authedHtml, /<html lang="en">/)

  const manifestRes = await worker.fetch(
    new Request(`${SITE_ORIGIN}/citizens/manifest.webmanifest`),
    env,
  )
  assert.equal(manifestRes.status, 200)
  assert.equal(manifestRes.headers.get('content-type'), 'application/manifest+json')
})

test('Resend webhook route forwards Svix headers, and accepts empty 200 and text/plain errors', async () => {
  const env = configuredEnv()

  const missingHeadersRes = await worker.fetch(
    new Request(`${SITE_ORIGIN}/api/member/webhooks/resend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.20',
      },
      body: '{"type":"contact.updated"}',
    }),
    env,
  )
  assert.equal(missingHeadersRes.status, 400)
  assert.equal(missingHeadersRes.headers.get('cache-control'), 'no-store')

  let capturedHeaders = null
  await withMockFetch(async (_url, init) => {
    capturedHeaders = init.headers
    return new Response(null, { status: 200 })
  }, async () => {
    const okRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member/webhooks/resend`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.20',
          'svix-id': 'msg_123',
          'svix-timestamp': '1700000000',
          'svix-signature': 'v1,abc',
          cookie: '__Host-lotus.citizens_session=should_not_forward',
        },
        body: '{"type":"contact.updated"}',
      }),
      env,
    )
    assert.equal(okRes.status, 200)
    assert.equal(okRes.headers.get('cache-control'), 'no-store')
    assert.equal(await okRes.text(), '')
    assert.equal(capturedHeaders.get('svix-id'), 'msg_123')
    assert.equal(capturedHeaders.get('svix-timestamp'), '1700000000')
    assert.equal(capturedHeaders.get('svix-signature'), 'v1,abc')
    assert.equal(capturedHeaders.get('x-lotus-citizens-edge'), VALID_SECRET)
    assert.equal(capturedHeaders.get('x-lotus-client-ip'), '203.0.113.20')
    assert.equal(capturedHeaders.get('cookie'), null)
  })

  await withMockFetch(async () => {
    return new Response('Invalid webhook\n', {
      status: 400,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }, async () => {
    const errRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member/webhooks/resend`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.20',
          'svix-id': 'msg_123',
          'svix-timestamp': '1700000000',
          'svix-signature': 'v1,bad',
        },
        body: '{}',
      }),
      env,
    )
    assert.equal(errRes.status, 400)
    assert.equal(errRes.headers.get('cache-control'), 'no-store')
    assert.equal(errRes.headers.get('content-type'), 'text/plain; charset=utf-8')
    assert.equal(await errRes.text(), 'Invalid webhook\n')
  })

  await withMockFetch(async () => {
    return new Response('<html>Access Denied</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })
  }, async () => {
    const htmlRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member/webhooks/resend`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.20',
          'svix-id': 'msg_123',
          'svix-timestamp': '1700000000',
          'svix-signature': 'v1,abc',
        },
        body: '{}',
      }),
      env,
    )
    assert.equal(htmlRes.status, 502)
    assert.equal(htmlRes.headers.get('cache-control'), 'no-store')
  })
})

test('Sponsorship Stripe webhook route forwards Stripe-Signature, and returns JSON no-store', async () => {
  const env = configuredEnv()

  const missingSigRes = await worker.fetch(
    new Request(`${SITE_ORIGIN}/api/member/sponsorship/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.21',
      },
      body: '{"id":"evt_1"}',
    }),
    env,
  )
  assert.equal(missingSigRes.status, 400)
  assert.equal(missingSigRes.headers.get('cache-control'), 'no-store')

  let capturedHeaders = null
  await withMockFetch(async (_url, init) => {
    capturedHeaders = init.headers
    return Response.json({ received: true })
  }, async () => {
    const okRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member/sponsorship/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.21',
          'stripe-signature': 't=1700000000,v1=sig',
          cookie: '__Host-lotus.citizens_session=should_not_forward',
        },
        body: '{"id":"evt_1"}',
      }),
      env,
    )
    assert.equal(okRes.status, 200)
    assert.equal(okRes.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await okRes.json(), { received: true })
    assert.equal(capturedHeaders.get('stripe-signature'), 't=1700000000,v1=sig')
    assert.equal(capturedHeaders.get('x-lotus-citizens-edge'), VALID_SECRET)
    assert.equal(capturedHeaders.get('x-lotus-client-ip'), '203.0.113.21')
    assert.equal(capturedHeaders.get('cookie'), null)
  })
})

test('shared account routes stay exact-method, exact-origin, no-query JSON boundaries', async () => {
  const routes = [
    ['GET', 'account'], ['GET', 'sessions'], ['POST', 'sessions/revoke'],
    ['POST', 'opaque/login/start'], ['POST', 'opaque/login/finish'],
    ['POST', 'opaque/register/start'], ['POST', 'opaque/register/finish'], ['POST', 'opaque/register/cancel'],
    ['POST', 'passkey/register/begin'], ['POST', 'passkey/register/finish'],
    ['POST', 'passkey/login/begin'], ['POST', 'passkey/login/finish'],
    ['GET', 'passkey/list'], ['POST', 'passkey/remove'],
    ['POST', 'email-change/start'], ['POST', 'email-change/finish'], ['POST', 'vase-assertion'],
  ]
  let calls = 0
  await withMockFetch(async (url, init) => {
    calls++
    assert.equal(init.headers.get('origin'), SITE_ORIGIN)
    assert.equal(init.headers.get('cookie'), '__Host-lotus.citizens_session=fixture')
    assert.equal(init.headers.get('x-lotus-citizens-edge'), VALID_SECRET)
    return Response.json({ ok: true })
  }, async () => {
    for (const [method, path] of routes) {
      const target = SITE_ORIGIN + '/api/auth/' + path
      const input = (url, verb, origin = SITE_ORIGIN) => new Request(url, {
        method: verb,
        headers: {
          'origin': origin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10',
          'cookie': '__Host-lotus.citizens_session=fixture; irrelevant=secret',
        },
        ...(verb === 'POST' ? {body: '{}'} : {}),
      })
      const ok = await worker.fetch(input(target, method), configuredEnv())
      assert.equal(ok.status, 200)
      assert.equal(ok.headers.get('cache-control'), 'no-store')
      assert.equal((await worker.fetch(input(target + '?leak=1', method), configuredEnv())).status, 404)
      assert.equal((await worker.fetch(input(target, method === 'GET' ? 'POST' : 'GET'), configuredEnv())).status, 404)
      assert.equal((await worker.fetch(input(target, method, 'https://unrelated.example.test'), configuredEnv())).status, 403)
    }
  })
  assert.equal(calls, routes.length)
})

test('passkey ceremony cookies are host-only strict capabilities forwarded only for begin/finish', async () => {
  const ceremony = '__Host-lotus.passkey_ceremony=' + 'C'.repeat(43)
  const session = '__Host-lotus.citizens_session=fixture'
  const validCookie = ceremony + '; Path=/; Max-Age=300; HttpOnly; Secure; SameSite=Strict'
  let seen = []
  await withMockFetch(async (url, init) => {
    seen.push(init.headers.get('cookie'))
    const headers = new Headers({'content-type':'application/json'})
    for (const cookie of [
      validCookie,
      validCookie + '; Domain=lotus.net',
      validCookie.replace('SameSite=Strict', 'SameSite=Lax'),
      validCookie.replace('; Secure', ''),
      validCookie.replace('Max-Age=300', 'Max-Age=99999'),
      'unrelated_cookie=1; Secure; HttpOnly; Path=/; SameSite=Strict',
    ]) headers.append('set-cookie', cookie)
    return new Response('{}', { headers })
  }, async () => {
    const request = (path, cookie = session + '; ' + ceremony + '; untrusted=abc') => new Request(SITE_ORIGIN + path, {
      method: 'POST', body: '{}', headers: {'origin': SITE_ORIGIN, 'content-type':'application/json','cf-connecting-ip':'203.0.113.10',cookie},
    })
    for (const path of ['/api/auth/passkey/login/begin', '/api/auth/passkey/login/finish', '/api/auth/passkey/register/begin', '/api/auth/passkey/register/finish']) {
      const response = await worker.fetch(request(path), configuredEnv())
      assert.equal(response.status, 200)
      assert.deepEqual(response.headers.getSetCookie(), [validCookie])
      assert.equal(seen.at(-1), session + '; ' + ceremony)
    }
    const unrelated = await worker.fetch(request('/api/auth/opaque/login/start'), configuredEnv())
    assert.equal(unrelated.status, 200)
    assert.deepEqual(unrelated.headers.getSetCookie(), [])
    assert.equal(seen.at(-1), session)
    assert.equal((await worker.fetch(request('/api/auth/passkey/login/finish', ceremony + '; ' + ceremony), configuredEnv())).status, 403)
    assert.equal((await worker.fetch(request('/api/auth/passkey/login/finish', '__Host-lotus.passkey_ceremony=wrong'), configuredEnv())).status, 403)
    assert.equal(seen.length, 5)
  })
})

test('forwards /api/member/patreon/callback with OAuth params and rejects unknown params', async () => {
  const env = configuredEnv()
  await withMockFetch(async () => new Response(null, {
    status: 303,
    headers: { location: 'https://lotus.net/citizens/?patreon=linked#membership' },
  }), async () => {
    const okRes = await worker.fetch(
      new Request('https://lotus.net/api/member/patreon/callback?code=abc123&state=xyz789', {
        headers: {
          cookie: '__Host-lotus.citizens_session=tok',
          'cf-connecting-ip': '203.0.113.22',
        },
      }),
      env,
    )
    assert.equal(okRes.status, 303)
    assert.equal(okRes.headers.get('location'), 'https://lotus.net/citizens/?patreon=linked#membership')

    const badRes = await worker.fetch(
      new Request('https://lotus.net/api/member/patreon/callback?foo=bar'),
      env,
    )
    assert.equal(badRes.status, 404)
  })
})

test('rewrites /citizens/@handle to /citizens/profile/ and forwards valid /api/citizens/profile lookups', async () => {
  let assetPath = null
  const env = configuredEnv({
    ASSETS: {
      async fetch(req) {
        assetPath = new URL(req.url).pathname
        return new Response('<html><body>profile</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      },
    },
  })

  await withMockFetch(async () => {
    throw new Error('account service unreachable')
  }, async () => {
    const pageRes = await worker.fetch(new Request(`${SITE_ORIGIN}/citizens/@shammah`), env)
    assert.equal(pageRes.status, 200)
    assert.equal(assetPath, '/citizens/profile/')
  })

  const badHandleRes = await worker.fetch(
    new Request(`${SITE_ORIGIN}/api/citizens/profile?handle=../etc`, {
      headers: { 'cf-connecting-ip': '203.0.113.25' },
    }),
    env,
  )
  assert.equal(badHandleRes.status, 404)

  await withMockFetch(async (url) => {
    assert.equal(url.pathname, '/api/citizens/profile')
    assert.equal(url.search, '?handle=shammah')
    return Response.json({ handle: 'shammah', displayName: 'Shammah', links: [] })
  }, async () => {
    const okRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/citizens/profile?handle=shammah`, {
        headers: { 'cf-connecting-ip': '203.0.113.25' },
      }),
      env,
    )
    assert.equal(okRes.status, 200)
    const body = await okRes.json()
    assert.equal(body.handle, 'shammah')
  })
})

test('allows GET /api/citizens/profile with optional og=1 and rejects unknown or invalid params', async () => {
  const env = configuredEnv()
  let capturedUrl = null

  await withMockFetch(async (url) => {
    capturedUrl = String(url)
    return Response.json({ handle: 'shammah', displayName: 'Shammah' })
  }, async () => {
    const okOgRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/citizens/profile?handle=shammah&og=1`, {
        headers: { 'cf-connecting-ip': '203.0.113.25' },
      }),
      env,
    )
    assert.equal(okOgRes.status, 200)
    assert.equal(capturedUrl, `${CITIZENS_ORIGIN}/api/citizens/profile?handle=shammah&og=1`)

    const rejectedUrls = [
      `${SITE_ORIGIN}/api/citizens/profile?og=1`,
      `${SITE_ORIGIN}/api/citizens/profile?handle=shammah&og=0`,
      `${SITE_ORIGIN}/api/citizens/profile?handle=shammah&og=2`,
      `${SITE_ORIGIN}/api/citizens/profile?handle=shammah&foo=bar`,
      `${SITE_ORIGIN}/api/citizens/profile?handle=shammah&og=1&foo=bar`,
      `${SITE_ORIGIN}/api/citizens/profile?handle=shammah&handle=other`,
    ]
    for (const url of rejectedUrls) {
      const res = await worker.fetch(
        new Request(url, { headers: { 'cf-connecting-ip': '203.0.113.25' } }),
        env,
      )
      assert.equal(res.status, 404, `expected 404 for ${url}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
  })
})

test('/citizens/@handle injects escaped OG tags, replaces title without duplication, and strips cookies/origin on sub-request', async () => {
  const profileShell = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Citizen Profile · Lotus</title></head><body>Profile</body></html>'
  const env = configuredEnv({
    CF_ACCESS_CLIENT_ID: 'og-access-id',
    CF_ACCESS_CLIENT_SECRET: 'og-access-secret',
    ASSETS: {
      async fetch(req) {
        assert.equal(new URL(req.url).pathname, '/citizens/profile/')
        return new Response(profileShell, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'public, max-age=300',
            etag: '"abc123"',
            'content-length': String(profileShell.length),
          },
        })
      },
    },
  })

  let capturedUrl = null
  let capturedInit = null
  await withMockFetch(async (url, init) => {
    capturedUrl = String(url)
    capturedInit = init
    return Response.json({
      handle: 'shammah',
      displayName: '<script>A & "B" \'C\' $& $\'</script>\r\n\0',
      bio: 'Builder & <dev> "quotes" \'single\' $& $\'\nline2',
      city: 'Austin',
    })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/citizens/@shammah`, {
        headers: {
          'cf-connecting-ip': '203.0.113.30',
          cookie: '__Host-lotus.citizens_session=secret_session',
          origin: SITE_ORIGIN,
        },
      }),
      env,
    )

    assert.equal(capturedUrl, `${CITIZENS_ORIGIN}/api/citizens/profile?handle=shammah&og=1`)
    assert.equal(capturedInit.method, 'GET')
    assert.equal(capturedInit.redirect, 'manual')
    assert.ok(capturedInit.signal)
    assert.equal(capturedInit.headers.get('x-lotus-citizens-edge'), VALID_SECRET)
    assert.equal(capturedInit.headers.get('x-lotus-client-ip'), '203.0.113.30')
    assert.equal(capturedInit.headers.get('accept'), 'application/json')
    assert.equal(capturedInit.headers.get('cf-access-client-id'), 'og-access-id')
    assert.equal(capturedInit.headers.get('cf-access-client-secret'), 'og-access-secret')
    assert.equal(capturedInit.headers.get('cookie'), null)
    assert.equal(capturedInit.headers.get('origin'), null)

    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('etag'), null)
    assert.equal(res.headers.get('content-length'), null)

    const html = await res.text()
    const expectedTitle = '&lt;script&gt;A &amp; &quot;B&quot; &#39;C&#39; $&amp; $&#39;&lt;/script&gt; · Lotusia Citizen'
    const expectedDesc = 'Builder &amp; &lt;dev&gt; &quot;quotes&quot; &#39;single&#39; $&amp; $&#39;line2'

    assert.equal((html.match(/<title>/g) ?? []).length, 1, 'should not duplicate <title>')
    assert.equal(html.includes(`<title>${expectedTitle}</title>`), true)
    assert.equal(html.includes('<meta name="robots" content="noindex">'), false)
    assert.equal(html.includes('<meta name="lotus-citizen-handle" content="shammah">'), true)
    assert.equal(html.includes('<meta property="og:type" content="profile">'), true)
    assert.equal(html.includes(`<meta property="og:title" content="${expectedTitle}">`), true)
    assert.equal(html.includes(`<meta property="og:description" content="${expectedDesc}">`), true)
    assert.equal(html.includes(`<meta property="og:url" content="${SITE_ORIGIN}/citizens/@shammah">`), true)
    assert.equal(html.includes('<meta name="twitter:card" content="summary">'), true)
    assert.equal(html.includes(`<meta name="twitter:title" content="${expectedTitle}">`), true)
    assert.equal(html.includes(`<meta name="twitter:description" content="${expectedDesc}">`), true)
    assert.equal(html.includes('<script>'), false)
  })
})

test('/citizens/@handle calls https://citizens.lotus.net directly without edge secret when LOTUS_CITIZENS_ORIGIN is unset, citizens.lotus.net, or retired citizens-origin.lotus.net', async () => {
  const profileShell = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Citizen Profile · Lotus</title></head><body>Profile</body></html>'
  const assets = {
    async fetch(req) {
      assert.equal(new URL(req.url).pathname, '/citizens/profile/')
      return new Response(profileShell, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=300',
          etag: '"direct-etag"',
          'content-length': String(profileShell.length),
        },
      })
    },
  }

  const directEnvs = [
    { ASSETS: assets },
    { LOTUS_CITIZENS_ORIGIN: DIRECT_CITIZENS_ORIGIN, ASSETS: assets },
    { LOTUS_CITIZENS_ORIGIN: DIRECT_CITIZENS_ORIGIN, LOTUS_CITIZENS_EDGE_SECRET: VALID_SECRET, ASSETS: assets },
    { LOTUS_CITIZENS_ORIGIN: 'https://citizens-origin.lotus.net', LOTUS_CITIZENS_EDGE_SECRET: VALID_SECRET, ASSETS: assets },
  ]

  for (const env of directEnvs) {
    let capturedUrl = null
    let capturedInit = null
    await withMockFetch(async (url, init) => {
      capturedUrl = String(url)
      capturedInit = init
      return Response.json({
        handle: 'shammah',
        displayName: 'Shammah',
        bio: 'Lotus Citizen',
      })
    }, async () => {
      const res = await worker.fetch(
        new Request(`${SITE_ORIGIN}/citizens/@Shammah`, {
          headers: {
            'cf-connecting-ip': '203.0.113.30',
            cookie: '__Host-lotus.citizens_session=secret_session',
            origin: SITE_ORIGIN,
          },
        }),
        env,
      )

      assert.equal(capturedUrl, `${DIRECT_CITIZENS_ORIGIN}/api/citizens/profile?handle=shammah&og=1`)
      assert.equal(capturedInit.method, 'GET')
      assert.equal(capturedInit.redirect, 'manual')
      assert.ok(capturedInit.signal)
      assert.equal(capturedInit.headers.get('accept'), 'application/json')
      assert.equal(capturedInit.headers.get('x-lotus-citizens-edge'), null)
      assert.equal(capturedInit.headers.get('x-lotus-client-ip'), null)
      assert.equal(capturedInit.headers.get('cookie'), null)
      assert.equal(capturedInit.headers.get('origin'), null)

      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('etag'), null)
      assert.equal(res.headers.get('content-length'), null)

      const html = await res.text()
      assert.equal(html.includes('<meta name="lotus-citizen-handle" content="shammah">'), true)
      assert.equal(html.includes('<title>Shammah · Lotusia Citizen</title>'), true)
      assert.equal(html.includes('<meta property="og:title" content="Shammah · Lotusia Citizen">'), true)
      assert.equal(html.includes('<meta property="og:description" content="Lotus Citizen">'), true)
      assert.equal(html.includes(`<meta property="og:url" content="${SITE_ORIGIN}/citizens/@shammah">`), true)
      assert.equal(html.includes('<meta name="robots" content="noindex">'), false)
    })
  }
})

test('/citizens/@handle fails open with no-store on 404 or upstream error/timeout', async () => {
  const profileShell = '<!DOCTYPE html><html lang="en"><head><title>Citizen Profile</title></head><body>Static Profile</body></html>'
  const env = configuredEnv({
    ASSETS: {
      async fetch() {
        return new Response(profileShell, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'public, max-age=300',
            etag: '"static-etag"',
            'content-length': String(profileShell.length),
          },
        })
      },
    },
  })

  await withMockFetch(async () => Response.json({ error: 'Not found' }, { status: 404 }), async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/citizens/@nobody`, {
        headers: { 'cf-connecting-ip': '203.0.113.31' },
      }),
      env,
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('etag'), null)
    assert.equal(res.headers.get('content-length'), null)
    const html = await res.text()
    assert.equal(html.includes('<meta name="lotus-citizen-handle" content="nobody">'), true)
    assert.equal(html.includes('og:title'), false)
  })

  await withMockFetch(async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/citizens/@shammah`, {
        headers: { 'cf-connecting-ip': '203.0.113.31' },
      }),
      env,
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('etag'), null)
    assert.equal(res.headers.get('content-length'), null)
    const html = await res.text()
    assert.equal(html.includes('<meta name="lotus-citizen-handle" content="shammah">'), true)
    assert.equal(html.includes('og:title'), false)
  })
})

test('/citizens/@handle serves profile shell cleanly with escaped handle meta for 1-2 char or invalid handles without upstream calls', async () => {
  const profileShell = '<!DOCTYPE html><html lang="en"><head><title>Citizen Profile</title></head><body>Static Profile</body></html>'
  let assetPaths = []
  const env = configuredEnv({
    ASSETS: {
      async fetch(req) {
        assetPaths.push(new URL(req.url).pathname)
        return new Response(profileShell, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'public, max-age=300',
            etag: '"short-etag"',
          },
        })
      },
    },
  })

  let upstreamCalled = false
  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json({ handle: 'ab' })
  }, async () => {
    for (const [path, expectedMeta] of [
      ['/citizens/@a', '<meta name="lotus-citizen-handle" content="a">'],
      ['/citizens/@ab', '<meta name="lotus-citizen-handle" content="ab">'],
      ['/citizens/@ab/', '<meta name="lotus-citizen-handle" content="ab">'],
      ['/citizens/@%3Cscript%3E', '<meta name="lotus-citizen-handle" content="&lt;script&gt;">'],
      ['/citizens/@', null],
    ]) {
      const res = await worker.fetch(new Request(`${SITE_ORIGIN}${path}`), env)
      assert.equal(res.status, 200, `expected 200 for ${path}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('etag'), null)
      const html = await res.text()
      assert.equal(html.includes('<script>'), false)
      if (expectedMeta) {
        assert.equal(html.includes(expectedMeta), true, `expected meta for ${path}`)
      } else {
        assert.equal(html.includes('lotus-citizen-handle'), false)
      }
    }
    assert.equal(upstreamCalled, false)
    assert.deepEqual(assetPaths, Array(5).fill('/citizens/profile/'))
  })
})

test('HEAD /citizens/@handle returns empty body with no-store and no etag/content-length', async () => {
  let upstreamCalled = false
  const env = configuredEnv({
    ASSETS: {
      async fetch(req) {
        assert.equal(req.method, 'HEAD')
        assert.equal(new URL(req.url).pathname, '/citizens/profile/')
        return new Response(null, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'public, max-age=300',
            etag: '"head-etag"',
            'content-length': '1234',
          },
        })
      },
    },
  })

  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json({ handle: 'shammah' })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/citizens/@shammah`, {
        method: 'HEAD',
        headers: { 'cf-connecting-ip': '203.0.113.32' },
      }),
      env,
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('etag'), null)
    assert.equal(res.headers.get('content-length'), null)
    assert.equal(await res.text(), '')
    assert.equal(upstreamCalled, false)
  })
})

test('forwards blind pairing bouncer /api/v1/pair/* without cookies and preserves CORS headers', async () => {
  const sid = '0123456789abcdef0123456789abcdef'
  const env = configuredEnv()

  // Invalid session id or unknown query param rejected with 404
  for (const badPath of ['/api/v1/pair/not-hex', `/api/v1/pair/${sid}?bogus=1`]) {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}${badPath}`, {
        method: 'GET',
        headers: { 'cf-connecting-ip': '203.0.113.40' },
      }),
      env,
    )
    assert.equal(res.status, 404)
  }

  let capturedHeaders
  await withMockFetch(async (_url, init) => {
    capturedHeaders = new Headers(init.headers)
    return new Response(JSON.stringify({ messages: [] }), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': 'https://wallet.lotus.net',
        vary: 'Origin',
      },
    })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/pair/${sid}?after=0&role=receiver`, {
        method: 'GET',
        headers: {
          origin: 'https://wallet.lotus.net',
          'cf-connecting-ip': '203.0.113.40',
          cookie: '__Host-lotus.citizens_session=must_not_forward',
        },
      }),
      env,
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://wallet.lotus.net')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(capturedHeaders.get('cookie'), null)
    assert.equal(capturedHeaders.get('origin'), 'https://wallet.lotus.net')
    assert.equal(capturedHeaders.get('x-lotus-client-ip'), '203.0.113.40')
  })
})

test('forwards GET /api/member/vase-auth/status with poll cookie and allows native phone POST /api/member/vase-auth/verify without Origin', async () => {
  const env = configuredEnv()
  const cid = '0123456789abcdef0123456789abcdef'
  const pollTok = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'

  // Missing, invalid, or extra query params on status are rejected at edge with 404.
  for (const statusUrl of [
    `${SITE_ORIGIN}/api/member/vase-auth/status`,
    `${SITE_ORIGIN}/api/member/vase-auth/status?challengeId=bad`,
    `${SITE_ORIGIN}/api/member/vase-auth/status?challengeId=${cid}&extra=1`,
  ]) {
    const badRes = await worker.fetch(
      new Request(statusUrl, {
        method: 'GET',
        headers: { 'cf-connecting-ip': '203.0.113.41' },
      }),
      env,
    )
    assert.equal(badRes.status, 404, `expected 404 for ${statusUrl}`)
  }

  // Valid status poll forwards __Host-lotus.vase_poll cookie and preserves Set-Cookie.
  let capturedStatusHeaders
  await withMockFetch(async (_url, init) => {
    capturedStatusHeaders = new Headers(init.headers)
    return new Response(JSON.stringify({ status: 'approved', authenticated: true }), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'set-cookie': '__Host-lotus.citizens_session=fresh_session_tok; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400',
      },
    })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member/vase-auth/status?challengeId=${cid}`, {
        method: 'GET',
        headers: {
          'cf-connecting-ip': '203.0.113.41',
          cookie: `__Host-lotus.vase_poll=${pollTok}; unrelated=ignored`,
        },
      }),
      env,
    )
    assert.equal(res.status, 200)
    assert.equal(capturedStatusHeaders.get('cookie'), `__Host-lotus.vase_poll=${pollTok}`)
    assert.match(res.headers.get('set-cookie') ?? '', /^__Host-lotus\.citizens_session=fresh_session_tok/)
  })

  // Native Dart Vase phone POST /api/member/vase-auth/verify without Origin header is allowed.
  let capturedVerifyHeaders
  await withMockFetch(async (_url, init) => {
    capturedVerifyHeaders = new Headers(init.headers)
    return new Response(JSON.stringify({ authenticated: true, crossDevice: true }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member/vase-auth/verify`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.42',
        },
        body: JSON.stringify({ pubkey: 'a'.repeat(64), signature: 'b'.repeat(128), origin: SITE_ORIGIN, nonce: 'c'.repeat(64), state: cid }),
      }),
      env,
    )
    assert.equal(res.status, 200)
    assert.equal(capturedVerifyHeaders.get('origin'), null)
  })

  // Vase in a browser posts from wallet.lotus.net after a preflight. Upstream sees no Origin or cookies.
  const walletOrigin = 'https://wallet.lotus.net'
  const verifyUrl = `${SITE_ORIGIN}/api/member/vase-auth/verify`
  const preflight = await worker.fetch(new Request(verifyUrl, { method: 'OPTIONS', headers: { origin: walletOrigin } }), env)
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), walletOrigin)
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'content-type')
  await withMockFetch(async (_url, init) => {
    const headers = new Headers(init.headers)
    assert.equal(headers.get('origin'), null)
    assert.equal(headers.get('cookie'), null)
    assert.equal(headers.get('content-type'), 'application/json')
    return Response.json({ authenticated: true, crossDevice: true })
  }, async () => {
    const res = await worker.fetch(new Request(verifyUrl, {
      method: 'POST',
      headers: { origin: walletOrigin, 'content-type': 'application/json', cookie: '__Host-lotus.citizens_session=x', 'cf-connecting-ip': '203.0.113.44' },
      body: '{}',
    }), env)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('access-control-allow-origin'), walletOrigin)
    assert.equal(res.headers.get('access-control-allow-credentials'), null)
  })
  // The wallet can read a failure too.
  const failed = await worker.fetch(new Request(verifyUrl, {
    method: 'POST', headers: { origin: walletOrigin, 'content-type': 'application/json' }, body: '{}',
  }), configuredEnv({ LOTUS_CITIZENS_EDGE_SECRET: undefined }))
  assert.equal(failed.status, 503)
  assert.equal(failed.headers.get('access-control-allow-origin'), walletOrigin)
  // The wallet's origin opens no other account route.
  const otherRes = await worker.fetch(new Request(`${SITE_ORIGIN}/api/member/vase-auth/challenge`, {
    method: 'POST',
    headers: { origin: walletOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.45' },
    body: '{}',
  }), env)
  assert.equal(otherRes.status, 403)
  const otherPreflight = await worker.fetch(new Request(verifyUrl, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }), env)
  assert.equal(otherPreflight.headers.get('access-control-allow-origin'), null)

  // Foreign browser Origin on POST /api/member/vase-auth/verify is still rejected with 403.
  const evilRes = await worker.fetch(
    new Request(`${SITE_ORIGIN}/api/member/vase-auth/verify`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.43',
      },
      body: JSON.stringify({}),
    }),
    env,
  )
  assert.equal(evilRes.status, 403)
})

test('AASA manifest uses real Apple Team ID and public _headers/_redirects support xpi.cash fallback', async () => {
  const aasaRaw = await readFile(new URL('../public/.well-known/apple-app-site-association', import.meta.url), 'utf8')
  assert.equal(aasaRaw.includes('APPLE_TEAM_ID_PLACEHOLDER'), false)
  const aasa = JSON.parse(aasaRaw)
  assert.deepEqual(aasa.applinks.details[0].appIDs, ['86TJ5856DD.org.cryptonumismatics.cashew'])
  assert.deepEqual(aasa.webcredentials.apps, ['86TJ5856DD.org.cryptonumismatics.cashew'])
  const componentPaths = new Set(aasa.applinks.details[0].components.map(c => c['/']))
  for (const required of ['/s', '/s/*', '/a', '/a/*', '/p', '/p/*', '/c', '/c/*', '/claim', '/claim/*']) {
    assert.equal(componentPaths.has(required), true, `missing AASA path ${required}`)
  }

  const headers = await readFile(new URL('../public/_headers', import.meta.url), 'utf8')
  assert.match(headers, /\/\.well-known\/apple-app-site-association[\s\S]*Content-Type:\s*application\/json;\s*charset=utf-8/)
  assert.match(headers, /\/\.well-known\/assetlinks\.json[\s\S]*Content-Type:\s*application\/json;\s*charset=utf-8/)

  const redirects = await readFile(new URL('../public/_redirects', import.meta.url), 'utf8')
  assert.equal(redirects.includes('/.well-known/'), false)
  assert.match(redirects, /^\/s\s+https:\/\/wallet\.lotus\.net\/send\s+302$/m)
  assert.match(redirects, /^\/s\/\*\s+https:\/\/wallet\.lotus\.net\/send\/:splat\s+302$/m)
  assert.match(redirects, /^\/a\s+https:\/\/wallet\.lotus\.net\/auth\s+302$/m)
  assert.match(redirects, /^\/a\/\*\s+https:\/\/wallet\.lotus\.net\/auth\/:splat\s+302$/m)
  assert.match(redirects, /^\/p\s+https:\/\/wallet\.lotus\.net\/pair\s+302$/m)
  assert.match(redirects, /^\/p\/\*\s+https:\/\/wallet\.lotus\.net\/pair\/:splat\s+302$/m)
  assert.match(redirects, /^\/c\s+https:\/\/wallet\.lotus\.net\/claim\s+302$/m)
  assert.match(redirects, /^\/c\/\*\s+https:\/\/wallet\.lotus\.net\/claim\/:splat\s+302$/m)
})

test('GET /api/network-pulse rejects non-GET with 405 and unexpected query params with 404 without calling upstream', async () => {
  let upstreamCalled = false
  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json({ height: 1 })
  }, async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      const res = await worker.fetch(
        new Request(`${SITE_ORIGIN}/api/network-pulse`, { method }),
        {},
      )
      assert.equal(res.status, 405, `expected 405 for ${method}`)
      assert.equal(res.headers.get('allow'), 'GET')
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    }

    const queryRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/network-pulse?foo=bar`),
      {},
    )
    assert.equal(queryRes.status, 404)
    assert.equal(queryRes.headers.get('cache-control'), 'no-store')
    assert.equal(upstreamCalled, false)
  })
})

const pulseStats = (height, more = {}) => ({
  api_version: '1',
  data: { hashrate_hs: '68446178698', avg_block_interval_secs: '819.48', ...more },
  snapshot: { height },
})
const pulseHistory = (...counts) => ({ api_version: '1', data: { items: counts.map(count => ({ non_coinbase_tx_count: count })) } })
const isHistory = url => new URL(url).pathname === '/api/v1/explorer/stats/history'

test("GET /api/network-pulse gives the Explorer's figures, strips cookies/auth, and sets public cache headers", async () => {
  const calls = []
  await withMockFetch(async (url, init) => {
    calls.push({ url: new URL(url), init })
    return Response.json(isHistory(url) ? pulseHistory('12', '0', '64') : pulseStats('392'), { headers: { 'set-cookie': 'evil=1; Path=/; HttpOnly' } })
  }, async () => {
    const res = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/network-pulse`, {
        method: 'GET',
        headers: {
          cookie: '__Host-lotus.citizens_session=secret_tok',
          authorization: 'Bearer secret_bearer',
          origin: 'https://lotus.net',
          'x-lotus-citizens-edge': 'spoofed',
        },
      }),
      {},
    )

    assert.deepEqual(calls.map(({ url }) => url.origin + url.pathname), [
      'https://explorer.lotus.net/api/v1/explorer/stats',
      'https://explorer.lotus.net/api/v1/explorer/stats/history',
    ])
    const query = calls[1].url.searchParams
    assert.equal(query.get('interval'), '1h')
    assert.match(query.get('from') + query.get('to'), /^(\d{4}-\d\d-\d\dT\d\d:00:00Z){2}$/)
    assert.equal(Date.parse(query.get('to')) - Date.parse(query.get('from')), 86_400_000)
    assert.ok(Date.parse(query.get('to')) > Date.now())
    for (const { init } of calls) {
      assert.equal(init.method, 'GET')
      assert.equal(init.redirect, 'manual')
      assert.ok(init.signal instanceof AbortSignal)
      assert.deepEqual([...init.headers], [['accept', 'application/json']])
    }

    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'public, max-age=15, s-maxage=30')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
    assert.deepEqual(res.headers.getSetCookie(), [])

    const { updatedAt, ...body } = await res.json()
    assert.deepEqual(body, { live: true, height: 392, hashrate: 68446178698, blockSeconds: 819.48, transactions: 76 })
    assert.equal(Number.isNaN(Date.parse(updatedAt)), false)
  })
})

test('GET /api/network-pulse leaves out only the figures it could not read', async () => {
  const figures = async (stats, history) => withMockFetch(async url => isHistory(url) ? history() : Response.json(stats), async () => {
    const res = await worker.fetch(new Request(`${SITE_ORIGIN}/api/network-pulse`), { LOTUS_EXPLORER_ORIGIN: 'https://testnet-explorer.lotus.net/' })
    const { height, hashrate, blockSeconds, transactions } = await res.json()
    return [height, hashrate, blockSeconds, transactions]
  })
  assert.deepEqual(await figures(pulseStats('7'), async () => { throw new TypeError('fetch failed') }), [7, 68446178698, 819.48, null])
  assert.deepEqual(await figures(pulseStats('7'), async () => Response.json(pulseHistory('1', null))), [7, 68446178698, 819.48, null])
  assert.deepEqual(await figures(pulseStats('7', { hashrate_hs: null, avg_block_interval_secs: '<b>' }), async () => Response.json(pulseHistory())), [7, null, null, 0])
})

test('GET /api/network-pulse always returns 200 graceful { live: false } fallback on upstream error, timeout, or invalid origin', async () => {
  const errorMocks = [
    async () => Response.json({ api_version: '1', error: { code: 'not_ready' }, snapshot: null }, { status: 503 }),
    async () => Response.json({ api_version: '1', data: {}, snapshot: null }),
    async () => new Response('Server error', { status: 500 }),
    async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
    async () => new Response('{not valid json', { status: 200, headers: { 'content-type': 'application/json' } }),
    async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') },
  ]

  for (const mock of errorMocks) {
    await withMockFetch(async url => isHistory(url) ? Response.json(pulseHistory('3')) : mock(), async () => {
      const res = await worker.fetch(new Request(`${SITE_ORIGIN}/api/network-pulse`), {})
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'public, max-age=15, s-maxage=30')
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
      const { updatedAt, ...body } = await res.json()
      assert.deepEqual(body, { live: false, height: null, hashrate: null, blockSeconds: null, transactions: null })
      assert.equal(Number.isNaN(Date.parse(updatedAt)), false)
    })
  }

  let upstreamCalled = false
  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json(pulseStats('1'))
  }, async () => {
    const badOriginRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/network-pulse`),
      { LOTUS_EXPLORER_ORIGIN: 'http://127.0.0.1:8080' },
    )
    assert.equal(badOriginRes.status, 200)
    const body = await badOriginRes.json()
    assert.equal(body.live, false)
    assert.equal(body.height, null)
    assert.equal(upstreamCalled, false)
  })
})

function decodeHtmlAttr(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function escapeHtmlText(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

class MockHTMLRewriter {
  constructor() {
    this.handlers = []
  }

  on(selector, handler) {
    this.handlers.push({ selector, handler })
    return this
  }

  transform(response) {
    const handlers = this.handlers
    const headers = new Headers(response.headers)
    return new Response(
      new ReadableStream({
        async start(controller) {
          let html = await response.text()
          for (const { selector, handler } of handlers) {
            if (selector === 'head') {
              const appended = []
              handler.element({
                append(content) {
                  appended.push(content)
                },
              })
              if (appended.length) {
                html = html.replace(/<\/head>/i, () => `${appended.join('')}</head>`)
              }
              continue
            }

            const attrMatch = selector.match(/^\[([a-z0-9-]+)\]$/i)
            if (!attrMatch) continue
            const targetAttr = attrMatch[1]
            const tagRegex = new RegExp(
              `(<([a-z0-9-]+)([^>]*\\b${targetAttr}(?:="[^"]*"|='[^']*')?[^>]*)>)([\\s\\S]*?)(<\\/\\2>)`,
              'gi',
            )
            html = html.replace(tagRegex, (_full, _openTag, tagName, rawAttrs, inner, closeTag) => {
              let attrs = rawAttrs
              let nextInner = inner
              handler.element({
                getAttribute(name) {
                  const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))
                  return m ? decodeHtmlAttr(m[1]) : null
                },
                setAttribute(name, value) {
                  const escaped = String(value).replace(/"/g, '&quot;')
                  const attrRe = new RegExp(`\\b${name}="[^"]*"`, 'i')
                  if (attrRe.test(attrs)) {
                    attrs = attrs.replace(attrRe, `${name}="${escaped}"`)
                  } else {
                    attrs = `${attrs} ${name}="${escaped}"`
                  }
                },
                setInnerContent(value, opts) {
                  nextInner = opts?.html ? String(value) : escapeHtmlText(value)
                },
              })
              return `<${tagName}${attrs}>${nextInner}${closeTag}`
            })
          }
          controller.enqueue(new TextEncoder().encode(html))
          controller.close()
        },
      }),
      { status: response.status, statusText: response.statusText, headers },
    )
  }
}

async function withMockHTMLRewriter(RewriterClass, fn) {
  const original = globalThis.HTMLRewriter
  if (RewriterClass === undefined) {
    delete globalThis.HTMLRewriter
  } else {
    globalThis.HTMLRewriter = RewriterClass
  }
  try {
    return await fn()
  } finally {
    if (original === undefined) {
      delete globalThis.HTMLRewriter
    } else {
      globalThis.HTMLRewriter = original
    }
  }
}

async function withMockEdgeCache(fn) {
  const store = new Map()
  const originalCaches = globalThis.caches
  globalThis.caches = {
    default: {
      async match(req) {
        const hit = store.get(req.url)
        return hit ? hit.clone() : undefined
      },
      async put(req, res) {
        store.set(req.url, res.clone())
      },
    },
  }
  try {
    return await fn(store)
  } finally {
    if (originalCaches === undefined) {
      delete globalThis.caches
    } else {
      globalThis.caches = originalCaches
    }
  }
}

function homepageHtml({ locale = 'en', liveLabel = 'Live mainnet', fallbackLabel = 'Verified protocol', heightTemplate = '#{height}' } = {}) {
  return `<!DOCTYPE html><html lang="${locale}"><head><title>Lotus</title></head><body><section class="network-pulse"><div class="pulse-status" data-pulse-status aria-live="polite"><span class="pulse-dot"></span><span class="pulse-status-text" data-pulse-status-text data-live-label="${liveLabel}">${fallbackLabel}</span></div><dl class="pulse-metrics"><dd class="lotus-tabular" data-pulse-height data-height-template="${heightTemplate}">PoW chain</dd></dl></section></body></html>`
}

test('matchHomepageLocale and serializeJsonForScript enforce locale allowlist and XSS-safe script escaping', () => {
  assert.equal(matchHomepageLocale('/'), 'en')
  for (const code of ['en', 'es', 'vi', 'th', 'tl', 'zh', 'ja', 'ko', 'id', 'pt', 'ru', 'fr', 'de', 'hi']) {
    assert.equal(matchHomepageLocale(`/${code}`), code)
    assert.equal(matchHomepageLocale(`/${code}/`), code)
  }
  assert.equal(matchHomepageLocale('/xx/'), null)
  assert.equal(matchHomepageLocale('/tour/'), null)
  assert.equal(matchHomepageLocale('/es/tour/'), null)
  assert.equal(matchHomepageLocale('/api/network-pulse'), null)

  const escaped = serializeJsonForScript({ evil: '</script><img src=x>&\u2028\u2029' })
  assert.equal(escaped.includes('</script>'), false)
  assert.equal(escaped.includes('<'), false)
  assert.equal(escaped.includes('>'), false)
  assert.equal(escaped.includes('&'), false)
  assert.ok(escaped.includes('\\u003c/script\\u003e'))
  assert.deepEqual(JSON.parse(escaped), { evil: '</script><img src=x>&\u2028\u2029' })
})

test('homepage edge SSR pre-seeds NetworkPulse HTML across locales and shares edge cache with /api/network-pulse', async () => {
  let upstreamCalls = 0
  let waitUntilCalls = 0
  const pendingWaitUntils = []

  await withMockHTMLRewriter(MockHTMLRewriter, async () => {
    await withMockEdgeCache(async () => {
      await withMockFetch(async url => {
        upstreamCalls += 1
        return Response.json(isHistory(url) ? pulseHistory('5') : pulseStats('1189'))
      }, async () => {
        const assetsEnv = {
          ASSETS: {
            async fetch(request) {
              const { pathname } = new URL(request.url)
              const html = pathname.startsWith('/de')
                ? homepageHtml({ locale: 'de', liveLabel: 'Mainnet live', fallbackLabel: 'Verifiziertes Protokoll' })
                : pathname.startsWith('/ja')
                  ? homepageHtml({ locale: 'ja', liveLabel: 'ライブテストネット', fallbackLabel: '検証済みプロトコル' })
                  : homepageHtml()
              return new Response(html, {
                status: 200,
                headers: {
                  'content-type': 'text/html; charset=utf-8',
                  'cache-control': 'public, max-age=0, must-revalidate',
                  etag: '"static-v1"',
                  'content-length': String(Buffer.byteLength(html)),
                },
              })
            },
          },
        }
        const ctx = {
          waitUntil(promise) {
            waitUntilCalls += 1
            pendingWaitUntils.push(promise)
          },
        }

        const enRes = await worker.fetch(new Request(`${SITE_ORIGIN}/`), assetsEnv, ctx)
        await Promise.all(pendingWaitUntils)
        assert.equal(enRes.status, 200)
        assert.equal(enRes.headers.get('etag'), null)
        assert.equal(enRes.headers.get('content-length'), null)
        assert.equal(enRes.headers.get('cache-control'), 'public, max-age=15, s-maxage=30')
        const enHtml = await enRes.text()
        assert.match(enHtml, /<script>window\.__LOTUS_PULSE__=\{"live":true,"height":1189,"hashrate":68446178698,"blockSeconds":819\.48,"transactions":5,"updatedAt":"[^"]+"\};<\/script><\/head>/)
        assert.match(enHtml, /class="pulse-status is-live"/)
        assert.match(enHtml, /data-pulse-status-text[^>]*>Live mainnet<\/span>/)
        assert.match(enHtml, /data-pulse-height[^>]*>#1,189<\/dd>/)
        assert.equal(upstreamCalls, 2)
        assert.equal(waitUntilCalls, 1)

        // Localized German homepage hits edge cache (0 extra upstream calls) and formats #1.189
        const deRes = await worker.fetch(new Request(`${SITE_ORIGIN}/de/`), assetsEnv, ctx)
        const deHtml = await deRes.text()
        assert.equal(upstreamCalls, 2)
        assert.match(deHtml, /class="pulse-status is-live"/)
        assert.match(deHtml, /data-pulse-status-text[^>]*>Mainnet live<\/span>/)
        assert.match(deHtml, /data-pulse-height[^>]*>#1\.189<\/dd>/)

        // Localized Japanese homepage also hits edge cache
        const jaRes = await worker.fetch(new Request(`${SITE_ORIGIN}/ja/`), assetsEnv, ctx)
        const jaHtml = await jaRes.text()
        assert.equal(upstreamCalls, 2)
        assert.match(jaHtml, /data-pulse-status-text[^>]*>ライブテストネット<\/span>/)
        assert.match(jaHtml, /data-pulse-height[^>]*>#1,189<\/dd>/)

        // /api/network-pulse also reuses the same edge cache
        const apiRes = await worker.fetch(new Request(`${SITE_ORIGIN}/api/network-pulse`), assetsEnv, ctx)
        const apiBody = await apiRes.json()
        assert.equal(upstreamCalls, 2)
        assert.equal(apiBody.live, true)
        assert.equal(apiBody.height, 1189)
      })
    })
  })
})

test('homepage edge SSR fails open on upstream error, non-GET, non-homepage, or missing HTMLRewriter', async () => {
  const staticHtml = homepageHtml()
  const assetsEnv = {
    ASSETS: {
      async fetch() {
        return new Response(staticHtml, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'public, max-age=300',
            etag: '"static-etag"',
          },
        })
      },
    },
  }

  // Upstream timeout/error fails open with untouched static asset
  await withMockHTMLRewriter(MockHTMLRewriter, async () => {
    await withMockFetch(async () => {
      throw new DOMException('Timed out', 'TimeoutError')
    }, async () => {
      const res = await worker.fetch(new Request(`${SITE_ORIGIN}/`), assetsEnv)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('etag'), '"static-etag"')
      assert.equal(res.headers.get('cache-control'), 'public, max-age=300')
      const body = await res.text()
      assert.equal(body, staticHtml)
      assert.equal(body.includes('window.__LOTUS_PULSE__'), false)
    })
  })

  // Non-GET, non-homepage, and missing HTMLRewriter do not call upstream
  let upstreamCalled = false
  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json(pulseStats('500'))
  }, async () => {
    await withMockHTMLRewriter(MockHTMLRewriter, async () => {
      const headRes = await worker.fetch(new Request(`${SITE_ORIGIN}/`, { method: 'HEAD' }), assetsEnv)
      assert.equal(headRes.status, 200)
      const tourRes = await worker.fetch(new Request(`${SITE_ORIGIN}/tour/`), assetsEnv)
      assert.equal(tourRes.status, 200)
      assert.equal(upstreamCalled, false)
    })

    await withMockHTMLRewriter(undefined, async () => {
      const res = await worker.fetch(new Request(`${SITE_ORIGIN}/`), assetsEnv)
      assert.equal(res.status, 200)
      assert.equal(await res.text(), staticHtml)
      assert.equal(upstreamCalled, false)
    })
  })
})

test('accepts Safari Origin: null only with Sec-Fetch-Site: same-origin and forwards the site origin', async () => {
  const seen = []
  await withMockFetch(async (_url, init) => {
    seen.push(init.headers.get('origin'))
    return Response.json({ ok: true })
  }, async () => {
    const send = (extra) => worker.fetch(
      new Request(`${SITE_ORIGIN}/api/auth/sign-out`, {
        method: 'POST',
        headers: { origin: 'null', 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10', ...extra },
        body: '{}',
      }),
      configuredEnv(),
    )
    assert.equal((await send({ 'sec-fetch-site': 'same-origin' })).status, 200)
    assert.deepEqual(seen, [SITE_ORIGIN])
    assert.equal((await send({ 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.equal((await send({})).status, 403)
    assert.equal(seen.length, 1)
  })
})

test('allows GET /api/v1/citizens/genesis/candidates with validated query params and rejects invalid or unknown params', async () => {
  const env = configuredEnv()
  const forwardedUrls = []

  await withMockFetch(async (url) => {
    forwardedUrls.push(String(url))
    return Response.json({ job_id: 1, total: 0, limit: 25, offset: 0, sort: 'best', q: '', candidates: [] })
  }, async () => {
    const allowedUrls = [
      `${SITE_ORIGIN}/api/v1/citizens/genesis/candidates`,
      `${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?limit=25&offset=0&sort=best`,
      `${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?limit=100&offset=50&sort=recent&q=0000aBcD10605`,
      `${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?sort=worst`,
      `${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?sort=oldest`,
      `${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?sort=finder_asc`,
      `${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?sort=finder_desc`,
      `${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?q=${'f'.repeat(64)}`,
    ]
    for (const url of allowedUrls) {
      const res = await worker.fetch(
        new Request(url, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
        env,
      )
      assert.equal(res.status, 200, `expected 200 for ${url}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
    assert.equal(forwardedUrls.length, allowedUrls.length)
    assert.equal(forwardedUrls[2], `${CITIZENS_ORIGIN}/api/v1/citizens/genesis/candidates?limit=100&offset=50&sort=recent&q=0000aBcD10605`)

    const rejectedRequests = [
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates`, {
        method: 'POST',
        headers: { origin: SITE_ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.40' },
        body: '{}',
      }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?foo=bar`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?limit=abc`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?limit=1000`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?limit=`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?offset=-1`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?offset=1000000`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?sort=unknown`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?sort=`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?q=zzzz`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?q=`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?q=${'a'.repeat(65)}`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
      new Request(`${SITE_ORIGIN}/api/v1/citizens/genesis/candidates?sort=best&sort=recent`, { headers: { 'cf-connecting-ip': '203.0.113.40' } }),
    ]
    for (const req of rejectedRequests) {
      const res = await worker.fetch(req, env)
      assert.equal(res.status, 404, `expected 404 for ${req.method} ${req.url}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
    assert.equal(forwardedUrls.length, allowedUrls.length, 'rejected requests must not reach upstream')
  })
})

test('serves public @handle lookups with open CORS, no cookies and bounded caching', async () => {
  const env = configuredEnv()
  const pkh = 'a'.repeat(64)
  const record = { handle: 'alice', verified: true }
  for (const path of [
    '/api/v1/citizens/handles/alice',
    '/api/v1/citizens/handles/@alice',
    '/api/v1/citizens/handles/%40Alice',
    `/api/v1/citizens/handles?owner_pkh=${pkh}`,
    `/api/v1/citizens/handles?owner_pkh=${pkh.toUpperCase()}`,
    `/api/v1/citizens/handles?address=xpi1p${'q'.repeat(60)}`,
  ]) {
    let captured
    await withMockFetch(async (url, init) => {
      captured = { url: String(url), headers: new Headers(init.headers), method: init.method }
      return new Response(JSON.stringify(record), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'cache-control': 'public, max-age=30',
          'set-cookie': '__Host-lotus.citizens_session=leak; Path=/; Secure; HttpOnly',
        },
      })
    }, async () => {
      const res = await worker.fetch(
        new Request(`${SITE_ORIGIN}${path}`, {
          method: 'GET',
          headers: {
            origin: 'https://kingdom.example',
            cookie: '__Host-lotus.citizens_session=must_not_forward',
            'cf-connecting-ip': '203.0.113.50',
          },
        }),
        env,
      )
      assert.equal(res.status, 200, path)
      assert.equal(res.headers.get('access-control-allow-origin'), '*')
      assert.equal(res.headers.get('access-control-allow-credentials'), null)
      assert.equal(res.headers.get('cache-control'), 'public, max-age=30')
      assert.equal(res.headers.get('set-cookie'), null)
      assert.equal(captured.headers.get('cookie'), null)
      assert.equal(captured.headers.get('origin'), null)
      assert.equal(captured.headers.get('x-lotus-client-ip'), '203.0.113.50')
      assert.equal(captured.method, 'GET')
      assert.ok(captured.url.includes('/api/v1/citizens/handles'))
    })
  }
})

test('answers @handle lookup preflight at the edge without calling the account service', async () => {
  const env = configuredEnv()
  await withMockFetch(async () => {
    throw new Error('preflight must not reach the account service')
  }, async () => {
    for (const path of ['/api/v1/citizens/handles', '/api/v1/citizens/handles/alice']) {
      const res = await worker.fetch(
        new Request(`${SITE_ORIGIN}${path}`, {
          method: 'OPTIONS',
          headers: { origin: 'https://kingdom.example', 'access-control-request-method': 'GET' },
        }),
        env,
      )
      assert.equal(res.status, 204)
      assert.equal(res.headers.get('access-control-allow-origin'), '*')
      assert.match(res.headers.get('access-control-allow-methods'), /GET/)
    }
  })
})

test('rejects malformed or write @handle lookups and keeps /me private', async () => {
  const env = configuredEnv()
  const pkh = 'a'.repeat(64)
  const cases = [
    ['GET', '/api/v1/citizens/handles?owner_pkh=abc'],
    ['GET', `/api/v1/citizens/handles?owner_pkh=${pkh}&address=xpi1q`],
    ['GET', '/api/v1/citizens/handles'],
    ['GET', '/api/v1/citizens/handles?handle=alice'],
    ['GET', '/api/v1/citizens/handles/alice?x=1'],
    ['GET', '/api/v1/citizens/handles/a'],
    ['GET', '/api/v1/citizens/handles/alice/extra'],
    ['GET', '/api/v1/citizens/handles/..%2Fme'],
    ['POST', '/api/v1/citizens/handles/alice'],
    ['PUT', '/api/v1/citizens/handles/alice'],
    ['DELETE', '/api/v1/citizens/handles/alice'],
    ['HEAD', '/api/v1/citizens/handles/alice'],
    ['POST', '/api/v1/citizens/handles/me/other'],
    ['GET', '/api/v1/admin'],
    ['GET', '/api/v1/admin/people?search=a'],
    ['POST', '/api/v1/admin/people'],
    ['GET', '/api/v1/admin/people/extra'],
  ]
  await withMockFetch(async () => {
    throw new Error('must not reach the account service')
  }, async () => {
    for (const [method, path] of cases) {
      const res = await worker.fetch(new Request(`${SITE_ORIGIN}${path}`, { method }), env)
      assert.equal(res.status, 404, `${method} ${path}`)
    }
    // Signed-in routes are same-origin only and never get a CORS wildcard.
    const cross = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/citizens/handles/me`, { method: 'GET', headers: { origin: 'https://kingdom.example' } }),
      env,
    )
    assert.equal(cross.status, 403)
    assert.equal(cross.headers.get('access-control-allow-origin'), null)
  })
})

test('forwards signed-in @handle binding and admin routes with Safari Origin: null support', async () => {
  const env = configuredEnv()
  const routes = [
    ['GET', '/api/v1/citizens/handles/me'],
    ['POST', '/api/v1/citizens/handles/me/challenge'],
    ['POST', '/api/v1/citizens/handles/me/bind'],
    ['DELETE', '/api/v1/citizens/handles/me/bind'],
    ['GET', '/api/v1/admin/people'],
    ['GET', '/api/v1/admin/posts'],
    ['PUT', '/api/v1/admin/posts'],
    ['DELETE', '/api/v1/admin/posts'],
    ['POST', '/api/v1/admin/posts/preview'],
    ['POST', '/api/v1/admin/posts/test'],
    ['POST', '/api/v1/admin/posts/send'],
  ]
  for (const [method, path] of routes) {
    let captured
    await withMockFetch(async (_url, init) => {
      captured = new Headers(init.headers)
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }, async () => {
      const headers = {
        cookie: '__Host-lotus.citizens_session=session_value_1234567890abcdef1234567890abcdef',
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.51',
      }
      if (method !== 'GET') {
        headers.origin = 'null'
        headers['sec-fetch-site'] = 'same-origin'
      }
      const res = await worker.fetch(
        new Request(`${SITE_ORIGIN}${path}`, { method, headers, body: method === 'POST' ? '{}' : undefined }),
        env,
      )
      assert.equal(res.status, 200, `${method} ${path}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('access-control-allow-origin'), null)
      if (method !== 'GET') assert.equal(captured.get('origin'), SITE_ORIGIN)
    })
    // Cross-site writes and non-JSON bodies are refused before the account service.
    if (method !== 'GET') {
      const bad = await worker.fetch(
        new Request(`${SITE_ORIGIN}${path}`, { method, headers: { origin: 'https://kingdom.example', 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined }),
        env,
      )
      assert.equal(bad.status, 403, `${method} ${path} cross-site`)
    }
  }
})

test('redirects /samples/games/* directly to https://samples.lotus.net/games/* without proxying', async () => {
  const res = await worker.fetch(
    new Request(`${SITE_ORIGIN}/samples/games/lobby?game=chess`, { method: 'GET' }),
    {},
  )
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), 'https://samples.lotus.net/games/lobby?game=chess')
})

test('/updates/ and its feed carry the posts that are published now, and the built ones when those cannot be had', async () => {
  let conditional = false
  const page = '<div data-update-posts>built posts</div><p>$& rest</p>'
  const env = configuredEnv({
    LOTUS_CITIZENS_ORIGIN: undefined,
    ASSETS: {
      async fetch(request) {
        conditional = request.headers.has('if-none-match')
        const feed = new URL(request.url).pathname.endsWith('.xml')
        return new Response(feed ? 'built feed' : page, { headers: { 'content-type': feed ? 'application/xml' : 'text/html; charset=utf-8', etag: '"built"' } })
      },
    },
  })
  const get = async (path, upstream, method = 'GET') => {
    let asked = 0
    const response = await withMockFetch(async (url, init) => {
      asked++
      assert.equal(String(url), 'https://citizens.lotus.net/api/v1/updates')
      assert.equal(new Headers(init.headers).get('cookie'), null)
      return upstream()
    }, () => withMockHTMLRewriter(MockHTMLRewriter, () => worker.fetch(
      new Request(SITE_ORIGIN + path, { method, headers: { cookie: 'a=b', 'if-none-match': '"built"' } }), env)))
    return { response, text: await response.text(), asked }
  }
  const live = () => Response.json({ html: '<article id="new">$& now</article>', feed: '<?xml live' })

  for (const path of ['/updates/', '/ja/updates/']) {
    const { response, text } = await get(path, live)
    assert.equal(text, '<div data-update-posts><article id="new">$& now</article></div><p>$& rest</p>')
    assert.equal(conditional, false)
    assert.equal(response.headers.get('etag'), null)
    assert.equal(response.headers.get('cache-control'), 'public, max-age=60')
  }
  const feed = await get('/updates/feed.xml', live)
  assert.equal(feed.text, '<?xml live')
  assert.match(feed.response.headers.get('content-type'), /^application\/rss\+xml/)

  for (const upstream of [() => { throw new Error('down') }, () => new Response('', { status: 503 }), () => new Response('<html>'), () => Response.json({ html: 1 })]) {
    assert.equal((await get('/updates/', upstream)).text, page)
    assert.equal((await get('/updates/feed.xml', upstream)).text, 'built feed')
  }
  for (const path of ['/updates/unsubscribe/', '/xx/updates/']) assert.equal((await get(path, live)).asked, 0)
  assert.equal((await get('/updates/', live, 'HEAD')).asked, 0)
})
