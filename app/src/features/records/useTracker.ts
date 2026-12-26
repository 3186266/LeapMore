/**
 * 自建轨迹服务接入（行程记录 + 轨迹点 + 实时车辆位置）。
 *
 * 替代原先的小零助手云端记录（已彻底移除）：
 * - 服务地址与密钥由用户在「轨迹服务」设置页填写，保存在本机；未填写时不请求任何第三方服务。
 * - 打开 App 时读取 /api/status；服务端未登录零跑账号、车辆不匹配或车端令牌 10 分钟内过期时，
 *   自动把本机零跑登录会话 POST /api/session/import 送到服务端（服务端后台据此定时采集）。
 * - 行程与实时车况一次从 /api/sync/bootstrap 拉取；轨迹点在详情页按需从 /api/tracks 拉取。
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { LiveVehicles } from '../../data/cloud/LiveClient';
import type { Vehicle } from '../../data/types';
import type { Point, Trip } from '../../data/ha/measurements';
import {
  TrackerClient, TrackerFailure, readTrackerConfig, subscribeTrackerConfig, trackerConfigKey,
  trackerErrorMessage, trackerRawAuth, type TrackerConfig, type TrackerServerStatus,
} from '../../data/cloud/TrackerClient';
import {
  enrichTrackerTrip, mergeTrackerTrips, parseTrackerLive, parseTrackerPoint, parseTrackerTrip, rangePerSocOf,
  snapshotPoint, trackerTripOf, type TrackerLive, type TrackerPoint, type TrackerTrip,
} from '../../data/cloud/trackerTrips';
import { readSetting, saveSetting } from '../../data/localDatabase';

/** 按 VIN 记住最近一次「表显续航 / SOC」标定值（km 每 1%），用于离线/历史行程补算续航。 */
const RANGE_RATIO_KEY = 'trackerRangeRatio';
type RangeRatios = Record<string, number>;

export type TrackerStatus = 'off' | 'loading' | 'error' | 'ready';

export interface TrackerState {
  status: TrackerStatus;
  available: boolean;
  error: string;
  /** 有缓存但本次刷新失败（弱网/超时），UI 用轻提示。 */
  stale: boolean;
  /** 服务端零跑凭据自动同步失败的原因（不影响读取已有行程）。 */
  syncError: string;
  trips: Trip[];
  snapshot: TrackerLive | null;
  point: Point | null;
  server: TrackerServerStatus | null;
  /** 是否配置了服务地址与密钥。 */
  configured: boolean;
  refresh: () => Promise<void>;
  /** 强制重新检查服务端会话并按需上传本机凭据，再刷新行程。 */
  syncNow: () => Promise<void>;
  tripPoints: (rawTripId: string) => Promise<TrackerPoint[]>;
}

export function useTrackerConfig(): TrackerConfig {
  return useSyncExternalStore(subscribeTrackerConfig, readTrackerConfig, readTrackerConfig);
}

/** 同一份登录凭据 30 分钟内只主动上传一次，避免反复调用零跑登录换取接口。 */
let lastImport = { key: '', at: 0 };

/**
 * @param cloud 官方登录会话（含 account / car / deviceId）
 * @param vehicle 当前车辆
 * @param enabled 是否允许调用（云模式 + 里程授权）
 * @param options.location 是否正在看首页/位置页（决定是否轮询实时车况）
 */
export function useTracker(cloud: LiveVehicles | null, vehicle: Vehicle | undefined, enabled: boolean,
  options: { location?: boolean } = {}): TrackerState {
  const qc = useQueryClient();
  const config = useTrackerConfig();
  const [epoch, setEpoch] = useState(0);
  const account = cloud?.account;
  const car = cloud?.car;
  const vin = vehicle?.vin ?? '';
  const configured = !!config.url && !!config.secret;
  const active = enabled && !!account && !!car && !!vin && configured;
  const cfgKey = trackerConfigKey(config);
  const client = useMemo(
    () => active ? new TrackerClient(config) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active, config.url, config.secret],
  );

  // 会话状态检查 + 按需上传本机零跑凭据。
  const sessionQuery = useQuery({
    queryKey: ['tracker', 'session', cfgKey, epoch, account?.userId ?? '', vin, account?.token?.slice(-12) ?? '', car?.accessToken?.slice(-12) ?? ''],
    enabled: active,
    staleTime: 2 * 60_000, gcTime: 30 * 60_000, networkMode: 'always', retry: 1,
    queryFn: async () => {
      const current = client!;
      const before = await current.status();
      const masked = vin.length >= 8 ? vin.slice(0, 4) + '****' + vin.slice(-4) : '';
      const healthy = before.session.loggedIn
        && before.session.accessTokenExpiresAtMs > Date.now() + 10 * 60_000
        && (!masked || !before.session.vinMasked || before.session.vinMasked === masked);
      const fingerprint = cfgKey + '|' + vin + '|' + (account?.token?.slice(-16) ?? '') + '|' + (car?.accessToken?.slice(-16) ?? '');
      const recently = lastImport.key === fingerprint && Date.now() - lastImport.at < 30 * 60_000;
      if (healthy || !config.autoSync || recently) return { status: before, imported: false, syncError: '' };
      try {
        await current.importSession(trackerRawAuth(account!, car!, cloud!.deviceId, vin), account?.phone ?? '', vin);
        lastImport = { key: fingerprint, at: Date.now() };
        const after = await current.status().catch(() => before);
        return { status: after, imported: true, syncError: '' };
      } catch (error) {
        return { status: before, imported: false, syncError: trackerErrorMessage(error, '零跑凭据同步失败') };
      }
    },
  });

  const imported = sessionQuery.data?.imported === true;
  useEffect(() => {
    if (imported) void qc.invalidateQueries({ queryKey: ['tracker', 'bootstrap'] });
  }, [imported, sessionQuery.dataUpdatedAt, qc]);

  const retry = (count: number, error: unknown) => {
    const code = error instanceof TrackerFailure ? error.code : '';
    return code === 'timeout' || code === 'network' ? count < 2 : count < 1;
  };

  const bootstrapQuery = useQuery({
    queryKey: ['tracker', 'bootstrap', cfgKey, vin],
    enabled: active && (sessionQuery.isSuccess || sessionQuery.isError),
    staleTime: 120_000, gcTime: 30 * 60_000, networkMode: 'always',
    retry, retryDelay: (attempt: number) => 900 * (attempt + 1),
    queryFn: async () => {
      const res = await client!.bootstrap(250);
      const parsed: TrackerTrip[] = [];
      for (const raw of res.trips) {
        const trip = parseTrackerTrip(raw);
        if (trip) parsed.push(trip);
      }
      return {
        trips: parsed.map(trip => trackerTripOf(trip, [])),
        live: parseTrackerLive(res.liveVehicle),
      };
    },
  });

  // 首页/位置页低频刷新实时车况：只拉 1 条行程（服务端顺带返回 live_vehicle），避免每分钟重下 250 条行程。
  const liveQuery = useQuery({
    queryKey: ['tracker', 'live', cfgKey, vin],
    enabled: active && options.location === true && (sessionQuery.isSuccess || sessionQuery.isError),
    staleTime: 30_000, gcTime: 10 * 60_000, refetchInterval: 60_000, networkMode: 'always', retry: 1,
    queryFn: async () => (await client!.trips(1)).liveVehicle,
  });

  const server = sessionQuery.data?.status ?? null;
  const syncError = sessionQuery.data?.syncError ?? '';
  const snapshot = useMemo<TrackerLive | null>(() => {
    if (liveQuery.data !== undefined) return parseTrackerLive(liveQuery.data);
    return bootstrapQuery.data?.live ?? null;
  }, [liveQuery.data, bootstrapQuery.data]);
  const liveRatio = rangePerSocOf(snapshot);
  const storedRatio = useMemo<number | null>(() => {
    if (!vin) return null;
    const saved = readSetting<RangeRatios>(RANGE_RATIO_KEY, {});
    const value = saved[vin];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0.3 && value <= 15 ? value : null;
  }, [vin, liveRatio]);
  useEffect(() => {
    if (!vin || liveRatio === null) return;
    const saved = readSetting<RangeRatios>(RANGE_RATIO_KEY, {});
    if (Math.abs((saved[vin] ?? 0) - liveRatio) < 0.005) return;
    try { saveSetting(RANGE_RATIO_KEY, { ...saved, [vin]: liveRatio }); } catch { /* 存储不可用时按本次会话的实时比例计算。 */ }
  }, [vin, liveRatio]);
  const rangePerSoc = liveRatio ?? storedRatio;
  const trips = useMemo(() => {
    const raw = bootstrapQuery.data?.trips ?? [];
    if (rangePerSoc === null) return raw;
    return raw.map(trip => enrichTrackerTrip(trip, { rangePerSoc }));
  }, [bootstrapQuery.data, rangePerSoc]);
  const point = useMemo(() => snapshotPoint(snapshot), [snapshot]);

  const error = !active ? ''
    : bootstrapQuery.error ? trackerErrorMessage(bootstrapQuery.error)
    : sessionQuery.error ? trackerErrorMessage(sessionQuery.error) : '';
  const status: TrackerStatus = !active ? 'off'
    : !bootstrapQuery.data && error ? 'error'
    : !bootstrapQuery.data ? 'loading' : 'ready';
  const stale = !!bootstrapQuery.data && bootstrapQuery.isError;

  const refresh = useCallback(async () => {
    await qc.invalidateQueries({ queryKey: ['tracker'] });
  }, [qc]);

  const syncNow = useCallback(async () => {
    lastImport = { key: '', at: 0 };
    setEpoch(value => value + 1);
    await qc.invalidateQueries({ queryKey: ['tracker'] });
  }, [qc]);

  const tripPoints = useCallback(async (rawTripId: string): Promise<TrackerPoint[]> => {
    if (!client) throw new TrackerFailure('轨迹服务尚未配置或不可用');
    const id = Number(String(rawTripId).replace(/^trk-/, ''));
    if (!Number.isFinite(id) || id <= 0) return [];
    const rows = await client.tracks(id);
    const points: TrackerPoint[] = [];
    for (const row of rows) {
      const point = parseTrackerPoint(row);
      if (point) points.push(point);
    }
    return points;
  }, [client]);

  return {
    status,
    available: status === 'ready',
    error,
    stale,
    syncError,
    trips,
    snapshot,
    point,
    server,
    configured,
    refresh,
    syncNow,
    tripPoints,
  };
}

export { mergeTrackerTrips };
