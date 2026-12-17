// The sidebar: scoreboard and arena settings. Labels and descriptions for
// strategies and difficulties come from the AI registries at runtime.

import { BOND_STRATEGIES } from '../ai/bond';
import { SHOOTER_DIFFICULTIES } from '../ai/shooter';
import type { ShooterDifficulty } from '../ai/shooter/types';
import { MAX_SHOOTERS } from '../sim/constants';
import type { Stats } from '../sim/types';
import { h, icon, segmented, slider, toggle } from './components';
import { currentTheme, toggleTheme } from './theme';
import type { Prefs } from './prefs';

export interface HudActions {
  setStrategy(id: string): void;
  setDifficulty(d: ShooterDifficulty): void;
  setShooterCount(n: number): void;
  setDebug(on: boolean): void;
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
    shots: new Num('tile-num'),
  };
  private heroCaption = h('p', { class: 'hero-caption' });
  private heroWrap!: HTMLElement;
  private debugSwitch!: ReturnType<typeof toggle>;
  private lastCaption = '';
  private themeBtn = h('button', { type: 'button', class: 'theme-btn' });

  constructor(prefs: Prefs, actions: HudActions) {
    const p = prefs;
    this.syncThemeBtn();
    this.themeBtn.addEventListener('click', () => toggleTheme());
    // Mouse clicks shouldn't leave focus here: Space is the fire key.
    this.themeBtn.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') this.themeBtn.blur(); });
    document.addEventListener('themechange', () => this.syncThemeBtn());
    this.el = h('aside', { class: 'sidebar', 'aria-label': 'Scoreboard and settings' },
      this.scoreboard(),
      this.settings(p, actions),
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
    return h('section', { class: 'card', 'aria-labelledby': 'score-title' },
      h('div', { class: 'card-head' },
        h('h2', { class: 'card-title', id: 'score-title', text: 'Scoreboard' }),
        this.themeBtn,
      ),
      this.heroWrap,
      h('div', { class: 'tiles' },
        tile('Shots fired', this.n.shots.el),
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
    // Shooter count. Some difficulties (Hunter) field a fixed team: the slider locks to that
    // number, and the player's own choice comes back when they switch away.
    let chosenCount = p.shooterCount;
    const countValue = h('span', { class: 'value num' });
    const countNote = h('p', { class: 'desc', hidden: true });
    const showCount = (n: number) => (countValue.textContent = String(n));
    const count = slider('shooters', chosenCount, 0, MAX_SHOOTERS, 1, (n) => { chosenCount = n; showCount(n); a.setShooterCount(n); });
    const lockCount = (id: string) => {
      const info = SHOOTER_DIFFICULTIES.find((d) => d.id === id);
      const locked = info?.lockedCount;
      const n = locked ?? chosenCount;
      count.set(n);
      showCount(n);
      count.el.disabled = locked !== undefined;
      countNote.hidden = locked === undefined;
      countNote.textContent = locked !== undefined ? `${info!.label} always comes as a team of ${locked}.` : '';
    };

    const diff = segmented('Shooter difficulty', SHOOTER_DIFFICULTIES.map((d) => ({ value: d.id, label: d.label })), p.shooterDifficulty, (d) => {
      describeDiff(d);
      lockCount(d);
      a.setDifficulty(d);
    });
    describeDiff(p.shooterDifficulty);
    lockCount(p.shooterDifficulty);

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
        countNote,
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

  // ---------- reflect state ----------
  private syncThemeBtn(): void {
    const dark = currentTheme() === 'dark';
    // Show where you'd go: a moon in light mode, a sun in dark mode.
    this.themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon'));
    const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
    this.themeBtn.setAttribute('aria-label', label);
    this.themeBtn.title = label;
  }
  setDebug(on: boolean): void { this.debugSwitch.set(on); }

  update(s: Stats): void {
    const n = this.n;
    n.hits.set(fmt.format(s.bondHits));
    const total = s.shotsByPlayer + s.shotsByAI;
    n.shots.set(fmt.format(total));

    let caption: string;
    if (s.bondHits > 0) caption = `${s.bondHits === 1 ? 'One shot' : `${fmt.format(s.bondHits)} shots`} got through. That wasn’t supposed to happen.`;
    else if (total === 0) caption = 'Nobody has fired yet. Go on.';
    else caption = 'Not a scratch.';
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
