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
## 8. 2026-12-21 物理合并碎片测试与慢点并发化（用户反馈「感觉还是很慢」）

### 8.1 背景与目标

- 起点：v3 收尾后 345 个测试文件、全量 `npm test` 95.8–99.9s（2026-12-18，Load ~72%）。profile2 显示 371 个事件文件、sum test 517.6s、wall 89.13s（改动前）。
- 目标：继续显著压缩全量及分层入口耗时；不丢用例、不改变产品行为、不 commit/push。
- 主要瓶颈判断：测试文件数过多（366 个 `.test.mjs`），每个文件各自启动 Node 子进程、加载模块并冷启动 Oracle parser；其次是若干真实 Java/固定等待用例串行执行。

### 8.2 本轮优化

1. **物理合并同目录碎片测试文件**：按同目录、同标题语言（中文/英文）、单块 ≤6 文件 / 估算耗时 ≤2200ms / ≤900 行分组，将小文件并入同组最短文件名的 target，测试文件总数 366 → 152（−214）：
   - `unit` 166 → 52（−114，31 组）
   - `contract` 28 → 12（−16，6 组）
   - `integration` 161 → 80（−84，28 组）
   - `guards` 8 不变
   - 合并方式：静态 `import` 提升去重（`node:test` default 与 named `test` 视为同一绑定，相对路径规范化后按目标目录重生成），每个源文件剩余 body 包进 `{ ... }` 块隔离局部声明，并加 `// ---- <basename> ----` 标记头；所有测试标题、断言、超时不变。
   - 65 组 old→new 映射见 8.5；`docs/test-coverage-map.md` 中的旧文件引用已同步替换（0 残留）。
2. **慢点并发化与等待注入**：
   - `oceanbase-bridge-core.test.mjs`：15 条桥接测试包入 `describe(..., { concurrency: 4 })`；cancel 并发竞态用例改为在 08003（cancel 早于 execute 进入阻塞）时换新 session 重试，正常路径仍断言 `57014` 且其他 session 存活。
   - `oceanbase-workflow.test.mjs`：4 条真实 Host/Worker/Java 用例 `concurrency: 4`。
   - `oceanbase-adaptation.test.mjs`：9 个失败阶段 `service.open` 改为每批 3 个 `Promise.all`。
   - `connection-worker-browse.test.mjs`：5 条独立 worker 用例 `concurrency: 5`。
   - `browser-startup-cleanup.mjs`：stub preload 下子进程并发 3 → 6。
   - `scripts/storage-fault-acceptance.mjs` 增加 `DSH_STORAGE_FAULT_DEADLINE_MS` 覆盖（默认仍 5000），对应测试传 300 并断言 300ms 文案，文件耗时 5.7s → 0.78s。
   - `sql-template-similarity.test.mjs`：测试内纯函数 `normalize` 结果做 Map 记忆化。
   - `schema-cache.test.mjs`：`prefetchColumns` 用例固定 `setTimeout(200)` 改为 5s 上限轮询，消除高负载 timer 竞争。
3. **上一批可注入等待点继续生效**：`knowledge-sql-request.ts` 的 `receiptRecoveryMs`、`sql-template-store.ts` 的 `enrich` 选项、`connection-service*.ts` 的 `resourceCleanupGraceMs`（均为可选参数、默认行为不变）。
4. **未采用**：`NODE_COMPILE_CACHE` 实验（4 个 Oracle/parser 文件：无缓存 6.49/6.57s，冷缓存 7.02s，热缓存 6.39s）收益过小且引入缓存目录，不接入。

### 8.3 前后实测

| 入口 | 本轮前（v3 / 2026-12-18） | 本轮后（2026-12-21） | 结果 |
| --- | ---: | ---: | --- |
| `npm test` 全量 | 95.84s / 99.94s（Load ~72%） | 36.12s / 34.99s | 3386 / 3386 pass，连续稳定（低负载，CPU 约 16–28%，20 逻辑核） |
| `npm run test:integration` | 73.11s（c8）/ 127.1s（c4 基线） | 32.96s | 1455 / 1455 pass |
| `npm run test:unit` | 25.21s | 11.16s | 1717 / 1717 pass |
| `npm run test:contract` | 4.48s | 2.83s | 129 / 129 pass |
| `npm run test:guards` | 2.99s（含 1 存量 fail） | 1.96s | 85 / 85 pass |
| `npm run test:fast` | 25.65s | 13.06s | 1931 / 1931 pass |
| `npm run typecheck` | — | 1.9s | exit 0 |
| 测试文件数 | 345 | **152** | −193（−55.9%） |

- 说明：优化过程中在 Load ~80% 下全量曾测得 50.17s / 58.4s（仅完成部分慢点优化时）；本轮后两次全量均测得 36.12s / 34.99s。前后负载不同，绝对耗时包含负载差异，但文件数减少 55.9%、分层入口与 sum test 时间下降趋势一致。
- profile4 全量：wall 35.78s、159 事件文件、sum 317.3s（改动前 profile2 wall 89.13s、371 文件、sum 517.6s）。

### 8.4 失败分类与修复

- **test 层并发竞态（已修复）**：一次单独 `npm run test:integration` 出现 1 条失败 `OceanBase JDBC bridge > cancel is processed while a JDBC statement is blocked; other sessions survive`，断言 `'08003' !== '57014'`。根因：`concurrency: 4` 下多个 Java bridge 进程争用，固定 `setTimeout(150)` 到点时 execute 请求尚未进入阻塞；`ObBridge.dispatch` 的 cancel 控制帧先设置 `s.cancelled = true`，execute 线程随后在 `ob-bridge` 第 147/169 行因 `s.cancelled` 抛 `08003`（Session cancelled）而非 JDBC `57014`（cancelled）。
  - 修复：仅改测试，不改 `src/`/Java 语义。用例在收到 `08003`（cancel 抢在 execute 启动前）时关闭本次两个 session 并换新 session 重试（等待 150/300/600/1200ms），收到 `57014` 后继续断言第二个 session 可 `SELECT 1`；4 次仍竞争失败则 `assert.fail`。
  - 复验：该文件连续 2 次 15/15 通过（1.98s / 2.05s）；`npm run test:integration` 1455/1455 通过（32.96s）；全量连续 2 次 3386/3386 通过（36.12s / 34.99s）。
- **guard 复核**：合并后 `test:guards` 85/85 通过；`test-organization` 8/8 通过（基线仍为空）。

### 8.5 合并映射（65 组，old→new）

路径相对于 `test/`；左列为保留文件，右列为并入的源文件（内容以 `// ---- <basename> ----` 标记与原块隔离）。

| 保留文件（old→new 的 new） | 合并入的源文件（old） |
| --- | --- |
| `unit/client/db-table.test.mjs` | `unit/client/catalog-refresh.test.mjs`、`unit/client/chart-geometry.test.mjs`、`unit/client/connection-preview.test.mjs`、`unit/client/connection-tree.test.mjs`、`unit/client/csv-import.test.mjs` |
| `unit/client/export.test.mjs` | `unit/client/editor-duplicate-shortcut.test.mjs`、`unit/client/editor-input-assist.test.mjs`、`unit/client/editor-interactions.test.mjs`、`unit/client/execute-dml.test.mjs`、`unit/client/grid-column-order.test.mjs` |
| `unit/client/grid-copy.test.mjs` | `unit/client/grid-search.test.mjs`、`unit/client/host-theme.test.mjs`、`unit/client/kafka-builder.test.mjs`、`unit/client/kafka-dialog-focus.test.mjs`、`unit/client/native-input-assist.test.mjs` |
| `unit/client/overlay.test.mjs` | `unit/client/object-ddl-pane.test.mjs`、`unit/client/object-list.test.mjs`、`unit/client/query-views.test.mjs`、`unit/client/redis-resource-identity.test.mjs`、`unit/client/redis-result.test.mjs` |
| `unit/client/redis.test.mjs` | `unit/client/report-html.test.mjs`、`unit/client/sql-pane-layout.test.mjs`、`unit/client/table-definition.test.mjs`、`unit/client/table-structure-draft.test.mjs`、`unit/client/workbench-theme.test.mjs` |
| `unit/client/estimated-rows.test.mjs` | `unit/client/catalog-indexes.test.mjs`、`unit/client/connection-folders.test.mjs`、`unit/client/connection-outline.test.mjs`、`unit/client/connection-tree-drag.test.mjs`、`unit/client/grid-bulk-fill.test.mjs` |
| `unit/client/grid-draft.test.mjs` | `unit/client/grid-paste.test.mjs` |
| `unit/client/workspace/tabs.test.mjs` | `unit/client/workspace/tab-history.test.mjs` |
| `unit/host/ai/ai-redaction.test.mjs` | `unit/host/ai/ai-executions-ui.test.mjs`、`unit/host/ai/ai-presentation.test.mjs`、`unit/host/ai/ai-query-sync.test.mjs`、`unit/host/ai/ai-result-parse.test.mjs`、`unit/host/ai/ai-result-projection.test.mjs` |
| `unit/host/ai/fact-adoption.test.mjs` | `unit/host/ai/ai-result-tools.test.mjs`、`unit/host/ai/ai-schema-resolution.test.mjs`、`unit/host/ai/ai-write-audit.test.mjs`、`unit/host/ai/database-workset-plan.test.mjs`、`unit/host/ai/tool-result-truncation.test.mjs` |
| `unit/host/connect-error.test.mjs` | `unit/host/carrier-termination.test.mjs`、`unit/host/connection-permission.test.mjs`、`unit/host/connection-rules.test.mjs`、`unit/host/connection-scheduler.test.mjs` |
| `unit/host/knowledge.test.mjs` | `unit/host/database-workbench.test.mjs`、`unit/host/execution-document.test.mjs`、`unit/host/explorer-service.test.mjs`、`unit/host/host-launch.test.mjs`、`unit/host/latest-save.test.mjs` |
| `unit/host/result-file.test.mjs` | `unit/host/redaction-hot-reload.test.mjs`、`unit/host/redaction-rule-form.test.mjs`、`unit/host/refresh-coordinator.test.mjs`、`unit/host/request-timeouts.test.mjs`、`unit/host/session-manager.test.mjs` |
| `unit/host/workspace.test.mjs` | `unit/host/source-runtime.test.mjs`、`unit/host/warm-worker-pool.test.mjs`、`unit/host/worker-exchange.test.mjs`、`unit/host/worker-lane.test.mjs`、`unit/host/workspace-structure-scope.test.mjs` |
| `unit/host/write-approval.test.mjs` | `unit/host/write-approval-routing.test.mjs` |
| `unit/host/dialects/mysql-policy.test.mjs` | `unit/host/dialects/default-schema.test.mjs`、`unit/host/dialects/oceanbase-mysql-connection.test.mjs`、`unit/host/dialects/oceanbase-mysql-sql-hooks.test.mjs`、`unit/host/dialects/oceanbase-mysql.test.mjs`、`unit/host/dialects/oracle-catalog-columns.test.mjs` |
| `unit/host/dialects/oracle-types.test.mjs` | `unit/host/dialects/oracle-temporal.test.mjs`、`unit/host/dialects/postgres-policy.test.mjs`、`unit/host/dialects/postgres-sql-hooks.test.mjs` |
| `unit/host/dialects/sqlserver.test.mjs` | `unit/host/dialects/sqlserver-policy.test.mjs`、`unit/host/dialects/sqlserver-sql-hooks.test.mjs` |
| `unit/host/dialects/tidb-transient.test.mjs` | `unit/host/dialects/write-rejection.test.mjs` |
| `unit/host/dialects/oracle-hooks.test.mjs` | `unit/host/dialects/recent-dialects.test.mjs` |
| `unit/host/kafka/kafka-ai.test.mjs` | `unit/host/kafka/kafka-command.test.mjs`、`unit/host/kafka/kafka-group.test.mjs`、`unit/host/kafka/kafka-inspection.test.mjs`、`unit/host/kafka/kafka-lagd-model.test.mjs`、`unit/host/kafka/kafka-metadata.test.mjs` |
| `unit/host/kafka/kafka-policy.test.mjs` | `unit/host/kafka/kafka-produce.test.mjs`、`unit/host/kafka/kafka-worker.test.mjs` |
| `unit/host/nacos/nacos.test.mjs` | `unit/host/nacos/nacos-config-format.test.mjs`、`unit/host/nacos/nacos-config-text-format.test.mjs`、`unit/host/nacos/nacos-datasource-discovery.test.mjs` |
| `unit/host/redis/redis-bytes.test.mjs` | `unit/host/redis/redis-clients.test.mjs`、`unit/host/redis/redis-completion.test.mjs`、`unit/host/redis/redis-policy.test.mjs` |
| `unit/host/sql/csv.test.mjs` | `unit/host/sql/catalog-notes.test.mjs`、`unit/host/sql/catalog-tables.test.mjs`、`unit/host/sql/ddl.test.mjs`、`unit/host/sql/dml-insert-rows.test.mjs` |
| `unit/host/sql/er.test.mjs` | `unit/host/sql/dml-plan.test.mjs`、`unit/host/sql/identifier-case.test.mjs` |
| `unit/host/sql/manual-sql-schema.test.mjs` | `unit/host/sql/maintenance-capability.test.mjs`、`unit/host/sql/maintenance-preview-rows.test.mjs`、`unit/host/sql/maintenance-transaction.test.mjs` |
| `unit/host/sql/query-pool.test.mjs` | `unit/host/sql/object-filter.test.mjs`、`unit/host/sql/search-match.test.mjs`、`unit/host/sql/sql-completion-source.test.mjs` |
| `unit/host/sql/sql-format.test.mjs` | `unit/host/sql/sql-execution.test.mjs`、`unit/host/sql/sql-knowledge.test.mjs`、`unit/host/sql/sql-receipts.test.mjs`、`unit/host/sql/sql-request.test.mjs`、`unit/host/sql/sql-result-shaping.test.mjs` |
| `unit/host/sql/table-locks.test.mjs` | `unit/host/sql/sql-statement-run.test.mjs`、`unit/host/sql/sql-statement-split.test.mjs`、`unit/host/sql/sql-table-ref.test.mjs`、`unit/host/sql/table-notes.test.mjs`、`unit/host/sql/table-rule-form.test.mjs` |
| `unit/shared/expect.test.mjs` | `unit/shared/abort-signal.test.mjs`、`unit/shared/kafka-refs.test.mjs`、`unit/shared/sensitive-column.test.mjs`、`unit/shared/shared-text.test.mjs`、`unit/shared/shared-values.test.mjs` |
| `contract/ai-tools/ai-v2-next-surface.test.mjs` | `contract/ai-tools/ai-tool-credential-boundary.test.mjs`、`contract/ai-tools/error-code-classification.test.mjs` |
| `contract/boundaries/plugin-meta.test.mjs` | `contract/boundaries/plugin-stability-limits.test.mjs`、`contract/boundaries/runtime-compat.test.mjs` |
| `contract/data-sources/data-source-registry.test.mjs` | `contract/data-sources/source-connection-config.test.mjs`、`contract/data-sources/source-module-contract.test.mjs` |
| `contract/host/host-contract.test.mjs` | `contract/host/connection-stability.test.mjs`、`contract/host/document-result-boundary.test.mjs`、`contract/host/execution-state-matrix.test.mjs`、`contract/host/request-scope.test.mjs` |
| `contract/host/sql/dialect-registry.test.mjs` | `contract/host/sql/query-policy-surface.test.mjs` |
| `contract/scripts/anchors-gate.test.mjs` | `contract/scripts/kafka-authorization.test.mjs`、`contract/scripts/mutation-ledger.test.mjs`、`contract/scripts/nacos-version.test.mjs`、`contract/scripts/package-files-expansion.test.mjs`、`contract/scripts/standalone-runtime-manifest.test.mjs` |
| `integration/ai/ai-tool-baseline.test.mjs` | `integration/ai/ai-catalog-fidelity.test.mjs`、`integration/ai/ai-connection-tree-query.test.mjs`、`integration/ai/ai-execution-scope.test.mjs`、`integration/ai/ai-import-boundary.test.mjs`、`integration/ai/ai-target-fidelity.test.mjs` |
| `integration/ai/ai-tool-surface.test.mjs` | `integration/ai/ai-v2-approval-chain.test.mjs`、`integration/ai/ai-v2-approval-handler.test.mjs`、`integration/ai/ai-v2-aux-tools.test.mjs`、`integration/ai/ai-v2-boundary-cases.test.mjs` |
| `integration/ai/ai-v2-condition-args.test.mjs` | `integration/ai/ai-v2-candidate-assembly.test.mjs`、`integration/ai/ai-v2-dedicated-login.test.mjs`、`integration/ai/ai-v2-dedicated-precheck.test.mjs` |
| `integration/ai/ai-v2-gate-async.test.mjs` | `integration/ai/ai-v2-failure-advice.test.mjs` |
| `integration/ai/ai-v2-gate-business.test.mjs` | `integration/ai/ai-v2-gate-dispatch-guard.test.mjs`、`integration/ai/ai-v2-gate-dispatch.test.mjs` |
| `integration/ai/ai-v2-gate-next.test.mjs` | `integration/ai/ai-v2-gate-registry.test.mjs`、`integration/ai/ai-v2-kafka-association-pagination.test.mjs`、`integration/ai/ai-v2-login-attribution.test.mjs`、`integration/ai/ai-v2-nacos-service.test.mjs` |
| `integration/ai/ai-v2-next-gate.test.mjs` | `integration/ai/ai-v2-nacos-write.test.mjs`、`integration/ai/ai-v2-next-executable.test.mjs`、`integration/ai/ai-v2-plan-guard.test.mjs`、`integration/ai/ai-v2-receipt-boundary.test.mjs`、`integration/ai/ai-v2-redis-pagination.test.mjs` |
| `integration/ai/workset-host-plan.test.mjs` | `integration/ai/ai-v2-template-origin-sources.test.mjs`、`integration/ai/ai-v2-template-origin.test.mjs`、`integration/ai/ai-v2-workset-target.test.mjs`、`integration/ai/workset-capabilities.test.mjs` |
| `integration/ai/ai-sql-command.test.mjs` | `integration/ai/ai-error-guidance.test.mjs`、`integration/ai/ai-pagination-fidelity.test.mjs`、`integration/ai/ai-v2-approval-race.test.mjs`、`integration/ai/ai-v2-arg-validation.test.mjs`、`integration/ai/ai-v2-connection-metadata.test.mjs` |
| `integration/ai/ai-v2-low-context.test.mjs` | `integration/ai/ai-v2-fanout-benchmark.test.mjs`、`integration/ai/ai-v2-fanout-search.test.mjs`、`integration/ai/ai-v2-next-contract.test.mjs`、`integration/ai/ai-v2-pagination-semantics.test.mjs` |
| `integration/ai/ai-v2-sql-contract.test.mjs` | `integration/ai/ai-v2-partial-history.test.mjs`、`integration/ai/ai-v2-prompt-budget.test.mjs`、`integration/ai/ai-v2-receipt-budget.test.mjs`、`integration/ai/ai-v2-target-attribution.test.mjs` |
| `integration/client/tab-back.test.mjs` | `integration/client/object-list-search.test.mjs`、`integration/client/query-result-frame-keep-body.test.mjs`、`integration/client/tab-host.test.mjs` |
| `integration/client/workspace/kafka-catalog.test.mjs` | `integration/client/workspace/kafka-catalog-quick-select.test.mjs`、`integration/client/workspace/kafka-catalog-tree-query.test.mjs`、`integration/client/workspace/kafka-query-save.test.mjs`、`integration/client/workspace/kafka-result-actions.test.mjs`、`integration/client/workspace/maintenance-gate.test.mjs` |
| `integration/client/workspace/tab-usage-count.test.mjs` | `integration/client/workspace/oracle-ref-lifecycle.test.mjs`、`integration/client/workspace/persisted-tabs-persistence.test.mjs`、`integration/client/workspace/sql-execution-busy.test.mjs` |
| `integration/dialects/oceanbase-bridge-core.test.mjs` | `integration/dialects/oceanbase-bridge-quota.test.mjs` |
| `integration/dialects/sqlite-write.test.mjs` | `integration/dialects/oracle-connection-isolation.test.mjs`、`integration/dialects/sqlite-driver.test.mjs`、`integration/dialects/sqlite-maintenance.test.mjs`、`integration/dialects/sqlite-picker.test.mjs`、`integration/dialects/sqlite-provider.test.mjs` |
| `integration/host/audit-log.test.mjs` | `integration/host/connection-operation-isolation.test.mjs`、`integration/host/connection-protect-lifecycle.test.mjs`、`integration/host/connection-read-model.test.mjs`、`integration/host/connection.test.mjs`、`integration/host/conversation-workbench-store.test.mjs` |
| `integration/host/execution-release.test.mjs` | `integration/host/database-result-file-delivery.test.mjs`、`integration/host/database-saved-connections.test.mjs` |
| `integration/host/host-crash-guard.test.mjs` | `integration/host/file-target-policy.test.mjs`、`integration/host/knowledge-sql-transport.test.mjs` |
| `integration/host/knowledge-tidy.test.mjs` | `integration/host/knowledge-store.test.mjs` |
| `integration/host/sql-document.test.mjs` | `integration/host/operation-runtime.test.mjs`、`integration/host/redaction-rules.test.mjs`、`integration/host/transport-receipt.test.mjs` |
| `integration/host/navicat-import.test.mjs` | `integration/host/shared-query-document-source.test.mjs`、`integration/host/shared-query-migration.test.mjs` |
| `integration/kafka/offset-mutation.test.mjs` | `integration/kafka/kafka-lifecycle-publish.test.mjs`、`integration/kafka/kafka-operations.test.mjs`、`integration/kafka/kafka-partial-interruption.test.mjs` |
| `integration/nacos/nacos.test.mjs` | `integration/nacos/nacos-service.test.mjs` |
| `integration/redis/redis-target-adapter.test.mjs` | `integration/redis/redis-target-interruption.test.mjs` |
| `integration/sql/catalog-persist.test.mjs` | `integration/sql/grid-maintenance-preview.test.mjs`、`integration/sql/maintenance-capability-cache.test.mjs`、`integration/sql/maintenance-lifecycle.test.mjs`、`integration/sql/sql-experience-integrity.test.mjs` |
| `integration/sql/sql-format-host.test.mjs` | `integration/sql/sql-template-merge.test.mjs` |
| `integration/sql/sql-template-store.test.mjs` | `integration/sql/sql-template-schema.test.mjs` |

### 8.6 未决 / NOT_RUN

- Node 24 环境未在本机复核（当前 Node v22.23.2，20 逻辑核）；CI 4 核默认并发为 3，绝对耗时需以 CI 实测为准。
- `npm run docs:check` 预存 README 版本漂移仍为历史未改项（非本轮范围）。
- 未 commit、未 push；工作树保留用户既有开发改动。