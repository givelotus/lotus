# Lotus addresses ("xpi1...")

A Lotus address names the output a payer creates: either an explicit branch root (type 0) or a public-key hash that expands to the standard keyhash program (type 1). This page specifies the address types, the string layout, the checksum, decoding, and the payout rules for coinbases. The output layout itself is in [Serialization formats](serialization.md).

## Address types

| Type | Meaning | Payload | Accepted by the node |
| --- | --- | --- | --- |
| 0 | Explicit branch root | One 32-byte branch root | Yes |
| 1 | Keyhash template | 32-byte `BLAKE3` of an x-only public key | Yes |
| 2 | Payment-code descriptor | 64 bytes: scan x-only key `\|\|` spend x-only key | No; wallet SDKs only |
| 3–30 | Unassigned | | No |
| 31 | Unassigned (extension escape) | | No |

- The first body symbol is the five-bit type selector.
- The node's decoder accepts types 0 and 1 and rejects every other selector.
- Unknown types are never guessed or read as type 0.
- Each assigned template fixes its exact program bytes, parameter encoding and branch-root derivation. A change to a template's meaning needs a new type.
- Types 3–31 are unassigned. See [Not in Lotus at launch](not-in-lotus-at-launch.md).

### Type 0: explicit branch root

A Lotus output locks coins to branch roots: an ordinary payment is one 32-byte root over every way the coins can be spent. A type-0 address carries exactly that root; the output it describes is `flags=0, branches=[root], paths=[[0]]`.

- Type 0 is an explicit commitment, not an unknown program; a payer need not know its preimage.
- An opaque root cannot in general be turned back into a template address.

Example (mainnet, root `sha256("example branch root")`):

```
xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx
```

### Type 1: x-only keyhash

The payload is **32 bytes: unkeyed BLAKE3 of the 32-byte big-endian x coordinate of a valid secp256k1 public key**. This is the x-only key that native BIP340 `CHECKSIG` consumes, not HASH160 of SEC bytes. Points P and −P have one address and the same BIP340 spending authority; no parity bit is hashed.

The exact 37-byte program is:

```
7a ba 20 <keyhash:32> 92 bb
DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG
```

- The argument stack is `[signature, xonly_public_key]`, public key on top.
- The signature is the native transaction BIP340 signature (64 bytes in the default mode, or the explicit-mode encoding).
- `CHECKSIG` requires a valid 32-byte x-only point.
- The payment output is `flags=0, branches=[BranchLeaf(program)], paths=[[0]]`, with its value set by the payer. The recipient rebuilds this exact program to spend it.
- Native ownership detection must not rewrite canonical output bytes into scripts.
- Type 1 uses the same 52-symbol payload, four zero padding bits, eight-symbol checksum, 61-symbol body and network constants as type 0; only the selector changes from 0 (`q`) to 1 (`p`). The fixed-length checksum analysis below applies unchanged.

Reference vector (public scalar 1), computed with Python `blake3`:

```
xonly = 79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798
keyhash = f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7
BranchLeaf(program) = ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48
regtest = rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u
```

A paying wallet expands a type-1 address into the program and its branch leaf. Paying and receiving wallets must implement the template identically. Application message signing for type 1 uses the [compact recoverable ECDSA message proof](message-signing.md); it does not alter native BIP340 transaction signatures.

### Type 2: payment-code descriptor

Type 2 is a wallet-level identity descriptor, implemented by the Dart and TypeScript SDKs. It is never a payment output or spend template, and the node's decoder rejects it (`bad length`). A wallet resolves it to a fresh type-1 one-time destination before it pays.

- The payload is exactly 64 bytes: `scan_xonly || spend_xonly`, each a 32-byte big-endian x-coordinate of a valid secp256k1 point.
- The encoded payload is the 515-bit integer `P = (int(payload, big-endian) << 3)`, written as 103 five-bit symbols; decoding requires the low three padding bits to be zero.
- The body is selector + payload + checksum = 112 symbols: a 116-character mainnet address and a 117-character testnet or regtest address. The network checksum constant and generator cover all 112 body symbols.
- The type-0/type-1 error-detection guarantees below are measured for 61-symbol bodies only; they are not measured for the 112-symbol body.

Key derivation:

- Both keys come from the wallet's BIP39 seed via BIP32 with coin type 10605. For account `a`: `m/44'/10605'/a'/2'/0'` (scan) and `m/44'/10605'/a'/2'/1'` (spend). The `2'` branch is reserved for payment codes.
- Each private scalar is normalized to its even-Y representative before its x-only public key is exposed.
- The account number, path, normalization and payload order are protocol data. Web and Dart Vase must give identical vectors; losing either branch means recovered payments cannot be scanned and spent.

Notification and one-time keys:

- The sender chooses a fresh ephemeral scalar `e` and publishes its even-Y x-only public key `E`.
- The notification is a zero-value burn with no paths and three ordered branches: the protocol marker `BLAKE3("Lotus/payment-code/notify/1\0" || context)`, `E`, and the recognition tag `BLAKE3("Lotus/payment-code/recognize/1\0" || context || compressed(S))`, where `context = "Lotus/payment-code/network/1\0" || chain_id || genesis`.
- Sender and receiver compute the same ECDH point (`S = e * scan_pub` or `S = scan_priv * E`).
- The tweak is BLAKE3 over the domain `Lotus/payment-code/tweak/1\0`, the context, the compressed shared point and a four-byte big-endian retry counter, read as a big-endian integer and reduced modulo the secp256k1 order; zero is retried. The spend key plus the tweak is the one-time type-1 key.
- Only consensus network identity (`chain_id` and `genesis`) is bound; an indexer's service identity never affects derivation.

[payment-codes.md](../payment-codes.md) gives the full protocol and its privacy limits.

## String layout

```
<hrp> "1" <type> <payload: 52 symbols> <checksum: 8 symbols>
```

| Field | Symbols | Content |
| --- | --- | --- |
| hrp | 3 or 4 chars | `xpi` mainnet, `txpi` testnet, `rxpi` regtest; literal, lowercase |
| separator | 1 | the character `1` (not in CHARSET) |
| type | 1 | `0` (`q`) branch root, `1` (`p`) keyhash |
| payload | 52 | 260 bits: the 256-bit payload, most significant bit first, then 4 zero bits; cut into 52 five-bit groups, first group first |
| checksum | 8 | makes `PolyMod(body) == K[hrp]`, where body is the 61 symbols after `1` |

- Total length: 65 characters (`xpi`), 66 (`txpi`, `rxpi`).
- Payload as an integer: `P = (int(payload, big-endian) << 4)`; payload symbol `i` (0-based) is `(P >> (5 * (51 - i))) & 31`.
- Decoding: `P = fold(acc = acc*32 + s)` over the 52 symbols; require `P & 15 == 0`; payload = `P >> 4` as 32 big-endian bytes.

### Alphabet

```
CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"      (symbol value = index, 0..31)
```

A symbol's uppercase form is accepted on input only (see Case).

### Design

One double-click selects the whole address (no `:`); the prefix names the network; the checksum detects typos and wrong-network pastes but never corrects anything. The format uses cashaddr's alphabet and 40-bit BCH checksum, without cashaddr's prefix expansion, size-coded version byte, variable-length regrouping or optional prefix.

## Checksum

```
GEN = [0x98f2bc8e61, 0x79b76d99e2, 0xf33e5fb3c4, 0xae2eabe2a8, 0x1e4f43e470]

def polymod(symbols):           # identical to cashaddr's PolyMod without the final "^ 1"
    c = 1
    for d in symbols:
        c0 = c >> 35
        c = ((c & 0x07ffffffff) << 5) ^ d
        for i in range(5):
            if (c0 >> i) & 1:
                c ^= GEN[i]
    return c
```

| Network constant | Value (40 bits) |
| --- | --- |
| `K["xpi"]` | `0xb70061479e` |
| `K["txpi"]` | `0xadda0f1635` |
| `K["rxpi"]` | `0x8172b45d63` |

- Encoding: `mod = polymod(data + [0]*8) ^ K[hrp]`; checksum symbol `i` = `(mod >> (5*(7-i))) & 31`, where `data` is the type and payload symbols.
- Verification: `polymod(all 61 body symbols) == K[hrp]`.
- Nothing from the hrp is fed to `polymod`. There is no "expand prefix" step and no "^ 1".

Guarantees for a 61-symbol body: any ≤ 6 substitutions (claimed by cashaddr; ≤ 5 verified exhaustively when this format was designed), any burst of ≤ 8 symbols, any single insertion or deletion (length), any uncorrupted wrong-network string, and any wrong-network string with ≤ 4 substitutions. Everything else is missed with probability about 2^-40.

### Provenance of the constants

`K = SHA256("xpi address checksum" || chain_id || counter)[0:5]` as a big-endian integer, with `counter` the smallest single byte such that (a) `K >> 35 != 0` and (b) for every existing network constant `K'`, no pattern of ≤ 4 symbol substitutions has syndrome `K ^ K'` (checked meet-in-the-middle: `K ^ K'` must not be the sum of two syndromes of weight ≤ 2, of which there are about 1.76 million). For the three networks `counter = 0`.

The constants were fixed from the chain ids the networks had at the time. The chain ids have since changed ([network parameters](network-parameters.md#networks)); the constants have not, and they are never derived again:

```
mainnet, from 960da6d7e4c6f4fe0b639f08e7c344a2c654610aed4b3377149666406a0d1597 -> 0xb70061479e
testnet, from 5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b -> 0xadda0f1635
regtest, from 00..00                                                            -> 0x8172b45d63
```

Implementations hardcode the literals.

## Case

Encoders output lowercase. Decoders accept a string that is entirely lowercase or entirely uppercase (letters only matter; digits and `1` are caseless) and MUST reject mixed case; after the check, they lowercase the string. Uppercase is for QR codes.

## Decoding

Each step's failure reason is the string the node returns. A string that fails several checks reports the first one it fails.

1. `mixed case`: reject if `s != lower(s) and s != upper(s)`; then `s = lower(s)`.
2. `unknown prefix`: split at the **last** `1`; the part before it must be `xpi`, `txpi` or `rxpi`.
3. `bad length`: the body (after the `1`) must be exactly 61 characters.
4. `bad character`: every body character must be in CHARSET.
5. `bad checksum`: `polymod(body symbols) != K[hrp]`.
6. `unknown version`: the type symbol must be 0 or 1.
7. `nonzero padding`: the low 4 bits of the payload must be zero.

- `wrong network` is a caller-side check. The decoder resolves the network from the string's own prefix and completes every format check; only after a successful decode does a caller that knows its network compare it.
- The output is the network and, for type 0, the root or, for type 1, the keyhash with its program and branch leaf.
- Decoders MUST NOT attempt error correction or suggest corrected strings. Callers strip whitespace and URI framing first.
- Wallet SDKs that accept type 2 add: `bad length` for a 112-symbol body with selector 0 or 1, or a 61-symbol body with selector 2; `nonzero padding` for the low 3 bits with selector 2; and `invalid payment-code key` when either x-coordinate does not lift to a secp256k1 point with even Y.

Implementations: `src/lotus_v2/address.{h,cpp}` in the node and `test/functional/test_framework/xpiaddr.py` (Python reference). Test vectors: `src/test/data/lotus_v2_address.json`, valid and invalid with the exact rejection reason for each invalid one. The node's `doc/standards/xpiaddr.md` mirrors this page.

## URI and QR

Payment request: `xpi:<address>[?amount=<decimal XPI>...]`, BIP21 style. Scheme matching is case-insensitive; parameter names are case-sensitive. QR encoders SHOULD emit `XPI:` + the uppercase address when there are no parameters (fits QR alphanumeric mode), and the lowercase URI otherwise.

## Coinbase payouts

- A version-7 coinbase pays a native output. The mining RPCs take a native type-0 or type-1 address for the node's network and pay `branches=[root], paths=[[0]]`; any other address is refused ("Native coinbase requires a native address for this network; legacy address payouts are unsupported").
- Coinbase versions 1 and 2 (legacy) are accepted only on regtest, with a legacy address.
- There is no automatic translation based on whether the node owns the key. A legacy P2PKH address holds HASH160 of a SEC public key; BLAKE3 of the x-only key cannot be derived from it.
- Native scripts run with the native opcode table, not the legacy Bitcoin Script table. Hashing raw legacy P2PKH bytecode into a native branch does not make the type-1 program, and such an output is unspendable. Rescan, restart, relabeling or ownership lookup cannot repair it.
- The staking reward is paid to the proof's payout script, which must be a native keyhash program ([stake ownership](networking.md#stake-ownership)). The treasury share is paid to the treasury slate Avalanche selects ([coinbase payouts](monetary.md#coinbase-payouts)).
- Implementations fail closed when a required native payment cannot be built; they never invent a recipient or translate legacy hashes.

---

## References

1. **[Wuille & Maxwell 2017]** Pieter Wuille and Gregory Maxwell, *"BIP 173: Base32 address format for native v0-16 witness outputs (Bech32)"*, Bitcoin Improvement Proposals, March 2017.
2. **[Wuille 2020]** Pieter Wuille, *"BIP 350: Bech32m format for v1+ witness addresses"*, Bitcoin Improvement Proposals, December 2020.
3. **[Séchet 2017]** Amaury Séchet, *"CashAddr: A Base32 Address Format for Bitcoin Cash"*, Bitcoin ABC Specification, November 2017.
4. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
5. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
