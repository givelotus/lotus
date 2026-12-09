import 'dart:math';

/// Exact user-facing consent copy displayed before requesting OS location access.
const String coarseLocationConsentMessage =
    'Lotus Vase would like to send coarse location data for you to help protect '
    'your wallet from teleportation, and also to send out localized notifications.';

/// Default client-side noise radius bounds (~5 km to 15 km).
const double defaultMinNoiseMeters = 5000.0;
const double defaultMaxNoiseMeters = 15000.0;

const double _earthRadiusMeters = 6371008.8;

/// Client-noised WGS-84 coordinate pair sent to `POST /api/v1/push/subscriptions`.
class CoarseLocation {
  const CoarseLocation({required this.lat, required this.lon});

  final double lat;
  final double lon;

  Map<String, double> toJson() => <String, double>{'lat': lat, 'lon': lon};

  factory CoarseLocation.fromJson(Map<String, dynamic> json) {
    final lat = (json['lat'] as num).toDouble();
    final lon = (json['lon'] as num).toDouble();
    return CoarseLocation(lat: lat, lon: lon);
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is CoarseLocation && other.lat == lat && other.lon == lon;

  @override
  int get hashCode => Object.hash(lat, lon);

  @override
  String toString() => 'CoarseLocation(lat: $lat, lon: $lon)';
}

/// Computes great-circle distance in meters between two WGS-84 coordinates.
double haversineMeters(double lat1, double lon1, double lat2, double lon2) {
  const degToRad = pi / 180.0;
  final dLat = (lat2 - lat1) * degToRad;
  final dLon = (lon2 - lon1) * degToRad;
  final rLat1 = lat1 * degToRad;
  final rLat2 = lat2 * degToRad;
  final sinDLat = sin(dLat / 2.0);
  final sinDLon = sin(dLon / 2.0);
  var a = sinDLat * sinDLat + cos(rLat1) * cos(rLat2) * sinDLon * sinDLon;
  if (a > 1.0) a = 1.0;
  return 2.0 * _earthRadiusMeters * asin(sqrt(a));
}

/// Adds local client-side random noise (~5-15 km offset by default) to raw GPS
/// coordinates before any location leaves the device.
CoarseLocation addCoarseLocationNoise({
  required double lat,
  required double lon,
  double minRadiusMeters = defaultMinNoiseMeters,
  double maxRadiusMeters = defaultMaxNoiseMeters,
  Random? random,
}) {
  if (!lat.isFinite || lat < -90.0 || lat > 90.0) {
    throw ArgumentError.value(lat, 'lat', 'must be within [-90, 90]');
  }
  if (!lon.isFinite || lon < -180.0 || lon > 180.0) {
    throw ArgumentError.value(lon, 'lon', 'must be within [-180, 180]');
  }
  if (!minRadiusMeters.isFinite ||
      !maxRadiusMeters.isFinite ||
      minRadiusMeters <= 0 ||
      maxRadiusMeters < minRadiusMeters) {
    throw ArgumentError('invalid noise radius bounds');
  }

  final rng = random ?? Random.secure();
  final distanceMeters =
      minRadiusMeters + rng.nextDouble() * (maxRadiusMeters - minRadiusMeters);
  final bearing = rng.nextDouble() * 2.0 * pi;
  final angularDistance = distanceMeters / _earthRadiusMeters;

  const degToRad = pi / 180.0;
  const radToDeg = 180.0 / pi;

  final lat1 = lat * degToRad;
  final lon1 = lon * degToRad;

  final sinLat2 = sin(lat1) * cos(angularDistance) +
      cos(lat1) * sin(angularDistance) * cos(bearing);
  final lat2 = asin(sinLat2.clamp(-1.0, 1.0));

  final y = sin(bearing) * sin(angularDistance) * cos(lat1);
  final x = cos(angularDistance) - sin(lat1) * sin(lat2);
  var lon2 = (lon1 + atan2(y, x)) * radToDeg;

  // Normalize longitude to [-180, 180]
  while (lon2 > 180.0) {
    lon2 -= 360.0;
  }
  while (lon2 < -180.0) {
    lon2 += 360.0;
  }

  return CoarseLocation(
    lat: (lat2 * radToDeg).clamp(-90.0, 90.0),
    lon: lon2,
  );
}
