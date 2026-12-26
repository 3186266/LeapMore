/**
 * 零跑蓝牙数字钥匙会话加密（与官方 App / 社区逆向实现保持一致）：
 *  keyType = 0：ECDH P-256 + SHA-256 + AES-128-CBC(PKCS7)
 *  keyType = 1：SM2(自定义协商点乘) + SM3 + SM4-128-CBC(PKCS7)
 * 会话 Key/IV 派生：
 *  offsetSeed = LE4(sessionId) || reverse(vin)
 *  idx = (H(offsetSeed)[0] >> 4) * 5
 *  master = H(passwordCard[idx..idx+5] || sharedSecret)
 *  key = hexLower(master)[0..16] ASCII，iv = hexLower(master)[48..64] ASCII
 */
export type KeyType = 0 | 1;

export interface DigitalKeyCertificate {
  vin: string;
  ecdhPublicKey: string;
  keyType: KeyType;
  passwordCard: string;
  plainText: string;
  signResult: string;
  fetchedAt?: number;
  /** 云端 syncBluetoothKeys 返回的 bluetoothKey.deviceId（钥匙签发设备 ID）。
   *  T03 指令的 keyString 第 3 段优先使用该值，避免本机设备 ID 与云端签发记录不一致导致车辆校验失败。 */
  serverDeviceId?: string;
}

export interface DigitalKeySession {
  sessionId: number;
  keyType: KeyType;
  clientPublicKey65: Uint8Array;
  key: Uint8Array;
  iv: Uint8Array;
  certHash: Uint8Array;
}

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
export const fromUtf8 = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

export function hexOf(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function bytesOfHex(hex: string): Uint8Array {
  const cleaned = hex.replace(/[^0-9a-fA-F]/g, '');
  if (cleaned.length % 2) throw new Error('Hex 数据长度无效');
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function base64Of(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)) as unknown as number[]);
  }
  return btoa(binary);
}

export function bytesOfBase64(value: string): Uint8Array {
  const cleaned = value.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function concatBytes(...parts: (Uint8Array | number[])[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part instanceof Uint8Array ? part : new Uint8Array(part), offset);
    offset += part.length;
  }
  return out;
}

export function encodeLE(value: number | bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let current = typeof value === 'bigint' ? value : BigInt(Math.max(0, Math.trunc(value)));
  for (let i = 0; i < length; i++) {
    out[i] = Number(current & 0xffn);
    current >>= 8n;
  }
  return out;
}

export function decodeLE(bytes: Uint8Array): number {
  let result = 0;
  for (let i = 0; i < bytes.length; i++) result += bytes[i]! * Math.pow(256, i);
  return result;
}

export function bigIntBytes(value: bigint, length = 32): Uint8Array {
  const out = new Uint8Array(length);
  let current = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(current & 0xffn);
    current >>= 8n;
  }
  if (current !== 0n) throw new Error('整数超出目标字节长度');
  return out;
}

export function bytesBigInt(bytes: Uint8Array): bigint {
  let result = 0n;
  for (const byte of bytes) result = (result << 8n) | BigInt(byte);
  return result;
}

export function crc8(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
  }
  return crc;
}

// ───────────────────────── SM3 (GM/T 0004-2012) ─────────────────────────

const SM3_IV = [0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e];
const rotl32 = (x: number, n: number): number => {
  const s = n & 31;
  return s === 0 ? x >>> 0 : ((x << s) | (x >>> (32 - s))) >>> 0;
};
const p0 = (x: number): number => (x ^ rotl32(x, 9) ^ rotl32(x, 17)) >>> 0;
const p1 = (x: number): number => (x ^ rotl32(x, 15) ^ rotl32(x, 23)) >>> 0;
const ff = (j: number, x: number, y: number, z: number): number => (j < 16 ? (x ^ y ^ z) : (x & y) | (x & z) | (y & z)) >>> 0;
const gg = (j: number, x: number, y: number, z: number): number => (j < 16 ? (x ^ y ^ z) : (x & y) | (~x & z)) >>> 0;

export function sm3(input: Uint8Array): Uint8Array {
  const bytes = Array.from(input);
  const bitLen = BigInt(bytes.length) * 8n;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let shift = 56n; shift >= 0n; shift -= 8n) bytes.push(Number((bitLen >> shift) & 0xffn));
  const v = SM3_IV.slice();
  const w = new Array<number>(68);
  const w1 = new Array<number>(64);
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let j = 0; j < 16; j++) {
      const idx = offset + j * 4;
      w[j] = ((bytes[idx]! << 24) | (bytes[idx + 1]! << 16) | (bytes[idx + 2]! << 8) | bytes[idx + 3]!) >>> 0;
    }
    for (let j = 16; j < 68; j++) {
      const term = (w[j - 16]! ^ w[j - 9]! ^ rotl32(w[j - 3]!, 15)) >>> 0;
      w[j] = (p1(term) ^ rotl32(w[j - 13]!, 7) ^ w[j - 6]!) >>> 0;
    }
    for (let j = 0; j < 64; j++) w1[j] = (w[j]! ^ w[j + 4]!) >>> 0;
    let a = v[0]!, b = v[1]!, c = v[2]!, d = v[3]!, e = v[4]!, f = v[5]!, g = v[6]!, h = v[7]!;
    for (let j = 0; j < 64; j++) {
      const tj = j < 16 ? 0x79cc4519 : 0x7a879d8a;
      const ss1 = rotl32((rotl32(a, 12) + e + rotl32(tj, j % 32)) >>> 0, 7);
      const ss2 = (ss1 ^ rotl32(a, 12)) >>> 0;
      const tt1 = (ff(j, a, b, c) + d + ss2 + w1[j]!) >>> 0;
      const tt2 = (gg(j, e, f, g) + h + ss1 + w[j]!) >>> 0;
      d = c; c = rotl32(b, 9); b = a; a = tt1;
      h = g; g = rotl32(f, 19); f = e; e = p0(tt2);
    }
    v[0] = (v[0]! ^ a) >>> 0; v[1] = (v[1]! ^ b) >>> 0; v[2] = (v[2]! ^ c) >>> 0; v[3] = (v[3]! ^ d) >>> 0;
    v[4] = (v[4]! ^ e) >>> 0; v[5] = (v[5]! ^ f) >>> 0; v[6] = (v[6]! ^ g) >>> 0; v[7] = (v[7]! ^ h) >>> 0;
  }
  const out = new Uint8Array(32);
  v.forEach((word, i) => {
    out[i * 4] = (word >>> 24) & 0xff;
    out[i * 4 + 1] = (word >>> 16) & 0xff;
    out[i * 4 + 2] = (word >>> 8) & 0xff;
    out[i * 4 + 3] = word & 0xff;
  });
  return out;
}

// ───────────────────────── SM4-128-CBC + PKCS7 ─────────────────────────

const SM4_SBOX = [
  0xd6, 0x90, 0xe9, 0xfe, 0xcc, 0xe1, 0x3d, 0xb7, 0x16, 0xb6, 0x14, 0xc2, 0x28, 0xfb, 0x2c, 0x05,
  0x2b, 0x67, 0x9a, 0x76, 0x2a, 0xbe, 0x04, 0xc3, 0xaa, 0x44, 0x13, 0x26, 0x49, 0x86, 0x06, 0x99,
  0x9c, 0x42, 0x50, 0xf4, 0x91, 0xef, 0x98, 0x7a, 0x33, 0x54, 0x0b, 0x43, 0xed, 0xcf, 0xac, 0x62,
  0xe4, 0xb3, 0x1c, 0xa9, 0xc9, 0x08, 0xe8, 0x95, 0x80, 0xdf, 0x94, 0xfa, 0x75, 0x8f, 0x3f, 0xa6,
  0x47, 0x07, 0xa7, 0xfc, 0xf3, 0x73, 0x17, 0xba, 0x83, 0x59, 0x3c, 0x19, 0xe6, 0x85, 0x4f, 0xa8,
  0x68, 0x6b, 0x81, 0xb2, 0x71, 0x64, 0xda, 0x8b, 0xf8, 0xeb, 0x0f, 0x4b, 0x70, 0x56, 0x9d, 0x35,
  0x1e, 0x24, 0x0e, 0x5e, 0x63, 0x58, 0xd1, 0xa2, 0x25, 0x22, 0x7c, 0x3b, 0x01, 0x21, 0x78, 0x87,
  0xd4, 0x00, 0x46, 0x57, 0x9f, 0xd3, 0x27, 0x52, 0x4c, 0x36, 0x02, 0xe7, 0xa0, 0xc4, 0xc8, 0x9e,
  0xea, 0xbf, 0x8a, 0xd2, 0x40, 0xc7, 0x38, 0xb5, 0xa3, 0xf7, 0xf2, 0xce, 0xf9, 0x61, 0x15, 0xa1,
  0xe0, 0xae, 0x5d, 0xa4, 0x9b, 0x34, 0x1a, 0x55, 0xad, 0x93, 0x32, 0x30, 0xf5, 0x8c, 0xb1, 0xe3,
  0x1d, 0xf6, 0xe2, 0x2e, 0x82, 0x66, 0xca, 0x60, 0xc0, 0x29, 0x23, 0xab, 0x0d, 0x53, 0x4e, 0x6f,
  0xd5, 0xdb, 0x37, 0x45, 0xde, 0xfd, 0x8e, 0x2f, 0x03, 0xff, 0x6a, 0x72, 0x6d, 0x6c, 0x5b, 0x51,
  0x8d, 0x1b, 0xaf, 0x92, 0xbb, 0xdd, 0xbc, 0x7f, 0x11, 0xd9, 0x5c, 0x41, 0x1f, 0x10, 0x5a, 0xd8,
  0x0a, 0xc1, 0x31, 0x88, 0xa5, 0xcd, 0x7b, 0xbd, 0x2d, 0x74, 0xd0, 0x12, 0xb8, 0xe5, 0xb4, 0xb0,
  0x89, 0x69, 0x97, 0x4a, 0x0c, 0x96, 0x77, 0x7e, 0x65, 0xb9, 0xf1, 0x09, 0xc5, 0x6e, 0xc6, 0x84,
  0x18, 0xf0, 0x7d, 0xec, 0x3a, 0xdc, 0x4d, 0x20, 0x79, 0xee, 0x5f, 0x3e, 0xd7, 0xcb, 0x39, 0x48,
];
const SM4_FK = [0xa3b1bac6, 0x56aa3350, 0x677d9197, 0xb27022dc];
const SM4_CK = [
  0x00070e15, 0x1c232a31, 0x383f464d, 0x545b6269, 0x70777e85, 0x8c939aa1, 0xa8afb6bd, 0xc4cbd2d9,
  0xe0e7eef5, 0xfc030a11, 0x181f262d, 0x343b4249, 0x50575e65, 0x6c737a81, 0x888f969d, 0xa4abb2b9,
  0xc0c7ced5, 0xdce3eaf1, 0xf8ff060d, 0x141b2229, 0x30373e45, 0x4c535a61, 0x686f767d, 0x848b9299,
  0xa0a7aeb5, 0xbcc3cad1, 0xd8dfe6ed, 0xf4fb0209, 0x10171e25, 0x2c333a41, 0x484f565d, 0x646b7279,
];
const sm4Tau = (a: number): number =>
  ((SM4_SBOX[(a >>> 24) & 0xff]! << 24) | (SM4_SBOX[(a >>> 16) & 0xff]! << 16)
    | (SM4_SBOX[(a >>> 8) & 0xff]! << 8) | SM4_SBOX[a & 0xff]!) >>> 0;
const sm4L = (b: number): number => (b ^ rotl32(b, 2) ^ rotl32(b, 10) ^ rotl32(b, 18) ^ rotl32(b, 24)) >>> 0;
const sm4LPrime = (b: number): number => (b ^ rotl32(b, 13) ^ rotl32(b, 23)) >>> 0;
const loadBE32 = (b: Uint8Array, o: number): number => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
const storeBE32 = (out: Uint8Array, o: number, w: number) => {
  out[o] = (w >>> 24) & 0xff; out[o + 1] = (w >>> 16) & 0xff; out[o + 2] = (w >>> 8) & 0xff; out[o + 3] = w & 0xff;
};

function sm4ExpandKey(key: Uint8Array): number[] {
  if (key.length !== 16) throw new Error('SM4 密钥必须为 16 字节');
  const k = new Array<number>(36).fill(0);
  for (let i = 0; i < 4; i++) k[i] = (loadBE32(key, i * 4) ^ SM4_FK[i]!) >>> 0;
  const rk = new Array<number>(32).fill(0);
  for (let i = 0; i < 32; i++) {
    const tmp = (k[i + 1]! ^ k[i + 2]! ^ k[i + 3]! ^ SM4_CK[i]!) >>> 0;
    rk[i] = (k[i]! ^ sm4LPrime(sm4Tau(tmp))) >>> 0;
    k[i + 4] = rk[i]!;
  }
  return rk;
}

function sm4CryptBlock(input: Uint8Array, rk: number[]): Uint8Array {
  let x0 = loadBE32(input, 0), x1 = loadBE32(input, 4), x2 = loadBE32(input, 8), x3 = loadBE32(input, 12);
  for (let i = 0; i < 32; i++) {
    const next = (x0 ^ sm4L(sm4Tau((x1 ^ x2 ^ x3 ^ rk[i]!) >>> 0))) >>> 0;
    x0 = x1; x1 = x2; x2 = x3; x3 = next;
  }
  const out = new Uint8Array(16);
  storeBE32(out, 0, x3); storeBE32(out, 4, x2); storeBE32(out, 8, x1); storeBE32(out, 12, x0);
  return out;
}

function pkcs7Pad(data: Uint8Array, blockSize = 16): Uint8Array {
  const padLen = blockSize - (data.length % blockSize);
  const out = new Uint8Array(data.length + padLen);
  out.set(data);
  out.fill(padLen, data.length);
  return out;
}

function pkcs7Unpad(data: Uint8Array, blockSize = 16): Uint8Array {
  if (!data.length) throw new Error('SM4 解密结果为空');
  const padLen = data[data.length - 1]!;
  if (padLen < 1 || padLen > blockSize || padLen > data.length) throw new Error('SM4 解密 PKCS7 填充无效');
  for (let i = data.length - padLen; i < data.length; i++) if (data[i] !== padLen) throw new Error('SM4 解密 PKCS7 填充无效');
  return data.slice(0, data.length - padLen);
}

export function sm4EncryptCBC(plain: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array {
  if (iv.length !== 16) throw new Error('SM4 IV 必须为 16 字节');
  const rk = sm4ExpandKey(key);
  const padded = pkcs7Pad(plain);
  const out = new Uint8Array(padded.length);
  let prev: Uint8Array = iv.slice();
  for (let offset = 0; offset < padded.length; offset += 16) {
    const block = new Uint8Array(16);
    for (let i = 0; i < 16; i++) block[i] = padded[offset + i]! ^ prev[i]!;
    const encrypted = sm4CryptBlock(block, rk);
    out.set(encrypted, offset);
    prev = encrypted;
  }
  return out;
}

export function sm4DecryptCBC(cipher: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array {
  if (iv.length !== 16) throw new Error('SM4 IV 必须为 16 字节');
  if (!cipher.length || cipher.length % 16 !== 0) throw new Error('SM4 密文长度无效');
  const rk = sm4ExpandKey(key).reverse();
  const out = new Uint8Array(cipher.length);
  let prev: Uint8Array = iv.slice();
  for (let offset = 0; offset < cipher.length; offset += 16) {
    const block = cipher.slice(offset, offset + 16);
    const decrypted = sm4CryptBlock(block, rk);
    for (let i = 0; i < 16; i++) out[offset + i] = decrypted[i]! ^ prev[i]!;
    prev = block;
  }
  return pkcs7Unpad(out);
}

// ───────────────────────── AES-128-CBC (WebCrypto) ─────────────────────────

function bufferSource(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

async function aesEncryptCBC(plain: Uint8Array, key: Uint8Array, iv: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', bufferSource(key), { name: 'AES-CBC' }, false, ['encrypt']);
  const result = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: bufferSource(iv) }, k, bufferSource(plain));
  return new Uint8Array(result);
}

async function aesDecryptCBC(cipher: Uint8Array, key: Uint8Array, iv: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', bufferSource(key), { name: 'AES-CBC' }, false, ['decrypt']);
  const result = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: bufferSource(iv) }, k, bufferSource(cipher));
  return new Uint8Array(result);
}

// ───────────────────────── P-256 ECDH (WebCrypto) ─────────────────────────

function normalizeBase64(value: string): Uint8Array {
  let text = value.trim();
  if (text.includes('-----BEGIN')) {
    text = text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  } else {
    text = text.replace(/\s+/g, '');
  }
  return bytesOfBase64(text);
}

function decodeP256Point(base64Value: string): Uint8Array {
  const raw = normalizeBase64(base64Value);
  if (raw.length === 65 && raw[0] === 0x04) return raw;
  if (raw.length > 65) {
    const tail = raw.slice(raw.length - 65);
    if (tail[0] === 0x04) return tail;
  }
  throw new Error('车辆 P-256 公钥格式无效');
}

async function deriveP256(base64VehicleKey: string): Promise<{ publicKey65: Uint8Array; shared: Uint8Array }> {
  const vehicleRaw = decodeP256Point(base64VehicleKey);
  const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey65 = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const vehicleKey = await crypto.subtle.importKey('raw', bufferSource(vehicleRaw), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: vehicleKey }, ephemeral.privateKey, 256));
  return { publicKey65, shared };
}

// ───────────────────────── SM2 (sm2p256v1) 密钥协商 ─────────────────────────

const SM2_P = BigInt('0xFFFFFFFEFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF00000000FFFFFFFFFFFFFFFF');
const SM2_A = SM2_P - 3n;
const SM2_B = BigInt('0x28E9FA9E9D9F5E344D5A9E4BCF6509A7F39789F515AB8F92DDBCBD414D940E93');
const SM2_N = BigInt('0xFFFFFFFEFFFFFFFFFFFFFFFFFFFFFFFF7203DF6B21C6052B53BBF40939D54123');
const SM2_GX = BigInt('0x32C4AE2C1F1981195F9904466A39C9948FE30BBFF2660BE1715A4589334C74C7');
const SM2_GY = BigInt('0xBC3736A2F4F6779C59BDCEE36B692153D0A9877CC62A474002DF32E52139F0A0');
const SM2_ID = utf8('1234567812345678');

interface EcPoint { x: bigint; y: bigint }

const mod = (a: bigint, m = SM2_P): bigint => ((a % m) + m) % m;
function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}
const modInv = (a: bigint): bigint => modPow(a, SM2_P - 2n, SM2_P);
const onCurve = (p: EcPoint): boolean => mod(p.y * p.y) === mod(p.x * p.x * p.x + SM2_A * p.x + SM2_B);

function ecDouble(p: EcPoint | null): EcPoint | null {
  if (!p || p.y === 0n) return null;
  const slope = mod((3n * p.x * p.x + SM2_A) * modInv(2n * p.y));
  const x3 = mod(slope * slope - 2n * p.x);
  const y3 = mod(slope * (p.x - x3) - p.y);
  return { x: x3, y: y3 };
}

function ecAdd(p: EcPoint | null, q: EcPoint | null): EcPoint | null {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x) {
    if (mod(p.y + q.y) === 0n) return null;
    return ecDouble(p);
  }
  const slope = mod((q.y - p.y) * modInv(q.x - p.x));
  const x3 = mod(slope * slope - p.x - q.x);
  const y3 = mod(slope * (p.x - x3) - p.y);
  return { x: x3, y: y3 };
}

function ecMul(k: bigint, p: EcPoint): EcPoint | null {
  let result: EcPoint | null = null;
  let addend: EcPoint | null = p;
  let scalar = k;
  while (scalar > 0n) {
    if (scalar & 1n) result = ecAdd(result, addend);
    addend = ecDouble(addend);
    scalar >>= 1n;
  }
  return result;
}

const pointTo65 = (p: EcPoint): Uint8Array => concatBytes([0x04], bigIntBytes(p.x, 32), bigIntBytes(p.y, 32));

function decodeSm2Point(base64Value: string): EcPoint {
  const raw = normalizeBase64(base64Value);
  if (raw.length === 65 && raw[0] === 0x04) {
    const point = { x: bytesBigInt(raw.slice(1, 33)), y: bytesBigInt(raw.slice(33, 65)) };
    if (onCurve(point)) return point;
    throw new Error('车辆 SM2 公钥不在曲线上');
  }
  // SPKI / X.509：扫描其中 0x04 开头的 65 字节未压缩点（校验在曲线上）
  for (let i = 0; i + 65 <= raw.length; i++) {
    if (raw[i] !== 0x04) continue;
    const point = { x: bytesBigInt(raw.slice(i + 1, i + 33)), y: bytesBigInt(raw.slice(i + 33, i + 65)) };
    if (onCurve(point)) return point;
  }
  throw new Error('车辆 SM2 公钥格式无效');
}

function sm2Za(point: EcPoint): Uint8Array {
  const entl = new Uint8Array([0x00, (SM2_ID.length * 8) & 0xff]);
  return sm3(concatBytes(entl, SM2_ID, bigIntBytes(SM2_A, 32), bigIntBytes(SM2_B, 32),
    bigIntBytes(SM2_GX, 32), bigIntBytes(SM2_GY, 32), bigIntBytes(point.x, 32), bigIntBytes(point.y, 32)));
}

function deriveSm2(base64VehicleKey: string): { publicKey65: Uint8Array; shared: Uint8Array } {
  const vehicle = decodeSm2Point(base64VehicleKey);
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  let scalar = bytesBigInt(random) % (SM2_N - 1n) + 1n;
  if (scalar <= 0n || scalar >= SM2_N) scalar = 1n;
  const clientPoint = ecMul(scalar, { x: SM2_GX, y: SM2_GY });
  if (!clientPoint || !onCurve(clientPoint)) throw new Error('SM2 本地公钥生成失败');
  const mask = (1n << 127n) - 1n;
  const high = 1n << 127n;
  const x1bar = (clientPoint.x & mask) | high;
  const x2bar = (vehicle.x & mask) | high;
  const tA = mod(mod(x1bar + 1n, SM2_N) * scalar, SM2_N);
  const first = ecMul(mod(x2bar + 1n, SM2_N), vehicle);
  if (!first) throw new Error('SM2 密钥协商点无效');
  const sharedPoint = ecMul(tA, first);
  if (!sharedPoint || !onCurve(sharedPoint)) throw new Error('SM2 密钥协商点不在曲线上');
  const input = concatBytes(
    bigIntBytes(sharedPoint.x, 32), bigIntBytes(sharedPoint.y, 32),
    sm2Za(clientPoint), sm2Za(vehicle), [0, 0, 0, 1],
  );
  return { publicKey65: pointTo65(clientPoint), shared: sm3(input) };
}

// ───────────────────────── 会话建立与加解密 ─────────────────────────

export function digestFor(keyType: KeyType, data: Uint8Array): Uint8Array {
  return keyType === 1 ? sm3(data) : new Uint8Array(0); // P-256 用 SHA-256（异步），单独处理
}

async function hashByKeyType(keyType: KeyType, data: Uint8Array): Promise<Uint8Array> {
  if (keyType === 1) return sm3(data);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bufferSource(data)));
}

export function certificateFields(cert: DigitalKeyCertificate): string[] {
  return [cert.ecdhPublicKey, String(cert.keyType), cert.passwordCard, cert.plainText, cert.signResult, cert.vin];
}

export async function computeCertificateHash(cert: DigitalKeyCertificate): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (const field of certificateFields(cert)) {
    const bytes = utf8(field);
    parts.push(encodeLE(bytes.length, 4), bytes);
  }
  return hashByKeyType(cert.keyType, concatBytes(...parts));
}

export async function deriveKeyAndIV(
  keyType: KeyType, sessionId: number, vin: string, passwordCard: string, sharedSecret: Uint8Array,
): Promise<{ key: Uint8Array; iv: Uint8Array }> {
  const card = utf8(passwordCard);
  if (card.length < 80) throw new Error('蓝牙证书 passwordCard 长度不足（需 >= 80 字节）');
  const reversedVin = Array.from(vin).reverse().join('');
  const offsetSeed = concatBytes(encodeLE(sessionId >>> 0, 4), utf8(reversedVin));
  const offsetDigest = await hashByKeyType(keyType, offsetSeed);
  const idx = (offsetDigest[0]! >> 4) * 5;
  if (idx + 5 > card.length) throw new Error('passwordCard 长度不足');
  const masterDigest = await hashByKeyType(keyType, concatBytes(card.slice(idx, idx + 5), sharedSecret));
  const hex = hexOf(masterDigest);
  const key = utf8(hex.slice(0, 16));
  const iv = utf8(hex.slice(48, 64));
  return { key, iv };
}

export async function establishSession(cert: DigitalKeyCertificate, sessionId?: number): Promise<DigitalKeySession> {
  const vin = cert.vin.trim();
  if (!vin) throw new Error('车辆 VIN 不能为空');
  if (utf8(cert.passwordCard).length < 80) throw new Error('蓝牙证书 passwordCard 长度不足（需 >= 80 字节）');
  const sid = sessionId ?? (crypto.getRandomValues(new Uint32Array(1))[0] || 1);
  const keyType: KeyType = cert.keyType === 1 ? 1 : 0;
  const agreed = keyType === 1 ? deriveSm2(cert.ecdhPublicKey) : await deriveP256(cert.ecdhPublicKey);
  const { key, iv } = await deriveKeyAndIV(keyType, sid, vin, cert.passwordCard, agreed.shared);
  const certHash = await computeCertificateHash(cert);
  return { sessionId: sid >>> 0, keyType, clientPublicKey65: agreed.publicKey65, key, iv, certHash };
}

export async function sessionEncrypt(session: DigitalKeySession, plain: Uint8Array): Promise<Uint8Array> {
  return session.keyType === 1 ? sm4EncryptCBC(plain, session.key, session.iv) : aesEncryptCBC(plain, session.key, session.iv);
}

export async function sessionDecrypt(session: DigitalKeySession, cipher: Uint8Array): Promise<Uint8Array> {
  return session.keyType === 1 ? sm4DecryptCBC(cipher, session.key, session.iv) : aesDecryptCBC(cipher, session.key, session.iv);
}

export async function sessionDigest(session: DigitalKeySession, data: Uint8Array): Promise<Uint8Array> {
  return hashByKeyType(session.keyType, data);
}
