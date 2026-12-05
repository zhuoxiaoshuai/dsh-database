# 公共件登记表与同类实现体检（stage-c · 制度层）

> 生效范围：m00–m14 全部模块。本文只约束「用哪个件」与「不许新建同类件」，不改任何模块的实现范围。
> 证据口径：文件路径 + 行号来自 2026-11-15 工作区实际代码；计数为 `rg` 命中数，不填估算值。

## 0. 效力

| 项 | 规则 |
|---|---|
| 登记件唯一 | 表 1 中标记「唯一实现」的类别，仓库内只允许一份实现；新模块只能用表 1 的件 |
| 复用需声明 | 每个模块开工时在任务卡写「复用件」清单（表 2 已给初值），未声明即视为不打算复用，评审直接打回 |
| 新建需申请 | 想新建同类实现，必须在任务卡写：① 现有件是哪几个；② 为何不可用（要能指向具体接口/行为差异）；③ 新件的收敛计划。三项缺一即打回 |
| 体检先于开工 | 表 3 的重复实现必须在**对应模块开工前**定统一方向，不允许「做到一半才发现有两套」 |
| 机器只判文件 | 机械校验只有 F1–F5（见 B 文档），不新增同类实现检查；「有没有两套实现」由独立评审 RV-2/RV-3 判，反例指纹只作评审线索 |

## 1. 公共件登记表

| # | 类别 | 唯一实现（路径） | 关键导出 | owner | 允许用法 | 反例指纹（评审线索） |
|---|---|---|---|---|---|---|
| SC-01 | tooltip / title 委托 | `src/client/workspace/parts/overlay/tooltip.tsx` | `WorkbenchTooltips` | m14（契约）/ m09（节点，rev6） | 只在工作台根挂一次，靠 `title` 属性委托成自定义气泡 | 组件内自建 `<div role="tooltip">`、自写 hover 计时器 |
| SC-02 | 二次确认 | `src/client/workspace/parts/overlay/confirm.tsx` | `useWorkbenchConfirm`、`ConfirmationHost`、`ConfirmOptions` | m14 | 破坏性动作一律 `await confirm({title,body,danger})` | 新写 `window.confirm(`；新写第二套 `<DialogFrame footer={取消/确认}>` 组合 |
| SC-03 | DML 写保护确认 | `src/client/confirm-write-dialog.tsx` | `ConfirmWriteDialog` | m03 | 仅供「执行写语句前」用；已复用 `DialogFrame` | 派生第三个「写保护」变体 |
| SC-04 | 对话框外壳 | `src/client/workspace/parts/overlay/dialog-frame.tsx` | `DialogFrame` | m14（契约）/ m09（节点，rev6） | 所有模态 | 新增自建 `role="dialog"` 容器（现存唯一例外见 `overlay/action-menu.tsx` 的帮助浮层，属 popover 不是模态） |
| SC-05 | 下拉/菜单浮层 | `src/client/workspace/parts/overlay/menu.tsx` + `action-menu.tsx`（底层 `floating-surface.tsx`） | `MenuSurface`、`ActionMenu`、`useFloatingSurface` | m04（契约）/ m09（节点，rev6） | 右键菜单、更多操作、picker 浮层都用这一层定位 | 新写 `role="menu"` 容器；新写 absolute 定位 + 手动 flip |
| SC-06 | toast | `src/client/workspace/shell/database-workspace.tsx` 的 `.db-workspace-toast` | `setToast({text,kind})` | m09 | 全工作台唯一提示出口 | 新增 `.db-toast` 外观实现或第二个 `db-toast-close` 按钮 |
| SC-07 | 网格查找条 | `src/client/grid-search/bar.tsx` + `match.ts` | `GridSearchBar`、`matchRows` | m08 | 结果区查找条唯一实现 | 结果区自写搜索输入 |
| SC-08 | 实体树 | `src/client/workspace/tree/*`（`tree-branch.tsx`、`tree-menu.tsx`、`tree-capabilities.tsx`、`highlight-text.tsx`、`search-tree.tsx`） | 树行渲染与右键菜单 | m02 | 树的 DOM/交互只走这套 | 新写树行渲染器（`schema-tree-node.tsx`、`connection-tree-branch.tsx` 属历史分叉，见表 3） |
| SC-09 | 基础件 | `src/client/workspace/parts/controls/button.tsx`、`search-field.tsx`、`text-editor-extensions.ts`、`feedback/empty-state.tsx`、`feedback/resource-error.tsx`、`feedback/resource-status.tsx` | `Button`、`IconButton`、`SearchField`、`EmptyState` | m14 | 按钮/搜索框/空态/错误态唯一实现 | 新写 `<button className="db-btn">` 变体、自建搜索输入、自建空态容器 |
| SC-10 | 表格 | `src/client/workspace/parts/layout/db-table.tsx` / `.ts` | `DbTable`、列定义 | m07 | 所有数据表（含对象页、Kafka、Redis 值面板） | 新写 `<table className="db-...">` 独立刻度 |
| SC-11 | 验收共享判据 | `scripts/lib/acceptance-shared.mjs` | `overlapArea`、`summarizeOcclusion`、`escClosePass`、`clearKeepPass`、`TOAST_BOTTOM_OFFSET`、`ACTIVATE_FAILURE_TEXT` | m00 | 遮挡面积、Esc 关闭、清空保焦等判据一律从这里取 | 脚本里重复定义 `overlapArea` / `unionRect` / 遮挡目标数组 |
| SC-12 | 浏览器与夹具 | `scripts/lib/browser.mjs`、`scripts/lib/fixture-server.mjs` | 启动/清理/夹具服务 | m00 | 所有 verify 脚本的浏览器与夹具来源 | 自起 chromium、自起静态服务 |
| SC-13 | 模块 harness | `scripts/verify-modules/_runner.mjs` | 断言收集、退出码 | m00 | 15 个 `verify:<id>` 共用；写集求交并入 F1，不单开脚本 | 每个脚本自写一套断言汇总与退出码 |

**已有复用证据（正面）**：空态 `EmptyState` 已被 9 个文件 import（`ai-executions`、`object-detail-pane`、`object-home`、`kafka/*`、`redis/overview`、`query-result-frame`、`resource-list`、`database-workspace`），全仓手写「暂无/无数据」仅 2 处。这一类不需要整改，登记为基线。

## 2. 模块复用声明（任务卡初值）

| 模块 | 必须复用 | 说明 |
|---|---|---|
| m00 | SC-11、SC-12、SC-13 | 另负责 R9 白名单检查脚本落地 |
| m01 | SC-09（SearchField、IconButton）、SC-01 | 侧栏工具条与搜索条 |
| m02 | SC-08、SC-01、SC-09 | 树的 DOM 与右键 |
| m03 | SC-02、SC-03、SC-09 | 执行前确认、写保护 |
| m04 | SC-05、SC-09 | 浮层定位与 picker 输入 |
| m05 | SC-09、SC-01 | 编辑器扩展与搜索面板 |
| m06 | SC-04、SC-09 | 结果头动作按钮 |
| m07 | SC-10、SC-01、SC-09 | 表格本体 |
| m08 | SC-07、SC-09、SC-10 | 查找条与详情条带 |
| m09 | SC-06、SC-04、SC-02 | toast 唯一出口、页签与抽屉 |
| m10 | SC-10、SC-09、SC-08（只读） | 对象页复用表与空态 |
| m11 | SC-10、SC-04、SC-02 | 查询列表与合并对比 |
| m12 | SC-10、SC-05、SC-08（只读） | Kafka 表与下拉 |
| m13 | SC-10、SC-05、SC-08（只读） | Redis/Nacos/Oracle |
| m14 | SC-01、SC-02、SC-04、SC-09 | 自身即公共件 owner |

## 3. 同类实现体检表（现在做，不等开工）

| # | 类别 | 现有实现 | 证据 | 归属 | 统一方向 | 时机 |
|---|---|---|---|---|---|---|
| DUP-01 | 搜索输入 | ① `controls/search-field.tsx`（`Search size={15}` + `X size={12}`）② `shell/visible-catalog-dialog.tsx` 自建 `.db-catalog-search` + `Search size={15}` ③ `sql/queries-page.tsx` 自建 `Search size={13}` ④ `grid-search/bar.tsx`（`Search size={11}`，独立 DOM）⑤ 控件内联输入 `search-select.tsx`、`sql-toolbar-template-picker.tsx` | search-field.tsx:5；visible-catalog-dialog.tsx:31-32；grid-search/bar.tsx:127 | ②③ → m01/m11 删除改调 SC-09；④ 保留（属 SC-07 内部）；⑤ 保留（控件内部输入） | m01、m11 开工前 |
| DUP-02 | 网格查找条样式 | 同一组件两套宽度写法：`width:11em` 与 `.db-grid-search-count{min-width:3.2em;font-size:12px;color:var(--db-muted);text-align:center;font-variant-numeric:tabular-nums}`（原记 width:172px/height:20px，该字面值已不存在） | style.css:454、548、1569-1573 | m08 | 只保留结果区一套（150×20），`11em` 一套删除 | m08 开工前 |
| DUP-03 | 破坏性确认 | ① `useWorkbenchConfirm`（8 个消费方）② `ConfirmWriteDialog`（2 个消费方）③ 行内两段式（`redis/key-table.tsx:132` pendingDelete 再点一次） | confirm.tsx:12；confirm-write-dialog.tsx:6；redis/key-table.tsx:132 | m03 / m13 | ①② 保留（语义不同：通用确认 vs 写保护）；③ 只允许表格行内快捷操作，且必须在 m13 任务卡登记，不得推广 | m13 开工前 |
| DUP-04 | toast | ① `database-workspace.tsx` `.db-workspace-toast` ② ai-executions.tsx 第 376 行（原记「自带 `db-toast-close` 内联提示」已作废：该串全仓 0 命中；现为对等查询横幅关闭按钮） | database-workspace.tsx:76、300、305；style.css:135 | m09 / m11 | 统一到 SC-06；`ai-executions` 的内联提示改为 `setToast` | m11 开工前 |
| DUP-05 | 下拉菜单 | 标准件 2 个（`MenuSurface`、`ActionMenu`）+ 手写 `role="menu"` 容器 9 个文件（共 51 处 `role="menu"/"menuitem"`） | 51 处 / 11 文件：`grid-copy/menu.tsx` 11、`connection-tree-branch.tsx` 10、`sql/connection-tree.tsx` 8、`sql/queries-page.tsx` 6、`sql/workspace-bindings.tsx` 6、`connection-tree-list.tsx` 3、`workspace-tabs.tsx` 2、`results.tsx` 2、`object-workspace.tsx` 1、`schema-tree-node.tsx` 1、`overlay/menu.tsx` 1（标准件本身） | m04 统一，m02/m03/m11/m09 各自收敛 | 手写容器按 owner 逐个迁到 `MenuSurface`；`grid-copy/menu.tsx` 是第二套剪贴板菜单，优先并入 | m02/m03/m04/m09/m11 各自开工前 |
| DUP-06 | tooltip | ① `WorkbenchTooltips`（4 文件引用）② 原生 `title=` 散落 105 处 / 40 文件 | tooltip.tsx；`title={` 命中 105/40 | m14 | 保留 ① 作唯一机制，原生 `title` 允许（由 ① 接管），禁止自建第二套气泡 | m14 开工即查 |
| DUP-07 | 图标尺寸 | 设计侧 `.ic` 三档（13 / `s11`=11 / `s12`=12 / `s16`=16）；代码侧 lucide 裸 `size` 出现 11/12/13/14/15 五个值 | `.ic` 定义见 main-v2 L51-53；`size={11..15}` 见 grep 50+ 处 | m14 定档，各模块替换 | 12/13/15 三值先收敛到 `.ic` 语义档；禁止再新增裸 `size` 字面量 | m01/m02/m03 先行 |
| DUP-08 | 树行渲染 | 三套：`workspace/tree/tree-branch.tsx`、`workspace/shell/connection-tree-branch.tsx`、`schema-tree-node.tsx`（另有 `table-tree-node.tsx`） | 四文件并存；行高各自不同（本次 C 文档实测左树 20，schema 树为 24/28 档） | m02 统一，m10 只读 | `connection-tree-branch` 与 `schema-tree-node` 收敛为对 `tree-branch` 的组合；`table-tree-node` 只允许渲染叶子并复用行样式 | m02 开工前定方案，m10 跟随 |
| DUP-09 | 空态 | 已统一为 `EmptyState`（9 处 import，手写文案仅 2 处） | 见 §1 正面证据 | — | 无需整改，登记为基线；新增页面必须用 `EmptyState` | 持续 |
| DUP-10 | 遮挡/命中判据 | 已统一在 `acceptance-shared.mjs`（6 个脚本 import），无第二份 `overlapArea` | acceptance-shared.mjs；6 处 import | m00 | 无需整改；新脚本禁止自定义重复实现 | 持续 |

## 4. 新建同类申请模板（放进任务卡）

```text
【新建同类实现申请】
类别：<SC-xx>
现有件：<路径:行号>
为何不可用：<必须指向具体接口/行为差异，不接受"不顺手">
新件收敛计划：<何时、由谁、把哪几处旧实现迁过来>
评审结论：通过 / 打回（打回理由）
```

## 5. 与机械校验的关系

本表**不新增**校验脚本或规则。执行方式：

- 越界与复制由 **F1/F4** 兜底（文件级所有权、共用规则唯一），只判文件与规则位置，不判语义。
- 「该用的公共件没用」「同一问题两套实现」由独立评审 **RV-2 / RV-3** 逐条判定，证据写进评审记录。
- 止损 **SL-2**（需新建第二个同类实现即停）是本表的强制入口。
