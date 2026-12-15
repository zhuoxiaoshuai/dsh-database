# 架构与冗余审计（2026-12-06）

按 [代码评审章程](code-review-charter.md) 执行：本轮只读，报告不授权重构、删除或提交。分类 B/R/C/A/Q/D 不混写。

## 评审对象

- 分支：`cleanup/d0-redundancy`
- HEAD：`2f69653`（docs: Redis 验收推进到 disconnect 阶段），工作树干净（`git status --short` 为 0 条）
- 评审范围：`src/host`、`src/client`、`src/shared` 的组织方式与热路径，以及 `docs/` 的上下文体积
- 不在范围：Worker/驱动内部实现、Kafka/Redis/Nacos 专属命令语义、真实数据库与安装版 Desktop、CSS 门禁
- 本轮为静态审计，未执行 `npm test` / `typecheck`，未启动任何真实服务；性能结论均为结构推断，不是实测

## 结论摘要

五个问题都有命中，但性质不同：

1. **冗余：有，且集中在“同一状态两份”**。SQL 正文在快照里同时以 `workbench.aiDocument.text` 和 `workbench.sharedQuery.sql` 下发；AI 执行回执里同一份结果最多写三遍。
2. **该合并没合并：4 处**。`template-*` 与 `knowledge-*` 两套知识 API；`QueriesPage` 与 `KnowledgeLibrary` 两套经验库 UI；4 个 `*_status` AI 工具重复同一职责；连接工作区的 action 白名单三份手工同步。
3. **该拆分没拆分：3 处**。`ConnectionService`（1737 行 / 53 个公开方法）和 `SqlTemplateStore`（1468 行）是明确的 God Service / God Store；`sql-workspace-tab.tsx`（1009 行）把编辑器、工具栏、结果、保存、维护、网格保存塞在一个组件里。
4. **一个功能多处事件：有**。连接列表的刷新由 5 条独立通道驱动（初次 8 次重试、400ms/4s 轮询、250ms 跟随、visibilitychange、动作后 reload），各自一套重试预算。
5. **两步走四步 / 频繁重试：有**。一次连接点击最坏触发约 32 次单连接查询；一次典型 AI 查询被固定引导成 5 次工具调用；每次 AI 工具调用还要额外构建 2 次全量快照。
6. **上下文过长：两层都有**。运行时：AI 回执和大结果没有聚合字节预算；仓库：`docs/` 110 篇 1.66 MB，其中单个 tab 规格 190.6 KB、12 篇 tab 文档 513.7 KB、38 篇 plans 485.8 KB，历史计划与当前契约混放。

## 发现

| ID | 类别 | 严重程度 | 证据等级 | 一句话结论 |
| --- | --- | --- | --- | --- |
| R-01 | R | 中 | 静态确认 | 快照把同一段 SQL 正文传两份 |
| R-02 | R | 中 | 静态确认 | 连接解析走全量快照，AI 每次调用 2 次；快照热路径 O(连接×记录) |
| R-03 | A | 中 | 静态确认 | 典型 AI 查询被固定前置成 5 步，其中 status 与 schema 前置可省 |
| R-04 | R | 中 | 静态确认 | AI 执行回执同一结果重复 2–3 份，无聚合字节上限 |
| R-05 | A | 中 | 静态确认 | 知识领域两套 API、两套准入规则 |
| R-06 | R | 低 | 静态确认 | 经验库两套 UI、两套数据投影 |
| R-07 | R | 中 | 静态确认 | 连接状态 5 条刷新通道，重试预算分散 |
| R-08 | R | 低 | 静态确认 | 手工 SQL 在 `request` 与 `#dispatch` 各校验一遍 |
| R-09 | R | 中 | 静态确认 | 三份 action 白名单靠人工同步，漏加即静默拒绝 |
| A-01 | A | 高 | 静态确认 | `ConnectionService` 是 God Service |
| A-02 | A | 中 | 静态确认 | `SqlTemplateStore` 是 God Store |
| A-03 | A | 中 | 静态确认 | `sql-workspace-tab.tsx` 等客户端巨型组件 |
| D-01 | D | 中 | 静态确认 | `docs/` 体积与历史混放推高 AI 阅读成本 |

### R-01 快照把同一段 SQL 正文传两份

位置：`src/host/saved-connections.ts:349-356`；消费方 `src/client/workspace/shell/database-workspace.tsx:316`

`publicConnection` 先保留 `workbench.aiDocument`（`text` 上限 64 KB），再由它派生 `workbench.sharedQuery.sql`（上限 32 KB）。两者在同一次快照里同时下发，内容是同一段正文。

`sharedQuery` 是 `cleanup-facades.md` 已登记的公共兼容投影，且当前客户端不读快照里的这个字段——`workspace-bindings.tsx:117`、`ai-collab-pane.tsx:69` 都是从 `collab.document` 现场构造 `SharedQuery`。也就是说，兼容字段确实还在，但它在轮询快照里已经是纯冗余负载。

触发：任意 SQL 连接有当前文档；不需要用户操作，轮询就会命中。

影响：每连接每快照多传一份正文。文档 64 KB、投影 32 KB，20 个连接、操作期 2.5 Hz 轮询时，理论上限可达每秒数 MB 的无效序列化与解析。当前客户端不消费该字段，所以这部分载荷没有功能收益。

最小修复方向：保留 `getSharedQuery` 与详情接口的兼容投影，只把高频 `snapshot()` 里的 `workbench.sharedQuery` 去掉（或只带 `revision/controller` 不带 `sql`）；同步在 `cleanup-facades.md` 写清退役窗口。不改写库、不改兼容入口语义。

验证方式：单测断言 `snapshot()` 投影不含 `sharedQuery.sql`、`getSharedQuery()` 返回不变；浏览器验收对比同一文档的连接前后快照字节数。

### R-02 连接解析走全量快照，AI 每次调用 2 次

位置：`src/host/ai-tool-registration.ts:44,51`；`src/host/connection-service.ts:253,289,305`；`src/client/workspace/shell/database-workspace.tsx:256-277`

链路：

- AI 路由层为解析目标连接调用 `service.snapshot()`（第 44 行），拿到连接后再 `service.list()`（第 51 行）确认代次；`list()` 内部又是 `snapshot().connections`（`connection-service.ts:253`）。
- `snapshot()` 每次执行 `this.#executions?.all()`（第 289 行）：最多 2000 条记录全量排序 + `publicExecution` 投影，再对每个连接跑 `lastRunFromExecutions`（`connection-service.ts:105-113`），后者是 `records.find` + 文档全文比较。
- `state(id)`（第 305 行）为了一条连接查询同样拉一次 `all()`；客户端 `followConnection` 每 250ms 调一次 `connectionState`，最长 8 秒。

触发：每次 AI 工具调用、每 400ms/4s 的全局轮询、每次连接后的 250ms 跟随。

影响：AI 调用固定付 2 次 O(连接×记录)；连接期最坏约 32 次 `state` 查询，每次都要排序 2000 条记录。记录越多、连接越多，退化越明显。这是结构推断，未做运行时计时。

最小修复方向：

1. 新增轻量 `connectionRefs()`（id/name/family/live/generation/lastActiveId），路由层与 `resolveAiConnection` 用它，不再借全量快照。
2. `ExecutionStore` 按 `connectionId` 建最近记录索引；`state(id)` 只查该连接。
3. `lastRun` 的匹配改为先按 `connectionId` 分桶，再比较 revision/文本。

验证方式：20 连接 + 2000 条记录的基准脚本，断言单次快照耗时与 `all()` 调用次数；AI 工具调用计数快照次数。

### R-03 典型 AI 查询被固定前置成 5 步

位置：`src/host/ai-tools.ts:224,227,462-486`；`src/host/ai-tool-registration.ts:44-54`

路由层已经完成“选中连接 + 自动登录 + 注入 `connectionId/generation`”（第 44-54 行）。但工具描述仍要求“先调本工具取 connectionId”，`database_execute_sql` 还强制要求 `schema`（第 462-486 行），缺了就返回 `next: database_catalog(kind=schemas)`。

于是最典型的一次查询变成：`database_status` → `catalog(schemas)` → `catalog(tables)` → `catalog(table)` → `execute_sql`，5 次往返；而路由层本可以在单连接场景下省掉第 1 步，`defaultExecutionSchema()`（`shared/workbench.ts`，catalog 路径已在用）本可以在 execute 时补 schema。

影响：每次查询多 2–4 次模型往返，token 与延迟都被放大；`database_status` 自身还额外做一次 `service.snapshot()`（`ai-tools.ts:224`）。

最小修复方向：

1. `*_status` 描述改为“多连接、需要清单或明确要选连接时调用”，不再写成强制前置。
2. `execute_sql` 缺 schema 时，用连接的默认库自动补，并在回执中显式标注“已按默认库解析”，而不是报 `SCHEMA_REQUIRED` 再引导一次 catalog。
3. `catalog(kind=table)` 允许只给 `search`，由 Host 定位唯一表。

边界：这会改变模型可见的工具契约，属 A 类公共接口改造，需要单独方案与产品确认，不能混进清理批次。

验证方式：同一句“查 user 表前 10 行”在单连接夹具下的工具调用序列与往返次数对比。

### R-04 AI 执行回执同一结果重复 2–3 份

位置：`src/host/sql-operation.ts:59-67`；`src/host/ai-tools.ts:591-608`

`sqlModel` 同时返回：

- 顶层 `columns/rows`（第 63 行）；
- `statements[].rows`（第 61-62 行，`sqlReceiptSteps` 再抄一份）；
- `...result.steps`（第 65 行，原始步骤里还带 `result.rows`）。

`ai-tools.ts` 第 605 行用 `...model` 原样返回。`clipResultPreview`（`shared/execution.ts:303`）已经知道要把 `steps` 里的 `result` 剥掉，但 AI 路径没有复用它。

触发：任意多语句批次，或单语句但结果较大。

影响：同一份行数据在模型上下文里出现 2–3 次；8 语句批次最坏是 3×8×500 行的序列化量。行数有上限，但字节没有聚合预算，长文本列会直接放大。

最小修复方向：`sqlModel` 用与 `clipResultPreview` 相同的裁剪口径——`steps` 只保留 `index/sql/status/affectedRows/message`，不回传 `steps[].result.rows`；再按 `RESULT_PREVIEW_MAX_BYTES` 做一次总量截断。

验证方式：构造 8 语句、每语句 500 行的夹具，断言响应体字节和 `steps` 中不含行数组。

### R-05 知识领域两套 API、两套准入

位置：`src/host/connection-api.ts:320,324`；`src/host/connection-service.ts:537,548`；`src/host/knowledge-dispatch.ts`

同一个 `SqlTemplateStore`，两条入口：`knowledge-*` 走 `handleKnowledge`（要求在线代次），`template-*` 走 `handleTemplate`（不要求在线）。客户端 SQL 侧用 `template-*`（26 处引用，含注释与类型说明），Redis/Kafka 用 `knowledge-*`（6 处引用）。

影响：同一业务概念两套命名、两套准入、两套错误路径。新增能力要同步两处；离线/在线行为差异没有集中说明，后续很容易只改一侧。`cleanup-facades.md` 没有登记这一对不同入口，按项目规则属于“未登记的兼容层”。

最小修复方向：以 `knowledge-*` 为唯一入口，`template-*` 降级为显式 facade（保留一个版本并写入 `cleanup-facades.md`），或在 facade 内统一在线/离线准入。删除旧入口前必须核查外部宿主调用。

验证方式：两条入口对同一批操作的返回等价性单测；facade 登记核查。

### R-06 经验库两套 UI、两套数据投影

位置：`src/client/sql/queries-page.tsx`（`workspace-bindings.tsx:455`）；`src/client/workspace/knowledge/knowledge-library.tsx` + `use-knowledge-library.ts`（`source-workspace.tsx:263`）

SQL 的“查询”对象页签用 `QueriesPage`，命令源用 `KnowledgeLibrary`。二者都做列表、搜索、选择、整理、合并、归档，只是数据投影和列不同。

影响：字段、交互、排序、空态、错误态、整理入口都要改两处；统一页签模型落地后这层重复会更显眼。

最小修复方向：抽一个共享列表壳（`ObjectListShell` 已具备基础），把“模板特性（版本/血缘/合并）”和“命令知识特性（整理）”作为扩展点，而不是两套页面。

验证方式：两条页面在同一夹具下的列、动作、空态一致性截图验收。

### R-07 连接状态 5 条刷新通道

位置：`src/client/workspace/shell/database-workspace.tsx:256-277,285-296,316-319,325-329,339`；`src/client/connection-bridge.ts:83-85`

同一份连接状态由 5 条通道拉取：

1. 初次加载 8 次 × 250ms 固定重试；
2. 全局 `setInterval`，有操作时 400ms、空闲 4s；
3. `followConnection` 250ms × 最长 8s（最坏 32 次 `state`）；
4. `visibilitychange` 立即补拉；
5. 每个动作完成后 `reload()`。

另有一个自相矛盾的细节：`startConnection` 传 `wait: 3000`，注释写明“免去轮询快照”（`connection-bridge.ts:83-85`），但调用方在 `started` 返回后仍无条件执行 `followConnection`（`database-workspace.tsx:339`），两套等待叠加。

另有执行长轮询（10s）和窗口模式 3s 重连，属于不同对象，未混入本项。

影响：一次连接点击可以同时触发“3s 服务端等待 + 32 次 250ms 跟随 + 400ms 全局轮询”，同一状态被反复确认；重试都是固定间隔，没有统一预算，也没有指数退避。

最小修复方向：保留一条“workspace revision + 变更推送”的主通道，轮询只做兜底；`startConnection` 的 wait 与 `followConnection` 二选一；跟随改为 250→500→1000→2000ms 退避并设总预算。

验证方式：连接夹具下统计单次点击的 `connection-state` 与 `workspace` 请求数。

### R-08 手工 SQL 校验两遍

位置：`src/host/connection-service.ts:1245-1256` 与 `1369` → `#validateDispatch` `1272-1285`

`request()` 先对 `manual-query/query` 做 `authorizeStatement` + schema 归属 + `FOR UPDATE/SHARE` 拦截；随后 `executeText` 进入 `#dispatch`，再走一遍 `#validateDispatch`（代次、归属、数据源动作）。两处都有 schema 归属检查，而 `FOR UPDATE` 只在前一处。

影响：规则分散，后续新增拦截容易只改一侧；两层错误文案也可能不一致。

最小修复方向：抽 `preflightManualDispatch()`，只在入口调用一次；`#dispatch` 保留通用的代次/能力校验，不重复业务预检。

验证方式：旧实现上先跑现有 `manual-query` 测试，确认行为不变后再迁移。

### R-09 三份 action 白名单手工同步

位置：`src/client/workspace/connection-workspace-bridge.ts:16-21,43-55`；对照 `src/shared/database-actions.ts`

`CONNECTION_SOURCE_ACTIONS`、`CONNECTION_REDIS_ACTIONS`、`CONNECTION_EXECUTION_ACTIONS` 三份集合与 `CONNECTION_API_ACTIONS` 分开维护，靠人记住同步。

影响：新增一个 action 时漏加白名单，前端得到的是“当前连接工作区不支持此操作”，而不是明确的“未登记”，排查成本高；也容易出现全局可用、连接内不可用的分裂。

最小修复方向：由 `CONNECTION_API_ACTIONS` + 每源 `actions` 派生，白名单只声明“本作用域额外禁止”，不重复枚举允许项。

验证方式：断言每个 `CONNECTION_API_ACTIONS` 成员至少在某个作用域可达，或在显式禁止表中登记。

### A-01 `ConnectionService` 是 God Service

位置：`src/host/connection-service.ts`（1737 行，53 个公开方法 + 数十个私有成员，55 个 import）

它同时承担：连接生命周期与代次、调度与队列、Worker/共享 Worker、目录缓存与落盘、执行派发、Redis/Kafka/Nacos 的请求分支、知识/模板入口、导入与 Navicat、工作台布局、快照投影、AI 工具支撑。

这正撞上 `data-source-architecture.md` 第 8 节“公共执行层不应变成 God Service”和 `development-guidelines.md` 第 8/9 条。任何连接、执行、知识、导入相关的改动都要改它，评审时几乎无法只读局部。

拆分方向（A 类，单独方案）：

- `ConnectionLifecycleService`：runtime + attempt + revive + 调度；
- `CatalogGateway`：内存缓存 + 落盘快照 + catalog 槽位；
- `WorkspaceProjection`：snapshot/state/lastRun/布局；
- `ConnectionImportService`：Navicat + 导入对账；
- `ConnectionService` 只保留路由与组合。

风险：这是公共执行链改造，按章程第 13 条必须单独批准、单独回归，不能与 R 类混批。

### A-02 `SqlTemplateStore` 是 God Store

位置：`src/host/sql-template-store.ts`（1468 行）

职责横跨：SQL 模板的规范化/版本/血缘/合并/补解析、命令源知识（Redis/Kafka）、整理批次（tidy）、归档守卫、JSON 持久化与迁移。文件名叫 SQL，实际是所有知识域的存储中心。

拆分方向：`KnowledgeRepository`（加载/保存/迁移）、`SqlTemplateService`（版本/合并/血缘）、`CommandKnowledgeService`（Redis/Kafka 投影）、`TidyService`（整理批次）。先补行为测试再动，属 A 类。

### A-03 客户端巨型组件

位置：`src/client/sql-workspace-tab.tsx`（1009 行）、`src/client/workspace/shell/workbench-shell.tsx`（731 行）、`src/client/schema/schema-cache.ts`（766 行）

- `sql-workspace-tab` 同时管编辑器、工具栏、结果面板、保存流程、维护流程、网格保存与关闭确认；
- `workbench-shell` 同时管页签、连接上下文、关闭确认、状态栏、工作台动作；
- `schema-cache` 同时管目录缓存、详情任务、统计队列、退避与事件合并。

拆分依据是职责（`development-guidelines.md` 第 8 条），不是行数。建议先拆 `sql-workspace-tab` 的保存/维护为独立 hook，再拆结果面板；每步保持行为。

### D-01 `docs/` 体积与历史混放

位置：`docs/`（110 篇、1.66 MB、12836 行）；`docs/README.md` 第 3 节“实施计划”

- >30 KB 的文档 10 篇：`tab-unified-spec-2026-12-01.md` 190.6 KB、`code-review-2026-11-28.md` 105.9 KB、`plans/design-assessment-file-inventory-2026-11-04.md` 96.7 KB；
- 12 篇 `tab-*.md` 合计 513.7 KB，38 篇 `plans/` 合计 485.8 KB；
- “新增数据源”按 `ai-context-guide.md` 第 5 节必读：architecture 31.8 KB + guidelines 9.0 KB + onboarding 24.3 KB + 数据源 README + 现有实现 + 专属文档 + plan，起步约 70 KB 文档；
- `docs/README.md` 的“当前代码评审”里，列为“全面代码评审”的仍是 2026-11-26，105.9 KB 的 2026-11-28 评审只登记了章程、没有登记报告本身。

影响：AI 为一个小任务要读大量不相关文档，且容易把 11 月的计划当成当前契约（违反 `ai-context-guide.md` 第 10/11 条的优先级）。这是“上下文过长”在仓库层面的来源。

最小修复方向（D 类，单独做）：目录分三层 `docs/active`（当前契约） / `docs/plans`（一次性计划） / `docs/archive`（历史评审与实验）；`docs/README.md` 只保留 5 篇必读；tab 研究类 12 篇合并成 1 篇结论 + 1 篇原始数据附录。

## 明确保留项（不能按“看起来重复”删）

- `sharedQuery` 兼容投影本身：`cleanup-facades.md` 已登记，建议只改传输层（R-01），不动语义。
- `QUERY_CHANGED` / `CONTROL_CHANGED` 事件类型：全仓无真实生产者，但 `test/execution-store.test.mjs:277` 明确发过 `QUERY_CHANGED`，且宿主会话回放可能消费；静态零引用不等于死代码，本轮不判 C。
- 各数据源 `overview`（Redis 529 行、Kafka 345 行）与 `SourcePages` 扩展点：内容语义确实不同，属真实差异，不是重复 UI。
- 各连接表单（`connection-form-*.tsx`）：已共享 `hostPortRow`/`hostPortConnectionInput`，剩余差异是方言字段，合并收益低。
- `KnowledgeService` / `ExplorerService` 薄封装：各自承担模块查找与参数校验，当前不属于“纯转发”。

健康面（本轮确认没有明显问题）：

- 公共 Host 层没有 `sourceType/dialect` 分支泄漏（非 data-sources 目录检索 `=== 'redis'`、`dialect ===` 为 0 命中）；
- 限额单源在 `shared/limits.mjs`，未发现 100/500 两套分页口径；
- 执行记录有 100/会话、2000/全局上限，落盘重试 1s/5s/30s 有界，连接恢复退避 0.5–60s 有界；
- 主题、表格、表单、结果框架已收敛到公共组件，未见第二套 Grid/Theme。

## 验证记录

- 已执行：文件规模统计、`git` 基线核对、路由/事件/BU 调用链静态检索、`docs` 体积统计
- 2026-12-06 P0 基线（分支 `cleanup/d0-redundancy`，HEAD `2f69653`）：
  - `npm run typecheck` 通过；
  - `node --test test/connection-*.test.mjs test/execution-store.test.mjs test/ai-tools*.test.mjs test/knowledge-*.test.mjs`：322 项通过；
  - `scripts/perf-workspace.mjs`（20 连接 × 2000 记录，投影路径）：legacy `all()`+逐连接 find p50=1.48ms/p95=2.00ms；索引后 p50=0.21ms/p95=0.25ms。这是纯投影微基准，不含 HTTP 序列化与 worker。
  - 新增 `test/structure-gates.test.mjs` 三条 README 级门禁，在旧实现上先失败 3 条（AI 路径仍调 `snapshot()`、客户端仍手写 action Set、`compact` 未接线）。
- 2026-12-06 P1/P2/P3/P4/P7 已落地（R-03/P5/P6 未动，见下）：
  - P1：`ConnectionService.refs()` / 重写 `list()`（带 lastRun、无 `sharedQuery.sql`）/ `snapshot(includeSharedQuery)` / `state` 与 `getSharedQuery` 走 `recordsByConnection()`、`recordsFor()`；AI 路由与 kafka/redis/nacos 状态工具改用 `refs()`。`test/connection-read-model.test.mjs` 断言三条读路径不再调用 `executions.all()`。
  - P2：`GET /connections?compact=1` 协商；客户端 workspace 请求固定带 compact；`projectResultForAi` 成为 AI 回执唯一投影（statements 不带 rows、steps 不带 result、总预算 64KB、`resultBudget`）。`test/ai-result-projection.test.mjs` 用 8×500 长行验证裁剪与字节上限。
  - P3：新增 `workspace-sync.ts` 单调度器（空闲 4s、动作后 5s 内 400ms、跟随 250/500/1000/2000 最多 4 次、8s 预算）；`database-workspace` 删除初次 8×250ms、400ms/4s interval、250ms×8s、visibilitychange 各一套逻辑。`test/workspace-sync.test.mjs` 用假时钟锁住次数。
  - P4：`CONNECTION_SOURCE_API_ACTIONS` / `CONNECTION_REDIS_API_ACTIONS` / `CONNECTION_EXECUTION_API_ACTIONS` 与 `assertConnectionAction` 单源；客户端不再手写三个 Set。手工 SQL 预检抽成 `#preflightManualDispatch`，`#dispatch` 只对 `manual-query` 跳过重复库归属检查。新增门禁 `unregisteredConnectionActions()`。
  - P7：`docs/README.md` 明确 active/plans/archive 三层；新增 `docs/archive.md` 登记 12 篇 `tab-*`、历史评审与已闭环计划；新增源必读收敛为 `data-source-onboarding.md` + `development-guidelines.md`（正文约 33KB），architecture 改为按需参考。
  - 回归：`typecheck` 通过；`node --test test/*.test.mjs` 全量 2116 项通过；`docs:check` 通过（8 条等同断言、2 个 README、能力矩阵一致）；`style:gate` 通过；`build` 通过。
- 未执行：`npm run check` 整体命令（各子项已分别执行）、浏览器验收、真实 MySQL/Redis/Kafka/Nacos、安装版 Desktop、真实宿主
- 未执行且需单独批准：R-03（AI 工具契约）、P5（知识域单入口）、P6（A-01/A-02/A-03 三个 God 类拆分）
- 未覆盖：Worker 内部驱动、各源命令语义、CSS 门禁、运行时性能实测
- 本轮所有结论证据等级为“静态确认”；R-02、R-07 的具体耗时/请求数为结构推断，需运行时验证

## 建议顺序

1. **先做 R-02 的轻量 `connectionRefs()`**：它是 R-07 的前置，也直接降低 AI 调用成本，改动局部、可独立回滚。
2. **批次 1（低风险 R）**：R-01 快照去重、R-04 回执裁剪、R-08 校验合并、R-09 白名单派生。
3. **批次 2（性能 R）**：R-07 刷新通道收敛 + 指数退避，配合 R-02 的索引。
4. **批次 3（接口收敛 A，需产品确认）**：R-03 AI 工具前置、R-05 知识 API 合并、R-06 经验库 UI 合并。
5. **批次 4（A 类单独方案）**：A-01 / A-02 / A-03，先补行为测试，再迁移调用，最后删旧实现。
6. **独立任务（D）**：D-01 文档分层与索引修正，不进入代码批次。

暂缓理由：R-03/R-05/R-06 会改变模型可见契约或用户可见入口，按章程第 13 条不能和清理混批；A-01/A-02 触及公共执行链与持久化，必须先有行为测试与独立方案。

## 最终处置（2026-12-06）

本轮结构治理到此冻结，不再为行数继续拆高风险耦合段。

### 已消除的根因

- **状态多写入点**：`ConnectionStateStore` 接管 `rows/folders/revision/structureRevision/lastActiveId` 与 layout、lastRun、entry 判定，`ConnectionService` 不再直接写这些字段。
- **恢复调度分散**：`ConnectionRecovery` 接管 `applyResource/applyHealth/clearRevive/markStable/scheduleRevive/runRevive/rpc/recover/releaseWorker/shutdown`，恢复定时器、退避与载体释放只有一条路径。
- **目录缓存与派发分散**：`ConnectionCatalogGateway` 接管 `catalog/redisRequest/executeCatalogTool/executeRedisReadTool/executeText/request`、只读判定、目录缓存、落盘快照与 `dispatchRequest`。
- **模块级符号隐式依赖**：`connection-service-support.ts` 导出常量、`fail`、`workerError`、`sameLogin`、`lastRunFromExecutions` 等，后续协作类可直接引用，不再复制或依赖同一文件作用域。

### 提交与行数

| 提交 | 内容 | `connection-service.ts` |
| --- | --- | --- |
| `f2732a9` | 抽公共支撑模块 | 1581 → 1479 |
| `59e067b` | 拆恢复调度与载体释放 | 1479 → 1308 |
| `83a5e91` | 收敛目录与请求派发 | 1308 → 1041 |
| `b1063ad` | 适配目录拆分后的结构断言 | 1041 |

当前基线：`connection-service.ts` 1041 行；`connection-catalog-gateway.ts` 384 行；`connection-recovery.ts` 247 行；`connection-state-store.ts` 137 行；`connection-service-support.ts` 128 行。

### 冻结的债务

1. `ConnectionService` 生命周期段（`startConnection`/`openCandidate`/`closeConnection`）仍与 worker 载体、调度器、运行时表强耦合。迁出需要 25 个以上 host 端口，且即使迁出整段，文件仍在约 690 行，达不到 600；判定为**低收益高风险**，冻结。
2. `SqlTemplateStore` 1569 行，文件存储与知识/模板仓库、格式规范化函数互引。先抽格式支撑就是 400 行级搬迁，风险落在知识库落盘与迁移路径；判定为**可读性债务**，冻结。
3. 客户端 `sql-workspace-tab.tsx` 598、`workbench-shell.tsx` 584、`schema-cache.ts` 550，已达到 600 线，不再继续拆。

### 再评估触发条件

出现以下任一情况才重新拆，不以行数为由启动：

1. 生命周期段再次出现第二个入口复制同一判断；
2. 新增数据源需要改 `openCandidate` 握手分支超过两处；
3. 知识库落盘出现第二条独立写入路径；
4. 单文件修改连续两次引发跨域回归。

