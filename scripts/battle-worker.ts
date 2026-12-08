import { format } from "node:util";
import { performance } from "node:perf_hooks";
import { loadCatalog } from "../src/headless/catalog";
import { BattleSession, type BattleSpec } from "../src/headless/session";

const catalog = loadCatalog();

process.on("message", (message: { spec: BattleSpec; trace: boolean }) => {
  const started = performance.now();
  const warnings: Record<string, number> = {};
  const originals = {
    warn: console.warn,
    error: console.error,
    log: console.log,
  };
  const capture = (...values: unknown[]) => {
    const text = format(...values).slice(0, 600);
    if (Object.keys(warnings).length < 50 || warnings[text] !== undefined) {
      warnings[text] = (warnings[text] ?? 0) + 1;
    }
  };
  console.warn = capture;
  console.error = capture;
  console.log = capture;
  let result;
  try {
    const session = new BattleSession(catalog, message.spec, message.trace);
    const initial = session.observe();
    const outcome = session.run();
    for (const player of outcome.observation.players) {
      for (const value of [
        player.health,
        player.shield,
        player.burn,
        player.poison,
        player.regen,
      ]) {
        if (!Number.isFinite(value)) throw new Error("Non-finite player state");
      }
      for (const card of player.board) {
        if (
          Object.values(card.attributes).some(
            (value) => !Number.isFinite(value),
          )
        ) {
          throw new Error(`Non-finite card attributes: ${card.name}`);
        }
      }
    }
    result = {
      id: message.spec.id,
      category: message.spec.category,
      status: outcome.terminated ? "completed" : "truncated",
      initial: message.trace ? initial : undefined,
      ...outcome,
    };
  } catch (error) {
    result = {
      id: message.spec.id,
      category: message.spec.category,
      status: "error",
      error: error instanceof Error ? error.message : String(error),
      stack:
        error instanceof Error
          ? error.stack?.split("\n").slice(0, 6).join("\n")
          : undefined,
    };
  } finally {
    Object.assign(console, originals);
  }
  process.send?.({
    ...result,
    warnings,
    elapsedMs: performance.now() - started,
  });
});

process.send?.({ ready: true });
