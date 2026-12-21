import 'package:flutter/foundation.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCodeNetwork, decodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:vase/config/constants.dart' as constants;

const maxLength = 7;

class SendModel extends ChangeNotifier {
  BigInt _amount = BigInt.zero;
  String _address = '';

  // Synchronous guard for repeated review taps and incoming native links.
  bool reviewOpen = false;

  BigInt get amount => _amount;
  String get address => _address;

  /// Returns `true` when the current recipient text is a valid reusable Lotus
  /// Payment Code (BIP-47 / ACN) for [network].
  bool isPaymentCode({V2Network? network}) {
    final trimmed = _address.trim();
    if (trimmed.isEmpty) return false;
    try {
      decodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.forNetwork(network ?? constants.activeNetwork),
        trimmed,
      );
      return true;
    } on FormatException {
      return false;
    } on UnsupportedError {
      // No payment codes on a network without a configured genesis.
      return false;
    }
  }

  void setPayment(String address, BigInt amount) {
    if (amount < BigInt.zero) throw ArgumentError.value(amount, 'amount');
    _address = address;
    _amount = amount;
    notifyListeners();
  }

  void clear() => setPayment('', BigInt.zero);

  void setAmount(BigInt amount) {
    _amount = amount;
    notifyListeners();
  }

  void setAddress(String address) {
    _address = address;
    notifyListeners();
  }
}
