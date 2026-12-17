// The gauntlet's scenarios: who Bond faces, and how strictly each result is judged.
//
// Tiers decide the rule (see compare.ts):
//   easy    Bond must NEVER be hit. Any hit at all is a failure.
//   medium  Never hit, wherever the baseline is clean; otherwise it must not get worse.
//   hard    Bond is expected to take some hits; it must not get significantly worse.
//
// Like opponents.ts, treat existing scenarios as frozen: change one and its baseline is
// meaningless. Add new ones instead (then save a new baseline).

import type { OpponentKind } from './opponents';

export type Tier = 'easy' | 'medium' | 'hard';

export interface Scenario {
  id: string;
  tier: Tier;
  about: string;
  /** The shooters (all start at random spawn points). */
  team: Partial<Record<OpponentKind, number>>;
  /** Also field one human-like opponent as the PLAYER tank (kind 'player', like you in the game). */
  player?: OpponentKind;
  /** Where Bond starts (default: arena centre). */
  bondStart?: { x: number; y: number };
}

export const SCENARIOS: Scenario[] = [
  // ── easy: these must never land a hit ──
  { id: 'direct3', tier: 'easy', about: '3 direct-aim shooters', team: { direct: 3 } },
  { id: 'direct8', tier: 'easy', about: '8 direct-aim shooters', team: { direct: 8 } },
  { id: 'spray8', tier: 'easy', about: '8 random sprayers, nonstop fire', team: { spray: 8 } },
  { id: 'lead1', tier: 'easy', about: '1 leading sniper', team: { lead: 1 } },
  { id: 'lead3', tier: 'easy', about: '3 leading snipers', team: { lead: 3 } },
  { id: 'dumb3', tier: 'easy', about: 'game "Dumb" x3', team: { dumb: 3 } },

  // ── medium ──
  { id: 'lead8', tier: 'medium', about: '8 leading snipers', team: { lead: 8 } },
  { id: 'dumb8', tier: 'medium', about: 'game "Dumb" x8', team: { dumb: 8 } },
  { id: 'smart3', tier: 'medium', about: 'game "Smart" x3', team: { smart: 3 } },
  { id: 'smart8', tier: 'medium', about: 'game "Smart" x8', team: { smart: 8 } },
  { id: 'human', tier: 'medium', about: 'a human-like player, alone', team: {}, player: 'human' },
  { id: 'human+smart3', tier: 'medium', about: 'human-like player with 3 "Smart"', team: { smart: 3 }, player: 'human' },
  { id: 'corner-smart3', tier: 'medium', about: 'Bond starts in a corner vs 3 "Smart"', team: { smart: 3 }, bondStart: { x: 40, y: 40 } },

  // ── hard: hits expected; just don't get worse ──
  { id: 'humanAggro', tier: 'hard', about: 'an aggressive human-like player (pushes to ~90 units)', team: {}, player: 'humanAggro' },
  { id: 'rush1', tier: 'hard', about: '1 keyboard-style rusher', team: { rush: 1 } },
  { id: 'rush2', tier: 'hard', about: '2 rushers', team: { rush: 2 } },
  { id: 'chase1', tier: 'hard', about: '1 perfect pursuer', team: { chase: 1 } },
  { id: 'mix8', tier: 'hard', about: '6 snipers + 2 rushers', team: { lead: 6, rush: 2 } },
  { id: 'hunter1', tier: 'hard', about: '1 Hunter', team: { hunter: 1 } },
  { id: 'hunter2', tier: 'hard', about: '2 Hunters (the game\'s Hunter mode)', team: { hunter: 2 } },
  { id: 'hunter2+smart3', tier: 'hard', about: '2 Hunters with 3 "Smart" in support', team: { hunter: 2, smart: 3 } },
];

export const STRATEGIES = ['sampling', 'vo'] as const;
