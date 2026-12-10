# 战斗摧毁：先失效，再结算联动

更新：2026-12-10。

## 已确认规则与实现边界

用户确认：摧毁时先让本体失效并撤销光环，再结算由本次摧毁触发的动作。官方模板中的触发器仍名为 `TTriggerOnBeforeCardDestroyed`，本实现不把这个名称解读成“本体仍有效”。

本次接通战斗里的 `TActionCardDisable`。保留物品原位置与 UUID，标记失效，不从棋盘压缩移除。永久删除的 `TActionCardDestroy` 仍被严格战斗模式拒绝，未混同这两种生命周期。

## 结算步骤

1. 固定原目标 UUID、原标签及必要数值引用，过滤重复目标和已失效物品。
2. 延续原批量命令的语义，先把本批次有效目标全部标记失效，清理旧充能、旧联动和多重施法待执行项。光环读取立即排除失效来源。
3. 发出 `CardDisabledEvent`，再逐件发出 `CardDestroyedEvent`，由后者对应官方的 `TTriggerOnBeforeCardDestroyed`。
4. 本体仅能执行属于自己这次摧毁的死亡联动；不会重新获得普通开战、使用、受加速等触发资格。
5. 其他存活物品的响应继续采用原有通道与 250ms 调度规则：首个立即、相同能力后续排队、不同物品可并行。不额外把死亡联动全部改成同步豁免。
6. 已失效物品不会再次产生摧毁事件，防止两个 Antimatter Chamber 连锁摧毁时重复结算。

触发器支持 `Subject`、可选 `Source` 筛选；缺省 `Subject` 按官方定义取 `Self`。

## 引用已失效物品不等于恢复物品

Coincure 需要读取自己的价值，Peacewrought 需要读取刚被摧毁的左侧物品价值，因此摧毁事件不能简单把所有原身份和引用丢掉。

`destruction.ts` 为条件和数值求值创建局部引用视图，以 `disabledReferenceUuids` 精确放行这次事件涉及的 UUID。视图和真实状态里的 `isDisabled` 都保持为 `true`，光环仍然失效；不会先把物品临时改回存活。真正动作选目标和写属性仍使用真实状态，普通充能、强制使用不会因此命中失效物品。

该设计参考了 `../dadaozha/src/BazaarCore/Engine/ExecutionContext.cs:25` 中区分状态与引用可见性的思路，本仓库采用独立的 UUID 白名单实现，没有拷贝第三方源码。

## 验证

`src/tests/destruction.test.ts` 包含 23 项工程回归，包括：

- Antimatter Chamber 自行使用、外部摧毁、相互连锁，以及 Radiant 目标排除。
- 本体给自身 `DisableTargets` 的测试光环，在死亡动作求值前已经撤销。
- Coincure 失效后只领取一次价值对应金币，并立即增加获得金币累计数。
- Coincure 自身的测试价值光环不在死亡收益求值时复活。
- Peacewrought 读取被摧毁左侧物品的价值。
- Void Render 对实际摧毁增加武器伤害，不对重复摧毁重复奖励。
- 多次死亡通知的 250ms 消费、不同观察者并行、来源筛选。
- 旧充能清理、普通能力不复活、缺省 Self、引用视图不改变失效状态。

打印实验：

```bash
BAZAAR_DESTRUCTION_LOG=1 pnpm exec vitest run src/tests/destruction.test.ts
```

这些测试的预期来自用户规则、官方模板和工程不变量，不是新生成的官方战斗执行轨迹。原来的 42 场参考对照仍单独保留。

## 已确认的逐件通知粒度

用户确认：一次动作摧毁 3 件物品时，同一个“当你摧毁物品时”能力触发 3 次，首次立即消费，后两次分别在 250ms、500ms 消费。

`CardPerformedDestructionEvent` 现按每个目标单独派发，并保留来源身份和该目标的快照。新增测试覆盖三目标时间轴、两个观察者同刻并行，以及 Void Render 按每件奖励；重复摧毁已失效目标不产生额外奖励。

同一动作多目标“先统一失效”是保留原命令结构的行为；与逐个失效再结算之间的精细差异，也尚无独立官方轨迹证明。
