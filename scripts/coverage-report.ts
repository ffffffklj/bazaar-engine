import { readFileSync, writeFileSync } from "node:fs";

type Row = {
  id: string;
  category: string;
  status: string;
  error?: string;
  logs?: { type: string; name: string; step: number; description: string }[];
  stats?: { events: Record<string, number> };
};
const readRows = (path: string): Row[] =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const summary = JSON.parse(
  readFileSync("artifacts/audit-full/summary.json", "utf8"),
);
const audit = readRows("artifacts/audit-full/results.jsonl");
const demos = readRows("artifacts/demo/results.jsonl");
const errors: Record<string, number> = {};
for (const row of audit) {
  if (row.error) errors[row.error] = (errors[row.error] ?? 0) + 1;
}
const selected = [
  ["直接伤害", "direct-damage", "player:damaged"],
  ["护盾与相邻联动", "shield-and-adjacency", "player:shieldApplied"],
  ["充能", "shield-and-adjacency", "card:performedCharge"],
  ["灼烧", "burn", "card:performedBurn"],
  ["中毒", "poison-haste-synergy", "card:performedPoison"],
  ["加速", "poison-haste-synergy", "card:performedHaste"],
  ["冻结", "freeze", "card:performedFreeze"],
  ["减速", "slow", "card:performedSlow"],
  ["治疗", "healing", "player:healed"],
  ["再生", "regen", "card:performedRegen"],
  ["装弹", "ammo-reload", "card:reloaded"],
  ["暴击", "critical", "card:critted"],
  ["吸血", "lifesteal", "player:lifestealheal"],
  ["禁用", "disable", "card:disabled"],
  ["移除（并非完整摧毁语义）", "destroy", "card:removed"],
  ["移除/添加变更", "random-enchantment", "card:added"],
];
const lines = [
  "# 本机 Bazaar 引擎执行覆盖报告",
  "",
  `来源提交：${summary.upstreamCommit}；数据：${summary.catalogVersion}；Node：${summary.node}；平台：${summary.platform}。`,
  `计划/执行 ${summary.planned}/${summary.total} 例，状态：${JSON.stringify(summary.statuses)}；有警告 ${summary.warningCases} 例。`,
  "这仅说明特定输入可以运行，不证明与官方规则一致，也不代表所有触发条件和组合均已覆盖。",
  "",
  "## 分类",
  "",
  "| 分类 | 已结束 | 报错 |",
  "| --- | ---: | ---: |",
  ...Object.entries(summary.categories).map(([name, counts]) => {
    const values = counts as Record<string, number>;
    return `| ${name} | ${values.completed ?? 0} | ${values.error ?? 0} |`;
  }),
  "",
  "## 实际事件摘录",
  "",
  "引擎原生日志：Enemy=P0，Player=P1。以下时间是模拟时间，不是运行耗时。",
  "",
  "```text",
];
for (const [label, id, event] of selected) {
  const row = demos.find((entry) => entry.id === id);
  const entry = row?.logs?.find(
    (log) => log.type === "event" && log.name === event,
  );
  lines.push(
    entry
      ? `[${label}] t=${(entry.step / 10).toFixed(1)}s ${entry.description}`
      : `[${label}] 未在限量日志中找到；事件计数=${row?.stats?.events[event] ?? 0}`,
  );
}
const fired = (id: string) =>
  demos.find((row) => row.id === id)?.stats?.events["card:fired"] ?? 0;
lines.push(
  `[多重施放对照] Multicast=3 时双方总触发 ${fired("multicast")} 次，普通 Bronze Fang 对照 ${fired("tier-Bronze")} 次。`,
);
lines.push(
  "```",
  "",
  "## 报错归类",
  "",
  "```json",
  JSON.stringify(errors, null, 2),
  "```",
  "",
  "## 上游警告",
  "",
  "```json",
  JSON.stringify(summary.warnings, null, 2),
  "```",
  "",
  "## 尚未证实或缺失的机制",
  "",
  "- 复活：Life Preserver 在低血量致死案例中未发生治疗，不能视为已支持。",
  "- 摧毁：目前走移除替代路径，缺失完整摧毁事件与相关触发链。",
  "- 开日升级、服务端生成物品：战斗演示没有触发开日流程；不能据此宣称支持。",
  "- 变形及部分相关触发器、特定目标解析会抛出异常，见上表。",
  "- 装备出售/购买、商店刷新、事件选择、天数推进没有完整模拟器。",
  "- 11 种 Fang 附魔和其他物品附魔被枚举执行；不是所有品级×附魔×局面笛卡尔积。",
  "- 演示包含人为属性覆盖，用于单独测试机制，不表示自然可获得的局面。",
  "- trace 最多保留 2000 条日志；统计计数继续累积，日志截断与战斗超时截断是不同概念。",
  "",
);
writeFileSync("artifacts/coverage.md", lines.join("\n"));
console.log(
  lines
    .slice(lines.indexOf("```text") + 1, lines.indexOf("## 报错归类") - 2)
    .join("\n"),
);
