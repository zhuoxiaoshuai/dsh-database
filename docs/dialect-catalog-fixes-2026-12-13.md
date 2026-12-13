# 2026-12-13 目录读取与页签归属修复

## 1. PostgreSQL 字段/索引页报 `operator does not exist: smallint = smallint[]`

- 位置：`src/host/data-sources/postgresql/catalog-statement.mjs` 的 `COLUMNS_SQL`。
- 根因：主键判定写成 `COALESCE(a.attnum = ANY((SELECT p.conkey …)), false)`。子查询每行返回一个 `smallint[]`，`ANY(子查询)` 变逐行比较，PG 报 `smallint = smallint[]`。PG 的对象页 `kind:'table'` 会连跑 columns→indexes→constraints，columns 一挂整页都挂，所以「字段」「索引」两处同时红。
- 修复：改为 `EXISTS (SELECT 1 FROM pg_catalog.pg_constraint p WHERE p.conrelid = c.oid AND p.contype = 'p' AND a.attnum = ANY(p.conkey))`。语义等价（`conkey` 本身是数组，`ANY(数组)` 才是成员判断）。
- 回归：`test/postgres-sql-hooks.test.mjs` 增加「不得出现 `ANY((SELECT`、必须有 `a.attnum = ANY(p.conkey)`」。

## 2. SQL Server 字段/索引同样失效（同类根因：目录 SQL 重写留下的语法问题）

- 位置：`src/host/data-sources/sqlserver/catalog-statement.mjs` 的 `COLUMNS_SQL`。
- 根因：`AS identity` 用裸别名，`IDENTITY` 是 T-SQL 保留字，整条语句报 `Incorrect syntax near the keyword 'identity'`，SQL Server 的字段页与索引页一起失败。
- 修复：别名改为 `AS [identity]`（列名仍是 `identity`，行映射不用改）。
- 回归：`test/sqlserver-catalog.test.mjs` 断言 `columns/table/browse` 三种 kind 不得出现裸 `AS identity`。

## 3. 各类数据库逐一实连检查（插件真实链路 ConnectionService → worker）

脚本：`artifacts/diagnostics/catalog-dialect-probe.mjs`，结果：`artifacts/diagnostics/catalog-dialect-probe.json`。覆盖 `kind=table / indexes / columns / table+detailScope:indexes / table+detailScope:keys`：

| 方言 | 结果 |
| --- | --- |
| PostgreSQL 17 | PASS（字段 2、索引 1、主键 id） |
| MySQL 8.4 | PASS |
| MariaDB 11 | PASS |
| Oracle 23 Free | PASS |
| SQL Server 2022 | PASS（修复前 columns 直接语法错误） |
| SQLite | 单元测试 PASS（PRAGMA 路径，`test/sqlite-provider|driver`） |
| OceanBase | 未跑（容器当前未运行） |

同族写法排查：全仓仅 PG 一处 `ANY((SELECT …))`；MySQL 走 `SHOW FULL COLUMNS/INDEX`，Oracle 是标量集合 `IN (SELECT …)`，SQLite 走 PRAGMA，未发现同类数组/集合比较错误。

## 4. 树内错误提示不跟缩进

- 现象：字段/索引读取失败时，`TreeRetryHint` 文字贴在树左缘，节点在深处。
- 根因：缩进阶梯只给了 `.db-tree-row/.db-tree-leaf`（`style.css` 的 `8 + depth×step`），`.db-tree-hint` 只有固定 `26px`。
- 修复：把 `.db-tree-hint` 并入同一组阶梯选择器，提示行与同级行同缩进。

## 5. 不同连接的同名表串页签

- 根因：对象/详情页签的 id 已带 `connection.id`，但正文渲染用的是「当前浏览连接」——`workspace-bindings.tsx` 的对象页、Kafka `extraTabs.content`、Nacos `content` 都直接传工作区连接。切到另一个连接后，同名表的页签会显示另一连接的数据，看起来像同一个页签。
- 修复：正文按页签的 `ownerConnectionId` 解析连接与 bridge（`connections` + `hostFor`），SQL 侧另加 `objectWorkspaceMemoryKey(connectionId, schema, table)`，不再共用 (schema, table) 记忆；对象页签悬停标题带连接名。
- 回归：`test/tab-regressions.test.mjs` 新增「两个连接存在同名表时，各页签按自己连接渲染」。

## 验证

- `npm run typecheck` 通过；`npm run style:build` + `style:build:check` 一致；`npm run build` 通过。
- 全量单测：2860 项中 10 项失败，均在另一条并行改动线（`cell-detail-viewer`/`maintenance-ui`/`query-detail-layout` 的查找浮层重构）与需要 docker `fixture` 主机名的 Redis worker 契约测试里，与本轮改动无关。
- 打包安装：暂缓。打包会带上另一条改动线（`ai-tools-v2*`、`workset-*`）当前正在写的代码，等工作树静止后再执行 `npm run build && npm pack && npm run install:desktop`。
