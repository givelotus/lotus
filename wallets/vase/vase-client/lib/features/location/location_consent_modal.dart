import 'package:flutter/material.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/location/coarse_location.dart';

/// Displays the pre-prompt consent modal before requesting OS location access.
/// Returns `true` when the user taps **Approve**, `false` when they tap **Deny**,
/// or `null` if dismissed.
Future<bool?> showCoarseLocationConsentModal(BuildContext context) {
  return showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (context) => const CoarseLocationConsentDialog(),
  );
}

class CoarseLocationConsentDialog extends StatelessWidget {
  const CoarseLocationConsentDialog({super.key});

  @override
  Widget build(BuildContext context) {
    return Dialog(
      backgroundColor: LotusTokens.darkSurfacePaper,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(LotusTokens.radiusXl),
        side: const BorderSide(color: LotusTokens.darkBorderDefault),
      ),
      child: Padding(
        padding: const EdgeInsets.all(LotusTokens.space6),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 52,
                height: 52,
                decoration: BoxDecoration(
                  color: LotusTokens.darkAccentBg,
                  shape: BoxShape.circle,
                  border: Border.all(color: LotusTokens.darkAccentBorder),
                ),
                child: const Icon(
                  Icons.shield_outlined,
                  color: LotusTokens.darkAccentPrimary,
                  size: 26,
                ),
              ),
            ),
            const SizedBox(height: LotusTokens.space4),
            const Text(
              'Coarse Location & Notifications',
              textAlign: TextAlign.center,
              style: TextStyle(
                color: LotusTokens.darkInkPrimary,
                fontSize: LotusTokens.fontSizeLg,
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: LotusTokens.space3),
            const Text(
              coarseLocationConsentMessage,
              textAlign: TextAlign.center,
              style: TextStyle(
                color: LotusTokens.darkInkSecondary,
                fontSize: LotusTokens.fontSizeSm,
                height: 1.45,
              ),
            ),
            const SizedBox(height: LotusTokens.space6),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    key: const Key('coarse-location-deny'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: LotusTokens.darkInkSecondary,
                      side: const BorderSide(
                        color: LotusTokens.darkBorderStrong,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusPill,
                        ),
                      ),
                      padding: const EdgeInsets.symmetric(
                        vertical: LotusTokens.space3,
                      ),
                    ),
                    onPressed: () => Navigator.of(context).pop(false),
                    child: const Text('Deny'),
                  ),
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: FilledButton(
                    key: const Key('coarse-location-approve'),
                    style: FilledButton.styleFrom(
                      backgroundColor: LotusTokens.darkAccentPrimary,
                      foregroundColor: LotusTokens.darkInkOnAccent,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusPill,
                        ),
                      ),
                      padding: const EdgeInsets.symmetric(
                        vertical: LotusTokens.space3,
                      ),
                    ),
                    onPressed: () => Navigator.of(context).pop(true),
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
