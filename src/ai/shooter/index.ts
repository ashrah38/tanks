// Registry of shooter difficulties. PLACEHOLDER: all three use a trivial direct-aim brain
// until the real implementations land.
import type { Controller } from '../../controllers/types';
import type { Tank, TankInput, World } from '../../sim/types';
import { getBond } from '../../sim/world';
import type { ShooterDifficulty, ShooterDifficultyInfo } from './types';

class PlaceholderShooter implements Controller {
  update(world: World, self: Tank): TankInput {
    const bond = getBond(world);
    if (!bond) return { move: { x: 0, y: 0 }, aim: self.aim, fire: false };
    return { move: { x: 0, y: 0 }, aim: Math.atan2(bond.pos.y - self.pos.y, bond.pos.x - self.pos.x), fire: true };
  }
}

export const SHOOTER_DIFFICULTIES: ShooterDifficultyInfo[] = (['dumb', 'smart', 'tactical'] as ShooterDifficulty[]).map((id) => ({
  id, label: id[0].toUpperCase() + id.slice(1), description: 'placeholder', create: () => new PlaceholderShooter(),
}));
