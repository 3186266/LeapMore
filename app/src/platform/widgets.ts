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
}>('LeapWidget');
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
  async update(state: DesktopState) { if (Capacitor.isPluginAvailable('LeapWidget')) await plugin.update({ summary: state }).catch(() => {}); },
  async take(): Promise<WidgetLaunch> { return ['openharmony', 'ios'].includes(Capacitor.getPlatform()) ? plugin.take() : {}; },
  async clear() { if (Capacitor.isPluginAvailable('LeapWidget')) await plugin.clear().catch(() => {}); },
  async closeControl() { await plugin.closeControl().catch(() => {}); },
};

export function androidWidgetControl(): WidgetControlRequest | null {
  if (Capacitor.getPlatform() !== 'android') return null;
  const params = new URLSearchParams(location.search);
  const action = params.get('widget-control');
  const vehicle = params.get('vehicle');
  return action && vehicle && ['lock', 'climate', 'trunk', 'find'].includes(action) ? { action, vehicle } : null;
}
