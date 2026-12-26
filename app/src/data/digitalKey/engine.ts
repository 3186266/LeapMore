import { Capacitor, registerPlugin } from '@capacitor/core';
import { readSetting, saveSetting } from '../localDatabase';
import {
  base64Of, bytesOfBase64, establishSession,
  type DigitalKeyCertificate, type DigitalKeySession,
} from './crypto';
import {
  BLE_COMMAND, BleFrameBuffer, DEFAULT_PASSIVE_CONFIG,
  clampCalibration, decodeBleEvent, encodeAuthFrame, encodeCommandFrame, encodeReconnectFrame,
  passiveConfigPayload,
  type BlePassiveConfiguration, type RawBleFrame,
} from './protocol';
import {
  T03FrameBuffer, T03_ACTIONS, buildT03RequestJson, decodeT03Response, encodeT03RequestFrame,
  t03MatchesManufacturerData,
  type T03ActionName, type T03Response,
} from './t03';

interface NativeBleEvent {
  type: 'state' | 'discovered' | 'connected' | 'connectFailed' | 'ready' | 'data' | 'rssi' | 'disconnected' | 'restored' | 'error' | 'txDone' | 'txError' | 'reconnecting';
  state?: string;
  id?: string;
  name?: string;
  rssi?: number;
  minor?: number;
  hasMinor?: boolean;
  data?: string;
  message?: string;
  stage?: string;
  profile?: string;
  characteristic?: string;
  properties?: string[];
  mtu?: number;
  serviceUuids?: string[];
  manufacturerData?: string;
}

interface LeapBleBridge {
  status(): Promise<{ state: string; platform?: string }>;
  startScan(): Promise<{ ok: boolean }>;
  stopScan(): Promise<{ ok: boolean }>;
  connect(options: { id: string }): Promise<{ ok: boolean }>;
  disconnect(): Promise<{ ok: boolean }>;
  readRssi(): Promise<{ ok: boolean }>;
  write(options: { data: string }): Promise<{ ok: boolean }>;
  setAutoReconnect(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
  addListener(event: 'bleEvent', handler: (event: NativeBleEvent) => void): Promise<{ remove: () => Promise<void> }>;
}

const LeapBle = registerPlugin<LeapBleBridge>('LeapBle');

export interface DigitalKeyDevice {
  id: string;
  name: string;
  rssi: number;
  minor: number;
  hasMinor: boolean;
  lastSeen: number;
  t03Matched: boolean;
  services: string[];
}

export type DigitalKeyProfile = 'unknown' | 'ffe' | 't03';

interface T03Pending {
  session: DigitalKeySession;
  action: T03ActionName;
  timer: ReturnType<typeof setTimeout>;
}

export type DigitalKeyStage = 'idle' | 'scanning' | 'connecting' | 'authenticating' | 'ready' | 'disconnected' | 'error';

export interface DigitalKeyState {
  supported: boolean;
  bluetooth: string;
  stage: DigitalKeyStage;
  message: string;
  devices: DigitalKeyDevice[];
  connectedId: string;
  connectedName: string;
  rssi: number | null;
  protocolMinor: number;
  profile: DigitalKeyProfile;
  hasCredential: boolean;
  hasPin: boolean;
  certificate: DigitalKeyCertificate | null;
  passive: BlePassiveConfiguration;
  doorState: 'unknown' | 'locked' | 'unlocked';
  lastReceipt: string;
  vin: string;
  accountId: string;
  deviceId: string;
  active: boolean;
  syncing: boolean;
}

interface StoredDigitalKey {
  cert?: DigitalKeyCertificate;
  accountId?: string;
  deviceId?: string;
  credential?: string;
  peripheralId?: string;
  peripheralName?: string;
  passive?: BlePassiveConfiguration;
  protocolMinor?: number;
}

const STORE_KEY = 'digitalKey.v1';

function readAll(): Record<string, StoredDigitalKey> {
  return readSetting<Record<string, StoredDigitalKey>>(STORE_KEY, {}) ?? {};
}
function readEntry(vin: string): StoredDigitalKey {
  return vin ? readAll()[vin] ?? {} : {};
}
function writeEntry(vin: string, entry: StoredDigitalKey) {
  if (!vin) return;
  const all = readAll();
  all[vin] = entry;
  try { saveSetting(STORE_KEY, all); } catch { /* 本地存储不可用时仅保留本会话 */ }
}
function sanitizePassive(value: Partial<BlePassiveConfiguration> | undefined): BlePassiveConfiguration {
  const calibration = clampCalibration({ ...DEFAULT_PASSIVE_CONFIG.calibration, ...(value?.calibration ?? {}) });
  return {
    enabled: value?.enabled !== false,
    autoUnlock: value?.autoUnlock === true,
    autoLock: value?.autoLock === true,
    buttonEnabled: value?.buttonEnabled === true,
    calibration,
  };
}

class DigitalKeyEngine {
  private listeners = new Set<() => void>();
  private listenerAttached = false;
  private session: DigitalKeySession | null = null;
  private frameBuffer = new BleFrameBuffer();
  private t03Buffer = new T03FrameBuffer();
  private t03Pending: T03Pending | null = null;
  private operationPin = '';
  private t03AutoTried = new Set<string>();
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private rssiTimer: ReturnType<typeof setInterval> | null = null;
  private handshakeAttempt = 0;
  private state: DigitalKeyState = {
    supported: Capacitor.getPlatform() === 'ios',
    bluetooth: 'unknown',
    stage: 'idle',
    message: '尚未同步蓝牙钥匙证书',
    devices: [],
    connectedId: '',
    connectedName: '',
    rssi: null,
    protocolMinor: 8,
    profile: 'unknown',
    hasCredential: false,
    hasPin: false,
    certificate: null,
    passive: DEFAULT_PASSIVE_CONFIG,
    doorState: 'unknown',
    lastReceipt: '',
    vin: '',
    accountId: '',
    deviceId: '',
    active: false,
    syncing: false,
  };

  getState = (): DigitalKeyState => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(patch: Partial<DigitalKeyState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private patchEntry(patch: Partial<StoredDigitalKey>) {
    if (!this.state.vin) return;
    writeEntry(this.state.vin, { ...readEntry(this.state.vin), ...patch });
  }

  /** 页面挂载时配置当前车辆/账号。 */
  configure(input: { vin: string; accountId: string; deviceId: string; active: boolean }) {
    const vinChanged = input.vin !== this.state.vin;
    const entry = readEntry(input.vin);
    const patch: Partial<DigitalKeyState> = {
      vin: input.vin,
      accountId: input.accountId,
      deviceId: input.deviceId,
      active: input.active,
    };
    if (vinChanged) {
      this.session = null;
      this.frameBuffer.reset();
      this.clearT03Pending();
      this.t03Buffer.reset();
      this.t03AutoTried.clear();
      this.operationPin = '';
      patch.profile = 'unknown';
      patch.hasPin = false;
      patch.certificate = entry.cert ?? null;
      patch.hasCredential = !!entry.credential;
      patch.passive = sanitizePassive(entry.passive);
      patch.connectedId = '';
      patch.connectedName = '';
      patch.rssi = null;
      patch.devices = [];
      patch.doorState = 'unknown';
      patch.protocolMinor = entry.protocolMinor ?? 8;
      patch.stage = 'idle';
      patch.message = entry.cert ? '已加载本机蓝牙钥匙证书，可扫描连接车辆' : '尚未同步蓝牙钥匙证书，请先点「同步云端证书」';
    }
    this.set(patch);
    if (input.active) {
      void this.ensureListeners().then(() => this.refreshBluetooth()).catch(() => {});
    } else if (!input.active) {
      this.stopRssiTimer();
    }
  }

  private async ensureListeners() {
    if (this.listenerAttached || !this.state.supported) return;
    this.listenerAttached = true;
    await LeapBle.addListener('bleEvent', event => { void this.onNativeEvent(event); });
  }

  async refreshBluetooth() {
    if (!this.state.supported) {
      this.set({ supported: false, message: '蓝牙数字钥匙仅支持 iOS 原生 App' });
      return;
    }
    try {
      const result = await LeapBle.status();
      this.set({ bluetooth: result.state });
    } catch (error) {
      this.set({ message: '读取蓝牙状态失败：' + errorText(error) });
    }
  }

  setSyncing(syncing: boolean) { this.set({ syncing }); }

  setCertificate(cert: DigitalKeyCertificate, accountId: string, deviceId: string) {
    const entry = { ...readEntry(cert.vin), cert, accountId, deviceId };
    writeEntry(cert.vin, entry);
    this.set({
      certificate: cert, accountId, deviceId, hasCredential: !!entry.credential,
      message: '证书已同步，可扫描连接车辆',
    });
  }

  clearBinding() {
    const vin = this.state.vin;
    if (!vin) return;
    writeEntry(vin, {});
    this.session = null;
    this.frameBuffer.reset();
    this.clearT03Pending();
    this.t03Buffer.reset();
    this.t03AutoTried.clear();
    this.operationPin = '';
    this.set({
      certificate: null, hasCredential: false, hasPin: false, profile: 'unknown', connectedId: '', connectedName: '', rssi: null,
      doorState: 'unknown', stage: 'idle', message: '已清除本机证书与快速重连凭证',
    });
    void this.disconnect();
  }

  savePassive(passive: BlePassiveConfiguration) {
    const clean = sanitizePassive(passive);
    this.patchEntry({ passive: clean });
    this.set({ passive: clean });
    if (this.state.stage === 'ready') void this.syncPassiveConfig();
  }

  private async onNativeEvent(event: NativeBleEvent) {
    switch (event.type) {
      case 'state':
        this.set({ bluetooth: event.state ?? 'unknown' });
        if (event.state !== 'poweredOn' && this.state.stage === 'scanning') {
          this.set({ stage: 'error', message: '蓝牙不可用，请打开蓝牙并授权' });
        }
        break;
      case 'discovered': {
        if (!event.id) break;
        const t03Matched = t03MatchesManufacturerData(this.state.vin, event.manufacturerData);
        const rawName = (event.name || '').trim();
        const generic = !rawName || rawName === '未知蓝牙设备' || rawName === '零跑车辆';
        const device: DigitalKeyDevice = {
          id: event.id,
          name: t03Matched && generic ? '零跑 T03' : (rawName || '未知蓝牙设备'),
          rssi: event.rssi ?? -100,
          minor: event.minor ?? 8,
          hasMinor: event.hasMinor === true,
          t03Matched,
          services: event.serviceUuids ?? [],
          lastSeen: Date.now(),
        };
        const devices = this.state.devices.filter(item => item.id !== device.id);
        devices.push(device);
        devices.sort((a, b) => Number(b.t03Matched) - Number(a.t03Matched) || b.rssi - a.rssi);
        this.set({ devices });
        // T03 广播匹配本车 VIN 时按官方 App 行为自动连接（同一设备每次扫描只尝试一次）。
        if (t03Matched && this.state.stage === 'scanning' && this.state.certificate && !this.t03AutoTried.has(device.id)) {
          this.t03AutoTried.add(device.id);
          setTimeout(() => {
            if (this.state.stage === 'scanning') void this.connect(device.id);
          }, 60);
        }
        break;
      }
      case 'connected':
        this.set({
          stage: 'connecting',
          profile: 'unknown',
          connectedId: event.id ?? this.state.connectedId,
          connectedName: event.name || this.state.connectedName || '零跑车辆',
          message: '已连接车辆蓝牙，正在发现服务（FFF0/FFF1 或 FFFE/FFF2）…',
          doorState: 'unknown',
        });
        break;
      case 'ready': {
        const profile = event.profile === 't03' ? 't03' : 'ffe';
        this.patchEntry({ peripheralId: event.id ?? this.state.connectedId, peripheralName: this.state.connectedName, protocolMinor: this.state.protocolMinor });
        if (profile === 't03') {
          this.session = null;
          this.frameBuffer.reset();
          this.t03Buffer.reset();
          this.set({ profile: 't03', stage: 'ready', message: '已连接 T03 蓝牙（FFF0/FFF1），可以发送解锁/上锁指令' });
          try { await LeapBle.setAutoReconnect({ enabled: true }); } catch { /* ignore */ }
          this.startRssiTimer();
        } else {
          this.set({ profile: 'ffe', message: '已开启通知，正在握手认证…' });
          void this.startHandshake(true);
        }
        break;
      }
      case 'data':
        if (!event.data) break;
        if (this.state.profile === 't03') void this.handleT03Notification(event.data);
        else void this.handleNotification(event.data);
        break;
      case 'rssi':
        if (typeof event.rssi === 'number') this.set({ rssi: event.rssi });
        break;
      case 'disconnected':
        this.stopRssiTimer();
        this.session = null;
        this.frameBuffer.reset();
        this.clearT03Pending();
        this.t03Buffer.reset();
        this.set({
          stage: 'disconnected', profile: 'unknown', rssi: null,
          message: event.message ? '蓝牙连接断开：' + event.message : '蓝牙连接已断开',
        });
        break;
      case 'connectFailed':
        this.stopRssiTimer();
        this.session = null;
        this.clearT03Pending();
        this.set({ stage: 'error', message: '连接车辆蓝牙失败：' + (event.message || '请靠近车辆重试') });
        break;
      case 'reconnecting':
        this.set({ message: '连接断开，正在自动重连车辆蓝牙…' });
        break;
      case 'restored':
        this.set({ connectedId: event.id ?? '', connectedName: event.name ?? '零跑车辆', message: '已从系统恢复蓝牙连接' });
        break;
      case 'error':
        this.set({ message: '蓝牙异常：' + (event.message || '未知错误') });
        break;
      default:
        break;
    }
  }

  async startScan() {
    if (!this.state.supported) { this.set({ message: '蓝牙数字钥匙仅支持 iOS 原生 App' }); return; }
    await this.ensureListeners();
    try {
      await LeapBle.stopScan();
      this.t03AutoTried.clear();
      this.set({ devices: [], stage: 'scanning', message: '正在搜索附近车辆的零跑蓝牙钥匙广播（FFF0 T03 / FFFE）…' });
      await LeapBle.startScan();
      this.clearScanTimers();
      this.pruneTimer = setInterval(() => {
        const cutoff = Date.now() - 8_000;
        const devices = this.state.devices.filter(item => item.lastSeen >= cutoff);
        if (devices.length !== this.state.devices.length) this.set({ devices });
      }, 1500);
      this.scanTimer = setTimeout(() => { void this.stopScan('扫描结束，请选择车辆蓝牙进行连接'); }, 12_000);
    } catch (error) {
      this.set({ stage: 'error', message: '无法开始扫描：' + errorText(error) });
    }
  }

  private clearScanTimers() {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.scanTimer = null;
    this.pruneTimer = null;
  }

  async stopScan(message = '已停止扫描') {
    this.clearScanTimers();
    try { await LeapBle.stopScan(); } catch { /* ignore */ }
    if (this.state.stage === 'scanning') this.set({ stage: 'idle', message });
  }

  async connect(id: string) {
    const device = this.state.devices.find(item => item.id === id);
    this.clearScanTimers();
    try { await LeapBle.stopScan(); } catch { /* ignore */ }
    if (device) {
      this.patchEntry({ peripheralId: device.id, peripheralName: device.name, protocolMinor: device.minor });
    }
    this.set({
      stage: 'connecting',
      connectedId: id,
      connectedName: device?.name ?? '零跑车辆',
      protocolMinor: device?.minor ?? this.state.protocolMinor,
      rssi: null,
      message: '正在连接车辆蓝牙…',
      doorState: 'unknown',
    });
    try {
      await LeapBle.connect({ id });
    } catch (error) {
      this.set({ stage: 'error', message: '连接失败：' + errorText(error) });
    }
  }

  async disconnect() {
    this.stopRssiTimer();
    this.clearScanTimers();
    try { await LeapBle.setAutoReconnect({ enabled: false }); } catch { /* ignore */ }
    try { await LeapBle.disconnect(); } catch { /* ignore */ }
    this.session = null;
    this.frameBuffer.reset();
    this.clearT03Pending();
    this.t03Buffer.reset();
    this.set({ stage: 'disconnected', profile: 'unknown', rssi: null, message: '蓝牙连接已断开' });
  }

  private async startHandshake(useReconnect: boolean) {
    if (this.state.profile === 't03') return;
    const cert = this.state.certificate;
    if (!cert) {
      this.set({ stage: 'error', message: '缺少蓝牙钥匙证书，请先同步云端证书' });
      return;
    }
    const attempt = ++this.handshakeAttempt;
    try {
      this.set({ stage: 'authenticating', message: '正在进行密钥协商与身份认证…' });
      const session = await establishSession(cert);
      if (attempt !== this.handshakeAttempt) return;
      this.session = session;
      this.frameBuffer.reset();
      const entry = readEntry(this.state.vin);
      const protocolMinor = this.state.protocolMinor;
      if (useReconnect && entry.credential) {
        const frame = await encodeReconnectFrame(session, entry.credential, this.state.accountId, this.state.passive, protocolMinor);
        await this.writeFrame(frame);
        this.set({ message: '已发送快速重连帧（0xAAEE），等待车辆确认…' });
      } else {
        const frame = await encodeAuthFrame(session, cert, this.state.accountId, this.state.deviceId, this.state.passive, protocolMinor);
        await this.writeFrame(frame);
        this.set({ message: '已发送完整认证帧（0xAAAE），等待车辆确认…' });
      }
    } catch (error) {
      if (attempt !== this.handshakeAttempt) return;
      this.set({ stage: 'error', message: '握手失败：' + errorText(error) });
    }
  }

  private async writeFrame(frame: Uint8Array) {
    const written = await LeapBle.write({ data: base64Of(frame) });
    if (!written?.ok) throw new Error('蓝牙写入未确认');
  }

  private async handleNotification(base64: string) {
    if (!this.session) return;
    let frames: RawBleFrame[];
    try {
      frames = this.frameBuffer.appendAndExtract(bytesOfBase64(base64));
    } catch (error) {
      this.set({ message: '蓝牙通知解析失败：' + errorText(error) });
      return;
    }
    for (const frame of frames) {
      let event;
      try {
        event = await decodeBleEvent(frame, this.session);
      } catch (error) {
        this.set({ message: '蓝牙回执解密失败：' + errorText(error) });
        continue;
      }
      await this.handleDownlink(event);
    }
  }

  private async handleDownlink(event: Awaited<ReturnType<typeof decodeBleEvent>>) {
    switch (event.kind) {
      case 'authenticated': {
        const minor = this.state.protocolMinor;
        this.set({ stage: 'ready', message: '蓝牙钥匙认证通过，可以近场解锁/上锁', doorState: 'unknown' });
        this.patchEntry({
          peripheralId: this.state.connectedId,
          peripheralName: this.state.connectedName,
          protocolMinor: minor,
        });
        try { await LeapBle.setAutoReconnect({ enabled: true }); } catch { /* ignore */ }
        this.startRssiTimer();
        await this.syncPassiveConfig();
        break;
      }
      case 'reconnectCredential': {
        if (event.hex && /^[0-9a-fA-F]+$/.test(event.hex)) {
          this.patchEntry({ credential: event.hex });
          this.set({ hasCredential: true, lastReceipt: '已缓存快速重连凭证' });
        }
        break;
      }
      case 'keyConfigResponse': {
        this.set({ lastReceipt: '无感配置已在车辆端生效', message: '无感配置已同步至车辆' });
        break;
      }
      case 'doorAction': {
        const lock = event.lock;
        if (lock === null) {
          this.set({ lastReceipt: `收到门锁事件：source=${event.triggerSource} action=${event.action}` });
          break;
        }
        this.set({
          doorState: lock ? 'locked' : 'unlocked',
          lastReceipt: lock ? '车辆已确认上锁' : '车辆已确认解锁',
          message: lock ? '车辆已确认上锁' : '车辆已确认解锁',
        });
        break;
      }
      case 'errorCode': {
        const code = event.code;
        if ([3, 4, 7].includes(code)) {
          this.patchEntry({ credential: undefined });
          this.set({ hasCredential: false, message: `快速重连凭证失效（${code}），自动回退完整认证…` });
          void this.startHandshake(false);
        } else if (code === 18) {
          this.set({ message: '车辆暂未接受认证（18），重试完整认证…' });
          void this.startHandshake(false);
        } else {
          this.set({ message: `车辆返回蓝牙拒绝码：${code}`, stage: this.state.stage === 'authenticating' ? 'error' : this.state.stage });
        }
        break;
      }
      case 'unknownEncrypted': {
        this.set({ lastReceipt: '收到车辆回执：' + event.parts.join(';') });
        break;
      }
    }
  }

  private async syncPassiveConfig() {
    if (!this.session) return;
    try {
      const payload = passiveConfigPayload(this.state.passive, this.state.protocolMinor);
      const frame = await encodeCommandFrame(this.session, BLE_COMMAND.syncPassiveConfig, payload);
      await this.writeFrame(frame);
    } catch (error) {
      this.set({ lastReceipt: '无感配置同步失败：' + errorText(error) });
    }
  }

  async unlock(): Promise<boolean> { return this.sendDoorCommand(false); }
  async lock(): Promise<boolean> { return this.sendDoorCommand(true); }
  async findCar(): Promise<boolean> { return this.sendT03Action('find'); }
  async openTrunk(): Promise<boolean> { return this.sendT03Action('trunk'); }

  /** 设置本次会话使用的车辆操作密码（PIN），仅保存在内存中，不落盘。 */
  setOperationPin(pin: string | null | undefined) {
    this.operationPin = (pin ?? '').trim();
    this.set({ hasPin: !!this.operationPin });
  }

  private clearT03Pending() {
    if (this.t03Pending) clearTimeout(this.t03Pending.timer);
    this.t03Pending = null;
  }

  private async sendDoorCommand(lock: boolean): Promise<boolean> {
    if (this.state.stage !== 'ready') {
      this.set({ message: '蓝牙连接尚未就绪，无法发送指令' });
      return false;
    }
    if (this.state.profile === 't03') return this.sendT03Action(lock ? 'lock' : 'unlock');
    if (!this.session) {
      this.set({ message: '蓝牙会话尚未认证完成，无法发送指令' });
      return false;
    }
    try {
      const frame = await encodeCommandFrame(this.session, lock ? BLE_COMMAND.lock : BLE_COMMAND.unlock);
      await this.writeFrame(frame);
      this.set({ message: lock ? '已通过蓝牙发送上锁指令，等待车辆确认…' : '已通过蓝牙发送解锁指令，等待车辆确认…' });
      return true;
    } catch (error) {
      this.set({ message: '蓝牙指令发送失败：' + errorText(error) });
      return false;
    }
  }

  /** 发送一条 T03 指令：每次新建临时会话，帧为握手+指令合并（AA AE）。 */
  private async sendT03Action(action: T03ActionName): Promise<boolean> {
    const cert = this.state.certificate;
    if (!cert) {
      this.set({ message: '缺少蓝牙钥匙证书，请先同步云端证书' });
      return false;
    }
    if (!this.operationPin) {
      this.set({ message: '请先输入车辆操作密码（PIN）后再发送蓝牙控车指令' });
      return false;
    }
    if (this.t03Pending) {
      this.set({ message: '上一条蓝牙指令仍在等待车辆回执，请稍候' });
      return false;
    }
    const label = T03_ACTIONS[action].label;
    try {
      const session = await establishSession(cert);
      const json = buildT03RequestJson({
        action, cert, accountId: this.state.accountId, deviceId: this.state.deviceId, pin: this.operationPin,
      });
      const frame = await encodeT03RequestFrame(session, json);
      if (this.state.stage !== 'ready' || this.state.profile !== 't03') {
        this.set({ message: '蓝牙连接已变化，请重新连接车辆后再试' });
        return false;
      }
      this.t03Buffer.reset();
      const timer = setTimeout(() => {
        if (this.t03Pending?.session !== session) return;
        this.clearT03Pending();
        this.set({ message: `T03 蓝牙${label}指令超时，车辆未回执，请靠近车辆后重试` });
      }, 12_000);
      this.t03Pending = { session, action, timer };
      this.set({ message: `已发送${label}指令，等待车辆回执…` });
      try {
        await this.writeFrame(frame);
      } catch (error) {
        if (this.t03Pending?.session === session) this.clearT03Pending();
        throw error;
      }
      return true;
    } catch (error) {
      this.set({ message: `T03 蓝牙${label}指令发送失败：` + errorText(error) });
      return false;
    }
  }

  /** 解析 T03 车辆通知（AA AF 帧），解密 JSON 回执并更新门锁状态。 */
  private async handleT03Notification(base64: string) {
    if (!this.t03Pending) return;
    let frames: Uint8Array[];
    try {
      frames = this.t03Buffer.appendAndExtract(bytesOfBase64(base64));
    } catch (error) {
      this.set({ message: 'T03 通知解析失败：' + errorText(error) });
      return;
    }
    for (const frame of frames) {
      const pending: T03Pending | null = this.t03Pending;
      if (!pending) break;
      let result: T03Response;
      try {
        result = await decodeT03Response(frame, pending.session);
      } catch (error) {
        this.set({ message: 'T03 回执解密失败：' + errorText(error) });
        continue;
      }
      if (this.t03Pending !== pending) continue;
      this.clearT03Pending();
      const label = T03_ACTIONS[pending.action].label;
      if (result.ok) {
        const isLock = pending.action === 'lock';
        const isUnlock = pending.action === 'unlock';
        this.set({
          ...(isLock ? { doorState: 'locked' as const } : isUnlock ? { doorState: 'unlocked' as const } : {}),
          lastReceipt: `车辆已确认${label}（response=${result.response}）`,
          message: isUnlock ? '车辆已确认解锁' : isLock ? '车辆已确认上锁' : `车辆已确认${label}`,
        });
      } else {
        this.set({
          lastReceipt: `车辆回执：${JSON.stringify(result.raw)}`,
          message: `车辆未确认${label}（response=${result.response || '空'}），请检查车辆操作密码或车辆状态`,
        });
      }
    }
  }

  async refreshRssi() {
    if (this.state.stage !== 'ready') return;
    try { await LeapBle.readRssi(); } catch { /* ignore */ }
  }

  private startRssiTimer() {
    this.stopRssiTimer();
    void this.refreshRssi();
    this.rssiTimer = setInterval(() => { void this.refreshRssi(); }, 1500);
  }
  private stopRssiTimer() {
    if (this.rssiTimer) clearInterval(this.rssiTimer);
    this.rssiTimer = null;
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message);
  return '未知错误';
}

export const digitalKeyEngine = new DigitalKeyEngine();
