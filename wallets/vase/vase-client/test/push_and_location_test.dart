import 'dart:convert';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:location/location.dart';
import 'package:vase/features/location/coarse_location.dart';
import 'package:vase/features/location/location_consent_modal.dart';
import 'package:vase/features/location/location_tracker.dart';
import 'package:vase/features/push/push_client.dart';

void main() {
  group('CoarseLocation noise', () {
    test('offsets coordinates strictly within 5-15 km and never returns exact GPS', () {
      const rawLat = 37.7749;
      const rawLon = -122.4194;
      final rng = Random(42);

      for (var i = 0; i < 50; i++) {
        final noised = addCoarseLocationNoise(
          lat: rawLat,
          lon: rawLon,
          random: rng,
        );
        expect(noised.lat, inInclusiveRange(-90.0, 90.0));
        expect(noised.lon, inInclusiveRange(-180.0, 180.0));
        final dist = haversineMeters(rawLat, rawLon, noised.lat, noised.lon);
        expect(dist, greaterThanOrEqualTo(4999.0));
        expect(dist, lessThanOrEqualTo(15001.0));
      }
    });

    test('rejects invalid coordinates', () {
      expect(
        () => addCoarseLocationNoise(lat: 91, lon: 0),
        throwsArgumentError,
      );
      expect(
        () => addCoarseLocationNoise(lat: 0, lon: -181),
        throwsArgumentError,
      );
    });
  });

  group('CoarseLocationConsentModal', () {
    testWidgets('displays exact teleportation & localized notifications copy and Approve/Deny actions', (
      tester,
    ) async {
      bool? result;
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                result = await showCoarseLocationConsentModal(context);
              },
              child: const Text('Open'),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();

      expect(
        find.text(
          'Lotus Vase would like to send coarse location data for you to help protect '
          'your wallet from teleportation, and also to send out localized notifications.',
        ),
        findsOneWidget,
      );
      expect(find.byKey(const Key('coarse-location-approve')), findsOneWidget);
      expect(find.byKey(const Key('coarse-location-deny')), findsOneWidget);

      await tester.tap(find.byKey(const Key('coarse-location-approve')));
      await tester.pumpAndSettle();
      expect(result, isTrue);

      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('coarse-location-deny')));
      await tester.pumpAndSettle();
      expect(result, isFalse);
    });

    testWidgets(
      'LocationSolicitor stays OFF and does not prompt on fresh install (day 0) or day 2',
      (tester) async {
        final day0 = DateTime.utc(2026, 12, 1, 12, 0);
        final prefs = MemoryPushPreferencesStore();
        var rawCalls = 0;

        await tester.pumpWidget(
          MaterialApp(
            home: LocationSolicitor(
              preferencesStore: prefs,
              now: () => day0,
              fetchRawLocation: () async {
                rawCalls += 1;
                return LocationData.fromMap(<String, double>{
                  'latitude': 37.7749,
                  'longitude': -122.4194,
                });
              },
              child: const Scaffold(body: Text('Home')),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(rawCalls, 0);
        expect(find.text(coarseLocationConsentMessage), findsNothing);
        expect(await prefs.getCoarseLocationConsent(), isNull);
        expect(await prefs.getFirstSeenAt(), day0);
        expect(
          await shouldPromptCoarseLocation(
            store: prefs,
            now: day0.add(const Duration(days: 2, hours: 23)),
          ),
          isFalse,
        );
      },
    );

    testWidgets(
      'LocationSolicitor prompts on day 3+, sends only noised location after Approve, and never re-prompts after Approve or Deny',
      (tester) async {
        final day0 = DateTime.utc(2026, 12, 1, 12, 0);
        final day3 = day0.add(const Duration(days: 3));
        final prefs = MemoryPushPreferencesStore(initialFirstSeenAt: day0);
        var rawCalls = 0;
        CoarseLocation? reported;

        await tester.pumpWidget(
          MaterialApp(
            home: LocationSolicitor(
              preferencesStore: prefs,
              now: () => day3,
              fetchRawLocation: () async {
                rawCalls += 1;
                return LocationData.fromMap(<String, double>{
                  'latitude': 37.7749,
                  'longitude': -122.4194,
                });
              },
              onCoarseLocation: (loc) async {
                reported = loc;
              },
              child: const Scaffold(body: Text('Home')),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Modal is shown on day 3+ before OS location is queried
        expect(rawCalls, 0);
        expect(find.text(coarseLocationConsentMessage), findsOneWidget);

        await tester.tap(find.byKey(const Key('coarse-location-approve')));
        await tester.pumpAndSettle();

        expect(rawCalls, 1);
        expect(await prefs.getCoarseLocationConsent(), isTrue);
        expect(await prefs.getConsentPrompted(), isTrue);
        expect(reported, isNotNull);
        final dist = haversineMeters(
          37.7749,
          -122.4194,
          reported!.lat,
          reported!.lon,
        );
        expect(dist, inInclusiveRange(4999.0, 15001.0));

        // Never re-prompts after Approve
        expect(
          await shouldPromptCoarseLocation(
            store: prefs,
            now: day3.add(const Duration(days: 30)),
          ),
          isFalse,
        );

        // Never re-prompts after Deny
        final deniedPrefs = MemoryPushPreferencesStore(initialFirstSeenAt: day0);
        await deniedPrefs.setCoarseLocationConsent(false);
        expect(
          await shouldPromptCoarseLocation(
            store: deniedPrefs,
            now: day3.add(const Duration(days: 30)),
          ),
          isFalse,
        );
      },
    );
  });

  group('PushClient', () {
    test('registers subscription with noised location, queries capabilities, and unregisters', () async {
      Map<String, dynamic>? postedBody;
      String? postedUrl;
      String? deletedUrl;

      final mockHttp = MockClient((request) async {
        if (request.method == 'GET' &&
            request.url.path == '/api/v1/push/vapid-public-key') {
          return http.Response(
            jsonEncode(<String, dynamic>{
              'vapidPublicKey': 'test-vapid-pub',
              'transports': <String>['vapid', 'apns', 'fcm', 'unifiedpush'],
            }),
            200,
          );
        }
        if (request.method == 'POST' &&
            request.url.path == '/api/v1/push/subscriptions') {
          postedUrl = request.url.toString();
          postedBody = jsonDecode(request.body) as Map<String, dynamic>;
          return http.Response(
            jsonEncode(<String, dynamic>{
              'deviceId': postedBody!['deviceId'],
              'topics': 1,
              'expiresAt': '2027-01-01T00:00:00Z',
            }),
            200,
          );
        }
        if (request.method == 'DELETE' &&
            request.url.path == '/api/v1/push/subscriptions/vase-device-1') {
          deletedUrl = request.url.toString();
          return http.Response(jsonEncode(<String, dynamic>{'deleted': 1}), 200);
        }
        return http.Response('not found', 404);
      });

      final client = PushClient(
        baseOrigin: defaultPushApiOrigin,
        httpClient: mockHttp,
      );

      final caps = await client.fetchCapabilities();
      expect(caps.vapidPublicKey, 'test-vapid-pub');
      expect(caps.transports, containsAll(<String>['apns', 'fcm', 'vapid', 'unifiedpush']));

      final noised = addCoarseLocationNoise(
        lat: 37.7749,
        lon: -122.4194,
        random: Random(7),
      );
      final resp = await client.registerSubscription(
        PushSubscriptionRequest(
          deviceId: 'vase-device-1',
          transport: PushTransport.apns,
          endpoint: 'a' * 64,
          topics: <String>['b' * 64],
          location: noised,
        ),
      );

      expect(postedUrl, 'https://lotus.net/api/v1/push/subscriptions');
      expect(resp.deviceId, 'vase-device-1');
      expect(resp.topics, 1);
      expect(postedBody!['transport'], 'apns');
      expect(postedBody!['location'], noised.toJson());

      final deleted = await client.unregisterDevice('vase-device-1');
      expect(deleted, 1);
      expect(deletedUrl, 'https://lotus.net/api/v1/push/subscriptions/vase-device-1');
    });
  });
}
