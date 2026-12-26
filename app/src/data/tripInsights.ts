import type { MetricSample } from './ha/measurements';
import type { TrackerPoint } from './cloud/trackerTrips';

/**
 * 行程驾驶评分与功率曲线（轨迹服务点：电压 / 电流 / 车速）。
 *
 * 轨迹服务的采样间隔是动态的（行驶中约 5–15 秒，停车或弱信号时会更长），因此这里所有指标
 * 都按「相邻采样的真实时间间隔 dt」加权积分，而不是按采样点数量平均：
 *  - 同一段加速过程无论被切成 5 秒、10 秒还是 15 秒的采样，∫a²dt 与超阈值加速度积分都近似不变；
 *  - 相邻间隔超过 30 秒视为中断，不参与积分（避免把长时间停车或断档误算成急加速）；
 *  - 静止（两端车速都不超过 1 km/h）的区间不计入驾驶评分时长。
 */
export const TRIP_INSIGHT_MAX_GAP_MS = 30_000;
export const HARSH_ACCEL_THRESHOLD = 1.5;
export const HIGH_SPEED_KMH = 120;
const STOPPED_SPEED_KMH = 1;
const MIN_COVERAGE_MS = 60_000;

export type DrivingGrade = '优秀' | '良好' | '一般' | '待改善';

export interface TripDrivingScore {
  score: number;
  grade: DrivingGrade;
  /** 平顺性 / 急加减速控制 / 高速控制 三项子分（0–100）。 */
  smoothness: number;
  control: number;
  speedDiscipline: number;
  /** 有效驾驶区间的均方加速度（m/s²）。 */
  rmsAccel: number;
  /** 平均速度超过 120 km/h 的有效时长占比（0–1）。 */
  highSpeedShare: number;
  /** 参与评分的有效时长（毫秒）。 */
  coveredMs: number;
  intervals: number;
  /** 被忽略的超 30 秒采样间隔数量。 */
  ignoredGaps: number;
}

export interface TripPowerSummary {
  peakDriveKw: number | null;
  peakRegenKw: number | null;
  sampleCount: number;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** 单个轨迹点的电池功率（kW）：P = U × I / 1000，正值为驱动放电、负值为能量回收。 */
export function trackerPowerKw(point: TrackerPoint): number | null {
  const voltage = point.voltageV;
  const current = point.currentA;
  if (voltage === null || current === null || !Number.isFinite(voltage) || !Number.isFinite(current)) return null;
  if (voltage <= 50 || voltage >= 1000 || Math.abs(current) > 1500) return null;
  const kw = voltage * current / 1000;
  return Number.isFinite(kw) ? kw : null;
}

/** 轨迹点功率曲线采样（按时间升序，仅保留电压/电流有效的点）。 */
export function tripPowerSeries(points?: TrackerPoint[]): MetricSample[] {
  if (!points?.length) return [];
  const samples: MetricSample[] = [];
  for (const point of points) {
    if (!(point.at > 0)) continue;
    const kw = trackerPowerKw(point);
    if (kw === null) continue;
    samples.push({ at: point.at, value: Number(kw.toFixed(2)) });
  }
  return samples.sort((a, b) => a.at - b.at);
}

export function tripPowerSummary(samples: MetricSample[]): TripPowerSummary {
  let peakDrive: number | null = null;
  let peakRegen: number | null = null;
  let count = 0;
  for (const sample of samples) {
    const value = sample.value;
    if (value === null || !Number.isFinite(value)) continue;
    count += 1;
    if (value > 0) peakDrive = Math.max(peakDrive ?? 0, value);
    if (value < 0) peakRegen = Math.max(peakRegen ?? 0, -value);
  }
  return { peakDriveKw: peakDrive, peakRegenKw: peakRegen, sampleCount: count };
}

export function drivingGrade(score: number): DrivingGrade {
  return score >= 85 ? '优秀' : score >= 70 ? '良好' : score >= 55 ? '一般' : '待改善';
}

/**
 * 行程驾驶评分（0–100）：基于动态采样时间加权的运动学积分。
 *  - 平顺性 40 分：均方加速度 rmsAccel 超过 0.35 m/s² 后线性扣分，1.65 m/s² 以上扣满；
 *  - 急加减速控制 35 分：|a| 超过 1.5 m/s² 的「超出量平方 × dt」按有效时长平均后扣分；
 *  - 高速控制 15 分：均速超过 120 km/h 的时长占比达到 35% 扣满；
 *  - 有效驾驶时长不足 60 秒或少于 3 个区间时返回 null（不显示评分）。
 */
export function tripDrivingScore(points?: TrackerPoint[]): TripDrivingScore | null {
  if (!points?.length) return null;
  const samples = points
    .filter(point => point.at > 0 && point.speedKmh !== null && Number.isFinite(point.speedKmh) && point.speedKmh >= 0)
    .slice()
    .sort((a, b) => a.at - b.at);
  let coveredMs = 0;
  let sumA2Dt = 0;
  let sumHarshDt = 0;
  let highSpeedMs = 0;
  let intervals = 0;
  let ignoredGaps = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const previous = samples[i - 1]!;
    const current = samples[i]!;
    const dtMs = current.at - previous.at;
    if (dtMs <= 0) continue;
    if (dtMs > TRIP_INSIGHT_MAX_GAP_MS) { ignoredGaps += 1; continue; }
    const v0 = previous.speedKmh as number;
    const v1 = current.speedKmh as number;
    if (Math.max(v0, v1) <= STOPPED_SPEED_KMH) continue;
    const dt = dtMs / 1000;
    const accel = (v1 - v0) / 3.6 / dt;
    coveredMs += dtMs;
    sumA2Dt += accel * accel * dt;
    const excess = Math.max(0, Math.abs(accel) - HARSH_ACCEL_THRESHOLD);
    sumHarshDt += excess * excess * dt;
    if ((v0 + v1) / 2 > HIGH_SPEED_KMH) highSpeedMs += dtMs;
    intervals += 1;
  }
  if (coveredMs < MIN_COVERAGE_MS || intervals < 3) return null;
  const coveredSec = coveredMs / 1000;
  const rmsAccel = Math.sqrt(sumA2Dt / coveredSec);
  const harshMean = sumHarshDt / coveredSec;
  const highSpeedShare = highSpeedMs / coveredMs;
  const smoothPenalty = clamp((rmsAccel - 0.35) / 1.65 * 40, 0, 40);
  const harshPenalty = clamp(harshMean / 0.25 * 35, 0, 35);
  const highPenalty = clamp(highSpeedShare / 0.35 * 15, 0, 15);
  const score = Math.round(clamp(100 - smoothPenalty - harshPenalty - highPenalty, 0, 100));
  return {
    score,
    grade: drivingGrade(score),
    smoothness: Math.round(100 - smoothPenalty / 40 * 100),
    control: Math.round(100 - harshPenalty / 35 * 100),
    speedDiscipline: Math.round(100 - highPenalty / 15 * 100),
    rmsAccel,
    highSpeedShare,
    coveredMs,
    intervals,
    ignoredGaps,
  };
}
