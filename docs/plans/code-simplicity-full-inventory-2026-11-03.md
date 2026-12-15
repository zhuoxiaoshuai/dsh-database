# 代码冗余与过度设计：完整候选处置清单（2026-11-03）

> 本页为修复前审查快照。实施后的 R1—R38 处置和验证见[整改记录](code-simplicity-repair-2026-11-03.md)。

> 合并阅读入口：[根因总结与整改分组](code-simplicity-root-causes-2026-11-03.md)。本页保留 R1—R38 的细项索引；新增链路复核补充了 R1 的普通 HTTP/Host 回执投影条件、R35 的合法人工入口，并收窄 R31 中同值预算的合并建议，以总结页为准。

## 本轮交付口径

上一份报告完成了全量文件扫描后的重点复核，列出了 10 项，不能代替完整清单。本轮继续到导出、私有递归岛、方法、接口字段、函数/连续语句克隆、样式、依赖、脚本入口和状态拥有者，**不以发现数量作为停止条件**。

本清单按根因整理为 R1—R38；每个具体候选另有台账，包含确认项、动态/外部调用排除项，以及有意保留的少量重复。它们不是 38 个都需要新建抽象的重构任务。

- [逐项候选处置台账](../../artifacts/code-simplicity-review-2026-11-03/review-ledger.md)：所有无生产引用导出候选、方法、接口字段、未使用诊断、长签名及全部克隆组。
- [机器可读台账](../../artifacts/code-simplicity-review-2026-11-03/review-ledger.json)：另含全部导出、全部文件指纹、样式、依赖、脚本、状态拥有者、legacy 命中和类型断言的归属。
- [首轮 R1—R10 的具体证据与建议](code-simplicity-audit-2026-11-03.md)。以本页及当前源码为准；旧报告的历史结论不自动沿用。

“完整”在这里表示约定的检查面已跑完，产生的候选全部有处置及依据；静态无引用不是任意删除外部契约的证明，也不声称对所有可能输入做了形式化证明。

## 覆盖与验证

| 检查面 | 完成情况 |
| --- | --- |
| 文件台账 | 709 个源代码、实验、Java、脚本及执行配置文件登记 SHA-256；交付复查时指纹无漂移 |
| 生产源码 | 427 个 `src` 文件，423 个非声明 JS/TS 文件；未发现整文件静态不可达项 |
| 符号 | 1,422 个导出逐项归类；82 个无生产/本地引用的值导出候选；另确认 5 个全仓无引用导出类型 |
| 接口/方法 | 4,421 个属性/方法签名节点，32 个无直接生产读取候选；500 个方法实现，19 个无生产点号/解构调用候选 |
| 重复 | 15 个精确函数组、15 个局部改名组、33 个结构相似组、57 个连续语句组；120 组间有重叠，不能相加当独立问题数 |
| 样式 | 939 条规则、483 个类；7 个无直接字符串引用的 db-* 类全部核对为动态生成；另有 4 组完全重复规则 |
| 未使用声明 | 额外启用 JS 语义诊断后共 85 条：含 1 条生成产物重复；源文件 12 条，scripts/test 72 条 |
| 结构 | 40 个至少 6 个参数的函数、16 个状态较集中的 Hook/组件、165 条 legacy/fallback/退休相关行、35 个强转候选全部归类 |
| 依赖/入口 | 检查全部 50 个直接依赖声明及 lock 中的消费关系，逐一登记 88 个脚本/助手入口 |
| 单测 | **沙箱外全量 1,319/1,319 通过**，0 失败、取消、跳过，约 163.7 秒，单测试设 60 秒上限 |
| 复现 | 回执事实丢失、长文档双份身份分叉、MySQL 注释误判和模拟源旧 transport 调用均有本轮受控证据 |

全量单测先在沙箱内停在本机 HTTP 受理 Gate。一个有 15 秒上限的隔离用例在沙箱内超时、沙箱外约 54ms 通过，之后在沙箱外完成全量检查；不能把这个沙箱停滞当成数据库产品故障。

本次增加了一个内存中构建的客户端包检查，不改 `lib`。完整构建、打包闭包、浏览器 UI 矩阵、真实数据库、安装版 DSH 和实际网络故障验收没有在本轮重跑。全量单测通过也不能推翻未覆盖边界的最小复现。

## 完整根因清单

### 执行模型、接口及旧路径

| ID | 优先级 | 确认项及全部主要位置 | 最小处置方向 |
| --- | --- | --- | --- |
| R1 | P1 | `shared/sql-receipts.ts:18`、`shared/sql-batch.ts:149`、两处客户端入口：整脚本请求步骤与逐句事实共用数组，丢后续回执；`host/operation-runtime.ts:160`、`host/connection-api.ts:278` 以 steps 为条件保存/输出部分结果，丢失只有 batch 的人工执行事实 | 同批修保存、HTTP、恢复与展示；请求身份、总体状态和完整事实分开；不自动重放 SQL |
| R2 | P2 | `host/query.mjs:207,250,290`、`test/sql-execution.test.mjs:44`、`test/query-pool.test.mjs:206`：真实人工路径已分流，旧 manual DML 分支只由直接单测维持 | 测试改走真实入口后退役分支，保留 AI 写入限制 |
| R3 | P2 | `host/explorer-provider.ts:9–22`、`host/explorer-service.ts:7,16`、`test/explorer-service.test.mjs`：旧 `catalog/redis/source` transport 适配只供夹具 | 统一 `request()` 合同，见 R33 的另一处旧夹具 |
| R4 | P2 | `test/helpers/source-registries.ts:3,23` 以及 explorer/knowledge/source-module 三份测试：替身注册器只测试自身 | 删除退役实现，测试实际 `createHostModuleRegistry` 和真实服务 |
| R6 | P2 | `host/ai-service-ports.ts:16`、`host/connection-service.ts:1060`、`host/text-operation-runner.ts:28`；Nacos request 及执行文档操作有同类长目标上下文 | 复用具体 Host 请求/上下文类型；不新增执行管理层，可信选项不开放给 HTTP |
| R7 | P2 | `host/source-runtime.mjs:117,126,163`、`shared/worker-protocol.ts:7`：结构化 failure 与平铺分类并存，前者未校验、未消费 | 选择实际错误合同，完成迁移后退役另一份；保留资源 epoch/cleanup |
| R14 | P2 | `host/query-pool.mjs:6,27`、`host/query.mjs:35`、`host/session-manager.mjs:1,11`、query-pool/query-retry 测试：`isFatal` 选项从不读取，默认通用 fatal 助手仅残留在默认值/再导出和测试 | 删无效选项、通用助手和对应假契约；`query.mjs:193` 实际消费的各源 `isFatalQuery` 必须保留 |
| R15 | P3 | 12 个测试专用便利入口，完整列表见下节 | 测试直接断言实际入口，删除不再服务生产的包装/投影 |
| R16 | P3 | `password-protector.ts:17` 的 base64 memory protector；`host/data-sources/oracle/types.mjs:68` 的测试/验收矩阵 | 移至共同测试/验收夹具；保留真实 DPAPI 和类型规则，不丢验收能力 |
| R17 | P3 | `ConnectionService.takeSharedQuery:488`、`returnSharedQuery:492`、`restoreRemembered:745`；`session-manager.mjs:132 maintenanceConnection`、`:214 markDegraded` | 生产无调用的内部便利方法；迁移测试后退役。实际公共 HTTP 控制入口与自动恢复不删 |
| R18 | P3 | `TreePaneActions.openSql/openNamed` 及 `workspace-bindings.tsx:270` 的赋值；`WorkspaceBridge.listConnections` 与 `connection-bridge.ts:95`；`requiresServiceOrSid` 四处声明/赋值；Nacos memory `loaded:true` | 删除不读取的槽/字段，保留同名本地功能、listWorkspace 和对象存在标记 |
| R19 | P3 | `provider-registry.mjs:21,27`：强制要求从不调用的 `connection.config` 槽，以及 structureMaintenance=false 的 OB 仍必须提供 DDL 抛错桩 | 去掉无消费槽；按已经存在的 capability 校验对应能力。不为几行桩重建插件系统 |
| R35 | P2 | `execution-store.ts:133` 与 `:135` 的两份文档身份、`connection-service.ts:87` 的 flat documentText 匹配 | 统一文档快照来源及长度语义，再由它产生查询字段；保留“全文”和“执行选区”的区别 |
| R37 | P3 | `module-types.ts:26 fingerprint(input: never)`；`connection-service.ts` 与 `ai-tool-registration.ts` 共 12 个 `as never` | 内部输入合同改为实际接收的连接设置/最小结构；保留未知外部输入校验，不泛化成万能 Record |
| R38 | P3 | 5 个全仓零引用类型，完整列表见下节 | 删除类型残留；不把其他纯类型依赖当死模块 |

### 缓存、客户端状态及实际重复算法

| ID | 优先级 | 确认项及全部主要位置 | 最小处置方向 |
| --- | --- | --- | --- |
| R5 | P2 | `object-workspace.tsx:247–298`、`sql-workspace-tab.tsx:246–307`：网格草稿组装、空新增校验、确认后清理和局部回调重复 | 合并两个纯草稿算法；SQL alias 映射、表页映射与各自归属检查保留 |
| R9 | P3 | `host/maintenance-capability.mjs:9`、`shared/maintenance-capability.ts:29`：同一个 unavailable 默认工厂 | 共享一个每次新建数组的实现 |
| R10 | P3 | `source-workspace.tsx:107,185`、`data-sources/kafka.tsx:73`：自定义查询页替代默认 UI，但默认执行状态仍初始化 | 默认查询成为按需挂载的叶子组件；公共导航、AI 和知识库继续共享 |
| R11 | P2 | `schema-cache.ts:172–181` 只有自递归、没有外部入口；`#schedule/defaultSchedule/#prefetchEpoch/#prewarmed` 旧配套仍在；低优先级任务唯一生产者是这座死岛；`readiness:182` 仅测试读取，`invalidateSchema:544` 无调用，`prewarmSchema:162` 仅转发 warmSchema | 连同孤岛依赖和不再有第二种取值的队列 priority 一起清理；保留按需字段预取、跨连接公平、epoch、在途取消 |
| R12 | P2 | `schema-cache.ts:267,315,354,408,450` 五类读取重复拥有 loading/ready/error、epoch、保留旧值、取消与通知协议 | 在同一类内收敛加载结算；保留各类分页、合并和 detailScope 差异，不造跨项目通用缓存框架 |
| R20 | P2 | `connection-service.ts:714–734` 重复清理后释放 permit；`source-runtime.mjs:120–130` 成功/失败分支重复等待原生清理并发回执 | 各拥有者内抽一个结算助手；Catalog/Read 配额与 Worker 原生资源仍分开 |
| R21 | P2 | `shared/cell-value.ts`、`shared/primary-keys.ts`、`shared/oracle-literal.ts` 反向依赖 Host；`structure-gates.test.mjs` 只扫 client 的直接 Host import | 纯值/类型/时间格式逻辑归 shared，Host 的会话初始化留在 Host；门禁检查传递闭包 |
| R30 | P3 | Oracle `policy.mjs:52` 与 `template-ast.ts:89`：从祖先 WITH 收集可见 CTE 的遍历重复 | 只共享树遍历，显式保留两处标识符规范化策略；不要合并授权与经验解析 |
| R31 | P3 | 同一规则散落定义：HTTP 请求字节上限（client bridge / connection API）；Kafka cursor 上限与解析（shared command / result / inspection / builder）；SQL 目录 offset（catalog-common / sql-explorer / schema-cache）；knowledge-sql-request 同一次恢复的两处 10000 | 按规则拥有者单源化并保留多端校验。Kafka 编辑器、AI 文档、单命令的同值上限约束对象不同，本次收窄为独立政策，暂不合并；字符/字节及不同操作 deadline 同样保留 |
| R34 | P2 | `maintenance-capability.mjs:15` 另写一套 SQL 字符串/注释扫描，没有 dialect；同项目已有 `shared/sql-lex.ts:22 skipRegion` | 复用方言感知区域扫描；不删除后续权威语法校验与维护能力限制 |

R21 的内存中构建证据：客户端输出实际包含 4 个 Host 路径模块，贡献约 13.5KB 未压缩代码；包括 `ALTER SESSION SET NLS_NUMERIC_CHARACTERS` 等初始化文本。当前 `lib/client.js` 也含该文本。**这证明了边界和打包范围问题，不证明浏览器会执行建连/ALTER SESSION。** 详见 `browser-boundary.json`。

### 构建、样式、测试与验收代码

| ID | 优先级 | 确认项及全部主要位置 | 最小处置方向 |
| --- | --- | --- | --- |
| R8 | P3 | `structure-gates.test.mjs:106–221` 手写 JS/TS 小扫描器，函数头只覆盖 function 声明，漏箭头和对象方法 | 降低门禁承诺或使用语法感知工具；重要依赖边界门禁保留 |
| R13 | P3 | `.mjs` 的 11 个普通未使用项见下节；常规 noUnused 检查因未开 checkJs 没有发现 | 清掉本地残留，参数位置按真实契约处理；不声称必须一次启用所有 JS 严格诊断 |
| R22 | P3 | `style.css:695/857`、`:696/856`、`:698/860`、`:699/861` 四组同上下文、同选择器、同声明重复 | 保留后出现的规则并同步派生样式；7 个动态类不删 |
| R23 | P3 | `package.json` 的 `@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-slots` | 源码/构建无引用，lock 也无其他包依赖；清单确认冗余，实施时仍需重装和构建验收 |
| R24 | P3 | 静态 fixture server / 页面启动重复：kafka-catalog-tree、query-layout、readme-screenshots、unified-workspace、grid-copy/unknown/values、execution-boundary/fact-adoption、tab-results/workbench-visual | 小型静态服务/开页助手；每个场景的网络注入和断言独立 |
| R25 | P3 | installed-ai/business/kafka/redis/nacos 各自复制同一 Host HTTP API 包装 | 一个接受 page/sessionId 的助手，保留真实认证环境，不能替换为绕过认证的客户端 |
| R26 | P3 | redis-acceptance 的 until；host-boundary-repair、redis-target、sql-catalog-lifecycle、sql-operation-lifecycle、sql-text-execution 的 waitFor | 同一等待助手，显式传 deadline/失败说明；等待实际条件，不能靠睡固定时长代替断言 |
| R27 | P3 | `scripts/kafka-fixture.mjs:12`、`kafka-tls-probe.mjs:19` 的 freePort 完全相同 | 共享一个 TCP 助手；保留各自容器与 TLS 生命周期 |
| R28 | P3 | knowledge-execution-adjacent / knowledge-terminal-retention 两脚本的 start、saveCurrent、edit 及重复前置动作 | 追加到已有知识夹具的动作接口；不合并或删除独立的终态场景 |
| R29 | P3 | scripts 49 条、test 23 条未使用诊断，包含公共夹具迁移后仍解构的 store/service/calls/save 等 | 逐条删未使用导入/本地绑定；回调必须保留的前置参数不能直接删导致移位 |
| R32 | P3 | `scripts/preview.mjs:9–34` 与 `src/serve.ts:64–142`：两套本机 HTTP 路由、cookie/origin/Host 校验、资源响应及释放流程 | 共享窄 HTTP handler；临时/持久化目录与服务拥有者参数化，不强并产品形态 |
| R33 | P2（验证缺口） | `test/fixtures/source-module-host.ts:22` 的 read 仍调用 transport.source；当前生产只传 request；现有 UI 场景没有走这条 explorer read | 对齐实际合同，并通过真实 ExplorerService/模拟源读路径做断言；R4 的假注册器测试不能替代它 |
| R36 | P2（验证稳定性） | `knowledge-sql-transport.test.mjs:84` 等先无限 await acceptedGate：请求失败时 outcome 已结束，Gate 永不 resolve，整个默认串行套件停住 | Gate 同时等待受理或失败，绑定测试 deadline；保持原先回执和单派发断言 |

## 导出、类型及未使用项的具体清单

### R15：12 个测试专用便利入口

| 文件 | 符号 |
| --- | --- |
| `shared/data-sources/registry.ts:40,42,56` | supportedDataSources、clientRedisSource、clientDataSource；对应的 SQL sources Map 与全源注册表重复维护同一组 SQL 描述符，移除包装后可由现有描述符集合派生 SQL ID 集合 |
| `client/sql/completion/engine.ts:605` | buildSuggestions，只有 buildCompletion(input).suggestions |
| `client/sql/completion/source.ts:60,107,243` | ensureCompletionMetadata、completionOptionsFromCache、shouldRefreshEditorCompletions；真实编辑器走 ensureMetadata/createSqlCompletionSource/createEditorCompletionRefresh 等路径 |
| `client/kafka/completion.ts:28` | kafkaHelp=HELP，测试直接验证真实补全/帮助输出即可 |
| `host/data-sources/modules.ts:42` | registeredSourceRuntimes=hostModules.ids |
| `host/dialects/registry.mjs:11` | registeredDialects=registeredDataSources |
| `host/query.mjs:11,12` | MYSQL_TABLE_TYPE_SQL、ORACLE_OBJECT_TYPE_SQL；测试应读真实 dialect 的 writableObjectStatement |

### R38：5 个全仓无引用类型

`shared/maintenance-capability.ts:1 MaintenanceOperation`；`shared/workbench.ts:230 QueryTab`；`host/data-sources/sql-execution.ts:8 SqlAuthorizedStatement`、`:12 SqlPreparedState`；`host/data-sources/modules.ts:39 HostSourceRuntime`。

这里的 QueryTab 是当前源码的导出类型，不是 queryTabs 持久化字段。不能沿用旧历史报告中“QueryTab 仍有引用”的判断，也不能顺便删除实际 queryTabs 数据。

### R13：生产 `.mjs` 的未使用项

- `host/cell-value.mjs:39`：formatFetchedValue 的 dialect 参数。
- `host/connection-worker.mjs:1,47,104`：sourceContext import、只写不读的 ready、解构但未用的 bindResource。
- `host/data-sources/kafka/driver.mjs:72`：closing。
- `host/data-sources/oracle/index.mjs:8`：isTimeout，实际 discardOnTimeout 是另一个函数。
- `host/kafka-worker.mjs:8,28`：kafkaFailureHealth import、只写不读的 health。
- `host/primary-keys.mjs:11`：dialect 参数，实际按元数据形状解析。
- `host/query-policy.mjs:53`：tables、ctes 两个旧集合。

第 12 条是 R14 的 isFatal 无效选项，单独作为根因记录。所有 scripts/test 的 72 条具体位置和诊断文本已完整列入台账，不再只挑几个举例。

## 最小复现结果

| 问题 | 输入与实际结果 | 证据 |
| --- | --- | --- |
| R1 | 一个脚本、三条可信事实 succeeded/unknown/not-run → 投影只剩 ok，摘要“1/1 成功”；当前 Oracle 人工执行第二条失败时，已确认 batch affectedRows=1 未进入客户端步骤 | `receipt-probe.mjs/json` |
| R33 | mockHostModule.explorer.read({request:…}) → TypeError: transport.source is not a function | `design-probes.mjs/json` |
| R34 | SELECT id FROM t 可映射单表；仅追加 MySQL 的 # JOIN t2 注释 → 被判“JOIN 结果来自多张表” | `design-probes.mjs/json` |
| R35 | 同一条 70,013 字符文档：record.documentText=65,536；identity.documentText=70,013；lastRunFromExecutions 匹配失败 | `design-probes.mjs/json` |
| R36 | 沙箱内原请求失败、恢复结束，outcome 已报错，测试仍等 acceptedGate；15 秒测试上限将其取消。沙箱外同例及全套通过 | `transport-debug.log`、`transport-isolated.log`、`transport-unsandboxed.log` |

以上都是本轮运行的受控探针，没有访问真实业务数据库。

## 已核实保留与取舍

1. **82 个导出候选没有全部判死。** Provider namespace 的整个对象被传给运行时、DSH 通过包入口调用 name/inject/apply、构建器调用 defaultThemeCss、框架回调均已逐项排除。台账保留原因。
2. **32 个接口字段候选也没有全部判死。** CSS position 整体 spread、theme[scheme]、目录表按列 key/遍历字段渲染、发给模型的 queries/masked、审批 toolName、原生结果和服务句柄都可能无需本仓点号读取。
3. **主题写接口属于可选复杂度。** setWorkbenchTheme 当前没有产品入口，docs/workbench-theme.md 明确为后续菜单保留。可选择只保留偏好恢复，或保留这个很小的扩展点；不据此删除已保存偏好的兼容读取。
4. **同步连接 fallback 属于兼容取舍。** 正式 connectionBridge 总提供 startConnection；submitConnection 为旧嵌入者保留。当前没有证据证明仓库外不需要它，故列明但不与已确认的旧内部方法混为一谈。
5. **16 个状态拥有者并不等于 16 个坏设计。** 异步当前值 ref、渲染 state、草稿 map、执行票据有不同生命周期；只对 R5/R10/R35 这类能具体指出重复拥有者及漂移的地方要求收敛。
6. **40 个长签名不是全部改对象。** 坐标、日期分量、纯格式化等参数具有完整语义；R6 针对跨多层反复传递目标/调用上下文的部分。
7. **克隆也有保留项。** MySQL/Oracle 错误码和取消规则、不同 Kafka 名称长度、默认 Schema 大小写策略、短标识符解引号、不同场景断言均登记保留。不要为了四行代码增加一层对象或策略类。
8. **保留真正的边界。** 六源适配、Host/Worker 构建注册分层、资源 epoch、原生清理、未知写冻结、Thick 隔离、JDBC bridge、磁盘迁移与公共 HTTP 兼容不能作为冗余直接删。
9. **脚本未登记 npm 不是删除依据。** 手动截图、视觉比较、Kafka 检查和 standalone 验收脚本都有明确诊断用途。88 个脚本/助手逐一登记其调用或手动用途；experiments 的解析可行性探针也与生产授权有不同承诺。

## 实施顺序和完成边界

先修 R1/R34/R35 的模型漂移及词法差异，再补 R33/R36 的验证缺口。随后处理 R2/R3/R4/R11/R14/R15/R17/R18/R38 的旧路径和无消费者接口，接着合并 R5/R12/R20/R30/R31 的局部规则，最后处理样式、夹具和依赖清理。

不承诺靠这些项目“删除几千行”：有些修复需要增加真实回归。目标是每个实际规则和状态有一个拥有者、没有测试替身维持的假功能，且原有权限、草稿及未知结果边界继续成立。

本次只新增/更新报告和审查证据，产品源码、测试、依赖声明及构建脚本均未改；保留所有既有未提交改动。全量台账中的 `unreviewed: 0` 是对列明检查面产生的候选而言，不是“世界上不存在其他 bug”的保证。
