import type { GameState, RunCounterAttribute } from "./engine2";
import { RunCounterChangedEvent } from "./events";

export const RUN_COUNTERS: Readonly<Record<RunCounterAttribute, string>> = {
  Custom_3: "Gold Gained",
  Custom_4: "Weapons Bought",
  Custom_5: "Fights Won",
  Custom_6: "Fights Lost",
  Custom_7: "Monster Fights Lost",
  Custom_8: "Player Fights Lost",
  Custom_9: "Reagents Transformed",
};

export function addRunCounter(
  state: GameState,
  playerIdx: number,
  attribute: RunCounterAttribute,
  amount: number,
): void {
  const player = state.players[playerIdx];
  player.runCounters ??= {};
  const previous = player.runCounters[attribute] ?? 0;
  player.runCounters[attribute] = previous + amount;
  state.eventBus.emit(
    new RunCounterChangedEvent(
      playerIdx,
      attribute,
      previous,
      previous + amount,
    ),
  );
}
