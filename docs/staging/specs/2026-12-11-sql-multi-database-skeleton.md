# SQL 多数据库接入架子

date: 2026-12-11
status: approved
milestone: M1

## 目标

在不引入非 SQL 族的前提下，把 SQL 方言的扩展点从“隐式约定”变成“可校验契约”：

- 同族新库只改声明式注册、descriptor 与测试行，公共流程不加具体数据库分支。
- 不支持的能力必须显式声明，UI 与 API 一致拒绝。
- 每个 Wave 必须有真实库证据；契约测试不能替代实连。

## 决策

- 范围：SQL 工作台优先；MongoDB/Elasticsearch 只预留，不实现；DuckDB 不接。
- 注册：允许改类型联合、注册数组、descriptor、测试行；禁止在公共查询/AI/历史/工作台流程加数据库 ID 分支。
- 标识符：新增 `identifierCase`、引号风格（含 `[]`）、`comparisonKey`；不重建多级 namespace。
- 结构维护：按操作声明 `renderer | 'rebuild' | false`，不是单一布尔。
- 连接：`network | file | uri`；SQLite 必须先有路径白名单、默认只读、文件选择器。
- 版本：feature profile，不做全量版本矩阵。

## P0-1 契约

contract:
- `provider.driver.sql` 必须存在，且 `sql.id === provider.id`。
- 所有 SQL provider 必须具备：`quote`、`bindPlaceholder`、`limitClause`、`filterBind`。
- `capabilities.dataMaintenance !== false` 时还必须具备：`equality`、`bindValue`、`writableObjectStatement`。
- `capabilities.structureMaintenance !== false` 时还必须具备：`maxIdentifierBytes`、`escapeLiteral`、`columnTypePattern`、`identityClause`、`inlineColumnComment`、`supportsColumnComment`、`createTableSuffix`、`renameTable`、`commentTable`、`columnDefinition`、`indexName`、`dropIndex`、`dropConstraint`、`analyzeTable`。
- 可选 hook 出现时必须是正确类型：`columnCapabilities`、`projectColumn`、`validateColumnType`、`supportsLobWrite`。
- `getSqlRules(id)` 必须覆盖每个已注册 SQL provider，且 `quote` 行为与 provider 的 `sql.quote` 一致。

invariant:
- 缺 hook 时 `createDataSourceRegistry()` 直接抛错，不等到第一次改单元格/排序/翻页。
- `structureMaintenance: false` 的 provider 不被迫实现 DDL hook。
- 现有错误优先级不变：maintenance 方法缺失仍先报“维护能力不完整”。

failure:
- 缺 `driver.sql` → `SQL 驱动能力不完整：<id>`。
- `sql.id` 不一致 → `SQL 驱动标识不一致：<id>`。
- 能力声明的 hook 缺失或类型错误 → `SQL 驱动能力不完整：<id>`。

test:
- `test/sql-provider-contract.test.mjs` 表驱动校验所有已注册 provider。
- 负向用例：删 `equality`、删 `driver.sql`、改 `sql.id`、structureMaintenance 打开但删 `renameTable`。
- 正向用例：oceanbase-oracle 在 `structureMaintenance: false` 下不要求 DDL hook。
- `getSqlRules` 覆盖与 quote 一致性。

## 不在范围

- Mongo/ES 实现、DuckDB、通用 AST、统一类型系统、多级 namespace。
- SQLite/PostgreSQL 的具体 provider 实现（后续 Wave）。
- UI 与真实库验收（后续 Wave）。

## Working notes

- 现有 `sql-rules.mjs` 是另一个硬编码注册点，P0-1 先加覆盖测试，避免“provider 注册了但纯规则没注册”。
- 现有 `provider-registry.mjs` 的维护方法校验必须先于 SQL hook 校验执行，保持既有测试错误文案不变。
- 2026-12-11：P0-1 已落地。`provider-registry.mjs` 增加 SQL hook 校验；`test/sql-provider-contract.test.mjs` 覆盖正向、负向与 `sql-rules` 一致性。验证：43 项相关测试、`npm run typecheck`、`npm run docs:check`、`npm run build` 通过；未提交 git。
- 2026-12-11 复盘：P0-1 只是“SQL 注册契约单点”，不代表架子完成。11 维评分卡、优化 backlog 与下一批计划见 `.trae/specs/review-sql-source-skeleton/spec.md` 与 `docs/staging/plans/2026-12-11-identifier-case.md`。
- 复盘红色阻断：连接端点（SQLite 文件路径）、标识符大小写（`dialect !== 'mysql'`）、DDL 硬语法（`MODIFY`/`COMMENT ON COLUMN`）、真实库验证债（矩阵 FAIL/NOT_RUN）。
- 下一批选定 P0-3（标识符大小写）：先写失败测试，再替换二元推断；P0-2 紧随其后。
- 2026-12-11：P0-3 已落地。客户端与 host provider 均声明 `identifierCase`；`foldIdentifier` 支持 `upper/lower/preserve` 与 `"`/反引号/`[]`；`maintenance-capability` 已删除大小写二元推断。验证：37 项定向测试 + 29 项 Worker 契约、`npm run typecheck`、`npm run docs:check`、`npm run build` 通过；未提交 git。下一步 P0-2。
- 2026-12-11：P0-2 路径安全内核已落地（`src/host/file-target.mjs` + `test/file-target-policy.test.mjs`）。覆盖真实路径、Windows 大小写、扩展名、目录白名单、符号链接/junction 逃逸与指纹。边界：SQLite provider 与文件表单尚未接线，P0-2 未完整可用。
- 2026-12-11：SQLite Wave 启动，计划见 `docs/staging/plans/2026-12-11-sqlite-readonly.md`。
  - 进程隔离取消内核已落地：`runtime.terminateOnCancel` 声明 + `ConnectionEntry.terminateOnCancel` + gateway 的 cancel/timeout 共用 `shouldTerminateCarrier`；声明方言取消时终止载体并摘除连接，其他方言保持协作取消。测试 `test/carrier-termination.test.mjs` 3/3。
  - SQLite 驱动与策略内核已落地：`src/host/data-sources/sqlite/driver.mjs`（连接、探针、表/列/索引目录、SELECT 截断、白名单拒绝）与 `sqlite/policy.mjs`（读放行；DML 归 write 并带目标表；DDL/ATTACH/VACUUM/写 PRAGMA 归 write；多语句拒绝；EXPLAIN 只解释查询）。测试 7/7 + 5/5。
  - 共享层注册已整批完成：`SqlDataSourceId`/client registry/`filePath` 校验与指纹、host 七件套（复用 `connection-worker.mjs` + `transport: 'process'` + `terminateOnCancel`）、`modules.ts`/`sql-registry`/`sql-rules`/`ai-modules`/`sql-catalog-operation`/模板规范化与客户端表单（文件路径 + 只读开关，无主机/端口/密码）。`test/sqlite-provider.test.mjs` 5/5；能力矩阵已包含 sqlite；`npm run typecheck`、`docs:check`、`build` 通过。
  - 2026-12-11：SQLite 写入已落地（S4）。文件模式由连接级只读锁决定（新建连接默认只读，取消勾选后可写）；`executeWrite` 返回 changes、`executeManual` 用 `columns()` 区分结果集与写入、DDL 不冒领上次 DML 的 changes；`commit/rollback` 映射为 SQLite 事务控制（空事务静默）；写入目标经 `sqlite_master` 校验，视图/缺失对象拒绝；`sql.splitScript` 让多语句脚本按 SQLite 规则切分（触发器体整条保留）。人工通道支持 DML/DDL/`RETURNING`，AI 通道经 `canAiWrite` 与环境分级。网格改数与结构维护仍关闭。测试 `test/sqlite-write.test.mjs` 6/6、`test/sqlite-policy.test.mjs` 8/8、`test:sqlite` 27/27、全量 2420/2420；`npm run typecheck`、`docs:check`、`build`、`check:type-only-deps` 通过。
