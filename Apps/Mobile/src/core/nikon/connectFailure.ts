/**
 * A failed Nikon connect, classified by its cause, and the headline the failure shows first.
 *
 * Ported from OpenCine `NikonConnectFailureIncident.swift` and `NikonIntegration.headline`
 * (Apache-2.0, 515ae5c4, 5f7db8af, 03d9fb80, d0e5070e). A cable attempt names the cable where a
 * missing, silent or dropped body reads differently over it.
 */

export type NikonConnectFailure =
  | 'rejectedInitiator'
  | 'busy'
  | 'connectionClosed'
  | 'timeout'
  | 'pairingUnavailable'
  | 'savedProfileRequired'
  | 'unreachable'
  | 'cameraSilent'
  | 'refused'
  | 'other';

export interface ConnectErrorShape {
  /** PtpIpConnectionError code where the error is one. */
  code?: 'initFailed' | 'timeout' | 'closed' | 'protocol';
  /** Init_Fail reason where the camera sent one. */
  initReason?: 'rejectedInitiator' | 'busy' | 'unspecified' | 'unknown';
  message: string;
  /** The camera had already acknowledged the session (a refusal later is not a pairing problem). */
  sessionOpen?: boolean;
}

export function classifyConnectFailure(e: ConnectErrorShape): NikonConnectFailure {
  if (e.code === 'initFailed') {
    if (e.initReason === 'rejectedInitiator') return 'rejectedInitiator';
    if (e.initReason === 'busy') return 'busy';
    return 'refused';
  }
  if (e.code === 'timeout') return e.sessionOpen ? 'timeout' : 'cameraSilent';
  if (e.code === 'closed') return 'connectionClosed';
  if (e.code === 'protocol') return 'unreachable';
  const m = e.message;
  if (/pair/i.test(m) && /not (allow|confirm)|refus|reject/i.test(m)) return 'savedProfileRequired';
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|unreachable|no route|not found|failed to connect|could not connect/i.test(m)) return 'unreachable';
  if (/refused/i.test(m)) return 'refused';
  if (/timed? ?out|did not answer/i.test(m)) return 'timeout';
  return 'other';
}

/** The cause at a glance, not one "Couldn't connect" for every cause. */
export function connectFailureHeadline(f: NikonConnectFailure, usb = false): string {
  switch (f) {
    case 'unreachable':
      return usb ? "The phone doesn't see the camera on USB" : 'Camera not found';
    case 'timeout':
    case 'cameraSilent':
      return usb ? "The camera didn't answer over USB" : "The camera didn't answer";
    case 'rejectedInitiator':
    case 'pairingUnavailable':
    case 'savedProfileRequired':
      return 'The camera refused the pairing';
    case 'busy':
      return 'Camera in use';
    case 'connectionClosed':
      return usb ? 'The camera dropped off USB' : 'The camera stopped responding';
    default:
      return usb ? "Couldn't open the camera over USB" : "Couldn't connect";
  }
}

/** What to do next, by cause (the message line under the headline). */
export function connectFailureHint(f: NikonConnectFailure): string {
  switch (f) {
    case 'unreachable':
    case 'timeout':
    case 'cameraSilent':
      return 'Join the camera Wi-Fi (or the same network), turn on Connect to smart device on the camera, then try again.';
    case 'rejectedInitiator':
    case 'pairingUnavailable':
    case 'savedProfileRequired':
      return 'Pair the phone from the camera menu, then try again.';
    case 'busy':
      return 'Close the other app using the camera, then try again.';
    case 'connectionClosed':
      return 'Check the camera is on and in range, then try again.';
    default:
      return 'Try again.';
  }
}
