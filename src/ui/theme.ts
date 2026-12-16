// Light/dark theme. The page follows the system setting until the user picks one with the
// moon/sun switch; that choice is remembered. An inline script in index.html applies the
// theme before first paint (no flash). This module keeps it in sync afterwards.

export type ThemeName = 'light' | 'dark';

const KEY = 'bond-arena:theme';
const system = matchMedia('(prefers-color-scheme: dark)');

function stored(): ThemeName | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

export function currentTheme(): ThemeName {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function apply(t: ThemeName): void {
  const root = document.documentElement;
  if (root.dataset.theme === t) return;
  root.dataset.theme = t;
  root.style.colorScheme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#121214' : '#F7F6F3');
  document.dispatchEvent(new CustomEvent<ThemeName>('themechange', { detail: t }));
}

/** User picked a theme explicitly: apply and remember it. */
export function setTheme(t: ThemeName): void {
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* private mode: it just won't persist */
  }
  apply(t);
}

export function toggleTheme(): ThemeName {
  const next: ThemeName = currentTheme() === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}

/** Call once at startup: make sure the attribute is set and follow the system until the user chooses. */
export function initTheme(): void {
  apply(stored() ?? (system.matches ? 'dark' : 'light'));
  system.addEventListener('change', () => {
    if (!stored()) apply(system.matches ? 'dark' : 'light');
  });
}
