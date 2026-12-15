# 阶段 B 第一段 Tasks

执行顺序即红→绿顺序，禁止先改产品再看断言。

## T1 建立行为套件骨架（先红）
- [ ] `scripts/behavior/fixture-entry.tsx`：真实 `DatabaseWorkspace` + bridge（复用 `scripts/region-ga04-05/fixture-entry.tsx` 形状），暴露 `window.__behavior` 探针（页签、结果行数、确认框、查找框 value/焦点/可见性）。
- [ ] `scripts/ui-behavior.mjs`：按 spec §3.1 全量清单实现——GA06-B01～B07 + I2a～I2e、GA08-B08/B08b/B08c/B09/B10/B11/B12/B13a/B13b/B13c + R1～R5、GA09-B16～B18 + R1、GA-L-R1、GA03-B14/B15；输出含 `channel`、`status: pass|fail|na`、`reason`；支持 `--region`，失败退出码 1。
- [ ] `package.json` 增加 `"test:behavior": "node scripts/ui-behavior.mjs"`。
- [ ] 运行 `npm run test:behavior`，把结果存为 `red-baseline.json` + `red.log`，确认 B01/B05/B06/B14 红。
- 验证：红色项 ≥ 4 且 id 可读；脚本本身无异常退出（非 0 由断言产生）。

## T2 #1 结果面板默认不显示
- [ ] `src/client/sql-workspace-tab.tsx` L85：`useState(false)`（已完成；原记 L82 `useState(true)`）。
- [ ] 保留 L371 `setResultOpen(true)`。
- 验证：GA06-B01/B02 转绿。

## T3 #3 删除结果 + 二次确认
- [ ] `query-result-frame.tsx` 增加 `onDelete` prop + 第 5 个按钮：`<Trash2 size={12} strokeWidth={1.7} aria-hidden="true" />`、`aria-label="删除结果"`。
- [ ] `sql-workspace-tab.tsx` 接入 `useWorkbenchConfirm()`；`async function deleteResult()` 内 `const ok = await confirm({...}); if (!ok) return`（**`confirm` 返回 `Promise<boolean>`，禁止同步判定**），并渲染 `{confirmation}`。
- [ ] 传 `onDelete={steps.length ? () => void deleteResult() : undefined}`。
- 验证：GA06-B05（取消保留）/ B06（确认清空且出现「结果已删除。」）/ B07（重跑恢复、非缓存）转绿；**自测取消分支：点取消后 `steps` 不能变**。

## T4 #4 默认不含查询页签
- [ ] 新建 `src/client/workspace/source/default-tabs.ts`（`OPEN_QUERY_TAB_BY_DEFAULT` + `DEFAULT_COMMAND_TABS`）。
- [ ] `source-workspace.tsx` L136 `useNavigationConfiguration(navigation, { initialItems:` 引用常量；L141 按需打开保留。
- 验证：GA03-B14/B15 转绿。

## T5 #2 一键关闭（顺序不可颠倒）
- [ ] **先**落地 24px 整条可点恢复条 `.db-result-restore`（`aria-label="展开结果"`、高 24、全宽、图标 11/1.7），`SQL_RESULT_RESTORE = 24`。
- [ ] **后**删 gutter 内两个按钮（`收起编辑器`/`展开结果`），gutter 只留 4px 线 + 26×2 握把，`SQL_PANE_GUTTER = 5`。
- [ ] 禁止先删后补：删按钮会让「展开结果」入口消失，B04 立即无入口。
- 验证：GA06-B03/B04 转绿；默认态 gutter `button` 数 = 0。

## T6 查找条交互
- [ ] 先跑 GA08-B08～B13。**B13b 必须绿；B13a 在「Esc 关闭」实现前保持红，不得改写期望值。**
- [ ] `onClear` 拆成 `clearSearch()`（只清空）与 `closeSearch()`（清空 + 关闭 + 回焦网格）：Esc 走后者、清除按钮走前者，禁止共用。
- [ ] 只改事件传播/焦点/受控值与 `searchOpen` 状态；不改 26 高、字号、内边距。
- 验证：B08～B13b 全绿；GA08-L1（26 高常驻）仍绿；修正后的 GA08-I05（关闭 = 不可见）绿。

## T7 受影响断言一次性处理
- [ ] `scripts/region-ga04-05/index.mjs`：首次采集前补 Ctrl+Enter + 等结果行（注明「对齐矩阵 prepare 前提」），紧凑档执行后切回「编辑」。
- [ ] `scripts/region-ga04-05/index.mjs`：**LA-14 整条作废**（旧前提「按钮在 gutter 里」方向错），改为「gutter 内 button 数 = 0 / 可视高 4±1 / `::before` 26×2」。
- [x] `scripts/region-ga06-07/index.mjs`：GA-06-L11 改为按 `aria-label` **集合**比对 5 项（**顺序不判**），注明「用户新增需求」，保留防第 6 按钮意图。**（2026-11-15 被裁决推翻）**：改为**序列精确比对** `收起结果 → 复制 → CSV → JSON → 删除结果`；前四项取设计结果头动作组顺序（spec-v2 第 541 行：收起结果 / 复制 / 导出 CSV / 导出 JSON），「删除结果」设计无位次、因危险操作置末。集合比对会漏掉动作串位。
- [ ] `scripts/region-ga06-07/fixture.tsx`：显式传 `onDelete`，另留不传用例。
- [ ] `scripts/region-ga08-09/measure-ga08.mjs`：GA08-L2 期望对象由 input 改为 `.db-grid-search-field` 172×20；Esc 关闭后各流程补 Ctrl+F 重开。
- [ ] `scripts/ui-region-acceptance.mjs`：`findEscape` 的 OR 判据、GA08-I1 作废并留痕（关闭 = 不可见）。
- [ ] grep `region-ga01-03` 页签数硬编码，改为引用 `DEFAULT_COMMAND_TABS.length`（若有）。
- 验证：04-05 / 06-07 / 08-09 / 01-03 单跑全绿。

## T8 区域矩阵交互维引用行为套件
- [ ] `scripts/ui-region-acceptance.mjs`：interaction 维读 `behavior.json`，按区归组，id 带区号；缺文件或无覆盖 → `na` 带理由。
- 验证：`npm run test:region` 中任选一区，确认 interaction 维显示 `GA06-B01` 这类带区号条目。

## T9 全量回归与报告
- [ ] **变异验证（先做）**：临时删 `onChange`、`stopPropagation`、`margin-left:auto`、`aria-disabled` 各一处，确认对应断言变红后再恢复；红不起来的断言视为无效并改写。
- [ ] `npm run test:behavior`（`channel=B` 未执行的条目记 `na`，不得记 pass）
- [ ] `npm run test:region`
- [ ] `npm run test:ui-gate`
- [ ] 六区脚本全跑
- [ ] 汇总：红→绿对照表（id / 期望 / 红时实测 / 绿时实测）、逐区四维、残余红项、期望值变更清单（L11 白名单、L03/F08 补「共」、L2 改字段容器）。
- [ ] 向父会话报告第一阶段完成（不等第二段）。

## 阻塞 / 待父会话
- 第二段视觉四块：等真机通道在 195 上取证，未到不启。
