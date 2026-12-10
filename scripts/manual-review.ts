import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadCatalog } from "../src/headless/catalog";
import { createBoardCardFromId } from "../src/engine/GameState";
import { getInitialGameState2 } from "../src/engine/engine2/engine2Adapter";
import {
  Engine2,
  type BoardCard,
  type GameState,
} from "../src/engine/engine2/engine2";
import {
  CONFIRMED_COMBAT_RULES,
  REFERENCE_COMBAT_RULES,
  type CombatRules,
} from "../src/engine/engine2/combatRules";
import { getCardAttribute } from "../src/engine/engine2/getAttribute";
import {
  ApplyAttributeDraftsCommand,
  ChargeCardCommand,
  ModifyCardAttributeCommand,
  DisableCardCommand,
  FireCardCommand,
  RemoveCardCommand,
  SnapshotAttributesCommand,
  TransformCardCommand,
  type Command,
} from "../src/engine/engine2/commands";
import { CommandFactory } from "../src/engine/engine2/CommandFactory";
import {
  CardPerformedFreezeEvent,
  CardPerformedSlowEvent,
  GameFightStartedEvent,
} from "../src/engine/engine2/events";
import { triggerReadyCard } from "../src/engine/engine2/eventBus";
import {
  ActionType,
  AttributeType,
  Operation,
  SourceType,
  TargetSection,
  TriggerType,
  ValueType,
} from "../src/types/cardTypes";

const catalog = loadCatalog();
const output = resolve("artifacts/manual-review");
mkdirSync(output, { recursive: true });
const location = { playerIdx: 0, cardIdx: 0, location: "board" as const };

function weapon(attributes: Partial<Record<AttributeType, number>> = {}) {
  const template = catalog.byName.get("Fang")!;
  const card = createBoardCardFromId(
    catalog.cards,
    template.Id,
    template.StartingTier,
    null,
    {
      DamageAmount: 20,
      CooldownMax: 1000,
      CritChance: 0,
      Lifesteal: 0,
      Multicast: 1,
      ...attributes,
    },
  );
  card.Abilities = structuredClone(card.Abilities);
  card.Auras = {};
  return card;
}

function auraSource(): BoardCard {
  const card = weapon();
  card.Abilities = {};
  card.CooldownMax = undefined;
  const aura = structuredClone(catalog.byName.get("Anchor")!.Auras["2"]);
  aura.Action.Value = { $type: ValueType.TFixedValue, Value: 10 };
  aura.Action.Operation = Operation.Add;
  aura.Action.Target = {
    $type: SourceType.TTargetCardSection,
    TargetSection: TargetSection.SelfHand,
    ExcludeSelf: true,
    Conditions: null,
  };
  card.Auras = { [aura.Id]: aura };
  return card;
}

function transaction(state: GameState, command: Command) {
  new SnapshotAttributesCommand().execute(state);
  command.execute(state);
  new ApplyAttributeDraftsCommand().execute(state);
}

function forceUse(state: GameState) {
  const command = CommandFactory.createFromAction(
    {
      $type: ActionType.TActionCardForceUse,
      Target: { $type: SourceType.TTargetCardSelf, Conditions: null },
    },
    location,
    state,
    new GameFightStartedEvent(),
  );
  if (!command) throw new Error("Missing force-use command");
  transaction(state, command);
}

interface Experiment {
  id: string;
  setup: string;
  question: string;
  cards: () => BoardCard[];
  initial?: (state: GameState) => void;
  intervention?: {
    time: number;
    description: string;
    apply: (state: GameState) => void;
  };
  duration?: number;
  rules?: Readonly<CombatRules>;
}

const experiments: Experiment[] = [
  {
    id: "lifesteal-shield",
    setup:
      "我方 50/200 HP；对方 1000 HP、30 护盾；20 伤害、100% 吸血，仅观察第一次攻击。",
    question: "20 点伤害全部由护盾承受时，我方是否仍应恢复 20 HP？",
    cards: () => [weapon({ Lifesteal: 100 })],
    initial: (state) => {
      state.players[0].Health = 50;
      state.players[1].Shield = 30;
    },
  },
  {
    id: "lifesteal-overkill",
    setup: "我方 50/200 HP；对方仅 5 HP、无盾；20 伤害、100% 吸血。",
    question: "打掉对方最后 5 HP 时，应恢复 20 HP，还是只恢复 5 HP？",
    cards: () => [weapon({ Lifesteal: 100 })],
    initial: (state) => {
      state.players[0].Health = 50;
      state.players[1].Health = 5;
    },
  },
  ...[1, 3].map(
    (ammo): Experiment => ({
      id: `multicast-ammo${ammo}`,
      setup: `20 伤害、1 秒冷却、总计 3 次施放；初始弹药 ${ammo}/${ammo}；观察到 1.60 秒，未到第二轮冷却。`,
      question: "一次多重施放应消耗几发弹药？弹药不足是否截断本轮剩余施放？",
      cards: () => [weapon({ Multicast: 3, Ammo: ammo, AmmoMax: ammo })],
    }),
  ),
  {
    id: "force-empty",
    setup: "20 伤害、1 秒冷却，弹药 0/3；0.25 秒注入一次强制使用自身的动作。",
    question: "强制使用能否绕过空弹药，造成伤害但弹药保持为零？",
    cards: () => [weapon({ Ammo: 0, AmmoMax: 3 })],
    intervention: {
      time: 250,
      description: "强制使用空弹药武器",
      apply: forceUse,
    },
    duration: 600,
  },
  {
    id: "force-frozen",
    setup: "20 伤害、1 秒冷却，开战冻结 2 秒；0.25 秒注入一次强制使用动作。",
    question: "被冻结时，强制使用是否仍应造成伤害？",
    cards: () => [weapon({ Freeze: 2000 })],
    intervention: {
      time: 250,
      description: "强制使用冻结武器",
      apply: forceUse,
    },
    duration: 600,
  },
  {
    id: "charge-overflow",
    rules: CONFIRMED_COMBAT_RULES,
    setup: "20 伤害、1 秒冷却；运行到 0.50 秒时，额外注入 2500ms 充能。",
    question:
      "溢出充能是否应连续产生多次使用？应立即执行、逐帧执行，还是只使用一次并清空溢出？",
    cards: () => [weapon()],
    intervention: {
      time: 500,
      description: "充能 +2500ms",
      apply: (state) =>
        transaction(state, new ChargeCardCommand(location, [location], 2500)),
    },
  },
  {
    id: "charge-empty",
    rules: CONFIRMED_COMBAT_RULES,
    setup: "20 伤害、1 秒冷却，弹药 0/3；0.50 秒时注入 2500ms 充能。",
    question: "空弹药物品是否保留充能？能否在未装填时产生使用或伤害？",
    cards: () => [weapon({ Ammo: 0, AmmoMax: 3 })],
    intervention: {
      time: 500,
      description: "为空弹药武器充能 +2500ms",
      apply: (state) =>
        transaction(state, new ChargeCardCommand(location, [location], 2500)),
    },
  },
  {
    id: "disable-pending",
    setup:
      "20 伤害、1 秒冷却；0.95 秒已产生开火事件、伤害仍在队列中，此时禁用来源。",
    question: "来源被禁用后，已经排队但尚未执行的伤害应保留还是取消？",
    cards: () => [weapon()],
    intervention: {
      time: 950,
      description: "禁用刚产生使用的武器",
      apply: (state) => {
        if (
          state.players[1].Health !== 1000 ||
          state.eventBus.getStats().events["card:fired"] !== 1
        )
          throw new Error(
            "Pending-effect experiment was not injected before damage execution",
          );
        new DisableCardCommand([location]).execute(state);
      },
    },
  },
  ...["disable", "remove"].map(
    (operation): Experiment => ({
      id: `aura-${operation}`,
      rules: CONFIRMED_COMBAT_RULES,
      setup:
        "武器基础伤害 20；第二个物品提供 +10 伤害光环；0.50 秒时" +
        (operation === "disable" ? "禁用" : "直接移除") +
        "光环来源。",
      question:
        operation === "disable"
          ? "战斗中摧毁光环来源后，是否应停止其被动光环？此实验仅直接设置 isDisabled，不包含完整摧毁事件链。"
          : "来源移除后，光环是否应立即撤销，后续攻击变回 20？此实验不验证摧毁事件链。",
      cards: () => [weapon(), auraSource()],
      intervention: {
        time: 500,
        description:
          operation === "disable"
            ? "禁用光环来源"
            : "直接移除光环来源（不是摧毁）",
        apply: (state) => {
          const source = { ...location, cardIdx: 1 };
          if (operation === "disable")
            new DisableCardCommand([source]).execute(state);
          else new RemoveCardCommand(source).execute(state);
        },
      },
    }),
  ),
  {
    id: "crit-reload",
    rules: CONFIRMED_COMBAT_RULES,
    setup:
      "Revolver 保留实际暴击装填能力；伤害改为 20、冷却 1 秒、暴击 100%、弹药 1/1、装填量 2。",
    question:
      "最后一发暴击时，应先扣弹药再装填，还是先装填再扣弹药？下一轮是否仍能开火？",
    cards: () => {
      const template = catalog.byName.get("Revolver")!;
      const card = createBoardCardFromId(
        catalog.cards,
        template.Id,
        template.StartingTier,
        null,
        {
          DamageAmount: 20,
          CooldownMax: 1000,
          CritChance: 100,
          Ammo: 1,
          AmmoMax: 1,
          ReloadAmount: 2,
        },
      );
      card.Abilities = structuredClone(card.Abilities);
      return [card];
    },
    duration: 2600,
  },
  {
    id: "multicast-timed",
    rules: CONFIRMED_COMBAT_RULES,
    setup:
      "20 伤害、1 秒冷却、弹药 1/1、多重释放 3；观察 250ms 间隔及整轮只扣一发。",
    question: "按用户确认的新多重施法时序复测。",
    cards: () => [weapon({ Ammo: 1, AmmoMax: 1, Multicast: 3 })],
  },
  {
    id: "same-frame-use",
    rules: CONFIRMED_COMBAT_RULES,
    setup: "t=250ms 将冷却补满，先正常使用，再注入两次强制使用；弹药 3/3。",
    question: "同一时刻应允许三次使用扳机。",
    cards: () => [weapon({ Ammo: 3, AmmoMax: 3 })],
    intervention: {
      time: 250,
      description: "正常使用＋同帧两次强制使用",
      apply: (state) =>
        transaction(state, {
          execute: (current) => {
            new ModifyCardAttributeCommand(location, "tick", 1000).execute(
              current,
            );
            triggerReadyCard(current, location);
            new FireCardCommand(location, undefined, true).execute(current);
            new FireCardCommand(location, undefined, true).execute(current);
          },
        }),
    },
    duration: 600,
  },
  {
    id: "charge-queue-channels",
    rules: CONFIRMED_COMBAT_RULES,
    setup:
      "同一 B 有缓速充能、冻结充能两条能力；t=250ms 触发两次缓速通道和一次冻结通道。",
    question: "B 的不同通道应同刻结算，同通道的第二次等待 250ms。",
    cards: () => {
      const source = weapon({ ChargeAmount: 1000, ChargeTargets: 1 });
      source.CooldownMax = undefined;
      const model = Object.values(source.Abilities)[0];
      source.Abilities = {};
      for (const trigger of [
        TriggerType.TTriggerOnCardPerformedSlow,
        TriggerType.TTriggerOnCardPerformedFreeze,
      ]) {
        const ability = structuredClone(model);
        ability.Id = `review:${trigger}`;
        ability.Trigger = {
          $type: trigger,
          Subject: { $type: SourceType.TTargetCardSelf, Conditions: null },
        };
        ability.Prerequisites = null;
        ability.Action = {
          $type: ActionType.TActionCardCharge,
          Target: {
            $type: SourceType.TTargetCardSection,
            TargetSection: TargetSection.SelfHand,
            ExcludeSelf: true,
            Conditions: null,
          },
        };
        source.Abilities[ability.Id] = ability;
      }
      return [weapon({ CooldownMax: 10000 }), source];
    },
    intervention: {
      time: 250,
      description: "同一物品的两条通道触发",
      apply: (state) =>
        transaction(state, {
          execute: (current) => {
            new ModifyCardAttributeCommand(location, "tick", 0).execute(
              current,
            );
            for (const Event of [
              CardPerformedSlowEvent,
              CardPerformedSlowEvent,
              CardPerformedFreezeEvent,
            ]) {
              current.eventBus.emit(
                new Event({ ...location, cardIdx: 1 }, [location], 1000),
              );
            }
          },
        }),
    },
    duration: 600,
  },
  {
    id: "transform-reset",
    rules: CONFIRMED_COMBAT_RULES,
    setup:
      "带加速／缓速／冻结、强化伤害和弹药的 Fang，在 t=250ms 变成全新 Revolver；不测试变形结果的随机抽取。",
    question:
      "仅继承三种状态时长，清空原冷却、属性增益和充能队列，采用新物品初始弹药。",
    cards: () => [
      weapon({
        Haste: 2000,
        Slow: 1500,
        Freeze: 2000,
        DamageAmount: 999,
        Ammo: 1,
        AmmoMax: 3,
      }),
    ],
    intervention: {
      time: 250,
      description: "注入两次充能后变成 Revolver",
      apply: (state) =>
        transaction(state, {
          execute: (current) => {
            new ChargeCardCommand(location, [location], 1000).execute(current);
            new ChargeCardCommand(location, [location], 1000).execute(current);
            new TransformCardCommand(
              location,
              catalog.byName.get("Revolver")!.Id,
            ).execute(current);
          },
        }),
    },
    duration: 600,
  },
  ...["parallel", "frozen", "empty"].map(
    (kind): Experiment => ({
      id: `charge-queue-${kind}`,
      rules: CONFIRMED_COMBAT_RULES,
      setup:
        kind === "parallel"
          ? "t=250ms 清零 A 的冷却进度，B 对 A 充能两次 1 秒、C 充能一次 1 秒。自然冷却仍正常推进。"
          : `t=250ms 给${kind === "frozen" ? "冻结" : "空弹药"}的 A 注入 B 的九次 1 秒充能：立即消费一次，剩余八次自行排队消费。`,
      question: "按用户确认的分来源 250ms 调度规则复测。",
      cards: () => {
        const target = weapon(
          kind === "parallel"
            ? { CooldownMax: 10000 }
            : kind === "frozen"
              ? { Freeze: 2300 }
              : { Ammo: 0, AmmoMax: 3 },
        );
        const sources = [weapon(), weapon()];
        for (const source of sources) {
          source.Abilities = {};
          source.CooldownMax = undefined;
        }
        return [target, ...sources];
      },
      intervention: {
        time: 250,
        description: "注入多来源／连续充能效果",
        apply: (state) => {
          transaction(
            state,
            new ModifyCardAttributeCommand(location, "tick", 0),
          );
          const sources =
            kind === "parallel" ? [1, 1, 2] : Array<number>(9).fill(1);
          for (const sourceIdx of sources) {
            transaction(
              state,
              new ChargeCardCommand(
                { ...location, cardIdx: sourceIdx },
                [location],
                1000,
              ),
            );
          }
        },
      },
      duration: kind === "parallel" ? 600 : 2400,
    }),
  ),
];

function observe(state: GameState) {
  return {
    time: state.tick,
    players: state.players.map((player, playerIdx) => ({
      health: player.Health,
      shield: player.Shield,
      cards: player.board.map((card, cardIdx) => ({
        index: cardIdx,
        name: card.Localization.Title.Text,
        tick: card.tick,
        cooldown: card.CooldownMax ?? null,
        haste: card.Haste,
        slow: card.Slow,
        damage: getCardAttribute(
          state,
          { playerIdx, cardIdx, location: "board" },
          AttributeType.DamageAmount,
        ),
        ammo: card.Ammo ?? null,
        frozen: card.Freeze,
        disabled: card.isDisabled,
        pendingUses: card.internalCommandQueue.length,
        pendingCharges: state.eventBus.getPendingChargeCount(card.uuid),
      })),
    })),
  };
}

const results = experiments.map((experiment) => {
  const state = getInitialGameState2(
    catalog.cards,
    catalog.encounters,
    [
      { type: "player", health: 200, cards: [] },
      { type: "player", health: 1000, cards: [] },
    ],
    1,
  );
  state.combatRules = experiment.rules ?? REFERENCE_COMBAT_RULES;
  state.sandstormStartTick = 1000000;
  state.players[0].board = experiment.cards();
  experiment.initial?.(state);
  const engine = new Engine2(state);
  engine.getGameState().eventBus.configureLogging(true, 20000);
  const initial = observe(engine.getGameState());
  const trace = [initial];
  let interventionObservation = null;
  engine.advance(0);
  trace.push(observe(engine.getGameState()));
  while (
    engine.getGameState().isPlaying &&
    engine.getGameState().tick < (experiment.duration ?? 1600)
  ) {
    engine.advance(1);
    if (engine.getGameState().tick === experiment.intervention?.time) {
      const before = observe(engine.getGameState());
      experiment.intervention.apply(engine.getGameState());
      interventionObservation = {
        before,
        after: observe(engine.getGameState()),
      };
    }
    trace.push(observe(engine.getGameState()));
  }
  const current = engine.getGameState();
  const events = current.eventBus
    .getUnifiedLog()
    .filter(
      (entry) =>
        entry.type === "event" &&
        ![
          "game:tick",
          "card:attributeChanged",
          "player:attributeChanged",
        ].includes(entry.name ?? ""),
    );
  return {
    id: experiment.id,
    rules: current.combatRules,
    setup: experiment.setup,
    question: experiment.question,
    intervention: experiment.intervention
      ? {
          time: experiment.intervention.time,
          description: experiment.intervention.description,
        }
      : null,
    interventionObservation,
    evidence: "TypeScript execution; not a human-confirmed game rule",
    initial,
    final: observe(current),
    stats: current.eventBus.getStats(),
    events,
    trace,
  };
});

const nativePath = resolve(output, "native-reference.json");
const native = existsSync(nativePath)
  ? JSON.parse(readFileSync(nativePath, "utf8"))
  : null;
const nativeComparisons = results.flatMap((result) => {
  const reference = native?.results.find(
    (entry: { id: string }) => entry.id === result.id,
  );
  if (!reference) return [];
  const firstMismatch = reference.trace.find(
    (frame: { time: number; health: number[]; shield: number[] }) => {
      const actual = result.trace.findLast(
        (entry) => entry.time === frame.time,
      );
      return (
        !actual ||
        actual.players.some(
          (player, index) =>
            player.health !== frame.health[index] ||
            player.shield !== frame.shield[index],
        )
      );
    },
  );
  return [
    {
      id: result.id,
      comparedFields: ["Health", "Shield"],
      playerTraceMatches: !firstMismatch,
      firstMismatch: firstMismatch ?? null,
      nativeCardEvents: reference.cardEvents,
    },
  ];
});
writeFileSync(
  resolve(output, "results.json"),
  JSON.stringify(
    {
      seed: 1,
      results,
      native,
      nativeComparisons,
    },
    null,
    2,
  ) + "\n",
);
const lines = [
  "# 人工复核实验：用户确认后的复测",
  "",
  "使用人为属性和注入动作隔离机制；没有把观察到的输出写成正确性断言。P0=我方，P1=对方。",
  "",
];
const confirmedRules: Record<string, string> = {
  "multicast-ammo1":
    "用户已确认：整轮多重释放只消耗一发弹药，不因本轮弹药耗尽而截断。",
  "multicast-ammo3": "用户已确认：整轮多重释放只消耗一发弹药。",
  "force-empty": "用户已确认：强制使用不能绕过空弹药。",
  "force-frozen": "用户已确认：强制使用不能绕过冻结。",
  "charge-overflow":
    "用户已确认：单次溢出丢弃；不同来源可同刻结算，同源每 250ms 一次，目标待结算总容量为 8。",
  "charge-empty":
    "用户已确认：空弹药物品是充能的末位合法目标；队列持续消费，冷却最多保持满进度，等待装填。",
  "disable-pending":
    "用户已认可此前结果：来源 isDisabled 后，未结算伤害取消；不代表完整摧毁事件链已验证。",
  "crit-reload": "用户已确认：最后一发暴击允许装填，并继续循环。",
  "aura-disable":
    "用户已确认：摧毁后立即撤销光环；本例复测 isDisabled 后光环不再参与属性计算。",
  "aura-remove": "物理移除的内部对照，不代表完整摧毁事件链。",
  "multicast-timed":
    "用户已确认：首次立即，后续多重施法间隔 250ms，整轮消耗一发弹药。",
  "same-frame-use":
    "用户已确认：强制使用没有内部 CD，可以与正常使用在同一帧触发。",
  "charge-queue-channels": "用户已确认：同一物品的缓速和冻结通道是独立来源。",
  "transform-reset":
    "用户已确认：变形仅继承加速／缓速／冻结，原进度、弹药、增益和待结算效果不继承。",
  "charge-queue-parallel":
    "复测：B 第一次和 C 第一次同刻消费，B 第二次在 250ms 后消费。",
  "charge-queue-frozen":
    "复测：冻结不暂停队列；达到满冷却后继续消费的充能被浪费，解冻后使用。",
  "charge-queue-empty":
    "复测：空弹药不暂停队列；消费完毕后保持空弹药、满冷却。",
};
for (const result of results) {
  const review = confirmedRules[result.id] ?? `待判断：${result.question}`;
  lines.push(`## ${result.id}`, "", result.setup, "", review, "", "```text");
  const comparison = nativeComparisons.find((entry) => entry.id === result.id);
  if (comparison)
    lines.push(
      `独立 DLL 玩家生命／护盾轨迹对照：${comparison.playerTraceMatches ? "一致" : "存在差异"}；首个差异：${JSON.stringify(comparison.firstMismatch)}`,
    );
  if (result.intervention)
    lines.push(
      `t=${result.intervention.time}ms 注入：${result.intervention.description}`,
    );
  for (const entry of result.events) {
    if (
      [
        "card:fired",
        "card:itemused",
        "player:lifestealheal",
        "card:reloaded",
        "card:performedReload",
        "card:disabled",
        "card:removed",
        "card:critted",
        "card:performedCharge",
      ].includes(entry.name ?? "")
    )
      lines.push(
        `t=${entry.simulationTime}ms ${entry.name}: ${entry.description}`,
      );
  }
  lines.push(
    `初始：${JSON.stringify(result.initial.players)}`,
    `最终：${JSON.stringify(result.final.players)}`,
    "```",
    "",
  );
  console.log(
    `[${result.id}] ${JSON.stringify(result.final.players)}\n  ${review}`,
  );
  if (
    result.id.startsWith("charge-queue-") ||
    ["multicast-timed", "same-frame-use"].includes(result.id)
  ) {
    for (const event of result.events.filter((entry) =>
      ["card:performedCharge", "card:fired"].includes(entry.name),
    )) {
      if (event.name === "card:performedCharge") {
        const source = event.data?.sourceCardID as {
          playerIdx: number;
          cardIdx: number;
        };
        console.log(
          `  t=${event.simulationTime}ms P${source.playerIdx}[${source.cardIdx}] -> A 充能 ${event.data?.amount}ms`,
        );
      } else {
        console.log(`  t=${event.simulationTime}ms A 触发使用`);
      }
    }
  }
  if (result.id === "transform-reset")
    console.log(JSON.stringify(result.interventionObservation));
}
writeFileSync(resolve(output, "review.zh-CN.md"), lines.join("\n"));
console.log(`Saved ${results.length} experiments to ${output}`);
