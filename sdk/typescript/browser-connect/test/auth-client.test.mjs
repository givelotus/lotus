import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  signAuthChallenge,
} from '../dist/index.js'
import {
  WalletConnectClientError,
  disconnectWallet,
  requestWalletAuth,
} from '../dist/client.js'
import { createAuthChallenge } from '../dist/server.js'
import { parseOriginDeliveryHint } from '../dist/wallet-transport.js'

function createMockBrowserWindow(options = {}) {
  const listeners = new Map()
  const posted = []
  const opened = []
  const win = {
    location: { origin: options.origin ?? 'https://app.example' },
    navigator: {
      userActivation: { isActive: options.userActive ?? true },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatchEvent(event) {
      if (event.type === 'browser-connect:probe' && options.hasExtension) {
        event.preventDefault()
      }
      for (const fn of [...(listeners.get(event.type) ?? [])]) {
        fn(event)
      }
      return !event.defaultPrevented
    },
    postMessage(msg, targetOrigin, transfer) {
      posted.push({ msg, targetOrigin, transfer })
      options.onPostMessage?.(msg, targetOrigin, transfer, win, emit)
    },
    open(url, target, features) {
      opened.push({ url, target, features })
      return options.onOpen ? options.onOpen(url, target, features, emit) : null
    },
  }
  win.top = options.inIframe ? {} : win

  function emit(type, event) {
    for (const fn of [...(listeners.get(type) ?? [])]) {
      fn(event)
    }
  }
  return { win, listeners, posted, opened, emit }
}

describe('hardened de-branded client (C5, C6, C7)', () => {
  it('enforces synchronous top-level, userActivation, explicit walletUrl, and probe gates', async () => {
    const prevWindow = globalThis.window
    const ch = createAuthChallenge({ origin: 'https://app.example' })
    try {
      // 1. Reject iframe
      globalThis.window = createMockBrowserWindow({ inIframe: true }).win
      await assert.rejects(
        () => requestWalletAuth({ challenge: ch, walletUrl: 'https://wallet.example' }),
        err => err instanceof WalletConnectClientError && err.code === 'origin_mismatch',
      )

      // 2. Reject missing user activation
      globalThis.window = createMockBrowserWindow({ userActive: false }).win
      await assert.rejects(
        () => requestWalletAuth({ challenge: ch, walletUrl: 'https://wallet.example' }),
        err => err instanceof WalletConnectClientError && err.code === 'invalid_request',
      )

      // 3. Reject missing walletUrl for 'web' and 'auto' (no DEFAULT_VASE_WEB_URL fallback)
      globalThis.window = createMockBrowserWindow().win
      await assert.rejects(
        () => requestWalletAuth({ challenge: ch, transport: 'web' }),
        err => err instanceof WalletConnectClientError && err.code === 'invalid_request',
      )
      await assert.rejects(
        () => requestWalletAuth({ challenge: ch, transport: 'auto' }),
        err => err instanceof WalletConnectClientError && err.code === 'invalid_request',
      )

      // 4. 'extension' fails immediately with 'unavailable' when probe is not canceled
      globalThis.window = createMockBrowserWindow({ hasExtension: false }).win
      await assert.rejects(
        () => requestWalletAuth({ challenge: ch, transport: 'extension' }),
        err => err instanceof WalletConnectClientError && err.code === 'unavailable',
      )
    } finally {
      globalThis.window = prevWindow
    }
  })

  it('names the requested chains in the popup address, after the origin hint a wallet without them still reads', async () => {
    const prevWindow = globalThis.window
    const { win, opened } = createMockBrowserWindow({ hasExtension: false })
    globalThis.window = win
    try {
      const chains = ['bip122:00000003bcd153666757a5cfe795200b', 'bip122:00000000000079514549e150a0954d63']
      await assert.rejects(
        () => requestWalletAuth({ challenge: createAuthChallenge({ origin: 'https://app.example' }), transport: 'web', walletUrl: 'https://wallet.example', requestedChains: chains }),
        err => err instanceof WalletConnectClientError && err.code === 'popup_blocked',
      )
      assert.equal(opened[0].url,
        'https://wallet.example/connect#origin=https%3A%2F%2Fapp.example&chains=bip122%3A00000003bcd153666757a5cfe795200b,bip122%3A00000000000079514549e150a0954d63')
      const hash = new URL(opened[0].url).hash
      assert.equal(parseOriginDeliveryHint(hash), 'https://app.example')
      assert.deepEqual(new URLSearchParams(hash.slice(1)).get('chains').split(','), chains)
    } finally {
      globalThis.window = prevWindow
    }
  })

  it('opens web popup synchronously with target "" and #origin hint before async challenge factory, and preserves popup on account_unsupported', async () => {
    const prevWindow = globalThis.window
    const order = []
    let popupClosed = false
    const { win, opened, listeners } = createMockBrowserWindow({
      hasExtension: false,
      onOpen(url, target, _features, emit) {
        order.push('window.open')
        assert.equal(target, '', 'Must use empty target "" (never vase-connect)')
        assert.equal(url, 'https://wallet.example/connect#origin=https%3A%2F%2Fapp.example')
        const popup = {
          get closed() {
            return popupClosed
          },
          close() {
            popupClosed = true
          },
          postMessage(_msg, _origin, ports) {
            const port = ports[0]
            port.start()
            port.postMessage({
              protocol: BROWSER_CONNECT_PROTOCOL,
              type: 'handshake-ack',
              methods: ['wallet_authenticate'],
              authTag: BROWSER_CONNECT_AUTH_SCHEME,
            })
            port.onmessage = ({ data }) => {
              port.postMessage({
                protocol: BROWSER_CONNECT_PROTOCOL,
                id: data.id,
                error: {
                  code: 'account_unsupported',
                  message: 'Recover your Rapture account to enable sign-in.',
                },
              })
            }
          },
        }
        // First emit forged isTrusted: false wallet-ready (must be ignored)
        setTimeout(() => {
          emit('message', {
            isTrusted: false,
            source: popup,
            origin: 'https://wallet.example',
            data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'wallet-ready' },
          })
          emit('message', {
            isTrusted: true,
            source: popup,
            origin: 'https://wallet.example',
            data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'wallet-ready' },
          })
        }, 10)
        return popup
      },
    })
    globalThis.window = win
    try {
      await assert.rejects(
        () =>
          requestWalletAuth({
            transport: 'auto',
            walletUrl: 'https://wallet.example',
            walletName: 'Rapture',
            challenge: async () => {
              order.push('challenge-factory')
              await new Promise(r => setTimeout(r, 15))
              return createAuthChallenge({ origin: 'https://app.example' })
            },
          }),
        err => err instanceof WalletConnectClientError && err.code === 'account_unsupported',
      )
      assert.deepEqual(order, ['window.open', 'challenge-factory'])
      assert.equal(opened.length, 1)
      // Critical C5/C6 invariant: popup MUST remain open on 'account_unsupported'
      assert.equal(popupClosed, false, 'client.ts MUST NOT call popup.close() on account_unsupported')
      assert.equal(listeners.get('message')?.size ?? 0, 0)
      assert.equal(listeners.get('pagehide')?.size ?? 0, 0)
    } finally {
      globalThis.window = prevWindow
    }
  })

  it('disambiguates co-installed extensions via handshake-discover / handshake-offer -> targeted handshake-init and checks result fields', async () => {
    const prevWindow = globalThis.window
    const seed = new Uint8Array(32).fill(0x55)
    const origin = 'https://app.example'
    const ch = createAuthChallenge({ origin })
    const initMessages = []
    let seenOffers = []

    const { win } = createMockBrowserWindow({
      origin,
      hasExtension: true,
      onPostMessage(msg, _targetOrigin, transfer, w, emit) {
        if (msg.type === 'handshake-discover') {
          // No port transferred during discovery
          assert.equal(transfer, undefined)
          // Untrusted forged offer must be ignored
          emit('message', {
            isTrusted: false,
            source: w,
            origin,
            data: {
              protocol: BROWSER_CONNECT_PROTOCOL,
              type: 'handshake-offer',
              discoveryId: msg.discoveryId,
              walletId: 'evil-spoof',
              name: 'Evil',
            },
          })
          // Two real co-installed extensions reply
          for (const offer of [
            { walletId: 'vase-ext', name: 'Vase' },
            { walletId: 'rapture-ext', name: 'Rapture' },
          ]) {
            emit('message', {
              isTrusted: true,
              source: w,
              origin,
              data: {
                protocol: BROWSER_CONNECT_PROTOCOL,
                type: 'handshake-offer',
                discoveryId: msg.discoveryId,
                ...offer,
              },
            })
          }
        } else if (msg.type === 'handshake-init') {
          initMessages.push(msg)
          const port = transfer[0]
          port.start()
          port.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            type: 'handshake-ack',
            methods: ['wallet_authenticate', 'wallet_disconnect'],
            authTag: BROWSER_CONNECT_AUTH_SCHEME,
          })
          port.onmessage = ({ data }) => {
            if (data.method === 'wallet_disconnect') {
              port.postMessage({
                protocol: BROWSER_CONNECT_PROTOCOL,
                id: data.id,
                result: { disconnected: true },
              })
              return
            }
            const signed = signAuthChallenge({
              seed,
              origin,
              nonce: data.nonce,
              issuedAt: data.issuedAt,
              expiresAt: data.expiresAt,
              action: data.action,
            })
            port.postMessage({
              protocol: BROWSER_CONNECT_PROTOCOL,
              id: data.id,
              result: signed,
            })
          }
        }
      },
    })

    globalThis.window = win
    try {
      const result = await requestWalletAuth({
        challenge: ch,
        transport: 'extension',
        offerTimeoutMs: 30,
        selectWallet: offers => {
          seenOffers = offers
          return 'rapture-ext'
        },
      })
      assert.deepEqual(
        seenOffers.map(o => o.walletId),
        ['vase-ext', 'rapture-ext'],
      )
      assert.equal(initMessages.length, 1)
      assert.equal(initMessages[0].targetWalletId, 'rapture-ext')
      assert.equal(result.origin, origin)
      assert.equal(result.nonce, ch.nonce)

      await disconnectWallet({
        transport: 'extension',
        preferredWalletId: 'rapture-ext',
        offerTimeoutMs: 30,
      })
    } finally {
      globalThis.window = prevWindow
    }
  })

  it('rejects mismatched result fields in checkResult and aborts on pagehide/popstate/hashchange', async () => {
    const prevWindow = globalThis.window
    const seed = new Uint8Array(32).fill(0x77)
    const origin = 'https://app.example'
    const ch = createAuthChallenge({ origin })

    // 1. Mismatched origin in returned proof is rejected
    const mock1 = createMockBrowserWindow({
      origin,
      hasExtension: true,
      onPostMessage(msg, _t, transfer) {
        if (msg.type === 'handshake-init') {
          const port = transfer[0]
          port.start()
          port.postMessage({
            protocol: BROWSER_CONNECT_PROTOCOL,
            type: 'handshake-ack',
            methods: ['wallet_authenticate'],
          })
          port.onmessage = ({ data }) => {
            const wrong = signAuthChallenge({
              seed,
              origin: 'https://other.example',
              nonce: data.nonce,
              issuedAt: data.issuedAt,
              expiresAt: data.expiresAt,
            })
            port.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, id: data.id, result: wrong })
          }
        }
      },
    })
    globalThis.window = mock1.win
    try {
      await assert.rejects(
        () => requestWalletAuth({ challenge: ch, transport: 'extension', offerTimeoutMs: 20 }),
        err => err instanceof WalletConnectClientError && err.code === 'invalid_request',
      )
    } finally {
      globalThis.window = prevWindow
    }

    // 2. Navigation (pagehide) aborts pending web popup request and closes popup
    let popupClosed = false
    const mock2 = createMockBrowserWindow({
      origin,
      hasExtension: false,
      onOpen() {
        return {
          get closed() {
            return popupClosed
          },
          close() {
            popupClosed = true
          },
          postMessage() {},
        }
      },
    })
    globalThis.window = mock2.win
    try {
      const pending = requestWalletAuth({
        challenge: ch,
        transport: 'web',
        walletUrl: 'https://wallet.example',
      })
      setTimeout(() => mock2.emit('pagehide', {}), 15)
      await assert.rejects(
        () => pending,
        err => err instanceof WalletConnectClientError && err.code === 'disconnected',
      )
      assert.equal(popupClosed, true)
    } finally {
      globalThis.window = prevWindow
    }
  })
})
