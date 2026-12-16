// The sidebar: scoreboard, arena settings, and playback. Labels and descriptions for
// strategies and difficulties come from the AI registries at runtime.

import { BOND_STRATEGIES } from '../ai/bond';
import { SHOOTER_DIFFICULTIES } from '../ai/shooter';
import type { ShooterDifficulty } from '../ai/shooter/types';
import { MAX_SHOOTERS } from '../sim/constants';
import type { Stats } from '../sim/types';
import { button, h, icon, kbd, segmented, slider, toggle, type Segmented } from './components';
import { COOLDOWN_MAX, COOLDOWN_MIN, SPEEDS, type Prefs, type Speed } from './prefs';

export interface HudActions {
  setStrategy(id: string): void;
  setDifficulty(d: ShooterDifficulty): void;
  setShooterCount(n: number): void;
  setFireCooldown(s: number): void;
  setDebug(on: boolean): void;
  setSpeed(s: Speed): void;
  togglePause(): void;
  reset(): void;
}

const fmt = new Intl.NumberFormat('en-US');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** A number that ticks subtly when it changes. */
class Num {
  readonly el: HTMLElement;
  private value = '';
  private last = 0;
  constructor(cls: string) {
    this.el = h('span', { class: `num ${cls}` });
  }
  set(text: string): void {
    if (text === this.value) return;
    const first = this.value === '';
    this.value = text;
    this.el.textContent = text;
    if (first || reduceMotion.matches) return;
    const now = performance.now();
    if (now - this.last < 90) return; // AI shots can tick every frame; don't strobe
    this.last = now;
    this.el.animate(
      [{ transform: 'translateY(4px)', opacity: 0.35 }, { transform: 'translateY(0)', opacity: 1 }],
      { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    );
  }
}

export class Hud {
  readonly el: HTMLElement;
  private n = {
    hits: new Num('hero-num'),
    shotsYou: new Num('tile-num'),
    shotsAI: new Num('tile-num'),
    near: new Num('tile-num'),
    closest: new Num('tile-num'),
    ff: new Num('tile-num'),
    kills: new Num('tile-num'),
    deaths: new Num('tile-num'),
  };
  private heroCaption = h('p', { class: 'hero-caption' });
  private heroWrap!: HTMLElement;
  private closestUnit = h('span', { class: 'unit', text: 'px' });
  private speed!: Segmented<Speed>;
  private debugSwitch!: ReturnType<typeof toggle>;
  private pauseBtn!: HTMLButtonElement;
  private lastCaption = '';
  private liveText = h('span', { text: 'Live' });
  private live = h('span', { class: 'live' }, h('span', { class: 'live-dot', 'aria-hidden': 'true' }), this.liveText);

  constructor(prefs: Prefs, actions: HudActions) {
    const p = prefs;
    this.el = h('aside', { class: 'sidebar', 'aria-label': 'Scoreboard and settings' },
      this.scoreboard(),
      this.settings(p, actions),
      this.playback(p, actions),
    );
  }

  // ---------- cards ----------
  private scoreboard(): HTMLElement {
    this.heroWrap = h('div', { class: 'hero' },
      h('div', { class: 'hero-label', id: 'hits-label', text: 'Bond hits' }),
      this.n.hits.el,
      this.heroCaption,
    );
    this.n.hits.el.setAttribute('aria-labelledby', 'hits-label');
    const tile = (label: string, ...value: Node[]) =>
      h('div', { class: 'tile' }, h('div', { class: 'tile-label', text: label }), h('div', { class: 'tile-value' }, ...value));
    const shots = h('span', { class: 'pair' }, this.n.shotsYou.el, h('span', { class: 'sep', text: '/' }), this.n.shotsAI.el);
    return h('section', { class: 'card', 'aria-labelledby': 'score-title' },
      h('div', { class: 'card-head' },
        h('h2', { class: 'card-title', id: 'score-title', text: 'Scoreboard' }),
        this.live,
      ),
      this.heroWrap,
      h('div', { class: 'tiles' },
        tile('Shots fired (you / AI)', shots),
        tile('Near misses', this.n.near.el),
        tile('Closest call', this.n.closest.el, this.closestUnit),
        tile('Friendly-fire kills', this.n.ff.el),
        tile('Your kills', this.n.kills.el),
        tile('Times you were destroyed', this.n.deaths.el),
      ),
    );
  }

  private settings(p: Prefs, a: HudActions): HTMLElement {
    // Bond's strategy: segmented when it fits, a select when the registry grows.
    const stratDesc = h('p', { class: 'desc', id: 'strategy-desc' });
    const describeStrategy = (id: string) => {
      stratDesc.textContent = sentence(BOND_STRATEGIES.find((s) => s.id === id)?.description);
    };
    let stratControl: HTMLElement;
    if (BOND_STRATEGIES.length <= 3) {
      stratControl = segmented('Bond’s strategy', BOND_STRATEGIES.map((s) => ({ value: s.id, label: s.label })), p.bondStrategy, (id) => {
        describeStrategy(id);
        a.setStrategy(id);
      }).el;
    } else {
      const sel = h('select', { class: 'select', id: 'strategy' });
      for (const s of BOND_STRATEGIES) sel.append(h('option', { value: s.id, text: s.label, selected: s.id === p.bondStrategy }));
      sel.addEventListener('change', () => { describeStrategy(sel.value); a.setStrategy(sel.value); });
      stratControl = sel;
    }
    describeStrategy(p.bondStrategy);

    const diffDesc = h('p', { class: 'desc' });
    const describeDiff = (id: string) => {
      diffDesc.textContent = sentence(SHOOTER_DIFFICULTIES.find((d) => d.id === id)?.description);
    };
    const diff = segmented('Shooter difficulty', SHOOTER_DIFFICULTIES.map((d) => ({ value: d.id, label: d.label })), p.shooterDifficulty, (d) => {
      describeDiff(d);
      a.setDifficulty(d);
    });
    describeDiff(p.shooterDifficulty);

    const countValue = h('span', { class: 'value num' });
    const showCount = (n: number) => (countValue.textContent = String(n));
    showCount(p.shooterCount);
    const count = slider('shooters', p.shooterCount, 0, MAX_SHOOTERS, 1, (n) => { showCount(n); a.setShooterCount(n); });

    const cdValue = h('span', { class: 'value num' });
    const showCd = (s: number) => (cdValue.textContent = `${s.toFixed(1)}s`);
    showCd(p.fireCooldown);
    const cd = slider('cooldown', p.fireCooldown, COOLDOWN_MIN, COOLDOWN_MAX, 0.1, (s) => { showCd(s); a.setFireCooldown(s); });

    this.debugSwitch = toggle('debug-label', p.debug, (on) => a.setDebug(on));

    return h('section', { class: 'card', 'aria-labelledby': 'settings-title' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', id: 'settings-title', text: 'Arena settings' })),
      h('div', { class: 'field' },
        h('div', { class: 'field-label', text: 'Bond’s strategy' }),
        stratControl,
        stratDesc,
      ),
      h('div', { class: 'field' },
        h('div', { class: 'field-label', text: 'Shooter difficulty' }),
        diff.el,
        diffDesc,
      ),
      h('div', { class: 'field field-slider' },
        h('div', { class: 'row-inline' }, h('label', { class: 'row-label', for: 'shooters', text: 'Shooters' }), countValue),
        count.el,
        h('div', { class: 'scale', 'aria-hidden': 'true' }, h('span', { text: 'None' }), h('span', { text: `${MAX_SHOOTERS}` })),
      ),
      h('div', { class: 'field field-slider' },
        h('div', { class: 'row-inline' }, h('label', { class: 'row-label', for: 'cooldown', text: 'Fire cooldown' }), cdValue),
        cd.el,
        h('div', { class: 'scale', 'aria-hidden': 'true' }, h('span', { text: 'Rapid' }), h('span', { text: 'Patient' })),
      ),
      h('div', { class: 'row' },
        h('div', {},
          h('div', { class: 'row-label', id: 'debug-label', text: 'Show Bond’s thinking' }),
          h('div', { class: 'row-sub', text: 'Draws what he considers each tick' }),
        ),
        this.debugSwitch.el,
      ),
    );
  }

  private playback(p: Prefs, a: HudActions): HTMLElement {
    this.pauseBtn = button('Pause', 'primary', () => a.togglePause(), icon('pause'));
    this.pauseBtn.classList.add('btn-grow');
    const reset = button('Reset', 'secondary', () => a.reset(), icon('reset'));
    this.speed = segmented('Speed', SPEEDS.map((s) => ({ value: s, label: `${s}x` })), p.speed, (s) => a.setSpeed(s));
    const sc = (keys: string[], label: string) => h('span', { class: 'shortcut' }, kbd(...keys), label);
    return h('section', { class: 'card', 'aria-labelledby': 'playback-title' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', id: 'playback-title', text: 'Playback' })),
      h('div', { class: 'btn-row' }, this.pauseBtn, reset),
      h('div', { class: 'field' },
        h('div', { class: 'field-label', text: 'Speed' }),
        this.speed.el,
        h('p', { class: 'desc', text: 'Slow motion is the best way to watch him think.' }),
      ),
      h('div', { class: 'shortcuts', 'aria-label': 'Keyboard shortcuts' },
        sc(['P'], 'Pause'), sc(['R'], 'Reset'), sc(['1', '2', '3'], 'Speed'), sc(['T'], 'Thinking'),
      ),
    );
  }

  // ---------- reflect state ----------
  setPaused(paused: boolean): void {
    this.pauseBtn.replaceChildren(icon(paused ? 'play' : 'pause'), h('span', { class: 'btn-label', text: paused ? 'Resume' : 'Pause' }));
    this.pauseBtn.setAttribute('aria-pressed', String(paused));
    this.live.classList.toggle('is-paused', paused);
    this.liveText.textContent = paused ? 'Paused' : 'Live';
  }
  setSpeed(s: Speed): void { this.speed.set(s); }
  setDebug(on: boolean): void { this.debugSwitch.set(on); }

  update(s: Stats): void {
    const n = this.n;
    n.hits.set(fmt.format(s.bondHits));
    n.shotsYou.set(fmt.format(s.shotsByPlayer));
    n.shotsAI.set(fmt.format(s.shotsByAI));
    n.near.set(fmt.format(s.nearMisses));
    const has = Number.isFinite(s.closestCall);
    n.closest.set(has ? s.closestCall.toFixed(1) : '—');
    this.closestUnit.hidden = !has;
    n.ff.set(fmt.format(s.friendlyFireKills));
    n.kills.set(fmt.format(s.playerKills));
    n.deaths.set(fmt.format(s.playerDeaths));

    const total = s.shotsByPlayer + s.shotsByAI;
    let caption: string;
    if (s.bondHits > 0) caption = `${s.bondHits === 1 ? 'One shot' : `${fmt.format(s.bondHits)} shots`} got through. That wasn’t supposed to happen.`;
    else if (total === 0) caption = 'Nobody has fired yet. Go on.';
    else caption = `Out of ${fmt.format(total)} ${total === 1 ? 'shot' : 'shots'} fired. Not a scratch.`;
    if (caption !== this.lastCaption) {
      this.lastCaption = caption;
      this.heroCaption.textContent = caption;
    }
    this.heroWrap.classList.toggle('is-hit', s.bondHits > 0);
  }
}

/** Registry descriptions are written by other modules: make sure they read as a sentence. */
function sentence(text: string | undefined): string {
  const t = (text ?? '').trim();
  if (!t || t.toLowerCase() === 'placeholder') return 'Details coming soon.';
  const s = t[0].toUpperCase() + t.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}
