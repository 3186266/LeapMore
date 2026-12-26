import { TimePicker } from '../../ui/Picker';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AppBar, Hint, Section, Seg, Sheet, clock, stamp, Switch, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { chargeProgress, chargeTiming, shortMinutes } from '../../data/chargeTiming';
import { ControlNotice } from './commands';
import { CabinHeatingRows, chargeLabels, useVehicleControls } from './controls';
import { BatteryPreheat } from './BatteryPreheat';
import { useChargingConfig } from './chargeSchedules';
import { repeatLabel, WeekdaySelector } from './WeekdaySelector';
import { ChargeRecordCard } from '../records/SummaryCards';

const modes = [['cool', '制冷'], ['heat', '制热'], ['vent', '通风'], ['def', '除霜']] as const;
const speeds = [1, 2, 3, 4, 5].map(i => [i, i] as const);
const levels = [[0, '关'], [1, 1], [2, 2], [3, 3]] as const;
export function ClimatePage() {
  const model = useModelContext();
  const c = useVehicleControls();
  const settings = c.climate;
  const [draft, setDraft] = useState<Partial<typeof settings>>({});
  const values = { ...settings, ...draft };
  const blocked = !!c.reason('climate');
  const dirty = Object.keys(draft).length > 0;
  function edit<K extends keyof typeof settings>(key: K, value: (typeof settings)[K]) {
    const next = { ...draft, [key]: value };
    if (settings[key] === value) delete next[key];
    setDraft(next);
  }
  return <><AppBar title="空调" back="/home" /><div className="page no-nav climate-page">
    <ControlNotice />
    <Section className="climate-main">
      <div className="climate-status"><span>车内 <b className="num">{value(model.current.inside, 1)}℃</b></span>
        <button className={'climate-power' + (c.climateOn ? ' on' : '')} aria-label="空调电源" aria-pressed={c.climateOn === true} disabled={blocked} onClick={c.toggleClimate}><Icon name="fan" size={17} />
          {c.climateOn === null ? '状态未知' : c.climateOn ? '已开启' : '已关闭'}</button></div>
      <div className="climate-stepper">
        <button className="round-btn" aria-label="降低目标温度" disabled={values.temp <= 16 || blocked} onClick={() => edit('temp', values.temp - 1)}><Icon name="minus" size={21} /></button>
        <div><div className="climate-target num">{value(dirty ? values.temp : c.targetTemp, 1)}<span>℃</span></div><div className="muted">{dirty || c.targetTemp !== null ? '目标温度' : '目标温度未上报'} {dirty && <span className="pill pending">待发送</span>}</div></div>
        <button className="round-btn" aria-label="提高目标温度" disabled={values.temp >= 30 || blocked} onClick={() => edit('temp', values.temp + 1)}><Icon name="plus" size={21} /></button>
      </div>
      <div className="climate-row"><span>模式</span><Seg label="模式" current={values.mode} options={modes} choose={v => edit('mode', v)} disabled={blocked} /></div>
      <div className="climate-row"><span>风量</span><Seg label="风量" current={values.fan} options={speeds} choose={v => edit('fan', v)} disabled={blocked} /></div>
    </Section>
    {(settings.seat >= 0 || settings.vent >= 0) && <Section className="climate-seats"><h2>主驾座椅</h2>
      {settings.seat >= 0 && <div className="climate-row"><span>加热</span><Seg label="加热" current={values.seat} options={levels} choose={v => model.simulated ? edit('seat', v) : c.seat('seat', v)} disabled={blocked} /></div>}
      {settings.vent >= 0 && <div className="climate-row"><span>通风</span><Seg label="通风" current={values.vent} options={levels} choose={v => model.simulated ? edit('vent', v) : c.seat('vent', v)} disabled={blocked} /></div>}
    </Section>}
    {c.hasCabinHeating && <Section><CabinHeatingRows /></Section>}
    <button className="climate-presets" disabled={blocked} onClick={() => c.setSheet('presets')}><Icon name="spark" size={18} /><span>空调预设</span>{settings.preset && <span className="muted">{settings.preset}</span>}<Icon name="chevron" size={15} /></button>
    <button className="btn accent" disabled={!dirty || blocked} onClick={() => c.sendClimate(draft, [values.temp + '℃', modes.find(m => m[0] === values.mode)?.[1], '风量 ' + values.fan + ' 档'].join(' · '), () => setDraft({}))}>发送空调设置</button>
  </div></>;
}

export function ChargingPage() {
  const model = useModelContext();
  const { current, simulated } = model;
  const c = useVehicleControls();
  const s = c.settings;
  const blocked = !!c.reason('charge');
  const [limit, setLimit] = useState<number | null>(null);
  const [draftSchedule, setSchedule] = useState<{ schedule?: boolean; start?: string; end?: string; days?: number[] }>({});
  const chargingConfig = useChargingConfig();
  const plan = chargingConfig.data;
  // 三种「读不到」要分开：请求失败（可重试）/ 还在读 / 云端确认这车没有充电计划（用默认值）。
  // 早先它们全被压成一个「—」，用户没法判断该重试还是该设置。
  const planFailed = !simulated && chargingConfig.isError;
  const planLoading = !simulated && chargingConfig.isFetching && !plan;
  const planUnset = !simulated && !!plan && !plan.configured;
  const storedLimit = simulated ? s.limit : plan?.percent ?? null;
  const shownLimit = limit ?? storedLimit;
  const health = simulated ? s.health : model.canSee('control') ? current.healthCharging : null;
  const scheduled = simulated ? s.schedule : plan?.enabled ?? null;
  const saved = { schedule: scheduled, start: simulated ? s.start : plan?.beginTime ?? '',
    end: simulated ? s.end : plan?.endTime ?? '', days: simulated ? s.days : plan?.days ?? null };
  const schedule = { ...saved, ...draftSchedule };
  const scheduleDisabled = blocked || scheduled === null || storedLimit === null;
  const scheduleChanged = schedule.schedule !== scheduled || schedule.start !== saved.start || schedule.end !== saved.end ||
    schedule.days?.join(',') !== saved.days?.join(',');
  const scheduleDescription = [schedule.start + '–' + schedule.end, schedule.days && repeatLabel(schedule.days)].filter(Boolean).join(' · ');
  function confirmLimit() {
    if (limit !== null && storedLimit !== null && limit !== storedLimit && !blocked) c.charging({ limit }, '将充电上限设为 ' + limit + '%');
    setLimit(null);
  }
  const radius = 62, circumference = 2 * Math.PI * radius;
  const chargeState = current.charging;
  const temperature = current.batteryTemperature;
  const title = chargeState === 'unplugged' ? '未连接充电枪' : chargeState === 'plugged' ? '等待充电' : chargeLabels[chargeState];

  // 充电时间三件套：剩余 / 所需 / 预计充满。
  // 1200（车端剩余分钟）优先；车端不报时按「目标 SOC − 当前 SOC 的电量 ÷ 入电功率」估算，
  // 目标 SOC 取充电上限（未读到上限时按 100%），效率按交流/直流折损。
  const activeCharge = model.cloudRecords.activeCharge;
  const charging = chargeState === 'charging';
  const targetSoc = shownLimit ?? 100;
  const efficiency = (current.chargeType === 'dc' ? model.energySettings.dcEfficiency
    : current.chargeType === 'ac' ? model.energySettings.acEfficiency : 92) / 100;
  const timing = chargeTiming({
    soc: current.soc,
    startSoc: activeCharge?.socStart ?? null,
    targetSoc,
    powerKw: current.power,
    capacityKwh: model.energySettings.capacityKwh,
    elapsedMin: activeCharge ? (Date.now() - activeCharge.startedAt) / 60_000 : null,
    efficiency,
    vehicleRemainMin: current.remainingChargeMinutes,
  });
  const estimated = timing.source === 'estimate';
  const timeHint = estimated ? '按当前功率与容量估算' : timing.source === 'vehicle' ? '车端上报' : '';
  const [menu, setMenu] = useState(false);
  const latestCharge = model.records.charges.reduce<typeof model.records.charges[number] | undefined>((latest, row) => !latest || row.startedAt > latest.startedAt ? row : latest, undefined);
  const smallRadius = 23, smallCircumference = 2 * Math.PI * smallRadius;
  const socShown = Math.min(100, Math.max(0, current.soc ?? 0));
  const gunText = chargeState === 'unplugged' || chargeState === 'unknown' ? '未连接' : '已连接';
  const chargeText = chargeState === 'charging' ? '充电中' : chargeState === 'done' ? '已充满' : chargeState === 'plugged' ? '等待充电' : '未充电';
  const preheatText = temperature?.heating ? '预热中' : '未预热';
  function jump(id: string) {
    setMenu(false);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  return <><header className="v14-head">
    <div className="v14-head-row">
      <button type="button" className="v14-pill" onClick={() => setMenu(true)}><Icon name="layout" size={15} />菜单</button>
      <Link className="v14-pill blue" to="/energy"><Icon name="chart" size={15} />统计</Link>
    </div>
    <h1 className="v14-title">充电</h1>
  </header>
  <div className="page v14-page charging-settings">
    <ControlNotice />
    {planFailed && <div className="between v14-inline-note"><span className="tiny muted" role="status">充电设置读取失败，当前上限与预约未知。</span>
      <button type="button" className="btn secondary sm" disabled={chargingConfig.isFetching} onClick={() => void chargingConfig.refetch()}>重新读取</button></div>}
    {planLoading && <div className="tiny muted" role="status">正在读取充电设置…</div>}
    {planUnset && <div className="tiny muted" role="status">云端还没有这辆车的充电计划，下面显示的是默认值（上限 80%、不预约），直接设置即可。</div>}
    <section className="v14-card v14-assist" aria-label="充电助手">
      <div className="v14-assist-head">
        <div className="v14-mini-ring">
          <svg viewBox="0 0 56 56" aria-hidden="true">
            <circle cx="28" cy="28" r={smallRadius} fill="none" stroke="var(--v14-chip)" strokeWidth="5" />
            <circle cx="28" cy="28" r={smallRadius} fill="none" stroke="var(--v14-green)" strokeWidth="5" strokeLinecap="round"
              strokeDasharray={smallCircumference} strokeDashoffset={smallCircumference * (1 - socShown / 100)} transform="rotate(-90 28 28)" />
          </svg>
          <div className="v14-mini-ring-txt"><b className="num">{value(current.soc)}</b><small>SOC%</small></div>
        </div>
        <div className="v14-assist-title"><b>充电助手</b><small>充电状态与电池预热</small></div>
        <button type="button" className="v14-chev" aria-label="充电设置菜单" onClick={() => setMenu(true)}><Icon name="chevron" size={18} /></button>
      </div>
      <div className="v14-assist-grid">
        <div><small>充电枪</small><b>{gunText}</b></div>
        <div><small>充电</small><b>{chargeText}</b></div>
        <div><small>电池预热</small><b>{preheatText}</b></div>
      </div>
      <div className="v14-kpis">
        <div><small>电压</small><b className="num">— <i>V</i></b></div>
        <div><small>电流</small><b className="num">— <i>A</i></b></div>
        <div><small>电池温度</small><b className="num">{value(temperature?.celsius, 1)} <i>°C</i></b></div>
        <div><small>当前功率</small><b className="num">{value(current.power, 1)} <i>kW</i></b></div>
      </div>
      <div className="v14-timing">
        <div><small><Icon name="route" size={13} />纯电续航</small><b className="num">{value(current.electricRange)} <i>km</i></b></div>
        <div><small><Icon name="clock" size={13} />剩余时间</small><b className="num">{shortMinutes(timing.remainingMin)}</b>{timeHint && <em>{timeHint}</em>}</div>
        <div><small><Icon name="clock" size={13} />所需时间</small><b className="num">{shortMinutes(timing.totalMin)}</b>
          {timing.finishAt !== null && <em>预计 {clock(timing.finishAt)} 充满</em>}
          {charging && timing.totalMin === null && <em>需记录到本次开始电量</em>}</div>
      </div>
      {charging && timing.source === 'none' && <div className="tiny muted charge-time-note" role="status">
        车辆未上报剩余时间，当前也没读到充电功率，暂时无法估算。稍等一次车况刷新即可。</div>}
      {charging && estimated && <div className="tiny muted charge-time-note">
        时间为估算值：目标 {targetSoc}% 按充电上限计算，功率取当前 {value(current.power, 1)} kW（已按效率折算）。</div>}
      {charging && <div className="charge-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(chargeProgress(current.soc, activeCharge?.socStart ?? null, targetSoc))}
        aria-label="本次充电进度"><span style={{ width: chargeProgress(current.soc, activeCharge?.socStart ?? null, targetSoc) + '%' }} /></div>}
      <div className="tiny muted charge-temperature">{temperature ? <>电池最低温 <b className="num">{value(temperature.celsius, 1)}°C</b>
        {!simulated && <>（车辆上报 {stamp(temperature.at)}）</>}
        {temperature.heating && ' · 上报时加热中'}</> : '电池温度暂无读数'}</div>
    </section>
    <button type="button" className="v14-banner" onClick={() => jump('charge-limit')}>
      <span><b>{charging ? '正在充电 · 当前功率 ' + value(current.power, 1) + ' kW' : '充电上限 ' + (shownLimit === null ? '—' : shownLimit + '%') + ' · 健康充电' + (health === null ? '未知' : health ? '已开启' : '已关闭')}</b>
        <small>{charging ? '查看本次充电进度与目标电量' : '点击调整充电上限、健康充电与预约时间'}</small></span>
      <span className="v14-banner-btn">去设置</span>
    </button>
    <ChargeRecordCard charge={latestCharge} />
    <div id="charge-limit" className="v14-anchor">
      <Section title="充电上限">
        <div className="charge-limit"><input className="slide" type="range" min="50" max="100" step="5" value={shownLimit ?? 50}
          aria-label="充电上限" aria-valuetext={shownLimit === null ? '未知' : shownLimit + '%'} disabled={blocked || storedLimit === null} onChange={e => setLimit(e.target.valueAsNumber)}
          onPointerUp={confirmLimit} onKeyUp={confirmLimit} /><span className="num">{shownLimit === null ? '—' : shownLimit + '%'}</span></div>
        <div className="cRow"><span className="cIC"><Icon name="battery" size={18} /></span><span className="cL">健康充电</span>{model.canSee('control') ?
          <Switch checked={health === true} label="健康充电" disabled={blocked}
            action={() => c.charging({ health: health !== true }, health === true ? '关闭健康充电' : '开启健康充电')} /> :
          <span className="muted">—</span>}</div>
        {health === null && model.canSee('control') && !blocked &&
          <div className="tiny muted">车辆未上报健康充电状态：拨动开关会直接下发一次，回读后自动校正。</div>}
      </Section>
    </div>
    <div id="charge-schedule" className="v14-anchor">
      <Section>
        <div className="cRow"><span className="cIC"><Icon name="clock" size={18} /></span><span className="cL">预约充电</span>{scheduled === null ? <span className="muted">—</span> :
          <Switch checked={schedule.schedule === true} label="预约充电" disabled={scheduleDisabled}
            action={() => setSchedule({ ...draftSchedule, schedule: !schedule.schedule })} />}</div>
        {schedule.schedule && <>
          <div className="schedule-grid"><label>开始<TimePicker aria-label="开始" value={schedule.start} disabled={scheduleDisabled} onValue={v => setSchedule({ ...draftSchedule, start: v })} /></label>
            <label>结束<TimePicker aria-label="结束" value={schedule.end} disabled={scheduleDisabled} onValue={v => setSchedule({ ...draftSchedule, end: v })} /></label></div>
          <WeekdaySelector days={schedule.days} label="充电重复日期" disabled={scheduleDisabled} change={days => setSchedule({ ...draftSchedule, days })} />
        </>}
        {(schedule.schedule || scheduleChanged) && <button className="btn secondary sm" disabled={!scheduleChanged || scheduleDisabled ||
          !!schedule.schedule && (!schedule.start || !schedule.end || schedule.days === null)}
          onClick={() => c.charging(schedule.schedule ? draftSchedule : { schedule: false }, schedule.schedule ? '保存预约充电' : '关闭预约充电',
            schedule.schedule ? scheduleDescription : undefined, () => setSchedule({}))}>保存预约</button>}
      </Section>
    </div>
    <BatteryPreheat />
  </div>
  {menu && <Sheet title="充电" close={() => setMenu(false)} showClose className="v14-menu-sheet">
    <div className="v14-menu">
      <button type="button" className="v14-menu-row" onClick={() => jump('charge-limit')}><span><b>充电上限与健康充电</b><small>设置充电目标电量与电池保护</small></span><Icon name="chevron" size={15} /></button>
      <button type="button" className="v14-menu-row" onClick={() => jump('charge-schedule')}><span><b>预约充电</b><small>设置开始、结束时间与重复日期</small></span><Icon name="chevron" size={15} /></button>
      <Link className="v14-menu-row" to="/records?tab=charges" onClick={() => setMenu(false)}><span><b>全部充电记录</b><small>按时间查看历史充电与费用</small></span><Icon name="chevron" size={15} /></Link>
      <Link className="v14-menu-row" to="/records-source" onClick={() => setMenu(false)}><span><b>轨迹服务</b><small>自建轨迹服务、电价与导出</small></span><Icon name="chevron" size={15} /></Link>
    </div>
  </Sheet>}
  </>;
}
export function DrivingLock() {
  return <><AppBar title="行车中无法控车" back="/home" /><div className="page no-nav">
    <Hint kind="warn" icon="alert">当前车辆处于行驶状态。请安全停车、挂入 P 挡并刷新车况。</Hint>
    <Section title="安全限制"><p>行驶期间，解锁、上锁、后备箱、车窗、空调、充电与寻车等远程操作暂停。</p></Section>
  </div></>;
}
