// PLACEHOLDER entry: wires Game + Renderer + input. To be replaced with the polished UI.
import { Game } from './game';
import { Renderer } from './render/renderer';
import { drainEvents } from './sim/world';

const canvas = document.getElementById('arena') as HTMLCanvasElement;
canvas.style.cssText = 'width:100vw;height:100vh;display:block';
document.body.style.margin = '0';
const game = new Game();
const renderer = new Renderer(canvas);
game.input.attach(window);
canvas.addEventListener('mousemove', (e) => { const r = canvas.getBoundingClientRect(); game.input.mouseWorld = renderer.screenToWorld(e.clientX - r.left, e.clientY - r.top); });
canvas.addEventListener('mousedown', () => (game.input.mouseDown = true));
window.addEventListener('mouseup', () => (game.input.mouseDown = false));

// Exposed for Playwright tests / console poking.
(window as unknown as { game: Game }).game = game;

let last = performance.now();
function frame(now: number) {
  const dt = (now - last) / 1000;
  last = now;
  game.advance(dt);
  renderer.onEvents(drainEvents(game.world));
  renderer.render(game, true, dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
