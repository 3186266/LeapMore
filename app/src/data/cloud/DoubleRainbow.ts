/**
 * 「小零助手」(top.dreamforge.leapmotor) 的云接口客户端。
 *
 * 来源：对 小零助手 v1.2.1 的 classes.dex 逆向（q / fm1 / lil1 / r / m0）。
 *
 * 鉴权链（三段，全部复用官方凭据，不需要用户二次授权）：
 *   1) 官方账号 token（LeapMore 已有）→ POST /base/base-user/account/v1/login
 *      换取车端 accessToken / gatewayRefreshToken / signParam{r2,r3}
 *   2) signKeyHex = base64url(accessToken[2]) XOR r2 XOR r3   （逐字节，长度取三者最小值）
 *   3) POST /v1/auth/provider-session  body { phone, credentials{...} } → appToken
 *
 * 该服务只做「读取」：行程列表、行程详情、行程轨迹点、车辆快照（含精确经纬度与地址）。
 * 不下发任何控车指令，因此即使令牌失效也不会影响官方控车链路。
 */
import { requestJson } from './liveHttp';
import { b64urlToBytes, bytesToHex } from './liveCrypto';

export const DREAMFORGE_BASE = 'https://leapmotor.dreamforge.top/api';

export interface DreamforgeCredentials {
  /** 官方账号绑定的手机号；provider-session 用它定位账号，必须与官方登录一致。 */
  phone: string;
  accountId: string;
  oldToken: string;
  oldRefreshToken?: string;
  accessToken: string;
  gatewayRefreshToken?: string;
  signKeyHex: string;
  deviceId: string;
  version: string;
  subversion: string;
  expiresAtMs?: number;
}

export interface DreamforgeVehicle {
  id: string;
  vin: string;
  displayName: string;
  plateNumber?: string;
  carType?: string;
  role?: string;
  abilities?: string[];
}

export interface DreamforgeSnapshot {
  at: number;
  lat: number | null;
  lon: number | null;
  address?: string;
  soc?: number | null;
  rangeKm?: number | null;
  speedKmh?: number | null;
  gear?: string | null;
  odometerKm?: number | null;
  charging?: number | null;
  plugged?: boolean | null;
  locked?: boolean | null;
  insideTempC?: number | null;
  outsideTempC?: number | null;
  raw: Record<string, unknown>;
}

export interface DreamforgeTrip {
  id: string;
  status: string;
  startedAt: number;
  endedAt: number | null;
  distanceKm: number | null;
  durationMin: number | null;
  startSoc: number | null;
  endSoc: number | null;
  startRangeKm: number | null;
  endRangeKm: number | null;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
  coordinateSystem: string | null;
  pointsCount: number | null;
  maxSpeedKmh: number | null;
  energyKwh: number | null;
  consumedKwh: number | null;
  recoveredKwh: number | null;
  startOdometerKm: number | null;
  endReason: string | null;
  raw: Record<string, unknown>;
}

export interface DreamforgeTripPoint {
  at: number;
  lat: number | null;
  lon: number | null;
  soc: number | null;
  speedKmh: number | null;
  gear: string | null;
  powerKw: number | null;
  rangeKm: number | null;
  breakBefore: boolean;
}

export interface DreamforgePointsPage {
  points: DreamforgeTripPoint[];
  nextCursor: string | null;
  truncated: boolean;
  retentionCutoffMs: number | null;
}

export interface DreamforgeCharge {
  id: string;
  status: string;
  startedAt: number;
  endedAt: number | null;
  energyKwh: number | null;
  startSoc: number | null;
  endSoc: number | null;
  startRangeKm: number | null;
  endRangeKm: number | null;
  startCltcRangeKm: number | null;
  endCltcRangeKm: number | null;
  lat: number | null;
  lon: number | null;
  pointsCount: number | null;
  knownChargingDurationMs: number | null;
  distanceSinceLastChargeKm: number | null;
  startOdometerKm: number | null;
  previousTotalMileageKm: number | null;
  observationCoverage: number | null;
  energyCoverage: number | null;
  lastObservedAtMs: number | null;
  raw: Record<string, unknown>;
}

export interface DreamforgeChargePoint {
  at: number;
  soc: number | null;
  powerKw: number | null;
  voltageV: number | null;
  currentA: number | null;
  rangeKm: number | null;
  cltcRangeKm: number | null;
  minBatteryTempC: number | null;
  lat: number | null;
  lon: number | null;
  breakBefore: boolean;
}

export interface DreamforgeChargePointsPage {
  points: DreamforgeChargePoint[];
  nextCursor: string | null;
  truncated: boolean;
  retentionCutoffMs: number | null;
}

export class DreamforgeFailure extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) { super(message); }
}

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
  if (['true', '1', 'yes', 'on', 'open', 'unlocked'].includes(s)) return true;
  if (['false', '0', 'no', 'off', 'closed', 'locked'].includes(s)) return false;
  return null;
}
/** 时间戳统一到毫秒；秒级自动放大。 */
function ms(value: unknown): number | null {
  const n = num(value);
  if (n === null || n <= 0) return null;
  return Math.trunc(n < 10_000_000_000 ? n * 1000 : n);
}
function pick(source: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    const v = source[key];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

/**
 * 由车端 accessToken + signParam 推导 signKeyHex。
 * 逆向依据：fm1.e 中 `sig[2]` 的 base64url 解码结果与 r2、r3 逐字节异或，长度取三者最小值。
 */
export function deriveSignKeyHex(accessToken: string, signParam: { r2?: string; r3?: string }): string {
  const parts = accessToken.split('.');
  const signature = parts.length === 3 ? parts[2] : '';
  if (!signature) throw new DreamforgeFailure('车端 token 不是 JWT，无法推导会话密钥');
  const ratio: Uint8Array[] = [
    signParam.r2 ? b64urlToBytes(signParam.r2) : new Uint8Array(),
    signParam.r3 ? b64urlToBytes(signParam.r3) : new Uint8Array(),
    b64urlToBytes(signature),
  ];
  const length = Math.min(ratio[0]!.length, ratio[1]!.length, ratio[2]!.length);
  if (!length) throw new DreamforgeFailure('零跑返回的网关签名材料不完整');
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = ratio[0]![i]! ^ ratio[1]![i]! ^ ratio[2]![i]!;
  return bytesToHex(out);
}

export class DreamforgeClient {
  private token = '';
  private expiresAt = 0;
  private vehicles: DreamforgeVehicle[] = [];

  constructor(private readonly credentials: DreamforgeCredentials) {}

  /** 换取 appToken（缓存到过期前 5 分钟）。 */
  private async ensureToken(): Promise<string> {
    if (this.token && this.expiresAt > Date.now() + 300_000) return this.token;
    const { phone, ...rest } = this.credentials;
    const body = { phone, credentials: { ...rest } };
    const res = await this.send('POST', '/v1/auth/provider-session', undefined, body, false);
    const appToken = text(res.appToken);
    if (!appToken) throw new DreamforgeFailure('小零助手会话换取失败：响应缺少 appToken', undefined, 'no_token');
    this.token = appToken;
    // 该服务未在文档中给出 appToken 的 TTL，按 12 小时保守缓存并随时可被 401 打断重取。
    this.expiresAt = Date.now() + 12 * 3_600_000;
    const list = Array.isArray(res.vehicles) ? res.vehicles : [];
    if (list.length) this.vehicles = list.map(raw => this.mapVehicle(record(raw))).filter(v => !!v.id && !!v.vin);
    return this.token;
  }

  private async send(method: string, path: string, query: Record<string, string> | undefined,
    body: unknown, authorized = true, retryOnAuth = true, timeoutMs = 25_000): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (authorized) headers.Authorization = 'Bearer ' + await this.ensureToken();
    if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
    const search = query && Object.keys(query).length ? '?' + new URLSearchParams(query).toString() : '';
    let res: Record<string, unknown>;
    try {
      res = await requestJson(method, DREAMFORGE_BASE + path + search, {
        headers, body: body === undefined ? undefined : JSON.stringify(body), timeoutMs,
      });
    } catch (error) {
      // 该服务由第三方中转，弱网/上游聚合慢时经常读超时；归一成可重试的两类错误，
      // 避免把英文原文（The request timed out.）直接抛到界面上。
      const raw = error instanceof Error ? error.message : String(error);
      const timeout = /time(d)?\s*out|timeout/i.test(raw);
      throw new DreamforgeFailure(
        timeout ? '车端服务响应超时（网络较慢，已自动重试）' : '无法连接车端服务，请检查网络后重试',
        undefined, timeout ? 'timeout' : 'network',
      );
    }
    const status = Number(res._status) || 0;
    const error = record(res.error);
    if (status === 401 && authorized && retryOnAuth) {
      this.token = '';
      this.expiresAt = 0;
      return this.send(method, path, query, body, authorized, false);
    }
    if (status && (status < 200 || status >= 300)) {
      const code = text(error.code) ?? undefined;
      const message = text(error.message) ?? text(res.message) ?? '小零助手接口返回 ' + status;
      throw new DreamforgeFailure(message, status, code);
    }
    if (res._raw) throw new DreamforgeFailure('小零助手接口响应无法解析', status, 'bad_payload');
    // 逆向的字段都取自响应顶层；如果服务端改回 { code, data } 外层，这里兜底剥一层。
    const inner = record(res.data);
    if (Object.keys(inner).length && !['appToken', 'vehicles', 'items', 'sample', 'record'].some(key => key in res)) return inner;
    return res;
  }

  private mapVehicle(raw: Record<string, unknown>): DreamforgeVehicle {
    return {
      id: text(raw.id) ?? '',
      vin: text(raw.vin) ?? '',
      displayName: text(raw.displayName) ?? text(raw.title) ?? text(raw.plateNumber) ?? '',
      plateNumber: text(raw.plateNumber) ?? undefined,
      carType: text(raw.carType) ?? undefined,
      role: text(raw.role) ?? undefined,
      abilities: Array.isArray(raw.abilities) ? raw.abilities.map(a => String(a)) : undefined,
    };
  }

  /** GET /v1/vehicles —— 车辆列表（含 detail 段）。 */
  async listVehicles(cached = false): Promise<DreamforgeVehicle[]> {
    const res = await this.send('GET', '/v1/vehicles', cached ? { cached: 'true' } : undefined, undefined);
    const list = Array.isArray(res.vehicles) ? res.vehicles : [];
    this.vehicles = list.map(raw => this.mapVehicle(record(raw))).filter(v => !!v.id && !!v.vin);
    return this.vehicles;
  }

  /** 按 VIN 找 vehicleId；找不到时刷新一次列表。 */
  async vehicleIdForVin(vin: string): Promise<string> {
    const direct = this.vehicleIdCached(vin);
    if (direct) return direct;
    for (const vehicle of await this.listVehicles()) {
      if (vehicle.vin.toUpperCase() === vin.toUpperCase()) return vehicle.id;
    }
    throw new DreamforgeFailure('小零助手账号下没有这台车，请确认已在小零助手里添加该车辆');
  }

  /**
   * 只用本地已缓存的车辆表取 vehicleId（provider-session 已返回 vehicles）。
   * 同步、零请求：拿不到就返回空串，避免为了一个 id 再发一次网络请求。
   */
  vehicleIdCached(vin: string): string {
    if (!vin) return '';
    return this.vehicles.find(v => v.vin.toUpperCase() === vin.toUpperCase())?.id ?? '';
  }

  /**
   * GET /v1/vehicles/{id}/snapshot —— 车辆实时快照。
   * 逆向依据：q.E 中路径为 `/v1/vehicles/{vehicleId}/snapshot`，响应体顶层取 `sample` 段。
   * sample 里带 latitude / longitude / longtitude / address，是官方 signal 接口之外更精确的定位来源。
   */
  async snapshot(vehicleId: string): Promise<DreamforgeSnapshot> {
    const res = await this.send('GET', '/v1/vehicles/' + encodeURIComponent(vehicleId) + '/snapshot', undefined, undefined, true, true, 15_000);
    const sample = record(res.sample ?? res);
    const lat = num(pick(sample, 'latitude', 'lat'));
    const lon = num(pick(sample, 'longitude', 'longtitude', 'lon'));
    return {
      at: ms(pick(sample, 'vehicleTimeMs', 'timeMs', 'sampleTimeMs')) ?? Date.now(),
      lat: lat !== null && Math.abs(lat) <= 90 ? lat : null,
      lon: lon !== null && Math.abs(lon) <= 180 ? lon : null,
      address: text(sample.address) ?? undefined,
      soc: num(pick(sample, 'soc', 'reportedSoc')),
      rangeKm: num(pick(sample, 'estimatedRangeKm', 'cltcRangeKm', 'combinedRangeStandardKm', 'combinedRangeDynamicKm')),
      speedKmh: num(sample.speedKmh),
      gear: text(sample.gear),
      odometerKm: num(pick(sample, 'totalMileage', 'odometer')),
      charging: num(pick(sample, 'chgStatus', 'leapChargeState')),
      plugged: bool(pick(sample, 'leapGunConnected', 'chgPlugStatus')) ?? null,
      locked: (() => {
        const raw = num(pick(sample, 'lockStatus', 'doorsLockStatus', 'mainLockStatus'));
        return raw === null ? null : raw === 1;
      })(),
      insideTempC: num(sample.temperatureInCar),
      outsideTempC: num(sample.outdoorTemperatureC),
      raw: sample,
    };
  }

  /**
   * GET /v1/vehicles/{id}/trips —— 行程列表。
   * 逆向依据：q.O，固定 limit（App 内为 200），可选 cursor / startMs / endMs / status。
   */
  async trips(vehicleId: string, options: { limit?: number; cursor?: string; startMs?: number; endMs?: number; status?: string } = {}) {
    const query: Record<string, string> = { limit: String(options.limit ?? 200) };
    if (options.cursor) query.cursor = options.cursor;
    if (options.startMs) query.startMs = String(options.startMs);
    if (options.endMs) query.endMs = String(options.endMs);
    if (options.status) query.status = options.status;
    const res = await this.send('GET', '/v1/vehicles/' + encodeURIComponent(vehicleId) + '/trips', query, undefined);
    const items = Array.isArray(res.items) ? res.items.map(raw => this.mapTrip(record(raw))) : [];
    return { items, nextCursor: text(res.nextCursor) };
  }

  /**
   * 分页拉全部行程，最多 maxPages 页防止打爆。
   * 关键策略：首页必须成功；后续页失败时保留已拿到的记录并标记 partial，
   * 否则一次翻页超时会把整张列表打回「暂不可用」。
   */
  async allTrips(vehicleId: string, options: { startMs?: number; endMs?: number; maxPages?: number } = {}) {
    const out: DreamforgeTrip[] = [];
    let cursor: string | undefined;
    let partial = false;
    let degraded = false;
    const pages = options.maxPages ?? 2;
    for (let page = 0; page < pages; page += 1) {
      let chunk: { items: DreamforgeTrip[]; nextCursor: string | null };
      try {
        chunk = await this.trips(vehicleId, { cursor, startMs: options.startMs, endMs: options.endMs });
      } catch (error) {
        if (!out.length) throw error;
        degraded = true;
        break;
      }
      out.push(...chunk.items);
      if (!chunk.nextCursor) break;
      cursor = chunk.nextCursor;
      if (page === pages - 1) partial = true;
    }
    return { items: out, partial, degraded };
  }

  /** GET /v1/vehicles/{id}/trips/{tripId} —— 行程详情（含 gaps / detailsState）。 */
  async tripDetail(vehicleId: string, tripId: string) {
    const res = await this.send('GET', '/v1/vehicles/' + encodeURIComponent(vehicleId) + '/trips/' + encodeURIComponent(tripId),
      undefined, undefined);
    return {
      record: this.mapTrip(record(res.record ?? res)),
      detailsState: text(res.detailsState),
      detailsTruncated: bool(res.detailsTruncated),
      retentionCutoffMs: ms(res.detailRetentionCutoffMs),
      raw: res,
    };
  }

  /**
   * GET /v1/vehicles/{id}/trips/{tripId}/points —— 行程轨迹点。
   * 逆向依据：q.R，路径固定 `/points?limit=1000`，cursor 需 URL 编码后追加 `&cursor=`。
   */
  async tripPoints(vehicleId: string, tripId: string, cursor?: string): Promise<DreamforgePointsPage> {
    const query: Record<string, string> = { limit: '1000' };
    if (cursor) query.cursor = cursor;
    const res = await this.send('GET',
      '/v1/vehicles/' + encodeURIComponent(vehicleId) + '/trips/' + encodeURIComponent(tripId) + '/points',
      query, undefined);
    const items = Array.isArray(res.items) ? res.items : [];
    return {
      points: items.map(raw => this.mapPoint(record(raw))).filter(p => p.lat !== null && p.lon !== null),
      nextCursor: text(res.nextCursor),
      truncated: bool(res.detailsTruncated) ?? false,
      retentionCutoffMs: ms(res.detailRetentionCutoffMs),
    };
  }

  /** 拉全一条行程的全部轨迹点（最多 10 页 ≈ 1 万点）。 */
  async allTripPoints(vehicleId: string, tripId: string) {
    const out: DreamforgeTripPoint[] = [];
    let cursor: string | undefined;
    let truncated = false;
    for (let page = 0; page < 10; page += 1) {
      const chunk = await this.tripPoints(vehicleId, tripId, cursor);
      out.push(...chunk.points);
      truncated = truncated || chunk.truncated;
      if (!chunk.nextCursor) break;
      cursor = chunk.nextCursor;
    }
    return { points: out, truncated };
  }

  /** GET /v1/vehicles/{id}/trips/deletions —— 云端删除记录（用于本地同步）。 */
  async tripDeletions(vehicleId: string, cursor?: string) {
    const res = await this.send('GET', '/v1/vehicles/' + encodeURIComponent(vehicleId) + '/trips/deletions',
      cursor ? { cursor } : undefined, undefined);
    const items = Array.isArray(res.items) ? res.items : [];
    return { ids: items.map(item => text(record(item).id)).filter((id): id is string => !!id), nextCursor: text(res.nextCursor) };
  }

  /**
   * GET /v1/vehicles/{id}/charges —— 充电记录列表。
   * 逆向依据：q.K，固定 limit（App 内为 200），cursor 需 URL 编码。
   */
  async charges(vehicleId: string, options: { limit?: number; cursor?: string } = {}) {
    const query: Record<string, string> = { limit: String(options.limit ?? 200) };
    if (options.cursor) query.cursor = options.cursor;
    const res = await this.send('GET', '/v1/vehicles/' + encodeURIComponent(vehicleId) + '/charges', query, undefined);
    const items = Array.isArray(res.items) ? res.items.map(raw => this.mapCharge(record(raw))) : [];
    return { items, nextCursor: text(res.nextCursor) };
  }

  /** 分页拉全部充电记录，最多 maxPages 页；同 allTrips，后续页失败保留已有结果。 */
  async allCharges(vehicleId: string, options: { maxPages?: number } = {}) {
    const out: DreamforgeCharge[] = [];
    let cursor: string | undefined;
    let partial = false;
    let degraded = false;
    const pages = options.maxPages ?? 2;
    for (let page = 0; page < pages; page += 1) {
      let chunk: { items: DreamforgeCharge[]; nextCursor: string | null };
      try {
        chunk = await this.charges(vehicleId, { cursor });
      } catch (error) {
        if (!out.length) throw error;
        degraded = true;
        break;
      }
      out.push(...chunk.items);
      if (!chunk.nextCursor) break;
      cursor = chunk.nextCursor;
      if (page === pages - 1) partial = true;
    }
    return { items: out, partial, degraded };
  }

  /**
   * GET /v1/vehicles/{id}/charges/{chargeId} —— 单次充电详情。
   * 逆向依据：q.J，固定 `?includePoints=false`，曲线点走 /points 单独拉。
   */
  async chargeDetail(vehicleId: string, chargeId: string) {
    const res = await this.send('GET', '/v1/vehicles/' + encodeURIComponent(vehicleId) + '/charges/' + encodeURIComponent(chargeId),
      { includePoints: 'false' }, undefined);
    return {
      record: this.mapCharge(record(res.record ?? res)),
      detailsState: text(res.detailsState),
      detailsTruncated: bool(res.detailsTruncated),
      retentionCutoffMs: ms(res.detailRetentionCutoffMs),
      raw: res,
    };
  }

  /**
   * GET /v1/vehicles/{id}/charges/{chargeId}/points —— 充电曲线点。
   * 逆向依据：q.L，路径固定 `/points?limit=1000`，cursor 需 URL 编码后追加 `&cursor=`。
   */
  async chargePoints(vehicleId: string, chargeId: string, cursor?: string): Promise<DreamforgeChargePointsPage> {
    const query: Record<string, string> = { limit: '1000' };
    if (cursor) query.cursor = cursor;
    const res = await this.send('GET',
      '/v1/vehicles/' + encodeURIComponent(vehicleId) + '/charges/' + encodeURIComponent(chargeId) + '/points',
      query, undefined);
    const items = Array.isArray(res.items) ? res.items : [];
    return {
      points: items.map(raw => this.mapChargePoint(record(raw))),
      nextCursor: text(res.nextCursor),
      truncated: bool(res.detailsTruncated) ?? false,
      retentionCutoffMs: ms(res.detailRetentionCutoffMs),
    };
  }

  /** 拉全一次充电的全部曲线点（最多 10 页 ≈ 1 万点）。 */
  async allChargePoints(vehicleId: string, chargeId: string) {
    const out: DreamforgeChargePoint[] = [];
    let cursor: string | undefined;
    let truncated = false;
    for (let page = 0; page < 10; page += 1) {
      const chunk = await this.chargePoints(vehicleId, chargeId, cursor);
      out.push(...chunk.points);
      truncated = truncated || chunk.truncated;
      if (!chunk.nextCursor) break;
      cursor = chunk.nextCursor;
    }
    return { points: out, truncated };
  }

  private mapTrip(raw: Record<string, unknown>): DreamforgeTrip {
    const start = ms(raw.startAtMs) ?? 0;
    const end = ms(raw.endAtMs);
    const durationMs = num(raw.durationMs);
    return {
      id: text(raw.id) ?? '',
      status: text(raw.status) ?? 'unknown',
      startedAt: start,
      endedAt: end,
      distanceKm: num(raw.distanceKm),
      durationMin: durationMs !== null && durationMs > 0 ? durationMs / 60_000
        : end !== null && start > 0 ? (end - start) / 60_000 : null,
      startSoc: num(raw.startSoc),
      endSoc: num(raw.endSoc),
      startRangeKm: num(pick(raw, 'startRangeKm', 'startCltcRangeKm')),
      endRangeKm: num(pick(raw, 'endRangeKm', 'endCltcRangeKm')),
      startLat: num(raw.startLat),
      startLon: num(raw.startLon),
      endLat: num(raw.endLat),
      endLon: num(raw.endLon),
      coordinateSystem: text(raw.coordinateSystem),
      pointsCount: num(raw.pointsCount),
      maxSpeedKmh: num(raw.maxSpeedKmh),
      energyKwh: num(raw.energyKwh),
      consumedKwh: num(raw.consumedKwh),
      recoveredKwh: num(raw.recoveredKwh),
      startOdometerKm: num(raw.startTotalMileageKm),
      endReason: text(raw.endReason),
      raw,
    };
  }

  private mapPoint(raw: Record<string, unknown>): DreamforgeTripPoint {
    return {
      at: ms(raw.timeMs) ?? 0,
      lat: num(raw.lat),
      lon: num(raw.lon),
      soc: num(raw.soc),
      speedKmh: num(raw.speedKmh),
      gear: text(raw.gear),
      powerKw: num(raw.powerKw),
      rangeKm: num(pick(raw, 'cltcRangeKm', 'combinedRangeKm')),
      breakBefore: bool(raw.breakBefore) === true,
    };
  }

  private mapCharge(raw: Record<string, unknown>): DreamforgeCharge {
    return {
      id: text(raw.id) ?? '',
      status: text(raw.status) ?? 'unknown',
      startedAt: ms(raw.startAtMs) ?? 0,
      endedAt: ms(raw.endAtMs),
      energyKwh: num(raw.energyKwh),
      startSoc: num(raw.startSoc),
      endSoc: num(raw.endSoc),
      startRangeKm: num(raw.startRangeKm),
      endRangeKm: num(raw.endRangeKm),
      startCltcRangeKm: num(raw.startCltcRangeKm),
      endCltcRangeKm: num(raw.endCltcRangeKm),
      lat: num(pick(raw, 'lat', 'latitude', 'startLat')),
      lon: num(pick(raw, 'lon', 'lng', 'longitude', 'longtitude', 'startLon')),
      pointsCount: num(raw.pointsCount),
      knownChargingDurationMs: ms(raw.knownChargingDurationMs),
      distanceSinceLastChargeKm: num(raw.distanceSinceLastChargeKm),
      startOdometerKm: num(raw.startTotalMileageKm),
      previousTotalMileageKm: num(raw.previousTotalMileageKm),
      observationCoverage: num(raw.observationCoverage),
      energyCoverage: num(raw.energyCoverage),
      lastObservedAtMs: ms(raw.lastObservedAtMs),
      raw,
    };
  }

  private mapChargePoint(raw: Record<string, unknown>): DreamforgeChargePoint {
    return {
      at: ms(raw.timeMs) ?? 0,
      soc: num(raw.soc),
      powerKw: num(raw.powerKw),
      voltageV: num(raw.voltageV),
      currentA: num(raw.currentA),
      rangeKm: num(raw.rangeKm),
      cltcRangeKm: num(raw.cltcRangeKm),
      minBatteryTempC: num(raw.minBatteryTempC),
      lat: num(raw.lat),
      lon: num(raw.lon),
      breakBefore: bool(raw.breakBefore) === true,
    };
  }
}
