import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildAccountSyncBundle,
  MAX_MUTED_CONTACTS,
  sanitizePortableSyncSettings,
  sanitizeRelayBaseUrl,
  SYNC_BUNDLE_VERSION,
  validateAccountSyncBundle,
} from '../src/sync-bundle.ts'

describe('sync-bundle portable settings validation and bundle helpers', () => {
  it('sanitizes relay base URLs and rejects unsafe schemes or credentials', () => {
    assert.equal(
      sanitizeRelayBaseUrl('https://relay.lotus.net///'),
      'https://relay.lotus.net',
    )
    assert.equal(
      sanitizeRelayBaseUrl('http://127.0.0.1:8080/api/'),
      'http://127.0.0.1:8080/api',
    )
    assert.equal(sanitizeRelayBaseUrl('javascript:alert(1)'), undefined)
    assert.equal(
      sanitizeRelayBaseUrl('https://user:pass@relay.lotus.net'),
      undefined,
    )
    assert.equal(sanitizeRelayBaseUrl('not-a-url'), undefined)
    assert.equal(sanitizeRelayBaseUrl(12345), undefined)
  })

  it('strips malformed settings, unknown fields, and wallet inventory data', () => {
    const sanitized = sanitizePortableSyncSettings(
      {
        customRelayBaseUrl: 'https://relay.lotus.net/',
        chainIdentifier: 'lotus-mainnet',
        profileHandle: 'alice_01',
        appearance: {
          colorScheme: 'dark',
          theme: 'lotus',
          locale: 'en-US',
          uiScale: 115,
          extraJunk: 'ignored',
        },
        privacy: {
          notificationFeeThreshold: 0.25,
          allowContactNotificationBypass: false,
          mutedContacts: [
            'xpi1qcontact1',
            'bad address with spaces!',
            'xpi1qcontact1',
          ],
        },
        // Wallet spend inventories must NEVER be accepted
        utxos: [{ txid: 'deadbeef', value: 1000 }],
        nonceCache: { xpi1: 5 },
      },
      {
        validateChainIdentifier: id =>
          id === 'lotus-mainnet' || id === 'lotus-testnet' ? id : undefined,
        allowedThemes: ['lotus', 'brand'],
        allowedLocales: ['en', 'en-US', 'fr'],
        allowedUiScales: [100, 115, 130],
      },
    )

    assert.deepEqual(sanitized, {
      customRelayBaseUrl: 'https://relay.lotus.net',
      chainIdentifier: 'lotus-mainnet',
      profileHandle: 'alice_01',
      appearance: {
        colorScheme: 'dark',
        theme: 'lotus',
        locale: 'en-US',
        uiScale: 115,
      },
      privacy: {
        notificationFeeThreshold: 0.25,
        allowContactNotificationBypass: false,
        mutedContacts: ['xpi1qcontact1'],
      },
    })
    assert.equal('utxos' in sanitized, false)
    assert.equal('nonceCache' in sanitized, false)
  })

  it('rejects malformed appearance, locale, privacy, and oversized muted lists cleanly', () => {
    const many = Array.from(
      { length: MAX_MUTED_CONTACTS + 25 },
      (_, i) => `xpi1qcontact${String(i).padStart(6, '0')}`,
    )
    const sanitized = sanitizePortableSyncSettings(
      {
        chainIdentifier: 'bogus-net',
        profileHandle: 'invalid handle!!',
        appearance: {
          colorScheme: 'neon',
          theme: 'nonexistent',
          locale: 'xx-zz',
          uiScale: 999,
        },
        privacy: {
          notificationFeeThreshold: -5,
          allowContactNotificationBypass: 'yes',
          mutedContacts: many,
        },
      },
      {
        validateChainIdentifier: id =>
          id === 'lotus-mainnet' ? id : undefined,
        allowedThemes: ['lotus'],
        allowedLocales: ['en'],
      },
    )

    assert.equal(sanitized.chainIdentifier, undefined)
    assert.equal(sanitized.profileHandle, undefined)
    assert.equal(sanitized.appearance, undefined)
    assert.equal(sanitized.privacy?.notificationFeeThreshold, undefined)
    assert.equal(sanitized.privacy?.allowContactNotificationBypass, undefined)
    assert.equal(sanitized.privacy?.mutedContacts?.length, MAX_MUTED_CONTACTS)
  })

  it('builds and validates an account sync bundle', () => {
    const bundle = buildAccountSyncBundle({
      accountAddress: 'xpi1qalice000000000000000000000000000000000',
      displayName: 'Alice',
      backupShares: ['ms12share1', 'ms12share2'],
      exportedAtMs: 1_700_000_000_000,
      settings: {
        customRelayBaseUrl: 'https://relay.lotus.net/',
        chainIdentifier: 'lotus-mainnet',
        appearance: {
          colorScheme: 'dark',
          theme: 'lotus',
          locale: 'fr',
          uiScale: 130,
        },
        privacy: {
          notificationFeeThreshold: 0.5,
          allowContactNotificationBypass: false,
        },
      },
    })

    assert.equal(bundle.version, SYNC_BUNDLE_VERSION)
    assert.equal(bundle.customRelayBaseUrl, 'https://relay.lotus.net')

    const validated = validateAccountSyncBundle({
      ...bundle,
      utxos: [{ txid: 'should-be-dropped' }],
    })
    assert.deepEqual(validated, bundle)
    assert.equal(validateAccountSyncBundle({ version: 0 }), null)
    assert.equal(
      validateAccountSyncBundle({
        version: 1,
        exportedAtMs: 123,
        accountAddress: 'xpi1q',
        displayName: 'A',
        backupShares: [],
      }),
      null,
    )
  })
})
