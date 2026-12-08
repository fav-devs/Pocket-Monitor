/**
 * The stage monitor's rules around a member's own repair: when a repair may run at all, the
 * shared-network loss rule, and the address a removed camera leaves behind. Values and rules
 * only; the coordinator owns the clock and the sessions. Times are milliseconds.
 *
 * Source of truth (Apache-2.0): OpenCine `OpenCineAppKit/MultiviewCoordinator.swift`
 * (`monitorPreview`: foreground, 3 s after a return, no network scan, the app shows the picture,
 * the 45 s path-loss rule; `remove` / `add`: `removedAddress`) and the repair context
 * (`459f2b1c`, `c90c8770`, `a6043a80`).
 */

/** Repairs wait this long after the app returns to the foreground (pictures rebuild first). */
export const REPAIR_FOREGROUND_GRACE_MS = 3000;
/** This phone off the shared network this long while a member needs its picture: wait for the operator. */
export const PATH_LOSS_LIMIT_MS = 45_000;

export interface RepairGate {
  /** The app is in the foreground. */
  active: boolean;
  /** Milliseconds since the app last returned to the foreground (Infinity: never left). */
  sinceForegroundMs: number;
  closing: boolean;
  /** A network scan or another stage-wide step holds the radio. */
  busy?: boolean;
  /** The app shows this member's picture now (a hidden picture is not judged). */
  showsPicture?: boolean;
}

/** Whether a member's automatic repair may start now. */
export function repairAllowed(g: RepairGate): boolean {
  return g.active && g.sinceForegroundMs > REPAIR_FOREGROUND_GRACE_MS && !g.closing && !g.busy && g.showsPicture !== false;
}

export type PathVerdict = 'ready' | 'holding' | 'lost';

/**
 * This phone's hold on the shared network. While it is off the network a member's repair cannot
 * succeed, so repairs hold instead of spending the member's budget; past `limitMs` the member
 * waits for the operator ("Shared network unavailable"). `ready` null means the phone cannot
 * tell (a hotspot it hosts, a build without the reading): that counts as ready.
 */
export class PathLossClock {
  private lostAt: number | null = null;

  constructor(readonly limitMs = PATH_LOSS_LIMIT_MS) {}

  observe(ready: boolean | null, now: number): PathVerdict {
    if (ready !== false) {
      this.lostAt = null;
      return 'ready';
    }
    if (this.lostAt == null || now < this.lostAt) this.lostAt = now;
    return now - this.lostAt > this.limitMs ? 'lost' : 'holding';
  }

  reset(): void {
    this.lostAt = null;
  }
}

/**
 * The address a removed member's camera answered at, offered back only when the same camera is
 * added again: another camera opened there could be mistaken for it.
 */
export class AddressMemory {
  private readonly hosts = new Map<string, string>();

  remember(cameraId: string, host: string | undefined): void {
    if (host) this.hosts.set(cameraId, host);
  }

  /** The kept host for `cameraId` (once), else undefined. */
  take(cameraId: string): string | undefined {
    const host = this.hosts.get(cameraId);
    this.hosts.delete(cameraId);
    return host;
  }

  forget(cameraId: string): void {
    this.hosts.delete(cameraId);
  }
}

/** Another member already holds `host` (compared by the policy's host key). */
export function hostHeldElsewhere(host: string, mine: string, members: { id: string; host?: string }[], key: (a: string) => string = (a) => a): boolean {
  const k = key(host);
  return members.some((m) => m.id !== mine && !!m.host && key(m.host) === k);
}
