import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import {
  createSyncSender,
  decodeWalletStateBundle,
  decodeWalletStateBundleFramed,
  encodeWalletStateBundle,
  encodeWalletStateBundleFramed,
  isWalletStateBundleFramed,
  receiveSyncBundle,
  syncSenderConfirm,
  syncSenderHello,
  WALLET_STATE_BUNDLE_MAGIC,
  WalletStateBundleVersionError,
} from '../src/index.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const GOLDEN_VECTORS_PATH = resolve(
  __dirname,
  '../../../../docs/lotus/vectors/wallet-state-bundle-v1.json',
)

interface GoldenVectorFile {
  schema: string
  schemaVersion: number
  minReaderVersion: number
  pairingMagicHex: string
  vectors: Array<{
    name: string
    expectedOutcome: string
    protobufHex: string
    framedHex?: string
    bundle: {
      schema_version: number
      min_reader_version: number
      seed_hex?: string
      contacts?: Array<{
        id: string
        name: string
        payment_code: string
        addresses: string[]
        notes: string
        updated_at_unix_ms: number
      }>
      tx_notes?: Array<{
        txid: string
        note: string
        tags: string[]
        updated_at_unix_ms: number
      }>
      customer_profile?: {
        name: string
        email: string
        phone: string
        shipping_line1: string
        shipping_line2: string
        shipping_city: string
        shipping_region: string
        shipping_postal_code: string
        shipping_country: string
      }
      pending_gifts?: Array<{
        claim_id: string
        txid: string
        vout: number
        amount_atoms: string
        refund_height: number
        refund_privkey_hex: string
        theme: string
        note: string
        delete_token: string
        created_at_unix_ms: number
      }>
      blocked_senders?: string[]
      preferences?: {
        active_network: string
        display_unit: string
        custom_server_url: string
      }
      encrypted_recipe_vault_hex?: string
      exported_at_unix_ms: number
    }
  }>
}

const golden = JSON.parse(
  readFileSync(GOLDEN_VECTORS_PATH, 'utf8'),
) as GoldenVectorFile

test('WalletStateBundle golden vector: full_bundle_roundtrip matches canonical proto3 bytes', () => {
  const vec = golden.vectors.find((v) => v.name === 'full_bundle_roundtrip')
  assert.ok(vec, 'missing full_bundle_roundtrip vector')
  assert.equal(bytesToHex(WALLET_STATE_BUNDLE_MAGIC), golden.pairingMagicHex)

  const b = vec.bundle
  const encoded = encodeWalletStateBundle({
    schemaVersion: b.schema_version,
    minReaderVersion: b.min_reader_version,
    seed: b.seed_hex ? hexToBytes(b.seed_hex) : undefined,
    contacts: b.contacts?.map((c) => ({
      id: c.id,
      name: c.name,
      paymentCode: c.payment_code,
      addresses: c.addresses,
      notes: c.notes,
      updatedAtUnixMs: c.updated_at_unix_ms,
    })),
    txNotes: b.tx_notes?.map((n) => ({
      txid: n.txid,
      note: n.note,
      tags: n.tags,
      updatedAtUnixMs: n.updated_at_unix_ms,
    })),
    customerProfile: b.customer_profile
      ? {
          name: b.customer_profile.name,
          email: b.customer_profile.email,
          phone: b.customer_profile.phone,
          shippingLine1: b.customer_profile.shipping_line1,
          shippingLine2: b.customer_profile.shipping_line2,
          shippingCity: b.customer_profile.shipping_city,
          shippingRegion: b.customer_profile.shipping_region,
          shippingPostalCode: b.customer_profile.shipping_postal_code,
          shippingCountry: b.customer_profile.shipping_country,
        }
      : undefined,
    pendingGifts: b.pending_gifts?.map((g) => ({
      claimId: g.claim_id,
      txid: g.txid,
      vout: g.vout,
      amountAtoms: BigInt(g.amount_atoms),
      refundHeight: g.refund_height,
      refundPrivkey: hexToBytes(g.refund_privkey_hex),
      theme: g.theme,
      note: g.note,
      deleteToken: g.delete_token,
      createdAtUnixMs: g.created_at_unix_ms,
    })),
    blockedSenders: b.blocked_senders,
    preferences: b.preferences
      ? {
          activeNetwork: b.preferences.active_network,
          displayUnit: b.preferences.display_unit,
          customServerUrl: b.preferences.custom_server_url,
        }
      : undefined,
    encryptedRecipeVault: b.encrypted_recipe_vault_hex
      ? hexToBytes(b.encrypted_recipe_vault_hex)
      : undefined,
    exportedAtUnixMs: b.exported_at_unix_ms,
  })

  assert.equal(bytesToHex(encoded), vec.protobufHex)

  const decoded = decodeWalletStateBundle(hexToBytes(vec.protobufHex))
  assert.equal(decoded.schemaVersion, 1)
  assert.equal(decoded.minReaderVersion, 1)
  assert.equal(bytesToHex(decoded.seed!), b.seed_hex)
  assert.equal(decoded.contacts.length, 1)
  assert.equal(decoded.contacts[0]!.id, 'contact-alice-1')
  assert.equal(decoded.contacts[0]!.name, 'Alice')
  assert.equal(decoded.contacts[0]!.addresses.length, 2)
  assert.equal(decoded.contacts[0]!.notes, 'Coffee & lunch splits')
  assert.equal(decoded.contacts[0]!.updatedAtUnixMs, 1796843472000)
  assert.equal(decoded.txNotes.length, 1)
  assert.deepEqual(decoded.txNotes[0]!.tags, ['Expense', 'Food'])
  assert.equal(decoded.customerProfile?.shippingCountry, 'US')
  assert.equal(decoded.pendingGifts.length, 1)
  assert.equal(decoded.pendingGifts[0]!.amountAtoms, 5000000000n)
  assert.equal(decoded.pendingGifts[0]!.refundHeight, 150000)
  assert.equal(decoded.blockedSenders.length, 2)
  assert.equal(decoded.preferences?.activeNetwork, 'lotus-public-testnet-2')
  assert.equal(decoded.preferences?.displayUnit, 'XPI')
  assert.equal(
    bytesToHex(decoded.encryptedRecipeVault!),
    b.encrypted_recipe_vault_hex,
  )
  assert.equal(decoded.exportedAtUnixMs, 1796843473000)

  // Framed ("VSB\x01" + protobuf) round-trip
  const framed = encodeWalletStateBundleFramed(decoded)
  assert.equal(bytesToHex(framed), vec.framedHex)
  assert.equal(isWalletStateBundleFramed(framed), true)
  const decodedFramed = decodeWalletStateBundleFramed(framed)
  assert.equal(bytesToHex(encodeWalletStateBundle(decodedFramed)), vec.protobufHex)
})

test('WalletStateBundle golden vector: unknown_field_99_skip degrades gracefully', () => {
  const vec = golden.vectors.find((v) => v.name === 'unknown_field_99_skip')
  assert.ok(vec, 'missing unknown_field_99_skip vector')

  const decoded = decodeWalletStateBundle(hexToBytes(vec.protobufHex))
  assert.equal(decoded.schemaVersion, 1)
  assert.equal(decoded.minReaderVersion, 1)
  assert.equal(decoded.exportedAtUnixMs, 1796843473000)
  assert.deepEqual(decoded.contacts, [])
})

test('WalletStateBundle golden vector: min_reader_version_2_reject throws WalletStateBundleVersionError', () => {
  const vec = golden.vectors.find(
    (v) => v.name === 'min_reader_version_2_reject',
  )
  assert.ok(vec, 'missing min_reader_version_2_reject vector')

  assert.throws(
    () => decodeWalletStateBundle(hexToBytes(vec.protobufHex)),
    (err: unknown) => {
      assert.ok(err instanceof WalletStateBundleVersionError)
      assert.equal(err.minReaderVersion, 2)
      assert.equal(err.supportedVersion, 1)
      return true
    },
  )
})

test('CPace sync pairing transports VSB\\x01 binary WalletStateBundle end-to-end', async () => {
  const seed = new Uint8Array(32).fill(0x42)
  const framed = encodeWalletStateBundleFramed({
    seed,
    contacts: [
      {
        id: 'c1',
        name: 'Bob',
        addresses: ['txpi1bob'],
        notes: 'Friend',
        updatedAtUnixMs: 1796843474000,
      },
    ],
    exportedAtUnixMs: 1796843474000,
  })

  let senderState = createSyncSender(framed, {
    appDomain: 'vase-pair/v1',
    pin: '654321',
  })

  const received = await receiveSyncBundle(
    '654321',
    async (type, payload) => {
      if (type === 'pair-hello') {
        const next = syncSenderHello(senderState)
        assert.ok(next.state)
        senderState = next.state
        return next.reply
      }
      const next = syncSenderConfirm(senderState, payload)
      return next.reply
    },
    { appDomain: 'vase-pair/v1' },
  )

  assert.equal(received.ok, true)
  if (!received.ok) return
  assert.ok(received.bundle instanceof Uint8Array)
  assert.equal(isWalletStateBundleFramed(received.bundle), true)
  const decoded = decodeWalletStateBundleFramed(received.bundle)
  assert.equal(bytesToHex(decoded.seed!), bytesToHex(seed))
  assert.equal(decoded.contacts[0]!.name, 'Bob')
})
