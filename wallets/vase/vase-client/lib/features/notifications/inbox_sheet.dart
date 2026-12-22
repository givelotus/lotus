import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/contacts/save_after_send_sheet.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/utils/currency.dart';

/// Opens the [LotusTokens] Inbox / Activity bottom sheet showing actionable
/// payment requests, E2E payment receipts & security alerts alongside
/// dismissible Lotus updates.
Future<void> showInboxSheet(
  BuildContext context, {
  required InboxController controller,
  ValueChanged<InboxItem>? onPayRequest,
  ValueChanged<InboxItem>? onSaveContact,
  ContactsModel? contactsModel,
  DeviceContacts deviceContacts = const DeviceContacts(),
}) {
  controller.markAllRead();
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: LotusTokens.darkSurfacePaper,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(LotusTokens.radiusXl),
      ),
    ),
    builder: (_) => _InboxSheetBody(
      controller: controller,
      onPayRequest: onPayRequest,
      onSaveContact: onSaveContact,
      contactsModel: contactsModel,
      deviceContacts: deviceContacts,
    ),
  );
}

class _InboxSheetBody extends StatelessWidget {
  const _InboxSheetBody({
    required this.controller,
    this.onPayRequest,
    this.onSaveContact,
    this.contactsModel,
    this.deviceContacts = const DeviceContacts(),
  });

  final InboxController controller;
  final ValueChanged<InboxItem>? onPayRequest;
  final ValueChanged<InboxItem>? onSaveContact;
  final ContactsModel? contactsModel;
  final DeviceContacts deviceContacts;

  Future<void> _handleSaveContact(BuildContext context, InboxItem item) async {
    HapticFeedback.lightImpact();
    if (onSaveContact != null) {
      onSaveContact!(item);
      return;
    }
    final destination = (item.senderPaymentCode ?? item.destination)?.trim();
    if (destination == null || destination.isEmpty) return;
    final contacts =
        contactsModel ?? Provider.of<ContactsModel?>(context, listen: false);
    if (contacts == null) return;
    await showSaveAfterSendSheet(
      context,
      destination: destination,
      contactsModel: contacts,
      deviceContacts: deviceContacts,
      suggestedName: item.senderName,
    );
  }

  void _handlePay(BuildContext context, InboxItem item) {
    HapticFeedback.lightImpact();
    if (onPayRequest != null) {
      Navigator.of(context).pop();
      onPayRequest!(item);
      return;
    }
    final destination = item.destination;
    if (destination != null && destination.trim().isNotEmpty) {
      try {
        context.read<SendModel>().setPayment(
          destination.trim(),
          item.amountSats ?? BigInt.zero,
        );
      } on ProviderNotFoundException {
        // Allow standalone sheet usage in isolated widget trees.
      }
    }
    Navigator.of(context).pop();
    try {
      context.push('/send');
    } catch (_) {
      // Ignore if GoRouter is absent in unit tests.
    }
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.82,
        ),
        child: ListenableBuilder(
          listenable: controller,
          builder: (context, _) {
            final needsAction = controller.needsActionItems;
            final updates = controller.updateItems;

            return Padding(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Container(
                      width: 40,
                      height: 4,
                      decoration: BoxDecoration(
                        color: LotusTokens.darkBorderStrong,
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusPill,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  Row(
                    children: [
                      const Text(
                        'Inbox',
                        style: TextStyle(
                          color: LotusTokens.darkInkPrimary,
                          fontSize: LotusTokens.fontSizeXl,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const Spacer(),
                      IconButton(
                        key: const ValueKey('inbox-close-btn'),
                        tooltip: 'Close inbox',
                        onPressed: () => Navigator.of(context).pop(),
                        icon: const Icon(
                          Icons.close_rounded,
                          color: LotusTokens.darkInkMuted,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  if (needsAction.isEmpty && updates.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 32),
                      child: Column(
                        children: [
                          Icon(
                            Icons.notifications_none_rounded,
                            size: 36,
                            color: LotusTokens.darkInkMuted.withValues(
                              alpha: 0.7,
                            ),
                          ),
                          const SizedBox(height: 10),
                          const Text(
                            'All caught up',
                            style: TextStyle(
                              color: LotusTokens.darkInkPrimary,
                              fontSize: LotusTokens.fontSizeBase,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          const SizedBox(height: 4),
                          const Text(
                            'Payment requests, security alerts, and Lotus updates appear here.',
                            textAlign: TextAlign.center,
                            style: TextStyle(
                              color: LotusTokens.darkInkMuted,
                              fontSize: LotusTokens.fontSizeSm,
                            ),
                          ),
                        ],
                      ),
                    )
                  else
                    Flexible(
                      child: SingleChildScrollView(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            if (needsAction.isNotEmpty) ...[
                              const _SectionHeader(label: 'NEEDS ACTION'),
                              const SizedBox(height: 8),
                              for (final item in needsAction) ...[
                                _NeedsActionCard(
                                  item: item,
                                  onPay: item.kind == InboxItemKind.paymentRequest
                                      ? () => _handlePay(context, item)
                                      : null,
                                  onSaveContact:
                                      (item.kind ==
                                                  InboxItemKind
                                                      .paymentReceipt ||
                                              item.kind ==
                                                  InboxItemKind.giftClaimed) &&
                                              ((item.senderPaymentCode ??
                                                          item.destination)
                                                      ?.trim()
                                                      .isNotEmpty ??
                                                  false)
                                          ? () => unawaited(
                                                _handleSaveContact(
                                                  context,
                                                  item,
                                                ),
                                              )
                                          : null,
                                  onBlock:
                                      (item.kind ==
                                                  InboxItemKind
                                                      .paymentRequest ||
                                              item.kind ==
                                                  InboxItemKind
                                                      .paymentReceipt ||
                                              item.kind ==
                                                  InboxItemKind.giftClaimed) &&
                                              ((item.senderPaymentCode ??
                                                          item.destination)
                                                      ?.trim()
                                                      .isNotEmpty ??
                                                  false)
                                          ? () {
                                              HapticFeedback.mediumImpact();
                                              unawaited(
                                                controller.blockSender(
                                                  (item.senderPaymentCode ??
                                                          item.destination)!
                                                      .trim(),
                                                  dismissItemId: item.id,
                                                ),
                                              );
                                            }
                                          : null,
                                  onDismiss: () {
                                    HapticFeedback.lightImpact();
                                    unawaited(controller.dismissItem(item.id));
                                  },
                                ),
                                const SizedBox(height: 10),
                              ],
                            ],
                            if (updates.isNotEmpty) ...[
                              if (needsAction.isNotEmpty)
                                const SizedBox(height: 6),
                              Row(
                                mainAxisAlignment:
                                    MainAxisAlignment.spaceBetween,
                                children: [
                                  const _SectionHeader(label: 'UPDATES'),
                                  TextButton(
                                    key: const ValueKey('inbox-clear-updates'),
                                    onPressed: () {
                                      HapticFeedback.lightImpact();
                                      controller.clearUpdates();
                                    },
                                    style: TextButton.styleFrom(
                                      foregroundColor:
                                          LotusTokens.darkAccentPrimary,
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                        vertical: 4,
                                      ),
                                      minimumSize: const Size(0, 28),
                                    ),
                                    child: const Text(
                                      'Clear updates',
                                      style: TextStyle(
                                        fontSize: 13,
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 6),
                              for (final item in updates) ...[
                                _UpdateCard(
                                  item: item,
                                  onDismiss: () {
                                    HapticFeedback.lightImpact();
                                    unawaited(controller.dismissItem(item.id));
                                  },
                                ),
                                const SizedBox(height: 8),
                              ],
                            ],
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            );
          },
        ),
      ),
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Text(
      label,
      style: const TextStyle(
        color: LotusTokens.darkInkMuted,
        fontSize: LotusTokens.fontSizeXs,
        fontWeight: FontWeight.w700,
        letterSpacing: 1.2,
      ),
    );
  }
}

class _NeedsActionCard extends StatelessWidget {
  const _NeedsActionCard({
    required this.item,
    required this.onDismiss,
    this.onPay,
    this.onSaveContact,
    this.onBlock,
  });

  final InboxItem item;
  final VoidCallback? onPay;
  final VoidCallback? onSaveContact;
  final VoidCallback? onBlock;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    final isPayment = item.kind == InboxItemKind.paymentRequest;
    final isReceipt = item.kind == InboxItemKind.paymentReceipt;
    final isGiftClaimed = item.kind == InboxItemKind.giftClaimed;
    final accent = isPayment
        ? LotusTokens.darkAccentPrimary
        : (isReceipt || isGiftClaimed)
        ? LotusTokens.darkSemanticSuccess
        : LotusTokens.darkSemanticWarning;
    final accentBg = isPayment
        ? LotusTokens.darkAccentBg
        : (isReceipt || isGiftClaimed)
        ? LotusTokens.darkSemanticSuccessBg
        : LotusTokens.darkSemanticWarningBg;
    final borderColor = isPayment
        ? LotusTokens.darkAccentBorder
        : (isReceipt || isGiftClaimed)
        ? LotusTokens.darkSemanticSuccessBorder
        : LotusTokens.darkSemanticWarningBorder;
    final amountText = item.amountSats != null && item.amountSats! > BigInt.zero
        ? '${isReceipt ? '+' : ''}${formatAmount(amount: item.amountSats!, maximumFractionDigits: 6)}'
        : null;

    return Container(
      key: ValueKey('inbox-item-${item.id}'),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: LotusTokens.darkSurfaceSubtle,
        borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
        border: Border.all(color: borderColor),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 34,
                height: 34,
                decoration: BoxDecoration(
                  color: accentBg,
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  isPayment
                      ? Icons.request_quote_rounded
                      : isGiftClaimed
                      ? Icons.card_giftcard_rounded
                      : isReceipt
                      ? Icons.call_received_rounded
                      : Icons.shield_outlined,
                  size: 18,
                  color: accent,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            item.title,
                            style: const TextStyle(
                              color: LotusTokens.darkInkPrimary,
                              fontSize: LotusTokens.fontSizeSm,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                        if (amountText != null)
                          Text(
                            amountText,
                            style: TextStyle(
                              color: isReceipt
                                  ? LotusTokens.darkSemanticSuccessText
                                  : LotusTokens.darkAccentText,
                              fontSize: LotusTokens.fontSizeSm,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                      ],
                    ),
                    if (item.senderVerified) ...[
                      const SizedBox(height: 4),
                      const Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            Icons.verified_user_outlined,
                            size: 13,
                            color: LotusTokens.darkSemanticSuccessText,
                          ),
                          SizedBox(width: 4),
                          Text(
                            'Verified sender',
                            style: TextStyle(
                              color: LotusTokens.darkSemanticSuccessText,
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                      ),
                    ],
                    if (item.body.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        item.body,
                        style: const TextStyle(
                          color: LotusTokens.darkInkSecondary,
                          fontSize: 13,
                        ),
                      ),
                    ],
                    if (item.tag != null && item.tag!.trim().isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: LotusTokens.darkSurfacePaper,
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusPill,
                          ),
                          border: Border.all(
                            color: LotusTokens.darkBorderDefault,
                          ),
                        ),
                        child: Text(
                          item.tag!.trim(),
                          style: const TextStyle(
                            color: LotusTokens.darkInkSecondary,
                            fontSize: 11,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              if (onBlock != null) ...[
                TextButton(
                  key: ValueKey('inbox-block-${item.id}'),
                  onPressed: onBlock,
                  style: TextButton.styleFrom(
                    foregroundColor: LotusTokens.darkSemanticDangerText,
                    shape: const StadiumBorder(),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 8,
                    ),
                  ),
                  child: const Text('Block'),
                ),
                const SizedBox(width: 4),
              ],
              OutlinedButton(
                key: ValueKey('inbox-dismiss-${item.id}'),
                onPressed: onDismiss,
                style: OutlinedButton.styleFrom(
                  foregroundColor: LotusTokens.darkInkSecondary,
                  side: const BorderSide(color: LotusTokens.darkBorderDefault),
                  shape: const StadiumBorder(),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 8,
                  ),
                ),
                child: const Text('Dismiss'),
              ),
              if (onSaveContact != null) ...[
                const SizedBox(width: 8),
                FilledButton.icon(
                  key: ValueKey('inbox-save-contact-${item.id}'),
                  onPressed: onSaveContact,
                  style: FilledButton.styleFrom(
                    backgroundColor: LotusTokens.darkAccentPrimary,
                    foregroundColor: LotusTokens.darkInkOnAccent,
                    shape: const StadiumBorder(),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 8,
                    ),
                  ),
                  icon: const Icon(Icons.person_add_alt_1_rounded, size: 16),
                  label: const Text(
                    'Add to Contacts',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                ),
              ],
              if (onPay != null) ...[
                const SizedBox(width: 8),
                FilledButton(
                  key: ValueKey('inbox-pay-${item.id}'),
                  onPressed: onPay,
                  style: FilledButton.styleFrom(
                    backgroundColor: LotusTokens.darkAccentPrimary,
                    foregroundColor: LotusTokens.darkInkOnAccent,
                    shape: const StadiumBorder(),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 18,
                      vertical: 8,
                    ),
                  ),
                  child: const Text(
                    'Pay',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

class _UpdateCard extends StatelessWidget {
  const _UpdateCard({
    required this.item,
    required this.onDismiss,
  });

  final InboxItem item;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    final isFortune = item.kind == InboxItemKind.lotusFortune;
    return Container(
      key: ValueKey('inbox-item-${item.id}'),
      padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
      decoration: BoxDecoration(
        color: LotusTokens.darkSurfaceSubtle,
        borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
        border: Border.all(color: LotusTokens.darkBorderDefault),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 32,
            height: 32,
            decoration: BoxDecoration(
              color: isFortune
                  ? LotusTokens.darkAccentBg
                  : LotusTokens.darkSemanticInfoBg,
              shape: BoxShape.circle,
            ),
            child: Icon(
              isFortune ? Icons.auto_awesome_rounded : Icons.event_rounded,
              size: 16,
              color: isFortune
                  ? LotusTokens.darkAccentPrimary
                  : LotusTokens.darkSemanticInfo,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  item.title,
                  style: const TextStyle(
                    color: LotusTokens.darkInkPrimary,
                    fontSize: LotusTokens.fontSizeSm,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                if (item.body.isNotEmpty) ...[
                  const SizedBox(height: 3),
                  Text(
                    item.body,
                    style: const TextStyle(
                      color: LotusTokens.darkInkMuted,
                      fontSize: 13,
                    ),
                  ),
                ],
              ],
            ),
          ),
          IconButton(
            key: ValueKey('inbox-dismiss-${item.id}'),
            tooltip: 'Dismiss update',
            onPressed: onDismiss,
            iconSize: 18,
            padding: const EdgeInsets.all(6),
            constraints: const BoxConstraints(minWidth: 30, minHeight: 30),
            icon: const Icon(
              Icons.close_rounded,
              color: LotusTokens.darkInkMuted,
            ),
          ),
        ],
      ),
    );
  }
}

/// Compact, dismissible pinned banner displayed at the top of Push-Up History
/// whenever pending incoming payment requests await action.
class PendingRequestsPinnedBanner extends StatelessWidget {
  const PendingRequestsPinnedBanner({
    super.key,
    required this.controller,
    this.onPayRequest,
  });

  final InboxController controller;
  final ValueChanged<InboxItem>? onPayRequest;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        if (!controller.showPendingBanner) {
          return const SizedBox.shrink();
        }
        final count = controller.pendingPaymentRequests.length;
        final label = count == 1
            ? '1 pending payment request'
            : '$count pending payment requests';

        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
          child: Material(
            color: LotusTokens.darkAccentBg,
            borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
            child: InkWell(
              key: const ValueKey('history-pending-requests-banner'),
              borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
              onTap: () {
                HapticFeedback.lightImpact();
                showInboxSheet(
                  context,
                  controller: controller,
                  onPayRequest: onPayRequest,
                );
              },
              child: Container(
                padding: const EdgeInsets.fromLTRB(14, 10, 8, 10),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                  border: Border.all(color: LotusTokens.darkAccentBorder),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.notifications_active_rounded,
                      size: 18,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        label,
                        style: const TextStyle(
                          color: LotusTokens.darkInkPrimary,
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    const Text(
                      'Review',
                      style: TextStyle(
                        color: LotusTokens.darkAccentText,
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(width: 4),
                    IconButton(
                      key: const ValueKey('history-pending-banner-dismiss'),
                      tooltip: 'Dismiss banner',
                      onPressed: () {
                        HapticFeedback.lightImpact();
                        controller.dismissPendingBanner();
                      },
                      iconSize: 16,
                      padding: const EdgeInsets.all(4),
                      constraints: const BoxConstraints(
                        minWidth: 28,
                        minHeight: 28,
                      ),
                      icon: const Icon(
                        Icons.close_rounded,
                        color: LotusTokens.darkInkMuted,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
