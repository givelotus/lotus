# `@givelotus/chronik-client`

Unified TypeScript Chronik HTTP and WebSocket client for Lotus with two transports behind one client surface:

- **`transport: 'protobuf'` (default):** Binary Protobuf directly against one or more Chronik nodes (with failover, random, and quorum strategies).
- **`transport: 'gateway'`:** JSON against an Explorer gateway (`/api/v1/explorer/*`), converting standalone byte-reversed text hashes to digest order at the JSON boundary.

## Usage

```ts
import {
  ChronikClient,
  runWithSnapshotRetry,
} from '@givelotus/chronik-client'

// Binary Protobuf against a Chronik node
const nodeClient = new ChronikClient({ baseUrl: 'https://chronik.example' })

// Explorer JSON gateway
const gatewayClient = new ChronikClient({
  baseUrl: 'https://explorer.lotus.net',
  transport: 'gateway',
})

const utxos = await runWithSnapshotRetry(() =>
  gatewayClient.collectBranchUtxos({ anyBranch: [branchRootHex] }),
)
```
