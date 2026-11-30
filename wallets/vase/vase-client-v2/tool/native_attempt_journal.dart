import 'dart:convert';
import 'dart:io';

abstract interface class NativeAttemptStore {
  Future<String?> load();
  Future<void> reserve(String txidWire);
}

class AttemptJournalBlocked implements Exception {
  const AttemptJournalBlocked([this.reason]);

  final String? reason;
}

/// One immutable reservation bound to the enrolled private regtest coin.
class NativeAttemptJournal implements NativeAttemptStore {
  NativeAttemptJournal.iosSandbox({
    required String? home,
    required String? fixedHome,
    required String? explicitHome,
    required String profile,
    required String checkpointRpc,
    required String fundingTxidWire,
  }) : this._(
         () => _iosStore(
           home: home,
           fixedHome: fixedHome,
           explicitHome: explicitHome,
         ),
         profile: profile,
         checkpointRpc: checkpointRpc,
         fundingTxidWire: fundingTxidWire,
       );

  NativeAttemptJournal.testDirectory(
    Directory directory, {
    required String profile,
    required String checkpointRpc,
    required String fundingTxidWire,
  }) : this._(
         () async => directory,
         profile: profile,
         checkpointRpc: checkpointRpc,
         fundingTxidWire: fundingTxidWire,
       );

  NativeAttemptJournal._(
    this._openDirectory, {
    required this.profile,
    required this.checkpointRpc,
    required this.fundingTxidWire,
  });

  static const directoryName = 'vase-v2-native-send-fixture-v1';
  static const _maxRecord = 512;
  static final _hash = RegExp(r'^[0-9a-f]{64}$');
  static final _sandbox = RegExp(
    r'^/(?:[^/\x00]+/)*Containers/Data/Application/'
    r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$',
    caseSensitive: false,
  );

  final Future<Directory> Function() _openDirectory;
  final String profile;
  final String checkpointRpc;
  final String fundingTxidWire;
  late final Future<Directory> _directory = _openDirectory();

  static bool _validHome(String path) =>
      _sandbox.hasMatch(path) &&
      !path.split('/').any((segment) => segment == '.' || segment == '..');

  static Future<Directory> _iosStore({
    required String? home,
    required String? fixedHome,
    required String? explicitHome,
  }) async {
    if (!Platform.isIOS) throw const AttemptJournalBlocked();
    Directory? temp;
    try {
      temp = Directory.systemTemp;
    } on FileSystemException {
      // A recognized app sandbox or verified driver can still supply the root.
    }
    final sandbox = await discoverSandbox(
      systemTemp: temp,
      home: home,
      fixedHome: fixedHome,
      explicitHome: explicitHome,
    );
    try {
      final library = await _privateDirectory('${sandbox.path}/Library');
      final support = await _privateDirectory(
        '${library.path}/Application Support',
      );
      return await _privateDirectory('${support.path}/$directoryName');
    } on FileSystemException {
      throw const AttemptJournalBlocked(
        'The app cannot open its attempt directory.',
      );
    }
  }

  /// Resolves only recognized app-container paths for the private iOS tool.
  /// Host-wide environment paths are not candidate containers.
  static Future<Directory> discoverSandbox({
    Directory? systemTemp,
    String? home,
    String? fixedHome,
    String? explicitHome,
  }) async {
    final roots = <String>{};
    if (explicitHome != null) roots.add(await _canonicalHome(explicitHome));
    for (final candidate in [home, fixedHome]) {
      if (candidate != null && _validHome(candidate)) {
        roots.add(await _canonicalHome(candidate));
      }
    }
    if (systemTemp != null) {
      final expected = _tempParent(systemTemp.path);
      String? canonical;
      try {
        canonical = await systemTemp.resolveSymbolicLinks();
      } on FileSystemException {
        if (expected != null) {
          throw const AttemptJournalBlocked(
            'The app sandbox cannot be verified.',
          );
        }
      }
      final observed = canonical == null ? null : _tempParent(canonical);
      if (expected != null && await _canonicalHome(expected) != observed) {
        throw const AttemptJournalBlocked(
          'The app sandbox locations disagree.',
        );
      }
      if (observed != null) {
        if (await _type(canonical!) != FileSystemEntityType.directory) {
          throw const AttemptJournalBlocked(
            'The app sandbox cannot be verified.',
          );
        }
        roots.add(await _canonicalHome(observed));
      }
    }
    if (roots.isEmpty) {
      throw const AttemptJournalBlocked(
        'The app sandbox location is unavailable.',
      );
    }
    if (roots.length != 1) {
      throw const AttemptJournalBlocked('The app sandbox locations disagree.');
    }
    return Directory(roots.single);
  }

  static String? _tempParent(String path) {
    final trimmed = path.replaceFirst(RegExp(r'/+$'), '');
    if (!trimmed.endsWith('/tmp')) return null;
    final parent = trimmed.substring(0, trimmed.length - 4);
    return _validHome(parent) ? parent : null;
  }

  static Future<String> _canonicalHome(String path) async {
    if (!_validHome(path)) {
      throw const AttemptJournalBlocked(
        'The selected app sandbox path is invalid.',
      );
    }
    try {
      final home = Directory(path);
      if (await _type(path) != FileSystemEntityType.directory) {
        throw const AttemptJournalBlocked(
          'The app sandbox cannot be verified.',
        );
      }
      final canonical = await home.resolveSymbolicLinks();
      if (!_validHome(canonical)) {
        throw const AttemptJournalBlocked(
          'The app sandbox cannot be verified.',
        );
      }
      return canonical;
    } on FileSystemException {
      throw const AttemptJournalBlocked('The app sandbox cannot be verified.');
    }
  }

  static Future<void> _requireDirectory(Directory directory) async {
    if (await _type(directory.path) != FileSystemEntityType.directory) {
      throw const AttemptJournalBlocked();
    }
  }

  static Future<Directory> _privateDirectory(String path) async {
    final directory = Directory(path);
    if (await _type(path) == FileSystemEntityType.notFound) {
      await directory.create();
    }
    await _requireDirectory(directory);
    return directory;
  }

  static Future<FileSystemEntityType> _type(String path) =>
      FileSystemEntity.type(path, followLinks: false);

  String _encode(String txid) {
    if (!_hash.hasMatch(checkpointRpc) ||
        !_hash.hasMatch(fundingTxidWire) ||
        !_hash.hasMatch(txid)) {
      throw const AttemptJournalBlocked();
    }
    return jsonEncode({
      'version': 1,
      'profile_id': profile,
      'block_one_rpc': checkpointRpc,
      'funding_txid_wire': fundingTxidWire,
      'funding_out_idx': 0,
      'txid_wire': txid,
    });
  }

  @override
  Future<String?> load() async {
    final directory = await _directory;
    await _requireDirectory(directory);
    final claim = File('${directory.path}/claim');
    final record = File('${directory.path}/attempt.json');
    // A child stat can report notFound when the directory is unreadable.
    // Only a successful enumeration can establish that the journal is empty.
    final entries = await directory.list(followLinks: false).take(3).toList();
    if (entries.isEmpty) return null;
    final paths = entries.map((entry) => entry.path).toSet();
    if (entries.length != 2 ||
        !paths.contains(claim.path) ||
        !paths.contains(record.path) ||
        await _type(claim.path) != FileSystemEntityType.file ||
        await _type(record.path) != FileSystemEntityType.file ||
        await claim.length() != 0) {
      throw const AttemptJournalBlocked();
    }

    final reader = await record.open();
    late final List<int> bytes;
    try {
      bytes = await reader.read(_maxRecord + 1);
      if (bytes.isEmpty ||
          bytes.length > _maxRecord ||
          await reader.length() != bytes.length) {
        throw const AttemptJournalBlocked();
      }
    } finally {
      await reader.close();
    }
    final text = utf8.decode(bytes);
    final parsed = jsonDecode(text);
    final txid = parsed is Map ? parsed['txid_wire'] : null;
    // Only this canonical record layout is valid. Exact equality enforces
    // field types/lengths, expected binding, and no duplicate or extra fields.
    if (txid is! String || text != _encode(txid)) {
      throw const AttemptJournalBlocked();
    }
    return txid;
  }

  @override
  Future<void> reserve(String txidWire) async {
    final bytes = utf8.encode(_encode(txidWire));
    if (bytes.length > _maxRecord || await load() != null) {
      throw const AttemptJournalBlocked();
    }
    final directory = await _directory;
    final claim = File('${directory.path}/claim');
    final staged = File('${directory.path}/attempt.stage');
    final record = File('${directory.path}/attempt.json');
    // The exclusive claim is never deleted, even if a subsequent step fails.
    await claim.create(exclusive: true);
    if (await _type(record.path) != FileSystemEntityType.notFound) {
      throw const AttemptJournalBlocked();
    }
    await staged.create(exclusive: true);
    final writer = await staged.open(mode: FileMode.writeOnly);
    try {
      await writer.writeFrom(bytes);
      await writer.flush();
    } finally {
      await writer.close();
    }
    await staged.rename(record.path);
  }
}
