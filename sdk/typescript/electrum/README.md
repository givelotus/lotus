# `@givelotus/electrum`

Browser- and Node-safe Electrum JSON-RPC 2.0 WebSocket client and UTXO indexer.

## Features

- **Browser & Node native**: Uses standard `WebSocket` (or a caller-supplied `WebSocketClass`) and `TextDecoder` with no Node `Buffer` or `ws` requirement.
- **Endpoint failover & rotation**: Automatically rotates across multiple Electrum WebSocket endpoints on connection failures or dropped sockets.
- **Heartbeat & auto-reconnect**: Periodic `server.ping` keep-alive and exponential backoff reconnect with automatic scripthash re-subscription.
- **Electrum scripthash helper**: `toElectrumScriptHash(scriptPubKey)` computes the reversed SHA-256 hex digest using `@noble/hashes/sha256`.
- **UTXO indexer adapter**: `createElectrumIndexer(client)` adapts an `ElectrumClient` into a clean UTXO indexer with explicit `ElectrumBroadcastRefused` classification and `relayElectrumUrl` helper.

## Usage

```ts
import {
  ElectrumClient,
  createElectrumIndexer,
  relayElectrumUrl,
  toElectrumScriptHash,
} from '@givelotus/electrum'

const client = new ElectrumClient({
  endpoints: [relayElectrumUrl('https://relay.lotus.net', 'btc')],
})

const indexer = createElectrumIndexer(client)
const utxos = await indexer.listUnspent(scriptPubKeyBytes)
const feeSatPerVb = await indexer.feeRate()

await client.close()
```

## Development

```bash
npm test
npm run typecheck
npm run build
```
