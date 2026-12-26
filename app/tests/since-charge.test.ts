import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tripDistanceSinceCharge, tripDistanceSinceInferredCharge } from '../src/data/sinceCharge.ts';
import type { Charge, Trip } from '../src/data/ha/measurements.ts';

function trip(id: string, startedAt: number, extra: Partial<Trip> = {}): Trip {
  return { id, startedAt, endedAt: startedAt + 60_000, distanceKm: null, durationMin: 1, energyKwh: null, efficiency: null,
    avgSpeedKmh: null, pointCount: null, source: 'live', complete: true, route: [], speeds: [], gap: false, ...extra };
}
function charge(id: string, startedAt: number, endedAt: number | null): Charge {
  return { id, startedAt, endedAt, type: 'ac', kwh: null, gridKwh: null, socStart: null, socEnd: null, cost: null, partial: false, source: 'live', powers: [] };
}

test('有充电记录时累计充电结束后的行程里程（行程里程缺失用总里程差兜底）', () => {
  const trips = [
    trip('a', 50, { distanceKm: 100 }),
    trip('b', 600, { distanceKm: 12.5 }),
    trip('c', 900, { startOdometerKm: 1000, endOdometerKm: 1010 }),
  ];
  assert.equal(tripDistanceSinceCharge(trips, [charge('x', 100, 500)]), 22.5);
  assert.equal(tripDistanceSinceCharge(trips, [charge('x', 100, 500), charge('y', 200, 700)]), 10);
  assert.equal(tripDistanceSinceCharge(trips, [charge('x', 100, 9000)]), 0);
  assert.equal(tripDistanceSinceCharge(trips, []), null);
});

test('没有充电记录时按行程 SOC 跃升推断最近一次充电后的里程', () => {
  const trips = [
    trip('a', 1000, { distanceKm: 5, socStart: 80, socEnd: 73 }),
    trip('b', 2000, { distanceKm: 10, socStart: 70, socEnd: 62 }),
    trip('c', 3000, { distanceKm: 8, socStart: 90, socEnd: 85 }),
    trip('d', 4000, { distanceKm: 7, socStart: 85, socEnd: 80 }),
  ];
  assert.equal(tripDistanceSinceInferredCharge(trips), 15);
  assert.equal(tripDistanceSinceInferredCharge([trips[0], trips[1]]), null);
  assert.equal(tripDistanceSinceInferredCharge([trip('x', 1000, { distanceKm: 5 })]), null);
  assert.equal(tripDistanceSinceInferredCharge([trip('y', 1000, { distanceKm: 5, socStart: 60, socEnd: 50 }), trip('z', 2000, { distanceKm: 6, socStart: 51, socEnd: 45 })]), null);
});

test('推断充电时忽略无效行程并把行程里程缺失回退到总里程差', () => {
  const trips = [
    trip('a', 1000, { distanceKm: 5, socStart: 80, socEnd: 60 }),
    trip('b', 2000, { distanceKm: 0, socStart: 75, socEnd: 70 }),
    trip('c', 3000, { startOdometerKm: 2000, endOdometerKm: 2013, socStart: 85, socEnd: 78 }),
    trip('d', 0, { distanceKm: 99, socStart: 99, socEnd: 10 }),
  ];
  assert.equal(tripDistanceSinceInferredCharge(trips), 13);
});
