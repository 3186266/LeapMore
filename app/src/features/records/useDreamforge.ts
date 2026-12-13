/**
 * 小零助手数据接入（行程记录 + 精确车辆位置）。
 *
 * 设计原则：
 * - 只读，且与官方链路完全隔离：任何失败都只影响「行程/位置增强」，不影响控车。
 * - 凭据全部来自官方登录会话，不需要用户再次授权；手机号缺失时给出一次性补录入口。
 * - 行程列表一次拉取后本地按时间范围筛选，避免切周期就重拉；轨迹点在详情页按需拉取。
 */
import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { LiveVehicles } from '../../data/cloud/LiveClient';
import type { Vehicle } from '../../data/types';
import type { DreamforgeClient, DreamforgeChargePoint, DreamforgeSnapshot } from '../../data/cloud/DoubleRainbow';
import { DreamforgeFailure } from '../../data/cloud/DoubleRainbow';
import { snapshotPoint, tripOf } from '../../data/cloud/dreamforgeTrips';
import { chargeOf } from '../../data/cloud/dreamforgeCharges';
import type { Charge, Trip } from '../../data/ha/measurements';
import { dreamforgeClient, resetDreamforge, saveDreamforgePhone } from '../account/dreamforge';

export type DreamforgeStatus = 'off' | 'need-phone' | 'error' | 'loading' | 'ready';

export interface DreamforgeState {
  status: DreamforgeStatus;
  available: boolean;
  error: string;
  /** 有数据但本次刷新没成功（弱网/超时），UI 用轻提示而不是「暂不可用」。 */
  stale: boolean;
  trips: Trip[];
  charges: Charge[];
  chargesError: string;
  client: DreamforgeClient | null;
  snapshot: DreamforgeSnapshot | null;
  point: ReturnType<typeof snapshotPoint>;
  vehicleId: () => Promise<string>;
  chargePoints: (chargeId: string) => Promise<DreamforgeChargePoint[]>;
  savePhone: (phone: string) => Promise<void>;
  refresh: () => Promise<void>;
}

function reasonOf(error: unknown) {
  if (error instanceof DreamforgeFailure) return error.message;
  if (error instanceof Error) return error.message;
  return '小零助手行程服务暂不可用';
}

/**
 * @param cloud 官方登录会话（含 account / car / deviceId）
 * @param vehicle 当前车辆
 * @param enabled 是否允许调用（需云模式 + 里程授权）
 * @param options.location 是否正在看位置页（决定是否轮询快照）
 */
export function useDreamforge(cloud: LiveVehicles | null, vehicle: Vehicle | undefined, enabled: boolean,
  options: { location?: boolean; charges?: boolean } = {}): DreamforgeState {
  const qc = useQueryClient();
  const account = cloud?.account;
  const car = cloud?.car;
  const vin = vehicle?.vin ?? '';
  const active = enabled && !!account && !!car && !!vin;

  const clientQuery = useQuery({
    queryKey: ['dreamforge', 'client', account?.userId ?? '', vin, car?.accessToken ?? ''],
    enabled: active, retry: false, staleTime: Infinity, gcTime: 6 * 3_600_000, networkMode: 'always',
    queryFn: () => dreamforgeClient(cloud!.account, cloud!.car, cloud!.deviceId),
  });
  const client = clientQuery.data ?? null;

  /**
   * 第三方中转在弱网下经常读超时：超时/断网允许再试两次，其余错误只试一次。
   * 加退避而不是立刻重试，避免和首页其它请求抢带宽。
   */
  const retry = (count: number, error: unknown) => {
    const code = error instanceof DreamforgeFailure ? error.code : '';
    return code === 'timeout' || code === 'network' ? count < 2 : count < 1;
  };
  const retryDelay = (attempt: number) => 900 * (attempt + 1);

  const tripsQuery = useQuery({
    queryKey: ['dreamforge', 'trips', account?.userId ?? '', vin],
    enabled: !!client, staleTime: 300_000, gcTime: 30 * 60_000, networkMode: 'always',
    retry, retryDelay,
    queryFn: async () => {
      const vehicleId = client!.vehicleIdCached(vin) || await client!.vehicleIdForVin(vin);
      // 只拉两页（每页 200 条），覆盖本月/本年足够；翻页失败保留首页结果。
      return { vehicleId, ...(await client!.allTrips(vehicleId, { maxPages: 2 })) };
    },
  });

  const chargesQuery = useQuery({
    queryKey: ['dreamforge', 'charges', account?.userId ?? '', vin],
    // 行程列表落定后再拉充电，避免两条链路同时抢第三方中转带宽（这是超时的主要来源）。
    enabled: !!client && options.charges === true && (tripsQuery.isSuccess || tripsQuery.isError),
    staleTime: 300_000, gcTime: 30 * 60_000, networkMode: 'always',
    retry, retryDelay,
    queryFn: async () => {
      const vehicleId = client!.vehicleIdCached(vin) || await client!.vehicleIdForVin(vin);
      return { vehicleId, ...(await client!.allCharges(vehicleId, { maxPages: 2 })) };
    },
  });
  const vehicleId = tripsQuery.data?.vehicleId ?? chargesQuery.data?.vehicleId ?? (client ? client.vehicleIdCached(vin) : '');

  const snapshotQuery = useQuery({
    queryKey: ['dreamforge', 'snapshot', account?.userId ?? '', vin],
    enabled: !!client && !!vehicleId && options.location === true,
    staleTime: 45_000, refetchInterval: 60_000, retry: 1, networkMode: 'always',
    queryFn: () => client!.snapshot(vehicleId),
  });

  const trips = useMemo(() => (tripsQuery.data?.items ?? []).map(item => tripOf(item, [])), [tripsQuery.data]);
  const charges = useMemo(() => (chargesQuery.data?.items ?? [])
    .map(item => chargeOf(item))
    .filter((row): row is Charge => !!row), [chargesQuery.data]);

  const savePhone = useCallback(async (phone: string) => {
    await saveDreamforgePhone(phone);
    resetDreamforge();
    await qc.invalidateQueries({ queryKey: ['dreamforge'] });
  }, [qc]);

  const refresh = useCallback(async () => {
    resetDreamforge();
    await qc.invalidateQueries({ queryKey: ['dreamforge'] });
  }, [qc]);

  const vehicleIdOf = useCallback(async () => {
    if (vehicleId) return vehicleId;
    if (!client) throw new DreamforgeFailure('小零助手会话尚未就绪');
    return client.vehicleIdForVin(vin);
  }, [vehicleId, client, vin]);

  const loadChargePoints = useCallback(async (chargeId: string) => {
    if (!client) throw new DreamforgeFailure('小零助手会话尚未就绪');
    const rawId = chargeId.startsWith('dfc-') ? chargeId.slice(4) : chargeId;
    const data = await qc.fetchQuery({
      queryKey: ['dreamforge', 'charge-points', account?.userId ?? '', vin, rawId],
      staleTime: Infinity, gcTime: 6 * 3_600_000, networkMode: 'always', retry: 1,
      queryFn: async () => {
        const id = vehicleId || await client.vehicleIdForVin(vin);
        return client.allChargePoints(id, rawId);
      },
    });
    return data.points;
  }, [qc, client, vehicleId, vin, account?.userId]);

  const needPhone = clientQuery.error instanceof DreamforgeFailure && clientQuery.error.code === 'phone_required';
  const hasTrips = (tripsQuery.data?.items.length ?? 0) > 0;
  const hasCharges = (chargesQuery.data?.items.length ?? 0) > 0;
  const chargesError = chargesQuery.error && !hasCharges ? reasonOf(chargesQuery.error) : '';
  const error = clientQuery.error ? reasonOf(clientQuery.error)
    : tripsQuery.error && !hasTrips ? reasonOf(tripsQuery.error)
    : chargesError;
  // 已经拿到数据又一次刷新失败时，不再把整页判成不可用——只在页面顶部提示「未刷新」。
  const stale = !!tripsQuery.data && (tripsQuery.isError || tripsQuery.data.degraded === true);
  const status: DreamforgeStatus = !active ? 'off'
    : clientQuery.isError ? needPhone ? 'need-phone' : 'error'
    : !client ? 'loading'
    : !tripsQuery.data && tripsQuery.isError ? 'error'
    : !tripsQuery.data ? 'loading'
    : 'ready';

  return {
    status, available: status === 'ready', error, stale,
    trips, charges, chargesError,
    client,
    snapshot: snapshotQuery.data ?? null,
    point: snapshotQuery.data ? snapshotPoint(snapshotQuery.data) : null,
    vehicleId: vehicleIdOf, chargePoints: loadChargePoints, savePhone, refresh,
  };
}
