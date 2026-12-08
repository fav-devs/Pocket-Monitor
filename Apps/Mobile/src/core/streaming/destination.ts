/**
 * Where a live stream goes: an `rtmps://` server (or, for a Custom server only, a plain `rtmp://`
 * one) and the stream key that names the stream there.
 *
 * Port of OpenCine `OpenCineStreaming/StreamDestination.swift` (Apache-2.0, 2026-11-18/20). The key
 * is a secret: it is a field here only because the native publisher needs it; nothing in this file
 * formats it into text, and `describeDestination` leaves it out.
 */
import type { StreamServicePreset } from './presets';

export type StreamDestinationError =
  /** Not `rtmps://`. Plain `rtmp://` is refused unless the caller allows it; other schemes always. */
  | 'notRTMPS'
  /** No host, an invalid port or no application path. */
  | 'invalidServerURL'
  /** The key is empty after trimming. */
  | 'emptyKey'
  /** The key holds `://`: a whole address was pasted into the key field. */
  | 'keyLooksLikeURL';

export interface StreamDestination {
  host: string;
  port: number;
  /** The application path without outer slashes. May hold several segments. */
  app: string;
  /** The `tcUrl` of `connect`: scheme, host, port and application. Holds no key. */
  tcUrl: string;
  /** The address as entered, normalized (`scheme://authority/app`). Holds no key. */
  serverURL: string;
  /** The secret stream key. */
  streamKey: string;
  /** `true` for `rtmps://`; `false` only for a plain `rtmp://` address the caller allowed. */
  encrypted: boolean;
}

export type DestinationResult = { ok: true; destination: StreamDestination } | { ok: false; error: StreamDestinationError };

const isSpace = (c: string) => /\s/.test(c);

/**
 * Parses a pasted server address and key, trimming surrounding whitespace from both. `rtmps://`
 * defaults to port 443. With `allowsPlainRTMP` a plain `rtmp://` address is accepted too (port 1935
 * by default).
 */
export function parseDestination(serverURL: string, streamKey: string, allowsPlainRTMP = false): DestinationResult {
  const lowered = serverURL.trim().toLowerCase();
  if (allowsPlainRTMP && lowered.startsWith('rtmp://')) return parseWith(serverURL, streamKey, 'rtmp', 1935);
  return parseWith(serverURL, streamKey, 'rtmps', 443);
}

/** The destination for a preset: its fixed server, or the entered one when it asks for entry. */
export function destinationFor(preset: StreamServicePreset, enteredServerURL: string | null | undefined, streamKey: string): DestinationResult {
  const server = preset.requiresServerEntry ? enteredServerURL : preset.serverURL;
  if (!server) return { ok: false, error: 'invalidServerURL' };
  return parseDestination(server, streamKey, preset.allowsPlainRTMP);
}

/** Checks a server address alone (the key field may still be empty). */
export function serverProblem(preset: StreamServicePreset, enteredServerURL: string | null | undefined): StreamDestinationError | null {
  const result = destinationFor(preset, enteredServerURL, 'k');
  return result.ok ? null : result.error;
}

function parseWith(serverURL: string, streamKey: string, scheme: 'rtmp' | 'rtmps', defaultPort: number): DestinationResult {
  const fail = (error: StreamDestinationError): DestinationResult => ({ ok: false, error });
  const url = serverURL.trim();
  const prefix = `${scheme}://`;
  const lower = url.toLowerCase();
  if (!lower.startsWith(prefix)) {
    if (lower.startsWith('rtmp://') || lower.startsWith('rtmps://')) return fail('notRTMPS');
    return fail(url.includes('://') ? 'notRTMPS' : 'invalidServerURL');
  }
  const rest = url.slice(prefix.length);
  const slash = rest.indexOf('/');
  const authority = slash < 0 ? rest : rest.slice(0, slash);
  const path = (slash < 0 ? '' : rest.slice(slash)).replace(/^\/+|\/+$/g, '');
  const parsed = parseAuthority(authority, defaultPort);
  if (!parsed) return fail('invalidServerURL');
  if (!path || [...path].some(isSpace)) return fail('invalidServerURL');
  const key = streamKey.trim();
  if (!key) return fail('emptyKey');
  if (key.includes('://')) return fail('keyLooksLikeURL');
  const hostPart = parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host;
  return {
    ok: true,
    destination: {
      host: parsed.host,
      port: parsed.port,
      app: path,
      tcUrl: `${scheme}://${hostPart}:${parsed.port}/${path}`,
      serverURL: `${scheme}://${authority}/${path}`,
      streamKey: key,
      encrypted: scheme === 'rtmps',
    },
  };
}

function parseAuthority(authority: string, defaultPort: number): { host: string; port: number } | null {
  let host: string;
  let portText: string | null = null;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 0) return null;
    host = authority.slice(1, close);
    const after = authority.slice(close + 1);
    if (after) {
      if (!after.startsWith(':')) return null;
      portText = after.slice(1);
    }
  } else {
    const colon = authority.indexOf(':');
    if (colon >= 0) {
      host = authority.slice(0, colon);
      portText = authority.slice(colon + 1);
    } else {
      host = authority;
    }
  }
  if (!host || [...host].some((c) => isSpace(c) || c === '@')) return null;
  let port = defaultPort;
  if (portText !== null) {
    if (!/^\d+$/.test(portText)) return null;
    const value = Number(portText);
    if (value <= 0 || value > 0xffff) return null;
    port = value;
  }
  return { host, port };
}

/** A log-safe description: the server only, never the key. */
export function describeDestination(d: StreamDestination): string {
  return `StreamDestination(${d.tcUrl})`;
}

/**
 * The full publish address a camera is given (`<server>/<key>`), as Mimo and the camera's own
 * livestream mode take it. Secret: never log it.
 */
export function publishURL(d: StreamDestination): string {
  return `${d.serverURL}/${d.streamKey}`;
}

/**
 * Server text with every form of the key removed, so a server's refusal can reach the operator
 * (upstream `RTMPPublishSession.redacted`). Native redacts too; this is the second line.
 */
export function redactKey(text: string, key: string): string {
  if (!key) return text;
  const forms = [...new Set([key, encodeURIComponent(key)])].filter(Boolean).sort((a, b) => b.length - a.length);
  let out = text;
  for (const form of forms) {
    out = out.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[key]');
  }
  return out;
}
