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
import { bestTime, formatTime, submitTime, type RunConfig } from './ui/records';
import { initTheme } from './ui/theme';

initTheme();

const prefs = loadPrefs();
// The sim is deterministic for a given seed (tests and the gauntlet rely on that), so every
// round gets a fresh one: otherwise an untouched round with the same settings replays exactly.
const newSeed = () => (Math.random() * 2 ** 31) | 0;
const game = new Game({
  bondStrategy: prefs.bondStrategy,
  shooterDifficulty: prefs.shooterDifficulty,
  shooterCount: prefs.shooterCount,
  survival: true, // the round ends when Bond is hit; the clock is the score
}, newSeed());

// Speed isn't persisted: with no on-screen control, a remembered slow-mo would confuse.
const state = { paused: false, speed: 1 as Speed, debug: prefs.debug };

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

// ---------- the round: survival clock, game over, records ----------
// A round is one configuration from start to hit. Changing a setting starts a new round,
// so every record belongs to exactly one configuration.
const runConfig = (): RunConfig => ({
  strategy: game.settings.bondStrategy,
  difficulty: game.settings.shooterDifficulty,
  shooters: game.activeShooterCount,
});
const run = { best: bestTime(runConfig()), newBest: false, ended: false };
/** Let the hit land on screen before the card covers it. */
const GAME_OVER_DELAY = 900; // ms
let overTimer = 0;

const againBtn = h('button', { type: 'button', class: 'btn btn-primary' }, icon('reset'), h('span', { class: 'btn-label', text: 'Play again' }));
const overTitle = h('div', { class: 'pause-title' });
const overTime = h('div', { class: 'over-time num' });
const overSub = h('p', { class: 'pause-sub' });
const overOverlay = h('div', { class: 'pause-overlay over-overlay', hidden: true, role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'over-title' },
  h('div', { class: 'pause-card' },
    overTitle,
    overTime,
    overSub,
    againBtn,
    h('p', { class: 'pause-hint' }, 'or press ', h('kbd', { text: 'R' })),
  ),
);
overTitle.id = 'over-title';
frame.append(overOverlay);
againBtn.addEventListener('click', () => reset(true));

/** Called once, on the frame the sim reports Bond was hit. */
function endRound(time: number) {
  run.ended = true;
  run.newBest = submitTime(runConfig(), time);
  run.best = bestTime(runConfig());
  game.input.mouseDown = false;
  overTitle.textContent = 'Bond was hit';
  overTime.textContent = formatTime(time);
  overSub.textContent = run.newBest
    ? 'A new best for these settings.'
    : `Best for these settings: ${formatTime(run.best ?? time)}.`;
  overTimer = window.setTimeout(() => {
    overOverlay.hidden = false;
    againBtn.focus({ preventScroll: true });
  }, GAME_OVER_DELAY);
}

const persist = () => {
  prefs.debug = state.debug;
  savePrefs(prefs);
};

function setPaused(p: boolean) {
  if (p && game.over) return; // nothing to pause: the round is over
  state.paused = p;
  pauseOverlay.hidden = !p;
  frame.classList.toggle('is-paused', p);
  if (p) game.input.mouseDown = false;
  else canvas.focus({ preventScroll: true });
}
function setSpeed(s: Speed) {
  state.speed = s;
  speedBadge.hidden = s === 1;
  speedBadge.textContent = `Slow motion · ${s}x`;
}
function setDebug(on: boolean) {
  state.debug = on;
  hud.setDebug(on);
  persist();
}
/** Start a new round. `focusArena`: hand keyboard focus back to the game (not when a settings control is in use). */
function reset(focusArena = false) {
  game.reset(newSeed());
  renderer.clear(); // the new world's spawn events still play their little pop
  clearTimeout(overTimer);
  overOverlay.hidden = true;
  run.ended = false;
  run.newBest = false;
  run.best = bestTime(runConfig());
  if (focusArena) canvas.focus({ preventScroll: true });
}

// Settings changes start a new round (see "the round" above).
const actions: HudActions = {
  setStrategy(id) { game.setBondStrategy(id); prefs.bondStrategy = id; persist(); reset(); },
  setDifficulty(d) { game.setShooterDifficulty(d); prefs.shooterDifficulty = d; persist(); reset(); },
  setShooterCount(n) { game.setShooterCount(n); prefs.shooterCount = game.settings.shooterCount; persist(); reset(); },
  setDebug,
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
  else if (k === 'r') { if (!e.repeat) reset(true); }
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
  if (game.over && !run.ended) endRound(game.over.time);
  const events = drainEvents(game.world);
  if (events.length) renderer.onEvents(events, game.world);
  // Once the round is over the sim is frozen, but the hit's effects play out in real time.
  renderer.render(game, { debug: state.debug, simDt: game.over ? realDt : simDt });
  hud.update(game.world.stats, { time: game.over?.time ?? game.world.time, over: !!game.over, best: run.best, newBest: run.newBest });
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

if (!introSeen()) showIntro();
document.getElementById('how-to')?.addEventListener('click', () => showIntro());

// Exposed for Playwright tests / console poking.
Object.assign(window as object, { game, renderer });
