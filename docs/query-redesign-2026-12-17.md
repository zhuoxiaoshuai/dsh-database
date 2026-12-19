# 查询列表与查询页改版（2026-12-17）

版式稿：`design/mockup-2026-12-17/`（`query-redesign.html/.css`、`shots/query-redesign-board.png`、`README-query-redesign.md`）。
用户裁决「按这个来吧」后落地：查询列表收成两行条目 + 可点开详情，查询页页头收成单行 + 详情弹层，工具条整理为左右两段。

## 方案

1. **查询列表（对象 › 查询）**
   - 头部收成统一外壳的一行（`ObjectListShell` 默认头部，与表 / 视图一致）：`查询 · 库 · 连接类型` 标题计数 + 三分类页签（表 / 视图 / 查询，带条数）+ 排序 + 搜索 +「未归属 n」（仅存在时）+「新建查询」主按钮 +「刷新」。≥760px 固定单行（标题区可压缩截断），<760px 自然折行；资源操作区沿用 `ResourceActions` 的窄档溢出规则。
   - 列表：`DbTable` 6 列改为 `ul.db-queries-list > li.db-queries-row`。行 1 标题 + 版本 chip + 非「普通」状态 chip；行 2 表名 + 最多 2 个标签 + `+n` + 更新时间。单击选中，双击 / Enter 打开查询，行尾 `⋯` 保留原菜单，右键菜单不变。
   - 详情：选中行后 ≥760px 在列表右侧展开 340px 详情栏；<760px 改为右侧抽屉 + 遮罩（`ResizeObserver` 给 `.db-queries-page` 挂 `.is-narrow`）。内容为标题 / 版本状态 / 简介 / 归属 / 涉及表 / 标签 / 更新时间 / SQL 预览（最多 8 行，右上复制）/ 底部「打开查询 · 插入 SQL · ⋯」。Esc / 关闭按钮 / 点遮罩关闭；筛选把选中行藏掉时自动收起。
   - 四态：加载骨架 3 行、空库、异常（原因 + 重试）、搜索无结果（带关键词 + 清除搜索）。
   - 头部改由 `ObjectListShell` 默认头部承载（2026-12-17 调整：原先自绘两行头部按用户要求并回一行，`ObjectListShell` 不再保留临时 `head` 属性）；表 / 视图页签沿用同一外壳。
2. **查询页页头**
   - 单行 `.db-knowledge-head`（42 高）：可编辑标题（隐藏量尺测宽 72–340、hover 细线、focus 强调框 + 2px 淡蓝环）+ 版本 chip + 保存态（未保存 = 琥珀点 + `--db-warn`；已保存 = 普通文字）+「相似 n」+「详情 ▾」+ `⋯` 菜单。
   - 原 `<details>` 简介 / 标签改为「详情」弹层（`useFloatingSurface`，宽 320，锚在按钮下方右对齐）：简介 textarea、标签 input（受控 `meta` / `setMeta`，仍随保存写入）、只读归属 / 版本 / 状态 / 远端版本，底部「查看相似 n · 复制 SQL」。点外 / Esc 关闭并归还焦点；切换绑定条目时自动关闭。
   - 窄档（≤520px）：标题允许压缩，隐藏「已保存」文案与动作按钮文字，按钮收成 28×28 图标（`aria-label` 不变）。
3. **工具条**
   - `.db-sql-toolbar` 拆成 `.db-sql-toolbar-main`（运行 + 竖线 + 图标动作）与 `.db-sql-toolbar-right`（库 / 表结构胶囊 + AI + 尾部自定义，`margin-left:auto`）；`sql-cmdbar.tsx` 去掉 `iconActions` 末尾多余分隔条。
4. **样式**：删除旧 `.db-knowledge-tab-*` 与 `@container db-queries` 规则；新增规则全部复用现有 `--db-*` 令牌（不新增 token），字号 ≥12（仅 `.db-queries-version` 沿用 9.5 豁免）。`scripts/style-gate-metrics.mjs` 的 `rowLikeControl` 加入 `.db-queries-row-main`。

## 改动文件

| 文件 | 内容 |
| --- | --- |
| `src/client/sql/query-list-view.ts`（新） | 纯逻辑：`queryStatusChip` / `queryTablesText` / `sqlPreviewLines`（8 行截断）/ `SQL_PREVIEW_MAX_LINES` |
| `test/query-list-view.test.mjs`（新） | 覆盖上述纯函数（3 项） |
| `src/client/sql/queries-page.tsx` | 重写列表与详情（保留原 props 与读写 / 归档 / 相似 / 插入 / 待审批逻辑） |
| `src/client/sql/sql-tab-knowledge-header.tsx` | 重写页头与详情弹层；新增可选 `scope` / `sql` props |
| `src/client/workspace/parts/layout/object-list-shell.tsx` | 本轮未改（原临时 `head` 属性已撤回，复用默认头部） |
| `src/client/sql-workspace-tab.tsx` | 给页头传 `scope` / `sql`；删除 `toolbarEnd` 里重复的「已保存到《…》」文案 |
| `src/client/sql-run-workspace.tsx` · `sql-cmdbar.tsx` | 工具条两段结构；去掉重复分隔条 |
| `src/client/style.css` · 生成的 `style-css.ts` / `theme.css` | 删除旧规则、追加新规则并 `style:build` |
| `scripts/style-gate-metrics.mjs` | `rowLikeControl` 加入 `.db-queries-row-main` |
| `scripts/sql-workspace-ui-acceptance.mjs` · `scripts/queries-tree-hierarchy-ui-acceptance.mjs` | 同步旧 DOM 选择器：`tbody tr` → `.db-queries-row`、`.db-knowledge-tab-meta summary` → `.db-knowledge-detail-toggle`、右键行 `.db-grid tbody tr` → `.db-queries-row`；工具条图标按钮高度断言 25 → 28 |

## 验证

- `npm run typecheck` 通过；`npm run style:build` 通过；`npm run style:build:check` 通过；`npm run build` 通过。
- 定向测试：本次涉及的模块与回归集 70/73 通过；通过项含 `test/query-list-view.test.mjs`（3/3）、`test/client-review-b56-b60.test.mjs`（9/9，含为 `scope` 里 `connectionTypeTag` 加的可选兜底）、`test/engineering-review-fixes.test.mjs`（7/7）、`test/db-table.test.mjs`、`test/tab-regressions.test.mjs`；余下 3 项为既有失败（见下）。
- 临时浏览器预览（Playwright + esbuild，核对后已清理）在 900 / 720 / 420 宽、亮 / 暗主题下截图与程序化量测：查询列表 900 宽头部单行（含三分类页签、排序、搜索、未归属、新建查询、刷新），720 / 420 宽自然折行且无横向溢出；列表选中（900 侧栏 / 720、420 抽屉）、查询页（720 已保存、720 未保存 + 弹层、420 未保存 / 弹层、720 暗色）均无横向溢出、无低于 12px 文本、控件高度 24–28；仅既有的 `.db-search-select-input`（胶囊内输入，66×22）不属于本次范围。

## 已知边界（不在本次改动内）

- 仓库工作区在本次改动前已有未提交改动；全量 `npm test` 仍存在与之相关的既有失败（如 `object-workspace.tsx` / `results.tsx` 文本断言、`.db-cell-detail-search` 规则缺失、`kafka/catalog-list` B-59），`npm run docs:check` 也因 README「本次更新」版本仍为 1.0.57 失败；均与本次 4 个文件无关。
- `scripts/style-gate-ui-acceptance.mjs` 依赖已不存在的 `./src/client/workspace-sources.tsx`，无法构建（既有问题）；本次用自建预览完成等效的溢出 / 控件高度 / 字号量测。
- `command-queries-page.tsx`（命令源查询列表）仍用旧表格结构，未复用新条目 / 详情布局（版式稿标为后续项）。