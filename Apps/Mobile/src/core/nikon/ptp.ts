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
  getStorageIds: 0x1004,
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
  afDrive: 0x90c1,
  mfDrive: 0x9204,
  afDriveCancel: 0x9206,
  initiateCaptureRecInMedia: 0x9207,
  terminateCapture: 0x920c,
  getLiveViewCompressedSize: 0x9423,
  getEventEx: 0x941c,
  /** Power zoom lens drive: p1 1 start / 0 stop, p2 1 wide / 2 tele, p3 speed 0 to 10 (Nikon MTP spec). */
  powerZoomDrive: 0x9464,
  /** One Picture Control DataSet: p1 item, p2 0 current / 1 default, p3 0 photo / 1 video menu. */
  getPicCtrlData: 0x90cc,
  /** Every registered Picture Control: p1 0xFFFFFFFF, p2 0 photo / 1 video menu (Nikon MTP spec, ZR). */
  getPicCtrlDataList: 0x9443,
  /** The body's own focus shift / interval timer: p1 CaptureSort 1 interval, 2 focus shift. */
  initiateOpenCaptureV: 0x9445,
  terminateOpenCaptureV: 0x9446,
  getOpenCaptureInfo: 0x9447,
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

/**
 * PTP and Nikon response codes. Names mirror libgphoto2 (`PTP_RC_*`, `PTP_RC_NIKON_*`).
 * Access_Denied is 0x200F and Store_Not_Available 0x2013 (upstream c3bb4402 fixed the swap
 * this table once carried).
 */
export const PtpResponse = {
  ok: 0x2001,
  generalError: 0x2002,
  operationNotSupported: 0x2005,
  parameterNotSupported: 0x2006,
  devicePropNotSupported: 0x200a,
  storeFull: 0x200c,
  storeReadOnly: 0x200e,
  /** The camera's current state forbids the operation, or the property is Get only. Never busy. */
  accessDenied: 0x200f,
  /** The card is missing or initialising, or the battery is exhausted. */
  storeNotAvailable: 0x2013,
  /** Acquisition or AF is running: the only refusal worth retrying. */
  deviceBusy: 0x2019,
  invalidDevicePropFormat: 0x201b,
  invalidDevicePropValue: 0x201c,
  sessionAlreadyOpen: 0x201e,
  hardwareError: 0xa001,
  outOfFocus: 0xa002,
  changeCameraModeFailed: 0xa003,
  invalidStatus: 0xa004,
  shutterSpeedBulb: 0xa008,
  cameraModeNotAdjustFnumber: 0xa00a,
  notLiveView: 0xa00b,
  mfDriveStepEnd: 0xa00c,
  mfDriveStepInsufficiency: 0xa00e,
  noFullHDPresent: 0xa00f,
  storeError: 0xa021,
  storeUnformatted: 0xa022,
  bulbReleaseBusy: 0xa200,
  silentReleaseBusy: 0xa201,
  movieFrameReleaseBusy: 0xa202,
  shutterSpeedTime: 0xa204,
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
  // Wave 2 (OpenCine cb2c8653..09ac86b4). Cited as Nikon MTP spec (<body>); no SDK file is used here.
  focalLength: 0x5008,
  stillShutterSpeed: 0xd100,
  exposureIndexEx: 0xd0b4,
  /** Magnifier zoom-area width (UINT16); 0 is the entire display. */
  liveViewZoomArea: 0xd1bd,
  liveViewSelector: 0xd1a6,
  /** INT16 EV × 1000, +3 to −3 (video). Photo uses 0x5010. */
  movieExposureBiasCompensation: 0xd1ab,
  exposureEVStep: 0xd056,
  movieISOSensitivity: 0x0001_d09e,
  hiResZoom: 0x0001_d033,
  lensID: 0xd0e0,
  lensSort: 0xd0e1,
  lensFocalMin: 0xd0e3,
  lensFocalMax: 0xd0e4,
  lensApertureMin: 0xd0e5,
  lensApertureMax: 0xd0e6,
  /** UINT64 bitfield; bit 8 power zoom. */
  lensTypeML: 0xd0e7,
  movieFocusMeteringMode: 0xd1f8,
  movieAFSubjectDetection: 0x0001_d006,
  movieAFSpeed: 0xd17c,
  movieAFSpeedWhenToApply: 0xd17d,
  movieAFTrackingSensitivity: 0xd17e,
  recordTimeCodes: 0xd1fb,
  countUpMethod: 0xd1fc,
  timeCodeOrigin: 0xd1fd,
  dropFrame: 0xd1fe,
  userMode: 0xd0fc,
  focusMeteringMode: 0x501c,
  specialShootingMode: 0x0001_d002,
  extendedShutterSpeedsManual: 0xd16e,
  remainingExposureTime: 0xd0be,
  /** Video card slot (UINT8: 1 slot 1, 2 slot 2), not settable while recording. */
  movieRecordDestination: 0xd0a3,
  activePicCtrlItem: 0xd200,
  /** Video Picture Control (UINT16): the photo values plus 100 Same as photo. */
  movieActivePicCtrlItem: 0xd237,
} as const;

export const PtpEventCode = {
  objectAdded: 0x4002,
  devicePropChanged: 0x4006,
  captureComplete: 0x400d,
  captureSkip: 0xc103,
  movieRecordInterrupted: 0xc105,
  openCaptureComplete: 0xc10f,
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

const RESPONSE_NAMES: Record<number, string> = {
  [PtpResponse.accessDenied]: 'Access_Denied',
  [PtpResponse.storeNotAvailable]: 'Store_Not_Available',
  [PtpResponse.deviceBusy]: 'Device_Busy',
};

/** A response's name for diagnostics: the PTP spelling for the common refusals, else the table key. */
export function responseName(code: number): string {
  if (RESPONSE_NAMES[code]) return RESPONSE_NAMES[code];
  for (const [name, value] of Object.entries(PtpResponse)) if (value === code) return name;
  return `0x${code.toString(16)}`;
}
