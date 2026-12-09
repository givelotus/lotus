import 'package:flutter/material.dart';
import 'package:vase/config/lotus_tokens.dart';

enum KeyTone { digit, operator, utility, primary }

class KeyWidgetOptions {
  final String label;
  final void Function() onPressed;
  final KeyTone tone;

  KeyWidgetOptions({
    required this.label,
    required this.onPressed,
    this.tone = KeyTone.digit,
  });
}

class KeyWidget extends StatelessWidget {
  final String label;
  final void Function() onPressed;
  final KeyTone tone;
  final bool wide;

  const KeyWidget({
    Key? key,
    required this.label,
    required this.onPressed,
    this.tone = KeyTone.digit,
    this.wide = false,
  }) : super(key: key);

  @override
  Widget build(BuildContext context) {
    final Color background;
    final Color foreground;
    final Color borderColor;
    final double fontSize;

    switch (tone) {
      case KeyTone.primary:
        background = LotusTokens.darkAccentPrimary;
        foreground = LotusTokens.darkInkOnAccent;
        borderColor = LotusTokens.darkAccentPrimary;
        fontSize = 28;
      case KeyTone.operator:
        background = LotusTokens.darkAccentBg;
        foreground = LotusTokens.darkAccentPrimary;
        borderColor = LotusTokens.darkAccentBorder;
        fontSize = 28;
      case KeyTone.utility:
        background = LotusTokens.darkSurfaceSubtle;
        foreground = LotusTokens.darkInkSecondary;
        borderColor = LotusTokens.darkBorderDefault;
        fontSize = 20;
      case KeyTone.digit:
        background = LotusTokens.darkSurfacePaper;
        foreground = LotusTokens.darkInkPrimary;
        borderColor = LotusTokens.darkBorderDefault;
        fontSize = 28;
    }

    return Padding(
      padding: const EdgeInsets.all(4),
      child: SizedBox(
        height: 56,
        child: TextButton(
          style: TextButton.styleFrom(
            backgroundColor: background,
            foregroundColor: foreground,
            minimumSize: Size(wide ? 120 : 56, 56),
            padding: const EdgeInsets.symmetric(horizontal: 12),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(
                wide ? LotusTokens.radiusPill : LotusTokens.radiusLg,
              ),
              side: BorderSide(color: borderColor, width: 1),
            ),
          ),
          onPressed: onPressed,
          child: Text(
            label,
            style: TextStyle(
              color: foreground,
              fontSize: fontSize,
              fontWeight: FontWeight.w700,
              letterSpacing: tone == KeyTone.primary ? 0.6 : 0,
            ),
          ),
        ),
      ),
    );
  }
}
