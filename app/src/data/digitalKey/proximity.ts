/**
 * T03 无感自动控车（靠近自动解锁 / 离开自动上锁），参数与判定逻辑对齐零跑官方 APK：
 *  - T03ProximityThresholds(unlock, lock)，默认 标准（-75 / -85 dBm）；
 *  - 距离档位：较近（-68 / -78）、标准（-75 / -85）、较远（-82 / -92）；
 *  - 约束：unlock ∈ [-95, -30]，lock ∈ [-100, min(-35, unlock - 5)]（最小间隔 5 dB）；
 *  - 靠近：RSSI ≥ unlock 时触发解锁；离开：RSSI ≤ lock 持续 ≥3 次采样且时长 ≥2s 触发上锁；
 *  - 动作间隔 ≥3s；上锁后 12s 内不再自动解锁（防止在阈值附近来回抖动）；
 *  - 单次采样间隔 >2.5s 时清空离开判定计数；
 *  - 手动上锁后暂停自动解锁，直到离开车辆范围（RSSI ≤ lock）后自动恢复；
 *  - 车辆拒绝自动控车时暂停感应，需用户手动恢复。
 */

export interface T03ProximitySettings {
  enabled: boolean;
  /** dBm，RSSI ≥ unlock 时触发靠近解锁 */
  unlock: number;
  /** dBm，RSSI ≤ lock 持续一段时间后触发离开上锁 */
  lock: number;
}

export interface T03ProximityPreset {
  id: 'near' | 'standard' | 'far';
  label: string;
  unlock: number;
  lock: number;
}

export const T03_PROXIMITY_PRESETS: readonly T03ProximityPreset[] = [
  { id: 'near', label: '较近', unlock: -68, lock: -78 },
  { id: 'standard', label: '标准', unlock: -75, lock: -85 },
  { id: 'far', label: '较远', unlock: -82, lock: -92 },
];

export const DEFAULT_PROXIMITY_SETTINGS: T03ProximitySettings = { enabled: false, unlock: -75, lock: -85 };

const UNLOCK_MIN = -95;
const UNLOCK_MAX = -30;
const LOCK_MIN = -100;
const LOCK_MAX = -35;
const MINIMUM_GAP = 5;

const clampNumber = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 与 APK T03ProximityThresholds.Companion.a(unlock, lock) 对齐的阈值修正。 */
export function sanitizeProximity(input?: Partial<T03ProximitySettings> | null): T03ProximitySettings {
  const rawUnlock = Number.isFinite(input?.unlock) ? Math.round(input!.unlock as number) : DEFAULT_PROXIMITY_SETTINGS.unlock;
  const rawLock = Number.isFinite(input?.lock) ? Math.round(input!.lock as number) : DEFAULT_PROXIMITY_SETTINGS.lock;
  const unlock = clampNumber(rawUnlock, UNLOCK_MIN, UNLOCK_MAX);
  const lockUpper = Math.min(LOCK_MAX, unlock - MINIMUM_GAP);
  const lock = clampNumber(rawLock, LOCK_MIN, lockUpper);
  return { enabled: input?.enabled === true, unlock, lock };
}

export function proximityPresetId(settings: Pick<T03ProximitySettings, 'unlock' | 'lock'>): T03ProximityPreset['id'] | null {
  const hit = T03_PROXIMITY_PRESETS.find(preset => preset.unlock === settings.unlock && preset.lock === settings.lock);
  return hit ? hit.id : null;
}

export function proximityPreset(id: T03ProximityPreset['id']): T03ProximityPreset {
  return T03_PROXIMITY_PRESETS.find(preset => preset.id === id) ?? T03_PROXIMITY_PRESETS[1];
}

export type ProximityAction = 'unlock' | 'lock';

const MIN_ACTION_GAP_MS = 3_000;
const LOCK_COOLDOWN_MS = 12_000;
const SAMPLE_GAP_MS = 2_500;
const LOCK_MIN_SAMPLES = 3;
const LOCK_MIN_SPAN_MS = 2_000;

/** 纯状态机：喂入 (RSSI, 时间戳) 返回需要执行的自动动作（或 null）。 */
export class T03ProximityController {
  /** 最近一次感应动作后车辆是否处于解锁状态（a） */
  private unlocked = false;
  /** 用户手动上锁，靠近解锁暂停直到离开范围（b） */
  private manualLocked = false;
  /** 车辆拒绝 / 缺少操作密码导致暂停（c） */
  private paused = false;
  /** 本次“离开”判定的首次采样时间（d） */
  private firstBelowAt: number | null = null;
  /** 连续低于上锁阈值的采样次数（e） */
  private belowCount = 0;
  /** 上一次采样时间（f） */
  private lastSampleAt: number | null = null;
  /** 上一次动作时间（g） */
  private lastActionAt: number | null = null;
  /** 上锁后的冷却截止时间（h） */
  private unlockNotBefore = -Infinity;

  get isPaused() { return this.paused; }
  get isManualLocked() { return this.manualLocked; }
  get isUnlocked() { return this.unlocked; }

  reset() {
    this.unlocked = false;
    this.manualLocked = false;
    this.paused = false;
    this.firstBelowAt = null;
    this.belowCount = 0;
    this.lastSampleAt = null;
    this.lastActionAt = null;
    this.unlockNotBefore = -Infinity;
  }

  resetSampling() {
    this.firstBelowAt = null;
    this.belowCount = 0;
    this.lastSampleAt = null;
  }

  markManualLock(nowMs: number) {
    this.unlocked = false;
    this.manualLocked = true;
    this.firstBelowAt = null;
    this.belowCount = 0;
    this.lastActionAt = nowMs;
  }

  markManualUnlock(nowMs: number) {
    this.unlocked = true;
    this.manualLocked = false;
    this.firstBelowAt = null;
    this.belowCount = 0;
    this.lastActionAt = nowMs;
  }

  pause() {
    this.paused = true;
    this.firstBelowAt = null;
    this.belowCount = 0;
  }

  resume() {
    this.paused = false;
    this.firstBelowAt = null;
    this.belowCount = 0;
  }

  /** 车辆回执后更新状态：成功则更新解锁/冷却标记；失败则暂停感应。 */
  onResult(action: ProximityAction, ok: boolean, nowMs: number) {
    if (!ok) {
      this.pause();
      return;
    }
    if (action === 'unlock') {
      this.unlocked = true;
      this.manualLocked = false;
      this.lastActionAt = nowMs;
      this.unlockNotBefore = -Infinity;
    } else {
      this.unlocked = false;
      this.lastActionAt = nowMs;
      this.unlockNotBefore = nowMs + LOCK_COOLDOWN_MS;
    }
    this.firstBelowAt = null;
    this.belowCount = 0;
  }

  /** 指令未发出/超时：记录时间避免每个采样重复触发。 */
  noteAttemptFailed(nowMs: number) {
    this.lastActionAt = nowMs;
    this.firstBelowAt = null;
    this.belowCount = 0;
  }

  /**
   * 喂入一次 RSSI 采样。返回 'unlock' / 'lock' 表示需要发出的自动动作。
   * 阈值来自当前无感设置；时间戳为毫秒。
   */
  feed(rssi: number, nowMs: number, thresholds: Pick<T03ProximitySettings, 'unlock' | 'lock'>): ProximityAction | null {
    if (this.paused) return null;
    if (!Number.isFinite(rssi) || rssi >= 0 || rssi <= -127) return null;
    if (this.lastSampleAt !== null && nowMs - this.lastSampleAt > SAMPLE_GAP_MS) {
      this.firstBelowAt = null;
      this.belowCount = 0;
    }
    this.lastSampleAt = nowMs;

    if (rssi >= thresholds.unlock) {
      this.firstBelowAt = null;
      this.belowCount = 0;
      if (this.unlocked || this.manualLocked) return null;
      if (nowMs < this.unlockNotBefore) return null;
      if (this.lastActionAt !== null && nowMs - this.lastActionAt < MIN_ACTION_GAP_MS) return null;
      return 'unlock';
    }

    if (rssi > thresholds.lock) {
      this.firstBelowAt = null;
      this.belowCount = 0;
      return null;
    }

    // rssi <= lock
    if (this.firstBelowAt === null) this.firstBelowAt = nowMs;
    this.belowCount += 1;
    if (this.belowCount < LOCK_MIN_SAMPLES) return null;
    if (nowMs - this.firstBelowAt < LOCK_MIN_SPAN_MS) return null;
    if (!this.unlocked) {
      // 尚未自动解锁（例如手动上锁）时，离开范围后恢复靠近解锁。
      this.manualLocked = false;
      return null;
    }
    if (nowMs < this.unlockNotBefore) return null;
    if (this.lastActionAt !== null && nowMs - this.lastActionAt < MIN_ACTION_GAP_MS) return null;
    return 'lock';
  }
}
