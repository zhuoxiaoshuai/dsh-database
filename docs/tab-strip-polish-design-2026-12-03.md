# 页签条打磨设计（2026-12-03）

> 性质：方案稿，只写设计与落点，不改代码。
> 前置：`docs/unified-tab-model-design-2026-12-03.md`（一条条 + 对象/AI 常驻已落地）。

## 1. 四项需求与现状

| # | 需求 | 现状 | 结论 |
| --- | --- | --- | --- |
| D1 | 「对象」「AI」页签太宽，按文字宽度 | `.db-query-tab{min-width:100px}`（`styles/m06-01.css:6`）把两字页签撑到 100px | 改 CSS，`min-width:0` |
| D2 | 「新建任务」只留 ＋ | 触发器里硬编码 `<span class="db-task-new-text">新建任务</span>`（`workspace-tabs.tsx:36`），仅 ≤1024 隐藏 | 删文字，统一图标按钮 |
| D3 | 连接右键支持「新建查询」 | 右键菜单只有 刷新/连接/显示项/编辑/移动/复制命令/断开/删除（`connection-tree-branch.tsx:161-174`） | 加一项，按方言命名 |
| D4 | 所有连接的查询统一，点连接不乱切 | 外层条只列当前浏览连接的页签；点连接按 `followConnection` 切 active，条上页签集合整个换掉 | 三个候选，见 §4 |

## 2. D1 页签宽度按文字

| 文件 | 改动 |
| --- | --- |
| `styles/m06-01.css:6` | `.db-query-tab{min-width:0}`，其余（`padding:0 6px`、`flex-shrink:0`）不变 |
| `styles/m06-01.css:9` | 页签内按钮 `padding:0 8px` 保留；`flex:1` 会让内容撑满，改为 `flex:0 1 auto` |

效果：`对象` ≈ 48px、`AI` ≈ 40px（12px 字 + 左右各 8px + 关闭位），`查询 1 · mysql-a` 仍受 `.db-task-label` 的 `max-width:180px` 与 `text-overflow:ellipsis` 约束，不会无限变宽。
命中区仍 ≥ 32px（宽 40、高 26），符合 `.db-icon-button`（20×20 + `::before` 扩 2px）的既有可点标准。

## 3. D2 / D3

### D2 「＋」图标按钮

| 落点 | 改动 |
| --- | --- |
| `workspace-tabs.tsx:35-36` | 触发器只剩 `<Plus size={15}/>`；`ActionMenu label="新建任务"` 保留（aria-label 与 tooltip 不丢） |
| `styles/m09-16.css:18,21` | 删 `.db-task-new-text` 两条规则 |
| `styles/m06-01.css` 相关 | 按钮固定 `26×26`、`justify-content:center`，与右侧「任务列表」按钮同宽 |

验收脚本靠 `button[aria-label="新建任务"]` 定位（`m09-frame.mjs:480`、`oceanbase-ui-acceptance.mjs:79` 等），删的是可见文字，不影响。

### D3 连接右键「新建查询」

| 落点 | 改动 |
| --- | --- |
| `connection-tree-branch.tsx` | 新增 `onNewQuery?(): void`，菜单在「刷新」之后、分隔线之前插入一项 |
| `workbench-shell.tsx` | 传 `onNewQuery`：先 `pickConnection(id)` 让主区跟到该连接，再 `openQueryFor(id)` |
| `workbench-shell.tsx` | `openQuery` 泛化为 `openQueryFor(connectionId, schema?)`：用目标连接的 `workbench.schema`，页签 `target` 写目标连接 |

菜单文案按方言（与「新建任务」菜单保持一致，避免两处叫法不同）：

| 方言 | 文案 | 可用条件 |
| --- | --- | --- |
| SQL / Kafka | 新建查询 | 已连接；SQL 还要求有 schema |
| Redis | 新建命令台 | 已连接 |
| Nacos | 不显示（配置由「配置管理」进对象页签） | — |

## 4. D4 查询统一：三个候选

### 方案 A：一个「查询」页签，内部多文档

条上恒定 4 个页签：`＋ 对象 AI 查询`。查询页签内部再放一条文档标签行（按连接分组，可滚动、可关闭、带脏点），点连接时只滚动定位，不换 active。

- 优点：字面满足「所有查询在一个页签上」，条永远稳定。
- 代价：持久化模型要从 `tabs[]` 改成 `tabs[{documents:[]}]`（`shared/workbench-tabs.ts` 的 `PersistedWorkbenchTab` 与 `sanitizeWorkbenchTabs` 都要动，且要写 v3→v4 迁移）；`SqlWorkspaceTab` 要支持面板化；关闭确认、脏态、拖拽、快捷键全部重做。
- 风险：这是 2–3 个模块的重构，不是一次打磨。

### 方案 B：条上常驻全部查询（跨连接混排），点连接不切 active

条上显示所有连接的查询页签 + 一个对象 + 一个 AI；点连接只切换「当前浏览连接」（对象内容、左树高亮、状态行连接名），active 不动。

- 优点：改动最小（去掉 `ownedStrip` 的 owner 过滤 + `pickConnection` 不再 `followConnection`）。
- 代价：回到「点了没反应」的观感——active 停在 A 的查询时，点 B 主区仍是 A。与上一轮 R3 的修复直接冲突。

### 方案 C（推荐）：查询常驻跨连接，对象/AI 跟随浏览连接

- 条上：`＋ 对象 AI 查询 1·a 查询 1·b …`（查询全部常驻，跨连接可点）。
- 对象/AI 的内容始终跟随「当前浏览连接」；点连接时：
  - active 是**对象或 AI** → 保持，内容整体换成新连接（无跳变）；
  - active 是**某个查询** → 查询不动（不打断），只更新左树高亮与对象内容；
  - active 是**别的连接的详情/配置页签** → 维持现状（该页签就在条上）。
- 结果：条稳定、点连接不乱切，同时对象页签能立刻反映当前连接——把上一轮 R3 的诉求和这一轮的「不乱切」同时满足。
- 代价：`ownedStrip` 对查询页签不再按 owner 过滤（对象/AI/详情/配置仍按 owner）；`pickConnection` 只在 active 属于「跟随型页签」时保留，不再无条件 `followConnection`。

| | A | B | C |
| --- | --- | --- | --- |
| 条上查询数 | 1 | N（全连接） | N（全连接） |
| 点连接不乱切 | 是 | 是 | 是 |
| 点连接能看到对象内容 | 是（对象页签独立） | 否 | 是（对象/AI 自动跟随） |
| 改动量 | 大（持久化 + 面板化） | 小 | 小 |
| 持久化迁移 | 需要 | 不需要 | 不需要 |

## 5. 验收

- D1/D2：`m09` 的页签条几何断言（`V1/V2/V9`）复跑；补一条「对象页签宽 ≤ 60px」。
- D3：新增 e2e —— 右键连接行 → 菜单含「新建查询」→ 点击后条上多一个该连接的查询页签且激活。
- D4：四类连接来回点选，断言「条上页签集合不变」「active 不乱跳」「对象内容随连接变」。

## 6. 实施结果（2026-12-03，D4 定为方案 B）

用户裁决：点连接做「后台切换」——只换当前浏览连接（对象内容 / 左树 / 状态行 / 动作目标），**前台页签不动**。

| 项 | 落点 | 实测 |
| --- | --- | --- |
| D1 页签按文字宽 | `styles/m06-01.css`：`min-width:100px → 0`，按钮 `flex:1 → 0 1 auto` | 对象 53px、AI 40px |
| D2 新建只留 ＋ | `workspace-tabs.tsx` 删文字 span；`styles/m09-16.css` 固定 26×26 居中 | 按钮 text 为空、26px、`aria-label="新建任务"` 保留 |
| D3 右键新建查询 | `connection-tree-branch.tsx` 加 `onNewQuery`/`newQueryLabel`；`workbench-shell.tsx` 加 `openQueryFor(id)` 并按方言命名（Redis＝新建命令台，Nacos 不显示） | 右键菜单出现「新建查询」，点击后新页签出现并激活 |
| D4 查询跨连接常驻 | `ownedStrip` 对 `kind==='sql'` 不再按 owner 过滤；`pickConnection` 去掉 `followConnection`；`WorkspaceFrame` 的 active 校正对 sql 页签放行 | 条上同时列 3 个连接的查询；点连接 active 不变 |

连带清理：`lastActiveByConnection` / `followConnection` 删除（模型不再需要）。
`styles` 切片改动后已 `npm run style:build`，`style:build:check` 通过；`m09` 复跑 `failed=0`
（F3 页签数 5→7、F13 计数 3→5 随模型更新）。

