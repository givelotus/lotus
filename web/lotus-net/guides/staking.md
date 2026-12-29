Avalanche voting gives Lotus finality on top of Proof-of-Work, once enough stake takes part, without forcing you to lock coins inside a special staking contract. Your stake stays in ordinary, spendable UTXOs that you control with your own keys.

This guide walks through stake proofs, offline master-key delegation, the required daemon flags, and the 25% coinbase staking reward.

## How stake proofs work

A Lotus validator proves stake by signing a cryptographic **proof** over one or more confirmed UTXOs. Your coins stay in ordinary addresses without lock scripts or covenants, and you keep full spending control at all times.

The tradeoff is simple and direct: the moment you spend any UTXO included in a proof, the network detects that the outpoint is gone and invalidates that proof. You lose your validator weight until you build a fresh proof with your remaining confirmed UTXOs.

Staking does not extend a coin's life. Like any other coin, a staked UTXO [expires](/developers/specs/monetary/#coin-expiry), one year after it was created unless its fee bought longer, and then anyone can take it. Before that date, send it to yourself, wait for the confirmations below, and build a new proof. Coins paid directly by a block last about 80 years.

Every proof must meet three consensus thresholds:

- **Minimum per UTXO:** `10,000 XPI`
- **Minimum confirmations:** `2,016` blocks (roughly 2.8 days at 2-minute block times)
- **Maximum UTXOs per proof:** `1,000`

If your balance is spread across dozens of small UTXOs below `10,000 XPI`, consolidate them into larger outputs first and wait for `2,016` confirmations before building your proof.

## Build a stake proof

You create the proof with `buildavalancheproof`, which signs each UTXO with its spending key and binds them to a **master public key** and a **payout address**.

```bash
lotus-cli buildavalancheproof \
  1000 \
  0 \
  "<master_pubkey_hex>" \
  '[{"txid":"<txid>","vout":0,"amount":10000.0,"height":120000,"iscoinbase":false,"privatekey":"<utxo_wif>"}]' \
  "<payout_xpi1_address>"
```

The arguments are:

1. **Sequence number (`1000`):** monotonically increasing integer. Bump this if you replace an older proof for the same master key.
2. **Expiration (`0`):** unix timestamp after which the proof expires, or `0` for no expiration.
3. **Master public key:** compressed secp256k1 public key bound to the proof identity.
4. **Stakes array:** list of confirmed UTXOs (`>= 10,000 XPI`, `>= 2,016` confirmations, at most `1,000` entries).
5. **Payout address:** standard `xpi1...` address where staking rewards will be paid.

Save the hex string returned by `buildavalancheproof`. You will pass it to `lotusd` as `-avaproof`.

## Keep your master key offline with delegation

Running a hot master key on a public server is unnecessary risk. Instead, generate your master keypair offline, build the proof against the master public key, and sign a **delegation** to a separate hot key stored on your validator node.

Generate a delegation on your offline machine:

```bash
lotus-cli delegateavalancheproof \
  "<limited_proof_id>" \
  "<master_privkey_wif>" \
  "<delegated_hot_pubkey_hex>"
```

If the validator server is ever compromised, you rotate the hot key by issuing a new delegation or bumping the proof sequence number. Your underlying UTXOs and your master key never touch the online machine.

## Start `lotusd` as a Snowstorm validator

Add the Snowstorm and staking flags to `lotusd.conf` (or pass them on the command line):

```ini
avalanche=1
avalanchestakingrewards=1
avaproof=<proof_hex>
avamasterkey=<hot_or_master_privkey_wif>
# Include when using an offline master key:
avadelegation=<delegation_hex>
```

A quick breakdown of what each flag does:

- `-avalanche=1` enables the Snowstorm consensus engine and peer polling.
- `-avalanchestakingrewards=1` enforces selection of the staking reward winner in block templates and validation.
- `-avaproof=<hex>` registers your signed stake proof with the node.
- `-avamasterkey=<wif>` supplies the private key that signs polls (use the delegated hot key when `-avadelegation` is set).
- `-avadelegation=<hex>` proves that your offline master key authorized the hot signing key.

Restart `lotusd` after updating `lotusd.conf`. Your node will advertise its proof to peers and join the active quorum once enough stake is online, participating in pre-consensus and block finalization polls.

## How the 25% staking reward is paid

Every Lotus block splits its coinbase subsidy three ways: roughly 50% to the miner, 25% to the selected staking validator, and 25% to the treasury.

When your proof is selected as the staking winner for a block, the miner writes your **25% staking reward directly into that block's coinbase transaction**, sent straight to the `payoutAddress` embedded in your proof.

The payout arrives automatically without a separate claim RPC. The reward output behaves like any other coinbase output on Lotus: once standard coinbase maturity passes, you can spend it normally from your wallet.

Keep your payout address separate from the UTXOs backing your proof. That way you can spend staking rewards freely without accidentally touching a staked UTXO and invalidating your proof.

## Monitor your validator

Use three RPCs to inspect quorum health and your validator status:

```bash
# Overall Snowstorm quorum, stake weight, and local proof status
lotus-cli getavalancheinfo

# Snowstorm finality metrics and recent poll activity
lotus-cli getsnowstorminfo

# Check the current staking reward winner for the active tip
lotus-cli getstakingreward "$(lotus-cli getbestblockhash)"
```

In `getavalancheinfo`, confirm that `local.verified` is `true`, `local.verified_status` reports active participation, and your node sees a healthy peer count in the quorum. If you spend a staked UTXO by mistake, `getavalancheinfo` will flag the proof as invalid right away so you can rebuild it.
