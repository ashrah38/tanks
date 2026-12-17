// Replay a gauntlet match and show the second before each hit: what a spectator would see
// (Bond, nearby tanks, the bullets bearing down) plus what Bond's own brain decided.
//
//   npx tsx scripts/gauntlet/diagnose.ts <scenario> <strategy> <seed> [maxSeconds] [--hit N] [--every K]
//
// Seeds are listed by `--verbose` runs of the gauntlet (seedFor(k) = 1000 + 7919k).
// --hit N    only the N-th hit (1-based); default: every hit (can be long)
// --every K  print every K-th tick in the window (default 4; the last 6 ticks are always shown)
//
// Observation only: opponents are labelled by their class name, never inspected.

import type { BondController } from '../../src/ai/bond';
import type { Controller } from '../../src/controllers/types';
import { DT } from '../../src/sim/constants';
import type { Tank, TankInput, World } from '../../src/sim/types';
import { runMatch } from './match';

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? Number(argv[i + 1]) : undefined; };
const [scenario, strategy, seedS, secS] = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
if (!scenario || !strategy || !seedS) {
  console.log('usage: diagnose.ts <scenario> <strategy> <seed> [maxSeconds] [--hit N] [--every K]');
  process.exit(2);
}
const seed = Number(seedS), seconds = Number(secS ?? 60);
const onlyHit = flag('hit');
const EVERY = flag('every') ?? 4;
const WINDOW = 60; // ticks (1s) before each hit

const first = runMatch(scenario, strategy, seed, seconds);
if (!first.hitTimes.length) { console.log('no hits'); process.exit(0); }
let ticks = first.hitTimes.map((t) => Math.round(t / DT));
if (onlyHit) ticks = [ticks[onlyHit - 1]].filter((x) => x !== undefined);
console.log(`${first.hitTimes.length} hit(s) at ${first.hitTimes.map((t) => t.toFixed(2)).join(', ')}s${onlyHit ? `; showing #${onlyHit}` : ''}\n`);

const f = (n: number) => n.toFixed(0);
let real: BondController | null = null;
const names = new Map<number, string>();
const spy: Controller = {
  update(world: World, self: Tank, dt: number): TankInput {
    const out = real!.update(world, self, dt);
    const tick = world.tick + 1;
    const h = ticks.find((x) => x - tick >= 0 && x - tick <= WINDOW);
    if (h === undefined) return out;
    const before = h - tick;
    if (before > 6 && before % EVERY !== 0) return out;

    const s = real!.strategy as unknown as { chosen?: number; cHit?: Float64Array; cRisk?: Float64Array; cTs?: Float64Array };
    const c = s.chosen ?? -1;
    const plan = s.cHit && c >= 0
      ? ` | plan: ${s.cHit[c] < 1 ? `HIT in ${s.cHit[c].toFixed(2)}s` : 'safe'}, closest pass ${s.cRisk![c].toFixed(1)}${s.cTs![c] > 0 ? `, turns after ${s.cTs![c].toFixed(2)}s` : ''}`
      : '';
    console.log(`[${String(before).padStart(2)} ticks before hit] t=${world.time.toFixed(2)} Bond (${f(self.pos.x)},${f(self.pos.y)}) moving (${f(self.vel.x)},${f(self.vel.y)}) → chooses (${f(out.move.x * 200)},${f(out.move.y * 200)})${plan}`);
    for (const t of world.tanks) {
      if (t.id === self.id || !t.alive) continue;
      const d = Math.hypot(t.pos.x - self.pos.x, t.pos.y - self.pos.y);
      if (d > 300) continue;
      console.log(`     tank ${t.id} ${names.get(t.id) ?? t.kind} at (${f(t.pos.x)},${f(t.pos.y)}) dist ${f(d)} vel (${f(t.vel.x)},${f(t.vel.y)}) reload ${t.cooldown.toFixed(2)}s`);
    }
    for (const b of world.bullets) {
      if (b.owner === self.id) continue;
      const rx = self.pos.x - b.pos.x, ry = self.pos.y - b.pos.y;
      const vv = b.vel.x ** 2 + b.vel.y ** 2;
      const ta = Math.max(0, (rx * b.vel.x + ry * b.vel.y) / vv);
      const miss = Math.hypot(rx - b.vel.x * ta, ry - b.vel.y * ta);
      if (ta > 1 || miss > 60) continue; // only bullets that would pass near Bond's CURRENT spot within 1s
      console.log(`     bullet from tank ${b.owner} at (${f(b.pos.x)},${f(b.pos.y)}) heading (${f(b.vel.x)},${f(b.vel.y)}): passes Bond's current spot in ${ta.toFixed(2)}s at ${f(miss)} units`);
    }
    return out;
  },
};
runMatch(scenario, strategy, seed, seconds, {
  wrapBond: (r) => { real = r as BondController; return spy; },
  onHit: (info) => console.log(`>>> HIT ${info}\n`),
  onSetup: (game) => { for (const [id, ctl] of game.controllers) names.set(id, ctl.constructor.name); },
});
