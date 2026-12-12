import { MotionLoops } from '@/core/gimbal/loop';
import { WorldLevelTargets } from '@/core/gimbal/worldLevel';
import { timecodeRate } from '@/core/multicam/timecodeJam';
import { initialCameraState, modelDisplayName } from '../defaults';
import type {
  CameraController,
  CameraLivestreamController,
  CameraMediaItem,
  CameraMediaService,
  CameraSession,
  ConnectOptions,
  GimbalController,
  SessionEvent,
  Unsubscribe,
  VideoSource,
} from '../session';
import type {
  CameraModelId,
  CameraState,
  ConnectionPhase,
  DiscoveredCamera,
  MotionWaypoint,
  SavedCamera,
} from '../types';
import { demoLookFor, demoMediaItems, studioSvg, svgDataUrl } from './demoMedia';
import { attachDemoNikonBody } from '../nikon/demoBody';

type Listener<T> = (value: T) => void;
type DemoVideoScene = Extract<VideoSource, { kind: 'demo' }>['scene'];

const CONNECT_STEPS: { phase: ConnectionPhase; detail: string; ms: number }[] = [
  { phase: 'bluetooth', detail: 'Finding the camera over Bluetooth', ms: 500 },
  { phase: 'authorizing', detail: 'Waiting for the camera to allow this phone', ms: 500 },
  { phase: 'wifi-handoff', detail: 'Camera is sharing its Wi-Fi', ms: 400 },
  { phase: 'joining-wifi', detail: 'Joining camera Wi-Fi', ms: 600 },
  { phase: 'datalink', detail: 'Opening the camera link', ms: 400 },
  { phase: 'live-start', detail: 'Starting live view', ms: 400 },
];

const DEMO_CAMERAS: DiscoveredCamera[] = [
  { id: 'demo-pocket-4-pro', name: 'Pocket 4 Pro', model: 'osmo-pocket-4-pro', rssi: -48, pairable: true, saved: false },
  { id: 'demo-pocket-3', name: 'Pocket 3', model: 'osmo-pocket-3', rssi: -61, pairable: true, saved: false },
  { id: 'demo-nano', name: 'Nano', model: 'osmo-nano', rssi: -72, pairable: false, saved: false },
  // Simulated non-DJI bodies (docs/camera-integrations.md): their capability tables hide what they lack.
  { id: 'demo-nikon-zr', name: 'ZR', model: 'nikon-zr', rssi: -55, pairable: true, saved: false },
  { id: 'demo-luna-ultra', name: 'Luna Ultra', model: 'insta360-luna-ultra', rssi: -66, pairable: true, saved: false },
];

/** Identity details a simulated body reports, by maker. */
function demoIdentityExtras(model: CameraModelId, id: string): { firmware: string; serial: string; ssid: string; vendor?: 'nikon' | 'insta360' } {
  const tail = id.slice(-4).toUpperCase();
  if (model.startsWith('nikon-')) return { firmware: '1.10', serial: 'DEMO3000001', ssid: `ZR_${tail}`, vendor: 'nikon' };
  if (model.startsWith('insta360-')) return { firmware: '1.1.15', serial: 'DEMOLUNA001', ssid: `Luna Ultra ${tail}`, vendor: 'insta360' };
  return { firmware: '01.04.02.30', serial: 'DEMO0000001', ssid: `OsmoPocket-${tail}` };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The demo's world level: the gimbal's tilt with a little hand wobble; near plumb the bubble. */
function demoLevel(pitch: number, t: number): CameraState['level'] {
  const roll = Math.sin(t * 0.3) * 1.4;
  const tilt = pitch + Math.sin(t * 0.25) * 0.4;
  if (Math.abs(tilt) >= 65) return { roll, pitch: tilt, available: true, bubble: { x: roll, y: 90 - Math.abs(tilt) } };
  return { roll, pitch: tilt, available: true, bubble: null };
}
const nearest = (options: number[], value: number) =>
  options.reduce((best, o) => (Math.abs(o - value) < Math.abs(best - value) ? o : best), options[0]);

/**
 * A believable offline camera. Every control mutates state the way the real camera reports
 * back, with small delays, so the whole UI can be exercised on web without hardware.
 */
export class DemoCameraSession implements CameraSession {
  readonly kind = 'demo' as const;
  video: VideoSource = { kind: 'none' };
  private state: CameraState;
  private listeners = new Set<Listener<CameraState>>();
  private eventListeners = new Set<Listener<SessionEvent>>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private driveVector = { x: 0, y: 0 };
  private zoomRate = 0;
  private motionToken = 0;
  private mediaItems: CameraMediaItem[] = demoMediaItems();
  private lastTarget: DiscoveredCamera | SavedCamera | null = null;
  /** When the current take began: a DJI file is named (and dated) after its start. */
  private recordStartedAt = 0;
  private t = 0;
  /**
   * A simulated timecode jam: the origin in frames at `rate`, when it was written, and (Rec Run)
   * the frames counted in earlier takes. Null until a jam writes one.
   */
  private jam: { mode: 'recRun' | 'freeRun'; originFrames: number; rate: number; at: number; counted: number; takeAt: number | null } | null = null;

  /** The running timecode the jam left, or null without one. */
  private jamTimecode(now = Date.now()): string | null {
    const j = this.jam;
    if (!j) return null;
    const running = j.mode === 'freeRun' ? now - j.at : j.counted + (j.takeAt != null ? now - j.takeAt : 0);
    const frames = j.originFrames + Math.floor((running / 1000) * j.rate);
    const day = 86_400 * j.rate;
    const f = ((frames % day) + day) % day;
    const whole = Math.floor(f / j.rate);
    return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60, f % j.rate].map((n) => String(n).padStart(2, '0')).join(':');
  }

  /** The test scene this camera shows once live (additive; Multiview gives each demo camera its own). */
  private readonly scene: DemoVideoScene;

  constructor(model: CameraModelId = 'osmo-pocket-4-pro', options: { scene?: DemoVideoScene } = {}) {
    this.state = initialCameraState(model);
    this.scene = options.scene ?? 'studio';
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

  private set(mutator: (draft: CameraState) => CameraState) {
    this.state = mutator(this.state);
    this.listeners.forEach((l) => l(this.state));
  }

  private emit(event: SessionEvent) {
    this.eventListeners.forEach((l) => l(event));
  }

  private notice(message: string, tone: 'info' | 'warning' | 'error' | 'success' = 'info') {
    this.emit({ type: 'notice', notice: { id: `${Date.now()}-${Math.random()}`, message, tone } });
  }

  startScan(onFound: (cameras: DiscoveredCamera[]) => void): Unsubscribe {
    const found: DiscoveredCamera[] = [];
    const timers = DEMO_CAMERAS.map((cam, i) =>
      setTimeout(() => {
        found.push(cam);
        onFound([...found]);
      }, 400 + i * 700),
    );
    return () => timers.forEach(clearTimeout);
  }

  async connect(target: DiscoveredCamera | SavedCamera, _options?: ConnectOptions): Promise<void> {
    this.lastTarget = target;
    const fresh = initialCameraState(target.model);
    this.set(() => ({
      ...fresh,
      identity: { id: target.id, name: target.name, model: target.model, ...demoIdentityExtras(target.model, target.id) },
      connection: { ...fresh.connection, phase: 'scanning', detail: 'Looking for the camera', transport: 'demo' },
    }));
    for (const step of CONNECT_STEPS) {
      await new Promise((r) => setTimeout(r, step.ms));
      this.set((s) => ({ ...s, connection: { ...s.connection, phase: step.phase, detail: step.detail } }));
    }
    this.video = { kind: 'demo', scene: this.scene };
    this.set((s) => ({
      ...s,
      connection: {
        ...s.connection,
        phase: 'live',
        detail: undefined,
        signalBars: 4,
        videoFps: 30,
        videoKbps: 9800,
        streamWidth: 1280,
        streamHeight: 720,
        streamCodec: 'hevc',
      },
      exposure: { ...s.exposure, iso: 200, shutterDenom: 60, meteredEv: 0.2, ...(s.identity?.vendor === 'nikon' ? { aperture: 4 } : {}) },
      whiteBalance: { ...s.whiteBalance, kelvin: 5600 },
      recording: { ...s.recording, remainingSec: 3 * 3600 + 12 * 60 },
      power: { ...s.power, batteryPercent: 78, storageFreeMb: 61_200, storageTotalMb: 122_000, sdPresent: true },
    }));
    this.startSimulation();
    if (this.state.identity?.vendor === 'nikon') this.nikonBody = attachDemoNikonBody(this, (m) => this.set(m), (m, tone) => this.notice(m, tone));
  }

  async disconnect(): Promise<void> {
    this.stopSimulation();
    this.video = { kind: 'none' };
    this.set((s) => ({ ...s, connection: { ...s.connection, phase: 'disconnected', signalBars: 0, videoFps: 0 } }));
  }

  async retry(): Promise<void> {
    if (this.lastTarget) await this.connect(this.lastTarget);
  }

  private startSimulation() {
    this.stopSimulation();
    const tickMs = 50;
    this.timers.push(
      setInterval(() => {
        this.t += tickMs / 1000;
        const t = this.t;
        const speedScale = { slow: 30, normal: 60, fast: 120 }[this.state.gimbal.speed];
        this.set((s) => {
          const g = s.gimbal;
          const locked = g.lockedAllAxes;
          const yaw = locked ? g.yaw : clamp(g.yaw + this.driveVector.x * speedScale * (tickMs / 1000), -230, 230);
          const pitch = locked ? g.pitch : clamp(g.pitch + this.driveVector.y * speedScale * (tickMs / 1000), -90, 60);
          const zoomFactor = clamp(s.zoom.factor * Math.pow(1.8, this.zoomRate * (tickMs / 1000)), s.zoom.min, s.zoom.max);
          const talk = 0.5 + 0.5 * Math.sin(t * 2.1) * Math.sin(t * 0.7);
          const l = -38 + talk * 26 + Math.random() * 4;
          const r = l - 1.5 + Math.random() * 3;
          const jammed = this.jamTimecode();
          return {
            ...s,
            ...(jammed && jammed !== s.recording.timecode ? { recording: { ...s.recording, timecode: jammed } } : {}),
            gimbal: { ...g, yaw, pitch, roll: Math.sin(t * 0.4) * 0.6 },
            zoom: { ...s.zoom, factor: zoomFactor },
            level: demoLevel(pitch, t),
            audio: {
              ...s.audio,
              left: { rmsDb: l, peakDb: Math.min(0, l + 6) },
              right: { rmsDb: r, peakDb: Math.min(0, r + 6) },
            },
            connection: {
              ...s.connection,
              videoFps: 29 + Math.round(Math.random()),
              videoKbps: 9400 + Math.round(Math.random() * 900),
              lastFrameAgeMs: 20 + Math.random() * 15,
            },
          };
        });
      }, tickMs),
    );
    this.timers.push(
      setInterval(() => {
        this.set((s) => {
          if (!s.recording.recording) return s;
          const elapsed = s.recording.elapsedSec + 1;
          return {
            ...s,
            recording: { ...s.recording, elapsedSec: elapsed, remainingSec: Math.max(0, s.recording.remainingSec - 1), timecode: this.jamTimecode() ?? tc(elapsed) },
            power: { ...s.power, storageFreeMb: Math.max(0, s.power.storageFreeMb - 12) },
          };
        });
      }, 1000),
    );
  }

  private stopSimulation() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    this.nikonBody?.stop();
    this.nikonBody = null;
  }

  /** The demo ZR's body settings (movie AF, timecode, Picture Control, cards, focus pull), simulated. */
  private nikonBody: ReturnType<typeof attachDemoNikonBody> | null = null;
  get body() {
    return this.nikonBody?.controller;
  }

  private delay = (ms = 120) => new Promise((r) => setTimeout(r, ms));

  readonly control: CameraController = {
    startRecording: async (options) => {
      if (options?.countdown) {
        for (let n = 3; n > 0; n--) {
          this.set((s) => ({ ...s, recording: { ...s.recording, countdown: n } }));
          await this.delay(1000);
        }
      }
      await this.delay();
      this.recordStartedAt = Date.now();
      if (this.jam) this.jam.takeAt = this.recordStartedAt;
      this.set((s) => ({ ...s, recording: { ...s.recording, countdown: null, recording: true, elapsedSec: 0, timecode: this.jamTimecode() ?? tc(0) } }));
      this.emit({ type: 'recording-started' });
    },
    stopRecording: async () => {
      await this.delay();
      const elapsed = this.state.recording.elapsedSec;
      if (this.jam?.takeAt != null) {
        this.jam.counted += Date.now() - this.jam.takeAt;
        this.jam.takeAt = null;
      }
      this.set((s) => ({ ...s, recording: { ...s.recording, recording: false } }));
      const id = `demo-clip-${Date.now()}`;
      const look = demoLookFor({ id, kind: 'video' });
      this.mediaItems.unshift({
        id,
        kind: 'video',
        fileName: `DJI_${String(this.mediaItems.length + 1).padStart(4, '0')}.MP4`,
        createdAt: this.recordStartedAt || Date.now(),
        thumbnailUrl: svgDataUrl(studioSvg((look.pan + 1) * 37 + elapsed / 2, look)),
        durationSec: elapsed,
        sizeBytes: elapsed * 1_250_000,
        width: 3840,
        height: 2160,
        fps: this.state.format.fps,
        colorMode: this.state.format.colorMode,
        favorite: false,
      });
      this.emit({ type: 'recording-stopped' });
    },
    capturePhoto: async () => {
      this.set((s) => ({ ...s, recording: { ...s.recording, capturingStill: true } }));
      await this.delay(300);
      this.set((s) => ({ ...s, recording: { ...s.recording, capturingStill: false } }));
      this.emit({ type: 'photo-captured' });
    },
    setShootingMode: async (mode) => {
      await this.delay();
      this.set((s) => ({ ...s, format: { ...s.format, shootingMode: mode } }));
    },
    setExposureMode: async (mode) => {
      await this.delay();
      this.set((s) => ({
        ...s,
        exposure: { ...s.exposure, mode, isoAuto: mode === 'auto', shutterAuto: mode === 'auto' },
      }));
    },
    setIso: async (iso) => {
      await this.delay();
      this.set((s) => ({
        ...s,
        exposure:
          iso === 'auto'
            ? { ...s.exposure, isoAuto: true }
            : { ...s.exposure, isoAuto: false, mode: 'manual', iso: nearest(s.exposure.isoOptions, iso) },
      }));
    },
    setIsoLimit: async (iso) => {
      await this.delay();
      this.set((s) => ({ ...s, exposure: { ...s.exposure, isoLimit: iso } }));
    },
    setShutter: async (denom) => {
      await this.delay();
      this.set((s) => ({
        ...s,
        exposure:
          denom === 'auto'
            ? { ...s.exposure, shutterAuto: true }
            : { ...s.exposure, shutterAuto: false, mode: 'manual', shutterDenom: denom },
      }));
    },
    setEv: async (ev) => {
      await this.delay();
      this.set((s) => ({ ...s, exposure: { ...s.exposure, ev: nearest(s.exposure.evOptions, ev) } }));
    },
    setAperture: async (fNumber) => {
      await this.delay();
      this.set((s) => ({ ...s, exposure: { ...s.exposure, aperture: fNumber } }));
    },
    setWhiteBalance: async (change) => {
      await this.delay();
      this.set((s) => {
        const wb = { ...s.whiteBalance, ...change };
        if (change.kelvin !== undefined) wb.preset = 'custom';
        const presetKelvin: Record<string, number> = { daylight: 5600, cloudy: 6500, incandescent: 3200, fluorescent: 4000 };
        if (change.preset && presetKelvin[change.preset]) wb.kelvin = presetKelvin[change.preset];
        return { ...s, whiteBalance: wb };
      });
    },
    setFormat: async (change) => {
      await this.delay(250);
      this.set((s) => ({ ...s, format: { ...s.format, ...change } }));
      this.notice('Format changed');
    },
    setFocusMode: async (mode) => {
      await this.delay();
      this.set((s) => ({ ...s, focus: { ...s.focus, mode } }));
    },
    focusAt: async (point) => {
      await this.delay();
      this.set((s) => ({ ...s, focus: { ...s.focus, ...point, hasPoint: true } }));
    },
    setManualFocus: async (position) => {
      this.set((s) => ({ ...s, focus: { ...s.focus, mode: 'mf', manualPosition: clamp(position, 0, 1) } }));
    },
    setZoom: async (factor) => {
      this.set((s) => ({ ...s, zoom: { ...s.zoom, factor: clamp(factor, s.zoom.min, s.zoom.max) } }));
    },
    zoomBy: (rate) => {
      this.zoomRate = clamp(rate, -1, 1);
    },
    startTracking: async (target) => {
      const box = 'width' in target ? target : { x: target.x - 0.08, y: target.y - 0.12, width: 0.16, height: 0.24 };
      this.set((s) => ({ ...s, tracking: { ...s.tracking, status: 'searching', box } }));
      await this.delay(500);
      this.set((s) => ({ ...s, tracking: { ...s.tracking, status: 'tracking', label: 'Person' } }));
    },
    stopTracking: async () => {
      this.set((s) => ({ ...s, tracking: { ...s.tracking, status: 'idle', box: undefined, label: undefined } }));
    },
    setAudio: async (change) => {
      await this.delay();
      this.set((s) => ({ ...s, audio: { ...s.audio, ...change } }));
    },
    // Simulated timecode jam: each write lands after a short, uneven delay (as a real write would),
    // so the cameras' counts start a frame or two apart. A camera refuses it during a take.
    setTimecode: async ({ mode, origin }) => {
      if (this.state.recording.recording) throw new Error('The camera refuses timecode during a take.');
      await this.delay(30 + Math.round(Math.random() * 60));
      const rate = timecodeRate(this.state.format.fps) ?? 30;
      const originFrames = (origin.hours * 3600 + origin.minutes * 60 + origin.seconds) * rate + Math.min(origin.frames, rate - 1);
      this.jam = { mode, originFrames, rate, at: Date.now(), counted: 0, takeAt: null };
      const label = this.jamTimecode();
      this.set((s) => ({ ...s, recording: { ...s.recording, timecode: label ?? s.recording.timecode } }));
    },
  };

  readonly gimbal: GimbalController = {
    drive: (x, y) => {
      this.driveVector = { x: clamp(x, -1, 1), y: clamp(y, -1, 1) };
    },
    recenter: async () => {
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, recentering: true } }));
      await this.delay(600);
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, recentering: false, yaw: 0, pitch: 0 } }));
    },
    flip: async (face) => {
      await this.delay(400);
      this.set((s) => ({
        ...s,
        gimbal: { ...s.gimbal, face: face ?? (s.gimbal.face === 'front' ? 'selfie' : 'front'), yaw: 0 },
      }));
    },
    setMode: async (mode) => {
      await this.delay();
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, mode } }));
      this.notice(`Gimbal ${mode.replace('-', ' ')}`);
    },
    setSpeed: async (speed) => {
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, speed } }));
    },
    setLockedAllAxes: (locked) => {
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, lockedAllAxes: locked } }));
    },
    captureWaypoint: async (slot) => {
      const wp: MotionWaypoint = { yaw: this.state.gimbal.yaw, pitch: this.state.gimbal.pitch, zoom: this.state.zoom.factor };
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, program: { ...s.gimbal.program, [slot]: wp } } }));
      return wp;
    },
    clearWaypoint: (slot) => {
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, program: { ...s.gimbal.program, [slot]: undefined } } }));
    },
    configureProgram: (options) => {
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, program: { ...s.gimbal.program, ...options } } }));
    },
    runProgram: async () => {
      const p = this.state.gimbal.program;
      if (!p.a || !p.b) {
        this.notice('Set A and B first', 'warning');
        return;
      }
      // Loops and the zoom track follow `src/core/gimbal/loop.ts`: ping-pong reverses at once,
      // repeat goes back to A through the preparation; the zoom follows the saved amounts.
      const loop = MotionLoops.normalized(p.loop);
      const zoomTrack = p.zoomTrack !== false;
      const token = ++this.motionToken;
      const alive = () => token === this.motionToken;
      const program = (patch: Partial<CameraState['gimbal']['program']>) =>
        this.set((s) => ({ ...s, gimbal: { ...s.gimbal, program: { ...s.gimbal.program, ...patch } } }));
      const forward = [p.a, p.b, ...(p.c ? [p.c] : [])];
      const seconds = p.c ? p.legSeconds : [p.legSeconds[0]];
      for (let pass = 0; ; pass++) {
        const reverse = MotionLoops.isReverse(loop, pass);
        const pts = reverse ? [...forward].reverse() : forward;
        const legs = reverse ? [...seconds].reverse() : seconds;
        if (MotionLoops.needsPreparation(loop, pass)) {
          program({ status: 'preparing', progress: 0, pass: pass + 1 });
          await this.delay(500);
          if (!alive()) return;
          const a = pts[0];
          this.set((s) => ({
            ...s,
            gimbal: { ...s.gimbal, yaw: a.yaw, pitch: a.pitch },
            zoom: zoomTrack && a.zoom != null ? { ...s.zoom, factor: clamp(a.zoom, s.zoom.min, s.zoom.max) } : s.zoom,
          }));
        }
        program({ status: 'running', progress: 0, pass: pass + 1 });
        const total = legs.reduce((x, y) => x + y, 0);
        const start = Date.now();
        const finished = await new Promise<boolean>((resolve) => {
          const id = setInterval(() => {
            if (!alive()) {
              clearInterval(id);
              resolve(false);
              return;
            }
            const elapsed = (Date.now() - start) / 1000;
            const progress = clamp(elapsed / total, 0, 1);
            const legIndex = legs.length === 1 || elapsed < legs[0] ? 0 : 1;
            const legT = legIndex === 0 ? clamp(elapsed / legs[0], 0, 1) : clamp((elapsed - legs[0]) / legs[1], 0, 1);
            const from = pts[legIndex];
            const to = pts[legIndex + 1];
            const zoom = zoomTrack && from.zoom != null && to.zoom != null ? from.zoom + (to.zoom - from.zoom) * legT : null;
            this.set((s) => ({
              ...s,
              gimbal: {
                ...s.gimbal,
                yaw: from.yaw + (to.yaw - from.yaw) * legT,
                pitch: from.pitch + (to.pitch - from.pitch) * legT,
                program: { ...s.gimbal.program, progress },
              },
              zoom: zoom != null ? { ...s.zoom, factor: clamp(zoom, s.zoom.min, s.zoom.max) } : s.zoom,
            }));
            if (progress >= 1) {
              clearInterval(id);
              resolve(true);
            }
          }, 50);
        });
        if (!finished || !alive()) return;
        if (!MotionLoops.continues(loop, pass + 1)) break;
      }
      program({ status: 'done', progress: 1 });
    },
    stopProgram: () => {
      this.motionToken++;
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, program: { ...s.gimbal.program, status: 'idle', progress: 0, pass: undefined } } }));
    },
    level: async () => {
      // World level: the nearest of horizon / straight down / straight up, as on a camera.
      const target = WorldLevelTargets.nearest(this.state.gimbal.pitch);
      await this.delay(300);
      this.set((s) => ({ ...s, gimbal: { ...s.gimbal, pitch: clamp(WorldLevelTargets.tiltDeg(target), -90, 60), roll: 0 } }));
      this.notice(WorldLevelTargets.successNote(target), 'success');
    },
  };

  /**
   * Optional (additive): the camera's own livestream, simulated. Pocket 3 and Pocket 4 bodies have
   * one (Nano has none); a start takes a few seconds like the Bluetooth sequence on a real body.
   */
  readonly livestream: CameraLivestreamController = {
    capability: () => {
      const model = this.state.identity?.model;
      if (this.state.connection.phase !== 'live' || !model) return null;
      if (model === 'osmo-pocket-3') return { frameRates: [25, 30], codecs: ['h264'], experimental: true };
      if (model === 'osmo-pocket-4' || model === 'osmo-pocket-4-pro') return { frameRates: [25, 30], codecs: ['hevc', 'h264'], experimental: model === 'osmo-pocket-4' };
      return null;
    },
    start: async () => {
      if (!this.livestream.capability()) throw Object.assign(new Error('camera livestream: unsupported'), { failure: 'unsupported' as const });
      await this.delay(2500);
    },
    stop: async () => {
      await this.delay(400);
    },
  };

  readonly media: CameraMediaService = {
    list: async () => {
      await this.delay(400);
      return [...this.mediaItems];
    },
    setFavorite: async (id, favorite) => {
      this.mediaItems = this.mediaItems.map((m) => (m.id === id ? { ...m, favorite } : m));
    },
    delete: async (ids) => {
      await this.delay(300);
      this.mediaItems = this.mediaItems.filter((m) => !ids.includes(m.id));
    },
    download: async (id, onProgress) => {
      const item = this.mediaItems.find((m) => m.id === id);
      const total = item?.sizeBytes ?? 1;
      for (let i = 1; i <= 10; i++) {
        await this.delay(120);
        onProgress?.({ itemId: id, bytesDone: (total * i) / 10, bytesTotal: total, rate: total / 1.2 });
      }
      return item?.previewUrl ?? '';
    },
    resumeLive: async () => {},
  };
}

function tc(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s, 0].map((n) => String(n).padStart(2, '0')).join(':');
}

export { modelDisplayName };
