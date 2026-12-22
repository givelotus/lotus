import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:vase/config/lotus_tokens.dart';

/// A single option inside a [LotusSegmentedPill].
class LotusSegmentedOption<T> {
  const LotusSegmentedOption({
    required this.value,
    required this.label,
    this.enabled = true,
  });

  final T value;
  final String label;
  final bool enabled;
}

/// Reusable animated segmented slider pill aligned with [LotusTokens].
///
/// Supports 2 or more segments with an inset Lotus purple sliding thumb,
/// haptic selection feedback, optional per-option disabled state, and clean
/// Lotus styling without Material checkmark/tonal chrome.
class LotusSegmentedPill<T> extends StatelessWidget {
  const LotusSegmentedPill({
    super.key,
    required this.options,
    required this.selected,
    required this.onChanged,
  });

  final List<LotusSegmentedOption<T>> options;
  final T selected;
  final ValueChanged<T>? onChanged;

  @override
  Widget build(BuildContext context) {
    if (options.isEmpty) return const SizedBox.shrink();
    final selectedIndex = options.indexWhere((option) => option.value == selected);
    final activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
    final alignX = options.length > 1
        ? -1.0 + (2.0 * activeIndex) / (options.length - 1)
        : 0.0;

    return Container(
      height: 44,
      padding: const EdgeInsets.all(LotusTokens.space1),
      decoration: BoxDecoration(
        color: LotusTokens.darkSurfacePaper,
        borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
        border: Border.all(color: LotusTokens.darkBorderDefault),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final segmentWidth = constraints.maxWidth / options.length;
          return Stack(
            children: [
              AnimatedAlign(
                duration: const Duration(milliseconds: 220),
                curve: Curves.easeOutCubic,
                alignment: Alignment(alignX, 0),
                child: Container(
                  width: segmentWidth,
                  height: double.infinity,
                  decoration: BoxDecoration(
                    color: LotusTokens.darkAccentPrimary,
                    borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                  ),
                ),
              ),
              Row(
                children: [
                  for (final option in options)
                    Expanded(
                      child: _SegmentItem<T>(
                        option: option,
                        selected: option.value == selected,
                        pillEnabled: onChanged != null,
                        onTap: () {
                          final handler = onChanged;
                          if (handler == null || !option.enabled) return;
                          if (option.value != selected) {
                            HapticFeedback.selectionClick();
                            handler(option.value);
                          }
                        },
                      ),
                    ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }
}

class _SegmentItem<T> extends StatelessWidget {
  const _SegmentItem({
    required this.option,
    required this.selected,
    required this.pillEnabled,
    required this.onTap,
  });

  final LotusSegmentedOption<T> option;
  final bool selected;
  final bool pillEnabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final interactive = pillEnabled && option.enabled;
    final textColor = selected
        ? LotusTokens.darkInkOnAccent
        : (interactive
              ? LotusTokens.darkInkMuted
              : LotusTokens.darkInkMuted.withValues(alpha: 0.45));

    return Semantics(
      button: true,
      selected: selected,
      enabled: interactive,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: interactive ? onTap : null,
        child: Center(
          child: Text(
            option.label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: textColor,
              fontSize: LotusTokens.fontSizeSm,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ),
    );
  }
}
