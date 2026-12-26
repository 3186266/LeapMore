/** 「已陪伴」天数的来源与计算：购车日期 > 零跑交付天数 > 本机首次使用时间。 */

export type CompanionDaysSource = 'purchase' | 'cloud' | 'local';

/** 输出 yyyy-MM-dd（本地时区），用作日期输入上限。 */
export function dateInputValue(date = new Date()) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

/** 购车日期（含当日）到今天的陪伴天数；格式无效或晚于今天返回 null。 */
export function daysSinceDate(value: string, now = new Date()): number | null {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!matched) return null;
  const year = Number(matched[1]), month = Number(matched[2]), day = Number(matched[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const parsed = new Date(year, month - 1, day);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) return null;
  const start = parsed.getTime();
  if (!Number.isFinite(start)) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (start > today) return null;
  return Math.floor((today - start) / 86_400_000) + 1;
}

export function companionDays(input: { purchaseDate?: string; cloudDays?: number | null; since?: number | null; now?: number }): { days: number | null; source: CompanionDaysSource | null } {
  const now = input.now ?? Date.now();
  const manual = input.purchaseDate ? daysSinceDate(input.purchaseDate, new Date(now)) : null;
  if (manual !== null) return { days: manual, source: 'purchase' };
  if (typeof input.cloudDays === 'number' && Number.isFinite(input.cloudDays) && input.cloudDays >= 0) {
    return { days: Math.max(1, Math.round(input.cloudDays)), source: 'cloud' };
  }
  if (typeof input.since === 'number' && Number.isFinite(input.since)) {
    return { days: Math.max(1, Math.floor((now - input.since) / 86_400_000) + 1), source: 'local' };
  }
  return { days: null, source: null };
}
