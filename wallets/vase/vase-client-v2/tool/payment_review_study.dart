import 'package:flutter/material.dart';
import 'package:lotus_dart/v2.dart'
    show V2Address, V2AddressException, V2Network, atomsToXpi, xpiToAtoms;

void main() => runApp(
  const PaymentReviewStudy(
    feeChange: bool.fromEnvironment('VASE_REVIEW_FEE_CHANGE'),
  ),
);

final _fixtureFunds = BigInt.from(4999999755);
final _minimumPayment = BigInt.from(546);
final _initialFee = BigInt.from(287);
final _replacementFee = BigInt.from(302);

class PaymentReviewStudy extends StatelessWidget {
  const PaymentReviewStudy({super.key, this.feeChange = false});

  /// Replaces the first quote when the participant tries to approve it.
  final bool feeChange;

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Vase V2 payment rehearsal',
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(
        seedColor: const Color(0xff7200d3),
        brightness: Brightness.dark,
      ).copyWith(primary: const Color(0xffffaddb)),
      scaffoldBackgroundColor: const Color(0xff161020),
      inputDecorationTheme: const InputDecorationTheme(
        border: OutlineInputBorder(),
      ),
    ),
    home: _StudyScreen(feeChange: feeChange),
  );
}

class _Review {
  const _Review(this.recipient, this.amount, this.fee);

  final String recipient;
  final BigInt amount;
  final BigInt fee;

  BigInt get total => amount + fee;
  BigInt get change => _fixtureFunds - total;
}

enum _Stage { draft, review, updatedFee, complete }

class _StudyScreen extends StatefulWidget {
  const _StudyScreen({required this.feeChange});

  final bool feeChange;

  @override
  State<_StudyScreen> createState() => _StudyScreenState();
}

class _StudyScreenState extends State<_StudyScreen> {
  final _form = GlobalKey<FormState>();
  final _recipient = TextEditingController();
  final _amount = TextEditingController();
  final _headingFocus = FocusNode(skipTraversal: true);
  _Stage _stage = _Stage.draft;
  _Review? _review;
  bool _feeHasChanged = false;

  BigInt get _fee => _feeHasChanged ? _replacementFee : _initialFee;

  @override
  void dispose() {
    _recipient.dispose();
    _amount.dispose();
    _headingFocus.dispose();
    super.dispose();
  }

  String? _validateRecipient(String? value) {
    try {
      V2Address.decode((value ?? '').trim(), network: V2Network.regtest);
      return null;
    } on V2AddressException catch (error) {
      return error.reason == 'wrong network'
          ? 'Use an address for isolated regtest.'
          : 'Enter a valid Lotus V2 address.';
    }
  }

  String? _validateAmount(String? value) {
    try {
      final amount = xpiToAtoms((value ?? '').trim());
      if (amount < _minimumPayment) return 'Enter at least 0.000546 XPI.';
      if (amount + _fee > _fixtureFunds) {
        return 'Amount and fee exceed the sample balance.';
      }
      // The simulated payment always includes a change output.
      if (_fixtureFunds - amount - _fee < _minimumPayment) {
        return 'Leave at least 0.000546 XPI in change for this rehearsal.';
      }
      return null;
    } on FormatException {
      return 'Enter an amount with up to six decimal places.';
    }
  }

  void _advance(VoidCallback update) {
    setState(update);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _headingFocus.requestFocus();
    });
  }

  void _prepare() {
    if (!_form.currentState!.validate()) return;
    final recipient = V2Address.decode(
      _recipient.text.trim(),
      network: V2Network.regtest,
    ).encode();
    final amount = xpiToAtoms(_amount.text.trim());
    _advance(() {
      _review = _Review(recipient, amount, _fee);
      _stage = _Stage.review;
    });
  }

  void _edit() {
    _advance(() {
      _review = null;
      _stage = _Stage.draft;
    });
  }

  void _reset() {
    _recipient.clear();
    _amount.clear();
    _advance(() {
      _feeHasChanged = false;
      _review = null;
      _stage = _Stage.draft;
    });
  }

  void _confirm() {
    if (_stage != _Stage.review) return;
    final review = _review!;
    _advance(() {
      if (widget.feeChange && !_feeHasChanged) {
        _feeHasChanged = true;
        _review = _Review(review.recipient, review.amount, _fee);
        _stage = _Stage.updatedFee;
      } else {
        _stage = _Stage.complete;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final title = switch (_stage) {
      _Stage.draft => 'Enter payment details',
      _Stage.review => 'Review payment',
      _Stage.updatedFee => 'Fee changed',
      _Stage.complete => 'Rehearsal complete',
    };
    final content = switch (_stage) {
      _Stage.draft => _draft(),
      _Stage.review || _Stage.updatedFee => _reviewDetails(_review!),
      _Stage.complete => [
        const Text('You approved the simulated payment.'),
        OutlinedButton(onPressed: _reset, child: const Text('Start again')),
      ],
    };
    return Scaffold(
      appBar: AppBar(title: const Text('Vase V2 payment rehearsal')),
      body: SafeArea(
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 560),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
              children: [
                const Text('Simulation · Isolated regtest'),
                const SizedBox(height: 12),
                Semantics(
                  header: true,
                  liveRegion: true,
                  child: Focus(
                    focusNode: _headingFocus,
                    child: Text(
                      title,
                      style: Theme.of(context).textTheme.headlineSmall,
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                ...content,
              ],
            ),
          ),
        ),
      ),
    );
  }

  List<Widget> _draft() => [
    Form(
      key: _form,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextFormField(
            controller: _recipient,
            decoration: const InputDecoration(labelText: 'Recipient address'),
            textInputAction: TextInputAction.next,
            autocorrect: false,
            enableSuggestions: false,
            validator: _validateRecipient,
          ),
          const SizedBox(height: 12),
          TextFormField(
            controller: _amount,
            decoration: const InputDecoration(labelText: 'Amount in XPI'),
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            textInputAction: TextInputAction.done,
            validator: _validateAmount,
          ),
          const SizedBox(height: 12),
          Text('Sample balance ${_xpi(_fixtureFunds)}'),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _prepare,
            child: const Text('Review payment'),
          ),
        ],
      ),
    ),
  ];

  List<Widget> _reviewDetails(_Review review) => [
    if (_stage == _Stage.updatedFee) ...[
      Text(
        'The fee rose from ${_xpi(_initialFee)} to ${_xpi(review.fee)}. '
        'Check the new total before confirming.',
      ),
      const SizedBox(height: 12),
    ],
    const Text('Recipient address'),
    Semantics(
      container: true,
      excludeSemantics: true,
      label: review.recipient,
      child: SelectableText(review.recipient),
    ),
    const SizedBox(height: 12),
    _reviewValue('Recipient gets ${_xpi(review.amount)}'),
    _reviewValue('Network fee ${_xpi(review.fee)}'),
    _reviewValue('Total from balance ${_xpi(review.total)}'),
    _reviewValue('Returned as change ${_xpi(review.change)}'),
    const SizedBox(height: 16),
    Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        if (_stage == _Stage.updatedFee)
          FilledButton(
            onPressed: review.change < _minimumPayment
                ? null
                : () => _advance(() => _stage = _Stage.review),
            child: const Text('Review updated fee'),
          )
        else
          FilledButton(
            onPressed: _confirm,
            child: const Text('Confirm simulated payment'),
          ),
        OutlinedButton(onPressed: _edit, child: const Text('Edit payment')),
        TextButton(onPressed: _reset, child: const Text('Cancel payment')),
      ],
    ),
    if (_stage == _Stage.updatedFee && review.change < _minimumPayment)
      const Text('Edit the amount to leave enough change at the updated fee.'),
  ];
}

String _xpi(BigInt amount) => '${atomsToXpi(amount)} XPI';

Widget _reviewValue(String text) =>
    Semantics(container: true, child: Text(text));
