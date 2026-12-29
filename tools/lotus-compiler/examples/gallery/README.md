# Offline contract gallery

This gallery turns small source programs into compiler artifacts with exact
script bytes, method leaves, membership proofs, policy roots, ABI arguments,
source maps and static resource reports. The programs use the typed compiler
grammar in this package. All template values are deterministic public examples.

```sh
cd tools/lotus-compiler
npm ci
npm run build
gallery_scratch="$PWD/../../.scratch/contract-gallery"
mkdir -p "$gallery_scratch"
python3.13 -m venv "$gallery_scratch/venv"
export LOTUS_V2_PYTHON="$gallery_scratch/venv/bin/python"
"$LOTUS_V2_PYTHON" -m pip install -r ../lotus-v2-reference/requirements-vm.txt -r test/requirements-vm.txt
node examples/gallery/run-gallery.mjs "$gallery_scratch/out"
```

The gallery checks its Payment against the signed `fixtures/generic-payment-v2.json`
and runs the VM checks with the repository's reference VM, which uses the
node's commitment tags. Set `LOTUS_V2_REFERENCE` to another reference or pass
its directory as a second argument:

```sh
node examples/gallery/run-gallery.mjs "$gallery_scratch/out" "$VM_REFERENCE_PACKAGE"
```

With a matching reference the gallery executes the signed Payment, hashlock
and inlined helper with positive and negative witnesses, plus the linked
commitment method. It rejects a reference whose branch leaves differ.
Set `LOTUS_V2_SKIP_VM=1` to generate artifacts without Python dependencies.
The VM run supplies an illustrative explicit opcode cost schedule; those
charges are not selected P05 consensus values.

The command writes one artifact per example and a machine-readable
`summary.json`. It independently hashes each emitted script and folds each
method proof to the advertised root. A changed template public key changes the
Payment root; changing the referenced `LinkedTarget` changes the
`LinkedVerifier` root. The helper example must emit the same bytes as the
direct Hashlock example, showing that the helper is copied into its caller.

| Source | What it demonstrates |
| --- | --- |
| `payment.lotus` | One owner signature and the compiler's generic argument handling. |
| `two-key.lotus` | Two required signatures in one method. |
| `mldsa-wallet.lotus` | A post-quantum wallet: an ML-DSA-44 signature (`CHECKDATASIG` profile 4) over the input's `FULL` signing message, checked by `CHECKDATASIGVERIFY`. The spend script is 1,323 bytes with a 1,312-byte key and its static charge is 2,077 `cu` (730 of them the signature check); the witness argument is the 2,420-byte signature. A one-input, one-output spend also pays 2 `cu` per wire byte. `test/mldsa.test.mjs` checks the script and the charge against the reference model. |
| `p256-multisig.lotus` | A 2-of-3 P-256 multisig (passkeys, Secure Enclave): `checkmultisig_with(signers, sig1, sig2, k1, k2, k3, 2, 1)` compiles to one `CHECKDATAMULTISIGVERIFY` over `sighash(0)`. The bitfield `signers` names the two keys that sign; the signer who does not sign supplies nothing. Script 118 bytes, static charge 1,897 `cu` (1,740 for the two signature checks), arguments 129 bytes (bitfield and two 64-byte signatures). Written out as three `checkdatasig` calls with a count, with an empty signature for the key that does not sign, it is 157 bytes and 2,883 `cu` (arguments 128 bytes): 39 bytes and 986 `cu` more, since it pays for three checks. |
| `mldsa-multisig.lotus` | A 2-of-3 ML-DSA-44 multisig, the same shape at scheme 4. Script 3,964 bytes (three 1,312-byte keys), static charge 5,478 `cu` (1,460 for the two checks), arguments 4,841 bytes. Written out with three `checkdatasig` calls: 4,003 bytes and 6,324 `cu` (arguments 4,840 bytes), 39 bytes and 846 `cu` more. |
| `shrincs-wallet.lotus` | A post-quantum wallet on BIP 363 SHRINCS: `CHECKDATASIGVERIFY` (algorithm 7) over the input's `FULL` signing message with the empty BIP 363 context, so the owner signs on the stateful path (548 bytes for the first signature) or the stateless one (5,777 bytes). The script is 56 bytes with the 48-byte key; its static charge is 8,089 `cu` when the signature may be stateless and 876 `cu` for a 548-byte one. The signature argument carries `signs`, so a wallet can fill it. `test/shrincs.test.mjs` spends it with a real stateful signature. |
| `shrincs-indexed-wallet.lotus` | A SHRINCS wallet that keeps its next leaf index in the coin's state. `spend` takes a stateful signature (algorithm 8) from a balanced FXMSS tree of depth 9 to 16, reads the leaf index from the signature, requires it to be at least the stored index, and carries index + 1 to the change; `recover` spends with a stateless signature (algorithm 9) when the state cannot be trusted. At depth 16 `spend` is 288 bytes and 2,696 `cu`, `recover` 56 bytes and 8,089 `cu`. The on-chain index is a record, not the wallet's state: a restored wallet skips ahead or uses `recover`, and follows only its own coin lineage, since anyone can fund a coin with any `next`; "at least" rather than "equal" only keeps such coins spendable. `test/shrincs.test.mjs` spends it at depth 9. |
| `hybrid-wallet.lotus` | A hybrid wallet that needs two signatures over the input's `FULL` signing message: a BIP340 signature (`CHECKSIGVERIFY`) AND an ML-DSA-87 signature (`CHECKDATASIG` profile 6, `CHECKDATASIGVERIFY`), so the coin stays safe unless both schemes break. The spend script is 2,640 bytes with a 32-byte and a 2,592-byte key and its static charge is 5,000 `cu` (320 and 2,000 of them the two checks); the witness arguments are the 64-byte BIP340 and the 4,627-byte ML-DSA-87 signatures. `test/mldsa.test.mjs` spends it in the TypeScript VM, refuses it with either signature wrong, and checks the charge against the node's size pass. |
| `hashlock.lotus` | A 32-byte preimage compared with a bound SHA256 digest. |
| `signed-hashlock.lotus` | Signature and preimage requirements together. |
| `recovery.lotus` | Two independently committed owner and guardian methods, each with its own leaf and proof. The guardian method has no delay. |
| `helper.lotus` | A typed free helper whose operations are inlined into a method. |
| `linked.lotus` | A fully bound contract root and method leaf copied as compile-time constants into a second contract. This shows byte commitments; it does not enforce execution of the referenced contract. |
| `fungible-token.lotus` | Separate holder-wallet, mandatory transfer-rules and issuer-mint trees for a fungible token that any holder can pay to any other. |
| `token-upgrade.lotus` | Burn old tokens to mint a replacement asset; the compiler-to-VM test checks sufficient and insufficient burns, including guarded reads past a mint input. |
| `stateful-token-merge.lotus` | Edition `2026.2` stateful fungible token with declarative `state inline TokenState` supporting transfer, 1-to-2 split, and 2-to-1 UTXO merge (conserving additive weight and monotonic max lock height across merges). |
| `upgradable-token-rules.lotus` | Edition `2026.2` in-place token contract upgrade keeping the exact same `token_id`: governance publishes one reusable `checkdatasig` attestation over `(token_id, new_rules, upgrade_version)` so holders can asynchronously migrate their own UTXOs. |
| `wrapped-token-vault.lotus` | Edition `2026.2` trustless wrapped-token vault: atomic deposit + mint in 1 transaction and atomic burn + withdraw in 1 transaction with zero `approve`/`transferAndCall` and zero circular hash dependency (`VaultState` commits `wrapped_token`). |
| `atomic-dex-swap.lotus` | Edition `2026.2` constant-product atomic DEX pool: spends user token UTXO + pool reserve UTXOs in 1 atomic transaction using `mul128_wide` invariant checks and `[AtomicDexPool, token_rules]` mandatory paths. |
| `vesting.lotus` | Linear vesting with `view` functions: the amount a claim pays at a height, the successor coin's value, whether a claim is open, and when nothing remains locked. The views and the claim share one helper; a test runs each view's result through the compiled claim in the reference VM and rejects it one atom off. |
| `fixed-price-sale.lotus` | A coin of tokens sold at a fixed price, with `view` quotes: the atoms for a number of tokens (rounded up, as the script rounds), the tokens a payment buys, and the tokens left in the successor. The same test checks the views against the compiled `buy` method. |
| `oracle-price.lotus` | An oracle's price coin read without spending it (`tx.reads`). The contract authenticates the coin by its token id and positive value (`value > 0`, rejecting 0-value copies), which only the oracle can mint, then settles a binary option on the price the coin carries. A forged or 0-value coin is refused, and a superseded (spent) price coin cannot be read, so a stale price is refused (`test/oracle-gallery.test.mjs`, `test/zero-value-copy.test.mjs`). |
| `oracle-liquidation.lotus` | A loan liquidated on the oracle's current price coin rather than a signed price: a day-old signed price could be replayed, a 0-value copy is refused (`value > 0`), and a replaced price coin is spent and unreadable, so the stale price is refused. |

The contracts that pay someone (`limit-order`, `fixed-price-sale`, `vesting`, `oracle-price`,
`oracle-liquidation`) read the payment for input `i` at output `2 * i`, as the std limit order does, and
check its asset and exact shape. `PartialLimitOrder` and `stateful-allowance` also accept it at output
`2 * i + 1`. Anywhere else it could be the payee's own money, paid out by another contract in the same
transaction. Only XPI may go to the fee, so a coin of tokens is paid in full.
`test/hidden-payment.test.mjs` tries the hidden, worthless, stamped, short and shared payments.

The fungible token gallery can also be generated on its own:

```sh
cd tools/lotus-compiler
npm ci
npm run build
# LOTUS_V2_PYTHON points to the environment described in the compiler README.
node test/generate-fungible-token-fixture.mjs
node examples/gallery/run-fungible-token.mjs /absolute/path/to/private/scratch/token-gallery
npm test
```

The fixture `fixtures/fungible-token-v2.json` was generated from an earlier,
single-owner form of the template, kept as `fixtures/fungible-token-v2.lotus`:
its rules required the one `TokenWallet` root they were compiled with, so a
token could only move between coins of that one owner. The compiler regenerates
the fixture byte for byte from that source with its current optimizer. The
daemon's native validator retains the earlier signed bytes and their original
fixture digest as a historical test vector. The public-only fixture uses
BIP340's published test scalar 3 in the local generator. It contains three chained transactions: a two-input mint, a
two-input transfer, and a three-input merge that spends both transfer token
outputs (700 + 250 units) plus the native change output into one 950-unit token
output with no token burn. The runner rebuilds all three transactions, checks
wire bytes, TxID, TxHash, method proofs, Schnorr signatures and
candidate-profile fee/token arithmetic, then executes every method invocation
in the repo-local reference VM: five for mint/transfer and five for the merge
(wallet and rules on each token input, wallet on the native input). It also
checks rejection of an unauthorized issuer signature, a bypass path, a token
output missing the wallet path, and an explicit burn output; for the merge it
checks that dropping either the wallet or the rules path from the merged output
is rejected. The machine-readable result is
`fungible-token-summary.json` in the requested output directory. The gallery
runner uses the independent Python VM. Native framing/signature checks and charged execution of all
mint, transfer and merge invocations can additionally be run with the
separately built V2 native checker ([build instructions](../../README.md)):

```sh
node test/run-native-token-fixtures.mjs /path/to/compiler_token_native_check
```

The native runner applies the same proof, selector and re-signed
missing-rules / missing-wallet path rejections to both transfer and merge.

For an artifact-only run without Python, use:

```sh
LOTUS_V2_SKIP_VM=1 \
node examples/gallery/run-fungible-token.mjs /tmp/lotus-v2-token-gallery
```

`FungibleToken` is a mint-only tree. Its root is the token ID. `FungibleRules`
is a separate spend tree that runs on every spend of a token coin and checks
every output carrying that token ID: the `FungibleRules` root must appear on
**every path**, and no path may consist of the rules branch alone. The issuer's
mint method enforces the same on freshly minted outputs. The rules name no
holder. Each holder compiles `TokenWallet` with their own key and adds it next
to the rules: a holder output has `branches=[FungibleRules,TokenWallet]` and
`paths=[[0,1]]`, so spending it requires the rules witness and that holder's
signature, and a transfer may create outputs for any other holder.
`paths=[[0,1],[1]]` is a valid policy shape but violates the token rule,
because the second path bypasses the rules branch. `branches=[FungibleRules]`,
`paths=[[0]]` violates it because no signature would be needed to spend, as
does a second path `[0]` beside `[0,1]`. A test runs a mint to one holder and
a transfer to another through the reference VM, together with these
rejections.

The example mints 1,000 units, transfers 700 and 250 while implicitly burning
50, then merges the 700- and 250-unit outputs back into one 950-unit output.
A token `IS_BURN` output has no paths, so the rules script rejects it; the burn
is the difference between consumed and created token amounts (zero for the
merge). The issuer can mint again under the same token ID. There is no supply
cap or allowance state in this example.

V2 daemon patch 032 pins this fixture (SHA-256 `5e9151b9…fc716`) in the
standalone native ordinary validator, which applies the signed mint, transfer
and merge against a development UTXO view and rejects an inflated merge, a
dropped token input and a missing rules witness. Regenerate that header only
through a new daemon patch, using `node test/emit-ordinary-fixture-header.mjs`.
This is still transaction-level validation; no block containing these
transactions has been connected.

`summary.json` reports compile, proof, transaction framing, signature, VM,
accounting and block stages separately. The generic Payment method has its own
public signed fixture. The runner reconstructs its transaction wire, TxID,
TxHash and signing message, checks its Schnorr signature, and asks the VM to
execute correct and altered signatures. The other examples are compiler
artifacts, with VM checks only for hashlock, helper and linked in the base
runner. The separate fungible-token runner reports its own stages. Its VM
results are invocation-level checks with caller-supplied digests and
illustrative opcode costs; no block has been connected. The current
compiler/runtime does not implement a stateful counter, allowance state or
relative recovery delay. Those examples remain in the
semantic specification at `docs/lotus/examples/README.md`. No node,
network, wallet or private key is needed to run this gallery.

The source syntax and artifact are candidate tooling, not a deployed contract
language or mainnet consensus result. The checked-in tests also reject missing
template bindings and cyclic `contract_root` dependencies.

## Ethereum signer

`ethereum-signer.lotus` locks a coin to an Ethereum address. The spender reveals
the 64-byte public key and signs `sighash(0)` with `personal_sign`; the script
checks `keccak256(key)[12:]` against the address, rebuilds the
`personal_sign` digest with `KECCAK256` and verifies the signature with
`CHECKDATASIG` algorithm 3 (secp256k1 ECDSA). `test/ethereum-signer.test.mjs`
spends it on the compiler's VM and measures it, with the contract-gap review's
two raw scripts rebuilt on the opcode:

| Script | With `KECCAK256` | Keccak-256 emulated in script |
| --- | --- | --- |
| Ethereum address check | 9 B, 29 cu | 4,246 B, 55,564 cu |
| `personal_sign` check | 90 B, 478 cu | 8,569 B, 111,431 cu |
| `EthereumSigner.spend` (compiled) | 146 B, 609 cu | — |
| `EthKeyVault.spend` (EIP-712 `eth_signTypedData_v4`, compiled) | 207 B, 698 cu | — |

`eth-key-vault.lotus` extends the same `KECCAK256` + `CHECKDATASIGVERIFY` (profile 3)
address-binding pattern to EIP-712 `eth_signTypedData_v4` (`keccak256(0x1901 || domain_separator || keccak256(typehash || sighash(0)))`),
with browser-safe TypeScript helpers in `@givelotus/compiler/eth-key-vault`
(`buildEthKeyVaultTypedData`, `stripEcdsaRecoveryByte`, `normalizeLowS`,
`prepareEthKeyVaultSignature`) tested in `test/eth-key-vault.test.mjs`.

## BLS12-381 proofs

`bls12-381/` holds two pairing checks on `BLS_G1_MSM` and `BLS_PAIRING_CHECK`,
each with a real fixture, spent and refused on the compiler's VM by
`test/bls12-381.test.mjs`:

| Contract | Spend arguments | Script, static charge |
| --- | --- | --- |
| `groth16-verifier.lotus`: Groth16 with one public input, the verifying key in the script | proof A, B, C and the public input | 498 B, 17,458 cu |
| `kzg-opening.lotus`: a KZG opening of a committed polynomial at a point | the opening proof | 410 B, 13,456 cu |

Both fit one invocation (1,000,000 cu) many times over. `groth16-fixture.json`
is a proof of `x^3 + x + 5 = 35` made by `groth16-generator/` (arkworks 0.5,
exact pins in `Cargo.lock`, a fixed seed); `kzg-fixture.json` is a toy setup
and a degree-7 polynomial from `kzg-generator.py` (py_ecc, the reference's
requirements). The Groth16 contract pays whoever presents a valid proof; a
real lock binds the proof to the spend.

## RSA signer and modular arithmetic

`rsa-signer.lotus` locks a coin to an RSA-2048 key with exponent 65537. Wide
numbers are byte strings holding the VM's little-endian number; the spender
signs a padded `sha256(sighash(0))` read little-endian (not PKCS #1 byte
order) and the script checks it with one `mod_exp`. Its views expose
`mul_mod`, `mod_exp` and `mod_inv`. `test/modular-arithmetic.test.mjs` spends
it with a freshly generated key and re-measures the contract-gap review's raw
scripts on `MULMOD`, `MODEXP` and `MODINV`:

| Script | With the modular opcodes | `MUL` then `MOD` |
| --- | --- | --- |
| `RsaSigner.spend` (compiled) | 320 B, 2,397 cu | — |
| RSA-2048 verify, e = 65537 (raw) | 2,050 cu | 5,625 cu |
| Field multiply in a 256-step loop, per step | 38 cu (BN254), 43 (secp256k1, BLS12-381), 137 (RSA-2048) | 43, 46, 49, 325 |
| secp256k1 field inverse | 1,090 cu (`MODINV`), 2,139 (`MODEXP` p − 2) | 11,868 B unrolled: over the script limit |
