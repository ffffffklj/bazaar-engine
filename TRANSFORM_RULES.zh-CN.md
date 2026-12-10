# 战斗变形与累计计数

更新：2026-12-09。

## 参考来源

- 用户确认的继承、基础模板复制、一变二只算一次、旧 Reagent 身份和不影响自身变形规则。
- 游戏安装包解出的 `GameData.db`：工作区 `../bazaar-client-analysis/data/cards.ndjson`。
- `src/engine/engine2/data/official-run-counters.json` 保留 7 个 `[PlayerAttributes]` 效果定义和 7 个相关物品模板，带原始 NDJSON 的 SHA256；运行不再依赖游戏安装包。
- 官方反编译的 `TActionCardTransform`、变形前后触发器、`TSpawnContextQuery`、`TValueModifier`，位于工作区 `../bazaar-client-analysis/decompiled/BazaarGameShared/`。

这是数据／类型证据与用户规则驱动的机制实现，不是由官方执行器独立生成的变形参考轨迹。

## 官方累计计数器

游戏数据里找到以下 7 个专门的玩家效果。计数归属各自玩家的一局历史，不是双方共用一个数字。

| 玩家属性   | 官方效果名           | 累计内容                       |
| ---------- | -------------------- | ------------------------------ |
| `Custom_3` | Gold Gained          | 获得金币的正向增量；消费不倒扣 |
| `Custom_4` | Weapons Bought       | 购买武器次数                   |
| `Custom_5` | Fights Won           | 战斗胜利次数                   |
| `Custom_6` | Fights Lost          | 战斗失败次数                   |
| `Custom_7` | Monster Fights Lost  | PVE 失败次数                   |
| `Custom_8` | Player Fights Lost   | PVP 失败次数                   |
| `Custom_9` | Reagents Transformed | 旧物品带 Reagent 的变形次数    |

`Custom_0`～`Custom_2` 包含 Bex 事件局部状态，不能把所有 `Custom_*` 都当作通用累计数。`ERunStats` 里的伤害、护盾等统计也不因此接入物品效果。

本次自动记录**金币获得、Reagent 变形**；其余 5 项支持输入 `BattleSpec.runCounters` 并被属性引用读取，没有额外实现购买和整局胜负推进。

累计数独立于受益物品：没有 Retort 也记录 Reagent 变形。Retort、Calcinator、Philosopher's Stone 按自身光环读取 `Custom_9`；Cash Cannon、Monocle、Oinkment 的光环及 Orange Julian 的使用效果读取 `Custom_3`。

在 `CONFIRMED_COMBAT_RULES` 下，上述 7 件物品采用摘要中的官方模板，避免旧的逐次加属性能力和累计光环重复生效。初始显式属性覆盖按相对旧模板的差值迁移一次；新生成物品不迁移旧增益或附魔。其他物品仍使用原目录，这不是全量物品数据升级。旧参考／上游规则不启用迁移。

官方显式 `ShouldRound` 的乘法修饰器按 `TValueModifier.GetRounded` 处理：正小数不足 1 时为 1，其他数值按中点远离零取整。

## 已实现的结算

1. 创建并预检所有结果；无效 ID、品质、空结果和总占格不匹配，在替换前报错。
2. 发出变形前事件，旧物品仍在场。条件匹配旧身份与标签；被变形物品不能响应自身变形。
3. 只继承加速、缓速、冻结剩余时长。清理旧冷却、弹药、增益、监听器、充能、联动及多重施法待执行项。
4. 在原位置换成一个或多个物品，总占格不变。邻居 UUID、状态、物理顺序不变；数组下标允许变化，监听器按 UUID 重定位。
5. 新物品按自身模板初始化冷却、弹药、能力和光环，不重发开战事件。
6. 按旧物品是否带 Reagent 更新累计数；一变二也只累计一次。
7. 发出一次变形后事件，条件继续匹配旧身份，不把新标签当旧标签。新物品不响应自身这次变形。

`TActionCardTransform` 已接通目标选择、`TargetCount`／`TransformTargets`、生成数量检查及上述命令。批量目标固定 UUID，避免一变二后误替换邻居。

## 显式结果与回放

共享 DLL 把生成池 `Groups`、`Behaviors`、`SelectionMethod` 标记为 `BazaarObfuscate`；现有 JSON 只有 `Limit`，不足以恢复全部生成规则。

机制实验用 `BattleSpec.transformChoices` 提供结果，键为 `来源模板ID:触发类型:能力ID`。例如：

```json
{
  "transformChoices": {
    "bef0a78b-b3b4-4e7b-85d3-7c42aca6379f:TTriggerOnCardFired:0": [
      { "cardId": "92e7ab18-a035-43c7-a53c-965aeecbe357", "tier": "Bronze" },
      { "cardId": "92e7ab18-a035-43c7-a53c-965aeecbe357", "tier": "Bronze" }
    ]
  },
  "runCounters": [{ "Custom_3": 17, "Custom_9": 4 }, {}]
}
```

这个例子用两把 Revolver 验证 Potion Potion 一变二的占格、状态和队列交接，**不宣称 Revolver 是合法药水生成结果**。显式结果不验证完整生成池合法性，不抽样生成池；随机目标选择仍受固定种子控制。直接调用工厂不传通道时，键尾为 `:direct`。

同一键的结果固定，每次触发重复使用；未提供结果明确报错，不从全目录随意抽牌。累计数和结果配置随 `snapshot/restore/fork` 保存与重放。

## 验证与已确认时序

`pnpm test:verified` 包含 41 项变形与累计数测试。单独打印实验：

```bash
BAZAAR_TRANSFORM_LOG=1 pnpm exec vitest run src/tests/transform.test.ts
```

覆盖累计收益、新物品读取历史、自身变形排除、旧 Potion 身份、占格、目标数量、固定种子、迁移幂等、前置校验、回放。原充能测试继续验证旧队列清理。

**用户已确认：全局计数器不受排队规则制约。**每次事件成功后立即累计，同一时刻三个 Reagent 分别变形，累计数在该时刻增加 3；不等待 250ms，也不占用充能或联动队列。依赖累计数的光环立即读取新值；其他物品自身的联动动作仍遵循各自调度规则。新增回归覆盖同刻三次变形、Retort 即时收益，以及全部 7 个计数器连续即时更新，推进 250ms 后不重复记账。

尚未实现隐藏生成池自动恢复、限时变形回滚、附加 `Abilities`、`TActionCardTransformDestroyed`。附加能力、非战斗时限和缺失结果不会被静默忽略。

## 变形过程中的身份稳定性

新增 9 项回归，覆盖连续操作和回调改变棋盘的情形：

- 批量充能在开始时固定所有原目标的 UUID；前一个目标的联动造成一变二时，后续目标仍按 UUID 定位，不再把充能落到新生成物品或邻居身上。
- 后续原目标已变形或移除时，不把原定充能转给占据旧下标的新物品。来源自身变形后，不再给该次批量操作的后续目标加入旧来源的充能。
- 充能修改冷却后，若属性变化回调已替换目标，不会误用旧下标触发新物品。充能日志附带来源和目标 UUID；充能导致一变二时，仍能辨别真正被充能的旧物品。
- 变形前回调若把左侧邻居一变二，原变形目标仍按 UUID 找回，继续替换；不会因为下标移动而丢失本次变形。
- `RemoveCardCommand` 立即清理原 UUID 相关的待执行效果和待充能计数，不必等到下一次消费才发现物品已离场。这只是通用移除命令的生命周期清理，不代表已接通完整摧毁业务。

其中一项直接让 Potion Potion 接收 2000ms 充能，执行它原有的变形能力，再检查同批次第二个目标。生成结果仍显式指定为两把 Revolver，用于验证占格变化，不作为合法药水池证据。结果：两把新物品冷却进度为 0，原第二个目标进度为 2000ms，充能来源自身进度为 0。

其余回调注入用于隔离重入和下标移动问题，是工程回归，不是官方执行器提供的新增参考轨迹；批量装填等其他命令的同类重入场景未由这 9 项测试证明。后续已按用户确认的“先失效、撤光环，再结算死亡联动”接通战斗摧毁触发器，规则与剩余边界见 `DESTRUCTION_RULES.zh-CN.md`。
