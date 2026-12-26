import { test } from 'node:test';
import assert from 'node:assert/strict';
import { favoriteScope } from '../src/data/favoriteScope.ts';

test('private vehicle preferences are separated by account and HA authorization', () => {
  const cloudA = favoriteScope('cloud', 'account-a:car', undefined, '', 'car');
  const cloudB = favoriteScope('cloud', 'account-b:car', undefined, '', 'car');
  const haA = favoriteScope('ha', '', 'authorization-a', 'vin', 'ha-local');
  const haB = favoriteScope('ha', '', 'authorization-b', 'vin', 'ha-local');
  assert.ok(cloudA && cloudB && haA && haB);
  assert.equal(new Set([cloudA, cloudB, haA, haB]).size, 4);
  assert.equal(favoriteScope('ha', '', undefined, 'vin', 'ha-local'), '');
  assert.equal(favoriteScope('ha', '', 'authorization-a', '', 'ha-local'), '');
  assert.equal(favoriteScope('cloud', '', undefined, '', 'car'), '');
  assert.doesNotMatch(cloudA, /account-a|car/);
});
