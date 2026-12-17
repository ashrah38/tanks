// Game orchestration: owns the World, assigns a Controller to every tank, and runs
// the fixed-timestep loop. Still DOM-free, so headless scripts/tests can use it.

import { BOND_STRATEGIES, BondController } from './ai/bond';
import { SHOOTER_DIFFICULTIES } from './ai/shooter';
import type { ShooterDifficulty } from './ai/shooter/types';
import { InputState, KeyboardMouseController } from './controllers/keyboardMouse';
import type { Controller } from './controllers/types';
import { ARENA_SIZE, DEFAULT_FIRE_COOLDOWN, DT, MAX_SHOOTERS } from './sim/constants';
import type { TankInput, World } from './sim/types';
import { v } from './sim/vec';
import { addTank, createWorld, getBond, removeTank, step } from './sim/world';

export interface GameSettings {
  bondStrategy: string;
  shooterDifficulty: ShooterDifficulty;
  /** The player's chosen count. A difficulty with a lockedCount overrides it (see activeShooterCount). */
  shooterCount: number;
  fireCooldown: number;
  withPlayer: boolean;
  /**
   * Survival mode: the round ends the moment Bond is hit (the sim freezes and `over` records
   * how long he lasted). Off by default, so headless runs (tests, the gauntlet) keep playing
   * full matches and count every hit.
   */
  survival: boolean;
}

export const DEFAULT_SETTINGS: GameSettings = {
  bondStrategy: 'sampling',
  shooterDifficulty: 'smart',
  shooterCount: 3,
  fireCooldown: DEFAULT_FIRE_COOLDOWN,
  withPlayer: true,
  survival: false,
};

export class Game {
  world!: World;
  controllers = new Map<number, Controller>();
  settings: GameSettings;
  readonly input: InputState;
  /** Last inputs fed to the sim (handy for debugging/replays). */
  lastInputs = new Map<number, TankInput>();
  /** Survival mode: set when Bond is hit. `time` is how long he survived (sim seconds). */
  over: { time: number } | null = null;
  private accumulator = 0;
  private seed: number;

  constructor(settings: Partial<GameSettings> = {}, seed = 1337, input = new InputState()) {
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    this.seed = seed;
    this.input = input;
    this.reset();
  }

  reset(seed = this.seed): void {
    this.world = createWorld(seed);
    this.world.config.fireCooldown = this.settings.fireCooldown;
    this.controllers.clear();
    this.accumulator = 0;
    this.over = null;
    const c = ARENA_SIZE / 2;
    const bond = addTank(this.world, 'bond', v(c, c));
    this.controllers.set(bond.id, this.makeBondController());
    if (this.settings.withPlayer) {
      const p = addTank(this.world, 'player', v(c, ARENA_SIZE - 120));
      p.aim = -Math.PI / 2;
      this.controllers.set(p.id, new KeyboardMouseController(this.input));
    }
    for (let i = 0; i < this.activeShooterCount; i++) this.addShooter();
  }

  /** How many shooters are actually in the arena: the difficulty's lock, else the player's choice. */
  get activeShooterCount(): number {
    return this.difficultyInfo.lockedCount ?? this.settings.shooterCount;
  }

  private get difficultyInfo() {
    return SHOOTER_DIFFICULTIES.find((d) => d.id === this.settings.shooterDifficulty) ?? SHOOTER_DIFFICULTIES[0];
  }

  // ---------- settings ----------
  setShooterCount(n: number): void {
    this.settings.shooterCount = Math.max(0, Math.min(MAX_SHOOTERS, Math.round(n)));
    this.syncShooterCount();
  }

  private syncShooterCount(): void {
    const n = this.activeShooterCount;
    let shooters = this.world.tanks.filter((t) => t.kind === 'shooter');
    while (shooters.length < n) { this.addShooter(); shooters = this.world.tanks.filter((t) => t.kind === 'shooter'); }
    while (shooters.length > n) {
      const t = shooters.pop()!;
      removeTank(this.world, t.id);
      this.controllers.delete(t.id);
    }
  }

  setShooterDifficulty(d: ShooterDifficulty): void {
    this.settings.shooterDifficulty = d;
    this.syncShooterCount();
    for (const t of this.world.tanks) if (t.kind === 'shooter') this.controllers.set(t.id, this.makeShooterController());
  }

  setBondStrategy(id: string): void {
    this.settings.bondStrategy = id;
    const bond = getBond(this.world);
    if (bond) this.controllers.set(bond.id, this.makeBondController());
  }

  setFireCooldown(s: number): void {
    this.settings.fireCooldown = s;
    this.world.config.fireCooldown = s;
  }

  get bondController(): BondController | undefined {
    const bond = getBond(this.world);
    const c = bond && this.controllers.get(bond.id);
    return c instanceof BondController ? c : undefined;
  }

  // ---------- loop ----------
  /**
   * Advance by real elapsed time (seconds). The sim only ever steps by exactly DT;
   * leftover time carries over in the accumulator. Returns steps taken.
   */
  advance(realDt: number, timeScale = 1): number {
    if (this.over) { this.accumulator = 0; return 0; }
    this.accumulator += Math.min(realDt, 0.1) * timeScale; // clamp: a background tab shouldn't fast-forward
    let steps = 0;
    while (this.accumulator >= DT && steps < 8 && !this.over) {
      this.stepOnce();
      this.accumulator -= DT;
      steps++;
    }
    return steps;
  }

  /** Fraction of a tick left in the accumulator — the renderer can interpolate with it. */
  get alpha(): number {
    return this.accumulator / DT;
  }

  stepOnce(): void {
    if (this.over) return;
    const inputs = new Map<number, TankInput>();
    for (const t of this.world.tanks) {
      if (!t.alive) continue;
      const c = this.controllers.get(t.id);
      if (c) inputs.set(t.id, c.update(this.world, t, DT));
    }
    this.lastInputs = inputs;
    step(this.world, inputs, DT);
    if (this.settings.survival && this.world.stats.bondHits > 0) this.over = { time: this.world.time };
  }

  // ---------- helpers ----------
  private addShooter(): void {
    const t = addTank(this.world, 'shooter');
    this.controllers.set(t.id, this.makeShooterController());
  }

  private makeShooterController(): Controller {
    return this.difficultyInfo.create();
  }

  private makeBondController(): BondController {
    const info = BOND_STRATEGIES.find((s) => s.id === this.settings.bondStrategy) ?? BOND_STRATEGIES[0];
    return new BondController(info.create());
  }
}
