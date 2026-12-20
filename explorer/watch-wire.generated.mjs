// Generated from Chronik chronik.proto by generate-watch-wire.mjs.
export const watchWire = {
  "WsSub": {
    "blocks": 2,
    "script": 3,
    "txid": 7,
    "txs": 8
  },
  "WsSubScript": {
    "script_type": 1,
    "payload": 2
  },
  "WsSubTxId": {
    "txid": 1
  },
  "WsMsg": {
    "block": 2,
    "tx": 3
  },
  "MsgBlock": {
    "msg_type": 1,
    "block_hash": 2,
    "block_height": 3,
    "block_timestamp": 4
  },
  "MsgTx": {
    "msg_type": 1,
    "txid": 2,
    "tx_status": 4
  },
  "BlockMsgType": {
    "BLK_CONNECTED": 0,
    "BLK_DISCONNECTED": 1,
    "BLK_INVALIDATED": 3
  },
  "TxMsgType": {
    "TX_ADDED_TO_MEMPOOL": 0,
    "TX_REMOVED_FROM_MEMPOOL": 1,
    "TX_CONFIRMED": 2,
    "TX_INVALIDATED": 4,
    "TX_STATUS_CHANGED": 5
  },
  "TxStatus": {
    "TX_STATUS_UNCONFIRMED": 0,
    "TX_STATUS_FROZEN": 1
  }
};
