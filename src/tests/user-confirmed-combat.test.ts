import { describe, expect, test } from "vitest";
import { loadCatalog } from "../headless/catalog";
import { createBoardCardFromId } from "../engine/GameState";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";
import { Engine2, type BoardCard } from "../engine/engine2/engine2";
import {
  REFERENCE_COMBAT_RULES,
  CONFIRMED_COMBAT_RULES,
  UPSTREAM_COMBAT_RULES,
} from "../engine/engine2/combatRules";
import { CommandFactory } from "../engine/engine2/CommandFactory";
import {
  ApplyAttributeDraftsCommand,
  ChargeCardCommand,
  DisableCardCommand,
  ModifyCardAttributeCommand,
  SnapshotAttributesCommand,
} from "../engine/engine2/commands";
import { GameFightStartedEvent } from "../engine/engine2/events";
import {
  ActionType,
  AttributeType,
  SourceType,
  TargetSection,
} from "../types/cardTypes";

const catalog = loadCatalog();
const location = { playerIdx: 0, cardIdx: 0, location: "board" as const };
const modes = [
  { name: "reference", rules: REFERENCE_COMBAT_RULES },
  { name: "upstream", rules: UPSTREAM_COMBAT_RULES },
  { name: "confirmed", rules: CONFIRMED_COMBAT_RULES },
];

function weapon(attributes: Partial<Record<AttributeType, number>> = {}) {
  const template = catalog.byName.get("Fang")!;
  const card = createBoardCardFromId(
    catalog.cards,
    template.Id,
    template.StartingTier,
    null,
    { DamageAmount: 20, CooldownMax: 1000, CritChance: 0, ...attributes },
  );
  card.Abilities = structuredClone(card.Abilities);
  card.Auras = {};
  return card;
}

function battle(cards: BoardCard[], rules = REFERENCE_COMBAT_RULES) {
  const state = getInitialGameState2(catalog.cards, catalog.encounters, [
    { type: "player", health: 200, cards: [] },
    { type: "player", health: 1000, cards: [] },
  ]);
  state.players[0].board = cards;
  state.combatRules = rules;
  state.sandstormStartTick = 1000000;
  return new Engine2(state);
}

describe("user-confirmed combat rules", () => {
  for (const mode of modes) {
    test.each([1, 3, 10])(
      `${mode.name}: multicast consumes one round from %i ammo`,
      (ammo) => {
        const engine = battle(
          [weapon({ Ammo: ammo, AmmoMax: ammo, Multicast: 3 })],
          mode.rules,
        );
        engine.advance(1600 / mode.rules.tickMs);
        const state = engine.getGameState();
        expect(state.players[1].Health).toBe(940);
        expect(state.players[0].board[0].Ammo).toBe(ammo - 1);
        expect(state.players[0].board[0].internalCommandQueue).toHaveLength(0);
      },
    );

    test.each([
      { condition: "empty ammo", ammo: 0, freeze: 0, damage: 0 },
      { condition: "frozen", ammo: 2, freeze: 1000, damage: 0 },
      { condition: "available", ammo: 2, freeze: 0, damage: 20 },
    ])(
      `${mode.name}: forced use respects $condition`,
      ({ ammo, freeze, damage }) => {
        const engine = battle(
          [
            weapon({
              Ammo: ammo,
              AmmoMax: 3,
              Freeze: freeze,
              CooldownMax: 10000,
            }),
          ],
          mode.rules,
        );
        engine.advance(0);
        const state = engine.getGameState();
        const command = CommandFactory.createFromAction(
          {
            $type: ActionType.TActionCardForceUse,
            Target: { $type: SourceType.TTargetCardSelf, Conditions: null },
          },
          location,
          state,
          new GameFightStartedEvent(),
        )!;
        new SnapshotAttributesCommand().execute(state);
        command.execute(state);
        new ApplyAttributeDraftsCommand().execute(state);
        engine.advance(3);
        expect(state.players[1].Health).toBe(1000 - damage);
        expect(state.players[0].board[0].Ammo).toBe(ammo - (damage ? 1 : 0));
        expect(state.eventBus.getStats().events["card:fired"] ?? 0).toBe(
          damage ? 1 : 0,
        );
      },
    );
  }

  test.each(["empty", "frozen"])(
    "forced use rechecks eligibility at execution: %s",
    (condition) => {
      const engine = battle([
        weapon({ Ammo: 1, AmmoMax: 1, CooldownMax: 10000 }),
      ]);
      engine.advance(0);
      const state = engine.getGameState();
      const command = CommandFactory.createFromAction(
        {
          $type: ActionType.TActionCardForceUse,
          Target: { $type: SourceType.TTargetCardSelf, Conditions: null },
        },
        location,
        state,
        new GameFightStartedEvent(),
      )!;
      new ModifyCardAttributeCommand(
        location,
        condition === "empty" ? AttributeType.Ammo : AttributeType.Freeze,
        condition === "empty" ? 0 : 1000,
      ).execute(state);
      command.execute(state);
      engine.advance(3);
      expect(state.players[1].Health).toBe(1000);
      expect(state.eventBus.getStats().events["card:fired"] ?? 0).toBe(0);
    },
  );

  test("charge prefers another valid target over empty ammo", () => {
    const engine = battle([
      weapon({ Ammo: 0, AmmoMax: 3 }),
      weapon(),
      weapon({ ChargeAmount: 500, ChargeTargets: 1 }),
    ]);
    const state = engine.getGameState();
    const source = { ...location, cardIdx: 2 };
    const command = CommandFactory.createFromAction(
      {
        $type: ActionType.TActionCardCharge,
        Target: {
          $type: SourceType.TTargetCardSection,
          TargetSection: TargetSection.SelfHand,
          ExcludeSelf: true,
          Conditions: null,
        },
      },
      source,
      state,
      new GameFightStartedEvent(),
    )!;
    new SnapshotAttributesCommand().execute(state);
    command.execute(state);
    new ApplyAttributeDraftsCommand().execute(state);
    expect(state.players[0].board[0].tick).toBe(0);
    expect(state.players[0].board[1].tick).toBe(500);
  });

  test.each(["self", "section"])(
    "charge can select empty ammo when it is the only valid %s target",
    (targetMode) => {
      const engine = battle([
        weapon({ Ammo: 0, AmmoMax: 3, ChargeAmount: 500, ChargeTargets: 1 }),
      ]);
      const state = engine.getGameState();
      const command = CommandFactory.createFromAction(
        {
          $type: ActionType.TActionCardCharge,
          Target:
            targetMode === "self"
              ? { $type: SourceType.TTargetCardSelf, Conditions: null }
              : {
                  $type: SourceType.TTargetCardSection,
                  TargetSection: TargetSection.SelfHand,
                  ExcludeSelf: false,
                  Conditions: null,
                },
        },
        location,
        state,
        new GameFightStartedEvent(),
      )!;
      new SnapshotAttributesCommand().execute(state);
      command.execute(state);
      new ApplyAttributeDraftsCommand().execute(state);
      expect(state.players[0].board[0].tick).toBe(500);
    },
  );

  test("a non-chargeable card does not outrank the empty-ammo fallback", () => {
    const decoration = weapon();
    decoration.CooldownMax = undefined;
    const engine = battle([
      weapon({ Ammo: 0, AmmoMax: 3 }),
      decoration,
      weapon({ ChargeAmount: 500, ChargeTargets: 1 }),
    ]);
    const state = engine.getGameState();
    const command = CommandFactory.createFromAction(
      {
        $type: ActionType.TActionCardCharge,
        Target: {
          $type: SourceType.TTargetCardSection,
          TargetSection: TargetSection.SelfHand,
          ExcludeSelf: true,
          Conditions: null,
        },
      },
      { ...location, cardIdx: 2 },
      state,
      new GameFightStartedEvent(),
    )!;
    new SnapshotAttributesCommand().execute(state);
    command.execute(state);
    new ApplyAttributeDraftsCommand().execute(state);
    expect(state.players[0].board[0].tick).toBe(500);
    expect(state.players[0].board[1].tick).toBe(0);
  });

  test("single-charge overflow is discarded after the charged activation", () => {
    const engine = battle([weapon()]);
    engine.advance(10);
    const state = engine.getGameState();
    new SnapshotAttributesCommand().execute(state);
    new ChargeCardCommand(location, [location], 2500).execute(state);
    new ApplyAttributeDraftsCommand().execute(state);
    engine.advance(3);
    expect(state.players[1].Health).toBe(980);
    expect(state.players[0].board[0].tick).toBeLessThan(1000);
    engine.advance(10);
    expect(state.players[1].Health).toBe(980);
  });

  test("disabling a source cancels its pending damage", () => {
    const engine = battle([weapon()]);
    engine.advance(19);
    const state = engine.getGameState();
    expect(state.eventBus.getStats().events["card:fired"]).toBe(1);
    expect(state.players[1].Health).toBe(1000);
    new DisableCardCommand([location]).execute(state);
    engine.advance(4);
    expect(state.players[1].Health).toBe(1000);
  });

  test("a last-bullet critical hit reloads and allows the next activation", () => {
    const template = catalog.byName.get("Revolver")!;
    const card = createBoardCardFromId(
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
    card.Abilities = structuredClone(card.Abilities);
    const engine = battle([card]);
    engine.advance(52);
    const state = engine.getGameState();
    expect(state.players[1].Health).toBe(920);
    expect(state.players[0].board[0].Ammo).toBe(1);
    expect(state.eventBus.getStats().events["card:fired"]).toBe(2);
  });
});
