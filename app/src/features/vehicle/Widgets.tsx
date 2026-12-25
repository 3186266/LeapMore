import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CSSProperties } from 'react';
import { App as NativeApp } from '@capacitor/app';
import widgetPalette from '../../data/widgetPalette.json';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AppBar, Seg, Sheet, asset, clock, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { ControlNotice } from './commands';
import { chargeLabels, useVehicleControls } from './controls';
import { sealsSnapshot } from './VehicleSeals';
import { readWidgetOpacity, recentControlSuccess, widgetOpacityChanged, widgetOpacityKey, widgetBridge } from '../../platform/widgets';
import { saveSetting } from '../../data/localDatabase';
import type { WidgetControlRequest, DesktopState } from '../../platform/widgets';

type WidgetSize = 'small' | 'medium' | 'large';
/** 真实 2D 车图：官方 /carpicture/key/package 资源包按本车颜色渲染的 PNG（data URL）。 */
function useWidgetCarPicture(model: ReturnType<typeof useModelContext>) {
  const query = useQuery({
    queryKey: ['cloud', 'car-picture', model.cloudKey], enabled: !!model.client && !!model.vehicleId && !model.expired,
    queryFn: () => model.client!.getCarPicture(model.vehicleId), retry: false, staleTime: 600_000,
  });
  return typeof query.data === 'string' ? query.data : '';
}
/** 官方 2D 车图预处理后交给原生写共享容器：
 *  1) 缩到长边 ≤540，控制扩展解码内存与文件体积；
 *  2) 竖放的俯视车图（高 > 宽）旋转 90° 成横放，卡片车图框是 104x58 的横框，竖图按比例适配会显得很小；
 *  3) 裁掉四周透明留白（保留 2% 余量），让车在框里更饱满。 */
async function shrinkCarPicture(dataUrl: string): Promise<string> {
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = reject;
      node.src = dataUrl;
    });
    const natural = { w: image.naturalWidth, h: image.naturalHeight };
    if (!natural.w || !natural.h) return dataUrl;
    const portrait = natural.h > natural.w * 1.1;
    const boxW = portrait ? natural.h : natural.w;
    const boxH = portrait ? natural.w : natural.h;
    const scale = Math.min(1, 540 / Math.max(boxW, boxH));
    const dw = Math.max(1, Math.round(boxW * scale));
    const dh = Math.max(1, Math.round(boxH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    const w = Math.max(1, Math.round(natural.w * scale));
    const h = Math.max(1, Math.round(natural.h * scale));
    ctx.translate(dw / 2, dh / 2);
    if (portrait) ctx.rotate(Math.PI / 2);
    ctx.drawImage(image, -w / 2, -h / 2, w, h);
    try {
      const pixels = ctx.getImageData(0, 0, dw, dh).data;
      let minX = dw, minY = dh, maxX = -1, maxY = -1;
      for (let y = 0; y < dh; y++) {
        for (let x = 0; x < dw; x++) {
          if (pixels[(y * dw + x) * 4 + 3] > 8) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX > minX && maxY > minY) {
        const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.02) + 1;
        const sx = Math.max(0, minX - pad), sy = Math.max(0, minY - pad);
        const sw = Math.min(dw - sx, maxX - minX + 1 + pad * 2);
        const sh = Math.min(dh - sy, maxY - minY + 1 + pad * 2);
        if (sw < dw || sh < dh) {
          const trimmed = document.createElement('canvas');
          trimmed.width = sw;
          trimmed.height = sh;
          trimmed.getContext('2d')?.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
          return trimmed.toDataURL('image/png');
        }
      }
    } catch { /* 读像素失败就沿用未裁剪的图 */ }
    return canvas.toDataURL('image/png');
  } catch { return dataUrl; }
}
function usePublishWidgetCarImage(model: ReturnType<typeof useModelContext>) {
  const picture = useWidgetCarPicture(model);
  useEffect(() => {
    if (!/^data:image\//.test(picture)) return;
    let cancelled = false;
    void shrinkCarPicture(picture).then(data => { if (!cancelled) return widgetBridge.setCarImage(data); });
    return () => { cancelled = true; };
  }, [picture]);
  return picture;
}
function useWidgetData() {
  const model = useModelContext();
  const commands = useVehicleControls();
  const current = model.current;
  const range = current.range;
  const state = model.expired ? '会话失效' : model.scenario === 'offline' ? (model.simulated ? '离线' : '车况读取失败') : current.driving ? '行驶中' :
    model.scenario === 'stale' ? '数据过期' : current.driving === false ? '已驻车' : '状态未知';
  const controls = [
    { id: 'lock', icon: commands.locked === false ? 'lock' : 'unlock', label: commands.locked === false ? '上锁' : '解锁', title: commands.lockTitle, invoke: commands.lock, enabled: !commands.reason('lock'), active: commands.locked === false },
    { id: 'climate', icon: 'fan', label: '空调', title: commands.climateTitle, invoke: commands.toggleClimate, enabled: !commands.reason('climate'), active: commands.climateOn },
    { id: 'trunk', icon: commands.trunk ? 'tailgateOpen' : 'tailgate', label: '后备箱', title: commands.trunkTitle, invoke: commands.toggleTrunk, enabled: !commands.reason('trunk'), active: commands.trunk === true },
    { id: 'find', icon: 'find', label: '寻车', title: '鸣笛寻车', invoke: commands.find, enabled: !commands.reason('find'), active: false },
  ] as const;
  return { model, current, commands, controls, range, state };
}
const widgetVehicle = (model: ReturnType<typeof useModelContext>) => model.mode === 'cloud' ? model.cloudKey : model.mode + ':' + model.vehicleId;

// 摘要构造抽成独立函数：预览页改透明度时也要立刻发一次，
// 否则 PublishWidget 没挂在预览路由上，滑块拖了也不生效。
function buildSummary(args: {
  current: ReturnType<typeof useWidgetData>['current'];
  range: ReturnType<typeof useWidgetData>['range'];
  state: ReturnType<typeof useWidgetData>['state'];
  model: ReturnType<typeof useWidgetData>['model'];
  commands: ReturnType<typeof useWidgetData>['commands'];
  controls: ReturnType<typeof useWidgetData>['controls'];
  seals: ReturnType<typeof sealsSnapshot>;
  note: number;
  opacity: number;
}): DesktopState | null {
  const { current, range, state, model, commands, controls, seals, note, opacity } = args;
  if (!model.vehicle || model.expired) return null;
  return {
    vehicle: widgetVehicle(model),
    // 桌面直控要用的 quick target id，和 QuickControls 里 publishQuick 的 id 同构：
    // [profileScope, carId, vin]。拿不到（HA / 未登录 / 无 VIN）就是空串，卡片按钮自动回退到跳 App。
    quickTarget: model.mode === 'cloud' && model.vehicle.vin
      ? JSON.stringify([model.profileScope, model.vehicle.id, model.vehicle.vin]) : '',
    soc: value(current.soc) + (current.soc !== null ? '%' : ''),
    range: value(range) + ' km', rangeLabel: current.rangeLabel,
    fuel: current.powertrain === 'reev' ? value(current.fuel) + (current.fuel !== null ? '%' : '') : '',
    state, charging: chargeLabels[current.charging], chargeStatus: current.charging, power: current.power === null ? '' : value(current.power, 1) + ' kW',
    inside: value(current.inside, 1) + '℃', locked: commands.locked === null ? '锁状态未知' : commands.locked ? '已锁' : '未锁',
    odometer: model.canSee('mileage') ? value(current.odometer) + ' km' : '',
    updatedAt: clock(current.at),
    colorScheme: model.colorScheme, climateOn: !!commands.climateOn, trunkOpen: commands.trunk === true,
    lockAction: controls[0].label, climateAction: controls[1].label, trunkAction: controls[2].label, findAction: controls[3].label,
    simulated: model.simulated, canLock: controls[0].enabled, canControl: controls[1].enabled,
    canTrunk: controls[2].enabled, canFind: controls[3].enabled,
    doorState: seals.doorText, doorOpen: seals.doorOpen, windowState: seals.windowText, windowOpen: seals.windowOpen,
    controlNote: note ? '控车成功' : '', controlAt: Math.floor(note / 1000), opacity,
  };
}

// 会话失效或没绑车时也要发一张占位快照：否则发布门禁（!!summary || ...）永远不满足，
// 桌面卡片停在旧数据或空白上，用户看到的就是「小组件不显示信息」。
// 重装 IPA 会清空钥匙串，登录态随之失效——这是最常见的触发场景。
function placeholderSummary(model: ReturnType<typeof useWidgetData>['model'], opacity: number): DesktopState {
  return {
    vehicle: '', quickTarget: '', soc: '—', range: '— km', rangeLabel: '续航',
    fuel: '', state: model.expired ? '会话失效 · 打开 App 重新登录' : '未绑定车辆',
    charging: '未插枪', chargeStatus: 'unknown', power: '', inside: '—℃',
    locked: '—', odometer: '', updatedAt: clock(0),
    colorScheme: model.colorScheme, climateOn: false, trunkOpen: false,
    lockAction: '车锁', climateAction: '空调', trunkAction: '后备厢', findAction: '寻车',
    simulated: false, canLock: false, canControl: false, canTrunk: false, canFind: false,
    doorState: '', doorOpen: false, windowState: '', windowOpen: false,
    controlNote: '', controlAt: 0, opacity,
  };
}

export function PublishWidget() {
  const { current, range, state, model, commands, controls } = useWidgetData();
  const [, bump] = useState(0);
  const seals = sealsSnapshot(current.doors, current.windowStates, commands.trunk, commands.locked);
  const note = recentControlSuccess();
  const opacity = readWidgetOpacity();
  useEffect(() => {
    const refresh = () => bump(tick => tick + 1);
    window.addEventListener(widgetOpacityChanged, refresh);
    return () => window.removeEventListener(widgetOpacityChanged, refresh);
  }, []);
  usePublishWidgetCarImage(model);
  const real = buildSummary({ current, range, state, model, commands, controls, seals, note, opacity });
  const placeholder = !real && (model.vehicle || model.expired) ? placeholderSummary(model, opacity) : null;
  // 真实快照要等控制态就绪再发：刚启动那几百毫秒 canLock/canControl 还是 false，
  // 一旦发出去，桌面按钮会被写成不可点的灰色并停在那张快照上（用户看到的就是「不能控车」）。
  // 占位快照不受这个限制——它本来就是用来告诉用户「会话失效/未绑车」的。
  const controlReady = model.simulated || model.mode === 'ha' || model.scenario === 'offline' || model.controlStateReady;
  const summary = real && !controlReady ? null : real ?? placeholder;
  const serialized = JSON.stringify(summary);
  const ready = model.booted && commands.demoControlsReady && (!!summary || model.simulated || model.mode === 'ha' || model.scenario === 'offline');
  useEffect(() => {
    if (!ready) return;
    const next = JSON.parse(serialized) as typeof summary;
    if (next) void widgetBridge.update(next); else void widgetBridge.clear();
  }, [ready, serialized]);
  // 快照没变时 WidgetKit 不会再触发刷新（比如重装后第一次打开 App、卡片还停在「待同步」），
  // 回到前台时按当前快照再写一遍并重载时间线，让桌面卡片自己恢复。
  useEffect(() => {
    if (!ready || !summary) return;
    let cancelled = false;
    const republish = () => { if (!cancelled) void widgetBridge.update(JSON.parse(serialized) as typeof summary); };
    // Capacitor WebView 在 iOS 上回到前台不一定触发 visibilitychange/focus，这里同时挂 appStateChange。
    const listener = NativeApp.addListener('appStateChange', ({ isActive }) => { if (isActive) republish(); });
    const onVisible = () => { if (document.visibilityState === 'visible') republish(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      void Promise.resolve(listener).then(handle => handle.remove()).catch(() => {});
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready, serialized]);
  return null;
}

export function WidgetAction() {
  const { controls, model, commands } = useWidgetData();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const handled = useRef(false);
  const kind = params.get('action');
  const intent = controls.find(c => c.id === kind);
  const refreshOnly = kind === 'refresh';
  useEffect(() => {
    if (handled.current || !model.booted || !model.vehicle || !commands.demoControlsReady) return;
    // 控制态还没就绪时不能静默吞掉这次点击（桌面点了没反应＝「小组件不能控车」），
    // 主动拉一次车况，等 controlStateReady 变 true 后这个 effect 会再跑一遍完成下发。
    if (model.mode === 'cloud' && !model.expired && !model.controlStateReady && model.scenario !== 'offline') {
      void model.refresh(true);
      return;
    }
    handled.current = true;
    navigate('/home', { replace: true });
    if (refreshOnly) { void model.refresh(true); return; }
    if (intent?.enabled) intent.invoke();
    else if (intent) model.setToast('当前状态无法执行该控车操作。');
  }, [model, commands.demoControlsReady, intent, navigate, refreshOnly]);
  return <p className="loading">正在打开车辆…</p>;
}

export function WidgetControl({ request }: { request: WidgetControlRequest }) {
  const { controls, model, commands } = useWidgetData();
  const intent = controls.find(control => control.id === request.action);
  const waiting = !model.booted || !commands.demoControlsReady || model.mode === 'cloud' && !!model.vehicle && !model.expired &&
    !model.controlStateReady && model.scenario !== 'offline';
  const [showProgress, setShowProgress] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setShowProgress(true), 800);
    return () => clearTimeout(timer);
  }, [waiting]);
  const error = waiting ? '' : model.expired || !model.vehicle ? '请打开 LeapMore 登录并同步车况。' :
    request.vehicle !== widgetVehicle(model) ? '桌面卡片里的车辆已切换，请打开 LeapMore 更新卡片。' :
    !intent?.enabled ? commands.reason(intent?.id ?? 'find')?.[0] ?? '当前状态无法执行该控车操作。' : '';
  const started = useRef(false);
  useEffect(() => {
    if (started.current || waiting || error || !intent) return;
    started.current = true;
    intent.invoke();
  }, [waiting, error, intent]);
  if (started.current || !waiting && !error) return commands.step === 'confirmed' ? <PublishWidget /> : null;
  if (waiting && !showProgress) return null;
  return <Sheet title="桌面控车" close={widgetBridge.closeControl} showClose>
    <p className="confirm-desc" role="status">{error || '正在读取车况…'}</p>
  </Sheet>;
}

/** 把十六进制色按透明度转成 rgba，用于预览里的半透明卡片背景。 */
function tint(hex: string, alpha: number) {
  const raw = hex.replace('#', '');
  const full = raw.length === 3 ? raw.split('').map(c => c + c).join('') : raw;
  const r = parseInt(full.slice(0, 2), 16), g = parseInt(full.slice(2, 4), 16), b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 100) / 100})`;
}

export function WidgetPreview() {
  const [size, setSize] = useState<WidgetSize>('medium');
  const [params] = useSearchParams();
  const { current, range, state, model, commands, controls } = useWidgetData();
  const [opacity, setOpacity] = useState(readWidgetOpacity);
  const palette = widgetPalette[model.colorScheme];
  const colors = Object.fromEntries(Object.entries(palette).map(([role, color]) => ['--widget-' + role, color]));
  if (opacity > 0) colors['--widget-surface'] = tint(palette.surface, 1 - opacity / 100);
  const seals = sealsSnapshot(current.doors, current.windowStates, commands.trunk, commands.locked);
  const note = recentControlSuccess();
  const stat = (v: string, unit: string, label: string) => <div className="widget-stat"><strong className="num">{v}<small>{v === '—' && unit === '%' ? '' : unit}</small></strong><span>{label}</span></div>;
  const logo = <img className="widget-logo" src={asset('leaplink-icon-simple.png')} alt="" />;
  const carPicture = usePublishWidgetCarImage(model);
  const car = <img className="widget-car" src={carPicture || asset('leapmore-widget-car.png')} alt="" />;
  const previewControls = size === 'medium' ? [
    ...controls.slice(0, 3),
    { id: 'refresh', icon: 'refresh' as const, label: '刷新车况', title: '刷新车况', invoke: () => void model.refresh(true), enabled: true, active: false },
  ] : controls;
  const charge = <span className="widget-charge-state" data-status={current.charging}><Icon name={current.charging === 'charging' ? 'bolt' : 'plug'} size={12} />{chargeLabels[current.charging]}</span>;
  const meter = (v: number | null, label: string, icon: 'battery' | 'fuel') => <div className={'widget-level ' + icon}>
    <span><Icon name={icon} size={15} />{label}</span><div className="widget-meter"><i style={{ width: (v ?? 0) + '%' }} /></div><b>{value(v)}{v !== null && '%'}</b></div>;
  function changeOpacity(next: number) {
    setOpacity(next);
    saveSetting(widgetOpacityKey, next);
    window.dispatchEvent(new Event(widgetOpacityChanged));
    // 预览页没挂 PublishWidget，滑块改完必须自己发一次，否则桌面卡片拿不到新透明度。
    const nextSummary = buildSummary({ current, range, state, model, commands, controls, seals, note, opacity: next })
      ?? (model.vehicle || model.expired ? placeholderSummary(model, next) : null);
    if (nextSummary) void widgetBridge.update(nextSummary);
  }
  return <><AppBar title="桌面卡片预览" back={params.get('from') === 'mine' ? '/mine' : '/home'} /><div className="page no-nav widget-page">
    <Seg current={size} options={[[ 'small', '小 · 2×2'], ['medium', '中 · 4×2'], ['large', '大 · 4×4']]} choose={setSize} label="卡片尺寸" />
    <ControlNotice />
    <div className="widget-desktop"><section className={'widget widget-' + size} style={colors as CSSProperties} aria-label="桌面预览">
      {size === 'medium' ? <div className="widget-medium-top">
        <div className="widget-medium-info"><div className="widget-big-range">{value(range)}<small>km</small></div>
          <div className="widget-range-line"><span className="widget-small-label">预估续航</span>
            {note && <span className="widget-control-note">控车成功</span>}</div>
          <div className="widget-battery-line"><i style={{ width: Math.min(100, Math.max(0, current.soc ?? 0)) + '%' }} /><b>{value(current.soc)}{current.soc !== null && '%'}</b></div>
          <div className="widget-update-line"><span className="widget-small-label">更新 {clock(current.at)}</span>
            <span className={'widget-seal' + (seals.windowOpen ? ' open' : '')}>{seals.windowText}</span>
            <span className={'widget-seal' + (seals.doorOpen ? ' open' : '')}>{seals.doorText}</span></div></div>
        {car}</div> :
      <div className="widget-range"><div>{stat(value(range), ' km', current.rangeLabel)}
        {size !== 'small' && <span className="widget-state">{state}</span>}</div>{size !== 'large' && stat(value(current.soc), '%', '电量')}
        {size === 'large' && logo}</div>}
      {size === 'large' && <div className="widget-levels">{meter(current.soc, '电量', 'battery')}{current.powertrain === 'reev' && meter(current.fuel, '油量', 'fuel')}</div>}
      {size !== 'medium' && <div className="widget-charging">{charge}{size === 'large' && current.power !== null && <b>{value(current.power, 1)} kW</b>}</div>}
      {size === 'large' && <div className="widget-metrics">{[
        ['车门', commands.locked === null ? '—' : commands.locked ? '已锁' : '未锁'],
        ['车内温度', value(current.inside, 1) + '℃'],
        ...(model.canSee('mileage') ? [['总里程', value(current.odometer) + ' km']] : []),
      ].map(([name, v]) => <div className="widget-metric" key={name}><span>{name}</span><b>{v}</b></div>)}</div>}
      <div className="widget-actions" role="group" aria-label="快捷控车">{(size === 'small' ? controls.slice(0, 2) : previewControls).map(c =>
        <button key={c.id} className={'widget-action' + (c.active ? ' on' : '')} disabled={!c.enabled} onClick={c.invoke} aria-label={c.title}>
          <Icon name={c.icon} /><span>{c.label}</span></button>)}</div>
    </section><div className="widget-caption">LeapMore</div></div>
    <div className="card widget-opacity-card">
      <div className="widget-opacity-head"><strong>卡片透明度</strong><output>{opacity}%</output></div>
      <input className="slide widget-opacity-range" type="range" min={0} max={100} step={5} value={opacity}
        aria-label="小组件透明度" aria-valuetext={opacity + '%'} onChange={e => changeOpacity(e.currentTarget.valueAsNumber)} />
      <p className="tiny muted">0% 为不透明，100% 完全透出壁纸。返回桌面后小组件会自动刷新。</p>
    </div>
  </div></>;
}
