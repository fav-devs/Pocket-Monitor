/**
 * The Nikon body's own settings for the app's `CameraState.body` and `CameraSession.body`: movie AF,
 * touch focus style, focus punch, Hi-Res Zoom, timecode, Picture Control, card slot, lens line,
 * recording formats, the record block, exposure program, and the focus pull / focus stack /
 * interval runs. The rules are `src/core/nikon` (ported from OpenCine cb2c8653..09ac86b4,
 * Apache-2.0); this class reads and writes them through a `NikonBodyPort`, which the live session
 * backs with PTP/IP and the demo ZR backs with a simulated body (`demoBody.ts`).
 */
import {
  cardEntries,
  cardSlotLabel,
  cardSwitchTarget,
  descriptorNumbers,
  displayPictureControl,
  effectiveProgram,
  evLadderStops,
  evRawFromStops,
  evStopsFromRaw,
  evUnavailability,
  exposureProgramShort,
  fileTypeLabel,
  FocusPullPlan,
  FocusPullRun,
  FocusRackDrive,
  FocusRackRegistry,
  FocusStackRun,
  focusModeWrite,
  hiResZoomLabel,
  hiResZoomLockedReason,
  hiResZoomWrite,
  HI_RES_ZOOM_RECORDING_REASON,
  HI_RES_ZOOM_REFUSED,
  intervalBlockedReason,
  intervalSettings,
  IntervalRun,
  isKnownFileType,
  isMovieApertureCameraOwned,
  isPlausibleScreenSize,
  isPowerZoomLens,
  isDialOwned,
  isZoomEnlarged,
  lensDiffers,
  lensLine,
  MOVIE_AF_OPTIONS,
  MOVIE_AF_PROPERTY,
  MOVIE_AF_REFUSED,
  MOVIE_APERTURE_OWNED_REASON,
  movieAfLabel,
  movieAfLockedReason,
  movieAfWrite,
  moviePictureControlLabel,
  movieRecordSlot,
  movieRecordSlotFromLabel,
  NikonProp,
  nikonRefusal,
  numberedPictureControl,
  originFromBytes,
  originOptions,
  parsePictureControlNames,
  pictureControlCode,
  pixelSizeLabel,
  PtpOp,
  PtpResponse,
  PULL_HOLDS,
  punchLabel,
  punchLadder,
  punchStepLabel,
  punchWrite,
  PUNCH_RECORDING_REASON,
  rateLabel,
  recordBlocks,
  resolutionClass,
  resolvePullRoute,
  screenSize,
  stackBlockedReason,
  stackDriveOf,
  stackOutcomeMessage,
  stackSettings,
  STACK_RETRY_PAUSE_MS,
  STACK_STEPS,
  startRefusal,
  tapNeedsAfDrive,
  TIMECODE_OPTIONS,
  TIMECODE_PROPERTY,
  TIMECODE_REFUSED,
  timecodeLabel,
  timecodeLockedReason,
  timecodeWrite,
  TOUCH_FOCUS_STYLES,
  zoomedWholePoint,
  EMPTY_LENS,
  type IntervalAction,
  type IntervalSettings,
  type LiveViewHeader,
  type LiveViewZoomWindow,
  type NikonCard,
  type NikonLensState,
  type PullAction,
  type PunchStep,
  type RackOutcome,
  type StackAction,
  type TimecodeSetting,
  type TouchFocusStyle,
} from '@/core/nikon';
import {
  isAnnouncedBlock,
  primaryRecordBlock,
  recordBlockNotice,
  refusalNotice,
  unavailabilityDetail,
  type RecordBlock,
} from '@/core/cameras/notices';
import type { BodySettingsController } from '../session';
import type { BodySetting, BodySettingsState, CameraState, PicturePoint } from '../types';

/** How the body reaches the camera: PTP/IP in the live session, a simulated ZR in the demo. */
export interface NikonBodyPort {
  /** GetDevicePropValue(Ex) bytes, or null when refused or unsupported. */
  read(property: number): Promise<Uint8Array | null>;
  /** SetDevicePropValue(Ex): the response code. */
  write(property: number, data: Uint8Array): Promise<number>;
  transact(op: number, params?: number[], opts?: { dataIn?: boolean; timeoutMs?: number }): Promise<{ responseCode: number; data: Uint8Array }>;
  /** Enumerated values from GetDevicePropDesc(Ex), or null. */
  describe(property: number): Promise<number[] | bigint[] | null>;
  supports(op: number): boolean;
}

export interface NikonBodyHost {
  state(): CameraState;
  notice(message: string, tone?: 'info' | 'warning' | 'error' | 'success'): void;
  /** The body changed: the session republishes `CameraState.body`. */
  changed(): void;
  /** The movie focus mode as the body names it ("AF-F", "MF"), or null before it is read. */
  focusModeLabel(): string | null;
}

const u8 = (b: Uint8Array | null) => (b && b.length >= 1 ? b[0] : null);
const i8 = (b: Uint8Array | null) => (b && b.length >= 1 ? (b[0] > 127 ? b[0] - 256 : b[0]) : null);
const u16 = (b: Uint8Array | null) => (b && b.length >= 2 ? b[0] | (b[1] << 8) : null);
const i16 = (b: Uint8Array | null) => {
  const v = u16(b);
  return v == null ? null : v > 0x7fff ? v - 0x10000 : v;
};
const u32 = (b: Uint8Array | null) => (b && b.length >= 4 ? (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0 : null);
const u64 = (b: Uint8Array | null) => (b && b.length >= 8 ? new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true) : null);
const le16 = (v: number) => Uint8Array.of(v & 0xff, (v >> 8) & 0xff);
const le32 = (v: number) => Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
const le64 = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};

const USER_PROGRAM: Record<number, string> = { 19: 'P', 20: 'S', 21: 'A', 22: 'M', 23: 'Auto' };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polled every second while live; the rest every fifth poll. */
const FAST = [
  NikonProp.movieAFSpeed,
  NikonProp.movieAFSpeedWhenToApply,
  NikonProp.movieAFTrackingSensitivity,
  NikonProp.recordTimeCodes,
  NikonProp.countUpMethod,
  NikonProp.dropFrame,
  NikonProp.timeCodeOrigin,
  NikonProp.liveViewZoomArea,
  NikonProp.exposureProgramMode,
  NikonProp.userMode,
  NikonProp.movieExposureBiasCompensation,
  NikonProp.exposureBiasCompensation,
  NikonProp.movieRecProhibitionCondition,
  NikonProp.liveViewSelector,
  NikonProp.focalLength,
  NikonProp.hiResZoom,
] as const;
const SLOW = [
  NikonProp.movieRecordDestination,
  NikonProp.movieActivePicCtrlItem,
  NikonProp.activePicCtrlItem,
  NikonProp.lensID,
  NikonProp.lensSort,
  NikonProp.lensFocalMin,
  NikonProp.lensFocalMax,
  NikonProp.lensApertureMin,
  NikonProp.lensApertureMax,
  NikonProp.lensTypeML,
  NikonProp.exposureEVStep,
  NikonProp.movieRecordScreenSize,
  NikonProp.movieFileType,
] as const;

export class NikonBody {
  // Readings (null = not read).
  private raw = new Map<number, Uint8Array | null>();
  private afSpace: { width: number; height: number } | null = null;
  private zoomWindow: LiveViewZoomWindow | null = null;
  private remainingMs: number | null = null;
  private touchStyle: TouchFocusStyle = 'Auto';
  private punch: PunchStep[] = [];
  private formats: bigint[] = [];
  private fileTypes: number[] = [];
  private pictureNames = new Map<number, string>();
  private pictureOptions: number[] = [];
  private cards: NikonCard[] = [];
  private lastLens: NikonLensState | null = null;
  private lastBlock: RecordBlock | null = null;
  private polls = 0;
  private cameraName: string | null = null;
  private wantsDriving: boolean | null = null;

  // Runs.
  readonly pullPlan = new FocusPullPlan();
  private pullMode: 'pull' | 'sequence' = 'sequence';
  private pull: FocusPullRun | null = null;
  private stackConfig = stackSettings();
  private stack: FocusStackRun | null = null;
  private rack = new FocusRackRegistry();
  private rackRun = 0;
  private intervalConfig: IntervalSettings = intervalSettings({ shots: 20, gap: 2 });
  private interval: IntervalRun | null = null;
  private intervalTimer: ReturnType<typeof setTimeout> | null = null;
  private pullTimer: ReturnType<typeof setInterval> | null = null;
  private alive = true;

  constructor(
    private readonly port: NikonBodyPort,
    private readonly host: NikonBodyHost,
    private readonly opts: { bulbAndTime: boolean } = { bulbAndTime: false },
  ) {}

  setCameraName(name: string | null) {
    this.cameraName = name;
  }

  dispose() {
    this.alive = false;
    this.pull?.handle({ kind: 'cancel' }, 0);
    this.stack?.cancel();
    this.interval?.stop();
    if (this.intervalTimer) clearTimeout(this.intervalTimer);
    if (this.pullTimer) clearInterval(this.pullTimer);
    this.rack.requestStopCurrent();
  }

  // ------------------------------------------------------------------------------------------
  // Reading

  /** Descriptors that do not change between polls: punch steps, formats, codecs, Picture Controls. */
  async readDescriptors() {
    const zoom = await this.port.describe(NikonProp.liveViewZoomArea).catch(() => null);
    this.punch = zoom ? punchLadder(zoom.map(Number)) : [];
    const sizes = await this.port.describe(NikonProp.movieRecordScreenSize).catch(() => null);
    this.formats = (sizes ?? []).map((v) => BigInt(v)).filter((v) => isPlausibleScreenSize(screenSize(v)));
    const types = await this.port.describe(NikonProp.movieFileType).catch(() => null);
    this.fileTypes = (types ?? []).map(Number).filter(isKnownFileType);
    const pcs = await this.port.describe(NikonProp.movieActivePicCtrlItem).catch(() => null);
    this.pictureOptions = (pcs ?? []).map(Number).filter((v) => v === 100 || pictureControlCode(moviePictureControlLabel(v)) != null);
    if (this.port.supports(PtpOp.getPicCtrlDataList)) {
      const list = await this.port.transact(PtpOp.getPicCtrlDataList, [], { dataIn: true }).catch(() => null);
      const names = list?.responseCode === PtpResponse.ok ? parsePictureControlNames(list.data) : null;
      if (names) this.pictureNames = names;
    }
    this.host.changed();
  }

  async poll() {
    const list = this.polls++ % 5 === 0 ? [...FAST, ...SLOW] : FAST;
    for (const p of list) {
      if (!this.alive) return;
      this.raw.set(p, await this.port.read(p).catch(() => null));
    }
    await this.readCards();
    this.noticeLensSwap();
    this.noticeRecordBlock();
    this.host.changed();
  }

  private async readCards() {
    if (this.polls % 5 !== 1) return;
    const ids = await this.port.transact(PtpOp.getStorageIds, [], { dataIn: true }).catch(() => null);
    if (!ids || ids.responseCode !== PtpResponse.ok || ids.data.length < 4) return;
    const dv = new DataView(ids.data.buffer, ids.data.byteOffset, ids.data.byteLength);
    const n = dv.getUint32(0, true);
    const cards: NikonCard[] = [];
    for (let i = 0; i < n && 4 + i * 4 + 4 <= ids.data.length; i++) {
      const id = dv.getUint32(4 + i * 4, true);
      if ((id & 0xffff) === 0) continue;
      const info = await this.port.transact(PtpOp.getStorageInfo, [id], { dataIn: true }).catch(() => null);
      let free: number | null = null;
      if (info?.responseCode === PtpResponse.ok && info.data.length >= 26) free = Number(new DataView(info.data.buffer, info.data.byteOffset).getBigUint64(14, true));
      cards.push({ slot: (id >>> 16) & 0xffff, freeBytes: free });
    }
    this.cards = cards;
  }

  /** The live-view header: AF space, magnifier window, remaining time, lens driving. */
  onHeader(h: LiveViewHeader) {
    if (h.focus) this.afSpace = { width: h.focus.coordinateWidth, height: h.focus.coordinateHeight };
    this.zoomWindow = h.zoomWindow;
    this.remainingMs = h.remainingRecordMs;
    if (h.focusDriving != null) this.wantsDriving = h.focusDriving;
    if (this.pull?.running) this.pull.handle({ kind: 'frame', driving: h.focusDriving }, Date.now() / 1000);
  }

  private v(p: number) {
    return this.raw.get(p) ?? null;
  }

  private lens(): NikonLensState {
    const sort = u8(this.v(NikonProp.lensSort));
    return {
      ...EMPTY_LENS,
      focalMinX100: u32(this.v(NikonProp.lensFocalMin)),
      focalMaxX100: u32(this.v(NikonProp.lensFocalMax)),
      apertureMinX100: u16(this.v(NikonProp.lensApertureMin)),
      apertureMaxX100: u16(this.v(NikonProp.lensApertureMax)),
      focalLengthX100: u32(this.v(NikonProp.focalLength)),
      lensId: u16(this.v(NikonProp.lensID)),
      cpuLensMounted: sort == null ? null : sort === 1,
    };
  }

  private noticeLensSwap() {
    const now = this.lens();
    if (now.focalMinX100 == null) return;
    if (this.lastLens && lensDiffers(this.lastLens, now)) this.host.notice(`Lens changed: ${lensLine(now) ?? 'unknown lens'}`, 'info');
    this.lastLens = now;
  }

  private blocks(): RecordBlock[] {
    const raw = u32(this.v(NikonProp.movieRecProhibitionCondition));
    return raw == null ? [] : recordBlocks(raw, this.cameraName);
  }

  private noticeRecordBlock() {
    const block = primaryRecordBlock(this.blocks().filter(isAnnouncedBlock));
    if (block && block !== this.lastBlock && !this.host.state().recording.recording) this.host.notice(recordBlockNotice(block), 'warning');
    this.lastBlock = block;
  }

  get program(): string | null {
    const raw = u16(this.v(NikonProp.exposureProgramMode));
    return raw == null ? null : exposureProgramShort(raw);
  }

  get userProgram(): string | null {
    const raw = u8(this.v(NikonProp.userMode));
    return raw == null ? null : (USER_PROGRAM[raw] ?? null);
  }

  get photo(): boolean {
    return u8(this.v(NikonProp.liveViewSelector)) === 0;
  }

  get selectorKnown(): boolean {
    return u8(this.v(NikonProp.liveViewSelector)) != null;
  }

  /** EV in stops, the ladder and the side it writes. */
  exposure(): { ev: number | null; options: number[] } {
    const photo = this.photo;
    const raw = i16(this.v(photo ? NikonProp.exposureBiasCompensation : NikonProp.movieExposureBiasCompensation));
    return { ev: raw == null ? null : evStopsFromRaw(raw), options: evLadderStops(u8(this.v(NikonProp.exposureEVStep)), photo) };
  }

  evWrite(ev: number): { property: number; data: Uint8Array } | null {
    const raw = evRawFromStops(ev);
    if (raw == null) return null;
    const limit = this.photo ? 5000 : 3000;
    if (Math.abs(raw) > limit) return null;
    return { property: this.photo ? NikonProp.exposureBiasCompensation : NikonProp.movieExposureBiasCompensation, data: le16(raw & 0xffff) };
  }

  remainingSec(): number | null {
    return this.remainingMs == null ? null : Math.floor(this.remainingMs / 1000);
  }

  activeCard(): NikonCard | null {
    const slot = movieRecordSlot(u8(this.v(NikonProp.movieRecordDestination)) ?? 0);
    return this.cards.find((c) => c.slot === slot) ?? this.cards[0] ?? null;
  }

  powerZoom(): boolean {
    const b = this.v(NikonProp.lensTypeML);
    const v = u64(b);
    return v != null && isPowerZoomLens(v);
  }

  /** Why a refused StartMovieRecInCard did not start, read right after the refusal. */
  async startRefusalNotice(response: number): Promise<string> {
    const raw = await this.port.read(NikonProp.movieRecProhibitionCondition).catch(() => null);
    const block = startRefusal(response, u32(raw), this.cameraName)[0];
    return recordBlockNotice(block);
  }

  // ------------------------------------------------------------------------------------------
  // The app's view

  state(s: CameraState): BodySettingsState {
    const recording = s.recording.recording;
    const settings: BodySetting[] = [];
    const add = (b: BodySetting) => settings.push(b);
    const af = movieAfLockedReason(recording);
    for (const [id, key, label] of [
      ['af.speed', 'speed', 'AF speed'],
      ['af.apply', 'apply', 'AF speed applies'],
      ['af.tracking', 'tracking', 'Tracking'],
    ] as const) {
      const byte = u8(this.v(MOVIE_AF_PROPERTY[key]));
      if (byte == null) continue;
      add({ id, group: 'focus', label, value: movieAfLabel(key, byte), options: [...MOVIE_AF_OPTIONS[key]], unavailable: af });
    }
    add({ id: 'af.touch', group: 'focus', label: 'Touch focus', value: this.touchStyle, options: [...TOUCH_FOCUS_STYLES] });
    if (this.punch.length) {
      const area = u16(this.v(NikonProp.liveViewZoomArea));
      add({ id: 'focus.punch', group: 'focus', label: 'Punch', value: area == null ? null : punchLabel(area), options: this.punch.map(punchStepLabel), unavailable: recording ? PUNCH_RECORDING_REASON : null });
    }
    const hiRes = u8(this.v(NikonProp.hiResZoom));
    if (hiRes != null) add({ id: 'zoom.hiRes', group: 'zoom', label: 'Hi-Res Zoom', value: hiResZoomLabel(hiRes), options: ['Off', 'On'], unavailable: recording ? HI_RES_ZOOM_RECORDING_REASON : null });

    const tc = this.timecode();
    if (tc.recording != null) {
      const rows: [TimecodeSetting, string, string | null, string[]][] = [
        ['recording', 'Rec TC', tc.recording, [...TIMECODE_OPTIONS.recording]],
        ['countUp', 'Run', tc.countUp, [...TIMECODE_OPTIONS.countUp]],
        ['dropFrame', 'Drop frame', tc.dropFrame, [...TIMECODE_OPTIONS.dropFrame]],
        ['origin', 'Origin', tc.origin, originOptions(tc.origin)],
      ];
      for (const [k, label, value, options] of rows) add({ id: `tc.${k}`, group: 'timecode', label, value, options, unavailable: timecodeLockedReason(tc, k, recording) });
    }

    const pc = u16(this.v(NikonProp.movieActivePicCtrlItem));
    if (pc != null) {
      const opts = (this.pictureOptions.length ? this.pictureOptions : [pc]).map((i) => displayPictureControl(moviePictureControlLabel(i), this.pictureNames)!);
      add({ id: 'pc.video', group: 'picture', label: 'Picture Control', value: displayPictureControl(moviePictureControlLabel(pc), this.pictureNames), options: opts, unavailable: recording ? 'The camera sets Picture Control only between takes.' : null });
    }
    const stillPc = u16(this.v(NikonProp.activePicCtrlItem));
    if (stillPc != null) add({ id: 'pc.photo', group: 'picture', label: 'Photo Picture Control', value: displayPictureControl(moviePictureControlLabel(stillPc), this.pictureNames), options: [] });

    const slot = movieRecordSlot(u8(this.v(NikonProp.movieRecordDestination)) ?? 0);
    if (slot != null) {
      const target = cardSwitchTarget(this.cards, slot, recording, true);
      add({
        id: 'card.slot',
        group: 'card',
        label: 'Video card',
        value: cardSlotLabel(slot),
        options: target ? [cardSlotLabel(1), cardSlotLabel(2)] : [],
        unavailable: recording ? 'The camera switches card slots only between takes.' : null,
      });
      const free = cardEntries(this.cards, slot);
      if (free.length) add({ id: 'card.free', group: 'card', label: 'Free', value: free.map((e) => `${cardSlotLabel(e.slot)} ${e.free}`).join(' · '), options: [] });
    }

    const size = u64(this.v(NikonProp.movieRecordScreenSize));
    if (size != null) {
      const label = (raw: bigint) => {
        const z = screenSize(raw);
        return `${resolutionClass(z.width, z.height)} ${rateLabel(z)} · ${pixelSizeLabel(z)}`;
      };
      add({ id: 'format.size', group: 'format', label: 'Format', value: label(size), options: this.formats.map(label), unavailable: recording ? 'The camera changes the format only between takes.' : null });
    }
    const type = u32(this.v(NikonProp.movieFileType));
    if (type != null) add({ id: 'format.codec', group: 'format', label: 'Codec', value: fileTypeLabel(type), options: this.fileTypes.map(fileTypeLabel), unavailable: recording ? 'The camera changes the codec only between takes.' : null });

    const mode = this.program;
    const userProgram = this.userProgram;
    const block = primaryRecordBlock(this.blocks().filter(isAnnouncedBlock));
    const isoAutoActive = s.exposure.isoAuto;
    const evOff = evUnavailability(mode, userProgram, isoAutoActive);
    const focusMode = this.host.focusModeLabel();
    const route = resolvePullRoute(focusMode, this.photo);
    const lens = this.lens();
    return {
      settings,
      lens: lensLine(lens),
      remainingRecordSec: recording ? this.remainingSec() : null,
      recordBlock: !recording && block ? recordBlockNotice(block) : null,
      apertureOwned: isMovieApertureCameraOwned(mode, userProgram) && !this.photo ? MOVIE_APERTURE_OWNED_REASON : null,
      evUnavailable: evOff ? unavailabilityDetail(evOff) : null,
      program: mode ? (mode.startsWith('U') && userProgram ? `${mode} · ${userProgram}` : mode) : null,
      focusPull: {
        marks: this.pullPlan.marks.map((m) => ({ ...m })),
        mode: this.pullMode,
        holds: [...PULL_HOLDS],
        newHold: this.pullPlan.newHold,
        running: !!this.pull?.running,
        activeIndex: this.pull?.running ? this.pull.activeIndex : null,
        unavailable: route.kind === 'unavailable' ? route.reason : null,
      },
      focusStack: {
        frames: this.stackConfig.frames,
        step: this.stackConfig.step,
        steps: [...STACK_STEPS],
        direction: this.stackConfig.direction,
        running: !!this.stack?.running,
        progress: this.stack?.running ? this.stack.progressLabel : null,
        blocked: stackBlockedReason(this.photo, focusMode),
      },
      interval: {
        shutter: this.intervalConfig.shutter,
        shots: this.intervalConfig.shots,
        gap: this.intervalConfig.gap,
        open: this.intervalConfig.open,
        running: !!this.interval?.running,
        status: this.interval ? this.interval.statusLabel(Date.now() / 1000) : null,
        blocked:
          !this.opts.bulbAndTime && this.intervalConfig.shutter !== 'camera'
            ? 'Bulb and Time sequences run on the demo camera only for now.'
            : intervalBlockedReason(this.intervalConfig, this.photo, this.selectorKnown ? (effectiveProgram(mode, userProgram) ?? null) : null, true),
      },
    };
  }

  private timecode() {
    const lbl = (k: Exclude<TimecodeSetting, 'origin'>) => {
      const b = u8(this.v(TIMECODE_PROPERTY[k]));
      return b == null ? null : timecodeLabel(k, b);
    };
    const origin = this.v(NikonProp.timeCodeOrigin);
    return { recording: lbl('recording'), countUp: lbl('countUp'), dropFrame: lbl('dropFrame'), origin: origin ? originFromBytes(origin) : null };
  }

  // ------------------------------------------------------------------------------------------
  // Writing

  private async writeChecked(property: number, data: Uint8Array, setting: string, refused?: string): Promise<boolean> {
    const code = await this.port.write(property, data);
    if (code === PtpResponse.ok) {
      this.raw.set(property, data);
      return true;
    }
    const r = nikonRefusal(code, { dialOwned: isDialOwned(property, this.cameraName) });
    this.host.notice(refused && r !== 'cameraBusy' ? refused : refusalNotice(r ?? 'refused', setting), r === 'cameraBusy' ? 'info' : 'warning');
    this.raw.set(property, await this.port.read(property).catch(() => null));
    return false;
  }

  async set(id: string, value: string): Promise<void> {
    const s = this.host.state();
    const setting = this.state(s).settings.find((b) => b.id === id);
    if (!setting) return;
    if (setting.unavailable) {
      this.host.notice(setting.unavailable, 'info');
      return;
    }
    if (id === 'af.touch') {
      if ((TOUCH_FOCUS_STYLES as readonly string[]).includes(value)) this.touchStyle = value as TouchFocusStyle;
    } else if (id.startsWith('af.')) {
      const key = id === 'af.speed' ? 'speed' : id === 'af.apply' ? 'apply' : 'tracking';
      const data = movieAfWrite(key, value);
      if (data) await this.writeChecked(MOVIE_AF_PROPERTY[key], data, setting.label, MOVIE_AF_REFUSED);
    } else if (id === 'focus.punch') {
      const step = this.punch.find((p) => punchStepLabel(p) === value);
      if (step) {
        const w = punchWrite(step);
        await this.writeChecked(w.property, w.data, 'Punch');
      }
    } else if (id === 'zoom.hiRes') {
      const w = hiResZoomWrite(value === 'On');
      await this.writeChecked(w.property, w.data, 'Hi-Res Zoom', HI_RES_ZOOM_REFUSED);
    } else if (id.startsWith('tc.')) {
      const k = id.slice(3) as TimecodeSetting;
      const data = timecodeWrite(k, value);
      if (data) await this.writeChecked(TIMECODE_PROPERTY[k], data, setting.label, TIMECODE_REFUSED);
    } else if (id === 'pc.video') {
      const code = pictureControlCode(numberedPictureControl(value, this.pictureNames));
      if (code != null) await this.writeChecked(NikonProp.movieActivePicCtrlItem, le16(code), 'Picture Control');
    } else if (id === 'card.slot') {
      const slot = movieRecordSlotFromLabel(value);
      if (slot != null) await this.writeChecked(NikonProp.movieRecordDestination, Uint8Array.of(slot), 'Video card');
    } else if (id === 'format.size') {
      const raw = this.formats.find((f) => {
        const z = screenSize(f);
        return `${resolutionClass(z.width, z.height)} ${rateLabel(z)} · ${pixelSizeLabel(z)}` === value;
      });
      if (raw != null) await this.writeChecked(NikonProp.movieRecordScreenSize, le64(raw), 'Format');
    } else if (id === 'format.codec') {
      const raw = this.fileTypes.find((t) => fileTypeLabel(t) === value);
      if (raw != null) await this.writeChecked(NikonProp.movieFileType, le32(raw), 'Codec');
    }
    this.host.changed();
  }

  /** The Multiview timecode jam: run mode, then origin (`CameraController.setTimecode`). */
  async jamTimecode(countUp: 'Rec Run' | 'Free Run', origin: string): Promise<boolean> {
    const run = timecodeWrite('countUp', countUp);
    const from = timecodeWrite('origin', origin);
    if (!run || !from) return false;
    const ok = (await this.writeChecked(TIMECODE_PROPERTY.countUp, run, 'Timecode run', TIMECODE_REFUSED)) && (await this.writeChecked(TIMECODE_PROPERTY.origin, from, 'Timecode origin', TIMECODE_REFUSED));
    this.host.changed();
    return ok;
  }

  /** With Hi-Res Zoom on, the body keeps the AF-area mode: a reason, or null. */
  lockedByHiResZoom(property: number): string | null {
    return hiResZoomLockedReason(property, u8(this.v(NikonProp.hiResZoom)) === 1);
  }

  /** Before a take: a punched picture is undone (the camera would record the magnified view's state). */
  async exitPunchBeforeRecording() {
    const area = u16(this.v(NikonProp.liveViewZoomArea));
    if ((area != null && area !== 0) || isZoomEnlarged(this.zoomWindow)) {
      await this.port.write(NikonProp.liveViewZoomArea, le16(0)).catch(() => undefined);
      this.raw.set(NikonProp.liveViewZoomArea, le16(0));
    }
  }

  // ------------------------------------------------------------------------------------------
  // Focus

  /** A picture point (0…1) in the body's AF coordinates, through the magnifier when it is on. */
  private afPoint(p: PicturePoint): { x: number; y: number } | null {
    const w = this.zoomWindow;
    if (w && isZoomEnlarged(w)) return zoomedWholePoint(w, Math.round(p.x * w.width), Math.round(p.y * w.height));
    const space = this.afSpace;
    if (!space) return null;
    return { x: Math.round(p.x * space.width), y: Math.round(p.y * space.height) };
  }

  private focusModeLabel(): string | null {
    return this.host.focusModeLabel();
  }

  /** Tap to focus: move the AF area, then drive AF where the mode and touch style need it. */
  async focusAt(p: PicturePoint): Promise<'landed' | 'missed' | 'moved' | 'refused'> {
    const pt = this.afPoint(p);
    if (!pt) {
      this.host.notice('Waiting for the camera’s focus area.', 'info');
      return 'refused';
    }
    const r = await this.port.transact(PtpOp.changeAfArea, [pt.x, pt.y]);
    if (r.responseCode !== PtpResponse.ok) {
      this.host.notice(refusalNotice(nikonRefusal(r.responseCode) ?? 'refused', 'Focus point'), 'warning');
      return 'refused';
    }
    if (!tapNeedsAfDrive(this.focusModeLabel(), this.photo, this.touchStyle)) return 'moved';
    return this.driveAf();
  }

  private async driveAf(): Promise<'landed' | 'missed' | 'refused'> {
    const d = await this.port.transact(PtpOp.afDrive);
    if (d.responseCode !== PtpResponse.ok) return 'refused';
    for (let i = 0; i < 40; i++) {
      const ready = await this.port.transact(PtpOp.deviceReady).catch(() => null);
      if (!ready) return 'refused';
      if (ready.responseCode === PtpResponse.deviceBusy) {
        await sleep(50);
        continue;
      }
      return ready.responseCode === PtpResponse.ok ? 'landed' : 'missed';
    }
    return 'missed';
  }

  /** One owner-bound MfDrive chunk (focus rack, focus stack, the focus drum). */
  async driveFocus(towardNear: boolean, pulses: number): Promise<RackOutcome> {
    const run = ++this.rackRun;
    if (!this.rack.prepare(run)) return 'cancelledBeforeActivation';
    const stop = this.rack.receipt(run);
    const m = new FocusRackDrive();
    for (;;) {
      const a = m.next(!!stop?.value || !this.alive);
      if (a.kind === 'finished') return a.outcome;
      if (a.kind === 'wait') {
        await sleep(a.ms);
        continue;
      }
      try {
        const op = a.kind === 'activate' ? PtpOp.mfDrive : a.kind === 'poll' ? PtpOp.deviceReady : PtpOp.afDriveCancel;
        const r = await this.port.transact(op, a.kind === 'activate' ? [towardNear ? 1 : 2, Math.min(Math.max(Math.round(pulses), 1), 32767)] : []);
        m.received(r.responseCode);
      } catch {
        m.transportFailed();
      }
    }
  }

  stopFocusDrive() {
    this.rack.requestStopCurrent();
  }

  // Focus pull --------------------------------------------------------------------------------

  readonly pullController: NonNullable<BodySettingsController['focusPull']> = {
    addMark: (p) => {
      this.pullPlan.add(p.x, p.y);
      this.host.changed();
    },
    removeMark: (id) => {
      this.pullPlan.remove(id);
      this.host.changed();
    },
    clear: () => {
      this.pullPlan.clear();
      this.host.changed();
    },
    setMode: (mode) => {
      this.pullMode = mode;
      this.host.changed();
    },
    setHold: (id, seconds) => {
      if (id == null) this.pullPlan.setNewHold(seconds);
      else this.pullPlan.setHold(id, seconds);
      this.host.changed();
    },
    start: async () => {
      if (this.pull?.running) return;
      const route = resolvePullRoute(this.focusModeLabel(), this.photo);
      if (route.kind === 'unavailable') return this.host.notice(route.reason, 'info');
      const run = FocusPullRun.create(this.pullPlan.marks, route, this.pullMode);
      if (!run) return this.host.notice('Add a mark first.', 'info');
      this.pull = run;
      this.host.changed();
      this.pullTimer = setInterval(() => void this.pullStep(), 100);
      await this.pullStep();
    },
    next: () => {
      this.pull?.handle({ kind: 'nextMark' }, Date.now() / 1000);
      void this.pullStep();
    },
    stop: () => {
      this.pull?.handle({ kind: 'cancel' }, Date.now() / 1000);
      void this.pullStep();
    },
  };

  private pullBusy = false;
  private async pullStep() {
    const run = this.pull;
    if (!run || this.pullBusy) return;
    this.pullBusy = true;
    try {
      const a: PullAction = run.next(Date.now() / 1000, this.focusModeLabel());
      const now = () => Date.now() / 1000;
      if (a.kind === 'setFocusMode' || a.kind === 'restoreFocusMode') {
        const w = focusModeWrite(a.mode);
        const code = w ? await this.port.write(w.property, w.data) : PtpResponse.generalError;
        run.handle(code === PtpResponse.ok ? { kind: 'commandSucceeded' } : { kind: 'commandFailed', reason: refusalNotice(nikonRefusal(code) ?? 'refused', 'Focus mode') }, now());
      } else if (a.kind === 'moveArea') {
        const pt = this.afPoint({ x: a.x, y: a.y });
        const r = pt ? await this.port.transact(PtpOp.changeAfArea, [pt.x, pt.y]) : null;
        if (!r || r.responseCode !== PtpResponse.ok) run.handle({ kind: 'commandFailed', reason: 'The camera refused the focus point.' }, now());
        else if (a.drive) {
          const landed = await this.driveAf();
          run.handle(landed === 'refused' ? { kind: 'commandFailed', reason: 'The camera refused autofocus.' } : { kind: 'afResult', landed: landed === 'landed' }, now());
        } else run.handle({ kind: 'commandSucceeded' }, now());
      } else if (a.kind === 'finished') {
        if (this.pullTimer) clearInterval(this.pullTimer);
        this.pullTimer = null;
        if (a.outcome.kind === 'failed') this.host.notice(a.outcome.reason, 'warning');
        this.pull = null;
      }
    } finally {
      this.pullBusy = false;
      this.host.changed();
    }
  }

  // Focus stack -------------------------------------------------------------------------------

  readonly stackController: NonNullable<BodySettingsController['focusStack']> = {
    configure: (c) => {
      this.stackConfig = stackSettings(c.frames ?? this.stackConfig.frames, c.step ?? this.stackConfig.step, c.direction ?? this.stackConfig.direction);
      this.host.changed();
    },
    start: async () => {
      if (this.stack?.running) return;
      const blocked = stackBlockedReason(this.photo, this.focusModeLabel());
      if (blocked) return this.host.notice(blocked, 'info');
      const run = new FocusStackRun(this.stackConfig);
      this.stack = run;
      let a: StackAction | null = run.start();
      while (a && this.alive) {
        this.host.changed();
        if (a.kind === 'shoot') a = run.shotEnded(await this.release());
        else if (a.kind === 'drive') a = run.driveEnded(stackDriveOf(await this.driveFocus(a.towardNear, a.pulses)));
        else if (a.kind === 'pause') {
          await sleep(STACK_RETRY_PAUSE_MS);
          a = run.pauseEnded();
        } else {
          this.host.notice(stackOutcomeMessage(a.outcome), a.outcome.kind === 'failed' ? 'warning' : 'success');
          a = null;
        }
      }
      this.host.changed();
    },
    stop: () => {
      this.stack?.cancel();
      this.stopFocusDrive();
    },
  };

  /** One still: InitiateCaptureRecInMedia keeping focus, then DeviceReady until the body is done. */
  private async release(): Promise<boolean> {
    const r = await this.port.transact(PtpOp.initiateCaptureRecInMedia, [0xffffffff, 0]).catch(() => null);
    if (!r || r.responseCode !== PtpResponse.ok) return false;
    for (let i = 0; i < 200; i++) {
      const ready = await this.port.transact(PtpOp.deviceReady).catch(() => null);
      if (!ready) return false;
      if (ready.responseCode !== PtpResponse.deviceBusy) return ready.responseCode === PtpResponse.ok;
      await sleep(50);
    }
    return false;
  }

  // Interval ----------------------------------------------------------------------------------

  readonly intervalController: NonNullable<BodySettingsController['interval']> = {
    configure: (c) => {
      this.intervalConfig = intervalSettings({ ...this.intervalConfig, ...c });
      this.host.changed();
    },
    start: async () => {
      if (this.interval?.running) return;
      const blocked = this.state(this.host.state()).interval?.blocked;
      if (blocked) return this.host.notice(blocked, 'info');
      const run = new IntervalRun(this.intervalConfig);
      this.interval = run;
      this.intervalAct(run, run.start(Date.now() / 1000));
    },
    stop: () => {
      const run = this.interval;
      if (!run) return;
      this.intervalAct(run, run.stop());
    },
  };

  private intervalAct(run: IntervalRun, a: IntervalAction | null) {
    this.host.changed();
    if (!a || !this.alive) return;
    const now = () => Date.now() / 1000;
    if (a.kind === 'expose') {
      void (async () => {
        let ok: boolean;
        if (a.open != null) ok = await this.openExposure(a.open);
        else ok = await this.release();
        this.intervalAct(run, run.exposureEnded(ok, now()));
      })();
    } else if (a.kind === 'wait') {
      if (this.intervalTimer) clearTimeout(this.intervalTimer);
      this.intervalTimer = setTimeout(() => this.intervalAct(run, run.waitEnded(now())), Math.max(0, (a.until - now()) * 1000));
    } else if (a.kind === 'close') {
      this.openUntil = 0;
    } else if (a.kind === 'finished') {
      if (this.intervalTimer) clearTimeout(this.intervalTimer);
      this.host.notice(intervalMessage(run), a.outcome.reason === 'failed' ? 'warning' : 'success');
    }
  }

  private openUntil = 0;
  /** Bulb / Time: release, hold for the chosen seconds (or until closed), then TerminateCapture. */
  private async openExposure(seconds: number): Promise<boolean> {
    const r = await this.port.transact(PtpOp.initiateCaptureRecInMedia, [0xffffffff, 0]).catch(() => null);
    if (!r || r.responseCode !== PtpResponse.ok) return false;
    this.openUntil = Date.now() + seconds * 1000;
    while (Date.now() < this.openUntil && this.alive) await sleep(Math.min(250, this.openUntil - Date.now()));
    const t = await this.port.transact(PtpOp.terminateCapture, [0, 0]).catch(() => null);
    return t?.responseCode === PtpResponse.ok;
  }

  isDriving() {
    return this.wantsDriving === true;
  }
}

function intervalMessage(run: IntervalRun) {
  return run.statusLabel(Date.now() / 1000);
}
