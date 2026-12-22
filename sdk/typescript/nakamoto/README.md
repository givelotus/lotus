# @givelotus/nakamoto

Typed chain library for BTC, BCH, XEC, Lotus Legacy (XPI), DOGE, LTC, and Lotus regtest and testnet.
Consensus bytes follow those chains. The public API does not follow bitcore-lib. Lotus owns this SDK. Browser-safe: the public modules do not use Node
built-ins.

## Ownership

This package owns the chain objects: HD private and public nodes, keys,
transactions, scripts, addresses, integers, and script numbers, plus script
evaluation, base58, cashaddr, bech32/bech32m, ECDSA, Schnorr, and ECDH. Callers
build and pass those objects. They do not drop down to raw scalars for ordinary
work.

Chain behavior in `address.ts`, `block.ts`, `transaction.ts`, and `script.ts`
is driven by explicit capability fields on `ChainDescriptor` (`lotusNetChar`,
`merkleOddRule`, `sighash.commitUtxos`, `bech32Hrp`, `cashaddrPrefix`,
`header`, and `script`) rather than `chain.family` switches.

Every descriptor has a `format`. `'bitcoin'` descriptors (`ChainDescriptor`,
the chains above) use those fields. `'lotus'` descriptors
(`LotusChainDescriptor`) are a different object model: native version-7
transactions, BLAKE3-tagged identities committed to a ChainID, the P02 indexed
Merkle tree, typed `xpi1`/`txpi1`/`rxpi1` addresses, and BIP340 x-only
signatures with three signing modes. Their capability fields (`chainId`,
`transactionVersion`, `hash`, `merkle`, `address`, `signature`) drive
`src/lotus/`; nothing switches on a chain name. `LOTUS_REGTEST` and
`LOTUS_TESTNET` define the profiles for native signing. The signing IDs come
from the consensus network names in the shared network profile.
`lotusPublicTestnetDescriptor()` requires verified block-one and index
checkpoints before admitting a public node. The address codec reports
well-formed mainnet addresses as `network-not-defined` pending genesis. Its
optional `known` list defaults to the caller’s descriptor. Pass
`LOTUS_CHAINS` to distinguish a supported network from an undefined one
when decoding an address for another network. The
spec is the Lotus repository's `docs/lotus/` (P01, P02, `addresses.md`);
the test vectors in `test/fixtures/lotus/` come from lotusd and the Lotus
reference tool. Legacy coins (P01 "Spending a legacy coin") are parsed and
their P2PKH and P2SH bridge signing messages computed; P2PKH bridge spends are
built and verified, P2SH script evaluation is an explicit unsupported error.
VM execution, accounting, fees and block/state commitments are not
implemented; a mint signature message is an explicit unsupported error.

It does not read or write CashWeb CBOR. `@frank/codec` and `frank-cbor`
marshal a frame and pass the digest bytes into a nakamoto sign or hash call.
The key that signs is still a nakamoto key object. Encryption suites are
`@frank/crypto-box`. That package seals byte arrays. Crypto-box does not parse
Frank/CashWeb CBOR; it privately parses only its fixed-schema envelope CBOR.

XPI address strings are pinned to the Lotus encoding (`lotus_` on mainnet,
`lotusT` on testnet, `lotusR` on regtest) via `chain.lotusNetChar`.
`encodeAddress` and `decodeAddress` emit and parse those strings natively with
checksum verification.

## Public entry points

`package.json` `exports` is the surface. Import `@givelotus/nakamoto` (which
exports `BTC_*`, `BCH_*`, `XEC_*`, `XPI_*`, `DOGE_MAINNET`, `DOGE_TESTNET`,
`LTC_MAINNET`, `LTC_TESTNET`, `CHAINS`, and `getChain`) or a dedicated chain
entry (`./btc`, `./bch`, `./xec`, `./xpi`). Feature entries include `./keys`,
`./hd`, `./sign`, `./transaction`, `./script`, `./address`, `./block`,
`./curve`, and `./lotus` (`LOTUS_REGTEST`, `LOTUS_TESTNET`,
`lotusTestnetDescriptor`, Lotus typed/raw HRP address codecs,
`lotus-chain-bound-compact-ecdsa-v1` message signing, payment codes,
`lotus:`/`xpi:` BIP-21 payment URI parsing and formatting, and the Lotus
transaction/commitment objects).
`src/index.ts` re-exports that surface. Built files live under `dist/` (ESM)
and `dist/cjs/` (CommonJS).

## Callers

Monad wallet HD derivation and signing in `@frank/wallet` and `app/` use `ethers`
(`HDNodeWallet` and `Wallet`). `@frank/nakamoto` owns UTXO/Lotus chain primitives,
address codecs (Base58Check, Bech32/Bech32m, CashAddr, Lotus XAddress), and
secp256k1 curve primitives (`ecdh`, `publicFromPrivate`).
A digest that came from a CashWeb frame is a byte string argument to that call.
Callers do not import `bitcore-lib-xpi` from this package. Attribution for the
bitcore-derived parts is `ATTRIBUTION.md`.

## Tests

From this directory, run `npm ci` and `npm test -- --runInBand`. The SDK CI
workflow also checks types, formatting, browser safety, dependencies and
bundles. Run `npm run build && npm pack` to produce the installable tarball.
The package keeps the name `@frank/nakamoto` so consumers can retain their
existing import paths. Releases publish a GitHub release asset and a
commit-pinned package manager URL for the same tarball. The
tarball provides ESM and CommonJS entry points plus TypeScript declarations.

Rapture owns its protocol registry and checks agreement with the SDK as part
of its consumer integration. The legacy parity tests use a pinned public
Lotus bitcore source and the original fixture bytes recorded in [ATTRIBUTION.md](ATTRIBUTION.md).

## Source history

The import preserves the Nakamoto package's commits through Rapture revision
`cca381de0e3f9900f7a0afe641783b4e42ecc7b2`. [The commit map](import-commit-map.txt)
maps the original Rapture commits to their filtered Lotus equivalents.


## Release

1. Run the SDK workflow on the reviewed `main` revision and download its
   `nakamoto-sdk` artifact. Use the version declared in `package.json`.
2. Tag that revision `nakamoto-v<version>`. Publish the artifact from that
   run as `frank-nakamoto-<version>.tgz` on the matching GitHub release. Set
   the release's latest flag to false so daemon release discovery keeps its
   existing meaning. Record the source revision and the tarball checksum.
3. Put the identical tarball and `SHA256SUMS` in a standalone distribution
   commit containing no source files. Record the source revision and CI run
   in its commit message. Push the tag `nakamoto-dist-v<version>` to keep
   that commit reachable. Publish its direct URL in the release notes:
   `https://raw.githubusercontent.com/givelotus/lotus/<distribution-commit>/frank-nakamoto-<version>.tgz`.
4. Verify that the direct download and the release asset have the same
   SHA-256. Consumers pin the direct URL and record the resolved tarball
   checksum in their lockfiles. Use a new version for any artifact change.
