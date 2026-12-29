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
import 'fees.dart';
import 'hash.dart';
import 'sighash.dart';
import 'signature_schemes.dart';
import 'transaction.dart';
import 'vm_cost.dart';
import 'wallet.dart';

export 'contract_artifact.dart' show ContractParamSigns;
export 'signature_schemes.dart';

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

/// Placeholder for a signature argument in a contract witness call.
/// [LotusSignatureSlot.abstain] leaves the slot empty, which the plain
/// signature forms read as false.
class LotusSignatureSlot {
  final V2SigMode? _explicitMode;
  final bool abstain;
  final Uint8List? expectedPublicKey;

  const LotusSignatureSlot({
    V2SigMode? mode,
    this.abstain = false,
    this.expectedPublicKey,
  }) : _explicitMode = mode;

  V2SigMode get mode => _explicitMode ?? V2SigMode.full;

  const LotusSignatureSlot.full({Uint8List? publicKey})
    : _explicitMode = V2SigMode.full,
      abstain = false,
      expectedPublicKey = publicKey;

  const LotusSignatureSlot.ownInputAllOutputs({Uint8List? publicKey})
    : _explicitMode = V2SigMode.ownInputAllOutputs,
      abstain = false,
      expectedPublicKey = publicKey;

  const LotusSignatureSlot.ownInputOneOutput({Uint8List? publicKey})
    : _explicitMode = V2SigMode.ownInputOneOutput,
      abstain = false,
      expectedPublicKey = publicKey;

  const LotusSignatureSlot.abstain()
    : _explicitMode = null,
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

  /// The branch is `HolderWallet<xOnlyPublicKey>` and takes `[signature]`.
  final bool isHolder;

  KeyHashWitnessSpec({
    required List<int> xOnlyPublicKey,
    this.mode = V2SigMode.full,
    this.isHolder = false,
  }) : xOnlyPublicKey = Uint8List.fromList(xOnlyPublicKey) {
    if (this.xOnlyPublicKey.length != 32) {
      throw ArgumentError('xOnlyPublicKey must be 32 bytes');
    }
  }

  factory KeyHashWitnessSpec.forKey(
    V2KeyPair key, {
    V2SigMode mode = V2SigMode.full,
  }) => KeyHashWitnessSpec(
    xOnlyPublicKey: key.xOnlyPublicKey,
    mode: mode,
    isHolder: key.isHolder,
  );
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

  /// Optional signature scheme encoding from the artifact parameter (null for
  /// native `Signature` / `KeyHashWitnessSpec`, otherwise e.g.
  /// `bip340-signature`, `p256-signature`, `secp256k1-ecdsa-signature`,
  /// `ed25519-signature`, `ml-dsa-44-signature`, `ml-dsa-65-signature`,
  /// `ml-dsa-87-signature`).
  final String? encoding;

  /// Optional `signs` metadata from the artifact parameter.
  final ContractParamSigns? signs;

  /// True for native `CHECKSIG` / `CHECKMULTISIG` parameters where partial
  /// modes (`01` / `02`) append a 1-byte mode suffix on the wire.
  /// False for `CHECKDATASIG` / `CHECKDATAMULTISIG` parameters where the raw
  /// signature covers the 32-byte sighash message directly with no suffix byte.
  final bool appendModeByte;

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
    this.encoding,
    this.signs,
    bool? appendModeByte,
  }) : appendModeByte = appendModeByte ?? (encoding == null);

  String get digestHex => HEX.encode(digest);

  /// Effective signature encoding, defaulting to `bip340-signature` when
  /// [encoding] is null (native `Signature` / keyhash spend).
  String get effectiveEncoding => encoding ?? bip340SignatureEncoding;

  /// True when this request targets a native `CHECKSIG` / `CHECKMULTISIG`
  /// BIP340 slot (no scheme tag, appends mode byte for partial modes).
  bool get isNativeSignature => encoding == null && appendModeByte;

  /// Exact raw signature byte length (64 for BIP340/P-256/Ed25519/
  /// secp256k1-ecdsa; 2420 / 3309 / 4627 for ML-DSA-44 / 65 / 87).
  /// Fails closed on `shrincs-signature` or any unknown encoding.
  int get rawSignatureLength =>
      encoding == null ? 64 : signatureEncodingByteLength(encoding!);

  /// Exact wire byte length placed into the witness argument slot (includes +1
  /// mode suffix byte only for native `Signature` partial modes).
  int get wireSignatureLength =>
      rawSignatureLength + (appendModeByte && mode != V2SigMode.full ? 1 : 0);
}

/// An unsigned, validated contract transaction plan ready for signing.
class LotusContractCallPlan {
  final Uint8List chainId;
  final V2Transaction unsignedTx;
  final Uint8List txid;
  final List<V2Output?> resolvedCoins;
  final Map<String, BigInt> tokenDeltas;
  final List<LotusSignatureRequest> requests;

  /// Exact projected full wire length of the finalized transaction, including
  /// read-only inputs (+41 bytes each) and scheme-specific signature
  /// placeholders (with CompactSize framing).
  final int projectedWireBytes;
  final List<List<List<int>>> _projectedArgLengths;

  LotusContractCallPlan._({
    required this.chainId,
    required this.unsignedTx,
    required this.txid,
    required this.resolvedCoins,
    required this.tokenDeltas,
    required this.requests,
    required this.projectedWireBytes,
    required List<List<List<int>>> projectedArgLengths,
  }) : _projectedArgLengths = projectedArgLengths;

  String get txidHex => HEX.encode(txid);

  /// Estimates the static VM compute cost and required fee for this plan under
  /// [policy], accounting for read-only inputs and exact signature placeholder
  /// sizes.
  FeeRequirement estimateFee(FeePolicy policy) =>
      estimateContractCallFee(this, policy: policy);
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
  final String? encoding;
  final ContractParamSigns? signs;
  final bool appendModeByte;

  const _PendingSlot({
    required this.inputIndex,
    required this.witnessIndex,
    required this.argumentIndex,
    required this.argumentName,
    required this.mode,
    required this.leaf,
    this.tokenId,
    this.expectedPublicKey,
    this.encoding,
    this.signs,
    this.appendModeByte = true,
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
              final script = wSpec.isHolder
                  ? lotusHolderWalletProgram(wSpec.xOnlyPublicKey)
                  : keyHashProgram(nativeKeyHash(wSpec.xOnlyPublicKey));
              final leaf = branchLeaf(script);
              if (!_bytesEqual(leaf, expectedBranchRoot)) {
                throw ArgumentError(
                  'input $inputIndex witness $wIdx keyhash branch root mismatch',
                );
              }
              witnesses.add(
                V2Witness(
                  script: script,
                  arguments: [
                    Uint8List(0),
                    if (!wSpec.isHolder) wSpec.xOnlyPublicKey,
                  ],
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
                artifact: wSpec.artifact,
                m: m,
                args: wSpec.args,
                inputIndex: inputIndex,
                witnessIndex: wIdx,
                isMint: false,
                tokenId: null,
                pendingSlots: pendingSlots,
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
          artifact: spec.artifact,
          m: m,
          args: spec.args,
          inputIndex: inputIndex,
          witnessIndex: 0,
          isMint: true,
          tokenId: tokenId,
          pendingSlots: pendingSlots,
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
        encoding: slot.encoding,
        signs: slot.signs,
        appendModeByte: slot.appendModeByte,
      ),
    );
  }

  final requestByPosition = <(int, int, int), LotusSignatureRequest>{
    for (final r in requests)
      (r.inputIndex, r.witnessIndex, r.argumentIndex): r,
  };
  final projectedInputs = <V2Input>[];
  final projectedArgLengths = <List<List<int>>>[];
  for (var i = 0; i < txInputs.length; i++) {
    final inp = txInputs[i];
    final projectedWitnesses = <V2Witness>[];
    final inputArgLengths = <List<int>>[];
    for (var j = 0; j < inp.witnesses.length; j++) {
      final w = inp.witnesses[j];
      final projectedArgs = <Uint8List>[];
      final witnessArgLengths = <int>[];
      for (var k = 0; k < w.arguments.length; k++) {
        final req = requestByPosition[(i, j, k)];
        if (req != null) {
          final placeholderLen = req.wireSignatureLength;
          projectedArgs.add(Uint8List(placeholderLen));
          witnessArgLengths.add(placeholderLen);
        } else {
          projectedArgs.add(w.arguments[k]);
          witnessArgLengths.add(w.arguments[k].length);
        }
      }
      projectedWitnesses.add(
        V2Witness(
          script: w.script,
          siblings: w.siblings,
          arguments: projectedArgs,
        ),
      );
      inputArgLengths.add(List<int>.unmodifiable(witnessArgLengths));
    }
    projectedArgLengths.add(List<List<int>>.unmodifiable(inputArgLengths));
    if (inp.isMint) {
      projectedInputs.add(
        V2Input.mint(tokenId: inp.prevTxid, witness: projectedWitnesses.single),
      );
    } else {
      projectedInputs.add(
        V2Input.spend(
          prevTxid: inp.prevTxid,
          prevIndex: inp.prevIndex,
          sequence: inp.sequence,
          pathIndex: inp.pathIndex,
          witnesses: projectedWitnesses,
        ),
      );
    }
  }
  final projectedWireBytes = V2Transaction(
    lock: lock,
    inputs: projectedInputs,
    reads: reads,
    outputs: outputs,
  ).encode().length;

  return LotusContractCallPlan._(
    chainId: chainIdBytes,
    unsignedTx: unsignedTx,
    txid: txid,
    resolvedCoins: List.unmodifiable(resolvedCoins),
    tokenDeltas: Map.unmodifiable(tokenDeltas),
    requests: List.unmodifiable(requests),
    projectedWireBytes: projectedWireBytes,
    projectedArgLengths: List<List<List<int>>>.unmodifiable(
      projectedArgLengths,
    ),
  );
}

/// Estimates the static VM compute cost and required fee for [plan],
/// accounting for exact signature placeholder lengths (including ML-DSA sizes
/// and CompactSize framing) and read-only inputs (+41 wire bytes each, zero
/// script CU, no dust removal credit).
FeeRequirement estimateContractCallFee(
  LotusContractCallPlan plan, {
  required FeePolicy policy,
}) {
  final tx = plan.unsignedTx;
  final inputCount = tx.inputs.length;
  final outputCount = tx.outputs.length;

  final pathWidths = <int>[];
  final outputByteLengths = <int>[];
  var tokenOutputs = 0;
  var coinsCreated = 0;
  for (final out in tx.outputs) {
    outputByteLengths.add(out.encode().length);
    if (out.hasToken) tokenOutputs++;
    if (!out.isBurn) coinsCreated++;
    for (var slot = 0; slot < out.paths.length; slot++) {
      final w = 1 + out.paths[slot].length;
      while (pathWidths.length <= slot) {
        pathWidths.add(0);
      }
      if (w > pathWidths[slot]) pathWidths[slot] = w;
    }
  }
  final fields = <int, List<int>>{0xe6: pathWidths, 0xe7: outputByteLengths};

  final scriptCosts = <BigInt>[];
  var coinsSpent = 0;
  for (var i = 0; i < tx.inputs.length; i++) {
    final inp = tx.inputs[i];
    if (!inp.isMint && !inp.isCoinbase) {
      coinsSpent++;
    }
    for (var j = 0; j < inp.witnesses.length; j++) {
      final w = inp.witnesses[j];
      final argBytes = List<int>.of(plan._projectedArgLengths[i][j]);
      if (inp.isMint) argBytes.add(16);
      scriptCosts.add(
        policy.invocationCu?['$i:$j'] ??
            staticInvocationCu(
              w.script,
              argBytes,
              inputCount,
              outputCount,
              fields,
            ),
      );
    }
  }

  return feeRequirement(
    wireBytes: plan.projectedWireBytes,
    scriptCosts: scriptCosts,
    tokenOutputs: tokenOutputs,
    coinsSpent: coinsSpent,
    coinsCreated: coinsCreated,
    policy: policy,
  );
}

V2SigMode _sigModeFromSighash(int sighash) => switch (sighash) {
  0 => V2SigMode.full,
  1 => V2SigMode.ownInputAllOutputs,
  2 => V2SigMode.ownInputOneOutput,
  _ => throw V2FormatException(
    'unsupported signs.sighash mode $sighash (expected 0, 1, or 2)',
  ),
};

Uint8List? _bindingBytesByName(LotusContractArtifact artifact, String name) {
  for (final b in artifact.bindings) {
    if (b.name == name && b.value is String) {
      return _decodeHexAny(b.value as String, b.name);
    }
  }
  return null;
}

Uint8List? _resolveExpectedPublicKey({
  required LotusContractArtifact artifact,
  required LotusContractMethod method,
  required LotusContractParam param,
  required Map<String, Object?> args,
  required Uint8List? slotOverride,
}) {
  if (slotOverride != null) return Uint8List.fromList(slotOverride);
  final signs = param.signs;
  if (signs != null) {
    if (signs.key != null) {
      return _bindingBytesByName(artifact, signs.key!);
    }
    if (signs.keys != null && signs.bitfield != null && signs.index != null) {
      LotusContractParam? bfParam;
      for (final a in method.args) {
        if (a.name == signs.bitfield) {
          bfParam = a;
          break;
        }
      }
      if (bfParam != null) {
        final rawBf = args[bfParam.name];
        if (rawBf != null && rawBf is! LotusSignatureSlot) {
          final bf = encodeLotusArg(bfParam.type, rawBf);
          var seenSetBits = 0;
          for (var i = 0; i < signs.keys!.length; i++) {
            final byteIdx = i ~/ 8;
            if (byteIdx >= bf.length) break;
            if (((bf[byteIdx] >> (i % 8)) & 1) != 0) {
              if (seenSetBits == signs.index) {
                return _bindingBytesByName(artifact, signs.keys![i]);
              }
              seenSetBits++;
            }
          }
        }
      }
      return null;
    }
  }
  if (param.type == 'Signature' || param.encoding == bip340SignatureEncoding) {
    return _singlePublicKeyBinding(artifact);
  }
  return null;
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
  required LotusContractArtifact artifact,
  required LotusContractMethod m,
  required Map<String, Object?> args,
  required int inputIndex,
  required int witnessIndex,
  required bool isMint,
  required Uint8List? tokenId,
  required List<_PendingSlot> pendingSlots,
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
    final isSlot = val == null || val is LotusSignatureSlot;

    if (param.type == 'Signature') {
      if (param.encoding != null && param.encoding != bip340SignatureEncoding) {
        throw UnsupportedSignatureSchemeException(
          param.encoding,
          'Native Signature parameter "${param.name}" cannot use encoding "${param.encoding}".',
        );
      }
      final declaredMode = param.signs == null
          ? null
          : _sigModeFromSighash(param.signs!.sighash);
      if (isSlot) {
        final slot = val is LotusSignatureSlot
            ? val
            : const LotusSignatureSlot();
        if (slot.abstain) {
          // An empty signature: the plain forms push false, VERIFY forms fail.
          encoded.add(Uint8List(0));
          continue;
        }
        final mode = slot._explicitMode ?? declaredMode ?? V2SigMode.full;
        if (declaredMode != null && mode != declaredMode) {
          throw ArgumentError(
            'signature slot "${param.name}" mode ${mode.byte} contradicts '
            'artifact signs.sighash ${declaredMode.byte}',
          );
        }
        if (isMint && mode != V2SigMode.full) {
          throw ArgumentError('mint inputs only support V2SigMode.full');
        }
        encoded.add(Uint8List(0));
        pendingSlots.add(
          _PendingSlot(
            inputIndex: inputIndex,
            witnessIndex: witnessIndex,
            argumentIndex: argIdx,
            argumentName: param.name,
            mode: mode,
            leaf: m.leaf,
            tokenId: tokenId,
            expectedPublicKey: _resolveExpectedPublicKey(
              artifact: artifact,
              method: m,
              param: param,
              args: args,
              slotOverride: slot.expectedPublicKey,
            ),
            encoding: param.encoding,
            signs: param.signs,
            appendModeByte: true,
          ),
        );
      } else {
        encoded.add(encodeLotusArg('Signature', val));
      }
    } else if (param.signs != null) {
      final enc = param.encoding;
      if (enc == null) {
        throw UnsupportedSignatureSchemeException(
          null,
          'Parameter "${param.name}" declares signs metadata without a signature encoding.',
        );
      }
      final exactLen = signatureEncodingByteLength(enc);
      final boundedMatch = _bytesBoundedPattern.firstMatch(param.type);
      final maxLen = boundedMatch == null
          ? null
          : int.parse(boundedMatch.group(1)!);
      if (maxLen == null || maxLen < exactLen) {
        throw V2FormatException(
          'parameter "${param.name}" ($enc) requires Bytes(N) with N >= $exactLen, got ${param.type}',
        );
      }
      final declaredMode = _sigModeFromSighash(param.signs!.sighash);
      if (isSlot) {
        final slot = val is LotusSignatureSlot
            ? val
            : const LotusSignatureSlot();
        if (slot.abstain) {
          encoded.add(Uint8List(0));
          continue;
        }
        final mode = slot._explicitMode ?? declaredMode;
        if (mode != declaredMode) {
          throw ArgumentError(
            'signature slot "${param.name}" mode ${mode.byte} contradicts '
            'artifact signs.sighash ${declaredMode.byte}',
          );
        }
        if (isMint && mode != V2SigMode.full) {
          throw ArgumentError('mint inputs only support V2SigMode.full');
        }
        encoded.add(Uint8List(0));
        pendingSlots.add(
          _PendingSlot(
            inputIndex: inputIndex,
            witnessIndex: witnessIndex,
            argumentIndex: argIdx,
            argumentName: param.name,
            mode: mode,
            leaf: m.leaf,
            tokenId: tokenId,
            expectedPublicKey: _resolveExpectedPublicKey(
              artifact: artifact,
              method: m,
              param: param,
              args: args,
              slotOverride: slot.expectedPublicKey,
            ),
            encoding: enc,
            signs: param.signs,
            appendModeByte: false,
          ),
        );
      } else {
        final raw = encodeLotusArg(param.type, val);
        if (raw.isNotEmpty && raw.length != exactLen) {
          throw ArgumentError(
            'parameter "${param.name}" ($enc) requires $exactLen raw signature bytes '
            '(no mode suffix), got ${raw.length}',
          );
        }
        encoded.add(raw);
      }
    } else if (isSlot) {
      if (param.encoding == shrincsSignatureEncoding ||
          (param.encoding != null && param.encoding!.endsWith('-signature'))) {
        throw UnsupportedSignatureSchemeException(
          param.encoding,
          'Parameter "${param.name}" (${param.encoding}) cannot be signed automatically '
          'without signs metadata or a supported signature scheme.',
        );
      }
      throw ArgumentError(
        'parameter "${param.name}" (${param.type}) is not a signable signature slot',
      );
    } else {
      encoded.add(encodeLotusArg(param.type, val));
    }
  }
  return encoded;
}

/// Attaches signatures (keyed by [LotusSignatureRequest.key]) to [plan] and
/// returns the finalized transaction.
///
/// For native `CHECKSIG` / `CHECKMULTISIG` partial modes (`01` and `02`), the
/// mode byte is appended automatically when a 64-byte raw signature is
/// supplied. For scheme-tagged `CHECKDATASIG` / `CHECKDATAMULTISIG` requests
/// ([LotusSignatureRequest.appendModeByte] is false), the exact raw signature
/// bytes are placed directly with NO mode suffix byte.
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
    final expectedRawLen = req.rawSignatureLength;
    Uint8List finalSig;
    if (!req.appendModeByte) {
      if (raw.length != expectedRawLen) {
        throw ArgumentError(
          'request "${req.key}" (${req.effectiveEncoding}) requires '
          '$expectedRawLen raw signature bytes (no mode suffix), got ${raw.length}',
        );
      }
      finalSig = Uint8List.fromList(raw);
    } else if (req.mode == V2SigMode.full) {
      if (raw.length != expectedRawLen) {
        throw ArgumentError(
          'request "${req.key}" (full mode) requires a $expectedRawLen-byte signature',
        );
      }
      finalSig = Uint8List.fromList(raw);
    } else {
      if (raw.length == expectedRawLen) {
        finalSig = Uint8List.fromList([...raw, req.mode.byte]);
      } else if (raw.length == expectedRawLen + 1 &&
          raw[expectedRawLen] == req.mode.byte) {
        finalSig = Uint8List.fromList(raw);
      } else {
        throw ArgumentError(
          'request "${req.key}" (mode ${req.mode.byte}) requires $expectedRawLen bytes '
          '(or ${expectedRawLen + 1} bytes ending with ${req.mode.byte})',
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
  final wire = tx.encode();
  if (wire.length != plan.projectedWireBytes) {
    throw StateError(
      'finalized wire length (${wire.length}) diverged from projected '
      'wire bytes (${plan.projectedWireBytes})',
    );
  }
  final ids = tx.identities(plan.chainId);
  if (!_bytesEqual(ids.txid, plan.txid)) {
    throw StateError('finalized txid diverged from unsigned plan txid');
  }
  return LotusFinalizedContractTx(tx: tx, wire: wire, identities: ids);
}

/// Signs every [LotusSignatureRequest] in [plan] according to its signature
/// scheme:
/// - Native `Signature` / `bip340-signature`: signs with BIP340 Schnorr using
///   [resolveSchemeKey] (when matching `bip340-signature`) or [resolveKey],
///   appending the mode byte only when [LotusSignatureRequest.appendModeByte]
///   is true.
/// - `secp256k1-ecdsa-signature`: signs deterministically with RFC 6979 low-S
///   raw `r||s` over secp256k1 using [resolveSchemeKey] or [resolveKey] (no
///   mode suffix byte).
/// - `p256-signature`: signs deterministically with RFC 6979 low-S raw `r||s`
///   over NIST P-256 using [resolveSchemeKey] (never falls back to BIP340).
/// - `ed25519-signature`, `ml-dsa-44-signature`, `ml-dsa-65-signature`,
///   `ml-dsa-87-signature`: delegates to [signExternal] if supplied; otherwise
///   fails closed with [UnsupportedSignatureSchemeException].
/// - `shrincs-signature` and any unknown scheme: always fails closed with
///   [UnsupportedSignatureSchemeException].
LotusFinalizedContractTx signContractTransaction(
  LotusContractCallPlan plan, {
  required V2KeyPair Function(LotusSignatureRequest request) resolveKey,
  required Uint8List Function() auxRand,
  LotusSchemeKeyPair? Function(LotusSignatureRequest request)? resolveSchemeKey,
  Uint8List? Function(LotusSignatureRequest request)? signExternal,
}) {
  final sigs = <String, Uint8List>{};
  for (final req in plan.requests) {
    final enc = req.encoding;
    if (enc != null) {
      // Fail closed immediately on shrincs-signature or any unknown scheme.
      signatureEncodingByteLength(enc);
    }

    if (signExternal != null) {
      final externalSig = signExternal(req);
      if (externalSig != null) {
        sigs[req.key] = Uint8List.fromList(externalSig);
        continue;
      }
    }

    switch (req.effectiveEncoding) {
      case bip340SignatureEncoding:
        final rand = auxRand();
        if (rand.length != 32) {
          throw ArgumentError('auxRand must return 32 bytes');
        }
        final schemeKey = resolveSchemeKey?.call(req);
        if (schemeKey != null) {
          if (schemeKey.encoding != bip340SignatureEncoding) {
            throw UnsupportedSignatureSchemeException(
              schemeKey.encoding,
              'Key for "${req.key}" has encoding "${schemeKey.encoding}", '
              'expected "$bip340SignatureEncoding".',
            );
          }
          sigs[req.key] = schemeKey.signDigest(req.digest, auxRand: rand);
        } else {
          final key = resolveKey(req);
          sigs[req.key] = key.sign(
            req.digest,
            auxRand: rand,
            mode: req.appendModeByte ? req.mode : V2SigMode.full,
          );
        }

      case secp256k1EcdsaSignatureEncoding:
        final schemeKey = resolveSchemeKey?.call(req);
        if (schemeKey != null) {
          if (schemeKey.encoding != secp256k1EcdsaSignatureEncoding) {
            throw UnsupportedSignatureSchemeException(
              schemeKey.encoding,
              'Key for "${req.key}" has encoding "${schemeKey.encoding}", '
              'expected "$secp256k1EcdsaSignatureEncoding".',
            );
          }
          sigs[req.key] = schemeKey.signDigest(req.digest);
        } else {
          final key = resolveKey(req);
          sigs[req.key] = key.signSecp256k1Ecdsa(req.digest);
        }

      case p256SignatureEncoding:
        final schemeKey = resolveSchemeKey?.call(req);
        if (schemeKey == null) {
          throw StateError(
            'No P-256 signing key available for request "${req.key}"',
          );
        }
        if (schemeKey.encoding != p256SignatureEncoding) {
          throw UnsupportedSignatureSchemeException(
            schemeKey.encoding,
            'Key for "${req.key}" has encoding "${schemeKey.encoding}", '
            'expected "$p256SignatureEncoding".',
          );
        }
        sigs[req.key] = schemeKey.signDigest(req.digest);

      case ed25519SignatureEncoding:
      case mlDsa44SignatureEncoding:
      case mlDsa65SignatureEncoding:
      case mlDsa87SignatureEncoding:
        throw UnsupportedSignatureSchemeException(
          req.effectiveEncoding,
          'Signature scheme "${req.effectiveEncoding}" has no native local '
          'Dart signer; provide signExternal or finalize with an externally '
          'produced signature.',
        );

      default:
        throw UnsupportedSignatureSchemeException(
          req.effectiveEncoding,
          'Unsupported signature scheme "${req.effectiveEncoding}".',
        );
    }
  }
  return finalizeContractTransaction(plan, sigs);
}
