import { describe, expect, it } from 'vitest';
import { RECORDING_PROBE_MS, RecoveryAttempts, SessionRecoveryCopy } from './sessionRecovery';

/** OpenCine `385565c0` `SessionRecoveryEpisodeTests` (#429), on Pocket Monitor's attempt count. */
describe('RecoveryAttempts', () => {
  it('a camera refusing a session while recording holds without spending the budget', () => {
    const a = new RecoveryAttempts(2);
    a.noteDrop(true);
    expect(a.cameraRecording).toBe(true);
    for (let i = 0; i < 10; i += 1) {
      expect(a.begin()).toBe(true);
      expect(a.settle('refusedWhileRecording')).toEqual({ kind: 'probe', afterMs: RECORDING_PROBE_MS });
    }
    expect(RECORDING_PROBE_MS).toBe(5000);
    expect(a.used).toBe(0);
    expect(a.held).toBe(true);
    // The take ends: the next attempt opens the session.
    expect(a.begin()).toBe(true);
    expect(a.settle('restored')).toEqual({ kind: 'done' });
    expect(a.cameraRecording).toBe(false);
    expect(a.used).toBe(0);
  });

  it('the budget runs again when the camera stops answering that it records', () => {
    const a = new RecoveryAttempts(2);
    a.noteDrop(false);
    expect(a.cameraRecording).toBe(false);
    a.begin();
    a.settle('refusedWhileRecording');
    expect(a.cameraRecording).toBe(true);
    // Out of range now: no answer at all, so attempts count.
    a.begin();
    expect(a.settle('failed')).toEqual({ kind: 'retry' });
    expect(a.held).toBe(false);
    a.begin();
    expect(a.settle('failed')).toEqual({ kind: 'operator' });
    expect(a.begin()).toBe(false);
  });

  it('recording at the drop shows the copy, but an unanswered dial still counts', () => {
    const a = new RecoveryAttempts(2);
    a.noteDrop(true);
    a.begin();
    expect(a.settle('failed')).toEqual({ kind: 'retry' });
    a.noteDrop(false);
    expect(a.cameraRecording).toBe(true);
    a.begin();
    expect(a.settle('failed')).toEqual({ kind: 'operator' });
    expect(a.cameraRecording).toBe(true);
  });

  it('refunds an attempt that cannot count and starts over on reset', () => {
    const a = new RecoveryAttempts(2);
    a.begin();
    a.refund();
    expect(a.used).toBe(0);
    a.refund();
    expect(a.used).toBe(0);
    a.noteDrop(true);
    a.begin();
    a.reset();
    expect(a.used).toBe(0);
    expect(a.cameraRecording).toBe(false);
  });
});

describe('SessionRecoveryCopy (recording)', () => {
  it('names the take on the card and never advises a power cycle', () => {
    expect(SessionRecoveryCopy.retryingTitle(true)).toBe('Connection lost while recording');
    expect(SessionRecoveryCopy.retryingTitle(false)).toBe('Reconnecting');
    expect(SessionRecoveryCopy.retryingRecordingDetail(true)).toBe('Camera still rolling. Reconnects when the take ends.');
    expect(SessionRecoveryCopy.retryingRecordingDetail(false)).toBe('Camera still rolling.');
    const spent = SessionRecoveryCopy.spentWhileRecording('Pocket 3', 2);
    expect(spent).toBe("Pocket 3 didn't come back after 2 tries and may still be recording. Retry when it is back in range.");
    expect(SessionRecoveryCopy.spentWhileRecording(' ', 1)).toMatch(/^The camera didn't come back after 1 try/);
    expect(spent).not.toMatch(/off and on|restart/i);
  });

  it('says the camera is still recording after the monitor closed', () => {
    expect(SessionRecoveryCopy.stillRecordingNotice('ZR')).toBe('ZR is still recording.');
    expect(SessionRecoveryCopy.stillRecordingNotice(' ')).toBe('The camera is still recording.');
  });
});
