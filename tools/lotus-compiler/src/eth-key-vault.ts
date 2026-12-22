/**
 * Browser-safe EIP-712 (`eth_signTypedData_v4`) domain, digest, and ECDSA
 * witness helpers for `EthKeyVault` (`examples/gallery/eth-key-vault.lotus`).
 */
import { keccak_256 } from '@noble/hashes/sha3';
import { concat, hex, unhex } from './compiler.js';

const encoder = new TextEncoder();

/** secp256k1 group order `n`. */
export const SECP256K1_ORDER =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** Maximum canonical low-`s` value `floor(n / 2)` enforced by `CHECKDATASIG` profile 3. */
export const SECP256K1_HALF_ORDER = SECP256K1_ORDER >> 1n;

/** Primary EIP-712 type name for `EthKeyVault` spend authorization. */
export const ETH_KEY_VAULT_PRIMARY_TYPE = 'LotusSpend' as const;

/** Canonical EIP-712 type encoding for `LotusSpend`. */
export const ETH_KEY_VAULT_TYPE_STRING = 'LotusSpend(bytes32 sighash)' as const;

/** `keccak256("LotusSpend(bytes32 sighash)")`, 32 bytes. */
export const ETH_KEY_VAULT_TYPEHASH: Uint8Array = keccak_256(
  encoder.encode(ETH_KEY_VAULT_TYPE_STRING),
);

/** EIP-712 domain parameters supported by `EthKeyVault`. */
export type EthKeyVaultDomain = {
  readonly name: string;
  readonly version: string;
  readonly chainId: number | bigint;
  readonly verifyingContract?: string;
  readonly salt?: string | Uint8Array;
};

/** Default EIP-712 domain for `EthKeyVault`. */
export const DEFAULT_ETH_KEY_VAULT_DOMAIN: Readonly<EthKeyVaultDomain> = Object.freeze({
  name: 'Lotus EthKeyVault',
  version: '1',
  chainId: 1,
});

/** EIP-712 typed-data payload compatible with MetaMask `eth_signTypedData_v4`. */
export type EthKeyVaultTypedData = {
  types: {
    EIP712Domain: Array<{ name: string; type: string }>;
    LotusSpend: [{ name: 'sighash'; type: 'bytes32' }];
  };
  primaryType: typeof ETH_KEY_VAULT_PRIMARY_TYPE;
  domain: {
    name: string;
    version: string;
    chainId: number;
    verifyingContract?: string;
    salt?: string;
  };
  message: {
    sighash: string;
  };
};

function parseBytes(input: Uint8Array | string, expectedBytes?: number, label = 'bytes'): Uint8Array {
  let out: Uint8Array;
  if (input instanceof Uint8Array) {
    out = input;
  } else {
    const stripped = input.startsWith('0x') || input.startsWith('0X') ? input.slice(2) : input;
    out = unhex(stripped.toLowerCase(), expectedBytes);
  }
  if (expectedBytes !== undefined && out.length !== expectedBytes) {
    throw new Error(`${label} must be ${expectedBytes} bytes (got ${out.length})`);
  }
  return out;
}

function uint256Be(value: number | bigint): Uint8Array {
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n || n >= 1n << 256n) {
    throw new Error(`uint256 out of range: ${value}`);
  }
  const out = new Uint8Array(32);
  let cur = n;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(cur & 0xffn);
    cur >>= 8n;
  }
  return out;
}

function bytesToBigIntBe(bytes: Uint8Array): bigint {
  let out = 0n;
  for (let i = 0; i < bytes.length; i++) {
    out = (out << 8n) | BigInt(bytes[i]!);
  }
  return out;
}

function bigIntToBytes32Be(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let cur = value;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(cur & 0xffn);
    cur >>= 8n;
  }
  return out;
}

/**
 * Derive the 20-byte Ethereum address `keccak256(x || y)[12:32]` from a
 * 64-byte uncompressed secp256k1 public key (`x || y`, without `0x04`) or
 * 65-byte SEC1 uncompressed public key (`0x04 || x || y`).
 */
export function ethAddressFromUncompressedPubkey(uncompressed: Uint8Array | string): Uint8Array {
  const raw = parseBytes(uncompressed, undefined, 'uncompressed pubkey');
  let xy: Uint8Array;
  if (raw.length === 64) {
    xy = raw;
  } else if (raw.length === 65 && raw[0] === 0x04) {
    xy = raw.subarray(1);
  } else {
    throw new Error(`expected 64-byte (x || y) or 65-byte (0x04 || x || y) pubkey (got ${raw.length})`);
  }
  return keccak_256(xy).slice(12);
}

/**
 * Derive the 33-byte SEC1 compressed secp256k1 public key from a 64-byte
 * `x || y` (or 65-byte `0x04 || x || y`) uncompressed public key:
 * `(0x02 if (y[31] & 1) == 0 else 0x03) || x`.
 */
export function compressSecp256k1Pubkey(uncompressed: Uint8Array | string): Uint8Array {
  const raw = parseBytes(uncompressed, undefined, 'uncompressed pubkey');
  const xy = raw.length === 65 && raw[0] === 0x04 ? raw.subarray(1) : raw;
  if (xy.length !== 64) {
    throw new Error(`expected 64-byte (x || y) or 65-byte (0x04 || x || y) pubkey (got ${raw.length})`);
  }
  const prefix = (xy[63]! & 1) === 0 ? 0x02 : 0x03;
  return concat(Uint8Array.of(prefix), xy.subarray(0, 32));
}

/**
 * Compute the 32-byte EIP-712 `domainSeparator` for an `EthKeyVaultDomain`.
 */
export function computeEip712DomainSeparator(
  domain: EthKeyVaultDomain = DEFAULT_ETH_KEY_VAULT_DOMAIN,
): Uint8Array {
  const fields: Array<{ name: string; type: string; encoded: Uint8Array }> = [
    { name: 'name', type: 'string', encoded: keccak_256(encoder.encode(domain.name)) },
    { name: 'version', type: 'string', encoded: keccak_256(encoder.encode(domain.version)) },
    { name: 'chainId', type: 'uint256', encoded: uint256Be(domain.chainId) },
  ];

  if (domain.verifyingContract !== undefined) {
    const addr = parseBytes(domain.verifyingContract, 20, 'verifyingContract');
    const padded = new Uint8Array(32);
    padded.set(addr, 12);
    fields.push({ name: 'verifyingContract', type: 'address', encoded: padded });
  }

  if (domain.salt !== undefined) {
    const salt = parseBytes(domain.salt, 32, 'salt');
    fields.push({ name: 'salt', type: 'bytes32', encoded: salt });
  }

  const typeString = `EIP712Domain(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`;
  const typeHash = keccak_256(encoder.encode(typeString));
  return keccak_256(concat(typeHash, ...fields.map((f) => f.encoded)));
}

/**
 * Compute `structHash = keccak256(typehash || txSighash)`.
 */
export function computeEthKeyVaultStructHash(
  txSighash: Uint8Array | string,
  typehash: Uint8Array | string = ETH_KEY_VAULT_TYPEHASH,
): Uint8Array {
  const sh = parseBytes(txSighash, 32, 'txSighash');
  const th = parseBytes(typehash, 32, 'typehash');
  return keccak_256(concat(th, sh));
}

/**
 * Compute the EIP-712 signing digest:
 * `keccak256(0x1901 || domainSeparator || keccak256(typehash || txSighash))`.
 */
export function computeEthKeyVaultDigest(
  domainSeparator: Uint8Array | string,
  txSighash: Uint8Array | string,
  typehash: Uint8Array | string = ETH_KEY_VAULT_TYPEHASH,
): Uint8Array {
  const ds = parseBytes(domainSeparator, 32, 'domainSeparator');
  const structHash = computeEthKeyVaultStructHash(txSighash, typehash);
  return keccak_256(concat(Uint8Array.of(0x19, 0x01), ds, structHash));
}

/**
 * Build a MetaMask-compatible EIP-712 `eth_signTypedData_v4` payload for
 * authorizing a Lotus `EthKeyVault` spend over `sighash(0)`.
 */
export function buildEthKeyVaultTypedData(
  txSighash: Uint8Array | string,
  domain: EthKeyVaultDomain = DEFAULT_ETH_KEY_VAULT_DOMAIN,
): EthKeyVaultTypedData {
  const sh = parseBytes(txSighash, 32, 'txSighash');
  const chainIdNum = typeof domain.chainId === 'bigint' ? Number(domain.chainId) : domain.chainId;
  if (!Number.isSafeInteger(chainIdNum) || chainIdNum < 0) {
    throw new Error(`chainId must be a non-negative safe integer (got ${domain.chainId})`);
  }

  const domainFields: Array<{ name: string; type: string }> = [
    { name: 'name', type: 'string' },
    { name: 'version', type: 'string' },
    { name: 'chainId', type: 'uint256' },
  ];
  const domainOut: EthKeyVaultTypedData['domain'] = {
    name: domain.name,
    version: domain.version,
    chainId: chainIdNum,
  };

  if (domain.verifyingContract !== undefined) {
    const addr = parseBytes(domain.verifyingContract, 20, 'verifyingContract');
    domainFields.push({ name: 'verifyingContract', type: 'address' });
    domainOut.verifyingContract = `0x${hex(addr)}`;
  }

  if (domain.salt !== undefined) {
    const salt = parseBytes(domain.salt, 32, 'salt');
    domainFields.push({ name: 'salt', type: 'bytes32' });
    domainOut.salt = `0x${hex(salt)}`;
  }

  return {
    types: {
      EIP712Domain: domainFields,
      LotusSpend: [{ name: 'sighash', type: 'bytes32' }],
    },
    primaryType: ETH_KEY_VAULT_PRIMARY_TYPE,
    domain: domainOut,
    message: {
      sighash: `0x${hex(sh)}`,
    },
  };
}

/**
 * Strip the 65th recovery byte (`v`) from an Ethereum/MetaMask ECDSA signature
 * (`r || s || v`), returning the 64-byte compact `r || s`. Also accepts an
 * already-stripped 64-byte `r || s` signature.
 */
export function stripEcdsaRecoveryByte(signature: Uint8Array | string): Uint8Array {
  const raw = parseBytes(signature, undefined, 'ECDSA signature');
  if (raw.length === 64) {
    return raw.slice();
  }
  if (raw.length === 65) {
    const v = raw[64]!;
    if (v !== 0 && v !== 1 && v !== 27 && v !== 28) {
      throw new Error(`unexpected ECDSA recovery byte v=${v} (expected 0, 1, 27, or 28)`);
    }
    return raw.slice(0, 64);
  }
  throw new Error(`expected 64-byte (r || s) or 65-byte (r || s || v) ECDSA signature (got ${raw.length})`);
}

/**
 * Enforce secp256k1 low-`s` canonicalization (`1 <= s <= n/2`) on a 64-byte
 * big-endian `r || s` ECDSA signature. If `s > n/2`, replaces `s` with `n - s`.
 */
export function normalizeLowS(sig64: Uint8Array | string): Uint8Array {
  const raw = parseBytes(sig64, 64, '64-byte ECDSA signature');
  const r = bytesToBigIntBe(raw.subarray(0, 32));
  const s = bytesToBigIntBe(raw.subarray(32, 64));
  if (r < 1n || r >= SECP256K1_ORDER) {
    throw new Error('ECDSA signature r out of range [1, n - 1]');
  }
  if (s < 1n || s >= SECP256K1_ORDER) {
    throw new Error('ECDSA signature s out of range [1, n - 1]');
  }
  if (s <= SECP256K1_HALF_ORDER) {
    return raw.slice();
  }
  return concat(raw.subarray(0, 32), bigIntToBytes32Be(SECP256K1_ORDER - s));
}

/**
 * Convert a 65-byte MetaMask `eth_signTypedData_v4` signature (`r || s || v`)
 * or 64-byte `r || s` signature into the canonical 64-byte low-`s` witness
 * expected by `EthKeyVault.spend`.
 */
export function prepareEthKeyVaultSignature(signature: Uint8Array | string): Uint8Array {
  return normalizeLowS(stripEcdsaRecoveryByte(signature));
}

/**
 * Build `compileContract` constructor bindings for `EthKeyVault`.
 */
export function ethKeyVaultBindings(opts: {
  ethAddress: Uint8Array | string;
  domainSeparator: Uint8Array | string;
  typehash?: Uint8Array | string;
}): { EthKeyVault: { eth_address: string; domain_separator: string; typehash: string } } {
  const ethAddress = parseBytes(opts.ethAddress, 20, 'ethAddress');
  const domainSeparator = parseBytes(opts.domainSeparator, 32, 'domainSeparator');
  const typehash = parseBytes(opts.typehash ?? ETH_KEY_VAULT_TYPEHASH, 32, 'typehash');
  return {
    EthKeyVault: {
      eth_address: hex(ethAddress),
      domain_separator: hex(domainSeparator),
      typehash: hex(typehash),
    },
  };
}
