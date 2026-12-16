import type { Controller } from './types';
import type { Tank, TankInput, World } from '../sim/types';
import { norm, v, type Vec2 } from '../sim/vec';

/**
 * Raw input state. The UI layer writes into this (keys, mouse in WORLD coords);
 * the controller turns it into a TankInput each tick.
 */
export class InputState {
  keys = new Set<string>();
  mouseWorld: Vec2 = v(500, 500);
  mouseDown = false;

  attach(target: Window): () => void {
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('input, select, textarea')) return;
      this.keys.add(e.key.toLowerCase());
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) e.preventDefault();
    };
    const up = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());
    const blur = () => { this.keys.clear(); this.mouseDown = false; };
    target.addEventListener('keydown', down);
    target.addEventListener('keyup', up);
    target.addEventListener('blur', blur);
    return () => {
      target.removeEventListener('keydown', down);
      target.removeEventListener('keyup', up);
      target.removeEventListener('blur', blur);
    };
  }
}

export class KeyboardMouseController implements Controller {
  private input: InputState;
  constructor(input: InputState) {
    this.input = input;
  }

  update(_world: World, self: Tank): TankInput {
    const k = this.input.keys;
    const x = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
    const y = (k.has('s') || k.has('arrowdown') ? 1 : 0) - (k.has('w') || k.has('arrowup') ? 1 : 0);
    const m = this.input.mouseWorld;
    return {
      move: norm(v(x, y)),
      aim: Math.atan2(m.y - self.pos.y, m.x - self.pos.x),
      fire: this.input.mouseDown || k.has(' '),
    };
  }
}
