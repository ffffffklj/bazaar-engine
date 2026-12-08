import { fork, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  writeFileSync,
  appendFileSync,
  readFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { loadCatalog } from "../src/headless/catalog";
import { auditScenarios, demoScenarios } from "../src/headless/scenarios";
import type { BattleSpec } from "../src/headless/session";

type Result = {
  id: string;
  category: string;
  status: string;
  elapsedMs: number;
  error?: string;
  warnings: Record<string, number>;
  initial?: import("../src/headless/session").BattleObservation;
  observation?: import("../src/headless/session").BattleObservation;
  stats?: {
    events: Record<string, number>;
    commands: Record<string, number>;
    droppedLogEntries: number;
  };
  logs?: import("../src/engine/engine2/engine2").LogEntry[];
};

const mode = process.argv[2] ?? "demo";
if (!["demo", "audit"].includes(mode))
  throw new Error("Usage: headless.ts demo|audit [--full]");
const full = process.argv.includes("--full");
const catalog = loadCatalog();
const demo = demoScenarios(catalog);
const specs =
  mode === "demo" ? demo : [...auditScenarios(catalog, full), ...demo];
const root = resolve(
  "artifacts",
  mode === "audit" && full ? "audit-full" : mode,
);
mkdirSync(root, { recursive: true });
const rowsPath = resolve(root, "results.jsonl");
writeFileSync(rowsPath, "");
const results: Result[] = [];
const workers = mode === "demo" ? 1 : 4;
let cursor = 0;
const started = performance.now();

function printResult(result: Result) {
  const state = result.observation;
  console.log(
    `[${result.id}] ${result.status} ${result.elapsedMs.toFixed(1)}ms${state ? ` simulated=${(state.tick / 1000).toFixed(1)}s winner=${state.winner}` : ""}`,
  );
  if (result.initial) {
    result.initial.players.forEach((player, index) => {
      console.log(
        `  P${index} HP=${player.health} board=${player.board.map((card) => `${card.name}[${card.tier}]`).join(", ") || "empty"}`,
      );
    });
  }
  const seen = new Set<string>();
  for (const entry of result.logs ?? []) {
    if (
      entry.type !== "event" ||
      [
        "game:tick",
        "game:fightStarted",
        "card:attributeChanged",
        "player:attributeChanged",
        "card:fired",
        "card:itemused",
      ].includes(entry.name) ||
      seen.has(entry.name)
    )
      continue;
    seen.add(entry.name);
    console.log(
      `  t=${(entry.step / 10).toFixed(1)}s ${entry.name}: ${entry.description}`,
    );
    if (seen.size === 9) break;
  }
  if (state)
    console.log(
      `  final ${state.players.map((player, index) => `P${index}:HP=${player.health},shield=${player.shield},burn=${player.burn},poison=${player.poison},regen=${player.regen}`).join(" | ")}`,
    );
  for (const [warning, count] of Object.entries(result.warnings ?? {}).slice(
    0,
    2,
  ))
    console.log(`  WARNING ×${count}: ${warning}`);
  if (result.error) console.log(`  ERROR: ${result.error}`);
}

function poolSlot(): Promise<void> {
  return new Promise((done) => {
    let finished = false;
    let startupFailures = 0;
    let pending: BattleSpec | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let worker = spawn();
    function store(result: Result) {
      results.push(result);
      appendFileSync(rowsPath, `${JSON.stringify(result)}\n`);
      if (mode === "demo") printResult(result);
      else if (results.length % 250 === 0)
        console.log(`progress ${results.length}/${specs.length}`);
    }
    function next() {
      pending = specs[cursor++];
      if (!pending) {
        finished = true;
        worker.kill();
        done();
        return;
      }
      worker.send({ spec: pending, trace: mode === "demo" });
      timer = setTimeout(() => {
        if (!pending) return;
        store({
          id: pending.id,
          category: pending.category,
          status: "timeout",
          elapsedMs: 4000,
          warnings: {},
        });
        pending = undefined;
        worker.kill("SIGKILL");
      }, 4000);
    }
    function spawn() {
      const child = fork(resolve("scripts/battle-worker.ts"), [], {
        execArgv: ["--import", "tsx"],
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      let stderr = "";
      const startupTimer = setTimeout(() => child.kill("SIGKILL"), 30000);
      child.stderr?.on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-2000);
      });
      child.on("message", (message: Result & { ready?: boolean }) => {
        if (message.ready) {
          startupFailures = 0;
          clearTimeout(startupTimer);
          next();
          return;
        }
        if (timer) clearTimeout(timer);
        store(message);
        pending = undefined;
        next();
      });
      child.on("error", (error) => {
        console.error(error);
        child.kill();
      });
      child.on("exit", () => {
        clearTimeout(startupTimer);
        if (timer) clearTimeout(timer);
        if (finished) return;
        if (pending) {
          store({
            id: pending.id,
            category: pending.category,
            status: "error",
            error: `Worker exited: ${stderr}`,
            elapsedMs: 0,
            warnings: {},
          });
          pending = undefined;
        }
        if (!pending && stderr) startupFailures++;
        if (startupFailures >= 3) {
          finished = true;
          console.error(stderr);
          process.exitCode = 1;
          done();
          return;
        }
        worker = spawn();
      });
      return child;
    }
  });
}

async function main() {
  console.log(
    `Bazaar headless ${mode}${full ? " --full" : ""}: catalog=${catalog.version}, items=${catalog.entries.filter((entry) => catalog.itemIds.has(entry.Id)).length}, skills=${catalog.entries.filter((entry) => catalog.skillIds.has(entry.Id)).length}, monsters=${catalog.monsters.length}, cases=${specs.length}`,
  );
  await Promise.all(Array.from({ length: workers }, poolSlot));
  const statuses: Record<string, number> = {};
  const categories: Record<string, Record<string, number>> = {};
  const warnings: Record<string, number> = {};
  const events: Record<string, number> = {};
  for (const result of results) {
    statuses[result.status] = (statuses[result.status] ?? 0) + 1;
    categories[result.category] ??= {};
    categories[result.category][result.status] =
      (categories[result.category][result.status] ?? 0) + 1;
    for (const [name, count] of Object.entries(result.warnings ?? {}))
      warnings[name] = (warnings[name] ?? 0) + count;
    for (const [name, count] of Object.entries(result.stats?.events ?? {}))
      events[name] = (events[name] ?? 0) + count;
  }
  const summary = {
    upstreamCommit: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    catalogVersion: catalog.version,
    catalogSha256: createHash("sha256")
      .update(readFileSync("public/json/cards.json"))
      .digest("hex"),
    mode,
    full,
    total: results.length,
    planned: specs.length,
    statuses,
    categories,
    warningCases: results.filter(
      (result) => Object.keys(result.warnings ?? {}).length,
    ).length,
    warnings,
    events,
    durationMs: performance.now() - started,
    failures: results
      .filter((result) => result.status !== "completed")
      .map(({ id, status, error }) => ({ id, status, error })),
    interpretation:
      "Execution coverage only; not verified parity with the official game. No shop/event/day progression simulator is supplied by this repository.",
  };
  writeFileSync(
    resolve(root, "summary.json"),
    JSON.stringify(summary, null, 2),
  );
  console.log(
    `SUMMARY ${JSON.stringify({ total: summary.total, statuses, warningCases: summary.warningCases, durationSeconds: (summary.durationMs / 1000).toFixed(1) })}`,
  );
  console.log(`Reports: ${root}`);
  if (summary.total !== summary.planned) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
