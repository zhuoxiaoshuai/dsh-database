# 当前代码的重复、复杂度与过度设计评估（2026-11-04）

## 结论

**有局部的重复协议、职责混合和不必要的依赖绕行；没有证据支持把整个项目判定为过度设计，也不适合再建一套通用框架来整改。**

当前最值得处理的是四处已经复现的问题：

1. 人工长文档归还 AI 控制权后，权威内容被截断，而返回值和通知仍带全文，且修订号相同。
2. 经验整理把字符串大小写、字符串内部空白和 Oracle 引号标识符的变化判断为“语义未变”。
3. 索引加载维护了另一套缓存结算流程，连接失效后仍能把旧详情写回缓存。
4. SQL 模块经纯展示投影反向依赖连接存储和总注册表，形成运行时环；三个 SQL 模块单独导入均失败。

此外，知识操作多次解释同一请求、Store 同时承担请求协议和数据事务，以及构建依赖目录重写，是明确的维护成本。应先修正确性，再局部收敛拥有者；不按文件数量、层数或“用了几个设计模式”机械评价。

## 完整范围和评估方法

本轮重新检查当前工作区，没有把 11 月 3 日报告中的整改前问题原样计入本次结论。

| 范围 | 代码文件 | 文本行数 |
| --- | ---: | ---: |
| `src/client` | 210 | 17,617 |
| `src/host` | 161 | 14,480 |
| `src/shared` | 58 | 4,069 |
| `src` 根入口及声明 | 6 | 331 |
| `preview` | 3 | 84 |
| `scripts`，包含公共验收助手及 PowerShell | 92 | 9,683 |
| `test`，包含夹具与辅助文件 | 184 | 18,431 |
| `jdbc/src` | 2 | 347 |
| `experiments` | 3 | 54 |
| 根目录命令脚本 | 2 | 6 |
| **合计** | **721** | **65,102** |

行数包含注释、空行、声明和派生样式，不等同于手写业务逻辑行数。依赖、编译输出 `lib`、历史审查产物、截图、JAR 内第三方源码不重复作为项目实现统计。另检查了 package/tsconfig、CI、Maven、发布清单与样式生成配置。

覆盖分两层，避免夸大结论：

- **全量静态评估**：读取全部 721 个文件；713 个 JS/TS 文件解析 AST，遍历全部函数及回调，检查函数/连续语句重复、参数与分支、依赖、可达性、转发函数、空 catch 和源类型分支。全部文件保留哈希和逐文件记录。另对 713 个文件做额外 unused 语义诊断。
- **逐功能域复核**：覆盖连接/凭据/对话、执行与回执、文档/控制权/保存、目录与补全、网格/维护、知识库、六源实现、公共 UI、Host/standalone、JDBC、测试与打包。正文深查集中在这些边界及所有有价值候选，并沿调用方和消费方验证；不是声称每一行都经过人工语义证明。

没有因看见几个大文件就停止，也没有用“扫描未命中”推断其余代码不存在语义重复。[完整文件与模块台账](design-assessment-file-inventory-2026-11-04.md)列出全部文件、覆盖方式与处置，机器记录为 `artifacts/design-review-2026-11-04/inventory.json`。

## D1 · P1：文档的限长政策混入持久化清洗，控制权变更会丢正文

**位置**：`src/shared/execution-document.ts:15,38,42,78`；`src/host/execution-document-service.ts:30-35,45-50`；`src/host/conversation-workbench-store.ts:20`。

人工更新按写入来源不限长；持久化 sanitizer 却根据当前 `controller` 决定是否限长。用户把长文档交还 AI 时，`controlExecutionDocument` 仅改变控制权；`commit` 再调用 `sanitizeConversationWorkbench`，把正文裁成 AI 上限。随后 `commit` 仍返回、广播裁剪前的对象。

**实际生产模块复现**：

| 阶段 | 字符数 | revision |
| --- | ---: | ---: |
| 人工文档 | 70,014 | 2 |
| 归还 AI 的响应/事件 | 70,014 | 3 |
| 随后读取的权威文档 | 65,536 | 3 |

末尾 `SELECT 99;` 已从权威内容中消失。探针使用真实 `ExecutionDocumentService`、真实共享 sanitizer，Port 只隔离外部存储，不访问数据库。该缺陷不依赖真实服务，也不是“预计可能截断”。

**根因与最小整改**：同一正文先由命令规则生成，再由保存清洗隐式改写，两个阶段采用了不同政策。长度政策应在新增/改写正文的入口按写入来源验证；控制权变更和保存不能隐式改变已经接受的正文。提交后的存储、响应、事件必须使用同一个最终文档，同 revision 对应同内容。无需新增文档管理器或另一份正文备份。

**验收**：SQL、Redis、Kafka 分别覆盖人工超出 AI 上限的正文，归还/接管、目标变更、保存和重载均保留全文；AI 新写仍遵守其现有预算；响应、事件与随后读取完全一致。

## D2 · P2：局部正则承担 SQL 等价规则，已破坏“整理只改注释/格式”的约束

**位置**：`src/shared/sql-experience.ts:23,26-38`；消费方 `src/host/sql-template-store.ts:238,600`。

`stripSqlComments` 虽然先借助 `skipRegion` 保留字面量，随后却对完整输出合并空白；`sqlExecutableCore` 又对完整正文转小写。这样仍会改动字符串和引号标识符，而后 `left === right` 提前返回成功。

真实函数对以下每一对均返回 `true`：

- Oracle `SELECT 'A' FROM dual` 与 `SELECT 'a' FROM dual`。
- Oracle `SELECT 'a  b' FROM dual` 与 `SELECT 'a b' FROM dual`。
- Oracle `SELECT "UserName" FROM "Accounts"` 与全大写的引号名称。
- MySQL `WHERE BINARY code = 'ABC'` 与 `WHERE BINARY code = 'abc'`。

继续走真实 Store：把 `SELECT 'A' AS code` 整理成小写字符串的 `annotateSql` 被接受；提案再次改回大写时，risk 标为 `same`。没有执行这些 SQL；已证明的是可执行模板被错误归入“未变”，不是声称数据库已发生写入。

**最小整改**：让已有方言词法区域扫描拥有这项规则：只处理非字面量区域的注释、关键字大小写和格式；字符串/引号标识符保持精确。完整 parser 可用于必要的额外判断，不用再实现一套正则“SQL 语义引擎”。授权、补全、相似检索不必强行使用同一个等价承诺。

**验收**：字面量大小写、连续空格、换行、转义和引号标识符的变化必须识别为可执行变化；确实只加注释/格式仍可通过；覆盖 annotate 和 tidy 的真实入口。

## D3 · P2：索引缓存另写生命周期，取消后恢复了已失效的旧数据

**位置**：`src/client/schema/schema-cache.ts:228-241,413-451`。

五类目录加载已共用 `#loadFailure/#loading`，但 `loadIndexes` 另写 loading、epoch、成功、失败和取消恢复。公共失败结算发现 entry 已被移除会拒绝回写；索引分支仅检查“存在且 epoch 更大”，entry 不存在时反而继续恢复 `existing`。

**实际复现顺序**：真实 `SchemaCache.loadTable` 缓存 `old_column` → `loadIndexes` 等待受控 I/O → `invalidateConnection` 清除缓存并取消请求 → 底层迟到响应 → `loadIndexes` 抛出 AbortError，却又把 `old_column` 写回 `detailSnapshot`。

另以同一 generation 的 `invalidateTable` 复现：索引迟到回执重新塞回含旧列的详情；随后正常 `loadTable` 命中 ready 缓存，未再访问受控目录接口，仍返回 `old_column`，而接口下一次本应返回 `new_column`。因此不只涉及已经退役连接的闲置 Map 项，也会抑制当前表的重新读取。

这已经是“同一流程两套结算产生分歧”的证据。没有证据声称它直接造成跨连接写入或实际数据库结构变化。

**最小整改**：在现有 Cache 内统一一次“是否仍有提交资格”的判断及失败结算，索引读取复用它；保留索引与详情的 payload 合并差异。可以采用很小的模板流程/共享结算函数，不能为了几处加载建通用缓存框架。

**验收**：连接失效、表失效、新 epoch 已完成、取消和迟到结果均不能复活旧条目；原有旧值保留仅发生在拥有者仍有效的取消场景。

## D4 · P2：为读取一个投影字段，SQL 模块绕回整个注册表，导入顺序影响结果

**路径**：

`mysql/module.ts → sql-ai.ts → ai-tools.ts → workbench-editors.ts → saved-connections.ts → modules.ts → 各 SQL module.ts`

**证据位置**：`src/host/workbench-editors.ts:3,36` 为读取 `projectedLastRun` 导入存储模块；该函数在 `src/host/saved-connections.ts:196` 只是读取 `workbench?.sharedQuery?.lastRun`，但存储模块 `:10` 又导入 `hostModules`。

不是把 type-only import 也算作运行时环。本轮去除了类型边后发现这一组真实环，并在全新 Node 进程验证：

| 导入入口 | 结果 |
| --- | --- |
| `host/data-sources/modules.ts` | 正常 |
| MySQL、Oracle、OceanBase Oracle 各自 `module.ts` | 三者均报 `Cannot access 'sqlAi' before initialization` |
| Redis、Kafka、Nacos 各自 `module.ts` | 正常 |

目前主注册入口能工作，所以不能表述为“插件无法启动”。问题是模块无法独立加载，扩展、测试或调整入口可能暴露初始化错误。

**最小整改**：把公共投影读取放到已有的纯投影/共享边界，断开展示逻辑到存储注册的反向依赖；仍保持一个投影规则。无须新增 Facade/Provider/懒加载注册器，也不应靠约定导入顺序修复。

**验收**：六源模块在全新进程分别导入均正常；生产值依赖没有环；公共 `lastRun` 仍由执行记录派生。

## D5 · P2（维护）：知识操作重复解释请求，Store 的职责明显偏宽

**现状**：一次 SQL 模板请求经过 `connectionBridge.templates → connectionApi → ConnectionService.handleTemplate → KnowledgeService.dispatch → sqlKnowledgeProvider.dispatch → SqlTemplateStore.dispatch → 具体数据方法`。

其中 HTTP 传输、身份检查、源选择确有职责；冗余集中在后两处共同解释同一字符串 action、读原始 `Record<string, unknown>`、解析字段和检查目标。

- `src/host/connection-service.ts:520-526` 还允许没有连接目标时直接进入 Store 的 request dispatcher，形成绕过 Provider 的另一条调用路径。
- `src/host/data-sources/sql-knowledge.ts:7-27` 处理前缀、方言与模板归属，再把同一 body 交给 Store 重新分派。
- `src/host/sql-template-store.ts:487-580` 的 dispatcher 有 50 个分支节点；整个文件 902 行，还负责磁盘迁移、SQL/命令条目、版本谱系、整理事务、索引及后台 enrichment。
- 对比命令知识 Provider，`knowledge-dispatch.ts` 已直接调用明确的 Store 数据方法。

这是请求协议没有真正离开存储拥有者，不是简单因为“902 行太长”。目前未复现由这条重复分派直接造成的越权或错误写入。

**建议**：沿现有 Provider/Dispatcher 边界收敛请求解析，普通对象 `action → handler` 即可；Store 接受明确业务参数，继续拥有原子提交、版本与 enrich。兼容的无连接查询可保留为明确只读入口，先迁移消费者再退役旧分派。不要建立 Command 类层次、通用 Repository 或第二套 Knowledge Store。

客户端 `use-sql-knowledge.tsx` 的 596 行同样是阅读热点，但它已经共用 DraftSessions、acceptDraft、执行归属和公共布局；SQL 版本/相似项/选区/多结果的差异真实存在。只能在相邻修改时再提取稳定的读取/保存结算，不能以此为由强行合并 SQL 与命令页面。

## D6 · P3（维护）：构建输出改变目录层级，导致复制、改路径和局部打包叠加

**位置**：`scripts/build.mjs:15-29,87-108`，配合 `package.json` 的发布文件清单和 `scripts/package-closure.mjs`。

源码有 `src/host` 与 `src/shared`，产物却把 Host 文件平铺到 `lib`。因此先复制 `.mjs`，再正则重写 shared 相对路径；某些模块复制后又单独 bundle；`maintenance-capability` 的 TS 词法依赖还要额外替换路径。新增一个跨边界依赖可能需要同时理解这些特殊规则。

这属于“一次交付步骤被目录差异扩成多步”，但当前闭包测试和本轮内存构建正常，不能写成已发生的发布缺陷。Host/Worker 隔离及单实例要求真实存在，简单把所有东西各自 bundle 也可能引入新问题。

**建议**：下次调整构建时，优先让输出保留稳定的源码目录关系，或集中成明确的运行时输出映射，再减少个别字符串补丁；同时保留公开 Worker 入口、原生驱动隔离、Provider 单例和包闭包检查。这是后续维护项，优先级低于 D1—D5。

## D7 · P3（小项）：验收脚本仍有一段完全相同的开页助手

`scripts/execution-boundary-ui-acceptance.mjs:138` 与 `scripts/fact-adoption-ui-acceptance.mjs:71` 的 `page` 函数是相同的 68-token 函数体；附近三句初始化也相同。另有两组短的脚本/测试初始化片段。

可以在下次维护这两份脚本时复用现有浏览器助手。收益有限，不值得专门建立验收框架或合并不同验收场景。全量 AST 克隆候选已保留，SQL 的两个 `unquote` 只是形状相似且处理的引号有差异，未计为应当删除的重复实现。

## 应保留的复杂度和未成立的指控

| 范围 | 评估 |
| --- | --- |
| 六源 Registry/Strategy | MySQL/Oracle/OB 共用 SQL 编排；Redis/Kafka/Nacos 保留不同协议与权限。扩展点对应真实差异，未发现需要把六源合成万能接口的证据。 |
| Host TS 与 Worker `.mjs` 两层注册 | 构建与原生依赖边界真实存在，runtime 声明已单源共享。不要把这两层直接当重复注册系统。D4 另有具体环证据。 |
| 请求、资源 epoch、原生 cleanup、permit、未知回执 | 管理的生命周期不同。停止前端响应不等于原生调用已停；不能为了缩短链路删除它们。 |
| 人工 SQL 与 AI SQL | 输入范围、授权、日志和回执责任不同。共用驱动和已有执行模型；不适合重新合成一种政策。 |
| Oracle Thick、值资源、OB JDBC | 分别处理进程隔离、LOB/复杂值寿命、协议适配；不是无消费者的“未来预留”。 |
| 文档 reducer、latest-save、请求 scope | reducer 持有草稿状态；scheduler 合并未发请求；queue 排序保存与控制操作；scope 限制迟到回执。职责不同，D1 应修政策边界而不是删除这些保护。 |
| 公共按钮、资源工具栏、菜单、对话框、结果布局 | 有真实调用和跨源复用；小文件不是过度设计。多处 WorkbenchTooltips 挂载已有按 workbench 的引用计数，不会简单重复安装全部监听。 |
| 网格草稿 | 组装已归 `gridDraftOperations`、提交已归 `useGridSave`；SQL alias 映射与表页原始字段差异保留合理，不重复列为“两套完整草稿算法”。 |
| 样式 | `style-css.ts` 和 `theme.css` 有生成入口，不能和手写 `style.css` 一起算作三套手写 UI。 |
| 兼容投影和迁移 | 旧磁盘字段、SharedQuery 公共投影仍有消费者。不能按 legacy 名称删除。D4 是放置位置的问题。 |
| 125 个单返回调用候选 | 包含适配器、语义命名、公共 API、默认参数、资源门面及普通计算，不等于 125 个冗余层。未建议批量删除。 |
| 文件可达性与 unused | 非声明 JS/TS 生产文件未发现整文件不可达；额外 unused 诊断为 0。可达不等于每个分支都必要，unused 为 0 也不证明架构简单。 |
| 测试与验收 | 159 个测试入口及夹具不是 159 套产品实现。已迁走的旧注册器没有重新出现；不同错误边界、真实环境与受控场景应分开保留。 |
| 深继承/动态框架 | 没发现自建的深继承树、通用 Proxy/eval 执行框架；已有继承主要是 Error、React、EventEmitter 和 CodeMirror 扩展。 |
| parser experiments | 三个实验模块共 54 行，用于隔离/可行性验证，未作为第二套生产 SQL 授权。保留实验不构成生产流程重复。 |

## 设计模式应怎样使用

| 位置 | 足够的小改法 | 可以提高的健壮性 | 不需要新增的东西 |
| --- | --- | --- | --- |
| D1 文档 | 写入入口验证＋单次提交最终值 | 同 revision 同正文；控制命令不改正文 | DocumentManager、第二份正文 Store |
| D2 等价判断 | 复用词法区域，按方言传少量差异函数 | 字面量精确；规则只有一个拥有者 | 自写 SQL 正则引擎、统一所有 SQL 分析器 |
| D3 缓存 | Cache 内部的小型模板流程/结算函数 | 删除、epoch、取消和成功共用接受条件 | 通用缓存继承框架 |
| D4 依赖 | 纯投影下沉，断开反向依赖 | 模块独立可导入；不依赖初始化次序 | 新 Facade、懒加载服务定位器 |
| D5 知识操作 | 沿现有 Provider 使用普通 handler 表 | 请求解析单源；数据事务明确 | 每种 action 一个 Command 类、第二套知识服务 |

项目已经使用了合适的策略、适配器、注册表、状态归约和组合。当前缺口主要是这些边界没有始终贯彻，不是缺少模式名称。

## 验证与证据

证据目录：`artifacts/design-review-2026-11-04/`。

| 检查 | 本轮结果 |
| --- | --- |
| 全量文件、AST、函数/语句克隆、依赖与运行时环 | 721 文件；713 JS/TS AST 无解析错误；完整记录为 inventory.json/source-map.txt |
| 额外 JS/TS unused 语义诊断 | 713 文件，0 项；unused.json |
| Host/Client 类型检查 | PASS；typecheck.log |
| 全量受控测试，沙箱内 | 1,327/1,340 PASS，13 项失败、0 取消/跳过；tests.log |
| 上述失败所在 5 个文件，沙箱外回环复测 | 42/42 PASS，覆盖全部 13 个失败；loopback-retest.log。初次失败包括 `connect EACCES 127.0.0.1` 及随后回执恢复超时；不算产品缺陷。未把分批复测伪装为一次全量全绿日志。 |
| D1/D2/D3 缺陷探针 | 实际生产函数/服务复现成立；probes.mjs/probes.json。探针通过表示缺陷复现成功。 |
| D4 独立模块导入 | 注册表和非 SQL 源通过；三个 SQL 源独立导入失败；module-probes.json |
| Host、插件客户端、standalone 客户端内存构建 | 均通过、无警告；两个浏览器闭包含 0 个 Host 模块；bundle-check.json。write:false，未覆盖 lib 或生成样式。 |
| 发布产物完整重建、干净重装、完整 UI 矩阵 | 本轮 NOT_RUN；当前已有 lib 相关单测通过不冒充新产物重建。 |
| 真实数据库/Kafka/Redis/Nacos、当前 Desktop | NOT_RUN。本轮没有实际业务执行、安装、发布或提交。 |

本轮只新增本报告、文件台账和审查探针/日志，未修改产品源码、测试套件、依赖或现有报告。整改顺序为 **D1 → D2/D3/D4 → D5 → 随构建维护处理 D6/D7**。不以删行总数为目标，完成标准是相同规则和结算资格有唯一拥有者，并继续满足原有权限、归属和未知结果约束。
