/**
 * 充电时间估算。
 *
 * 三种「时间」在充电页都要显示，但来源和可靠度不同，必须分开算、分开标注：
 *
 * 1) 剩余时间（还剩多久充满）
 *    - 首选车端信号 1200（chargeRemainTime），单位分钟，车辆自己算的最准；
 *    - 1200 未上报时用「待补电量 ÷ 当前功率」估算：
 *      待补 kWh = 容量 × (目标 SOC − 当前 SOC) / 100，再按目标功率折算分钟。
 * 2) 所需时间（本次充电总共需要多久）
 *    - 有 1200 时 = 已用时 + 剩余时间，反映全程时长；
 *    - 无 1200 时用同一套功率模型从「本次开始 SOC」算到目标 SOC。
 * 3) 预计充满时刻
 *    - 有 1200 → 现在 + 剩余；无 1200 → 用功率模型算出的剩余时间。
 *
 * 功率取「效率折损后」的入电功率：交流按 acEfficiency、直流按 dcEfficiency 折算，
 * 否则用 92% 兜底，避免用桩端功率高估入电速度、把时间算短一半。
 */

export interface ChargeTiming {
  /** 剩余分钟数；null 表示既没有 1200 也无法估算。 */
  remainingMin: number | null;
  /** 本次充电预计总时长（分钟）；null 表示算不出来。 */
  totalMin: number | null;
  /** 预计充满时刻（ms）。 */
  finishAt: number | null;
  /** 已充电分钟数，用于「所需时间」与进度。 */
  elapsedMin: number | null;
  /** 该数值的来源，决定 UI 是否加「估算」标记。 */
  source: 'vehicle' | 'estimate' | 'none';
  /** 估算用的入电功率（kW），用于提示气/解释。 */
  effectivePowerKw: number | null;
}

export interface ChargeTimingInput {
  /** 当前 SOC（%）。 */
  soc: number | null;
  /** 本次充电开始时的 SOC（%），无则退回当前 SOC（表示只算剩余）。 */
  startSoc?: number | null;
  /** 充电目标 SOC（%），来自充电上限设置。 */
  targetSoc: number | null;
  /** 当前充电功率（kW，桩端）。 */
  powerKw: number | null;
  /** 电池可用容量（kWh）。 */
  capacityKwh: number | null;
  /** 本次充电已进行分钟数。 */
  elapsedMin?: number | null;
  /** 效率折损，0–1。 */
  efficiency?: number;
  /** 车端直接给出的剩余分钟（信号 1200）。 */
  vehicleRemainMin?: number | null;
  /** 当前时刻，便于测试注入。 */
  now?: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 把分钟数转成「1 小时 25 分」这种口语时长。 */
export function formatMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  const total = Math.round(clamp(minutes, 0, 24 * 60));
  if (total < 1) return '不足 1 分';
  if (total < 60) return total + ' 分';
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? hours + ' 小时 ' + rest + ' 分' : hours + ' 小时';
}

/** 分钟 → 「时:分」紧凑写法，用于卡片里节省横向空间。 */
export function shortMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  const total = Math.round(clamp(minutes, 0, 24 * 60));
  if (total < 60) return total + ' 分';
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? hours + ' 时 ' + rest + ' 分' : hours + ' 时';
}

/** 本次充电进度（0–100）。缺开始 SOC 时无法判断进度，返回 0 而不是瞎填。 */
export function chargeProgress(soc: number | null, startSoc: number | null, targetSoc: number | null): number {
  if (soc === null || startSoc === null || targetSoc === null) return 0;
  const span = targetSoc - startSoc;
  if (!(span > 0.5)) return 0;
  return clamp((soc - startSoc) / span * 100, 0, 100);
}

export function chargeTiming(input: ChargeTimingInput): ChargeTiming {
  const now = input.now ?? Date.now();
  const efficiency = input.efficiency && input.efficiency > 0.3 && input.efficiency <= 1 ? input.efficiency : 0.92;
  const elapsedMin = input.elapsedMin !== undefined && input.elapsedMin !== null && Number.isFinite(input.elapsedMin)
    ? Math.max(0, input.elapsedMin) : null;

  const soc = input.soc;
  const target = input.targetSoc;
  const capacity = input.capacityKwh;
  const power = input.powerKw;
  const effectivePowerKw = power !== null && power > 0 && power <= 400 ? power * efficiency : null;

  /** 用功率模型估算「从 fromSoc 充到 target 还要多久」。 */
  const modelMinutes = (fromSoc: number | null): number | null => {
    if (fromSoc === null || target === null || capacity === null || !(capacity > 0)) return null;
    if (effectivePowerKw === null || effectivePowerKw <= 0) return null;
    const gap = target - fromSoc;
    if (!(gap > 0.5)) return 0;
    const needKwh = capacity * gap / 100;
    const minutes = needKwh / effectivePowerKw * 60;
    // 超出 24 小时的推算没有意义（多半是功率或容量填错），直接放弃而不是显示离谱数字。
    return minutes > 0 && minutes <= 24 * 60 ? minutes : null;
  };

  // ① 车端 1200 优先：车辆自己算的值比任何模型都准。
  const vehicleRemain = input.vehicleRemainMin;
  if (vehicleRemain !== null && vehicleRemain !== undefined && Number.isFinite(vehicleRemain) && vehicleRemain >= 0 && vehicleRemain <= 24 * 60) {
    const remaining = Math.round(vehicleRemain);
    return {
      remainingMin: remaining,
      totalMin: elapsedMin !== null ? Math.round(elapsedMin + remaining) : null,
      finishAt: now + remaining * 60_000,
      elapsedMin,
      source: 'vehicle',
      effectivePowerKw,
    };
  }

  // ② 没有 1200：按当前功率估剩余；功率也没有就彻底放弃，绝不瞎猜。
  const remaining = modelMinutes(soc);
  if (remaining === null) {
    return { remainingMin: null, totalMin: null, finishAt: null, elapsedMin, source: 'none', effectivePowerKw };
  }
  const remainingMin = Math.max(0, Math.round(remaining));
  // 总时长：从本次开始 SOC 起算，比「已用 + 剩余」更稳（开始 SOC 缺失时退回已用 + 剩余）。
  const fromStart = input.startSoc !== null && input.startSoc !== undefined ? modelMinutes(input.startSoc) : null;
  const totalMin = fromStart !== null && fromStart >= remainingMin
    ? Math.round(fromStart)
    : elapsedMin !== null ? Math.round(elapsedMin + remainingMin) : null;
  return {
    remainingMin,
    totalMin,
    finishAt: now + remainingMin * 60_000,
    elapsedMin,
    source: 'estimate',
    effectivePowerKw,
  };
}
