/**
 * A simulated Nikon ZR behind `NikonBodyPort`, so the demo camera (web, offline) shows the same
 * body settings the live session drives: movie AF, punch, Hi-Res Zoom, timecode, Picture Control
 * names, two card slots, a 24-120 lens, formats with slow motion, N-RAW and R3D NE. Values are
 * invented for the demo; no capture or camera file is used.
 */
import { NikonProp, PtpOp, PtpResponse, type LiveViewHeader } from '@/core/nikon';
import type { CameraSession } from '../session';
import type { BodySettingsController } from '../session';
import type { CameraState } from '../types';
import { NikonBody, type NikonBodyHost, type NikonBodyPort } from './body';

const le = (v: number, n: number) => Uint8Array.from({ length: n }, (_, i) => (i < 4 ? (v >>> (8 * i)) & 0xff : 0));
const le64 = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};
const size = (w: number, h: number, fps: number, slow = 0) => (BigInt(w) << 48n) | (BigInt(h) << 32n) | (BigInt(fps) << 16n) | (slow ? (1n << 8n) | BigInt(slow * 10) : 0n);

const FORMATS = [size(6048, 3402, 25), size(6048, 3402, 30), size(3840, 2160, 30), size(3840, 2160, 60), size(3840, 2160, 120), size(1920, 1080, 120), size(1920, 1080, 30, 4), size(1920, 1080, 25, 5)];
const FILE_TYPES = [0x010a00, 0x000801, 0x020c02, 0x100a00, 0x310c03];
const PICTURE_CONTROLS = [100, 1, 2, 3, 4, 7, 201, 202];
const CUSTOM_NAMES: [number, string][] = [
  [201, 'FILM'],
  [202, 'NIGHT'],
];

/** The Picture Control list dataset (GetPicCtrlDataList) for the custom names. */
function pictureList(): Uint8Array {
  const parts = CUSTOM_NAMES.map(([item, name]) => {
    const e = new Uint8Array(4 + 72);
    e[0] = 76;
    e[2] = item & 0xff;
    e[3] = item >> 8;
    e[4 + 36] = 1;
    for (let i = 0; i < name.length; i++) e[4 + 36 + 2 + i] = name.charCodeAt(i);
    return e;
  });
  const out = new Uint8Array(4 + parts.reduce((n, p) => n + p.length, 0));
  out[0] = parts.length;
  let o = 4;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function storageInfo(freeBytes: number): Uint8Array {
  const b = new Uint8Array(40);
  const dv = new DataView(b.buffer);
  dv.setBigUint64(6, 2_000_000_000_000n, true);
  dv.setBigUint64(14, BigInt(freeBytes), true);
  return b;
}

export class DemoNikonPort implements NikonBodyPort {
  private props = new Map<number, Uint8Array<ArrayBufferLike>>([
    [NikonProp.movieAFSpeed, le(0, 1)],
    [NikonProp.movieAFSpeedWhenToApply, le(0, 1)],
    [NikonProp.movieAFTrackingSensitivity, le(4, 1)],
    [NikonProp.recordTimeCodes, le(1, 1)],
    [NikonProp.countUpMethod, le(0, 1)],
    [NikonProp.dropFrame, le(1, 1)],
    [NikonProp.timeCodeOrigin, Uint8Array.of(5, 0, 0, 0, 2, 0, 0, 0, 0)],
    [NikonProp.liveViewZoomArea, le(0, 2)],
    [NikonProp.exposureProgramMode, le(1, 2)],
    [NikonProp.userMode, le(22, 1)],
    [NikonProp.movieExposureBiasCompensation, le(0, 2)],
    [NikonProp.exposureBiasCompensation, le(0, 2)],
    [NikonProp.exposureEVStep, le(0, 1)],
    [NikonProp.movieRecProhibitionCondition, le(0, 4)],
    [NikonProp.liveViewSelector, le(1, 1)],
    [NikonProp.focalLength, le(3500, 4)],
    [NikonProp.hiResZoom, le(0, 1)],
    [NikonProp.movieRecordDestination, le(1, 1)],
    [NikonProp.movieActivePicCtrlItem, le(201, 2)],
    [NikonProp.activePicCtrlItem, le(7, 2)],
    [NikonProp.lensID, le(0x4b, 2)],
    [NikonProp.lensSort, le(1, 1)],
    [NikonProp.lensFocalMin, le(2400, 4)],
    [NikonProp.lensFocalMax, le(12000, 4)],
    [NikonProp.lensApertureMin, le(400, 2)],
    [NikonProp.lensApertureMax, le(400, 2)],
    [NikonProp.lensTypeML, le(0, 8)],
    [NikonProp.movieRecordScreenSize, le64(FORMATS[2])],
    [NikonProp.movieFileType, le(0x010a00, 4)],
  ]);

  recording = false;
  photo = false;

  async read(property: number) {
    if (property === NikonProp.liveViewSelector) return le(this.photo ? 0 : 1, 1);
    return this.props.get(property) ?? null;
  }

  async write(property: number, data: Uint8Array) {
    if (!this.props.has(property)) return PtpResponse.devicePropNotSupported;
    // A ZR keeps its timecode, AF speed and card slot during a take (Nikon MTP spec (ZR)).
    if (this.recording && [NikonProp.recordTimeCodes, NikonProp.movieAFSpeed, NikonProp.movieRecordDestination, NikonProp.hiResZoom].includes(property as never)) return PtpResponse.accessDenied;
    this.props.set(property, data.slice());
    return PtpResponse.ok;
  }

  async transact(op: number, params: number[] = []) {
    const ok = (data: Uint8Array<ArrayBufferLike> = new Uint8Array()) => ({ responseCode: PtpResponse.ok, data });
    switch (op) {
      case PtpOp.getPicCtrlDataList:
        return ok(pictureList());
      case PtpOp.getStorageIds:
        return ok(Uint8Array.from([2, 0, 0, 0, ...le(0x00010001, 4), ...le(0x00020001, 4)]));
      case PtpOp.getStorageInfo:
        return ok(storageInfo(params[0] >>> 16 === 1 ? 904_750_000_000 : 120_000_000_000));
      case PtpOp.initiateCaptureRecInMedia:
        return { responseCode: this.photo ? PtpResponse.ok : PtpResponse.invalidStatus, data: new Uint8Array() };
      default:
        await new Promise((r) => setTimeout(r, 120));
        return ok();
    }
  }

  async describe(property: number): Promise<number[] | bigint[] | null> {
    if (property === NikonProp.liveViewZoomArea) return [0, 1600, 800, 320];
    if (property === NikonProp.movieRecordScreenSize) return FORMATS;
    if (property === NikonProp.movieFileType) return FILE_TYPES;
    if (property === NikonProp.movieActivePicCtrlItem) return PICTURE_CONTROLS;
    return null;
  }

  supports() {
    return true;
  }
}

/** The demo ZR's header each second: the AF space, remaining time while rolling, a still lens. */
export function demoNikonHeader(recording: boolean, elapsedSec: number): LiveViewHeader {
  return {
    timecode: null,
    isRecording: recording,
    level: null,
    sound: null,
    rotation: 'landscape',
    focus: { coordinateWidth: 6048, coordinateHeight: 3402, focusResult: 'focused', subjectDetectionActive: false, trackingAFActive: false, selectedBoxIndex: null, boxes: [] },
    remainingRecordMs: recording ? Math.max(0, 5_340_000 - elapsedSec * 1000) : null,
    zoomWindow: null,
    focusDriving: false,
  };
}

/**
 * Wires a demo Nikon body into a demo session: reads once, then every second; `CameraState.body`
 * follows. Returns the controller and a stop function.
 */
export function attachDemoNikonBody(
  session: Pick<CameraSession, 'getState'>,
  update: (mutator: (s: CameraState) => CameraState) => void,
  notice: (message: string, tone?: 'info' | 'warning' | 'error' | 'success') => void,
): { controller: BodySettingsController; stop: () => void } {
  const port = new DemoNikonPort();
  let body: NikonBody | null = null;
  const host: NikonBodyHost = {
    state: () => session.getState(),
    notice,
    changed: () => {
      if (body) update((s) => ({ ...s, body: body!.state(s) }));
    },
    focusModeLabel: () => {
      const f = session.getState().focus.mode;
      return f === 'mf' ? 'MF' : f === 'afs' ? 'AF-S' : 'AF-C';
    },
  };
  body = new NikonBody(port, host, { bulbAndTime: true });
  // The rail's Photo stands in for the body's photo/video selector (a switch on a real Z body).
  update((s) => ({ ...s, format: { ...s.format, shootingModeOptions: ['video', 'photo'] } }));
  body.setCameraName('Nikon ZR');
  const tick = async () => {
    const s = session.getState();
    port.recording = s.recording.recording;
    port.photo = s.format.shootingMode === 'photo';
    body!.onHeader(demoNikonHeader(s.recording.recording, s.recording.elapsedSec));
    await body!.poll();
  };
  void body.readDescriptors().then(tick);
  const timer = setInterval(() => void tick(), 1000);
  const b = body;
  return {
    controller: {
      set: (id, value) => b.set(id, value),
      focusPull: b.pullController,
      focusStack: b.stackController,
      interval: b.intervalController,
    },
    stop: () => {
      clearInterval(timer);
      b.dispose();
    },
  };
}
