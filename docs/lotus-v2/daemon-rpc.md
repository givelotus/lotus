# Lotus V2 daemon JSON-RPC reference

Inventory for daemon source `81854d7c802842f165da86273480f8d73f8021cd` and tree `eba045e638193568d440d5645696b4254cf35d59`. It lists 155 core registrations and 61 registrations from the optional compiled-in wallet. The pinned Linux AMD64 candidate was built with `BUILD_WALLET=OFF`. Core also includes runtime-dependent methods. For example, mining pool operations need pool configuration, and generation or diagnostics may be gated by chain, flags, or the method's policy.

Lotus daemon JSON-RPC uses the authenticated node RPC interface. The CLI command `lotus-cli help <method>` gives exact argument names and types, defaults, return fields and errors described by that daemon. The linked `RPCHelpMan` definitions carry the same source metadata. Result type sets below include both top-level and nested types. `ANY` means the method does not declare a more specific result type. A dash means the source extractor found no explicit type, so consult the linked help definition. Source links refer to the exact candidate pin and require access to that object.

`getchainconfig` reports the full genesis and separate signing ChainID in this build. The optional `chain.caip2` addition in private commit `684e8dcf98b4e6dcc4b112e4cc99e0d0a79b7cbe` is pending Linux build and qualification. See the [Chronik API reference](chronik-api.md) for the separate indexer interface.

This inventory is generated from the pinned source instead of querying a running daemon. The `hidden` group includes internal, test and compatibility commands omitted from general `help`. Registration establishes a name and category. It does not attest that the operation is enabled, recommended, or exercised on the release profile.

## avalanche (25)

| Method and help definition | Documented result types |
| --- | --- |
| [`addavalanchenode`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L123) | `BOOL` |
| [`buildavalancheproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L212) | `STR_HEX` |
| [`decodeavalanchedelegation`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L550) | `OBJ`, `STR_HEX`, `NUM`, `ARR`, `STR` |
| [`decodeavalancheproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L346) | `OBJ`, `NUM`, `STR_HEX`, `STR`, `ARR`, `STR_AMOUNT`, `BOOL` |
| [`delegateavalancheproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L476) | `STR_HEX` |
| [`finalizetransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1897) | `ARR`, `STR_HEX` |
| [`getavalancheinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L633) | `OBJ`, `BOOL`, `STR`, `STR_HEX`, `STR_AMOUNT`, `NUM` |
| [`getavalanchekey`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L35) | `STR_HEX` |
| [`getavalanchepeerinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L844) | `ARR`, `OBJ`, `NUM`, `STR_HEX` |
| [`getavalancheproofs`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L940) | `OBJ`, `ARR`, `STR_HEX` |
| [`getfinaltransactions`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L2020) | `ARR`, `STR_HEX`, `OBJ` |
| [`getflakyproofs`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1760) | `ARR`, `OBJ`, `STR_HEX`, `STR_AMOUNT`, `STR`, `NUM` |
| [`getrawavalancheproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1298) | `OBJ`, `STR_HEX`, `BOOL` |
| [`getremoteproofs`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1243) | `ARR`, `OBJ`, `STR_HEX`, `BOOL`, `NUM` |
| [`getstakingreward`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1002) | `ARR`, `OBJ`, `STR_HEX`, `STR`, `NUM` |
| [`invalidateavalancheproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1369) | `BOOL` |
| [`isfinalblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1421) | `BOOL` |
| [`isfinaltransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1464) | `BOOL` |
| [`reconsideravalancheproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1562) | `BOOL` |
| [`removetransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1968) | `ARR`, `STR_HEX` |
| [`sendavalancheproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1617) | `BOOL` |
| [`setflakyproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1714) | `BOOL` |
| [`setstakingreward`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1163) | `BOOL` |
| [`verifyavalanchedelegation`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1689) | `BOOL` |
| [`verifyavalancheproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1666) | `BOOL` |

## blockchain (31)

| Method and help definition | Documented result types |
| --- | --- |
| [`dumptxoutset`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L2908) | `OBJ`, `NUM`, `STR_HEX`, `STR` |
| [`getbestblockhash`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L266) | `STR_HEX` |
| [`getblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L791) | `STR_HEX`, `OBJ`, `NUM`, `ARR`, `NUM_TIME`, `ELISION`, `STR_AMOUNT` |
| [`getblockchaininfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1524) | `OBJ`, `STR`, `NUM`, `NUM_TIME`, `BOOL`, `STR_HEX` |
| [`getblockcount`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L248) | `NUM` |
| [`getblockfilter`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L2765) | `OBJ`, `STR_HEX` |
| [`getblockfrompeer`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L494) | `OBJ` |
| [`getblockhash`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L551) | `STR_HEX` |
| [`getblockheader`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L592) | `OBJ`, `STR_HEX`, `NUM`, `NUM_TIME` |
| [`getblockstats`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L2192) | `OBJ`, `NUM`, `STR_HEX` |
| [`getchainstates`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L3379) | `OBJ`, `NUM`, `ARR` |
| [`getchaintips`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1637) | `ARR`, `OBJ`, `NUM`, `STR_HEX`, `STR` |
| [`getchaintxstats`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L2042) | `OBJ`, `NUM_TIME`, `NUM`, `STR_HEX` |
| [`getdifficulty`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L474) | `NUM` |
| [`getfeerateinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L2043) | `OBJ`, `NUM`, `BOOL` |
| [`getmempoolancestors`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L660) | `ARR`, `STR_HEX`, `OBJ_DYN`, `OBJ` |
| [`getmempooldescendants`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L731) | `ARR`, `STR_HEX`, `OBJ_DYN`, `OBJ` |
| [`getmempoolentry`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L805) | `OBJ` |
| [`getmempoolinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L895) | `OBJ`, `BOOL`, `NUM`, `STR_AMOUNT` |
| [`getrawmempool`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L594) | `ARR`, `STR_HEX`, `OBJ_DYN`, `OBJ`, `NUM` |
| [`gettxout`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1310) | `NONE`, `OBJ`, `STR_HEX`, `NUM`, `STR_AMOUNT`, `ARR`, `STR`, `BOOL` |
| [`gettxoutproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/txoutproof.cpp#L23) | `STR` |
| [`gettxoutsetinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1063) | `OBJ`, `NUM`, `STR_HEX`, `STR_AMOUNT` |
| [`importmempool`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L951) | `OBJ` |
| [`loadtxoutset`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L3258) | `OBJ`, `NUM`, `STR_HEX`, `STR` |
| [`preciousblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1762) | `NONE` |
| [`pruneblockchain`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L975) | `NUM` |
| [`savemempool`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L1038) | `OBJ`, `STR` |
| [`scantxoutset`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L2538) | `BOOL`, `NONE`, `OBJ`, `NUM`, `STR_HEX`, `ARR`, `STR`, `STR_AMOUNT` |
| [`verifychain`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1484) | `BOOL` |
| [`verifytxoutproof`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/txoutproof.cpp#L153) | `ARR`, `STR_HEX` |

## control (6)

| Method and help definition | Documented result types |
| --- | --- |
| [`getmemoryinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L572) | `OBJ`, `NUM`, `STR` |
| [`getrpcinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/server.cpp#L297) | `OBJ`, `ARR`, `STR`, `NUM` |
| [`help`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/server.cpp#L224) | `STR`, `ANY` |
| [`logging`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L663) | `OBJ_DYN`, `BOOL` |
| [`stop`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/server.cpp#L253) | `STR` |
| [`uptime`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/server.cpp#L282) | `NUM` |

## generating (3)

| Method and help definition | Documented result types |
| --- | --- |
| [`generateblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L468) | `OBJ`, `STR_HEX` |
| [`generatetoaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L417) | `ARR`, `STR_HEX` |
| [`generatetodescriptor`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L349) | `ARR`, `STR_HEX` |

## hidden (24)

| Method and help definition | Documented result types |
| --- | --- |
| [`addconnection`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L667) | `OBJ`, `STR` |
| [`addpeeraddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L1456) | `OBJ`, `BOOL` |
| [`echo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L781) | `OBJ`, `STR`, `NUM` |
| [`echojson`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L784) | `OBJ`, `STR`, `NUM` |
| [`generate`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L403) | — |
| [`getavailabilityscore`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1834) | `NUM` |
| [`getfastsyncinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L3782) | `OBJ`, `BOOL`, `NUM`, `STR`, `STR_HEX` |
| [`getorphantxs`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L1114) | `ARR`, `STR_HEX`, `OBJ` |
| [`getstakecontendervote`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1863) | `NUM` |
| [`hasstakingreward`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/avalanche.cpp#L1110) | `BOOL` |
| [`invalidateblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1834) | `NONE` |
| [`mockscheduler`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L508) | `NONE` |
| [`parkblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1862) | `NONE` |
| [`peelfastsyncblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L3586) | `OBJ`, `STR_HEX`, `NUM`, `BOOL` |
| [`reconsiderblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1943) | `NONE` |
| [`sendmsgtopeer`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L1522) | `OBJ` |
| [`setfastsyncpivot`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L3453) | `OBJ`, `BOOL`, `NUM` |
| [`setmocktime`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L464) | `NONE` |
| [`syncutxoshardswarm`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L3706) | `OBJ`, `STR`, `STR_HEX`, `NUM` |
| [`syncwithvalidationinterfacequeue`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L455) | `NONE` |
| [`unparkblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L1973) | `NONE` |
| [`waitforblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L345) | `OBJ`, `STR_HEX`, `NUM` |
| [`waitforblockheight`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L402) | `OBJ`, `STR_HEX`, `NUM` |
| [`waitfornewblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/blockchain.cpp#L294) | `OBJ`, `STR_HEX`, `NUM` |

## mining (15)

| Method and help definition | Documented result types |
| --- | --- |
| [`getblocktemplate`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L966) | `NONE`, `STR`, `OBJ`, `NUM`, `STR_HEX`, `ARR`, `ELISION`, `STR_AMOUNT`, `NUM_TIME` |
| [`getchainconfig`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L643) | `ANY` |
| [`getmininginfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L754) | `OBJ`, `NUM`, `STR`, `STR_HEX` |
| [`getminingjob`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2654) | `ANY` |
| [`getnetworkhashps`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L126) | `NUM` |
| [`getpoolinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2758) | `ANY` |
| [`getpoolworker`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2776) | `ANY` |
| [`getrawunsolvedblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2402) | `OBJ`, `STR_HEX` |
| [`prioritisetransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L842) | `BOOL` |
| [`submitblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2124) | `NONE`, `STR` |
| [`submitheader`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2357) | `NONE` |
| [`submitminedheader`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2343) | `NONE` |
| [`submitminingshare`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2707) | `ANY` |
| [`submitsealedblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2351) | `NONE` |
| [`submitsealedheader`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2347) | `NONE` |

## network (15)

| Method and help definition | Documented result types |
| --- | --- |
| [`addnode`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L608) | `NONE` |
| [`clearbanned`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L1312) | `NONE` |
| [`disconnectnode`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L744) | `NONE` |
| [`getaddednodeinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L799) | `ARR`, `OBJ`, `STR`, `BOOL` |
| [`getconnectioncount`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L44) | `NUM` |
| [`getexcessiveblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/abc.cpp#L11) | `OBJ`, `NUM` |
| [`getnettotals`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L886) | `OBJ`, `NUM`, `NUM_TIME`, `BOOL` |
| [`getnetworkinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L999) | `OBJ`, `NUM`, `STR`, `STR_HEX`, `ARR`, `BOOL` |
| [`getnodeaddresses`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L1358) | `ARR`, `OBJ`, `NUM_TIME`, `NUM`, `STR` |
| [`getpeerinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L173) | `ARR`, `OBJ`, `NUM`, `STR`, `STR_HEX`, `BOOL`, `NUM_TIME`, `OBJ_DYN` |
| [`getwebtransportinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L62) | `OBJ`, `BOOL`, `STR`, `ARR`, `NUM` |
| [`listbanned`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L1264) | `ARR`, `OBJ`, `STR`, `NUM_TIME` |
| [`ping`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L148) | `NONE` |
| [`setban`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L1157) | `NONE` |
| [`setnetworkactive`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/net.cpp#L1336) | `BOOL` |

## Optional wallet build / hidden (1)

| Method and help definition | Documented result types |
| --- | --- |
| [`createwallettransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L4974) | `STR_HEX` |

## Optional wallet build / rawtransactions (1)

| Method and help definition | Documented result types |
| --- | --- |
| [`fundrawtransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L3430) | `OBJ`, `STR_HEX`, `STR_AMOUNT`, `NUM` |

## Optional wallet build / wallet (59)

| Method and help definition | Documented result types |
| --- | --- |
| [`abandontransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L1986) | `NONE` |
| [`abortrescan`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L261) | `BOOL` |
| [`addmultisigaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L873) | `OBJ`, `STR`, `STR_HEX` |
| [`backupwallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L2432) | `NONE` |
| [`createwallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2822) | `OBJ`, `STR` |
| [`dumpcoins`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L1139) | `OBJ_DYN`, `ARR`, `OBJ`, `STR_HEX`, `NUM`, `STR_AMOUNT` |
| [`dumpprivkey`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L906) | `STR` |
| [`dumpwallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L959) | `OBJ`, `STR` |
| [`encryptwallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/encrypt.cpp#L242) | `STR` |
| [`getaddressesbylabel`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L4160) | `OBJ_DYN`, `OBJ`, `STR` |
| [`getaddressinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L3929) | `OBJ`, `STR`, `STR_HEX`, `BOOL`, `NUM`, `ARR`, `ELISION`, `NUM_TIME` |
| [`getbalance`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L642) | `STR_AMOUNT` |
| [`getbalances`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2382) | `OBJ`, `STR_AMOUNT` |
| [`getnewaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L99) | `STR` |
| [`getrawchangeaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L164) | `STR` |
| [`getreceivedbyaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L546) | `STR_AMOUNT` |
| [`getreceivedbylabel`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L596) | `STR_AMOUNT` |
| [`gettransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L1810) | `OBJ`, `STR_AMOUNT`, `ARR`, `BOOL`, `STR`, `NUM`, `STR_HEX` |
| [`getunconfirmedbalance`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L714) | `NUM` |
| [`getwalletinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2477) | `OBJ`, `STR`, `NUM`, `STR_AMOUNT`, `NUM_TIME`, `STR_HEX`, `BOOL` |
| [`importaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L294) | `NONE` |
| [`importdescriptors`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L2214) | `ARR`, `OBJ`, `BOOL`, `STR`, `ELISION` |
| [`importmulti`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L1745) | `ARR`, `OBJ`, `BOOL`, `STR`, `ELISION` |
| [`importprivkey`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L135) | `NONE` |
| [`importprunedfunds`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L429) | `NONE` |
| [`importpubkey`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L587) | `NONE` |
| [`importwallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L698) | `NONE` |
| [`keypoolrefill`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2041) | `NONE` |
| [`listaddressgroupings`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L425) | `ARR`, `ARR_FIXED`, `STR`, `STR_AMOUNT` |
| [`listlabels`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L4229) | `ARR`, `STR` |
| [`listlockunspent`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2261) | `ARR`, `OBJ`, `STR_HEX`, `NUM` |
| [`listreceivedbyaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L1142) | `ARR`, `OBJ`, `BOOL`, `STR`, `STR_AMOUNT`, `NUM`, `STR_HEX` |
| [`listreceivedbylabel`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L1219) | `ARR`, `OBJ`, `BOOL`, `STR_AMOUNT`, `NUM`, `STR` |
| [`listsinceblock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L1576) | `OBJ`, `ARR`, `BOOL`, `STR`, `STR_AMOUNT`, `NUM`, `ELISION`, `STR_HEX` |
| [`listtransactions`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L1418) | `ARR`, `OBJ`, `BOOL`, `STR`, `STR_AMOUNT`, `NUM` |
| [`listunspent`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2998) | `ARR`, `OBJ`, `STR_HEX`, `NUM`, `STR`, `STR_AMOUNT`, `BOOL` |
| [`listwalletdir`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2615) | `OBJ`, `ARR`, `STR` |
| [`listwallets`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2655) | `ARR`, `STR` |
| [`loadwallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2684) | `OBJ`, `STR` |
| [`lockunspent`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2095) | `BOOL` |
| [`removeprunedfunds`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L537) | `NONE` |
| [`rescanblockchain`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L3705) | `OBJ`, `NUM` |
| [`restorewallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/backup.cpp#L2471) | `OBJ`, `STR` |
| [`send`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L4291) | `OBJ`, `BOOL`, `STR_HEX`, `STR` |
| [`sendmany`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L742) | `STR_HEX` |
| [`sendtoaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L324) | `STR_HEX` |
| [`sethdseed`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L4536) | `NONE` |
| [`setlabel`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L210) | `NONE` |
| [`settxfee`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2328) | `BOOL` |
| [`setwalletflag`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2738) | `OBJ`, `STR`, `BOOL` |
| [`signmessage`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/signmessage.cpp#L13) | `STR` |
| [`signrawtransactionwithwallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L3574) | `OBJ`, `STR_HEX`, `BOOL`, `ARR`, `NUM`, `STR` |
| [`unloadwallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L2934) | `OBJ`, `STR` |
| [`upgradewallet`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L4935) | `NONE` |
| [`walletcreatefundedpsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L4737) | `OBJ`, `STR`, `STR_AMOUNT`, `NUM` |
| [`walletlock`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/encrypt.cpp#L196) | `NONE` |
| [`walletpassphrase`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/encrypt.cpp#L12) | `NONE` |
| [`walletpassphrasechange`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpc/encrypt.cpp#L133) | `NONE` |
| [`walletprocesspsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/wallet/rpcwallet.cpp#L4636) | `OBJ`, `STR`, `BOOL`, `NUM` |

## rawtransactions (23)

| Method and help definition | Documented result types |
| --- | --- |
| [`analyzepsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L1665) | `OBJ`, `ARR`, `BOOL`, `STR_HEX`, `STR`, `NUM`, `STR_AMOUNT` |
| [`combinepsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L1191) | `STR` |
| [`combinerawtransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L604) | `STR` |
| [`converttopsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L1425) | `STR` |
| [`createpsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L1322) | `STR` |
| [`createrawtransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L412) | `STR_HEX` |
| [`decodepsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L845) | `OBJ`, `ELISION`, `OBJ_DYN`, `STR_HEX`, `ARR`, `NUM`, `STR`, `STR_AMOUNT` |
| [`decoderawtransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L512) | `OBJ` |
| [`decodescript`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L547) | `OBJ`, `STR`, `NUM`, `ARR` |
| [`finalizepsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L1249) | `OBJ`, `STR`, `STR_HEX`, `BOOL` |
| [`getrawtransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L144) | `STR`, `OBJ`, `BOOL`, `STR_HEX`, `NUM`, `NUM_TIME` |
| [`gettransactionstatus`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L1809) | `OBJ`, `STR` |
| [`getv2vmprofile`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/v2vm.cpp#L233) | `OBJ`, `STR_HEX`, `ARR`, `STR`, `OBJ_DYN`, `NUM`, `BOOL` |
| [`joinpsbts`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L1555) | `STR` |
| [`sendrawtransaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L99) | `STR_HEX` |
| [`signrawtransactionwithkey`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L710) | `OBJ`, `STR_HEX`, `BOOL`, `ARR`, `NUM`, `STR` |
| [`simulatev2transaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/v2vm.cpp#L506) | `OBJ`, `STR_HEX`, `BOOL`, `ARR`, `NUM`, `STR`, `ELISION` |
| [`submitpackage`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L1196) | `OBJ`, `STR`, `OBJ_DYN`, `NUM`, `STR_AMOUNT`, `ARR`, `STR_HEX` |
| [`submitrawtxbatch`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L1748) | `OBJ`, `BOOL`, `STR`, `ARR`, `STR_HEX`, `NUM`, `STR_AMOUNT` |
| [`testmempoolaccept`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L212) | `ARR`, `OBJ`, `STR_HEX`, `STR`, `BOOL`, `NUM`, `STR_AMOUNT` |
| [`testrawtxbatch`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mempool.cpp#L1491) | `OBJ`, `BOOL`, `STR`, `ARR`, `STR_HEX`, `NUM`, `STR_AMOUNT` |
| [`testv2transaction`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/v2vm.cpp#L386) | `OBJ`, `STR_HEX`, `BOOL`, `STR`, `ARR`, `NUM`, `ELISION` |
| [`utxoupdatepsbt`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/rawtransaction.cpp#L1496) | `STR` |

## util (13)

| Method and help definition | Documented result types |
| --- | --- |
| [`createmultisig`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L112) | `OBJ`, `STR`, `STR_HEX` |
| [`deriveaddresses`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L254) | `ARR`, `STR` |
| [`estimatefee`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2491) | `NUM` |
| [`estimatesmartfee`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/mining.cpp#L2507) | `OBJ`, `STR_AMOUNT`, `NUM` |
| [`getcurrencyinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L788) | `OBJ`, `STR`, `NUM` |
| [`getdescriptorinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L202) | `OBJ`, `STR`, `BOOL` |
| [`getindexinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L829) | `OBJ`, `BOOL`, `NUM` |
| [`getinfo`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L916) | `OBJ`, `STR_HEX`, `STR`, `BOOL` |
| [`gettime`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L884) | `OBJ`, `NUM` |
| [`getwalletpwaurl`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/walletpwa/rpc.cpp#L18) | `OBJ`, `STR`, `NUM_TIME` |
| [`signmessagewithprivkey`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L419) | `STR` |
| [`validateaddress`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L47) | `OBJ`, `BOOL`, `STR`, `STR_HEX`, `NUM` |
| [`verifymessage`](https://github.com/givelotus/lotusd/blob/81854d7c802842f165da86273480f8d73f8021cd/src/rpc/misc.cpp#L359) | `BOOL` |
