/**
 * Zero-dependency, browser- and extension-safe (no `eval`, no `Function`, CSP-clean)
 * proto3 wire-format encoder/decoder for `lotus.vase.v1.WalletStateBundle`
 * (`proto/vase/wallet_state_bundle.proto`).
 */

export const WALLET_STATE_BUNDLE_SCHEMA_VERSION = 1
export const WALLET_STATE_BUNDLE_MIN_READER_VERSION = 1
export const MAX_WALLET_STATE_BUNDLE_BYTES = 256 * 1024

/** 4-byte wire framing prefix `"VSB\x01"` for Device Pairing protobuf payloads. */
export const WALLET_STATE_BUNDLE_MAGIC = new Uint8Array([0x56, 0x53, 0x42, 0x01])

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })

const WIRE_VARINT = 0
const WIRE_FIXED64 = 1
const WIRE_LENGTH_DELIMITED = 2
const WIRE_START_GROUP = 3
const WIRE_END_GROUP = 4
const WIRE_FIXED32 = 5

const MAX_UINT32 = 0xffff_ffff
const MAX_UINT64 = 0xffff_ffff_ffff_ffffn
const MAX_INT64 = 0x7fff_ffff_ffff_ffffn
const MIN_INT64 = -0x8000_0000_0000_0000n

export class WalletStateBundleVersionError extends Error {
  readonly minReaderVersion: number
  readonly supportedVersion: number

  constructor(minReaderVersion: number, supportedVersion = WALLET_STATE_BUNDLE_SCHEMA_VERSION) {
    super(
      `WalletStateBundle requires reader version ${minReaderVersion}, but this client supports up to version ${supportedVersion}.`,
    )
    this.name = 'WalletStateBundleVersionError'
    this.minReaderVersion = minReaderVersion
    this.supportedVersion = supportedVersion
  }
}

export interface ContactRecord {
  id: string
  name: string
  paymentCode: string
  addresses: string[]
  notes: string
  updatedAtUnixMs: number
}

export interface TxNoteRecord {
  txid: string
  note: string
  tags: string[]
  updatedAtUnixMs: number
}

export interface CustomerProfile {
  name: string
  email: string
  phone: string
  shippingLine1: string
  shippingLine2: string
  shippingCity: string
  shippingRegion: string
  shippingPostalCode: string
  shippingCountry: string
}

export interface PendingGiftRecord {
  claimId: string
  txid: string
  vout: number
  amountAtoms: bigint
  refundHeight: number
  refundPrivkey: Uint8Array
  theme: string
  note: string
  deleteToken: string
  createdAtUnixMs: number
  recipientLabel?: string
}

export interface WalletPreferences {
  activeNetwork: string
  displayUnit: string
  customServerUrl: string
}

export interface WalletStateBundle {
  schemaVersion: number
  minReaderVersion: number
  seed?: Uint8Array
  contacts: ContactRecord[]
  txNotes: TxNoteRecord[]
  customerProfile?: CustomerProfile
  pendingGifts: PendingGiftRecord[]
  blockedSenders: string[]
  preferences?: WalletPreferences
  encryptedRecipeVault?: Uint8Array
  exportedAtUnixMs: number
}

export interface WalletStateBundleInput {
  schemaVersion?: number
  minReaderVersion?: number
  seed?: Uint8Array
  contacts?: ReadonlyArray<Partial<ContactRecord>>
  txNotes?: ReadonlyArray<Partial<TxNoteRecord>>
  customerProfile?: Partial<CustomerProfile>
  pendingGifts?: ReadonlyArray<
    Omit<Partial<PendingGiftRecord>, 'amountAtoms'> & {
      amountAtoms?: bigint | number | string
    }
  >
  blockedSenders?: ReadonlyArray<string>
  preferences?: Partial<WalletPreferences>
  encryptedRecipeVault?: Uint8Array
  exportedAtUnixMs?: number
}

export interface DecodeWalletStateBundleOptions {
  maxBytes?: number
  maxSupportedVersion?: number
}

// ---------------------------------------------------------------------------
// Low-level Proto3 Wire Writer / Reader
// ---------------------------------------------------------------------------

class ProtoWriter {
  private readonly chunks: Uint8Array[] = []
  private totalLength = 0

  private pushBytes(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return
    this.chunks.push(bytes)
    this.totalLength += bytes.byteLength
  }

  writeVarint64(value: bigint): void {
    let v = value
    if (v < 0n) {
      // Standard proto3 two's-complement 64-bit encoding for negative int64.
      v = BigInt.asUintN(64, v)
    }
    const buf: number[] = []
    while (v > 0x7fn) {
      buf.push(Number((v & 0x7fn) | 0x80n))
      v >>= 7n
    }
    buf.push(Number(v))
    this.pushBytes(Uint8Array.from(buf))
  }

  writeVarint32(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > MAX_UINT32) {
      throw new RangeError(`Invalid uint32 value: ${value}`)
    }
    this.writeVarint64(BigInt(value))
  }

  writeTag(fieldNumber: number, wireType: number): void {
    this.writeVarint64(BigInt((fieldNumber << 3) | wireType))
  }

  writeUint32Field(fieldNumber: number, value: number | undefined): void {
    if (value === undefined || value === 0) return
    this.writeTag(fieldNumber, WIRE_VARINT)
    this.writeVarint32(value)
  }

  writeUint64Field(fieldNumber: number, value: bigint | number | string | undefined): void {
    if (value === undefined) return
    const big = typeof value === 'bigint' ? value : BigInt(value)
    if (big < 0n || big > MAX_UINT64) {
      throw new RangeError(`Invalid uint64 value: ${big}`)
    }
    if (big === 0n) return
    this.writeTag(fieldNumber, WIRE_VARINT)
    this.writeVarint64(big)
  }

  writeInt64Field(fieldNumber: number, value: number | bigint | undefined): void {
    if (value === undefined) return
    const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(value))
    if (big < MIN_INT64 || big > MAX_INT64) {
      throw new RangeError(`Invalid int64 value: ${big}`)
    }
    if (big === 0n) return
    this.writeTag(fieldNumber, WIRE_VARINT)
    this.writeVarint64(big)
  }

  writeStringField(fieldNumber: number, value: string | undefined): void {
    if (!value) return
    const encoded = textEncoder.encode(value)
    this.writeTag(fieldNumber, WIRE_LENGTH_DELIMITED)
    this.writeVarint32(encoded.byteLength)
    this.pushBytes(encoded)
  }

  writeBytesField(fieldNumber: number, value: Uint8Array | undefined): void {
    if (!value || value.byteLength === 0) return
    this.writeTag(fieldNumber, WIRE_LENGTH_DELIMITED)
    this.writeVarint32(value.byteLength)
    this.pushBytes(value)
  }

  writeMessageField(fieldNumber: number, payload: Uint8Array): void {
    this.writeTag(fieldNumber, WIRE_LENGTH_DELIMITED)
    this.writeVarint32(payload.byteLength)
    this.pushBytes(payload)
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.totalLength)
    let offset = 0
    for (const chunk of this.chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out
  }
}

class ProtoReader {
  private readonly buf: Uint8Array
  private pos: number
  private readonly end: number

  constructor(buf: Uint8Array, start = 0, end = buf.byteLength) {
    this.buf = buf
    this.pos = start
    this.end = end
  }

  hasMore(): boolean {
    return this.pos < this.end
  }

  readVarint64(): bigint {
    let result = 0n
    let shift = 0n
    for (let i = 0; i < 10; i += 1) {
      if (this.pos >= this.end) {
        throw new Error('Truncated protobuf varint.')
      }
      const byte = this.buf[this.pos++]!
      if (i === 9 && byte > 1) {
        throw new Error('Protobuf varint overflow.')
      }
      result |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) {
        return result
      }
      shift += 7n
    }
    throw new Error('Protobuf varint exceeded 10 bytes.')
  }

  readUint32(): number {
    const raw = this.readVarint64()
    return Number(raw & 0xffff_ffffn)
  }

  readInt64Number(): number {
    const signed = BigInt.asIntN(64, this.readVarint64())
    return Number(signed)
  }

  readTag(): { fieldNumber: number; wireType: number } {
    const tag = this.readVarint64()
    if (tag === 0n || tag > BigInt(MAX_UINT32)) {
      throw new Error('Invalid protobuf field tag.')
    }
    const tagNum = Number(tag)
    const fieldNumber = tagNum >>> 3
    const wireType = tagNum & 0x7
    if (fieldNumber <= 0) {
      throw new Error('Invalid protobuf field number 0.')
    }
    return { fieldNumber, wireType }
  }

  readBytes(): Uint8Array {
    const lenBig = this.readVarint64()
    if (lenBig < 0n || lenBig > BigInt(this.end - this.pos)) {
      throw new Error('Truncated protobuf length-delimited field.')
    }
    const len = Number(lenBig)
    const slice = this.buf.slice(this.pos, this.pos + len)
    this.pos += len
    return slice
  }

  readString(): string {
    const bytes = this.readBytes()
    try {
      return textDecoder.decode(bytes)
    } catch {
      throw new Error('Invalid UTF-8 in protobuf string field.')
    }
  }

  readSubReader(): ProtoReader {
    const lenBig = this.readVarint64()
    if (lenBig < 0n || lenBig > BigInt(this.end - this.pos)) {
      throw new Error('Truncated protobuf embedded message.')
    }
    const len = Number(lenBig)
    const sub = new ProtoReader(this.buf, this.pos, this.pos + len)
    this.pos += len
    return sub
  }

  skipField(wireType: number, depth = 0): void {
    if (depth > 32) {
      throw new Error('Protobuf group nesting depth exceeded.')
    }
    switch (wireType) {
      case WIRE_VARINT:
        this.readVarint64()
        return
      case WIRE_FIXED64:
        if (this.pos + 8 > this.end) throw new Error('Truncated protobuf 64-bit field.')
        this.pos += 8
        return
      case WIRE_LENGTH_DELIMITED: {
        const lenBig = this.readVarint64()
        if (lenBig < 0n || lenBig > BigInt(this.end - this.pos)) {
          throw new Error('Truncated protobuf length-delimited field.')
        }
        this.pos += Number(lenBig)
        return
      }
      case WIRE_START_GROUP: {
        while (this.hasMore()) {
          const inner = this.readTag()
          if (inner.wireType === WIRE_END_GROUP) return
          this.skipField(inner.wireType, depth + 1)
        }
        throw new Error('Unterminated protobuf group.')
      }
      case WIRE_FIXED32:
        if (this.pos + 4 > this.end) throw new Error('Truncated protobuf 32-bit field.')
        this.pos += 4
        return
      default:
        throw new Error(`Unsupported protobuf wire type: ${wireType}`)
    }
  }
}

function expectWireType(actual: number, expected: number, fieldName: string): void {
  if (actual !== expected) {
    throw new Error(`Unexpected wire type ${actual} for ${fieldName} (expected ${expected}).`)
  }
}

// ---------------------------------------------------------------------------
// Message Encoders
// ---------------------------------------------------------------------------

function encodeContactRecord(contact: Partial<ContactRecord>): Uint8Array {
  const w = new ProtoWriter()
  w.writeStringField(1, contact.id)
  w.writeStringField(2, contact.name)
  w.writeStringField(3, contact.paymentCode)
  if (Array.isArray(contact.addresses)) {
    for (const addr of contact.addresses) {
      w.writeStringField(4, addr)
    }
  }
  w.writeStringField(5, contact.notes)
  w.writeInt64Field(6, contact.updatedAtUnixMs)
  return w.finish()
}

function encodeTxNoteRecord(record: Partial<TxNoteRecord>): Uint8Array {
  const w = new ProtoWriter()
  w.writeStringField(1, record.txid)
  w.writeStringField(2, record.note)
  if (Array.isArray(record.tags)) {
    for (const tag of record.tags) {
      w.writeStringField(3, tag)
    }
  }
  w.writeInt64Field(4, record.updatedAtUnixMs)
  return w.finish()
}

function encodeCustomerProfile(profile: Partial<CustomerProfile>): Uint8Array {
  const w = new ProtoWriter()
  w.writeStringField(1, profile.name)
  w.writeStringField(2, profile.email)
  w.writeStringField(3, profile.phone)
  w.writeStringField(4, profile.shippingLine1)
  w.writeStringField(5, profile.shippingLine2)
  w.writeStringField(6, profile.shippingCity)
  w.writeStringField(7, profile.shippingRegion)
  w.writeStringField(8, profile.shippingPostalCode)
  w.writeStringField(9, profile.shippingCountry)
  return w.finish()
}

function encodePendingGiftRecord(
  gift: Omit<Partial<PendingGiftRecord>, 'amountAtoms'> & {
    amountAtoms?: bigint | number | string
  },
): Uint8Array {
  const w = new ProtoWriter()
  w.writeStringField(1, gift.claimId)
  w.writeStringField(2, gift.txid)
  w.writeUint32Field(3, gift.vout)
  w.writeUint64Field(4, gift.amountAtoms)
  w.writeUint32Field(5, gift.refundHeight)
  w.writeBytesField(6, gift.refundPrivkey)
  w.writeStringField(7, gift.theme)
  w.writeStringField(8, gift.note)
  w.writeStringField(9, gift.deleteToken)
  w.writeInt64Field(10, gift.createdAtUnixMs)
  w.writeStringField(11, gift.recipientLabel)
  return w.finish()
}

function encodeWalletPreferences(prefs: Partial<WalletPreferences>): Uint8Array {
  const w = new ProtoWriter()
  w.writeStringField(1, prefs.activeNetwork)
  w.writeStringField(2, prefs.displayUnit)
  w.writeStringField(3, prefs.customServerUrl)
  return w.finish()
}

/**
 * Encodes a `WalletStateBundle` into canonical `proto3` wire bytes.
 * Defaults `schemaVersion` and `minReaderVersion` to `1`.
 */
export function encodeWalletStateBundle(input: WalletStateBundleInput): Uint8Array {
  const w = new ProtoWriter()
  const schemaVersion = input.schemaVersion ?? WALLET_STATE_BUNDLE_SCHEMA_VERSION
  const minReaderVersion = input.minReaderVersion ?? WALLET_STATE_BUNDLE_MIN_READER_VERSION

  w.writeUint32Field(1, schemaVersion)
  w.writeUint32Field(2, minReaderVersion)
  w.writeBytesField(3, input.seed)

  if (Array.isArray(input.contacts)) {
    for (const contact of input.contacts) {
      w.writeMessageField(4, encodeContactRecord(contact))
    }
  }
  if (Array.isArray(input.txNotes)) {
    for (const note of input.txNotes) {
      w.writeMessageField(5, encodeTxNoteRecord(note))
    }
  }
  if (input.customerProfile) {
    const encodedProfile = encodeCustomerProfile(input.customerProfile)
    if (encodedProfile.byteLength > 0) {
      w.writeMessageField(6, encodedProfile)
    }
  }
  if (Array.isArray(input.pendingGifts)) {
    for (const gift of input.pendingGifts) {
      w.writeMessageField(7, encodePendingGiftRecord(gift))
    }
  }
  if (Array.isArray(input.blockedSenders)) {
    for (const sender of input.blockedSenders) {
      w.writeStringField(8, sender)
    }
  }
  if (input.preferences) {
    const encodedPrefs = encodeWalletPreferences(input.preferences)
    if (encodedPrefs.byteLength > 0) {
      w.writeMessageField(9, encodedPrefs)
    }
  }
  w.writeBytesField(10, input.encryptedRecipeVault)
  w.writeInt64Field(11, input.exportedAtUnixMs)

  const bytes = w.finish()
  if (bytes.byteLength > MAX_WALLET_STATE_BUNDLE_BYTES) {
    throw new Error(
      `Encoded WalletStateBundle exceeds maximum size (${bytes.byteLength} > ${MAX_WALLET_STATE_BUNDLE_BYTES} bytes).`,
    )
  }
  return bytes
}

// ---------------------------------------------------------------------------
// Message Decoders
// ---------------------------------------------------------------------------

function decodeContactRecord(r: ProtoReader): ContactRecord {
  const out: ContactRecord = {
    id: '',
    name: '',
    paymentCode: '',
    addresses: [],
    notes: '',
    updatedAtUnixMs: 0,
  }
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag()
    switch (fieldNumber) {
      case 1:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'ContactRecord.id')
        out.id = r.readString()
        break
      case 2:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'ContactRecord.name')
        out.name = r.readString()
        break
      case 3:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'ContactRecord.payment_code')
        out.paymentCode = r.readString()
        break
      case 4:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'ContactRecord.addresses')
        out.addresses.push(r.readString())
        break
      case 5:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'ContactRecord.notes')
        out.notes = r.readString()
        break
      case 6:
        expectWireType(wireType, WIRE_VARINT, 'ContactRecord.updated_at_unix_ms')
        out.updatedAtUnixMs = r.readInt64Number()
        break
      default:
        r.skipField(wireType)
        break
    }
  }
  return out
}

function decodeTxNoteRecord(r: ProtoReader): TxNoteRecord {
  const out: TxNoteRecord = {
    txid: '',
    note: '',
    tags: [],
    updatedAtUnixMs: 0,
  }
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag()
    switch (fieldNumber) {
      case 1:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'TxNoteRecord.txid')
        out.txid = r.readString()
        break
      case 2:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'TxNoteRecord.note')
        out.note = r.readString()
        break
      case 3:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'TxNoteRecord.tags')
        out.tags.push(r.readString())
        break
      case 4:
        expectWireType(wireType, WIRE_VARINT, 'TxNoteRecord.updated_at_unix_ms')
        out.updatedAtUnixMs = r.readInt64Number()
        break
      default:
        r.skipField(wireType)
        break
    }
  }
  return out
}

function decodeCustomerProfile(r: ProtoReader, target?: CustomerProfile): CustomerProfile {
  const out: CustomerProfile = target ?? {
    name: '',
    email: '',
    phone: '',
    shippingLine1: '',
    shippingLine2: '',
    shippingCity: '',
    shippingRegion: '',
    shippingPostalCode: '',
    shippingCountry: '',
  }
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag()
    switch (fieldNumber) {
      case 1:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.name')
        out.name = r.readString()
        break
      case 2:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.email')
        out.email = r.readString()
        break
      case 3:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.phone')
        out.phone = r.readString()
        break
      case 4:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.shipping_line1')
        out.shippingLine1 = r.readString()
        break
      case 5:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.shipping_line2')
        out.shippingLine2 = r.readString()
        break
      case 6:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.shipping_city')
        out.shippingCity = r.readString()
        break
      case 7:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.shipping_region')
        out.shippingRegion = r.readString()
        break
      case 8:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.shipping_postal_code')
        out.shippingPostalCode = r.readString()
        break
      case 9:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'CustomerProfile.shipping_country')
        out.shippingCountry = r.readString()
        break
      default:
        r.skipField(wireType)
        break
    }
  }
  return out
}

function decodePendingGiftRecord(r: ProtoReader): PendingGiftRecord {
  const out: PendingGiftRecord = {
    claimId: '',
    txid: '',
    vout: 0,
    amountAtoms: 0n,
    refundHeight: 0,
    refundPrivkey: new Uint8Array(0),
    theme: '',
    note: '',
    deleteToken: '',
    createdAtUnixMs: 0,
    recipientLabel: '',
  }
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag()
    switch (fieldNumber) {
      case 1:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'PendingGiftRecord.claim_id')
        out.claimId = r.readString()
        break
      case 2:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'PendingGiftRecord.txid')
        out.txid = r.readString()
        break
      case 3:
        expectWireType(wireType, WIRE_VARINT, 'PendingGiftRecord.vout')
        out.vout = r.readUint32()
        break
      case 4:
        expectWireType(wireType, WIRE_VARINT, 'PendingGiftRecord.amount_atoms')
        out.amountAtoms = r.readVarint64()
        break
      case 5:
        expectWireType(wireType, WIRE_VARINT, 'PendingGiftRecord.refund_height')
        out.refundHeight = r.readUint32()
        break
      case 6:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'PendingGiftRecord.refund_privkey')
        out.refundPrivkey = r.readBytes()
        break
      case 7:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'PendingGiftRecord.theme')
        out.theme = r.readString()
        break
      case 8:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'PendingGiftRecord.note')
        out.note = r.readString()
        break
      case 9:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'PendingGiftRecord.delete_token')
        out.deleteToken = r.readString()
        break
      case 10:
        expectWireType(wireType, WIRE_VARINT, 'PendingGiftRecord.created_at_unix_ms')
        out.createdAtUnixMs = r.readInt64Number()
        break
      case 11:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'PendingGiftRecord.recipient_label')
        out.recipientLabel = r.readString()
        break
      default:
        r.skipField(wireType)
        break
    }
  }
  return out
}

function decodeWalletPreferences(r: ProtoReader, target?: WalletPreferences): WalletPreferences {
  const out: WalletPreferences = target ?? {
    activeNetwork: '',
    displayUnit: '',
    customServerUrl: '',
  }
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag()
    switch (fieldNumber) {
      case 1:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletPreferences.active_network')
        out.activeNetwork = r.readString()
        break
      case 2:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletPreferences.display_unit')
        out.displayUnit = r.readString()
        break
      case 3:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletPreferences.custom_server_url')
        out.customServerUrl = r.readString()
        break
      default:
        r.skipField(wireType)
        break
    }
  }
  return out
}

/**
 * Decodes `proto3` wire bytes into a `WalletStateBundle`.
 * Gracefully skips unknown fields (forward compatibility) and throws
 * `WalletStateBundleVersionError` when `min_reader_version > supportedVersion`.
 */
export function decodeWalletStateBundle(
  bytes: Uint8Array,
  options: DecodeWalletStateBundleOptions = {},
): WalletStateBundle {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('WalletStateBundle input must be a Uint8Array.')
  }
  const maxBytes = options.maxBytes ?? MAX_WALLET_STATE_BUNDLE_BYTES
  if (bytes.byteLength > maxBytes) {
    throw new Error(
      `WalletStateBundle exceeds maximum size (${bytes.byteLength} > ${maxBytes} bytes).`,
    )
  }
  const maxSupportedVersion =
    options.maxSupportedVersion ?? WALLET_STATE_BUNDLE_SCHEMA_VERSION

  const out: WalletStateBundle = {
    schemaVersion: 0,
    minReaderVersion: 0,
    contacts: [],
    txNotes: [],
    pendingGifts: [],
    blockedSenders: [],
    exportedAtUnixMs: 0,
  }

  const r = new ProtoReader(bytes)
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag()
    switch (fieldNumber) {
      case 1:
        expectWireType(wireType, WIRE_VARINT, 'WalletStateBundle.schema_version')
        out.schemaVersion = r.readUint32()
        break
      case 2:
        expectWireType(wireType, WIRE_VARINT, 'WalletStateBundle.min_reader_version')
        out.minReaderVersion = r.readUint32()
        break
      case 3:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletStateBundle.seed')
        out.seed = r.readBytes()
        break
      case 4:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletStateBundle.contacts')
        out.contacts.push(decodeContactRecord(r.readSubReader()))
        break
      case 5:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletStateBundle.tx_notes')
        out.txNotes.push(decodeTxNoteRecord(r.readSubReader()))
        break
      case 6:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletStateBundle.customer_profile')
        out.customerProfile = decodeCustomerProfile(r.readSubReader(), out.customerProfile)
        break
      case 7:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletStateBundle.pending_gifts')
        out.pendingGifts.push(decodePendingGiftRecord(r.readSubReader()))
        break
      case 8:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletStateBundle.blocked_senders')
        out.blockedSenders.push(r.readString())
        break
      case 9:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletStateBundle.preferences')
        out.preferences = decodeWalletPreferences(r.readSubReader(), out.preferences)
        break
      case 10:
        expectWireType(wireType, WIRE_LENGTH_DELIMITED, 'WalletStateBundle.encrypted_recipe_vault')
        out.encryptedRecipeVault = r.readBytes()
        break
      case 11:
        expectWireType(wireType, WIRE_VARINT, 'WalletStateBundle.exported_at_unix_ms')
        out.exportedAtUnixMs = r.readInt64Number()
        break
      default:
        r.skipField(wireType)
        break
    }
  }

  if (out.minReaderVersion > maxSupportedVersion) {
    throw new WalletStateBundleVersionError(out.minReaderVersion, maxSupportedVersion)
  }

  return out
}

// ---------------------------------------------------------------------------
// Pairing Wire Framing (`"VSB\x01"` + Protobuf)
// ---------------------------------------------------------------------------

/** Returns true when `bytes` starts with the 4-byte `"VSB\x01"` framing magic. */
export function isWalletStateBundleFramed(bytes: unknown): bytes is Uint8Array {
  return (
    bytes instanceof Uint8Array &&
    bytes.byteLength >= WALLET_STATE_BUNDLE_MAGIC.byteLength &&
    bytes[0] === WALLET_STATE_BUNDLE_MAGIC[0] &&
    bytes[1] === WALLET_STATE_BUNDLE_MAGIC[1] &&
    bytes[2] === WALLET_STATE_BUNDLE_MAGIC[2] &&
    bytes[3] === WALLET_STATE_BUNDLE_MAGIC[3]
  )
}

/** Encodes a `WalletStateBundle` prefixed with the 4-byte `"VSB\x01"` magic header. */
export function encodeWalletStateBundleFramed(input: WalletStateBundleInput): Uint8Array {
  const payload = encodeWalletStateBundle(input)
  const framed = new Uint8Array(WALLET_STATE_BUNDLE_MAGIC.byteLength + payload.byteLength)
  framed.set(WALLET_STATE_BUNDLE_MAGIC, 0)
  framed.set(payload, WALLET_STATE_BUNDLE_MAGIC.byteLength)
  return framed
}

/** Decodes a `"VSB\x01"`-framed `WalletStateBundle`. */
export function decodeWalletStateBundleFramed(
  bytes: Uint8Array,
  options: DecodeWalletStateBundleOptions = {},
): WalletStateBundle {
  if (!isWalletStateBundleFramed(bytes)) {
    throw new Error('Missing VSB\\x01 magic header on WalletStateBundle payload.')
  }
  return decodeWalletStateBundle(bytes.subarray(WALLET_STATE_BUNDLE_MAGIC.byteLength), options)
}
