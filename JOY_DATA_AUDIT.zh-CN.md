# Joy 数据来源纠正

核对日期：2026-12-10。

## 结论

此前把旧仓库中的 Bread、Pizza 描述作为用户安装包中物品的例子不准确。
必须区分旧仓库数据、安装包数据库、反编译类型和参考执行器，不能将它们混称为同一个来源。

## 具体记录

| 物品           | ID                                   | 本仓库 public/json/cards.json                | 用户安装包提取的 GameData.db                                                                  |
| -------------- | ------------------------------------ | -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Pizza          | 82a40f01-8145-45ea-8185-b565dc9bad7a | Gain {ability.0} Joy.；TActionPlayerJoyApply | Regen {ability.0}；Heated: Burn {ability.1}；TActionPlayerRegenApply / TActionPlayerBurnApply |
| Bread          | 85bbf340-b66e-4c27-9d62-4f6181f1a6a5 | Gain {ability.0} Joy.；TActionPlayerJoyApply | Regen {ability.0}；TActionPlayerRegenApply                                                    |
| Fortune Cookie | 1a0c645a-8a0b-424b-bff1-124263589749 | Gain {ability.0} Joy.；TActionPlayerJoyApply | Abilities 为空，不能据此提供可运行的 Joy 物品实例                                             |

旧仓库 Pizza 的 Gold 属性为 JoyApplyAmount=8、Multicast=8、CooldownMax=9000；Diamond 为 10、10、11000。
这些只是旧模板数值，不是当前卡牌效果。git 记录显示该 cards.json 最近一次提交为 fbce321，时间为 2025-05-11。

安装包数据路径：`../bazaar-client-analysis/data/GameData.db`，只读查询 `cards` 表中相同 ID 的 JSON。
扫描全部 2709 条记录，没有出现 TActionPlayerJoyApply 或 TActionPlayerJoyRemove。
仍有 Joy 图标、隐藏标签、JoyApplyAmount 属性修改等引用，不能因此推断它们存在可用的 Joy 生成能力，也不能断言所有 Joy 标记均已删除。

## 引擎意义

现有 applyPlayerDamage 将 Joy 作为护盾之后、生命之前的抵伤层；中毒绕过护盾，但经过 Joy。
这描述的是当前自制引擎行为，不是用户确认的当前游戏机制。保留历史参考案例，不将 Joy 实验记为已确认规则。
无法从本次核对提供一张在用户安装包数据库中明确具有直接获得 Joy 动作的卡牌。

## 本轮已确认的吸血规则

用户确认 Joy 以外的上一轮实验结果：100% 吸血下，护盾完全抵挡的100伤害仍恢复100；对剩余30生命造成100伤害仍恢复100；满血时实际恢复0但仍发出吸血事件；暴击后的200伤害对应恢复200。
以上加入 combat-mechanics.test.ts 的5项回归。这里不把吸血事件与普通治疗事件的映射视为已经由这些命令级实验验证。
