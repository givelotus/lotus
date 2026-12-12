import 'dart:math';
import 'dart:typed_data';

import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCode,
        LotusPaymentCodeBinding,
        LotusPaymentCodeNetwork,
        createLotusPaymentCodePayment,
        decodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/wallet/wallet.dart';

/// Minimum and maximum recipients for a single Lotus Rain transaction.
const int rainMinRecipients = 1;
const int rainMaxRecipients = 100;

/// Preset percentage choices of spendable balance.
const List<int> rainPresetPercentages = [1, 5, 10, 25];

/// A recipient participating in a Lotus Rain transaction.
class RainRecipient {
  const RainRecipient({
    required this.id,
    required this.name,
    required this.address,
    this.paymentCode,
  });

  final String id;
  final String name;
  final String address;
  final LotusPaymentCode? paymentCode;

  bool get hasPaymentCode => paymentCode != null;

  factory RainRecipient.fromContact(
    WalletContact contact, {
    required LotusPaymentCodeNetwork paymentCodeNetwork,
  }) {
    LotusPaymentCode? decoded;
    try {
      decoded = decodeLotusPaymentCodeAddress(
        paymentCodeNetwork,
        contact.address.trim(),
      );
    } on FormatException {
      decoded = null;
    }
    return RainRecipient(
      id: contact.id,
      name: contact.name,
      address: contact.address,
      paymentCode: decoded,
    );
  }
}

/// Deterministic integer atom allocation for one Rain recipient.
class RainSplitAllocation {
  const RainSplitAllocation({required this.recipient, required this.atoms});

  final RainRecipient recipient;
  final BigInt atoms;
}

/// Summary returned after broadcasting a single-tx Lotus Rain and bouncing
/// individual E2E Rapture CBOR receipts.
class RainResult {
  const RainResult({
    required this.txid,
    required this.totalAtoms,
    required this.feeAtoms,
    required this.allocations,
    required this.notifiedCount,
    required this.notifiableCount,
  });

  final String txid;
  final BigInt totalAtoms;
  final BigInt feeAtoms;
  final List<RainSplitAllocation> allocations;
  final int notifiedCount;
  final int notifiableCount;

  /// Human-readable completion summary, e.g. `"Rained to 5 contacts (4 notified)"`.
  String get summaryMessage {
    final noun = allocations.length == 1 ? 'contact' : 'contacts';
    if (notifiableCount == 0) {
      return 'Rained to ${allocations.length} $noun';
    }
    return 'Rained to ${allocations.length} $noun ($notifiedCount notified)';
  }
}

/// Computes `floor(spendableAtoms * percent / 100)` using exact `BigInt` math.
BigInt computeRainAmountFromPercent(BigInt spendableAtoms, int percent) {
  if (spendableAtoms.isNegative) {
    throw ArgumentError('spendableAtoms must be non-negative');
  }
  if (percent < 1 || percent > 100) {
    throw ArgumentError('percent must be between 1 and 100');
  }
  return (spendableAtoms * BigInt.from(percent)) ~/ BigInt.from(100);
}

/// Selects up to [count] (`1..100`) random contacts from [contacts] using
/// Fisher-Yates shuffle.
List<WalletContact> pickRandomRainContacts(
  List<WalletContact> contacts,
  int count, {
  Random? random,
}) {
  if (count < rainMinRecipients || count > rainMaxRecipients) {
    throw ArgumentError(
      'Recipient count must be between $rainMinRecipients and $rainMaxRecipients.',
    );
  }
  final pool = List<WalletContact>.of(contacts);
  final rng = random ?? Random.secure();
  for (var i = pool.length - 1; i > 0; i--) {
    final j = rng.nextInt(i + 1);
    final tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  return pool.take(count).toList(growable: false);
}

/// Splits [totalAtoms] deterministically across [recipients] using exact
/// `BigInt` integer division (zero floating-point drift).
///
/// Enforces:
/// - `1 <= recipients.length <= 100`
/// - `floor(totalAtoms / N) >= dustLimitAtoms`
/// - `sum(allocations.atoms) == totalAtoms` (remainder `totalAtoms % N`
///   distributed +1 atom to the first `rem` recipients).
List<RainSplitAllocation> computeRainSplit(
  BigInt totalAtoms,
  List<RainRecipient> recipients, {
  required BigInt dustLimitAtoms,
}) {
  if (recipients.length < rainMinRecipients ||
      recipients.length > rainMaxRecipients) {
    throw ArgumentError(
      'Choose between $rainMinRecipients and $rainMaxRecipients recipients.',
    );
  }
  if (totalAtoms <= BigInt.zero) {
    throw ArgumentError('Rain amount must be positive.');
  }
  final n = BigInt.from(recipients.length);
  final base = totalAtoms ~/ n;
  if (base < dustLimitAtoms) {
    throw ArgumentError(
      'Each recipient must receive at least ${atomsToXpi(dustLimitAtoms)} XPI.',
    );
  }
  final rem = (totalAtoms % n).toInt();
  return [
    for (var i = 0; i < recipients.length; i++)
      RainSplitAllocation(
        recipient: recipients[i],
        atoms: i < rem ? base + BigInt.one : base,
      ),
  ];
}

Uint8List _secureEphemeralScalar(Random rng) {
  final order = BigInt.parse(
    'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
    radix: 16,
  );
  while (true) {
    final candidate = Uint8List.fromList(
      List.generate(32, (_) => rng.nextInt(256)),
    );
    final scalar = candidate.fold<BigInt>(
      BigInt.zero,
      (v, b) => (v << 8) | BigInt.from(b),
    );
    if (scalar > BigInt.zero && scalar < order) return candidate;
  }
}

/// Executes a Lotus Rain:
/// 1. Validates and computes exact integer [BigInt] split (`>= dustLimitAtoms`).
/// 2. Derives fresh stealth outputs + notification burn outputs for each
///    Payment Code recipient (or direct `xpi1...` address).
/// 3. Broadcasts ONE single atomic multi-output native transaction.
/// 4. Persists a private local note on the transaction if [message] is set.
/// 5. Sends an individual private E2E Rapture CBOR v1 `payment_receipt` to each
///    Payment Code recipient's `/api/v1/payreq/inbox` containing ONLY that
///    recipient's own amount, txid, and message (never leaking other recipients).
///    Partial inbox delivery failures never fail the on-chain Rain.
Future<RainResult> executeLotusRain({
  required Wallet wallet,
  required BigInt totalAtoms,
  required List<RainRecipient> recipients,
  String message = '',
  String? senderPaymentCode,
  String? senderName,
  PayreqClient? payreqClient,
  TxNotesStore? notesStore,
  BigInt? dustLimitAtoms,
  Random? random,
}) async {
  if (!wallet.supportsPaymentCodes &&
      recipients.any((recipient) => recipient.paymentCode != null)) {
    throw StateError('Payment codes are unavailable for this wallet.');
  }
  final chronik = wallet.chronik;
  if (chronik == null) throw StateError('Payment fees are unavailable.');
  await chronik.verifyIdentity();
  final allocations = computeRainSplit(
    totalAtoms,
    recipients,
    dustLimitAtoms:
        dustLimitAtoms ?? (await chronik.feeParameters()).dustLimitAtoms,
  );
  final rng = random ?? Random.secure();
  final network = wallet.network;
  final pcNetwork = network == V2Network.testnet
      ? LotusPaymentCodeNetwork.testnet
      : LotusPaymentCodeNetwork.regtest;
  final pcBinding = LotusPaymentCodeBinding.forNetwork(pcNetwork);

  final v2Recipients = <V2Recipient>[];
  final notifications = <V2Output>[];

  for (final alloc in allocations) {
    final pc = alloc.recipient.paymentCode;
    if (pc != null) {
      final ephemeral = _secureEphemeralScalar(rng);
      try {
        final target = createLotusPaymentCodePayment(
          pcNetwork,
          pcBinding,
          pc,
          ephemeral,
        );
        final destination = V2Address.decode(
          target.destinationAddress,
          network: network,
        );
        v2Recipients.add(V2Recipient(destination, alloc.atoms));
        notifications.add(
          V2Output(
            flags: V2OutputFlags.isBurn,
            value: BigInt.zero,
            branches: target.notificationBranches,
            paths: const [],
          ),
        );
      } finally {
        ephemeral.fillRange(0, ephemeral.length, 0);
      }
    } else {
      final destination = V2Address.decode(
        alloc.recipient.address.trim(),
        network: network,
      );
      v2Recipients.add(V2Recipient(destination, alloc.atoms));
    }
  }

  final built = await wallet.sendMultiRecipientTransaction(
    v2Recipients,
    extraOutputs: notifications,
  );
  final txidHex = wallet.receiptTransactionId(built.txid);
  final cleanMessage = message.trim();

  if (notesStore != null) {
    try {
      if (!notesStore.loaded) await notesStore.load();
      final noteText = cleanMessage.isNotEmpty
          ? cleanMessage
          : 'Lotus Rain to ${allocations.length} contacts';
      await notesStore.setAnnotation(txidHex, note: noteText, tag: 'Gift');
    } catch (_) {
      // Never fail a broadcast Rain if local note persistence fails.
    }
  }

  final notifiable = allocations
      .where((a) => a.recipient.paymentCode != null)
      .toList();
  var notifiedCount = 0;

  if (notifiable.isNotEmpty) {
    final client = payreqClient ?? PayreqClient();
    final ownsClient = payreqClient == null;
    final senderSecret = wallet.keys.paymentCodeKeys?.scanSecret;
    try {
      for (final alloc in notifiable) {
        try {
          final envelope = PayreqEnvelope.paymentReceipt(
            id: generatePayreqId(),
            amountSats: alloc.atoms.toInt(),
            txid: txidHex,
            note: cleanMessage,
            tag: 'Gift',
            replyDestination: senderPaymentCode,
            sender: PayreqSender(
              name: senderName,
              paymentCode: senderPaymentCode,
            ),
          );
          await client.sendEnvelope(
            recipientPaymentCode: alloc.recipient.paymentCode!,
            envelope: envelope,
            senderSecretKey: senderSecret,
          );
          notifiedCount++;
        } catch (_) {
          // Individual inbox delivery failures never fail the on-chain Rain.
        }
      }
    } finally {
      if (ownsClient) client.close();
    }
  }

  return RainResult(
    txid: txidHex,
    totalAtoms: totalAtoms,
    feeAtoms: built.fee,
    allocations: allocations,
    notifiedCount: notifiedCount,
    notifiableCount: notifiable.length,
  );
}
