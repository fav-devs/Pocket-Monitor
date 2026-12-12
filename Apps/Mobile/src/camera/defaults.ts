import { controlCapabilitiesFor, isOffered, isShown, vendorOfModel } from '@/core/cameras/capabilities';
import { LUNA_ULTRA, lunaOpticalZoomStops } from '@/core/insta360/lunaModel';
import { NIKON_APERTURES, NIKON_ISO_LADDER, NIKON_SHUTTER_DENOMS } from '@/core/nikon/properties';
import type { CameraCapabilities, CameraModelId, CameraState } from './types';

export const ISO_STEPS = [100, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1250, 1600, 2000, 2500, 3200, 4000, 5000, 6400];
export const SHUTTER_DENOMS = [8000, 6400, 5000, 4000, 3200, 2500, 2000, 1600, 1250, 1000, 800, 640, 500, 400, 320, 240, 200, 160, 120, 100, 60, 50, 48, 30, 25, 24];
const NIKON_ISO_STEPS = [...NIKON_ISO_LADDER];
export const EV_STEPS = [-3, -2.7, -2.3, -2, -1.7, -1.3, -1, -0.7, -0.3, 0, 0.3, 0.7, 1, 1.3, 1.7, 2, 2.3, 2.7, 3];

export function capabilitiesFor(model: CameraModelId): CameraCapabilities {
  if (vendorOfModel(model) !== 'dji') return otherVendorCapabilities(model);
  const hasGimbal = model.startsWith('osmo-pocket');
  return {
    zoom: model !== 'osmo-nano',
    gimbal: hasGimbal,
    tracking: hasGimbal,
    selfieFlip: hasGimbal,
    aperture: model === 'osmo-action-6',
    manualFocus: model !== 'osmo-nano',
    audioControls: true,
    media: true,
    timecode: model !== 'osmo-nano',
  };
}

/** Nikon and Insta360 bodies: the booleans follow the control table, which rides along. */
function otherVendorCapabilities(model: CameraModelId): CameraCapabilities {
  const c = controlCapabilitiesFor(model)!;
  return {
    zoom: isOffered(c.zoom),
    gimbal: isOffered(c.gimbal),
    tracking: isOffered(c.headTracking),
    selfieFlip: isOffered(c.gimbal) && model === 'insta360-luna-ultra',
    aperture: isOffered(c.iris),
    // Nikon focus is the AF mode drum (MF / AF-S / AF-C / AF-F), not a focus-distance slider.
    manualFocus: false,
    audioControls: isOffered(c.audio),
    media: isOffered(c.media),
    timecode: isShown(c.timecode),
    controls: c,
  };
}

export function zoomStopsFor(model: CameraModelId): { stops: number[]; max: number; opticalMax: number } {
  switch (model) {
    case 'osmo-pocket-4-pro':
      return { stops: [1, 3, 6, 12, 18], max: 18, opticalMax: 3 };
    case 'osmo-pocket-4':
      return { stops: [1, 2, 4], max: 4, opticalMax: 1 };
    case 'osmo-pocket-3':
      return { stops: [1, 2, 4], max: 4, opticalMax: 1 };
    case 'osmo-nano':
    case 'nikon-zr':
    case 'nikon-z':
      return { stops: [1], max: 1, opticalMax: 1 };
    case 'insta360-luna-ultra': {
      // The body's own presets and its 3x telephoto (OpenCine LunaModel, d547ac5c).
      const optical = lunaOpticalZoomStops(LUNA_ULTRA);
      return { stops: [...LUNA_ULTRA.zoomPresets], max: LUNA_ULTRA.maximumZoom, opticalMax: optical[optical.length - 1] };
    }
    default:
      return { stops: [1, 2], max: 2, opticalMax: 1 };
  }
}

export function modelDisplayName(model: CameraModelId): string {
  switch (model) {
    case 'osmo-pocket-3':
      return 'Osmo Pocket 3';
    case 'osmo-pocket-4':
      return 'Osmo Pocket 4';
    case 'osmo-pocket-4-pro':
      return 'Osmo Pocket 4 Pro';
    case 'osmo-nano':
      return 'Osmo Nano';
    case 'osmo-action-6':
      return 'Osmo Action 6';
    case 'nikon-zr':
      return 'Nikon ZR';
    case 'nikon-z':
      return 'Nikon Z camera';
    case 'insta360-luna-ultra':
      return 'Insta360 Luna Ultra';
    default:
      return 'Osmo camera';
  }
}

/** An empty, disconnected camera state. */
export function initialCameraState(model: CameraModelId = 'unknown'): CameraState {
  const base = djiInitialState(model);
  return vendorOfModel(model) === 'dji' ? base : vendorInitialState(model, base);
}

/** Nikon and Insta360 differences from the DJI starting state (until the body reports). */
function vendorInitialState(model: CameraModelId, s: CameraState): CameraState {
  if (model === 'insta360-luna-ultra') {
    return {
      ...s,
      gimbal: { ...s.gimbal, available: true },
      tracking: { ...s.tracking, available: true },
      format: { ...s.format, shootingModeOptions: ['video', 'photo', 'slow-motion', 'timelapse', 'hyperlapse', 'panorama'] },
    };
  }
  // Nikon movie mode: video only; ISO/shutter/iris ladders come from the shared picker fixture.
  return {
    ...s,
    exposure: {
      ...s.exposure,
      mode: 'manual',
      isoAuto: false,
      shutterAuto: false,
      isoOptions: NIKON_ISO_STEPS,
      shutterOptions: NIKON_SHUTTER_DENOMS,
      aperture: null,
      apertureOptions: [...NIKON_APERTURES],
    },
    whiteBalance: { ...s.whiteBalance, kelvinMin: 2500, kelvinMax: 10000, kelvinStep: 10 },
    format: { ...s.format, shootingModeOptions: ['video'], colorModeOptions: ['normal'], options: s.format.options.slice(0, 1) },
    focus: { ...s.focus, mode: 'afc' },
    gimbal: { ...s.gimbal, available: false },
    tracking: { ...s.tracking, available: false },
  };
}

function djiInitialState(model: CameraModelId): CameraState {
  const zoom = zoomStopsFor(model);
  return {
    identity: null,
    connection: {
      phase: 'idle',
      transport: 'none',
      linkBand: 'stable',
      signalBars: 0,
      videoFps: 0,
      videoKbps: 0,
      lastFrameAgeMs: 0,
    },
    recording: { recording: false, elapsedSec: 0, remainingSec: -1, countdown: null, capturingStill: false },
    exposure: {
      mode: 'auto',
      iso: null,
      isoAuto: true,
      isoOptions: ISO_STEPS,
      shutterDenom: null,
      shutterAuto: true,
      shutterOptions: SHUTTER_DENOMS,
      ev: 0,
      evOptions: EV_STEPS,
      meteredEv: null,
    },
    whiteBalance: {
      preset: 'auto',
      kelvin: null,
      tint: 0,
      kelvinMin: 2000,
      kelvinMax: 10000,
      kelvinStep: 100,
      tintMin: -10,
      tintMax: 10,
    },
    format: {
      shootingMode: 'video',
      shootingModeOptions: ['video', 'photo', 'slow-motion', 'timelapse', 'hyperlapse', 'panorama'],
      resolution: '4K',
      fps: 30,
      aspect: '16:9',
      options: [
        { resolution: '4K', width: 3840, height: 2160, fps: [24, 25, 30, 48, 50, 60, 100, 120], aspect: '16:9' },
        { resolution: '2.7K', width: 2688, height: 1512, fps: [24, 25, 30, 48, 50, 60], aspect: '16:9' },
        { resolution: '1080p', width: 1920, height: 1080, fps: [24, 25, 30, 48, 50, 60, 100, 120, 240], aspect: '16:9' },
      ],
      colorMode: 'normal',
      colorModeOptions: ['normal', 'hlg', 'dlog-m'],
      codec: 'h265',
      bitrate: 'high',
    },
    focus: { mode: 'afc', x: 0.5, y: 0.5, hasPoint: false, faceDetection: true },
    zoom: { factor: 1, stops: zoom.stops, min: 1, max: zoom.max, opticalMax: zoom.opticalMax },
    gimbal: {
      available: model.startsWith('osmo-pocket'),
      mode: 'follow',
      modeOptions: ['follow', 'tilt-locked', 'fpv'],
      speed: 'normal',
      face: 'front',
      yaw: 0,
      pitch: 0,
      roll: 0,
      lockedAllAxes: false,
      recentering: false,
      program: { status: 'idle', legSeconds: [4, 4], smoothness: 0, progress: 0 },
    },
    tracking: { available: model.startsWith('osmo-pocket'), status: 'idle' },
    power: {
      batteryPercent: -1,
      charging: false,
      docked: false,
      storageFreeMb: 0,
      storageTotalMb: 0,
      sdPresent: false,
      thermal: 'normal',
    },
    audio: {
      left: { rmsDb: -120, peakDb: -120 },
      right: { rmsDb: -120, peakDb: -120 },
      channel: 'stereo',
      source: 'internal',
      windReduction: false,
      directional: 'off',
      vocalBoost: false,
    },
    level: { roll: 0, pitch: 0 },
    capabilities: capabilitiesFor(model),
  };
}
