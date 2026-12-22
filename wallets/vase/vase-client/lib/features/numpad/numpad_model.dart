import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';
import 'package:vase/utils/currency.dart';

const maxIntegerDigits = 19;
const maxLength = maxIntegerDigits + 1 + lotusFractionDigits;

const _operators = {'+', '−', '×', '÷'};

/// Standard infix calculator model with exact rational arithmetic (via internal
/// shunting-yard evaluation with standard `×`/`÷` precedence over `+`/`−`).
///
/// Typing `2 + 5 × 3` displays `2 + 5 × 3` in the expression line and
/// live-evaluates to `17` in the primary hero spot. Pressing `=` collapses the
/// expression to its evaluated result idempotently (`5 = = =` stays `5`).
class NumpadModel extends ChangeNotifier {
  final List<String> _tokens = ['0'];
  bool _justEvaluated = false;

  String get expression => _tokens.join(' ');

  UnmodifiableListView<String> get items =>
      UnmodifiableListView(value.split(''));

  String get value {
    if (_tokens.length == 1) {
      return _tokens.first.isEmpty ? '0' : _tokens.first;
    }
    final evalTokens = _isOperator(_tokens.last)
        ? _tokens.sublist(0, _tokens.length - 1)
        : _tokens;
    if (evalTokens.length == 1) {
      return evalTokens.first.isEmpty ? '0' : evalTokens.first;
    }
    final result = _evaluateInfix(evalTokens);
    if (result == null) return '0';
    return _formatFraction(result);
  }

  BigInt? get amount {
    if (error != null) return null;
    if (_tokens.length == 1) {
      return _Fraction.tryDecimal(_tokens.first)?.units;
    }
    return _evaluateInfix(_tokens)?.units;
  }

  String? get error {
    if (_tokens.length == 1) {
      final current = _Fraction.tryDecimal(_tokens.first);
      if (current == null) return 'Enter a valid amount';
      if (current.numerator < BigInt.zero) return 'Amount cannot be negative';
      if (current.units == null) {
        return 'Result must be exact to $lotusFractionDigits decimals';
      }
      return null;
    }
    if (_isOperator(_tokens.last)) {
      return 'Complete the expression';
    }
    final result = _evaluateInfix(_tokens);
    if (result == null) return 'Cannot divide by zero';
    if (result.numerator < BigInt.zero) return 'Amount cannot be negative';
    if (result.units == null) {
      return 'Result must be exact to $lotusFractionDigits decimals';
    }
    return null;
  }

  void setValue(String rawValue) {
    final normalized = normalizeLotusInput(rawValue);
    _checkOperand(normalized);
    _tokens
      ..clear()
      ..add(normalized);
    _justEvaluated = false;
    notifyListeners();
  }

  /// Sets an infix expression externally (e.g. `'2 + 5 × 3'`, `'8-2+3*4'`).
  /// Malformed inputs throw [FormatException] without mutating state.
  void setExpression(String rawExpression) {
    final normalized = _normalizeExpression(rawExpression);
    if (normalized.isEmpty || normalized.length > 256) {
      throw const FormatException('Invalid expression');
    }
    final parsed = _parseInfixTokens(normalized);
    if (parsed == null || parsed.isEmpty) {
      throw const FormatException('Invalid expression');
    }
    for (var i = 0; i < parsed.length; i++) {
      final token = parsed[i];
      if (i.isEven) {
        if (_isOperator(token)) {
          throw const FormatException('Invalid expression');
        }
        _checkOperand(token);
      } else if (!_isOperator(token)) {
        throw const FormatException('Invalid expression');
      }
    }
    _tokens
      ..clear()
      ..addAll(parsed);
    _justEvaluated = false;
    notifyListeners();
  }

  bool addValue(String rawKey) {
    final key = _normalizeKey(rawKey);
    if (key.isEmpty) return false;

    if (key == 'AC' || key == 'C') {
      clear();
      return true;
    }
    if (key == '=') {
      return evaluate();
    }
    if (key == '<') {
      return removeLast();
    }
    if (_isOperator(key)) {
      return _appendOperator(key);
    }
    if (key == '.' || RegExp(r'^\d$').hasMatch(key)) {
      return _appendDigitOrDot(key);
    }
    return false;
  }

  bool _appendOperator(String op) {
    _justEvaluated = false;
    if (_isOperator(_tokens.last)) {
      if (_tokens.last == op) return true;
      _tokens[_tokens.length - 1] = op;
      notifyListeners();
      return true;
    }
    // Strip a dangling trailing decimal point before committing the operand.
    if (_tokens.last.endsWith('.')) {
      final trimmed = _tokens.last.substring(0, _tokens.last.length - 1);
      _tokens[_tokens.length - 1] = trimmed.isEmpty ? '0' : trimmed;
    }
    _tokens.add(op);
    notifyListeners();
    return true;
  }

  bool _appendDigitOrDot(String key) {
    if (_justEvaluated) {
      _justEvaluated = false;
      _tokens
        ..clear()
        ..add(key == '.' ? '0.' : key);
      notifyListeners();
      return true;
    }

    if (_isOperator(_tokens.last)) {
      _tokens.add(key == '.' ? '0.' : key);
      notifyListeners();
      return true;
    }

    final current = _tokens.last;
    if (key == '.') {
      if (current.contains('.')) return false;
      _tokens[_tokens.length - 1] = current.isEmpty ? '0.' : '$current.';
      notifyListeners();
      return true;
    }

    final String next;
    if (current == '0') {
      next = key;
    } else {
      next = '$current$key';
    }
    if (!_isValidOperand(next)) return false;
    _tokens[_tokens.length - 1] = next;
    notifyListeners();
    return true;
  }

  /// Collapses the current expression to its evaluated result.
  /// Pressing `=` repeatedly on a single valid value is an idempotent no-op.
  bool evaluate() {
    if (error != null) return false;
    final units = amount;
    if (units == null) return false;
    final formatted = satsToLotus(units);
    final changed = _tokens.length != 1 || _tokens.first != formatted;
    _tokens
      ..clear()
      ..add(formatted);
    _justEvaluated = true;
    if (changed) {
      notifyListeners();
    }
    return true;
  }

  void clear() {
    _tokens
      ..clear()
      ..add('0');
    _justEvaluated = false;
    notifyListeners();
  }

  bool removeLast() {
    _justEvaluated = false;
    if (_tokens.isEmpty) {
      _tokens.add('0');
      notifyListeners();
      return false;
    }
    final last = _tokens.last;
    if (_isOperator(last)) {
      _tokens.removeLast();
      if (_tokens.isEmpty) _tokens.add('0');
      notifyListeners();
      return true;
    }
    if (last.length > 1) {
      _tokens[_tokens.length - 1] = last.substring(0, last.length - 1);
      notifyListeners();
      return true;
    }
    if (_tokens.length > 1) {
      _tokens.removeLast();
      notifyListeners();
      return true;
    }
    if (last != '0') {
      _tokens[0] = '0';
      notifyListeners();
      return true;
    }
    return false;
  }

  static bool _isOperator(String token) => _operators.contains(token);

  static String _normalizeKey(String raw) {
    switch (raw.trim()) {
      case '-':
      case '−':
      case '➖':
        return '−';
      case '*':
      case '×':
      case '✕':
        return '×';
      case '/':
      case '÷':
        return '÷';
      case '+':
        return '+';
      case '=':
        return '=';
      case 'AC':
      case 'C':
        return 'AC';
      case '<':
        return '<';
      default:
        return raw.trim();
    }
  }

  static String _normalizeExpression(String raw) {
    return raw
        .trim()
        .replaceAll('➖', '−')
        .replaceAll('-', '−')
        .replaceAll('*', '×')
        .replaceAll('✕', '×')
        .replaceAll('/', '÷');
  }

  static List<String>? _parseInfixTokens(String normalized) {
    final compact = normalized.replaceAll(RegExp(r'\s+'), '');
    if (compact.isEmpty) return null;
    final matches = RegExp(r'\d+(?:\.\d*)?|\.\d+|[+−×÷]').allMatches(compact);
    final tokens = <String>[];
    var consumed = 0;
    for (final match in matches) {
      if (match.start != consumed) return null;
      var token = match.group(0)!;
      if (token.startsWith('.')) token = '0$token';
      tokens.add(token);
      consumed = match.end;
    }
    if (consumed != compact.length) return null;
    return tokens;
  }

  static bool _isValidOperand(String value) {
    if (!RegExp(r'^\d+(?:\.\d*)?$').hasMatch(value)) return false;
    final parts = value.split('.');
    if (parts.first.length > maxIntegerDigits) return false;
    if (parts.length == 2 && parts.last.length > lotusFractionDigits) {
      return false;
    }
    return true;
  }

  static void _checkOperand(String value) {
    if (!_isValidOperand(value)) {
      throw const FormatException('Invalid operand');
    }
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

int _precedence(String op) {
  switch (op) {
    case '×':
    case '÷':
      return 2;
    case '+':
    case '−':
      return 1;
    default:
      return 0;
  }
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
      return _Fraction(a * d - c * b, b * d);
    case '×':
      return _Fraction(a * c, b * d);
    case '÷':
      if (c == BigInt.zero) return null;
      return _Fraction(a * d, b * c);
    default:
      return null;
  }
}

/// Evaluates an infix token list using shunting-yard to RPN with standard
/// operator precedence (`×`/`÷` before `+`/`−`, left-associative) and exact
/// rational [_Fraction] arithmetic.
_Fraction? _evaluateInfix(List<String> tokens) {
  if (tokens.isEmpty || tokens.length.isEven) return null;
  final output = <Object>[];
  final ops = <String>[];

  for (var i = 0; i < tokens.length; i++) {
    final token = tokens[i];
    if (i.isEven) {
      final num = _Fraction.tryDecimal(token);
      if (num == null) return null;
      output.add(num);
    } else {
      final prec = _precedence(token);
      if (prec == 0) return null;
      while (ops.isNotEmpty && _precedence(ops.last) >= prec) {
        output.add(ops.removeLast());
      }
      ops.add(token);
    }
  }
  while (ops.isNotEmpty) {
    output.add(ops.removeLast());
  }

  final stack = <_Fraction>[];
  for (final item in output) {
    if (item is _Fraction) {
      stack.add(item);
    } else if (item is String) {
      if (stack.length < 2) return null;
      final right = stack.removeLast();
      final left = stack.removeLast();
      final result = _applyFractionOp(left, right, item);
      if (result == null) return null;
      stack.add(result);
    }
  }
  return stack.length == 1 ? stack.first : null;
}

String _formatFraction(_Fraction f) {
  final u = f.units;
  if (u != null) return satsToLotus(u);
  final negative = f.numerator < BigInt.zero;
  final absNum = f.numerator.abs();
  final scaled = (absNum * lotusUnit) ~/ f.denominator;
  final formatted = satsToLotus(scaled);
  return negative ? '-$formatted…' : '$formatted…';
}
