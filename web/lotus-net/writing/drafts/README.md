# Staged Engineering Essays (Weekly Release Queue)

These drafts live outside `web/lotus-net/writing/index.json` so `scripts/writing.mjs` does **not** publish them prematurely.

## Release Queue
1. `01-why-we-built-browser-connect.md` — `browser-connect/1`, xkcd #927, Stealth MessageChannel, and why SLIP-0013 beats Passkeys
2. `02-lrc1-recovery-codes.md` — Lotus Recovery Codes (LRC-1), why BIP-39 is fragile, and why hand-computed paper-wheel recovery is pointless
3. `03-lotus-compiler-verified-approvals.md` — Lotus Compiler Edition `2026.3`, Design-by-Contract invariants, provenance, and wallet-verified approvals
4. `04-open-handle-unified-handles.md` — `open-handle/1`, federated human-readable payments, key pinning, and stealth payment codes
5. `05-difficulty-governed-issuance.md` — Difficulty-governed issuance: telescoping bootstrap reserve, work-responsive adaptive tail, and 50% fee burning
6. `06-snowstorm-sub-second-finality.md` — Snowstorm pseudo-consensus: rateless GF(2^64) BCH fountain sketches, 238-byte `SnapBlock`s, and sub-second finality over PoW
7. `07-134-byte-headers-and-utxo-root.md` — 134-byte recursive BLAKE3 headers, why we rejected memory-hard PoW, `UtxoRoot`, and kilobyte light-client proofs
8. `08-checkdatasig-four-signature-profiles.md` — `SIGHASH` + `CHECKDATASIG` profiles 0..3 (BIP-340, P-256, strict Ed25519, secp256k1 ECDSA) and clean `EXT2` post-quantum extensibility

## How to Publish One Essay Each Week
1. Move the draft up one directory without the numeric prefix:
   ```sh
   git mv web/lotus-net/writing/drafts/01-why-we-built-browser-connect.md \
          web/lotus-net/writing/why-we-built-browser-connect.md
   ```
2. Add its metadata object to `web/lotus-net/writing/index.json` (`slug`, `title`, `author`, `published`, `summary`, `topic: "engineering"` or `"series"`).
3. Run `npm --prefix web/lotus-net run prepare:site` and open a PR—`/writing/<slug>/` and the RSS feed update automatically.
