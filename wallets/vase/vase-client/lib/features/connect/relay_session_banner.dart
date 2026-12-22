import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/utils/currency.dart';

/// Persistent top banner displayed whenever a `lotus-relay/v1` remote session
/// is active.
///
/// Surfaces:
/// - Connection status + [OriginAttestation] indicator (verified vs amber
///   "Unverified remote site" warning)
/// - 6-digit SAS code and optional remaining allowance
/// - Optional `wakelock_plus` toggle ("Keep screen awake while connected for
///   cross-device play")
/// - 1-tap **Revoke** button
class RelaySessionBanner extends StatelessWidget {
  const RelaySessionBanner({super.key, this.manager});

  final RelaySessionManager? manager;

  @override
  Widget build(BuildContext context) {
    final resolved = manager ?? Provider.of<RelaySessionManager?>(context);
    if (resolved == null) return const SizedBox.shrink();

    return ListenableBuilder(
      listenable: resolved,
      builder: (context, _) {
        final session = resolved.activeSession;
        if (session == null) return const SizedBox.shrink();

        final isUnverified = session.isUnverified;
        final isReconnecting = session.state == RelaySessionState.reconnecting;
        final allowance = session.allowance;

        return Material(
          key: const ValueKey('relay-session-banner'),
          color: isUnverified
              ? LotusTokens.darkSemanticWarningBg
              : LotusTokens.darkSurfaceElevated,
          child: SafeArea(
            bottom: false,
            child: Container(
              padding: const EdgeInsets.symmetric(
                horizontal: LotusTokens.space3,
                vertical: LotusTokens.space2,
              ),
              decoration: BoxDecoration(
                border: Border(
                  bottom: BorderSide(
                    color: isUnverified
                        ? LotusTokens.darkSemanticWarningBorder
                        : LotusTokens.darkBorderStrong,
                  ),
                ),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Container(
                        width: 8,
                        height: 8,
                        margin: const EdgeInsets.only(right: 8),
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: isReconnecting
                              ? LotusTokens.darkSemanticWarning
                              : LotusTokens.darkSemanticSuccess,
                        ),
                      ),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Flexible(
                                  child: Text(
                                    session.displayName,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      color: LotusTokens.darkInkPrimary,
                                      fontSize: LotusTokens.fontSizeSm,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 6),
                                Text(
                                  'SAS ${session.sasDisplay}',
                                  key: const ValueKey('relay-banner-sas'),
                                  style: const TextStyle(
                                    color: LotusTokens.darkInkSecondary,
                                    fontSize: LotusTokens.fontSizeXs,
                                    fontFamily: 'monospace',
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 2),
                            Row(
                              children: [
                                Icon(
                                  isUnverified
                                      ? Icons.warning_amber_rounded
                                      : Icons.verified_rounded,
                                  size: 13,
                                  color: isUnverified
                                      ? LotusTokens.darkSemanticWarning
                                      : LotusTokens.darkSemanticSuccess,
                                ),
                                const SizedBox(width: 4),
                                Flexible(
                                  child: Text(
                                    isUnverified
                                        ? 'Unverified remote site'
                                        : 'Verified domain',
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      color: isUnverified
                                          ? LotusTokens.darkSemanticWarningText
                                          : LotusTokens.darkSemanticSuccessText,
                                      fontSize: 11,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                                if (allowance != null) ...[
                                  const SizedBox(width: 8),
                                  Text(
                                    '· ${formatAmount(amount: allowance.remainingAtoms)} left',
                                    style: const TextStyle(
                                      color: LotusTokens.darkInkMuted,
                                      fontSize: 11,
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: LotusTokens.space2),
                      TextButton(
                        key: const ValueKey('relay-banner-revoke'),
                        style: TextButton.styleFrom(
                          backgroundColor: LotusTokens.darkSemanticDangerBg,
                          foregroundColor: LotusTokens.darkSemanticDangerText,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 6,
                          ),
                          minimumSize: Size.zero,
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          shape: const StadiumBorder(),
                        ),
                        onPressed: () {
                          HapticFeedback.lightImpact();
                          unawaited(
                            resolved.revokeAll(reason: 'user_revoked'),
                          );
                        },
                        child: const Text(
                          'Revoke',
                          style: TextStyle(
                            fontSize: LotusTokens.fontSizeXs,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Row(
                    children: [
                      const Icon(
                        Icons.wb_sunny_outlined,
                        size: 14,
                        color: LotusTokens.darkInkMuted,
                      ),
                      const SizedBox(width: 6),
                      const Expanded(
                        child: Text(
                          'Keep screen awake while connected for cross-device play',
                          style: TextStyle(
                            color: LotusTokens.darkInkMuted,
                            fontSize: 11,
                          ),
                        ),
                      ),
                      SizedBox(
                        height: 24,
                        child: Switch(
                          key: const ValueKey('relay-banner-wakelock'),
                          value: resolved.keepAwakeEnabled,
                          activeThumbColor: LotusTokens.darkAccentPrimary,
                          materialTapTargetSize:
                              MaterialTapTargetSize.shrinkWrap,
                          onChanged: (value) {
                            HapticFeedback.selectionClick();
                            unawaited(resolved.setKeepAwake(value));
                          },
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
