import 'dart:typed_data';

import 'chronik.pb.dart';

/// The recognized kinds of Chronik transaction notification.
enum ChronikTxEventKind {
  added,
  removed,
  confirmed,
  finalized,
  invalidated,
  statusChanged,
}

/// [status] is populated for a freeze or unfreeze. [txid] is in digest order.
typedef ChronikTxEvent = ({
  ChronikTxEventKind kind,
  Uint8List txid,
  TxStatus? status,
});

// Read tags from generated metadata even when protobuf field names are omitted.
int _singleFieldTag(MsgTx message) =>
    message.info_.fieldInfo.keys.singleWhere(message.hasField);

final _msgTypeTag = _singleFieldTag(
  MsgTx(msgType: TxMsgType.TX_STATUS_CHANGED),
);
final _statusTag = _singleFieldTag(MsgTx(txStatus: TxStatus.TX_STATUS_FROZEN));

/// Decodes the transaction part of a Chronik WebSocket message.
/// Unknown event types and invalid status changes do not produce events.
ChronikTxEvent? decodeChronikTxEvent(MsgTx tx) {
  // Dart's generated getter returns the proto3 default for an unrecognized
  // enum. An unknown value is retained in unknownFields. When the node omits
  // the field entirely, the default (added / unconfirmed) is valid.
  if (tx.txid.length != 32 || tx.unknownFields.hasField(_msgTypeTag)) {
    return null;
  }
  final kind = switch (tx.msgType) {
    TxMsgType.TX_ADDED_TO_MEMPOOL => ChronikTxEventKind.added,
    TxMsgType.TX_REMOVED_FROM_MEMPOOL => ChronikTxEventKind.removed,
    TxMsgType.TX_CONFIRMED => ChronikTxEventKind.confirmed,
    TxMsgType.TX_FINALIZED => ChronikTxEventKind.finalized,
    TxMsgType.TX_INVALIDATED => ChronikTxEventKind.invalidated,
    TxMsgType.TX_STATUS_CHANGED => ChronikTxEventKind.statusChanged,
    _ => null,
  };
  if (kind == null) return null;

  final TxStatus? status;
  if (kind == ChronikTxEventKind.statusChanged) {
    if (tx.unknownFields.hasField(_statusTag)) return null;
    status = tx.txStatus;
    if (status != TxStatus.TX_STATUS_FROZEN &&
        status != TxStatus.TX_STATUS_UNCONFIRMED) {
      return null;
    }
  } else {
    status = null;
  }
  return (kind: kind, txid: Uint8List.fromList(tx.txid), status: status);
}
