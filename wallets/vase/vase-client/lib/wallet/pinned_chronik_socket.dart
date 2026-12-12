import 'dart:async';

import 'package:http/http.dart' show RequestAbortedException;
import 'package:web_socket_channel/web_socket_channel.dart';

import 'pinned_chronik_socket_web.dart'
    if (dart.library.io) 'pinned_chronik_socket_io.dart'
    as platform;

/// Upgrades one loopback `ws:` Chronik connection with redirects disabled.
///
/// [abortTrigger] can cancel the handshake before this returns a channel. The
/// caller owns the successful channel and closes it through its sink.
Future<WebSocketChannel> connectPinnedChronikSocket(
  Uri uri, {
  Duration timeout = const Duration(seconds: 30),
  Future<void>? abortTrigger,
}) async {
  if (!uri.isScheme('ws') ||
      !const {'localhost', '127.0.0.1', '::1'}.contains(uri.host) ||
      uri.userInfo.isNotEmpty ||
      uri.hasQuery ||
      uri.hasFragment) {
    throw ArgumentError('Expected a loopback ws: URL');
  }
  final (channel, abort) = platform.openPinnedChronikSocket(uri);
  try {
    final ready = abortTrigger == null
        ? channel.ready
        : Future.any<void>([
            channel.ready,
            abortTrigger.then((_) => throw RequestAbortedException(uri)),
          ]);
    await ready.timeout(timeout);
    return channel;
  } catch (_) {
    abort();
    rethrow;
  }
}
