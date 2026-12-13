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

**未覆盖 / 外部依赖**

1. `register` 声明里的新字段名（`targets`/`describeTarget`/`prepare`/`resolveTarget`）未与工作集确认，本批只导出模块函数，等对方协议确认或 A4 再挂接（E1/E2）。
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
- **未覆盖**：方案对象由工作集传入，真实协议联调 `NOT_RUN`；`db_list` 的 `count` 上限未纳入方案收窄。

### F4 全量验证

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.host.json --noEmit` | 通过 |
| F4 新增/修改用例（01～09） | 见各项记录，全部通过（F4-05 另补 `ai-v2-approval-handler.test.mjs` 4/4） |
| `npm test`（全量） | 2906 项：2893 通过 / 13 失败。5 项为既有界面批次（`catalog-refresh-scope` 1、`maintenance-ui` 3、`query-detail-layout` 1）；8 项为 `connection-worker-contract` 的 `getaddrinfo ENOTFOUND fixture`（测试主机名无法解析，环境级，与本批无交集）。首次全量曾出现 21 个文件级失败，单文件复跑全绿，判定为并行线改源码期间的加载竞态 |
| `npm run build` | 通过（Host ESM、Client factory、preview、standalone；版本 1.0.31） |
| 真实工作集/数据库/模型会话 | `NOT_RUN` |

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
| 安装版 Desktop、真实 DSH 宿主、工作集/工具检索联调 | `NOT_RUN`，见 §6 外部依赖 |

### 5.1 全量三轮记录（含一次需要解释的偶发）

| 轮次 | 时机 | 结果 |
| --- | --- | --- |
| A | P0+B 完成后、R1 之前 | 2671 项：2668 通过 / 3 失败（即 §0.3 三项既有失败） |
| B | R1 完成后 | 2679 项：2649 通过 / **30 失败**。除三项既有失败外，另有 27 项落在 `fact-adoption`、`host-boundary-repair`、`kafka-lifecycle`、`lightweight-worker-sharing`、`oceanbase-workflow`、`database-result-file-delivery:252` 等与本轮改动无交集的用例上 |
| C | B 之后原样重跑 | 2687 项：2684 通过 / 3 失败，失败集与 A 完全一致（仍是 §0.3 三项） |

对 B 轮 27 项的归因（未掩盖，按证据写）：把 B 轮失败的 9 个文件单独串跑（`--test-concurrency=1`）只有三项既有失败；把可疑的三个文件（`database-result-file-delivery` / `lightweight-worker-sharing` / `host-boundary-repair`）单独跑 35 项全过；C 轮原样重跑全过。结论是 **B 轮属于跨用例/环境干扰（前一轮被我中止的 `npm test` 残留进程与 JDBC 前置缺失），不是代码回归**。证据等级：B 轮的失败已复现两次不同的对照结果（单跑绿、重跑全量绿），可以排除 R1 引入的行为变化；但**没有**定位到具体干扰源，后续若再出现需单独排查（`NOT_RUN` 的部分：`build:ob-jdbc` 前置未执行）。

## 6. 外部依赖登记（方案 §6.3 的数据库侧交接）

| 编号 | 需要外部提供 | 本轮数据库侧状态 | 最小改动建议 |
| --- | --- | --- | --- |
| E1 工作集 | 按实例展示不同字段、不同二级资源、上限比较 | 未动。现有 `worksetEntries.register` 的 `childArg` 仍是单值 `schema`，`WORKSET_FIELDS` 仍是四个全局字段 | 需要按 target 分源声明 fields；数据库侧已能提供逐工具的必填/枚举（见 §1.2），可直接生成描述 |
| E2 工作集 | 取当前会话生效方案、确认回调、修订失效通知 | 未动。`resolveTarget` 尚未实现；现有 guard 仍只看顶层 `connectionId` | 数据库侧需要宿主传入 `{sessionId, revision, targets}`；在此之前只支持显式 `connectionId/generation` |
| E3 工作集与工具检索 | 新工具名生效后更新旧方案工具集合 | 未联调。A1/A2 已给出 7 个公共入口与旧新映射（§1.4、§3.2、§4.1）；`db_templates`/`db_import` 与六个专属入口未迁移 | 若切 v2，需要工作集按 plugin 刷新 `tools` 列表；数据库侧提供旧新映射表 |
| E4 工作台与宿主 | 结果卡插槽、目标选择器、准备状态界面 | 未动。`src/client/index.tsx:100` 仍只接管 `database_execute_sql` | 新 SQL 工具名上线时必须同步这个 key，否则结果卡不再接管 |

## 7. 尚未完成

- A1 已落地 7 个 SQL 入口（候选注册，未切换生产）；A2 第一批已把四个高频入口接到 Redis/Kafka/Nacos；A2 第二批补齐 `db_templates`/`db_import` 并核对六个专属入口，候选注册面达到 9 个公共入口 + 6 个专属入口；A3 数据库侧已交付 `worksetTargets`/`describeWorksetTarget`/`WorksetPreparer`/`resolveWorksetTarget` 四个模块函数与 19 项契约用例，但尚未挂到 `worksetEntries.register`（新协议未联调）；§4.2–§4.6 已按三轮验收报告、F3 任务书与工作集边界修复写入目标来源、失败回执、next 契约、登录前校验、派发前拒绝、审批等待、部分执行回看、Redis DB、目录精度/刷新、跨源分页语义与准备预算。剩余：A3 联调挂接、A4（正式切换）、V1（交接核验）；方案 §8 的 T01–T14 尚未逐项录制。
- 因此**本台账当前不构成「v2 已交付」**：v1 的 24 个名称与正常业务流程保持原样；本轮做了基线、四个缺陷修复、可复用处理函数抽取（SQL + 三源执行体 + 经验库/导入）、v2 的 9 个公共入口与 6 个专属入口、工作集数据库侧四项能力，以及 F3 六组契约用例（目标归属 12、审批等待 9、参数校验 23、next 7、部分回看 1、分页 13）、A2 第二批 13 项辅助入口用例与 A3 的 19 项工作集用例。
- 未验证项：真实数据库方言实连、真实模型会话（首选命中/调用数/耗时）、工作集与工具检索联调、安装版 Desktop。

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

