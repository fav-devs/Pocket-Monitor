import { describe, expect, it } from 'vitest';
import type { DiscoveredCamera, SavedCamera } from '@/camera';
import { djiMultiviewPolicy } from '@/core/multicam';
import { addChoices, feedChoices } from './addChoices';

const network = { ssid: 'Studio', hotspot: false };
const saved = (id: string, model: SavedCamera['model'], path: SavedCamera['path']): SavedCamera => ({ id, name: id, model, path }) as SavedCamera;
const nearby = (id: string, model: DiscoveredCamera['model']): DiscoveredCamera => ({ id, name: id, model, rssi: -50, pairable: true, saved: false });
const policyAdmit = (c: { model: string }) => (djiMultiviewPolicy.qualification(c, false).kind === 'qualified' ? '' : 'Multiview preview is not available for this camera model yet.');

describe('addChoices', () => {
  it('lists saved cameras on the network first, then cameras to move, without stage members', () => {
    const groups = addChoices(
      [saved('a', 'osmo-pocket-3', { kind: 'station', ssid: 'Studio', host: '10.0.0.4' } as SavedCamera['path']), saved('b', 'osmo-nano', { kind: 'softap' } as SavedCamera['path'])],
      [nearby('c', 'osmo-pocket-4'), nearby('a', 'osmo-pocket-3'), nearby('d', 'osmo-pocket-4-pro')],
      network,
      ['d'],
    );
    expect(groups.onNetwork.map((c) => [c.camera.id, c.camera.path])).toEqual([['a', { kind: 'station', ssid: 'Studio', host: '10.0.0.4' }]]);
    expect(groups.toMove.map((c) => c.camera.id)).toEqual(['b', 'c']);
  });

  it('keeps a camera the policy refuses visible, last and blocked', () => {
    const groups = addChoices([], [nearby('x', 'osmo-action-6'), nearby('y', 'osmo-pocket-3')], network, [], policyAdmit);
    expect(groups.toMove.map((c) => [c.camera.id, !!c.blocked])).toEqual([
      ['y', false],
      ['x', true],
    ]);
    expect(groups.toMove[1].detail).toMatch(/Not supported$/);
  });
});

describe('feedChoices', () => {
  it('offers watchable hosts not already on the stage', () => {
    const hosts = [
      { id: 'svc/A', name: 'A', camera: 'Pocket 3', serviceType: 'svc', watchable: true },
      { id: 'svc/B', name: 'B', camera: '', serviceType: 'svc', watchable: true },
      { id: 'svc/C', name: 'C', camera: 'Nano', serviceType: 'svc', watchable: false },
      { id: 'svc/D', name: 'D', camera: 'Nano', serviceType: 'svc', watchable: true },
    ];
    const choices = feedChoices(hosts, ['svc/D']);
    expect(choices.map((c) => [c.camera.id, c.detail, c.camera.feed])).toEqual([
      ['svc/A', 'Pocket 3', { camera: 'Pocket 3' }],
      ['svc/B', 'Shared feed', { camera: undefined }],
    ]);
  });
});
