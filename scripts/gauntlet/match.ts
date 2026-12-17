// One match: a scenario, one of Bond's strategies, one seed. Pure and deterministic
// (apart from the timing numbers), so the CLI, its worker processes and vitest all share it.

import { Rng } from '../../src/ai/shooter/common';
import type { Controller } from '../../src/controllers/types';
import { Game } from '../../src/game';
import { DT } from '../../src/sim/constants';
import { drainEvents, getBond } from '../../src/sim/world';
import { OPPONENTS, type OpponentKind } from './opponents';
import { SCENARIOS, type Scenario } from './scenarios';

export interface MatchResult {
  scenario: string;
  strategy: string;
  seed: number;
  seconds: number;
  hits: number;
  shots: number;
  /** Simulated time of each hit (s), for bursts and first-hit stats. */
  hitTimes: number[];
  /** Bond's decision time per tick (ms). */
  msAvg: number;
  msMax: number;
}

/** Seeds are fixed: run k always uses seedFor(k), so a short run is a prefix of a long one. */
export const seedFor = (k: number) => 1000 + k * 7919;

export function findScenario(id: string): Scenario {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown scenario "${id}"`);
  return s;
}

export interface MatchOptions {
  /** Called with a one-line explanation of every hit. */
  onHit?: (info: string) => void;
  /** Replace Bond's brain (tests use this to prove the harness can detect a broken Bond). */
  bond?: Controller;
  /** Wrap Bond's real brain (diagnose.ts uses this to watch his decisions). */
  wrapBond?: (real: Controller) => Controller;
  /** Called once the game is set up, before the first tick. */
  onSetup?: (game: Game) => void;
}

export function runMatch(scenarioId: string, strategy: string, seed: number, seconds: number, opts: MatchOptions = {}): MatchResult {
  const { onHit } = opts;
  const sc = findScenario(scenarioId);
  const kinds: OpponentKind[] = [];
  for (const [k, n] of Object.entries(sc.team) as [OpponentKind, number][]) for (let i = 0; i < n; i++) kinds.push(k);

  // 'dumb' difficulty: plain count, no lock; every controller is replaced below anyway.
  const game = new Game({ withPlayer: !!sc.player, shooterCount: kinds.length, shooterDifficulty: 'dumb', bondStrategy: strategy }, seed);
  const bond = getBond(game.world)!;
  if (sc.bondStart) bond.pos = { ...sc.bondStart };
  if (opts.bond) game.controllers.set(bond.id, opts.bond);
  if (opts.wrapBond) game.controllers.set(bond.id, opts.wrapBond(game.controllers.get(bond.id)!));

  let i = 0;
  for (const t of game.world.tanks) {
    const rng = new Rng(seed * 31 + t.id * 7);
    if (t.kind === 'shooter') game.controllers.set(t.id, OPPONENTS[kinds[i++]].make(rng));
    else if (t.kind === 'player' && sc.player) game.controllers.set(t.id, OPPONENTS[sc.player].make(rng));
  }

  opts.onSetup?.(game);

  // Time Bond's brain.
  const bc = game.controllers.get(bond.id)!;
  let ms = 0, msMax = 0, ticks = 0;
  const orig = bc.update.bind(bc);
  bc.update = (w, s, dt) => {
    const t0 = performance.now();
    const out = orig(w, s, dt);
    const el = performance.now() - t0;
    ms += el; ticks++;
    if (ticks > 10 && el > msMax) msMax = el;
    return out;
  };

  const hitTimes: number[] = [];
  const owners = new Map<number, string>();
  const steps = Math.round(seconds / DT);
  for (let s = 0; s < steps; s++) {
    game.stepOnce();
    if (onHit) for (const b of game.world.bullets) {
      if (owners.has(b.id)) continue;
      const o = game.world.tanks.find((t) => t.id === b.owner)!;
      owners.set(b.id, `${game.controllers.get(o.id)?.constructor.name} fired from ${Math.hypot(o.pos.x - bond.pos.x, o.pos.y - bond.pos.y).toFixed(0)} units`);
    }
    for (const e of drainEvents(game.world)) {
      if (e.type !== 'bondHit') continue;
      hitTimes.push(game.world.time);
      onHit?.(`t=${game.world.time.toFixed(2)}s ${owners.get(e.bulletId) ?? 'point-blank'}; Bond at (${bond.pos.x.toFixed(0)}, ${bond.pos.y.toFixed(0)})`);
    }
  }
  const st = game.world.stats;
  return {
    scenario: scenarioId, strategy, seed, seconds,
    hits: st.bondHits, shots: st.shotsByAI + st.shotsByPlayer, hitTimes,
    msAvg: ticks ? ms / ticks : 0, msMax,
  };
}
