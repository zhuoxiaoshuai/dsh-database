# 数据源目录运行时归并与优化辐射（2026-12-21）

> 对应计划：会话计划 `数据源优化辐射与公共组件归并计划`（2026-12-21）
> 状态：已实施（真实库验收未执行）
> 范围：SQL 数据源目录运行时、表统计错误契约、元数据预算、连接级缓存与低风险方言一致性项
> 基线：分支 `cleanup/d0-redundancy`，HEAD `b74c3a1`，Node v22.23.2（本机）；工作树存在并行未提交改动，本轮只修改计划内文件

## 一、基线与验证

| 项目 | 结果 |
| --- | --- |
| 聚焦基线（改动前） | PASS：100/100（`tidb-transient`、`sqlserver`、`csv` 三个测试文件） |
| 聚焦回归（改动后） | PASS：275/275（`catalog-runtime`、`tidb-transient`、`sqlserver`、`mysql-policy`、`csv`、`result-file`、`oceanbase-rules`、`sqlite-write`） |
| 类型检查 | PASS：`npm run typecheck` |
| 构建 | PASS：`npm run build`、`npm run style:build` |
| 包闭包 | PASS：`npm run test:package-closure`（8/8 + `package-closure` 校验通过） |
| 结构守卫 | PASS：`structure-gates`、`test-organization`、`package-runtime-closure` 共 36/36 |
| 快速测试集 | PASS：`npm run test:fast` 1995/1995 |
| 集成测试集 | PASS：`test/integration/**/*.test.mjs` 1485/1485 |
| 能力矩阵 | PASS：`gen-capability-matrix.mjs --check` |
| 文档真值 | FAIL：`docs:check` 指出 README / README.zh 的「本次更新」为 1.0.101，`package.json` 为 1.0.103；三份文件均为本轮之前已有的未提交改动，本次未触碰 |
| 模块浏览器验收 | NOT_RUN：`npm run verify:all` 启动后长时间无输出（等待约 10 分钟），已中止本轮等待；本轮未改动 CSS/浏览器交互布局 |
| 真实数据库验收 | `NOT_RUN`（未提供 MySQL / PostgreSQL / SQL Server / Oracle / OceanBase 实例） |

## 二、实施记录

### Phase 1：表统计错误契约与能力登记

- 新增公共错误分类 `src/host/data-sources/catalog-runtime.mjs`（错误分类部分，Phase 2 继续补齐预算与缓存工具）。
- 修复 MySQL `statusCapability` / `tableStats` / `fillMissingFields`：取消、网络、认证、配置错误上抛；权限错误返回 unavailable 且不降级到字典；瞬时超时只影响当前批次，不永久关闭 SHOW 路径；仅确定性字典错误触发熔断。
- 修复 SQL Server `tableStats`：只对权限、DMV 不可用、语句超时降级，网络/认证/取消错误上抛。
- OceanBase MySQL 加入 `TABLE_STATS_DIALECTS`（复用 MySQL `catalog.tableStats`）。
- 改写既有测试说明（old → new，不减少覆盖）：
  - `tidb-transient.test.mjs`：SHOW 超时「永久熔断」→「只影响当前批次、下一批重试」；字典超时「永久熔断」→「确定性字典错误才熔断，超时下次可重试」；权限错误「上抛」→「返回 unavailable 且不降级字典」。
  - `mysql/policy.test.mjs`：补充 `oceanbase-mysql` 能力断言。
  - 新增字典超时重试、连接丢失、`fillMissingFields` 连接丢失与 SQL Server 表统计错误契约用例。

### Phase 2：公共目录运行时与方言接入

- 新增 `src/host/data-sources/catalog-runtime.mjs`：
  - `catalogErrorKind`：取消 → 方言语句超时 → 方言 fatal → `connectionFailure` 的取消/网络/认证/配置 fatal → 权限 → unavailable。
  - `createMetadataBudget`：读取 `sourceContext` 的 `deadline` / `optionalDeadline`，无上下文回退 `METADATA_BUDGET_MS` / `OPTIONAL_METADATA_BUDGET_MS`，预算耗尽统一抛 `code:'METADATA_BUDGET'`。
  - `createConnectionMemo`：`WeakMap<connection, Map<key, {value, storedAt}>>`，TTL、条数上限、显式 `refresh` 立即失效；`now` 使用 `() => Date.now()` 以兼容 mock timers。
- MySQL：移除手写 `WeakMap` / deadline；`tableLists`、`capabilityCache` 改用 `createConnectionMemo`；读取接入 `createMetadataBudget`，可选详情使用软预算；新增 TTL 到期与 `refresh` 立即探测测试。
- Oracle：接入 `createMetadataBudget`；`sharedMetadata` 使用 `createConnectionMemo({ ttlMs: 60_000, maxEntries: 100 })`，保留 `structuredClone` 与 `refresh` 语义；`virtualColumnSupport` 使用连接级 memo。
- OceanBase Oracle：接入预算 helper（保留主预算超时映射为 `METADATA_BUDGET`）；新增 `probeCache` 缓存生成列探测，按 `generated:schema\0table` 区分，预算耗尽不缓存，`refresh` 绕过；补缓存/刷新/连接隔离测试。
- PostgreSQL：接入 `createMetadataBudget`，`query` 通过 `query_timeout` 下发预算；可选详情在权限、不可用或软预算耗尽时返回 `unavailable`，取消/网络/认证/配置仍上抛；新增 `isPgStatementTimeout`（SQLSTATE 57014 + statement timeout / `Query read timeout`）；`tableStats` 完成权限/超时降级与 fatal 传播，但 `TABLE_STATS_DIALECTS` 未开放，真实库 `NOT_RUN`。
- SQL Server：`query` 按预算与可选标记设置 `request.timeout`；`read` 共用一次预算；可选详情降级逻辑同上；`tableStats` 走预算；`TABLE_STATS_DIALECTS` 保持未开放。
- 会话恢复：`result-file.test.mjs` 新增 `METADATA_BUDGET` 后目录会话仍 ready、下次复用同一连接的回归用例。
- 新增 `test/unit/host/dialects/catalog-runtime.test.mjs`：预算注入时钟/过期/常量回退/错误分类/memo TTL+refresh+淘汰+连接隔离，以及 PG / SQL Server 详情降级、fatal 传播、超时透传断言。
- 复核补齐：
  - MySQL 可选详情（`keys`/`indexes`/`definition`/`storage`）的查询改走可选软预算 `budget.timeout(cap, true)`，预算耗尽返回该项 `unavailable` 而不上抛；`capability` / `statusCapability` 在目录读取路径同样按剩余预算下发驱动超时（表统计后台动作仍使用自身固定短超时）。补单测断言可选详情超时不超过 10 秒、预算耗尽降级。
  - SQLite 目录读取与表统计接入 `checkCatalogAbort` 和 `createMetadataBudget().check()`，取消/过期预算在访问驱动前拦截；补取消回归用例。
  - Oracle `virtualColumnSupport` 探测缓存支持 `input.refresh` 失效重探。
  - PostgreSQL 表统计查询按元数据预算下发 `query_timeout`，预算耗尽按表统计错误契约降级为 unavailable。
  - `TABLE_STATS_DIALECTS` 契约测试改为遍历白名单确认每个方言都导出 `tableStats`。

### Phase 3：PostgreSQL 流式读取依赖核验门

- 未修改 `package.json` / 锁文件，未引入 `pg-cursor`。
- 只读核验 `npm view pg-cursor@2.22.1`：MIT、无 dependencies、peer `pg:^8`（当前 `pg@8.23.1` 满足）、无 engines、仅 `test` 脚本、无 gypfile/binary、5 个文件解包 10,322 B、最近发布 2026-09-30。
- 核验记录：`docs/staging/plans/2026-12-21-pg-cursor-dependency-review.md`；`docs/datasource/postgresql.md` 已知限制引用该记录。真实 PG 验收 `NOT_RUN`。

### Phase 4：低风险一致性项

- SQLite `detailScope`：`definition` 查询 `sqlite_master.sql` 返回实际 DDL 或 unavailable；`storage` 明确 unavailable（SQLite 无按表存储统计）；`indexes` 返回真实索引；`keys` 返回 columns/indexes/constraints(omitted)/primaryKeys；未指定 `detailScope` 保持原整表详情结构。`sqlite-write.test.mjs` 新增 detailScope 与取消预算用例，全部通过。
- `scripts/gen-capability-matrix.mjs` 增加「表统计」列并已重新生成 `docs/能力矩阵.md`，`--check` 通过。
- 数据源文档对齐：`postgresql.md`、`sqlserver.md`、`oceanbase-mysql.md`、`oceanbase-oracle.md` 补充目录预算、可选详情降级、表统计能力与真实库 `NOT_RUN` 说明。
- schema 切换缓存：**本轮跳过并记录原因**。审计发现 `executeManualSql` 使用 `driver.openQuery` 独立连接并在 finally 销毁，`prepareManual` 可在会话内 `SET SCHEMA`/`SET search_path` 后执行任意 SQL；read/write 连接池由 `prepareReadonly` / `prepareWrite` 设置 schema。由于无法证明手工 SQL/会话切换不会导致原始表列表缓存跨 schema 失配，且新引入缓存收益有限、失配代价为展示错误对象，本轮不实施；后续如需要，必须先有方言层 schema 变更失效回执或将会话级 schema 纳入缓存 key。

### Phase 5：A-1 Host 列表缓存分层评估

- 形成评估文档 `docs/staging/plans/2026-12-21-host-list-cache-layering.md`：比较 Host 原始列表缓存、方言级 `createConnectionMemo`、仅优化 Host key 三方案，推荐优先方案 B（方言级缓存接入公共 memo），暂缓 Host 原始列表缓存，不采用忽略分页/搜索字段的方案 C。

## 三、文档与覆盖台账

- `docs/test-coverage-map.md`：新增 `src/host/data-sources/catalog-runtime.mjs` → `unit/host/dialects/catalog-runtime.test.mjs`（covered）。
- `docs/能力矩阵.md`：由 `npm run docs:matrix` 重新生成，`--check` 通过。
- `docs/datasource/postgresql.md`、`sqlserver.md`、`oceanbase-mysql.md`、`oceanbase-oracle.md`：已对齐；`docs/connection-runtime.md` 补充 `catalog-runtime.mjs` 的职责边界与连接级缓存说明。
- `docs/staging/plans/2026-12-21-pg-cursor-dependency-review.md`、`docs/staging/plans/2026-12-21-host-list-cache-layering.md`：已落盘。
- `docs/staging/plans/2026-12-21-runtime-consolidation.md`：本文件。

## 四、未验证与后续门禁

- MySQL / OceanBase MySQL / Oracle / OceanBase Oracle / PostgreSQL / SQL Server 的真实实例目录、表统计与可编辑详情验收均 `NOT_RUN`；PostgreSQL / SQL Server 表统计保持未登记，等待真实库验收后再评审是否开放。
- `pg-cursor` 未引入，待依赖变更批准与真实 PG 实例验收。
- `docs:check` 当前被既有 README 版本号滞后阻断（1.0.101 vs 1.0.103），与本次目录运行时改动无关；如需要可通过同步 README 版本解决。