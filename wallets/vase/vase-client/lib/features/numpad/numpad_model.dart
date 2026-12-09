import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';
import 'package:vase/utils/currency.dart';

const maxIntegerDigits = 19;
const maxLength = maxIntegerDigits + 1 + lotusFractionDigits;
const maxRpnStackDepth = 8;

const _arithmeticOps = {'+', '−', '×', '÷'};

/// True HP RPN calculator model with exact rational arithmetic on the stack
/// and explicit `liftOnDigit` / `replaceOnDigit` stack-lift semantics.
///
/// Never auto-evaluates `=` after two operations; supports arbitrary multi-step
/// RPN expressions such as `3 ENTER 4 + 2 × 1 −` -> `13`.
class NumpadModel extends ChangeNotifier {
  final List<_Fraction> _stack = [];
  final List<String> _tape = [];

  String _entry = '0';
  _Fraction? _exactEntry;
  bool _replaceOnDigit = true;
  bool _liftOnDigit = false;
  String? _error;

  /// Legacy infix mode is only active when an external caller explicitly invokes
  /// `setExpression` with an infix string (e.g. `'1+2*3'`). Any RPN action
  /// (`enter`, `swap`, `clear`, `setValue`) returns to native RPN mode.
  String? _legacyInfix;

  bool get liftOnDigit => _liftOnDigit;
  bool get replaceOnDigit => _replaceOnDigit;
  int get stackDepth => _stack.length;

  UnmodifiableListView<String> get stackDisplay =>
      UnmodifiableListView(_stack.map(_formatFraction));

  UnmodifiableListView<String> get tape => UnmodifiableListView(_tape);

  String get expression {
    if (_legacyInfix != null) return _legacyInfix!;
    if (_tape.isEmpty) return _entry.isEmpty ? '0' : _entry;
    if (_replaceOnDigit || _liftOnDigit) return _tape.join(' ');
    return _entry.isEmpty ? _tape.join(' ') : '${_tape.join(' ')} $_entry';
  }

  UnmodifiableListView<String> get items =>
      UnmodifiableListView(value.split(''));

  String get value {
    if (_legacyInfix != null) {
      if (!_legacyInfix!.contains(RegExp(r'[+*/-]'))) return _legacyInfix!;
      final result = _calculateInfix(_legacyInfix!)?.units;
      if (result != null) return satsToLotus(result);
      if (RegExp(r'[+*/-]$').hasMatch(_legacyInfix!)) {
        final trimmed = _legacyInfix!.substring(0, _legacyInfix!.length - 1);
        final prev = _calculateInfix(trimmed)?.units;
        return prev == null ? '0' : satsToLotus(prev);
      }
      return '0';
    }
    if (_entry.isEmpty) return '0';
    return _entry;
  }

  BigInt? get amount {
    if (error != null) return null;
    if (_legacyInfix != null) return _calculateInfix(_legacyInfix!)?.units;
    final current = _currentFraction();
    return current?.units;
  }

  String? get error {
    if (_legacyInfix != null) {
      if (RegExp(r'[+*/-]$').hasMatch(_legacyInfix!)) {
        return 'Complete the expression';
      }
      final result = _calculateInfix(_legacyInfix!);
      if (result == null) return 'Cannot divide by zero';
      if (result.numerator < BigInt.zero) return 'Amount cannot be negative';
      if (result.units == null) {
        return 'Result must be exact to $lotusFractionDigits decimals';
      }
      return null;
    }
    if (_error != null) return _error;
    final current = _currentFraction();
    if (current == null) return 'Enter a valid amount';
    if (current.numerator < BigInt.zero) return 'Amount cannot be negative';
    if (current.units == null) {
      return 'Result must be exact to $lotusFractionDigits decimals';
    }
    return null;
  }

  _Fraction? _currentFraction() {
    if (_exactEntry != null) return _exactEntry;
    final text = _entry.trim();
    if (text.isEmpty || text == '.') return _Fraction.zero;
    return _Fraction.tryDecimal(text);
  }

  void setValue(String rawValue) {
    final normalized = normalizeLotusInput(rawValue);
    _checkOperand(normalized);
    _legacyInfix = null;
    _stack.clear();
    _tape.clear();
    _entry = normalized;
    _exactEntry = null;
    _replaceOnDigit = normalized == '0';
    _liftOnDigit = false;
    _error = null;
    notifyListeners();
  }

  /// Sets an expression externally. Accepts either space-separated RPN tokens
  /// (e.g. `'3 4 + 2 * 1 -'`) or historical infix expressions (`'8-2+3*4'`).
  void setExpression(String expression) {
    final normalized = _normalize(expression).trim();
    if (normalized.isEmpty || normalized.length > 256) {
      throw const FormatException('Invalid expression');
    }

    // Check for space-separated RPN expression first (must contain whitespace).
    if (normalized.contains(RegExp(r'\s+'))) {
      final tokens = normalized.split(RegExp(r'\s+'));
      final temp = NumpadModel();
      for (final token in tokens) {
        if (token.isEmpty) continue;
        if (token == 'ENTER' || token == '↵') {
          if (!temp.enter()) throw const FormatException('Invalid RPN token');
        } else if (token == '⇅' || token == 'SWAP') {
          if (!temp.swap()) throw const FormatException('Invalid RPN swap');
        } else if (_isOp(token)) {
          if (!temp.applyOp(token)) {
            throw const FormatException('Invalid RPN operator');
          }
        } else if (RegExp(r'^\d+(?:\.\d*)?$').hasMatch(token)) {
          _checkOperand(token);
          if (temp._entry != '0' || !temp._replaceOnDigit) {
            temp.enter();
          }
          temp._entry = token;
          temp._exactEntry = null;
          temp._replaceOnDigit = false;
          temp._liftOnDigit = false;
        } else {
          throw const FormatException('Invalid RPN token');
        }
      }
      _legacyInfix = null;
      _stack
        ..clear()
        ..addAll(temp._stack);
      _tape
        ..clear()
        ..addAll(temp._tape);
      _entry = temp._entry;
      _exactEntry = temp._exactEntry;
      _replaceOnDigit = temp._replaceOnDigit;
      _liftOnDigit = temp._liftOnDigit;
      _error = temp._error;
      notifyListeners();
      return;
    }

    if (!RegExp(
      r'^\d+(?:\.\d*)?(?:[+*/-]\d+(?:\.\d*)?)*[+*/-]?$',
    ).hasMatch(normalized)) {
      throw const FormatException('Invalid expression');
    }
    for (final operand in normalized.split(RegExp(r'[+*/-]'))) {
      if (operand.isNotEmpty) _checkOperand(operand);
    }
    _stack.clear();
    _tape.clear();
    _replaceOnDigit = false;
    _liftOnDigit = false;
    _exactEntry = null;
    _error = null;
    _legacyInfix = normalized;
    _entry = normalized;
    notifyListeners();
  }

  static String _normalize(String value) => value
      .replaceAll('➖', '-')
      .replaceAll('−', '-')
      .replaceAll('➕', '+')
      .replaceAll('✖️', '*')
      .replaceAll('×', '*')
      .replaceAll('➗', '/')
      .replaceAll('÷', '/');

  static String? _opSymbol(String raw) {
    final n = _normalize(raw);
    switch (n) {
      case '+':
        return '+';
      case '-':
        return '−';
      case '*':
        return '×';
      case '/':
        return '÷';
      default:
        return null;
    }
  }

  static bool _isOp(String raw) => _opSymbol(raw) != null;

  static void _checkOperand(String operand) {
    final parts = operand.split('.');
    if (parts.first.length > maxIntegerDigits ||
        (parts.length == 2 && parts.last.length > lotusFractionDigits)) {
      throw const FormatException('Amount exceeds editing precision');
    }
  }

  /// HP RPN `ENTER`: pushes the X register onto the stack and sets
  /// `replaceOnDigit = true` so the next digit replaces X without lifting again.
  bool enter() {
    if (_legacyInfix != null) {
      final result = _calculateInfix(_legacyInfix!);
      if (result == null) return false;
      _legacyInfix = null;
      _exactEntry = result;
      _entry = _formatFraction(result);
    }
    final current = _currentFraction();
    if (current == null) {
      _error = 'Enter a valid amount';
      notifyListeners();
      return false;
    }
    final formatted = _formatFraction(current);
    final evalStack = _evaluateTape(_tape);
    final alreadyOnTape =
        (_replaceOnDigit || _liftOnDigit) &&
        evalStack != null &&
        evalStack.length == _stack.length + 1 &&
        evalStack.last == current;

    _stack.add(current);
    final overflowed = _stack.length > maxRpnStackDepth;
    if (overflowed) {
      _stack.removeAt(0);
    }

    if (overflowed) {
      _tape
        ..clear()
        ..addAll(_stack.map(_formatFraction));
    } else if (!alreadyOnTape) {
      if (evalStack == null || evalStack.length != _stack.length - 1) {
        _tape
          ..clear()
          ..addAll(_stack.sublist(0, _stack.length - 1).map(_formatFraction));
      }
      _tape.add(formatted);
    }

    _entry = formatted;
    _exactEntry = current;
    _replaceOnDigit = true;
    _liftOnDigit = false;
    _error = null;
    notifyListeners();
    return true;
  }

  /// HP RPN `x⇄y`: swaps the X register and the top of the stack (Y).
  bool swap() {
    if (_legacyInfix != null || _stack.isEmpty) return false;
    final x = _currentFraction();
    if (x == null) return false;
    final y = _stack.removeLast();

    final evalStack = _evaluateTape(_tape);
    final alreadyOnTape =
        (_replaceOnDigit || _liftOnDigit) &&
        evalStack != null &&
        evalStack.length == _stack.length + 2 &&
        evalStack.last == x;
    if (evalStack == null ||
        (!alreadyOnTape && evalStack.length != _stack.length + 1)) {
      _tape
        ..clear()
        ..addAll([..._stack, y].map(_formatFraction));
    }
    if (!alreadyOnTape) {
      _tape.add(_formatFraction(x));
    }
    _tape.add('⇅');

    _stack.add(x);
    _entry = _formatFraction(y);
    _exactEntry = y;
    _replaceOnDigit = false;
    _liftOnDigit = true;
    _error = null;
    notifyListeners();
    return true;
  }

  /// Applies an RPN binary operator (`+`, `−`, `×`, `÷`) to `Y op X`.
  /// Sets `liftOnDigit = true` so typing a new number automatically lifts the
  /// result onto the stack for arbitrary multi-step RPN chains.
  bool applyOp(String rawOp) {
    final symbol = _opSymbol(rawOp);
    if (symbol == null) return false;

    if (_legacyInfix != null) {
      final n = _normalize(rawOp);
      if (_legacyInfix!.length >= 256) return false;
      if (RegExp(r'[+*/-]$').hasMatch(_legacyInfix!)) {
        _legacyInfix =
            _legacyInfix!.substring(0, _legacyInfix!.length - 1) + n;
      } else {
        _legacyInfix = '${_legacyInfix!}$n';
      }
      notifyListeners();
      return true;
    }

    if (_stack.isEmpty) {
      final x = _currentFraction();
      if (x == null || x == _Fraction.zero) {
        _error = 'Push a number with Enter first';
        notifyListeners();
        return false;
      }
      return enter();
    }

    final x = _currentFraction();
    if (x == null) {
      _error = 'Enter a valid amount';
      notifyListeners();
      return false;
    }
    final y = _stack.last;
    final result = _applyFractionOp(y, x, symbol);
    if (result == null) {
      _error = 'Cannot divide by zero';
      notifyListeners();
      return false;
    }
    if (result.numerator < BigInt.zero) {
      _error = 'Amount cannot be negative';
      notifyListeners();
      return false;
    }

    final evalStack = _evaluateTape(_tape);
    final alreadyOnTape =
        (_replaceOnDigit || _liftOnDigit) &&
        evalStack != null &&
        evalStack.length == _stack.length + 1 &&
        evalStack.last == x;
    if (evalStack == null ||
        (!alreadyOnTape && evalStack.length != _stack.length)) {
      _tape
        ..clear()
        ..addAll(_stack.map(_formatFraction));
    }
    if (!alreadyOnTape) {
      _tape.add(_formatFraction(x));
    }
    _tape.add(symbol);

    _stack.removeLast();
    _exactEntry = result;
    _entry = _formatFraction(result);
    _replaceOnDigit = false;
    _liftOnDigit = true;
    _error = null;
    notifyListeners();
    return true;
  }

  bool addValue(String key) {
    if (key == 'ENTER' || key == '↵') return enter();
    if (key == '⇅' || key == 'SWAP') return swap();
    if (key == 'AC') {
      clear();
      return true;
    }
    if (key == '=') return evaluate();

    final op = _opSymbol(key);
    if (op != null) return applyOp(op);

    final normalized = _normalize(key);
    if (!RegExp(r'^[0-9.]$').hasMatch(normalized)) return false;

    if (_legacyInfix != null) {
      final start = _legacyInfix!.lastIndexOf(RegExp(r'[+*/-]')) + 1;
      final operand = _legacyInfix!.substring(start);
      if (normalized == '.' && operand.contains('.')) return false;
      final next = operand.isEmpty && normalized == '.'
          ? '0.'
          : operand == '0' && normalized != '.'
          ? normalized
          : '$operand$normalized';
      try {
        _checkOperand(next);
      } on FormatException {
        return false;
      }
      final candidate = _legacyInfix!.substring(0, start) + next;
      if (candidate.length > 256) return false;
      _legacyInfix = candidate;
      notifyListeners();
      return true;
    }

    // Native HP RPN stack-lift semantics on digit entry.
    var nextEntry = _entry;
    if (_liftOnDigit) {
      final lifted = _currentFraction();
      if (lifted != null) {
        _stack.add(lifted);
        final overflowed = _stack.length > maxRpnStackDepth;
        if (overflowed) _stack.removeAt(0);
        if (overflowed) {
          _tape
            ..clear()
            ..addAll(_stack.map(_formatFraction));
        } else {
          final evalStack = _evaluateTape(_tape);
          if (evalStack == null || evalStack.length != _stack.length) {
            _tape
              ..clear()
              ..addAll(_stack.map(_formatFraction));
          }
        }
      }
      nextEntry = '';
      _exactEntry = null;
      _liftOnDigit = false;
      _replaceOnDigit = false;
    } else if (_replaceOnDigit) {
      nextEntry = '';
      _exactEntry = null;
      _replaceOnDigit = false;
      final evalStack = _evaluateTape(_tape);
      if (evalStack == null || evalStack.length != _stack.length) {
        _tape
          ..clear()
          ..addAll(_stack.map(_formatFraction));
      }
    }

    if (normalized == '.') {
      if (nextEntry.contains('.')) return false;
      nextEntry = nextEntry.isEmpty ? '0.' : '$nextEntry.';
    } else {
      if (nextEntry == '0') nextEntry = '';
      final candidate = '$nextEntry$normalized';
      try {
        _checkOperand(candidate);
      } on FormatException {
        return false;
      }
      nextEntry = candidate;
    }

    _entry = nextEntry;
    _exactEntry = null;
    _error = null;
    notifyListeners();
    return true;
  }

  bool evaluate() {
    final units = amount;
    if (units == null) return false;
    _legacyInfix = null;
    final exact = _Fraction(units, lotusUnit);
    _entry = satsToLotus(units);
    _exactEntry = exact;
    _replaceOnDigit = false;
    _liftOnDigit = true;
    _error = null;
    notifyListeners();
    return true;
  }

  void clear() {
    _legacyInfix = null;
    _stack.clear();
    _tape.clear();
    _entry = '0';
    _exactEntry = null;
    _replaceOnDigit = true;
    _liftOnDigit = false;
    _error = null;
    notifyListeners();
  }

  bool removeLast() {
    if (_legacyInfix != null) {
      if (_legacyInfix == '0') return false;
      _legacyInfix = _legacyInfix!.length == 1
          ? '0'
          : _legacyInfix!.substring(0, _legacyInfix!.length - 1);
      notifyListeners();
      return true;
    }

    _error = null;
    // Active digit editing: delete one character from X.
    if (!_replaceOnDigit && !_liftOnDigit && _entry.isNotEmpty && _entry != '0') {
      _exactEntry = null;
      if (_entry.length == 1) {
        _entry = _stack.isEmpty ? '0' : '';
        _replaceOnDigit = _stack.isEmpty;
      } else {
        _entry = _entry.substring(0, _entry.length - 1);
      }
      notifyListeners();
      return true;
    }

    // Rewind RPN tape/stack when post-ENTER or post-operator.
    if (_replaceOnDigit || _liftOnDigit) {
      final evalStack = _evaluateTape(_tape);
      if (_tape.isNotEmpty &&
          evalStack != null &&
          evalStack.length == _stack.length + 1) {
        final remaining = _tape.sublist(0, _tape.length - 1);
        final remEval = _evaluateTape(remaining);
        if (remaining.isEmpty || remEval == null || remEval.isEmpty) {
          clear();
          return true;
        }
        final last = remaining.last;
        if (_arithmeticOps.contains(last) || last == '⇅') {
          _stack
            ..clear()
            ..addAll(remEval.sublist(0, remEval.length - 1));
          _exactEntry = remEval.last;
          _entry = _formatFraction(remEval.last);
          _replaceOnDigit = false;
          _liftOnDigit = true;
          _tape
            ..clear()
            ..addAll(remaining);
        } else {
          _stack
            ..clear()
            ..addAll(remEval.sublist(0, remEval.length - 1));
          _exactEntry = null;
          _entry = last;
          _replaceOnDigit = false;
          _liftOnDigit = false;
          _tape
            ..clear()
            ..addAll(remaining.sublist(0, remaining.length - 1));
        }
        notifyListeners();
        return true;
      }
    }

    if (_stack.isNotEmpty) {
      final top = _stack.removeLast();
      _exactEntry = top;
      _entry = _formatFraction(top);
      _replaceOnDigit = false;
      _liftOnDigit = false;
      _tape
        ..clear()
        ..addAll(_stack.map(_formatFraction));
      notifyListeners();
      return true;
    }

    return false;
  }
}

class _Fraction {
  _Fraction._(this.numerator, this.denominator);

  factory _Fraction(BigInt numerator, BigInt denominator) {
    if (denominator == BigInt.zero) {
      throw ArgumentError('Denominator cannot be zero');
    }
    var n = numerator;
    var d = denominator;
    if (d < BigInt.zero) {
      n = -n;
      d = -d;
    }
    final g = n.abs().gcd(d);
    return _Fraction._(n ~/ g, d ~/ g);
  }

  static final zero = _Fraction._(BigInt.zero, BigInt.one);

  final BigInt numerator;
  final BigInt denominator;

  BigInt? get units {
    final scaled = numerator * lotusUnit;
    return scaled.remainder(denominator) == BigInt.zero
        ? scaled ~/ denominator
        : null;
  }

  static _Fraction decimal(String value) {
    final parts = value.split('.');
    final whole = parts.first.isEmpty ? '0' : parts.first;
    final fraction = parts.length == 2 ? parts.last : '';
    return _Fraction(
      BigInt.parse(whole + fraction),
      BigInt.from(10).pow(fraction.length),
    );
  }

  static _Fraction? tryDecimal(String value) {
    if (!RegExp(r'^\d*(?:\.\d*)?$').hasMatch(value)) return null;
    if (value.isEmpty || value == '.') return zero;
    return decimal(value);
  }

  @override
  bool operator ==(Object other) =>
      other is _Fraction &&
      other.numerator == numerator &&
      other.denominator == denominator;

  @override
  int get hashCode => Object.hash(numerator, denominator);
}

_Fraction? _applyFractionOp(_Fraction left, _Fraction right, String symbol) {
  final a = left.numerator;
  final b = left.denominator;
  final c = right.numerator;
  final d = right.denominator;
  switch (symbol) {
    case '+':
      return _Fraction(a * d + c * b, b * d);
    case '−':
    case '-':
      return _Fraction(a * d - c * b, b * d);
    case '×':
    case '*':
      return _Fraction(a * c, b * d);
    case '÷':
    case '/':
      if (c == BigInt.zero) return null;
      return _Fraction(a * d, b * c);
    default:
      return null;
  }
}

String _formatFraction(_Fraction f) {
  final u = f.units;
  if (u != null) return satsToLotus(u);
  // Display non-exact intermediate rational cleanly rounded to 6 decimals
  // while retaining the exact `_Fraction` on the stack for further steps.
  final scaled = (f.numerator * lotusUnit) ~/ f.denominator;
  return '${satsToLotus(scaled)}…';
}

List<_Fraction>? _evaluateTape(List<String> tape) {
  final stack = <_Fraction>[];
  for (final token in tape) {
    if (_arithmeticOps.contains(token)) {
      if (stack.length < 2) return null;
      final x = stack.removeLast();
      final y = stack.removeLast();
      final result = _applyFractionOp(y, x, token);
      if (result == null || result.numerator < BigInt.zero) return null;
      stack.add(result);
    } else if (token == '⇅') {
      if (stack.length < 2) return null;
      final x = stack.removeLast();
      final y = stack.removeLast();
      stack
        ..add(x)
        ..add(y);
    } else {
      final f = _Fraction.tryDecimal(token);
      if (f == null) return null;
      stack.add(f);
    }
  }
  return stack;
}

_Fraction? _calculateInfix(String expression) {
  final tokens = RegExp(
    r'\d+(?:\.\d*)?|[+*/-]',
  ).allMatches(expression).map((match) => match.group(0)!).toList();
  if (tokens.isEmpty || tokens.length.isEven) return null;
  var result = _Fraction.decimal(tokens.first);
  for (var i = 1; i < tokens.length; i += 2) {
    final right = _Fraction.decimal(tokens[i + 1]);
    final next = _applyFractionOp(result, right, tokens[i]);
    if (next == null) return null;
    result = next;
  }
  return result;
}
