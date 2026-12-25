import type { PreparationPreset } from '../data/cloud/preparation';
import { readSetting } from '../data/localDatabase';
import { Capacitor, registerPlugin } from '@capacitor/core';

export interface DesktopState {
  vehicle: string;
  quickTarget: string;
  soc: string;
  range: string;
  rangeLabel: string;
  fuel: string;
  state: string;
  charging: string;
  chargeStatus: string;
  power: string;
  inside: string;
  locked: string;
  odometer: string;
  updatedAt: string;
  colorScheme: 'light' | 'dark';
  climateOn: boolean;
  trunkOpen: boolean;
  lockAction: string;
  climateAction: string;
  trunkAction: string;
  findAction: string;
  simulated: boolean;
  canLock: boolean;
  canControl: boolean;
  canTrunk: boolean;
  canFind: boolean;
  doorState: string;
  doorOpen: boolean;
  windowState: string;
  windowOpen: boolean;
  controlNote: string;
  controlAt: number;
  opacity: number;
}
/** 控车成功后三分钟内，桌面卡片在预估续航旁挂「控车成功」徽标。 */
const controlNoteWindow = 180_000;
let controlSuccessAt = 0;
export function markControlSuccess() { controlSuccessAt = Date.now(); }
export function recentControlSuccess() { return Date.now() - controlSuccessAt < controlNoteWindow ? controlSuccessAt : 0; }
export const widgetOpacityKey = 'widget-opacity';
export const widgetOpacityChanged = 'widget-settings-changed';
export function readWidgetOpacity() {
  // 默认 0（不透明）。之前默认 100 会让全新安装/重装后的卡片背景透明度变成 0，
  // 看起来像「小组件不显示信息」——localStorage 里没存过这个键时就会踩到。
  const raw = Number(readSetting(widgetOpacityKey, 0));
  return Number.isFinite(raw) ? Math.min(100, Math.max(0, Math.round(raw))) : 0;
}
export type WidgetControlRequest = { action: string; vehicle: string };
type QuickTarget = { id: string; title: string; preset: boolean };
type QuickCatalog = { targets: QuickTarget[]; tiles: Record<string, QuickTarget> };
type WidgetLaunch = { action?: string; target?: string };
export type DemoQuickEffect = { action: string; vehicleId: string; preset?: PreparationPreset };
const plugin = registerPlugin<{
  update(options: { summary: DesktopState }): Promise<void>;
  clear(): Promise<void>;
  take(): Promise<WidgetLaunch>;
  takeDemo(): Promise<{effects: string}>;
  publishQuick(options: QuickCatalog): Promise<void>;
  addTile(options: { slot: string }): Promise<{ message: string }>;
  openShortcuts(): Promise<void>;
  closeControl(): Promise<void>;
  diagnose(): Promise<{ detail: string }>;
  setCarImage(options: { data: string }): Promise<{ bytes?: number }>;
}>('LeapWidget');
/** 最近一次写共享快照失败的原因；成功后清空。用来在「我的/设置」里给出可见提示。 */
let widgetSyncIssue = '';
/** 最近一次调用桌面卡片插件的结果，导出诊断报告时用来区分「写失败」还是「扩展读不到」。 */
let widgetSyncState = { attempts: 0, ok: 0, failed: 0, lastAt: '', lastOkAt: '', lastErrorAt: '', lastResult: 'never' };
/** 真实 2D 车图（官方资源包、本车颜色）的写入状态；导出诊断报告时会带出。 */
let widgetCarState = { sent: '', result: 'never', bytes: 0, error: '' };
export function readWidgetCarState() { return { ...widgetCarState }; }
export function readWidgetSyncIssue() { return widgetSyncIssue; }
export function readWidgetSyncState() { return { ...widgetSyncState, issue: widgetSyncIssue }; }
export function notifyWidgetSync(issue: string) {
  widgetSyncIssue = issue;
  window.dispatchEvent(new Event('leapmore-widget-sync'));
}
function recordWidgetSync(ok: boolean, message: string) {
  const at = new Date().toISOString();
  widgetSyncState = {
    ...widgetSyncState, attempts: widgetSyncState.attempts + 1,
    ok: widgetSyncState.ok + (ok ? 1 : 0), failed: widgetSyncState.failed + (ok ? 0 : 1),
    lastAt: at, lastResult: ok ? 'ok' : 'rejected', lastOkAt: ok ? at : widgetSyncState.lastOkAt,
    lastErrorAt: ok ? widgetSyncState.lastErrorAt : at,
  };
  if (ok) { if (widgetSyncIssue) notifyWidgetSync(''); } else notifyWidgetSync(message || '写入桌面卡片失败');
}
export const widgetBridge = {
  async takeDemo(): Promise<DemoQuickEffect[]> {
    if (!['android','ios'].includes(Capacitor.getPlatform())) return [];
    return JSON.parse((await plugin.takeDemo()).effects);
  },
  async publishQuick(catalog: QuickCatalog) {
    if (['ios', 'android'].includes(Capacitor.getPlatform())) await plugin.publishQuick(catalog).catch(() => {});
  },
  async addTile(slot: string) { return (await plugin.addTile({ slot })).message; },
  openShortcuts: () => plugin.openShortcuts(),
  // 桌面快照写不进去时以前是 .catch(() => {}) 静默吞掉：重装后 App Group 不可用/扩展未装，
  // 卡片会一直停在「待同步」而 App 里毫无提示。现在保留错误并广播，让界面能告知原因。
  async update(state: DesktopState) {
    if (!Capacitor.isPluginAvailable('LeapWidget')) { recordWidgetSync(false, '未检测到桌面卡片插件'); return; }
    try {
      await plugin.update({ summary: state });
      recordWidgetSync(true, '');
    } catch (error) {
      const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error);
      recordWidgetSync(false, message || '写入桌面卡片失败');
    }
  },
  async take(): Promise<WidgetLaunch> { return ['openharmony', 'ios'].includes(Capacitor.getPlatform()) ? plugin.take() : {}; },
  async clear() {
    if (!Capacitor.isPluginAvailable('LeapWidget')) return;
    try { await plugin.clear(); } catch { /* 退出登录清卡片失败不影响流程 */ }
  },
  async closeControl() { await plugin.closeControl().catch(() => {}); },
  /** 把真实 2D 车图（官方资源包 PNG，本车颜色）写进共享容器，桌面卡片优先显示它；同一张图不重复写。 */
  async setCarImage(dataUrl: string) {
    if (!Capacitor.isPluginAvailable('LeapWidget')) return;
    if (!/^data:image\//.test(dataUrl) || dataUrl.length < 128) return;
    const fingerprint = dataUrl.length + ':' + dataUrl.slice(-64);
    if (fingerprint === widgetCarState.sent && widgetCarState.result === 'ok') return;
    try {
      const res = await plugin.setCarImage({ data: dataUrl });
      widgetCarState = { sent: fingerprint, result: 'ok', bytes: Number(res?.bytes ?? 0), error: '' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error);
      widgetCarState = { ...widgetCarState, result: 'rejected', error: message || '车图写入失败' };
    }
  },
  /** 原生侧 App Group 自检：容器解析方式、entitlements、扩展最近一次读取视角（导出诊断报告用）。 */
  async diagnose(): Promise<string> {
    if (!Capacitor.isPluginAvailable('LeapWidget')) return 'unavailable';
    try { return (await plugin.diagnose()).detail; } catch (error) {
      return 'error:' + (error instanceof Error ? error.message : String(error));
    }
  },
};

export function androidWidgetControl(): WidgetControlRequest | null {
  if (Capacitor.getPlatform() !== 'android') return null;
  const params = new URLSearchParams(location.search);
  const action = params.get('widget-control');
  const vehicle = params.get('vehicle');
  return action && vehicle && ['lock', 'climate', 'trunk', 'find'].includes(action) ? { action, vehicle } : null;
}
