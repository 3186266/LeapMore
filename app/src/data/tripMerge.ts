/**
 * 行程合并：把用户选中的两段行程在本机合并成一条展示记录。
 *
 * 只做本地聚合，不改动云端 / HA 原始记录；撤销合并即恢复两条原始行程。
 * 合并后的行程以 `merge:` 开头的 id 存在于列表与详情中，再次与其他行程合并时 id 可串联。
 */
import type { Trip } from './ha/measurements.ts';

export type TripMerge = { id: string; ids: [string, string]; at: number };

/** 合并记录的稳定 id，与两段原始行程的顺序无关。 */
export function mergedTripId(a: string, b: string): string {
  return 'merge:' + (a <= b ? a + '|' + b : b + '|' + a);
}

const sumOf = (a: number | null | undefined, b: number | null | undefined) =>
  a == null || b == null ? null : a + b;

/** 把两段行程合成为一条 Trip：起终点取时间先后，里程/耗时/电量累加。 */
export function mergeTwoTrips(first: Trip, second: Trip, id: string, at: number): Trip {
  const [a, b] = first.startedAt <= second.startedAt ? [first, second] : [second, first];
  const route = [...a.route, ...b.route]
    .sort((p, q) => p.at - q.at)
    .filter((point, index, list) => index === 0 || point.at !== list[index - 1].at);
  const speeds = [...a.speeds, ...b.speeds].sort((p, q) => p.at - q.at);
  const distanceKm = sumOf(a.distanceKm, b.distanceKm);
  const energyKwh = sumOf(a.energyKwh, b.energyKwh);
  const endedAt = a.endedAt == null || b.endedAt == null
    ? (b.endedAt ?? a.endedAt ?? null)
    : Math.max(a.endedAt, b.endedAt);
  const durationMin = a.durationMin != null && b.durationMin != null
    ? Math.round(a.durationMin + b.durationMin)
    : endedAt != null ? Math.round((endedAt - a.startedAt) / 60_000) : null;
  const efficiency = energyKwh != null && distanceKm != null && distanceKm > 0
    ? energyKwh / distanceKm * 100 : null;
  const rangeComparable = a.rangeComparable !== false && b.rangeComparable !== false &&
    a.rangeStartKm != null && b.rangeEndKm != null;
  return {
    ...a,
    id,
    startedAt: a.startedAt,
    endedAt,
    distanceKm,
    durationMin,
    energyKwh,
    efficiency,
    avgSpeedKmh: durationMin && durationMin > 0 && distanceKm != null ? distanceKm / (durationMin / 60) : null,
    pointCount: a.pointCount != null && b.pointCount != null ? a.pointCount + b.pointCount : a.pointCount ?? b.pointCount,
    complete: a.complete && b.complete,
    socStart: a.socStart ?? null,
    socEnd: b.socEnd ?? a.socEnd ?? null,
    rangeStartKm: a.rangeStartKm ?? null,
    rangeEndKm: b.rangeEndKm ?? a.rangeEndKm ?? null,
    rangeComparable,
    route,
    speeds,
    gap: a.gap || b.gap,
    socSamples: [...(a.socSamples ?? []), ...(b.socSamples ?? [])],
    batteryTemperatures: [...(a.batteryTemperatures ?? []), ...(b.batteryTemperatures ?? [])],
    startOdometerKm: a.startOdometerKm ?? null,
    endOdometerKm: b.endOdometerKm ?? a.endOdometerKm ?? null,
    formerIds: [...(a.formerIds ?? []), ...(b.formerIds ?? [])],
    startPoint: a.startPoint ?? a.route[0] ?? null,
    endPoint: b.endPoint ?? b.route.at(-1) ?? null,
    mergedFrom: [a.id, b.id],
    mergedAt: at,
  };
}

/** 把本机合并记录应用到行程列表：原始两条被替换为合并后的一条（支持链式合并）。 */
export function applyTripMerges(trips: Trip[], merges: TripMerge[]): Trip[] {
  if (!merges.length) return trips;
  const byId = new Map(trips.map(trip => [trip.id, trip]));
  const consumed = new Set<string>();
  const added: Trip[] = [];
  for (const merge of merges) {
    if (merge.ids.some(id => consumed.has(id))) continue;
    const a = byId.get(merge.ids[0]);
    const b = byId.get(merge.ids[1]);
    if (!a || !b) continue;
    consumed.add(a.id);
    consumed.add(b.id);
    const merged = mergeTwoTrips(a, b, merge.id, merge.at);
    byId.set(merged.id, merged);
    added.push(merged);
  }
  if (!added.length && !consumed.size) return trips;
  return [...trips.filter(trip => !consumed.has(trip.id)), ...added];
}
