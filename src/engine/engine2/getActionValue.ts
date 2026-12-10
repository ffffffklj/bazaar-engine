import { Value } from "@/types/cardTypes";
import { GameState, CardLocationID, Player } from "./engine2";
import { getCardAttribute } from "./getAttribute";
import { PlayerAttributeChangedEvent } from "./events";
import { GameEvent } from "./events";
import { getTargetCards, getTargetPlayers } from "./targeting";
import { RUN_COUNTERS } from "./runCounters";
import type { RunCounterAttribute } from "./engine2";
import { getDestructionReferenceState } from "./destruction";

/**
 * Helper function to get a value from an action's Value property
 * Handles different value types including references to attributes
 */
export function getActionValue(
  gameState: GameState,
  value: Value,
  sourceCardID: CardLocationID,
  event?: GameEvent,
): number {
  gameState = getDestructionReferenceState(gameState, event);
  let amount: number | undefined = undefined;

  switch (value.$type) {
    case "TFixedValue":
      amount = value.Value;
      break;
    case "TReferenceValueCardAttribute": {
      if (!value.Target) {
        throw new Error(
          "Target must exist for action reference value card attribute",
        );
      }
      if (!value.AttributeType) {
        throw new Error(
          "Attribute type must exist for action reference value card attribute",
        );
      }
      const targetCard = getTargetCards(
        gameState,
        value.Target,
        sourceCardID,
        event,
      );
      if (targetCard.length > 1) {
        throw new Error(
          "Target card not found for action reference value card attribute, or multiple target cards found",
        );
      }

      if (targetCard.length === 0) {
        if (value.DefaultValue !== undefined && value.DefaultValue !== null) {
          amount = value.DefaultValue;
        } else {
          throw new Error(
            "Target card not found for action reference value card attribute, and no default value provided",
          );
        }
      } else {
        amount = getCardAttribute(
          gameState,
          targetCard[0],
          value.AttributeType,
        );
      }

      break;
    }
    case "TReferenceValueCardAttributeAggregate": {
      if (!value.Target) {
        throw new Error(
          "Target must exist for action reference value card attribute",
        );
      }
      if (!value.AttributeType) {
        throw new Error(
          "Attribute type must exist for action reference value card attribute",
        );
      }
      const targetCards = getTargetCards(
        gameState,
        value.Target,
        sourceCardID,
        event,
      );
      amount = value.DefaultValue ?? 0;
      targetCards.forEach((valueTargetCard) => {
        if (!value.AttributeType) {
          throw new Error(
            "Attribute type must exist for action reference value card attribute",
          );
        }
        amount! +=
          getCardAttribute(gameState, valueTargetCard, value.AttributeType) ??
          0;
      });
      break;
    }
    case "TReferenceValuePlayerAttribute": {
      amount = value.DefaultValue;
      if (!value.Target) {
        throw new Error(
          "Target must exist for action reference value player attribute",
        );
      }
      const targetPlayers = getTargetPlayers(
        gameState,
        value.Target,
        sourceCardID,
        event,
      );
      targetPlayers.forEach((valueTargetPlayerID) => {
        if (!value.AttributeType) {
          throw new Error(
            "Attribute type must exist for action reference value player attribute",
          );
        }

        if (value.AttributeType in RUN_COUNTERS) {
          amount =
            (amount ?? 0) +
            (gameState.players[valueTargetPlayerID].runCounters?.[
              value.AttributeType as RunCounterAttribute
            ] ??
              value.DefaultValue ??
              0);
          return;
        }
        amount =
          (amount ?? 0) +
          (gameState.players[valueTargetPlayerID][
            value.AttributeType as keyof {
              [P in keyof Player as Player[P] extends number
                ? P
                : never]: Player[P];
            }
          ] ?? 0);
      });
      break;
    }
    case "TReferenceValueCardCount": {
      if (!value.Target) {
        throw new Error(
          "Target must exist for action reference value card count",
        );
      }
      const targetCards = getTargetCards(
        gameState,
        value.Target,
        sourceCardID,
        event,
      );
      amount = targetCards.length;
      break;
    }
    case "TReferenceValuePlayerAttributeChange": {
      if (event && event instanceof PlayerAttributeChangedEvent) {
        amount = event.newValue - event.oldValue;
      } else {
        throw new Error(
          "TReferenceValuePlayerAttributeChange requires a PlayerAttributeChangedEvent to be passed",
        );
      }
      break;
    }
    case "TReferenceValueCardTagCount": {
      if (!value.Target) {
        throw new Error(
          "Target must exist for action reference value card tag count",
        );
      }
      const targetCards = getTargetCards(
        gameState,
        value.Target,
        sourceCardID,
        event,
      );
      const foundTags = new Set<string>();
      targetCards.forEach((targetCard) => {
        const card =
          gameState.players[targetCard.playerIdx].board[targetCard.cardIdx];
        if (card.tags) {
          card.tags.forEach((tag) => foundTags.add(tag));
        }
      });
      amount = foundTags.size;
      break;
    }
    default:
      console.warn(`Unsupported value type: ${value.$type}`);
      throw new Error(`Unsupported value type: ${value.$type}`);
      return 0;
  }

  // Apply modifiers if present
  if (amount != null && value.Modifier != null) {
    const modifierValue = getActionValue(
      gameState,
      value.Modifier.Value,
      sourceCardID,
      event,
    );
    if (modifierValue === null || modifierValue === undefined) {
      throw new Error(
        "Modifier value is null or undefined for action reference value card attribute",
      );
    }
    if (value.Modifier.ModifyMode === "Multiply") {
      amount *= modifierValue;
      if (value.Modifier.ShouldRound) {
        amount =
          amount > 0 && amount < 1
            ? 1
            : Math.sign(amount) * Math.round(Math.abs(amount));
      }
    }
  }

  return amount || 0;
}
