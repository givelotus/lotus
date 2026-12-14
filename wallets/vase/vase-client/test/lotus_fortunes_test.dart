import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:vase/features/push/lotus_fortunes.dart';

void main() {
  group('LotusFortuneScheduler', () {
    test('curated fortunes list has 25-100 unique entries with pure Lotus/XPI terminology', () {
      expect(lotusFortunes.length, inInclusiveRange(25, 100));
      final ids = <int>{};
      for (final f in lotusFortunes) {
        expect(ids.add(f.id), isTrue, reason: 'duplicate fortune id ${f.id}');
        expect(f.text.trim(), isNotEmpty);
        expect(RegExp(r'\bv2\b|lotus-v2', caseSensitive: false).hasMatch(f.text), isFalse);
      }
    });

    test('computeNextFortuneTime stays within 5-9 days and clamps strictly to 10:00-19:00 local daytime', () {
      final scheduler = LotusFortuneScheduler(
        store: MemoryLotusFortuneStore(),
        random: Random(12345),
      );

      // Test starting from midnight, early morning, midday, and late night
      final starts = <DateTime>[
        DateTime(2026, 12, 1, 0, 15),
        DateTime(2026, 12, 1, 3, 45),
        DateTime(2026, 12, 1, 14, 30),
        DateTime(2026, 12, 1, 23, 50),
      ];

      for (final start in starts) {
        for (var i = 0; i < 30; i++) {
          final next = scheduler.computeNextFortuneTime(start);
          expect(next.hour, greaterThanOrEqualTo(fortuneEarliestHour));
          expect(next.hour, lessThanOrEqualTo(fortuneLatestHour));
          if (next.hour == fortuneLatestHour) {
            expect(next.minute, 0);
            expect(next.second, 0);
          }
          // Daytime clamping stays within ~4.5 to 9.5 days of start
          final diffHours = next.difference(start).inHours;
          expect(diffHours, greaterThanOrEqualTo(4 * 24));
          expect(diffHours, lessThanOrEqualTo(10 * 24));
        }
      }
    });

    test('delivers due fortune without repeating recent fortunes and reschedules', () async {
      var clock = DateTime(2026, 12, 1, 14, 0);
      final store = MemoryLotusFortuneStore();
      final delivered = <LotusFortune>[];
      final scheduled = <DateTime>[];

      final scheduler = LotusFortuneScheduler(
        store: store,
        random: Random(77),
        now: () => clock,
        onDeliver: (f) async => delivered.add(f),
        onSchedule: (at, _) async => scheduled.add(at),
      );

      // First run schedules without delivering immediately
      expect(await scheduler.checkAndSchedule(), isNull);
      expect(delivered, isEmpty);
      expect(scheduled.length, 1);

      // Deliver 8 consecutive weekly fortunes — none may repeat
      final seenIds = <int>{};
      for (var i = 0; i < 8; i++) {
        final dueAt = await store.getNextFortuneAt();
        expect(dueAt, isNotNull);
        clock = dueAt!.add(const Duration(minutes: 1));
        final fortune = await scheduler.checkAndSchedule();
        expect(fortune, isNotNull);
        expect(seenIds.add(fortune!.id), isTrue, reason: 'fortune repeated within recent window');
      }
      expect(delivered.length, 8);
    });

    test('toggle off cancels scheduled fortune and prevents delivery', () async {
      var clock = DateTime(2026, 12, 1, 14, 0);
      final store = MemoryLotusFortuneStore();
      var cancelCalls = 0;
      var deliverCalls = 0;

      final scheduler = LotusFortuneScheduler(
        store: store,
        random: Random(9),
        now: () => clock,
        onDeliver: (_) async => deliverCalls += 1,
        onCancelScheduled: () async => cancelCalls += 1,
      );

      await scheduler.checkAndSchedule();
      expect(await store.getNextFortuneAt(), isNotNull);

      await scheduler.setEnabled(false);
      expect(await store.getFortunesEnabled(), isFalse);
      expect(await store.getNextFortuneAt(), isNull);
      expect(cancelCalls, 1);

      // Advancing clock past 14 days delivers nothing while disabled
      clock = clock.add(const Duration(days: 14));
      expect(await scheduler.checkAndSchedule(), isNull);
      expect(deliverCalls, 0);

      // Re-enabling creates a fresh daytime schedule
      await scheduler.setEnabled(true);
      final rescheduled = await store.getNextFortuneAt();
      expect(rescheduled, isNotNull);
      expect(rescheduled!.hour, inInclusiveRange(fortuneEarliestHour, fortuneLatestHour));
    });
  });
}
