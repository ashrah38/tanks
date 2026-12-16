// A small, unified component set: segmented control, stepper, slider, switch, button.
// Plain DOM, accessible roles, and every control is at least 44px tall to touch.

type Attrs = Record<string, string | number | boolean | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Attrs = {}, ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c != null) el.append(c);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Simple stroked line icons (24-unit grid). */
export function icon(name: 'pause' | 'play' | 'reset' | 'minus' | 'plus'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  const paths: Record<string, string> = {
    pause: 'M8 5.5v13M16 5.5v13',
    play: 'M7.5 5.2v13.6a.6.6 0 0 0 .9.5l10.4-6.8a.6.6 0 0 0 0-1L8.4 4.7a.6.6 0 0 0-.9.5z',
    reset: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4',
    minus: 'M6 12h12',
    plus: 'M12 6v12M6 12h12',
  };
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', paths[name]);
  if (name === 'play') p.setAttribute('fill', 'currentColor');
  svg.append(p);
  return svg;
}

/** Mouse clicks shouldn't leave focus on a control: Space is the fire key. */
function releaseOnPointer(el: HTMLElement): void {
  el.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse') (document.activeElement as HTMLElement | null)?.blur?.();
  });
}

// ---------- segmented control ----------
export interface Segmented<T extends string | number> {
  el: HTMLElement;
  set(value: T): void;
}

export function segmented<T extends string | number>(
  label: string, options: { value: T; label: string }[], value: T, onChange: (v: T) => void,
): Segmented<T> {
  const el = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  el.style.setProperty('--count', String(options.length));
  const thumb = h('span', { class: 'seg-thumb', 'aria-hidden': 'true' });
  el.append(thumb);
  const buttons = options.map((o, i) => {
    const b = h('button', { type: 'button', role: 'radio', class: 'seg-option', text: o.label });
    b.addEventListener('click', () => { if (current !== o.value) { set(o.value); onChange(o.value); } });
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      const n = options[(i + d + options.length) % options.length];
      set(n.value);
      onChange(n.value);
      buttons[options.indexOf(n)].focus();
    });
    releaseOnPointer(b);
    el.append(b);
    return b;
  });
  let current = value;
  function set(v: T) {
    current = v;
    const idx = Math.max(0, options.findIndex((o) => o.value === v));
    buttons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(i === idx));
      b.tabIndex = i === idx ? 0 : -1;
    });
    el.style.setProperty('--index', String(idx));
  }
  set(value);
  return { el, set };
}

// ---------- stepper ----------
export interface Stepper { el: HTMLElement; set(v: number): void }

export function stepper(label: string, value: number, min: number, max: number, onChange: (v: number) => void): Stepper {
  const dec = h('button', { type: 'button', class: 'step-btn', 'aria-label': `Fewer ${label.toLowerCase()}` }, icon('minus'));
  const inc = h('button', { type: 'button', class: 'step-btn', 'aria-label': `More ${label.toLowerCase()}` }, icon('plus'));
  const out = h('output', { class: 'step-value num', 'aria-live': 'polite' });
  const el = h('div', { class: 'stepper', role: 'group', 'aria-label': label }, dec, out, inc);
  let cur = value;
  const change = (d: number) => {
    const n = Math.max(min, Math.min(max, cur + d));
    if (n === cur) return;
    set(n);
    onChange(n);
  };
  dec.addEventListener('click', () => change(-1));
  inc.addEventListener('click', () => change(1));
  releaseOnPointer(dec);
  releaseOnPointer(inc);
  function set(v: number) {
    cur = v;
    out.textContent = String(v);
    dec.disabled = v <= min;
    inc.disabled = v >= max;
  }
  set(value);
  return { el, set };
}

// ---------- slider ----------
export interface Slider { el: HTMLInputElement; set(v: number): void }

export function slider(
  id: string, value: number, min: number, max: number, stepSize: number, onInput: (v: number) => void,
): Slider {
  const el = h('input', { type: 'range', id, class: 'slider', min, max, step: stepSize, value });
  const paint = () => {
    const k = (Number(el.value) - min) / (max - min);
    el.style.setProperty('--fill', `${(k * 100).toFixed(2)}%`);
  };
  el.addEventListener('input', () => { paint(); onInput(Number(el.value)); });
  releaseOnPointer(el);
  paint();
  return { el, set(v) { el.value = String(v); paint(); } };
}

// ---------- switch ----------
export interface Switch { el: HTMLButtonElement; set(on: boolean): void }

export function toggle(labelledBy: string, on: boolean, onChange: (on: boolean) => void): Switch {
  const el = h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-labelledby': labelledBy },
    h('span', { class: 'switch-knob', 'aria-hidden': 'true' }));
  let cur = on;
  el.addEventListener('click', () => { set(!cur); onChange(cur); });
  releaseOnPointer(el);
  function set(v: boolean) {
    cur = v;
    el.setAttribute('aria-checked', String(v));
  }
  set(on);
  return { el, set };
}

// ---------- button ----------
export function button(text: string, variant: 'primary' | 'secondary', onClick: () => void, ico?: SVGSVGElement): HTMLButtonElement {
  const label = h('span', { class: 'btn-label', text });
  const b = h('button', { type: 'button', class: `btn btn-${variant}` }, ico ?? null, label);
  b.addEventListener('click', onClick);
  releaseOnPointer(b);
  return b;
}

export function kbd(...keys: string[]): HTMLElement {
  const wrap = h('span', { class: 'keys' });
  for (const k of keys) wrap.append(h('kbd', { text: k }));
  return wrap;
}
