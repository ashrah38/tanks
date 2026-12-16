import type { Controller } from '../../controllers/types';

export type ShooterDifficulty = 'dumb' | 'smart' | 'tactical';

export interface ShooterDifficultyInfo {
  id: ShooterDifficulty;
  label: string;
  description: string;
  /** One controller instance per shooter tank (brains may keep per-tank state). */
  create(): Controller;
}
