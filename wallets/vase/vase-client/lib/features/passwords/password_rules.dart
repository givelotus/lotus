// Character classes, Apple `password-rules.json` parser, and curated site rules
// matching `@lotus/passwords` identically for cross-device parity with Web Vase.

const String charClassLower = 'abcdefghijklmnopqrstuvwxyz';
const String charClassUpper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const String charClassDigit = '0123456789';
const String charClassSpecial = r'!@#$%^&*()-_=+[]{}|;:,.<>?';
const String charClassAsciiPrintable =
    '$charClassLower$charClassUpper$charClassDigit'
    '!"#\$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

/// Built-in 256-word curated English wordlist matching `@lotus/passwords` identically.
const List<String> passphraseWordlist = <String>[
  'acorn', 'agate', 'alder', 'amber', 'anchor', 'anise', 'anvil', 'apple',
  'apron', 'arbor', 'arrow', 'aspen', 'atlas', 'attic', 'avocado', 'azure',
  'badge', 'baker', 'balsa', 'bamboo', 'banjo', 'barge', 'barley', 'basalt',
  'basil', 'basin', 'beacon', 'beech', 'berry', 'birch', 'bison', 'blade',
  'bloom', 'bluff', 'board', 'boulder', 'bounty', 'braid', 'branch', 'brass',
  'breeze', 'brick', 'bridge', 'briar', 'brook', 'brush', 'buckle', 'cabin',
  'cable', 'cactus', 'cairn', 'camel', 'canal', 'candle', 'cannon', 'canopy',
  'canyon', 'caper', 'carob', 'carpet', 'carrot', 'castle', 'cedar', 'celery',
  'chalk', 'charm', 'chime', 'cider', 'cinder', 'citrus', 'clasp', 'cliff',
  'cloak', 'clover', 'cobalt', 'cocoa', 'comet', 'compass', 'condor', 'copper',
  'coral', 'cornet', 'cotton', 'cougar', 'cradle', 'crane', 'creek', 'crest',
  'crocus', 'crown', 'crystal', 'cypress', 'dagger', 'dahlia', 'daisy', 'delta',
  'denim', 'desert', 'diadem', 'dimple', 'dolphin', 'domino', 'donkey', 'drift',
  'drizzle', 'drum', 'dune', 'eagle', 'earth', 'ebony', 'echo', 'eclipse',
  'egret', 'elder', 'elm', 'ember', 'emerald', 'enamel', 'engine', 'ermine',
  'falcon', 'fennel', 'fern', 'ferry', 'fiddle', 'field', 'fig', 'finch',
  'fjord', 'flannel', 'flint', 'flora', 'flute', 'forest', 'forge', 'fossil',
  'fountain', 'fox', 'fresco', 'frost', 'gable', 'galaxy', 'garden', 'garnet',
  'gazelle', 'gecko', 'geyser', 'ginger', 'glacier', 'glade', 'glider', 'globe',
  'gopher', 'granite', 'grape', 'gravel', 'griffin', 'grove', 'guitar', 'harbor',
  'harvest', 'hawk', 'hazel', 'heather', 'helmet', 'heron', 'hickory', 'hilltop',
  'hollow', 'honey', 'horizon', 'hornet', 'husk', 'ibex', 'icicle', 'iguana',
  'indigo', 'inlet', 'iris', 'iron', 'island', 'ivory', 'jackal', 'jade',
  'jaguar', 'jasmine', 'jasper', 'juniper', 'kayak', 'kelp', 'kernel', 'kestrel',
  'kettle', 'kiwifruit', 'knoll', 'koala', 'lagoon', 'lantern', 'larch', 'lark',
  'laurel', 'lava', 'lavender', 'ledger', 'lemon', 'lemur', 'lentil', 'leopard',
  'lichen', 'lilac', 'linden', 'linen', 'linnet', 'lizard', 'locket', 'locust',
  'lotus', 'lumber', 'lunar', 'lupine', 'lynx', 'magpie', 'mahogany', 'mallet',
  'mango', 'mantle', 'maple', 'marble', 'marigold', 'marina', 'marmot', 'marsh',
  'marten', 'meadow', 'melon', 'mercury', 'mesa', 'meteor', 'mica', 'millet',
  'mineral', 'mint', 'mirage', 'mistle', 'mitten', 'monarch', 'monsoon', 'moose',
  'mortar', 'mosaic', 'moss', 'moth', 'mountain', 'mulberry', 'mustard', 'myrtle',
];

class PasswordRules {
  const PasswordRules({
    this.mode = 'characters',
    this.length,
    this.minLength,
    this.maxLength,
    this.required,
    this.allowed,
    this.disallowed,
    this.maxConsecutive,
    this.wordCount,
    this.separator,
    this.capitalize,
    this.includeDigit,
  });

  final String mode;
  final int? length;
  final int? minLength;
  final int? maxLength;
  final List<String>? required;
  final List<String>? allowed;
  final String? disallowed;
  final int? maxConsecutive;
  final int? wordCount;
  final String? separator;
  final bool? capitalize;
  final bool? includeDigit;

  PasswordRules copyWith({
    String? mode,
    int? length,
    int? minLength,
    int? maxLength,
    List<String>? required,
    List<String>? allowed,
    String? disallowed,
    int? maxConsecutive,
    int? wordCount,
    String? separator,
    bool? capitalize,
    bool? includeDigit,
  }) {
    return PasswordRules(
      mode: mode ?? this.mode,
      length: length ?? this.length,
      minLength: minLength ?? this.minLength,
      maxLength: maxLength ?? this.maxLength,
      required: required ?? this.required,
      allowed: allowed ?? this.allowed,
      disallowed: disallowed ?? this.disallowed,
      maxConsecutive: maxConsecutive ?? this.maxConsecutive,
      wordCount: wordCount ?? this.wordCount,
      separator: separator ?? this.separator,
      capitalize: capitalize ?? this.capitalize,
      includeDigit: includeDigit ?? this.includeDigit,
    );
  }

  Map<String, dynamic> toJson() {
    return <String, dynamic>{
      'mode': mode,
      if (length != null) 'length': length,
      if (minLength != null) 'minLength': minLength,
      if (maxLength != null) 'maxLength': maxLength,
      if (required != null) 'required': required,
      if (allowed != null) 'allowed': allowed,
      if (disallowed != null) 'disallowed': disallowed,
      if (maxConsecutive != null) 'maxConsecutive': maxConsecutive,
      if (wordCount != null) 'wordCount': wordCount,
      if (separator != null) 'separator': separator,
      if (capitalize != null) 'capitalize': capitalize,
      if (includeDigit != null) 'includeDigit': includeDigit,
    };
  }

  factory PasswordRules.fromJson(Map<String, dynamic> json) {
    final mode = (json['mode'] as String?) ?? 'characters';
    if (mode != 'characters' && mode != 'passphrase') {
      throw FormatException('Invalid password rules mode: $mode');
    }
    return PasswordRules(
      mode: mode,
      length: (json['length'] as num?)?.toInt(),
      minLength: (json['minLength'] as num?)?.toInt(),
      maxLength: (json['maxLength'] as num?)?.toInt(),
      required: (json['required'] as List<dynamic>?)
          ?.map((e) => e.toString())
          .toList(growable: false),
      allowed: (json['allowed'] as List<dynamic>?)
          ?.map((e) => e.toString())
          .toList(growable: false),
      disallowed: json['disallowed'] as String?,
      maxConsecutive: (json['maxConsecutive'] as num?)?.toInt(),
      wordCount: (json['wordCount'] as num?)?.toInt(),
      separator: json['separator'] as String?,
      capitalize: json['capitalize'] as bool?,
      includeDigit: json['includeDigit'] as bool?,
    );
  }
}

const PasswordRules defaultPasswordRules = PasswordRules(
  mode: 'characters',
  length: 20,
  minLength: 16,
  maxLength: 64,
  required: <String>['upper', 'lower', 'digit', 'special'],
  allowed: <String>['upper', 'lower', 'digit', 'special'],
);

String normalizeOrigin(String input) {
  final trimmed = input.trim();
  if (trimmed.isEmpty) {
    throw ArgumentError('Site origin must be a non-empty string');
  }
  String host = trimmed;
  if (RegExp(r'^[a-zA-Z][a-zA-Z0-9+.-]*://').hasMatch(trimmed)) {
    host = Uri.parse(trimmed).host;
  } else {
    host = trimmed.split(RegExp(r'[/?#]')).first;
    if (!host.startsWith('[')) {
      final colon = host.indexOf(':');
      if (colon != -1) host = host.substring(0, colon);
    }
  }
  final normalized = host.replaceAll(RegExp(r'\.+$'), '').toLowerCase();
  if (normalized.isEmpty) {
    throw ArgumentError('Site origin must contain a valid hostname');
  }
  return normalized;
}

String expandCharClass(String spec) {
  final trimmed = spec.trim();
  switch (trimmed.toLowerCase()) {
    case 'lower':
      return charClassLower;
    case 'upper':
      return charClassUpper;
    case 'digit':
      return charClassDigit;
    case 'special':
      return charClassSpecial;
    case 'ascii-printable':
    case 'unicode':
      return charClassAsciiPrintable;
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length >= 2) {
    final inner = trimmed.substring(1, trimmed.length - 1);
    final out = StringBuffer();
    for (var i = 0; i < inner.length; i++) {
      final ch = inner[i];
      if (ch == '\\' && i + 1 < inner.length) {
        out.write(inner[i + 1]);
        i += 1;
      } else {
        out.write(ch);
      }
    }
    return out.toString();
  }
  return trimmed;
}

List<String> _splitRespectingBrackets(String input, String sep) {
  final parts = <String>[];
  final current = StringBuffer();
  var inBrackets = false;
  for (var i = 0; i < input.length; i++) {
    final ch = input[i];
    if (inBrackets) {
      current.write(ch);
      if (ch == '\\' && i + 1 < input.length) {
        current.write(input[i + 1]);
        i += 1;
      } else if (ch == ']') {
        inBrackets = false;
      }
    } else if (ch == '[') {
      inBrackets = true;
      current.write(ch);
    } else if (ch == sep) {
      final piece = current.toString().trim();
      if (piece.isNotEmpty) parts.add(piece);
      current.clear();
    } else {
      current.write(ch);
    }
  }
  final piece = current.toString().trim();
  if (piece.isNotEmpty) parts.add(piece);
  return parts;
}

int _parsePositiveInt(String raw, String label) {
  if (!RegExp(r'^[0-9]+$').hasMatch(raw)) {
    throw FormatException('Invalid Apple password rule $label: $raw');
  }
  final value = int.parse(raw);
  if (value < 1) {
    throw FormatException('Invalid Apple password rule $label: must be >= 1');
  }
  return value;
}

PasswordRules parseApplePasswordRules(String ruleString) {
  if (ruleString.trim().isEmpty) {
    throw ArgumentError('Apple password rule string must be non-empty');
  }
  int? minLength;
  int? maxLength;
  int? maxConsecutive;
  final required = <String>[];
  final allowed = <String>[];

  for (final directive in _splitRespectingBrackets(ruleString, ';')) {
    final colon = directive.indexOf(':');
    if (colon == -1) {
      throw FormatException('Malformed Apple password rule directive: $directive');
    }
    final key = directive.substring(0, colon).trim().toLowerCase();
    final rawValue = directive.substring(colon + 1).trim();
    switch (key) {
      case 'minlength':
        minLength = _parsePositiveInt(rawValue, 'minlength');
        break;
      case 'maxlength':
        maxLength = _parsePositiveInt(rawValue, 'maxlength');
        break;
      case 'max-consecutive':
        maxConsecutive = _parsePositiveInt(rawValue, 'max-consecutive');
        break;
      case 'required':
        final classes = _splitRespectingBrackets(rawValue, ',');
        if (classes.isEmpty) {
          throw const FormatException('required directive must specify at least one class');
        }
        if (classes.length == 1) {
          required.add(classes.first);
        } else {
          required.add(classes.map(expandCharClass).join());
        }
        break;
      case 'allowed':
        final classes = _splitRespectingBrackets(rawValue, ',');
        if (classes.isEmpty) {
          throw const FormatException('allowed directive must specify at least one class');
        }
        allowed.addAll(classes);
        break;
    }
  }

  if (minLength != null && maxLength != null && minLength > maxLength) {
    throw FormatException('minlength ($minLength) > maxlength ($maxLength)');
  }

  final effectiveAllowed = allowed.isNotEmpty
      ? allowed
      : required.isNotEmpty
          ? <String>['upper', 'lower', 'digit', ...required]
          : <String>['upper', 'lower', 'digit', 'special'];

  return PasswordRules(
    mode: 'characters',
    minLength: minLength,
    maxLength: maxLength,
    maxConsecutive: maxConsecutive,
    required: required.isNotEmpty ? required : null,
    allowed: effectiveAllowed,
  );
}

const Map<String, String> curatedAppleSiteRules = <String, String>{
  'apple.com':
      'minlength: 8; maxlength: 32; required: upper; required: lower; required: digit; max-consecutive: 3; allowed: ascii-printable;',
  'icloud.com':
      'minlength: 8; maxlength: 32; required: upper; required: lower; required: digit; max-consecutive: 3; allowed: ascii-printable;',
  'chase.com':
      'minlength: 8; maxlength: 32; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [!@#\$%^&*()-_+=];',
  'americanexpress.com':
      'minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [%&_?#-@!];',
  'wellsfargo.com':
      'minlength: 8; maxlength: 32; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [!@#\$%^&*()-_+=];',
  'fidelity.com':
      'minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [!@#\$%^&*()_+-=];',
  'vanguard.com':
      'minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; allowed: upper, lower, digit, [!@#\$%^&*];',
  'paypal.com':
      'minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; required: [!@#\$%^&*()-_=+]; allowed: upper, lower, digit, [!@#\$%^&*()-_=+];',
  'microsoft.com':
      'minlength: 8; maxlength: 64; required: upper; required: lower; required: digit; required: special; allowed: upper, lower, digit, special;',
  'live.com':
      'minlength: 8; maxlength: 64; required: upper; required: lower; required: digit; required: special; allowed: upper, lower, digit, special;',
  'nintendo.com':
      'minlength: 8; maxlength: 20; required: lower; required: digit; allowed: upper, lower, digit, [-_!@#\$%^&*];',
  'playstation.com':
      'minlength: 8; maxlength: 30; required: upper; required: lower; required: digit; max-consecutive: 2; allowed: upper, lower, digit, [!@#\$%^&*()-_+=];',
  'sony.com':
      'minlength: 8; maxlength: 30; required: upper; required: lower; required: digit; max-consecutive: 2; allowed: upper, lower, digit, [!@#\$%^&*()-_+=];',
  'steampowered.com':
      'minlength: 8; maxlength: 64; required: upper; required: lower; required: digit; allowed: upper, lower, digit, special;',
  'github.com':
      'minlength: 15; maxlength: 64; required: upper; required: lower; required: digit; required: special; allowed: upper, lower, digit, special;',
  'reddit.com':
      'minlength: 8; maxlength: 64; required: upper; required: lower; required: digit; required: special; allowed: upper, lower, digit, special;',
};

PasswordRules getDefaultSiteRules(String domain) {
  final normalized = normalizeOrigin(domain);
  final labels = normalized.split('.');
  for (var i = 0; i < labels.length - 1; i++) {
    final candidate = labels.sublist(i).join('.');
    final appleRule = curatedAppleSiteRules[candidate];
    if (appleRule != null) {
      return parseApplePasswordRules(appleRule);
    }
  }
  return defaultPasswordRules;
}
