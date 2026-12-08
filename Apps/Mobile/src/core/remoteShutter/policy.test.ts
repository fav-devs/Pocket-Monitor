import { describe, expect, it } from 'vitest';
import { RemoteShutterDebounce, remoteShutterCommandForKey, remoteShutterShouldArm, remoteShutterTarget } from './policy';

// Rules from OpenCine MonitorRemoteShutterTest.kt / MonitorRemoteShutterPolicy (A2-32).
describe('remote shutter', () => {
  const armed = { enabled: true, liveViewFront: true, cameraLive: true, foreground: true };

  it('arms only when opted in with the live view in front and nothing pending', () => {
    expect(remoteShutterShouldArm(armed)).toBe(true);
    expect(remoteShutterShouldArm({ ...armed, enabled: false })).toBe(false);
    expect(remoteShutterShouldArm({ ...armed, liveViewFront: false })).toBe(false);
    expect(remoteShutterShouldArm({ ...armed, cameraLive: false })).toBe(false);
    expect(remoteShutterShouldArm({ ...armed, foreground: false })).toBe(false);
    expect(remoteShutterShouldArm({ ...armed, recordPending: true })).toBe(false);
    expect(remoteShutterShouldArm({ ...armed, confirmationOpen: true })).toBe(false);
  });

  it('maps a command to the recording state it asks for', () => {
    expect(remoteShutterTarget('toggle', false)).toBe(true);
    expect(remoteShutterTarget('toggle', true)).toBe(false);
    expect(remoteShutterTarget('start', true)).toBeNull();
    expect(remoteShutterTarget('start', false)).toBe(true);
    expect(remoteShutterTarget('stop', false)).toBeNull();
    expect(remoteShutterTarget('stop', true)).toBe(false);
  });

  it('takes the media and volume keys and nothing else', () => {
    expect(remoteShutterCommandForKey('AudioVolumeUp')).toBe('toggle');
    expect(remoteShutterCommandForKey('MediaPlayPause')).toBe('toggle');
    expect(remoteShutterCommandForKey('MediaRecord')).toBe('start');
    expect(remoteShutterCommandForKey('MediaStop')).toBe('stop');
    expect(remoteShutterCommandForKey('Enter')).toBeNull();
    expect(remoteShutterCommandForKey(' ')).toBeNull();
  });

  it('counts one press per 0.6 s', () => {
    const d = new RemoteShutterDebounce();
    expect(d.accept(1000)).toBe(true);
    expect(d.accept(1300)).toBe(false);
    expect(d.accept(1599)).toBe(false);
    expect(d.accept(1600)).toBe(true);
    d.reset();
    expect(d.accept(1700)).toBe(true);
  });
});
