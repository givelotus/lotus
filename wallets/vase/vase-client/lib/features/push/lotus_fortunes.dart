import 'dart:convert';
import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Minimum and maximum random delay between weekly Lotus Fortune reminders (~1x/week).
const int minFortuneDelayDays = 5;
const int maxFortuneDelayDays = 9;

/// Daytime local delivery window (10:00 through 19:00 local time — never buzzes at night).
const int fortuneEarliestHour = 10;
const int fortuneLatestHour = 19;

const int _recentHistoryLimit = 8;

class LotusFortune {
  const LotusFortune({required this.id, required this.text});

  final int id;
  final String text;
}

/// 36 curated Lotus koans, proverbs, and sound-money fortunes.
const List<LotusFortune> lotusFortunes = <LotusFortune>[
  LotusFortune(
    id: 0,
    text: 'No mud, no lotus.',
  ),
  LotusFortune(
    id: 1,
    text: 'Be like the lotus: rooted in the mud, rising clean into the sun.',
  ),
  LotusFortune(
    id: 2,
    text: 'A lotus never hurries to bloom, yet it always arrives on time.',
  ),
  LotusFortune(
    id: 3,
    text: 'Drop by drop fills the vase.',
  ),
  LotusFortune(
    id: 4,
    text: 'The flower does not dream of the bee — it blossoms, and the bee comes.',
  ),
  LotusFortune(
    id: 5,
    text: 'Still water reflects the sky; a calm mind sees the signal through the noise.',
  ),
  LotusFortune(
    id: 6,
    text: 'Even in deep water, the lotus knows which way is up.',
  ),
  LotusFortune(
    id: 7,
    text: 'What grows slowly puts down deeper roots.',
  ),
  LotusFortune(
    id: 8,
    text: 'A lotus blooms cleanly above muddy water; keep your finances just as clear.',
  ),
  LotusFortune(
    id: 9,
    text: 'The best vault has no receptionist.',
  ),
  LotusFortune(
    id: 10,
    text: 'Real scarcity is forged in work, not in meeting rooms.',
  ),
  LotusFortune(
    id: 11,
    text: 'Good money is like good water: clear, steady, and never diluted.',
  ),
  LotusFortune(
    id: 12,
    text: 'Hold your own keys, and you will never need to ask permission for the door.',
  ),
  LotusFortune(
    id: 13,
    text: 'Not every block is a spectacle; the quiet ones carry the chain.',
  ),
  LotusFortune(
    id: 14,
    text: 'A gift shared in private weighs nothing and travels at the speed of light.',
  ),
  LotusFortune(
    id: 15,
    text: 'Your lucky numbers today: 256 bits of entropy.',
  ),
  LotusFortune(
    id: 16,
    text: 'A wise traveler checks their compass before the storm, and their Recovery Code before the phone drops.',
  ),
  LotusFortune(
    id: 17,
    text: 'A calm wallet is a backed-up wallet. Keep your Recovery Code somewhere safe offline.',
  ),
  LotusFortune(
    id: 18,
    text: 'Sound money needs no permission — only keys you hold yourself.',
  ),
  LotusFortune(
    id: 19,
    text: 'Share your Lotus payment code once; every payment arrives at a fresh private address.',
  ),
  LotusFortune(
    id: 20,
    text: 'Proof of Work turns energy into verifiable scarcity, block by steady block.',
  ),
  LotusFortune(
    id: 21,
    text: 'Small habits compound. Check your recovery shares once a season.',
  ),
  LotusFortune(
    id: 22,
    text: 'Privacy is not secrecy — it is ordinary dignity in everyday payments.',
  ),
  LotusFortune(
    id: 23,
    text: 'Lotus issuance follows real-world difficulty, not committee promises.',
  ),
  LotusFortune(
    id: 24,
    text: 'Sub-second finality, settled on Proof of Work: fast enough for coffee, strong enough for savings.',
  ),
  LotusFortune(
    id: 25,
    text: 'The best time to verify your Recovery Code is long before you ever need it.',
  ),
  LotusFortune(
    id: 26,
    text: 'Open protocols outlast closed platforms. Build and save on open rails.',
  ),
  LotusFortune(
    id: 27,
    text: 'Resilient networks grow quietly from people who value reliability over noise.',
  ),
  LotusFortune(
    id: 28,
    text: 'Verify, don’t trust — your wallet checks every checksum before it moves a single XPI.',
  ),
  LotusFortune(
    id: 29,
    text: 'Keep one Recovery Share at home and one with someone you trust.',
  ),
  LotusFortune(
    id: 30,
    text: 'Peer-to-peer cash works best when sending feels as natural as handing over a note.',
  ),
  LotusFortune(
    id: 31,
    text: 'Long-term thinking beats short-term noise.',
  ),
  LotusFortune(
    id: 32,
    text: 'True ownership means nobody can freeze, dilute, or revoke your savings.',
  ),
  LotusFortune(
    id: 33,
    text: 'Patience and steady work build things that last.',
  ),
  LotusFortune(
    id: 34,
    text: 'The obstacle is the proof of work.',
  ),
  LotusFortune(
    id: 35,
    text: 'An empty cup can be filled; a clean ledger needs no excuses.',
  ),
  LotusFortune(
    id: 36,
    text: 'Clay makes the vase, but the empty space inside makes it useful.',
  ),
  LotusFortune(
    id: 37,
    text: 'A vase does not keep the water for itself; it holds it so the flower can live.',
  ),
  LotusFortune(
    id: 38,
    text: 'Empty your vase before trying to pour fresh water in.',
  ),
  LotusFortune(
    id: 39,
    text: 'A cracked vase still remembers the shape of the water.',
  ),
  LotusFortune(
    id: 40,
    text: 'It is not the glaze that holds the water, but the vessel beneath.',
  ),
  LotusFortune(
    id: 41,
    text: 'Pour slowly; a narrow vase overflows before it fills.',
  ),
  LotusFortune(
    id: 42,
    text: 'Water rolls off the lotus leaf without leaving a mark.',
  ),
  LotusFortune(
    id: 43,
    text: 'A lotus closes at dusk and opens at dawn; rest is part of the bloom.',
  ),
  LotusFortune(
    id: 44,
    text: 'The lotus does not ask the pond for permission to rise.',
  ),
  LotusFortune(
    id: 45,
    text: 'A thousand petals unfold from a single quiet stem.',
  ),
  LotusFortune(
    id: 46,
    text: 'The mud feeds the lotus, yet never stains the flower.',
  ),
  LotusFortune(
    id: 47,
    text: 'Before the lotus breaks the surface, all its work happens in the dark.',
  ),
  LotusFortune(
    id: 48,
    text: 'A single flower does not make a spring, yet every spring begins with one.',
  ),
  LotusFortune(
    id: 49,
    text: 'You cannot rush a flower by pulling on its petals.',
  ),
  LotusFortune(
    id: 50,
    text: 'The seed never sees the flower, yet it still opens.',
  ),
  LotusFortune(
    id: 51,
    text: 'Fragrance stays in the hand that gives the flower.',
  ),
  LotusFortune(
    id: 52,
    text: 'Every flower opens in its own season, not on another’s clock.',
  ),
  LotusFortune(
    id: 53,
    text: 'Cut flowers fade fast; rooted ones outlast the storm.',
  ),
  LotusFortune(
    id: 54,
    text: 'What is the sound of one key signing?',
  ),
  LotusFortune(
    id: 55,
    text: 'If a miner finds a block and nobody verifies the header, did it make a sound?',
  ),
  LotusFortune(
    id: 56,
    text: 'Never mistake a promise for a coin.',
  ),
  LotusFortune(
    id: 57,
    text: 'Those who print without work borrow from those who work without printing.',
  ),
  LotusFortune(
    id: 58,
    text: 'A heavy lock is useless if you leave the spare key with a stranger.',
  ),
  LotusFortune(
    id: 59,
    text: 'Trust is a bridge made of paper; verification is a bridge made of stone.',
  ),
  LotusFortune(
    id: 60,
    text: 'The quietest ledger is the one nobody can edit.',
  ),
  LotusFortune(
    id: 61,
    text: 'Fortune favors the self-custodied.',
  ),
];

abstract class LotusFortuneStore {
  Future<bool> getFortunesEnabled();
  Future<void> setFortunesEnabled(bool enabled);
  Future<DateTime?> getNextFortuneAt();
  Future<void> setNextFortuneAt(DateTime? timestamp);
  Future<List<int>> getRecentFortuneIds();
  Future<void> setRecentFortuneIds(List<int> ids);
}

class MemoryLotusFortuneStore implements LotusFortuneStore {
  MemoryLotusFortuneStore({
    bool initialEnabled = true,
    DateTime? initialNextFortuneAt,
    List<int> recentIds = const <int>[],
  })  : _enabled = initialEnabled,
        _nextFortuneAt = initialNextFortuneAt,
        _recentIds = List<int>.from(recentIds);

  bool _enabled;
  DateTime? _nextFortuneAt;
  List<int> _recentIds;

  @override
  Future<bool> getFortunesEnabled() async => _enabled;

  @override
  Future<void> setFortunesEnabled(bool enabled) async {
    _enabled = enabled;
  }

  @override
  Future<DateTime?> getNextFortuneAt() async => _nextFortuneAt;

  @override
  Future<void> setNextFortuneAt(DateTime? timestamp) async {
    _nextFortuneAt = timestamp;
  }

  @override
  Future<List<int>> getRecentFortuneIds() async => List<int>.from(_recentIds);

  @override
  Future<void> setRecentFortuneIds(List<int> ids) async {
    _recentIds = List<int>.from(ids);
  }
}

class SecureLotusFortuneStore implements LotusFortuneStore {
  SecureLotusFortuneStore([FlutterSecureStorage? storage])
      : _storage = storage ?? const FlutterSecureStorage();

  static const _enabledKey = 'vase.fortunes.enabled';
  static const _nextAtKey = 'vase.fortunes.nextFortuneAt';
  static const _recentKey = 'vase.fortunes.recentIds';

  final FlutterSecureStorage _storage;

  @override
  Future<bool> getFortunesEnabled() async {
    final raw = await _storage.read(key: _enabledKey);
    // Default ON unless explicitly disabled.
    return raw != 'false';
  }

  @override
  Future<void> setFortunesEnabled(bool enabled) async {
    await _storage.write(key: _enabledKey, value: enabled ? 'true' : 'false');
  }

  @override
  Future<DateTime?> getNextFortuneAt() async {
    final raw = await _storage.read(key: _nextAtKey);
    if (raw == null || raw.isEmpty) return null;
    return DateTime.tryParse(raw);
  }

  @override
  Future<void> setNextFortuneAt(DateTime? timestamp) async {
    if (timestamp == null) {
      await _storage.delete(key: _nextAtKey);
    } else {
      await _storage.write(key: _nextAtKey, value: timestamp.toIso8601String());
    }
  }

  @override
  Future<List<int>> getRecentFortuneIds() async {
    final raw = await _storage.read(key: _recentKey);
    if (raw == null || raw.isEmpty) return <int>[];
    try {
      final decoded = jsonDecode(raw) as List<dynamic>;
      return decoded.map((e) => (e as num).toInt()).toList();
    } catch (_) {
      return <int>[];
    }
  }

  @override
  Future<void> setRecentFortuneIds(List<int> ids) async {
    await _storage.write(key: _recentKey, value: jsonEncode(ids));
  }
}

/// Schedules weekly (~5-9 days) daytime (10:00-19:00 local) Lotus Fortune reminders
/// without repeating recent fortunes.
class LotusFortuneScheduler {
  LotusFortuneScheduler({
    LotusFortuneStore? store,
    Random? random,
    DateTime Function()? now,
    this.onDeliver,
    this.onSchedule,
    this.onCancelScheduled,
  })  : _store = store ?? SecureLotusFortuneStore(),
        _random = random ?? Random.secure(),
        _now = now ?? DateTime.now;

  final LotusFortuneStore _store;
  final Random _random;
  final DateTime Function() _now;
  final Future<void> Function(LotusFortune fortune)? onDeliver;
  final Future<void> Function(DateTime scheduledAt, LotusFortune preview)?
      onSchedule;
  final Future<void> Function()? onCancelScheduled;

  /// Picks a random local timestamp 5 to 9 days after [from], clamped to
  /// daytime local hours (10:00–19:00, never buzzing at night).
  DateTime computeNextFortuneTime(DateTime from) {
    final local = from.toLocal();
    final minSeconds = minFortuneDelayDays * 24 * 3600;
    final maxSeconds = maxFortuneDelayDays * 24 * 3600;
    final offsetSeconds =
        minSeconds + _random.nextInt(maxSeconds - minSeconds + 1);
    final candidate = local.add(Duration(seconds: offsetSeconds));
    return clampToDaytimeLocal(candidate);
  }

  /// Clamps a local [DateTime] into [10:00, 19:00] local time.
  /// - Before 10:00 -> 10:00 plus a random 0..59 minute offset on the same day.
  /// - After 19:00 -> 10:00 plus a random 0..59 minute offset on the next day
  ///   (or 18:00–18:59 on the same day if bumping would exceed day 9).
  DateTime clampToDaytimeLocal(DateTime candidate) {
    final local = candidate.toLocal();
    if (local.hour >= fortuneEarliestHour && local.hour < fortuneLatestHour) {
      return local;
    }
    if (local.hour == fortuneLatestHour &&
        local.minute == 0 &&
        local.second == 0) {
      return local;
    }
    final minuteOffset = _random.nextInt(60);
    if (local.hour < fortuneEarliestHour) {
      return DateTime(
        local.year,
        local.month,
        local.day,
        fortuneEarliestHour,
        minuteOffset,
      );
    }
    // Evening (> 19:00): pull back into [18:00, 18:59] same day to keep within 5-9 day window.
    return DateTime(
      local.year,
      local.month,
      local.day,
      fortuneLatestHour - 1,
      minuteOffset,
    );
  }

  /// Selects a fortune uniformly from fortunes not in [recentIds].
  LotusFortune selectFortune(List<int> recentIds) {
    final recentSet = recentIds.toSet();
    final eligible = lotusFortunes
        .where((f) => !recentSet.contains(f.id))
        .toList(growable: false);
    final pool = eligible.isNotEmpty ? eligible : lotusFortunes;
    return pool[_random.nextInt(pool.length)];
  }

  /// Checks whether a weekly fortune is due, delivers it via [onDeliver],
  /// and persists the next daytime schedule. Returns the delivered fortune if due.
  Future<LotusFortune?> checkAndSchedule() async {
    final enabled = await _store.getFortunesEnabled();
    if (!enabled) {
      await _store.setNextFortuneAt(null);
      await onCancelScheduled?.call();
      return null;
    }

    final current = _now();
    final nextAt = await _store.getNextFortuneAt();
    if (nextAt == null) {
      final scheduled = computeNextFortuneTime(current);
      await _store.setNextFortuneAt(scheduled);
      final recent = await _store.getRecentFortuneIds();
      await onSchedule?.call(scheduled, selectFortune(recent));
      return null;
    }

    if (current.isBefore(nextAt)) {
      return null;
    }

    final recent = await _store.getRecentFortuneIds();
    final fortune = selectFortune(recent);
    final updatedRecent = <int>[...recent, fortune.id];
    if (updatedRecent.length > _recentHistoryLimit) {
      updatedRecent.removeRange(0, updatedRecent.length - _recentHistoryLimit);
    }
    await _store.setRecentFortuneIds(updatedRecent);

    final nextScheduled = computeNextFortuneTime(current);
    await _store.setNextFortuneAt(nextScheduled);
    await onDeliver?.call(fortune);
    await onSchedule?.call(nextScheduled, selectFortune(updatedRecent));
    return fortune;
  }

  /// Enables or disables Weekly Lotus Fortunes. Disabling clears the schedule
  /// and invokes [onCancelScheduled].
  Future<void> setEnabled(bool enabled) async {
    await _store.setFortunesEnabled(enabled);
    if (!enabled) {
      await _store.setNextFortuneAt(null);
      await onCancelScheduled?.call();
      return;
    }
    final existing = await _store.getNextFortuneAt();
    if (existing == null) {
      final scheduled = computeNextFortuneTime(_now());
      await _store.setNextFortuneAt(scheduled);
      final recent = await _store.getRecentFortuneIds();
      await onSchedule?.call(scheduled, selectFortune(recent));
    }
  }
}
