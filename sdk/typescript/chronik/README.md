# `@givelotus/chronik`

Native Lotus (`XPI`) Chronik HTTP and WebSocket client for browser and Node runtimes.

## Features

- **Snapshot-pinned native reads (`/v2/explorer/v1/*`)**: Bind branch UTXO queries, branch output history, block headers, block timestamps, and transaction receipts to a single verified confirmed index snapshot (`snapshot_token`).
- **Automatic transient retry**: Retries HTTP 502/503 (`index_unavailable`) with `AbortSignal` support and provides `runWithSnapshotRetry` / `isTransientSnapshotError` for transient HTTP 409 `stale_snapshot` block advances.
- **Explicit broadcast classification**: Distinguishes node mempool refusals (`LotusBroadcastRefused`) from unknown transport or timeout failures.
- **Bounded block timestamp cache**: Caches confirmed block Unix timestamps (seconds) in memory for fast wallet activity rendering.
- **WebSocket block & transaction subscriptions**: `subscribeChronikBlocks` with strict same-origin validation (`validatedSameOriginChronikUrl`) and exponential backoff reconnect.

## Usage

### Confirmed Reads & Snapshot-Pinned Sync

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
    rpcOrder: 'reverse-native',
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

### WebSocket Block Subscriptions

```ts
import { subscribeChronikBlocks } from '@givelotus/chronik'

const sub = subscribeChronikBlocks({
  origin: window.location.origin,
  onBlock: (msg) => console.log('New block/tx:', msg),
  onReconnect: () => console.log('Reconnected to Chronik'),
})

// Later:
sub.close()
```

## Development

```bash
npm test
npm run typecheck
npm run build
```
