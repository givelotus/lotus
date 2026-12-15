# Lotus application message signing

A signed message proves control of a single-key address. It is not a transaction signature, an authorization to move funds, or a proof of control of arbitrary branch policies, and it changes no consensus rule; native transactions use BIP340 Schnorr. This page specifies the signed digest, the signature envelope, the address check and the RPCs.

## Scope

- Lotus uses the RPC names `signmessage`, `verifymessage` and `signmessagewithprivkey` and the familiar three-field verification workflow, with a chain-bound digest and a type-1 address check.
- The eCash node keeps its own `signmessage`, `verifymessage`, message magic (`eCash Signed Message:\n`) and compact signatures unchanged; the native address format is not enabled there.
- Wallets call these RPCs through their chain adapter; private keys stay in the node. The adapter's identity comes from the node's chain configuration, never from an address prefix or ticker.

## Signed digest

`message` is the exact UTF-8 bytes of the RPC message string, including all spaces, newlines, tabs and embedded NULs. No trimming, Unicode normalization, case conversion or line-ending conversion is applied.

```
preimage = CompactSize(22) || UTF8("Lotus Signed Message:\n")
           || 0x01 || ChainID[32]
           || CompactSize(len(message)) || message
digest = SHA256(SHA256(preimage))
```

| Field | Bytes | Meaning |
| --- | --- | --- |
| prefix length | 1 | `0x16` (22) |
| prefix | 22 | `Lotus Signed Message:\n` |
| application version | 1 | `0x01` |
| ChainID | 32 | The chain id in raw digest order, not displayed hex |
| message length | 1, 3, 5 or 9 | Shortest-form CompactSize |
| message | length | UTF-8 bytes |

- The prefix keeps message signatures apart from transaction signatures. The chain id keeps them apart between networks.
- Every network's chain id is the tagged hash of its name ([network parameters](network-parameters.md#networks)); regtest's is not zero.
- Another interpretation of the bytes needs another version byte.

## Signature envelope

The display value is canonical padded RFC 4648 Base64 of exactly 65 bytes:

| Field | Bytes | Meaning |
| --- | --- | --- |
| `header` | 1 | `27 + recovery_id + 4` for a compressed key |
| `r` | 32 | Unsigned big-endian |
| `s` | 32 | Unsigned big-endian, `s <= n/2` |

- `recovery_id` is 0–3. Type-1 proofs accept headers 31–34 only. This is Bitcoin's compact recoverable ECDSA on secp256k1, not DER.
- `r` and `s` must be valid nonzero scalars. High-S equivalents, invalid headers or scalars, wrong lengths, whitespace in the Base64 and noncanonical Base64 spellings reject.
- Signing uses the low-S compact signer. Its nonce is RFC 6979 with the 16-byte algorithm personalization `ECDSA+Recovery  ` (two trailing spaces). That is nonce derivation, not preimage bytes; independent signature vectors must include it.
- No public-key field is needed: recovery supplies it.

## Address check

For a type-1 address ([addresses](addresses.md)):

1. Validate the address checksum, type, payload, padding and the current network.
2. Recover the secp256k1 public key from the digest and the compact proof.
3. Take **only its 32-byte big-endian x coordinate**, as the address template does. The header's compression flag cannot select another key encoding.
4. Check `BLAKE3(xonly_public_key) == address.payload`.

- P and −P have the same x-only keyhash, matching native BIP340 spending authority. Recovery parity affects recovery, not the address preimage.
- The verifier needs no VM and no wallet.
- Type-0 addresses and other templates are not accepted by this single-key API.
- Legacy P2PKH addresses on the Lotus node use the Lotus digest above with the legacy address's own HASH160 of the SEC key, and headers 27–34 keep their compression meaning. Legacy P2SH is not a message target.

## RPCs

- `signmessage(address, message)` uses a key of the selected wallet, requires unlocking when encrypted, and rejects watch-only or missing keys. Legacy and descriptor wallets both resolve the native x-only keyhash.
- `verifymessage(address, signature, message)` is public and needs no loaded wallet.
- `signmessagewithprivkey` uses the same digest and keeps the private key's SEC compression flag; a type-1 proof needs a compressed WIF so the envelope has a native header.
- There is no separate RPC to select the format, and eCash and Lotus digests are never chosen by the address text.

## Discovery

`getchainconfig` reports:

| Field | Value |
| --- | --- |
| `features.message_signing` | `lotus-chain-bound-compact-ecdsa-v1` |
| `features.native_keyhash_message_signing` | `true` |
| `features.message_address.format` | `xpiaddr` |
| `features.message_address.hrp` | `xpi`, `txpi` or `rxpi` |
| `features.message_address.types` | `[1]` |
| `features.message_address.keyhash` | `blake3-xonly32` |

This describes message support only; the receive and send address capabilities are reported separately. A wallet's chain-config validator must never label a Lotus proof as eCash-compatible.

## Message signing versus browser login

- Use `lotus-chain-bound-compact-ecdsa-v1` (this page) for a chain- and address-bound proof of control of a type-1 address on one `ChainID`, for example RPC `signmessage`/`verifymessage` or `wallet_signMessage`.
- Use `wallet_authenticate` (`browser-connect-auth/1`) in [browser-connect.md](browser-connect.md) for chain-agnostic, origin-bound website login that discloses no address or balance. Origin-bound session challenges (`wallet_signMessage`) and per-origin persona isolation over W3C `MessagePort` channels are specified there.

## Test vector

```
network = regtest; ChainID = 244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a
message (escaped) = "  Lotus message\nwith whitespace\t"
digest (raw order) = 1180861576413a4c43b9722323aa65ada5c77c4ec307ba4e3bc94f0cff84f583
secret scalar = 1 (public test vector only)
compact signature = H0ucTgHG3yWQQgBcx3/IZbHdVojDWSUaZdRCW0wGJbZaENsGdUPs4fBQ1iQ/17FWEh4LmrVRAAqTDwTp4vPmtcg=
```

- The digest was generated independently with Python `hashlib.sha256` over the bytes above. More cases (whitespace, embedded NUL, UTF-8 normalization, the 252/253-byte CompactSize boundary, chain binding) are in `sdk/fixtures/message-signing/digests-v1.json`.
- The matching keyhash and address vector is in [addresses](addresses.md).
- An implementation's tests must cover independent ECDSA verification of the compact `r`, `s` against the digest, both wallet types, encrypted and watch-only wallets, restart, wrong message, key, network or type, malformed Base64, headers and scalars, high-S malleation and whitespace preservation. eCash vectors are a byte-for-byte compatibility control.

---

## References

1. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
2. **[Alm 2018]** Karl-Johan Alm, *"BIP 322: Generic Signed Message Format"*, Bitcoin Improvement Proposals, September 2018.
3. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
4. **[Séchet 2017]** Amaury Séchet, *"CashAddr: A Base32 Address Format for Bitcoin Cash"*, Bitcoin ABC Specification, November 2017.
