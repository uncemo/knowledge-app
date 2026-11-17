import type { MapCamera } from '../mapTypes';

/** Vertical field of view, degrees. */
export const FOV = 50;
export const PITCH_MAX = 1.45;
/** The map is a landscape: never look at it edge-on or from below. */
export const PITCH_MIN = 0.35;
/** The tilt the map opens at and returns to when fitted. */
export const PITCH_DEFAULT = 1.0;
export const DIST_MIN = 40;
/** Turn per point dragged, radians. */
export const TURN_PER_PT = 0.006;

export type Vec3 = [number, number, number];

/** Where the camera sits for an orbit state. */
export function eyeOf(c: MapCamera): Vec3 {
  const cp = Math.cos(c.pitch);
  return [c.tx + c.dist * cp * Math.sin(c.yaw), c.ty + c.dist * Math.sin(c.pitch), c.tz + c.dist * cp * Math.cos(c.yaw)];
}

/** The camera's right and up directions on screen, in world space. */
export function screenAxes(c: MapCamera): { right: Vec3; up: Vec3 } {
  const right: Vec3 = [Math.cos(c.yaw), 0, -Math.sin(c.yaw)];
  const sp = Math.sin(c.pitch);
  const cp = Math.cos(c.pitch);
  const up: Vec3 = [-sp * Math.sin(c.yaw), cp, -sp * Math.cos(c.yaw)];
  return { right, up };
}

export function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** The smallest sphere-ish bound of the map: centre and radius (bubbles included). */
export function boundsOf(x: Float32Array, y: Float32Array, z: Float32Array, r: (i: number) => number, keep?: (i: number) => boolean) {
  const n = x.length;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let c = 0;
  for (let i = 0; i < n; i++) {
    if (keep && !keep(i)) continue;
    cx += x[i];
    cy += y[i];
    cz += z[i];
    c++;
  }
  if (!c) return { cx: 0, cy: 0, cz: 0, radius: 100 };
  cx /= c;
  cy /= c;
  cz /= c;
  // The radius that holds 97% of the pages: one far-off page must not make the whole map tiny.
  const d: number[] = [];
  for (let i = 0; i < n; i++) {
    if (keep && !keep(i)) continue;
    d.push(Math.hypot(x[i] - cx, y[i] - cy, z[i] - cz) + r(i));
  }
  d.sort((a, b) => a - b);
  const radius = Math.max(60, d[Math.min(d.length - 1, Math.floor(d.length * 0.97))]);
  return { cx, cy, cz, radius };
}

/** Distance at which a sphere of `radius` fills the view (the narrower of the two angles). */
export function fitDistance(radius: number, aspect: number) {
  const v = ((FOV / 2) * Math.PI) / 180;
  const h = Math.atan(Math.tan(v) * aspect);
  return (radius / Math.sin(Math.min(v, h))) * 1.02;
}

export function lerpCamera(a: MapCamera, b: MapCamera, t: number): MapCamera {
  // Turn the short way round.
  let dy = b.yaw - a.yaw;
  dy = ((((dy + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  return {
    tx: a.tx + (b.tx - a.tx) * t,
    ty: a.ty + (b.ty - a.ty) * t,
    tz: a.tz + (b.tz - a.tz) * t,
    // Distance moves in log space, so zooming feels even.
    dist: Math.exp(Math.log(a.dist) + (Math.log(b.dist) - Math.log(a.dist)) * t),
    yaw: a.yaw + dy * t,
    pitch: a.pitch + (b.pitch - a.pitch) * t,
  };
}

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
