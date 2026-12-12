import { describe, expect, it } from 'vitest';
import { concat, putU16le, putU32le } from '@/core/bytes';
import {
  encodePacket,
  encodeFriendlyName,
  NikonProp,
  PtpIpPacketType,
  PtpIpStreamParser,
  PtpOp,
  PtpResponse,
  LIVE_VIEW_HEADER_LENGTH,
  type PtpIpPacket,
} from '@/core/nikon';
import { latestJpegFrame } from './frames';
import { NikonCameraSession } from './NikonCameraSession';
import { PtpIpConnection, type ByteSocket, type SocketFactory } from './ptpipConnection';

/** A PTP string: count (incl. NUL) then UTF-16LE. */
function ptpString(s: string): number[] {
  if (!s) return [0];
  return [s.length + 1, ...encodeFriendlyName(s)];
}

function deviceInfo(model: string, ops: number[]): Uint8Array {
  const u16Array = (a: number[]) => [...putU32le(a.length), ...a.flatMap((v) => putU16le(v))];
  return Uint8Array.from([
    ...putU16le(100),
    ...putU32le(0x0a),
    ...putU16le(100),
    ...ptpString(''),
    ...putU16le(0),
    ...u16Array(ops),
    ...u16Array([]),
    ...u16Array([]),
    ...u16Array([]),
    ...u16Array([]),
    ...ptpString('Nikon Corporation'),
    ...ptpString(model),
    ...ptpString('1.00'),
    ...ptpString('3001234'),
  ]);
}

/** A live-view object: a 1024-byte header (record state set) and a tiny JPEG. */
function liveObject(recording: boolean): Uint8Array {
  const header = new Uint8Array(LIVE_VIEW_HEADER_LENGTH);
  header[828] = recording ? 1 : 0;
  return concat(header, [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
}

class FakeNikon {
  ops: number[] = [];
  writes: Array<{ property: number; data: number[] }> = [];
  props = new Map<number, number[]>([
    [NikonProp.movieExposureIndex, [...putU32le(800)]],
    [NikonProp.movieISOAutoControl, [0]],
    [NikonProp.movieShutterSpeed, [...putU32le((1 << 16) | 50)]],
    [NikonProp.movieFNumber, [...putU16le(280)]],
    [NikonProp.movieWhiteBalance, [...putU16le(2)]],
    [NikonProp.movieWBColorTemp, [...putU16le(5600)]],
    [NikonProp.movieFocusMode, [1]],
    [NikonProp.batteryLevel, [80]],
    [NikonProp.movieShutterMode, [1]],
  ]);
  recording = false;
  refuseRecord = false;
  appModeRefusals = 0;
  pendingDataOut: { op: number; tid: number; params: number[] } | null = null;

  factory: SocketFactory = async () => {
    const parser = new PtpIpStreamParser();
    const data = new Set<(c: Uint8Array) => void>();
    const socket: ByteSocket = {
      write: async (bytes) => {
        for (const p of parser.feed(bytes)) this.onPacket(p, (out) => setTimeout(() => data.forEach((l) => l(out)), 0));
      },
      onData: (l) => (data.add(l), () => data.delete(l)),
      onClose: () => () => undefined,
      close: () => undefined,
    };
    return socket;
  };

  private reply(send: (b: Uint8Array) => void, tid: number, code: number, payload?: Uint8Array) {
    if (payload) {
      send(encodePacket(PtpIpPacketType.startData, concat(putU32le(tid), putU32le(payload.length), putU32le(0))));
      send(encodePacket(PtpIpPacketType.endData, concat(putU32le(tid), payload)));
    }
    send(encodePacket(PtpIpPacketType.operationResponse, concat(putU16le(code), putU32le(tid))));
  }

  private onPacket(p: PtpIpPacket, send: (b: Uint8Array) => void) {
    const v = new DataView(p.payload.buffer, p.payload.byteOffset, p.payload.byteLength);
    switch (p.type) {
      case PtpIpPacketType.initCommandRequest:
        return send(encodePacket(PtpIpPacketType.initCommandAck, concat(putU32le(7), new Uint8Array(16), encodeFriendlyName('ZR_1234'))));
      case PtpIpPacketType.initEventRequest:
        return send(encodePacket(PtpIpPacketType.initEventAck));
      case PtpIpPacketType.endData: {
        const pending = this.pendingDataOut!;
        this.pendingDataOut = null;
        this.writes.push({ property: pending.params[0], data: Array.from(p.payload.subarray(4)) });
        this.props.set(pending.params[0], Array.from(p.payload.subarray(4)));
        return this.reply(send, pending.tid, PtpResponse.ok);
      }
      case PtpIpPacketType.operationRequest: {
        const phase = v.getUint32(0, true);
        const op = v.getUint16(4, true);
        const tid = v.getUint32(6, true);
        const params: number[] = [];
        for (let o = 10; o + 4 <= p.payload.length; o += 4) params.push(v.getUint32(o, true));
        this.ops.push(op);
        if (phase === 2) {
          this.pendingDataOut = { op, tid, params };
          return;
        }
        switch (op) {
          case PtpOp.changeApplicationMode:
            if (this.appModeRefusals > 0) {
              this.appModeRefusals--;
              return this.reply(send, tid, PtpResponse.accessDenied);
            }
            return this.reply(send, tid, PtpResponse.ok);
          case PtpOp.getPairingInfo:
            return this.reply(send, tid, PtpResponse.ok, Uint8Array.from([0x31, 0x32, 0x33, 0x34]));
          case PtpOp.getDeviceInfo:
            return this.reply(send, tid, PtpResponse.ok, deviceInfo('ZR', [PtpOp.getDevicePropValueEx, PtpOp.getPairingInfo, PtpOp.changeApplicationMode, PtpOp.getLiveViewImageEx]));
          case PtpOp.getDevicePropValue:
          case PtpOp.getDevicePropValueEx: {
            const value = this.props.get(params[0]);
            return value ? this.reply(send, tid, PtpResponse.ok, Uint8Array.from(value)) : this.reply(send, tid, 0x200a);
          }
          case PtpOp.getLiveViewImageEx:
            return this.reply(send, tid, PtpResponse.ok, liveObject(this.recording));
          case PtpOp.startMovieRecInCard:
            if (this.refuseRecord) return this.reply(send, tid, PtpResponse.accessDenied);
            this.recording = true;
            return this.reply(send, tid, PtpResponse.ok);
          case PtpOp.endMovieRec:
            this.recording = false;
            return this.reply(send, tid, PtpResponse.ok);
          default:
            return this.reply(send, tid, PtpResponse.ok);
        }
      }
    }
  }
}

const target = { id: 'nikon-1', name: 'Nikon ZR', model: 'nikon-zr' as const, rssi: 0, pairable: true, saved: false };
const until = async (f: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('PtpIpConnection', () => {
  it('runs the Init handshake and serialises transactions with rising ids', async () => {
    const cam = new FakeNikon();
    const conn = await PtpIpConnection.open(cam.factory, { host: 'x', guid: new Uint8Array(16), friendlyName: 'test' });
    expect(conn.cameraName).toBe('ZR_1234');
    const [a, b] = await Promise.all([conn.transact(PtpOp.openSession, [1]), conn.transact(PtpOp.getDevicePropValue, [NikonProp.batteryLevel], { dataIn: true })]);
    expect(a.responseCode).toBe(PtpResponse.ok);
    expect(Array.from(b.data)).toEqual([80]);
    expect(cam.ops).toEqual([PtpOp.openSession, PtpOp.getDevicePropValue]);
    conn.close();
  });
});

describe('NikonCameraSession', () => {
  it('connects, reads the body, shows JPEG live view and records', async () => {
    const cam = new FakeNikon();
    const session = new NikonCameraSession({ socketFactory: cam.factory, sessionId: 'test-nikon' });
    await session.connect(target);
    const s = session.getState();
    expect(s.connection.phase).toBe('live');
    expect(s.identity).toMatchObject({ model: 'nikon-zr', vendor: 'nikon', serial: '3001234' });
    expect(s.exposure).toMatchObject({ iso: 800, isoAuto: false, shutterDenom: 50, aperture: 2.8 });
    expect(s.whiteBalance.kelvin).toBe(5600);
    expect(s.power.batteryPercent).toBe(80);
    expect(s.capabilities.gimbal).toBe(false);
    expect(s.capabilities.aperture).toBe(true);
    expect(session.video).toEqual({ kind: 'jpeg', sessionId: 'test-nikon' });
    await until(() => latestJpegFrame('test-nikon') != null);
    expect(latestJpegFrame('test-nikon')!.uri.startsWith('data:image/jpeg;base64,/9j/')).toBe(true);
    await session.control.startRecording();
    expect(session.getState().recording.recording).toBe(true);
    expect(cam.ops).toContain(PtpOp.startMovieRecInCard);
    await session.control.setIso(1600);
    expect(cam.writes.at(-1)).toEqual({ property: NikonProp.movieExposureIndex, data: [...putU32le(1600)] });
    await session.control.setWhiteBalance({ kelvin: 3200 });
    expect(cam.writes.slice(-2).map((w) => w.property)).toEqual([NikonProp.movieWhiteBalance, NikonProp.movieWBColorTemp]);
    await session.disconnect();
    expect(session.getState().connection.phase).toBe('idle');
    expect(session.video.kind).toBe('none');
  });

  it('pairs when the body asks, showing the code', async () => {
    const cam = new FakeNikon();
    cam.appModeRefusals = 1;
    const session = new NikonCameraSession({ socketFactory: cam.factory, sessionId: 'pair' });
    const details: string[] = [];
    session.subscribe((s) => s.connection.detail && details.push(s.connection.detail));
    await session.connect(target);
    expect(details.some((d) => d.includes('1234'))).toBe(true);
    expect(cam.ops).toContain(PtpOp.confirmPairing);
    expect(session.getState().connection.phase).toBe('live');
    await session.disconnect();
  });

  it('publishes the body settings, writes EV on the movie side and says why a start was refused', async () => {
    const cam = new FakeNikon();
    cam.props.set(NikonProp.movieExposureBiasCompensation, [...putU16le(0)]);
    cam.props.set(NikonProp.movieRecProhibitionCondition, [...putU32le(1 << 3)]);
    cam.props.set(NikonProp.movieAFSpeed, [0xfb]);
    cam.refuseRecord = true;
    const session = new NikonCameraSession({ socketFactory: cam.factory, sessionId: 'body' });
    const notices: string[] = [];
    session.onEvent((e) => e.type === 'notice' && notices.push(e.notice.message));
    await session.connect(target);
    await until(() => session.getState().body != null);
    expect(session.body).toBeDefined();
    expect(session.getState().body!.settings.find((r) => r.id === 'af.speed')?.value).toBe('-5');
    await session.control.setEv(-0.7);
    expect(cam.writes.at(-1)).toEqual({ property: NikonProp.movieExposureBiasCompensation, data: [...putU16le(-666 & 0xffff)] });
    await session.control.startRecording();
    expect(session.getState().recording.recording).toBe(false);
    expect(notices).toContain('Not recording: The card is full.');
    await session.disconnect();
    expect(session.getState().body).toBeUndefined();
  });

  it('enters live view only once the prohibition condition clears, and names the cause otherwise', async () => {
    const cam = new FakeNikon();
    cam.props.set(NikonProp.liveViewProhibitionCondition, [...putU32le(1 << 17)]);
    const session = new NikonCameraSession({ socketFactory: cam.factory, sessionId: 'hot' });
    await session.connect(target);
    expect(session.getState().connection.phase).toBe('failed');
    expect(session.getState().connection.error).toMatch(/too warm/);
    expect(cam.ops).not.toContain(PtpOp.startLiveView);
    const ops = cam.ops;
    expect(ops.indexOf(PtpOp.getDeviceInfo)).toBeGreaterThan(-1);
  });

  it('fails plainly where the platform cannot open sockets', async () => {
    const session = new NikonCameraSession({ socketFactory: null });
    await session.connect(target);
    expect(session.getState().connection.phase).toBe('failed');
    expect(session.getState().connection.error).toMatch(/phone app/);
  });
});
