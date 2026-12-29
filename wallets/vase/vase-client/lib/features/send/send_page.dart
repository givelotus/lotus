import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/colors.dart';
import 'package:vase/config/constants.dart'
    show activeNetwork, unifiedWalletOrigin, walletNetworkLabel;
import 'package:vase/config/lotus_tokens.dart';

import 'package:vase/config/theme.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/contacts/save_after_send_sheet.dart';
import 'package:vase/features/gift/generate_payment_link_sheet.dart';
import 'package:vase/features/gift/gift_claim_service.dart';
import 'package:vase/features/numpad/numpad_view.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/snowstorm_status_stepper.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/services/biometric_lock_service.dart';
import 'package:lotus_dart/chronik_v2.dart' show ChronikV2Exception, TxStatus;
import 'package:lotus_dart/v2.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        LotusPaymentCode,
        VaseHandleRecord,
        decodeLotusPaymentCodeAddress,
        resolveVaseHandle;
import 'package:vase/utils/currency.dart';
import 'package:vase/utils/payment.dart';
import 'package:vase/wallet/wallet.dart' show PendingPaymentException;

/// Where `@handle` lookups go: the unified Lotus backend, which serves the
/// signed handle directory at `/v1/handles/{handle}`.
const vaseHandleApi = String.fromEnvironment(
  'VASE_HANDLE_API',
  defaultValue: unifiedWalletOrigin,
);

LotusPaymentCode? _decodePaymentCode(
  String value,
  LotusPaymentCodeNetwork network,
) {
  try {
    return decodeLotusPaymentCodeAddress(network, value.trim());
  } on FormatException {
    return null;
  }
}

class SendPage extends HookWidget {
  const SendPage({
    super.key,
    this.notesStore,
    this.contactsModel,
    this.deviceContacts,
    this.payreqClient,
    this.pendingGiftsStore,
    this.claimBlobClient,
  });

  final TxNotesStore? notesStore;
  final ContactsModel? contactsModel;
  final DeviceContacts? deviceContacts;
  final PayreqClient? payreqClient;
  final PendingGiftsStore? pendingGiftsStore;
  final ClaimBlobClient? claimBlobClient;

  @override
  Widget build(BuildContext context) {
    final sendModel = context.watch<SendModel>();
    final supportsGiftLinks = context.select<WalletModel, bool>(
      (model) => model.supportsGiftLinks,
    );
    final spendableBalance = context.select<WalletModel, BigInt?>(
      (model) => model.balance?.balance,
    );
    final amountCtrl = useTextEditingController();
    final addressCtrl = useTextEditingController();
    final noteCtrl = useTextEditingController();
    final selectedTag = useState('');
    final noteHasText = useState(false);
    final shareReceiptOverride = useState<bool?>(null);
    final verifiedHandle = useState<VaseHandleRecord?>(null);
    final handleLoading = useState(false);
    final handleError = useState<String?>(null);
    final lookupGeneration = useRef(0);

    useEffect(() {
      void listener() {
        final hasText = noteCtrl.text.trim().isNotEmpty;
        if (noteHasText.value != hasText) {
          noteHasText.value = hasText;
        }
      }

      noteCtrl.addListener(listener);
      return () => noteCtrl.removeListener(listener);
    }, [noteCtrl]);

    final shareReceiptEnabled = shareReceiptOverride.value ?? noteHasText.value;

    amountCtrl.text = sendModel.amount > BigInt.zero
        ? formatAmount(amount: sendModel.amount)
        : '';
    addressCtrl.text = sendModel.address;
    final hasAddress = addressCtrl.text.trim().isNotEmpty;
    final trimmedRecipient = sendModel.address.trim();
    final isHandle = trimmedRecipient.startsWith('@') ||
        (trimmedRecipient.contains('@') && !trimmedRecipient.contains(' '));
    useEffect(() {
      if (!isHandle ||
          verifiedHandle.value?.handle !=
              sendModel.address.trim().substring(1)) {
        verifiedHandle.value = null;
      }
      return null;
    }, [sendModel.address]);
    final exceedsBalance =
        spendableBalance != null &&
        sendModel.amount > BigInt.zero &&
        sendModel.amount > spendableBalance;
    final canGenerateLink = sendModel.amount > BigInt.zero && !exceedsBalance;
    final sendEnabled =
        amountCtrl.text.isNotEmpty &&
        !exceedsBalance &&
        addressCtrl.text.isNotEmpty &&
        (!isHandle ||
            verifiedHandle.value?.handle ==
                sendModel.address.trim().substring(1));

    void updateAddress(String value) {
      sendModel.setAddress(value);
      final generation = ++lookupGeneration.value;
      verifiedHandle.value = null;
      handleError.value = null;
      handleLoading.value = false;
      final trimmed = value.trim();
      if (!trimmed.startsWith('@')) return;
      if (vaseHandleApi.isEmpty) {
        handleError.value = 'Handle lookup is not configured.';
        return;
      }
      handleLoading.value = true;
      final descriptor = LotusPaymentCodeNetwork.forNetwork(
        context.read<WalletModel>().network,
      );
      unawaited(
        resolveVaseHandle(vaseHandleApi, trimmed, descriptor)
            .then((record) {
              if (!context.mounted || generation != lookupGeneration.value) {
                return;
              }
              verifiedHandle.value = record;
              handleLoading.value = false;
            })
            .catchError((Object _) {
              if (!context.mounted || generation != lookupGeneration.value) {
                return;
              }
              handleLoading.value = false;
              handleError.value = 'Could not verify this handle.';
            }),
      );
    }

    return Scaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          splashRadius: AppTheme.splashRadius,
          onPressed: () => context.canPop() ? context.pop() : context.go('/'),
          icon: const Icon(Icons.navigate_before),
        ),
        title: const Text('Send'),
        centerTitle: true,
      ),
      body: Center(
        child: Column(
          children: [
            Expanded(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  children: [
                    InkWell(
                      onTap: () async {
                        final amount = await showAmountCalculator(
                          context,
                          initialAmount: sendModel.amount,
                        );
                        if (context.mounted && amount != null) {
                          sendModel.setAmount(amount);
                        }
                      },
                      child: Row(
                        children: [
                          Expanded(
                            child: IgnorePointer(
                              child: TextField(
                                minLines: 1,
                                maxLines: 2,
                                readOnly: true,
                                style: exceedsBalance
                                    ? TextStyle(
                                        color: Theme.of(context)
                                            .colorScheme
                                            .error,
                                      )
                                    : null,
                                decoration: InputDecoration(
                                  labelText: 'Amount',
                                  floatingLabelBehavior:
                                      FloatingLabelBehavior.always,
                                  hintText: 'Enter or scan qr code',
                                  errorText: exceedsBalance
                                      ? 'Exceeds spendable balance'
                                      : null,
                                  labelStyle: TextStyle(
                                    color: exceedsBalance
                                        ? Theme.of(context).colorScheme.error
                                        : AppColors.lotusPink,
                                  ),
                                  border: InputBorder.none,
                                ),
                                controller: amountCtrl,
                              ),
                            ),
                          ),
                          if (amountCtrl.text.isNotEmpty)
                            IconButton(
                              splashRadius: AppTheme.splashRadius,
                              icon: const Icon(
                                Icons.close,
                                color: Colors.white70,
                              ),
                              onPressed: () {
                                sendModel.setAmount(BigInt.zero);
                              },
                            ),
                        ],
                      ),
                    ),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: TextField(
                            minLines: 1,
                            maxLines: 2,
                            readOnly: false,
                            decoration: InputDecoration(
                              labelText: 'Address',
                              floatingLabelBehavior:
                                  FloatingLabelBehavior.always,
                              hintText: 'Address, user@domain.com, or scan QR',
                              labelStyle: const TextStyle(
                                color: AppColors.lotusPink,
                              ),
                              border: InputBorder.none,
                              suffixIcon: addressCtrl.text.isNotEmpty
                                  ? IconButton(
                                      splashRadius: AppTheme.splashRadius,
                                      icon: const Icon(
                                        Icons.close,
                                        color: Colors.white70,
                                      ),
                                      onPressed: () {
                                        sendModel.setAddress("");
                                      },
                                    )
                                  : null,
                            ),
                            controller: addressCtrl,
                            onChanged: (String value) {
                              updateAddress(value);
                            },
                          ),
                        ),
                        const SizedBox(width: 16),
                        TextButton(
                          style: TextButton.styleFrom(
                            backgroundColor: Colors.white24,
                            shape: const CircleBorder(),
                            padding: const EdgeInsets.all(12),
                            elevation: 0,
                          ),
                          onPressed: () async {
                            final data = await Clipboard.getData('text/plain');
                            if (!context.mounted) return;
                            try {
                              final payment = parsePayment(data?.text ?? '');
                              sendModel.setPayment(
                                payment.address,
                                payment.amount,
                              );
                            } catch (_) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(
                                  content: Text(
                                    'Unable to parse payment from clipboard',
                                  ),
                                ),
                              );
                              return;
                            }
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text('Pasted address from clipboard'),
                                duration: Duration(seconds: 3),
                              ),
                            );
                          },
                          child: const Icon(Icons.paste, color: Colors.white),
                        ),
                      ],
                    ),
                    if (isHandle)
                      Align(
                        alignment: Alignment.centerLeft,
                        child: Text(
                          verifiedHandle.value != null
                              ? 'Verified ${verifiedHandle.value!.handle.contains('@') ? verifiedHandle.value!.handle : '@${verifiedHandle.value!.handle}'}'
                              : handleLoading.value
                              ? 'Verifying handle…'
                              : handleError.value ??
                                    'Enter a handle (user@domain.com) to verify it.',
                          key: const ValueKey('vase-handle-status'),
                          style: TextStyle(
                            color: verifiedHandle.value != null
                                ? LotusTokens.darkSemanticSuccessText
                                : null,
                          ),
                        ),
                      ),
                    if (!isHandle &&
                        sendModel.isPaymentCode(
                          network: context.read<WalletModel>().network,
                        ))
                      Padding(
                        padding: const EdgeInsets.only(top: LotusTokens.space2),
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: Container(
                            key: const ValueKey('send-payment-code-badge'),
                            padding: const EdgeInsets.symmetric(
                              horizontal: LotusTokens.space3,
                              vertical: LotusTokens.space1,
                            ),
                            decoration: BoxDecoration(
                              color: LotusTokens.darkAccentBg,
                              borderRadius: BorderRadius.circular(
                                LotusTokens.radiusPill,
                              ),
                              border: Border.all(
                                color: LotusTokens.darkAccentBorder,
                              ),
                            ),
                            child: const Text(
                              'Reusable payment code · Private',
                              style: TextStyle(
                                color: LotusTokens.darkAccentText,
                                fontSize: LotusTokens.fontSizeXs,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                        ),
                      ),
                    const SizedBox(height: 12),
                    Theme(
                      data: Theme.of(
                        context,
                      ).copyWith(dividerColor: Colors.transparent),
                      child: ExpansionTile(
                        key: const ValueKey('send-annotation-tile'),
                        tilePadding: EdgeInsets.zero,
                        childrenPadding: const EdgeInsets.only(bottom: 8),
                        title: Text(
                          selectedTag.value.isNotEmpty ||
                                  noteCtrl.text.trim().isNotEmpty
                              ? 'Private Note & Tag (${selectedTag.value.isNotEmpty ? selectedTag.value : 'Note'})'
                              : 'Private Note & Tag (optional)',
                          style: const TextStyle(
                            color: LotusTokens.darkInkSecondary,
                            fontSize: 14,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        children: [
                          Align(
                            alignment: Alignment.centerLeft,
                            child: Wrap(
                              spacing: 8,
                              runSpacing: 6,
                              children: [
                                for (final preset in txAnnotationPresetTags)
                                  ChoiceChip(
                                    label: Text(preset),
                                    selected: selectedTag.value == preset,
                                    selectedColor: LotusTokens.darkAccentBg,
                                    backgroundColor:
                                        LotusTokens.darkSurfaceSubtle,
                                    labelStyle: TextStyle(
                                      color: selectedTag.value == preset
                                          ? LotusTokens.darkAccentPrimary
                                          : LotusTokens.darkInkSecondary,
                                      fontSize: 12,
                                      fontWeight: FontWeight.w600,
                                    ),
                                    side: BorderSide(
                                      color: selectedTag.value == preset
                                          ? LotusTokens.darkAccentPrimary
                                          : LotusTokens.darkBorderDefault,
                                    ),
                                    onSelected: (isSelected) {
                                      HapticFeedback.selectionClick();
                                      selectedTag.value = isSelected
                                          ? preset
                                          : '';
                                    },
                                  ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 8),
                          TextField(
                            key: const ValueKey('send-note-field'),
                            controller: noteCtrl,
                            maxLength: txNoteMaxLength,
                            maxLines: 2,
                            style: const TextStyle(
                              color: LotusTokens.darkInkPrimary,
                            ),
                            decoration: InputDecoration(
                              hintText:
                                  'Private note (stored only on this device)…',
                              hintStyle: const TextStyle(
                                color: LotusTokens.darkInkMuted,
                              ),
                              isDense: true,
                              filled: true,
                              fillColor: LotusTokens.darkSurfaceSubtle,
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(
                                  LotusTokens.radiusMd,
                                ),
                                borderSide: const BorderSide(
                                  color: LotusTokens.darkBorderDefault,
                                ),
                              ),
                            ),
                          ),
                          if (verifiedHandle.value != null ||
                              (!isHandle &&
                                  sendModel.isPaymentCode(
                                    network: context
                                        .read<WalletModel>()
                                        .network,
                                  ))) ...[
                            const SizedBox(height: 6),
                            SwitchListTile.adaptive(
                              key: const ValueKey('send-share-receipt-toggle'),
                              contentPadding: EdgeInsets.zero,
                              dense: true,
                              value: shareReceiptEnabled,
                              activeThumbColor: LotusTokens.darkAccentPrimary,
                              title: const Text(
                                'Share note & my payment code with recipient',
                                style: TextStyle(
                                  color: LotusTokens.darkInkSecondary,
                                  fontSize: 13,
                                  fontWeight: FontWeight.w500,
                                ),
                              ),
                              subtitle: const Text(
                                'End-to-end encrypted receipt via Lotus blind inbox',
                                style: TextStyle(
                                  color: LotusTokens.darkInkMuted,
                                  fontSize: 11,
                                ),
                              ),
                              onChanged: (value) {
                                HapticFeedback.selectionClick();
                                shareReceiptOverride.value = value;
                              },
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
      floatingActionButton: !supportsGiftLinks && !hasAddress
          ? null
          : !hasAddress
          ? FloatingActionButton.extended(
              tooltip: 'Generate Payment Link',
              backgroundColor: canGenerateLink
                  ? AppColors.lotusPink
                  : Colors.grey,
              elevation: canGenerateLink ? 1 : 0,
              onPressed: canGenerateLink
                  ? () async {
                      if (sendModel.reviewOpen) return;
                      sendModel.reviewOpen = true;
                      try {
                        final created = await showGeneratePaymentLinkSheet(
                          context,
                          amountAtoms: sendModel.amount,
                          initialNote: noteCtrl.text,
                          pendingGiftsStore: pendingGiftsStore,
                          claimBlobClient: claimBlobClient,
                          notesStore: notesStore,
                        );
                        if (context.mounted && created != null) {
                          sendModel.clear();
                          noteCtrl.clear();
                          selectedTag.value = '';
                          shareReceiptOverride.value = null;
                        }
                      } finally {
                        sendModel.reviewOpen = false;
                      }
                    }
                  : null,
              icon: const Icon(Icons.link, color: Colors.white),
              label: const Text(
                'Generate Payment Link',
                style: TextStyle(color: Colors.white),
              ),
            )
          : FloatingActionButton.extended(
              tooltip: 'Review payment',
              backgroundColor: sendEnabled ? AppColors.lotusPink : Colors.grey,
              elevation: sendEnabled ? 1 : 0,
              onPressed: sendEnabled
                  ? () async {
                      if (sendModel.reviewOpen) return;
                      final address = sendModel.address;
                      final amount = sendModel.amount;
                      final currentHandle = verifiedHandle.value;
                      final resolvedAddress =
                          currentHandle?.paymentCode ?? address;
                      final descriptor = LotusPaymentCodeNetwork.forNetwork(
                        context.read<WalletModel>().network,
                      );
                      final paymentCode =
                          currentHandle?.decodedPaymentCode ??
                          _decodePaymentCode(resolvedAddress, descriptor);
                      if (paymentCode == null) {
                        try {
                          parseRecipient(resolvedAddress);
                        } on V2AddressException {
                          return;
                        }
                      }
                      sendModel.reviewOpen = true;
                      String? sentTxid;
                      try {
                        await showModalBottomSheet<void>(
                          context: context,
                          isDismissible: false,
                          enableDrag: false,
                          isScrollControlled: true,
                          builder: (_) => TransactionModal(
                            address: resolvedAddress,
                            amount: amount,
                            paymentCode: paymentCode,
                            verifiedHandle: currentHandle?.handle,
                            privateNote: noteCtrl.text,
                            privateTag: selectedTag.value,
                            shareReceiptWithRecipient:
                                paymentCode != null && shareReceiptEnabled,
                            notesStore: notesStore,
                            payreqClient: payreqClient,
                            onSent: (txid) {
                              sentTxid = txid;
                            },
                            onConsumed: () {
                              if (context.mounted &&
                                  sendModel.address == address &&
                                  sendModel.amount == amount) {
                                sendModel.clear();
                                noteCtrl.clear();
                                selectedTag.value = '';
                                shareReceiptOverride.value = null;
                              }
                            },
                          ),
                        );
                      } finally {
                        sendModel.reviewOpen = false;
                      }
                      if (context.mounted && sentTxid != null) {
                        final contacts =
                            contactsModel ??
                            Provider.of<ContactsModel?>(context, listen: false);
                        if (contacts != null) {
                          await showSaveAfterSendSheet(
                            context,
                            destination: resolvedAddress,
                            contactsModel: contacts,
                            deviceContacts:
                                deviceContacts ?? const DeviceContacts(),
                            suggestedName: currentHandle?.handle,
                          );
                        }
                      }
                    }
                  : null,
              icon: const Icon(Icons.check, color: Colors.white),
              label: const Text('Send', style: TextStyle(color: Colors.white)),
            ),
    );
  }
}

class TransactionModal extends HookWidget {
  const TransactionModal({
    super.key,
    required this.address,
    required this.amount,
    required this.onConsumed,
    this.onSent,
    this.paymentCode,
    this.verifiedHandle,
    this.privateNote = '',
    this.privateTag = '',
    this.shareReceiptWithRecipient = false,
    this.notesStore,
    this.payreqClient,
    this.biometricLockService,
  });

  final String address;
  final BigInt amount;
  final VoidCallback onConsumed;
  final ValueChanged<String>? onSent;
  final LotusPaymentCode? paymentCode;
  final String? verifiedHandle;
  final String privateNote;
  final String privateTag;
  final bool shareReceiptWithRecipient;
  final TxNotesStore? notesStore;
  final PayreqClient? payreqClient;
  final BiometricLockService? biometricLockService;

  @override
  Widget build(BuildContext context) {
    final loading = useState(false);
    final transactionId = useState<String?>(null);
    final failure = useState<String?>(null);
    final checking = useState(false);
    final recovered = useState(false);
    final closed = useState(false);
    final txid = transactionId.value;
    final walletModel = context.watch<WalletModel>();
    final wallet = walletModel.wallet;
    // The fee shown for review. Sending pays at most this fee.
    final quotedFee = useState<BigInt?>(null);

    Future<void> quote() async {
      if (wallet == null) return;
      try {
        final fee = paymentCode == null
            ? await wallet.quoteTransaction(parseRecipient(address), amount)
            : await wallet.quotePaymentCodeTransaction(paymentCode!, amount);
        if (context.mounted) quotedFee.value = fee;
      } on V2PaymentException catch (e) {
        if (context.mounted) failure.value = e.reason;
      } on V2AddressException {
        if (context.mounted) failure.value = 'Invalid Lotus address.';
      } catch (_) {
        if (context.mounted) {
          failure.value =
              'The network fee is unavailable. Try again in a moment.';
        }
      }
    }

    useEffect(() {
      unawaited(quote());
      return null;
    }, [wallet]);

    void consume(String? paymentId, {bool earlier = false}) {
      if (!context.mounted) return;
      closed.value = true;
      recovered.value = earlier;
      transactionId.value = paymentId;
      if (paymentId != null &&
          paymentId.isNotEmpty &&
          (privateNote.trim().isNotEmpty || privateTag.trim().isNotEmpty)) {
        final store = notesStore ?? TxNotesStore();
        unawaited(
          (store.loaded ? Future<void>.value() : store.load()).then(
            (_) => store.setAnnotation(
              paymentId,
              note: privateNote,
              tag: privateTag,
            ),
          ),
        );
      }
      if (!earlier &&
          paymentId != null &&
          paymentId.isNotEmpty &&
          paymentCode != null &&
          shareReceiptWithRecipient) {
        final senderPaymentCode = walletModel.paymentCodeAddress;
        final envelope = PayreqEnvelope.paymentReceipt(
          id: generatePayreqId(),
          amountSats: amount,
          txid: paymentId,
          note: privateNote.trim(),
          tag: privateTag.trim(),
          replyDestination: senderPaymentCode,
          sender: PayreqSender(paymentCode: senderPaymentCode),
        );
        final client = payreqClient ?? PayreqClient();
        final ownsClient = payreqClient == null;
        unawaited(
          client
              .sendEnvelope(
                recipientPaymentCode: paymentCode!,
                envelope: envelope,
                senderSecretKey:
                    walletModel.wallet?.keys.paymentCodeKeys?.scanSecret,
              )
              .then<void>((_) {}, onError: (Object _) {})
              .whenComplete(() {
                if (ownsClient) client.close();
              }),
        );
      }
      if (!earlier && paymentId != null && paymentId.isNotEmpty) {
        onSent?.call(paymentId);
      }
      onConsumed();
    }

    Future<void> confirm() async {
      if (loading.value || closed.value || wallet == null) return;
      final bio =
          biometricLockService ??
          Provider.of<BiometricLockService?>(context, listen: false);
      if (bio != null && bio.enabled && !checking.value) {
        final authenticated = await bio.authenticateForAction(
          SensitiveWalletAction.sendPayment,
        );
        if (!authenticated) {
          if (context.mounted) {
            failure.value =
                bio.lastError ?? 'Authentication required to send XPI.';
          }
          return;
        }
      }
      loading.value = true;
      failure.value = null;
      try {
        if (checking.value) {
          final previous = await wallet.checkPendingPayment();
          consume(previous, earlier: true);
          if (previous == null && context.mounted) {
            failure.value =
                'No pending payment record was found. Check your wallet before opening a new payment.';
          }
          return;
        }
        final expectedFee = quotedFee.value;
        if (expectedFee == null) return;
        final transaction = paymentCode == null
            ? await wallet.sendTransaction(
                parseRecipient(address),
                amount,
                expectedFee: expectedFee,
              )
            : await wallet.sendPaymentCodeTransaction(
                paymentCode!,
                amount,
                expectedFee: expectedFee,
              );
        consume(wallet.receiptTransactionId(transaction.txid));
      } on PaymentFeeChangedException catch (e) {
        // Nothing was signed. Show the new fee for review before another try.
        if (context.mounted) {
          quotedFee.value = e.fee;
          failure.value = e.reason;
        }
      } on V2PaymentException catch (e) {
        if (context.mounted) failure.value = e.reason;
      } on V2AddressException {
        if (context.mounted) failure.value = 'Invalid Lotus address.';
      } on PendingPaymentException catch (error) {
        if (context.mounted) {
          if (error.recoveredTxid case final previous?) {
            consume(previous, earlier: true);
          } else {
            checking.value = true;
            failure.value =
                'Payment status is unknown. Check its status before opening another payment.';
          }
        }
      } on ChronikV2Exception {
        if (context.mounted) {
          failure.value = 'The Lotus node rejected this payment.';
        }
      } catch (_) {
        if (context.mounted) failure.value = 'Payment could not be sent.';
      } finally {
        if (context.mounted) loading.value = false;
      }
    }

    return PopScope(
      canPop: !loading.value,
      child: SafeArea(
        minimum: const EdgeInsets.all(16),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                recovered.value
                    ? (txid == null
                          ? 'Payment status'
                          : 'Earlier transaction found')
                    : (txid == null ? 'Review payment' : 'Transaction sent!'),
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 12),
              if (!recovered.value) ...[
                Text(formatAmount(amount: amount)),
                if (quotedFee.value case final fee?) ...[
                  Text('Network fee: ${formatAmount(amount: fee)}'),
                  Text('Total: ${formatAmount(amount: amount + fee)}'),
                ] else if (txid == null && !closed.value)
                  const Text('Network fee: checking…'),
                SelectableText(address),
                if (verifiedHandle != null)
                  Text(
                    'Verified ${verifiedHandle!.contains('@') ? verifiedHandle! : '@${verifiedHandle!}'}',
                  ),
              ],
              Text(walletNetworkLabel(activeNetwork)),
              if (txid != null) ...[
                const SizedBox(height: 12),
                LiveSnowstormStatusStepper(
                  txid: txid,
                  initialStatus:
                      walletModel.txStatusFor(txid) ??
                      TxStatus.TX_STATUS_UNCONFIRMED,
                ),
                const SizedBox(height: 12),
                const Text('Transaction ID'),
                SelectableText(txid),
                TextButton(
                  onPressed: () => Clipboard.setData(ClipboardData(text: txid)),
                  child: const Text('Copy transaction ID'),
                ),
              ] else if (loading.value) ...[
                const SizedBox(height: 12),
                const Center(child: CircularProgressIndicator()),
              ] else ...[
                if (failure.value != null || wallet == null)
                  Semantics(
                    liveRegion: true,
                    child: Text(failure.value ?? 'Wallet unavailable'),
                  ),
                if (wallet != null && !closed.value) ...[
                  const SizedBox(height: 12),
                  FilledButton(
                    onPressed: checking.value || quotedFee.value != null
                        ? confirm
                        : null,
                    child: Text(
                      checking.value
                          ? 'Check payment status'
                          : 'Confirm & send',
                    ),
                  ),
                ],
              ],
              TextButton(
                onPressed: loading.value
                    ? null
                    : () => Navigator.of(context).pop(),
                child: Text(closed.value ? 'Done' : 'Cancel'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
