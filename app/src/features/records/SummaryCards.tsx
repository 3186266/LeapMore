import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useModelContext } from '../context';
import { Icon } from '../../ui/Icon';
import { clock, stamp, value } from '../../ui/components';
import { mapPoint } from '../vehicle/Location';
import { useAmapAddress } from '../vehicle/amapServices';
import { tripSampleMetrics } from '../../data/tripSampleMetrics';
import type { Charge, Point, Trip } from '../../data/ha/measurements';
import { enrichTrackerTrip, routeOf } from '../../data/cloud/trackerTrips';

/** 最近一次充电结束后累计行驶的里程；没有充电记录时返回 null。 */
export function tripDistanceSinceCharge(trips: Trip[], charges: Charge[]): number | null {
  let latest: Charge | undefined;
  for (const charge of charges) if (!latest || charge.startedAt > latest.startedAt) latest = charge;
  if (!latest) return null;
  const since = latest.endedAt ?? latest.startedAt;
  const after = trips.filter(trip => trip.startedAt >= since);
  let sum = 0, known = 0;
  for (const trip of after) if (trip.distanceKm != null) { sum += trip.distanceKm; known++; }
  return known ? sum : after.length ? null : 0;
}

export function durationText(minutes: number | null | undefined) {
  if (minutes == null || !Number.isFinite(minutes)) return '—';
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60), m = total % 60;
  if (!h) return m + '分钟';
  return h + '小时' + (m ? m + '分钟' : '');
}

function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return; }
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) { setSeen(true); observer.disconnect(); } });
    observer.observe(ref.current);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen]);
  return [ref, seen] as const;
}

function AchievementRing({ percent }: { percent: number | null }) {
  const radius = 25, circumference = 2 * Math.PI * radius;
  const shown = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return <div className="v14-ring" aria-label={percent === null ? '续航达成率暂无数据' : '预估续航达成率 ' + Math.round(percent) + '%'}>
    <svg viewBox="0 0 68 68" aria-hidden="true">
      <circle cx="34" cy="34" r="25" fill="none" stroke="var(--v14-chip)" strokeWidth="5" />
      <circle cx="34" cy="34" r={radius} fill="none" stroke="var(--v14-pink)" strokeWidth="5" strokeLinecap="round"
        strokeDasharray={circumference} strokeDashoffset={circumference * (1 - shown / 100)} transform="rotate(-90 34 34)" />
      <circle cx="34" cy="34" r="13" fill="none" stroke="var(--v14-blue-soft)" strokeWidth="4" />
    </svg>
    <span>最佳 <b className="num">{percent === null ? '—' : Math.round(percent) + '%'}</b></span>
    <small>预估续航</small>
  </div>;
}

/** 行程卡片：状态胶囊、出发地/目的地时间轴、里程/能耗/最高车速/续航达成率与三项小指标。 */
export function TripCard({ trip, hideAddress = false, compact = false, onDelete, pick, onUnmerge }: {
  trip: Trip; hideAddress?: boolean; compact?: boolean; onDelete?: () => void;
  /** 合并行程模式：卡片变更为可选择的按钮，不再跳转详情。 */
  pick?: { selected: boolean; disabled: boolean; onSelect: () => void };
  onUnmerge?: () => void;
}) {
  const m = useModelContext();
  const [ref, seen] = useSeen<HTMLElement>();
  const hold = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const held = useRef(false);
  function cancelHold() {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  }
  useEffect(() => cancelHold, []);
  const storedRoute = trip.route ?? [];
  const trkTripId = trip.id.startsWith('trk-') ? trip.id.slice(4) : '';
  const showAddress = m.canSee('location') && !hideAddress;
  // 轨迹服务列表接口不返回轨迹点；摘要没带起终点坐标时按需拉轨迹点，同时用于电压/电流积分补算耗电。
  const hasEndpoints = storedRoute.length > 0 || (!!trip.startPoint && (!!trip.endPoint || trip.endedAt == null));
  const cloudPoints = useQuery({
    queryKey: ['tracker', 'points', trkTripId],
    enabled: !!trkTripId && seen && m.tracker.status !== 'off',
    networkMode: 'always', retry: 1, staleTime: 10 * 60_000,
    queryFn: () => m.tracker.tripPoints(trkTripId),
  });
  const cloudRoute = cloudPoints.data?.length ? routeOf(cloudPoints.data) : [];
  const shownTrip = useMemo(() => enrichTrackerTrip(trip, {
    points: cloudPoints.data, live: m.tracker.snapshot, capacityKwh: m.energySettings.capacityKwh,
  }), [trip, cloudPoints.data, m.tracker.snapshot, m.energySettings.capacityKwh]);
  const first = storedRoute[0] ?? (trip.startPoint ?? cloudRoute[0]);
  const last = storedRoute.at(-1) ?? (trip.endPoint ?? cloudRoute.at(-1));
  const firstPoint = first && first.coordinate !== 'unknown' ? mapPoint(first) : null;
  const lastPoint = last && last.coordinate !== 'unknown' ? mapPoint(last) : null;
  const origin = useAmapAddress(firstPoint, showAddress && seen && !m.simulated && !trip.startAddress);
  const dest = useAmapAddress(lastPoint, showAddress && seen && !m.simulated && !trip.endAddress);
  const pointsPending = showAddress && !!trkTripId && !hasEndpoints && !cloudPoints.data && (cloudPoints.isLoading || cloudPoints.isFetching);
  function legText(label: '出发地' | '目的地', point: Point | null, address: string | undefined, loading: boolean) {
    const pending = label === '出发地' ? '出发地待解析' : '目的地待解析';
    const resolving = label === '出发地' ? '正在解析出发地' : '正在解析目的地';
    if (hideAddress) return point || address ? '地址已隐藏' : pending;
    if (seen && address) return address;
    if (!point) return pointsPending ? resolving : pending;
    if (!seen) return pending;
    if (loading) return resolving;
    return address || '已获取坐标，暂未解析出详细地址';
  }
  const sampleMetrics = tripSampleMetrics(shownTrip, trip.speeds ?? []);
  const highestSpeed = trip.maxSpeedKmh ?? sampleMetrics.highestSpeed;
  const achievement = sampleMetrics.achievement;
  const socUsed = trip.socStart != null && trip.socEnd != null ? Math.max(0, trip.socStart - trip.socEnd) : null;
  const rangeUsed = shownTrip.rangeStartKm != null && shownTrip.rangeEndKm != null && shownTrip.rangeComparable !== false
    ? Math.max(0, shownTrip.rangeStartKm - shownTrip.rangeEndKm) : null;
  const start = new Date(trip.startedAt);
  const activeTrip = trip.endedAt == null;
  const originText = legText('出发地', firstPoint, trip.startAddress || origin.data, !trip.startAddress && origin.loading);
  const destText = activeTrip && !lastPoint && !trip.endAddress ? (hideAddress ? '地址已隐藏' : '行程进行中')
    : legText('目的地', lastPoint, trip.endAddress || dest.data, !trip.endAddress && dest.loading);
  const dateLabel = (start.getMonth() + 1) + '月' + start.getDate() + '日';
  const mergedCount = trip.mergedFrom?.length ?? 0;
  const unmerge = onUnmerge && mergedCount ? <div className="v14-tc-mergefoot">
    <span><Icon name="layers" size={12} />已合并 {mergedCount} 段行程 · 仅本机展示</span>
    <button type="button" className="v14-linkbtn" onClick={event => { event.preventDefault(); event.stopPropagation(); onUnmerge(); }}>撤销合并</button>
  </div> : null;
  const cardBody = <>
    <div className="v14-tc-head">
      <div className="v14-tc-title"><b>行程记录</b>
        <small>{dateLabel} {clock(trip.startedAt)} - {trip.endedAt == null ? '进行中' : clock(trip.endedAt)}</small></div>
      <div className="v14-tc-pills">
        {mergedCount > 0 && <span className="v14-chip warn"><Icon name="layers" size={12} />已合并</span>}
        <span className={'v14-chip blue' + (!activeTrip && !trip.complete ? ' warn' : '')}><Icon name={trip.complete || activeTrip ? 'check' : 'alert'} size={12} />{activeTrip ? '进行中' : trip.complete ? '已完成' : '片段'}</span>
        <span className="v14-chip blue"><Icon name="clock" size={12} />{value(trip.durationMin)}分钟</span>
      </div>
    </div>
    {!compact && <div className="v14-tc-legs">
      <div className="v14-tc-leg">
        <span className="v14-leg-ic green"><Icon name="route" size={15} /></span>
        <div><small>出发地</small><b>{originText}</b></div>
      </div>
      <i className="v14-tc-line" aria-hidden="true" />
      <div className="v14-tc-leg">
        <span className="v14-leg-ic blue"><Icon name="locate" size={15} /></span>
        <div><small>目的地</small><b>{destText}</b></div>
      </div>
    </div>}
    <div className="v14-tc-metrics">
      <div className="v14-tc-dist"><b className="num">{value(trip.distanceKm, 1).replace(/\.0$/, '')}</b><small>km</small></div>
      <div className="v14-tc-two">
        <span><Icon name="bolt" size={14} /><b className="num">{value(shownTrip.efficiency, 1)}</b> kWh/100km</span>
        <span><Icon name="clock" size={14} />最高 <b className="num">{value(highestSpeed, 0)}</b> km/h</span>
      </div>
      <AchievementRing percent={achievement} />
    </div>
    <div className="v14-tc-small">
      <div><small><Icon name="battery" size={12} />耗SOC</small><b className="num">{socUsed === null ? '—' : value(socUsed, 0) + '%'}</b></div>
      <div><small><Icon name="route" size={12} />耗续航</small><b className="num">{rangeUsed === null ? '—' : value(rangeUsed, 0) + ' km'}</b></div>
      <div><small><Icon name="bolt" size={12} />耗电</small><b className="num">{shownTrip.energyKwh === null ? '—' : value(shownTrip.energyKwh, 2) + ' 度'}</b></div>
    </div>
    {unmerge}
  </>;
  if (pick) return <button type="button" ref={ref as unknown as React.Ref<HTMLButtonElement>}
    className={'v14-tripcard v14-tripcard-pick' + (compact ? ' v14-tripcard-compact' : '') + (pick.selected ? ' selected' : '') + (pick.disabled ? ' disabled' : '')}
    disabled={pick.disabled} aria-pressed={pick.selected}
    aria-label={'选择行程 ' + dateLabel + ' ' + clock(trip.startedAt) + ' ' + value(trip.distanceKm, 1) + ' km'}
    onClick={pick.onSelect}>
    <span className="v14-pick-mark" aria-hidden="true">{pick.selected ? <Icon name="check" size={14} /> : null}</span>
    {cardBody}
  </button>;
  return <Link ref={ref as unknown as React.Ref<HTMLAnchorElement>} className={'v14-tripcard' + (compact ? ' v14-tripcard-compact' : '')}
    to={'/trips/' + encodeURIComponent(trip.id)} draggable={false} data-deletable={onDelete ? true : undefined}
    aria-keyshortcuts={onDelete ? 'Delete' : undefined} aria-description={onDelete ? '长按可删除行程' : undefined}
    onPointerDown={event => {
      if (!onDelete || !event.isPrimary || event.button !== 0) return;
      cancelHold();
      held.current = false;
      hold.current = { id: event.pointerId, x: event.clientX, y: event.clientY, timer: setTimeout(() => {
        cancelHold();
        held.current = true;
        onDelete();
      }, 550) };
    }}
    onPointerMove={event => {
      const pending = hold.current;
      if (pending?.id === event.pointerId && Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > 10) cancelHold();
    }}
    onPointerUp={cancelHold} onPointerCancel={cancelHold} onPointerLeave={cancelHold}
    onContextMenu={event => {
      if (!onDelete) return;
      event.preventDefault();
      cancelHold();
      held.current = true;
      onDelete();
    }}
    onKeyDown={event => { if (event.key === 'Delete' && onDelete) { event.preventDefault(); onDelete(); } }}
    onClick={event => { if (held.current && event.detail !== 0) event.preventDefault(); held.current = false; }}>
    {cardBody}
  </Link>;
}

/** 充电记录卡：状态胶囊、起止时间、地点、开始/结束 SOC 与上次充电后行驶。 */
export function ChargeRecordCard({ charge }: { charge?: Charge }) {
  const m = useModelContext();
  const [ref, seen] = useSeen<HTMLDivElement>();
  const point = charge?.position && charge.position.coordinate !== 'unknown' ? mapPoint(charge.position) : null;
  const location = useAmapAddress(point, !!charge && seen && m.canSee('location') && !m.simulated);
  const since = tripDistanceSinceCharge(m.records.trips, m.records.charges);
  if (!charge) return <section className="v14-card v14-charge-record" ref={ref}>
    <div className="v14-card-title"><span className="v14-card-title-txt"><Icon name="plug" size={16} />充电记录</span></div>
    <p className="v14-note">还没有充电记录。插枪充电后会自动记录起止电量、时长和地点。</p>
  </section>;
  const minutes = charge.endedAt != null ? (charge.endedAt - charge.startedAt) / 60_000 : null;
  const active = charge.active || charge.endedAt == null;
  const coordinateText = point ? point.lat.toFixed(4) + ', ' + point.lon.toFixed(4) : '';
  const place = point
    ? (!seen ? '充电地点待解析'
      : location.hasKey && location.loading ? '正在解析地点'
      : location.data || (location.hasKey ? '已获取坐标，暂未解析出详细地址' : coordinateText))
    : '充电位置待同步';
  return <section className="v14-card v14-charge-record" ref={ref} aria-label="充电记录">
    <div className="v14-tc-head">
      <div className="v14-tc-title"><b>充电记录</b></div>
      <div className="v14-tc-pills">
        <span className="v14-chip blue"><Icon name={active ? 'bolt' : 'check'} size={12} />{active ? '充电中' : '已完成'}</span>
        <span className="v14-chip blue"><Icon name="clock" size={12} />{active ? '进行中' : durationText(minutes)}</span>
      </div>
    </div>
    <small className="v14-cr-time">{stamp(charge.startedAt)} - {active ? '充电中' : stamp(charge.endedAt)}</small>
    {m.canSee('location') && <div className="v14-cr-place"><Icon name="route" size={14} /><span>{place}</span></div>}
    <div className="v14-cr-body">
      <div className="v14-cr-legs">
        <div className="v14-tc-leg"><span className="v14-leg-ic green"><Icon name="bolt" size={15} /></span>
          <div><small>开始</small><b className="num">{value(charge.socStart)}%</b></div></div>
        <i className="v14-cr-bar" aria-hidden="true" />
        <div className="v14-tc-leg"><span className="v14-leg-ic blue"><Icon name="check" size={15} /></span>
          <div><small>{active ? '当前' : '结束'}</small><b className="num">{value(charge.socEnd ?? (active ? m.current.soc : null))}%</b></div></div>
      </div>
      <div className="v14-cr-since">
        <small><Icon name="route" size={13} />上次充电后行驶</small>
        <b className="num">{since === null ? '—' : since.toFixed(0)}<i>km</i></b>
      </div>
    </div>
    <div className="v14-cr-foot">
      <span>充入 <b className="num">{value(charge.kwh, 1)}</b> kWh</span>
      <Link className="v14-linkbtn" to={'/charges/' + encodeURIComponent(charge.id)}>查看详情 <Icon name="chevron" size={13} /></Link>
    </div>
  </section>;
}
