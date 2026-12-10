import { describe, expect, test } from "vitest";
import { loadCatalog } from "../headless/catalog";
import { createBoardCardFromId } from "../engine/GameState";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";
import {
  Engine2,
  type BoardCard,
  type GameState,
} from "../engine/engine2/engine2";
import { CONFIRMED_COMBAT_RULES } from "../engine/engine2/combatRules";
import {
  ApplyAttributeDraftsCommand,
  ChargeCardCommand,
  DisableCardCommand,
  FireCardCommand,
  ModifyCardAttributeCommand,
  ReloadCardCommand,
  RemoveCardCommand,
  SnapshotAttributesCommand,
  TransformCardCommand,
  type Command,
} from "../engine/engine2/commands";
import {
  ActionType,
  AttributeType,
  Origin,
  Operation,
  Priority,
  SourceType,
  TargetSection,
  TriggerType,
  ValueType,
} from "../types/cardTypes";
import {
  CardPerformedFreezeEvent,
  CardPerformedHasteEvent,
  CardPerformedSlowEvent,
} from "../engine/engine2/events";
import {
  getCardAttribute,
  getPlayerAttribute,
} from "../engine/engine2/getAttribute";
import { triggerReadyCard } from "../engine/engine2/eventBus";

const catalog = loadCatalog();
const location = (cardIdx: number) => ({
  playerIdx: 0,
  cardIdx,
  location: "board" as const,
});

function card(
  attributes: Partial<Record<AttributeType, number>> = {},
  active = true,
): BoardCard {
  const template = catalog.byName.get("Fang")!;
  const result = createBoardCardFromId(
    catalog.cards,
    template.Id,
    template.StartingTier,
    null,
    {
      DamageAmount: 20,
      CooldownMax: 10000,
      CritChance: 0,
      ...attributes,
    },
  );
  result.Abilities = active ? structuredClone(result.Abilities) : {};
  result.Auras = {};
  if (!active) result.CooldownMax = undefined;
  return result;
}

function battle(
  attributes: Partial<Record<AttributeType, number>> = {},
  setup?: (board: BoardCard[]) => void,
) {
  const state = getInitialGameState2(catalog.cards, catalog.encounters, [
    { type: "player", health: 200, cards: [] },
    { type: "player", health: 1000, cards: [] },
  ]);
  state.combatRules = CONFIRMED_COMBAT_RULES;
  state.sandstormStartTick = 1000000;
  state.players[0].board = [
    card(attributes),
    card({}, false),
    card({}, false),
    card(),
  ];
  setup?.(state.players[0].board);
  return new Engine2(state);
}

function transaction(state: GameState, command: Command) {
  new SnapshotAttributesCommand().execute(state);
  command.execute(state);
  new ApplyAttributeDraftsCommand().execute(state);
}

function charge(state: GameState, source: number, amount: number, target = 0) {
  transaction(
    state,
    new ChargeCardCommand(location(source), [location(target)], amount),
  );
}

function consumeAt(state: GameState, time: number) {
  state.tick = time;
  transaction(state, {
    execute: (current) => current.eventBus.processTimedEffects(),
  });
}

function pending(state: GameState, target = 0) {
  return state.eventBus.getPendingChargeCount(
    state.players[0].board[target].uuid,
  );
}

function listener(
  owner: BoardCard,
  trigger: TriggerType,
  chargeTarget: boolean,
) {
  const ability = structuredClone(Object.values(card().Abilities)[0]);
  ability.Trigger = {
    $type: trigger,
    Subject: { $type: SourceType.TTargetCardSelf, Conditions: null },
  };
  ability.Prerequisites = null;
  ability.Action = chargeTarget
    ? {
        $type: ActionType.TActionCardCharge,
        Target: {
          $type: SourceType.TTargetCardSection,
          TargetSection: TargetSection.SelfHand,
          ExcludeSelf: true,
          Conditions: null,
        },
      }
    : {
        $type: ActionType.TActionPlayerShieldApply,
        Target: {
          $type: SourceType.TTargetPlayerRelative,
          TargetMode: Origin.Self,
          Conditions: null,
        },
      };
  owner.ShieldApplyAmount = 10;
  owner.ChargeAmount = 1000;
  owner.ChargeTargets = 1;
  owner.Abilities = { [ability.Id]: ability };
}

const triggerCases = [
  {
    trigger: TriggerType.TTriggerOnCardPerformedSlow,
    Event: CardPerformedSlowEvent,
  },
  {
    trigger: TriggerType.TTriggerOnCardPerformedHaste,
    Event: CardPerformedHasteEvent,
  },
  {
    trigger: TriggerType.TTriggerOnCardPerformedFreeze,
    Event: CardPerformedFreezeEvent,
  },
];

describe("source-scoped effect and charge queues", () => {
  test("one item's slow and freeze charge channels consume independently", () => {
    const state = battle({}, (board) => {
      listener(board[1], TriggerType.TTriggerOnCardPerformedSlow, true);
      const slow = Object.values(board[1].Abilities)[0];
      slow.Id += ":slow";
      listener(board[1], TriggerType.TTriggerOnCardPerformedFreeze, true);
      const freeze = Object.values(board[1].Abilities)[0];
      freeze.Id += ":freeze";
      board[1].Abilities = { [slow.Id]: slow, [freeze.Id]: freeze };
    }).getGameState();
    for (const Event of [
      CardPerformedSlowEvent,
      CardPerformedSlowEvent,
      CardPerformedFreezeEvent,
    ]) {
      transaction(state, {
        execute: (current) =>
          current.eventBus.emit(new Event(location(1), [location(0)], 1000)),
      });
    }
    expect(state.players[0].board[0].tick).toBe(2000);
    expect(pending(state)).toBe(1);
    consumeAt(state, 250);
    expect(state.players[0].board[0].tick).toBe(3000);
  });

  test("different channels still share the target's eight pending slots", () => {
    const state = battle().getGameState();
    for (const channel of ["slow", "freeze"]) {
      for (let index = 0; index < 7; index++) {
        transaction(
          state,
          new ChargeCardCommand(location(1), [location(0)], 100, channel),
        );
      }
    }
    expect(state.players[0].board[0].tick).toBe(200);
    expect(pending(state)).toBe(8);
    for (let time = 250; time <= 1500; time += 250) consumeAt(state, time);
    expect(state.players[0].board[0].tick).toBe(1000);
    expect(pending(state)).toBe(0);
  });

  test("the same source can immediately charge a different target at 100ms", () => {
    const state = battle().getGameState();
    charge(state, 1, 1000, 0);
    consumeAt(state, 100);
    charge(state, 1, 1000, 3);
    expect(state.players[0].board[3].tick).toBe(1000);
    expect(pending(state, 3)).toBe(0);
  });

  test("multicast fires at 0, 250, 500ms while spending just one bullet", () => {
    const state = battle({ Ammo: 1, AmmoMax: 1, Multicast: 3 }).getGameState();
    transaction(state, new FireCardCommand(location(0)));
    expect(state.players[1].Health).toBe(980);
    expect(state.players[0].board[0].Ammo).toBe(0);
    consumeAt(state, 249);
    expect(state.players[1].Health).toBe(980);
    consumeAt(state, 250);
    expect(state.players[1].Health).toBe(960);
    consumeAt(state, 500);
    expect(state.players[1].Health).toBe(940);
    expect(state.players[0].board[0].Ammo).toBe(0);
    expect(state.eventBus.getStats().events["card:fired"]).toBe(3);
  });

  test("frozen multicast repeats are consumed without firing", () => {
    const state = battle({ Multicast: 3 }).getGameState();
    transaction(state, new FireCardCommand(location(0)));
    transaction(
      state,
      new ModifyCardAttributeCommand(location(0), AttributeType.Freeze, 1000),
    );
    consumeAt(state, 250);
    consumeAt(state, 500);
    transaction(
      state,
      new ModifyCardAttributeCommand(location(0), AttributeType.Freeze, 0),
    );
    consumeAt(state, 750);
    expect(state.players[1].Health).toBe(980);
    expect(state.eventBus.getStats().events["card:fired"]).toBe(1);
  });

  test("a normal use and two independent 2s charges can fire twice at 4s", () => {
    const state = battle({
      CooldownMax: 4000,
      Ammo: 3,
      AmmoMax: 3,
    }).getGameState();
    state.tick = 4000;
    transaction(
      state,
      new ModifyCardAttributeCommand(location(0), "tick", 4000),
    );
    transaction(state, {
      execute: (current) => triggerReadyCard(current, location(0)),
    });
    charge(state, 1, 2000);
    charge(state, 2, 2000);
    expect(state.players[1].Health).toBe(960);
    expect(state.players[0].board[0].Ammo).toBe(1);
    expect(state.eventBus.getStats().events["card:fired"]).toBe(2);
  });

  test("forced use has no same-frame cooldown after a normal activation", () => {
    const state = battle({
      CooldownMax: 4000,
      Ammo: 3,
      AmmoMax: 3,
    }).getGameState();
    state.tick = 4000;
    transaction(
      state,
      new ModifyCardAttributeCommand(location(0), "tick", 4000),
    );
    transaction(state, {
      execute: (current) => triggerReadyCard(current, location(0)),
    });
    transaction(state, new FireCardCommand(location(0), undefined, true));
    transaction(state, new FireCardCommand(location(0), undefined, true));
    expect(state.players[1].Health).toBe(940);
    expect(state.players[0].board[0].Ammo).toBe(0);
    expect(state.eventBus.getStats().events["card:fired"]).toBe(3);
  });

  test("repeated forced-use actions are not queued behind a generic effect cooldown", () => {
    const state = battle({}, (board) => {
      listener(board[0], TriggerType.TTriggerOnCardPerformedSlow, false);
      const ability = Object.values(board[0].Abilities)[0];
      ability.Action = {
        $type: ActionType.TActionCardForceUse,
        Target: { $type: SourceType.TTargetCardSelf, Conditions: null },
      };
      const damage = structuredClone(Object.values(card().Abilities)[0]);
      damage.Id += ":damage";
      board[0].Abilities[damage.Id] = damage;
    }).getGameState();
    for (let index = 0; index < 2; index++) {
      transaction(state, {
        execute: (current) =>
          current.eventBus.emit(
            new CardPerformedSlowEvent(location(0), [location(3)], 1000),
          ),
      });
    }
    expect(state.players[1].Health).toBe(960);
    expect(state.eventBus.getStats().events["card:fired"]).toBe(2);
  });

  test.each(["card", "player"])(
    "destruction immediately revokes a %s attribute aura",
    (kind) => {
      const state = battle({}, (board) => {
        const aura = structuredClone(catalog.byName.get("Anchor")!.Auras["2"]);
        aura.Action.Value = { $type: ValueType.TFixedValue, Value: 10 };
        aura.Action.Operation = Operation.Add;
        if (kind === "card") {
          aura.Action.Target = {
            $type: SourceType.TTargetCardSection,
            TargetSection: TargetSection.SelfHand,
            ExcludeSelf: true,
            Conditions: null,
          };
        } else {
          aura.Action.$type =
            "TAuraActionPlayerModifyAttribute" as typeof aura.Action.$type;
          aura.Action.AttributeType = AttributeType.HealthMax;
          aura.Action.Target = {
            $type: SourceType.TTargetPlayerRelative,
            TargetMode: Origin.Self,
            Conditions: null,
          };
        }
        board[1].Auras = { [aura.Id]: aura };
      }).getGameState();
      const value = () =>
        kind === "card"
          ? getCardAttribute(state, location(0), AttributeType.DamageAmount)
          : getPlayerAttribute(state, 0, "HealthMax");
      expect(value()).toBe(kind === "card" ? 30 : 210);
      transaction(state, new DisableCardCommand([location(1)]));
      expect(value()).toBe(kind === "card" ? 20 : 200);
    },
  );

  test("transform preserves status durations but resets cooldown, ammo and stat gains", () => {
    const state = battle({ Ammo: 0, AmmoMax: 99, Multicast: 7 }).getGameState();
    const oldUuid = state.players[0].board[0].uuid;
    const template = catalog.byName.get("Revolver")!;
    const expected = createBoardCardFromId(
      catalog.cards,
      template.Id,
      template.StartingTier,
    );
    transaction(state, {
      execute: (current) => {
        for (const [attribute, value] of [
          [AttributeType.Haste, 700],
          [AttributeType.Slow, 800],
          [AttributeType.Freeze, 900],
          [AttributeType.DamageAmount, 999],
        ] as const) {
          new ModifyCardAttributeCommand(location(0), attribute, value).execute(
            current,
          );
        }
        new ModifyCardAttributeCommand(location(0), "tick", 500).execute(
          current,
        );
        new TransformCardCommand(location(0), template.Id).execute(current);
      },
    });
    const replacement = state.players[0].board[0];
    expect(replacement.uuid).not.toBe(oldUuid);
    expect(replacement).toMatchObject({
      Haste: 700,
      Slow: 800,
      Freeze: 900,
      tick: 0,
      DamageAmount: expected.DamageAmount,
      AmmoMax: expected.AmmoMax,
      Ammo: expected.AmmoMax,
      Multicast: expected.Multicast,
    });
    expect(replacement.attributeDraft).toBeUndefined();
  });

  test("transform cancels queued charge received by the old item", () => {
    const state = battle().getGameState();
    charge(state, 1, 100);
    charge(state, 1, 200);
    const oldUuid = state.players[0].board[0].uuid;
    expect(pending(state)).toBe(1);
    transaction(
      state,
      new TransformCardCommand(location(0), catalog.byName.get("Fang")!.Id),
    );
    expect(state.eventBus.getPendingChargeCount(oldUuid)).toBe(0);
    expect(pending(state)).toBe(0);
    consumeAt(state, 250);
    expect(state.players[0].board[0].tick).toBe(0);
  });

  test("transform cancels charge emitted by the old source without changing other targets", () => {
    const state = battle().getGameState();
    charge(state, 1, 100);
    charge(state, 1, 200);
    transaction(
      state,
      new TransformCardCommand(location(1), catalog.byName.get("Fang")!.Id),
    );
    expect(pending(state)).toBe(0);
    consumeAt(state, 250);
    expect(state.players[0].board[0].tick).toBe(100);
  });

  test("transform removes old linked listeners and pending linked effects", () => {
    const state = battle({}, (board) =>
      listener(board[0], TriggerType.TTriggerOnCardPerformedSlow, false),
    ).getGameState();
    for (let index = 0; index < 2; index++) {
      transaction(state, {
        execute: (current) =>
          current.eventBus.emit(
            new CardPerformedSlowEvent(location(0), [location(3)], 1000),
          ),
      });
    }
    expect(state.players[0].Shield).toBe(10);
    transaction(
      state,
      new TransformCardCommand(location(0), catalog.byName.get("Fang")!.Id),
    );
    consumeAt(state, 250);
    expect(state.players[0].Shield).toBe(10);
    transaction(state, {
      execute: (current) =>
        current.eventBus.emit(
          new CardPerformedSlowEvent(location(0), [location(3)], 1000),
        ),
    });
    expect(state.players[0].Shield).toBe(10);
  });

  test("transform cancels old multicast repeats and registers the replacement's abilities", () => {
    const state = battle({ Multicast: 3 }).getGameState();
    transaction(state, new FireCardCommand(location(0)));
    expect(state.players[1].Health).toBe(980);
    const template = catalog.byName.get("Fang")!;
    transaction(state, new TransformCardCommand(location(0), template.Id));
    consumeAt(state, 250);
    consumeAt(state, 500);
    expect(state.players[1].Health).toBe(980);
    const damage = getCardAttribute(
      state,
      location(0),
      AttributeType.DamageAmount,
    )!;
    transaction(state, new FireCardCommand(location(0), undefined, true));
    expect(state.players[1].Health).toBe(980 - damage);
  });

  test.each(triggerCases)(
    "$trigger linked effects keep independent source lanes",
    ({ trigger, Event }) => {
      const state = battle({}, (board) => {
        listener(board[1], trigger, false);
        listener(board[2], trigger, false);
      }).getGameState();
      for (const source of [1, 1, 2]) {
        transaction(state, {
          execute: (current) =>
            current.eventBus.emit(
              new Event(location(source), [location(0)], 1000),
            ),
        });
      }
      expect(state.players[0].Shield).toBe(20);
      consumeAt(state, 250);
      expect(state.players[0].Shield).toBe(30);
    },
  );

  test.each(triggerCases)(
    "$trigger charge actions enter the capped target queue directly",
    ({ trigger, Event }) => {
      const state = battle({}, (board) =>
        listener(board[1], trigger, true),
      ).getGameState();
      for (let index = 0; index < 12; index++) {
        transaction(state, {
          execute: (current) =>
            current.eventBus.emit(new Event(location(1), [location(0)], 1000)),
        });
      }
      expect(pending(state)).toBe(8);
      expect(state.players[0].board[0].tick).toBe(1000);
      for (let time = 250; time <= 2000; time += 250) consumeAt(state, time);
      expect(pending(state)).toBe(0);
      expect(state.players[0].board[0].tick).toBe(9000);
    },
  );

  test("B twice and C once apply 2 seconds now and 1 second at 250ms", () => {
    const state = battle().getGameState();
    charge(state, 1, 1000);
    charge(state, 1, 1000);
    charge(state, 2, 1000);
    expect(state.players[0].board[0].tick).toBe(2000);
    expect(pending(state)).toBe(1);
    consumeAt(state, 249);
    expect(state.players[0].board[0].tick).toBe(2000);
    consumeAt(state, 250);
    expect(state.players[0].board[0].tick).toBe(3000);
    expect(pending(state)).toBe(0);
  });

  test("same-source effects consume FIFO without new arrivals", () => {
    const state = battle().getGameState();
    for (const amount of [100, 200, 300]) charge(state, 1, amount);
    expect(state.players[0].board[0].tick).toBe(100);
    consumeAt(state, 250);
    expect(state.players[0].board[0].tick).toBe(300);
    consumeAt(state, 500);
    expect(state.players[0].board[0].tick).toBe(600);
  });

  test("an idle lane executes immediately, not after an extra interval", () => {
    const state = battle().getGameState();
    charge(state, 1, 100);
    consumeAt(state, 1000);
    charge(state, 1, 200);
    expect(state.players[0].board[0].tick).toBe(300);
    expect(pending(state)).toBe(0);
  });

  test("a new arrival does not advance an old effect before its deadline", () => {
    const state = battle().getGameState();
    charge(state, 1, 100);
    charge(state, 1, 200);
    consumeAt(state, 100);
    charge(state, 1, 300);
    expect(state.players[0].board[0].tick).toBe(100);
    expect(pending(state)).toBe(2);
  });

  test("all source lanes share the target's eight pending slots", () => {
    const state = battle().getGameState();
    charge(state, 1, 1);
    charge(state, 2, 1);
    for (let index = 0; index < 4; index++) {
      charge(state, 1, 1);
      charge(state, 2, 1);
    }
    charge(state, 1, 999);
    charge(state, 2, 999);
    expect(pending(state)).toBe(8);
    for (const time of [250, 500, 750, 1000]) consumeAt(state, time);
    expect(pending(state)).toBe(0);
    expect(state.players[0].board[0].tick).toBe(10);
  });

  test("due effects free capacity before an incoming effect is admitted", () => {
    const state = battle().getGameState();
    for (let index = 0; index < 9; index++) charge(state, 1, 1);
    expect(pending(state)).toBe(8);
    state.tick = 250;
    charge(state, 1, 100);
    expect(state.players[0].board[0].tick).toBe(2);
    expect(pending(state)).toBe(8);
    for (let time = 500; time <= 2250; time += 250) consumeAt(state, time);
    expect(state.players[0].board[0].tick).toBe(109);
  });

  test("each target has an independent eight-effect capacity", () => {
    const state = battle().getGameState();
    for (let index = 0; index < 10; index++) {
      charge(state, 1, 1, 0);
      charge(state, 1, 1, 3);
    }
    expect(pending(state, 0)).toBe(8);
    expect(pending(state, 3)).toBe(8);
  });

  test("non-charge effects use the same source-scoped 250ms timing", () => {
    const state = battle().getGameState();
    const log: string[] = [];
    state.eventBus.enqueueEffect("B:slow", Priority.Medium, () =>
      log.push(`B1@${state.tick}`),
    );
    state.eventBus.enqueueEffect("B:slow", Priority.Medium, () =>
      log.push(`B2@${state.tick}`),
    );
    state.eventBus.enqueueEffect("C:slow", Priority.Medium, () =>
      log.push(`C1@${state.tick}`),
    );
    expect(log).toEqual(["B1@0", "C1@0"]);
    consumeAt(state, 250);
    expect(log).toEqual(["B1@0", "C1@0", "B2@250"]);
  });

  test("non-charge queues do not inherit the eight-effect cap", () => {
    const state = battle().getGameState();
    const log: number[] = [];
    for (let index = 0; index < 12; index++) {
      state.eventBus.enqueueEffect("B:haste", Priority.Medium, () =>
        log.push(index),
      );
    }
    for (let time = 250; time <= 2750; time += 250) consumeAt(state, time);
    expect(log).toEqual(Array.from({ length: 12 }, (_, index) => index));
  });

  test("charge overflow is discarded before the next independent effect", () => {
    const state = battle({ CooldownMax: 1000 }).getGameState();
    charge(state, 1, 1500);
    expect(state.players[0].board[0].tick).toBe(0);
    expect(state.players[1].Health).toBe(980);
    charge(state, 2, 500);
    expect(state.players[0].board[0].tick).toBe(500);
    expect(state.players[1].Health).toBe(980);
  });

  test("a frozen target consumes its queue, retains at most full cooldown, and fires on thaw", () => {
    const engine = battle({ CooldownMax: 1000, Freeze: 2050 });
    engine.advance(0);
    const state = engine.getGameState();
    for (let index = 0; index < 9; index++) charge(state, 1, 1000);
    expect(pending(state)).toBe(8);
    engine.advance(39);
    expect(pending(state)).toBe(1);
    expect(state.players[0].board[0].tick).toBe(1000);
    expect(state.players[1].Health).toBe(1000);
    engine.advance(1);
    expect(pending(state)).toBe(0);
    expect(state.players[1].Health).toBe(980);
    expect(state.eventBus.getStats().events["card:fired"]).toBe(1);
  });

  test("an empty-ammo target consumes charge and fires at the instant of reload", () => {
    const engine = battle({ CooldownMax: 1000, Ammo: 0, AmmoMax: 3 });
    engine.advance(0);
    const state = engine.getGameState();
    for (let index = 0; index < 9; index++) charge(state, 1, 1000);
    engine.advance(40);
    expect(pending(state)).toBe(0);
    expect(state.players[0].board[0].tick).toBe(1000);
    expect(state.players[0].board[0].Ammo).toBe(0);
    expect(state.players[1].Health).toBe(1000);
    transaction(state, new ReloadCardCommand(location(1), [location(0)], 1));
    expect(state.players[1].Health).toBe(980);
    expect(state.players[0].board[0].tick).toBe(0);
    expect(state.players[0].board[0].Ammo).toBe(0);
  });

  test("an empty-ammo item naturally reaches full cooldown without charge", () => {
    const engine = battle({ CooldownMax: 1000, Ammo: 0, AmmoMax: 3 });
    engine.advance(40);
    expect(engine.getGameState().players[0].board[0]).toMatchObject({
      tick: 1000,
      Ammo: 0,
    });
    expect(engine.getGameState().players[1].Health).toBe(1000);
  });

  test("confirmed-rule last-bullet critical hits can reload and keep firing", () => {
    const engine = battle({}, (board) => {
      const template = catalog.byName.get("Revolver")!;
      board[0] = createBoardCardFromId(
        catalog.cards,
        template.Id,
        template.StartingTier,
        null,
        {
          DamageAmount: 20,
          CooldownMax: 1000,
          CritChance: 100,
          Ammo: 1,
          AmmoMax: 1,
          ReloadAmount: 2,
        },
      );
      board[0].Abilities = structuredClone(board[0].Abilities);
    });
    engine.advance(52);
    const state = engine.getGameState();
    expect(state.players[1].Health).toBe(920);
    expect(state.players[0].board[0].Ammo).toBe(1);
    expect(state.eventBus.getStats().events["card:fired"]).toBe(2);
  });

  test("queued targets are resolved by identity after a board shift", () => {
    const state = battle().getGameState();
    charge(state, 2, 100, 3);
    charge(state, 2, 200, 3);
    const target = state.players[0].board[3];
    new RemoveCardCommand(location(0)).execute(state);
    consumeAt(state, 250);
    expect(target.tick).toBe(300);
    expect(state.eventBus.getPendingChargeCount(target.uuid)).toBe(0);
  });

  test("removing a target consumes its queued effects without misrouting them", () => {
    const state = battle().getGameState();
    charge(state, 1, 100);
    charge(state, 1, 200);
    const uuid = state.players[0].board[0].uuid;
    new RemoveCardCommand(location(0)).execute(state);
    consumeAt(state, 250);
    expect(state.eventBus.getPendingChargeCount(uuid)).toBe(0);
    expect(state.players[0].board.every((item) => item.tick === 0)).toBe(true);
  });
});
