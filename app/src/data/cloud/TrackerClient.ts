/**
 * 自建轨迹服务（lpauto-tracker）客户端。
 *
 * 服务端接口（Base URL 由用户在设置页填写，请求头 X-Tracker-Secret）：
 *   GET  /health                健康检查（免鉴权）
 *   GET  /api/status            会话 / 采集器 / 存储总状态
 *   GET  /api/sync/bootstrap    首屏同步包：行程列表 + 实时车况（limit ≤ 250）
 *   GET  /api/tracks?trip_id=   单次行程轨迹点（GCJ02，limit 5000）
 *   POST /api/session/import    导入零跑凭据（raw_auth 支持 JSON：accountId/token/refreshToken + newAuth）
 *
 * 小零助手云端接口已全部移除，本文件是行程/轨迹/实时位置的唯一第三方来源。
 */
import { readSetting, saveSetting } from '../localDatabase';
import { requestJson } from './liveHttp';
import type { AccountLogin, CarLogin } from './LiveClient';

export const TRACKER_DEFAULT_URL = '';
export const TRACKER_DEFAULT_SECRET = '';
const CONFIG_KEY = 'tracker';

export interface TrackerConfig {
  url: string;
  secret: string;
  /** 打开 App 时自动把本机零跑登录凭据同步到轨迹服务。 */
  autoSync: boolean;
}

export interface TrackerServerStatus {
  version: string;
  session: {
    loggedIn: boolean;
    vinMasked: string;
    carType: string;
    nickname: string;
    accessTokenExpiresAtMs: number;
    vehicleCount: number;
  };
  poller: {
    running: boolean;
    paused: boolean;
    lastPollMs: number;
    lastError: string;
    nextIntervalSec: number;
  };
  storage: Record<string, unknown>;
}

export class TrackerFailure extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) { super(message); }
}

function normalizeUrl(value: string): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'http://' + raw;
  return withScheme.replace(/\/+$/, '');
}

let cached: TrackerConfig | null = null;
const listeners = new Set<() => void>();

/** 读取轨迹服务配置（无内置默认值，地址与密钥由用户自行填写并保存在本机）。返回稳定引用，可给 useSyncExternalStore 使用。 */
export function readTrackerConfig(): TrackerConfig {
  if (!cached) {
    const saved = readSetting<Partial<TrackerConfig> | null>(CONFIG_KEY, null);
    cached = saved == null
      ? { url: '', secret: '', autoSync: true }
      : { url: normalizeUrl(saved.url ?? ''), secret: String(saved.secret ?? '').trim(), autoSync: saved.autoSync !== false };
  }
  return cached;
}

export function saveTrackerConfig(patch: Partial<TrackerConfig>): TrackerConfig {
  const current = readTrackerConfig();
  const next: TrackerConfig = {
    url: patch.url !== undefined ? normalizeUrl(patch.url) : current.url,
    secret: patch.secret !== undefined ? String(patch.secret).trim() : current.secret,
    autoSync: patch.autoSync !== undefined ? !!patch.autoSync : current.autoSync,
  };
  cached = next;
  try { saveSetting(CONFIG_KEY, next); } catch { /* 存储不可用时至少保留本次会话内配置。 */ }
  for (const listener of listeners) listener();
  return next;
}

export function subscribeTrackerConfig(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 查询键指纹：地址或密钥变化后自动重新拉取。 */
export function trackerConfigKey(config: TrackerConfig): string {
  return config.url + '|' + config.secret.length + '|' + config.secret.slice(-4);
}

export function trackerErrorMessage(error: unknown, fallback = '轨迹服务暂不可用'): string {
  if (error instanceof TrackerFailure) return error.message;
  if (error instanceof Error) return error.message;
  return fallback;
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
  if (['true', '1', 'yes', 'on', 'open'].includes(s)) return true;
  if (['false', '0', 'no', 'off', 'closed'].includes(s)) return false;
  return null;
}

function hexToBase64(hex: string): string {
  const clean = String(hex ?? '').replace(/[^0-9a-f]/gi, '');
  let binary = '';
  for (let i = 0; i + 1 < clean.length; i += 2) binary += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
  return btoa(binary);
}

/**
 * 用 App 当前零跑登录会话拼出服务端 /api/session/import 接受的 raw_auth。
 * - 顶层 accountId / token / refreshToken：旧凭据（服务端拿它向零跑换新的车端网关令牌）；
 * - newAuth：当前已登录的车端 accessToken + signKeyBase64（hex 密钥的原始字节 base64），
 *   旧 token 过期时服务端可直接沿用，不再需要手机号短信。
 */
export function trackerRawAuth(account: AccountLogin, car: CarLogin, deviceId: string, vin: string): string {
  return JSON.stringify({
    accountId: account.userId,
    token: account.token,
    refreshToken: account.refreshToken ?? '',
    tokenExpired: '21600',
    phone: account.phone ?? '',
    deviceID: deviceId,
    newAuth: {
      accountId: account.userId,
      accessToken: car.accessToken,
      refreshToken: car.refreshToken ?? '',
      signKeyBase64: hexToBase64(car.hkdfKeyHex),
      accessTokenExpiresAt: car.expiresAt,
    },
    vin,
    source: 'leapmore',
  });
}

export class TrackerClient {
  private readonly base: string;

  constructor(private readonly config: TrackerConfig) {
    this.base = normalizeUrl(config.url);
  }

  private async send(method: string, path: string, options: {
    query?: Record<string, string | number | undefined>;
    body?: unknown;
    auth?: boolean;
    timeoutMs?: number;
  } = {}): Promise<Record<string, unknown>> {
    if (!this.base) throw new TrackerFailure('请先填写轨迹服务地址', undefined, 'config');
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.auth !== false) {
      if (!this.config.secret) throw new TrackerFailure('请先填写轨迹服务密钥', undefined, 'config');
      headers['X-Tracker-Secret'] = this.config.secret;
    }
    if (options.body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
    const query = options.query
      ? Object.entries(options.query)
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(String(value)))
        .join('&')
      : '';
    let res: Record<string, unknown>;
    try {
      res = await requestJson(method, this.base + path + (query ? '?' + query : ''), {
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        timeoutMs: options.timeoutMs ?? 15_000,
      });
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const timedOut = /time(d)?\s*out|timeout|timed out/i.test(raw);
      throw new TrackerFailure(
        timedOut ? '轨迹服务响应超时，请稍后重试' : '无法连接轨迹服务，请检查服务地址与网络',
        undefined, timedOut ? 'timeout' : 'network',
      );
    }
    const status = Number(res._status) || 0;
    if (status === 401) throw new TrackerFailure('轨迹服务密钥不正确（401）', status, 'unauthorized');
    if (status === 429) throw new TrackerFailure('轨迹服务认证失败次数过多，已被临时锁定（429），请稍后再试', status, 'rate_limited');
    if (status === 413) throw new TrackerFailure('请求内容超出轨迹服务大小限制（413）', status, 'too_large');
    if (status && (status < 200 || status >= 300)) {
      const detail = text(res.detail) ?? text(res.message) ?? text(res.error);
      throw new TrackerFailure(detail ? '轨迹服务返回：' + detail : '轨迹服务返回错误 ' + status, status, 'http_' + status);
    }
    if (res._raw) throw new TrackerFailure('轨迹服务响应无法解析', status, 'bad_payload');
    return res;
  }

  /** GET /health：免鉴权连通性测试。 */
  async health(): Promise<{ status: string; service: string; version: string }> {
    const res = await this.send('GET', '/health', { auth: false, timeoutMs: 8_000 });
    return { status: text(res.status) ?? '', service: text(res.service) ?? 'tracker', version: text(res.version) ?? '' };
  }

  /** GET /api/status：服务端零跑会话与采集器状态。 */
  async status(): Promise<TrackerServerStatus> {
    const res = await this.send('GET', '/api/status', { timeoutMs: 12_000 });
    const session = record(res.session);
    const poller = record(res.poller);
    return {
      version: text(res.server_version) ?? '',
      session: {
        loggedIn: bool(session.logged_in) === true,
        vinMasked: text(session.vin_masked) ?? '',
        carType: text(session.car_type) ?? '',
        nickname: text(session.nickname) ?? '',
        accessTokenExpiresAtMs: num(session.access_token_expires_at_ms) ?? 0,
        vehicleCount: num(session.vehicle_count) ?? 0,
      },
      poller: {
        running: bool(poller.running) === true,
        paused: bool(poller.paused) === true,
        lastPollMs: num(poller.last_poll_ms) ?? 0,
        lastError: text(poller.last_error) ?? '',
        nextIntervalSec: num(poller.next_interval_sec) ?? 0,
      },
      storage: record(res.storage),
    };
  }

  /** GET /api/sync/bootstrap：一次拿到行程列表与实时车况。 */
  async bootstrap(limit = 250): Promise<{ vin: string; trips: Record<string, unknown>[]; liveVehicle: Record<string, unknown> | null }> {
    const res = await this.send('GET', '/api/sync/bootstrap', {
      query: { limit: Math.max(1, Math.min(250, Math.round(limit))) },
      timeoutMs: 20_000,
    });
    return {
      vin: text(res.vin) ?? '',
      trips: Array.isArray(res.trips) ? res.trips.map(record) : [],
      liveVehicle: res.live_vehicle && typeof res.live_vehicle === 'object' ? record(res.live_vehicle) : null,
    };
  }

  /** GET /api/trips：行程列表（含实时车况）。 */
  async trips(limit = 200): Promise<{ trips: Record<string, unknown>[]; liveVehicle: Record<string, unknown> | null }> {
    const res = await this.send('GET', '/api/trips', {
      query: { limit: Math.max(1, Math.min(500, Math.round(limit))) },
      timeoutMs: 20_000,
    });
    return {
      trips: Array.isArray(res.trips) ? res.trips.map(record) : [],
      liveVehicle: res.live_vehicle && typeof res.live_vehicle === 'object' ? record(res.live_vehicle) : null,
    };
  }

  /** GET /api/tracks?trip_id=：单次行程全部轨迹点。 */
  async tracks(tripId: number): Promise<Record<string, unknown>[]> {
    const res = await this.send('GET', '/api/tracks', { query: { trip_id: Math.round(tripId) }, timeoutMs: 20_000 });
    return Array.isArray(res.points) ? res.points.map(record) : [];
  }

  /** POST /api/session/import：把 App 当前零跑会话送到服务端用于后台采集。 */
  async importSession(rawAuth: string, phone: string, vin: string): Promise<{ ok: boolean }> {
    const res = await this.send('POST', '/api/session/import', {
      body: { raw_auth: rawAuth, phone: phone || '', vin: vin || '' },
      timeoutMs: 40_000,
    });
    return { ok: bool(res.ok) !== false };
  }

  /** POST /api/poll/once：让服务端立刻采集一次（手动刷新时可选）。 */
  async pollOnce(): Promise<void> {
    await this.send('POST', '/api/poll/once', { timeoutMs: 20_000 });
  }
}
