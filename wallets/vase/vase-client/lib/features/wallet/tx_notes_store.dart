import 'dart:convert';

import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:vase/wallet/storage/secure_storage.dart';

const txNotesStorageKey = 'vase_tx_notes_v1';
const txNoteMaxLength = 240;

String normalizeTxNote(String raw) {
  final collapsed = raw.replaceAll(RegExp(r'[\u0000-\u001f\u007f]+'), ' ').trim();
  if (collapsed.length <= txNoteMaxLength) return collapsed;
  return collapsed.substring(0, txNoteMaxLength).trim();
}

String _normalizeTxid(String txid) => txid.trim().toLowerCase();

/// Strictly private, device-local per-transaction annotations.
///
/// Notes are persisted in encrypted local storage and NEVER broadcast on-chain.
class TxNotesStore extends ChangeNotifier {
  TxNotesStore({FlutterSecureStorage? storage})
    : _storage = storage ?? walletSecureStorage;

  final FlutterSecureStorage _storage;
  final Map<String, String> _notes = {};
  bool _loaded = false;

  bool get loaded => _loaded;

  UnmodifiableMapView<String, String> get allNotes =>
      UnmodifiableMapView(_notes);

  String? noteFor(String txid) {
    final key = _normalizeTxid(txid);
    if (key.isEmpty) return null;
    return _notes[key];
  }

  Future<void> load() async {
    try {
      final raw = await _storage.read(key: txNotesStorageKey);
      _notes.clear();
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          for (final entry in decoded.entries) {
            if (entry.key is! String || entry.value is! String) continue;
            final txid = _normalizeTxid(entry.key as String);
            final note = normalizeTxNote(entry.value as String);
            if (txid.isNotEmpty && note.isNotEmpty) {
              _notes[txid] = note;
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

  Future<String> setNote(String txid, String rawNote) async {
    final key = _normalizeTxid(txid);
    if (key.isEmpty) return '';
    final cleaned = normalizeTxNote(rawNote);
    if (cleaned.isEmpty) {
      await clearNote(key);
      return '';
    }
    _notes[key] = cleaned;
    await _persist();
    notifyListeners();
    return cleaned;
  }

  Future<bool> clearNote(String txid) async {
    final key = _normalizeTxid(txid);
    if (key.isEmpty || !_notes.containsKey(key)) return false;
    _notes.remove(key);
    await _persist();
    notifyListeners();
    return true;
  }

  Future<void> _persist() async {
    if (_notes.isEmpty) {
      await _storage.delete(key: txNotesStorageKey);
    } else {
      await _storage.write(
        key: txNotesStorageKey,
        value: jsonEncode(_notes),
      );
    }
  }
}
