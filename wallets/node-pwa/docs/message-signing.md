# Message-signing ownership

`ChainAdaptor.signMessage` and `ChainAdaptor.verifyMessage` own scheme
selection from the authenticated connection's immutable `ChainConfig`.
They are an application interface, not new JSON-RPC methods. A caller cannot
supply arbitrary signing domains or executable scheme descriptions.
`DaemonWalletMessageProvider` uses the existing wallet `signmessage` RPC;
keys stay in that wallet. Unlock/relock belongs to the existing secure wallet
interaction, not to a browser key implementation.

The Sign/Verify UI selects the scheme advertised by the connected node.
The browser delegates the signature and its verification to that node.

## Implemented legacy scheme

The adapter's `ecash-compact-ecdsa-v1` preserves existing Qt/daemon behavior:

1. Encode `eCash Signed Message:\n` and the exact message as UTF-8 strings,
   each prefixed with Bitcoin CompactSize byte length.
2. Double-SHA256 that serialization.
3. Use the daemon's recoverable compact ECDSA signature: 65 bytes, including
   the recovery/compression header, encoded as base64.
4. Recover the public key and compare its existing serialized-key PKHash
   destination with the supplied legacy P2PKH address.

Message whitespace, Unicode and line breaks are not trimmed or normalized
by the adapter. Verification preserves the existing RPC's false result for
a mismatch and its errors for malformed signatures or unsupported addresses.
There is no new message-domain RPC, no eCash format replacement and no
transaction-signature change. This compact ECDSA format is separate from
transaction Schnorr signatures.

The local digest oracle and compact-signature structure checks are not
presented as cryptographic ownership verification. The bundle currently has
no secp256k1 recovery/HASH160 verifier. Full verification uses the existing
node `verifymessage` RPC; adapter signing also checks the provider's returned
signature with it before reporting success. Private keys are never exported.

## Native Lotus messages

The node advertises `lotus-chain-bound-compact-ecdsa-v1`, the
`native_keyhash_message_signing` capability, and the supported address format,
network prefix, and key-hash type. The adapter validates that contract and
accepts a single-key Lotus address for the connected network. It sends the
exact message to the selected wallet's `signmessage` call and checks the
result with the node's `verifymessage` call.

The node includes the network's signing ID in the message digest. The
TypeScript SDK tests the published regtest proof and rejects that proof
under another signing ID. Browser tests exercise the capability checks,
wallet ownership, and preservation of whitespace.
