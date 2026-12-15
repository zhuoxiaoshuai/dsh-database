# 归属补丁方案 rev1

> 只出方案，本轮不改代码、不改 `modules.json`、不改设计稿。
> 输入：`coverage/our-structure.md`（节点枚举）+ `stage-c/modules.json`（15 模块写集）+ `E-每模块验收句.md`。
> 用途：按本表重切模块，然后开开发。
> 生成时间：2026-11-15。复核命令见 §7。

## 0. 先勘误：无主节点不是 45 个，是 43 个

逐节点拿锚点文件去比对 `modules.json` 的 `files` 写集，原表有 3 个误报、1 个漏报：

| 节点 | 原判 | 实测 | 依据 |
| --- | --- | --- | --- |
| L0-05 `.db-connection-backdrop` | 无归属 | **m09** | 锚点 `workspace/shell/workbench-shell.tsx` 在 m09 写集；m03-01 只是被复用的分片 |
| L4-18 `.db-catalog-search`（对象页复用） | 无归属 | **m01** | 锚点 `parts/controls/search-field.tsx` 在 m01 写集，节点只是二次实例化 |
| L6-15 `.db-menu-head` | 无归属 | **m02** | 锚点 `workspace/tree/tree-menu.tsx` 在 m02 写集 |
| L2-39 `.db-pane-gutter.is-horizontal` | m09 | **无归属（漏报）** | 锚点是 `execution-workbench.tsx:104`，该文件不在任何写集；m09 只有 `pane-gutter.tsx` 组件 |
| L3-06/07 导出动作 | 无归属 | **确认无归属** | 锚点是 `src/client/results.tsx`，不是 m12 的 `kafka/results.tsx`。两个同名文件，行 44/46 落在前者 |
| L3-41 `.db-query-result-search-slot` | m08 | **m06** | 渲染在 `query-result-frame.tsx`（m06）；m08 只是断言方 |
| DS-10 Redis 键树 `.db-search-tree` | m13 | **m02（文件）/ m13（实例）** | `workspace/tree/search-tree.tsx` 在 m02 写集，Redis 只是实例化点，属共享组件灰区 |

清点结果：**45 − 3 误报 + 1 漏报 = 43 个无主节点**（含 L6-18/19 与 L0-09/10 是同两个节点的重复登记）。

### 0.2 顺手补登记 4 个枚举漏项

树里没有、但确实存在的容器与页面分支，重切时一并算进去，否则模块节点数会偏小：

| 补登记 | 锚点 | 说明 |
| --- | --- | --- |
| `.db-sql-result` / `.db-sql-result-body` | `execution-workbench.tsx:105` | 结果区外层容器，夹在分栏与结果框之间，原树跳过了 |
| `.db-shell-status-vsep` | `source-workspace.tsx:128` | 状态行第二段前的竖向分隔，L5 原来只记了 8 个 |
| `.db-shell-row.is-detail-compact` | `source-workspace.tsx:111` | <760 时右栏退化为抽屉的变体态 |
| `.db-queries-page` / 知识库 / `.db-ai-executions` | `sql/queries-page.tsx:...`、`workspace/knowledge/knowledge-layout.tsx`、`ai-executions.tsx` | **三个页签内容整枝没枚举**，导致 m11 在树里只剩「保存经验弹窗」1 个节点 |

### 0.3 `modules.json` 现状体检（重切前先修）

- 15 个模块共 163 条文件路径，**没有任何文件被两个模块同时声明**（文件层 0 冲突）。这是好消息：补写集不会因为抢文件而打架。
- 但有 2 条路径在仓库里不存在：
  - `scripts/verify-modules/m03-cmdbar.mjs`
  - `src/client/workspace/shell/connection-search.ts`（实际是 `.tsx`）

  重切前先修这两条，否则新模块的 verify 会静默跑不到，出现「断言绿了其实没跑」的假绿。

## 1. 43 个无主节点逐个给归属

判定优先级：① 锚点文件已在某模块写集 → 跟随（0 节已处理）；② DOM 在谁的容器里；③ 样式分片归谁只作旁证，不单独决定归属。

| ID | 节点 | DOM | 锚点 | 主分片 | 目标 | 依据（一句） |
| --- | --- | --- | --- | --- | --- | --- |
| L0-09 | 全局 Tooltip 层 | `.db-tooltip-layer` | `overlay/tooltip.tsx:46` | m12-07 | **m09** | 挂在 `.db-shell` 根、全站共用一层，属工作区框架的全局层；m12-07 是共享浮层主题片，不代表 m12 语义 |
| L0-10 | 全局 Toast | `.db-toast` | `shell/database-workspace.tsx:300` | m14-10 | **m09** | 与 Tooltip 同一出口，由应用壳统一渲染；`database-workspace.tsx` 是全站根组件，归框架 |
| L1-11 | 搜索提示条 | `.db-conn-search-notice` | `shell/connection-search.tsx:285` | m09-12 | **m01** | 它长在侧栏搜索行正下方，是 m01 搜索条的第三行；m09-12 只是被复用的状态提示片 |
| L1-12 | 搜索进度段 | `.db-conn-search-text.is-progress` | `connection-search.tsx:285` | m09-12 | **m01** | 同一条提示条的分段，跟 L1-11 一起走 |
| L1-13 | 「搜索全部」动作 | `.db-text-button` | `connection-search.tsx:299` | m09-12 | **m01** | 搜索状态机的动作出口，状态在 m01 的搜索行内 |
| L2-01 | 源工作区根 | `.db-source-workspace` | `source-workspace.tsx:106` | m11-08 | **m09** | 中栏骨架，见 §2 方案 B；m11-08 是整页底色片，不构成语义 |
| L2-02 | 页级工具条槽 | `.db-shell-top` | `source-workspace.tsx:107` | m10-06 | **m09** | 页级工具条插槽，与右栏 dock 同属框架容器（同 §2） |
| L2-03 | 工作台主体 | `.db-shell-main` | `source-workspace.tsx:108` | m06-08 | **m09** | 页签条 + 主体的纵向容器，框架职责 |
| L2-12 | 页签内容 | `.db-tab-body` | `source-workspace.tsx:114` | m06-08 | **m09** | `m09-frame.mjs` 已在断言这个容器，补文件路径只是把既成事实写正 |
| L2-13 | 分栏行 | `.db-shell-row` | `source-workspace.tsx:111` | m08-06 | **m09** | 中栏/右栏横向分栏，右栏 dock 也归 m09，同一行不能分给两家 |
| L2-14 | 分栏容器 | `.db-shell-panes` | `source-workspace.tsx:112` | m08-06 | **m09** | 同上，与 `.db-shell-row` 成对出现 |
| L2-28 | 视图切换 | `.db-execution-view-switch` | `execution-workbench.tsx:99` | m03-01 | **m09** | 它是「编辑/结果」视图的框架开关，不是命令条动作；同文件见 §2 |
| L2-29 | 编辑器/结果分栏 | `.db-sql-split` | `execution-workbench.tsx:101` | m03-01 | **m09** | 文件注释自述「split / resize / collapse belong here」，这三件事都是 m09 的分栏职责 |
| L2-30 | 编辑器行 | `.db-sql-editor-row` | `execution-workbench.tsx:102` | m02-01 | **m09** | 分栏内的行容器，随 `.db-sql-split` 一起走 |
| L2-39 | 编辑器-结果分隔条 | `.db-pane-gutter.is-horizontal` | `execution-workbench.tsx:104` | m07-05 | **m09** | 渲染的是 m09 的 `PaneGutter` 组件，只是宿主文件无主；按文件归属并与组件归属对齐 |
| L3-06 | 导出 CSV/JSON | `.db-result-export-actions` | `results.tsx:44` | m14-20 | **m06** | 渲染进结果头动作组 `.db-query-result-head-actions`，与收起/复制/删除同组，属结果区头部 |
| L3-07 | 更多导出菜单 | `.db-popover-layer` | `results.tsx:46` | m12-05 | **m06** | 导出组的溢出态，随 L3-06 走；m12-05 是共享浮层片 |
| L4-16 | 对象页标题 | `.db-resource-heading` | `layout/resource-list.tsx:12` | m13-11 | **m10** | 对象页根 `.db-object-home` 已归 m10，标题是它的第一行 |
| L4-17 | 对象页工具条 | `.db-resource-toolbar` | `layout/resource-toolbar.tsx:6` | m13-18 | **m10** | 同上；Kafka/Redis 复用的是组件，不是归属 |
| L5-01 | 状态栏 | `.db-shell-status` | `source-workspace.tsx:120` | m08-06 | **m09** | 见 §3；m09-V7/F5/F7 的落点，样式在 m13-18 |
| L5-02 | 连接段 | `.db-shell-status-conn` | `source-workspace.tsx:121` | m13-18 | **m09** | 状态栏第一段，文案由 m09-F5 判 |
| L5-03 | 状态点 | `.db-shell-status-dot` | `source-workspace.tsx:122` | m13-18 | **m09** | 连接存活指示，m09-F5 判「有结果不得显示未连接」 |
| L5-04 | 状态文字 | `.db-shell-status-state` | `source-workspace.tsx:123` | m13-18 | **m09** | 已连接/未连接文案，m09-V7/F5 直接用 |
| L5-05 | 分隔符 | `.db-shell-status-sep` | `source-workspace.tsx:124` | m13-18 | **m09** | 同段装饰符，随状态栏走 |
| L5-06 | 连接名 | `.db-shell-status-name` | `source-workspace.tsx:125` | m13-18 | **m09** | m09-F5 断言里的连接名 |
| L5-07 | 环境标记 | `.db-shell-status-env` | `source-workspace.tsx:126` | m13-18 | **m09** | SIT/UAT 徽标，m09-V7 判 |
| L5-08 | 结果信息尾注 | `.db-shell-status-detail` | `source-workspace.tsx:128` | m13-18 | **m09** | m09-F7「切页签再切回行数不丢」的显示端 |
| L6-01 | 对话框容器 | `.db-overlay` / `.db-dialog` | `overlay/dialog-frame.tsx:18-19` | m14-10 | **m09** | 弹层挂载在 `.db-shell` 根，焦点/滚动锁由壳统一管，属框架全局层 |
| L6-02 | 对话框标题 | `.db-dialog-heading` | `dialog-frame.tsx:16` | m14-10 | **m09** | 对话框骨架的一部分，随 L6-01 |
| L6-03 | 对话框主体/页脚 | `.db-dialog-body` / `.db-dialog-footer` | `dialog-frame.tsx:17` | m14-12 | **m09** | 同上；具体表单内容归各业务模块，壳归 m09 |
| L6-04 | 连接弹窗类型选择 | `.db-connection-pick-grid` | `connection-form.tsx:80` | m02-13 | **m02** | 连接是左树的数据实体，新建/编辑都写回树；m01 只管「新建连接」按钮入口 |
| L6-05 | 连接类型卡片 | `.db-connection-pick-card` | `connection-form.tsx:81` | m02-13 | **m02** | 同上，选方言即决定树的节点形状 |
| L6-06 | 连接字段组 | `.db-connection-fields` | `connection-form.tsx:89` | m14-16 | **m02** | 字段由各数据源 `connection.fields` 供给，落点在连接实体 |
| L6-07 | 表单段标题 | `.db-form-section-title` | `connection-form.tsx:90` | m14-04 | **m02** | 连接表单的结构件，随 L6-06 |
| L6-08 | 记住密码 | `.db-remember-row` | `connection-form.tsx:97` | m14-05 | **m02** | 连接凭证策略，属连接实体配置 |
| L6-09 | 测试连接/保存 | `.db-dialog-footer button` | `connection-form.tsx:78` | m14-06 | **m02** | 提交动作写回连接列表，属连接生命周期 |
| L6-10 | 可见目录弹窗 | `.db-schema-filter-list` | `circle-dialog.tsx`→`visible-catalog-dialog.tsx:36` | m01-05 | **m02** | 它决定树里显示哪些 schema，是左树数据面；弹窗只是壳 |
| L6-11 | 可见目录条目 | `.db-schema-filter-item` | `visible-catalog-dialog.tsx:39` | m01-05 | **m02** | 同上，勾选结果直接改变 m02 的树内容 |
| L6-14 | 右键菜单骨架 | `.db-operation-menu` | `overlay/menu.tsx:21` | m14-12 | **m09** | 定位/翻转/关闭的浮层壳，与 Tooltip 同层；菜单项内容由各模块传入 |
| L6-16 | 子菜单/帮助浮层 | `.db-popover-layer` | `overlay/action-menu.tsx:13` | m12-05 | **m09** | 同 L6-14，共享浮层壳；具体条目属调用方 |
| L6-17 | 网格复制菜单 | `.db-grid-copy-menu` | `grid-copy/menu.tsx:94` | m11-08 | **m07** | 复制的是网格单元格/行，属结果网格交互，跟 m07 走 |
| L6-18 | Tooltip 层（重复登记） | `.db-tooltip-layer` | `overlay/tooltip.tsx:46` | m12-07 | **m09** | 与 L0-09 同一节点，重切时按一条算 |
| L6-19 | Toast（重复登记） | `.db-toast` | `database-workspace.tsx:300` | m14-10 | **m09** | 与 L0-10 同一节点，重切时按一条算 |

### 1.1 重切后的模块账本

| 模块 | 现节点 | 本表补入 | 重切后 | 需新增到 files 的路径 |
| --- | --- | --- | --- | --- |
| m01 侧栏头部与搜索条 | 11 | 3 | 14 | `workspace/shell/connection-search.tsx` |
| m02 左树层级与文件夹 | 22 | 8 | 30 | `workspace/connection/connection-form*.tsx`、`workspace/shell/visible-catalog-dialog.tsx` |
| m03 命令条主区与执行编排 | 12 | 0 | 12 | 无（`execution-workbench.tsx` 按 §2 归 m09） |
| m04 选择器与下拉浮层 | 6 | 0 | 6 | 无 |
| m05 编辑器与查找 | 6 | 0 | 6 | 无 |
| m06 结果区头部与子页签 | 14 | 2 | 16 | `results.tsx` |
| m07 结果网格 | 15 | 1 | 16 | `grid-copy/menu.tsx` |
| m08 结果底部条带 | 15 | 0 | 15 | 无 |
| m09 工作区框架 | 17 | 27 | **44** | `workspace/source/source-workspace.tsx`、`workspace/source/execution-workbench.tsx`、`workspace/parts/overlay/{dialog-frame,menu,action-menu,tooltip}.tsx`、`workspace/shell/database-workspace.tsx` |
| m10 对象页与详情抽屉 | 22 | 2 | 24 | `workspace/parts/layout/{resource-list,resource-toolbar}.tsx` |
| m11 查询页与经验库 | 1（漏枚举） | 补 3 个页面分支 | ≥4 | 无（`sql/queries-page.tsx` 本就在写集） |
| m12 Kafka | 9 | 0 | 9 | 无 |
| m13 Redis/Nacos/Oracle | 12 | 0 | 12 | 无 |
| m14 主题与基础件 | 0 | 0 | 0 | 无（见 §6） |
| m00 基线 | 0 | 0 | 0 | 无（见 §6） |
| 无归属 | 43 | −43 | **0** | — |

两点后果要提前知道：

1. **m09 会变成 44 个节点的大模块，但只有 20 条断言**（密度 0.45），是全仓最低。补写集的同时必须给它加断言预算，否则「文件有主、行为没人验」。建议优先补 §5 里 m09 那 7 项。
2. **m09 需要改范围描述**：从「工作区框架（页签条/分栏/右栏 dock/状态行）」扩为「工作区框架与全局层（含弹层壳/Tooltip/Toast/应用根）」，否则名不副实。

## 2. L2 中栏容器 10 个节点：m15 新模块 vs 并入现有

对象是 `.db-source-workspace` → `.db-sql-editor-row` 这 9 个，加同源文件的 `.db-pane-gutter.is-horizontal`（L2-39），共 10 个，分布在 2 个文件：`source-workspace.tsx`（6 个）、`execution-workbench.tsx`（4 个）。

### 方案 A：新增 m15「中栏骨架」

- 写集：`source-workspace.tsx` + `execution-workbench.tsx` + `workspace-sources.tsx`（后者是 `SourceWorkspace` 的唯一装配点，目前也无主）
- 需新建 `scripts/verify-modules/m15-frame.mjs`，并在 E 文档新增 §16（10 条纯几何断言）
- 好处：容器层独立成块，语义最干净，m09 不会继续膨胀。

### 方案 B：并入现有 —— `source-workspace.tsx` → m09，`execution-workbench.tsx` → m09

- 不新增模块、不新增脚本，只给 m09 加 2 条文件路径。
- m03 保持「命令条 + 执行编排」，不碰布局文件。

### 对比（重点看「谁跟谁抢同一批文件」）

| 维度 | A：m15 | B：并入 m09 |
| --- | --- | --- |
| 文件唯一性 | 两边都是单主，文件层都 0 冲突 | 同左 |
| 与既有写集的耦合 | **`execution-workbench.tsx` 依赖 m09 的 `sql-pane-layout.ts`、`dock-split-context.ts`、`parts/hooks/use-drag-resize.ts`**，A 方案下改一次分栏要跨 m15+m09 两个模块 | 依赖全在 m09 内，一次评审闭环 |
| 断言脚本 | m09 现有脚本已在查 `.db-tab-body`、`.db-sql-split`、`.db-shell-status`，A 方案要**把这些断言迁到 m15**，迁移期两套脚本双写，最容易出现「两边都绿、实际没人管」 | 脚本直接复用，无迁移 |
| 消费者耦合 | `execution-workbench.tsx` 被 m03、m11、m12 三处 import；A 方案下这三个模块的布局改动都要先过 m15 | m09 本来就是全站依赖的框架层，多一个被依赖文件不改变依赖方向 |
| 新增空壳风险 | 10 个纯容器节点、0 行为断言，容易重演 m14「有模块、没内容」的局面 | 不新增模块，不产生空壳 |
| 重切成本 | 改 `modules.json` 增 1 模块 + 1 脚本 + E §16 + 排期 | 只加 2 条文件路径 |

**推荐 B（并入 m09）**，三条理由：

1. **同一批文件的第二个 owner 只在 A 方案出现**。`sql-pane-layout.ts` / `dock-split-context.ts` 已经是 m09 的，`execution-workbench.tsx` 只是这些逻辑的宿主；把宿主划走，等于让两个模块共同拥有同一份分栏逻辑，比「一个模块大一点」危险得多。
2. **A 方案要迁移 m09 现成断言**。`m09-frame.mjs` 已经断言这些选择器，迁移期的双脚本是典型的假绿来源。
3. **m15 会是纯容器模块**，10 个节点只能测几何，和 m14 一样有「零内容」风险；而 §6 已经说明 m14 的模式需要额外机制兜底，没必要再造一个。

如果仍要 A，最低护栏：m15 只做几何断言，不许写行为断言；必须一次性迁走 m09 里对应选择器；且 `modules.json` 里 m15 与 m09 的 `files` 不得有任何交集（现已验证可实现，因为文件本身没重复）。

## 3. m09 状态栏 8 节点：补写集的冲突检查

先纠正前提：**`source-workspace.tsx` 目前并不在 m09 写集**。m09 的 11 条 `files` 里没有它（有 `workbench-shell.tsx`、`pane-gutter.tsx`、`workspace-tabs.tsx` 等）。所以这不是「补节点」，是「补文件」。

补入后的冲突检查结果：

| 检查项 | 结果 |
| --- | --- |
| 文件被两个模块同时声明 | **0 处**（全仓 163 条路径无重复），补入不会撞 |
| 影响别的模块的 verify | `m09-frame.mjs` 已经在查 `.db-shell-status`、`.db-tab-body`、`.db-sql-split`，补文件路径是把既成事实写正，其他模块脚本都不碰这些选择器 |
| 行为语义重叠 | m09-F4 说明「搜索过滤状态在本模块」；F5/F7 已覆盖状态行文案与切换保持，补写集后断言不变 |

真正要处理的是**样式分片归属和节点归属不一致**（不是文件冲突，但会让人误判 owner）：

| 节点 | 分片 | 分片属 | 节点补后属 |
| --- | --- | --- | --- |
| `.db-shell-status` | m08-06 | m08 | m09 |
| `.db-shell-status-conn/dot/state/sep/name/env/detail/vsep` | m13-18 | m13 | m09 |
| `.db-source-workspace` | m11-08 | m11 | m09 |
| `.db-shell-top` | m10-06 | m10 | m09 |
| `.db-shell-main` / `.db-tab-body` | m06-08 | m06 | m09 |
| `.db-shell-row` / `.db-shell-panes` | m08-06 | m08 | m09 |

处置建议：**本次不切片**，在 `stage-c/shared-components.md` 里把这段登记为「共享样式层：结构归 m09、取色归 m06/m08/m10/m11/m13」，评审时以节点归属为准；真要统一，另开一次 CSS 切片任务，成本远大于收益。

另一个隐患：`.db-object-home-detail`（m10 的右栏）是通过 `pages.side` 渲染进 `.db-shell-row` 的。分栏后人（m09）和右栏人（m10）会同时改这一行的高度/宽度行为，建议在 m09 的断言里加一条「row 高度 = 中栏最高子项、右栏不参与撑高」，把边界钉死。

## 4. m11 查询页：不需要补写集，需要补枚举

核对结果：`src/client/sql/queries-page.tsx` **已经在 m11 的 `files` 里**（m11 写集第 1 条）。所以：

- 「补 `queries-page.tsx` 进写集」这个动作不存在。
- 原 `our-structure.md` §5 的「m11-F1 有断言无归属」是误报，本条作废。
- 真正的缺口是**结构树漏了整页**：`.db-queries-page`、知识库、`.db-ai-executions` 三个分支没枚举，导致 m11 在树里只剩 1 个节点。

冲突风险与顺序：

| 情形 | 结论 |
| --- | --- |
| 保持 m11 拥有查询页 | 0 文件冲突；`m11-knowledge.mjs` 的 117/129/324 行全部用 `.db-queries-page`，与 F1 一致 → **不撤断言**，只补树节点 |
| 将来把查询页交给 m09（页签内容统一归框架） | 先解冲突、后撤断言：先把 m11 的 14 条拆成「页面几何 → m09 / 保存经验与知识库 → m11」，新脚本跑绿后再撤 F1 |

顺序不能反：断言是这条链路唯一的回归网，先撤 F1 再解冲突，等于「保存经验」写库链路在一段时间内零保护。

## 5. 45 项零断言：按补丁后模块分组

判定口径：`45` 项来自 `our-structure.md` §4。分组按**补丁后**的归属，方便直接排期。
`类型`：属性 = 颜色/尺寸/可见性/aria；行为 = 点击/拖拽/开合/写库；absence = 不该出现的元素。

| 模块 | 区域 | 节点 | 锚点 | 判定 | 类型 |
| --- | --- | --- | --- | --- | --- |
| m01 | L1 | 新建文件夹 / 刷新目录 | `connection-tree-toolbar.tsx:24-25` | 有实现·待补 | 行为（点击后树内出现新行 / 目录项数量变化） |
| m01 | L1 | 搜索提示条与进度 | `connection-search.tsx:285` | 有实现·待补 | 行为 + 属性（进行中可见、结束后消失） |
| m02 | L1 | 连接行方言标记 / 状态点 | `connection-tree-branch.tsx:112/116` | 有实现·待补 | 属性（图标与 live 态色） |
| m02 | L1 | 连接 hover 动作 / 溢出菜单项 | `connection-tree-branch.tsx:125` | 有实现·待补 | 属性 + 行为（菜单项集合固定） |
| m02 | L1 | 拖拽插入线 / 投放区 / 悬浮卡 | `connection-tree-list.tsx:216-223` | 有实现·待补 | 属性（拖拽中可见、放下后消失） |
| m02 | L1 | 文件夹选择弹层 | `connection-tree-list.tsx:293` | 有实现·待补 | 行为（选中后连接进目标文件夹） |
| m02 | L1 | 新建连接草稿行 | `connection-tree-draft.tsx:36` | 有实现·待补 | 属性（草稿态可见、取消后移除） |
| m02 | L1 | schema 节点 / 表视图分组 | `schema-tree-node.tsx:100/121` | 有实现·待补 | 属性（层级缩进与分组标题） |
| m02 | L1 | 树空态/加载/错误提示 | `schema-tree-node.tsx:141` | 有实现·待补 | 属性 + absence（加载中不得显示空态） |
| m02 | L6 | 连接弹窗全部字段 | `connection-form.tsx:79-97` | 有实现·待补 | 行为（必填校验、测试连接、密码留空复用） |
| m02 | L6 | 可见目录弹窗 | `visible-catalog-dialog.tsx:36` | 有实现·待补 | 行为（勾选后树里 schema 增减） |
| m03 | L2 | 分组分隔 `.db-cmd-sep` | `sql-cmdbar.tsx:53` | 只登记·不排期 | 纯装饰，无行为可断言 |
| m03 | L2 | 保留上次结果开关 | `sql-workspace-tab.tsx:670` | 有实现·待补 | 行为（开启后切页签结果仍在） |
| m03 | L3 | 结果摘要页 | `sql-workspace-tab.tsx:697` | 有实现·待补 | 属性 + 行为（切到摘要页显示统计） |
| m03 | L3 | 步骤 receipts / 重试此条 / 从此条继续 | `sql-workspace-tab.tsx:729` | 有实现·待补 | 行为（单条重试只重跑该条） |
| m04 | L2 | 选择器插入符 | `sql-toolbar-schema-table.tsx:63` | 只登记·不排期 | 纯视觉指示，无行为 |
| m05 | L2 | 语法高亮 token 配色 | `parts/theme/editor-theme.ts` | 有实现·待补 | 属性（注释/字符串/关键字各取 token） |
| m05 | L2 | 编辑器右键菜单 | `editor.tsx:253-260` | 有实现·待补 | 行为（右键出现、Esc 关闭） |
| m06 | L3 | 复制结果 / 导出 CSV/JSON / 更多导出 | `query-result-frame.tsx:85-93`、`results.tsx:44-49` | 有实现·待补 | 行为（导出下载、更多菜单收窄档才出现） |
| m07 | L3 | 列注释 | `data-grid.tsx:215` | 有实现·待补 | 属性（有注释才显示、无注释不留空） |
| m07 | L3 | 新增草稿行 | `data-grid.tsx:229` | 有实现·待补 | 行为（新增一行、取消后移除） |
| m07 | L3 | 网格空态重试 | `data-grid.tsx:272` | 有实现·待补 | 行为（点击后重新请求） |
| m07 | L6 | 网格复制菜单 | `grid-copy/menu.tsx:94` | 有实现·待补 | 行为（复制单元格/行到剪贴板） |
| m08 | L3 | 单元格详情搜索 | `cell-detail-viewer.tsx:171` | 有实现·待补 | 行为（命中高亮与计数） |
| m09 | L2 | 任务列表溢出菜单 | `workspace-tabs.tsx:51` | 有实现·待补 | 属性 + 行为（多页签才出现、可切换） |
| m09 | L3 | 结果恢复条 | `pane-gutter.tsx:32` | 有实现·待补 | 行为（点击展开结果并保留数据） |
| m09 | L6 | 对话框标题/主体/页脚 | `dialog-frame.tsx:16-19` | 有实现·待补 | 属性（标题层级、aria-label、页脚按钮序） |
| m09 | L6 | 右键菜单项集合 | `overlay/menu.tsx:21` | 有实现·待补 | 行为（定位不越界、Esc 关闭后焦点回原元素） |
| m09 | L6 | Tooltip / Toast | `tooltip.tsx:46` / `database-workspace.tsx:300` | 有实现·待补 | 行为 + 属性（超时消失、不遮挡点击） |
| m09 | L2 | 视图切换（compact） | `execution-workbench.tsx:99` | 有实现·待补 | 行为（<760 下编辑/结果互斥切换） |
| m09 | L2 | 编辑器-结果上下分隔条 | `execution-workbench.tsx:104` | 有实现·待补 | 行为（上下拖拽 1:1、双击复位） |
| m09 | L5 | 状态栏分隔符 | `source-workspace.tsx:124` | 只登记·不排期 | 纯装饰 |
| m10 | L1 | 字段/索引夹 / 叶子行 / 统计 | `table-tree-node.tsx:131/148/90` | 有实现·待补 | 属性（统计为未知时显示 —，不写 0） |
| m10 | L2 | 表结构浮层 | `table-structure-pane.tsx:72` | 有实现·待补 | 行为（打开/关闭、字段增删后树同步） |
| m10 | L4 | 详情页签条 / 折叠按钮 | `object-detail-pane.tsx:126-128` | 有实现·待补 | 行为（三段切换、收起后 40 轨保留） |
| m10 | L4 | 详情体 | `object-detail-pane.tsx:145` | 有实现·待补 | 属性（264 宽下不横向溢出） |
| m10 | L4 | 轨道分隔 | `object-detail-pane.tsx:99` | 只登记·不排期 | 纯装饰 |
| m10 | L4 | AI 段空态 | `object-detail-pane.tsx:150-152` | 有实现·待补 | 属性（文案与居中） |
| m10 | L4 | 对象页过滤 / 分页 | `object-workspace.tsx:393` | 有实现·待补 | 行为（过滤后行数下降、翻页保持选中） |
| m10 | L4 | 对象子页签 / 编辑提示 | `object-workspace.tsx:359/369` | 有实现·待补 | 属性 + 行为（只读态提示出现/消失） |
| m10 | L6 | 表结构维护弹窗 | `structure-form.tsx:39` | 有实现·待补 | 行为（破坏性操作需二次确认） |
| m10 | L4 | 对象页标题 / 工具条 / 搜索框 | `resource-list.tsx:12`、`resource-toolbar.tsx:6` | 有实现·待补 | 属性（标题层级、工具条不换行） |
| m12 | DS | Kafka 指标条 / 操作选择器 | `kafka/overview.tsx:333/341` | 有实现·待补 | 行为（选操作后命令模板写入编辑器） |
| m13 | DS | Redis 值编辑器 / 保存条 / 键卡片 | `redis/key-string.tsx:40/48`、`key-card.tsx:25` | 有实现·待补 | 行为（改值后保存条出现、保存后回读一致） |
| m13 | DS | Nacos 配置资源项 / 编辑器 | `nacos/workspace.tsx:288`、`config-editor.tsx:41` | 有实现·待补 | 行为（选中配置后编辑器加载） |
| m13 | DS | Oracle 属性文本 | `oracle-value-panel.tsx:196` | 有实现·待补 | 属性（长文本换行/截断） |

统计：**有实现·待补断言 41 项；只登记·不排期 4 项（全部是纯装饰）；「未开发、只登记」0 项**。Navicat 有、我方没有的结构不在这 45 里，见 `our-structure.md` 附 B，不进本轮排期。

## 6. m00 / m14 零节点：由谁、怎么验

不硬塞节点的前提是「验证责任有明确落点」，两个模块各自如下：

| 模块 | 为什么零节点 | 验什么 | 谁执行 | 怎么判 |
| --- | --- | --- | --- | --- |
| m00 基线边界重构与 CSS 拆分 | 只产出样式基线、构建脚本、verify runner，不承载任何界面 | ① 267 个分片与 `style.css` 行区间一致；② 每个 `db-*` class 都能落到某个分片或登记为共享；③ `style-css.ts` 构建产物与源一致 | m00 owner 跑 `npm run verify:m00`（`m00-baseline.mjs`）+ `scripts/style-ownership.mjs` | 分片数、未归属 class 数、freshness 三者全 0 才算绿；不查任何界面语义 |
| m14 全局主题与基础件 | 主题 token 与 button/empty-state/error 是共享件，节点长在别人的容器里 | ① token 快照（色/圆角/刻度 25·24/23/27/26）；② 基础件在 `.db-base-*` 自建夹具下的几何与对比度；③ 各模块复用基础件时不吃回旧刻度 | m14 owner 跑 `npm run verify:m14`（`m14-base.mjs`，20 条）；**消费方模块在自己的脚本里引用 m14 的选择器**，不重复实现判据 | m14 自己的 20 条 + 消费方 15 个模块的 m14 相关断言；违反「无设计依据不许改实现」即红 |

两条机制避免「零节点等于没人管」：

1. **m00 管边界**：任何新增 class 若不属于任何分片，m00 的 style-ownership 直接红，所以别的模块新增节点时一定会被 m00 拦一次。
2. **m14 管刻度**：控件尺寸、圆角、文字色的判据只在 m14 实现一次，其他模块引用而不重写；这样 m14 不持有节点，但每个持有节点的模块都在替它跑验证。

不建议为了「归属完整」给 m00/m14 挂业务节点：那会让 m14 变成第二个 m09，且分片 owner 与节点 owner 再次错位。

## 7. 复核方式

```powershell
# 1) 写集无重复、无失效路径
node -e "const fs=require('fs');const m=JSON.parse(fs.readFileSync('.trae/documents/ui-verification/stage-c/modules.json','utf8'));const L=m.modules||m;const seen=new Map();let bad=[];for(const x of L)for(const f of x.files||[]){if(seen.has(f))bad.push('DUP '+seen.get(f)+'/'+x.id+' '+f);seen.set(f,x.id);if(!fs.existsSync(f))bad.push('MISSING '+x.id+' '+f)}console.log(bad.length?bad.join('\n'):'OK')"

# 2) 按锚点文件反查归属（抽查本文任一行）
#    在 src/client 内 grep 选择器 → 取命中文件的 modules.json 归属 → 与 §1「目标」列对齐

# 3) 断言基线
npm run verify:m09   # 状态栏/分栏既有断言
npm run verify:all   # 串行 m00→m14，写 verify-report/summary.json
```

## 8. 执行顺序建议

1. 先修 §0.3 的两条失效路径（`m03-cmdbar.mjs`、`connection-search.ts`），否则后面全是假绿。
2. 按 §1.1 重切 `modules.json`：只加文件路径，不改断言；重切后先跑 `verify:all`，确认红绿与重切前一致。
3. 再补 §5 的 41 项断言，优先 m09（7 项）与 m10（9 项）——这两个模块补完写集后断言密度最低。
4. 最后处理 §3 的共享样式层登记与 §4 的查询页枚举补齐。
