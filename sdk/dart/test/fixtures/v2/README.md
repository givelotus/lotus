# Lotus V2 fixtures

| File | Source |
|---|---|
| `blake3.json` | `tool/v2_vectors/blake3.mjs` (`@noble/hashes` 1.8.0, the compiler's pinned BLAKE3) |
| `lotus_v2_address.json` | Verbatim copy of `src/test/data/lotus_v2_address.json` from `givelotus/lotusd` `phase6-legacy` at `d927da8c8c` |

Regenerate a generated file only from its tool, and update the daemon copy only from the
daemon tree, so each fixture keeps one independent source.
