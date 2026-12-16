// ============================================================================
// Intercept: "where do I aim so my bullet MEETS a moving target?"
// ============================================================================
//
// Aiming at where the target IS only works if it stands still. A bullet needs
// time to arrive, and meanwhile the target moves. So we aim at where the target
// WILL BE at the moment the bullet gets there. That moment is unknown, and so is
// the meeting point, but we can solve for both at once.
//
// Setup (all vectors are 2D):
//   S  shooter position (where the bullet starts)
//   s  bullet speed (a scalar: we choose the direction, not the speed)
//   P  target position now
//   V  target velocity (assumed constant while the bullet flies)
//
// After t seconds:
//   the target is at        P + V t
//   the bullet can be ANYWHERE on a circle of radius  s t  around S
//   (because we can still pick any direction).
//
// They meet when the target's position lies on that circle:
//
//     |P + V t - S| = s t
//
// Let D = P - S (target relative to shooter). Square both sides (both are >= 0
// so nothing is lost) and expand the dot product:
//
//     (D + V t)·(D + V t) = s² t²
//     D·D + 2 (D·V) t + (V·V) t² = s² t²
//
// Move everything to one side and you get an ordinary quadratic in t:
//
//     (V·V - s²) t²  +  2 (D·V) t  +  D·D  =  0
//      \_______/        \_____/       \_/
//          a               b           c
//
// Solve with the quadratic formula. Each positive root is a moment when the
// bullet COULD meet the target; we want the earliest one (less time for the
// target to change its mind, and the bullet won't fly past it first).
//
// Some intuition about the coefficients:
//   * a < 0 when the bullet is faster than the target (our case: 400 vs 160).
//     Then c >= 0 and a < 0 means the roots have opposite signs (their product
//     is c/a <= 0), so there is ALWAYS exactly one positive root: a faster
//     bullet can always catch the target eventually.
//   * a > 0 when the target is faster. Then it may outrun the bullet entirely
//     (discriminant < 0, or both roots negative): no solution, return null.
//   * a = 0 when speeds are equal: the t² term vanishes and the equation is
//     linear, b t + c = 0, so t = -c / b. It has a positive solution only if
//     the target is coming toward us (D·V < 0).
//
// Once we know t, the meeting point is  M = P + V t  and the aim is just the
// direction from S to M: atan2(M.y - S.y, M.x - S.x).
// ============================================================================

import { BARREL_LENGTH, BULLET_SPEED, TANK_SPEED } from '../../sim/constants';
import type { Tank } from '../../sim/types';
import { add, dot, scale, sub, type Vec2 } from '../../sim/vec';

export interface InterceptSolution {
  /** Aim angle in radians (what TankInput.aim wants). */
  angle: number;
  /** Seconds until the bullet meets the target. */
  t: number;
  /** Where they meet. */
  point: Vec2;
}

/** Below this, a coefficient counts as zero (avoids dividing by ~0). */
const EPS = 1e-9;

/**
 * Solve the intercept problem described at the top of this file.
 * Returns the aim angle (plus time and meeting point), or null if the bullet
 * can never reach the target.
 */
export function solveIntercept(
  shooter: Vec2,
  bulletSpeed: number,
  targetPos: Vec2,
  targetVel: Vec2,
): InterceptSolution | null {
  const D = sub(targetPos, shooter);
  const a = dot(targetVel, targetVel) - bulletSpeed * bulletSpeed;
  const b = 2 * dot(D, targetVel);
  const c = dot(D, D);

  let t: number;
  if (c < EPS) {
    // Already on top of the target: any direction "hits" immediately.
    t = 0;
  } else if (Math.abs(a) < EPS) {
    // Equal speeds: linear equation b t + c = 0.
    if (Math.abs(b) < EPS) return null;
    t = -c / b;
    if (t <= 0) return null;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null; // the circle and the target's path never touch
    const sq = Math.sqrt(disc);
    const t1 = (-b - sq) / (2 * a);
    const t2 = (-b + sq) / (2 * a);
    // Smallest positive root.
    const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
    if (lo > 0) t = lo;
    else if (hi > 0) t = hi;
    else return null; // both meetings happened "in the past"
  }

  const point = add(targetPos, scale(targetVel, t));
  return { angle: Math.atan2(point.y - shooter.y, point.x - shooter.x), t, point };
}

/** Convenience wrapper: just the angle (or null), as in the textbook statement of the problem. */
export function interceptAngle(shooter: Vec2, bulletSpeed: number, targetPos: Vec2, targetVel: Vec2): number | null {
  return solveIntercept(shooter, bulletSpeed, targetPos, targetVel)?.angle ?? null;
}

// ----------------------------------------------------------------------------
// Two real-world wrinkles our game adds on top of the textbook problem.
//
// 1) The bullet doesn't start at the tank's center: it appears at the end of
//    the barrel, BARREL_LENGTH ahead in the aim direction. That start point
//    depends on the angle we're solving for, which looks circular. Trick: a
//    bullet that starts BARREL_LENGTH along the barrel is exactly the same as
//    a bullet fired from the CENTER a little earlier, k = BARREL_LENGTH / s
//    seconds ago. "Fired earlier" is the same as "the target is k seconds
//    behind where it is", so we solve from the center against the target's
//    position shifted back by V·k. Solved, no circularity. (The returned t is
//    then the bullet's flight time counted from the muzzle.)
//
// 2) The sim's order inside one step is: move tanks, THEN spawn bullets. So the
//    shot we request this tick leaves from where we'll be after this tick's
//    move, and the target will also have taken one more step by then. We pass
//    both "one tick later" positions in.
// ----------------------------------------------------------------------------

/**
 * Lead-aim from a tank at a target that is assumed to move with `assumedVel`.
 * `selfMove` is the move input this tank is about to send (length <= 1), so we
 * aim from where the barrel will actually be when the bullet spawns.
 */
export function leadShot(
  self: Pick<Tank, 'pos'>,
  selfMove: Vec2,
  target: Pick<Tank, 'pos'>,
  assumedVel: Vec2,
  dt: number,
  bulletSpeed = BULLET_SPEED,
): InterceptSolution | null {
  const center = add(self.pos, scale(selfMove, TANK_SPEED * dt));
  const targetAtSpawn = add(target.pos, scale(assumedVel, dt));
  const k = BARREL_LENGTH / bulletSpeed;
  const shifted = sub(targetAtSpawn, scale(assumedVel, k));
  const sol = solveIntercept(center, bulletSpeed, shifted, assumedVel);
  if (!sol) return null;
  // Report flight time from the muzzle and the true meeting point.
  const t = Math.max(0, sol.t - k);
  return { angle: sol.angle, t, point: add(targetAtSpawn, scale(assumedVel, t)) };
}
