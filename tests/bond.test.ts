// Bond's regression slice: the fast part of the gauntlet (scripts/gauntlet), run by `make test`.
// The full statistical check is `make gauntlet`; this only guards the hard rules, quickly.

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { judge } from '../scripts/gauntlet/compare';
import { runMatch, seedFor } from '../scripts/gauntlet/match';
import { SCENARIOS } from '../scripts/gauntlet/scenarios';
import type { TankInput } from '../src/sim/types';

const BASELINE = new URL('../scripts/gauntlet/baseline.json', import.meta.url);
const SECONDS = 20;

describe('gauntlet harness', () => {
  it('is deterministic: the same match twice is identical, hit for hit', () => {
    const a = runMatch('rush1', 'sampling', seedFor(0), 15);
    const b = runMatch('rush1', 'sampling', seedFor(0), 15);
    expect(a.hitTimes).toEqual(b.hitTimes);
    expect(a.shots).toBe(b.shots);
  });

  it('has teeth: a Bond that stands still gets hit by the easiest opponents', () => {
    const still = { update: (): TankInput => ({ move: { x: 0, y: 0 }, aim: 0, fire: false }) };
    expect(runMatch('direct3', 'sampling', seedFor(0), SECONDS, { bond: still }).hits).toBeGreaterThan(10);
  });
});

describe('judging rules', () => {
  const cell = (rates: number[]) => ({ rates, total: rates.reduce((a, b) => a + b, 0) });
  it('easy: any hit fails, unless the baseline already had hits (known failure)', () => {
    expect(judge('easy', cell([0, 0, 0]), cell([0, 1, 0])).verdict).toBe('hit-easy');
    expect(judge('easy', cell([0, 2, 0]), cell([0, 1, 1])).verdict).toBe('known-bad');
    expect(judge('easy', cell([0, 2, 0]), cell([0, 0, 0])).verdict).toBe('fixed');
  });
  it('medium: a clean cell must stay clean', () => {
    expect(judge('medium', cell([0, 0, 0, 0]), cell([0, 0, 1, 0])).verdict).toBe('broke-clean');
  });
  it('a big, consistent increase is worse; noise is not', () => {
    const base = cell([10, 12, 9, 11, 10, 12, 11, 9]);
    expect(judge('hard', base, cell([20, 22, 19, 21, 20, 23, 21, 19])).verdict).toBe('worse');
    expect(judge('hard', base, cell([4, 3, 5, 4, 3, 4, 5, 4])).verdict).toBe('better');
    expect(judge('hard', base, cell([11, 10, 12, 9, 11, 10, 12, 10])).verdict).toBe('same');
    // One wild game out of eight isn't significant on its own.
    expect(judge('hard', base, cell([10, 12, 9, 11, 10, 12, 11, 40])).verdict).toBe('same');
  });
});

// Every easy/medium cell that is clean in the saved baseline must stay clean. Matches are
// deterministic and a short run is a prefix of the baseline's, so this is exact, not statistical.
const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
describe.skipIf(!baseline)('Bond: clean scenarios stay clean (seed 0, first 20s)', () => {
  const cells = SCENARIOS.filter((s) => s.tier !== 'hard').flatMap((s) =>
    (['sampling', 'vo'] as const)
      .filter((strategy) => (baseline?.cells[`${s.id}|${strategy}`]?.hitTimes as number[][] | undefined)?.every((h) => h.length === 0))
      .map((strategy) => [s.id, strategy] as const));
  it.each(cells)('%s vs %s', (id, strategy) => {
    const r = runMatch(id, strategy, seedFor(0), SECONDS);
    expect(r.hitTimes, `hits at ${r.hitTimes.join(', ')}s`).toEqual([]);
  });
});
