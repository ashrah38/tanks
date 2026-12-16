// Cheap, tasteful juice: particles, decals and floating labels. Everything lives in
// flat arrays with a free-list, and all timing runs on *sim* time so slow motion
// slows the effects too (and pause freezes them).

import type { Theme } from './theme';

type Kind = 'spark' | 'debris' | 'smoke' | 'ring' | 'flash' | 'burst';

interface Particle {
  kind: Kind;
  x: number; y: number;
  vx: number; vy: number;
  age: number; life: number;
  size: number;
  rot: number; vr: number;
  color: string;
}

interface Decal { x: number; y: number; age: number; life: number; r: number; blobs: number[] }

export interface FloatLabel { x: number; y: number; text: string; age: number; life: number; warn: boolean; off: number }

export interface Whoosh { tankId: number; angle: number; age: number; life: number; dir: number }

const MAX_PARTICLES = 700;
const TAU = Math.PI * 2;

export class Effects {
  particles: Particle[] = [];
  private pool: Particle[] = [];
  decals: Decal[] = [];
  labels: FloatLabel[] = [];
  whooshes: Whoosh[] = [];
  /** Screen shake amplitude in CSS pixels. */
  shake = 0;
  reduced = false;

  clear(): void {
    this.pool.push(...this.particles);
    this.particles.length = 0;
    this.decals.length = 0;
    this.labels.length = 0;
    this.whooshes.length = 0;
    this.shake = 0;
  }

  private spawn(kind: Kind, x: number, y: number, vx: number, vy: number, life: number, size: number, color: string): void {
    if (this.particles.length >= MAX_PARTICLES) return;
    const p = this.pool.pop() ?? ({} as Particle);
    p.kind = kind; p.x = x; p.y = y; p.vx = vx; p.vy = vy;
    p.age = 0; p.life = life; p.size = size; p.color = color;
    p.rot = Math.random() * TAU; p.vr = (Math.random() - 0.5) * 14;
    this.particles.push(p);
  }

  // ---------- emitters ----------
  muzzle(x: number, y: number, dir: number, theme: Theme): void {
    this.spawn('flash', x, y, Math.cos(dir), Math.sin(dir), 0.075, 1, theme.flash);
    if (this.reduced) return;
    for (let i = 0; i < 2; i++) {
      const a = dir + (Math.random() - 0.5) * 0.9, sp = 30 + Math.random() * 40;
      this.spawn('smoke', x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.45 + Math.random() * 0.2, 3 + Math.random() * 2, theme.smoke);
    }
  }

  wallHit(x: number, y: number, inDir: number | null, theme: Theme, tint: string): void {
    const n = this.reduced ? 3 : 9;
    const base = inDir === null ? Math.random() * TAU : inDir + Math.PI;
    for (let i = 0; i < n; i++) {
      const a = base + (Math.random() - 0.5) * 2.2, sp = 120 + Math.random() * 220;
      this.spawn('spark', x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.18 + Math.random() * 0.18, 1, i % 3 === 0 ? tint : theme.spark);
    }
    this.spawn('ring', x, y, 0, 0, 0.22, 10, tint);
    if (!this.reduced) this.spawn('smoke', x, y, Math.cos(base) * 20, Math.sin(base) * 20, 0.5, 3, theme.smoke);
  }

  explosion(x: number, y: number, color: string, theme: Theme, big: boolean): void {
    this.spawn('burst', x, y, 0, 0, 0.16, 30, theme.flash);
    this.spawn('ring', x, y, 0, 0, 0.5, big ? 62 : 52, color);
    this.decals.push({
      x, y, age: 0, life: 10, r: 26 + Math.random() * 6,
      blobs: Array.from({ length: 5 }, () => Math.random()),
    });
    if (this.decals.length > 24) this.decals.shift();
    const smoke = this.reduced ? 3 : 9;
    for (let i = 0; i < smoke; i++) {
      const a = Math.random() * TAU, sp = 10 + Math.random() * 45;
      this.spawn('smoke', x + Math.cos(a) * 6, y + Math.sin(a) * 6, Math.cos(a) * sp, Math.sin(a) * sp, 0.9 + Math.random() * 0.7, 7 + Math.random() * 6, theme.smoke);
    }
    if (this.reduced) return;
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * TAU, sp = 80 + Math.random() * 180;
      this.spawn('debris', x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.6 + Math.random() * 0.5, 2 + Math.random() * 2.5, i % 3 === 0 ? '#2A2622' : color);
    }
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * TAU, sp = 160 + Math.random() * 240;
      this.spawn('spark', x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.25 + Math.random() * 0.25, 1, theme.spark);
    }
    this.addShake(big ? 9 : 4);
  }

  pulse(x: number, y: number, color: string, size: number, life = 0.4): void {
    this.spawn('ring', x, y, 0, 0, life, size, color);
  }

  label(x: number, y: number, text: string, warn = false): void {
    // Keep the air clear: at most four labels in flight, drop the oldest.
    if (this.labels.length >= 3) this.labels.shift();
    this.labels.push({ x, y, text, age: 0, life: 1.1, warn, off: 0 });
  }

  whoosh(tankId: number, angle: number, dir: number): void {
    if (this.whooshes.length >= 6) this.whooshes.shift();
    this.whooshes.push({ tankId, angle, age: 0, life: 0.42, dir });
  }

  addShake(amount: number): void {
    if (this.reduced) return;
    this.shake = Math.max(this.shake, amount);
  }

  // ---------- update ----------
  update(dt: number): void {
    if (dt <= 0) return;
    const ps = this.particles;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.age += dt;
      if (p.age >= p.life) {
        ps[i] = ps[ps.length - 1];
        ps.pop();
        this.pool.push(p);
        continue;
      }
      const drag = p.kind === 'smoke' ? 2.2 : p.kind === 'debris' ? 4 : p.kind === 'spark' ? 5 : 0;
      const k = Math.exp(-drag * dt);
      p.vx *= k; p.vy *= k;
      if (p.kind !== 'flash') { p.x += p.vx * dt; p.y += p.vy * dt; }
      p.rot += p.vr * dt;
    }
    for (let i = this.decals.length - 1; i >= 0; i--) {
      const d = this.decals[i];
      d.age += dt;
      if (d.age >= d.life) this.decals.splice(i, 1);
    }
    for (let i = this.labels.length - 1; i >= 0; i--) {
      const l = this.labels[i];
      l.age += dt;
      if (l.age >= l.life) this.labels.splice(i, 1);
    }
    for (let i = this.whooshes.length - 1; i >= 0; i--) {
      const w = this.whooshes[i];
      w.age += dt;
      if (w.age >= w.life) this.whooshes.splice(i, 1);
    }
    this.shake *= Math.exp(-dt * 9);
    if (this.shake < 0.05) this.shake = 0;
  }

  // ---------- draw (world space) ----------
  drawDecals(ctx: CanvasRenderingContext2D, theme: Theme): void {
    for (const d of this.decals) {
      const t = d.age / d.life;
      const a = t < 0.55 ? 1 : 1 - (t - 0.55) / 0.45;
      if (a <= 0) continue;
      for (let i = 0; i < d.blobs.length; i++) {
        const b = d.blobs[i];
        const ang = b * TAU + i;
        const off = i === 0 ? 0 : d.r * 0.35 * (0.5 + b * 0.5);
        const x = d.x + Math.cos(ang) * off, y = d.y + Math.sin(ang) * off;
        const r = i === 0 ? d.r : d.r * (0.45 + b * 0.3);
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        const core = (theme.dark ? 0.55 : 0.32) * a * (i === 0 ? 1 : 0.6);
        g.addColorStop(0, `rgba(${theme.scorch}, ${core})`);
        g.addColorStop(0.6, `rgba(${theme.scorch}, ${core * 0.45})`);
        g.addColorStop(1, `rgba(${theme.scorch}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
      }
    }
  }

  drawParticles(ctx: CanvasRenderingContext2D): void {
    ctx.lineCap = 'round';
    for (const p of this.particles) {
      const t = p.age / p.life;
      switch (p.kind) {
        case 'smoke': {
          ctx.globalAlpha = 0.22 * (1 - t) * (1 - t) * Math.min(1, p.age * 20);
          ctx.fillStyle = `rgb(${p.color})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (1 + t * 1.6), 0, TAU);
          ctx.fill();
          break;
        }
        case 'spark': {
          ctx.globalAlpha = 1 - t;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028);
          ctx.stroke();
          break;
        }
        case 'debris': {
          ctx.globalAlpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
          ctx.fillStyle = p.color;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.7);
          ctx.restore();
          break;
        }
        case 'ring': {
          const e = 1 - (1 - t) * (1 - t) * (1 - t);
          ctx.globalAlpha = (1 - t) * 0.8;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 3 * (1 - t) + 0.5;
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(0.1, p.size * e), 0, TAU);
          ctx.stroke();
          break;
        }
        case 'burst': {
          ctx.globalAlpha = (1 - t) * (1 - t) * 0.9;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (0.6 + t * 0.6), 0, TAU);
          ctx.fill();
          break;
        }
        case 'flash': {
          // Muzzle flash: a short cone plus a hot core, pointing along (vx, vy).
          const a = 1 - t;
          const dx = p.vx, dy = p.vy, nx = -dy, ny = dx;
          const L = 13 * (0.7 + 0.3 * a);
          ctx.globalAlpha = a;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.moveTo(p.x - dx * 1 + nx * 4.5, p.y - dy * 1 + ny * 4.5);
          ctx.lineTo(p.x + dx * L, p.y + dy * L);
          ctx.lineTo(p.x - dx * 1 - nx * 4.5, p.y - dy * 1 - ny * 4.5);
          ctx.closePath();
          ctx.fill();
          ctx.beginPath();
          ctx.arc(p.x + dx * 2, p.y + dy * 2, 5, 0, TAU);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(p.x + dx * 2, p.y + dy * 2, 2.4, 0, TAU);
          ctx.fill();
          break;
        }
      }
    }
    ctx.globalAlpha = 1;
  }
}
