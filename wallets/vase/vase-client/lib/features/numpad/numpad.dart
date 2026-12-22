import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/numpad/key_widget.dart';
import 'package:vase/features/numpad/numpad_model.dart';

enum KeyValue {
  // ignore: constant_identifier_names
  Zero,
  // ignore: constant_identifier_names
  One,
  // ignore: constant_identifier_names
  Two,
  // ignore: constant_identifier_names
  Three,
  // ignore: constant_identifier_names
  Four,
  // ignore: constant_identifier_names
  Five,
  // ignore: constant_identifier_names
  Six,
  // ignore: constant_identifier_names
  Seven,
  // ignore: constant_identifier_names
  Eight,
  // ignore: constant_identifier_names
  Nine,
  // ignore: constant_identifier_names
  Period,
  // ignore: constant_identifier_names
  Back,
  add,
  subtract,
  multiply,
  divide,
  clear,
  equals,
}

extension KeyValueExts on KeyValue {
  String get value {
    switch (this) {
      case KeyValue.Zero:
        return '0';
      case KeyValue.One:
        return '1';
      case KeyValue.Two:
        return '2';
      case KeyValue.Three:
        return '3';
      case KeyValue.Four:
        return '4';
      case KeyValue.Five:
        return '5';
      case KeyValue.Six:
        return '6';
      case KeyValue.Seven:
        return '7';
      case KeyValue.Eight:
        return '8';
      case KeyValue.Nine:
        return '9';
      case KeyValue.Period:
        return '.';
      case KeyValue.Back:
        return '<';
      case KeyValue.add:
        return '+';
      case KeyValue.subtract:
        return '−';
      case KeyValue.multiply:
        return '×';
      case KeyValue.divide:
        return '÷';
      case KeyValue.clear:
        return 'AC';
      case KeyValue.equals:
        return '=';
    }
  }

  KeyTone get tone {
    switch (this) {
      case KeyValue.add:
      case KeyValue.subtract:
      case KeyValue.multiply:
      case KeyValue.divide:
        return KeyTone.operator;
      case KeyValue.Back:
      case KeyValue.clear:
        return KeyTone.utility;
      case KeyValue.equals:
        return KeyTone.operator;
      default:
        return KeyTone.digit;
    }
  }
}

final List<List<KeyValue>> rows = [
  [KeyValue.Seven, KeyValue.Eight, KeyValue.Nine, KeyValue.divide],
  [KeyValue.Four, KeyValue.Five, KeyValue.Six, KeyValue.multiply],
  [KeyValue.One, KeyValue.Two, KeyValue.Three, KeyValue.subtract],
  [KeyValue.Period, KeyValue.Zero, KeyValue.Back, KeyValue.add],
  [KeyValue.clear, KeyValue.equals],
];

class NumpadWidget extends StatelessWidget {
  const NumpadWidget({super.key, required this.controller});

  final AnimationController controller;

  void _vibrateError() async {
    controller.forward(from: 0);
    await HapticFeedback.heavyImpact();
  }

  void Function() _handleClick(NumpadModel model, KeyValue key) => () {
    bool accepted;
    if (key == KeyValue.Back) {
      accepted = model.removeLast();
    } else if (key == KeyValue.equals) {
      accepted = model.evaluate();
    } else if (key == KeyValue.clear) {
      model.clear();
      accepted = true;
    } else {
      accepted = model.addValue(key.value);
    }
    if (accepted) {
      HapticFeedback.lightImpact();
    } else {
      _vibrateError();
    }
  };

  @override
  Widget build(BuildContext context) {
    final model = context.watch<NumpadModel>();
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final row in rows)
          Row(
            children: [
              for (final col in row)
                Expanded(
                  flex: col == KeyValue.equals ? 3 : 1,
                  child: KeyWidget(
                    onPressed: _handleClick(model, col),
                    label: col.value,
                    tone: col.tone,
                    wide: col == KeyValue.equals,
                  ),
                ),
            ],
          ),
      ],
    );
  }
}
