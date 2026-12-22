import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'

import * as rootEsm from '../dist/index.js'
import * as clientEsm from '../dist/client.js'
import * as walletEsm from '../dist/wallet-entry.js'
import * as serverEsm from '../dist/server.js'
import * as verifyEsm from '../dist/verify.js'

const require = createRequire(import.meta.url)

describe('dual ESM + CJS entry point smoke tests (C10, C12)', () => {
  it('loads all 5 entry points via ESM import and CJS require() with full round-trip parity', async () => {
    const rootCjs = require('../dist/cjs/index.js')
    const clientCjs = require('../dist/cjs/client.js')
    const walletCjs = require('../dist/cjs/wallet-entry.js')
    const serverCjs = require('../dist/cjs/server.js')
    const verifyCjs = require('../dist/cjs/verify.js')

    // Verify all expected entry-point exports exist in both ESM and CJS
    for (const [esmMod, cjsMod, names] of [
      [rootEsm, rootCjs, ['parseStrictJson', 'deriveSlip13Identity', 'signAuthChallenge', 'requestWalletAuth', 'connectWallet', 'buildAuthUniversalLink', 'NoWalletExtensionError', 'isNoWalletExtensionError']],
      [clientEsm, clientCjs, ['requestWalletAuth', 'disconnectWallet', 'WalletConnectClientError', 'createWalletConnectMessages', 'createLotusAuthUri', 'connectWallet', 'pay', 'NoWalletExtensionError', 'isNoWalletExtensionError']],
      [walletEsm, walletCjs, ['handleAuthRequest', 'serveAuthPort', 'acceptOpenerHandshake', 'memoryGrantStore', 'deriveSlip13Identity']],
      [serverEsm, serverCjs, ['createAuthChallenge', 'verifyAuth', 'verifyAuthWithStore', 'MemoryChallengeStore', 'MemoryQrSessionStore', 'parseStrictJson']],
      [verifyEsm, verifyCjs, ['verifyAuthResponse', 'hashAuthChallenge', 'taggedHash']],
    ]) {
      for (const name of names) {
        assert.equal(typeof esmMod[name], 'function', `ESM missing ${name}`)
        assert.equal(typeof cjsMod[name], 'function', `CJS missing ${name}`)
      }
    }

    // End-to-end CJS round-trip (sign in CJS, verify in ESM & CJS)
    const seed = new Uint8Array(32).fill(0x2a)
    const origin = 'https://cjs-smoke.example'
    const store = new serverCjs.MemoryChallengeStore()
    const ch = serverCjs.createAuthChallenge({ origin, action: 'login' })
    store.put(ch.nonce, ch)
    const proof = rootCjs.signAuthChallenge({
      seed,
      origin,
      nonce: ch.nonce,
      issuedAt: ch.issuedAt,
      expiresAt: ch.expiresAt,
      action: 'login',
    })
    const verifiedCjs = await serverCjs.verifyAuthWithStore({
      result: JSON.stringify(proof),
      origin,
      store,
      key: n => n,
    })
    assert.equal(verifiedCjs.pubkey, proof.pubkey)
    const verifiedEsm = verifyEsm.verifyAuthResponse(proof, { origin, nonce: ch.nonce })
    assert.equal(verifiedEsm.ok, true)
  })
})
