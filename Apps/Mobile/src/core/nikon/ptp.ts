/**
 * PTP and PTP/IP codes for Nikon Z bodies. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/PTPOperation.swift`, `PTPIPPacket.swift`,
 * `PTPEvent.swift` (Apache-2.0, cb2c865). Names mirror upstream (and libgphoto2's `PTP_OC_*` /
 * `PTP_DPC_NIKON_*` symbols). Only the subset Pocket Monitor uses is listed.
 */

/** PTP/IP packet type codes (CIPA DC-005). */
export const PtpIpPacketType = {
  initCommandRequest: 1,
  initCommandAck: 2,
  initEventRequest: 3,
  initEventAck: 4,
  initFail: 5,
  operationRequest: 6,
  operationResponse: 7,
  event: 8,
  startData: 9,
  data: 0x0a,
  cancel: 0x0b,
  endData: 0x0c,
  /** Liveness ping: an unanswered probe lets the body close the session. Header only. */
  probeRequest: 0x0d,
  probeResponse: 0x0e,
} as const;

export type PtpIpPacketTypeCode = (typeof PtpIpPacketType)[keyof typeof PtpIpPacketType];

/** PTP data phase of an operation request. */
export const PtpDataPhase = {
  noDataOrDataIn: 1,
  dataOut: 2,
  dataIn: 3,
} as const;
export type PtpDataPhaseCode = (typeof PtpDataPhase)[keyof typeof PtpDataPhase];

export const PtpOp = {
  getDeviceInfo: 0x1001,
  openSession: 0x1002,
  closeSession: 0x1003,
  getStorageIDs: 0x1004,
  getStorageInfo: 0x1005,
  getObjectHandles: 0x1007,
  getObjectInfo: 0x1008,
  getThumb: 0x100a,
  deleteObject: 0x100b,
  initiateCapture: 0x100e,
  getDevicePropDesc: 0x1014,
  getDevicePropValue: 0x1015,
  setDevicePropValue: 0x1016,
  getPartialObject: 0x101b,
  changeCameraMode: 0x90c2,
  getVendorPropCodes: 0x90ca,
  deviceReady: 0x90c8,
  getEvent: 0x90c7,
  startLiveView: 0x9201,
  endLiveView: 0x9202,
  changeAfArea: 0x9205,
  initiateCaptureRecInMedia: 0x9207,
  startMovieRecInCard: 0x920a,
  endMovieRec: 0x920b,
  getLiveViewImageEx: 0x9428,
  changeApplicationMode: 0x9435,
  getVendorCodes: 0x9439,
  getDevicePropDescEx: 0x943a,
  getDevicePropValueEx: 0x943b,
  setDevicePropValueEx: 0x943c,
  confirmPairing: 0x935a,
  getPairingInfo: 0x952b,
} as const;

export const PtpResponse = {
  ok: 0x2001,
  deviceBusy: 0x2019,
  accessDenied: 0x2013,
  sessionAlreadyOpen: 0x201e,
  hardwareError: 0xa001,
  invalidStatus: 0xa004,
  notLiveView: 0xa00b,
} as const;

/** Nikon device property codes (subset). 4-byte `0x0001_Dxxx` codes use the `...Ex` operations. */
export const NikonProp = {
  batteryLevel: 0x5001,
  whiteBalance: 0x5005,
  fNumber: 0x5007,
  exposureProgramMode: 0x500e,
  exposureBiasCompensation: 0x5010,
  acPower: 0xd101,
  movieRecProhibitionCondition: 0xd0a4,
  movieRecordScreenSize: 0xd0a0,
  movieFileType: 0xd0af,
  movieISOAutoControl: 0xd0ad,
  liveViewProhibitionCondition: 0xd1a4,
  liveViewImageSize: 0xd1ac,
  liveViewImageCompression: 0xd1bc,
  movieShutterSpeed: 0xd1a8,
  movieFNumber: 0xd1a9,
  movieExposureIndex: 0xd1aa,
  movieFocusMode: 0xd1fa,
  applicationMode: 0xd1f0,
  movieWBColorTemp: 0xd21a,
  movieWhiteBalance: 0xd23a,
  movieShutterMode: 0x0001_d074,
  movieShutterAngle: 0x0001_d075,
} as const;

export const PtpEventCode = {
  objectAdded: 0x4002,
  devicePropChanged: 0x4006,
  captureComplete: 0x400d,
  movieRecordInterrupted: 0xc105,
  movieRecordComplete: 0xc108,
  movieRecordStarted: 0xc10a,
} as const;

/** PTP/IP TCP port Nikon Z bodies listen on. */
export const PTPIP_PORT = 15740;
/** Canonical PTP/IP protocol version `0x00010000`. */
export const PTPIP_PROTOCOL_VERSION = 0x0001_0000;
/** The camera's own access point address on Nikon Z bodies. */
export const NIKON_ACCESS_POINT_HOST = '192.168.1.1';

/** The standard read operation for a property: 2-byte codes `GetDevicePropValue`, 4-byte `...Ex`. */
export function readOperationFor(property: number): number {
  return property <= 0xffff ? PtpOp.getDevicePropValue : PtpOp.getDevicePropValueEx;
}

/**
 * The write operation for a property. Ex-writing a 2-byte recording-format property makes a ZR
 * drop the connection (upstream `writeCameraProperty`), so only 4-byte codes use `...Ex`.
 */
export function writeOperationFor(property: number): number {
  return property <= 0xffff ? PtpOp.setDevicePropValue : PtpOp.setDevicePropValueEx;
}

export function responseName(code: number): string {
  for (const [name, value] of Object.entries(PtpResponse)) if (value === code) return name;
  return `0x${code.toString(16)}`;
}
