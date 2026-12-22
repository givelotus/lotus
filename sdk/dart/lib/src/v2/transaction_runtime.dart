/// Offline P01 multi-input transaction planner: exact Dart port of
/// `tools/lotus-compiler/src/transaction-runtime.ts`.
library;

import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import 'bytes.dart';
import 'contract_artifact.dart';
import 'fees.dart';
import 'hash.dart';
import 'reset_topology.dart';
import 'transaction.dart' show maxOutputBranches, maxOutputPaths;
import 'vm_cost.dart';

final String _zero32Hex = '00' * 32;

/// An asset output (`flags` 0..5, `value`, optional `tokenId`/`stateRoot`,
/// `branches`, `paths`).
class AssetOutput {
  final int flags;
  final BigInt value;
  final String? tokenId;
  final String? stateRoot;
  final List<String> branches;
  final List<List<int>> paths;

  AssetOutput({
    required this.flags,
    required this.value,
    this.tokenId,
    this.stateRoot,
    required List<String> branches,
    required List<List<int>> paths,
  }) : branches = List<String>.unmodifiable(branches),
       paths = List<List<int>>.unmodifiable(
         paths.map((p) => List<int>.unmodifiable(p)),
       );

  AssetOutput copyWith({
    int? flags,
    BigInt? value,
    String? tokenId,
    String? stateRoot,
    List<String>? branches,
    List<List<int>>? paths,
  }) => AssetOutput(
    flags: flags ?? this.flags,
    value: value ?? this.value,
    tokenId: tokenId ?? this.tokenId,
    stateRoot: stateRoot ?? this.stateRoot,
    branches: branches ?? this.branches,
    paths: paths ?? this.paths,
  );

  Map<String, dynamic> toJson() => {
    'flags': flags,
    'value': value.toString(),
    if (tokenId != null) 'tokenId': tokenId,
    if (stateRoot != null) 'stateRoot': stateRoot,
    'branches': branches,
    'paths': paths,
  };
}

/// P01 signing modes for `Signature` witness slots.
enum SigningMode {
  full('FULL', 0),
  ownInputAllOutputs('OWN_INPUT_ALL_OUTPUTS', 1),
  ownInputOneOutput('OWN_INPUT_ONE_OUTPUT', 2),
  abstain('ABSTAIN', null);

  const SigningMode(this.wireName, this.modeByte);
  final String wireName;
  final int? modeByte;

  static SigningMode? tryParse(Object? value) {
    if (value == null) return SigningMode.full;
    if (value is SigningMode) return value;
    if (value is String) {
      return switch (value) {
        'FULL' => SigningMode.full,
        'OWN_INPUT_ALL_OUTPUTS' => SigningMode.ownInputAllOutputs,
        'OWN_INPUT_ONE_OUTPUT' => SigningMode.ownInputOneOutput,
        'ABSTAIN' => SigningMode.abstain,
        _ => null,
      };
    }
    return null;
  }
}

class SelectedWitness {
  final ContractArtifact artifact;
  final String methodName;
  final Map<String, Object?> args;

  SelectedWitness({
    required this.artifact,
    required this.methodName,
    required Map<String, Object?> args,
  }) : args = Map<String, Object?>.unmodifiable(args);
}

sealed class PlannedInput {
  const PlannedInput();
  String get kind;
}

final class SpendInput extends PlannedInput {
  @override
  String get kind => 'spend';

  final String prevTxid;
  final int prevIndex;
  final int sequence;
  final AssetOutput coin;
  final int pathIndex;
  final List<SelectedWitness> witnesses;

  SpendInput({
    required this.prevTxid,
    required this.prevIndex,
    this.sequence = 0xffffffff,
    required this.coin,
    this.pathIndex = 0,
    required List<SelectedWitness> witnesses,
  }) : witnesses = List<SelectedWitness>.unmodifiable(witnesses);
}

final class MintInput extends PlannedInput {
  @override
  String get kind => 'mint';

  final ContractArtifact artifact;
  final String methodName;
  final Map<String, Object?> args;

  MintInput({
    required this.artifact,
    required this.methodName,
    required Map<String, Object?> args,
  }) : args = Map<String, Object?>.unmodifiable(args);
}

/// A read input (input kind 05): a coin the transaction reads without spending
/// it. Its 41 wire bytes follow every other input; it runs no script, adds no
/// value, tokens or fee, and the coin stays in the coin set. Contracts see it
/// through TXREADCOUNT and READCOIN (`tx.reads[j]`).
class ReadInput {
  final String prevTxid;
  final int prevIndex;

  const ReadInput({required this.prevTxid, required this.prevIndex});

  Map<String, dynamic> toJson() => {
    'prevTxid': prevTxid,
    'prevIndex': prevIndex,
  };

  @override
  bool operator ==(Object other) =>
      other is ReadInput &&
      other.prevTxid == prevTxid &&
      other.prevIndex == prevIndex;

  @override
  int get hashCode => Object.hash(prevTxid, prevIndex);
}

class TransactionChange {
  /// Native spendable output policy (`flags == 0`); its value is computed.
  final AssetOutput output;

  /// Position among outputs; defaults to the end.
  final int? index;

  const TransactionChange({required this.output, this.index});
}

class TransactionIntent {
  final String profile;
  final LotusCommitmentDomain commitments;
  final String chainId;
  final BigInt lock;
  final FeePolicy fee;
  final List<PlannedInput> inputs;

  /// Read inputs, in wire order after [inputs]. They count in the 256-input cap.
  final List<ReadInput> reads;
  final List<AssetOutput> outputs;
  final TransactionChange? change;

  TransactionIntent({
    this.profile = contractRuntimeProfile,
    this.commitments = LotusCommitmentDomain.reset,
    required this.chainId,
    BigInt? lock,
    required this.fee,
    required List<PlannedInput> inputs,
    List<ReadInput> reads = const [],
    required List<AssetOutput> outputs,
    this.change,
  }) : lock = lock ?? BigInt.zero,
       inputs = List<PlannedInput>.unmodifiable(inputs),
       reads = List<ReadInput>.unmodifiable(reads),
       outputs = List<AssetOutput>.unmodifiable(outputs);
}

class SignatureRequest {
  final String key;
  final String argument;
  final int mode; // 0, 1, or 2
  final SigningMode signingMode;
  final String digest;
  final int inputIndex;
  final int witnessIndex;
  final int? branchIndex;
  final String? tokenId;
  final BigInt? positiveDelta;
  final String leaf;
  final BigInt feeAtoms;

  const SignatureRequest({
    required this.key,
    required this.argument,
    required this.mode,
    required this.signingMode,
    required this.digest,
    required this.inputIndex,
    required this.witnessIndex,
    this.branchIndex,
    this.tokenId,
    this.positiveDelta,
    required this.leaf,
    required this.feeAtoms,
  });

  Map<String, dynamic> toJson() => {
    'key': key,
    'argument': argument,
    'mode': mode,
    'signingMode': signingMode.wireName,
    'digest': digest,
    'inputIndex': inputIndex,
    'witnessIndex': witnessIndex,
    if (branchIndex != null) 'branchIndex': branchIndex,
    if (tokenId != null) 'tokenId': tokenId,
    if (positiveDelta != null) 'positiveDelta': positiveDelta.toString(),
    'leaf': leaf,
    'feeAtoms': feeAtoms.toString(),
  };
}

class TransactionStages {
  final String framing;
  final String proof;
  final String accounting;
  final String signature;
  final String invocation;
  final String contextual;
  final String block;

  const TransactionStages({
    this.framing = 'passed',
    this.proof = 'passed',
    this.accounting = 'passed',
    this.signature = 'unavailable',
    this.invocation = 'unavailable',
    this.contextual = 'unavailable',
    this.block = 'unavailable',
  });
}

const TransactionStages defaultTransactionStages = TransactionStages();

class TransactionPlan {
  final TransactionIntent intent;
  final String seal;
  final Uint8List unsignedWire;
  final int projectedFullBytes;
  final String txid;
  final BigInt feeAtoms;
  final BigInt minimumFeeAtoms;
  final BigInt requiredFeeAtoms;
  final BigInt maxFeeAtoms;
  final FeeRequirement feeRequirement;
  final Map<String, BigInt> tokenDeltas;
  final Map<String, BigInt> tokenBurns;
  final List<SignatureRequest> requests;
  final TransactionStages stages;
  final int? changeIndex;

  TransactionPlan({
    required this.intent,
    required this.seal,
    required this.unsignedWire,
    required this.projectedFullBytes,
    required this.txid,
    required this.feeAtoms,
    required this.minimumFeeAtoms,
    required this.requiredFeeAtoms,
    required this.maxFeeAtoms,
    required this.feeRequirement,
    required Map<String, BigInt> tokenDeltas,
    required Map<String, BigInt> tokenBurns,
    required List<SignatureRequest> requests,
    this.stages = defaultTransactionStages,
    required this.changeIndex,
  }) : tokenDeltas = Map<String, BigInt>.unmodifiable(tokenDeltas),
       tokenBurns = Map<String, BigInt>.unmodifiable(tokenBurns),
       requests = List<SignatureRequest>.unmodifiable(requests);
}

class TransactionFinal {
  final Uint8List wire;
  final String txid;
  final String txhash;
  final TransactionStages stages;

  const TransactionFinal({
    required this.wire,
    required this.txid,
    required this.txhash,
    this.stages = defaultTransactionStages,
  });
}

class FeeSimulationResult {
  final FeeRequirement estimate;
  final int changeOutputIndex;
  final BigInt totalNativeInputs;
  final BigInt nonChangeNativeOutputs;
  final BigInt requiredFeeAtoms;
  final BigInt feeAtoms;
  final BigInt changeValue;
  final List<AssetOutput> adjustedOutputs;
  final TransactionIntent adjustedIntent;

  const FeeSimulationResult({
    required this.estimate,
    required this.changeOutputIndex,
    required this.totalNativeInputs,
    required this.nonChangeNativeOutputs,
    required this.requiredFeeAtoms,
    required this.feeAtoms,
    required this.changeValue,
    required this.adjustedOutputs,
    required this.adjustedIntent,
  });
}

// ---------------------------------------------------------------------------
// Internal helpers

void _checkU32(int n) {
  if (n < 0 || n > 0xffffffff) throw ArgumentError('u32 range');
}

int _comparePath(List<int> a, List<int> b) {
  final len = math.min(a.length, b.length);
  for (var i = 0; i < len; i++) {
    if (a[i] != b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

Object? _jsonValue(Object? v) {
  if (v == null || v is bool || v is num || v is String) return v;
  if (v is BigInt) return v.toString();
  if (v is Uint8List) return hexLower(v);
  if (v is SigningMode) return v.wireName;
  if (v is List) return [for (final x in v) _jsonValue(x)];
  if (v is Map) {
    return {for (final e in v.entries) '${e.key}': _jsonValue(e.value)};
  }
  return v.toString();
}

String _snapshotIntent(TransactionIntent intent) {
  Map<String, dynamic> feeJson(FeePolicy f) => {
    'parameters': {
      'relayAtomsPerKcu': f.parameters.relayAtomsPerKcu.toString(),
      'floorAtomsPerKcu': f.parameters.floorAtomsPerKcu.toString(),
      'dustLimitAtoms': f.parameters.dustLimitAtoms.toString(),
    },
    if (f.maxFeeAtoms != null) 'maxFeeAtoms': f.maxFeeAtoms.toString(),
    if (f.invocationCu != null)
      'invocationCu': {
        for (final e in f.invocationCu!.entries) e.key: e.value.toString(),
      },
  };

  Map<String, dynamic> witnessJson(SelectedWitness w) => {
    'artifact': w.artifact.toJson(),
    'methodName': w.methodName,
    'args': _jsonValue(w.args),
  };

  Map<String, dynamic> inputJson(PlannedInput input) => switch (input) {
    SpendInput() => {
      'kind': 'spend',
      'prevTxid': input.prevTxid,
      'prevIndex': input.prevIndex,
      'sequence': input.sequence,
      'coin': input.coin.toJson(),
      'pathIndex': input.pathIndex,
      'witnesses': [for (final w in input.witnesses) witnessJson(w)],
    },
    MintInput() => {
      'kind': 'mint',
      'artifact': input.artifact.toJson(),
      'methodName': input.methodName,
      'args': _jsonValue(input.args),
    },
  };

  return jsonEncode({
    'profile': intent.profile,
    'commitmentProfile': intent.commitments.name,
    'chainId': intent.chainId,
    'lock': intent.lock.toString(),
    'fee': feeJson(intent.fee),
    'inputs': [for (final i in intent.inputs) inputJson(i)],
    if (intent.reads.isNotEmpty)
      'reads': [for (final r in intent.reads) r.toJson()],
    'outputs': [for (final o in intent.outputs) o.toJson()],
    if (intent.change != null)
      'change': {
        'output': intent.change!.output.toJson(),
        if (intent.change!.index != null) 'index': intent.change!.index,
      },
  });
}

/// Validates and wire-encodes an [AssetOutput].
Uint8List encodeAssetOutput(AssetOutput o) {
  if (o.flags < 0 || o.flags > 5) {
    throw ArgumentError('output flags or policy');
  }
  final token = (o.flags & 1) != 0;
  final burn = (o.flags & 2) != 0;
  final hasState = (o.flags & 4) != 0;

  if (token) {
    if (o.tokenId == null || o.tokenId == _zero32Hex) {
      throw ArgumentError('token ID required');
    }
    unhexLower(o.tokenId!, 32);
  } else if (o.tokenId != null) {
    throw ArgumentError('native output has token ID');
  }

  if (hasState) {
    if (o.stateRoot == null || o.stateRoot == _zero32Hex) {
      throw ArgumentError('state root required');
    }
    unhexLower(o.stateRoot!, 32);
  } else if (o.stateRoot != null) {
    throw ArgumentError('stateless output has state root');
  }

  if (o.branches.isEmpty ||
      o.branches.length > maxOutputBranches ||
      o.branches.toSet().length != o.branches.length) {
    throw ArgumentError('output branch count or duplicate');
  }
  final branchBytes = [for (final b in o.branches) unhexLower(b, 32)];

  if (burn
      ? o.paths.isNotEmpty
      : (o.paths.isEmpty || o.paths.length > maxOutputPaths)) {
    throw ArgumentError('output path count');
  }
  List<int>? prev;
  for (final p in o.paths) {
    if (p.isEmpty || p.length > maxOutputBranches) {
      throw ArgumentError('invalid output path');
    }
    for (var i = 0; i < p.length; i++) {
      final v = p[i];
      if (v < 0 || v >= o.branches.length || (i > 0 && v <= p[i - 1])) {
        throw ArgumentError('invalid output path');
      }
    }
    if (prev != null && _comparePath(prev, p) >= 0) {
      throw ArgumentError('output path order');
    }
    prev = p;
  }

  final w = V2Writer()
    ..u8(o.flags)
    ..u64(o.value);
  if (token) w.raw(unhexLower(o.tokenId!, 32));
  if (hasState) w.raw(unhexLower(o.stateRoot!, 32));
  w.compactSize(branchBytes.length);
  for (final b in branchBytes) {
    w.raw(b);
  }
  w.compactSize(o.paths.length);
  for (final p in o.paths) {
    w.compactSize(p.length);
    for (final idx in p) {
      w.compactSize(idx);
    }
  }
  return w.toBytes();
}

void _validatePlannedOutput(AssetOutput output) {
  final error = resetOutputTopologyError(
    output.branches.length,
    output.paths.length,
    encodeAssetOutput(output).length,
  );
  if (error != null) throw ArgumentError(error);
}

List<SelectedWitness> _witnessesOf(PlannedInput input) => switch (input) {
  MintInput() => [
    SelectedWitness(
      artifact: input.artifact,
      methodName: input.methodName,
      args: input.args,
    ),
  ],
  SpendInput() => input.witnesses,
};

ContractMethod _validateSelected(
  SelectedWitness w,
  String root,
  String kind,
  LotusCommitmentDomain commitments,
) {
  final a = w.artifact;
  if (a.commitments != commitments) {
    throw ArgumentError('artifact commitment profile does not match intent');
  }
  assertContractArtifact(a);
  final m = a.methodByName(w.methodName);
  if (m == null) throw ArgumentError('unknown method');
  if (kind == 'mint'
      ? (a.kind != 'token' || m.invocation != 'mint')
      : (a.kind == 'token' || m.invocation == 'mint')) {
    throw ArgumentError('wrong artifact or method invocation kind');
  }
  if (m.root != root || a.policy.root != root) {
    throw ArgumentError('witness branch root mismatch');
  }
  if (m.args.length > 32) {
    throw ArgumentError('candidate call argument cap');
  }
  final providedKeys = w.args.keys.toList()..sort();
  final expectedKeys = [for (final x in m.args) x.name]..sort();
  if (providedKeys.join(',') != expectedKeys.join(',')) {
    throw ArgumentError('argument names mismatch');
  }
  for (final arg in m.args) {
    final value = w.args[arg.name];
    if (arg.type == 'Signature') {
      final parsed = SigningMode.tryParse(value);
      if (parsed == null) {
        throw ArgumentError(
          'signature slot ${arg.name} must be null, "FULL", '
          '"OWN_INPUT_ALL_OUTPUTS", "OWN_INPUT_ONE_OUTPUT" or "ABSTAIN"',
        );
      }
      if (kind == 'mint' &&
          (parsed == SigningMode.ownInputAllOutputs ||
              parsed == SigningMode.ownInputOneOutput)) {
        throw ArgumentError(
          'signature slot ${arg.name}: modes 01 and 02 are defined only for spend invocations',
        );
      }
    } else if (value is String || value is SigningMode) {
      throw ArgumentError(
        'argument ${arg.name} is a ${arg.type}, not a signing mode',
      );
    } else {
      encodeCallValue(arg.type, value);
    }
  }
  return m;
}

SigningMode _signingModeOf(SelectedWitness w, String name) {
  return SigningMode.tryParse(w.args[name]) ?? SigningMode.full;
}

Uint8List _coreWitness(SelectedWitness w) {
  final m = w.artifact.methodByName(w.methodName)!;
  final writer = V2Writer()
    ..bytes(unhexLower(m.scriptHex))
    ..compactSize(m.proof.length);
  for (final p in m.proof) {
    writer.raw(unhexLower(p, 32));
  }
  return writer.toBytes();
}

List<List<Uint8List>> _valuesFor(
  PlannedInput input,
  int index, {
  Map<String, Uint8List>? sigs,
  bool projected = false,
}) {
  final ws = _witnessesOf(input);
  return [
    for (var j = 0; j < ws.length; j++)
      () {
        final w = ws[j];
        final m = w.artifact.methodByName(w.methodName)!;
        return [
          for (final arg in m.args)
            () {
              if (arg.type != 'Signature') {
                return encodeCallValue(arg.type, w.args[arg.name]);
              }
              final mode = _signingModeOf(w, arg.name);
              if (mode == SigningMode.abstain) return Uint8List(0);
              final suffixLen = mode == SigningMode.full ? 0 : 1;
              if (projected) return Uint8List(64 + suffixLen);
              if (sigs == null) return Uint8List(0);
              final sig = sigs['$index:$j:${arg.name}'];
              if (sig == null || sig.length != 64) {
                throw ArgumentError(
                  'signature $index:$j:${arg.name} must be the 64-byte BIP340 signature',
                );
              }
              if (suffixLen == 0) return Uint8List.fromList(sig);
              return Uint8List.fromList([...sig, mode.modeByte!]);
            }(),
        ];
      }(),
  ];
}

Uint8List _inputBytes(
  PlannedInput input,
  List<List<Uint8List>> values, {
  required bool full,
}) {
  final ws = _witnessesOf(input);
  void writeWitness(V2Writer w, int j) {
    w.raw(_coreWitness(ws[j]));
    if (full) {
      w.compactSize(values[j].length);
      for (final v in values[j]) {
        w.bytes(v);
      }
    }
  }

  final writer = V2Writer();
  switch (input) {
    case MintInput():
      writer
        ..raw(unhexLower(input.artifact.policy.root, 32))
        ..u32(0)
        ..u32(0xffffffff)
        ..u8(3);
      writeWitness(writer, 0);
    case SpendInput():
      writer
        ..raw(unhexLower(input.prevTxid, 32))
        ..u32(input.prevIndex)
        ..u32(input.sequence)
        ..u8(1)
        ..compactSize(input.pathIndex)
        ..compactSize(ws.length);
      for (var j = 0; j < ws.length; j++) {
        writeWitness(writer, j);
      }
  }
  return writer.toBytes();
}

/// The 41 wire bytes of a read input (input kind 05), which are also its core.
Uint8List encodeReadInput(ReadInput read) {
  final prev = unhexLower(read.prevTxid, 32);
  _checkU32(read.prevIndex);
  return (V2Writer()
        ..raw(prev)
        ..u32(read.prevIndex)
        ..u32(0xffffffff)
        ..u8(5))
      .toBytes();
}

class _HashParts {
  final Uint8List wire;
  final List<Uint8List> core;
  final List<Uint8List> full;
  final List<Uint8List> outputs;
  final Uint8List outputsRoot;
  final String txid;
  final String txhash;
  final Uint8List coinsRoot;
  final Uint8List readsRoot;

  const _HashParts({
    required this.wire,
    required this.core,
    required this.full,
    required this.outputs,
    required this.outputsRoot,
    required this.txid,
    required this.txhash,
    required this.coinsRoot,
    required this.readsRoot,
  });
}

_HashParts _hashParts(
  TransactionIntent intent,
  List<List<List<Uint8List>>> values,
) {
  final commitments = intent.commitments;
  final hash = commitments.hash;
  final reads = [for (final r in intent.reads) encodeReadInput(r)];
  final header =
      (V2Writer()
            ..u32(7)
            ..u64(intent.lock)
            ..u16(intent.inputs.length + reads.length)
            ..u16(intent.outputs.length))
          .toBytes();
  // A read input's core and full encodings are both its 41 bytes; its leaves
  // follow the other inputs' leaves in wire order.
  final core = [
    for (var i = 0; i < intent.inputs.length; i++)
      _inputBytes(intent.inputs[i], values[i], full: false),
    ...reads,
  ];
  final full = [
    for (var i = 0; i < intent.inputs.length; i++)
      _inputBytes(intent.inputs[i], values[i], full: true),
    ...reads,
  ];
  final outputs = [for (final o in intent.outputs) encodeAssetOutput(o)];
  final outRoot = indexedTreeRoot([
    for (final x in outputs)
      hash(V2Tag.output, (V2Writer()..bytes(x)).toBytes()),
  ], commitments: commitments);
  final chain = unhexLower(intent.chainId, 32);
  final id = hash(V2Tag.txid, [
    ...chain,
    ...header,
    ...indexedTreeRoot([
      for (final x in core) hash(V2Tag.inputCore, x),
    ], commitments: commitments),
    ...outRoot,
  ]);
  final txhash = hash(V2Tag.txhash, [
    ...chain,
    ...header,
    ...indexedTreeRoot([
      for (final x in full) hash(V2Tag.inputFull, x),
    ], commitments: commitments),
    ...outRoot,
  ]);
  final coinsRoot = indexedTreeRoot([
    for (final input in intent.inputs)
      hash(
        V2Tag.coinEntry,
        input is MintInput
            ? const [0]
            : (V2Writer()..bytes(encodeAssetOutput((input as SpendInput).coin)))
                  .toBytes(),
      ),
  ], commitments: commitments);
  // ReadsRoot, committed by signature modes 01 and 02 when the transaction reads.
  final readsRoot = reads.isEmpty
      ? Uint8List(0)
      : indexedTreeRoot([
          for (final x in reads) hash(V2Tag.inputCore, x),
        ], commitments: commitments);
  final wireWriter = V2Writer()..raw(header);
  for (final x in full) {
    wireWriter.raw(x);
  }
  for (final x in outputs) {
    wireWriter.raw(x);
  }
  return _HashParts(
    wire: wireWriter.toBytes(),
    core: core,
    full: full,
    outputs: outputs,
    outputsRoot: outRoot,
    txid: hexLower(id),
    txhash: hexLower(txhash),
    coinsRoot: coinsRoot,
    readsRoot: readsRoot,
  );
}

Iterable<BigInt> _scriptCosts(
  TransactionIntent intent,
  _HashParts parts,
  List<List<List<Uint8List>>> values,
) sync* {
  final inputCount = intent.inputs.length;
  final outputCount = intent.outputs.length;

  List<int> pathSizes(List<AssetOutput> outputs) {
    final widths = <int>[];
    for (final o in outputs) {
      for (var slot = 0; slot < o.paths.length; slot++) {
        final w = 1 + o.paths[slot].length;
        while (widths.length <= slot) {
          widths.add(0);
        }
        if (w > widths[slot]) widths[slot] = w;
      }
    }
    return widths;
  }

  final fields = <int, List<int>>{
    0xe6: pathSizes(intent.outputs),
    0xe7: [for (final output in parts.outputs) output.length],
  };
  for (var i = 0; i < inputCount; i++) {
    final input = intent.inputs[i];
    final witnesses = _witnessesOf(input);
    for (var j = 0; j < witnesses.length; j++) {
      final witness = witnesses[j];
      final method = witness.artifact.methodByName(witness.methodName)!;
      final script = unhexLower(method.scriptHex);
      final argBytes = [for (final value in values[i][j]) value.length];
      if (input is MintInput) argBytes.add(16);
      yield intent.fee.invocationCu?['$i:$j'] ??
          staticInvocationCu(script, argBytes, inputCount, outputCount, fields);
    }
  }
}

({
  BigInt fee,
  Map<String, BigInt> deltas,
  Map<String, BigInt> burns,
  int tokenOutputs,
})
_accounting(TransactionIntent intent) {
  final ins = <String, BigInt>{};
  final outs = <String, BigInt>{};
  final explicit = <String, BigInt>{};
  var nativeIn = BigInt.zero;
  var nativeOut = BigInt.zero;
  var tokenOutputs = 0;

  void record(Map<String, BigInt> m, String id, BigInt v) {
    m[id] = (m[id] ?? BigInt.zero) + v;
  }

  for (final input in intent.inputs) {
    if (input is SpendInput) {
      final c = input.coin;
      if ((c.flags & 2) != 0) {
        throw ArgumentError('burn output cannot be spent');
      }
      if ((c.flags & 1) != 0) {
        record(ins, c.tokenId!, c.value);
      } else {
        nativeIn += c.value;
      }
    }
  }
  for (final o in intent.outputs) {
    if ((o.flags & 1) != 0) {
      record(outs, o.tokenId!, o.value);
      tokenOutputs++;
      if ((o.flags & 2) != 0) record(explicit, o.tokenId!, o.value);
    } else {
      nativeOut += o.value;
    }
  }
  assertMoneyRange(nativeIn, 'native input total');
  assertMoneyRange(nativeOut, 'native output total');
  if (nativeOut > nativeIn) throw ArgumentError('negative native fee');

  final deltas = <String, BigInt>{};
  final burns = <String, BigInt>{};
  final ids = <String>{...ins.keys, ...outs.keys};
  for (final id in ids) {
    final a = ins[id] ?? BigInt.zero;
    final b = outs[id] ?? BigInt.zero;
    assertMoneyRange(a, 'input total for token $id');
    assertMoneyRange(b, 'output total for token $id');
    if (b > a) {
      deltas[id] = b - a;
    }
    final burn = (a > b ? a - b : BigInt.zero) + (explicit[id] ?? BigInt.zero);
    if (burn > BigInt.zero) burns[id] = burn;
  }

  return (
    fee: nativeIn - nativeOut,
    deltas: deltas,
    burns: burns,
    tokenOutputs: tokenOutputs,
  );
}

TransactionPlan _prepareExact(
  TransactionIntent intent, {
  int? probe,
  int? changeIndex,
}) {
  if (intent.profile != contractRuntimeProfile) {
    throw ArgumentError('unsupported profile');
  }
  unhexLower(intent.chainId, 32);
  final lock = intent.lock;
  if (lock.isNegative || lock.bitLength > 64) {
    throw ArgumentError('invalid P01 lock');
  }
  final lockKind = (lock & BigInt.from(255)).toInt();
  if (lockKind > 2 || (lockKind == 0 && lock != BigInt.zero)) {
    throw ArgumentError('invalid P01 lock');
  }

  final dust = intent.fee.parameters.dustLimitAtoms;
  if (dust.isNegative) {
    throw ArgumentError(
      'fee parameter dustLimitAtoms must be a nonnegative bigint',
    );
  }
  if (intent.inputs.isEmpty ||
      intent.inputs.length + intent.reads.length > 256 ||
      intent.outputs.length > 256) {
    throw ArgumentError('input/output count exceeds the C06 cap of 256');
  }

  for (var j = 0; j < intent.outputs.length; j++) {
    final o = intent.outputs[j];
    _validatePlannedOutput(o);
    if ((o.flags & 3) == 0 && o.value < dust && j != probe) {
      throw ArgumentError(
        'native output $j holds ${o.value} atoms, below the dust limit of $dust (C14c)',
      );
    }
    assertMoneyRange(o.value, 'output $j value');
  }
  for (var i = 0; i < intent.inputs.length; i++) {
    final input = intent.inputs[i];
    if (input is SpendInput) {
      assertMoneyRange(input.coin.value, 'input $i coin value');
    }
  }

  final seen = <String>{};
  final mintIds = <String>[];
  var spends = 0;
  for (final input in intent.inputs) {
    switch (input) {
      case MintInput():
        final id = input.artifact.policy.root;
        unhexLower(id, 32);
        if (id == _zero32Hex) throw ArgumentError('zero mint token ID');
        _validateSelected(
          SelectedWitness(
            artifact: input.artifact,
            methodName: input.methodName,
            args: input.args,
          ),
          id,
          'mint',
          intent.commitments,
        );
        final key = '$id:0';
        if (!seen.add(key)) throw ArgumentError('duplicate input outpoint');
        mintIds.add(id);
      case SpendInput():
        spends++;
        unhexLower(input.prevTxid, 32);
        _checkU32(input.prevIndex);
        _checkU32(input.sequence);
        if (input.sequence != 0xffffffff && (input.sequence & ~0x40ffff) != 0) {
          throw ArgumentError('invalid P01 sequence');
        }
        final key = '${input.prevTxid}:${input.prevIndex}';
        if (!seen.add(key)) throw ArgumentError('duplicate input outpoint');
        final topologyError = resetSpendTopologyError(
          input.pathIndex,
          input.witnesses.length,
        );
        if (topologyError != null) throw ArgumentError(topologyError);
        _validatePlannedOutput(input.coin);
        if ((input.coin.flags & 2) != 0) {
          throw ArgumentError('burn output cannot be spent');
        }
        if (input.pathIndex < 0 || input.pathIndex >= input.coin.paths.length) {
          throw ArgumentError('invalid path index');
        }
        final path = input.coin.paths[input.pathIndex];
        if (input.witnesses.length != path.length) {
          throw ArgumentError('required witness count');
        }
        for (var j = 0; j < input.witnesses.length; j++) {
          _validateSelected(
            input.witnesses[j],
            input.coin.branches[path[j]],
            'spend',
            intent.commitments,
          );
        }
    }
  }
  if (spends == 0) {
    throw ArgumentError('ordinary transaction needs consuming input');
  }
  // An outpoint appears once across all inputs and reads.
  for (final read in intent.reads) {
    unhexLower(read.prevTxid, 32);
    _checkU32(read.prevIndex);
    final key = '${read.prevTxid}:${read.prevIndex}';
    if (!seen.add(key)) throw ArgumentError('duplicate input outpoint');
  }

  final totals = _accounting(intent);
  final sortedMints = List<String>.of(mintIds)..sort();
  final sortedDeltas = totals.deltas.keys.toList()..sort();
  if (sortedMints.join(',') != sortedDeltas.join(',')) {
    throw ArgumentError('mint inputs do not match positive token deltas');
  }

  final emptyValues = [
    for (var i = 0; i < intent.inputs.length; i++)
      _valuesFor(intent.inputs[i], i),
  ];
  final projectedValues = [
    for (var i = 0; i < intent.inputs.length; i++)
      _valuesFor(intent.inputs[i], i, projected: true),
  ];
  final initial = _hashParts(intent, emptyValues);
  final predicted = _hashParts(intent, projectedValues);
  final fee = feeRequirement(
    wireBytes: predicted.wire.length,
    scriptCosts: _scriptCosts(intent, predicted, projectedValues),
    tokenOutputs: totals.tokenOutputs,
    coinsSpent: intent.inputs.whereType<SpendInput>().length,
    coinsCreated: intent.outputs
        .where((output) => output.flags & 2 == 0)
        .length,
    policy: intent.fee,
  );

  if (probe == null && totals.fee < fee.requiredFeeAtoms) {
    throw ArgumentError(
      'native fee ${totals.fee} is below the required ${fee.requiredFeeAtoms} atoms '
      '(${fee.transactionCostCu} cost units, token-output burn ${fee.tokenOutputBurnAtoms})',
    );
  }
  if (probe == null && totals.fee > fee.maxFeeAtoms) {
    throw ArgumentError(
      'native fee ${totals.fee} exceeds the ceiling of ${fee.maxFeeAtoms} atoms; '
      'check the change output, or set fee.maxFeeAtoms to pay more',
    );
  }

  final chainBytes = unhexLower(intent.chainId, 32);
  final txidBytes = unhexLower(initial.txid, 32);
  final requests = <SignatureRequest>[];

  for (var i = 0; i < intent.inputs.length; i++) {
    final input = intent.inputs[i];
    final ws = _witnessesOf(input);
    for (var j = 0; j < ws.length; j++) {
      final w = ws[j];
      final m = w.artifact.methodByName(w.methodName)!;
      final int? branchIndex = input is SpendInput
          ? input.coin.paths[input.pathIndex][j]
          : null;
      final selectorWriter = V2Writer();
      if (input is MintInput) {
        selectorWriter
          ..u8(3)
          ..raw(unhexLower(input.artifact.policy.root, 32))
          ..uintBig(totals.deltas[input.artifact.policy.root]!, 16)
          ..raw(unhexLower(m.leaf, 32));
      } else {
        selectorWriter
          ..u8(1)
          ..u32(i)
          ..u32(branchIndex!)
          ..raw(unhexLower(m.leaf, 32));
      }
      final selector = selectorWriter.toBytes();

      String message(int mode) {
        if (mode == 0) {
          return hexLower(
            intent.commitments.hash(V2Tag.sighash, [
              ...chainBytes,
              0,
              ...txidBytes,
              ...initial.coinsRoot,
              ...selector,
            ]),
          );
        }
        if (input is! SpendInput) {
          throw ArgumentError(
            'modes 01 and 02 are defined only for spend invocations',
          );
        }
        if (mode == 2 && i >= initial.outputs.length) {
          throw ArgumentError(
            'input $i signs mode 02 but the transaction has no output $i',
          );
        }
        final own = intent.commitments.hash(
          V2Tag.ownInput,
          (V2Writer()
                ..raw(initial.core[i])
                ..bytes(encodeAssetOutput(input.coin)))
              .toBytes(),
        );
        final outputsCommit = mode == 1
            ? initial.outputsRoot
            : intent.commitments.hash(
                V2Tag.output,
                (V2Writer()..bytes(initial.outputs[i])).toBytes(),
              );
        // With read inputs, ReadsRoot follows the output commitment.
        final pre =
            (V2Writer()
                  ..raw(chainBytes)
                  ..u8(mode)
                  ..u32(7)
                  ..u64(lock)
                  ..raw(own)
                  ..raw(outputsCommit)
                  ..raw(initial.readsRoot)
                  ..raw(selector))
                .toBytes();
        return hexLower(intent.commitments.hash(V2Tag.sighash, pre));
      }

      for (final arg in m.args) {
        if (arg.type != 'Signature') continue;
        final chosen = _signingModeOf(w, arg.name);
        if (chosen == SigningMode.abstain) continue;
        final mode = chosen.modeByte!;
        requests.add(
          SignatureRequest(
            key: '$i:$j:${arg.name}',
            argument: arg.name,
            mode: mode,
            signingMode: chosen,
            digest: message(mode),
            inputIndex: i,
            witnessIndex: j,
            branchIndex: input is SpendInput ? branchIndex : null,
            tokenId: input is MintInput ? input.artifact.policy.root : null,
            positiveDelta: input is MintInput
                ? totals.deltas[input.artifact.policy.root]
                : null,
            leaf: m.leaf,
            feeAtoms: totals.fee,
          ),
        );
      }
    }
  }

  return TransactionPlan(
    intent: intent,
    seal: _snapshotIntent(intent),
    unsignedWire: initial.wire,
    projectedFullBytes: predicted.wire.length,
    txid: initial.txid,
    feeAtoms: totals.fee,
    minimumFeeAtoms: fee.minimumFeeAtoms,
    requiredFeeAtoms: fee.requiredFeeAtoms,
    maxFeeAtoms: fee.maxFeeAtoms,
    feeRequirement: fee,
    tokenDeltas: totals.deltas,
    tokenBurns: totals.burns,
    requests: requests,
    changeIndex: changeIndex,
  );
}

// ---------------------------------------------------------------------------
// Public API

/// Prepares a transaction plan, validating all C06/C14/C16/P01/P02/P05 rules
/// and computing exact P01 BIP-340 signature digests.
TransactionPlan prepareTransactionCall(TransactionIntent intent) {
  final change = intent.change;
  if (change == null) return _prepareExact(intent, changeIndex: null);

  final output = change.output;
  if (output.flags != 0 || output.tokenId != null) {
    throw ArgumentError('change output must be native and spendable (flags 0)');
  }
  final at = change.index ?? intent.outputs.length;
  if (at < 0 || at > intent.outputs.length) {
    throw ArgumentError(
      'change index $at is outside 0..${intent.outputs.length}',
    );
  }

  final rest = TransactionIntent(
    profile: intent.profile,
    commitments: intent.commitments,
    chainId: intent.chainId,
    lock: intent.lock,
    fee: intent.fee,
    inputs: intent.inputs,
    reads: intent.reads,
    outputs: intent.outputs,
  );

  var remainder = BigInt.zero;
  for (final input in rest.inputs) {
    if (input is SpendInput && (input.coin.flags & 1) == 0) {
      remainder += input.coin.value;
    }
  }
  for (final o in rest.outputs) {
    if ((o.flags & 1) == 0) remainder -= o.value;
  }

  TransactionIntent placed(BigInt value) => TransactionIntent(
    profile: rest.profile,
    commitments: rest.commitments,
    chainId: rest.chainId,
    lock: rest.lock,
    fee: rest.fee,
    inputs: rest.inputs,
    reads: rest.reads,
    outputs: [
      ...rest.outputs.sublist(0, at),
      output.copyWith(value: value),
      ...rest.outputs.sublist(at),
    ],
  );

  final dust = rest.fee.parameters.dustLimitAtoms;
  if (!remainder.isNegative) {
    final need = _prepareExact(placed(BigInt.zero), probe: at).requiredFeeAtoms;
    if (remainder - need >= dust) {
      return _prepareExact(placed(remainder - need), changeIndex: at);
    }
  }
  final need = !remainder.isNegative
      ? _prepareExact(rest, probe: -1).requiredFeeAtoms
      : null;
  if (need == null || remainder < need) {
    throw ArgumentError(
      'native inputs leave $remainder atoms after the outputs, '
      'but the fee needs ${need ?? "more"} atoms',
    );
  }
  return _prepareExact(rest, changeIndex: null);
}

/// Computes the [FeeRequirement] for [intent]'s final shape without checking
/// that the intent pays it. With `intent.change`, the change output is priced
/// in place.
FeeRequirement estimateTransactionCuAndFee(TransactionIntent intent) {
  final change = intent.change;
  if (change == null) return _prepareExact(intent, probe: -1).feeRequirement;
  final at = change.index ?? intent.outputs.length;
  if (at < 0 || at > intent.outputs.length) {
    throw ArgumentError(
      'change index $at is outside 0..${intent.outputs.length}',
    );
  }
  final outputs = [
    ...intent.outputs.sublist(0, at),
    change.output.copyWith(value: BigInt.zero),
    ...intent.outputs.sublist(at),
  ];
  return _prepareExact(
    TransactionIntent(
      profile: intent.profile,
      commitments: intent.commitments,
      chainId: intent.chainId,
      lock: intent.lock,
      fee: intent.fee,
      inputs: intent.inputs,
      reads: intent.reads,
      outputs: outputs,
    ),
    probe: at,
  ).feeRequirement;
}

/// Sets the value of an existing native spendable output (default: last native
/// spendable output) so the transaction pays exactly its required fee. Rejects
/// change below the dust limit instead of dropping it.
FeeSimulationResult simulateFeeAndAdjustChange(
  TransactionIntent intent, {
  int? changeOutputIndex,
}) {
  if (intent.change != null) {
    throw ArgumentError('intent already names a change output');
  }
  bool isNativeSpendable(AssetOutput o) => o.flags == 0 && o.tokenId == null;
  var at = changeOutputIndex ?? -1;
  if (changeOutputIndex == null) {
    for (var j = intent.outputs.length - 1; j >= 0 && at < 0; j--) {
      if (isNativeSpendable(intent.outputs[j])) at = j;
    }
    if (at < 0) throw ArgumentError('no native spendable change output found');
  } else if (at < 0 || at >= intent.outputs.length) {
    throw ArgumentError(
      'changeOutputIndex $at is out of range for ${intent.outputs.length} outputs',
    );
  }
  if (!isNativeSpendable(intent.outputs[at])) {
    throw ArgumentError(
      'designated change output must be a native spendable output',
    );
  }
  final others = [
    for (var j = 0; j < intent.outputs.length; j++)
      if (j != at) intent.outputs[j],
  ];
  final placed = TransactionIntent(
    profile: intent.profile,
    commitments: intent.commitments,
    chainId: intent.chainId,
    lock: intent.lock,
    fee: intent.fee,
    inputs: intent.inputs,
    reads: intent.reads,
    outputs: others,
    change: TransactionChange(output: intent.outputs[at], index: at),
  );
  final estimate = estimateTransactionCuAndFee(placed);
  var totalNativeInputs = BigInt.zero;
  var nonChangeNativeOutputs = BigInt.zero;
  for (final input in intent.inputs) {
    if (input is SpendInput && (input.coin.flags & 1) == 0) {
      totalNativeInputs += input.coin.value;
    }
  }
  for (final o in others) {
    if ((o.flags & 1) == 0) nonChangeNativeOutputs += o.value;
  }
  final changeValue =
      totalNativeInputs - nonChangeNativeOutputs - estimate.requiredFeeAtoms;
  final dust = intent.fee.parameters.dustLimitAtoms;
  if (!changeValue.isNegative && changeValue < dust) {
    throw ArgumentError(
      'change of $changeValue atoms is below the dust limit of $dust atoms',
    );
  }
  final plan = prepareTransactionCall(placed);
  return FeeSimulationResult(
    estimate: plan.feeRequirement,
    changeOutputIndex: at,
    totalNativeInputs: totalNativeInputs,
    nonChangeNativeOutputs: nonChangeNativeOutputs,
    requiredFeeAtoms: plan.requiredFeeAtoms,
    feeAtoms: plan.feeAtoms,
    changeValue: changeValue,
    adjustedOutputs: plan.intent.outputs,
    adjustedIntent: plan.intent,
  );
}

/// Finalizes a [TransactionPlan] by attaching 64-byte BIP-340 signatures keyed
/// by `inputIndex:witnessIndex:argumentName`. The planner appends the mode byte
/// for modes 01 and 02.
TransactionFinal finalizeTransactionCall(
  TransactionPlan plan,
  Map<String, Uint8List> signatures,
) {
  if (_snapshotIntent(plan.intent) != plan.seal) {
    throw ArgumentError('stale transaction plan');
  }
  final fresh = prepareTransactionCall(plan.intent);
  if (fresh.txid != plan.txid ||
      hexLower(fresh.unsignedWire) != hexLower(plan.unsignedWire) ||
      fresh.projectedFullBytes != plan.projectedFullBytes ||
      fresh.feeAtoms != plan.feeAtoms ||
      fresh.minimumFeeAtoms != plan.minimumFeeAtoms ||
      fresh.requiredFeeAtoms != plan.requiredFeeAtoms ||
      fresh.maxFeeAtoms != plan.maxFeeAtoms ||
      jsonEncode(_jsonValue(fresh.tokenDeltas)) !=
          jsonEncode(_jsonValue(plan.tokenDeltas)) ||
      jsonEncode(_jsonValue(fresh.tokenBurns)) !=
          jsonEncode(_jsonValue(plan.tokenBurns)) ||
      jsonEncode([for (final r in fresh.requests) r.toJson()]) !=
          jsonEncode([for (final r in plan.requests) r.toJson()])) {
    throw ArgumentError('stale transaction plan');
  }
  final providedKeys = signatures.keys.toList()..sort();
  final expectedKeys = [for (final r in fresh.requests) r.key]..sort();
  if (providedKeys.join(',') != expectedKeys.join(',')) {
    throw ArgumentError('signature slots mismatch');
  }

  final finalParts = _hashParts(plan.intent, [
    for (var i = 0; i < plan.intent.inputs.length; i++)
      _valuesFor(plan.intent.inputs[i], i, sigs: signatures),
  ]);
  if (finalParts.wire.length != plan.projectedFullBytes) {
    throw ArgumentError('projected wire length mismatch');
  }
  return TransactionFinal(
    wire: finalParts.wire,
    txid: finalParts.txid,
    txhash: finalParts.txhash,
    stages: defaultTransactionStages,
  );
}

// ---------------------------------------------------------------------------
// High-level contract spend/mint intent helpers (matching transaction-runtime.ts)

class ContractSpendContext {
  final LotusCommitmentDomain commitments;
  final String chainId;
  final String prevTxid;
  final int prevIndex;
  final int sequence;
  final AssetOutput coin;
  final int pathIndex;
  final List<SelectedWitness> companions;
  final List<PlannedInput> otherInputs;
  final int inputIndex;
  final List<ReadInput> reads;
  final List<AssetOutput> outputs;
  final TransactionChange? change;
  final BigInt? lock;
  final FeePolicy fee;

  const ContractSpendContext({
    this.commitments = LotusCommitmentDomain.reset,
    required this.chainId,
    required this.prevTxid,
    required this.prevIndex,
    this.sequence = 0xffffffff,
    required this.coin,
    this.pathIndex = 0,
    this.companions = const [],
    this.otherInputs = const [],
    this.inputIndex = 0,
    this.reads = const [],
    required this.outputs,
    this.change,
    this.lock,
    required this.fee,
  });
}

class ContractMintContext {
  final LotusCommitmentDomain commitments;
  final String chainId;
  final List<PlannedInput> inputs;
  final int? inputIndex;
  final List<ReadInput> reads;
  final List<AssetOutput> outputs;
  final TransactionChange? change;
  final BigInt? lock;
  final FeePolicy fee;

  const ContractMintContext({
    this.commitments = LotusCommitmentDomain.reset,
    required this.chainId,
    required this.inputs,
    this.inputIndex,
    this.reads = const [],
    required this.outputs,
    this.change,
    this.lock,
    required this.fee,
  });
}

List<PlannedInput> _placeInput(
  List<PlannedInput> inputs,
  PlannedInput input,
  int index,
) {
  if (index < 0 || index > inputs.length) {
    throw ArgumentError('inputIndex $index is outside 0..${inputs.length}');
  }
  return [...inputs.sublist(0, index), input, ...inputs.sublist(index)];
}

TransactionIntent contractSpendIntent(
  ContractArtifact artifact,
  String methodName,
  ContractSpendContext context,
  Map<String, Object?> args,
) {
  if (context.pathIndex < 0 || context.pathIndex >= context.coin.paths.length) {
    throw ArgumentError('coin has no path ${context.pathIndex}');
  }
  final path = context.coin.paths[context.pathIndex];
  final companions = List<SelectedWitness>.of(context.companions);
  var own = false;
  final witnesses = <SelectedWitness>[];
  for (final branch in path) {
    if (!own && context.coin.branches[branch] == artifact.policy.root) {
      own = true;
      witnesses.add(
        SelectedWitness(artifact: artifact, methodName: methodName, args: args),
      );
    } else {
      if (companions.isEmpty) {
        throw ArgumentError(
          'coin path ${context.pathIndex} needs a witness for branch $branch; '
          'pass it in companions',
        );
      }
      witnesses.add(companions.removeAt(0));
    }
  }
  if (!own) {
    throw ArgumentError(
      'coin path ${context.pathIndex} does not require contract ${artifact.contract}',
    );
  }
  if (companions.isNotEmpty) {
    throw ArgumentError('${companions.length} unused companion witness(es)');
  }
  final input = SpendInput(
    prevTxid: context.prevTxid,
    prevIndex: context.prevIndex,
    sequence: context.sequence,
    coin: context.coin,
    pathIndex: context.pathIndex,
    witnesses: witnesses,
  );
  return TransactionIntent(
    profile: artifact.target,
    commitments: context.commitments,
    chainId: context.chainId,
    lock: context.lock,
    fee: context.fee,
    inputs: _placeInput(context.otherInputs, input, context.inputIndex),
    reads: context.reads,
    outputs: context.outputs,
    change: context.change,
  );
}

TransactionIntent contractMintIntent(
  ContractArtifact artifact,
  String methodName,
  ContractMintContext context,
  Map<String, Object?> args,
) {
  final input = MintInput(
    artifact: artifact,
    methodName: methodName,
    args: args,
  );
  return TransactionIntent(
    profile: artifact.target,
    commitments: context.commitments,
    chainId: context.chainId,
    lock: context.lock,
    fee: context.fee,
    inputs: _placeInput(
      context.inputs,
      input,
      context.inputIndex ?? context.inputs.length,
    ),
    reads: context.reads,
    outputs: context.outputs,
    change: context.change,
  );
}

/// True when [plan] invokes [methodName] of [artifact] in some input.
bool planInvokes(
  TransactionPlan plan,
  ContractArtifact artifact,
  String methodName,
) {
  if (plan.intent.commitments != artifact.commitments) return false;
  for (final input in plan.intent.inputs) {
    switch (input) {
      case MintInput():
        if (input.artifact.policy.root == artifact.policy.root &&
            input.methodName == methodName) {
          return true;
        }
      case SpendInput():
        for (final w in input.witnesses) {
          if (w.artifact.policy.root == artifact.policy.root &&
              w.methodName == methodName) {
            return true;
          }
        }
    }
  }
  return false;
}
