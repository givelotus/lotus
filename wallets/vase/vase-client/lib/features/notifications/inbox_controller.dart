import 'dart:async';
import 'dart:collection';

import 'package:flutter/foundation.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';

enum InboxItemKind {
  paymentRequest,
  paymentReceipt,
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

  bool get isNeedsAction =>
      kind == InboxItemKind.paymentRequest ||
      kind == InboxItemKind.paymentReceipt ||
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
    );
  }
}

/// Manages unread state, actionable payment requests/alerts, and dismissible
/// Lotus updates for the notification bell pill and Inbox bottom sheet.
class InboxController extends ChangeNotifier {
  InboxController({
    Iterable<InboxItem> initialItems = const [],
    this.onRemoteDeletePaymentRequest,
  }) : _items = List<InboxItem>.from(initialItems);

  /// Optional callback invoked when the user dismisses an incoming payment
  /// request (e.g. to DELETE the ciphertext from the blind payreq inbox).
  final Future<void> Function(InboxItem item)? onRemoteDeletePaymentRequest;

  final List<InboxItem> _items;
  bool _bannerDismissed = false;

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
        senderPaymentCode: envelope.sender.paymentCode,
      );
      addItem(item);
      return item;
    }

    if (envelope.isPaymentReceipt) {
      final receipt = envelope.paymentReceiptBody;
      if (receipt == null) return null;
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
      final contactDest =
          envelope.sender.paymentCode ?? receipt.replyDestination;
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
      );
      addItem(item);
      return item;
    }

    return null;
  }

  /// Immediately removes an item (e.g. spam payment request, payment receipt,
  /// security alert, or Lotus update) and invokes [onRemoteDeletePaymentRequest]
  /// when the item came from the blind inbox.
  Future<void> dismissItem(String id) async {
    final index = _items.indexWhere((item) => item.id == id);
    if (index < 0) return;
    final removed = _items.removeAt(index);
    notifyListeners();

    if ((removed.kind == InboxItemKind.paymentRequest ||
            removed.kind == InboxItemKind.paymentReceipt) &&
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
