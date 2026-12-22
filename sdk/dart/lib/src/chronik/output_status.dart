import 'chronik.pb.dart' show TxStatus;
import 'lotus_index.pb.dart';

/// The old server omits this field. Use the confirmed block or page context
/// rather than interpreting protobuf's default zero as a mempool observation.
TxStatus effectiveTxStatus(TxStatus? reported, {required bool confirmed}) {
  if (reported == null) {
    return confirmed
        ? TxStatus.TX_STATUS_CONFIRMED
        : TxStatus.TX_STATUS_UNCONFIRMED;
  }
  if ((reported == TxStatus.TX_STATUS_CONFIRMED) != confirmed) {
    throw const FormatException(
      'Chronik transaction status conflicts with its location',
    );
  }
  return reported;
}

/// Confirmed records belong to the pinned view. Pending records are complete
/// on the first page, and observations about them are not part of its token.
Iterable<({BranchMatch match, TxStatus status})> checkedBranchOutputs(
  BranchQueryResponse page, {
  required bool firstPage,
}) sync* {
  if (!firstPage && page.unconfirmedItems.isNotEmpty) {
    throw const FormatException(
      'Chronik returned pending outputs on a continuation page',
    );
  }
  for (final confirmed in [true, false]) {
    for (final match in confirmed ? page.items : page.unconfirmedItems) {
      if (!match.hasRecord()) {
        throw const FormatException(
          'Chronik branch match is missing its output',
        );
      }
      final record = match.record;
      if (!confirmed && (record.hasCreation() || record.hasSpend())) {
        throw const FormatException(
          'Chronik pending output has a block location',
        );
      }
      yield (
        match: match,
        status: effectiveTxStatus(
          record.hasTxStatus() ? record.txStatus : null,
          confirmed: confirmed,
        ),
      );
    }
  }
}
