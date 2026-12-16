import { describe, expect, it } from 'vitest';
import { interceptAngle, leadShot, solveIntercept } from '../src/ai/shooter/intercept';
import { BULLET_SPEED, DT, TANK_SPEED } from '../src/sim/constants';
import type { TankInput } from '../src/sim/types';
import { add, dist, fromAngle, scale, v } from '../src/sim/vec';
import { emptyWorld, place, run, ticks } from './helpers';

describe('solveIntercept (pure math)', () => {
  it('a stationary target: aim straight at it, t = distance / speed', () => {
    const sol = solveIntercept(v(0, 0), 400, v(300, 400), v(0, 0))!;
    expect(sol.t).toBeCloseTo(500 / 400, 9);
    expect(sol.angle).toBeCloseTo(Math.atan2(400, 300), 9);
  });

  it('the meeting point is really reachable: |P + V t - S| = s t', () => {
    let r = 7;
    const rnd = () => ((r = (Math.imul(r, 1103515245) + 12345) | 0) >>> 0) / 4294967296;
    for (let i = 0; i < 500; i++) {
      const S = v(rnd() * 1000, rnd() * 1000);
      const P = v(rnd() * 1000, rnd() * 1000);
      const V = fromAngle(rnd() * Math.PI * 2, rnd() * 399); // slower than the bullet
      const sol = solveIntercept(S, 400, P, V);
      expect(sol).not.toBeNull();
      const meet = add(P, scale(V, sol!.t));
      expect(sol!.t).toBeGreaterThanOrEqual(0);
      expect(dist(meet, S)).toBeCloseTo(400 * sol!.t, 6);
      // And the bullet fired along `angle` is at the meeting point at time t.
      expect(dist(add(S, fromAngle(sol!.angle, 400 * sol!.t)), meet)).toBeLessThan(1e-6);
    }
  });

  it('picks the earliest meeting when there are two', () => {
    // A faster target crossing in front of us meets the bullet's circle twice.
    const sol = solveIntercept(v(0, 0), 400, v(-300, 100), v(500, 0))!;
    expect(sol).not.toBeNull();
    // Both roots of (500²-400²)t² + 2(-300*500)t + (300²+100²) = 0:
    const a = 500 ** 2 - 400 ** 2, b = 2 * -300 * 500, c = 300 ** 2 + 100 ** 2;
    const t1 = (-b - Math.sqrt(b * b - 4 * a * c)) / (2 * a);
    expect(sol.t).toBeCloseTo(t1, 9);
  });

  it('returns null when the target outruns the bullet', () => {
    // Faster, moving straight away.
    expect(interceptAngle(v(0, 0), 400, v(100, 0), v(500, 0))).toBeNull();
    // Faster, crossing too far away for the bullet's circle to ever touch its path.
    expect(interceptAngle(v(0, 0), 400, v(0, 100), v(1000, 0))).toBeNull();
    // Equal speed, moving away: the gap never closes.
    expect(interceptAngle(v(0, 0), 400, v(100, 0), v(400, 0))).toBeNull();
  });

  it('equal speeds, target approaching: the linear case', () => {
    const sol = solveIntercept(v(0, 0), 400, v(100, 0), v(-400, 0))!;
    expect(sol.t).toBeCloseTo(0.125, 9);
    expect(sol.point.x).toBeCloseTo(50, 9);
  });
});

describe('leadShot in the real simulation', () => {
  /**
   * A shooter at `from` fires once at Bond, who moves with a constant input.
   * Returns Bond hits (1 = the bullet met Bond).
   */
  function shootAtMovingBond(from: { x: number; y: number }, move: { x: number; y: number }, lead: boolean): number {
    const w = emptyWorld();
    const bond = place(w, 'bond', v(500, 500));
    const shooter = place(w, 'shooter', from);
    const bondInput: TankInput = { move, aim: 0, fire: false };
    // Let Bond get moving so bond.vel is its real velocity.
    run(w, 3, new Map([[bond.id, bondInput]]));
    const sol = lead
      ? leadShot(shooter, v(), bond, bond.vel, DT)!
      : { angle: Math.atan2(bond.pos.y - shooter.pos.y, bond.pos.x - shooter.pos.x) };
    run(w, 1, new Map([[bond.id, bondInput], [shooter.id, { move: v(), aim: sol.angle, fire: true }]]));
    expect(w.bullets.length).toBe(1);
    run(w, ticks(3), new Map([[bond.id, bondInput]]));
    return w.stats.bondHits;
  }

  const shooters = [v(150, 500), v(500, 120), v(820, 820), v(250, 250)];
  const moves = [0, 0.25, 0.5, 0.75, 1].flatMap((speed) =>
    [0, 1, 2, 3, 4, 5, 6, 7].map((k) => fromAngle((k * Math.PI) / 4, speed)),
  );

  it('the bullet meets Bond for a range of target velocities and directions', () => {
    let misses = 0;
    for (const s of shooters) for (const m of moves) if (shootAtMovingBond(s, m, true) !== 1) misses++;
    expect(misses).toBe(0);
  });

  it('(control) aiming at the current position misses fast crossing targets', () => {
    // Bond crossing the line of fire at full speed from 350 units away.
    expect(shootAtMovingBond(v(150, 500), v(0, 1), false)).toBe(0);
    expect(shootAtMovingBond(v(150, 500), v(0, 1), true)).toBe(1);
  });

  it('accounts for the shooter moving on the tick it fires', () => {
    const w = emptyWorld();
    const bond = place(w, 'bond', v(500, 500));
    const shooter = place(w, 'shooter', v(150, 300));
    const bondInput: TankInput = { move: v(0, -1), aim: 0, fire: false };
    run(w, 3, new Map([[bond.id, bondInput]]));
    const myMove = v(0, 1);
    const sol = leadShot(shooter, myMove, bond, bond.vel, DT)!;
    run(w, 1, new Map([[bond.id, bondInput], [shooter.id, { move: myMove, aim: sol.angle, fire: true }]]));
    run(w, ticks(3), new Map([[bond.id, bondInput]]));
    expect(w.stats.bondHits).toBe(1);
  });

  it('flight time matches the simulated flight', () => {
    const sol = leadShot({ pos: v(100, 500) }, v(), { pos: v(500, 500) }, v(0, TANK_SPEED), DT)!;
    // Meeting point is reachable by the bullet from the muzzle in exactly t seconds.
    const muzzle = add(v(100, 500), fromAngle(sol.angle, 26));
    expect(dist(muzzle, sol.point)).toBeCloseTo(BULLET_SPEED * sol.t, 6);
  });
});
