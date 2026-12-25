/// Lotus V2 version-7 transactions (P01): wire grammar, InputCore projection
/// and the Merkleized TxID/TxHash, matching the daemon's
/// `src/lotus_v2/transaction.cpp`, `output.cpp` and `signing.cpp`.
library;

import 'dart:typed_data';

import 'package:hex/hex.dart';

import 'bytes.dart';
import 'fees.dart' show maxMoney;
import 'hash.dart';
import 'node_hash_order.dart';

export 'fees.dart' show readInputBytes;

const int v2TxVersion = 7;
const int maxTransactionBytes = 33554432;
const int maxV2Inputs = 256;
const int maxV2Outputs = 256;
const int maxOutputBranches = 4;
const int maxOutputPaths = 6;
const int maxOutputBytes = 227;
const int maxScriptBytes = 10000;
const int maxBranchProofDepth = 64;
const int maxWitnessArguments = 65535;
const int maxArgumentBytes = 8192;

/// `sequence` value that disables relative locks.
const int sequenceFinal = 0xffffffff;

abstract final class V2OutputFlags {
  static const hasToken = 0x01;
  static const isBurn = 0x02;
  static const hasState = 0x04;
}

abstract final class V2InputFlags {
  static const spend = 1;
  static const coinbase = 2;
  static const mint = 3;
  static const expiredSpend = 4;

  /// A read input: names a coin the transaction reads without spending.
  static const read = 5;
}

Uint8List _copy(List<int> b) => Uint8List.fromList(b);

bool _equal(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

/// An output: `flags || value:u64 || token_id? || state_root? ||
/// Vec(h32 branch) || Vec(Vec(CS index))`.
class V2Output {
  final int flags;
  final BigInt value;
  final Uint8List? tokenId;
  final Uint8List? stateRoot;
  final List<Uint8List> branches;
  final List<List<int>> paths;

  V2Output({
    required this.flags,
    required this.value,
    List<int>? tokenId,
    List<int>? stateRoot,
    required List<List<int>> branches,
    required List<List<int>> paths,
  }) : tokenId = tokenId == null ? null : _copy(tokenId),
       stateRoot = stateRoot == null ? null : _copy(stateRoot),
       branches = branches.map(_copy).toList(growable: false),
       paths = paths
           .map((p) => List<int>.unmodifiable(p))
           .toList(growable: false) {
    _validate();
  }

  /// An ordinary native payment to one branch root: `flags=0,
  /// branches=[root], paths=[[0]]` (45 bytes).
  factory V2Output.payment(BigInt value, List<int> branchRoot) => V2Output(
    flags: 0,
    value: value,
    branches: [branchRoot],
    paths: const [
      [0],
    ],
  );

  /// A standard token output with an owner/custody branch and mandatory
  /// transfer-rules branch: `branches=[ownerBranch, transferRulesBranch]`,
  /// `paths=[[0, 1]]`, and optional `stateRoot` (sets [V2OutputFlags.hasState]).
  factory V2Output.token({
    required BigInt value,
    required List<int> tokenId,
    required List<int> ownerBranch,
    required List<int> transferRulesBranch,
    List<int>? stateRoot,
  }) => V2Output(
    flags:
        V2OutputFlags.hasToken |
        (stateRoot != null ? V2OutputFlags.hasState : 0),
    value: value,
    tokenId: tokenId,
    stateRoot: stateRoot,
    branches: [ownerBranch, transferRulesBranch],
    paths: const [
      [0, 1],
    ],
  );

  bool get isBurn => flags & V2OutputFlags.isBurn != 0;
  bool get hasToken => flags & V2OutputFlags.hasToken != 0;
  bool get hasState => flags & V2OutputFlags.hasState != 0;

  /// A spendable output without a token: plain XPI (including state-stamped ordinary coins).
  bool get isNativeCoin => !isBurn && !hasToken;

  void _validate() {
    if (flags & 0xf8 != 0 || (hasState && isBurn)) {
      throw const V2FormatException('output flags');
    }
    if (value.isNegative || value.bitLength > 64) {
      throw const V2FormatException('output value');
    }
    if (hasToken != (tokenId != null) ||
        (tokenId != null &&
            (tokenId!.length != 32 || tokenId!.every((b) => b == 0)))) {
      throw const V2FormatException('output token');
    }
    if (hasState != (stateRoot != null) ||
        (stateRoot != null &&
            (stateRoot!.length != 32 || stateRoot!.every((b) => b == 0)))) {
      throw const V2FormatException('output state');
    }
    if (branches.isEmpty || branches.length > maxOutputBranches) {
      throw const V2FormatException('output branches');
    }
    for (var i = 0; i < branches.length; i++) {
      if (branches[i].length != 32) {
        throw const V2FormatException('output branches');
      }
      for (var j = 0; j < i; j++) {
        if (_equal(branches[i], branches[j])) {
          throw const V2FormatException('duplicate branch');
        }
      }
    }
    if (isBurn
        ? paths.isNotEmpty
        : (paths.isEmpty || paths.length > maxOutputPaths)) {
      throw const V2FormatException('output paths');
    }
    List<int>? previous;
    for (final p in paths) {
      if (p.isEmpty || p.length > maxOutputBranches) {
        throw const V2FormatException('output path length');
      }
      for (var i = 0; i < p.length; i++) {
        if (p[i] < 0 ||
            p[i] >= branches.length ||
            (i > 0 && p[i] <= p[i - 1])) {
          throw const V2FormatException('output path index');
        }
      }
      if (previous != null && _comparePaths(previous, p) >= 0) {
        throw const V2FormatException('output path order');
      }
      previous = p;
    }
  }

  static int _comparePaths(List<int> a, List<int> b) {
    for (var i = 0; i < a.length && i < b.length; i++) {
      if (a[i] != b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  }

  void write(V2Writer w) {
    w
      ..u8(flags)
      ..u64(value);
    if (tokenId != null) w.raw(tokenId!);
    if (stateRoot != null) w.raw(stateRoot!);
    w.compactSize(branches.length);
    for (final b in branches) {
      w.raw(b);
    }
    w.compactSize(paths.length);
    for (final p in paths) {
      w.compactSize(p.length);
      for (final i in p) {
        w.compactSize(i);
      }
    }
  }

  Uint8List encode() => (V2Writer()..let(write)).toBytes();

  static V2Output read(V2Reader r) {
    final flags = r.u8();
    if (flags & 0xf8 != 0) throw const V2FormatException('output flags');
    final value = r.u64();
    final token = flags & V2OutputFlags.hasToken != 0 ? r.hash32() : null;
    final state = flags & V2OutputFlags.hasState != 0 ? r.hash32() : null;
    final nb = r.compactSize(maxOutputBranches);
    final branches = [for (var i = 0; i < nb; i++) r.hash32()];
    final np = r.compactSize(maxOutputPaths);
    final paths = <List<int>>[];
    for (var i = 0; i < np; i++) {
      final len = r.compactSize(maxOutputBranches);
      paths.add([
        for (var j = 0; j < len; j++) r.compactSize(maxOutputBranches - 1),
      ]);
    }
    return V2Output(
      flags: flags,
      value: value,
      tokenId: token,
      stateRoot: state,
      branches: branches,
      paths: paths,
    );
  }

  static V2Output decode(Uint8List bytes) {
    final r = V2Reader(bytes);
    final o = read(r);
    if (!r.isDone) throw const V2FormatException('trailing output bytes');
    return o;
  }
}

extension _Let on V2Writer {
  void let(void Function(V2Writer) f) => f(this);
}

/// `BranchWitness = Bytes(script) || Vec(h32 sibling) || Vec(Bytes(arg))`.
/// The script and siblings are core data; the arguments are not.
class V2Witness {
  final Uint8List script;
  final List<Uint8List> siblings;
  final List<Uint8List> arguments;

  V2Witness({
    required List<int> script,
    List<List<int>> siblings = const [],
    List<List<int>> arguments = const [],
  }) : script = _copy(script),
       siblings = siblings.map(_copy).toList(growable: false),
       arguments = arguments.map(_copy).toList();

  /// The branch leaf this witness reveals.
  Uint8List get leaf => leafFor(LotusCommitmentDomain.reset);

  Uint8List leafFor(LotusCommitmentDomain commitments) =>
      branchLeaf(script, commitments: commitments);

  void write(V2Writer w, {required bool core}) {
    if (script.length > maxScriptBytes) {
      throw const V2FormatException('script bytes');
    }
    if (siblings.length > maxBranchProofDepth) {
      throw const V2FormatException('proof depth');
    }
    w.bytes(script);
    w.compactSize(siblings.length);
    for (final s in siblings) {
      w.hash32(s);
    }
    if (core) return;
    if (arguments.length > maxWitnessArguments) {
      throw const V2FormatException('arguments');
    }
    w.compactSize(arguments.length);
    for (final a in arguments) {
      if (a.length > maxArgumentBytes) {
        throw const V2FormatException('argument bytes');
      }
      w.bytes(a);
    }
  }

  static V2Witness read(V2Reader r) {
    final script = r.bytes(maxScriptBytes);
    final ns = r.compactSize(maxBranchProofDepth);
    final siblings = [for (var i = 0; i < ns; i++) r.hash32()];
    final na = r.compactSize(maxWitnessArguments);
    final args = <Uint8List>[];
    for (var i = 0; i < na; i++) {
      args.add(r.bytes(maxArgumentBytes));
    }
    return V2Witness(script: script, siblings: siblings, arguments: args);
  }
}

/// An input. [prevTxid] is in wire (internal) byte order.
class V2Input {
  final Uint8List prevTxid;
  final int prevIndex;
  final int sequence;
  final int flags;
  final int pathIndex;
  final List<V2Witness> witnesses;

  /// Coinbase only: absent (null) or one 1..8192-byte element.
  final Uint8List? coinbaseData;

  V2Input._(
    List<int> prevTxid,
    this.prevIndex,
    this.sequence,
    this.flags,
    this.pathIndex,
    this.witnesses,
    List<int>? coinbaseData,
  ) : prevTxid = _copy(prevTxid),
      coinbaseData = coinbaseData == null ? null : _copy(coinbaseData) {
    if (this.prevTxid.length != 32) throw const V2FormatException('prev txid');
    if (prevIndex < 0 ||
        prevIndex > 0xffffffff ||
        sequence < 0 ||
        sequence > 0xffffffff) {
      throw const V2FormatException('input integers');
    }
    switch (flags) {
      case V2InputFlags.spend:
        if (pathIndex < 0 ||
            pathIndex >= maxOutputPaths ||
            witnesses.isEmpty ||
            witnesses.length > maxOutputBranches ||
            (sequence != sequenceFinal && sequence & ~0x40ffff != 0) ||
            this.coinbaseData != null) {
          throw const V2FormatException('spend authorization');
        }
      case V2InputFlags.coinbase:
        if (sequence != sequenceFinal ||
            pathIndex != 0 ||
            witnesses.isNotEmpty ||
            (this.coinbaseData != null &&
                (this.coinbaseData!.isEmpty ||
                    this.coinbaseData!.length > 8192))) {
          throw const V2FormatException('coinbase data');
        }
      case V2InputFlags.mint:
        if (this.prevTxid.every((b) => b == 0) ||
            prevIndex != 0 ||
            sequence != sequenceFinal ||
            pathIndex != 0 ||
            witnesses.length != 1 ||
            this.coinbaseData != null) {
          throw const V2FormatException('mint pseudo-outpoint');
        }
      case V2InputFlags.expiredSpend:
        if (sequence != sequenceFinal) {
          throw const V2FormatException('expired spend sequence');
        }
      default:
        throw const V2FormatException('input flags');
    }
  }

  /// A consuming input satisfying `paths[pathIndex]` of the spent coin with
  /// one witness per branch of that path.
  factory V2Input.spend({
    required List<int> prevTxid,
    required int prevIndex,
    int sequence = sequenceFinal,
    int pathIndex = 0,
    required List<V2Witness> witnesses,
  }) => V2Input._(
    prevTxid,
    prevIndex,
    sequence,
    V2InputFlags.spend,
    pathIndex,
    witnesses,
    null,
  );

  /// A mint input invoking a token mint tree (`flags=3`, `prevTxid=tokenId`,
  /// `prevIndex=0`, `sequence=0xffffffff`, single mint witness).
  factory V2Input.mint({
    required List<int> tokenId,
    required V2Witness witness,
  }) => V2Input._(tokenId, 0, sequenceFinal, V2InputFlags.mint, 0, [
    witness,
  ], null);

  bool get isCoinbase => flags == V2InputFlags.coinbase;
  bool get isMint => flags == V2InputFlags.mint;

  factory V2Input.expiredSpend({
    required List<int> prevTxid,
    required int prevIndex,
  }) => V2Input._(
    prevTxid,
    prevIndex,
    sequenceFinal,
    V2InputFlags.expiredSpend,
    0,
    const [],
    null,
  );

  void write(V2Writer w, {required bool core}) {
    w
      ..raw(prevTxid)
      ..u32(prevIndex)
      ..u32(sequence)
      ..u8(flags);
    switch (flags) {
      case V2InputFlags.spend:
        w
          ..compactSize(pathIndex)
          ..compactSize(witnesses.length);
        for (final x in witnesses) {
          x.write(w, core: core);
        }
      case V2InputFlags.coinbase:
        // CoinbaseData is core: it is not a witness argument vector.
        if (coinbaseData == null) {
          w.compactSize(0);
        } else {
          w
            ..compactSize(1)
            ..bytes(coinbaseData!);
        }
      case V2InputFlags.mint:
        witnesses.single.write(w, core: core);
    }
  }

  /// `InputCore(i)`: the input without its witness argument vectors.
  Uint8List encodeCore() {
    final w = V2Writer();
    write(w, core: true);
    return w.toBytes();
  }

  Uint8List encodeFull() {
    final w = V2Writer();
    write(w, core: false);
    return w.toBytes();
  }

  static V2Input read(V2Reader r) {
    final prev = r.hash32();
    final index = r.u32();
    final sequence = r.u32();
    final flags = r.u8();
    return _readBody(r, prev, index, sequence, flags);
  }

  static V2Input _readBody(
    V2Reader r,
    Uint8List prev,
    int index,
    int sequence,
    int flags,
  ) {
    switch (flags) {
      case V2InputFlags.spend:
        final path = r.compactSize(maxOutputPaths - 1);
        final n = r.compactSize(maxOutputBranches);
        final ws = [for (var i = 0; i < n; i++) V2Witness.read(r)];
        return V2Input._(prev, index, sequence, flags, path, ws, null);
      case V2InputFlags.coinbase:
        final count = r.compactSize(1);
        final data = count == 1 ? r.bytes(8192) : null;
        return V2Input._(prev, index, sequence, flags, 0, const [], data);
      case V2InputFlags.mint:
        return V2Input._(prev, index, sequence, flags, 0, [
          V2Witness.read(r),
        ], null);
      case V2InputFlags.expiredSpend:
        return V2Input._(prev, index, sequence, flags, 0, const [], null);
      default:
        throw const V2FormatException('input flags');
    }
  }
}

/// A read input (flags 05): a coin the transaction reads without spending.
/// Its 41 wire bytes, `txid || index:u32 || ffffffff || 05`, are also its
/// core. [txid] is in wire (internal) byte order.
class LotusReadInput {
  final Uint8List txid;
  final int index;

  LotusReadInput({required List<int> txid, required this.index})
    : txid = _copy(txid) {
    if (this.txid.length != 32) throw const V2FormatException('prev txid');
    if (index < 0 || index > 0xffffffff) {
      throw const V2FormatException('input integers');
    }
  }

  void write(V2Writer w) => w
    ..raw(txid)
    ..u32(index)
    ..u32(sequenceFinal)
    ..u8(V2InputFlags.read);

  /// The 41 wire bytes, which are also the read's `InputCore`.
  Uint8List encode() => (V2Writer()..let(write)).toBytes();

  @override
  bool operator ==(Object other) =>
      other is LotusReadInput &&
      other.index == index &&
      _equal(other.txid, txid);

  @override
  int get hashCode => Object.hash(index, Object.hashAll(txid));
}

/// One wire input: a [V2Input] or a [LotusReadInput].
sealed class _WireInput {}

final class _Consuming extends _WireInput {
  final V2Input input;
  _Consuming(this.input);
}

final class _Read extends _WireInput {
  final LotusReadInput read;
  _Read(this.read);
}

_WireInput _readWireInput(V2Reader r) {
  final prev = r.hash32();
  final index = r.u32();
  final sequence = r.u32();
  final flags = r.u8();
  if (flags != V2InputFlags.read) {
    return _Consuming(V2Input._readBody(r, prev, index, sequence, flags));
  }
  // Nothing follows the flags byte.
  if (sequence != sequenceFinal) {
    throw const V2FormatException('read input sequence');
  }
  return _Read(LotusReadInput(txid: prev, index: index));
}

class V2TxIdentities {
  final Uint8List txid;
  final Uint8List txhash;
  final Uint8List inputsRoot;
  final Uint8List fullInputsRoot;
  final Uint8List outputsRoot;
  final List<Uint8List> outputLeaves;

  /// `IndexedTreeRoot(InputCoreLeaf(read_k))`; null without reads.
  final Uint8List? readsRoot;
  V2TxIdentities(
    this.txid,
    this.txhash,
    this.inputsRoot,
    this.fullInputsRoot,
    this.outputsRoot,
    this.outputLeaves, {
    this.readsRoot,
  });

  /// Transaction ID in the default standalone hash text order (`reverse-native`).
  /// For a registered network's display ID use `V2Network.transactionIdHex`.
  String get txidRpcHex => txidToRpcHex(txid);

  /// Transaction hash in the default standalone hash text order (`reverse-native`).
  String get txhashRpcHex => txidToRpcHex(txhash);

  /// Transaction ID rendered in [order].
  String txidRpcHexFor(LotusNodeHashOrder order) => order.formatDigest(txid);

  /// Transaction hash rendered in [order].
  String txhashRpcHexFor(LotusNodeHashOrder order) =>
      order.formatDigest(txhash);
}

Uint8List inputCoreLeaf(
  List<int> encodedCore, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) => commitments.hash(V2Tag.inputCore, encodedCore);
Uint8List inputFullLeaf(
  List<int> encoded, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) => commitments.hash(V2Tag.inputFull, encoded);
Uint8List outputLeaf(
  List<int> encodedOutput, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) => commitments.hash(
  V2Tag.output,
  (V2Writer()..bytes(encodedOutput)).toBytes(),
);
Uint8List coinEntryLeaf(
  List<int> encodedCoin, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) => commitments.hash(
  V2Tag.coinEntry,
  (V2Writer()..bytes(encodedCoin)).toBytes(),
);

/// Format a 32-byte digest for standalone RPC and Chronik text routes.
String txidToRpcHex(
  List<int> wireOrder, {
  LotusNodeHashOrder order = lotusNodeHashOrder,
}) => order.formatDigest(wireOrder);

/// Decode standalone RPC or Chronik transaction ID text to 32 raw digest bytes.
Uint8List txidFromRpcHex(
  String rpcHex, {
  LotusNodeHashOrder order = lotusNodeHashOrder,
}) => order.parseDigest(rpcHex);

class V2Transaction {
  final BigInt lock;
  final List<V2Input> inputs;

  /// Read inputs, encoded after every input and counted in `input_count`.
  final List<LotusReadInput> reads;
  final List<V2Output> outputs;

  V2Transaction({
    BigInt? lock,
    required this.inputs,
    List<LotusReadInput> reads = const [],
    required this.outputs,
  }) : lock = lock ?? BigInt.zero,
       reads = List<LotusReadInput>.unmodifiable(reads) {
    _check(building: true);
  }

  /// A transaction as decoded from the wire. The node's decoder takes any
  /// u64 output amount; C16a's MoneyRange is a validation rule
  /// (CheckOutputAmount), so a decoded transaction keeps amounts above it
  /// and has its identities.
  V2Transaction._decoded({
    required this.lock,
    required this.inputs,
    required this.reads,
    required this.outputs,
  }) {
    _check(building: false);
  }

  void _check({required bool building}) {
    final kind = (lock & BigInt.from(255)).toInt();
    if (lock.isNegative ||
        lock.bitLength > 64 ||
        kind > 2 ||
        (kind == 0 && lock != BigInt.zero)) {
      throw const V2FormatException('transaction lock');
    }
    if (inputs.isEmpty ||
        inputs.length + reads.length > maxV2Inputs ||
        (building && outputs.isEmpty) ||
        outputs.length > maxV2Outputs) {
      throw const V2FormatException('transaction counts');
    }
    // A transaction built here keeps every output value, and the native
    // total, within MoneyRange.
    if (building) {
      var nativeTotal = BigInt.zero;
      for (final o in outputs) {
        if (o.value > maxMoney) throw const V2FormatException('output value');
        if (!o.hasToken) nativeTotal += o.value;
      }
      if (nativeTotal > maxMoney) {
        throw const V2FormatException('output total');
      }
    }
    final seen = <String>{};
    for (final i in inputs) {
      if (!seen.add('${HEX.encode(i.prevTxid)}:${i.prevIndex}')) {
        throw const V2FormatException('repeated outpoint');
      }
    }
    for (final r in reads) {
      if (!seen.add('${HEX.encode(r.txid)}:${r.index}')) {
        throw const V2FormatException('repeated outpoint');
      }
    }
    final coinbase = inputs.any((i) => i.isCoinbase);
    if (coinbase) {
      if (inputs.length != 1 ||
          reads.isNotEmpty ||
          lock != BigInt.zero ||
          outputs.isEmpty ||
          outputs.any((o) => o.hasToken || o.hasState)) {
        throw const V2FormatException('coinbase shape');
      }
    } else if (!inputs.any(
      (i) =>
          i.flags == V2InputFlags.spend || i.flags == V2InputFlags.expiredSpend,
    )) {
      throw const V2FormatException('ordinary input mix');
    }
  }

  bool get isCoinbase => inputs.single.isCoinbase;

  /// The 16-byte `TxHeaderCore`.
  Uint8List headerCore() =>
      (V2Writer()
            ..u32(v2TxVersion)
            ..u64(lock)
            ..u16(inputs.length + reads.length)
            ..u16(outputs.length))
          .toBytes();

  Uint8List encode() {
    final w = V2Writer()..raw(headerCore());
    for (final i in inputs) {
      i.write(w, core: false);
    }
    for (final r in reads) {
      r.write(w);
    }
    for (final o in outputs) {
      o.write(w);
    }
    _checkWireSize(w.length);
    return w.toBytes();
  }

  int get size => encode().length;

  static void _checkWireSize(int length) {
    if (length > maxTransactionBytes) {
      throw const V2FormatException('transaction size');
    }
  }

  static V2Transaction decode(Uint8List wire) {
    _checkWireSize(wire.length);
    final r = V2Reader(wire);
    if (r.u32() != v2TxVersion) {
      throw const V2FormatException('transaction version');
    }
    final lock = r.u64();
    final ni = r.u16();
    final no = r.u16();
    if (ni == 0 || ni > maxV2Inputs || no > maxV2Outputs) {
      throw const V2FormatException('transaction counts');
    }
    final inputs = <V2Input>[];
    final reads = <LotusReadInput>[];
    for (var i = 0; i < ni; i++) {
      switch (_readWireInput(r)) {
        case _Read(:final read):
          reads.add(read);
        case _Consuming(:final input):
          // Every read input follows every other input.
          if (reads.isNotEmpty) {
            throw const V2FormatException('read input order');
          }
          inputs.add(input);
      }
    }
    final outputs = [for (var i = 0; i < no; i++) V2Output.read(r)];
    if (!r.isDone) throw const V2FormatException('trailing transaction bytes');
    return V2Transaction._decoded(
      lock: lock,
      inputs: inputs,
      reads: List<LotusReadInput>.unmodifiable(reads),
      outputs: outputs,
    );
  }

  V2TxIdentities identities(
    List<int> chainId, {
    LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
  }) {
    if (chainId.length != 32) throw ArgumentError('ChainID must be 32 bytes');
    final header = headerCore();
    final readBytes = [for (final r in reads) r.encode()];
    final readLeaves = [
      for (final b in readBytes) inputCoreLeaf(b, commitments: commitments),
    ];
    final inputsRoot = indexedTreeRoot([
      for (final i in inputs)
        inputCoreLeaf(i.encodeCore(), commitments: commitments),
      ...readLeaves,
    ], commitments: commitments);
    final fullRoot = indexedTreeRoot([
      for (final i in inputs)
        inputFullLeaf(i.encodeFull(), commitments: commitments),
      for (final b in readBytes) inputFullLeaf(b, commitments: commitments),
    ], commitments: commitments);
    final leaves = [
      for (final o in outputs) outputLeaf(o.encode(), commitments: commitments),
    ];
    final outputsRoot = indexedTreeRoot(leaves, commitments: commitments);
    final txid = commitments.hash(V2Tag.txid, [
      ...chainId,
      ...header,
      ...inputsRoot,
      ...outputsRoot,
    ]);
    final txhash = commitments.hash(V2Tag.txhash, [
      ...chainId,
      ...header,
      ...fullRoot,
      ...outputsRoot,
    ]);
    return V2TxIdentities(
      txid,
      txhash,
      inputsRoot,
      fullRoot,
      outputsRoot,
      leaves,
      readsRoot: readLeaves.isEmpty
          ? null
          : indexedTreeRoot(readLeaves, commitments: commitments),
    );
  }
}
