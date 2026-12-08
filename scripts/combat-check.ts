import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadCatalog } from "../src/headless/catalog";
import {
  createReferenceBattle,
  runReferenceBattle,
} from "../src/headless/conformance";
import type oracleType from "../src/tests/fixtures/combat-oracle.json";

const root = process.cwd();
const output = resolve(root, "artifacts/combat-conformance");
mkdirSync(output, { recursive: true });
const oraclePath = resolve(root, "src/tests/fixtures/combat-oracle.json");
const oracle = JSON.parse(
  readFileSync(oraclePath, "utf8"),
) as typeof oracleType;
const assemblyPath = resolve(
  root,
  "../bazaar-client-analysis/extracted/The Bazaar/TheBazaar_Data/Managed/BazaarBattleService.dll",
);
const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
if (
  existsSync(assemblyPath) &&
  hash(readFileSync(assemblyPath)) !== oracle.source.sha256
) {
  throw new Error(
    "Reference DLL hash differs from the golden fixture source; regenerate and review the oracle",
  );
}
const catalog = loadCatalog(root);
const logs: string[] = [];
const results = oracle.battles.map((fixture) => {
  const engine = createReferenceBattle(catalog, fixture.input);
  engine.getGameState().eventBus.configureLogging(true, 20000);
  const actual = runReferenceBattle(engine);
  const firstDivergentFrame = actual.trace.findIndex(
    (frame, index) =>
      JSON.stringify(frame) !== JSON.stringify(fixture.trace[index]),
  );
  const passed =
    actual.terminated &&
    firstDivergentFrame === -1 &&
    actual.trace.length === fixture.trace.length &&
    JSON.stringify(actual.trace.at(-1)!.players) ===
      JSON.stringify(fixture.final) &&
    actual.winner === (fixture.playerZeroWon ? "Enemy" : "Player");
  const line = `[${passed ? "PASS" : "FAIL"}] ${fixture.input.id}: frames=${actual.trace.length}, end=${actual.trace.at(-1)!.time}ms, winner=${actual.winner}`;
  console.log(line);
  logs.push(line);
  writeFileSync(
    resolve(output, `${fixture.input.id}.json`),
    JSON.stringify({
      input: fixture.input,
      actual,
      expected: { trace: fixture.trace, final: fixture.final },
      passed,
      firstDivergentFrame,
    }) + "\n",
  );
  if (fixture.input.id === "weapon-plus-reactive-skill") {
    for (const event of engine
      .getGameState()
      .eventBus.getUnifiedLog()
      .filter((entry) => entry.name === "player:attributeChanged")) {
      const line = `  t=${((event.simulationTime ?? 0) / 1000).toFixed(2)} ${event.description}`;
      console.log(line);
      logs.push(line);
    }
  }
  return {
    id: fixture.input.id,
    passed,
    frames: actual.trace.length,
    firstDivergentFrame,
    traceSha256: hash(JSON.stringify(actual.trace)),
  };
});
const summary = {
  schema: 1,
  reference: oracle.source,
  fixtureSha256: hash(readFileSync(oraclePath)),
  comparedFields: ["Health", "Shield", "Joy", "Poison", "Burn", "HealthRegen"],
  comparedTerminalFields: [
    "winner",
    "terminated",
    "frameCount",
    "finalPlayerAttributes",
  ],
  wholeCombatParityEstablished: false,
  remaining: [
    "full card and queued-effect state traces",
    "random generator and draw consumption parity",
    "transformation and spawn resolution",
    "destruction lifecycle",
    "enchantment, tag and dynamic aura combinations",
    "multicast, critical-hit and lifesteal cross-reference traces",
  ],
  passed: results.filter((result) => result.passed).length,
  failed: results.filter((result) => !result.passed).length,
  framesCompared: results.reduce((total, result) => total + result.frames, 0),
  results,
};
writeFileSync(
  resolve(output, "summary.json"),
  JSON.stringify(summary, null, 2) + "\n",
);
writeFileSync(resolve(output, "trace.log"), logs.join("\n") + "\n");
console.log(
  `Battle differential check: ${summary.passed}/${results.length}, ${summary.framesCompared} player-state frames; whole-combat parity is not yet established.`,
);
if (summary.failed > 0) process.exitCode = 1;
