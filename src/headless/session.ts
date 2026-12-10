import { createHash } from "node:crypto";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";
import {
  Engine2,
  type GameState,
  type RunCounterAttribute,
  type TransformChoice,
} from "../engine/engine2/engine2";
import type { MonsterConfig, PlayerConfig } from "../engine/GameState";
import { AttributeType } from "../types/cardTypes";
import { getCardAttribute } from "../engine/engine2/getAttribute";
import type { Catalog } from "./catalog";
import {
  CONFIRMED_COMBAT_RULES,
  type CombatRules,
} from "../engine/engine2/combatRules";
import { RUN_COUNTERS } from "../engine/engine2/runCounters";
import { withOfficialFlyingTemplates } from "../engine/engine2/combatTemplates";

export interface BattleSpec {
  id: string;
  category: string;
  seed: number;
  configs: [MonsterConfig | PlayerConfig, PlayerConfig];
  maxTicks?: number;
  combatRules?: Partial<CombatRules>;
  runCounters?: [
    Partial<Record<RunCounterAttribute, number>>,
    Partial<Record<RunCounterAttribute, number>>,
  ];
  transformChoices?: Record<string, TransformChoice[]>;
}

export interface ReplaySnapshot {
  schema: 1;
  version: string;
  spec: BattleSpec;
  elapsedTicks: number;
  started: boolean;
}

function observe(state: GameState) {
  return {
    tick: state.tick,
    step: state.step,
    winner: state.winner ?? null,
    terminated: !state.isPlaying,
    players: state.players.map((player, playerIdx) => ({
      health: player.Health,
      maxHealth: player.HealthMax,
      shield: player.Shield,
      burn: player.Burn,
      poison: player.Poison,
      regen: player.HealthRegen,
      joy: player.Joy,
      gold: player.Gold,
      income: player.Income,
      runCounters: { ...player.runCounters },
      board: player.board.map((card, cardIdx) => ({
        id: card.card.Id,
        name: card.Localization.Title.Text,
        tier: card.tier,
        enchantment: card.Enchantment ?? null,
        tags: [...card.tags],
        tick: card.tick,
        disabled: card.isDisabled,
        pendingCharges: state.eventBus.getPendingChargeCount(card.uuid),
        attributes: Object.fromEntries(
          Object.values(AttributeType).flatMap((attribute) => {
            const value = getCardAttribute(
              state,
              { playerIdx, cardIdx, location: "board" },
              attribute,
            );
            return value === undefined ? [] : [[attribute, value]];
          }),
        ),
      })),
      stash: player.stash.map((card) => ({
        id: card.card.Id,
        tier: card.tier,
      })),
    })),
  };
}

export type BattleObservation = ReturnType<typeof observe>;

export class BattleSession {
  private engine!: Engine2;
  private spec!: BattleSpec;
  private started = false;

  constructor(
    private catalog: Catalog,
    spec: BattleSpec,
    private trace = false,
  ) {
    this.reset(spec);
  }

  reset(spec: BattleSpec) {
    if (!Number.isSafeInteger(spec.seed))
      throw new Error("seed must be an integer");
    for (const counters of spec.runCounters ?? []) {
      for (const [attribute, value] of Object.entries(counters)) {
        if (
          !(attribute in RUN_COUNTERS) ||
          !Number.isSafeInteger(value) ||
          value < 0
        )
          throw new Error(`Invalid run counter: ${attribute}`);
      }
    }
    this.spec = structuredClone(spec);
    this.started = false;
    const state = getInitialGameState2(
      (spec.combatRules?.queuedCharges ?? CONFIRMED_COMBAT_RULES.queuedCharges)
        ? withOfficialFlyingTemplates(this.catalog.cards)
        : this.catalog.cards,
      this.catalog.encounters,
      structuredClone(spec.configs),
      spec.seed,
    );
    this.engine = new Engine2({
      ...state,
      players: state.players.map((player, playerIdx) => ({
        ...player,
        runCounters: structuredClone(spec.runCounters?.[playerIdx] ?? {}),
      })),
      transformChoices: structuredClone(spec.transformChoices),
      combatRules: { ...CONFIRMED_COMBAT_RULES, ...spec.combatRules },
    });
    this.engine.getGameState().eventBus.configureLogging(this.trace, 2000);
    return this.observe();
  }

  observe(): BattleObservation {
    return observe(this.engine.getGameState());
  }

  advance(ticks = 1): BattleObservation {
    this.engine.advance(ticks);
    this.started = true;
    return this.observe();
  }

  run(
    maxTicks = this.spec.maxTicks ??
      120000 / (this.engine.getGameState().combatRules?.tickMs ?? 100),
  ) {
    this.engine.runFinal(maxTicks);
    this.started = true;
    const observation = this.observe();
    return {
      observation,
      terminated: observation.terminated,
      truncated: !observation.terminated,
      stats: this.engine.getGameState().eventBus.getStats(),
      logs: this.trace
        ? this.engine.getGameState().eventBus.getUnifiedLog()
        : [],
      fingerprint: createHash("sha256")
        .update(JSON.stringify(observation))
        .digest("hex"),
    };
  }

  snapshot(): ReplaySnapshot {
    return {
      schema: 1,
      version: this.catalog.version,
      spec: structuredClone(this.spec),
      elapsedTicks: this.engine.getGameState().step,
      started: this.started,
    };
  }

  restore(snapshot: ReplaySnapshot): BattleObservation {
    if (snapshot.schema !== 1 || snapshot.version !== this.catalog.version) {
      throw new Error("Incompatible replay snapshot");
    }
    if (
      !Number.isSafeInteger(snapshot.elapsedTicks) ||
      snapshot.elapsedTicks < 0
    ) {
      throw new Error("Invalid replay position");
    }
    this.reset(snapshot.spec);
    return snapshot.started
      ? this.advance(snapshot.elapsedTicks)
      : this.observe();
  }

  fork(): BattleSession {
    const fork = new BattleSession(this.catalog, this.spec, this.trace);
    fork.restore(this.snapshot());
    return fork;
  }
}
