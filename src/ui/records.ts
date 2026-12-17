// Best survival times, one per configuration. Lasting 40s against 8 Hunters and against
// 2 "Dumb" shooters are different achievements, so each combination of Bond's strategy,
// shooter difficulty and shooter count keeps its own record.

const KEY = 'bond-arena:best-times';

export interface RunConfig { strategy: string; difficulty: string; shooters: number }

const configKey = (c: RunConfig) => `${c.strategy}|${c.difficulty}|${c.shooters}`;

function load(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/** The record for this configuration, in seconds (null if never played to the end). */
export function bestTime(c: RunConfig): number | null {
  const t = load()[configKey(c)];
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : null;
}

/** Record a finished run. Returns true if it beat (or set) the record. */
export function submitTime(c: RunConfig, seconds: number): boolean {
  const all = load();
  const k = configKey(c);
  const prev = all[k];
  if (typeof prev === 'number' && prev >= seconds) return false;
  all[k] = seconds;
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private mode or quota: the record just won't persist */
  }
  return true;
}

/** 83.4 → "1:23.4". Tenths, always: the clock is the score. */
export function formatTime(seconds: number): string {
  const tenths = Math.floor(seconds * 10 + 1e-6);
  const m = Math.floor(tenths / 600);
  const s = Math.floor((tenths % 600) / 10);
  return `${m}:${String(s).padStart(2, '0')}.${tenths % 10}`;
}
