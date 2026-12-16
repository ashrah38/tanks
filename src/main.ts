// Entry: wires Game + Renderer + HUD + input, and runs the frame loop.
import './style.css';
import { Game } from './game';
import { Renderer } from './render/renderer';
import { DT } from './sim/constants';
import { drainEvents } from './sim/world';
import { h, icon } from './ui/components';
import { Hud, type HudActions } from './ui/hud';
import { showIntro } from './ui/intro';
import { introSeen, loadPrefs, savePrefs, SPEEDS, type Speed } from './ui/prefs';

const prefs = loadPrefs();
const game = new Game({
  bondStrategy: prefs.bondStrategy,
  shooterDifficulty: prefs.shooterDifficulty,
  shooterCount: prefs.shooterCount,
  fireCooldown: prefs.fireCooldown,
});

const state = { paused: false, speed: prefs.speed as Speed, debug: prefs.debug };

// ---------- DOM ----------
const canvas = document.getElementById('arena') as HTMLCanvasElement;
const frame = document.getElementById('arena-frame') as HTMLElement;
const box = document.getElementById('arena-box') as HTMLElement;
const col = document.getElementById('arena-col') as HTMLElement;
const sidebarSlot = document.getElementById('sidebar') as HTMLElement;
const speedBadge = document.getElementById('speed-badge') as HTMLElement;

const renderer = new Renderer(canvas);

const resumeBtn = h('button', { type: 'button', class: 'btn btn-primary' }, icon('play'), h('span', { class: 'btn-label', text: 'Resume' }));
const pauseOverlay = h('div', { class: 'pause-overlay', hidden: true },
  h('div', { class: 'pause-card' },
    h('div', { class: 'pause-title', text: 'Paused' }),
    h('p', { class: 'pause-sub', text: 'Bond is waiting. He’s good at that.' }),
    resumeBtn,
    h('p', { class: 'pause-hint' }, 'or press ', h('kbd', { text: 'P' })),
  ),
);
frame.append(pauseOverlay);
resumeBtn.addEventListener('click', () => setPaused(false));

const persist = () => {
  prefs.speed = state.speed;
  prefs.debug = state.debug;
  savePrefs(prefs);
};

function setPaused(p: boolean) {
  state.paused = p;
  pauseOverlay.hidden = !p;
  frame.classList.toggle('is-paused', p);
  hud.setPaused(p);
  if (p) game.input.mouseDown = false;
  else canvas.focus({ preventScroll: true });
}
function setSpeed(s: Speed) {
  state.speed = s;
  hud.setSpeed(s);
  speedBadge.hidden = s === 1;
  speedBadge.textContent = `Slow motion · ${s}x`;
  persist();
}
function setDebug(on: boolean) {
  state.debug = on;
  hud.setDebug(on);
  persist();
}
function reset() {
  game.reset();
  renderer.clear(); // the new world's spawn events still play their little pop
}

const actions: HudActions = {
  setStrategy(id) { game.setBondStrategy(id); prefs.bondStrategy = id; persist(); },
  setDifficulty(d) { game.setShooterDifficulty(d); prefs.shooterDifficulty = d; persist(); },
  setShooterCount(n) { game.setShooterCount(n); prefs.shooterCount = game.settings.shooterCount; persist(); },
  setFireCooldown(s) { game.setFireCooldown(s); prefs.fireCooldown = s; persist(); },
  setDebug,
  setSpeed,
  togglePause: () => setPaused(!state.paused),
  reset,
};

const hud = new Hud(prefs, actions);
sidebarSlot.replaceWith(hud.el);
setSpeed(state.speed);
setDebug(state.debug);
setPaused(false);

// ---------- sizing ----------
const stacked = matchMedia('(max-width: 900px)');
const app = document.querySelector('.app') as HTMLElement;
const SIDEBAR_W = 340, GAP = 32, PAD = 32;
function layout() {
  const hint = (col.querySelector('.arena-hint') as HTMLElement | null)?.offsetHeight ?? 0;
  let side: number;
  if (stacked.matches) {
    app.style.maxWidth = '';
    side = box.clientWidth;
  } else {
    // Size from the viewport, then shrink the shell to fit so arena and sidebar sit together.
    const availW = document.documentElement.clientWidth - PAD * 2 - GAP - SIDEBAR_W;
    side = Math.min(availW, box.clientHeight - hint - 12);
    app.style.maxWidth = `${Math.max(0, Math.floor(side)) + GAP + SIDEBAR_W + PAD * 2}px`;
  }
  const s = Math.max(200, Math.floor(side));
  col.style.width = `${s}px`;
  frame.style.width = frame.style.height = `${s}px`;
  renderer.resize(s);
}
new ResizeObserver(layout).observe(box);
window.addEventListener('resize', layout);
stacked.addEventListener('change', layout);
layout();

// ---------- input ----------
game.input.attach(window);
const aimAt = (e: PointerEvent | MouseEvent) => {
  const r = canvas.getBoundingClientRect();
  game.input.mouseWorld = renderer.screenToWorld(e.clientX - r.left, e.clientY - r.top);
};
canvas.addEventListener('pointermove', aimAt);
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  (document.activeElement as HTMLElement | null)?.blur?.();
  aimAt(e);
  if (state.paused) return;
  game.input.mouseDown = true;
  pressTick = game.world.tick;
});
// A quick click can go down and up within one frame, before any sim tick sees it.
// Hold the trigger until at least one tick has run so every click counts.
let pressTick = -1;
let releasePending = false;
const release = () => {
  if (game.world.tick === pressTick) releasePending = true;
  else game.input.mouseDown = false;
};
window.addEventListener('pointerup', release);
window.addEventListener('pointercancel', release);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.('input, select, textarea')) return;
  const k = e.key.toLowerCase();
  if (k === 'p' || (k === 'escape' && state.paused)) { if (!e.repeat) setPaused(!state.paused); }
  else if (k === 'r') { if (!e.repeat) reset(); }
  else if (k === 't') { if (!e.repeat) setDebug(!state.debug); }
  else if (k === '1' || k === '2' || k === '3') setSpeed(SPEEDS[Number(k) - 1]);
});

// Losing focus mid-game pauses nothing, but never leaves the trigger held down.
document.addEventListener('visibilitychange', () => { if (document.hidden) game.input.mouseDown = false; });

// ---------- loop ----------
/**
 * Advance the sim by `simTime` seconds, one tick at a time, so the renderer can record
 * the pose before the final tick and interpolate smoothly with game.alpha.
 */
function advance(simTime: number) {
  let left = Math.min(simTime, 8 * DT);
  while (left > 1e-9) {
    const chunk = Math.min(left, DT);
    renderer.snapshot(game.world);
    if (game.advance(chunk, 1) > 0) {
      renderer.commitSnapshot();
      if (releasePending) { releasePending = false; game.input.mouseDown = false; }
    }
    left -= chunk;
  }
}

let last = performance.now();
function tick(now: number) {
  const realDt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  const simDt = state.paused ? 0 : realDt * state.speed;
  if (simDt > 0) advance(simDt);
  const events = drainEvents(game.world);
  if (events.length) renderer.onEvents(events, game.world);
  renderer.render(game, { debug: state.debug, simDt });
  hud.update(game.world.stats);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

if (!introSeen()) showIntro();
document.getElementById('how-to')?.addEventListener('click', () => showIntro());

// Exposed for Playwright tests / console poking.
Object.assign(window as object, { game, renderer });
