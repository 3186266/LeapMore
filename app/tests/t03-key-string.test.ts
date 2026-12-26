import assert from 'node:assert/strict';
import { test } from 'node:test';
import { t03EffectiveDeviceId, t03KeyString } from '../src/data/digitalKey/keyString.ts';
import type { DigitalKeyCertificate } from '../src/data/digitalKey/crypto.ts';

function cert(plainText: string, serverDeviceId?: string): DigitalKeyCertificate {
  return { vin: 'LVR9TEST000000001', ecdhPublicKey: 'x', keyType: 0, passwordCard: 'p', plainText, signResult: 's', serverDeviceId };
}

test('keyString 使用云端签发的 serverDeviceId，缺失时回退本机 deviceId', () => {
  const plain = 'certA;accountOld;deviceOld;check;scopeOld;tail';
  assert.equal(t03KeyString(cert(plain, 'SERVERDEV01'), 'acct1', 'clientDev'), 'certA;acct1;SERVERDEV01;check;scopeOld;tail');
  assert.equal(t03KeyString(cert(plain), 'acct1', 'clientDev'), 'certA;acct1;clientDev;check;scopeOld;tail');
  // 空白的 serverDeviceId 视为缺失
  assert.equal(t03KeyString(cert(plain, '   '), 'acct1', 'clientDev'), 'certA;acct1;clientDev;check;scopeOld;tail');
  assert.equal(t03EffectiveDeviceId(cert(plain, ' SERVER '), 'clientDev'), 'SERVER');
  assert.equal(t03EffectiveDeviceId(cert(plain), 'clientDev'), 'clientDev');
});

test('keyString 按分号下标整体替换，不会误改证书段内相同片段；段数不足时保持原文', () => {
  // 第 2 段的值恰好在证书段出现时，旧版字符串替换会误伤；按索引替换只改第 2、3 段。
  assert.equal(t03KeyString(cert('cert;deviceOld;deviceOld;pad;accountOld'), 'acct1', 'deviceNew'),
    'cert;acct1;deviceNew;pad;accountOld');
  const short = 'cert;accountOld;deviceOld';
  assert.equal(t03KeyString(cert(short, 'SERVERDEV01'), 'acct1', 'clientDev'), short);
});
