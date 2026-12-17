// Registry of shooter difficulties. The UI lists these; Game calls create() once per shooter tank.
//
// The menu names are relative, so they don't match the class names one-to-one:
//   Dumb   = SmartShooter     (leads its shots, but every tank plays alone)
//   Smart  = TacticalShooter  (SmartShooter plus teamwork: flanking and volleys)
//   Hunter = HunterShooter    (built to actually hit Bond; see hunter.ts)
import { HunterShooter } from './hunter';
import { SmartShooter } from './smart';
import { TacticalShooter } from './tactical';
import type { ShooterDifficultyInfo } from './types';

export const SHOOTER_DIFFICULTIES: ShooterDifficultyInfo[] = [
  {
    id: 'dumb',
    label: 'Dumb',
    description: 'Leads every shot to where Bond will be, but each tank plays alone.',
    create: () => new SmartShooter(),
  },
  {
    id: 'smart',
    label: 'Smart',
    description: 'Surrounds Bond for crossfire and fires coordinated volleys, each shot covering a different escape.',
    create: () => new TacticalShooter(),
  },
  {
    id: 'hunter',
    label: 'Hunter',
    description: 'A pair that cuts inside Bond’s escape loop and fires from point-blank. Built to actually hit him.',
    lockedCount: 2,
    create: () => new HunterShooter(),
  },
];

export { HunterShooter, SmartShooter, TacticalShooter };
export { solveIntercept, interceptAngle, leadShot } from './intercept';
