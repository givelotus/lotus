import 'dart:async';
import 'dart:ui' show ImageByteFormat;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:lotus_dart/lotus.dart';
import 'package:vase/chronik-client/client.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/home/home_page.dart';
import 'package:vase/features/home/wallet_pager.dart';
import 'package:vase/features/numpad/key_widget.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/numpad/numpad_view.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/send/send_page.dart';
import 'package:vase/features/request/request_page.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

class _FixtureWallet implements Wallet {
  @override
  final Keys keys = Keys(
    null,
    null,
    HDPrivateKey.fromSeed('000102030405060708090a0b0c0d0e0f', NetworkType.MAIN),
    [KeyInfo(key: BCHPrivateKey.fromBigInt(BigInt.one), keyIndex: 0)],
  );
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _WalletModel extends WalletModel {
  _WalletModel()
    : super(ChronikClient('http://unused.invalid'), initialize: false);
  final fixture = _FixtureWallet();
  @override
  Wallet get wallet => fixture;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late _WalletModel wallet;
  late SendModel send;
  String? copied;
  setUp(() {
    wallet = _WalletModel()
      ..balance = WalletBalance(balance: BigInt.from(20000000));
    send = SendModel();
    copied = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            copied = (call.arguments as Map)['text'] as String;
          }
          if (call.method == 'Clipboard.getData') return {'text': copied};
          return null;
        });
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('vibrate'),
          (_) async => false,
        );
  });
  tearDown(() {
    wallet.dispose();
    send.dispose();
  });

  Widget app(Widget child) => MultiProvider(
    providers: [
      ChangeNotifierProvider<WalletModel>.value(value: wallet),
      ChangeNotifierProvider<SendModel>.value(value: send),
    ],
    child: MaterialApp(home: child),
  );

  Future<void> key(WidgetTester tester, String label) async {
    await tester.tap(find.widgetWithText(KeyWidget, label));
    await tester.pump();
  }

  testWidgets(
    'draft survives rebuild, cancellation does not commit, reopen uses committed amount',
    (tester) async {
      send.setAmount(BigInt.from(1000001));
      await tester.pumpWidget(app(const SendPage()));
      await tester.tap(
        find
            .ancestor(
              of: find.text('1.000001 XPI'),
              matching: find.byType(InkWell),
            )
            .first,
      );
      await tester.pumpAndSettle();
      for (final label in ['+', '2']) {
        await key(tester, label);
      }
      expect(find.text('1.000001+2'), findsOneWidget);
      // Rebuilding the caller must not create another expression or event listener.
      wallet.notifyListeners();
      await tester.pump();
      expect(find.text('1.000001+2'), findsOneWidget);
      expect(send.amount, BigInt.from(1000001));
      Navigator.of(tester.element(find.byType(NumpadView))).pop();
      await tester.pumpAndSettle();
      expect(send.amount, BigInt.from(1000001));
      await tester.tap(
        find
            .ancestor(
              of: find.text('1.000001 XPI'),
              matching: find.byType(InkWell),
            )
            .first,
      );
      await tester.pumpAndSettle();
      expect(find.text('1.000001+2'), findsNothing);
      await key(tester, '+');
      await key(tester, '2');
      await tester.tap(find.text('Done'));
      await tester.pumpAndSettle();
      expect(send.amount, BigInt.from(3000001));
      expect(find.byType(NumpadView), findsNothing);
    },
  );

  testWidgets(
    'same-total expression changes update preview across rebuilds once',
    (tester) async {
      final draft = NumpadModel()..setExpression('1+1');
      addTearDown(draft.dispose);
      var events = 0;
      draft.addListener(() => events++);
      await tester.pumpWidget(
        app(
          ChangeNotifierProvider.value(
            value: draft,
            child: Scaffold(body: NumpadView(onAmountDone: (_) {})),
          ),
        ),
      );
      draft.setExpression('4/2');
      await tester.pump();
      expect(find.text('4/2'), findsOneWidget);
      expect(find.text('1+1'), findsNothing);
      wallet.notifyListeners();
      await tester.pump();
      await key(tester, '+');
      await key(tester, '1');
      expect(events, 3);
      expect(draft.amount, BigInt.from(3000000));
    },
  );

  testWidgets('Request labels and amount action remain readable', (
    tester,
  ) async {
    await tester.pumpWidget(
      ChangeNotifierProvider<WalletModel>.value(
        value: wallet,
        child: MaterialApp(
          theme: AppTheme.lotusTheme,
          home: RequestPage(initialAmount: BigInt.from(1000001)),
        ),
      ),
    );

    final background = Theme.of(
      tester.element(find.byType(RequestPage)),
    ).scaffoldBackgroundColor;

    void expectReadable(Color foreground, Color surface, String label) {
      final a = foreground.computeLuminance();
      final b = surface.computeLuminance();
      final ratio = a > b ? (a + 0.05) / (b + 0.05) : (b + 0.05) / (a + 0.05);
      expect(ratio, greaterThanOrEqualTo(4.5), reason: label);
    }

    final fields = tester.widgetList<TextField>(find.byType(TextField));
    for (final label in ['Address', 'Amount']) {
      final field = fields.singleWhere(
        (field) => field.decoration?.labelText == label,
      );
      expectReadable(field.decoration!.labelStyle!.color!, background, label);
    }

    final action = find.widgetWithText(TextButton, 'Set request amount');
    final button = tester.widget<TextButton>(action);
    final defaults = button.defaultStyleOf(tester.element(action));
    for (final state in [
      <WidgetState>{},
      {WidgetState.focused},
      {WidgetState.pressed},
    ]) {
      final foreground =
          button.style?.foregroundColor?.resolve(state) ??
          defaults.foregroundColor!.resolve(state)!;
      final overlay =
          button.style?.overlayColor?.resolve(state) ??
          defaults.overlayColor?.resolve(state) ??
          Colors.transparent;
      expectReadable(
        foreground,
        Color.alphaBlend(overlay, background),
        'Set request amount: $state',
      );
    }
  });

  testWidgets('named copy action writes exact payment requests', (
    tester,
  ) async {
    wallet.balance = WalletBalance(balance: BigInt.zero);
    send.setPayment('unchanged', BigInt.from(7));
    await tester.pumpWidget(app(const RequestPage()));

    final copy = find.semantics.byLabel('Copy payment request');
    expect(copy, findsOne);
    final copySemantics = copy.evaluate().single.getSemanticsData();
    expect(copySemantics.flagsCollection.isButton, isTrue);
    expect(copySemantics.hasAction(SemanticsAction.tap), isTrue);
    final address = wallet.fixture.keys.keys!.first.address!.toXAddress();

    tester.semantics.tap(copy);
    await tester.pump();
    expect(copied, '$address?amount=0');
    expect(find.byType(QrImageView), findsOneWidget);
    expect(find.text('Copied payment request to Clipboard'), findsOneWidget);
    await tester.pumpAndSettle(const Duration(seconds: 4));

    await tester.tap(find.text('Set request amount'));
    await tester.pumpAndSettle();
    for (final label in ['1', '+', '0', '.', '0', '0', '0', '0', '0', '1']) {
      await key(tester, label);
    }
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    expect(find.text('1.000001 XPI'), findsOneWidget);
    expect(send.amount, BigInt.from(7));
    expect(send.address, 'unchanged');
    tester.semantics.tap(copy);
    await tester.pump();
    expect(copied, '$address?amount=1000001');
    expect(find.byType(QrImageView), findsOneWidget);
    expect(find.text('Copied payment request to Clipboard'), findsOneWidget);
  });

  ({List<String> writes, List<Completer<void>> replies}) holdRequestCopy(
    WidgetTester tester,
  ) {
    final writes = <String>[];
    final replies = <Completer<void>>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add((call.arguments as Map)['text'] as String);
          final reply = Completer<void>();
          replies.add(reply);
          await reply.future;
        }
        return null;
      },
    );
    return (writes: writes, replies: replies);
  }

  const requestCopySuccess = 'Copied payment request to Clipboard';
  const requestCopyFailure = 'Could not copy the payment request. Try again.';
  final requestCopy = find.widgetWithIcon(TextButton, Icons.copy);

  testWidgets('request copy waits, preserves the tapped URI and writes once', (
    tester,
  ) async {
    final pending = holdRequestCopy(tester);
    await tester.pumpWidget(
      app(RequestPage(initialAmount: BigInt.from(1000001))),
    );
    final address = wallet.fixture.keys.keys!.first.address!.toXAddress();

    await tester.tap(requestCopy);
    await tester.tap(requestCopy);
    await tester.pumpAndSettle();
    expect(find.text(requestCopySuccess), findsNothing);
    expect(pending.writes, ['$address?amount=1000001']);
    expect(tester.widget<TextButton>(requestCopy).onPressed, isNull);

    await tester.tap(find.byIcon(Icons.close));
    await tester.pumpAndSettle();
    expect(find.text('1.000001 XPI'), findsNothing);
    expect(tester.widget<TextButton>(requestCopy).onPressed, isNull);
    expect(pending.writes, ['$address?amount=1000001']);

    pending.replies.single.complete();
    await tester.pumpAndSettle();
    expect(find.text(requestCopySuccess), findsOneWidget);
    expect(tester.widget<TextButton>(requestCopy).onPressed, isNotNull);

    await tester.tap(requestCopy);
    await tester.pumpAndSettle();
    expect(find.text(requestCopySuccess), findsNothing);
    expect(pending.writes, ['$address?amount=1000001', '$address?amount=0']);
    pending.replies.last.complete();
    await tester.pumpAndSettle();
  });

  testWidgets('request copy rejection can be retried without false success', (
    tester,
  ) async {
    final pending = holdRequestCopy(tester);
    await tester.pumpWidget(app(const RequestPage()));
    final address = wallet.fixture.keys.keys!.first.address!.toXAddress();

    await tester.tap(requestCopy);
    expect(pending.writes, ['$address?amount=0']);
    pending.replies.single.completeError(PlatformException(code: 'fixture'));
    await tester.pumpAndSettle();
    expect(find.text(requestCopyFailure), findsOneWidget);
    expect(find.text(requestCopySuccess), findsNothing);
    expect(tester.takeException(), isNull);

    await tester.tap(requestCopy);
    await tester.pumpAndSettle();
    expect(find.text(requestCopyFailure), findsNothing);
    expect(find.text(requestCopySuccess), findsNothing);
    expect(pending.writes, List.filled(2, '$address?amount=0'));

    pending.replies.last.complete();
    await tester.pumpAndSettle();
    expect(find.text(requestCopySuccess), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  for (final (reject, returnBeforeReply) in [
    (false, false),
    (true, false),
    (false, true),
  ]) {
    testWidgets('kept Request ignores an abandoned copy, '
        'reject=$reject, return before reply=$returnBeforeReply', (
      tester,
    ) async {
      final pending = holdRequestCopy(tester);
      final router = GoRouter(
        initialLocation: '/request',
        routes: walletPageRoutes(
          scannerBuilder: (_) => const ColoredBox(
            key: ValueKey('fixture scanner'),
            color: Colors.black,
          ),
          contactsBuilder: (_) => const SizedBox.shrink(),
        ),
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: wallet),
            ChangeNotifierProvider<SendModel>.value(value: send),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();
      final requestElement = tester.element(find.byType(RequestPage));
      await tester.tap(requestCopy);
      await tester.pumpAndSettle();
      expect(pending.writes, hasLength(1));

      await tester.tap(find.byIcon(Icons.navigate_before));
      await tester.pumpAndSettle();
      expect(router.routeInformationProvider.value.uri.path, '/');
      expect(find.byKey(const ValueKey('fixture scanner')), findsOneWidget);
      expect(requestElement.mounted, isTrue);

      Future<void> returnToRequest() async {
        await tester.tap(find.byTooltip('Receive'));
        await tester.pumpAndSettle();
        expect(router.routeInformationProvider.value.uri.path, '/request');
        expect(tester.element(find.byType(RequestPage)), same(requestElement));
      }

      if (returnBeforeReply) {
        await returnToRequest();
        expect(tester.widget<TextButton>(requestCopy).onPressed, isNull);
      }
      final reply = pending.replies.single;
      if (reject) {
        reply.completeError(PlatformException(code: 'fixture'));
      } else {
        reply.complete();
      }
      await tester.pumpAndSettle();
      expect(find.text(requestCopySuccess), findsNothing);
      expect(find.text(requestCopyFailure), findsNothing);
      expect(tester.takeException(), isNull);

      if (!returnBeforeReply) await returnToRequest();
      expect(find.text(requestCopySuccess), findsNothing);
      expect(find.text(requestCopyFailure), findsNothing);
      await tester.tap(requestCopy);
      expect(pending.writes, hasLength(2));
      pending.replies.last.complete();
      await tester.pumpAndSettle();
      expect(find.text(requestCopySuccess), findsOneWidget);
    });
  }

  testWidgets('dismissed request handles a late clipboard rejection', (
    tester,
  ) async {
    final pending = holdRequestCopy(tester);
    await tester.pumpWidget(app(const RequestPage()));
    await tester.tap(requestCopy);
    expect(pending.writes, hasLength(1));

    await tester.pumpWidget(app(const Scaffold(body: Text('Another route'))));
    pending.replies.single.completeError(PlatformException(code: 'fixture'));
    await tester.pumpAndSettle();
    expect(find.text(requestCopySuccess), findsNothing);
    expect(find.text(requestCopyFailure), findsNothing);
    expect(tester.takeException(), isNull);
  });

  for (final size in [const Size(320, 568), const Size(402, 874)]) {
    for (final scale in [1.0, 2.0]) {
      testWidgets('Request controls and exact payload at $size, text ×$scale', (
        tester,
      ) async {
        tester.view.physicalSize = size;
        tester.view.devicePixelRatio = 1;
        tester.view.padding = const FakeViewPadding(bottom: 34);
        tester.platformDispatcher.textScaleFactorTestValue = scale;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPadding);
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

        await tester.runAsync(() async {
          final fonts = FontLoader('Brandon')
            ..addFont(rootBundle.load('assets/fonts/Brandon-Regular.otf'))
            ..addFont(rootBundle.load('assets/fonts/Brandon-Medium.otf'))
            ..addFont(rootBundle.load('assets/fonts/Brandon-Bold.otf'));
          await fonts.load();
        });
        var returned = false;
        await tester.pumpWidget(
          ChangeNotifierProvider<WalletModel>.value(
            value: wallet,
            child: MaterialApp(
              theme: AppTheme.lotusTheme,
              home: RequestPage(onBack: () => returned = true),
            ),
          ),
        );
        expect(tester.takeException(), isNull);
        final address = wallet.fixture.keys.keys!.first.address!.toXAddress();
        final qr = find.byType(QrImageView);
        final setAmount = find.widgetWithText(TextButton, 'Set request amount');
        final copy = find.widgetWithIcon(TextButton, Icons.copy);
        final back = find.byIcon(Icons.navigate_before);
        final clear = find.byIcon(Icons.close);
        final addressField = find.byWidgetPredicate(
          (widget) =>
              widget is TextField && widget.decoration?.labelText == 'Address',
        );

        Future<void> reveal(Finder finder, {bool atTop = false}) async {
          final bodyTop = tester.getBottomLeft(find.byType(AppBar)).dy;
          final bodyBottom = size.height - tester.view.padding.bottom;
          bool visible() {
            final rect = tester.getRect(finder);
            return rect.top >= bodyTop &&
                rect.bottom <= bodyBottom &&
                rect.left >= 0 &&
                rect.right <= size.width &&
                finder.hitTestable().evaluate().length == 1;
          }

          for (var tryCount = 0; tryCount < 5 && !visible(); tryCount++) {
            await tester.dragFrom(
              Offset(8, size.height * .64),
              Offset(0, atTop ? 180 : -180),
            );
            await tester.pumpAndSettle();
          }
          expect(visible(), isTrue, reason: 'Could not reach $finder');
          expect(tester.takeException(), isNull);
          expect(back.hitTestable(), findsOneWidget);
        }

        Future<void> checkPayload(int atoms) async {
          await reveal(qr, atTop: true);
          final expected = '$address?amount=$atoms';
          final paint = find.descendant(
            of: qr,
            matching: find.byWidgetPredicate(
              (widget) => widget is CustomPaint && widget.painter is QrPainter,
            ),
          );
          final actual =
              tester.widget<CustomPaint>(paint).painter! as QrPainter;
          final reference = QrPainter(
            data: expected,
            version: QrVersions.auto,
            gapless: true,
          );
          await tester.runAsync(() async {
            final a = (await actual.toImageData(
              128,
              format: ImageByteFormat.rawRgba,
            ))!;
            final b = (await reference.toImageData(
              128,
              format: ImageByteFormat.rawRgba,
            ))!;
            expect(
              a.buffer.asUint8List(a.offsetInBytes, a.lengthInBytes),
              b.buffer.asUint8List(b.offsetInBytes, b.lengthInBytes),
              reason: 'QR payload for $atoms atoms',
            );
          });

          await reveal(addressField);
          final field = tester.widget<TextField>(addressField);
          expect(field.readOnly, isTrue);
          expect(field.controller!.text, address);
          final editable = tester
              .state<EditableTextState>(
                find.descendant(
                  of: addressField,
                  matching: find.byType(EditableText),
                ),
              )
              .renderEditable;
          final lastLine = editable.getLocalRectForCaret(
            TextPosition(offset: address.length),
          );
          expect(lastLine.bottom, lessThanOrEqualTo(editable.size.height + 1));
          expect(find.semantics.byLabel('Copy payment request'), findsOne);
          await reveal(copy);
          await tester.tap(copy);
          await tester.pumpAndSettle(const Duration(seconds: 4));
          expect(copied, expected);
        }

        await checkPayload(0);
        await reveal(setAmount, atTop: true);
        await tester.tap(setAmount);
        await tester.pumpAndSettle();
        for (final label in ['1', '.', '0', '0', '0', '0', '0', '1']) {
          final digit = find.widgetWithText(KeyWidget, label);
          expect(digit.hitTestable(), findsOneWidget);
          await key(tester, label);
        }
        final done = find.widgetWithText(ElevatedButton, 'Done');
        expect(done.hitTestable(), findsOneWidget);
        await tester.tap(done);
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        final amount = find.text('1.000001 XPI');
        expect(amount, findsOneWidget);
        await reveal(amount);
        await checkPayload(1000001);
        await reveal(clear, atTop: true);
        await tester.tap(clear);
        await tester.pumpAndSettle();
        expect(amount, findsNothing);
        await checkPayload(0);
        await tester.tap(back);
        expect(returned, isTrue);
      });
    }
  }

  testWidgets('division by zero never transfers stale amount through Done', (
    tester,
  ) async {
    var completions = 0;
    final draft = NumpadModel()..setExpression('8/0');
    addTearDown(draft.dispose);
    await tester.pumpWidget(
      app(
        ChangeNotifierProvider.value(
          value: draft,
          child: Scaffold(body: NumpadView(onAmountDone: (_) => completions++)),
        ),
      ),
    );
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    expect(completions, 0);
    expect(find.text('Cannot divide by zero'), findsOneWidget);
  });

  testWidgets(
    'paste replaces address and amount atomically, editor uses decimal XPI',
    (tester) async {
      send.setPayment('old-address', BigInt.from(99));
      var events = 0;
      send.addListener(() => events++);
      copied = '15h6MrWynwLTwhhYWNjw1RqCrhvKv3ZBsi?amount=249';
      await tester.pumpWidget(app(const SendPage()));
      await tester.tap(find.byIcon(Icons.paste));
      await tester.pumpAndSettle();
      expect(send.amount, BigInt.from(249));
      expect(send.address, '15h6MrWynwLTwhhYWNjw1RqCrhvKv3ZBsi');
      expect(events, 1);
      await tester.tap(
        find
            .ancestor(
              of: find.text('0.000249 XPI'),
              matching: find.byType(InkWell),
            )
            .first,
      );
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<Text>(find.byKey(const ValueKey('calculator-expression')))
            .data,
        '0.000249',
      );
    },
  );

  testWidgets(
    'rapid Done taps commit one event, compact screen has no overflow',
    (tester) async {
      tester.view.physicalSize = const Size(390, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      var completed = 0;
      final draft = NumpadModel()..setExpression('8-2');
      addTearDown(draft.dispose);
      await tester.pumpWidget(
        app(
          ChangeNotifierProvider.value(
            value: draft,
            child: Scaffold(body: NumpadView(onAmountDone: (_) => completed++)),
          ),
        ),
      );
      await tester.tap(find.text('Done'));
      await tester.tap(find.text('Done'));
      await tester.pumpAndSettle();
      expect(completed, 1);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'scan amount opens calculator in decimal units, then manual send clears prior payment',
    (tester) async {
      late ValueChanged<String?> scan;
      final router = GoRouter(
        routes: [
          GoRoute(
            path: '/',
            builder: (_, _) => HomePage(
              scannerBuilder: (callback) {
                scan = callback;
                return const ColoredBox(color: Colors.black);
              },
            ),
          ),
          GoRoute(path: '/send', builder: (_, _) => const SendPage()),
        ],
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: wallet),
            ChangeNotifierProvider<SendModel>.value(value: send),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      scan('15h6MrWynwLTwhhYWNjw1RqCrhvKv3ZBsi?amount=1000001');
      await tester.pumpAndSettle();
      expect(send.amount, BigInt.from(1000001));
      await tester.tap(
        find
            .ancestor(
              of: find.text('1.000001 XPI'),
              matching: find.byType(InkWell),
            )
            .first,
      );
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<Text>(find.byKey(const ValueKey('calculator-expression')))
            .data,
        '1.000001',
      );
      Navigator.of(tester.element(find.byType(NumpadView))).pop();
      await tester.pumpAndSettle();
      router.pop();
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Send'));
      await tester.pumpAndSettle();
      expect(send.amount, BigInt.zero);
      expect(send.address, isEmpty);
    },
  );
}
