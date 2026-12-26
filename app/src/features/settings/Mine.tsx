import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { useQueryClient } from '@tanstack/react-query';
import { useModelContext } from '../context';
import { AmapKeySheet, useAmapKey } from '../vehicle/AmapKey';
import { AboutSheet } from './AppUpdates';
import { RewardSheet } from './RewardSheet';
import { AccountProfile } from './AccountProfile';
import { pickCarImage } from './carImage';
import { useSetting } from '../../data/preferences';
import type { ThemeMode } from '../../data/preferences';
import { themeModes } from '../../data/preferences';
import { Picker } from '../../ui/Picker';
import { Switch, Sheet, SheetButtons } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/Icon';
import { TariffSheet } from '../records/pages';
import { readWidgetSyncIssue } from '../../platform/widgets';
import { companionDays, dateInputValue, daysSinceDate } from '../../data/companionDays';

type Tone = 'violet' | 'blue' | 'green' | 'amber' | 'pink' | 'gray';

function RowLink({ icon, title, sub, right, to, onClick, tone = 'blue' }: {
  icon: IconName; title: string; sub?: ReactNode; right?: ReactNode; to?: string; onClick?: () => void; tone?: Tone;
}) {
  const body = <>
    <span className={`v14-icon ${tone}`}><Icon name={icon} size={18} /></span>
    <span className="v14-rowlink-txt"><b>{title}</b>{sub && <small>{sub}</small>}</span>
    <span className="v14-rowlink-right">{right}{to && <Icon name="chevron" size={15} />}</span>
  </>;
  return to ? <Link className="v14-rowlink" to={to}>{body}</Link>
    : <button type="button" className="v14-rowlink" onClick={onClick}>{body}</button>;
}

function CardTitle({ icon, children, tone = 'dark' }: { icon: IconName; children: ReactNode; tone?: 'dark' | 'blue' | 'green' }) {
  return <div className={'v14-card-title ' + tone}><span className="v14-card-title-txt"><Icon name={icon} size={16} />{children}</span></div>;
}

export function Mine() {
  const m = useModelContext();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { key } = useAmapKey();
  const [sheet, setSheet] = useState<'logout' | 'about' | 'reward' | 'privacy' | 'amap' | 'demo' | 'greeting' | 'carimage' | 'tariff' | 'cache' | 'refresh' | 'purchase' | null>(null);
  const [note, setNote] = useState('');
  const close = () => { setSheet(null); setNote(''); };
  const [greeting, setGreeting] = useSetting<string>('homeGreeting', '尊贵的零跑车主');
  const [carImage, setCarImage] = useSetting<string>('homeCarImage', '');
  const [bgText] = useSetting<string>('widgetBgText', 'LEAP');
  const [sinceMap, setSinceMap] = useSetting<Record<string, number>>('vehicleSince', {});
  const [purchaseMap, setPurchaseMap] = useSetting<Record<string, string>>('vehiclePurchaseDate', {});
  const [cloudDays, setCloudDays] = useState<number | null>(null);
  const [purchaseDraft, setPurchaseDraft] = useState('');
  const [purchaseNote, setPurchaseNote] = useState('');
  const [autoRefresh, setAutoRefresh] = useSetting<boolean>('autoRefresh', true);
  const [refreshSeconds, setRefreshSeconds] = useSetting<number>('refreshSeconds', 30);
  const [longPress, setLongPress] = useSetting<boolean>('longPressConfirm', false);
  const [widgetDirect, setWidgetDirect] = useSetting<boolean>('widgetDirect', false);
  // 桌面卡片写共享快照失败时，小组件会停在「待同步」；这里把原因直接显示出来，不再静默。
  const [widgetIssue, setWidgetIssue] = useState(readWidgetSyncIssue);
  useEffect(() => {
    const sync = () => setWidgetIssue(readWidgetSyncIssue());
    window.addEventListener('leapmore-widget-sync', sync);
    return () => window.removeEventListener('leapmore-widget-sync', sync);
  }, []);
  const [carePlans] = useSetting<Record<string, { nextKm?: number | null; nextDate?: string }>>('carePlan', {});
  const [careRecords] = useSetting<Record<string, unknown[]>>('careRecords', {});
  const [greetDraft, setGreetDraft] = useState('');
  const [imageBusy, setImageBusy] = useState(false);
  const vehicle = m.vehicle;
  const sinceKey = vehicle ? (m.profileScope || '') + ':' + vehicle.id : '';
  useEffect(() => {
    if (!sinceKey || !vehicle) return;
    setSinceMap(previous => previous[sinceKey] ? previous : { ...previous, [sinceKey]: Date.now() });
  }, [sinceKey, !!vehicle]);
  const since = sinceMap[sinceKey];
  const vehicleId = vehicle?.id ?? '';
  // 零跑里程接口返回的 deliveryDays 即购车（交付）至今的天数，作为官方的「已陪伴」来源。
  useEffect(() => {
    setCloudDays(null);
    const client = m.client;
    if (!vehicleId || !client || m.mode !== 'cloud' || m.expired) return;
    let live = true;
    void client.getDeliveryDays(vehicleId).then(value => { if (live) setCloudDays(value); }).catch(() => {});
    return () => { live = false; };
  }, [vehicleId, m.client, m.mode, m.expired, m.profileScope]);
  const purchaseDate = sinceKey ? purchaseMap[sinceKey] ?? '' : '';
  const companion = companionDays({ purchaseDate, cloudDays, since });
  const days = companion.days;
  const officialDays = typeof cloudDays === 'number' && cloudDays >= 0 ? Math.max(1, Math.round(cloudDays)) : null;
  const daysSource = companion.source === 'purchase' ? '按购车日期 ' + purchaseDate + ' 计算'
    : companion.source === 'cloud' ? '自动读取零跑交付天数（购车至今）'
    : '按本机首次使用起算，可点击设置购车日期';
  function openPurchase() {
    setPurchaseDraft(purchaseDate);
    setPurchaseNote('');
    setSheet('purchase');
  }
  function savePurchase() {
    const clean = purchaseDraft.trim();
    if (daysSinceDate(clean) === null) { setPurchaseNote('请选择今天或更早的有效购车日期'); return; }
    if (!sinceKey) return;
    setPurchaseMap(previous => ({ ...previous, [sinceKey]: clean }));
    setSheet(null);
    m.setToast('购车日期已保存');
  }
  function clearPurchase() {
    if (!sinceKey) return;
    setPurchaseMap(previous => {
      if (!(sinceKey in previous)) return previous;
      const next = { ...previous };
      delete next[sinceKey];
      return next;
    });
    setSheet(null);
    m.setToast('已改为自动计算陪伴天数');
  }
  const capacity = m.energySettings.capacityKwh;
  const modelLine = [vehicle?.model, vehicle?.year ? vehicle.year + '款' : '', vehicle?.carType].filter(Boolean).join(' · ');
  const powertrain = m.powertrainInfo.type === 'reev' ? '增程' : '纯电';
  const tariffNow = m.mode === 'ha' ? m.tariff : m.baseTariff;
  const averagePrice = (tariffNow.ac.peak + tariffNow.ac.valley) / 2;
  const hasOperationPin = !!m.operationScope && !m.expired;
  const careKey = vehicle ? (m.profileScope || '') + ':' + vehicle.id : '';
  const carePlan = careKey ? carePlans[careKey] : undefined;
  const careCount = careKey ? (careRecords[careKey]?.length ?? 0) : 0;
  const odometer = m.current.odometer;
  const careSummary = carePlan?.nextKm != null
    ? (odometer != null && carePlan.nextKm <= odometer ? '已到期 · 下次保养 ' + carePlan.nextKm + ' km'
      : '下次保养 ' + carePlan.nextKm + ' km' + (odometer != null ? '（还剩 ' + Math.max(0, Math.round(carePlan.nextKm - odometer)) + ' km）' : ''))
    : carePlan?.nextDate ? '下次保养 ' + carePlan.nextDate
    : careCount ? '已有 ' + careCount + ' 条保养记录 · 未设置下次保养' : '未设置 · 建立保养档案';
  async function copyVin() {
    const vin = vehicle?.vin;
    if (!vin) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(vin);
      else {
        const area = document.createElement('textarea');
        area.value = vin; area.style.position = 'fixed'; area.style.opacity = '0';
        document.body.appendChild(area); area.select(); document.execCommand('copy'); area.remove();
      }
      m.setToast('已复制车架号');
    } catch { m.setToast('复制失败，请长按车架号手动复制'); }
  }
  async function clearCache() {
    try {
      if (Capacitor.isNativePlatform()) {
        await Filesystem.rmdir({ path: 'cloud3d2', directory: Directory.Data, recursive: true }).catch(() => {});
      }
      qc.removeQueries({ queryKey: ['cloud', '3d'] });
      qc.removeQueries({ queryKey: ['geocode'] });
      setNote('已清理外观和地址查询缓存。');
    } catch { setNote('无法清理缓存。'); }
  }
  async function chooseCarImage(file: File) {
    setImageBusy(true); setNote('');
    try { setCarImage(await pickCarImage(file)); m.setToast('已更换车辆图片'); }
    catch { setNote('无法读取图片，请选择 15 MB 以内的 JPG、PNG 或 WebP。'); }
    finally { setImageBusy(false); }
  }
  return <><header className="v14-head">
    <div className="v14-head-row">
      <Link className="v14-pill plain" to="/mine/experiments"><Icon name="calendar" size={15} />签到 <b className="num">0</b> 能量</Link>
      <button type="button" className="v14-pill blue" onClick={() => setSheet('about')}><Icon name="bell" size={15} />公告</button>
    </div>
    <h1 className="v14-title">我的</h1>
  </header>
  <div className="page v14-page settings-page">
    {m.demo && <div className="v14-card v14-slim"><RowLink icon="climatePresets" title="演示情景" sub="切换数据状态、账号情景与模拟行驶" onClick={() => setSheet('demo')} tone="amber" /></div>}
    <section className="v14-card v14-mine-card">
      <CardTitle icon="car" tone="blue">我的零跑</CardTitle>
      <div className="v14-days">
        <button type="button" className="v14-days-count" aria-label="设置购车日期" title={daysSource} onClick={openPurchase}>
          <span>已陪伴 <b className="num">{days === null ? '—' : days}</b> 天</span>
          <Icon name="edit" size={12} />
        </button>
        <span className="v14-chip blue">{powertrain}</span>
      </div>
      <div className="v14-model-line">{modelLine || '车辆信息读取中…'}</div>
      <div className="v14-stat2">
        <div><small><Icon name="battery" size={13} />电池容量</small><b className="num">{capacity === null ? '—' : capacity}<i>kWh</i></b></div>
        <div><small><Icon name="route" size={13} />CLTC 续航</small><b className="num">—<i>km</i></b></div>
      </div>
      <div className="v14-vin">
        <div><small>车架号 VIN</small><b className="num">{vehicle?.vin || '—'}</b></div>
        <button type="button" className="v14-chip-btn" onClick={() => void copyVin()} disabled={!vehicle?.vin}><Icon name="file" size={13} />复制</button>
      </div>
      <AccountProfile key={m.profileScope} />
    </section>
    <section className="v14-card">
      <CardTitle icon="route" tone="blue">行程与充电记录</CardTitle>
      <div className="v14-inline2">
        <div><small>记录来源</small><b>{m.source === 'ha' ? 'HA 同步' : m.source === 'hybrid' ? '手机 + HA' : m.source === 'off' ? '已关闭' : '手机记录'}</b></div>
        <div><small>已保存</small><b className="num">{m.records.trips.length} 段 · {m.records.charges.length} 次</b></div>
      </div>
      <p className="v14-note">行程和充电记录保存在本机，可随时切换数据来源或导出脱敏 CSV。</p>
      <Link className="v14-btn blue block" to="/records">查看行程与充电记录</Link>
    </section>
    <section className="v14-card v14-slim">
      <RowLink icon="shield" title="车辆保养" sub={careSummary} to="/mine/care" tone="green" />
    </section>
    <section className="v14-card v14-slim">
      <RowLink icon="bluetooth" title="蓝牙数字钥匙" sub="靠近车辆，用手机蓝牙直接解锁 / 上锁" to="/digital-key" tone="blue" />
      <RowLink icon="gear" title="车辆管理" sub="车辆信息、共享授权与操作密码" to="/vehicle-manage" tone="amber" />
    </section>
    <section className="v14-card">
      <CardTitle icon="spark" tone="blue">个性化</CardTitle>
      <RowLink icon="edit" title="首页欢迎词" sub={greeting || '尊贵的零跑车主'} tone="violet" onClick={() => { setGreetDraft(greeting || ''); setSheet('greeting'); }} />
      <RowLink icon="layout" title="首页车辆图片" sub={carImage ? '自定义车辆图片' : '默认车辆图片'} tone="blue" onClick={() => setSheet('carimage')} />
      <RowLink icon="chart" title="小组件配置" sub={`背景文字 ${bgText || 'LEAP'} · ${carImage ? '自定义车辆图片' : '默认车辆图片'}`} tone="green" to="/widgets/config" />
    </section>
    <section className="v14-card">
      <CardTitle icon="climatePresets" tone="blue">偏好设置</CardTitle>
      <RowLink icon="car" title="一键备车" sub="编辑当前车辆的备车选项" tone="blue" to="/control" />
      <RowLink icon="wallet" title="电费设置" sub={'参考电价 ' + averagePrice.toFixed(2) + ' 元/度 · 影响行程和充电的费用估算'} tone="green" onClick={() => setSheet('tariff')} />
      <RowLink icon="layout" title="桌面快捷菜单" sub="编辑快捷指令、控制中心磁贴与小组件按钮" tone="violet" to="/quick-controls" />
      <div className="v14-rowlink static">
        <span className="v14-icon blue"><Icon name="refresh" size={18} /></span>
        <span className="v14-rowlink-txt"><b>主动刷新</b><small>{autoRefresh ? '按刷新间隔自动查询车况，下拉或点刷新可立即更新' : '已关闭，仅在打开页面或手动刷新时更新车况'}</small></span>
        <Switch label="主动刷新" checked={autoRefresh} action={() => setAutoRefresh(!autoRefresh)} />
      </div>
      <RowLink icon="clock" title="刷新间隔" sub={'每 ' + refreshSeconds + ' 秒刷新车况'} tone="amber" onClick={() => setSheet('refresh')} right={<span className="v14-pill-mini">{refreshSeconds} 秒</span>} />
      <div className="v14-rowlink static">
        <span className="v14-icon violet"><Icon name="fingerprint" size={18} /></span>
        <span className="v14-rowlink-txt"><b>长按确认</b><small>{longPress ? '首页快捷按钮需长按约 0.6 秒才执行' : '已关闭，点击首页快捷按钮直接进入确认'}</small></span>
        <Switch label="长按确认" checked={longPress} action={() => setLongPress(!longPress)} />
      </div>
      <div className="v14-rowlink static">
        <span className="v14-icon green"><Icon name="layout" size={18} /></span>
        <span className="v14-rowlink-txt"><b>小组件按钮直接执行</b><small>{widgetDirect ? '桌面小组件按钮直接发送指令，不进入 App' : '已关闭，点击小组件按钮会进入 App 确认'}</small></span>
        <Switch label="小组件按钮直接执行" checked={widgetDirect} action={() => setWidgetDirect(!widgetDirect)} />
      </div>
      <div className="v14-rowlink static">
        <span className="v14-icon blue"><Icon name="spark" size={18} /></span>
        <span className="v14-rowlink-txt"><b>自动签到</b><small>每天打开 App 时通过零跑官方页面签到</small></span>
        <Switch label="自动签到" checked={m.autoCheckIn.enabled} disabled={!m.autoCheckIn.enabled && (!m.autoCheckIn.available || m.expired)} action={m.autoCheckIn.toggle} />
      </div>
    </section>
    <section className="v14-card">
      <CardTitle icon="gear" tone="blue">更多设置</CardTitle>
      <RowLink icon="sun" title="外观与主题" sub={'主题颜色 ' + themeModes[m.theme as ThemeMode] + ' · 动态天气特效'} tone="pink" to="/mine/appearance" />
      <RowLink icon="key" title="车辆密码" sub={hasOperationPin ? '操作密码用于控车确认，可改为验证后自动使用' : '登录零跑账号并选择车辆后设置'} tone="amber" to="/operation-pin"
        right={<span className="v14-pill-mini">{hasOperationPin ? '已保存 · 自动使用' : '未设置'}</span>} />
      <RowLink icon="layout" title="桌面卡片预览" sub="预览中号、大号小组件与透明度" tone="blue" to="/widgets?from=mine" />
      {widgetIssue && <p className="v14-note" role="status">桌面卡片同步失败：{widgetIssue}。请确认已勾选保留 App 扩展并重新安装，再打开首页刷新一次。</p>}
      <RowLink icon="map" title="高德地图 Key" sub="用于车辆位置与地址解析" tone="green" onClick={() => setSheet('amap')}
        right={<span className="v14-pill-mini">{key ? '已配置' : '未配置'}</span>} />
      <RowLink icon="trash" title="缓存管理" sub="车模下载与地址查询缓存" tone="gray" onClick={() => setSheet('cache')} />
      {Capacitor.getPlatform() === 'android' && <RowLink icon="gear" title="快捷控制" sub="控制中心磁贴绑定" tone="violet" to="/quick-controls" />}
    </section>
    <section className="v14-card">
      <CardTitle icon="shield" tone="blue">支持与帮助</CardTitle>
      <RowLink icon="file" title="记录与数据源" sub="切换数据来源、导出记录与查看同步范围" tone="blue" to="/records-source" />
      <RowLink icon="download" title="本地数据备份" sub="导出脱敏记录，备份文件含行驶位置请妥善保管" tone="green" to="/records-source" />
      <RowLink icon="info" title="常见问题与诊断" sub="车况未更新、会话失效与功能缺失排查" tone="green" to="/states" />
      <RowLink icon="spark" title="使用教程" sub="iPhone 后台记录与后台常驻设置指引" tone="violet" to="/background-guide" />
      <RowLink icon="shield" title="隐私与免责声明" sub="非官方客户端，数据与凭据说明" tone="gray" onClick={() => setSheet('privacy')} />
      <RowLink icon="star" title="关于 LeapMore" sub="版本更新与开源信息" tone="amber" onClick={() => setSheet('about')} />
      <RowLink icon="heart" title="赞赏作者" sub="支持 LeapMore 继续更新" tone="pink" onClick={() => setSheet('reward')} />
    </section>
    <section className="v14-card v14-account">
      <CardTitle icon="user" tone="dark">账号操作</CardTitle>
      <button type="button" className="v14-logout" onClick={() => setSheet('logout')}><Icon name="logout" size={18} />退出登录</button>
    </section>
    <p className="tiny muted settings-footer">LeapMore 是免费提供的非官方项目</p>
    {sheet === 'amap' && <AmapKeySheet close={close} />}
    {sheet === 'demo' && m.demo && <DemoSettings close={close} />}
    {sheet === 'tariff' && <TariffSheet close={close} />}
    {sheet === 'greeting' && <Sheet title="首页欢迎词" sub="显示在首页顶部，最多 16 个字符" close={close} showClose>
      <label className="field"><input aria-label="首页欢迎词" maxLength={16} placeholder="尊贵的零跑车主" value={greetDraft}
        onChange={event => setGreetDraft(event.target.value)} /></label>
      <p className="tiny muted">留空会恢复默认的「尊贵的零跑车主」。</p>
      <SheetButtons cancel={close} label="保存欢迎词" action={() => { setGreeting(greetDraft.trim() || '尊贵的零跑车主'); close(); }} />
    </Sheet>}
    {sheet === 'carimage' && <Sheet title="首页车辆图片" sub="显示在首页续航卡片右侧" close={close} showClose>
      <div className="v14-imgbox">{carImage ? <img src={carImage} alt="当前车辆图片" /> :
        <span className="tiny muted">当前使用默认车辆图片（API 提供的车模 / 3D 车模）</span>}</div>
      <div className="v14-btnrow">
        <label className={'v14-btn blue' + (imageBusy ? ' disabled' : '')}><input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" disabled={imageBusy}
          onChange={event => { const file = event.target.files?.[0]; if (file) void chooseCarImage(file); event.target.value = ''; }} />{imageBusy ? '正在读取…' : '选择图片'}</label>
        <button type="button" className="v14-btn ghost" disabled={!carImage} onClick={() => setCarImage('')}>恢复默认</button>
      </div>
      {note && <p className="tiny muted" role="status">{note}</p>}
      <p className="tiny muted">图片只保存在本机。留空或点「恢复默认」会回到默认车辆图片。</p>
    </Sheet>}
    {sheet === 'logout' && <Sheet title="退出登录？" close={close}><p className="confirm-desc">退出后需重新登录。本机的记录与设置会保留。</p>
      <SheetButtons cancel={close} label="退出登录" action={() => { void m.logout().then(() => navigate('/login', { replace: true })).catch(() => setNote('退出失败，请重试。')); }} />{note && <p role="status">{note}</p>}</Sheet>}
    {sheet === 'privacy' && <Sheet title="隐私与免责声明" close={close}><p className="confirm-desc">LeapMore 是非官方客户端，与零跑汽车及其关联公司无关。账号凭据只保存在本机安全存储，所有车况与控车请求直接发往官方服务。</p>
      <p className="confirm-desc">系统版本将授权凭据保存在平台安全存储。脱敏 CSV 只包含日期与记录摘要。</p><button className="btn ghost" onClick={close}>关闭</button></Sheet>}
    {sheet === 'purchase' && <Sheet title="购车日期" sub="用于计算「已陪伴」天数" close={close} showClose>
      <div className="field"><input type="date" aria-label="购车日期" max={dateInputValue()} value={purchaseDraft}
        onChange={event => setPurchaseDraft(event.target.value)} /></div>
      <p className="tiny muted">当前：{daysSource}。{officialDays !== null ? '零跑返回的交付天数为 ' + officialDays + ' 天，不设置购车日期时自动使用。' : ''}</p>
      {purchaseNote && <p className="tiny muted" role="status">{purchaseNote}</p>}
      <SheetButtons cancel={close} label="保存购车日期" action={savePurchase} />
      {purchaseDate && <button type="button" className="btn ghost sm" onClick={clearPurchase}>清除购车日期（恢复自动）</button>}
    </Sheet>}
    {sheet === 'refresh' && <Sheet title="刷新间隔" sub="主动刷新开启时，按此间隔查询车况" close={close} showClose>
      <div className="v14-menu">
        {[15, 30, 60, 120].map(sec => <button key={sec} type="button" className={'v14-menu-row' + (refreshSeconds === sec ? ' on' : '')}
          onClick={() => { setRefreshSeconds(sec); close(); m.setToast('刷新间隔已设为 ' + sec + ' 秒'); }}>
          <span><b>每 {sec} 秒</b><small>{sec === 15 ? '更及时，也更耗电与流量' : sec === 30 ? '推荐' : sec === 60 ? '省电，更新稍慢' : '最省电，车况更新较慢'}</small></span>
          {refreshSeconds === sec && <Icon name="check" size={16} />}
        </button>)}
      </div>
    </Sheet>}
    {sheet === 'cache' && <Sheet title="缓存管理" close={close}><p className="confirm-desc">清理车模下载和地址查询缓存。</p><SheetButtons cancel={close} label="清理缓存" action={() => void clearCache()} />{note && <p role="status">{note}</p>}</Sheet>}
    {sheet === 'about' && <AboutSheet close={close} />}
    {sheet === 'reward' && <RewardSheet close={close} />}
  </div></>;
}

function DemoSettings({ close }: { close: () => void }) {
  const m = useModelContext();
  return <Sheet title="演示情景" close={close} showClose className="demo-settings-sheet">
    <label className="mapping-row"><span>数据状态</span>
      <Picker aria-label="数据状态" value={m.debug.scenario} onValue={v => { const scenario = v as typeof m.debug.scenario; m.setDebug(s => ({ ...s, scenario })); }}>
        <option value="normal">正常</option><option value="stale">过期</option><option value="offline">断网</option><option value="pending">待确认</option></Picker></label>
    <label className="mapping-row"><span>账号</span><Picker aria-label="账号情景" value={m.debug.account} onValue={v => { const account = v as typeof m.debug.account; m.setDebug(s => ({ ...s, account })); }}>
      <option value="normal">正常</option><option value="expired">会话失效</option><option value="empty">无授权车辆</option></Picker></label>
    <label className="mapping-row"><span>能源类型</span><Picker aria-label="能源类型" value={m.debug.powertrain} onValue={v => { const powertrain = v as typeof m.debug.powertrain; m.setDebug(s => ({ ...s, powertrain })); }}>
      <option value="bev">纯电</option><option value="reev">增程</option></Picker></label>
    <label className="mapping-row"><span>充电状态</span><Picker aria-label="充电情景" value={m.debug.charging} onValue={v => { const charging = v as typeof m.debug.charging; m.setDebug(s => ({ ...s, charging })); }}>
      <option value="unplugged">未插枪</option><option value="plugged">已插枪</option><option value="charging">充电中</option><option value="done">充电完成</option></Picker></label>
    <div className="mapping-row"><span>行驶状态</span><div className="demo-driving"><span>{m.debug.driving ? '行驶中' : '已驻车'}</span>
      <Switch label="模拟行驶" checked={m.debug.driving} action={() => m.setDebug(s => ({ ...s, driving: !s.driving }))} /></div></div>
    <fieldset className="debug-grants"><legend>共享权限</legend><label><input type="checkbox" checked disabled />基础授权 · 解锁、闭锁</label>
      {([['control', '车辆控制'], ['location', '车辆定位'], ['mileage', '里程能耗']] as const).map(([key, label]) => <label key={key}>
        <input type="checkbox" checked={m.debug.grants[key]} onChange={e => m.setDebug(state => ({ ...state, grants: { ...state.grants, [key]: e.target.checked } }))} />{label}
      </label>)}</fieldset>
    <button type="button" className="btn secondary" onClick={close}>完成</button>
  </Sheet>;
}
