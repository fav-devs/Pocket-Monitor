import { DemoCameraSession } from '../demo/DemoCameraSession';
import type { CameraSession } from '../session';
import type { MultiviewCamera } from './types';

/**
 * Believable demo cameras, each with a test scene (web preview, demo mode). A phone stage takes the
 * first four; the web and desktop demo stage has eight slots, enough for 3 × 2 and 4 × 2.
 */
export const DEMO_MULTIVIEW_CAMERAS: MultiviewCamera[] = [
  { id: 'demo-mv-pocket-4-pro', name: 'Pocket 4 Pro', model: 'osmo-pocket-4-pro', demoScene: 'studio' },
  { id: 'demo-mv-pocket-3', name: 'Pocket 3', model: 'osmo-pocket-3', demoScene: 'skin' },
  { id: 'demo-mv-nano', name: 'Nano', model: 'osmo-nano', demoScene: 'night' },
  { id: 'demo-mv-pocket-4', name: 'Pocket 4', model: 'osmo-pocket-4', demoScene: 'bars' },
  { id: 'demo-mv-action-6', name: 'Action 6', model: 'osmo-action-6', demoScene: 'studio' },
  { id: 'demo-mv-pocket-3-b', name: 'Pocket 3 B', model: 'osmo-pocket-3', demoScene: 'night' },
  { id: 'demo-mv-pocket-4-b', name: 'Pocket 4 B', model: 'osmo-pocket-4', demoScene: 'skin' },
  { id: 'demo-mv-pocket-4-pro-b', name: 'Pocket 4 Pro B', model: 'osmo-pocket-4-pro', demoScene: 'bars' },
];

export function createDemoTileSession(camera: MultiviewCamera): CameraSession {
  return new DemoCameraSession(camera.model, { scene: camera.demoScene ?? 'studio' });
}
