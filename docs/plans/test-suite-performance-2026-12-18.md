# 测试速度最大化与轻量化记录（2026-12-18）

环境：Windows / Node v22.23.2 / 20 逻辑核（`os.availableParallelism() = 20`），仓库 `G:\ai\DSH\dsh-database`（HEAD 3072d1a，工作树含测试重构未提交变更）。约束：不改 `src/`、不引入依赖、不 commit/push、有效行为契约不减少。

## 1. 基线（优化前）

| 入口 | 基线耗时 | 备注 |
| --- | --- | --- |
| `npm test`（全量） | 147.5 s | 3225 用例 / 9 失败 |
| `test:unit` | 23.8 s（profile 复测 21.3 s） | 1607 用例，Node 默认并发 |
| `test:integration` | 127.1 s（profile 复测 124.9 s） | 1404 用例，脚本固定 `--test-concurrency=4` |
| `test:contract` | 13.3 s | — |
| `test:guards` | 3.8 s | — |
| 测试文件数 | 390 | 目标下降 ≥10%（≤351） |

### 1.1 integration Top 慢文件（按用例耗时求和）

| 文件 | 用例 | 求和 ms | 单例最大 ms |
| --- | ---: | ---: | ---: |
| `test/integration/host/connection-worker-contract.test.mjs` | 29 | 84714 | 13147 |
| `test/integration/host/database-lifecycle.test.mjs` | 30 | 17211 | 2096 |
| `test/integration/kafka/kafka-lifecycle.test.mjs` | 26 | 13345 | 10090 |
| `test/integration/redis/redis-target.test.mjs` | 41 | 13249 | 10075 |
| `test/integration/dialects/oceanbase-bridge.test.mjs` | 18 | 12042 | 5197 |
| `test/integration/client/browser-startup-cleanup.test.mjs` | 8 | 11937 | 1793 |
| `test/integration/host/knowledge-sql-transport.test.mjs` | 10 | 10383 | 10033 |
| `test/integration/host/knowledge-concurrency.test.mjs` | 11 | 10132 | 3668 |
| `test/integration/host/saved-credentials-cache.test.mjs` | 5 | 7408 | 7249 |
| `test/integration/sql/sql-templates.test.mjs` | 25 | 5471 | 4432 |
| `test/integration/host/storage-fault-acceptance.test.mjs` | 1 | 5344 | 5344 |
| `test/integration/dialects/oceanbase-workflow.test.mjs` | 8 | 4829 | 2148 |
| `test/integration/host/execution-store.test.mjs` | 24 | 4433 | 1027 |
| `test/integration/dialects/oceanbase-adaptation.test.mjs` | 2 | 4052 | 4049 |
| `test/integration/sql/sql-operation-lifecycle.test.mjs` | 42 | 4014 | 874 |

关键路径：`connection-worker-contract.test.mjs` 单文件串行 84.7 s，其中 8 条 Redis 用例（2 条初始化 + 6 条行为）因 `@redis/client` 未被 fixture loader 映射而走真实客户端连接 `fixture` 主机，5 条卡满 13 s deadline、3 条约 3 s 失败，合计约 75 s；其余 6 源 × 2 初始化 + shutdown + browse 等契约正常。

### 1.2 integration Top 慢用例

| 耗时 ms | 文件 | 用例 |
| ---: | --- | --- |
| 13147 | `integration/host/connection-worker-contract.test.mjs` | cancelling a Redis read keeps the shared client alive |
| 13119 | 同上 | published Redis Worker keeps an active DB1 client when DB2 is opened |
| 13096 | 同上 | a Redis revive while a read is in flight retires the old client only after the read releases its lease |
| 13083 | 同上 | a Redis revive repairs both the transport and a requested database client |
| 13065 | 同上 | cancelling a Redis read does not quarantine the shared resource for the next read |
| 10090 | `integration/kafka/kafka-lifecycle.test.mjs` | Kafka send cancelled after dispatch remains unknown and is not replayed |
| 10075 | `integration/redis/redis-target.test.mjs` | Redis dispatched HANG is unknown, sent once and never replayed |
| 10033 | `integration/host/knowledge-sql-transport.test.mjs` | knowledge SQL recovery deadline returns unknown without replay or pretending the Host settled |
| 7249 | `integration/host/saved-credentials-cache.test.mjs` | Windows DPAPI batch keeps order and round-trips |
| 5344 | `integration/host/storage-fault-acceptance.test.mjs` | storage fault acceptance bounds missing ready and leaves no child |
| 5197 | `integration/dialects/oceanbase-bridge.test.mjs` | malformed protocol wait is bounded and cleans up a non-exiting child |
| 4432 | `integration/sql/sql-templates.test.mjs` | Oracle templates parse SELECT/DML features without PostgreSQL fallback |
| 4049 | `integration/dialects/oceanbase-adaptation.test.mjs` | real Java initialization resolves schema and reports each 900 stage |
| 3668 | `integration/host/knowledge-concurrency.test.mjs` | merge refuses to write past the capacity the loader enforces |
| 3482 | `integration/host/knowledge-concurrency.test.mjs` | ingesting unpublished SQL stops at the capacity the loader enforces |

### 1.3 unit Top 慢文件（按用例耗时求和）

| 文件 | 用例 | 求和 ms | 单例最大 ms |
| --- | ---: | ---: | ---: |
| `test/unit/host/ai/database-ai.test.mjs` | 34 | 7659 | 2180 |
| `test/unit/host/sql/schema-cache.test.mjs` | 50 | 6114 | 2431 |
| `test/unit/client/catalog-refresh-invariant.test.mjs` | 10 | 5919 | 1741 |
| `test/unit/host/sql/parser-probe.test.mjs` | 23 | 5256 | 2177 |
| `test/unit/host/browse.test.mjs` | 5 | 5209 | 2905 |
| `test/unit/shared/bounded-parser.test.mjs` | 4 | 4316 | 2767 |
| `test/unit/host/sql/query-policy.test.mjs` | 17 | 4101 | 2297 |
| `test/unit/host/ai/local-ai-operation.test.mjs` | 21 | 3626 | 2321 |
| `test/unit/scripts/changed-files.test.mjs` | 3 | 2864 | 2863 |
| `test/unit/host/dialects/oracle-parser.test.mjs` | 6 | 2641 | 2213 |
| `test/unit/host/sql/manual-sql.test.mjs` | 18 | 2532 | 2387 |
| `test/unit/client/query-view-readonly.test.mjs` | 3 | 2399 | 2040 |
| `test/unit/host/ai/ai-tools-registration.test.mjs` | 9 | 1412 | 806 |
| `test/unit/host/ai/fact-adoption.test.mjs` | 5 | 987 | 255 |
| `test/unit/host/ai/ai-redaction.test.mjs` | 18 | 713 | 703 |

单文件耗时主要来自模块加载/解析（Oracle parser、schema-cache、查询策略等 2–3 s 级单例），而文件数（390）带来的进程启动与类型剥离固定开销在默认并发下决定 unit 下限。

### 1.4 unit Top 慢用例

| 耗时 ms | 文件 | 用例 |
| ---: | --- | --- |
| 2905 | `unit/host/browse.test.mjs` | CTE names do not hide qualified physical tables from object checks |
| 2863 | `unit/scripts/changed-files.test.mjs` | DIFF_BASE includes committed, tracked working-tree and untracked changes |
| 2767 | `unit/shared/bounded-parser.test.mjs` | a heavy Oracle parse stays off-thread and terminates at the bound |
| 2431 | `unit/host/sql/schema-cache.test.mjs` | table stats stop after three failed completion attempts and record the error |
| 2387 | `unit/host/sql/manual-sql.test.mjs` | Oracle client delimiters preserve complete PL/SQL and quoted semicolons |
| 2321 | `unit/host/ai/local-ai-operation.test.mjs` | oracle actual local tools preserve five branches, offline storage and output shapes |
| 2297 | `unit/host/sql/query-policy.test.mjs` | oracle leaves a parsed locking read on the readonly path and unparsed text for the database |
| 2213 | `unit/host/dialects/oracle-parser.test.mjs` | shared Oracle parser preserves both consumers: SELECT id FROM orders |
| 2180 | `unit/host/ai/database-ai.test.mjs` | shared AI query CAS, busy, controlLost, and isolated workbenches |
| 2177 | `unit/host/sql/parser-probe.test.mjs` | oracle candidate recognizes: SELECT c.id, COUNT(o.id) AS total FROM customers c LEFT |
| 2150 | `unit/host/ai/database-ai.test.mjs` | Oracle execute derives the login user, never the Service Name |
| 2129 | `unit/host/sql/schema-cache.test.mjs` | column completion stops after three failed attempts and keeps the error |
| 2110 | `unit/host/sql/parser-probe.test.mjs` | oracle candidate recognizes: SELECT id, name FROM customers WHERE id = 1 |
| 2080 | `unit/host/browse.test.mjs` | free table filters produce one bounded readonly page for every SQL source |
| 2040 | `unit/client/query-view-readonly.test.mjs` | catalog SELECT against a view remains authorized |

## 2. P0 清单（精确到文件行号）

### 2.1 D1 重复/近似重复用例

| # | 文件:行 | 标题 | 判定与处理 |
| --- | --- | --- | --- |
| 1 | `test/integration/ai/ai-v2-gate-async.test.mjs:251` / `test/integration/ai/ai-v2-plan-guard.test.mjs:346` | should keep the worker untouched when the plan changes while the query waits for dispatch | 同场景同断言（harness 参数不同），合并保留 1 条，old→new 见 §4 |
| 2 | `test/integration/nosql/source-write-audit.test.mjs:229` / `test/unit/host/ai/ai-write-audit.test.mjs:137` | should not audit when no sink is provided | 前者 Redis execute 无 sink，后者 SQL runSql 无 sink：不同契约，改可区分标题并保留 |
| 3 | `test/unit/host/sql/table-locks.test.mjs:52` / `test/unit/host/sql/table-notes.test.mjs:25` | should reject malformed entries when element is not a plain object | 分别校验 `sanitizeTableLocks` / `sanitizeTableNotes`：不同契约，改可区分标题并保留 |
| 4 | `test/contract/ai-tools/ai-v2-next-surface.test.mjs:29` / `test/integration/ai/ai-v2-workset-dispatch.test.mjs:57` | should not add limit to a Redis key read / should not add a limit to a Redis key read | 计划要求合并为一条（保留 L2 receipt 契约或改为跨层可区分标题后删重复断言），old→new 见 §4 |

### 2.2 D2 plan-change 家族（20 条场景）

5 个文件、涉及“plan changes / worker untouched / waits for dispatch”的用例：

- `test/integration/ai/ai-v2-gate-async.test.mjs`: 76, 95, 118, 251, 271（另 334/356/375/392 为 warm 生命周期）
- `test/integration/ai/ai-v2-gate-business.test.mjs`: 146, 206, 261（真实 worker 链路）
- `test/integration/ai/ai-v2-gate-dispatch-guard.test.mjs`: 95, 113, 136, 154, 172, 197, 219, 241
- `test/integration/ai/ai-v2-plan-guard.test.mjs`: 116, 145, 179, 346, 370, 397
- `test/integration/ai/ai-v2-workset-dispatch.test.mjs`: 139

计划：收敛为一个表驱动矩阵（`WAIT_POINT × SOURCE`，每行独立 `test`），保留所有行为不同的契约行；删除重复 setup 与重复行，矩阵行与原用例的 old→new 映射见 §4。

### 2.3 D3 计划编号残留

- `test/integration/ai/workset-prepare.test.mjs`: 文件头 L2「A3 工作集能力（数据库侧）· 第二段：准备与预热」、L4「断言口径（方案 §6.2）：」、L421「F6-05 预热并发、取消与缓存复用（P01–P15）」、标题 `P01`–`P15` 前缀（L462/476/494/527/548/579/605/638/656/676/699/727/764/791/812）。
- `test/integration/ai/workset-capabilities.test.mjs`: L2「A3 工作集能力（数据库侧）· 第一段」、L4「约束（方案 §6.1）」。
- `test/integration/ai/ai-v2-gate-dispatch-guard.test.mjs`: L2「F7-02 / G01–G10」、L92/133/194/216/238/261 的 `G01`–`G10` 注释（L261 为「G09 / G10 正常路径」）。
- `test/integration/ai/ai-v2-plan-guard.test.mjs`: L2「F6-02（G01–G12）」、L71 临时目录前缀 `f6-02-plan-guard-`、L113/141/142/168/169/175/208/209/211/212/367/394/449/463/464 的 `G01`–`G12` 断言消息前缀。
- 其余 `F3-03` 等文件头计划编号：`test/integration/ai/ai-v2-next-contract.test.mjs:2`、`test/contract/ai-tools/ai-v2-next-surface.test.mjs:2,71`、`test/support/ai-harness.mjs:292` 等（清理为行为描述）。
- `test/fixtures/database-worker.mjs:102`「A3 测试钩子」、`test/integration/host/database-lifecycle.test.mjs:253`「A3 revive 灵敏度分级」。
- 需保留：fixture 文件名 `b28-browser-startup-preload.mjs`、环境变量 `B28_STARTUP_*`、mock 错误文本 `B-28 mock ...`（与启动清理测试的注入协议绑定，属运行契约而非标题/注释编号）。

### 2.4 D4 规范与守卫

- `docs/testing-strategy.md` §4 当前写“英文三段式”，与存量中文行为标题不一致；改为“英文三段式或中文行为标题均可，同一文件只用一种语言”，中英混写由评审清单把关。
- `test/support/organization-rules.mjs` 的 `TITLE_PATTERN` 当前为 `(?:\bB-?\d+\b|\bF\d+-\d+\b|\bP[0-3]\b|review[- ]fix|日期)`，需补 `P\d{2,}`（并覆盖 G09 类编号），`test/guards/test-organization.test.mjs` 补合成红/绿用例；基线保持 `[]`。

## 3. 已确认失败分类

- 8 条 Redis worker 失败：`connection-worker-contract.test.mjs` 中 2 条初始化 + 6 条 Redis 行为；根因 `connection-native-loader.mjs` 未映射 `@redis/client`。步骤 2 修复后应转绿，否则保留 NOT_RUN(Node 24) 证据。
- 1 条存量红：`test/guards/structure-gates.test.mjs:224` `needsGroup` 重复常量（属 `src/` 存量问题，不改 `src/`）。
- 预存 `docs:check`：README 版本漂移（1.0.57 vs package 1.0.76），非本任务引入。

## 4. old→new 映射

### 4.1 D1–D3：重复收口、plan-change 矩阵、编号清理

**D1 重复/近重复标题**

| 原文件:行 | 原标题 | 处置 | 新落点 / 标题 |
| --- | --- | --- | --- |
| `test/integration/nosql/source-write-audit.test.mjs:229` | should not audit when no sink is provided | 不同契约，改名保留（Redis execute） | `should not audit a redis execute when no sink is provided` |
| `test/unit/host/ai/ai-write-audit.test.mjs:137` | should not audit when no sink is provided | 不同契约，改名保留（SQL runSql） | `should not audit an sql run when no sink is provided` |
| `test/contract/ai-tools/ai-v2-next-surface.test.mjs:29` | should not add limit to a Redis key read | 不同层契约，改名保留（L2 回执 next 建议） | `should not add a limit to a redis key read in the failure-receipt advice` |
| `test/integration/ai/ai-v2-workset-dispatch.test.mjs:57` | should not add a limit to a Redis key read | 不同层契约，改名保留（L3 实际派发入参） | `should not add a limit to a redis key read in the actual dispatch arguments` |
| `test/unit/host/sql/table-locks.test.mjs:52` | should reject malformed entries when element is not a plain object | 不同契约，加 `table lock` 限定保留 | `should reject malformed table lock entries when element is not a plain object` |
| `test/unit/host/sql/table-notes.test.mjs:25` | should reject malformed entries when element is not a plain object | 不同契约，加 `table note` 限定保留 | `should reject malformed table note entries when element is not a plain object` |
| `test/integration/ai/ai-v2-gate-async.test.mjs:251` | should keep the worker untouched when the plan changes while the query waits for dispatch | 同场景同断言，合并为矩阵 1 行 | `ai-v2-plan-change-matrix.test.mjs`：`SQL query: plan change while waiting for dispatch keeps the worker untouched` |
| `test/integration/ai/ai-v2-plan-guard.test.mjs:346` | 同上 | 同场景同断言，去重删除 | 并入上一行 |
| `test/integration/ai/ai-v2-gate-business.test.mjs:146` | SQL write approval … plan change … | 同契约，合并为矩阵 1 行 | `ai-v2-plan-change-matrix.test.mjs`：`SQL write approval: plan change keeps the real worker untouched` |
| `test/integration/ai/ai-v2-plan-guard.test.mjs:179` | 同上 | 同契约，去重删除 | 并入上一行（保留 expected/current revision 与回执消息断言） |

**D2 plan-change 矩阵**：新建 `test/integration/ai/ai-v2-plan-change-matrix.test.mjs`（19 行：受控审批 5 / 受控登录 3 / 真实派发 8 / 真实审批 3），数据源为 `WAIT_POINT × SOURCE`。从 5 个源文件迁出 21 条并折 2 条后落地 19 行：

| 源文件（迁出条数） | 迁出的原行 | 矩阵落点（组 / 行） |
| --- | --- | --- |
| `test/integration/ai/ai-v2-gate-async.test.mjs`（1） | 251 | 真实派发 · SQL query |
| `test/integration/ai/ai-v2-gate-business.test.mjs`（3） | 146、206、261 | 真实审批 · SQL write / Redis approval / Kafka exclusive write |
| `test/integration/ai/ai-v2-gate-dispatch-guard.test.mjs`（7） | 95、113、136、154、172、197、219 | 真实派发 · Redis command ×2 / Kafka single / Kafka batch / Kafka offset / Redis key read / SQL catalog |
| `test/integration/ai/ai-v2-plan-guard.test.mjs`（9） | 116、145、179、219–228、229–237、238–245、246–253、254–262、397 | 受控审批 5 行（Redis / Kafka single / Kafka batch / Nacos publish / Nacos delete）；受控登录 2 行（SQL read 合并 `gate-async:76`、Kafka read）；真实审批 SQL write（与 `gate-business:146` 合并） |
| `test/integration/ai/ai-v2-workset-dispatch.test.mjs`（1） | 139 | 受控登录 · SQL read not retryable |

其余行为不同的用例均保留在原文件（`gate-async` 的登录删除/重连/审批用户接管/预热等；`gate-business` 的上限收窄/审批通过拒绝/Kafka 登录失败/Nacos 全链路；`gate-dispatch-guard` 的表结构第二段/方案不变/无方案 v1；`plan-guard` 的 metadataRead/Nacos 基线/审批通过/无方案；`workset-dispatch` 的上限矩阵）。

**D3 计划编号清理**：清理 `workset-prepare`（文件头 A3/§6.2、F6-05、标题 P01–P15 前缀、内联 T1–T10）、`workset-capabilities`（A3/§6.1）、`ai-v2-gate-dispatch-guard`（F7-02/G01–G10 与死代码 `deferred`/`holdMethod`）、`ai-v2-plan-guard`（F6-02/G01–G12 注释与断言消息前缀、临时目录前缀）、`ai-v2-next-contract:2`（F3-03）、`test/fixtures/database-worker.mjs:102`（A3）、`test/support/ai-harness.mjs:292`（F6-03 §3.1）、`test/integration/host/database-lifecycle.test.mjs:253`（A3），以及其余 AI 测试文件头/注释中的 F/A/B/P/N/T/§ 计划编号；保留运行契约相关的 fixture 名/环境变量/`B-28 mock` 文本与 `fanout-benchmark` 的 `S2-03` 来源标识。D3 行为不变，无测试删除。

**D4 规范守卫**：`docs/testing-strategy.md` §4 改为“英文三段式或中文行为标题均可，同一文件只用一种语言”；`test/support/organization-rules.mjs` 增加独立的大小写敏感 `PLAN_NUMBER_PATTERN = /\b(?:P\d{2,}|G\d{2}|A3)\b/`；`test/guards/test-organization.test.mjs` 增加 `P01`、`G09`、`A3` 合成红样例，基线仍为 `[]`。

### 4.2 D5 微文件合并（61 个旧文件 → 38 个新/扩并文件，括号为用例数）

路径均在 `test/` 下，文件后缀 `.test.mjs`；左侧新文件，右侧为被并入的旧文件。

| 目录 | 新文件 ← 旧文件（用例数） |
| --- | --- |
| `unit/client` | `redis` ← redis-completion、redis-draft-fields、redis-key-tree、redis-key-type-icons、redis-key-view（18）；`catalog-refresh` ← catalog-owners、catalog-refresh-scope、schema-refresh-cancel（7）；`connection-tree` ← connection-tree、connection-groups、connection-start-receipt（12）；`export` ← export-all、export-tsv（5）；`query-views` ← query-detail-layout、query-list-view（8）；`overlay` ← dialog-backdrop、overlay-menu（2）；`editor-interactions` ← editor-comment-shortcut、completion-interaction（5）；`workspace/tabs` ← tab-budget、tab-policy、tab-store（8） |
| `unit/host` 根 | `connection-rules` ← connection-resource-isolation、connection-rules、connection-test-text（12）；`knowledge` ← knowledge-admission、save-experience（7）；`worker-exchange` ← worker-exchange、shared-worker-idle（9）；`workspace` ← workspace-navigation-isolation、workspace-sync（5）；`host-launch` ← dsh-home、launch-tarball（7） |
| `unit/host/dialects` | `mysql-policy` ← mysql-policy、mysql-write-locks（2）；`oceanbase-mysql` ← oceanbase-mysql-catalog、oceanbase-mysql-policy（10）；`oracle-hooks` ← oracle-sql-hooks、oracle-table-search（3）；`sqlserver` ← sqlserver-catalog、sqlserver-connection（10） |
| `unit/host/kafka` | `kafka-metadata` ← kafka-connection、kafka-describe、kafka-explorer、kafka-host-probe（8）；`kafka-group` ← kafka-group、kafka-group-summary（7）；`kafka-produce` ← kafka-produce、kafka-result（6）；`kafka-policy` ← kafka-completion、kafka-knowledge-policy（5） |
| `unit/host/nacos` | `nacos` ← nacos-ai、nacos-instance-toggle、nacos-markup-protection（12） |
| `unit/host/redis` | `redis-policy` ← redis-atomic、redis-danger、redis-key-cache（6） |
| `unit/host/sql` | `ddl` ← ddl-execution、ddl-plan（9）；`er` ← er-catalog-normalize、er-model（9）；`sql-request` ← query-retry、sql-browser-request（8）；`sql-result-shaping` ← result-budget、sql-result-sets、sql-result-source、sql-explain-text（8）；`sql-knowledge` ← sql-experience、sql-knowledge-port（4） |
| `unit/shared` | `shared-values` ← cell-value、quantity-format、duration-text、attempt、structure-outcome（16）；`shared-text` ← clip-sql、sha256、json-structure（9） |
| `unit/scripts` | `script-checks` ← fixture-dom-check、module-check-selection（2） |
| `integration/dialects` | `mysql-driver` ← mysql-binary-write、mysql-row-conversion、mysql-stream、mysql-connection（10）；`oceanbase-rules` ← oceanbase-deadline、oceanbase-metadata、oceanbase-privilege、oceanbase-unknown（9） |
| `integration/kafka` | `kafka-operations` ← document、produce、topic-create、topic-delete、topic-partition（7） |
| `integration/host` | `connection-read-model`（扩并） ← connection-read-model、connection-start-wait（4）；`knowledge-store`（扩并） ← knowledge-service、knowledge-store（5）；`execution-release`（扩并） ← receipts、execution-release（2） |
| `integration/client/workspace` | `kafka-catalog` ← kafka-catalog-refresh、kafka-catalog-stats（3） |

合并纪律：断言与标题逐字保留、38 个新/扩并文件无重复标题、最大文件 18 用例、61 个旧文件确认删除。保留独立的存疑项：`unit/host/dialects/write-rejection`、`unit/host/sql/sql-format`、`integration/sql/sql-format-host`、`integration/kafka/kafka-partial-interruption`、`unit/host/sql/identifier-case`、`unit/host/sql/maintenance-preview-rows`（原 `integration/client/browser-startup-cleanup` 已于步骤 6 拆分为 4 文件，见 §4.3）。

### 4.3 步骤 2–3 / 步骤 6 拆分

| old | new / 变更 |
| --- | --- |
| `test/integration/host/connection-worker-contract.test.mjs`（29 用例） | 4 文件：`connection-worker-redis`（8）、`connection-worker-initialization`（10）、`connection-worker-shutdown`（6）、`connection-worker-browse`（5）；共享 `worker-harness.mjs` 新增 `connectionWorkerInputs` / `connectionWorkerEntry` |
| `test/fixtures/connection-native-loader.mjs` | 映射 `@redis/client` 及子路径到 `connection-native.mjs`（其余 mysql2/oracledb/redis/kafkajs 保留） |
| `test/support/tsx-harness.mjs` | `loadTsxModule` 增加进程内 `transformCache`（key=url+loader+options+source sha256） |
| `test/contract/boundaries/architecture-consistency.test.mjs` | mock Worker 的 `postMessage` 在 cancel 时回 `{requestId, cleanup:{status:'released'}}`，断言未改，10s→0.9s |
| `test/integration/client/browser-startup-cleanup.test.mjs`（8 用例） | 保持单文件（避免 4 个子进程并发启动争用导致 15s 子进程上限抖动），把共享启动/断言逻辑抽到 `test/support/browser-startup-cleanup.mjs`，用例/断言不变 |

**Top 慢文件拆分（步骤 6，均只拆文件不改断言/超时/标题）**

| old（用例数 / 旧 profile 求和） | new（用例数，单文件实测） |
| --- | --- |
| `integration/dialects/oceanbase-bridge.test.mjs`（18 / 26.2s） | `oceanbase-bridge-core`（11，3.97s）、`oceanbase-bridge-protocol`（3，5.75s）、`oceanbase-bridge-quota`（4，1.75s）；共享 `test/support/oceanbase-bridge.mjs` |
| `integration/dialects/oceanbase-workflow.test.mjs`（8 / 18.6s） | `oceanbase-workflow`（4，4.41s）、`oceanbase-policy`（4，2.68s）；共享 `test/support/ob-workflow-fixture.mjs` |
| `integration/host/database-lifecycle.test.mjs`（30 / 19.6s） | `lifecycle-connection`（11，6.78s）、`lifecycle-catalog`（10，6.05s）、`lifecycle-revive`（9，7.27s）；共享 `test/support/database-lifecycle.mjs` |
| `integration/host/execution-store.test.mjs`（24 / 7.8s） | `execution-store-conversation`（13，2.66s）、`execution-store-persistence`（11，2.44s）；共享 `test/support/execution-store-fixture.mjs` |
| `integration/host/knowledge-concurrency.test.mjs`（11 / 18.45s） | `knowledge-template-concurrency`（5，2.41s）、`knowledge-capacity`（6，8.20s）；共享沿用既有 support |
| `integration/redis/redis-target.test.mjs`（41 / 15.9s） | `redis-target-interruption`（3，11.15s，含 10s HANG 单例）、`redis-target-lifecycle`（30，3.91s）、`redis-target-adapter`（8，1.22s）；共享 `test/support/redis-target-fixture.mjs` |
| `integration/kafka/kafka-lifecycle.test.mjs`（26 / 15.0s） | `kafka-lifecycle-publish`（3，11.15s，含 10s 中断单例）、`kafka-lifecycle-queued`（20，3.17s）、`kafka-lifecycle-tools`（3，1.55s）；共享 `test/support/kafka-lifecycle-fixture.mjs` |
| `integration/sql/sql-templates.test.mjs`（25 / 9.5s） | `sql-template-similarity`（11，5.03s）、`sql-template-store`（14，1.12s）；共享沿用既有 support |
| `integration/sql/sql-operation-lifecycle.test.mjs`（42 / 7.0s） | `sql-operation-boundary`（12，2.50s）、`sql-operation-queue`（30，3.27s）；共享 `test/support/sql-operation-fixture.mjs` |

拆分后旧文件全部删除；新增 support 模块已在 `docs/testing-strategy.md` §7 登记。10s 级固定 deadline 用例（`knowledge-sql-transport` 10s、`saved-credentials-cache` 11s、`standalone` 10s、`connection-text` 17.4s、`oceanbase-adaptation` 14.9s、`storage-fault-acceptance` 6.4s）无法在不改 `src/` 的前提下缩短，列为未决项。

## 5. 实验与前后耗时

### 5.1 实验记录

- Redis loader 映射修复：原 `connection-worker-contract` 29 例串行约 90s → 单文件 29/29 通过 7.06s；拆为 4 文件合计 29/29 通过 5.42s。
- `tsx-harness` 进程内 transform 缓存；`architecture-consistency` mock cancel 回执使慢用例 10.0s → 0.918s。
- 并发对比（单位：wall 秒）：`test:unit` c4 33.33 / c6 28.45 / c8 26.32 / c16 24.21 / c19 25.21 / c24 25.26（c24 出现 1 次未定位失败）；`test:integration` c4 105.07 / c8（拆分前）76.52 / c19（拆分前）71.43 / c8（拆分后）73.11（1402/0）。
- 20 个空测试文件并发对比：c4 3.75s / c20 9.06–9.29s，说明 Windows 高并发进程启动争用显著。
- `pretest` 实测 0.23s，无需优化。
- D5 合并后测试文件数：393（含 matrix 新增）→ 332；最终慢文件拆分 9 旧→22 新（+13，其中 D1 4→10、D2 5→12）→ **345**（相对 390 基线下降 45 个 = 11.5%，达到 ≥10% 目标）。

### 5.2 实测前后对比

| 入口 | 基线 | 优化后 | 结果 |
| --- | ---: | ---: | --- |
| `npm test` 全量 | 147.5s / 3225 用例 / 9 失败 | 95.84s（第 1 次）、99.94s（第 2 次）；3225 用例 / 3224 pass / 1 fail | 失败集合缩小为存量 `structure-gates` 1 条；未达 ≤60s（机器 Load ~72%，且仍有 6 个 10–17s 固定 deadline/真实 Java 进程用例） |
| `test:integration` | 127.1s（c4） | c8 拆分后 73.11s（1402 pass / 0 fail） | 未达 ≤35s；10s 级固定等待与真实 Java 进程占主导 |
| `test:unit` | 23.8s | 25.21s（1609 用例，Load 波动；CPU 密集 Oracle parser 无 src 改动空间） | 未达 ≤15s |
| `test:fast` | 三次顺序调用 | 单次调用 25.65s（1823 用例 / 1822 pass / 1 存量 fail） | 入口已合并为单次 node --test；耗时未达 ≤15s |
| `test:contract` | 13.3s | 4.48s（129 pass） | 达标 ≤10s |
| `test:guards` | 3.8s | 2.99s（85 用例 / 84 pass / 1 存量 fail） | 达标 ≤10s（`structure-gates` 存量） |
| 测试文件数 | 390 | 345（−45，−11.5%） | 达标（≥10%） |

### 5.3 连续两次最终全量（默认并发，无额外参数）

| 次序 | wall | duration_ms | tests | pass | fail | 失败 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 第 1 次 | 95.84s | 94441.26 | 3225 | 3224 | 1 | `structure-gates:224` needsGroup 重复常量（存量，不改 src） |
| 第 2 次 | 99.94s | 98709.55 | 3225 | 3224 | 1 | 同上 |

两次结果一致，无新增 flake。尝试把 `browser-startup-cleanup` 拆为 4 文件时，默认并发下 4 个子进程争用导致 7 条子进程 15s 上限超时（有日志证据），已回退为单文件并保留共享 support，避免改变 15s 断言。

### 5.4 最终验证命令

- `npm run typecheck`：exit 0。
- `npm run docs:check`：exit 1，仅预存 README 版本漂移（`README.md`/`README.zh.md` 1.0.57 vs `package.json` 1.0.76）。
- `node --experimental-strip-types --test test/guards/test-organization.test.mjs`：8/8 通过（拆分与合并后均复跑）。

## 6. 未决 / NOT_RUN

- **速度目标未达成**：全量 95.8–99.9s（目标 ≤60s）、`test:unit` 25.2s（≤15s）、`test:fast` 25.65s（≤15s）、`test:integration` 73.1s（c8，≤35s）。主要剩余瓶颈为不改 `src/` 无法缩短的固定 deadline / 真实 Java 启动用例与高负载（~72%）Windows 子进程启动开销；文件数目标（−11.5%）已达成。
- **固定 deadline 待批准项**：`knowledge-sql-transport` recovery-timeout 写死 10s 并断言 `Date.now()-started>=9800`（需 src 注入时钟）；`saved-credentials-cache` Windows DPAPI ~11s；`standalone` 10s；`connection-text` 17.4s；`oceanbase-adaptation` 14.9s 真实 Java 初始化；`storage-fault-acceptance` 6.4s；`redis-target-interruption` / `kafka-lifecycle-publish` 各含 10s 固定 HANG/取消契约。
- **Node 24 环境未在本机复核**（当前 Node v22.23.2）；Redis worker fixture 在 Node 22 下已 8/8 通过。
- `docs:check` 预存 README 版本漂移未改（非本任务范围，未触碰版本号文档）。
- 唯一失败 `test/guards/structure-gates.test.mjs:224`（`src/client/kafka/command-builder.tsx` 与 `quick-create.tsx` 的 `needsGroup` 常量重复）属存量 `src/` 问题，按约束未改 `src/`。

## 6. 未决 / NOT_RUN

- Node 24 环境未在本机复核（当前 Node v22.23.2）。
- 固定 deadline 用例若必须改 `src/` 才可注入，列为待批准项，不默认做。

## 7. 后续修复（2026-12-18，用户确认）

- 用户确认直接修复存量 `structure-gates` 红：在 `src/client/kafka/builder-model.ts` 抽出 `needsTopic(kind)` / `needsGroup(kind)`（单一常量源），`builder-model.ts` 校验、`command-builder.tsx`、`quick-create.tsx` 三处改为引用；不改用户可见行为，`KNOWN_DUPLICATES` 仍为空、未加白名单。
- 验证：`structure-gates.test.mjs` 20/20 通过；`npm run typecheck` 通过；`kafka-builder.test.mjs` 34/34 通过；全量 3225 用例 / 3225 通过 / 0 失败（`duration_ms` 88.4 s）。
- 因此第 2/3 节中“1 条存量 `structure-gates` 红”已清零，最新全量结果为 0 失败；`docs:check` README 版本漂移仍为预存未改项。