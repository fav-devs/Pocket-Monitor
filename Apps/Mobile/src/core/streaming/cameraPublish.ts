/**
 * A camera's own livestream: the Osmo encodes 1080p itself and publishes it over RTMP while this
 * phone only provisions it over Bluetooth.
 *
 * Which bodies can: OpenCine `DJIStreamPublishing` (c2970bf8) and Core `CameraStreamPublishing`
 * (39c6c232). The order of the Bluetooth commands: OpenCine `DJICameraStreamPublisher` (e665a004),
 * proven on a Pocket 4 Pro on 2026-11-21: end any earlier livestream, livestream mode (`02/E1 1A`),
 * a 1 s settle, join the shared network (`07/47`, retried per `MulticamJoinPolicy`), configure the
 * address (`08/78`: version 00 on Pocket 3, the JSON form otherwise) and start (`02/8E`).
 *
 * Pocket Monitor gives the camera the service's own address, so the camera publishes straight to
 * the service (upstream relays the camera's stream through the phone instead; see
 * `docs/live-streaming.md`). The password and the stream key are never written to a log line.
 */
import { hex } from '../bytes';
import { LivestreamCommands, MulticamCommands, MulticamJoinPolicy, type LivestreamCodec } from '../commands/livestream';
import type { DumlFrame } from '../duml/frame';
import { type CameraModel, isPocket3, isPocket4Pro } from '../status/cameraModel';

export type CameraStreamCodec = 'h264' | 'hevc';

/** What a body can publish on its own (`CameraStreamPublishing`). */
export interface CameraStreamCapability {
  width: number;
  height: number;
  frameRates: number[];
  /** Preferred first. */
  codecs: CameraStreamCodec[];
  /** The published picture takes no monitor LUT (the camera refuses log in livestream mode). */
  takesLUT: boolean;
  /** Not yet confirmed on hardware. */
  experimental: boolean;
  /** `08/78` form: 0 is the Pocket 3 binary address, 1 the JSON settings. */
  configureVersion: 0 | 1;
}

const compact = (name: string) => name.toLowerCase().replace(/ /g, '');

/**
 * Pocket 4 Pro is proven on hardware; Pocket 4 and Pocket 3 follow the same captures but are
 * unconfirmed. Osmo Nano has no livestream mode; other bodies are not covered.
 */
export function cameraStreamCapability(model: CameraModel): CameraStreamCapability | null {
  const base = { width: 1920, height: 1080, frameRates: [25, 30], takesLUT: false };
  if (isPocket4Pro(model)) return { ...base, codecs: ['hevc', 'h264'], experimental: false, configureVersion: 1 };
  if (compact(model.name).includes('pocket4')) return { ...base, codecs: ['hevc', 'h264'], experimental: true, configureVersion: 1 };
  if (isPocket3(model)) return { ...base, codecs: ['h264'], experimental: true, configureVersion: 0 };
  return null;
}

/** The camera's frame rate for a request: the requested one when listed, else the best ≤ 30. */
export function cameraFrameRate(capability: CameraStreamCapability, requested: number | null | undefined): number {
  if (requested != null && capability.frameRates.includes(requested)) return requested;
  const under = capability.frameRates.filter((r) => r <= 30);
  return under.length ? Math.max(...under) : capability.frameRates.length ? Math.min(...capability.frameRates) : 30;
}

/** Bitrates the setup offers for the camera's own stream, kbps. 6000 is upstream's capture. */
export const CAMERA_STREAM_BITRATES_KBPS = [4000, 6000, 8000] as const;
export const CAMERA_STREAM_DEFAULT_KBPS = 6000;

export interface CameraLivestreamRequest {
  /** The full publish address, `<server>/<key>`. Secret. */
  url: string;
  frameRate: number;
  bitrateKbps: number;
  codec: CameraStreamCodec;
}

/** The shared network the camera joins to reach the service. Secret password. */
export interface CameraLivestreamNetwork {
  ssid: string;
  password: string;
}

export type CameraLivestreamFailure =
  /** A required command got no reply: the camera may need a hard restart. */
  | 'noReply'
  | 'prepareRefused'
  | 'joinRefused'
  | 'configureRefused'
  | 'startRefused'
  /** The address passes the 255 bytes the camera takes. */
  | 'addressTooLong'
  /** This body has no livestream mode. */
  | 'unsupported';

export class CameraLivestreamError extends Error {
  constructor(
    readonly failure: CameraLivestreamFailure,
    readonly reply?: number[],
  ) {
    super(`camera livestream: ${failure}${reply ? ` (${hex(reply)})` : ''}`);
  }
}

/** Builds the `08/78` frame for a request, or throws `addressTooLong`. */
export function cameraConfigureFrame(capability: CameraStreamCapability, request: CameraLivestreamRequest, seq: number): DumlFrame {
  const preset = LivestreamCommands.preset(cameraFrameRate(capability, request.frameRate), clampKbps(request.bitrateKbps));
  const codec: LivestreamCodec = request.codec === 'hevc' && capability.codecs.includes('hevc') ? 'HEVC' : 'AVC';
  try {
    return capability.configureVersion === 0
      ? LivestreamCommands.configureDirectURL(request.url, preset, seq)
      : LivestreamCommands.configureJSON(request.url, preset, codec, seq);
  } catch {
    throw new CameraLivestreamError('addressTooLong');
  }
}

const clampKbps = (kbps: number) => Math.max(500, Math.min(0xffff, Math.round(kbps)));

/** The Bluetooth link a livestream is provisioned over (the session's own BLE link). */
export interface CameraLivestreamLink {
  next(): number;
  /** Writes `frame` and resolves with the camera's reply to the same `cmdSet/cmdId`; rejects on timeout. */
  exchange(frame: DumlFrame, timeoutSeconds: number): Promise<DumlFrame>;
  sleep(seconds: number): Promise<void>;
  log?(line: string): void;
  /** Throws when the start was cancelled (the operator stopped, the camera dropped). */
  check?(): void;
}

/** The address with its key cut to the first 4 characters, for the log (upstream `redacted`). */
export function redactedAddress(url: string): string {
  const slash = url.lastIndexOf('/');
  if (slash < 0) return '****';
  return `${url.slice(0, slash + 1)}${url.slice(slash + 1, slash + 5)}****`;
}

/**
 * Asks the camera to join `network` and publish to `request.url`. Throws `CameraLivestreamError`;
 * the caller ends the stream with `endCameraLivestream` either way.
 */
export async function startCameraLivestream(
  capability: CameraStreamCapability,
  request: CameraLivestreamRequest,
  network: CameraLivestreamNetwork,
  link: CameraLivestreamLink,
): Promise<void> {
  const log = link.log ?? (() => {});
  const check = link.check ?? (() => {});
  // Built first, so an address the camera cannot take sends nothing.
  cameraConfigureFrame(capability, request, 0);
  MulticamCommands.join(network.ssid, network.password, 0); // validates (throws invalidInput)
  log(`livestream: start ${redactedAddress(request.url)}, ${cameraFrameRate(capability, request.frameRate)} fps, ${request.codec}`);

  const exchange = async (label: string, frame: DumlFrame, timeout: number): Promise<number[]> => {
    try {
      const reply = await link.exchange(frame, timeout);
      const payload = Array.from(reply.payload);
      log(`livestream: ${label} reply ${hex(payload)}`);
      return payload;
    } catch (e) {
      log(`livestream: ${label} no reply`);
      throw e;
    }
  };
  const required = async (label: string, frame: DumlFrame, timeout: number): Promise<number[]> => {
    try {
      return await exchange(label, frame, timeout);
    } catch (e) {
      if (e instanceof CameraLivestreamError) throw e;
      check();
      throw new CameraLivestreamError('noReply');
    }
  };

  // A livestream left over from an earlier session; no reply is needed.
  await exchange('end (cleanup)', LivestreamCommands.end(link.next()), 5).catch(() => {});
  check();

  const prepared = await required('livestream mode', LivestreamCommands.prepare(link.next()), 12);
  if (prepared[0] !== 0) throw new CameraLivestreamError('prepareRefused', prepared);
  await link.sleep(1);
  check();

  let lastReply: number[] | null = null;
  let joined = false;
  for (let attempt = 1; attempt <= MulticamJoinPolicy.maximumAttempts && !joined; attempt++) {
    // The request carries the password; only the reply is logged.
    let reply: number[];
    try {
      reply = await exchange(`join attempt ${attempt}`, MulticamCommands.join(network.ssid, network.password, link.next()), MulticamJoinPolicy.replyTimeoutSeconds);
    } catch {
      check();
      continue;
    }
    lastReply = reply;
    const decision = MulticamJoinPolicy.decision(reply, attempt);
    if (decision === 'connected') joined = true;
    else if (decision === 'retry') await link.sleep(MulticamJoinPolicy.retryDelaySeconds);
    else throw new CameraLivestreamError('joinRefused', reply);
    check();
  }
  if (!joined) throw lastReply ? new CameraLivestreamError('joinRefused', lastReply) : new CameraLivestreamError('noReply');

  const configured = await required('configure', cameraConfigureFrame(capability, request, link.next()), 12);
  if (configured[0] !== 0) throw new CameraLivestreamError('configureRefused', configured);
  check();

  const started = await required('start', LivestreamCommands.start(link.next()), 12);
  if (started[0] !== 0) throw new CameraLivestreamError('startRefused', started);
}

/** Ends the camera's livestream (6 s at most; the reply is not needed). True when it answered. */
export async function endCameraLivestream(link: CameraLivestreamLink): Promise<boolean> {
  try {
    const reply = await link.exchange(LivestreamCommands.end(link.next()), 6);
    link.log?.(`livestream: end reply ${hex(reply.payload)}`);
    return true;
  } catch {
    link.log?.('livestream: end no reply');
    return false;
  }
}
