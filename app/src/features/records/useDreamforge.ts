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
  options: { location?: boolean } = {}): DreamforgeState {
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

  const tripsQuery = useQuery({
    queryKey: ['dreamforge', 'trips', account?.userId ?? '', vin],
    enabled: !!client, staleTime: 120_000, networkMode: 'always', retry: 1,
    queryFn: async () => {
      const vehicleId = await client!.vehicleIdForVin(vin);
      const items = await client!.allTrips(vehicleId, { maxPages: 4 });
      return { vehicleId, items };
    },
  });

  const chargesQuery = useQuery({
    queryKey: ['dreamforge', 'charges', account?.userId ?? '', vin],
    enabled: !!client, staleTime: 120_000, networkMode: 'always', retry: 1,
    queryFn: async () => {
      const vehicleId = await client!.vehicleIdForVin(vin);
      const items = await client!.allCharges(vehicleId, { maxPages: 4 });
      return { vehicleId, items };
    },
  });
  const vehicleId = tripsQuery.data?.vehicleId ?? chargesQuery.data?.vehicleId ?? '';

  const snapshotQuery = useQuery({
    queryKey: ['dreamforge', 'snapshot', account?.userId ?? '', vin],
    enabled: !!client && !!vehicleId && options.location === true,
    staleTime: 60_000, refetchInterval: 60_000, retry: 1, networkMode: 'always',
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
  const chargesError = chargesQuery.error ? reasonOf(chargesQuery.error) : '';
  const error = clientQuery.error ? reasonOf(clientQuery.error) : tripsQuery.error ? reasonOf(tripsQuery.error) : chargesError;
  const status: DreamforgeStatus = !active ? 'off'
    : clientQuery.isError ? needPhone ? 'need-phone' : 'error'
    : !client ? 'loading'
    : tripsQuery.isError ? 'error'
    : tripsQuery.isPending ? 'loading'
    : 'ready';

  return {
    status, available: status === 'ready', error,
    trips, charges, chargesError,
    client,
    snapshot: snapshotQuery.data ?? null,
    point: snapshotQuery.data ? snapshotPoint(snapshotQuery.data) : null,
    vehicleId: vehicleIdOf, chargePoints: loadChargePoints, savePhone, refresh,
  };
}
