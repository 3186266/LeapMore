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
  hasCredential: boolean;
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
    hasCredential: false,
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
    this.set({
      certificate: null, hasCredential: false, connectedId: '', connectedName: '', rssi: null,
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
        const device: DigitalKeyDevice = {
          id: event.id,
          name: event.name || '零跑车辆',
          rssi: event.rssi ?? -100,
          minor: event.minor ?? 8,
          hasMinor: event.hasMinor !== false,
          lastSeen: Date.now(),
        };
        const devices = this.state.devices.filter(item => item.id !== device.id);
        devices.push(device);
        devices.sort((a, b) => b.rssi - a.rssi);
        this.set({ devices });
        break;
      }
      case 'connected':
        this.set({
          stage: 'connecting',
          connectedId: event.id ?? this.state.connectedId,
          connectedName: event.name || this.state.connectedName || '零跑车辆',
          message: '已连接车辆蓝牙，正在发现服务 FFFE / FFF2…',
          doorState: 'unknown',
        });
        break;
      case 'ready':
        this.set({ message: '已开启通知，正在握手认证…' });
        this.patchEntry({ peripheralId: event.id ?? this.state.connectedId, peripheralName: this.state.connectedName, protocolMinor: this.state.protocolMinor });
        void this.startHandshake(true);
        break;
      case 'data':
        if (event.data) void this.handleNotification(event.data);
        break;
      case 'rssi':
        if (typeof event.rssi === 'number') this.set({ rssi: event.rssi });
        break;
      case 'disconnected':
        this.stopRssiTimer();
        this.session = null;
        this.frameBuffer.reset();
        this.set({
          stage: 'disconnected', rssi: null,
          message: event.message ? '蓝牙连接断开：' + event.message : '蓝牙连接已断开',
        });
        break;
      case 'connectFailed':
        this.stopRssiTimer();
        this.session = null;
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
      this.set({ devices: [], stage: 'scanning', message: '正在搜索附近车辆的零跑蓝牙钥匙广播（FFFE）…' });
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
    this.set({ stage: 'disconnected', rssi: null, message: '蓝牙连接已断开' });
  }

  private async startHandshake(useReconnect: boolean) {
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

  async unlock() { await this.sendDoorCommand(false); }
  async lock() { await this.sendDoorCommand(true); }

  private async sendDoorCommand(lock: boolean) {
    if (this.state.stage !== 'ready' || !this.session) {
      this.set({ message: '蓝牙会话尚未认证完成，无法发送指令' });
      return;
    }
    try {
      const frame = await encodeCommandFrame(this.session, lock ? BLE_COMMAND.lock : BLE_COMMAND.unlock);
      await this.writeFrame(frame);
      this.set({ message: lock ? '已通过蓝牙发送上锁指令，等待车辆确认…' : '已通过蓝牙发送解锁指令，等待车辆确认…' });
    } catch (error) {
      this.set({ message: '蓝牙指令发送失败：' + errorText(error) });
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
