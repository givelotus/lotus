# Four Curves, Zero Ambiguity: `CHECKDATASIG`, Hardware Enclaves, and Cross-Chain Interop

Most blockchains pick one signature curve at genesis and tell the rest of the world to deal with it.

Pick only `secp256k1` ECDSA, and verifying a signature from an iPhone Secure Enclave (`P-256`) or a Solana wallet (`Ed25519`) turns into a brutal, expensive mess of hand-rolled elliptic-curve math inside a smart contract. Pick only `Ed25519`, and talking cleanly to Bitcoin or Ethereum hardware security modules hits the exact same wall.

Lotus fixes this directly in the virtual machine.

For everyday spending, Lotus uses native **BIP-340 Schnorr** (`CHECKSIG`) over a fast, fixed-size `O(1)` BLAKE3 sighash. Right beside it, the VM pairs **`SIGHASH`** (which pushes that exact 32-byte transaction digest onto the stack) with **`CHECKDATASIG`**, supporting **four strictly specified signature profiles (`0..3`)**.

## One Instruction, Four Strict Profiles

Every `CHECKDATASIG` call takes a signature, a 32-byte message, a public key, and an explicit algorithm selector (`0..3`). Wrong key length, malformed encoding, or any selector outside `0..3` rejects immediately. A 64-byte signature can never ambiguously mean two different curves:

- **Profile `0` — BIP-340 Schnorr (`secp256k1`):** 32-byte x-only public keys and 64-byte signatures. Fast, clean, native to Lotus wallets, vaults, and oracle attestations.
- **Profile `1` — P-256 ECDSA (`secp256r1`, strict low-S, no DER):** The curve built into **Apple Secure Enclave (Face ID and Touch ID)**, **Android StrongBox**, and **YubiKeys**. A Lotus vault can require a hardware-enclave co-signature directly on-chain alongside your recovery key. No custodial server. No SMS 2FA. (And the spec is honest about the boundary: P-256 verification alone is not a full WebAuthn assertion; WebAuthn contracts still check the application challenge and origin payload.)
- **Profile `2` — Strict Prime-Subgroup Ed25519:** The native curve of **Solana, SSH, Signal, and modern TLS**. Ed25519 has a notorious history of splitting consensus on other chains because libraries disagree on small-order points and cofactored verification. Lotus kills that bug at the spec level: `A` and `R` must be canonical non-identity points in the prime-order subgroup, verified strictly against `[S]B = R + [h]A`.
- **Profile `3` — `secp256k1` ECDSA (strict low-S, no DER):** The workhorse of Bitcoin, Ethereum, and legacy banking HSMs and smart cards that cannot yet speak BIP-340 Schnorr. Dropping DER framing and enforcing canonical low-S eliminates decades of signature-malleability edge cases in one shot.

## What This Actually Buys You

Because `SIGHASH` feeds the exact same transaction digest into `CHECKDATASIG`, non-native curves are first-class citizens:

- **Hardware-enclave 2FA vaults:** Keep your daily key in Vase and require a P-256 Secure Enclave tap on your phone for large transfers. Enforced by Lotus consensus, not a cloud server.
- **Clean cross-chain bridges and oracles:** Verify signed attestations from Bitcoin, Ethereum, or Solana in a single VM instruction instead of burning thousands of bytes of brittle script.
- **Day-one HSM support:** Institutions with existing FIPS-certified P-256 or secp256k1 ECDSA hardware can co-sign Lotus vaults without waiting for custom firmware.

## Ready for Post-Quantum Without Overloading Today's Opcodes

One detail separates disciplined protocol engineering from quick hacks: **selectors outside `0..3` permanently error on `CHECKDATASIG`.** They are not "reserved for future use."

Silently changing what an existing opcode's selector means creates hidden traps for wallets and static analyzers. Instead, Lotus reserves **30 unassigned single-byte `OP_SUCCESS_N` opcodes** plus a **two-byte `EXT2` (`0xff`) prefix** (256 clean extension slots) governed by strict soft-fork upgrade rules. When post-quantum signature schemes mature enough to fit cleanly in UTXO transactions, Lotus activates them in dedicated extension opcodes—zero ambiguity, zero risk to existing contracts.

*Inspect the full VM instruction set and signature profiles at [lotus.net/developers/specs/lotus-vm/](https://lotus.net/developers/specs/lotus-vm/) and [lotus.net/developers/specs/decisions/vm-semantics/](https://lotus.net/developers/specs/decisions/vm-semantics/).*
