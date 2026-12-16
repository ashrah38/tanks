// Headless stress test: does Bond ever get hit?
//
//   npm run bench:bond                       # full table
//   npm run bench:bond -- --seconds 60 --seeds 2 --only lead8 --strategy vo --verbose
//
// Runs the real Game (no player) for many simulated minutes per scenario, but replaces the
// shooter brains with tough bench-only adversaries:
//   * Leader: orbits Bond at medium range and fires leading shots (solves the intercept
//     quadratic for Bond's current velocity) with a little random aim spread.
//   * Rusher: charges Bond and fires from point-blank range (a stand-in for a human player).
// The adversaries use their OWN seeded RNG; Bond never sees it.

import { BondController } from '../src/ai/bond';
import type { Controller } from '../src/controllers/types';
import { Game } from '../src/game';
import { BARREL_LENGTH, BULLET_SPEED, DT, TANK_SPEED } from '../src/sim/constants';
import type { Tank, TankInput, World } from '../src/sim/types';
import { drainEvents, getBond } from '../src/sim/world';

// ───────────── args ─────────────
const args = process.argv.slice(2);
const arg = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const SECONDS = Number(arg('seconds', '120'));
const SEEDS = Number(arg('seeds', '3'));
const ONLY = arg('only', '');
const STRAT = arg('strategy', '');
const CDS = arg('cooldowns', '1,0.5').split(',').map(Number);
const VERBOSE = args.includes('--verbose');
/** --trace N: print Bond's position and distance to every tank, 4x a second, for the first N seconds. */
const TRACE = Number(arg('trace', '0'));

// ───────────── adversary helpers ─────────────
function mulberry(seed: number) {
  let s = seed | 0;
  return () => {
    let t = (s = (s + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rng = () => number;
const gauss = (rng: Rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

/**
 * Aim that intercepts a target moving at constant velocity. The bullet appears at the muzzle
 * (BARREL_LENGTH ahead) and travels one tick in its spawn step, so its distance from our
 * centre after t seconds is about c0 + BULLET_SPEED * t with c0 = BARREL_LENGTH - BULLET_SPEED*DT.
 * Solve |D + V t| = c0 + s t for the smallest t > 0.
 */
function interceptAim(self: Tank, target: Tank, selfMove: { x: number; y: number }): number {
  const sx = self.pos.x + selfMove.x * TANK_SPEED * DT, sy = self.pos.y + selfMove.y * TANK_SPEED * DT;
  const Dx = target.pos.x - sx, Dy = target.pos.y - sy;
  const Vx = target.vel.x, Vy = target.vel.y;
  const s = BULLET_SPEED, c0 = BARREL_LENGTH - BULLET_SPEED * DT;
  const a = Vx * Vx + Vy * Vy - s * s;
  const b = 2 * (Dx * Vx + Dy * Vy) - 2 * s * c0;
  const c = Dx * Dx + Dy * Dy - c0 * c0;
  let t = 0;
  const disc = b * b - 4 * a * c;
  if (disc >= 0) {
    const r1 = (-b - Math.sqrt(disc)) / (2 * a), r2 = (-b + Math.sqrt(disc)) / (2 * a);
    t = Math.min(...[r1, r2].filter((r) => r > 0), Infinity);
    if (!Number.isFinite(t)) t = 0;
  }
  return Math.atan2(Dy + Vy * t, Dx + Vx * t);
}

function wallAvoid(world: World, self: Tank, mx: number, my: number, margin = 70): { x: number; y: number } {
  const S = world.arena.size;
  if (self.pos.x < margin) mx += (margin - self.pos.x) / margin;
  if (self.pos.x > S - margin) mx -= (self.pos.x - (S - margin)) / margin;
  if (self.pos.y < margin) my += (margin - self.pos.y) / margin;
  if (self.pos.y > S - margin) my -= (self.pos.y - (S - margin)) / margin;
  const l = Math.hypot(mx, my);
  return l > 1 ? { x: mx / l, y: my / l } : { x: mx, y: my };
}

/** Orbits Bond at medium range, leads its shots, small random spread. */
class Leader implements Controller {
  private rng: Rng;
  private radius: number;
  private dir: number;
  private spread: number;
  private flipTimer: number;
  constructor(rng: Rng, spread = 0.03) {
    this.rng = rng;
    this.radius = 180 + rng() * 170;
    this.dir = rng() < 0.5 ? 1 : -1;
    this.spread = spread;
    this.flipTimer = 2 + rng() * 4;
  }
  update(world: World, self: Tank): TankInput {
    const bond = getBond(world);
    if (!bond) return { move: { x: 0, y: 0 }, aim: self.aim, fire: false };
    this.flipTimer -= DT;
    if (this.flipTimer <= 0) { this.dir = -this.dir; this.flipTimer = 2 + this.rng() * 4; this.radius = 180 + this.rng() * 170; }
    const dx = bond.pos.x - self.pos.x, dy = bond.pos.y - self.pos.y;
    const d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    const radial = Math.max(-1, Math.min(1, (d - this.radius) / 80));
    const move = wallAvoid(world, self, -uy * this.dir * 0.8 + ux * radial, ux * this.dir * 0.8 + uy * radial);
    const aim = interceptAim(self, bond, move) + gauss(this.rng) * this.spread;
    return { move, aim, fire: true };
  }
}

/**
 * Charges at Bond (intercept pursuit) and fires when within point-blank range.
 * `eightWay` = drive like the human player does: WASD gives only 8 movement directions.
 * Without it this is a perfect any-angle chaser, which no tank in the game actually is
 * (and which, at equal speed, provably always gets to point-blank range eventually).
 */
class Rusher implements Controller {
  private rng: Rng;
  private range: number;
  private eightWay: boolean;
  constructor(rng: Rng, eightWay = true, range = 150) {
    this.rng = rng;
    this.eightWay = eightWay;
    this.range = range;
  }
  update(world: World, self: Tank): TankInput {
    const bond = getBond(world);
    if (!bond) return { move: { x: 0, y: 0 }, aim: self.aim, fire: false };
    const dx = bond.pos.x - self.pos.x, dy = bond.pos.y - self.pos.y;
    const d = Math.hypot(dx, dy) || 1;
    const lead = Math.min(0.6, d / (2 * TANK_SPEED));
    const tx = dx + bond.vel.x * lead, ty = dy + bond.vel.y * lead;
    const tl = Math.hypot(tx, ty) || 1;
    let move = { x: tx / tl, y: ty / tl };
    if (this.eightWay) {
      const a = Math.round(Math.atan2(move.y, move.x) / (Math.PI / 4)) * (Math.PI / 4);
      move = { x: Math.cos(a), y: Math.sin(a) };
    }
    const aim = interceptAim(self, bond, move) + gauss(this.rng) * 0.01;
    return { move, aim, fire: d < this.range };
  }
}

// ───────────── scenarios ─────────────
/** real = use the game's own shooter AI at that difficulty instead of the bench adversaries. */
interface Scenario { name: string; shooters: number; rushers: number; real?: 'smart' | 'tactical'; perfectChaser?: boolean }
const ALL_SCENARIOS: Scenario[] = [
  { name: 'lead1', shooters: 1, rushers: 0 },
  { name: 'lead3', shooters: 3, rushers: 0 },
  { name: 'lead5', shooters: 5, rushers: 0 },
  { name: 'lead8', shooters: 8, rushers: 0 },
  { name: 'rush1', shooters: 1, rushers: 1 },
  { name: 'rush2', shooters: 2, rushers: 2 },
  { name: 'chase1', shooters: 1, rushers: 1, perfectChaser: true }, // theoretical limit, see Rusher
  { name: 'mix3', shooters: 3, rushers: 1 },
  { name: 'mix5', shooters: 5, rushers: 1 },
  { name: 'mix8', shooters: 8, rushers: 2 },
  { name: 'smart3', shooters: 3, rushers: 0, real: 'smart' },
  { name: 'smart8', shooters: 8, rushers: 0, real: 'smart' },
  { name: 'tact3', shooters: 3, rushers: 0, real: 'tactical' },
  { name: 'tact5', shooters: 5, rushers: 0, real: 'tactical' },
  { name: 'tact8', shooters: 8, rushers: 0, real: 'tactical' },
  { name: 'tact12', shooters: 12, rushers: 0, real: 'tactical' },
  { name: 'tact16', shooters: 16, rushers: 0, real: 'tactical' },
  { name: 'smart12', shooters: 12, rushers: 0, real: 'smart' },
  { name: 'smart16', shooters: 16, rushers: 0, real: 'smart' },
  { name: 'tact8r', shooters: 8, rushers: 1, real: 'tactical' }, // 7 tactical + 1 bench rusher
];
const SCENARIOS = ALL_SCENARIOS.filter((s) => !ONLY || ONLY.split(',').includes(s.name));

interface Result { shots: number; hits: number; near: number; closest: number; ms: number; ticks: number; maxMs: number }

function run(strategy: string, sc: Scenario, cooldown: number, seed: number): Result {
  const game = new Game({
    withPlayer: false, shooterCount: sc.shooters, fireCooldown: cooldown, bondStrategy: strategy,
    shooterDifficulty: sc.real ?? 'smart',
  }, seed);
  const rng = mulberry(seed * 7919 + 17);
  let r = 0;
  for (const t of game.world.tanks) {
    if (t.kind !== 'shooter') continue;
    if (r < sc.rushers) game.controllers.set(t.id, new Rusher(rng, !sc.perfectChaser));
    else if (!sc.real) game.controllers.set(t.id, new Leader(rng));
    r++;
  }
  const bond = getBond(game.world)!;
  const bc = game.controllers.get(bond.id) as BondController;
  // time Bond's decisions
  let ms = 0, maxMs = 0, ticks = 0;
  const orig = bc.update.bind(bc);
  bc.update = (w, s, dt) => {
    const t0 = performance.now();
    const out = orig(w, s, dt);
    const el = performance.now() - t0;
    ms += el; ticks++;
    if (el > maxMs && ticks > 10) maxMs = el;
    return out;
  };
  // remember each bullet's birth context, to explain hits
  const birth = new Map<number, { dist: number; owner: string; cd: number }>();
  const steps = Math.round(SECONDS / DT);
  for (let i = 0; i < steps; i++) {
    game.stepOnce();
    if (TRACE && game.world.time <= TRACE && i % 15 === 0) {
      const others = game.world.tanks.filter((t) => t.kind !== 'bond')
        .map((t) => `${game.controllers.get(t.id)?.constructor.name ?? '?'}:${t.alive ? Math.hypot(t.pos.x - bond.pos.x, t.pos.y - bond.pos.y).toFixed(0) : 'dead'}`);
      console.log(`  t=${game.world.time.toFixed(2)} bond=(${bond.pos.x.toFixed(0)},${bond.pos.y.toFixed(0)}) v=${Math.hypot(bond.vel.x, bond.vel.y).toFixed(0)} ${others.join(' ')}`);
    }
    for (const b of game.world.bullets) {
      if (!birth.has(b.id)) {
        const owner = game.world.tanks.find((t) => t.id === b.owner)!;
        birth.set(b.id, {
          dist: Math.hypot(owner.pos.x - bond.pos.x, owner.pos.y - bond.pos.y),
          owner: game.controllers.get(owner.id)?.constructor.name ?? '?', cd: cooldown,
        });
      }
    }
    for (const e of drainEvents(game.world)) {
      if (e.type === 'bondHit' && VERBOSE) {
        const info = birth.get(e.bulletId);
        const how = info ? `${info.owner} fired from ${info.dist.toFixed(1)} units` : 'point-blank (fired and hit in the same tick)';
        console.log(`  HIT ${strategy} ${sc.name} cd=${cooldown} seed=${seed} t=${game.world.time.toFixed(2)} ${how}, bond at (${bond.pos.x.toFixed(0)},${bond.pos.y.toFixed(0)})`);
      }
    }
    if (birth.size > 5000) birth.clear();
  }
  const st = game.world.stats;
  return { shots: st.shotsByAI, hits: st.bondHits, near: st.nearMisses, closest: st.closestCall, ms, ticks, maxMs };
}

// ───────────── main ─────────────
const strategies = (STRAT ? [STRAT] : ['sampling', 'vo']);
const pad = (s: string | number, n: number) => String(s).padStart(n);
console.log(`Bond bench: ${SECONDS}s x ${SEEDS} seeds per row\n`);
console.log(`${'strategy'.padEnd(9)} ${'scenario'.padEnd(8)} ${pad('cd', 4)} ${pad('shots', 7)} ${pad('hits', 5)} ${pad('near', 6)} ${pad('closest', 8)} ${pad('avg ms', 7)} ${pad('max ms', 7)}`);
let totalHits = 0;
for (const strategy of strategies) {
  for (const cd of CDS) {
    for (const sc of SCENARIOS) {
      const agg: Result = { shots: 0, hits: 0, near: 0, closest: Infinity, ms: 0, ticks: 0, maxMs: 0 };
      for (let s = 0; s < SEEDS; s++) {
        const r = run(strategy, sc, cd, 1000 + s * 31);
        agg.shots += r.shots; agg.hits += r.hits; agg.near += r.near;
        agg.closest = Math.min(agg.closest, r.closest); agg.ms += r.ms; agg.ticks += r.ticks;
        agg.maxMs = Math.max(agg.maxMs, r.maxMs);
      }
      totalHits += agg.hits;
      console.log(`${strategy.padEnd(9)} ${sc.name.padEnd(8)} ${pad(cd.toFixed(1), 4)} ${pad(agg.shots, 7)} ${pad(agg.hits, 5)} ${pad(agg.near, 6)} ${pad(agg.closest.toFixed(1), 8)} ${pad((agg.ms / agg.ticks).toFixed(3), 7)} ${pad(agg.maxMs.toFixed(2), 7)}`);
    }
  }
}
console.log(`\ntotal Bond hits: ${totalHits}`);
