/**
 * 小零助手（dreamforge）会话管理。
 *
 * 设计要点：
 * - 不复用官方 H5/公众号任何通道，仅用 LeapMore 已有的官方账号 + 车端凭据调用第三方只读接口。
 * - appToken 与手机号一起存放在设备安全存储；手机号仅用于换取会话，不进入 UI 与日志。
 * - 所有失败都降级为「不可用」，绝不阻断官方控车与车况链路。
 */
import { APP_SUBVERSION, APP_VERSION } from '../../data/cloud/liveCrypto';
import { DreamforgeClient, DreamforgeFailure } from '../../data/cloud/DoubleRainbow';
import type { DreamforgeCredentials } from '../../data/cloud/DoubleRainbow';
import type { AccountLogin, CarLogin } from '../../data/cloud/LiveClient';
import { secureGet, secureRemove, secureSet } from '../../platform/secure';

const phoneKey = 'leapmotor-dreamforge-phone';
const cacheKey = 'leapmotor-dreamforge-session';

type CachedSession = { userId: string; accountToken: string; carToken: string; at: number };

let client: DreamforgeClient | null = null;
let clientKey = '';
let lastError = '';

/** 是否已具备换取会话所需的全部材料。 */
export function canUseDreamforge(account?: AccountLogin | null, car?: CarLogin | null) {
  return !!account?.token && !!account.userId && !!car?.accessToken && !!car?.hkdfKeyHex;
}

export async function readDreamforgePhone(): Promise<string> {
  const saved = await secureGet<string>(phoneKey);
  return typeof saved === 'string' ? saved.replace(/\D/g, '') : '';
}

export async function saveDreamforgePhone(phone: string): Promise<string> {
  const digits = phone.replace(/\D/g, '');
  if (!/^1\d{10}$/.test(digits)) throw new Error('请输入 11 位手机号');
  await secureSet(phoneKey, digits);
  resetDreamforge();
  return digits;
}

export async function forgetDreamforgePhone(): Promise<void> {
  resetDreamforge();
  await secureRemove(phoneKey);
  await secureRemove(cacheKey);
}

export function resetDreamforge() {
  client = null;
  clientKey = '';
  lastError = '';
}

export function dreamforgeError() {
  return lastError;
}

/**
 * 取得可用客户端。
 * 凭据完全来自官方登录结果，无需用户再次授权；手机号缺失时抛错由 UI 引导补录。
 */
export async function dreamforgeClient(account: AccountLogin, car: CarLogin, deviceId: string): Promise<DreamforgeClient> {
  if (!canUseDreamforge(account, car)) throw new DreamforgeFailure('当前会话缺少换取行程服务所需的凭据，请重新登录');
  const phone = (account.phone ? account.phone.replace(/\D/g, '') : '') || await readDreamforgePhone();
  if (!/^1\d{10}$/.test(phone)) throw new DreamforgeFailure('需要一次手机号用于换取行程服务会话', undefined, 'phone_required');
  const key = [account.userId, account.token, car.accessToken, phone].join('|');
  if (client && clientKey === key) return client;
  const credentials: DreamforgeCredentials = {
    phone,
    accountId: account.userId,
    oldToken: account.token,
    oldRefreshToken: account.refreshToken,
    accessToken: car.accessToken,
    gatewayRefreshToken: car.refreshToken,
    // 车端 hkdf 密钥与第三方服务要求的 signKeyHex 是同一份材料（r2 XOR r3 XOR JWT 签名段）。
    signKeyHex: car.hkdfKeyHex,
    deviceId,
    version: APP_VERSION,
    subversion: APP_SUBVERSION,
    expiresAtMs: car.expiresAt,
  };
  const created = new DreamforgeClient(credentials);
  client = created;
  clientKey = key;
  lastError = '';
  await secureSet(cacheKey, { userId: account.userId, accountToken: account.token, carToken: car.accessToken, at: Date.now() } satisfies CachedSession);
  return created;
}

export async function cachedDreamforgeSession(): Promise<CachedSession | null> {
  return (await secureGet<CachedSession>(cacheKey)) ?? null;
}
