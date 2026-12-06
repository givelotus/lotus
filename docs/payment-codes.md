# Lotus payment-code prototype

Status: experimental SDK protocol; not yet a production wallet format.

## Address and key derivation

A payment code is a Lotus typed address with selector `2` and a 64-byte
payload: `scan_xonly || spend_xonly`. The ordinary Lotus network HRP and
checksum bind the address to a network. It is a descriptor only; outputs use
the normal spendable type-1 keyhash address. Selector `2` is not a spendable
output type.

Both keys come from the wallet's existing recovery seed using BIP32. Account
`a` uses `m/44'/10605'/a'/2'/0'` for the scan secret and
`m/44'/10605'/a'/2'/1'` for the spend secret. Account and path are protocol
data shared by Vase web and Dart.

Derivation vector (32-byte seed `00` repeated 31 times followed by `29`,
account 0): scan x-only key
`3ed7ed9b6c0be727d2cb89ac730e1321cb4245f76c2ee137ef105928667386e1`, spend
x-only key `91effef81f471ddc8bcc4235899dc725f33279027fd45f4d4ad83adb66ace573`.

Payment vector for that seed, regtest chain ID `00` repeated 32 bytes,
Chronik genesis
`fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419`, and
ephemeral scalar `7`: marker
`81640b27c1a6821bd257c0dcd90553f58672e70bf374524d2f9e9d92049f3f93`,
ephemeral x-only key
`5cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc`,
recognition tag
`21b2f58f601b6bacf931297f6fc3fa38912e30aa127a88c37979e5f495bbe313`,
destination x-only key
`94d424ea793de0b39cd2d781d85b990146a68200ae9cef62a3ca18be51a4d1f6`, and
destination branch root
`27769988261862e865fda444269a1a5365b29197a478215ae880f69886592f14`.

## Payment notification and destination

Network binding uses the consensus `chain_id` and `genesis` from explorer
status, excluding Chronik `profile_id` so independent indexers on the same
chain derive the same values. Define
`N = "Lotus/payment-code/network/1\0" || chain_id || genesis`.

For each payment the sender generates a fresh random secp256k1 scalar `e` and
publishes its x-only point `E = e*G`. The transaction includes a zero-value
burn output with no paths and exactly three ordered branches:

1. Generic protocol marker:
   `BLAKE3("Lotus/payment-code/notify/1\0" || N)`.
2. The fresh ephemeral x-only public key `E`.
3. Recognition tag:
   `BLAKE3("Lotus/payment-code/recognize/1\0" || N || compressed(S))`.

The sender computes `S = e * scan_pub`; the recipient computes `S = scan_priv *
E`. Only a wallet holding the scan secret can verify the recognition tag.
Because the marker is generic and the tag is fresh per notification, the chain
does not expose a stable per-code marker. All clients still see generic
payment-code activity and the public ephemeral key.

The sender and recipient derive a nonzero tweak by hashing
`"Lotus/payment-code/tweak/1\0" || N || compressed(S) || counter`, where
`counter` is a four-byte big-endian retry counter. Interpret the BLAKE3 digest
as a big-endian integer and reduce modulo the secp256k1 order, retrying zero.
The destination key is `spend_pub + tweak*G`; the recipient derives the private
key as `spend_priv + tweak`, normalizing x-only keys to even Y. The payment
output uses the ordinary type-1 keyhash branch root. Every payment uses a new
ephemeral scalar; never reuse `e`.

## Recovery query

The client checks Chronik's status binding, queries indexed output history at
`/v2/explorer/v1/branches/outputs` for the generic marker with
`include_burn: true`, and pins every page to the first response's
`snapshot_token`. It validates candidate burn shape and tests the recognition
tag locally. It derives a one-time output branch only for matching
notifications, then queries historical spendable outputs (`include_burn: false`)
for those exact branches in bounded batches under the same snapshot.

This queries indexed payment-code notification burns, not all transactions or
an address-prefix range. Since the marker is shared, the first query sees
notifications for every payment code on that chain; the second-stage output
query is limited to notifications recognized by this wallet.

For repeated syncs, a wallet may pass previously recognized notification
outpoints to the SDK. The SDK still walks the burn-index pages at one current
snapshot, but skips ECDH and output-history queries for those known outpoints.
On success it returns the complete set of recognized outpoints present at that
snapshot. Replace the saved set only after the whole scan succeeds. A rescan
that no longer finds a previously saved outpoint drops it from the returned
set, so orphaned notifications can be removed after a reorg. A fresh seed
recovery starts with no known set and rediscovers all indexed notifications.

## Security and limitations

The marker, ephemeral key, and recognition tag are public. Observers can see
protocol notifications and transaction-level relationships when a notification
burn and payment output share a transaction. The generic marker does not link
notifications to a particular code. A payment code and `E` do not reveal the
ECDH shared point or one-time destination key. However, the Stage-2 recovery
query sends batches of recognized destination branch roots to Chronik, which
reveals both the set of recognized destination roots and their co-ownership to
the Chronik server (unless the wallet connects to a user-controlled indexer).
A malicious or faulty indexer can also omit history; client-side shape checks
do not prove chain inclusion.

The SDK derives payment-code keys, constructs the notification burn and
ordinary payment outputs, and performs the two-stage Chronik recovery query. It
does not yet construct, sign, or broadcast a complete funded transaction,
persist payment-code usage in Vase, or prove recovery from a real on-chain
notification. Wallets must atomically persist the returned recognized-outpoint
set and remove orphaned payment records after a rescan. Those pieces are
required before calling payment codes production-ready.
