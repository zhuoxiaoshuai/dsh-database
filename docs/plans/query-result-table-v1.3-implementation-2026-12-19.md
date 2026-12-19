# 查询结果表格与详情 v1.3 实施计划

> 状态：**待确认，未改产品源码**。设计依据：`design/mockup-2026-12-19/README-table-redesign.md` v1.3 与四张 v1.3 展板；评审记录见 `design/mockup-2026-12-19/REVIEW-table-redesign-v1.md`。
>
> 目标：把 v1.3 的视觉、编辑、批量填入、复制/粘贴、保存前对比与置顶列落到 SQL 查询结果表格（含同卡片详情），保持既有写入安全边界，不扩展到组件稿、Kafka/Redis 页面或表结构页面。

## 1. 结论先行

建议拆成 **8 个可独立验收的批次**，按依赖顺序推进：

`基线确认 → 视觉壳层与详情 → 置顶列吸左 → 所见即所得单格编辑 → 多选/行选/列选批量填入 → 行复制与 Excel 粘贴 → 保存前对比与安全定位 → 查找浮层/暗色/全量验收`

开工前必须先确认 4 个会影响行为或范围的决策（详见 §5）：

1. 置顶列是否本轮做**真正横向吸左**（现状只把列移到显示顺序最前）。
2. 主键列是否算只读（设计文案写“主键/自增/二进制跳过”，但现状允许编辑可写主键）。
3. 行删除是否改为**待保存草稿**，统一进对比页再保存（现状删除会立刻弹确认框并写库）。
4. 唯一键定位是否本批补齐服务端能力；建议先做“无键禁止猜测更新/删除”的安全底线，再单独立项补唯一键。

## 2. 现状与影响范围

### 2.1 关键现状

| 项 | 现状 | 与 v1.3 的差距 |
| --- | --- | --- |
| 结果外壳 | `QueryResultFrame` 被 SQL、Kafka、Redis、AI 协作、归档/只读结果共用 | 不能直接改全局底栏；SQL 结果需要 opt-in 的紧凑形态 |
| 结果表格 | `QueryResultGrid` 包 `GridCopyShell` + `DataGrid`，`QueryResultGrid` 还被 `object-workspace.tsx` 使用 | 交互改动要按 props 分层，不能误伤对象表与只读网格 |
| 编辑 | 双击/F2 进入 `<input class="db-cell-editor">`，有输入框皮肤；仅单格 | 需要所见即所得、单击选中可键入、双击/Enter/F2 才出光标，以及多格写入 |
| 选区 | `GridCopyShell` 内部管理 `GridSelection`（range / columns），`DataGrid` 仅消费渲染 | 批量填入需要把“选区 → 选区内可编辑格 → 草稿”变成统一模型，并补行选整行能力 |
| 复制/粘贴 | 已有行号区右键复制整行 TSV、系统剪贴板写入 | 缺“最近复制行”记忆、粘贴为新行、Excel TSV 多行多列粘贴与超表尾补草稿 |
| 保存 | 修改/新增/删除通过 `useGridSave.prepare` 打开 `ConfirmWriteDialog`；删除立即起操作 | 需要保存前对比页、按行 before→after、单条/批量撤销；删除改为草稿 |
| 定位 | `maintenance-capability.mjs` 只输出 `primaryKeys/resultPrimaryKeys`；`dml-plan.mjs` 无完整主键时回退整行旧值 WHERE | 设计规则是主键 → 唯一键 → 禁止猜测更新/删除；服务端必须同步收紧，不能只做前端提示 |
| 置顶列 | `grid-column-order.ts` 只改显示顺序；`data-grid.tsx` 只有 pin 图标与取消回调，没有横向 sticky | 需要 sticky offset、滚动边界、首列主色条与 24px 命中区 |
| 查找 | 已有底部左侧浮层 `GridSearchBar` 与 5 个条件 | 入口移到最小状态条，浮层仍按需出现在表格卡片内，不占列表上方 |
| 详情 | `CellDetailViewer` 已可折叠/展开、拖拽、长文本加载/下载/应用 | 需要与结果表格同一卡片、同一左右边界，不新增子卡片 |

### 2.2 已核实的事实与基线提醒

- 当前分支：`cleanup/d0-redundancy`；工作树存在**大量与本任务无关的未提交改动**（测试重组、文档、`.cursor` 等）。本计划严禁 `reset`、`checkout --`、`clean` 或覆盖这些改动；实施前须先确定隔离方式（推荐新建独立 worktree/分支或由用户确认提交基线）。
- `test/fixtures/workspace-sources.tsx` 当前存在；评审中“`src/client/workspace-sources.tsx` 缺失”的描述需在开工时重新跑一次 `test:style-gate` 验证，不直接当成本轮阻塞。
- `style-gate-metrics.mjs` 保持表头 ≤30、数据行 ≤28、字号 ≥12，不新增豁免；`src/client/style-css.ts` 是 `npm run style:build` 生成物，不手改。
- `src/client/data-grid.tsx` 的行号列宽常量目前是 36（设计板量测为 40），吸左偏移必须与最终列宽同源，不允许两套尺寸。

## 3. 分批实施计划

### 批次 0：开工基线与隔离

**目的**：先确认可复现基线与测试护栏，避免在混杂工作树上盲改。

- 记录 `git rev-parse HEAD` 与 `git status --short`，确认使用独立分支或 worktree；不触碰无关改动。
- 确认设计稿基线：`README-table-redesign.md` 与 `shots/table-*-v1.3.png`。
- 检查现有门禁基线并按实际情况登记失败（不掩盖存量失败）：
  - `npm run typecheck`
  - `npm run style:build:check`
  - 表格相关单测：`test/unit/client/{grid-column-order,grid-copy,grid-draft,grid-search,query-view-readonly,query-views}.test.mjs`
  - L5 冒烟：`npm run test:sql-workspace`、`npm run test:column-pin`、`npm run test:grid-copy`、`npm run test:style-gate`（若夹具仍缺失，记录原因并先修测试夹具）
- 确认 `test/support/tsx-harness.mjs`、`temporaryDirectory` 等共享辅助可用；新测试按 `docs/testing-strategy.md` 放层，不写源码文本正则断言。

**验收**：基线报告写入任务记录；工作树没有新增过程文件。

### 批次 1：结果壳层、最小底栏、详情归卡片

**范围**：先改外观骨架，不先动编辑语义。

**主要文件**
- `src/client/workspace/parts/layout/query-result-frame.tsx`：为 SQL 结果增加 opt-in 紧凑形态（或独立包装组件），保留其他调用方的页脚/动作兼容。
- `src/client/query-result-grid.tsx`、`src/client/sql-workspace-tab.tsx`、`src/client/sql/sql-tab-result-actions.tsx`、`src/client/results.tsx`。
- `src/client/cell-detail-viewer.tsx`、`src/client/query-detail-layout.ts`。
- `src/client/style.css`（新规则挂 `.db-data-grid` / SQL 结果自有类；改后跑 `npm run style:build`）。

**具体改动**
- 取消 SQL 结果区常驻 40px 工具条；结果栏收到 32px，只保留页签、状态、导出单入口与收起。
- 底部状态条收到 26px：左侧 `共 N 行 · X ms`；右侧轻量文本操作 `＋ 新增行 / 删除 / 查找 Ctrl F / 分页 ‹ 1 / 12 › / 50 行/页`；只有一页时隐藏分页；编辑相关入口只在可编辑时出现；窄档（620/720/900/1100）按设计分档收敛且无横向溢出。
- 导出合并为结果栏单入口菜单：当前页/全部分组；保留导出中取消与进度提示。
- 查找入口按钮迁入状态条（绑定现有 `searchOpen` 状态），旧表格内独立 find-entry 移除；浮层细节在批次 7 收尾。
- 详情预览条 28px、展开面板约 178px，作为表格卡片内部底边区域，与表格共用左右边界和背景，无子卡片/圆角/阴影；保留拖拽高度、格式下拉、换行、复制、应用到单元格、下载、长文本未完整读取提示、选中单元格切换更新等既有能力。
- 不改 Kafka/Redis/AI 协作/对象工作区对 `QueryResultFrame` 的默认外观；如新增样式只作用域到 SQL 结果容器。

**验收**
- 1100/900/720/620 四档无横向溢出、无控件裁切，状态条高度稳定 26。
- 结果区/详情切换不引起表格高度跳动；`query-result-frame-keep-body`、`sql-pane-layout`、`query-detail-layout` 等相关测试通过或按新契约更新（附 old→new 说明）。
- `npx playwright`/现有验收脚本补四档截图或尺寸断言；与 v1.3 展板做并排核对。

### 批次 2：置顶列真正吸左

**主要文件**
- `src/client/grid-column-order.ts`（或新增纯函数模块 `src/client/grid-pinned-layout.ts`）：计算置顶区顺序、sticky left 偏移、首列主色条标记、是否需要边界阴影。
- `src/client/data-grid.tsx`、`src/client/grid-copy/menu.tsx`、`src/client/grid-copy/shell.tsx`、`src/client/query-result-grid.tsx`。
- `src/client/style.css`：`.db-data-grid` 作用域内的 sticky、图钉 24×24、首列 2px `--db-accent`、横滚边界 `--db-line-strong` + `--db-shadow-soft`、暗色令牌。

**具体改动**
- 列头右键菜单：未置顶显示「置顶列」，已置顶显示「取消置顶」，有置顶列时「恢复默认列顺序」可用；保留现有 `grid-column-order.ts` 顺序语义（置顶按先后排在行号栏后）、仅当前 SQL 页签内存生效，不持久化、不改后端。
- 图钉键：图标 12，命中区 ≥24×24，`aria-pressed`；已置顶可点击取消；仅第一列置顶列有左侧 2px 主色条，后续列不重复画竖条。
- 行号栏与置顶列横向滚动时吸左固定；置顶单元格背景不透明，正常/hover/选中列/选中格/未保存状态/草稿行均正确叠加；未置顶列从下方滑过并被裁切。
- 仅 `scrollLeft > 0` 时显示置顶区右边界；列宽拖拽/调整后 sticky 偏移和边界随宽度更新；`data-col` 与所有数据坐标仍用原始列下标。
- 处理虚拟滚动占位行 `colSpan`、列表宽 `measureGridWidths` 的图钉预留宽度（如命中区变化导致预留宽度调整需同步测宽）。
- 非 SQL 调用方不传 `columnViews`/pin 回调时维持原行为；基础视觉改动仅作用于 `.db-data-grid`。

**验收**
- 单列/多列置顶、横滚中固定、取消置顶回原位、恢复默认顺序、拖拽列宽、排序/列选/编辑叠加、暗色全部通过。
- 新增纯函数单测（顺序/偏移/首列标记/取消置顶）并扩展 `scripts/grid-column-pin-ui-acceptance.mjs`，断言真实 `scrollLeft` 后图钉列边界不动、边界阴影只在滚动时出现。

### 批次 3：所见即所得单格编辑（含光标模式）

**主要文件**
- `src/client/data-grid.tsx`：编辑呈现与键盘入口。
- `src/client/editable-grid-state.ts`：草稿计算、行号未保存标记、下一格移动。
- 可选新增 `src/client/grid-cell-editor.tsx`（透明覆盖式编辑控件）。
- `src/client/style.css`。

**具体改动**
1. **先做技术验证 spike（不先铺 UI）**：对比透明 `<input>` 覆盖与 `contentEditable` 方案，必须验证：
   - 中文 IME 组合输入（compositionstart/end）不丢字、不中断；
   - 文本插入光标定位、拖选原文、复制粘贴、Esc/Enter/Tab；
   - 与显示态计算样式一致：字号 12/400、行高 28、内距 0/8、背景透明、无边框/阴影/圆角，不换行不位移；
   - 虚拟滚动与列宽拖拽、横向滚动下覆盖位置正确。
   验证通过后选定一种方案，禁止双实现。
2. **触发层级**
   - 单击选中单元格：外观与普通显示态一致；此时直接键入可打印字符或 `Ctrl/Cmd+V` 进入修改（单格替换式，首键覆盖）。
   - 双击、`Enter` 或 `F2`：进入“光标模式”，出现文本插入光标，鼠标指针为工字型（`cursor: text`），可在原文任意位置插入/删除/局部选择；不增加任何编辑框皮肤。
   - `Enter`/`Tab` 提交并移到下/右一格；`Esc` 取消恢复原值；失焦提交规则与现有一致并在实现中明确。
3. **状态与提示**
   - 未保存改动不改单元格皮肤，只在行号栏显示 4px 琥珀点（title/aria-label）；新增行行号显示「新」。
   - 底部状态条提示改为「选中即可编辑 · 双击定位光标」（窄档「选中即可编辑」）；清除旧“双击编辑”提示与 title 文案。
   - 有未保存改动时显示轻量未保存操作岛：`N 处修改 · 查看变更 · 撤销 · 保存修改`，点保存/查看变更进入对比页（批次 6）。
   - 长文本、未完整读取、二进制、复杂类型、只读/无权限/批量结果沿用现有拦截与提示，不偷偷绕过 `lockedReason`；长文本仍引导详情面板。
4. **数据语义**
   - 仍写入现有 `changed`/`draftRows` 草稿，不直接写库；`onEditDirty` 让保存/撤销在输入过程中即可用。
   - 保存后 `applySavedEdits` 的原地并回语义保持不变；重新查询/切换结果集时清理未保存态并给出既有提示。

**验收**
- 计算样式四态（普通/未保存/输入中/光标模式）逐项断言：无 `<input>` 可见皮肤或自定义皮肤已完全透明同排版；无 `.db-cell-editor` 可见边框/底色/阴影。
- 键盘走查：单击+输入、双击定位、Enter/F2、Esc、Tab、复制粘贴、中文 IME、只读格提示、长文本进详情。
- 现有单格编辑/保存单测更新，并保留能区分旧“双击才可编辑”与新“单击即可键入”的行为断言。

### 批次 4：多选 / 行选 / 列选统一批量填入

**主要文件**
- `src/client/grid-copy/selection.ts`：选区模型扩展（行选整行；必要时由 `GridCopyShell` 提升为受控 selection，供编辑与状态条共用）。
- 新增 `src/client/grid-bulk-fill.ts`：选区枚举、可编辑判定、同值写入草稿、计数与只读跳过（纯函数，L1 直测）。
- `src/client/grid-copy/shell.tsx`、`src/client/data-grid.tsx`、`src/client/query-result-grid.tsx`、`src/client/sql-workspace-tab.tsx`。
- `src/client/style.css`。

**统一规则**
- 选区来源：框选（现有 range/Shift 连选）、行选（点击/拖选行号，支持 Shift/多行）、列选（点击列头/Shift 连选多列）；`Ctrl/Cmd` 非连续追加列为可选扩展，本轮不做、不画成已支持。
- 范围：仅当前结果集**已载入**的行；列选作用于当前已载入行，不得暗示修改数据库全表。
- 可编辑判定复用现有 `lockedReason` 与维护能力白名单（含只读、自增/生成列、二进制、复杂类型、未完整读取、非维护范围列）；**不另写一套判定**。
  - 待确认点：设计文案把“主键”列为跳过项，但现状主键若可写是允许编辑的。推荐以服务端 capability 为准，只有服务端标为不可编辑才跳过；若产品决定主键一律禁改，则在 `maintenance-capability.mjs` 统一标记，不在前端硬编码。
- 交互：直接键入进入批量填入；锚点格以显示态样式显示输入文本，其余选中格保持原值并保留浅蓝选区；提示「已选 N 格 · 可写入 M 格 · Enter 填写」；`Enter` 写入选区所有可编辑格，提示「已写入 N 格 · 跳过 M 个只读格」；`Esc` 取消且不改任何值；全只读阻止输入并提示「所选列/单元格不可编辑」。
- 提交后：受影响行行号点、未保存岛计数、对比页按行展示 before→after 与单条/批量撤销统一走同一草稿模型。
- 虚拟滚动：选区与批量写入基于数据模型而非 DOM，只渲染窗口内的行也必须被正确写入；批量更新一次性合并成一次 state 更新，避免逐格 setState。
- 当 `readOnly`、`staleResult`、`uncertainSave` 或结果切换时，禁止进入批量编辑并清理输入状态。

**验收**
- 纯函数单测覆盖：框选跨行跨列、列选、整行/多行选择、草稿行+已有行混合、只读跳过计数、全只读阻止、跨置顶列按显示顺序但不丢原始列坐标。
- 交互验收：选区输入/提交/取消、提示文案、行号点、未保存岛、保存对比页联动；120+ 行虚拟滚动下全列批量写入正确。

### 批次 5：行复制、新增行粘贴、Excel TSV 粘贴

**主要文件**
- 新增 `src/client/grid-paste.ts`：TSV 解析（引号、制表符、换行、CRLF、空单元格、不规则列数）与粘贴计划（纯函数）。
- `src/client/grid-copy/shell.tsx`、`src/client/grid-copy/menu.tsx`、`src/client/query-result-grid.tsx`、`src/client/sql-workspace-tab.tsx`、`src/client/data-grid.tsx`。

**具体改动**
- **最近复制行**：沿用行号区右键「复制整行内容」（TSV 复制语义）；复制后记住“最近复制行”（绑定当前结果/表，结果切换时失效）；底部状态条/操作岛显示 `已复制 1 行 · 粘贴为新行`，无草稿行也可一键新增并粘贴。
- **新增行粘贴**：`＋ 新增行` 后聚焦首个可编辑格；`Ctrl+V` 或点「粘贴已复制行」按列填入；自增/主键/只读列自动跳过并提示「已粘贴 1 行 · 跳过 N 个只读列」；保持新增草稿行状态（行号「新」、计入未保存岛）。
- **Excel 粘贴（TSV）**：
  - 只通过 React 的 `onPaste` / `event.clipboardData.getData('text/plain')` 处理，**禁止**静默调用 `navigator.clipboard.readText()`；在编辑器/CodeMirror 等输入控件内不劫持粘贴。
  - 从当前锚点格向右向下铺开；只写入可编辑/可插入列；只读列跳过并计数；行数超出当前表尾时自动追加草稿行（多行=多条新增行）；超出列数忽略并提示；空剪贴板/解析失败明确提示且不改原值。
  - 多选 >1 格时不做把同一份剪贴板重复填进每个选区；按锚点单向铺开（实现时给明确提示）。
  - 不猜表头映射、不自动跳过首行；如复制了表头由用户自行删去，README 与提示写清。
- 所有粘贴结果只进入未保存草稿，进入保存对比页，支持单条/批量撤销。

**验收**
- L1：TSV 解析器表驱动单测（引号内换行/制表符、空字段、尾随换行、CRLF、列数不一致）；粘贴计划纯函数单测（锚点、只读跳过、超表尾补草稿、超出列忽略、空输入无副作用）。
- L5/集成：行复制后状态条动作、新增行粘贴、Excel 2×3 粘贴、超过表尾自动加草稿、只读列跳过与提示；真实 Excel 剪贴板人工验收单独记录，不用伪造结果。

### 批次 6：保存前对比页、单条/批量撤销、安全定位

建议拆成 6A（产品内草稿与对比页）与 6B（服务端安全定位）两个独立提交/评审点。

#### 6A：待保存草稿 + 对比页

**主要文件**
- `src/client/sql-workspace-tab.tsx`、`src/client/sql/use-grid-save.ts`、`src/client/editable-grid-state.ts`。
- 新增 `src/client/save-review-panel.tsx`（或 `src/client/sql/save-review-panel.tsx`）。
- `src/client/confirm-write-dialog.tsx` 保留给对象表/CSV 等现有调用方，不粗暴替换全部确认框；SQL 结果改走新面板。

**具体改动**
- **删除改为待保存草稿**（需确认）：点删除/右键删除把选中已加载行标记为待删除并暂存快照，不立即写库；行从网格隐藏或在对比页列为“删除”；支持撤销恢复；保存前不产生任何数据库副作用。
- 对比页覆盖在结果区：约 900 宽、`max-height: min(720px, 80vh)`；头部显示目标表/连接与 `修改 N · 新增 N · 删除 N`；按修改/新增/删除分组；每项展示定位 key pill、仅改动字段 before→after（旧值弱化/删除线，新值强调），未改字段折叠“其余 N 列未改动”；每项「撤销此条」；顶部「全选 / 已选 N 条 + 撤销所选 (N)」；底部「返回表格」/「确认保存 N 项」。
- 复选框只用于批量撤销，不改变保存范围（保存当前可定位的变更列表）；全部撤销后回干净表格并重算行号点/未保存岛。
- 保存中：主按钮原地 spinner 且禁止关闭/撤销/逐项操作；沿用现有 `saveDmlOperations` 的顺序提交、失败/未知结果处理、保存成功后 `applySavedEdits` 原地并回；保存失败或结果未知时保留草稿与提示，不假装成功。
- 保存入口：未保存岛/状态条「保存修改」打开对比页；已有 `ConfirmWriteDialog` 的 SQL 路径迁移到新面板，其他调用方保持不变。

**验收**
- 对比页交互：单条撤销、勾选批量撤销、全选/取消、计数与行号点/未保存岛同步、空撤销回干净、保存中禁用、失败保留草稿。
- 单测：草稿操作汇总（修改/新增/删除数量、撤销单条/批量、无键项处理）；L5：完整编辑→查看变更→撤销/保存路径。

#### 6B：主键 → 唯一键 → 无键阻断（安全关键）

**主要文件**
- `src/shared/maintenance-capability.ts`、`src/shared/maintenance-capability.mjs`、`src/host/maintenance-capability.mjs`。
- 新增/复用共享定位模块（如 `src/shared/row-locator.mjs`）：从 metadata 解析主键与唯一键，产出结果列 key 信息。
- `src/host/dml-plan.mjs`：移除“无完整主键时整行旧值 WHERE”回退，改为只接受完整且非空的主键或唯一键定位；否则拒绝 UPDATE/DELETE。
- `src/client/sql-workspace-tab.tsx`、`src/client/editable-grid-state.ts`、`src/client/object-workspace.tsx`（共享能力需回归）。

**具体改动**
- 服务端能力新增唯一键结果字段（命名实现时统一，如 `resultUniqueKeys: { name?: string; columns: string[] }[]`），来源为 metadata 中唯一索引/唯一约束；排除表达式索引、部分索引（有过滤条件）、含 NULL 可能无法唯一定位的列；要求结果中包含完整直接来源列。
- 客户端定位优先级：主键（单列/联合，完整且非空）→ 唯一键（完整且非空）→ 不可安全定位。删除/修改的无键项在对比页显示 warn，禁止生成 UPDATE/DELETE；只允许新增草稿保存；没有可定位项时主按钮禁用。
- 服务端 `dml-plan.mjs` 必须独立执行同一判定（不能只靠前端）；`maintenance-capability.mjs` 的 `locatable/canUpdate/canDelete` 同步收紧，避免前端先放行再在保存时失败。
- 唯一键支持需逐个方言核对 `inspect` 返回的 `indexes/constraints` 形状（MySQL/SQLite/PostgreSQL/SQL Server/Oracle/OceanBase 等）及 `status: 'actual'`；元数据缺失时宁可走“无键不可定位”，不猜。
- 兼容/风险：现有依赖整行 WHERE 回退的行为测试需按新安全契约更新，保留“无键被拒绝”的反向断言；对象表页取消/删除也受服务端收紧影响，必须回归。

**验收**
- L1/L2：主键/联合主键/唯一键/联合唯一键/含 NULL/部分索引/元数据缺失各用例；`dml-plan` 生成 SQL 只使用主键或唯一键做 WHERE，无键抛错；客户端对比页 key pill 与阻断状态一致。
- 受控集成：SQLite/MySQL fixture 至少覆盖主键与唯一键各一条 UPDATE/DELETE 预览+执行；对象表/CSV 既有维护路径回归。
- 若用户决定唯一键不进本批：仍落 6B 的“无键禁止猜测”安全底线（仅允许主键），把唯一键能力列为后续独立批次。

### 批次 7：查找浮层收尾、暗色、可访问性与全量验收

**范围**
- 查找：入口仅保留在底部状态条（`查找 Ctrl F`）与 `Ctrl/Cmd+F`；触发后查找条浮在表格卡片内底部左侧（距左 10/距底 8、高 36），条件面板在其上方；保留五条件（查找数据/查找字段/全部高亮显示/递进搜索/大小写符合）；Esc/点外部关闭不留占位；输入框聚焦不抢编辑器快捷键。验证 `grid-search` 单测、`test:grid-fields` 和新增浮层定位断言。
- 暗色与可访问性：所有新样式只走 `--db-*` 令牌；核对暗色主视图、底栏、未保存岛、对比页、详情、置顶列、查找浮层；主按钮 `--db-on-accent`；`:focus-visible` 2px accent + offset 2；`forced-colors`、`prefers-reduced-motion` 兜底；控件命中 ≥24。
- 样式门禁：可见字号仅 12/13/15/22、字重仅 400/700、表头 30/数据行 28、圆角 6/8/10、无硬编码 hex；`style.css` 改动后 `npm run style:build && npm run style:build:check`。
- 验收脚本同步：布局删掉 40px 工具条、改底栏后，`scripts/verify-modules/{m06-result-head,m07-result-grid,m08-result-strips}.mjs` 等旧锚点需要更新（评审统计 165 处）；更新锚点以匹配新布局契约，不删除行为覆盖。补一条 v1.3 专项 L5 验收（可并入现有脚本或新增 `scripts/table-v13-ui-acceptance.mjs` 并注册），覆盖：四档宽度、WYS 样式、批量填入、粘贴、对比页/撤销、置顶列吸左、查找浮层、暗色。
- 更新说明文档（不重写历史设计稿与评审记录）：在 `docs/` 增加实施记录，更新 `README-table-redesign.md` 对应状态为“已实现”并注明未验证项。
- 清理所有临时截图/探针/profile；只保留最终验收产物。

**最终门禁建议**
```text
npm run typecheck
npm run style:build && npm run style:build:check
npm run test:unit          # 或定向 grid-* / editable-grid-state / maintenance 单测
npm run test:fast          # unit + contract + guards
npm run test:sql-workspace
npm run test:grid-copy
npm run test:grid-fields
npm run test:column-pin
npm run test:execution-boundary
npm run test:grid-unknown
npm run test:style-gate
npm run test:theme-ui
npm run test:object-structure
```
以及新增/扩展的 v1.3 L5 专项脚本。真实数据库写入（SQLite/MySQL）与 Electron 桌面端重装 tgz 验收单独列为真实环境验证，不以单测通过代替。

## 4. 风险与防回归要点

1. **共享组件影响面**：`DataGrid`/`QueryResultFrame`/`QueryResultGrid` 被对象表、只读结果、Kafka/Redis、AI 协作等复用。所有行为通过 opt-in props/回调开启；SQL 结果先全量启用，其他调用方保持原行为或只共享明确批准的基础样式。
2. **编辑方案先验证 IME**：透明 `<input>` 与 contentEditable 的取舍必须在批次 3 开头做真实验证；中文输入法组合态、光标、拖选、虚拟滚动、横向吸左叠加任一不通过就不能开铺。
3. **选区与虚拟滚动**：批量填入/粘贴/撤销都基于数据模型计算，不能只操作 DOM；超过 120 行时只渲染窗口行不等于选区只在窗口内。
4. **写入安全**：6B 是写语义改造，必须服务端与客户端共用一套 key 规则，禁止只改 UI 提示；无键时的整行 WHERE 回退是当前能力，移除前要确认旧测试与调用方并保留反向断言。
5. **测试契约更新**：布局/编辑/删除流程变化会导致既有验收脚本和单测失效，按 `docs/code-review-charter.md` 与 `docs/testing-strategy.md` 记录 old→new 映射与理由，不弱化旧断言来“变绿”。
6. **工作树保护**：当前分支大量未提交改动不属于本任务；不执行破坏性 Git 命令，不让本任务产物混入无关文件。

## 5. 需要用户确认的决策

1. **置顶列吸左**：是否纳入本轮实现（推荐纳入；现状只是顺序置顶，真正横向固定需要新增 sticky 偏移与边界状态）。
2. **主键可编辑性**：批量填入是否按设计文案强制跳过主键（推荐不额外硬编码，按服务端 capability；若产品要求主键不可改，由 server/capability 统一标记，单格与批量规则一致）。
3. **删除草稿化**：删除行是否先变待保存草稿、统一在对比页保存/撤销（推荐是，否则对比页和批量撤销无法覆盖删除）。
4. **唯一键服务端能力**：是否本批补齐唯一键元数据与 DML 定位（推荐先落 6A 对比页 + 6B 无键安全阻断，唯一键作为紧随的独立批次按方言逐一验收）。
5. **开工隔离方式**：当前 `cleanup/d0-redundancy` 工作树不干净，请确认是否新建独立 worktree/分支实施，避免影响现有未提交改动。

## 6. 总体验收口径

一轮实施完成需同时满足：

- 四档宽度（620/720/900/1100）主视图、编辑、对比页、详情无横向溢出与裁切；表头 30 / 数据行 28 / 状态条 26 / 预览条 28 / 详情 178。
- 单击选中可直接键入，双击/Enter/F2 出现文本光标与工字鼠标；四态样式与显示态一致，无编辑框皮肤；未保存标记只在行号栏。
- 框选/行选/列选统一批量填入，只读跳过与全只读阻止文案正确，计数准确，仅当前结果集已载入行。
- 行复制→状态条快捷粘贴为新行；Excel TSV 多行多列粘贴、超表尾补草稿、只读跳过、超出列忽略、空剪贴板不破坏原值；不静默读剪贴板、不猜表头。
- 保存前对比页按主键/唯一键/无键规则展示，单条与勾选批量撤销正确，保存中/失败/未知结果不丢草稿；服务端拒绝无键猜测 UPDATE/DELETE。
- 置顶列真实吸左，多列/取消/横滚边界/与编辑选中排序叠加/暗色正确，仅当前页签内存生效。
- 详情与表格同卡片；查找按需浮层保留五条件且不占列表上方；暗色、焦点、forced-colors、reduced-motion 达标。
- 受影响测试与验收锚点全部更新并说明映射，未跑项明确列为 NOT_RUN，工作区无临时过程产物。
## 7. 实施记录（2026-12-19）

已落地：
- 视觉：结果栏 32（页签 31 + 1px 底线）、底栏 26、表头 30、数据行 28、行号 40、详情预览条 28 / 展开 178；未保存操作岛与查找浮层按 v1.3 位置；暗色与 forced-colors 补齐；`--db-rtab-height` 由 35 改为 31，并同步 `style-gate` 与优化报告/计划中的旧口径。
- 交互：所见即所得单格编辑（透明输入四态）、置顶列真实吸左、多选/行选/列选批量填入、行复制与新增行粘贴、Excel TSV 多行多列粘贴、拖选结束回写锚点并清理旧焦点、保存前对比页（含阻塞项）、单条/批量撤销、详情同卡片、底栏查找入口与浮层。
- 数据安全：新增 `src/shared/row-locator.mjs`（主键 → 唯一约束 → 唯一索引），`maintenance-capability` 输出 `locatorKeys/resultLocatorKeys` 并在无键/结果缺键时禁止改删（新增不受影响）；`dml-plan` 拒绝无键整行猜测 UPDATE/DELETE，NULL 唯一键行不定位；部分/禁用/表达式/缺列唯一索引不参与定位。客户端结果键与对比页按同一口径阻塞提交，无键表仍可新增。

验证结果：
- 通过：`npm run typecheck`、`npm run style:build`、`npm run style:gate`、`npm run test:unit`（1672）、`npm run test:contract`（129）、`npm run test:guards`（85）、`npm run test:integration`（1421）、`npm run build`、`test/package-closure`（顺带修复 `scripts/package-closure.mjs` 中误留的 TS 泛型语法）、`style-gate-ui-acceptance`、`grid-column-pin-ui-acceptance`、`grid-copy-ui-acceptance`；真实组件 fixture 覆盖编辑/批量/粘贴/对比页阻塞/撤销/暗色。
- 未完成：旧区域 L5 脚本（`region-ga06-07`、`region-ga08-09`、`region-ga10-11` 及 `ui-region-acceptance` 中依赖旧查找槽/常驻页脚按钮的行为项）仍按 pre-v1.3 契约断言，未全部改写；`scripts/sql-workspace-ui-acceptance.mjs` 仍等待旧页签名「原查询」，实装页签名为「1 mysql · app」，且真实 `SqlWorkspaceTab` 中文 IME / 全链路保存未实机验收；真实 MySQL/SQLite 写入与 Electron 桌面重装 tgz 验收未做。
