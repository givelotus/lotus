import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/chronik_v2.dart'
    show BroadcastConfirmationException, VerifiedChronikBroadcast;
import 'package:lotus_dart/relay_connect.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/wallet/recovery_material.dart';
import 'package:vase/wallet/wallet.dart';

/// Canonical root of `StandardTransferRules` (edition 2026.2, optimizer v1).
const String universalStandardTransferRulesRoot =
    '97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32';

/// Maximum number of explicit contract inputs in a single relayed `contractCall`.
const int maxRelayContractInputs = 16;

/// Net change for a single native token in a planned contract call.
class RelayTokenDelta {
  final String tokenId;
  final BigInt deltaAtoms;

  const RelayTokenDelta({required this.tokenId, required this.deltaAtoms});
}

/// Verified summary presented to the user before signing a relayed `contractCall`.
class RelayContractCallSummary {
  final String contractName;
  final String methodName;
  final String contractRoot;
  final List<String> branchRoots;
  final List<String> methods;
  final int contractInputCount;
  final int readCount;
  final String mode; // 'fund' | 'spend' | 'cofund'
  final BigInt feeAtoms;
  final BigInt maxFeeAtoms;
  final BigInt estimatedCu;
  final BigInt xpiDeltaAtoms;
  final BigInt contractSpendAtoms;
  final BigInt contractContinuationAtoms;
  final List<RelayTokenDelta> tokenDeltas;
  final Map<String, VerifiedTokenMetadata> tokenMetadataById;
  final String? actionTitle;
  final String? contractDetailLabel;
  final List<String> nftTokenIds;
  final List<ContractCallTerm> terms;
  final bool vmValidated;
  final OriginAttestation originAttestation;
  final String sasDisplay;
  final String displayName;
  final String? memo;

  const RelayContractCallSummary({
    required this.contractName,
    required this.methodName,
    required this.contractRoot,
    required this.branchRoots,
    required this.methods,
    required this.contractInputCount,
    required this.readCount,
    required this.mode,
    required this.feeAtoms,
    required this.maxFeeAtoms,
    required this.estimatedCu,
    required this.xpiDeltaAtoms,
    required this.contractSpendAtoms,
    required this.contractContinuationAtoms,
    required this.tokenDeltas,
    this.tokenMetadataById = const <String, VerifiedTokenMetadata>{},
    this.actionTitle,
    this.contractDetailLabel,
    this.nftTokenIds = const <String>[],
    this.terms = const <ContractCallTerm>[],
    required this.vmValidated,
    required this.originAttestation,
    required this.sasDisplay,
    required this.displayName,
    this.memo,
  });

  ContractCallActionSummary _derivedDisplay() {
    final isFunding =
        mode == 'fund' ||
        (contractInputCount == 0 &&
            contractContinuationAtoms > BigInt.zero &&
            xpiDeltaAtoms.isNegative);
    return deriveContractCallActionSummary(
      contractName: contractName,
      methodName: methodName,
      executedWitnesses: isFunding
          ? const <ExecutedContractWitnessDescriptor>[]
          : <ExecutedContractWitnessDescriptor>[
              ExecutedContractWitnessDescriptor(
                contract: contractName,
                methodName: methodName,
                root: contractRoot,
              ),
            ],
      mode: mode,
      xpiDeltaAtoms: xpiDeltaAtoms,
      feeAtoms: feeAtoms,
      contractContinuationAtoms: contractContinuationAtoms,
      tokenDeltas: [
        for (final d in tokenDeltas)
          (tokenId: d.tokenId, deltaAtoms: d.deltaAtoms),
      ],
      lockedInContractXpiAtoms: isFunding
          ? contractContinuationAtoms
          : BigInt.zero,
      tokenMetadataById: tokenMetadataById,
    );
  }

  /// Plain-English action headline derived from the checked transaction & contract.
  String get resolvedActionTitle {
    final explicit = actionTitle?.trim();
    if (explicit != null && explicit.isNotEmpty) return explicit;
    return _derivedDisplay().actionTitle;
  }

  /// Truthful contract label shown strictly inside the collapsed Details section.
  String get resolvedContractDetailLabel {
    final explicit = contractDetailLabel?.trim();
    if (explicit != null && explicit.isNotEmpty) return explicit;
    return _derivedDisplay().contractDetailLabel;
  }

  /// Net XPI outflow from the wallet (positive when the wallet spends XPI,
  /// zero when the wallet receives or breaks even).
  BigInt get netXpiOutflowAtoms =>
      xpiDeltaAtoms.isNegative ? -xpiDeltaAtoms : BigInt.zero;

  /// Net token outflows from the wallet keyed by lowercased tokenId hex.
  Map<String, BigInt> get netTokenOutflows => <String, BigInt>{
    for (final delta in tokenDeltas)
      if (delta.deltaAtoms.isNegative)
        delta.tokenId.toLowerCase(): -delta.deltaAtoms,
  };
}

/// Interactive approval callback invoked when a relayed `contractCall` is not
/// covered by an active scoped session allowance.
typedef RelayContractCallApprover =
    Future<bool> Function(
      ActiveRelaySession session,
      RelayContractCallSummary summary,
    );

/// Fetches a UTXO output directly from Vase's own node/Chronik connection.
typedef RelayCoinResolver =
    Future<V2Output?> Function(Uint8List txid, int outIdx);

/// Fetches verified on-chain token metadata from Vase's own node/Chronik connection.
typedef RelayTokenMetadataResolver =
    Future<VerifiedTokenMetadata?> Function(String tokenIdHex);

/// Broadcasts a finalized raw transaction and verifies its TxID.
typedef RelayRawBroadcaster =
    Future<Uint8List> Function(Uint8List wire, Uint8List expectedTxid);

/// Executes incoming `lotus-relay/v1` JSON-RPC requests (`wallet_fulfillIntent`
/// for `contractCall` and `wallet_authenticate`) against the active Vase
/// [Wallet].
///
/// Security invariants:
/// - Authenticates every `lotus/contract-artifact/2` artifact (top-level and
///   per-input witness) including policy root, leaf hashes, and MAST proofs.
/// - Fetches EVERY contract input coin from Vase's own node/Chronik connection
///   and ignores any `coin` object supplied by the remote dapp.
/// - Validates every spent branch with `staticInvocationCu` + fee policy checks
///   and computes net asset changes and what others get, and checks the optional
///   `tradePreview`, BEFORE showing the approval sheet or signing. A call that the
///   session allowance does not cover goes to the approval sheet.
/// - Enforces strict per-origin SLIP-13 identity-key signing isolation: only
///   a verified (`DomainAttestedOrigin` / `BrowserAttestedOrigin`) session may
///   sign with its own `deriveSlip13AuthKey(seed, origin, 0)` key, never with
///   another origin's key and never for an `UnverifiedRelayedOrigin`.
/// - Returns `METHOD_NOT_SUPPORTED` (`-32601`) for genuinely unsupported methods
///   or intent kinds.
class RelayContractCallExecutor {
  RelayContractCallExecutor({
    required this.getWallet,
    this.approveContractCall,
    this.resolveInputCoin,
    this.resolveTokenMetadata,
    this.broadcastRaw,
    this.feePolicy,
    this.seedBytesProvider,
    this.allowLocalhost = false,
  });

  final Wallet? Function() getWallet;
  final RelayContractCallApprover? approveContractCall;
  final RelayCoinResolver? resolveInputCoin;
  final RelayTokenMetadataResolver? resolveTokenMetadata;
  final RelayRawBroadcaster? broadcastRaw;
  final FeePolicy? feePolicy;
  final Uint8List? Function()? seedBytesProvider;
  final bool allowLocalhost;

  Future<RelayRpcExecutionResult> execute(
    ActiveRelaySession session,
    Map<String, Object?> request, {
    required bool autoApproved,
  }) async {
    final method = (request['method'] as String? ?? '').trim();
    switch (method) {
      case 'wallet_authenticate':
        return _executeAuthenticate(session, request);
      case 'wallet_fulfillIntent':
        return _executeFulfillIntent(
          session,
          request,
          autoApproved: autoApproved,
        );
      default:
        return RelayRpcExecutionResult.error(
          errorCode: -32601,
          errorMessage: 'Method "$method" is not supported.',
          errorDataCode: 'METHOD_NOT_SUPPORTED',
        );
    }
  }

  String? _verifiedOriginFor(ActiveRelaySession session) {
    final raw = switch (session.originAttestation) {
      DomainAttestedOrigin(:final origin) => origin,
      BrowserAttestedOrigin(:final origin) => origin,
      UnverifiedRelayedOrigin() => null,
    };
    if (raw == null || raw.trim().isEmpty) return null;
    try {
      return normalizeAuthOrigin(raw.trim(), allowLoopbackHttp: allowLocalhost);
    } on BrowserConnectAuthException {
      return null;
    }
  }

  Uint8List? _resolveSeedBytes(Wallet wallet) {
    final custom = seedBytesProvider?.call();
    if (custom != null) return Uint8List.fromList(custom);
    final seed = wallet.keys.seed;
    if (seed == null || seed.isEmpty) return null;
    return walletSeedBytes(seed, wallet.keys.password ?? '');
  }

  Future<RelayRpcExecutionResult> _executeAuthenticate(
    ActiveRelaySession session,
    Map<String, Object?> request,
  ) async {
    final wallet = getWallet();
    if (wallet == null) {
      return const RelayRpcExecutionResult.error(
        errorCode: -32001,
        errorMessage: 'Wallet is not initialized.',
        errorDataCode: 'WALLET_UNAVAILABLE',
      );
    }

    final verifiedOrigin = _verifiedOriginFor(session);
    if (verifiedOrigin == null) {
      return const RelayRpcExecutionResult.error(
        errorCode: -32003,
        errorMessage:
            'Authentication requires a verified HTTPS origin attestation.',
        errorDataCode: 'ORIGIN_MISMATCH',
      );
    }

    final params = _extractParams(request);
    final seedBytes = _resolveSeedBytes(wallet);
    if (seedBytes == null) {
      return const RelayRpcExecutionResult.error(
        errorCode: -32001,
        errorMessage: 'Wallet seed material is unavailable.',
        errorDataCode: 'WALLET_UNAVAILABLE',
      );
    }

    try {
      final nonce = (params['nonce'] as String? ?? '').trim();
      final issuedAt = (params['issuedAt'] as String? ?? '').trim();
      final expiresAt = (params['expiresAt'] as String? ?? '').trim();
      final action =
          WalletAuthenticateAction.tryParse(params['action'] ?? 'login') ??
          WalletAuthenticateAction.login;
      final response = signAuthChallenge(
        seed: seedBytes,
        origin: verifiedOrigin,
        nonce: nonce,
        issuedAt: issuedAt,
        expiresAt: expiresAt,
        action: action,
        allowLoopbackHttp: allowLocalhost,
      );
      await wallet.watchSite(verifiedOrigin);
      return RelayRpcExecutionResult.ok(response.toJson());
    } on BrowserConnectAuthException catch (e) {
      return RelayRpcExecutionResult.error(
        errorCode: -32602,
        errorMessage: e.message,
        errorDataCode: e.code.wireCode.toUpperCase(),
      );
    } catch (e) {
      return RelayRpcExecutionResult.error(
        errorCode: -32602,
        errorMessage: 'Invalid authentication request: $e',
        errorDataCode: 'INVALID_REQUEST',
      );
    } finally {
      seedBytes.fillRange(0, seedBytes.length, 0);
    }
  }

  Future<RelayRpcExecutionResult> _executeFulfillIntent(
    ActiveRelaySession session,
    Map<String, Object?> request, {
    required bool autoApproved,
  }) async {
    final wallet = getWallet();
    if (wallet == null) {
      return const RelayRpcExecutionResult.error(
        errorCode: -32001,
        errorMessage: 'Wallet is not initialized.',
        errorDataCode: 'WALLET_UNAVAILABLE',
      );
    }

    final params = _extractParams(request);
    final rawIntent = params['intent'];
    if (rawIntent is! Map) {
      return const RelayRpcExecutionResult.error(
        errorCode: -32602,
        errorMessage: 'Missing intent payload in wallet_fulfillIntent request.',
        errorDataCode: 'INVALID_REQUEST',
      );
    }
    final intent = _stringKeyMap(rawIntent);
    final kind = (intent['kind'] as String? ?? '').trim();
    if (kind != 'contractCall') {
      return RelayRpcExecutionResult.error(
        errorCode: -32601,
        errorMessage: 'Unsupported intent kind: "$kind".',
        errorDataCode: 'METHOD_NOT_SUPPORTED',
      );
    }

    final broadcast = params['broadcast'] is bool
        ? params['broadcast']! as bool
        : true;
    final caip2 = (params['caip2'] as String?)?.trim();
    if (caip2 != null && caip2.isNotEmpty) {
      final expectedCaip2 = constants.walletProfileId(wallet.network);
      if (caip2 != expectedCaip2) {
        return RelayRpcExecutionResult.error(
          errorCode: -32602,
          errorMessage:
              'Unsupported network $caip2; active wallet network is $expectedCaip2.',
          errorDataCode: 'UNSUPPORTED_CHAIN',
        );
      }
    }

    // Derive per-origin SLIP-13 identity key ONLY for verified origins.
    final verifiedOrigin = _verifiedOriginFor(session);
    Slip13AuthKey? originIdentity;
    V2KeyPair? originIdentityKeyPair;
    final originIdentityRoots = <String>{};
    if (verifiedOrigin != null) {
      await wallet.watchSite(verifiedOrigin);
      final seedBytes = _resolveSeedBytes(wallet);
      if (seedBytes != null) {
        try {
          originIdentity = deriveSlip13AuthKey(
            seedBytes,
            verifiedOrigin,
            index: 0,
            allowLoopbackHttp: allowLocalhost,
          );
          originIdentityKeyPair = V2KeyPair.fromSecret(originIdentity.secret);
          final holderLeaf = branchLeaf(
            lotusHolderWalletProgram(originIdentity.pubkeyBytes),
            commitments: wallet.keys.commitments,
          );
          originIdentityRoots.add(HEX.encode(holderLeaf));
          originIdentityRoots.add(
            HEX.encode(
              originIdentityKeyPair.branchRootFor(wallet.keys.commitments),
            ),
          );
        } finally {
          seedBytes.fillRange(0, seedBytes.length, 0);
        }
      }
    }

    try {
      return await _fulfillContractCall(
        session: session,
        wallet: wallet,
        intent: intent,
        caip2: caip2 ?? constants.walletProfileId(wallet.network),
        broadcast: broadcast,
        autoApproved: autoApproved,
        originIdentityKeyPair: originIdentityKeyPair,
        originIdentityPubHex: originIdentity?.pubkeyHex,
        originIdentityRoots: originIdentityRoots,
      );
    } on _ContractCallRejection catch (e) {
      return RelayRpcExecutionResult.error(
        errorCode: e.errorCode,
        errorMessage: e.message,
        errorDataCode: e.dataCode,
      );
    } on UnsupportedSignatureSchemeException catch (e) {
      return RelayRpcExecutionResult.error(
        errorCode: -32602,
        errorMessage: e.toString(),
        errorDataCode: 'INVALID_REQUEST',
      );
    } on FormatException catch (e) {
      return RelayRpcExecutionResult.error(
        errorCode: -32602,
        errorMessage: e.message,
        errorDataCode: 'INVALID_REQUEST',
      );
    } on ArgumentError catch (e) {
      return RelayRpcExecutionResult.error(
        errorCode: -32602,
        errorMessage: '${e.message ?? e}',
        errorDataCode: 'INVALID_REQUEST',
      );
    } on StateError catch (e) {
      return RelayRpcExecutionResult.error(
        errorCode: -32602,
        errorMessage: e.message,
        errorDataCode: 'INVALID_REQUEST',
      );
    } finally {
      originIdentity?.dispose();
    }
  }

  Future<RelayRpcExecutionResult> _fulfillContractCall({
    required ActiveRelaySession session,
    required Wallet wallet,
    required Map<String, Object?> intent,
    required String caip2,
    required bool broadcast,
    required bool autoApproved,
    required V2KeyPair? originIdentityKeyPair,
    required String? originIdentityPubHex,
    required Set<String> originIdentityRoots,
  }) async {
    // 1. Authenticate top-level artifact and method.
    final rawTopArtifact = intent['artifact'];
    if (rawTopArtifact is! Map) {
      throw const _ContractCallRejection(
        'Missing or invalid contract artifact.',
      );
    }
    final topArtifact = LotusContractArtifact.fromJson(
      _stringKeyMap(rawTopArtifact),
    );
    final topMethodName = (intent['method'] as String? ?? '').trim();
    if (topMethodName.isEmpty) {
      throw const _ContractCallRejection('Missing contract method name.');
    }
    final topMethod = topArtifact.method(topMethodName);
    if (topArtifact.isToken || topMethod.isMint) {
      throw const _ContractCallRejection(
        'Mint artifacts cannot be invoked as spend contract calls.',
      );
    }

    final contractRoot = topArtifact.rootHex;
    final rawContractInputs = intent['contractInputs'];
    final contractInputsList = rawContractInputs == null
        ? const <Object?>[]
        : (rawContractInputs is List
              ? rawContractInputs
              : throw const _ContractCallRejection(
                  'contractInputs must be a list.',
                ));
    if (contractInputsList.length > maxRelayContractInputs) {
      throw const _ContractCallRejection(
        'Contract call exceeds maximum of $maxRelayContractInputs contractInputs.',
      );
    }

    // 2. Parse optional read-only inputs.
    final reads = _parseReadInputs(intent['reads']);
    if (contractInputsList.isEmpty && reads.isNotEmpty) {
      throw const _ContractCallRejection(
        'Read-only inputs require spending a contract input.',
      );
    }
    if (contractInputsList.length + reads.length > maxV2Inputs) {
      throw const _ContractCallRejection(
        'Total inputs plus read inputs exceeds transaction input limit.',
      );
    }

    // 3. Resolve coin fetcher (always from Vase's own node/Chronik connection).
    final coinResolver = resolveInputCoin ?? _chronikCoinResolver(wallet);
    if (coinResolver == null) {
      throw const _ContractCallRejection(
        'Active wallet cannot fetch input coins from its own node connection.',
      );
    }

    final lock = _parseOptionalBigInt(intent['lock']);
    final maxFeeOverride = _parseOptionalBigInt(intent['maxFeeAtoms']);
    final memo = intent['memo'] is String
        ? singleLineSiteText(intent['memo']! as String)
        : null;

    // 4. Compute wallet-owned roots (HD keys — both standard branchRoot and
    //    HolderWallet<pubkey> — plus ONLY this verified session origin's
    //    SLIP-13 identity roots) and validate every contract input & witness.
    final walletOwnedRoots = <String>{
      for (final r in originIdentityRoots) r.toLowerCase(),
    };
    final walletOwnedPubKeys = <String>{
      if (originIdentityPubHex != null) originIdentityPubHex.toLowerCase(),
    };
    for (final k in wallet.keys.keys) {
      walletOwnedRoots.add(k.branchRootHex.toLowerCase());
      walletOwnedRoots.add(
        HEX
            .encode(
              branchLeaf(
                lotusHolderWalletProgram(k.key.xOnlyPublicKey),
                commitments: wallet.keys.commitments,
              ),
            )
            .toLowerCase(),
      );
      walletOwnedPubKeys.add(HEX.encode(k.key.xOnlyPublicKey).toLowerCase());
    }
    bool ownsRoot(String rootHex) =>
        walletOwnedRoots.contains(rootHex.toLowerCase());
    bool ownsPubKey(String pubkeyHex) =>
        walletOwnedPubKeys.contains(pubkeyHex.toLowerCase());

    final preparedSpendInputs = <ContractSpendInput>[];
    final contractCoins = <V2Output>[];
    final seenOutpoints = <String>{};
    final allMethodNames = <String>{};
    final tokenRulesByTokenId = <String, String>{};
    // Other rules that a coin of the user carries, whether or not they are the
    // token's.
    final listedTokenRules = <String, String>{};

    for (var i = 0; i < contractInputsList.length; i++) {
      final rawEntry = contractInputsList[i];
      if (rawEntry is! Map) {
        throw _ContractCallRejection('Invalid contractInputs[$i] object.');
      }
      final entry = _stringKeyMap(rawEntry);
      final prevTxid = _decodeRpcTxid(
        entry['prevTxid'],
        'contractInputs[$i].prevTxid',
      );
      final prevIndex = _parseUint32(
        entry['prevIndex'],
        'contractInputs[$i].prevIndex',
      );
      final sequence = entry['sequence'] == null
          ? sequenceFinal
          : _parseUint32(entry['sequence'], 'contractInputs[$i].sequence');
      if (sequence != sequenceFinal && (sequence & ~0x40ffff) != 0) {
        throw _ContractCallRejection(
          'Invalid P01 sequence bits at contractInputs[$i].',
        );
      }

      final outpointKey = '${HEX.encode(prevTxid)}:$prevIndex';
      final displayOutpoint = '${wireTxidBytesToRpcHex(prevTxid)}:$prevIndex';
      if (!seenOutpoints.add(outpointKey)) {
        throw _ContractCallRejection(
          'Duplicate input outpoint $displayOutpoint.',
        );
      }

      // Fetch coin from Vase's own node/Chronik; NEVER trust entry['coin'].
      final resolvedCoin = await coinResolver(prevTxid, prevIndex);
      if (resolvedCoin == null) {
        throw _ContractCallRejection(
          'Contract input $displayOutpoint was not found on chain.',
        );
      }
      if (resolvedCoin.isBurn) {
        throw _ContractCallRejection(
          'Burn output at contractInputs[$i] cannot be spent.',
        );
      }

      final rawSpend = entry['spend'];
      final List<int> selectedPath;
      final List<LotusWitnessSpec> witnessSpecs;

      if (rawSpend != null) {
        if (rawSpend is! Map) {
          throw _ContractCallRejection(
            'contractInputs[$i].spend must be an object.',
          );
        }
        final spend = _stringKeyMap(rawSpend);
        final rawPath = spend['path'];
        final rawWitnesses = spend['witnesses'];
        if (rawPath is! List ||
            rawPath.isEmpty ||
            rawWitnesses is! List ||
            rawWitnesses.length != rawPath.length) {
          throw _ContractCallRejection(
            'contractInputs[$i].spend must provide matching non-empty path and witnesses.',
          );
        }
        selectedPath = [
          for (final idx in rawPath)
            idx is int
                ? idx
                : throw _ContractCallRejection(
                    'Invalid branch index in contractInputs[$i].spend.path.',
                  ),
        ];
        witnessSpecs = <LotusWitnessSpec>[];
        for (var j = 0; j < rawWitnesses.length; j++) {
          final wRaw = rawWitnesses[j];
          if (wRaw is! Map) {
            throw _ContractCallRejection(
              'Invalid witness at contractInputs[$i].spend.witnesses[$j].',
            );
          }
          final wMap = _stringKeyMap(wRaw);
          final wSpec = _buildContractWitnessSpec(
            wMap,
            label: 'contractInputs[$i].spend.witnesses[$j]',
            originIdentityPubHex: originIdentityPubHex,
          );
          allMethodNames.add(wSpec.methodName);
          witnessSpecs.add(wSpec);
        }
      } else {
        final topArgs = intent['args'] is Map
            ? _stringKeyMap(intent['args']! as Map)
            : const <String, Object?>{};
        final wSpec = _buildContractWitnessSpec(
          <String, Object?>{
            'artifact': rawTopArtifact,
            'method': topMethodName,
            'args': topArgs,
          },
          label: 'contractInputs[$i]',
          originIdentityPubHex: originIdentityPubHex,
          preparsedArtifact: topArtifact,
        );
        allMethodNames.add(wSpec.methodName);
        witnessSpecs = <LotusWitnessSpec>[wSpec];

        // Locate single-branch path matching topArtifact.root.
        final branchIdx = resolvedCoin.branches.indexWhere(
          (b) => HEX.encode(b) == topArtifact.rootHex,
        );
        if (branchIdx < 0) {
          throw _ContractCallRejection(
            'Resolved coin policy mismatch at contractInputs[$i]: '
            'contract root not in coin branches.',
          );
        }
        selectedPath = <int>[branchIdx];
      }

      // Match selectedPath against coin.paths.
      final pathIndex = resolvedCoin.paths.indexWhere(
        (p) =>
            p.length == selectedPath.length &&
            List.generate(
              p.length,
              (k) => p[k] == selectedPath[k],
            ).every((eq) => eq),
      );
      if (pathIndex < 0) {
        throw _ContractCallRejection(
          'Resolved coin policy mismatch at contractInputs[$i]: '
          'spend path $selectedPath is not present on the chain coin.',
        );
      }

      final inferredTokenRules = inferTokenTransferRulesRoot(
        hasToken: resolvedCoin.hasToken,
        value: resolvedCoin.value,
        branches: [for (final b in resolvedCoin.branches) HEX.encode(b)],
        paths: resolvedCoin.paths,
        ownsRoot: ownsRoot,
        universalStandardTransferRulesRootHex:
            universalStandardTransferRulesRootHex,
      );
      if (inferredTokenRules != null) {
        final tid = HEX.encode(resolvedCoin.tokenId!).toLowerCase();
        (inferredTokenRules == universalStandardTransferRulesRootHex
                ? tokenRulesByTokenId
                : listedTokenRules)[tid] =
            inferredTokenRules;
      }

      preparedSpendInputs.add(
        ContractSpendInput(
          prevTxid: prevTxid,
          prevIndex: prevIndex,
          sequence: sequence,
          coin: resolvedCoin,
          pathIndex: pathIndex,
          witnesses: witnessSpecs,
        ),
      );
      contractCoins.add(resolvedCoin);
    }

    for (final MapEntry(key: tid, value: rules) in listedTokenRules.entries) {
      if (!tokenRulesByTokenId.containsKey(tid) &&
          await _demandsTokenRules(
            wallet,
            tid,
            rules,
            preparedSpendInputs,
            ownsRoot,
          )) {
        tokenRulesByTokenId[tid] = rules;
      }
    }

    // Build spentContractRoots ONLY from branches whose code actually executes
    // on each chain-verified spent input's chosen spendPath (excluding
    // transfer-rules and wallet-owned roots).
    final spentRootExclusions = <String>{
      universalStandardTransferRulesRootHex,
      ...walletOwnedRoots,
      ...tokenRulesByTokenId.values,
    };
    final allSpentContractRoots = collectExecutedSpentContractRoots([
      for (final pi in preparedSpendInputs)
        ExecutedContractSpendInput(
          branches: [for (final b in pi.coin.branches) HEX.encode(b)],
          spendPath: pi.coin.paths[pi.pathIndex],
        ),
    ], excludedRoots: spentRootExclusions);
    if (allMethodNames.isEmpty) {
      allMethodNames.add(topMethodName);
    }

    for (var i = 0; i < reads.length; i++) {
      final key = '${HEX.encode(reads[i].txid)}:${reads[i].index}';
      if (!seenOutpoints.add(key)) {
        throw _ContractCallRejection(
          'Duplicate input outpoint $key in reads[$i].',
        );
      }
    }

    // 5. Resolve requested outputs (applying token-output rule for recipient token outputs).
    final rawOutputs = intent['outputs'];
    if (rawOutputs is! List || rawOutputs.isEmpty) {
      throw const _ContractCallRejection(
        'Contract call must specify at least one output.',
      );
    }
    final requestedOutputs = <V2Output>[
      for (var i = 0; i < rawOutputs.length; i++)
        _resolveOutputSpec(
          rawOutputs[i],
          index: i,
          caip2: caip2,
          tokenRulesByTokenId: tokenRulesByTokenId,
        ),
    ];

    // 6. Compute native & token balances and plan optional wallet XPI co-funding.
    var contractInNative = BigInt.zero;
    for (final c in contractCoins) {
      if (!c.hasToken) contractInNative += c.value;
    }
    var requestedOutNative = BigInt.zero;
    for (final o in requestedOutputs) {
      if (!o.hasToken) requestedOutNative += o.value;
    }

    final resolvedFeePolicy = await _resolveFeePolicy(wallet);
    final selectedWalletCoins = <V2SpendableCoin>[];
    final allOutputs = <V2Output>[...requestedOutputs];
    final allInputs = <LotusTxInputSpec>[...preparedSpendInputs];

    LotusContractCallPlan plan;
    FeeRequirement feeReq;
    BigInt feeAtoms;
    String mode;

    final nativeSurplus = contractInNative - requestedOutNative;
    if (nativeSurplus > BigInt.zero) {
      // Try pure contract spend first (no wallet funding inputs needed).
      final candidatePlan = wallet.prepareContractCall(
        inputs: allInputs,
        reads: reads,
        outputs: allOutputs,
        lock: lock,
      );
      final candidateFee = wallet.estimateContractCallFee(
        candidatePlan,
        feePolicy: resolvedFeePolicy,
      );
      if (nativeSurplus >= candidateFee.requiredFeeAtoms) {
        plan = candidatePlan;
        feeReq = candidateFee;
        feeAtoms = nativeSurplus;
        mode = 'spend';
      } else {
        final coFunded = _planNativeCoFunding(
          wallet: wallet,
          contractInputs: preparedSpendInputs,
          reads: reads,
          requestedOutputs: requestedOutputs,
          lock: lock,
          feePolicy: resolvedFeePolicy,
          excludedOutpoints: seenOutpoints,
          contractInNative: contractInNative,
          requestedOutNative: requestedOutNative,
          ownsRoot: ownsRoot,
        );
        plan = coFunded.plan;
        feeReq = coFunded.feeReq;
        feeAtoms = coFunded.feeAtoms;
        selectedWalletCoins.addAll(coFunded.selectedCoins);
        allOutputs
          ..clear()
          ..addAll(coFunded.allOutputs);
        mode = 'cofund';
      }
    } else {
      final coFunded = _planNativeCoFunding(
        wallet: wallet,
        contractInputs: preparedSpendInputs,
        reads: reads,
        requestedOutputs: requestedOutputs,
        lock: lock,
        feePolicy: resolvedFeePolicy,
        excludedOutpoints: seenOutpoints,
        contractInNative: contractInNative,
        requestedOutNative: requestedOutNative,
        ownsRoot: ownsRoot,
      );
      plan = coFunded.plan;
      feeReq = coFunded.feeReq;
      feeAtoms = coFunded.feeAtoms;
      selectedWalletCoins.addAll(coFunded.selectedCoins);
      allOutputs
        ..clear()
        ..addAll(coFunded.allOutputs);
      mode = 'cofund';
    }

    // 7. Enforce maxFeeAtoms bound.
    final maxFeeAtoms = maxFeeOverride ?? feeAtoms;
    if (maxFeeOverride != null && feeAtoms > maxFeeOverride) {
      throw _ContractCallRejection(
        'Contract call fee ($feeAtoms atoms) exceeds maxFeeAtoms ($maxFeeOverride atoms).',
      );
    }

    // 8. Compute exact net XPI & token changes.
    final accounting = _computeAccounting(
      preparedSpendInputs: preparedSpendInputs,
      walletCoins: selectedWalletCoins,
      allOutputs: allOutputs,
      spentContractRoots: allSpentContractRoots,
      walletOwnedRoots: walletOwnedRoots,
      tokenRulesByTokenId: tokenRulesByTokenId,
      listedTokenRules: listedTokenRules,
      ownsRoot: ownsRoot,
    );

    // 9. Check the optional tradePreview BEFORE approval.
    _assertTradePreviewMatchesBuiltTx(
      rawTradePreview: intent['tradePreview'],
      caip2: caip2,
      xpiDeltaAtoms: accounting.xpiDeltaAtoms,
      feeAtoms: feeAtoms,
      tokenDeltaMap: accounting.tokenDeltaMap,
    );

    final verifiedSpentTokenRules = <String>{
      universalStandardTransferRulesRootHex,
      for (final r in tokenRulesByTokenId.values) r.toLowerCase(),
    };
    final executedWitnesses = <ExecutedContractWitnessDescriptor>[];
    for (var piIdx = 0; piIdx < preparedSpendInputs.length; piIdx++) {
      final pi = preparedSpendInputs[piIdx];
      for (final w in pi.witnesses) {
        if (w is! ContractWitnessSpec) continue;
        final wRoot = w.artifact.rootHex.toLowerCase();
        if ((pi.coin.hasToken && verifiedSpentTokenRules.contains(wRoot)) ||
            ownsRoot(wRoot)) {
          continue;
        }
        executedWitnesses.add(
          ExecutedContractWitnessDescriptor(
            contract: w.artifact.contract,
            methodName: w.methodName,
            root: wRoot,
            methods: [for (final m in w.artifact.methods) m.name],
            methodScripts: <String, String>{
              for (final m in w.artifact.methods)
                m.name: HEX.encode(m.script).toLowerCase(),
            },
            bindings: <String, Object?>{
              for (final b in w.artifact.bindings) b.name: b.value,
            },
            args: _serializeWitnessArgs(w),
            inputIndex: piIdx,
            prevTxid: HEX.encode(pi.prevTxid).toLowerCase(),
            prevIndex: pi.prevIndex,
            coinTokenId: pi.coin.hasToken && pi.coin.tokenId != null
                ? HEX.encode(pi.coin.tokenId!).toLowerCase()
                : null,
            coinValue: pi.coin.value,
            coinStateRoot: pi.coin.hasState && pi.coin.stateRoot != null
                ? HEX.encode(pi.coin.stateRoot!).toLowerCase()
                : null,
            coinBranches: [for (final b in pi.coin.branches) HEX.encode(b)],
            hasWalletFilledSig: w.args.values.any(
              (v) => v is LotusSignatureSlot,
            ),
          ),
        );
      }
    }

    final fundFlow = _collectContractFundingFlow(
      allOutputs: allOutputs,
      contractRoot: contractRoot,
      ownsRoot: ownsRoot,
      tokenRulesByTokenId: tokenRulesByTokenId,
    );
    final txOutputSummaries = _toOutputSummaries(allOutputs);
    final effectiveThirdParty = _effectiveThirdPartyOutputs(
      accounting: accounting,
      feeAtoms: feeAtoms,
    );
    final toOthersXpi = executedWitnesses.isEmpty
        ? fundFlow.thirdPartyNative
        : effectiveThirdParty.shownNativeOut;
    final toOthersTokens = executedWitnesses.isEmpty
        ? fundFlow.thirdPartyTokens
        : [
            for (final e in effectiveThirdParty.shownTokenOut.entries)
              (tokenId: e.key.toLowerCase(), value: e.value),
          ];
    final summaryContractContinuationAtoms = executedWitnesses.isEmpty
        ? fundFlow.lockedXpi
        : accounting.contractContinuationAtoms;
    final referencedTokenIds = _collectReferencedTokenIds(
      topArtifact: topArtifact,
      preparedSpendInputs: preparedSpendInputs,
      allOutputs: allOutputs,
      tokenDeltas: accounting.tokenDeltas,
    );
    final tokenMetadataById = await _resolveVerifiedTokenMetadataMap(
      intent: intent,
      wallet: wallet,
      tokenIds: referencedTokenIds,
    );
    final topArtifactDescriptor = ContractArtifactDescriptor(
      contract: topArtifact.contract,
      root: contractRoot.toLowerCase(),
      methods: [for (final m in topArtifact.methods) m.name],
      methodScripts: <String, String>{
        for (final m in topArtifact.methods)
          m.name: HEX.encode(m.script).toLowerCase(),
      },
      bindings: <String, Object?>{
        for (final b in topArtifact.bindings) b.name: b.value,
      },
    );
    final effectiveMode = executedWitnesses.isEmpty ? 'fund' : mode;
    final actionSummary = deriveContractCallActionSummary(
      contractName: topArtifact.contract,
      methodName: topMethodName,
      contractRoot: contractRoot.toLowerCase(),
      artifact: topArtifactDescriptor,
      executedWitnesses: executedWitnesses,
      mode: effectiveMode,
      xpiDeltaAtoms: accounting.xpiDeltaAtoms,
      feeAtoms: feeAtoms,
      contractContinuationAtoms: summaryContractContinuationAtoms,
      tokenDeltas: [
        for (final d in accounting.tokenDeltas)
          (tokenId: d.tokenId, deltaAtoms: d.deltaAtoms),
      ],
      lockedInContractXpiAtoms: fundFlow.lockedXpi,
      lockedInContractTokens: fundFlow.lockedTokens,
      txOutputs: txOutputSummaries,
      lockedOutputs: fundFlow.lockedOutputs,
      ownsRoot: ownsRoot,
      ownsPubKey: ownsPubKey,
      thirdPartyNativeOutAtoms: toOthersXpi,
      thirdPartyTokenOutCount: toOthersTokens.length,
      tokenMetadataById: tokenMetadataById,
    );

    final summary = RelayContractCallSummary(
      contractName: topArtifact.contract,
      methodName: topMethodName,
      contractRoot: contractRoot,
      branchRoots: List<String>.unmodifiable(allSpentContractRoots),
      methods: List<String>.unmodifiable(allMethodNames),
      contractInputCount: preparedSpendInputs.length,
      readCount: reads.length,
      mode: effectiveMode,
      feeAtoms: feeAtoms,
      maxFeeAtoms: maxFeeAtoms,
      estimatedCu: feeReq.transactionCostCu,
      xpiDeltaAtoms: accounting.xpiDeltaAtoms,
      contractSpendAtoms: accounting.contractSpendAtoms,
      contractContinuationAtoms: summaryContractContinuationAtoms,
      tokenDeltas: accounting.tokenDeltas,
      tokenMetadataById: Map<String, VerifiedTokenMetadata>.unmodifiable(
        tokenMetadataById,
      ),
      actionTitle: actionSummary.actionTitle,
      contractDetailLabel: actionSummary.contractDetailLabel,
      nftTokenIds: actionSummary.nftTokenIds,
      terms: deriveContractCallTerms(
        contractRoot: contractRoot.toLowerCase(),
        artifact: topArtifactDescriptor,
        executedWitnesses: executedWitnesses,
        tokenDeltas: [
          for (final d in accounting.tokenDeltas)
            (tokenId: d.tokenId, deltaAtoms: d.deltaAtoms),
        ],
        lockedInContractXpiAtoms: fundFlow.lockedXpi,
        lockedInContractTokens: fundFlow.lockedTokens,
        txOutputs: txOutputSummaries,
        tokensIn: [
          for (final coin in [
            for (final pi in preparedSpendInputs) pi.coin,
            for (final c in selectedWalletCoins) c.output,
          ])
            (
              tokenId: coin.hasToken ? HEX.encode(coin.tokenId!) : null,
              value: coin.value,
            ),
        ],
        ownsRoot: ownsRoot,
        ownsPubKey: ownsPubKey,
        thirdPartyNativeOutAtoms: toOthersXpi,
        thirdPartyTokensOut: toOthersTokens,
        xpiDeltaAtoms: accounting.xpiDeltaAtoms,
        feeAtoms: feeAtoms,
        tokenMetadataById: tokenMetadataById,
        actionTitle: actionSummary.actionTitle,
      ),
      // Mobile Vase does not execute a local script VM; report honestly so the
      // approval sheet never displays a false "verified on device" badge.
      vmValidated: false,
      originAttestation: session.originAttestation,
      sasDisplay: session.sasDisplay,
      displayName: session.displayName,
      memo: (memo != null && memo.isNotEmpty) ? memo : null,
    );

    // 10. Ask the user, unless the session allowance covers what leaves and what others get.
    final actualOutflow =
        effectiveThirdParty.effectiveNativeOut > summary.netXpiOutflowAtoms
        ? effectiveThirdParty.effectiveNativeOut
        : summary.netXpiOutflowAtoms;
    final actualTokenOutflows = <String, BigInt>{...summary.netTokenOutflows};
    for (final entry in effectiveThirdParty.effectiveTokenOut.entries) {
      final tid = entry.key.toLowerCase();
      final existing = actualTokenOutflows[tid] ?? BigInt.zero;
      if (entry.value > existing) {
        actualTokenOutflows[tid] = entry.value;
      }
    }
    final coveredByAllowance =
        autoApproved &&
        (session.allowance
                ?.check(
                  requestSessionId: session.sessionTopic,
                  requestDappPubHex: session.proposal.dappPubHex,
                  intentKind: 'contractCall',
                  amountAtoms: actualOutflow,
                  tokenOutflowAtoms: actualTokenOutflows,
                  now: DateTime.now().toUtc(),
                )
                .allowed ??
            true);
    if (!coveredByAllowance) {
      final approver = approveContractCall;
      if (approver == null) {
        throw const _ContractCallRejection(
          'No approval handler configured for interactive signing.',
          errorCode: -32004,
          dataCode: 'USER_APPROVAL_REQUIRED',
        );
      }
      final approved = await approver(session, summary);
      if (!approved) {
        throw const _ContractCallRejection(
          'User rejected the contract call.',
          errorCode: -32006,
          dataCode: 'USER_REJECTED',
        );
      }
    }

    // 11. Sign using ONLY wallet HD keys + this verified origin's SLIP-13 key
    //     (never any other origin's key, never for UnverifiedRelayedOrigin).
    final extraKeys = <String, V2KeyPair>{
      if (originIdentityKeyPair != null && originIdentityPubHex != null)
        originIdentityPubHex: originIdentityKeyPair,
    };
    final finalized = wallet.signContractCall(plan, extraKeys: extraKeys);
    if (HEX.encode(finalized.txid) != HEX.encode(plan.txid)) {
      throw const _ContractCallRejection(
        'Finalized contract transaction txid mismatch.',
        errorCode: -32603,
        dataCode: 'INTERNAL_ERROR',
      );
    }

    // 12. Broadcast if requested.
    if (broadcast) {
      final broadcaster = broadcastRaw ?? _chronikBroadcaster(wallet);
      if (broadcaster == null) {
        throw const _ContractCallRejection(
          'Active wallet cannot broadcast transactions.',
          errorCode: -32603,
          dataCode: 'INTERNAL_ERROR',
        );
      }
      try {
        await broadcaster(finalized.wire, finalized.txid);
      } on BroadcastConfirmationException {
        throw const _ContractCallRejection(
          'Vase sent this, but the network did not answer. It may still go '
          'through. Look on the site before you try again.',
          errorCode: -32603,
          dataCode: 'SUBMISSION_UNKNOWN',
        );
      }
    }

    return RelayRpcExecutionResult.ok(
      <String, Object?>{
        'txid': wireTxidBytesToRpcHex(finalized.txid),
        'txhash': wireTxidBytesToRpcHex(finalized.txhash),
        'rawTx': HEX.encode(finalized.wire),
        'broadcast': broadcast,
      },
      actualSpendAtoms: actualOutflow,
      actualTokenSpendAtoms: actualTokenOutflows,
      userApproved: !coveredByAllowance,
    );
  }

  Map<String, Object?> _serializeWitnessArgs(ContractWitnessSpec w) {
    final out = <String, Object?>{};
    for (final entry in w.args.entries) {
      final val = entry.value;
      if (val == null || val is LotusSignatureSlot) {
        out[entry.key] = null;
      } else if (val is BigInt) {
        out[entry.key] = val.toString();
      } else if (val is int) {
        out[entry.key] = val.toString();
      } else if (val is bool || val is String) {
        out[entry.key] = val;
      } else if (val is List<int>) {
        out[entry.key] = HEX.encode(val).toLowerCase();
      }
    }
    return out;
  }

  List<ContractCallOutputSummary> _toOutputSummaries(List<V2Output> outputs) {
    return [
      for (var i = 0; i < outputs.length; i++)
        ContractCallOutputSummary(
          index: i,
          value: outputs[i].value,
          tokenId: outputs[i].hasToken && outputs[i].tokenId != null
              ? HEX.encode(outputs[i].tokenId!).toLowerCase()
              : null,
          stateRoot: outputs[i].hasState && outputs[i].stateRoot != null
              ? HEX.encode(outputs[i].stateRoot!).toLowerCase()
              : null,
          branches: [
            for (final b in outputs[i].branches) HEX.encode(b).toLowerCase(),
          ],
          paths: [for (final p in outputs[i].paths) List<int>.of(p)],
          burn: outputs[i].isBurn,
        ),
    ];
  }

  ({
    BigInt lockedXpi,
    List<({String tokenId, BigInt value})> lockedTokens,
    List<ContractCallOutputSummary> lockedOutputs,
    BigInt thirdPartyNative,
    List<({String tokenId, BigInt value})> thirdPartyTokens,
  })
  _collectContractFundingFlow({
    required List<V2Output> allOutputs,
    required String contractRoot,
    required bool Function(String rootHex) ownsRoot,
    required Map<String, String> tokenRulesByTokenId,
  }) {
    var lockedXpi = BigInt.zero;
    final lockedTokenMap = <String, BigInt>{};
    final lockedOutputs = <ContractCallOutputSummary>[];
    var thirdPartyNative = BigInt.zero;
    final thirdPartyTokenMap = <String, BigInt>{};

    for (var i = 0; i < allOutputs.length; i++) {
      final out = allOutputs[i];
      if (out.isBurn) continue;
      if (_isOwnOutput(out, ownsRoot, tokenRulesByTokenId)) {
        continue;
      }
      final excluded = <String>[];
      if (out.hasToken && out.tokenId != null) {
        final tid = HEX.encode(out.tokenId!).toLowerCase();
        final rules = tokenRulesByTokenId[tid];
        if (rules != null) {
          excluded.add(rules);
        } else {
          excluded.add(universalStandardTransferRulesRootHex);
        }
      }
      for (final b in out.branches) {
        final h = HEX.encode(b).toLowerCase();
        if (ownsRoot(h)) excluded.add(h);
      }
      final lockedInContract = isContractContinuationOutput(
        burn: out.isBurn,
        branches: [for (final b in out.branches) HEX.encode(b)],
        paths: out.paths,
        spentContractRoots: <String>[contractRoot],
        excludedRoots: excluded,
      );
      if (lockedInContract) {
        lockedOutputs.add(
          ContractCallOutputSummary(
            index: i,
            value: out.value,
            tokenId: out.hasToken && out.tokenId != null
                ? HEX.encode(out.tokenId!).toLowerCase()
                : null,
            stateRoot: out.hasState && out.stateRoot != null
                ? HEX.encode(out.stateRoot!).toLowerCase()
                : null,
            branches: [
              for (final b in out.branches) HEX.encode(b).toLowerCase(),
            ],
            paths: [for (final p in out.paths) List<int>.of(p)],
          ),
        );
      }
      if (out.hasToken && out.tokenId != null) {
        final tid = HEX.encode(out.tokenId!).toLowerCase();
        if (lockedInContract) {
          lockedTokenMap[tid] =
              (lockedTokenMap[tid] ?? BigInt.zero) + out.value;
        } else if (out.value > BigInt.zero) {
          thirdPartyTokenMap[tid] =
              (thirdPartyTokenMap[tid] ?? BigInt.zero) + out.value;
        }
      } else if (lockedInContract) {
        lockedXpi += out.value;
      } else if (out.value > BigInt.zero) {
        thirdPartyNative += out.value;
      }
    }

    return (
      lockedXpi: lockedXpi,
      lockedTokens: [
        for (final entry in lockedTokenMap.entries)
          if (entry.value > BigInt.zero)
            (tokenId: entry.key, value: entry.value),
      ],
      lockedOutputs: lockedOutputs,
      thirdPartyNative: thirdPartyNative,
      thirdPartyTokens: [
        for (final entry in thirdPartyTokenMap.entries)
          (tokenId: entry.key, value: entry.value),
      ],
    );
  }

  Set<String> _collectReferencedTokenIds({
    required LotusContractArtifact topArtifact,
    required List<ContractSpendInput> preparedSpendInputs,
    required List<V2Output> allOutputs,
    required List<RelayTokenDelta> tokenDeltas,
  }) {
    final ids = <String>{};
    const zeroHex =
        '0000000000000000000000000000000000000000000000000000000000000000';
    void addHex(Object? v) {
      if (v is String && RegExp(r'^[0-9a-fA-F]{64}$').hasMatch(v)) {
        final lower = v.toLowerCase();
        if (lower != zeroHex) ids.add(lower);
      }
    }

    for (final d in tokenDeltas) {
      addHex(d.tokenId);
    }
    for (final o in allOutputs) {
      if (o.hasToken && o.tokenId != null) addHex(HEX.encode(o.tokenId!));
    }
    void addArtifact(LotusContractArtifact art) {
      for (final b in art.bindings) {
        if (b.type == 'TokenId' ||
            b.name == 'nft_token' ||
            b.name == 'quote_token') {
          addHex(b.value);
        }
      }
    }

    addArtifact(topArtifact);
    for (final pi in preparedSpendInputs) {
      if (pi.coin.hasToken && pi.coin.tokenId != null) {
        addHex(HEX.encode(pi.coin.tokenId!));
      }
      for (final w in pi.witnesses) {
        if (w is ContractWitnessSpec) addArtifact(w.artifact);
      }
    }
    return ids;
  }

  Future<Map<String, VerifiedTokenMetadata>> _resolveVerifiedTokenMetadataMap({
    required Map<String, Object?> intent,
    required Wallet wallet,
    required Set<String> tokenIds,
  }) async {
    final result = <String, VerifiedTokenMetadata>{};

    // 1. Always consult the wallet's own Chronik/node connection FIRST so
    //    page-supplied bundles can never override node-verified metadata.
    for (final tid in tokenIds) {
      if (resolveTokenMetadata != null) {
        try {
          final resolved = await resolveTokenMetadata!(tid);
          if (resolved != null) {
            final sanitized = sanitizeVerifiedTokenMetadata(
              name: resolved.name,
              symbol: resolved.symbol,
              decimals: resolved.decimals,
              standard: resolved.standard,
              isNft: resolved.isNft,
            );
            if (sanitized != null) {
              result[tid] = sanitized;
              continue;
            }
          }
        } catch (_) {}
      }
      final chronik = wallet.chronik;
      if (chronik != null) {
        try {
          final meta = await chronik.fetchAssetMetadata(tid);
          if (meta != null) {
            final sanitized = sanitizeVerifiedTokenMetadata(
              name: meta.hasName() ? meta.name : null,
              symbol: meta.hasSymbol() ? meta.symbol : null,
              decimals: meta.hasDecimals() ? meta.decimals : null,
            );
            if (sanitized != null) {
              result[tid] = sanitized;
            }
          }
        } catch (_) {}
      }
    }

    // 2. Fall back to cryptographically verified page-supplied bundles only for
    //    referenced tokens not already resolved from the wallet's own node.
    final rawBundles = intent['tokenMetadata'];
    if (rawBundles is List) {
      for (final rawBundle in rawBundles) {
        if (rawBundle is! Map) continue;
        final rawTid = rawBundle['tokenId'];
        if (rawTid is! String) continue;
        final lowerTid = rawTid.toLowerCase();
        if (result.containsKey(lowerTid)) continue;
        if (tokenIds.isNotEmpty && !tokenIds.contains(lowerTid)) continue;
        final verified = verifyCryptographicTokenMetadataBundle(rawBundle);
        if (verified != null) {
          result[verified.tokenId] = verified.metadata;
        }
      }
    }
    return result;
  }

  /// Whether the user's outputs of [tokenId] must carry the rules [rulesRoot].
  /// They can keep the tokens from the user: a stranger's rules do, and the
  /// vesting of the token's team. So the outputs stay free unless the rules look
  /// at them in this call, and all coins of the token are under the rules
  /// ([ChronikV2Client.tokenHasTransferRules]) or only the user's own pay.
  Future<bool> _demandsTokenRules(
    Wallet wallet,
    String tokenId,
    String rulesRoot,
    List<ContractSpendInput> inputs,
    bool Function(String rootHex) ownsRoot,
  ) async {
    final spent = [
      for (final input in inputs)
        if (input.coin.hasToken &&
            input.coin.value > BigInt.zero &&
            HEX.encode(input.coin.tokenId!) == tokenId)
          input,
    ];
    if (!spent.every(
      (input) => input.coin.paths.every(
        (path) =>
            path.any((i) => HEX.encode(input.coin.branches[i]) == rulesRoot),
      ),
    )) {
      return false;
    }
    if (!spent
        .expand((input) => input.witnesses)
        .whereType<ContractWitnessSpec>()
        .any(
          (w) =>
              w.artifact.rootHex.toLowerCase() == rulesRoot &&
              w.artifact.methods.any(
                (m) => m.name == w.methodName && readsOutputBranches(m.script),
              ),
        )) {
      return false;
    }
    return spent.every(
          (input) =>
              _isWalletOwnedCoin(input.coin, ownsRoot, {tokenId: rulesRoot}),
        ) ||
        await (wallet.chronik?.tokenHasTransferRules(tokenId, rulesRoot) ??
            Future.value(false));
  }

  RelayCoinResolver? _chronikCoinResolver(Wallet wallet) {
    final chronik = wallet.chronik;
    if (chronik == null) return null;
    return (Uint8List txid, int outIdx) async {
      final tx = await chronik.tx(txid);
      if (outIdx < 0 || outIdx >= tx.outputs.length) return null;
      return tx.outputs[outIdx];
    };
  }

  RelayRawBroadcaster? _chronikBroadcaster(Wallet wallet) {
    final chronik = wallet.chronik;
    if (chronik == null) return null;
    return (Uint8List wire, Uint8List expectedTxid) =>
        chronik.broadcastUntilKnown(wire, expectedTxid);
  }

  /// The rate that the node asks for now. A call with any other rate is refused.
  Future<FeePolicy> _resolveFeePolicy(Wallet wallet) async {
    if (feePolicy case final override?) return override;
    final rates =
        wallet.policy?.feeParameters ?? await wallet.chronik?.feeParameters();
    if (rates == null) {
      throw const _ContractCallRejection(
        'The network fee is not available. Try again.',
      );
    }
    return FeePolicy(parameters: rates);
  }

  ({
    LotusContractCallPlan plan,
    FeeRequirement feeReq,
    BigInt feeAtoms,
    List<V2SpendableCoin> selectedCoins,
    List<V2Output> allOutputs,
  })
  _planNativeCoFunding({
    required Wallet wallet,
    required List<ContractSpendInput> contractInputs,
    required List<LotusReadInput> reads,
    required List<V2Output> requestedOutputs,
    required BigInt? lock,
    required FeePolicy feePolicy,
    required Set<String> excludedOutpoints,
    required BigInt contractInNative,
    required BigInt requestedOutNative,
    required bool Function(String rootHex) ownsRoot,
  }) {
    // The keys of this session sign: those of the wallet and of this site.
    final availableNative = [
      for (final coin in wallet.spendableCoins)
        if (coin.isSpendableAt(
              wallet.tipHeight,
              commitments: wallet.keys.commitments,
            ) &&
            ownsRoot(HEX.encode(coin.output.branches.single)) &&
            !excludedOutpoints.contains(
              '${HEX.encode(coin.txid)}:${coin.outIndex}',
            ))
          coin,
    ]..sort((a, b) => b.output.value.compareTo(a.output.value));

    final maxWalletInputs = maxV2Inputs - contractInputs.length - reads.length;
    if (maxWalletInputs <= 0) {
      throw const _ContractCallRejection(
        'Cannot add wallet funding inputs without exceeding transaction input limit.',
      );
    }

    final changeBranchRoot = wallet.keys.changeKey(0).branchRoot;
    final dust = feePolicy.parameters.dustLimitAtoms;

    final selected = <V2SpendableCoin>[];
    var walletInNative = BigInt.zero;

    for (final coin in availableNative) {
      if (selected.length >= maxWalletInputs) break;
      selected.add(coin);
      walletInNative += coin.output.value;

      final totalIn = contractInNative + walletInNative;
      if (totalIn <= requestedOutNative) continue;
      final grossSurplus = totalIn - requestedOutNative;

      final fundingSpecs = <LotusTxInputSpec>[
        ...contractInputs,
        for (final c in selected)
          ContractSpendInput(
            prevTxid: c.txid,
            prevIndex: c.outIndex,
            coin: c.output,
            witnesses: [KeyHashWitnessSpec.forKey(c.key)],
          ),
      ];

      // First try with a change output.
      final withChangeOutputs = <V2Output>[
        ...requestedOutputs,
        V2Output.payment(grossSurplus, changeBranchRoot),
      ];
      final planWithChange = wallet.prepareContractCall(
        inputs: fundingSpecs,
        reads: reads,
        outputs: withChangeOutputs,
        lock: lock,
      );
      final feeWithChange = wallet.estimateContractCallFee(
        planWithChange,
        feePolicy: feePolicy,
      );
      if (grossSurplus >= feeWithChange.requiredFeeAtoms + dust) {
        final changeAmount = grossSurplus - feeWithChange.requiredFeeAtoms;
        final finalOutputs = <V2Output>[
          ...requestedOutputs,
          V2Output.payment(changeAmount, changeBranchRoot),
        ];
        final finalPlan = wallet.prepareContractCall(
          inputs: fundingSpecs,
          reads: reads,
          outputs: finalOutputs,
          lock: lock,
        );
        final finalFee = wallet.estimateContractCallFee(
          finalPlan,
          feePolicy: feePolicy,
        );
        if (grossSurplus - changeAmount >= finalFee.requiredFeeAtoms) {
          return (
            plan: finalPlan,
            feeReq: finalFee,
            feeAtoms: grossSurplus - changeAmount,
            selectedCoins: selected,
            allOutputs: finalOutputs,
          );
        }
      }

      // Otherwise try without change (entire surplus goes to fee).
      final planNoChange = wallet.prepareContractCall(
        inputs: fundingSpecs,
        reads: reads,
        outputs: requestedOutputs,
        lock: lock,
      );
      final feeNoChange = wallet.estimateContractCallFee(
        planNoChange,
        feePolicy: feePolicy,
      );
      if (grossSurplus >= feeNoChange.requiredFeeAtoms) {
        return (
          plan: planNoChange,
          feeReq: feeNoChange,
          feeAtoms: grossSurplus,
          selectedCoins: selected,
          allOutputs: requestedOutputs,
        );
      }
    }

    throw const _ContractCallRejection(
      'Insufficient wallet XPI balance to fund contract call and network fee.',
    );
  }

  ContractWitnessSpec _buildContractWitnessSpec(
    Map<String, Object?> rawWitness, {
    required String label,
    required String? originIdentityPubHex,
    LotusContractArtifact? preparsedArtifact,
  }) {
    final LotusContractArtifact artifact;
    if (preparsedArtifact != null) {
      artifact = preparsedArtifact;
    } else {
      final rawArt = rawWitness['artifact'];
      if (rawArt is! Map) {
        throw _ContractCallRejection('$label: missing contract artifact.');
      }
      artifact = LotusContractArtifact.fromJson(_stringKeyMap(rawArt));
    }
    final methodName = (rawWitness['method'] as String? ?? '').trim();
    if (methodName.isEmpty) {
      throw _ContractCallRejection('$label: missing method name.');
    }
    final method = artifact.method(methodName);
    if (artifact.isToken || method.isMint) {
      throw _ContractCallRejection(
        '$label: mint artifact cannot be invoked as a spend witness.',
      );
    }

    final rawArgs = rawWitness['args'] is Map
        ? _stringKeyMap(rawWitness['args']! as Map)
        : const <String, Object?>{};
    final coerced = <String, Object?>{};
    for (final param in method.args) {
      final val = rawArgs[param.name];
      if (param.type == 'Signature') {
        if (val != null) {
          throw _ContractCallRejection(
            '$label: Signature argument "${param.name}" must be null (wallet-filled).',
          );
        }
        // Wallet always chooses SIGHASH_ALL (V2SigMode.full). Never allow a
        // remote page's unauthenticated artifact signs.sighash metadata to
        // downgrade the signature mode to a partial sighash.
        if (param.signs != null &&
            param.signs!.sighash != V2SigMode.full.byte) {
          throw _ContractCallRejection(
            '$label: Signature argument "${param.name}" requests non-full '
            'sighash mode ${param.signs!.sighash}; wallet only signs '
            'SIGHASH_ALL (mode ${V2SigMode.full.byte}).',
          );
        }
        // If no explicit signs.key and artifact/args reference this session's
        // verified SLIP-13 identity pubkey, pin expectedPublicKey to it so
        // multi-binding contracts resolve cleanly while preserving isolation.
        Uint8List? originOverride;
        if (param.signs == null &&
            originIdentityPubHex != null &&
            _matchesOriginIdentity(
              artifact,
              method,
              rawArgs,
              originIdentityPubHex,
            )) {
          originOverride = Uint8List.fromList(HEX.decode(originIdentityPubHex));
        }
        coerced[param.name] = LotusSignatureSlot.full(
          publicKey: originOverride,
        );
        continue;
      }
      if (val == null) {
        if (param.signs == null) {
          throw _ContractCallRejection(
            '$label: argument "${param.name}" cannot be null.',
          );
        }
        if (param.signs!.sighash != V2SigMode.full.byte) {
          throw _ContractCallRejection(
            '$label: argument "${param.name}" requests non-full sighash mode '
            '${param.signs!.sighash}; wallet only signs SIGHASH_ALL '
            '(mode ${V2SigMode.full.byte}).',
          );
        }
        coerced[param.name] = const LotusSignatureSlot.full();
        continue;
      }
      coerced[param.name] = _coerceArgValue(param, val, '$label.${param.name}');
    }

    return ContractWitnessSpec(
      artifact: artifact,
      methodName: methodName,
      args: coerced,
    );
  }

  bool _matchesOriginIdentity(
    LotusContractArtifact artifact,
    LotusContractMethod method,
    Map<String, Object?> rawArgs,
    String originIdentityPubHex,
  ) {
    final target = originIdentityPubHex.toLowerCase();
    for (final b in artifact.bindings) {
      if ((b.type == 'PublicKey' || b.type == 'Bytes(32)') &&
          b.value is String &&
          (b.value as String).toLowerCase() == target) {
        return true;
      }
    }
    for (final param in method.args) {
      if (param.type != 'PublicKey') continue;
      final val = rawArgs[param.name];
      if (val is String && _stripHexPrefix(val).toLowerCase() == target) {
        return true;
      }
    }
    return false;
  }

  Object _coerceArgValue(LotusContractParam param, Object val, String label) {
    if (param.type == 'Int' || param.type == 'Amount') {
      if (val is BigInt) return val;
      if (val is int) return BigInt.from(val);
      if (val is String) {
        final parsed = BigInt.tryParse(val.trim());
        if (parsed != null) return parsed;
      }
      throw _ContractCallRejection(
        '$label must be an integer (${param.type}).',
      );
    }
    if (param.type == 'Bool') {
      if (val is bool) return val;
      throw _ContractCallRejection('$label must be a boolean.');
    }
    if (val is Uint8List) return val;
    if (val is List<int>) return Uint8List.fromList(val);
    if (val is String) {
      final clean = _stripHexPrefix(val.trim()).toLowerCase();
      if (clean.length.isOdd || !RegExp(r'^[0-9a-f]*$').hasMatch(clean)) {
        throw _ContractCallRejection('$label must be a valid hex string.');
      }
      return Uint8List.fromList(HEX.decode(clean));
    }
    throw _ContractCallRejection(
      '$label (${param.type}) must be bytes or hex string.',
    );
  }

  List<LotusReadInput> _parseReadInputs(Object? rawReads) {
    if (rawReads == null) return const <LotusReadInput>[];
    if (rawReads is! List) {
      throw const _ContractCallRejection('Contract call reads must be a list.');
    }
    return [
      for (var i = 0; i < rawReads.length; i++)
        () {
          final entry = rawReads[i];
          if (entry is! Map) {
            throw _ContractCallRejection('Invalid read input at reads[$i].');
          }
          final map = _stringKeyMap(entry);
          return LotusReadInput(
            txid: _decodeRpcTxid(map['prevTxid'], 'reads[$i].prevTxid'),
            index: _parseUint32(map['prevIndex'], 'reads[$i].prevIndex'),
          );
        }(),
    ];
  }

  V2Output _resolveOutputSpec(
    Object? raw, {
    required int index,
    required String caip2,
    required Map<String, String> tokenRulesByTokenId,
  }) {
    if (raw is! Map) {
      throw _ContractCallRejection('Invalid output at outputs[$index].');
    }
    final out = _stringKeyMap(raw);
    final value = _parseRequiredBigInt(out['value'], 'outputs[$index].value');
    final burn = out['burn'] == true;
    final rawAsset = out['asset'] ?? out['tokenId'];
    final tokenIdHex = rawAsset == null
        ? null
        : _parseLotusTokenIdHex(rawAsset, caip2, 'outputs[$index].asset');
    final stateRoot = out['stateRoot'] == null
        ? null
        : _decodeHexExact(out['stateRoot'], 32, 'outputs[$index].stateRoot');

    final List<Uint8List> branches;
    final List<List<int>> paths;

    final rawBranches = out['branches'];
    if (rawBranches is List && rawBranches.isNotEmpty) {
      branches = [
        for (var j = 0; j < rawBranches.length; j++)
          _decodeHexExact(rawBranches[j], 32, 'outputs[$index].branches[$j]'),
      ];
      final rawPaths = out['paths'];
      if (rawPaths is List) {
        paths = [
          for (final p in rawPaths)
            if (p is List)
              [
                for (final b in p)
                  b is int
                      ? b
                      : throw _ContractCallRejection(
                          'Invalid path index in outputs[$index].paths.',
                        ),
              ]
            else
              throw _ContractCallRejection('Invalid path in outputs[$index].'),
        ];
      } else {
        paths = burn
            ? const <List<int>>[]
            : branches.length == 2
            ? const <List<int>>[
                [0, 1],
              ]
            : const <List<int>>[
                [0],
              ];
      }
    } else if (out['recipient'] is String &&
        (out['recipient']! as String).trim().isNotEmpty) {
      final recipientAddr = V2Address.decode(
        (out['recipient']! as String).trim(),
      );
      final rulesHex = (tokenIdHex != null && !burn)
          ? tokenRulesByTokenId[tokenIdHex]
          : null;
      if (rulesHex != null) {
        // Token-output rule: [R, X] with R at slot 0 and single path [0, 1].
        branches = [
          Uint8List.fromList(HEX.decode(rulesHex)),
          recipientAddr.branchRoot,
        ];
        paths = const [
          [0, 1],
        ];
      } else {
        branches = [recipientAddr.branchRoot];
        paths = burn
            ? const <List<int>>[]
            : const [
                [0],
              ];
      }
    } else {
      throw _ContractCallRejection(
        'outputs[$index] must specify branches or recipient.',
      );
    }

    var flags = 0;
    if (tokenIdHex != null) flags |= 1; // HAS_TOKEN
    if (burn) flags |= 2; // IS_BURN
    if (stateRoot != null) flags |= 4; // HAS_STATE

    return V2Output(
      flags: flags,
      value: value,
      tokenId: tokenIdHex == null
          ? null
          : Uint8List.fromList(HEX.decode(tokenIdHex)),
      stateRoot: stateRoot,
      branches: branches,
      paths: paths,
    );
  }

  bool _isWalletOwnedCoin(
    V2Output coin,
    bool Function(String rootHex) ownsRoot,
    Map<String, String> tokenRulesByTokenId,
  ) {
    if (coin.isBurn) return false;
    if (!coin.hasToken) {
      return coin.branches.length == 1 &&
          coin.paths.length == 1 &&
          coin.paths.single.length == 1 &&
          coin.paths.single.single == 0 &&
          ownsRoot(HEX.encode(coin.branches.single));
    }
    if (coin.branches.length == 1 &&
        coin.paths.length == 1 &&
        coin.paths.single.length == 1 &&
        coin.paths.single.single == 0 &&
        ownsRoot(HEX.encode(coin.branches.single))) {
      return true;
    }
    if (coin.branches.length == 2 &&
        coin.paths.length == 1 &&
        coin.paths.single.length == 2 &&
        coin.paths.single[0] == 0 &&
        coin.paths.single[1] == 1) {
      final tid = HEX.encode(coin.tokenId!).toLowerCase();
      final knownRules = tokenRulesByTokenId[tid]?.toLowerCase();
      if (knownRules == null) return false;
      final b0 = HEX.encode(coin.branches[0]).toLowerCase();
      final b1 = HEX.encode(coin.branches[1]).toLowerCase();
      // A token output is wallet-owned ONLY when the user alone can spend it
      // (aside from the token's own verified transfer-rules root). A conjunction
      // with any third-party branch (e.g. [attacker, user] with paths [[0, 1]])
      // or an unverified transfer-rules root on an unruled token MUST NOT count
      // as the user's. The standard rules are known: see _isOwnOutput.
      return (ownsRoot(b0) && b1 == knownRules) ||
          (ownsRoot(b1) && b0 == knownRules);
    }
    return false;
  }

  /// An output that only the user can spend. Under the standard rules beside the user's own branch
  /// it stays the user's, also when the coins that pay it carried no rules.
  bool _isOwnOutput(
    V2Output out,
    bool Function(String rootHex) ownsRoot,
    Map<String, String> tokenRulesByTokenId,
  ) =>
      _isWalletOwnedCoin(out, ownsRoot, tokenRulesByTokenId) ||
      (out.hasToken &&
          _isWalletOwnedCoin(out, ownsRoot, {
            HEX.encode(out.tokenId!).toLowerCase():
                universalStandardTransferRulesRootHex,
          }));

  _ContractAccounting _computeAccounting({
    required List<ContractSpendInput> preparedSpendInputs,
    required List<V2SpendableCoin> walletCoins,
    required List<V2Output> allOutputs,
    required Set<String> spentContractRoots,
    required Set<String> walletOwnedRoots,
    required Map<String, String> tokenRulesByTokenId,
    required Map<String, String> listedTokenRules,
    required bool Function(String rootHex) ownsRoot,
  }) {
    var walletInNative = BigInt.zero;
    var walletOutNative = BigInt.zero;
    var contractSpendAtoms = BigInt.zero;
    var contractContinuationAtoms = BigInt.zero;
    var thirdPartyNativeOut = BigInt.zero;
    final tokenDeltaMap = <String, BigInt>{};
    final thirdPartyTokenOut = <String, BigInt>{};
    // For the approval screen: no burns, and no coins that go into a contract of this call.
    var toOthersNative = BigInt.zero;
    final toOthersTokens = <String, BigInt>{};
    var burnedNative = BigInt.zero;
    final burnedTokens = <String, BigInt>{};
    var signedContractInputCount = 0;
    final remainingNativeBudget = <ContinuationBudgetEntry>[];
    final remainingTokenBudget = <String, List<ContinuationBudgetEntry>>{};
    final unsignedNativeEntries = <ContinuationBudgetEntry>[];
    final unsignedTokenEntries = <String, List<ContinuationBudgetEntry>>{};
    var unsignedUnbudgetedNative = BigInt.zero;
    final unsignedUnbudgetedToken = <String, BigInt>{};
    final ruledInputTokenIds = <String>{};
    final unruledTokenIds = <String>{};

    for (final pi in preparedSpendInputs) {
      final coin = pi.coin;
      if (!coin.hasToken) {
        contractSpendAtoms += coin.value;
      }
      final walletOwned =
          _isWalletOwnedCoin(coin, ownsRoot, tokenRulesByTokenId) ||
          _isWalletOwnedCoin(coin, ownsRoot, listedTokenRules);
      if (walletOwned) {
        if (coin.hasToken) {
          final tid = HEX.encode(coin.tokenId!);
          tokenDeltaMap[tid] = (tokenDeltaMap[tid] ?? BigInt.zero) - coin.value;
        } else {
          walletInNative += coin.value;
        }
      }
      final hasWalletSig =
          walletOwned ||
          pi.witnesses.any(
            (w) =>
                w is! ContractWitnessSpec ||
                w.args.values.any((v) => v is LotusSignatureSlot),
          );
      if (hasWalletSig) {
        signedContractInputCount += 1;
      }
      final isUnsignedContractInput = !hasWalletSig;
      final coinRules = coin.hasToken
          ? tokenRulesByTokenId[HEX.encode(coin.tokenId!).toLowerCase()]
                ?.toLowerCase()
          : null;
      final spendPath = coin.paths[pi.pathIndex];
      if (coin.hasToken) {
        final tid = HEX.encode(coin.tokenId!).toLowerCase();
        final hasKnownRules =
            coinRules != null &&
            spendPath.any(
              (idx) =>
                  idx >= 0 &&
                  idx < coin.branches.length &&
                  HEX.encode(coin.branches[idx]).toLowerCase() == coinRules,
            );
        if (hasKnownRules) {
          ruledInputTokenIds.add(tid);
        } else {
          unruledTokenIds.add(tid);
        }
      }
      // Keep transfer-rules roots inside executedInputRoots so a continuation
      // output carrying a transfer-rules branch can ONLY draw budget from
      // inputs that themselves carried that rules branch (prevents a 1-atom
      // ruled input from poisoning an unruled token's continuation budget).
      final executedInputRoots = collectExecutedSpentContractRoots([
        ExecutedContractSpendInput(
          branches: [for (final b in coin.branches) HEX.encode(b)],
          spendPath: spendPath,
        ),
      ], excludedRoots: walletOwnedRoots);
      final hasNonRulesContractRoot = executedInputRoots.any(
        (r) => r != coinRules,
      );
      if (hasNonRulesContractRoot && coin.value > BigInt.zero) {
        final entry = ContinuationBudgetEntry(
          executedRoots: executedInputRoots,
          remainingAtoms: coin.value,
        );
        if (coin.hasToken) {
          final tid = HEX.encode(coin.tokenId!);
          remainingTokenBudget
              .putIfAbsent(tid, () => <ContinuationBudgetEntry>[])
              .add(entry);
          if (isUnsignedContractInput) {
            unsignedTokenEntries
                .putIfAbsent(tid, () => <ContinuationBudgetEntry>[])
                .add(entry);
          }
        } else {
          remainingNativeBudget.add(entry);
          if (isUnsignedContractInput) {
            unsignedNativeEntries.add(entry);
          }
        }
      } else if (isUnsignedContractInput && coin.value > BigInt.zero) {
        if (coin.hasToken) {
          final tid = HEX.encode(coin.tokenId!);
          unsignedUnbudgetedToken[tid] =
              (unsignedUnbudgetedToken[tid] ?? BigInt.zero) + coin.value;
        } else {
          unsignedUnbudgetedNative += coin.value;
        }
      }
    }

    for (final coin in walletCoins) {
      if (coin.output.hasToken) {
        final tid = HEX.encode(coin.output.tokenId!);
        final lowerTid = tid.toLowerCase();
        final knownRules = tokenRulesByTokenId[lowerTid]?.toLowerCase();
        final hasKnownRules =
            knownRules != null &&
            coin.output.branches.length == 2 &&
            coin.output.paths.length == 1 &&
            coin.output.paths.single.length == 2 &&
            coin.output.paths.single[0] == 0 &&
            coin.output.paths.single[1] == 1 &&
            (HEX.encode(coin.output.branches[0]).toLowerCase() == knownRules ||
                HEX.encode(coin.output.branches[1]).toLowerCase() ==
                    knownRules);
        if (hasKnownRules) {
          ruledInputTokenIds.add(lowerTid);
        } else {
          unruledTokenIds.add(lowerTid);
        }
        tokenDeltaMap[tid] =
            (tokenDeltaMap[tid] ?? BigInt.zero) - coin.output.value;
      } else {
        walletInNative += coin.output.value;
      }
    }

    // Only treat a 2-branch [rulesRoot, walletRoot] token output as
    // wallet-owned when ALL spent inputs of that tokenId were verified to
    // carry rulesRoot (never when any spent input of that tokenId was unruled).
    final verifiedOutputTokenRules = <String, String>{
      for (final entry in tokenRulesByTokenId.entries)
        if (!unruledTokenIds.contains(entry.key.toLowerCase()) &&
            ruledInputTokenIds.contains(entry.key.toLowerCase()))
          entry.key.toLowerCase(): entry.value.toLowerCase(),
    };

    for (final out in allOutputs) {
      final toWallet = _isOwnOutput(out, ownsRoot, verifiedOutputTokenRules);
      final tokenRules = out.hasToken
          ? tokenRulesByTokenId[HEX.encode(out.tokenId!).toLowerCase()]
                ?.toLowerCase()
          : null;
      final excludedContractRoots = <String>{...walletOwnedRoots, ?tokenRules};
      final outContractRoots = (!out.isBurn && !toWallet)
          ? collectContinuationBackingContractRoots(
              burn: out.isBurn,
              branches: [for (final b in out.branches) HEX.encode(b)],
              paths: out.paths,
              spentContractRoots: spentContractRoots,
              excludedRoots: excludedContractRoots,
            )
          : const <String>{};
      final toContract = outContractRoots.isNotEmpty;
      var unbackedContinuation = BigInt.zero;
      if (toContract) {
        final budgetBackingRoots = <String>{...outContractRoots};
        if (out.hasToken && tokenRules != null) {
          final carriesTokenRules = out.paths.any(
            (p) => p.any(
              (idx) =>
                  idx >= 0 &&
                  idx < out.branches.length &&
                  HEX.encode(out.branches[idx]).toLowerCase() == tokenRules,
            ),
          );
          if (carriesTokenRules) {
            budgetBackingRoots.add(tokenRules);
          }
        }
        final budgetEntries = out.hasToken
            ? (remainingTokenBudget[HEX.encode(out.tokenId!)] ??
                  const <ContinuationBudgetEntry>[])
            : remainingNativeBudget;
        unbackedContinuation = drawContinuationBudget(
          backingRoots: budgetBackingRoots,
          outputValue: out.value,
          budgetEntries: budgetEntries,
        );
      }
      if (out.isBurn) {
        if (out.hasToken) {
          final tid = HEX.encode(out.tokenId!);
          burnedTokens[tid] = (burnedTokens[tid] ?? BigInt.zero) + out.value;
        } else {
          burnedNative += out.value;
        }
      }
      if (!toWallet && !toContract && !out.isBurn) {
        if (out.hasToken) {
          final tid = HEX.encode(out.tokenId!);
          toOthersTokens[tid] =
              (toOthersTokens[tid] ?? BigInt.zero) + out.value;
        } else {
          toOthersNative += out.value;
        }
      }
      if (out.hasToken) {
        final tid = HEX.encode(out.tokenId!);
        if (toWallet) {
          tokenDeltaMap[tid] = (tokenDeltaMap[tid] ?? BigInt.zero) + out.value;
        } else if (!toContract) {
          thirdPartyTokenOut[tid] =
              (thirdPartyTokenOut[tid] ?? BigInt.zero) + out.value;
        } else if (unbackedContinuation > BigInt.zero) {
          thirdPartyTokenOut[tid] =
              (thirdPartyTokenOut[tid] ?? BigInt.zero) + unbackedContinuation;
        }
      } else {
        if (toWallet) {
          walletOutNative += out.value;
        } else if (toContract) {
          contractContinuationAtoms += out.value;
          if (unbackedContinuation > BigInt.zero) {
            thirdPartyNativeOut += unbackedContinuation;
          }
        } else {
          thirdPartyNativeOut += out.value;
        }
      }
    }

    // Compute remaining unallocated value from permissionless (unsigned)
    // contract inputs AFTER continuation budgets have been drawn so an unsigned
    // input can never be double-counted for both a continuation and a third-party output.
    var unsignedContractNativeIn = unsignedUnbudgetedNative;
    for (final entry in unsignedNativeEntries) {
      if (entry.remainingAtoms > BigInt.zero) {
        unsignedContractNativeIn += entry.remainingAtoms;
      }
    }
    final unsignedContractTokenIn = <String, BigInt>{
      ...unsignedUnbudgetedToken,
    };
    for (final mapEntry in unsignedTokenEntries.entries) {
      var rem = unsignedContractTokenIn[mapEntry.key] ?? BigInt.zero;
      for (final entry in mapEntry.value) {
        if (entry.remainingAtoms > BigInt.zero) {
          rem += entry.remainingAtoms;
        }
      }
      if (rem > BigInt.zero) {
        unsignedContractTokenIn[mapEntry.key] = rem;
      }
    }

    final xpiDeltaAtoms = walletOutNative - walletInNative;
    final sortedKeys = tokenDeltaMap.keys.toList()..sort();
    final tokenDeltas = <RelayTokenDelta>[
      for (final tid in sortedKeys)
        if (tokenDeltaMap[tid] != BigInt.zero)
          RelayTokenDelta(tokenId: tid, deltaAtoms: tokenDeltaMap[tid]!),
    ];

    return _ContractAccounting(
      xpiDeltaAtoms: xpiDeltaAtoms,
      tokenDeltas: List<RelayTokenDelta>.unmodifiable(tokenDeltas),
      tokenDeltaMap: tokenDeltaMap,
      contractSpendAtoms: contractSpendAtoms,
      contractContinuationAtoms: contractContinuationAtoms,
      thirdPartyNativeOut: thirdPartyNativeOut,
      thirdPartyTokenOut: thirdPartyTokenOut,
      toOthersNative: toOthersNative,
      toOthersTokens: toOthersTokens,
      burnedNative: burnedNative,
      burnedTokens: burnedTokens,
      signedContractInputCount: signedContractInputCount,
      unsignedContractNativeIn: unsignedContractNativeIn,
      unsignedContractTokenIn: unsignedContractTokenIn,
    );
  }

  ({
    BigInt effectiveNativeOut,
    Map<String, BigInt> effectiveTokenOut,
    BigInt shownNativeOut,
    Map<String, BigInt> shownTokenOut,
  })
  _effectiveThirdPartyOutputs({
    required _ContractAccounting accounting,
    required BigInt feeAtoms,
  }) {
    final shownXpiNonFeeOutflow = accounting.xpiDeltaAtoms.isNegative
        ? ((-accounting.xpiDeltaAtoms) > feeAtoms
              ? (-accounting.xpiDeltaAtoms) - feeAtoms
              : BigInt.zero)
        : BigInt.zero;
    final hasWalletTokenOutflow = accounting.tokenDeltaMap.values.any(
      (d) => d.isNegative,
    );
    // Only a pure permissionless call (ZERO wallet signatures on contract inputs
    // AND ZERO non-fee wallet outflows — caller only pays network fee, e.g.
    // NftAuctionLc2.settle) may offset third-party outputs by remaining
    // unallocated unsigned contract inputs. Any wallet-signed contract input
    // (e.g. IndexedLimitOrder.cancel) or wallet-funded trade retains 100% strict
    // third-party output accounting.
    final isPurePermissionless =
        accounting.signedContractInputCount == 0 &&
        shownXpiNonFeeOutflow == BigInt.zero &&
        !hasWalletTokenOutflow;

    final effectiveNativeOut = isPurePermissionless
        ? (accounting.thirdPartyNativeOut > accounting.unsignedContractNativeIn
              ? accounting.thirdPartyNativeOut -
                    accounting.unsignedContractNativeIn
              : BigInt.zero)
        : accounting.thirdPartyNativeOut;

    final effectiveTokenOut = <String, BigInt>{};
    for (final entry in accounting.thirdPartyTokenOut.entries) {
      final unsignedAtoms = isPurePermissionless
          ? (accounting.unsignedContractTokenIn[entry.key] ?? BigInt.zero)
          : BigInt.zero;
      if (entry.value > unsignedAtoms) {
        effectiveTokenOut[entry.key] = entry.value - unsignedAtoms;
      }
    }

    // For the approval screen. Coins that go into a contract of this call are normally the
    // user's price or that contract's own coins. When others get more than the user pays, they
    // count too.
    // Burned coins have a line of their own.
    final nativeOut = accounting.thirdPartyNativeOut - accounting.burnedNative;
    final shownNativeOut = nativeOut > shownXpiNonFeeOutflow
        ? nativeOut
        : accounting.toOthersNative;
    final shownTokenOut = <String, BigInt>{...accounting.toOthersTokens};
    for (final entry in accounting.thirdPartyTokenOut.entries) {
      final delta = accounting.tokenDeltaMap[entry.key] ?? BigInt.zero;
      final atoms =
          entry.value - (accounting.burnedTokens[entry.key] ?? BigInt.zero);
      if (atoms > BigInt.zero && atoms > -delta) {
        shownTokenOut[entry.key] = atoms;
      }
    }

    return (
      effectiveNativeOut: effectiveNativeOut,
      effectiveTokenOut: effectiveTokenOut,
      shownNativeOut: shownNativeOut,
      shownTokenOut: shownTokenOut,
    );
  }

  void _assertTradePreviewMatchesBuiltTx({
    required Object? rawTradePreview,
    required String caip2,
    required BigInt xpiDeltaAtoms,
    required BigInt feeAtoms,
    required Map<String, BigInt> tokenDeltaMap,
  }) {
    if (rawTradePreview == null) return;
    if (rawTradePreview is! Map) {
      throw const _ContractCallRejection('Invalid tradePreview object.');
    }
    final preview = _stringKeyMap(rawTradePreview);
    final kind = preview['kind'];
    final nonFeeXpiOutflow = xpiDeltaAtoms.isNegative
        ? ((-xpiDeltaAtoms) > feeAtoms
              ? (-xpiDeltaAtoms) - feeAtoms
              : BigInt.zero)
        : BigInt.zero;
    final netXpiExclFee = xpiDeltaAtoms + feeAtoms;

    if (kind == 'swap') {
      final pay = _resolvePreviewAsset(preview['payAsset'], caip2);
      final receive = _resolvePreviewAsset(preview['receiveAsset'], caip2);
      final maxPay = _parseRequiredBigInt(
        preview['payAmountAtoms'],
        'tradePreview.payAmountAtoms',
      );
      final minReceive = _parseRequiredBigInt(
        preview['receiveMinAtoms'],
        'tradePreview.receiveMinAtoms',
      );

      if (pay.isNative) {
        if (nonFeeXpiOutflow > maxPay) {
          throw _ContractCallRejection(
            'Refusing contract call: actual XPI outflow ($nonFeeXpiOutflow atoms) '
            'exceeds preview pay amount ($maxPay atoms).',
          );
        }
      } else if (pay.tokenId != null) {
        final actualPay = -(tokenDeltaMap[pay.tokenId!] ?? BigInt.zero);
        if (actualPay > maxPay) {
          throw _ContractCallRejection(
            'Refusing contract call: actual token outflow ($actualPay atoms of '
            '${pay.tokenId}) exceeds preview pay amount ($maxPay atoms).',
          );
        }
      }

      if (receive.isNative) {
        if (netXpiExclFee < minReceive) {
          throw _ContractCallRejection(
            'Refusing contract call: actual XPI receive ($netXpiExclFee atoms) '
            'is below preview minimum ($minReceive atoms).',
          );
        }
      } else if (receive.tokenId != null) {
        final actualReceive = tokenDeltaMap[receive.tokenId!] ?? BigInt.zero;
        if (actualReceive < minReceive) {
          throw _ContractCallRejection(
            'Refusing contract call: actual token receive ($actualReceive atoms '
            'of ${receive.tokenId}) is below preview minimum ($minReceive atoms).',
          );
        }
      }

      if (!pay.isNative && nonFeeXpiOutflow > BigInt.zero) {
        throw _ContractCallRejection(
          'Refusing contract call: unexpected XPI outflow ($nonFeeXpiOutflow atoms) '
          'not declared by tradePreview.',
        );
      }
      for (final entry in tokenDeltaMap.entries) {
        if (entry.value.isNegative &&
            (pay.tokenId == null || pay.tokenId != entry.key)) {
          throw _ContractCallRejection(
            'Refusing contract call: unexpected token outflow (${-entry.value} '
            'atoms of ${entry.key}) not declared by tradePreview.',
          );
        }
      }
    } else if (kind == 'prediction') {
      final maxCost = _parseRequiredBigInt(
        preview['costAtoms'],
        'tradePreview.costAtoms',
      );
      if (nonFeeXpiOutflow > maxCost) {
        throw _ContractCallRejection(
          'Refusing contract call: actual XPI outflow ($nonFeeXpiOutflow atoms) '
          'exceeds preview cost ($maxCost atoms).',
        );
      }
    }
  }
}

class _ContractAccounting {
  final BigInt xpiDeltaAtoms;
  final List<RelayTokenDelta> tokenDeltas;
  final Map<String, BigInt> tokenDeltaMap;
  final BigInt contractSpendAtoms;
  final BigInt contractContinuationAtoms;
  final BigInt thirdPartyNativeOut;
  final Map<String, BigInt> thirdPartyTokenOut;
  final BigInt toOthersNative;
  final Map<String, BigInt> toOthersTokens;
  final BigInt burnedNative;
  final Map<String, BigInt> burnedTokens;
  final int signedContractInputCount;
  final BigInt unsignedContractNativeIn;
  final Map<String, BigInt> unsignedContractTokenIn;

  const _ContractAccounting({
    required this.xpiDeltaAtoms,
    required this.tokenDeltas,
    required this.tokenDeltaMap,
    required this.contractSpendAtoms,
    required this.contractContinuationAtoms,
    required this.thirdPartyNativeOut,
    required this.thirdPartyTokenOut,
    required this.toOthersNative,
    required this.toOthersTokens,
    required this.burnedNative,
    required this.burnedTokens,
    required this.signedContractInputCount,
    required this.unsignedContractNativeIn,
    required this.unsignedContractTokenIn,
  });
}

class _ContractCallRejection implements Exception {
  final String message;
  final int errorCode;
  final String dataCode;

  const _ContractCallRejection(
    this.message, {
    this.errorCode = -32602,
    this.dataCode = 'INVALID_REQUEST',
  });
}

Map<String, Object?> _extractParams(Map<String, Object?> request) {
  final raw = request['params'];
  if (raw is Map) return _stringKeyMap(raw);
  return request;
}

Uint8List _decodeRpcTxid(Object? raw, String field) {
  if (raw is! String) {
    throw _ContractCallRejection('$field must be a 64-character hex txid.');
  }
  final trimmed = raw.trim();
  try {
    return rpcTxidToWireBytes(trimmed);
  } on ArgumentError {
    throw _ContractCallRejection('$field must be a 64-character hex txid.');
  }
}

Map<String, Object?> _stringKeyMap(Map raw) => <String, Object?>{
  for (final entry in raw.entries) entry.key.toString(): entry.value,
};

String _stripHexPrefix(String value) =>
    value.startsWith('0x') || value.startsWith('0X')
    ? value.substring(2)
    : value;

Uint8List _decodeHexExact(Object? raw, int byteLength, String label) {
  if (raw is! String) {
    throw _ContractCallRejection('$label must be a hex string.');
  }
  final clean = _stripHexPrefix(raw.trim()).toLowerCase();
  if (clean.length != byteLength * 2 ||
      !RegExp(r'^[0-9a-f]+$').hasMatch(clean)) {
    throw _ContractCallRejection(
      '$label must be a $byteLength-byte hex string.',
    );
  }
  return Uint8List.fromList(HEX.decode(clean));
}

int _parseUint32(Object? raw, String label) {
  if (raw is int && raw >= 0 && raw <= 0xffffffff) return raw;
  throw _ContractCallRejection('$label must be a 32-bit unsigned integer.');
}

BigInt _parseRequiredBigInt(Object? raw, String label) {
  final parsed = _parseOptionalBigInt(raw);
  if (parsed == null || parsed.isNegative) {
    throw _ContractCallRejection('$label must be a non-negative integer.');
  }
  return parsed;
}

BigInt? _parseOptionalBigInt(Object? raw) {
  if (raw == null) return null;
  if (raw is BigInt) return raw;
  if (raw is int) return BigInt.from(raw);
  if (raw is String) return BigInt.tryParse(raw.trim());
  throw const _ContractCallRejection('Expected integer value.');
}

String _parseLotusTokenIdHex(Object raw, String caip2, String label) {
  if (raw is! String) {
    throw _ContractCallRejection('$label must be a token ID or CAIP-19 asset.');
  }
  final trimmed = raw.trim();
  final clean = _stripHexPrefix(trimmed).toLowerCase();
  if (RegExp(r'^[0-9a-f]{64}$').hasMatch(clean)) return clean;
  final prefix = '$caip2/lotus-token:';
  if (trimmed.startsWith(prefix)) {
    final suffix = trimmed.substring(prefix.length).toLowerCase();
    if (RegExp(r'^[0-9a-f]{64}$').hasMatch(suffix)) return suffix;
  }
  // Also accept generic `bip122:<ref>/lotus-token:<64-hex>` or `/lrc20:<64-hex>` matching CAIP-19.
  final match = RegExp(
    r'^[^/]+/(?:lotus-token|lrc20):([0-9a-fA-F]{64})$',
  ).firstMatch(trimmed);
  if (match != null) return match.group(1)!.toLowerCase();
  throw _ContractCallRejection('Invalid Lotus token asset at $label.');
}

({bool isNative, String? tokenId}) _resolvePreviewAsset(
  Object? raw,
  String caip2,
) {
  if (raw is! String) return (isNative: false, tokenId: null);
  final trimmed = raw.trim();
  if (RegExp(
        r'^(?:xpi|lotus|native)$',
        caseSensitive: false,
      ).hasMatch(trimmed) ||
      trimmed == '$caip2/slip44:10605') {
    return (isNative: true, tokenId: null);
  }
  try {
    return (
      isNative: false,
      tokenId: _parseLotusTokenIdHex(trimmed, caip2, 'tradePreview.asset'),
    );
  } on _ContractCallRejection {
    return (isNative: false, tokenId: null);
  }
}
