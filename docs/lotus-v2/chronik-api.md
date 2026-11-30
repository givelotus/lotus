# Lotus V2 Chronik API reference

Chronik provides an indexer API over HTTP and WebSocket. This reference tracks the native C++ Chronik with MDBX in the Linux AMD64 daemon source `81854d7c802842f165da86273480f8d73f8021cd`. The exact source links require access to this object. The [daemon JSON-RPC reference](daemon-rpc.md) covers authenticated node and wallet operations.

## Protocol Buffers HTTP API

The [pinned chronik.proto](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/chronik-proto/proto/chronik.proto) defines the request, response, error and WebSocket message schemas. The HTTP media type is `application/x-protobuf`. When decoding IDs, use the representation for the field and endpoint in question. A protobuf `bytes` field, an ID in a URL and an Explorer JSON ID each have their own encoding contract.

| Area | Native routes |
| --- | --- |
| Chain and server info | GET `/blockchain-info`, `/chronik-info` |
| Blocks | GET `/block/:hash_or_height`, `/block-header/:hash_or_height`, `/block-txs/:hash_or_height`, `/blocks/:start/:end`, `/block-headers/:start/:end` |
| Transactions | GET `/tx/:txid`, `/raw-tx/:txid`, `/unconfirmed-txs`; POST `/validate-tx`, `/broadcast-tx`, `/broadcast-txs` |
| Script groups | GET `/script/:type/:payload/{confirmed-txs,history,unconfirmed-txs,utxos}` |
| Legacy token groups | GET `/token/:txid`, `/token-id/:token_id/{confirmed-txs,history,unconfirmed-txs,utxos}`. Lotus V2 disables the legacy SLP/ALP index. Use the V2 asset routes for native assets. |
| LOKAD groups | GET `/lokad-id/:lokad_id/{confirmed-txs,history,unconfirmed-txs}` |
| Plugin groups | GET `/plugin/:plugin_name/groups`, `/plugin/:plugin_name/:group_hex/{utxos,confirmed-txs,history,unconfirmed-txs}`. These routes use plugin index data when enabled. The pinned build has `BUILD_CHRONIK_PLUGINS=OFF`. |
| Test controls | GET `/pause`, `/resume` with `-chronikallowpause=1` on a test chain |

The [indexer bootstrap routes](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/native/core/indexer/routes.cpp), [native query handlers](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/native/core/query/handlers.cpp) and [native service](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/native/core/service/service.cpp) define route parameters, query options and gating.

## WebSocket subscriptions

Upgrade at `/ws` on the standalone Chronik listener or `/chronik/ws` when mounted on the shared listener. WebSocket clients use binary protobuf `WsSub` messages for subscriptions and receive `WsMsg` notifications. See [subscription messages](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/chronik-proto/proto/chronik.proto#L544), the [native service](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/native/core/service/service.cpp#L127) and the [shared Chronik HTTP mount](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/init.cpp#L941).

## Lotus V2 JSON and private Explorer contract

The native V2 index adds JSON endpoints. [V2 route registration](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/native/ext/lotus_v2/http/v2_routes.cpp#L458) defines GET `/v2/status`, GET `/v2/utxos/:txid/:out_idx`, POST `/v2/branches/utxos`, and POST `/v2/branches/outputs`.

The private Explorer integration uses a versioned JSON contract under `/v2/explorer/v1`. The paths below are relative to that prefix.

| Area | Explorer JSON routes |
| --- | --- |
| Index status | GET `/status` |
| Blocks | GET `/blocks`, `/blocks/by-height/:height`, `/blocks/:block_id`, `/blocks/:block_id/transactions` |
| Transactions | GET `/transactions/by-id/:txid`, `/transactions/by-hash/:txhash`, `/transactions/by-id/:txid/{inputs,outputs,witnesses,wire}` |
| Outputs and branches | GET `/outputs/:txid/:out_idx`; POST `/branches/outputs`, `/branches/utxos` |
| Assets | GET `/assets`, `/assets/:token_id`, `/assets/:token_id/events`, `/assets/:token_id/outputs` |

Treat snapshot tokens and cursors as opaque. On a stale-snapshot response, start a new read from current status. Clients should keep the contract's transaction ID and transaction hash fields distinct. The [Explorer JSON handler and route registry](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/native/ext/lotus_v2/http/explorer_routes.cpp) define the schemas and pagination. The [native Explorer HTTP tests](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/native/ext/lotus_v2/http/test/v2_explorer_http_tests.cpp) cover snapshot and cursor behavior. The private origin and any independently exposed Explorer API have their own deployment policy.

## Electrum

The native candidate does not expose Electrum. It rejects the Electrum-specific arguments at startup (including `-chronikelectrumbind`). The source tree retains the historical Rust Electrum server and documentation for that implementation. [Native startup check](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/chronik/native/hosts/abc/abc_entry.cpp#L130) · [Rust Electrum documentation](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/doc/chronik-electrum.md).
