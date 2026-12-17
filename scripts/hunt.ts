// Can anything hit Bond? Pits N Hunters (src/ai/shooter/hunter.ts) against him.
//
//   npx tsx scripts/hunt.ts                          # N = 1..4, both Bond strategies
//   npx tsx scripts/hunt.ts --n 1 --seeds 10 --seconds 120 --strategy sampling
//   npx tsx scripts/hunt.ts --frac 0.7 --look 0.5 --gap 40 --cutoff 0.9 --fire 80   # tune the hunters
//
// Same rules as the game: shooters at 160 u/s, Bond at 200, bullets at 400, 0.3s cooldown.

import { Game } from '../src/game';
import { HunterShooter, HunterSquad } from '../src/ai/shooter/hunter';
import { DEFAULT_FIRE_COOLDOWN, DT } from '../src/sim/constants';
import { drainEvents } from '../src/sim/world';

const args = process.argv.slice(2);
const arg = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const SECONDS = Number(arg('seconds', '60'));
const SEEDS = Number(arg('seeds', '5'));
const NS = arg('n', '1,2,3,4').split(',').map(Number);
const STRATS = arg('strategy', 'sampling,vo').split(',');
// Only flags you pass override the Hunter's defaults.
const num = (name: string) => (args.includes(`--${name}`) ? Number(arg(name, '')) : undefined);
const opts = {
  fireRange: num('fire'), shadowGap: num('gap'), cutoffAngle: num('cutoff'), radiusFrac: num('frac'), look: num('look'),
};

interface Row { hits: number; shots: number; firstHit: number[]; seedsWithHit: number }

function run(strategy: string, n: number, seed: number): { hits: number; shots: number; first: number } {
  const game = new Game({
    withPlayer: false, shooterCount: n, fireCooldown: DEFAULT_FIRE_COOLDOWN, bondStrategy: strategy,
  }, seed);
  const squad = new HunterSquad();
  for (const t of game.world.tanks) if (t.kind === 'shooter') game.controllers.set(t.id, new HunterShooter(squad, opts));
  let first = Infinity;
  const steps = Math.round(SECONDS / DT);
  for (let i = 0; i < steps; i++) {
    game.stepOnce();
    for (const e of drainEvents(game.world)) {
      if (e.type === 'bondHit' && first === Infinity) first = game.world.time;
    }
  }
  return { hits: game.world.stats.bondHits, shots: game.world.stats.shotsByAI, first };
}

console.log(`Hunters vs Bond: ${SECONDS}s x ${SEEDS} seeds, cooldown ${DEFAULT_FIRE_COOLDOWN}s, opts ${JSON.stringify(opts)}\n`);
console.log('strategy   N   hits  hits/min  shots  acc%   seeds hit   median 1st hit');
for (const strategy of STRATS) {
  for (const n of NS) {
    const row: Row = { hits: 0, shots: 0, firstHit: [], seedsWithHit: 0 };
    for (let s = 0; s < SEEDS; s++) {
      const r = run(strategy, n, 2000 + s * 97);
      row.hits += r.hits; row.shots += r.shots;
      if (r.hits > 0) { row.seedsWithHit++; row.firstHit.push(r.first); }
    }
    const sorted = row.firstHit.sort((a, b) => a - b);
    const med = sorted.length ? `${sorted[Math.floor(sorted.length / 2)].toFixed(1)}s` : '-';
    const perMin = row.hits / ((SECONDS / 60) * SEEDS);
    const acc = row.shots ? (100 * row.hits) / row.shots : 0;
    console.log(
      `${strategy.padEnd(9)} ${String(n).padStart(2)} ${String(row.hits).padStart(6)} ${perMin.toFixed(1).padStart(9)} ${String(row.shots).padStart(6)} ${acc.toFixed(1).padStart(5)}   ${`${row.seedsWithHit}/${SEEDS}`.padStart(9)}   ${med.padStart(14)}`,
    );
  }
}
