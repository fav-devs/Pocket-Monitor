/**
 * Camera level angles to physical down in Gyroflow's up/left/backward basis. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineGyro/GyroCameraGravity.swift` (Apache-2.0, cb2c865).
 */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Roll is positive with the camera's top leaning left; pitch positive lens-up. They are
 * independent projected inclinations, not Euler angles. Returns null when the hemispheres
 * disagree, both are at 90 degrees, or an input is missing.
 */
export function cameraDown(rollDegrees: number, pitchDegrees: number): Vec3 | null {
  if (!Number.isFinite(rollDegrees) || !Number.isFinite(pitchDegrees) || Math.abs(rollDegrees) > 360 || Math.abs(pitchDegrees) > 360) return null;
  const roll = (rollDegrees * Math.PI) / 180;
  const pitch = (pitchDegrees * Math.PI) / 180;
  const cr = Math.cos(roll);
  const cp = Math.cos(pitch);
  const eps = 1e-12;
  if (!(Math.abs(cr) > eps || Math.abs(cp) > eps)) return null;
  if (!(Math.abs(cr) <= eps || Math.abs(cp) <= eps || cr * cp >= 0)) return null;
  const hemisphere = Math.abs(cr) >= Math.abs(cp) ? cr : cp;
  const sign = hemisphere < 0 ? -1 : 1;
  const v = { x: -cr * cp * sign, y: Math.sin(roll) * cp * sign, z: Math.sin(pitch) * cr * sign };
  const n = Math.hypot(v.x, v.y, v.z);
  if (!(n > 0)) return null;
  return { x: v.x / n, y: v.y / n, z: v.z / n };
}

export function angleBetween(a: Vec3, b: Vec3): number {
  const dot = (a.x * b.x + a.y * b.y + a.z * b.z) / (Math.hypot(a.x, a.y, a.z) * Math.hypot(b.x, b.y, b.z));
  return Math.acos(Math.min(1, Math.max(-1, dot)));
}
