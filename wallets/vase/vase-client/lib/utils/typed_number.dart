final _commaGroups = RegExp(r'^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$');
final _pairedGroups = RegExp(r'^[1-9]\d?(?:,\d{2})+,\d{3}(?:\.\d*)?$');
final _dotGroups = RegExp(
  r'^[1-9]\d{0,2}(?:(?:\.\d{3})+,\d*|(?:\.\d{3}){2,})$',
);

/// The number a person typed, with a dot as the decimal mark and no grouping:
/// "2,5" is "2.5". Many keypads have only a comma, so a comma may never just be
/// deleted: "2,5" would become 25. Text that is not a number ("2,,5") comes back
/// unchanged, and the caller refuses it.
///
/// The exchange site reads amounts with the same rule and the same test table.
String normalizeTypedNumber(String raw) {
  var text = raw.trim().replaceAllMapped(
    RegExp('(\\d)[ \u00a0\u202f](?=\\d{3}(?!\\d))'),
    (m) => m[1]!,
  );
  if (_commaGroups.hasMatch(text) || _pairedGroups.hasMatch(text)) {
    text = text.replaceAll(',', '');
  } else if (_dotGroups.hasMatch(text)) {
    text = text.replaceAll('.', '').replaceFirst(',', '.');
  } else if (RegExp(r'^\d+,\d*$').hasMatch(text)) {
    text = text.replaceFirst(',', '.');
  }
  return RegExp(r'^\d+\.$').hasMatch(text)
      ? text.substring(0, text.length - 1)
      : text;
}
