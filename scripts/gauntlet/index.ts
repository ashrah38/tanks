// The Bond gauntlet: regression tests for Bond's dodging.
//
//   make gauntlet                 full run (12 seeds x 60s per cell), compared to the baseline
//   make gauntlet-quick           4 seeds x 30s: a fast check while iterating
//   make gauntlet-save            run and save the result as the new baseline
//
//   npx tsx scripts/gauntlet --only hunter2,rush1 --strategy sampling   a subset
//   npx tsx scripts/gauntlet --only rush1 --strategy vo --seeds 1 --verbose   explain each hit
//
// Every scenario (scenarios.ts) runs against both of Bond's strategies over a fixed list of
// seeds, spread over worker processes. Results are compared with scripts/gauntlet/baseline.json
// (rules in compare.ts); the process exits 1 if anything regressed. Seeds are fixed and each
// match is deterministic, so a shorter run (fewer seeds or seconds) is an exact PREFIX of the
// baseline's matches, and is compared against that same prefix.

import { createHash } from 'node:crypto';
import { fork } from 'node:child_process';
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAILING, MIN_EFFECT_ABS, MIN_EFFECT_REL, Z_FAIL, judge, type CellRates, type Judgement } from './compare';
import { runMatch, seedFor, type MatchResult } from './match';
import { SCENARIOS, STRATEGIES, type Tier } from './scenarios';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const BASELINE = join(HERE, 'baseline.json');
/** Bond's per-tick thinking budget. A frame is 16.7ms and the game also has to render. */
const MS_BUDGET = 2;

// ───────────── worker mode ─────────────
interface Job { scenario: string; strategy: string; seed: number; seconds: number }
// (Entry point at the bottom of the file: `--worker` processes just run matches.)

// ───────────── baseline file ─────────────
interface BaselineCell { hitTimes: number[][]; shots: number; msAvg: number }
interface Baseline {
  savedAt: string;
  seconds: number;
  seeds: number;
  fingerprint: { rules: string; bond: string };
  cells: Record<string, BaselineCell>;
}

/** Hash of every file under the given paths: tells us WHAT changed since the baseline. */
function fingerprint(paths: string[]): string {
  const h = createHash('sha1');
  const walk = (p: string) => {
    if (statSync(p).isDirectory()) for (const f of readdirSync(p).sort()) walk(join(p, f));
    else if (/\.ts$/.test(p)) { h.update(relative(ROOT, p)); h.update(readFileSync(p)); }
  };
  for (const p of paths) walk(join(ROOT, p));
  return h.digest('hex').slice(0, 12);
}
const RULES_PATHS = ['src/sim', 'src/ai/shooter', 'src/game.ts', 'scripts/gauntlet/opponents.ts', 'scripts/gauntlet/scenarios.ts', 'scripts/gauntlet/match.ts'];
const BOND_PATHS = ['src/ai/bond'];

const key = (scenario: string, strategy: string) => `${scenario}|${strategy}`;

/** Hits per minute for each seed, counting only hits within the first `seconds`. */
function rates(hitTimes: number[][], seeds: number, seconds: number): CellRates {
  const r: number[] = [];
  let total = 0;
  for (let k = 0; k < seeds; k++) {
    const n = (hitTimes[k] ?? []).filter((t) => t <= seconds + 1e-9).length;
    total += n;
    r.push(n / (seconds / 60));
  }
  return { rates: r, total };
}

// ───────────── main ─────────────
async function main() {
  const args = process.argv.slice(2);
  const arg = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const has = (name: string) => args.includes(`--${name}`);
  const quick = has('quick');
  const save = has('save');
  const verbose = has('verbose');
  const seeds = Number(arg('seeds') ?? (quick ? 4 : 12));
  const seconds = Number(arg('seconds') ?? (quick ? 30 : 60));
  const only = arg('only')?.split(',');
  const strategies = arg('strategy')?.split(',') ?? [...STRATEGIES];
  const jobsN = Number(arg('jobs') ?? Math.max(1, cpus().length - 1));
  const scenarios = SCENARIOS.filter((s) => !only || only.includes(s.id));
  if (only) for (const id of only) if (!SCENARIOS.some((s) => s.id === id)) throw new Error(`unknown scenario "${id}"`);

  const baseline: Baseline | null = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
  const fp = { rules: fingerprint(RULES_PATHS), bond: fingerprint(BOND_PATHS) };

  if (save && (only || has('strategy') || seeds < 12 || seconds < 60)) {
    console.error('--save needs a full run (no --only/--strategy, at least 12 seeds x 60s).');
    process.exit(2);
  }
  if (baseline && !save && (seeds > baseline.seeds || seconds > baseline.seconds)) {
    console.error(`The baseline only has ${baseline.seeds} seeds x ${baseline.seconds}s; ask for at most that.`);
    process.exit(2);
  }

  // ── run every match ──
  const jobs: Job[] = [];
  for (const sc of scenarios) for (const strategy of strategies) for (let k = 0; k < seeds; k++) jobs.push({ scenario: sc.id, strategy, seed: seedFor(k), seconds });
  // Biggest teams first: better load balancing.
  const size = (id: string) => { const s = SCENARIOS.find((x) => x.id === id)!; return Object.values(s.team).reduce((a, b) => a + (b ?? 0), 0) + (s.player ? 1 : 0); };
  jobs.sort((a, b) => size(b.scenario) - size(a.scenario));

  const t0 = performance.now();
  console.log(`Bond gauntlet: ${scenarios.length} scenarios x ${strategies.length} strategies x ${seeds} seeds x ${seconds}s = ${jobs.length} matches`);
  const results = verbose ? runInline(jobs) : await runParallel(jobs, jobsN);
  console.log(`done in ${((performance.now() - t0) / 1000).toFixed(1)}s\n`);

  // ── group into cells ──
  const seedIndex = new Map<number, number>();
  for (let k = 0; k < seeds; k++) seedIndex.set(seedFor(k), k);
  const cells = new Map<string, BaselineCell>();
  for (const r of results) {
    const c = cells.get(key(r.scenario, r.strategy)) ?? { hitTimes: Array.from({ length: seeds }, () => []), shots: 0, msAvg: 0 };
    c.hitTimes[seedIndex.get(r.seed)!] = r.hitTimes.map((t) => Math.round(t * 100) / 100);
    c.shots += r.shots;
    c.msAvg += r.msAvg / seeds;
    cells.set(key(r.scenario, r.strategy), c);
  }

  // ── report ──
  if (baseline && baseline.fingerprint.rules !== fp.rules) {
    console.log('\x1b[33m⚠  The opponents, scenarios or game rules changed since the baseline was saved.');
    console.log('   Results are not comparable to it. Review, then save a new baseline (make gauntlet-save).\x1b[0m\n');
  }
  if (baseline) console.log(`Baseline: ${baseline.savedAt.slice(0, 16).replace('T', ' ')}, Bond code ${baseline.fingerprint.bond === fp.bond ? 'unchanged' : 'CHANGED'} since then.\n`);
  else console.log('No baseline yet: showing raw results. Save one with make gauntlet-save.\n');

  const failures: string[] = [], better: string[] = [];
  const pad = (s: string | number, n: number) => String(s).padStart(n);
  const color = (v: Judgement['verdict'], s: string) =>
    FAILING.includes(v) ? `\x1b[31m${s}\x1b[0m` : v === 'better' || v === 'fixed' ? `\x1b[32m${s}\x1b[0m` : v === 'known-bad' ? `\x1b[33m${s}\x1b[0m` : s;
  const LABEL: Record<Judgement['verdict'], string> = {
    same: 'same', better: '▲ better', worse: '✗ WORSE', 'broke-clean': '✗ HIT (was clean)', 'hit-easy': '✗ HIT (must be 0)',
    'known-bad': '! known failure: must be 0', fixed: '✓ FIXED (now 0)', new: 'new',
  };
  const todo: string[] = [];
  console.log(`${'tier'.padEnd(7)}${'scenario'.padEnd(16)}${'strategy'.padEnd(10)}${pad('base/min', 9)}${pad('now/min', 9)}${pad('hits', 6)}${pad('shots', 7)}${pad('ms/tick', 9)}   verdict`);
  let lastTier: Tier | null = null;
  for (const sc of scenarios) {
    for (const strategy of strategies) {
      const c = cells.get(key(sc.id, strategy))!;
      const now = rates(c.hitTimes, seeds, seconds);
      const b = baseline?.cells[key(sc.id, strategy)];
      const base = b ? rates(b.hitTimes, seeds, seconds) : null;
      const j = judge(sc.tier, base, now);
      if (FAILING.includes(j.verdict)) failures.push(`${sc.id} / ${strategy}: ${LABEL[j.verdict]} (${j.baseMean?.toFixed(2) ?? '-'} → ${j.nowMean.toFixed(2)} hits/min)`);
      if (j.verdict === 'known-bad') todo.push(`${sc.id} / ${strategy}: ${j.nowMean.toFixed(2)} hits/min, should be 0`);
      if (j.verdict === 'better' || j.verdict === 'fixed') better.push(`${sc.id} / ${strategy}: ${j.baseMean!.toFixed(2)} → ${j.nowMean.toFixed(2)} hits/min`);
      if (c.msAvg > MS_BUDGET) failures.push(`${sc.id} / ${strategy}: Bond took ${c.msAvg.toFixed(2)} ms per tick (budget ${MS_BUDGET})`);
      if (lastTier !== null && lastTier !== sc.tier) console.log('');
      lastTier = sc.tier;
      console.log(color(j.verdict,
        `${sc.tier.padEnd(7)}${sc.id.padEnd(16)}${strategy.padEnd(10)}${pad(j.baseMean === null ? '-' : j.baseMean.toFixed(2), 9)}${pad(j.nowMean.toFixed(2), 9)}${pad(now.total, 6)}${pad(c.shots, 7)}${pad(c.msAvg.toFixed(3), 9)}   ${LABEL[j.verdict]}`));
    }
  }

  // Thinking time, relative to the baseline (machine-dependent, so a warning only).
  if (baseline) {
    for (const strategy of strategies) {
      const avg = (src: Record<string, { msAvg: number }> | Map<string, { msAvg: number }>) => {
        const vals = scenarios.map((s) => (src instanceof Map ? src.get(key(s.id, strategy)) : src[key(s.id, strategy)])?.msAvg).filter((x): x is number => x !== undefined);
        return vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
      };
      const was = avg(baseline.cells), now = avg(cells);
      if (now > was * 1.5) console.log(`\n\x1b[33m⚠  ${strategy}: Bond thinks ${(now / was).toFixed(1)}x longer per tick than at baseline (${was.toFixed(3)} → ${now.toFixed(3)} ms).\x1b[0m`);
    }
  }

  console.log(`\nRules: easy = never hit; medium = never hit where the baseline was clean; otherwise worse = +${MIN_EFFECT_ABS}/min and +${MIN_EFFECT_REL * 100}% and z > ${Z_FAIL} across seeds.`);
  if (better.length) console.log(`\n\x1b[32mImproved (${better.length}):\x1b[0m\n  ${better.join('\n  ')}`);
  if (todo.length) console.log(`\n\x1b[33mKnown failures, still to fix (${todo.length}):\x1b[0m\n  ${todo.join('\n  ')}`);
  if (failures.length) console.log(`\n\x1b[31mRegressions (${failures.length}):\x1b[0m\n  ${failures.join('\n  ')}`);

  if (save) {
    const out: Baseline = { savedAt: new Date().toISOString(), seconds, seeds, fingerprint: fp, cells: Object.fromEntries(cells) };
    writeFileSync(BASELINE, JSON.stringify(out, null, 0).replace(/\],"/g, '],\n"') + '\n');
    console.log(`\nSaved baseline to ${relative(ROOT, BASELINE)}${failures.length ? ' (accepting the regressions above)' : ''}.`);
    return;
  }
  if (failures.length) process.exit(1);
  console.log(baseline ? '\n\x1b[32mNo regressions.\x1b[0m' : '');
}

function runInline(jobs: Job[]): MatchResult[] {
  return jobs.map((j) => runMatch(j.scenario, j.strategy, j.seed, j.seconds, { onHit: (info) => console.log(`  HIT ${j.scenario}/${j.strategy} seed ${j.seed}: ${info}`) }));
}

function runParallel(jobs: Job[], n: number): Promise<MatchResult[]> {
  return new Promise((resolve, reject) => {
    const results: MatchResult[] = [];
    let next = 0, done = 0;
    const tty = process.stdout.isTTY;
    const self = fileURLToPath(import.meta.url);
    for (let w = 0; w < Math.min(n, jobs.length); w++) {
      const child = fork(self, ['--worker'], { execArgv: ['--import', 'tsx'], cwd: ROOT });
      const feed = () => { if (next < jobs.length) child.send(jobs[next++]); else child.send('exit'); };
      child.on('message', (r: MatchResult) => {
        results.push(r); done++;
        if (tty) process.stdout.write(`\r  ${done}/${jobs.length} matches`);
        if (done === jobs.length) { if (tty) process.stdout.write('\r\x1b[K'); resolve(results); }
        feed();
      });
      child.on('exit', (code) => { if (code && done < jobs.length) reject(new Error(`worker exited with ${code}`)); });
      feed();
    }
  });
}

// ───────────── entry point ─────────────
if (process.argv.includes('--worker')) {
  process.on('message', (job: Job | 'exit') => {
    if (job === 'exit') process.exit(0);
    process.send!(runMatch(job.scenario, job.strategy, job.seed, job.seconds));
  });
} else {
  await main();
}
