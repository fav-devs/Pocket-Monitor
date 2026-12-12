/**
 * NativeCameraSession against fake native modules: a scripted camera answers the BLE pairing /
 * Wi-Fi handoff, the fake datalink admits the handshake and ACKs SETs. No hardware.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BluetoothPowerState,
  DatalinkOpenOptions,
  PocketBluetoothNativeModule,
  PocketDatalinkNativeModule,
  PocketWifiNativeModule,
  WifiJoinResult,
} from '@modules/pocket-native/src/types';
import { decodeFrame, type DumlFrame, encodeFrame, isLiveCameraControl, makeFrame, packString } from '@/core/duml/frame';
import { concat } from '@/core/bytes';
import type { DiscoveredCamera, SavedCamera } from '../types';
import { SwitchableClock } from './clock';
import { NativeCameraSession } from './NativeCameraSession';

type Handler = (e: never) => void;

class Emitter {
  private handlers = new Map<string, Set<Handler>>();
  addListener(event: string, cb: Handler) {
    const set = this.handlers.get(event) ?? new Set<Handler>();
    set.add(cb);
    this.handlers.set(event, set);
    return { remove: () => set.delete(cb) };
  }
  emit(event: string, payload: unknown) {
    this.handlers.get(event)?.forEach((h) => (h as (e: unknown) => void)(payload));
  }
  get listenerCount() {
    let n = 0;
    this.handlers.forEach((s) => (n += s.size));
    return n;
  }
}

const SSID = 'OsmoPocket4-TEST';
const PASSWORD = 'not-a-real-pass';
const replyTo = (f: DumlFrame, payload: number[] | Uint8Array) =>
  encodeFrame(makeFrame({ sender: f.receiver, receiver: f.sender, seq: f.seq, flags: 0xc0, cmdSet: f.cmdSet, cmdId: f.cmdId, payload }));

interface FakeOptions {
  pairing?: 'known' | 'approve';
  join?: WifiJoinResult;
}

function fakeCamera(opts: FakeOptions = {}) {
  const bleEvents = new Emitter();
  const dlEvents = new Emitter();
  const bleWrites: DumlFrame[] = [];
  const dumlSent: Array<{ frame: DumlFrame; open: boolean }> = [];
  const rawSent: Uint8Array[] = [];
  const opened: DatalinkOpenOptions[] = [];
  const closed: string[] = [];
  let dlState = 'closed';
  let bleConnectedId: string | null = null;
  const notify = (id: string, bytes: Uint8Array) => setTimeout(() => bleEvents.emit('onNotify', { id, characteristic: 'FFF4', bytes }), 5);

  const bluetooth: PocketBluetoothNativeModule = {
    getPowerState: (): BluetoothPowerState => 'on',
    requestPermissions: async () => true,
    startScan: () => {
      setTimeout(() => bleEvents.emit('onAdvert', { id: 'cam-1', name: null, rssi: -50, manufacturerData: Uint8Array.from([0xaa, 0x08, 0x21, 0x00]), serviceUuids: [] }), 50);
    },
    stopScan: () => {},
    connect: async (id) => {
      bleConnectedId = id;
    },
    disconnect: async () => {
      bleConnectedId = null;
    },
    write: async (id, bytes) => {
      const f = decodeFrame(bytes)?.frame;
      if (!f) return;
      bleWrites.push(f);
      const key = (f.cmdSet << 8) | f.cmdId;
      if (key === 0x0745) {
        if (opts.pairing === 'approve') {
          notify(id, replyTo(f, [0x00, 0x02]));
          // The operator taps Approve: the camera sends its own 0x07/0x46 request.
          setTimeout(() => bleEvents.emit('onNotify', { id, characteristic: 'FFF4', bytes: encodeFrame(makeFrame({ sender: 0x07, receiver: 0x02, seq: 0x1234, flags: 0x40, cmdSet: 0x07, cmdId: 0x46, payload: [] })) }), 2000);
        } else notify(id, replyTo(f, [0x00, 0x01]));
      } else if (key === 0x5310) notify(id, replyTo(f, [1, 0, 0, 0]));
      else if (key === 0x0707) notify(id, replyTo(f, concat([0x00], packString(SSID))));
      else if (key === 0x070e) notify(id, replyTo(f, concat([0x00], packString(PASSWORD))));
    },
    addListener: ((event: string, cb: Handler) => bleEvents.addListener(event, cb)) as PocketBluetoothNativeModule['addListener'],
  };

  const wifi: PocketWifiNativeModule = {
    join: vi.fn(async () => opts.join ?? { joined: true, outcome: 'joined' as const }),
    leave: vi.fn(async () => {}),
    currentSsid: async () => SSID,
    localAddress: async () => '192.168.2.20',
  };

  const datalink: PocketDatalinkNativeModule = {
    open: async (sid, o) => {
      opened.push(o);
      dlState = 'opening';
      dlEvents.emit('onState', { sessionId: sid, state: 'opening' });
    },
    close: async (sid) => {
      closed.push(sid);
      dlState = 'closed';
      dlEvents.emit('onState', { sessionId: sid, state: 'closed' });
    },
    sendRaw: (sid, bytes) => {
      rawSent.push(bytes);
      setTimeout(() => {
        dlState = 'open';
        dlEvents.emit('onState', { sessionId: sid, state: 'open' });
      }, 10);
    },
    sendDuml: (sid, bytes) => {
      const f = decodeFrame(bytes)?.frame;
      if (!f) return;
      dumlSent.push({ frame: f, open: dlState === 'open' });
      if (isLiveCameraControl(f.cmdSet, f.cmdId) || f.cmdSet === 0x04) {
        setTimeout(() => dlEvents.emit('onDuml', { sessionId: sid, bytes: replyTo(f, [0x00]) }), 5);
      }
    },
    attachVideo: vi.fn(),
    detachVideo: vi.fn(),
    addListener: ((event: string, cb: Handler) => dlEvents.addListener(event, cb)) as PocketDatalinkNativeModule['addListener'],
  };

  const saved = new Map<string, string>();
  const credentials = {
    read: async (id: string, ssid: string) => saved.get(`${id}/${ssid}`),
    save: async (id: string, ssid: string, pw: string) => void saved.set(`${id}/${ssid}`, pw),
    remove: async (id: string, ssid: string) => void saved.delete(`${id}/${ssid}`),
  };

  return {
    bleEvents,
    dlEvents,
    bleWrites,
    dumlSent,
    rawSent,
    opened,
    closed,
    saved,
    wifi,
    datalink,
    get bleConnectedId() {
      return bleConnectedId;
    },
    deps: {
      io: { bluetooth, wifi, datalink },
      credentials,
      savedCameras: () => [] as SavedCamera[],
      now: () => Date.now(),
    },
  };
}

const TARGET: DiscoveredCamera = { id: 'cam-1', name: 'Pocket 4', model: 'osmo-pocket-4', rssi: -50, pairable: true, saved: false };
const enables = (cam: ReturnType<typeof fakeCamera>) => cam.dumlSent.filter((s) => s.frame.cmdSet === 0x09 && s.frame.cmdId === 0xa8);
const opcode = (s: { frame: DumlFrame }) => (s.frame.cmdSet << 8) | s.frame.cmdId;

/** Camera-side traffic: status pushes keep `lastStatus` young; stats report video. */
function startCameraTraffic(cam: ReturnType<typeof fakeCamera>, sid: () => string | null, video: { on: boolean }) {
  const push = setInterval(() => {
    const id = sid();
    if (!id) return;
    const payload = new Array(60).fill(0);
    cam.dlEvents.emit('onDuml', { sessionId: id, bytes: encodeFrame(makeFrame({ sender: 0x01, receiver: 0x02, seq: 1, flags: 0, cmdSet: 0x02, cmdId: 0x80, payload })) });
  }, 250);
  const stats = setInterval(() => {
    const id = sid();
    if (!id) return;
    cam.dlEvents.emit('onStats', { sessionId: id, rxPackets: 1000, txPackets: 100, rxBytesPerSec: video.on ? 400_000 : 2_000, videoPacketsPerSec: video.on ? 300 : 0, ackHz: 40, lastRxAgeMs: 10 });
  }, 1000);
  return () => {
    clearInterval(push);
    clearInterval(stats);
  };
}

describe('NativeCameraSession', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('walks the spine BLE → pairing → Wi-Fi → datalink → enable once → live', async () => {
    const cam = fakeCamera();
    const session = new NativeCameraSession(cam.deps);
    const phases: string[] = [];
    session.subscribe((s) => {
      if (phases[phases.length - 1] !== s.connection.phase) phases.push(s.connection.phase);
    });
    const done = session.connect(TARGET);
    await vi.advanceTimersByTimeAsync(5000);
    await done;

    expect(phases).toEqual(['scanning', 'bluetooth', 'authorizing', 'wifi-handoff', 'joining-wifi', 'datalink', 'live-start']);
    // BLE order: wake + SetPairingPIN, AP wake, GetSSID, GetPassword.
    const ble = cam.bleWrites.map((f) => (f.cmdSet << 8) | f.cmdId);
    expect(ble.slice(0, 5)).toEqual([0x002b, 0x0745, 0x5310, 0x0707, 0x070e]);
    expect(cam.wifi.join).toHaveBeenCalledWith(SSID, PASSWORD, expect.objectContaining({ joinOnce: false }));
    expect(cam.saved.get(`cam-1/${SSID}`)).toBe(PASSWORD);
    expect(session.getState().identity?.ssid).toBe(SSID);
    // Datalink: SoftAP host, 9004, ephemeral port, 40 Hz, TCP 7001 SetPairingPIN poke.
    expect(cam.opened[0]).toMatchObject({ host: '192.168.2.1', port: 9004, localPort: 0, ackHz: 40 });
    expect(cam.opened[0].tcpPoke?.port).toBe(7001);
    expect(decodeFrame(cam.opened[0].tcpPoke!.bytes)?.frame).toMatchObject({ cmdSet: 0x07, cmdId: 0x45 });
    expect(cam.rawSent.length).toBeGreaterThanOrEqual(1);
    // Nothing written before admission; registration → subscriptions → prepare → enable.
    expect(cam.dumlSent.every((s) => s.open)).toBe(true);
    const order = cam.dumlSent.map(opcode);
    const iInfo = order.indexOf(0x0081);
    const iSub = order.indexOf(0x0099);
    const iPrep = order.indexOf(0x0268);
    const iEnable = order.indexOf(0x09a8);
    expect(iInfo).toBeGreaterThanOrEqual(0);
    expect(iInfo).toBeLessThan(iSub);
    expect(iSub).toBeLessThan(iPrep);
    expect(iPrep).toBeLessThan(iEnable);
    expect(enables(cam)).toHaveLength(1);
    expect(cam.datalink.attachVideo).toHaveBeenCalledWith(expect.any(String), 'hevc');
    expect(session.video).toMatchObject({ kind: 'native' });

    // First video → live. A minute of healthy video never repeats the enable.
    const sid = (session.video as { sessionId: string }).sessionId;
    const video = { on: true };
    const stop = startCameraTraffic(cam, () => sid, video);
    await vi.advanceTimersByTimeAsync(1500);
    expect(session.getState().connection.phase).toBe('live');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(enables(cam)).toHaveLength(1);
    expect(session.getState().connection.signalBars).toBeGreaterThan(0);

    // Encoder pause (status young, video gone): only the watchdog sends the next enable.
    // Core ladder: enable → (1.5 s, no HEVC) → reopen UDP (one enable rides the new socket).
    video.on = false;
    const pausedAt = cam.dumlSent.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(enables(cam)).toHaveLength(2);
    expect(cam.dumlSent.indexOf(enables(cam)[1])).toBeGreaterThanOrEqual(pausedAt);
    expect(session.getState().connection.phase).toBe('recovering');
    await vi.advanceTimersByTimeAsync(2500);
    expect(cam.opened.length).toBe(2);
    expect(cam.opened[1]).toMatchObject({ host: '192.168.2.1', port: 9004 });
    expect(enables(cam)).toHaveLength(3);
    video.on = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(session.getState().connection.phase).toBe('live');
    // Healthy again: no enable loop.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(enables(cam)).toHaveLength(3);

    stop();
    await session.disconnect();
    expect(session.getState().connection.phase).toBe('disconnected');
    expect(cam.dlEvents.listenerCount).toBe(0);
    expect(cam.bleEvents.listenerCount).toBe(0);
    expect(cam.closed).toContain(sid);
    expect(cam.bleConnectedId).toBeNull();
    expect(session.video).toEqual({ kind: 'none' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for on-camera approval and answers the 0x07/0x46 request', async () => {
    const cam = fakeCamera({ pairing: 'approve' });
    const session = new NativeCameraSession(cam.deps);
    const done = session.connect(TARGET);
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.getState().connection).toMatchObject({ phase: 'authorizing', detail: 'Approve this phone on the camera screen' });
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    const ack = cam.bleWrites.find((f) => f.cmdSet === 0x07 && f.cmdId === 0x46);
    expect(ack).toMatchObject({ seq: 0x1234, flags: 0xc0 });
    expect(session.getState().connection.phase).toBe('live-start');
    await session.disconnect();
  });

  it('fails with operator copy when the phone cannot join the camera Wi-Fi', async () => {
    const cam = fakeCamera({ join: { joined: false, outcome: 'user-denied' } });
    const session = new NativeCameraSession(cam.deps);
    const done = session.connect(TARGET);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    const c = session.getState().connection;
    expect(c.phase).toBe('failed');
    expect(c.error).toMatch(/cancelled/i);
    expect(cam.opened).toHaveLength(0);
    expect(cam.dlEvents.listenerCount).toBe(0);
    expect(cam.bleEvents.listenerCount).toBe(0);
  });

  it('skips the BLE Wi-Fi handoff for a saved camera with a stored password', async () => {
    const cam = fakeCamera();
    cam.saved.set(`cam-1/${SSID}`, PASSWORD);
    const savedCamera: SavedCamera = { id: 'cam-1', name: 'Pocket 4', model: 'osmo-pocket-4', path: { kind: 'softap', ssid: SSID } };
    const session = new NativeCameraSession(cam.deps);
    const done = session.connect(savedCamera);
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    const ble = cam.bleWrites.map((f) => (f.cmdSet << 8) | f.cmdId);
    expect(ble).not.toContain(0x0707);
    expect(ble).not.toContain(0x070e);
    expect(cam.wifi.join).toHaveBeenCalledWith(SSID, PASSWORD, expect.anything());
    expect(session.getState().connection.phase).toBe('live-start');
    await session.disconnect();
  });

  it('sends controls through core builders and settles on the camera ACK', async () => {
    const cam = fakeCamera();
    const session = new NativeCameraSession(cam.deps);
    const done = session.connect(TARGET);
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    const before = cam.dumlSent.length;
    const iso = session.control.setIso('auto');
    await vi.advanceTimersByTimeAsync(50);
    await iso;
    const rec = session.control.startRecording();
    await vi.advanceTimersByTimeAsync(50);
    await rec;
    const sent = cam.dumlSent.slice(before).map(opcode);
    expect(sent).toContain(0x022a);
    expect(sent).toContain(0x0202);

    // Stick: 25 Hz while held, one centre on release.
    const t0 = cam.dumlSent.length;
    session.gimbal.drive(0.5, 0);
    await vi.advanceTimersByTimeAsync(400);
    session.gimbal.drive(0, 0);
    const sticks = cam.dumlSent.slice(t0).filter((s) => s.frame.cmdSet === 0x04 && s.frame.cmdId === 0x01);
    expect(sticks.length).toBeGreaterThanOrEqual(9);
    expect(sticks.length).toBeLessThanOrEqual(12);
    const last = sticks[sticks.length - 1].frame.payload;
    expect([last[0] | (last[1] << 8), last[4] | (last[5] << 8)]).toEqual([1024, 1024]);
    await vi.advanceTimersByTimeAsync(200);
    expect(cam.dumlSent.slice(t0).filter((s) => s.frame.cmdSet === 0x04 && s.frame.cmdId === 0x01).length).toBe(sticks.length);

    await expect(session.media.download('x')).rejects.toThrow(/not available/);
    await session.disconnect();
    expect(cam.wifi.leave).toHaveBeenCalledWith(SSID);
  });
});

// Additive (server mode): the session's timers on a switchable clock. RN pauses JS timers in the
// background on Android; server mode moves them onto a native heartbeat (`./clock.ts`).
describe('NativeCameraSession on a switchable clock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const keepalives = (cam: ReturnType<typeof fakeCamera>) =>
    cam.bleWrites.filter((f) => f.cmdSet === 0x00 && f.cmdId === 0x2b && f.payload[0] === 0x01 && f.payload[1] === 0x01).length;

  it('connects exactly as before, then keeps its heartbeat on ticks while global timers stand still', async () => {
    const cam = fakeCamera();
    const clock = new SwitchableClock({
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (t) => clearTimeout(t),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (t) => clearInterval(t),
    });
    const session = new NativeCameraSession({ ...cam.deps, clock });
    const done = session.connect(TARGET);
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    expect(session.getState().connection.phase).toBe('live-start');
    expect(enables(cam)).toHaveLength(1);

    // Foreground: 1 Hz BLE keepalive from the global timers.
    const k0 = keepalives(cam);
    await vi.advanceTimersByTimeAsync(3000);
    expect(keepalives(cam) - k0).toBeGreaterThanOrEqual(2);

    // Serving in the background: timers move to the tick source.
    let onTick: (() => void) | null = null;
    clock.useTicks({
      subscribe: (cb) => {
        onTick = cb;
        return () => {
          onTick = null;
        };
      },
    });
    expect(clock.ticking).toBe(true);
    // Global timers fire but nothing of the session's is on them any more.
    const k1 = keepalives(cam);
    await vi.advanceTimersByTimeAsync(5000);
    expect(keepalives(cam)).toBe(k1);

    // The native heartbeat (10 Hz) drives the overdue keepalive at once, then 1 Hz.
    for (let i = 0; i < 50; i++) {
      await vi.advanceTimersByTimeAsync(100);
      onTick!();
    }
    const k2 = keepalives(cam);
    expect(k2 - k1).toBeGreaterThanOrEqual(5);
    expect(k2 - k1).toBeLessThanOrEqual(6);

    // Back in the foreground: the global timers own them again; ticks are ignored.
    clock.useTicks(null);
    expect(onTick).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    expect(keepalives(cam) - k2).toBeGreaterThanOrEqual(2);
    // Never a second connect enable from moving clocks.
    expect(enables(cam).length).toBeGreaterThanOrEqual(1);

    await session.disconnect();
    expect(clock.pending).toBe(0);
  });
});

// Additive (media): the listing sequence, `/v2` fetches through the file store, and the return
// to live view, against the Nano manifest fixture.
describe('NativeCameraSession media', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const fixture = new Uint8Array(
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../../../../Tests/OpenPocketViewCoreTests/Fixtures/nano-manifest.bin')),
  );

  function mediaCamera() {
    const cam = fakeCamera();
    const send = cam.datalink.sendDuml;
    cam.datalink.sendDuml = (sid, bytes) => {
      send(sid, bytes);
      const f = decodeFrame(bytes)?.frame;
      if (!f || f.cmdSet !== 0x00 || f.cmdId !== 0x26 || f.payload[1] !== 0x00) return;
      const counter = f.payload[4];
      const emit = (payload: number[] | Uint8Array, at: number) =>
        setTimeout(() => cam.dlEvents.emit('onDuml', { sessionId: sid, bytes: encodeFrame(makeFrame({ sender: 0x01, receiver: 0x02, seq: 1, flags: 0xc0, cmdSet: 0x00, cmdId: 0x27, payload })) }), at);
      // Real chunks stay under the DUML length field: 800 bytes each.
      if (counter === 2) for (let o = 0, n = 0; o < fixture.length; o += 800, n++) emit(concat([0x4a, 0x01, 0, 0, 2, 0, n, 0, 0, 0], fixture.subarray(o, o + 800)), 60 + n * 5);
      emit([0x4a, 0x03, 0, 0, counter, 0, 0, 0, 0, 0], 300);
    };
    const files = new Map<string, number>();
    const fetched: string[] = [];
    const mediaFiles = {
      existing: (area: string, path: string) => (files.has(`${area}:${path}`) ? { uri: `file:///${area}/${path}`, size: files.get(`${area}:${path}`)! } : null),
      download: vi.fn(async (url: string, area: string, path: string, options?: { onProgress?: (d: number, t: number) => void }) => {
        fetched.push(url);
        // The Nano lists on the internal store: storage=0 answers 404.
        if (url.includes('storage=0')) throw new Error('UnableToDownload: status 404');
        // Originals answer whole (at least the listed size); thumbnails and proxies are small.
        const size = path.includes('/files/') ? 8_000_000_000 : 4_000;
        options?.onProgress?.(size / 2, size);
        options?.onProgress?.(size, size);
        files.set(`${area}:${path}`, size);
        return { uri: `file:///${area}/${path}`, size };
      }),
      remove: (area: string, path: string) => void files.delete(`${area}:${path}`),
    };
    return { cam, files, fetched, mediaFiles };
  }

  it('lists through playback, fetches thumbnails over /v2 store by store, and resumes live once', async () => {
    const { cam, fetched, mediaFiles } = mediaCamera();
    const session = new NativeCameraSession({ ...cam.deps, mediaFiles });
    let sid: string | null = null;
    cam.dlEvents.addListener('onState', ((e: { sessionId: string }) => (sid = e.sessionId)) as Handler);
    const video = { on: true };
    const stop = startCameraTraffic(cam, () => sid, video);
    const done = session.connect(TARGET);
    await vi.advanceTimersByTimeAsync(5000);
    await done;

    const listing = session.media.list();
    await vi.advanceTimersByTimeAsync(15000);
    const items = await listing;
    expect(items).toHaveLength(34);
    expect(items[0].fileName).toBe('DJI_20260814125250_0034_D.MP4');
    expect(items[0].originalUrl).toBe('http://192.168.2.1/v2?storage=1&path=DCIM/DJI_001/DJI_20260814125250_0034_D.MP4');
    const asked = cam.dumlSent.map(opcode);
    expect(asked).toContain(0x020c);
    const lists = cam.dumlSent.filter((s) => opcode(s) === 0x0026).map((s) => `${s.frame.payload[1]}:${s.frame.payload[4]}`);
    // SD list, trigger, internal list; the empty SD answer is asked once more while playback holds.
    expect(lists).toEqual(['0:1', '4:1', '0:2', '0:1', '4:1']);

    const thumb = session.media.thumbnail!(items[0].id);
    await vi.advanceTimersByTimeAsync(10);
    expect(await thumb).toBe('file:///cache/cam-1/thumbs/DCIM_DJI_001_DJI_20260814125250_0034_D.MP4.jpg');
    expect(fetched).toEqual(['http://192.168.2.1/v2?storage=1&path=MISC/THM/DJI_001/DJI_20260814125250_0034_D.scr']);

    const progress: number[] = [];
    const uri = await session.media.download(items[0].id, (p) => progress.push(p.bytesDone));
    expect(uri).toBe('file:///document/cam-1/files/DCIM_DJI_001_DJI_20260814125250_0034_D.MP4');
    expect(progress.length).toBeGreaterThan(0);

    const play = await session.media.preparePlayback!(items[1].id);
    expect(play.rendition).toBe('low-res');
    expect(play.uri.endsWith('DCIM_DJI_001_DJI_20260814122657_0033_D.mp4')).toBe(true);

    const enablesBefore = enables(cam).length;
    const resume = session.media.resumeLive();
    await vi.advanceTimersByTimeAsync(4000);
    await resume;
    expect(cam.dumlSent.filter((s) => opcode(s) === 0x020c && s.frame.payload[3] === 0x00).length).toBeGreaterThanOrEqual(1);
    expect(enables(cam).length - enablesBefore).toBe(1);
    stop();
    await session.disconnect();
  });
});

describe('NativeCameraSession recovery while the app is away (upstream SessionRecoveryEpisode pause)', () => {
  type Recovering = { lastTarget: unknown; recoverSession(why: string): Promise<void> };

  it('holds a recovery in the background and runs it once on return', async () => {
    const cam = fakeCamera();
    const session = new NativeCameraSession(cam.deps);
    const connect = vi.spyOn(session, 'connect').mockResolvedValue(undefined);
    (session as unknown as Recovering).lastTarget = TARGET;
    session.holdRecovery(true);
    await (session as unknown as Recovering).recoverSession('camera Wi-Fi lost');
    await (session as unknown as Recovering).recoverSession('datalink rejoin failed');
    expect(connect).not.toHaveBeenCalled();
    session.holdRecovery(false);
    await Promise.resolve();
    expect(connect).toHaveBeenCalledTimes(1);
    session.holdRecovery(false);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('does not count an attempt that failed after the app left', async () => {
    const cam = fakeCamera();
    const session = new NativeCameraSession(cam.deps);
    const r = session as unknown as Recovering;
    r.lastTarget = TARGET;
    // Each attempt fails; the first fails after the app went to the background.
    const connect = vi.spyOn(session, 'connect').mockImplementation(async () => {
      if (connect.mock.calls.length === 1) session.holdRecovery(true);
    });
    const failLive = vi.spyOn(session as unknown as { failLive(f: unknown): Promise<void> }, 'failLive').mockResolvedValue(undefined);
    await r.recoverSession('camera Wi-Fi lost');
    expect(connect).toHaveBeenCalledTimes(1);
    session.holdRecovery(false); // the retired attempt runs again: still the first of two
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    await r.recoverSession('camera Wi-Fi lost'); // second of two
    expect(connect).toHaveBeenCalledTimes(3);
    await r.recoverSession('camera Wi-Fi lost'); // budget spent
    expect(connect).toHaveBeenCalledTimes(3);
    expect(failLive).toHaveBeenCalledTimes(1);
  });

  it('a drop while recording carries the take copy through the recovery (OpenCine 385565c0)', async () => {
    const cam = fakeCamera();
    const session = new NativeCameraSession(cam.deps);
    const r = session as unknown as Recovering & { wasRecording: boolean };
    r.lastTarget = TARGET;
    r.wasRecording = true;
    const phases: (boolean | undefined)[] = [];
    const connect = vi.spyOn(session, 'connect').mockImplementation(async () => {
      phases.push((session as unknown as { connectFromRecovery: boolean }).connectFromRecovery);
    });
    const failLive = vi.spyOn(session as unknown as { failLive(f: unknown): Promise<void> }, 'failLive');
    await r.recoverSession('camera Wi-Fi lost');
    await r.recoverSession('camera Wi-Fi lost');
    expect(connect).toHaveBeenCalledTimes(2);
    expect(phases).toEqual([true, true]);
    connect.mockRestore();
    r.wasRecording = false;
    await r.recoverSession('camera Wi-Fi lost'); // two of two spent
    expect(failLive).toHaveBeenCalledTimes(1);
    const c = session.getState().connection;
    expect(c.phase).toBe('failed');
    expect(c.error).toMatch(/didn't come back after 2 tries and may still be recording/);
    expect(c.error).not.toMatch(/restart|off and on/i);
    // The operator's own connect starts over: no take copy for a new camera.
    await session.disconnect();
    expect((session as unknown as { recoveryAttempts: { cameraRecording: boolean } }).recoveryAttempts.cameraRecording).toBe(false);
  });

  it('forgets a held recovery when the operator disconnects', async () => {
    const cam = fakeCamera();
    const session = new NativeCameraSession(cam.deps);
    const connect = vi.spyOn(session, 'connect').mockResolvedValue(undefined);
    (session as unknown as Recovering).lastTarget = TARGET;
    session.holdRecovery(true);
    await (session as unknown as Recovering).recoverSession('camera Wi-Fi lost');
    await session.disconnect();
    session.holdRecovery(false);
    await Promise.resolve();
    expect(connect).not.toHaveBeenCalled();
  });
});

