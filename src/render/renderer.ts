// The arena renderer. Draws the world with interpolation between sim ticks, turns
// GameEvents into effects, and draws name tags / labels in crisp screen space.

import type { Game } from '../game';
import { BULLET_RADIUS, RESPAWN_TIME, SPAWN_PROTECTION, TANK_RADIUS, WALL_THICKNESS } from '../sim/constants';
import type { GameEvent, TankKind, World } from '../sim/types';
import { angleDiff, type Vec2 } from '../sim/vec';
import { Effects } from './effects';
import { buildFloor } from './floor';
import { addShadowPath, captureBase, drawTank, type TankPose } from './tank';
import { currentTheme } from '../ui/theme';
import { getTheme, tankPalette, type Theme } from './theme';

interface Pose { x: number; y: number; aim: number; heading: number; alive: boolean }
interface TankFx { recoil: number; odo: number; lx: number; ly: number }
interface BulletTrack { d: number; ang: number; vx: number; vy: number; kind: TankKind }

export interface FrameInfo {
  /** Draw the AI debug overlays. */
  debug: boolean;
  /** Simulated seconds that passed this frame (0 when paused). Drives effects. */
  simDt: number;
}

const TAU = Math.PI * 2;
const FONT = '600 11px Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_LABEL = '600 12px Inter, system-ui, -apple-system, "Segoe UI", sans-serif';

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  theme: Theme;
  /** CSS pixel size of the (square) canvas. */
  private side = 0;
  private dpr = 1;
  /** CSS px per world unit. */
  private scale = 1;
  private margin = WALL_THICKNESS;
  private floor: HTMLCanvasElement | null = null;
  private floorKey = '';
  private fx = new Effects();
  private time = 0;

  // Interpolation: poses before the most recent sim step.
  private prev = new Map<number, Pose>();
  private staging = new Map<number, Pose>();
  private bPrev = new Map<number, Vec2>();
  private bStaging = new Map<number, Vec2>();
  private tankFx = new Map<number, TankFx>();
  private bullets = new Map<number, BulletTrack>();
  private poses = new Map<number, TankPose>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.theme = getTheme(currentTheme() === 'dark');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    this.fx.reduced = reduce.matches;
    reduce.addEventListener('change', () => (this.fx.reduced = reduce.matches));
    document.addEventListener('themechange', () => {
      this.theme = getTheme(currentTheme() === 'dark');
      this.floorKey = ''; // the cached floor texture must be repainted
    });
  }

  /** Set the canvas's CSS size (it is always square). */
  resize(side: number): void {
    this.side = Math.max(1, Math.floor(side));
    this.canvas.style.width = `${this.side}px`;
    this.canvas.style.height = `${this.side}px`;
    this.syncBackingStore();
  }

  private syncBackingStore(): void {
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    const px = Math.round(this.side * this.dpr);
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
  }

  /** CSS pixel position on the canvas -> world coordinates. */
  screenToWorld(px: number, py: number): Vec2 {
    return { x: px / this.scale - this.margin, y: py / this.scale - this.margin };
  }

  worldToScreen(x: number, y: number): Vec2 {
    return { x: (x + this.margin) * this.scale, y: (y + this.margin) * this.scale };
  }

  /** Forget all transient visuals (after a reset). */
  clear(): void {
    this.fx.clear();
    this.prev.clear();
    this.bPrev.clear();
    this.tankFx.clear();
    this.bullets.clear();
  }

  // ---------- interpolation bookkeeping ----------
  /** Call right before a sim step might happen. */
  snapshot(world: World): void {
    this.staging.clear();
    for (const t of world.tanks) this.staging.set(t.id, { x: t.pos.x, y: t.pos.y, aim: t.aim, heading: t.heading, alive: t.alive });
    this.bStaging.clear();
    for (const b of world.bullets) this.bStaging.set(b.id, { x: b.pos.x, y: b.pos.y });
  }

  /** Call when that step did happen: the snapshot becomes the "previous" state. */
  commitSnapshot(): void {
    [this.prev, this.staging] = [this.staging, this.prev];
    [this.bPrev, this.bStaging] = [this.bStaging, this.bPrev];
  }

  // ---------- events -> effects ----------
  onEvents(events: GameEvent[], world: World): void {
    const th = this.theme;
    for (const e of events) {
      switch (e.type) {
        case 'fire': {
          this.fx.muzzle(e.pos.x, e.pos.y, e.dir, th);
          const fx = this.fxFor(e.tankId);
          fx.recoil = 1;
          break;
        }
        case 'wallHit': {
          const b = this.bullets.get(e.bulletId);
          const dir = b ? Math.atan2(b.vy, b.vx) : null;
          this.fx.wallHit(e.pos.x, e.pos.y, dir, th, th.bulletTint[b?.kind ?? 'shooter']);
          break;
        }
        case 'tankDestroyed': {
          const victim = world.tanks.find((t) => t.id === e.victimId);
          const kind = victim?.kind ?? 'shooter';
          const pal = tankPalette(kind, e.victimId, th);
          this.fx.explosion(e.pos.x, e.pos.y, pal.accent, th, kind === 'player');
          break;
        }
        case 'bondHit': {
          // The round is over: make the moment unmistakable.
          this.fx.explosion(e.pos.x, e.pos.y, th.warn, th, true);
          this.fx.pulse(e.pos.x, e.pos.y, th.warn, 46, 0.8);
          const bond = world.tanks.find((t) => t.kind === 'bond');
          if (bond) this.fx.label(bond.pos.x, bond.pos.y, 'Hit', true);
          break;
        }
        case 'nearMiss': {
          const bond = world.tanks.find((t) => t.kind === 'bond');
          if (!bond) break;
          const tr = this.bullets.get(e.bulletId);
          if (tr) {
            // Which way was the bullet travelling past him? That decides the sweep direction.
            const along = Math.atan2(tr.vy, tr.vx);
            const dir = Math.sign(angleDiff(along, tr.ang)) || 1;
            this.fx.whoosh(bond.id, tr.ang, dir);
          }
          break;
        }
        case 'spawn': {
          const t = world.tanks.find((k) => k.id === e.tankId);
          if (t) this.fx.pulse(e.pos.x, e.pos.y, tankPalette(t.kind, t.id, th).accent, 34, 0.5);
          // Teleports must not be interpolated.
          this.prev.delete(e.tankId);
          break;
        }
      }
    }
  }

  private fxFor(id: number): TankFx {
    let f = this.tankFx.get(id);
    if (!f) { f = { recoil: 0, odo: 0, lx: NaN, ly: NaN }; this.tankFx.set(id, f); }
    return f;
  }

  // ---------- frame ----------
  render(game: Game, info: FrameInfo): void {
    const world = game.world;
    if (Math.min(3, window.devicePixelRatio || 1) !== this.dpr) this.syncBackingStore();
    const { ctx, theme: th } = this;
    const dt = info.simDt;
    this.time += dt;
    this.fx.update(dt);

    const viewWorld = world.arena.size + this.margin * 2;
    this.scale = this.side / viewWorld;
    const devScale = this.scale * this.dpr;

    const key = `${this.canvas.width}|${th.dark}|${world.arena.size}|${world.arena.walls.length}`;
    if (key !== this.floorKey || !this.floor) {
      this.floor = buildFloor({
        pxSize: this.canvas.width, scale: devScale, margin: this.margin,
        arena: world.arena.size, walls: world.arena.walls, theme: th,
      });
      this.floorKey = key;
    }

    // Screen shake (CSS px), already zero under reduced motion.
    const sh = this.fx.shake;
    const sx = sh ? (Math.random() - 0.5) * 2 * sh : 0;
    const sy = sh ? (Math.random() - 0.5) * 2 * sh : 0;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = th.floor;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.floor, sx * this.dpr, sy * this.dpr);

    // World transform.
    ctx.setTransform(devScale, 0, 0, devScale, (this.margin * this.scale + sx) * this.dpr, (this.margin * this.scale + sy) * this.dpr);
    captureBase(ctx);

    this.fx.drawDecals(ctx, th);

    // Interpolated poses + per-tank effect state.
    const alpha = Math.max(0, Math.min(1, game.alpha));
    this.poses.clear();
    for (const t of world.tanks) {
      const p = this.prev.get(t.id);
      let pose: TankPose;
      if (p && p.alive === t.alive && Math.abs(p.x - t.pos.x) + Math.abs(p.y - t.pos.y) < 40) {
        pose = {
          x: p.x + (t.pos.x - p.x) * alpha,
          y: p.y + (t.pos.y - p.y) * alpha,
          aim: p.aim + angleDiff(t.aim, p.aim) * alpha,
          heading: p.heading + angleDiff(t.heading, p.heading) * alpha,
        };
      } else {
        pose = { x: t.pos.x, y: t.pos.y, aim: t.aim, heading: t.heading };
      }
      this.poses.set(t.id, pose);
      const f = this.fxFor(t.id);
      if (t.alive) {
        const d = Number.isNaN(f.lx) ? 0 : Math.hypot(pose.x - f.lx, pose.y - f.ly);
        if (d < 30) {
          // Treads scroll forward or backward depending on travel vs. hull direction.
          const fwd = Math.cos(pose.heading) * (pose.x - f.lx) + Math.sin(pose.heading) * (pose.y - f.ly);
          f.odo += fwd >= 0 ? d : -d;
        }
        f.lx = pose.x; f.ly = pose.y;
      } else {
        f.lx = NaN;
      }
      f.recoil *= Math.exp(-dt * 12);
    }

    // Dead tanks: a ghost ring and a respawn countdown arc.
    for (const t of world.tanks) {
      if (t.alive) continue;
      const pal = tankPalette(t.kind, t.id, th);
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = th.ghost;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(t.pos.x, t.pos.y, TANK_RADIUS, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
      const k = Math.max(0, Math.min(1, 1 - t.respawnTimer / RESPAWN_TIME));
      ctx.globalAlpha = 0.18;
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(t.pos.x, t.pos.y, TANK_RADIUS + 6, 0, TAU);
      ctx.stroke();
      ctx.globalAlpha = 0.9;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(t.pos.x, t.pos.y, TANK_RADIUS + 6, -Math.PI / 2, -Math.PI / 2 + k * TAU);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Shadows: tanks and bullets in a single path so overlaps never double-darken.
    ctx.beginPath();
    for (const t of world.tanks) {
      if (!t.alive) continue;
      addShadowPath(ctx, this.poses.get(t.id)!, this.tankFx.get(t.id)?.recoil ?? 0);
    }
    for (const b of world.bullets) {
      const p = this.bulletPos(b.id, b.pos, alpha);
      ctx.moveTo(p.x + 7 + BULLET_RADIUS, p.y + 9);
      ctx.arc(p.x + 7, p.y + 9, BULLET_RADIUS * 0.9, 0, TAU);
    }
    ctx.fillStyle = th.shadow;
    ctx.fill();

    // Tanks.
    for (const t of world.tanks) {
      if (!t.alive) continue;
      const pose = this.poses.get(t.id)!;
      const f = this.tankFx.get(t.id)!;
      drawTank(ctx, pose, tankPalette(t.kind, t.id, th), f.odo, f.recoil, t.kind === 'bond');
    }

    // Spawn protection: a soft pulsing shield.
    for (const t of world.tanks) {
      if (!t.alive || t.spawnProtection <= 0) continue;
      const pose = this.poses.get(t.id)!;
      const k = t.spawnProtection / SPAWN_PROTECTION;
      const pulse = 0.55 + 0.45 * Math.sin(this.time * 18);
      const pal = tankPalette(t.kind, t.id, th);
      ctx.globalAlpha = 0.12 * k;
      ctx.fillStyle = pal.accent;
      ctx.beginPath();
      ctx.arc(pose.x, pose.y, 27, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 0.65 * k * pulse;
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Bullets: a fading trail along -velocity, then a bright core.
    const seen = new Set<number>();
    const bond = world.tanks.find((t) => t.kind === 'bond' && t.alive);
    const bondPose = bond ? this.poses.get(bond.id) : undefined;
    ctx.lineCap = 'round';
    for (const b of world.bullets) {
      const p = this.bulletPos(b.id, b.pos, alpha);
      const tint = th.bulletTint[b.ownerKind];
      const speed = Math.hypot(b.vel.x, b.vel.y) || 1;
      const ux = b.vel.x / speed, uy = b.vel.y / speed;
      const travelled = Math.max(0, (world.time - b.bornAt) * speed);
      const L = Math.min(26, travelled + 4);
      const g = ctx.createLinearGradient(p.x, p.y, p.x - ux * L, p.y - uy * L);
      g.addColorStop(0, hexA(tint, 0.75));
      g.addColorStop(1, hexA(tint, 0));
      ctx.strokeStyle = g;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - ux * L, p.y - uy * L);
      ctx.stroke();
      if (th.dark) {
        ctx.fillStyle = hexA(tint, 0.18);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8, 0, TAU);
        ctx.fill();
      }
      ctx.fillStyle = tint;
      ctx.beginPath();
      ctx.arc(p.x, p.y, BULLET_RADIUS, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(p.x - 0.6, p.y - 0.6, 1.7, 0, TAU);
      ctx.fill();

      // Track the closest approach to Bond so a near miss knows where it whooshed past.
      seen.add(b.id);
      let tr = this.bullets.get(b.id);
      if (!tr) { tr = { d: Infinity, ang: 0, vx: b.vel.x, vy: b.vel.y, kind: b.ownerKind }; this.bullets.set(b.id, tr); }
      tr.vx = b.vel.x; tr.vy = b.vel.y;
      if (bondPose) {
        const d = Math.hypot(p.x - bondPose.x, p.y - bondPose.y);
        if (d < tr.d) { tr.d = d; tr.ang = Math.atan2(p.y - bondPose.y, p.x - bondPose.x); }
      }
    }
    // Events are handled before render, so a dead bullet's track has been used by now.
    for (const id of this.bullets.keys()) if (!seen.has(id)) this.bullets.delete(id);

    this.fx.drawParticles(ctx);

    // Near-miss whooshes: two thin arcs sweeping past Bond's flank.
    for (const w of this.fx.whooshes) {
      const p = this.poses.get(w.tankId);
      if (!p) continue;
      const t = w.age / w.life;
      const e = 1 - (1 - t) * (1 - t);
      ctx.strokeStyle = th.ink;
      ctx.lineCap = 'round';
      for (let i = 0; i < 2; i++) {
        const r = 27 + i * 6;
        ctx.globalAlpha = (1 - t) * (i === 0 ? 0.55 : 0.3);
        ctx.lineWidth = i === 0 ? 2 : 1.4;
        const span = 0.9 - i * 0.2;
        const c = w.angle + w.dir * (e - 0.5) * 0.8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, c - span / 2, c + span / 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // AI "thinking" overlays, in world coordinates.
    if (info.debug) {
      const draw = (fn: () => void) => {
        ctx.save();
        try { fn(); } catch (err) { console.warn('debugDraw failed', err); }
        ctx.restore();
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
      };
      if (bond) draw(() => game.bondController?.debugDraw(ctx, world, bond));
      for (const t of world.tanks) {
        if (!t.alive || t.kind === 'bond') continue;
        const c = game.controllers.get(t.id);
        if (c?.debugDraw) draw(() => c.debugDraw!(ctx, world, t));
      }
    }

    // ---------- screen space ----------
    ctx.setTransform(this.dpr, 0, 0, this.dpr, sx * this.dpr, sy * this.dpr);
    this.drawTags(world);
    this.drawLabels();
  }

  private bulletPos(id: number, cur: Vec2, alpha: number): Vec2 {
    const p = this.bPrev.get(id);
    if (!p) return cur;
    return { x: p.x + (cur.x - p.x) * alpha, y: p.y + (cur.y - p.y) * alpha };
  }

  private drawTags(world: World): void {
    const ctx = this.ctx;
    ctx.font = FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of world.tanks) {
      if (!t.alive) continue;
      const pal = tankPalette(t.kind, t.id, this.theme);
      if (!pal.tag) continue;
      const pose = this.poses.get(t.id)!;
      const s = this.worldToScreen(pose.x, pose.y);
      const label = t.kind === 'bond' ? 'Bond' : 'You';
      const w = ctx.measureText(label).width + 14;
      const h = 18;
      const x = Math.round(s.x - w / 2), y = Math.round(s.y - 24 * this.scale - 12 - h);
      ctx.shadowColor = 'rgba(0,0,0,0.18)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 1;
      ctx.fillStyle = pal.tag.bg;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, h / 2);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      if (t.kind === 'bond') {
        ctx.strokeStyle = 'rgba(201,162,39,0.85)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, (h - 1) / 2);
        ctx.stroke();
      }
      ctx.fillStyle = pal.tag.ink;
      ctx.fillText(label, x + w / 2, y + h / 2 + 0.5);
    }
  }

  private drawLabels(): void {
    const ctx = this.ctx, th = this.theme;
    ctx.font = FONT_LABEL;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const labels = this.fx.labels;
    for (let i = 0; i < labels.length; i++) {
      const l = labels[i];
      // Newer labels push older ones up so they never sit on top of each other.
      const target = (labels.length - 1 - i) * 24;
      l.off += (target - l.off) * 0.3;
      const t = l.age / l.life;
      const s = this.worldToScreen(l.x, l.y);
      const rise = 1 - (1 - t) * (1 - t);
      const x = s.x + 26 * this.scale + 30;
      const y = s.y + 4 - rise * 18 - l.off;
      const a = Math.min(1, l.age / 0.08) * (t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4);
      ctx.globalAlpha = a;
      const w = ctx.measureText(l.text).width + 14, h = 20;
      ctx.shadowColor = 'rgba(0,0,0,0.14)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
      ctx.fillStyle = l.warn ? th.warn : th.label.bg;
      ctx.beginPath();
      ctx.roundRect(Math.round(x - w / 2), Math.round(y - h / 2), w, h, h / 2);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = th.label.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = l.warn ? '#FFFFFF' : th.label.ink;
      ctx.fillText(l.text, Math.round(x), Math.round(y) + 0.5);
    }
    ctx.globalAlpha = 1;
  }
}

const hexCache = new Map<string, string>();
/** '#RRGGBB' + alpha -> 'rgba(...)'. */
function hexA(hex: string, a: number): string {
  const key = hex + a;
  let out = hexCache.get(key);
  if (!out) {
    const n = parseInt(hex.slice(1), 16);
    out = `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
    hexCache.set(key, out);
  }
  return out;
}
