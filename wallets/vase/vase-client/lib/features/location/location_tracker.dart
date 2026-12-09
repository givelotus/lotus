import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:location/location.dart';
import 'package:vase/features/location/coarse_location.dart';
import 'package:vase/features/location/location_consent_modal.dart';
import 'package:vase/features/push/push_client.dart';

AsyncSnapshot<T> useMemoizedFuture<T>(Future<T>? Function() fn) {
  final future = useMemoized(fn, const []);
  return useFuture(future);
}

/// Prompts the user with the coarse-location teleportation & localized-notifications
/// consent modal once (if not yet decided), then fetches OS location and applies
/// client-side random noise (~5-15 km) before notifying [onCoarseLocation].
class LocationSolicitor extends HookWidget {
  const LocationSolicitor({
    super.key,
    required this.child,
    this.preferencesStore,
    this.fetchRawLocation = getLoc,
    this.onCoarseLocation,
  });

  final Widget child;
  final PushPreferencesStore? preferencesStore;
  final Future<LocationData?> Function() fetchRawLocation;
  final Future<void> Function(CoarseLocation location)? onCoarseLocation;

  @override
  Widget build(BuildContext context) {
    useEffect(() {
      var cancelled = false;
      Future<void>.microtask(() async {
        if (cancelled || !context.mounted) return;
        final store = preferencesStore ?? SecurePushPreferencesStore();
        var consent = await store.getCoarseLocationConsent();
        if (cancelled || !context.mounted) return;

        if (consent == null) {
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
