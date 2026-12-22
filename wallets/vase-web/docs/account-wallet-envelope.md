# Vase account wallet envelope (version 1 candidate)

This is a client/backup interoperability contract. It is not an authentication
protocol, a source of account authorization, or evidence of production
enablement. Security review, integrated account migration, authorized HTTP
service and real cross-device restore tests remain separate release gates.
Neither the backup API nor the account authority needs the seed or any
wrapping secret.

## Wire shape and identity

Use the existing Go `BackupEnvelope` representation exactly (case-sensitive
PascalCase JSON keys; binary fields use canonical standard RFC 4648 Base64
with padding). The values are:

- `Version: 1`
- `SeedNonce`: 12 random bytes.
- `SeedCiphertext`: 32-byte seed encrypted with AES-256-GCM and 128-bit tag;
  ciphertext followed by tag, total 48 bytes.
- `Wraps`: array, 1–16 entries, at least one `opaque-export` entry. Each
  `{Kind, CredentialID, KeyEpoch, Salt, Nonce, Ciphertext}` describes an
  independent encryption of the same random 32-byte data encryption key (DEK).
  Salt 32 random bytes; nonce 12 random bytes; ciphertext+tag 48 bytes.
  Kinds are `opaque-export` or `webauthn-prf`. CredentialID is the account
  service's opaque UUID (not the WebAuthn raw ID); unique within the array.
  KeyEpoch is a strictly positive safe integer describing the version of this
  wrapping credential, not the account-wide revocation epoch. An unchanged
  OPAQUE export stays on its existing credential ID/key epoch; account
  revocation can advance independently.

Scope is the ordered array of strings
`[AccountID, WalletID, ProfileID, ChainID, Genesis, Checkpoint]`. AccountID
and WalletID are nonzero lowercase UUIDs; profile matches ASCII
`[a-z0-9][a-z0-9._-]{0,127}`; remaining fields are exactly 32 bytes lowercase
hex. The API must independently construct account scope from a verified
authenticated assertion and a trusted chain registry. The client must
compare returned scope against the authenticated account and locally
qualified network. Scope shape alone is not proof of authorization.

For a newly linked account wallet, WalletID is a candidate
**account/network-scoped identity commitment** enabling explicit seed
recovery even if the old wrapping credential was lost. It is not the
existing wallet address or HD derivation input. Compute HMAC-SHA-256 with
the existing 32-byte seed as key and UTF-8 encoding of JSON array
`["lotus/vase/wallet-id/v1", AccountID, ProfileID, ChainID, Genesis, Checkpoint]`
as message. Take first 16 bytes, set version bits to 8 and RFC UUID variant
bits to 10, format lowercase UUID. This gives 122 bits of effective
commitment, with no common identifier across account or network scope.
This assumes truly random 256-bit wallet entropy; low-entropy arbitrary user
seed imports are not a protected source. A 32-bit BIP32 fingerprint is
insufficient for this identity check; no addresses/xpubs need be exposed to
derive it. The ID is public metadata, **never** sufficient evidence of
authorization or possession of the seed. Verify ID after decrypt and before
creating a replacement ciphertext from an independent recovered seed. Existing
password vaults retain exact seed bytes; new ID assignment does not alter
the wallet derivation. No legacy deployed account-envelope IDs exist in
this initial format. Review this identity commitment before accepting the
format as a released protocol.

## AEAD and derivation

All context arrays below are JSON arrays encoded in UTF-8 (no pretty
printing, no optional attributes). Strings have validated restricted ASCII
characters; epoch numbers are positive JavaScript safe integers. Array
order and domain tags are fixed; these are canonical bytes, not arbitrary
JSON objects.

For a new envelope generate one random 32-byte DEK and fresh 12-byte
seed nonce using browser CSPRNG. Encrypt the existing seed using WebCrypto
AES-GCM under that DEK. Seed associated data:

```text
["lotus/vase/seed-envelope/v1", 1, ...scopeValues, SeedNonce]
```

The last field is the canonical standard Base64 seed nonce string. It
identifies the encrypted seed generation; it is also the AEAD nonce after
decoding. Adding wrappers does not rotate or re-encrypt the seed generation.

For each wrapper import the locally returned **64-byte OPAQUE export key**
(decoded from the OPAQUE client's unpadded Base64url) or actual **32-byte
WebAuthn PRF result** as HKDF input; derive a nonexportable AES-256-GCM
key with HKDF-SHA-256, fresh 32-byte salt, and UTF-8 JSON info:

```text
["lotus/vase/dek-wrap-key/v1", 1, ...scopeValues, Kind, CredentialID, KeyEpoch]
```

Encrypt the same DEK with a new random 12-byte nonce and 128-bit tag, AAD:

```text
["lotus/vase/dek-wrap/v1", 1, ...scopeValues,
 SeedNonce, SeedCiphertext, Kind, CredentialID, KeyEpoch]
```

SeedNonce and SeedCiphertext are canonical Base64 strings. This binds each
wrapper to its particular ciphertext generation and scoped credential.
Before returning a newly created/enrolled/rotated wrapper, decrypt it
with its new credential and verify the decrypted seed's scoped identity.
A wrong credential or any bound AAD change fails closed. Each wrapper is
authenticated independently; deletion or removal of another wrapper is
not a manifest signature, and AES-GCM authenticates bytes, not freshness.

The WebAuthn PRF evaluation input is fixed versioned
SHA-256(UTF-8("lotus.wallet.webauthn.prf:v1")); this is distinct from wrapper
HKDF salt. Public key or ordinary authenticator signature are not a PRF
output. A passkey without enabled matching PRF support cannot unlock the
wallet through this module, though it may authenticate an account.

Only short-lived caller-owned byte arrays for seed, DEK and wrapping secrets
may be held while unlocked. The caller clears them on lock/sign-out/pagehide
and after errors. WebCrypto keys imported with `extractable:false` remain
internal to WebCrypto; JS buffer zeroing is best-effort, not a claim of
erasing all engine copies or mitigating a compromised delivered client.

## Local persistence and recovery

`account-wallet-local.js` uses a separate checkpoint-local active slot.
One active wallet per checkpoint is retained on a device; account switch or
replacement requires explicit archive. The caller holds the existing
exclusive wallet-session Web Lock while inspecting or mutating state.
Normal restore fails if an old active password or plaintext legacy wallet
is present. Password vault migration reads old seed without mutation,
checks it matches the known opened seed if supplied, creates and reads back
the account envelope, then archives old encrypted bytes and removes old
active/plaintext slots. A failed migration before readback never removes old
storage. On subsequent verified local unlock, `unlockAccountWallet` retries
interrupted plaintext cleanup: it checks the actual active record and
scoped seed identity, and only removes an exact matching old key. A
mismatched or unavailable old key remains preserved; do not substitute
another wallet or hide the error. Any still-present old encrypted
password vault is left untouched because matching its seed requires
the old password. The old encrypted archive can still be used with
the old password.

Each local account record stores scope, envelope, last observed service
revision and canonical envelope SHA-256 digest (or deletion tombstone), and
optional local map from PRF-wrapper UUIDs to raw public WebAuthn credential
IDs. Raw IDs are canonical Base64url, never PRF/credential keys and not
transmitted as part of the backup envelope. Local edits preserve the last
server witness. Old or same-revision-but-different service responses are
rejected; the writer checks the local expected record again before writing.
A previously valid encrypted record is retained during update and removed
after verified readback. Failure is not empty state. A second failed
write preserves an existing validated witness rather than replacing it.
If the active record is missing or malformed, the UI may explicitly
offer `inspectPreviousAccountWallet` / `recoverPreviousAccountWallet`.
The user must decrypt the witness before replacing the invalid slot; it
remains until replacement readback succeeds. Never treat a structurally
valid active record as missing or automatically roll it back. Recovery to
a previous local revision requires checking the trusted service again
before remote changes; it does not rewind remote state. Explicit
reset/switch archives both distinct validated records rather than
destroying prior ciphertext. Deletion of a server backup
is represented by a monotonically advanced tombstone and does not remove
the local wallet.

A clean device with no trusted revision witness cannot detect a malicious
valid rollback from the service. On any device, no automatic overwrite of
diverging remote ciphertext: caller compares known revision, confirms
scope and wallet identity, and explicitly resolves the conflict. The
account API must separately implement trusted monotonic CAS, authorized
deletion, revocation and current epoch checks.

Planned password changes are staged: retain the old OPAQUE wrap, enroll a
distinct candidate OPAQUE credential ID and verify it, commit the envelope
while both are present before activating the account credential, and only
prune the obsolete wrap after new authentication succeeds and CAS is
confirmed. If activation fails, both remain independently usable. Do not use
destructive single-wrapper replacement as a cross-service transaction.
Require proof of a remaining wrap or independent recovery before deleting
a wrapper the user relies on. Recovery from independent Codex32 shares
validates the network checkpoint and scoped wallet ID, makes a new DEK
envelope, retains the previous encrypted copy, and cannot decrypt the old
ciphertext with a reset account credential. If a known local record
pre-dates the latest service record, the recovery UI explicitly confirms
the selected scope and latest revision before calling
`recoverAccountWalletFromRemote`. It verifies the recovered seed
identity, rejects rollback or same-revision equivocation against known
local history, archives distinct validated local and remote ciphertext,
and produces an unsynced local envelope anchored to the observed remote
revision. A confirmed deletion tombstone has no ciphertext to archive;
its revision is preserved. This helper performs no server mutation.
A malformed remote response cannot be retained as validated ciphertext:
require separate explicit corruption handling and a version-checked
deletion before using the confirmed tombstone as the next CAS anchor.

`recovery-code.js` retains the existing single `ms10vases...` code and adds
SDK-backed threshold shares with a random group identifier. Paste exactly
the required number of shares, whitespace-separated. The SDK validates
checksums, thresholds, distinct indices and a common share group, reconstructs
the original 64-byte seed/checkpoint payload, and the wallet checks network
and account-scoped ID. Never upload recovery codes or shares. Old valid
ciphertext, copied material and already disclosed seed cannot be remotely
erased by revoking a passkey or account credential.

## Evidence

`npm run test:account-wallet`: independent Node AES-GCM/HKDF/HMAC known
fixture and WebCrypto round trips; all context dimensions, malformed data,
local revision conflicts, deletion, recovery and interrupted writes.

`npm run test:account-wallet-browser`: actual Chromium/WebKit WebCrypto and
separate browser storage contexts with synthetic OPAQUE export/PRF bytes.
This is not evidence of real authentication or authenticator integration.

`npm run test:recovery`: existing encrypted vault recovery, SDK-backed
single and threshold Codex32, legacy migration, and account reset recovery.
Requires the exact reviewed SDK source; do not falsify its source marker.

Protocol primitives: [RFC 5869](https://www.rfc-editor.org/rfc/rfc5869.html)
(HKDF), [RFC 9807](https://www.rfc-editor.org/rfc/rfc9807.html) (OPAQUE),
[RFC 9562](https://www.rfc-editor.org/rfc/rfc9562.html#name-uuid-version-8)
(UUIDv8); [WebAuthn PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension)
(specifies the 32-byte credential-bound PRF result; only local use here).
