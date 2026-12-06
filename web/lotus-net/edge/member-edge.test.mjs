import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import worker from './member-edge.mjs'

const VALID_SECRET = 'A'.repeat(43)
const SITE_ORIGIN = 'https://lotus.net'
const CITIZENS_ORIGIN = 'https://citizens-origin.lotus.net'

function enabledEnv(overrides = {}) {
  return {
    LOTUS_MEMBER_EDGE_ENABLED: '1',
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

test('_routes.json only intercepts /api and /citizens routes', async () => {
  const routes = JSON.parse(await readFile(new URL('./_routes.json', import.meta.url), 'utf8'))
  assert.equal(routes.version, 1)
  assert.deepEqual(routes.include, ['/api', '/api/*', '/citizens', '/citizens/*'])
  assert.deepEqual(routes.exclude, [])
})

test('disabled mode returns 503 no-store for /api/member and passes /citizens/ to ASSETS', async () => {
  let upstreamCalled = false
  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json({ ok: true })
  }, async () => {
    const disabledVariants = [
      enabledEnv({ LOTUS_MEMBER_EDGE_ENABLED: '0' }),
      enabledEnv({ LOTUS_MEMBER_EDGE_ENABLED: undefined }),
      enabledEnv({ LOTUS_CITIZENS_ORIGIN: undefined }),
      enabledEnv({ LOTUS_CITIZENS_ORIGIN: SITE_ORIGIN }),
      enabledEnv({ LOTUS_CITIZENS_EDGE_SECRET: 'too-short' }),
    ]

    for (const env of disabledVariants) {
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

    const pageRes = await worker.fetch(
      new Request(`${SITE_ORIGIN}/citizens/`),
      enabledEnv({ LOTUS_MEMBER_EDGE_ENABLED: '0' }),
    )
    assert.equal(pageRes.status, 200)
    const html = await pageRes.text()
    assert.equal(html.includes('data-citizens-guest'), false)
    assert.equal(pageRes.headers.get('cache-control'), 'public, max-age=300')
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

    const res = await worker.fetch(req, enabledEnv({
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
      const res = await worker.fetch(req, enabledEnv())
      assert.equal(res.status, 404, `expected 404 for ${req.method} ${req.url}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
    assert.equal(upstreamCalled, false)
  })
})

test('enforces Origin and Content-Type on mutations and fails closed without valid CF-Connecting-IP', async () => {
  let upstreamCalled = false
  await withMockFetch(async () => {
    upstreamCalled = true
    return Response.json({ ok: true })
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
      enabledEnv(),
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
      enabledEnv(),
    )
    assert.equal(badContentType.status, 403)
    assert.equal(badContentType.headers.get('cache-control'), 'no-store')

    const missingIp = await worker.fetch(
      new Request(`${SITE_ORIGIN}/api/member`, {
        headers: { 'x-lotus-client-ip': '203.0.113.10' },
      }),
      enabledEnv(),
    )
    assert.equal(missingIp.status, 503)
    assert.equal(missingIp.headers.get('cache-control'), 'no-store')
    assert.equal(upstreamCalled, false)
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
      enabledEnv(),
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
      enabledEnv(),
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
      enabledEnv(),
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
      enabledEnv(),
    )
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), `${SITE_ORIGIN}/citizens/?verified=1`)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  })
})

test('anonymous /citizens/ HTML gets data-citizens-guest=""; authenticated /citizens/ does not', async () => {
  const env = enabledEnv()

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

test('Resend webhook route requires flag, forwards Svix headers, and accepts empty 200 and text/plain errors', async () => {
  const disabledRes = await worker.fetch(
    new Request(`${SITE_ORIGIN}/api/member/webhooks/resend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.20',
        'svix-id': 'msg_123',
        'svix-timestamp': '1700000000',
        'svix-signature': 'v1,abc',
      },
      body: '{"type":"contact.updated"}',
    }),
    enabledEnv(),
  )
  assert.equal(disabledRes.status, 404)

  const env = enabledEnv({ LOTUS_MEMBER_RESEND_WEBHOOK_ENABLED: '1' })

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

test('Sponsorship Stripe webhook route requires flag, forwards Stripe-Signature, and returns JSON no-store', async () => {
  const disabledRes = await worker.fetch(
    new Request(`${SITE_ORIGIN}/api/member/sponsorship/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.21',
        'stripe-signature': 't=1700000000,v1=sig',
      },
      body: '{"id":"evt_1"}',
    }),
    enabledEnv(),
  )
  assert.equal(disabledRes.status, 404)

  const env = enabledEnv({ LOTUS_MEMBER_SPONSORSHIP_WEBHOOK_ENABLED: '1' })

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
      const ok = await worker.fetch(input(target, method), enabledEnv())
      assert.equal(ok.status, 200)
      assert.equal(ok.headers.get('cache-control'), 'no-store')
      assert.equal((await worker.fetch(input(target + '?leak=1', method), enabledEnv())).status, 404)
      assert.equal((await worker.fetch(input(target, method === 'GET' ? 'POST' : 'GET'), enabledEnv())).status, 404)
      assert.equal((await worker.fetch(input(target, method, 'https://unrelated.example.test'), enabledEnv())).status, 403)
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
      const response = await worker.fetch(request(path), enabledEnv())
      assert.equal(response.status, 200)
      assert.deepEqual(response.headers.getSetCookie(), [validCookie])
      assert.equal(seen.at(-1), session + '; ' + ceremony)
    }
    const unrelated = await worker.fetch(request('/api/auth/opaque/login/start'), enabledEnv())
    assert.equal(unrelated.status, 200)
    assert.deepEqual(unrelated.headers.getSetCookie(), [])
    assert.equal(seen.at(-1), session)
    assert.equal((await worker.fetch(request('/api/auth/passkey/login/finish', ceremony + '; ' + ceremony), enabledEnv())).status, 403)
    assert.equal((await worker.fetch(request('/api/auth/passkey/login/finish', '__Host-lotus.passkey_ceremony=wrong'), enabledEnv())).status, 403)
    assert.equal(seen.length, 5)
  })
})

test('forwards /api/member/patreon/callback with OAuth params and rejects unknown params', async () => {
  const env = enabledEnv()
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
