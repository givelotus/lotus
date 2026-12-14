// This is a generated file - do not edit.
//
// Generated from lotus_index.proto.

// @dart = 3.3

// ignore_for_file: annotate_overrides, camel_case_types, comment_references
// ignore_for_file: constant_identifier_names
// ignore_for_file: curly_braces_in_flow_control_structures
// ignore_for_file: deprecated_member_use_from_same_package, library_prefixes
// ignore_for_file: non_constant_identifier_names, prefer_relative_imports

import 'dart:core' as $core;

import 'package:fixnum/fixnum.dart' as $fixnum;
import 'package:protobuf/protobuf.dart' as $pb;

import 'chronik.pbenum.dart' as $0;

export 'package:protobuf/protobuf.dart' show GeneratedMessageGenericExtensions;

/// Confirmed-index anchor (block ID + height).
class LotusAnchor extends $pb.GeneratedMessage {
  factory LotusAnchor({
    $core.List<$core.int>? blockId,
    $fixnum.Int64? height,
  }) {
    final result = LotusAnchor._();
    if (blockId != null) result.blockId = blockId;
    if (height != null) result.height = height;
    return result;
  }

  LotusAnchor._();

  factory LotusAnchor.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAnchor()..mergeFromBuffer(data, registry);
  factory LotusAnchor.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAnchor()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAnchor',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAnchor.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'blockId', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(2, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAnchor clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAnchor copyWith(void Function(LotusAnchor) updates) =>
      super.copyWith((message) => updates(message as LotusAnchor))
          as LotusAnchor;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusAnchor() / LotusAnchor.new instead')
  static LotusAnchor create() => LotusAnchor._();
  static $pb.GeneratedMessage $_createMessage() => LotusAnchor._();
  @$core.override
  LotusAnchor createEmptyInstance() => LotusAnchor._();
  @$core.pragma('dart2js:noInline')
  static LotusAnchor getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusAnchor>(
          LotusAnchor.$_createMessage);
  static LotusAnchor? _defaultInstance;

  /// 32-byte block ID in native wire order.
  @$pb.TagNumber(1)
  $core.List<$core.int> get blockId => $_getN(0);
  @$pb.TagNumber(1)
  set blockId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasBlockId() => $_has(0);
  @$pb.TagNumber(1)
  void clearBlockId() => $_clearField(1);

  /// Block height in the canonical chain.
  @$pb.TagNumber(2)
  $fixnum.Int64 get height => $_getI64(1);
  @$pb.TagNumber(2)
  set height($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasHeight() => $_has(1);
  @$pb.TagNumber(2)
  void clearHeight() => $_clearField(2);
}

/// Chain binding identifying the indexed network and header profile.
class LotusBinding extends $pb.GeneratedMessage {
  factory LotusBinding({
    $core.List<$core.int>? chainId,
    $core.List<$core.int>? genesis,
    $core.List<$core.int>? profileId,
  }) {
    final result = LotusBinding._();
    if (chainId != null) result.chainId = chainId;
    if (genesis != null) result.genesis = genesis;
    if (profileId != null) result.profileId = profileId;
    return result;
  }

  LotusBinding._();

  factory LotusBinding.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBinding()..mergeFromBuffer(data, registry);
  factory LotusBinding.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBinding()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBinding',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBinding.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'chainId', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        2, _omitFieldNames ? '' : 'genesis', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        3, _omitFieldNames ? '' : 'profileId', $pb.PbFieldType.OY)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBinding clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBinding copyWith(void Function(LotusBinding) updates) =>
      super.copyWith((message) => updates(message as LotusBinding))
          as LotusBinding;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusBinding() / LotusBinding.new instead')
  static LotusBinding create() => LotusBinding._();
  static $pb.GeneratedMessage $_createMessage() => LotusBinding._();
  @$core.override
  LotusBinding createEmptyInstance() => LotusBinding._();
  @$core.pragma('dart2js:noInline')
  static LotusBinding getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusBinding>(
          LotusBinding.$_createMessage);
  static LotusBinding? _defaultInstance;

  /// 32-byte chain ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get chainId => $_getN(0);
  @$pb.TagNumber(1)
  set chainId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasChainId() => $_has(0);
  @$pb.TagNumber(1)
  void clearChainId() => $_clearField(1);

  /// 32-byte genesis block ID.
  @$pb.TagNumber(2)
  $core.List<$core.int> get genesis => $_getN(1);
  @$pb.TagNumber(2)
  set genesis($core.List<$core.int> value) => $_setBytes(1, value);
  @$pb.TagNumber(2)
  $core.bool hasGenesis() => $_has(1);
  @$pb.TagNumber(2)
  void clearGenesis() => $_clearField(2);

  /// 32-byte header profile ID.
  @$pb.TagNumber(3)
  $core.List<$core.int> get profileId => $_getN(2);
  @$pb.TagNumber(3)
  set profileId($core.List<$core.int> value) => $_setBytes(2, value);
  @$pb.TagNumber(3)
  $core.bool hasProfileId() => $_has(2);
  @$pb.TagNumber(3)
  void clearProfileId() => $_clearField(3);
}

/// Coherent authoritative snapshot observation.
class LotusSnapshot extends $pb.GeneratedMessage {
  factory LotusSnapshot({
    $core.List<$core.int>? chainId,
    $core.List<$core.int>? genesis,
    $core.List<$core.int>? profileId,
    $core.List<$core.int>? tip,
    $fixnum.Int64? height,
    $core.List<$core.int>? serviceEpoch,
    $fixnum.Int64? generation,
  }) {
    final result = LotusSnapshot._();
    if (chainId != null) result.chainId = chainId;
    if (genesis != null) result.genesis = genesis;
    if (profileId != null) result.profileId = profileId;
    if (tip != null) result.tip = tip;
    if (height != null) result.height = height;
    if (serviceEpoch != null) result.serviceEpoch = serviceEpoch;
    if (generation != null) result.generation = generation;
    return result;
  }

  LotusSnapshot._();

  factory LotusSnapshot.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusSnapshot()..mergeFromBuffer(data, registry);
  factory LotusSnapshot.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusSnapshot()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusSnapshot',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusSnapshot.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'chainId', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        2, _omitFieldNames ? '' : 'genesis', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        3, _omitFieldNames ? '' : 'profileId', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        4, _omitFieldNames ? '' : 'tip', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(5, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$core.List<$core.int>>(
        6, _omitFieldNames ? '' : 'serviceEpoch', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(
        7, _omitFieldNames ? '' : 'generation', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusSnapshot clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusSnapshot copyWith(void Function(LotusSnapshot) updates) =>
      super.copyWith((message) => updates(message as LotusSnapshot))
          as LotusSnapshot;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusSnapshot() / LotusSnapshot.new instead')
  static LotusSnapshot create() => LotusSnapshot._();
  static $pb.GeneratedMessage $_createMessage() => LotusSnapshot._();
  @$core.override
  LotusSnapshot createEmptyInstance() => LotusSnapshot._();
  @$core.pragma('dart2js:noInline')
  static LotusSnapshot getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusSnapshot>(
          LotusSnapshot.$_createMessage);
  static LotusSnapshot? _defaultInstance;

  /// 32-byte chain ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get chainId => $_getN(0);
  @$pb.TagNumber(1)
  set chainId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasChainId() => $_has(0);
  @$pb.TagNumber(1)
  void clearChainId() => $_clearField(1);

  /// 32-byte genesis block ID.
  @$pb.TagNumber(2)
  $core.List<$core.int> get genesis => $_getN(1);
  @$pb.TagNumber(2)
  set genesis($core.List<$core.int> value) => $_setBytes(1, value);
  @$pb.TagNumber(2)
  $core.bool hasGenesis() => $_has(1);
  @$pb.TagNumber(2)
  void clearGenesis() => $_clearField(2);

  /// 32-byte header profile ID.
  @$pb.TagNumber(3)
  $core.List<$core.int> get profileId => $_getN(2);
  @$pb.TagNumber(3)
  set profileId($core.List<$core.int> value) => $_setBytes(2, value);
  @$pb.TagNumber(3)
  $core.bool hasProfileId() => $_has(2);
  @$pb.TagNumber(3)
  void clearProfileId() => $_clearField(3);

  /// 32-byte tip block ID.
  @$pb.TagNumber(4)
  $core.List<$core.int> get tip => $_getN(3);
  @$pb.TagNumber(4)
  set tip($core.List<$core.int> value) => $_setBytes(3, value);
  @$pb.TagNumber(4)
  $core.bool hasTip() => $_has(3);
  @$pb.TagNumber(4)
  void clearTip() => $_clearField(4);

  /// Tip block height.
  @$pb.TagNumber(5)
  $fixnum.Int64 get height => $_getI64(4);
  @$pb.TagNumber(5)
  set height($fixnum.Int64 value) => $_setInt64(4, value);
  @$pb.TagNumber(5)
  $core.bool hasHeight() => $_has(4);
  @$pb.TagNumber(5)
  void clearHeight() => $_clearField(5);

  /// 16-byte per-service-open entropy.
  @$pb.TagNumber(6)
  $core.List<$core.int> get serviceEpoch => $_getN(5);
  @$pb.TagNumber(6)
  set serviceEpoch($core.List<$core.int> value) => $_setBytes(5, value);
  @$pb.TagNumber(6)
  $core.bool hasServiceEpoch() => $_has(5);
  @$pb.TagNumber(6)
  void clearServiceEpoch() => $_clearField(6);

  /// Monotonic authoritative observation generation.
  @$pb.TagNumber(7)
  $fixnum.Int64 get generation => $_getI64(6);
  @$pb.TagNumber(7)
  set generation($fixnum.Int64 value) => $_setInt64(6, value);
  @$pb.TagNumber(7)
  $core.bool hasGeneration() => $_has(6);
  @$pb.TagNumber(7)
  void clearGeneration() => $_clearField(7);
}

/// Canonical confirmed height coverage.
class LotusCoverage extends $pb.GeneratedMessage {
  factory LotusCoverage({
    $fixnum.Int64? fromHeight,
    $fixnum.Int64? throughHeight,
    $core.bool? complete,
    $core.String? scope,
  }) {
    final result = LotusCoverage._();
    if (fromHeight != null) result.fromHeight = fromHeight;
    if (throughHeight != null) result.throughHeight = throughHeight;
    if (complete != null) result.complete = complete;
    if (scope != null) result.scope = scope;
    return result;
  }

  LotusCoverage._();

  factory LotusCoverage.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusCoverage()..mergeFromBuffer(data, registry);
  factory LotusCoverage.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusCoverage()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusCoverage',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusCoverage.$_createMessage)
    ..a<$fixnum.Int64>(
        1, _omitFieldNames ? '' : 'fromHeight', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        2, _omitFieldNames ? '' : 'throughHeight', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aOB(3, _omitFieldNames ? '' : 'complete')
    ..aOS(4, _omitFieldNames ? '' : 'scope')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusCoverage clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusCoverage copyWith(void Function(LotusCoverage) updates) =>
      super.copyWith((message) => updates(message as LotusCoverage))
          as LotusCoverage;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusCoverage() / LotusCoverage.new instead')
  static LotusCoverage create() => LotusCoverage._();
  static $pb.GeneratedMessage $_createMessage() => LotusCoverage._();
  @$core.override
  LotusCoverage createEmptyInstance() => LotusCoverage._();
  @$core.pragma('dart2js:noInline')
  static LotusCoverage getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusCoverage>(
          LotusCoverage.$_createMessage);
  static LotusCoverage? _defaultInstance;

  /// First covered height (0).
  @$pb.TagNumber(1)
  $fixnum.Int64 get fromHeight => $_getI64(0);
  @$pb.TagNumber(1)
  set fromHeight($fixnum.Int64 value) => $_setInt64(0, value);
  @$pb.TagNumber(1)
  $core.bool hasFromHeight() => $_has(0);
  @$pb.TagNumber(1)
  void clearFromHeight() => $_clearField(1);

  /// Highest covered height.
  @$pb.TagNumber(2)
  $fixnum.Int64 get throughHeight => $_getI64(1);
  @$pb.TagNumber(2)
  set throughHeight($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasThroughHeight() => $_has(1);
  @$pb.TagNumber(2)
  void clearThroughHeight() => $_clearField(2);

  /// Whether the index is complete through `through_height`.
  @$pb.TagNumber(3)
  $core.bool get complete => $_getBF(2);
  @$pb.TagNumber(3)
  set complete($core.bool value) => $_setBool(2, value);
  @$pb.TagNumber(3)
  $core.bool hasComplete() => $_has(2);
  @$pb.TagNumber(3)
  void clearComplete() => $_clearField(3);

  /// Coverage scope (e.g. "canonical_confirmed").
  @$pb.TagNumber(4)
  $core.String get scope => $_getSZ(3);
  @$pb.TagNumber(4)
  set scope($core.String value) => $_setString(3, value);
  @$pb.TagNumber(4)
  $core.bool hasScope() => $_has(3);
  @$pb.TagNumber(4)
  void clearScope() => $_clearField(4);
}

/// Canonical error envelope for all Lotus confirmed-index routes.
class LotusError extends $pb.GeneratedMessage {
  factory LotusError({
    $core.String? code,
    $core.String? message,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
  }) {
    final result = LotusError._();
    if (code != null) result.code = code;
    if (message != null) result.message = message;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    return result;
  }

  LotusError._();

  factory LotusError.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusError()..mergeFromBuffer(data, registry);
  factory LotusError.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusError()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusError',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusError.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'code')
    ..aOS(2, _omitFieldNames ? '' : 'message')
    ..aOM<LotusSnapshot>(3, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(4, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusError clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusError copyWith(void Function(LotusError) updates) =>
      super.copyWith((message) => updates(message as LotusError)) as LotusError;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusError() / LotusError.new instead')
  static LotusError create() => LotusError._();
  static $pb.GeneratedMessage $_createMessage() => LotusError._();
  @$core.override
  LotusError createEmptyInstance() => LotusError._();
  @$core.pragma('dart2js:noInline')
  static LotusError getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusError>(LotusError.$_createMessage);
  static LotusError? _defaultInstance;

  /// Machine-readable error code (e.g. "invalid_request", "not_in_covered_chain",
  /// "stale_snapshot", "stale_cursor", "record_limit", "request_limit",
  /// "invalid_range", "invalid_cursor", "invalid_limits", "index_unavailable").
  @$pb.TagNumber(1)
  $core.String get code => $_getSZ(0);
  @$pb.TagNumber(1)
  set code($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasCode() => $_has(0);
  @$pb.TagNumber(1)
  void clearCode() => $_clearField(1);

  /// Human-readable description of the error.
  @$pb.TagNumber(2)
  $core.String get message => $_getSZ(1);
  @$pb.TagNumber(2)
  set message($core.String value) => $_setString(1, value);
  @$pb.TagNumber(2)
  $core.bool hasMessage() => $_has(1);
  @$pb.TagNumber(2)
  void clearMessage() => $_clearField(2);

  /// Authoritative snapshot at the time of the error, if available.
  @$pb.TagNumber(3)
  LotusSnapshot get snapshot => $_getN(2);
  @$pb.TagNumber(3)
  set snapshot(LotusSnapshot value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasSnapshot() => $_has(2);
  @$pb.TagNumber(3)
  void clearSnapshot() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusSnapshot ensureSnapshot() => $_ensure(2);

  /// Index coverage at the time of the error, if available.
  @$pb.TagNumber(4)
  LotusCoverage get coverage => $_getN(3);
  @$pb.TagNumber(4)
  set coverage(LotusCoverage value) => $_setField(4, value);
  @$pb.TagNumber(4)
  $core.bool hasCoverage() => $_has(3);
  @$pb.TagNumber(4)
  void clearCoverage() => $_clearField(4);
  @$pb.TagNumber(4)
  LotusCoverage ensureCoverage() => $_ensure(3);
}

/// Feature capability flags reported by GET /status.
class LotusCapabilities extends $pb.GeneratedMessage {
  factory LotusCapabilities({
    $core.bool? blocks,
    $core.bool? transactions,
    $core.bool? transactionWire,
    $core.bool? outputs,
    $core.bool? assets,
    $core.bool? assetEvents,
    $core.bool? branches,
    $core.bool? acceptedPool,
    $core.bool? detachedHistory,
    $core.bool? finality,
  }) {
    final result = LotusCapabilities._();
    if (blocks != null) result.blocks = blocks;
    if (transactions != null) result.transactions = transactions;
    if (transactionWire != null) result.transactionWire = transactionWire;
    if (outputs != null) result.outputs = outputs;
    if (assets != null) result.assets = assets;
    if (assetEvents != null) result.assetEvents = assetEvents;
    if (branches != null) result.branches = branches;
    if (acceptedPool != null) result.acceptedPool = acceptedPool;
    if (detachedHistory != null) result.detachedHistory = detachedHistory;
    if (finality != null) result.finality = finality;
    return result;
  }

  LotusCapabilities._();

  factory LotusCapabilities.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusCapabilities()..mergeFromBuffer(data, registry);
  factory LotusCapabilities.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusCapabilities()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusCapabilities',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusCapabilities.$_createMessage)
    ..aOB(1, _omitFieldNames ? '' : 'blocks')
    ..aOB(2, _omitFieldNames ? '' : 'transactions')
    ..aOB(3, _omitFieldNames ? '' : 'transactionWire')
    ..aOB(4, _omitFieldNames ? '' : 'outputs')
    ..aOB(5, _omitFieldNames ? '' : 'assets')
    ..aOB(6, _omitFieldNames ? '' : 'assetEvents')
    ..aOB(7, _omitFieldNames ? '' : 'branches')
    ..aOB(8, _omitFieldNames ? '' : 'acceptedPool')
    ..aOB(9, _omitFieldNames ? '' : 'detachedHistory')
    ..aOB(10, _omitFieldNames ? '' : 'finality')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusCapabilities clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusCapabilities copyWith(void Function(LotusCapabilities) updates) =>
      super.copyWith((message) => updates(message as LotusCapabilities))
          as LotusCapabilities;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusCapabilities() / LotusCapabilities.new instead')
  static LotusCapabilities create() => LotusCapabilities._();
  static $pb.GeneratedMessage $_createMessage() => LotusCapabilities._();
  @$core.override
  LotusCapabilities createEmptyInstance() => LotusCapabilities._();
  @$core.pragma('dart2js:noInline')
  static LotusCapabilities getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusCapabilities>(
          LotusCapabilities.$_createMessage);
  static LotusCapabilities? _defaultInstance;

  @$pb.TagNumber(1)
  $core.bool get blocks => $_getBF(0);
  @$pb.TagNumber(1)
  set blocks($core.bool value) => $_setBool(0, value);
  @$pb.TagNumber(1)
  $core.bool hasBlocks() => $_has(0);
  @$pb.TagNumber(1)
  void clearBlocks() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.bool get transactions => $_getBF(1);
  @$pb.TagNumber(2)
  set transactions($core.bool value) => $_setBool(1, value);
  @$pb.TagNumber(2)
  $core.bool hasTransactions() => $_has(1);
  @$pb.TagNumber(2)
  void clearTransactions() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.bool get transactionWire => $_getBF(2);
  @$pb.TagNumber(3)
  set transactionWire($core.bool value) => $_setBool(2, value);
  @$pb.TagNumber(3)
  $core.bool hasTransactionWire() => $_has(2);
  @$pb.TagNumber(3)
  void clearTransactionWire() => $_clearField(3);

  @$pb.TagNumber(4)
  $core.bool get outputs => $_getBF(3);
  @$pb.TagNumber(4)
  set outputs($core.bool value) => $_setBool(3, value);
  @$pb.TagNumber(4)
  $core.bool hasOutputs() => $_has(3);
  @$pb.TagNumber(4)
  void clearOutputs() => $_clearField(4);

  @$pb.TagNumber(5)
  $core.bool get assets => $_getBF(4);
  @$pb.TagNumber(5)
  set assets($core.bool value) => $_setBool(4, value);
  @$pb.TagNumber(5)
  $core.bool hasAssets() => $_has(4);
  @$pb.TagNumber(5)
  void clearAssets() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get assetEvents => $_getBF(5);
  @$pb.TagNumber(6)
  set assetEvents($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasAssetEvents() => $_has(5);
  @$pb.TagNumber(6)
  void clearAssetEvents() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.bool get branches => $_getBF(6);
  @$pb.TagNumber(7)
  set branches($core.bool value) => $_setBool(6, value);
  @$pb.TagNumber(7)
  $core.bool hasBranches() => $_has(6);
  @$pb.TagNumber(7)
  void clearBranches() => $_clearField(7);

  @$pb.TagNumber(8)
  $core.bool get acceptedPool => $_getBF(7);
  @$pb.TagNumber(8)
  set acceptedPool($core.bool value) => $_setBool(7, value);
  @$pb.TagNumber(8)
  $core.bool hasAcceptedPool() => $_has(7);
  @$pb.TagNumber(8)
  void clearAcceptedPool() => $_clearField(8);

  @$pb.TagNumber(9)
  $core.bool get detachedHistory => $_getBF(8);
  @$pb.TagNumber(9)
  set detachedHistory($core.bool value) => $_setBool(8, value);
  @$pb.TagNumber(9)
  $core.bool hasDetachedHistory() => $_has(8);
  @$pb.TagNumber(9)
  void clearDetachedHistory() => $_clearField(9);

  @$pb.TagNumber(10)
  $core.bool get finality => $_getBF(9);
  @$pb.TagNumber(10)
  set finality($core.bool value) => $_setBool(9, value);
  @$pb.TagNumber(10)
  $core.bool hasFinality() => $_has(9);
  @$pb.TagNumber(10)
  void clearFinality() => $_clearField(10);
}

/// Server-enforced request/response limits reported by GET /status.
class LotusLimits extends $pb.GeneratedMessage {
  factory LotusLimits({
    $fixnum.Int64? requestBytes,
    $fixnum.Int64? responseBytes,
    $fixnum.Int64? pageSize,
    $fixnum.Int64? cursorBytes,
    $fixnum.Int64? wireChunkBytes,
    $fixnum.Int64? examinedRecords,
    $fixnum.Int64? keyReads,
  }) {
    final result = LotusLimits._();
    if (requestBytes != null) result.requestBytes = requestBytes;
    if (responseBytes != null) result.responseBytes = responseBytes;
    if (pageSize != null) result.pageSize = pageSize;
    if (cursorBytes != null) result.cursorBytes = cursorBytes;
    if (wireChunkBytes != null) result.wireChunkBytes = wireChunkBytes;
    if (examinedRecords != null) result.examinedRecords = examinedRecords;
    if (keyReads != null) result.keyReads = keyReads;
    return result;
  }

  LotusLimits._();

  factory LotusLimits.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusLimits()..mergeFromBuffer(data, registry);
  factory LotusLimits.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusLimits()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusLimits',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusLimits.$_createMessage)
    ..a<$fixnum.Int64>(
        1, _omitFieldNames ? '' : 'requestBytes', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        2, _omitFieldNames ? '' : 'responseBytes', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        3, _omitFieldNames ? '' : 'pageSize', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        4, _omitFieldNames ? '' : 'cursorBytes', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        5, _omitFieldNames ? '' : 'wireChunkBytes', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        6, _omitFieldNames ? '' : 'examinedRecords', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        7, _omitFieldNames ? '' : 'keyReads', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusLimits clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusLimits copyWith(void Function(LotusLimits) updates) =>
      super.copyWith((message) => updates(message as LotusLimits))
          as LotusLimits;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusLimits() / LotusLimits.new instead')
  static LotusLimits create() => LotusLimits._();
  static $pb.GeneratedMessage $_createMessage() => LotusLimits._();
  @$core.override
  LotusLimits createEmptyInstance() => LotusLimits._();
  @$core.pragma('dart2js:noInline')
  static LotusLimits getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusLimits>(
          LotusLimits.$_createMessage);
  static LotusLimits? _defaultInstance;

  @$pb.TagNumber(1)
  $fixnum.Int64 get requestBytes => $_getI64(0);
  @$pb.TagNumber(1)
  set requestBytes($fixnum.Int64 value) => $_setInt64(0, value);
  @$pb.TagNumber(1)
  $core.bool hasRequestBytes() => $_has(0);
  @$pb.TagNumber(1)
  void clearRequestBytes() => $_clearField(1);

  @$pb.TagNumber(2)
  $fixnum.Int64 get responseBytes => $_getI64(1);
  @$pb.TagNumber(2)
  set responseBytes($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasResponseBytes() => $_has(1);
  @$pb.TagNumber(2)
  void clearResponseBytes() => $_clearField(2);

  @$pb.TagNumber(3)
  $fixnum.Int64 get pageSize => $_getI64(2);
  @$pb.TagNumber(3)
  set pageSize($fixnum.Int64 value) => $_setInt64(2, value);
  @$pb.TagNumber(3)
  $core.bool hasPageSize() => $_has(2);
  @$pb.TagNumber(3)
  void clearPageSize() => $_clearField(3);

  @$pb.TagNumber(4)
  $fixnum.Int64 get cursorBytes => $_getI64(3);
  @$pb.TagNumber(4)
  set cursorBytes($fixnum.Int64 value) => $_setInt64(3, value);
  @$pb.TagNumber(4)
  $core.bool hasCursorBytes() => $_has(3);
  @$pb.TagNumber(4)
  void clearCursorBytes() => $_clearField(4);

  @$pb.TagNumber(5)
  $fixnum.Int64 get wireChunkBytes => $_getI64(4);
  @$pb.TagNumber(5)
  set wireChunkBytes($fixnum.Int64 value) => $_setInt64(4, value);
  @$pb.TagNumber(5)
  $core.bool hasWireChunkBytes() => $_has(4);
  @$pb.TagNumber(5)
  void clearWireChunkBytes() => $_clearField(5);

  @$pb.TagNumber(6)
  $fixnum.Int64 get examinedRecords => $_getI64(5);
  @$pb.TagNumber(6)
  set examinedRecords($fixnum.Int64 value) => $_setInt64(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExaminedRecords() => $_has(5);
  @$pb.TagNumber(6)
  void clearExaminedRecords() => $_clearField(6);

  @$pb.TagNumber(7)
  $fixnum.Int64 get keyReads => $_getI64(6);
  @$pb.TagNumber(7)
  set keyReads($fixnum.Int64 value) => $_setInt64(6, value);
  @$pb.TagNumber(7)
  $core.bool hasKeyReads() => $_has(6);
  @$pb.TagNumber(7)
  void clearKeyReads() => $_clearField(7);
}

/// Relay fee rate for a transaction entering the next block.
class LotusFeeRate extends $pb.GeneratedMessage {
  factory LotusFeeRate({
    $fixnum.Int64? atomsPerKcu,
    $fixnum.Int64? height,
    $fixnum.Int64? floorAtomsPerKcu,
    $core.List<$core.int>? blockId,
  }) {
    final result = LotusFeeRate._();
    if (atomsPerKcu != null) result.atomsPerKcu = atomsPerKcu;
    if (height != null) result.height = height;
    if (floorAtomsPerKcu != null) result.floorAtomsPerKcu = floorAtomsPerKcu;
    if (blockId != null) result.blockId = blockId;
    return result;
  }

  LotusFeeRate._();

  factory LotusFeeRate.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusFeeRate()..mergeFromBuffer(data, registry);
  factory LotusFeeRate.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusFeeRate()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusFeeRate',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusFeeRate.$_createMessage)
    ..a<$fixnum.Int64>(
        1, _omitFieldNames ? '' : 'atomsPerKcu', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(2, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        3, _omitFieldNames ? '' : 'floorAtomsPerKcu', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$core.List<$core.int>>(
        4, _omitFieldNames ? '' : 'blockId', $pb.PbFieldType.OY)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusFeeRate clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusFeeRate copyWith(void Function(LotusFeeRate) updates) =>
      super.copyWith((message) => updates(message as LotusFeeRate))
          as LotusFeeRate;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusFeeRate() / LotusFeeRate.new instead')
  static LotusFeeRate create() => LotusFeeRate._();
  static $pb.GeneratedMessage $_createMessage() => LotusFeeRate._();
  @$core.override
  LotusFeeRate createEmptyInstance() => LotusFeeRate._();
  @$core.pragma('dart2js:noInline')
  static LotusFeeRate getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusFeeRate>(
          LotusFeeRate.$_createMessage);
  static LotusFeeRate? _defaultInstance;

  /// Atoms per 1,000 cost units.
  @$pb.TagNumber(1)
  $fixnum.Int64 get atomsPerKcu => $_getI64(0);
  @$pb.TagNumber(1)
  set atomsPerKcu($fixnum.Int64 value) => $_setInt64(0, value);
  @$pb.TagNumber(1)
  $core.bool hasAtomsPerKcu() => $_has(0);
  @$pb.TagNumber(1)
  void clearAtomsPerKcu() => $_clearField(1);

  /// Height of the tip the rate was computed on.
  @$pb.TagNumber(2)
  $fixnum.Int64 get height => $_getI64(1);
  @$pb.TagNumber(2)
  set height($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasHeight() => $_has(1);
  @$pb.TagNumber(2)
  void clearHeight() => $_clearField(2);

  /// The floor rate of the same tip, in atoms per 1,000 cost units. A
  /// transaction's fee beyond its token burn is its cost at
  /// atoms_per_kcu, less the dust limit for each coin it removes, and
  /// never less than its cost at this rate. Both products round up.
  @$pb.TagNumber(3)
  $fixnum.Int64 get floorAtomsPerKcu => $_getI64(2);
  @$pb.TagNumber(3)
  set floorAtomsPerKcu($fixnum.Int64 value) => $_setInt64(2, value);
  @$pb.TagNumber(3)
  $core.bool hasFloorAtomsPerKcu() => $_has(2);
  @$pb.TagNumber(3)
  void clearFloorAtomsPerKcu() => $_clearField(3);

  /// 32-byte block ID (digest bytes) of the tip at `height`: the block the
  /// rate was computed on. Read with the rate and the height from one tip.
  @$pb.TagNumber(4)
  $core.List<$core.int> get blockId => $_getN(3);
  @$pb.TagNumber(4)
  set blockId($core.List<$core.int> value) => $_setBytes(3, value);
  @$pb.TagNumber(4)
  $core.bool hasBlockId() => $_has(3);
  @$pb.TagNumber(4)
  void clearBlockId() => $_clearField(4);
}

/// How long coins live on this network, and what a wallet needs to turn an
/// expiry height into a time. A coin that is not a coinbase lives min_blocks
/// plus one block for each multiple of the rent its fee share covers, up to
/// max_blocks: its fee share is its creating transaction's fee divided by the
/// number of coins that transaction created, and the rent is
/// LotusStatusResponse.rent_atoms_per_block_q32 / 2^32 atoms for the block
/// that creates it. A coinbase coin lives max_blocks. Until its expiry height
/// (LotusOutputRecord.expiry_height) only a coin's own script can spend it;
/// from that height on, anyone may, with an expired-spend input. A wallet
/// keeps its coins by spending them to itself before then.
class LotusCoinLifespan extends $pb.GeneratedMessage {
  factory LotusCoinLifespan({
    $fixnum.Int64? height,
    $core.int? targetBlockIntervalSeconds,
    $fixnum.Int64? minBlocks,
    $fixnum.Int64? maxBlocks,
  }) {
    final result = LotusCoinLifespan._();
    if (height != null) result.height = height;
    if (targetBlockIntervalSeconds != null)
      result.targetBlockIntervalSeconds = targetBlockIntervalSeconds;
    if (minBlocks != null) result.minBlocks = minBlocks;
    if (maxBlocks != null) result.maxBlocks = maxBlocks;
    return result;
  }

  LotusCoinLifespan._();

  factory LotusCoinLifespan.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusCoinLifespan()..mergeFromBuffer(data, registry);
  factory LotusCoinLifespan.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusCoinLifespan()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusCoinLifespan',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusCoinLifespan.$_createMessage)
    ..a<$fixnum.Int64>(1, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aI(2, _omitFieldNames ? '' : 'targetBlockIntervalSeconds',
        fieldType: $pb.PbFieldType.OU3)
    ..a<$fixnum.Int64>(
        3, _omitFieldNames ? '' : 'minBlocks', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        4, _omitFieldNames ? '' : 'maxBlocks', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusCoinLifespan clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusCoinLifespan copyWith(void Function(LotusCoinLifespan) updates) =>
      super.copyWith((message) => updates(message as LotusCoinLifespan))
          as LotusCoinLifespan;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusCoinLifespan() / LotusCoinLifespan.new instead')
  static LotusCoinLifespan create() => LotusCoinLifespan._();
  static $pb.GeneratedMessage $_createMessage() => LotusCoinLifespan._();
  @$core.override
  LotusCoinLifespan createEmptyInstance() => LotusCoinLifespan._();
  @$core.pragma('dart2js:noInline')
  static LotusCoinLifespan getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusCoinLifespan>(
          LotusCoinLifespan.$_createMessage);
  static LotusCoinLifespan? _defaultInstance;

  /// Height of the node's tip when this was read.
  @$pb.TagNumber(1)
  $fixnum.Int64 get height => $_getI64(0);
  @$pb.TagNumber(1)
  set height($fixnum.Int64 value) => $_setInt64(0, value);
  @$pb.TagNumber(1)
  $core.bool hasHeight() => $_has(0);
  @$pb.TagNumber(1)
  void clearHeight() => $_clearField(1);

  /// Seconds the network aims to leave between blocks.
  @$pb.TagNumber(2)
  $core.int get targetBlockIntervalSeconds => $_getIZ(1);
  @$pb.TagNumber(2)
  set targetBlockIntervalSeconds($core.int value) =>
      $_setUnsignedInt32(1, value);
  @$pb.TagNumber(2)
  $core.bool hasTargetBlockIntervalSeconds() => $_has(1);
  @$pb.TagNumber(2)
  void clearTargetBlockIntervalSeconds() => $_clearField(2);

  /// Blocks every coin lives, whatever fee its transaction paid.
  @$pb.TagNumber(3)
  $fixnum.Int64 get minBlocks => $_getI64(2);
  @$pb.TagNumber(3)
  set minBlocks($fixnum.Int64 value) => $_setInt64(2, value);
  @$pb.TagNumber(3)
  $core.bool hasMinBlocks() => $_has(2);
  @$pb.TagNumber(3)
  void clearMinBlocks() => $_clearField(3);

  /// The most blocks a coin can live; also what a coinbase coin lives.
  @$pb.TagNumber(4)
  $fixnum.Int64 get maxBlocks => $_getI64(3);
  @$pb.TagNumber(4)
  set maxBlocks($fixnum.Int64 value) => $_setInt64(3, value);
  @$pb.TagNumber(4)
  $core.bool hasMaxBlocks() => $_has(3);
  @$pb.TagNumber(4)
  void clearMaxBlocks() => $_clearField(4);
}

/// The consensus size limit of the next block: no block larger than `limit`
/// is valid on top of the tip at `height`.
class LotusBlockSizeLimit extends $pb.GeneratedMessage {
  factory LotusBlockSizeLimit({
    $fixnum.Int64? limit,
    $fixnum.Int64? median,
    $core.int? window,
    $fixnum.Int64? height,
  }) {
    final result = LotusBlockSizeLimit._();
    if (limit != null) result.limit = limit;
    if (median != null) result.median = median;
    if (window != null) result.window = window;
    if (height != null) result.height = height;
    return result;
  }

  LotusBlockSizeLimit._();

  factory LotusBlockSizeLimit.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockSizeLimit()..mergeFromBuffer(data, registry);
  factory LotusBlockSizeLimit.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockSizeLimit()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBlockSizeLimit',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBlockSizeLimit.$_createMessage)
    ..a<$fixnum.Int64>(1, _omitFieldNames ? '' : 'limit', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(2, _omitFieldNames ? '' : 'median', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aI(3, _omitFieldNames ? '' : 'window', fieldType: $pb.PbFieldType.OU3)
    ..a<$fixnum.Int64>(4, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockSizeLimit clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockSizeLimit copyWith(void Function(LotusBlockSizeLimit) updates) =>
      super.copyWith((message) => updates(message as LotusBlockSizeLimit))
          as LotusBlockSizeLimit;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core
      .Deprecated('Use LotusBlockSizeLimit() / LotusBlockSizeLimit.new instead')
  static LotusBlockSizeLimit create() => LotusBlockSizeLimit._();
  static $pb.GeneratedMessage $_createMessage() => LotusBlockSizeLimit._();
  @$core.override
  LotusBlockSizeLimit createEmptyInstance() => LotusBlockSizeLimit._();
  @$core.pragma('dart2js:noInline')
  static LotusBlockSizeLimit getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusBlockSizeLimit>(
          LotusBlockSizeLimit.$_createMessage);
  static LotusBlockSizeLimit? _defaultInstance;

  /// Largest size in bytes the next block may declare: 4 times `median`,
  /// and never below 32,000,000.
  @$pb.TagNumber(1)
  $fixnum.Int64 get limit => $_getI64(0);
  @$pb.TagNumber(1)
  set limit($fixnum.Int64 value) => $_setInt64(0, value);
  @$pb.TagNumber(1)
  $core.bool hasLimit() => $_has(0);
  @$pb.TagNumber(1)
  void clearLimit() => $_clearField(1);

  /// Median, in bytes, of the 5,040 sizes the limit is computed from: the
  /// declared sizes of the last 5,040 blocks, with 0 for each one a chain
  /// younger than 5,040 blocks lacks.
  @$pb.TagNumber(2)
  $fixnum.Int64 get median => $_getI64(1);
  @$pb.TagNumber(2)
  set median($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasMedian() => $_has(1);
  @$pb.TagNumber(2)
  void clearMedian() => $_clearField(2);

  /// How many of those 5,040 sizes are sizes of blocks: 5,040, or the
  /// chain's length while it is shorter.
  @$pb.TagNumber(3)
  $core.int get window => $_getIZ(2);
  @$pb.TagNumber(3)
  set window($core.int value) => $_setUnsignedInt32(2, value);
  @$pb.TagNumber(3)
  $core.bool hasWindow() => $_has(2);
  @$pb.TagNumber(3)
  void clearWindow() => $_clearField(3);

  /// Height of the tip the limit was computed on.
  @$pb.TagNumber(4)
  $fixnum.Int64 get height => $_getI64(3);
  @$pb.TagNumber(4)
  set height($fixnum.Int64 value) => $_setInt64(3, value);
  @$pb.TagNumber(4)
  $core.bool hasHeight() => $_has(3);
  @$pb.TagNumber(4)
  void clearHeight() => $_clearField(4);
}

/// Response for GET /status.
class LotusStatusResponse extends $pb.GeneratedMessage {
  factory LotusStatusResponse({
    $core.bool? ready,
    $core.String? reason,
    LotusAnchor? indexedAnchor,
    LotusAnchor? authoritativeAnchor,
    $core.List<$core.int>? serviceEpoch,
    $fixnum.Int64? generation,
    LotusBinding? binding,
    LotusCoverage? coverage,
    LotusCapabilities? capabilities,
    LotusLimits? limits,
    LotusFeeRate? feeRate,
    LotusCoinLifespan? coinLifespan,
    LotusBlockSizeLimit? blockSizeLimit,
    $fixnum.Int64? dustLimitAtoms,
    $core.String? rentAtomsPerBlockQ32,
  }) {
    final result = LotusStatusResponse._();
    if (ready != null) result.ready = ready;
    if (reason != null) result.reason = reason;
    if (indexedAnchor != null) result.indexedAnchor = indexedAnchor;
    if (authoritativeAnchor != null)
      result.authoritativeAnchor = authoritativeAnchor;
    if (serviceEpoch != null) result.serviceEpoch = serviceEpoch;
    if (generation != null) result.generation = generation;
    if (binding != null) result.binding = binding;
    if (coverage != null) result.coverage = coverage;
    if (capabilities != null) result.capabilities = capabilities;
    if (limits != null) result.limits = limits;
    if (feeRate != null) result.feeRate = feeRate;
    if (coinLifespan != null) result.coinLifespan = coinLifespan;
    if (blockSizeLimit != null) result.blockSizeLimit = blockSizeLimit;
    if (dustLimitAtoms != null) result.dustLimitAtoms = dustLimitAtoms;
    if (rentAtomsPerBlockQ32 != null)
      result.rentAtomsPerBlockQ32 = rentAtomsPerBlockQ32;
    return result;
  }

  LotusStatusResponse._();

  factory LotusStatusResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusStatusResponse()..mergeFromBuffer(data, registry);
  factory LotusStatusResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusStatusResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusStatusResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusStatusResponse.$_createMessage)
    ..aOB(1, _omitFieldNames ? '' : 'ready')
    ..aOS(2, _omitFieldNames ? '' : 'reason')
    ..aOM<LotusAnchor>(3, _omitFieldNames ? '' : 'indexedAnchor',
        subBuilder: LotusAnchor.$_createMessage)
    ..aOM<LotusAnchor>(4, _omitFieldNames ? '' : 'authoritativeAnchor',
        subBuilder: LotusAnchor.$_createMessage)
    ..a<$core.List<$core.int>>(
        5, _omitFieldNames ? '' : 'serviceEpoch', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(
        6, _omitFieldNames ? '' : 'generation', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aOM<LotusBinding>(7, _omitFieldNames ? '' : 'binding',
        subBuilder: LotusBinding.$_createMessage)
    ..aOM<LotusCoverage>(8, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..aOM<LotusCapabilities>(9, _omitFieldNames ? '' : 'capabilities',
        subBuilder: LotusCapabilities.$_createMessage)
    ..aOM<LotusLimits>(10, _omitFieldNames ? '' : 'limits',
        subBuilder: LotusLimits.$_createMessage)
    ..aOM<LotusFeeRate>(11, _omitFieldNames ? '' : 'feeRate',
        subBuilder: LotusFeeRate.$_createMessage)
    ..aOM<LotusCoinLifespan>(12, _omitFieldNames ? '' : 'coinLifespan',
        subBuilder: LotusCoinLifespan.$_createMessage)
    ..aOM<LotusBlockSizeLimit>(13, _omitFieldNames ? '' : 'blockSizeLimit',
        subBuilder: LotusBlockSizeLimit.$_createMessage)
    ..a<$fixnum.Int64>(
        14, _omitFieldNames ? '' : 'dustLimitAtoms', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aOS(15, _omitFieldNames ? '' : 'rentAtomsPerBlockQ32')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusStatusResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusStatusResponse copyWith(void Function(LotusStatusResponse) updates) =>
      super.copyWith((message) => updates(message as LotusStatusResponse))
          as LotusStatusResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core
      .Deprecated('Use LotusStatusResponse() / LotusStatusResponse.new instead')
  static LotusStatusResponse create() => LotusStatusResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusStatusResponse._();
  @$core.override
  LotusStatusResponse createEmptyInstance() => LotusStatusResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusStatusResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusStatusResponse>(
          LotusStatusResponse.$_createMessage);
  static LotusStatusResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.bool get ready => $_getBF(0);
  @$pb.TagNumber(1)
  set ready($core.bool value) => $_setBool(0, value);
  @$pb.TagNumber(1)
  $core.bool hasReady() => $_has(0);
  @$pb.TagNumber(1)
  void clearReady() => $_clearField(1);

  /// "ready", "catching_up", "initializing", "authority_unknown", "index_error".
  @$pb.TagNumber(2)
  $core.String get reason => $_getSZ(1);
  @$pb.TagNumber(2)
  set reason($core.String value) => $_setString(1, value);
  @$pb.TagNumber(2)
  $core.bool hasReason() => $_has(1);
  @$pb.TagNumber(2)
  void clearReason() => $_clearField(2);

  @$pb.TagNumber(3)
  LotusAnchor get indexedAnchor => $_getN(2);
  @$pb.TagNumber(3)
  set indexedAnchor(LotusAnchor value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasIndexedAnchor() => $_has(2);
  @$pb.TagNumber(3)
  void clearIndexedAnchor() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusAnchor ensureIndexedAnchor() => $_ensure(2);

  @$pb.TagNumber(4)
  LotusAnchor get authoritativeAnchor => $_getN(3);
  @$pb.TagNumber(4)
  set authoritativeAnchor(LotusAnchor value) => $_setField(4, value);
  @$pb.TagNumber(4)
  $core.bool hasAuthoritativeAnchor() => $_has(3);
  @$pb.TagNumber(4)
  void clearAuthoritativeAnchor() => $_clearField(4);
  @$pb.TagNumber(4)
  LotusAnchor ensureAuthoritativeAnchor() => $_ensure(3);

  /// 16-byte per-service-open entropy.
  @$pb.TagNumber(5)
  $core.List<$core.int> get serviceEpoch => $_getN(4);
  @$pb.TagNumber(5)
  set serviceEpoch($core.List<$core.int> value) => $_setBytes(4, value);
  @$pb.TagNumber(5)
  $core.bool hasServiceEpoch() => $_has(4);
  @$pb.TagNumber(5)
  void clearServiceEpoch() => $_clearField(5);

  @$pb.TagNumber(6)
  $fixnum.Int64 get generation => $_getI64(5);
  @$pb.TagNumber(6)
  set generation($fixnum.Int64 value) => $_setInt64(5, value);
  @$pb.TagNumber(6)
  $core.bool hasGeneration() => $_has(5);
  @$pb.TagNumber(6)
  void clearGeneration() => $_clearField(6);

  @$pb.TagNumber(7)
  LotusBinding get binding => $_getN(6);
  @$pb.TagNumber(7)
  set binding(LotusBinding value) => $_setField(7, value);
  @$pb.TagNumber(7)
  $core.bool hasBinding() => $_has(6);
  @$pb.TagNumber(7)
  void clearBinding() => $_clearField(7);
  @$pb.TagNumber(7)
  LotusBinding ensureBinding() => $_ensure(6);

  @$pb.TagNumber(8)
  LotusCoverage get coverage => $_getN(7);
  @$pb.TagNumber(8)
  set coverage(LotusCoverage value) => $_setField(8, value);
  @$pb.TagNumber(8)
  $core.bool hasCoverage() => $_has(7);
  @$pb.TagNumber(8)
  void clearCoverage() => $_clearField(8);
  @$pb.TagNumber(8)
  LotusCoverage ensureCoverage() => $_ensure(7);

  @$pb.TagNumber(9)
  LotusCapabilities get capabilities => $_getN(8);
  @$pb.TagNumber(9)
  set capabilities(LotusCapabilities value) => $_setField(9, value);
  @$pb.TagNumber(9)
  $core.bool hasCapabilities() => $_has(8);
  @$pb.TagNumber(9)
  void clearCapabilities() => $_clearField(9);
  @$pb.TagNumber(9)
  LotusCapabilities ensureCapabilities() => $_ensure(8);

  @$pb.TagNumber(10)
  LotusLimits get limits => $_getN(9);
  @$pb.TagNumber(10)
  set limits(LotusLimits value) => $_setField(10, value);
  @$pb.TagNumber(10)
  $core.bool hasLimits() => $_has(9);
  @$pb.TagNumber(10)
  void clearLimits() => $_clearField(10);
  @$pb.TagNumber(10)
  LotusLimits ensureLimits() => $_ensure(9);

  /// Absent when the node cannot price.
  @$pb.TagNumber(11)
  LotusFeeRate get feeRate => $_getN(10);
  @$pb.TagNumber(11)
  set feeRate(LotusFeeRate value) => $_setField(11, value);
  @$pb.TagNumber(11)
  $core.bool hasFeeRate() => $_has(10);
  @$pb.TagNumber(11)
  void clearFeeRate() => $_clearField(11);
  @$pb.TagNumber(11)
  LotusFeeRate ensureFeeRate() => $_ensure(10);

  /// Absent when the node has no chain tip.
  @$pb.TagNumber(12)
  LotusCoinLifespan get coinLifespan => $_getN(11);
  @$pb.TagNumber(12)
  set coinLifespan(LotusCoinLifespan value) => $_setField(12, value);
  @$pb.TagNumber(12)
  $core.bool hasCoinLifespan() => $_has(11);
  @$pb.TagNumber(12)
  void clearCoinLifespan() => $_clearField(12);
  @$pb.TagNumber(12)
  LotusCoinLifespan ensureCoinLifespan() => $_ensure(11);

  /// Absent when the node has no chain tip.
  @$pb.TagNumber(13)
  LotusBlockSizeLimit get blockSizeLimit => $_getN(12);
  @$pb.TagNumber(13)
  set blockSizeLimit(LotusBlockSizeLimit value) => $_setField(13, value);
  @$pb.TagNumber(13)
  $core.bool hasBlockSizeLimit() => $_has(12);
  @$pb.TagNumber(13)
  void clearBlockSizeLimit() => $_clearField(13);
  @$pb.TagNumber(13)
  LotusBlockSizeLimit ensureBlockSizeLimit() => $_ensure(12);

  /// The two consensus amounts that follow the same index as the fee rate,
  /// for the block built on the tip fee_rate.height names. Present when
  /// fee_rate is.
  /// Dust limit: the least a spendable native output of that block may
  /// hold, in atoms.
  @$pb.TagNumber(14)
  $fixnum.Int64 get dustLimitAtoms => $_getI64(13);
  @$pb.TagNumber(14)
  set dustLimitAtoms($fixnum.Int64 value) => $_setInt64(13, value);
  @$pb.TagNumber(14)
  $core.bool hasDustLimitAtoms() => $_has(13);
  @$pb.TagNumber(14)
  void clearDustLimitAtoms() => $_clearField(14);

  /// Rent: atoms a coin pays for each block of lifespan beyond the
  /// minimum, times 2^32, as a decimal integer.
  @$pb.TagNumber(15)
  $core.String get rentAtomsPerBlockQ32 => $_getSZ(14);
  @$pb.TagNumber(15)
  set rentAtomsPerBlockQ32($core.String value) => $_setString(14, value);
  @$pb.TagNumber(15)
  $core.bool hasRentAtomsPerBlockQ32() => $_has(14);
  @$pb.TagNumber(15)
  void clearRentAtomsPerBlockQ32() => $_clearField(15);
}

/// Canonical transaction location in a confirmed block.
class LotusTxLocation extends $pb.GeneratedMessage {
  factory LotusTxLocation({
    $core.List<$core.int>? blockId,
    $fixnum.Int64? height,
    $core.int? txIndex,
    $core.List<$core.int>? txid,
    $core.List<$core.int>? txhash,
  }) {
    final result = LotusTxLocation._();
    if (blockId != null) result.blockId = blockId;
    if (height != null) result.height = height;
    if (txIndex != null) result.txIndex = txIndex;
    if (txid != null) result.txid = txid;
    if (txhash != null) result.txhash = txhash;
    return result;
  }

  LotusTxLocation._();

  factory LotusTxLocation.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxLocation()..mergeFromBuffer(data, registry);
  factory LotusTxLocation.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxLocation()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxLocation',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxLocation.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'blockId', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(2, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aI(3, _omitFieldNames ? '' : 'txIndex', fieldType: $pb.PbFieldType.OU3)
    ..a<$core.List<$core.int>>(
        4, _omitFieldNames ? '' : 'txid', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        5, _omitFieldNames ? '' : 'txhash', $pb.PbFieldType.OY)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxLocation clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxLocation copyWith(void Function(LotusTxLocation) updates) =>
      super.copyWith((message) => updates(message as LotusTxLocation))
          as LotusTxLocation;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusTxLocation() / LotusTxLocation.new instead')
  static LotusTxLocation create() => LotusTxLocation._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxLocation._();
  @$core.override
  LotusTxLocation createEmptyInstance() => LotusTxLocation._();
  @$core.pragma('dart2js:noInline')
  static LotusTxLocation getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusTxLocation>(
          LotusTxLocation.$_createMessage);
  static LotusTxLocation? _defaultInstance;

  /// 32-byte block ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get blockId => $_getN(0);
  @$pb.TagNumber(1)
  set blockId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasBlockId() => $_has(0);
  @$pb.TagNumber(1)
  void clearBlockId() => $_clearField(1);

  @$pb.TagNumber(2)
  $fixnum.Int64 get height => $_getI64(1);
  @$pb.TagNumber(2)
  set height($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasHeight() => $_has(1);
  @$pb.TagNumber(2)
  void clearHeight() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.int get txIndex => $_getIZ(2);
  @$pb.TagNumber(3)
  set txIndex($core.int value) => $_setUnsignedInt32(2, value);
  @$pb.TagNumber(3)
  $core.bool hasTxIndex() => $_has(2);
  @$pb.TagNumber(3)
  void clearTxIndex() => $_clearField(3);

  /// 32-byte transaction ID.
  @$pb.TagNumber(4)
  $core.List<$core.int> get txid => $_getN(3);
  @$pb.TagNumber(4)
  set txid($core.List<$core.int> value) => $_setBytes(3, value);
  @$pb.TagNumber(4)
  $core.bool hasTxid() => $_has(3);
  @$pb.TagNumber(4)
  void clearTxid() => $_clearField(4);

  /// 32-byte transaction hash.
  @$pb.TagNumber(5)
  $core.List<$core.int> get txhash => $_getN(4);
  @$pb.TagNumber(5)
  set txhash($core.List<$core.int> value) => $_setBytes(4, value);
  @$pb.TagNumber(5)
  $core.bool hasTxhash() => $_has(4);
  @$pb.TagNumber(5)
  void clearTxhash() => $_clearField(5);
}

/// Spending transaction reference for a spent output.
class LotusSpendInfo extends $pb.GeneratedMessage {
  factory LotusSpendInfo({
    LotusTxLocation? transaction,
    $core.int? inputIndex,
    $core.bool? expired,
  }) {
    final result = LotusSpendInfo._();
    if (transaction != null) result.transaction = transaction;
    if (inputIndex != null) result.inputIndex = inputIndex;
    if (expired != null) result.expired = expired;
    return result;
  }

  LotusSpendInfo._();

  factory LotusSpendInfo.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusSpendInfo()..mergeFromBuffer(data, registry);
  factory LotusSpendInfo.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusSpendInfo()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusSpendInfo',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusSpendInfo.$_createMessage)
    ..aOM<LotusTxLocation>(1, _omitFieldNames ? '' : 'transaction',
        subBuilder: LotusTxLocation.$_createMessage)
    ..aI(2, _omitFieldNames ? '' : 'inputIndex', fieldType: $pb.PbFieldType.OU3)
    ..aOB(3, _omitFieldNames ? '' : 'expired')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusSpendInfo clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusSpendInfo copyWith(void Function(LotusSpendInfo) updates) =>
      super.copyWith((message) => updates(message as LotusSpendInfo))
          as LotusSpendInfo;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusSpendInfo() / LotusSpendInfo.new instead')
  static LotusSpendInfo create() => LotusSpendInfo._();
  static $pb.GeneratedMessage $_createMessage() => LotusSpendInfo._();
  @$core.override
  LotusSpendInfo createEmptyInstance() => LotusSpendInfo._();
  @$core.pragma('dart2js:noInline')
  static LotusSpendInfo getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusSpendInfo>(
          LotusSpendInfo.$_createMessage);
  static LotusSpendInfo? _defaultInstance;

  @$pb.TagNumber(1)
  LotusTxLocation get transaction => $_getN(0);
  @$pb.TagNumber(1)
  set transaction(LotusTxLocation value) => $_setField(1, value);
  @$pb.TagNumber(1)
  $core.bool hasTransaction() => $_has(0);
  @$pb.TagNumber(1)
  void clearTransaction() => $_clearField(1);
  @$pb.TagNumber(1)
  LotusTxLocation ensureTransaction() => $_ensure(0);

  @$pb.TagNumber(2)
  $core.int get inputIndex => $_getIZ(1);
  @$pb.TagNumber(2)
  set inputIndex($core.int value) => $_setUnsignedInt32(1, value);
  @$pb.TagNumber(2)
  $core.bool hasInputIndex() => $_has(1);
  @$pb.TagNumber(2)
  void clearInputIndex() => $_clearField(2);

  /// True when the spending input took the coin under the expiry rule,
  /// without satisfying the coin's script: someone claimed it after its
  /// expiry height. False for every spend that satisfied the script.
  @$pb.TagNumber(3)
  $core.bool get expired => $_getBF(2);
  @$pb.TagNumber(3)
  set expired($core.bool value) => $_setBool(2, value);
  @$pb.TagNumber(3)
  $core.bool hasExpired() => $_has(2);
  @$pb.TagNumber(3)
  void clearExpired() => $_clearField(3);
}

/// One branch path (sequence of branch indices).
class LotusBranchPath extends $pb.GeneratedMessage {
  factory LotusBranchPath({
    $core.Iterable<$core.int>? indices,
  }) {
    final result = LotusBranchPath._();
    if (indices != null) result.indices.addAll(indices);
    return result;
  }

  LotusBranchPath._();

  factory LotusBranchPath.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBranchPath()..mergeFromBuffer(data, registry);
  factory LotusBranchPath.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBranchPath()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBranchPath',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBranchPath.$_createMessage)
    ..p<$core.int>(1, _omitFieldNames ? '' : 'indices', $pb.PbFieldType.KU3)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBranchPath clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBranchPath copyWith(void Function(LotusBranchPath) updates) =>
      super.copyWith((message) => updates(message as LotusBranchPath))
          as LotusBranchPath;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusBranchPath() / LotusBranchPath.new instead')
  static LotusBranchPath create() => LotusBranchPath._();
  static $pb.GeneratedMessage $_createMessage() => LotusBranchPath._();
  @$core.override
  LotusBranchPath createEmptyInstance() => LotusBranchPath._();
  @$core.pragma('dart2js:noInline')
  static LotusBranchPath getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusBranchPath>(
          LotusBranchPath.$_createMessage);
  static LotusBranchPath? _defaultInstance;

  @$pb.TagNumber(1)
  $pb.PbList<$core.int> get indices => $_getList(0);
}

/// A spend of an output by a transaction still in the mempool.
class LotusUnconfirmedSpend extends $pb.GeneratedMessage {
  factory LotusUnconfirmedSpend({
    $core.List<$core.int>? txid,
    $core.int? inputIndex,
    $0.TxStatus? txStatus,
  }) {
    final result = LotusUnconfirmedSpend._();
    if (txid != null) result.txid = txid;
    if (inputIndex != null) result.inputIndex = inputIndex;
    if (txStatus != null) result.txStatus = txStatus;
    return result;
  }

  LotusUnconfirmedSpend._();

  factory LotusUnconfirmedSpend.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusUnconfirmedSpend()..mergeFromBuffer(data, registry);
  factory LotusUnconfirmedSpend.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusUnconfirmedSpend()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusUnconfirmedSpend',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusUnconfirmedSpend.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'txid', $pb.PbFieldType.OY)
    ..aI(2, _omitFieldNames ? '' : 'inputIndex', fieldType: $pb.PbFieldType.OU3)
    ..aE<$0.TxStatus>(3, _omitFieldNames ? '' : 'txStatus',
        enumValues: $0.TxStatus.values)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusUnconfirmedSpend clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusUnconfirmedSpend copyWith(
          void Function(LotusUnconfirmedSpend) updates) =>
      super.copyWith((message) => updates(message as LotusUnconfirmedSpend))
          as LotusUnconfirmedSpend;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusUnconfirmedSpend() / LotusUnconfirmedSpend.new instead')
  static LotusUnconfirmedSpend create() => LotusUnconfirmedSpend._();
  static $pb.GeneratedMessage $_createMessage() => LotusUnconfirmedSpend._();
  @$core.override
  LotusUnconfirmedSpend createEmptyInstance() => LotusUnconfirmedSpend._();
  @$core.pragma('dart2js:noInline')
  static LotusUnconfirmedSpend getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusUnconfirmedSpend>(
          LotusUnconfirmedSpend.$_createMessage);
  static LotusUnconfirmedSpend? _defaultInstance;

  /// 32-byte spending txid.
  @$pb.TagNumber(1)
  $core.List<$core.int> get txid => $_getN(0);
  @$pb.TagNumber(1)
  set txid($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasTxid() => $_has(0);
  @$pb.TagNumber(1)
  void clearTxid() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.int get inputIndex => $_getIZ(1);
  @$pb.TagNumber(2)
  set inputIndex($core.int value) => $_setUnsignedInt32(1, value);
  @$pb.TagNumber(2)
  $core.bool hasInputIndex() => $_has(1);
  @$pb.TagNumber(2)
  void clearInputIndex() => $_clearField(2);

  /// TX_STATUS_UNCONFIRMED or TX_STATUS_FROZEN.
  @$pb.TagNumber(3)
  $0.TxStatus get txStatus => $_getN(2);
  @$pb.TagNumber(3)
  set txStatus($0.TxStatus value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasTxStatus() => $_has(2);
  @$pb.TagNumber(3)
  void clearTxStatus() => $_clearField(3);
}

/// Output record (native or legacy).
class LotusOutputRecord extends $pb.GeneratedMessage {
  factory LotusOutputRecord({
    $core.List<$core.int>? txid,
    $core.int? outIdx,
    $core.int? flags,
    $fixnum.Int64? value,
    $core.bool? hasToken,
    $core.List<$core.int>? tokenId,
    $core.bool? isBurn,
    $core.bool? hasState,
    $core.List<$core.int>? stateRoot,
    $core.Iterable<$core.List<$core.int>>? branches,
    $core.Iterable<LotusBranchPath>? paths,
    $core.bool? isLegacy,
    $core.List<$core.int>? legacyScript,
    LotusTxLocation? creation,
    LotusSpendInfo? spend,
    $fixnum.Int64? expiryHeight,
    $0.TxStatus? txStatus,
    LotusUnconfirmedSpend? unconfirmedSpend,
  }) {
    final result = LotusOutputRecord._();
    if (txid != null) result.txid = txid;
    if (outIdx != null) result.outIdx = outIdx;
    if (flags != null) result.flags = flags;
    if (value != null) result.value = value;
    if (hasToken != null) result.hasToken = hasToken;
    if (tokenId != null) result.tokenId = tokenId;
    if (isBurn != null) result.isBurn = isBurn;
    if (hasState != null) result.hasState = hasState;
    if (stateRoot != null) result.stateRoot = stateRoot;
    if (branches != null) result.branches.addAll(branches);
    if (paths != null) result.paths.addAll(paths);
    if (isLegacy != null) result.isLegacy = isLegacy;
    if (legacyScript != null) result.legacyScript = legacyScript;
    if (creation != null) result.creation = creation;
    if (spend != null) result.spend = spend;
    if (expiryHeight != null) result.expiryHeight = expiryHeight;
    if (txStatus != null) result.txStatus = txStatus;
    if (unconfirmedSpend != null) result.unconfirmedSpend = unconfirmedSpend;
    return result;
  }

  LotusOutputRecord._();

  factory LotusOutputRecord.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusOutputRecord()..mergeFromBuffer(data, registry);
  factory LotusOutputRecord.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusOutputRecord()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusOutputRecord',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusOutputRecord.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'txid', $pb.PbFieldType.OY)
    ..aI(2, _omitFieldNames ? '' : 'outIdx', fieldType: $pb.PbFieldType.OU3)
    ..aI(3, _omitFieldNames ? '' : 'flags', fieldType: $pb.PbFieldType.OU3)
    ..a<$fixnum.Int64>(4, _omitFieldNames ? '' : 'value', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aOB(5, _omitFieldNames ? '' : 'hasToken')
    ..a<$core.List<$core.int>>(
        6, _omitFieldNames ? '' : 'tokenId', $pb.PbFieldType.OY)
    ..aOB(7, _omitFieldNames ? '' : 'isBurn')
    ..aOB(8, _omitFieldNames ? '' : 'hasState')
    ..a<$core.List<$core.int>>(
        9, _omitFieldNames ? '' : 'stateRoot', $pb.PbFieldType.OY)
    ..p<$core.List<$core.int>>(
        10, _omitFieldNames ? '' : 'branches', $pb.PbFieldType.PY)
    ..pPM<LotusBranchPath>(11, _omitFieldNames ? '' : 'paths',
        subBuilder: LotusBranchPath.$_createMessage)
    ..aOB(12, _omitFieldNames ? '' : 'isLegacy')
    ..a<$core.List<$core.int>>(
        13, _omitFieldNames ? '' : 'legacyScript', $pb.PbFieldType.OY)
    ..aOM<LotusTxLocation>(14, _omitFieldNames ? '' : 'creation',
        subBuilder: LotusTxLocation.$_createMessage)
    ..aOM<LotusSpendInfo>(15, _omitFieldNames ? '' : 'spend',
        subBuilder: LotusSpendInfo.$_createMessage)
    ..a<$fixnum.Int64>(
        16, _omitFieldNames ? '' : 'expiryHeight', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aE<$0.TxStatus>(17, _omitFieldNames ? '' : 'txStatus',
        enumValues: $0.TxStatus.values)
    ..aOM<LotusUnconfirmedSpend>(18, _omitFieldNames ? '' : 'unconfirmedSpend',
        subBuilder: LotusUnconfirmedSpend.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusOutputRecord clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusOutputRecord copyWith(void Function(LotusOutputRecord) updates) =>
      super.copyWith((message) => updates(message as LotusOutputRecord))
          as LotusOutputRecord;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusOutputRecord() / LotusOutputRecord.new instead')
  static LotusOutputRecord create() => LotusOutputRecord._();
  static $pb.GeneratedMessage $_createMessage() => LotusOutputRecord._();
  @$core.override
  LotusOutputRecord createEmptyInstance() => LotusOutputRecord._();
  @$core.pragma('dart2js:noInline')
  static LotusOutputRecord getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusOutputRecord>(
          LotusOutputRecord.$_createMessage);
  static LotusOutputRecord? _defaultInstance;

  /// 32-byte creating txid.
  @$pb.TagNumber(1)
  $core.List<$core.int> get txid => $_getN(0);
  @$pb.TagNumber(1)
  set txid($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasTxid() => $_has(0);
  @$pb.TagNumber(1)
  void clearTxid() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.int get outIdx => $_getIZ(1);
  @$pb.TagNumber(2)
  set outIdx($core.int value) => $_setUnsignedInt32(1, value);
  @$pb.TagNumber(2)
  $core.bool hasOutIdx() => $_has(1);
  @$pb.TagNumber(2)
  void clearOutIdx() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.int get flags => $_getIZ(2);
  @$pb.TagNumber(3)
  set flags($core.int value) => $_setUnsignedInt32(2, value);
  @$pb.TagNumber(3)
  $core.bool hasFlags() => $_has(2);
  @$pb.TagNumber(3)
  void clearFlags() => $_clearField(3);

  @$pb.TagNumber(4)
  $fixnum.Int64 get value => $_getI64(3);
  @$pb.TagNumber(4)
  set value($fixnum.Int64 value) => $_setInt64(3, value);
  @$pb.TagNumber(4)
  $core.bool hasValue() => $_has(3);
  @$pb.TagNumber(4)
  void clearValue() => $_clearField(4);

  @$pb.TagNumber(5)
  $core.bool get hasToken => $_getBF(4);
  @$pb.TagNumber(5)
  set hasToken($core.bool value) => $_setBool(4, value);
  @$pb.TagNumber(5)
  $core.bool hasHasToken() => $_has(4);
  @$pb.TagNumber(5)
  void clearHasToken() => $_clearField(5);

  /// 32-byte token ID (zero bytes if `!has_token`).
  @$pb.TagNumber(6)
  $core.List<$core.int> get tokenId => $_getN(5);
  @$pb.TagNumber(6)
  set tokenId($core.List<$core.int> value) => $_setBytes(5, value);
  @$pb.TagNumber(6)
  $core.bool hasTokenId() => $_has(5);
  @$pb.TagNumber(6)
  void clearTokenId() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.bool get isBurn => $_getBF(6);
  @$pb.TagNumber(7)
  set isBurn($core.bool value) => $_setBool(6, value);
  @$pb.TagNumber(7)
  $core.bool hasIsBurn() => $_has(6);
  @$pb.TagNumber(7)
  void clearIsBurn() => $_clearField(7);

  @$pb.TagNumber(8)
  $core.bool get hasState => $_getBF(7);
  @$pb.TagNumber(8)
  set hasState($core.bool value) => $_setBool(7, value);
  @$pb.TagNumber(8)
  $core.bool hasHasState() => $_has(7);
  @$pb.TagNumber(8)
  void clearHasState() => $_clearField(8);

  /// 32-byte state root (zero bytes if `!has_state`).
  @$pb.TagNumber(9)
  $core.List<$core.int> get stateRoot => $_getN(8);
  @$pb.TagNumber(9)
  set stateRoot($core.List<$core.int> value) => $_setBytes(8, value);
  @$pb.TagNumber(9)
  $core.bool hasStateRoot() => $_has(8);
  @$pb.TagNumber(9)
  void clearStateRoot() => $_clearField(9);

  /// 32-byte branch roots.
  @$pb.TagNumber(10)
  $pb.PbList<$core.List<$core.int>> get branches => $_getList(9);

  @$pb.TagNumber(11)
  $pb.PbList<LotusBranchPath> get paths => $_getList(10);

  @$pb.TagNumber(12)
  $core.bool get isLegacy => $_getBF(11);
  @$pb.TagNumber(12)
  set isLegacy($core.bool value) => $_setBool(11, value);
  @$pb.TagNumber(12)
  $core.bool hasIsLegacy() => $_has(11);
  @$pb.TagNumber(12)
  void clearIsLegacy() => $_clearField(12);

  @$pb.TagNumber(13)
  $core.List<$core.int> get legacyScript => $_getN(12);
  @$pb.TagNumber(13)
  set legacyScript($core.List<$core.int> value) => $_setBytes(12, value);
  @$pb.TagNumber(13)
  $core.bool hasLegacyScript() => $_has(12);
  @$pb.TagNumber(13)
  void clearLegacyScript() => $_clearField(13);

  @$pb.TagNumber(14)
  LotusTxLocation get creation => $_getN(13);
  @$pb.TagNumber(14)
  set creation(LotusTxLocation value) => $_setField(14, value);
  @$pb.TagNumber(14)
  $core.bool hasCreation() => $_has(13);
  @$pb.TagNumber(14)
  void clearCreation() => $_clearField(14);
  @$pb.TagNumber(14)
  LotusTxLocation ensureCreation() => $_ensure(13);

  /// Present iff the output has been spent in a confirmed block.
  @$pb.TagNumber(15)
  LotusSpendInfo get spend => $_getN(14);
  @$pb.TagNumber(15)
  set spend(LotusSpendInfo value) => $_setField(15, value);
  @$pb.TagNumber(15)
  $core.bool hasSpend() => $_has(14);
  @$pb.TagNumber(15)
  void clearSpend() => $_clearField(15);
  @$pb.TagNumber(15)
  LotusSpendInfo ensureSpend() => $_ensure(14);

  /// Expiry height of this coin, from the node's record of the coin. Until
  /// this height only the coin's own script can spend it; from a block at
  /// this height on, anyone may. Present only for a coin the node holds
  /// unspent; absent for spent outputs and burns.
  @$pb.TagNumber(16)
  $fixnum.Int64 get expiryHeight => $_getI64(15);
  @$pb.TagNumber(16)
  set expiryHeight($fixnum.Int64 value) => $_setInt64(15, value);
  @$pb.TagNumber(16)
  $core.bool hasExpiryHeight() => $_has(15);
  @$pb.TagNumber(16)
  void clearExpiryHeight() => $_clearField(16);

  /// Status of the creating tx: TX_STATUS_CONFIRMED on every record of the
  /// confirmed index; only `unconfirmed_items` of /branches/* carry the
  /// other two, and those records have no `creation`.
  @$pb.TagNumber(17)
  $0.TxStatus get txStatus => $_getN(16);
  @$pb.TagNumber(17)
  set txStatus($0.TxStatus value) => $_setField(17, value);
  @$pb.TagNumber(17)
  $core.bool hasTxStatus() => $_has(16);
  @$pb.TagNumber(17)
  void clearTxStatus() => $_clearField(17);

  /// Set on /branches/* records when a mempool tx spends the output. A
  /// wallet must not spend such a coin again.
  @$pb.TagNumber(18)
  LotusUnconfirmedSpend get unconfirmedSpend => $_getN(17);
  @$pb.TagNumber(18)
  set unconfirmedSpend(LotusUnconfirmedSpend value) => $_setField(18, value);
  @$pb.TagNumber(18)
  $core.bool hasUnconfirmedSpend() => $_has(17);
  @$pb.TagNumber(18)
  void clearUnconfirmedSpend() => $_clearField(18);
  @$pb.TagNumber(18)
  LotusUnconfirmedSpend ensureUnconfirmedSpend() => $_ensure(17);
}

/// Byte range within a serialized transaction wire frame.
class LotusWireRange extends $pb.GeneratedMessage {
  factory LotusWireRange({
    $fixnum.Int64? offset,
    $fixnum.Int64? length,
  }) {
    final result = LotusWireRange._();
    if (offset != null) result.offset = offset;
    if (length != null) result.length = length;
    return result;
  }

  LotusWireRange._();

  factory LotusWireRange.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusWireRange()..mergeFromBuffer(data, registry);
  factory LotusWireRange.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusWireRange()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusWireRange',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusWireRange.$_createMessage)
    ..a<$fixnum.Int64>(1, _omitFieldNames ? '' : 'offset', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(2, _omitFieldNames ? '' : 'length', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusWireRange clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusWireRange copyWith(void Function(LotusWireRange) updates) =>
      super.copyWith((message) => updates(message as LotusWireRange))
          as LotusWireRange;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusWireRange() / LotusWireRange.new instead')
  static LotusWireRange create() => LotusWireRange._();
  static $pb.GeneratedMessage $_createMessage() => LotusWireRange._();
  @$core.override
  LotusWireRange createEmptyInstance() => LotusWireRange._();
  @$core.pragma('dart2js:noInline')
  static LotusWireRange getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusWireRange>(
          LotusWireRange.$_createMessage);
  static LotusWireRange? _defaultInstance;

  @$pb.TagNumber(1)
  $fixnum.Int64 get offset => $_getI64(0);
  @$pb.TagNumber(1)
  set offset($fixnum.Int64 value) => $_setInt64(0, value);
  @$pb.TagNumber(1)
  $core.bool hasOffset() => $_has(0);
  @$pb.TagNumber(1)
  void clearOffset() => $_clearField(1);

  @$pb.TagNumber(2)
  $fixnum.Int64 get length => $_getI64(1);
  @$pb.TagNumber(2)
  set length($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasLength() => $_has(1);
  @$pb.TagNumber(2)
  void clearLength() => $_clearField(2);
}

/// Position-specific branch filter clause.
class BranchPositionClause extends $pb.GeneratedMessage {
  factory BranchPositionClause({
    $core.int? position,
    $core.Iterable<$core.List<$core.int>>? roots,
  }) {
    final result = BranchPositionClause._();
    if (position != null) result.position = position;
    if (roots != null) result.roots.addAll(roots);
    return result;
  }

  BranchPositionClause._();

  factory BranchPositionClause.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      BranchPositionClause()..mergeFromBuffer(data, registry);
  factory BranchPositionClause.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      BranchPositionClause()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'BranchPositionClause',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: BranchPositionClause.$_createMessage)
    ..aI(1, _omitFieldNames ? '' : 'position', fieldType: $pb.PbFieldType.OU3)
    ..p<$core.List<$core.int>>(
        2, _omitFieldNames ? '' : 'roots', $pb.PbFieldType.PY)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  BranchPositionClause clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  BranchPositionClause copyWith(void Function(BranchPositionClause) updates) =>
      super.copyWith((message) => updates(message as BranchPositionClause))
          as BranchPositionClause;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use BranchPositionClause() / BranchPositionClause.new instead')
  static BranchPositionClause create() => BranchPositionClause._();
  static $pb.GeneratedMessage $_createMessage() => BranchPositionClause._();
  @$core.override
  BranchPositionClause createEmptyInstance() => BranchPositionClause._();
  @$core.pragma('dart2js:noInline')
  static BranchPositionClause getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<BranchPositionClause>(
          BranchPositionClause.$_createMessage);
  static BranchPositionClause? _defaultInstance;

  @$pb.TagNumber(1)
  $core.int get position => $_getIZ(0);
  @$pb.TagNumber(1)
  set position($core.int value) => $_setUnsignedInt32(0, value);
  @$pb.TagNumber(1)
  $core.bool hasPosition() => $_has(0);
  @$pb.TagNumber(1)
  void clearPosition() => $_clearField(1);

  /// 32-byte branch roots.
  @$pb.TagNumber(2)
  $pb.PbList<$core.List<$core.int>> get roots => $_getList(1);
}

/// Request body for POST /branches/utxos and POST /branches/outputs.
class BranchQueryRequest extends $pb.GeneratedMessage {
  factory BranchQueryRequest({
    $core.Iterable<$core.List<$core.int>>? anyBranch,
    $core.Iterable<BranchPositionClause>? positions,
    $core.int? pageSize,
    $core.String? cursor,
    $core.bool? includeBurn,
  }) {
    final result = BranchQueryRequest._();
    if (anyBranch != null) result.anyBranch.addAll(anyBranch);
    if (positions != null) result.positions.addAll(positions);
    if (pageSize != null) result.pageSize = pageSize;
    if (cursor != null) result.cursor = cursor;
    if (includeBurn != null) result.includeBurn = includeBurn;
    return result;
  }

  BranchQueryRequest._();

  factory BranchQueryRequest.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      BranchQueryRequest()..mergeFromBuffer(data, registry);
  factory BranchQueryRequest.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      BranchQueryRequest()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'BranchQueryRequest',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: BranchQueryRequest.$_createMessage)
    ..p<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'anyBranch', $pb.PbFieldType.PY)
    ..pPM<BranchPositionClause>(2, _omitFieldNames ? '' : 'positions',
        subBuilder: BranchPositionClause.$_createMessage)
    ..aI(3, _omitFieldNames ? '' : 'pageSize', fieldType: $pb.PbFieldType.OU3)
    ..aOS(4, _omitFieldNames ? '' : 'cursor')
    ..aOB(5, _omitFieldNames ? '' : 'includeBurn')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  BranchQueryRequest clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  BranchQueryRequest copyWith(void Function(BranchQueryRequest) updates) =>
      super.copyWith((message) => updates(message as BranchQueryRequest))
          as BranchQueryRequest;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use BranchQueryRequest() / BranchQueryRequest.new instead')
  static BranchQueryRequest create() => BranchQueryRequest._();
  static $pb.GeneratedMessage $_createMessage() => BranchQueryRequest._();
  @$core.override
  BranchQueryRequest createEmptyInstance() => BranchQueryRequest._();
  @$core.pragma('dart2js:noInline')
  static BranchQueryRequest getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<BranchQueryRequest>(
          BranchQueryRequest.$_createMessage);
  static BranchQueryRequest? _defaultInstance;

  /// 32-byte branch roots matching any position.
  @$pb.TagNumber(1)
  $pb.PbList<$core.List<$core.int>> get anyBranch => $_getList(0);

  @$pb.TagNumber(2)
  $pb.PbList<BranchPositionClause> get positions => $_getList(1);

  /// Page size (1..=100; default 25).
  @$pb.TagNumber(3)
  $core.int get pageSize => $_getIZ(2);
  @$pb.TagNumber(3)
  set pageSize($core.int value) => $_setUnsignedInt32(2, value);
  @$pb.TagNumber(3)
  $core.bool hasPageSize() => $_has(2);
  @$pb.TagNumber(3)
  void clearPageSize() => $_clearField(3);

  /// Continuation cursor from a prior response.
  @$pb.TagNumber(4)
  $core.String get cursor => $_getSZ(3);
  @$pb.TagNumber(4)
  set cursor($core.String value) => $_setString(3, value);
  @$pb.TagNumber(4)
  $core.bool hasCursor() => $_has(3);
  @$pb.TagNumber(4)
  void clearCursor() => $_clearField(4);

  /// Include burn outputs (valid only on POST /branches/outputs).
  @$pb.TagNumber(5)
  $core.bool get includeBurn => $_getBF(4);
  @$pb.TagNumber(5)
  set includeBurn($core.bool value) => $_setBool(4, value);
  @$pb.TagNumber(5)
  $core.bool hasIncludeBurn() => $_has(4);
  @$pb.TagNumber(5)
  void clearIncludeBurn() => $_clearField(5);
}

/// One matched output record from a branch query.
class BranchMatch extends $pb.GeneratedMessage {
  factory BranchMatch({
    LotusOutputRecord? record,
    $core.Iterable<$core.int>? matchingPositions,
  }) {
    final result = BranchMatch._();
    if (record != null) result.record = record;
    if (matchingPositions != null)
      result.matchingPositions.addAll(matchingPositions);
    return result;
  }

  BranchMatch._();

  factory BranchMatch.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      BranchMatch()..mergeFromBuffer(data, registry);
  factory BranchMatch.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      BranchMatch()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'BranchMatch',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: BranchMatch.$_createMessage)
    ..aOM<LotusOutputRecord>(1, _omitFieldNames ? '' : 'record',
        subBuilder: LotusOutputRecord.$_createMessage)
    ..p<$core.int>(
        2, _omitFieldNames ? '' : 'matchingPositions', $pb.PbFieldType.KU3)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  BranchMatch clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  BranchMatch copyWith(void Function(BranchMatch) updates) =>
      super.copyWith((message) => updates(message as BranchMatch))
          as BranchMatch;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use BranchMatch() / BranchMatch.new instead')
  static BranchMatch create() => BranchMatch._();
  static $pb.GeneratedMessage $_createMessage() => BranchMatch._();
  @$core.override
  BranchMatch createEmptyInstance() => BranchMatch._();
  @$core.pragma('dart2js:noInline')
  static BranchMatch getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<BranchMatch>(
          BranchMatch.$_createMessage);
  static BranchMatch? _defaultInstance;

  @$pb.TagNumber(1)
  LotusOutputRecord get record => $_getN(0);
  @$pb.TagNumber(1)
  set record(LotusOutputRecord value) => $_setField(1, value);
  @$pb.TagNumber(1)
  $core.bool hasRecord() => $_has(0);
  @$pb.TagNumber(1)
  void clearRecord() => $_clearField(1);
  @$pb.TagNumber(1)
  LotusOutputRecord ensureRecord() => $_ensure(0);

  @$pb.TagNumber(2)
  $pb.PbList<$core.int> get matchingPositions => $_getList(1);
}

/// Response for POST /branches/utxos and POST /branches/outputs.
class BranchQueryResponse extends $pb.GeneratedMessage {
  factory BranchQueryResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<BranchMatch>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
    $fixnum.Int64? postingReads,
    $fixnum.Int64? work,
    $core.Iterable<BranchMatch>? unconfirmedItems,
  }) {
    final result = BranchQueryResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    if (postingReads != null) result.postingReads = postingReads;
    if (work != null) result.work = work;
    if (unconfirmedItems != null)
      result.unconfirmedItems.addAll(unconfirmedItems);
    return result;
  }

  BranchQueryResponse._();

  factory BranchQueryResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      BranchQueryResponse()..mergeFromBuffer(data, registry);
  factory BranchQueryResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      BranchQueryResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'BranchQueryResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: BranchQueryResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<BranchMatch>(4, _omitFieldNames ? '' : 'items',
        subBuilder: BranchMatch.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..a<$fixnum.Int64>(
        7, _omitFieldNames ? '' : 'postingReads', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(8, _omitFieldNames ? '' : 'work', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..pPM<BranchMatch>(9, _omitFieldNames ? '' : 'unconfirmedItems',
        subBuilder: BranchMatch.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  BranchQueryResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  BranchQueryResponse copyWith(void Function(BranchQueryResponse) updates) =>
      super.copyWith((message) => updates(message as BranchQueryResponse))
          as BranchQueryResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core
      .Deprecated('Use BranchQueryResponse() / BranchQueryResponse.new instead')
  static BranchQueryResponse create() => BranchQueryResponse._();
  static $pb.GeneratedMessage $_createMessage() => BranchQueryResponse._();
  @$core.override
  BranchQueryResponse createEmptyInstance() => BranchQueryResponse._();
  @$core.pragma('dart2js:noInline')
  static BranchQueryResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<BranchQueryResponse>(
          BranchQueryResponse.$_createMessage);
  static BranchQueryResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<BranchMatch> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);

  @$pb.TagNumber(7)
  $fixnum.Int64 get postingReads => $_getI64(6);
  @$pb.TagNumber(7)
  set postingReads($fixnum.Int64 value) => $_setInt64(6, value);
  @$pb.TagNumber(7)
  $core.bool hasPostingReads() => $_has(6);
  @$pb.TagNumber(7)
  void clearPostingReads() => $_clearField(7);

  @$pb.TagNumber(8)
  $fixnum.Int64 get work => $_getI64(7);
  @$pb.TagNumber(8)
  set work($fixnum.Int64 value) => $_setInt64(7, value);
  @$pb.TagNumber(8)
  $core.bool hasWork() => $_has(7);
  @$pb.TagNumber(8)
  void clearWork() => $_clearField(8);

  /// Outputs created by mempool txs that match the filter, in outpoint
  /// order, on the first page only (a request without a cursor), complete.
  /// A cursor and the snapshot token cover `items` alone. For
  /// /branches/utxos an unconfirmed output spent in the mempool is still
  /// listed, marked by `unconfirmed_spend`, like a confirmed one.
  @$pb.TagNumber(9)
  $pb.PbList<BranchMatch> get unconfirmedItems => $_getList(8);
}

/// Response for GET /outputs/:txid/:out_idx.
class LotusOutputResponse extends $pb.GeneratedMessage {
  factory LotusOutputResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    LotusOutputRecord? output,
  }) {
    final result = LotusOutputResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (output != null) result.output = output;
    return result;
  }

  LotusOutputResponse._();

  factory LotusOutputResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusOutputResponse()..mergeFromBuffer(data, registry);
  factory LotusOutputResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusOutputResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusOutputResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusOutputResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..aOM<LotusOutputRecord>(4, _omitFieldNames ? '' : 'output',
        subBuilder: LotusOutputRecord.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusOutputResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusOutputResponse copyWith(void Function(LotusOutputResponse) updates) =>
      super.copyWith((message) => updates(message as LotusOutputResponse))
          as LotusOutputResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core
      .Deprecated('Use LotusOutputResponse() / LotusOutputResponse.new instead')
  static LotusOutputResponse create() => LotusOutputResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusOutputResponse._();
  @$core.override
  LotusOutputResponse createEmptyInstance() => LotusOutputResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusOutputResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusOutputResponse>(
          LotusOutputResponse.$_createMessage);
  static LotusOutputResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  LotusOutputRecord get output => $_getN(3);
  @$pb.TagNumber(4)
  set output(LotusOutputRecord value) => $_setField(4, value);
  @$pb.TagNumber(4)
  $core.bool hasOutput() => $_has(3);
  @$pb.TagNumber(4)
  void clearOutput() => $_clearField(4);
  @$pb.TagNumber(4)
  LotusOutputRecord ensureOutput() => $_ensure(3);
}

/// Decoded 134-byte Lotus block header fields.
class LotusBlockHeader extends $pb.GeneratedMessage {
  factory LotusBlockHeader({
    $core.List<$core.int>? prevId,
    $core.int? bits,
    $fixnum.Int64? time,
    $fixnum.Int64? nonce,
    $core.int? version,
    $fixnum.Int64? size,
    $fixnum.Int64? height,
    $core.List<$core.int>? txRoot,
    $core.List<$core.int>? stateRoot,
  }) {
    final result = LotusBlockHeader._();
    if (prevId != null) result.prevId = prevId;
    if (bits != null) result.bits = bits;
    if (time != null) result.time = time;
    if (nonce != null) result.nonce = nonce;
    if (version != null) result.version = version;
    if (size != null) result.size = size;
    if (height != null) result.height = height;
    if (txRoot != null) result.txRoot = txRoot;
    if (stateRoot != null) result.stateRoot = stateRoot;
    return result;
  }

  LotusBlockHeader._();

  factory LotusBlockHeader.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockHeader()..mergeFromBuffer(data, registry);
  factory LotusBlockHeader.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockHeader()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBlockHeader',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBlockHeader.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'prevId', $pb.PbFieldType.OY)
    ..aI(2, _omitFieldNames ? '' : 'bits', fieldType: $pb.PbFieldType.OU3)
    ..a<$fixnum.Int64>(3, _omitFieldNames ? '' : 'time', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(4, _omitFieldNames ? '' : 'nonce', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aI(5, _omitFieldNames ? '' : 'version', fieldType: $pb.PbFieldType.OU3)
    ..a<$fixnum.Int64>(6, _omitFieldNames ? '' : 'size', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(7, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$core.List<$core.int>>(
        8, _omitFieldNames ? '' : 'txRoot', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        9, _omitFieldNames ? '' : 'stateRoot', $pb.PbFieldType.OY)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockHeader clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockHeader copyWith(void Function(LotusBlockHeader) updates) =>
      super.copyWith((message) => updates(message as LotusBlockHeader))
          as LotusBlockHeader;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusBlockHeader() / LotusBlockHeader.new instead')
  static LotusBlockHeader create() => LotusBlockHeader._();
  static $pb.GeneratedMessage $_createMessage() => LotusBlockHeader._();
  @$core.override
  LotusBlockHeader createEmptyInstance() => LotusBlockHeader._();
  @$core.pragma('dart2js:noInline')
  static LotusBlockHeader getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusBlockHeader>(
          LotusBlockHeader.$_createMessage);
  static LotusBlockHeader? _defaultInstance;

  /// 32-byte previous block ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get prevId => $_getN(0);
  @$pb.TagNumber(1)
  set prevId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasPrevId() => $_has(0);
  @$pb.TagNumber(1)
  void clearPrevId() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.int get bits => $_getIZ(1);
  @$pb.TagNumber(2)
  set bits($core.int value) => $_setUnsignedInt32(1, value);
  @$pb.TagNumber(2)
  $core.bool hasBits() => $_has(1);
  @$pb.TagNumber(2)
  void clearBits() => $_clearField(2);

  @$pb.TagNumber(3)
  $fixnum.Int64 get time => $_getI64(2);
  @$pb.TagNumber(3)
  set time($fixnum.Int64 value) => $_setInt64(2, value);
  @$pb.TagNumber(3)
  $core.bool hasTime() => $_has(2);
  @$pb.TagNumber(3)
  void clearTime() => $_clearField(3);

  @$pb.TagNumber(4)
  $fixnum.Int64 get nonce => $_getI64(3);
  @$pb.TagNumber(4)
  set nonce($fixnum.Int64 value) => $_setInt64(3, value);
  @$pb.TagNumber(4)
  $core.bool hasNonce() => $_has(3);
  @$pb.TagNumber(4)
  void clearNonce() => $_clearField(4);

  @$pb.TagNumber(5)
  $core.int get version => $_getIZ(4);
  @$pb.TagNumber(5)
  set version($core.int value) => $_setUnsignedInt32(4, value);
  @$pb.TagNumber(5)
  $core.bool hasVersion() => $_has(4);
  @$pb.TagNumber(5)
  void clearVersion() => $_clearField(5);

  @$pb.TagNumber(6)
  $fixnum.Int64 get size => $_getI64(5);
  @$pb.TagNumber(6)
  set size($fixnum.Int64 value) => $_setInt64(5, value);
  @$pb.TagNumber(6)
  $core.bool hasSize() => $_has(5);
  @$pb.TagNumber(6)
  void clearSize() => $_clearField(6);

  @$pb.TagNumber(7)
  $fixnum.Int64 get height => $_getI64(6);
  @$pb.TagNumber(7)
  set height($fixnum.Int64 value) => $_setInt64(6, value);
  @$pb.TagNumber(7)
  $core.bool hasHeight() => $_has(6);
  @$pb.TagNumber(7)
  void clearHeight() => $_clearField(7);

  /// 32-byte transaction Merkle/Merklix root.
  @$pb.TagNumber(8)
  $core.List<$core.int> get txRoot => $_getN(7);
  @$pb.TagNumber(8)
  set txRoot($core.List<$core.int> value) => $_setBytes(7, value);
  @$pb.TagNumber(8)
  $core.bool hasTxRoot() => $_has(7);
  @$pb.TagNumber(8)
  void clearTxRoot() => $_clearField(8);

  /// 32-byte state root.
  @$pb.TagNumber(9)
  $core.List<$core.int> get stateRoot => $_getN(8);
  @$pb.TagNumber(9)
  set stateRoot($core.List<$core.int> value) => $_setBytes(8, value);
  @$pb.TagNumber(9)
  $core.bool hasStateRoot() => $_has(8);
  @$pb.TagNumber(9)
  void clearStateRoot() => $_clearField(9);
}

/// Confirmed block summary.
class LotusBlockSummary extends $pb.GeneratedMessage {
  factory LotusBlockSummary({
    $core.List<$core.int>? blockId,
    $core.List<$core.int>? prevId,
    $fixnum.Int64? height,
    $fixnum.Int64? time,
    $fixnum.Int64? size,
    $core.int? txCount,
    $core.String? status,
    $fixnum.Int64? confirmations,
  }) {
    final result = LotusBlockSummary._();
    if (blockId != null) result.blockId = blockId;
    if (prevId != null) result.prevId = prevId;
    if (height != null) result.height = height;
    if (time != null) result.time = time;
    if (size != null) result.size = size;
    if (txCount != null) result.txCount = txCount;
    if (status != null) result.status = status;
    if (confirmations != null) result.confirmations = confirmations;
    return result;
  }

  LotusBlockSummary._();

  factory LotusBlockSummary.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockSummary()..mergeFromBuffer(data, registry);
  factory LotusBlockSummary.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockSummary()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBlockSummary',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBlockSummary.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'blockId', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        2, _omitFieldNames ? '' : 'prevId', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(3, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(4, _omitFieldNames ? '' : 'time', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(5, _omitFieldNames ? '' : 'size', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aI(6, _omitFieldNames ? '' : 'txCount', fieldType: $pb.PbFieldType.OU3)
    ..aOS(7, _omitFieldNames ? '' : 'status')
    ..a<$fixnum.Int64>(
        8, _omitFieldNames ? '' : 'confirmations', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockSummary clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockSummary copyWith(void Function(LotusBlockSummary) updates) =>
      super.copyWith((message) => updates(message as LotusBlockSummary))
          as LotusBlockSummary;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusBlockSummary() / LotusBlockSummary.new instead')
  static LotusBlockSummary create() => LotusBlockSummary._();
  static $pb.GeneratedMessage $_createMessage() => LotusBlockSummary._();
  @$core.override
  LotusBlockSummary createEmptyInstance() => LotusBlockSummary._();
  @$core.pragma('dart2js:noInline')
  static LotusBlockSummary getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusBlockSummary>(
          LotusBlockSummary.$_createMessage);
  static LotusBlockSummary? _defaultInstance;

  /// 32-byte block ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get blockId => $_getN(0);
  @$pb.TagNumber(1)
  set blockId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasBlockId() => $_has(0);
  @$pb.TagNumber(1)
  void clearBlockId() => $_clearField(1);

  /// 32-byte previous block ID.
  @$pb.TagNumber(2)
  $core.List<$core.int> get prevId => $_getN(1);
  @$pb.TagNumber(2)
  set prevId($core.List<$core.int> value) => $_setBytes(1, value);
  @$pb.TagNumber(2)
  $core.bool hasPrevId() => $_has(1);
  @$pb.TagNumber(2)
  void clearPrevId() => $_clearField(2);

  @$pb.TagNumber(3)
  $fixnum.Int64 get height => $_getI64(2);
  @$pb.TagNumber(3)
  set height($fixnum.Int64 value) => $_setInt64(2, value);
  @$pb.TagNumber(3)
  $core.bool hasHeight() => $_has(2);
  @$pb.TagNumber(3)
  void clearHeight() => $_clearField(3);

  @$pb.TagNumber(4)
  $fixnum.Int64 get time => $_getI64(3);
  @$pb.TagNumber(4)
  set time($fixnum.Int64 value) => $_setInt64(3, value);
  @$pb.TagNumber(4)
  $core.bool hasTime() => $_has(3);
  @$pb.TagNumber(4)
  void clearTime() => $_clearField(4);

  @$pb.TagNumber(5)
  $fixnum.Int64 get size => $_getI64(4);
  @$pb.TagNumber(5)
  set size($fixnum.Int64 value) => $_setInt64(4, value);
  @$pb.TagNumber(5)
  $core.bool hasSize() => $_has(4);
  @$pb.TagNumber(5)
  void clearSize() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.int get txCount => $_getIZ(5);
  @$pb.TagNumber(6)
  set txCount($core.int value) => $_setUnsignedInt32(5, value);
  @$pb.TagNumber(6)
  $core.bool hasTxCount() => $_has(5);
  @$pb.TagNumber(6)
  void clearTxCount() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.String get status => $_getSZ(6);
  @$pb.TagNumber(7)
  set status($core.String value) => $_setString(6, value);
  @$pb.TagNumber(7)
  $core.bool hasStatus() => $_has(6);
  @$pb.TagNumber(7)
  void clearStatus() => $_clearField(7);

  @$pb.TagNumber(8)
  $fixnum.Int64 get confirmations => $_getI64(7);
  @$pb.TagNumber(8)
  set confirmations($fixnum.Int64 value) => $_setInt64(7, value);
  @$pb.TagNumber(8)
  $core.bool hasConfirmations() => $_has(7);
  @$pb.TagNumber(8)
  void clearConfirmations() => $_clearField(8);
}

/// Confirmed block detail.
class LotusBlockDetail extends $pb.GeneratedMessage {
  factory LotusBlockDetail({
    LotusBlockSummary? summary,
    $core.List<$core.int>? headerWire,
    $core.String? bodyAvailability,
    $core.String? finality,
    LotusBlockHeader? header,
  }) {
    final result = LotusBlockDetail._();
    if (summary != null) result.summary = summary;
    if (headerWire != null) result.headerWire = headerWire;
    if (bodyAvailability != null) result.bodyAvailability = bodyAvailability;
    if (finality != null) result.finality = finality;
    if (header != null) result.header = header;
    return result;
  }

  LotusBlockDetail._();

  factory LotusBlockDetail.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockDetail()..mergeFromBuffer(data, registry);
  factory LotusBlockDetail.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockDetail()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBlockDetail',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBlockDetail.$_createMessage)
    ..aOM<LotusBlockSummary>(1, _omitFieldNames ? '' : 'summary',
        subBuilder: LotusBlockSummary.$_createMessage)
    ..a<$core.List<$core.int>>(
        2, _omitFieldNames ? '' : 'headerWire', $pb.PbFieldType.OY)
    ..aOS(3, _omitFieldNames ? '' : 'bodyAvailability')
    ..aOS(4, _omitFieldNames ? '' : 'finality')
    ..aOM<LotusBlockHeader>(5, _omitFieldNames ? '' : 'header',
        subBuilder: LotusBlockHeader.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockDetail clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockDetail copyWith(void Function(LotusBlockDetail) updates) =>
      super.copyWith((message) => updates(message as LotusBlockDetail))
          as LotusBlockDetail;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusBlockDetail() / LotusBlockDetail.new instead')
  static LotusBlockDetail create() => LotusBlockDetail._();
  static $pb.GeneratedMessage $_createMessage() => LotusBlockDetail._();
  @$core.override
  LotusBlockDetail createEmptyInstance() => LotusBlockDetail._();
  @$core.pragma('dart2js:noInline')
  static LotusBlockDetail getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusBlockDetail>(
          LotusBlockDetail.$_createMessage);
  static LotusBlockDetail? _defaultInstance;

  @$pb.TagNumber(1)
  LotusBlockSummary get summary => $_getN(0);
  @$pb.TagNumber(1)
  set summary(LotusBlockSummary value) => $_setField(1, value);
  @$pb.TagNumber(1)
  $core.bool hasSummary() => $_has(0);
  @$pb.TagNumber(1)
  void clearSummary() => $_clearField(1);
  @$pb.TagNumber(1)
  LotusBlockSummary ensureSummary() => $_ensure(0);

  /// Raw 134-byte header wire bytes.
  @$pb.TagNumber(2)
  $core.List<$core.int> get headerWire => $_getN(1);
  @$pb.TagNumber(2)
  set headerWire($core.List<$core.int> value) => $_setBytes(1, value);
  @$pb.TagNumber(2)
  $core.bool hasHeaderWire() => $_has(1);
  @$pb.TagNumber(2)
  void clearHeaderWire() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.String get bodyAvailability => $_getSZ(2);
  @$pb.TagNumber(3)
  set bodyAvailability($core.String value) => $_setString(2, value);
  @$pb.TagNumber(3)
  $core.bool hasBodyAvailability() => $_has(2);
  @$pb.TagNumber(3)
  void clearBodyAvailability() => $_clearField(3);

  @$pb.TagNumber(4)
  $core.String get finality => $_getSZ(3);
  @$pb.TagNumber(4)
  set finality($core.String value) => $_setString(3, value);
  @$pb.TagNumber(4)
  $core.bool hasFinality() => $_has(3);
  @$pb.TagNumber(4)
  void clearFinality() => $_clearField(4);

  @$pb.TagNumber(5)
  LotusBlockHeader get header => $_getN(4);
  @$pb.TagNumber(5)
  set header(LotusBlockHeader value) => $_setField(5, value);
  @$pb.TagNumber(5)
  $core.bool hasHeader() => $_has(4);
  @$pb.TagNumber(5)
  void clearHeader() => $_clearField(5);
  @$pb.TagNumber(5)
  LotusBlockHeader ensureHeader() => $_ensure(4);
}

/// Response for GET /explorer/blocks.
class LotusBlocksResponse extends $pb.GeneratedMessage {
  factory LotusBlocksResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<LotusBlockSummary>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
  }) {
    final result = LotusBlocksResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    return result;
  }

  LotusBlocksResponse._();

  factory LotusBlocksResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlocksResponse()..mergeFromBuffer(data, registry);
  factory LotusBlocksResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlocksResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBlocksResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBlocksResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<LotusBlockSummary>(4, _omitFieldNames ? '' : 'items',
        subBuilder: LotusBlockSummary.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlocksResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlocksResponse copyWith(void Function(LotusBlocksResponse) updates) =>
      super.copyWith((message) => updates(message as LotusBlocksResponse))
          as LotusBlocksResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core
      .Deprecated('Use LotusBlocksResponse() / LotusBlocksResponse.new instead')
  static LotusBlocksResponse create() => LotusBlocksResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusBlocksResponse._();
  @$core.override
  LotusBlocksResponse createEmptyInstance() => LotusBlocksResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusBlocksResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusBlocksResponse>(
          LotusBlocksResponse.$_createMessage);
  static LotusBlocksResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<LotusBlockSummary> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);
}

/// Response for GET /explorer/blocks/by-height/:height and GET /explorer/blocks/:block_id.
class LotusBlockResponse extends $pb.GeneratedMessage {
  factory LotusBlockResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    LotusBlockDetail? block,
  }) {
    final result = LotusBlockResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (block != null) result.block = block;
    return result;
  }

  LotusBlockResponse._();

  factory LotusBlockResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockResponse()..mergeFromBuffer(data, registry);
  factory LotusBlockResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBlockResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBlockResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..aOM<LotusBlockDetail>(4, _omitFieldNames ? '' : 'block',
        subBuilder: LotusBlockDetail.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockResponse copyWith(void Function(LotusBlockResponse) updates) =>
      super.copyWith((message) => updates(message as LotusBlockResponse))
          as LotusBlockResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusBlockResponse() / LotusBlockResponse.new instead')
  static LotusBlockResponse create() => LotusBlockResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusBlockResponse._();
  @$core.override
  LotusBlockResponse createEmptyInstance() => LotusBlockResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusBlockResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusBlockResponse>(
          LotusBlockResponse.$_createMessage);
  static LotusBlockResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  LotusBlockDetail get block => $_getN(3);
  @$pb.TagNumber(4)
  set block(LotusBlockDetail value) => $_setField(4, value);
  @$pb.TagNumber(4)
  $core.bool hasBlock() => $_has(3);
  @$pb.TagNumber(4)
  void clearBlock() => $_clearField(4);
  @$pb.TagNumber(4)
  LotusBlockDetail ensureBlock() => $_ensure(3);
}

/// Block coordinates for a transaction summary.
class LotusBlockTxLocation extends $pb.GeneratedMessage {
  factory LotusBlockTxLocation({
    $core.List<$core.int>? blockId,
    $fixnum.Int64? height,
    $core.int? txIndex,
  }) {
    final result = LotusBlockTxLocation._();
    if (blockId != null) result.blockId = blockId;
    if (height != null) result.height = height;
    if (txIndex != null) result.txIndex = txIndex;
    return result;
  }

  LotusBlockTxLocation._();

  factory LotusBlockTxLocation.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockTxLocation()..mergeFromBuffer(data, registry);
  factory LotusBlockTxLocation.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockTxLocation()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBlockTxLocation',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBlockTxLocation.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'blockId', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(2, _omitFieldNames ? '' : 'height', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aI(3, _omitFieldNames ? '' : 'txIndex', fieldType: $pb.PbFieldType.OU3)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockTxLocation clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockTxLocation copyWith(void Function(LotusBlockTxLocation) updates) =>
      super.copyWith((message) => updates(message as LotusBlockTxLocation))
          as LotusBlockTxLocation;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusBlockTxLocation() / LotusBlockTxLocation.new instead')
  static LotusBlockTxLocation create() => LotusBlockTxLocation._();
  static $pb.GeneratedMessage $_createMessage() => LotusBlockTxLocation._();
  @$core.override
  LotusBlockTxLocation createEmptyInstance() => LotusBlockTxLocation._();
  @$core.pragma('dart2js:noInline')
  static LotusBlockTxLocation getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusBlockTxLocation>(
          LotusBlockTxLocation.$_createMessage);
  static LotusBlockTxLocation? _defaultInstance;

  /// 32-byte block ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get blockId => $_getN(0);
  @$pb.TagNumber(1)
  set blockId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasBlockId() => $_has(0);
  @$pb.TagNumber(1)
  void clearBlockId() => $_clearField(1);

  @$pb.TagNumber(2)
  $fixnum.Int64 get height => $_getI64(1);
  @$pb.TagNumber(2)
  set height($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasHeight() => $_has(1);
  @$pb.TagNumber(2)
  void clearHeight() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.int get txIndex => $_getIZ(2);
  @$pb.TagNumber(3)
  set txIndex($core.int value) => $_setUnsignedInt32(2, value);
  @$pb.TagNumber(3)
  $core.bool hasTxIndex() => $_has(2);
  @$pb.TagNumber(3)
  void clearTxIndex() => $_clearField(3);
}

/// Confirmed transaction summary.
class LotusTxSummary extends $pb.GeneratedMessage {
  factory LotusTxSummary({
    $core.List<$core.int>? txid,
    $core.List<$core.int>? txhash,
    LotusBlockTxLocation? location,
    $core.String? status,
    $fixnum.Int64? confirmations,
    $core.int? inputCount,
    $core.int? outputCount,
    $fixnum.Int64? wireSize,
  }) {
    final result = LotusTxSummary._();
    if (txid != null) result.txid = txid;
    if (txhash != null) result.txhash = txhash;
    if (location != null) result.location = location;
    if (status != null) result.status = status;
    if (confirmations != null) result.confirmations = confirmations;
    if (inputCount != null) result.inputCount = inputCount;
    if (outputCount != null) result.outputCount = outputCount;
    if (wireSize != null) result.wireSize = wireSize;
    return result;
  }

  LotusTxSummary._();

  factory LotusTxSummary.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxSummary()..mergeFromBuffer(data, registry);
  factory LotusTxSummary.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxSummary()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxSummary',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxSummary.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'txid', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        2, _omitFieldNames ? '' : 'txhash', $pb.PbFieldType.OY)
    ..aOM<LotusBlockTxLocation>(3, _omitFieldNames ? '' : 'location',
        subBuilder: LotusBlockTxLocation.$_createMessage)
    ..aOS(4, _omitFieldNames ? '' : 'status')
    ..a<$fixnum.Int64>(
        5, _omitFieldNames ? '' : 'confirmations', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aI(6, _omitFieldNames ? '' : 'inputCount', fieldType: $pb.PbFieldType.OU3)
    ..aI(7, _omitFieldNames ? '' : 'outputCount',
        fieldType: $pb.PbFieldType.OU3)
    ..a<$fixnum.Int64>(
        8, _omitFieldNames ? '' : 'wireSize', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxSummary clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxSummary copyWith(void Function(LotusTxSummary) updates) =>
      super.copyWith((message) => updates(message as LotusTxSummary))
          as LotusTxSummary;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusTxSummary() / LotusTxSummary.new instead')
  static LotusTxSummary create() => LotusTxSummary._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxSummary._();
  @$core.override
  LotusTxSummary createEmptyInstance() => LotusTxSummary._();
  @$core.pragma('dart2js:noInline')
  static LotusTxSummary getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusTxSummary>(
          LotusTxSummary.$_createMessage);
  static LotusTxSummary? _defaultInstance;

  /// 32-byte transaction ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get txid => $_getN(0);
  @$pb.TagNumber(1)
  set txid($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasTxid() => $_has(0);
  @$pb.TagNumber(1)
  void clearTxid() => $_clearField(1);

  /// 32-byte transaction hash.
  @$pb.TagNumber(2)
  $core.List<$core.int> get txhash => $_getN(1);
  @$pb.TagNumber(2)
  set txhash($core.List<$core.int> value) => $_setBytes(1, value);
  @$pb.TagNumber(2)
  $core.bool hasTxhash() => $_has(1);
  @$pb.TagNumber(2)
  void clearTxhash() => $_clearField(2);

  @$pb.TagNumber(3)
  LotusBlockTxLocation get location => $_getN(2);
  @$pb.TagNumber(3)
  set location(LotusBlockTxLocation value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasLocation() => $_has(2);
  @$pb.TagNumber(3)
  void clearLocation() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusBlockTxLocation ensureLocation() => $_ensure(2);

  @$pb.TagNumber(4)
  $core.String get status => $_getSZ(3);
  @$pb.TagNumber(4)
  set status($core.String value) => $_setString(3, value);
  @$pb.TagNumber(4)
  $core.bool hasStatus() => $_has(3);
  @$pb.TagNumber(4)
  void clearStatus() => $_clearField(4);

  @$pb.TagNumber(5)
  $fixnum.Int64 get confirmations => $_getI64(4);
  @$pb.TagNumber(5)
  set confirmations($fixnum.Int64 value) => $_setInt64(4, value);
  @$pb.TagNumber(5)
  $core.bool hasConfirmations() => $_has(4);
  @$pb.TagNumber(5)
  void clearConfirmations() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.int get inputCount => $_getIZ(5);
  @$pb.TagNumber(6)
  set inputCount($core.int value) => $_setUnsignedInt32(5, value);
  @$pb.TagNumber(6)
  $core.bool hasInputCount() => $_has(5);
  @$pb.TagNumber(6)
  void clearInputCount() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.int get outputCount => $_getIZ(6);
  @$pb.TagNumber(7)
  set outputCount($core.int value) => $_setUnsignedInt32(6, value);
  @$pb.TagNumber(7)
  $core.bool hasOutputCount() => $_has(6);
  @$pb.TagNumber(7)
  void clearOutputCount() => $_clearField(7);

  @$pb.TagNumber(8)
  $fixnum.Int64 get wireSize => $_getI64(7);
  @$pb.TagNumber(8)
  set wireSize($fixnum.Int64 value) => $_setInt64(7, value);
  @$pb.TagNumber(8)
  $core.bool hasWireSize() => $_has(7);
  @$pb.TagNumber(8)
  void clearWireSize() => $_clearField(8);
}

/// Confirmed transaction detail.
class LotusTxDetail extends $pb.GeneratedMessage {
  factory LotusTxDetail({
    LotusTxSummary? summary,
    $fixnum.Int64? lock,
    $core.bool? coreAvailable,
    $core.bool? witnessAvailable,
    $core.bool? wireAvailable,
    $core.String? finality,
    $core.String? accountingAvailability,
  }) {
    final result = LotusTxDetail._();
    if (summary != null) result.summary = summary;
    if (lock != null) result.lock = lock;
    if (coreAvailable != null) result.coreAvailable = coreAvailable;
    if (witnessAvailable != null) result.witnessAvailable = witnessAvailable;
    if (wireAvailable != null) result.wireAvailable = wireAvailable;
    if (finality != null) result.finality = finality;
    if (accountingAvailability != null)
      result.accountingAvailability = accountingAvailability;
    return result;
  }

  LotusTxDetail._();

  factory LotusTxDetail.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxDetail()..mergeFromBuffer(data, registry);
  factory LotusTxDetail.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxDetail()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxDetail',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxDetail.$_createMessage)
    ..aOM<LotusTxSummary>(1, _omitFieldNames ? '' : 'summary',
        subBuilder: LotusTxSummary.$_createMessage)
    ..a<$fixnum.Int64>(2, _omitFieldNames ? '' : 'lock', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aOB(3, _omitFieldNames ? '' : 'coreAvailable')
    ..aOB(4, _omitFieldNames ? '' : 'witnessAvailable')
    ..aOB(5, _omitFieldNames ? '' : 'wireAvailable')
    ..aOS(6, _omitFieldNames ? '' : 'finality')
    ..aOS(7, _omitFieldNames ? '' : 'accountingAvailability')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxDetail clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxDetail copyWith(void Function(LotusTxDetail) updates) =>
      super.copyWith((message) => updates(message as LotusTxDetail))
          as LotusTxDetail;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusTxDetail() / LotusTxDetail.new instead')
  static LotusTxDetail create() => LotusTxDetail._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxDetail._();
  @$core.override
  LotusTxDetail createEmptyInstance() => LotusTxDetail._();
  @$core.pragma('dart2js:noInline')
  static LotusTxDetail getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusTxDetail>(
          LotusTxDetail.$_createMessage);
  static LotusTxDetail? _defaultInstance;

  @$pb.TagNumber(1)
  LotusTxSummary get summary => $_getN(0);
  @$pb.TagNumber(1)
  set summary(LotusTxSummary value) => $_setField(1, value);
  @$pb.TagNumber(1)
  $core.bool hasSummary() => $_has(0);
  @$pb.TagNumber(1)
  void clearSummary() => $_clearField(1);
  @$pb.TagNumber(1)
  LotusTxSummary ensureSummary() => $_ensure(0);

  @$pb.TagNumber(2)
  $fixnum.Int64 get lock => $_getI64(1);
  @$pb.TagNumber(2)
  set lock($fixnum.Int64 value) => $_setInt64(1, value);
  @$pb.TagNumber(2)
  $core.bool hasLock() => $_has(1);
  @$pb.TagNumber(2)
  void clearLock() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.bool get coreAvailable => $_getBF(2);
  @$pb.TagNumber(3)
  set coreAvailable($core.bool value) => $_setBool(2, value);
  @$pb.TagNumber(3)
  $core.bool hasCoreAvailable() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoreAvailable() => $_clearField(3);

  @$pb.TagNumber(4)
  $core.bool get witnessAvailable => $_getBF(3);
  @$pb.TagNumber(4)
  set witnessAvailable($core.bool value) => $_setBool(3, value);
  @$pb.TagNumber(4)
  $core.bool hasWitnessAvailable() => $_has(3);
  @$pb.TagNumber(4)
  void clearWitnessAvailable() => $_clearField(4);

  @$pb.TagNumber(5)
  $core.bool get wireAvailable => $_getBF(4);
  @$pb.TagNumber(5)
  set wireAvailable($core.bool value) => $_setBool(4, value);
  @$pb.TagNumber(5)
  $core.bool hasWireAvailable() => $_has(4);
  @$pb.TagNumber(5)
  void clearWireAvailable() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.String get finality => $_getSZ(5);
  @$pb.TagNumber(6)
  set finality($core.String value) => $_setString(5, value);
  @$pb.TagNumber(6)
  $core.bool hasFinality() => $_has(5);
  @$pb.TagNumber(6)
  void clearFinality() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.String get accountingAvailability => $_getSZ(6);
  @$pb.TagNumber(7)
  set accountingAvailability($core.String value) => $_setString(6, value);
  @$pb.TagNumber(7)
  $core.bool hasAccountingAvailability() => $_has(6);
  @$pb.TagNumber(7)
  void clearAccountingAvailability() => $_clearField(7);
}

/// Response for GET /explorer/blocks/:block_id/transactions.
class LotusBlockTxsResponse extends $pb.GeneratedMessage {
  factory LotusBlockTxsResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<LotusTxSummary>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
  }) {
    final result = LotusBlockTxsResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    return result;
  }

  LotusBlockTxsResponse._();

  factory LotusBlockTxsResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockTxsResponse()..mergeFromBuffer(data, registry);
  factory LotusBlockTxsResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusBlockTxsResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusBlockTxsResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusBlockTxsResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<LotusTxSummary>(4, _omitFieldNames ? '' : 'items',
        subBuilder: LotusTxSummary.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockTxsResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusBlockTxsResponse copyWith(
          void Function(LotusBlockTxsResponse) updates) =>
      super.copyWith((message) => updates(message as LotusBlockTxsResponse))
          as LotusBlockTxsResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusBlockTxsResponse() / LotusBlockTxsResponse.new instead')
  static LotusBlockTxsResponse create() => LotusBlockTxsResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusBlockTxsResponse._();
  @$core.override
  LotusBlockTxsResponse createEmptyInstance() => LotusBlockTxsResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusBlockTxsResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusBlockTxsResponse>(
          LotusBlockTxsResponse.$_createMessage);
  static LotusBlockTxsResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<LotusTxSummary> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);
}

/// Response for GET /explorer/transactions/by-id/:txid and GET /explorer/transactions/by-hash/:txhash.
class LotusTxResponse extends $pb.GeneratedMessage {
  factory LotusTxResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    LotusTxDetail? tx,
  }) {
    final result = LotusTxResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (tx != null) result.tx = tx;
    return result;
  }

  LotusTxResponse._();

  factory LotusTxResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxResponse()..mergeFromBuffer(data, registry);
  factory LotusTxResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..aOM<LotusTxDetail>(4, _omitFieldNames ? '' : 'tx',
        subBuilder: LotusTxDetail.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxResponse copyWith(void Function(LotusTxResponse) updates) =>
      super.copyWith((message) => updates(message as LotusTxResponse))
          as LotusTxResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusTxResponse() / LotusTxResponse.new instead')
  static LotusTxResponse create() => LotusTxResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxResponse._();
  @$core.override
  LotusTxResponse createEmptyInstance() => LotusTxResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusTxResponse getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusTxResponse>(
          LotusTxResponse.$_createMessage);
  static LotusTxResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  LotusTxDetail get tx => $_getN(3);
  @$pb.TagNumber(4)
  set tx(LotusTxDetail value) => $_setField(4, value);
  @$pb.TagNumber(4)
  $core.bool hasTx() => $_has(3);
  @$pb.TagNumber(4)
  void clearTx() => $_clearField(4);
  @$pb.TagNumber(4)
  LotusTxDetail ensureTx() => $_ensure(3);
}

/// Coinbase data presence and wire reference.
class LotusCoinbaseData extends $pb.GeneratedMessage {
  factory LotusCoinbaseData({
    $core.bool? present,
    LotusWireRange? wireRef,
  }) {
    final result = LotusCoinbaseData._();
    if (present != null) result.present = present;
    if (wireRef != null) result.wireRef = wireRef;
    return result;
  }

  LotusCoinbaseData._();

  factory LotusCoinbaseData.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusCoinbaseData()..mergeFromBuffer(data, registry);
  factory LotusCoinbaseData.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusCoinbaseData()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusCoinbaseData',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusCoinbaseData.$_createMessage)
    ..aOB(1, _omitFieldNames ? '' : 'present')
    ..aOM<LotusWireRange>(2, _omitFieldNames ? '' : 'wireRef',
        subBuilder: LotusWireRange.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusCoinbaseData clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusCoinbaseData copyWith(void Function(LotusCoinbaseData) updates) =>
      super.copyWith((message) => updates(message as LotusCoinbaseData))
          as LotusCoinbaseData;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusCoinbaseData() / LotusCoinbaseData.new instead')
  static LotusCoinbaseData create() => LotusCoinbaseData._();
  static $pb.GeneratedMessage $_createMessage() => LotusCoinbaseData._();
  @$core.override
  LotusCoinbaseData createEmptyInstance() => LotusCoinbaseData._();
  @$core.pragma('dart2js:noInline')
  static LotusCoinbaseData getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusCoinbaseData>(
          LotusCoinbaseData.$_createMessage);
  static LotusCoinbaseData? _defaultInstance;

  @$pb.TagNumber(1)
  $core.bool get present => $_getBF(0);
  @$pb.TagNumber(1)
  set present($core.bool value) => $_setBool(0, value);
  @$pb.TagNumber(1)
  $core.bool hasPresent() => $_has(0);
  @$pb.TagNumber(1)
  void clearPresent() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusWireRange get wireRef => $_getN(1);
  @$pb.TagNumber(2)
  set wireRef(LotusWireRange value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasWireRef() => $_has(1);
  @$pb.TagNumber(2)
  void clearWireRef() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusWireRange ensureWireRef() => $_ensure(1);
}

/// Resolved spent coin for a transaction input.
class LotusResolvedCoin extends $pb.GeneratedMessage {
  factory LotusResolvedCoin({
    $core.String? availability,
    LotusOutputRecord? output,
  }) {
    final result = LotusResolvedCoin._();
    if (availability != null) result.availability = availability;
    if (output != null) result.output = output;
    return result;
  }

  LotusResolvedCoin._();

  factory LotusResolvedCoin.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusResolvedCoin()..mergeFromBuffer(data, registry);
  factory LotusResolvedCoin.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusResolvedCoin()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusResolvedCoin',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusResolvedCoin.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'availability')
    ..aOM<LotusOutputRecord>(2, _omitFieldNames ? '' : 'output',
        subBuilder: LotusOutputRecord.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusResolvedCoin clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusResolvedCoin copyWith(void Function(LotusResolvedCoin) updates) =>
      super.copyWith((message) => updates(message as LotusResolvedCoin))
          as LotusResolvedCoin;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusResolvedCoin() / LotusResolvedCoin.new instead')
  static LotusResolvedCoin create() => LotusResolvedCoin._();
  static $pb.GeneratedMessage $_createMessage() => LotusResolvedCoin._();
  @$core.override
  LotusResolvedCoin createEmptyInstance() => LotusResolvedCoin._();
  @$core.pragma('dart2js:noInline')
  static LotusResolvedCoin getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusResolvedCoin>(
          LotusResolvedCoin.$_createMessage);
  static LotusResolvedCoin? _defaultInstance;

  /// "complete" or "not_applicable".
  @$pb.TagNumber(1)
  $core.String get availability => $_getSZ(0);
  @$pb.TagNumber(1)
  set availability($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasAvailability() => $_has(0);
  @$pb.TagNumber(1)
  void clearAvailability() => $_clearField(1);

  /// Present when `availability == "complete"`.
  @$pb.TagNumber(2)
  LotusOutputRecord get output => $_getN(1);
  @$pb.TagNumber(2)
  set output(LotusOutputRecord value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasOutput() => $_has(1);
  @$pb.TagNumber(2)
  void clearOutput() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusOutputRecord ensureOutput() => $_ensure(1);
}

/// Confirmed transaction input record.
class LotusTxInputRecord extends $pb.GeneratedMessage {
  factory LotusTxInputRecord({
    $core.int? inputIndex,
    $core.int? flags,
    $core.String? kind,
    $core.List<$core.int>? prevTxid,
    $core.int? prevIndex,
    $core.int? sequence,
    $core.int? pathIndex,
    $core.int? witnessCount,
    LotusCoinbaseData? coinbaseData,
    LotusResolvedCoin? resolvedCoin,
  }) {
    final result = LotusTxInputRecord._();
    if (inputIndex != null) result.inputIndex = inputIndex;
    if (flags != null) result.flags = flags;
    if (kind != null) result.kind = kind;
    if (prevTxid != null) result.prevTxid = prevTxid;
    if (prevIndex != null) result.prevIndex = prevIndex;
    if (sequence != null) result.sequence = sequence;
    if (pathIndex != null) result.pathIndex = pathIndex;
    if (witnessCount != null) result.witnessCount = witnessCount;
    if (coinbaseData != null) result.coinbaseData = coinbaseData;
    if (resolvedCoin != null) result.resolvedCoin = resolvedCoin;
    return result;
  }

  LotusTxInputRecord._();

  factory LotusTxInputRecord.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxInputRecord()..mergeFromBuffer(data, registry);
  factory LotusTxInputRecord.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxInputRecord()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxInputRecord',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxInputRecord.$_createMessage)
    ..aI(1, _omitFieldNames ? '' : 'inputIndex', fieldType: $pb.PbFieldType.OU3)
    ..aI(2, _omitFieldNames ? '' : 'flags', fieldType: $pb.PbFieldType.OU3)
    ..aOS(3, _omitFieldNames ? '' : 'kind')
    ..a<$core.List<$core.int>>(
        4, _omitFieldNames ? '' : 'prevTxid', $pb.PbFieldType.OY)
    ..aI(5, _omitFieldNames ? '' : 'prevIndex', fieldType: $pb.PbFieldType.OU3)
    ..aI(6, _omitFieldNames ? '' : 'sequence', fieldType: $pb.PbFieldType.OU3)
    ..aI(7, _omitFieldNames ? '' : 'pathIndex', fieldType: $pb.PbFieldType.OU3)
    ..aI(8, _omitFieldNames ? '' : 'witnessCount',
        fieldType: $pb.PbFieldType.OU3)
    ..aOM<LotusCoinbaseData>(9, _omitFieldNames ? '' : 'coinbaseData',
        subBuilder: LotusCoinbaseData.$_createMessage)
    ..aOM<LotusResolvedCoin>(10, _omitFieldNames ? '' : 'resolvedCoin',
        subBuilder: LotusResolvedCoin.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxInputRecord clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxInputRecord copyWith(void Function(LotusTxInputRecord) updates) =>
      super.copyWith((message) => updates(message as LotusTxInputRecord))
          as LotusTxInputRecord;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusTxInputRecord() / LotusTxInputRecord.new instead')
  static LotusTxInputRecord create() => LotusTxInputRecord._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxInputRecord._();
  @$core.override
  LotusTxInputRecord createEmptyInstance() => LotusTxInputRecord._();
  @$core.pragma('dart2js:noInline')
  static LotusTxInputRecord getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusTxInputRecord>(
          LotusTxInputRecord.$_createMessage);
  static LotusTxInputRecord? _defaultInstance;

  @$pb.TagNumber(1)
  $core.int get inputIndex => $_getIZ(0);
  @$pb.TagNumber(1)
  set inputIndex($core.int value) => $_setUnsignedInt32(0, value);
  @$pb.TagNumber(1)
  $core.bool hasInputIndex() => $_has(0);
  @$pb.TagNumber(1)
  void clearInputIndex() => $_clearField(1);

  /// The index's number for `kind`: 1 spend, 2 coinbase, 3 mint, 4
  /// legacy_spend, 5 legacy_coinbase, 6 expired_spend. It is not the input
  /// kind byte of the transaction, where an expired spend is 4.
  @$pb.TagNumber(2)
  $core.int get flags => $_getIZ(1);
  @$pb.TagNumber(2)
  set flags($core.int value) => $_setUnsignedInt32(1, value);
  @$pb.TagNumber(2)
  $core.bool hasFlags() => $_has(1);
  @$pb.TagNumber(2)
  void clearFlags() => $_clearField(2);

  /// "spend", "legacy_spend", "coinbase", "legacy_coinbase", "mint", and
  /// "expired_spend" for an input that took a coin under the expiry rule:
  /// anyone may spend a coin from its expiry height on, with an input that
  /// names the coin and carries no witness. Its resolved_coin is the coin
  /// taken; the transaction that holds the input is who took it.
  @$pb.TagNumber(3)
  $core.String get kind => $_getSZ(2);
  @$pb.TagNumber(3)
  set kind($core.String value) => $_setString(2, value);
  @$pb.TagNumber(3)
  $core.bool hasKind() => $_has(2);
  @$pb.TagNumber(3)
  void clearKind() => $_clearField(3);

  /// 32-byte previous txid.
  @$pb.TagNumber(4)
  $core.List<$core.int> get prevTxid => $_getN(3);
  @$pb.TagNumber(4)
  set prevTxid($core.List<$core.int> value) => $_setBytes(3, value);
  @$pb.TagNumber(4)
  $core.bool hasPrevTxid() => $_has(3);
  @$pb.TagNumber(4)
  void clearPrevTxid() => $_clearField(4);

  @$pb.TagNumber(5)
  $core.int get prevIndex => $_getIZ(4);
  @$pb.TagNumber(5)
  set prevIndex($core.int value) => $_setUnsignedInt32(4, value);
  @$pb.TagNumber(5)
  $core.bool hasPrevIndex() => $_has(4);
  @$pb.TagNumber(5)
  void clearPrevIndex() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.int get sequence => $_getIZ(5);
  @$pb.TagNumber(6)
  set sequence($core.int value) => $_setUnsignedInt32(5, value);
  @$pb.TagNumber(6)
  $core.bool hasSequence() => $_has(5);
  @$pb.TagNumber(6)
  void clearSequence() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.int get pathIndex => $_getIZ(6);
  @$pb.TagNumber(7)
  set pathIndex($core.int value) => $_setUnsignedInt32(6, value);
  @$pb.TagNumber(7)
  $core.bool hasPathIndex() => $_has(6);
  @$pb.TagNumber(7)
  void clearPathIndex() => $_clearField(7);

  @$pb.TagNumber(8)
  $core.int get witnessCount => $_getIZ(7);
  @$pb.TagNumber(8)
  set witnessCount($core.int value) => $_setUnsignedInt32(7, value);
  @$pb.TagNumber(8)
  $core.bool hasWitnessCount() => $_has(7);
  @$pb.TagNumber(8)
  void clearWitnessCount() => $_clearField(8);

  @$pb.TagNumber(9)
  LotusCoinbaseData get coinbaseData => $_getN(8);
  @$pb.TagNumber(9)
  set coinbaseData(LotusCoinbaseData value) => $_setField(9, value);
  @$pb.TagNumber(9)
  $core.bool hasCoinbaseData() => $_has(8);
  @$pb.TagNumber(9)
  void clearCoinbaseData() => $_clearField(9);
  @$pb.TagNumber(9)
  LotusCoinbaseData ensureCoinbaseData() => $_ensure(8);

  @$pb.TagNumber(10)
  LotusResolvedCoin get resolvedCoin => $_getN(9);
  @$pb.TagNumber(10)
  set resolvedCoin(LotusResolvedCoin value) => $_setField(10, value);
  @$pb.TagNumber(10)
  $core.bool hasResolvedCoin() => $_has(9);
  @$pb.TagNumber(10)
  void clearResolvedCoin() => $_clearField(10);
  @$pb.TagNumber(10)
  LotusResolvedCoin ensureResolvedCoin() => $_ensure(9);
}

/// Response for GET /explorer/transactions/by-id/:txid/inputs.
class LotusTxInputsResponse extends $pb.GeneratedMessage {
  factory LotusTxInputsResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<LotusTxInputRecord>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
  }) {
    final result = LotusTxInputsResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    return result;
  }

  LotusTxInputsResponse._();

  factory LotusTxInputsResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxInputsResponse()..mergeFromBuffer(data, registry);
  factory LotusTxInputsResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxInputsResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxInputsResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxInputsResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<LotusTxInputRecord>(4, _omitFieldNames ? '' : 'items',
        subBuilder: LotusTxInputRecord.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxInputsResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxInputsResponse copyWith(
          void Function(LotusTxInputsResponse) updates) =>
      super.copyWith((message) => updates(message as LotusTxInputsResponse))
          as LotusTxInputsResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusTxInputsResponse() / LotusTxInputsResponse.new instead')
  static LotusTxInputsResponse create() => LotusTxInputsResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxInputsResponse._();
  @$core.override
  LotusTxInputsResponse createEmptyInstance() => LotusTxInputsResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusTxInputsResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusTxInputsResponse>(
          LotusTxInputsResponse.$_createMessage);
  static LotusTxInputsResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<LotusTxInputRecord> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);
}

/// Response for GET /explorer/transactions/by-id/:txid/outputs.
class LotusTxOutputsResponse extends $pb.GeneratedMessage {
  factory LotusTxOutputsResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<LotusOutputRecord>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
  }) {
    final result = LotusTxOutputsResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    return result;
  }

  LotusTxOutputsResponse._();

  factory LotusTxOutputsResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxOutputsResponse()..mergeFromBuffer(data, registry);
  factory LotusTxOutputsResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxOutputsResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxOutputsResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxOutputsResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<LotusOutputRecord>(4, _omitFieldNames ? '' : 'items',
        subBuilder: LotusOutputRecord.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxOutputsResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxOutputsResponse copyWith(
          void Function(LotusTxOutputsResponse) updates) =>
      super.copyWith((message) => updates(message as LotusTxOutputsResponse))
          as LotusTxOutputsResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusTxOutputsResponse() / LotusTxOutputsResponse.new instead')
  static LotusTxOutputsResponse create() => LotusTxOutputsResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxOutputsResponse._();
  @$core.override
  LotusTxOutputsResponse createEmptyInstance() => LotusTxOutputsResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusTxOutputsResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusTxOutputsResponse>(
          LotusTxOutputsResponse.$_createMessage);
  static LotusTxOutputsResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<LotusOutputRecord> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);
}

/// Witness sibling/argument table reference.
class LotusWitnessTableRef extends $pb.GeneratedMessage {
  factory LotusWitnessTableRef({
    $core.int? count,
    LotusWireRange? tableRef,
  }) {
    final result = LotusWitnessTableRef._();
    if (count != null) result.count = count;
    if (tableRef != null) result.tableRef = tableRef;
    return result;
  }

  LotusWitnessTableRef._();

  factory LotusWitnessTableRef.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusWitnessTableRef()..mergeFromBuffer(data, registry);
  factory LotusWitnessTableRef.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusWitnessTableRef()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusWitnessTableRef',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusWitnessTableRef.$_createMessage)
    ..aI(1, _omitFieldNames ? '' : 'count', fieldType: $pb.PbFieldType.OU3)
    ..aOM<LotusWireRange>(2, _omitFieldNames ? '' : 'tableRef',
        subBuilder: LotusWireRange.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusWitnessTableRef clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusWitnessTableRef copyWith(void Function(LotusWitnessTableRef) updates) =>
      super.copyWith((message) => updates(message as LotusWitnessTableRef))
          as LotusWitnessTableRef;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusWitnessTableRef() / LotusWitnessTableRef.new instead')
  static LotusWitnessTableRef create() => LotusWitnessTableRef._();
  static $pb.GeneratedMessage $_createMessage() => LotusWitnessTableRef._();
  @$core.override
  LotusWitnessTableRef createEmptyInstance() => LotusWitnessTableRef._();
  @$core.pragma('dart2js:noInline')
  static LotusWitnessTableRef getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusWitnessTableRef>(
          LotusWitnessTableRef.$_createMessage);
  static LotusWitnessTableRef? _defaultInstance;

  @$pb.TagNumber(1)
  $core.int get count => $_getIZ(0);
  @$pb.TagNumber(1)
  set count($core.int value) => $_setUnsignedInt32(0, value);
  @$pb.TagNumber(1)
  $core.bool hasCount() => $_has(0);
  @$pb.TagNumber(1)
  void clearCount() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusWireRange get tableRef => $_getN(1);
  @$pb.TagNumber(2)
  set tableRef(LotusWireRange value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasTableRef() => $_has(1);
  @$pb.TagNumber(2)
  void clearTableRef() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusWireRange ensureTableRef() => $_ensure(1);
}

/// Confirmed transaction witness record.
class LotusWitnessRecord extends $pb.GeneratedMessage {
  factory LotusWitnessRecord({
    $core.int? witnessIndex,
    LotusWireRange? script,
    LotusWitnessTableRef? siblings,
    LotusWitnessTableRef? arguments,
  }) {
    final result = LotusWitnessRecord._();
    if (witnessIndex != null) result.witnessIndex = witnessIndex;
    if (script != null) result.script = script;
    if (siblings != null) result.siblings = siblings;
    if (arguments != null) result.arguments = arguments;
    return result;
  }

  LotusWitnessRecord._();

  factory LotusWitnessRecord.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusWitnessRecord()..mergeFromBuffer(data, registry);
  factory LotusWitnessRecord.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusWitnessRecord()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusWitnessRecord',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusWitnessRecord.$_createMessage)
    ..aI(1, _omitFieldNames ? '' : 'witnessIndex',
        fieldType: $pb.PbFieldType.OU3)
    ..aOM<LotusWireRange>(2, _omitFieldNames ? '' : 'script',
        subBuilder: LotusWireRange.$_createMessage)
    ..aOM<LotusWitnessTableRef>(3, _omitFieldNames ? '' : 'siblings',
        subBuilder: LotusWitnessTableRef.$_createMessage)
    ..aOM<LotusWitnessTableRef>(4, _omitFieldNames ? '' : 'arguments',
        subBuilder: LotusWitnessTableRef.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusWitnessRecord clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusWitnessRecord copyWith(void Function(LotusWitnessRecord) updates) =>
      super.copyWith((message) => updates(message as LotusWitnessRecord))
          as LotusWitnessRecord;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusWitnessRecord() / LotusWitnessRecord.new instead')
  static LotusWitnessRecord create() => LotusWitnessRecord._();
  static $pb.GeneratedMessage $_createMessage() => LotusWitnessRecord._();
  @$core.override
  LotusWitnessRecord createEmptyInstance() => LotusWitnessRecord._();
  @$core.pragma('dart2js:noInline')
  static LotusWitnessRecord getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusWitnessRecord>(
          LotusWitnessRecord.$_createMessage);
  static LotusWitnessRecord? _defaultInstance;

  @$pb.TagNumber(1)
  $core.int get witnessIndex => $_getIZ(0);
  @$pb.TagNumber(1)
  set witnessIndex($core.int value) => $_setUnsignedInt32(0, value);
  @$pb.TagNumber(1)
  $core.bool hasWitnessIndex() => $_has(0);
  @$pb.TagNumber(1)
  void clearWitnessIndex() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusWireRange get script => $_getN(1);
  @$pb.TagNumber(2)
  set script(LotusWireRange value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasScript() => $_has(1);
  @$pb.TagNumber(2)
  void clearScript() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusWireRange ensureScript() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusWitnessTableRef get siblings => $_getN(2);
  @$pb.TagNumber(3)
  set siblings(LotusWitnessTableRef value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasSiblings() => $_has(2);
  @$pb.TagNumber(3)
  void clearSiblings() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusWitnessTableRef ensureSiblings() => $_ensure(2);

  @$pb.TagNumber(4)
  LotusWitnessTableRef get arguments => $_getN(3);
  @$pb.TagNumber(4)
  set arguments(LotusWitnessTableRef value) => $_setField(4, value);
  @$pb.TagNumber(4)
  $core.bool hasArguments() => $_has(3);
  @$pb.TagNumber(4)
  void clearArguments() => $_clearField(4);
  @$pb.TagNumber(4)
  LotusWitnessTableRef ensureArguments() => $_ensure(3);
}

/// Response for GET /explorer/transactions/by-id/:txid/witnesses.
class LotusTxWitnessesResponse extends $pb.GeneratedMessage {
  factory LotusTxWitnessesResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<LotusWitnessRecord>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
  }) {
    final result = LotusTxWitnessesResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    return result;
  }

  LotusTxWitnessesResponse._();

  factory LotusTxWitnessesResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxWitnessesResponse()..mergeFromBuffer(data, registry);
  factory LotusTxWitnessesResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxWitnessesResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxWitnessesResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxWitnessesResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<LotusWitnessRecord>(4, _omitFieldNames ? '' : 'items',
        subBuilder: LotusWitnessRecord.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxWitnessesResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxWitnessesResponse copyWith(
          void Function(LotusTxWitnessesResponse) updates) =>
      super.copyWith((message) => updates(message as LotusTxWitnessesResponse))
          as LotusTxWitnessesResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusTxWitnessesResponse() / LotusTxWitnessesResponse.new instead')
  static LotusTxWitnessesResponse create() => LotusTxWitnessesResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxWitnessesResponse._();
  @$core.override
  LotusTxWitnessesResponse createEmptyInstance() =>
      LotusTxWitnessesResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusTxWitnessesResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusTxWitnessesResponse>(
          LotusTxWitnessesResponse.$_createMessage);
  static LotusTxWitnessesResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<LotusWitnessRecord> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);
}

/// Response for GET /explorer/transactions/by-id/:txid/wire.
class LotusTxWireResponse extends $pb.GeneratedMessage {
  factory LotusTxWireResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.List<$core.int>? txid,
    $core.List<$core.int>? txhash,
    $fixnum.Int64? totalBytes,
    $fixnum.Int64? offset,
    $core.List<$core.int>? wireBytes,
    $fixnum.Int64? nextOffset,
  }) {
    final result = LotusTxWireResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (txid != null) result.txid = txid;
    if (txhash != null) result.txhash = txhash;
    if (totalBytes != null) result.totalBytes = totalBytes;
    if (offset != null) result.offset = offset;
    if (wireBytes != null) result.wireBytes = wireBytes;
    if (nextOffset != null) result.nextOffset = nextOffset;
    return result;
  }

  LotusTxWireResponse._();

  factory LotusTxWireResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxWireResponse()..mergeFromBuffer(data, registry);
  factory LotusTxWireResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusTxWireResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusTxWireResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusTxWireResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..a<$core.List<$core.int>>(
        4, _omitFieldNames ? '' : 'txid', $pb.PbFieldType.OY)
    ..a<$core.List<$core.int>>(
        5, _omitFieldNames ? '' : 'txhash', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(
        6, _omitFieldNames ? '' : 'totalBytes', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(7, _omitFieldNames ? '' : 'offset', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$core.List<$core.int>>(
        8, _omitFieldNames ? '' : 'wireBytes', $pb.PbFieldType.OY)
    ..a<$fixnum.Int64>(
        9, _omitFieldNames ? '' : 'nextOffset', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxWireResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusTxWireResponse copyWith(void Function(LotusTxWireResponse) updates) =>
      super.copyWith((message) => updates(message as LotusTxWireResponse))
          as LotusTxWireResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core
      .Deprecated('Use LotusTxWireResponse() / LotusTxWireResponse.new instead')
  static LotusTxWireResponse create() => LotusTxWireResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusTxWireResponse._();
  @$core.override
  LotusTxWireResponse createEmptyInstance() => LotusTxWireResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusTxWireResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusTxWireResponse>(
          LotusTxWireResponse.$_createMessage);
  static LotusTxWireResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  /// 32-byte transaction ID.
  @$pb.TagNumber(4)
  $core.List<$core.int> get txid => $_getN(3);
  @$pb.TagNumber(4)
  set txid($core.List<$core.int> value) => $_setBytes(3, value);
  @$pb.TagNumber(4)
  $core.bool hasTxid() => $_has(3);
  @$pb.TagNumber(4)
  void clearTxid() => $_clearField(4);

  /// 32-byte transaction hash.
  @$pb.TagNumber(5)
  $core.List<$core.int> get txhash => $_getN(4);
  @$pb.TagNumber(5)
  set txhash($core.List<$core.int> value) => $_setBytes(4, value);
  @$pb.TagNumber(5)
  $core.bool hasTxhash() => $_has(4);
  @$pb.TagNumber(5)
  void clearTxhash() => $_clearField(5);

  @$pb.TagNumber(6)
  $fixnum.Int64 get totalBytes => $_getI64(5);
  @$pb.TagNumber(6)
  set totalBytes($fixnum.Int64 value) => $_setInt64(5, value);
  @$pb.TagNumber(6)
  $core.bool hasTotalBytes() => $_has(5);
  @$pb.TagNumber(6)
  void clearTotalBytes() => $_clearField(6);

  @$pb.TagNumber(7)
  $fixnum.Int64 get offset => $_getI64(6);
  @$pb.TagNumber(7)
  set offset($fixnum.Int64 value) => $_setInt64(6, value);
  @$pb.TagNumber(7)
  $core.bool hasOffset() => $_has(6);
  @$pb.TagNumber(7)
  void clearOffset() => $_clearField(7);

  @$pb.TagNumber(8)
  $core.List<$core.int> get wireBytes => $_getN(7);
  @$pb.TagNumber(8)
  set wireBytes($core.List<$core.int> value) => $_setBytes(7, value);
  @$pb.TagNumber(8)
  $core.bool hasWireBytes() => $_has(7);
  @$pb.TagNumber(8)
  void clearWireBytes() => $_clearField(8);

  @$pb.TagNumber(9)
  $fixnum.Int64 get nextOffset => $_getI64(8);
  @$pb.TagNumber(9)
  set nextOffset($fixnum.Int64 value) => $_setInt64(8, value);
  @$pb.TagNumber(9)
  $core.bool hasNextOffset() => $_has(8);
  @$pb.TagNumber(9)
  void clearNextOffset() => $_clearField(9);
}

/// Asset metadata envelope.
class LotusAssetMetadata extends $pb.GeneratedMessage {
  factory LotusAssetMetadata({
    $core.String? availability,
    $core.String? name,
    $core.String? symbol,
    $core.int? decimals,
    $core.String? issuer,
    $core.String? mintCap,
  }) {
    final result = LotusAssetMetadata._();
    if (availability != null) result.availability = availability;
    if (name != null) result.name = name;
    if (symbol != null) result.symbol = symbol;
    if (decimals != null) result.decimals = decimals;
    if (issuer != null) result.issuer = issuer;
    if (mintCap != null) result.mintCap = mintCap;
    return result;
  }

  LotusAssetMetadata._();

  factory LotusAssetMetadata.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetMetadata()..mergeFromBuffer(data, registry);
  factory LotusAssetMetadata.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetMetadata()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAssetMetadata',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAssetMetadata.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'availability')
    ..aOS(2, _omitFieldNames ? '' : 'name')
    ..aOS(3, _omitFieldNames ? '' : 'symbol')
    ..aI(4, _omitFieldNames ? '' : 'decimals', fieldType: $pb.PbFieldType.OU3)
    ..aOS(5, _omitFieldNames ? '' : 'issuer')
    ..aOS(6, _omitFieldNames ? '' : 'mintCap')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetMetadata clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetMetadata copyWith(void Function(LotusAssetMetadata) updates) =>
      super.copyWith((message) => updates(message as LotusAssetMetadata))
          as LotusAssetMetadata;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusAssetMetadata() / LotusAssetMetadata.new instead')
  static LotusAssetMetadata create() => LotusAssetMetadata._();
  static $pb.GeneratedMessage $_createMessage() => LotusAssetMetadata._();
  @$core.override
  LotusAssetMetadata createEmptyInstance() => LotusAssetMetadata._();
  @$core.pragma('dart2js:noInline')
  static LotusAssetMetadata getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusAssetMetadata>(
          LotusAssetMetadata.$_createMessage);
  static LotusAssetMetadata? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get availability => $_getSZ(0);
  @$pb.TagNumber(1)
  set availability($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasAvailability() => $_has(0);
  @$pb.TagNumber(1)
  void clearAvailability() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.String get name => $_getSZ(1);
  @$pb.TagNumber(2)
  set name($core.String value) => $_setString(1, value);
  @$pb.TagNumber(2)
  $core.bool hasName() => $_has(1);
  @$pb.TagNumber(2)
  void clearName() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.String get symbol => $_getSZ(2);
  @$pb.TagNumber(3)
  set symbol($core.String value) => $_setString(2, value);
  @$pb.TagNumber(3)
  $core.bool hasSymbol() => $_has(2);
  @$pb.TagNumber(3)
  void clearSymbol() => $_clearField(3);

  @$pb.TagNumber(4)
  $core.int get decimals => $_getIZ(3);
  @$pb.TagNumber(4)
  set decimals($core.int value) => $_setUnsignedInt32(3, value);
  @$pb.TagNumber(4)
  $core.bool hasDecimals() => $_has(3);
  @$pb.TagNumber(4)
  void clearDecimals() => $_clearField(4);

  @$pb.TagNumber(5)
  $core.String get issuer => $_getSZ(4);
  @$pb.TagNumber(5)
  set issuer($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasIssuer() => $_has(4);
  @$pb.TagNumber(5)
  void clearIssuer() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.String get mintCap => $_getSZ(5);
  @$pb.TagNumber(6)
  set mintCap($core.String value) => $_setString(5, value);
  @$pb.TagNumber(6)
  $core.bool hasMintCap() => $_has(5);
  @$pb.TagNumber(6)
  void clearMintCap() => $_clearField(6);
}

/// Asset supply envelope.
class LotusAssetSupply extends $pb.GeneratedMessage {
  factory LotusAssetSupply({
    $core.String? availability,
  }) {
    final result = LotusAssetSupply._();
    if (availability != null) result.availability = availability;
    return result;
  }

  LotusAssetSupply._();

  factory LotusAssetSupply.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetSupply()..mergeFromBuffer(data, registry);
  factory LotusAssetSupply.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetSupply()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAssetSupply',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAssetSupply.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'availability')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetSupply clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetSupply copyWith(void Function(LotusAssetSupply) updates) =>
      super.copyWith((message) => updates(message as LotusAssetSupply))
          as LotusAssetSupply;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusAssetSupply() / LotusAssetSupply.new instead')
  static LotusAssetSupply create() => LotusAssetSupply._();
  static $pb.GeneratedMessage $_createMessage() => LotusAssetSupply._();
  @$core.override
  LotusAssetSupply createEmptyInstance() => LotusAssetSupply._();
  @$core.pragma('dart2js:noInline')
  static LotusAssetSupply getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusAssetSupply>(
          LotusAssetSupply.$_createMessage);
  static LotusAssetSupply? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get availability => $_getSZ(0);
  @$pb.TagNumber(1)
  set availability($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasAvailability() => $_has(0);
  @$pb.TagNumber(1)
  void clearAvailability() => $_clearField(1);
}

/// Confirmed asset summary.
class LotusAssetSummary extends $pb.GeneratedMessage {
  factory LotusAssetSummary({
    $core.List<$core.int>? tokenId,
    LotusTxLocation? firstSeen,
    $fixnum.Int64? eventCount,
    $fixnum.Int64? outputCount,
    LotusAssetMetadata? metadata,
    LotusAssetSupply? supply,
  }) {
    final result = LotusAssetSummary._();
    if (tokenId != null) result.tokenId = tokenId;
    if (firstSeen != null) result.firstSeen = firstSeen;
    if (eventCount != null) result.eventCount = eventCount;
    if (outputCount != null) result.outputCount = outputCount;
    if (metadata != null) result.metadata = metadata;
    if (supply != null) result.supply = supply;
    return result;
  }

  LotusAssetSummary._();

  factory LotusAssetSummary.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetSummary()..mergeFromBuffer(data, registry);
  factory LotusAssetSummary.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetSummary()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAssetSummary',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAssetSummary.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'tokenId', $pb.PbFieldType.OY)
    ..aOM<LotusTxLocation>(2, _omitFieldNames ? '' : 'firstSeen',
        subBuilder: LotusTxLocation.$_createMessage)
    ..a<$fixnum.Int64>(
        3, _omitFieldNames ? '' : 'eventCount', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..a<$fixnum.Int64>(
        4, _omitFieldNames ? '' : 'outputCount', $pb.PbFieldType.OU6,
        defaultOrMaker: $fixnum.Int64.ZERO)
    ..aOM<LotusAssetMetadata>(5, _omitFieldNames ? '' : 'metadata',
        subBuilder: LotusAssetMetadata.$_createMessage)
    ..aOM<LotusAssetSupply>(6, _omitFieldNames ? '' : 'supply',
        subBuilder: LotusAssetSupply.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetSummary clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetSummary copyWith(void Function(LotusAssetSummary) updates) =>
      super.copyWith((message) => updates(message as LotusAssetSummary))
          as LotusAssetSummary;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusAssetSummary() / LotusAssetSummary.new instead')
  static LotusAssetSummary create() => LotusAssetSummary._();
  static $pb.GeneratedMessage $_createMessage() => LotusAssetSummary._();
  @$core.override
  LotusAssetSummary createEmptyInstance() => LotusAssetSummary._();
  @$core.pragma('dart2js:noInline')
  static LotusAssetSummary getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusAssetSummary>(
          LotusAssetSummary.$_createMessage);
  static LotusAssetSummary? _defaultInstance;

  /// 32-byte token ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get tokenId => $_getN(0);
  @$pb.TagNumber(1)
  set tokenId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasTokenId() => $_has(0);
  @$pb.TagNumber(1)
  void clearTokenId() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusTxLocation get firstSeen => $_getN(1);
  @$pb.TagNumber(2)
  set firstSeen(LotusTxLocation value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasFirstSeen() => $_has(1);
  @$pb.TagNumber(2)
  void clearFirstSeen() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusTxLocation ensureFirstSeen() => $_ensure(1);

  @$pb.TagNumber(3)
  $fixnum.Int64 get eventCount => $_getI64(2);
  @$pb.TagNumber(3)
  set eventCount($fixnum.Int64 value) => $_setInt64(2, value);
  @$pb.TagNumber(3)
  $core.bool hasEventCount() => $_has(2);
  @$pb.TagNumber(3)
  void clearEventCount() => $_clearField(3);

  @$pb.TagNumber(4)
  $fixnum.Int64 get outputCount => $_getI64(3);
  @$pb.TagNumber(4)
  set outputCount($fixnum.Int64 value) => $_setInt64(3, value);
  @$pb.TagNumber(4)
  $core.bool hasOutputCount() => $_has(3);
  @$pb.TagNumber(4)
  void clearOutputCount() => $_clearField(4);

  @$pb.TagNumber(5)
  LotusAssetMetadata get metadata => $_getN(4);
  @$pb.TagNumber(5)
  set metadata(LotusAssetMetadata value) => $_setField(5, value);
  @$pb.TagNumber(5)
  $core.bool hasMetadata() => $_has(4);
  @$pb.TagNumber(5)
  void clearMetadata() => $_clearField(5);
  @$pb.TagNumber(5)
  LotusAssetMetadata ensureMetadata() => $_ensure(4);

  @$pb.TagNumber(6)
  LotusAssetSupply get supply => $_getN(5);
  @$pb.TagNumber(6)
  set supply(LotusAssetSupply value) => $_setField(6, value);
  @$pb.TagNumber(6)
  $core.bool hasSupply() => $_has(5);
  @$pb.TagNumber(6)
  void clearSupply() => $_clearField(6);
  @$pb.TagNumber(6)
  LotusAssetSupply ensureSupply() => $_ensure(5);
}

/// Confirmed asset accounting event (uint128 quantities as decimal strings).
class LotusAssetEvent extends $pb.GeneratedMessage {
  factory LotusAssetEvent({
    $core.List<$core.int>? tokenId,
    LotusTxLocation? location,
    $core.String? spentUnits,
    $core.String? outputUnits,
    $core.String? explicitBurnUnits,
    $core.String? mintedUnits,
    $core.String? implicitBurnUnits,
    $core.bool? hasMintInput,
  }) {
    final result = LotusAssetEvent._();
    if (tokenId != null) result.tokenId = tokenId;
    if (location != null) result.location = location;
    if (spentUnits != null) result.spentUnits = spentUnits;
    if (outputUnits != null) result.outputUnits = outputUnits;
    if (explicitBurnUnits != null) result.explicitBurnUnits = explicitBurnUnits;
    if (mintedUnits != null) result.mintedUnits = mintedUnits;
    if (implicitBurnUnits != null) result.implicitBurnUnits = implicitBurnUnits;
    if (hasMintInput != null) result.hasMintInput = hasMintInput;
    return result;
  }

  LotusAssetEvent._();

  factory LotusAssetEvent.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetEvent()..mergeFromBuffer(data, registry);
  factory LotusAssetEvent.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetEvent()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAssetEvent',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAssetEvent.$_createMessage)
    ..a<$core.List<$core.int>>(
        1, _omitFieldNames ? '' : 'tokenId', $pb.PbFieldType.OY)
    ..aOM<LotusTxLocation>(2, _omitFieldNames ? '' : 'location',
        subBuilder: LotusTxLocation.$_createMessage)
    ..aOS(3, _omitFieldNames ? '' : 'spentUnits')
    ..aOS(4, _omitFieldNames ? '' : 'outputUnits')
    ..aOS(5, _omitFieldNames ? '' : 'explicitBurnUnits')
    ..aOS(6, _omitFieldNames ? '' : 'mintedUnits')
    ..aOS(7, _omitFieldNames ? '' : 'implicitBurnUnits')
    ..aOB(8, _omitFieldNames ? '' : 'hasMintInput')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetEvent clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetEvent copyWith(void Function(LotusAssetEvent) updates) =>
      super.copyWith((message) => updates(message as LotusAssetEvent))
          as LotusAssetEvent;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusAssetEvent() / LotusAssetEvent.new instead')
  static LotusAssetEvent create() => LotusAssetEvent._();
  static $pb.GeneratedMessage $_createMessage() => LotusAssetEvent._();
  @$core.override
  LotusAssetEvent createEmptyInstance() => LotusAssetEvent._();
  @$core.pragma('dart2js:noInline')
  static LotusAssetEvent getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<LotusAssetEvent>(
          LotusAssetEvent.$_createMessage);
  static LotusAssetEvent? _defaultInstance;

  /// 32-byte token ID.
  @$pb.TagNumber(1)
  $core.List<$core.int> get tokenId => $_getN(0);
  @$pb.TagNumber(1)
  set tokenId($core.List<$core.int> value) => $_setBytes(0, value);
  @$pb.TagNumber(1)
  $core.bool hasTokenId() => $_has(0);
  @$pb.TagNumber(1)
  void clearTokenId() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusTxLocation get location => $_getN(1);
  @$pb.TagNumber(2)
  set location(LotusTxLocation value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasLocation() => $_has(1);
  @$pb.TagNumber(2)
  void clearLocation() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusTxLocation ensureLocation() => $_ensure(1);

  @$pb.TagNumber(3)
  $core.String get spentUnits => $_getSZ(2);
  @$pb.TagNumber(3)
  set spentUnits($core.String value) => $_setString(2, value);
  @$pb.TagNumber(3)
  $core.bool hasSpentUnits() => $_has(2);
  @$pb.TagNumber(3)
  void clearSpentUnits() => $_clearField(3);

  @$pb.TagNumber(4)
  $core.String get outputUnits => $_getSZ(3);
  @$pb.TagNumber(4)
  set outputUnits($core.String value) => $_setString(3, value);
  @$pb.TagNumber(4)
  $core.bool hasOutputUnits() => $_has(3);
  @$pb.TagNumber(4)
  void clearOutputUnits() => $_clearField(4);

  @$pb.TagNumber(5)
  $core.String get explicitBurnUnits => $_getSZ(4);
  @$pb.TagNumber(5)
  set explicitBurnUnits($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasExplicitBurnUnits() => $_has(4);
  @$pb.TagNumber(5)
  void clearExplicitBurnUnits() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.String get mintedUnits => $_getSZ(5);
  @$pb.TagNumber(6)
  set mintedUnits($core.String value) => $_setString(5, value);
  @$pb.TagNumber(6)
  $core.bool hasMintedUnits() => $_has(5);
  @$pb.TagNumber(6)
  void clearMintedUnits() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.String get implicitBurnUnits => $_getSZ(6);
  @$pb.TagNumber(7)
  set implicitBurnUnits($core.String value) => $_setString(6, value);
  @$pb.TagNumber(7)
  $core.bool hasImplicitBurnUnits() => $_has(6);
  @$pb.TagNumber(7)
  void clearImplicitBurnUnits() => $_clearField(7);

  @$pb.TagNumber(8)
  $core.bool get hasMintInput => $_getBF(7);
  @$pb.TagNumber(8)
  set hasMintInput($core.bool value) => $_setBool(7, value);
  @$pb.TagNumber(8)
  $core.bool hasHasMintInput() => $_has(7);
  @$pb.TagNumber(8)
  void clearHasMintInput() => $_clearField(8);
}

/// Response for GET /explorer/assets.
class LotusAssetsResponse extends $pb.GeneratedMessage {
  factory LotusAssetsResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<LotusAssetSummary>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
  }) {
    final result = LotusAssetsResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    return result;
  }

  LotusAssetsResponse._();

  factory LotusAssetsResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetsResponse()..mergeFromBuffer(data, registry);
  factory LotusAssetsResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetsResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAssetsResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAssetsResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<LotusAssetSummary>(4, _omitFieldNames ? '' : 'items',
        subBuilder: LotusAssetSummary.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetsResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetsResponse copyWith(void Function(LotusAssetsResponse) updates) =>
      super.copyWith((message) => updates(message as LotusAssetsResponse))
          as LotusAssetsResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core
      .Deprecated('Use LotusAssetsResponse() / LotusAssetsResponse.new instead')
  static LotusAssetsResponse create() => LotusAssetsResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusAssetsResponse._();
  @$core.override
  LotusAssetsResponse createEmptyInstance() => LotusAssetsResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusAssetsResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusAssetsResponse>(
          LotusAssetsResponse.$_createMessage);
  static LotusAssetsResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<LotusAssetSummary> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);
}

/// Response for GET /explorer/assets/:token_id.
class LotusAssetResponse extends $pb.GeneratedMessage {
  factory LotusAssetResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    LotusAssetSummary? asset,
  }) {
    final result = LotusAssetResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (asset != null) result.asset = asset;
    return result;
  }

  LotusAssetResponse._();

  factory LotusAssetResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetResponse()..mergeFromBuffer(data, registry);
  factory LotusAssetResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAssetResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAssetResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..aOM<LotusAssetSummary>(4, _omitFieldNames ? '' : 'asset',
        subBuilder: LotusAssetSummary.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetResponse copyWith(void Function(LotusAssetResponse) updates) =>
      super.copyWith((message) => updates(message as LotusAssetResponse))
          as LotusAssetResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use LotusAssetResponse() / LotusAssetResponse.new instead')
  static LotusAssetResponse create() => LotusAssetResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusAssetResponse._();
  @$core.override
  LotusAssetResponse createEmptyInstance() => LotusAssetResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusAssetResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusAssetResponse>(
          LotusAssetResponse.$_createMessage);
  static LotusAssetResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  LotusAssetSummary get asset => $_getN(3);
  @$pb.TagNumber(4)
  set asset(LotusAssetSummary value) => $_setField(4, value);
  @$pb.TagNumber(4)
  $core.bool hasAsset() => $_has(3);
  @$pb.TagNumber(4)
  void clearAsset() => $_clearField(4);
  @$pb.TagNumber(4)
  LotusAssetSummary ensureAsset() => $_ensure(3);
}

/// Response for GET /explorer/assets/:token_id/events.
class LotusAssetEventsResponse extends $pb.GeneratedMessage {
  factory LotusAssetEventsResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<LotusAssetEvent>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
  }) {
    final result = LotusAssetEventsResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    return result;
  }

  LotusAssetEventsResponse._();

  factory LotusAssetEventsResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetEventsResponse()..mergeFromBuffer(data, registry);
  factory LotusAssetEventsResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetEventsResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAssetEventsResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAssetEventsResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<LotusAssetEvent>(4, _omitFieldNames ? '' : 'items',
        subBuilder: LotusAssetEvent.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetEventsResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetEventsResponse copyWith(
          void Function(LotusAssetEventsResponse) updates) =>
      super.copyWith((message) => updates(message as LotusAssetEventsResponse))
          as LotusAssetEventsResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusAssetEventsResponse() / LotusAssetEventsResponse.new instead')
  static LotusAssetEventsResponse create() => LotusAssetEventsResponse._();
  static $pb.GeneratedMessage $_createMessage() => LotusAssetEventsResponse._();
  @$core.override
  LotusAssetEventsResponse createEmptyInstance() =>
      LotusAssetEventsResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusAssetEventsResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusAssetEventsResponse>(
          LotusAssetEventsResponse.$_createMessage);
  static LotusAssetEventsResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<LotusAssetEvent> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);
}

/// Response for GET /explorer/assets/:token_id/outputs.
class LotusAssetOutputsResponse extends $pb.GeneratedMessage {
  factory LotusAssetOutputsResponse({
    $core.String? snapshotToken,
    LotusSnapshot? snapshot,
    LotusCoverage? coverage,
    $core.Iterable<LotusOutputRecord>? items,
    $core.String? nextCursor,
    $core.bool? exhausted,
  }) {
    final result = LotusAssetOutputsResponse._();
    if (snapshotToken != null) result.snapshotToken = snapshotToken;
    if (snapshot != null) result.snapshot = snapshot;
    if (coverage != null) result.coverage = coverage;
    if (items != null) result.items.addAll(items);
    if (nextCursor != null) result.nextCursor = nextCursor;
    if (exhausted != null) result.exhausted = exhausted;
    return result;
  }

  LotusAssetOutputsResponse._();

  factory LotusAssetOutputsResponse.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetOutputsResponse()..mergeFromBuffer(data, registry);
  factory LotusAssetOutputsResponse.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      LotusAssetOutputsResponse()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'LotusAssetOutputsResponse',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'chronik'),
      createEmptyInstance: LotusAssetOutputsResponse.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'snapshotToken')
    ..aOM<LotusSnapshot>(2, _omitFieldNames ? '' : 'snapshot',
        subBuilder: LotusSnapshot.$_createMessage)
    ..aOM<LotusCoverage>(3, _omitFieldNames ? '' : 'coverage',
        subBuilder: LotusCoverage.$_createMessage)
    ..pPM<LotusOutputRecord>(4, _omitFieldNames ? '' : 'items',
        subBuilder: LotusOutputRecord.$_createMessage)
    ..aOS(5, _omitFieldNames ? '' : 'nextCursor')
    ..aOB(6, _omitFieldNames ? '' : 'exhausted')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetOutputsResponse clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  LotusAssetOutputsResponse copyWith(
          void Function(LotusAssetOutputsResponse) updates) =>
      super.copyWith((message) => updates(message as LotusAssetOutputsResponse))
          as LotusAssetOutputsResponse;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated(
      'Use LotusAssetOutputsResponse() / LotusAssetOutputsResponse.new instead')
  static LotusAssetOutputsResponse create() => LotusAssetOutputsResponse._();
  static $pb.GeneratedMessage $_createMessage() =>
      LotusAssetOutputsResponse._();
  @$core.override
  LotusAssetOutputsResponse createEmptyInstance() =>
      LotusAssetOutputsResponse._();
  @$core.pragma('dart2js:noInline')
  static LotusAssetOutputsResponse getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<LotusAssetOutputsResponse>(
          LotusAssetOutputsResponse.$_createMessage);
  static LotusAssetOutputsResponse? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get snapshotToken => $_getSZ(0);
  @$pb.TagNumber(1)
  set snapshotToken($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSnapshotToken() => $_has(0);
  @$pb.TagNumber(1)
  void clearSnapshotToken() => $_clearField(1);

  @$pb.TagNumber(2)
  LotusSnapshot get snapshot => $_getN(1);
  @$pb.TagNumber(2)
  set snapshot(LotusSnapshot value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasSnapshot() => $_has(1);
  @$pb.TagNumber(2)
  void clearSnapshot() => $_clearField(2);
  @$pb.TagNumber(2)
  LotusSnapshot ensureSnapshot() => $_ensure(1);

  @$pb.TagNumber(3)
  LotusCoverage get coverage => $_getN(2);
  @$pb.TagNumber(3)
  set coverage(LotusCoverage value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasCoverage() => $_has(2);
  @$pb.TagNumber(3)
  void clearCoverage() => $_clearField(3);
  @$pb.TagNumber(3)
  LotusCoverage ensureCoverage() => $_ensure(2);

  @$pb.TagNumber(4)
  $pb.PbList<LotusOutputRecord> get items => $_getList(3);

  @$pb.TagNumber(5)
  $core.String get nextCursor => $_getSZ(4);
  @$pb.TagNumber(5)
  set nextCursor($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasNextCursor() => $_has(4);
  @$pb.TagNumber(5)
  void clearNextCursor() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.bool get exhausted => $_getBF(5);
  @$pb.TagNumber(6)
  set exhausted($core.bool value) => $_setBool(5, value);
  @$pb.TagNumber(6)
  $core.bool hasExhausted() => $_has(5);
  @$pb.TagNumber(6)
  void clearExhausted() => $_clearField(6);
}

const $core.bool _omitFieldNames =
    $core.bool.fromEnvironment('protobuf.omit_field_names');
const $core.bool _omitMessageNames =
    $core.bool.fromEnvironment('protobuf.omit_message_names');
