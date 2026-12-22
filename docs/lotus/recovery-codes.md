# Lotus Recovery Code (`LRC-1` / `lotus/recovery-code/1`)

A Lotus Recovery Code backs up a wallet's master key as one checksummed code, or as $k$-of-$n$ Recovery Shares. This page specifies the alphabet, the 64-byte payload, the framing, the checksum, threshold splitting and recovery.

---

## 1. Overview & Design Rationale

<div class="lens-grid">
<div class="lens-card lens-consumer">

### In Practice
- **One Human-Checkable Recovery Code:** Instead of memorizing 12 or 24 ambiguous dictionary words, a Lotus wallet backs up to a single **Recovery Code** with built-in typo detection.
- **Optional Threshold Recovery Shares:** Users who want distributed custody can split the same wallet into $n$ **Recovery Shares** where any $k$ of $n$ shares ($k \in \{2 \dots 9\}$) restore the wallet and fewer than $k$ reveal nothing.
- **Automatic Restore:** When restoring, users simply enter either one Recovery Code or their Recovery Shares—the wallet verifies every checksum as they type, automatically detects the required threshold $k$, and confirms the recovered master key before unlocking.

</div>
<div class="lens-card lens-engineer">

### Under the Hood
- **Standard Identifier:** `lotus/recovery-code/1` (short name **`LRC-1`**).
- **64-Byte Authenticated Master Payload:** Every LRC-1 backup carries `root (32 B) || validation_tag (32 B)`, where `validation_tag` is a domain-separated SHA-256 digest of `root`, preventing silent recovery of garbage keys from mismatched shares.
- **GF(32) Polynomial Secret Sharing + 15-Symbol Long BCH Checksum:** All symbols live in $\text{GF}(32) = \text{GF}(2)[x] / (x^5 + x^3 + 1)$ over the 32-character Bech32 alphabet, protected by a 15-symbol (75-bit) BCH checksum.

</div>
</div>

> **Rationale — Distinct Lotus Standard:** While `LRC-1` is inspired by $\text{GF}(32)$ BCH secret-sharing constructions, it is a **distinct Lotus standard** (`lotus/recovery-code/1`) and is **not** Bitcoin BIP-93 Codex32. Specifically, `LRC-1` mandates a fixed 64-byte authenticated master payload (`32 B root || 32 B SHA-256 validation tag`), uses the 15-symbol long BCH checksum framing, and defines automatic threshold detection and integrity validation across Lotus wallets. User-facing interfaces MUST refer to **Recovery Code** and **Recovery Shares**—never `Codex32`, `BIP-93`, or `Shamir`.

---

## 2. Alphabet & Finite Field $\text{GF}(32)$

### 2.1 Character Alphabet

`LRC-1` uses the 32-character Bech32 alphabet (values `0` through `31`), which excludes visually ambiguous characters (`1`, `b`, `i`, `o`):

```text
Index:  0  1  2  3  4  5  6  7  8  9 10 11 12 13 14 15
Char:   q  p  z  r  y  9  x  8  g  f  2  t  v  d  w  0

Index: 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31
Char:   s  3  j  n  5  4  k  h  c  e  6  m  u  a  7  l
```

Full alphabet string: `qpzry9x8gf2tvdw0s3jn54khce6mua7l`.

### 2.2 Field Arithmetic

Each 5-bit symbol represents an element of $\text{GF}(32) = \text{GF}(2)[x] / (x^5 + x^3 + 1)$:

- **Addition / Subtraction:** Bitwise XOR (`a ^ b`).
- **Multiplication:** Carry-less multiplication modulo the irreducible polynomial $x^5 + x^3 + 1$ (`0x29`).
- **Multiplicative Inverse:** For any non-zero $a \in \text{GF}(32)$, $a^{-1} = a^{30}$.

---

## 3. Master Payload Format (64 Bytes)

An `LRC-1` backup protects a 32-byte master root secret `R` (`MASTER_ROOT_LENGTH = 32`) by constructing a 64-byte authenticated payload (`MASTER_PAYLOAD_LENGTH = 64`):

```text
payload[0..32]  = R                                           (32 bytes)
payload[32..64] = SHA-256(DOMAIN_PREFIX || 0x00 || R)         (32 bytes)
```

Where:
- `DOMAIN_PREFIX` is the ASCII byte string `frank/master-validation/v1` (26 bytes), followed by a single `0x00` separator byte and the 32-byte `R` (59-byte preimage total).
- **Frozen Compatibility Tag:** `'frank/master-validation/v1'` is frozen in `LRC-1` to preserve exact byte-for-byte recovery compatibility with existing Lotus wallets. Implementations MUST NOT alter this domain tag and MUST NOT expose it in user-facing copy.
- **Validation:** On decode or share interpolation, implementations MUST recompute `SHA-256(DOMAIN_PREFIX || 0x00 || payload[0..32])`, compare against `payload[32..64]` in constant time, and zeroize intermediate buffers before returning or failing closed (`bad-format`).

### 3.1 Byte-to-Symbol Packing

The 64-byte payload (512 bits) is packed big-endian into $\lceil 512 / 5 \rceil = 103$ five-bit $\text{GF}(32)$ symbols:

- Bits are consumed 8 bits at a time from `payload` and emitted 5 bits at a time.
- The final 2 bits are left-shifted by 3 (`(accumulator << 3) & 31`), leaving 3 trailing zero pad bits in symbol 102.
- On reverse conversion (`gf32SymbolsToBytes`), strict payload decoders verify that the 3 residual pad bits are zero (whereas share interpolation preserves all 103 symbols before byte extraction at index `'s'`).

---

## 4. Wire Format & Framing

An encoded `LRC-1` string for a 64-byte master payload is **127 characters** long and MUST be uniformly cased (all lowercase or all uppercase; mixed case MUST be rejected). Canonical encoding emits lowercase.

```text
+-----+---+-------+------------+-------+-------------------+------------------+
| hrp | 1 |   k   | identifier | index |      payload      |     checksum     |
| 2ch |1ch|  1ch  |    4ch     |  1ch  |      103ch        |       15ch       |
+-----+---+-------+------------+-------+-------------------+------------------+
  ms    1   0|2-9   e.g. vase    s|!=s    103 GF(32) syms     15 GF(32) syms
```

| Field | Length | Valid Values | Meaning |
| :--- | :--- | :--- | :--- |
| `hrp` + separator | 3 chars | `ms1` | Wire prefix (`ms`) + Bech32 separator (`1`). |
| `k` (threshold) | 1 char | `'0'` or `'2'`..`'9'` | `'0'` = unsplit single Recovery Code; `'2'`..`'9'` = threshold $k$ required to recover. |
| `identifier` | 4 chars | 4 alphabet chars | Generation/group identifier binding shares of the same split (`vase` for single `k = 0` codes; a fresh cryptographically random 4-symbol Bech32 generation ID with 20 bits of entropy for each new threshold split). |
| `index` | 1 char | 1 alphabet char | `'s'` (value `16`) for unsplit Recovery Code (`k = 0`); any non-`'s'` alphabet character for Recovery Shares (`k = 2..9`). |
| `payload` | 103 chars | 103 alphabet chars | 5-bit $\text{GF}(32)$ symbols of the 64-byte master payload (at `'s'`) or polynomial share evaluation (at non-`'s'`). |
| `checksum` | 15 chars | 15 alphabet chars | 75-bit long BCH checksum over `k || identifier || index || payload`. |

> **Validation invariants:**
> - If `k == 0`, `index` MUST be `'s'`.
> - If `k in 2..9`, `index` MUST NOT be `'s'` for distributed shares.
> - Raw secret bytes are only directly readable at `index == 's'`; threshold shares are polynomial evaluations in $\text{GF}(32)$ and are not themselves seed bytes.

---

## 5. 15-Symbol Long BCH Checksum

`LRC-1` uses a 15-symbol (75-bit) BCH checksum over $\text{GF}(32)$ (valid for expanded frame lengths in `[96, 1023]`).

### 5.1 Polymod Constants

- **Initial accumulator (`ms1` framing):** `POLYMOD_INITIAL = 0x23181b3` (equivalent to feeding the expanded HRP `[3, 3, 0, 13, 19]` into an initial state of `1`).
- **Generator polynomials (`LONG_GENERATORS`):**
  1. `0x3d59d273535ea62d897`
  2. `0x7a9becb6361c6c51507`
  3. `0x543f9b7e6c38d8a2a0e`
  4. `0x0c577eaeccf1990d13c`
  5. `0x1887f74f8dc71b10651`
- **Target residue (`LONG_POLYMOD_RESIDUE`):** `0x43381e570bf4798ab26`.

### 5.2 Polymod Recurrence

For each 5-bit symbol `v` in `values`:

```text
top = checksum >> 70
checksum = ((checksum & 0x3fffffffffffffffff) << 5) ^ v
for i in 0..4:
    if ((top >> i) & 1) != 0:
        checksum ^= LONG_GENERATORS[i]
```

- **Encode:** Append 15 zero symbols to `data_values`, compute `residue = longPolymod(data_values || 0^15) ^ LONG_POLYMOD_RESIDUE`, and emit the 15 five-bit chunks of `residue` from most-significant (`shift = 70`) to least-significant (`shift = 0`).
- **Verify:** `longPolymod(data_values || checksum_values) == LONG_POLYMOD_RESIDUE`.

---

## 6. Threshold Splitting (`k = 2..9`) & Recovery

### 6.1 Splitting a Master Payload into $n$ Recovery Shares

Given a 64-byte authenticated payload (103 symbols), threshold $k \in \{2 \dots 9\}$, and $n$ distinct non-`'s'` share indices ($k \le n \le 31$):

1. **Per-Split Random Generation ID:** Generate a fresh 4-character Bech32 `identifier` (`20` bits of entropy, e.g. via `generateRecoveryIdentifier(randomBytes)` drawing 4 CSPRNG bytes masked with `& 31`). Because every split draws a new random polynomial, giving each split generation its own random `identifier` ensures repeated splits of the same wallet never collide and shares from different generations are never mixed during Lagrange interpolation. Legacy shares created with fixed identifiers (such as `vase`) remain 100% recoverable.
2. Draw $103 \times (k - 1)$ cryptographically secure random bytes (failing closed with `rng-failed` if the CSPRNG fails).
3. For each symbol column $c \in [0, 102]$:
   - Define the degree-$(k-1)$ polynomial over $\text{GF}(32)$:
     $$P_c(x) = a_0 \oplus a_1 x \oplus a_2 x^2 \oplus \dots \oplus a_{k-1} x^{k-1}$$
     where $a_0 = \text{payload\_symbols}[c]$ and $a_d = \text{random}[c \cdot (k - 1) + d - 1] \mathbin{\&} 31$ for $d \in [1, k - 1]$.
   - For each share index $\text{idx}_i$, evaluate at the shifted coordinate $x_i = \text{val}(\text{idx}_i) \oplus \text{val}(\text{'s'})$:
     $$\text{share}_i[c] = P_c(x_i)$$
4. Encode each share with header `ms1 || k || identifier || idx_i`, its 103 symbols, and its 15-symbol long BCH checksum.
5. Zeroize all temporary secret, coefficient, identifier-entropy, and random buffers.

### 6.2 Lagrange Interpolation at Index `'s'`

Given $k$ distinct shares $\{(\text{idx}_1, y_1), \dots, (\text{idx}_k, y_k)\}$ with identical `(k, identifier, payload.length)`:

1. Compute the Lagrange basis weights once for target $t = \text{val}(\text{'s'})$:
   $$\lambda_i = \prod_{j \ne i} \frac{t \oplus \text{val}(\text{idx}_j)}{\text{val}(\text{idx}_i) \oplus \text{val}(\text{idx}_j)} \quad \text{in } \text{GF}(32)$$
2. For each column $c \in [0, 102]$:
   $$\text{secret\_symbols}[c] = \bigoplus_{i=1}^{k} \bigl(y_i[c] \cdot \lambda_i\bigr)$$
3. Unpack the 103 symbols into the 64-byte master payload and verify `validateMasterPayload(payload)` (constant-time SHA-256 validation tag check) to obtain the 32-byte root `R`.

---

## 7. Arbitrary-Threshold Auto-Detection & Multi-Generation Share-Pool Recovery

Wallets implementing `LRC-1` MUST support seamless restore without asking the user to pre-select whether they have a single Recovery Code, a $k$-of-$n$ set of Recovery Shares, extra shares, or shares gathered across multiple split generations:

1. **Incremental Parsing & Deduplication:** Trim inputs, skip blank lines, normalize uniform case (rejecting mixed case), verify the 15-symbol BCH checksum, and parse `(k, identifier, index, payload)`. Track malformed/bad-checksum lines (`invalid`) and duplicate identical shares (`duplicate`) without aborting recovery if a valid quorum exists elsewhere in the pool.
2. **Single Recovery Code (`k = 0`):** Any valid `k == 0` and `index == 's'` entry unpacks its 64-byte payload directly and is validated against the application validator (SHA-256 validation tag or 32-byte network checkpoint suffix).
3. **Grouping Threshold Shares (`k = 2..9`):**
   - Group threshold shares strictly by `(identifier, k, payload.length)`. Implementations MUST NEVER interpolate shares across different identifiers, thresholds, or payload lengths.
   - Reject `'s'`-index entries inside threshold groups (`invalid-index`).
4. **Exact Quorum & Bounded Extra-Share Verification:**
   - If a group has exactly `k` distinct shares, interpolate at `'s'`, unpack the payload, and require the payload validator (`validateSecret`, when provided) to pass.
   - If a group has more than `k` shares (`group.length > k`, e.g., extra shares from the same split or a forged/wrong-wallet share colliding on a legacy `'vase'` identifier), search bounded `k`-sized subsets with distinct indices (capped at `128` combinations per group by default to prevent combinatorial DoS):
     - **With `validateSecret`:** Require `validateSecret(secret) == true`, then credit every share in the group that lies on the reconstructed polynomial (verified by interpolating the subset at each share's index).
     - **Without `validateSecret`:** Require polynomial consistency across at least one additional share in the group (`supporting.length > k`); if no subset has polynomial confirmation, fail closed (`inconsistent-share`).
5. **Multi-Generation Reconciliation & Fail-Closed Conflict Detection:**
   - If multiple complete groups (or a `k = 0` Recovery Code and one or more complete threshold groups, including legacy `vase` splits alongside newer random-ID splits) recover the **exact same secret bytes** (compared in constant time), recovery MUST succeed cleanly and credit all supporting shares.
   - If two valid groups reconstruct **different secrets**, implementations MUST fail closed with `conflicting-wallets` and NEVER guess which wallet to restore.
6. **Zeroization:** Zeroize all intermediate share payloads, interpolated symbol buffers, and non-winning candidate secrets in `finally` blocks before returning or throwing.

---

## 8. Reference Implementations & Naming Policy

| Language | Package / Module | Location |
| :--- | :--- | :--- |
| TypeScript | `@givelotus/recovery-code` | `sdk/typescript/recovery-code/` |
| Dart (Flutter) | `recovery_code.dart` | `wallets/vase/vase-client/` |
| Rust | `lotus-recovery-code` | `sdk/rust/` |

- **User-Facing Terminology:** All Lotus wallets, websites, locales, and user documentation MUST use **Recovery Code** (single code, `k = 0`) and **Recovery Shares** (threshold shares, `k = 2..9`). Never display `Codex32`, `BIP-93`, or `Shamir` in user-facing copy.
