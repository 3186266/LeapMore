import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTripMerges, mergeTwoTrips, mergedTripId } from '../src/data/tripMerge.ts';
import type { Trip } from '../src/data/ha/measurements.ts';

function trip(id: string, startedAt: number, endedAt: number, distanceKm: number): Trip {
  return { id, startedAt, endedAt, distanceKm, durationMin: Math.round((endedAt - startedAt) / 60_000),
    energyKwh: distanceKm / 10, efficiency: 10, avgSpeedKmh: null, pointCount: 2, source: 'live', complete: true,
    route: [{ at: startedAt, lat: 23, lon: 112, coordinate: 'gcj02' }, { at: endedAt, lat: 23.1, lon: 112.1, coordinate: 'gcj02' }],
    speeds: [], gap: false, socStart: 70, socEnd: 60, rangeStartKm: 300, rangeEndKm: 280, rangeComparable: true };
}

test('merging two trips adds distance, duration and energy and keeps the outer endpoints', () => {
  const a = trip('a', 1_000_000, 1_600_000, 7);
  const b = trip('b', 1_900_000, 2_500_000, 5);
  const id = mergedTripId('a', 'b');
  assert.equal(id, mergedTripId('b', 'a'));
  const merged = mergeTwoTrips(b, a, id, 9);
  assert.equal(merged.id, id);
  assert.equal(merged.startedAt, a.startedAt);
  assert.equal(merged.endedAt, b.endedAt);
  assert.equal(merged.distanceKm, 12);
  assert.equal(merged.durationMin, 20);
  assert.ok(Math.abs((merged.energyKwh ?? 0) - 1.2) < 1e-9);
  assert.equal(merged.route.length, 4);
  assert.deepEqual(merged.mergedFrom, ['a', 'b']);
  assert.equal(merged.socStart, 70);
  assert.equal(merged.socEnd, 60);
});

test('applyTripMerges replaces both originals and keeps unrelated trips', () => {
  const rows = [trip('a', 1_000_000, 1_600_000, 7), trip('b', 1_900_000, 2_500_000, 5), trip('c', 3_000_000, 3_600_000, 3)];
  const out = applyTripMerges(rows, [{ id: mergedTripId('a', 'b'), ids: ['a', 'b'], at: 9 }]);
  assert.equal(out.length, 2);
  assert.ok(out.some(row => row.id === 'c'));
  assert.ok(out.some(row => row.id === mergedTripId('a', 'b')));
  assert.ok(!out.some(row => row.id === 'a' || row.id === 'b'));
});

test('applyTripMerges ignores merges whose source trips are missing', () => {
  const rows = [trip('a', 1_000_000, 1_600_000, 7)];
  assert.deepEqual(applyTripMerges(rows, [{ id: mergedTripId('a', 'x'), ids: ['a', 'x'], at: 9 }]), rows);
});
