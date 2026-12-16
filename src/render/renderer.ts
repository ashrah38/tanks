// PLACEHOLDER renderer: plain shapes only. To be replaced with the polished one.
import type { Game } from '../game';
import { BULLET_RADIUS, TANK_RADIUS, WALL_THICKNESS } from '../sim/constants';
import type { GameEvent } from '../sim/types';
import type { Vec2 } from '../sim/vec';

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private scale = 1;
  private ox = 0;
  private oy = 0;
  readonly canvas: HTMLCanvasElement;
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }
  screenToWorld(px: number, py: number): Vec2 {
    return { x: (px - this.ox) / this.scale, y: (py - this.oy) / this.scale };
  }
  onEvents(_events: GameEvent[]): void {}
  render(game: Game, debug: boolean, _realDt: number): void {
    const { canvas, ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    const size = game.world.arena.size + WALL_THICKNESS * 2;
    this.scale = Math.min(w, h) / size;
    this.ox = (w - game.world.arena.size * this.scale) / 2;
    this.oy = (h - game.world.arena.size * this.scale) / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ddd'; ctx.fillRect(0, 0, w, h);
    ctx.translate(this.ox, this.oy); ctx.scale(this.scale, this.scale);
    ctx.fillStyle = '#444';
    for (const r of game.world.arena.walls) ctx.fillRect(r.x, r.y, r.w, r.h);
    for (const t of game.world.tanks) {
      if (!t.alive) continue;
      ctx.fillStyle = t.kind === 'bond' ? '#111' : t.kind === 'player' ? '#2563eb' : '#e11d48';
      ctx.beginPath(); ctx.arc(t.pos.x, t.pos.y, TANK_RADIUS, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.moveTo(t.pos.x, t.pos.y); ctx.lineTo(t.pos.x + Math.cos(t.aim) * 26, t.pos.y + Math.sin(t.aim) * 26); ctx.stroke();
    }
    ctx.fillStyle = '#000';
    for (const b of game.world.bullets) { ctx.beginPath(); ctx.arc(b.pos.x, b.pos.y, BULLET_RADIUS, 0, Math.PI * 2); ctx.fill(); }
    if (debug) {
      const bond = game.world.tanks.find((t) => t.kind === 'bond');
      if (bond) game.bondController?.debugDraw(ctx, game.world, bond);
    }
  }
}
