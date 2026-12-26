# 查询结果表格 v1.4 交互与状态实施记录（2026-12-19）

设计依据：`design/mockup-2026-12-19/interaction-v1.4-board.html`
（截图 `design/mockup-2026-12-19/shots/interaction-v1.4-board.png`，已确认：行选、列选与单元格选区统一浅蓝，当前行中性灰）。

## 1. 确认后的交互口径

| 场景 | 行为 |
| --- | --- |
| 单击单元格 | 选中并成为活动格；活动格深蓝且无边框；同当前行其余格中性灰 |
| 拖拽多选 | 按下 4px 阈值后进入拖选，不使用 `elementFromPoint`，改用开始拖拽时缓存的视口矩形命中；拖出边界吸附最近可见格；置顶列优先命中 |
| 选区颜色 | 单元格、行、列与第一个选中格统一使用 `--db-row-sel` 浅蓝，不再用深浅区分活动格；行号仅在整行选区（行号点击/拖动/全选）时高亮；当前行 `--db-current-row` 中性灰 |
| 直接键入 | 选中单格/多格直接键入即可编辑；输入框透明无边框，不改变单元格底色；多格走入批量填入，键入时所有可写目标格实时同步显示草稿值；Enter 或点空白提交，Esc 取消并还原 |
| 双击编辑 | 双击/Enter/F2 才显示 1.5px 蓝色边框与光标；输入框首次挂载即为正确形态，不再闪跳或先出错框 |
| 点空白 | 单格与批量输入在失焦时提交当前草稿，保留修改，不再丢弃/回滚 |
| 撤销/重做 | 底栏常驻撤销、重做按钮（`row-undo`/`row-redo`），支持 `Ctrl/Cmd+Z`、`Ctrl/Cmd+Y`、`Ctrl/Cmd+Shift+Z`；输入框聚焦时保留原生文本撤销 |
| 保存对比 | 仍需点击「确认修改」保存时再进入「变更对比」面板，底栏保留取消/确认修改 |

## 2. 实现摘要

- `src/client/grid-copy/shell.tsx`：拖选几何缓存与矩形命中（`hitDragCell`/`hitDragColumn`/`hitDragRow` + 置顶列优先 + 边界吸附），Shadow DOM 可用。
- `src/client/data-grid.tsx`：`editMode` 在 `startEdit` 即落定（键入无框 / 光标蓝框）；输入框 class 默认光标态；`selectedRows` 仅在整行选区时高亮行号，列选区与普通框选不再刷蓝行号；失焦提交批量与单格草稿。
- `src/client/editable-grid-state.ts`：新增 `GridDraftHistory` 及 `recordGridDraft`/`replaceGridDraftCurrent`/`undoGridDraft`/`redoGridDraft`，50 步上限，无变化不入栈，新操作截断重做栈。
- `src/client/sql-workspace-tab.tsx`：`changed/draftRows/deletedRows` 合并为单一 `draftStoreRef` + 历史；改值、批量、粘贴、新增、删除、对比页撤销所选、右键赋值等统一走 `mutateDraft`；保存中内部同步走 `updateDraftCurrent`；真正提交后清历史避免部分提交被撤销复活。
- `src/client/sql/sql-tab-result-actions.tsx`：底栏编辑组常驻撤销/重做图标按钮与分隔线，保留未保存计数、取消、确认修改。
- `src/client/style.css` + `src/client/workspace/parts/theme/theme-tokens.ts`：新增 `--db-current-row`（浅色 `#EEF1F5` / 深色 `#242B35`）；复制网格当前行、选区、活动格、行号、列头选中色统一；编辑输入框去除透明态边框，光标态蓝框白底；底栏按钮与强制色规则补齐。生成物 `theme.css` / `style-css.ts` 已由 `npm run style:build` 重建。

## 3. 宿主主题选区灰根因修复（截图复核后补充）

实际宿主亮色主题把 `--dsw-alias-interactive-bg-hover-solid` 定为中性灰 `#F1F3F5`；`--db-row-sel` 之前映射到该宿主 token，导致真实运行时框选、行选、列选全部变灰，与 `--db-hover` / `--db-current-row` 几乎同色，只剩活动格 `--db-selection` 是蓝色。独立 fixture 没有宿主变量、落到自建蓝色，因此没暴露。

- `src/client/workspace/parts/theme/theme-tokens.ts`：从 `hostTokenAliases` 移除 `--db-row-sel`，选区固定使用插件自建色（浅色 `#E1EBFB` / 深色 `#2F4160`），不再跟随宿主中性灰 hover token；`--db-tree-sel` 与其它宿主别名保持原样。
- `src/client/data-grid.tsx`：移除每个可编辑单元格原生 `title` 里的「选中即可编辑 · 双击定位光标」提示与完整列头常驻 `title`，仅在列头/单元格文本真被省略时挂原生 `title`，避免悬停提示遮挡选区与数据行。
- `src/client/style.css`：`td.is-cell-selected` 也改用 `--db-row-sel`，与 `is-cell-range`、整行、整列完全同色；活动锚点格不再用 `--db-selection` 深一档，双击编辑仍用 1.5px 蓝框表示。
- 测试：`workbench-theme.test.mjs` 增加宿主别名后 `--db-row-sel` 仍为插件蓝的断言；`grid-values-ui-acceptance.mjs` fixture 注入真实宿主灰 hover token（`#F1F3F5`）并断言选区仍为 `rgb(225, 235, 251)`、未截断格/列头无原生 title。

## 4. 测试与验证（2026-12-19）

- `test/unit/client/grid-draft.test.mjs`：新增 5 条历史纯函数用例（无变化不入栈、撤销/重做往返、新操作截断重做、50 步上限、内部替换保留栈）。
- `scripts/grid-values-ui-acceptance.mjs`：
  - 旧保存弹窗定位更新（v1.3 起保存改为「变更对比」面板）：old `dialog[name=确认提交] button[提交修改]` → new sql `dialog[name=变更对比] button[/确认保存/]`；对象页仍保留旧契约。未删除或弱化原有断言。
  - 新增真实 `SqlWorkspaceTab` 交互块：选区/当前行颜色分离、拖选两格、无框直接键入、点空白提交、底栏撤销重做按钮与三种快捷键、双击蓝框、行/列统一浅蓝且列选不刷蓝行号。
- 临时探针补证：Shadow DOM 拖选 4 格命中正常；单格/批量敲入无框、失焦后值保留。

命令与结果：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | PASS |
| `npm run style:build && npm run style:gate` | PASS（style-css.ts 585357 bytes） |
| `node --experimental-strip-types --test test/unit/client/grid-draft.test.mjs` | PASS（15/15） |
| `node --experimental-strip-types --test test/unit/client/workbench-theme.test.mjs` | PASS（7/7，含宿主灰色不覆盖选区蓝） |
| `npm run test:unit` | PASS（1678/1678） |
| `npm run test:guards` | PASS（85/85） |
| `npm run build` | PASS |
| `node scripts/grid-copy-ui-acceptance.mjs` | PASS |
| `node scripts/grid-values-ui-acceptance.mjs` | PASS（含新交互块） |
| `node scripts/grid-column-pin-ui-acceptance.mjs` | PASS |
| `node scripts/style-gate-ui-acceptance.mjs` | PASS（0 项不达标） |

未验证 / 未改动：

- 真实 MySQL/SQLite 写库链路与 Electron 桌面端重装 tgz 的最终人工确认未做，沿用项目惯例列为真实环境验收。
- 旧区域类 L5 脚本（`ui-region-acceptance` 等）仍按更早版本契约断言，未在本轮改写；本轮只改与表格交互直接相关的验收脚本。
- 未改服务端定位与 DML 生成逻辑。

## 5. 变更对比大弹窗（2026-12-20 确认设计后实施）

设计稿：`design/mockup-2026-12-19/review-modal-v1.5.html` / `shots/review-modal-v1.5.png`。用户确认后追加要求：弹窗内支持直接修改新值，并支持按项部分还原（每行一个按钮）。

- `src/client/sql/save-review-panel.tsx`：
  - 通过 `createPortal` 挂到 `document.body`，层为 `position:fixed` 全视口遮罩，弹窗 `width:min(1160px,100%)`、`max-height:min(760px,calc(100dvh - 48px))`，不再嵌在结果区里覆盖列表。
  - 主体按结果集原列结构渲染整行表格：列头沿用结果列；修改格第一行划掉原文（灰、删除线），第二行加粗新值并浅蓝底；新增行整行绿色，未赋值列显示「默认值」；删除行整行红色加删除线。
  - 顶部保留分类页签（全部/修改/新增/删除，仅筛选不改变提交范围）；右侧「还原所选」按勾选批量还原；每行末尾都有「还原」按钮，只还原该行并同步重建待提交操作；全部还原后自动关闭弹窗。
  - 可编辑单元格单击（或聚焦后 Enter/F2）进入蓝框输入：修改行可改新值或未改列，改回原值即从对比表移除该列/该行；新增行可改已填列或「默认值」列；删除行不可改。Enter/失焦提交，Esc 只取消当前格输入不关闭弹窗；输入过程不触发全局快捷键。
  - 标题行目标信息、关闭按钮；底部「取消 / 确认保存 N 项」，阻塞项仍显示「缺少键」告警且禁止勾选/编辑/提交。
- `src/client/sql-workspace-tab.tsx`：`SaveReviewItem` 改为携带整行 `cells`；新增 `editReviewCell` 把弹窗内改值写回同一份草稿与撤销历史，`applyReviewDraft` 统一重建待提交操作并刷新 `gridSave` 操作快照；改回原值/还原全部时关闭弹窗，保存时提交弹窗内改后的值。
- `src/client/style.css`：重写 `db-save-review-*` / `db-review-*` 样式为居中大弹窗表格；响应式改为 `@media (max-width:760px)`（弹窗已 portal 到 body，不再受结果区容器查询约束）；补齐强制色规则；生成物 `style-css.ts` 已由 `npm run style:build` 重建。
- `scripts/grid-values-ui-acceptance.mjs`：新增真实 `SqlWorkspaceTab` 保存对比块：fixed 全视口层与大弹窗宽度、原列结构表头、原文删除线 + 新值、新增「默认值」列编辑、弹窗内改值 Esc 取消/Enter 提交、改回原值移除项、分类筛选、批量还原所选、逐行还原按钮、全部还原自动关闭、确认保存弹窗内改后的值。

验证（2026-12-20）：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | PASS |
| `npm run style:build && npm run style:gate` | PASS |
| `npm run build` | PASS |
| `npm run test:unit` | PASS（1678/1678） |
| `npm run test:guards` | PASS（85/85） |
| `node scripts/grid-values-ui-acceptance.mjs` | PASS（含 review modal 块） |
| `node scripts/grid-copy-ui-acceptance.mjs` | PASS |

未验证：真实 MySQL/SQLite 写库链路与 Electron 桌面端重装 tgz 的最终人工确认未做；旧区域 L5 脚本仍按更早契约存在历史失败，非本轮引入。
## 6. 查找增加替换（2026-12-20，详情与表格）

需求：查找增加替换；字段详情与结果表格都加。

- `src/client/grid-search/replace.ts`：新增纯函数 `replaceTextOnce` / `replaceTextAll` / `planGridReplace`。按字面量替换（替换串里的 `$` 等不作模板解释），`matchCase` 与查找一致；大小写不敏感时保留未命中部分原大小写；`needle` 与查找同样 `trim()`。
- 表格（`src/client/data-grid.tsx` / `query-result-grid.tsx` / `grid-search/bar.tsx`）：
  - 查找浮层尾部新增替换展开按钮（`展开替换/收起替换`），展开后第二行是「替换为」输入框与「替换」「全部替换」；浮层不额外加宽，第二行独占，不挤压第一行控件。
  - 「替换」只改当前命中格内的第一处匹配（同一格多次命中可连续点击）；「全部替换」改所有可编辑命中格内的全部匹配。替换走 `DataGrid.replaceMatches` 的统一可写判定（只读列、待删除行、新增草稿列、二进制、未完整读取、NULL 均按原规则跳过），通过 `onApplyEdits({source:'replace'})` 一次性落入草稿：SQL 结果一格撤销回滚整批，替换后仍可撤销/重做。
  - 结果不可写（无 `onApplyEdits` 或只读且不可新增草稿）时替换入口禁用；只读列等命中跳过并在底栏提示「已替换 N 格 · 跳过 M 个不可编辑格」/「当前匹配不可编辑。」。
  - 焦点丢失兜底：全部替换后命中归零时按钮变禁用会把焦点丢回 body，新增窗口级 Esc 监听收起查找浮层并回焦网格；监听避开其他 `role=menu`/弹窗，避免抢走右键菜单的 Esc。查询条件切换为「查找字段」时自动收起替换行，字段范围不支持替换。
  - `object-workspace.tsx` 补上 `onApplyEdits` / `onHint` 接线，使对象页表格同样支持替换（与 SQL 共用批量草稿入口）。
- 字段详情（`src/client/cell-detail-viewer.tsx` + `style.css`）：
  - 恢复并整理详情自己的查找替换浮层：默认只显示查找行（输入、命中计数、上一处/下一处/关闭），行尾下箭头展开替换行；`Ctrl+F` 在详情展开且焦点/指针位于详情内时归详情，网格 `useFindShortcut` 在焦点/悬停于 `.db-cell-detail-viewer` 时跳过。
  - 编辑态：查找命中用 textarea 选区定位；「替换」替换选区起点之后/环绕到的第一处，「全部替换」替换草稿内全部命中；只改草稿，仍由「应用到单元格」写回。只读/二进制/NULL 值：查找与高亮可用，替换输入和按钮禁用。
  - Esc：查找浮层内 Esc 只收浮层不收起详情；详情内其他控件/正文聚焦 Esc 仍按原逻辑。搜索词变化、切换格式/结构化、切换单元格都会清理命中位置/浮层状态。
- `scripts/grid-replace-ui-acceptance.mjs`（+ `npm run test:grid-replace`）：真实 SQL 工作区/QueryResultGrid + CellDetailViewer 覆盖单次替换、Esc、撤销/重做、全部替换一次撤销、大小写符合、只读跳过与提示、替换行布局不越界、详情 Ctrl+F 归属、查找上下处、替换当前/全部、应用到单元格、Esc 只收浮层、只读详情替换禁用。
- 验证（2026-12-20）：`npm run typecheck` PASS；`npm run style:build && npm run style:gate` PASS；`npm run test:unit` PASS（1680/1680，新增 2 个替换单测）；`npm run test:guards` PASS（85/85）；`npm run build` PASS；`npm run test:grid-replace` PASS；`grid-values-ui-acceptance` / `grid-copy-ui-acceptance` / `grid-column-pin-ui-acceptance` PASS。历史脚本 `grid-search-fields-ui-acceptance` 仍因旧入口 `.db-grid-find-entry`（受控查找不再渲染）失败、`style-gate-ui-acceptance` 仍有 `db-conn-tree` 容器参与度历史失败，均非本轮引入。

## 7. 批量编辑脏态与对象页撤销收口（2026-12-20）

问题：单格输入已能在不失焦时点亮「确认修改」，但多选直接键入走的批量填入路径没有上报编辑脏态，底栏「确认修改」/对象页「保存」仍要等失焦或 Enter 提交批量后才可点；对象页「撤销」也没有清空 `changed`，且丢弃草稿时不会收掉网格里未提交的编辑输入。

- `src/client/data-grid.tsx`（SQL / 对象页共用）：`markDirty` 统一单格与批量编辑的脏态上报；`startBulk` 首次键入即上报 true，`changeBulk` 输入过程持续保持 true，`closeBulk`（Esc/取消/切换）上报 false；`flushPendingRef` 批量提交前先收口；新增 `DataGridHandle.cancelPending()` 丢弃未提交的单格或批量输入。
- `src/client/sql-workspace-tab.tsx` / `src/client/object-workspace.tsx`：丢弃本页草稿前调用 `cancelPending()`；对象页 `discardEdits` 同时 `setChanged({})`、`setEditingDirty(false)`，与 SQL 页撤销口径一致。
- `scripts/grid-values-ui-acceptance.mjs`：补充批量输入时不失焦保存按钮即启用、Esc 取消后脏态熄灭、单格输入即启用、对象页批量输入启用「保存」及「撤销」清空选中改值与输入框的断言。
- 验证（2026-12-20）：`npm run typecheck` PASS；`node scripts/grid-values-ui-acceptance.mjs` PASS（pageErrors 0）；`npm run test:fast` PASS（1907/1907）；`npm run build` PASS。
