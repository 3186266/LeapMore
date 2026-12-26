import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cloudDoorState, doorAfterAction, storedDoorState } from '../src/data/digitalKey/doorState.ts';

test('本机持久化的最近门锁状态可恢复，非法值回退为未知', () => {
  assert.equal(storedDoorState('locked'), 'locked');
  assert.equal(storedDoorState('unlocked'), 'unlocked');
  assert.equal(storedDoorState(undefined), 'unknown');
  assert.equal(storedDoorState('open'), 'unknown');
});

test('云端车况只在没有蓝牙回执记录时补全最近门锁状态', () => {
  assert.equal(cloudDoorState(undefined, true), 'locked');
  assert.equal(cloudDoorState(undefined, false), 'unlocked');
  assert.equal(cloudDoorState(undefined, null), null);
  assert.equal(cloudDoorState('locked', false), null);
  assert.equal(cloudDoorState('unlocked', true), null);
  assert.equal(cloudDoorState(undefined, undefined), null);
});

test('解锁/上锁指令映射门锁状态，寻车与后备箱不改门锁', () => {
  assert.equal(doorAfterAction('lock'), 'locked');
  assert.equal(doorAfterAction('unlock'), 'unlocked');
  assert.equal(doorAfterAction('find'), null);
  assert.equal(doorAfterAction('trunk'), null);
});
