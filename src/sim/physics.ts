import type { Bullet, Rect, World } from './types';
import { add, scale, type Vec2 } from './vec';
import { BULLET_RADIUS } from './constants';

/**
 * Segment vs axis-aligned rect, with the rect expanded by `radius` (Minkowski sum,
 * approximated as a bigger box — exact enough for small bullets).
 * "Slab method": intersect the segment's parameter range with each axis' slab.
 * Returns first-contact fraction in [0,1], or -1 for no hit.
 */
export function segmentRectHit(a: Vec2, b: Vec2, r: Rect, radius: number): number {
  const minX = r.x - radius, maxX = r.x + r.w + radius;
  const minY = r.y - radius, maxY = r.y + r.h + radius;
  const dx = b.x - a.x, dy = b.y - a.y;
  let tEnter = 0, tExit = 1;

  for (const [p, d, lo, hi] of [
    [a.x, dx, minX, maxX],
    [a.y, dy, minY, maxY],
  ] as const) {
    if (Math.abs(d) < 1e-12) {
      if (p < lo || p > hi) return -1; // parallel and outside the slab
    } else {
      let t0 = (lo - p) / d, t1 = (hi - p) / d;
      if (t0 > t1) [t0, t1] = [t1, t0];
      tEnter = Math.max(tEnter, t0);
      tExit = Math.min(tExit, t1);
      if (tEnter > tExit) return -1;
    }
  }
  return tEnter;
}

/** Push a circle out of a rect. Returns the corrected center (or the same one if no overlap). */
export function circleRectResolve(c: Vec2, radius: number, r: Rect): Vec2 {
  const cx = Math.max(r.x, Math.min(c.x, r.x + r.w));
  const cy = Math.max(r.y, Math.min(c.y, r.y + r.h));
  const dx = c.x - cx, dy = c.y - cy;
  const d2 = dx * dx + dy * dy;
  if (d2 >= radius * radius) return c;
  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    return { x: cx + (dx / d) * radius, y: cy + (dy / d) * radius };
  }
  // Center is inside the rect: push out along the shallowest axis.
  const left = c.x - r.x, right = r.x + r.w - c.x, top = c.y - r.y, bottom = r.y + r.h - c.y;
  const m = Math.min(left, right, top, bottom);
  if (m === left) return { x: r.x - radius, y: c.y };
  if (m === right) return { x: r.x + r.w + radius, y: c.y };
  if (m === top) return { x: c.x, y: r.y - radius };
  return { x: c.x, y: r.y + r.h + radius };
}

/**
 * Time (seconds) until a straight-moving bullet hits a wall, and where.
 * AIs use this to know a bullet's full future: it's a ray that ends at a wall.
 */
export function bulletWallImpact(world: World, b: Pick<Bullet, 'pos' | 'vel'>): { t: number; pos: Vec2 } {
  // Cast far enough to cross the whole arena.
  const horizon = (world.arena.size * 3) / Math.max(1e-6, Math.hypot(b.vel.x, b.vel.y));
  const end = add(b.pos, scale(b.vel, horizon));
  let best = 1;
  for (const w of world.arena.walls) {
    const t = segmentRectHit(b.pos, end, w, BULLET_RADIUS);
    if (t >= 0 && t < best) best = t;
  }
  const t = best * horizon;
  return { t, pos: add(b.pos, scale(b.vel, t)) };
}

/** Is a point (with a radius) overlapping any wall? */
export function overlapsWall(world: World, p: Vec2, radius: number): boolean {
  for (const w of world.arena.walls) {
    const q = circleRectResolve(p, radius, w);
    if (q.x !== p.x || q.y !== p.y) return true;
  }
  return false;
}
