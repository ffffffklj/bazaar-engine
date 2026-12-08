import { createBoardCardFromId } from "../engine/GameState";
import {
  Engine2,
  type GameState,
  type Player,
} from "../engine/engine2/engine2";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";
import { REFERENCE_COMBAT_RULES } from "../engine/engine2/combatRules";
import {
  ActionType,
  AttributeType,
  CardType,
  Operation,
  ValueType,
  TriggerType,
  SourceType,
  Origin,
  TargetSection,
  Priority,
} from "../types/cardTypes";
import type { Catalog } from "./catalog";

export interface ReferenceBattleInput {
  id: string;
  initial: Array<Partial<Player>>;
  items: Array<{
    owner: number;
    cooldown: number;
    damage: number;
    haste: number;
    slow: number;
    freeze: number;
    ammo: number;
  }>;
  reactive: boolean;
  skills: Array<{
    owner: number;
    trigger: string;
    attribute: string;
    amount: number;
    target: string;
    priority: string;
  }>;
}

export function createReferenceBattle(
  catalog: Catalog,
  input: ReferenceBattleInput,
): Engine2 {
  const state = getInitialGameState2(catalog.cards, catalog.encounters, [
    { type: "player", health: 100, cards: [] },
    { type: "player", health: 100, cards: [] },
  ]);
  state.combatRules = REFERENCE_COMBAT_RULES;
  state.sandstormStartTick = 11000;
  input.initial.forEach((attributes, playerIdx) =>
    Object.assign(state.players[playerIdx], attributes),
  );
  const fixtureCard = () => {
    const template = catalog.byName.get("Fang");
    if (!template) throw new Error("Missing fixture template: Fang");
    return createBoardCardFromId(
      catalog.cards,
      template.Id,
      template.StartingTier,
    );
  };
  for (const item of input.items) {
    const card = fixtureCard();
    Object.assign(card, {
      CooldownMax: item.cooldown,
      Haste: item.haste,
      Slow: item.slow,
      Freeze: item.freeze,
      Ammo: item.ammo,
      AmmoMax: item.ammo,
      Auras: {},
    });
    const ability = structuredClone(Object.values(card.Abilities)[0]);
    ability.Action = {
      $type: ActionType.TActionPlayerModifyAttribute,
      AttributeType: AttributeType.Health,
      Operation: Operation.Subtract,
      Value: { $type: ValueType.TFixedValue, Value: item.damage },
      Target: ability.Action.Target,
    };
    card.Abilities = { [ability.Id]: ability };
    state.players[item.owner].board.push(card);
  }
  if (input.reactive) {
    const card = fixtureCard();
    card.card = { ...card.card, $type: CardType.TCardSkill };
    card.CooldownMax = undefined;
    card.Auras = {};
    card.ShieldApplyAmount = 3;
    const template = catalog.byName.get("Defense Grid");
    if (!template) throw new Error("Missing fixture template: Defense Grid");
    const ability = structuredClone(template.Abilities["0"]);
    ability.Prerequisites = null;
    card.Abilities = { [ability.Id]: ability };
    state.players[0].board.push(card);
  }
  for (const skill of input.skills) {
    if (!["OnFightStart", "OnDeath", "OnItemUse"].includes(skill.trigger)) {
      throw new Error(`Unsupported reference skill trigger: ${skill.trigger}`);
    }
    const card = fixtureCard();
    card.card = { ...card.card, $type: CardType.TCardSkill };
    card.CooldownMax = undefined;
    card.Auras = {};
    const ability = structuredClone(Object.values(card.Abilities)[0]);
    ability.Trigger =
      skill.trigger === "OnFightStart"
        ? { $type: TriggerType.TTriggerOnFightStarted }
        : skill.trigger === "OnDeath"
          ? {
              $type: TriggerType.TTriggerOnPlayerDied,
              Subject: {
                $type: SourceType.TTargetPlayerRelative,
                TargetMode: Origin.Self,
                Conditions: null,
              },
            }
          : {
              $type: TriggerType.TTriggerOnItemUsed,
              Subject: {
                $type: SourceType.TTargetCardSection,
                TargetSection: TargetSection.SelfHand,
                ExcludeSelf: true,
                Conditions: null,
              },
            };
    ability.Priority = skill.priority as Priority;
    ability.Action = {
      $type: ActionType.TActionPlayerModifyAttribute,
      AttributeType: skill.attribute as AttributeType,
      Operation: skill.amount < 0 ? Operation.Subtract : Operation.Add,
      Value: { $type: ValueType.TFixedValue, Value: Math.abs(skill.amount) },
      Target: {
        $type: SourceType.TTargetPlayerRelative,
        TargetMode: skill.target === "Opponent" ? Origin.Opponent : Origin.Self,
        Conditions: null,
      },
    };
    card.Abilities = { [ability.Id]: ability };
    state.players[skill.owner].board.push(card);
  }
  return new Engine2(state);
}

export function normalizedPlayerFrame(state: GameState) {
  return {
    time: state.tick,
    players: state.players.map((player) => ({
      Health: player.Health,
      Shield: player.Shield,
      Joy: player.Joy,
      Poison: player.Poison,
      Burn: player.Burn,
      HealthRegen: player.HealthRegen,
    })),
  };
}

export function runReferenceBattle(engine: Engine2) {
  engine.advance(0);
  const trace = [normalizedPlayerFrame(engine.getGameState())];
  while (engine.getGameState().isPlaying && trace.length < 2400) {
    engine.advance();
    trace.push(normalizedPlayerFrame(engine.getGameState()));
  }
  return {
    trace,
    winner: engine.getGameState().winner,
    terminated: !engine.getGameState().isPlaying,
  };
}
