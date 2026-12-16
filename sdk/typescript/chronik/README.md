# `@givelotus/chronik`

Native Lotus (`XPI`) Chronik HTTP and WebSocket client for browser and Node runtimes.

## Features

- **Snapshot-pinned native reads**: Bind branch UTXO queries, branch output history, block headers, block timestamps, and transaction receipts to a single verified confirmed index snapshot (`snapshot_token`).
- **Automatic transient retry**: Retries HTTP 502/503 (`index_unavailable`) with `AbortSignal` support and provides `runWithSnapshotRetry` / `isTransientSnapshotError` for transient HTTP 409 `stale_snapshot` block advances.
- **Explicit broadcast classification**: Distinguishes node mempool refusals (`LotusBroadcastRefused`) from unknown transport or timeout failures.
- **Bounded block timestamp cache**: Caches confirmed block Unix timestamps (seconds) in memory for fast wallet activity rendering.
- **WebSocket block & transaction subscriptions**: `subscribeChronikBlocks` with strict same-origin validation (`validatedSameOriginChronikUrl`) and exponential backoff reconnect.

## Usage

### Confirmed Reads Through a JSON Gateway

```ts
import {
  createLotusChronikClient,
  runWithSnapshotRetry,
} from '@givelotus/chronik'

const chronik = createLotusChronikClient({
  url: 'https://wallet.lotus.net/chronik',
  nativeRead: {
    chainId: '...',
    genesis: '...',
    indexProfile: '...',
    rpcOrder: 'reverse-native', // or 'native' for preview.7 testnet
  },
})

const coins = await runWithSnapshotRetry(async () => {
  const snapshot = await chronik.readSnapshot!({
    height: 1000,
    hash: '...',
  })
  return snapshot.listUnspent(branchRootHex)
})
```

### Confirmed Reads From a Lotus Node

For a current node with bare-root Protobuf routes, supply a typed client bound to
one URL. Use the signing ID, genesis digest, index profile ID and block checkpoint
from an independently verified capture.

```ts
import { createLotusChronikClient } from '@givelotus/chronik'
import { ChronikClient } from '@givelotus/chronik-client'

const url = 'http://127.0.0.1:19444'
const nodeClient = new ChronikClient({ baseUrl: url, coreHashOrder: 'reverse-native' })
const chronik = createLotusChronikClient({
  url,
  nodeClient,
  nativeRead: { chainId, genesis, indexProfile, rpcOrder: 'reverse-native' },
})

const snapshot = await chronik.readSnapshot!({ height: checkpointHeight, hash: checkpointDigest })
const coins = await snapshot.listUnspent(branchRootHex)
```

Configure the typed client's core selector order to match `nativeRead.rpcOrder`.
The wrapper uses that order when comparing the checkpoint hash.
For the historic JSON gateway, use the first example with its gateway URL.

### WebSocket Block and Transaction Subscriptions

```ts
import { subscribeChronikBlocks } from '@givelotus/chronik'

const sub = subscribeChronikBlocks({
  origin: window.location.origin,
  txids: watchedTransactionIds,
  onBlock: updateBlock,
  onTx: updateTransaction,
  onReconnect: reloadWatchedTransactions,
})

// Later:
sub.close()
```

`TX_STATUS_CHANGED` carries `txStatus` as `frozen` or `unconfirmed`. Apply it
directly to the watched transaction and handle `TX_CONFIRMED` separately.
The subscription restores its watches on reconnect. Use `onReconnect` to
reload the current HTTP state because events can be missed while disconnected.

## Development

```bash
npm --prefix ../chronik-client run build
npm test
npm run typecheck
npm run build
```
