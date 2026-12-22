import 'package:web_socket_channel/html.dart';

(HtmlWebSocketChannel, void Function()) openPinnedChronikSocket(Uri uri) {
  // The platform WebSocket handshake uses redirect mode "error".
  final channel = HtmlWebSocketChannel.connect(uri);
  return (channel, () => channel.innerWebSocket.close());
}
