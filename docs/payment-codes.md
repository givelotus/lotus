# Lotus payment-code prototype

Status: experimental SDK prototype; not a consensus or wallet recovery format yet.

## Address and notification

A payment code is a Lotus typed address with selector `2` and a 64-byte
payload: `scan_xonly || spend_xonly`. The address retains the ordinary Lotus
network HRP and checksum. It is a descriptor only; outputs must use a normal
spendable address. Selector `2` is not added to the chain descriptor's
spendable address types.

Both keys come from the wallet's existing recovery seed via BIP32, never
separate random wallet secrets. Account `a` uses `m/44'/10605'/a'/2'/0'` for the scan secret
and `m/44'/10605'/a'/2'/1'` for the spend secret. This keeps the keys
separate and makes the payment code reproducible from the same recovery seed.
The account and derivation path are protocol data and must be shared by Vase's
web and Dart implementations.

Derivation vector (32-byte seed `00` repeated 31 times followed by `29`,
account 0): scan x-only key
`3ed7ed9b6c0be727d2cb89ac730e1321cb4245f76c2ee137ef105928667386e1`, spend
x-only key `91effef81f471ddc8bcc4235899dc725f33279027fd45f4d4ad83adb66ace573`.

For network binding, the prototype takes the consensus `chain_id` and
`genesis` from the node's explorer status. It excludes Chronik `profile_id` so
independent indexers on the same chain derive the same addresses. A sender creates a fresh
ephemeral secp256k1 keypair `e, E` for each payment. It puts a zero-value burn
output in the transaction with two ordered branches:

1. `BLAKE3("Lotus/payment-code/notify/1\0" || "Lotus/payment-code/network/1\0" || chain_id || genesis || scan_xonly || spend_xonly)`
2. `E`, the ephemeral x-only public key

Burn outputs have no paths. The sender and receiver compute `S = e * scan_pub`
and `S = scan_priv * E`, respectively. They derive a nonzero tweak by hashing
the domain `Lotus/payment-code/tweak/1\0`, the chain ID and genesis, compressed
shared point, and a four-byte big-endian retry counter. Interpret the 32-byte
digest as a big-endian integer and reduce modulo the secp256k1 order, retrying
zero.
The destination key is `spend_pub + tweak*G`; the receiver derives its private
key as `spend_priv + tweak` (normalizing x-only keys to even Y). The output
then uses the ordinary type-1 keyhash branch root. No sender counter or chain
prefix scan is needed: each unique `E` identifies its own derived branch.

## Recovery query

The client checks Chronik's status binding, queries `/v2/explorer/v1/branches/outputs`
for the exact marker with `include_burn: true`, and pins all pages to the first
response's `snapshot_token`. It accepts only burn records with exactly the
expected marker and one 32-byte ephemeral key. It derives the one-time branch
for each notification and queries historical outputs only for those branches,
in bounded batches under the same snapshot. Thus discovery work grows with
notifications to this code rather than all chain transactions or a guessed
address prefix.

## Security and limitations

The marker and ephemeral key are public, not ciphertext. A chain observer can
recognize the stable marker and link notifications to one payment code. The
observer cannot derive the ECDH shared point or one-time destination key from
the payment code and `E` alone. When a notification burn and payment output
share a transaction, that transaction-level relationship is visible. The burn
also costs transaction space and fee. These privacy and fee tradeoffs need
product review before wallet integration.

This prototype only implements address encoding, key derivation, zero-value
burn encoding, and the two-stage Chronik recovery query in the TypeScript SDK.
It does not create/sign/broadcast the full transaction, persist seed paths in
Vase, prove recovery after a real on-chain notification, or support reorg
reconciliation beyond Chronik's pinned snapshot. Those are required before
calling payment codes production-ready. Do not reuse an ephemeral private key.
