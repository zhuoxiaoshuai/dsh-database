# 代码评审修复（2026-11-26）

原则：外科手术式最小改动，不增加代码复杂性；架构级重构（错误 code 化、构造函数 options、上帝类拆分、CSS 单源、执行存储增量序列化、连接解析单源、三代共享模型收敛）不在本次范围，另行立项。

## 本次修复

功能性：

1. `package.json` `engines.node` `>=24` → `>=20`。回归 AGENTS.md §3：桌面宿主跑 Node 22.x，收紧值会拒载。
2. `launch.ts` `resolvePluginTarball`：由 `readdirSync().find()`（目录序首个，恒选最旧）改为按文件名版本号降序取最新。
3. `ai-tool-contract.ts` `nextExample`：`truncated` 不再建议 `limit*2` 突破服务端 500 硬上限；未达上限时封顶到 `DEFAULT_QUERY_ROW_LIMIT`，已达上限改为提示收窄条件/分页，消除模型死循环。
4. `register.ts`：捕获 `ctx.tools.register` 返回的 disposer，注册中途失败回滚与 `dispose()` 时逐一卸载，避免悬空工具指向已释放服务。
5. `host-contract.ts` `statusRoute`：仅会话无效回 404；内部异常上抛由 `index.ts` 外层 catch 回 503，不再把存储降级误报为「请选择有效对话」。
6. `shared/execution.ts` `clipSql`：按字节截断（UTF-8 边界安全），不再「按字节判断、按字符截断」导致中文 SQL 超预算。
7. `connection-api.ts`：413 早退补 `Connection: close`，避免未读完的请求体在 keep-alive 上残留。

冗余/一致性（行为不变或仅澄清）：

8. `query.mjs`：删除两处完全相同的死 catch 分支；硬编码 `500` 改引用 `DEFAULT_QUERY_ROW_LIMIT`。
9. `connection-service.ts`：提取重复的 `summarize` 导入摘要助手；删除 `saveWorkbench` 中已 throw 后仍解构 `visibleSchemas` 的死代码；`sha256Text` 改名 `sha256RawText`（原文哈希语义）。
10. `sql-template-store.ts`：`sha256Text` 改名 `sha256NormalizedText`（CRLF 归一语义），与上条区分；`preview()` 的 `similarTemplates` 只算一次。
11. `ai-tools.ts`：`bind()` 去掉无意义中间变量，直接别名 `resolveKnowledge`。
12. `register.ts`：删除 `window-open` 不可达的同步 try/catch（spawn 错误走异步）；窗口 token 注释由「一次性」更正为「TTL 内可复用的委托 token」。
13. `package.json` `files`：删除与 `lib/shared` 重复的 `lib/shared/limits.mjs` 条目。
14. `connection-service.ts` `syncNavicat`：`oracleMode` 与 `importConnections` 对齐（`sid` 否则 `service`）。

## 复核后确认无需改动

- 无主键网格 `#index` rowKey「写错行」风险：`object-workspace` 以 `guardUnsaved()` 拦截刷新/筛选/排序/翻页，`sql-workspace-tab` 在每次新执行/删除步骤/清空时清 `changed`/`drafts`，编辑无法跨结果集变更存活，已有防护充分。
- MySQL 权限解析无显式 grant 默认全允许、结构维护被实例级例程阻断：均为有意的保守/乐观取舍，DB 端最终强制，改动影响面大，保留。
- `.ts/.mjs` 成对文件与 `host/shared` shim 为双模块解析的纯重导出，非冗余。
- 客户端尺寸预检、`saved-connections` 双层校验、`merge()` 前后双快照、DML `expectedRows` 回断、browse tokenizer+authorizeSelect：合理的信任边界/纵深防御，保留。

## 验证

- 新增 `test/review-fix-2026-11-26.test.mjs`：tgz 选最新、clipSql 字节截断、AI 截断建议封顶。
- `npm run typecheck`：host + client 全通过。
- 受影响区域单元测试 259 项全通过（review-fix / host-contract / sha256 / navicat-import / ai-tools-registration / execution-store / sql-templates / sql-template-merge / query-pool / standalone / database-ai / ai-redaction / sql-experience-integrity / knowledge-store / connection / database-host / sql-execution / browse / dml-plan / sql-text-execution / session-manager / connection-worker-contract）。

## 架构级改动（第二轮）

已完成并验证：

- 架构2 构造函数 options 化：`ConnectionService` 增加具名 `ConnectionServiceOptions` 重载，serve/register 改用 options；保留位置参数重载兼容既有 93 处测试调用，零破坏。
- 架构6 连接解析单源：`resolveAiConnection` 增加 `allowOffline` 模式，`ai-tool-registration` 路由层删除内联选择，改复用同一函数（宽松模式选中 + ensureAiConnection 登录），消除两套规则漂移。
- 架构1 错误分类 code 化（增量第一步）：`cancelledError` 挂 `request_cancelled` code；`executionStop`/`classifyOperationFailure` 优先读结构化 code、正则兜底历史消息；新增 `error-code-classification.test.mjs` 契约测试。分类基础设施（errorCodeOf/ConnectionRequestError/ServiceError）已存在，本次把热路径分类接到 code 上；其余 throw 点逐步挂 code 为后续增量。
- 架构5 执行存储增量序列化：`#retain` 结果字节数按对象引用缓存（`#resultBytes`），避免每个事件对全部结果重复 JSON.stringify；缓存随记录删除清理。`#serialize` 超预算裁剪循环涉及 minimal/dropPreview 模式交互，正确性优先，保持原样。
- 架构4 CSS 单源（去重核心）：内嵌拼接 `theme + style 去 import` 收敛为 `css-freshness.mjs` 的 `embeddedDatabaseCss` 单实现，gen 脚本与 build 共用；`--check` 门通过。三份生成物入库的存储模型有 gate 兜底，整体单源化（生成物移出 git）属构建链改造，另行处理。

本轮暂缓（第三轮已落地架构3 与架构7 Phase1，见下）：

- 架构3 上帝类完整拆分：第二轮暂缓，第三轮按「纯计算抽离 + 提交留类侧」完成。
- 架构7 三代共享模型收敛：第二轮暂缓，第三轮完成 Phase1（迁移完整性测试封死），Phase2/3 仍按发布里程碑排期。

验证：`npm run typecheck` 通过；受影响区域 367 项单元测试全通过；CSS `--check` 通过。

## 架构级改动（第三轮）

- 架构3 上帝类拆分（完成）：新增 `src/host/connection-import.ts`，把导入/Navicat 对账/文件夹组织的**纯计算**抽成「快照进、快照出」函数：`reconcileImportConnections` / `reconcileNavicatScan` / `reconcileSyncNavicat` / `reconcileImportQueries` / `applyOrganize` / `applyMove`，助手 `sourceFingerprint` / `sha256RawText` / `summarizeImportEntry` / `navicatChanges` / `navicatLoginChanged` / `normalizeSourceConnection` / `navicatInput` / `folderPathOf` 一并搬入。外部端口只有两个函数（`ImportLookup` 模板查找、`ImportPublish` 查询发布）+ 数据快照，不是 DI 袋。`ConnectionService` 对应方法瘦身为「取快照 → 调纯函数 → 提交（commitConnections / navicatSources.save / disconnect）」；`#navicatInput/#navicatQueryEntry/#folderPathOf` 删除，合并为 `#importLookup()`。登录变更断连改为纯函数返回 `loginChangedIds`、类侧按 live 过滤后 disconnect（commitConnections 不改运行时，时序等价）。单向依赖，无循环。新增 `test/connection-import-reconcile.test.mjs`（12 项）锁语义；`navicat-import / connection-folders / connection-tree / database-saved-connections / connection / database-lifecycle / architecture-consistency` 全绿。
- 架构7 Phase1 迁移完整性（完成）：新增 `test/shared-query-migration.test.mjs`（3 项），证明三种存量形态（仅 sharedQuery / 仅 aiCollab / 两者并存）经 `legacySharedQueryDocument` + `#layout` 无损迁移成 aiDocument（text/schema/revision/controller 保留），回写后 legacy 字段剥离、二次加载幂等。同时确认公共投影仍带兼容 `sharedQuery`（`sharedQuerySurface`），属 Phase3 收敛目标。Phase2（退役客户端 `shared-query-*` 白名单、host 别名保留一版弃用）与 Phase3（删 legacy 类型/迁移助手/别名端点）以本测试为前置门槛，按发布里程碑排期，不在本轮强行删。
- 测试修正（两处预存失败，与本轮架构改动无关，仅改测试不改生产行为）：`package-runtime-closure.test.mjs` 的 `engines.node` 期望 `>=24` → `>=20`（对齐 AGENTS.md §3 与第一轮已改的 package.json）；`manual-sql.test.mjs` 的 413 用例 mock response 缺 `setHeader`，导致 `tooLarge()` 抛错被外层 catch 误回 400，补 `setHeader(){}` 后正确断言 413。

验证：`npm run typecheck` 通过；全量 `npm test` 1747 项全通过（含新增 reconcile 12 + migration 3）；CSS `--check` 通过。桌面端最终由用户重装 tgz 后手动跑一次 Navicat 同步与文件夹拖拽确认。
## Oracle 执行目标修复（回归修复，2026-11-26 晚）

现象：Oracle 连接上执行任何 SQL 都报 `ORA-01435: user does not exist`。

根因：第三轮新增的 Oracle `prepareManual`（`src/host/data-sources/oracle/driver.mjs`）在每条人工 SQL 前无条件执行 `ALTER SESSION SET CURRENT_SCHEMA`，而各处默认目标把 `connection.database` 当作 Schema 传入。Oracle 的 `database` 是 Service Name/SID（本机为 `ORCLPDB1`），不是用户/Schema，于是每条语句都在 ALTER 阶段失败。旧版本没有 `prepareManual`，故为回归。

修复：

1. 数据源描述新增可选 `defaultSchema(connection)`：Oracle 返回登录用户（`settings.username`），OceanBase Oracle 返回 `database`（其语义就是默认 Schema），MySQL 缺省仍走 `database`。
2. `shared/workbench.ts` 新增 `defaultExecutionSchema(connection)`；`sql-execution.ts` 的 `normalizeContext`、`connection-service.ts`（共享查询 / `query` 兜底 / 旧文档迁移）、`execution-document-service.ts`、`workbench-editors.ts`、`ai-tools.ts` 的默认目标统一改用它，不再把 Oracle 的 Service Name 当 Schema。
3. Oracle / OceanBase Oracle 驱动的 `prepareManual` / `prepareReadonly` / `prepareWrite` 统一走 `applyCurrentSchema`：目标为空则跳过；`ORA-01435` 视为「目标名不是 Schema」，保持登录默认 Schema 继续执行；其他错误（如 ORA-00942）仍抛出。客户端仍可能显式下发 Service Name，这一层做最后兜底。

验证：

- 新增 `test/default-schema.test.mjs` 的 `defaultExecutionSchema` 用例（Oracle / MySQL / OceanBase / Redis）；`test/manual-sql.test.mjs` 新增 Oracle、OceanBase 的 `prepareManual` 容错用例。
- `test/sql-text-execution.test.mjs` 的 Oracle 缺省目标期望改为空（未给 username 时），与「不把 Service Name 当 Schema」一致。
- `npm run typecheck` 通过；针对性 8 个文件 111 项、`manual-sql` 17 项全通过；全量 `npm test` 1749/1756 通过（3 项失败在 abortable / 宿主 dispose / 连接恢复取消路径，非本次改动面；4 项为同一文件内级联取消）。
- 本机真实 Oracle（`system@127.0.0.1:1521/ORCLPDB1`）复验：显式 `schema=ORCLPDB1`、显式 `schema=SYSTEM`、完全不传 schema 三条路径均返回 `1`。

## 安全、生命周期与前端竞态修复（2026-11-27）

本轮继续按“外科手术式最小改动”执行，不引入新的服务定位器、兼容层或大规模架构重构。

### 功能与安全边界

- MySQL 可执行注释与 `LOAD_FILE()` 统一经过授权策略，避免只读/导出路径绕过语句校验。
- Kafka 写动作分类收敛到 `isKafkaWrite`；未指定或未知 environment 保持 `unset` 只读，不再隐式当作可写 SIT。批量 shell 导出逐消息转义，空 key 与二进制值不被伪造；写结果增加完成核验。
- Redis 保留二进制安全解析；原子编辑通过 Lua 执行，集群/Sentinel 失败与取消继续向上传播，不降级成成功。
- 匿名窗口 API 消费一次性 handoff token 后立即轮换为短时 HttpOnly 会话 cookie；重复使用 handoff token 返回 401。窗口动作继续绑定已认证 peer 与存活 conversation。
- AI 批量导入先完整校验再一次性提交，拒绝携带凭据的字段与元数据目标，避免部分写入和秘密进入持久化历史。
- 执行记录使用 tombstone 防止取消/未知状态被迟到成功覆盖；已完成的迟到成功回执视为确定结果。

### Worker、持久化与前端状态

- 共享 Worker 候选连接使用唯一 candidate id，`adopt` 原子转为稳定连接 id；release 幂等，同 Worker 的多引用分别计数，临时监听器在成功/失败路径均清理。
- Worker 初始化期间收到关闭请求会排队执行；bucket 关闭可等待，运行时清理完成后才通知宿主 `onClose`，避免释放后仍有请求进入。
- 保存连接、SQL 模板、执行文档与工作台存储补充原子写入、容量/大小边界、会话或 revision 所有权校验，防止跨会话读取和并发覆盖。
- 前端请求按连接、generation、目标和文档 revision 识别；旧响应、迟到 hydrate、分页切换和重连草稿不能覆盖当前状态。保存失败继续显示未保存状态，重连后允许显式重试。
- CI 变更文件检测、样式归属、生成物新鲜度和发布包闭包门禁补齐；`engines.node` 保持 `>=20`，避免桌面宿主 Node 22.x 被误拒载。

### 验证

- 全量 `npm test`：1790/1790 通过。
- 跨切面评审回归：38/38 通过；最后调整的 package policy 专项：10/10 通过。
- `npm run typecheck`、仅类型依赖检查、`npm run build`：通过。
- `scripts/package-closure.mjs`：146 个发布文件，相对导入、ModuleLoader、manifest、Worker 与 OceanBase 附件闭包全部通过。
- CSS 新鲜度、生成一致性与定向 style ownership：通过。
- Playwright 使用本机 Chrome 完成真实组件验收：对象列表 575/1400/1920 宽度与拖拽、Redis 接管/取消/迟到回复/草稿隔离、12 项前端迟到响应与 revision 竞态全部通过，页面错误均为 0。
- 端到端执行链验收：MySQL／Oracle／Redis／Kafka 的注册工具 → Host → Worker → 事件总线 → 编辑器／结果渲染共 10 项通过，包含事件淘汰后的原生结果重挂载、原目标重试与过期 preview 零派发。

模块视觉门禁 `verify:modules` 未作为全绿项：m00／m01 通过；m02～m05 命中既有夹具缺口或设计基线不一致（树夹具、主按钮宽度、placeholder／panel 色、搜索当前命中色），m06 起运行超时。该结果与全量单测、构建和发布包闭包分开记录，不用视觉门禁的部分通过替代功能验收。

### 保留限制

Redis 客户端仍会先完整解析并缓冲回复，`encodeReply()` 只在之后截断输出。因此本轮消除了 Worker 输出无限增长，但没有消除超大 Redis 回复在客户端解析阶段的内存峰值；改为流式协议解析会显著增加复杂度，按本轮约束暂不实施。
