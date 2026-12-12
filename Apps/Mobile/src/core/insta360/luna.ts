/**
 * Insta360 Luna Ultra commands, request bodies and reply parsers. Pure.
 *
 * Ported from OpenCine `Sources/Insta360Protocol/{LunaProtocol,LunaControl,LunaStatus}.swift`
 * (Apache-2.0, cb2c865). Evidence labels upstream: "Observed" bodies are byte-identical to a
 * captured official-app request; the rest are schema-backed. Bodies are kept byte-exact so the
 * camera sees what it already accepts. Credentials parsed here are never logged.
 */
import { concat, utf8Encode } from '../bytes';
import { pbBlob, pbDouble, pbFloat, pbInteger, pbSigned32, ProtoMessage, unzigzag32, varint } from './protobuf';
import { LunaProtocolError, Ucd2Frame, Ucd2Message, UCD2_TYPE_HEARTBEAT, UCD2_TYPE_MEDIA, UCD2_TYPE_MESSAGE } from './ucd2';

export const LunaCommand = {
  startLive: 1,
  stopLive: 2,
  takePicture: 3,
  startCapture: 4,
  stopCapture: 5,
  setOptions: 7,
  getOptions: 8,
  setPhotographyOptions: 9,
  getPhotographyOptions: 10,
  getFileExtra: 11,
  deleteFiles: 12,
  getFileList: 13,
  captureStatus: 15,
  getTimelapseOptions: 17,
  startTimelapse: 22,
  stopTimelapse: 23,
  getFileInfoList: 38,
  checkAuthorization: 39,
  execCmd: 81,
  requestAuthorization: 86,
  keyframe: 105,
  setWifiConnectionInfo: 112,
  setAccessCameraFileState: 118,
  setWifiMode: 147,
  darkEISStatus: 157,
  setAvailableWifi: 215,
  getCameraParamsJSON: 216,
  phoneInfo: 220,
  gimbalControl: 226,
  openTracking: 237,
  cancelTracking: 238,
  encryptionCapabilities: 240,
  keyExchange: 241,
} as const;

/** Photography option numbers (cmd 9/10). */
export const LunaPhotographyType = {
  sharpness: 6,
  exposureBias: 7,
  whiteBalance: 13,
  gammaMode: 18,
  stillExposure: 20,
  videoExposure: 21,
  videoISOTopLimit: 24,
  recordResolution: 31,
  fovType: 33,
  colorMode: 35,
  whiteBalanceKelvin: 39,
  photoResolution: 40,
  darkEIS: 42,
  flowStateLevel: 43,
  faceMetering: 46,
  zoomScale: 53,
  hdrSwitch: 63,
  iLogSwitch: 72,
  colorRecovery: 73,
  photoHDRType: 77,
  gimbalOptions: 91,
  gimbalStatus: 92,
  afMode: 93,
  afTrigger: 94,
  gimbalPanoType: 98,
  remainingTime: 99,
  iq3AMode: 100,
  gammaModeLevel: 104,
} as const;

/** Photography `FunctionMode` banks. Every captured SET used normal video (7). */
export const LunaFunctionMode = {
  timelapse: 2,
  normalImage: 6,
  normalVideo: 7,
  timeShift: 12,
  slowMotion: 21,
  pureVideo: 27,
  gimbalPanoImage: 67,
} as const;

export const LunaColorMode = { standard: 1, iLog: 2, vivid: 3, hdr: 4, dolbyVision: 5 } as const;
export type LunaColorModeValue = (typeof LunaColorMode)[keyof typeof LunaColorMode];
export const LUNA_COLOR_LABELS: Record<LunaColorModeValue, string> = { 1: 'Standard', 2: 'I-Log', 3: 'Vivid', 4: 'HDR', 5: 'Dolby Vision' };
/** The recording colours offered as choices, in drawer order. */
export const LUNA_RECORDING_COLORS: readonly LunaColorModeValue[] = [1, 2, 5];

export const LunaExposureProgram = { automatic: 0, isoPriority: 1, shutterPriority: 2, manual: 3, adaptive: 4, fullAuto: 5 } as const;
export const LunaGimbalAction = { move: 1, recenter: 2, flip: 3, setAngle: 5, getAngle: 6 } as const;
/** Official-app labels for option 91 field 4. */
export const LunaGimbalMode = { fpv: 1, rollLock: 2, rollAndTiltLock: 3, fpvVertical: 4, lock: 5, stabilizedVertical: 6 } as const;
export const LunaGimbalFollowSpeed = { slow: 1, medium: 2, fast: 3, sensitive: 4 } as const;
export const LunaAFMode = { single: 1, continuous: 3, productShowcase: 6 } as const;
export const LunaVideoSubMode = { normal: 0, timelapse: 2, timeShift: 4, slowMotion: 9, pureVideo: 11, none: 100 } as const;
export const LunaPhotoSubMode = { single: 0, gimbalPano: 8, none: 100 } as const;

export type LunaShootingMode = 'video' | 'timelapse' | 'timeShift' | 'slowMotion' | 'pureVideo' | 'photo' | 'pano';

export function shootingModeOf(photoSubMode?: number | null, videoSubMode?: number | null): LunaShootingMode | null {
  const p = photoSubMode ?? 100;
  const v = videoSubMode ?? 100;
  if (p === 100) return ({ 0: 'video', 2: 'timelapse', 4: 'timeShift', 9: 'slowMotion', 11: 'pureVideo' } as Record<number, LunaShootingMode>)[v] ?? null;
  if (v === 100) return p === 0 ? 'photo' : p === 8 ? 'pano' : null;
  return null;
}

export function functionModeOf(mode: LunaShootingMode): number {
  return {
    video: LunaFunctionMode.normalVideo,
    timelapse: LunaFunctionMode.timelapse,
    timeShift: LunaFunctionMode.timeShift,
    slowMotion: LunaFunctionMode.slowMotion,
    pureVideo: LunaFunctionMode.pureVideo,
    photo: LunaFunctionMode.normalImage,
    pano: LunaFunctionMode.gimbalPanoImage,
  }[mode];
}

export class LunaRequest {
  constructor(
    readonly code: number,
    readonly body: Uint8Array = new Uint8Array(),
    readonly requiresEncryption = false,
  ) {}

  message(identifier: number): Ucd2Message {
    if (identifier === 0) throw new LunaProtocolError('invalidIdentifier');
    return new Ucd2Message(this.code, identifier, this.body, 2, Ucd2Message.requestFlags);
  }

  plainFrame(identifier: number, sequence: number): Ucd2Frame {
    if (this.requiresEncryption) throw new LunaProtocolError('responseEncryptionMismatch');
    return Ucd2Frame.plain(UCD2_TYPE_MESSAGE, sequence, this.message(identifier).payload);
  }
}

export const LUNA_MODEL = 'Insta360 Luna Ultra';
export const LUNA_BLE_SERVICE_UUID = '0000BE80-0000-1000-8000-00805F9B34FB';
export const LUNA_BLE_WRITE_UUID = '0000BE81-0000-1000-8000-00805F9B34FB';
export const LUNA_BLE_NOTIFY_UUID = '0000BE82-0000-1000-8000-00805F9B34FB';
/** Conservative chunk size, not a measured hardware maximum. */
export const LUNA_BLE_WRITE_CHUNK = 206;
export const LUNA_HOST = '192.168.42.1';
export const LUNA_PORT = 6666;
export const LUNA_HEARTBEAT_MS = 2000;
export const LUNA_TCP_PREFACE = Uint8Array.from([0x11, 0, 0, 0, 6, 0, 0, 0xaf, 0xfa, 0xaf, 0xfa, 0xaf, 0xfa, 0xaf, 0xfa, 0xaf, 0xfa]);
export const LUNA_HKDF_SALT = utf8Encode('UCD2-ENCRYPT');
export const LUNA_HKDF_INFO = utf8Encode('AES-SESSION-KEY');
export const LUNA_SESSION_KEY_BYTES = 16;
/** Official-app shutter-SET ISO top limit (uint32 wrap of -3200); never shown as an ISO. */
export const LUNA_ISO_TOP_LIMIT = 4_294_964_096;
export const LUNA_MAX_ZOOM = 15;
/** Access state 5 = shooting view (also wakes the gimbal); 1 = album. */
export const LUNA_ACCESS_SHOOTING = 5;
export const LUNA_ACCESS_ALBUM = 1;

const validOptionNumbers = (numbers: readonly number[]) =>
  numbers.length > 0 && numbers.length <= 256 && numbers.every((n) => Number.isInteger(n) && n > 0 && n < 1 << 29);

function optionTypes(numbers: readonly number[], packed: boolean): Uint8Array {
  if (!validOptionNumbers(numbers)) throw new LunaProtocolError('malformedProtobuf');
  if (packed) return pbBlob(1, concat(...numbers.map((n) => varint(n))));
  return concat(...numbers.map((n) => pbInteger(1, n)));
}

const packedTypes = (types: readonly number[]) => {
  if (!validOptionNumbers(types)) throw new LunaProtocolError('malformedProtobuf');
  return pbBlob(1, concat(...types.map((n) => varint(n))));
};

/** `packed` matches the official app's GET bodies; the camera accepts both. */
export const getOptions = (numbers: readonly number[], encrypted = false, packed = false) =>
  new LunaRequest(LunaCommand.getOptions, optionTypes(numbers, packed), encrypted);

export const deviceInformationRequest = (encrypted = false, includeSerial = false) =>
  getOptions(includeSerial ? [48, 15, 30] : [48, 30], encrypted);

export const encryptionCapabilitiesRequest = new LunaRequest(LunaCommand.encryptionCapabilities);

function validatePublicKey(key: ArrayLike<number>) {
  let nonZero = false;
  for (let i = 1; i < key.length; i++) if (key[i] !== 0) nonZero = true;
  if (key.length !== 65 || key[0] !== 4 || !nonZero) throw new LunaProtocolError('invalidPublicKey');
}

/** Scheme 3 (P-256 ECDH, HKDF-SHA256, AES-128-GCM). The key is X9.63 uncompressed. */
export function keyExchangeRequest(publicKey: ArrayLike<number>): LunaRequest {
  validatePublicKey(publicKey);
  return new LunaRequest(LunaCommand.keyExchange, concat(pbInteger(1, 3), pbBlob(2, publicKey)));
}

/** PHONE_IOS (1) initiator; both identity fields are our own saved UUID, upper case. */
export function authorizationCheck(identity: string): LunaRequest {
  const encoded = utf8Encode(identity.toUpperCase());
  return new LunaRequest(LunaCommand.checkAuthorization, concat(pbBlob(1, encoded), pbInteger(2, 1), pbBlob(3, encoded)));
}

export const requestAuthorization = new LunaRequest(LunaCommand.requestAuthorization, Uint8Array.from([8, 1]));
/** Must travel encrypted: carries the camera's Wi-Fi credentials. */
export const wifiCredentialsRequest = new LunaRequest(LunaCommand.getOptions, Uint8Array.from([8, 36, 8, 37, 8, 43]), true);
export const captureStatusRequest = new LunaRequest(LunaCommand.captureStatus);
/** Captured preview profile: HEVC 1280x720 at 25 fps. Field meanings are not inferred. */
export const startLiveRequest = new LunaRequest(LunaCommand.startLive, Uint8Array.from([0x10, 1, 0x20, 0x80, 0xf7, 2, 0x38, 0x2b, 0x50, 0x0e, 0x60, 1]));
export const stopLiveRequest = new LunaRequest(LunaCommand.stopLive);
export const takePictureRequest = new LunaRequest(LunaCommand.takePicture);
export const startCaptureRequest = new LunaRequest(LunaCommand.startCapture, Uint8Array.from([8, 1]));
export const stopCaptureRequest = new LunaRequest(LunaCommand.stopCapture);
export const cancelTrackingRequest = new LunaRequest(LunaCommand.cancelTracking);
/** IFRAME_REQUEST: asks the encoder for a keyframe now. */
export const keyframeRequest = new LunaRequest(LunaCommand.keyframe);
export const timelapseOptionsRequest = new LunaRequest(LunaCommand.getTimelapseOptions, Uint8Array.from([8, 1]));

export function setPhotographyOptions(types: readonly number[], nested: ArrayLike<number>, mode = 7): LunaRequest {
  return new LunaRequest(LunaCommand.setPhotographyOptions, concat(packedTypes(types), pbBlob(2, nested), pbInteger(3, mode)));
}

export function getPhotographyOptions(types: readonly number[], mode = 7, packed = false): LunaRequest {
  return new LunaRequest(LunaCommand.getPhotographyOptions, concat(optionTypes(types, packed), pbInteger(2, mode)));
}

export function setDeviceOptions(types: readonly number[], nested: ArrayLike<number>): LunaRequest {
  return new LunaRequest(LunaCommand.setOptions, concat(packedTypes(types), pbBlob(2, nested)));
}

/**
 * Every official photography SET serialises a whole options message in field order with these
 * defaults present (20 = {}, 21 = {}, 31 = 1, 88 = 1); the camera applies only `types`.
 */
export function officialPhotographySet(types: readonly number[], fields: Map<number, Uint8Array>, functionMode = 7): LunaRequest {
  const all = new Map<number, Uint8Array>([
    [20, pbBlob(20, [])],
    [21, pbBlob(21, [])],
    [31, pbInteger(31, 1)],
    [88, pbInteger(88, 1)],
  ]);
  for (const [k, v] of fields) all.set(k, v);
  const nested = concat(...[...all.keys()].sort((a, b) => a - b).map((k) => all.get(k)!));
  return setPhotographyOptions(types, nested, functionMode);
}

/** Zero is explicit: firmware ignores an omitted value for some options but stores an explicit 0. */
export const setPhotographyValue = (type: number, value: number, functionMode = 7) =>
  officialPhotographySet([type], new Map([[type, pbInteger(type, value)]]), functionMode);

/** sint32 tenths of a stop, within +/-4. Photo mode also writes type 77 = 1. */
export function setExposureBias(stops: number, functionMode = 7): LunaRequest {
  if (!Number.isFinite(stops) || Math.abs(stops) > 4) throw new LunaProtocolError('malformedProtobuf');
  const tenths = Math.round(stops * 10);
  const fields = new Map<number, Uint8Array>();
  if (tenths !== 0) fields.set(7, pbSigned32(7, tenths));
  const types: number[] = [LunaPhotographyType.exposureBias];
  if (functionMode === LunaFunctionMode.normalImage) {
    types.push(LunaPhotographyType.photoHDRType);
    fields.set(77, pbInteger(77, 1));
  }
  return officialPhotographySet(types, fields, functionMode);
}

export const setColorMode = (mode: LunaColorModeValue, functionMode = 7) =>
  setPhotographyValue(LunaPhotographyType.colorMode, mode, functionMode);

export function setWhiteBalanceKelvin(kelvin: number, functionMode = 7): LunaRequest {
  if (!Number.isInteger(kelvin) || kelvin < 2000 || kelvin > 10000) throw new LunaProtocolError('malformedProtobuf');
  return setPhotographyValue(LunaPhotographyType.whiteBalanceKelvin, kelvin, functionMode);
}

/** Official auto WB: type 39 with the value omitted. */
export const setWhiteBalanceAuto = (functionMode = 7) =>
  officialPhotographySet([LunaPhotographyType.whiteBalanceKelvin], new Map(), functionMode);

/** 1x to 15x; the camera ignores values outside and ramps, so an early GET can read mid-ramp. */
export function setZoomScale(factor: number, functionMode = 7): LunaRequest {
  if (!(factor >= 1 && factor <= LUNA_MAX_ZOOM)) throw new LunaProtocolError('malformedProtobuf');
  return officialPhotographySet([LunaPhotographyType.zoomScale], new Map([[53, pbDouble(53, factor)]]), functionMode);
}

/** 1080p 240 (27) is Standard-only: the official app writes colour 35 = 1 with it. */
export function setRecordResolution(value: number, functionMode = 7): LunaRequest {
  if (!(value > 0)) throw new LunaProtocolError('malformedProtobuf');
  const types: number[] = [LunaPhotographyType.recordResolution, LunaPhotographyType.hdrSwitch];
  const fields = new Map([[31, pbInteger(31, value)]]);
  if (value === 27) {
    types.push(LunaPhotographyType.colorMode);
    fields.set(35, pbInteger(35, LunaColorMode.standard));
  }
  return officialPhotographySet(types, fields, functionMode);
}

/**
 * Exposure SET (field 21 with IQ_3A_MODE 100 = 2). Shutter priority and manual without an ISO
 * add the ISO top-limit sentinel (24); manual with an ISO must not (firmware 1.1.15 turns it
 * into shutter priority). Photo mode writes still (20) and video (21) exposure together.
 */
export function setVideoExposure(program: number, iso?: number | null, shutterSeconds?: number | null, functionMode = 7): LunaRequest {
  if (shutterSeconds != null && !(shutterSeconds > 0 && shutterSeconds <= 60)) throw new LunaProtocolError('malformedProtobuf');
  const parts: Uint8Array[] = [];
  if (program !== 0) parts.push(pbInteger(1, program));
  if (iso != null && iso > 0) parts.push(pbInteger(2, iso));
  if (shutterSeconds != null) parts.push(pbDouble(3, shutterSeconds));
  const exposure = concat(...parts);
  const fields = new Map<number, Uint8Array>([
    [21, pbBlob(21, exposure)],
    [100, pbInteger(100, 2)],
  ]);
  let types: number[] = [LunaPhotographyType.videoExposure, LunaPhotographyType.iq3AMode];
  const autoIso = program === LunaExposureProgram.shutterPriority || (program === LunaExposureProgram.manual && (iso ?? 0) === 0);
  if (autoIso) {
    types = [LunaPhotographyType.videoExposure, LunaPhotographyType.videoISOTopLimit, LunaPhotographyType.iq3AMode];
    fields.set(24, pbInteger(24, LUNA_ISO_TOP_LIMIT));
  }
  if (functionMode === LunaFunctionMode.normalImage) {
    types.unshift(LunaPhotographyType.stillExposure);
    fields.set(20, pbBlob(20, exposure));
  }
  return officialPhotographySet(types, fields, functionMode);
}

export const setManualExposure = (iso: number, shutterSeconds: number, functionMode = 7) =>
  setVideoExposure(LunaExposureProgram.manual, iso, shutterSeconds, functionMode);

export const setAFMode = (mode: number, functionMode = 7) => setPhotographyValue(LunaPhotographyType.afMode, mode, functionMode);
export const setFaceMetering = (on: boolean, functionMode = 7) =>
  setPhotographyValue(LunaPhotographyType.faceMetering, on ? 1 : 0, functionMode);

export const setGimbalFollowSpeed = (speed: number, functionMode = 7) =>
  officialPhotographySet([LunaPhotographyType.gimbalOptions], new Map([[91, pbBlob(91, pbInteger(2, speed))]]), functionMode);

export const setGimbalMode = (mode: number, functionMode = 7) =>
  officialPhotographySet([LunaPhotographyType.gimbalOptions], new Map([[91, pbBlob(91, pbInteger(4, mode))]]), functionMode);

function roi(values: readonly number[], firstField: number): Uint8Array {
  if (!values.every((v) => v >= 0 && v <= 1)) throw new LunaProtocolError('malformedProtobuf');
  return concat(...values.flatMap((v, i) => (v === 0 ? [] : [pbFloat(firstField + i, v)])));
}

/** AF trigger START with a preview-fraction ROI. */
export function setTapFocus(x: number, y: number, width = 0.15, height = 0.27, functionMode = 7): LunaRequest {
  const params = concat(pbInteger(1, 1), roi([x, y, width, height], 2));
  return officialPhotographySet([LunaPhotographyType.afTrigger], new Map([[94, pbBlob(94, params)]]), functionMode);
}

export function openTracking(x: number, y: number, width: number, height: number, timestampMs = Date.now()): LunaRequest {
  return new LunaRequest(LunaCommand.openTracking, concat(pbInteger(1, BigInt(Math.trunc(timestampMs))), roi([x, y, width, height], 2)));
}

/** The app serialises its cached device options (1 = 1, 5 = 48000, 42 = 1, 82 = 3) around the one field it sets. */
function officialDeviceSet(type: number, value: number): LunaRequest {
  const all = new Map<number, Uint8Array>([
    [1, pbInteger(1, 1)],
    [5, pbInteger(5, 48000)],
    [42, pbInteger(42, 1)],
    [82, pbInteger(82, 3)],
  ]);
  if (value !== 0) all.set(type, pbInteger(type, value));
  return setDeviceOptions([type], concat(...[...all.keys()].sort((a, b) => a - b).map((k) => all.get(k)!)));
}

export const setVideoSubMode = (mode: number) => officialDeviceSet(41, mode);
export const setPhotoSubMode = (mode: number) => officialDeviceSet(40, mode);

export function shootingModeRequest(mode: LunaShootingMode): LunaRequest {
  switch (mode) {
    case 'video':
      return setVideoSubMode(LunaVideoSubMode.normal);
    case 'timelapse':
      return setVideoSubMode(LunaVideoSubMode.timelapse);
    case 'timeShift':
      return setVideoSubMode(LunaVideoSubMode.timeShift);
    case 'slowMotion':
      return setVideoSubMode(LunaVideoSubMode.slowMotion);
    case 'pureVideo':
      return setVideoSubMode(LunaVideoSubMode.pureVideo);
    case 'photo':
      return setPhotoSubMode(LunaPhotoSubMode.single);
    case 'pano':
      return setPhotoSubMode(LunaPhotoSubMode.gimbalPano);
  }
}

function captureMode(mode: LunaShootingMode): number {
  return mode === 'timeShift' ? 4 : mode === 'slowMotion' ? 9 : 1;
}

/** The ExtraMetadata stub the official app sends on every stop. */
export const CAPTURE_STOP_METADATA = Uint8Array.from([
  0x6a, 0x02, 0x30, 0x01, 0x9a, 0x01, 0x00, 0xaa, 0x01, 0x00, 0xba, 0x01, 0x00, 0xd2, 0x01, 0x00, 0xe2, 0x02, 0x00, 0xba, 0x04, 0x00, 0x82,
  0x0a, 0x00,
]);

export function startCaptureFor(mode: LunaShootingMode): LunaRequest {
  if (mode === 'timelapse') return new LunaRequest(LunaCommand.startTimelapse, Uint8Array.from([8, 1]));
  return new LunaRequest(LunaCommand.startCapture, pbInteger(1, captureMode(mode)));
}

export function stopCaptureFor(mode: LunaShootingMode): LunaRequest {
  if (mode === 'timelapse') return new LunaRequest(LunaCommand.stopTimelapse, concat(pbInteger(1, 1), pbBlob(2, CAPTURE_STOP_METADATA)));
  return new LunaRequest(LunaCommand.stopCapture, concat(pbBlob(1, CAPTURE_STOP_METADATA), pbInteger(2, captureMode(mode))));
}

/** Mode 5 is the 360 gimbal pano; normal omits the field. */
export const takePicture = (mode = 0) => new LunaRequest(LunaCommand.takePicture, mode === 0 ? new Uint8Array() : pbInteger(1, mode));

export function deleteFiles(uri: string): LunaRequest {
  const encoded = utf8Encode(uri);
  if (encoded.length === 0 || encoded.length > 512) throw new LunaProtocolError('malformedProtobuf');
  return new LunaRequest(LunaCommand.deleteFiles, pbBlob(1, encoded));
}

/** Media type 2 video+photo, limit INT32_MAX, card location 2 (inner) or 3 (SD). */
export function fileListRequest(mediaType = 2, start = 0, count = 0x7fffffff, location = 2): LunaRequest {
  const parts = [pbInteger(1, mediaType)];
  if (start > 0) parts.push(pbInteger(2, start));
  parts.push(pbInteger(3, count), pbInteger(4, location));
  return new LunaRequest(LunaCommand.getFileList, concat(...parts));
}

export const setAccessCameraFileState = (state: number) => new LunaRequest(LunaCommand.setAccessCameraFileState, pbInteger(1, state));

/** Official 1 Hz poll: battery 11, storage 20, 85, screen battery 180. */
export const statusRequest = () => getOptions([11, 20, 85, 180], false, true);
export const shootingModeProbe = () => getOptions([41, 40, 65, 124, 132, 82, 135, 169, 173], false, true);
export const storageListRequest = () => getOptions([176, 177], false, true);
export const remainingTimeRequest = (functionMode = 7) => getPhotographyOptions([LunaPhotographyType.remainingTime], functionMode, true);

/** cmd 226. Stick axes are sint32 within +/-99; zero axes give an empty VirtualRC. */
export function gimbalControl(action: number, upDown = 0, leftRight = 0, field4?: number): LunaRequest {
  if (Math.abs(upDown) > 99 || Math.abs(leftRight) > 99) throw new LunaProtocolError('malformedProtobuf');
  const remote: Uint8Array[] = [];
  if (upDown !== 0) remote.push(pbSigned32(1, upDown));
  if (leftRight !== 0) remote.push(pbSigned32(2, leftRight));
  const parts = [pbInteger(1, action), pbBlob(2, concat(...remote))];
  if (field4 != null) parts.push(pbInteger(4, field4));
  return new LunaRequest(LunaCommand.gimbalControl, concat(...parts));
}

/** The official app sends field 4 = 4 on every stick move and release. */
const STICK_FIELD4 = 4;
export const gimbalMove = (upDown: number, leftRight: number) => gimbalControl(LunaGimbalAction.move, upDown, leftRight, STICK_FIELD4);
export const gimbalRecenterRequest = () => gimbalControl(LunaGimbalAction.recenter);
export const gimbalFlipRequest = () => gimbalControl(LunaGimbalAction.flip);
export const gimbalReleaseRequest = () => gimbalControl(LunaGimbalAction.move, 0, 0, STICK_FIELD4);
export const gimbalGetAngleRequest = () => new LunaRequest(LunaCommand.gimbalControl, pbInteger(1, LunaGimbalAction.getAngle));

export function gimbalSetAngle(pitch: number, yaw: number, roll = 0): LunaRequest {
  if (![pitch, yaw, roll].every(Number.isFinite)) throw new LunaProtocolError('malformedProtobuf');
  const angle = concat(
    ...([
      [1, roll],
      [2, pitch],
      [3, yaw],
    ] as const).flatMap(([f, v]) => (v === 0 ? [] : [pbFloat(f, v)])),
  );
  return new LunaRequest(LunaCommand.gimbalControl, concat(pbInteger(1, LunaGimbalAction.setAngle), pbBlob(5, angle)));
}

/** Shared UI sticks are -1..1; the VirtualRC saturates at +/-99. */
export function gimbalStick(pan: number, tilt: number): LunaRequest {
  const clamp = (v: number) => Math.min(1, Math.max(-1, v));
  return gimbalMove(Math.round(clamp(tilt) * 99), Math.round(clamp(pan) * 99));
}

export const heartbeat = (sequence: number) => Ucd2Frame.plain(UCD2_TYPE_HEARTBEAT, sequence);

// MARK: replies

export function encryptionSchemes(response: ArrayLike<number>): number[] {
  const result = new ProtoMessage(response).repeatedUnsigned(1, 32);
  if (result.length === 0) throw new LunaProtocolError('missingField', 1);
  return result;
}

/** Validates the success enum and the X9.63 encoding; the platform must still check the curve point. */
export function cameraPublicKey(response: ArrayLike<number>): Uint8Array {
  const m = new ProtoMessage(response);
  if (m.unsigned(1, 0) !== 1) throw new LunaProtocolError('keyExchangeRejected');
  const key = m.bytes(2);
  validatePublicKey(key);
  return key;
}

function responseOptions(response: ArrayLike<number>): ProtoMessage {
  const outer = new ProtoMessage(response);
  // Field 1 lists the returned option ids; success is the outer 200/500.
  outer.repeatedUnsigned(1, 256);
  return new ProtoMessage(outer.bytes(2));
}

export interface LunaDeviceInformation {
  model: string;
  firmware: string;
  serial: string | null;
}

export function deviceInformation(response: ArrayLike<number>): LunaDeviceInformation {
  const options = responseOptions(response);
  // Any Insta360 camera on BE80 answers; the caller decides which bodies it supports
  // (`identifyLuna`), so a refused camera can be named (OpenCine 7d54e830).
  const model = options.string(48);
  if (!model || utf8Encode(model).length > 128) throw new LunaProtocolError('unexpectedModel');
  const firmware = options.string(30);
  if (!firmware || utf8Encode(firmware).length > 128) throw new LunaProtocolError('invalidField', 30);
  let serial: string | null = null;
  const encoded = options.optionalBytes(15);
  if (encoded) {
    if (encoded.length === 0 || encoded.length > 128) throw new LunaProtocolError('invalidField', 15);
    serial = options.string(15);
  }
  return { model, firmware, serial };
}

export type LunaAuthorizationStatus = 'authorized' | 'approvalRequired';

export function authorizationStatus(response: ArrayLike<number>): LunaAuthorizationStatus {
  const v = new ProtoMessage(response).unsigned(1, 0);
  if (v === 0) return 'authorized';
  if (v === 1) return 'approvalRequired';
  throw new LunaProtocolError('unsupportedAuthorizationStatus');
}

/** After a successful reply to request 86: notification 8209 (observed) or 8228. */
export function validateAuthorizationNotification(message: Ucd2Message): void {
  if ((message.code !== 8209 && message.code !== 8228) || message.contentType !== 2 || message.reserved !== 0) {
    throw new LunaProtocolError('unexpectedResponse');
  }
  const body = new ProtoMessage(message.body);
  const result = body.unsigned(1, 0);
  const operation = body.unsigned(2, 0);
  if (operation !== 0 && operation !== 1) throw new LunaProtocolError('unexpectedAuthorizationOperation');
  if (result !== 0) throw new LunaProtocolError('authorizationRejected');
}

/** Redacted in every string form. Keep in memory only; the platform stores it securely. */
export class LunaWifiCredentials {
  constructor(
    readonly ssid: string,
    readonly password: string,
  ) {}
  toString() {
    return 'LunaWifiCredentials(<redacted>)';
  }
  toJSON() {
    return this.toString();
  }
}

/** Only pass a body whose outer response was authenticated for an encrypted request. */
export function wifiCredentials(response: ArrayLike<number>): LunaWifiCredentials {
  const wifi = new ProtoMessage(responseOptions(response).bytes(36), 1024);
  const ssid = wifi.bytes(1);
  const password = wifi.bytes(2);
  if (ssid.length < 1 || ssid.length > 32 || ssid.includes(0)) throw new LunaProtocolError('invalidField', 1);
  if (password.length < 8 || password.length > 64 || password.includes(0)) throw new LunaProtocolError('invalidField', 2);
  return new LunaWifiCredentials(wifi.string(1), wifi.string(2));
}

export interface LunaPhotographyReading {
  integers: Map<number, number>;
  blobs: Map<number, Uint8Array>;
  zoom: number | null;
  iso: number | null;
  shutterSeconds: number | null;
  exposureProgram: number | null;
}

function tryOr<T>(f: () => T, fallback: T): T {
  try {
    return f();
  } catch {
    return fallback;
  }
}

export function photographyReading(response: ArrayLike<number>): LunaPhotographyReading {
  const out: LunaPhotographyReading = { integers: new Map(), blobs: new Map(), zoom: null, iso: null, shutterSeconds: null, exposureProgram: null };
  const nested = new ProtoMessage(response).optionalBytes(2);
  if (!nested) return out;
  const options = new ProtoMessage(nested);
  for (const f of options.fields) {
    if (f.value.kind === 'unsigned') out.integers.set(f.number, Number(f.value.value));
    else if (f.value.kind === 'fixed64' && f.number === 53) out.zoom = tryOr(() => options.double(53), null);
    else if (f.value.kind === 'bytes') {
      out.blobs.set(f.number, f.value.bytes);
      if (f.number === 21) {
        const exposure = tryOr(() => new ProtoMessage((f.value as { bytes: Uint8Array }).bytes), null);
        if (exposure) {
          out.exposureProgram = tryOr(() => exposure.unsigned(1, 0), null);
          out.iso = tryOr(() => exposure.unsigned(2), null);
          out.shutterSeconds = tryOr(() => exposure.double(3), null);
        }
      }
    }
  }
  return out;
}

/** sint32 tenths of a stop (photography field 7). */
export const exposureBiasStops = (wire: number) => unzigzag32(wire) / 10;

export interface LunaBattery {
  percent: number;
  /** Non-zero reads as on an adapter. */
  powerType: number;
}

function battery(data: Uint8Array): LunaBattery {
  const m = new ProtoMessage(data);
  return { percent: m.unsigned(2, 0), powerType: m.unsigned(1, 0) };
}

export interface LunaStorage {
  /** 0 PASS, 1 NOCARD, 2 NOSPACE, 3 INVALID_FORMAT, 4 WP, 5 ERROR. */
  cardState: number;
  freeBytes: number;
  totalBytes: number;
  /** 2 inner, 3 SD. */
  location: number;
}

function storage(data: Uint8Array): LunaStorage {
  const m = new ProtoMessage(data);
  return { cardState: m.unsigned(1, 0), freeBytes: m.unsigned(2, 0), totalBytes: m.unsigned(3, 0), location: m.unsigned(4, 0) };
}

export interface LunaDeviceStatus {
  battery: LunaBattery | null;
  storage: LunaStorage | null;
  screenBattery: LunaBattery | null;
  photoSubMode: number | null;
  videoSubMode: number | null;
  shootingMode: LunaShootingMode | null;
}

/** Replies to `statusRequest` and `shootingModeProbe`. */
export function deviceStatus(response: ArrayLike<number>): LunaDeviceStatus {
  const outer = new ProtoMessage(response);
  outer.repeatedUnsigned(1, 256);
  const nested = outer.optionalBytes(2);
  const status: LunaDeviceStatus = { battery: null, storage: null, screenBattery: null, photoSubMode: null, videoSubMode: null, shootingMode: null };
  if (!nested) return status;
  const o = new ProtoMessage(nested);
  const u = (n: number) => (o.fields.some((f) => f.number === n) ? o.unsigned(n) : null);
  const b11 = o.optionalBytes(11);
  if (b11) status.battery = battery(b11);
  const b20 = o.optionalBytes(20);
  if (b20) status.storage = storage(b20);
  const b180 = o.optionalBytes(180);
  if (b180) status.screenBattery = battery(b180);
  status.photoSubMode = u(40);
  status.videoSubMode = u(41);
  status.shootingMode = shootingModeOf(status.photoSubMode, status.videoSubMode);
  return status;
}

/** Video-family `CameraCaptureState` values that mean a take is running (1 observed). */
export const LUNA_RECORDING_STATES = new Set([1, 2, 7, 12, 13, 17, 18, 20, 21, 22, 23, 24, 26, 29, 30]);

export interface LunaCaptureStatus {
  state: number;
  captureSeconds: number;
  submode: number;
  isRecording: boolean;
  isIdle: boolean;
}

function captureStatusOf(state: number, captureSeconds: number, submode: number): LunaCaptureStatus {
  return { state, captureSeconds, submode, isRecording: LUNA_RECORDING_STATES.has(state), isIdle: state === 0 };
}

/** cmd 15 reply: `{ status = 1 }`. */
export function captureStatus(response: ArrayLike<number>): LunaCaptureStatus {
  const m = new ProtoMessage(new ProtoMessage(response).optionalBytes(1) ?? []);
  return captureStatusOf(m.unsigned(1, 0), m.unsigned(2, 0), m.unsigned(10, 0));
}

/** Notification 8208 (different field numbers). */
export function captureStatusNotification(body: ArrayLike<number>): LunaCaptureStatus {
  const m = new ProtoMessage(body);
  return captureStatusOf(m.unsigned(1, 0), m.unsigned(2, 0), m.unsigned(7, 0));
}

/** cmd 226 reply. Degrees, yaw right / pitch up positive; proto3 omits zero floats. */
export interface LunaGimbalAngle {
  grf: number;
  roll: number;
  pitch: number;
  yaw: number;
}

export function gimbalAngle(response: ArrayLike<number>): LunaGimbalAngle {
  const m = new ProtoMessage(response);
  const f = (n: number) => (m.fields.some((x) => x.number === n) ? m.float(n) : 0);
  return { grf: m.unsigned(1, 0) | 0, roll: f(2), pitch: f(3), yaw: f(4) };
}

/** Deep Track result (media subtype 0x85): box in top-left preview fractions. */
export interface LunaTrackFrame {
  rawState: number;
  state: 'tracking' | 'lost' | 'idle' | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function trackFrame(data: ArrayLike<number>): LunaTrackFrame {
  const m = new ProtoMessage(data, 256, 32);
  const rawState = m.unsigned(2, 0);
  const box = new ProtoMessage(m.optionalBytes(4) ?? [], 64, 8);
  const v = (n: number) => tryOr(() => box.float(n), 0);
  const state = rawState === 2 ? 'tracking' : rawState === 3 ? 'lost' : rawState === 5 ? 'idle' : null;
  return { rawState, state, x: v(1), y: v(2), width: v(3), height: v(4) };
}

export const LUNA_MEDIA_HEVC = 0x20;
export const LUNA_MEDIA_TRACK = 0x85;

/** A media frame: subtype, an 8-byte LE counter (+40 per frame at 25 fps), then the bytes. */
export class LunaMediaPacket {
  readonly subtype: number;
  readonly timestamp: bigint;
  readonly bytes: Uint8Array;

  constructor(frame: Ucd2Frame) {
    if (frame.type !== UCD2_TYPE_MEDIA || !frame.isPlain) throw new LunaProtocolError('malformedMedia');
    const p = frame.payload;
    if (p.length < 9) throw new LunaProtocolError('malformedMedia');
    this.subtype = p[0];
    this.timestamp = new DataView(p.buffer, p.byteOffset + 1, 8).getBigUint64(0, true);
    this.bytes = p.slice(9);
    if (this.subtype === LUNA_MEDIA_HEVC && this.bytes.length === 0) throw new LunaProtocolError('malformedMedia');
  }

  get hevcAnnexB(): Uint8Array | null {
    return this.subtype === LUNA_MEDIA_HEVC ? this.bytes : null;
  }

  get trackFrame(): LunaTrackFrame | null {
    return this.subtype === LUNA_MEDIA_TRACK ? tryOr(() => trackFrame(this.bytes), null) : null;
  }
}

/** Unique string URIs anywhere in a file-list reply. */
export function fileListURIs(response: ArrayLike<number>): string[] {
  const uris: string[] = [];
  const collect = (m: ProtoMessage) => {
    for (const f of m.fields) {
      if (f.value.kind !== 'bytes') continue;
      const bytes = f.value.bytes;
      const text = tryOr(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes), null);
      if (text != null && text.includes('/')) uris.push(text);
      else {
        const nested = tryOr(() => new ProtoMessage(bytes), null);
        if (nested) collect(nested);
      }
    }
  };
  collect(new ProtoMessage(response));
  return [...new Set(uris)];
}
