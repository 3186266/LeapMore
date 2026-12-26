/**
 * 自建轨迹服务（lpauto-tracker）行程 / 轨迹点 / 实时车况 → LeapMore 领域模型适配。
 *
 * 服务端字段（snake_case，时间戳毫秒，坐标 GCJ02）：
 *   trips: id, vin, status(active|completed), start_time_ms, end_time_ms, start_lat/lon, end_lat/lon,
 *          start_mileage, end_mileage, distance_km, start_soc, end_soc, start_location, end_location,
 *          driver_ec_kwh, ac_ec_kwh, other_ec_kwh, max_speed_kmh, point_count
 *   track_points: trip_id, ts_ms, lat, lon, speed_kmh, soc, mileage_km, gear, coord_system, ...
 *   live_vehicle: ts_ms, lat, lon, coord_system, location_name, soc, remaining_range_km, speed_kmh, ...
 */
import type { MetricSample, Point, TrackSample, Trip } from '../ha/measurements';
import type { TripSummary } from '../types';

const validLat = (value: number | null): value is number => value !== null && Number.isFinite(value) && Math.abs(value) <= 90 && value !== 0;
const validLon = (value: number | null): value is number => value !== null && Number.isFinite(value) && Math.abs(value) <= 180 && value !== 0;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s && s !== 'null' ? s : null;
}
function num(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}
function bool(value: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on', 'open'].includes(s)) return true;
  if (['false', '0', 'no', 'off', 'closed'].includes(s)) return false;
  return null;
}
function ms(value: unknown): number | null {
  const n = num(value);
  if (n === null || n <= 0) return null;
  return Math.trunc(n < 10_000_000_000 ? n * 1000 : n);
}
function coordinateOf(value: string | null | undefined): Point['coordinate'] {
  const textValue = String(value ?? '').trim().toLowerCase();
  return textValue === 'gcj02' || textValue === 'gcj-02' ? 'gcj02'
    : textValue === 'wgs84' || textValue === 'wgs-84' ? 'wgs84' : 'unknown';
}

export interface TrackerTrip {
  id: number;
  vin: string;
  status: string;
  startedAt: number;
  /** 进行中的行程为 null（与领域模型一致）。 */
  endedAt: number | null;
  /** 服务端记录的最后时间（进行中行程也会持续更新），用于计算时长。 */
  endTimeMs: number;
  distanceKm: number | null;
  startSoc: number | null;
  endSoc: number | null;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
  startLocation: string | null;
  endLocation: string | null;
  maxSpeedKmh: number | null;
  pointCount: number | null;
  startOdometerKm: number | null;
  endOdometerKm: number | null;
  energyKwh: number | null;
  raw: Record<string, unknown>;
}

export interface TrackerPoint {
  at: number;
  lat: number | null;
  lon: number | null;
  speedKmh: number | null;
  soc: number | null;
  mileageKm: number | null;
  gear: string | null;
  coordinateSystem: string;
  voltageV: number | null;
  currentA: number | null;
  batteryTempC: number | null;
  interiorTempC: number | null;
  fuelSoc: number | null;
}

export interface TrackerLive {
  at: number;
  receivedAt: number;
  lat: number | null;
  lon: number | null;
  address: string;
  coordinateSystem: string;
  soc: number | null;
  rangeKm: number | null;
  speedKmh: number | null;
  gear: string | null;
  odometerKm: number | null;
  chargingPowerKw: number | null;
  charging: boolean | null;
  locked: boolean | null;
  insideTempC: number | null;
  driving: boolean | null;
  raw: Record<string, unknown>;
}

/** 原始 trip 行 → TrackerTrip（无效行返回 null）。 */
export function parseTrackerTrip(value: unknown): TrackerTrip | null {
  const raw = record(value);
  const id = num(raw.id);
  const startedAt = ms(raw.start_time_ms);
  if (!id || id <= 0 || !startedAt) return null;
  const status = text(raw.status) ?? 'completed';
  const active = status === 'active';
  const endTimeMs = ms(raw.end_time_ms) ?? startedAt;
  const distance = num(raw.distance_km);
  const partEcs = [num(raw.driver_ec_kwh), num(raw.ac_ec_kwh), num(raw.other_ec_kwh)].filter((n): n is number => n !== null);
  const pointCount = num(raw.point_count);
  return {
    id,
    vin: text(raw.vin) ?? '',
    status,
    startedAt,
    endedAt: active ? null : (endTimeMs > startedAt ? endTimeMs : null),
    endTimeMs,
    distanceKm: distance !== null && distance > 0 ? distance : null,
    startSoc: num(raw.start_soc),
    endSoc: num(raw.end_soc),
    startLat: num(raw.start_lat),
    startLon: num(raw.start_lon),
    endLat: num(raw.end_lat),
    endLon: num(raw.end_lon),
    startLocation: text(raw.start_location),
    endLocation: text(raw.end_location),
    maxSpeedKmh: num(raw.max_speed_kmh),
    pointCount: pointCount !== null && pointCount > 0 ? pointCount : null,
    startOdometerKm: num(raw.start_mileage),
    endOdometerKm: num(raw.end_mileage),
    energyKwh: partEcs.length && partEcs.some(part => part > 0) ? partEcs.reduce((sum, n) => sum + n, 0) : null,
    raw,
  };
}

/** 原始轨迹点行 → TrackerPoint（缺经纬度/时间的点丢弃）。 */
export function parseTrackerPoint(value: unknown): TrackerPoint | null {
  const raw = record(value);
  const at = ms(raw.ts_ms);
  const lat = num(raw.lat);
  const lon = num(raw.lon);
  if (!at || !validLat(lat) || !validLon(lon)) return null;
  return {
    at,
    lat,
    lon,
    speedKmh: num(raw.speed_kmh),
    soc: num(raw.soc),
    mileageKm: num(raw.mileage_km),
    gear: text(raw.gear),
    coordinateSystem: text(raw.coord_system) ?? 'GCJ02',
    voltageV: num(raw.voltage_v),
    currentA: num(raw.current_a),
    batteryTempC: num(raw.battery_temp_c),
    interiorTempC: num(raw.interior_temp_c),
    fuelSoc: num(raw.fuel_soc),
  };
}

/** 原始 live_vehicle 快照 → TrackerLive（含 location_name 地址与 GCJ02 坐标）。 */
export function parseTrackerLive(value: unknown): TrackerLive | null {
  const raw = record(value);
  if (!Object.keys(raw).length) return null;
  const at = ms(raw.ts_ms) ?? ms(raw.received_at_ms) ?? 0;
  const lat = num(raw.lat);
  const lon = num(raw.lon);
  if (!at && lat === null && num(raw.soc) === null) return null;
  const chargeRaw = raw.charge_state;
  const chargeText = typeof chargeRaw === 'string' ? chargeRaw.trim().toLowerCase() : '';
  const charging = typeof chargeRaw === 'number' ? chargeRaw > 0
    : ['charging', '1', 'true', 'on', 'charging_active'].includes(chargeText) ? true
    : ['idle', 'off', 'false', '0', 'none', 'unplugged', 'parked', 'completed', ''].includes(chargeText) ? false : null;
  return {
    at: at || Date.now(),
    receivedAt: ms(raw.received_at_ms) ?? at,
    lat: validLat(lat) ? lat : null,
    lon: validLon(lon) ? lon : null,
    address: text(raw.location_name) ?? '',
    coordinateSystem: text(raw.coord_system) ?? 'GCJ02',
    soc: num(raw.soc),
    rangeKm: num(raw.remaining_range_km) ?? num(raw.combined_range_km) ?? num(raw.fuel_range_km),
    speedKmh: num(raw.speed_kmh),
    gear: text(raw.gear),
    odometerKm: num(raw.mileage_km),
    chargingPowerKw: num(raw.charging_power_kw),
    charging,
    locked: typeof raw.locked === 'boolean' ? raw.locked : bool(raw.locked),
    insideTempC: num(raw.interior_temp_c),
    driving: bool(raw.is_driving),
    raw,
  };
}

export function pointOf(lat: number | null, lon: number | null, at: number, system: string | null): Point | null {
  if (!validLat(lat) || !validLon(lon) || !at) return null;
  const coordinate = coordinateOf(system);
  return { at, lat, lon, coordinate: coordinate === 'unknown' ? 'gcj02' : coordinate };
}

/** 实时车况 → 精确位置点（轨迹服务坐标为 GCJ02）。 */
export function snapshotPoint(live: TrackerLive | null | undefined): Point | null {
  if (!live) return null;
  return pointOf(live.lat, live.lon, live.at, live.coordinateSystem);
}

/** 轨迹点 → Point 数组（按时间升序）。 */
export function routeOf(points: TrackerPoint[]): Point[] {
  return points
    .filter(point => point.at > 0 && validLat(point.lat) && validLon(point.lon))
    .slice()
    .sort((a, b) => a.at - b.at)
    .map(point => ({
      at: point.at,
      lat: point.lat as number,
      lon: point.lon as number,
      coordinate: coordinateOf(point.coordinateSystem) === 'unknown' ? 'gcj02' as const : coordinateOf(point.coordinateSystem) as 'gcj02' | 'wgs84',
    }));
}

/** 起终点坐标（列表接口不返回轨迹点，但每段行程自带起点/终点经纬度）。 */
export function endpointsOf(trip: TrackerTrip): { start: Point | null; end: Point | null } {
  const start = pointOf(trip.startLat, trip.startLon, trip.startedAt, 'gcj02');
  const endAt = trip.endedAt ?? (trip.endTimeMs > trip.startedAt ? trip.endTimeMs : trip.startedAt);
  const end = pointOf(trip.endLat, trip.endLon, endAt, 'gcj02');
  return { start, end };
}

export function speedsOf(points: TrackerPoint[]) {
  return points
    .filter(point => point.at > 0 && point.speedKmh !== null)
    .slice()
    .sort((a, b) => a.at - b.at)
    .map(point => ({ at: point.at, value: point.speedKmh as number }));
}

export function socSamplesOf(points: TrackerPoint[]) {
  return points
    .filter(point => point.at > 0 && point.soc !== null)
    .slice()
    .sort((a, b) => a.at - b.at)
    .map(point => ({ at: point.at, value: point.soc as number }));
}

/** 轨迹点 → 详情页 Timeline 需要的采样（速度 + 位置 + 电量）。 */
export function trackReadingsOf(points: TrackerPoint[]): TrackSample[] {
  return points
    .filter(point => point.at > 0 && validLat(point.lat) && validLon(point.lon))
    .slice()
    .sort((a, b) => a.at - b.at)
    .map(point => ({
      at: point.at,
      value: point.speedKmh,
      soc: point.soc,
      position: {
        at: point.at,
        lat: point.lat as number,
        lon: point.lon as number,
        coordinate: coordinateOf(point.coordinateSystem) === 'wgs84' ? 'wgs84' as const : 'gcj02' as const,
      },
    }));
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

function routeDistance(points: TrackerPoint[]) {
  const route = routeOf(points);
  if (route.length < 2) return null;
  let total = 0;
  for (let i = 1; i < route.length; i += 1) total += kmBetween(route[i - 1]!, route[i]!);
  return total > 0 ? total : null;
}

/** 行程摘要（列表页用）。 */
export function trackerSummaryOf(trip: TrackerTrip, points: TrackerPoint[] = []): TripSummary {
  const distanceKm = trip.distanceKm ?? routeDistance(points);
  const end = trip.endedAt ?? (trip.endTimeMs > trip.startedAt ? trip.endTimeMs : null);
  const durationMin = end !== null ? Math.max(0, (end - trip.startedAt) / 60_000) : null;
  const maxSpeed = trip.maxSpeedKmh ?? (points.length
    ? points.reduce<number | null>((max, p) => p.speedKmh !== null && (max === null || p.speedKmh > max) ? p.speedKmh : max, null)
    : null);
  const energyKwh = trip.energyKwh;
  return {
    id: 'trk-' + trip.id,
    startedAt: trip.startedAt,
    endedAt: trip.endedAt,
    distanceKm,
    durationMin,
    energyKwh,
    efficiency: distanceKm !== null && distanceKm > 0.1 && energyKwh !== null ? energyKwh / distanceKm * 100 : null,
    avgSpeedKmh: distanceKm !== null && durationMin !== null && durationMin > 0.5 ? distanceKm / (durationMin / 60) : null,
    pointCount: trip.pointCount ?? (points.length || null),
    source: 'live',
    complete: trip.status !== 'active',
  };
}

/** 完整行程（详情页用，含轨迹与采样）。 */
/** 行程详情/卡片可用的补充数据（轨迹点、实时车况与电池设置）。 */
export interface TrackerEnrichOptions {
  points?: TrackerPoint[];
  live?: TrackerLive | null;
  capacityKwh?: number | null;
  rangePerSoc?: number | null;
}

/** 实时车况中「表显续航 / 电量」的换算比例（km 每 1% SOC），用于补算历史行程的表显续航。 */
export function rangePerSocOf(live: TrackerLive | null | undefined): number | null {
  if (!live) return null;
  const soc = live.soc;
  const range = live.rangeKm;
  if (soc === null || range === null || soc < 5 || range <= 0) return null;
  const ratio = range / soc;
  return ratio >= 0.3 && ratio <= 15 ? ratio : null;
}

/**
 * 轨迹点自带电池电压与电流，按 P = U × I 对相邻采样做梯形积分得到行程净耗电（kWh）。
 * 跳过超过 3 分钟的停车间隔（服务端驻车降频，避免把长时间待机电流算进行程）。
 */
export function trackerEnergyFromPoints(points: TrackerPoint[]): number | null {
  const valid = points
    .filter(point => point.at > 0 && point.voltageV !== null && point.currentA !== null
      && point.voltageV > 50 && point.voltageV < 1000)
    .slice()
    .sort((a, b) => a.at - b.at);
  if (valid.length < 2) return null;
  let wh = 0;
  let covered = 0;
  for (let i = 1; i < valid.length; i += 1) {
    const previous = valid[i - 1]!;
    const current = valid[i]!;
    const seconds = (current.at - previous.at) / 1000;
    if (seconds <= 0 || seconds > 180) continue;
    const p0 = (previous.voltageV as number) * (previous.currentA as number);
    const p1 = (current.voltageV as number) * (current.currentA as number);
    wh += (p0 + p1) / 2 * seconds / 3600;
    covered += seconds;
  }
  if (covered < 10) return null;
  const kwh = wh / 1000;
  return Number.isFinite(kwh) && kwh > 0 && kwh < 300 ? kwh : null;
}

/**
 * 为轨迹服务行程补全能耗与续航指标：
 * - 耗电优先取服务端分路能耗，其次轨迹点电压/电流积分，最后用起止 SOC 差 × 电池可用容量兜底；
 * - 起始/结束表显续航按实时车况标定的 km/% 比例由起止 SOC 推算。
 */
export function enrichTrackerTrip(trip: Trip, options: TrackerEnrichOptions = {}): Trip {
  if (trip.source !== 'live') return trip;
  const official = trip.energyKwh !== null && trip.energyKwh !== undefined && trip.energyKwh > 0 ? trip.energyKwh : null;
  let energy = official ?? trackerEnergyFromPoints(options.points ?? []);
  if (energy === null) {
    const drop = trip.socStart !== null && trip.socStart !== undefined && trip.socEnd !== null && trip.socEnd !== undefined
      ? trip.socStart - trip.socEnd : null;
    const capacity = options.capacityKwh;
    if (drop !== null && drop > 0 && capacity !== null && capacity !== undefined && capacity > 0) {
      energy = drop / 100 * capacity;
    }
  }
  const ratio = options.rangePerSoc ?? rangePerSocOf(options.live);
  let rangeStart = trip.rangeStartKm ?? null;
  let rangeEnd = trip.rangeEndKm ?? null;
  let rangeComparable = trip.rangeComparable;
  if ((rangeStart === null || rangeEnd === null) && ratio !== null) {
    if (rangeStart === null && trip.socStart !== null && trip.socStart !== undefined) rangeStart = trip.socStart * ratio;
    if (rangeEnd === null && trip.socEnd !== null && trip.socEnd !== undefined) rangeEnd = trip.socEnd * ratio;
    if (rangeStart !== null && rangeEnd !== null) rangeComparable = true;
  }
  const distance = trip.distanceKm;
  const efficiency = energy !== null && distance !== null && distance > 0.1 ? energy / distance * 100 : trip.efficiency;
  const batteryTemperatures = batteryTemperaturesOf(options.points ?? []);
  const hasBatteryTemperatures = batteryTemperatures.length > 0;
  if (energy === trip.energyKwh && rangeStart === trip.rangeStartKm && rangeEnd === trip.rangeEndKm
    && efficiency === trip.efficiency && (!hasBatteryTemperatures || trip.batteryTemperatures?.length)) return trip;
  return {
    ...trip, energyKwh: energy, efficiency, rangeStartKm: rangeStart, rangeEndKm: rangeEnd, rangeComparable,
    ...(hasBatteryTemperatures && !trip.batteryTemperatures?.length ? { batteryTemperatures } : {}),
  };
}

/** 轨迹点电池最低温采样（服务端上报了 battery_temp_c 时才有值）。 */
export function batteryTemperaturesOf(points: TrackerPoint[]): MetricSample[] {
  return points
    .filter(point => point.at > 0 && point.batteryTempC !== null)
    .slice()
    .sort((a, b) => a.at - b.at)
    .map(point => ({ at: point.at, value: point.batteryTempC }));
}

/** 轨迹点车内温度采样（battery_temp_c 缺失时的替代温度曲线，数据来自 interior_temp_c）。 */
export function cabinTemperaturesOf(points: TrackerPoint[]): MetricSample[] {
  return points
    .filter(point => point.at > 0 && point.interiorTempC !== null)
    .slice()
    .sort((a, b) => a.at - b.at)
    .map(point => ({ at: point.at, value: point.interiorTempC }));
}

/**
 * 轨迹服务行程的温度曲线：优先电池最低温；轨迹服务未回传电池温度时退回车内温度，
 * 避免时间轴温度轨道一直显示「暂无采样」。
 */
export function trackerTemperatureSeries(points: TrackerPoint[] | undefined): { samples: MetricSample[]; label: string } {
  const battery = batteryTemperaturesOf(points ?? []);
  if (battery.length) return { samples: battery, label: '电池最低温' };
  const cabin = cabinTemperaturesOf(points ?? []);
  if (cabin.length) return { samples: cabin, label: '车内温度' };
  return { samples: [], label: '电池最低温' };
}

export function trackerTripOf(trip: TrackerTrip, points: TrackerPoint[] = []): Trip {
  const route = routeOf(points);
  const summary = trackerSummaryOf(trip, points);
  const endpoints = endpointsOf(trip);
  const speeds = speedsOf(points);
  const maxSpeed = trip.maxSpeedKmh ?? (points.length
    ? points.reduce<number | null>((max, p) => p.speedKmh !== null && (max === null || p.speedKmh > max) ? p.speedKmh : max, null)
    : null);
  return {
    ...summary,
    route,
    startPoint: endpoints.start,
    endPoint: endpoints.end,
    speeds,
    gap: false,
    socStart: trip.startSoc,
    socEnd: trip.endSoc,
    socSamples: socSamplesOf(points),
    rangeStartKm: null,
    rangeEndKm: null,
    rangeComparable: false,
    startOdometerKm: trip.startOdometerKm,
    endOdometerKm: trip.endOdometerKm,
    lastSampleAt: route.length ? route[route.length - 1]!.at : (trip.endTimeMs > trip.startedAt ? trip.endTimeMs : trip.startedAt),
    ...(trip.startLocation ? { startAddress: trip.startLocation } : {}),
    ...(trip.endLocation ? { endAddress: trip.endLocation } : {}),
    ...(maxSpeed !== null ? { maxSpeedKmh: maxSpeed } : {}),
  };
}

/**
 * 合并轨迹服务行程与本地采样行程。
 * 轨迹服务行程来自车端上报，完整且自带轨迹，因此重叠时以它为准，避免同一次驾驶出现两条记录。
 */
export function mergeTrackerTrips(primary: Trip[], local: Trip[]): Trip[] {
  if (!primary.length) return local;
  const windows = primary.map(trip => {
    const end = trip.endedAt ?? trip.startedAt + (trip.durationMin ?? 0) * 60_000;
    return [trip.startedAt, Math.max(end, trip.startedAt + 1)] as const;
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
