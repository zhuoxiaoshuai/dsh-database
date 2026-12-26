# 数据源接入指南

## 2026-10-05 执行与结果契约

来源适配只准备、授权和解释本源操作；不维护另一份文档或当前结果。Host 负责捕获必填 `DocumentExecutionIdentity`，来源通过 `projectLiveResult` 提供结果载荷。共编直接响应、错误回执和事件携带原身份；客户端统一使用 `useDocumentResultBus.accept`，不能在编辑器安装结果或补出执行目标。

准备结果以 `sourceKind` 区分，SQL 专属入口和 Worker 授权证明定义在 SQL 适配。授权阶段返回分析，外层记录元数据后复核原快照，再使用现有队列派发。旧 action 只转换协议边界，不得另定修订或权限规则。

HTTP 回包缺失、截断或无效时不能推断写入失败。新增来源需要验证提交后丢回包仍为 unknown，并且没有再次发送。真实环境未运行应保留 NOT_RUN；参考 `scripts/http-browser-receipt-fault-probe.mjs` 的独占临时数据库与浏览器故障验收。

基于 2026-10-03 当前实现。事实优先级为当前代码、当前需求、当前调用链、当前验收；历史计划不能替代这些依据。

## 连接生命周期的分工

新数据源沿用 [公共建连流程](connection-runtime.md)。按以下顺序补齐本源差异。

1. 在 Host 模块的 `connection` 中提供输入校验、连接指纹和已保存配置的读取规则。只有登录身份或保存格式有特殊语义时才实现对应的可选方法。
2. 在 `runtime` 中声明 Worker 入口、必要资源和传输方式等能力。Worker 默认独占。只有能按 `connectionId` 隔离回执、接管候选连接并单独释放资源的实现才可声明 `sharedWorker: true`。目前只有 Redis 声明，进程传输始终独占。
3. 在适配器内实现原生连接、执行、取消、恢复、关闭和故障分类。宿主负责排队、操作去重、代次检查、重试时机和资源回收调度。新源接入时用受控 Worker 验证失败、取消和迟到回执，支持共享的实现还要验证断开一个连接不影响另一个。

## 1. 开始前

浏览器声明不是执行身份或授权证明。现有 SQL 共编浏览器入口由 `connection-api.ts` 与 `connection-service.ts` 的 `execution-document-*` 固定字段白名单限制，`sql-browser-request.ts` 只保留格式校验；内部工具仍使用可信服务调用。新增源不得由浏览器指定 ai/system 来源、结果字段或记录元信息。SQL 格式化使用当前 Host SQL 与真实方言验证，不套用到其他命令模型。

客户端使用 `standard`；仅声明文本执行能力的来源使用 Host `standard-text`。Nacos 使用资源 pages，不声明文本执行。MySQL／Oracle 通过共享 SQL 客户端绑定和 createSqlTextExecution 分别接入；共编文档统一使用 ExecutionDocument，SQL Worker 和结构化维护保留专属适配。先定义本源真实连接配置、对象、实际需要的执行能力、上下文和结果，再实现差异能力。不要伪造 schema/table/database 等 SQL 字段。

共享类型目前是封闭联合类型，新增源需要显式扩展，并逐项修正类型检查指出的穷尽分支。当前 family 和 descriptor 也按既有类别声明；差异较大的新 family 必须扩展对应类型并验证，不得为了编译把新源伪装成 Kafka。测试 fixture 的类型绕过仅用于隔离验证。

SQL 目录生命周期可参考 `sql-catalog-operation.ts` 与 `ConnectionService.executeCatalogTool()`：结构化读取可以复用 runOperation 而不转换为可执行编辑文本。派发标记只能来自实际 Worker 发送，缓存命中不得伪造 dispatched；同一次工具中的多个底层请求共用一条主记录。工具参数确定的读取目标不跟随编辑器变化，不套用共编控制权要求。工具输出保留原字段，executionStatus 是内部信息。测试参考 `test/integration/sql/sql-catalog-lifecycle.test.mjs`，其工具注册和服务是真实实现，Worker 是可控 fixture，不能宣称业务环境或模型实测。

标准文档复用 `useExecutionDocument` 的控制／保存队列。接管可能增加 Host revision，控制响应不能仅因本地有新输入就丢弃修订基准；不得在控制请求尚未确认时另起独立保存链。交还期间继续输入要保留本地草稿并恢复 Host 人工控制，不自动执行。对应竞态验收使用真实 controlExecutionDocument 模拟“服务端已修改、响应迟到”，并核对卸载后没有排队控制请求。

## 2. 实施顺序和文件归属

| 顺序 | 实际入口 | 必须完成 |
|---|---|---|
| 1 | `src/shared/data-sources/types.ts`、`src/shared/workbench.ts` | 稳定 ID、Dialect、判别连接输入／保存配置、纯描述类型；SQL 范围保持 SQL 专属 |
| 2 | `src/shared/data-sources/<source>.ts`、`registry.ts` | 名称、能力、纯函数；不导入 React、Node、驱动或 Host |
| 3 | `src/host/data-sources/<source>/connection.mjs`、`module.ts` | 验证、指纹、保存配置规范化；必要时 sameLogin、requiresPassword、toSavedSettings |
| 4 | `src/host/<source>-worker.mjs`、源目录 `runtime.mjs` | Worker 握手、受限 actions、请求/取消/超时/资源释放；驱动只在 Worker 路径加载 |
| 5 | 可选源目录 `execution.ts` | 仅有文本执行时声明 normalizeContext、prepareText、authorize；其他结构化服务复用 runOperation |
| 6 | 按需声明 `explorer.ts`、`knowledge.ts` | 仅实现真实支持能力；AI 能力经公共 `db_*` 工具与来源 native/执行端口接入，不再为每个源维护独立 `ai-tools.ts`；资源页可通过专属服务读取，不提供空执行/经验接口 |
| 7 | `src/client/data-sources/<source>.tsx` 及源目录组件 | 表单、总览、编辑器、补全、结果、历史详情；按新契约声明连接能力与页签渲染组件 |
| 8 | 下表静态绑定及构建 | 两端声明一致、导入闭包、Worker 完整、测试源不进发布包 |

连接接口以 `src/host/data-sources/module-types.ts` 的 HostSourceModule 为准。保存服务继续负责 ID、保护字段和落盘；源模块规范化普通配置。沿用现有密码／CA 保护流程与快照投影，测试新候选成功后才替换旧连接。若新源有当前保护流程未涵盖的敏感字段，先分析并扩展明确接口，禁止放入普通设置或借用无关字段。导入、复制、编辑和恢复必须走同一适配。

客户端接口以 `src/client/data-sources/types.ts` 的 `ClientSourceModule` 为准：模块只需声明 `id/descriptor/connection` 与可选的 `tree/history/logo` 等连接能力，不再提供连接级工作区绑定或页签集合；校验器只验证 `id/descriptor`、`connection` 与 `tree/history` 基本契约（`tree.render` 与 `history` 同时存在或省略）。工作台页签由 `WorkbenchShell` 的统一页签结构 store 管理，`TabHost` 按 `tab.id` 渲染独立 `TabSlot`，并按 `kind + family` 分派到共享页签组件（SQL 的 `SqlQueryTab`/`SqlObjectTab`/`SqlAiTab`，命令型 `CommandQueryTab`/`CommandAiTab`/`CommandObjectListTab`，Nacos 资源页签等）。命令型模块提供 Editor、Result、runText、confirmDocumentRun 等 `CommandSourceConfig` 配置；对象列表通过 overview 渲染回调提供。EditorContext 不透明；executionContext/key/label 分别用于 Host 目标、客户端比较和用户目标提示。

多页签参考 `src/client/sql/workspace-bindings.tsx`（SQL）与 `src/client/workspace/source/source-workspace.tsx`（命令型）。页签结构只存稳定 id、kind、目标 `connectionId` 与业务参数（`NavigationItem`），草稿、保存句柄、结果内存与用量放页签 runtime；页签不保存连接对象或 bridge 快照。新增页签类型时在 `WorkbenchShell` 的 `renderTab` 增加对应 `kind + family` 分派，默认页签由 `ensureConnectionTabs` 纯选择器补齐，关闭统一走 `requestCloseTab(tabId)`。SQL 保留 `sql:*`、对象 `object:*`、AI `ai:*` 与全局 `object-list` 标识及保存格式；新源不能依赖这些 SQL 私有标识。

AI 使用公共 AiQueryFrame。四源共编使用同一个 ExecutionDocument hook，SharedQuery 仅为兼容投影；工作台、历史和文档共享执行订阅。经验使用 KnowledgeLibrary 的展示行、元信息、analysis 和 execution 内容；保留 SQL 分析策略可参考 useSqlKnowledge，不复制列表和整页布局。

### 文档、回执与导入接口

新增文档入口只调用既有 edit/control/run，不自行覆盖文本或修订。在线请求必须携带 generation 与 revision；离线编辑仍须 revision，不能执行。执行响应和事件须携带原始完整身份；展示层不能用当前目标补全旧结果身份。Redis/Kafka 的完整文本仅用于即时及内存归属，持久历史继续遵守来源载荷过滤。

SQL 回执统一经 sqlReceiptSteps 归一化，steps 是逐项事实，batch 只是有界展示；新预览携带 stepIndex。保留旧记录无 steps 的单结果显示，不推造逐项提交事实。来源授权必须对根节点、子查询、派生表和 CTE 同样应用禁止规则。

每个工作台在绑定层只创建一份 useExecutionDocument，编辑器及历史等入口消费同一控制器。edit(text, context) 把文本与目标作为一次人工编辑排队保存；unsaved 是只读状态。执行、格式化及交还复用队列；保存失败保留最新草稿并显式重试。客户端不通过旧 shared-query-* 修改 SQL 文档（该组 HTTP 入口已删除），统一走 `execution-document-*`；文档恢复由 hook 完成，结果订阅不得补水或修改文档。

SQL 来源复用 SqlReceipts；回执的成功序号对应 batch 预览，不能把最后一个结果当整批结果。unknown 写入只可查看、复制与导航核验，不能直接套用重试。网格丢弃草稿后必须等待新读取成功才恢复编辑。

导入工具 schema 必须与来源配置及 Host 校验贯通。Kafka brokers 是数组，tls 是布尔值，认证枚举为 none/plain/scram-sha-256/scram-sha-512；用户名根据认证规则校验。导入只登记，不登录，不接收非空 password/privateKey/privateKeyPem/caPem。created 按实际来源投影，skipped 外框兼容。

快照及 execution-wait 可携带 storage.executionHistory{degraded,retrying}、storage.workspace{degraded}。新增 action execution-persistence-retry 只接受 action 字段，无执行内容或路径；成功返回 saved=true，实际落盘失败返回 saved=false/503。客户端复用原执行订阅，不能新增状态轮询；缺失状态不等于正常。历史重试不补写失败文档，不访问数据库。

Explorer／Knowledge 的生产入口使用 `hostModules`。模拟注册项只放测试夹具，注册用法见 `test/contract/data-sources/data-source-registry.test.mjs`。关闭的 SQL 页签不保留恢复副本，仍打开的持久化 SQL 页签由工作台布局恢复；不向公共上下文新增状态扩展框架。

## 3. 必须核对的静态绑定及打包

| 文件 | 新源接入修改 |
|---|---|
| `src/shared/data-sources/registry.ts` | 纯描述导入、描述数组、支持 ID |
| `src/client/data-sources/registry.ts` | 客户端模块导入及绑定数组 |
| `src/host/data-sources/modules.ts` | Host 模块导入及绑定数组；runtime 注册由 hostModules 派生（`getSourceRuntime`／`registeredSourceRuntimes`） |
| `src/host/ai-tools-v2.ts`、`ai-tools-v2-sources.ts`、`ai-tools-v2-dedicated.ts` | 公共 `db_*` 入口统一适配各源 `ai-actions.ts`；只有真实支持的专属能力才登记专属工具，不再有每源 `ai-tools.ts`、`ai-modules.ts` |
| `src/host/knowledge-policy-registry.ts` | 非 SQL 经验分析策略及支持 ID；SQL 专属分析仍走原适配 |
| `scripts/build.mjs` | 新 Worker 复制；源目录 mjs 已递归复制，检查所有外部相对导入 |
| `package.json` 与锁文件 | 精确驱动版本、Worker 文件清单、专属验收命令；不要静默改变旧命令含义 |

另核对 `src/host/data-sources/provider-registry.mjs`（Provider 工厂与形状校验）及其两张注册表 `sql-registry.mjs`／`redis-registry.mjs` 的底层 Provider 语义：它们承载 SQL／Redis Provider，并非所有 family 的总模块入口。新源只有符合其契约才加入，不为满足数组一致而伪造 SQL 能力。根模块、runtime 与客户端的注册才是新标准源必须完成的绑定。

`test/contract/data-sources/source-registry-consistency.test.mjs` 以 Shared 的 ID 和家族核对各注册图。Client 和 Host 分别绑定同一个 Shared 描述和同一个 Worker runtime 声明。驱动与底层 Provider 注册仅由 Worker 装配。SQL 工具组按 Shared 方言顺序派生，Host 每组登记一次。

不保证“只改两个文件”。允许修改共享类型和根部静态绑定；不允许新增源时在公共查询、AI、经验或工作台流程加入产品 ID 特判。

## 4. 执行、AI 和经验调用链

人工：命令台页签（`CommandQueryTab`）→ 专属 runText → connectionBridge.executeText → 认证 source-execute → 实际连接模块 → normalizeContext → 等待 prepareText／authorize → 按模块记录策略协调生命周期 → 配额等待及派发前复核 → Worker action 白名单 → 专属结果投影 → 公共结果外框。Redis／Kafka owned 创建单一记录；SQL none 返回原 Result、零记录。旧 SQL query/manual-query 也经实际模块，保留原 action 和默认值。

上下文必须由实际连接模块验证。actor、环境、generation 来自 Host，浏览器不能提供可信 AI 身份、授权标记或只读证明。prepared.input 是源模块生成的请求，不直接透传浏览器对象。摘要不得保存凭据或完整业务载荷；持久历史与本次有限结果分开。

AI：真实工具身份／callId → 源参数转换为实际文本 → 发布共编文档 → 复核控制权、revision 和上下文 → 同一执行链 → 单一记录／公共事件。只读列表或状态工具没有实际可执行文本时不要编造。用户接管不撤销已派发动作；迟到结果只能结束自身记录。事件携带连接与 generation，结果不能覆盖新的修订。

经验：公共草稿 → 源校验／规范化指纹／分析 → KnowledgeService 与现有唯一存储。打开、保存和分析均不执行；试运行经正常授权执行，错误／结果匹配草稿版本。没有安全语义分析时明确显示未分析，不虚构相似度。

参考 `src/host/data-sources/kafka/` 和 `src/client/data-sources/kafka.tsx`。Kafka 仅有现有读取能力，PLAIN 可不启用 TLS，启用 TLS 必须验证证书。Redis 保持命令 ACL、默认空黑名单和环境权限；SQL 保持批量、维护确认、网格、事务及恢复。

Kafka 的参考细节：`command.mjs` 同时负责人工文本、结构化 AI 参数格式化和经验校验；`result.mjs` 限制最终结果与列表分页；`completion.ts`/`name-cache.ts`（均位于 `src/client/kafka/`）只提供中文输入辅助和当前连接已读名称。AI 工具经标准执行链和模块 `projectLiveResult` 发布一次结果，不能再手工发布第二个完成事件。只读元数据操作使用 Kafka 专属 scope，不关闭共享 Admin；PEEK 独立 Consumer 不提交 offset。新源可参考这些边界，不应复制整套页面。

## 5. 可运行的接入验收

运行 `npm run test:source-module`。现有 `test/fixtures/source-module-host.ts`、`source-module-client.tsx`、`source-module-worker.mjs` 是测试专属模块；`scripts/source-fixture-registrations.mjs` 只在隔离 esbuild 注册位置加模拟源，生产代码不加载它。

| 能力 | 实际证据 |
|---|---|
| 认证／目标校验 | 未认证 401，非法上下文拒绝 |
| 公共查询 | 真实标准挂载、ConnectionService 和 Worker，单次只产生一条记录 |
| AI | 发布／执行，输入接管拒绝 AI，交还后执行及 execution ID |
| 结构化 Explorer | 使用模拟源的 native 端口，经认证入口读对象并完成 Worker 请求 |
| 经验 | 从查询页保存，正式存储保存不执行。重新打开保存的命令并运行后产生一条记录 |
| 页面 | 420／768／1200 宽度，浏览器无 pageerror |

`test/contract/data-sources/data-source-registry.test.mjs` 只证明注册契约、缺项／重复／未知 ID 拒绝；不能代替上述闭环。新源另补自身协议、ACL、取消、超时、断线、二进制、分页及结果上限实连测试。

验收顺序：`npm run check` → `test:source-module` → 专属实连 → `test:package-closure` → 补全／竞态／工作台浏览器 → 无版本豁免安装。构建、打包、安装串行。发布检查确认不包含 mock-source、测试 Worker 和 fixture 标识。Web、容器、Desktop、业务集群各自记录；缺环境标 NOT_RUN。

现有测试环境复用：用户明确提供测试实例后，安装验收可设置 `DSH_TEST_EXISTING_ENV=1`；`scripts/existing-test-environment.mjs` 检查当前 mysql8／oracle19／redis／kafka 的运行状态和映射端口，不创建容器、下载镜像或探取认证文件。账号通过本次进程的 DSH_TEST_MYSQL_PASSWORD、DSH_TEST_ORACLE_PASSWORD、DSH_TEST_REDIS_USERNAME／PASSWORD、DSH_TEST_KAFKA_USERNAME／PASSWORD 提供；Oracle 服务可用 DSH_TEST_ORACLE_SERVICE 指定。凭据不写入报告或源码。SQL 仅创建并清理本轮独立测试库／用户，Redis 仅处理随机 Key，Kafka 仅处理随机 Topic；不得在复用模式中清空 Redis DB 或删除既有容器。默认一次性模式保留，后续实连脚本复用环境需沿用相同的明确授权和对象归属规则。

## 6. 偏差与停止条件

遇到公共产品特判、接口必须伪造 SQL 字段、权限或存储语义变化、旧专属方法仍有调用、新客户端无法满足取消／有界读取时，停止受影响步骤。记录实际调用链、最小复现和接口缺口，区分测试过时、旧缺陷、计划错误与本轮回归，再提出修订。不能通过放宽权限、吞异常、删除有效测试、强制点击或把假数据写成实连完成任务。

## Redis 命令作为标准执行参考（2026-10-01）

Redis 命令使用 `standard-text`，参考 `src/host/data-sources/redis/execution.ts`。SCAN、Key 补全／浏览／编辑和命令元数据走 `HostSourceModule.native`。四个结构化 HTTP 动作绑定 Redis 目标与人工身份。Explorer 可以登记 `nativeActions`，由公共传输层路由到源端口。

`PreparedTextOperation` 可以提供 `classifyInterruption(error, { aborted, dispatched })` 和 `completedResultIsDefinitive`。生命周期由 Host 提供；不能从浏览器上传可信派发状态。`runOperation` 回调的 `markDispatched()` 必须在 Worker 的 postMessage 成功后调用。未提供中断分类的模块沿用已有分类。结果事件使用实际记录终态，释放取消监听器及控制器；每次调用只有一条主记录。

Redis 四个命令入口共用模块授权与派发前复核。新数据源应按自己的协议判断未知结果，不复制 Redis 命令规则。参考 `test/integration/host/sql-document.test.mjs` 的取消竞争和 `test/integration/redis/redis-target-lifecycle.test.mjs` 的真实服务／Worker 队列用例；fixture 超时回复是分类测试，实际取消与连接中断另由 Redis fixture 验证。

## SQL 兼容入口复用生命周期

`src/host/sql-operation.ts` 与 ConnectionService 的 runSharedQuery／explainPlan 展示了保留已有协议和执行算法时如何复用生命周期。SQL 文本模块现在为 standard-text；普通查询零记录，共编／解释以 external 复用已有单一主记录。db_list / db_describe 目录工具和维护仍是结构化专属接口。

Host 内部 OperationMetadata 显式提供现有 SQL 历史字段及 historyVisible=false；OperationContext 提供 executionId、markChecked，deferCheckPassed 将授权通过事件延后。projectCompletion 返回原 message、Result、conclusion，由 runOperation 唯一调用 complete，结果限量沿用 ExecutionStore。来源不能覆盖绑定中的身份与 generation。

派发标记必须通过 request 的内部 onDispatched 在发送成功后产生；beforeDispatch 在原队列之后复核文档快照。普通人工查询与人工接管共编查询都按账号权限执行 DML；AI 写入只允许 SIT。批量结果属于单次生命周期，逐项回执保留成功、失败、未知和未执行。旧 action 仅薄适配权威文档，修改与执行必须带 revision。相关服务与 Worker 测试见 `test/integration/sql/sql-operation-boundary.test.mjs` 与 `test/integration/sql/sql-operation-queue.test.mjs`。

## SQL 文本入口与记录所有权

参考 `src/host/data-sources/sql-execution.ts` 与 `src/host/text-execution.ts`。prepareText 和 authorize 可以异步，公共层必须等待；异步完成后再次检查取消。TextEntryOptions 只能由 Host 方法构造，不透传 HTTP input 中的 entry、lane、recordPolicy 或授权证明。SQL query、manual-query、shared-query、explain 是模块内部入口，入口身份不能仅从 user/ai 推断。

准备结果的 recordPolicy 默认 owned，queue 默认 manual；无行为的 authorizationLocation 已移除。none 不建立记录；external 要求真实上层 signal 和 onDispatched，不接受 execution ID 代替；owned 由顶层标准服务调用一次 runOperation。dispatchTextOperation 不创建记录、不另起队列。Host 校验并提供可信授权，Worker 继续核对实际对象、连接身份与整批语法。HTTP 输入不得选择身份、lane 或授权证明。

SQL source-execute 支持 `{ text, context?: { schema?: string } }`，返回原 Result，无 executionId/executionStatus，与 manual-query 的人工权限和额度一致。所有普通多语句先整批静态授权，再顺序执行；执行第 N 步失败仍保留已完成步骤，成功和未知写入不自动重放。共编执行只取文档 context，保存、控制与执行共享顺序。EXPLAIN 仅支持 SELECT，复用同一文档及生命周期。

新源优先沿用默认入口；只有实际业务存在权限、配额或记录差异时才定义专属入口。测试参考 sql-text-execution.test.mjs 的真实服务/认证分派、模块与原 SQL 执行器，sql-operation-lifecycle.test.mjs 的授权与排队竞态，以及 installed-sql-text.mjs 的现有实例权限和部分写入验收。

## 本地工具接入生命周期

不需要在线数据库的工具参考 `src/host/local-ai-operation.ts`。先由真实工具入口验证对话和既有参数，再调用 `runLocalOperation()`；可选关联已保存连接，不调用 liveConnection、不伪造 generation、不占数据库配额。与连接操作共用同一私有生命周期，不能再创建／结束第二条记录。

业务回调返回 `{ value, message?, conclusion? }`，value 保持原工具结构，内部 executionStatus 不进入旧输出。上下文提供 executionId、markChecked、markRunning、受限 annotate（sql/draft）；本地操作不能标记 dispatched。当前三个工具的五个分支显式保持 type=tool、historyVisible=false，不向查询历史新增项目，也不发布执行文档完成事件。

提前取消必须阻止业务开始；已提交的保存不承诺取消或回滚，不自动重试。确定的保存回执可返回调用方，但既有 cancelled/unknown 记录不能被覆盖。失败投影必须脱敏，并明确保留已有分类。测试参考 `test/unit/host/ai/local-ai-operation.test.mjs`（真实工具、离线连接与实际存储）及 `test/integration/host/sql-document.test.mjs`（资源清理与终态竞争）。普通查询与无记录状态工具不因使用公共底座而自动增加记录。

## 结构化 AI 读取复用生命周期的参考

Redis `native.ts` 和 `read-operation.ts` 展示了结构化读取适配。现有 `ConnectionService.executeRedisReadTool()` 把实际工具身份转交 Redis 端口。源端口只接受已登记的 AI 读取操作，将控制权及版本复核交给派发前钩子，使用 AI 配额和 `runOperation()` 的单条记录。浏览器读取及 Key 修改使用人工配额。Worker 继续区分共享读取与写入中断，保留各自的取消、清理与回执规则。

公共外围可选 `summarizeFailure(error, lifecycle, status)` 仅提供安全持久摘要，未提供时保留默认行为。Redis 读取固定摘要不保存原始 Key／match／结果，保留当前 SHA-256 Key 目标摘要；工具输出不增加内部终态字段。读取不发布虚构文本或编辑器结果事件。

Key 补全不写记录，总览刷新不增加历史噪声。`test/integration/redis/redis-target-lifecycle.test.mjs` 用显式释放队列的 Worker 验证接管、改文、切库、代次与取消；`scripts/redis-read-ui-acceptance.mjs` 挂载实际公共工作台与工具注册，由 `test:workspace-ui` 调用。这是受控 Worker 证据；真实 Redis 普通／TLS 的取消和断线由 `test:redis` 的透明 TCP 中继另行验证。

## 公共框架与资源型来源（2026-10-10）

Host 模块只要求 id、runtime 和 connection；execution、explorer、knowledge、ai 按需声明。客户端只要求 id/descriptor、connection 与可选 tree/history，页签渲染由 `TabHost` 按类型与 family 分派。注册器验证已声明能力，入口在缺少能力时明确拒绝。runtime.documentKind 只由有执行文档的来源声明。Nacos 是资源型页签的参考，不为其添加 command 文档、SQL 方言或数据库池。

连接行由公共 ConnectionTreeBranch 管理。tree.render 提供来源资源子树并通过 onSelect 绑定导航；SQL 的子树与 schema/navigation/cache 控制分别位于 client/sql/connection-tree.tsx 和 catalog-controller.ts。导航状态按连接隔离，重连时在新资源请求启动前失效旧缓存。SQL TreePaneActions 仍是 SQL 内部协议，不能扩展为全局事件总线。

请求使用 createRequestScope.latest(key)：同 key 替换，其他 key 可并发；invalidate 清理整个连接范围。usePagedList 显式传资源 identity，保留来源游标解释。资源页的页码接口可以直接复用 request scope，不强制转换为追加列表。ResourceList 只负责搜索/刷新/状态/分页外壳；源提供控件与数据。SearchTree 被迁移到该外壳，Redis/Kafka 与 Nacos 都实际使用它。

DialogFrame 处理可访问性、关闭与遮罩；ConfirmWriteDialog/连接确认和 Nacos 预览复用它。页签关闭确认统一由 `WorkbenchShell.requestCloseTab` 按页签类型处理（SQL 绑定页签、Nacos 脏配置、脏对象页签）；`useNavigationGuard` 在连接/会话等动作边界保护脏草稿并提供 beforeunload。只注册真实未保存资源，不给已自动保存的 SQL 文本虚构 dirty 状态。编辑器复用 useEditorHost 与 textEditorExtensions，限制由调用方声明，SQL 补全仍独立。

workerExchange 负责 requestId 匹配、超时、监听清理与单次结束；ConnectionService 保留来源派发、缓存、进度、事务、取消/回执策略。生产 SQL/Redis family registry 分层保留，旧合并 registry 已移除；测试聚合真实 registry。可信 AI owner 统一由 ai-tool-context 获取，Redis/Kafka 知识操作复用 knowledge-dispatch，不创建新工具编排。

Nacos UI/AI → Host NacosService → 既有 Worker 通信 → ConfigurationService/NamingService → NacosHttpClient。写入预览签名无状态；写回执使用现有 operation-runtime/ExecutionStore。完整边界见 [Nacos 指南](datasource/nacos.md)。

## SQL 方言扩展点（2026-12-11 起）

新增一个 SQL 方言时，以下能力已经声明化；不允许为新 id 在公共流程加分支。

| 扩展点 | 位置 | 约定 |
| --- | --- | --- |
| `identifierQuote` | `shared/data-sources/types.ts` | 取值 `` '`' \| '"' \| '[]' ``；`quoteWith` 对 `[]` 只把 `]` 加倍为 `]]` |
| `formatterLanguage` | 同上 + `shared/sql-format.ts` | 六档 `mysql/plsql/postgresql/transactsql/mariadb/snowflake`；`FORMATTERS` 映射未登记语言直接抛错 |
| `pageClauseNeedsOrder` | `shared/workbench.ts` | 为真时 `composeTableSelect`/`draftSelects`/`selectTable` 在无 `ORDER BY` 时补 `ORDER BY (SELECT NULL)` |
| `ownerFromSchema` | 同上 | 为真时对象选择语句用 schema 作 owner，否则沿用 `connection.database` |
| `alterColumn` | `host/data-sources/<id>/…` | `structureMaintenance !== false` 时必填；`ddl-plan.mjs` 不再写死 `MODIFY` |
| `commentColumn` | 同上 | 同上；不支持独立语句的方言在 hook 内抛出明确错误 |
| `supportsDollarQuote` | `shared/sql-lex.ts` | 为真才识别 `$$…$$` / `$tag$…$tag$`，`$1` 绑定不受影响 |
| 目录展示语句 | `host/sql-catalog-operation.ts` | 必须在该文件登记；**不得**改走 `getSqlDataSource`，否则 `driver.mjs` 会进入 Host 主包并触发边界校验 |

新增方言的检查点：

1. `test/contract/host/sql/sql-provider-contract.test.mjs` 会在注册期校验 hook 齐备、`sql-rules` 覆盖、目录语句登记。
2. `test/unit/host/sql/table-locks.test.mjs` 用合成 `LexProfile` 覆盖 `[]` 与 dollar-quote；真实方言行为由既有用例锁定。
3. 客户端仍只需一个 descriptor + 共享 SQL 页签组件（`SqlQueryTab`/`SqlObjectTab`/`SqlAiTab`）与 `SqlConnectionTree`/`resolveTabSchema` 的方言元数据，不新增页面。

新 family（MongoDB / HBase）目前只有调研结论，`DataSourceId` 联合仍为 7 个；实现时需同时补 Host 模块、客户端模块与 worker，不允许先加 id 再补空实现。


