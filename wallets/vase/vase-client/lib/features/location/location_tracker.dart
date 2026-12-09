import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:location/location.dart';
import 'package:vase/features/location/coarse_location.dart';
import 'package:vase/features/location/location_consent_modal.dart';
import 'package:vase/features/push/push_client.dart';

/// Minimum delay after first launch before presenting the opt-in coarse-location
/// & notifications consent modal (OFF by default on fresh installs).
const Duration coarseLocationPromptDelay = Duration(days: 3);

AsyncSnapshot<T> useMemoizedFuture<T>(Future<T>? Function() fn) {
  final future = useMemoized(fn, const []);
  return useFuture(future);
}

/// Evaluates whether Vase should show the deferred coarse-location consent modal.
/// - Records `first_seen_at` on fresh install and returns `false` on day 0.
/// - Never re-prompts once the user has answered or enabled/disabled manually.
/// - Returns `true` only once `now - firstSeenAt >= 3 days` and unanswered.
Future<bool> shouldPromptCoarseLocation({
  required PushPreferencesStore store,
  required DateTime now,
}) async {
  final existingConsent = await store.getCoarseLocationConsent();
  if (existingConsent != null) return false;
  if (await store.getConsentPrompted()) return false;

  final firstSeen = await store.getFirstSeenAt();
  if (firstSeen == null) {
    await store.setFirstSeenAt(now.toUtc());
    return false;
  }
  return now.toUtc().difference(firstSeen.toUtc()) >= coarseLocationPromptDelay;
}

/// Defers the coarse-location & notifications consent modal until 3 days after
/// first launch (OFF by default). Once approved, fetches OS location and applies
/// client-side random noise (~5-15 km) before notifying [onCoarseLocation].
class LocationSolicitor extends HookWidget {
  const LocationSolicitor({
    super.key,
    required this.child,
    this.preferencesStore,
    this.fetchRawLocation = getLoc,
    this.onCoarseLocation,
    this.now,
  });

  final Widget child;
  final PushPreferencesStore? preferencesStore;
  final Future<LocationData?> Function() fetchRawLocation;
  final Future<void> Function(CoarseLocation location)? onCoarseLocation;
  final DateTime Function()? now;

  @override
  Widget build(BuildContext context) {
    useEffect(() {
      var cancelled = false;
      Future<void>.microtask(() async {
        if (cancelled || !context.mounted) return;
        final store = preferencesStore ?? SecurePushPreferencesStore();
        final currentTime = (now ?? DateTime.now)();
        var consent = await store.getCoarseLocationConsent();
        if (cancelled || !context.mounted) return;

        if (consent == null) {
          final due = await shouldPromptCoarseLocation(
            store: store,
            now: currentTime,
          );
          if (!due || cancelled || !context.mounted) return;
          consent = await showCoarseLocationConsentModal(context);
          if (cancelled || consent == null) return;
          await store.setCoarseLocationConsent(consent);
        }
        if (!consent || cancelled) return;

        final raw = await fetchRawLocation();
        if (cancelled || raw == null) {
          return;
        }
        final noised = addCoarseLocationNoise(
          lat: raw.latitude,
          lon: raw.longitude,
        );
        await onCoarseLocation?.call(noised);
      });
      return () {
        cancelled = true;
      };
    }, const []);
    return child;
  }
}

Future<LocationData?> getLoc() async {
  final location = Location();

  bool serviceEnabled = await location.serviceEnabled();
  if (!serviceEnabled) {
    serviceEnabled = await location.requestService();
    if (!serviceEnabled) {
      return null;
    }
  }

  PermissionStatus permissionGranted = await location.hasPermission();
  if (permissionGranted == PermissionStatus.denied) {
    permissionGranted = await location.requestPermission();
    if (permissionGranted != PermissionStatus.granted) {
      return null;
    }
  }

  return location.getLocation();
}
