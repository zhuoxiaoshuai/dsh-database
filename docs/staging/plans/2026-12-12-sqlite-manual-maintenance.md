# SQLite 开放人工结构维护与记录维护

spec: docs/staging/specs/2026-12-11-sql-multi-database-skeleton.md

> 范围：只开放人工通道（页面结构表单、网格改数、维护审批链路）。AI 通道不变：仍受环境分级与 `canAiWrite` 约束，SQL 页写入照旧；SQLite 连接仍不能由 AI 创建。

## 决策

- `dataMaintenance`、`structureMaintenance` 打开。SQLite 是本地单文件库，典型用途是 demo 与小工具，人工建表/删表/改行是核心诉求。
- 结构维护支持：建表、重命名表、增字段、删字段、增索引、删索引、清空表（`DELETE FROM`）、`ANALYZE`、删表。
- 明确不支持并给出可读拒绝（UI 同时隐藏入口）：改字段类型/可空性（需要重建表）、增删约束（SQLite 无 `ALTER TABLE ADD CONSTRAINT`）、表/字段注释（SQLite 无注释语法）。
- 记录维护走公共 `dml-plan`：按主键定位，无主键时回退整行旧值比较；`BEGIN IMMEDIATE` + 单行变更 + 影响行数必须为 1，失败回滚。
- DDL 逐步自动提交、不包事务：`runDdlSteps` 没有统一的提交钩子，包事务会在会话关闭时整体回滚，造成「报成功实际没生效」。每步仍按字典回读校验。
- 删除表不预检视图/外键依赖，交给 SQLite 自身约束与结果回读；有依赖时会在该步失败并停止后续步骤。

## 改动

- `src/host/data-sources/sqlite/driver.mjs`：补齐 `equality`、`bindValue` 与结构维护 hook（`columnTypePattern`、`renameTable`、`dropIndex`、`truncateTable`、`analyzeTable` 等），导出事务开始/提交/回滚。
- `src/host/data-sources/sqlite/maintenance.mjs`：实现 `inspect`、`privileges`、`prepareDml`、`executeDml`、`commit`、`rollback`、`dependencies`、`sqlMode`、`prepareDdl`、`readDdl`、`executeDdl`、`peekDdl`、`isUncertainDdlError`。
- `src/host/data-sources/sqlite/index.mjs`：能力开关置为 true。
- `src/shared/data-sources/sqlite.ts`、`types.ts`：`supportsStructureMaintenance: true`，新增可选 `supportsTableComment`／`supportsConstraints`／`supportsAlterColumn`。
- `src/client/structure-form.tsx`：按上述能力过滤结构操作下拉项。
- `src/host/ddl-plan.mjs`：`truncateTable` 支持方言 hook，缺省仍用 `TRUNCATE TABLE`。
- 测试：新增 `test/sqlite-maintenance.test.mjs`；更新 `test/sqlite-provider.test.mjs` 的「维护关闭」断言。
- `docs/能力矩阵.md` 由脚本重新生成。

## 验收

- `npm run typecheck && npm run style:build && npm run test:connection-form`
- `npm run test:sqlite`
- 手工：SIT 连接打开维护模式 → 新建表 → 改一行 → 加索引 → 清空 → 删表。

## 结果

- 2026-12-12：能力开关打开，`sql` hook 与维护函数补齐；`ddl-plan` 增加 `truncateTable`／`addConstraint`／`indexOnTable` 定向 hook（SQLite 的 CREATE INDEX 不能带 schema 限定表名，ANALYZE 与 DROP INDEX 保持 schema 限定）。
- 测试：`test:sqlite` 34/34（新增维护用例 6 项）；全量 `npm test` 2567/2567；typecheck、style:build、`test:connection-form` PASS。
- `docs:check` 仍因 README「本次更新」写 1.0.8、package.json 是 1.0.26 而失败，属既有问题，本轮未改。
- 待人工确认：真实 Desktop 里 SIT 连接走一遍新建表 → 改行 → 加索引 → 清空 → 删表（含破坏性操作的目标名确认）。

