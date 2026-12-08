import { describe, expect, test } from "vitest";
import oracle from "./fixtures/combat-oracle.json";
import { loadCatalog } from "../headless/catalog";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";
import { Engine2 } from "../engine/engine2/engine2";
import {
  createReferenceBattle,
  runReferenceBattle,
} from "../headless/conformance";
import {
  ApplyAttributeDraftsCommand,
  DamagePlayerCommand,
  SnapshotAttributesCommand,
} from "../engine/engine2/commands";
import { processBurn, processPoisonAndRegen } from "../engine/engine2/eventBus";
import {
  calculateCooldownAdvance,
  REFERENCE_COMBAT_RULES,
} from "../engine/engine2/combatRules";

const catalog = loadCatalog();

function emptyCombat() {
  return new Engine2({
    ...getInitialGameState2(catalog.cards, catalog.encounters, [
      { type: "player", health: 100, cards: [] },
      { type: "player", health: 100, cards: [] },
    ]),
    combatRules: REFERENCE_COMBAT_RULES,
  }).getGameState();
}

describe("original DLL differential mechanics", () => {
  test.each(oracle.cases)("$id, three consecutive transitions", (fixture) => {
    const state = emptyCombat();
    Object.assign(state.players[0], fixture.initial);
    for (const expected of fixture.steps) {
      new SnapshotAttributesCommand().execute(state);
      if (fixture.kind === "burn") processBurn(state);
      else if (fixture.kind === "damage") {
        new DamagePlayerCommand([0], fixture.amount, null, "sandstorm").execute(
          state,
        );
      } else processPoisonAndRegen(state);
      new ApplyAttributeDraftsCommand().execute(state);
      expect(state.players[0], fixture.id).toMatchObject(expected);
    }
  });

  test.each(oracle.cooldowns)("$id", (fixture) => {
    expect(calculateCooldownAdvance(fixture)).toBe(fixture.advance);
  });

  test.each(oracle.battles)("autonomous battle: $input.id", (fixture) => {
    const engine = createReferenceBattle(catalog, fixture.input);
    const result = runReferenceBattle(engine);
    const actual = result.trace;
    const mismatch = actual.findIndex(
      (frame, index) =>
        JSON.stringify(frame) !== JSON.stringify(fixture.trace[index]),
    );
    if (mismatch >= 0)
      expect(actual[mismatch], `first divergent frame ${mismatch}`).toEqual(
        fixture.trace[mismatch],
      );
    expect(actual).toHaveLength(fixture.trace.length);
    expect(actual.at(-1)!.players).toEqual(fixture.final);
    expect(result.terminated).toBe(true);
    expect(engine.getGameState().winner).toBe(
      fixture.playerZeroWon ? "Enemy" : "Player",
    );
  });
});
