import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Link } from 'react-router-dom';
import { useModelContext } from '../context';
import { ControlNotice } from './commands';
import { chargeLabels, presets, QuickButton, useVehicleControls } from './controls';
import { Hint, Sheet, clock, stamp, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/Icon';
import { ParkingPhoto, mapPoint } from './Location';
import { AmapView, homeMapAnchor } from './AmapView';
import { useAmapAddress } from './amapServices';
import { useChargingConfig, usePreheatSchedules } from './chargeSchedules';
import { useSetting } from '../../data/preferences';
import { tripDistanceSinceCharge } from '../records/SummaryCards';

export function Tires({ close }: { close: () => void }) {
  const { current, tireRange, tireAlerts, setTireRange } = useModelContext();
  const [editing, setEditing] = useState(false);
  const [min, setMin] = useState(String(tireRange.min));
  const [max, setMax] = useState(String(tireRange.max));
  const minimum = Number(min), maximum = Number(max);
  const valid = Number.isSafeInteger(minimum) && Number.isSafeInteger(maximum) && minimum > 0 && minimum < maximum;
  return <Sheet title="胎压" sub="车头朝前 · 冷胎胎压" close={close} showClose className="tire-sheet">
    <div className="tire-diagram">
      <svg className="tire-car" viewBox="0 0 100 180" aria-label="车辆顶视图"><rect x="22" y="8" width="56" height="164" rx="24" fill="var(--bg-soft)" stroke="var(--line-strong)" strokeWidth="2" />
        <path d="M29 46 Q50 32 71 46L66 65H34ZM34 115h32l5 23Q50 146 29 138Z" fill="var(--line-strong)" />
        <path d="M50 18l-7 9h14Z" fill="var(--accent)" />
        {[21, 73].map(x => [37, 124].map(y => <rect key={x + ':' + y} x={x} y={y} width="7" height="23" rx="2" fill="var(--text2)" />))}</svg>
      {['左前', '右前', '左后', '右后'].map((label, index) => <div className={'tire tire-point tire-' + index} data-pressure-alert={tireAlerts[index] || undefined} key={label}>
        <span>{label}</span><b>{value(current.tires[index])}</b><small>{tireAlerts[index] ? 'kPa · 异常' : 'kPa'}</small>
      </div>)}
    </div><div className="tire-footer"><span className="tiny muted">提醒范围 {tireRange.min}–{tireRange.max} kPa</span>
      <button className="link" aria-expanded={editing} onClick={() => { setMin(String(tireRange.min)); setMax(String(tireRange.max)); setEditing(!editing); }}>
        {editing ? '取消' : '设置范围'}</button></div>
    {editing && <form className="tire-range" onSubmit={e => { e.preventDefault(); if (valid) { setTireRange({ min: minimum, max: maximum }); setEditing(false); } }}>
      <label>最低胎压（kPa）<input type="number" inputMode="numeric" min={1} step={1} value={min} onChange={e => setMin(e.target.value)} /></label>
      <label>最高胎压（kPa）<input type="number" inputMode="numeric" min={1} step={1} value={max} onChange={e => setMax(e.target.value)} /></label>
      <button type="submit" className="btn accent sm" disabled={!valid}>保存范围</button>
      <span className="tiny muted">以车辆铭牌标注的冷胎压力为准。</span>
    </form>}
  </Sheet>;
}
function Entry({ icon, title, to, action, alert, scheduled }: { icon: IconName; title: string; to?: string; action?: () => void; alert?: boolean; scheduled?: boolean }) {
  const body = <><span className="entry-ic"><Icon name={icon} size={21} /></span><span className="entry-title">{title}</span></>;
  return to ? <Link className="card entry" to={to} data-scheduled={scheduled || undefined} aria-description={scheduled ? '已开启充电或电池预热预约' : undefined}>{body}</Link> :
    <button className="card entry" data-pressure-alert={alert || undefined} aria-description={alert ? '胎压异常' : undefined} onClick={action}>{body}</button>;
}

/** 车身与胎压：四轮胎压 + 门/窗/尾箱/遮阳帘状态，俯视车图居中。 */
function BodyTiresCard({ openTires, openWindows }: { openTires: () => void; openWindows: () => void }) {
  const m = useModelContext();
  const c = useVehicleControls();
  const v = m.current;
  const doors = v.doors ?? [];
  const windows = v.windowStates ?? [];
  const known = [...doors, ...windows].filter(x => x != null);
  const anyOpen = known.some(Boolean) || v.trunkOpen === true || v.sunshadeOpen === true;
  const windowOpen = windows.length ? windows.some(Boolean) : v.windowOpen === true;
  const tireCells = [0, 1, 2, 3];
  function tireCell(i: number) {
    const door = doors[i], win = windows[i];
    return <button type="button" key={i} className={'v14-tire' + (m.tireAlerts[i] ? ' alert' : '')} onClick={openTires}
      aria-label={['左前', '右前', '左后', '右后'][i] + '胎压 ' + value(v.tires[i]) + ' kPa'}>
      <span className="v14-tire-top"><b className="num">{value(v.tires[i])}</b><small>kPa</small></span>
      <span className="v14-tire-state"><i data-state={door === false ? 'closed' : door === true ? 'open' : 'unknown'} />{door === false ? '门关' : door === true ? '门开' : '门—'}
        <i data-state={win === false ? 'closed' : win === true ? 'open' : 'unknown'} />{win === false ? '窗关' : win === true ? '窗开' : '窗—'}</span>
    </button>;
  }
  return <section className="v14-card v14-seals" aria-label="车身与胎压">
    <div className="v14-seals-head">
      <b>车身与胎压</b>
      <div className="v14-seals-chips">
        <span className={'v14-chip' + (anyOpen ? ' warn' : ' green')}><i />{anyOpen ? '有开启' : '全部关闭'}</span>
        <button type="button" className={'v14-chip tap' + (windowOpen ? ' warn' : ' green')} onClick={openWindows}><i />{windowOpen ? '车窗开启' : '车窗关闭'}</button>
      </div>
    </div>
    <div className="v14-seals-grid">
      <div className="v14-tires-left">{tireCell(0)}{tireCell(2)}</div>
      <div className="v14-car-top">
        <svg viewBox="0 0 100 160" aria-hidden="true" className="v14-car-svg">
          <rect x="20" y="6" width="60" height="148" rx="26" fill="var(--v14-chip)" stroke="var(--line-strong)" strokeWidth="2" />
          <path d="M28 44 Q50 30 72 44L67 62H33Z" fill="var(--text2)" opacity=".55" />
          <path d="M33 112h34l4 22Q50 142 29 133Z" fill="var(--text2)" opacity=".55" />
          <path d="M50 16l-7 9h14Z" fill="var(--v14-blue)" />
          {[20, 72].flatMap(x => [34, 118].map(y => <rect key={x + ':' + y} x={x} y={y} width="8" height="24" rx="3" fill="var(--text2)" opacity=".7" />))}
        </svg>
        <button type="button" className="v14-trunk" onClick={() => c.toggleTrunk} disabled={!!c.reason('lock')}>
          <i data-open={v.trunkOpen === true || undefined} />尾箱 {v.trunkOpen === null || v.trunkOpen === undefined ? '—' : v.trunkOpen ? '开启' : '关闭'}
        </button>
      </div>
      <div className="v14-tires-right">{tireCell(1)}{tireCell(3)}</div>
    </div>
  </section>;
}

export function Home({ active, modelSlot }: { active: boolean; modelSlot: RefObject<HTMLDivElement> }) {
  const model = useModelContext();
  const c = useVehicleControls();
  const chargePlan = useChargingConfig(active);
  const { schedules: preheat } = usePreheatSchedules(active);
  const scheduled = model.canSee('control') && ((model.simulated ? c.settings.schedule : chargePlan.data?.enabled) || preheat.data?.some(plan => plan.enabled));
  const v = model.current;
  const [preset, showPreset] = useState(false);
  const presetTrigger = useRef<HTMLButtonElement>(null);
  const presetId = useId();
  const [tires, showTires] = useState(false);
  const [picture, showPicture] = useState(false);
  const [greeting, setGreeting] = useSetting<string>('homeGreeting', '尊贵的零跑车主');
  const [greetDraft, setGreetDraft] = useState<string | null>(null);
  const [compactMode, setCompactMode] = useSetting<boolean>('compactHome', false);
  const [carImage] = useSetting<string>('homeCarImage', '');
  useEffect(() => {
    if (!active) { showPreset(false); showTires(false); showPicture(false); setGreetDraft(null); }
  }, [active]);
  useEffect(() => {
    if (!active || !preset) return;
    const hide = (e: PointerEvent) => {
      if (!presetTrigger.current?.contains(e.target as Node) && !(e.target as Element).closest('.preset-bubble')) showPreset(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      showPreset(false);
      presetTrigger.current?.focus();
    };
    document.addEventListener('pointerdown', hide);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', hide); document.removeEventListener('keydown', escape); };
  }, [active, preset]);
  const controlBlocked = !!c.reason('climate');
  const point = v.location && v.location.coordinate !== 'unknown' ? mapPoint(v.location) : null;
  const { data: locationAddress, hasKey } = useAmapAddress(point, active && model.canSee('location') && !model.simulated);
  const mapTitle = locationAddress ? locationAddress.length > 8 ? '…' + locationAddress.slice(-8) : locationAddress : '车辆位置';
  const reev = v.powertrain === 'reev';
  const sinceCharge = tripDistanceSinceCharge(model.records.trips, model.records.charges);
  const updatedAt = model.simulated ? undefined : clock(v.reportedAt ?? v.at);
  const greetingText = greeting?.trim() || '尊贵的零跑车主';
  function saveGreeting() {
    const next = (greetDraft ?? '').trim();
    setGreeting(next || '尊贵的零跑车主');
    setGreetDraft(null);
  }
  return <div className={'home v14-home' + (compactMode ? ' v14-compact' : '')}>
    <div className="v14-topline">
      <div className="v14-tools">
        <span className="v14-status" data-active={v.driving || undefined}><i aria-hidden="true" />{v.driving == null ? '状态未知' : v.driving ? '行驶中' : '已驻车'}</span>
        <Link className="v14-status" data-active={v.charging === 'charging' || v.charging === 'done' || undefined} to="/charging">
          <Icon name={v.charging === 'charging' ? 'bolt' : 'plug'} size={13} />{chargeLabels[v.charging]}</Link>
        <button className="v14-refresh" aria-label="刷新" aria-busy={model.refreshing} disabled={model.refreshing}
          onClick={() => void model.refresh(true)}><Icon name="refresh" size={15} /></button>
      </div>
      <button type="button" className="v14-pill" aria-pressed={compactMode} onClick={() => setCompactMode(!compactMode)}>
        紧凑模式<Icon name="layout" size={14} /></button>
    </div>
    <div className="v14-welcome-row">
      {greetDraft !== null ? <input className="v14-welcome-input" autoFocus value={greetDraft} maxLength={16} aria-label="首页欢迎词"
        onChange={e => setGreetDraft(e.target.value)} onBlur={saveGreeting} onKeyDown={e => { if (e.key === 'Enter') saveGreeting(); if (e.key === 'Escape') setGreetDraft(null); }} /> :
        <h1 className="v14-welcome"><button type="button" title="双击修改欢迎词" onDoubleClick={() => setGreetDraft(greetingText)}>{greetingText}</button></h1>}
    </div>
    <section className="v14-card v14-range" aria-label="续航">
      <div className="v14-range-updated">{updatedAt ? '更新时间 ' + updatedAt : model.scenario === 'offline' ? '暂未读取到车况' : '等待车况更新'}</div>
      <div className="v14-range-body">
        <div className="v14-range-left">
          <div className="v14-range-value num">{value(v.range)}<i>km</i></div>
          <div className="v14-range-sub">预估续航 <b className="num">{value(v.soc)}{v.soc !== null && '%'}</b></div>
          <div className="v14-range-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={v.soc ?? undefined} aria-label="电量">
            <b style={{ width: Math.min(100, Math.max(0, v.soc ?? 0)) + '%' }} /></div>
          {reev && <div className="v14-fuel"><Icon name="fuel" size={13} />油量 {value(v.fuel)}% · 续航 {value(v.fuelRange)} km</div>}
        </div>
        <div className="home-model-slot v14-car-slot" ref={modelSlot} aria-hidden="true" />
        {carImage && <img className="v14-car-img" src={carImage} alt="" />}
      </div>
      <div className="hero-actions v14-quick">
        <QuickButton icon={c.locked === false ? 'doorLock' : 'doorUnlock'} label={c.locked === false ? '未锁车' : '已锁车'} title={c.lockTitle}
          status={c.locked === null ? '车门锁状态未知' : c.locked ? '车门已锁' : '车门未锁'} active={c.locked === false} onClick={c.lock} disabled={!!c.reason('lock')} />
        <QuickButton icon={c.trunk ? 'tailgateOpen' : 'tailgate'} label="后备箱" title={c.trunkTitle}
          status={c.trunk === null ? '后备箱状态未知' : c.trunk ? '后备箱未关' : '后备箱已关'} active={c.trunk === true} onClick={c.toggleTrunk} disabled={controlBlocked} />
        <QuickButton icon="carHorn" label="鸣笛" title="鸣笛寻车" status="鸣笛寻车" active={false} onClick={c.find} disabled={controlBlocked} />
        <QuickButton icon={c.shadeOpen ? 'roofShadeOpen' : 'roofShade'} label="遮阳帘" title="遮阳帘"
          status={c.shadeOpen === null ? '遮阳帘状态未知' : c.shadeOpen ? '遮阳帘未关' : '遮阳帘已关'} active={c.shadeOpen === true} onClick={c.shade} disabled={controlBlocked} />
      </div>
      <div className="v14-dots" aria-hidden="true"><i className="on" /><i /></div>
    </section>
    <section className="v14-card v14-duo" aria-label="里程">
      <div><small>总里程</small><b className="num">{value(v.odometer)}<i>km</i></b></div>
      <div><small>充电后行驶</small><b className="num">{sinceCharge === null ? '—' : sinceCharge.toFixed(1)}<i>km</i></b></div>
    </section>
    <div className="v14-row2">
      {model.canSee('location') ? <div className="v14-card v14-map">
        <Link to="/location" className="home-map-link" aria-label="查看车辆位置">
          {active && (point ? <div className="home-mini-map"><AmapView lat={point.lat} lon={point.lon} height="100%" preview illustrated={model.simulated} /></div> : <div className="map-bg" />)}
          <span className="v14-map-top"><span className="v14-map-pill"><Icon name="locate" size={12} />车辆位置</span><Icon name="chevron" size={14} /></span>
          {(point || model.simulated) && <span className="map-pin" aria-hidden="true" style={{ left: 100 * homeMapAnchor.x + '%', top: 100 * homeMapAnchor.y + '%' }}><Icon name="car" size={16} /></span>}
          <span className="v14-map-bottom">
            <b>{hasKey && locationAddress ? locationAddress : mapTitle}</b>
            <small>{hasKey ? '高德地图' : v.location?.at ? (model.simulated ? '2 分钟前' : stamp(v.location.at)) : '暂无定位'}</small>
          </span>
        </Link>
        <div className="map-pills"><button className="map-pill" onClick={() => showPicture(true)}><Icon name="camera" size={13} />驻车照片</button></div>
      </div> : <div className="v14-card v14-map grant-card"><div className="confirm-ic"><Icon name="locate" /></div><b>车辆定位未授权</b>
        <Link className="link" to="/vehicle-access">查看车辆授权</Link></div>}
      <div className="v14-card v14-climate">
        <div className="v14-cl-head">
          <Link to="/climate" className="v14-cl-link"><span className="v14-cl-title"><Icon name="fan" size={15} />空调</span>
            <small>{c.climateOn === null ? '状态未知' : c.climateOn ? '已开启' : '已关闭'}</small></Link>
          <button type="button" ref={presetTrigger} className={'v14-batch' + (preset ? ' on' : '')} disabled={controlBlocked}
            onClick={() => showPreset(!preset)} aria-label="空调预设" aria-expanded={preset} aria-controls={preset ? presetId : undefined}><Icon name="battery" size={12} />备车</button>
        </div>
        {preset && <div className="preset-bubble v14-bubble" id={presetId} role="group" aria-label="空调预设选项">{presets.map(p =>
          <button key={p[0]} className={'preset-opt' + (c.settings.climate.preset === p[0] ? ' on' : '')}
            onClick={() => { showPreset(false); c.preset(p); }}><span className="ic"><Icon name={p[1]} size={16} /></span>{p[0]}</button>)}</div>}
        <div className="v14-cl-body">
          <Link to="/climate" className="v14-cl-temp num" aria-label={'空调目标温度 ' + (c.targetTemp === null ? '未上报' : c.targetTemp + '℃')}>{value(c.targetTemp)}<i>℃</i></Link>
          <button type="button" className={'fan-btn' + (c.climateOn ? ' on' : '')} aria-label="空调开关" disabled={controlBlocked} onClick={c.toggleClimate}><Icon name="climateFan" size={18} /></button>
        </div>
        <div className="v14-cl-foot">车外 <b className="num">{value(v.outside, 1)}°C</b></div>
      </div>
    </div>
    <ControlNotice />
    {model.simulated && model.scenario === 'stale' && <Hint kind="warn" icon="clock">数据可能过期 · 38 分钟前</Hint>}
    <BodyTiresCard openTires={() => showTires(true)} openWindows={() => c.setSheet('windows')} />
    <div className="home-entries v14-entries">
      <Entry icon="plug" title="充电" to="/charging" scheduled={!!scheduled} />
      <Entry icon="tirePressure" title="胎压" alert={model.tireAlerts.some(Boolean)} action={() => showTires(true)} />
      <Entry icon="climatePresets" title="控制" to="/control" />
      <Entry icon="palette" title="外观" to="/appearance" />
    </div>
    <div className="v14-community"><Icon name="car" size={14} /><span>{model.simulated ? '模拟数据' : '数据来自零跑云'} · 非官方客户端</span></div>
    {model.mode === 'ha' && <div className="home-caption"><Link className="link" to="/login">登录零跑查看实时车况</Link></div>}
    {active && tires && <Tires close={() => showTires(false)} />}{active && picture && <ParkingPhoto close={() => showPicture(false)} />}
  </div>;
}
