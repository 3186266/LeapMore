import md5 from 'blueimp-md5';
import {
  base64Of, bytesOfBase64, concatBytes, decodeLE, encodeLE, fromUtf8, sessionDecrypt, sessionEncrypt, utf8,
  type DigitalKeyCertificate, type DigitalKeySession,
} from './crypto';

/**
 * 零跑 T03 蓝牙数字钥匙协议（从官方 APK 逆向）：
 *  - 服务 FFF0，特征 FFF1（Notify + Write with response）；
 *  - 广播厂商数据 company id 0xAAFF（LE 字节 FF AA），其后前 8 字节为 MD5(VIN).hex[8..16] 的 ASCII；
 *  - 请求：AA AE | LE2(payloadLen) | LE4(sessionId) | clientPub65 | Base64(CBC(LE4(jsonLen) || json))
 *  - 响应：AA AF | LE4(payloadLen) | payload；payload 为 Base64(CBC(LE4(jsonLen) || json)) 或直接 JSON；
 *  - 每次指令新建一次临时会话（随机 sessionId + 临时 ECDH/SM2 密钥），密钥派生与 FFFE 协议相同。
 */

export interface T03Action {
  key: string;
  value: string;
  label: string;
}

export const T03_ACTIONS = {
  unlock: { key: 'lockCtrl', value: 'unlock', label: '解锁' },
  lock: { key: 'lockCtrl', value: 'lock', label: '上锁' },
  find: { key: 'cartracking', value: 'true', label: '寻车' },
  trunk: { key: 'trunklockCtrl', value: 'true', label: '后备箱' },
} as const;

export type T03ActionName = keyof typeof T03_ACTIONS;

/** 广播中 8 字节 VIN 标签：MD5(trim(VIN)).hex[8..16]（ASCII）。 */
export function t03VinTag(vin: string): string {
  return md5(vin.trim()).slice(8, 16);
}

/** 判断广播厂商数据是否匹配当前车辆 VIN。CoreBluetooth 的 manufacturerData 含 2 字节 company id。 */
export function t03MatchesManufacturerData(vin: string, manufacturerBase64?: string | null): boolean {
  const cleanVin = vin.trim();
  if (!cleanVin || !manufacturerBase64) return false;
  let raw: Uint8Array;
  try { raw = bytesOfBase64(manufacturerBase64); } catch { return false; }
  if (raw.length < 10) return false;
  const tag = t03VinTag(cleanVin);
  const hit = (offset: number) => offset + 8 <= raw.length && fromUtf8(raw.slice(offset, offset + 8)) === tag;
  // [FF AA] + 8 字节标签；兼容去掉 company id 或带额外前缀的广播格式。
  return hit(2) || hit(0) || hit(4);
}

/** ctlcode = MD5(车辆操作密码).hex[8..24]。 */
export function t03Ctlcode(pin: string): string {
  return md5(pin).slice(8, 24);
}

/** keyString：证书 plainText 分号数组；长度 >= 4 时把 [1] 替换为 accountId、[2] 替换为 deviceId。 */
export function t03KeyString(cert: DigitalKeyCertificate, accountId: string, deviceId: string): string {
  const parts = cert.plainText.split(';');
  if (parts.length >= 4) {
    parts[1] = accountId;
    parts[2] = deviceId;
  }
  return parts.join(';');
}

export interface T03RequestInput {
  action: T03ActionName;
  cert: DigitalKeyCertificate;
  accountId: string;
  deviceId: string;
  pin: string;
  now?: number;
}

/** 与 APK r0.a + BluetoothTransparentConfig.Companion.c 对齐：所有字段值均为 JSON 字符串。 */
export function buildT03RequestJson(input: T03RequestInput): string {
  const action = T03_ACTIONS[input.action];
  const payload: Record<string, string> = {
    operation: 'appcontrol',
    carID: input.cert.vin.trim(),
    device_type: 'phone',
    key: action.key,
    value: action.value,
    ctlcode: t03Ctlcode(input.pin),
    ctltime: String(input.now ?? Date.now()),
    keyString: t03KeyString(input.cert, input.accountId, input.deviceId),
    signKey: input.cert.signResult,
  };
  return JSON.stringify(payload);
}

/** 构造 T03 握手+指令合并帧：AA AE | LE2(69 + b64Len) | LE4(sessionId) | clientPub65 | Base64(encrypt(LE4(jsonLen) || json))。 */
export async function encodeT03RequestFrame(session: DigitalKeySession, json: string): Promise<Uint8Array> {
  const body = utf8(json);
  const plain = concatBytes(encodeLE(body.length, 4), body);
  const cipher = await sessionEncrypt(session, plain);
  const b64 = utf8(base64Of(cipher));
  const payloadLen = 69 + b64.length;
  if (payloadLen > 0xffff) throw new Error('T03 指令帧过长');
  return concatBytes(
    [0xaa, 0xae],
    encodeLE(payloadLen, 2),
    encodeLE(session.sessionId >>> 0, 4),
    session.clientPublicKey65,
    b64,
  );
}

/** 车端通知组帧：AA AF | LE4(payloadLen) | payload。 */
export class T03FrameBuffer {
  private buffer = new Uint8Array(0);

  reset() { this.buffer = new Uint8Array(0); }

  appendAndExtract(chunk: Uint8Array): Uint8Array[] {
    if (chunk.length > 65536) throw new Error('T03 通知分片超出上限');
    const data = concatBytes(this.buffer, chunk);
    const out: Uint8Array[] = [];
    let pos = 0;
    while (data.length - pos >= 2) {
      if (!(data[pos] === 0xaa && data[pos + 1] === 0xaf)) { pos += 1; continue; }
      if (data.length - pos < 6) break;
      const len = decodeLE(data.subarray(pos + 2, pos + 6));
      if (!(len > 0 && len <= 65536)) { pos += 1; continue; }
      if (data.length - pos < len + 6) break;
      out.push(data.slice(pos + 6, pos + 6 + len));
      pos += len + 6;
    }
    this.buffer = pos >= data.length ? new Uint8Array(0) : data.slice(pos);
    if (this.buffer.length === 1 && this.buffer[0] !== 0xaa) this.buffer = new Uint8Array(0);
    if (this.buffer.length > 65536) throw new Error('T03 帧重组缓冲区溢出');
    return out;
  }
}

export interface T03Response {
  ok: boolean;
  operation: string;
  response: string;
  raw: Record<string, unknown>;
}

function extractJsonBytes(plain: Uint8Array): Uint8Array {
  if (plain.length === 0) throw new Error('T03 响应为空');
  if (plain[0] === 0x7b) return plain; // 直接以 '{' 开头
  if (plain.length >= 4) {
    const len = decodeLE(plain.subarray(0, 4));
    if (len > 0 && len <= plain.length - 4) return plain.slice(4, 4 + len);
  }
  let start = -1;
  let end = -1;
  for (let i = 0; i < plain.length; i++) if (plain[i] === 0x7b) { start = i; break; }
  for (let i = plain.length - 1; i >= 0; i--) if (plain[i] === 0x7d) { end = i; break; }
  if (start >= 0 && end > start) return plain.slice(start, end + 1);
  throw new Error('T03 响应 JSON 无效');
}

/** 解密并解析一条 T03 响应 payload（AA AF 帧的 payload 部分）。 */
export async function decodeT03Response(payload: Uint8Array, session: DigitalKeySession): Promise<T03Response> {
  const text = fromUtf8(payload).trim();
  if (!text) throw new Error('T03 响应密文为空');
  const cipher = bytesOfBase64(text);
  const plain = await sessionDecrypt(session, cipher);
  const parsed = JSON.parse(fromUtf8(extractJsonBytes(plain))) as Record<string, unknown>;
  const operation = typeof parsed.operation === 'string' ? parsed.operation : '';
  const rawResponse = parsed.response;
  const response = rawResponse === null || rawResponse === undefined ? '' : String(rawResponse);
  return { ok: operation === 'appcontrol' && response === '1', operation, response, raw: parsed };
}
