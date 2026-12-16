// Registry of shooter difficulties. The UI lists these; Game calls create() once per shooter tank.
import { DumbShooter } from './dumb';
import { SmartShooter } from './smart';
import { TacticalShooter } from './tactical';
import type { ShooterDifficultyInfo } from './types';

export const SHOOTER_DIFFICULTIES: ShooterDifficultyInfo[] = [
  {
    id: 'dumb',
    label: 'Dumb',
    description: 'Aims at where Bond is right now, wanders aimlessly and fires whenever it can.',
    create: () => new DumbShooter(),
  },
  {
    id: 'smart',
    label: 'Smart',
    description: 'Leads every shot to where Bond will be, keeps a steady range and never fires through a teammate.',
    create: () => new SmartShooter(),
  },
  {
    id: 'tactical',
    label: 'Tactical',
    description: 'Surrounds Bond for crossfire and fires coordinated volleys, each shot covering a different escape.',
    create: () => new TacticalShooter(),
  },
];

export { DumbShooter, SmartShooter, TacticalShooter };
export { solveIntercept, interceptAngle, leadShot } from './intercept';
