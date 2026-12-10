import { describe, expect, test } from "vitest";
import { loadCatalog } from "../headless/catalog";
import { BattleSession } from "../headless/session";
import { createBoardCardFromId } from "../engine/GameState";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";
import {
  Engine2,
  type BoardCard,
  type GameState,
} from "../engine/engine2/engine2";
import { CONFIRMED_COMBAT_RULES } from "../engine/engine2/combatRules";
import { createCombatCard } from "../engine/engine2/combatTemplates";
import { CommandFactory } from "../engine/engine2/CommandFactory";
import {
  ApplyAttributeDraftsCommand,
  ChargeCardCommand,
  FireCardCommand,
  ModifyPlayerAttributeCommand,
  RemoveCardCommand,
  SnapshotAttributesCommand,
  TransformCardCommand,
  type Command,
} from "../engine/engine2/commands";
import {
  CardBeforeTransformedEvent,
  CardAttributeChangedEvent,
  CardPerformedChargeEvent,
  CardTransformedEvent,
  GameFightStartedEvent,
} from "../engine/engine2/events";
import { getCardAttribute } from "../engine/engine2/getAttribute";
import {
  ActionType,
  AttributeType,
  SourceType,
  Origin,
  TargetSection,
  TriggerType,
} from "../types/cardTypes";
import { Tier } from "../types/shared";
import { addRunCounter, RUN_COUNTERS } from "../engine/engine2/runCounters";
import type { RunCounterAttribute } from "../engine/engine2/engine2";
import official from "../engine/engine2/data/official-run-counters.json";

const catalog = loadCatalog();
const location = (cardIdx = 0, playerIdx = 0) => ({
  playerIdx,
  cardIdx,
  location: "board" as const,
});
const id = (name: string) => catalog.byName.get(name)!.Id;
function card(
  name = "Fang",
  overrides: Partial<Record<AttributeType, number>> = {},
) {
  const result = createBoardCardFromId(
    catalog.cards,
    id(name),
    undefined,
    null,
    overrides,
  );
  result.Abilities = structuredClone(result.Abilities);
  result.Auras = structuredClone(result.Auras);
  return result;
}
function battle(cards: BoardCard[], opposing: BoardCard[] = []) {
  const state = getInitialGameState2(catalog.cards, catalog.encounters, [
    { type: "player", health: 1000, cards: [] },
    { type: "player", health: 1000, cards: [] },
  ]);
  state.players[0].board = cards;
  state.players[1].board = opposing;
  state.combatRules = CONFIRMED_COMBAT_RULES;
  return new Engine2(state).getGameState();
}
function transaction(state: GameState, command: Command) {
  new SnapshotAttributesCommand().execute(state);
  command.execute(state);
  new ApplyAttributeDraftsCommand().execute(state);
}
function transform(
  state: GameState,
  target: number,
  name: string,
  tier?: Tier,
) {
  transaction(
    state,
    new TransformCardCommand(location(target), id(name), tier),
  );
}

describe("combat transformations and official run counters", () => {
  test("the seven counter mappings match the official player effects", () => {
    expect(official.counters).toHaveLength(7);
    for (const effect of official.counters) {
      const attribute = effect.Abilities["0"].Action
        .AttributeType as keyof typeof RUN_COUNTERS;
      expect(effect.InternalName).toBe(
        `[PlayerAttributes] ${RUN_COUNTERS[attribute]}`,
      );
    }
  });

  test("counts a transformed Reagent even when no beneficiary exists", () => {
    const reagent = card("Chunk of Lead");
    const state = battle([reagent]);
    transform(state, 0, "Fang");
    expect(state.players[0].runCounters?.Custom_9).toBe(1);
    expect(state.players[1].runCounters?.Custom_9).toBeUndefined();
    expect(state.players[0].board[0].PoisonApplyAmount).toBeUndefined();
    expect(state.eventBus.getStats().events["card:transformed"]).toBe(1);
  });

  test("ordinary tags do not create global counters", () => {
    const state = battle([card()]);
    transform(state, 0, "Revolver");
    expect(state.players[0].runCounters).toBeUndefined();
  });

  test("three same-time Reagent transformations immediately update history and beneficiary auras", () => {
    const state = battle([
      card("Chunk of Lead"),
      card("Chunk of Lead"),
      card("Chunk of Lead"),
      card("Retort"),
    ]);
    const initialTime = state.tick;
    transaction(state, {
      execute(current) {
        for (let target = 0; target < 3; target++) {
          new TransformCardCommand(location(target), id("Fang")).execute(
            current,
          );
          expect(current.tick).toBe(initialTime);
          expect(current.players[0].runCounters?.Custom_9).toBe(target + 1);
          expect(
            getCardAttribute(
              current,
              location(3),
              AttributeType.PoisonApplyAmount,
            ),
          ).toBe(6 + (target + 1) * 3);
        }
      },
    });
    expect(state.players[0].runCounters?.Custom_9).toBe(3);
    expect(state.eventBus.getStats().events["card:transformed"]).toBe(3);
    expect(state.eventBus.getStats().events["player:runCounterChanged"]).toBe(
      3,
    );
    state.tick += 250;
    transaction(state, {
      execute: (current) => current.eventBus.processTimedEffects(),
    });
    expect(state.players[0].runCounters?.Custom_9).toBe(3);
  });

  test("all global counters bypass effect queues for repeated same-time updates", () => {
    const state = battle([]);
    const initialTime = state.tick;
    for (const attribute of Object.keys(
      RUN_COUNTERS,
    ) as RunCounterAttribute[]) {
      for (let count = 1; count <= 3; count++) {
        addRunCounter(state, 0, attribute, 1);
        expect(state.players[0].runCounters?.[attribute]).toBe(count);
        expect(state.tick).toBe(initialTime);
      }
    }
    state.tick += 250;
    state.eventBus.processTimedEffects();
    for (const attribute of Object.keys(
      RUN_COUNTERS,
    ) as RunCounterAttribute[]) {
      expect(state.players[0].runCounters?.[attribute]).toBe(3);
    }
    expect(state.players[1].runCounters).toBeUndefined();
  });

  test("the old card cannot react to its own before-transform event", () => {
    const original = card();
    const ability = Object.values(original.Abilities)[0];
    ability.Trigger = {
      $type: TriggerType.TTriggerOnBeforeCardTransformed,
      Subject: { $type: SourceType.TTargetCardSelf, Conditions: null },
    };
    ability.Action = {
      $type: ActionType.TActionPlayerShieldApply,
      Target: {
        $type: SourceType.TTargetPlayerRelative,
        TargetMode: Origin.Self,
        Conditions: null,
      },
    };
    original.ShieldApplyAmount = 100;
    const state = battle([original]);
    transform(state, 0, "Revolver");
    expect(state.players[0].Shield).toBe(0);
  });

  test("the newly created Vial Launcher cannot react to its own transformation", () => {
    const state = battle([card("Potion Potion")]);
    const baseline = createCombatCard(state, id("Vial Launcher"), Tier.Gold);
    transform(state, 0, "Vial Launcher", Tier.Gold);
    expect(
      getCardAttribute(state, location(), AttributeType.DamageAmount),
    ).toBe(baseline.DamageAmount);
  });

  test.each([
    ["Retort", AttributeType.PoisonApplyAmount],
    ["Calcinator", AttributeType.BurnApplyAmount],
    ["Philosopher's Stone", AttributeType.RegenApplyAmount],
  ] as const)(
    "%s reads Reagent history from its own aura",
    (name, attribute) => {
      const state = battle([
        card(
          catalog.byName.get(name)!.Size === "Small" ? "Fang" : "Potion Potion",
        ),
      ]);
      state.players[0].runCounters = { Custom_9: 4 };
      const baseline = createCombatCard(state, id(name), Tier.Bronze);
      transform(state, 0, name, Tier.Bronze);
      expect(getCardAttribute(state, location(), attribute)).toBe(
        baseline[attribute]! + 4 * baseline.Custom_0!,
      );
    },
  );

  test.each([
    ["Monocle", AttributeType.ShieldApplyAmount],
    ["Oinkment", AttributeType.HealAmount],
  ] as const)(
    "%s created later reads accumulated gold, not current wallet",
    (name, attribute) => {
      const state = battle([card("Fang")]);
      state.players[0].runCounters = { Custom_3: 31 };
      transform(state, 0, name, Tier.Silver);
      expect(getCardAttribute(state, location(), attribute)).toBe(31);
    },
  );

  test("initial counter beneficiaries use the official mechanism without migration twice", () => {
    const state = battle([card("Retort")]);
    state.players[0].runCounters = { Custom_9: 2 };
    expect(
      getCardAttribute(state, location(), AttributeType.PoisonApplyAmount),
    ).toBe(12);
    const reopened = new Engine2(state).getGameState();
    expect(
      getCardAttribute(reopened, location(), AttributeType.PoisonApplyAmount),
    ).toBe(12);
    expect(
      Object.values(reopened.players[0].board[0].Abilities).some(
        (ability) =>
          ability.Trigger.$type === TriggerType.TTriggerOnCardTransformed,
      ),
    ).toBe(false);
  });

  test.each([1, 3, 19])(
    "a new Orange Julian uses its own gold-history effect and official rounding: %i gold",
    (gold) => {
      const state = battle([card("Potion Potion"), card()]);
      state.players[0].runCounters = { Custom_3: gold };
      transform(state, 0, "Orange Julian", Tier.Silver);
      const damage = getCardAttribute(
        state,
        location(1),
        AttributeType.DamageAmount,
      )!;
      transaction(state, new FireCardCommand(location(), undefined, true));
      expect(
        getCardAttribute(state, location(1), AttributeType.DamageAmount),
      ).toBe(damage + Math.round(gold * 0.5));
    },
  );

  test("a Reagent Retort increments history, not the replacement's poison", () => {
    const retort = card("Retort");
    retort.tags.push("Reagent");
    const state = battle([retort]);
    state.players[0].runCounters = { Custom_3: 17 };
    transform(state, 0, "Cash Cannon", Tier.Silver);
    expect(state.players[0].runCounters?.Custom_9).toBe(1);
    expect(state.players[0].board[0].PoisonApplyAmount).toBeUndefined();
    expect(
      getCardAttribute(state, location(), AttributeType.DamageAmount),
    ).toBe(34);
    transform(state, 0, "Retort", Tier.Bronze);
    expect(
      getCardAttribute(state, location(), AttributeType.PoisonApplyAmount),
    ).toBe(9);
    expect(state.players[0].runCounters?.Custom_9).toBe(1);
  });

  test.each([0, 1, 8])(
    "a new Retort immediately benefits from %i previous transformations",
    (count) => {
      const state = battle([card("Potion Potion")]);
      state.players[0].runCounters = { Custom_9: count };
      transform(state, 0, "Retort", Tier.Gold);
      expect(
        getCardAttribute(state, location(), AttributeType.PoisonApplyAmount),
      ).toBe(6 + count * 5);
      expect(state.players[0].board[0].Enchantment).toBeNull();
    },
  );

  test("a beneficiary created later reads the same counter without double application", () => {
    const state = battle([card("Chunk of Lead"), card("Potion Potion")]);
    transform(state, 0, "Fang");
    transform(state, 1, "Retort", Tier.Bronze);
    expect(
      getCardAttribute(state, location(1), AttributeType.PoisonApplyAmount),
    ).toBe(9);
    transform(state, 1, "Retort", Tier.Bronze);
    expect(
      getCardAttribute(state, location(1), AttributeType.PoisonApplyAmount),
    ).toBe(9);
  });

  test("gold gains accumulate, spending and zero changes do not undo history", () => {
    const state = battle([card("Potion Potion")]);
    transaction(state, new ModifyPlayerAttributeCommand(0, "Gold", "add", 13));
    transaction(
      state,
      new ModifyPlayerAttributeCommand(0, "Gold", "subtract", 8),
    );
    transaction(state, new ModifyPlayerAttributeCommand(0, "Gold", "add", 4));
    transaction(state, new ModifyPlayerAttributeCommand(0, "Gold", "add", 0));
    expect(state.players[0].runCounters?.Custom_3).toBe(17);
    transform(state, 0, "Cash Cannon", Tier.Gold);
    expect(
      getCardAttribute(state, location(), AttributeType.DamageAmount),
    ).toBe(34);
    transaction(state, new ModifyPlayerAttributeCommand(0, "Gold", "add", 2));
    expect(
      getCardAttribute(state, location(), AttributeType.DamageAmount),
    ).toBe(38);
  });

  test("one-to-two replacement preserves space, both statuses and one event/count", () => {
    const original = card("Potion Potion", {
      Haste: 1200,
      Slow: 800,
      Freeze: 600,
      Ammo: 0,
      DamageAmount: 999,
    });
    original.tags.push("Reagent");
    original.tick = 5000;
    const neighbor = card();
    const state = battle([original, neighbor]);
    transaction(
      state,
      new TransformCardCommand(location(), [
        { cardId: id("Revolver"), tier: Tier.Bronze },
        { cardId: id("Revolver"), tier: Tier.Bronze },
      ]),
    );
    expect(state.players[0].board[2].uuid).toBe(neighbor.uuid);
    const results = state.players[0].board.slice(0, 2);
    expect(new Set(results.map((result) => result.uuid)).size).toBe(2);
    for (const result of results) {
      expect(result).toMatchObject({
        Haste: 1200,
        Slow: 800,
        Freeze: 600,
        tick: 0,
        Ammo: 6,
        DamageAmount: 8,
      });
      expect(result.uuid).not.toBe(original.uuid);
      expect(result.Enchantment).toBeNull();
    }
    expect(state.players[0].runCounters?.Custom_9).toBe(1);
    expect(state.eventBus.getStats().events["card:transformed"]).toBe(1);
    if (process.env.BAZAAR_TRANSFORM_LOG)
      console.log(
        JSON.stringify(
          {
            event: "one-to-two",
            time: state.tick,
            results: results.map(
              ({
                Localization,
                Haste,
                Slow,
                Freeze,
                tick,
                Ammo,
                DamageAmount,
              }) => ({
                name: Localization.Title.Text,
                Haste,
                Slow,
                Freeze,
                cooldown: tick,
                Ammo,
                DamageAmount,
              }),
            ),
            counters: state.players[0].runCounters,
          },
          null,
          2,
        ),
      );
  });

  test("before and after events expose old tags while after sees the new board", () => {
    const state = battle([card("Chunk of Lead")]);
    const seen: string[] = [];
    state.eventBus.on(CardBeforeTransformedEvent, (current, event) =>
      seen.push(
        `before:${event.original.tags.includes("Reagent")}:${current.players[0].board[0].Localization.Title.Text}`,
      ),
    );
    state.eventBus.on(CardTransformedEvent, (current, event) =>
      seen.push(
        `after:${event.original.tags.includes("Reagent")}:${current.players[0].board[0].Localization.Title.Text}`,
      ),
    );
    transform(state, 0, "Fang");
    expect(seen).toEqual(["before:true:Chunk of Lead", "after:true:Fang"]);
  });

  test("real potion listeners match the old Potion, once for two replacements", () => {
    const state = battle([
      card("Potion Potion"),
      card("Vial Launcher"),
      card("Recycling Bin"),
    ]);
    const launcher = state.players[0].board[1];
    const initialDamage = getCardAttribute(
      state,
      location(1),
      AttributeType.DamageAmount,
    )!;
    transaction(
      state,
      new TransformCardCommand(location(), [
        { cardId: id("Fang") },
        { cardId: id("Revolver") },
      ]),
    );
    expect(
      getCardAttribute(state, location(2), AttributeType.DamageAmount),
    ).toBe(initialDamage + launcher.Custom_0!);
    expect(state.players[0].HealthRegen).toBeGreaterThan(0);
  });

  test("invalid IDs, tiers and layout fail without removing the old item", () => {
    for (const choice of [
      { cardId: "not-an-item" },
      { cardId: id("Fang"), tier: Tier.Legendary },
      { cardId: id("Retort"), tier: Tier.Bronze },
    ]) {
      const state = battle([card("Chunk of Lead")]);
      const original = state.players[0].board[0];
      expect(() =>
        transaction(state, new TransformCardCommand(location(), [choice])),
      ).toThrow();
      expect(state.players[0].board[0]).toBe(original);
      expect(original.isDisabled).toBe(false);
      expect(state.players[0].runCounters).toBeUndefined();
      expect(
        state.eventBus.getStats().events["card:beforeTransformed"],
      ).toBeUndefined();
    }
  });

  test("actual transform action uses explicit choices and fires the new item's abilities", () => {
    const state = battle([card("Quicksilver")]);
    const source = state.players[0].board[0];
    const action = Object.values(source.Abilities).find(
      (ability) => ability.Action.$type === ActionType.TActionCardTransform,
    )!.Action;
    state.transformChoices = {
      [`${source.card.Id}:direct`]: [
        { cardId: id("Revolver"), tier: Tier.Gold },
      ],
    };
    transaction(
      state,
      CommandFactory.createFromAction(
        action,
        location(),
        state,
        new GameFightStartedEvent(),
      )!,
    );
    const replacement = state.players[0].board[0];
    expect(replacement.card.Id).toBe(id("Revolver"));
    expect(replacement.tier).toBe(Tier.Gold);
    transaction(state, new FireCardCommand(location(), undefined, true));
    expect(state.players[1].Health).toBe(1000 - replacement.DamageAmount!);
  });

  test("incomplete hidden spawn context fails explicitly rather than picking any card", () => {
    const state = battle([card("Quicksilver")]);
    const action = Object.values(state.players[0].board[0].Abilities).find(
      (ability) => ability.Action.$type === ActionType.TActionCardTransform,
    )!.Action;
    expect(() =>
      CommandFactory.createFromAction(
        action,
        location(),
        state,
        new GameFightStartedEvent(),
      ),
    ).toThrow("spawn context is incomplete");
  });

  test("Virus respects TransformTargets and deterministic random target selection", () => {
    const selections: number[][] = [];
    for (let run = 0; run < 2; run++) {
      const state = battle([card("Virus")], [card(), card(), card()]);
      const source = state.players[0].board[0];
      const action = source.Abilities["1"].Action;
      state.transformChoices = {
        [`${source.card.Id}:direct`]: [
          { cardId: id("Revolver"), tier: Tier.Bronze },
        ],
      };
      transaction(
        state,
        CommandFactory.createFromAction(
          action,
          location(),
          state,
          new GameFightStartedEvent(),
        )!,
      );
      const selected = state.players[1].board.flatMap((result, index) =>
        result.card.Id === id("Revolver") ? [index] : [],
      );
      expect(selected).toHaveLength(1);
      expect(state.eventBus.getStats().events["card:transformed"]).toBe(1);
      selections.push(selected);
    }
    expect(selections[0]).toEqual(selections[1]);
  });

  test("multiple target replacements follow UUIDs after the first one splits", () => {
    const state = battle([
      card("Potion Potion"),
      card("Potion Potion"),
      card(),
    ]);
    const source = state.players[0].board[2];
    const action = structuredClone(
      Object.values(state.players[0].board[0].Abilities).find(
        (ability) => ability.Action.$type === ActionType.TActionCardTransform,
      )!.Action,
    );
    action.Target = {
      $type: SourceType.TTargetCardSection,
      TargetSection: TargetSection.SelfHand,
      ExcludeSelf: true,
      Conditions: null,
    };
    state.transformChoices = {
      [`${source.card.Id}:direct`]: [
        { cardId: id("Fang") },
        { cardId: id("Revolver") },
      ],
    };
    transaction(
      state,
      CommandFactory.createFromAction(
        action,
        location(2),
        state,
        new GameFightStartedEvent(),
      )!,
    );
    expect(state.players[0].board.map((result) => result.card.Id)).toEqual([
      id("Fang"),
      id("Revolver"),
      id("Fang"),
      id("Revolver"),
      id("Fang"),
    ]);
    expect(state.players[0].board[4].uuid).toBe(source.uuid);
    expect(state.eventBus.getStats().events["card:transformed"]).toBe(2);
  });

  test("new copies contain no enchantment or borrowed combat buffs", () => {
    const state = battle([
      card("Fang", { DamageAmount: 999, Ammo: 0, Multicast: 9 }),
    ]);
    const baseline = createCombatCard(state, id("Revolver"), Tier.Gold);
    transform(state, 0, "Revolver", Tier.Gold);
    const actual = state.players[0].board[0];
    expect(actual.DamageAmount).toBe(baseline.DamageAmount);
    expect(actual.Multicast).toBe(baseline.Multicast);
    expect(actual.Enchantment).toBeNull();
    expect(actual.Ammo).toBe(baseline.AmmoMax);
  });

  test.each(["split", "replace", "remove"] as const)(
    "batch charging follows original targets when an earlier charge causes %s",
    (change) => {
      const first = card("Potion Potion");
      const second = card("Fang", { CooldownMax: 10000 });
      const source = card("Fang", { CooldownMax: 10000 });
      const state = battle([first, second, source]);
      let changed = false;
      state.eventBus.on(CardPerformedChargeEvent, (current) => {
        if (changed) return;
        changed = true;
        if (change === "split")
          new TransformCardCommand(location(), [
            { cardId: id("Revolver") },
            { cardId: id("Revolver") },
          ]).execute(current);
        else if (change === "replace")
          new TransformCardCommand(location(1), id("Revolver")).execute(
            current,
          );
        else new RemoveCardCommand(location(1)).execute(current);
      });
      transaction(
        state,
        new ChargeCardCommand(location(2), [location(), location(1)], 500),
      );
      expect(source.tick).toBe(0);
      if (change === "split") {
        expect(second.tick).toBe(500);
        expect(
          state.players[0].board.slice(0, 2).map((item) => item.tick),
        ).toEqual([0, 0]);
      } else {
        expect(state.eventBus.getStats().events["card:performedCharge"]).toBe(
          1,
        );
        if (change === "replace")
          expect(state.players[0].board[1].tick).toBe(0);
      }
    },
  );

  test("a batch stops admitting charges when its source transforms", () => {
    const first = card("Fang", { CooldownMax: 10000 });
    const second = card("Fang", { CooldownMax: 10000 });
    const state = battle([first, second, card()]);
    state.eventBus.on(CardPerformedChargeEvent, (current) => {
      new TransformCardCommand(location(2), id("Revolver")).execute(current);
    });
    transaction(
      state,
      new ChargeCardCommand(location(2), [location(), location(1)], 500),
    );
    expect(first.tick).toBe(500);
    expect(second.tick).toBe(0);
    expect(state.eventBus.getPendingChargeCount(second.uuid)).toBe(0);
  });

  test("charging a ready Potion Potion uses its real transform ability without charging its replacements", () => {
    const potion = card("Potion Potion", { Ammo: 1 });
    const target = card("Fang", { CooldownMax: 10000 });
    const source = card("Fang", { CooldownMax: 10000 });
    const state = battle([potion, target, source]);
    const ability = Object.values(potion.Abilities).find(
      (candidate) => candidate.Action.$type === ActionType.TActionCardTransform,
    )!;
    state.transformChoices = {
      [`${potion.card.Id}:${ability.Trigger.$type}:${ability.Id}`]: [
        { cardId: id("Revolver") },
        { cardId: id("Revolver") },
      ],
    };
    const events: CardPerformedChargeEvent[] = [];
    state.eventBus.on(CardPerformedChargeEvent, (_current, event) => {
      events.push(event);
    });
    transaction(
      state,
      new ChargeCardCommand(location(2), [location(), location(1)], 2000),
    );
    expect(state.players[0].board.slice(0, 2).map((item) => item.tick)).toEqual(
      [0, 0],
    );
    expect(target.tick).toBe(2000);
    expect(source.tick).toBe(0);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.sourceCardID.cardIdx)).toEqual([3, 3]);
    expect(events.map((event) => event.targetUuids)).toEqual([
      [potion.uuid],
      [target.uuid],
    ]);
    expect(events.every((event) => event.sourceUuid === source.uuid)).toBe(
      true,
    );
    if (process.env.BAZAAR_TRANSFORM_LOG)
      console.log(
        JSON.stringify(
          {
            event: "batch-charge-with-transform",
            time: state.tick,
            results: state.players[0].board.map((item) => ({
              name: item.Localization.Title.Text,
              cooldown: item.tick,
              source: item.uuid === source.uuid,
              originalSecondTarget: item.uuid === target.uuid,
            })),
          },
          null,
          2,
        ),
      );
  });

  test("a charge attribute reaction cannot fire the replacement occupying the original target's index", () => {
    const potion = card("Potion Potion");
    const source = card();
    const state = battle([potion, source]);
    let changed = false;
    state.eventBus.on(CardAttributeChangedEvent, (current, event) => {
      if (changed || event.attribute !== "tick") return;
      changed = true;
      new TransformCardCommand(location(), [
        { cardId: id("Revolver") },
        { cardId: id("Revolver") },
      ]).execute(current);
      current.players[0].board[0].tick = 10000;
    });
    transaction(state, new ChargeCardCommand(location(1), [location()], 500));
    expect(state.eventBus.getStats().events["card:fired"] ?? 0).toBe(0);
    expect(state.players[0].board[0].Ammo).toBe(6);
    expect(state.players[1].Health).toBe(1000);
  });

  test("a before-transform reaction can split a left neighbor without losing the original target", () => {
    const original = card("Chunk of Lead");
    const neighbor = card("Potion Potion");
    const state = battle([neighbor, original, card()]);
    state.eventBus.on(CardBeforeTransformedEvent, (current, event) => {
      if (event.original.uuid !== original.uuid) return;
      new TransformCardCommand(location(), [
        { cardId: id("Revolver") },
        { cardId: id("Revolver") },
      ]).execute(current);
    });
    transform(state, 1, "Fang");
    expect(state.players[0].board.map((item) => item.card.Id)).toEqual([
      id("Revolver"),
      id("Revolver"),
      id("Fang"),
      id("Fang"),
    ]);
    expect(
      state.players[0].board.some((item) => item.uuid === original.uuid),
    ).toBe(false);
    expect(state.players[0].runCounters?.Custom_9).toBe(1);
  });

  test.each(["source", "target"] as const)(
    "removing a charge %s releases its queued effects immediately",
    (removed) => {
      const target = card("Fang", { CooldownMax: 10000 });
      const state = battle([target, card()]);
      const command = () =>
        new ChargeCardCommand(location(1), [location()], 500);
      transaction(state, command());
      transaction(state, command());
      expect(state.eventBus.getPendingChargeCount(target.uuid)).toBe(1);
      transaction(
        state,
        new RemoveCardCommand(location(removed === "source" ? 1 : 0)),
      );
      expect(state.eventBus.getPendingChargeCount(target.uuid)).toBe(0);
      state.tick = 250;
      transaction(state, {
        execute: (current) => current.eventBus.processTimedEffects(),
      });
      expect(target.tick).toBe(500);
    },
  );

  test("counter history and explicit transform choices survive replay/fork", () => {
    const projection = catalog.byName.get("Hologram Projector")!;
    const key = `${projection.Id}:TTriggerOnFightStarted:0`;
    const session = new BattleSession(catalog, {
      id: "transform-replay",
      category: "transform",
      seed: 42,
      configs: [
        { type: "player", health: 1000, cards: [{ cardId: projection.Id }] },
        { type: "player", health: 1000, cards: [] },
      ],
      runCounters: [{ Custom_3: 19, Custom_9: 7 }, {}],
      transformChoices: {
        [key]: [{ cardId: id("Revolver"), tier: Tier.Gold }],
      },
    });
    session.advance(10);
    expect(session.observe().players[0].board[0].id).toBe(id("Revolver"));
    expect(session.observe().players[0].runCounters).toEqual({
      Custom_3: 19,
      Custom_9: 7,
    });
    expect(session.fork().observe()).toEqual(session.observe());
    expect(session.fork().advance(20)).toEqual(session.advance(20));
  });
});
