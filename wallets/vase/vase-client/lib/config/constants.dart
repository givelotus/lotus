import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart'
    show
        LotusCommitmentDomain,
        LotusWalletProfile,
        V2Network,
        publicTestnetProfileId,
        v2TxVersion;

/// Active public testnet profile ID, generated from
/// `docs/lotus/network-profiles/v1.json`.
export 'package:lotus_dart/v2.dart' show publicTestnetProfileId;

const walletNetworkSelector = String.fromEnvironment(
  'LOTUS_NETWORK',
  defaultValue: 'testnet',
);

/// Canonical short Universal Link / App Link origin (`https://xpi.cash/{s,a,p}`).
const shortUniversalLinkOrigin = 'https://xpi.cash';

/// Canonical unified Lotus web wallet & bouncer origin.
const unifiedWalletOrigin = 'https://wallet.lotus.net';

/// Canonical unified Lotus Citizens & multi-device push origin.
const unifiedLotusOrigin = 'https://lotus.net';

/// Default ephemeral pairing bouncer URL (configurable by the user).
const defaultPairingBouncerUrl = String.fromEnvironment(
  'LOTUS_PAIRING_BOUNCER_URL',
  defaultValue: unifiedWalletOrigin,
);

/// Unified encrypted backup API origin (served by the unified Lotus Go backend).
const unifiedBackupOrigin = String.fromEnvironment(
  'LOTUS_BACKUP_ORIGIN',
  defaultValue: unifiedWalletOrigin,
);

/// Unified multi-device push API origin (VAPID, APNs, FCM, UnifiedPush).
const unifiedPushOrigin = String.fromEnvironment(
  'LOTUS_PUSH_ORIGIN',
  defaultValue: unifiedLotusOrigin,
);

/// Canonical HTTP endpoints for the unified Lotus Go backend
/// (encrypted backups, blind pairing bouncer, and multi-device push).
class UnifiedBackendEndpoints {
  static const String defaultOrigin = unifiedWalletOrigin;

  const UnifiedBackendEndpoints({
    this.walletOrigin = unifiedWalletOrigin,
    this.lotusOrigin = unifiedLotusOrigin,
    this.backupOrigin = unifiedBackupOrigin,
    this.pushOrigin = unifiedPushOrigin,
  });

  final String walletOrigin;
  final String lotusOrigin;
  final String backupOrigin;
  final String pushOrigin;

  static String _trimSlash(String origin) =>
      origin.endsWith('/') ? origin.substring(0, origin.length - 1) : origin;

  Uri backupProfilesUri() =>
      Uri.parse('${_trimSlash(backupOrigin)}/api/v1/backup-profiles');

  Uri backupsUri([String? profileId, String? walletId]) {
    final base = '${_trimSlash(backupOrigin)}/api/v1/backups';
    if (profileId != null && walletId != null) {
      return Uri.parse(
        '$base/${Uri.encodeComponent(profileId)}/${Uri.encodeComponent(walletId)}',
      );
    }
    return Uri.parse(base);
  }

  Uri pairingSessionUri(String sessionId) => Uri.parse(
    '${_trimSlash(walletOrigin)}/api/v1/pair/${Uri.encodeComponent(sessionId)}',
  );

  Uri pushVapidPublicKeyUri() =>
      Uri.parse('${_trimSlash(pushOrigin)}/api/v1/push/vapid-public-key');

  Uri pushSubscriptionsUri([String? deviceId]) {
    final base = '${_trimSlash(pushOrigin)}/api/v1/push/subscriptions';
    if (deviceId != null && deviceId.isNotEmpty) {
      return Uri.parse('$base/${Uri.encodeComponent(deviceId)}');
    }
    return Uri.parse(base);
  }

  Uri pushChallengeUri() =>
      Uri.parse('${_trimSlash(pushOrigin)}/api/v1/push/challenge');

  Uri payreqInboxUri([String? topicHash, String? id]) {
    final base = '${_trimSlash(lotusOrigin)}/api/v1/payreq/inbox';
    if (topicHash != null && topicHash.isNotEmpty) {
      if (id != null && id.isNotEmpty) {
        return Uri.parse(
          '$base/${Uri.encodeComponent(topicHash)}/${Uri.encodeComponent(id)}',
        );
      }
      return Uri.parse('$base/${Uri.encodeComponent(topicHash)}');
    }
    return Uri.parse(base);
  }

  /// Unified AVU / USD / XPI oracle rates endpoint (`GET /api/v1/oracle/rates`).
  Uri oracleRatesUri({int? atUnixSec}) {
    final uri = Uri.parse('${_trimSlash(walletOrigin)}/api/v1/oracle/rates');
    if (atUnixSec != null) {
      return uri.replace(queryParameters: {'at': atUnixSec.toString()});
    }
    return uri;
  }

  /// Blind two-layer encrypted claim envelope store (`POST/GET /api/v1/claims`).
  Uri claimsUri([String? id]) {
    final base = '${_trimSlash(walletOrigin)}/api/v1/claims';
    if (id != null && id.isNotEmpty) {
      return Uri.parse('$base/${Uri.encodeComponent(id)}');
    }
    return Uri.parse(base);
  }
}

const unifiedBackendEndpoints = UnifiedBackendEndpoints();

const v2Network = walletNetworkSelector == 'testnet'
    ? V2Network.testnet
    : V2Network.regtest;
const walletProfileId = walletNetworkSelector == 'testnet'
    ? publicTestnetProfileId
    : 'lotus-regtest';
const walletNetworkLabel = walletNetworkSelector == 'testnet'
    ? 'Lotus testnet · Test funds'
    : 'Lotus regtest · Test funds';

/// Reject an unexpected build selector before accessing any wallet storage.
void checkV2NetworkSelector(String selector) {
  if (selector != 'regtest' && selector != 'testnet') {
    throw UnsupportedError('No admitted native wallet profile for $selector');
  }
}

/// Public testnet uses the pinned wallet gateway. Regtest remains loopback-only.
/// Set LOTUS_REGTEST_BRANCH_GROUP for a regtest node serving the `branch` group.
ChronikV2Client? configuredChronik({
  V2Network network = v2Network,
  String url = const String.fromEnvironment('CHRONIK_URL'),
  String checkpoint = const String.fromEnvironment('LOTUS_REGTEST_BLOCK_ONE'),
  bool regtestUsesBranchGroup = const bool.fromEnvironment(
    'LOTUS_REGTEST_BRANCH_GROUP',
  ),
}) {
  if (network == V2Network.testnet) {
    if (url.isNotEmpty || checkpoint.isNotEmpty) {
      throw UnsupportedError('Public testnet uses the pinned wallet gateway');
    }
    return ChronikV2Client.publicTestnet();
  }
  if (network != V2Network.regtest || url.isEmpty || checkpoint.isEmpty) {
    return null;
  }
  try {
    return ChronikV2Client(
      url,
      regtestCheckpointRpc: checkpoint,
      branchSubscriptions: regtestUsesBranchGroup
          ? ChronikBranchSubscriptionType.branch
          : ChronikBranchSubscriptionType.commissioned,
    );
  } on ArgumentError {
    return null;
  } on FormatException {
    return null;
  }
}

/// Resolve the wallet's startup connection before opening its storage.
Future<ChronikV2Client?> openConfiguredChronik({
  V2Network network = v2Network,
  String url = const String.fromEnvironment('CHRONIK_URL'),
  String checkpoint = const String.fromEnvironment('LOTUS_REGTEST_BLOCK_ONE'),
  bool regtestUsesBranchGroup = const bool.fromEnvironment(
    'LOTUS_REGTEST_BRANCH_GROUP',
  ),
  String? resetProfile = const bool.hasEnvironment('LOTUS_REGTEST_PROFILE')
      ? const String.fromEnvironment('LOTUS_REGTEST_PROFILE')
      : null,
}) async {
  if (resetProfile == null) {
    return configuredChronik(
      network: network,
      url: url,
      checkpoint: checkpoint,
      regtestUsesBranchGroup: regtestUsesBranchGroup,
    );
  }
  if (network != V2Network.regtest) {
    throw UnsupportedError('The local reset profile requires Lotus regtest');
  }
  if (checkpoint.isNotEmpty) {
    throw const FormatException(
      'Use only the block-one pin in the reset profile',
    );
  }

  final candidate = jsonDecode(resetProfile);
  if (candidate case {
    'profile_pins': {
      'rpc_network': 'regtest',
      'native_address_hrp': final String hrp,
      'native_transaction_version': final int transactionVersion,
      'rpc_genesis_byte_order': final String order,
      'genesis_rpc_hex': final String rpcGenesis,
      'genesis_chronik_hex': final String genesis,
      'caip2': final String caip2,
      'signing_chain_id_hex': final String chainId,
      'chronik_index_profile_id': final String indexProfile,
    },
    'block_one': {
      'height': final int height,
      'block_id_hex': final String blockOne,
      'rpc_block_id_hex': final String rpcBlockOne,
    },
  }) {
    final hashOrder = switch (order) {
      'native' => LotusNodeHashOrder.digest,
      'reverse-native' => LotusNodeHashOrder.reverseDigest,
      _ => throw const FormatException('Unknown reset profile hash order'),
    };
    final hashFormat = RegExp(r'^[a-f0-9]{64}$');
    if (hrp != network.hrp ||
        transactionVersion != v2TxVersion ||
        height != 1 ||
        ![
          genesis,
          blockOne,
          chainId,
          indexProfile,
        ].every((hash) => hashFormat.hasMatch(hash) && hash != '0' * 64) ||
        rpcGenesis != hashOrder.formatDigest(HEX.decode(genesis)) ||
        rpcBlockOne != hashOrder.formatDigest(HEX.decode(blockOne)) ||
        genesis == blockOne ||
        caip2 != 'bip122:${rpcGenesis.substring(0, 32)}') {
      throw const FormatException('Inconsistent Lotus reset profile pins');
    }
    return ChronikV2Client.openPinnedRegtest(
      url,
      profile: ChronikRegtestProfile(
        wallet: LotusWalletProfile.explicit(
          network: network,
          chainId: HEX.decode(chainId),
          commitments: LotusCommitmentDomain.reset,
        ),
        genesis: genesis,
        indexProfile: indexProfile,
        blockOne: blockOne,
      ),
      nodeHashOrder: hashOrder,
      branchSubscriptions: ChronikBranchSubscriptionType.branch,
    );
  }
  throw const FormatException('Expected a Lotus regtest checkpoint capture');
}

const defaultNumberOfChildKeys = 10;

// UI constants
const stdElevation =
    0.0; // I like a flat look, the shadows were tacky to me  -aj
const stdPadding = EdgeInsets.all(12.0);

const copiedAd = SnackBar(
  content: Text('Copied address to Clipboard'),
  duration: Duration(seconds: 1),
);
