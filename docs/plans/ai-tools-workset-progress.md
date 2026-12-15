# 数据库插件 AI 工具与工作集接入 · 开发台账

对应方案：[ai-tools-workset-2026-12-12.md](ai-tools-workset-2026-12-12.md)。本台账只记录 `dsh-database` 仓库内的实施与验证，按方案第 9 节交回 Codex 独立核验。

## 0. 基线与范围（P0 开工时记录）

| 项 | 值 |
| --- | --- |
| 分支 | `cleanup/d0-redundancy` |
| 起始 HEAD | `c3fcbb7de970eeb5bd145e91df10aae61e80ae52`（与方案一致） |
| 仓库版本 | 开工时 `package.json` 为 `1.0.28`；会话进行中由**并行架构优化线**改为 `1.0.29`（见 §0.2，与本计划无关） |
| 运行环境 | Windows，Node.js v24.20.0，npm 11.19.0，PowerShell 7 |
| 工作树 | 开工时 99 个已跟踪文件被修改、20 项未跟踪（主要为并行架构优化线与界面批次）；本计划全程不提交、不 install:desktop |
| 本轮新增文件 | `test/helpers/ai-tool-harness.mjs`、`test/ai-tool-baseline.test.mjs`、`test/fixtures/ai-tool-baseline.v1.json`、`test/ai-target-fidelity.test.mjs`、`test/ai-catalog-fidelity.test.mjs`、`test/ai-pagination-fidelity.test.mjs`、`test/ai-error-guidance.test.mjs`、`test/ai-sql-command.test.mjs`、`src/host/ai-v2-target.ts`、`src/host/ai-tools-v2.ts`、`src/host/ai-tools-v2-sources.ts`、`src/host/data-sources/redis/ai-actions.ts`、`src/host/data-sources/kafka/ai-actions.ts`、`src/host/data-sources/nacos/ai-actions.ts`、`test/ai-v2-sql-contract.test.mjs`、`test/ai-v2-cross-source.test.mjs`、`test/ai-v2-target-attribution.test.mjs`、`test/ai-v2-approval-race.test.mjs`、`test/ai-v2-arg-validation.test.mjs`、`test/ai-v2-next-contract.test.mjs`、`test/ai-v2-partial-history.test.mjs`、`test/ai-v2-pagination-semantics.test.mjs`、`test/ai-v2-aux-tools.test.mjs`、`src/host/workset-capabilities.ts`、`src/host/workset-prepare.ts`、`test/workset-capabilities.test.mjs`、`test/workset-prepare.test.mjs`、本台账 |
| 本轮修改文件 | `src/host/ai-tool-registration.ts`、`src/host/ai-tool-contract.ts`、`src/host/ai-tools.ts`、`src/host/ai-tool-context.ts`、`src/host/connection-service.ts`、`src/host/write-approval.ts`、`src/host/sql-catalog-operation.ts`、`src/host/redis-ai-tools.ts`、`src/host/data-sources/kafka/ai-tools.ts`、`src/host/data-sources/nacos/ai-tools.ts`、`test/fixtures/database-worker.mjs`、`test/helpers/ai-tool-harness.mjs`、`test/catalog-notes.test.mjs`、`test/ai-catalog-fidelity.test.mjs`、`test/ai-error-guidance.test.mjs`、`test/review-fix-2026-11-26.test.mjs`、`test/ai-v2-sql-contract.test.mjs` |
| 本轮未触碰 | 连接弹窗相关（AGENTS.md §0）、宿主对接层 `register.ts` 的路由与认证、`src/client/**`、`package.json`、`docs/` 下既有 6 份设计稿 |

未提交，定位本批改动的方式：`git diff -- src/host test`，加上 §0 表格里列出的新增文件与唯一改动的夹具 `test/fixtures/database-worker.mjs`。

### 0.1 复用而非重写的既有能力

方案第 1 节要求复用已落地的源端口。本轮全部走既有接口，未新建框架、未加依赖、未加运行时开关：

- 路由与登录：`src/host/ai-tool-registration.ts`（`aiToolRegistration`）
- 目标解析：`src/host/ai-connection-resolve.ts`（`resolveAiConnection`）
- 统一回执/失败信封：`src/host/ai-tool-contract.ts`
- 目录投影：`src/host/sql-catalog-operation.ts`（`prepareCatalogTool`）
- 受控 Worker：`test/fixtures/database-worker.mjs`

### 0.2 与并行架构优化线的关系

`package.json` 的 `1.0.28 → 1.0.29`、`lib/maintenance-{cache,plans,ddl}.mjs` 的发布清单、`docs/plans/README.md` 的入口登记由并行线产生，本计划未改动它们，沿用不覆盖。本计划改的 5 个产品/夹具文件与并行线的文件集合无交集。

### 0.3 开工前后的既有失败

以下失败与本计划修改的文件无交集，**不算**本轮基线通过，也未在本轮修复：

| 失败项 | 原因 | 归属 |
| --- | --- | --- |
| `test/catalog-refresh-scope.test.mjs:71`、`test/maintenance-ui.test.mjs:28`、`test/query-detail-layout.test.mjs:48` | 并行台账（`architecture-optimization-progress.md` 阶段 2）已记录：检查的是本计划未修改的 `cell-detail-viewer.tsx` 与 `results.tsx` | 界面批次 |
| `test/maintenance-ui.test.mjs` 另两项（`maintenance reason hides…`、`maintenance action buttons…`） | A3 批次期间并行线继续修改 `src/client/**`（同期 `object-workspace.tsx` 出现未定义符号的既有类型错误），两项断言随源码变化失败；本计划未触碰 `src/client/**` | 并行架构优化线/界面批次 |
| `npm run docs:check` | `README.md` / `README.zh.md` 的「本次更新」仍写 1.0.27，而并行线已把 `package.json` 改成 1.0.30 | 并行架构优化线的版本对齐 |

## 1. P0 基线

### 1.1 交付物

| 文件 | 作用 |
| --- | --- |
| `test/helpers/ai-tool-harness.mjs` | **真实注册包装层 + 受控服务**。`createSurface()` 用真实 `aiToolRegistration` 与四个源真实注册模块，只把 `ConnectionService` 换成可记账的替身；`createRealHost()` 用真实 `ConnectionService` + 受控 Worker。分开计量：工具调用次数、Host 派发次数与参数、驱动实际收到的请求 |
| `test/fixtures/ai-tool-baseline.v1.json` | 24 个工具的模型可见定义快照（名称、描述、描述字节、schema 字节、输出类型、路由类型、条件连接判定、逐参数类型/必填/枚举/描述字节） |
| `test/ai-tool-baseline.test.mjs` | 9 项基线断言：定义逐项一致、注册组唯一、7 方言默认目标、跨源边界、本地工具零派发、省略连接的选取规则、代次过期、真实 Worker 路径的派发/驱动/记录三计数 |
| `test/fixtures/database-worker.mjs` | 新增两处**测试专用**能力：`DSH_DB_WORKER_DISPATCH_LOG` 环境变量驱动的请求打点；单语句缺列回执带 MySQL `errno=1054`。不设环境变量、不发缺列语句时行为与原来一致 |

为什么打点走环境变量：实测 Node 24 的 Worker 里 `import.meta.url` **会丢掉查询串**，原有的 `?marker=` 写法在 Worker 内取不到值，因此不能用 URL 参数传打点路径。

### 1.2 24 个工具的注册面（摘自 `ai-tool-baseline.v1.json`）

字节数为模型可见定义（name+description+parameters）的 UTF-8 长度。

| 工具 | 路由 | 条件连接 | 必填参数 | schema 字节 |
| --- | --- | --- | --- | --- |
| `database_status` | local | — | — | 389 |
| `database_import_connections` | local | — | `connections` | 1055 |
| `database_catalog` | sql | 否 | `kind` | 1174 |
| `database_execute_sql` | sql | 是（仅当 `sql` 非空） | — | 1523 |
| `database_history` | local | — | — | 548 |
| `database_templates` | local | — | `action` | 407 |
| `redis_status` | local | — | — | 147 |
| `redis_key` | redis | 否 | `action` | 891 |
| `redis_execute` | redis | 否 | `command` | 537 |
| `kafka_status` | local | — | — | 159 |
| `kafka_topics` | kafka | 否 | `action` | 1036 |
| `kafka_peek` | kafka | 否 | `topic, partition, from` | 702 |
| `kafka_groups` | kafka | 否 | `action` | 906 |
| `kafka_scan` | kafka | 否 | `topic, partitions` | 1372 |
| `kafka_produce` | kafka | 否 | `topic` | 1075 |
| `kafka_produce_batch` | kafka | 否 | `topic, messages` | 625 |
| `kafka_tombstone` | kafka | 否 | `topic` | 721 |
| `kafka_create_topic` | kafka | 否 | `topic, partitions, replicationFactor, cleanupPolicy` | 570 |
| `kafka_set_group_offsets` | kafka | 否 | `groupId, topic, expected` | 997 |
| `nacos_status` | local | — | — | 147 |
| `nacos_namespaces` | nacos | 否 | — | 356 |
| `nacos_config` | nacos | 否 | `action, namespaceId` | 1011 |
| `nacos_config_write` | nacos | 否 | `action, namespaceId, group, dataId` | 1678 |
| `nacos_services` | nacos | 否 | `action, namespaceId` | 1041 |

- 注册数 24，重名 0；四个注册组 `sql/redis/kafka/nacos` 各只注册一次，覆盖 10 个数据源 id。
- `database_execute_sql` 是唯一「按参数决定是否连接」的工具：`requiresConnection` 对 `{}`、`{sql:''}` 为 false，对 `{sql:'SELECT 1'}` 为 true（基线快照固化了这个三元组）。
- 条件必填（如 `kind=table` 要 `table`、`nacos_config action=get` 要 `group/dataId`）不在 schema 里表达，由工具体在本地校验——基线只记录 schema，条件部分见各源代码。

### 1.3 七个 SQL 方言与 Redis/Kafka/Nacos 的差异

用受控服务逐个方言实测（`ai-tool-baseline.test.mjs` 的「7 方言」与「方言默认目标」两项）。

| 方言 | 未声明 schema 时的默认目标 | 来源 |
| --- | --- | --- |
| `mysql` | 连接 `database`（示例 `app`） | 连接当前库 |
| `oceanbase-mysql` | 同上 | 与 MySQL 同源 |
| `oracle` | 登录身份（示例 `reader`），**不是** Service Name | `settings.username` |
| `oceanbase-oracle` | 连接 `database`（示例 `app`） | 连接库 |
| `sqlite` | `main` | 方言固定 |
| `sqlserver` | `dbo` | 方言固定 |
| `postgresql` | 连接 `database`（示例 `app`） | 连接库 |

四个族的差异（同一套注册包装层下的实测）：

| 项 | SQL | Redis | Kafka | Nacos |
| --- | --- | --- | --- | --- |
| 工具数 | 6 | 3 | 10 | 5 |
| 家族路由 | `sql` 覆盖 7 方言 | `dialect=redis` | `dialect=kafka` | `dialect=nacos` |
| 派发通道 | `executeCatalogTool` / `runSharedQuery` | `executeRedisReadTool` / `executeText` | `updateExecutionDocument` + `executeText` | `sourceNative` |
| 是否写执行文档 | 目录读不写，执行写 | 仅 `redis_execute` 写 | 全部先写文档再执行 | 不写 |
| 写完的守卫 | 控制权（`controller='ai'`） | 同左 | 同左 + 修订号断言 | 只读锁 + 环境分级 |
| 只读边界 | UAT/PVT 只读（`canAiWrite`） | 仅 SIT 开放任意命令 | 写操作仅 SIT | 写配置仅 SIT |
| 分页信号 | `more`（offset 续页）/ `truncated`（行数上限） | `cursor` + `complete` | `nextCursor` | `pageNo/pageSize/total` |

### 1.4 已有使用方（改名/换名时必须同步的位置）

| 位置 | 用途 |
| --- | --- |
| `src/index.ts:91-106` | `OWNS_TOOL` 前缀判定 + 按 schema 里是否有 `connectionId` 过滤工作集工具 |
| `src/index.ts:109-156` | `WORKSET_FIELDS` 硬编码 `database_catalog` / `database_execute_sql` 与 `schema/limit/publish/brief` 四个字段 |
| `src/host/ai-connection-resolve.ts:44-49` | `STATUS_TOOL`：家族 → 状态工具名 |
| `src/host/ai-tool-contract.ts:24-33` | `statusToolFor` / `catalogToolFor` 前缀推导失败建议目标 |
| `src/host/ai-tool-guides.ts:4-52` | 指南 topic 与旧名别名表 |
| `src/host/register.ts:468` | `writeApproval` 的 `toolName='database_execute_sql'`（审批显示名） |
| `src/host/local-ai-operation.ts:6` | `LocalToolOperation` 联合类型（`database_import_connections` / `database_templates` / `database_read_collab`） |
| `src/host/sql-catalog-operation.ts:96` | 执行记录的 `operation='database_catalog'` |
| `src/host/connection-service.ts:383` | `inferExecutionType('database_execute_sql')` |
| `src/host/data-sources/redis/read-operation.ts:7-21` | `redis_keys` / `redis_value` 走 `redis-scan` / `redis-key` |
| `src/host/data-sources/kafka/ai-tools.ts:126` | 执行记录 `operation='kafka_status'` |
| `src/client/index.tsx:97-100` | 对话内结果卡只接管 `database_execute_sql` |
| `src/client/ai-result-card.tsx:2` | 卡片绑定同上 |
| `src/client/kafka/history-view.tsx:8,13`、`src/client/redis/history.ts:5` | 历史记录按 `operation` 渲染 |

结论：**工具名同时承担「模型可见名」「执行记录 operation 键」「卡片绑定键」「工作集字段归属」四种角色**。方案第 2 节要求的「禁止全仓字符串替换」在本仓库成立——改名必须区分这四种用途。

### 1.5 P0 验证记录

| 命令 | 结果 |
| --- | --- |
| `node --experimental-strip-types --test test/ai-tool-baseline.test.mjs` | 9 / 9 通过 |
| 变异验证：在 `database_status` 描述末尾加一个字符 | 定义快照断言变红（1 失败） |
| 还原后复跑 | 9 / 9 重新通过 |
| `npm run typecheck` | 通过（Host + Client） |

## 2. B1–B4 缺陷

每项都先写复现测试、确认在修复前变红，再改实现，最后做反向变异。四个新增测试文件共 17 项断言。

### 2.1 B1 目标丢失

**旧行为（复现前实测）**：A、B 两个同名 MySQL 连接都指向 `app`，B 为最近活跃。明确 `connectionId=A` 查 `app.records` 结构，回执的 `next` 只有 `{kind, schema, table, detailScope}`；照抄执行后落到 B。缺列报错给出的目录建议同样不带目标。

**根因**：注册层 `settle` 把**调用方原始参数**交给 `aiToolResult` / `aiToolFailure`，而目标是在 `tool.execute` 之前由路由层注入到**派发参数**里的。契约层拿不到解析结果，所有派生建议都丢了目标。

**修复**（`src/host/ai-tool-registration.ts`、`src/host/ai-tool-contract.ts`、`src/host/sql-catalog-operation.ts`、`src/host/ai-tools.ts`）：

1. `settle` 改为记录派发时的 `effective` 参数，成功与失败两条路径都用它生成信封。实现细节：必须 `await run(...)` 之后才读 `effective`——参数求值顺序是从左到右，先读会拿到未注入的原始 args（本轮实际踩到过一次，由 B3 用例暴露）。
2. `failureNext` 新增 `pinnedTarget()`，`missing-column` / `missing-table` 两条定向建议带上 `connectionId/generation`。
3. `prepareCatalogTool` 的表详情 `next` 与 `CATALOG_UNAVAILABLE` 的 `next` 带上已解析目标。
4. `catalogInsteadOfSql` 改为在目标解析之后调用（解析不派发，只读 refs），建议因此能钉住同一条连接。

**验证**：`test/ai-target-fidelity.test.mjs` 4 项——表结构建议钉住 A 且两条执行记录都是 A；缺列建议钉住 A；换代后照抄旧建议被拒且不新增执行记录；SHOW TABLES 建议钉住 A。

**回滚范围**：上述 4 个文件的 next/信封生成部分；测试文件独立。

### 2.2 B2 目录失真

**旧行为**：① SQLite/PG/SQLServer 把主键标记放在列的 `key` 上，AI 精简回执只读 `columnKey` → 主键在模型眼里消失；② 上层 `primaryKeys` 完全不进 AI 回执；③ 命中落盘快照时网关返回的 `stale` 在 AI 投影中被丢弃，模型把过期快照当实时结果。

**修复**（`src/host/sql-catalog-operation.ts`）：列的主键归一为 `columnKey ?? key`；`primaryKeys` 在精简与完整两条出口都透传（非空才出现）；`stale` 提取到 `kind` 分支之前，表详情与列表两条出口都带。

**验证**：`test/ai-catalog-fidelity.test.mjs` 3 项——SQLite 形状的目录结果里列主键与 `primaryKeys` 都在，实时结果不带 `stale`；真实 Worker 重连后命落盘快照，AI 回执出现 `stale:true` 且 `source` 与实时结果一致；MySQL 的 `brief=false` 与 `detailScope=definition` 分别可用（不再落回精简回执）。

**反向变异**：把 `columnKey ?? key` 改回 `columnKey`、去掉列表出口的 `staleness` → 2 项变红；还原后复绿，并回归 `catalog-notes.test.mjs` 全绿。

### 2.3 B3 错误续页

**旧行为**：Redis 首次 SCAN 返回 `keys: [] / cursor: '23' / complete: false` 时，统一出口只认 `nextCursor` / `more` / `truncated`，于是给出「把 limit 翻倍」的 SQL 式建议——Redis 没有 limit 语义，续页参数完全错。Nacos 按 `pageNo/pageSize/total` 分页但三个字段都不参与续页判断，第一页 1 条、总数 3 时不给下一页。

**修复**（`src/host/ai-tool-contract.ts`）：把续页拆成三种真实语义——游标（Kafka `nextCursor`、Redis 自身 `cursor`，空页也看游标、`complete=true` 或游标归零才停）、页码（Nacos 用 `total > pageNo*pageSize`）、offset / 行数上限（仅 SQL）。`resultMeta.reasons` 相应新增 `cursor` / `page`，`truncated` 因此能表达「本页成功但全集不完整」。行数上限建议只对 `database_*` 生成，Redis/Kafka/Nacos 不再被建议 `limit`。

**验证**：`test/ai-pagination-fidelity.test.mjs` 6 项——Redis 空页给 `cursor:23` 且跟随后驱动真的收到 23、原 `match` 与目标都保留；游标归零不产生续页；Nacos 第一页 1/3 给 `pageNo:2` 且沿用 `pageSize`、跟随后驱动收到 `pageNo=2`；Nacos 单页不产生续页；Kafka `nextCursor` 照抄（对照组）；SQL 截断仍给 `limit` 且不含游标/页码。

**反向变异**：把 Redis 游标条件置 `false`、Nacos 页判断置 `false` → 2 项变红；还原后复绿。

**回归风险已核对**：`resultMeta.reasons` 对 Kafka `nextCursor` 仍只报 `nextCursor`（不重复报 `cursor`），断言 `['complete=false','nextCursor']` 保持原样。

### 2.4 B4 错误引导

**旧行为**：`SHOW TABLES` 与 `SHOW DATABASES` 共用一条建议（都指向 `kind=schemas`），列表场景拿到的是库清单；`DESC` 不解析表名，只让人「自己补 schema 与 table」；`information_schema` 只覆盖 `tables/columns/schemata` 三个词，`pg_catalog.*` 与 `sys.*` 完全没拦。

**修复**（`src/host/ai-tools.ts`）：`catalogInsteadOfSql` 拆成三条定向建议——`SHOW TABLES` → `kind=tables` + 连接默认 schema；`SHOW DATABASES/SCHEMAS` → `kind=schemas`；`SHOW COLUMNS` / `DESC` / `FROM information_schema.`、`FROM pg_catalog.`、`FROM sys.` → `kind=table`，`DESC a.b` 直接解析出 `schema=a, table=b`。所有建议都带连接默认 schema 与已解析目标。

**边界（按要求不扩大）**：只在 `FROM` 后接系统目录时判定，不做关键词级拦截。`SELECT * FROM sysconfig`、`WHERE note='information_schema'`、`SELECT * FROM app.records` 都实测正常执行。

**验证**：`test/ai-error-guidance.test.mjs` 4 项——SHOW TABLES/DATABASES 分流且零派发；DESC 与 SHOW FULL COLUMNS 解析表名；MySQL 的 `information_schema` 与 PG 的 `pg_catalog`/`sys` 分别引导且目标正确；三条业务 SQL 不被误拦、各派发一次。

**反向变异**：把 `kind:'tables'` 改回 `'schemas'`、从正则里去掉 `pg_catalog`/`sys` → 2 项变红；还原后复绿。

## 3. R1 分离可复用处理函数

**目标（方案 §7 R1）**：按现有模块拆出可复用业务动作与参数转换，保持窄端口；认证、登录、CAS、队列、取消、审计、审批、记录、受控输出等原链路不动；单次调用只解析和执行一次。

**做法**：只动 `src/host/ai-tools.ts`，把 `database_execute_sql` 的三条处理路径抽成可独立调用的函数，v1 工具退化成 3 行转发。不新建文件、不新建端口层、不改 `SqlAiPort`、不动路由与认证。

| 新导出 | 职责 | 复用方 |
| --- | --- | --- |
| `runSqlCommand(deps, execution, args)` | 执行（含多语句、写审批、审计、脱敏、文件交付、判据回写） | v1 `database_execute_sql`；v2 `db_execute` |
| `readEditorTabs(deps, execution)` | 读查询页页签，零数据库请求 | v1 `action=read&scope=tabs`；v2 `db_editor` |
| `readEditorCurrent(deps, args)` | 读工作台当前语句，空文档返回 `empty` | v1 `action=read`；v2 `db_editor` |
| `editorViewsOf(service)` | 编辑器视图（只读连接列表与文档） | 上述两处 |
| `SqlCommandDeps` / `SqlToolArgs` | 窄依赖与参数面 | 同上 |

**为什么必须抽出来**：方案 §2 禁止「新工具再经宿主调用一次旧工具」。v2 的 `db_execute` 若不共用这条写路径，就得复制审批/审计/脱敏/文件交付/判据五段逻辑，风险远大于抽取。

**行为保持的验证**：

| 检查 | 结果 |
| --- | --- |
| `test/ai-sql-command.test.mjs`（新增 5 项） | 直调 `runSqlCommand` 一次解析一次派发、零登录（登录仍归路由层）；目录纠正与显式 schema 语义不变；`readEditorTabs` / `readEditorCurrent` 零派发；空文档返回 `empty`；多候选时处理函数自己不做默认选择 |
| `test/database-ai.test.mjs`（34 项，v1 全链路） | 全通过：SIT 写入、schema 推导、Oracle 登录身份、只读环境、history、多语句部分成功、expect 判据、取消与接管、文件交付 |
| `ai-write-audit` / `write-approval*` / `database-result-file-delivery` / `expect` / `execution-target` | 全通过 |
| 全量 `test/*.test.mjs` | 见 §5 的全量记录 |
| 反向变异 | 抽取是纯移动，未做变异；等价性由上述 v1 用例覆盖（同一批用例在抽取前后都跑过） |

**回滚范围**：只回滚 `src/host/ai-tools.ts` 的抽取段与 3 行转发，`test/ai-sql-command.test.mjs` 一并删除即可回到抽取前状态。

## 4. A1 v2 目标与契约（两批：只读五入口 + execute/history）

**目标（方案 §7 A1）**：新增 v2 操作定义、参数校验、目标判定、能力描述与分页出口。已落地 7 个 SQL 入口：`db_status`、`db_list`、`db_describe`、`db_read`、`db_execute`、`db_editor`、`db_history`。**不触发正式切换**：v2 只在测试装配入口注册，生产注册仍是 v1 的 24 个工具。

| 文件 | 作用 |
| --- | --- |
| `src/host/ai-v2-target.ts` | 目标判定一次完成：家族/环境收窄 → 显式 `connectionId` → 显式 `target` 名称 → 范围内唯一候选。失败码 `AMBIGUOUS_TARGET` / `TARGET_NOT_FOUND` / `TARGET_CONFLICT` / `CONNECTION_STALE` / `INVALID_ARGUMENTS`；离线目标沿用按需登录 |
| `src/host/ai-tools-v2.ts` | 7 个候选入口与能力声明。`db_read`/`db_execute` 复用 `runSqlCommand` 写路径，`db_editor` 复用 `readEditorCurrent`/`readEditorTabs`，`db_history` 复用 `runHistoryQuery` |
| `src/host/ai-tools.ts` | 把 `database_history` 的处理体抽成 `runHistoryQuery(executions, session, args)`，v1 退化为 3 行转发（行为保持） |
| `test/ai-v2-sql-contract.test.mjs` | 17 项契约用例（目标判定、派发/登录计数、列匹配、方言、编辑器、执行、历史） |
| `test/helpers/ai-tool-harness.mjs` | `createSurface` 新增 `extras`：候选工具只在测试装配注册，生产注册链不感知 |
| `src/host/ai-tool-contract.ts` | 失败建议与截断续页识别 v2 名称：`db_*` → `db_status`/`db_describe`/`db_list`；`db_execute` 的 `command` 参与缺表猜测与 `attempt` 回执（仅 `db_*` 家族，不影响 `redis_execute` 的 command） |

**与 v1 的行为差别（本批要交付的语义）**

1. 候选工具路由标记 `local` 而不是 `connection`：目标判定要按名称选目标并区分「多候选/不存在/显式冲突」，交给 connection 路由会先按家族默认目标登录一次并可能落到另一条连接。已在线目标零登录（v1 目录工具每次 `ensureAiConnection`）。
2. 省略目标只在范围内唯一候选上自动选中；多候选一律 `AMBIGUOUS_TARGET`（v1 会退回 lastActive）。最近活动项只在候选表里作为提示，不决定跨连接执行。
3. `db_read` 只生成一条只读 SQL：`columns` 先按目录元数据精确匹配（全等优先，其次唯一大小写不敏感命中），`orderBy` 只允许一项 asc/desc，`limit` 上限 500；语句按方言引用与分页生成。**不剥 `OFFSET 0`**：SQL Server 的 `FETCH NEXT` 必须依附 OFFSET 子句，剥掉会生成非法语句（本批实际踩到并由方言用例拦住）。查询仍走 `runSqlCommand`，控制权/权限/锁/脱敏/文件交付/执行记录不变；`publish=model`，不覆盖用户 SQL。
4. `db_execute` 只接受 `command`：带 `sql`/`action`/`scope` 直接 `MIXED_PARAMS` 拒绝，执行仍走 `runSqlCommand`（审批/审计/脱敏/文件交付/判据/执行记录不变）。失败回执的 `attempt` 用 `command` 作为载荷，能区分「没发」与「库拒绝」。
5. `db_editor` 拒绝 `sql`/`command` 混参（`MIXED_PARAMS`）；离线目标不触发登录；全程零数据库请求，空文档返回 `empty`。
6. 目录/执行回执里的 v1 建议（`database_catalog` + `table`、`database_execute_sql` + `sql`、`database_status`）改写为 v2 工具与字段，避免照抄后落到 v1 工具或无效参数。

**验证记录**

| 命令 / 动作 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test test/ai-v2-sql-contract.test.mjs` | 17 / 17 通过 |
| 同文件 + `ai-sql-command` + `database-ai` + P0/B1–B4 六个文件 | 105 / 105 通过，0 失败 |
| `npm run typecheck` | 通过（Host + Client） |
| `npm run build` | 通过（Host ESM、Client factory、preview、standalone） |
| `npm run style:build:check` | 通过（本批未改样式） |
| 反向变异：把「多候选」改成按列表顺序取第一个 | `AMBIGUOUS_TARGET` 用例变红（12/13，当时为 13 项），还原后复绿 |
| 全量 `node --experimental-strip-types --test --test-concurrency=1 test/*.test.mjs`（只读五入口完成后） | 2700 项：2696 通过 / 4 失败。其中 3 项是 §0.3 已记录的界面批次既有失败（`catalog-refresh-scope:71`、`maintenance-ui:28`、`query-detail-layout:48`）；第 4 项 `knowledge-sql-transport.test.mjs:84` 是 10s 超时，单跑该文件 10/10 通过，判定为全量串跑负载下的计时抖动（未定位到具体干扰源，未掩盖） |
| 全量重跑（`db_execute`/`db_history` 落地后） | 2704 项：2701 通过 / 3 失败，失败集正好是 §0.3 的三项既有界面批次；上一轮的 `knowledge-sql-transport` 超时未复现 |
| 真实数据库方言实连、真实模型会话首选命中 | `NOT_RUN`（与 §6 同一口径） |

**回滚范围**：删除 `src/host/ai-v2-target.ts`、`src/host/ai-tools-v2.ts`、`test/ai-v2-sql-contract.test.mjs`，还原 harness 的 `extras` 参数、`ai-tool-contract.ts` 的 v2 分支与 `ai-tools.ts` 的 `runHistoryQuery` 抽取即可回到 A1 之前；生产注册与本批无交集。

**本批明确不做**：Redis/Kafka/Nacos 的 kind（A2）、工作集 fields 与 prepare（A3）、工具改名与结果卡绑定（A4）。`db_read` 单次调用的 `attempt` 仍缺（外层参数没有 SQL 文本，生成语句在函数内部），需要时可在 `db_read` 内把生成语句附到错误对象再交给统一信封。

## 4.1 A2 跨源接入（四个高频入口，第一批）

**目标（方案 §7 A2）**：让 `db_list`/`db_describe`/`db_read`/`db_execute` 按 `kind` 跨 Redis/Kafka/Nacos 分派，保留各源原有语义与专属边界；每族可独立撤回，v1 对照入口不删除。

**旧行为 → 本批**

| 旧入口 | v1 行为（本批不改） | v2 公共入口（本批新增） |
| --- | --- | --- |
| `redis_key` / `redis_execute` | `action=scan/read`；SCAN 游标、类型、TTL、二进制展示往返；命令仅 SIT、写审批、控制权、审计 | `db_list kind=key`、`db_read kind=key`、`db_execute kind=redis`。**不提供 describe key**：没有独立元数据动作，看 TTL 不得隐式拉大值 |
| `kafka_topics` / `kafka_groups` / `kafka_peek` | action 枚举；受控命令文本；`nextCursor`；PEEK 的 `partition/from/offset/limit` | `db_list kind=topic/group`（`kind=group` 带 `topic` 反查该 Topic 的消费组，`kind=topic` 带 `groupId` 反查组关联的 Topic）、`db_describe kind=topic/group`、`db_read kind=topic`。写操作仍只在五个专属工具，公共入口不扩 AI 动作范围 |
| `nacos_config` / `nacos_services` | `search/get/history/listeners` 与 `search/detail`；MD5、正文保护、实例分页 | `db_list kind=config/config_version/service/namespace`、`db_describe kind=config/service`、`db_read kind=config/config_version`。写配置仍走 `nacos_config_write` |

**实现**（全部复用既有受控链路，不新增框架/依赖）

| 文件 | 作用 |
| --- | --- |
| `src/host/data-sources/{redis,kafka,nacos}/ai-actions.ts` | 从 v1 工具抽出的执行体：控制权、只读锁、环境分级、写审批、审计、命令再解析、文档修订校验、Redis 二进制展示。v1 工具改为解析目标后转发，行为保持 |
| `src/host/ai-tools-v2-sources.ts` | `kind → 家族` 与每种入口支持的种类；`precheckSourceArgs`（解析目标后、按需登录前校验缺参与互斥）；续页按真实返回生成：Redis `complete/cursor` 与成员游标/列表下标、Kafka `nextCursor` 与 PEEK 位点、Nacos `total/pageNo` |
| `src/host/ai-tools-v2.ts` | 公共入口改为按 `kind` 分派；`db_execute` 的 `kind` 默认 `command`，`kind=redis` 拒绝 SQL 专属参数；能力声明改为 `families` + 逐入口 kinds |

**参数约定**：目标对象统一 `name`；`search` 保留来源语义（SQL 名称、Redis MATCH、Kafka 名称）；Kafka 的字符串 offset 与 Redis 的整数下标共用 `offset`，外部用 `oneOf(string, integer)` 表达、内部按 kind 校验；Nacos `namespaceId` 允许 `public` 或空字符串。`rejectV2Args` 仍逐工具拒绝无关参数。

**验证记录**

| 命令 / 动作 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test test/ai-v2-cross-source.test.mjs` | 16 / 16 通过（Redis 空页游标、类型/TTL、列表下标；Kafka nextCursor、lag、PEEK 位点、Topic↔消费组关联；Nacos 分页与历史版本；跨家族误用、跨 kind 无关参数、SIT/UAT 命令、登录前缺参） |
| 同文件 + `ai-v2-sql-contract` | 33 / 33 通过（跨源 16 + SQL 17） |
| 同文件 + `ai-v2-sql-contract` + `redis-target` + `kafka-ai` + `nacos-ai` + `ai-tool-baseline` | 95 / 95 通过，0 失败（跨源 16 + SQL 17 + v1 三源与 24 工具基线 62） |
| `npm run typecheck` | 通过（Host + Client） |
| `npm test`（全量） | 2720 项：2717 通过 / 3 失败，失败集仍是 §0.3 的三项既有界面批次；本批 16 项新增全部通过 |
| `npm run build` | 通过（Host ESM、Client factory、preview、standalone） |
| `npm run style:build:check` | 通过（本批未改样式） |
| 反向变异：删掉 `redisScanNext` 的续页返回 | `db_list kind=key` 空页游标用例变红（当时 13/14），还原后复绿 |
| 真实 Redis/Kafka/Nacos 实例与真实模型会话 | `NOT_RUN`（与 §6 同一口径） |

**回滚范围**：删除 `src/host/ai-tools-v2-sources.ts` 与三个 `ai-actions.ts`，并把 `redis-ai-tools.ts`、`kafka/ai-tools.ts`、`nacos/ai-tools.ts` 恢复为内联执行体、`ai-tools-v2.ts` 去掉跨源分支即可回到 A1 的批次；生产注册仍是 v1，未受影响。只撤单族时，从 `KIND_FAMILY` 与 `V2_SOURCE_KINDS` 移除该族种类即可，对应 `ai-actions.ts` 仍被 v1 使用，不留死代码。

**已知边界（未掩盖）**

1. 跨源种类在目标解析后、登录前先跑 `precheckSourceArgs`（缺参、互斥、每 kind 无关字段）；取值语义（页码范围、offset 格式等）在适配器内二次校验，因此「取值非法 + 离线目标」仍会先登录一次再失败。现有用例覆盖「缺参 / 跨家族误用 / 跨 kind 无关参数 → 零登录」。
2. Redis Key 不提供 describe；`db_describe kind=key` 返回 `UNSUPPORTED_KIND`，因为源侧没有单独的元数据动作。
3. Kafka 的 PEEK 续页由最后一条消息 offset + 1 推进；`complete=false` 且没有消息时只回 `continuation: unavailable`，不给会重读同一页的 next。
4. `db_templates`、`db_import` 与六个专属入口尚未进入 v2 注册面，留待 A2 第二批与 A4。

## 4.2 A1/A2 第一批验收修复（F1，按验收报告逐项）

**触发**：Codex 静态验收结论「暂不通过」。本批不新增工具，只修目标约束、回执目标、next 参数、跨源校验、资源范围与执行回执。§4/§4.1 的计数是各批完成时的快照，本批之后以本节为准。

| 验收问题 | 修复 | 证据（定向用例） |
| --- | --- | --- |
| 1 严重：无明确目标也能写入 | `db_execute` 先解析目标（不登录），用 `sqlTextWrites` / `isRedisReadOnlyCommand` 判定；写入无显式 `connectionId/target` 返回 `TARGET_REQUIRED`，零登录零派发。只读语句仍允许唯一候选自动选中 | `ai-v2-cross-source`：SQL INSERT 无目标拒绝、SELECT 允许；Redis SET 拒绝、GET 允许 |
| 2 严重：SQL next 可能换连接 | 新增 `pinReceipt`：成功/失败/分页的 `next` 统一补 `connectionId+generation`；`runSqlCommand` 抛错时把目标挂到 `error.aiTarget`，`aiToolResult`/`normalizeFailureRecord` 用 `record.target` 或 `aiTarget` 重算 args | `db_read` 截断 next、`db_execute` 缺列失败 next 均断言钉住 `sql-a/gen-a` |
| 3 高：`detailScope` 未转 `detail` | `rewriteV2Next` 增加 `detailScope → detail`，提示文案改成 v2 字段；`brief=false` 的提示不再出现 | `db_describe` 测试照抄 next 二次调用，断言派发 `detailScope: 'definition'` |
| 4 高：Kafka 翻页丢筛选 | 关联分页保留 `topic`/`groupId`；测试第二次实际派发并断言命令仍为 `TOPIC_GROUPS "order-events" CURSOR 50` | 同文件「反查 Topic 的消费组并沿用同一筛选条件」 |
| 5 高：跨源校验不完整 | 每「工具+kind」独立字段白名单；缺参、互斥、Kafka `limit` 超限、Nacos `pageSize` 超限、Kafka 关联混 `search`、SQL 读表/看结构带跨源字段，全部在登录前拒绝；`kind=namespace` 不再要求 `namespaceId` | 缺 topic 的 lag、缺 timestamp、跨 kind 无关参数、SQL+partition、关联+search、离线目标的非法分页 |
| 6 高：Redis 逻辑 DB 未固定 | 回执与续页携带实际 `database`；DB 变化时旧游标返回 `RESOURCE_SCOPE_CHANGED`，不自动切库 | 「逻辑 DB 变化时拒绝旧游标」断言第二次零派发 |
| 7 高：失败回执误报已执行 | `attemptForFailure` 对 `db_execute(kind=redis)` 用 Redis 形态且本地拒绝 `sent=false/layer=validate`；UAT/只读锁改为登录前返回结构化回执 | 「UAT 拒绝」断言 `attempt.sent=false`、`layer=validate`、预览含命令 |
| 分页兜底 | `nextExample` 的 `more` 分支同时识别 `rows`（v1 Redis 列表）；非 SQL `db_read` 不再收到 LIMIT/WHERE 建议 | v1 `redis_key` read 的 next `offset=2` |
| Nacos 服务分页 | `pageNext` 缺 `record.pageNo` 时回落到本次 `args.pageNo` | 既有 Nacos 分页用例 + 跨源分页用例 |
| 目录精度 | 精简回执保留 `precision/scale/length`，`omitted` 不再包含它们 | `ai-catalog-fidelity` 新增 Oracle 形状用例；`catalog-notes` 同步断言 |
| 目录刷新 | `CatalogToolInput.refresh` 贯通目录请求；`db_list`/`db_describe` 新增 `refresh`；stale 回执追加一条钉住目标的刷新 next | `db_describe` refresh 透传；stale 回执断言 `next[0].args.refresh === true` |
| Redis Key | `db_read kind=key` 不对 Key 做 trim，首尾空格原样传给源层 | 「原样保留首尾空格」断言派发 Key 未变 |
| 假 next | `failureNext` 的 `validation` 指向 `db_status`，`syntax` 返回空数组（没有可照抄的下一步） | 定向契约用例全绿 |

**验证记录**

| 命令 / 动作 | 实际结果 |
| --- | --- |
| `npm run typecheck` | 通过（Host + Client） |
| `node --test test/ai-v2-cross-source.test.mjs` | 27 / 27 通过 |
| `node --test test/ai-v2-sql-contract.test.mjs` | 18 / 18 通过 |
| 上述两文件 + `ai-tool-contract` + `ai-sql-command` + `ai-error-guidance` + `ai-catalog-fidelity` + `catalog-notes` + `redis-target` + `kafka-ai` + `nacos-ai` | 142 / 142 通过 |
| `npm test`（全量） | 2736 项：2733 通过 / 3 失败，失败集仍是 §0.3 的三项既有界面批次 |
| 同轮另一次全量 | 出现 20+ 项 Redis 用例失败（含 5s 超时），`redis-target` 单文件 40/40 通过；与 §5.1 记录的跨用例/Worker 干扰同型，未作为本轮结论，也未掩盖 |
| `npm run build` | 通过（Host ESM、Client factory、preview、standalone） |
| `npm run style:build:check` | 通过 |
| 真实 Redis/Kafka/Nacos 实例、真实模型会话、宿主/Desktop | `NOT_RUN` |

**回滚范围**：按验收项独立撤回。目标约束在 `ai-tools-v2.ts` 的 `db_execute`；回执固定在 `pinReceipt` + `ai-tool-contract.ts` 的 `withResolvedTarget`/`aiTarget`；跨源校验在 `ai-tools-v2-sources.ts` 的 `KIND_ARGS`/`precheckSourceArgs`；Redis DB 在 `redisScope*`；目录精度与刷新在 `sql-catalog-operation.ts`。v1 生产注册未改。

**已知边界**

1. Redis 实际 DB 取自执行文档 `context.database`，缺省回落 `connection.database`；未复用 `redisExecution.normalizeContext` 的返回值，二者若未来分叉需以源层为准。
2. Kafka PEEK 续页仍按最后一条消息 offset + 1；无消息且不完整时只回 `continuation: unavailable`。
3. `db_templates`、`db_import` 与六个专属入口仍不在 v2 注册面（A2 第二批）。

## 4.3 A1/A2 第二轮验收修复（F2，按复验报告逐项）

**触发**：第二轮静态验收「F1 未完全通过」。本批不新增工具，只修目标来源、失败回执、next 契约、登录前校验、派发前拒绝与分页语义。

| 复验问题 | 修复 | 证据 |
| --- | --- | --- |
| 1 严重：空白 target 仍可能自动写入 | `resolveV2Target` 返回 `source: explicit | unique`；`db_execute` 只认 `explicit` 允许写入。空串/纯空格 target 归一化为唯一候选后照样拒绝 | 「空白 target 与唯一离线目标的写入」断言 `TARGET_REQUIRED`、零登录零派发 |
| 2 高：`db_read` 失败丢目标 | 抽出 `runSqlWithTarget`，`db_read`/`db_execute` 共用：异常挂 `aiTarget`，统一信封用 `record.target`/`aiTarget` 钉住 next 与 attempt | 「db_read 缺表后切换连接再执行 next」断言两次派发都落 `sql-a` |
| 3 高：部分失败建议不可执行 | 多语句部分失败的 next 改为 `database_history` + `executionId`；`rewriteV2Next` 映射为 `db_history`；`pinReceipt` 按工具契约补目标：`db_status` 用 `target`，`db_history` 不补连接字段 | 「部分执行失败的建议可直接调用」断言 next 形状并通过参数校验 |
| 4 高：校验分散/静默忽略 | 登录前补齐：SQL `db_read` 拒绝 offset、SQL `db_describe` 拒绝 Kafka/Nacos detail、`db_execute` 的 schema/limit 移到解析前、Redis offset、Nacos config_version pageSize、Kafka partition 上限 | 「登录前拒绝 SQL 专属与跨源参数」覆盖六项，均零登录零派发 |
| 5 高：接管/拒绝/取消误报已发送 | `toolOwner`、Redis/Kafka 接管、连接服务的 AI 接管、审批等待取消均抛结构化错误（`code/effect/phase`）；`failureCategory` 映射 permission-denied/connection-changed/cancelled，`aiToolFailure` 保留派发前 code | 「接管、审批拒绝或取消」断言三者 `attempt.sent=false`，审批拒绝保留 `POLICY_DENIED` |
| 6 中：刷新/上限/分页语义 | 刷新 next 保留当前 `offset`；stale 时刷新与续页建议并存；达到单次行数上限改为 `next: []` + `guidance`（不再原参数重跑）；v2 跨源续页统一 `hasMore`，分页类原因不再计入 `truncated` | 「stale 刷新保留分页位置」「达到上限不再重跑」「hasMore 区分续页与截断」 |

**验证记录**

| 命令 / 动作 | 实际结果 |
| --- | --- |
| `npm run typecheck` | 通过（Host + Client） |
| `node --test test/ai-v2-cross-source.test.mjs test/ai-v2-sql-contract.test.mjs test/ai-catalog-fidelity.test.mjs test/ai-tool-contract.test.mjs` | 80 / 80 通过 |
| 上述 + 注册/审批/审计/三源/分页/目标/错误引导共 13 个文件 | 156 / 156 通过 |
| `npm test`（全量） | 2744 项：2741 通过 / 3 失败，失败集仍是 §0.3 三项既有界面批次 |
| `npm run build` | 通过 |
| `npm run style:build:check` | 通过 |
| 真实实例、模型会话、宿主/Desktop | `NOT_RUN` |

**回滚范围**：目标来源回滚 `ai-v2-target.ts` 的 `source` 字段与 `ai-tools-v2.ts` 的写入判定；回执固定在 `pinReceipt`/`withResolvedTarget`/`runSqlWithTarget`；派发前拒绝在 `ai-tool-context.ts`、两份 `ai-actions.ts`、`connection-service.ts`、`write-approval.ts`；分页/刷新在 `sql-catalog-operation.ts` 与 `ai-tools-v2-sources.ts`。v1 生产注册不变。

**已知边界**

1. SQL 目录列表的 `more` 仍沿用既有 `truncated` 语义，未与跨源 `hasMore` 合并；跨源（Redis/Kafka/Nacos）已统一 `hasMore`。
2. 写入的「用户确认绑定」尚无工作集支持，当前只接受显式 `connectionId/target`，其余一律 `TARGET_REQUIRED`（对应 E2）。
3. 真实接管/审批/取消链路只做受控注入，未在运行中的宿主里复验。

## 4.4 F3 契约修复（按 F3 任务书六项）

**范围**：仍只有 7 个 v2 候选工具，生产注册保持 v1；未进入 A2 第二批/A3/A4。每项先补回归用例，再改实现。

| 编号 | 原因 | 修改位置 | 修复前证据（反向验证） | 修复后证据 | 实际派发 | 回归影响 | 回滚范围 | 未覆盖 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F3-01 目标归属 | `runSqlWithTarget` 只覆盖 `runSqlCommand`，目录、三源适配器与登录异常会丢目标；失败 JSON 也没有 target | `ai-tools-v2.ts` 的 `attachAiTarget`/`withV2Target` 包裹全部已解析目标的调用；`ai-tool-contract.ts` 失败信封写入 target | 去掉 `withV2Target` 的附加后 `ai-v2-target-attribution` 12/12 全红 | 12/12 通过：目录/元数据/执行/三源/登录/冻结异常均保留 target，next 钉住 A | 自动选中 A 后元数据失败：登录 0、业务 1；B 上线后照抄 next 仍派发 A；A 换代/删除时零派发 | v1 路由未改；仅新增 error 字段 | 撤回 `attachAiTarget` 与各调用包裹 | 真实宿主断线时序未复验 |
| F3-02 审批等待 | Redis 在审批前快照文档，审批后直接写入：接管、改文本、切 DB、重连都可能覆盖 | `redis/ai-actions.ts` 审批后重查取消、generation、controller、revision、DB；`write-approval.ts` 区分取消与审批故障；`redis/kafka ai-actions` 包装审批异常 | 去掉 revision 校验后「改文本」「接管后交回」两例变红 | 9/9 通过：正常批准 1 更新 1 派发；其余 8 种状态零更新零派发；`sent=false` | 正常：登录 0、更新 1、执行 1；异常：更新 0、执行 0 | 读取路径与 v1 文案未变 | 撤回 Redis 审批后复核与审批异常包装 | Kafka 等待窗口本身在审批后才取快照，未另加测试 |
| F3-03 next 建议 | 参数整包复制、缺 detail/name 转换、文案仍提 v1；系统目录会生成缺 name 的 describe | `ai-tools-v2.ts` 的 `NEXT_ARG_FIELDS`/`pickArgs`/`rewriteV2Text`；`ai-tools.ts` 的目录纠错解析与 schema 优先级；`ai-tool-contract.ts` 缺列无表名回列表 | 删掉 `brief=false → detail=full` 后「brief=false」用例变红 | 7/7 通过：SHOW DATABASES/TABLES/FROM/DESC/SHOW COLUMNS 全部映射正确，照抄 next 真实派发目录请求 | 纠错阶段零 SQL 派发；照抄后目录请求 1 次，连接/schema 与预期一致 | v1 建议仍保留，仅 v2 转换；`database_catalog` 文案在 v2 回执被替换 | 撤回字段白名单与文本改写 | 更复杂 SQL（子查询、别名）不解析 |
| F3-04 部分执行回看 | 历史建议没带 `includeResult`，`ExecutionStore.get` 默认不返回结果，拿不到步骤状态 | `ai-tools.ts` 部分失败回执：`executionId + includeResult:true`，无 id 时按 taskId，两者都无则空 next | 去掉 `includeResult` 后回看用例失败（`result.steps` 缺失） | 1/1 通过（真实 `ConnectionService` + 受控 Worker）：`steps` 为 `succeeded/unknown`，回看前后业务派发不增加 | 首次执行 1 次查询；回看 0 次业务派发；会话边界沿用 | v1 `database_history` 未改 | 撤回 next 参数 | 记录被清理后的 NOT_FOUND 由既有用例覆盖，未新增真实清库测试 |
| F3-05 分页语义 | `hasMore: !!next` 把「还有数据」与「能否续页」混为一谈；Nacos 无效 total 被当成 0；Kafka 名称页把分页当截断 | `ai-tools-v2-sources.ts` 的 `numberOf`/`nacosPageState`、Kafka 名称页与 PEEK、Redis 续页；`ai-tool-contract.ts` 分页原因不计入 truncated | 把 `numberOf(null)` 改成 0 后「总数缺失/null 未知」用例变红 | 13/13 通过：Nacos 五种页码边界、四种未知总数、服务详情集群、Kafka 名称页/内容裁剪、PEEK 三态、Redis 不可续读空 next | 每例最多 1 次源派发；不可续读时 0 次生成 next | 各源 v1 原始字段仍保留；仅 v2 适配层解释 | 撤回 `numberOf`/`nacosPageState` 与三源返回 | SQL 目录 `more` 仍按 v1 语义（台账已登记） |
| F3-06 登录前校验 | 预检与适配器各写一套上下限，`expect`、cursor、pageNo 上限等仍会先登录 | `ai-tools-v2-sources.ts` 新增 `parseNacosPage/parseNacosScope/parseKafkaReadArgs/parseRedisReadArgs/parseKafkaTimestamp`，预检与适配器共用；Kafka 校验直接走 `formatKafkaCommand`；`ai-tools-v2.ts` 登录前校验 `expect` | 用 `&& false` 跳过 expect 预检后对应用例变红（变成 CONNECTION_OFFLINE） | 23/23 通过：22 个非法案例全部 `validation`、登录 0、派发 0；边界值/正常请求仍放行 | 非法：0/0；合法离线：最多 1 次登录；合法在线：目标零重复登录 | v1 校验未改；Kafka 数值规则复用命令层 | 撤回解析函数与预检调用 | 驱动层/命令层既有校验保留，未逐项重测 |

**验证记录**

| 命令 / 动作 | 实际结果 |
| --- | --- |
| `npm run typecheck` | 通过（Host + Client） |
| F3 六个新文件 + v2 两文件 | 117 / 117 通过 |
| 注册/审批/审计/三源/目录/分页/错误引导/宿主边界等 18 个文件 | 221 / 221 通过 |
| `npm test`（全量） | 2809 项：2806 通过 / 3 失败，失败集仍是 §0.3 三项既有界面批次 |
| `npm run build` | 通过 |
| `npm run style:build:check` | 通过 |
| 六项反向验证 | F3-01 12 红、F3-02 2 红、F3-03 1 红、F3-04 1 红、F3-05 1 红、F3-06 1 红，全部还原后复绿 |
| 真实数据库/宿主/模型会话/Desktop | `NOT_RUN` |

## 4.5 A2 第二批（templates / import 与六个专属入口核对）

**目标（方案 §7 A2）**：补齐 `db_templates`、`db_import` 两个辅助入口，使候选注册面达到 9 个公共入口；核对六个专属入口仍在同一注册面、仍走原连接路由与各自校验。本批仍是候选注册（`registerV2CandidateTools`），生产注册保持 v1，未进入 A3/A4。

**旧行为 → 本批**

| 旧入口 | v1 行为（本批不改） | v2 公共入口（本批新增） |
| --- | --- | --- |
| `database_templates` | `action=libraries/search/get/cluster`，只读；本地 operation 记录；按 connectionId 分辨 SQL/Redis/Kafka 经验库 | `db_templates`：同一执行体，新增 target/environment 目标解析、逐 action 参数白名单、已解析目标的回执与异常归属；**不登录**，Nacos 明确拒绝 |
| `database_import_connections` | 方言白名单、单次 ≤50、去重、逐条回执；只登记、不登录、不收密码 | `db_import`：同一执行体，新增参数白名单与 `connections` 数组校验 |
| 六个专属入口 | 独立定义、连接路由、各自校验与审批 | `kafka_scan`/`kafka_produce`/`kafka_tombstone`/`kafka_create_topic`/`kafka_set_group_offsets`/`nacos_config_write` 原名保留；公共入口不承担其写动作，`db_status` 能力声明单列 `dedicated` |

**实现**

| 文件 | 作用 |
| --- | --- |
| `src/host/ai-tools.ts` | 抽出 `runTemplatesQuery` / `runImportConnections` 与 `AuxToolDeps`，v1 两工具改为转发（行为保持）；导出 `AI_IMPORT_DIALECTS` 供 v2 复用同一方言枚举 |
| `src/host/ai-tools-v2.ts` | 新增 `resolveKnowledgeTarget`（经验库目标：SQL/Redis/Kafka）；`db_templates`、`db_import` 定义；`V2_TOOL_NAMES` 扩到 9、新增 `V2_DEDICATED_TOOLS`；能力声明加 `dedicated` 与 templates kinds；指南、`NEXT_ARG_FIELDS`、`rewriteV2Text` 同步 v2 名称 |
| `test/ai-v2-aux-tools.test.mjs` | 13 项：libraries 零登录、cluster 目标钉住、歧义/Nacos 拒绝、get 缺 id、异常归属、参数白名单、导入派发与校验、能力 15 项、专属写不进入公共入口、15 个名称与路由 |
| `test/ai-v2-sql-contract.test.mjs` | 旧断言按新契约更新：9 个公共名称、`capabilities.tools` 9 项；v1 24 个工具仍不重名 |

**验证记录**

| 命令 / 动作 | 实际结果 |
| --- | --- |
| `npm run typecheck` | 通过（Host + Client） |
| `test/ai-v2-aux-tools.test.mjs` | 13 / 13 通过 |
| 全部 v2 文件（aux + sql + cross-source + attribution + approval + arg + next + pagination + partial） | 130 / 130 通过 |
| v1 契约/基线/本地 operation/模板经验（`database-ai`、`ai-tool-baseline`、`local-ai-operation`、`ai-tool-contract`） | 87 / 87 通过 |
| 连接/注册/方言解析回归（`database-saved-connections`、`connection-read-model`、`database-host`、`ai-tools-registration`、`ai-schema-resolution`、`ai-tool-baseline`） | 66 / 66 通过 |
| 反向验证 A：去掉 `db_templates` 的 `withV2Target` 包裹 | 「异常归属」用例变红（12/13），还原后复绿 |
| 反向验证 B：去掉「target 指向 Nacos」的拒绝 | 「Nacos 不是经验库」用例变红（12/13），还原后复绿 |
| `npm test`（全量） | 2822 项：2819 通过 / 3 失败，失败集正好是 §0.3 的三项既有界面批次（`catalog-refresh-scope`、`maintenance-ui`、`query-detail-layout`），本批 13 项新增全部通过 |
| `npm run build` | 通过（Host ESM、Client factory、preview、standalone） |
| `npm run style:build:check` | 通过（本批未改样式） |
| `npm run docs:check` | **失败（既有）**：README 的「本次更新」仍写 1.0.27，`package.json` 已到 1.0.30（并行线版本推进，见 §0.3）；单独跑 `gen-capability-matrix.mjs --check` 通过 |
| 真实 Redis/Kafka/Nacos 实例、真实 DSH 宿主、模型会话、安装版 Desktop | `NOT_RUN`（与 §6 同一口径） |

**实际派发**

- `db_templates`：libraries 0 次登录、0 次业务派发；cluster 0 次登录、仅调用本地经验库分组；search/get 有显式目标时同样 0 次登录。
- `db_import`：合法清单 1 次 `importConnections`、0 次登录；边界校验失败 0 次派发。
- 专属入口：本批只核对注册面与路由，未改其执行体，派发次数与 v1 相同。

**回归影响与回滚范围**

- v1 的两个工具只是把内联执行体换成转发，参数、回执、operation 名、错误文案均未变；`database-ai`、`local-ai-operation`、`ai-tool-baseline` 全部通过。
- 回滚以本批为单位：删除 `db_templates`/`db_import` 两段注册、`resolveKnowledgeTarget`、`V2_DEDICATED_TOOLS` 与能力声明字段，并把 `V2_TOOL_NAMES` 收回 7 个即可；v1 无需回滚（抽取后的 `runTemplatesQuery`/`runImportConnections` 仍被 v1 使用，不是死代码）。

**未覆盖**

1. 真实宿主下 `db_import` 的参数 schema 拦截与工具内兜底谁先触发未逐一验证；受控装配里宿主 schema 会先拒绝非数组与非法枚举。
2. `db_templates` 的 `search` 无目标时仍是「全库检索」，未实现工作集范围收窄（依赖 A3）。
3. 六个专属入口只做注册面/路由核对，未在 v2 公共入口下重放其写流程（原本也不应由公共入口承担）。

## 4.6 A3 工作集（数据库侧能力，候选阶段）

**目标（方案 §6.1–§6.2、§7 A3）**：在现有 `worksetEntries.register` 可选接缝上交付数据库侧四项能力：`targets()`、`describeTarget(id)`、`prepare(context, signal)`、`resolveTarget`。本批只交付宿主内部模块与契约测试，**不改** `src/index.ts` 的注册声明：新协议未与工作集联调，E1/E2 仍是外部缺口。

**实现**

| 文件 | 作用 |
| --- | --- |
| `src/host/workset-capabilities.ts` | `worksetTargets`：只读 `refs()`，子项仅在调用方给出缓存读取器时取，不登录；`describeWorksetTarget`：工具与资源种类从 `V2_TOOL_NAMES` / `V2_SOURCE_KINDS` 派生（不另建影子表），上限复用 `shared/limits.ts`，明确列出 `unsupported`；`resolveWorksetTarget`：与派发共用 `resolveV2Target` |
| `src/host/workset-prepare.ts` | `WorksetPreparer`：按会话保存最近修订（同修订合并、换版 abort、卸载 abort）；预算 8 对象 / 2 目标并发 / 同连接串行；只预热 SQL 表结构；单表失败不阻塞；离线目标不派发；`summary` 名称限长 |
| `src/host/ai-tools-v2.ts` | 导出 `V2_CAPABILITY`，供能力声明与目标描述共用同一份注册清单 |
| `test/workset-capabilities.test.mjs`（11）、`test/workset-prepare.test.mjs`（8） | 两段契约用例 |

**验证记录**

| 命令 / 动作 | 实际结果 |
| --- | --- |
| `npx tsc -p tsconfig.host.json --noEmit` | 通过（Client 侧并行线有既有类型错误，与本批无关，见 §0.3） |
| `test/workset-capabilities.test.mjs` + `test/workset-prepare.test.mjs` | 19 / 19 通过 |
| 反向验证：去掉 `WorksetPreparer.serialize` 的同连接串行 | 「同连接串行」用例变红（7/8），还原后复绿 |
| 反向验证：延后登记修订（先 `run` 后 `entries.set`） | 预热与幂等 6 项变红，改为先登记后启动后复绿 |
| `npm test`（全量） | 2849 项：2844 通过 / 5 失败。5 项全部落在 §0.3 记录的三个界面测试文件（`catalog-refresh-scope` 1、`maintenance-ui` 3、`query-detail-layout` 1），本批新增 19 项全部通过；失败数由上一轮 3 变为 5 的原因见 §0.3 的并行线说明 |
| 真实工作集/工具检索联调、真实源实例、模型会话 | `NOT_RUN`（E1/E2 未就绪） |

**实际派发**

- `worksetTargets` / `describeWorksetTarget` / `resolveWorksetTarget`：0 次登录、0 次业务派发。
- `prepare` 未开 `warm` 或非 SQL 目标：0 次派发；开启后每张表 1 次 `executeCatalogTool`，单方案上限 8；离线目标 0 次；换版取消后旧任务不再派发。
- 同修订重复确认：命中已有结果，派发 0 次。

**回滚范围**：删除两个模块与两个测试文件即可；`V2_CAPABILITY` 的 `export` 无行为变化，可保留。生产注册与本批无交集，回滚不影响线上。

**未覆盖 / 口径说明**

1. `register` 声明使用 `worksetEntries.register` 的现有形状（`instanceArg`/`childArg`/`fields`/`instances`），v1 与 v2 面都已声明；宿主与 Workset 都不会改，声明以对方现状为准（见 §14）。
2. 预热只覆盖 SQL 表结构；Redis 只带 DB/前缀、不扫描 Key；Kafka/Nacos 没有可复用的无副作用元数据通道，均只返回本地范围。
3. 提示摘要的名称限长已做，但“整段摘要长度上限”和实际卡片渲染未联调。

## 4.7 F4 集中修复（公共调用契约，F4-01～F4-05）

**背景**：静态验收发现多处「测试通过、实际调用仍失败」。本批按 F4 任务书先修公共调用契约，生产注册仍为 v1。

### F4-01 执行入口登录失败归属

- **原因**：`db_execute` 在 `withV2Target` 之外调用 `ensureV2TargetLive`，登录异常与返回式失败都不带目标；`no-password`/`timeout` 不属于 preDispatch，`attempt.sent` 被误报为 true。
- **修改位置**：`src/host/ai-v2-target.ts`（`markLoginFailure`、`CHECK_ONLY`、返回式回执补 `target`）；`src/host/ai-tools-v2.ts`（登录/派发整体包进 `withV2Target`；SQL 成功回执补 `attempt.sent=true`）。
- **修复前证据**：离线 Redis 无密码时回执无 `target`，`sent` 按类别推断为 true。
- **修复后证据**：新增 `test/ai-v2-login-attribution.test.mjs` 5/5；无密码/登录超时/登录后连接消失/登录服务不可用四类 `sent=false`、`phase=check`、`effect=none`、`target.connectionId` 正确；正常在线执行 `sent=true`。
- **实际派发**：失败场景登录 1（或无登录能力时 0）、业务 0；正常场景登录 0、业务 1。
- **反向验证**：把 `markLoginFailure` 还原为原样抛出，无密码与超时两项变红（3/5），还原后复绿。
- **回滚范围**：还原 `ai-v2-target.ts` 的标记函数与 `db_execute` 的包裹层即可；不影响其它入口。
- **未覆盖**：真实登录服务异常（连接真实 Redis/SQL 实例）仍为 `NOT_RUN`。

### F4-02 next 可执行性

- **原因**：`retryable` 只保留 `connectionId/generation`；超时统一追加 `limit:200`；`failureNext` 的 timeout 分支写在 `switch(cause)` 里，category=timeout 永远走默认 `db_status`；迟到结果被描述为「未执行」；`SHOW COLUMNS FROM t FROM db` 只取第一个对象名。
- **修改位置**：`src/host/ai-tool-contract.ts`（`retryArgs`、`acceptsLimit`、timeout 按 category 处理、`lateResult` → `unknown-outcome`）；`src/host/worker-request.ts`（迟到结果标 `lateResult`）；`src/host/ai-tools.ts`（`describeTableOf` 支持第二个库名与反引号）。
- **修复前证据**：`next` 只剩连接字段；`db_list` 超时建议指向 `db_status`；`SHOW COLUMNS ... FROM other_db` 建议 `schema=默认库`。
- **修复后证据**：`test/ai-v2-next-executable.test.mjs` 5/5；可重试建议原样二次调用命中同一目标与参数；`db_list` 不带 limit、`db_read limit=10` 不放大；迟到结果归为 `unknown-outcome` 且 `retryable=false`。
- **实际派发**：二次调用各 1 次，目标与 `kind/name/schema` 一致。
- **反向验证**：恢复 `pinnedTarget(args)` 后「保留完整参数」变红（4/5），还原复绿。
- **回滚范围**：还原 `failureNext` 的 timeout/retryable 分支与 `describeTableOf`；`ai-tool-contract.test.mjs` 的超时断言同步更新（`database_execute_sql` 不接受 limit）。
- **未覆盖**：v1 的 `database_query` 真链路未逐一重放（单测已覆盖参数收窄）。

### F4-03 Redis 游标与预检分流

- **原因**：`precheckSourceArgs` 的 `list` 分支在非 Nacos 时统一落 `kafkaListPrecheck`，`kind=key` 的集群游标 `0:123`/`1:0` 与大于 1000000 的游标被 Kafka 十进制规则拒绝。
- **修改位置**：`src/host/ai-tools-v2-sources.ts`（`list kind=key` 分流到 `parseRedisListArgs`；`parseRedisReadArgs` 增加 cursor 字符串校验）。
- **修复前证据**：合法 Redis 游标在预检阶段返回 `INVALID_ARGUMENTS`，零派发。
- **修复后证据**：`test/ai-v2-redis-pagination.test.mjs` 8/8；四种游标（100/1000001/0:123/1:0）原样派发；第二页保留连接、逻辑 DB、匹配模式；归零后不再续页；Kafka 非法游标仍拒绝。
- **实际派发**：合法游标 1 次 `executeRedisReadTool`；非法游标 0 次。
- **反向验证**：删除 `kind=key` 分流后 3 项变红（5/8），还原复绿。
- **回滚范围**：删除两行分流与 `parseRedisListArgs` 调用即可；`parseRedisReadArgs` 新增 cursor 校验对旧调用是收紧，非法 cursor 以前会被适配器忽略。
- **未覆盖**：真实 Redis Cluster（`0:123` 由真实集群返回）`NOT_RUN`。

### F4-04 Kafka 关联查询漏页

- **原因**：`pageMore = record.truncated === true`，而真实驱动关联查询返回 `{complete:false, nextCursor}`，没有 `truncated`；测试替身人为补了 `truncated:true`，掩盖了问题。
- **修改位置**：`src/host/ai-tools-v2-sources.ts`（按 `nextCursor` 是否推进与 `complete` 判定 `hasMore`；`stalled`/`incomplete`/结果裁剪分开表达）；`test/ai-v2-cross-source.test.mjs` 替身改为真实结构。
- **修复前证据**：`{complete:false,nextCursor:'100'}` 得到 `hasMore=false`，无 next。
- **修复后证据**：`test/ai-v2-kafka-association-pagination.test.mjs` 6/6；有关联下一页、正常结束、不完整无游标、游标未推进、单组失败、内容裁剪六种出口；第二页保留原 topic。
- **实际派发**：第二页 1 次 `TOPIC_GROUPS ... CURSOR 100`。
- **反向验证**：恢复 `record.truncated` 判定后 3 项变红（3/6），还原复绿。
- **回滚范围**：还原该分支的 `pageMore` 判定；替身需同步改回（不建议）。
- **未覆盖**：真实 Kafka 集群的关联查询 `NOT_RUN`。

### F4-05 条件参数与审批等待（参数部分完成）

- **原因**：`detail=summary` 时带 `timestamp`/`topic` 被静默忽略；Nacos 公共 `name` 映射成 `dataId/serviceName` 后没有长度与字符集校验。
- **修改位置**：`src/host/ai-tools-v2-sources.ts`（`nacosNameCheck`、`NACOS_NAME_MAX=255`、topic/group 组合互斥、list 的 `dataId` 同规则）。
- **修复前证据**：非法组合与超长名称会先登录/派发，再由适配器报错。
- **修复后证据**：`test/ai-v2-condition-args.test.mjs` 8/8；六类非法输入登录 0、派发 0；合法 config 名称仍能派发。
- **实际派发**：非法 0 次，合法 1 次。
- **回滚范围**：删除 `nacosNameCheck` 与两处组合校验。
- **未覆盖**：已补 `ai-v2-approval-handler.test.mjs`（真实 `createWriteApprover` + 延迟审批，允许/拒绝/服务异常/取消 4 项）；仍缺「真实 `ConnectionService` + 受控 Worker」的组合链路，审批之后的文档执行链由 `host-boundary-repair` 覆盖，两者尚未拼在同一个用例里。

### F4-06 15 个候选工具独立装配

- **原因**：v2 只声明了 15 个名称，实际仍沿用 v1 的六个专属注册与 `kafka_produce_batch`，混合注册无法证明切换后不丢能力。
- **修改位置**：新增 `src/host/ai-tools-v2-dedicated.ts`（六个专属入口独立定义，全部 local 路由，复用 `runKafkaAiOperation`/`runNacosAiOperation`）；`src/host/ai-tools-v2.ts` 末尾调用并在能力声明中列出 `dedicated`；`attachAiTarget` 移到 `ai-v2-target.ts` 避免循环依赖；`test/helpers/ai-tool-harness.mjs` 增加 `v1:false` 只装 v2。
- **修复前证据**：候选集合混入 v1 的 24 个工具与 `kafka_produce_batch`；`kafka_produce` 不能批量。
- **修复后证据**：`test/ai-v2-candidate-assembly.test.mjs` 5/5；名称精确等于 15 个、无 `database_*`、无 `kafka_produce_batch`、路由全为 local；15 个工具各一次有效调用；单条/批量/二选一冲突/均缺失/11 条五种输入；缺目标 `TARGET_REQUIRED` 且零登录零派发。
- **实际派发**：合法单条与批量各 1 次 `executeText`；三种非法输入 0 次。
- **反向验证**：去掉专属写的显式目标判断后「缺目标零派发」变红（4/5），还原复绿。
- **回滚范围**：删除 `ai-tools-v2-dedicated.ts` 与两处调用即可；v1 注册链未改。
- **未覆盖**：Kafka/Nacos 专属写仍以受控替身验证，真实 Broker/配置中心 `NOT_RUN`。

### F4-07 经验库归属

- **原因**：`db_templates get` 按模板 ID 全局取，v2 直接把调用方连接写进 `record.target`，可能把 B 的模板标成 A；`environment` 只用来选目标，未参与模板筛选。
- **修改位置**：`src/host/ai-tools-v2.ts`（`get` 前核对 `origin.connectionId`，不符返回 `TEMPLATE_ORIGIN_MISMATCH`；全局模板标 `origin:'global'`；`search` 带 environment 但无目标时返回 `UNSUPPORTED_SCOPE`；归属读取异常也附加目标）。
- **修复前证据**：指定 A 读取 B 的模板仍成功且 `target.connectionId=A`；`environment` 无目标的检索静默忽略筛选。
- **修复后证据**：`test/ai-v2-template-origin.test.mjs` 6/6；归属不符零登录零派发；同属主成功；无目标时标 `originConnectionId` 且不写 `target`；全局模板标 global；环境筛选不可用时明确拒绝；带目标时 `search` 收到该 connectionId。
- **实际派发**：不符/不可用 0 次；合法读取与检索各 1 次。
- **反向验证**：去掉归属核对后「拒绝别的连接的模板」变红（5/6），还原复绿。
- **回滚范围**：删除 `db_templates` 里的归属核对与 `origin` 标注即可；`runTemplatesQuery` 未改。
- **未覆盖**：经验库没有自己的 environment 字段，环境筛选只能经由连接归属生效；全局模板无法按环境过滤，已明确拒绝而不是假装支持。

### F4-08 预热缓存、换代与预算

- **原因**：只按 `sessionId+revision` 复用（重连后仍返回旧结果）；任意不同修订都会取消当前任务（旧修订能取消新修订）；排队期间不复查取消；预算耗尽仍报 `verified`；未给 schema 时未用连接默认。
- **修改位置**：`src/host/workset-prepare.ts`（指纹 + 连接快照复用、修订倒序返回 `stale`、外部 `AbortSignal`、出队前复查、每次等待后查 generation、`requested/warmed/skipped/reason`、默认 schema）。
- **修复前证据**：两目标 8+1 时 B 报 `verified` 且 `warmed=0`；修订 2 会取消修订 3；排队中的表仍会派发。
- **修复后证据**：`test/workset-prepare.test.mjs` 14/14；同修订重连不复用；旧修订 `stale` 且不取消新修订；外部取消后排队表 0 派发；预热中换代 `cancelled`；8+1 时 B `partial` + `skipped=1` + `OBJECT_BUDGET_EXHAUSTED`；未给 schema 时用 `order_db`。
- **实际派发**：预算内每表 1 次；取消/换代后不再派发。
- **反向验证**：把 `staleTarget` 改成恒 false 后「预热中换代」变红（13/14），还原复绿。
- **回滚范围**：整文件回退即可；该模块尚未挂生产。
- **未覆盖**：`AbortSignal` 只合并一层外部信号；真实工作集取消联调 `NOT_RUN`。

### F4-09 工作集方案解析

- **原因**：`resolveWorksetTarget` 只是 `resolveV2Target` 的别名，没有方案范围、上限与默认值；Redis 执行 kind 声明了路由不接受的 `command`。
- **修改位置**：`src/host/workset-capabilities.ts`（`WorksetPlan`、`resolvePlannedTarget`、`kindsOf('db_execute','redis')` 改为仅 `redis`）。
- **修复前证据**：范围外目标会按普通连接解析；`db_read` 未指定时无方案默认值；500 行不会被收窄；Redis 声明两种 kind 但 `kind=command` 实际走 SQL。
- **修复后证据**：`test/workset-plan.test.mjs` 6/6；未指定用 50、10 保持、500 收窄到 200 并说明；范围外 `TARGET_OUT_OF_PLAN` 且零派发；多目标要求 connectionId；Redis kinds 仅 `redis`。
- **实际派发**：纯解析，0 次登录与业务派发。
- **反向验证**：去掉范围拒绝后「方案外目标」变红（5/6），还原复绿。
- **回滚范围**：删除 `WorksetPlan`/`resolvePlannedTarget` 与 kinds 修改；`resolveWorksetTarget` 保持不变。
- **当前协议不产出**：`db_list` 的 `count` 上限不在任何方案字段里，运行时不宣称具备；方案对象已按宿主现状（`worksetPlans.read(sessionId)`）真实读取，宿主与 Workset 零改动（§14）。

### F4 全量验证

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.host.json --noEmit` | 通过 |
| F4 新增/修改用例（01～09） | 见各项记录，全部通过（F4-05 另补 `ai-v2-approval-handler.test.mjs` 4/4） |
| `npm test`（全量） | 2906 项：2893 通过 / 13 失败。5 项为既有界面批次（`catalog-refresh-scope` 1、`maintenance-ui` 3、`query-detail-layout` 1）；8 项为 `connection-worker-contract` 的 `getaddrinfo ENOTFOUND fixture`（测试主机名无法解析，环境级，与本批无交集）。首次全量曾出现 21 个文件级失败，单文件复跑全绿，判定为并行线改源码期间的加载竞态 |
| `npm run build` | 通过（Host ESM、Client factory、preview、standalone；版本 1.0.31） |
| 真实工作集/数据库/模型会话 | `NOT_RUN` |

## 4.8 F5 集中修复（第四轮验收报告，F5-01～F5-08）

> 本轮口径：生产注册仍是 v1；只改候选面与共享业务函数。每项先补失败用例，再改实现，最后做一次反向变异。

### F5-01 Nacos 发布/删除的内部动作名

- **修改位置**：`src/host/data-sources/nacos/ai-tools.ts`（新增 `nacosWritePlan`）、`src/host/ai-tools-v2-dedicated.ts`、v1 `nacos_config_write` 执行体。
- **修复前**：v2 把 publish/delete 派发成 `nacos-publish`/`nacos-delete`；服务端只接受 `nacos-preview`/`nacos-write`，写操作全部被拒。
- **修复后**：v1/v2 共用 `nacosWritePlan`：preview→`nacos-preview`，publish/delete→`nacos-write`（delete 带 `kind=delete`）；审批、版本检查、预览令牌消费与执行记录保持原链。
- **证据**：`test/ai-v2-nacos-write.test.mjs` 7/7（映射三项、v2 publish/delete、缺 token、v1/v2 一致）；`test/ai-v2-nacos-service.test.mjs` 8/8（装配真实 `nacosModule.native` → `NacosService`，只替换最底层 dispatch：create/update/delete 各写入一次、基线 MD5 变化拒绝、无效令牌拒绝、审批拒绝零请求、只读零写入、非 SIT 零写入）。
- **实际派发**：真实 `NacosService` 完成 action 校验、版本冲突、预览令牌消费与执行记录；HTTP 层为受控 dispatch。
- **反向验证**：把 `nacosWritePlan` 的 publish 改回 `nacos-publish`，create/update 两条用例变红，还原复绿。
- **回滚范围**：恢复 v2 执行体的旧映射即可，`nacosWritePlan` 与新增用例可整体删除。
- **未覆盖**：真实 Nacos 实例联调 `NOT_RUN`。

### F5-02 六个专属入口的按需登录

- **修改位置**：`src/host/ai-tools-v2-dedicated.ts`（`kafkaRun`/`nacosRun` 接 `ensureV2TargetLive`；批量 produce 拒绝顶层 `key/headers/partition`）。
- **修复前**：专属入口只做目标解析，离线连接即使可自动登录也会被业务执行体拒绝。
- **修复后**：六个入口统一「解析目标→条件校验→登录→generation→审批/执行业务链→绑定回执」；写操作仍要求显式目标。
- **证据**：`test/ai-v2-dedicated-login.test.mjs` 8/8（在线 0 登录、离线 1 次登录并派发、缺目标/登录失败/登录后消失/旧代次均零派发、批量顶层参数拒绝、六名称注册）；`test/ai-v2-approval-chain.test.mjs` 4/4（真实 `ConnectionService` + 真实 `createWriteApprover` + 挂起审批 + 受控 Worker 打点：批准前驱动零请求、批准后一次写入、拒绝/审批异常/取消均零写入）。
- **反向验证**：让审批恒放行为 `allowed-once` 后「用户拒绝」用例变红，还原复绿。
- **回滚范围**：移除 `ensureV2TargetLive` 调用与批量参数拒绝两处；新增组合用例可单独删除。
- **未覆盖**：矩阵中的「参数不合法 0/0」由既有条件用例覆盖，未在本文件单列。

### F5-03 next 的可执行性与范围

- **修改位置**：`src/host/ai-tool-contract.ts`（`statusToolFor`、`limitPlan`、`timeoutNeedsHistory`）、`src/host/ai-tool-registration.ts`（`v2Surface` 透传）。
- **修复前**：v2 专属工具仍建议 `kafka_status`/`nacos_status`；limit 只按工具名判断，Redis/Nacos 超时也会被建议 `limit:200`；写超时建议重放。
- **修复后**：v2 一律引导 `db_status`；limit 由 tool + kind 决定（`db_read kind=table` 200/500、`kind=topic` 200/20、其余不支持；`db_execute kind=command` 200/500、`kind=redis` 不支持）；只收窄不放大；`db_execute`/`database_execute_sql` 超时改为 `db_history` + `includeResult`；无可执行建议时 `next: []`。
- **证据**：`test/ai-v2-next-surface.test.mjs` 9/9；`test/ai-tool-contract.test.mjs` 33/33；`test/ai-v2-next-gate.test.mjs` 3/3（15 个工具各准备一个失败样本，逐个校验 next 工具已注册、kind 在声明集合、目标不换、limit 不放大，并原样执行不再被参数拒绝；另检查帮助 topic 都指向已注册工具）。
- **反向验证**：把 v2 状态引导改回 `kafka_status` 后门禁因「引用未注册工具」变红，还原复绿。
- **回滚范围**：恢复 `acceptsLimit` 与统一 `statusToolFor` 的三段分支；门禁用例可单独删除。

### F5-04 工作集方案接入实际派发

- **修改位置**：`src/host/workset-capabilities.ts`（别名/名称匹配、代次拒绝、显式条件共校验、多层上限取最小、按 kind 限定 limit）、新增 `src/host/ai-v2-plan.ts`（统一解析 + 方案版本快照复核）、`src/host/ai-tools-v2.ts`（`settleTarget`/`settleSource`/`db_execute`/`db_editor` 全部走统一路径，方案 schema/limit 参与派发）、`src/host/ai-tools-v2-dedicated.ts`（专属入口同样接方案）。
- **修复前**：`resolvePlannedTarget` 只被测试调用；工具仍直接 `resolveV2Target`；方案只按 id 找目标、generation 被覆盖、上限全局优先、所有 `db_read` 都追加 SQL 500。
- **修复后**：方案内按 id/展示名/唯一别名匹配；显式代次过期直接 `CONNECTION_STALE`；`connectionId` 与 `target` 冲突拒绝；上限取「全局、单目标、来源硬上限」最小值；Redis Key 不追加 limit，Kafka 最多 200；登录等待期间换版返回 `PLAN_CHANGED` 且零业务派发；无方案时行为不变。
- **证据**：`test/ai-v2-workset-dispatch.test.mjs` 11/11（走 `surface.invoke` 检查真实派发参数）；`test/workset-plan.test.mjs` 6/6。
- **实际派发**：受控服务记录 `runSharedQuery.limit/schema`、`executeRedisReadTool.input`、Kafka 命令文本与登录次数。
- **反向验证**：把上限计算改成「全局优先」后「单目标上限更严格」用例变红，还原复绿。
- **回滚范围**：删除 `ai-v2-plan.ts` 并把各入口恢复为直接 `resolveV2Target`；`resolvePlannedTarget` 回退到 F4 版本。
- **口径**：方案通道以宿主现状为准（`ctx.get('worksetPlans').read(sessionId)`），宿主与 Workset 均不改；方案对 `db_list count`、结果偏好属于「当前协议不产出」，插件侧不宣称具备（§14）。

### F5-05 预热缓存与代次

- **修改位置**：`src/host/workset-prepare.ts`。
- **修复前**：已取消的中止任务仍可命中复用；缓存比较全部连接；最后一张表等待期间换代发现不了；默认 schema 只覆盖 MySQL/OceanBase MySQL。
- **修复后**：`aborted` 或结果含 `cancelled` 时不复用并重跑；只比较方案选中的目标；执行返回后、汇总前都查代次；默认 schema 复用 `executionTargetSchema`（Oracle 用登录用户，SQLite/SQL Server 用方言常量）。
- **证据**：`test/workset-prepare.test.mjs` 20/20（新增单表换代、最后一张表换代、取消后同修订重确认、无关连接重连、前后台同读、Oracle 默认 schema）。
- **反向验证**：去掉执行返回后的 `staleTarget()` 检查，单表与最后一张表两例同时变红；还原复绿。
- **回滚范围**：`prepare`/`sameSnapshot`/`schemaOf` 与三处代次检查可单独回退。
- **未覆盖**：真实方言实连预热 `NOT_RUN`。

### F5-06 Redis / Kafka 经验来源

- **修改位置**：`src/host/ai-tools.ts`（`runTemplatesQuery` 的 get 分支按真实存储返回 `origin/originConnectionId`，并支持 `expectedConnectionId` 预校验）、`src/host/ai-tools-v2.ts`（不再二次读 SQL 模板存储）。
- **修复前**：v2 统一用 `templates.get` 判来源，Redis/Kafka 的 `getKnowledge` 条目被标成 `origin:'global'`。
- **修复后**：命令经验由 `getKnowledge` 分支返回真实归属；SQL 模板由 `get` 返回；归属不符在读取原文前返回 `TEMPLATE_ORIGIN_MISMATCH`；v1 输出形状不变（`includeOrigin` 仅 v2 传）。
- **证据**：`test/ai-v2-template-origin-sources.test.mjs` 4/4 + `test/ai-v2-template-origin.test.mjs` 6/6 + `test/local-ai-operation.test.mjs` 31/31。
- **反向验证**：去掉业务函数返回的 `origin` 后 Redis/Kafka 两例变红，还原复绿。
- **回滚范围**：移除 `includeOrigin`/`expectedConnectionId` 与 v2 传参，恢复 v2 的二次读取。

### F5-07 回执边界

- **修改位置**：`src/host/ai-tool-contract.ts`（`attemptForFailure` 先判 `phase=check`/`effect=none`/`not-run`）、`src/host/ai-v2-target.ts`（`attachAiTarget` 保留内层目标）。
- **修复后**：登录失败即使带 `errno=1045` 也 `sent=false/layer=prepare`；登录后业务失败保留新 generation，外层旧目标不覆盖。
- **证据**：`test/ai-v2-receipt-boundary.test.mjs` 2/2。

### F5-08 参数与分页边界

- **修改位置**：`src/host/ai-tools-v2-sources.ts`。
- **修复后**：Kafka 省略 cursor 时返回 `"0"` 不算推进；Redis `index+1` 超 offset 上限不再生成非法 next；Nacos `config_version` 复用名称映射；Nacos 名称上限统一 256。
- **证据**：`test/ai-v2-boundary-cases.test.mjs` 5/5；`test/ai-v2-condition-args.test.mjs` 的旧断言从 255/256 更正为 256/257。
- **反向验证**：去掉 `?? '0'` 后首游标用例变红，还原复绿。

### F5 全量验证

| 命令 | 实际结果 |
| --- | --- |
| `npm run typecheck` | 通过（Host + Client） |
| F5 定向用例 | `ai-v2-nacos-write` 7、`ai-v2-nacos-service` 8、`ai-v2-dedicated-login` 8、`ai-v2-approval-chain` 4、`ai-v2-next-surface` 9、`ai-v2-next-gate` 3、`ai-v2-receipt-boundary` 2、`ai-v2-boundary-cases` 5、`ai-v2-workset-dispatch` 11、`workset-prepare` 20、`ai-v2-template-origin-sources` 4 |
| 上述新增/受影响文件合跑 | 18 / 18（审批与 Nacos 真实链路）、35 / 35（next 与契约） |
| v2 + 工作集 + 契约合并跑 | 276 / 276 通过 |
| `npm test`（全量） | 2977 项：2964 通过 / 13 失败。5 项既有界面批次（`catalog-refresh-scope` 1、`maintenance-ui` 3、`query-detail-layout` 1）；8 项 `getaddrinfo ENOTFOUND fixture`（环境级）。与 F4 的 13 项同集 |
| `npm run build` | 通过（版本 1.0.35） |
| 真实工作集 / 数据库 / 模型会话 | `NOT_RUN` |

## 4.9 F6 第一批（F6-01 有效读取上限、F6-03 多目标解析）

> 本轮口径：只做第一批两项（F6-01、F6-03），生产注册仍是 v1；每项先补可在旧实现上失败的用例，再改实现，最后做一次反向变异。

### F6-01 工作集有效读取上限统一计算

#### 修改前问题

- 触发条件：方案给出目标上限（或全局上限），但 AI 调用没有传 `limit`，方案也没有 `defaults.limit`。
- 原始调用链：`resolvePlannedTarget()` → `limitRule()` 算出 `cap`，但只有 `requestedLimit` 或 `plan.defaults.limit` 有值时才会写 `args.limit`；`effective` 为 `undefined` 时下游 `readLimit(undefined)` 回落 500，`buildTableReadSql()` 生成 500 行分页。
- 预期行为：任何支持行数限制的入口都不得突破 `min(全局上限, 单目标上限, 来源硬上限)`。
- 实际行为：SQL 读/执行会派发 500 行；Kafka 会派发来源默认 20 条（方案上限 5 也不生效）；`positiveLimit()` 还会把 `0`、负数、小数、字符串静默转成 `undefined` 后回落默认值；回执没有说明实际用了多少行。

#### 修改文件

- `src/host/workset-capabilities.ts`：`LimitRule`/`limitRule()`（默认值与硬上限拆开：SQL 500/500、Kafka 20/200）、`computeLimit()`（`cap=min(全局,目标,来源)`；`requested=请求??目标默认??来源默认`；`effective=min(requested,cap)`）、`readRequestedLimit()`（非正整数直接 `INVALID_ARGUMENTS`）、`finishPlanned()`（规则命中时总是写 `args.limit` 并给 `applied`）。
- `src/host/ai-v2-plan.ts`：`V2PlannedOutcome` 透传 `applied`（与 `limitCap`、`readOnly` 同一处）。
- `src/host/ai-tools-v2.ts`：`settleTarget` 透传 `applied`；`db_read`（SQL table）与 `db_execute`（SQL command）成功回执追加 `applied: { requestedLimit, effectiveLimit, limitCap, reason:'WORKSET_LIMIT' }`；`db_read` 截断分支继续使用统一后的 cap（`target.limitCap`）。
- 修改原因：默认值、请求值、硬上限必须显式分离，否则「回执说 50、实际派发 500」无法自证。

#### 修复前失败证据

把上限计算临时改回「只在请求值或方案默认值有值时才写 limit」，`test/ai-v2-workset-dispatch.test.mjs` 32 项中 5 项变红（正是任务书要求的集合）：

| 用例 | 实际失败断言 |
| --- | --- |
| L01 | `L01: 派发参数里的行数上限` —— actual `500`, expected `200` |
| L02 | `L02: 派发参数里的行数上限` —— actual `500`, expected `50` |
| L03 | `L03: 派发参数里的行数上限` —— actual `500`, expected `50` |
| L08 | `L08: 派发参数里的行数上限` —— actual `undefined`, expected `50` |
| L11 | `L11: PEEK 必须带实际条数` —— actual `PEEK "order-events" PARTITION 0 FROM BEGINNING LIMIT 20`, expected `/PEEK .* LIMIT 5(\s\|$)/` |

#### 修复后验证

- 用例：`test/ai-v2-workset-dispatch.test.mjs` 32/32（L01–L16 逐行 + 非法 limit 三条 + 截断建议一条）。
- 预期派发次数 / 实际派发次数：每个 SQL 用例 1 次 `runSharedQuery`、每个 Kafka 用例 1 次 `executeText`、Redis/Nacos 各 1 次，全部 1/1。
- 参数断言：SQL 断言 `runSharedQuery.limit === 期望值` **且** 生成 SQL 含 `LIMIT <期望值> OFFSET 0`；SQL 执行断言命令文本原样（`SELECT * FROM orders`）不被改写；Kafka 断言 PEEK 文本 `... LIMIT <期望值>`；Redis 读断言 `executeRedisReadTool.input` 无 `limit`；Nacos 读断言 `sourceNative.input` 无 `limit`；Redis 执行断言命令文本无附加参数。
- 回执断言：SQL 两个入口的 `applied` 严格等于 `{ requestedLimit, effectiveLimit, limitCap, reason:'WORKSET_LIMIT' }`；Kafka/Redis/Nacos 不带 `applied`；`limit: 0 / -1 / 3.7 / '10'` 一律 `ok:false` 且零登录零派发；已到上限（cap=50）且结果被截断时 `next: []` 并给出 `guidance`。

#### 反向验证

- 临时撤销的条件：`finishPlanned()` 中「规则命中总是写 `args.limit`」，改回「只有 `positiveLimit(args.limit)` 或 `positiveLimit(target.defaults.limit)` 有值时才写」。
- 重新失败的测试：L01、L02、L03、L08、L11（5 项，断言如上表）。
- 恢复后的测试结果：`ai-v2-workset-dispatch` 32/32 全绿；与 `ai-v2-workset-target`、`workset-plan` 合跑 63/63。

#### 回归影响

- v1：未改动任何 v1 注册或业务函数；`database-ai`、`local-ai-operation`、`ai-tools-registration`、`ai-target-fidelity` 共 79/79 通过。
- v2 无工作集：`resolveV2PlannedTarget` 仍直接走 `resolveV2Target`，`args` 原样透传，回执不加 `applied`（用例「no plan is provided」）。
- v2 有工作集：上限一律按统一公式落地；`db_read` 再读一次解析后的参数（`target.args.limit ?? args.limit`）仍成立，`readLimit()` 的通用校验语义未放宽。
- 有工作集但规则不命中（Redis key / Nacos config / Redis 执行）：参数里不会出现 `limit`，也没有 `applied`。

#### 回滚范围

- 可独立恢复：`workset-capabilities.ts` 的 `limitRule`/`computeLimit`/`readRequestedLimit`/`finishPlanned`、`ai-v2-plan.ts` 的 `applied` 透传、`ai-tools-v2.ts` 的两处 `applied` 赋值与 `settleTarget` 返回字段。
- 用例可单独删除：`ai-v2-workset-dispatch.test.mjs` 的 L 矩阵段落与三条非法 limit 用例。

#### 未覆盖项

- 真实数据库 / 真实 Kafka 集群的行数与消息条数：`NOT_RUN`（受控服务只记录派发参数）。
- 方案已按宿主现状真实读取（`worksetPlans.read`），宿主与 Workset 零改动；模型会话侧「AI 是否照方案选目标」仍 `NOT_RUN`。
- 宿主与 Desktop：`NOT_RUN`（不论本插件怎么改，宿主侧不需要改）。

### F6-03 多目标工作集解析与能力声明一致

#### 修改前问题

- 触发条件：方案里同时存在 SQL/Redis/Kafka/Nacos 目标，或 `connectionId` 传的是别名。
- 原始调用链：`resolvePlannedTarget()` 先在**全方案**里按 id/名称/别名匹配 `target`，再按匹配结果选目标；没有按 `tool + kind` 的来源家族过滤候选，也没有把候选与真实连接求交集；`connectionId` 会按 name/alias 命中（等同于把别名当 ID）；`db_status` 完全不看方案。
- 预期行为：先按来源家族过滤，再与环境、`connectionId`、`target` 取交集；多命中不猜；状态只展示方案内可用目标并区分三种工作集状态。
- 实际行为：read key / read topic / read config 在混合方案里退化成 `TARGET_REQUIRED`（5 个候选）；`connectionId: "订单库"` 被当成有效 ID；`db_status` 会把方案外连接当成可调用目标；方案默认的 Redis 逻辑 DB、Nacos namespace/group 无处落地。

#### 修改文件

- `src/host/workset-capabilities.ts`：`pickPlanTarget` / `pickUnique` / `pickExplicit` / `planTargetById` / `planTargetByName`（家族 + 真实连接交集 → environment → connectionId 精确 → target → 交集的冲突判定）、`applyResourceDefaults`（Redis DB、Nacos namespace/group 的「省略才补、显式不同即拒绝」）、`planTargetDefaults`（状态展示与派发同源）、`WorksetPlanTarget.defaults/readOnly`、`describeWorksetTarget(service, id, plan?)`。
- `src/host/ai-tools-v2.ts`：`db_status` 改为方案感知（`workset: 'absent' | 'no-plan' | 'active'`、`targetCount` 与解析器候选一致、返回 `alias` 与真实 `connectionId`、带 `planDefaults`）；`db_execute` 增加「方案只读收紧」拒绝。
- `test/helpers/ai-tool-harness.mjs`：新增 `mixedWorksetFixture()` / `createMixedWorksetSurface()`（五个方案内目标 + 方案外 sql-c），原有导出语义未改。

#### 修复前失败证据

把候选过滤退回「只按真实连接存在」后（去掉家族与连接家族一致性判断），`test/ai-v2-workset-target.test.mjs` 25 项中 11 项变红，其中 T01/T02/T03 的失败断言一致为：

```text
code: "TARGET_REQUIRED", error: "当前操作在方案内有 5 个适用目标：请回填 connectionId。",
allowed: ["sql-a","sql-b","redis-a","kafka-a","nacos-a"]，实际派发 0 次（期望 1 次）
```

同一次变异还带红了 T04/T05/T15/T17/T18/T18b/T19（候选集合错误或方案外回退判断失效），说明断言确实挂在家族过滤上。

#### 修复后验证

- 用例：`test/ai-v2-workset-target.test.mjs` 26/26（T01–T20 逐条 + `describeWorksetTarget` 同源 + 别名复用），`test/workset-plan.test.mjs` 6/6 原有断言（含「两个 SQL 目标不能自动选」）未改动。
- 预期/实际派发次数：T01 1/1 `executeRedisReadTool`；T02 1/1 `executeText`；T03 1/1 `sourceNative`；T05/T06 各 1/1 `executeCatalogTool`；T08 1/1 `runSharedQuery`；拒绝类全部 0/0。
- 参数断言：T02 PEEK 文本带方案默认 `LIMIT 10`；T08 `connectionId=sql-a`、`schema=orders`、`limit=50`；T18 回执 `database='2'`；T19 `sourceNative.input` 为 `{ namespaceId:'dev', group:'ORDER_GROUP', dataId:'order.yaml' }`。
- 回执断言：T04 `TARGET_REQUIRED` + `candidateCount=2` + `allowed=['sql-a','sql-b']`；T07 `AMBIGUOUS_TARGET` + 两个候选；T09 `TARGET_CONFLICT` 且 `help` 含「真实连接 ID」；T10 `TARGET_CONFLICT`；T11 `TARGET_OUT_OF_PLAN` 且 `allowed` 不含 `sql-c`；T12 `TARGET_CONFLICT`（`actualFamily='redis'`）；T13 `CONNECTION_STALE`；T14 `TARGET_REQUIRED`（唯一候选不升级为写目标）；T15 `workset='active'`、`targetCount` 等于解析器 `candidateCount`、`alias='订单库'`、`planDefaults.limit=50`；T16 `workset='absent'` 且原结构不变；T16b `workset='no-plan'`；T17 `TARGET_NOT_FOUND` + `scope='plan'`；T18 `TARGET_CONFLICT` + `planDefault='2'`；T18b `TARGET_CONFLICT` + `currentDatabase='5'`；T20 `TARGET_READONLY` 零派发。

#### 反向验证

- 临时撤销的条件：`resolvePlannedTarget()` 里的候选过滤 `item.family === family && ref.family === family`，改为「只要求真实连接存在」。
- 重新失败的测试：T01、T02、T03（任务书要求的三条）以及 T04、T05、T15、T17、T18、T18b、T19，共 11 项。
- 恢复后的测试结果：`ai-v2-workset-target` 26/26、`workset-plan` 6/6、`ai-v2-workset-dispatch` 32/32。

#### 回归影响

- v1：未改动 v1 代码路径；v1 相关 79 项回归全绿。
- v2 无工作集：`db_status` 目标列表、`targetCount`、`help` 与改动前一致，只多一个 `workset:'absent'` 字段；目标解析仍走 `resolveV2Target`。
- v2 有工作集：目标选择严格按「家族 → 真实连接 → 环境 → connectionId → target → generation」；写操作仍要求显式目标（唯一候选不升级）；`tables`/常用 Key/常用 Topic 只作提示，未用于拒绝。
- 方案字段落地范围：SQL `schema`/`limit` 生效；`publish`/`brief`、Redis 执行通道的逻辑 DB、Kafka 默认 Topic 的白名单语义登记为 unsupported，未假装生效。

#### 回滚范围

- 可独立恢复：`workset-capabilities.ts` 的 `pickPlanTarget` 系列与 `applyResourceDefaults`/`planTargetDefaults`、`WorksetPlanTarget.defaults/readOnly`、`db_status` 的方案分支、`db_execute` 的只读收紧分支。
- 用例可单独删除：`test/ai-v2-workset-target.test.mjs` 整文件与 `ai-tool-harness.mjs` 新增的两个导出。

#### 未覆盖项

- 方案通道以宿主现状为准（`worksetPlans.read(sessionId)`），宿主与 Workset 零改动：旧版 Workset 只提供 `worksetEntries` 时按「无方案」运行，`db_status` 报 `entries-only`。
- 真实 Redis 多 DB、真实 Nacos 命名空间的端到端：`NOT_RUN`。
- 模型会话（AI 是否真的按 `alias`/状态回执选目标）：`NOT_RUN`。
- 宿主与 Desktop：`NOT_RUN`（宿主侧不需要改）。

### F6 第一批全量验证

| 命令 | 实际结果 |
| --- | --- |
| `npm run typecheck` | 通过（Host + Client） |
| `node --experimental-strip-types --test test/ai-v2-*.test.mjs test/workset-*.test.mjs test/ai-tool-contract.test.mjs` | 348 项：348 通过 / 0 失败（改前基线 301 项，新增 47 项） |
| v1 回归（`database-ai`、`ai-tools-registration`、`local-ai-operation`、`ai-target-fidelity`、`workset-capabilities`） | 79 / 79 通过 |
| `npm run docs:check` | **失败（既有）**：`README.zh.md` / `README.md` 的「本次更新」仍是 1.0.27，`package.json` 已是 1.0.36；本轮未改 README 与版本号。`gen-capability-matrix --check` 单独执行通过（`docs/能力矩阵.md` 与代码一致） |
| 真实数据库 / Kafka / Redis / Nacos / 工作集 / Desktop | `NOT_RUN` |

## 4.10 A4 默认面发布（v2）

> 口径：A4 只切换默认注册面与对外回报；v1/v2 的工具实现、24 个 v1 名称与业务路径原样保留，随时可回退。本轮收尾只改版本号与文档，未改业务代码。

### 切换与归一化

- **入口默认 v2**：`src/index.ts` 的 `Config.aiToolSurface` 默认 `'v2'`，`apply()` 以 `normalizeAiToolSurface(config?.aiToolSurface, 'v2')` 传给注册层；`v2-preview` 归一为 `v2`。
- **嵌入默认 v1**：`registerDatabase` / `tryRegisterDatabase` 未传 `aiToolSurface` 时仍是 v1（`src/host/register.ts` 的 `normalizeAiToolSurface(options?.aiToolSurface, 'v1')`）；嵌入方不显式声明就不受影响。
- **归一化单点**：`src/host/ai-tool-surface.ts` 只产出 `'v1' | 'v2'`；无法识别（含 `undefined`）时回退到调用方给的默认面。注册面、状态回报与工作集字段映射共用这一结果。
- **工作集字段**：`src/index.ts` 的 `worksetFieldsFor()` 按面映射字段工具名（v2 为 `db_describe` / `db_execute`，并过滤 v2 面无入参的 `brief`）；`instanceArg` / `childArg` 两面一致。
- **注册规模**：v2 面 15 个工具（9 个公共入口 `db_*` + 6 个专属入口），v1 面 24 个旧名称。

### 回退方式

- 插件配置 `aiToolSurface: 'v1'`：注册 24 个旧名称，状态接口回报 `v1`。
- `v2-preview` 仍被接受，等价 `v2`，旧配置不需要改写。
- 嵌入接口不传选项即 v1，无需额外开关。

### 状态接口与结果卡

- `GET /plugins/database/status` 新增 `aiToolSurface: 'v1' | 'v2'`，取自注册结果而非配置字符串；缺该字段说明注册结果不可用（模块未装配）。
- 结果卡 key 收敛为 `RESULT_CARD_TOOLS = ['database_execute_sql', 'db_execute']`（`src/client/ai-result-tools.ts`），`src/client/index.tsx` 逐个注册 `tool.call.toolview`；旧会话（v1 名称）与新会话（v2 名称）渲染同一张卡。§6 E4 记录的「仍只接管 `database_execute_sql`」以本节为准。

### 版本与文档

- `package.json` 1.0.39 → 1.0.40（lockfile 未改动）。
- `README.md` / `README.zh.md`：「本次更新 / What's new」首个版本号与 `package.json` 对齐，补默认面、回退、状态字段、结果卡双 key 四条；新增「v1 → v2 名称迁移」小节，24 个旧名称逐条对应。

### 验证

| 命令 | 实际结果 |
| --- | --- |
| `npm run docs:check` | 通过（12 条等同断言、2 个 README；`docs/能力矩阵.md` 与代码一致）。改动前该门禁因 README 仍写 `1.0.27`、`package.json` 已是 1.0.39 而失败 2 条 |
| `npm run typecheck` | 通过（Host + Client） |
| `npm test`（全量） | 3193 项：3179 通过 / **14 失败**。8 项 Redis Worker 报 `getaddrinfo ENOTFOUND fixture`（环境级）；5 项既有界面（`catalog-refresh-scope` 1、`maintenance-ui` 3、`query-detail-layout` 1）；另 1 项 `client-review-b56-b60` 的 B-59（断言 `统一外壳应提供刷新动作`），单文件复跑同样失败，属并行 client 改动遗留，与本轮改动（仅 `package.json` 版本、两份 README、本台账）无交集 |
| `npm run build` | 通过（Host ESM、Client factory、preview、standalone；版本 1.0.40） |

### 回滚范围

- `src/index.ts` 的默认面改回 v1（`Config` 的 `.default('v1')` 与 `normalizeAiToolSurface(config?.aiToolSurface, 'v1')`）。
- 结果卡：`RESULT_CARD_TOOLS` 去掉 `'db_execute'`，恢复只接管 `database_execute_sql`。
- 状态接口：删除 `statusRoute` 的 `aiToolSurface` 字段与 `DatabaseRegistration.aiToolSurface` 透传。
- v1 注册路径与 24 个名称不受影响，不需要动。

### 未验证项

- 真实宿主、模型会话（AI 是否真按 v2 名称调用）、桌面端安装联调：`NOT_RUN`。
- 构建打包（`npm pack` / tgz 分发）由用户执行，本轮只跑 `npm run build`。

## 4.11 连接树查询（文件夹层级）

### 能力

- `db_status` 新增 `folder`（`dev`、`dev/a`，逐段连续匹配）、`query`（连接名/ID 模糊）、`includeFolders`（显式返回文件夹树）。
- 每条目标新增 `folderId` / `folderPath`；根级不返回路径。
- 零命中且带过滤条件时返回 `folderHint`（最多 10 条路径），不回整棵树。
- 工作集方案先收窄目标，再按文件夹/名称过滤，方案外连接不会因路径命中出现。
- v1 `database_status` 的 `connections[]` 同步补 `folderId` / `folderPath`（不改 schema，保持 v1 基线）。

### 修改位置

- 新增 `src/host/connection-folder-view.ts`（`folderPathOf`、连续段匹配、名称匹配）。
- `src/host/connection-import.ts` 复用同一份 `folderPathOf`。
- `src/host/ai-tools-v2.ts`（`db_status` 过滤与返回、5 组工具边界文案）。
- `src/host/ai-tools.ts`（v1 状态列表补路径）。
- `test/helpers/ai-tool-harness.mjs` 支持 `folders`。
- 新增 `test/ai-connection-tree-query.test.mjs`。

### 验证

| 命令 | 结果 |
| --- | --- |
| `test/ai-connection-tree-query.test.mjs` | 10 / 10（`dev` 命中 a/b、`dev/a` 收窄、连续段、大小写、根级、folderHint、includeFolders、方案过滤、v1 路径） |
| v2 + 契约合并跑 | 435 / 435 |
| `npx tsc -p tsconfig.host.json --noEmit` | 通过 |
| `npm run docs:check` | 通过 |
| `npm run build` | 通过（版本 1.0.41） |
| `npm test` | 3209 项 / 3195 通过 / 14 失败，失败集与此前基线一致（8 项 `ENOTFOUND fixture` + 5 项界面 + 1 项 `client-review-b56-b60` B-59） |

### 反向验证

把连续段匹配改回「顺序子序列」后，`dev/a` 与「连续段」两条用例变红；还原后复绿。

### 回滚范围

删除 `connection-folder-view.ts` 与 `db_status` 新增参数/字段；v1 列表移除路径字段；`connection-import.ts` 恢复本地 `folderPathOf`。目标解析与派发逻辑不受影响。

### 未覆盖

真实宿主 UI 的文件夹展示与模型会话按 `folder` 选择连接：`NOT_RUN`。

## 5. 本轮验证记录

| 命令 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test test/ai-tool-baseline.test.mjs test/ai-target-fidelity.test.mjs test/ai-catalog-fidelity.test.mjs test/ai-pagination-fidelity.test.mjs test/ai-error-guidance.test.mjs` | 26 / 26 通过（P0 9 + B1 4 + B2 3 + B3 6 + B4 4），0 失败 |
| `node --experimental-strip-types --test test/ai-tool-contract.test.mjs test/ai-tools-registration.test.mjs test/ai-schema-resolution.test.mjs test/database-ai.test.mjs test/redis-target.test.mjs test/kafka-ai.test.mjs test/nacos-ai.test.mjs test/catalog-notes.test.mjs test/catalog-persist.test.mjs test/sql-catalog-lifecycle.test.mjs test/ai-result-parse.test.mjs test/ai-presentation.test.mjs` | 182 / 182 通过，0 失败 |
| `npm run typecheck` | 通过（Host + Client） |
| `node --experimental-strip-types --test --test-concurrency=1 test/*.test.mjs`（**全量**，未走 `npm test` 的 `pretest: build:ob-jdbc`） | 见下方「全量三轮记录」 |
| `npm run check:type-only-deps` | 通过 |
| `npm run style:build:check` | 通过（`theme.css` / `style-css.ts` 与手写源一致，本轮未改样式） |
| `npm run build` | 通过（Host ESM、Client factory、preview、standalone 均生成） |
| `npm run docs:check` | **失败（既有）**：README 的「本次更新」版本号落后于并行线改过的 `package.json`，见 §0.3 |
| 四组反向变异（描述字节、列主键/stale、Redis/Nacos 续页、SHOW TABLES/pg_catalog） | 8 项按预期变红，还原后全部复绿 |
| 真实数据库方言实连（Oracle/SQL Server/PostgreSQL/OceanBase） | `NOT_RUN`。本轮只跑受控 Worker 与真实 SQLite 形状的投影函数；外部实例未接入 |
| 安装版 Desktop、真实 DSH 宿主 | `NOT_RUN`；宿主与 Workset 均零改动，口径见 §6 |

### 5.1 全量三轮记录（含一次需要解释的偶发）

| 轮次 | 时机 | 结果 |
| --- | --- | --- |
| A | P0+B 完成后、R1 之前 | 2671 项：2668 通过 / 3 失败（即 §0.3 三项既有失败） |
| B | R1 完成后 | 2679 项：2649 通过 / **30 失败**。除三项既有失败外，另有 27 项落在 `fact-adoption`、`host-boundary-repair`、`kafka-lifecycle`、`lightweight-worker-sharing`、`oceanbase-workflow`、`database-result-file-delivery:252` 等与本轮改动无交集的用例上 |
| C | B 之后原样重跑 | 2687 项：2684 通过 / 3 失败，失败集与 A 完全一致（仍是 §0.3 三项） |

对 B 轮 27 项的归因（未掩盖，按证据写）：把 B 轮失败的 9 个文件单独串跑（`--test-concurrency=1`）只有三项既有失败；把可疑的三个文件（`database-result-file-delivery` / `lightweight-worker-sharing` / `host-boundary-repair`）单独跑 35 项全过；C 轮原样重跑全过。结论是 **B 轮属于跨用例/环境干扰（前一轮被我中止的 `npm test` 残留进程与 JDBC 前置缺失），不是代码回归**。证据等级：B 轮的失败已复现两次不同的对照结果（单跑绿、重跑全量绿），可以排除 R1 引入的行为变化；但**没有**定位到具体干扰源，后续若再出现需单独排查（`NOT_RUN` 的部分：`build:ob-jdbc` 前置未执行）。

## 6. 宿主与 Workset 侧口径（宿主零改动）

> 2026-12-14 定稿：**宿主与 Workset 都不会改**，本插件只能适配对方现状。下表把原来的「外部依赖/待对接」逐项落成明确结论：
> 已实现的按现状声明，协议不产出的登记为 unsupported，并在 `db_status` / `describeWorksetTarget` 里让用户看得见（清单与告知方式见 §14）。

| 编号 | 对接面 | 现状与结论 | 本插件落法 |
| --- | --- | --- | --- |
| E1 工作集 | 按实例展示字段、二级资源、上限比较 | 已实现（按 `worksetEntries.register` 现状）。v1 与 v2 面都声明 `instanceArg:'connectionId'`、`childArg:'schema'`，`children` 收集 SQL 子选择并收敛为 `schemas` | 字段 `tools` 按注册面映射（v2 为 `db_describe`/`db_execute`）；`fields.brief` 在 v2 面已过滤 |
| E2 工作集 | 读取当前会话生效方案 | 已实现：`ctx.get('worksetPlans').read(sessionId)`，返回 `{revision, environment:{id}, injectedTools, entries}` 的结构化副本 | `databaseWorksetPlanProvider` 投影为 `WorksetPlan`；旧版只提供 `entries` 时按无方案运行，能力探测报 `entries-only` |
| E3 工作集与工具检索 | 工具名集合刷新 | 按对方现状（`injectedTools` 由宿主记录），插件不请求宿主刷新 | v1/v2 工具名映射表见 §1.4、§3.2、§4.1 |
| E4 工作台与宿主 | 结果卡插槽、目标选择器 | 未迁移 v2 时的既有事实：`src/client/index.tsx:100` 仍只接管 `database_execute_sql` | 切 v2 时必须同步该 key（本插件内部改动，不需要宿主改） |

## 7. 尚未完成

- A1 已落地 7 个 SQL 入口（候选注册，未切换生产）；A2 第一批已把四个高频入口接到 Redis/Kafka/Nacos；A2 第二批补齐 `db_templates`/`db_import` 并核对六个专属入口，候选注册面达到 9 个公共入口 + 6 个专属入口；A3 数据库侧的 `worksetTargets`/`describeWorksetTarget`/`WorksetPreparer`/`resolveWorksetTarget` 与 19 项契约用例已交付，并已挂到 `worksetEntries.register`（v1 与 v2 都声明 `instanceArg`/`childArg`/`fields`，宿主与 Workset 零改动）；§4.2–§4.6 已按三轮验收报告、F3 任务书与工作集边界修复写入目标来源、失败回执、next 契约、登录前校验、派发前拒绝、审批等待、部分执行回看、Redis DB、目录精度/刷新、跨源分页语义与准备预算。剩余：A4（正式切换）、V1（交接核验）；方案 §8 的 T01–T14 尚未逐项录制。
- 因此**本台账当前不构成「v2 已交付」**：v1 的 24 个名称与正常业务流程保持原样；本轮做了基线、四个缺陷修复、可复用处理函数抽取（SQL + 三源执行体 + 经验库/导入）、v2 的 9 个公共入口与 6 个专属入口、工作集数据库侧四项能力，以及 F3 六组契约用例（目标归属 12、审批等待 9、参数校验 23、next 7、部分回看 1、分页 13）、A2 第二批 13 项辅助入口用例与 A3 的 19 项工作集用例。
- 未验证项：真实数据库方言实连、真实模型会话（首选命中/调用数/耗时）、安装版 Desktop；工作集方案通道本身已按宿主现状真实读取（`worksetPlans`）。
- F5 已按第四轮验收报告完成 F5-01～F5-08（见 §4.8）。证据缺口已补齐三项：真实 `NacosService` + 受控底层 dispatch（`ai-v2-nacos-service`）、15 工具失败样本的 next 统一门禁（`ai-v2-next-gate`）、真实 `ConnectionService` + 真实审批 + 挂起结果 + 受控 Worker 的组合链路（`ai-v2-approval-chain`）。F5-04 的方案通路现在用**真实 provider + 真实宿主 shape**（`test/workset-host-plan.test.mjs`）；仍非端到端的是真实 Nacos/数据库实例。
- F5 全量 2977 项中 13 项失败与 F4 同集（5 项既有界面批次 + 8 项 `getaddrinfo ENOTFOUND fixture`），未发现本批引入的新失败；真实数据库/模型会话侧仍 `NOT_RUN`。

为什么 A1 拆成两批：方案第 1 节与评审章程 §5 要求「缺陷修复、行为保持重构、公共接口变更分开」。只读五入口先落地，可以先钉住目标判定、参数校验与分页出口这三块共用契约；`db_execute` 会同时改动审批/审计/脱敏/文件交付的接入面，单独一批更容易验证回滚。工作集侧 E1–E4 未就绪时，A3 也只能做到候选定义，无法给出端到端结论。

## 8. 交 Codex 核验的入口（对应方案第 9 节）

| 方案要求 | 本台账位置 | 证据等级 |
| --- | --- | --- |
| 分支/HEAD/工作树/版本/环境/改动文件 | §0、§0.2 | 已记录 |
| 每批目标/旧行为/实现/测试/回滚范围 | §1、§2.1–§2.4、§3、§4、§4.1、§4.2、§4.3、§4.4 | B 批先红后绿；R1/A2 执行体抽取为行为保持（抽取前后同批用例均通过）；A1/A2 新增候选定义为新增能力；§4.2–§4.4 为三轮验收问题逐项修复，含真实二次调用、审批等待与六项反向验证 |
| 24 旧工具 → 15 入口的实际映射 | §1.2 给出 v1 侧 24 个定义与字节数；§4/§4.1/§4.5 给出 v2 的 9 个公共入口、六个专属入口原名保留及其跨源映射；15 个目标名称与路由由 `test/ai-v2-aux-tools.test.mjs` 断言 | v1 已实测；v2 注册面已齐全，生产未切换 |
| T01–T14 | 未逐项录制。已覆盖其中 T03（多候选/无匹配，v2 亦覆盖）、T04（照抄 next 与换代）、T05 部分（落盘快照 stale）、T06 部分（editor 混参与空文档，v2 亦覆盖）、T07（Redis 空页游标）、T08 部分（Kafka 游标对照）、T09 部分（Nacos 分页） | 部分覆盖，其余 `NOT_RUN` |
| 每条验证命令与结果 | §5 | 已记录，含既有失败与未运行原因 |
| E1–E4 | §6 | 已登记，均未联调 |
| 尚未验证项 | §7 | 已列 |

建议 Codex 独立复核时优先做六件事：

1. **换连接组合**：用两条同名但不同主机/不同库的 SQL 连接，直接照抄 `database_catalog` 回执里的 `next`，核对执行记录的 `connectionId` 是否仍是 A（`test/ai-target-fidelity.test.mjs` 的用例可直接改写）。
2. **故障注入**：把 `src/host/ai-tool-registration.ts` 里 `effective` 的赋值删除，确认 B1/B3 两组用例重新变红——这一层是本轮四处修复的共同根因，若删除后仍绿，说明用例没有真正覆盖路由层。
3. **反向用例**：给 `catalogInsteadOfSql` 加一条 `WHERE note='information_schema'` 的业务 SQL，确认不会被拦（`test/ai-error-guidance.test.mjs` 最后一项已覆盖，建议换真实方言再核一次）。
4. **v2 目标判定**：把 `src/host/ai-v2-target.ts` 的 `resolveV2Target` 末尾改成「取 live[0]」，`test/ai-v2-sql-contract.test.mjs` 的多候选用例应重新变红；再用两条同名不同环境的连接验证 `environment` 收窄与 `TARGET_CONFLICT`。
5. **写入目标约束**：给 `db_execute` 传一条 `INSERT` 且不带 `connectionId/target`，应得到 `TARGET_REQUIRED` 且零登录零派发；删掉 `ai-tools-v2.ts` 里的 `write && !explicitTarget` 分支后，「无目标写入被拒」用例应重新变红。
6. **A2 第二批**：把 `db_templates` 的 `withV2Target` 包裹删掉，「异常归属」用例应重新变红；再把 `resolveKnowledgeTarget` 里「target 指向 Nacos」的分支删掉，「Nacos 不是经验库」用例应重新变红。两条都已实测。


## 9. F6-02 工作集版本复核贯穿全部异步执行链

### 修改前问题

- 触发条件：v2 工具在「方案解析完成」之后仍要跨登录、目录读取、写审批、Worker 排队等等待动作；等待期间宿主换版或目标被移出方案。
- 原始调用链：`settleTarget`/`settleSource`/`db_execute` → `ensureV2TargetLive` → `checkV2PlanRevision` 一次 → 目录读取 / 审批 / 排队 → Worker 派发。清单中的四处 `checkV2PlanRevision` 都在登录返回那一刻，之后的等待全部没有复核。
- 预期行为：方案变化后，尚未派发的业务操作（SQL 读、SQL 写、Redis 命令、Kafka 读写、Nacos 写）一律零派发，回执为 `PLAN_CHANGED` 且 `attempt.sent=false`。
- 实际行为：元数据读取、审批等待、业务排队期间换版后，旧方案算出的目标继续执行；Nacos 更是审批后仍会读基线、校验 MD5、提交变更。

### 修改文件

| 文件 | 修改函数/位置 | 修改原因 |
| --- | --- | --- |
| `src/host/ai-v2-plan.ts` | 新增 `createV2PlanGuard` / `V2PlanGuard` / `planChangedReceipt` / `connectionChangedReceipt` / `cancelledReceipt` | 只保存 `{sessionId, revision, connectionId, generation}` 不可变快照，每次复核重新向可信提供器取当前方案；不持有可变方案对象 |
| `src/host/text-operation-runner.ts` | `TextExecutionRequest.options.beforeDispatch`、`TextOperationRunner.run` 的 `validate`、新增 `holdDispatchGuard`/`dispatchGuardOf` | 复用既有 `beforeDispatch` 机制，在真正发给 Worker 前复核；登记表让执行链只用 `callId` 就能取回复核（`ai-tools.ts` 本轮禁改，没有参数通道） |
| `src/host/ai-tools-v2.ts` | 新增 `planGuardOf`/`withDispatchGuard`；`settleTarget`/`settleSource` 返回 `guard`；`db_read` 元数据后复核；`db_read`/`db_execute`/跨源读的派发用 `withDispatchGuard` 包裹 | 有方案才建守卫；无方案零额外依赖 |
| `src/host/ai-tools-v2-dedicated.ts` | 新增 `planGuardOf`；`kafkaRun`/`nacosRun` 用 `holdDispatchGuard` 包裹业务调用 | 六个专属入口的审批与提交同样跨等待 |
| `src/host/data-sources/redis/ai-actions.ts` | `runRedisAiOperation` 在 `updateExecutionDocument` 之前调用 `dispatchGuardOf(execution.callId)` | 与 AbortSignal/generation/document 检查同一阶段，且早于文档更新 |
| `src/host/data-sources/kafka/ai-actions.ts` | `runKafkaAiOperation` 在 `parseKafkaCommand` 之后、`getExecutionDocument` 之前复核 | 审批通过后、读写文档之前 |
| `src/host/data-sources/nacos/ai-actions.ts` | `runNacosAiOperation` 审批后复核，并把同一函数作为 `validateExtra` 交给 `sourceNative` | 让 Nacos 内部的「读基线 → 校验版本 → 预览 → 提交」共用同一次复核 |
| `src/host/data-sources/module-types.ts` | `SourceNativeTargetRequest.validateExtra` | 组合 `explorerTarget` 与方案复核 |
| `src/host/connection-service.ts` | `sourceNative` 的 `validate` 组合 `request.validateExtra?.()` | 无需改动 `nacos-service.ts` 的 5 处 `validate()` 即可覆盖提交前 |
| `src/host/ai-tool-contract.ts` | `failureCategory` 与 `PRE_DISPATCH_ERROR_CODES` 各加 `PLAN_CHANGED` | 防止统一异常归类把 `PLAN_CHANGED` 降级成 `execution-failed`；仅此一处 |
| `test/ai-v2-plan-guard.test.mjs`（新增） | G01–G12 + G05b | 全部使用可控 Promise 挂起 |

### 修复前失败证据

先建测试后改实现（`node --experimental-strip-types --test --test-timeout=15000 test/ai-v2-plan-guard.test.mjs`）：

```text
✔ should skip every SQL when the plan changes during auto login
✖ should read metadata once and skip the main query when the plan changes during the catalog read
✖ should keep the worker untouched when the plan drops the target during write approval
✖ should skip the document update and the Worker command when the plan changes during Redis approval
✖ should publish nothing when the plan changes during a single Kafka produce approval
✖ should publish nothing when the plan drops the target during a batch Kafka produce approval
✖ should submit nothing to Nacos when the plan changes during publish approval
✖ should delete nothing from Nacos when the plan disappears during delete approval
✖ should keep the worker untouched when the plan changes while the query waits for dispatch
✖ should report a stale connection instead of reusing the old generation when the link reconnects while waiting
✔ should run the write exactly once when the plan is unchanged during approval
✔ should keep the original execution semantics when no workset plan is provided
ℹ pass 3 / fail 9
```

G01/G11/G12 修复前即通过，作为「不得回归」的护栏保留。Nacos 提交前用例（G07b）在实现之后补入，用上表第四条反向变异证明它确实依赖本轮新增的 `validateExtra`。

最终：`node --experimental-strip-types --test test/ai-v2-*.test.mjs test/workset-*.test.mjs test/ai-tool-contract.test.mjs` → **362 项全绿**（基线 348 + 本批 14）。

### 修复后验证

| 编号 | 挂起位置 | 断言的实际计数（修复后） |
| --- | --- | --- |
| G01 | SQL 自动登录 | 登录 1、`runSharedQuery` 0 |
| G02 | SQL 列元数据 | `executeCatalogTool` 1、`runSharedQuery` 0、回执 `metadataRead=true` 且 message 说明主查询未执行 |
| G03 | SQL 写审批（移除目标、版本不变） | 审批 1、Worker query 0、文档发布 1（原语义）、无额外覆盖、`attempt.sent=false`、`expectedRevision=currentRevision=3` |
| G04 | Redis 审批 | `updateExecutionDocument` 0、`executeText` 0、`attempt.sent=false` |
| G05/G05b | Kafka 单条审批 / Kafka 读取登录 | `executeText` 0、文档更新 0 |
| G06 | Kafka 批量审批（移除目标） | `executeText` 0 |
| G07/G08 | Nacos 发布审批 / 删除审批（方案取消） | `sourceNative` 0 |
| G07b | Nacos 提交前（真实 `NacosService`，基线读取时换版） | 基线读取 1、真实写入 0，证明内部第 4 处 `validate()` 覆盖提交 |
| G09 | 业务排队（`executeText` 入口挂起） | Worker query 0 |
| G10 | 等待期连接重连 | `CONNECTION_STALE`、`runSharedQuery` 0 |
| G11 | 审批无变化 | Worker query 1、`ok=true` |
| G12 | 无工作集 | `runSharedQuery` 1、无 `applied` |

真实链路（真实 `ConnectionService` + 真实 `TextOperationRunner` + `test/fixtures/sql-operation-worker.mjs` 打点）下 G03/G09/G11 的派发次数即 Worker 打点文件里的 `action=query` 条数。

### 反向验证

| 临时撤销 | 重新失败的用例 | 恢复后 |
| --- | --- | --- |
| `ai-tools-v2.ts` 里 `db_read` 元数据后的 `target.guard?.check()` | G02 | 14/14 全绿 |
| `redis/ai-actions.ts` 里 `dispatchGuardOf(execution.callId)?.()` | G04 | 14/14 全绿 |
| `text-operation-runner.ts` 里 `validate` 的 `beforeDispatch?.()` | G03、G09 | 14/14 全绿 |
| `nacos/ai-actions.ts` 里传给 `sourceNative` 的 `validateExtra` | G07b（回执变成 `ok:true`，真实写入发生） | 14/14 全绿 |

### 回归影响

- v1：不登记复核，`dispatchGuardOf` 一律 `undefined`；`sourceNative` 的 `validateExtra` v1 不传，`validate` 与以前等价。
- v2 有方案：新增派发前复核，正常路径（G11）仍是一次审批、一次派发、一天文档发布。
- v2 无方案：不创建守卫，G12 与既有 `ai-v2-workset-dispatch` 用例一致。
- 统一失败回执：`PLAN_CHANGED` 保留原 code、`category=connection-changed`、`phase=check`、`effect=none`、`retryable=false`、`next` 指向 `db_status`；具备 `attempt` 的工具 `sent=false`。
- 既有 `checkV2PlanRevision`、generation、revision、controller 检查全部保留，未删除或替换。

### 回滚范围

- 整批回滚：`ai-v2-plan.ts` 的守卫三个 receipt 构造器与 `createV2PlanGuard`、`text-operation-runner.ts` 的 `options.beforeDispatch` 与登记表、`ai-tools-v2.ts` 的 `planGuardOf`/`withDispatchGuard` 与两处调用、`ai-tools-v2-dedicated.ts` 的两处包裹、三源 `ai-actions.ts` 的三行复核、`module-types.ts` 的 `validateExtra`、`connection-service.ts` 的 `validate` 组合、`ai-tool-contract.ts` 的两处 `PLAN_CHANGED`。
- 单文件回滚不影响其他链路：各入口的守卫登记彼此独立。

### 未覆盖项

- 真实数据库方言实连、真实模型会话：`NOT_RUN`（方案通道已按 `worksetPlans` 现状真实读取）。
- 真实 Kafka/Nacos 实例：两源的「派发前复核」用受控服务验收，真实实例未跑。
- `attempt.layer` 在派发前仍沿用既有生成逻辑报 `transport`（本轮只保证 `sent=false`，未改 next/attempt 生成）。

## 10. F6-05 预热并发、取消和缓存复用最终处理

### 修改前问题

- 触发条件：同一会话对同一方案重复确认（两个等待者共享同一 Promise）后，再换版 / 取消会话 / 卸载插件。
- 原始调用链：`WorksetPreparer.prepare()` 命中复用时返回 `current.promise.then(result => result.results.some(cancelled) ? this.start(input, ...) : {...result, reused: true})`；旧等待者在 then 回调里**绕过修订与任务身份判定直接 `start()`**。
- 预期行为：旧等待者只交回失效/取消结果；`entries` 里登记的仍是新修订；取消或卸载后不再有任何派发。
- 实际行为（任务书 §5.1 T1–T10）：T5 用户切到 revision=2 后旧 revision=1 被取消，T7 第一个 Promise 返回 cancelled，T8–T9 第二个等待者进入 then 并 `start(revision=1)`，T10 已登记的 revision=2 被覆盖回 revision=1；`cancelSession`/`dispose` 之后同一条 then 回调仍能复活任务。
- 另两处同类缺陷：`current(input)` 只比较 `entries.get(sessionId)?.revision === input.revision`（不校验 entry 身份，同修订换参数时旧任务仍认为自己是当前任务）；`run()` 在 `Promise.all` 后直接汇总（目标 A 已 ready、B 仍在预热时 A 重连，汇总仍带 A 的旧 `verified`）。

### 修改文件

| 文件 | 修改函数/位置 | 修改原因 |
| --- | --- | --- |
| `src/host/workset-prepare.ts` | `prepare()` | 提前取消（`external.aborted`）直接返回取消结果且不登记任务；复用分支改为调用 `reuse()` |
| `src/host/workset-prepare.ts` | 新增 `reusable()` / `reuse()` | 复用前判定同修订 + 同指纹 + 未取消 + 选中目标快照未变；等待后复核「是否已卸载 / 是否仍是原 entry / 结果是否已取消 / 选中目标快照」，失效只返回 `empty()`，**不再自行 `start()`** |
| `src/host/workset-prepare.ts` | `start()` / `Entry` | `Entry` 增加 `sessionId`；`run()` 改为接收 entry 而不再传 signal |
| `src/host/workset-prepare.ts` | `current(input)` → `stillCurrent(entry)` | 用 `this.entries.get(sessionId) === entry` 判身份（同修订换参数同样失效），叠加未取消、未卸载 |
| `src/host/workset-prepare.ts` | `run()` + 新增 `summarize()` / `targetChanged()` | 汇总前复核任务身份、修订与每个已选目标的代次/在线状态，只失效受影响的目标 |
| `src/host/workset-prepare.ts` | 新增 `targetStale()` / `interrupted()`；新增 `warmTable()` | 把单表预热从 `prepareTarget()` 抽出（`prepareTarget` 由 96 行降到 69 行），取消/换代判定收敛到一处，`schemaOf()` 仍只算一次 |
| `test/workset-prepare.test.mjs` | 新增 P01–P15 与 `deferred()` / `dispatchGate()` / `registered()` | 事件驱动的挂起与放行，不依赖 `setTimeout`；P12 用真实 `ConnectionService` + 受控 Worker 的分开计数 |

未改 `src/host/connection-catalog-gateway.ts` 与 `src/host/catalog-cache.ts`：§5.5 的测量数据（见下）证明现有「取得执行名额后复查缓存」已足够，不需要新增缓存层或合并层。

### 修复前失败证据

按任务书要求做反向变异复现原文缺陷（变异后跑 `node --experimental-strip-types --test --test-timeout=15000 test/workset-prepare.test.mjs`）：

1. 把 `reuse()` 的失效分支改回原文的 `this.start(input, fingerprintOf(input))`：

```text
✖ P03 should not revive the old revision when a shared waiter resumes after a plan switch
  AssertionError [ERR_ASSERTION]: 旧等待者不得触发第三次派发
    actual: 4,
    expected: 2,
✖ P04 should not restart a cancelled session from a shared waiter
  AssertionError [ERR_ASSERTION]: 取消会话后旧等待者不得重新派发
    actual: 3,
    expected: 1,
✖ P05 should never start a warm again after dispose
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
    actual: 1,
    expected: 0,
ℹ pass 32 / fail 3
```

`actual: 4` 即 T9/T10 的直接证据：旧等待者自行重启，向 Worker 多派发了一次；P05 的 `actual: 1 / expected: 0` 是 `entries.size`——卸载后又被旧 Promise 重新登记了任务。

2. 去掉 `summarize()` 的汇总复核（`alive` 恒真、`now` 用开始时的快照）：

```text
✖ P07 should drop the verified result of a target that reconnected while another target was still warming
  AssertionError [ERR_ASSERTION]: A 在等待期间重连，不能返回旧的 ready
    actual: 'ready',
    expected: 'cancelled',
ℹ pass 34 / fail 1
```

### 修复后验证

`node --experimental-strip-types --test test/workset-prepare.test.mjs` → **35 项全绿**（原有 20 项断言逐条保留，新增 P01–P15）。

| 编号 | 挂起/观察方式 | 断言的实际计数（修复后） |
| --- | --- | --- |
| P01 | 同修订两次确认并发 | `executeCatalogTool` 1；`reused` = false / true |
| P02 | 同修订三个等待者 | 派发 1；`reused` = false/true/true；`entries.size` 1 |
| P03 | 两个等待者 + 中途换版（T1–T10） | 派发 2（**旧等待者零额外派发**）；旧等待者 `reused=false`、`stale=true`、结果 `cancelled`；`entries` 登记的 revision=2；再确认 revision=2 `reused=true` |
| P04 | 两个等待者 + `cancelSession` | 派发 1；两者 `cancelled`；`stale=false`；`entries` 为空 |
| P05 | 两个等待者 + `dispose` | 派发 1；两者 `cancelled`；卸载后再确认零派发、`entries.size` 0；新实例可重新准备 |
| P06 | 同 revision 换参数 + 重复确认新参数 | 派发 2（旧 entry 不覆盖新 entry）；旧结果 `cancelled`；新结果 `ready`；重复确认复用新 entry；登记 entry 未中止 |
| P07 | A 完成、B 等待时 A 重连 | A `cancelled` 且 `remote != verified`；B/C 均 `ready` + `verified` |
| P08 | 排队期间取消 | 派发 1；结果 `cancelled` 且非 `verified` |
| P09 | 外部信号提前取消 | 派发 0、`entries` 为空；随后正常确认派发 1 且 `ready` |
| P10 | 取消后重新主动确认 | 首次 `cancelled`；再次确认 `reused=false`、`ready`，派发合计 2 |
| P11 | 未选连接 `sql-b` 重连 | 在跑的 `sql-a` 仍 `ready` + `verified`，派发 1；重复确认 `reused=true` |
| P12 | 前台读取与预热读同一对象（真实 Worker） | 见下方 §5.5 计数 |
| P13 | 预算 8+1 | 派发 8；第一目标 `ready`/warmed 8；第二目标 `partial`/warmed 0/`OBJECT_BUDGET_EXHAUSTED`/`remote=not-attempted` |
| P14 | 同连接两目标 | 宣告第二目标排队时派发仍为 1；最终 2，两个 `ready` |
| P15 | 三目标并发 | 前两个进入后计数停在 2；第三个在名额释放后派发，最终 3 个 `ready` |

§5.5 测量（`ConnectionService` + `test/fixtures/database-worker.mjs` + `DSH_DB_WORKER_DISPATCH_LOG`，MySQL 方言，同一连接同一代次）：

| 指标 | 参照：单次冷读取 | 场景 A：预热 + 前台并发同对象 | 场景 B：两个前台并发同对象 | 场景 D：预热完成后再确认 |
| --- | ---: | ---: | ---: | ---: |
| prepare 调用次数 | 0 | 1 | 0 | 1（命中复用，直接返回旧结果） |
| `executeCatalogTool` 调用次数 | 1 | 2 | 2 | 0 |
| Worker `catalog` 派发次数 | 2（`table` + `indexes`） | 2（= 参照） | 2（= 参照） | 0 |
| 缓存命中次数 | 0 | 1（前台那次调用全部命中） | 1（第二次调用全部命中） | — |

原始测量输出：

```text
参照 单次冷读取 worker dispatches: 2
B 并发两次前台 executeCatalogTool calls: 2 worker dispatches: 2
B detail: ["table","indexes"]
A warm: ready verified foreground ok: true
A executeCatalogTool calls: 2 worker dispatches: 2
A detail: ["table","indexes"]
D 预热复用后 executeCatalogTool calls: 0 worker dispatches: 0
```

即：同一代次、同一 schema、同一对象、同一详情范围**没有**重复并发派发，`connection-catalog-gateway.ts` 的「取得名额后复查缓存」+ `catalog-cache.ts` 的分键已经满足要求，本轮不新增缓存层。P12 把这一测量固化成断言：`executeCatalogTool` 3 次（参照 1 + 预热 1 + 前台 1），真实 Worker `catalog` 派发总数 = 单次冷读取的 2 次。

### 反向验证

| 临时撤销 | 重新失败的用例 | 恢复后 |
| --- | --- | --- |
| `reuse()` 失效分支改回 `start()` | P03、P04、P05 | 35/35 全绿 |
| `summarize()` 去掉汇总复核 | P07 | 35/35 全绿 |
| `stillCurrent()` 改回只比 `entries.get(sessionId)?.revision` | 无用例变红 | 35/35 全绿 |

第三条必须说明：把身份判定改回「只比 revision」**不会**变红，因为当前所有替换入口（换版、同修订换参数、`cancelSession`、`dispose`）都会先 `abort()` 旧 entry，`abort` 先一步让旧任务失效；原缺陷 T1–T10 里旧等待者的 `start()` 才是绕过这一切的入口。因此 `entries.get(sessionId) === entry` 是按任务书 §5.3 保留的第二道防线（防未来新增「替换但不 abort」的路径），当前调用图下它与 revision 判定等价。这条结论已如实记录，没有为了让它变红去改动调用图。

### 回归影响

- v1：`WorksetPreparer` 目前只有 F4-08 的候选实现，尚未接入注册链（`register.ts` 未调用），v1 工具全部不经过它。
- v2：同样未接入；预热行为变化只体现在本模块的返回结果上。
- 无工作集：`warm` 未开启时仍零远端派发（原用例保持）。
- 有工作集：正常路径（一次确认一次预热）行为不变；变化只在重复确认、换版、取消、卸载、中途重连这些异步组合上，且都是收紧（不再返回旧 `verified`、不再自行重启）。
- `PrepareResult.stale` 语义新增一种用法：旧等待者在等到的任务失效且已登记修订更新时返回 `stale=true`；修订未更新（取消/卸载）时仍为 `false`。

### 回滚范围

- 单文件：`src/host/workset-prepare.ts` 的 `prepare` / `reusable` / `reuse` / `start` / `run` / `summarize` / `targetChanged` / `stillCurrent` / `targetStale` / `interrupted` / `warmTable`；`Entry` 的 `sessionId` 字段。
- 测试：`test/workset-prepare.test.mjs` 的 P01–P15 三块辅助函数可整段删除，原有 20 项断言不受影响。
- 未触碰网关与缓存层，因此没有需要回滚的缓存改动。

### 未覆盖项

- 真实数据库：`NOT_RUN`（P12 用受控 Worker 夹具 + 真实 `ConnectionService`、真实网关与缓存，未连真实 MySQL）。方案通道已按 `worksetPlans` 现状真实读取，宿主与 Workset 零改动。
- 真实模型会话与宿主 UI：预热器尚未接入注册链，没有端到端触发路径（属本插件内部待接，不需要宿主改）。
- 前台等待时间（§5.5 指标之一）：本轮只统计次数，未测时延。
- 多会话并发（不同 `sessionId` 之间）的配额争用：本轮只按单会话校验。

## 11. F6-04 统一修复错误建议与下一步调用

### 修改前问题

- 触发条件：任一次工具失败进入统一信封后，模型需要按 `next` 继续调用。旧实现只把 `tool/category/cause/args/v2Surface` 交给建议生成器。
- 原始调用链：`aiToolResult`/`aiToolFailure` → `failureRecord`/`normalizeFailureRecord` → `failureNext(tool, category, cause, args, v2Surface)`；异常上的 `executionId/taskId/phase/effect/executionStatus/lateResult` 完全没有进入建议生成。
- 预期行为：历史回看必须带真实执行标识；写入结果未知/迟到结果/部分成功一律禁止重放；返回式失败与抛出式失败给出同一套结论。
- 实际行为：
  1. 写入口超时没有标识时仍生成 `{tool:'db_history', args:{includeResult:true}}`——一条不含标识、照抄必失败的循环建议；`taskId` 也是空的才补，存在标识为空串仍生成的情况。
  2. `timeoutNeedsHistory()` 只认 `db_execute`/`database_execute_sql`：Kafka 的 produce/tombstone/create-topic/set-group-offsets 与 Nacos publish/delete 超时会被当成只读超时，直接建议重放写入。
  3. 返回式 `unknown-outcome` 建议 `db_status`，抛出式同样，但两者的类别/重试结论各自计算，没有共享规则。
  4. 门禁 `readCeiling(stepArgs)` 直接返回 `stepArgs.limit`，等于拿建议和自己比较，恒真。

### 修改文件

| 文件 | 修改函数/位置 | 修改原因 |
| --- | --- | --- |
| `src/host/ai-tool-contract.ts` | 新增 `FailureNextContext` / `FailureAdvice` / `textOf` / `historyAdvice` / `dispatchFact` / `statusArgsOf` / `causeAdviceOf` / `readTimeoutAdvice` / `categoryAdvice` / `undispatchedAdvice` / `failureAdvice` / `advisoryContext`；`writeAction` 取代 `timeoutNeedsHistory`；`failureRecord`/`normalizeFailureRecord` 改用统一建议器；`FailureRecordInput.facts`、`FailureDetails.taskId/limitCap` | 让建议只依赖一份规范化失败上下文，返回式与抛出式共用同一套规则 |
| `src/host/ai-tool-contract.ts` | 导入 `isKafkaWrite`；新增 `kafkaActionOf` / `NACOS_WRITE_ACTIONS` | 写入属性从实际动作派生（Kafka 任务名→命令层 kind，Nacos 看 action 是否写入），不再维护写入工具名白名单 |
| `src/host/ai-tools-v2.ts` | `runSqlWithTarget` 增加可选 `limitCap` 并在异常上附带；`db_read`/`db_execute` 调用处传入 `target.limitCap`/`resolved.limitCap` | 失败建议必须知道本次实际生效的行数上限，否则方案上限 5 时会建议 200 |
| `test/ai-v2-failure-advice.test.mjs`（新增） | N01–N18（18 项） | 逐条覆盖任务书 4.5 矩阵与 §4.3 一致性 |
| `test/ai-v2-next-gate.test.mjs` | `retryCeiling`/`hardCeiling`/`sourceDefaultOf`/`gateFailures`/`FAILURE_TYPES`；`PARAM_CODES` 补 `TASK_OR_EXECUTION_REQUIRED`/`SCHEMA_REQUIRED`/`INVALID_PAYLOAD`/`VALIDATION_FAILED` | 上限改由「原始请求/来源默认值/方案上限」计算；补 12 类失败与未识别错误码判定 |
| `test/ai-v2-next-executable.test.mjs`、`test/ai-v2-next-surface.test.mjs` | 各 1 条断言 | 旧契约「未知结果 + 无标识 → 指向 status / history」已被 F6-04.1 取代，改为断言空建议 + `retryable=false` + `help` 文案（加强，不是放宽） |

### 修复前失败证据

先按矩阵写测试，在旧实现上运行 `node --experimental-strip-types --test test/ai-v2-failure-advice.test.mjs`：

```text
✖ should refuse any executable suggestion when a SQL write timeout has no identifier
✖ should refuse any executable suggestion when a Redis execution times out without a record
✖ should never replay a single Kafka publish whose result is unknown
✖ should never replay the whole Kafka batch when it partially succeeded
✖ should never replay a Kafka group offset change that timed out
✖ should never replay a Nacos publish that timed out
✖ should never replay a Nacos delete that timed out
✖ should keep the workset cap when a plan-narrowed read times out
ℹ pass 10 / fail 8
```

门禁结论：旧 `readCeiling` 的自我比较在实现改回后仍然通过，所以 §「反向验证」用「恢复标识缺失的 history 建议」与「恢复写入工具名白名单」两条变异证明新门禁会变红。

### 修复后验证

`node --experimental-strip-types --test test/ai-v2-failure-advice.test.mjs test/ai-v2-next-gate.test.mjs` → 23 项全绿（18 + 5）。

| 编号 | 触发条件 | 实际 next / 结论 |
| --- | --- | --- |
| N01 | `db_execute` 超时 + `executionId` | `db_history{executionId:'exec-123', includeResult:true}` |
| N02 | SQL 超时只有 `taskId` | `db_history{taskId:'task-9', includeResult:true}`，无 `executionId` |
| N03 | SQL 写入超时无标识 | `next=[]`、`retryable=false`、`help` 含「无法定位本次执行记录」 |
| N04 | Redis 写入超时无标识 | `next=[]`、`retryable=false` |
| N05 | Kafka 单条发布超时 | `next=[]`，建议 JSON 里不含 topic |
| N06 | Kafka 批量部分成功（`effect=unknown`） | 类别 `unknown-outcome`、`next=[]` |
| N07 | Kafka 调整位点超时 | `next=[]`、`retryable=false` |
| N08 | Nacos publish 超时 | `next=[]`、`retryable=false` |
| N09 | Nacos delete 超时 | `next=[]`、`retryable=false` |
| N10 | Redis read 超时 | `db_read` 原参数，`limit` 字段不存在 |
| N11 | Nacos read 超时 | 同上，不追加 `limit` |
| N12 | Kafka 默认 20 条超时（未指定 limit） | 不追加 `limit`（不会放大到 200） |
| N13 | SQL 请求 10 条超时 | `limit=10` |
| N14 | 工作集上限 5 条 + 超时 | `limit=5`（`limitCap` 随异常进入建议器） |
| N15 | `db_history` 缺标识 | `TASK_OR_EXECUTION_REQUIRED`，next 中不含 `db_history` |
| N16 | v2 专属工具登录失败 | `next[0].tool='db_status'`，回执全文不含 `kafka_status` |
| N17 | 同一失败分别以返回式/抛出式出现（超时+taskId、结果未知+executionId、缺列、无权限） | `category`/`retryable`/`next` 逐项相等 |
| N18 | 迟到结果 | `category=unknown-outcome`、`attempt.sent=true`，回执全文不出现「未执行/未派发」 |

门禁侧新增计数与断言（`ai-v2-next-gate`）：

- 上限：`retryCeiling({originalArgs, kind, planCap})` = `min(原始请求 ?? 来源默认, min(来源默认, 方案上限))`；扩量建议单独用 `hardCeiling` 校验。
- 12 类失败（登录超时、读取超时、执行超时、写入结果未知、审批拒绝、审批取消、连接换代、方案换版、队列中断、缺少字段、缺少表、来源不支持）+ 部分成功，全部逐条过同一门禁。
- 建议原样执行后：不得再现参数类错误码；出现未登记错误码直接判失败；实际派发的业务方法必须属于该工具真实调用链（`db_list/db_describe → executeCatalogTool`、`db_read/db_execute → runSharedQuery` 等），派发连接必须仍是回执目标。
- 截断扩量独立用例：`limit=30` 且方案上限 50 时，建议 `limit>30` 且 `≤50`，并可真的派发到同一连接。

### 反向验证

| 临时撤销 | 重新失败的用例 | 恢复后 |
| --- | --- | --- |
| `historyAdvice` 无标识分支改回 `{tool, args:{includeResult:true}}` | N03–N09 与门禁 12 类用例，合计 8 项 | 23/23 全绿 |
| `writeAction` 改回 `tool === 'db_execute' || 'database_execute_sql'` | N05、N07、N08、N09（4 项） | 23/23 全绿 |
| `runSqlWithTarget` 不再附带 `limitCap` | N14 | 23/23 全绿 |

### 回归影响

- v1：`database_history` 仍是 v1 的历史入口；`database_execute_sql` 超时、`errno` 分类、attempt 判定与原来一致；`database_query` 的迟到结果不再给 `database_status` 建议（契约已改为空建议）。
- v2：公共入口与专属入口的状态引导仍统一指向 `db_status`；只读超时的收窄规则不变，只是多了「不越过本次有效上限」。
- 无工作集：`limitCap` 缺省，收窄规则与 F5-03 完全一致。
- 有工作集：建议行数 ≤ 方案上限（N14）。

### 回滚范围

- `src/host/ai-tool-contract.ts`：本节的 12 个新函数 + `writeAction`/`isKafkaWrite` 导入 + `failureRecord`/`normalizeFailureRecord` 的建议器调用 + `FailureRecordInput.facts` + `FailureDetails.taskId/limitCap`。
- `src/host/ai-tools-v2.ts`：`runSqlWithTarget` 的可选参数与两个调用点。
- 测试：`test/ai-v2-failure-advice.test.mjs` 整文件可删；`test/ai-v2-next-gate.test.mjs` 的辅助函数可整段回退；两条被更新的断言可还原为旧契约（但会重新引入假建议）。

### 未覆盖项

- 真实数据库/Kafka/Nacos 超时与真实执行记录：`NOT_RUN`（N01/N02 用异常上的真实字段，N14 用受控服务 + 模拟方案）。
- `db_execute` 的 SQL 只读语句超时仍按写入口处理（契约层拿不到方言，保守回看），这是有意保留的保守策略，未按方言细分。

## 12. F6-06 专属工具登录前校验和异常归属

### 修改前问题

- 触发条件：六个专属工具（Kafka 5 个 + `nacos_config_write`）在参数非法、只读锁、环境不允许或登录失败时被调用。
- 原始调用链：`execute` → `resolveExclusive` → `ensureV2TargetLive(...)`（**在 try 之外**）→ `try { runKafkaAiOperation/runNacosAiOperation } catch { attachAiTarget }`。业务参数只在执行体里校验，而执行体在登录之后。
- 预期行为：参数非法/只读锁/环境分级在登录前拒绝；登录异常也要带已解析目标与 `phase=check`、`effect=none`；成功与失败都保留实际目标。
- 实际行为：登录抛异常时回执没有 `target`；`partitions:0`、非法批量、非法位点、非法 dataId 都先登录一次才失败。

### 修改文件

| 文件 | 修改函数/位置 | 修改原因 |
| --- | --- | --- |
| `src/host/ai-tools-v2-dedicated.ts` | `kafkaRun`：写入属性改为 `isKafkaWrite(String(operation.kind))`；新增 `kafkaPrecheck`（只读锁、SIT 分级、`formatKafkaCommand` 全量解析）；新增 `loginTarget`（登录异常 `attachAiTarget`）；成功回执补 `target` | 与真实执行共用同一份命令解析，登录前拒绝；异常归属到已解析目标 |
| `src/host/ai-tools-v2-dedicated.ts` | `nacosRun`：新增 `nacosPrecheck`（定位字段/名称规则/只读锁/环境分级，preview 不算写入）；成功回执补 `target` | 配置写入的本地规则先于登录 |
| `src/host/data-sources/nacos/ai-tools.ts` | 新增 `fieldProblem` / `nacosWriteTargetError` | 与 v2 跨源入口同一口径的长度/控制字符规则；`name` 映射成 dataId 时同样受检 |
| `test/ai-v2-dedicated-precheck.test.mjs`（新增） | 6.5 矩阵 15 项 | 逐项统计登录/文档更新/业务派发 |

### 修复前失败证据

先写矩阵，在旧实现上运行 `node --experimental-strip-types --test test/ai-v2-dedicated-precheck.test.mjs`：

```text
✖ should reject an illegal partition count before login（登录 1，预期 0）
✖ should reject an illegal batch message before login（登录 1，预期 0）
✖ should reject illegal group offsets before login（登录 1，预期 0）
✖ should reject a Kafka write on a read-only connection before login（登录 1，预期 0）
✖ should reject a Kafka write outside SIT before login（登录 1，预期 0）
✖ should keep the resolved target when a Kafka login fails（target 缺失）
✖ should reject Nacos writes without the required locating fields before login（登录 1）
✖ should reject an illegal Nacos config name before login（登录 1）
✖ should reject a Nacos write outside SIT before login（登录 1）
✖ should keep the resolved target when a Nacos login fails（target 缺失）
```

### 修复后验证

`node --experimental-strip-types --test test/ai-v2-dedicated-precheck.test.mjs` → 15/15 全绿。

| 场景 | 登录 | 文档更新 | 业务派发 | 关键断言 |
| --- | ---: | ---: | ---: | --- |
| Kafka 非法分区数量（`partitions:0`） | 0 | 0 | 0 | `INVALID_ARGUMENTS` + `phase=check` + `target.connectionId=kafka-a` |
| Kafka 非法批量消息（11 条 / `value:null`） | 0 | 0 | 0 | 前者工具层拒绝、后者命令层拒绝，错误文案含 `Value` |
| Kafka 非法位点参数（`offsets:{0:'not-a-number'}`） | 0 | 0 | 0 | `INVALID_ARGUMENTS`，文案含 `Offset` |
| Kafka 只读连接写入 | 0 | 0 | 0 | `TARGET_READONLY`、`permission-denied`、`retryable=false` |
| Kafka 不允许写入的环境（uat） | 0 | 0 | 0 | `ENVIRONMENT_READ_ONLY`、`target.environment=uat` |
| Kafka 离线登录失败 | 1 | 0 | 0 | `target={connectionId,generation,name,dialect,environment,readOnly}`、`phase=check`、`effect=none`、真实分类 `no-password` |
| Nacos 缺少定位字段（`group:''` / 缺字段） | 0 | 0 | 0 | `INVALID_ARGUMENTS`；缺字段由宿主参数校验先拒，同样零登录 |
| Nacos 非法配置名称（控制字符 / 257 字符） | 0 | 0 | 0 | `INVALID_ARGUMENTS`，文案含「控制字符」「256」 |
| Nacos 缺少版本参数（delete 无 `expectedMd5`） | 0 | 0 | 0 | `nacosWritePlan` 先拒 |
| Nacos 不允许写入的环境（pvt） | 0 | 0 | 0 | `ENVIRONMENT_READ_ONLY` |
| Nacos 登录失败 | 1 | 0 | 0 | 目标 + `phase/effect` 齐全，`nacosWrites=0` |
| 正常在线专属操作 | 0 | 按原流程 | 1 | `executeText` 1 次，成功回执带 `target` |
| 正常离线可登录操作 | 1 | 按原流程 | 1 | `target.generation='gen-new'`（登录后真实代次） |
| 登录后业务失败 | 1 | 0 | 1 | `target.generation='gen-new'`，不回落到旧代次 |
| Nacos preview 与 publish 分开统计 | 0 | 按原流程 | preview 1 / write 0；publish write 1 / preview 0 | 基线读取用 `nacos-config` 计数，最终写入用 `nacos-write` 计数 |

### 反向验证

| 临时撤销 | 重新失败的用例 | 恢复后 |
| --- | --- | --- |
| `loginTarget` 的 try/catch（等价于旧实现：登录在 try 之外） | Kafka / Nacos 两条「登录失败保留目标」 | 15/15 全绿 |
| `kafkaRun`/`nacosRun` 不再调用 `kafkaPrecheck`/`nacosPrecheck` | 8 条登录前拒绝用例（分区、批量、位点、只读、环境 ×2、Nacos 名称、Nacos 定位字段） | 15/15 全绿 |

### 回归影响

- 关闭审批/审计注入时行为不变：`dispatchGuardOf` 与 `planGuardOf` 的语义未改，只是把前置校验挪到登录之前。
- 无工作集：`resolveExclusive` 不受影响；登录前校验只依赖已解析连接引用（`readOnly`/`environment`/`dialect`）。
- 有工作集：`planChanged`/`planGuardOf`/`holdDispatchGuard` 全部保留在新顺序里（登录后复核方案 → 进审批与执行链 → 派发前复核）。
- v1：`nacosWritePlan`、`runKafkaAiOperation`、`runNacosAiOperation` 未改语义；`nacos/ai-tools.ts` 只新增导出，v1 注册不受影响。

### 回滚范围

- `src/host/ai-tools-v2-dedicated.ts`：`kafkaRun`/`nacosRun` 的新顺序、`kafkaPrecheck`/`nacosPrecheck`/`loginTarget`、两处成功回执的 `target`。
- `src/host/data-sources/nacos/ai-tools.ts`：`fieldProblem`/`nacosWriteTargetError` 两个新增导出。
- 测试：`test/ai-v2-dedicated-precheck.test.mjs` 整文件可删。

### 未覆盖项

- 真实 Kafka / Nacos 实例与真实登录：`NOT_RUN`（本轮用受控服务统计登录/文档/派发次数）。
- Nacos 内部「读基线 → 校验版本 → 提交」的真实次数：本轮只验证受控 `sourceNative` 层的 action 计数，真实 `NacosService` 的基线读取次数沿用 F6-02 G07b 的记录。
- 专属工具目前没有 `attempt` 字段，登录失败仍以 `phase/effect/target` 表达「没发」。

<!-- gate-section -->

## 13. 第四批：结构门禁修复与五道永久验收门禁

本轮只做两件事：修掉由前几批改动引入的结构门禁红灯，并把任务书「三、本轮必须建立的永久验收门禁」落成可独立给出结论的测试文件。

### 13.1 结构门禁红灯（F6 改动引入）

#### 修改前问题

- 触发条件：`node --experimental-strip-types --test test/structure-gates.test.mjs`。
- 原始调用链：`collectDuplicates` 按「函数体归一化后 ≥100 字符且跨文件相同」判定重复。
- 预期行为：同一读法只保留一份实现。
- 实际行为：`src/host/ai-tools-v2-sources.ts` 与 `src/host/workset-capabilities.ts` 的 `textOf` 函数体完全相同（归一化后 104 字符），门禁 15/16。

#### 修改文件

| 文件 | 修改位置 | 修改原因 |
| --- | --- | --- |
| `src/host/ai-v2-target.ts` | 新增导出 `v2TextOf` | 三个文件都已在用该模块的 v2 工具/方案类型，放这里不引入新依赖 |
| `src/host/ai-tools-v2-sources.ts` | 删除本地 `textOf`，14 处调用改 `v2TextOf` | 去重复实现 |
| `src/host/workset-capabilities.ts` | 删除本地 `textOf`，4 处调用改 `v2TextOf` | 去重复实现 |
| `src/host/ai-tool-contract.ts` | 删除本地 `textOf`（单行版，未触发门禁但同形），10 处调用改 `v2TextOf` | 一并收敛，避免下次再长出第三份 |

语义保持：「trim 后非空字符串，否则 `undefined`」完全一致；`ai-tool-contract` 原来的单行写法 `value.trim() ? value.trim() : undefined` 与共享实现逐值等价（非字符串 → `undefined`、空白串 → `undefined`、其余 → trim 结果）。

#### 修复后验证

- `node --experimental-strip-types --test test/structure-gates.test.mjs` → 16/16 通过（修复前 15/16）。
- AI 相关套件：412 → 448 项（本轮新增 36 项门禁用例），全绿。
- `npm run typecheck` 通过。

### 13.2 门禁一 · 候选注册一致性

- 文件：`test/ai-v2-gate-registry.test.mjs`（5 项）。
- 装配：`createSurface({ service, extras: [registerV2CandidateTools], v1: false })`；另用一层注册计数器包住 `ctx.tools.register`，把「注册动作」按次记账（`tools` 是 Map，只数最终表会漏掉重复注册）。

| 断言 | 判据 |
| --- | --- |
| 9 公共 + 6 专属 = 15 | 注册动作 15 次、名称集合精确等于 `V2_TOOL_NAMES + V2_DEDICATED_TOOLS` |
| 无重复注册 | 名称排序后相邻重复数为 0；表大小 15 |
| 无旧版混入 | 18 个 v1 名称（`database_*`、`kafka_status/topics/peek/groups/produce_batch`、`redis_status/key`、`nacos_status/namespaces/config/services`）全部不在表内；无 `database_` 前缀 |
| 帮助入口真实存在 | 未知 topic 返回的清单里，除 `workflow` 外每一项都能注册表命中，且 `db_status topic=<x>` 可读出 guide |
| 建议引用真实存在 | workflow 指南正文里出现的每个 `db_*` 名称都必须注册；15 个工具的失败回执 `next[].tool` 全部注册 |

偏差（已在报告中登记）：任务书示例同时挂 `registerV2CandidateTools` 与 `registerV2DedicatedTools`，但前者内部第 1339 行已经调用后者，且 extras 的第 6 个实参是 `{ planFor }` 选项对象——再挂一次会把该对象当 `planFor` 函数调用并让六个专属入口注册两次。门禁因此按生产形态只挂候选注册，并用「注册动作计数」证明专属入口没有被漏掉、也没有被重复注册。

反向变异：临时注释 `ai-tools-v2.ts:1339` 的 `registerV2DedicatedTools(...)` → 3 项变红（注册数 9≠15、`kafka_create_topic 未注册`、失败建议引用未注册工具）→ 还原后 5/5 绿。

### 13.3 门禁二 · 工作集派发一致性

- 文件：`test/ai-v2-gate-dispatch.test.mjs`（4 项）。
- 助手扩展：`test/helpers/ai-tool-harness.mjs` 末尾**追加** `traceInvocation()`，一条调用记 12 个字段：原始请求、方案 revision、解析后 connectionId、实际 generation、有效上限、有效行数、登录次数、审批次数、文档更新次数、业务派发次数、实际请求参数、最终回执。未改动任何已有函数。

| 用例 | 目标 / 代次 | 关键实测 |
| --- | --- | --- |
| D01 `db_read` table（target=订单库，无 limit） | sql-a / gen-sql-a | 有效上限 50，派发 `schema=orders`、`limit=50`、`LIMIT 50 OFFSET 0`，登录 0 / 审批 0 / 文档 0 / 业务 1 |
| D02 同表 target=验收库 | sql-b / gen-sql-b | 默认 schema `orders_uat`、上限 200（UAT 目标无 readRows 限制） |
| D03 `db_list` table | sql-a | `executeCatalogTool {kind:'tables', schema:'orders', offset:0}` |
| D04 `db_describe` table | sql-a | `executeCatalogTool {kind:'table', schema:'orders', table:'orders'}` |
| D05 `db_read` key / D06 `db_list` key | redis-a | `executeRedisReadTool`（read / keys），不追加 limit |
| D07 `db_read` topic | kafka-a | `PEEK "order-events" PARTITION 0 FROM BEGINNING LIMIT 10`（方案默认 10），文档更新 1 |
| D08 `db_read` config | nacos-a | `sourceNative nacos-config {namespaceId:'dev', group:'ORDER_GROUP'}`（方案默认值） |
| D09 `db_execute` redis | redis-a | 审批 1、文档 1、`executeText 'GET order:1'` |
| D10 `kafka_produce` | kafka-a | 审批 1、文档 1、`PRODUCE {...}` |
| D11 `nacos_config_write` preview | nacos-a | `sourceNative nacos-preview`，零写入 |

附加断言：`applied` 只在来源真的限制行数时出现（SQL 有、Redis/Nacos/Kafka 无）；无方案时 `revision/applied` 为空、`schema=order_db`、`limit=500`（原语义）；方案内没有适用来源时 `TARGET_*` 拒绝且 `control.dispatch` 为空数组。

反向变异：`computeLimit` 的 `effectiveLimit` 由 `Math.min(requested, limitCap)` 改成 `requested` → D01「实际请求参数.limit 与期望不符」、`applied` 断言变红 → 还原后 4/4 绿。

### 13.4 门禁三 · next 原样调用

- 文件：`test/ai-v2-gate-next.test.mjs`（5 项）。
- 语料：15 个工具的必然失败样本 + 14 类失败信封（登录/读取/执行超时、含 executionId、仅 taskId、结果未知、审批拒绝/取消、连接换代、方案换版、队列中断、缺字段、缺表、迟到结果）+ 返回式部分成功 + 截断成功。

| 断言 | 判据 |
| --- | --- |
| 工具实际存在 | `surface.tools.has(step.tool)` |
| 参数结构合法 | 按**注册的 `parameters.schema`** 校验：必填齐全、6 种类型（含 `oneOf`）、`enum` 成员、不存在未声明字段、不存在 `undefined` 值 |
| 目标没有变化 | 业务建议必须 `args.connectionId === receipt.target.connectionId`；`db_status/db_history/db_templates/db_import` 属辅助入口不要求钉住 |
| generation 正确 | 显式 `args.generation` 必须等于 `receipt.target.generation` |
| 读取范围符合约束 | `limit ≤ min(原始请求 ?? 来源默认, min(来源默认, limitCap))` |
| 不重复未知结果写入 | 结果未知/迟到结果样本的 `next` 里不得出现 6 个写入工具（阳性对照：语料里必须真的有未知结果样本） |
| 可原样再次调用 | 逐条执行：不得出现 13 个参数类错误码，不得出现未登记失败码，实际派发连接必须仍是回执目标 |
| 覆盖度 | 语料必须覆盖 15 个工具 + 全部失败类型 + 带 executionId / 仅 taskId 的 history 建议 |

反向变异：把 `historyAdvice` 的 executionId 分支参数改成 `{ executionId, includeResult: true, limit: '20' }`（类型不符）→ 「参数 limit 类型不符」与「原样执行被参数拒绝」两项变红 → 还原后 5/5 绿。

### 13.5 门禁四 · 异步状态变化

- 文件：`test/ai-v2-gate-async.test.mjs`（12 项，全部用可控 Promise，无 `setTimeout` 猜时机）。

| 等待位置 | 注入的变化 | 实测结论 |
| --- | --- | --- |
| 登录 | 方案换版 | `PLAN_CHANGED`，登录 1 次、SQL 0 次 |
| 登录 | 换版同时移除目标 | `PLAN_CHANGED`，`expectedRevision 3 / currentRevision 4`，SQL 0 次 |
| 目录读取 | 连接重连（gen-a→gen-b） | `CONNECTION_STALE`，元数据读 1 次、主查询 0 次、`currentGeneration=gen-b` |
| 审批（Redis） | 用户接管文档 | `DOCUMENT_TAKEOVER`，文档更新 0、命令 0 |
| 审批（Redis） | 文档被修改（revision 变化） | `DOCUMENT_CHANGED`，文档更新 0、命令 0 |
| 审批（Redis） | 会话取消（AbortSignal） | `CANCELLED`，命令 0 |
| 执行队列（真实链路） | 方案换版 | `PLAN_CHANGED`，Worker 查询 0 |
| 实际派发（真实链路） | 连接重连 | `connection-changed`（「连接已变化」），Worker 查询 0 |
| 预热 | 方案换版 | 旧修订 `cancelled`、`remote≠verified`；新修订 `ready`；总派发 2 次 |
| 预热 | 取消会话 | `cancelled`、排队第二张表不派发（总 1 次） |
| 预热 | 插件卸载 | `cancelled`，卸载后零派发 |
| 缓存复用 | 选中目标重连 | `reused=false`，重新真实读取（总 2 次） |

反向变异：`checkV2PlanRevision` 直接 `return undefined` → 两条登录用例变红（SQL 落到 Worker、回执 `ok:true`）→ 还原后 12/12 绿。

### 13.6 门禁五 · 真实业务层组合测试（C 层）

- 文件：`test/ai-v2-gate-business.test.mjs`（10 项）。
- 层级：真实 `ConnectionService` + 受控 Worker（`sql-operation-worker` 打点文件）、真实 `nacosModule.native` 端口 + 受控 dispatch、真实 `createWriteApprover` + v2 候选注册。保留 `test/ai-v2-approval-chain.test.mjs` 的 v1 四条用例不动。

| 用例 | 层级 | 实测结论 |
| --- | --- | --- |
| SQL 省略 limit | C | 回执 `applied{requestedLimit:null,effectiveLimit:50,limitCap:50}`；Worker 收到 `limit=50` 且 SQL 含 `LIMIT 50 OFFSET 0` |
| SQL 审批等待期间方案换版 | C | `PLAN_CHANGED`、`attempt.sent=false`、Worker 查询 0；文档按原逻辑只发布一次且不被换版覆盖 |
| SQL 审批通过（v2 注册链 + 真实审批） | C | Worker 查询 1 次 |
| SQL 审批拒绝 | C | `permission-denied`、`effect=none`、Worker 0 |
| Redis 审批等待期间方案换版 | C | `PLAN_CHANGED`、Worker `redis-command` 0 |
| Kafka 登录失败 | C | `phase=check`、`effect=none`、`target.{connectionId,dialect}` 保留、连接仍离线 |
| Kafka 审批等待期间方案换版 | C | `PLAN_CHANGED`、Worker `kafka-produce` 0 |
| Kafka 审批无变化 | C | Worker `kafka-produce` 1 次 |
| Nacos preview/publish/delete | C | 每步基线读取 +1（总计 4 次 `nacos-config`），写入仅 publish/delete 各 1 次（`kind=create` → `kind=delete`），preview 零写入 |
| 前台与预热同对象 | C | 服务层调用 3 次（参照 1 + 预热 1 + 前台 1），Worker `catalog` 只真实派发 1 次/对象 |

反向变异：`text-operation-runner` 的 `beforeDispatch?.()` 改成 `void beforeDispatch` → 「SQL 审批换版」变红（Worker 收到写请求、回执 `ok:true`）→ 还原后 10/10 绿。

### 13.7 本轮最终验证

#### 命令与真实输出摘要

```text
npm run typecheck
  tsc -p tsconfig.host.json && tsc -p tsconfig.client.json   → 退出码 0

node --experimental-strip-types --test test/ai-v2-*.test.mjs test/workset-*.test.mjs test/ai-tool-contract.test.mjs
  tests 448 / pass 448 / fail 0   （基线 412，新增 36）

node --experimental-strip-types --test test/structure-gates.test.mjs
  tests 16 / pass 16 / fail 0     （修复前 15/16）

npm test
  tests 3125 / pass 3111 / fail 14

npm run build
  Built host ESM, DSH client factory, isolated preview and standalone server.   → 退出码 0
```

#### `npm test` 的 14 项失败（逐条名称 + 归因，均非本轮引入）

| # | 用例 | 归因 |
| --- | --- | --- |
| 1 | `published redis Worker normal initializes its actual source before ready` | 环境：`AssertionError: getaddrinfo ENOTFOUND fixture`（`test/connection-worker-contract.test.mjs`，Redis 客户端解析主机名 `fixture` 失败） |
| 2 | `published redis Worker test initializes its actual source before ready` | 同上 |
| 3 | `published Redis Worker restamps an adopted candidate bucket with the real connection id` | 同上（同一 Redis 客户端连接失败链） |
| 4 | `published Redis Worker keeps an active DB1 client when DB2 is opened` | 同上 |
| 5 | `cancelling a Redis read keeps the shared client alive` | 同上 |
| 6 | `cancelling a Redis read does not quarantine the shared resource for the next read` | 同上 |
| 7 | `a Redis revive while a read is in flight retires the old client only after the read releases its lease` | 同上 |
| 8 | `a Redis revive repairs both the transport and a requested database client` | 同上 |
| 9 | `cell detail keeps editing after switching to JSON/XML and searches while editing` | 界面/样式批次（前端，与本轮宿主侧改动无关） |
| 10 | `B-59 list refresh invalidates the shared statistics key as well as reloading nodes` | 界面/样式批次 |
| 11 | `maintenance reason hides as a whole segment at narrow widths and keeps the full title` | 界面/样式批次 |
| 12 | `result footer drops whole low-priority items before clipping` | 界面/样式批次 |
| 13 | `maintenance action buttons share the compact button class` | 界面/样式批次 |
| 14 | `detail head keeps a compact search field on the same row` | 界面/样式批次 |

对比基线：基线 15 项 = 8 Redis worker + 6 界面/样式 + 1 结构门禁；本轮修掉结构门禁后为 14 项，名称与归因逐条一致，**没有新增失败**。AI 相关套件（`ai-v2-*`、`workset-*`、`ai-tool-contract`）448/448 全绿，原有注册、审批、审计、历史、目标解析、SQL 执行与三种中间件工具的回归用例均在其中。

### 13.8 未覆盖项

- 真实数据库 / 真实 Kafka / 真实 Nacos 实例：`NOT_RUN`（C 层的「受控 Worker」「受控 dispatch」是替身，只有连接、调度、审批、审计、文档与回执是真实现）。
- 可信工作集方案：已按宿主现状真实读取（`ctx.get('worksetPlans').read(sessionId)`，返回结构化副本）；`test/workset-host-plan.test.mjs` 用真实 `databaseWorksetPlanProvider` + 假 ctx 驱动 `surface.invoke`，宿主与 Workset 零改动。
- 模型会话端到端：`NOT_RUN`。
- 登录阶段的「目标被移除但不换版」：`checkV2PlanRevision` 只复核 revision，`createV2PlanGuard` 还校验目标集合与代次；两条链严格度不同是有意为之（登录后先拦换版，派发前再拦目标/代次），不再作为待确认项。
- 宿主与 Desktop 安装包：`NOT_RUN`（宿主侧不需要改，安装包只影响分发）。

## 14. 「宿主零改动」口径与协议边界（2026-12-14 定稿）

**前提**：宿主（dsh）与 Workset（`dsh-workset`）都**不会改**。方案通道只以 `worksetPlans.read(sessionId)` 的现状为准，返回
`{revision, environment:{id}, injectedTools, entries:[{plugin, instance?, instances?:[{id, children?}], hint?, fields?}]}`。
插件侧只做投影与校验，不请求新字段、不假定新回调。

### 14.1 已实现且生产可达

| 能力 | 落点 | 用户如何看到 |
| --- | --- | --- |
| SQL 默认 schema（`fields.schema`） | `databaseWorksetPlanProvider` → `defaults.schema` → `finishPlanned` 补参 | 派发参数与回执 `schema`/`resolvedSchema` |
| SQL 行数上限（`fields.limit`） | `defaults.limit` + `limits.readRows`，与来源硬上限取最小 | 回执 `applied.{effectiveLimit,limitCap}` |
| 结果发布（`fields.publish`） | `defaults.publish` 直传 `db_execute` 的 `publish`；与方案不一致直接拒绝 | 回执 `publish`；`db_read` 无该入参 |
| 子选择 → 库范围（`children`） | `target.schemas`：读工具必须显式给集合内 schema；`db_execute` 单库时可省略、多库时必须回填（附 `allowedSchemas` 与可执行 `next`） | 拒绝回执 `allowedSchemas` + `next` |
| 本地环境校验（`environment.id === 'local'`） | provider 抛 `WORKSET_PLAN_UNAVAILABLE`（`category=permission-denied`、`phase=check`、`effect=none`、`retryable=false`、`next=[]`） | 失败回执本身；不再建议复查 `db_status`（同一通道） |
| 旧版 Workset（只有 `worksetEntries`） | 按「无方案」运行，不抛错 | `db_status.workset = 'entries-only'` + `worksetNotice` |

### 14.2 当前协议不产出（插件侧已预留解析，运行时不宣称具备）

| 项 | 说明 | 告知方式 |
| --- | --- | --- |
| 方案级只读收紧 | `readOnly` 只来自连接自身，方案没有该字段 | `describeWorksetTarget(...).planDefaults.readOnly`、`db_status.targets[].planDefaults` |
| 全局上限（`plan.limits.readRows`） | 协议没有方案级上限，只有逐目标 `fields.limit` | 回执 `applied.limitCap` 只反映逐目标与来源上限 |
| 别名（`alias`） | 协议只给连接 `id`/名称，没有工作集别名 | `db_status.targets[].alias` 仅在替身/旧数据出现；生产按 id 与名称匹配 |
| Kafka/Redis/Nacos 默认值 | 协议没有 topic/database/namespace/group 字段 | `planDefaults.unsupported`（`topic-allowlist`、`execute-database`） |
| `fields.brief` | v2 面（`db_read`/`db_describe`）未声明该入参 | `planDefaults.unsupported` 含 `brief`；`db_describe` 用 `detail` |
| SQL 文本跨库引用 | `update payroll.salary …` 不做库级隔离，只收敛默认 schema | `planDefaults.unsupported` 含 `sql-cross-schema-reference` |

### 14.3 本轮（独立评审 P0/P1）修复记录

| 项 | 改法 | 证据 |
| --- | --- | --- |
| P0-1 缺方案读能力不再整面失败 | `database-workset-plan.ts`：provider 降级返回 `undefined`，新增 `databaseWorksetPlanSource(ctx): 'plans' \| 'entries-only' \| 'none'`；`ai-tool-contract.ts` 把 `WORKSET_PLAN_UNAVAILABLE` 归到 `permission-denied` 且 `next: []`；`ai-v2-plan.ts` 守卫 `current()` 包 `readCurrentPlan` | `test/workset-host-plan.test.mjs` ⑤⑥ |
| P0-2 方案限定库时 `db_execute` 不再整工具拒绝 | `workset-capabilities.ts` `applyPlanSqlArgs`：集合内放行、单库省略时用该库、多库未指定给可回填建议 | 同上 ③④ |
| P1-3 真实接缝用例 | 新增 `test/workset-host-plan.test.mjs`（7 项，真实 provider + 假 ctx） | 456/456（AI 套件） |
| P1-4 `db_status` 四态 | `workset: 'none' \| 'entries-only' \| 'no-plan' \| 'active'`，来源只用能力探测；`register.ts` 透传 `planSource` | ⑤ |
| P1-5 v2 声明补 `instanceArg`/`childArg` | `src/index.ts`：新增 `V2_FIELD_TOOLS` 与 `worksetFieldsFor`，v1 声明不变 | `workset-fields`/`workset-registration` 仍绿 |
| P1-6 `PLAN_CHANGED.retryable` 统一 `false` | `ai-v2-plan.ts` `checkV2PlanRevision` 显式传 `false` | `ai-v2-workset-dispatch` 新增断言 |
| P1-7 `publish` 移出 unsupported | `PLAN_UNSUPPORTED_DEFAULTS.sql = ['brief','sql-cross-schema-reference']` | `ai-v2-workset-target` 断言更新 |
| P1-8 文档口径 | 本文 §6/§7/§13.8 与各项「未覆盖」按宿主零改动改写，新增 §14 | 本节 |

## 15. 第七轮验收（F7）修复记录

本轮只做数据库插件侧，宿主 DSH 与 `dsh-workset` 零改动；不新增 AI 工具、不新增依赖、不加运行时开关。

### 15.1 修复矩阵

| 编号 | 级别 | 改法 | 关键文件 |
| --- | --- | --- | --- |
| F7-01 | P0 | `schemaQuestion` 只在「候选库唯一且请求未给库」时生成可执行 `next`；多候选或显式越界一律 `next: []`，并补 `missing: ['schema']` / `rejectedSchema`。`missing` 按**请求原始参数**判定，方案默认值补出来的不算模型显式指定 | `src/host/workset-capabilities.ts` |
| F7-02 | P0 | Redis 命令、Kafka 命令的 `executeText` 补 `options.beforeDispatch`；Redis 结构化读取经 `executeRedisReadTool` → `sourceNative.validateExtra` 复核；SQL 目录/表结构经 `executeCatalogTool(..., hooks)` → 每次 `catalog()` 派发都复核（含「列 → 索引」第二段） | `redis/ai-actions.ts`、`kafka/ai-actions.ts`、`ai-service-ports.ts`、`connection-service.ts`、`connection-catalog-gateway.ts`、`ai-tools-v2.ts` |
| F7-03 | P0 | `dispatchFact` 优先级改为「未知 / 迟到 / 部分成功 → 可证明未派发 → 其余按已派发」；`effect=none` 单独出现对写操作不再算证明；`attemptForFailure` 的 Redis/SQL 分支同样把未知事实放在最前；SQLite 同步驱动写入超时（`dispatchedAt` 已置位）从 `none/check` 修正为 `unknown/receipt`，取消路径同改 | `src/host/ai-tool-contract.ts`、`src/host/worker-request.ts` |
| F7-04 | P1 | `planTargetByName` 先按 `environment` 求交再判唯一；`connectionId` 已唯一定位时，名称歧义只在「该条目不匹配名称」时才算冲突；`connectionId`/`target` 非字符串统一 `INVALID_ARGUMENTS`（登录前） | `src/host/workset-capabilities.ts` |
| F7-05 | P1 | `resolveExclusive` 回传 `resolved.readOnly`；Kafka/Nacos 登录前判定都接收方案只读；Nacos `preview` 不再按写入处理（只读锁/环境分级都不拦）；`db_status.aiWritable` 与 `describeWorksetTarget.aiWritable` 改为「连接只读或方案只读」 | `src/host/ai-tools-v2-dedicated.ts`、`ai-tools-v2.ts`、`workset-capabilities.ts` |
| F7-06 | P2 | `settleSource` 回传 `applied`/`limitCap`；Kafka 读取回执追加 `applied.reason=WORKSET_LIMIT`；达上限且无可靠 offset 时说明「已按方案上限读取、放宽 limit 不会突破」；异常上附带 `limitCap` 供超时建议继承 | `src/host/ai-tools-v2.ts`、`src/host/ai-tools-v2-sources.ts` |

### 15.2 新增/调整测试

| 文件 | 内容 |
| --- | --- |
| `test/workset-host-plan.test.mjs` | 多库 UPDATE/DELETE/INSERT、候选顺序调换、同名表、显式越界库：全部断言「零登录、零派发、无写入 next」；唯一子库仍保留可执行 `next` |
| `test/ai-v2-workset-target.test.mjs` | 同名连接 + environment（sit/uat）、同名 + connectionId、connectionId+environment 冲突、过期 generation、非字符串 connectionId、无匹配环境、`db_status.aiWritable` 与方案只读一致 |
| `test/ai-v2-failure-advice.test.mjs` | 三类互斥执行事实（`phase=check`+`unknown`、`effect=none`+`lateResult`、`effect=unknown`+`phase=check`）双出口一致；`effect=none` 对写操作不足；登录阶段未派发仍可重试；SQLite 写入超时只回看历史；部分成功批量禁止整批重放 |
| `test/ai-v2-gate-dispatch-guard.test.mjs`（新增，10 项） | G01–G10：Redis 命令/读取、Kafka 单条/批量/位点、SQL 目录、表结构第二段请求，全部以 **Worker marker 文件**统计真实业务派发数（不是 AI 入口调用数） |
| `test/ai-v2-gate-dispatch.test.mjs`、`test/ai-v2-workset-dispatch.test.mjs` | Kafka 回执 `applied` 断言（替代旧的「不返回 applied」）；新增「达方案上限不劝放宽 limit」 |
| `test/ai-v2-dedicated-precheck.test.mjs` | Kafka 五个写入口 + Nacos publish/delete 在方案只读下登录前拒绝（零登录/零文档/零审批/零派发）；preview 仍放行 |
| `test/ai-v2-gate-business.test.mjs` | 预热去重增加阳性对照 `assert.ok(perRead > 0)` |
| `test/fixtures/sql-catalog-worker.mjs` | `table=BLOCK` 可挂起第一段列读取，用于 G08 |

### 15.3 反向变异（改坏必变红，还原复绿）

| 临时撤销 | 变红用例 |
| --- | --- |
| `schemaQuestion` 的 `next` 改回恒生成 | `workset-host-plan` 4 项（多库 UPDATE/DELETE/INSERT、越界库、同名表） |
| `dispatchFact` 改回「先判未派发」 | `ai-v2-failure-advice` 2 项（互斥事实、`effect=none` 单独不足以证明） |
| Redis `executeText` 去掉 `beforeDispatch` | `ai-v2-gate-dispatch-guard` G01/G02 |
| SQL 目录去掉 `guardArg` | `ai-v2-gate-dispatch-guard` G07 |
| `planTargetByName` 去掉 environment 求交 | `ai-v2-workset-target` 3 项（同名+环境、过期代次、无匹配环境） |
| Kafka 预检传入 `planReadOnly=false` | `ai-v2-dedicated-precheck` 方案只读用例 |
| `settleSource` 不再回传 `applied` | `ai-v2-workset-dispatch` 13 项（SQL/Kafka 上限回执） |

### 15.4 验收命令（本机实测）

```text
npm run typecheck                                  → 0
node --experimental-strip-types --test test/ai-v2-*.test.mjs test/workset-*.test.mjs test/ai-tool-contract.test.mjs
                                                   → 490/490 通过
node --experimental-strip-types --test test/structure-gates.test.mjs → 16/16 通过
npm run build                                      → 0
npm test                                           → 3167 项 / 14 失败（与基线同一批：8 项 Redis Worker 夹具 getaddrinfo + 6 项界面节奏）
```

### 15.5 仍未覆盖 / 外部项

- 真实 MySQL/Redis/Kafka/Nacos：`NOT_RUN`。G01–G10 使用受控 Worker 夹具 + 真实 `ConnectionService`/`TextOperationRunner`/网关。
- 真实模型会话与安装版宿主：`NOT_RUN`，需人工联调。
- 安装版宿主联调：`NOT_RUN`，需人工发起。
- E7-01～E7-03（工作集守卫的实例参数策略、上限比较语义、确认/失效生命周期）属 `dsh-workset` 侧协议，本轮只登记，不改相邻仓库。

## 16. 工作集连接树字段（scope）

**目标**：工作集页面需要一棵「所有连接 + 连接状态」的树，已连接的连接再展开一级（SQL 库 / Redis 逻辑库 / Kafka 主题 / Nacos 命名空间），多选后作为本次任务的可操作范围提示。按 `dsh-workset/docs/tree-multi-select-field.md` 的动态 `tree-multi-select` 接：**插件只给函数，不把连接快照塞进声明**。

**层级**（与工作台左侧连接树一致，用户 2026-12-14 明确要求）

| 层 | 节点 | value |
| --- | --- | --- |
| 1 | 连接文件夹（`folders`，支持嵌套；无文件夹的连接归「未分组」） | `folder:<folderId>` / `folder:__ungrouped__` |
| 2 | 连接，标签带 `名称 · 环境 · 已连接/未连接 · N 个库` | 连接 id |
| 3 | 已连接连接的下一级（库 / 逻辑库 / 主题 / 命名空间） | `连接id/子项` |

**目标段（2026-12-14 移除）**

数据库插件不再注册 `instances` / `instanceArg` / `childArg`，改为声明 `hideTargets: true`；工作集 0.1.64 的检查器在该标记下整段不渲染「目标」。连接选择全部由 `scope` 树承担；`guard` 因计划里没有实例，自动跳过实例级核对（`targets.length === 0` 直接放行），只保留环境核对。

**实现**

| 文件 | 作用 |
| --- | --- |
| `src/host/register.ts` | `assembleWorksetTree(connections, folders, preferredIds, read)`：顶层按 `folders` 建组（防环、孤立文件夹降级、子文件夹排在直属连接前），连接挂到对应文件夹；`live` 决定 `status`；`childLabel` 按方言族给出；节点预算 100（文件夹与连接先占位，余下按已选连接优先分配）；`readTreeChildren` 现查下一级并缓存 60 秒；单连接 2 秒超时、失败只丢子项 |
| `src/index.ts` | 只声明实时字段 `scope`（`tree-multi-select`、`expose: 'prompt'`）；provider 递归投影，连接节点的子项 value 用 `连接id/子项` 保证全树唯一；`worksetFieldsFor(tree)` 没有树实现时返回空数组。`schema`/`limit`/`publish`/`brief` 等静态声明已从工作集移除 |

**取数口径**

| 家族 | 下一级 | 来源 |
| --- | --- | --- |
| SQL | 数据库 / schema | `connection.databases` 缓存，空则 `catalog(kind: 'schemas')` |
| Redis | 逻辑库 | 连接探测的 `databases` + `databaseKeyCounts` |
| Kafka | 主题 | `explorerList` 首页，`complete=false` 记为截断 |
| Nacos | 命名空间 | `sourceNative('nacos-namespaces')`，`public` 空 id 归一为 `public` |

**验证**

| 命令 / 动作 | 实际结果 |
| --- | --- |
| `npx tsc -p tsconfig.host.json` / `-p tsconfig.client.json` | 均通过（0 错误） |
| `node --experimental-strip-types --test test/workset-*.test.mjs` | 70 / 70 通过（`workset-fields` 随静态字段一起删除） |
| `dsh-workset`：`npm run typecheck` / 157 项测试 | 全通过 |
| `npm run build` | 通过 |
| `node G:\ai\DSH\plugin-installer\scripts\pack-core.mjs workset dsh-db-suite --no-exe --install` | `dsh-workset-0.1.64.tgz` + `dsh-db-suite-1.0.50.tgz`，安装成功 |
| `dsh-workset`：`npm run typecheck` / 141 项测试 / `npm run build` | 全通过 |

**边界**

- 连接树只表示「可以操作哪些连接/库」，不替代目标 `instances`：选择不进入工具参数比对，只进提示词。
- 已连接但从节点读取超时/失败的连接仍显示「已连接」，只是没有下一级；刷新或 60 秒后再取。
- 预算按「已选连接优先」分配，超过 100 个节点时子项会截断，节点标签写明「前 N 个」，不会静默丢树。
- 文件夹节点可选，值 `folder:<id>` 表示「该文件夹下全部连接」；写进提示词时按分组语义解释，不当作连接 id。
- 工作集面板只剩连接树一个字段；`schema`/`limit`/`publish`/`brief` 不再出现在工作集，由数据库工具自身默认值兜底。

**2026-12-15 修正**：上一条作废。连接树是**插件自己的普通字段**（`scope`，`tree-multi-select`，options 现枚举全部连接与文件夹，不带任何按目标过滤/`preferredIds`/方案读取）；`schema`/`limit`/`publish`/`brief` 四个业务字段已随 `WORKSET_FIELDS` 原样恢复，与连接树并列声明。
