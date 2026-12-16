# Bond

A 2D browser tank arena. AI shooters (and you) try to hit **Bond**, a tank that never fires and dodges every bullet by pure skill.

## Run it

```bash
make dev
```

Then open the URL Vite prints. Requires Node 20+.

**Controls:** WASD to move, mouse to aim, click or Space to fire. P pauses, R resets, T shows Bond's thinking, 1/2/3 changes speed.

## What's inside

- **Deterministic simulation** (`src/sim/`): fixed 60 Hz timestep, seeded RNG, no DOM. Multiplayer-ready.
- **Bond's AI** (`src/ai/bond/`): a shared positioning layer plus two swappable dodge strategies:
  - **Sampling:** tries about 60 candidate moves and forward-simulates each against every bullet.
  - **Velocity obstacles:** each bullet forbids a cone of velocities; Bond picks the closest allowed one.
- **Shooter AI** (`src/ai/shooter/`): three difficulties.
  - **Dumb:** direct aim.
  - **Smart:** leads with the intercept quadratic.
  - **Tactical:** coordinated flanking with volleys that cover Bond's escape routes.
- **Rendering** (`src/render/`): Canvas 2D with particles, trails and screen shake.

## Other commands

| Command | What it does |
|---|---|
| `make test` | Unit tests (vitest) |
| `make bench` | Headless stress test: does Bond ever get hit? |
| `make build` | Production build into `dist/` |

See [PLAN.md](PLAN.md) for the design decisions.
