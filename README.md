# Bond

A 2D browser tank arena. AI shooters (and you) try to hit **Bond**, a tank that never fires and dodges every bullet by pure skill. The first hit ends the round: the score is how long Bond survived, with a best time kept for each combination of settings.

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
  - **Dumb:** leads every shot with the intercept quadratic, but each tank plays alone.
  - **Smart:** coordinated flanking with volleys that cover Bond's escape routes.
  - **Hunter:** always a pair. Cuts inside Bond's escape loop ("lion and man") and fires from point-blank. It actually hits him; `make hunt` measures how often.
- **Rendering** (`src/render/`): Canvas 2D with particles, trails and screen shake.

## Other commands

| Command | What it does |
|---|---|
| `make test` | Unit tests (vitest), including a fast slice of the gauntlet |
| `make gauntlet` | Bond's regression suite (~40s): compares against the saved baseline, exits 1 on any regression |
| `make gauntlet-quick` | 4 seeds x 30s (~9s): a smoke check while iterating. Too few seeds to judge the hard tier |
| `make gauntlet-save` | Run the full gauntlet and save it as the new baseline (do this to accept a change) |
| `make hunt` | Pit 1–4 Hunters against Bond |
| `make build` | Production build into `dist/` |

### Bond's regression suite (the gauntlet)

`scripts/gauntlet/` runs 21 scenarios against both of Bond's strategies, 12 fixed seeds x 60s each, in parallel. The opponents range from hopeless (direct aim, random spray) to deadly (Hunters).

- **Easy** scenarios must never land a hit.
- **Medium** scenarios must stay at zero wherever the baseline was zero.
- **Hard** scenarios fail if the hits per minute rise by a margin that is both significant across seeds and big enough to matter.

Matches are deterministic, so an unchanged Bond reproduces the baseline exactly. An easy scenario that already failed when the baseline was saved is listed as a known failure, a to-do, until it's fixed.

Workflow: change Bond → `make gauntlet` → if the trade-offs are acceptable, `make gauntlet-save` and commit `baseline.json`. Use `--only <scenario> --strategy <id> --seeds 1 --verbose` to explain individual hits.

See [PLAN.md](PLAN.md) for the design decisions.
