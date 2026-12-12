import 'dart:typed_data';

import 'bytes.dart';
import 'transaction.dart';

const _headerBytes = 134;
const _sizeOffset = 54;
const _maxTransactions = 33554432;
const _maxFrameBytes = 0x02000000;

typedef LotusBlockTransaction = ({
  int offset,
  int length,
  V2Transaction transaction,
});

class LotusBlock {
  final Uint8List header;
  final List<LotusBlockTransaction> transactions;

  LotusBlock._(this.header, List<LotusBlockTransaction> transactions)
    : transactions = List.unmodifiable(transactions);

  /// Decodes native block framing. The node checks header commitments and consensus.
  factory LotusBlock.decode(Uint8List wire) {
    final reader = V2Reader(wire);
    final header = reader.take(_headerBytes, 'block header');
    final size = V2Reader(
      Uint8List.sublistView(header, _sizeOffset, _sizeOffset + 8),
    ).u64();
    if (size != BigInt.from(wire.length)) {
      throw const V2FormatException('block size mismatch');
    }
    final count = reader.u32();
    if (count == 0 || count > _maxTransactions) {
      throw const V2FormatException('block transaction count');
    }
    final transactions = <LotusBlockTransaction>[];
    for (var index = 0; index < count; index++) {
      final length = reader.compactSize(_maxFrameBytes);
      final offset = reader.offset;
      final transaction = V2Transaction.decode(
        reader.take(length, 'block transaction frame'),
      );
      transactions.add((
        offset: offset,
        length: length,
        transaction: transaction,
      ));
    }
    if (!reader.isDone) {
      throw const V2FormatException('trailing bytes after block transactions');
    }
    return LotusBlock._(header, transactions);
  }
}
