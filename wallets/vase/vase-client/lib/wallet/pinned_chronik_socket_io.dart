import 'dart:io';

import 'package:web_socket_channel/io.dart';

(IOWebSocketChannel, void Function()) openPinnedChronikSocket(Uri uri) {
  final client = _UpgradeClient();
  final channel = IOWebSocketChannel.connect(uri, customClient: client);
  channel.ready
      .then<void>(
        (_) => client.close(),
        onError: (Object _) => client.close(force: true),
      )
      .ignore();

  void abort() {
    client.close(force: true);
    // A completed upgrade detaches the socket from the HTTP client.
    channel.ready.then((_) => channel.sink.close()).ignore();
  }

  return (channel, abort);
}

// WebSocket.connect uses openUrl to create its handshake request. Set the
// redirect policy before it sends that request.
final class _UpgradeClient implements HttpClient {
  final _client = HttpClient()
    ..findProxy = null
    ..connectionFactory = _connectLoopback;

  @override
  Future<HttpClientRequest> openUrl(String method, Uri uri) async =>
      (await _client.openUrl(method, uri))..followRedirects = false;

  @override
  void close({bool force = false}) => _client.close(force: force);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<ConnectionTask<Socket>> _connectLoopback(
  Uri uri,
  String? _,
  int? _,
) async {
  var cancelled = false;
  ConnectionTask<Socket>? pending;

  Future<Socket> connect() async {
    final addresses = await InternetAddress.lookup(uri.host);
    SocketException? failure;
    for (final address in addresses.where((address) => address.isLoopback)) {
      if (cancelled) {
        throw const SocketException('WebSocket connection cancelled');
      }
      try {
        final attempt = await Socket.startConnect(address, uri.port);
        pending = attempt;
        if (cancelled) attempt.cancel();
        final socket = await attempt.socket;
        if (cancelled) {
          socket.destroy();
          throw const SocketException('WebSocket connection cancelled');
        }
        return socket;
      } on SocketException catch (error) {
        failure = error;
      }
    }
    throw failure ?? const SocketException('No loopback address for WebSocket');
  }

  return ConnectionTask.fromSocket(connect(), () {
    cancelled = true;
    pending?.cancel();
  });
}
