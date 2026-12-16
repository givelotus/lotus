/// ABI parser, argument encoder, and multi-input transaction planner for
/// compiled `lotus/contract-artifact/2` artifacts.
///
/// Supports multi-branch `[owner, transfer_rules]` paths (`[[0, 1]]`),
/// token mint inputs (omitting the node-pushed `mintAmountParam`), stateful
/// token outputs (`hasState`), and multi-input atomic contract calls.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:hex/hex.dart';

import 'address.dart';
import 'bytes.dart';
import 'contract_artifact.dart' show ContractParamSigns;
import 'hash.dart';
import 'sighash.dart';
import 'transaction.dart';
import 'wallet.dart';

export 'contract_artifact.dart' show ContractParamSigns;

const String lotusContractArtifactSchema = 'lotus/contract-artifact/2';
const String lotusContractArtifactTarget = 'P01-P02-P03-candidate-2026-10-14';
const String lotusContractTreeRecipe = 'sorted-leaves-largest-power-split-v1';

final BigInt _minInt128 = -(BigInt.one << 127);
final BigInt _maxInt128 = (BigInt.one << 127) - BigInt.one;
final BigInt _two128 = BigInt.one << 128;
final BigInt _maxMoney = BigInt.one << 62;

final RegExp _namePattern = RegExp(r'^[A-Za-z_][A-Za-z_0-9]*$');
final RegExp _bytesBoundedPattern = RegExp(r'^Bytes\(([1-9][0-9]*)\)$');

const Set<String> _fixed32Types = {
  'PublicKey',
  'Bytes32',
  'TokenId',
  'TxId',
  'StateRoot',
  'ChainId',
  'SigHash',
  'BranchRoot',
  'MethodLeafHash',
  'ContractRootHash',
};

bool _isValidValueType(String type) {
  if (_fixed32Types.contains(type) ||
      type == 'Signature' ||
      type == 'Int' ||
      type == 'Amount' ||
      type == 'Bool') {
    return true;
  }
  final m = _bytesBoundedPattern.firstMatch(type);
  if (m != null) {
    final n = int.tryParse(m.group(1)!);
    return n != null && n > 0 && n <= maxArgumentBytes;
  }
  return false;
}

Uint8List _decodeHexExact(String hexStr, int byteLength, String label) {
  if (hexStr.length != byteLength * 2) {
    throw V2FormatException('$label must be $byteLength bytes');
  }
  try {
    return Uint8List.fromList(HEX.decode(hexStr));
  } on FormatException {
    throw V2FormatException('invalid hex for $label');
  }
}

Uint8List _decodeHexAny(String hexStr, String label) {
  if (hexStr.length.isOdd) {
    throw V2FormatException('odd-length hex for $label');
  }
  try {
    return Uint8List.fromList(HEX.decode(hexStr));
  } on FormatException {
    throw V2FormatException('invalid hex for $label');
  }
}

bool _bytesEqual(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

int _compareLittleEndian32(List<int> a, List<int> b) {
  for (var i = 31; i >= 0; i--) {
    if (a[i] != b[i]) return a[i] - b[i];
  }
  return 0;
}

Uint8List _largestPowerTreeRoot(List<Uint8List> sortedLeaves) {
  if (sortedLeaves.length == 1) return sortedLeaves.single;
  var k = 1;
  while (k * 2 < sortedLeaves.length) {
    k *= 2;
  }
  return branchNode(
    _largestPowerTreeRoot(sortedLeaves.sublist(0, k)),
    _largestPowerTreeRoot(sortedLeaves.sublist(k)),
  );
}

/// Encodes a signed 128-bit integer as 16 little-endian two's-complement bytes,
/// matching the Lotus VM and compiler runtime.
Uint8List encodeLotusInt128(BigInt value) {
  if (value < _minInt128 || value > _maxInt128) {
    throw ArgumentError.value(value, 'value', 'outside signed int128 range');
  }
  final unsigned = value.isNegative ? _two128 + value : value;
  final out = Uint8List(16);
  var v = unsigned;
  for (var i = 0; i < 16; i++) {
    out[i] = (v & BigInt.from(0xff)).toInt();
    v >>= 8;
  }
  return out;
}

/// Encodes a typed ABI argument into raw witness argument bytes.
///
/// Accepts:
/// - `Int` / `Amount`: `BigInt` or `int`
/// - `Bool`: `bool`
/// - 32-byte types (`PublicKey`, `Bytes32`, `TokenId`, `TxId`, `StateRoot`,
///   `ChainId`, `SigHash`, `BranchRoot`, `MethodLeafHash`, `ContractRootHash`):
///   `Uint8List` / `List<int>` of length 32, or 64-char hex `String`
/// - `Bytes(N)`: `Uint8List` / `List<int>` or hex `String` of length <= N
/// - `Signature`: 64-byte (full) or 65-byte (mode 1/2) `Uint8List` / `List<int>`
Uint8List encodeLotusArg(String type, Object? value) {
  if (type == 'Int' || type == 'Amount') {
    if (value is BigInt) return encodeLotusInt128(value);
    if (value is int) return encodeLotusInt128(BigInt.from(value));
    throw ArgumentError('$type requires BigInt or int');
  }
  if (type == 'Bool') {
    if (value is! bool) throw ArgumentError('Bool requires bool');
    return encodeLotusInt128(value ? BigInt.one : BigInt.zero);
  }
  if (type == 'Signature') {
    final raw = value is String
        ? _decodeHexAny(value, 'Signature')
        : (value is List<int> ? Uint8List.fromList(value) : null);
    if (raw == null ||
        (raw.length != 64 &&
            !(raw.length == 65 && (raw[64] == 1 || raw[64] == 2)))) {
      throw ArgumentError('Signature must be 64 bytes (or 65 with mode 1/2)');
    }
    return raw;
  }
  if (_fixed32Types.contains(type)) {
    if (value is String) return _decodeHexExact(value, 32, type);
    if (value is List<int> && value.length == 32) {
      return Uint8List.fromList(value);
    }
    throw ArgumentError('$type requires 32 bytes');
  }
  final bounded = _bytesBoundedPattern.firstMatch(type);
  if (bounded != null) {
    final maxLen = int.parse(bounded.group(1)!);
    final raw = value is String
        ? _decodeHexAny(value, type)
        : (value is List<int> ? Uint8List.fromList(value) : null);
    if (raw == null || raw.length > maxLen || raw.length > maxArgumentBytes) {
      throw ArgumentError('$type requires at most $maxLen bytes');
    }
    return raw;
  }
  throw ArgumentError('unsupported ABI type: $type');
}

/// A named typed parameter in a contract constructor or method ABI.
class LotusContractParam {
  final String name;
  final String type;
  final String? encoding;
  final ContractParamSigns? signs;

  const LotusContractParam({
    required this.name,
    required this.type,
    this.encoding,
    this.signs,
  });

  factory LotusContractParam.fromJson(Map<String, dynamic> json) {
    final name = json['name'];
    final type = json['type'];
    if (name is! String || !_namePattern.hasMatch(name)) {
      throw const V2FormatException('invalid ABI parameter name');
    }
    if (type is! String || !_isValidValueType(type)) {
      throw V2FormatException('invalid ABI parameter type: $type');
    }
    final rawEncoding = json['encoding'];
    if (rawEncoding != null &&
        (rawEncoding is! String || rawEncoding.isEmpty)) {
      throw const V2FormatException('invalid ABI parameter encoding');
    }
    final rawSigns = json['signs'];
    ContractParamSigns? signs;
    if (rawSigns != null) {
      if (rawSigns is! Map) {
        throw const V2FormatException('invalid ABI parameter signs');
      }
      try {
        signs = ContractParamSigns.fromJson(
          Map<String, dynamic>.from(rawSigns),
        );
      } on ArgumentError catch (e) {
        throw V2FormatException(
          e.message?.toString() ?? 'invalid ABI parameter signs',
        );
      }
    }
    return LotusContractParam(
      name: name,
      type: type,
      encoding: rawEncoding as String?,
      signs: signs,
    );
  }

  Map<String, dynamic> toJson() => {
    'name': name,
    'type': type,
    if (encoding != null) 'encoding': encoding,
    if (signs != null) 'signs': signs!.toJson(),
  };
}

/// A constructor binding recorded in a `lotus/contract-artifact/2` artifact.
class LotusContractBinding {
  final String name;
  final String type;
  final Object value;

  const LotusContractBinding({
    required this.name,
    required this.type,
    required this.value,
  });

  factory LotusContractBinding.fromJson(Map<String, dynamic> json) {
    final name = json['name'];
    final type = json['type'];
    final value = json['value'];
    if (name is! String || !_namePattern.hasMatch(name)) {
      throw const V2FormatException('invalid ABI binding name');
    }
    if (type is! String || !_isValidValueType(type)) {
      throw V2FormatException('invalid ABI binding type: $type');
    }
    if (value is! String && value is! bool) {
      throw const V2FormatException('invalid ABI binding value');
    }
    return LotusContractBinding(name: name, type: type, value: value);
  }
}

/// A single compiled method leaf in a `lotus/contract-artifact/2` MAST tree.
class LotusContractMethod {
  final String name;
  final String invocation; // 'spend' | 'mint'
  final String? mintAmountParam;
  final List<LotusContractParam> args;
  final Uint8List script;
  final Uint8List leaf;
  final List<Uint8List> proof;
  final Uint8List root;

  LotusContractMethod({
    required this.name,
    required this.invocation,
    this.mintAmountParam,
    required List<LotusContractParam> args,
    required List<int> script,
    required List<int> leaf,
    required List<List<int>> proof,
    required List<int> root,
  }) : args = List.unmodifiable(args),
       script = Uint8List.fromList(script),
       leaf = Uint8List.fromList(leaf),
       proof = List.unmodifiable(proof.map(Uint8List.fromList)),
       root = Uint8List.fromList(root);

  bool get isMint => invocation == 'mint';
  String get leafHex => HEX.encode(leaf);
  String get rootHex => HEX.encode(root);

  factory LotusContractMethod.fromJson(
    Map<String, dynamic> json, {
    required String artifactKind,
  }) {
    final name = json['name'];
    if (name is! String || !_namePattern.hasMatch(name)) {
      throw const V2FormatException('invalid method name');
    }
    final rawInv = json['invocation'];
    final invocation = rawInv is String
        ? rawInv
        : (artifactKind == 'token' ? 'mint' : 'spend');
    if (invocation != 'spend' && invocation != 'mint') {
      throw const V2FormatException('invalid method invocation');
    }
    final mintAmountParam = json['mintAmountParam'];
    if (artifactKind == 'token') {
      if (invocation != 'mint' ||
          mintAmountParam is! String ||
          !_namePattern.hasMatch(mintAmountParam)) {
        throw const V2FormatException('token method requires mintAmountParam');
      }
    } else if (invocation == 'mint' || mintAmountParam != null) {
      throw const V2FormatException('spend contract cannot declare mint');
    }

    final rawArgs = json['args'];
    if (rawArgs is! List) throw const V2FormatException('invalid method args');
    final args = [
      for (final a in rawArgs)
        LotusContractParam.fromJson(Map<String, dynamic>.from(a as Map)),
    ];
    final argNames = <String>{};
    for (final a in args) {
      if (!argNames.add(a.name)) {
        throw const V2FormatException('duplicate method argument name');
      }
      if (mintAmountParam != null && a.name == mintAmountParam) {
        throw const V2FormatException('mintAmountParam must not be in args');
      }
    }

    final scriptHex = json['scriptHex'];
    if (scriptHex is! String || scriptHex.isEmpty) {
      throw const V2FormatException('missing method scriptHex');
    }
    final script = _decodeHexAny(scriptHex, 'scriptHex');
    if (script.isEmpty || script.length > maxScriptBytes) {
      throw const V2FormatException('method script length');
    }

    final leafHex = json['leaf'];
    final rootHex = json['root'];
    final rawProof = json['proof'];
    if (leafHex is! String || rootHex is! String || rawProof is! List) {
      throw const V2FormatException('missing method leaf/proof/root');
    }
    final leaf = _decodeHexExact(leafHex, 32, 'leaf');
    final root = _decodeHexExact(rootHex, 32, 'root');
    if (rawProof.length > maxBranchProofDepth) {
      throw const V2FormatException('method proof depth');
    }
    final proof = [
      for (final s in rawProof) _decodeHexExact(s as String, 32, 'proof'),
    ];

    final computedLeaf = branchLeaf(script);
    if (!_bytesEqual(computedLeaf, leaf)) {
      throw const V2FormatException('method leaf mismatch');
    }
    final computedRoot = branchProofRoot(leaf, proof);
    if (!_bytesEqual(computedRoot, root)) {
      throw const V2FormatException('method proof root mismatch');
    }

    return LotusContractMethod(
      name: name,
      invocation: invocation,
      mintAmountParam: mintAmountParam as String?,
      args: args,
      script: script,
      leaf: leaf,
      proof: proof,
      root: root,
    );
  }
}

/// Parsed and cryptographically verified `lotus/contract-artifact/2` ABI.
class LotusContractArtifact {
  final String contract;
  final String kind; // 'contract' | 'token'
  final List<LotusContractParam> constructorParams;
  final List<LotusContractBinding> bindings;
  final List<LotusContractMethod> methods;
  final Uint8List root;

  LotusContractArtifact._({
    required this.contract,
    required this.kind,
    required List<LotusContractParam> constructorParams,
    required List<LotusContractBinding> bindings,
    required List<LotusContractMethod> methods,
    required List<int> root,
  }) : constructorParams = List.unmodifiable(constructorParams),
       bindings = List.unmodifiable(bindings),
       methods = List.unmodifiable(methods),
       root = Uint8List.fromList(root);

  bool get isToken => kind == 'token';
  String get rootHex => HEX.encode(root);

  LotusContractMethod method(String name) {
    for (final m in methods) {
      if (m.name == name) return m;
    }
    throw ArgumentError('unknown method "$name" on contract "$contract"');
  }

  /// Parses a `lotus/contract-artifact/2` JSON string.
  factory LotusContractArtifact.fromJsonString(String source) {
    final decoded = jsonDecode(source);
    if (decoded is! Map<String, dynamic>) {
      throw const V2FormatException('artifact JSON must be an object');
    }
    return LotusContractArtifact.fromJson(decoded);
  }

  /// Parses and verifies a `lotus/contract-artifact/2` JSON map.
  factory LotusContractArtifact.fromJson(Map<String, dynamic> json) {
    if (json['schema'] != lotusContractArtifactSchema) {
      throw V2FormatException('unsupported artifact schema: ${json['schema']}');
    }
    if (json['target'] != lotusContractArtifactTarget) {
      throw V2FormatException('unsupported artifact target: ${json['target']}');
    }
    final contract = json['contract'];
    if (contract is! String || !_namePattern.hasMatch(contract)) {
      throw const V2FormatException('invalid contract name');
    }
    final rawKind = json['kind'];
    final kind = rawKind is String ? rawKind : 'contract';
    if (kind != 'contract' && kind != 'token') {
      throw V2FormatException('unsupported artifact kind: $kind');
    }

    final policy = json['policy'];
    if (policy is! Map) throw const V2FormatException('missing policy');
    if (policy['treeRecipe'] != lotusContractTreeRecipe) {
      throw const V2FormatException('unsupported treeRecipe');
    }
    final rootHex = policy['root'];
    final branches = policy['branches'];
    final paths = policy['paths'];
    if (rootHex is! String ||
        branches is! List ||
        branches.length != 1 ||
        branches.single != rootHex ||
        paths is! List ||
        paths.length != 1 ||
        paths.single is! List ||
        (paths.single as List).length != 1 ||
        (paths.single as List).single != 0) {
      throw const V2FormatException('unsupported artifact policy shape');
    }
    final root = _decodeHexExact(rootHex, 32, 'policy.root');

    final rawCtor = json['constructor'];
    final rawBindings = json['bindings'];
    if (rawCtor is! List ||
        rawBindings is! List ||
        rawCtor.length != rawBindings.length) {
      throw const V2FormatException('constructor/bindings mismatch');
    }
    final ctorParams = [
      for (final c in rawCtor)
        LotusContractParam.fromJson(Map<String, dynamic>.from(c as Map)),
    ];
    final bindings = [
      for (final b in rawBindings)
        LotusContractBinding.fromJson(Map<String, dynamic>.from(b as Map)),
    ];
    for (var i = 0; i < ctorParams.length; i++) {
      if (ctorParams[i].name != bindings[i].name ||
          ctorParams[i].type != bindings[i].type) {
        throw const V2FormatException('constructor/binding entry mismatch');
      }
    }

    final rawMethods = json['methods'];
    if (rawMethods is! List || rawMethods.isEmpty || rawMethods.length > 16) {
      throw const V2FormatException('invalid methods list');
    }
    final methods = <LotusContractMethod>[];
    final seenNames = <String>{};
    final leaves = <Uint8List>[];
    for (final rawM in rawMethods) {
      final m = LotusContractMethod.fromJson(
        Map<String, dynamic>.from(rawM as Map),
        artifactKind: kind,
      );
      if (!seenNames.add(m.name)) {
        throw const V2FormatException('duplicate method name');
      }
      if (!_bytesEqual(m.root, root)) {
        throw const V2FormatException('method root != policy.root');
      }
      methods.add(m);
      leaves.add(m.leaf);
    }

    leaves.sort(_compareLittleEndian32);
    for (var i = 1; i < leaves.length; i++) {
      if (_bytesEqual(leaves[i - 1], leaves[i])) {
        throw const V2FormatException('duplicate method leaf');
      }
    }
    if (!_bytesEqual(_largestPowerTreeRoot(leaves), root)) {
      throw const V2FormatException('method MAST tree root mismatch');
    }

    return LotusContractArtifact._(
      contract: contract,
      kind: kind,
      constructorParams: ctorParams,
      bindings: bindings,
      methods: methods,
      root: root,
    );
  }
}

/// Placeholder for a `Signature` argument in a contract witness call.
/// [LotusSignatureSlot.abstain] leaves the slot empty, which the plain
/// signature forms read as false.
class LotusSignatureSlot {
  final V2SigMode mode;
  final bool abstain;
  final Uint8List? expectedPublicKey;

  const LotusSignatureSlot({
    this.mode = V2SigMode.full,
    this.abstain = false,
    this.expectedPublicKey,
  });

  const LotusSignatureSlot.full({Uint8List? publicKey})
    : mode = V2SigMode.full,
      abstain = false,
      expectedPublicKey = publicKey;

  const LotusSignatureSlot.ownInputAllOutputs({Uint8List? publicKey})
    : mode = V2SigMode.ownInputAllOutputs,
      abstain = false,
      expectedPublicKey = publicKey;

  const LotusSignatureSlot.ownInputOneOutput({Uint8List? publicKey})
    : mode = V2SigMode.ownInputOneOutput,
      abstain = false,
      expectedPublicKey = publicKey;

  const LotusSignatureSlot.abstain()
    : mode = V2SigMode.full,
      abstain = true,
      expectedPublicKey = null;
}

/// One branch witness specification inside a spend input.
sealed class LotusWitnessSpec {
  const LotusWitnessSpec();
}

/// Standard type-1 keyhash wallet branch (`7a ba 20 <keyhash> 92 bb`),
/// satisfying `[signature, xOnlyPublicKey]`.
class KeyHashWitnessSpec extends LotusWitnessSpec {
  final Uint8List xOnlyPublicKey;
  final V2SigMode mode;

  KeyHashWitnessSpec({
    required List<int> xOnlyPublicKey,
    this.mode = V2SigMode.full,
  }) : xOnlyPublicKey = Uint8List.fromList(xOnlyPublicKey) {
    if (this.xOnlyPublicKey.length != 32) {
      throw ArgumentError('xOnlyPublicKey must be 32 bytes');
    }
  }

  factory KeyHashWitnessSpec.forKey(
    V2KeyPair key, {
    V2SigMode mode = V2SigMode.full,
  }) => KeyHashWitnessSpec(xOnlyPublicKey: key.xOnlyPublicKey, mode: mode);
}

/// ABI-driven contract method branch witness.
class ContractWitnessSpec extends LotusWitnessSpec {
  final LotusContractArtifact artifact;
  final String methodName;
  final Map<String, Object?> args;

  const ContractWitnessSpec({
    required this.artifact,
    required this.methodName,
    this.args = const {},
  });
}

/// An input specification for [prepareContractTransaction].
sealed class LotusTxInputSpec {
  const LotusTxInputSpec();
}

/// A spend input satisfying `coin.paths[pathIndex]` with one [LotusWitnessSpec]
/// per branch index in that path (e.g. `[owner, transfer_rules]` for `[[0, 1]]`).
class ContractSpendInput extends LotusTxInputSpec {
  final Uint8List prevTxid;
  final int prevIndex;
  final int sequence;
  final V2Output coin;
  final int pathIndex;
  final List<LotusWitnessSpec> witnesses;

  ContractSpendInput({
    required List<int> prevTxid,
    required this.prevIndex,
    this.sequence = sequenceFinal,
    required this.coin,
    this.pathIndex = 0,
    required List<LotusWitnessSpec> witnesses,
  }) : prevTxid = Uint8List.fromList(prevTxid),
       witnesses = List.unmodifiable(witnesses);
}

/// A mint input invoking a `kind == 'token'` artifact method.
///
/// The method's `mintAmountParam` is node-pushed from the checked positive net
/// token delta and must NOT be passed in [args].
class ContractMintInput extends LotusTxInputSpec {
  final LotusContractArtifact artifact;
  final String methodName;
  final Map<String, Object?> args;

  const ContractMintInput({
    required this.artifact,
    required this.methodName,
    this.args = const {},
  });
}

/// A single signature request produced by [prepareContractTransaction].
class LotusSignatureRequest {
  final String key;
  final int inputIndex;
  final int witnessIndex;
  final int argumentIndex;
  final String argumentName;
  final V2SigMode mode;
  final Uint8List digest;
  final Uint8List leaf;
  final Uint8List? tokenId;
  final BigInt? positiveDelta;
  final Uint8List? expectedPublicKey;

  const LotusSignatureRequest({
    required this.key,
    required this.inputIndex,
    required this.witnessIndex,
    required this.argumentIndex,
    required this.argumentName,
    required this.mode,
    required this.digest,
    required this.leaf,
    this.tokenId,
    this.positiveDelta,
    this.expectedPublicKey,
  });

  String get digestHex => HEX.encode(digest);
}

/// An unsigned, validated contract transaction plan ready for signing.
class LotusContractCallPlan {
  final Uint8List chainId;
  final V2Transaction unsignedTx;
  final Uint8List txid;
  final List<V2Output?> resolvedCoins;
  final Map<String, BigInt> tokenDeltas;
  final List<LotusSignatureRequest> requests;

  LotusContractCallPlan._({
    required this.chainId,
    required this.unsignedTx,
    required this.txid,
    required this.resolvedCoins,
    required this.tokenDeltas,
    required this.requests,
  });

  String get txidHex => HEX.encode(txid);
}

/// A finalized, signed contract transaction with verified TxID/TxHash and wire bytes.
class LotusFinalizedContractTx {
  final V2Transaction tx;
  final Uint8List wire;
  final V2TxIdentities identities;

  const LotusFinalizedContractTx({
    required this.tx,
    required this.wire,
    required this.identities,
  });

  Uint8List get txid => identities.txid;
  Uint8List get txhash => identities.txhash;
  String get txidHex => HEX.encode(identities.txid);
  String get txhashHex => HEX.encode(identities.txhash);
}

class _PendingSlot {
  final int inputIndex;
  final int witnessIndex;
  final int argumentIndex;
  final String argumentName;
  final V2SigMode mode;
  final Uint8List leaf;
  final Uint8List? tokenId;
  final Uint8List? expectedPublicKey;

  const _PendingSlot({
    required this.inputIndex,
    required this.witnessIndex,
    required this.argumentIndex,
    required this.argumentName,
    required this.mode,
    required this.leaf,
    this.tokenId,
    this.expectedPublicKey,
  });
}

/// Validates all artifacts, branch proofs, paths, token conservation/mints,
/// and prepares P01 signature requests for a multi-input contract transaction.
LotusContractCallPlan prepareContractTransaction({
  required List<int> chainId,
  required List<LotusTxInputSpec> inputs,
  List<LotusReadInput> reads = const [],
  required List<V2Output> outputs,
  BigInt? lock,
}) {
  if (chainId.length != 32) {
    throw ArgumentError('chainId must be 32 bytes');
  }
  if (inputs.isEmpty || inputs.length + reads.length > maxV2Inputs) {
    throw const V2FormatException('input count out of range');
  }
  if (outputs.length > maxV2Outputs) {
    throw const V2FormatException('output count out of range');
  }

  final chainIdBytes = Uint8List.fromList(chainId);
  final tokenIn = <String, BigInt>{};
  final tokenOut = <String, BigInt>{};
  final mintTokens = <String>{};

  for (final out in outputs) {
    if (out.value > _maxMoney) {
      throw const V2FormatException('output value exceeds MAX_MONEY');
    }
    if (out.hasToken) {
      final tid = HEX.encode(out.tokenId!);
      tokenOut[tid] = (tokenOut[tid] ?? BigInt.zero) + out.value;
    }
  }

  final txInputs = <V2Input>[];
  final resolvedCoins = <V2Output?>[];
  final pendingSlots = <_PendingSlot>[];

  for (var inputIndex = 0; inputIndex < inputs.length; inputIndex++) {
    final spec = inputs[inputIndex];
    switch (spec) {
      case ContractSpendInput():
        final coin = spec.coin;
        if (coin.isBurn) {
          throw ArgumentError('input $inputIndex cannot spend a burn output');
        }
        if (coin.value > _maxMoney) {
          throw const V2FormatException('coin value exceeds MAX_MONEY');
        }
        if (spec.pathIndex < 0 || spec.pathIndex >= coin.paths.length) {
          throw ArgumentError('input $inputIndex pathIndex out of range');
        }
        final path = coin.paths[spec.pathIndex];
        if (spec.witnesses.length != path.length) {
          throw ArgumentError(
            'input $inputIndex expects ${path.length} witnesses for path $path, '
            'got ${spec.witnesses.length}',
          );
        }
        if (coin.hasToken) {
          final tid = HEX.encode(coin.tokenId!);
          tokenIn[tid] = (tokenIn[tid] ?? BigInt.zero) + coin.value;
        }

        final witnesses = <V2Witness>[];
        for (var wIdx = 0; wIdx < spec.witnesses.length; wIdx++) {
          final branchIndex = path[wIdx];
          final expectedBranchRoot = coin.branches[branchIndex];
          final wSpec = spec.witnesses[wIdx];

          switch (wSpec) {
            case KeyHashWitnessSpec():
              final kh = nativeKeyHash(wSpec.xOnlyPublicKey);
              final script = keyHashProgram(kh);
              final leaf = branchLeaf(script);
              if (!_bytesEqual(leaf, expectedBranchRoot)) {
                throw ArgumentError(
                  'input $inputIndex witness $wIdx keyhash branch root mismatch',
                );
              }
              witnesses.add(
                V2Witness(
                  script: script,
                  arguments: [Uint8List(0), wSpec.xOnlyPublicKey],
                ),
              );
              pendingSlots.add(
                _PendingSlot(
                  inputIndex: inputIndex,
                  witnessIndex: wIdx,
                  argumentIndex: 0,
                  argumentName: 'signature',
                  mode: wSpec.mode,
                  leaf: leaf,
                  expectedPublicKey: wSpec.xOnlyPublicKey,
                ),
              );
            case ContractWitnessSpec():
              if (wSpec.artifact.isToken) {
                throw ArgumentError(
                  'input $inputIndex witness $wIdx: token artifact cannot be used in spend input',
                );
              }
              final m = wSpec.artifact.method(wSpec.methodName);
              if (m.isMint) {
                throw ArgumentError(
                  'input $inputIndex witness $wIdx: mint method cannot be used in spend input',
                );
              }
              if (!_bytesEqual(m.root, expectedBranchRoot)) {
                throw ArgumentError(
                  'input $inputIndex witness $wIdx: artifact root does not match '
                  'coin.branches[$branchIndex]',
                );
              }
              final encoded = _encodeMethodArgs(
                m: m,
                args: wSpec.args,
                inputIndex: inputIndex,
                witnessIndex: wIdx,
                isMint: false,
                tokenId: null,
                pendingSlots: pendingSlots,
                expectedPublicKeyFromBindings: _singlePublicKeyBinding(
                  wSpec.artifact,
                ),
              );
              witnesses.add(
                V2Witness(
                  script: m.script,
                  siblings: m.proof,
                  arguments: encoded,
                ),
              );
          }
        }

        txInputs.add(
          V2Input.spend(
            prevTxid: spec.prevTxid,
            prevIndex: spec.prevIndex,
            sequence: spec.sequence,
            pathIndex: spec.pathIndex,
            witnesses: witnesses,
          ),
        );
        resolvedCoins.add(coin);

      case ContractMintInput():
        if (!spec.artifact.isToken) {
          throw ArgumentError(
            'input $inputIndex: mint input requires a token artifact',
          );
        }
        final m = spec.artifact.method(spec.methodName);
        if (!m.isMint) {
          throw ArgumentError(
            'input $inputIndex: method "${spec.methodName}" is not a mint method',
          );
        }
        final tokenId = spec.artifact.root;
        final tokenIdHex = HEX.encode(tokenId);
        if (!mintTokens.add(tokenIdHex)) {
          throw ArgumentError('duplicate mint input for token $tokenIdHex');
        }
        final encoded = _encodeMethodArgs(
          m: m,
          args: spec.args,
          inputIndex: inputIndex,
          witnessIndex: 0,
          isMint: true,
          tokenId: tokenId,
          pendingSlots: pendingSlots,
          expectedPublicKeyFromBindings: _singlePublicKeyBinding(spec.artifact),
        );
        txInputs.add(
          V2Input.mint(
            tokenId: tokenId,
            witness: V2Witness(
              script: m.script,
              siblings: m.proof,
              arguments: encoded,
            ),
          ),
        );
        resolvedCoins.add(null);
    }
  }

  // Compute and validate checked per-token deltas.
  final allTokenIds = <String>{
    ...tokenIn.keys,
    ...tokenOut.keys,
    ...mintTokens,
  };
  final tokenDeltas = <String, BigInt>{};
  for (final tid in allTokenIds) {
    final inSum = tokenIn[tid] ?? BigInt.zero;
    final outSum = tokenOut[tid] ?? BigInt.zero;
    final delta = outSum - inSum;
    if (mintTokens.contains(tid)) {
      if (delta <= BigInt.zero) {
        throw ArgumentError('mint for token $tid requires positive net delta');
      }
      if (delta > _maxMoney) {
        throw const V2FormatException('mint delta exceeds MAX_MONEY');
      }
      tokenDeltas[tid] = delta;
    } else if (delta > BigInt.zero) {
      throw ArgumentError(
        'outputs exceed inputs for non-minted token $tid by $delta',
      );
    }
  }

  final unsignedTx = V2Transaction(
    lock: lock,
    inputs: txInputs,
    reads: reads,
    outputs: outputs,
  );
  final txid = unsignedTx.identities(chainIdBytes).txid;

  final requests = <LotusSignatureRequest>[];
  for (final slot in pendingSlots) {
    final tidHex = slot.tokenId == null ? null : HEX.encode(slot.tokenId!);
    final positiveDelta = tidHex == null ? null : tokenDeltas[tidHex];
    final digest = v2SignatureMessage(
      tx: unsignedTx,
      chainId: chainIdBytes,
      coins: resolvedCoins,
      inputIndex: slot.inputIndex,
      witnessIndex: slot.witnessIndex,
      mode: slot.mode,
      positiveDelta: positiveDelta,
    );
    requests.add(
      LotusSignatureRequest(
        key: '${slot.inputIndex}:${slot.witnessIndex}:${slot.argumentName}',
        inputIndex: slot.inputIndex,
        witnessIndex: slot.witnessIndex,
        argumentIndex: slot.argumentIndex,
        argumentName: slot.argumentName,
        mode: slot.mode,
        digest: digest,
        leaf: slot.leaf,
        tokenId: slot.tokenId,
        positiveDelta: positiveDelta,
        expectedPublicKey: slot.expectedPublicKey,
      ),
    );
  }

  return LotusContractCallPlan._(
    chainId: chainIdBytes,
    unsignedTx: unsignedTx,
    txid: txid,
    resolvedCoins: List.unmodifiable(resolvedCoins),
    tokenDeltas: Map.unmodifiable(tokenDeltas),
    requests: List.unmodifiable(requests),
  );
}

Uint8List? _singlePublicKeyBinding(LotusContractArtifact artifact) {
  final pks = [
    for (final b in artifact.bindings)
      if (b.type == 'PublicKey' && b.value is String) b.value as String,
  ];
  if (pks.length != 1) return null;
  return _decodeHexExact(pks.single, 32, 'PublicKey');
}

List<Uint8List> _encodeMethodArgs({
  required LotusContractMethod m,
  required Map<String, Object?> args,
  required int inputIndex,
  required int witnessIndex,
  required bool isMint,
  required Uint8List? tokenId,
  required List<_PendingSlot> pendingSlots,
  required Uint8List? expectedPublicKeyFromBindings,
}) {
  final expectedNames = {for (final a in m.args) a.name};
  final providedNames = args.keys.toSet();
  if (providedNames.length != expectedNames.length ||
      !providedNames.containsAll(expectedNames)) {
    throw ArgumentError(
      'method "${m.name}" expects args $expectedNames, got $providedNames',
    );
  }
  final encoded = <Uint8List>[];
  for (var argIdx = 0; argIdx < m.args.length; argIdx++) {
    final param = m.args[argIdx];
    final val = args[param.name];
    if (param.type == 'Signature') {
      if (val == null || val is LotusSignatureSlot) {
        final slot = val is LotusSignatureSlot
            ? val
            : const LotusSignatureSlot.full();
        if (slot.abstain) {
          // An empty signature: the plain forms push false, VERIFY forms fail.
          encoded.add(Uint8List(0));
          continue;
        }
        if (isMint && slot.mode != V2SigMode.full) {
          throw ArgumentError('mint inputs only support V2SigMode.full');
        }
        encoded.add(Uint8List(0));
        pendingSlots.add(
          _PendingSlot(
            inputIndex: inputIndex,
            witnessIndex: witnessIndex,
            argumentIndex: argIdx,
            argumentName: param.name,
            mode: slot.mode,
            leaf: m.leaf,
            tokenId: tokenId,
            expectedPublicKey:
                slot.expectedPublicKey ?? expectedPublicKeyFromBindings,
          ),
        );
      } else {
        encoded.add(encodeLotusArg('Signature', val));
      }
    } else {
      encoded.add(encodeLotusArg(param.type, val));
    }
  }
  return encoded;
}

/// Attaches 64-byte BIP340 signatures (keyed by [LotusSignatureRequest.key])
/// to [plan] and returns the finalized transaction.
///
/// For modes 1 and 2, the mode byte is appended automatically if a 64-byte raw
/// signature is supplied.
LotusFinalizedContractTx finalizeContractTransaction(
  LotusContractCallPlan plan,
  Map<String, List<int>> signatures,
) {
  final byKey = <String, LotusSignatureRequest>{
    for (final r in plan.requests) r.key: r,
  };
  for (final k in signatures.keys) {
    if (!byKey.containsKey(k)) {
      throw ArgumentError('unexpected signature for unknown request key "$k"');
    }
  }

  // Deep-copy inputs and witnesses so plan stays immutable.
  final clonedInputs = <V2Input>[];
  for (final inp in plan.unsignedTx.inputs) {
    final clonedWitnesses = [
      for (final w in inp.witnesses)
        V2Witness(
          script: w.script,
          siblings: w.siblings,
          arguments: [for (final a in w.arguments) Uint8List.fromList(a)],
        ),
    ];
    if (inp.isMint) {
      clonedInputs.add(
        V2Input.mint(tokenId: inp.prevTxid, witness: clonedWitnesses.single),
      );
    } else {
      clonedInputs.add(
        V2Input.spend(
          prevTxid: inp.prevTxid,
          prevIndex: inp.prevIndex,
          sequence: inp.sequence,
          pathIndex: inp.pathIndex,
          witnesses: clonedWitnesses,
        ),
      );
    }
  }

  for (final req in plan.requests) {
    final raw = signatures[req.key];
    if (raw == null) {
      throw ArgumentError('missing signature for request "${req.key}"');
    }
    Uint8List finalSig;
    if (req.mode == V2SigMode.full) {
      if (raw.length != 64) {
        throw ArgumentError(
          'request "${req.key}" (full mode) requires a 64-byte signature',
        );
      }
      finalSig = Uint8List.fromList(raw);
    } else {
      if (raw.length == 64) {
        finalSig = Uint8List.fromList([...raw, req.mode.byte]);
      } else if (raw.length == 65 && raw[64] == req.mode.byte) {
        finalSig = Uint8List.fromList(raw);
      } else {
        throw ArgumentError(
          'request "${req.key}" (mode ${req.mode.byte}) requires 64 bytes '
          '(or 65 bytes ending with ${req.mode.byte})',
        );
      }
    }
    clonedInputs[req.inputIndex].witnesses[req.witnessIndex].arguments[req
            .argumentIndex] =
        finalSig;
  }

  final tx = V2Transaction(
    lock: plan.unsignedTx.lock,
    inputs: clonedInputs,
    reads: plan.unsignedTx.reads,
    outputs: plan.unsignedTx.outputs,
  );
  final ids = tx.identities(plan.chainId);
  if (!_bytesEqual(ids.txid, plan.txid)) {
    throw StateError('finalized txid diverged from unsigned plan txid');
  }
  return LotusFinalizedContractTx(tx: tx, wire: tx.encode(), identities: ids);
}

/// Convenience helper that signs every [LotusSignatureRequest] in [plan] using
/// [resolveKey] and fresh 32-byte randomness from [auxRand].
LotusFinalizedContractTx signContractTransaction(
  LotusContractCallPlan plan, {
  required V2KeyPair Function(LotusSignatureRequest request) resolveKey,
  required Uint8List Function() auxRand,
}) {
  final sigs = <String, Uint8List>{};
  for (final req in plan.requests) {
    final key = resolveKey(req);
    final rand = auxRand();
    if (rand.length != 32) {
      throw ArgumentError('auxRand must return 32 bytes');
    }
    sigs[req.key] = key.sign(req.digest, auxRand: rand, mode: req.mode);
  }
  return finalizeContractTransaction(plan, sigs);
}
