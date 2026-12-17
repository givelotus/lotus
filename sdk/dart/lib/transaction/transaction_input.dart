import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:buffer/buffer.dart';

import 'default_builder.dart';
import 'transaction.dart';

import './signed_unlock_builder.dart';
import './unlocking_script_builder.dart';
import '../script/bchscript.dart';
import '../encoding/utils.dart';

/// Class that represents the "input" to a transaction.
///
/// In bitcoin the transaction inputs of a new transaction are formed
/// from what was the output of the previous transaction that we are
/// "spending" from. In this way a chain of transactions are formed,
/// and because each transaction contains a signature in the input,
/// a chain of digital signatures representing change of ownership
/// from one transaction to the next is also captured.
///
class TransactionInput {
  /// The current instance of UnlockingScriptBuilder in use.
  UnlockingScriptBuilder? scriptBuilder;

  /// Maximum size an unsigned int can be. Used as value of [sequenceNumber] when we
  /// want to indicate that the transaction's [Transaction.nLockTime] should be ignored.
  // ignore: non_constant_identifier_names
  static int UINT_MAX = 0xFFFFFFFF;
  bool _isSignedInput = false;

  /// Sequence number for replacement / locktime handling.
  int? sequenceNumber;

  /// Index of the transaction output (UTXO) that this input is spending from.
  int? prevTxnOutputIndex;

  /// Transaction Id of the transaction that this input is spending from.
  String? prevTxnId;

  /// Number of satoshis this input is spending.
  BigInt? satoshis;

  /// Script from the previous transaction's output (UTXO's scriptPubKey).
  BCHScript? subScript;

  /// Constructs a new transaction input
  ///
  /// [txId] - The *id* of the transaction we are "spending from"
  ///
  /// [outputIndex] - The index of the transaction output (UTXO) in the transaction identified by [txId]
  ///
  /// [script] - The "Unlocking Script" also knows as the ScriptSig [txId]
  ///
  /// [seqNumber] - The sequenceNumber is supposed to allow a transaction to be updated before being
  /// broadcast to the network ("offline", peer-to-peer modifications). At least, that was the original
  /// purpose. At present this is only used to
  /// indicate whether nLockTime should be honored or ignored. Set this value to [UINT_MAX] to indicate
  /// that transaction's [Transaction.nLockTime] should be ignored.
  TransactionInput(
    String? txId,
    int? outputIndex,
    BCHScript? utxoScript,
    this.satoshis,
    int? seqNumber, {
    UnlockingScriptBuilder? scriptBuilder,
  }) {
    prevTxnId = txId;
    prevTxnOutputIndex = outputIndex;
    subScript = utxoScript;
    sequenceNumber = seqNumber ??= UINT_MAX - 1;

    this.scriptBuilder = scriptBuilder ??= DefaultUnlockBuilder();

    _isSignedInput = this.scriptBuilder is SignedUnlockBuilder;
  }

  /// Constructs a new Transaction input from a ByteDataReader that
  /// has been initialized with the raw transaction input data.
  ///
  /// This method is useful when iteratively reading the transaction
  /// inputs in a raw transaction, which is also how it is currently
  /// being used.
  TransactionInput.fromReader(
    ByteDataReader reader, {
    UnlockingScriptBuilder? scriptBuilder,
  }) {
    prevTxnId = HEX.encode(reader.read(32, copy: true).reversed.toList());
    prevTxnOutputIndex = reader.readUint32(Endian.little);

    var len = readVarIntNum(reader);
    var scriptSig = BCHScript.fromBuffer(reader.read(len, copy: true));
    this.scriptBuilder = scriptBuilder ??= DefaultUnlockBuilder();
    this.scriptBuilder!.fromScript(scriptSig);

    sequenceNumber = reader.readUint32(Endian.little);
    // TODO: FIX do this elsewhere (also other constructor)
    _isSignedInput = scriptBuilder is SignedUnlockBuilder;
  }

  /// Returns a buffer containing the serialized bytearray for this TransactionInput
  List<int> serialize() {
    var writer = ByteDataWriter();

    writer.write(HEX.decode(prevTxnId!).reversed.toList(), copy: true);

    writer.writeUint32(prevTxnOutputIndex!, Endian.little);

    var scriptHex = HEX.decode(scriptBuilder!.getScriptSig()!.toHex());

    writer.write(varIntWriter(scriptHex.length).toList(), copy: true);
    writer.write(scriptHex, copy: true);

    writer.writeUint32(sequenceNumber!, Endian.little);

    return writer.toBytes().toList();
  }

  /// This is used by the Transaction during serialization checks.
  /// It is only used in the context of P2PKH transaction types and
  /// will likely be deprecated in future.
  bool isFullySigned() {
    // TODO: FIX Perform stronger check than this. We should be able to
    // validate the scriptBuilder Signatures. At the moment this is more
    // of a check on where a signature is required.
    return _isSignedInput;
  }

  /// Returns the Transaction input as structured data to make
  /// working with JSON serializers easier.
  Map<String, dynamic> toObject() {
    return {
      'prevTxId': prevTxnId,
      'outputIndex': prevTxnOutputIndex,
      'sequenceNumber': sequenceNumber,
      'script': scriptBuilder!.getScriptSig()!.toHex(),
    };
  }

  /// Returns *true* if the sequence number has reached it's maximum
  /// limit and can no longer be updated.
  bool isFinal() {
    return sequenceNumber == UINT_MAX;
  }

  /// Returns the scriptSig (Input Script / Unlocking Script)
  BCHScript? get script => scriptBuilder!.getScriptSig();

  /// Set the script that represents the parent transaction's output (UTXO)
  set script(BCHScript? script) {
    scriptBuilder!.fromScript(script);
  }
}
