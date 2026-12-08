import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Card, Cards } from "../types/cardTypes";
import type { EncounterDays } from "../types/encounterTypes";
import type { PlayerCardConfig } from "../engine/GameState";
import { CARDS_VERSION } from "../lib/constants";

export function loadCatalog(root = process.cwd()) {
  const read = (name: string) =>
    JSON.parse(readFileSync(resolve(root, "public/json", name), "utf8"));
  const cards = read("cards.json") as Cards;
  const encounters = read("monsterEncounterDays.json") as EncounterDays;
  const itemIds = new Set<string>(read("ValidItemIds.json"));
  const skillIds = new Set<string>(read("ValidSkillIds.json"));
  const entries = cards[CARDS_VERSION].filter(
    (card) => itemIds.has(card.Id) || skillIds.has(card.Id),
  );
  const monsters = encounters.data.flatMap((day) =>
    day.groups.flatMap((group) =>
      group.map((monster) => ({
        name: monster.cardName,
        day: day.day,
      })),
    ),
  );
  const byId = new Map(cards[CARDS_VERSION].map((card) => [card.Id, card]));
  const byName = new Map(
    entries.map((card) => [card.Localization.Title.Text, card]),
  );
  return {
    version: CARDS_VERSION,
    cards,
    encounters,
    entries,
    itemIds,
    skillIds,
    monsters,
    byId,
    byName,
  };
}

export type Catalog = ReturnType<typeof loadCatalog>;

export function namedCard(
  catalog: Catalog,
  name: string,
  options: Omit<PlayerCardConfig, "cardId"> = {},
): PlayerCardConfig {
  const card = catalog.byName.get(name);
  if (!card) throw new Error(`Unknown card name: ${name}`);
  return { cardId: card.Id, ...options };
}

export function declaredActions(card: Card): string[] {
  return [
    ...new Set(
      Object.values(card.Abilities).map((ability) => ability.Action.$type),
    ),
  ];
}
