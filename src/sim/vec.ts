// Tiny immutable-style 2D vector helpers. Plain objects keep the sim
// serializable (important for multiplayer later: state can be JSON'd).

export interface Vec2 {
  x: number;
  y: number;
}

export const v = (x = 0, y = 0): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
/** 2D cross product (z-component of the 3D cross). Sign tells left/right. */
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const len2 = (a: Vec2): number => a.x * a.x + a.y * a.y;
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const dist2 = (a: Vec2, b: Vec2): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const norm = (a: Vec2): Vec2 => {
  const l = len(a);
  return l > 1e-9 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};
export const fromAngle = (rad: number, mag = 1): Vec2 => ({ x: Math.cos(rad) * mag, y: Math.sin(rad) * mag });
export const angleOf = (a: Vec2): number => Math.atan2(a.y, a.x);
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const clampLen = (a: Vec2, max: number): Vec2 => {
  const l = len(a);
  return l > max ? scale(a, max / l) : a;
};
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Smallest signed difference between two angles, in (-PI, PI]. */
export const angleDiff = (a: number, b: number): number => {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
};

/**
 * Closest approach between a moving point and a static point.
 * Point p moves with velocity vel for t in [0, tMax]. Returns the time of
 * closest approach (clamped to the window) and the distance at that time.
 */
export function closestApproach(p: Vec2, vel: Vec2, target: Vec2, tMax: number): { t: number; d: number } {
  const rel = sub(target, p);
  const vv = len2(vel);
  let t = vv > 1e-12 ? dot(rel, vel) / vv : 0;
  t = clamp(t, 0, tMax);
  const at = add(p, scale(vel, t));
  return { t, d: dist(at, target) };
}

/**
 * Swept circle test: does a segment a->b come within radius r of point c?
 * Used for bullet-vs-tank hits so fast bullets can't tunnel through tanks.
 * Returns the fraction along the segment (0..1) of first contact, or -1.
 */
export function segmentCircleHit(a: Vec2, b: Vec2, c: Vec2, r: number): number {
  const d = sub(b, a);
  const f = sub(a, c);
  const A = dot(d, d);
  const B = 2 * dot(f, d);
  const C = dot(f, f) - r * r;
  if (C <= 0) return 0; // already overlapping at start
  if (A < 1e-12) return -1;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return -1;
  const t = (-B - Math.sqrt(disc)) / (2 * A);
  return t >= 0 && t <= 1 ? t : -1;
}
