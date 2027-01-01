
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lotus_dart/v2.dart' show atomsToXpi;
import 'package:provider/provider.dart';
import 'package:vase/config/colors.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/gift/gift_claim_crypto.dart';
import 'package:vase/features/gift/gift_claim_service.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';

Future<GiftSweepResult?> showGiftClaimSheet(
  BuildContext context, {
  required String rawLink,
  ClaimBlobClient? claimBlobClient,
  ContactsModel? contactsModel,
  DeviceContacts? deviceContacts,
  PayreqClient? payreqClient,
  TxNotesStore? notesStore,
}) {
  return showModalBottomSheet<GiftSweepResult>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => GiftClaimSheet(
      rawLink: rawLink,
      claimBlobClient: claimBlobClient,
      contactsModel: contactsModel,
      deviceContacts: deviceContacts,
      payreqClient: payreqClient,
      notesStore: notesStore,
    ),
  );
}

class GiftClaimSheet extends StatefulWidget {
  const GiftClaimSheet({
    super.key,
    required this.rawLink,
    this.claimBlobClient,
    this.contactsModel,
    this.deviceContacts,
    this.payreqClient,
    this.notesStore,
  });

  final String rawLink;
  final ClaimBlobClient? claimBlobClient;
  final ContactsModel? contactsModel;
  final DeviceContacts? deviceContacts;
  final PayreqClient? payreqClient;
  final TxNotesStore? notesStore;

  @override
  State<GiftClaimSheet> createState() => _GiftClaimSheetState();
}

class _GiftClaimSheetState extends State<GiftClaimSheet> {
  final _pinCtrl = TextEditingController();
  bool _loading = true;
  bool _claiming = false;
  String? _error;

  ParsedGiftClaimLink? _parsed;
  String? _shortBlob;
  TwoLayerOuterPayload? _outer;
  GiftSweepResult? _result;

  /// What the coin of the link holds, once it is read. The amount in [_outer]
  /// is only what the sender typed.
  BigInt? _checkedAtoms;
  bool _holdsNoXpi = false;

  @override
  void initState() {
    super.initState();
    _loadLink();
  }

  @override
  void dispose() {
    _pinCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadLink() async {
    if (!context.read<WalletModel>().supportsGiftLinks) {
      _loading = false;
      _error = giftLinksUnavailableMessage;
      return;
    }
    try {
      final parsed = parseGiftClaimLink(widget.rawLink);
      _parsed = parsed;
      if (parsed is ParsedShortGiftClaimLink) {
        final client = widget.claimBlobClient ?? ClaimBlobClient();
        final ownsClient = widget.claimBlobClient == null;
        try {
          final blob = await client.fetchClaimBlob(parsed.claimId);
          final outer = decryptTwoLayerClaimOuter(
            blob: blob,
            urlSecretBytes: parsed.urlSecretBytes,
          );
          if (!mounted) return;
          setState(() {
            _shortBlob = blob;
            _outer = outer;
            _loading = false;
          });
          if (!outer.pinRequired) await _checkCoin(blob, parsed);
        } finally {
          if (ownsClient) client.close();
        }
      } else {
        if (!mounted) return;
        setState(() => _loading = false);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = redactGiftSecret('$e');
      });
    }
  }

  /// Reads the coin of a link without a PIN, so that the sheet shows its value.
  Future<void> _checkCoin(String blob, ParsedShortGiftClaimLink link) async {
    final wallet = context.read<WalletModel>().wallet;
    if (wallet == null) return;
    try {
      final inner = decryptTwoLayerClaimInner(
        blob: blob,
        urlSecretBytes: link.urlSecretBytes,
      );
      inner.claimSecretBytes.fillRange(0, inner.claimSecretBytes.length, 0);
      final (:coin, artifact: _, tipHeight: _) = await findGiftCoin(
        wallet: wallet,
        network: inner.network,
        claimPubkeyHex: inner.claimPubkeyHex,
        refundPubkeyHex: inner.refundPubkeyHex,
        refundHeight: inner.refundHeight,
        txid: inner.txid,
        vout: inner.vout,
      );
      if (mounted) setState(() => _checkedAtoms = coin.output.value);
    } on GiftHoldsNoXpiException catch (e) {
      _showNoXpi(e);
    } catch (_) {
      // The sheet goes on saying that the amount is not checked, and the claim
      // reads the coin again.
    }
  }

  void _showNoXpi(GiftHoldsNoXpiException e) {
    if (!mounted) return;
    setState(() {
      _claiming = false;
      _holdsNoXpi = true;
      _error = e.message;
    });
  }

  Future<void> _claim() async {
    final walletModel = context.read<WalletModel>();
    if (!walletModel.supportsGiftLinks) {
      setState(() => _error = giftLinksUnavailableMessage);
      return;
    }
    final wallet = walletModel.wallet;
    if (wallet == null) {
      setState(() => _error = 'Wallet is not ready yet.');
      return;
    }

    setState(() {
      _claiming = true;
      _error = null;
    });

    Uint8List? secretToZero;
    try {
      final parsed = _parsed;
      if (parsed is ParsedShortGiftClaimLink) {
        final blob = _shortBlob!;
        final pin = (_outer?.pinRequired == true) ? _pinCtrl.text.trim() : '';
        final inner = decryptTwoLayerClaimInner(
          blob: blob,
          urlSecretBytes: parsed.urlSecretBytes,
          pin: pin,
        );
        secretToZero = inner.claimSecretBytes;
        final res = await sweepGiftClaim(
          wallet: wallet,
          network: inner.network,
          claimPubkeyHex: inner.claimPubkeyHex,
          refundPubkeyHex: inner.refundPubkeyHex,
          refundHeight: inner.refundHeight,
          txid: inner.txid,
          vout: inner.vout,
          signingSecretKey: inner.claimSecretBytes,
          methodName: 'claim',
          note: inner.note,
          senderPaymentCode: inner.senderPaymentCode,
          senderName: inner.senderName,
          recipientPaymentCode: walletModel.paymentCodeAddress ?? '',
          contactsModel: widget.contactsModel,
          deviceContacts: widget.deviceContacts,
          payreqClient: widget.payreqClient,
          notesStore: widget.notesStore,
        );
        if (!mounted) return;
        setState(() {
          _result = res;
          _claiming = false;
        });
      } else if (parsed is ParsedServerlessGiftClaimLink) {
        final Uint8List secret;
        if (parsed.pinProtected) {
          secret = decryptClaimSecretWithPin(
            parsed.encryptedClaimSecret,
            _pinCtrl.text.trim(),
          );
        } else {
          secret = parsed.claimSecretBytes!;
        }
        secretToZero = secret;
        final claimPubHex = parsed.claimPubkeyHex.isNotEmpty
            ? parsed.claimPubkeyHex
            : xOnlyPubkeyFromSecret(secret)
                  .map((b) => b.toRadixString(16).padLeft(2, '0'))
                  .join();
        final res = await sweepGiftClaim(
          wallet: wallet,
          network: parsed.network,
          claimPubkeyHex: claimPubHex,
          refundPubkeyHex: parsed.refundPubkeyHex,
          refundHeight: parsed.refundHeight,
          txid: parsed.txid,
          vout: parsed.vout,
          signingSecretKey: secret,
          methodName: 'claim',
          note: parsed.note,
          senderPaymentCode: parsed.senderPaymentCode,
          senderName: parsed.senderName,
          recipientPaymentCode: walletModel.paymentCodeAddress ?? '',
          contactsModel: widget.contactsModel,
          deviceContacts: widget.deviceContacts,
          payreqClient: widget.payreqClient,
          notesStore: widget.notesStore,
        );
        if (!mounted) return;
        setState(() {
          _result = res;
          _claiming = false;
        });
      }
    } on GiftHoldsNoXpiException catch (e) {
      _showNoXpi(e);
    } on GiftAlreadyClaimedException catch (e) {
      if (!mounted) return;
      setState(() {
        _claiming = false;
        _error = e.message;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _claiming = false;
        _error = redactGiftSecret('$e');
      });
    } finally {
      secretToZero?.fillRange(0, secretToZero.length, 0);
    }
  }

  Color _themeAccent(String theme) => switch (theme) {
    'red-envelope' => const Color(0xFFD93829),
    'gold-seal' => const Color(0xFFD4AF37),
    'celebration' => const Color(0xFF9B5DE5),
    _ => AppColors.lotusPink,
  };

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Padding(
        padding: EdgeInsets.all(32),
        child: Center(child: CircularProgressIndicator()),
      );
    }

    if (_result case final res?) {
      return Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Icon(Icons.check_circle, size: 44, color: Colors.greenAccent),
            const SizedBox(height: 12),
            Text(
              'Claimed ${atomsToXpi(res.receivedAtoms)} XPI!',
              style: Theme.of(context).textTheme.titleLarge,
              textAlign: TextAlign.center,
            ),
            if (res.senderPaired)
              const Padding(
                padding: EdgeInsets.only(top: 6),
                child: Text(
                  'Sender added to your Lotus Contacts.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.white70),
                ),
              ),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(res),
              child: const Text('Done'),
            ),
          ],
        ),
      );
    }

    final parsed = _parsed;
    final theme = _outer?.theme ??
        (parsed is ParsedServerlessGiftClaimLink
            ? parsed.theme
            : giftClaimDefaultTheme);
    final accent = _themeAccent(theme);
    final pinRequired = _outer?.pinRequired ??
        (parsed is ParsedServerlessGiftClaimLink && parsed.pinProtected);
    final senderName = _outer?.senderName ??
        (parsed is ParsedServerlessGiftClaimLink ? parsed.senderName : '');
    final amountAtoms = _holdsNoXpi ? null : _checkedAtoms ?? _outer?.amountAtoms;
    final messagePreview = _outer?.messagePreview ??
        (parsed is ParsedServerlessGiftClaimLink ? parsed.note : '');

    return Padding(
      padding: EdgeInsets.only(
        left: 20,
        right: 20,
        top: 20,
        bottom: MediaQuery.of(context).viewInsets.bottom + 20,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Icon(Icons.card_giftcard, size: 44, color: accent),
            const SizedBox(height: 12),
            Text(
              senderName.isNotEmpty
                  ? '$senderName sent you Lotus!'
                  : 'You received a Lotus Payment Link',
              style: Theme.of(context).textTheme.titleLarge,
              textAlign: TextAlign.center,
            ),
            if (amountAtoms != null) ...[
              const SizedBox(height: 8),
              Text(
                '${atomsToXpi(amountAtoms)} XPI',
                style: Theme.of(context)
                    .textTheme
                    .headlineMedium
                    ?.copyWith(color: accent, fontWeight: FontWeight.bold),
                textAlign: TextAlign.center,
              ),
              if (_checkedAtoms == null)
                Text(
                  '${senderName.isNotEmpty ? senderName : 'The sender'} wrote '
                  'this amount. Vase has not checked it yet.',
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white70),
                ),
            ],
            if (messagePreview.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                '"$messagePreview"',
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white70),
              ),
            ],
            if (pinRequired) ...[
              const SizedBox(height: 16),
              TextField(
                controller: _pinCtrl,
                enabled: !_claiming,
                keyboardType: TextInputType.number,
                maxLength: 4,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                decoration: const InputDecoration(
                  labelText: 'Enter 4-digit PIN',
                  counterText: '',
                ),
              ),
            ],
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(
                _error!,
                style: const TextStyle(color: Colors.redAccent),
                textAlign: TextAlign.center,
              ),
            ],
            const SizedBox(height: 16),
            if (parsed != null && !_holdsNoXpi)
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: accent),
                onPressed: _claiming ? null : _claim,
                child: _claiming
                    ? const SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(
                        _checkedAtoms != null
                            ? 'Claim ${atomsToXpi(_checkedAtoms!)} XPI'
                            : 'Claim XPI',
                      ),
              ),
            TextButton(
              onPressed: _claiming ? null : () => Navigator.of(context).pop(),
              child: const Text('Close'),
            ),
          ],
        ),
      ),
    );
  }
}
