/**
 * 小零助手充电记录 / 充电曲线 → LeapMore 领域模型适配。
 *
 * 小零助手直接用高德 SDK 展示充电地点与行程轨迹，因此它的经纬度按 GCJ-02 处理，
 * 这样充电记录也能和车辆位置、行程一样反查地址并在地图上打点。
 */
import type { Charge, MetricSample, Point } from '../ha/measurements';
import type { DreamforgeCharge, DreamforgeChargePoint } from './DoubleRainbow';
import { pointOf } from './dreamforgeTrips';

const activeStatuses = new Set(['active', 'charging', 'in_progress', 'ongoing', 'started', 'running']);

function maxPowerOf(points: DreamforgeChargePoint[]) {
  return points.reduce<number | null>((max, point) => {
    const value = point.powerKw;
    return value !== null && value > 0 && (max === null || value > max) ? value : max;
  }, null);
}

/** 由曲线功率推断交/直流：>= 25kW 视为直流快充，其余视为交流慢充。 */
function typeOf(points: DreamforgeChargePoint[]): Charge['type'] {
  const peak = maxPowerOf(points);
  if (peak === null) return 'unknown';
  return peak >= 25 ? 'dc' : 'ac';
}

/**
 * 列表接口没有功率曲线时，用「充入电量 ÷ 已知充电时长」估算平均功率：
 * >= 25kW 判为直流，> 0 判为交流，避免列表里全部显示「类型未知」。
 */
function typeFromEnergy(record: DreamforgeCharge) {
  const kwh = record.energyKwh;
  const durationMs = record.knownChargingDurationMs ?? (record.endedAt !== null ? record.endedAt - record.startedAt : null);
  if (kwh === null || kwh <= 0 || durationMs === null || durationMs <= 0) return 'unknown' as const;
  const averageKw = kwh / (durationMs / 3_600_000);
  return averageKw >= 25 ? 'dc' as const : 'ac' as const;
}

function sampleOf(points: DreamforgeChargePoint[], read: (point: DreamforgeChargePoint) => number | null): MetricSample[] {
  return points
    .filter(point => point.at > 0 && read(point) !== null)
    .sort((a, b) => a.at - b.at)
    .map(point => ({ at: point.at, value: read(point) }));
}

function positionOf(record: DreamforgeCharge): Point | undefined {
  // 小零助手坐标与高德一致（GCJ-02）：保留坐标并允许地址反查与地图打点。
  return pointOf(record.lat, record.lon, record.startedAt, 'gcj02') ?? undefined;
}

function activeOf(record: DreamforgeCharge) {
  if (record.endedAt === null) return true;
  return activeStatuses.has(record.status.toLowerCase());
}

/**
 * 充电记录（列表）→ Charge。
 * 列表接口不带曲线，powerTimeline / socSamples 为空；详情页按需调用 withChargePoints 补齐。
 */
export function chargeOf(record: DreamforgeCharge, points: DreamforgeChargePoint[] = []): Charge | null {
  if (!record.id || !record.startedAt) return null;
  const active = activeOf(record);
  const sorted = points.filter(point => point.at > 0).sort((a, b) => a.at - b.at);
  const powerTimeline = sorted.map(point => ({ at: point.at, value: point.powerKw, soc: point.soc }));
  const powers = sorted.flatMap(point => point.powerKw === null ? [] : [{ at: point.at, value: point.powerKw }]);
  const socSamples = sampleOf(sorted, point => point.soc);
  const temperatures = sampleOf(sorted, point => point.minBatteryTempC);
  const minTemperature = temperatures.reduce<number | null>((lowest, sample) =>
    sample.value === null ? lowest : Math.min(lowest ?? sample.value, sample.value), null);
  const firstSoc = socSamples[0]?.value ?? null;
  const lastSoc = socSamples.at(-1)?.value ?? null;
  const coverage = record.energyCoverage ?? record.observationCoverage;
  const pointType = typeOf(sorted);
  return {
    id: 'dfc-' + record.id,
    source: 'live',
    type: pointType === 'unknown' ? typeFromEnergy(record) : pointType,
    startedAt: record.startedAt,
    endedAt: active ? null : record.endedAt,
    active,
    kwh: record.energyKwh,
    gridKwh: null,
    socStart: record.startSoc ?? firstSoc,
    socEnd: active ? lastSoc ?? record.endSoc : record.endSoc ?? lastSoc,
    cost: null,
    partial: coverage !== null && coverage < 0.99,
    energyBasis: record.energyKwh === null ? undefined : 'official',
    powers,
    powerTimeline,
    socSamples,
    batteryTemperatures: temperatures,
    ...(minTemperature !== null ? { minRecordedBatteryTempC: minTemperature } : {}),
    ...(positionOf(record) ? { position: positionOf(record) } : {}),
  };
}

/** 详情页拿到曲线点后，把列表记录升级成完整 Charge。 */
export function withChargePoints(charge: Charge, points: DreamforgeChargePoint[]): Charge {
  const sorted = points.filter(point => point.at > 0).sort((a, b) => a.at - b.at);
  if (!sorted.length) return charge;
  const powerTimeline = sorted.map(point => ({ at: point.at, value: point.powerKw, soc: point.soc }));
  const powers = sorted.flatMap(point => point.powerKw === null ? [] : [{ at: point.at, value: point.powerKw }]);
  const socSamples = sampleOf(sorted, point => point.soc);
  const temperatures = sampleOf(sorted, point => point.minBatteryTempC);
  const minTemperature = temperatures.reduce<number | null>((lowest, sample) =>
    sample.value === null ? lowest : Math.min(lowest ?? sample.value, sample.value), null);
  const peak = maxPowerOf(sorted);
  const inferred = peak === null ? charge.type : peak >= 25 ? 'dc' : 'ac';
  return {
    ...charge,
    type: charge.type === 'unknown' && inferred !== 'unknown' ? inferred : charge.type,
    powers: powers.length ? powers : charge.powers,
    powerTimeline,
    socSamples: socSamples.length ? socSamples : charge.socSamples,
    batteryTemperatures: temperatures.length ? temperatures : charge.batteryTemperatures,
    ...(minTemperature !== null ? { minRecordedBatteryTempC: minTemperature } : {}),
    socStart: charge.socStart ?? socSamples[0]?.value ?? null,
    socEnd: charge.active ? socSamples.at(-1)?.value ?? charge.socEnd : charge.socEnd ?? socSamples.at(-1)?.value ?? null,
  };
}

/**
 * 合并第三方充电记录与官方 / 本地记录。
 * 车端记录更完整（含曲线、精确电量），重叠时以它为准，避免同一次充电出现两条。
 */
export function mergeDreamforgeCharges(primary: Charge[], local: Charge[]): Charge[] {
  if (!primary.length) return local;
  const windows = primary.map(charge => {
    const end = charge.endedAt ?? charge.startedAt + 60 * 60_000;
    return [charge.startedAt, Math.max(end, charge.startedAt + 1)] as const;
  });
  const kept = local.filter(charge => {
    const start = charge.startedAt;
    const end = Math.max(charge.endedAt ?? start + 60 * 60_000, start + 1);
    const span = end - start;
    return !windows.some(([from, to]) => {
      const overlap = Math.min(end, to) - Math.max(start, from);
      return overlap > span * 0.5 || Math.abs(start - from) <= 10 * 60_000;
    });
  });
  // 新记录可能没带位置，但同一时间窗的官方/本地记录带了位置：补进去，避免充电地点显示「待同步」。
  const dropped = local.filter(charge => !kept.includes(charge) && charge.position);
  const filled = primary.map(charge => {
    if (charge.position || !dropped.length) return charge;
    const end = charge.endedAt ?? charge.startedAt + 60 * 60_000;
    const source = dropped.find(row => row.startedAt >= charge.startedAt - 15 * 60_000 && row.startedAt <= end + 15 * 60_000);
    return source?.position ? { ...charge, position: source.position } : charge;
  });
  return [...filled, ...kept].sort((a, b) => b.startedAt - a.startedAt);
}
