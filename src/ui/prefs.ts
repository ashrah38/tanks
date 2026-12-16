// Settings persisted between visits. Everything is validated on load, so a stale or
// hand-edited localStorage entry can never put the game into a bad state.

import { BOND_STRATEGIES } from '../ai/bond';
import { SHOOTER_DIFFICULTIES } from '../ai/shooter';
import type { ShooterDifficulty } from '../ai/shooter/types';
import { DEFAULT_SETTINGS } from '../game';
import { MAX_SHOOTERS } from '../sim/constants';

export const SPEEDS = [0.25, 0.5, 1] as const;
export type Speed = (typeof SPEEDS)[number];

export interface Prefs {
  bondStrategy: string;
  shooterDifficulty: ShooterDifficulty;
  shooterCount: number;
  fireCooldown: number;
  speed: Speed;
  debug: boolean;
}

const KEY = 'bond-arena:prefs';
const INTRO_KEY = 'bond-arena:intro-seen';

export const COOLDOWN_MIN = 0.3;
export const COOLDOWN_MAX = 2.0;

export function loadPrefs(): Prefs {
  let raw: Partial<Prefs> = {};
  try {
    raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch {
    raw = {};
  }
  const num = (x: unknown, lo: number, hi: number, d: number) =>
    typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
  return {
    bondStrategy: BOND_STRATEGIES.some((s) => s.id === raw.bondStrategy) ? raw.bondStrategy! : (BOND_STRATEGIES[0]?.id ?? DEFAULT_SETTINGS.bondStrategy),
    shooterDifficulty: SHOOTER_DIFFICULTIES.some((d) => d.id === raw.shooterDifficulty) ? raw.shooterDifficulty! : DEFAULT_SETTINGS.shooterDifficulty,
    shooterCount: Math.round(num(raw.shooterCount, 0, MAX_SHOOTERS, DEFAULT_SETTINGS.shooterCount)),
    fireCooldown: Math.round(num(raw.fireCooldown, COOLDOWN_MIN, COOLDOWN_MAX, DEFAULT_SETTINGS.fireCooldown) * 10) / 10,
    speed: (SPEEDS as readonly number[]).includes(raw.speed as number) ? (raw.speed as Speed) : 1,
    debug: raw.debug === true,
  };
}

export function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode or quota: settings just won't persist */
  }
}

export function introSeen(): boolean {
  try {
    return localStorage.getItem(INTRO_KEY) === '1';
  } catch {
    return true;
  }
}

export function markIntroSeen(): void {
  try {
    localStorage.setItem(INTRO_KEY, '1');
  } catch {
    /* ignore */
  }
}
