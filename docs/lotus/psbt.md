# Lotus partially signed transactions

The Lotus PSBT profile is the wallet interchange format for building and signing a native transaction among several parties. It is an application format, not a consensus rule or a threshold-signature protocol; FROST and other multiparty signing protocols are outside it. This page specifies the container, the field registry, coin authentication, signing, combination, finalization and extraction. Browser transport of binary `0x4c560001` PSBT documents over W3C `MessagePort` channels is in [browser-connect.md](browser-connect.md).

## Relationship to Bitcoin PSBT

- The container uses [BIP174](https://bips.dev/174/)'s magic `70736274ff`, CompactSize key/value records, zero-terminated global/input/output maps, proprietary keys, and the creator/updater/signer/combiner/finalizer/extractor roles. Unknown fields are preserved.
- [BIP370](https://bips.dev/370/) (PSBT version 2) rebuilds Bitcoin transactions from per-output Bitcoin amount and script fields. Lotus outputs carry unsigned amounts, optional token and state commitments, branches and paths, and a 64-bit lock, which Bitcoin outputs cannot represent. This profile therefore has its own version and a native transaction template, not fabricated scriptPubKeys. It reuses the count field encodings where their meaning is identical.
- [BIP371](https://bips.dev/371/)'s Taproot fields are not reused: Lotus has its own leaf hashes, invocation selectors and sighash.

### Versions

- PSBT version is `0x4c560001` (four value bytes `0100564c`); transaction version is 7. The PSBT version is a local assignment, not a Bitcoin BIP registration.
- A native document MUST NOT contain `PSBT_GLOBAL_UNSIGNED_TX` (`00`). The legacy PSBT parser, which requires that field and does not recognize `PSBT_GLOBAL_VERSION`, therefore rejects it.
- A dispatcher MUST validate the global map before choosing a parser, and MUST NOT retry a failed native document as legacy PSBT. Legacy PSBTs keep their format and cannot spend native coins.

## Framing

`CS(n)` is shortest-form CompactSize; `Bytes(b) = CS(len(b)) || b`. Integers marked `u16`, `u32` or `u64` are little-endian. Hashes are 32 raw digest bytes. A key begins with a minimally encoded CompactSize type. A map is repeated `Bytes(key) || Bytes(value)` followed by one `00` separator.

- A document is exactly one global map, then the declared input maps and output maps, with no trailing bytes.
- Duplicate complete keys reject, even with equal values.
- Nonminimal lengths, types or proprietary subtypes, truncation, wrong field widths, unexpected keydata, and counts inconsistent with the template reject.
- Maps are written in unsigned lexicographic order of complete keys; readers accept any order.
- Unknown keys and values are preserved byte-for-byte; record order may change.

### Limits

| Limit | Value |
| --- | --- |
| Complete binary PSBT | 16,777,216 bytes (`MAX_NATIVE_PSBT_BYTES`) |
| Key | 1,024 bytes (`MAX_NATIVE_PSBT_KEY_BYTES`) |
| Value | 8,388,608 bytes (`MAX_NATIVE_PSBT_VALUE_BYTES`) |
| Records per map | 4,096 (`MAX_NATIVE_PSBT_MAP_ENTRIES`) |
| Inputs | 1 to 256 |
| Outputs | 1 to 256 (a transaction with none rejects, `bad-txns-vout-empty`) |
| Witnesses per input | 16; a spend's path also holds at most `MAX_OUTPUT_BRANCHES` (4) branches |
| Script bytes | 10,000 |
| Branch siblings | 64 |
| Arguments per witness | 65,535 |
| Bytes per argument | 8,192 |

- Remaining bytes and all size arithmetic are checked before allocation. Base64 wrappers enforce the corresponding decoded limit.
- An implementation may set stricter limits; it MUST report rejection rather than silently drop data.

### Keys

- All global standard keys except `04`, `05`, `fb` and `fc` reject. All standard input and output keys except `fc` reject. This keeps legacy UTXOs, final scriptSigs and Taproot data out of native fields.
- Unassigned standard types are not an extension mechanism.
- Unknown proprietary identifiers are opaque and preserved.
- Within the `lotus-v2` identifier, unknown subtypes below `0x80` reject; subtypes `0x80` and above are noncritical opaque metadata, preserved and never used to authorize signing.
- A new critical field needs a new recognized subtype and an implementation update, or a new PSBT version.

## Field registry

A proprietary key is `fc || 08 || ASCII("lotus-v2") || CS(subtype) || keydata`. The identifier's eight bytes are `6c6f7475732d7632`; this is a fixed wire identifier. Type and subtype values are hexadecimal. Subtypes are independent in each map. Unless stated, keydata is empty. `w` is a zero-based witness position in the input's selected path, not a branch number; `a` is a zero-based argument position; `slot = w:u16 || a:u16`.

| Map | Key type or subtype | Name | Value |
| --- | --- | --- | --- |
| Global | standard `fb` | VERSION, required | `0100564c` |
| Global | standard `04` | INPUT_COUNT, required | `CS(input_count)` |
| Global | standard `05` | OUTPUT_COUNT, required | `CS(output_count)` |
| Global | proprietary `01` | CHAIN_ID, required | ChainID, exactly 32 bytes |
| Global | proprietary `02` | TX_TEMPLATE, required | Canonical full version-7 transaction wire, every witness argument vector empty |
| Global | proprietary `03` | UTXO_ROOT, optional | A claimed 32-byte coin-tree root; never self-authenticating |
| Input | proprietary `01` | COIN, optional while incomplete; required to sign or finalize | Full canonical coin bytes, including outpoint and all metadata |
| Input | proprietary `02`, keydata `w:u16` | ARGUMENTS | `CS(count) \|\| Bytes(arg[0]) \|\| ...`; signature slots hold empty bytes |
| Input | proprietary `03`, keydata `slot` | SIGN_REQUEST | `scheme:u8 \|\| mode:u8 \|\| public_key` |
| Input | proprietary `04`, keydata `slot` | PARTIAL_SIG | Signature bytes for the requested slot |
| Input | proprietary `05`, keydata `w:u16` | FINAL_ARGUMENTS | Complete argument vector, encoded as ARGUMENTS |
| Input | proprietary `06` | COIN_PROOF | `bitmap:32 \|\| CS(sibling_count) \|\| sibling:32*` |
| Input | proprietary `07`, keydata `public_key:33` | KEY_ORIGIN | `fingerprint:4 \|\| child_index:u32*`, at most 255 child indices |
| Output | proprietary `01`, keydata `public_key:33` | KEY_ORIGIN | Same origin encoding; a change hint, not a proof of change |

### Key origins

- `KEY_ORIGIN` public keys are valid compressed SEC encodings. For BIP340 signing, derive the key and compare its x-coordinate with the 32-byte request key, after BIP340 normalization.
- Fingerprints and paths are untrusted hints, not authority to derive or sign arbitrary keys.
- A signer MUST rebuild and compare the whole output policy from its own wallet descriptor or program, and identify recipient and change itself. No address text or key-origin record replaces an output policy. Unknown metadata has no effect on that comparison.

### Signing schemes

| Scheme | Meaning | Key | Modes | Coins |
| --- | --- | --- | --- | --- |
| 0 | Native BIP340 | 32 bytes | 0, 1, 2 | Native coins, and legacy P2PKH coins (bridge) |
| 1 | Legacy bridge ECDSA | 33 or 65 bytes, valid SEC | 0, 1, 2 | Legacy P2SH coins only |
| 2 | Legacy bridge Schnorr | 33 or 65 bytes, valid SEC | 0, 1, 2 | Legacy P2SH coins only |

- Other schemes and modes reject.
- For a legacy P2PKH coin under scheme 0: the template witness script and siblings are empty, the witness position is zero, the argument vector is exactly `[empty_signature_slot, compressed_SEC_pubkey]`, and the request key is that SEC key's 32-byte x-coordinate. The full compressed key must hash to the coin's P2PKH hash before signing. Scheme 0 authorizes no other legacy script.
- An implementation may support only scheme 0, but MUST reject signing or finalization for schemes it does not support, never reinterpret them.

### Template

- The template MUST round-trip exactly through the native transaction codec, including its 16-byte prefix (`version:u32`, `lock:u64`, counts `u16,u16`).
- Every input has flags `01` (spend). Coinbase (`02`), mint (`03`) and expired-spend (`04`) inputs reject. Token transfers without mint inputs are representable.
- Scripts, membership proofs, path indices, outpoints, sequences, lock, output order and all output bytes are fixed by the template. Outputs have no per-output record.
- The template is the full serialization with empty arguments; it is not `EncodeInputCore` bytes.

### Arguments and requests

- `ARGUMENTS` and `FINAL_ARGUMENTS` keydata must name existing witness positions. An incomplete creator may omit argument vectors, requests and coins.
- A signing request needs ARGUMENTS for its witness, an in-range argument index, and an empty argument at that slot. PARTIAL_SIG needs the matching request; there is one request and one key per slot.
- Before any signing or finalization, every witness has ARGUMENTS (an explicit zero count where needed), every input has COIN, and every non-signature argument is fixed.
- Importers never guess which arguments are signatures. A raw-transaction converter either gets explicit slot metadata or rejects nonempty witness arguments; a transaction whose argument vectors are all empty converts to an incomplete document.

### Multisig witnesses

For a witness whose script is exactly the m-of-n `CHECKMULTISIG` template (`<key_1> ... <key_n> <m> <n> CHECKMULTISIG`):

- The request slot's argument index names a key of the script, not an argument: `a` is the key's index, and the request key must equal that script key.
- ARGUMENTS for the witness must be `1 + m` empty arguments: the bitfield and m signatures, all still empty.
- Every request of the witness uses scheme 0 and the same mode, so the spend can be priced before anyone signs.
- Any m of the requested keys may answer. The finalizer builds the bitfield and the m signatures in ascending key order; of more than m signatures it uses those of the m lowest keys.
- A document finalized once keeps the signers it was finalized with, even if more sign later.

## Coin authentication

COIN is exactly the coin encoding of the coin tree ([Serialization formats](serialization.md)):

```
prev_txid:32 || prev_index:u32 || Bytes(CoinOutput)
|| creation_height:u64 || creation_parent_mtp:u64 || coinbase:u8
|| encoding_version:u8 (=2) || fee_per_output:u64 || expiration_height:u64
```

- Its maximum is 10,085 bytes (`MAX_COIN_BYTES`) and the metadata suffix is 34 bytes (`COIN_METADATA_BYTES`). The last 17 bytes are the version and the fee and expiry provenance.
- A native CoinOutput uses the native output codec; a legacy CoinOutput is `80 || value:u64 || Bytes(scriptPubKey)`.
- Burn coins reject. The bytes must round-trip exactly, and the embedded outpoint must equal the template input's. Absent provenance is never replaced with zero metadata.

### Coin proofs

- COIN_PROOF is a presence proof for that COIN: the input outpoint is the query, the coin is the leaf, bitmap bit `d` is set for each split depth `d` on the path, and siblings are deepest first.
- `sibling_count = popcount(bitmap)`, at most 256, consumed exactly. The coin-tree membership verifier (presence 1) hashes each split node with its depth and the query key's bits below that depth.
- UTXO_ROOT must be present if any proof is.

### Trust

- A correct proof to an attacker-chosen root, or a parent transaction alone, authenticates neither the coin metadata nor its unspent status.
- A signer MUST obtain the chain identity and the coin records or coin-tree root from its own validated chainstate, verified header and state commitments, or an explicitly provisioned trusted snapshot, and compare them with the document. No PSBT flag can assert authenticity.
- A transport-only updater may carry unauthenticated data, but must not report it as ready to sign.
- An inclusion proof authenticates a coin at its root, not its unspent status forever. Expiry, maturity, locks and availability are checked against independently obtained context.
- Signatures commit CoinOutput through CoinsRoot or OwnInputHash, not creation height, parent MTP, coinbase flag or fee and expiry metadata. Those metadata are not signature-bound, which is why the full coin and its authentication are separate from the sighash coin encoding.

## Signing

Before signing, a signer:

- checks ChainID against its selected chain;
- authenticates ALL input coins;
- validates each selected path and script/proof membership, and resolves each witness position to its branch index;
- applies the non-signature transaction rules;
- totals each asset separately with checked u128 arithmetic; the native fee is native inputs minus native outputs, never a token-unit sum;
- shows recipient amounts, burns, fees, locks, change and the signing scope;
- checks the signing key's role against a policy it understands. A SIGN_REQUEST is not permission to sign arbitrary bytecode or an externally supplied digest; an unknown script policy fails closed in automated signing.

The digest comes from `PrepareSigningContextChecked` and `SigningMessage` with the resolved CoinOutput values, the template's scripts and proofs, the actual input and witness positions, and no mint delta.

| Mode | Commits | Signature |
| --- | --- | --- |
| 0 | TxID and CoinsRoot | 64 bytes |
| 1 | Own input and coin, every output, version and lock | 64 BIP340 bytes, then `01` |
| 2 | Own input and coin, the output at the same index, version and lock | 64 BIP340 bytes, then `02` |

- Every mode binds ChainID and the invocation selector. Mode 2 requires that output to exist.
- A 65-byte signature ending in `00` rejects.
- Partial modes need explicit wallet or user authorization and must not be described as approving other inputs or the complete fee.
- Legacy P2PKH bridge signatures use the same BIP340 form.
- Legacy P2SH bridge signatures use the bridge checker and selector, with the legacy coin script and redeem-script binding; the appended hash type is exactly `41`, `c1`, `c3` for modes 0, 1, 2. Legacy P2SH Schnorr is not BIP340 (a scheme-2 signature is 65 bytes).
- Never sign a version-7 bridge input with the legacy transaction digest. P2SH redeem scripts stay in the native witness's fixed script, never substituted after a signature is collected.

## Combination

- A combiner requires equal VERSION, ChainID and byte-identical TX_TEMPLATE; equal TxIDs are not enough.
- Missing metadata may be added. The same complete key with a different value is a conflict, unknown proprietary fields included. Equal repeated keys across documents coalesce.
- The combined result is validated again. COIN, argument vectors, requests, origins and roots are never replaced.
- Joining inputs, reordering outputs or changing core fields after signing is not defined. Mode 1 and 2 signatures could authorize other transactions, so moving them into a changed template is a new signing, not a combination.

## Finalization

- A finalizer verifies every partial signature against its requested key, scheme, mode and a freshly computed invocation digest before inserting it.
- It copies ARGUMENTS, replaces only declared signature slots, and requires every requested signature (for a multisig witness, m of them). Nothing is inferred from a signature's length.
- Each FINAL_ARGUMENTS must equal this construction exactly; non-signature bytes cannot change. If already present it must match, else the document rejects.
- ARGUMENTS, requests, signatures, coins, proofs and unknown fields are kept after finalization, so independent extractors can verify the result. Unlike Bitcoin PSBT, nothing is cleaned up.
- The node's finalizer rejects legacy bridge inputs ("legacy bridge PSBT finalization is unsupported").

## Extraction

- A final marker is not proof of validity. An extractor rebuilds the full transaction, verifies every signature and runs every required branch through ordinary validation, with authenticated coins and chain context.
- Missing data, unsupported policies or schemes, stale context, script failure, accounting failure, missing signatures and mismatched final vectors are never reported as complete. Parsing and combining may succeed for incomplete documents; extraction may not.
- Native programs without signatures can finalize if their explicit arguments pass full validation.
- Only arguments differ between template and extracted transaction. The TxID must be unchanged. TxHash is recomputed from the final wire and normally changes.
- Recheck node acceptance before broadcast; offline extraction never guarantees mempool or block acceptance.

## Node RPCs

The node dispatches native documents in `decodepsbt`, `combinepsbt`, `finalizepsbt`, `converttopsbt` and `utxoupdatepsbt`, and in the wallet's `walletprocesspsbt`; `walletcreatefundednativepsbt` creates one. Native documents use their own container path with the shared map framing and the consensus codecs, never `ProduceSignature` or `final_script_sig`. The inherited `src/psbt.*` handles legacy PSBTs only; legacy bridge signatures are checked by `src/script/bridge_checker.*` and `CScriptCheck::CheckLegacyBridgeInput`.

## Conformance tests

- `examples/psbt-profile-vectors.json`, checked by `tools/psbt_profile_checks.py`, covers container and schema rejection and round-trip preservation. It does not test signatures, coin proofs or the VM.
- The node's `src/lotus_v2/psbt_test/profile_vectors.json` is checked by `psbt_test/check_vectors.py`.
- Implementation tests must cover a native standard-program coin, mixed native and legacy bridge inputs, coin substitution, wrong ChainID, altered core fields or proofs, all three modes, per-slot signature conflicts, unknown metadata preservation, final-argument tampering, and full extraction and validation. Coinbase and mint rejection is required.

---

## References

1. **[Chow 2017]** Andrew Chow, *"BIP 174: Partially Signed Bitcoin Transaction Format"*, Bitcoin Improvement Proposals, July 2017.
2. **[Chow 2021]** Andrew Chow, *"BIP 370: PSBT Version 2"*, Bitcoin Improvement Proposals, January 2021.
3. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
4. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
5. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
