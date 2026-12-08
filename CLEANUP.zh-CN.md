# 仓库精简记录

## 基线与安全措施

- 精简前提交：`b6f254aef63292575a0a2ec1a2da02e1e5f4177c`。
- 精简前全仓测试：4207 通过、32 失败，保存于本机 `artifacts/cleanup-before-tests.json`。
- 本机完整历史备份：`/mnt/sda/SSAI/bazaar-engine-before-cleanup-20261208.bundle`。
- 不重建 Git 历史，不删除失败测试，不修改参考数据和快照来制造通过率。

## 移除范围

- `app/`、`src/components/`：旧 Next.js 页面、布局、UI 组件、动画与前端胜率展示。
- `src/lib/simulatorStore.ts`、`src/lib/workers/`、`src/lib/utils.ts`：浏览器状态存储、Comlink Worker 和 UI 样式辅助。
- `src/wip_peggy_parser/`：原先已被测试配置排除的实验性解析器。
- `src/tools/`：没有被保留入口引用的历史下载／tooltip 提取工具及产物，避免误用旧入口更新数据。
- `src/types/apiItems.ts`、`src/types/items.ts`、`src/types/utils.ts` 和 `getCardAttributes.ts`：没有被保留入口使用的类型与辅助函数。
- `public/json/items.json`、`public/json/skills.json`：运行与测试均未引用的独立数据文件；统一卡牌数据不改。
- `src/tests/__snapshots__/monsters.test.ts.snap`：没有对应测试文件的孤立快照；当前怪物及 tooltip 快照不改。
- Next.js／Tailwind／ESLint／CodeSandbox／VS Code 的旧前端配置、UI 待办及图片。
- `scripts/coverage-report.ts` 和过时引擎笔记：含落后于当前参考验证的结论，以当前文档替代，原文仍在历史中。

## 保留与调整

- 保留全部战斗核心与动作处理，包括尚未充分验证的分支，不把存在实现冒充已证明正确。
- 保留 430 个 DLL 对照案例、机制／接口回归、全部原有有效测试与当前快照。
- 保留四个实际使用的数据文件，不删除卡牌条目或修改数值。
- 本机日志与测试产物保留追溯，不纳入 Git。
- `src/lib/Data.ts` 只移除 React Hook、IndexedDB 和浏览器取数分支；Node 本地加载与筛选语义保持不变。
- 运行时直接依赖缩减为 `pure-rand`、`uuid`、`zod`，保留必要开发工具与锁定文件，不主动升级依赖。
- `pnpm test` 仍运行完整测试；新增 `test:verified` 显式选择已验证范围，不在全仓测试中排除失败。
- 工作区外的 `../run-bazaar.sh report` 改为当前参考比较，不再输出旧扫描结论。

## 验证与恢复

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm combat-check
pnpm test
```

清理后全仓结果及失败用例比较保存在本机 `artifacts/cleanup-after-tests.json`、`artifacts/cleanup-comparison.json`。不应出现新增失败或丢失原有用例；42 场参考战斗还应保持原来的 5773 帧及轨迹哈希。

本次实际核对结果：

- 受版本管理的工作文件从 126 个减到 56 个：删除 71 个旧文件，新增本说明。
- 运行时直接依赖从 56 个减到 3 个；运行与开发依赖去重总数从 72 个减到 9 个。
- 474 个重点测试全部通过，42 场参考战斗及 5773 帧保持一致，所有轨迹哈希不变。
- 全仓仍为 4207 通过、32 失败；逐一比较全部 4239 个测试的名称与状态，没有新增失败或丢失用例。
- 36 个保留的核心／接口／测试／数据文件与精简前逐字节相同，包括参考 JSON 和当前快照。
- TypeScript 类型检查、锁文件安装和本次修改文件的格式检查通过。

若需要旧网页或工具，先恢复到独立目录查看，不覆盖当前工作区：

```bash
git archive b6f254a app src/components | tar -x -C /path/to/empty-directory
```

也可以从本机 `.bundle` 克隆出独立备份仓库。精简不会移除贡献历史或改变代码来源归属。
