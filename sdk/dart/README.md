# Lotus Dart SDK

Current Lotus addresses, native transactions, wallet primitives and Chronik
confirmed-output queries. The package also retains compatibility APIs for
Lotus Legacy and other supported chains. Dart 3.11 or later is required.

## Current Lotus

Import `package:lotus_dart/v2.dart` for native addresses, version-7 transaction
encoding, transaction identities, BIP340 keyhash payments, and exact XPI units.
The existing `v2.dart` and `chronik_v2.dart` filenames remain compatibility
paths. XPI amounts use `BigInt` atoms (1 XPI = 1,000,000 atoms), including when
compiled to JavaScript.

```dart
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/utxo_cache.dart';

final client = ChronikV2Client.publicTestnet();
// branchRoots is the set of public payment roots derived from the wallet.
final scope = UtxoCacheScope.forChronik(client, branchRoots);

try {
  final page = await client.branchUtxos(branchRoots);
  final snapshot = CachedUtxos.fromPage(scope, page);
  print(snapshot.displayBalance());
  // Persist snapshot.encode() under scope.storageKey after successful refresh.
} finally {
  client.close();
}
```

Chronik scans retain one coherent snapshot across all pages and root batches.
The hosted gateway supports one root per request; connected regtest instances
accept root batches. `pageSize` accepts 1–100 (default 100);
every page is read, because anyone can add coins under a branch.
`maxPagesPerBatch` can bound the scan; it never returns partial results.
A new block ends the view that the pages belong to, and the complete scan starts
again. Strangers can make a scan longer than the time to the next block, so only a
node that shows no new block uses up `maxRestarts`. `acrossBlocks` gives the same
rule to a reading of several requests.

A cache can be decoded immediately at startup with
`CachedUtxos.decode(scope, savedText)`. It is scoped to a network, configured
checkpoint and exact set of wallet roots, with lossless amounts and coinbase
maturity preserved. Use its `displayBalance()` while showing a synchronization
indicator. The caller owns storage, transaction reservation state and cache
replacement. Always use fresh verified UTXOs and reconcile pending sends
before signing. The cache has no private keys or signing interfaces.

The public testnet and independently pinned regtest signing profiles are
admitted. Mainnet addresses can be decoded and encoded, but mainnet signing
requires an admitted signing profile and fails explicitly in this revision.
Use `V2Network.transactionIdHex` for RPC and explorer receipt display, and
`V2FeePolicy.publicTestnet` for the admitted public testnet wallet fee policy.
Binary Protobuf hash fields stay in raw digest order, while standalone hash URL
paths and display IDs follow each network profile's `rpc_genesis_byte_order`
(`LotusNodeHashOrder.reversed` by default).
The read API currently requires a complete confirmed-output refresh: the
branch index does not expose a delta feed by prior snapshot, so persistent
caches improve initial display while a full verified scan still reconciles the
wallet. This API does not yet expose paged history or native PSBT.

## Lotus Legacy and multichain compatibility

For a chain-explicit API covering Bitcoin, Bitcoin Cash, eCash, Lotus Legacy,
Dogecoin and Litecoin, import `package:lotus_dart/nakamoto.dart`:

```dart
import 'dart:typed_data';
import 'package:lotus_dart/nakamoto.dart';

final chain = getChain('xpi-mainnet');
final root = ChainHDKey.fromSeed(Uint8List.fromList(seedBytes));
final account = root.deriveBip44Account(coinType: chain.registeredSlip44);
final receivingKey = account.derive(0).derive(0).key!;
final address = receivingKey.address(chain: chain).encode();
```

Networks are selected explicitly; unknown identifiers fail. Amounts in the new
transaction API use `BigInt` base units, including in browsers. The existing
`lotus.dart` API remains available for legacy callers. See [the API and support matrix](
docs/nakamoto-parity/README.md) for signing examples, supported operations,
reference fixtures and the differences from Frank's TypeScript library.

```sh
dart pub get
dart test
dart analyze --no-fatal-warnings
dart compile js tool/compile_web.dart -o /tmp/lotus-dart-sdk-web.js
```

The inherited code has analyzer warnings and style diagnostics. Analysis passes
with warnings nonfatal; these are not a claim of a complete cryptographic audit.
Both Dart 3.13.3 and 3.13.5 are checked for this revision.

```dart
import 'package:lotus_dart/chronik.dart' as chronik;
import 'package:lotus_dart/lotus.dart';

final client = chronik.ChronikClient('http://127.0.0.1:8331');
final tip = await client.blockchainInfo();
final header = LotusBlockHeader((await client.blockHeader('${tip.tipHeight}')).rawHeader);
print(header.hash);
final coins = await client.scriptUtxos('p2pkh', '00' * 20);
// Values are protobuf Int64, rather than potentially rounded JavaScript numbers.
for (final coin in coins.utxos) { print(coin.sats); }
client.close();
```

The legacy protobuf Chronik client preserves server-provided merkleized TxIds. Protobuf hashes use little
endian bytes; URL TxIds and `broadcast` results use display hex. `Transaction.id`
and `lotusTxId(rawBytes)` compute the Lotus Legacy merkleized ID; `Transaction.hash`
remains SHA256d of the full serialization. Use `LotusBlockHeader` for the 160-byte
Lotus Legacy format and its layered SHA256 block hash. The inherited `BlockHeader`,
`Block` and `MerkleBlock` classes describe Bitcoin formats and are unsuitable for
Lotus Legacy block/proof validation. The current Lotus 134-byte header and
proof verification are not implemented by these classes. The legacy API does not implement Lotus Legacy Taproot spending
or SIGHASH_LOTUS; legacy FORKID signing remains available. The Chronik client
supports P2TR UTXO lookup without interpreting or spending its outputs.

Electrum is deliberately separate, uses `dart:io` and supports Flutter
mobile/desktop and Dart VM (not browsers):

```dart
import 'package:lotus_dart/electrum.dart';

final client = await ElectrumClient.connect('your-electrum-host', 50002);
await client.version();
final scriptHash = ElectrumClient.scriptHash([0x51]);
final notifications = client.notifications.listen(print);
print(await client.subscribeScript(scriptHash));
print(await client.listUnspent(scriptHash));
await notifications.cancel();
await client.close();
```

TLS uses normal platform certificate verification. Plain TCP requires
`tls: false`. Callers own reconnection and resubscription; requests time out,
and disconnects fail pending requests. Broadcasts are never retried automatically.
No public Lotus Legacy Electrum endpoint is bundled or presumed available.

`dart run tool/check_chronik.dart [http://127.0.0.1:8331]` performs read-only live
Lotus Legacy header/TxId checks and refreshes the historical mainnet fixtures. Offline tests cover those
fixtures, protocol framing/error paths, DER lengths, unsigned compact signatures,
low-S recovery, and an independent OpenSSL-backed ECDSA fixture. Tests never
broadcast live transactions. Mainnet fixtures were additionally compared against
C++ Lotus RPC, including 23 transactions across six heights and non-coinbase
transactions; the header fixture is at height 1,400,945.

## Provenance

This package was extracted from the Vase wallet. `lib/LICENSE` preserves the
original MIT attribution; root `LICENSE` makes it visible to Dart package tools.
PointyCastle 4.0.0 is the reviewed dependency. The original local ASN.1 fork is
retired: old import paths forward to upstream classes, with a small adapter for
legacy helper names. The original padding submission was PointyCastle PR #59;
upstream incorporated it through a broader BigInt rewrite in December 2020.
See [the crypto audit](docs/crypto-audit-20261014/README.md) for original commit
mapping, upstream links, exact dependency versions and reproducible independent
OpenSSL/libsecp256k1 verification. HD key padding and unsigned fixed-width compact
signatures remain distinct from signed variable-length DER integers.

The Chronik schemas in `proto/` come from `chronik/chronik-proto/proto/` on the
Lotus node's `staging/testnet-reset` branch. Regenerate the Dart bindings with:

```sh
dart pub global activate protoc_plugin 25.1.0
protoc --plugin=protoc-gen-dart="$HOME/.pub-cache/bin/protoc-gen-dart" \
  --dart_out=lib/src/chronik -Iproto proto/chronik.proto proto/lotus_index.proto
```
