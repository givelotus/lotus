@TestOn('vm')
library;

import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' show RequestAbortedException;
import 'package:vase/wallet/pinned_chronik_socket.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

const _testTimeout = Duration(seconds: 5);

Uri _endpoint(int port, {String host = '127.0.0.1'}) =>
    Uri(scheme: 'ws', host: host, port: port, path: '/ws');

Future<HttpServer> _serveLoopback(void Function(HttpRequest) serve) async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  addTearDown(() => server.close(force: true));
  server.listen(serve);
  return server;
}

void main() {
  test('rejects endpoints outside the pinned loopback URL contract', () async {
    for (final url in [
      'ws://192.0.2.1/ws',
      'ws://localhost.example/ws',
      'ws://name@127.0.0.1/ws',
      'ws://127.0.0.1/ws?query',
      'ws://127.0.0.1/ws#fragment',
      'http://127.0.0.1/ws',
      'wss://127.0.0.1/ws',
    ]) {
      await expectLater(
        connectPinnedChronikSocket(Uri.parse(url)),
        throwsArgumentError,
      );
    }
  });

  test('upgrades on loopback and exchanges binary frames', () async {
    final disconnected = Completer<void>();
    final server = await _serveLoopback((request) async {
      expect(request.uri.path, '/ws');
      final peer = await WebSocketTransformer.upgrade(request);
      peer.listen(peer.add, onDone: disconnected.complete);
    });
    final abort = Completer<void>();
    final channel = await connectPinnedChronikSocket(
      _endpoint(server.port, host: 'localhost'),
      timeout: _testTimeout,
      abortTrigger: abort.future,
    );
    addTearDown(channel.sink.close);
    abort.complete();

    final message = channel.stream.first;
    channel.sink.add(Uint8List.fromList([1, 2, 3, 4]));
    expect(await message.timeout(_testTimeout), [1, 2, 3, 4]);
    await channel.sink.close();
    await disconnected.future.timeout(_testTimeout);
  });

  for (final changePort in [false, true]) {
    test(
      'rejects a redirect with ${changePort ? 'another' : 'the same'} port',
      () async {
        var sourceRequests = 0;
        var targetRequests = 0;
        void replyAtTarget(HttpRequest request) {
          targetRequests++;
          request.response
            ..statusCode = HttpStatus.badRequest
            ..close();
        }

        final other = changePort ? await _serveLoopback(replyAtTarget) : null;
        final origin = await _serveLoopback((request) {
          if (request.uri.path == '/target') {
            replyAtTarget(request);
            return;
          }
          sourceRequests++;
          final location = Uri(
            scheme: 'http',
            host: '127.0.0.1',
            port: other?.port ?? request.connectionInfo!.localPort,
            path: '/target',
          );
          request.response
            ..statusCode = HttpStatus.found
            ..headers.set(HttpHeaders.locationHeader, location.toString())
            ..contentLength = 0
            ..close();
        });

        await expectLater(
          connectPinnedChronikSocket(
            _endpoint(origin.port),
            timeout: _testTimeout,
          ),
          throwsA(isA<WebSocketChannelException>()),
        );
        expect(sourceRequests, 1);
        expect(targetRequests, 0);
      },
    );
  }

  for (final explicitAbort in [false, true]) {
    test(
      '${explicitAbort ? 'abort' : 'timeout'} closes a pending upgrade',
      () async {
        final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
        addTearDown(server.close);
        final received = Completer<void>();
        final disconnected = Completer<void>();
        server.listen((socket) {
          addTearDown(socket.destroy);
          socket.listen((_) {
            if (!received.isCompleted) received.complete();
          }, onDone: disconnected.complete);
        });
        final abort = Completer<void>();
        final connecting = connectPinnedChronikSocket(
          _endpoint(server.port),
          timeout: explicitAbort ? _testTimeout : const Duration(seconds: 1),
          abortTrigger: abort.future,
        );
        final rejected = expectLater(
          connecting,
          throwsA(
            explicitAbort
                ? isA<RequestAbortedException>()
                : isA<TimeoutException>(),
          ),
        );
        await received.future.timeout(_testTimeout);
        if (explicitAbort) abort.complete();
        await rejected;
        await disconnected.future.timeout(_testTimeout);
      },
    );
  }
}
