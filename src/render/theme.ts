// Colour tokens for the canvas. One light palette, one dark; both share a single
// light direction (top-left) so every shadow in the arena agrees with every other.

import type { TankKind } from '../sim/types';

export interface Theme {
  dark: boolean;
  floor: string;
  floorTone: string; // per-slab tonal variation
  joint: string; // slab expansion joints
  speckLight: string;
  speckDark: string;
  vignette: string;
  wall: string;
  wallTop: string; // slightly lighter top band
  wallHi: string; // edges facing the light
  wallLo: string; // edges facing away
  wallShadow: string;
  shadow: string; // flat drop shadow under tanks/bullets
  ghost: string;
  scorch: string; // "r,g,b"
  smoke: string; // "r,g,b"
  spark: string;
  flash: string;
  ink: string;
  label: { bg: string; ink: string; border: string };
  warn: string;
  bulletTint: Record<TankKind, string>;
}

const LIGHT: Theme = {
  dark: false,
  floor: '#EAE4DA',
  floorTone: '#D9D1C4',
  joint: 'rgba(120, 100, 80, 0.16)',
  speckLight: 'rgba(255, 255, 255, 0.55)',
  speckDark: 'rgba(110, 90, 70, 0.14)',
  vignette: 'rgba(110, 85, 60, 0.16)',
  wall: '#C9BFB0',
  wallTop: '#D6CDBF',
  wallHi: 'rgba(255, 255, 255, 0.75)',
  wallLo: 'rgba(80, 60, 40, 0.35)',
  wallShadow: 'rgba(80, 60, 40, 0.30)',
  shadow: 'rgba(70, 50, 30, 0.20)',
  ghost: 'rgba(60, 50, 40, 0.35)',
  scorch: '45, 36, 30',
  smoke: '120, 108, 96',
  spark: '#FFB547',
  flash: '#FFE3A1',
  ink: '#222222',
  label: { bg: 'rgba(255, 255, 255, 0.96)', ink: '#222222', border: 'rgba(0, 0, 0, 0.08)' },
  warn: '#C2410C',
  bulletTint: { player: '#2F6BFF', shooter: '#E04E26', bond: '#C9A227' },
};

const DARK: Theme = {
  dark: true,
  floor: '#24252A',
  floorTone: '#2C2D33',
  joint: 'rgba(0, 0, 0, 0.38)',
  speckLight: 'rgba(255, 255, 255, 0.05)',
  speckDark: 'rgba(0, 0, 0, 0.25)',
  vignette: 'rgba(0, 0, 0, 0.38)',
  wall: '#3A3C43',
  wallTop: '#43454D',
  wallHi: 'rgba(255, 255, 255, 0.14)',
  wallLo: 'rgba(0, 0, 0, 0.55)',
  wallShadow: 'rgba(0, 0, 0, 0.55)',
  shadow: 'rgba(0, 0, 0, 0.42)',
  ghost: 'rgba(255, 255, 255, 0.28)',
  scorch: '8, 8, 10',
  smoke: '150, 150, 156',
  spark: '#FFC15E',
  flash: '#FFE6AE',
  ink: '#EDEDED',
  label: { bg: 'rgba(36, 37, 42, 0.96)', ink: '#EDEDED', border: 'rgba(255, 255, 255, 0.10)' },
  warn: '#FF8A50',
  bulletTint: { player: '#6E98FF', shooter: '#FF7A4F', bond: '#E0BC4A' },
};

export function prefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function getTheme(dark = prefersDark()): Theme {
  return dark ? DARK : LIGHT;
}

export interface TankPalette {
  hull: string;
  hullEdge: string;
  panel: string;
  tread: string;
  treadLink: string;
  turret: string;
  turretEdge: string;
  ring: string;
  barrel: string;
  barrelEdge: string;
  hatch: string;
  outline: string | null; // extra contrast halo (dark mode Bond)
  tag: { bg: string; ink: string } | null;
  accent: string; // used for rings, debris, spawn shields
}

const paletteCache = new Map<string, TankPalette>();

export function tankPalette(kind: TankKind, id: number, theme: Theme): TankPalette {
  const key = `${kind}:${kind === 'shooter' ? id % 6 : 0}:${theme.dark ? 1 : 0}`;
  let p = paletteCache.get(key);
  if (p) return p;
  if (kind === 'bond') {
    p = {
      hull: '#1C1C21', hullEdge: '#050506', panel: '#26262C',
      tread: '#0E0E11', treadLink: '#3A3A42',
      turret: '#FAF8F3', turretEdge: '#C9A227', ring: '#C9A227',
      barrel: '#F1EEE7', barrelEdge: '#BDB7AA', hatch: '#E7E2D7',
      outline: theme.dark ? 'rgba(255, 255, 255, 0.20)' : null,
      tag: { bg: '#1C1C21', ink: '#FFFFFF' },
      accent: '#C9A227',
    };
  } else if (kind === 'player') {
    p = {
      hull: '#2F6BFF', hullEdge: '#1A48C4', panel: '#3F78FF',
      tread: '#1E2638', treadLink: '#3C4762',
      turret: '#5C8DFF', turretEdge: '#1A48C4', ring: '#A9C2FF',
      barrel: '#1D3B8F', barrelEdge: '#14296A', hatch: '#8EB0FF',
      outline: null,
      tag: { bg: '#2F6BFF', ink: '#FFFFFF' },
      accent: '#2F6BFF',
    };
  } else {
    // Vermilion/coral family, nudged per shooter so a crowd doesn't read as clones.
    const v = id % 6;
    const h = 10 + [0, 5, -3, 8, 2, -5][v];
    const l = 54 + [0, 3, -3, 1, 5, -2][v];
    p = {
      hull: `hsl(${h} 78% ${l}%)`, hullEdge: `hsl(${h} 70% ${l - 16}%)`, panel: `hsl(${h} 82% ${l + 5}%)`,
      tread: '#3A2722', treadLink: '#5C433B',
      turret: `hsl(${h + 4} 85% ${l + 9}%)`, turretEdge: `hsl(${h} 70% ${l - 16}%)`, ring: `hsl(${h + 6} 90% ${l + 22}%)`,
      barrel: `hsl(${h} 45% 27%)`, barrelEdge: `hsl(${h} 50% 18%)`, hatch: `hsl(${h + 8} 92% ${l + 20}%)`,
      outline: null,
      tag: null,
      accent: `hsl(${h} 78% ${l}%)`,
    };
  }
  paletteCache.set(key, p);
  return p;
}
