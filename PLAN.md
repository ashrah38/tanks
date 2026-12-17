# Bond — tank arena showcase

A walled square arena. You drive a tank (WASD + mouse aim, click/space to fire). AI shooters
hunt **Bond**, a computer-controlled tank that never fires and — by pure skill, no cheats —
is never hit. The game tracks the futility: shots fired, near misses, closest call, Bond hits (0).

## Decisions
- Free movement; turret aims independently (mouse for the player).
- Bullets: straight line, 2.5x tank speed, explode on walls. one shot every 0.3s per tank, up to 8 shooters.
- Non-Bond tanks hit by a bullet explode and respawn after 3s. Friendly fire is on.
- Empty arena for now; walls are a `Rect[]` so interior walls are a data change later.
- Bond is 1.25x faster than other tanks (so a chaser can't pin him for a point-blank shot), otherwise pure skill. Two selectable dodge strategies sharing one strategic (positioning) layer:
  - **Sampling**: try candidate velocities, forward-simulate ~1s against every bullet, score.
  - **Velocity obstacles**: each bullet forbids a cone of velocities; pick the allowed one nearest the preferred.
- Shooter AI difficulty: Dumb (direct aim), Smart (intercept / lead), Tactical (lead + spread + flanking).
- Architecture is multiplayer-ready: pure deterministic `sim/` stepped at a fixed 60 Hz,
  every tank driven by a `Controller` that outputs `TankInput`.

## Layout
- `src/sim/` — pure state + `step()`. No DOM, no Math.random (seeded RNG).
- `src/game.ts` — owns the world, controllers, fixed-timestep accumulator.
- `src/controllers/` — `Controller` interface, keyboard/mouse.
- `src/ai/bond/` — strategic layer + dodge strategies.
- `src/ai/shooter/` — shooter brains.
- `src/render/`, `src/ui/`, `src/main.ts` — canvas rendering, effects, HUD, settings.
- `scripts/gauntlet/` — Bond's regression suite: frozen opponents x scenarios x seeds, compared to a saved baseline (`make gauntlet`).
