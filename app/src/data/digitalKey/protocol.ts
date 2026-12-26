import {
  base64Of, bytesOfBase64, bytesOfHex, concatBytes, crc8, encodeLE, fromUtf8, hexOf, sessionDecrypt,
  sessionDigest, sessionEncrypt, utf8,
  type DigitalKeyCertificate, type DigitalKeySession, type KeyType,
} from './crypto';

export const BLE_SERVICE_UUID = '0000fffe-0000-1000-8000-00805f9b34fb';
export const BLE_CHARACTERISTIC_UUID = '0000fff2-0000-1000-8000-00805f9b34fb';
/** 与 APK/官方协议一致：1=解锁，2=上锁，3=同步无感配置 */
export const BLE_COMMAND = { unlock: 1, lock: 2, syncPassiveConfig: 3 } as const;

export interface BleCalibration {
  distanceCalibration: number;
  coefficientHundredths: number;
  unlockCalibration: number;
  lockCalibration: number;
}

export interface BlePassiveConfiguration {
  enabled: boolean;
  autoUnlock: boolean;
  autoLock: boolean;
  buttonEnabled: boolean;
  calibration: BleCalibration;
}

export const DEFAULT_CALIBRATION: BleCalibration = {
  distanceCalibration: 56,
  coefficientHundredths: 200,
  unlockCalibration: 8,
  lockCalibration: 16,
};

export const DEFAULT_PASSIVE_CONFIG: BlePassiveConfiguration = {
  enabled: true,
  autoUnlock: false,
  autoLock: false,
  buttonEnabled: false,
  calibration: { ...DEFAULT_CALIBRATION },
};

export function clampCalibration(value: BleCalibration): BleCalibration {
  const clamp = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(Number.isFinite(n) ? n : 0)));
  return {
    distanceCalibration: clamp(value.distanceCalibration, 255),
    coefficientHundredths: clamp(value.coefficientHundredths, 65535),
    unlockCalibration: clamp(value.unlockCalibration, 255),
    lockCalibration: clamp(value.lockCalibration, 255),
  };
}

export function calibrationText(calibration: BleCalibration): string {
  const c = clampCalibration(calibration);
  const whole = Math.floor(c.coefficientHundredths / 100);
  const frac = String(c.coefficientHundredths % 100).padStart(2, '0');
  return `${c.distanceCalibration};${whole}.${frac};${String(c.unlockCalibration).padStart(2, '0')};${String(c.lockCalibration).padStart(2, '0')}`;
}

/** 认证帧里的 4 个开关字节（与 APK BluetoothPassiveConfiguration.flags/authenticationFields 对齐） */
export function switchFlags(config: BlePassiveConfiguration, protocolMinor: number): number[] {
  const enabled = config.enabled;
  const b0 = enabled ? 1 : 0;
  const b1 = enabled && config.autoLock ? 1 : 0;
  const b2 = enabled && config.autoUnlock ? 1 : 0;
  const b3 = enabled && protocolMinor >= 9 && config.buttonEnabled ? 1 : 0;
  return [b0, b1, b2, b3];
}

/** 与 APK BluetoothPassiveConfiguration.encoded(minor) 对齐：minor<9 为 7 字节，minor>=9 为 9 字节。 */
export function passiveConfigPayload(config: BlePassiveConfiguration, protocolMinor: number): Uint8Array {
  const c = clampCalibration(config.calibration);
  const bytes = [
    c.distanceCalibration & 0xff,
    c.coefficientHundredths & 0xff,
    (c.coefficientHundredths >> 8) & 0xff,
    c.unlockCalibration & 0xff,
    c.lockCalibration & 0xff,
    config.enabled ? 1 : 0,
    config.enabled && config.autoLock ? 1 : 0,
  ];
  if (protocolMinor < 9) return new Uint8Array(bytes);
  bytes.push(config.enabled && config.autoUnlock ? 1 : 0, config.enabled && config.buttonEnabled ? 1 : 0);
  return new Uint8Array(bytes);
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** 常规加密业务控制帧 0xAA 0xAB */
export async function encodeCommandFrame(
  session: DigitalKeySession, command: number, payload?: Uint8Array, unixSeconds = nowSeconds(),
): Promise<Uint8Array> {
  const body = concatBytes(encodeLE(unixSeconds, 8), [command & 0xff], payload ?? []);
  const crcBody = concatBytes([crc8(body)], body);
  const cipher = await sessionEncrypt(session, crcBody);
  const b64 = utf8(base64Of(cipher));
  return concatBytes([0xaa, 0xab], encodeLE(b64.length, 4), b64);
}

/** 首次完整认证帧 0xAA 0xAE */
export async function encodeAuthFrame(
  session: DigitalKeySession,
  certificate: DigitalKeyCertificate,
  accountId: string,
  deviceId: string,
  configuration: BlePassiveConfiguration = DEFAULT_PASSIVE_CONFIG,
  protocolMinor = 8,
  unixSeconds = nowSeconds(),
): Promise<Uint8Array> {
  const parts = certificate.plainText.split(';');
  if (parts.length < 6) throw new Error('证书 plainText 字段不足 6 段');
  const cleanAccount = accountId.trim();
  const cleanDevice = deviceId.trim();
  if (!cleanAccount || !cleanDevice || cleanAccount.includes(';') || cleanDevice.includes(';')) {
    throw new Error('账号或设备标识无效');
  }
  const certParts = [parts[0]!, cleanAccount, cleanDevice, parts[3]!, parts[4]!, parts[5]!];
  const flagsAndCalibration = `${calibrationText(configuration.calibration)};${switchFlags(configuration, protocolMinor).join(';')};`;
  const configString = `${unixSeconds};${certParts.join(';')};${flagsAndCalibration}`;
  const configBytes = utf8(configString);
  const signText = certificate.signResult.replace(/\s+/g, '');
  if (!signText) throw new Error('证书 signResult 为空');
  let signBytes: Uint8Array;
  try { signBytes = bytesOfBase64(signText); } catch { throw new Error('证书 signResult Base64 无效'); }
  const authPlain = concatBytes(encodeLE(configBytes.length, 4), configBytes, signBytes);
  const encrypted = await sessionEncrypt(session, authPlain);
  const b64Auth = utf8(base64Of(encrypted));
  const inner = concatBytes(encodeLE(session.sessionId, 4), session.clientPublicKey65, b64Auth, [0x01, 0x09]);
  if (inner.length > 0xffff) throw new Error('认证握手帧过长');
  return concatBytes([0xaa, 0xae], encodeLE(inner.length, 2), inner);
}

/** 凭快速凭证重连帧 0xAA 0xEE */
export async function encodeReconnectFrame(
  session: DigitalKeySession,
  credentialHex: string,
  accountId: string,
  configuration: BlePassiveConfiguration = DEFAULT_PASSIVE_CONFIG,
  protocolMinor = 8,
  unixSeconds = nowSeconds(),
): Promise<Uint8Array> {
  const credBytes = bytesOfHex(credentialHex);
  if (!credBytes.length) throw new Error('快速重连凭证为空');
  const accountBytes = utf8(accountId.trim());
  if (!accountBytes.length || accountBytes.length > 0xffff) throw new Error('accountId 长度无效');
  const plain = concatBytes(
    encodeLE(unixSeconds, 8), credBytes, passiveConfigPayload(configuration, protocolMinor),
    encodeLE(accountBytes.length, 2), accountBytes,
  );
  const encrypted = await sessionEncrypt(session, plain);
  const b64Rec = utf8(base64Of(encrypted));
  const totalLen = b64Rec.length + 87;
  if (totalLen > 0xffff) throw new Error('快速重连帧过长');
  const body = concatBytes(
    [0xaa, 0xee], encodeLE(totalLen, 2), encodeLE(session.sessionId, 4), session.clientPublicKey65,
    b64Rec, [0x01, 0x09],
  );
  const digest = await sessionDigest(session, body);
  return concatBytes(body, digest.slice(0, 16));
}

export type BleFrameType = 'encrypted' | 'event';

export interface RawBleFrame {
  type: BleFrameType;
  bytes: Uint8Array;
}

/** Notify 滑窗切帧（处理粘包/半包/前导噪声） */
export class BleFrameBuffer {
  private buffer: number[] = [];
  private readonly maxSize: number;
  constructor(maxSize = 65539) { this.maxSize = maxSize; }
  reset() { this.buffer = []; }
  appendAndExtract(incoming: Uint8Array): RawBleFrame[] {
    if (incoming.length > this.maxSize) throw new Error('单次接收数据超出上限');
    for (const byte of incoming) this.buffer.push(byte);
    const frames: RawBleFrame[] = [];
    let cursor = 0;
    while (this.buffer.length - cursor >= 2) {
      const b0 = this.buffer[cursor]!, b1 = this.buffer[cursor + 1]!;
      if (b0 !== 0xaa) { cursor += 1; continue; }
      let type: BleFrameType;
      if (b1 === 0xab) type = 'encrypted';
      else if (b1 === 0xac) type = 'event';
      else { cursor += 1; continue; }
      const headerLen = type === 'event' ? 10 : 6;
      if (this.buffer.length - cursor < headerLen) break;
      const lenOffset = type === 'event' ? cursor + 6 : cursor + 2;
      const lenSize = type === 'event' ? 2 : 4;
      let payloadLen = 0;
      for (let i = 0; i < lenSize; i++) payloadLen += this.buffer[lenOffset + i]! * Math.pow(256, i);
      if (type === 'encrypted' && payloadLen === 0) { cursor += 1; continue; }
      const totalLen = headerLen + payloadLen;
      if (totalLen > this.maxSize) { cursor += 1; continue; }
      if (this.buffer.length - cursor >= totalLen) {
        frames.push({ type, bytes: new Uint8Array(this.buffer.slice(cursor, cursor + totalLen)) });
        cursor += totalLen;
      } else break;
    }
    if (cursor > 0) this.buffer.splice(0, cursor);
    if (this.buffer.length === 1 && this.buffer[0] !== 0xaa) this.buffer = [];
    if (this.buffer.length > this.maxSize) { this.buffer = []; throw new Error('接收缓冲溢出'); }
    return frames;
  }
}

export type BleDownlinkEvent =
  | { kind: 'authenticated'; parts: string[] }
  | { kind: 'reconnectCredential'; hex: string }
  | { kind: 'keyConfigResponse'; parts: string[] }
  | { kind: 'unknownEncrypted'; parts: string[] }
  | { kind: 'errorCode'; code: number }
  | { kind: 'doorAction'; triggerSource: number; action: number; lock: boolean | null };

export async function decodeBleEvent(frame: RawBleFrame, session: DigitalKeySession): Promise<BleDownlinkEvent> {
  const bytes = frame.bytes;
  if (frame.type === 'encrypted') {
    if (bytes.length < 6) throw new Error('0xAAAB 帧长度不足');
    const b64 = fromUtf8(bytes.slice(6)).replace(/\s+/g, '');
    const cipher = bytesOfBase64(b64);
    const plain = await sessionDecrypt(session, cipher);
    const text = fromUtf8(plain).trim();
    const parts = text.split(';');
    const tag = parts[0] ?? '';
    if (tag === '0') return { kind: 'authenticated', parts };
    if (tag === '1') return { kind: 'reconnectCredential', hex: parts[1] ?? '' };
    if (tag === '2') return { kind: 'keyConfigResponse', parts };
    return { kind: 'unknownEncrypted', parts };
  }
  if (bytes.length < 11) throw new Error('0xAAAC 事件帧缺少载荷');
  const payload = bytes.slice(10);
  const eventType = payload[0]!;
  if (eventType === 1) return { kind: 'errorCode', code: payload[payload.length - 1] ?? 0 };
  if (eventType === 2 && payload.length >= 3) {
    const triggerSource = payload[1]!;
    const action = payload[2]!;
    return {
      kind: 'doorAction', triggerSource, action,
      lock: action === BLE_COMMAND.lock ? true : action === BLE_COMMAND.unlock ? false : null,
    };
  }
  return { kind: 'unknownEncrypted', parts: [hexOf(payload)] };
}

export function keyTypeLabel(keyType: KeyType): string {
  return keyType === 1 ? '国密 SM2 + SM4-128' : 'ECDH P-256 + AES-128';
}
