import { describe, expect, test } from "vitest";
import { loadCatalog } from "../headless/catalog";
import { demoScenarios } from "../headless/scenarios";
import { BattleSession } from "../headless/session";
import { Engine2 } from "../engine/engine2/engine2";
import { getInitialGameState2 } from "../engine/engine2/engine2Adapter";

const catalog = loadCatalog();
const spec = demoScenarios(catalog)[0];
const createEngine = () =>
  new Engine2(
    getInitialGameState2(
      catalog.cards,
      catalog.encounters,
      structuredClone(spec.configs),
      spec.seed,
    ),
  );

describe("headless battle interface", () => {
  test("seeded runs reproduce observations and event counts", () => {
    const stochastic = structuredClone(spec);
    stochastic.configs[1].cards![0].attributeOverrides = { CritChance: 50 };
    const first = new BattleSession(catalog, stochastic).run();
    const second = new BattleSession(catalog, stochastic).run();
    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.stats).toEqual(second.stats);
    expect(first.logs).toEqual([]);
    expect(new BattleSession(catalog, stochastic, true).run().fingerprint).toBe(
      first.fingerprint,
    );
    const outcomes = [1, 2, 3, 4].map(
      (seed) =>
        new BattleSession(catalog, { ...stochastic, seed }).run().fingerprint,
    );
    expect(new Set(outcomes).size).toBeGreaterThan(1);
  });

  test("history-free execution matches legacy replay execution", () => {
    const legacy = createEngine();
    const fast = createEngine();
    legacy.run(1200);
    fast.runFinal(1200);
    const summarize = (engine: Engine2) => ({
      tick: engine.getGameState().tick,
      winner: engine.getGameState().winner,
      health: engine.getGameState().players.map((player) => player.Health),
      stats: engine.getGameState().eventBus.getStats(),
    });
    expect(summarize(fast)).toEqual(summarize(legacy));
  });

  test("segmented advance equals continuous advance", () => {
    const segmented = new BattleSession(catalog, spec);
    const continuous = new BattleSession(catalog, spec);
    segmented.advance(30);
    segmented.advance(40);
    expect(segmented.observe()).toEqual(continuous.advance(70));
  });

  test("fight start is emitted once even with repeated zero advances", () => {
    const engine = createEngine();
    engine.advance(0);
    engine.advance(0);
    engine.runFinal(20);
    expect(
      engine.getGameState().eventBus.getStats().events["game:fightStarted"],
    ).toBe(1);
  });

  test("snapshots before start and after start preserve position", () => {
    const session = new BattleSession(catalog, spec);
    const initial = session.observe();
    const snapshot = session.snapshot();
    session.advance(50);
    expect(session.restore(snapshot)).toEqual(initial);
    session.advance(0);
    const started = session.snapshot();
    const observation = session.observe();
    session.advance(10);
    expect(session.restore(started)).toEqual(observation);
  });

  test("midfight forks replay independently without state aliasing", () => {
    const session = new BattleSession(catalog, spec);
    session.advance(60);
    const snapshot = session.snapshot();
    const fork = session.fork();
    expect(fork.observe()).toEqual(session.observe());
    fork.advance(30);
    expect(session.snapshot()).toEqual(snapshot);
    expect(session.advance(30)).toEqual(fork.observe());
    expect(session.run().fingerprint).toBe(fork.run().fingerprint);
  });

  test("observations and live tags do not mutate the catalog", () => {
    const session = new BattleSession(catalog, spec);
    const observation = session.observe();
    observation.players[0].health = -1;
    observation.players[0].board[0].tags.push("TEST");
    expect(session.observe().players[0].health).toBe(1200);
    expect(session.observe().players[0].board[0].tags).not.toContain("TEST");
    const engine = createEngine();
    const card = engine.getGameState().players[0].board[0];
    card.tags.push("TEST");
    expect(catalog.byId.get(card.card.Id)?.Tags).not.toContain("TEST");
  });

  test("time limit truncation differs from terminal combat", () => {
    const session = new BattleSession(catalog, spec);
    expect(session.run(1)).toMatchObject({
      terminated: false,
      truncated: true,
    });
    expect(session.run(1200)).toMatchObject({
      terminated: true,
      truncated: false,
    });
  });

  test("bounded logging retains counters while dropping entries", () => {
    const engine = createEngine();
    engine.getGameState().eventBus.configureLogging(true, 5);
    engine.runFinal(100);
    expect(engine.getGameState().eventBus.getUnifiedLog()).toHaveLength(5);
    expect(
      engine.getGameState().eventBus.getStats().droppedLogEntries,
    ).toBeGreaterThan(0);
  });

  test.each([-1, 0.5, NaN, Infinity])(
    "rejects invalid tick count %s",
    (ticks) => {
      expect(() => new BattleSession(catalog, spec).advance(ticks)).toThrow(
        RangeError,
      );
    },
  );

  test("rejects incompatible snapshots", () => {
    const session = new BattleSession(catalog, spec);
    expect(() =>
      session.restore({ ...session.snapshot(), version: "unknown" }),
    ).toThrow("Incompatible");
    expect(() =>
      session.restore({ ...session.snapshot(), elapsedTicks: -1 }),
    ).toThrow("Invalid");
  });

  test("monster lookup respects day rather than silently selecting another day", () => {
    const monster = catalog.monsters[0];
    expect(() =>
      getInitialGameState2(catalog.cards, catalog.encounters, [
        { type: "monster", name: monster.name, day: -1 },
        { type: "player", health: 1000 },
      ]),
    ).toThrow("Can't find a monster");
  });

  test("event encounters retain their nonnumeric day and legacy NaN callers still work", () => {
    const monster = catalog.monsters.find((entry) => entry.day === "event")!;
    for (const day of ["event", NaN]) {
      expect(() =>
        getInitialGameState2(catalog.cards, catalog.encounters, [
          { type: "monster", name: monster.name, day },
          { type: "player", health: 1000 },
        ]),
      ).not.toThrow();
    }
  });
});
