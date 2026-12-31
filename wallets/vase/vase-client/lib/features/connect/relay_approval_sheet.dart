import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:lotus_dart/v2.dart'
    show
        VerifiedTokenMetadata,
        atomsToXpi,
        disambiguateTokenLabel,
        formatSignedTokenDeltaPlain,
        quoteForeignName,
        shortTokenIdLabel;
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/connect/relay_contract_executor.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/features/wallet/wallet_model.dart';

/// User's decision from [showRelayApprovalSheet].
class RelayApprovalDecision {
  final bool approved;
  final RelayAllowanceConfig? allowanceConfig;

  const RelayApprovalDecision({required this.approved, this.allowanceConfig});
}

/// Cap presets in atoms (1 XPI = 1,000,000 atoms).
final List<({String label, BigInt atoms})> _allowanceCapPresets = [
  (label: '10 XPI', atoms: BigInt.from(10 * 1000000)),
  (label: '50 XPI', atoms: BigInt.from(50 * 1000000)),
  (label: '100 XPI', atoms: BigInt.from(100 * 1000000)),
];

/// TTL presets for scoped contract-call session allowances.
const List<({String label, Duration duration})> _allowanceTtlPresets = [
  (label: '15 min', duration: Duration(minutes: 15)),
  (label: '30 min', duration: Duration(minutes: 30)),
  (label: '1 hour', duration: Duration(hours: 1)),
];

/// Bottom sheet content presenting a [PendingSessionProposal] for review:
/// - [OriginAttestation] badge (`.well-known` verified vs amber unverified warning)
/// - 6-digit Short Authentication String (SAS) for out-of-band confirmation
/// - Optional scoped `contractCall`-only session allowance (bounded cap & TTL)
class RelayApprovalSheet extends StatefulWidget {
  const RelayApprovalSheet({
    super.key,
    required this.proposal,
    required this.relayHost,
    required this.onDecision,
  });

  final PendingSessionProposal proposal;
  final String relayHost;
  final ValueChanged<RelayApprovalDecision> onDecision;

  @override
  State<RelayApprovalSheet> createState() => _RelayApprovalSheetState();
}

/// What a site says about itself, on one line and in quotes that it cannot end.
String _siteWords(String text) => quoteForeignName(singleLineSiteText(text));

class _RelayApprovalSheetState extends State<RelayApprovalSheet> {
  bool _enableAllowance = false;
  int _selectedCapIndex = 0;
  int _selectedTtlIndex = 1;

  bool get _isUnverified =>
      widget.proposal.originAttestation is UnverifiedRelayedOrigin;

  @override
  Widget build(BuildContext context) {
    final attestation = widget.proposal.originAttestation;
    final metaName = singleLineSiteText(
      widget.proposal.proposal.metadata?.name ?? '',
    );
    final appLabel =
        'Calls itself ${_siteWords(metaName.isNotEmpty ? metaName : widget.proposal.proposal.claimedOrigin)}';

    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(
          LotusTokens.space5,
          LotusTokens.space3,
          LotusTokens.space5,
          LotusTokens.space5,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: LotusTokens.space4),
                decoration: BoxDecoration(
                  color: LotusTokens.darkBorderStrong,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                ),
              ),
            ),
            Row(
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: BoxDecoration(
                    color: _isUnverified
                        ? LotusTokens.darkSemanticWarningBg
                        : LotusTokens.darkSemanticSuccessBg,
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    border: Border.all(
                      color: _isUnverified
                          ? LotusTokens.darkSemanticWarningBorder
                          : LotusTokens.darkSemanticSuccessBorder,
                    ),
                  ),
                  child: Icon(
                    _isUnverified
                        ? Icons.warning_amber_rounded
                        : Icons.verified_user_rounded,
                    color: _isUnverified
                        ? LotusTokens.darkSemanticWarning
                        : LotusTokens.darkSemanticSuccess,
                    size: 22,
                  ),
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Connect Remote App',
                        style: TextStyle(
                          color: LotusTokens.darkInkPrimary,
                          fontSize: LotusTokens.fontSizeLg,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'Relay: ${widget.relayHost}',
                        style: const TextStyle(
                          color: LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeXs,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: LotusTokens.space4),
            _buildAttestationCard(attestation, appLabel),
            if (!widget.proposal.isDefaultRelay) ...[
              const SizedBox(height: LotusTokens.space3),
              Container(
                key: const ValueKey('relay-custom-relay-warning'),
                padding: const EdgeInsets.all(LotusTokens.space3),
                decoration: BoxDecoration(
                  color: LotusTokens.darkSemanticWarningBg,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                  border: Border.all(
                    color: LotusTokens.darkSemanticWarningBorder,
                  ),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.dns_outlined,
                      size: 18,
                      color: LotusTokens.darkSemanticWarning,
                    ),
                    const SizedBox(width: LotusTokens.space2),
                    Expanded(
                      child: Text(
                        'Custom relay host (${widget.relayHost}). Only approve if you trust this relay.',
                        style: const TextStyle(
                          color: LotusTokens.darkSemanticWarningText,
                          fontSize: LotusTokens.fontSizeXs,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: LotusTokens.space3),
            _buildSasCard(),
            const SizedBox(height: LotusTokens.space3),
            _buildAllowanceSection(),
            const SizedBox(height: LotusTokens.space5),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    key: const ValueKey('relay-approval-deny'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: LotusTokens.darkInkSecondary,
                      side: const BorderSide(
                        color: LotusTokens.darkBorderStrong,
                      ),
                      shape: const StadiumBorder(),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: () {
                      HapticFeedback.lightImpact();
                      widget.onDecision(
                        const RelayApprovalDecision(approved: false),
                      );
                    },
                    child: const Text('Deny'),
                  ),
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: ElevatedButton(
                    key: const ValueKey('relay-approval-approve'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: LotusTokens.darkAccentPrimary,
                      foregroundColor: LotusTokens.darkInkOnAccent,
                      shape: const StadiumBorder(),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: () {
                      HapticFeedback.lightImpact();
                      RelayAllowanceConfig? allowanceConfig;
                      if (_enableAllowance) {
                        final cap = _allowanceCapPresets[_selectedCapIndex];
                        final ttl = _allowanceTtlPresets[_selectedTtlIndex];
                        allowanceConfig = RelayAllowanceConfig(
                          maxTotalAtoms: cap.atoms,
                          ttl: ttl.duration,
                          allowedIntentKinds: const <String>{'contractCall'},
                        );
                      }
                      widget.onDecision(
                        RelayApprovalDecision(
                          approved: true,
                          allowanceConfig: allowanceConfig,
                        ),
                      );
                    },
                    child: const Text(
                      'Approve',
                      style: TextStyle(fontWeight: FontWeight.w700),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildAttestationCard(OriginAttestation attestation, String appLabel) {
    return switch (attestation) {
      DomainAttestedOrigin(:final origin, :final keyId) => Container(
        key: const ValueKey('relay-verified-badge'),
        padding: const EdgeInsets.all(LotusTokens.space4),
        decoration: BoxDecoration(
          color: LotusTokens.darkSemanticSuccessBg,
          borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
          border: Border.all(color: LotusTokens.darkSemanticSuccessBorder),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(
                  Icons.verified_rounded,
                  size: 18,
                  color: LotusTokens.darkSemanticSuccess,
                ),
                SizedBox(width: 6),
                Text(
                  'Verified domain',
                  style: TextStyle(
                    color: LotusTokens.darkSemanticSuccessText,
                    fontSize: LotusTokens.fontSizeSm,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
            const SizedBox(height: LotusTokens.space2),
            Text(
              appLabel,
              style: const TextStyle(
                color: LotusTokens.darkInkPrimary,
                fontSize: LotusTokens.fontSizeBase,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              '$origin · key $keyId',
              style: const TextStyle(
                color: LotusTokens.darkSemanticSuccessText,
                fontSize: LotusTokens.fontSizeXs,
              ),
            ),
          ],
        ),
      ),
      BrowserAttestedOrigin(:final origin) => Container(
        key: const ValueKey('relay-verified-badge'),
        padding: const EdgeInsets.all(LotusTokens.space4),
        decoration: BoxDecoration(
          color: LotusTokens.darkSemanticSuccessBg,
          borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
          border: Border.all(color: LotusTokens.darkSemanticSuccessBorder),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(
                  Icons.verified_rounded,
                  size: 18,
                  color: LotusTokens.darkSemanticSuccess,
                ),
                SizedBox(width: 6),
                Text(
                  'Verified origin',
                  style: TextStyle(
                    color: LotusTokens.darkSemanticSuccessText,
                    fontSize: LotusTokens.fontSizeSm,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
            const SizedBox(height: LotusTokens.space2),
            Text(
              origin,
              style: const TextStyle(
                color: LotusTokens.darkInkPrimary,
                fontSize: LotusTokens.fontSizeBase,
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
        ),
      ),
      UnverifiedRelayedOrigin(:final claimedOrigin) => Container(
        key: const ValueKey('relay-unverified-warning'),
        padding: const EdgeInsets.all(LotusTokens.space4),
        decoration: BoxDecoration(
          color: LotusTokens.darkSemanticWarningBg,
          borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
          border: Border.all(color: LotusTokens.darkSemanticWarningBorder),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(
                  Icons.warning_amber_rounded,
                  size: 18,
                  color: LotusTokens.darkSemanticWarning,
                ),
                SizedBox(width: 6),
                Text(
                  'Unverified remote site',
                  style: TextStyle(
                    color: LotusTokens.darkSemanticWarningText,
                    fontSize: LotusTokens.fontSizeSm,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
            const SizedBox(height: LotusTokens.space2),
            Text(
              claimedOrigin != null && claimedOrigin.isNotEmpty
                  ? 'Claims to be: ${_siteWords(claimedOrigin)}'
                  : 'Unknown remote origin',
              style: const TextStyle(
                color: LotusTokens.darkInkPrimary,
                fontSize: LotusTokens.fontSizeBase,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: LotusTokens.space1),
            const Text(
              'This remote site could not be verified via .well-known attestation. Confirm the 6-digit code below matches the screen you scanned.',
              style: TextStyle(
                color: LotusTokens.darkSemanticWarningText,
                fontSize: LotusTokens.fontSizeXs,
                height: 1.35,
              ),
            ),
          ],
        ),
      ),
    };
  }

  Widget _buildSasCard() {
    return Container(
      padding: const EdgeInsets.all(LotusTokens.space4),
      decoration: BoxDecoration(
        color: LotusTokens.darkSurfacePaper,
        borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
        border: Border.all(color: LotusTokens.darkBorderDefault),
      ),
      child: Column(
        children: [
          const Text(
            'Security Verification Code',
            style: TextStyle(
              color: LotusTokens.darkInkMuted,
              fontSize: LotusTokens.fontSizeXs,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: LotusTokens.space2),
          Text(
            widget.proposal.sasDisplay,
            key: const ValueKey('relay-sas-code'),
            style: const TextStyle(
              color: LotusTokens.darkInkPrimary,
              fontSize: LotusTokens.fontSizeX2xl,
              fontWeight: FontWeight.w700,
              fontFamily: 'monospace',
              letterSpacing: 4,
            ),
          ),
          const SizedBox(height: LotusTokens.space1),
          const Text(
            'Match this 6-digit code with the remote app before approving.',
            textAlign: TextAlign.center,
            style: TextStyle(
              color: LotusTokens.darkInkMuted,
              fontSize: LotusTokens.fontSizeXs,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildAllowanceSection() {
    return Container(
      padding: const EdgeInsets.all(LotusTokens.space4),
      decoration: BoxDecoration(
        color: LotusTokens.darkSurfacePaper,
        borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
        border: Border.all(color: LotusTokens.darkBorderDefault),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Scoped Session Allowance',
                      style: TextStyle(
                        color: LotusTokens.darkInkPrimary,
                        fontSize: LotusTokens.fontSizeSm,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    SizedBox(height: 2),
                    Text(
                      'Contract calls only — payments and burns are never auto-approved.',
                      style: TextStyle(
                        color: LotusTokens.darkInkMuted,
                        fontSize: LotusTokens.fontSizeXs,
                      ),
                    ),
                  ],
                ),
              ),
              Switch(
                key: const ValueKey('relay-allowance-toggle'),
                value: _enableAllowance,
                activeThumbColor: LotusTokens.darkAccentPrimary,
                onChanged: (value) {
                  setState(() => _enableAllowance = value);
                },
              ),
            ],
          ),
          if (_enableAllowance) ...[
            const SizedBox(height: LotusTokens.space3),
            const Text(
              'Max spend cap',
              style: TextStyle(
                color: LotusTokens.darkInkSecondary,
                fontSize: LotusTokens.fontSizeXs,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: LotusTokens.space2),
            Wrap(
              spacing: LotusTokens.space2,
              children: [
                for (var i = 0; i < _allowanceCapPresets.length; i++)
                  ChoiceChip(
                    label: Text(_allowanceCapPresets[i].label),
                    selected: _selectedCapIndex == i,
                    onSelected: (_) => setState(() => _selectedCapIndex = i),
                  ),
              ],
            ),
            const SizedBox(height: LotusTokens.space3),
            const Text(
              'Duration',
              style: TextStyle(
                color: LotusTokens.darkInkSecondary,
                fontSize: LotusTokens.fontSizeXs,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: LotusTokens.space2),
            Wrap(
              spacing: LotusTokens.space2,
              children: [
                for (var i = 0; i < _allowanceTtlPresets.length; i++)
                  ChoiceChip(
                    label: Text(_allowanceTtlPresets[i].label),
                    selected: _selectedTtlIndex == i,
                    onSelected: (_) => setState(() => _selectedTtlIndex = i),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

/// Presents [RelayApprovalSheet] in a modal bottom sheet.
Future<RelayApprovalDecision?> showRelayApprovalSheet(
  BuildContext context,
  PendingSessionProposal proposal, {
  required String relayHost,
}) {
  return showModalBottomSheet<RelayApprovalDecision>(
    context: context,
    isScrollControlled: true,
    backgroundColor: LotusTokens.darkSurfaceElevated,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(LotusTokens.radiusXl),
      ),
    ),
    builder: (sheetContext) => RelayApprovalSheet(
      proposal: proposal,
      relayHost: relayHost,
      onDecision: (decision) => Navigator.of(sheetContext).pop(decision),
    ),
  );
}

/// End-to-end handler for a scanned or deep-linked `https://xpi.cash/w#...`
/// relayed pairing URI.
Future<bool> handleRelayPairingUri(
  BuildContext context,
  String rawUri, {
  RelaySessionManager? manager,
}) async {
  final resolvedManager =
      manager ?? Provider.of<RelaySessionManager?>(context, listen: false);
  if (resolvedManager == null) return false;

  final RelayPairingUri parsed;
  try {
    parsed = parseRelayPairingUri(
      rawUri,
      allowLocalhost: resolvedManager.allowLocalhost,
    );
  } on RelayUriException catch (e) {
    if (context.mounted) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.message)));
    }
    return false;
  }

  // Per docs/lotus/wallet-relay-connect.md §2.3, confirm non-default relays.
  if (!parsed.relay.isDefaultRelay && context.mounted) {
    final allowCustom = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: LotusTokens.darkSurfacePaper,
        title: const Text('Connect to custom relay?'),
        content: Text(
          'This pairing link uses a non-default relay (${parsed.relay.host}). '
          'Only continue if you trust this relay host.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Continue'),
          ),
        ],
      ),
    );
    if (allowCustom != true) {
      parsed.zeroize();
      return false;
    }
  }
  parsed.zeroize();

  PendingRelaySession pending;
  try {
    pending = await resolvedManager.joinPairing(rawUri);
  } catch (e) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Unable to join relayed session: $e')),
      );
    }
    return false;
  }

  if (!context.mounted) {
    await resolvedManager.rejectProposal(pending);
    return false;
  }

  final decision = await showRelayApprovalSheet(
    context,
    pending.proposal,
    relayHost: pending.pairingUri.relay.host,
  );
  if (decision == null || !decision.approved) {
    await resolvedManager.rejectProposal(pending);
    return false;
  }

  final walletModel = context.mounted
      ? Provider.of<WalletModel?>(context, listen: false)
      : null;
  final address = walletModel?.wallet?.keys.receiveKey.address.encode();
  final defaultChain = constants.walletProfileId(
    walletModel?.network ?? constants.activeNetwork,
  );
  final approvedChains = pending.proposal.proposal.requestedChains.isNotEmpty
      ? pending.proposal.proposal.requestedChains
      : <String>[defaultChain];
  final approvedMethods = pending.proposal.proposal.requestedMethods.isNotEmpty
      ? pending.proposal.proposal.requestedMethods
      : const <String>['wallet_authenticate', 'wallet_fulfillIntent'];
  final accounts = address != null
      ? <String>['${approvedChains.first}:$address']
      : null;

  await resolvedManager.approveProposal(
    pending,
    approvedChains: approvedChains,
    approvedMethods: approvedMethods,
    accounts: accounts,
    allowanceConfig: decision.allowanceConfig,
  );
  return true;
}

String _formatSignedXpi(BigInt atoms) {
  if (atoms == BigInt.zero) return '0 XPI';
  final sign = atoms.isNegative ? '-' : '+';
  return '$sign${atomsToXpi(atoms.abs())} XPI';
}

/// Interactive net-change approval sheet for a relayed `contractCall` request.
///
/// Displays the origin verification status, 6-digit security code, contract
/// action details, exact net XPI and token balance changes, network fee, and
/// local script validation status before signing.
class RelayContractCallApprovalSheet extends StatelessWidget {
  const RelayContractCallApprovalSheet({
    super.key,
    required this.session,
    required this.summary,
    required this.onDecision,
  });

  final ActiveRelaySession session;
  final RelayContractCallSummary summary;
  final ValueChanged<bool> onDecision;

  bool get _isUnverified =>
      summary.originAttestation is UnverifiedRelayedOrigin;

  Widget _buildOriginAttestationBadge(OriginAttestation attestation) {
    return switch (attestation) {
      DomainAttestedOrigin(:final origin) => Container(
        key: const ValueKey('relay-contract-verified-origin-badge'),
        padding: const EdgeInsets.symmetric(
          horizontal: LotusTokens.space3,
          vertical: LotusTokens.space2,
        ),
        decoration: BoxDecoration(
          color: LotusTokens.darkSemanticSuccessBg,
          borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
          border: Border.all(color: LotusTokens.darkSemanticSuccessBorder),
        ),
        child: Row(
          children: [
            const Icon(
              Icons.verified_rounded,
              size: 16,
              color: LotusTokens.darkSemanticSuccess,
            ),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                'Verified domain: $origin',
                style: const TextStyle(
                  color: LotusTokens.darkSemanticSuccessText,
                  fontSize: LotusTokens.fontSizeXs,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
        ),
      ),
      BrowserAttestedOrigin(:final origin) => Container(
        key: const ValueKey('relay-contract-verified-origin-badge'),
        padding: const EdgeInsets.symmetric(
          horizontal: LotusTokens.space3,
          vertical: LotusTokens.space2,
        ),
        decoration: BoxDecoration(
          color: LotusTokens.darkSemanticSuccessBg,
          borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
          border: Border.all(color: LotusTokens.darkSemanticSuccessBorder),
        ),
        child: Row(
          children: [
            const Icon(
              Icons.verified_rounded,
              size: 16,
              color: LotusTokens.darkSemanticSuccess,
            ),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                'Verified origin: $origin',
                style: const TextStyle(
                  color: LotusTokens.darkSemanticSuccessText,
                  fontSize: LotusTokens.fontSizeXs,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
        ),
      ),
      UnverifiedRelayedOrigin(:final claimedOrigin) => Container(
        key: const ValueKey('relay-contract-unverified-origin-badge'),
        padding: const EdgeInsets.symmetric(
          horizontal: LotusTokens.space3,
          vertical: LotusTokens.space2,
        ),
        decoration: BoxDecoration(
          color: LotusTokens.darkSemanticWarningBg,
          borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
          border: Border.all(color: LotusTokens.darkSemanticWarningBorder),
        ),
        child: Row(
          children: [
            const Icon(
              Icons.warning_amber_rounded,
              size: 16,
              color: LotusTokens.darkSemanticWarning,
            ),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                claimedOrigin != null && claimedOrigin.isNotEmpty
                    ? 'Unverified remote site (claims ${_siteWords(claimedOrigin)})'
                    : 'Unverified remote site',
                style: const TextStyle(
                  color: LotusTokens.darkSemanticWarningText,
                  fontSize: LotusTokens.fontSizeXs,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
        ),
      ),
    };
  }

  @override
  Widget build(BuildContext context) {
    final netXpiColor = summary.xpiDeltaAtoms.isNegative
        ? LotusTokens.darkSemanticWarningText
        : summary.xpiDeltaAtoms > BigInt.zero
        ? LotusTokens.darkSemanticSuccessText
        : LotusTokens.darkInkPrimary;

    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(
          LotusTokens.space5,
          LotusTokens.space3,
          LotusTokens.space5,
          LotusTokens.space5,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: LotusTokens.space4),
                decoration: BoxDecoration(
                  color: LotusTokens.darkBorderStrong,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                ),
              ),
            ),
            Row(
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: BoxDecoration(
                    color: _isUnverified
                        ? LotusTokens.darkSemanticWarningBg
                        : LotusTokens.darkSemanticSuccessBg,
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    border: Border.all(
                      color: _isUnverified
                          ? LotusTokens.darkSemanticWarningBorder
                          : LotusTokens.darkSemanticSuccessBorder,
                    ),
                  ),
                  child: Icon(
                    _isUnverified
                        ? Icons.warning_amber_rounded
                        : Icons.verified_user_rounded,
                    color: _isUnverified
                        ? LotusTokens.darkSemanticWarning
                        : LotusTokens.darkSemanticSuccess,
                    size: 22,
                  ),
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        summary.resolvedActionTitle,
                        key: const ValueKey('relay-contract-title'),
                        style: const TextStyle(
                          color: LotusTokens.darkInkPrimary,
                          fontSize: LotusTokens.fontSizeLg,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'The site calls itself ${_siteWords(summary.displayName)} · Code ${summary.sasDisplay}',
                        style: const TextStyle(
                          color: LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeXs,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: LotusTokens.space4),
            _buildOriginAttestationBadge(summary.originAttestation),
            if (summary.vmValidated) ...[
              const SizedBox(height: LotusTokens.space2),
              Container(
                key: const ValueKey('relay-contract-validated-badge'),
                padding: const EdgeInsets.symmetric(
                  horizontal: LotusTokens.space3,
                  vertical: LotusTokens.space2,
                ),
                decoration: BoxDecoration(
                  color: LotusTokens.darkSemanticSuccessBg,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                  border: Border.all(
                    color: LotusTokens.darkSemanticSuccessBorder,
                  ),
                ),
                child: const Row(
                  children: [
                    Icon(
                      Icons.check_circle_outline_rounded,
                      size: 16,
                      color: LotusTokens.darkSemanticSuccess,
                    ),
                    SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        'Transaction rules and balance changes verified on device',
                        style: TextStyle(
                          color: LotusTokens.darkSemanticSuccessText,
                          fontSize: LotusTokens.fontSizeXs,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: LotusTokens.space3),
            Container(
              padding: const EdgeInsets.all(LotusTokens.space4),
              decoration: BoxDecoration(
                color: LotusTokens.darkSurfacePaper,
                borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                border: Border.all(color: LotusTokens.darkBorderDefault),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Net Balance Changes',
                    style: TextStyle(
                      color: LotusTokens.darkInkMuted,
                      fontSize: LotusTokens.fontSizeXs,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space2),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text(
                        'XPI',
                        style: TextStyle(
                          color: LotusTokens.darkInkSecondary,
                          fontSize: LotusTokens.fontSizeBase,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      Text(
                        _formatSignedXpi(summary.xpiDeltaAtoms),
                        key: const ValueKey('relay-contract-net-xpi'),
                        style: TextStyle(
                          color: netXpiColor,
                          fontSize: LotusTokens.fontSizeBase,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                  for (final delta in summary.tokenDeltas) ...[
                    const SizedBox(height: LotusTokens.space2),
                    Builder(
                      builder: (_) {
                        final tidLower = delta.tokenId.toLowerCase();
                        final VerifiedTokenMetadata? meta =
                            summary.tokenMetadataById[tidLower];
                        final isNftContext = summary.nftTokenIds.any(
                          (id) => id.toLowerCase() == tidLower,
                        );
                        final rawRowLabel = meta != null
                            ? ((meta.isNft || meta.standard == 'LRC-721')
                                  ? (meta.name ??
                                        meta.symbol ??
                                        'Token ${shortTokenIdLabel(delta.tokenId)}')
                                  : (meta.symbol ??
                                        meta.name ??
                                        'Token ${shortTokenIdLabel(delta.tokenId)}'))
                            : 'Token ${shortTokenIdLabel(delta.tokenId)}';
                        final shortId = shortTokenIdLabel(delta.tokenId);
                        final rowLabel = meta != null
                            ? disambiguateTokenLabel(rawRowLabel, delta.tokenId)
                            : rawRowLabel;
                        final showShortIdSubtitle =
                            meta != null && !rowLabel.contains(shortId);
                        final deltaText = formatSignedTokenDeltaPlain(
                          delta.deltaAtoms,
                          delta.tokenId,
                          metadata: meta,
                          isNftContext: isNftContext,
                        );
                        return Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Flexible(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    rowLabel,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      color: LotusTokens.darkInkSecondary,
                                      fontSize: LotusTokens.fontSizeSm,
                                    ),
                                  ),
                                  if (showShortIdSubtitle)
                                    Text(
                                      shortId,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(
                                        color: LotusTokens.darkInkMuted,
                                        fontSize: LotusTokens.fontSizeXs,
                                        fontFamily: 'monospace',
                                      ),
                                    ),
                                ],
                              ),
                            ),
                            const SizedBox(width: LotusTokens.space2),
                            Flexible(
                              child: Text(
                                deltaText,
                                textAlign: TextAlign.end,
                                style: TextStyle(
                                  color: delta.deltaAtoms.isNegative
                                      ? LotusTokens.darkSemanticWarningText
                                      : LotusTokens.darkSemanticSuccessText,
                                  fontSize: LotusTokens.fontSizeSm,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                          ],
                        );
                      },
                    ),
                  ],
                  for (final term in summary.terms) ...[
                    const SizedBox(height: LotusTokens.space2),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Flexible(
                          child: Text(
                            term.label,
                            style: TextStyle(
                              color: term.warning
                                  ? LotusTokens.darkSemanticWarningText
                                  : LotusTokens.darkInkSecondary,
                              fontSize: LotusTokens.fontSizeSm,
                            ),
                          ),
                        ),
                        const SizedBox(width: LotusTokens.space2),
                        Flexible(
                          child: Text(
                            term.value,
                            textAlign: TextAlign.end,
                            style: TextStyle(
                              color: term.warning
                                  ? LotusTokens.darkSemanticWarningText
                                  : LotusTokens.darkInkPrimary,
                              fontSize: LotusTokens.fontSizeSm,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                  if (summary.contractContinuationAtoms > BigInt.zero) ...[
                    const SizedBox(height: LotusTokens.space2),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          summary.mode == 'fund' ||
                                  summary.contractInputCount == 0
                              ? 'Locked in contract'
                              : 'Kept in contract',
                          style: const TextStyle(
                            color: LotusTokens.darkInkMuted,
                            fontSize: LotusTokens.fontSizeXs,
                          ),
                        ),
                        Text(
                          '${atomsToXpi(summary.contractContinuationAtoms)} XPI',
                          style: const TextStyle(
                            color: LotusTokens.darkInkSecondary,
                            fontSize: LotusTokens.fontSizeXs,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                  ],
                  const Divider(
                    height: LotusTokens.space4,
                    color: LotusTokens.darkBorderDefault,
                  ),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text(
                        'Network fee',
                        style: TextStyle(
                          color: LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeXs,
                        ),
                      ),
                      Text(
                        '${atomsToXpi(summary.feeAtoms)} XPI',
                        key: const ValueKey('relay-contract-fee'),
                        style: const TextStyle(
                          color: LotusTokens.darkInkSecondary,
                          fontSize: LotusTokens.fontSizeXs,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                  if (summary.memo != null) ...[
                    const SizedBox(height: LotusTokens.space2),
                    Text(
                      'Note from the site: ${summary.memo!}',
                      style: const TextStyle(
                        color: LotusTokens.darkInkMuted,
                        fontSize: LotusTokens.fontSizeXs,
                      ),
                    ),
                  ],
                  const SizedBox(height: LotusTokens.space2),
                  Material(
                    type: MaterialType.transparency,
                    child: Theme(
                      data: Theme.of(
                        context,
                      ).copyWith(dividerColor: Colors.transparent),
                      child: ExpansionTile(
                        key: const ValueKey('relay-contract-details'),
                        tilePadding: EdgeInsets.zero,
                        childrenPadding: const EdgeInsets.only(
                          top: LotusTokens.space1,
                        ),
                        dense: true,
                        title: const Text(
                          'Details',
                          style: TextStyle(
                            color: LotusTokens.darkInkMuted,
                            fontSize: LotusTokens.fontSizeXs,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        children: [
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              const Text(
                                'Contract',
                                style: TextStyle(
                                  color: LotusTokens.darkInkMuted,
                                  fontSize: LotusTokens.fontSizeXs,
                                ),
                              ),
                              Flexible(
                                child: Text(
                                  summary.resolvedContractDetailLabel,
                                  key: const ValueKey('relay-contract-action'),
                                  textAlign: TextAlign.end,
                                  style: const TextStyle(
                                    color: LotusTokens.darkInkSecondary,
                                    fontSize: LotusTokens.fontSizeXs,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          if (summary.contractRoot.isNotEmpty) ...[
                            const SizedBox(height: LotusTokens.space1),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                const Text(
                                  'Branch root',
                                  style: TextStyle(
                                    color: LotusTokens.darkInkMuted,
                                    fontSize: LotusTokens.fontSizeXs,
                                  ),
                                ),
                                Text(
                                  shortTokenIdLabel(summary.contractRoot),
                                  style: const TextStyle(
                                    color: LotusTokens.darkInkSecondary,
                                    fontSize: LotusTokens.fontSizeXs,
                                    fontFamily: 'monospace',
                                  ),
                                ),
                              ],
                            ),
                          ],
                          for (final delta in summary.tokenDeltas) ...[
                            const SizedBox(height: LotusTokens.space1),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                const Text(
                                  'Token ID',
                                  style: TextStyle(
                                    color: LotusTokens.darkInkMuted,
                                    fontSize: LotusTokens.fontSizeXs,
                                  ),
                                ),
                                Text(
                                  shortTokenIdLabel(delta.tokenId),
                                  style: const TextStyle(
                                    color: LotusTokens.darkInkSecondary,
                                    fontSize: LotusTokens.fontSizeXs,
                                    fontFamily: 'monospace',
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: LotusTokens.space5),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    key: const ValueKey('relay-contract-deny'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: LotusTokens.darkInkSecondary,
                      side: const BorderSide(
                        color: LotusTokens.darkBorderStrong,
                      ),
                      shape: const StadiumBorder(),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: () {
                      HapticFeedback.lightImpact();
                      onDecision(false);
                    },
                    child: const Text('Deny'),
                  ),
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: ElevatedButton(
                    key: const ValueKey('relay-contract-approve'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: LotusTokens.darkAccentPrimary,
                      foregroundColor: LotusTokens.darkInkOnAccent,
                      shape: const StadiumBorder(),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: () {
                      HapticFeedback.lightImpact();
                      onDecision(true);
                    },
                    child: const Text(
                      'Approve',
                      style: TextStyle(fontWeight: FontWeight.w700),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Presents [RelayContractCallApprovalSheet] in a modal bottom sheet and
/// returns `true` only if the user explicitly approves.
Future<bool> showRelayContractCallApprovalSheet(
  BuildContext context,
  ActiveRelaySession session,
  RelayContractCallSummary summary,
) async {
  final decision = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    backgroundColor: LotusTokens.darkSurfaceElevated,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(LotusTokens.radiusXl),
      ),
    ),
    builder: (sheetContext) => RelayContractCallApprovalSheet(
      session: session,
      summary: summary,
      onDecision: (approved) => Navigator.of(sheetContext).pop(approved),
    ),
  );
  return decision == true;
}
