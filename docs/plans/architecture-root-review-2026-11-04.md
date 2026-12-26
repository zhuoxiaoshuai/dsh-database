# 2026-11-04 全项目架构根因评估

本报告接续前一轮设计评估，按“全量表层盘点 → 候选归类 → 三个 agent 分组深查＋主 agent UI 复核 → 跨组归纳”的流程形成。前轮报告中的局部判断以本报告的收窄和处置为准。本次只评估，没有修复产品代码。

## 结论

项目存在局部过度抽象、重复协议和不必要的依赖扩大，而且已有可复现的功能后果。但不能把整个项目定性为“框架太多，全部推倒合并”。更深的共同问题是：**若干抽象共享了字段、接口和辅助函数，却没有把状态提交、异步接纳、执行阶段和模块生命周期的完整规则收在正确的拥有者内。** 因而层数增加后，调用者仍要了解下一层的内部细节，部分规则继续由多个入口分别维护。

相反，多数据源协议、人工/AI 权限、未知结果不重放、取消后原生工作收尾、物理连接配额和草稿保留，大多有实际业务依据。删除这些层会降低可靠性。整改应让既有边界负责完整规则，减少回流和隐式约定，而不是再增加 Manager、事件总线或万能执行框架。

## 覆盖与方法

1. **全量表层**：重新读取 721 个代码文件、65,102 行；与前轮全部 SHA-256 指纹一致。范围含 435 个 src 文件、3 个 preview、92 个 scripts、184 个 test、2 个 Java、3 个 experiments 和 2 个根命令脚本。前轮 713 个 JS/TS 文件已解析 AST，保留导入/消费者、函数和重复候选；另外检查依赖、配置、构建及发布闭包。
2. **先建立候选池**：按状态权威、生命周期、功能重复、依赖、扩展协议和交付整理 40 项。候选不等于缺陷，也不声称找尽所有可能问题。
3. **分组深查**：A 组 9 项，检查提交/回执/知识协议；B 组 11 项，检查缓存/文本执行/Worker/原生资源；C 组 13 项，检查依赖/扩展/构建；主 agent 7 项，检查 UI、行身份和保留工作区。40 项均有明确处置，不因一个问题成立而停止其余候选。
4. **停止条件与交叉复核**：每项沿入口、拥有者、提交/清理点和消费方确认因果链；有反例的保留证据，无反例的区分维护事实与猜测，有真实需求的否决机械合并。主 agent 复核高影响源码及各组证据，再合并共同根因。深查不扩展为无限沿一条链追踪。

这里的“全面”是全量文件清单、静态依赖覆盖、全功能域筛查及全部候选处置，**不是人工逐行证明 721 个文件或穷举所有运行路径**。未检查 node_modules/JAR 第三方内部实现；lib、生成缓存和历史报告不作为第二份手写产品实现。真实服务、安装版 Desktop、干净安装和发布验收本次未运行。

表层及各组原始报告：

- [40 项初始候选](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/surface-candidates.md)、[721 文件表层数据](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/surface.json)、[src 逐文件摘要](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/surface-by-file.txt)、[721 文件台账](G:/ai/DSH/dsh-database/docs/plans/design-assessment-file-inventory-2026-11-04.md)。
- [A 组提交与回执](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/agent-a.md)、[B 组生命周期与执行](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/agent-b.md)、[C 组依赖与交付](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/agent-c.md)、[主 agent UI 复核](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/root-ui.md)。

## 七组根因

以下七组用于归因，不等于七个缺陷或七个可一次提交完成的重构。组内不同机制仍需分别修复。

### G1：状态提交没有同时拥有作用域、最终值和通知（S01—S03）

**最严重的问题是正文完整性，P1。** 人工接受的长正文，在归还 AI 控制或仅用 system 更新 context 时会被裁剪。写入来源与当前控制者原本是不同事实，却被不同 sanitizer 用来决定同一个正文上限。提交保存 sanitizer 后的值，响应和事件却使用之前的值，因此同一个 revision 可以对应两个正文。

真实函数探针：70,014 字符正文被裁为 65,536；context-only 更新后 controller 仍为 user，但尾部已丢失。前轮提交探针还证明存储与响应/事件长度不同、revision 相同。入口在 [execution-document-service.ts](G:/ai/DSH/dsh-database/src/host/execution-document-service.ts:30)，上下文调用在 [connection-service.ts](G:/ai/DSH/dsh-database/src/host/connection-service.ts:464)。

**同一根因的另两个表现是跨作用域保存与漏通知，P2。** saveWorkbench 先提交全局 visibleSchemas，再写对话 workbench；第二次受控写盘失败时，调用报错而全局变更已经持久化。全局提交又不自行推进快照 revision，调用者要额外 bump；该入口漏了，探针 revision 前后均为 4，其他会话却已能读取新过滤值。正常客户端轮询会按同 revision 跳过。见 [saveWorkbench](G:/ai/DSH/dsh-database/src/host/connection-service.ts:388)、[commitConnections](G:/ai/DSH/dsh-database/src/host/connection-service.ts:610)、[轮询消费方](G:/ai/DSH/dsh-database/src/client/workspace/shell/database-workspace.tsx:174)。

最小架构调整：正文写入命令验证新正文，control/context 命令保留已接受正文；一次提交只生成一个最终文档，返回和通知都从它派生。全局显示设置与对话草稿分开提交，共享提交自行负责版本通知。确需跨两份状态的操作才定义部分成功/补偿，不引入事务平台。磁盘隐私投影另有职责，Redis 凭据不落盘规则必须保留。

### G2：执行确定性、回执收齐和展示完整性混为一体（S04—S06）

这里有三条独立轴：操作是否已知成功/失败/未知，Host 是否还在收集事实，展示载荷是否完整。当前部分代码用一个终态、controller Map 和 Result.truncated 相互代替。

- **已知成功变成未知，P2**：实际 ExecutionStore 保存成功 SELECT 的 150 行结果时只保留 100 行预览；末帧丢失后，实际客户端恢复因为 truncated 返回 unknown。操作只派发一次，执行事实没有丢，缺的是展示行。见 [恢复判断](G:/ai/DSH/dsh-database/src/client/knowledge-sql-request.ts:63)、[预览裁剪](G:/ai/DSH/dsh-database/src/shared/execution.ts:258)。
- **恢复过早结束，P2**：receiptPending 由取消 controller 是否存在推导，但进入业务 unknown 终态就删除 controller；原 runOperation 尚未结束。实际客户端已以 unknown/0 steps 结束恢复，稍后 Store 才收到 2 条 steps。unknown 保持 unknown、派发仍为一次，但消费方错过后续事实。见 [receiptPending](G:/ai/DSH/dsh-database/src/host/execution-store.ts:173)、[提前移除](G:/ai/DSH/dsh-database/src/host/execution-store.ts:240)、[真正收尾](G:/ai/DSH/dsh-database/src/host/operation-runtime.ts:171)。
- **保留政策夹在 serializer 内，P3 维护项**：序列化还删除内存预览、结果和记录，使“准备写盘”同时成为内存驱逐入口。这增加恢复合同的理解成本；没有额外复现一项独立数据破坏，不能把预算本身算过度设计。见 [序列化](G:/ai/DSH/dsh-database/src/host/execution-store.ts:522)。

最小架构调整：在既有 Store 内分开紧凑执行事实、回执收齐标记和有界展示预览；成功＋预览缺失不能降为未知。业务 unknown 可以继续 pending，直到 Host 生命周期真正结算；不自动重放，也不以迟到成功覆盖 unknown。预算驱逐成为显式策略结算，serializer 做投影。Host 回执收齐仍不等于 Worker 原生 cleanup，二者不能再合成一个标志。

### G3：异步复用停留在工具函数，完整接纳协议仍由各分支手写（S09/S10、S13/S14）

公共缓存共享 loading/failure 等片段，却没有统一“哪个请求仍有权提交、失效后能否恢复旧值、每个等待者如何取消”。UI 请求另用 requested/restored 等标志自行解释这些规则。

**缓存反例，P2**：索引请求迟到可复活已失效条目，同 generation 表失效后可把旧 columns 与 indexes 拼成 ready，后续读取不再访问新 columns；公共 peer 路径中，第二个等待者 abort 后不能及时退出，底层成功后仍收到成功。见 [waitPeer](G:/ai/DSH/dsh-database/src/client/schema/schema-cache.ts:217)、[loadIndexes](G:/ai/DSH/dsh-database/src/client/schema/schema-cache.ts:413)。

**UI 反例，P2**：Kafka 在请求开始时写 requested key；同代次停用再启用后，旧请求已取消，新请求仍被挡。bridge 替换的隔离边界还可留下 busy。Nacos 恢复标志未绑定后续目标；真实保留组件在 21 个 pane 触发 20 个挂载上限回收，返回旧 pane 再改 namespace，新目标请求为 0，仍显示“结果已释放，请点击刷新”。这是实际 React/Hook＋受控远端 I/O 复现；生产 bridge 通常稳定，不能推广为每次输入都会卡住。见 [Kafka Hook](G:/ai/DSH/dsh-database/src/client/kafka/inspection-panels.tsx:14)、[Nacos Hook](G:/ai/DSH/dsh-database/src/client/nacos/workspace.tsx:33)。

最小架构调整：缓存内部共享一次加载的完整结算规则，以当前 key/token 所有权决定提交；删除/替换后失去资格。共享工作与每个等待者的取消分开。UI 沿现有 requestScope 绑定目标、取消和终态，尝试不能代表成功，恢复不能跨 identity 复用。这里只共用原则，**不把 UI 请求、Host 缓存和 native 资源池做成一个生命周期框架**。分层缓存及保留工作区本身应保留。

### G4：纯规则和展示投影反向依赖运行时装配（S25/S26）

这类复杂度没有业务收益，且有实际边界失败，P2：

1. Host query-policy 为取 policy/quote 导入完整 SQL Provider Registry，继而带入 driver/catalog/maintenance/resource。全新 Node 进程只导入该策略文件，就安装 Oracle 的 10 秒 sweep。单入口内存构建包含 59 个源码模块，其中 driver/catalog/maintenance/resources/bridge 等原生作用域模块贡献 101,061 字节；这不是整个 bundle 大小，仅说明静态耦合，不能当性能损失测量，更不代表已初始化原生驱动或连接数据库。见 [策略依赖](G:/ai/DSH/dsh-database/src/host/query-policy.mjs:1)、[Registry](G:/ai/DSH/dsh-database/src/host/data-sources/sql-registry.mjs:1)、[资源顶层实例](G:/ai/DSH/dsh-database/src/host/data-sources/oracle/resources.mjs:170)。
2. 编辑器视图只需 lastRun 字段，却经 saved-connections 回到总 Host 注册表，形成 module → sqlAi → ai-tools → workbench-editors → saved-connections → module 的环。总入口当前正常，但 MySQL/Oracle/OB Oracle 三个叶模块独立导入均触发 sqlAi 初始化前访问错误。见 [投影入口](G:/ai/DSH/dsh-database/src/host/workbench-editors.ts:3)。

最小架构调整：纯 SQL 规则直接依赖纯 policy/方言函数表，完整 Provider 留在 Worker 装配；lastRun 投影移到纯投影边界；资源构造/关闭归 Worker 生命周期。不以 lazy import、规定导入顺序或新服务定位器掩盖依赖方向。

### G5：通用接口未表达真实阶段，调用者仍解释下一层语义（S18/S19、S20、S27；S16/S29 为邻近债务）

这是**已确认的架构维护负担，尚未证明越权、双执行或双记录**。几个机制相关，但不应硬并成一个万能接口：

- PreparedTextOperation 同时表示未授权输入和可派发计划。authorize 原地改变 action、queue、lane 等；类型仍是原来的宽对象。通用 Runner 又判断 SQL、knowledge 和 Kafka；owned/external 在当前生产消费者中没有独立区别。见 [契约](G:/ai/DSH/dsh-database/src/host/data-sources/module-types.ts:39)、[SQL 授权修改](G:/ai/DSH/dsh-database/src/host/data-sources/sql-execution.ts:36)、[Runner](G:/ai/DSH/dsh-database/src/host/text-operation-runner.ts:48)。
- AI 工具 gate 从名称前缀和中央豁免名单推断 local/remote/family；工具改名或新增本地工具可能额外修改中央解释。当前工具命名一致，未复现权限绕过。见 [名称推断](G:/ai/DSH/dsh-database/src/host/ai-tool-registration.ts:7)。
- SQL Knowledge Provider 和 Store 两次解释原始 action/body，协议解码进入同时负责谱系、索引和提交的 Store。见 [Provider](G:/ai/DSH/dsh-database/src/host/data-sources/sql-knowledge.ts:7)、[Store](G:/ai/DSH/dsh-database/src/host/sql-template-store.ts:487)。Store 在 await 后、事务内重查归属/版本是必要检查，不能当重复删除。

最小架构调整：授权返回明确的派发计划；删掉没有行为差异的记录策略承诺；源特有投影留在已有 adapter，公共层仅协调身份、授权后的计划、一次 dispatch 和生命周期。AI gate 消费可信注册元数据，不能信任 AI 参数。Provider 解码一次，再调用 Store 明确业务方法，保留事务校验。公共 Bridge/连接输入在相邻修改时使用窄 Port/来源联合类型，不新建 Bridge v2。

ConnectionService 很长、Runtime 只是公开 Map 容器，是组织边界提示，不能单凭行数证明第二个状态权威。若移动职责，应把具体行为和私有状态一起移动，不能先加 Coordinator 再回调访问中心的全部状态。

### G6：领域身份和等价关系采用有损简化（S07/S11）

**两处均有反例，P2，但应分别定义规则。**

- SQL 整理先识别字面量，随后又对整个字符串合并空白、转小写。Oracle 的 'A'/'a'、'a  b'/'a b'、引号标识符大小写，以及 MySQL BINARY 字符串变化都能被当成 same；实际 annotate 接受了值变化，tidy 提案也误判为 same，未运行 tidy 提交。这是知识整理的语义保护失效，本次没有真实数据库写入。见 [sql-experience.ts](G:/ai/DSH/dsh-database/src/shared/sql-experience.ts:23)。
- 复合主键用 NUL 拼接，且渲染层独立重复这个短算法。['a\0b','c'] 与 ['a','b\0c'] 得到同 key；编辑第二行，实际草稿函数 findIndex 选中第一行，UPDATE original 指向第一行。触发条件是复合键值含分隔符；探针仅构造草稿，没有提交数据库。见 [身份规则](G:/ai/DSH/dsh-database/src/client/editable-grid-state.ts:33)、[重复实现](G:/ai/DSH/dsh-database/src/client/data-grid.tsx:77)。

最小架构调整：SQL 等价比较在词法边界内保留值/引号标识符，只放宽约定允许的格式差异；行 key 使用无损元组编码，渲染、编辑、复制共享同一规则。不做万能 normalize。现有 SQL 词法、网格草稿和保存 Hook 已有共用基础，应继续利用；短语义重复不能只靠大段 AST 克隆阈值寻找。

### G7：输出拓扑制造补丁链，门禁又依赖这些补丁的写法（S33/S34）

**P3 维护问题，并有依赖门禁检查缺口。** 源码 Host 目录在产物中被平铺，构建随后复制、重写 shared 相对路径、逐项 bundle、再替换个别路径。包闭包测试通过正则解析构建脚本特定格式的数组/循环，导致构建实现语法成为测试协议。新增一个纯 shared 依赖，也可能需要同时理解多个输出特例。见 [构建](G:/ai/DSH/dsh-database/scripts/build.mjs:13)、[闭包测试](G:/ai/DSH/dsh-database/test/package-runtime-closure.test.mjs:10)。

Host 的 from/require 字符串门禁未覆盖 dynamic-import；G4 的规则入口产物含 mysql2/oracledb 外部动态导入，实际正则未检出。当前内存构建和已有闭包测试通过，不能进一步宣称发布包缺文件或 Host 已连接原生驱动。

最小架构调整：保留稳定的相对输出关系，或集中一份明确输出映射，减少逐文件替换；门禁检查 metafile import kind 和真实产物。不把每个模块分别打包，避免破坏 Worker 单例、原生隔离和公开资源路径；无需新打包平台。

## 哪些复杂度应保留

| 被怀疑的“多套” | 结论与理由 |
| --- | --- |
| SQL 补全、授权、模板和格式化 | 半句容错、授权证据、相似检索和编辑体验承诺不同；已有公共词法。修精确等价规则即可，不强制一个 parser。 |
| Client/Host/Provider 注册表 | 浏览器 UI、纯描述、服务装配和原生能力边界不同，不是四套同一业务系统。 |
| Host/Worker/native 配额与清理 | 分别计量 admission、仍未结束的 native work、物理槽。调用者取消后不能提前释放全部容量。 |
| SQL/Redis/Kafka/Nacos Worker 与确认协议 | 原生单位、取消能力、CAS/事务/部分发布语义不同；共同 exchange/runtime 已复用。 |
| Oracle Thick、值资源和 OB JDBC 控制线程 | 进程隔离、LOB 租约、跨 Worker 预算、取消不堵塞各有用途，不能仅为少类而合并。 |
| 草稿/执行拥有关系、保留 pane、memo/live callback | 草稿不能丢、在途不能串目标、结果有预算、回调保持新 props；本轮缺陷在局部资格协议。 |
| 插件/standalone/preview | 共用实际服务，但认证、持久目录和进程寿命不同，不是第二套工作台。 |
| 多处权限/目标/版本检查 | 跨信任边界和 await 后事务检查必须独立成立；不能为了单一清单而打通全部白名单。 |

S15 的 JSON 大小估算、S32 的重复样式赋值、S35 的短脚本助手可择机简化；本轮没有新的性能测量，不能当泄漏或整体性能根因。13 个生产依赖均有实际用途，没有足够证据建议删除。

## 40 项最终处置台账

“确认”可能是功能错误或维护事实，以下明确区分；部分确认不计作额外独立故障。每项仅有一个主审归属，跨组根因不重复计数。

| ID | 主审 | 最终处置 | 归因/保留边界 |
| --- | --- | --- | --- |
| S01 | A | 确认功能错误 | G1：正文截断，同 revision 不同最终值；P1。 |
| S02 | A | 确认功能错误 | G1：跨全局/对话提交，后者失败前者已保存；P2。 |
| S03 | A | 确认功能错误 | G1：共享变化未 bump，正常轮询跳过；P2。 |
| S04 | A | 确认功能错误 | G2：显示裁剪让已知成功恢复为 unknown；P2。 |
| S05 | A | 确认功能错误 | G2：终态提前清 controller，恢复早于回执结算停止；P2。 |
| S06 | A | 确认维护耦合 | G2：serializer 驱逐内存；预算保留，未另证数据损坏；P3。 |
| S07 | A | 确认功能错误 | G6：有损 SQL 等价保护失效；P2。 |
| S08 | C | 否决整体合并 | 各 parser 的正确性承诺不同，保留共同词法。 |
| S09 | B | 确认功能错误 | G3：索引迟到复活和 peer 取消缺口；P2。 |
| S10 | B | 收窄 | G3 修提交资格；多级缓存寿命不同，未证可删整层。 |
| S11 | 主 | 部分确认功能错误 | G6：短 row key 算法重复且碰撞；共享草稿/提交保留；P2。 |
| S12 | A | 收窄，否决整体合并 | SQL/命令知识页有真实差异；只剩局部结算形状重复。 |
| S13 | 主 | 确认功能错误 | G3：Kafka requested/Nacos restored 未表达完整资格；P2。 |
| S14 | 主 | 部分确认 | G3 回收后恢复身份错误；保留窗口及预算有实际需求。 |
| S15 | 主 | 未确认性能故障 | 结果预算不等于总堆预算；需测量，不能称泄漏。 |
| S16 | B | 收窄为组织债务 | 中心服务职责多；按实际聚合/生命周期移动，不能按行数认定缺陷。 |
| S17 | B | 否决双权威判断 | Runtime 是容器，转换仍在 Service；行为封装可改善。 |
| S18 | B | 确认维护负担 | G5：宽可变计划混合授权前后阶段；无已证越权。 |
| S19 | B | 确认并收窄 | G5：Runner 源分支、无行为区别的策略；无双执行证据。 |
| S20 | C | 确认维护耦合 | G5：名称隐含授权元数据；无现有绕过证据。 |
| S21 | B | 否决统一协议 | Nacos 内容/基线签名、SQL 维护计划、Kafka 确认不同。 |
| S22 | B | 收窄，未证新增错判 | 健康/业务效果/终态分轴合理；公共字符串契约可收窄。 |
| S23 | B | 否决按层数去重 | admission、native 工作、物理资源配额计量不同。 |
| S24 | B | 否决四套引擎判断 | 已共享 exchange/runtime，source envelope 差异有用途。 |
| S25 | C | 确认边界失效 | G4：纯策略导入完整资源闭包并启动 sweep；未连接数据库；P2。 |
| S26 | C | 确认边界失效 | G4：纯投影反向导入形成环，三叶模块独立导入失败；P2。 |
| S27 | A | 确认维护错位 | G5：原始 action 两层解码；事务内校验继续保留。 |
| S28 | C | 否决整体合并 | shared/Client/Host/Worker 注册职责和构建边界不同。 |
| S29 | C | 收窄为类型债务 | G5 邻近项：宽 Bridge/连接输入；无当前缺方法崩溃证据。 |
| S30 | 主 | 否决删除 memo/稳定回调 | 有实际渲染与新回调需求；未复现串目标。 |
| S31 | 主 | 否决机械合并 | tooltip 引用计数、dialog stack、portal owner 职责成立。 |
| S32 | 主 | 收窄为小项 | 重复 style 赋值可幂等；生成 CSS 单源合理，无新性能量化。 |
| S33 | C | 确认维护成本 | G7：输出拓扑引入复制/重写/bundle 补偿链；P3。 |
| S34 | C | 部分确认检查缺口 | G7：测试依赖构建语法，字符串门禁漏动态导入；保留真实闭包检查。 |
| S35 | C | 收窄为低优先级重复 | 两个开页助手等短重复；其余场景/公共库有实际差异。 |
| S36 | C | 否决第二套工作台判断 | 实际服务共用，认证/启动/目录寿命不同。 |
| S37 | B | 否决仅为简化而合并 | Thick/LOB/JDBC/control 生命周期不同。 |
| S38 | C | 未确认可删依赖 | 13 项均有用途；未做干净安装/发布验证。 |
| S39 | C | 主要保留 | HTTP/Worker/源语法白名单不是同一信任边界。 |
| S40 | C | 主要保留，收窄类型 | 逻辑目标、登录同一性、导入去重语义不同，不做万能 fingerprint。 |

## 如何用简单设计提高健壮性

适用的设计方法是让已有抽象表达完整不变量，不追求模式数量：

| 位置 | 适合的方法 | 本项目的最小落点 |
| --- | --- | --- |
| 文档/共享设置提交 | 聚合提交边界、单一最终值 | 既有提交函数同时负责 canonical 值和通知；分清全局/对话命令。 |
| 执行状态/预览 | 正交状态、明确生命周期 | Store 内分清事实、收齐和载荷；保留 unknown 不重放。 |
| Cache/页面请求 | 请求所有权 token、小型状态机 | 在各自生命周期内统一接纳/取消/恢复协议，沿用现有 requestScope。 |
| 文本执行 | 分阶段类型、具体策略/适配器 | authorize 返回已授权计划；源语义留在现有 adapter，移除虚假通用字段。 |
| 纯规则/投影 | 单向依赖、纯内核与装配分离 | 从完整 Provider/存储装配中取回纯函数，不加容器框架。 |
| AI 注册/知识请求 | 显式元数据、入口解码 | 可信注册信息代替名称猜测；请求解析一次，事务约束在 Store 重验。 |
| 行身份/SQL 等价 | 明确领域值规则 | 无损 key 和保留字面量的比较各自单源，不提炼万能规范化器。 |
| 构建门禁 | 用实际产物验证边界 | 输出映射清晰，metafile/运行时入口验证替代构建源文本推测。 |

## 建议整改顺序与验收约束

1. **先修数据完整性**：G1 正文保留、唯一最终值；G6 行身份和 SQL 等价。以本轮反例固化不变量，避免草稿内容或目标被静默改变。
2. **再修恢复与异步行为**：G2 三轴分离；G3 缓存提交资格、独立等待者取消及 UI 目标恢复。必须继续覆盖未知不重放、迟到事实可补充、取消不释放仍运行的 native 容量。
3. **消除反向依赖**：G4 纯策略/投影闭包、资源构造归属；独立模块导入与 Host 传递依赖门禁都要验证。不能只靠主入口当前能启动。
4. **随后收敛契约和交付**：G5 授权计划、注册元数据、一次协议解码；G7 稳定产物拓扑和真实产物门禁。类型收窄随相邻职责调整进行，避免另起一套平台。
5. **有测量再做低收益整理**：样式赋值、脚本短重复、保留结果估算。不要先花精力删除小文件、合并所有 Hook/Worker 或改造全部依赖。

每组整改应分别提交和验证，不能用一次巨型“架构统一”掩盖行为变化。当前报告不是修复完成或发布就绪声明。

## 验证证据与限制

- 本轮新增探针调用实际生产 Service、Store、codec、Cache、adapter 和草稿函数；仅隔离文件、fixture Worker、延迟 gate 或替换远端 I/O，没有真实数据源写入。证据：[causal-probes.json](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/causal-probes.json)、[A 探针](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/agent-a-probes.json)、[B 探针](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/agent-b-probes.json)、[C 探针](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/agent-c-probes.json)、[行身份探针](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/root-grid-probes.json)。
- UI 使用真实 React 18 和 headless Edge、实际 Hook/RetainedWorkspaces；测试入口只在内存导出内部 Hook，未改源码。pageErrors=[]。它验证组件边界，不能替代安装版 Desktop 和真实源验收。证据：[root-ui-probes.json](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/root-ui-probes.json)。
- A 组已有定向测试 19/19、B 组已有定向测试 94/94 通过；新增反例也成立，说明已有断言未覆盖这些边界。探针通过表示问题复现，不表示问题已修复。
- 前轮同一源指纹下：typecheck 通过；Host/Client/standalone Client 三入口 write:false 内存构建通过，两个浏览器闭包中无 Host 文件；额外 unused 扫描无候选。这些结论不证明领域协议正确。
- 前轮全量测试共 1340，首次 1327 通过、13 项因沙箱 loopback/恢复相关环境失败；5 个受影响文件在允许 loopback 的环境重跑 42/42，覆盖全部原失败项。**没有一份单次全量全绿日志**，不改写成 1340/1340 单次通过；本轮无产品改动，未再次重复全套。
- 最终文件/候选核对见 [final-verification.json](G:/ai/DSH/dsh-database/artifacts/architecture-root-review-2026-11-04/final-verification.json)。评估新增内容仅报告及隔离证据；保留工作区原有修改。真实数据库/Redis/Kafka/Nacos、安装版 DSH、Thick/JDBC 真实环境、干净重装和正式发布均为本次未验证范围。
