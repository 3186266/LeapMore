export type DoorLockState = 'unknown' | 'locked' | 'unlocked';

/** 从本机持久记录中还原最近门锁状态；没有记录或值非法时为未知。 */
export function storedDoorState(value: unknown): DoorLockState {
  return value === 'locked' || value === 'unlocked' ? value : 'unknown';
}

/**
 * 云端车况门锁状态是否用于「最近门锁状态」：
 * 本机已有蓝牙回执记录时以更近的蓝牙回执为准（返回 null 不覆盖）；否则采用车况状态。
 */
export function cloudDoorState(stored: unknown, cloudLocked: boolean | null | undefined): DoorLockState | null {
  if (cloudLocked !== true && cloudLocked !== false) return null;
  if (stored === 'locked' || stored === 'unlocked') return null;
  return cloudLocked ? 'locked' : 'unlocked';
}

/** 门锁指令对应的结果状态；寻车/后备箱等不改门锁。 */
export function doorAfterAction(action: string): DoorLockState | null {
  return action === 'lock' ? 'locked' : action === 'unlock' ? 'unlocked' : null;
}
