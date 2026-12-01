# 代码冗余与过度设计复核（2026-11-03，当前工作区）

> 本页是首轮重点复核，保留 R1—R10 的详细证据。合并结论与新增链路证据见 [根因总结](code-simplicity-root-causes-2026-11-03.md)；完整候选处置见 [全量清单](code-simplicity-full-inventory-2026-11-03.md) 与其台账。

## 结论与范围

当前值得处理的主要是**旧执行模型残留、测试维持的兼容代码，以及同一份状态/规则的重复维护**。没有证据支持大规模删除源码文件、把六源驱动合成一个通用驱动，或重新搭建一套管理框架。

本次全量静态扫描覆盖 `src`、`preview`、`scripts`、`test`，并检查 JDBC 源码与构建入口；人工复核集中在扫描候选及连接、执行回执、网格维护、数据源注册、知识库、公共 UI、打包和测试边界。不是声称逐行证明所有业务路径都无问题。

| 目录 | 源文件数 | 文本行数 | 说明 |
| --- | ---: | ---: | --- |
| `src` | 427 | 36,344 | `.ts/.tsx/.mjs/.css` 等，包含声明及派生样式 |
| `preview` | 2 | 57 | standalone 页面入口 |
| `scripts` | 87 | 9,558 | 构建、打包、受控及真实环境验收 |
| `test` | 176 | 18,053 | 包含夹具和辅助文件，不等于测试用例数 |
| `jdbc/src` | 2 | 347 | Java bridge 及夹具 |

扫描从插件、客户端、standalone、四个 Worker 入口追踪静态 import/export、字符串动态 import 与 `new URL` 依赖，包含类型依赖。423 个非声明 JS/TS 源文件中没有发现整文件不可达项。**这不能证明文件中的每个分支、导出或参数都有人使用。** 未发现 13 个直接生产依赖中存在完全没有 import 的依赖。

保留所有原有未提交改动。本次只新增审查报告和 `artifacts/code-simplicity-review-2026-11-03/` 证据，没有修改产品源码、测试、依赖和构建产物，也没有提交、安装或发布。

以下优先级中，R1 是已复现的功能缺陷；P2 项是维护成本与精简优先级，不表示都存在生产故障；P3 为局部低收益项。

## R1 · P1：整脚本执行仍套用请求步骤模型，丢掉后续回执

**证据**：

- `src/client/sql-workspace-tab.tsx:170`、`src/client/sql/use-sql-knowledge.tsx:355`：运行全文时都调用 `createSqlBatch([text])`，一个完整脚本对应一个请求步骤。
- `src/shared/sql-receipts.ts:18`：`sqlBatchReceiptSteps()` 遍历 `selected`，通过下标寻找事实。因此一个请求步骤只会保留第一条事实，即使原回执有多条。
- `src/shared/sql-batch.ts:149`：成功且无 `result.steps` 的多结果可以展开；异常和带逐句事实的回执仍走上述单步投影。
- `src/client/sql/use-sql-knowledge.tsx:336`：另外维护 `executionSnapshot.status`；`src/client/workspace/knowledge/execution-snapshot.tsx:3` 不展示这个状态。摘要和快照因此可能不一致。

**两类最小复现已执行**：

1. 模拟一个脚本、一次派发，提供 `succeeded / unknown / not-run` 三条可信事实并调用实际投影函数；投影后只剩 `ok` 一条，摘要为 `1/1 成功 · 影响 1 行 · 1ms`，`summarizeBatchOutcome()` 返回 `failed: false`。
2. 调用当前 `executeSql({lane:'manual'})`，用受控 Oracle 驱动完成第一条 UPDATE、在第二条中断。真实生产执行代码返回的异常含已确认 `batch[0].affectedRows=1`（`src/host/query.mjs:332`），但客户端投影只留下 unknown，已确认的影响行数没有进入步骤结果。这里不依赖手工伪造 `steps`，复现了当前人工执行路径的另一种事实丢失。

二者都未访问真实数据库，证据见 `artifacts/code-simplicity-review-2026-11-03/receipt-probe.json`。

**根因**：请求、数据库语句事实、结果集都借用了 `SqlStep[]`，并依赖不同场景补回状态。旧模型没有随原生整脚本执行完成收敛。这是已有修复报告中列出的开放项，本次在当前代码重新复现。

**建议**：保留一次原生派发；回执中的事实负责产生完整结果步骤，请求身份和总体状态单独持有。优先复用 `sqlReceiptSteps()`，不要通过重新切分并执行脚本来补界面。只有部分预览时也应保留所有事实，未知状态必须参与摘要和显式展示。工作台中仍可达的 `retryOne/continueFrom` 需要一起核对，不能凭“现在只有一个请求”直接删除。

**验证要求**：工作台与知识库分别覆盖三条部分回执、被截断的预览、异常回执、停止后迟到回执；断言完整事实、总体 unknown、单次派发和没有自动重放。

## R2 · P2：旧人工 DML 分支只被直接单测调用维持

**证据**：`src/host/query.mjs:207` 的 `executeDml()` 仍接受 `lane=manual`，用于绕过环境写入限制；同文件 `:250` 已在 `executeSql()` 入口把人工请求全部交给 `executeManualSql()`，`:290` 调用 `executeDml()` 时又明确传 `lane: 'query'`。仓库内没有其他生产调用方。

`test/sql-execution.test.mjs:44` 继续直接调用旧 manual 分支。该测试名表示“人工写允许在各环境运行”，但只断言最终 reject，没有检查派发、准备行为或准确失败阶段；即使该分支误在权限检查处拒绝，测试仍可能通过。`test/query-pool.test.mjs:206` 的“复用授权结果”场景也传了 manual，实际会绕过这个授权路径。

**建议**：先把测试迁到真实入口 `executeSql({ lane: 'manual' })` 或 Host→Worker，使用受控驱动断言原生派发与权限行为。随后移除 `executeDml()` 的 manual 兼容分支，保留 AI 写入校验。已有源码注释明确记录了保留意图，所以这应作为一次有依据的退役，而不是把注释误认为死代码扫描豁免。未发现文档化的公开导出承诺要求保留此内部调用方式。

## R3 · P2：Explorer 为测试保留旧 transport 适配协议

**证据**：`src/host/explorer-provider.ts:9` 的 `LegacyExplorerTransport` 与 `:14` 的 `explorerTransport()` 支持 `catalog/redis/source` 三种旧入口；`src/host/explorer-service.ts:7`、`:16` 继续接受新旧联合类型并逐次适配。

当前生产调用来自 `src/host/connection-service.ts:568`，始终提供新 `request()` 接口。旧形状的明确调用方是 `test/explorer-service.test.mjs:18`、`:42` 的夹具。它不是包声明的公开 API，也不是旧磁盘数据迁移入口。

**建议**：测试夹具直接实现 `request(action,input,signal)`，服务只接受 `ExplorerTransport`，删除约 14 行适配逻辑及旧接口声明。保留 SQL、Redis、Kafka 各自的对象引用与返回值转换。

## R4 · P2：两个已退役注册表移到了测试目录，测试仍在验证它们自身

**证据**：`test/helpers/source-registries.ts:3`、`:23` 完整实现了两套注册表校验与查找，总计 40 行。它们只被 `explorer-service.test.mjs`、`knowledge-service.test.mjs`、`source-module-contract.test.mjs` 导入。

而 `src/host/explorer-service.ts:12`、`src/host/knowledge-service.ts:10` 实际从 `hostModules` 取能力。上述 helper 的缺失、重复、未知 ID 测试不经过这些生产服务或生产注册器。把实现从 `src` 搬到 `test/helpers` 降低了生产体积，但没有消除其维护负担，也没有给当前路径增加保护。

**建议**：删除两套 test-only 注册表及只测试它们的断言，保留对象行为与知识连接隔离测试。确实需要覆盖注册契约时，调用已有 `createHostModuleRegistry()`。第七源端到端验证继续使用现有 `scripts/source-module-ui-acceptance.mjs`，不再造一套测试专用分发体系。

`test/helpers/runtime-providers.mjs` 主要转出实际生产注册器，与这里的完整替身实现不同，不应一并认定为无效。

## R5 · P2：对象页和 SQL 结果页重复维护网格草稿算法

**证据**：

- `src/client/object-workspace.tsx:247`、`:253`、`:268`：提交单元格、组装 insert/update、空新增校验、写入成功后清理草稿。
- `src/client/sql-workspace-tab.tsx:246`、`:270`、`:286`：同一套过程；其中 `:295` 的 committed 回调与对象页 `:274` 函数体相同。
- 已有 `src/client/sql/use-grid-save.ts:5` 统一了确认、并发提交及未知写状态，但没有统一上述纯草稿处理。

**建议**：先合并“草稿→DmlOp”和“已确认操作→移除草稿”两个小算法；SQL 页保留 alias→source-column 映射，对象页保留原始列映射。不要把查询加载、目录刷新、维护授权和所有 UI 状态一起塞进一个通用大 Hook。连接/结果归属检查和未知写冻结仍由各页面执行。

## R6 · P2：执行调用携带 11 个位置参数，跨三层重复声明和传递

**证据**：`src/host/ai-service-ports.ts:16`、`src/host/connection-service.ts:1060`、`src/host/text-operation-runner.ts:28` 重复同一长签名。`src/host/connection-api.ts:125` 及 `connection-service.ts:1081` 为传 context 需要连续填多个 `undefined`。`src/host/nacos-service.ts:18` 同样有 10 个位置参数。

**影响**：调用必须记住 generation、callId、queryRevision、rootCallId 和 context 的顺序，类型声明变化需要同步多份。这里不需要再加执行层，现有层之间的数据传递本身就可以简化。

**建议**：先在 Host 内部用一个具体的执行请求对象传递目标、文本、signal、调用信息和选项，复用同一类型；保留现有 `TextOperationRunner` 与 `runOperation` 分工。`sourceKind/entry/recordPolicy` 等可信选项仍只由 Host 构造，不因改成对象而开放给 HTTP 请求体。不要顺手把所有服务统一成一个庞大的可选字段袋。

## R7 · P2：Worker 错误协议存在未消费的结构化副本

**证据**：`src/host/source-runtime.mjs:117`、`:126` 生成 `failure`；`:163` 生成其中的 `scope/recoverable/nativeCode`。`src/shared/worker-protocol.ts:7` 声明该字段，但 `workerReplyHeaderValid()` 未校验它。

当前生产 Host 处理逻辑读取的是平铺的 `connectionCategory/category/effect/phase`（`src/host/connection-service.ts:964`、`:1150`、`:1282`）；全仓生产代码没有读取 `reply.failure`。部分错误还会在 Worker handler 和公共 runtime 中重复分类。

**建议**：明确一个实际使用的错误契约。若当前平铺字段足够，删除未消费的副本和相关声明；若要迁到结构化契约，则先补校验和消费方，再退役平铺副本。不要同时长期维护两套声称控制恢复策略的数据。`resources/resourceEpoch/cleanup` 已有消费方，必须保留。

## R8 · P3：重复实现门禁维护了一段手写 JS/TS 扫描器，却漏掉当前主要函数写法

**证据**：`test/structure-gates.test.mjs:106` 只匹配 `function NAME(...)`；`:113` 至 `:191` 自行处理字符串、模板插值、正则、括号和返回类型，之后再收集重复。箭头函数和对象方法不在函数头匹配范围内。

当前 `maintenance-capability.mjs:9` 与 `shared/maintenance-capability.ts:29` 的箭头函数体重复，R5 的 committed 回调也重复，但本次 `no duplicated implementations across source files` 仍通过。测试名表达的范围大于实际能力。

**建议**：保留重要的依赖边界与公开导出门禁；对克隆检测降低“全语法保证”的承诺。若继续强制检测，使用能覆盖实际源码语法的 AST 工具，不继续扩写这段小型语言扫描器；也不应为了禁止五行局部重复强行创建新的抽象层。

## R9 · P3：不可维护能力的默认对象工厂重复

**证据**：`src/host/maintenance-capability.mjs:9` 的 `unavailable` 与 `src/shared/maintenance-capability.ts:29` 的 `unavailableMaintenanceCapability` 返回相同字段和默认值。

**建议**：低成本单源化，沿用现有 `.mjs` 运行时实现和 `.ts` 类型入口模式即可。共享默认对象必须每次创建新数组，不能改成可变单例。本项收益仅数行，不值得单独安排大型重构。

## R10 · P3：通用命令外壳总是初始化被自定义查询页替代的执行状态

**证据**：`src/client/workspace/source/source-workspace.tsx:107` 起同时持有公共导航、AI 文档、知识库，以及默认手工查询的 pending/sequence/result/error/run/stop；`:185` 遇到 `ManualQuery` 则整段默认查询 UI 不渲染。Kafka 在 `src/client/data-sources/kafka.tsx:73` 固定提供 `KafkaQueryWorkspace`，该组件又自行维护完整手工执行状态。

**建议**：如果调整这个文件，把默认手工查询实现移成一个叶子组件，只有走默认路径时才挂载它；公共外壳继续持有导航和共享草稿。Redis 仍实际使用默认路径，因此不能全局删除默认逻辑。此项主要降低职责混合，预计收益有限，优先级低于 R1—R7。

## 需要克制的地方

1. **六源模块与两侧注册层应保留**。Host TS 服务和 Worker `.mjs` 的构建边界真实存在，`runtime.mjs` 已共用。注册器重复几行 Set/Map 校验不值得升级为一个通用插件框架；也不应让 Host 注册器导入原生驱动。
2. **资源生命周期不是无效复杂度**。请求级取消、资源 epoch、清理回执、配额延迟释放、Oracle Thick 进程隔离和 OB JDBC bridge 各自处理不同边界。不能把 Worker 停止响应等同于数据库操作已取消，不能删除未知结果状态或自动重试写入。
3. **旧磁盘数据迁移与公共兼容投影仍有用途**。`SharedQuery`、`legacySharedQueryDocument`、保存连接旧字段迁移和历史记录兼容不能仅因名称含 legacy 就删除。它们与 R3 的测试专用旧 transport 不同。
4. **公共 UI 小组件不因文件短就过度设计**。按钮、菜单、浮层、资源列表及主题覆盖真实多源复用；`style-css.ts` 是构建派生物，不是第二份手工业务实现。历史已清理的类和包装文件不重复列为未完成项。
5. **standalone 不是开发垃圾**。`preview/index.tsx` 是实际网页入口；index/serve 的 ESM splitting 已存在。单包交付和第三方许可资源保留，不沿用旧报告中的拆包/删除源码包建议。
6. **测试文件名不是重复证据**。不能根据 `repair/isolation/contract` 命名就批量删除；应比较所覆盖的边界。本报告只对有明确替身实现或无生产入口的项目给出处置。

## 其他候选与结构热点

- `ConnectionService` 当前 1,342 行、`SqlTemplateStore` 902 行，是集中度高的热点，但行数不能直接证明过度设计。前者同时持有保存连接、旧数据迁移、对话布局、资源调度及执行入口；后者同时处理持久化、版本谱系、整理和请求分发。先做 R2/R3/R6/R7；后续如继续调整，只按实际职责移动纯逻辑，不引入更多 Manager/Repository/Facade。
- `package.json:170` 的 `@deepseek-ai/dsh-client-store`、`:175` 的 `@deepseek-ai/dsh-client-ui-slots` 全仓仅在依赖声明及 lock 中出现，lock 中其他包也未声明依赖它们，是可验证移除的候选。当前没有改 lock 或做干净重装，所以未列为已确认可删。
- `dsh-agent/dsh-llm/dsh-scope/dsh-util-values` 虽没有本仓直接 import，但与 SDK 的 peer/dependency 关系有关，不能凭文本搜索结果直接删除。
- OB 声明不支持结构维护却仍需提供数个抛错方法，源于 Provider 契约要求所有 SQL 源提供完整 maintenance 形状。可在新增更多裁剪能力的数据源时再考虑按 capability 校验方法，当前几行桩实现不足以证明应重建接口体系。

## 建议实施顺序

1. **先修事实投影**：R1，确保整脚本部分回执展示与总体状态一致。
2. **退役旧路径及无效测试实现**：R2、R3、R4；迁移行为断言后再删兼容代码。
3. **局部合并**：R5、R6、R7，分别收敛草稿算法、请求参数和错误契约，不改变权限与未知结果边界。
4. **随功能维护处理**：R8、R9、R10；不要为了很少的行数展开框架式改造。

本次不承诺一个“可删总代码行数”：R1 需要修复数据模型，安全回归可能增加少量代码；复用能减少维护点，不保证每项都减少行数。完成标准应是生产路径更少、同一规则只有一个实际拥有者，且原有状态不变量继续成立。

## 本次验证与证据

- `npm run typecheck`：通过，Host/Client 启用的未使用局部变量/参数检查通过。
- 8 个定向测试文件：**49/49 通过**，0 fail/cancelled/skipped，约 12.2 秒。包含结构门禁、架构一致性、来源契约、来源注册一致性、Explorer、知识服务、SQL batch 和回执。日志 `artifacts/code-simplicity-review-2026-11-03/focused-tests.log`。
- 整脚本部分回执投影及当前 Oracle 人工执行路径的受控驱动复现：通过复现断言，分别输出错误的成功摘要和丢失已确认影响行数的步骤；这是缺陷证据，不是功能验收通过。
- 静态扫描代码与输出：`artifacts/code-simplicity-review-2026-11-03/analyze.cjs`、`static-analysis.json`。克隆候选和复杂函数指标只用于定位，再人工确认；不能据扫描结果直接批量删除。扫描器临时复用本机已安装的 TS AST 实现，没有新增项目依赖。
- **本次未重跑**全量单测、构建、包闭包和 UI 矩阵，也未执行真实数据库、安装版 DSH 或实际网络故障验收。既有报告中的通过记录不冒充本次验证。
