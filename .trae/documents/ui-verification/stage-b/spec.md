# 阶段 B 第一段 Spec：结果区行为状态机 + 独立行为验收套件

- 立项依据：用户 2026-11-14 真机截图反馈（结果头空白栏 / 拖动图标 / 底部查找条与信息栏格式 / 查找框不可输入）+ 四项行为需求。
- 父会话裁决：`#4` 指 QueriesPage/查询页签，不是底部查找条；`#3` 选 (a) 头部第 5 个「删除结果」并授权改 GA-06-L11 口径；`#1` 只改 SQL 查询页签。
- 本阶段不含视觉四块（中间空白栏 / 拖动图标字形 / 查找条与信息栏排版），等真机在 195 上取证后另立。

## 1. 需求口径（不可自行改写）

| # | 用户原话 | 落地口径 | 明确不做 |
|---|---|---|---|
| 1 | 结果面板默认不显示，执行 SQL 后才出现 | `SqlWorkspaceTabContents` 的 `resultOpen` 默认 `false`；执行路径已有的 `setResultOpen(true)` 保留 | 不改其余 4 处工作区（source/ai-collab/kafka/knowledge-library） |
| 2 | 结果面板支持一键关闭 | 复用结果头既有「收起结果」→ 设计规定的 24px 整条可点恢复条「展开结果」 | 不新增第二套关闭入口 |
| 3 | 结果内容支持删除 | 结果头第 5 个动作「删除结果」+ 二次确认；确认后清空 `steps/activeStep`，取消则原样保留 | 不做 toast 撤销（避免与二次确认两套并存） |
| 4 | 默认不展示查询面板，需要时再打开 | 默认命令页签集合不含 `query`；不自动创建查询页。两处收敛为具名常量 | 不改 `.findbar` 的 26 高/字号/内边距/常驻入口；**新增查找条显隐状态**（Esc 关闭、Ctrl+F 与工具入口打开），不改造成「Ctrl+F 才创建」的弹层 |
| — | 查找输入框不能输入也不能删除 | 只修交互：可聚焦、可输入、可退格删到空、清除只清空不关闭、**Esc 关闭 + 回焦** | 不动 `.findbar` 版面/字号/行高/内边距 |

## 2. 产品改动（逐文件、逐函数）

### 2.1 #1 结果面板默认关闭（仅 SQL 页签）
- 文件：`src/client/sql-workspace-tab.tsx`
- 改动：`SqlWorkspaceTabContents` 内 `const [resultOpen, setResultOpen] = useState(true)` → `useState(false)`。
- 保留：`runBatch()` 中 `setResultOpen(true)`（现 L371）不动，保证「执行后才出现」。
- 连带：`{confirmation}` 宿主挂载点（见 2.3）放在本组件根节点。

### 2.2 #2 一键关闭
- 结果头「收起结果」→ `collapseResult` → 结果区换为**设计规定的 24px 整条可点恢复条**（设计依据 `spec-v2:L823` `底部恢复条高</td><td class="num">24`；第 541 行「收起后留 24px 恢复条」；`.db-result-restore` 为我方类名，实现见 `style.css` L1983 `.db-result-restore{height:24px;width:100%`，无设计原文）。
- 恢复条不是 14px 拖拽缝，也不是缝里的按钮（spec-v2 第 795 行，已勘误：该行不是此禁令）。
- gutter 本体：4px 线 + 26×2 握把、无按钮；`SQL_PANE_GUTTER = 5`、`SQL_RESULT_RESTORE = 24`。

### 2.3 #3 删除结果 + 二次确认
- 文件：`src/client/workspace/parts/layout/query-result-frame.tsx`
  - props 增加 `onDelete?(): void`。
  - 动作组新增第 5 个按钮：
    ```tsx
    {onDelete && <button type="button" className="db-icon-button" aria-label="删除结果" title="删除结果" onClick={onDelete}>
      <Trash2 size={12} strokeWidth={1.7} aria-hidden="true" />
    </button>}
    ```
  - 图标规格：设计无删除图标出处，按全局 `.ic` 基准 12px / stroke 1.7（main-v2#L51），不沿用 lucide 默认 14/16px stroke 2。
  - 按钮顺序按 DOM 实测写死：收起 → 复制 → 删除 → 导出（CSV/JSON 由 portal 追加到动作组末尾）；**不断言"删除在视觉最右"**，只断言集合与可指认性。
- 文件：`src/client/sql-workspace-tab.tsx`
  - `const {confirm, confirmation} = useWorkbenchConfirm()`（来源 `./workspace/parts/overlay/confirm.tsx`）。
  - `deleteResult()` 声明为 `async`：`const ok = await confirm({...})`（`confirm.tsx#L18-23` 返回 **`Promise<boolean>`**，含 pending 防重复）；`if (!ok) return`；`ok` 时清空 `steps` 等状态并置 `pane='message'`、`message='结果已删除。'`。**禁止按同步布尔书写**，否则回退后会出现「取消也删除」。
  - 传给 `QueryResultFrame`：`onDelete={steps.length ? () => void deleteResult() : undefined}`。
  - 只在 `steps.length > 0` 时出现删除按钮，空结果时隐藏（不允许对空态执行不可逆动作）。
  - `snapshotRef` 不清空：保证删除后再次「运行」可正常执行。

### 2.4 #4 默认不打开/创建查询页签
- 新文件：`src/client/workspace/source/default-tabs.ts`
  ```ts
  /** 用户裁决 2026-11-14：默认不自动打开查询页签、不自动创建查询页。改回只需把 OPEN_QUERY_TAB_BY_DEFAULT 置 true。 */
  export const OPEN_QUERY_TAB_BY_DEFAULT = false
  export const DEFAULT_COMMAND_TABS = [
    'overview',
    ...(OPEN_QUERY_TAB_BY_DEFAULT ? ['query'] : []),
    'ai',
    'knowledge',
  ] as const
  ```
- 文件：`src/client/workspace/source/source-workspace.tsx`
  - `CommandWorkspace` L122：`initialItems` 改为 `DEFAULT_COMMAND_TABS.map(id => ({ id }))`。
  - L141 `useForQuery` 的 `navigation.open({id:'query'})` 保留（按需打开）。
  - L151 `taskActions` 的「查询」入口保留。
- 收敛点只有上述常量；口径变化只改一处。

### 2.5 查找条交互修复

**裁决（2026-11-14，依据 spec-v2 第 666 行（已勘误：实为 §16.5 标题；Esc 语义见第 698 行）+ 真机实测）：Esc = 清空 + 关闭查找条 + 回焦网格；清除按钮 = 只清空、不关闭。**
spec-v2 第 992 行（已勘误：实为右栏图标轨证据条目）的「Esc 清空并回到网格焦点」理解为「清空后关闭」，不解释为「保持条常驻」。默认仍是常驻 26 高，关闭只是临时状态（Ctrl+F / 工具入口可再打开），**不改成「Ctrl+F 才创建」的弹层**。

- 文件：`src/client/grid-search/bar.tsx` / `src/client/query-result-grid.tsx`
- 目标行为（不改高度与版面，**改显隐状态**）：
  1. 点击输入框获得焦点；不出现 `readOnly/disabled`。
  2. 逐字符键入进入 `value`，`onQuery` 被调用，命中计数随之变化；`beforeinput` 不得被 `preventDefault`。
  3. Backspace/Delete 可删到空；caret=0 时退格不报错仍为空；Home/End/方向键不触发外层快捷键。
  4. 清除按钮 → 只清空、保持打开、焦点留在输入框；**Esc → 清空 + 关闭 + 回焦网格**。两者必须是两个 handler：`clearSearch()` 与 `closeSearch()`，禁止共用 `onClear`。
  5. Ctrl+F 在结果区（含 Esc 关闭后）聚焦并全选输入框内容；已在输入框内再按 Ctrl+F 幂等。
  6. 命中计数：分子 = 当前命中序号，分母 = 命中格总数，且**分母必须等于 `.is-cell-match` 元素数**（交叉校验）。
  7. 0 命中显示 `0/0` 并给输入框警告描边；命中变化**不改行选中、不抢焦点**。

- 修复原则：调整事件传播/焦点/受控值链路。**不得以「夹具全绿」为由跳过断言**：GA-08 的输入链必须在 `window` 最早 capture 注入 `preventDefault` / `stopImmediatePropagation` 的防御性用例（B08b/B08c/B13c），证明「不是靠宿主恰好不拦」；新断言若修复前即绿，必须做变异验证（临时删 `onChange`/`stopPropagation` 看是否变红）证明测试有效。

## 3. 验收架构拆分

### 3.1 新增独立行为套件
- 入口：`scripts/ui-behavior.mjs`，`package.json` 增加 `"test:behavior": "node scripts/ui-behavior.mjs"`。
- 夹具：`scripts/behavior/fixture-entry.tsx`，挂载方式与 `scripts/region-ga04-05/fixture-entry.tsx` 一致（真实 `DatabaseWorkspace` + bridge 注入），补充 `window.__behavior` 只读探针（当前页签、结果行数、确认框存在性、查找框 value/焦点）。
- 输出：`artifacts/ui/behavior/behavior.json`
  ```json
  { "generatedAt": "", "pass": 0, "fail": 0, "na": 0, "items": [
    { "id": "GA06-B01", "region": "GA-06", "dimension": "interaction", "channel": "C|B",
      "status": "pass|fail|na", "reason": "", "expected": "", "actual": "", "evidence": "artifacts/ui/behavior/GA06-B01.png" } ] }
  ```
- 退出码：任一 `fail` → `1`；全 pass 或 `na` → `0`。可只跑一个区：`node scripts/ui-behavior.mjs --region GA-06`。
- `channel` 区分通道：`C` = 夹具/CI 可执行；`B` = 需真机（195）执行。**`channel=B` 且本轮未执行 → `status:"na"` 并写 reason，任何情况下不得写 pass；`na` 不计入 pass 数**（依据 `07#L178`）。

断言清单（先红后绿）：

| id | 区 | 断言 |
|---|---|---|
| GA06-B01 | GA-06 | 打开 SQL 查询页签、未执行时 `.db-query-result-frame` 数量 = 0；**且默认态 gutter 内 `button` 数 = 0、`.db-result-restore` 高 24 且全宽、无 14px 满色带** |
| GA06-B02 | GA-06 | Ctrl+Enter 后 `.db-query-result-frame` 存在且 `tbody tr` ≥ 1（等结果行出现，不用固定 sleep） |
| GA06-B03 | GA-06 | 点 `aria-label="收起结果"` → 结果网格不可见、`.db-result-restore`（`aria-label="展开结果"`）出现；夹具先注入 `DockSplitContext`，不用 `.db-pane-gutter-btn` |
| GA06-B04 | GA-06 | 点 `.db-result-restore` → 网格重新可见、行数与收起前一致（按 `steps` 重渲染） |
| GA06-B05 | GA-06 | 点「删除结果」→ **等弹窗可见** → 点「取消」→ **等弹窗消失** → 行数与 `steps` 不变（`confirm` 返回 `Promise`，不得同步判定） |
| GA06-B06 | GA-06 | 再点删除并确认 → 行数 = 0、网格消失、**可见文本含「结果已删除。」**；且 `resultOpen` 未被顺带置 false |
| GA06-B07 | GA-06 | 删除后再 Ctrl+Enter → 结果恢复且行数 ≥ 1，且不是缓存旧值（行数或快照版本与首次不同） |
| GA06-I2a…I2e | GA-06 | 结果头 5 个动作图标三元组：字形（`data-lucide`）、尺寸 12×12±1、线宽 computed `1.7`、收起 `rotate(90deg)`；删除无设计出处按 `.ic` 基准 |
| GA08-B08 | GA-08 | 点击查找输入框 → `activeElement` 为该输入框、`selectionStart === value.length`、行选中不变 |
| GA08-B08b | GA-08 | `window` 最早 capture 中 `Backspace → preventDefault()`：记录 `beforeinput.defaultPrevented`，仍按产品规则变化，或登记为「宿主可阻断」的已知边界 |
| GA08-B08c | GA-08 | 同上改用 `stopImmediatePropagation()`：断言降级提示可见（不允许静默失败） |
| GA08-B09 | GA-08 | 逐字符输入 `10001`：每步断言 `value` 与计数单调变化，`beforeinput` 未被 `preventDefault` |
| GA08-B10 | GA-08 | 5 次 Backspace → 空；第 6 次退格不报错仍为空；caret=0 时 Delete 无效；Home/End/方向键不触发外层快捷键 |
| GA08-B11 | GA-08 | 点「清除查找」→ `value === ''`、查找条仍显示、焦点留在输入框 |
| GA08-B12 | GA-08 | Ctrl+F → 输入框聚焦且全选；焦点已在输入框时再按 Ctrl+F 幂等 |
| GA08-B13a | GA-08 | Esc → 查找条不可见、焦点在 `.db-grid-scroll`（清空在 B13b 复核） |
| GA08-B13b | GA-08 | Esc 关闭后 Ctrl+F → 查找条重新出现、`value === ''`、焦点在输入框 |
| GA08-B13c | GA-08 | capture 中 `preventDefault` Esc：Esc 关闭仍成功，或登记为已知限制 |
| GA08-R1…R5 | GA-08 | 关系型：hint 右缘 = 查找条右缘 − 8（±1）；input/计数/图标 ⊆ field；field 宽 172±1；计数分母 = `td.is-cell-match` 数；命中前后行选中不变 |
| GA09-B16…B18 | GA-09 | 不可维护：`aria-disabled === 'true'`（1440/1024）；宽档原因文本可见、窄档 `title` 非空；点击不触发 toggle、触发原因提示 |
| GA09-R1 | GA-09 | 页脚右侧组右缘 = 页脚右缘 − 8（±1） |
| GA-L-R1 | GA-L | `intersect(toast, findbar) === 0` 且 `intersect(toast, 命令条) === 0`（toast 可见期间取样；停靠位写成裁决而非随手改 `bottom`） |
| GA03-B14 | GA-03 | 指定工作区/连接，清 `localStorage` 或用全新连接 identity；默认页签集合 = `DEFAULT_COMMAND_TABS`，按 `tab.id` 断言不含 `query`（不按标签文本） |
| GA03-B15 | GA-03 | 点工具栏「查询」任务动作 → 出现 `id === 'query'` 页签，且重复点不叠加（只断言开页签，执行归 B02） |

注：**不得再写「可能已绿、以实跑为准」**。修复前即绿的条目必须做变异验证（删实现看是否变红）才可记为有效断言；红→绿对照表逐条给证据。

### 3.2 区域矩阵交互维改为引用行为套件
- 文件：`scripts/ui-region-acceptance.mjs`
- 规则：
  1. 读取 `artifacts/ui/behavior/behavior.json`；按 `region` 归组。
  2. 该区 interaction 维 = 行为套件中该区的条目，`id` 保留区号（`GA06-B01` 形式），`actual` 写清期望/实测。
  3. 任一条 fail → 该区 interaction = fail，且矩阵里能直接看到是哪条（含区号），不退化为笼统 pass。
  4. `behavior.json` 不存在、该区无行为条目、或该条 `channel=B` 且本轮未执行 → interaction = `na`（带区号与理由），**不允许写 pass**；`na` 不计入 pass 数。
  5. 旧区域脚本的交互项**只保留与行为套件不重叠的纯视觉项**（如 GA-04-I1 悬停）；与新套件重叠的 Esc/输入项一律删除，避免同一行为出现两条相反结论。

## 4. 受影响现有断言清单（一次性处理，禁止边红边补）

| 套件 / 文件 | 条目 | 影响 | 处理 |
|---|---|---|---|
| `scripts/ui-region-gate.mjs` | prepare L280-288 已 Ctrl+Enter | 不受 #1 影响 | 不改 |
| `scripts/ui-region-acceptance.mjs` | `prepare()` L446-464 已执行 SQL | 布局/颜色/功能不受影响 | 只改 interaction 维（见 3.2） |
| `scripts/ui-region-acceptance.mjs` | `findEscape` 判据 `!visible \|\| value === ''` | **假绿机制**：条还在但已清空也算 pass，「Esc 只清空不关闭」必然绿 | **判据作废并留痕**，改为「关闭 = 查找条不可见」单一判据；作废理由写明「原为 OR，无法区分清空与关闭」 |
| `scripts/ui-region-acceptance.mjs` | GA08-I1（矩阵交互项） | 同上，与新 Esc 语义相反 | 作废并留痕，改由行为套件 GA08-B13a/b 承担 |
| `scripts/region-ga04-05/index.mjs` | LA-14「按钮矩形 ⊆ gutter；两两 intersect == 0」 | **前提错误**：以「按钮本来就在 gutter 里」为前提，与 spec-v2 第 795 行（已勘误）反向 | **整条作废**，改为「gutter 内 `button` 数 === 0；gutter 可视高 4±1；`::before` 26×2 握把」，并在文档保留「原前提错误」痕迹 |
| `scripts/region-ga04-05/index.mjs` | GA04-L1/L2/L3、GA05-L1/L2/L3/L4 等 | **会红**：L121-123 只等工具栏，L415 才点「运行」，采集在展开前 | 在首次采集布局前补一次 Ctrl+Enter 并等结果行（与矩阵 prepare 对齐），标注「对齐测量前提」，不是放宽 |
| `scripts/region-ga06-07/index.mjs` | GA-06-L11 `headButtons.length === 4` | **会红**：新增第 5 个按钮 | 改为按 `aria-label` **集合**比对 `[复制, CSV, JSON, 收起, 删除]`（**顺序不判**，因导出由 portal 追加），逐个断言可指认；保留「不得出现未登记第 6 个按钮」；变更依据写「用户新增需求」，不写成「为通过而放宽」。**（2026-11-15 裁决推翻「顺序不判」）**：集合比对漏掉动作串位，改为**序列精确比对** `收起结果 → 复制 → CSV → JSON → 删除结果`；前四项出处 spec-v2 第 511 行（已勘误：动作顺序见 main-v2 第 875–878 行），「删除结果」设计无位次、按危险操作置末 |
| `scripts/region-ga08-09/*` | GA08-L2「`.db-grid-search-input` 宽 172」 | **会红**：命中计数移入输入框边框内，输入框不再是 172 | 期望对象改为「字段容器 `.db-grid-search-field` 172×20±1」，并断言 input/count/icon ⊆ field（GA08-R2/R3） |
| `scripts/region-ga06-07/fixture.tsx` | 结果头夹具 | 未传 `onDelete` 时仍渲染 4 个 | 显式传 `onDelete` 以覆盖 5 按钮形态；另保留一组不传的用例验证「无 onDelete 不渲染删除」 |
| `scripts/region-ga08-09/*` | GA08-L1（findbar 高 26）、GA08-I05（Esc 后关闭/query 空/焦点回网格） | Esc 语义改为关闭（用户裁决），若量具按「节点仍存在」判会在关闭后误判 | L1 不动（默认仍是 26 高常驻）；I05 的 `visible` 改为读真实可见性，Esc 关闭时整条卸载，`query` 自然为 null；各流程在 Esc 后补 Ctrl+F 重开 |
| `scripts/region-ga01-03/index.mjs` | GA-03 页签相关断言 | 默认集合若硬编码 4 个页签会红 | 开机即 grep `db-query-tab` 计数断言，改为引用 `DEFAULT_COMMAND_TABS.length` |
| `scripts/region-ga10-11` / `region-ga12-13` | 全量 | 不挂 SqlWorkspaceTab，预期不受影响 | 复跑确认 |

## 5. 红→绿证据与验证命令

1. 先写 `scripts/ui-behavior.mjs` + 夹具 + npm script，**不碰产品代码**，运行：
   `npm run test:behavior > artifacts/ui/behavior/red.log 2>&1`，保留 `behavior.json` 为 `red-baseline.json`，确认至少 B01/B05/B06/B14 为红。
2. 再实施 2.1–2.4，运行 `npm run test:behavior` 到全绿。
3. 一次性处理第 4 节受影响断言。
4. **变异验证（必做）**：对修复前即绿的条目与关键新断言，临时删实现看是否变红，至少覆盖 `onChange`、`stopPropagation`、`margin-left:auto`、`aria-disabled` 四处；红不起来的断言视为无效，必须改写。
5. 全量回归：
   - `npm run test:behavior`
   - `npm run test:region`
   - `npm run test:ui-gate`
   - 六区脚本（ga01-03 / ga04-05 / ga06-07 / ga08-09 / ga10-11 / ga12-13）
6. 产物：`artifacts/ui/behavior/red.log`、`red-baseline.json`、`behavior.json`、矩阵 `matrix.json`；报告给出逐区四维与红→绿对照。

## 6. 风险与回滚

- `useWorkbenchConfirm` 依赖 `ConfirmationHost`：`DatabaseWorkspace` 已提供，但 SQL 页签若在宿主路径下无该 Provider，B05 会红；届时在 `SqlWorkspaceTabContents` 根节点自挂 `<ConfirmationHost>`，不改确认组件。
- 删除只清 `steps/activeStep`，不动 `archived` 结果集；「结果 N」归档仍可查看，符合既有语义。
- 回滚：`OPEN_QUERY_TAB_BY_DEFAULT` 一处改回；`resultOpen` 一行改回；删除按钮由 `onDelete` 存在性控制，可整体摘除。

## 7. 明确不做

- 不改其余 4 处工作区的默认页签与结果面板默认值。
- 不改生成物 `style-css.ts` / `theme.css`。
- 查找条：不改 26 高/字号/内边距、不改成「Ctrl+F 才创建」的弹层；**新增的是 Esc 关闭 / Ctrl+F 打开的显隐状态**，不算版面改造。
- 设计值与项目最小字号下限冲突时，保持现状并登记偏差，不为凑设计值违反可读性下限。

## 8. 审计追补（真机 + 独立审计一致结论，2026-11-14）

> 上一轮「看着差不多」自创形态的直接教训：以下按实测值与设计依据执行，不再自创。

### 8.1 A. gutter 恢复设计形态
- 实测：`(486.7, 477.7, 497.3, 14)` → 14px 高、满色带 `rgb(238,242,240)`、上下各 0.667px 边框。
- 设计：`main-v2` L222 的 `.split{height:4px`（spec-v2 第 114 行已勘误：实为结果页脚 28）= **4px 线 + 26×2 握把，无按钮**。
- 改动：`.db-pane-gutter-y` 去满色带，改 4px 线 + 两端握把；删除 `.db-pane-gutter-btn`（chevron-up 14×14 stroke 2、`aria-label="收起编辑器"`）。
- 保留「收起编辑器」能力时不得放 gutter：优先找设计依据，否则登记「我方新增需求」并落到头部/工具条。
- 结果收起后的恢复入口 = **24px 整条可点恢复条**（`.db-result-restore`，设计依据 `spec-v2:L823` `底部恢复条高</td><td class="num">24`；第 541 行「收起后留 24px 恢复条」），不是 14px 拖拽缝、也不是缝里的按钮（第 795 行明确禁止把拖拽缝当点击恢复条）。B04 的入口挂到这条恢复条上。
- 原 `04 LA-14` 以「按钮就在 gutter 里」为前提，方向错；旧前提作废，更正痕迹留在 `04-layer-assertions.md`，不得只写「已改正」。

### 8.2 B. 结果区收起/关闭入口归位结果头
- gutter 不再承担收起/关闭；结果头动作组白名单已含「收起」，与「一键关闭结果」需求一致。
- 设计自身冲突已裁决：旧条目「结果头『收起结果区』…不实现」与「结果头：收起结果 / 复制 / 导出 CSV / 导出 JSON」矛盾 → **采用后者 + 24px 恢复条**（见 §2.2），前者作废，否则第 5 个按钮与 GA-06-L11 的「N 个动作」无法判定。

### 8.3 C. 图标规格按设计三元组
- 设计 L788：`#i-chev` 12px、`rotate(90deg)`、stroke 1.7；全局 `.ic` 为 13px/stroke 1.7（main-v2#L135），结果头动作用 `ic s12`。
- 量法（对每个动作按钮 `b`、`s = b.querySelector('svg')`）：
  | 维度 | 断言 | 量法 |
  |---|---|---|
  | 字形 | 图标身份 | `s.getAttribute('data-lucide')` = 期望名；`aria-hidden="true"`；无内联 `fill` |
  | 尺寸 | 12×12 ±1 | `s.getBoundingClientRect()` 且 computed `width === '12px'` |
  | 线宽 | 1.7 | computed `strokeWidth === '1.7'`（读 computed，不读 JSX 属性） |
  | 姿态 | 收起 = `rotate(90deg)` | computed `transform ≈ matrix(0,1,-1,0,0,0)` |
- 断言 id：`GA06-I2a…I2e`；与 GA-06-L11 并存（计数管数量，三元组管形态），不互相替换。

### 8.4 D. 底部三行按实测差修（真机 1024 档）
| 项 | 现状 | 目标 |
|---|---|---|
| `Esc 清除` | 60.2×19 带框按钮、距右缘 157.2px | 9.5px 纯文本、`margin-left:auto` 贴右；解决 `flex:none` 与 `margin-left:auto` 冲突 |
| 命中计数 | 输入框外 | 移到输入框边框内 |
| 信息栏高度 | 24 | 25（+1） |
| 摘要文字色 | muted | 每通道深 50 |
| 摘要数字 | 加粗 | 不加粗 |
| 摘要文案 | 缺「共」 | 补「共 N 行」 |
| 维护 chip | 高 18 | 24（+6）、字号 +2、边框更深 |
| 连接状态行 | 高 21、内距 x | 28（+7）、内距 +3、间距 −2、连接名等宽 |

> 出处与前提：`Esc 清除` 贴右依据 `main-v2#L421` `.fb-hint{margin-left:auto}` + `design-measure.json` MAIN/findbar/.fb-hint；`GA08-L443` 以 `.fb-field` 172×20 为准（不是 input 172）。**「信息栏 24→25」「维护 chip 18→24」与 `design-measure.json` 的 `.res-foot 924×24`、`.foot-toggle 74×18` 方向相反，且实现已是 `min-height:24 + 1px`（实测 25）**——第二段开工前必须先真机复测再定，不得照本表直接改；无设计出处的登记「我方新增需求」。

### 8.5 E. Esc 语义定死（写进行为套件）
- Esc = 清空 + 关闭查找条 + 回焦网格；清除按钮 = 只清空、保持打开、焦点留在输入框。两条分别断言。
- 拆为 B13a（Esc 关闭 + 回焦，清空在 B13b 复核）与 B13b（Ctrl+F 重开、保持清空并聚焦）；清除按钮归 B11。
- 关闭实现为整条卸载（槽位 `:empty` 收起），默认仍是常驻 26 高，不改成「Ctrl+F 才创建」的弹层。

### 8.6 F. 「不可维护」可点性
- 实测：`title` 有、原因 `display:none`、`disabled=false`、`aria-disabled=false`。
- 决定（独立复核裁决）：**只加 `aria-disabled`，不用原生 `disabled`**——原生 disabled 会让 `title` 与「点击看原因」一起失效，等于关掉用户唯一的解释渠道。
- 窄档（≤1200）原因整段隐藏只留短词，完整原因走 `title` 与点击提示；验收点击用 `force` 走真实 `onClick`。

### 8.7 G. 文档治理
- `07` 补「已知真机故障=是」，明确输出 `n/a` 不计 pass；`08` 原 ✅ 显式纠正留痕，不悄悄改。
- `04 LA-14` 以「按钮在 gutter 里」为前提，方向错，改正。
- 断言纳入：结构白名单 6 条、图标规格三元组 6 条、输入状态机 10 步、整页关系 7 条。
