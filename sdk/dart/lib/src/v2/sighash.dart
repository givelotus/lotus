/// Lotus V2 signature messages (P01 "Exact CHECKSIG message"), matching the
/// daemon's `src/lotus_v2/signing.cpp`, and BIP340 signing over them.
library;

import 'dart:typed_data';

import '../multichain/curve.dart'
    show signSchnorrBip340, verifySchnorrBip340, CurveException;
import 'bytes.dart';
import 'hash.dart';
import 'reset_topology.dart';
import 'transaction.dart';

/// Signing modes. A 64-byte signature is [full]; the partial modes append a
/// mode byte (65 bytes). Wallets must show partial modes as such.
enum V2SigMode {
  full(0),
  ownInputAllOutputs(1),
  ownInputOneOutput(2);

  const V2SigMode(this.byte);
  final int byte;
}

void _checkCoins(V2Transaction tx, List<V2Output?> coins) {
  if (coins.length != tx.inputs.length) {
    throw ArgumentError('one resolved coin (or null for a mint) per input');
  }
  for (var i = 0; i < coins.length; i++) {
    final kind = tx.inputs[i].flags;
    if ((kind == V2InputFlags.spend || kind == V2InputFlags.expiredSpend) &&
        (coins[i] == null || coins[i]!.isBurn)) {
      throw ArgumentError('input $i needs its resolved, spendable coin');
    }
    if (kind == V2InputFlags.mint && coins[i] != null) {
      throw ArgumentError('mint input $i resolves no coin');
    }
    if (kind == V2InputFlags.coinbase) {
      throw ArgumentError('a coinbase has no signature message');
    }
  }
}

void _checkResetTopology(V2Transaction tx, List<V2Output?> coins) {
  for (final input in tx.inputs) {
    if (input.flags != V2InputFlags.spend) continue;
    final error = resetSpendTopologyError(
      input.pathIndex,
      input.witnesses.length,
    );
    if (error != null) throw V2FormatException(error);
  }
  for (final output in [...tx.outputs, ...coins.whereType<V2Output>()]) {
    final error = resetOutputTopologyError(
      output.branches.length,
      output.paths.length,
      output.encode().length,
    );
    if (error != null) throw V2FormatException(error);
  }
}

/// `CoinsRoot = IndexedTreeRoot(H_coinentry(Bytes(coin)))`; a mint's entry
/// is `Bytes(empty)`.
Uint8List coinsRoot(
  V2Transaction tx,
  List<V2Output?> coins, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) {
  _checkCoins(tx, coins);
  return indexedTreeRoot([
    for (final c in coins)
      coinEntryLeaf(c?.encode() ?? const [], commitments: commitments),
  ], commitments: commitments);
}

/// `OwnInputHash(i) = H_owninput(InputCore(i) || Bytes(Output(coin_i)))`.
Uint8List ownInputHash(
  V2Transaction tx,
  List<V2Output?> coins,
  int inputIndex, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) {
  _checkCoins(tx, coins);
  final coin = coins[inputIndex];
  if (coin == null) throw ArgumentError('own-input modes need a spend input');
  final w = V2Writer()
    ..raw(tx.inputs[inputIndex].encodeCore())
    ..bytes(coin.encode());
  return commitments.hash(V2Tag.ownInput, w.toBytes());
}

/// The 32-byte message a BIP340 signature in witness [witnessIndex] of input
/// [inputIndex] signs. [coins] holds every input's resolved coin in input
/// order (null for a mint; read inputs have none). [positiveDelta] is
/// required for a mint. Mode full covers read inputs through the TxID;
/// modes 01 and 02 add ReadsRoot when the transaction has a read.
Uint8List v2SignatureMessage({
  required V2Transaction tx,
  required List<int> chainId,
  required List<V2Output?> coins,
  required int inputIndex,
  required int witnessIndex,
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
  V2SigMode mode = V2SigMode.full,
  BigInt? positiveDelta,
}) {
  if (chainId.length != 32) throw ArgumentError('ChainID must be 32 bytes');
  _checkCoins(tx, coins);
  _checkResetTopology(tx, coins);
  if (inputIndex < 0 || inputIndex >= tx.inputs.length) {
    throw RangeError('input index');
  }
  final input = tx.inputs[inputIndex];
  if (witnessIndex < 0 || witnessIndex >= input.witnesses.length) {
    throw RangeError('witness index');
  }
  final witness = input.witnesses[witnessIndex];
  final leaf = witness.leafFor(commitments);
  late final branchRoot = branchProofRoot(
    leaf,
    witness.siblings,
    commitments: commitments,
  );
  final selector = V2Writer();
  if (input.flags == V2InputFlags.mint) {
    if (mode != V2SigMode.full) {
      throw ArgumentError('mints sign in full mode only');
    }
    if (positiveDelta == null || positiveDelta <= BigInt.zero) {
      throw ArgumentError('a mint signs its positive delta');
    }
    if (!_equalBytes(branchRoot, input.prevTxid)) {
      throw ArgumentError('mint root');
    }
    selector
      ..u8(3)
      ..raw(input.prevTxid)
      ..uintBig(positiveDelta, 16)
      ..raw(leaf);
  } else {
    final coin = coins[inputIndex]!;
    if (input.pathIndex >= coin.paths.length) throw ArgumentError('path index');
    final path = coin.paths[input.pathIndex];
    if (path.length != input.witnesses.length) {
      throw ArgumentError('one witness per branch of the selected path');
    }
    final branchIndex = path[witnessIndex];
    if (!_equalBytes(branchRoot, coin.branches[branchIndex])) {
      throw ArgumentError('branch membership');
    }
    selector
      ..u8(1)
      ..u32(inputIndex)
      ..u32(branchIndex)
      ..raw(leaf);
  }
  final pre = V2Writer()
    ..raw(chainId)
    ..u8(mode.byte);
  if (mode == V2SigMode.full) {
    pre
      ..raw(tx.identities(chainId, commitments: commitments).txid)
      ..raw(coinsRoot(tx, coins, commitments: commitments));
  } else {
    final ids = tx.identities(chainId, commitments: commitments);
    final Uint8List outputs;
    if (mode == V2SigMode.ownInputAllOutputs) {
      outputs = ids.outputsRoot;
    } else {
      if (inputIndex >= tx.outputs.length) {
        throw ArgumentError('no paired output');
      }
      outputs = ids.outputLeaves[inputIndex];
    }
    pre
      ..u32(v2TxVersion)
      ..u64(tx.lock)
      ..raw(ownInputHash(tx, coins, inputIndex, commitments: commitments))
      ..raw(outputs);
    // With a read input, modes 01 and 02 commit to ReadsRoot.
    if (ids.readsRoot != null) pre.raw(ids.readsRoot!);
  }
  pre.raw(selector.toBytes());
  return commitments.hash(V2Tag.sighash, pre.toBytes());
}

bool _equalBytes(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

/// Unmodified BIP340 over a 32-byte V2 message. [auxRand] must be 32 fresh
/// random bytes in production. Returns the witness signature: 64 bytes for
/// [V2SigMode.full], 65 with the mode byte otherwise.
Uint8List signV2Message(
  Uint8List message,
  Uint8List secretKey, {
  required Uint8List auxRand,
  V2SigMode mode = V2SigMode.full,
}) {
  if (message.length != 32) throw ArgumentError('message must be 32 bytes');
  final sig = signSchnorrBip340(message, secretKey, auxRand: auxRand);
  return mode == V2SigMode.full ? sig : Uint8List.fromList([...sig, mode.byte]);
}

/// Verifies a 64-byte (full) or 65-byte (mode 1/2) witness signature.
bool verifyV2Signature(
  List<int> signature,
  Uint8List message,
  Uint8List xOnlyPublicKey,
) {
  if (signature.length == 65 && signature[64] != 1 && signature[64] != 2) {
    return false;
  }
  if (signature.length != 64 && signature.length != 65) return false;
  try {
    return verifySchnorrBip340(
      Uint8List.fromList(signature.sublist(0, 64)),
      message,
      xOnlyPublicKey,
    );
  } on CurveException {
    return false;
  }
}
