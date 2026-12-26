import { useEffect, useState, useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';
import { useModelContext } from '../context';
import { AppBar, Hint, Row, Section, Seg, Sheet, SheetButtons, Switch, stamp } from '../../ui/components';
import { digitalKeyEngine } from '../../data/digitalKey/engine';
import { calibrationText, keyTypeLabel } from '../../data/digitalKey/protocol';
import type { BleCalibration, BlePassiveConfiguration } from '../../data/digitalKey/protocol';
import type { DigitalKeyStage } from '../../data/digitalKey/engine';
import { T03_PROXIMITY_PRESETS, proximityPresetId, sanitizeProximity } from '../../data/digitalKey/proximity';
import { operationAuth, readOperationPin, validOperationPin } from '../../platform/operationAuth';

const stageLabels: Record<DigitalKeyStage, string> = {
  idle: '未连接', scanning: '正在搜索', connecting: '正在连接', authenticating: '正在认证',
  ready: '已就绪 · 可控制', disconnected: '已断开', error: '异常',
};
const bluetoothLabels: Record<string, string> = {
  poweredOn: '已开启', poweredOff: '已关闭', unauthorized: '未授权', unsupported: '不支持',
  resetting: '重置中', unknown: '未知',
};
const errorText = (error: unknown) => {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message);
  return '操作失败，请稍后重试';
};

export function DigitalKeyPage() {
  const m = useModelContext();
  const state = useSyncExternalStore(digitalKeyEngine.subscribe, digitalKeyEngine.getState);
  const native = Capacitor.isNativePlatform();
  const cloudReady = m.mode === 'cloud' && !!m.client;
  const vin = m.vehicle?.vin ?? '';
  const accountId = m.cloudAccountId;
  const deviceId = m.cloudDeviceId;
  const usable = native && cloudReady && !!vin && !!accountId && !!deviceId && !m.expired;
  const [note, setNote] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [draft, setDraft] = useState<BlePassiveConfiguration>(state.passive);
  const [coefficient, setCoefficient] = useState('2.00');
  const [pinInput, setPinInput] = useState('');
  const [pinNote, setPinNote] = useState('');
  const [proxUnlock, setProxUnlock] = useState(String(state.proximity.unlock));
  const [proxLock, setProxLock] = useState(String(state.proximity.lock));

  useEffect(() => {
    setDraft(state.passive);
    setCoefficient((state.passive.calibration.coefficientHundredths / 100).toFixed(2));
  }, [state.passive]);

  useEffect(() => {
    setProxUnlock(String(state.proximity.unlock));
    setProxLock(String(state.proximity.lock));
  }, [state.proximity.unlock, state.proximity.lock]);

  // 复用远程控车已加密保存的操作密码（仅非“每次验证”模式），避免重复输入。
  useEffect(() => {
    let live = true;
    const scope = m.operationScope;
    if (!scope) return;
    void (async () => {
      try {
        const auth = await operationAuth(scope);
        if (!live || auth.mode === 'verify' || !auth.saved) return;
        const saved = await readOperationPin(scope, 'saved');
        if (live && saved && validOperationPin(saved) && !digitalKeyEngine.getState().hasPin) {
          digitalKeyEngine.setOperationPin(saved);
          setPinNote('已读取本机保存的车辆操作密码');
        }
      } catch { /* 读取失败时由用户手动输入 */ }
    })();
    return () => { live = false; };
  }, [m.operationScope]);

  function applyPin() {
    const clean = pinInput.trim();
    if (!validOperationPin(clean)) { setPinNote('请输入 4-6 位数字车辆操作密码'); return; }
    digitalKeyEngine.setOperationPin(clean);
    setPinNote('车辆操作密码已用于本次蓝牙控车');
    setPinInput('');
    m.setToast('车辆操作密码已应用');
  }

  async function syncCertificate() {
    if (!m.client || !m.vehicleId) return;
    setNote('');
    digitalKeyEngine.setSyncing(true);
    try {
      const cert = await m.client.syncDigitalKeyCertificate(m.vehicleId);
      digitalKeyEngine.setCertificate(cert, accountId, deviceId);
      m.setToast(cert.serverDeviceId ? '蓝牙数字钥匙证书已同步（含云端签发设备）' : '蓝牙数字钥匙证书已同步');
    } catch (error) {
      setNote('同步证书失败：' + errorText(error));
    } finally {
      digitalKeyEngine.setSyncing(false);
    }
  }

  async function door(lock: boolean) {
    if (state.profile === 't03' && !state.hasPin) {
      setNote('请先在「车辆操作密码」输入车辆操作密码（PIN）后再控车');
      return;
    }
    const ok = lock ? await digitalKeyEngine.lock() : await digitalKeyEngine.unlock();
    if (ok && m.client && m.vehicleId) void m.client.uploadDigitalKeyRecord(m.vehicleId, lock).catch(() => {});
  }

  async function extra(action: 'find' | 'trunk') {
    if (!state.hasPin) {
      setNote('请先在「车辆操作密码」输入车辆操作密码（PIN）后再控车');
      return;
    }
    if (action === 'find') await digitalKeyEngine.findCar();
    else await digitalKeyEngine.openTrunk();
  }

  function toggleProximity() {
    const next = !state.proximity.enabled;
    digitalKeyEngine.saveProximity({ ...state.proximity, enabled: next });
    setNote(next ? 'T03 自动感应已开启：靠近车辆自动解锁，离开后自动上锁。' : 'T03 自动感应已关闭。');
    m.setToast(next ? '自动感应已开启' : '自动感应已关闭');
  }
  function chooseProximityPreset(id: string) {
    const hit = T03_PROXIMITY_PRESETS.find(item => item.id === id);
    if (!hit) return;
    const next = sanitizeProximity({ enabled: state.proximity.enabled, unlock: hit.unlock, lock: hit.lock });
    digitalKeyEngine.saveProximity(next);
    setNote(`已切换为「${hit.label}」档位：靠近 ≥ ${next.unlock} dBm 解锁，离开 ≤ ${next.lock} dBm 上锁。`);
    m.setToast('感应距离已切换为' + hit.label);
  }
  function saveProximityThresholds() {
    const next = sanitizeProximity({ enabled: state.proximity.enabled, unlock: Number(proxUnlock), lock: Number(proxLock) });
    digitalKeyEngine.saveProximity(next);
    setProxUnlock(String(next.unlock));
    setProxLock(String(next.lock));
    setNote(`自定义阈值已保存：靠近 ≥ ${next.unlock} dBm 解锁，离开 ≤ ${next.lock} dBm 上锁。`);
    m.setToast('自动感应阈值已保存');
  }

  function updateDraft(patch: Partial<BlePassiveConfiguration>) {
    setDraft(previous => ({ ...previous, ...patch }));
  }
  function updateCalibration(patch: Partial<BleCalibration>) {
    setDraft(previous => ({ ...previous, calibration: { ...previous.calibration, ...patch } }));
  }
  function savePassive() {
    const parsed = Number(coefficient);
    const coefficientHundredths = Number.isFinite(parsed) && parsed > 0
      ? Math.round(parsed * 100) : draft.calibration.coefficientHundredths;
    const next: BlePassiveConfiguration = { ...draft, calibration: { ...draft.calibration, coefficientHundredths } };
    digitalKeyEngine.savePassive(next);
    setNote(state.stage === 'ready' ? '无感配置已保存，正在同步到车辆…' : '无感配置已保存，下次连接车辆后自动同步。');
    m.setToast('无感配置已保存');
  }

  const scanning = state.stage === 'scanning';
  const ready = state.stage === 'ready';
  const calibration = { ...draft.calibration, coefficientHundredths: Math.max(0, Math.round((Number(coefficient) || 0) * 100)) };

  return <><AppBar title="蓝牙数字钥匙" back="/mine" sub={vin ? 'VIN ' + vin.slice(-8) : undefined} /><div className="page no-nav">
    {!native && <Hint kind="warn">蓝牙数字钥匙使用 iPhone 低功耗蓝牙直连车辆，请在 iPhone 原生 App 中使用。</Hint>}
    {native && !cloudReady && <Hint kind="warn">蓝牙数字钥匙需要登录零跑账号并选择车辆。</Hint>}
    {native && cloudReady && !usable && <Hint kind="warn">当前会话不可用，请重新登录零跑账号。</Hint>}

    <Section title="连接状态">
      <Row icon="bluetooth" title="蓝牙钥匙状态" sub={state.message || '—'}
        right={<span className={'pill' + (ready ? ' green' : state.stage === 'error' ? ' warn' : '')}>{stageLabels[state.stage]}</span>} />
      <Row icon="signal" title="手机蓝牙" right={bluetoothLabels[state.bluetooth] ?? state.bluetooth} />
      {state.connectedId && <Row icon="car" title={state.connectedName || '车辆蓝牙'} sub={state.connectedId}
        right={state.rssi !== null ? state.rssi + ' dBm' : '—'} />}
      <Row icon="info" title="协议与凭证"
        sub={state.profile === 't03'
          ? 'T03 协议（FFF0/FFF1）· 每次指令独立协商临时密钥'
          : (state.hasCredential ? '已缓存快速重连凭证' : '尚无快速重连凭证，首次将走完整认证') + ' · 协议次版本 ' + state.protocolMinor}
        right={state.rssi !== null ? state.rssi + ' dBm' : undefined} />
      {state.lastReceipt && <p className="tiny muted" role="status">{state.lastReceipt}</p>}
    </Section>

    <Section title="云端证书">
      {state.certificate ? <>
        <Row icon="key" title="蓝牙钥匙证书" sub={'密钥类型 ' + keyTypeLabel(state.certificate.keyType)
          + (state.certificate.serverDeviceId ? ' · 已带云端签发设备' : '')
          + (state.certificate.fetchedAt ? ' · 同步于 ' + stamp(state.certificate.fetchedAt) : '')} right="已同步" />
        <p className="tiny muted">证书仅保存在本机，用于与车辆蓝牙进行密钥协商与签名认证。</p>
      </> : <p className="tiny muted">尚未同步证书。证书由零跑云端为本账号与当前车辆下发，同步后即可扫描并连接车辆蓝牙。</p>}
      <button type="button" className="btn accent" disabled={!usable || state.syncing} onClick={() => void syncCertificate()}>
        {state.syncing ? '正在同步证书…' : state.certificate ? '重新同步云端证书' : '同步云端证书'}
      </button>
      {state.certificate && <button type="button" className="btn danger sm" onClick={() => setConfirmClear(true)}>解除本机绑定</button>}
    </Section>

    <Section title="连接车辆">
      <p className="tiny muted">靠近车辆后扫描附近车辆蓝牙广播（T03 为 FFF0，新协议为 FFFE）。扫描到本车 VIN 匹配的 T03 广播会自动连接，也可手动选择设备。</p>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <button type="button" className={'btn ' + (scanning ? 'secondary' : 'accent')} disabled={!usable || !state.certificate}
          onClick={() => { if (scanning) void digitalKeyEngine.stopScan(); else void digitalKeyEngine.startScan(); }}>
          {scanning ? '停止扫描' : '扫描附近车辆'}
        </button>
        <button type="button" className="btn ghost" disabled={!state.connectedId || scanning}
          onClick={() => void digitalKeyEngine.disconnect()}>断开连接</button>
      </div>
      {!state.certificate && <Hint>请先同步云端证书后再扫描连接。</Hint>}
      {state.devices.length > 0 && <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
        {state.devices.map(device => <button type="button" key={device.id}
          className={'btn ' + (state.connectedId === device.id ? 'secondary' : 'ghost')} disabled={!state.certificate}
          onClick={() => void digitalKeyEngine.connect(device.id)}>
          {device.name} · {device.rssi} dBm · {device.t03Matched ? 'T03 · VIN 匹配' : device.hasMinor ? '次版本 ' + device.minor : '未知协议'}
        </button>)}
      </div>}
      {scanning && state.devices.length === 0 && <p className="tiny muted" role="status">正在搜索，请确保车辆蓝牙已开启且手机靠近车辆…</p>}
    </Section>

    <Section title="车辆操作密码">
      <p className="tiny muted">T03 等使用 FFF0/FFF1 协议的车型，发送蓝牙控车前需要用车辆操作密码（PIN）生成校验码（与远程控车操作密码相同）。密码只保留在本次运行内存中，不写入本模块存储。</p>
      <div className="field"><input type="password" inputMode="numeric" maxLength={6} value={pinInput}
        onChange={event => setPinInput(event.target.value.replace(/\D/g, ''))} placeholder="输入 4-6 位车辆操作密码" aria-label="车辆操作密码" /></div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <button type="button" className="btn accent" disabled={!usable} onClick={applyPin}>应用密码</button>
        <button type="button" className="btn ghost" disabled={!state.hasPin}
          onClick={() => { digitalKeyEngine.setOperationPin(''); setPinNote('已清除本次运行使用的车辆操作密码'); }}>清除密码</button>
      </div>
      <Row icon="lock" title="操作密码状态" right={state.hasPin ? '已就绪' : '未设置'} />
      {pinNote && <p className="tiny muted" role="status">{pinNote}</p>}
    </Section>

    {state.profile !== 'ffe' && <Section title="T03 自动感应">
      <p className="tiny muted">靠近车辆自动解锁、离开车辆自动上锁（对应官方 App 的 T03 无感）。需要先同步云端证书并设置车辆操作密码；开启后 App 会保持低功耗蓝牙感应，建议允许蓝牙后台运行。</p>
      <div className="row"><span className="t">启用自动感应<small>靠近自动解锁 / 离开自动上锁</small></span>
        <span className="v"><Switch label="启用 T03 自动感应" checked={state.proximity.enabled} disabled={!usable} action={toggleProximity} /></span></div>
      <Row icon="signal" title="自动感应状态" sub={state.message}
        right={<span className={'pill' + (state.proximityPaused ? ' warn' : state.proximityMonitoring && state.profile === 't03' && ready ? ' green' : '')}>
          {!state.proximity.enabled ? '未开启' : state.proximityPaused ? '已暂停'
            : state.proximityMonitoring && state.profile === 't03' && ready ? '感应中'
            : state.proximityMonitoring ? '搜索车辆中' : '待机'}
        </span>} />
      {state.connectedId && <Row icon="signal" title="当前信号强度"
        right={state.rssi !== null ? state.rssi + ' dBm' : '—'} />}
      <div className="tiny muted" style={{ margin: '8px 0 6px' }}>感应距离档位（解锁 ≥ {state.proximity.unlock} dBm · 上锁 ≤ {state.proximity.lock} dBm）</div>
      <Seg label="感应距离档位" disabled={!usable}
        options={[...T03_PROXIMITY_PRESETS.map(item => [item.id, item.label] as const), ['custom', '自定义'] as const]}
        current={proximityPresetId(state.proximity) ?? 'custom'}
        choose={chooseProximityPreset} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10 }}>
        <div className="field"><input aria-label="靠近解锁阈值" inputMode="numeric" value={proxUnlock}
          onChange={event => setProxUnlock(event.target.value.replace(/[^\d-]/g, '').slice(0, 4))} placeholder="解锁阈值（-75）" /></div>
        <div className="field"><input aria-label="离开上锁阈值" inputMode="numeric" value={proxLock}
          onChange={event => setProxLock(event.target.value.replace(/[^\d-]/g, '').slice(0, 4))} placeholder="上锁阈值（-85）" /></div>
      </div>
      <button type="button" className="btn ghost sm" disabled={!usable} onClick={saveProximityThresholds}>保存自定义阈值</button>
      <p className="tiny muted">阈值以 dBm 为单位（负数，越接近 0 越近）。解锁阈值范围 -95 ~ -30，且上锁阈值需比解锁阈值低至少 5 dBm。</p>
      {state.proximity.enabled && !state.certificate && <Hint kind="warn">请先同步云端证书后再开启自动感应。</Hint>}
      {state.proximity.enabled && !state.hasPin && <Hint kind="warn">未读取到车辆操作密码：请在下方「车辆操作密码」输入并应用，否则无法自动控车。</Hint>}
      {state.proximity.enabled && state.proximityManualLocked && <p className="tiny muted" role="status">已手动锁车 · 离开车辆范围后自动恢复靠近解锁。</p>}
      {state.proximityPaused && <button type="button" className="btn accent sm" disabled={!usable} onClick={() => { digitalKeyEngine.resumeProximity(); setNote('自动感应已恢复。'); }}>恢复自动感应</button>}
    </Section>}

    <Section title="蓝牙控车">
      <p className="tiny muted">{state.profile === 't03'
        ? 'T03 协议通过 FFF0/FFF1 直接发送解锁/上锁指令，每次指令独立协商临时密钥，不经过云端。'
        : '通过已认证的蓝牙会话直接向车辆发送解锁/上锁指令，不经过云端，适合地库等无网络环境。'}</p>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <button type="button" className="btn accent" disabled={!ready || (state.profile === 't03' && !state.hasPin)} onClick={() => void door(false)}>解锁</button>
        <button type="button" className="btn secondary" disabled={!ready || (state.profile === 't03' && !state.hasPin)} onClick={() => void door(true)}>上锁</button>
        {state.profile === 't03' && <>
          <button type="button" className="btn ghost" disabled={!ready || !state.hasPin} onClick={() => void extra('find')}>寻车</button>
          <button type="button" className="btn ghost" disabled={!ready || !state.hasPin} onClick={() => void extra('trunk')}>后备箱</button>
        </>}
      </div>
      <Row icon="lock" title="最近门锁状态" right={state.doorState === 'locked' ? '已上锁' : state.doorState === 'unlocked' ? '已解锁' : '未知'} />
      {!ready && <p className="tiny muted">连接车辆并等待状态变为「已就绪」后才能发送蓝牙控车指令。</p>}
      {ready && state.profile === 't03' && !state.hasPin && <p className="tiny muted">请先在上方输入车辆操作密码（PIN）。</p>}
    </Section>

    {state.profile === 'unknown' && <Hint>以上为 T03 协议（FFF0/FFF1）的自动感应设置；若连接后识别为新协议（FFFE/FFF2），将切换为车辆端「无感与标定」配置。</Hint>}
    {state.profile === 'ffe' && <Section title="无感与标定">
      <div className="row"><span className="t">启用蓝牙数字钥匙<small>关闭后不会向车辆下发无感配置</small></span>
        <span className="v"><Switch label="启用蓝牙数字钥匙" checked={draft.enabled} action={() => updateDraft({ enabled: !draft.enabled })} /></span></div>
      <div className="row"><span className="t">靠近自动解锁<small>需要先启用数字钥匙</small></span>
        <span className="v"><Switch label="靠近自动解锁" checked={draft.autoUnlock} disabled={!draft.enabled} action={() => updateDraft({ autoUnlock: !draft.autoUnlock })} /></span></div>
      <div className="row"><span className="t">离车自动上锁<small>需要先启用数字钥匙</small></span>
        <span className="v"><Switch label="离车自动上锁" checked={draft.autoLock} disabled={!draft.enabled} action={() => updateDraft({ autoLock: !draft.autoLock })} /></span></div>
      <div className="row"><span className="t">蓝牙按键功能<small>需要车辆协议次版本 ≥ 9</small></span>
        <span className="v"><Switch label="蓝牙按键功能" checked={draft.buttonEnabled && state.protocolMinor >= 9}
          disabled={!draft.enabled || state.protocolMinor < 9} action={() => updateDraft({ buttonEnabled: !draft.buttonEnabled })} /></span></div>
      <div className="field"><input aria-label="距离标定" inputMode="numeric" value={String(draft.calibration.distanceCalibration)}
        onChange={event => updateCalibration({ distanceCalibration: Number(event.target.value.replace(/\D/g, '')) || 0 })} placeholder="距离标定（默认 56）" /></div>
      <div className="field"><input aria-label="距离系数" inputMode="decimal" value={coefficient}
        onChange={event => setCoefficient(event.target.value.replace(/[^\d.]/g, ''))} placeholder="距离系数（默认 2.00）" /></div>
      <div className="field"><input aria-label="解锁标定" inputMode="numeric" value={String(draft.calibration.unlockCalibration)}
        onChange={event => updateCalibration({ unlockCalibration: Number(event.target.value.replace(/\D/g, '')) || 0 })} placeholder="解锁标定（默认 08）" /></div>
      <div className="field"><input aria-label="上锁标定" inputMode="numeric" value={String(draft.calibration.lockCalibration)}
        onChange={event => updateCalibration({ lockCalibration: Number(event.target.value.replace(/\D/g, '')) || 0 })} placeholder="上锁标定（默认 16）" /></div>
      <p className="tiny muted">当前标定串：{calibrationText(calibration)}（默认 56;2.00;08;16）。标定参数影响无感解锁距离与灵敏度，通常无需修改。</p>
      <button type="button" className="btn accent" disabled={!usable} onClick={savePassive}>{ready ? '保存并同步到车辆' : '保存无感配置'}</button>
    </Section>}

    {note && <p className="tiny muted" role="status">{note}</p>}
    <p className="tiny muted">蓝牙数字钥匙协议参考零跑官方 App 实现，仅用于本账号已授权车辆。请勿在非本人车辆上尝试连接。</p>

    {confirmClear && <Sheet title="解除本机绑定？" close={() => setConfirmClear(false)}>
      <p className="confirm-desc">将清除本机保存的蓝牙钥匙证书与快速重连凭证，并断开当前蓝牙连接。云端证书不会受影响，之后可重新同步。</p>
      <SheetButtons cancel={() => setConfirmClear(false)} label="解除绑定" danger
        action={() => { digitalKeyEngine.clearBinding(); setConfirmClear(false); setNote('已清除本机蓝牙钥匙证书与快速重连凭证。'); }} />
    </Sheet>}
  </div></>;
}
