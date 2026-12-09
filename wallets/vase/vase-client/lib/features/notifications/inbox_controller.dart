import 'dart:async';
import 'dart:collection';

import 'package:flutter/foundation.dart';

enum InboxItemKind {
  paymentRequest,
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
  });

  final String id;
  final InboxItemKind kind;
  final String title;
  final String body;
  final DateTime createdAt;
  final bool read;

  /// Payment-request metadata (used when [kind] == [InboxItemKind.paymentRequest]).
  final String? senderName;
  final BigInt? amountSats;
  final String? destination;
  final String? memo;

  bool get isNeedsAction =>
      kind == InboxItemKind.paymentRequest ||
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

  /// Immediately removes an item (e.g. spam payment request, security alert,
  /// or Lotus update) and invokes [onRemoteDeletePaymentRequest] when relevant.
  Future<void> dismissItem(String id) async {
    final index = _items.indexWhere((item) => item.id == id);
    if (index < 0) return;
    final removed = _items.removeAt(index);
    notifyListeners();

    if (removed.kind == InboxItemKind.paymentRequest &&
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
