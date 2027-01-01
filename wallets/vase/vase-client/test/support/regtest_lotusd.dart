import 'dart:ffi' show Abi;
import 'dart:io';

import 'package:hex/hex.dart';
import 'package:pointycastle/digests/sha256.dart';

const _tag = 'lotus-v20.0.0';

/// The release files of [_tag] and their SHA-256, as on its release page.
const _archives = {
  Abi.linuxX64: (
    'x86_64-linux-gnu',
    '7994298566581c69e03e8416a6fb9b491a9735489b92ad892c154fe118c0d8bf',
  ),
  Abi.linuxArm64: (
    'aarch64-linux-gnu',
    'e41a4bf7708d1336a0c80da0339f30eb5020b3d92c92628a83d0b2a040bb2b76',
  ),
  Abi.macosArm64: (
    'arm64-apple-darwin',
    '1cdabb97787b226f8a78120e8c9a01a90d70f2183397aa0b0b8f37c59d2da89c',
  ),
};

/// The path of a real `lotusd` for a regtest test: the one that the caller
/// names, the one of this machine, or else the pinned release. CI has no node
/// of its own, and a test that needs one must run there too.
Future<String> regtestLotusd() async {
  final env = Platform.environment;
  for (final path in [
    env['LOTUS_BIN'],
    env['LOTUS_REGTEST_BIN'],
    '${env['HOME']}/lotus-mainnet-reward-node/bin/lotusd',
  ]) {
    if (path != null && File(path).existsSync()) return path;
  }

  final archive = _archives[Abi.current()];
  if (archive == null) {
    throw StateError('No $_tag for ${Abi.current()}: set LOTUS_BIN');
  }
  final (platform, sha256) = archive;
  final home = Directory('.dart_tool/regtest-lotusd/$_tag-$platform').absolute;
  final lotusd = File('${home.path}/bin/lotusd');
  if (lotusd.existsSync()) return lotusd.path;

  home.parent.createSync(recursive: true);
  final work = home.parent.createTempSync('download-');
  try {
    final file = '${work.path}/lotusd.tar.gz';
    await _run('curl', [
      '--fail', '--silent', '--show-error', '--location', //
      '--retry', '4', '--proto', '=https', '--output', file,
      'https://github.com/givelotus/lotusd/releases/download/'
          '$_tag/$_tag-$platform.tar.gz',
    ]);
    final got = HEX.encode(
      SHA256Digest().process(File(file).readAsBytesSync()),
    );
    if (got != sha256) {
      throw StateError('$_tag-$platform.tar.gz: SHA-256 $got, not $sha256');
    }
    final unpacked = Directory('${work.path}/unpacked')..createSync();
    await _run('tar', [
      '-xzf', file, '-C', unpacked.path, '--strip-components=1', //
    ]);
    unpacked.renameSync(home.path);
  } finally {
    work.deleteSync(recursive: true);
  }
  return lotusd.path;
}

Future<void> _run(String program, List<String> arguments) async {
  final result = await Process.run(program, arguments);
  if (result.exitCode != 0) {
    throw StateError('$program: exit ${result.exitCode}: ${result.stderr}');
  }
}
