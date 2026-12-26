import assert from 'node:assert/strict';
import { test } from 'node:test';
import { companionDays, dateInputValue, daysSinceDate } from '../src/data/companionDays.ts';

test('购车日期按含当日计算陪伴天数', () => {
  const now = new Date(2026, 11, 26, 15, 30);
  assert.equal(daysSinceDate('2026-12-26', now), 1);
  assert.equal(daysSinceDate('2026-12-25', now), 2);
  assert.equal(daysSinceDate('2025-12-26', now), 366);
  assert.equal(daysSinceDate('2020-06-18', now), 2383);
  assert.equal(daysSinceDate(' 2026-12-26 ', now), 1);
});

test('购车日期拒绝未来日期、非法日期与错误格式', () => {
  const now = new Date(2026, 11, 26, 15, 30);
  assert.equal(daysSinceDate('2026-12-27', now), null);
  assert.equal(daysSinceDate('2026-02-30', now), null);
  assert.equal(daysSinceDate('2026-13-01', now), null);
  assert.equal(daysSinceDate('2026/12/26', now), null);
  assert.equal(daysSinceDate('', now), null);
});

test('陪伴天数优先级：购车日期 > 零跑交付天数 > 本机首次使用', () => {
  const now = +new Date(2026, 11, 26, 15, 30);
  assert.deepEqual(companionDays({ purchaseDate: '2020-06-18', cloudDays: 436, since: now, now }), { days: 2383, source: 'purchase' });
  assert.deepEqual(companionDays({ cloudDays: 436, since: now, now }), { days: 436, source: 'cloud' });
  assert.deepEqual(companionDays({ cloudDays: 0, since: now, now }), { days: 1, source: 'cloud' });
  assert.deepEqual(companionDays({ cloudDays: null, since: now - 2 * 86_400_000, now }), { days: 3, source: 'local' });
  assert.deepEqual(companionDays({ purchaseDate: '2026-12-27', cloudDays: 436, since: now, now }), { days: 436, source: 'cloud' });
  assert.deepEqual(companionDays({ now }), { days: null, source: null });
});

test('日期输入值使用本地时分', () => {
  assert.equal(dateInputValue(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(dateInputValue(new Date(2026, 11, 26)), '2026-12-26');
});
