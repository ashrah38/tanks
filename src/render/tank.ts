// Top-down tank drawing in world units. A tank fits within about ±22 of its centre
// (hitbox radius is 18). Hull follows `heading`, turret and barrel follow `aim`.

import { BARREL_LENGTH } from '../sim/constants';
import type { TankPalette } from './theme';

export interface TankPose {
  x: number;
  y: number;
  heading: number;
  aim: number;
}

const TREAD_LEN = 40;
const TREAD_W = 9;
const TREAD_OFF = 13; // tread centre-line distance from hull axis
const LINK = 5; // spacing of tread links

/** Adds the tank's silhouette (hull + treads, then turret + barrel) to the current path. */
export function addShadowPath(ctx: CanvasRenderingContext2D, p: TankPose, recoil: number): void {
  const c = Math.cos(p.heading), s = Math.sin(p.heading);
  // Hull footprint, offset down-right (low to the ground: short offset).
  ctx.setTransform(...compose(ctx, c, s, p.x + 3, p.y + 4));
  ctx.roundRect(-TREAD_LEN / 2, -TREAD_OFF - TREAD_W / 2, TREAD_LEN, TREAD_OFF * 2 + TREAD_W, 7);
  ctx.setTransform(...base);
  // Turret sits higher, so its shadow lands farther away.
  const ca = Math.cos(p.aim), sa = Math.sin(p.aim);
  ctx.setTransform(...compose(ctx, ca, sa, p.x + 5.5, p.y + 7.5));
  ctx.moveTo(9.5, 0);
  ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
  ctx.rect(4 - recoil * 4, -2.6, BARREL_LENGTH - 4, 5.2);
  ctx.setTransform(...base);
}

// Helpers for building rotated paths without save/restore churn.
let base: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
export function captureBase(ctx: CanvasRenderingContext2D): void {
  const m = ctx.getTransform();
  base = [m.a, m.b, m.c, m.d, m.e, m.f];
}
function compose(_ctx: CanvasRenderingContext2D, cos: number, sin: number, tx: number, ty: number): [number, number, number, number, number, number] {
  const [a, b, c, d, e, f] = base;
  // base * translate(tx,ty) * rotate(theta)
  return [
    a * cos + c * sin, b * cos + d * sin,
    -a * sin + c * cos, -b * sin + d * cos,
    a * tx + c * ty + e, b * tx + d * ty + f,
  ];
}

export function drawTank(
  ctx: CanvasRenderingContext2D, p: TankPose, pal: TankPalette,
  odo: number, recoil: number, isBond: boolean,
): void {
  const c = Math.cos(p.heading), s = Math.sin(p.heading);
  // Recoil nudges the whole tank back a hair along the barrel.
  const kx = -Math.cos(p.aim) * recoil * 1.2, ky = -Math.sin(p.aim) * recoil * 1.2;
  ctx.setTransform(...compose(ctx, c, s, p.x + kx, p.y + ky));

  if (pal.glow) {
    // Soft pool of light on the floor: makes Bond easy to find in a crowd. Round, so the
    // hull rotation doesn't matter.
    const g = ctx.createRadialGradient(0, 0, 8, 0, 0, 46);
    g.addColorStop(0, `rgba(${pal.glow.rgb}, ${pal.glow.alpha})`);
    g.addColorStop(1, `rgba(${pal.glow.rgb}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 46, 0, Math.PI * 2);
    ctx.fill();
  }
  if (pal.outline) {
    ctx.fillStyle = pal.outline;
    ctx.beginPath();
    ctx.roundRect(-TREAD_LEN / 2 - 1.6, -TREAD_OFF - TREAD_W / 2 - 1.6, TREAD_LEN + 3.2, TREAD_OFF * 2 + TREAD_W + 3.2, 6);
    ctx.fill();
  }

  // Treads: a rounded band with links that scroll with distance travelled.
  const phase = ((odo % LINK) + LINK) % LINK;
  for (const side of [-1, 1]) {
    const yc = side * TREAD_OFF;
    ctx.fillStyle = pal.tread;
    ctx.beginPath();
    ctx.roundRect(-TREAD_LEN / 2, yc - TREAD_W / 2, TREAD_LEN, TREAD_W, 3.5);
    ctx.fill();
    ctx.fillStyle = pal.treadLink;
    for (let x = -TREAD_LEN / 2 + 1.5 - phase + LINK; x < TREAD_LEN / 2 - 2.5; x += LINK) {
      ctx.fillRect(x, yc - TREAD_W / 2 + 1.4, 1.7, TREAD_W - 2.8);
    }
  }

  // Hull.
  ctx.fillStyle = pal.hull;
  ctx.beginPath();
  ctx.roundRect(-16.5, -11, 33, 22, 6);
  ctx.fill();
  ctx.strokeStyle = pal.hullEdge;
  ctx.lineWidth = 1;
  ctx.stroke();
  // Engine deck panel and front glacis slit.
  ctx.fillStyle = pal.panel;
  ctx.beginPath();
  ctx.roundRect(-13.5, -8, 9, 16, 3);
  ctx.fill();
  ctx.fillStyle = pal.hullEdge;
  ctx.fillRect(-12, -5.5, 6, 1);
  ctx.fillRect(-12, -2.5, 6, 1);
  ctx.fillRect(-12, 0.5, 6, 1);
  ctx.fillRect(-12, 3.5, 6, 1);

  if (isBond) {
    // A small bow tie at the front of the hull: tuxedo, not franchise.
    ctx.fillStyle = pal.ring;
    ctx.beginPath();
    ctx.moveTo(13.2, 0);
    ctx.lineTo(10.4, -3.4); ctx.lineTo(10.4, 3.4); ctx.closePath();
    ctx.moveTo(13.2, 0);
    ctx.lineTo(16, -3.4); ctx.lineTo(16, 3.4); ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(13.2, 0, 1.3, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = pal.panel;
    ctx.fillRect(12.5, -6, 2, 12);
  }

  // Turret + barrel, rotated to aim.
  const ca = Math.cos(p.aim), sa = Math.sin(p.aim);
  ctx.setTransform(...compose(ctx, ca, sa, p.x + kx, p.y + ky));
  const back = recoil * 4;
  ctx.fillStyle = pal.barrel;
  ctx.strokeStyle = pal.barrelEdge;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.roundRect(4 - back, -2.4, BARREL_LENGTH - 4 - 3, 4.8, 1.2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(BARREL_LENGTH - 4.5 - back, -3.3, 4.5, 6.6, 1.4);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = pal.turret;
  ctx.beginPath();
  ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = pal.turretEdge;
  ctx.lineWidth = isBond ? 1.4 : 1;
  ctx.stroke();
  ctx.strokeStyle = pal.ring;
  ctx.lineWidth = isBond ? 0.9 : 1.2;
  ctx.beginPath();
  ctx.arc(0, 0, 6.3, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = pal.hatch;
  ctx.beginPath();
  ctx.arc(-1.5, 0, 3, 0, Math.PI * 2);
  ctx.fill();
  // Specular glint, top-left (world space would be nicer, but this is a fixed offset in world
  // space too because we draw it after resetting the rotation).
  ctx.setTransform(...base);
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath();
  ctx.ellipse(p.x + kx - 3.6, p.y + ky - 4, 3, 1.7, -0.7, 0, Math.PI * 2);
  ctx.fill();
}
