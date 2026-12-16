// The static layer: concrete floor, slab joints, vignette, and walls with their
// shadows. Rendered once per (size, dpr, theme, walls) into an offscreen canvas.

import type { Rect } from '../sim/types';
import type { Theme } from './theme';

/** Tiny deterministic RNG so the floor texture never shimmers between rebuilds. */
function rng(seed: number) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface FloorSpec {
  pxSize: number; // backing-store size in device pixels
  scale: number; // device px per world unit
  margin: number; // world units of wall visible around the interior
  arena: number; // interior size in world units
  walls: Rect[];
  theme: Theme;
}

export function buildFloor(spec: FloorSpec): HTMLCanvasElement {
  const { pxSize, scale, margin, arena, walls, theme } = spec;
  const c = document.createElement('canvas');
  c.width = c.height = pxSize;
  const g = c.getContext('2d')!;
  g.setTransform(scale, 0, 0, scale, margin * scale, margin * scale);
  const hair = 1 / scale; // one device pixel, in world units
  const rand = rng(7);

  // Base concrete.
  g.fillStyle = theme.floor;
  g.fillRect(-margin, -margin, arena + margin * 2, arena + margin * 2);

  // Slabs: each 100-unit tile gets its own faint tone, like poured concrete.
  const tile = 100;
  g.fillStyle = theme.floorTone;
  for (let y = 0; y < arena; y += tile) {
    for (let x = 0; x < arena; x += tile) {
      g.globalAlpha = rand() * 0.28;
      g.fillRect(x, y, tile, tile);
    }
  }
  g.globalAlpha = 1;

  // Aggregate speckle.
  const specks = Math.round((arena * arena) / 260);
  for (let i = 0; i < specks; i++) {
    g.fillStyle = rand() < 0.5 ? theme.speckLight : theme.speckDark;
    const r = 0.6 + rand() * 1.1;
    g.fillRect(rand() * arena, rand() * arena, r, r);
  }

  // Expansion joints: a dark hairline with a light hairline beside it, so they read as grooves.
  g.lineWidth = Math.max(hair, 0.9);
  g.strokeStyle = theme.joint;
  g.beginPath();
  for (let p = tile; p < arena; p += tile) {
    g.moveTo(p, 0); g.lineTo(p, arena);
    g.moveTo(0, p); g.lineTo(arena, p);
  }
  g.stroke();
  g.strokeStyle = theme.speckLight;
  g.beginPath();
  for (let p = tile; p < arena; p += tile) {
    g.moveTo(p + 1.2, 0); g.lineTo(p + 1.2, arena);
    g.moveTo(0, p + 1.2); g.lineTo(arena, p + 1.2);
  }
  g.stroke();

  // Soft vignette, centred slightly toward the light so the far corner falls off more.
  const cx = arena * 0.46, cy = arena * 0.44;
  const vg = g.createRadialGradient(cx, cy, arena * 0.25, cx, cy, arena * 0.8);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, theme.vignette);
  g.fillStyle = vg;
  g.fillRect(-margin, -margin, arena + margin * 2, arena + margin * 2);

  // Wall shadows: light from the top-left, so shadows fall down and to the right.
  // shadowBlur/offset are in device pixels and ignore the transform.
  g.save();
  g.shadowColor = theme.wallShadow;
  g.shadowBlur = 18 * scale;
  g.shadowOffsetX = 7 * scale;
  g.shadowOffsetY = 9 * scale;
  g.fillStyle = theme.wall;
  for (const w of walls) g.fillRect(w.x, w.y, w.w, w.h);
  g.restore();
  // A tighter contact shadow right at the base.
  g.save();
  g.shadowColor = theme.wallShadow;
  g.shadowBlur = 3 * scale;
  g.shadowOffsetX = 1.5 * scale;
  g.shadowOffsetY = 2 * scale;
  g.fillStyle = theme.wall;
  for (const w of walls) g.fillRect(w.x, w.y, w.w, w.h);
  g.restore();

  // Wall bodies: flat top, then a bevel: edges facing the light catch it, the others don't.
  for (const w of walls) {
    g.fillStyle = theme.wall;
    g.fillRect(w.x, w.y, w.w, w.h);
    const inset = 5;
    if (w.w > inset * 2 && w.h > inset * 2) {
      g.fillStyle = theme.wallTop;
      g.fillRect(w.x + inset, w.y + inset, w.w - inset * 2, w.h - inset * 2);
    }
    const b = 2;
    g.fillStyle = theme.wallHi;
    g.fillRect(w.x, w.y, w.w, b); // top edge
    g.fillRect(w.x, w.y, b, w.h); // left edge
    g.fillStyle = theme.wallLo;
    g.fillRect(w.x, w.y + w.h - b, w.w, b); // bottom edge
    g.fillRect(w.x + w.w - b, w.y, b, w.h); // right edge
  }

  // The inner rim of the arena gets one crisp hairline so the playfield edge reads precisely.
  g.strokeStyle = theme.wallLo;
  g.lineWidth = hair * 1.5;
  g.strokeRect(0, 0, arena, arena);

  return c;
}
