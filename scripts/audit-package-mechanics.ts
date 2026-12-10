import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

interface PackageAbility {
  Trigger?: { $type?: string };
  Action?: { $type?: string };
}

interface PackageCard {
  Id: string;
  Localization?: {
    Title?: { Text?: string };
    Tooltips?: Array<{ Content?: { Text?: string } }>;
  };
  Abilities?: Record<string, PackageAbility>;
}

interface DeclarationEntry {
  occurrences: number;
  declaredInEngine: boolean;
  examples: Array<{ cardId: string; name: string; abilityId: string }>;
}

const input = resolve(
  process.argv[2] ?? "../bazaar-client-analysis/data/cards.ndjson",
);
const output = resolve(
  process.argv[3] ?? "artifacts/manual-review/package-mechanics-audit.json",
);
const cards = readFileSync(input, "utf8")
  .split(/\r?\n/)
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line) as PackageCard);
const factory = readFileSync("src/engine/engine2/CommandFactory.ts", "utf8");
const triggerMap = readFileSync("src/engine/engine2/triggerToEvent.ts", "utf8");
const declaredActions = new Set(
  [...factory.matchAll(/\[ActionType\.(\w+)\]:/g)].map((match) => match[1]),
);
const declaredTriggers = new Set(
  [...triggerMap.matchAll(/\b(TTrigger\w+):/g)].map((match) => match[1]),
);
const actions: Record<string, DeclarationEntry> = {};
const triggers: Record<string, DeclarationEntry> = {};

function register(
  entries: Record<string, DeclarationEntry>,
  declared: Set<string>,
  type: string | undefined,
  card: PackageCard,
  abilityId: string,
) {
  if (!type) return;
  const entry = (entries[type] ??= {
    occurrences: 0,
    declaredInEngine: declared.has(type),
    examples: [],
  });
  entry.occurrences++;
  if (entry.examples.length < 8)
    entry.examples.push({
      cardId: card.Id,
      name: card.Localization?.Title?.Text ?? card.Id,
      abilityId,
    });
}

for (const card of cards)
  for (const [abilityId, ability] of Object.entries(card.Abilities ?? {})) {
    register(actions, declaredActions, ability.Action?.$type, card, abilityId);
    register(
      triggers,
      declaredTriggers,
      ability.Trigger?.$type,
      card,
      abilityId,
    );
  }

const report = {
  input,
  records: cards.length,
  scope:
    "Top-level Abilities only; includes combat and non-combat records. Counts are ability records, not unique cards. Nested triggers/actions, enchantments and auras are not expanded. Declarations are not proof of implementation correctness or current playability.",
  ignoredMechanisms: ["Joy"],
  actions,
  triggers,
  flyingExamples: cards
    .filter((card) =>
      [
        "Air-Pressure Rifle",
        "Paper Airplane",
        "Airplane Glue",
        "Launch Pad",
      ].includes(card.Localization?.Title?.Text ?? ""),
    )
    .map((card) => ({
      cardId: card.Id,
      name: card.Localization?.Title?.Text,
      tooltips: card.Localization?.Tooltips?.map(
        (tooltip) => tooltip.Content?.Text,
      ),
      abilities: card.Abilities,
    })),
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Package records: ${cards.length}; report: ${output}`);
for (const [category, entries] of Object.entries({ actions, triggers }))
  for (const [type, entry] of Object.entries(entries))
    if (!entry.declaredInEngine)
      console.log(
        `${category}: ${type}: ${entry.occurrences} ability records; ${entry.examples.map((example) => example.name).join(", ")}`,
      );
