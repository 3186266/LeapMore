import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TRIP_INSIGHT_MAX_GAP_MS, tripDrivingScore, tripPowerSeries, tripPowerSummary, trackerPowerKw,
} from '../src/data/tripInsights.ts';
import type { TrackerPoint } from '../src/data/cloud/trackerTrips.ts';

function point(at: number, speedKmh: number | null, voltageV: number | null = 350, currentA: number | null = 20): TrackerPoint {
  return {
    at, lat: 23.3, lon: 112.7, speedKmh, soc: 80, mileageKm: null, gear: 'D', coordinateSystem: 'GCJ02',
    voltageV, currentA, batteryTempC: null, interiorTempC: null, fuelSoc: null,
  };
}

/** 分段线性速度曲线（单位 km/h）：所有折点都在 30 秒整数倍上，5/10/15 秒采样都能刚好命中折点。 */
function speedAt(seconds: number): number {
  const segments: [number, number][] = [
    [0, 0], [30, 54], [150, 54], [180, 0], [240, 0], [270, 72], [360, 72], [390, 0],
  ];
  if (seconds <= 0) return segments[0]![1];
  for (let i = 1; i < segments.length; i += 1) {
    const [t1, v1] = segments[i]!;
    const [t0, v0] = segments[i - 1]!;
    if (seconds <= t1) return v0 + (v1 - v0) * (seconds - t0) / (t1 - t0);
  }
  return segments.at(-1)![1];
}

function profile(stepSeconds: number | number[]): TrackerPoint[] {
  const steps = Array.isArray(stepSeconds) ? stepSeconds : null;
  const points: TrackerPoint[] = [];
  let t = 0;
  if (steps) {
    // 动态间隔累加：5、15、10… 每 60 秒回到 30 秒整数倍的折点节奏。
    let i = 0;
    while (t <= 390) {
      points.push(point(t * 1000 + 1, speedAt(t)));
      t += steps[i % steps.length]!;
      i += 1;
    }
  } else {
    while (t <= 390) {
      points.push(point(t * 1000 + 1, speedAt(t)));
      t += stepSeconds;
    }
  }
  return points;
}

test('功率曲线按 U×I/1000 计算，过滤异常电压电流并排序', () => {
  const points = [
    point(2000, 30, 400, -30),
    point(1000, 20, 392, 25),
    point(3000, 30, 10, 20),   // 电压过低
    point(4000, 30, 380, null), // 电流缺失
    point(5000, 30, 1200, 100), // 电压越界
  ];
  assert.equal(trackerPowerKw(point(0, 0, 400, 10)), 4);
  assert.equal(trackerPowerKw(point(0, 0, 400, -25)), -10);
  const series = tripPowerSeries(points);
  assert.deepEqual(series, [
    { at: 1000, value: 9.8 },
    { at: 2000, value: -12 },
  ]);
  const summary = tripPowerSummary(series);
  assert.equal(summary.peakDriveKw, 9.8);
  assert.equal(summary.peakRegenKw, 12);
  assert.equal(summary.sampleCount, 2);
});

test('驾驶评分对 5/10/15 秒均匀采样与动态间隔采样保持一致', () => {
  const scores = [profile(5), profile(10), profile(15), profile([5, 15, 10, 10, 5, 15]), profile([15, 5, 10, 5, 10, 15])]
    .map(points => tripDrivingScore(points));
  for (const score of scores) {
    assert.ok(score, '有效采样应返回评分');
    assert.ok(score.score >= 0 && score.score <= 100);
  }
  for (const score of scores.slice(1)) {
    assert.ok(Math.abs(score!.score - scores[0]!.score) <= 1,
      `评分应不随采样频率漂移：${scores.map(s => s!.score).join(' / ')}`);
    assert.ok(Math.abs(score!.rmsAccel - scores[0]!.rmsAccel) < 1e-6, '均方加速度积分应与采样频率无关');
  }
  assert.equal(scores[0]!.ignoredGaps, 0);
});

test('纯巡航与急加速/急减速对比，后者的评分与控制项更低', () => {
  const cruise: TrackerPoint[] = [];
  for (let t = 0; t <= 300; t += 10) cruise.push(point(t * 1000, 50));
  // 每 50 秒内从 0 急加速到 60 km/h 再急减速回 0（10 秒完成，a≈1.67 m/s²）。
  const harsh: TrackerPoint[] = [];
  for (let t = 0; t <= 300; t += 10) {
    const phase = t % 50;
    harsh.push(point(t * 1000, phase === 10 ? 60 : phase === 20 || phase === 30 || phase === 40 ? 0 : 0));
  }
  const smoothScore = tripDrivingScore(cruise)!;
  const harshScore = tripDrivingScore(harsh)!;
  assert.ok(smoothScore, '巡航应有评分');
  assert.ok(harshScore, '急加减速应有评分');
  assert.ok(smoothScore.score > harshScore.score, `巡航 ${smoothScore.score} 应高于急加减速 ${harshScore.score}`);
  assert.ok(harshScore.control < smoothScore.control, '急加减速控制子分应更低');
  assert.ok(smoothScore.score >= 95);
});

test('均速超过 120 km/h 会扣高速分，且超 30 秒的采样间隔不参与积分', () => {
  const slow: TrackerPoint[] = [];
  const fast: TrackerPoint[] = [];
  for (let t = 0; t <= 600; t += 10) {
    slow.push(point(t * 1000, 100));
    fast.push(point(t * 1000, 130));
  }
  const slowScore = tripDrivingScore(slow)!;
  const fastScore = tripDrivingScore(fast)!;
  assert.ok(fastScore.highSpeedShare > 0.9);
  assert.ok(fastScore.score < slowScore.score - 10, '持续高速应明显扣分');

  const gap: TrackerPoint[] = [];
  for (let t = 0; t <= 60; t += 10) gap.push(point(t * 1000 + 1, 30));
  gap.push(point(91_000, 30)); // 超 30 秒间隔：60s → 91s 为 31s
  gap.push(point(96_000, 30), point(106_000, 30), point(116_000, 30));
  const gapScore = tripDrivingScore(gap)!;
  assert.equal(gapScore.ignoredGaps, 1);
  assert.ok(Math.abs(gapScore.rmsAccel) < 1e-9, '长间隔不应产生虚假的加速度积分');
  assert.ok(TRIP_INSIGHT_MAX_GAP_MS === 30_000);

  assert.equal(tripDrivingScore([point(1, 20), point(5001, 20)]), null, '有效驾驶时长不足时不返回评分');
});
