# Treasury multisig: creating keys and spending

This guide follows the native multisig RPCs on Lotus reset staging. Use a build
that includes those RPCs. The node's `wallet_multisig_version7.py` test covers
this workflow on regtest with version 7 wallet transactions and standard
transaction policy. The owner and signers should check the address and rehearse
the full flow on regtest before using it on the treasury's network.

## What the treasury address is

The node wallet builds a native type-0 address for a single `CHECKMULTISIG`
script. For an m-of-n policy, any `m` of the `n` keys can sign after the
transaction is drafted. The script commits to the x-only part of each
compressed public key, in the order you supply, and to the signature threshold.
The node accepts up to 64 keys and rejects keys with the same x coordinate.
Spending reveals all `n` keys. The script and signature rules are in
[P03](../decisions/vm-semantics.md#checkmultisig).

An address built under the separate **xpimulti/1** convention commits to a tree
with one leaf per signer set. That convention sorts x-only keys and fixes the
signer set before signing. For coins already at such an address, keep the
original policy, compiler artifacts, and signing tools. Creating a new native
multisig address for the same keys leaves those coins at their existing address.

### Which form is cheaper

Both forms price each signature at 320 `cu`: xpimulti/1's leaves check all but
the last signature with `CHECKSIGVERIFY` and the last with `CHECKSIG`, and the
node's `CHECKMULTISIG` script checks each signature at the same price. Per input, in bytes of witness and in cost
units (`2 · bytes + script charge`), with the proof depth of the best and the
worst leaf:

| Policy | xpimulti/1 leaves | xpimulti/1 witness | xpimulti/1 cost | `CHECKMULTISIG` witness | `CHECKMULTISIG` cost |
| --- | --- | --- | --- | --- | --- |
| 2-of-3 | 3 | 233 to 265 B | 1,178 to 1,242 `cu` | 237 B | 1,226 `cu` |
| 3-of-5 | 10 | 364 to 428 B | 1,796 to 1,924 `cu` | 368 B | 1,878 `cu` |
| 11-of-15 | 1,365 | 1,254 to 1,446 B | 6,424 to 6,808 `cu` | 1,221 B | 6,494 `cu` |

- xpimulti/1 pays 32 bytes for each step of the proof and nothing for the keys
  that did not sign. It is cheaper when few keys are left out and the tree is
  shallow, and it reveals only the keys that signed. The signer set is fixed
  when the transaction is created, and the policy is limited to 16 keys and
  12,870 leaves.
- `CHECKMULTISIG` pays 33 bytes and 68 `cu` for each key that did not sign and
  has no proof. It costs the same
  whichever keys sign, allows up to 64 keys, and lets any m of the n sign after
  the transaction is built, because the bitfield and the signatures are not
  part of the TxID. Every spend reveals all n keys.

For a 2-of-3 or 3-of-5 treasury the two forms are within 100 cost units per
input either way. Choose by whether the signers should be free to change after the
transaction is drafted (`CHECKMULTISIG`) or the unused keys should stay
private (xpimulti/1).

## 1. Each signer creates a key (on their own machine)

Do this on a machine you control. Use a `lotusd` build that supports the native
multisig RPCs and is fully synced to the treasury's network. Create an
encrypted `treasury-signer` wallet using your local wallet setup. Set
`descriptors=false` if you use `createwallet`, which selects the key store
used by the native multisig RPCs.

```bash
lotus-cli -rpcwallet=treasury-signer getnewaddress "treasury key" native
lotus-cli -rpcwallet=treasury-signer getaddressinfo '<your native address>'
```

The address is only used to obtain a key. The treasury receives at the
multisig address from step 2, never at this one.

Keep only the `pubkey` field (66 hex characters, starting `02` or `03`). The public
key is safe to send to the coordinator. **Never send the private key, the wallet
file or the passphrase to anyone.**

Back up the signer wallet right away and keep the backup offline:

```bash
lotus-cli -rpcwallet=treasury-signer backupwallet /path/to/offline/treasury-signer.bak
```

The backup is encrypted with the passphrase. Store the passphrase separately from
the backup. Losing more than `n - m` signer keys loses the treasury.

## 2. Build the treasury address (every signer checks it)

Agree on the signature threshold and one ordered list of compressed public
keys. Anyone can check the address with those public keys.

```bash
lotus-cli createmultisig 2 '["<pubkey1>","<pubkey2>","<pubkey3>"]' native
```

The native reply contains two fields.

- `address` is the treasury address (`xpi1...` on mainnet).
- `redeemScript` is the hex-encoded script the address commits to.

**Every signer runs `createmultisig` independently.** Use the same network,
threshold and public keys in the same order. Compare each full public key in
its position over a second trusted channel. Compare the complete `address`
and `redeemScript` before anyone shares or funds the address. Changing key
order produces a different script and address.

## 3. Register the script in each signer wallet

Each signer adds the same script to the wallet that holds their key. The wallet
tracks coins at the shared address in its watch-only balance, and can contribute
its own signature to a payment.

```bash
lotus-cli -rpcwallet=treasury-signer addmultisigaddress 2 \
    '["<pubkey1>","<pubkey2>","<pubkey3>"]' "treasury" native
lotus-cli -rpcwallet=treasury-signer getaddressinfo '<treasury address>'
```

Compare the returned `address` and `redeemScript` with step 2. For the 2-of-3
example, `getaddressinfo` should show `native: true`, `iswatchonly: true`,
`script: "multisig"`, `sigsrequired: 2` and the three x-only `pubkeys` in order.
Register the script before funding the address. If payments have already
confirmed, rescan from before the first payment with `rescanblockchain`.

## 4. Spending

1. **One registered signer prepares the payment.** Use a signer wallet with
   private keys. Pass the payment outputs, an empty list to leave recipient
   amounts unchanged by the fee, and the treasury address as `from`.

   ```bash
   lotus-cli -rpcwallet=treasury-signer walletcreatefundednativepsbt \
       '[{"<recipient XPI address>": 100}]' '[]' '<treasury address>'
   ```

   The result includes the unsigned `psbt`, exact `fee` and
   `recipient_amounts` in XPI, and `changepos` (`-1` when there is no change).
   The wallet selects confirmed coins at `from`, returns change there, and
   prices the fee for the size and signature threshold using the node's
   published rates. It rejects outputs below the current dust limit. Use
   `getfeerateinfo` to inspect the current rate and dust limit.

2. **Each participating signer reviews and signs** on their own synced node.

   ```bash
   lotus-cli decodepsbt '<PSBT>'
   lotus-cli -rpcwallet=treasury-signer -stdinwalletpassphrase walletpassphrase 60
   lotus-cli -rpcwallet=treasury-signer walletprocesspsbt '<PSBT>'
   lotus-cli -rpcwallet=treasury-signer walletlock
   ```

   In `decodepsbt`, check the chain ID, inputs, output branch roots and amounts
   in `tx.vout`. An output's `value_atoms` is a decimal string in atoms.
   Compare each output with the intended recipient's native branch root and
   check that any change returns to the treasury. Review the fee against the
   spent inputs and outputs before signing.

   `signed_slots` is the number of signature slots that call filled, up to one
   per input for a signer with one key. Any two signers in the example can
   pass along the updated `psbt` and sign in turn. To sign in parallel, each
   signs the same unsigned PSBT and the coordinator combines the results.

   ```bash
   lotus-cli combinepsbt '["<first signed PSBT>","<second signed PSBT>"]'
   ```

3. **Finalize and broadcast once the signatures are complete.**

   ```bash
   lotus-cli finalizepsbt '<signed or combined PSBT>'
   ```

   Check that `complete` is `true` and the result contains `hex`. Use that
   value to broadcast the transaction, then track the transaction ID until it
   confirms.

   ```bash
   lotus-cli sendrawtransaction '<hex>'
   ```

## Limitations to know before the launch

- **Each signing node must be synced.** A signer's wallet authenticates the
  spent coins against its node's confirmed coin set. A signer machine can stay
  off the public internet if it syncs from a node the signer trusts.
- **Only confirmed coins can be spent through a PSBT.** The wallet authenticates
  the inputs against the confirmed state at the tip.
- **The wallet's payment builder uses full-transaction signatures.** Those are
  mode 0 (`FULL`).
- **Payout destinations.** How miners, staking and the treasury payout choose native
  addresses is not in the spec (`addresses.md`). A treasury payout to the type-0
  address above can be spent with this procedure.
- **Keep wallet backups current.** A signer key from `getnewaddress` comes from
  the wallet's HD seed. Back up the wallet after creating the key and registering
  the shared script.
