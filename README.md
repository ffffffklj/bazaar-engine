# headless simulator of the bazaar

基于 `vjeux/bazaar-engine` 的 TypeScript 战斗引擎，专注于 Linux / Node.js 下的战斗结算、可重复执行和参考结果验证。保留上游提交历史，不再包含旧网页模拟器。

## 安装与运行

需要 Node.js 22 和 pnpm 10.8.0。在本仓库根目录运行：

```bash
pnpm install --frozen-lockfile
pnpm combat-check
pnpm typecheck
```

`combat-check` 先运行 474 个参考／机制／接口测试，再比较 42 场战斗的 5773 帧玩家状态。预期数据已在仓库中，执行这些测试不需要游戏安装包、DLL、Mono、网络服务或上一级目录的脚本；若本机存在原参考 DLL，还会核对其哈希。

```bash
pnpm demo                 # 分类演示；输出位于 artifacts/demo/
pnpm run audit            # 物品与技能执行扫描，不等于正确性验证
pnpm run audit --full     # 扩大品级／附魔执行扫描
pnpm test:verified        # 仅运行上述 474 个测试
pnpm test                 # 全部现有测试，保留已知失败
```

本机 pnpm 不在 PATH 时，可以使用工作区原有的 `../run-bazaar.sh combat-check` 入口。

## 保留的结构

| 路径            | 用途                                          |
| --------------- | --------------------------------------------- |
| `src/engine/`   | 棋盘状态、Engine2、动作、触发、目标选择及规则 |
| `src/headless/` | 本地目录、战斗会话、重放分支、参考战斗构造    |
| `src/lib/`      | 纯本地 JSON 加载、遭遇辅助和战斗常量          |
| `src/types/`    | 核心实际依赖的数据类型                        |
| `src/tests/`    | DLL 参考夹具、机制／接口回归和上游现有测试    |
| `public/json/`  | 四个仍被核心与测试使用的数据文件              |
| `scripts/`      | 无界面演示／扫描、子进程战斗、参考比较        |
| `artifacts/`    | 本机生成的日志和结果，不纳入 Git              |

## 证据与边界

- 参考夹具来自实际调用游戏安装包内的 `BazaarBattleService.dll`；输入是人为构造局面，不是官方发布的测试集。
- 对照逐帧比较生命、护盾、Joy、中毒、灼烧和再生，另比较结束时间与胜负；不代表物品、队列、随机状态完整一致。
- 演示默认沿用上游规则；参考对照显式使用 `REFERENCE_COMBAT_RULES`，有限案例通过不等于任意物品组合已验证。
- 清理不删除已知失败测试，不改变战斗算法、默认规则或参考期望。全仓基线仍有 32 个失败。

机制与缺口见 `COMBAT_CONFORMANCE.zh-CN.md`，接口说明见 `HEADLESS.zh-CN.md`，精简范围与恢复方法见 `CLEANUP.zh-CN.md`。
