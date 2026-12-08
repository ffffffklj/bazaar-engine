import type { Cards } from "../types/cardTypes.ts";
import type {
  EncounterDays,
  FlattenedEncounter,
} from "../types/encounterTypes.ts";
import { CARDS_VERSION } from "./constants.ts";
import ValidSkillIds from "../../public/json/ValidSkillIds.json";
import ValidItemIds from "../../public/json/ValidItemIds.json";

export async function genCardsAndEncounters(): Promise<{
  Cards: Cards;
  Encounters: EncounterDays;
}> {
  const cards = (await import("../../public/json/cards.json")).default as Cards;
  const encounters = (
    await import("../../public/json/monsterEncounterDays.json")
  ).default as EncounterDays;
  return {
    Cards: {
      ...cards,
      [CARDS_VERSION]: cards[CARDS_VERSION].filter(
        (card) =>
          ValidSkillIds.includes(card.Id) || ValidItemIds.includes(card.Id),
      ),
    },
    Encounters: encounters,
  };
}

export function getCardId(cardName: string, Cards: Cards): string {
  const card = Cards[CARDS_VERSION].find(
    (card) => card.Localization.Title.Text === cardName,
  );
  if (!card) {
    throw new Error(`Card "${cardName}" not found`);
  }
  return card.Id;
}

export function getFlattenedEncounters(
  Encounters: EncounterDays,
): Array<FlattenedEncounter> {
  return Encounters.data
    .map((data) => {
      return data.groups
        .map((day) => {
          return day.map((group) => ({
            name: group.cardName,
            card: { cardName: group.cardName, cardId: group.cardId },
            day: Number(data.day),
          }));
        })
        .flat();
    })
    .flat();
}
