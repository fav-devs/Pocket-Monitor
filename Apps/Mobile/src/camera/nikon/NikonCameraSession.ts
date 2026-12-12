/**
 * A Nikon Z body (ZR first) over PTP/IP on Wi-Fi: connect and pair, motion-JPEG live view with
 * the body's own timecode, level and sound meter, record, and the movie exposure controls.
 *
 * The protocol lives in `src/core/nikon` (ported from OpenCine `OpenCineNikon`, Apache-2.0,
 * cb2c865); this class sequences it over `PtpIpConnection`. Hardware-dependent assumptions are
 * listed in `docs/camera-integrations.md` (pairing confirmation, live-view rate, Ex writes).
 */
import { base64 } from '@/core/edit/bmp';
import {
  apertureWrite,
  batteryPercent,
  cameraDisplayName,
  eventRecordState,
  fNumber,
  focusModeWrite,
  formatTimecode,
  isoAutoWrite,
  isoWrites,
  kelvinWrites,
  liveViewConfigWrites,
  liveViewJpegRange,
  movieFocusModeLabel,
  NIKON_ACCESS_POINT_HOST,
  NIKON_APERTURES,
  NIKON_INITIATOR_GUID,
  NIKON_INITIATOR_NAME,
  NIKON_PROPERTY_WIDTH,
  NikonOperationPolicy,
  NikonProp,
  pairingInfoResult,
  pairingPin,
  PAIRING_CONFIRM_VALUE,
  parseDeviceInfo,
  parseLiveViewHeader,
  parseNikonEventList,
  PtpEventCode,
  PtpOp,
  PtpResponse,
  readOperationFor,
  readValue,
  responseName,
  rotationDisplayDegrees,
  savedProfileProbe,
  shutterDenom,
  shutterModeOf,
  shutterWrite,
  soundSegmentDb,
  uiPresetForWbLabel,
  wbLabelForUiPreset,
  whiteBalanceModeLabel,
  whiteBalanceModeWrite,
  writeOperationFor,
  type NikonPropertyWrite,
  type PtpEvent,
  classifyConnectFailure,
  compressionFallback,
  connectFailureHeadline,
  connectFailureHint,
  descriptorNumbers,
  EventPollCadence,
  LIVE_VIEW_COMPRESSION,
  LIVE_VIEW_PROHIBITION_INTERVAL_MS,
  LIVE_VIEW_READINESS_INTERVAL_MS,
  LIVE_VIEW_READINESS_POLLS,
  liveViewBias,
  liveViewGate,
  liveViewProhibitionMessage,
  liveViewReadiness,
  parsePropertyDescriptor,
  powerZoomParams,
  recordInterruption,
  renderCapabilityScan,
  runCapabilityScan,
} from '@/core/nikon';
import { recordInterruptionNotice } from '@/core/cameras/notices';
import { nikonModelId } from '@/core/cameras/capabilities';
import { LevelReading, levelSlice } from '@/core/gimbal/worldLevel';
import { initialCameraState } from '../defaults';
import type {
  BodySettingsController,
  CameraController,
  CameraMediaService,
  CameraSession,
  ConnectOptions,
  GimbalController,
  SessionEvent,
  Unsubscribe,
  VideoSource,
  WhiteBalanceChange,
} from '../session';
import type { CameraModelId, CameraState, DiscoveredCamera, FocusMode, MotionWaypoint, SavedCamera } from '../types';
import { clearJpegFrames, publishJpegFrame } from './frames';
import { NikonBody, type NikonBodyPort } from './body';
import { PtpIpConnection, PtpIpConnectionError, type SocketFactory } from './ptpipConnection';

type Listener<T> = (value: T) => void;

const POLLED = [
  NikonProp.movieExposureIndex,
  NikonProp.movieISOAutoControl,
  NikonProp.movieShutterSpeed,
  NikonProp.movieFNumber,
  NikonProp.movieWhiteBalance,
  NikonProp.movieWBColorTemp,
  NikonProp.movieFocusMode,
  NikonProp.batteryLevel,
] as const;

const SOUND_FLOOR_DB = -60;
/** Live-view pacing: one GetLiveViewImageEx at a time, at most this often. */
const LIVE_FRAME_MS = 66;
const POLL_MS = 1000;

export interface NikonSessionOptions {
  /** Opens TCP sockets (native PocketTcp); null where the platform has none (web, desktop). */
  socketFactory: SocketFactory | null;
  sessionId?: string;
}

const UNSUPPORTED = 'Not available on this camera yet';

export class NikonCameraSession implements CameraSession {
  readonly kind = 'native' as const;
  readonly vendor = 'nikon' as const;
  video: VideoSource = { kind: 'none' };
  private state: CameraState;
  private listeners = new Set<Listener<CameraState>>();
  private eventListeners = new Set<Listener<SessionEvent>>();
  private conn: PtpIpConnection | null = null;
  private policy = new NikonOperationPolicy(new Set());
  private generation = 0;
  private lastTarget: DiscoveredCamera | SavedCamera | null = null;
  private isoAuto = false;
  private shutterMode: 'speed' | 'angle' | null = null;
  private recordStartedAt = 0;
  /** The body's own virtual horizon, smoothed like a gimbal attitude (OpenCine `fafc4fc4`). */
  private levelReading = new LevelReading();
  private frameCount = 0;
  private frameBytes = 0;
  private statsAt = 0;
  private readonly sessionId: string;
  /** The body's own settings and runs (wave 2): `CameraState.body` and `this.body`. */
  private nikonBody: NikonBody | null = null;
  /** Event polls between frames, paced by the poll's round trip (OpenCine bd925ca8). */
  private cadence = new EventPollCadence(LIVE_FRAME_MS);
  private sessionOpened = false;

  constructor(private readonly options: NikonSessionOptions, model: CameraModelId = 'nikon-zr') {
    this.state = initialCameraState(model);
    this.sessionId = options.sessionId ?? `nikon-${Math.random().toString(36).slice(2, 10)}`;
  }

  getState() {
    return this.state;
  }

  subscribe(listener: Listener<CameraState>): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onEvent(listener: Listener<SessionEvent>): Unsubscribe {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  private set(mutator: (s: CameraState) => CameraState) {
    this.state = mutator(this.state);
    this.listeners.forEach((l) => l(this.state));
  }

  private phase(phase: CameraState['connection']['phase'], detail?: string, error?: string) {
    this.set((s) => ({ ...s, connection: { ...s.connection, phase, detail, error } }));
  }

  private emit(event: SessionEvent) {
    this.eventListeners.forEach((l) => l(event));
  }

  private notice(message: string, tone: 'info' | 'warning' | 'error' | 'success' = 'info') {
    this.emit({ type: 'notice', notice: { id: `${Date.now()}-${Math.random()}`, message, tone } });
  }

  /** Nikon bodies are not found over Bluetooth here: the operator adds them by Wi-Fi. */
  startScan(_onFound: (cameras: DiscoveredCamera[]) => void): Unsubscribe {
    return () => undefined;
  }

  private hostOf(target: DiscoveredCamera | SavedCamera): string {
    if ('path' in target && target.path.kind !== 'softap' && target.path.host) return target.path.host;
    return NIKON_ACCESS_POINT_HOST;
  }

  async connect(target: DiscoveredCamera | SavedCamera, _options?: ConnectOptions): Promise<void> {
    const generation = ++this.generation;
    this.lastTarget = target;
    this.teardown();
    const fresh = initialCameraState(target.model);
    this.set(() => ({
      ...fresh,
      identity: { id: target.id, name: target.name, model: target.model, vendor: 'nikon' },
      connection: { ...fresh.connection, phase: 'joining-wifi', detail: 'Join the camera Wi-Fi in Settings, then come back', transport: 'softap' },
    }));
    const factory = this.options.socketFactory;
    if (!factory) {
      this.phase('failed', undefined, 'Nikon cameras need the phone app: this platform cannot open a camera connection.');
      return;
    }
    try {
      this.phase('datalink', 'Opening the camera link');
      const conn = await PtpIpConnection.open(factory, { host: this.hostOf(target), guid: NIKON_INITIATOR_GUID, friendlyName: NIKON_INITIATOR_NAME });
      if (generation !== this.generation) return conn.close();
      this.conn = conn;
      conn.onClose((reason) => {
        if (generation !== this.generation) return;
        this.stopLive();
        this.phase('failed', undefined, `Camera connection lost: ${reason}`);
      });
      conn.onEvent((e) => this.onPtpEvent(e));
      await this.openSession(conn, generation);
      if (generation !== this.generation) return;
      await this.startLive(conn, generation);
    } catch (e) {
      if (generation !== this.generation) return;
      const opened = this.sessionOpened;
      this.teardown();
      this.phase('failed', undefined, friendlyError(e, opened));
    }
  }

  /** OpenSession, then app control; pairs (PIN shown, then confirmed) when the body asks. */
  private async openSession(conn: PtpIpConnection, generation: number) {
    const open = await conn.transact(PtpOp.openSession, [1]);
    if (open.responseCode !== PtpResponse.ok && open.responseCode !== PtpResponse.sessionAlreadyOpen) {
      throw new Error(`The camera refused the session (${responseName(open.responseCode)})`);
    }
    this.sessionOpened = true;
    if (generation !== this.generation) return;
    let appMode = await this.enterAppControl(conn);
    if (savedProfileProbe(appMode) === 'requiresPairing' && this.policy.supportsPairing) {
      this.phase('authorizing', 'Confirm the pairing on the camera');
      const pairing = await conn.transact(PtpOp.getPairingInfo, [], { dataIn: true, timeoutMs: 30_000 });
      const pin = pairingInfoResult(pairing.responseCode, pairing.data.length) === 'promptUser' ? pairingPin(pairing.data) : null;
      if (pin) this.phase('authorizing', `Check the camera shows ${pin}, then press OK on the camera`);
      const confirm = await conn.transact(PtpOp.confirmPairing, [PAIRING_CONFIRM_VALUE], { timeoutMs: 60_000 });
      if (confirm.responseCode !== PtpResponse.ok) throw new Error('Pairing was not confirmed on the camera');
      appMode = await this.enterAppControl(conn);
    }
    if (savedProfileProbe(appMode) === 'requiresPairing') throw new Error('The camera did not allow remote control. Pair it from the camera menu and try again.');
    // Upstream order: app control (and pairing) first, then DeviceInfo.
    const info = await conn.transact(PtpOp.getDeviceInfo, [], { dataIn: true });
    if (info.responseCode === PtpResponse.ok && info.data.length > 0) {
      const device = parseDeviceInfo(info.data);
      this.policy = new NikonOperationPolicy(device.operationsSupported);
      const model = nikonModelId(device.model);
      const name = cameraDisplayName(conn.cameraName, device.manufacturer, device.model);
      this.set((s) => ({
        ...s,
        identity: { ...(s.identity ?? { id: this.lastTarget?.id ?? 'nikon', name, model }), name, model, vendor: 'nikon', serial: device.serialNumber || undefined, firmware: device.deviceVersion || undefined },
        capabilities: initialCameraState(model).capabilities,
      }));
      this.attachBody(conn, name);
    }
  }

  /** The PTP/IP side of the body's settings: raw bytes, Ex where the body has it, descriptors. */
  private attachBody(conn: PtpIpConnection, name: string) {
    this.nikonBody?.dispose();
    const port: NikonBodyPort = {
      read: async (property) => {
        const op = readOperationFor(property);
        if (op === PtpOp.getDevicePropValueEx && !this.policy.supportsExtendedPropertyOps) return null;
        const r = await conn.transact(op, [property], { dataIn: true });
        return r.responseCode === PtpResponse.ok ? r.data : null;
      },
      write: (property, data) => this.write(conn, { property, data }),
      transact: (op, params = [], opts) => conn.transact(op, params, opts ?? {}),
      describe: async (property) => {
        const ex = readOperationFor(property) === PtpOp.getDevicePropValueEx;
        if (ex && !this.policy.supportsExtendedPropertyOps) return null;
        const r = await conn.transact(ex ? PtpOp.getDevicePropDescEx : PtpOp.getDevicePropDesc, [property], { dataIn: true });
        if (r.responseCode !== PtpResponse.ok) return null;
        const d = parsePropertyDescriptor(r.data, ex);
        if (d?.values?.some((v) => typeof v === 'bigint')) return d.values.map((v) => BigInt(v));
        return descriptorNumbers(d);
      },
      supports: (op) => this.policy.supports(op),
    };
    const body = new NikonBody(port, {
      state: () => this.state,
      notice: (m, tone) => this.notice(m, tone),
      changed: () => this.publishBody(),
      focusModeLabel: () => this.focusLabel,
    });
    body.setCameraName(name);
    this.nikonBody = body;
  }

  private focusLabel: string | null = null;

  private publishBody() {
    const body = this.nikonBody;
    if (!body) return;
    const card = body.activeCard();
    const ev = body.exposure();
    const remaining = body.remainingSec();
    this.set((s) => ({
      ...s,
      body: body.state(s),
      exposure: { ...s.exposure, ev: ev.ev ?? s.exposure.ev, evOptions: ev.options.length ? ev.options : s.exposure.evOptions },
      recording: { ...s.recording, remainingSec: remaining ?? s.recording.remainingSec },
      power: card?.freeBytes != null ? { ...s.power, storageFreeMb: Math.round(card.freeBytes / 1_000_000) } : s.power,
      // The photo/video selector is a switch on the body: read, never written.
      format: body.selectorKnown ? { ...s.format, shootingMode: body.photo ? 'photo' : 'video', shootingModeOptions: [body.photo ? 'photo' : 'video'] } : s.format,
    }));
  }

  private async enterAppControl(conn: PtpIpConnection): Promise<number> {
    if (this.policy.appModeViaOperation) return (await conn.transact(PtpOp.changeApplicationMode, [1])).responseCode;
    return this.write(conn, { property: NikonProp.applicationMode, data: Uint8Array.of(1) });
  }

  private async write(conn: PtpIpConnection, w: NikonPropertyWrite): Promise<number> {
    return (await conn.transact(writeOperationFor(w.property), [w.property], { dataOut: w.data })).responseCode;
  }

  private async read(conn: PtpIpConnection, property: number): Promise<number | null> {
    const op = readOperationFor(property);
    if (op === PtpOp.getDevicePropValueEx && !this.policy.supportsExtendedPropertyOps) return null;
    const r = await conn.transact(op, [property], { dataIn: true });
    if (r.responseCode !== PtpResponse.ok) return null;
    const spec = NIKON_PROPERTY_WIDTH[property] ?? { width: 4 as const };
    return readValue(r.data, spec.width, spec.signed);
  }

  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Live-view entry in the Nikon MTP spec's order (OpenCine 7a9da008): tuning writes, then
   * StartLiveView only while LiveViewProhibitionCondition reads 0, then DeviceReady while busy.
   * Compression follows the link (OpenCine bd925ca8): the camera's own access point favours
   * latency; a refused byte falls back one step.
   */
  private async startLive(conn: PtpIpConnection, generation: number) {
    this.phase('live-start', 'Starting live view');
    const path = this.lastTarget && 'path' in this.lastTarget && this.lastTarget.path.kind !== 'softap' ? 'network' : 'accessPoint';
    let compression: number | null = LIVE_VIEW_COMPRESSION[liveViewBias(path)];
    const [size] = liveViewConfigWrites();
    await this.write(conn, size).catch(() => undefined);
    while (compression != null) {
      const code = await this.write(conn, { property: NikonProp.liveViewImageCompression, data: Uint8Array.of(compression) }).catch(() => PtpResponse.ok);
      if (code === PtpResponse.ok) break;
      compression = compressionFallback(compression);
    }
    for (let read = 0; ; read++) {
      const raw = await this.read(conn, NikonProp.liveViewProhibitionCondition).catch(() => null);
      const gate = liveViewGate(raw, read);
      if (gate === 'start') break;
      if (gate === 'refuse') throw new Error(liveViewProhibitionMessage(raw ?? 0));
      await new Promise((r) => setTimeout(r, LIVE_VIEW_PROHIBITION_INTERVAL_MS));
      if (generation !== this.generation) return;
    }
    const start = await conn.transact(PtpOp.startLiveView);
    if (start.responseCode !== PtpResponse.ok && start.responseCode !== PtpResponse.deviceBusy) {
      throw new Error(`Live view did not start (${responseName(start.responseCode)})`);
    }
    if (this.policy.supports(PtpOp.deviceReady)) {
      for (let i = 0; i < LIVE_VIEW_READINESS_POLLS; i++) {
        const ready = liveViewReadiness((await conn.transact(PtpOp.deviceReady).catch(() => null))?.responseCode ?? PtpResponse.ok);
        if (ready === 'ready') break;
        if (ready === 'refused') throw new Error('Live view did not start (the camera was not ready)');
        await new Promise((r) => setTimeout(r, LIVE_VIEW_READINESS_INTERVAL_MS));
      }
    }
    if (generation !== this.generation) return;
    this.video = { kind: 'jpeg', sessionId: this.sessionId };
    this.set((s) => ({ ...s, connection: { ...s.connection, phase: 'live', detail: undefined, error: undefined, signalBars: 3 } }));
    this.statsAt = Date.now();
    await this.poll(conn).catch(() => undefined);
    await this.nikonBody?.readDescriptors().catch(() => undefined);
    this.pollTimer = setInterval(() => void this.poll(conn).catch(() => undefined), POLL_MS);
    const pump = async () => {
      if (generation !== this.generation || !conn.isOpen) return;
      const began = Date.now();
      try {
        const r = await conn.transact(PtpOp.getLiveViewImageEx, [], { dataIn: true, timeoutMs: 4000 });
        if (r.responseCode === PtpResponse.ok) {
          this.onLiveObject(r.data);
          if (this.cadence.frameDelivered(Date.now())) await this.pollEvents(conn);
        }
      } catch {
        // A missed frame is retried on the next tick; a closed link ends the pump via onClose.
      }
      if (generation !== this.generation) return;
      this.liveTimer = setTimeout(pump, Math.max(0, LIVE_FRAME_MS - (Date.now() - began)));
    };
    void pump();
  }

  /** The header's roll and look-up tilt feed the world level, which smooths them and shows the bubble near plumb. */
  private levelFrom(l: { roll: number; pitch: number; hasPitch: boolean }, prev: CameraState['level']): CameraState['level'] {
    const now = Date.now() / 1000;
    this.levelReading.ingestAngles(l.roll, l.hasPitch ? l.pitch : 0, now);
    return levelSlice(this.levelReading.mode(now, false), prev);
  }

  private onLiveObject(obj: Uint8Array) {
    const range = liveViewJpegRange(obj);
    if (!range) return;
    const jpeg = obj.subarray(range.start, range.end);
    let rotation = 0;
    try {
      const h = parseLiveViewHeader(obj);
      rotation = rotationDisplayDegrees(h.rotation);
      this.nikonBody?.onHeader(h);
      this.set((s) => ({
        ...s,
        recording: {
          ...s.recording,
          recording: h.isRecording ?? s.recording.recording,
          timecode: h.timecode?.on ? formatTimecode(h.timecode) : s.recording.timecode,
          elapsedSec: (h.isRecording ?? s.recording.recording) && this.recordStartedAt ? Math.floor((Date.now() - this.recordStartedAt) / 1000) : s.recording.elapsedSec,
        },
        level: h.level ? this.levelFrom(h.level, s.level) : s.level,
        audio: h.sound
          ? {
              ...s.audio,
              left: { rmsDb: soundSegmentDb(h.sound.currentLeft, SOUND_FLOOR_DB), peakDb: soundSegmentDb(h.sound.peakLeft, SOUND_FLOOR_DB) },
              right: { rmsDb: soundSegmentDb(h.sound.currentRight, SOUND_FLOOR_DB), peakDb: soundSegmentDb(h.sound.peakRight, SOUND_FLOOR_DB) },
            }
          : s.audio,
      }));
    } catch {
      // An unreadable header still shows the picture.
    }
    publishJpegFrame(this.sessionId, { uri: `data:image/jpeg;base64,${base64(jpeg)}`, rotation, at: Date.now() });
    this.frameCount++;
    this.frameBytes += jpeg.length;
    const now = Date.now();
    if (now - this.statsAt >= 1000) {
      const secs = (now - this.statsAt) / 1000;
      const fps = this.frameCount / secs;
      const kbps = (this.frameBytes * 8) / 1000 / secs;
      this.frameCount = 0;
      this.frameBytes = 0;
      this.statsAt = now;
      this.set((s) => ({ ...s, connection: { ...s.connection, videoFps: Math.round(fps), videoKbps: Math.round(kbps), lastFrameAgeMs: 0 } }));
    }
  }

  private async poll(conn: PtpIpConnection) {
    const values = new Map<number, number | null>();
    for (const p of POLLED) values.set(p, await this.read(conn, p).catch(() => null));
    const mode = await this.read(conn, NikonProp.movieShutterMode).catch(() => null);
    if (mode != null) this.shutterMode = shutterModeOf(mode);
    if (this.video.kind === 'none') await this.pollEvents(conn);
    const v = (p: number) => values.get(p) ?? null;
    const isoAuto = v(NikonProp.movieISOAutoControl);
    if (isoAuto != null) this.isoAuto = isoAuto !== 0;
    const wbLabel = v(NikonProp.movieWhiteBalance) != null ? whiteBalanceModeLabel(v(NikonProp.movieWhiteBalance)!) : null;
    const focus = v(NikonProp.movieFocusMode) != null ? movieFocusModeLabel(v(NikonProp.movieFocusMode)!) : null;
    if (focus) this.focusLabel = focus;
    this.set((s) => ({
      ...s,
      exposure: {
        ...s.exposure,
        iso: v(NikonProp.movieExposureIndex) ?? s.exposure.iso,
        isoAuto: isoAuto != null ? isoAuto !== 0 : s.exposure.isoAuto,
        shutterDenom: v(NikonProp.movieShutterSpeed) != null ? shutterDenom(v(NikonProp.movieShutterSpeed)!) : s.exposure.shutterDenom,
        shutterAuto: false,
        aperture: v(NikonProp.movieFNumber) != null ? fNumber(v(NikonProp.movieFNumber)!) : s.exposure.aperture,
        apertureOptions: NIKON_APERTURES,
      },
      whiteBalance: {
        ...s.whiteBalance,
        preset: wbLabel ? uiPresetForWbLabel(wbLabel) : s.whiteBalance.preset,
        kelvin: v(NikonProp.movieWBColorTemp) ?? s.whiteBalance.kelvin,
      },
      focus: { ...s.focus, mode: focus ? focusModeOf(focus) : s.focus.mode },
      power: v(NikonProp.batteryLevel) != null ? { ...s.power, batteryPercent: batteryPercent(v(NikonProp.batteryLevel)!) } : s.power,
    }));
    if (this.nikonBody && !this.nikonBody.isDriving()) await this.nikonBody.poll().catch(() => undefined);
  }

  /** GetEvent between frames at the paced stride (Android and iOS alike), or from the poll before live view. */
  private async pollEvents(conn: PtpIpConnection) {
    if (!this.policy.supports(PtpOp.getEvent)) return;
    const began = Date.now();
    const ev = await conn.transact(PtpOp.getEvent, [], { dataIn: true }).catch(() => null);
    this.cadence.pollCompleted(Date.now() - began);
    if (ev?.responseCode === PtpResponse.ok) parseNikonEventList(ev.data).forEach((e) => this.onPtpEvent(e));
  }

  private onPtpEvent(e: PtpEvent) {
    const rec = eventRecordState(e);
    if (rec == null) return;
    if (e.code === PtpEventCode.movieRecordInterrupted && this.state.recording.recording) this.notice(recordInterruptionNotice(recordInterruption(e.parameters[0])), 'error');
    const was = this.state.recording.recording;
    if (rec === 'recording' && !was) this.recordStartedAt = Date.now();
    this.set((s) => ({ ...s, recording: { ...s.recording, recording: rec === 'recording', elapsedSec: rec === 'recording' ? s.recording.elapsedSec : 0 } }));
    if (rec === 'recording' && !was) this.emit({ type: 'recording-started' });
    if (rec === 'standby' && was) this.emit({ type: 'recording-stopped' });
  }

  private stopLive() {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.liveTimer = null;
    this.pollTimer = null;
    this.video = { kind: 'none' };
    clearJpegFrames(this.sessionId);
  }

  private teardown() {
    this.stopLive();
    this.nikonBody?.dispose();
    this.nikonBody = null;
    this.sessionOpened = false;
    this.cadence = new EventPollCadence(LIVE_FRAME_MS);
    this.set((s) => (s.body ? { ...s, body: undefined } : s));
    this.levelReading = new LevelReading();
    this.conn?.close();
    this.conn = null;
  }

  async disconnect(): Promise<void> {
    this.generation++;
    const conn = this.conn;
    this.stopLive();
    if (conn?.isOpen) {
      await conn.transact(PtpOp.endLiveView, [], { timeoutMs: 1500 }).catch(() => undefined);
      await conn.transact(PtpOp.closeSession, [], { timeoutMs: 1500 }).catch(() => undefined);
    }
    this.teardown();
    this.set((s) => ({ ...s, connection: { ...s.connection, phase: 'idle', detail: undefined, error: undefined } }));
  }

  async retry(): Promise<void> {
    if (this.lastTarget) await this.connect(this.lastTarget);
  }

  private requireConn(): PtpIpConnection {
    if (!this.conn?.isOpen) throw new Error('The camera is not connected');
    return this.conn;
  }

  private async writeAll(writes: NikonPropertyWrite[], what: string) {
    const conn = this.requireConn();
    for (const w of writes) {
      const code = await this.write(conn, w);
      if (code !== PtpResponse.ok) {
        this.notice(`The camera refused ${what} (${responseName(code)})`, 'warning');
        return false;
      }
    }
    await this.poll(conn).catch(() => undefined);
    return true;
  }

  private unsupported = async () => {
    this.notice(UNSUPPORTED, 'info');
  };

  readonly control: CameraController = {
    startRecording: async () => {
      const conn = this.requireConn();
      await this.nikonBody?.exitPunchBeforeRecording();
      const r = await conn.transact(PtpOp.startMovieRecInCard);
      if (r.responseCode !== PtpResponse.ok) {
        const why = this.nikonBody ? await this.nikonBody.startRefusalNotice(r.responseCode).catch(() => null) : null;
        return this.notice(why ?? `Recording did not start (${responseName(r.responseCode)})`, 'warning');
      }
      this.recordStartedAt = Date.now();
      this.set((s) => ({ ...s, recording: { ...s.recording, recording: true, elapsedSec: 0 } }));
      this.emit({ type: 'recording-started' });
    },
    stopRecording: async () => {
      const r = await this.requireConn().transact(PtpOp.endMovieRec);
      if (r.responseCode !== PtpResponse.ok) return this.notice(`Recording did not stop (${responseName(r.responseCode)})`, 'warning');
      this.set((s) => ({ ...s, recording: { ...s.recording, recording: false, elapsedSec: 0 } }));
      this.emit({ type: 'recording-stopped' });
    },
    capturePhoto: this.unsupported,
    setShootingMode: this.unsupported,
    setExposureMode: async () => undefined,
    setIso: async (iso) => {
      if (iso === 'auto') await this.writeAll([isoAutoWrite(true)], 'auto ISO');
      else await this.writeAll(isoWrites(iso, this.isoAuto), `ISO ${iso}`);
    },
    setIsoLimit: this.unsupported,
    setShutter: async (denom) => {
      if (denom === 'auto') return this.notice('Shutter stays manual in movie mode', 'info');
      const w = shutterWrite({ denom }, this.shutterMode);
      if (!w) return this.notice('The camera is set to shutter angle: change it on the camera', 'warning');
      await this.writeAll([w], `shutter 1/${denom}`);
    },
    setEv: async (ev) => {
      const w = this.nikonBody?.evWrite(ev);
      if (!w) return this.notice('Exposure compensation is out of the camera’s range', 'info');
      await this.writeAll([w], `EV ${ev > 0 ? '+' : ''}${ev}`);
    },
    setAperture: async (f) => {
      await this.writeAll([apertureWrite(f)], `f/${f}`);
    },
    setWhiteBalance: async (change: WhiteBalanceChange) => {
      if (change.kelvin != null) {
        await this.writeAll(kelvinWrites(change.kelvin), `${change.kelvin} K`);
        return;
      }
      const label = change.preset ? wbLabelForUiPreset(change.preset) : null;
      const w = label ? whiteBalanceModeWrite(label) : null;
      if (w) await this.writeAll([w], 'white balance');
    },
    setFormat: this.unsupported,
    setFocusMode: async (mode: FocusMode) => {
      const w = focusModeWrite(mode === 'afs' ? 'AF-S' : mode === 'afc' ? 'AF-C' : 'MF');
      if (w) await this.writeAll([w], 'focus mode');
    },
    focusAt: async (point) => {
      if (!this.nikonBody) return this.unsupported();
      const r = await this.nikonBody.focusAt(point);
      if (r !== 'refused') this.set((s) => ({ ...s, focus: { ...s.focus, x: point.x, y: point.y, hasPoint: true } }));
    },
    setManualFocus: this.unsupported,
    setZoom: async () => undefined,
    /** Power zoom lenses only (OpenCine 0791da4e): PowerZoomDrive by direction and speed. */
    zoomBy: (delta) => {
      const conn = this.conn;
      if (!conn?.isOpen || !this.nikonBody?.powerZoom() || !this.policy.supports(PtpOp.powerZoomDrive)) return;
      const params = powerZoomParams(delta === 0 ? null : delta > 0 ? 'tele' : 'wide', Math.min(5, Math.max(1, Math.round(Math.abs(delta) * 5))));
      void conn.transact(PtpOp.powerZoomDrive, params).catch(() => undefined);
    },
    startTracking: this.unsupported,
    stopTracking: async () => undefined,
    setAudio: this.unsupported,
    /** The Multiview jam: Rec Run / Free Run, then the origin (OpenCine 0c0308d1). */
    setTimecode: async ({ mode, origin }) => {
      if (!this.nikonBody) return this.unsupported();
      const pad = (n: number) => String(n).padStart(2, '0');
      const origin_ = `${pad(origin.hours)}:${pad(origin.minutes)}:${pad(origin.seconds)}:${pad(origin.frames)}`;
      const done = await this.nikonBody.jamTimecode(mode === 'freeRun' ? 'Free Run' : 'Rec Run', origin_);
      if (!done) throw new Error('The camera refused the timecode.');
    },
  };

  /** The body's own settings and runs while a Nikon is connected (wave 2 port). */
  get body(): BodySettingsController | undefined {
    const b = this.nikonBody;
    if (!b) return undefined;
    return {
      set: (id, value) => b.set(id, value),
      focusPull: b.pullController,
      focusStack: b.stackController,
      interval: b.intervalController,
      capabilityScan: async () => {
        const conn = this.requireConn();
        const report = await runCapabilityScan((op, params) => conn.transact(op, params, { dataIn: true }), { recording: this.state.recording.recording });
        return renderCapabilityScan(report);
      },
    };
  }

  readonly gimbal: GimbalController = {
    drive: () => undefined,
    recenter: async () => undefined,
    flip: async () => undefined,
    setMode: async () => undefined,
    setSpeed: async () => undefined,
    setLockedAllAxes: () => undefined,
    captureWaypoint: async (): Promise<MotionWaypoint> => {
      throw new Error(UNSUPPORTED);
    },
    clearWaypoint: () => undefined,
    configureProgram: () => undefined,
    runProgram: async () => undefined,
    stopProgram: () => undefined,
    level: async () => undefined,
  };

  readonly media: CameraMediaService = {
    list: async () => [],
    setFavorite: async () => undefined,
    delete: async () => {
      throw new Error(UNSUPPORTED);
    },
    download: async () => {
      throw new Error(UNSUPPORTED);
    },
    resumeLive: async () => undefined,
  };
}

function focusModeOf(label: string): FocusMode {
  return label === 'AF-S' ? 'afs' : label === 'MF' ? 'mf' : 'afc';
}

/** The cause first, then what to do (OpenCine 515ae5c4, d0e5070e). */
function friendlyError(e: unknown, sessionOpen = false): string {
  const message = e instanceof Error ? e.message : String(e);
  const failure = classifyConnectFailure({
    message,
    sessionOpen,
    code: e instanceof PtpIpConnectionError ? e.code : undefined,
    initReason: e instanceof PtpIpConnectionError ? e.initReason : undefined,
  });
  if (failure === 'other' || failure === 'refused') return message;
  return `${connectFailureHeadline(failure)}. ${connectFailureHint(failure)}`;
}
