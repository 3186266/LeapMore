import { useMemo } from 'react';
import type { MetricSample } from '../../data/ha/measurements';
import { TRIP_INSIGHT_MAX_GAP_MS, tripPowerSummary, type TripDrivingScore } from '../../data/tripInsights';
import { clock, value } from '../../ui/components';

const plot = { width: 340, left: 38, right: 331, top: 10, bottom: 58 };

function niceCeil(value: number) {
  if (!(value > 0)) return 0;
  const base = 10 ** Math.floor(Math.log10(value));
  return base * ([1, 2, 2.5, 5, 10].find(step => step * base >= value) ?? 10);
}

function fmtTick(tick: number) {
  return Number.isInteger(tick) ? String(tick) : String(Number(tick.toFixed(1)));
}

function ScoreBar({ label, score }: { label: string; score: number }) {
  const pct = Math.min(100, Math.max(0, score));
  return <div className="trip-score-bar">
    <span>{label}</span>
    <div className="trip-score-track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <i style={{ width: pct + '%' }} />
    </div>
    <b className="num">{pct}</b>
  </div>;
}

export function TripDrivingScoreCard({ insight }: { insight: TripDrivingScore | null }) {
  if (!insight) return null;
  return <div className="card trip-score-card">
    <div className="trip-score-head">
      <div>
        <h3>驾驶评分</h3>
        <p className="tiny muted">按相邻采样的真实时间间隔加权积分，适配 5–15 秒动态采样</p>
      </div>
      <div className="trip-score-badge" data-grade={insight.grade}>
        <b className="num">{insight.score}</b><span>{insight.grade}</span>
      </div>
    </div>
    <div className="trip-score-bars">
      <ScoreBar label="平顺性" score={insight.smoothness} />
      <ScoreBar label="急加减速控制" score={insight.control} />
      <ScoreBar label="高速控制" score={insight.speedDiscipline} />
    </div>
    <p className="tiny muted">
      有效采样 {value(insight.coveredMs / 60_000, 1)} 分钟 · 均方加速度 {insight.rmsAccel.toFixed(2)} m/s²
      {' '}· 高速占比 {Math.round(insight.highSpeedShare * 100)}%
      {insight.ignoredGaps > 0 ? ' · 已忽略 ' + insight.ignoredGaps + ' 处超 30 秒间隔' : ''}
    </p>
  </div>;
}

export function TripPowerCurveCard({ samples }: { samples: MetricSample[] }) {
  const valid = useMemo(() => samples
    .filter((sample): sample is { at: number; value: number } => typeof sample.value === 'number' && Number.isFinite(sample.value))
    .sort((a, b) => a.at - b.at), [samples]);
  const summary = useMemo(() => tripPowerSummary(samples), [samples]);
  if (valid.length < 2) return null;
  const start = valid[0]!.at;
  const end = valid[valid.length - 1]!.at;
  const span = Math.max(1, end - start);
  let peak = 0;
  let trough = 0;
  for (const sample of valid) {
    if (sample.value > peak) peak = sample.value;
    if (sample.value < trough) trough = sample.value;
  }
  let high = Math.max(niceCeil(peak), 1);
  let low = trough < 0 ? -niceCeil(-trough) : 0;
  if (peak <= 0 && trough >= 0) high = 1;
  if (high === low) high = low + 1;
  const x = (at: number) => plot.left + (at - start) / span * (plot.right - plot.left);
  const y = (kw: number) => plot.bottom - (kw - low) / (high - low) * (plot.bottom - plot.top);
  let line = '';
  let segment = '';
  let previousAt: number | undefined;
  for (const sample of valid) {
    if (previousAt !== undefined && sample.at - previousAt > TRIP_INSIGHT_MAX_GAP_MS) {
      line += segment;
      segment = '';
    }
    const px = x(sample.at).toFixed(2);
    const py = y(sample.value).toFixed(2);
    segment += segment ? 'L' + px + ' ' + py : 'M' + px + ' ' + py + 'l.01 0';
    previousAt = sample.at;
  }
  line += segment;
  const ticks = [...new Set([high, 0, low])];
  return <div className="card chart-card sample-card trip-power-card">
    <div className="chart-head"><h3>功率曲线</h3><span className="tiny muted">驱动 + / 回收 −</span></div>
    <div className="trip-power-stats">
      <span>峰值驱动 <b className="num">{value(summary.peakDriveKw, 1)}</b> kW</span>
      <span>峰值回收 <b className="num">{value(summary.peakRegenKw, 1)}</b> kW</span>
      <span>样本 <b className="num">{summary.sampleCount}</b> 个</span>
    </div>
    <div className="trip-power-chart">
      <svg className="chart-svg" viewBox="0 0 340 68" role="img" aria-label={`功率曲线，峰值驱动 ${value(summary.peakDriveKw, 1)} 千瓦，峰值回收 ${value(summary.peakRegenKw, 1)} 千瓦`}>
        {ticks.map(tick => <g key={tick}>
          <path className={'sample-grid' + (tick === 0 ? ' trip-power-zero' : '')} d={`M${plot.left} ${y(tick).toFixed(2)}H${plot.right}`} />
          <text x={plot.left - 8} y={(y(tick) + 3).toFixed(2)} textAnchor="end">{fmtTick(tick)}</text>
        </g>)}
        <path className="sample-line" d={line} stroke="var(--accent)" />
      </svg>
      <svg className="chart-svg" viewBox="0 0 340 16" aria-hidden="true">
        <text x={plot.left} y="11">{clock(start)}</text>
        {end !== start && <text x={plot.right} y="11" textAnchor="end">{clock(end)}</text>}
      </svg>
    </div>
    <p className="tiny muted">轨迹点电压 × 电流计算，间隔超过 30 秒处断开。</p>
  </div>;
}
