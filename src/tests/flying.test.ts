import { describe, expect, test } from "vitest";
import { loadCatalog } from "../headless/catalog";
import { BattleSession } from "../headless/session";
import { HiddenTag } from "../types/shared";
import { createBoardCardFromId } from "../engine/GameState";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";
import {
  Engine2,
  type BoardCard,
  type GameState,
} from "../engine/engine2/engine2";
import {
  CONFIRMED_COMBAT_RULES,
  calculateCooldownAdvance,
} from "../engine/engine2/combatRules";
import { createCombatCard } from "../engine/engine2/combatTemplates";
import {
  ApplyAttributeDraftsCommand,
  ApplyFreezeCommand,
  ApplyHasteCommand,
  ApplySlowCommand,
  ChangeFlyingCommand,
  ChargeCardCommand,
  DisableCardCommand,
  FireCardCommand,
  RemoveCardCommand,
  SnapshotAttributesCommand,
  TransformCardCommand,
  type Command,
} from "../engine/engine2/commands";
import {
  CardBeforeItemUsedEvent,
  CardStartedFlyingEvent,
  CardStoppedFlyingEvent,
  GameFightStartedEvent,
} from "../engine/engine2/events";
import { CommandFactory } from "../engine/engine2/CommandFactory";
import { getCardAttribute } from "../engine/engine2/getAttribute";
import {
  ActionType,
  AttributeType,
  SourceType,
  TriggerType,
  TargetSection,
  type Ability,
} from "../types/cardTypes";
import official from "../engine/engine2/data/official-flying.json";

const catalog = loadCatalog();
const location = (cardIdx = 0, playerIdx = 0) => ({
  playerIdx,
  cardIdx,
  location: "board" as const,
});
const self = { $type: SourceType.TTargetCardSelf, Conditions: null };
const friendly = {
  $type: SourceType.TTargetCardSection,
  TargetSection: TargetSection.SelfHand,
  Conditions: null,
};

function card(attributes: Partial<Record<AttributeType, number>> = {}) {
  const template = catalog.byName.get("Fang")!;
  const result = createBoardCardFromId(
    catalog.cards,
    template.Id,
    template.StartingTier,
    null,
    { CritChance: 0, ...attributes },
  );
  result.Abilities = structuredClone(result.Abilities);
  result.Auras = {};
  return result;
}

function battle(cards: BoardCard[], opponents: BoardCard[] = []) {
  const state = getInitialGameState2(catalog.cards, catalog.encounters, [
    { type: "player", health: 1000, cards: [] },
    { type: "player", health: 1000, cards: [] },
  ]);
  state.combatRules = CONFIRMED_COMBAT_RULES;
  state.players[0].board = cards;
  state.players[1].board = opponents;
  state.sandstormStartTick = 1000000;
  return new Engine2(state).getGameState();
}

function transaction(state: GameState, command: Command) {
  new SnapshotAttributesCommand().execute(state);
  command.execute(state);
  new ApplyAttributeDraftsCommand().execute(state);
}

function advanceTo(state: GameState, time: number) {
  state.tick = time;
  transaction(state, {
    execute: (current) => current.eventBus.processTimedEffects(),
  });
}

function officialCard(name: string) {
  const template = official.cards.find(
    (entry) => entry.Localization.Title.Text === name,
  )!;
  return createCombatCard(
    { combatRules: CONFIRMED_COMBAT_RULES } as GameState,
    template.Id,
  );
}

function observer(trigger = TriggerType.TTriggerOnCardStartedFlying) {
  const result = card({ ShieldApplyAmount: 10 });
  const ability: Ability = structuredClone(Object.values(result.Abilities)[0]);
  ability.Trigger = { $type: trigger, Subject: friendly };
  ability.Prerequisites = null;
  ability.Action = {
    $type: ActionType.TActionPlayerShieldApply,
    Target: {
      $type: SourceType.TTargetPlayerRelative,
      TargetMode: "Self",
      Conditions: null,
    },
  } as Ability["Action"];
  result.Abilities = { [ability.Id]: ability };
  return result;
}

describe("user-confirmed Flying rules", () => {
  test.each([0, 1])(
    "Propeller Hat checks Flying=%i before Paper Airplane toggles it",
    (flying) => {
      const airplane = officialCard("Paper Airplane");
      airplane.Flying = flying;
      const state = battle([airplane, officialCard("Propeller Hat")]);
      transaction(state, new FireCardCommand(location()));
      expect(airplane.Flying).toBe(1 - flying);
      const haste = state.players[0].board.reduce(
        (total, _, cardIdx) =>
          total +
          (getCardAttribute(state, location(cardIdx), AttributeType.Haste) ??
            0),
        0,
      );
      expect(haste).toBe(flying ? 1000 : 0);
      if (process.env.BAZAAR_FLYING_LOG)
        console.log(
          `[BeforeUse] Paper Airplane: Flying ${flying}->${airplane.Flying}; Propeller Hat haste=${haste}ms`,
        );
    },
  );

  test.each([
    { flying: 0, friend: false, burn: 0 },
    { flying: 1, friend: false, burn: 6 },
    { flying: 0, friend: true, burn: 6 },
    { flying: 1, friend: true, burn: 6 },
  ])(
    "Launch Pad matches Friend OR Flying without double activation: %j",
    ({ flying, friend, burn }) => {
      const target = card({ Flying: flying });
      target.tags = friend ? ["Friend"] : [];
      const state = battle([target, officialCard("Launch Pad")]);
      transaction(state, new FireCardCommand(location()));
      expect(state.players[1].Burn).toBe(burn);
    },
  );

  test("before-use listeners retain the same-source 250ms interval", () => {
    const state = battle([card({ Flying: 1 }), officialCard("Launch Pad")]);
    transaction(state, new FireCardCommand(location()));
    transaction(state, new FireCardCommand(location(), undefined, true));
    expect(state.players[1].Burn).toBe(6);
    advanceTo(state, 249);
    expect(state.players[1].Burn).toBe(6);
    advanceTo(state, 250);
    expect(state.players[1].Burn).toBe(12);
  });

  test.each([{ Freeze: 1000 }, { AmmoMax: 1, Ammo: 0 }])(
    "blocked forced uses do not emit before-use: %j",
    (attributes) => {
      const state = battle([
        card({ Flying: 1, ...attributes }),
        officialCard("Launch Pad"),
      ]);
      let events = 0;
      state.eventBus.on(CardBeforeItemUsedEvent, () => {
        events++;
      });
      transaction(state, new FireCardCommand(location(), undefined, true));
      expect(events).toBe(0);
      expect(state.players[1].Burn).toBe(0);
    },
  );

  test("before-use trigger source targets the item being used", () => {
    const listener = observer(TriggerType.TTriggerOnBeforeItemUsed);
    const ability = Object.values(listener.Abilities)[0];
    ability.Action = {
      $type: ActionType.TActionCardFlyingStart,
      Target: { $type: SourceType.TTargetCardTriggerSource, Conditions: null },
    } as Ability["Action"];
    const state = battle([card(), listener]);
    transaction(state, new FireCardCommand(location()));
    expect(state.players[0].board[0].Flying).toBe(1);
    expect(state.players[0].board[1].Flying ?? 0).toBe(0);
  });

  test("each multicast release emits its own before-use event", () => {
    const state = battle([
      card({ Flying: 1, Multicast: 3 }),
      officialCard("Launch Pad"),
    ]);
    transaction(state, new FireCardCommand(location()));
    advanceTo(state, 250);
    expect(state.players[1].Burn).toBe(12);
    advanceTo(state, 500);
    expect(state.players[1].Burn).toBe(18);
  });

  test.each([
    { name: "Slow", StatusCommand: ApplySlowCommand },
    { name: "Freeze", StatusCommand: ApplyFreezeCommand },
  ])("Flying halves only newly applied $name duration", ({ StatusCommand }) => {
    const target = card({ Flying: 1 });
    const state = battle([card(), target, card()]);
    transaction(
      state,
      new StatusCommand(location(), [location(1), location(2)], 4000),
    );
    const attribute =
      StatusCommand === ApplySlowCommand
        ? AttributeType.Slow
        : AttributeType.Freeze;
    expect(getCardAttribute(state, location(1), attribute)).toBe(2000);
    expect(getCardAttribute(state, location(2), attribute)).toBe(4000);
    if (process.env.BAZAAR_FLYING_LOG)
      console.log(
        `[Flying] ${attribute}: input=4000ms, flying=${getCardAttribute(state, location(1), attribute)}ms, grounded=${getCardAttribute(state, location(2), attribute)}ms`,
      );
  });

  test.each([AttributeType.Slow, AttributeType.Freeze])(
    "takeoff and landing do not rescale existing %s",
    (attribute) => {
      const state = battle([card({ [attribute]: 4000 })]);
      transaction(
        state,
        new ChangeFlyingCommand(location(), [location()], "start"),
      );
      expect(getCardAttribute(state, location(), attribute)).toBe(4000);
      const StatusCommand =
        attribute === AttributeType.Slow
          ? ApplySlowCommand
          : ApplyFreezeCommand;
      transaction(state, new StatusCommand(location(), [location()], 2000));
      expect(getCardAttribute(state, location(), attribute)).toBe(5000);
      transaction(
        state,
        new ChangeFlyingCommand(location(), [location()], "stop"),
      );
      expect(getCardAttribute(state, location(), attribute)).toBe(5000);
    },
  );

  test("Flying does not modify haste, charge amount or ordinary cooldown speed", () => {
    const target = card({ Flying: 1, CooldownMax: 10000 });
    const state = battle([target, card()]);
    transaction(state, new ApplyHasteCommand(location(1), [location()], 4000));
    expect(getCardAttribute(state, location(), AttributeType.Haste)).toBe(4000);
    transaction(state, new ChargeCardCommand(location(1), [location()], 1000));
    expect(target.tick).toBe(1000);
    const normal = calculateCooldownAdvance(
      { cooldown: 10000, haste: 4000, slow: 0, freeze: 0 },
      CONFIRMED_COMBAT_RULES,
    );
    expect(normal).toBe(100);
  });

  test.each([false, true])(
    "using a Flying item does not land it, forced=%s",
    (forced) => {
      const state = battle([card({ Flying: 1, DamageAmount: 20 })]);
      transaction(state, new FireCardCommand(location(), undefined, forced));
      expect(getCardAttribute(state, location(), AttributeType.Flying)).toBe(1);
      expect(state.players[1].Health).toBe(980);
    },
  );

  test("multicast repeats keep Flying and preserve ordinary damage", () => {
    const state = battle([card({ Flying: 1, DamageAmount: 20, Multicast: 3 })]);
    transaction(state, new FireCardCommand(location()));
    advanceTo(state, 250);
    advanceTo(state, 500);
    expect(state.players[1].Health).toBe(940);
    expect(getCardAttribute(state, location(), AttributeType.Flying)).toBe(1);
  });

  test("repeated takeoff and landing emit only actual transitions", () => {
    const state = battle([card()]);
    const events: string[] = [];
    state.eventBus.on(CardStartedFlyingEvent, (_current, event) =>
      events.push(event.type),
    );
    state.eventBus.on(CardStoppedFlyingEvent, (_current, event) =>
      events.push(event.type),
    );
    for (const mode of [
      "stop",
      "start",
      "start",
      "stop",
      "stop",
      "toggle",
      "toggle",
    ] as const)
      transaction(
        state,
        new ChangeFlyingCommand(location(), [location(), location()], mode),
      );
    expect(events).toEqual([
      "card:startedFlying",
      "card:stoppedFlying",
      "card:startedFlying",
      "card:stoppedFlying",
    ]);
  });

  test.each([1, 2])(
    "three takeoffs queue each of %s independent listeners at 250ms",
    (count) => {
      const state = battle([
        card(),
        card(),
        card(),
        ...Array.from({ length: count }, () => observer()),
      ]);
      transaction(
        state,
        new ChangeFlyingCommand(
          location(3),
          [location(), location(1), location(2)],
          "start",
        ),
      );
      for (const [time, consumed] of [
        [0, 1],
        [249, 1],
        [250, 2],
        [499, 2],
        [500, 3],
      ]) {
        advanceTo(state, time);
        expect(state.players[0].Shield).toBe(10 * count * consumed);
      }
    },
  );

  test.each([true, false])(
    "flight Source filter matches the acting item: %s",
    (matches) => {
      const listener = observer();
      Object.values(listener.Abilities)[0].Trigger.Source = self;
      const state = battle([card(), listener, card()]);
      transaction(
        state,
        new ChangeFlyingCommand(
          location(matches ? 1 : 2),
          [location()],
          "start",
        ),
      );
      expect(state.players[0].Shield).toBe(matches ? 10 : 0);
    },
  );

  test("a disabled item cannot take off or notify listeners", () => {
    const state = battle([card(), observer()]);
    transaction(state, new DisableCardCommand([location()]));
    transaction(
      state,
      new ChangeFlyingCommand(location(1), [location()], "start"),
    );
    expect(state.players[0].Shield).toBe(0);
    expect(getCardAttribute(state, location(), AttributeType.Flying) ?? 0).toBe(
      0,
    );
  });

  test("batch flight targets retain UUID identity after a preceding item is removed", () => {
    const targets = [card(), card(), card()];
    const remainingUuids = targets.slice(1).map((entry) => entry.uuid);
    const state = battle(targets);
    let first = true;
    state.eventBus.on(CardStartedFlyingEvent, (current) => {
      if (first) {
        first = false;
        new RemoveCardCommand(location()).execute(current);
      }
    });
    transaction(
      state,
      new ChangeFlyingCommand(
        location(),
        [location(), location(1), location(2)],
        "start",
      ),
    );
    expect(state.players[0].board.map((entry) => entry.uuid)).toEqual(
      remainingUuids,
    );
    expect(state.players[0].board.every((entry) => entry.Flying === 1)).toBe(
      true,
    );
  });

  test("transformation keeps confirmed control statuses but not original Flying", () => {
    const state = battle([
      card({ Flying: 1, Haste: 1000, Slow: 2000, Freeze: 3000 }),
    ]);
    transaction(
      state,
      new TransformCardCommand(location(), catalog.byName.get("Fang")!.Id),
    );
    expect(getCardAttribute(state, location(), AttributeType.Flying) ?? 0).toBe(
      0,
    );
    expect(state.players[0].board[0]).toMatchObject({
      Haste: 1000,
      Slow: 2000,
      Freeze: 3000,
    });
  });

  test.each([
    [ActionType.TActionCardFlyingStart, 1],
    [ActionType.TActionCardFlyingStop, 0],
    [ActionType.TActionCardFlyingToggle, 0],
  ])("factory handles %s and FlyingTargets", (type, expected) => {
    const state = battle([
      card({ Flying: 1, FlyingTargets: 1 }),
      card({ Flying: 1 }),
    ]);
    const command = CommandFactory.createFromAction(
      { $type: type, Target: friendly },
      location(),
      state,
      new GameFightStartedEvent(),
    )!;
    transaction(state, command);
    expect(state.players[0].board.map((entry) => entry.Flying)).toEqual([
      expected,
      1,
    ]);
  });

  test("official Paper Airplane alternates Flying on successive uses", () => {
    const state = battle([officialCard("Paper Airplane")]);
    transaction(state, new FireCardCommand(location()));
    expect(state.players[0].board[0].Flying).toBe(1);
    transaction(state, new FireCardCommand(location(), undefined, true));
    expect(state.players[0].board[0].Flying).toBe(0);
  });

  test("official Air-Pressure Rifle gains damage on takeoff and reloads on landing", () => {
    const rifle = officialCard("Air-Pressure Rifle");
    rifle.Ammo = 0;
    const state = battle([card(), rifle]);
    transaction(
      state,
      new ChangeFlyingCommand(location(1), [location()], "start"),
    );
    expect(
      getCardAttribute(state, location(1), AttributeType.DamageAmount),
    ).toBe(75);
    transaction(
      state,
      new ChangeFlyingCommand(location(1), [location()], "stop"),
    );
    expect(getCardAttribute(state, location(1), AttributeType.Ammo)).toBe(1);
    if (process.env.BAZAAR_FLYING_LOG)
      console.log(
        `[Flying] Air-Pressure Rifle: after takeoff damage=${getCardAttribute(state, location(1), AttributeType.DamageAmount)}, after landing ammo=${getCardAttribute(state, location(1), AttributeType.Ammo)}`,
      );
  });

  test("official Airplane Glue landing bonuses target the landed item, not the actor", () => {
    const target = card({ Flying: 1, DamageAmount: 20, ShieldApplyAmount: 5 });
    target.card = {
      ...target.card,
      HiddenTags: [...target.card.HiddenTags, HiddenTag.Shield],
    };
    const state = battle([target, officialCard("Airplane Glue")]);
    transaction(state, new FireCardCommand(location(1)));
    expect(target.Flying).toBe(0);
    expect(
      getCardAttribute(state, location(), AttributeType.DamageAmount),
    ).toBe(30);
    expect(
      getCardAttribute(state, location(), AttributeType.ShieldApplyAmount),
    ).toBe(15);
  });

  test("headless session loads official Flying cards and restores their states", () => {
    const template = official.cards.find(
      (entry) => entry.Localization.Title.Text === "Paper Airplane",
    )!;
    const session = new BattleSession(catalog, {
      id: "flying-replay",
      category: "flying",
      seed: 123,
      configs: [
        { type: "player", health: 1000, cards: [{ cardId: template.Id }] },
        { type: "player", health: 1000, cards: [] },
      ],
    });
    expect(session.observe().players[0].board[0].attributes.CooldownMax).toBe(
      5000,
    );
    const first = session.advance(100);
    expect(first.players[0].board[0].attributes.Flying).toBe(1);
    const snapshot = session.snapshot();
    const fork = session.fork();
    expect(fork.observe()).toEqual(first);
    expect(session.advance(100)).toEqual(fork.advance(100));
    expect(session.observe().players[0].board[0].attributes.Flying).toBe(0);
    expect(session.restore(snapshot)).toEqual(first);
  });

  test.each([
    { name: "Paper Airplane", cooldown: 5000, damage: undefined },
    { name: "Air-Pressure Rifle", cooldown: 7000, damage: 50 },
    { name: "Airplane Glue", cooldown: 5000, damage: undefined },
  ])(
    "headless $name uses package baselines without double-applying migration deltas",
    ({ name, cooldown, damage }) => {
      const template = official.cards.find(
        (entry) => entry.Localization.Title.Text === name,
      )!;
      const session = new BattleSession(catalog, {
        id: `official-${name}`,
        category: "flying",
        seed: 123,
        configs: [
          { type: "player", health: 1000, cards: [{ cardId: template.Id }] },
          { type: "player", health: 1000, cards: [] },
        ],
      });
      const attributes = session.observe().players[0].board[0].attributes;
      expect(attributes.CooldownMax).toBe(cooldown);
      expect(attributes.DamageAmount).toBe(damage);
      if (process.env.BAZAAR_FLYING_LOG)
        console.log(
          `[Flying] ${name}: cooldown=${attributes.CooldownMax}ms, damage=${attributes.DamageAmount ?? "none"}`,
        );
    },
  );

  test("same landing source queues three reactions without taking off again", () => {
    const state = battle([
      card({ Flying: 1 }),
      card({ Flying: 1 }),
      card({ Flying: 1 }),
      observer(TriggerType.TTriggerOnCardStoppedFlying),
    ]);
    transaction(
      state,
      new ChangeFlyingCommand(
        location(3),
        [location(), location(1), location(2)],
        "stop",
      ),
    );
    for (const [time, shield] of [
      [0, 10],
      [249, 10],
      [250, 20],
      [500, 30],
    ]) {
      advanceTo(state, time);
      expect(state.players[0].Shield).toBe(shield);
      if (process.env.BAZAAR_FLYING_LOG)
        console.log(
          `[Flying] t=${time}ms: landed=3, reaction shield=${shield}`,
        );
    }
  });

  test("queued flight reactions relocate their subject by UUID", () => {
    const listener = observer();
    Object.values(listener.Abilities)[0].Action = {
      $type: ActionType.TActionCardModifyAttribute,
      AttributeType: AttributeType.DamageAmount,
      Operation: "Add",
      Value: { $type: "TFixedValue", Value: 7 },
      Target: { $type: SourceType.TTargetCardTriggerSource, Conditions: null },
    } as Ability["Action"];
    const target = card({ DamageAmount: 20 });
    const state = battle([card(), target, listener]);
    transaction(
      state,
      new ChangeFlyingCommand(location(2), [location(), location(1)], "start"),
    );
    transaction(state, new RemoveCardCommand(location()));
    advanceTo(state, 250);
    expect(state.players[0].board[0].uuid).toBe(target.uuid);
    expect(
      getCardAttribute(state, location(), AttributeType.DamageAmount),
    ).toBe(27);
  });

  test("destroying a flight observer cancels its pending reactions", () => {
    const state = battle([card(), card(), observer()]);
    transaction(
      state,
      new ChangeFlyingCommand(location(2), [location(), location(1)], "start"),
    );
    expect(state.players[0].Shield).toBe(10);
    transaction(state, new DisableCardCommand([location(2)]));
    advanceTo(state, 250);
    expect(state.players[0].Shield).toBe(10);
  });

  test("factory honors explicit zero target count without changing state", () => {
    const state = battle([card()]);
    const command = CommandFactory.createFromAction(
      {
        $type: ActionType.TActionCardFlyingStart,
        Target: self,
        TargetCount: { $type: "TFixedValue", Value: 0 },
      } as Ability["Action"],
      location(),
      state,
      new GameFightStartedEvent(),
    );
    expect(command).toBeNull();
    expect(getCardAttribute(state, location(), AttributeType.Flying) ?? 0).toBe(
      0,
    );
  });

  test("flight changes do not alter ordinary cooldown progression", () => {
    const state = battle([
      card({ Flying: 1, CooldownMax: 10000 }),
      card({ CooldownMax: 10000 }),
    ]);
    const engine = new Engine2(state);
    engine.advance(10);
    expect(state.players[0].board[0].tick).toBeGreaterThan(0);
    expect(state.players[0].board[0].tick).toBe(state.players[0].board[1].tick);
  });
});
