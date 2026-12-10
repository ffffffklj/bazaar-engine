import { describe, expect, test } from "vitest";
import { loadCatalog } from "../headless/catalog";
import { BattleSession } from "../headless/session";
import { createBoardCardFromId } from "../engine/GameState";
import { Engine2, type GameState } from "../engine/engine2/engine2";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";
import {
  ApplyAttributeDraftsCommand,
  DamagePlayerCommand,
  FireCardCommand,
  HealPlayerCommand,
  ModifyPlayerAttributeCommand,
  ReloadCardCommand,
  RemoveCardCommand,
  SnapshotAttributesCommand,
} from "../engine/engine2/commands";
import {
  CONFIRMED_COMBAT_RULES,
  REFERENCE_COMBAT_RULES,
  resolveCombatRules,
  roundHalfToEven,
} from "../engine/engine2/combatRules";
import {
  CardPerformedReloadEvent,
  GameFightStartedEvent,
  PlayerOverhealedEvent,
  PlayerLifestealHealEvent,
} from "../engine/engine2/events";
import { triggerToEvent } from "../engine/engine2/triggerToEvent";
import { ActionType, Priority, TriggerType } from "../types/cardTypes";
import { CommandFactory } from "../engine/engine2/CommandFactory";

const catalog = loadCatalog();
const location = { playerIdx: 0, cardIdx: 0, location: "board" as const };

describe("user-confirmed lifesteal damage basis", () => {
  test.each([
    {
      name: "ordinary hit",
      damage: 100,
      shield: 0,
      enemyHealth: 1000,
      health: 500,
      expectedHeal: 100,
    },
    {
      name: "fully shielded hit",
      damage: 100,
      shield: 200,
      enemyHealth: 1000,
      health: 500,
      expectedHeal: 100,
    },
    {
      name: "overkill",
      damage: 100,
      shield: 0,
      enemyHealth: 30,
      health: 500,
      expectedHeal: 100,
    },
    {
      name: "full health still emits lifesteal",
      damage: 100,
      shield: 0,
      enemyHealth: 1000,
      health: 1000,
      expectedHeal: 0,
    },
    {
      name: "resolved critical damage",
      damage: 200,
      shield: 0,
      enemyHealth: 1000,
      health: 500,
      expectedHeal: 200,
    },
  ])("$name", (scenario) => {
    const state = getInitialGameState2(catalog.cards, catalog.encounters, [
      { type: "player", health: 1000, cards: [] },
      { type: "player", health: 1000, cards: [] },
    ]);
    state.combatRules = CONFIRMED_COMBAT_RULES;
    state.players[0].board = [card("Fang", { Lifesteal: 100 })];
    state.players[0].Health = scenario.health;
    state.players[1].Health = scenario.enemyHealth;
    state.players[1].Shield = scenario.shield;
    const events: PlayerLifestealHealEvent[] = [];
    state.eventBus.on(PlayerLifestealHealEvent, (_current, event) =>
      events.push(event),
    );
    new SnapshotAttributesCommand().execute(state);
    new DamagePlayerCommand([1], scenario.damage, location).execute(state);
    new ApplyAttributeDraftsCommand().execute(state);
    expect(state.players[0].Health).toBe(
      scenario.health + scenario.expectedHeal,
    );
    expect(state.players[1].Shield).toBe(
      Math.max(0, scenario.shield - scenario.damage),
    );
    expect(state.players[1].Health).toBe(
      scenario.enemyHealth - Math.max(0, scenario.damage - scenario.shield),
    );
    expect(events).toHaveLength(1);
    expect(events[0].amount).toBe(scenario.expectedHeal);
  });
});

function card(name = "Fang", attributes = {}) {
  const template = catalog.byName.get(name)!;
  const result = createBoardCardFromId(
    catalog.cards,
    template.Id,
    template.StartingTier,
    null,
    attributes,
  );
  result.Abilities = structuredClone(result.Abilities);
  result.Auras = {};
  return result;
}

function initialState(): GameState {
  return getInitialGameState2(catalog.cards, catalog.encounters, [
    { type: "player", health: 100, cards: [] },
    { type: "player", health: 100, cards: [] },
  ]);
}

describe("combat lifecycle and causal invariants", () => {
  test("lethal initial poison terminates at time zero", () => {
    const state = initialState();
    state.players[0].Poison = 120;
    const engine = new Engine2(state);
    engine.advance(10);
    expect(engine.getGameState()).toMatchObject({
      tick: 0,
      isPlaying: false,
      winner: "Player",
    });
  });

  test("death effects revive before terminal judgement and cannot revive twice", () => {
    const state = initialState();
    state.combatRules = REFERENCE_COMBAT_RULES;
    state.players[0].Poison = 120;
    state.players[0].board.push(card("Life Preserver"));
    const engine = new Engine2(state);
    engine.advance(0);
    expect(engine.getGameState().isPlaying).toBe(true);
    expect(engine.getGameState().players[0].Health).toBe(100);
    expect(engine.getGameState().players[0].board[0].Custom_0).toBe(1);
    engine.advance(20);
    expect(engine.getGameState()).toMatchObject({
      tick: 1000,
      isPlaying: false,
      winner: "Player",
    });
    expect(engine.getGameState().players[0].Health).toBe(-20);
    expect(
      engine.getGameState().eventBus.getStats().events["player:died"],
    ).toBe(1);
  });

  test("removing a preceding card does not misroute surviving self triggers", () => {
    const state = initialState();
    state.players[0].board = [
      card(),
      card("Fang", { DamageAmount: 7 }),
      card("Fang", { DamageAmount: 19 }),
    ];
    const engine = new Engine2(state);
    const current = engine.getGameState();
    new SnapshotAttributesCommand().execute(current);
    new RemoveCardCommand(location).execute(current);
    new FireCardCommand(location).execute(current);
    new ApplyAttributeDraftsCommand().execute(current);
    expect(current.players[1].Health).toBe(93);
  });

  test("queued uses resolve the surviving card by identity after a board shift", () => {
    const state = initialState();
    const weapon = card("Fang", { DamageAmount: 7 });
    state.players[0].board = [card(), weapon];
    const current = new Engine2(state).getGameState();
    const queued = new FireCardCommand(
      { ...location, cardIdx: 1 },
      weapon.uuid,
    );
    new SnapshotAttributesCommand().execute(current);
    new RemoveCardCommand(location).execute(current);
    queued.execute(current);
    new ApplyAttributeDraftsCommand().execute(current);
    expect(current.players[1].Health).toBe(93);
  });

  test("removed or disabled cards do not execute reactive listeners", () => {
    const state = initialState();
    state.players[0].board = [card("Fang", { DamageAmount: 9 })];
    const current = new Engine2(state).getGameState();
    new SnapshotAttributesCommand().execute(current);
    current.players[0].board[0].isDisabled = true;
    new FireCardCommand(location).execute(current);
    new ApplyAttributeDraftsCommand().execute(current);
    expect(current.players[1].Health).toBe(100);
  });

  test("same-frame healing observes drafted health and emits overheal", () => {
    const current = new Engine2(initialState()).getGameState();
    current.players[0].Health = 20;
    let overheals = 0;
    current.eventBus.on(PlayerOverhealedEvent, () => overheals++);
    new SnapshotAttributesCommand().execute(current);
    new HealPlayerCommand([0], 30, location).execute(current);
    new HealPlayerCommand([0], 60, location).execute(current);
    new ApplyAttributeDraftsCommand().execute(current);
    expect(current.players[0].Health).toBe(100);
    expect(overheals).toBe(1);
  });

  test("healing caps against the effective same-frame maximum health", () => {
    const current = new Engine2(initialState()).getGameState();
    new SnapshotAttributesCommand().execute(current);
    new ModifyPlayerAttributeCommand(0, "HealthMax", "set", 200).execute(
      current,
    );
    new HealPlayerCommand([0], 100, location).execute(current);
    new ApplyAttributeDraftsCommand().execute(current);
    expect(current.players[0].Health).toBe(200);
  });

  test("newly registered listeners wait for the next emission", () => {
    const state = new Engine2(initialState()).getGameState();
    const calls: string[] = [];
    state.eventBus.on(
      GameFightStartedEvent,
      () => {
        calls.push("existing");
        state.eventBus.on(GameFightStartedEvent, () => calls.push("new"));
      },
      Priority.Highest,
    );
    state.eventBus.emit(new GameFightStartedEvent());
    expect(calls).toEqual(["existing"]);
    state.eventBus.emit(new GameFightStartedEvent());
    expect(calls).toEqual(["existing", "existing", "new"]);
  });

  test("unregistered listeners do not execute later in the same emission", () => {
    const state = new Engine2(initialState()).getGameState();
    const calls: string[] = [];
    const removed = () => calls.push("removed");
    state.eventBus.on(
      GameFightStartedEvent,
      () => state.eventBus.off(GameFightStartedEvent, removed),
      Priority.Highest,
    );
    state.eventBus.on(GameFightStartedEvent, removed);
    state.eventBus.emit(new GameFightStartedEvent());
    expect(calls).toEqual([]);
  });

  test("deferred effects respect priority, per-effect FIFO and next-frame chains", () => {
    const state = initialState();
    state.combatRules = REFERENCE_COMBAT_RULES;
    const current = new Engine2(state).getGameState();
    const calls: string[] = [];
    current.eventBus.enqueueEffect("low", Priority.Low, () => {
      calls.push("low-1");
      current.eventBus.enqueueEffect("child", Priority.Highest, () =>
        calls.push("child"),
      );
    });
    current.eventBus.enqueueEffect("low", Priority.Low, () =>
      calls.push("low-2"),
    );
    current.eventBus.enqueueEffect("high", Priority.Highest, () =>
      calls.push("high"),
    );
    current.eventBus.processEffects();
    expect(calls).toEqual([]);
    current.tick = 50;
    current.eventBus.processEffects();
    expect(calls).toEqual(["high", "low-1"]);
    current.tick = 100;
    current.eventBus.processEffects();
    expect(calls).toEqual(["high", "low-1", "child", "low-2"]);
  });

  test("reload caps ammo and dispatches the performed-reload event", () => {
    const state = initialState();
    state.players[0].board = [card("Fang", { Ammo: 1, AmmoMax: 3 })];
    const current = new Engine2(state).getGameState();
    expect(
      triggerToEvent({ $type: TriggerType.TTriggerOnCardPerformedReload }),
    ).toBe(CardPerformedReloadEvent);
    let reloads = 0;
    current.eventBus.on(CardPerformedReloadEvent, () => reloads++);
    new SnapshotAttributesCommand().execute(current);
    new ReloadCardCommand(location, [location], 10).execute(current);
    new ApplyAttributeDraftsCommand().execute(current);
    expect(current.players[0].board[0].Ammo).toBe(3);
    expect(reloads).toBe(1);
  });

  test.each([0, 100])(
    "critical chance %s has exact endpoints across seeded draws",
    (chance) => {
      for (let seed = 1; seed <= 64; seed++) {
        const source = catalog.byName.get("Fang")!;
        const state = getInitialGameState2(
          catalog.cards,
          catalog.encounters,
          [
            {
              type: "player",
              health: 100000,
              cards: [
                {
                  cardId: source.Id,
                  attributeOverrides: { CritChance: chance, DamageAmount: 1 },
                },
              ],
            },
            { type: "player", health: 100000, cards: [] },
          ],
          seed,
        );
        const current = new Engine2(state).getGameState();
        current.eventBus.configureLogging(false);
        new SnapshotAttributesCommand().execute(current);
        for (let draw = 0; draw < 20; draw++)
          new FireCardCommand(location).execute(current);
        new ApplyAttributeDraftsCommand().execute(current);
        expect(current.players[1].Health).toBe(
          100000 - (chance === 100 ? 40 : 20),
        );
        expect(current.eventBus.getStats().events["card:critted"] ?? 0).toBe(
          chance === 100 ? 20 : 0,
        );
      }
    },
  );

  test("reference rules survive session snapshot and segmented replay", () => {
    const session = new BattleSession(catalog, {
      id: "rules-replay",
      category: "mechanics",
      seed: 5,
      configs: [
        { type: "player", cards: [] },
        { type: "player", cards: [] },
      ],
      combatRules: REFERENCE_COMBAT_RULES,
    });
    session.advance(10);
    const snapshot = session.snapshot();
    const expected = session.advance(10);
    session.restore(snapshot);
    expect(session.advance(10)).toEqual(expected);
    expect(expected.tick).toBe(1000);
  });
});

describe("combat arithmetic and configuration", () => {
  test.each([
    ActionType.TActionCardDestroy,
    ActionType.TActionGameSpawnCards,
    ActionType.TActionCardEnchantRandom,
  ])(
    "strict rules reject unresolved %s instead of silently skipping",
    (actionType) => {
      const state = initialState();
      state.combatRules = REFERENCE_COMBAT_RULES;
      const current = new Engine2(state).getGameState();
      expect(() =>
        CommandFactory.createFromAction(
          { $type: actionType },
          location,
          current,
          new GameFightStartedEvent(),
        ),
      ).toThrow("Unsupported combat action");
    },
  );
  test.each([
    [0.5, 0],
    [1.5, 2],
    [2.5, 2],
    [3.5, 4],
    [-1.5, -2],
  ])("round half to even: %s", (input, expected) => {
    expect(roundHalfToEven(input)).toBe(expected);
  });

  test.each([
    { tickMs: 0 },
    { tickMs: 75 },
    { burnShieldMultiplier: 0 },
    { cooldownStepLimit: 0 },
    { effectRepeatDelayMs: -1 },
    { sandstorm: { baseIntervalMs: 0 } },
  ])("rejects invalid rules %j", (rules) => {
    expect(() => resolveCombatRules(rules as never)).toThrow(RangeError);
  });
});
