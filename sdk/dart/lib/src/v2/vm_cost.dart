/// P05 static VM charge of one invocation: port of
/// `tools/lotus-compiler/src/vm-cost.ts` (`vm_cost.static_size_cost`) under
/// the approved opcode schedule, plus 1 cu per script byte.
library;

import 'dart:math' as math;
import 'dart:typed_data';

import 'bytes.dart';
import 'transaction.dart' show maxScriptBytes;

const int _limit = 8192; // MAX_ELEMENT_BYTES
const int _maxStackItems = 1000;
const int _minNumeric = 16;
const int _maxNumeric = 1024;
const int _maxMul = 2048;
const int _signaturePrice = 320;
const int _verifySignaturePrice = 320;
const int _maxMultisigKeys = 64;

// BLS_G1_MSM (f7) and BLS_PAIRING_CHECK (f8): base, per term or pair, and the
// most terms or pairs; the count is the constant just before the opcode,
// else the most.
const Map<int, List<int>> _blsPrices = {
  0xf7: [300, 1300, 64],
  0xf8: [3600, 2600, 16],
};

// Linear depth surcharge for ROLL (0x7e) under approved pricing: floor(depth / 32).
BigInt _rollDepthCost(int depth) => BigInt.from(depth ~/ 32);

// SHRINCS (BIP 363) in CHECKDATASIG(VERIFY) / CHECKDATAMULTISIG(VERIFY) as
// algorithms 7 (either), 8 (stateful only), and 9 (stateless only), with empty
// context: one price for both plain and VERIFY forms; lotusd vm_cost.inc.
const int _shrincsStateless = 8000;
const int _shrincsStateful = 800;
const int _shrincsLevel = 2;
const int _shrincsMessagePerKib = 5;

/// SHRINCS check (algorithms 7, 8, 9) from the signature and message bounds and
/// the constant [algorithm] just before the opcode: the stateless price when
/// [algorithm] is 7 or 9 and the signature can be 5,777 bytes, else a price per
/// authentication-path level; plus hashing the message.
BigInt shrincsCu(int? algorithm, int sig, int msg) {
  final levels = math.min(255, sig >= 532 ? (sig - 532) ~/ 16 : 0);
  final verify = algorithm != 8 && sig >= 5777
      ? _shrincsStateless
      : _shrincsStateful + _shrincsLevel * levels;
  final message = (_shrincsMessagePerKib * msg + 1023) ~/ 1024;
  return BigInt.from(verify + message);
}

final BigInt _structuralByte = BigInt.one;
final BigInt _enforcePerOutput = BigInt.one;
// By selector: BIP340, P-256 ECDSA, strict Ed25519, secp256k1 ECDSA,
// ML-DSA-44, ML-DSA-65, ML-DSA-87. The VERIFY forms are deferred (BIP340 and Ed25519
// in a batch, ECDSA in parallel) and priced for a batch of one, the
// costliest a charge can be checked in (benchmark build 9439 on c2d-highcpu-32;
// lotusd vm_cost.inc); ML-DSA is checked inline and costs the same in both forms.
const List<int> _checkDataSigPrices = [320, 870, 49400, 330, 730, 1150, 2000];
const List<int> _checkDataSigVerifyPrices = [
  320,
  870,
  41000,
  330,
  730,
  1150,
  2000,
];
const List<int> _merkleStepPrices = [2, 2, 2, 4];

sealed class _CostFormula {
  const _CostFormula();
}

final class _LinearFormula extends _CostFormula {
  final int base;
  final int operandKib;
  final int resultKib;
  const _LinearFormula(this.base, this.operandKib, this.resultKib);
}

final class _FixedFormula extends _CostFormula {
  final int cu;
  const _FixedFormula(this.cu);
}

const _defaultFormula = _LinearFormula(1, 1, 1);

final Map<int, _CostFormula> _costs = () {
  final ops = <int, _CostFormula>{};
  for (final op in const [0x98, 0x99, 0x9a, 0x9b, 0x9e, 0x9f, 0xad, 0xae]) {
    ops[op] = const _LinearFormula(2, 20, 20);
  }
  for (final op in const [
    0x9c,
    0x9d,
    0xa4,
    0xa5,
    0xa6,
    0xa7,
    0xa8,
    0xa9,
    0xaa,
    0xab,
    0xac,
    0xaf,
  ]) {
    ops[op] = const _LinearFormula(2, 25, 1);
  }
  ops.addAll(const {
    0xeb: _LinearFormula(2, 0, 0),
    0x88: _LinearFormula(1, 0, 1),
    0x8a: _LinearFormula(2, 25, 4),
    0x8b: _LinearFormula(2, 17, 17),
    0x94: _LinearFormula(1, 11, 1),
    0x95: _LinearFormula(1, 0, 1),
    0x96: _LinearFormula(1, 0, 1),
    0x97: _LinearFormula(1, 6, 0),
    0xa0: _LinearFormula(2, 7, 7),
    0xa1: _LinearFormula(2, 24, 24),
    0xa2: _LinearFormula(2, 24, 24),
    0xa3: _LinearFormula(2, 25, 25),
    0xb0: _LinearFormula(2, 9, 9),
    0xb1: _LinearFormula(2, 9, 9),
    0xb2: _LinearFormula(2, 8, 8),
    0xb3: _LinearFormula(3, 175, 1),
    0xb4: _LinearFormula(4, 34, 1),
    0xb5: _LinearFormula(4, 0, 0),
    0xb6: _LinearFormula(3, 0, 0),
    // MULMOD, MODEXP, MODINV: the operands include modularSurcharge.
    0x83: _LinearFormula(3, 3, 1),
    0xf9: _LinearFormula(3, 3, 1),
    0xfa: _LinearFormula(3, 4, 1),
    0x84: _LinearFormula(3, 16, 0),
    0xb7: _LinearFormula(3, 16, 0),
    0xb8: _LinearFormula(3, 5, 0),
    0xb9: _LinearFormula(4, 5, 0),
    0xba: _LinearFormula(2, 11, 0),
    0xbe: _LinearFormula(2, 14, 0),
    0xbf: _LinearFormula(3, 0, 0),
    0xc2: _LinearFormula(4, 0, 1),
    0xc3: _LinearFormula(2, 11, 0),
    0xc7: _FixedFormula(515),
    0xbb: _FixedFormula(_signaturePrice), // CHECKSIG
    0xbc: _FixedFormula(_verifySignaturePrice), // CHECKSIGVERIFY
  });
  return ops;
}();

BigInt _charge(int op, List<int> operands, List<int> results) {
  final f = _costs[op] ?? _defaultFormula;
  switch (f) {
    case _FixedFormula(:final cu):
      return BigInt.from(cu);
    case _LinearFormula(:final base, :final operandKib, :final resultKib):
      var opSum = 0;
      for (final x in operands) {
        opSum += x;
      }
      var resSum = 0;
      for (final x in results) {
        resSum += x;
      }
      final sized = operandKib * opSum + resultKib * resSum;
      final ceilDiv = sized == 0 ? 0 : (sized + 1023) ~/ 1024;
      return BigInt.from(base + ceilDiv);
  }
}

sealed class _Node {
  const _Node();
}

final class _Ins extends _Node {
  final int op;
  final Uint8List? data;
  const _Ins(this.op, [this.data]);
}

final class _CondNode extends _Node {
  final int cond;
  final List<_Node> thenNodes;
  final List<_Node> otherwiseNodes;
  final bool hasElse;
  const _CondNode(this.cond, this.thenNodes, this.otherwiseNodes, this.hasElse);
}

final class _LoopNode extends _Node {
  final List<_Node> body;
  const _LoopNode(this.body);
}

bool _assigned(int op) =>
    op <= 0x5d ||
    (op >= 0x60 && op <= 0x66) ||
    (op >= 0x69 && op <= 0x6d) ||
    (op >= 0x70 && op <= 0x81) ||
    (op >= 0x83 && op <= 0x86) ||
    (op >= 0x88 && op <= 0xfa) ||
    op >= 0xfd;

// A success opcode ends the scan before any structure checks, even in
// an unclosed branch. No extended selector is assigned yet.
List<_Node>? _decode(Uint8List script) {
  if (script.length > maxScriptBytes) {
    throw ArgumentError('script exceeds explicit bound');
  }
  final list = <_Ins>[];
  final reader = V2Reader(script);
  try {
    while (!reader.isDone) {
      final op = reader.u8();
      if (op == 0xff) {
        reader.u8();
        return null;
      }
      if (op == 0x6c) throw ArgumentError('EMITLOG is invalid on-chain');
      if (!_assigned(op)) return null;
      if (op >= 1 && op <= 0x4c) {
        final n = op == 0x4c ? reader.compactSize(_limit) : op;
        if (op == 0x4c && n > 0 && n <= 75) {
          throw ArgumentError('noncanonical PUSHDATA length');
        }
        list.add(_Ins(op, reader.take(n)));
      } else {
        list.add(_Ins(op));
      }
    }
  } on V2FormatException catch (error) {
    throw ArgumentError(error.toString());
  }

  var cursor = 0;
  ({List<_Node> nodes, int? end}) sequence(
    Set<int> stops,
    int depth,
    int loops,
  ) {
    if (depth > 64) throw ArgumentError('AST depth exceeded');
    if (loops > 2) throw ArgumentError('loop nesting exceeds two');
    final nodes = <_Node>[];
    while (cursor < list.length) {
      final ins = list[cursor++];
      if (ins.op == 0x63 || ins.op == 0x64 || ins.op == 0x6a) {
        if (!stops.contains(ins.op)) {
          throw ArgumentError('unmatched structure delimiter');
        }
        return (nodes: nodes, end: ins.op);
      }
      if (ins.op == 0x61 || ins.op == 0x62) {
        final thenRes = sequence(const {0x63, 0x64}, depth + 1, loops);
        var otherwise = const <_Node>[];
        var end = thenRes.end;
        if (end == 0x63) {
          final e = sequence(const {0x64}, depth + 1, loops);
          otherwise = e.nodes;
          end = e.end;
        }
        if (end != 0x64) throw ArgumentError('unclosed IF');
        nodes.add(
          _CondNode(ins.op, thenRes.nodes, otherwise, thenRes.end == 0x63),
        );
      } else if (ins.op == 0x69) {
        final body = sequence(const {0x6a}, depth + 1, loops + 1);
        if (body.end != 0x6a) throw ArgumentError('unclosed ENUMERATE');
        nodes.add(_LoopNode(body.nodes));
      } else {
        nodes.add(ins);
      }
    }
    return (nodes: nodes, end: null);
  }

  return sequence(const {}, 0, 0).nodes;
}

/// Whether the script looks at the branches of any output. One that does not
/// cannot demand a branch there.
bool readsOutputBranches(Uint8List script) {
  bool reads(_Node node) => switch (node) {
    // OUTPUTBRANCH, OUTPUTRECORD, OUTPUTREQUIRESBRANCH, OUTPUTEXCLUSIVEBRANCH,
    // OUTPUTCONTINUESBRANCH, ENFORCEOUTPUT
    _Ins(:final op) => op == 0xe4 || (op >= 0xe7 && op <= 0xeb),
    _CondNode(:final thenNodes, :final otherwiseNodes) =>
      thenNodes.any(reads) || otherwiseNodes.any(reads),
    _LoopNode(:final body) => body.any(reads),
  };
  return _decode(script)?.any(reads) ?? false;
}

final BigInt _signBit127 = BigInt.one << 127;
final BigInt _two128 = BigInt.one << 128;
final BigInt _maxSafeInt = BigInt.one << 52;
final BigInt _minSafeInt = -_maxSafeInt;

/// The limb surcharge MULMOD (0x83), MODEXP (0xf9) and MODINV (0xfa) add
/// to their operands. [a], [b] and [m] are byte bounds; [bits] is MODEXP's
/// exponent bit bound.
int modularSurcharge(int op, int a, int m, {int bits = 0, int b = 0}) {
  int lim(int n) => math.max(1, (math.min(n, 1024) + 15) ~/ 16);
  final la = lim(a), lm = lim(m);
  // Quotient limbs of dividing an lx-limb operand by m. MODEXP's base pays
  // for all its limbs: the price cannot see how much of m's width its
  // value fills.
  int q(int lx) => lx >= lm ? lx - lm + 1 : 1;
  if (op == 0x83) {
    final lb = lim(b);
    return (la * lb + (la + lb) * lm + 16 * (q(la) + q(lb)) + 80 * lm) * 16;
  }
  if (op == 0xf9) {
    return (la * lm + 16 * la + 80 * lm + bits * (96 + 8 * lm * lm)) * 16;
  }
  return (la * lm + 4800 * lm + 320 * lm * lm) * 16;
}

/// Bit length of a constant MODEXP exponent (a negative one counts as 0).
int? _literalBits(_Ins? ins) {
  if (ins == null) return null;
  final data = ins.data;
  if (data != null) {
    if (data.length != 16) return null;
    var n = BigInt.zero;
    for (var i = 15; i >= 0; i--) {
      n = (n << 8) | BigInt.from(data[i]);
    }
    return n >= _signBit127 ? 0 : n.bitLength;
  }
  final v = _literal(ins);
  return v == null ? null : (v <= 0 ? 0 : BigInt.from(v).bitLength);
}

int? _literal(_Ins? ins) {
  if (ins == null) return null;
  final data = ins.data;
  if (data != null) {
    if (data.length != 16) return null;
    var n = BigInt.zero;
    for (var i = 15; i >= 0; i--) {
      n = (n << 8) | BigInt.from(data[i]);
    }
    if (n >= _signBit127) n -= _two128;
    return (n >= _minSafeInt && n <= _maxSafeInt) ? n.toInt() : null;
  }
  if (ins.op == 0) return 0;
  if (ins.op == 0x4d) return -1;
  if (ins.op >= 0x4e && ins.op <= 0x5d) return ins.op - 0x4d;
  return null;
}

const int _wotsPkFallbackCu = 17380;
const List<int> _wotsWBits = [2, 4, 8];

({int n, int w, int mode, int targetSum, int L})? _decodeWotsPkParams(
  int? raw,
) {
  if (raw == null || raw < 0 || raw > 0x1ffffff) return null;
  final hashAlg = raw & 3;
  if (hashAlg != 0 && hashAlg != 1) return null;
  final nCode = (raw >> 2) & 1;
  final n = nCode == 0 ? 16 : 32;
  final wCode = (raw >> 3) & 3;
  if (wCode > 2) return null;
  final b = _wotsWBits[wCode];
  final w = 1 << b;
  final mode = (raw >> 5) & 3;
  if (mode > 2) return null;
  final adrsMode = (raw >> 7) & 3;
  if (adrsMode > 1 || (adrsMode == 0) != (mode == 2)) return null;
  if (mode == 2 && nCode != 1) return null;
  final targetSum = (raw >> 9) & 0xffff;
  final len1 = (8 * n) ~/ b;
  if (mode == 1) {
    final maxSum = len1 * (w - 1);
    if (targetSum < 1 || targetSum > maxSum - 1) return null;
    return (n: n, w: w, mode: mode, targetSum: targetSum, L: len1);
  }
  if (targetSum != 0) return null;
  final maxCs = len1 * (w - 1);
  final len2 = (maxCs.bitLength + b - 1) ~/ b;
  return (n: n, w: w, mode: mode, targetSum: targetSum, L: len1 + len2);
}

({int n, int hashLeaf})? _decodeTweakMerkleParams(int? raw) {
  if (raw == null || raw < 0 || raw > 31) return null;
  final hashAlg = raw & 3;
  if (hashAlg != 0 && hashAlg != 1) return null;
  final n = ((raw >> 2) & 1) == 0 ? 16 : 32;
  final hashLeaf = (raw >> 4) & 1;
  return (n: n, hashLeaf: hashLeaf);
}

BigInt _wotsPkCu(_Ins? previous) {
  final params = _decodeWotsPkParams(_literal(previous));
  if (params == null) return BigInt.from(_wotsPkFallbackCu);
  final cT = (22 + params.L * params.n + 9 + 63) ~/ 64;
  final sMax = params.mode == 1
      ? params.L * (params.w - 1) - params.targetSum
      : params.L * (params.w - 1);
  final grind = params.mode == 1 ? 1 : 0;
  return BigInt.from(4 + 2 * (sMax + cT + grind));
}

BigInt _tweakMerkleCu(_Ins? previous, int? proofBound) {
  final pb = proofBound ?? _limit;
  final params = _decodeTweakMerkleParams(_literal(previous));
  if (params == null) {
    return BigInt.from(3 + 4 * (math.min(255, pb ~/ 16) + 1));
  }
  final stepCost = params.n == 32 ? 4 : 2;
  return BigInt.from(
    3 + stepCost * (math.min(255, pb ~/ params.n) + params.hashLeaf),
  );
}

/// CHECKDATAMULTISIG's counts: `<m> <n> <algorithm> fd`, read only when the
/// algorithm is a constant too, so that the two instructions before it are
/// the counts.
({int signatures, int keys})? _dataMultisigCounts(
  _Ins? previous,
  _Ins? before,
  _Ins? earlier,
) {
  if (previous?.data?.length != 16 && _literal(previous) == null) return null;
  return _multisigCounts(before, earlier);
}

({int signatures, int keys})? _multisigCounts(_Ins? previous, _Ins? before) {
  final keys = _literal(previous);
  final signatures = _literal(before);
  if (keys == null ||
      signatures == null ||
      signatures < 1 ||
      signatures > keys ||
      keys > _maxMultisigKeys) {
    return null;
  }
  return (signatures: signatures, keys: keys);
}

int _csWidth(int n) => n < 253
    ? 1
    : n <= 0xffff
    ? 3
    : n <= 0xffffffff
    ? 5
    : 9;

const int _maxOutputBranches = 4;
const int _maxOutputPaths = 6;

int _popCount16(int m) {
  var n = 0;
  for (; m != 0; m &= m - 1) {
    n++;
  }
  return n;
}

/// How many stack operands ENFORCEOUTPUT pops besides its claim and
/// template, for template bytes the node's ParseOutputTemplate accepts: a
/// FROM_STACK value, one root per branch_stack_mask bit, a stack state root
/// and a stack output index. Null for a malformed template.
int? _templateStackOperands(Uint8List t) {
  var at = 0;
  int? le(int width) {
    if (t.length - at < width) return null;
    var v = 0;
    for (var i = width - 1; i >= 0; i--) {
      v = (v << 8) | t[at + i];
    }
    at += width;
    return v;
  }

  bool skip(int width) {
    if (t.length - at < width) return false;
    at += width;
    return true;
  }

  // Shortest-form CompactSize no larger than `cap`.
  int? compact(int cap) {
    final lead = le(1);
    if (lead == null) return null;
    if (lead < 253) return lead <= cap ? lead : null;
    final width = lead == 253
        ? 2
        : lead == 254
        ? 4
        : 8;
    final v = le(width);
    final min = width == 2
        ? 253
        : width == 4
        ? 0x10000
        : 0x100000000;
    // An 8-byte value with its top bit set reads negative: over any cap.
    if (v == null || v < min) return null;
    return v <= cap ? v : null;
  }

  final flags = le(1);
  if (flags == null) return null;
  final valueMode = flags & 3;
  final tokenMode = (flags >> 2) & 3;
  final pathsMode = (flags >> 4) & 3;
  final burn = flags & 0x40 != 0;
  if (pathsMode == 3) return null;
  if ((valueMode == 1 || valueMode == 2) && !skip(8)) return null;
  if (tokenMode == 2 && !skip(32)) return null;
  final count = le(1);
  final mask = le(2);
  final stackMask = le(2);
  final stateMode = le(1);
  final outputMode = le(1);
  if (count == null ||
      mask == null ||
      stackMask == null ||
      stateMode == null ||
      outputMode == null) {
    return null;
  }
  if (count > _maxOutputBranches ||
      stateMode > 2 ||
      outputMode > 2 ||
      mask & stackMask != 0) {
    return null;
  }
  if (count != 0 && (mask | stackMask) >> count != 0) return null;
  if (stateMode == 1) {
    if (t.length - at < 32) return null;
    if (t.sublist(at, at + 32).every((b) => b == 0)) return null;
    at += 32;
  }
  if (outputMode == 1 && !skip(2)) return null;
  if (!skip(32 * _popCount16(mask))) return null;
  var paths = 0;
  if (pathsMode == 1) {
    final pathCount = compact(_maxOutputPaths);
    if (pathCount == null) return null;
    paths = pathCount;
    for (var p = 0; p < pathCount; p++) {
      final length = compact(_maxOutputBranches);
      if (length == null) return null;
      for (var i = 0; i < length; i++) {
        if (compact(_maxOutputBranches - 1) == null) return null;
      }
    }
  }
  if (at != t.length) return null;
  if (burn && (pathsMode == 2 || (pathsMode == 1 && paths > 0))) return null;
  return (valueMode == 3 ? 1 : 0) +
      _popCount16(stackMask) +
      (stateMode == 2 ? 1 : 0) +
      (outputMode == 2 ? 1 : 0);
}

final Set<int> _numericOps = {
  0x78,
  0x8b,
  0x8c,
  for (var op = 0x98; op < 0xb5; op++) op,
  0xc8,
  0xc9,
  0xca,
  0xcb,
  0xcc,
  0xcd,
  0xd0,
  0xd1,
  0xd3,
  0xd4,
  0xd5,
  0xd6,
  0xd8,
  0xda,
  0xde,
  0xe0,
  0xe1,
  0xe3,
  0xe5,
  0xe8,
  0xe9,
  0xea,
  0xf1,
  0xf5,
  0xf6,
  0x85, // TXREADCOUNT
};

// READCOIN fields that push a number, and those that push a 32-byte hash.
const Set<int> _readCoinNumberFields = {0, 1, 4, 9, 12};
const Set<int> _readCoinHashFields = {2, 3, 5, 6, 7, 8, 11};

final Set<int> _hashOps = {
  0x84,
  for (var op = 0xb7; op < 0xbb; op++) op,
  0xbe,
  0xbf,
  0xc0,
  0xc1,
  0xc2,
  0xc7,
  0xce,
  0xcf,
  0xd2,
  0xd7,
  0xd9,
  0xe2,
  0xe4,
  0xee,
  0xef,
  0xf2,
};

const Set<int> _fieldReadOps = {0xdb, 0xdc, 0xe6, 0xe7, 0xf0};

const Map<int, int> _hashArity = {
  0xbf: 2,
  0xc0: 3,
  0xc1: 4,
  0xc2: 1,
  0xc7: 4,
  0xd9: 2,
  0xe4: 2,
};

const Set<int> _zeroArityHashes = {0xce, 0xcf, 0xf2};

const Set<int> _onePopNumeric = {
  0xd1,
  0xd3,
  0xd4,
  0xd5,
  0xd6,
  0xd8,
  0xda,
  0xde,
  0xe0,
  0xe1,
  0xe3,
  0xe5,
};

const Set<int> _quadMulOps = {0xa0, 0xa1, 0xa2, 0xb2, 0xb3, 0xb4};

sealed class _StackState {
  const _StackState();
}

final class _UnknownState extends _StackState {
  const _UnknownState();
}

final class _KnownState extends _StackState {
  final List<int> main;
  final List<int> alt;
  const _KnownState(this.main, this.alt);
}

const _unknown = _UnknownState();

_StackState? _merge(_StackState? a, _StackState? b) {
  if (a == null) return b;
  if (b == null) return a;
  if (a is! _KnownState ||
      b is! _KnownState ||
      a.main.length != b.main.length ||
      a.alt.length != b.alt.length) {
    return _unknown;
  }
  return _KnownState(
    [for (var i = 0; i < a.main.length; i++) math.max(a.main[i], b.main[i])],
    [for (var i = 0; i < a.alt.length; i++) math.max(a.alt[i], b.alt[i])],
  );
}

bool _sameHeight(_StackState? a, _StackState? b) =>
    a is _KnownState &&
    b is _KnownState &&
    a.main.length == b.main.length &&
    a.alt.length == b.alt.length;

class _Charge {
  final BigInt cost;
  final _StackState? state;
  final Map<int, _StackState> exits;
  final BigInt worst;
  const _Charge(this.cost, this.state, this.exits, this.worst);
}

class _Underflow implements Exception {
  const _Underflow();
}

/// Serialized sizes the field reads push (`UTXOPATH` 0xdb, `UTXOOUTPUT` 0xdc,
/// `OUTPUTPATH` 0xe6, `OUTPUTRECORD` 0xe7).
typedef FieldSizes = Map<int, List<int>>;

/// P05 static VM charge of one invocation, plus 1 cu per script byte.
BigInt staticInvocationCu(
  Uint8List script,
  List<int> initialSizes,
  int inputCount,
  int outputCount, [
  FieldSizes fields = const {},
]) {
  final structural = _structuralByte * BigInt.from(script.length);
  final ast = _decode(script);
  if (ast == null) return structural;

  BigInt scan(int op) =>
      op == 0xeb ? _enforcePerOutput * BigInt.from(outputCount) : BigInt.zero;

  BigInt selectorPrice(List<int> prices, _Ins? previous) {
    final idx = _literal(previous);
    if (idx != null && idx >= 0 && idx < prices.length) {
      return BigInt.from(prices[idx]);
    }
    var m = prices.first;
    for (final p in prices) {
      if (p > m) m = p;
    }
    return BigInt.from(m);
  }

  BigInt operationCu(
    int op,
    List<int> operands,
    List<int> results,
    _Ins? previous, {
    _Ins? before,
    _Ins? earlier,
    int? proofBound,
  }) {
    if (op == 0xb5) return _wotsPkCu(previous);
    if (op == 0xb6) return _tweakMerkleCu(previous, proofBound);
    if (op == 0xbd || op == 0xc6) {
      final alg = _literal(previous);
      if (alg == 7 || alg == 8 || alg == 9) {
        // Operands in pop order: algorithm, key, message, signature.
        int bound(int i) => operands.length > i ? operands[i] : _limit;
        return shrincsCu(alg, bound(3), bound(2));
      }
      return selectorPrice(
        op == 0xbd ? _checkDataSigPrices : _checkDataSigVerifyPrices,
        previous,
      );
    }
    if (op == 0xc4 || op == 0xc5) {
      final signatures = _multisigCounts(previous, before)?.signatures;
      final price = op == 0xc4 ? _signaturePrice : _verifySignaturePrice;
      return BigInt.from(price * (signatures ?? _maxMultisigKeys));
    }
    // CHECKDATAMULTISIG(VERIFY): CHECKDATASIG(VERIFY)'s price for the
    // algorithm, once for each of the m signatures (64 when m is not read).
    if (op == 0xfd || op == 0xfe) {
      final alg = _literal(previous);
      final repeats =
          _dataMultisigCounts(previous, before, earlier)?.signatures ??
          _maxMultisigKeys;
      if (alg == 7 || alg == 8 || alg == 9) {
        // Operands in pop order: alg, n, m, key_n..key_1, msg, sig_m..sig_1, bitfield.
        var msgBound = _limit;
        var sigBound = _limit;
        if (operands.length >= repeats + 5) {
          msgBound = operands[operands.length - 2 - repeats];
          sigBound = 0;
          for (
            var i = operands.length - 1 - repeats;
            i < operands.length - 1;
            i++
          ) {
            sigBound = math.max(sigBound, operands[i]);
          }
        }
        return shrincsCu(alg, sigBound, msgBound) * BigInt.from(repeats);
      }
      return selectorPrice(
            op == 0xfd ? _checkDataSigPrices : _checkDataSigVerifyPrices,
            previous,
          ) *
          BigInt.from(repeats);
    }
    final bls = _blsPrices[op];
    if (bls != null) {
      final k = _literal(previous);
      final count = k != null && k >= 1 && k <= bls[2] ? k : bls[2];
      return BigInt.from(bls[0] + bls[1] * count);
    }
    if (op == 0xc0 || op == 0xc1) {
      final cap = op == 0xc0 ? 64 : 256;
      final steps = math.min(cap, (proofBound ?? _limit) ~/ 32);
      return BigInt.from(3) +
          selectorPrice(_merkleStepPrices, previous) * BigInt.from(steps);
    }
    return _charge(op, operands, results) + scan(op);
  }

  BigInt worst(int op, [_Ins? previous, _Ins? before, _Ins? earlier]) {
    var ops = List<int>.filled(6, _limit, growable: true);
    if (op == 0xeb) ops = List<int>.filled(21, _limit, growable: true);
    if (op == 0xc3) {
      ops = [
        ...List<int>.filled(65, _limit),
        _csWidth(64) + 64 * _csWidth(_limit),
      ];
    }
    if (_quadMulOps.contains(op)) {
      final limbs = math.max(1, (math.min(_limit, 1024) + 15) ~/ 16);
      final quad = limbs * limbs;
      if (quad > 1) ops.add((quad - 1) * 16);
    }
    if (op == 0x83 || op == 0xf9 || op == 0xfa) {
      ops.add(
        modularSurcharge(
          op,
          _limit,
          _limit,
          bits: 8 * math.min(_limit, 1024),
          b: _limit,
        ),
      );
    }
    return operationCu(
          op,
          ops,
          List<int>.filled(4, _limit),
          previous,
          before: before,
          earlier: earlier,
        ) +
        (op == 0x7e ? _rollDepthCost(_maxStackItems) : BigInt.zero);
  }

  int clamp(int n) => math.min(math.max(n, _minNumeric), _maxNumeric);
  int limbs(int n) => math.max(1, (math.min(n, _maxNumeric) + 15) ~/ 16);

  (_StackState, BigInt) transfer(
    _Ins ins,
    _StackState state,
    _Ins? previous,
    _Ins? before, [
    _Ins? earlier,
  ]) {
    final op = ins.op;
    if (state is! _KnownState) {
      return (_unknown, worst(op, previous, before, earlier));
    }
    final main = List<int>.of(state.main);
    final alt = List<int>.of(state.alt);
    final operands = <int>[];
    final result = <int>[];
    int? proofBound;
    var rollDepth = 0;

    int pop() {
      if (main.isEmpty) throw const _Underflow();
      final s = main.removeLast();
      operands.add(s);
      return s;
    }

    void push(int s) {
      final v = math.min(s, _limit);
      main.add(v);
      result.add(v);
    }

    void need(int n) {
      if (main.length < n) throw const _Underflow();
    }

    try {
      if (ins.data != null) {
        push(ins.data!.length);
      } else if (op == 0 || (op >= 0x4d && op <= 0x5d)) {
        push(16);
      } else if (op == 0x60 || op == 0x66) {
        // nothing
      } else if (op == 0x70) {
        alt.add(pop());
      } else if (op == 0x71) {
        if (alt.isEmpty) throw const _Underflow();
        final s = alt.removeLast();
        operands.add(s);
        push(s);
      } else if (op == 0x72) {
        pop();
        pop();
      } else if (op == 0x73 || op == 0x74 || op == 0x75) {
        final count = op == 0x74 ? 3 : 2;
        final offset = op == 0x73
            ? 2
            : op == 0x74
            ? 3
            : 4;
        need(offset);
        final slice = main.sublist(
          main.length - offset,
          main.length - offset + count,
        );
        for (final s in slice) {
          push(s);
        }
      } else if (op == 0x76 || op == 0x77) {
        final count = op == 0x76 ? 6 : 4;
        need(count);
        final tail = main.sublist(main.length - count);
        operands.addAll(tail);
        main.replaceRange(main.length - count, main.length, [
          ...tail.sublist(2),
          ...tail.sublist(0, 2),
        ]);
      } else if (op == 0x78) {
        push(16);
      } else if (op == 0x79) {
        pop();
      } else if (op == 0x7a) {
        need(1);
        final top = main.last;
        operands.add(top);
        push(top);
      } else if (op == 0x7b) {
        need(2);
        operands.add(main.removeAt(main.length - 2));
      } else if (op == 0x7c) {
        need(2);
        final v = main[main.length - 2];
        operands.add(v);
        push(v);
      } else if (op == 0x7d || op == 0x7e) {
        pop();
        final index = _literal(previous);
        if (index != null && index >= 0 && index < main.length) {
          rollDepth = index;
          final pos = main.length - 1 - index;
          final chosen = main[pos];
          operands.add(chosen);
          if (op == 0x7d) {
            push(chosen);
          } else {
            push(main.removeAt(pos));
          }
        } else {
          rollDepth = main.isEmpty ? 0 : main.length - 1;
          final largest = main.isEmpty
              ? _limit
              : main.reduce((a, b) => a > b ? a : b);
          operands.add(largest);
          if (op == 0x7d) {
            push(largest);
          } else {
            main.fillRange(0, main.length, largest);
          }
        }
      } else if (op == 0x7f) {
        need(3);
        final t = main.sublist(main.length - 3);
        operands.addAll(t);
        main.replaceRange(main.length - 3, main.length, [t[1], t[2], t[0]]);
      } else if (op == 0x80) {
        need(2);
        final t = main.sublist(main.length - 2);
        operands.addAll(t);
        main.replaceRange(main.length - 2, main.length, [t[1], t[0]]);
      } else if (op == 0x81) {
        need(2);
        final a = main[main.length - 2];
        final b = main[main.length - 1];
        operands.addAll([a, b]);
        main.replaceRange(main.length - 2, main.length, [b, a, b]);
        result.add(b);
      } else if (op == 0x88) {
        final b = pop();
        final a = pop();
        push(a + b);
      } else if (op == 0x89) {
        pop();
        final s = pop();
        push(s);
        push(s);
      } else if (op == 0x8a) {
        pop();
        pop();
        final w = _literal(previous);
        push(w != null && w >= 0 && w <= _limit ? w : _limit);
      } else if (op == 0x8b) {
        push(clamp(pop()));
      } else if (op == 0x8c) {
        need(1);
        operands.add(main.last);
        push(16);
      } else if (op == 0x8d) {
        push(pop());
      } else if (op == 0x8e || op == 0x8f || op == 0x90 || op == 0x93) {
        final b = pop();
        final a = pop();
        final m = math.max(a, b);
        push(m);
        if (op == 0x93) push(m);
      } else if (op == 0x91 || op == 0x92) {
        pop();
        pop();
        if (op == 0x91) push(16);
      } else if (op == 0x94) {
        pop();
        push(pop());
      } else if (op == 0x83) {
        final m = pop(), b = pop(), a = pop();
        operands.add(modularSurcharge(op, a, m, b: b));
        push(clamp(m));
      } else if (op == 0xf9) {
        // A constant exponent just before is priced at its bit length.
        final e = pop(), m = pop(), a = pop();
        operands.add(
          modularSurcharge(
            op,
            a,
            m,
            bits: _literalBits(previous) ?? 8 * math.min(e, _maxNumeric),
          ),
        );
        push(clamp(m));
      } else if (op == 0xfa) {
        final m = pop(), a = pop();
        operands.add(modularSurcharge(op, a, m));
        push(clamp(m));
      } else if (op == 0x97) {
        pop();
        push(_minNumeric);
      } else if (op == 0x95) {
        pop();
        pop();
        final s = pop();
        final n = _literal(previous);
        push(n != null && n >= 0 && n <= _limit ? math.min(n, s) : s);
      } else if (op == 0x96) {
        pop();
        pop();
        final repl = pop();
        final s = pop();
        final n = _literal(previous);
        push(
          n != null && n >= 0 && n <= _limit
              ? math.max(0, s - n) + repl
              : s + repl,
        );
      } else if ((op >= 0x98 && op < 0x9e) || op == 0xb3 || op == 0xb4) {
        final a = pop();
        if (op == 0xb3 || op == 0xb4) {
          final l = limbs(a);
          if (l > 1) operands.add((l * l - 1) * 16);
        }
        push(op == 0x9c || op == 0x9d || op == 0xb3 ? 16 : clamp(a));
      } else if (op == 0x9e ||
          op == 0x9f ||
          op == 0xa0 ||
          op == 0xa1 ||
          op == 0xa2 ||
          op == 0xa3 ||
          (op >= 0xa4 && op < 0xaf)) {
        final b = pop();
        final a = pop();
        final ca = clamp(a);
        final cb = clamp(b);
        if (op == 0xa0 || op == 0xa1 || op == 0xa2) {
          final q = limbs(a) * limbs(b);
          if (q > 1) operands.add((q - 1) * 16);
        }
        if (op == 0xa0) {
          // A product is as wide as it needs to be, up to the sum of its
          // operands' widths, and every later instruction is charged by that.
          push(math.min(_maxMul, ca + cb));
        } else if (op == 0xa3) {
          push(ca);
        } else if (op == 0x9e ||
            op == 0x9f ||
            op == 0xa1 ||
            op == 0xa2 ||
            op == 0xad ||
            op == 0xae) {
          push(math.max(ca, cb));
        } else if (op != 0xa7) {
          push(16);
        }
      } else if (op == 0xaf || op == 0xb0 || op == 0xb1) {
        pop();
        final b = pop();
        final a = pop();
        if (op == 0xaf) {
          push(16);
        } else {
          push(clamp(math.max(a, b)));
          push(16);
        }
      } else if (op == 0xb2) {
        final b = pop();
        final a = pop();
        final q = limbs(a) * limbs(b);
        if (q > 1) operands.add((q - 1) * 16);
        final w = clamp(math.max(a, b));
        push(w);
        push(w);
      } else if (op == 0xb5) {
        for (var i = 0; i < 5; i++) {
          pop();
        }
        final params = _decodeWotsPkParams(_literal(previous));
        push(params?.n ?? 32);
      } else if (op == 0xb6) {
        for (var i = 0; i < 5; i++) {
          final operand = pop();
          if (i == 3) proofBound = operand;
        }
        final params = _decodeTweakMerkleParams(_literal(previous));
        push(params?.n ?? 32);
      } else if (_hashOps.contains(op)) {
        final arity = _hashArity[op] ?? (_zeroArityHashes.contains(op) ? 0 : 1);
        for (var i = 0; i < arity; i++) {
          final operand = pop();
          if ((op == 0xc0 || op == 0xc1) && i == 1) proofBound = operand;
        }
        push(32);
      } else if (op == 0xeb) {
        // Exact only for `<template push> <claim push> ENFORCEOUTPUT`: the
        // template then fixes how many operands are popped. Nothing is pushed.
        final template = before?.data;
        final extra =
            previous != null && previous.op <= 0x5d && template != null
            ? _templateStackOperands(template)
            : null;
        if (extra == null) return (_unknown, worst(op));
        pop(); // claim
        pop(); // template
        for (var i = 0; i < extra; i++) {
          pop();
        }
      } else if (op == 0xc3) {
        final k = _literal(previous);
        if (k == null || k < 0 || k > 64) return (_unknown, worst(op));
        pop();
        var framing = _csWidth(k);
        for (var i = 0; i < k; i++) {
          framing += _csWidth(pop());
        }
        operands.add(framing);
        push(32);
      } else if (op == 0xbb || op == 0xbc) {
        pop();
        pop();
        if (op == 0xbb) push(16);
      } else if (op == 0xc4 || op == 0xc5) {
        final counts = _multisigCounts(previous, before);
        if (counts == null) return (_unknown, worst(op, previous, before));
        // The two counts, all public keys, the selected signatures and the bitfield.
        for (var i = 0; i < counts.keys + counts.signatures + 3; i++) {
          pop();
        }
        if (op == 0xc4) push(16);
      } else if (op == 0xbd || op == 0xc6) {
        pop();
        pop();
        pop();
        pop();
        if (op == 0xbd) push(16);
      } else if (op == 0xfd || op == 0xfe) {
        // bitfield sig_1..sig_m message key_1..key_n N(m) N(n) N(algorithm)
        // -> Boolean (fd) or nothing (fe)
        final counts = _dataMultisigCounts(previous, before, earlier);
        if (counts == null) {
          return (_unknown, worst(op, previous, before, earlier));
        }
        for (var i = 0; i < counts.keys + counts.signatures + 5; i++) {
          pop();
        }
        if (op == 0xfd) push(16);
      } else if (op == 0xf7 || op == 0xf8) {
        // p_1 s_1 .. p_k s_k N(k) -> G1 point (f7); g1_1 g2_1 .. N(k) -> Boolean (f8)
        final k = _literal(previous);
        if (k == null || k < 1 || k > _blsPrices[op]![2]) {
          return (_unknown, worst(op, previous));
        }
        for (var i = 0; i < 2 * k + 1; i++) {
          pop();
        }
        push(op == 0xf7 ? 48 : 16);
      } else if (op == 0xdd) {
        pop();
        pop();
        push(16);
      } else if (op == 0xec) {
        pop();
        push(16);
        push(16);
      } else if (op == 0xed) {
        // STATEVERIFY: Hash32 -> empty; the root is charged at its bound.
        pop();
      } else if (op == 0xf3 || op == 0xf4) {
        // CHECKLOCKTIMEVERIFY, CHECKSEQUENCEVERIFY: N(kind) N(bound) -> empty.
        pop();
        pop();
      } else if (op == 0xdf) {
        pop();
        pop();
        pop();
        push(_limit);
      } else if (op == 0x86) {
        // READCOIN: j field -> item. A literal field just before fixes the
        // item's size; any other field is bounded by the element limit.
        final field = _literal(previous);
        pop();
        pop();
        push(
          field != null && _readCoinNumberFields.contains(field)
              ? 16
              : field != null && _readCoinHashFields.contains(field)
              ? 32
              : _limit,
        );
      } else if (_numericOps.contains(op)) {
        if (_onePopNumeric.contains(op)) pop();
        if (op == 0xe8 || op == 0xe9 || op == 0xea) {
          pop();
          pop();
        }
        push(16);
      } else if (_fieldReadOps.contains(op)) {
        final index = _literal(previous);
        final pops = (op == 0xdb || op == 0xe6)
            ? 2
            : op == 0xf0
            ? 0
            : 1;
        for (var i = 0; i < pops; i++) {
          pop();
        }
        final sizes = fields[op];
        if (op == 0xf0) {
          push(script.length);
        } else if (sizes != null &&
            sizes.isNotEmpty &&
            index != null &&
            index >= 0 &&
            index < sizes.length) {
          push(sizes[index]);
        } else if (sizes != null && sizes.isNotEmpty) {
          push(sizes.reduce((a, b) => a > b ? a : b));
        } else {
          push(_limit);
        }
      } else {
        return (_unknown, worst(op));
      }
    } on _Underflow {
      return (_unknown, worst(op, previous, before, earlier));
    }

    return (
      _KnownState(main, alt),
      operationCu(
            op,
            operands,
            result,
            previous,
            before: before,
            earlier: earlier,
            proofBound: proofBound,
          ) +
          (op == 0x7e ? _rollDepthCost(rollDepth) : BigInt.zero),
    );
  }

  _Charge sequence(
    List<_Node> nodes,
    _StackState state,
    List<_StackState> entries,
  ) {
    _StackState? current = state;
    final exits = <int, _StackState>{};
    var total = BigInt.zero;
    var worstTotal = BigInt.zero;
    _Ins? previous;
    _Ins? before;
    _Ins? earlier;

    for (final node in nodes) {
      final starting = current ?? _unknown;
      late BigInt part;
      late BigInt worstPart;

      switch (node) {
        case _Ins():
          if (node.op == 0x6b || node.op == 0x6d) {
            final popped = node.op == 0x6b ? 1 : 2;
            final _StackState after =
                (starting is! _KnownState || starting.main.length < popped)
                ? _unknown
                : _KnownState(
                    starting.main.sublist(0, starting.main.length - popped),
                    starting.alt,
                  );
            final lit = _literal(previous);
            final targets = (lit == 1 && entries.isNotEmpty)
                ? const [1]
                : [for (var d = 1; d <= entries.length; d++) d];
            for (final depth in targets) {
              final target = entries[entries.length - depth];
              exits[depth] = _merge(
                exits[depth],
                _sameHeight(after, target) ? after : _unknown,
              )!;
            }
            // The depth is charged at the bound of the stack slot it is
            // popped from.
            final depthSize =
                starting is _KnownState && starting.main.isNotEmpty
                ? starting.main.last
                : _limit;
            if (node.op == 0x6b) {
              part = _charge(node.op, [depthSize], const []);
              current = null;
            } else {
              final condSize =
                  (starting is _KnownState && starting.main.length >= 2)
                  ? starting.main[starting.main.length - 2]
                  : _limit;
              part = _charge(node.op, [depthSize, condSize], const []);
              current = current != null ? after : null;
            }
          } else if (node.op == 0x65) {
            final _StackState next =
                (starting is _KnownState && starting.main.isNotEmpty)
                ? _KnownState(
                    starting.main.sublist(0, starting.main.length - 1),
                    starting.alt,
                  )
                : _unknown;
            final topSize =
                (starting is _KnownState && starting.main.isNotEmpty)
                ? starting.main.last
                : _limit;
            part = _charge(node.op, [topSize], const []);
            current = current != null ? next : null;
          } else {
            final (next, p) = transfer(
              node,
              starting,
              previous,
              before,
              earlier,
            );
            part = p;
            current = current != null ? next : null;
          }
          worstPart = worst(node.op, previous, before, earlier);
          earlier = before;
          before = previous;
          previous = node;

        case _CondNode():
          final condSize = (starting is _KnownState && starting.main.isNotEmpty)
              ? starting.main.last
              : _limit;
          final _StackState arm =
              (starting is _KnownState && starting.main.isNotEmpty)
              ? _KnownState(
                  starting.main.sublist(0, starting.main.length - 1),
                  starting.alt,
                )
              : _unknown;
          final left = sequence(node.thenNodes, arm, entries);
          final right = sequence(node.otherwiseNodes, arm, entries);
          final elseCu = node.hasElse
              ? _charge(0x63, const [], const [])
              : BigInt.zero;
          part =
              _charge(node.cond, [condSize], const []) +
              _charge(0x64, const [], const []) +
              elseCu +
              (left.cost > right.cost ? left.cost : right.cost);
          worstPart =
              _charge(
                node.cond,
                List<int>.filled(6, _limit),
                List<int>.filled(4, _limit),
              ) +
              _charge(0x64, const [], const []) +
              elseCu +
              (left.worst > right.worst ? left.worst : right.worst);
          current = current != null ? _merge(left.state, right.state) : null;
          for (final source in [left.exits, right.exits]) {
            for (final e in source.entries) {
              exits[e.key] = _merge(exits[e.key], e.value)!;
            }
          }
          previous = null;
          before = null;
          earlier = null;

        case _LoopNode():
          final countSize =
              (starting is _KnownState && starting.main.isNotEmpty)
              ? clamp(starting.main.last)
              : _maxNumeric;
          final _StackState entry =
              (starting is _KnownState && starting.main.isNotEmpty)
              ? _KnownState(
                  starting.main.sublist(0, starting.main.length - 1),
                  starting.alt,
                )
              : _unknown;
          final int? lit;
          if (previous != null &&
              previous.data == null &&
              previous.op == 0xc9) {
            lit = inputCount;
          } else if (previous != null &&
              previous.data == null &&
              previous.op == 0xca) {
            lit = outputCount;
          } else {
            lit = _literal(previous);
          }
          final bound = (lit != null && lit >= 0 && lit <= 256) ? lit : 256;
          final _StackState start = entry is _KnownState
              ? _KnownState([...entry.main, 16], entry.alt)
              : _unknown;
          final inner = [...entries, entry];
          var body = sequence(node.body, start, inner);
          final localBreak = body.exits[1];
          final joined = _merge(body.state, localBreak);
          _StackState? post;

          _Charge blowUp(_Charge b) => _Charge(b.worst, _unknown, {
            for (final d in b.exits.keys) d: _unknown,
          }, b.worst);

          if (joined != null && _sameHeight(joined, entry)) {
            final j = joined as _KnownState;
            final e = entry as _KnownState;
            final widened = _KnownState(
              [
                for (var i = 0; i < j.main.length; i++)
                  j.main[i] > e.main[i] ? _limit : e.main[i],
              ],
              [
                for (var i = 0; i < j.alt.length; i++)
                  j.alt[i] > e.alt[i] ? _limit : e.alt[i],
              ],
            );
            final second = sequence(
              node.body,
              _KnownState([...widened.main, 16], widened.alt),
              inner,
            );
            final secondJoined = _merge(second.state, second.exits[1]);
            var withinWidened = false;
            if (secondJoined is _KnownState &&
                _sameHeight(secondJoined, widened)) {
              withinWidened = true;
              for (var i = 0; i < secondJoined.main.length; i++) {
                if (secondJoined.main[i] > widened.main[i]) {
                  withinWidened = false;
                  break;
                }
              }
              if (withinWidened) {
                for (var i = 0; i < secondJoined.alt.length; i++) {
                  if (secondJoined.alt[i] > widened.alt[i]) {
                    withinWidened = false;
                    break;
                  }
                }
              }
            }
            if (withinWidened) {
              body = second;
              post = _merge(entry, secondJoined);
            } else {
              body = blowUp(second);
              post = _unknown;
            }
          } else if (joined == null) {
            post = _merge(entry, localBreak);
          } else {
            body = blowUp(body);
            post = _unknown;
          }

          part =
              _charge(0x69, [countSize], const []) +
              BigInt.from(bound) *
                  (_charge(0x6a, const [], const []) + body.cost);
          worstPart =
              _charge(
                0x69,
                List<int>.filled(6, _limit),
                List<int>.filled(4, _limit),
              ) +
              BigInt.from(bound) *
                  (_charge(0x6a, const [], const []) + body.worst);
          current = current != null ? post : null;
          for (final e in body.exits.entries) {
            if (e.key > 1) {
              exits[e.key - 1] = _merge(exits[e.key - 1], e.value)!;
            }
          }
          previous = null;
          before = null;
          earlier = null;
      }

      total += part;
      worstTotal += worstPart;
    }

    return _Charge(total, current, exits, worstTotal);
  }

  final sizes = [for (final s in initialSizes) math.min(s, _limit)];
  return structural +
      sequence(ast, _KnownState(sizes, const []), const []).cost;
}
