import 'dart:async';
import 'dart:collection';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/wallet/storage/secure_storage.dart';

/// Storage key for the persisted local sender blocklist.
const String blockedSendersStorageKey = 'vase_blocked_senders_v1';

enum InboxItemKind {
  paymentRequest,
  paymentReceipt,
  giftClaimed,
  securityAlert,
  lotusEvent,
  lotusFortune,
}

/// A single actionable notification or update displayed in the Vase Inbox.
class InboxItem {
  const InboxItem({
    required this.id,
    required this.kind,
    required this.title,
    required this.body,
    required this.createdAt,
    this.read = false,
    this.senderName,
    this.amountSats,
    this.destination,
    this.memo,
    this.txid,
    this.tag,
    this.senderPaymentCode,
    this.senderVerified = false,
  });

  final String id;
  final InboxItemKind kind;
  final String title;
  final String body;
  final DateTime createdAt;
  final bool read;

  /// Payment-request / receipt metadata.
  final String? senderName;
  final BigInt? amountSats;
  final String? destination;
  final String? memo;
  final String? txid;
  final String? tag;
  final String? senderPaymentCode;

  /// True when the sender proved ownership of [senderPaymentCode] via an inner
  /// sealed-sender BIP-340 Schnorr signature.
  final bool senderVerified;

  bool get isNeedsAction =>
      kind == InboxItemKind.paymentRequest ||
      kind == InboxItemKind.paymentReceipt ||
      kind == InboxItemKind.giftClaimed ||
      kind == InboxItemKind.securityAlert;

  bool get isUpdate =>
      kind == InboxItemKind.lotusEvent || kind == InboxItemKind.lotusFortune;

  InboxItem copyWith({
    String? id,
    InboxItemKind? kind,
    String? title,
    String? body,
    DateTime? createdAt,
    bool? read,
    String? senderName,
    BigInt? amountSats,
    String? destination,
    String? memo,
    String? txid,
    String? tag,
    String? senderPaymentCode,
    bool? senderVerified,
  }) {
    return InboxItem(
      id: id ?? this.id,
      kind: kind ?? this.kind,
      title: title ?? this.title,
      body: body ?? this.body,
      createdAt: createdAt ?? this.createdAt,
      read: read ?? this.read,
      senderName: senderName ?? this.senderName,
      amountSats: amountSats ?? this.amountSats,
      destination: destination ?? this.destination,
      memo: memo ?? this.memo,
      txid: txid ?? this.txid,
      tag: tag ?? this.tag,
      senderPaymentCode: senderPaymentCode ?? this.senderPaymentCode,
      senderVerified: senderVerified ?? this.senderVerified,
    );
  }
}

/// Manages unread state, actionable payment requests/alerts, dismissible
/// Lotus updates, and a persisted local sender blocklist for the Inbox.
class InboxController extends ChangeNotifier {
  InboxController({
    Iterable<InboxItem> initialItems = const [],
    Iterable<String> initialBlockedSenders = const [],
    FlutterSecureStorage? storage,
    this.onRemoteDeletePaymentRequest,
  }) : _items = List<InboxItem>.from(initialItems),
       _blockedSenders = initialBlockedSenders
           .map(_normalizeSender)
           .where((s) => s.isNotEmpty)
           .toSet(),
       _storage = storage ?? walletSecureStorage;

  /// Optional callback invoked when the user dismisses or blocks an incoming
  /// inbox message (to DELETE the ciphertext from the blind payreq inbox).
  final Future<void> Function(InboxItem item)? onRemoteDeletePaymentRequest;

  final FlutterSecureStorage _storage;
  final List<InboxItem> _items;
  final Set<String> _blockedSenders;
  bool _blocklistLoaded = false;
  bool _bannerDismissed = false;

  static String _normalizeSender(String? value) =>
      (value ?? '').trim().toLowerCase();

  Set<String> get blockedSenders => UnmodifiableSetView(_blockedSenders);

  bool get blocklistLoaded => _blocklistLoaded;

  bool isSenderBlocked(String? senderPaymentCode) {
    final normalized = _normalizeSender(senderPaymentCode);
    return normalized.isNotEmpty && _blockedSenders.contains(normalized);
  }

  /// Loads the persisted local sender blocklist from storage.
  Future<void> loadBlockedSenders() async {
    try {
      final raw = await _storage.read(key: blockedSendersStorageKey);
      if (raw != null && raw.trim().isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map && decoded['blocked'] is List) {
          for (final entry in decoded['blocked'] as List) {
            if (entry is String && entry.trim().isNotEmpty) {
              _blockedSenders.add(_normalizeSender(entry));
            }
          }
        }
      }
      _blocklistLoaded = true;
      notifyListeners();
    } catch (_) {
      _blocklistLoaded = true;
    }
  }

  /// Unions [incoming] sender payment codes into the local blocklist and
  /// persists if any new entries were added.
  Future<int> mergeBlockedSenders(Iterable<String> incoming) async {
    if (!_blocklistLoaded) await loadBlockedSenders();
    var added = 0;
    for (final raw in incoming) {
      final normalized = _normalizeSender(raw);
      if (normalized.isNotEmpty && _blockedSenders.add(normalized)) {
        added++;
      }
    }
    if (added > 0) {
      await _persistBlockedSenders();
      notifyListeners();
    }
    return added;
  }

  Future<void> _persistBlockedSenders() async {
    try {
      final sorted = _blockedSenders.toList()..sort();
      await _storage.write(
        key: blockedSendersStorageKey,
        value: jsonEncode(<String, Object?>{'version': 1, 'blocked': sorted}),
      );
    } catch (_) {
      // Keep in-memory blocklist active even if storage write fails.
    }
  }

  /// Permanently blocks [senderPaymentCode] locally, removes any existing
  /// inbox items from that sender, and triggers remote inbox deletion.
  Future<void> blockSender(
    String senderPaymentCode, {
    String? dismissItemId,
  }) async {
    final normalized = _normalizeSender(senderPaymentCode);
    if (normalized.isEmpty) return;
    _blockedSenders.add(normalized);

    final removed = <InboxItem>[];
    _items.removeWhere((item) {
      final itemSender = _normalizeSender(
        item.senderPaymentCode ?? item.destination,
      );
      final matches =
          itemSender == normalized ||
          (dismissItemId != null && item.id == dismissItemId);
      if (matches) removed.add(item);
      return matches;
    });
    notifyListeners();

    await _persistBlockedSenders();

    if (onRemoteDeletePaymentRequest != null) {
      for (final item in removed) {
        if (item.kind == InboxItemKind.paymentRequest ||
            item.kind == InboxItemKind.paymentReceipt ||
            item.kind == InboxItemKind.giftClaimed) {
          try {
            await onRemoteDeletePaymentRequest!(item);
          } catch (_) {
            // Local block remains immediate even if offline.
          }
        }
      }
    }
  }

  /// Removes [senderPaymentCode] from the local blocklist.
  Future<void> unblockSender(String senderPaymentCode) async {
    final normalized = _normalizeSender(senderPaymentCode);
    if (normalized.isEmpty) return;
    if (_blockedSenders.remove(normalized)) {
      notifyListeners();
      await _persistBlockedSenders();
    }
  }

  UnmodifiableListView<InboxItem> get items => UnmodifiableListView(_items);

  List<InboxItem> get needsActionItems =>
      _items.where((item) => item.isNeedsAction).toList(growable: false);

  List<InboxItem> get pendingPaymentRequests => _items
      .where((item) => item.kind == InboxItemKind.paymentRequest)
      .toList(growable: false);

  List<InboxItem> get updateItems =>
      _items.where((item) => item.isUpdate).toList(growable: false);

  int get unreadCount => _items.where((item) => !item.read).length;

  bool get hasUnread => unreadCount > 0;

  bool get isEmpty => _items.isEmpty;

  bool get bannerDismissed => _bannerDismissed;

  bool get showPendingBanner =>
      pendingPaymentRequests.isNotEmpty && !_bannerDismissed;

  void addItem(InboxItem item) {
    final existingIdx = _items.indexWhere((e) => e.id == item.id);
    if (existingIdx >= 0) {
      _items[existingIdx] = item;
    } else {
      _items.insert(0, item);
    }
    if (item.kind == InboxItemKind.paymentRequest) {
      _bannerDismissed = false;
    }
    notifyListeners();
  }

  void setItems(Iterable<InboxItem> items) {
    _items
      ..clear()
      ..addAll(items);
    if (pendingPaymentRequests.isNotEmpty) {
      _bannerDismissed = false;
    }
    notifyListeners();
  }

  void markAllRead() {
    var changed = false;
    for (var i = 0; i < _items.length; i++) {
      if (!_items[i].read) {
        _items[i] = _items[i].copyWith(read: true);
        changed = true;
      }
    }
    if (changed) notifyListeners();
  }

  /// Ingests a decrypted E2E inbox [envelope] (`payment_request` or
  /// `payment_receipt`). For `payment_receipt`, automatically attaches the
  /// sender's note/tag to [TxNotesStore] under `txid` when [notesStore] is
  /// supplied. Unknown future kinds are ignored cleanly.
  Future<InboxItem?> ingestEncryptedEnvelope(
    PayreqEnvelope envelope, {
    String? remoteId,
    TxNotesStore? notesStore,
  }) async {
    final itemId = (remoteId != null && remoteId.isNotEmpty)
        ? remoteId
        : envelope.id;
    if (envelope.isPaymentRequest) {
      final body = envelope.paymentRequestBody;
      if (body == null) return null;
      final senderCode =
          envelope.sender.paymentCode ?? body.replyDestination;
      if (isSenderBlocked(senderCode)) {
        if (onRemoteDeletePaymentRequest != null) {
          try {
            await onRemoteDeletePaymentRequest!(
              InboxItem(
                id: itemId,
                kind: InboxItemKind.paymentRequest,
                title: '',
                body: '',
                createdAt: envelope.createdAt,
                senderPaymentCode: senderCode,
              ),
            );
          } catch (_) {
            // Silent drop even if offline.
          }
        }
        return null;
      }
      final senderLabel = (envelope.sender.name?.trim().isNotEmpty ?? false)
          ? envelope.sender.name!.trim()
          : 'Lotus contact';
      final item = InboxItem(
        id: itemId,
        kind: InboxItemKind.paymentRequest,
        title: 'Payment request from $senderLabel',
        body: body.memo,
        createdAt: envelope.createdAt,
        senderName: envelope.sender.name,
        amountSats: BigInt.from(body.amountSats),
        destination: body.replyDestination,
        memo: body.memo,
        tag: body.tag.isNotEmpty ? body.tag : null,
        senderPaymentCode: senderCode,
        senderVerified: envelope.senderVerified,
      );
      addItem(item);
      return item;
    }

    if (envelope.isPaymentReceipt) {
      final receipt = envelope.paymentReceiptBody;
      if (receipt == null) return null;
      final contactDest =
          envelope.sender.paymentCode ?? receipt.replyDestination;
      if (isSenderBlocked(contactDest)) {
        if (onRemoteDeletePaymentRequest != null) {
          try {
            await onRemoteDeletePaymentRequest!(
              InboxItem(
                id: itemId,
                kind: InboxItemKind.paymentReceipt,
                title: '',
                body: '',
                createdAt: envelope.createdAt,
                senderPaymentCode: contactDest,
              ),
            );
          } catch (_) {
            // Silent drop even if offline.
          }
        }
        return null;
      }
      if (notesStore != null &&
          receipt.txid.isNotEmpty &&
          (receipt.note.trim().isNotEmpty || receipt.tag.trim().isNotEmpty)) {
        if (!notesStore.loaded) {
          await notesStore.load();
        }
        await notesStore.setAnnotation(
          receipt.txid,
          note: receipt.note,
          tag: receipt.tag,
        );
      }
      final senderLabel = (envelope.sender.name?.trim().isNotEmpty ?? false)
          ? envelope.sender.name!.trim()
          : 'Lotus payment received';
      final item = InboxItem(
        id: itemId,
        kind: InboxItemKind.paymentReceipt,
        title: (envelope.sender.name?.trim().isNotEmpty ?? false)
            ? 'Payment from $senderLabel'
            : senderLabel,
        body: receipt.note,
        createdAt: envelope.createdAt,
        senderName: envelope.sender.name,
        amountSats: BigInt.from(receipt.amountSats),
        destination: contactDest,
        memo: receipt.note,
        txid: receipt.txid,
        tag: receipt.tag.isNotEmpty ? receipt.tag : null,
        senderPaymentCode: contactDest,
        senderVerified: envelope.senderVerified,
      );
      addItem(item);
      return item;
    }

    if (envelope.isGiftClaimed) {
      final rawReply = envelope.body['replyDestination']?.toString().trim();
      final contactDest =
          (envelope.sender.paymentCode?.trim().isNotEmpty ?? false)
              ? envelope.sender.paymentCode!.trim()
              : (rawReply != null && rawReply.isNotEmpty ? rawReply : null);
      final claimTxid = envelope.body['txid']?.toString().trim() ?? '';
      if (isSenderBlocked(contactDest)) {
        if (onRemoteDeletePaymentRequest != null) {
          try {
            await onRemoteDeletePaymentRequest!(
              InboxItem(
                id: itemId,
                kind: InboxItemKind.giftClaimed,
                title: '',
                body: '',
                createdAt: envelope.createdAt,
                senderPaymentCode: contactDest,
              ),
            );
          } catch (_) {
            // Silent drop even if offline.
          }
        }
        return null;
      }
      final claimerName = envelope.sender.name?.trim() ?? '';
      final item = InboxItem(
        id: itemId,
        kind: InboxItemKind.giftClaimed,
        title: claimerName.isNotEmpty
            ? '$claimerName claimed your link'
            : 'Claim link claimed',
        body: claimerName.isNotEmpty
            ? '$claimerName claimed your payment link. Add them to Contacts for private repeat payments.'
            : 'Your payment link was claimed. Add them to Contacts for private repeat payments.',
        createdAt: envelope.createdAt,
        senderName: claimerName.isNotEmpty ? claimerName : null,
        destination: contactDest,
        txid: claimTxid.isNotEmpty ? claimTxid : null,
        senderPaymentCode: contactDest,
        senderVerified: envelope.senderVerified,
      );
      addItem(item);
      return item;
    }

    return null;
  }

  /// Immediately removes an item (e.g. spam payment request, payment receipt,
  /// gift-claimed notice, security alert, or Lotus update) and invokes
  /// [onRemoteDeletePaymentRequest] when the item came from the blind inbox.
  Future<void> dismissItem(String id) async {
    final index = _items.indexWhere((item) => item.id == id);
    if (index < 0) return;
    final removed = _items.removeAt(index);
    notifyListeners();

    if ((removed.kind == InboxItemKind.paymentRequest ||
            removed.kind == InboxItemKind.paymentReceipt ||
            removed.kind == InboxItemKind.giftClaimed) &&
        onRemoteDeletePaymentRequest != null) {
      try {
        await onRemoteDeletePaymentRequest!(removed);
      } catch (_) {
        // Local dismissal remains immediate even if offline.
      }
    }
  }

  /// Clears all Lotus events and weekly fortunes from the Updates section
  /// without touching Needs Action items.
  void clearUpdates() {
    final before = _items.length;
    _items.removeWhere((item) => item.isUpdate);
    if (_items.length != before) {
      notifyListeners();
    }
  }

  /// Dismisses the compact pinned banner in History until a new request arrives.
  void dismissPendingBanner() {
    if (_bannerDismissed) return;
    _bannerDismissed = true;
    notifyListeners();
  }
}
