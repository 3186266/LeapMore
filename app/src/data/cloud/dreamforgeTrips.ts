/**
 * 小零助手行程 / 快照 → LeapMore 领域模型适配。
 *
 * 参考系说明：第三方接口的 `coordinateSystem` 上报 'gcj02' / 'wgs84'，与内部 Point.coordinate 同名，
 * 但历史数据里也出现过空值，因此未知时降级为 'unknown'（地图仍显示坐标点，不做偏移换算）。
 */
import type { Point, TrackSample, Trip } from '../ha/measurements';
import type { TripSummary } from '../types';
import { numberOf } from '../ha/measurements';
import type { DreamforgeSnapshot, DreamforgeTrip, DreamforgeTripPoint } from './DoubleRainbow';

const coordinate = (value: string | null | undefined): Point['coordinate'] => {
  const text = String(value ?? '').trim().toLowerCase();
  return text === 'gcj02' || text === 'gcj-02' ? 'gcj02' : text === 'wgs84' || text === 'wgs-84' ? 'wgs84' : 'unknown';
};
const validLat = (value: number | null) => value !== null && Number.isFinite(value) && Math.abs(value) <= 90 && value !== 0;
const validLon = (value: number | null) => value !== null && Number.isFinite(value) && Math.abs(value) <= 180 && value !== 0;

export function pointOf(lat: number | null, lon: number | null, at: number, system: string | null): Point | null {
  if (!validLat(lat) || !validLon(lon) || !at) return null;
  return { at, lat: lat as number, lon: lon as number, coordinate: coordinate(system) };
}

/** 快照 → 精确位置点。 */
export function snapshotPoint(snapshot: DreamforgeSnapshot): Point | null {
  return pointOf(snapshot.lat, snapshot.lon, snapshot.at, 'gcj02');
}

/** 轨迹点 → Point 数组（按时间升序，保留断点标记）。 */
export function routeOf(points: DreamforgeTripPoint[]): Point[] {
  return points
    .filter(point => point.at > 0 && validLat(point.lat) && validLon(point.lon))
    .sort((a, b) => a.at - b.at)
    .map(point => ({
      at: point.at,
      lat: point.lat as number,
      lon: point.lon as number,
      coordinate: 'gcj02' as const,
      ...(point.breakBefore ? { gapBefore: true } : {}),
    }));
}

/** 列表接口不返回轨迹点，但每段行程摘要自带起点/终点坐标。 */
export function endpointsOf(trip: DreamforgeTrip): { start: Point | null; end: Point | null } {
  const raw = coordinate(trip.coordinateSystem);
  // 与 routeOf 一致：历史数据可能缺少坐标系字段，按车端上报的 gcj02 处理。
  const system = raw === 'unknown' ? 'gcj02' : raw;
  const start = pointOf(trip.startLat, trip.startLon, trip.startedAt, system);
  const endAt = trip.endedAt ?? (trip.durationMin ? trip.startedAt + trip.durationMin * 60_000 : trip.startedAt);
  const end = pointOf(trip.endLat, trip.endLon, endAt, system);
  return { start, end };
}

export function speedsOf(points: DreamforgeTripPoint[]) {
  return points
    .filter(point => point.at > 0 && point.speedKmh !== null)
    .sort((a, b) => a.at - b.at)
    .map(point => ({ at: point.at, value: point.speedKmh as number }));
}

export function socSamplesOf(points: DreamforgeTripPoint[]) {
  return points
    .filter(point => point.at > 0 && point.soc !== null)
    .sort((a, b) => a.at - b.at)
    .map(point => ({ at: point.at, value: point.soc as number }));
}

/** 轨迹点 → 详情页 Timeline 需要的采样（速度 + 位置 + 电量）。 */
export function trackReadingsOf(points: DreamforgeTripPoint[]): TrackSample[] {
  return points
    .filter(point => point.at > 0 && validLat(point.lat) && validLon(point.lon))
    .sort((a, b) => a.at - b.at)
    .map(point => ({
      at: point.at,
      value: point.speedKmh,
      soc: point.soc,
      position: {
        at: point.at,
        lat: point.lat as number,
        lon: point.lon as number,
        coordinate: 'gcj02' as const,
        ...(point.breakBefore ? { gapBefore: true } : {}),
      },
    }));
}

/**
 * 合并第三方行程与本地采样行程。
 * 第三方行程来自车端上报，完整且自带轨迹，因此重叠时以它为准，避免同一次驾驶出现两条记录。
 */
export function mergeDreamforgeTrips(primary: Trip[], local: Trip[]): Trip[] {
  if (!primary.length) return local;
  const windows = primary.map(trip => {
    const end = trip.endedAt ?? trip.startedAt + (trip.durationMin ?? 0) * 60_000;
    return [trip.startedAt, end] as const;
  });
  const kept = local.filter(trip => {
    const start = trip.startedAt;
    const end = trip.endedAt ?? start + (trip.durationMin ?? 0) * 60_000;
    const span = Math.max(1, end - start);
    return !windows.some(([from, to]) => {
      const overlap = Math.min(end, to) - Math.max(start, from);
      return overlap > span * 0.5 || Math.abs(start - from) <= 5 * 60_000;
    });
  });
  return [...primary, ...kept].sort((a, b) => b.startedAt - a.startedAt);
}

/** 里程 / 时长派生指标。 */
function derived(trip: DreamforgeTrip, points: DreamforgeTripPoint[]) {
  const distanceKm = trip.distanceKm ?? (() => {
    const route = routeOf(points);
    if (route.length < 2) return null;
    let total = 0;
    for (let i = 1; i < route.length; i += 1) {
      const a = route[i - 1]!;
      const b = route[i]!;
      if (b.gapBefore) continue;
      total += kmBetween(a, b);
    }
    return total || null;
  })();
  const rawDuration = trip.durationMin ?? (points.length
    ? (Math.max(...points.map(p => p.at)) - Math.min(...points.map(p => p.at))) / 60_000 : null);
  // 车端偶发「起止同一分钟」的分段记录，0 分钟在列表上像坏数据，有里程时按 1 分钟展示。
  const durationMin = rawDuration !== null && rawDuration < 1 && (distanceKm ?? 0) > 0 ? 1 : rawDuration;
  const maxSpeed = trip.maxSpeedKmh ?? (points.length
    ? points.reduce<number | null>((max, p) => p.speedKmh !== null && (max === null || p.speedKmh > max) ? p.speedKmh : max, null)
    : null);
  return { distanceKm, durationMin, maxSpeed };
}

function kmBetween(a: Point, b: Point) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 列表页用的 TripSummary。 */
export function summaryOf(trip: DreamforgeTrip, points: DreamforgeTripPoint[] = []): TripSummary & { approxDistance?: boolean } {
  const { distanceKm, durationMin, maxSpeed } = derived(trip, points);
  const fallbackDistance = trip.distanceKm !== null;
  const efficiency = distanceKm && trip.consumedKwh !== null && distanceKm > 0.1
    ? trip.consumedKwh / distanceKm * 100 : null;
  return {
    id: 'df-' + trip.id,
    startedAt: trip.startedAt,
    endedAt: trip.status === 'active' ? null : trip.endedAt,
    distanceKm,
    durationMin,
    energyKwh: trip.consumedKwh ?? trip.energyKwh,
    efficiency,
    avgSpeedKmh: distanceKm && durationMin && durationMin > 0 ? distanceKm / (durationMin / 60) : null,
    pointCount: trip.pointsCount,
    source: 'live',
    complete: trip.status !== 'active',
    ...(fallbackDistance ? {} : { approxDistance: true }),
  };
}

/** 详情页用的完整 Trip（轨迹 + 采样）。 */
export function tripOf(trip: DreamforgeTrip, points: DreamforgeTripPoint[]): Trip {
  const route = routeOf(points);
  const summary = summaryOf(trip, points);
  const withRoute = route.length > 1
    ? { ...summary, distanceKm: summary.distanceKm ?? null }
    : summary;
  const endpoints = endpointsOf(trip);
  return {
    ...withRoute,
    route,
    startPoint: route[0] ?? endpoints.start,
    endPoint: route[route.length - 1] ?? endpoints.end,
    speeds: speedsOf(points),
    gap: route.some(point => point.gapBefore),
    socStart: trip.startSoc,
    socEnd: trip.endSoc,
    socSamples: socSamplesOf(points),
    rangeStartKm: trip.startRangeKm,
    rangeEndKm: trip.endRangeKm,
    rangeComparable: trip.startRangeKm !== null && trip.endRangeKm !== null,
    startOdometerKm: trip.startOdometerKm,
    endOdometerKm: null,
    lastSampleAt: route.length ? route[route.length - 1]!.at : trip.startedAt,
  };
}

/** 从快照里提取 SOC / 续航等补充数值（用于位置页角标）。 */
export function snapshotHighlights(snapshot: DreamforgeSnapshot) {
  const soc = numberOf(snapshot.soc);
  const range = numberOf(snapshot.rangeKm);
  return {
    soc: soc !== null && soc >= 0 && soc <= 100 ? soc : null,
    rangeKm: range,
    address: snapshot.address ?? '',
    speedKmh: snapshot.speedKmh,
    insideTempC: snapshot.insideTempC,
    outsideTempC: snapshot.outsideTempC,
    odometerKm: snapshot.odometerKm,
  };
}
