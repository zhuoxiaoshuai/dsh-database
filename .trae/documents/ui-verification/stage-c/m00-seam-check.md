# m00 前置批次 · 第一段（只读）：seam 锚点核对 + 拆分前基线

> 本段只做两件事：核 6 条 seam 的「符号 + 唯一锚点」是否与源码一致；冻结拆分前的可复现基线。
> 未修改 `src/`、`test/`、`scripts/`，未提交 git，未执行 `install:desktop`，未安装依赖。
> 核对基准：`A-模块切分与并行排期.md` §2（已含 review-stage2 修正后的 S2/S4 写法）、`modules.json` m00、`B-style-css拆分与所有权校验.md`。
> 说明：`review-stage2.md` 在本目录下**不存在**（只有 `review-stage1.md`），但 A 文档第 26 行已引用其结论并写回表格。下文按「A 文档当前文本」核对。

## 0. 进度（2026-11-15）

| 项 | 状态 | 事实 |
|---|---|---|
| S1 / S2 / S3 / S4 | 已完成 | 拆分落地后基线差异 **0**（31 路由计算样式 + DOM 签名哈希与冻结基线一致） |
| S4 | 已完成 | 新增 `src/client/sql-cmdbar.tsx`；三种呈现共用一份动作定义；`railRun` 保留但**不建断言**（见 A §2.1 判据 7） |
| S5 | 已拆完 | 工具条独立为 `src/client/workspace/shell/connection-tree-toolbar.tsx`；正在跑比对 |
| S6 | 待做 | `query-result-grid.tsx` → `grid-search/use-find-shortcut.ts`（m07） |

## 1. 结论总表

| seam | 符号是否存在 | 锚点唯一性（该文件内出现次数） | 职责描述与源码是否一致 | 结论 |
|---|---|---|---|---|
| S1 | 是 | `const resultSetTabs =` 1 次（L581）；`db-knowledge-tab-head` 1 次（L610） | **否**：职责里的 `keepFoot`/`footClassName` 在锚点范围外；且与「`useWorkbenchConfirm()` 调用点不搬家」自相矛盾 | **需改锚点** |
| S2 | 是（A 文档已改为 `toolbarExtra={`） | `toolbarExtra={` 1 次（L669）；块 669–692 | 基本一致，但块内**包含** `Pin`（L671），与「Pin 留在原处」需要拆开 | **需改锚点（补子锚点）** |
| S3 | 是 | `footClassName=` 1 次（L696）、`status=` 1 次（L701）、`summary=` 1 次（L719） | 是（三者为同一 JSX 元素上的第 2、7、12 个属性，非连续） | **可用**（需补「实际改动跨 694 起的属性块」） |
| S4 | 是（A 文档已改为三套并行定义） | `const railRun` 1 次（L163–167）、`const iconToolbar` 1 次（L169–181）、`<ResourceActions label="更多查询操作"` 1 次（L184–192） | **部分不符**：`railRun` 只有 运行/停止/进度 三个节点，不是「8 个动作的第三份重复」；§2.1 判据 7 的「8 个动作在三种布局下逐项一致」不可能成立 | **可用，但判据 7 需改写** |
| S5 | 是 | `<div className="db-sidebar-toolbar db-connection-search-toolbar">` 1 次（L192）；块 192–197 | 是（`searchControl` + 新建连接/新建文件夹/刷新目录 三个按钮，刷新按钮条件渲染） | **锚点可用，路径已修正**（拆分前 `src/client/workspace/shell/connection-tree-list.tsx` L192-197，拆分后 `src/client/workspace/shell/connection-tree-toolbar.tsx`） |
| S6 | 是 | `window.addEventListener('keydown', onKey, true)` 1 次（L119）；`const onKey` L101（同 effect 内仅 3 次出现：101/119/120） | 是（Ctrl+F / Cmd+F，排除 alt/shift，编辑器内不抢，仅结果区内生效，`preventDefault` + `stopPropagation`） | **可用** |

## 2. 逐条核对明细

### S1 `sql-workspace-tab.tsx` → `sql-result-section.tsx`（m06）

- 符号：`const resultSetTabs =` ✅ 存在，L581，唯一。标识符 `resultSetTabs` 共 3 处：定义 L581、消费 L694 与 L700（`secondaryHeader={resultSetTabs}`）。
- 结束锚点：`db-knowledge-tab-head` L610，唯一。锚点体本身是 `{binding && <div className="db-knowledge-tab-head">`，建议写成 `{binding && <div className="db-knowledge-tab-head">` 以免将来同类 class 前缀命中。
- 实际范围 L581–L609 的内容（按行核对）：
  - L581–584 `resultSetTabs`（结果集子页签）
  - L586 `const { confirm, confirmation } = useWorkbenchConfirm()`
  - L587–605 `deleteResult`（删除结果 + 清空网格态）
  - L606 根节点 `return <div className="db-sql-tab" ref={tabRef}>`
  - L607 `{confirmation}`（确认弹层 portal）
  - L608 `staleResult` 提示、L609 `unknownWrite` 提示
- **不一致 1**：职责写「`keepFoot`/`footClassName` 透传」，但两者在 L695/L696，属 `QueryResultFrame` 属性块，**不在 S1 锚点范围内**。按现锚点切分，这两个 prop 不会跟着搬。
- **不一致 2**：一致性判定写「`useWorkbenchConfirm()` 调用点不搬家」，但该调用点（L586）与 `{confirmation}`（L607）**都在锚点范围内**。若整段搬进 `sql-result-section.tsx`，hook 必然跟着搬；若坚持「不搬家」，就必须把 `confirm`/`confirmation` 作为 props 传入，这一段不能整块搬运。
- 补充：职责里的「清空编排」在源码中不存在对应物。清空按钮的实际编排在 `sql-run-workspace.tsx` 的 `handleClear`（L156–161）与 `sql-workspace-tab.tsx` L658 的 `onClear`，属于 S4/m03 范围；S1 内只有 `deleteResult` 的「清空结果态」。
- **建议改法**：拆成两条子 seam ——
  - S1a：L581–584（纯展示页签，可直接搬，消费点 L694/L700 由父组件传 props 或随 S3 一起搬）
  - S1b：L587–605 `deleteResult`（连带 L586 的 hook 与 L607 的 `{confirmation}` 一起决定归属；建议整块搬并在判定里改为「确认弹层 DOM 层级与文案不变」）
  - `keepFoot`/`footClassName` 从 S1 职责中划给 S3。

### S2 `sql-workspace-tab.tsx` → `sql-pickers-slot.tsx`（m04）

- 符号：`toolbarExtra={` ✅ L669，唯一（上一版写的 `const toolbarExtra =` 确实不存在，已在 A 文档修正）。块结束 `</>}` 在 L692。
- 块内三块内容：
  - L670–675 `IconButton className="db-sql-keep-result"`（`db-sql-keep-result` 全文件 1 次）—— **Pin 保留结果按钮**
  - L676–684 `<SqlToolbarSchemaTable …/>`（`connection.live && schema` 门控）；该组件内部渲染两个 `SearchSelect`（库 L~72、表 L~85），与「库/表两 picker」一致 ✅
  - L685–691 `<SqlToolbarTemplatePicker …/>`（`bridge.templates` 门控）
- 独特风险：裸符号 `SqlToolbarSchemaTable` 出现 2 次（L17 import、L676 使用），`SqlToolbarTemplatePicker` 同理（L18/L685）。**锚点必须带 `<` 或带门控条件**，否则「符号唯一」不成立。
- **不一致**：判定要求「`Pin` 留在原处」，但 `Pin` 在 L669–692 的同一个 fragment 内。整块搬到 `sql-pickers-slot.tsx` 会把 Pin 一起搬走。
- **建议改法**：锚点改为两段——
  - `{connection.live && schema ? <SqlToolbarSchemaTable` … `/> : null}`
  - `{bridge.templates ? <SqlToolbarTemplatePicker` … `/> : null}`
  并明确 `toolbarExtra={<>{Pin}{slot}</>}` 的外层 fragment 留在 `sql-workspace-tab.tsx`。

### S3 `sql-workspace-tab.tsx` → `sql-result-foot.tsx`（m08）

- 符号：`footClassName=` L696、`status=` L701、`summary=` L719，三者各 1 次，均唯一 ✅（`summaryView=` 在 L702，不是 `summary=`，不冲突）。
- 三者都是 `QueryResultFrame`（L694 起）的 JSX 属性，且**非连续**：按属性顺序分别是第 2（`footClassName`，前有 `keepFoot`）、第 7（`status`，后接 `summaryView` L702–710）、第 12（`summary`，后接 `exportActions` L720、`actions` L721–732、`message` L733…）。中间夹着 `pane`/`onPaneChange`/`onDelete`/`secondaryHeader`/`resultTabs`/`activeResultTab`/`onResultTabChange` 等仍留在父组件的属性。
- 职责一致：`status` 是 JSX 片段（`<span className="db-query-result-status">…成功</span>`），`summary` 是三元表达式且内嵌 `formatSqlBatchStatus(steps, true)`；判定「`summary` 计算时机不变」可行，但 m08 声明为「纯展示」，因此 `formatSqlBatchStatus` 与 `busy` 的判断必须留在父组件，只把结果节点传进去。
- **建议补注**：锚点不是行范围，而是「L694 起该元素上的 3 个具名属性」；实际编辑面覆盖 L694 起的整个属性块，评审时需按属性名而不是行号 diff。

### S4 `sql-run-workspace.tsx` → `sql-cmdbar.tsx`（m03）

- 符号三处均存在且各 1 次：
  - `const railRun = <>` L163–167（行范围与文档一致）
  - `const iconToolbar = <>` L169–181（一致）
  - `{iconActions ? iconToolbar : <ResourceActions label="更多查询操作" items={[` L184–192（一致）
  - 另：L205 `rail={railRun}` 是 rail 的唯一消费点；L168 `const primaryWidth` 被 iconToolbar 与 ResourceActions 共用。
- **不一致**：文档「标签与 `disabled` 三处重复」只对 **运行/停止** 成立。`railRun` 只有 3 个节点（运行或执行选中、停止、`runProgress` 状态文案），**没有** 解释/格式化/运行全部/保存/清空/复制到当前查询。因此 §2.1 判据 7「8 个动作的 `{label, disabled, visible}` 在三种布局下逐项一致」按源码不可能达成。
- **建议改写判据 7**：
  - `iconToolbar` 与 `ResourceActions items` 两种布局：7 个动作 id 逐项一致（label/disabled/visible）；`railRun` 只比 `run`/`cancel`/`progress`。
  - `railRun` 布局：只断言 run/stop/progress 三项与上两者同源一致（其 `disabled` 必须与 `runDisabled` 同源，`label` 与 `hasSelection`/`busy` 同源）。
- 另需注意：`actions.*` 是外部传入的能力开关（L72 默认 `iconActions = false`），归一后 3 种布局必须仍受同一 `actions` 约束，不得出现新增的可执行入口。

### S5 `connection-tree-toolbar.tsx`（拆分前 `connection-tree-list.tsx`）→ m01

- **源文件路径（两段历史，不是冲突）**：最初文档与 `modules.json` m00.seamFiles 写 `src/client/connection-tree-list.tsx`，该文件**不存在**；实际是 `src/client/workspace/shell/connection-tree-list.tsx`（m02 files 里一开始就是这条正确路径）。**m00 拆分后**工具条已独立成 `src/client/workspace/shell/connection-tree-toolbar.tsx`，此后 S5 路径一律指后者；`connection-tree-list.tsx` 只是拆分前的宿主。
- 锚点：`<div className="db-sidebar-toolbar db-connection-search-toolbar">` L192，文件内 1 次 ✅；块 L192–197：
  - L193 `{searchControl}`
  - L194 新建连接（`Plus`）
  - L195 新建文件夹（`FolderPlus`）
  - L196 刷新目录（`RefreshCw`，`onRefreshCatalog &&` 条件渲染）
- 边界核对：L198 `{searchNotice}` 属工具条与树之间、**不属于工具条行**；树根 L199–212（`db-object-tree db-conn-tree` + `data-drop-kind/id/position` + `onMouseDown` + `onClickCapture`）在锚点外 ✅，与「不得碰带 `onMouseDown`/`data-drop-*` 的树根」一致。
- **结论**：锚点与职责可用；路径已按拆分前后两段写明。另：文档写 `onMouseDown`，源码实为 `onMouseDown`（L206）与 `onClickCapture`（L207）两个，建议一并写入，避免拆分时漏掉 `onClickCapture` 的依赖。**拆分已完成**（2026-11-15）：工具条落 `connection-tree-toolbar.tsx`，`{searchNotice}` 与树根留在 `connection-tree-list.tsx` 归 m02；本节以拆分前源码行号记录，比对阶段以拆分后文件为准。

### S6 `query-result-grid.tsx` → `grid-search/use-find-shortcut.ts`（m07）

- 符号：`window.addEventListener('keydown', onKey, true)` L119，唯一 ✅；`const onKey` L101，`removeEventListener` L120 —— 三者同属 L100–121 的同一个 `useEffect`，`onKey` 是该 effect 的局部常量，不存在跨 effect 重名。
- 职责一致 ✅：L102 过滤 `ctrlKey/metaKey` 且排除 `altKey/shiftKey`、`key.toLowerCase() === 'f'`；L105 编辑器（`.cm-editor, .db-sql-editor`）内不抢；L106–110 限定在 `.db-query-result-frame` 内或指针悬停；L111–117 `preventDefault` + `stopPropagation` 后打开查找条并 focus/select。
- 拆分注意（源码事实，非缺陷）：`onKey` 依赖 `pendingSearchFocus`、`setSearchOpen`、`searchInput`、`root` 四个外部引用。搬到 `use-find-shortcut.ts` 时必须作为参数/返回值传入传出，否则行为会变；文档「行为型 seam，真实 `keyboard.press` 三场景双跑」与源码依赖形态匹配 ✅。
- 仓内另有捕获型 keydown（单元格详情 `Esc`），与 Ctrl+F 不冲突，不构成 owner 重叠。

## 3. 文档级问题（不改代码，仅登记）

| 编号 | 位置 | 问题 | 影响 |
|---|---|---|---|
| D1 | `A-模块切分与并行排期.md` L34 / `modules.json` L360 | S5 源文件路径不存在（缺 `workspace/shell/`）；与 `modules.json` L360（m02）自相矛盾 | 按文档直接找文件会失败；m00 交接表指向不存在的文件 |
| D2 | A 文档 L26 | 引用 `review-stage2.md`，但本目录无该文件 | 修正来源不可追溯；建议补文件或改为「已并入本节」 |
| D3 | A 文档 L30（S1） | 职责越界 + 判定自相矛盾（见 §2 S1） | 按现文本实施会把 `keepFoot`/`footClassName` 漏在原处、或把确认 hook 搬进 m06 |
| D4 | A 文档 L45 判据 7 | 「8 个动作在三种布局下逐项一致」与 `railRun` 实况不符 | 判据不可达，实施时必然要么放宽要么造假 |
| D5 | A 文档 L47 | 基线设计落 `src/client/styles/baseline/computed-style.json`，由 `scripts/verify-modules/m00-baseline.mjs` 产出 | 本次只读段按任务要求落 `stage-c/m00-baseline.json`；m00 实施时需二选一并写清「以哪份为准」，否则会出现两份基线互相打架 |
| D6 | `modules.json` m00.seamFiles | `sql-workspace-tab.tsx` 的 `handoffTo` 统一写 `m03`，而 A 文档把 S1/S2/S3 分别交给 m06/m04/m08 | 语义上可自洽（文件残部归 m03，抽出的件归各模块），但交接表未写「残部 owner」，容易读成冲突；建议补字段区分 `residualOwner` 与 `extractedOwner` |

> 处置（2026-11-15）：D1/D3/D4/D5 已按本报告结论改入 A / E / G / modules.json——S5 路径统一为 `src/client/workspace/shell/connection-tree-toolbar.tsx`（**拆分前**位于 `src/client/workspace/shell/connection-tree-list.tsx` L192-197，拆分后工具条独立成文件；两个路径是同一段代码的前后关系，不是冲突），锚点写为 `<div className="db-sidebar-toolbar db-connection-search-toolbar">` L192-197，`{searchNotice}` L198 与树根 L199-212 留在 list、不搬；S1 职责删 `keepFoot`/`footClassName`、一致性改为 hook 随段迁入；判据 7 改为以 `ResourceActions` 的 item 描述符为唯一数据源、两种呈现逐 7 个动作 id 比对，并取消 rail 断言（`rail` 为死代码，见 `deviations.md` D18）；基线统一 `.trae/documents/ui-verification/stage-c/baseline/computed-style.json`（`stage-c/m00-baseline.json` 降级为临时取证，不作交付基线）。D2/D6 保留为已知读法提示。

## 4. 拆分前基线

### 4.1 产物与命令

| 项 | 值 |
|---|---|
| 基线 | `.trae/documents/ui-verification/stage-c/m00-baseline.json`（31 路由 × 4 上下文 × 23 锚点，约 1.66 MB） |
| 采集脚本 | `.trae/documents/ui-verification/stage-c/m00-baseline-collect.mjs`（新增文件，只读产品代码） |
| 生成 | `node .trae/documents/ui-verification/stage-c/m00-baseline-collect.mjs` |
| 比对 | `node .trae/documents/ui-verification/stage-c/m00-baseline-collect.mjs --check`（有差异时退出码 1，并打印 `DIFF` 行） |

复跑前提：仓库根目录执行，`node_modules/{playwright,esbuild}` 已存在（复用 `npm run test:style-gate` 的同一套依赖，未新装任何包）。构建中间物落系统临时目录（`os.tmpdir()`），**不写 `artifacts/`**，不改工作区文件。

### 4.2 复用而非另造

| 复用对象 | 用法 |
|---|---|
| `scripts/style-gate-ui-acceptance.mjs` 的 esbuild 夹具 | 运行时从该文件字符串抽取 `contents: \`…\`` 模板，不复制夹具源码；闸门改夹具，基线自动跟随 |
| 同文件的 `const setups = {…}` | 运行时抽取后以同名作用域变量（`main`/`page`/`assert`/`warnNote`/`openKnowledgeDrawer`）执行，**31 条路由清单的唯一来源**仍是闸门 |
| `scripts/lib/browser.mjs`、`scripts/lib/fixture-server.mjs` | 直接 import，浏览器启动与静态服务与闸门同源 |
| `.trae/documents/ui-verification/regions.json` | 区域锚点取 `selectors.implementation[0]` |

### 4.3 口径

- **路由数：31**，与 `test:style-gate` 的 `setups` 完全一致（`sql` … `kafka-groups-warning`），无增减。任务书说的「31 个路由」与实际一致，差在**语义**：这 31 条是单页夹具里的 31 个 `stylePage` 场景，不是 31 个 URL；因此「路由」在本仓库等于「闸门场景」。
- **场景 3 个**：`sql-tab`、`detail-rail-wide`、`detail-rail-compact`，来自 stage-c 自有夹具 `m00-seam-scenes.tsx`（不进 `scripts/`、不改 `regions.json`）。基线共 31 路由 + 3 场景 × 4 上下文 = 136 个测量点。
- **上下文 4 个**：720 浅色、560 浅色、400 浅色、720 深色（与闸门同宽同序）。
- **锚点 25 个**：`regions.json` 中登记了 `selectors.implementation[0]` 的 23 个 + 补充锚点 `S1-result-foot`（`.db-query-result-foot.db-sql-result-foot`）、`S3-result-summary`（`.db-query-result-summary`）。
- **DOM 签名**：根节点（路由用 `[data-instance=main]`、场景用 `[data-instance=seam]`）的全部后代，每节点 `tag + class + 直接文本(≤40 字) + 四舍五入 rect`，按文档序拼接后 SHA-256。
- **计算样式快照**：每个锚点取 `count` + 内容盒 `rect` + 12 个属性 —— `height / minHeight / width / padding / fontSize / fontWeight / color / backgroundColor / borderBottomWidth / borderBottomColor / borderRadius / display`。
- **摘要**：`routeDigest`/`sceneDigest = sha256( sha256(dom) + "\n" + sha256(anchors) )`，按 `路由/场景 × context` 各一条，共 136 条。
- **行为探针**（仅 `sql-tab` 场景，执行一次查询后采集）：`ctrlFInsideOpensSearch`、`ctrlFInsideEditorStaysInEditor`、`ctrlFOutsideIgnored`、`keydownListenerReattached`。前三条守 S6 的分支语义，第四条守 effect 依赖数组不变成不稳定引用（重渲染前后 capture keydown 监听 add/remove 计数必须不变）。
- **时钟冻结**：页面注入固定 `Date.now = 1763000000000`。原因见 4.5。
- **源树哈希**：`inputs.sourceTree` 记录 `src/client/**/*.{ts,tsx,css}` 每个文件的 sha256。它**不参与判红**，只用于在差异报告里列出并发改动文件，区分「我方回归」与「旁路会话改动」。场景页另有稳定化：测量前要求 DOM 签名连续两次一致（120ms 间隔，最多 6 次），避免采到 CodeMirror/异步能力探测的瞬时态。

### 4.4 可复现性证据

- 连续 3 次 `--check`（跨分钟边界）结果 `差异 0 项`，退出码 0。期间旁路会话正在改 `redis/workspace.tsx`、`object-detail-pane.tsx`、`object-home.tsx`，报告输出 `INFO 源文件变化 n 改` 但未被计成差异。
- 反向验证（三类，全部只改基线 JSON、不改产品代码）：
  - 改 `routeDigests.redis@720|light` → `DIFF route:redis@720|light 摘要不一致`，退出码 1；
  - 改 `sceneDigests['sql-tab']@720|light` → `DIFF scene:sql-tab@720|light 摘要不一致`，退出码 1；
  - 翻转 `behavior.ctrlFInsideOpensSearch` → `DIFF 行为探针 ctrlFInsideOpensSearch 变化 false → true`，退出码 1。
- 三次篡改均用临时备份还原；最终 `m00-baseline.json` 无 `tampered`、无 `.bak` 残留，`schema = m00-baseline/2`。
- 并发说明：2026-11-15 01:00 左右旁路模块改动过 `queries-page.tsx`（`db-queries-search` → `db-catalog-search`）与对象页，导致当次 `--check` 出现 `templates`/`kafka-groups`/`object-home`/`workbench` 差异。这不是基线自身漂移，重采后消失；因此**每条 seam 的验收改用「改前立即 `--capture` + 改后 `--compare`」**，避免并行写树时拿旧基线误判。

### 4.5 踩到的坑（已修，写进脚本注释）

`ai` 路由渲染 AI 执行记录，其中的相对时间（「1 分钟前」）会随真实时间变化，导致同一份代码跨分钟两次采集的 DOM 签名就不同 —— 首次反向验证时 4 个上下文的 `ai` 摘要全部不一致。修法是**冻结页面时钟**（而不是把数字从签名里抹掉），既保留文本与布局真实值，又让签名可重复。

### 4.6 覆盖缺口（必须知道的限制）

1. **83 个区域里只有 23 个登记了实现锚点**（`selectors.implementation` 非空），其余 60 个（多为宿主域/无实现选择器）无法进入快照。基线只冻结这 23 个。
2. **5 个锚点原先在 124 次测量中 0 命中**（全部记为 `missing: true`，表现为「该锚点未被检出」，不是绿）：
   - `R-M18` `.db-sql-keep-result`（保留上次结果开关）—— 当时夹具的 SqlPage 不传 `toolbarExtra`，Pin 从不渲染
   - `R-M27` / `R-M52` `.db-query-result-status`（结果状态 chip）—— 当时夹具不传 `status`
   - `R-M39` `.db-detail-rail`、`R-M54` `.db-detail-rail:visible`（右栏/右侧 dock）—— 当时夹具无对象详情页

   **已覆盖（2026-11-15 补）**：stage-c 自有夹具 `m00-seam-scenes.tsx` 新增 3 个场景，这 5 个锚点全部有来源，不再记「无基线保护」：

   | 场景 | 覆盖锚点 |
   |---|---|
   | `sql-tab` | `R-M18` `.db-sql-keep-result`、`R-M27`、`R-M52` `.db-query-result-status` |
   | `detail-rail-wide` | `R-M39` `.db-detail-rail`、`R-M54` `.db-detail-rail:visible` |
   | `detail-rail-compact` | `R-M39`、`R-M54`（窄档几何） |

   于是 **S2 的 Pin、S3 的 status、S1/S3 的 foot/summary** 都进入基线回归范围。基线已按该夹具重采（`schema = m00-baseline/2`），实测命中：

   | 锚点 | 命中位置（count） | 其余 31 路由 |
   |---|---|---|
   | `R-M18` `.db-sql-keep-result` | `sql-tab` 4/4 上下文各 1 | 0 |
   | `R-M27` / `R-M52` `.db-query-result-status` | `sql-tab` 4/4 上下文各 1 | 0 |
   | `R-M39` `.db-detail-rail` | `detail-rail-wide`、`detail-rail-compact` 各 4/4 上下文各 1 | 0 |
   | `R-M54` `.db-detail-rail:visible` | 同上，各 1 | 0 |

   **残留风险（明确登记，不静默跳过）**：这 5 个锚点只在上述场景内有基线保护，31 条闸门路由仍为 0 命中。含义是「若别的路由以后也开始渲染这些节点，基线发现不了新增」，而不是「节点没有保护」。`R-M54` 的 `:visible` 判定依赖 Playwright 伪类，`display:none` 时计 0，与设计稿「只保护可见轨」一致。
3. **`R-M15` `.db-sql-toolbar` 最多命中 2 个元素**（如存档结果视图叠加时）。基线取第一个元素测量并记录 `count`；比较时 `count` 变化本身也会让摘要变化，可发现「多出一个工具条」这类回归，但不会告诉你第二个元素的样式。
4. 锚点不唯一即取首个：`R-M31`/`R-M50` 同为 `tbody td`（最多 320 个）、`R-M34`/`R-M51` 同为 `thead th:first-child` / `.db-object-column-resizer`。这是 `regions.json` 现有登记的口径，基线不改登记表。

### 4.7 与拆分后的比对方法

1. **每拆一条 seam 的推荐口径**（并行会话在改同一工作树时必用）：
   ```
   node .trae/documents/ui-verification/stage-c/m00-baseline-collect.mjs --capture="$env:TEMP/pre.json"
   …改代码…
   node .trae/documents/ui-verification/stage-c/m00-baseline-collect.mjs --compare="$env:TEMP/pre.json"
   ```
   `--compare` 只读不写，输出 `差异 0 项` 才算通过；若打印 `INFO 源文件变化 …`，说明期间有并发改动，需先判断是否与本次 seam 相关。
2. 树安静时仍可用冻结基线：`--check` 比对 `routeDigests`（124 条）+ `sceneDigests`（12 条）+ `behavior`（4 个探针）+ 路由/场景增删。`snapshots`/`sceneSnapshots` 明细保留在基线里，用于定位是哪条路由哪个锚点的哪个属性变了。
3. `inputs` 记录了 `styleCssSha256` / `regionsSha256` / `gateSourceSha256` / `seamSourceSha256` / `sourceTree`：
   - `style.css` 拆成 partials 后**必然**变化，因此不拿它判红；
   - `regionsSha256`/`gateSourceSha256`/`seamSourceSha256` 变化说明「锚点表、闸门夹具或场景夹具被改过」，基线失效，`--check` 先输出 `基线失效：<key> 已变化` 再列差异，退出码 1；
   - `sourceTree` 仅用于归因，不判红。
4. 已知失效场景：拆分若新增/删除 DOM 节点（如 S4 后续把三套按钮归一），`dom` 摘要会变，属**预期变化**，需要按「DOM 差异清单」人工确认后再更新基线，不能直接覆盖。

## 5. 本段未做的事

- 未改任何 seam 指向的源码（按任务要求只写结论）；本报告结论已落进 `modules.json` / A / E / G（见 §3 处置行）。
- 未生成 `src/client/styles/baseline/computed-style.json`；口径已定：交付基线唯一路径 `.trae/documents/ui-verification/stage-c/baseline/computed-style.json`，本次 `stage-c/m00-baseline.json` 仅作临时取证。
- 未执行实际拆分（另派）。

## 6. 第二段 seam 拆分记录（2026-11-15）

### 6.1 口径修正（覆盖 §4.3 的旧数字）

- **场景 5 个**：新增 `sql-run-menu`（`SqlRunWorkspace`，`iconActions=false`）覆盖 `ResourceActions` 菜单形态；新增 `result-tabs`（两条归档 + 当前结果）给 S1 抽出物补正向证据。测量点 31 路由 + 5 场景 × 4 上下文 = **144** 个，锚点 26 个（新增 `S1-result-tabs`）。
  为什么必须新增：31 条闸门路由里没有任何一条同时满足「渲染 cmdbar」+「`iconActions=false`」（`ai` 路由的 `.db-resource-actions` 是别的组件，只有 1 个按钮），菜单形态此前是 0 覆盖。
- **动作清单探针**（S4 专用，`behavior.actionInventoryIcon` / `behavior.actionInventoryMenu`，值均为 JSON 字符串）：
  - icon 平铺：读到第二个 `.db-cmd-sep` 为止，排除紧随其后的 `toolbarExtra`（Pin、picker），实录 5 项；
  - 菜单直接区：720/560/400 三档宽度各读一次（`limit` 取 3/2/2）；
  - 溢出菜单：400 宽展开一次，读 `button[role=menuitem]` 的 label 与 `aria-disabled`，读完 Escape 关闭。
  逐项比的是 label / aria-label / disabled，基数按真实节点算：**动作 7 项**（run/format/explain/all/save/clear/apply，其中 all/apply 在两种消费方都被 actions 关掉），**不是 8 项**。
- `rail` 只有 3 个节点（运行/停止/进度），且 `ExecutionWorkbench` 从不渲染它 —— 不建 rail 断言、不补场景（独立审查已确认是死代码，删不删由 S4 归一统一处理）。本段只把它同源搬进 `sql-cmdbar.tsx`，调用形状不变。

### 6.2 逐条结果（每条都是「改前 `--capture` → 改代码 → 改后 `--compare`」）

| seam | 目标文件（仓库相对路径） | 差异条目 | 验收脚本 |
|---|---|---|---|
| S1 | `src/client/sql-result-section.tsx` | 0 | `result-tabs` 场景里 `.db-query-result-tabs` 命中 1（拆前拆后同值）；`test:tab-results-ui` 预存在红（签名未变） |
| S2 | `src/client/sql-pickers-slot.tsx` | 0 | `.db-sql-keep-result` 仍命中（锚点组 25/25 不缺失） |
| S3 | `src/client/sql-result-foot.tsx` | 0 | `S3-result-summary` / `.db-query-result-status` 命中不变 |
| S4 | `src/client/sql-cmdbar.tsx` | 0 | `test:style-gate` 160 项（与拆分前同一计数、同一条 `.db-sql-result-foot .db-resource-actions` @container） |
| S5 | `src/client/workspace/shell/connection-tree-toolbar.tsx` | 0 | `test:connection-tree` 预存在红：`子级草稿缩进应为 14px（实际 0）`（与本 seam 无关） |
| S6 | `src/client/grid-search/use-find-shortcut.ts` | 0 | `behavior` 四条 `ctrlF*` 与 `keydownListenerReattached=false` 均未变；`test:grid-unknown`/`test:tab-results-ui` 预存在红（签名未变） |

- 差异条目指 `--compare` 输出的 `routeDigests` / `sceneDigests` / `behavior` 三项合计，全部为 0，退出码 0。
- 每条 `--compare` 输出的 `INFO 源文件变化 …` 只列本次拆分的文件（S6 时含 6 改 3 增），未出现旁路文件，说明这几次没有并发改动干扰。
- `S2` 的 `Pin`（`.db-sql-keep-result`）按裁决**不搬**，仍在 `sql-workspace-tab.tsx` 的 `toolbarExtra` 内。
- `S1` 的 `useWorkbenchConfirm()` 判定以源码为准：①绑定来自 `useWorkbenchConfirm()`（L584），`confirm` 只被 `deleteResult` 使用，`confirmation` 在原文件渲染（L606），未搬进新组件；②L586/L607 的「不搬家」结论与源码一致，无需改代码。

### 6.3 预存在红（与本次拆分无关，签名逐字比对）

| 脚本 | 失败签名 | 判定依据 |
|---|---|---|
| `test:tab-results-ui` | 等不到「结果已释放；请重新执行该语句。」 | 拆分前已复现（临时还原 S1 改动后签名相同） |
| `test:execution-boundary` | 等不到「收起结果」按钮 | 同上 |
| `test:style-gate` | 160 项不达标（含 `db-queries-search` 容器规则、icon-button 23px） | 拆分前后同为 160 项，未新增条目 |
| `test:connection-tree` | `子级草稿缩进应为 14px（实际 0）` | 断言对象是草稿行缩进，与工具条搬家无交集 |
| `test:grid-unknown` | 提示条存在但 `hidden` | DOM 里能查到该 `span`，只是不可见；与 Ctrl+F 抽取无关 |

### 6.4 本段未动的边界

- 未改 `src/client/style.css`、CSS 分片、`scripts/`、`test/`、`regions.json`。
- 未提交 git、未执行 `install:desktop`、未安装依赖。
- `npm run typecheck`、`npm run build` 均通过（构建输出 `Built host ESM, DSH client factory, isolated preview and standalone server.`）。

### 6.5 交付基线刷新与三项硬验收

拆分过程中每条 seam 用的是临时 `--capture/--compare`（不入库）。全部拆完后按新增的 5 场景 + 26 锚点 + 6 条行为键**重新生成**了交付基线 `.trae/documents/ui-verification/stage-c/m00-baseline.json`，并重跑硬验收：

| 项 | 结果 |
|---|---|
| `--check` 第 1 次 | 差异 0，退出码 0 |
| `--check` 第 2 次 | 差异 0，退出码 0 |
| 篡改 `behavior.actionInventoryMenu` 末位加空格 | `DIFF 行为探针 actionInventoryMenu 变化`，差异 1 项，退出码 1；已从 `.bak` 原样还原并复验 |
| `--check` 第 3 次 | 差异 0，退出码 0 |

中间有一次 `scene:sql-tab@400|light` 单点差异：同一时刻 `INFO 源文件变化 1 改：src/client/sql-workspace-tab.tsx`，而 `sourceTree` 与 31 条路由摘要全部一致，判定为并行会话改写该文件造成的瞬时窗口（该文件随后 mtime 更新但内容回到基线态）。三次干净复跑均在窗口之后完成，未改基线来迁就差异。

### 6.6 独立评审结论（评审者非编码者）

- 结论 `APPROVE-WITH-NITS`：A 等价性 / B 无第二套实现（除下列 BLOCKER）/ C 不可逆风险 / D 探针真实性 / E 命名一致 均 PASS。
- 已采纳并修掉的 NIT：
  1. 交付基线过期（仍为 3 场景 4 行为键）→ 已按 §6.5 重新生成并三次复跑；`actionInventory*` 已进基线，拆断点回归会被摘要命中。
  2. `sql-result-foot.tsx` 头注释称「`formatSqlBatchStatus` 与 `busy` 判断留在调用方」与实现不符 → 已改为「只做呈现，数据全由调用方传入」。
  3. S1 只有代码级证据 → 新增 `result-tabs` 场景 + `S1-result-tabs` 锚点，现已有点位上 DOM/计算样式证据。
- 待裁决 BLOCKER（未自行处理，按止损规则上报）：`src/client/ai-collab-pane.tsx` 里仍内联 `SqlToolbarSchemaTable` + `SqlToolbarTemplatePicker` 这对 picker，与 `SqlPickersSlot` 构成两套组合逻辑。收敛需要改该文件，而它不在 m00 写集内 —— 需登记 owner 或加进写集后再做，本段未动。

