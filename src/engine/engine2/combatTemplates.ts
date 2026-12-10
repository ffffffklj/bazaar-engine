import { createBoardCardFromId } from "../GameState";
import type { BoardCard, GameState } from "./engine2";
import type { Cards, Enchantments } from "../../types/cardTypes";
import { AttributeType } from "../../types/cardTypes";
import type { Tier } from "../../types/shared";
import { CARDS_VERSION } from "../../lib/constants";
import legacy from "../../../public/json/cards.json";
import official from "./data/official-run-counters.json";
import flying from "./data/official-flying.json";
import { resolveCombatRules } from "./combatRules";

const legacyCatalog = legacy as unknown as Cards;
const officialCards = [...official.cards, ...flying.cards];
const officialCatalog = {
  [CARDS_VERSION]: officialCards,
} as unknown as Cards;
const officialIds = new Set(officialCards.map((card) => card.Id));

export function withOfficialFlyingTemplates(catalog: Cards): Cards {
  const replacements = new Map(flying.cards.map((card) => [card.Id, card]));
  const combined = new Map(
    catalog[CARDS_VERSION].map((card) => [card.Id, card]),
  );
  for (const [cardId, card] of replacements)
    combined.set(cardId, card as unknown as Cards[string][number]);
  return { ...catalog, [CARDS_VERSION]: [...combined.values()] };
}

export function createCombatCard(
  state: GameState,
  cardId: string,
  tier?: Tier,
  enchantment: keyof Enchantments | null = null,
): BoardCard {
  const catalog =
    resolveCombatRules(state.combatRules).queuedCharges &&
    officialIds.has(cardId)
      ? officialCatalog
      : legacyCatalog;
  const template = catalog[CARDS_VERSION].find((entry) => entry.Id === cardId);
  if (!template || (tier && !template.Tiers?.[tier]))
    throw new Error(
      `Invalid transform template or tier: ${cardId}:${tier ?? "default"}`,
    );
  const card = createBoardCardFromId(catalog, cardId, tier, enchantment);
  card.officialCounterTemplate = catalog === officialCatalog;
  card.Abilities = structuredClone(card.Abilities);
  card.Auras = structuredClone(card.Auras);
  return card;
}

export function useOfficialCounterTemplate(
  state: GameState,
  card: BoardCard,
): void {
  if (
    !resolveCombatRules(state.combatRules).queuedCharges ||
    !officialIds.has(card.card.Id) ||
    card.officialCounterTemplate
  )
    return;
  const baseline = createBoardCardFromId(
    { [CARDS_VERSION]: [card.card] },
    card.card.Id,
    card.tier,
    card.Enchantment,
  );
  const replacement = createCombatCard(
    state,
    card.card.Id,
    card.tier,
    card.Enchantment,
  );
  for (const attribute of Object.values(AttributeType)) {
    const current = card[attribute];
    if (
      current !== undefined &&
      baseline[attribute] !== undefined &&
      replacement[attribute] !== undefined
    ) {
      replacement[attribute] =
        replacement[attribute]! + current - baseline[attribute]!;
    } else if (current !== baseline[attribute])
      replacement[attribute] = current;
  }
  Object.assign(card, {
    ...replacement,
    uuid: card.uuid,
    tick: card.tick,
    tags: card.tags,
    Enchantment: card.Enchantment,
    isDisabled: card.isDisabled,
    registeredTriggers: card.registeredTriggers,
    internalCommandQueue: card.internalCommandQueue,
    internalCommandQueueCooldown: card.internalCommandQueueCooldown,
  });
}
