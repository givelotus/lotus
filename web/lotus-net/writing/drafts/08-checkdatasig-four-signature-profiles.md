# Explicit Curves, Zero Ambiguity: `CHECKDATASIG`, Hardware Enclaves, and Cross-Chain Interop

Most blockchains pick one signature curve at genesis and tell the rest of the world to deal with it. If you pick only `secp256k1` ECDSA, verifying a signature from an iPhone Secure Enclave (`P-256`) or a Solana wallet (`Ed25519`) turns into an expensive mess of hand-rolled elliptic-curve math inside a smart contract. If you pick only `Ed25519`, talking to Bitcoin or Ethereum hardware security modules hits the exact same wall. Unfortunately, people do not throw away their hardware just to match your blockchain; they simply fall back to custodial 2FA servers and trusted bridges, which defeats the whole point of self-custody.

In Lotus, we fixed that directly inside the virtual machine. Everyday spending stays on native **BIP-340 Schnorr** (`CHECKSIG`) over a fast, fixed-size `O(1)` BLAKE3 sighash. Beside it, the VM pairs **`SIGHASH`** with **`CHECKDATASIG`**. `SIGHASH` pushes that exact 32-byte transaction digest onto the stack for any of the three signing modes (`0`, `1`, or `2`), and `CHECKDATASIG` verifies a signature against any 32-byte message using strict, explicitly selected profiles (`0..3`).

## One Instruction, Explicit Profiles

Every `CHECKDATASIG` call consumes a 64-byte signature, a 32-byte message, a public key, and an explicit algorithm selector (`0..3`). The failure rules are exact. Wrong operand sizes, malformed public keys, or any selector outside `0..3` abort the script with an error. A correctly sized signature that fails verification returns `false` instead of crashing the script, which keeps threshold vaults and fallback branches working cleanly when one signer's signature is bad. Because the selector is explicit and key formats are fixed, a 64-byte signature can never *ambiguously* mean two different curves.

| Profile | Scheme | Public Key | Signature | Primary Role |
| :---: | --- | --- | --- | --- |
| `0` | BIP-340 Schnorr (`secp256k1`) | 32-byte x-only | 64-byte raw | Native Lotus wallets, vaults, and oracles |
| `1` | P-256 ECDSA (`secp256r1`) | 33-byte compressed SEC1 | 64-byte raw `r \|\| s`, low-S | Apple Secure Enclave, Android StrongBox, YubiKeys |
| `2` | Strict Prime-Subgroup Ed25519 | 32-byte canonical | 64-byte raw `R \|\| S` | Solana, SSH, Signal, and modern TLS |
| `3` | `secp256k1` ECDSA | 33-byte compressed SEC1 | 64-byte raw `r \|\| s`, low-S | Bitcoin, Ethereum, and legacy banking HSMs |

Both ECDSA profiles (`1` and `3`) drop variable-length DER wrapping and enforce strict low-S values, forcing `s` into the lower half of the curve order to kill signature malleability. Both verify the 32-byte digest directly without hashing it again; when a Secure Enclave, HSM, or smart card SHA-256 hashes its input before signing, the contract simply runs the VM's built-in `SHA256` opcode first.

Ed25519 (`2`) has a notorious history of splitting consensus on other chains because libraries disagree on small-order points and cofactored checks. We closed that bug right in the spec: both `A` and `R` must be canonical non-identity points in the prime-order subgroup, checked strictly against the uncofactored equation `[S]B = R + [h]A` over the pure-Ed25519 SHA-512 challenge. We are also upfront about WebAuthn. P-256 verification alone is not a full WebAuthn assertion, so a WebAuthn contract still verifies the application challenge and origin payload in script.

## Why Put Multiple Curves in Consensus?

> People do not throw away their hardware just to match your blockchain. They simply fall back to custodial 2FA servers and trusted bridges.

Minimalists reasonably ask why a Layer 1 VM should carry four signature profiles instead of one, especially NIST `P-256`. I take that objection seriously, because every extra profile adds another verifier we have to audit and test against independent edge-case vectors. That is *why* everyday Lotus spending stays on Schnorr alone, why `P-256` is strictly an opt-in co-signer for hardware enclaves, and why every profile locks down one canonical byte encoding.

However, refusing to support hardware enclaves does not magically convince every phone manufacturer and bank HSM to adopt `secp256k1` Schnorr. In practice, it just pushes users onto custodial cloud 2FA or brittle custom elliptic-curve scripts, and putting four strict verifiers in consensus is smaller, faster, and safer than either of those outcomes.

Pairing `SIGHASH` with `CHECKDATASIG` makes three practical things work natively in consensus. A mobile vault can keep a daily key in Vase and require a `P-256` Secure Enclave tap on the phone for large transfers, enforced by Lotus nodes instead of a cloud server. Cross-chain bridges and oracles can verify signed attestations from Bitcoin, Ethereum, or Solana in one VM instruction instead of burning thousands of bytes of script. And institutions with FIPS-certified `P-256` or `secp256k1` ECDSA hardware can co-sign Lotus vaults without waiting years for custom Schnorr firmware.

## Ready for Post-Quantum Without Overloading Today's Opcodes

Selectors outside `0..3` *permanently* error on `CHECKDATASIG`, and they are not "reserved for future use." Silently changing what an existing opcode's selector means creates nasty traps for wallets, static analyzers, and cost accounting. Instead, Lotus reserves **30 unassigned single-byte `OP_SUCCESS_N` opcodes** plus a **two-byte `EXT2` (`0xff`) prefix** with 256 clean extension slots, all governed by strict soft-fork upgrade rules.

Today's post-quantum signature schemes still cost kilobytes per signature, and UTXO-scale standards are still settling. Rather than freezing premature bloat into genesis or overloading `CHECKDATASIG`, we will activate post-quantum signatures later in dedicated extension opcodes so today's contracts stay unambiguous while leaving clean room to grow. If you are building hardware-backed vaults, cross-chain bridges, or contract tooling, inspect the full VM instruction set and signature profiles at [lotus.net/developers/specs/lotus-vm/](https://lotus.net/developers/specs/lotus-vm/) and [lotus.net/developers/specs/decisions/vm-semantics/](https://lotus.net/developers/specs/decisions/vm-semantics/) and let us know what you want to build on it.
