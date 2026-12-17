import type { Controller } from '../../controllers/types';

export type ShooterDifficulty = 'dumb' | 'smart' | 'hunter';

export interface ShooterDifficultyInfo {
  id: ShooterDifficulty;
  label: string;
  description: string;
  /** If set, this difficulty always fields exactly this many shooters (the count slider locks). */
  lockedCount?: number;
  /** One controller instance per shooter tank (brains may keep per-tank state). */
  create(): Controller;
}
