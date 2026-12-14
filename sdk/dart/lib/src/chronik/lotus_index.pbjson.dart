// This is a generated file - do not edit.
//
// Generated from lotus_index.proto.

// @dart = 3.3

// ignore_for_file: annotate_overrides, camel_case_types, comment_references
// ignore_for_file: constant_identifier_names
// ignore_for_file: curly_braces_in_flow_control_structures
// ignore_for_file: deprecated_member_use_from_same_package, library_prefixes
// ignore_for_file: non_constant_identifier_names, prefer_relative_imports
// ignore_for_file: unused_import

import 'dart:convert' as $convert;
import 'dart:core' as $core;
import 'dart:typed_data' as $typed_data;

@$core.Deprecated('Use lotusAnchorDescriptor instead')
const LotusAnchor$json = {
  '1': 'LotusAnchor',
  '2': [
    {'1': 'block_id', '3': 1, '4': 1, '5': 12, '10': 'blockId'},
    {'1': 'height', '3': 2, '4': 1, '5': 4, '10': 'height'},
  ],
};

/// Descriptor for `LotusAnchor`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAnchorDescriptor = $convert.base64Decode(
    'CgtMb3R1c0FuY2hvchIZCghibG9ja19pZBgBIAEoDFIHYmxvY2tJZBIWCgZoZWlnaHQYAiABKA'
    'RSBmhlaWdodA==');

@$core.Deprecated('Use lotusBindingDescriptor instead')
const LotusBinding$json = {
  '1': 'LotusBinding',
  '2': [
    {'1': 'chain_id', '3': 1, '4': 1, '5': 12, '10': 'chainId'},
    {'1': 'genesis', '3': 2, '4': 1, '5': 12, '10': 'genesis'},
    {'1': 'profile_id', '3': 3, '4': 1, '5': 12, '10': 'profileId'},
  ],
};

/// Descriptor for `LotusBinding`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBindingDescriptor = $convert.base64Decode(
    'CgxMb3R1c0JpbmRpbmcSGQoIY2hhaW5faWQYASABKAxSB2NoYWluSWQSGAoHZ2VuZXNpcxgCIA'
    'EoDFIHZ2VuZXNpcxIdCgpwcm9maWxlX2lkGAMgASgMUglwcm9maWxlSWQ=');

@$core.Deprecated('Use lotusSnapshotDescriptor instead')
const LotusSnapshot$json = {
  '1': 'LotusSnapshot',
  '2': [
    {'1': 'chain_id', '3': 1, '4': 1, '5': 12, '10': 'chainId'},
    {'1': 'genesis', '3': 2, '4': 1, '5': 12, '10': 'genesis'},
    {'1': 'profile_id', '3': 3, '4': 1, '5': 12, '10': 'profileId'},
    {'1': 'tip', '3': 4, '4': 1, '5': 12, '10': 'tip'},
    {'1': 'height', '3': 5, '4': 1, '5': 4, '10': 'height'},
    {'1': 'service_epoch', '3': 6, '4': 1, '5': 12, '10': 'serviceEpoch'},
    {'1': 'generation', '3': 7, '4': 1, '5': 4, '10': 'generation'},
  ],
};

/// Descriptor for `LotusSnapshot`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusSnapshotDescriptor = $convert.base64Decode(
    'Cg1Mb3R1c1NuYXBzaG90EhkKCGNoYWluX2lkGAEgASgMUgdjaGFpbklkEhgKB2dlbmVzaXMYAi'
    'ABKAxSB2dlbmVzaXMSHQoKcHJvZmlsZV9pZBgDIAEoDFIJcHJvZmlsZUlkEhAKA3RpcBgEIAEo'
    'DFIDdGlwEhYKBmhlaWdodBgFIAEoBFIGaGVpZ2h0EiMKDXNlcnZpY2VfZXBvY2gYBiABKAxSDH'
    'NlcnZpY2VFcG9jaBIeCgpnZW5lcmF0aW9uGAcgASgEUgpnZW5lcmF0aW9u');

@$core.Deprecated('Use lotusCoverageDescriptor instead')
const LotusCoverage$json = {
  '1': 'LotusCoverage',
  '2': [
    {'1': 'from_height', '3': 1, '4': 1, '5': 4, '10': 'fromHeight'},
    {'1': 'through_height', '3': 2, '4': 1, '5': 4, '10': 'throughHeight'},
    {'1': 'complete', '3': 3, '4': 1, '5': 8, '10': 'complete'},
    {'1': 'scope', '3': 4, '4': 1, '5': 9, '10': 'scope'},
  ],
};

/// Descriptor for `LotusCoverage`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusCoverageDescriptor = $convert.base64Decode(
    'Cg1Mb3R1c0NvdmVyYWdlEh8KC2Zyb21faGVpZ2h0GAEgASgEUgpmcm9tSGVpZ2h0EiUKDnRocm'
    '91Z2hfaGVpZ2h0GAIgASgEUg10aHJvdWdoSGVpZ2h0EhoKCGNvbXBsZXRlGAMgASgIUghjb21w'
    'bGV0ZRIUCgVzY29wZRgEIAEoCVIFc2NvcGU=');

@$core.Deprecated('Use lotusErrorDescriptor instead')
const LotusError$json = {
  '1': 'LotusError',
  '2': [
    {'1': 'code', '3': 1, '4': 1, '5': 9, '10': 'code'},
    {'1': 'message', '3': 2, '4': 1, '5': 9, '10': 'message'},
    {
      '1': 'snapshot',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 4,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
  ],
};

/// Descriptor for `LotusError`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusErrorDescriptor = $convert.base64Decode(
    'CgpMb3R1c0Vycm9yEhIKBGNvZGUYASABKAlSBGNvZGUSGAoHbWVzc2FnZRgCIAEoCVIHbWVzc2'
    'FnZRIyCghzbmFwc2hvdBgDIAEoCzIWLmNocm9uaWsuTG90dXNTbmFwc2hvdFIIc25hcHNob3QS'
    'MgoIY292ZXJhZ2UYBCABKAsyFi5jaHJvbmlrLkxvdHVzQ292ZXJhZ2VSCGNvdmVyYWdl');

@$core.Deprecated('Use lotusCapabilitiesDescriptor instead')
const LotusCapabilities$json = {
  '1': 'LotusCapabilities',
  '2': [
    {'1': 'blocks', '3': 1, '4': 1, '5': 8, '10': 'blocks'},
    {'1': 'transactions', '3': 2, '4': 1, '5': 8, '10': 'transactions'},
    {'1': 'transaction_wire', '3': 3, '4': 1, '5': 8, '10': 'transactionWire'},
    {'1': 'outputs', '3': 4, '4': 1, '5': 8, '10': 'outputs'},
    {'1': 'assets', '3': 5, '4': 1, '5': 8, '10': 'assets'},
    {'1': 'asset_events', '3': 6, '4': 1, '5': 8, '10': 'assetEvents'},
    {'1': 'branches', '3': 7, '4': 1, '5': 8, '10': 'branches'},
    {'1': 'accepted_pool', '3': 8, '4': 1, '5': 8, '10': 'acceptedPool'},
    {'1': 'detached_history', '3': 9, '4': 1, '5': 8, '10': 'detachedHistory'},
    {'1': 'finality', '3': 10, '4': 1, '5': 8, '10': 'finality'},
  ],
};

/// Descriptor for `LotusCapabilities`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusCapabilitiesDescriptor = $convert.base64Decode(
    'ChFMb3R1c0NhcGFiaWxpdGllcxIWCgZibG9ja3MYASABKAhSBmJsb2NrcxIiCgx0cmFuc2FjdG'
    'lvbnMYAiABKAhSDHRyYW5zYWN0aW9ucxIpChB0cmFuc2FjdGlvbl93aXJlGAMgASgIUg90cmFu'
    'c2FjdGlvbldpcmUSGAoHb3V0cHV0cxgEIAEoCFIHb3V0cHV0cxIWCgZhc3NldHMYBSABKAhSBm'
    'Fzc2V0cxIhCgxhc3NldF9ldmVudHMYBiABKAhSC2Fzc2V0RXZlbnRzEhoKCGJyYW5jaGVzGAcg'
    'ASgIUghicmFuY2hlcxIjCg1hY2NlcHRlZF9wb29sGAggASgIUgxhY2NlcHRlZFBvb2wSKQoQZG'
    'V0YWNoZWRfaGlzdG9yeRgJIAEoCFIPZGV0YWNoZWRIaXN0b3J5EhoKCGZpbmFsaXR5GAogASgI'
    'UghmaW5hbGl0eQ==');

@$core.Deprecated('Use lotusLimitsDescriptor instead')
const LotusLimits$json = {
  '1': 'LotusLimits',
  '2': [
    {'1': 'request_bytes', '3': 1, '4': 1, '5': 4, '10': 'requestBytes'},
    {'1': 'response_bytes', '3': 2, '4': 1, '5': 4, '10': 'responseBytes'},
    {'1': 'page_size', '3': 3, '4': 1, '5': 4, '10': 'pageSize'},
    {'1': 'cursor_bytes', '3': 4, '4': 1, '5': 4, '10': 'cursorBytes'},
    {'1': 'wire_chunk_bytes', '3': 5, '4': 1, '5': 4, '10': 'wireChunkBytes'},
    {'1': 'examined_records', '3': 6, '4': 1, '5': 4, '10': 'examinedRecords'},
    {'1': 'key_reads', '3': 7, '4': 1, '5': 4, '10': 'keyReads'},
  ],
};

/// Descriptor for `LotusLimits`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusLimitsDescriptor = $convert.base64Decode(
    'CgtMb3R1c0xpbWl0cxIjCg1yZXF1ZXN0X2J5dGVzGAEgASgEUgxyZXF1ZXN0Qnl0ZXMSJQoOcm'
    'VzcG9uc2VfYnl0ZXMYAiABKARSDXJlc3BvbnNlQnl0ZXMSGwoJcGFnZV9zaXplGAMgASgEUghw'
    'YWdlU2l6ZRIhCgxjdXJzb3JfYnl0ZXMYBCABKARSC2N1cnNvckJ5dGVzEigKEHdpcmVfY2h1bm'
    'tfYnl0ZXMYBSABKARSDndpcmVDaHVua0J5dGVzEikKEGV4YW1pbmVkX3JlY29yZHMYBiABKARS'
    'D2V4YW1pbmVkUmVjb3JkcxIbCglrZXlfcmVhZHMYByABKARSCGtleVJlYWRz');

@$core.Deprecated('Use lotusFeeRateDescriptor instead')
const LotusFeeRate$json = {
  '1': 'LotusFeeRate',
  '2': [
    {'1': 'atoms_per_kcu', '3': 1, '4': 1, '5': 4, '10': 'atomsPerKcu'},
    {'1': 'height', '3': 2, '4': 1, '5': 4, '10': 'height'},
    {
      '1': 'floor_atoms_per_kcu',
      '3': 3,
      '4': 1,
      '5': 4,
      '10': 'floorAtomsPerKcu'
    },
    {'1': 'block_id', '3': 4, '4': 1, '5': 12, '10': 'blockId'},
  ],
};

/// Descriptor for `LotusFeeRate`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusFeeRateDescriptor = $convert.base64Decode(
    'CgxMb3R1c0ZlZVJhdGUSIgoNYXRvbXNfcGVyX2tjdRgBIAEoBFILYXRvbXNQZXJLY3USFgoGaG'
    'VpZ2h0GAIgASgEUgZoZWlnaHQSLQoTZmxvb3JfYXRvbXNfcGVyX2tjdRgDIAEoBFIQZmxvb3JB'
    'dG9tc1BlcktjdRIZCghibG9ja19pZBgEIAEoDFIHYmxvY2tJZA==');

@$core.Deprecated('Use lotusCoinLifespanDescriptor instead')
const LotusCoinLifespan$json = {
  '1': 'LotusCoinLifespan',
  '2': [
    {'1': 'height', '3': 1, '4': 1, '5': 4, '10': 'height'},
    {
      '1': 'target_block_interval_seconds',
      '3': 2,
      '4': 1,
      '5': 13,
      '10': 'targetBlockIntervalSeconds'
    },
    {'1': 'min_blocks', '3': 3, '4': 1, '5': 4, '10': 'minBlocks'},
    {'1': 'max_blocks', '3': 4, '4': 1, '5': 4, '10': 'maxBlocks'},
  ],
};

/// Descriptor for `LotusCoinLifespan`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusCoinLifespanDescriptor = $convert.base64Decode(
    'ChFMb3R1c0NvaW5MaWZlc3BhbhIWCgZoZWlnaHQYASABKARSBmhlaWdodBJBCh10YXJnZXRfYm'
    'xvY2tfaW50ZXJ2YWxfc2Vjb25kcxgCIAEoDVIadGFyZ2V0QmxvY2tJbnRlcnZhbFNlY29uZHMS'
    'HQoKbWluX2Jsb2NrcxgDIAEoBFIJbWluQmxvY2tzEh0KCm1heF9ibG9ja3MYBCABKARSCW1heE'
    'Jsb2Nrcw==');

@$core.Deprecated('Use lotusBlockSizeLimitDescriptor instead')
const LotusBlockSizeLimit$json = {
  '1': 'LotusBlockSizeLimit',
  '2': [
    {'1': 'limit', '3': 1, '4': 1, '5': 4, '10': 'limit'},
    {'1': 'median', '3': 2, '4': 1, '5': 4, '10': 'median'},
    {'1': 'window', '3': 3, '4': 1, '5': 13, '10': 'window'},
    {'1': 'height', '3': 4, '4': 1, '5': 4, '10': 'height'},
  ],
};

/// Descriptor for `LotusBlockSizeLimit`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBlockSizeLimitDescriptor = $convert.base64Decode(
    'ChNMb3R1c0Jsb2NrU2l6ZUxpbWl0EhQKBWxpbWl0GAEgASgEUgVsaW1pdBIWCgZtZWRpYW4YAi'
    'ABKARSBm1lZGlhbhIWCgZ3aW5kb3cYAyABKA1SBndpbmRvdxIWCgZoZWlnaHQYBCABKARSBmhl'
    'aWdodA==');

@$core.Deprecated('Use lotusStatusResponseDescriptor instead')
const LotusStatusResponse$json = {
  '1': 'LotusStatusResponse',
  '2': [
    {'1': 'ready', '3': 1, '4': 1, '5': 8, '10': 'ready'},
    {'1': 'reason', '3': 2, '4': 1, '5': 9, '10': 'reason'},
    {
      '1': 'indexed_anchor',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusAnchor',
      '10': 'indexedAnchor'
    },
    {
      '1': 'authoritative_anchor',
      '3': 4,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusAnchor',
      '10': 'authoritativeAnchor'
    },
    {'1': 'service_epoch', '3': 5, '4': 1, '5': 12, '10': 'serviceEpoch'},
    {
      '1': 'generation',
      '3': 6,
      '4': 1,
      '5': 4,
      '9': 0,
      '10': 'generation',
      '17': true
    },
    {
      '1': 'binding',
      '3': 7,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusBinding',
      '10': 'binding'
    },
    {
      '1': 'coverage',
      '3': 8,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'capabilities',
      '3': 9,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCapabilities',
      '10': 'capabilities'
    },
    {
      '1': 'limits',
      '3': 10,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusLimits',
      '10': 'limits'
    },
    {
      '1': 'fee_rate',
      '3': 11,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusFeeRate',
      '9': 1,
      '10': 'feeRate',
      '17': true
    },
    {
      '1': 'coin_lifespan',
      '3': 12,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoinLifespan',
      '9': 2,
      '10': 'coinLifespan',
      '17': true
    },
    {
      '1': 'block_size_limit',
      '3': 13,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusBlockSizeLimit',
      '9': 3,
      '10': 'blockSizeLimit',
      '17': true
    },
    {
      '1': 'dust_limit_atoms',
      '3': 14,
      '4': 1,
      '5': 4,
      '9': 4,
      '10': 'dustLimitAtoms',
      '17': true
    },
    {
      '1': 'rent_atoms_per_block_q32',
      '3': 15,
      '4': 1,
      '5': 9,
      '9': 5,
      '10': 'rentAtomsPerBlockQ32',
      '17': true
    },
  ],
  '8': [
    {'1': '_generation'},
    {'1': '_fee_rate'},
    {'1': '_coin_lifespan'},
    {'1': '_block_size_limit'},
    {'1': '_dust_limit_atoms'},
    {'1': '_rent_atoms_per_block_q32'},
  ],
};

/// Descriptor for `LotusStatusResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusStatusResponseDescriptor = $convert.base64Decode(
    'ChNMb3R1c1N0YXR1c1Jlc3BvbnNlEhQKBXJlYWR5GAEgASgIUgVyZWFkeRIWCgZyZWFzb24YAi'
    'ABKAlSBnJlYXNvbhI7Cg5pbmRleGVkX2FuY2hvchgDIAEoCzIULmNocm9uaWsuTG90dXNBbmNo'
    'b3JSDWluZGV4ZWRBbmNob3ISRwoUYXV0aG9yaXRhdGl2ZV9hbmNob3IYBCABKAsyFC5jaHJvbm'
    'lrLkxvdHVzQW5jaG9yUhNhdXRob3JpdGF0aXZlQW5jaG9yEiMKDXNlcnZpY2VfZXBvY2gYBSAB'
    'KAxSDHNlcnZpY2VFcG9jaBIjCgpnZW5lcmF0aW9uGAYgASgESABSCmdlbmVyYXRpb26IAQESLw'
    'oHYmluZGluZxgHIAEoCzIVLmNocm9uaWsuTG90dXNCaW5kaW5nUgdiaW5kaW5nEjIKCGNvdmVy'
    'YWdlGAggASgLMhYuY2hyb25pay5Mb3R1c0NvdmVyYWdlUghjb3ZlcmFnZRI+CgxjYXBhYmlsaX'
    'RpZXMYCSABKAsyGi5jaHJvbmlrLkxvdHVzQ2FwYWJpbGl0aWVzUgxjYXBhYmlsaXRpZXMSLAoG'
    'bGltaXRzGAogASgLMhQuY2hyb25pay5Mb3R1c0xpbWl0c1IGbGltaXRzEjUKCGZlZV9yYXRlGA'
    'sgASgLMhUuY2hyb25pay5Mb3R1c0ZlZVJhdGVIAVIHZmVlUmF0ZYgBARJECg1jb2luX2xpZmVz'
    'cGFuGAwgASgLMhouY2hyb25pay5Mb3R1c0NvaW5MaWZlc3BhbkgCUgxjb2luTGlmZXNwYW6IAQ'
    'ESSwoQYmxvY2tfc2l6ZV9saW1pdBgNIAEoCzIcLmNocm9uaWsuTG90dXNCbG9ja1NpemVMaW1p'
    'dEgDUg5ibG9ja1NpemVMaW1pdIgBARItChBkdXN0X2xpbWl0X2F0b21zGA4gASgESARSDmR1c3'
    'RMaW1pdEF0b21ziAEBEjsKGHJlbnRfYXRvbXNfcGVyX2Jsb2NrX3EzMhgPIAEoCUgFUhRyZW50'
    'QXRvbXNQZXJCbG9ja1EzMogBAUINCgtfZ2VuZXJhdGlvbkILCglfZmVlX3JhdGVCEAoOX2NvaW'
    '5fbGlmZXNwYW5CEwoRX2Jsb2NrX3NpemVfbGltaXRCEwoRX2R1c3RfbGltaXRfYXRvbXNCGwoZ'
    'X3JlbnRfYXRvbXNfcGVyX2Jsb2NrX3EzMg==');

@$core.Deprecated('Use lotusTxLocationDescriptor instead')
const LotusTxLocation$json = {
  '1': 'LotusTxLocation',
  '2': [
    {'1': 'block_id', '3': 1, '4': 1, '5': 12, '10': 'blockId'},
    {'1': 'height', '3': 2, '4': 1, '5': 4, '10': 'height'},
    {'1': 'tx_index', '3': 3, '4': 1, '5': 13, '10': 'txIndex'},
    {'1': 'txid', '3': 4, '4': 1, '5': 12, '10': 'txid'},
    {'1': 'txhash', '3': 5, '4': 1, '5': 12, '10': 'txhash'},
  ],
};

/// Descriptor for `LotusTxLocation`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxLocationDescriptor = $convert.base64Decode(
    'Cg9Mb3R1c1R4TG9jYXRpb24SGQoIYmxvY2tfaWQYASABKAxSB2Jsb2NrSWQSFgoGaGVpZ2h0GA'
    'IgASgEUgZoZWlnaHQSGQoIdHhfaW5kZXgYAyABKA1SB3R4SW5kZXgSEgoEdHhpZBgEIAEoDFIE'
    'dHhpZBIWCgZ0eGhhc2gYBSABKAxSBnR4aGFzaA==');

@$core.Deprecated('Use lotusSpendInfoDescriptor instead')
const LotusSpendInfo$json = {
  '1': 'LotusSpendInfo',
  '2': [
    {
      '1': 'transaction',
      '3': 1,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusTxLocation',
      '10': 'transaction'
    },
    {'1': 'input_index', '3': 2, '4': 1, '5': 13, '10': 'inputIndex'},
    {'1': 'expired', '3': 3, '4': 1, '5': 8, '10': 'expired'},
  ],
};

/// Descriptor for `LotusSpendInfo`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusSpendInfoDescriptor = $convert.base64Decode(
    'Cg5Mb3R1c1NwZW5kSW5mbxI6Cgt0cmFuc2FjdGlvbhgBIAEoCzIYLmNocm9uaWsuTG90dXNUeE'
    'xvY2F0aW9uUgt0cmFuc2FjdGlvbhIfCgtpbnB1dF9pbmRleBgCIAEoDVIKaW5wdXRJbmRleBIY'
    'CgdleHBpcmVkGAMgASgIUgdleHBpcmVk');

@$core.Deprecated('Use lotusBranchPathDescriptor instead')
const LotusBranchPath$json = {
  '1': 'LotusBranchPath',
  '2': [
    {'1': 'indices', '3': 1, '4': 3, '5': 13, '10': 'indices'},
  ],
};

/// Descriptor for `LotusBranchPath`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBranchPathDescriptor = $convert.base64Decode(
    'Cg9Mb3R1c0JyYW5jaFBhdGgSGAoHaW5kaWNlcxgBIAMoDVIHaW5kaWNlcw==');

@$core.Deprecated('Use lotusUnconfirmedSpendDescriptor instead')
const LotusUnconfirmedSpend$json = {
  '1': 'LotusUnconfirmedSpend',
  '2': [
    {'1': 'txid', '3': 1, '4': 1, '5': 12, '10': 'txid'},
    {'1': 'input_index', '3': 2, '4': 1, '5': 13, '10': 'inputIndex'},
    {
      '1': 'tx_status',
      '3': 3,
      '4': 1,
      '5': 14,
      '6': '.chronik.TxStatus',
      '10': 'txStatus'
    },
  ],
};

/// Descriptor for `LotusUnconfirmedSpend`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusUnconfirmedSpendDescriptor = $convert.base64Decode(
    'ChVMb3R1c1VuY29uZmlybWVkU3BlbmQSEgoEdHhpZBgBIAEoDFIEdHhpZBIfCgtpbnB1dF9pbm'
    'RleBgCIAEoDVIKaW5wdXRJbmRleBIuCgl0eF9zdGF0dXMYAyABKA4yES5jaHJvbmlrLlR4U3Rh'
    'dHVzUgh0eFN0YXR1cw==');

@$core.Deprecated('Use lotusOutputRecordDescriptor instead')
const LotusOutputRecord$json = {
  '1': 'LotusOutputRecord',
  '2': [
    {'1': 'txid', '3': 1, '4': 1, '5': 12, '10': 'txid'},
    {'1': 'out_idx', '3': 2, '4': 1, '5': 13, '10': 'outIdx'},
    {'1': 'flags', '3': 3, '4': 1, '5': 13, '10': 'flags'},
    {'1': 'value', '3': 4, '4': 1, '5': 4, '10': 'value'},
    {'1': 'has_token', '3': 5, '4': 1, '5': 8, '10': 'hasToken'},
    {'1': 'token_id', '3': 6, '4': 1, '5': 12, '10': 'tokenId'},
    {'1': 'is_burn', '3': 7, '4': 1, '5': 8, '10': 'isBurn'},
    {'1': 'has_state', '3': 8, '4': 1, '5': 8, '10': 'hasState'},
    {'1': 'state_root', '3': 9, '4': 1, '5': 12, '10': 'stateRoot'},
    {'1': 'branches', '3': 10, '4': 3, '5': 12, '10': 'branches'},
    {
      '1': 'paths',
      '3': 11,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusBranchPath',
      '10': 'paths'
    },
    {'1': 'is_legacy', '3': 12, '4': 1, '5': 8, '10': 'isLegacy'},
    {'1': 'legacy_script', '3': 13, '4': 1, '5': 12, '10': 'legacyScript'},
    {
      '1': 'creation',
      '3': 14,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusTxLocation',
      '10': 'creation'
    },
    {
      '1': 'spend',
      '3': 15,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSpendInfo',
      '10': 'spend'
    },
    {
      '1': 'expiry_height',
      '3': 16,
      '4': 1,
      '5': 4,
      '9': 0,
      '10': 'expiryHeight',
      '17': true
    },
    {
      '1': 'tx_status',
      '3': 17,
      '4': 1,
      '5': 14,
      '6': '.chronik.TxStatus',
      '10': 'txStatus'
    },
    {
      '1': 'unconfirmed_spend',
      '3': 18,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusUnconfirmedSpend',
      '10': 'unconfirmedSpend'
    },
  ],
  '8': [
    {'1': '_expiry_height'},
  ],
};

/// Descriptor for `LotusOutputRecord`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusOutputRecordDescriptor = $convert.base64Decode(
    'ChFMb3R1c091dHB1dFJlY29yZBISCgR0eGlkGAEgASgMUgR0eGlkEhcKB291dF9pZHgYAiABKA'
    '1SBm91dElkeBIUCgVmbGFncxgDIAEoDVIFZmxhZ3MSFAoFdmFsdWUYBCABKARSBXZhbHVlEhsK'
    'CWhhc190b2tlbhgFIAEoCFIIaGFzVG9rZW4SGQoIdG9rZW5faWQYBiABKAxSB3Rva2VuSWQSFw'
    'oHaXNfYnVybhgHIAEoCFIGaXNCdXJuEhsKCWhhc19zdGF0ZRgIIAEoCFIIaGFzU3RhdGUSHQoK'
    'c3RhdGVfcm9vdBgJIAEoDFIJc3RhdGVSb290EhoKCGJyYW5jaGVzGAogAygMUghicmFuY2hlcx'
    'IuCgVwYXRocxgLIAMoCzIYLmNocm9uaWsuTG90dXNCcmFuY2hQYXRoUgVwYXRocxIbCglpc19s'
    'ZWdhY3kYDCABKAhSCGlzTGVnYWN5EiMKDWxlZ2FjeV9zY3JpcHQYDSABKAxSDGxlZ2FjeVNjcm'
    'lwdBI0CghjcmVhdGlvbhgOIAEoCzIYLmNocm9uaWsuTG90dXNUeExvY2F0aW9uUghjcmVhdGlv'
    'bhItCgVzcGVuZBgPIAEoCzIXLmNocm9uaWsuTG90dXNTcGVuZEluZm9SBXNwZW5kEigKDWV4cG'
    'lyeV9oZWlnaHQYECABKARIAFIMZXhwaXJ5SGVpZ2h0iAEBEi4KCXR4X3N0YXR1cxgRIAEoDjIR'
    'LmNocm9uaWsuVHhTdGF0dXNSCHR4U3RhdHVzEksKEXVuY29uZmlybWVkX3NwZW5kGBIgASgLMh'
    '4uY2hyb25pay5Mb3R1c1VuY29uZmlybWVkU3BlbmRSEHVuY29uZmlybWVkU3BlbmRCEAoOX2V4'
    'cGlyeV9oZWlnaHQ=');

@$core.Deprecated('Use lotusWireRangeDescriptor instead')
const LotusWireRange$json = {
  '1': 'LotusWireRange',
  '2': [
    {'1': 'offset', '3': 1, '4': 1, '5': 4, '10': 'offset'},
    {'1': 'length', '3': 2, '4': 1, '5': 4, '10': 'length'},
  ],
};

/// Descriptor for `LotusWireRange`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusWireRangeDescriptor = $convert.base64Decode(
    'Cg5Mb3R1c1dpcmVSYW5nZRIWCgZvZmZzZXQYASABKARSBm9mZnNldBIWCgZsZW5ndGgYAiABKA'
    'RSBmxlbmd0aA==');

@$core.Deprecated('Use branchPositionClauseDescriptor instead')
const BranchPositionClause$json = {
  '1': 'BranchPositionClause',
  '2': [
    {'1': 'position', '3': 1, '4': 1, '5': 13, '10': 'position'},
    {'1': 'roots', '3': 2, '4': 3, '5': 12, '10': 'roots'},
  ],
};

/// Descriptor for `BranchPositionClause`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List branchPositionClauseDescriptor = $convert.base64Decode(
    'ChRCcmFuY2hQb3NpdGlvbkNsYXVzZRIaCghwb3NpdGlvbhgBIAEoDVIIcG9zaXRpb24SFAoFcm'
    '9vdHMYAiADKAxSBXJvb3Rz');

@$core.Deprecated('Use branchQueryRequestDescriptor instead')
const BranchQueryRequest$json = {
  '1': 'BranchQueryRequest',
  '2': [
    {'1': 'any_branch', '3': 1, '4': 3, '5': 12, '10': 'anyBranch'},
    {
      '1': 'positions',
      '3': 2,
      '4': 3,
      '5': 11,
      '6': '.chronik.BranchPositionClause',
      '10': 'positions'
    },
    {
      '1': 'page_size',
      '3': 3,
      '4': 1,
      '5': 13,
      '9': 0,
      '10': 'pageSize',
      '17': true
    },
    {'1': 'cursor', '3': 4, '4': 1, '5': 9, '10': 'cursor'},
    {
      '1': 'include_burn',
      '3': 5,
      '4': 1,
      '5': 8,
      '9': 1,
      '10': 'includeBurn',
      '17': true
    },
  ],
  '8': [
    {'1': '_page_size'},
    {'1': '_include_burn'},
  ],
};

/// Descriptor for `BranchQueryRequest`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List branchQueryRequestDescriptor = $convert.base64Decode(
    'ChJCcmFuY2hRdWVyeVJlcXVlc3QSHQoKYW55X2JyYW5jaBgBIAMoDFIJYW55QnJhbmNoEjsKCX'
    'Bvc2l0aW9ucxgCIAMoCzIdLmNocm9uaWsuQnJhbmNoUG9zaXRpb25DbGF1c2VSCXBvc2l0aW9u'
    'cxIgCglwYWdlX3NpemUYAyABKA1IAFIIcGFnZVNpemWIAQESFgoGY3Vyc29yGAQgASgJUgZjdX'
    'Jzb3ISJgoMaW5jbHVkZV9idXJuGAUgASgISAFSC2luY2x1ZGVCdXJuiAEBQgwKCl9wYWdlX3Np'
    'emVCDwoNX2luY2x1ZGVfYnVybg==');

@$core.Deprecated('Use branchMatchDescriptor instead')
const BranchMatch$json = {
  '1': 'BranchMatch',
  '2': [
    {
      '1': 'record',
      '3': 1,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusOutputRecord',
      '10': 'record'
    },
    {
      '1': 'matching_positions',
      '3': 2,
      '4': 3,
      '5': 13,
      '10': 'matchingPositions'
    },
  ],
};

/// Descriptor for `BranchMatch`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List branchMatchDescriptor = $convert.base64Decode(
    'CgtCcmFuY2hNYXRjaBIyCgZyZWNvcmQYASABKAsyGi5jaHJvbmlrLkxvdHVzT3V0cHV0UmVjb3'
    'JkUgZyZWNvcmQSLQoSbWF0Y2hpbmdfcG9zaXRpb25zGAIgAygNUhFtYXRjaGluZ1Bvc2l0aW9u'
    'cw==');

@$core.Deprecated('Use branchQueryResponseDescriptor instead')
const BranchQueryResponse$json = {
  '1': 'BranchQueryResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.BranchMatch',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
    {'1': 'posting_reads', '3': 7, '4': 1, '5': 4, '10': 'postingReads'},
    {'1': 'work', '3': 8, '4': 1, '5': 4, '10': 'work'},
    {
      '1': 'unconfirmed_items',
      '3': 9,
      '4': 3,
      '5': 11,
      '6': '.chronik.BranchMatch',
      '10': 'unconfirmedItems'
    },
  ],
};

/// Descriptor for `BranchQueryResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List branchQueryResponseDescriptor = $convert.base64Decode(
    'ChNCcmFuY2hRdWVyeVJlc3BvbnNlEiUKDnNuYXBzaG90X3Rva2VuGAEgASgJUg1zbmFwc2hvdF'
    'Rva2VuEjIKCHNuYXBzaG90GAIgASgLMhYuY2hyb25pay5Mb3R1c1NuYXBzaG90UghzbmFwc2hv'
    'dBIyCghjb3ZlcmFnZRgDIAEoCzIWLmNocm9uaWsuTG90dXNDb3ZlcmFnZVIIY292ZXJhZ2USKg'
    'oFaXRlbXMYBCADKAsyFC5jaHJvbmlrLkJyYW5jaE1hdGNoUgVpdGVtcxIfCgtuZXh0X2N1cnNv'
    'chgFIAEoCVIKbmV4dEN1cnNvchIcCglleGhhdXN0ZWQYBiABKAhSCWV4aGF1c3RlZBIjCg1wb3'
    'N0aW5nX3JlYWRzGAcgASgEUgxwb3N0aW5nUmVhZHMSEgoEd29yaxgIIAEoBFIEd29yaxJBChF1'
    'bmNvbmZpcm1lZF9pdGVtcxgJIAMoCzIULmNocm9uaWsuQnJhbmNoTWF0Y2hSEHVuY29uZmlybW'
    'VkSXRlbXM=');

@$core.Deprecated('Use lotusOutputResponseDescriptor instead')
const LotusOutputResponse$json = {
  '1': 'LotusOutputResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'output',
      '3': 4,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusOutputRecord',
      '10': 'output'
    },
  ],
};

/// Descriptor for `LotusOutputResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusOutputResponseDescriptor = $convert.base64Decode(
    'ChNMb3R1c091dHB1dFJlc3BvbnNlEiUKDnNuYXBzaG90X3Rva2VuGAEgASgJUg1zbmFwc2hvdF'
    'Rva2VuEjIKCHNuYXBzaG90GAIgASgLMhYuY2hyb25pay5Mb3R1c1NuYXBzaG90UghzbmFwc2hv'
    'dBIyCghjb3ZlcmFnZRgDIAEoCzIWLmNocm9uaWsuTG90dXNDb3ZlcmFnZVIIY292ZXJhZ2USMg'
    'oGb3V0cHV0GAQgASgLMhouY2hyb25pay5Mb3R1c091dHB1dFJlY29yZFIGb3V0cHV0');

@$core.Deprecated('Use lotusBlockHeaderDescriptor instead')
const LotusBlockHeader$json = {
  '1': 'LotusBlockHeader',
  '2': [
    {'1': 'prev_id', '3': 1, '4': 1, '5': 12, '10': 'prevId'},
    {'1': 'bits', '3': 2, '4': 1, '5': 13, '10': 'bits'},
    {'1': 'time', '3': 3, '4': 1, '5': 4, '10': 'time'},
    {'1': 'nonce', '3': 4, '4': 1, '5': 4, '10': 'nonce'},
    {'1': 'version', '3': 5, '4': 1, '5': 13, '10': 'version'},
    {'1': 'size', '3': 6, '4': 1, '5': 4, '10': 'size'},
    {'1': 'height', '3': 7, '4': 1, '5': 4, '10': 'height'},
    {'1': 'tx_root', '3': 8, '4': 1, '5': 12, '10': 'txRoot'},
    {'1': 'state_root', '3': 9, '4': 1, '5': 12, '10': 'stateRoot'},
  ],
};

/// Descriptor for `LotusBlockHeader`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBlockHeaderDescriptor = $convert.base64Decode(
    'ChBMb3R1c0Jsb2NrSGVhZGVyEhcKB3ByZXZfaWQYASABKAxSBnByZXZJZBISCgRiaXRzGAIgAS'
    'gNUgRiaXRzEhIKBHRpbWUYAyABKARSBHRpbWUSFAoFbm9uY2UYBCABKARSBW5vbmNlEhgKB3Zl'
    'cnNpb24YBSABKA1SB3ZlcnNpb24SEgoEc2l6ZRgGIAEoBFIEc2l6ZRIWCgZoZWlnaHQYByABKA'
    'RSBmhlaWdodBIXCgd0eF9yb290GAggASgMUgZ0eFJvb3QSHQoKc3RhdGVfcm9vdBgJIAEoDFIJ'
    'c3RhdGVSb290');

@$core.Deprecated('Use lotusBlockSummaryDescriptor instead')
const LotusBlockSummary$json = {
  '1': 'LotusBlockSummary',
  '2': [
    {'1': 'block_id', '3': 1, '4': 1, '5': 12, '10': 'blockId'},
    {'1': 'prev_id', '3': 2, '4': 1, '5': 12, '10': 'prevId'},
    {'1': 'height', '3': 3, '4': 1, '5': 4, '10': 'height'},
    {'1': 'time', '3': 4, '4': 1, '5': 4, '10': 'time'},
    {'1': 'size', '3': 5, '4': 1, '5': 4, '10': 'size'},
    {'1': 'tx_count', '3': 6, '4': 1, '5': 13, '10': 'txCount'},
    {'1': 'status', '3': 7, '4': 1, '5': 9, '10': 'status'},
    {'1': 'confirmations', '3': 8, '4': 1, '5': 4, '10': 'confirmations'},
  ],
};

/// Descriptor for `LotusBlockSummary`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBlockSummaryDescriptor = $convert.base64Decode(
    'ChFMb3R1c0Jsb2NrU3VtbWFyeRIZCghibG9ja19pZBgBIAEoDFIHYmxvY2tJZBIXCgdwcmV2X2'
    'lkGAIgASgMUgZwcmV2SWQSFgoGaGVpZ2h0GAMgASgEUgZoZWlnaHQSEgoEdGltZRgEIAEoBFIE'
    'dGltZRISCgRzaXplGAUgASgEUgRzaXplEhkKCHR4X2NvdW50GAYgASgNUgd0eENvdW50EhYKBn'
    'N0YXR1cxgHIAEoCVIGc3RhdHVzEiQKDWNvbmZpcm1hdGlvbnMYCCABKARSDWNvbmZpcm1hdGlv'
    'bnM=');

@$core.Deprecated('Use lotusBlockDetailDescriptor instead')
const LotusBlockDetail$json = {
  '1': 'LotusBlockDetail',
  '2': [
    {
      '1': 'summary',
      '3': 1,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusBlockSummary',
      '10': 'summary'
    },
    {'1': 'header_wire', '3': 2, '4': 1, '5': 12, '10': 'headerWire'},
    {
      '1': 'body_availability',
      '3': 3,
      '4': 1,
      '5': 9,
      '10': 'bodyAvailability'
    },
    {'1': 'finality', '3': 4, '4': 1, '5': 9, '10': 'finality'},
    {
      '1': 'header',
      '3': 5,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusBlockHeader',
      '10': 'header'
    },
  ],
};

/// Descriptor for `LotusBlockDetail`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBlockDetailDescriptor = $convert.base64Decode(
    'ChBMb3R1c0Jsb2NrRGV0YWlsEjQKB3N1bW1hcnkYASABKAsyGi5jaHJvbmlrLkxvdHVzQmxvY2'
    'tTdW1tYXJ5UgdzdW1tYXJ5Eh8KC2hlYWRlcl93aXJlGAIgASgMUgpoZWFkZXJXaXJlEisKEWJv'
    'ZHlfYXZhaWxhYmlsaXR5GAMgASgJUhBib2R5QXZhaWxhYmlsaXR5EhoKCGZpbmFsaXR5GAQgAS'
    'gJUghmaW5hbGl0eRIxCgZoZWFkZXIYBSABKAsyGS5jaHJvbmlrLkxvdHVzQmxvY2tIZWFkZXJS'
    'BmhlYWRlcg==');

@$core.Deprecated('Use lotusBlocksResponseDescriptor instead')
const LotusBlocksResponse$json = {
  '1': 'LotusBlocksResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusBlockSummary',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
  ],
};

/// Descriptor for `LotusBlocksResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBlocksResponseDescriptor = $convert.base64Decode(
    'ChNMb3R1c0Jsb2Nrc1Jlc3BvbnNlEiUKDnNuYXBzaG90X3Rva2VuGAEgASgJUg1zbmFwc2hvdF'
    'Rva2VuEjIKCHNuYXBzaG90GAIgASgLMhYuY2hyb25pay5Mb3R1c1NuYXBzaG90UghzbmFwc2hv'
    'dBIyCghjb3ZlcmFnZRgDIAEoCzIWLmNocm9uaWsuTG90dXNDb3ZlcmFnZVIIY292ZXJhZ2USMA'
    'oFaXRlbXMYBCADKAsyGi5jaHJvbmlrLkxvdHVzQmxvY2tTdW1tYXJ5UgVpdGVtcxIfCgtuZXh0'
    'X2N1cnNvchgFIAEoCVIKbmV4dEN1cnNvchIcCglleGhhdXN0ZWQYBiABKAhSCWV4aGF1c3RlZA'
    '==');

@$core.Deprecated('Use lotusBlockResponseDescriptor instead')
const LotusBlockResponse$json = {
  '1': 'LotusBlockResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'block',
      '3': 4,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusBlockDetail',
      '10': 'block'
    },
  ],
};

/// Descriptor for `LotusBlockResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBlockResponseDescriptor = $convert.base64Decode(
    'ChJMb3R1c0Jsb2NrUmVzcG9uc2USJQoOc25hcHNob3RfdG9rZW4YASABKAlSDXNuYXBzaG90VG'
    '9rZW4SMgoIc25hcHNob3QYAiABKAsyFi5jaHJvbmlrLkxvdHVzU25hcHNob3RSCHNuYXBzaG90'
    'EjIKCGNvdmVyYWdlGAMgASgLMhYuY2hyb25pay5Mb3R1c0NvdmVyYWdlUghjb3ZlcmFnZRIvCg'
    'VibG9jaxgEIAEoCzIZLmNocm9uaWsuTG90dXNCbG9ja0RldGFpbFIFYmxvY2s=');

@$core.Deprecated('Use lotusBlockTxLocationDescriptor instead')
const LotusBlockTxLocation$json = {
  '1': 'LotusBlockTxLocation',
  '2': [
    {'1': 'block_id', '3': 1, '4': 1, '5': 12, '10': 'blockId'},
    {'1': 'height', '3': 2, '4': 1, '5': 4, '10': 'height'},
    {'1': 'tx_index', '3': 3, '4': 1, '5': 13, '10': 'txIndex'},
  ],
};

/// Descriptor for `LotusBlockTxLocation`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBlockTxLocationDescriptor = $convert.base64Decode(
    'ChRMb3R1c0Jsb2NrVHhMb2NhdGlvbhIZCghibG9ja19pZBgBIAEoDFIHYmxvY2tJZBIWCgZoZW'
    'lnaHQYAiABKARSBmhlaWdodBIZCgh0eF9pbmRleBgDIAEoDVIHdHhJbmRleA==');

@$core.Deprecated('Use lotusTxSummaryDescriptor instead')
const LotusTxSummary$json = {
  '1': 'LotusTxSummary',
  '2': [
    {'1': 'txid', '3': 1, '4': 1, '5': 12, '10': 'txid'},
    {'1': 'txhash', '3': 2, '4': 1, '5': 12, '10': 'txhash'},
    {
      '1': 'location',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusBlockTxLocation',
      '10': 'location'
    },
    {'1': 'status', '3': 4, '4': 1, '5': 9, '10': 'status'},
    {'1': 'confirmations', '3': 5, '4': 1, '5': 4, '10': 'confirmations'},
    {'1': 'input_count', '3': 6, '4': 1, '5': 13, '10': 'inputCount'},
    {'1': 'output_count', '3': 7, '4': 1, '5': 13, '10': 'outputCount'},
    {'1': 'wire_size', '3': 8, '4': 1, '5': 4, '10': 'wireSize'},
  ],
};

/// Descriptor for `LotusTxSummary`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxSummaryDescriptor = $convert.base64Decode(
    'Cg5Mb3R1c1R4U3VtbWFyeRISCgR0eGlkGAEgASgMUgR0eGlkEhYKBnR4aGFzaBgCIAEoDFIGdH'
    'hoYXNoEjkKCGxvY2F0aW9uGAMgASgLMh0uY2hyb25pay5Mb3R1c0Jsb2NrVHhMb2NhdGlvblII'
    'bG9jYXRpb24SFgoGc3RhdHVzGAQgASgJUgZzdGF0dXMSJAoNY29uZmlybWF0aW9ucxgFIAEoBF'
    'INY29uZmlybWF0aW9ucxIfCgtpbnB1dF9jb3VudBgGIAEoDVIKaW5wdXRDb3VudBIhCgxvdXRw'
    'dXRfY291bnQYByABKA1SC291dHB1dENvdW50EhsKCXdpcmVfc2l6ZRgIIAEoBFIId2lyZVNpem'
    'U=');

@$core.Deprecated('Use lotusTxDetailDescriptor instead')
const LotusTxDetail$json = {
  '1': 'LotusTxDetail',
  '2': [
    {
      '1': 'summary',
      '3': 1,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusTxSummary',
      '10': 'summary'
    },
    {'1': 'lock', '3': 2, '4': 1, '5': 4, '10': 'lock'},
    {'1': 'core_available', '3': 3, '4': 1, '5': 8, '10': 'coreAvailable'},
    {
      '1': 'witness_available',
      '3': 4,
      '4': 1,
      '5': 8,
      '10': 'witnessAvailable'
    },
    {'1': 'wire_available', '3': 5, '4': 1, '5': 8, '10': 'wireAvailable'},
    {'1': 'finality', '3': 6, '4': 1, '5': 9, '10': 'finality'},
    {
      '1': 'accounting_availability',
      '3': 7,
      '4': 1,
      '5': 9,
      '10': 'accountingAvailability'
    },
  ],
};

/// Descriptor for `LotusTxDetail`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxDetailDescriptor = $convert.base64Decode(
    'Cg1Mb3R1c1R4RGV0YWlsEjEKB3N1bW1hcnkYASABKAsyFy5jaHJvbmlrLkxvdHVzVHhTdW1tYX'
    'J5UgdzdW1tYXJ5EhIKBGxvY2sYAiABKARSBGxvY2sSJQoOY29yZV9hdmFpbGFibGUYAyABKAhS'
    'DWNvcmVBdmFpbGFibGUSKwoRd2l0bmVzc19hdmFpbGFibGUYBCABKAhSEHdpdG5lc3NBdmFpbG'
    'FibGUSJQoOd2lyZV9hdmFpbGFibGUYBSABKAhSDXdpcmVBdmFpbGFibGUSGgoIZmluYWxpdHkY'
    'BiABKAlSCGZpbmFsaXR5EjcKF2FjY291bnRpbmdfYXZhaWxhYmlsaXR5GAcgASgJUhZhY2NvdW'
    '50aW5nQXZhaWxhYmlsaXR5');

@$core.Deprecated('Use lotusBlockTxsResponseDescriptor instead')
const LotusBlockTxsResponse$json = {
  '1': 'LotusBlockTxsResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusTxSummary',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
  ],
};

/// Descriptor for `LotusBlockTxsResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusBlockTxsResponseDescriptor = $convert.base64Decode(
    'ChVMb3R1c0Jsb2NrVHhzUmVzcG9uc2USJQoOc25hcHNob3RfdG9rZW4YASABKAlSDXNuYXBzaG'
    '90VG9rZW4SMgoIc25hcHNob3QYAiABKAsyFi5jaHJvbmlrLkxvdHVzU25hcHNob3RSCHNuYXBz'
    'aG90EjIKCGNvdmVyYWdlGAMgASgLMhYuY2hyb25pay5Mb3R1c0NvdmVyYWdlUghjb3ZlcmFnZR'
    'ItCgVpdGVtcxgEIAMoCzIXLmNocm9uaWsuTG90dXNUeFN1bW1hcnlSBWl0ZW1zEh8KC25leHRf'
    'Y3Vyc29yGAUgASgJUgpuZXh0Q3Vyc29yEhwKCWV4aGF1c3RlZBgGIAEoCFIJZXhoYXVzdGVk');

@$core.Deprecated('Use lotusTxResponseDescriptor instead')
const LotusTxResponse$json = {
  '1': 'LotusTxResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'tx',
      '3': 4,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusTxDetail',
      '10': 'tx'
    },
  ],
};

/// Descriptor for `LotusTxResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxResponseDescriptor = $convert.base64Decode(
    'Cg9Mb3R1c1R4UmVzcG9uc2USJQoOc25hcHNob3RfdG9rZW4YASABKAlSDXNuYXBzaG90VG9rZW'
    '4SMgoIc25hcHNob3QYAiABKAsyFi5jaHJvbmlrLkxvdHVzU25hcHNob3RSCHNuYXBzaG90EjIK'
    'CGNvdmVyYWdlGAMgASgLMhYuY2hyb25pay5Mb3R1c0NvdmVyYWdlUghjb3ZlcmFnZRImCgJ0eB'
    'gEIAEoCzIWLmNocm9uaWsuTG90dXNUeERldGFpbFICdHg=');

@$core.Deprecated('Use lotusCoinbaseDataDescriptor instead')
const LotusCoinbaseData$json = {
  '1': 'LotusCoinbaseData',
  '2': [
    {'1': 'present', '3': 1, '4': 1, '5': 8, '10': 'present'},
    {
      '1': 'wire_ref',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusWireRange',
      '10': 'wireRef'
    },
  ],
};

/// Descriptor for `LotusCoinbaseData`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusCoinbaseDataDescriptor = $convert.base64Decode(
    'ChFMb3R1c0NvaW5iYXNlRGF0YRIYCgdwcmVzZW50GAEgASgIUgdwcmVzZW50EjIKCHdpcmVfcm'
    'VmGAIgASgLMhcuY2hyb25pay5Mb3R1c1dpcmVSYW5nZVIHd2lyZVJlZg==');

@$core.Deprecated('Use lotusResolvedCoinDescriptor instead')
const LotusResolvedCoin$json = {
  '1': 'LotusResolvedCoin',
  '2': [
    {'1': 'availability', '3': 1, '4': 1, '5': 9, '10': 'availability'},
    {
      '1': 'output',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusOutputRecord',
      '10': 'output'
    },
  ],
};

/// Descriptor for `LotusResolvedCoin`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusResolvedCoinDescriptor = $convert.base64Decode(
    'ChFMb3R1c1Jlc29sdmVkQ29pbhIiCgxhdmFpbGFiaWxpdHkYASABKAlSDGF2YWlsYWJpbGl0eR'
    'IyCgZvdXRwdXQYAiABKAsyGi5jaHJvbmlrLkxvdHVzT3V0cHV0UmVjb3JkUgZvdXRwdXQ=');

@$core.Deprecated('Use lotusTxInputRecordDescriptor instead')
const LotusTxInputRecord$json = {
  '1': 'LotusTxInputRecord',
  '2': [
    {'1': 'input_index', '3': 1, '4': 1, '5': 13, '10': 'inputIndex'},
    {'1': 'flags', '3': 2, '4': 1, '5': 13, '10': 'flags'},
    {'1': 'kind', '3': 3, '4': 1, '5': 9, '10': 'kind'},
    {'1': 'prev_txid', '3': 4, '4': 1, '5': 12, '10': 'prevTxid'},
    {'1': 'prev_index', '3': 5, '4': 1, '5': 13, '10': 'prevIndex'},
    {'1': 'sequence', '3': 6, '4': 1, '5': 13, '10': 'sequence'},
    {
      '1': 'path_index',
      '3': 7,
      '4': 1,
      '5': 13,
      '9': 0,
      '10': 'pathIndex',
      '17': true
    },
    {'1': 'witness_count', '3': 8, '4': 1, '5': 13, '10': 'witnessCount'},
    {
      '1': 'coinbase_data',
      '3': 9,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoinbaseData',
      '10': 'coinbaseData'
    },
    {
      '1': 'resolved_coin',
      '3': 10,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusResolvedCoin',
      '10': 'resolvedCoin'
    },
  ],
  '8': [
    {'1': '_path_index'},
  ],
};

/// Descriptor for `LotusTxInputRecord`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxInputRecordDescriptor = $convert.base64Decode(
    'ChJMb3R1c1R4SW5wdXRSZWNvcmQSHwoLaW5wdXRfaW5kZXgYASABKA1SCmlucHV0SW5kZXgSFA'
    'oFZmxhZ3MYAiABKA1SBWZsYWdzEhIKBGtpbmQYAyABKAlSBGtpbmQSGwoJcHJldl90eGlkGAQg'
    'ASgMUghwcmV2VHhpZBIdCgpwcmV2X2luZGV4GAUgASgNUglwcmV2SW5kZXgSGgoIc2VxdWVuY2'
    'UYBiABKA1SCHNlcXVlbmNlEiIKCnBhdGhfaW5kZXgYByABKA1IAFIJcGF0aEluZGV4iAEBEiMK'
    'DXdpdG5lc3NfY291bnQYCCABKA1SDHdpdG5lc3NDb3VudBI/Cg1jb2luYmFzZV9kYXRhGAkgAS'
    'gLMhouY2hyb25pay5Mb3R1c0NvaW5iYXNlRGF0YVIMY29pbmJhc2VEYXRhEj8KDXJlc29sdmVk'
    'X2NvaW4YCiABKAsyGi5jaHJvbmlrLkxvdHVzUmVzb2x2ZWRDb2luUgxyZXNvbHZlZENvaW5CDQ'
    'oLX3BhdGhfaW5kZXg=');

@$core.Deprecated('Use lotusTxInputsResponseDescriptor instead')
const LotusTxInputsResponse$json = {
  '1': 'LotusTxInputsResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusTxInputRecord',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
  ],
};

/// Descriptor for `LotusTxInputsResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxInputsResponseDescriptor = $convert.base64Decode(
    'ChVMb3R1c1R4SW5wdXRzUmVzcG9uc2USJQoOc25hcHNob3RfdG9rZW4YASABKAlSDXNuYXBzaG'
    '90VG9rZW4SMgoIc25hcHNob3QYAiABKAsyFi5jaHJvbmlrLkxvdHVzU25hcHNob3RSCHNuYXBz'
    'aG90EjIKCGNvdmVyYWdlGAMgASgLMhYuY2hyb25pay5Mb3R1c0NvdmVyYWdlUghjb3ZlcmFnZR'
    'IxCgVpdGVtcxgEIAMoCzIbLmNocm9uaWsuTG90dXNUeElucHV0UmVjb3JkUgVpdGVtcxIfCgtu'
    'ZXh0X2N1cnNvchgFIAEoCVIKbmV4dEN1cnNvchIcCglleGhhdXN0ZWQYBiABKAhSCWV4aGF1c3'
    'RlZA==');

@$core.Deprecated('Use lotusTxOutputsResponseDescriptor instead')
const LotusTxOutputsResponse$json = {
  '1': 'LotusTxOutputsResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusOutputRecord',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
  ],
};

/// Descriptor for `LotusTxOutputsResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxOutputsResponseDescriptor = $convert.base64Decode(
    'ChZMb3R1c1R4T3V0cHV0c1Jlc3BvbnNlEiUKDnNuYXBzaG90X3Rva2VuGAEgASgJUg1zbmFwc2'
    'hvdFRva2VuEjIKCHNuYXBzaG90GAIgASgLMhYuY2hyb25pay5Mb3R1c1NuYXBzaG90UghzbmFw'
    'c2hvdBIyCghjb3ZlcmFnZRgDIAEoCzIWLmNocm9uaWsuTG90dXNDb3ZlcmFnZVIIY292ZXJhZ2'
    'USMAoFaXRlbXMYBCADKAsyGi5jaHJvbmlrLkxvdHVzT3V0cHV0UmVjb3JkUgVpdGVtcxIfCgtu'
    'ZXh0X2N1cnNvchgFIAEoCVIKbmV4dEN1cnNvchIcCglleGhhdXN0ZWQYBiABKAhSCWV4aGF1c3'
    'RlZA==');

@$core.Deprecated('Use lotusWitnessTableRefDescriptor instead')
const LotusWitnessTableRef$json = {
  '1': 'LotusWitnessTableRef',
  '2': [
    {'1': 'count', '3': 1, '4': 1, '5': 13, '10': 'count'},
    {
      '1': 'table_ref',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusWireRange',
      '10': 'tableRef'
    },
  ],
};

/// Descriptor for `LotusWitnessTableRef`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusWitnessTableRefDescriptor = $convert.base64Decode(
    'ChRMb3R1c1dpdG5lc3NUYWJsZVJlZhIUCgVjb3VudBgBIAEoDVIFY291bnQSNAoJdGFibGVfcm'
    'VmGAIgASgLMhcuY2hyb25pay5Mb3R1c1dpcmVSYW5nZVIIdGFibGVSZWY=');

@$core.Deprecated('Use lotusWitnessRecordDescriptor instead')
const LotusWitnessRecord$json = {
  '1': 'LotusWitnessRecord',
  '2': [
    {'1': 'witness_index', '3': 1, '4': 1, '5': 13, '10': 'witnessIndex'},
    {
      '1': 'script',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusWireRange',
      '10': 'script'
    },
    {
      '1': 'siblings',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusWitnessTableRef',
      '10': 'siblings'
    },
    {
      '1': 'arguments',
      '3': 4,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusWitnessTableRef',
      '10': 'arguments'
    },
  ],
};

/// Descriptor for `LotusWitnessRecord`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusWitnessRecordDescriptor = $convert.base64Decode(
    'ChJMb3R1c1dpdG5lc3NSZWNvcmQSIwoNd2l0bmVzc19pbmRleBgBIAEoDVIMd2l0bmVzc0luZG'
    'V4Ei8KBnNjcmlwdBgCIAEoCzIXLmNocm9uaWsuTG90dXNXaXJlUmFuZ2VSBnNjcmlwdBI5Cghz'
    'aWJsaW5ncxgDIAEoCzIdLmNocm9uaWsuTG90dXNXaXRuZXNzVGFibGVSZWZSCHNpYmxpbmdzEj'
    'sKCWFyZ3VtZW50cxgEIAEoCzIdLmNocm9uaWsuTG90dXNXaXRuZXNzVGFibGVSZWZSCWFyZ3Vt'
    'ZW50cw==');

@$core.Deprecated('Use lotusTxWitnessesResponseDescriptor instead')
const LotusTxWitnessesResponse$json = {
  '1': 'LotusTxWitnessesResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusWitnessRecord',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
  ],
};

/// Descriptor for `LotusTxWitnessesResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxWitnessesResponseDescriptor = $convert.base64Decode(
    'ChhMb3R1c1R4V2l0bmVzc2VzUmVzcG9uc2USJQoOc25hcHNob3RfdG9rZW4YASABKAlSDXNuYX'
    'BzaG90VG9rZW4SMgoIc25hcHNob3QYAiABKAsyFi5jaHJvbmlrLkxvdHVzU25hcHNob3RSCHNu'
    'YXBzaG90EjIKCGNvdmVyYWdlGAMgASgLMhYuY2hyb25pay5Mb3R1c0NvdmVyYWdlUghjb3Zlcm'
    'FnZRIxCgVpdGVtcxgEIAMoCzIbLmNocm9uaWsuTG90dXNXaXRuZXNzUmVjb3JkUgVpdGVtcxIf'
    'CgtuZXh0X2N1cnNvchgFIAEoCVIKbmV4dEN1cnNvchIcCglleGhhdXN0ZWQYBiABKAhSCWV4aG'
    'F1c3RlZA==');

@$core.Deprecated('Use lotusTxWireResponseDescriptor instead')
const LotusTxWireResponse$json = {
  '1': 'LotusTxWireResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {'1': 'txid', '3': 4, '4': 1, '5': 12, '10': 'txid'},
    {'1': 'txhash', '3': 5, '4': 1, '5': 12, '10': 'txhash'},
    {'1': 'total_bytes', '3': 6, '4': 1, '5': 4, '10': 'totalBytes'},
    {'1': 'offset', '3': 7, '4': 1, '5': 4, '10': 'offset'},
    {'1': 'wire_bytes', '3': 8, '4': 1, '5': 12, '10': 'wireBytes'},
    {
      '1': 'next_offset',
      '3': 9,
      '4': 1,
      '5': 4,
      '9': 0,
      '10': 'nextOffset',
      '17': true
    },
  ],
  '8': [
    {'1': '_next_offset'},
  ],
};

/// Descriptor for `LotusTxWireResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusTxWireResponseDescriptor = $convert.base64Decode(
    'ChNMb3R1c1R4V2lyZVJlc3BvbnNlEiUKDnNuYXBzaG90X3Rva2VuGAEgASgJUg1zbmFwc2hvdF'
    'Rva2VuEjIKCHNuYXBzaG90GAIgASgLMhYuY2hyb25pay5Mb3R1c1NuYXBzaG90UghzbmFwc2hv'
    'dBIyCghjb3ZlcmFnZRgDIAEoCzIWLmNocm9uaWsuTG90dXNDb3ZlcmFnZVIIY292ZXJhZ2USEg'
    'oEdHhpZBgEIAEoDFIEdHhpZBIWCgZ0eGhhc2gYBSABKAxSBnR4aGFzaBIfCgt0b3RhbF9ieXRl'
    'cxgGIAEoBFIKdG90YWxCeXRlcxIWCgZvZmZzZXQYByABKARSBm9mZnNldBIdCgp3aXJlX2J5dG'
    'VzGAggASgMUgl3aXJlQnl0ZXMSJAoLbmV4dF9vZmZzZXQYCSABKARIAFIKbmV4dE9mZnNldIgB'
    'AUIOCgxfbmV4dF9vZmZzZXQ=');

@$core.Deprecated('Use lotusAssetMetadataDescriptor instead')
const LotusAssetMetadata$json = {
  '1': 'LotusAssetMetadata',
  '2': [
    {'1': 'availability', '3': 1, '4': 1, '5': 9, '10': 'availability'},
    {'1': 'name', '3': 2, '4': 1, '5': 9, '9': 0, '10': 'name', '17': true},
    {'1': 'symbol', '3': 3, '4': 1, '5': 9, '9': 1, '10': 'symbol', '17': true},
    {
      '1': 'decimals',
      '3': 4,
      '4': 1,
      '5': 13,
      '9': 2,
      '10': 'decimals',
      '17': true
    },
    {'1': 'issuer', '3': 5, '4': 1, '5': 9, '9': 3, '10': 'issuer', '17': true},
    {
      '1': 'mint_cap',
      '3': 6,
      '4': 1,
      '5': 9,
      '9': 4,
      '10': 'mintCap',
      '17': true
    },
  ],
  '8': [
    {'1': '_name'},
    {'1': '_symbol'},
    {'1': '_decimals'},
    {'1': '_issuer'},
    {'1': '_mint_cap'},
  ],
};

/// Descriptor for `LotusAssetMetadata`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAssetMetadataDescriptor = $convert.base64Decode(
    'ChJMb3R1c0Fzc2V0TWV0YWRhdGESIgoMYXZhaWxhYmlsaXR5GAEgASgJUgxhdmFpbGFiaWxpdH'
    'kSFwoEbmFtZRgCIAEoCUgAUgRuYW1liAEBEhsKBnN5bWJvbBgDIAEoCUgBUgZzeW1ib2yIAQES'
    'HwoIZGVjaW1hbHMYBCABKA1IAlIIZGVjaW1hbHOIAQESGwoGaXNzdWVyGAUgASgJSANSBmlzc3'
    'VlcogBARIeCghtaW50X2NhcBgGIAEoCUgEUgdtaW50Q2FwiAEBQgcKBV9uYW1lQgkKB19zeW1i'
    'b2xCCwoJX2RlY2ltYWxzQgkKB19pc3N1ZXJCCwoJX21pbnRfY2Fw');

@$core.Deprecated('Use lotusAssetSupplyDescriptor instead')
const LotusAssetSupply$json = {
  '1': 'LotusAssetSupply',
  '2': [
    {'1': 'availability', '3': 1, '4': 1, '5': 9, '10': 'availability'},
  ],
};

/// Descriptor for `LotusAssetSupply`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAssetSupplyDescriptor = $convert.base64Decode(
    'ChBMb3R1c0Fzc2V0U3VwcGx5EiIKDGF2YWlsYWJpbGl0eRgBIAEoCVIMYXZhaWxhYmlsaXR5');

@$core.Deprecated('Use lotusAssetSummaryDescriptor instead')
const LotusAssetSummary$json = {
  '1': 'LotusAssetSummary',
  '2': [
    {'1': 'token_id', '3': 1, '4': 1, '5': 12, '10': 'tokenId'},
    {
      '1': 'first_seen',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusTxLocation',
      '10': 'firstSeen'
    },
    {'1': 'event_count', '3': 3, '4': 1, '5': 4, '10': 'eventCount'},
    {'1': 'output_count', '3': 4, '4': 1, '5': 4, '10': 'outputCount'},
    {
      '1': 'metadata',
      '3': 5,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusAssetMetadata',
      '10': 'metadata'
    },
    {
      '1': 'supply',
      '3': 6,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusAssetSupply',
      '10': 'supply'
    },
  ],
};

/// Descriptor for `LotusAssetSummary`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAssetSummaryDescriptor = $convert.base64Decode(
    'ChFMb3R1c0Fzc2V0U3VtbWFyeRIZCgh0b2tlbl9pZBgBIAEoDFIHdG9rZW5JZBI3CgpmaXJzdF'
    '9zZWVuGAIgASgLMhguY2hyb25pay5Mb3R1c1R4TG9jYXRpb25SCWZpcnN0U2VlbhIfCgtldmVu'
    'dF9jb3VudBgDIAEoBFIKZXZlbnRDb3VudBIhCgxvdXRwdXRfY291bnQYBCABKARSC291dHB1dE'
    'NvdW50EjcKCG1ldGFkYXRhGAUgASgLMhsuY2hyb25pay5Mb3R1c0Fzc2V0TWV0YWRhdGFSCG1l'
    'dGFkYXRhEjEKBnN1cHBseRgGIAEoCzIZLmNocm9uaWsuTG90dXNBc3NldFN1cHBseVIGc3VwcG'
    'x5');

@$core.Deprecated('Use lotusAssetEventDescriptor instead')
const LotusAssetEvent$json = {
  '1': 'LotusAssetEvent',
  '2': [
    {'1': 'token_id', '3': 1, '4': 1, '5': 12, '10': 'tokenId'},
    {
      '1': 'location',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusTxLocation',
      '10': 'location'
    },
    {'1': 'spent_units', '3': 3, '4': 1, '5': 9, '10': 'spentUnits'},
    {'1': 'output_units', '3': 4, '4': 1, '5': 9, '10': 'outputUnits'},
    {
      '1': 'explicit_burn_units',
      '3': 5,
      '4': 1,
      '5': 9,
      '10': 'explicitBurnUnits'
    },
    {'1': 'minted_units', '3': 6, '4': 1, '5': 9, '10': 'mintedUnits'},
    {
      '1': 'implicit_burn_units',
      '3': 7,
      '4': 1,
      '5': 9,
      '10': 'implicitBurnUnits'
    },
    {'1': 'has_mint_input', '3': 8, '4': 1, '5': 8, '10': 'hasMintInput'},
  ],
};

/// Descriptor for `LotusAssetEvent`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAssetEventDescriptor = $convert.base64Decode(
    'Cg9Mb3R1c0Fzc2V0RXZlbnQSGQoIdG9rZW5faWQYASABKAxSB3Rva2VuSWQSNAoIbG9jYXRpb2'
    '4YAiABKAsyGC5jaHJvbmlrLkxvdHVzVHhMb2NhdGlvblIIbG9jYXRpb24SHwoLc3BlbnRfdW5p'
    'dHMYAyABKAlSCnNwZW50VW5pdHMSIQoMb3V0cHV0X3VuaXRzGAQgASgJUgtvdXRwdXRVbml0cx'
    'IuChNleHBsaWNpdF9idXJuX3VuaXRzGAUgASgJUhFleHBsaWNpdEJ1cm5Vbml0cxIhCgxtaW50'
    'ZWRfdW5pdHMYBiABKAlSC21pbnRlZFVuaXRzEi4KE2ltcGxpY2l0X2J1cm5fdW5pdHMYByABKA'
    'lSEWltcGxpY2l0QnVyblVuaXRzEiQKDmhhc19taW50X2lucHV0GAggASgIUgxoYXNNaW50SW5w'
    'dXQ=');

@$core.Deprecated('Use lotusAssetsResponseDescriptor instead')
const LotusAssetsResponse$json = {
  '1': 'LotusAssetsResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusAssetSummary',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
  ],
};

/// Descriptor for `LotusAssetsResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAssetsResponseDescriptor = $convert.base64Decode(
    'ChNMb3R1c0Fzc2V0c1Jlc3BvbnNlEiUKDnNuYXBzaG90X3Rva2VuGAEgASgJUg1zbmFwc2hvdF'
    'Rva2VuEjIKCHNuYXBzaG90GAIgASgLMhYuY2hyb25pay5Mb3R1c1NuYXBzaG90UghzbmFwc2hv'
    'dBIyCghjb3ZlcmFnZRgDIAEoCzIWLmNocm9uaWsuTG90dXNDb3ZlcmFnZVIIY292ZXJhZ2USMA'
    'oFaXRlbXMYBCADKAsyGi5jaHJvbmlrLkxvdHVzQXNzZXRTdW1tYXJ5UgVpdGVtcxIfCgtuZXh0'
    'X2N1cnNvchgFIAEoCVIKbmV4dEN1cnNvchIcCglleGhhdXN0ZWQYBiABKAhSCWV4aGF1c3RlZA'
    '==');

@$core.Deprecated('Use lotusAssetResponseDescriptor instead')
const LotusAssetResponse$json = {
  '1': 'LotusAssetResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'asset',
      '3': 4,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusAssetSummary',
      '10': 'asset'
    },
  ],
};

/// Descriptor for `LotusAssetResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAssetResponseDescriptor = $convert.base64Decode(
    'ChJMb3R1c0Fzc2V0UmVzcG9uc2USJQoOc25hcHNob3RfdG9rZW4YASABKAlSDXNuYXBzaG90VG'
    '9rZW4SMgoIc25hcHNob3QYAiABKAsyFi5jaHJvbmlrLkxvdHVzU25hcHNob3RSCHNuYXBzaG90'
    'EjIKCGNvdmVyYWdlGAMgASgLMhYuY2hyb25pay5Mb3R1c0NvdmVyYWdlUghjb3ZlcmFnZRIwCg'
    'Vhc3NldBgEIAEoCzIaLmNocm9uaWsuTG90dXNBc3NldFN1bW1hcnlSBWFzc2V0');

@$core.Deprecated('Use lotusAssetEventsResponseDescriptor instead')
const LotusAssetEventsResponse$json = {
  '1': 'LotusAssetEventsResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusAssetEvent',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
  ],
};

/// Descriptor for `LotusAssetEventsResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAssetEventsResponseDescriptor = $convert.base64Decode(
    'ChhMb3R1c0Fzc2V0RXZlbnRzUmVzcG9uc2USJQoOc25hcHNob3RfdG9rZW4YASABKAlSDXNuYX'
    'BzaG90VG9rZW4SMgoIc25hcHNob3QYAiABKAsyFi5jaHJvbmlrLkxvdHVzU25hcHNob3RSCHNu'
    'YXBzaG90EjIKCGNvdmVyYWdlGAMgASgLMhYuY2hyb25pay5Mb3R1c0NvdmVyYWdlUghjb3Zlcm'
    'FnZRIuCgVpdGVtcxgEIAMoCzIYLmNocm9uaWsuTG90dXNBc3NldEV2ZW50UgVpdGVtcxIfCgtu'
    'ZXh0X2N1cnNvchgFIAEoCVIKbmV4dEN1cnNvchIcCglleGhhdXN0ZWQYBiABKAhSCWV4aGF1c3'
    'RlZA==');

@$core.Deprecated('Use lotusAssetOutputsResponseDescriptor instead')
const LotusAssetOutputsResponse$json = {
  '1': 'LotusAssetOutputsResponse',
  '2': [
    {'1': 'snapshot_token', '3': 1, '4': 1, '5': 9, '10': 'snapshotToken'},
    {
      '1': 'snapshot',
      '3': 2,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusSnapshot',
      '10': 'snapshot'
    },
    {
      '1': 'coverage',
      '3': 3,
      '4': 1,
      '5': 11,
      '6': '.chronik.LotusCoverage',
      '10': 'coverage'
    },
    {
      '1': 'items',
      '3': 4,
      '4': 3,
      '5': 11,
      '6': '.chronik.LotusOutputRecord',
      '10': 'items'
    },
    {'1': 'next_cursor', '3': 5, '4': 1, '5': 9, '10': 'nextCursor'},
    {'1': 'exhausted', '3': 6, '4': 1, '5': 8, '10': 'exhausted'},
  ],
};

/// Descriptor for `LotusAssetOutputsResponse`. Decode as a `google.protobuf.DescriptorProto`.
final $typed_data.Uint8List lotusAssetOutputsResponseDescriptor = $convert.base64Decode(
    'ChlMb3R1c0Fzc2V0T3V0cHV0c1Jlc3BvbnNlEiUKDnNuYXBzaG90X3Rva2VuGAEgASgJUg1zbm'
    'Fwc2hvdFRva2VuEjIKCHNuYXBzaG90GAIgASgLMhYuY2hyb25pay5Mb3R1c1NuYXBzaG90Ughz'
    'bmFwc2hvdBIyCghjb3ZlcmFnZRgDIAEoCzIWLmNocm9uaWsuTG90dXNDb3ZlcmFnZVIIY292ZX'
    'JhZ2USMAoFaXRlbXMYBCADKAsyGi5jaHJvbmlrLkxvdHVzT3V0cHV0UmVjb3JkUgVpdGVtcxIf'
    'CgtuZXh0X2N1cnNvchgFIAEoCVIKbmV4dEN1cnNvchIcCglleGhhdXN0ZWQYBiABKAhSCWV4aG'
    'F1c3RlZA==');
