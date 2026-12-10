import { loadCatalog } from "../src/headless/catalog";
import { createBoardCardFromId } from "../src/engine/GameState";
import { getInitialGameState2 } from "../src/engine/engine2/engine2Adapter";
import { CONFIRMED_COMBAT_RULES } from "../src/engine/engine2/combatRules";
import {
  ApplyAttributeDraftsCommand,
  DamagePlayerCommand,
  SnapshotAttributesCommand,
} from "../src/engine/engine2/commands";
import { PlayerLifestealHealEvent } from "../src/engine/engine2/events";

const catalog = loadCatalog();
const template = catalog.byName.get("Fang")!;
const cases = [
  {
    name: "普通命中",
    shield: 0,
    joy: 0,
    enemyHealth: 1000,
    health: 500,
    damage: 100,
  },
  {
    name: "全额护盾抵挡",
    shield: 200,
    joy: 0,
    enemyHealth: 1000,
    health: 500,
    damage: 100,
  },
  {
    name: "全额Joy抵挡",
    shield: 0,
    joy: 200,
    enemyHealth: 1000,
    health: 500,
    damage: 100,
  },
  {
    name: "过量击杀",
    shield: 0,
    joy: 0,
    enemyHealth: 30,
    health: 500,
    damage: 100,
  },
  {
    name: "自身满血",
    shield: 0,
    joy: 0,
    enemyHealth: 1000,
    health: 1000,
    damage: 100,
  },
  {
    name: "暴击后伤害200",
    shield: 0,
    joy: 0,
    enemyHealth: 1000,
    health: 500,
    damage: 200,
  },
];

console.log(
  "以下仅为当前自制引擎输出，尚未确认为正确游戏规则。吸血比例统一为100%。最后一例直接输入暴击后的伤害，不测试暴击抽样。",
);
for (const scenario of cases) {
  const state = getInitialGameState2(catalog.cards, catalog.encounters, [
    { type: "player", health: 1000, cards: [] },
    { type: "player", health: 1000, cards: [] },
  ]);
  state.combatRules = CONFIRMED_COMBAT_RULES;
  state.players[0].board = [
    createBoardCardFromId(
      catalog.cards,
      template.Id,
      template.StartingTier,
      null,
      { Lifesteal: 100 },
    ),
  ];
  state.players[0].Health = scenario.health;
  state.players[1].Health = scenario.enemyHealth;
  state.players[1].Shield = scenario.shield;
  state.players[1].Joy = scenario.joy;
  const events: string[] = [];
  state.eventBus.on(PlayerLifestealHealEvent, (_current, event) => {
    events.push(event.getDescription());
  });
  new SnapshotAttributesCommand().execute(state);
  new DamagePlayerCommand([1], scenario.damage, {
    playerIdx: 0,
    cardIdx: 0,
    location: "board",
  }).execute(state);
  new ApplyAttributeDraftsCommand().execute(state);
  console.log(
    JSON.stringify({
      case: scenario.name,
      damage: scenario.damage,
      attackerHealth: `${scenario.health} -> ${state.players[0].Health}`,
      defenderHealth: `${scenario.enemyHealth} -> ${state.players[1].Health}`,
      defenderShield: `${scenario.shield} -> ${state.players[1].Shield}`,
      defenderJoy: `${scenario.joy} -> ${state.players[1].Joy}`,
      lifestealEvents: events,
    }),
  );
}
