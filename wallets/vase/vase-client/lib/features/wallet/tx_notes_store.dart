import 'dart:convert';

import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:vase/wallet/storage/secure_storage.dart';

const txNotesStorageKey = 'vase_tx_notes_v1';
const txNoteMaxLength = 240;
const txTagMaxLength = 32;

const txAnnotationPresetTags = <String>[
  'Income',
  'Expense',
  'Gift',
  'Transfer',
  'Business',
  'Mining',
];

String normalizeTxNote(String raw) {
  final collapsed = raw
      .replaceAll(RegExp(r'[\u0000-\u001f\u007f]+'), ' ')
      .trim();
  if (collapsed.length <= txNoteMaxLength) return collapsed;
  return collapsed.substring(0, txNoteMaxLength).trim();
}

String normalizeTxTag(String raw) {
  final collapsed = raw
      .replaceAll(RegExp(r'[\u0000-\u001f\u007f]+'), ' ')
      .trim();
  if (collapsed.length <= txTagMaxLength) return collapsed;
  return collapsed.substring(0, txTagMaxLength).trim();
}

String _normalizeTxid(String txid) => txid.trim().toLowerCase();

double? normalizeReferenceRate(double? raw) {
  if (raw == null || !raw.isFinite || raw <= 0) return null;
  return raw;
}

double? normalizeReferenceUsdPerXpi(double? raw) => normalizeReferenceRate(raw);

/// Private per-transaction metadata (`note`, optional `tag`, and optional
/// AVU/USD fair-market basis) kept strictly on device and never broadcast
/// on-chain.
class TxAnnotation {
  const TxAnnotation({
    this.note = '',
    this.tag = '',
    this.referenceUsdPerXpi,
    this.referenceAvuPerXpi,
    this.referenceAvuPerUsd,
    this.updatedAtUnixMs = 0,
  });

  final String note;
  final String tag;
  final double? referenceUsdPerXpi;
  final double? referenceAvuPerXpi;
  final double? referenceAvuPerUsd;
  final int updatedAtUnixMs;

  /// Effective USD per 1 XPI, derived via `referenceAvuPerXpi / referenceAvuPerUsd`
  /// when both AVU basis rates are present, falling back to [referenceUsdPerXpi].
  double? get effectiveUsdPerXpi {
    if (referenceAvuPerXpi != null &&
        referenceAvuPerUsd != null &&
        referenceAvuPerXpi!.isFinite &&
        referenceAvuPerUsd!.isFinite &&
        referenceAvuPerXpi! > 0 &&
        referenceAvuPerUsd! > 0) {
      return referenceAvuPerXpi! / referenceAvuPerUsd!;
    }
    return referenceUsdPerXpi;
  }

  bool get isEmpty =>
      note.isEmpty &&
      tag.isEmpty &&
      referenceUsdPerXpi == null &&
      referenceAvuPerXpi == null &&
      referenceAvuPerUsd == null;
  bool get isNotEmpty => !isEmpty;

  Map<String, dynamic> toJson() => {
    if (note.isNotEmpty) 'note': note,
    if (tag.isNotEmpty) 'tag': tag,
    if (referenceUsdPerXpi != null) 'referenceUsdPerXpi': referenceUsdPerXpi,
    if (referenceAvuPerXpi != null) 'referenceAvuPerXpi': referenceAvuPerXpi,
    if (referenceAvuPerUsd != null) 'referenceAvuPerUsd': referenceAvuPerUsd,
    if (updatedAtUnixMs > 0) 'updatedAtUnixMs': updatedAtUnixMs,
  };

  @override
  bool operator ==(Object other) =>
      other is TxAnnotation &&
      other.note == note &&
      other.tag == tag &&
      other.referenceUsdPerXpi == referenceUsdPerXpi &&
      other.referenceAvuPerXpi == referenceAvuPerXpi &&
      other.referenceAvuPerUsd == referenceAvuPerUsd;

  @override
  int get hashCode => Object.hash(
    note,
    tag,
    referenceUsdPerXpi,
    referenceAvuPerXpi,
    referenceAvuPerUsd,
  );
}

/// Strictly private, device-local per-transaction annotations (`{ note, tag }`).
///
/// Annotations are persisted in encrypted local storage and NEVER broadcast on-chain.
class TxNotesStore extends ChangeNotifier {
  TxNotesStore({FlutterSecureStorage? storage})
    : _storage = storage ?? walletSecureStorage;

  final FlutterSecureStorage _storage;
  final Map<String, TxAnnotation> _annotations = {};
  bool _loaded = false;

  bool get loaded => _loaded;

  UnmodifiableMapView<String, TxAnnotation> get allAnnotations =>
      UnmodifiableMapView(_annotations);

  UnmodifiableMapView<String, String> get allNotes => UnmodifiableMapView({
    for (final entry in _annotations.entries)
      if (entry.value.note.isNotEmpty) entry.key: entry.value.note,
  });

  TxAnnotation? annotationFor(String txid) {
    final key = _normalizeTxid(txid);
    if (key.isEmpty) return null;
    return _annotations[key];
  }

  String? noteFor(String txid) {
    final note = annotationFor(txid)?.note ?? '';
    return note.isEmpty ? null : note;
  }

  String? tagFor(String txid) {
    final tag = annotationFor(txid)?.tag ?? '';
    return tag.isEmpty ? null : tag;
  }

  double? referenceRateFor(String txid) =>
      annotationFor(txid)?.referenceUsdPerXpi;

  Future<void> load() async {
    try {
      final raw = await _storage.read(key: txNotesStorageKey);
      _annotations.clear();
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          for (final entry in decoded.entries) {
            if (entry.key is! String) continue;
            final txid = _normalizeTxid(entry.key as String);
            if (txid.isEmpty) continue;
            final val = entry.value;
            if (val is String) {
              final note = normalizeTxNote(val);
              if (note.isNotEmpty) {
                _annotations[txid] = TxAnnotation(note: note);
              }
            } else if (val is Map) {
              final note = val['note'] is String
                  ? normalizeTxNote(val['note'] as String)
                  : '';
              final tag = val['tag'] is String
                  ? normalizeTxTag(val['tag'] as String)
                  : '';
              final rateRaw = val['referenceUsdPerXpi'];
              final rate = rateRaw is num
                  ? normalizeReferenceUsdPerXpi(rateRaw.toDouble())
                  : null;
              final avuPerXpiRaw = val['referenceAvuPerXpi'];
              final avuPerXpi = avuPerXpiRaw is num
                  ? normalizeReferenceRate(avuPerXpiRaw.toDouble())
                  : null;
              final avuPerUsdRaw = val['referenceAvuPerUsd'];
              final avuPerUsd = avuPerUsdRaw is num
                  ? normalizeReferenceRate(avuPerUsdRaw.toDouble())
                  : null;
              final updatedAtRaw = val['updatedAtUnixMs'];
              final updatedAtUnixMs = updatedAtRaw is num
                  ? updatedAtRaw.toInt()
                  : 0;
              final ann = TxAnnotation(
                note: note,
                tag: tag,
                referenceUsdPerXpi: rate,
                referenceAvuPerXpi: avuPerXpi,
                referenceAvuPerUsd: avuPerUsd,
                updatedAtUnixMs: updatedAtUnixMs,
              );
              if (ann.isNotEmpty) {
                _annotations[txid] = ann;
              }
            }
          }
        }
      }
    } catch (_) {
      // Ignore corrupt or unavailable local notes storage cleanly.
    } finally {
      _loaded = true;
      notifyListeners();
    }
  }

  Future<TxAnnotation?> setAnnotation(
    String txid, {
    String note = '',
    String tag = '',
    double? referenceUsdPerXpi,
    double? referenceAvuPerXpi,
    double? referenceAvuPerUsd,
    int? updatedAtUnixMs,
  }) async {
    final key = _normalizeTxid(txid);
    if (key.isEmpty) return null;
    final clean = TxAnnotation(
      note: normalizeTxNote(note),
      tag: normalizeTxTag(tag),
      referenceUsdPerXpi: normalizeReferenceUsdPerXpi(referenceUsdPerXpi),
      referenceAvuPerXpi: normalizeReferenceRate(referenceAvuPerXpi),
      referenceAvuPerUsd: normalizeReferenceRate(referenceAvuPerUsd),
      updatedAtUnixMs:
          updatedAtUnixMs ?? DateTime.now().toUtc().millisecondsSinceEpoch,
    );
    if (clean.isEmpty) {
      await clearAnnotation(key);
      return null;
    }
    _annotations[key] = clean;
    await _persist();
    notifyListeners();
    return clean;
  }

  /// Merges [incoming] annotations by normalized `txid` + `updatedAtUnixMs`,
  /// preserving newer local annotations. Returns the number of added/updated entries.
  Future<int> mergeAnnotations(Map<String, TxAnnotation> incoming) async {
    if (!_loaded) await load();
    var changed = 0;
    for (final entry in incoming.entries) {
      final key = _normalizeTxid(entry.key);
      if (key.isEmpty) continue;
      final candidate = TxAnnotation(
        note: normalizeTxNote(entry.value.note),
        tag: normalizeTxTag(entry.value.tag),
        referenceUsdPerXpi: normalizeReferenceUsdPerXpi(
          entry.value.referenceUsdPerXpi,
        ),
        referenceAvuPerXpi: normalizeReferenceRate(
          entry.value.referenceAvuPerXpi,
        ),
        referenceAvuPerUsd: normalizeReferenceRate(
          entry.value.referenceAvuPerUsd,
        ),
        updatedAtUnixMs: entry.value.updatedAtUnixMs,
      );
      if (candidate.isEmpty) continue;
      final existing = _annotations[key];
      if (existing == null ||
          candidate.updatedAtUnixMs > existing.updatedAtUnixMs) {
        _annotations[key] = TxAnnotation(
          note: candidate.note,
          tag: candidate.tag,
          referenceUsdPerXpi:
              candidate.referenceUsdPerXpi ?? existing?.referenceUsdPerXpi,
          referenceAvuPerXpi:
              candidate.referenceAvuPerXpi ?? existing?.referenceAvuPerXpi,
          referenceAvuPerUsd:
              candidate.referenceAvuPerUsd ?? existing?.referenceAvuPerUsd,
          updatedAtUnixMs: candidate.updatedAtUnixMs,
        );
        changed++;
      }
    }
    if (changed > 0) {
      await _persist();
      notifyListeners();
    }
    return changed;
  }

  Future<String> setNote(String txid, String rawNote) async {
    final existing = annotationFor(txid);
    final updated = await setAnnotation(
      txid,
      note: rawNote,
      tag: existing?.tag ?? '',
      referenceUsdPerXpi: existing?.referenceUsdPerXpi,
      referenceAvuPerXpi: existing?.referenceAvuPerXpi,
      referenceAvuPerUsd: existing?.referenceAvuPerUsd,
    );
    return updated?.note ?? '';
  }

  Future<bool> clearAnnotation(String txid) async {
    final key = _normalizeTxid(txid);
    if (key.isEmpty || !_annotations.containsKey(key)) return false;
    _annotations.remove(key);
    await _persist();
    notifyListeners();
    return true;
  }

  Future<bool> clearNote(String txid) => clearAnnotation(txid);

  Future<void> _persist() async {
    if (_annotations.isEmpty) {
      await _storage.delete(key: txNotesStorageKey);
    } else {
      await _storage.write(
        key: txNotesStorageKey,
        value: jsonEncode({
          for (final entry in _annotations.entries)
            entry.key: entry.value.toJson(),
        }),
      );
    }
  }
}
