# 无界面战斗接口

本仓库只维护战斗模拟，不再包含旧 Next.js 网页、浏览器 Worker、React 数据 Hook 或 IndexedDB 缓存。
正确性证据以 COMBAT_CONFORMANCE.zh-CN.md 为准，历史执行扫描不是规则正确率。

## 入口

在仓库根目录安装依赖后执行：

```bash
pnpm combat-check
pnpm demo
pnpm run audit
pnpm run audit --full
pnpm test:verified
pnpm typecheck
```

- combat-check：649 个参考／机制／接口测试，加上 42 场战斗对照；结果位于 artifacts/combat-conformance/。
- demo：分类演示，输出结果、事件与受限日志，位于 artifacts/demo/。
- audit：物品、技能、怪物的执行扫描；--full 扩大品级／附魔组合。报错和警告保留，这不是官方一致性验证。
- pnpm test：全部现有测试，仍保留已知失败；不能以 test:verified 的通过率代替全仓结果。

工作区原有 ../run-bazaar.sh 的 combat-check、demo、audit --full 入口继续有效；report 现在生成当前参考比较，不再输出旧扫描结论。

## BattleSession

实现位于 src/headless/session.ts：

- BattleSpec 输入双方棋盘、技能、初始属性、随机种子及可选 combatRules、runCounters、transformChoices；累计数和显式变形结果配置见 TRANSFORM_RULES.zh-CN.md。
- advance(ticks) 按引擎时间步推进，支持分段调用。
- observe() 返回纯数据观测，包括玩家状态、物品品级／附魔／标签和有效属性；不含随机数状态或待执行队列，不是完整内部状态。
- run() 返回观测、胜者、terminated、truncated、事件／命令计数和观测指纹；指纹不是完整内部状态哈希。
- snapshot/restore/fork 保存初始配置和推进位置，以同种子重放；不是常数时间深拷贝，成本随重放长度增长，需要相同代码、数据和规则。
- EventBus.configureLogging() 可以关闭日志或限制条数，计数继续；日志截断与战斗时间截断不同。

`BattleSession` 未指定规则时使用 `CONFIRMED_COMBAT_RULES`，启用用户确认的分来源 250ms 队列调度及充能规则。参考对照显式使用 `REFERENCE_COMBAT_RULES`；直接构造 `Engine2` 未指定规则时仍保留历史 `UPSTREAM_COMBAT_RULES`。配置和限制见 `CHARGE_RULES.zh-CN.md`。

## 数据与参考来源

运行时仍使用 public/json/ 下的 cards.json、monsterEncounterDays.json、ValidItemIds.json、ValidSkillIds.json 四个文件。
loadCatalog() 提供完整目录与筛选后的物品／技能；旧测试使用的 genCardsAndEncounters() 保留相同筛选语义，只移除浏览器逻辑。
读取本地数据不依赖网络，不会自动下载或覆盖数据。

当前确认规则对 7 件累计计数受益物品补用 `src/engine/engine2/data/official-run-counters.json` 的官方模板；该摘要随仓库提供，不需要读取上一级目录。`observe()` 同时返回双方各自的 `runCounters`。

DLL 参考结果存放于 src/tests/fixtures/combat-oracle.json，与运行日志分开。重新生成夹具的工具和原始 DLL 仍在工作区旁边的 bazaar-client-analysis/，不打包进本仓库。

## 历史扫描

旧版曾执行 9032 例，其中 8819 例结束、213 例报错；这只是当时的执行记录，不是当前正确性指标。
旧产物仍在本机 artifacts/，不作为当前机制状态的依据。旧报告生成器已移除，避免输出“复活尚未发生”等过时结论。
