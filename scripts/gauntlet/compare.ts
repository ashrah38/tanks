// Judging a run against the saved baseline.
//
// Every match is deterministic, so if neither Bond nor the opponents changed, a rerun
// reproduces the baseline exactly and nothing can fail by chance. Once Bond changes, each
// match plays out differently (chaos: a different dodge at t=3s means a different game
// after it), so we compare DISTRIBUTIONS over seeds, not individual matches.
//
// Rules, per (scenario, strategy) cell:
//   * easy tier: any hit fails. Exception: if the BASELINE already had hits there, it's a
//     known failure (reported in yellow as a to-do) and fails only if it gets worse, so the
//     gate isn't permanently red. Reaching 0 again reports it as fixed.
//   * medium tier, clean baseline (0 hits): any hit fails.
//   * otherwise: hits per minute, per seed. Worse = the mean went up by more than
//     MIN_EFFECT (absolute and relative) AND by more than Z_FAIL standard errors.
//     Both conditions: "statistically real" and "big enough to matter".
//
// Hits come in bursts (a pinned Bond takes several in a row), which is why we treat each
// seed as one sample instead of each hit: a burst counts as one bad game, not five
// independent events. That keeps the test honest about its own noise.

import type { Tier } from './scenarios';

export const Z_FAIL = 2.5;
export const MIN_EFFECT_ABS = 0.5; // hits per minute
export const MIN_EFFECT_REL = 0.15; // 15%

export type Verdict = 'same' | 'better' | 'worse' | 'broke-clean' | 'hit-easy' | 'known-bad' | 'fixed' | 'new';

export interface CellRates {
  /** Hits per minute, one entry per seed. */
  rates: number[];
  total: number;
}

export interface Judgement {
  verdict: Verdict;
  baseMean: number | null;
  nowMean: number;
  z: number | null;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const variance = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
};

export function judge(tier: Tier, base: CellRates | null, now: CellRates): Judgement {
  const nowMean = mean(now.rates);
  const knownBad = tier === 'easy' && !!base && base.total > 0;
  if (tier === 'easy' && !knownBad && now.total > 0) return { verdict: 'hit-easy', baseMean: base ? mean(base.rates) : null, nowMean, z: null };
  if (!base) return { verdict: 'new', baseMean: null, nowMean, z: null };
  const baseMean = mean(base.rates);
  if (tier === 'medium' && base.total === 0 && now.total > 0) return { verdict: 'broke-clean', baseMean, nowMean, z: null };
  if (knownBad && now.total === 0) return { verdict: 'fixed', baseMean, nowMean, z: null };

  const delta = nowMean - baseMean;
  const se = Math.sqrt(variance(base.rates) / base.rates.length + variance(now.rates) / now.rates.length);
  const z = se > 0 ? delta / se : delta === 0 ? 0 : Math.sign(delta) * Infinity;
  const big = Math.abs(delta) > Math.max(MIN_EFFECT_ABS, MIN_EFFECT_REL * baseMean);
  if (big && z > Z_FAIL) return { verdict: 'worse', baseMean, nowMean, z };
  if (big && z < -Z_FAIL) return { verdict: 'better', baseMean, nowMean, z };
  return { verdict: knownBad ? 'known-bad' : 'same', baseMean, nowMean, z };
}

export const FAILING: Verdict[] = ['worse', 'broke-clean', 'hit-easy'];
