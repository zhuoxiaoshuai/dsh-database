# A. 模块切分与并行排期（rev5 · 按位置切 CSS）

> rev5 按 `review-stage3.md` 定稿，只改三件事：CSS 分片改为**按位置切**（连续区间、拼接与冻结件逐字节等价，删除全部顺序类判据）；F1/F5/新鲜度守卫修掉三处恒真或可绕；S4 改为**以 `ResourceActions` 为唯一数据源**（`railRun` 是死代码，移出方案）。模块划分、批次、DoD 均不变。

## 0. 结论先行

- **14 模块 + m00 前置批次，8 批**：batch0 拆分与规则搬家、batch1 token、batch2 框架、batch6 网格契约，其余可并行（见 §4）。
- 真正的争用点是 `sql-workspace-tab.tsx`（852 行，长着命令条 / picker 插槽 / 结果集页签 / 页脚四件事）与 `src/client/workspace/shell/connection-tree-toolbar.tsx`（S5，工具条行 L192-197；拆分前位于 `connection-tree-list.tsx`，拆分后独立成文件），不是 `style.css` 一个文件。
- 所有权判定**只有一条**：模块 diff 里出现不属于自己写集的文件 → 红。没有第二种语义判据。
- 每个模块独立入口 `npm run verify:<id>`，红绿只代表本模块；断言取值来自设计稿或 `modules.json.decisions` 裁决值，不再有 `BLOCKED-*`。
- 完成定义、独立评审、公共件登记、止损线见 `DoD-模块完成定义.md`、`shared-components.md`。
- **当前进度（2026-11-15）**：S1/S2/S3/S4 已完成且基线差异 0（S4 新增 `src/client/sql-cmdbar.tsx`，三种呈现共用一份动作定义，`railRun` 保留但不建断言）；S5 已拆完、在跑比对；S6 待做。

## 1. 切分原则

| 原则 | 做法 | 明确禁止 |
|---|---|---|
| 一个模块 = 一个界面区域 | 区域号用 `regions.json` 现有 ID | 一个模块覆盖多个不相关面板 |
| 写集文件级不相交 | 每个文件恰好一个 owner；`style.css` 是拼接产物 | 两人各改同一文件的不同段落 |
| 一条规则一个家 | m00 把 `style.css` 按**连续区间**切成分片，拼接后与冻结件逐字节等价；一个模块分散几处就有几片 | 按语义重排规则、把一个 `@media` 块拆给两个模块 |
| 容器整块搬 | `@media` / `@layer` / `@scope` / `@container` 内的规则随容器整块落入同一片，跨模块的容器块归 m14 共有区 | 拆开容器规则单独分析归属 |
| 依赖前置串行 | token（m14）、框架（m09）先各自跑完 | 把被多模块依赖的模块塞进并行批 |
| 验证自包含 | 夹具、数据、清理都在本模块脚本内 | 依赖别人先造好的数据 |

## 2. m00 前置批次：6 个 seam（符号定位）

> 锚点口径（按 m00 只读核对 `m00-seam-check.md` 修正）：① S2 必须带 `<`，写作 `toolbarExtra={<`（`sql-workspace-tab.tsx:793`）——裸符号 `SqlToolbarSchemaTable` / `SqlToolbarTemplatePicker` 各出现 2 次（import L17/L18 + 使用 L676/L685），裸符号无法定位；② S1 锚点止于 `db-knowledge-tab-head`（L610）之前，`keepFoot`/`footClassName`（L695/L696）不在其内；③ S4 不再涉及 `railRun`（`ExecutionWorkbench` 从不渲染 `rail`，属死代码，见 `deviations.md` D18），只归一两处活定义；④ S5 路径为 `src/client/workspace/shell/connection-tree-toolbar.tsx`（**拆分前**位于 `src/client/workspace/shell/connection-tree-list.tsx` L192-197，拆分后工具条独立成文件；两个路径是同一段代码的前后关系，不是冲突），锚点为 `<div className="db-sidebar-toolbar db-connection-search-toolbar">`（L192-197）。

| seam | 源文件 | 符号 / 锚点（唯一标识） | 当前职责 | 拆后归属 | 一致性判定 |
|---|---|---|---|---|---|
| S1 | `sql-workspace-tab.tsx` | `const resultSetTabs =`（L581）起，止于 `db-knowledge-tab-head`（L610）之前；锚点内含 `useWorkbenchConfirm()`（L586）、`deleteResult`（L587-605）、`{confirmation}`（L607） | 结果集页签 + 删除结果编排（二次确认）+ 确认弹层挂载点 | `sql-result-section.tsx` → m06 | `useWorkbenchConfirm()`（L586）与 `{confirmation}`（L607）**在锚点内，随段迁入**；`deleteResult` 依赖宿主 9 个 setter（`setSteps`/`setActiveStep`/`setCell`/`setEditing`/`setChanged`/`setDraftRows`/`setGridHint`/`setPane`/`setMessage`），拆分时以 props 传入、状态归属仍在宿主。**`keepFoot`（L695）/`footClassName`（L696）在锚点外，归 S3**；DOM 签名 + 计算样式快照 |
| S2 | `sql-workspace-tab.tsx` | **`toolbarExtra={<`**（L669）开标签内的 JSX；搬迁范围只认带 `<` 的两个元素：`<SqlToolbarSchemaTable`（L676）+ `<SqlToolbarTemplatePicker`（L685）。裸符号各出现 2 次（import L17/L18 + 使用 L676/L685），不能当锚点 | 库/表两 picker + 查询 picker | `sql-pickers-slot.tsx` → m04 | `<IconButton className="db-sql-keep-result">`（L670-675，含 `Pin`/`PinOff`）**不在搬迁范围**，留在 m03 残余宿主；picker 实例数与 DOM 顺序不变 |
| S3 | `sql-workspace-tab.tsx` | `footClassName` / `status` / `summary` 三个 prop 表达式 | 页脚与摘要装配 | `sql-result-foot.tsx` → m08（纯展示） | 页脚 DOM 层级不变；`summary` 计算时机不变 |
| S4 | `sql-run-workspace.tsx` | **两处活定义**：`iconToolbar`(L169-181，7 动作 + 2 分隔符)、`ResourceActions items`(L184-192，7 个 item id)。`railRun`(L163-167) **不在范围**：`ExecutionWorkbench` 不渲染 `rail`，是死代码（`deviations.md` D18，单独记 bug，不进 m00） | 命令条按钮：7 个动作 id 的 label/disabled 在 `iconToolbar` 与 `ResourceActions items` 各写一遍；`iconToolbar` 缺 `priority` 折叠、`disabledReason`、`busy` | `sql-cmdbar.tsx` → m03，由 `SqlRunWorkspace` 内部渲染 | **以 `ResourceActions` 的 item 描述符为唯一数据源**，两种呈现（图标行 / 溢出菜单）都由它渲染；icon 行不得丢 `priority`/`disabledReason`/`busy`。见 §2.1 判据 7 |
| S5 | `src/client/workspace/shell/connection-tree-toolbar.tsx`（拆分前位于 `connection-tree-list.tsx` L192-197） | `<div className="db-sidebar-toolbar db-connection-search-toolbar">`（L192-197，块内含 `{searchControl}` 与新建连接/新建文件夹/刷新目录，刷新为条件渲染） | 侧栏工具条行 | 已拆出 `connection-tree-toolbar.tsx` → m01 | 止于工具条行结束：`{searchNotice}`（L198）不在块内、留 `connection-tree-list.tsx`；树根（L199-212，带 `data-drop-*`/`onMouseDown`/`onClickCapture`）不搬 |
| S6 | `query-result-grid.tsx` | `window.addEventListener('keydown', …, true)` 与其 `onKey` | 网格 Ctrl+F 判定与焦点分流 | `grid-search/use-find-shortcut.ts` → m07 | 行为型 seam，必须真实 `keyboard.press` 三场景双跑一致 |

### 2.1 m00 完成判据（7 条）

1. `style.css` 的拼接产物与冻结件 `baseline/style-frozen.css` **规范化文本逐字节等价**：`norm` 只删归属注释/片界注释与行尾空白，其余字节（规则顺序、缩进、声明顺序、at-rule 内部空白）全保留；同时断言分片区间连续、无洞、无重叠，第 1 行是 `@import './theme.css';`。**这是唯一顺序判据**，`manifest.order` 类校验已删。
2. 31 路由计算样式快照哈希一致（12 个计算属性 × 区域锚点，SHA-256）。
3. 31 路由 DOM 签名（tag 链 + class + text + rect）哈希一致。
4. `npm run check` 退出码 0（含 `style:build:check`）。
5. `npm run test:style-gate` 全量通过（31 路由，`result.json` 写临时目录）。
6. `node scripts/style-ownership.mjs --batch 0` 退出码 0（F1 所有权范围 = `files ∪ writeSetCss ∪ createsCss`，含 batch0 新建的 17 个分片；F5 按文件 + selector 的 `!important` 基线只减不增）。
7. **S4 动作数据源归一**：`ResourceActions` 的 `items` 描述符（7 个 id：`run`/`format`/`explain`/`all`/`save`/`clear`/`apply`，含 `priority`/`visible`/`disabled`/`disabledReason`/`busy`）为唯一来源；删除 `iconToolbar` 字面量，图标行改由同一描述符以「内联呈现」渲染（不折叠），溢出菜单保持现呈现。断言：两种呈现下 7 个动作 id 的 `{label, disabled, visible}` 逐项一致，且 `disabledReason`/`busy` 在图标行同样生效（`ResourceActions` 原有能力不得退化）。**不做 rail 断言**：`railRun` 传入 `rail` 但 `ExecutionWorkbench` 从不渲染，属死代码，另记 bug（D18）。

> 文案以设计稿为准（两处不一致各留一个）：可见文案「格式化」「运行全部」——main-v2 第 726 行、spec-v2 第 315 / 510 / 994 行清单、第 496 行（「更多」承载运行全部）；`aria-label` 用「格式化选中 / 格式化全文」「运行全部语句」。源码里 iconToolbar 的「运行全部语句」「格式化选中/格式化全文」只保留为 `aria-label`，不再作为可见文案。

> 判据 2 用计算样式快照而不是像素差：仓库无任何图像比对依赖、无基线 PNG，像素判据跑不了。快照基线由本批次冻结到 `.trae/documents/ui-verification/stage-c/baseline/computed-style.json`（不落 `src/client/styles/`，避免与 CSS 生成链产物混放），由 `scripts/verify-modules/m00-baseline.mjs` 产出（不再单开 `style-snapshot.mjs`）。m00 只读核对时临时产出的 `stage-c/m00-baseline.json` 不是交付基线，**以本条路径为准**。

### 2.2 本地不再跑旧 CSS

若 `style.css` 变生成物却不接进本地链路，模块改完 `styles/*.css` 直接 `npm run check`，构建与全部验收都会读旧 `style.css`，必然假绿。

| 位置 | 改法 |
|---|---|
| `package.json` | `style:build` / `style:build:check` / `style:owner` / 15 条 `verify:<id>` |
| `scripts/build.mjs` | 构建前先 `gen-database-css.cjs` |
| `package.json` 的 `check` | 末尾追加 `style:build:check` |
| `scripts/lib/css-freshness.mjs`（新增，替代 `pretest` 单点） | 断言「磁盘 `style.css` 的 sha256 == 当前分片按 `ranges` 拼接后的 sha256」；所有验收入口统一调用（`pretest` 覆盖不到 `test:*` 与 `verify:<id>`） |
| `.github/workflows/ci.yml` | `ui` job：**`style:freshness` → `style:owner` → `style:build` → `test:style-gate`**——freshness 必须在 `style:build` 之前，先重建再比等于恒真 |

> `--check` 只读不写：执行 F3②（拼接产物 vs 仓库中已提交的 `style.css`），不重建、不比对「partials 哈希 + order」（rev5 起 `order` 已删）。

## 3. 模块表（权威字段见 `modules.json`）

| id | 模块 | 独占要点 | 依赖 | 批次 | 验证入口 | 断言 | L/C/F/I |
|---|---|---|---|---|---|---|---|
| m00 | 基线重构、规则搬家、S4 归一 | `style.css`、生成链、CI、`package.json`、verify 脚手架 | — | 0 串行 | `npm run verify:m00` | 7 | 3/0/3/1 |
| m14 | 主题与基础件 | token、`m14-*.css` 分片（base 片 + 跨模块 `@media` 共有区） | — | 1 串行 | `npm run verify:m14` | 20 | 6/9/3/2 |
| m09 | 工作区框架 | 页签条、gutter、右栏轨、状态行 | m14 | 2 串行 | `npm run verify:m09` | 18 | 7/3/5/3 |
| m01 | 侧栏头部与搜索条 | 工具条行 + SearchField | m14 m09 | 3 并行 | `npm run verify:m01` | 14 | 7/2/2/3 |
| m02 | 左树层级与文件夹 | 树行、缩进、阶层线、`search-tree.tsx` | m14 m09 | 3 并行 | `npm run verify:m02` | 20 | 9/3/4/4 |
| m05 | 编辑器与编辑器查找 | 编辑器、Ctrl+F、Ctrl+Alt+F 兼容 | m14 m09 | 3 并行 | `npm run verify:m05` | 15 | 5/4/3/3 |
| m03 | 命令条主区与执行编排 | 命令条、按钮组、执行编排 | m14 m09 **m05** | 4 串行 | `npm run verify:m03` | 17 | 6/3/5/3 |
| m04 | 选择器与下拉浮层 | 三 picker 定宽 117/82、浮层几何、取值 | m14 m09 m03 | 5 并行 | `npm run verify:m04` | 22 | 9/3/6/4 |
| m06 | 结果区头部与子页签 | 头部三块白名单、子页签 | m14 m09 m03 | 5 并行 | `npm run verify:m06` | 14 | 6/3/3/2 |
| m07 | 结果网格与网格 Ctrl+F | 表格几何、`use-find-shortcut.ts` | m14 m09 m06 | 6 串行 | `npm run verify:m07` | 20 | 8/4/4/4 |
| m08 | 结果底部条带 | 查找条/详情/页脚 | m14 m09 m06 m07 | 7 并行 | `npm run verify:m08` | 21 | 8/3/6/4 |
| m10 | 对象页与详情抽屉 | 对象页、`schema-cache.ts` 签名 | m14 m09 m06 m07 | 7 并行 | `npm run verify:m10` | 17 | 6/3/5/3 |
| m11 | 查询页与经验库 | 查询列表、经验库、合并对比 | m14 m09 **m04 m07** | 7 并行 | `npm run verify:m11` | 14 | 5/3/4/2 |
| m12 | Kafka 工作区 | Kafka 页面 | m14 m09 m02 m04 m06 m07 | 7 并行 | `npm run verify:m12` | 16 | 6/3/4/3 |
| m13 | Redis/Nacos/Oracle | 三个数据源页面 | m14 m09 m02 m04 m07 | 7 并行 | `npm run verify:m13` | 14 | 5/3/3/3 |

合计 **249 条**（7+20+18+14+20+15+17+22+14+20+21+17+14+16+14）。

### 3.1 依赖修正（review-stage2 §1.7/§1.8）

- 新增 `m03 → m05`：命令条的执行/格式化/保存按钮直接操作编辑器选中与文档，m03 必须在 m05 定稿后做。
- 新增 `m11 → m04`、`m11 → m07`：查询页消费 picker 取值与 `db-table` 行高契约。
- `m07` 的串行理由改写：不再是「4 个消费方」，而是「m11 显式依赖 m07 + m12/m13 消费 `db-table.tsx` 行高契约，提前并行只会在旧契约上验收完再返工」。`db-table` 签名冻结只保证不改接口，不保证几何不变。

## 4. 批次与写集检查

```
batch 0  [m00]                            串行
batch 1  [m14]                            串行
batch 2  [m09]                            串行
batch 3  [m01 m02 m05]                    并行
batch 4  [m03]                            串行
batch 5  [m04 m06]                        并行
batch 6  [m07]                            串行
batch 7  [m08 m10 m11 m12 m13]            并行
```

规划态实测（2026-11-15，按 `modules.json` 计算）：

- 同批写集冲突 **0**（含 `writeSetCss`）；跨模块共享文件 **0**（交接文件只出现在 m00 的 `seamFiles` 里）。
- `dependsOn` 顺序违例 **0**（每个依赖都落在更早批次，无环）。
- 复核方式：读 `modules.json` 求交集即可，不再单开 `_ownership.mjs`；F1 由 `scripts/style-ownership.mjs` 在提交时判定。

### 4.1 共享层（协调约定，不是校验规则）

`use-drag-resize.ts`、`db-table.tsx|ts`、`floating-surface.tsx`、`search-select.tsx`、`schema-cache.ts`、`theme-tokens.ts`、`tree/search-tree.tsx` 签名冻结：owner 只能改实现，不能改导出签名；其它模块只读消费；要改签名走 `cross-module-request`。这条靠评审 RV-1 判，不进机械校验。

### 4.2 可提前开工的旁路清单

前提：**不动 `seamFiles` 内的文件、不动 m00 的 `files`、不预建 `src/client/styles/*.css`**。详见 `modules.json.parallelBypass`。

| # | 可提前的工作 | 为什么不会撞车 | 完成闸门 |
|---|---|---|---|
| B1 | 纯测量/取证：31 路由计算样式、Ctrl+F 三场景、picker 三态宽度 | 0 产品写集，产物是基线 JSON，正好是 m00 判据 2/3 的输入 | 基线 JSON 可被 `m00-baseline.mjs` 直接读取 |
| B2 | 纯文档：DG 裁决值、`regions.json` 未登记说明、D15–D17 | 只写 `.trae/`，与任何模块写集不相交，且是各模块开工的输入 | 文档内无未决标记 |
| B3 | m14 的 TS/TSX：`theme-tokens.ts`、`workbench-theme.ts`、`host-theme.ts`、`use-workbench-theme.ts`、`button.tsx`、`feedback/*` | 6 个文件不在 seam 集、不在 m00 写集 | 只增 token 与组件，不改导出签名 |
| B4 | m05 的 `editor.tsx` 收尾（Ctrl+F 已落地） | `editor.tsx` 不在 seam 集，且是既成事实，早评审早定 | 既有 `region-ga04-05` 能跑通 |
| B5 | m10/m11/m12/m13 页面 TSX | 与 seam 集零交集，只消费冻结签名的公共件 | 不自建同类实现（RV-3） |
| B6 | 15 个 verify 脚本的用例与夹具草稿 | 脚本各归本模块；runner 契约已在 E 固化 | m00 后可 import `_runner.mjs` 跑通 |

**不能提前**：m01/m02/m03/m04/m06/m07/m08 的 TSX（目标文件就是 seam 产物）；任何 `styles/*.css`（m00 才建）；`package.json` 的 `verify:*` 与 `ci.yml`（归 m00）。

## 5. 写入协议

1. 只改自己 `files` / `writeSetCss` 里的文件；必须改别人的 → 停手报 Leader（SL-1）。
2. 改 `styles/*.css` 后跑 `npm run style:build` 再 verify；新鲜度守卫会在入口拦截旧产物。
3. 不改 props 名、不改 `data-*` 契约（`data-tree-depth`、`data-result-head` 等）。
4. 每次提交只跑 `npm run verify:<id>`；`verify:all` 仅供 Leader 收口。
5. 视觉断言只判 `getBoundingClientRect` / `getComputedStyle`；截图不作数值证据。
6. 设计未定义按 `modules.json.decisions` 裁决值判；仍无法量化的写「不可量化 + 原因」，不用阻塞标记。

## 6. 上下文预算

单会话只加载：本模块 `modules.json` 条目、本模块 `files` 源码、`C-逐条问题定位.md` 中本模块条目、设计稿行号片段。预估 < 60k tokens。

## 7. 风险与回退

| 风险 | 触发信号 | 回退 |
|---|---|---|
| 切分改变层叠顺序 | m00 的 F3① 报 `style-not-equivalent` | 分片必须是连续区间，拼接与原文件逐字节等价；不许按语义重排，只许调边界 |
| 本地跑旧 CSS | `css-freshness` 报 `stale-style-css` | 跑 `npm run style:build` |
| 两个模块改同一文件 | F1 报 `foreign-file` | 撤出越界文件，走 SL-1 |
| `!important` 增长 | F5 报 `important-count-increased` | 回退新增 `!important`，用选择器或顺序解决 |
| 共用规则被复制两份 | F4 报 `duplicated-shared-rule` | 抽进 m14 的 base 片并在 `manifest.sharedRules` 登记理由 |
