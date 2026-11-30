import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import '../tool/native_attempt_journal.dart';

const _profile = 'lotus-v2-regtest-0464de78';
final _checkpoint = 'a0' * 32;
final _funding = 'b1' * 32;
final _known = 'c2' * 32;
final _expected =
    '{"version":1,"profile_id":"$_profile","block_one_rpc":"$_checkpoint",'
    '"funding_txid_wire":"$_funding","funding_out_idx":0,"txid_wire":"$_known"}';

void main() {
  late Directory temp;
  late File claim;
  late File record;
  late File stage;

  NativeAttemptJournal store({String? checkpoint, String? funding}) =>
      NativeAttemptJournal.testDirectory(
        temp,
        profile: _profile,
        checkpointRpc: checkpoint ?? _checkpoint,
        fundingTxidWire: funding ?? _funding,
      );

  setUp(() async {
    temp = await Directory.systemTemp.createTemp('vase-attempt-journal.');
    claim = File('${temp.path}/claim');
    record = File('${temp.path}/attempt.json');
    stage = File('${temp.path}/attempt.stage');
  });

  tearDown(() async {
    await temp.delete(recursive: true);
  });

  test('canonical temp discovers the app container without HOME', () async {
    final sandbox = Directory(
      '${temp.path}/Containers/Data/Application/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    );
    final appTemp = await Directory(
      '${sandbox.path}/tmp',
    ).create(recursive: true);
    final checked = await NativeAttemptJournal.discoverSandbox(
      systemTemp: appTemp,
      home: temp.path,
      fixedHome: sandbox.path,
    );
    expect(checked.path, await sandbox.resolveSymbolicLinks());
  });

  test('only verified explicit paths can supply a missing container', () async {
    final sandbox = await Directory(
      '${temp.path}/Containers/Data/Application/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    ).create(recursive: true);
    final selected = await NativeAttemptJournal.discoverSandbox(
      home: temp.path,
      explicitHome: sandbox.path,
    );
    expect(selected.path, await sandbox.resolveSymbolicLinks());
    await expectLater(
      NativeAttemptJournal.discoverSandbox(home: temp.path),
      throwsA(isA<AttemptJournalBlocked>()),
    );
    await expectLater(
      NativeAttemptJournal.discoverSandbox(explicitHome: temp.path),
      throwsA(isA<AttemptJournalBlocked>()),
    );
  });

  test('a temp path that is a file cannot identify an app sandbox', () async {
    final sandbox = await Directory(
      '${temp.path}/Containers/Data/Application/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    ).create(recursive: true);
    final appTemp = File('${sandbox.path}/tmp');
    await appTemp.create();
    await expectLater(
      NativeAttemptJournal.discoverSandbox(
        systemTemp: Directory(appTemp.path),
        explicitHome: sandbox.path,
      ),
      throwsA(isA<AttemptJournalBlocked>()),
    );
  });

  test('explicit and observed different app containers block discovery', () async {
    final observed = await Directory(
      '${temp.path}/Containers/Data/Application/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/tmp',
    ).create(recursive: true);
    final selected = await Directory(
      '${temp.path}/Containers/Data/Application/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    ).create(recursive: true);
    await expectLater(
      NativeAttemptJournal.discoverSandbox(
        systemTemp: observed,
        explicitHome: selected.path,
      ),
      throwsA(isA<AttemptJournalBlocked>()),
    );
  });

  test(
    'one claim commits exact canonical data, then permanently recovers it',
    () async {
      final first = store();
      expect(await first.load(), isNull);
      await first.reserve(_known);
      expect(await claim.length(), 0);
      expect(await record.readAsString(), _expected);
      expect(await stage.exists(), isFalse);
      final relaunched = store();
      expect(await relaunched.load(), _known);
      await expectLater(relaunched.reserve('ff' * 32), throwsA(anything));
      expect(await record.readAsString(), _expected);
    },
  );

  test('concurrent attempts can publish only one record', () async {
    Future<String?> tryReserve(String id) async {
      try {
        await store().reserve(id);
        return id;
      } on Object {
        return null;
      }
    }

    final results = await Future.wait([
      tryReserve(_known),
      tryReserve('dd' * 32),
    ]);
    final accepted = results.whereType<String>().single;
    expect(await store().load(), accepted);
    expect(await claim.exists(), isTrue);
    expect(await stage.exists(), isFalse);
  });

  test('an interrupted claim or orphan stage never reopens fresh', () async {
    await claim.create();
    await expectLater(store().load(), throwsA(anything));
    await expectLater(store().reserve(_known), throwsA(anything));
    await stage.writeAsString(_expected.substring(0, 20));
    await expectLater(store().load(), throwsA(anything));
    expect(await claim.exists(), isTrue);
    expect(await stage.exists(), isTrue);
    expect(await record.exists(), isFalse);
  });

  test(
    'an orphan record or invalid path blocks reads and reservation',
    () async {
      await record.writeAsString(_expected);
      await expectLater(store().load(), throwsA(anything));
      await expectLater(store().reserve(_known), throwsA(anything));
      await record.delete();
      await Directory(claim.path).create();
      await expectLater(store().load(), throwsA(anything));
      await expectLater(store().reserve(_known), throwsA(anything));
    },
  );

  test('record binding and bounded canonical contents are enforced', () async {
    await store().reserve(_known);
    await expectLater(store(checkpoint: 'aa' * 32).load(), throwsA(anything));
    await expectLater(store(funding: 'aa' * 32).load(), throwsA(anything));
    for (final bad in [
      'x' * 513,
      '{',
      _expected.replaceFirst('version":1', 'version":2'),
      _expected.replaceFirst('version":1', 'version":1.0'),
      _expected.replaceFirst('version":1', 'version":1,"version":1'),
      _expected.replaceFirst(_known, 'zz' * 32),
      _expected.replaceFirst('funding_out_idx":0', 'funding_out_idx":1'),
      _expected.replaceFirst(_profile, 'wrong-profile'),
    ]) {
      await record.writeAsString(bad);
      await expectLater(store().load(), throwsA(anything));
      await expectLater(store().reserve(_known), throwsA(anything));
    }
    expect(await claim.exists(), isTrue);
  });

  test('unexpected filesystem types are not followed', () async {
    final target = File('${temp.path}/outside-record');
    await target.writeAsString(_expected);
    await claim.create();
    await Link(record.path).create(target.path);
    await expectLater(store().load(), throwsA(anything));
    await expectLater(store().reserve(_known), throwsA(anything));
    expect(await target.readAsString(), _expected);
  });

  test(
    'an unreadable directory with a saved attempt never opens fresh',
    () async {
      if (!Platform.isMacOS && !Platform.isLinux) {
        markTestSkipped('Requires POSIX directory permissions.');
        return;
      }
      final uid = await Process.run('id', ['-u']);
      expect(uid.exitCode, 0);
      if (uid.stdout.toString().trim() == '0') {
        markTestSkipped(
          'Requires a nonroot process for chmod 000 to deny reads.',
        );
        return;
      }

      await store().reserve(_known);
      expect((await Process.run('chmod', ['000', temp.path])).exitCode, 0);
      try {
        await expectLater(store().load(), throwsA(anything));
        await expectLater(store().reserve('dd' * 32), throwsA(anything));
      } finally {
        expect((await Process.run('chmod', ['700', temp.path])).exitCode, 0);
      }
      expect(await store().load(), _known);
      expect(await record.readAsString(), _expected);
    },
  );

  test('an unknown entry cannot be classified as an empty journal', () async {
    final unknown = File('${temp.path}/unexpected');
    await unknown.create();
    await expectLater(store().load(), throwsA(anything));
    await expectLater(store().reserve(_known), throwsA(anything));
    expect(await claim.exists(), isFalse);
    expect(await unknown.exists(), isTrue);
  });

  test('configured directory path must be usable for writes', () async {
    final occupied = File('${temp.path}/not-a-directory');
    await occupied.writeAsString('occupied');
    final invalid = NativeAttemptJournal.testDirectory(
      Directory(occupied.path),
      profile: _profile,
      checkpointRpc: _checkpoint,
      fundingTxidWire: _funding,
    );
    await expectLater(invalid.load(), throwsA(anything));
    await expectLater(invalid.reserve(_known), throwsA(anything));
    expect(await occupied.readAsString(), 'occupied');
  });
}
