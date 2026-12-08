import type { PlayerCardConfig, PlayerConfig } from "../engine/GameState";
import { AttributeType } from "../types/cardTypes";
import { Tier } from "../types/shared";
import { namedCard, type Catalog } from "./catalog";
import type { BattleSpec } from "./session";

export function demoScenarios(catalog: Catalog): BattleSpec[] {
  const card = (name: string, options: Omit<PlayerCardConfig, "cardId"> = {}) =>
    namedCard(catalog, name, options);
  const opponent: PlayerConfig = {
    type: "player",
    health: 1200,
    cards: [
      card("Fang", {
        tier: Tier.Gold,
        attributeOverrides: { DamageAmount: 25 },
      }),
    ],
  };
  const make = (
    id: string,
    cards: PlayerCardConfig[],
    options: Partial<PlayerConfig> = {},
  ): BattleSpec => ({
    id,
    category: "demo",
    seed: 42,
    configs: [
      structuredClone(opponent),
      { type: "player", health: 1200, cards, ...options },
    ],
  });
  const scenarios = [
    make("direct-damage", [
      card("Fang", { tier: Tier.Diamond }),
      card("Cannon"),
    ]),
    make("shield-and-adjacency", [
      card("Fang"),
      card("Duct Tape"),
      card("Harmadillo"),
    ]),
    make("burn", [card("Lighter"), card("Matchbox"), card("Fang")]),
    make("poison-haste-synergy", [
      card("Jellyfish"),
      card("Pufferfish"),
      card("Stopwatch"),
      card("Fang"),
    ]),
    make("freeze", [card("Snow Globe"), card("Ice Cream Truck"), card("Fang")]),
    make("slow", [card("Clamera"), card("Fang")]),
    make("healing", [card("Bandages"), card("Fang")]),
    make("regen", [card("Thurible"), card("Fang")]),
    make("ammo-reload", [card("Musket"), card("Revolver"), card("Holsters")]),
    make("charge", [card("Electric Eels"), card("Fang")]),
    make("critical", [
      card("Fang", {
        attributeOverrides: { CritChance: 100, DamageAmount: 30 },
      }),
    ]),
    make("lifesteal", [
      card("Fang", {
        attributeOverrides: { Lifesteal: 100, DamageAmount: 30 },
      }),
    ]),
    make("multicast", [card("Fang", { attributeOverrides: { Multicast: 3 } })]),
    make("disable", [card("Harpoon"), card("Fang")]),
    make("destroy", [
      card("Candy Mail", {
        attributeOverrides: { CooldownMax: 1000, AmmoMax: 1 },
      }),
      card("Fang"),
    ]),
    make("revive", [card("Life Preserver"), card("Fang")], { health: 50 }),
    make("economy-attributes", [card("Lion Cane"), card("Fang")], {
      gold: 100,
      income: 10,
    }),
    make("skill-and-aura", [card("Fang"), card("Revolver")], {
      skills: [{ cardId: card("Gunner").cardId }],
    }),
    make("server-generated-spawn", [card("Fishing Net"), card("Fang")]),
    make("upgrade-trigger", [card("Wrench"), card("Fang")]),
    make("random-enchantment", [card("Laboratory"), card("Fang")]),
  ];
  scenarios.push({
    id: "sandstorm",
    category: "demo",
    seed: 42,
    configs: [
      { type: "player", health: 300 },
      { type: "player", health: 300 },
    ],
  });
  for (const tier of ["Bronze", "Silver", "Gold", "Diamond"] as Tier[]) {
    scenarios.push(make(`tier-${tier}`, [card("Fang", { tier })]));
  }
  const fang = catalog.byName.get("Fang")!;
  for (const enchantment of Object.keys(fang.Enchantments ?? {})) {
    scenarios.push(
      make(`enchantment-${enchantment}`, [
        card("Fang", {
          tier: Tier.Diamond,
          enchantment: enchantment as PlayerCardConfig["enchantment"],
        }),
      ]),
    );
  }
  const heroes = [
    ...new Set(catalog.entries.flatMap((entry) => entry.Heroes)),
  ].sort();
  for (const hero of heroes) {
    const chosen: PlayerCardConfig[] = [];
    let slots = 0;
    for (const entry of catalog.entries) {
      if (!catalog.itemIds.has(entry.Id) || !entry.Heroes.includes(hero))
        continue;
      const size = { Small: 1, Medium: 2, Large: 3 }[entry.Size] ?? 0;
      if (size === 0 || slots + size > 8) continue;
      chosen.push({ cardId: entry.Id });
      slots += size;
      if (chosen.length === 4) break;
    }
    scenarios.push(make(`catalog-hero-${hero}`, chosen));
  }
  return scenarios;
}

export function* auditScenarios(
  catalog: Catalog,
  full: boolean,
): Generator<BattleSpec> {
  const fang = namedCard(catalog, "Fang", {
    attributeOverrides: { [AttributeType.DamageAmount]: 20 },
  });
  const opponent: PlayerConfig = { type: "player", health: 600, cards: [fang] };
  for (const entry of catalog.entries) {
    const isItem = catalog.itemIds.has(entry.Id);
    const tiers = full
      ? (Object.keys(entry.Tiers ?? {}) as Tier[])
      : [entry.StartingTier];
    for (const tier of tiers.length ? tiers : [entry.StartingTier]) {
      yield {
        id: `${isItem ? "item" : "skill"}:${entry.Id}:${tier}`,
        category: isItem ? "items-tiers" : "skills-tiers",
        seed: 123,
        configs: [
          opponent,
          {
            type: "player",
            health: 1200,
            cards: isItem ? [{ cardId: entry.Id, tier }, fang] : [fang],
            skills: isItem ? [] : [{ cardId: entry.Id, tier }],
          },
        ],
      };
    }
    if (full && isItem) {
      for (const enchantment of Object.keys(entry.Enchantments ?? {})) {
        yield {
          id: `enchantment:${entry.Id}:${enchantment}`,
          category: "enchantments",
          seed: 123,
          configs: [
            opponent,
            {
              type: "player",
              health: 1200,
              cards: [
                {
                  cardId: entry.Id,
                  enchantment: enchantment as PlayerCardConfig["enchantment"],
                },
                fang,
              ],
            },
          ],
        };
      }
    }
  }
  for (const monster of catalog.monsters) {
    yield {
      id: `monster:${monster.day}:${monster.name}`,
      category: "monsters",
      seed: 123,
      configs: [
        { type: "monster", ...monster },
        {
          type: "player",
          health: 2000,
          cards: [
            namedCard(catalog, "Silk Scarf"),
            namedCard(catalog, "Fang"),
            namedCard(catalog, "Bag of Jewels"),
          ],
        },
      ],
    };
  }
}
