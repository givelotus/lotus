import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/v2.dart' show atomsToXpi, V2Address, V2Network;

import 'watch.dart';

void main() {
  try {
    final config = WatchConfig(
      network: const String.fromEnvironment('VASE_V2_NETWORK'),
      selectedProfile: const String.fromEnvironment('VASE_V2_PROFILE'),
      endpoint: const String.fromEnvironment('VASE_V2_CHRONIK_URL'),
      checkpoint: const String.fromEnvironment('VASE_V2_BLOCK_ONE_RPC'),
      address: const String.fromEnvironment('VASE_V2_ADDRESS'),
    );
    final client = http.Client();
    runApp(
      VasePreview(
        reader: WatchReader(config, client),
        closeClient: client.close,
      ),
    );
  } on PreviewFailure catch (error) {
    runApp(VasePreview(configurationError: error.message));
  }
}

// Inherit the Lotus pink accent and dark purple palette from Vase V1.
const _lotusPink = Color(0xffff1b9c);
const _lotusPurple = Color(0xff7200d3);

class VasePreview extends StatelessWidget {
  const VasePreview({
    super.key,
    this.reader,
    this.configurationError,
    this.closeClient,
  });

  final WatchReader? reader;
  final String? configurationError;
  final VoidCallback? closeClient;

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Vase V2 Preview',
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(
        seedColor: _lotusPurple,
        brightness: Brightness.dark,
      ).copyWith(primary: const Color(0xffffaddb), secondary: _lotusPink),
      scaffoldBackgroundColor: const Color(0xff161020),
      inputDecorationTheme: const InputDecorationTheme(
        border: OutlineInputBorder(),
      ),
    ),
    home: _WatchScreen(
      reader: reader,
      configurationError: configurationError,
      closeClient: closeClient,
    ),
  );
}

class _WatchScreen extends StatefulWidget {
  const _WatchScreen({this.reader, this.configurationError, this.closeClient});

  final WatchReader? reader;
  final String? configurationError;
  final VoidCallback? closeClient;

  @override
  State<_WatchScreen> createState() => _WatchScreenState();
}

class _WatchScreenState extends State<_WatchScreen>
    with WidgetsBindingObserver {
  final _receiveInput = TextEditingController();
  final _txId = TextEditingController();
  V2Address? _address;
  WatchBalance? _balance;
  WatchTransaction? _transaction;
  Timer? _recheck;
  bool _busy = false;
  bool _stale = false;
  String? _receiveError;
  String? _status;
  String? _lookupError;
  bool _copyingTransactionId = false;
  int _transactionCopyRevision = 0;
  String? _transactionCopyStatus;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _address = widget.reader?.config.address;
    if (_address != null) {
      _receiveInput.text = _address!.encode();
      unawaited(_refresh());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _recheck?.cancel();
    _receiveInput.dispose();
    _txId.dispose();
    widget.closeClient?.call();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final anchor = _balance?.anchor;
    if (state == AppLifecycleState.resumed &&
        anchor != null &&
        !_busy &&
        !_stale) {
      unawaited(_revalidate(anchor));
    }
  }

  String _message(Object error) => error is PreviewFailure
      ? error.message
      : 'Chronik verification or read failed. Check the private source and refresh.';

  void _watchAddress() {
    if (_busy) return;
    try {
      final next = parseReceiveAddress(
        _receiveInput.text,
        network: widget.reader!.config.profile.network,
      );
      _receiveInput.text = next.encode();
      setState(() {
        _receiveError = null;
        if (next != _address) {
          _address = next;
          _balance = null;
          _replaceTransaction(null);
          _stale = false;
          _status = null;
          _lookupError = null;
          _txId.clear();
        }
      });
      unawaited(_refresh());
    } on PreviewFailure catch (error) {
      setState(() => _receiveError = error.message);
    }
  }

  Future<void> _refresh({NativeTxId? transactionId}) async {
    final address = _address;
    if (_busy || address == null) return;
    _recheck?.cancel();
    setState(() {
      _busy = true;
      _lookupError = null;
      _status = 'Verifying the private Chronik source…';
      _resetTransactionCopy();
    });
    try {
      final balance = await widget.reader!.balance(address);
      if (!mounted) return;
      setState(() {
        _balance = balance;
        _replaceTransaction(null);
        _stale = false;
        _status = null;
      });
      if (transactionId == null) {
        _scheduleRecheck(balance.anchor);
      } else {
        await _lookupAtAnchor(transactionId, balance.anchor);
      }
    } catch (error) {
      if (mounted) _verificationFailed(error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _scheduleRecheck(ChainAnchor anchor) {
    _recheck?.cancel();
    _recheck = Timer(
      const Duration(seconds: 15),
      () => unawaited(_revalidate(anchor)),
    );
  }

  void _verificationFailed(Object error) {
    _recheck?.cancel();
    setState(() {
      final keepLastResult =
          _balance != null &&
          error is PreviewFailure &&
          error.kind == FailureKind.transient;
      _stale = keepLastResult;
      if (!keepLastResult) {
        _balance = null;
        _replaceTransaction(null);
      }
      _lookupError = null;
      _status = _message(error);
    });
  }

  Future<void> _revalidate(ChainAnchor anchor) async {
    if (_busy || _balance?.anchor != anchor) return;
    _recheck?.cancel();
    setState(() {
      _busy = true;
      _resetTransactionCopy();
    });
    try {
      await widget.reader!.verifyUnchanged(anchor);
      if (mounted) _scheduleRecheck(anchor);
    } catch (error) {
      if (mounted) _verificationFailed(error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _lookup() async {
    if (_address == null || _busy) return;
    final NativeTxId id;
    try {
      id = NativeTxId.parse(_txId.text);
    } on PreviewFailure catch (error) {
      setState(() {
        _replaceTransaction(null);
        _lookupError = error.message;
      });
      return;
    }
    final anchor = _balance?.anchor;
    if (anchor == null || _stale) {
      await _refresh(transactionId: id);
      return;
    }
    _recheck?.cancel();
    setState(() {
      _busy = true;
      _replaceTransaction(null);
      _lookupError = null;
    });
    try {
      await _lookupAtAnchor(id, anchor);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _lookupAtAnchor(NativeTxId id, ChainAnchor anchor) async {
    try {
      final transaction = await widget.reader!.lookup(id, anchor);
      if (!mounted) return;
      setState(() {
        _replaceTransaction(transaction);
        if (transaction == null) {
          _lookupError = 'Transaction was not found on this source.';
        }
      });
      _scheduleRecheck(anchor);
    } on PreviewFailure catch (error) {
      if (!mounted) return;
      if (error.kind == FailureKind.lookup) {
        setState(() => _lookupError = error.message);
        _scheduleRecheck(anchor);
      } else {
        _verificationFailed(error);
      }
    } catch (error) {
      if (mounted) _verificationFailed(error);
    }
  }

  void _resetTransactionCopy() {
    _transactionCopyRevision++;
    _transactionCopyStatus = null;
  }

  void _replaceTransaction(WatchTransaction? transaction) {
    _transaction = transaction;
    _resetTransactionCopy();
  }

  Future<void> _copyTransactionId(WatchTransaction transaction) async {
    if (_busy ||
        _stale ||
        _transaction != transaction ||
        _copyingTransactionId) {
      return;
    }
    final revision = _transactionCopyRevision;
    setState(() {
      _copyingTransactionId = true;
      _transactionCopyStatus = null;
    });
    var message = 'Transaction ID copied';
    try {
      await Clipboard.setData(ClipboardData(text: transaction.id.hex));
    } catch (_) {
      message = 'Could not copy the transaction ID';
    }
    if (!mounted) return;
    setState(() {
      _copyingTransactionId = false;
      if (_transactionCopyRevision == revision) {
        _transactionCopyStatus = message;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final config = widget.reader?.config;
    final profile = config?.profile;
    final address = _address?.encode();
    final balance = _balance;
    final transaction = _transaction;
    final lookupEnabled = address != null && !_busy;
    final lookupNeedsRefresh = balance == null || _stale;
    final theme = Theme.of(context);
    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 28),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 720),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    'Vase V2 Preview',
                    style: theme.textTheme.headlineMedium,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${profile?.label ?? 'Source unconfigured'} · Watch-only',
                    style: theme.textTheme.titleMedium?.copyWith(
                      color: theme.colorScheme.primary,
                    ),
                  ),
                  const SizedBox(height: 20),
                  _Panel(
                    title: 'Receive',
                    children: [
                      if (config != null) ...[
                        TextField(
                          controller: _receiveInput,
                          enabled: !_busy,
                          autocorrect: false,
                          enableSuggestions: false,
                          decoration: InputDecoration(
                            labelText:
                                'V2 ${config.profile.network.name} receive address',
                          ),
                          onChanged: (_) =>
                              setState(() => _receiveError = null),
                          onSubmitted: (_) => _watchAddress(),
                        ),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: FilledButton.tonal(
                            onPressed: _busy ? null : _watchAddress,
                            child: const Text('Watch address'),
                          ),
                        ),
                        if (_receiveError != null) Text(_receiveError!),
                      ],
                      if (address != null) ...[
                        const SizedBox(height: 6),
                        const Text('Watching'),
                        SelectableText(
                          address,
                          style: const TextStyle(fontFamily: 'monospace'),
                        ),
                        TextButton.icon(
                          onPressed: balance == null || _stale
                              ? null
                              : () async {
                                  await Clipboard.setData(
                                    ClipboardData(text: address),
                                  );
                                  if (context.mounted) {
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                        content: Text(
                                          profile?.network == V2Network.testnet
                                              ? 'Testnet address copied'
                                              : 'Regtest address copied',
                                        ),
                                      ),
                                    );
                                  }
                                },
                          icon: const Icon(Icons.copy_outlined, size: 18),
                          label: const Text('Copy address'),
                        ),
                      ],
                      if (balance != null) ...[
                        const SizedBox(height: 6),
                        Text(
                          _stale
                              ? 'Confirmed matching outputs · stale'
                              : 'Confirmed matching outputs',
                        ),
                        Text(
                          '${atomsToXpi(balance.atoms)} XPI',
                          style: theme.textTheme.headlineSmall,
                        ),
                        Text(
                          '${balance.outputCount} matching unspent output(s) at block ${balance.anchor.height}',
                        ),
                        if (balance.stateCount > 0)
                          Text(
                            '${balance.stateCount} state-bearing output(s) excluded',
                          ),
                      ],
                      if (_status != null || widget.configurationError != null)
                        Semantics(
                          liveRegion: true,
                          child: Text(_status ?? widget.configurationError!),
                        ),
                      if (address != null)
                        Align(
                          alignment: Alignment.centerLeft,
                          child: OutlinedButton.icon(
                            onPressed: _busy ? null : _refresh,
                            icon: const Icon(Icons.refresh),
                            label: const Text('Refresh outputs'),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  if (config != null) ...[
                    _Panel(
                      title: 'Transaction lookup',
                      children: [
                        TextField(
                          controller: _txId,
                          enabled: lookupEnabled,
                          autocorrect: false,
                          enableSuggestions: false,
                          decoration: const InputDecoration(
                            labelText: 'Transaction ID',
                          ),
                          onChanged: (_) => setState(() {
                            _replaceTransaction(null);
                            _lookupError = null;
                          }),
                          onSubmitted: (_) => _lookup(),
                        ),
                        const SizedBox(height: 8),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: FilledButton(
                            onPressed: lookupEnabled ? _lookup : null,
                            child: Text(
                              lookupNeedsRefresh
                                  ? 'Refresh and check'
                                  : 'Find transaction',
                            ),
                          ),
                        ),
                        if (_lookupError != null) Text(_lookupError!),
                        if (transaction != null) ...[
                          if (_stale)
                            const Text(
                              'Last verified transaction status · stale',
                            ),
                          Text(
                            transaction.height == null
                                ? 'Unconfirmed'
                                : 'Confirmed at block ${transaction.height}',
                          ),
                          Semantics(
                            container: true,
                            excludeSemantics: true,
                            label:
                                'Result transaction ID: ${transaction.id.hex}',
                            child: SelectableText(transaction.id.hex),
                          ),
                          Align(
                            alignment: Alignment.centerLeft,
                            child: TextButton.icon(
                              onPressed:
                                  _busy || _stale || _copyingTransactionId
                                  ? null
                                  : () => _copyTransactionId(transaction),
                              icon: const Icon(Icons.copy_outlined, size: 18),
                              label: const Text('Copy transaction ID'),
                            ),
                          ),
                          if (_transactionCopyStatus != null)
                            Semantics(
                              liveRegion: true,
                              child: Text(_transactionCopyStatus!),
                            ),
                          Text('${transaction.outputs} output(s)'),
                        ],
                      ],
                    ),
                    const SizedBox(height: 14),
                  ],
                  _Panel(
                    title: 'Profile and source',
                    children: [
                      _Fact(
                        'Verification',
                        _stale
                            ? 'Stale · last verified result shown'
                            : balance == null
                            ? 'Unverified'
                            : 'Verified against configured Chronik',
                      ),
                      _Fact('Profile', profile?.id ?? 'Unconfigured'),
                      _Fact(
                        'Chain reference',
                        profile?.reference ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Receive address prefix',
                        profile?.network.hrp ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Chronik source',
                        config?.endpoint.toString() ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Genesis (RPC hex)',
                        profile?.rpcGenesis ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Genesis (Chronik bytes)',
                        profile?.chronikGenesis ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Signing ChainID',
                        profile?.domain ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Chronik index profile',
                        profile?.index ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Registered daemon commit',
                        profile?.commit ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Registered daemon tree',
                        profile?.tree ?? 'Unconfigured',
                      ),
                      _Fact(
                        'Configured block-one checkpoint (RPC hex)',
                        config?.checkpoint ?? 'Unconfigured',
                      ),
                      if (balance != null)
                        _Fact(
                          'Verified tip (Chronik bytes)',
                          balance.anchor.tip,
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Panel extends StatelessWidget {
  const _Panel({required this.title, required this.children});

  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Card(
    margin: EdgeInsets.zero,
    child: Padding(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(title, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 10),
          ...children,
        ],
      ),
    ),
  );
}

class _Fact extends StatelessWidget {
  const _Fact(this.label, this.value);

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 9),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: Theme.of(context).textTheme.labelLarge),
        SelectableText(value),
      ],
    ),
  );
}
