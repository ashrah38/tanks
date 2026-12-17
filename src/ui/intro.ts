// First-visit "how to play" sheet. Dismisses on any click or key; remembered.

import { h, kbd } from './components';
import { markIntroSeen } from './prefs';

export function showIntro(onClose?: () => void): void {
  if (document.querySelector('.sheet-backdrop')) return;
  const start = h('button', { type: 'button', class: 'btn btn-primary btn-block', text: 'Start playing' });
  const row = (keys: HTMLElement, text: string) => h('li', {}, h('span', { class: 'how-keys' }, keys), h('span', { text }));
  const mouse = h('span', { class: 'keys' }, h('kbd', { text: 'Mouse' }));
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'intro-title' },
    h('h2', { id: 'intro-title', class: 'sheet-title', text: 'Meet Bond' }),
    h('p', { class: 'sheet-lede', text: 'Bond is the black tank with the white turret. He never fires; he only dodges. The first bullet that touches him ends the round, and the clock shows how long he lasted. Everyone else is trying very hard to make that short, including you.' }),
    h('ul', { class: 'how' },
      row(kbd('W', 'A', 'S', 'D'), 'Drive your blue tank'),
      row(mouse, 'Aim the turret'),
      row(kbd('Click', 'Space'), 'Fire'),
      row(kbd('P', 'R', 'T'), 'Pause, reset, show his thinking'),
    ),
    start,
    h('p', { class: 'sheet-foot', text: 'Press any key to begin' }),
  );
  const backdrop = h('div', { class: 'sheet-backdrop' }, sheet);
  document.body.append(backdrop);
  requestAnimationFrame(() => backdrop.classList.add('is-open'));
  start.focus({ preventScroll: true, focusVisible: false } as FocusOptions);

  const close = () => {
    window.removeEventListener('keydown', onKey, true);
    backdrop.classList.remove('is-open');
    backdrop.classList.add('is-closing');
    setTimeout(() => backdrop.remove(), 180);
    markIntroSeen();
    onClose?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  window.addEventListener('keydown', onKey, true);
  backdrop.addEventListener('click', close);
}
