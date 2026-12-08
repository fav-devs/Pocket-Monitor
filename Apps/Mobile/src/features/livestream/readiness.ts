import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type { CameraSession } from '@/camera/session';
import type { CameraState } from '@/camera/types';
import { ELIGIBILITY_COPY } from '@/core/streaming/copy';
import { serverProblem } from '@/core/streaming/destination';
import { streamService } from '@/core/streaming/presets';
import { useStreamKeys } from './keyStore';
import { eligibilityOf, sourceUnavailable } from './liveStream';
import { useLiveStreamSettings } from './settings';

/**
 * Why Go live cannot start with the current camera and settings, as a short caption, or null.
 * The order is the operator's: the camera first, then the source, then the key.
 */
export function goLiveBlocker(session: CameraSession, state: CameraState): string | null {
  const eligibility = eligibilityOf(state);
  if (eligibility !== 'allowed') return ELIGIBILITY_COPY[eligibility].short;
  const settings = useLiveStreamSettings.getState();
  const unavailable = sourceUnavailable(settings.source, session, state);
  if (unavailable) return unavailable.replace(/\.$/, '');
  const preset = streamService(settings.serviceId);
  const keys = useStreamKeys.getState();
  const key = keys.keys[preset.id];
  if (key === 'unavailable') return 'Unlock this phone';
  if (key !== 'saved') return 'Add a stream key';
  if (preset.requiresServerEntry && serverProblem(preset, keys.servers[preset.id]) !== null) return 'Add the server';
  return null;
}

/** Whether the saved server for the chosen service sends in the clear (`rtmp://`). */
export function plainServerChosen(): boolean {
  const preset = streamService(useLiveStreamSettings.getState().serviceId);
  const server = preset.requiresServerEntry ? useStreamKeys.getState().servers[preset.id] : preset.serverURL;
  return !!server && /^rtmp:\/\//i.test(server.trim());
}

/** The start and stop confirmations, opened from the monitor, the Live pill or Settings. */
export const useLiveStreamConfirm = create<{ open: 'start' | 'stop' | null }>(() => ({ open: null }));

export const askGoLive = () => useLiveStreamConfirm.setState({ open: 'start' });
export const askEndStream = () => useLiveStreamConfirm.setState({ open: 'stop' });
export const closeLiveStreamConfirm = () => useLiveStreamConfirm.setState({ open: null });

/** Seconds since `since`, ticking once a second while it is set. */
export function useElapsedSeconds(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);
  return since === null ? 0 : Math.max(0, Math.floor((now - since) / 1000));
}
