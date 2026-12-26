import type { DigitalKeyCertificate } from './crypto';

/**
 * T03 指令 keyString：证书 plainText 分号数组；长度 >= 4 时把 [1] 替换为 accountId、[2] 替换为设备 ID。
 * 对齐小零助手 1.3.1（r0.a）：设备 ID 优先使用云端下发证书里的 bluetoothKey.deviceId（serverDeviceId），
 * 仅在其缺失时才回退本机设备 ID——旧版写死本机 deviceId 会导致 T03 偶发「校验失败」。
 */
export function t03KeyString(cert: DigitalKeyCertificate, accountId: string, deviceId: string): string {
  const parts = cert.plainText.split(';');
  if (parts.length >= 4) {
    const serverDeviceId = (cert.serverDeviceId ?? '').trim();
    parts[1] = accountId;
    parts[2] = serverDeviceId || deviceId;
  }
  return parts.join(';');
}

/** 构造 T03 keyString 时实际采用的设备 ID（云端签发设备优先）。 */
export function t03EffectiveDeviceId(cert: DigitalKeyCertificate, deviceId: string): string {
  const serverDeviceId = (cert.serverDeviceId ?? '').trim();
  return serverDeviceId || deviceId;
}
