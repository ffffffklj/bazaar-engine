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
  SnapshotAttributesCommand,
  type Command,
} from "../engine/engine2/commands";
import {
  CardDestroyedEvent,
  CardDisabledEvent,
  CardPerformedDestructionEvent,
  GameFightStartedEvent,
} from "../engine/engine2/events";
import { CommandFactory } from "../engine/engine2/CommandFactory";
import { getCardAttribute } from "../engine/engine2/getAttribute";
import { EnchantmentType } from "../types/shared";
import { getDestructionReferenceState } from "../engine/engine2/destruction";
import { getTargetCards } from "../engine/engine2/targeting";
import {
  ActionType,
  AttributeType,
  Operation,
  Origin,
  SourceType,
  TargetSection,
  TriggerType,
  ValueType,
  type Ability,
} from "../types/cardTypes";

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

function card(
  name = "Fang",
  attributes: Partial<Record<AttributeType, number>> = {},
) {
  const result = createBoardCardFromId(
    catalog.cards,
    catalog.byName.get(name)!.Id,
    undefined,
    null,
    attributes,
  );
  result.Abilities = structuredClone(result.Abilities);
  result.Auras = structuredClone(result.Auras);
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

function shieldListener(
  owner: BoardCard,
  trigger: TriggerType,
  subject: Ability["Trigger"]["Subject"] = friendly,
) {
  const ability = structuredClone(Object.values(card().Abilities)[0]);
  ability.Trigger = { $type: trigger, Subject: subject };
  ability.Action = {
    $type: ActionType.TActionPlayerShieldApply,
    Target: {
      $type: SourceType.TTargetPlayerRelative,
      TargetMode: Origin.Self,
      Conditions: null,
    },
  };
  ability.Prerequisites = null;
  owner.ShieldApplyAmount = 10;
  owner.CritChance = 0;
  owner.Abilities = { [ability.Id]: ability };
  owner.Auras = {};
  return ability;
}

describe("destruction lifecycle with the source disabled before reactions", () => {
  test.each(["self-use", "external"])(
    "real Antimatter Chamber chain: %s",
    (mode) => {
      const chamber = card("Antimatter Chamber", {
        DisableTargets: 3,
        CritChance: 0,
      });
      const aura = structuredClone(catalog.byName.get("Anchor")!.Auras["2"]);
      aura.Action.AttributeType = AttributeType.DisableTargets;
      aura.Action.Target = self;
      aura.Action.Value = { $type: ValueType.TFixedValue, Value: 10 };
      aura.Action.Operation = Operation.Add;
      chamber.Auras = { [aura.Id]: aura };
      const state = battle(
        [chamber, card()],
        Array.from({ length: 5 }, () => card()),
      );
      const log: Array<{
        name: string;
        ownerDisabled: boolean;
        liveDisableTargets: number | undefined;
      }> = [];
      const timeline: string[] = [];
      state.eventBus.on(CardDisabledEvent, (current, event) => {
        timeline.push(
          `disabled: ${event.targetCardIDs.map((target) => current.players[target.playerIdx].board[target.cardIdx].Localization.Title.Text).join(", ")}`,
        );
      });
      state.eventBus.on(CardDestroyedEvent, (current, event) => {
        log.push({
          name: event.original.Localization.Title.Text,
          ownerDisabled: chamber.isDisabled,
          liveDisableTargets: getCardAttribute(
            current,
            location(),
            AttributeType.DisableTargets,
          ),
        });
      });
      expect(
        getCardAttribute(state, location(), AttributeType.DisableTargets),
      ).toBe(13);
      transaction(
        state,
        mode === "self-use"
          ? new FireCardCommand(location(), undefined, true)
          : new DisableCardCommand([location()], location(1)),
      );
      expect(chamber.isDisabled).toBe(true);
      expect(
        state.players[1].board.filter((item) => item.isDisabled),
      ).toHaveLength(3);
      expect(log).toHaveLength(4);
      expect(
        log.every(
          (entry) => entry.ownerDisabled && entry.liveDisableTargets === 3,
        ),
      ).toBe(true);
      expect(state.eventBus.getStats().events["card:destroyed"]).toBe(4);
      if (process.env.BAZAAR_DESTRUCTION_LOG)
        console.log(
          JSON.stringify(
            {
              case: mode,
              time: state.tick,
              events: log,
              timeline,
              opponentsDisabled: state.players[1].board.map(
                (item) => item.isDisabled,
              ),
            },
            null,
            2,
          ),
        );
    },
  );

  test("two Antimatter Chambers destroy each other only once", () => {
    const state = battle(
      [card("Antimatter Chamber", { DisableTargets: 1 })],
      [card("Antimatter Chamber", { DisableTargets: 1 })],
    );
    transaction(state, new FireCardCommand(location(), undefined, true));
    expect(state.players.every((player) => player.board[0].isDisabled)).toBe(
      true,
    );
    expect(state.eventBus.getStats().events["card:destroyed"]).toBe(2);
  });

  test("Antimatter Chamber respects Radiant enemy exclusion", () => {
    const radiant = card();
    radiant.Enchantment = EnchantmentType.Radiant;
    const state = battle([card("Antimatter Chamber")], [radiant, card()]);
    transaction(state, new FireCardCommand(location(), undefined, true));
    expect(radiant.isDisabled).toBe(false);
    expect(state.players[1].board[1].isDisabled).toBe(true);
  });

  test("Coincure pays its value after it is disabled and only once", () => {
    const coin = card("Coincure", { SellPrice: 17 });
    const state = battle([card()], [coin, card()]);
    const gold = state.players[1].Gold;
    transaction(
      state,
      new DisableCardCommand([location(0, 1), location(0, 1)], location()),
    );
    expect(coin.isDisabled).toBe(true);
    expect(state.players[1].Gold).toBe(gold + 17);
    expect(state.players[1].runCounters?.Custom_3).toBe(17);
    transaction(state, new DisableCardCommand([location(0, 1)], location()));
    advanceTo(state, 250);
    expect(state.players[1].Gold).toBe(gold + 17);
    expect(state.eventBus.getStats().events["card:destroyed"]).toBe(1);
  });

  test("Peacewrought reads the destroyed left item's value without restoring its aura", () => {
    const left = card("Fang", { SellPrice: 23 });
    const peace = card("Peacewrought");
    const initialRegen = peace.RegenApplyAmount ?? 0;
    const state = battle([left, peace, card()]);
    transaction(state, new DisableCardCommand([location()], location(2)));
    expect(left.isDisabled).toBe(true);
    expect(
      getCardAttribute(state, location(1), AttributeType.RegenApplyAmount),
    ).toBe(initialRegen + 23);
  });

  test("Coincure's own value aura is gone before its death payout is calculated", () => {
    const coin = card("Coincure", { SellPrice: 17 });
    const aura = structuredClone(catalog.byName.get("Anchor")!.Auras["2"]);
    aura.Action.AttributeType = AttributeType.SellPrice;
    aura.Action.Target = self;
    aura.Action.Value = { $type: ValueType.TFixedValue, Value: 100 };
    aura.Action.Operation = Operation.Add;
    coin.Auras = { [aura.Id]: aura };
    const state = battle([card()], [coin]);
    const gold = state.players[1].Gold;
    expect(
      getCardAttribute(state, location(0, 1), AttributeType.SellPrice),
    ).toBe(117);
    transaction(state, new DisableCardCommand([location(0, 1)], location()));
    expect(state.players[1].Gold).toBe(gold + 17);
    expect(coin.isDisabled).toBe(true);
  });

  test("queued numeric references distinguish multiple destroyed subjects", () => {
    const observer = card();
    const ability = shieldListener(
      observer,
      TriggerType.TTriggerOnBeforeCardDestroyed,
    );
    ability.Action = {
      $type: ActionType.TActionPlayerModifyAttribute,
      Target: {
        $type: SourceType.TTargetPlayerRelative,
        TargetMode: Origin.Self,
        Conditions: null,
      },
      AttributeType: AttributeType.Gold,
      Operation: Operation.Add,
      Value: {
        $type: ValueType.TReferenceValueCardAttribute,
        Target: {
          $type: SourceType.TTargetCardTriggerSource,
          Conditions: null,
        },
        AttributeType: AttributeType.SellPrice,
        DefaultValue: 0,
      },
    };
    const state = battle([
      card("Fang", { SellPrice: 5 }),
      card("Fang", { SellPrice: 7 }),
      observer,
    ]);
    const gold = state.players[0].Gold;
    transaction(
      state,
      new DisableCardCommand([location(), location(1)], location(2)),
    );
    expect(state.players[0].Gold).toBe(gold + 5);
    advanceTo(state, 250);
    expect(state.players[0].Gold).toBe(gold + 12);
    expect(state.players[0].runCounters?.Custom_3).toBe(12);
  });

  test("normal abilities stay disabled after a destroyed card's own death reaction", () => {
    const owner = card();
    const death = shieldListener(
      owner,
      TriggerType.TTriggerOnBeforeCardDestroyed,
      self,
    );
    const ordinary: Ability = structuredClone(death);
    ordinary.Id = "ordinary";
    ordinary.Trigger = { $type: TriggerType.TTriggerOnFightStarted };
    owner.Abilities[ordinary.Id] = ordinary;
    const state = battle([owner]);
    transaction(state, new DisableCardCommand([location()]));
    expect(state.players[0].Shield).toBe(10);
    transaction(state, {
      execute: (current) => current.eventBus.emit(new GameFightStartedEvent()),
    });
    transaction(state, new FireCardCommand(location(), undefined, true));
    advanceTo(state, 250);
    expect(state.players[0].Shield).toBe(10);
    expect(state.players[1].Health).toBe(1000);
  });

  test("one listener consumes successive destruction reactions at 250ms intervals", () => {
    const observer = card();
    shieldListener(observer, TriggerType.TTriggerOnBeforeCardDestroyed);
    const state = battle([card(), card(), card(), observer]);
    transaction(
      state,
      new DisableCardCommand(
        [location(), location(1), location(2)],
        location(3),
      ),
    );
    expect(state.players[0].Shield).toBe(10);
    advanceTo(state, 249);
    expect(state.players[0].Shield).toBe(10);
    advanceTo(state, 250);
    expect(state.players[0].Shield).toBe(20);
    advanceTo(state, 500);
    expect(state.players[0].Shield).toBe(30);
  });

  test("different observers may consume the same destruction immediately", () => {
    const observers = [card(), card()];
    for (const observer of observers)
      shieldListener(observer, TriggerType.TTriggerOnBeforeCardDestroyed);
    const state = battle([card(), ...observers]);
    transaction(state, new DisableCardCommand([location()], location(1)));
    expect(state.players[0].Shield).toBe(20);
  });

  test.each([true, false])(
    "destruction Source filter matches the actual destroyer: %s",
    (matches) => {
      const observer = card();
      const ability = shieldListener(
        observer,
        TriggerType.TTriggerOnBeforeCardDestroyed,
      );
      ability.Trigger.Source = self;
      const state = battle([card(), observer, card()]);
      transaction(
        state,
        new DisableCardCommand([location()], location(matches ? 1 : 2)),
      );
      expect(state.players[0].Shield).toBe(matches ? 10 : 0);
    },
  );

  test("performed-destruction observers can match a source that destroyed itself", () => {
    const observer = card();
    const ability = shieldListener(
      observer,
      TriggerType.TTriggerOnCardPerformedDestruction,
    );
    ability.Trigger.Target = friendly;
    const state = battle([card(), observer]);
    transaction(state, new DisableCardCommand([location()], location()));
    expect(state.players[0].Shield).toBe(10);
  });

  test("real Void Render grants its destruction bonus once for an actual victim", () => {
    const weapon = card("Fang", { DamageAmount: 20 });
    const render = card("Void Render", { Custom_0: 7, Custom_1: 4 });
    const state = battle([weapon, render], [card()]);
    transaction(state, new DisableCardCommand([location(0, 1)], location()));
    expect(
      getCardAttribute(state, location(), AttributeType.DamageAmount),
    ).toBe(27);
    transaction(state, new DisableCardCommand([location(0, 1)], location()));
    advanceTo(state, 250);
    expect(
      getCardAttribute(state, location(), AttributeType.DamageAmount),
    ).toBe(27);
  });

  test("destruction cancels old pending charges but allows the captured death reaction", () => {
    const owner = card("Fang", { CooldownMax: 10000 });
    shieldListener(owner, TriggerType.TTriggerOnBeforeCardDestroyed, self);
    const state = battle([owner, card()]);
    transaction(state, new ChargeCardCommand(location(1), [location()], 500));
    transaction(state, new ChargeCardCommand(location(1), [location()], 500));
    expect(state.eventBus.getPendingChargeCount(owner.uuid)).toBe(1);
    transaction(state, new DisableCardCommand([location()], location(1)));
    expect(state.eventBus.getPendingChargeCount(owner.uuid)).toBe(0);
    expect(state.players[0].Shield).toBe(10);
    advanceTo(state, 250);
    expect(owner.tick).toBe(500);
    expect(state.players[0].Shield).toBe(10);
  });

  test("the factory preserves the source identity and emits one performed event per victim", () => {
    const state = battle([card(), card(), card()]);
    const events: CardPerformedDestructionEvent[] = [];
    state.eventBus.on(CardPerformedDestructionEvent, (_current, event) =>
      events.push(event),
    );
    transaction(
      state,
      CommandFactory.createFromAction(
        {
          $type: ActionType.TActionCardDisable,
          Target: { ...friendly, ExcludeSelf: true },
        },
        location(2),
        state,
        new GameFightStartedEvent(),
      )!,
    );
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.source?.uuid).toBe(state.players[0].board[2].uuid);
      expect(event.targetCardIDs).toHaveLength(1);
      expect(event.destroyedCards).toHaveLength(1);
    }
    expect(events.flatMap((event) => event.targetCardIDs)).toEqual([
      location(),
      location(1),
    ]);
    expect(
      events.flatMap((event) => event.destroyedCards.map((item) => item.uuid)),
    ).toEqual(state.players[0].board.slice(0, 2).map((item) => item.uuid));
  });

  test.each([1, 2])(
    "three victims queue per-target performed reactions for %s independent observers",
    (observerCount) => {
      const observers = Array.from({ length: observerCount }, () => card());
      for (const observer of observers) {
        const ability = shieldListener(
          observer,
          TriggerType.TTriggerOnCardPerformedDestruction,
        );
        ability.Trigger.Target = friendly;
      }
      const state = battle([card(), card(), card(), ...observers]);
      transaction(
        state,
        new DisableCardCommand(
          [location(), location(1), location(2)],
          location(3),
        ),
      );
      for (const [time, reactions] of [
        [0, 1],
        [249, 1],
        [250, 2],
        [499, 2],
        [500, 3],
        [750, 3],
      ]) {
        advanceTo(state, time);
        expect(state.players[0].Shield).toBe(10 * observerCount * reactions);
      }
    },
  );

  test("real Void Render rewards each of three victims at 250ms intervals", () => {
    const state = battle(
      [
        card("Fang", { DamageAmount: 20 }),
        card("Void Render", { Custom_0: 7, Custom_1: 4 }),
      ],
      [card(), card(), card()],
    );
    transaction(
      state,
      new DisableCardCommand(
        [location(0, 1), location(1, 1), location(2, 1)],
        location(),
      ),
    );
    for (const [time, damage] of [
      [0, 27],
      [249, 27],
      [250, 34],
      [499, 34],
      [500, 41],
    ]) {
      advanceTo(state, time);
      expect(
        getCardAttribute(state, location(), AttributeType.DamageAmount),
      ).toBe(damage);
    }
  });

  test("an empty or already-disabled batch emits no extra destruction notifications", () => {
    const state = battle([card()]);
    let notifications = 0;
    state.eventBus.on(CardDisabledEvent, () => notifications++);
    transaction(state, new DisableCardCommand([]));
    transaction(state, new DisableCardCommand([location(), location()]));
    transaction(state, new DisableCardCommand([location()]));
    expect(notifications).toBe(1);
    expect(state.eventBus.getStats().events["card:destroyed"]).toBe(1);
  });

  test("event reference visibility never changes the actual disabled state or ordinary targeting", () => {
    const original = card();
    const state = battle([original, card()]);
    let captured: CardDestroyedEvent | undefined;
    state.eventBus.on(CardDestroyedEvent, (_current, event) => {
      captured = event;
    });
    transaction(state, new DisableCardCommand([location()], location(1)));
    const view = getDestructionReferenceState(state, captured!);
    expect(view.players[0].board[0].isDisabled).toBe(true);
    expect(getTargetCards(view, self, location(), captured)).toEqual([
      location(),
    ]);
    expect(getTargetCards(state, self, location(), captured)).toEqual([]);
    expect(original.isDisabled).toBe(true);
    expect(state.disabledReferenceUuids).toBeUndefined();
  });

  test("a missing Subject uses the official Self default for a death trigger", () => {
    const owner = card();
    const ability = shieldListener(
      owner,
      TriggerType.TTriggerOnBeforeCardDestroyed,
    );
    delete ability.Trigger.Subject;
    const state = battle([owner, card()]);
    transaction(state, new DisableCardCommand([location(1)]));
    expect(state.players[0].Shield).toBe(0);
    transaction(state, new DisableCardCommand([location()]));
    expect(state.players[0].Shield).toBe(10);
  });
});
