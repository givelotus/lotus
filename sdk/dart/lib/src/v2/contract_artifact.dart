/// Lotus `lotus/contract-artifact/2` model, validation, MAST proof verification,
/// and ABI value encoding: port of `tools/lotus-compiler/src/call-runtime.ts`
/// and `tools/lotus-compiler/python/lotus_v2_call_runtime.py`.
library;

import 'dart:typed_data';

import 'package:hex/hex.dart';

import '../multichain/curve.dart' show validatePublicKey, CurveException;
import 'bytes.dart';
import 'hash.dart';
import 'transaction.dart' show maxScriptBytes;

const String contractArtifactSchema = 'lotus/contract-artifact/2';
const String contractRuntimeProfile = 'P01-P02-P03-candidate-2026-10-14';
const String supportedTreeRecipe = 'sorted-leaves-largest-power-split-v1';

final RegExp _identRe = RegExp(r'^[A-Za-z_][A-Za-z_0-9]*$');
final RegExp _boundedBytesRe = RegExp(r'^Bytes\(([1-9][0-9]*)\)$');
final RegExp _canonicalIntRe = RegExp(r'^(0|-?[1-9][0-9]*)$');
final RegExp _lowerHexRe = RegExp(r'^[0-9a-f]*$');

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

const Set<String> _namedTypes = {
  ..._fixed32Types,
  'Signature',
  'Int',
  'Amount',
  'Bool',
  'Bytes',
};

final BigInt _minInt128 = -(BigInt.one << 127);
final BigInt _maxInt128 = (BigInt.one << 127) - BigInt.one;
final BigInt _two128 = BigInt.one << 128;

/// Decodes a canonical lowercase hex string, optionally enforcing [length] bytes.
Uint8List unhexLower(String value, [int? length]) {
  if (value.length.isOdd || !_lowerHexRe.hasMatch(value)) {
    throw ArgumentError('expected lowercase hex');
  }
  final raw = Uint8List.fromList(HEX.decode(value));
  if (length != null && raw.length != length) {
    throw ArgumentError('hex width: expected $length bytes, got ${raw.length}');
  }
  return raw;
}

/// Encodes [bytes] to lowercase hex.
String hexLower(List<int> bytes) => HEX.encode(bytes);

bool _validName(String value) => _identRe.hasMatch(value);

bool _validType(String type) {
  if (_namedTypes.contains(type) && type != 'Bytes') return true;
  final m = _boundedBytesRe.firstMatch(type);
  if (m != null) {
    final bound = int.tryParse(m.group(1)!);
    return bound != null && bound <= 8192;
  }
  return false;
}

int _compareLittleEndian32(Uint8List a, Uint8List b) {
  for (var i = 31; i >= 0; i--) {
    if (a[i] != b[i]) return a[i] - b[i];
  }
  return 0;
}

/// Computes the MAST root for a method's [scriptHex] and Merkle [proof].
String methodRoot(
  String scriptHex,
  List<String> proof, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) {
  if (proof.length > 64) throw ArgumentError('proof depth');
  final leaf = branchLeaf(unhexLower(scriptHex), commitments: commitments);
  final siblings = [for (final s in proof) unhexLower(s, 32)];
  return hexLower(branchProofRoot(leaf, siblings, commitments: commitments));
}

/// Encodes a signed 128-bit integer as 16-byte little-endian two's complement.
Uint8List encodeInt128(BigInt n) {
  if (n < _minInt128 || n > _maxInt128) {
    throw ArgumentError('int128 range');
  }
  final unsigned = n.isNegative ? _two128 + n : n;
  return (V2Writer()..uintBig(unsigned, 16)).toBytes();
}

/// Encodes a typed contract call argument (`Int`, `Amount`, `Bool`, `Signature`,
/// 32-byte fixed types, `Bytes(N)`, `Bytes`).
Uint8List encodeCallValue(String type, Object? value) {
  if (type == 'Signature') {
    if (value is! Uint8List || value.length != 64) {
      throw ArgumentError('FULL signature must be 64 bytes');
    }
    return Uint8List.fromList(value);
  }
  if (type == 'Int' || type == 'Amount') {
    if (value is! BigInt) throw ArgumentError('$type requires BigInt');
    return encodeInt128(value);
  }
  if (type == 'Bool') {
    if (value is! bool) throw ArgumentError('Bool required');
    return encodeInt128(value ? BigInt.one : BigInt.zero);
  }
  final int? fixed = _fixed32Types.contains(type) ? 32 : null;
  final boundedMatch = RegExp(r'^Bytes\(([0-9]+)\)$').firstMatch(type);
  final int? bounded = boundedMatch == null
      ? null
      : int.parse(boundedMatch.group(1)!);
  if (value is! Uint8List) throw ArgumentError('byte value required');
  if (fixed != null && value.length != fixed) {
    throw ArgumentError('$type length');
  }
  if (bounded != null && value.length > bounded) {
    throw ArgumentError('$type length');
  }
  if (type != 'Bytes' && fixed == null && bounded == null) {
    throw ArgumentError('unsupported argument type $type');
  }
  if (value.length > 8192) throw ArgumentError('argument too large');
  return Uint8List.fromList(value);
}

/// Signature-filling metadata for a method argument (`signs` in
/// `lotus/contract-artifact/2`): identifies the sighash mode checked over the
/// spending input, the constructor parameter(s) holding the verifying key(s),
/// and for multisig the bitfield argument name and 0-based signature slot
/// index.
class ContractParamSigns {
  final int sighash;
  final String? key;
  final List<String>? keys;
  final String? bitfield;
  final int? index;

  const ContractParamSigns({
    required this.sighash,
    this.key,
    this.keys,
    this.bitfield,
    this.index,
  });

  factory ContractParamSigns.fromJson(Map<String, dynamic> json) {
    final rawSighash = json['sighash'];
    if (rawSighash is! int || rawSighash < 0 || rawSighash > 255) {
      throw ArgumentError('signs.sighash must be an integer in 0..255');
    }
    final rawKey = json['key'];
    if (rawKey != null && (rawKey is! String || !_validName(rawKey))) {
      throw ArgumentError('signs.key must be a valid parameter name');
    }
    final rawKeys = json['keys'];
    List<String>? keys;
    if (rawKeys != null) {
      if (rawKeys is! List || rawKeys.isEmpty || rawKeys.length > 64) {
        throw ArgumentError('signs.keys must be a list of 1..64 names');
      }
      final parsed = <String>[];
      for (final item in rawKeys) {
        if (item is! String || !_validName(item)) {
          throw ArgumentError('signs.keys entries must be valid names');
        }
        parsed.add(item);
      }
      keys = List<String>.unmodifiable(parsed);
    }
    final rawBitfield = json['bitfield'];
    if (rawBitfield != null &&
        (rawBitfield is! String || !_validName(rawBitfield))) {
      throw ArgumentError('signs.bitfield must be a valid argument name');
    }
    final rawIndex = json['index'];
    if (rawIndex != null &&
        (rawIndex is! int || rawIndex < 0 || rawIndex > 63)) {
      throw ArgumentError('signs.index must be an integer in 0..63');
    }
    return ContractParamSigns(
      sighash: rawSighash,
      key: rawKey as String?,
      keys: keys,
      bitfield: rawBitfield as String?,
      index: rawIndex as int?,
    );
  }

  Map<String, dynamic> toJson() => {
    'sighash': sighash,
    if (key != null) 'key': key,
    if (keys != null) 'keys': keys,
    if (bitfield != null) 'bitfield': bitfield,
    if (index != null) 'index': index,
  };

  @override
  bool operator ==(Object other) {
    if (identical(this, other)) return true;
    if (other is! ContractParamSigns) return false;
    if (sighash != other.sighash ||
        key != other.key ||
        bitfield != other.bitfield ||
        index != other.index) {
      return false;
    }
    if (keys == null && other.keys == null) return true;
    if (keys == null ||
        other.keys == null ||
        keys!.length != other.keys!.length) {
      return false;
    }
    for (var i = 0; i < keys!.length; i++) {
      if (keys![i] != other.keys![i]) return false;
    }
    return true;
  }

  @override
  int get hashCode => Object.hash(
    sighash,
    key,
    keys == null ? null : Object.hashAll(keys!),
    bitfield,
    index,
  );
}

class ContractParam {
  final String name;
  final String type;
  final String? encoding;
  final ContractParamSigns? signs;

  const ContractParam({
    required this.name,
    required this.type,
    this.encoding,
    this.signs,
  });

  factory ContractParam.fromJson(Map<String, dynamic> json) {
    final rawEncoding = json['encoding'];
    if (rawEncoding != null &&
        (rawEncoding is! String || rawEncoding.isEmpty)) {
      throw ArgumentError('param encoding must be a non-empty string');
    }
    final rawSigns = json['signs'];
    ContractParamSigns? signs;
    if (rawSigns != null) {
      if (rawSigns is! Map) {
        throw ArgumentError('param signs must be an object');
      }
      signs = ContractParamSigns.fromJson(Map<String, dynamic>.from(rawSigns));
    }
    return ContractParam(
      name: json['name'] as String,
      type: json['type'] as String,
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

class ContractBinding {
  final String name;
  final String type;

  /// `bool` for `Bool`, canonical decimal string for `Int`/`Amount`,
  /// lowercase hex string for byte types.
  final Object value;

  const ContractBinding({
    required this.name,
    required this.type,
    required this.value,
  });

  factory ContractBinding.fromJson(Map<String, dynamic> json) {
    final v = json['value'];
    if (v is! String && v is! bool) {
      throw ArgumentError('binding value must be String or bool');
    }
    return ContractBinding(
      name: json['name'] as String,
      type: json['type'] as String,
      value: v,
    );
  }

  Map<String, dynamic> toJson() => {'name': name, 'type': type, 'value': value};
}

/// Encodes a P01 absolute block-height lock: `(height << 8) | 1`.
BigInt encodeP01HeightLock(int height) {
  if (height < 0) throw ArgumentError.value(height, 'height', 'nonnegative');
  return (BigInt.from(height) << 8) | BigInt.one;
}

/// Encodes a P01 absolute median-time-past lock: `(timestamp << 8) | 2`.
BigInt encodeP01TimeLock(int timestamp) {
  if (timestamp < 0) {
    throw ArgumentError.value(timestamp, 'timestamp', 'nonnegative');
  }
  return (BigInt.from(timestamp) << 8) | BigInt.two;
}

/// Encodes a P03 push-bytes instruction (`PUSH_1..75` or `0x4c || Bytes(data)`).
Uint8List encodePushBytes(Uint8List data) {
  if (data.length > 8192) throw ArgumentError('MAX_ELEMENT_BYTES exceeded');
  if (data.isNotEmpty && data.length <= 75) {
    return Uint8List.fromList([data.length, ...data]);
  }
  final w = V2Writer()
    ..u8(0x4c)
    ..bytes(data);
  return w.toBytes();
}

/// A constructor-parameter placeholder byte range inside a compiled method script.
class TemplateSlot {
  final String name;
  final String type;
  final int byteStart;
  final int byteEnd;

  const TemplateSlot({
    required this.name,
    required this.type,
    required this.byteStart,
    required this.byteEnd,
  });

  factory TemplateSlot.fromJson(Map<String, dynamic> json) => TemplateSlot(
    name: json['name'] as String,
    type: json['type'] as String,
    byteStart: (json['byteStart'] as num).toInt(),
    byteEnd: (json['byteEnd'] as num).toInt(),
  );

  Map<String, dynamic> toJson() => {
    'name': name,
    'type': type,
    'byteStart': byteStart,
    'byteEnd': byteEnd,
  };
}

class ContractMethod {
  final String name;
  final String invocation; // 'spend' | 'mint'
  final String? mintAmountParam;
  final List<ContractParam> args;
  final String scriptHex;
  final String leaf;
  final List<String> proof;
  final String root;
  final List<TemplateSlot>? templateSlots;

  ContractMethod({
    required this.name,
    this.invocation = 'spend',
    this.mintAmountParam,
    required List<ContractParam> args,
    required this.scriptHex,
    required this.leaf,
    required List<String> proof,
    required this.root,
    List<TemplateSlot>? templateSlots,
  }) : args = List<ContractParam>.unmodifiable(args),
       proof = List<String>.unmodifiable(proof),
       templateSlots = templateSlots == null
           ? null
           : List<TemplateSlot>.unmodifiable(templateSlots);

  factory ContractMethod.fromJson(Map<String, dynamic> json) => ContractMethod(
    name: json['name'] as String,
    invocation: (json['invocation'] as String?) ?? 'spend',
    mintAmountParam: json['mintAmountParam'] as String?,
    args: [
      for (final a in (json['args'] as List<dynamic>))
        ContractParam.fromJson(a as Map<String, dynamic>),
    ],
    scriptHex: json['scriptHex'] as String,
    leaf: json['leaf'] as String,
    proof: [for (final p in (json['proof'] as List<dynamic>)) p as String],
    root: json['root'] as String,
    templateSlots: json['templateSlots'] == null
        ? null
        : [
            for (final s in (json['templateSlots'] as List<dynamic>))
              TemplateSlot.fromJson(s as Map<String, dynamic>),
          ],
  );

  Map<String, dynamic> toJson() => {
    'name': name,
    'invocation': invocation,
    if (mintAmountParam != null) 'mintAmountParam': mintAmountParam,
    'args': [for (final a in args) a.toJson()],
    'scriptHex': scriptHex,
    'leaf': leaf,
    'proof': proof,
    'root': root,
    if (templateSlots != null)
      'templateSlots': [for (final s in templateSlots!) s.toJson()],
  };
}

class ContractPolicy {
  final List<String> branches;
  final List<List<int>> paths;
  final String root;
  final String treeRecipe;

  ContractPolicy({
    required List<String> branches,
    required List<List<int>> paths,
    required this.root,
    required this.treeRecipe,
  }) : branches = List<String>.unmodifiable(branches),
       paths = List<List<int>>.unmodifiable(
         paths.map((p) => List<int>.unmodifiable(p)),
       );

  factory ContractPolicy.fromJson(Map<String, dynamic> json) => ContractPolicy(
    branches: [
      for (final b in (json['branches'] as List<dynamic>)) b as String,
    ],
    paths: [
      for (final p in (json['paths'] as List<dynamic>))
        [for (final i in (p as List<dynamic>)) (i as num).toInt()],
    ],
    root: json['root'] as String,
    treeRecipe: json['treeRecipe'] as String,
  );

  Map<String, dynamic> toJson() => {
    'branches': branches,
    'paths': paths,
    'root': root,
    'treeRecipe': treeRecipe,
  };
}

/// A compiled `lotus/contract-artifact/2` JSON artifact.
class ContractArtifact {
  final String schema;
  final String target;
  final LotusCommitmentDomain commitments;
  final String contract;
  final String kind; // 'contract' | 'token'
  final List<ContractParam> constructorParams;
  final List<ContractBinding> bindings;
  final List<ContractMethod> methods;
  final ContractPolicy policy;

  ContractArtifact({
    required this.schema,
    required this.target,
    this.commitments = LotusCommitmentDomain.reset,
    required this.contract,
    this.kind = 'contract',
    required List<ContractParam> constructorParams,
    required List<ContractBinding> bindings,
    required List<ContractMethod> methods,
    required this.policy,
  }) : constructorParams = List<ContractParam>.unmodifiable(constructorParams),
       bindings = List<ContractBinding>.unmodifiable(bindings),
       methods = List<ContractMethod>.unmodifiable(methods);

  /// Selects the locally admitted commitment domain. A serialized profile, if
  /// present, must agree with that selection.
  factory ContractArtifact.fromJson(
    Map<String, dynamic> json, {
    LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
  }) {
    if (json.containsKey('commitmentProfile') &&
        json['commitmentProfile'] != commitments.name) {
      throw ArgumentError('artifact commitment profile mismatch');
    }
    final artifact = ContractArtifact(
      schema: json['schema'] as String,
      target: json['target'] as String,
      commitments: commitments,
      contract: json['contract'] as String,
      kind: (json['kind'] as String?) ?? 'contract',
      constructorParams: [
        for (final c in (json['constructor'] as List<dynamic>))
          ContractParam.fromJson(c as Map<String, dynamic>),
      ],
      bindings: [
        for (final b in (json['bindings'] as List<dynamic>))
          ContractBinding.fromJson(b as Map<String, dynamic>),
      ],
      methods: [
        for (final m in (json['methods'] as List<dynamic>))
          ContractMethod.fromJson(m as Map<String, dynamic>),
      ],
      policy: ContractPolicy.fromJson(json['policy'] as Map<String, dynamic>),
    );
    return artifact;
  }

  ContractMethod? methodByName(String name) {
    for (final m in methods) {
      if (m.name == name) return m;
    }
    return null;
  }

  /// Instantiates this template artifact with fresh constructor [bindings]
  /// on-device without running the `.lotus` compiler.
  ContractArtifact instantiate(Map<String, Object?> bindings) =>
      instantiateContractArtifact(this, bindings);

  Map<String, dynamic> toJson() => {
    'schema': schema,
    'target': target,
    'commitmentProfile': commitments.name,
    'contract': contract,
    'kind': kind,
    'constructor': [for (final c in constructorParams) c.toJson()],
    'bindings': [for (final b in bindings) b.toJson()],
    'methods': [for (final m in methods) m.toJson()],
    'policy': policy.toJson(),
  };
}

/// Validates structural, ABI, BIP340 x-only curve point, and MAST Merkle proof
/// invariants of a `lotus/contract-artifact/2` artifact.
void assertContractArtifact(ContractArtifact a) {
  if (a.schema != contractArtifactSchema ||
      a.target != contractRuntimeProfile ||
      !_validName(a.contract)) {
    throw ArgumentError('unsupported artifact');
  }
  if (a.kind != 'contract' && a.kind != 'token') {
    throw ArgumentError('unsupported artifact kind');
  }
  if (a.policy.treeRecipe != supportedTreeRecipe ||
      a.policy.branches.length != 1 ||
      a.policy.branches[0] != a.policy.root ||
      a.policy.paths.length != 1 ||
      a.policy.paths[0].length != 1 ||
      a.policy.paths[0][0] != 0) {
    throw ArgumentError('unsupported policy');
  }
  unhexLower(a.policy.root, 32);

  if (a.constructorParams.length != a.bindings.length) {
    throw ArgumentError('constructor/binding mismatch');
  }
  final ctorNames = <String>{};
  for (final c in a.constructorParams) {
    if (!ctorNames.add(c.name)) {
      throw ArgumentError('duplicate constructor names');
    }
  }
  for (var i = 0; i < a.constructorParams.length; i++) {
    final decl = a.constructorParams[i];
    final binding = a.bindings[i];
    if (!_validName(decl.name) ||
        !_validType(decl.type) ||
        binding.name != decl.name ||
        binding.type != decl.type) {
      throw ArgumentError('constructor/binding mismatch');
    }
    if (binding.type == 'Bool') {
      if (binding.value is! bool) {
        throw ArgumentError('noncanonical Bool binding');
      }
    } else if (binding.type == 'Int' || binding.type == 'Amount') {
      final v = binding.value;
      if (v is! String || !_canonicalIntRe.hasMatch(v)) {
        throw ArgumentError('noncanonical Int binding');
      }
      encodeCallValue('Int', BigInt.parse(v));
    } else {
      final v = binding.value;
      if (v is! String) throw ArgumentError('noncanonical byte binding');
      final raw = unhexLower(v);
      if (binding.type == 'Signature') {
        if (raw.length != 64 &&
            !(raw.length == 65 && (raw[64] == 1 || raw[64] == 2))) {
          throw ArgumentError('noncanonical Signature binding');
        }
      } else {
        encodeCallValue(binding.type, raw);
      }
      if (binding.type == 'PublicKey') {
        try {
          validatePublicKey(raw, allowXOnly: true);
        } on CurveException {
          throw ArgumentError('PublicKey is not a BIP340 x-only curve point');
        }
      }
    }
  }

  if (a.methods.isEmpty || a.methods.length > 16) {
    throw ArgumentError('invalid methods');
  }
  final methodNames = <String>{};
  final leaves = <Uint8List>[];
  for (final m in a.methods) {
    if (!methodNames.add(m.name)) throw ArgumentError('invalid methods');
    if (!_validName(m.name) ||
        (m.invocation != 'spend' && m.invocation != 'mint')) {
      throw ArgumentError('invalid method arguments');
    }
    final argNames = <String>{};
    for (final arg in m.args) {
      if (!_validName(arg.name) ||
          !_validType(arg.type) ||
          !argNames.add(arg.name)) {
        throw ArgumentError('invalid method arguments');
      }
      if (arg.encoding != null && arg.encoding!.isEmpty) {
        throw ArgumentError('param encoding must be a non-empty string');
      }
      final signs = arg.signs;
      if (signs != null) {
        if (signs.sighash < 0 || signs.sighash > 255) {
          throw ArgumentError('signs.sighash must be an integer in 0..255');
        }
        if (signs.key != null && !_validName(signs.key!)) {
          throw ArgumentError('signs.key must be a valid parameter name');
        }
        if (signs.keys != null) {
          if (signs.keys!.isEmpty ||
              signs.keys!.length > 64 ||
              signs.keys!.any((k) => !_validName(k))) {
            throw ArgumentError('signs.keys must be a list of 1..64 names');
          }
        }
        if (signs.bitfield != null && !_validName(signs.bitfield!)) {
          throw ArgumentError('signs.bitfield must be a valid argument name');
        }
        if (signs.index != null && (signs.index! < 0 || signs.index! > 63)) {
          throw ArgumentError('signs.index must be an integer in 0..63');
        }
      }
    }
    if (a.kind == 'token') {
      if (m.invocation != 'mint' ||
          m.mintAmountParam == null ||
          !_validName(m.mintAmountParam!) ||
          argNames.contains(m.mintAmountParam)) {
        throw ArgumentError('invalid mint amount metadata');
      }
    } else if (m.invocation == 'mint' || m.mintAmountParam != null) {
      throw ArgumentError('mint metadata on spend artifact');
    }

    final script = unhexLower(m.scriptHex);
    if (script.isEmpty || script.length > maxScriptBytes) {
      throw ArgumentError('script width');
    }
    final leaf = branchLeaf(script, commitments: a.commitments);
    if (m.leaf != hexLower(leaf) ||
        methodRoot(m.scriptHex, m.proof, commitments: a.commitments) !=
            m.root ||
        m.root != a.policy.root) {
      throw ArgumentError('method proof or root mismatch');
    }
    leaves.add(leaf);
  }

  final ordered = List<Uint8List>.of(leaves)..sort(_compareLittleEndian32);
  final seenLeaves = <String>{};
  for (final l in ordered) {
    if (!seenLeaves.add(hexLower(l))) {
      throw ArgumentError('duplicate method leaf');
    }
  }

  Uint8List buildTree(List<Uint8List> items) {
    if (items.length == 1) return items[0];
    var k = 1;
    while (k * 2 < items.length) {
      k *= 2;
    }
    return branchNode(
      buildTree(items.sublist(0, k)),
      buildTree(items.sublist(k)),
      commitments: a.commitments,
    );
  }

  if (hexLower(buildTree(ordered)) != a.policy.root) {
    throw ArgumentError('method tree recipe mismatch');
  }
}

({Uint8List bytes, Object canonicalValue}) _encodeBindingLiteral(
  String type,
  Object? rawValue,
) {
  if (type == 'Bool') {
    if (rawValue is! bool) throw ArgumentError('noncanonical Bool binding');
    return (
      bytes: encodeInt128(rawValue ? BigInt.one : BigInt.zero),
      canonicalValue: rawValue,
    );
  }
  if (type == 'Int' || type == 'Amount') {
    final BigInt v;
    if (rawValue is BigInt) {
      v = rawValue;
    } else if (rawValue is int) {
      v = BigInt.from(rawValue);
    } else if (rawValue is String && _canonicalIntRe.hasMatch(rawValue)) {
      v = BigInt.parse(rawValue);
    } else {
      throw ArgumentError('noncanonical $type binding');
    }
    return (bytes: encodeInt128(v), canonicalValue: v.toString());
  }
  final Uint8List rawBytes;
  if (rawValue is Uint8List) {
    rawBytes = Uint8List.fromList(rawValue);
  } else if (rawValue is String) {
    rawBytes = unhexLower(rawValue);
  } else {
    throw ArgumentError('noncanonical byte binding for $type');
  }
  if (type == 'Signature') {
    if (rawBytes.length != 64 &&
        !(rawBytes.length == 65 && (rawBytes[64] == 1 || rawBytes[64] == 2))) {
      throw ArgumentError('noncanonical Signature binding');
    }
  } else {
    encodeCallValue(type, rawBytes);
  }
  if (type == 'PublicKey') {
    try {
      validatePublicKey(rawBytes, allowXOnly: true);
    } on CurveException {
      throw ArgumentError('PublicKey is not a BIP340 x-only curve point');
    }
  }
  return (bytes: rawBytes, canonicalValue: hexLower(rawBytes));
}

({Uint8List root, Map<String, List<Uint8List>> proofs}) _buildMethodTree(
  List<({String name, Uint8List hash})> leaves,
  LotusCommitmentDomain commitments,
) {
  if (leaves.isEmpty) throw ArgumentError('empty method tree');
  final sorted = List<({String name, Uint8List hash})>.of(leaves)
    ..sort((a, b) => _compareLittleEndian32(a.hash, b.hash));
  for (var i = 1; i < sorted.length; i++) {
    if (_compareLittleEndian32(sorted[i - 1].hash, sorted[i].hash) == 0) {
      throw ArgumentError('duplicate method leaf');
    }
  }

  ({Uint8List root, Map<String, List<Uint8List>> proofs}) build(
    List<({String name, Uint8List hash})> items,
  ) {
    if (items.length == 1) {
      return (root: items[0].hash, proofs: {items[0].name: const []});
    }
    var k = 1;
    while (k * 2 < items.length) {
      k *= 2;
    }
    final left = build(items.sublist(0, k));
    final right = build(items.sublist(k));
    final proofs = <String, List<Uint8List>>{};
    for (final e in left.proofs.entries) {
      proofs[e.key] = [...e.value, right.root];
    }
    for (final e in right.proofs.entries) {
      proofs[e.key] = [...e.value, left.root];
    }
    return (
      root: branchNode(left.root, right.root, commitments: commitments),
      proofs: proofs,
    );
  }

  return build(sorted);
}

/// Instantiates a parameterized `lotus/contract-artifact/2` [template] with
/// fresh constructor [bindings] on-device without running the `.lotus` compiler.
///
/// Exact Dart peer to `instantiateContractArtifact` in
/// `tools/lotus-compiler/src/template.ts`: splices P03 push instructions at each
/// method's `templateSlots` and rebuilds `leaf`, `proof`, `policy.root`, and
/// `bindings`.
ContractArtifact instantiateContractArtifact(
  ContractArtifact template,
  Map<String, Object?> bindings,
) {
  assertContractArtifact(template);

  final ctorByName = <String, String>{};
  final encodedBindings =
      <String, ({Uint8List bytes, Object value, String type})>{};
  final nextBindings = <ContractBinding>[];

  for (final param in template.constructorParams) {
    if (ctorByName.containsKey(param.name)) {
      throw ArgumentError('duplicate constructor parameter ${param.name}');
    }
    ctorByName[param.name] = param.type;
    if (!bindings.containsKey(param.name)) {
      throw ArgumentError(
        'missing constructor binding ${template.contract}.${param.name}',
      );
    }
    final lit = _encodeBindingLiteral(param.type, bindings[param.name]);
    encodedBindings[param.name] = (
      bytes: lit.bytes,
      value: lit.canonicalValue,
      type: param.type,
    );
    nextBindings.add(
      ContractBinding(
        name: param.name,
        type: param.type,
        value: lit.canonicalValue,
      ),
    );
  }

  for (final key in bindings.keys) {
    if (!ctorByName.containsKey(key)) {
      throw ArgumentError(
        'unexpected constructor binding ${template.contract}.$key',
      );
    }
  }

  if (template.methods.isEmpty || template.methods.length > 16) {
    throw ArgumentError('invalid template methods');
  }

  final patched =
      <({ContractMethod method, Uint8List script, Uint8List leaf})>[];

  for (final method in template.methods) {
    final slots = method.templateSlots;
    if (slots == null) {
      throw ArgumentError(
        'method ${method.name} has no templateSlots; compile with '
        'compileContractTemplate or includeTemplateSlots: true',
      );
    }
    final oldScript = unhexLower(method.scriptHex);
    final chunks = BytesBuilder(copy: false);
    final nextSlots = <TemplateSlot>[];
    var cursor = 0;
    var delta = 0;

    for (final slot in slots) {
      if (slot.byteStart < cursor ||
          slot.byteEnd <= slot.byteStart ||
          slot.byteEnd > oldScript.length) {
        throw ArgumentError(
          'invalid template slot range in method ${method.name}',
        );
      }
      final bound = encodedBindings[slot.name];
      if (bound == null || bound.type != slot.type) {
        throw ArgumentError(
          'template slot ${slot.name} (${slot.type}) does not match constructor declaration',
        );
      }
      if (slot.byteStart > cursor) {
        chunks.add(Uint8List.sublistView(oldScript, cursor, slot.byteStart));
      }
      final pushWire = encodePushBytes(bound.bytes);
      final newStart = slot.byteStart + delta;
      final newEnd = newStart + pushWire.length;
      final slotDelta = pushWire.length - (slot.byteEnd - slot.byteStart);
      chunks.add(pushWire);
      nextSlots.add(
        TemplateSlot(
          name: slot.name,
          type: slot.type,
          byteStart: newStart,
          byteEnd: newEnd,
        ),
      );
      delta += slotDelta;
      cursor = slot.byteEnd;
    }
    if (cursor < oldScript.length) {
      chunks.add(Uint8List.sublistView(oldScript, cursor));
    }

    final newScript = chunks.toBytes();
    if (newScript.isEmpty || newScript.length > maxScriptBytes) {
      throw ArgumentError(
        'instantiated script for ${method.name} exceeds MAX_SCRIPT_BYTES ($maxScriptBytes)',
      );
    }
    final leaf = branchLeaf(newScript, commitments: template.commitments);
    final updatedMethod = ContractMethod(
      name: method.name,
      invocation: method.invocation,
      mintAmountParam: method.mintAmountParam,
      args: method.args,
      scriptHex: hexLower(newScript),
      leaf: hexLower(leaf),
      proof: const [],
      root: '',
      templateSlots: nextSlots,
    );
    patched.add((method: updatedMethod, script: newScript, leaf: leaf));
  }

  final built = _buildMethodTree([
    for (final p in patched) (name: p.method.name, hash: p.leaf),
  ], template.commitments);
  final rootHex = hexLower(built.root);
  final nextMethods = [
    for (final p in patched)
      ContractMethod(
        name: p.method.name,
        invocation: p.method.invocation,
        mintAmountParam: p.method.mintAmountParam,
        args: p.method.args,
        scriptHex: p.method.scriptHex,
        leaf: p.method.leaf,
        proof: [for (final s in built.proofs[p.method.name]!) hexLower(s)],
        root: rootHex,
        templateSlots: p.method.templateSlots,
      ),
  ];

  final result = ContractArtifact(
    schema: template.schema,
    target: template.target,
    commitments: template.commitments,
    contract: template.contract,
    kind: template.kind,
    constructorParams: template.constructorParams,
    bindings: nextBindings,
    methods: nextMethods,
    policy: ContractPolicy(
      branches: [rootHex],
      paths: template.policy.paths,
      root: rootHex,
      treeRecipe: template.policy.treeRecipe,
    ),
  );
  assertContractArtifact(result);
  return result;
}
