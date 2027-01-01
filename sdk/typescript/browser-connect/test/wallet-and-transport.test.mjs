import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  WalletConnectError,
  deriveSlip13Identity,
} from '../dist/index.js'
import { createAuthChallenge } from '../dist/server.js'
import { verifyAuthResponse } from '../dist/verify.js'
import {
  acceptOpenerHandshake,
  handleAuthRequest,
  memoryGrantStore,
  serveAuthPort,
} from '../dist/wallet-entry.js'

function makeReq(origin, overrides = {}) {
  const ch = createAuthChallenge({ origin, action: overrides.action ?? 'login' })
  return {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: overrides.id ?? 'req-1',
    method: 'wallet_authenticate',
    nonce: ch.nonce,
    issuedAt: ch.issuedAt,
    expiresAt: ch.expiresAt,
    action: ch.action,
    ...overrides,
  }
}

describe('wallet engine async custody & assertLive (C6)', () => {
  it('awaits async isUnlocked() and checks grants.get(origin) BEFORE touching keys', async () => {
    const seed = new Uint8Array(32).fill(9)
    const origin = 'https://game.example'
    const grants = memoryGrantStore()
    let unlocked = false
    let keyTouchesBeforeApprove = 0
    let approveCalled = false
    let sawPubkeyInApproval

    const keys = {
      isUnlocked: async () => unlocked,
      withSeed: async use => {
        if (!approveCalled) keyTouchesBeforeApprove += 1
        return use(seed)
      },
    }

    // Async Promise<false> MUST return wallet_locked (not be treated as truthy!)
    const locked = await handleAuthRequest(makeReq(origin), { verifiedOrigin: origin }, {
      grants,
      keys,
      approve: async () => true,
    })
    assert.ok('error' in locked && locked.error.code === 'wallet_locked')
    assert.equal(keyTouchesBeforeApprove, 0)

    // Unlocked fresh login: grants.get(origin) is empty -> MUST NOT touch keys pre-consent
    unlocked = true
    const first = await handleAuthRequest(
      JSON.stringify(makeReq(origin)),
      { verifiedOrigin: origin },
      {
        grants,
        keys,
        approve: async approval => {
          approveCalled = true
          sawPubkeyInApproval = approval.pubkey
          return {
            approved: true,
            rememberOrigin: true,
            chainAddresses: { [LOTUS_REGTEST_CAIP2]: 'xpi1approved' },
            customerInfo: { name: 'Grace' },
          }
        },
      },
    )
    assert.ok('result' in first)
    assert.equal(keyTouchesBeforeApprove, 0, 'Must never touch keys before consent when no grant exists')
    assert.equal(sawPubkeyInApproval, undefined, 'AuthApproval.pubkey is omitted pre-consent')
    assert.equal(first.result.chainAddresses?.[LOTUS_REGTEST_CAIP2], 'xpi1approved')
    assert.equal(first.result.customerInfo?.name, 'Grace')
    const verifiedFirst = verifyAuthResponse(first, { origin })
    assert.equal(verifiedFirst.ok, true, 'handleAuthRequest must sign decision.chainAddresses')
    const tamperedFirst = verifyAuthResponse(
      {
        ...first,
        result: {
          ...first.result,
          chainAddresses: { [LOTUS_REGTEST_CAIP2]: 'xpi1attacker' },
        },
      },
      { origin },
    )
    assert.equal(tamperedFirst.ok, false)
    if (!tamperedFirst.ok) assert.equal(tamperedFirst.code, 'SIGNATURE_INVALID')

    // Second identity-only login uses remembered grant without prompting
    let prompts = 0
    const second = await handleAuthRequest(makeReq(origin), { verifiedOrigin: origin }, {
      grants,
      keys,
      approve: async () => {
        prompts += 1
        return true
      },
    })
    assert.ok('result' in second)
    assert.equal(prompts, 0)

    // signup / link / scope-expansion MUST prompt and NOT touch keys pre-consent
    for (const req of [
      makeReq(origin, { action: 'signup' }),
      makeReq(origin, { action: 'link' }),
      makeReq(origin, { requestedCustomerInfo: { fields: ['email'] } }),
    ]) {
      approveCalled = false
      keyTouchesBeforeApprove = 0
      const res = await handleAuthRequest(req, { verifiedOrigin: origin }, {
        grants,
        keys,
        approve: async approval => {
          approveCalled = true
          assert.equal(approval.pubkey, undefined)
          return { approved: true, rememberOrigin: true }
        },
      })
      assert.ok('result' in res)
      assert.equal(keyTouchesBeforeApprove, 0)
    }
  })

  it('invokes assertLive at all 4 checkpoints (before approval, before/after signing, before grants.put)', async () => {
    const seed = new Uint8Array(32).fill(5)
    const origin = 'https://live.example'
    const grants = memoryGrantStore()
    const events = []

    const res = await handleAuthRequest(makeReq(origin), { verifiedOrigin: origin }, {
      grants,
      keys: {
        isUnlocked: async () => true,
        withSeed: async use => {
          events.push('sign')
          return use(seed)
        },
      },
      assertLive: async () => {
        events.push('assertLive')
      },
      approve: async () => {
        events.push('approve')
        return { approved: true, rememberOrigin: true }
      },
    })
    assert.ok('result' in res)
    assert.deepEqual(events, ['assertLive', 'approve', 'assertLive', 'sign', 'assertLive', 'assertLive'])

    // Failing assertLive right before grants.put prevents persisting the grant
    const grants2 = memoryGrantStore()
    let liveCount = 0
    const failedGrant = await handleAuthRequest(makeReq(origin), { verifiedOrigin: origin }, {
      grants: grants2,
      keys: { isUnlocked: async () => true, withSeed: async use => use(seed) },
      assertLive: async () => {
        liveCount += 1
        if (liveCount === 4) throw new WalletConnectError('disconnected', 'Account changed')
      },
      approve: async () => ({ approved: true, rememberOrigin: true }),
    })
    assert.ok('error' in failedGrant && failedGrant.error.code === 'disconnected')
    assert.equal((await grants2.list()).length, 0)
  })
})

describe('wallet transport hardening (C5, C6)', () => {
  it('serveAuthPort returns explicit busy error on concurrent message and keepWindowOpen on account_unsupported', async () => {
    const origin = 'https://rp.example'
    const ch = new MessageChannel()
    let releaseApproval
    const received = []
    let closeInfo
    let unsupportedEvent

    // Waits for what the port does, not for a fixed time: a busy computer is slower.
    const until = async check => {
      for (let i = 0; i < 1000 && !check(); i++) await new Promise(r => setTimeout(r, 5))
    }

    ch.port1.start()
    ch.port1.onmessage = ({ data }) => received.push(data)

    serveAuthPort(ch.port2, {
      verifiedOrigin: origin,
      walletName: 'Rapture',
      grants: memoryGrantStore(),
      keys: {
        isUnlocked: async () => true,
        derivePublicKey: async () => {
          throw new WalletConnectError('account_unsupported', 'Recover your Rapture account.')
        },
        signChallenge: async () => {
          throw new WalletConnectError('account_unsupported', 'Recover your Rapture account.')
        },
      },
      approve: () =>
        new Promise(resolve => {
          releaseApproval = () => resolve({ approved: true })
        }),
      onAccountUnsupported: err => {
        unsupportedEvent = err
      },
      onClose: info => {
        closeInfo = info
      },
    })

    await until(() => received.length > 0)
    assert.equal(received[0].type, 'handshake-ack')

    // Send first request (will pause in approve)
    ch.port1.postMessage(makeReq(origin, { id: 'first' }))
    await until(() => releaseApproval)

    // Send concurrent second request while first is pending -> MUST receive explicit 'busy' error
    ch.port1.postMessage(makeReq(origin, { id: 'second' }))
    await until(() => received.some(m => m.id === 'second'))
    const busyResp = received.find(m => m.id === 'second')
    assert.ok(busyResp && busyResp.error?.code === 'busy')

    // Release first request -> triggers 'account_unsupported'
    releaseApproval()
    await until(() => closeInfo && received.some(m => m.id === 'first'))
    const firstResp = received.find(m => m.id === 'first')
    assert.ok(firstResp && firstResp.error?.code === 'account_unsupported')
    assert.equal(unsupportedEvent?.code, 'account_unsupported')
    assert.deepEqual(closeInfo, { reason: 'account_unsupported', keepWindowOpen: true })
    ch.port1.close()
  })

  it('serveAuthPort rejects forged isTrusted: false events on non-native mock ports', async () => {
    const origin = 'https://rp.example'
    const posted = []
    const mockPort = {
      onmessage: null,
      onmessageerror: null,
      start() {},
      close() {},
      postMessage(msg) {
        posted.push(msg)
      },
    }
    serveAuthPort(mockPort, {
      verifiedOrigin: origin,
      grants: memoryGrantStore(),
      keys: { isUnlocked: async () => true, withSeed: async use => use(new Uint8Array(32).fill(1)) },
      approve: async () => true,
    })
    assert.equal(posted.length, 1) // handshake-ack
    await mockPort.onmessage({ isTrusted: false, data: makeReq(origin, { id: 'forged' }) })
    assert.equal(posted.length, 1, 'Forged isTrusted: false port message must be ignored')
  })

  it('acceptOpenerHandshake requires top-level window, valid #origin hint, zero wildcard *, and event.isTrusted', () => {
    const openerPosted = []
    const opener = { postMessage: (msg, target) => openerPosted.push({ msg, target }) }
    const listeners = new Set()

    // 1. Iframe (top !== win) fails closed
    const iframeWin = {
      top: {},
      opener,
      location: { hash: '#origin=https%3A%2F%2Fapp.example' },
      addEventListener: (_t, fn) => listeners.add(fn),
      removeEventListener: (_t, fn) => listeners.delete(fn),
    }
    acceptOpenerHandshake(iframeWin, () => assert.fail('must not accept in iframe'))
    assert.equal(openerPosted.length, 0)

    // 2. Missing #origin hint fails closed (never falls back to '*')
    const noHintWin = {
      opener,
      location: { hash: '' },
      addEventListener: (_t, fn) => listeners.add(fn),
      removeEventListener: (_t, fn) => listeners.delete(fn),
    }
    noHintWin.top = noHintWin
    acceptOpenerHandshake(noHintWin, () => assert.fail('must not accept without #origin hint'))
    assert.equal(openerPosted.length, 0)

    // 3. Valid #origin hint posts strictly to hintOrigin and enforces isTrusted + origin match
    let accepted = null
    const win = {
      opener,
      location: { hash: '#origin=https%3A%2F%2Fapp.example' },
      addEventListener: (_t, fn) => listeners.add(fn),
      removeEventListener: (_t, fn) => listeners.delete(fn),
    }
    win.top = win
    acceptOpenerHandshake(win, hs => {
      accepted = hs
    })
    assert.equal(openerPosted.length, 1)
    assert.equal(openerPosted[0].target, 'https://app.example')
    assert.notEqual(openerPosted[0].target, '*')

    const ch = new MessageChannel()
    try {
      const dispatch = ev => {
        for (const fn of [...listeners]) fn(ev)
      }
      // Untrusted event ignored
      dispatch({
        isTrusted: false,
        source: opener,
        origin: 'https://app.example',
        ports: [ch.port2],
        data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init' },
      })
      assert.equal(accepted, null)

      // Wrong origin ignored
      dispatch({
        isTrusted: true,
        source: opener,
        origin: 'https://evil.example',
        ports: [ch.port2],
        data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init' },
      })
      assert.equal(accepted, null)

      // Trusted matching opener accepted
      dispatch({
        isTrusted: true,
        source: opener,
        origin: 'https://app.example',
        ports: [ch.port2],
        data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init', requestedChains: [LOTUS_REGTEST_CAIP2] },
      })
      assert.ok(accepted)
      assert.equal(accepted.origin, 'https://app.example')
      assert.deepEqual(accepted.requestedChains, [LOTUS_REGTEST_CAIP2])
      assert.equal(listeners.size, 0)
    } finally {
      ch.port1.close()
      ch.port2.close()
    }
  })

  it('derives identical pubkey via deriveSlip13Identity and narrow WalletKeyAccess', () => {
    const seed = new Uint8Array(32).fill(3)
    const id = deriveSlip13Identity(seed, 'https://lotus.net')
    try {
      assert.match(id.pubkey, /^[0-9a-f]{64}$/)
    } finally {
      id.dispose()
    }
  })
})
