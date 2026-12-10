import type { BoardCard, CardLocationID, GameState } from "./engine2";
import {
  CardDestroyedEvent,
  CardPerformedDestructionEvent,
  type GameEvent,
} from "./events";
import { findCardLocationByUuid } from "./targeting";

export function getDestructionReferenceState(
  state: GameState,
  event?: GameEvent,
): GameState {
  const references: Array<{ location: CardLocationID; card: BoardCard }> = [];
  if (event instanceof CardDestroyedEvent) {
    references.push({ location: event.targetCardID, card: event.original });
    if (event.destroyedByID && event.destroyedBy)
      references.push({
        location: event.destroyedByID,
        card: event.destroyedBy,
      });
  } else if (event instanceof CardPerformedDestructionEvent) {
    if (event.source)
      references.push({ location: event.sourceCardID, card: event.source });
    event.destroyedCards.forEach((card, index) => {
      references.push({ location: event.targetCardIDs[index], card });
    });
  }
  if (!references.length) return state;
  const disabledReferenceUuids = new Set(state.disabledReferenceUuids);
  const players = state.players.map((player) => ({
    ...player,
    board: [...player.board],
    stash: [...player.stash],
  }));
  for (const reference of references) {
    const location = findCardLocationByUuid(
      state,
      reference.location,
      reference.card.uuid,
    );
    if (!location) continue;
    const current =
      players[location.playerIdx][location.location][location.cardIdx];
    if (!current.isDisabled) continue;
    disabledReferenceUuids.add(reference.card.uuid);
    players[location.playerIdx][location.location][location.cardIdx] = {
      ...reference.card,
      isDisabled: true,
    };
  }
  return { ...state, players, disabledReferenceUuids };
}
