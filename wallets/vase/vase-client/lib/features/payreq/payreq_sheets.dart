import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCodeNetwork, decodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart'
    show V2Network, formatXpi, maxNativePaymentAtoms, xpiToAtoms;
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/contacts/contacts_model.dart';

import 'payreq_client.dart';
import 'payreq_crypto.dart';

/// Outcome returned by [showRequestFromContactSheet].
class RequestContactResult {
  const RequestContactResult({
    required this.bounced,
    this.requestId,
    this.shareUrl,
  });

  /// True when an E2E encrypted request was bounced to the contact's blind inbox;
  /// false when a fallback shareable link was copied for a plain address.
  final bool bounced;
  final String? requestId;
  final String? shareUrl;
}

/// Outcome returned by [showIncomingPaymentRequestSheet].
enum IncomingPaymentRequestAction { pay, decline }

/// Opens a polished `LotusTokens` bottom sheet to request XPI from [contact].
///
/// For Payment Code contacts, encrypts the request E2E and delivers it via
/// [payreqClient]. For plain `xpi1...` contacts, builds and copies a shareable
/// `https://wallet.lotus.net/send?to=...&amount=...` link.
Future<RequestContactResult?> showRequestFromContactSheet({
  required BuildContext context,
  required WalletContact contact,
  required V2Network network,
  required String? replyDestination,
  String? senderName,
  String? senderPaymentCode,
  Uint8List? senderSecretKey,
  PayreqClient? payreqClient,
}) => showModalBottomSheet<RequestContactResult>(
  context: context,
  isScrollControlled: true,
  backgroundColor: Colors.transparent,
  builder: (_) => _RequestFromContactSheet(
    contact: contact,
    network: network,
    replyDestination: replyDestination,
    senderName: senderName,
    senderPaymentCode: senderPaymentCode,
    senderSecretKey: senderSecretKey,
    payreqClient: payreqClient,
  ),
);

/// Opens a polished `LotusTokens` bottom sheet displaying a decrypted incoming
/// payment request with **Pay** and **Decline** pill actions.
Future<IncomingPaymentRequestAction?> showIncomingPaymentRequestSheet({
  required BuildContext context,
  required PayreqEnvelope envelope,
  Future<void> Function()? onPay,
  Future<void> Function()? onDecline,
}) => showModalBottomSheet<IncomingPaymentRequestAction>(
  context: context,
  isScrollControlled: true,
  backgroundColor: Colors.transparent,
  builder: (_) => _IncomingPaymentRequestSheet(
    envelope: envelope,
    onPay: onPay,
    onDecline: onDecline,
  ),
);

class _RequestFromContactSheet extends StatefulWidget {
  const _RequestFromContactSheet({
    required this.contact,
    required this.network,
    required this.replyDestination,
    this.senderName,
    this.senderPaymentCode,
    this.senderSecretKey,
    this.payreqClient,
  });

  final WalletContact contact;
  final V2Network network;
  final String? replyDestination;
  final String? senderName;
  final String? senderPaymentCode;
  final Uint8List? senderSecretKey;
  final PayreqClient? payreqClient;

  @override
  State<_RequestFromContactSheet> createState() =>
      _RequestFromContactSheetState();
}

class _RequestFromContactSheetState extends State<_RequestFromContactSheet> {
  final _amount = TextEditingController();
  final _memo = TextEditingController();
  final _memoFocus = FocusNode();
  bool _submitting = false;
  String? _error;

  bool get _isPaymentCode =>
      widget.contact.isPaymentCode(network: widget.network);

  LotusPaymentCodeNetwork get _paymentCodeNetwork =>
      widget.network == V2Network.testnet
      ? LotusPaymentCodeNetwork.testnet
      : LotusPaymentCodeNetwork.regtest;

  @override
  void dispose() {
    _amount.dispose();
    _memo.dispose();
    _memoFocus.dispose();
    super.dispose();
  }

  InputDecoration _decoration({required String label, String? hint}) =>
      InputDecoration(
        labelText: label,
        hintText: hint,
        labelStyle: const TextStyle(color: LotusTokens.darkInkSecondary),
        floatingLabelStyle: const TextStyle(
          color: LotusTokens.darkAccentText,
          fontWeight: FontWeight.w600,
        ),
        hintStyle: const TextStyle(color: LotusTokens.darkInkMuted),
        filled: true,
        fillColor: LotusTokens.darkSurfacePaper,
        isDense: true,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: LotusTokens.space4,
          vertical: LotusTokens.space3,
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
          borderSide: const BorderSide(color: LotusTokens.darkBorderDefault),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
          borderSide: const BorderSide(
            color: LotusTokens.darkAccentPrimary,
            width: 1.5,
          ),
        ),
      );

  Future<void> _submit() async {
    if (_submitting) return;
    HapticFeedback.lightImpact();
    final BigInt atoms;
    try {
      atoms = xpiToAtoms(_amount.text.trim());
      if (atoms <= BigInt.zero || atoms > maxNativePaymentAtoms) {
        throw const FormatException();
      }
    } catch (_) {
      setState(() => _error = 'Enter a valid XPI amount greater than zero.');
      return;
    }

    final reply = widget.replyDestination?.trim();
    if (reply == null || reply.isEmpty) {
      setState(
        () => _error = 'Open your wallet first to include a receive address.',
      );
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });

    if (!_isPaymentCode) {
      final shareUrl = buildShareablePaymentRequestUrl(
        to: reply,
        amountAtoms: atoms,
        memo: _memo.text.trim(),
      );
      await Clipboard.setData(ClipboardData(text: shareUrl));
      if (mounted) {
        Navigator.pop(
          context,
          RequestContactResult(bounced: false, shareUrl: shareUrl),
        );
      }
      return;
    }

    final client = widget.payreqClient ?? PayreqClient();
    final ownsClient = widget.payreqClient == null;
    try {
      final recipientCode = decodeLotusPaymentCodeAddress(
        _paymentCodeNetwork,
        widget.contact.address,
      );
      final envelope = PayreqEnvelope.paymentRequest(
        id: generatePayreqId(),
        amountSats: atoms,
        replyDestination: reply,
        memo: _memo.text.trim(),
        sender: PayreqSender(
          name: widget.senderName,
          paymentCode: widget.senderPaymentCode,
        ),
      );
      final sent = await client.sendEnvelope(
        recipientPaymentCode: recipientCode,
        envelope: envelope,
        senderSecretKey: widget.senderSecretKey,
      );
      if (mounted) {
        Navigator.pop(
          context,
          RequestContactResult(bounced: true, requestId: sent.id),
        );
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => _error =
              'Could not deliver encrypted request. Check your connection and try again.',
        );
      }
    } finally {
      if (ownsClient) client.close();
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isEncrypted = _isPaymentCode;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: Container(
        decoration: const BoxDecoration(
          color: LotusTokens.darkSurfaceElevated,
          borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
          border: Border(
            top: BorderSide(color: LotusTokens.darkBorderDefault),
            left: BorderSide(color: LotusTokens.darkBorderDefault),
            right: BorderSide(color: LotusTokens.darkBorderDefault),
          ),
        ),
        child: SafeArea(
          top: false,
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(
              LotusTokens.space5,
              LotusTokens.space3,
              LotusTokens.space5,
              LotusTokens.space5,
            ),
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
                const SizedBox(height: LotusTokens.space4),
                Row(
                  children: [
                    Container(
                      width: 42,
                      height: 42,
                      decoration: BoxDecoration(
                        color: LotusTokens.darkAccentBg,
                        shape: BoxShape.circle,
                        border: Border.all(color: LotusTokens.darkAccentBorder),
                      ),
                      child: const Icon(
                        Icons.request_quote_outlined,
                        color: LotusTokens.darkAccentPrimary,
                        size: 20,
                      ),
                    ),
                    const SizedBox(width: LotusTokens.space3),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Request from ${widget.contact.name}',
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: LotusTokens.darkInkPrimary,
                              fontSize: LotusTokens.fontSizeLg,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            isEncrypted
                                ? 'End-to-end encrypted via Lotus Payment Code'
                                : 'Creates a shareable payment link',
                            style: const TextStyle(
                              color: LotusTokens.darkInkMuted,
                              fontSize: LotusTokens.fontSizeXs,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: LotusTokens.space4),
                TextField(
                  controller: _amount,
                  enabled: !_submitting,
                  autofocus: true,
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                  ),
                  textInputAction: TextInputAction.next,
                  onSubmitted: (_) => _memoFocus.requestFocus(),
                  style: const TextStyle(color: LotusTokens.darkInkPrimary),
                  decoration: _decoration(
                    label: 'Amount (XPI)',
                    hint: '10.00',
                  ),
                ),
                const SizedBox(height: LotusTokens.space3),
                TextField(
                  controller: _memo,
                  focusNode: _memoFocus,
                  enabled: !_submitting,
                  maxLength: 140,
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _submit(),
                  style: const TextStyle(color: LotusTokens.darkInkPrimary),
                  decoration: _decoration(
                    label: 'Memo (optional)',
                    hint: 'Dinner, split bill, etc.',
                  ).copyWith(counterText: ''),
                ),
                if (_error != null) ...[
                  const SizedBox(height: LotusTokens.space3),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: LotusTokens.space3,
                      vertical: LotusTokens.space2,
                    ),
                    decoration: BoxDecoration(
                      color: LotusTokens.darkSemanticDangerBg,
                      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                      border: Border.all(
                        color: LotusTokens.darkSemanticDangerBorder,
                      ),
                    ),
                    child: Text(
                      _error!,
                      style: const TextStyle(
                        color: LotusTokens.darkSemanticDangerText,
                        fontSize: LotusTokens.fontSizeXs,
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: LotusTokens.space5),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: _submitting
                            ? null
                            : () {
                                HapticFeedback.selectionClick();
                                Navigator.pop(context);
                              },
                        style: OutlinedButton.styleFrom(
                          foregroundColor: LotusTokens.darkInkPrimary,
                          side: const BorderSide(
                            color: LotusTokens.darkBorderStrong,
                          ),
                          padding: const EdgeInsets.symmetric(
                            vertical: LotusTokens.space3,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                          ),
                        ),
                        child: const Text('Cancel'),
                      ),
                    ),
                    const SizedBox(width: LotusTokens.space3),
                    Expanded(
                      flex: 2,
                      child: ElevatedButton.icon(
                        onPressed: _submitting ? null : _submit,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: LotusTokens.darkAccentPrimary,
                          foregroundColor: LotusTokens.darkInkOnAccent,
                          padding: const EdgeInsets.symmetric(
                            vertical: LotusTokens.space3,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                          ),
                        ),
                        icon: Icon(
                          isEncrypted ? Icons.lock_outline : Icons.link_rounded,
                          size: 16,
                        ),
                        label: Text(
                          _submitting
                              ? 'Sending…'
                              : isEncrypted
                              ? 'Send request'
                              : 'Copy request link',
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _IncomingPaymentRequestSheet extends StatefulWidget {
  const _IncomingPaymentRequestSheet({
    required this.envelope,
    this.onPay,
    this.onDecline,
  });

  final PayreqEnvelope envelope;
  final Future<void> Function()? onPay;
  final Future<void> Function()? onDecline;

  @override
  State<_IncomingPaymentRequestSheet> createState() =>
      _IncomingPaymentRequestSheetState();
}

class _IncomingPaymentRequestSheetState
    extends State<_IncomingPaymentRequestSheet> {
  bool _busy = false;

  Future<void> _handle(IncomingPaymentRequestAction action) async {
    if (_busy) return;
    HapticFeedback.lightImpact();
    setState(() => _busy = true);
    try {
      if (action == IncomingPaymentRequestAction.pay) {
        await widget.onPay?.call();
      } else {
        await widget.onDecline?.call();
      }
      if (mounted) Navigator.pop(context, action);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final body = widget.envelope.paymentRequestBody;
    final senderLabel = (widget.envelope.sender.name?.trim().isNotEmpty ?? false)
        ? widget.envelope.sender.name!.trim()
        : (body?.replyDestination ?? 'Lotus contact');
    final formattedAmount = body != null
        ? '${formatXpi(body.amountSats)} XPI'
        : 'Unsupported request';
    final memo = body?.memo.trim() ?? '';

    return Container(
      decoration: const BoxDecoration(
        color: LotusTokens.darkSurfaceElevated,
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
        border: Border(
          top: BorderSide(color: LotusTokens.darkBorderDefault),
          left: BorderSide(color: LotusTokens.darkBorderDefault),
          right: BorderSide(color: LotusTokens.darkBorderDefault),
        ),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(
            LotusTokens.space5,
            LotusTokens.space3,
            LotusTokens.space5,
            LotusTokens.space5,
          ),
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
                    borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                  ),
                ),
              ),
              const SizedBox(height: LotusTokens.space4),
              Row(
                children: [
                  Container(
                    width: 42,
                    height: 42,
                    decoration: BoxDecoration(
                      color: LotusTokens.darkAccentBg,
                      shape: BoxShape.circle,
                      border: Border.all(color: LotusTokens.darkAccentBorder),
                    ),
                    child: const Icon(
                      Icons.payments_outlined,
                      color: LotusTokens.darkAccentPrimary,
                      size: 20,
                    ),
                  ),
                  const SizedBox(width: LotusTokens.space3),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Payment request',
                          style: TextStyle(
                            color: LotusTokens.darkInkPrimary,
                            fontSize: LotusTokens.fontSizeLg,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        Text(
                          'From $senderLabel',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: LotusTokens.darkInkSecondary,
                            fontSize: LotusTokens.fontSizeXs,
                          ),
                        ),
                      ],
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: LotusTokens.space2,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: LotusTokens.darkAccentBg,
                      borderRadius: BorderRadius.circular(
                        LotusTokens.radiusPill,
                      ),
                      border: Border.all(color: LotusTokens.darkAccentBorder),
                    ),
                    child: const Text(
                      'Encrypted',
                      style: TextStyle(
                        color: LotusTokens.darkAccentText,
                        fontSize: LotusTokens.fontSizeXs,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: LotusTokens.space4),
              Container(
                padding: const EdgeInsets.all(LotusTokens.space4),
                decoration: BoxDecoration(
                  color: LotusTokens.darkSurfacePaper,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                  border: Border.all(color: LotusTokens.darkBorderDefault),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      formattedAmount,
                      style: const TextStyle(
                        color: LotusTokens.darkInkPrimary,
                        fontSize: LotusTokens.fontSizeX2xl,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    if (memo.isNotEmpty) ...[
                      const SizedBox(height: LotusTokens.space2),
                      Text(
                        memo,
                        style: const TextStyle(
                          color: LotusTokens.darkInkSecondary,
                          fontSize: LotusTokens.fontSizeSm,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: LotusTokens.space5),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _busy
                          ? null
                          : () => _handle(IncomingPaymentRequestAction.decline),
                      style: OutlinedButton.styleFrom(
                        foregroundColor: LotusTokens.darkInkPrimary,
                        side: const BorderSide(
                          color: LotusTokens.darkBorderStrong,
                        ),
                        padding: const EdgeInsets.symmetric(
                          vertical: LotusTokens.space3,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusPill,
                          ),
                        ),
                      ),
                      child: const Text('Decline'),
                    ),
                  ),
                  const SizedBox(width: LotusTokens.space3),
                  Expanded(
                    flex: 2,
                    child: ElevatedButton.icon(
                      onPressed: _busy || body == null
                          ? null
                          : () => _handle(IncomingPaymentRequestAction.pay),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: LotusTokens.darkAccentPrimary,
                        foregroundColor: LotusTokens.darkInkOnAccent,
                        padding: const EdgeInsets.symmetric(
                          vertical: LotusTokens.space3,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusPill,
                          ),
                        ),
                      ),
                      icon: const Icon(Icons.send_rounded, size: 16),
                      label: const Text(
                        'Pay',
                        style: TextStyle(fontWeight: FontWeight.w700),
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
