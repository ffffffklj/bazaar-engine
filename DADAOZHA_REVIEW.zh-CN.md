# dadaozha 战斗引擎代码调研

调研日期：2026-12-09。

## 拉取与范围

- 本地目录：`/mnt/sda/SSAI/dadaozha`，位于本仓库之外。
- 上游：`https://github.com/Mybazaar-5/dadaozha`。
- 拉取默认 `main` 分支，浅克隆，审阅提交 `1f71afb6be8b7625c34f4883c2041c2a5b65a47f`，提交时间 `2026-12-09T15:29:34+08:00`。
- 仅静态阅读：没有运行安装器、服务端、客户端补丁、构建脚本或测试，没有修改上游文件。
- 上游 README 声明适配 Steam PTR 客户端。`BazaarCore` 面向 .NET 8，项目引用 SQLite；完整测试工程还引用 `ext/Managed` 的游戏 DLL。没有实际构建，不能把静态兼容性判断当作已运行通过。
- 在审阅提交的跟踪文件中未找到独立的 LICENSE/COPYING 文件。本次没有直接移植源码。

## 总体判断

这不是只有启动器或截图的仓库。它包含独立 C# 战斗模拟器、通用动作执行器、目标和数值求值器、生成查询、光环、棋盘容器、日志及大量测试，是有价值的**第二实现与用例来源**。

但注释里写“官方一致”不等于已经对我们关心的全部轨迹完成独立验证。应按模块拆解，逐项与已确认规则和本地参考轨迹比较，不应整体替换现有 TypeScript 引擎。

## 最值得借鉴的模块

| 优先级 | 模块与入口                                                                                                                                | 借鉴价值                                                                    | 采用边界                                                        |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 高     | `../dadaozha/src/BazaarCore/Engine/ExecutionContext.cs:25`、`../dadaozha/src/BazaarCore/Engine/AbilityExecutor.cs:396`                    | 失效物品仍可被特定事件引用，避免通过修改真实存活状态实现死亡效果            | 已独立实现更窄的 UUID 引用白名单；保持真实失效和光环撤销        |
| 高     | `../dadaozha/src/BazaarCore/Engine/SpawnQueryEngine.cs:194`、`../dadaozha/src/BazaarCore/Engine/SpawnQueryEngine.cs:636`                  | 生成数量、顺序/随机组、ID/目标/查询过滤、品质、重复及继承行为的模块化解释器 | 可指导后续生成子系统；缺失输入数据时不能凭代码恢复合法物品池    |
| 高     | `../dadaozha/src/BazaarCore/Runtime/BoardGrid.cs:8`、`../dadaozha/src/BazaarCore/Runtime/BoardGrid.cs:95`                                 | 显式起始槽位、物品宽度、重叠与重复实例检查，变形替换前的无副作用预检        | 可借鉴物理棋盘不变量；不需要引入它的商店、溢出和整局流程        |
| 高     | `../dadaozha/src/BazaarCore.Tests/OfficialSharedOracle.cs:88`、`../dadaozha/src/BazaarCore.Tests/OfficialSharedOracle.cs:174`             | 把自制运行时对象映射到官方目标、前置条件、数值求值上下文，做小模块差分      | 这些上下文不是整场战斗一致性证明；需要用本机 DLL 单独接通并验证 |
| 中     | `../dadaozha/src/BazaarCore/Combat/CombatEventLog.cs:69`、`../dadaozha/src/BazaarCore/Combat/CombatEventLog.cs:86`                        | 区分动作来源、触发来源和整条执行链，定位递归联动比纯文字日志更容易          | 后续可增补我方事件因果链；不需要照搬 Unity 播放协议             |
| 中     | `../dadaozha/src/BazaarCore/Combat/CombatSimulator.cs:534`、`../dadaozha/src/BazaarCore/Combat/CombatSimulator.cs:548`                    | 光环依赖掩码、脏标记、按事件建立触发索引，减少无谓全盘扫描                  | 先保结算语义，再做性能优化；不能用缓存延后已确认的即时光环撤销  |
| 中     | `../dadaozha/src/BazaarCore.Tests/AmmoAndTransformCombatTests.cs:21`、`../dadaozha/src/BazaarCore.Tests/V12CorePlayerEffectsTests.cs:392` | 补充满弹初始化、战中重算不能补弹、原标签计数、变形与摧毁区分等边界用例      | 用例是候选清单，不因测试名称或注释而自动视作正确预期            |

## 不能直接照搬的规则

| 主题         | 审阅代码的行为                                                                                            | 与我方规则的关系                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 摧毁顺序     | `AbilityExecutor.cs:1770` 附近的 Disable 分支先派发 BeforeDestroyed，再设 IsDisabled                      | 与用户本轮确认的“先失效”不同；不采用                                              |
| 变形继承     | `CardInstance.cs:2243` 复制永久及部分日/小时/战斗属性层与标签；`AbilityExecutor.cs:3589` 默认允许附魔继承 | 与已确认“不继承强化/附魔、只继承加速缓速冻结”的战中变形规则不同；不采用           |
| 空弹药充能   | `CombatSimulator.cs:1428` 在空弹药时直接返回，不接受充能                                                  | 与“唯一有效目标仍可充能、队列继续消费”的规则不同；不采用                          |
| 队列上限     | `CombatSimulator.cs:2060` 普通单能力队列上限 32                                                           | 不是我方“每目标跨来源合计 8 个待消费充能，其他联动不套此上限”的模型，不能直接替换 |
| 同帧触发预算 | `CombatSimulator.cs:63` 的单卡同帧开火上限为 2                                                            | 可能截断已确认的自然使用、多个来源充能和强制使用同刻叠加；不能当正常游戏机制      |
| 其他即时豁免 | `CombatSimulator.cs:2025` 附近让 PlayerEffect、StatGain 与部分 Immediate 能力绕过普通 ICD                 | 全局累计数即时更新与我方一致，但更广的 StatGain 豁免尚不能推广成我方已确认规则    |
| 变形品质默认 | `AbilityExecutor.cs:3576` 默认继承被变形物品品质                                                          | 我方仅确认按具体变形效果指定品质；不拿它替代缺失的生成行为数据                    |

另一个值得检查而未自动移植的点是 `ExecutionContext.cs:37` 的单次施放共享暴击状态。它可以作为多动作暴击一致性的实验方向，但目前不能仅凭这段代码确定所有物品的暴击规则。

## 能否直接补齐隐藏生成池

目前不能。

上游的 `GameDatabaseLoader.cs:86` 直接读取 SQLite 的 `cards.Data` 并解析 JSON；`SpawnQueryEngine.cs:225` 在 `Groups` 为空时直接返回空列表。仓库本身通过 `.gitignore` 排除了 `GameData.db` 与 `ext/`，没有随源码提供可用于补齐我们当前数据的原版生成池。

本轮还重新核查了我们本地**原始数据库**，不是只查看已导出的 NDJSON：

```sql
SELECT count(*), sum(instr(CAST(Data AS TEXT), '"Groups"') > 0)
FROM cards;
```

结果为 `2709|0`。Potion Potion 的原始 `SpawnContext` 也只有 `TSpawnContextQuery` 和数量 2，没有 Groups。说明这里缺的是原始输入，不是换一个解析器就能找回的数据。

可以参考它的查询解释器设计；仍应保持我方显式 `transformChoices`，不能随便从全目录抽牌来冒充恢复了合法生成池。

## 建议后续顺序

1. 确认批量摧毁时“PerformedDestruction”按目标逐次还是按命令整批触发，补齐来源侧联动次数。
2. 扩展官方 Shared DLL 的局部差分工具，优先验证目标选择、属性引用和条件判断。
3. 把棋盘槽位与唯一实例校验加入变形、移除的边界测试。
4. 在拿到真实生成上下文后实现查询解释器，不先猜生成池、品质和重复概率。
5. 正确性稳定后，再参考触发索引、光环脏标记和因果日志设计。
