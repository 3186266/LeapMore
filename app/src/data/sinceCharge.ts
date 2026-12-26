import type { Charge, Trip } from './ha/measurements.ts';

/** 单段行程里程：优先 distanceKm，缺失时用起止总里程差兜底。 */
export function tripKm(trip: Trip): number | null {
  const distance = trip.distanceKm;
  if (typeof distance === 'number' && Number.isFinite(distance) && distance >= 0) return distance;
  const start = trip.startOdometerKm, end = trip.endOdometerKm;
  if (typeof start === 'number' && typeof end === 'number' && Number.isFinite(start) && Number.isFinite(end) && end >= start) return end - start;
  return null;
}

/** 最近一次充电结束后累计行驶的里程；没有充电记录时返回 null。 */
export function tripDistanceSinceCharge(trips: Trip[], charges: Charge[]): number | null {
  let latest: Charge | undefined;
  for (const charge of charges) if (!latest || charge.startedAt > latest.startedAt) latest = charge;
  if (!latest) return null;
  const since = latest.endedAt ?? latest.startedAt;
  const after = trips.filter(trip => trip.startedAt >= since);
  let sum = 0, known = 0;
  for (const trip of after) {
    const km = tripKm(trip);
    if (km !== null) { sum += km; known++; }
  }
  return known ? sum : after.length ? null : 0;
}

/**
 * 没有充电记录时的兜底：按相邻行程的 SOC 跃升推断最近一次补电。
 * 某段行程开始 SOC 比上一段结束 SOC 高 minRise 个百分点以上，说明两段之间充过电；
 * 返回从该段起累计行驶的里程（后续行程里程之和）。判断不到补电时返回 null。
 */
export function tripDistanceSinceInferredCharge(trips: Trip[], minRise = 3): number | null {
  const rows = trips.filter(trip => trip.startedAt > 0).slice().sort((a, b) => a.startedAt - b.startedAt);
  let chargedAt = -1;
  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1].socEnd, after = rows[i].socStart;
    if (before === null || before === undefined || after === null || after === undefined) continue;
    if (after - before >= minRise) chargedAt = i;
  }
  if (chargedAt < 0) return null;
  let sum = 0, known = 0;
  for (const trip of rows.slice(chargedAt)) {
    const km = tripKm(trip);
    if (km !== null) { sum += km; known++; }
  }
  return known ? sum : null;
}
