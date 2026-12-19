# 数据库插件 AI 工具与工作集接入开发计划

> 2026-12-14 起：工作集方案不再限定连接（方案条目只有 `plugin + hint + fields`，默认 schema/limit/publish/Redis DB/Nacos namespace/Kafka topic 直接取自 `fields`，取不到用插件兜底），下文凡涉及「方案内目标」的描述均已作废。

**交接给 DeepSeek 4.1 Flash 开发，完成后由 Codex 独立核验。** 本文只规划 `dsh-database`。方案日期 2026-12-12，尚未实施。下文的 v1 指现有 AI 接口，v2 指本方案，和 DSH 宿主版本无关。

## 1. 开始前先读

1. 阅读仓库根目录 `AGENTS.md`、[代码评审章程](../code-review-charter.md)、[数据源架构](../data-source-architecture.md)和[开发约定](../development-guidelines.md)。以当前代码、宿主本地类型和实际回执为准。
2. 本文基于 `cleanup/d0-redundancy` 的 `c3fcbb7` 加未提交工作树。另有[架构优化](architecture-optimization.md)正在推进，其中约定保留 AI 接口，且涉及 SQL AI 注册和 Redis 端口。本计划是独立的公共接口改造，不能混入那条重构线。开工时重新记录分支、HEAD、工作树、版本和原有失败。复用已落地的源端口，不覆盖并行改动。
3. 只在数据库仓库开发。工作集和工具检索的源码可只读核对。不可假定其他插件已升级，也不要修改它们、宿主和用户配置。没有单独授权不提交、推送、发布、安装或操作用户真实数据。
4. 按第 7 节逐批执行，先测试后实现。每批独立记录证据和回滚范围，缺陷修复、行为保持重构、公共接口变更分开。建议从 **P0 和 B1** 开始。先核对本批现状再动手，避免一次重写所有工具。
5. 新建同目录 `ai-tools-workset-progress.md` 作为开发台账，按第 9 节更新。本文作为核验基线，需求变化单列差异、原因和批准范围。

## 2. 要交付的行为

- 用户已经说清连接和对象时，AI 直接做事。查一张表的字段、读一个 Key、读取确定的 Nacos 配置各用一次工具。未知列名时允许先看结构再查数。
- 同名环境、多个候选、连接换代时能说明歧义。不得逐个连接探测、默选另一个环境或重复派发写入。
- 数据源共享找对象、看结构、读内容、执行命令的使用方式。各适配器负责自身方言、目标、限制、分页和失败语义。
- 数据库插件能独立工作。提供目标、能力、短上下文和准备接口。工作集或工作台暂不支持的部分登记为外部依赖，由用户协调，数据库侧不用为其建立长期兼容层。
- **分开计量**模型调用次数、Worker 派发次数、驱动实际请求次数、模型可见定义字节数、用户等待耗时。执行记录里两条相同的展示 SQL 不能证明访问过数据库两次。

### 当前入口与容易踩到的边界

| 位置 | 当前行为和改造要求 |
|---|---|
| `src/host/register.ts`、`src/host/data-sources/ai-modules.ts` | 10 个源，7 个 SQL 方言共用一个注册组。以实际注册定义和参数为基线。公共工具每个名称只注册一次 |
| `src/host/ai-tool-registration.ts`、`ai-connection-resolve.ts` | 现有路由先给出家族，再选连接。跨源公共工具须先按操作与明确目标缩小候选，再确定家族，最后复用登录、代次和会话校验 |
| `src/host/ai-tools.ts`、`redis-ai-tools.ts`、`data-sources/{kafka,nacos}/ai-tools.ts` | 现有执行体、参数校验和审批入口。先分离可复用处理函数，禁止新工具再经宿主调用一次旧工具 |
| `src/host/ai-tool-contract.ts`、`sql-catalog-operation.ts`、`connection-catalog-gateway.ts` | 回执、目录投影和缓存。目录网关已有内存缓存，非搜索的库表列表另有持久快照。先修回执再计划预热 |
| `src/index.ts`、`src/host/register.ts` 的 `targets()` | 工作集按工具前缀和顶层 `connectionId` 筛选，二级参数固定为 `schema`，字段是 `schema/limit/publish/brief`。改名会影响登记 |
| `src/client/index.tsx`、`src/host/ai-presentation.ts`、`src/shared/execution.ts` | 结果卡片绑定 `database_execute_sql`。外部工具名、内部 operation、历史展示有不同用途，禁止全仓字符串替换 |

## 3. v2 工具契约

### 3.1 选择规则

| 用户意图 | 唯一首选 | 参数和边界 |
|---|---|---|
| 有哪些连接、目标是否可用、查看用法 | `db_status` | 可按 `target/environment/family` 筛选，可传 `topic` 查单项用法。默认给短列表、候选总数、是否省略和必要能力，无需业务查询 |
| 有哪些对象、模糊找对象 | `db_list` | `kind` 必填，按需给范围、`search` 和续页参数。只查选中目标 |
| 一个对象有哪些字段、属性、索引、积压 | `db_describe` | `kind + name`，可选 `detail`。直接查明确对象，不要求先 list |
| 读取指定对象内容、单表取前 N 行 | `db_read` | `kind + name`，追加该资源需要的位置或投影。拒绝原始命令 |
| 执行 SQL、聚合、联表或明确的 Redis 命令 | `db_execute` | `command` 必填。SQL 保留 `schema/limit/publish/taskId/expect`。没有读编辑器、预演或切换控制权的分支 |
| 看当前 SQL 或查询页签 | `db_editor` | `scope=current\|tabs`。只读已有工作台文本，空文档明确返回 empty。拒绝 `sql/command`，不得派发查询或触发登录 |
| 查一次执行或同一任务的记录 | `db_history` | 保留 `executionId` 或 `taskId`、`limit/includeResult`，受现有会话边界约束，不重跑。Nacos 配置版本另走资源读取 |

**六个专属入口**为 `kafka_scan`、`kafka_produce`、`kafka_tombstone`、`kafka_create_topic`、`kafka_set_group_offsets`、`nacos_config_write`。另保留 `db_templates` 和 `db_import` 两个辅助入口。目标共 15 个。常用的四个入口是 list、describe、read、execute。注册数和宿主实际展示数分别验收。

### 3.2 旧能力逐项映射

| 旧入口 | v2 映射及必保留语义 |
|---|---|
| `database_status/redis_status/kafka_status/nacos_status` | 合并为 `db_status`。区分已保存、在线、当前目标、只读、审批可能性。指南包含 history 等所有正式工具，不能笼统承诺 SIT 无审批 |
| `database_catalog` | schemas → list schema，tables → list table，保留视图类型、搜索、表释义。table → describe table。保留精简、完整和受支持的按需详情 |
| `database_execute_sql` | 读取当前文档和页签 → editor，执行 → execute。已有混合参数测试须留在 v1 行为基线。v2 拒绝混用，尤其不能把“看当前 SQL”变成执行 |
| `database_history/database_templates/database_import_connections` | 对应 history、templates、import。保留经验库 libraries/search/get/cluster，只读。导入沿用方言白名单、批量上限、去重和逐条回执，只登记，不接收密码或登录 |
| `redis_key/redis_execute` | scan → list key，read → read key，明确命令 → execute。保留二进制展示往返、逻辑 DB、集群游标、类型、TTL 和控制权。describe key 仅在能单独读取元数据时声明，不得为看 TTL 隐式拉大值 |
| `kafka_topics` | list → list topic，describe/config/time_offsets → describe topic 的 summary/config/time_offsets，时间定位必带 timestamp。groups → list group 并指定 topic |
| `kafka_groups/kafka_peek` | list → list group，status/lag → describe group 的 summary/lag，lag 必带 topic。topics → list topic 并指定 groupId。peek → read topic，保留 partition、from 和 OFFSET 时的字符串 offset，不提交业务位点 |
| `kafka_scan` 和五个写工具 | scan 保留跨分区边界及续读位置。produce 与 produce_batch 合为 produce，单条 value 与 messages 二选一，批次沿用 1 至 10 条及逐条回执。墓碑、建测试 Topic、调整位点仍各有独立校验。禁止通过任意 Kafka 命令扩大现有 AI 动作范围 |
| `nacos_namespaces/nacos_config` | list namespace，list config，read config，describe config 的 listeners。list config_version 列历史，read config_version 带 historyId 读详情。保留 namespaceId、group、dataId、MD5 和正文保护 |
| `nacos_services/nacos_config_write` | list service，describe service 保留 clusterName 和实例分页。写配置沿用 preview、publish、delete 与原令牌、版本校验。不得扩展到实例写入 |

**参数约定。** 公共工具使用单数 `kind`，目标对象统一写 `name`，由适配器映射为 table、key、topic、groupId、dataId 或 serviceName。关联对象仍用其原生名。例如 list config_version 必须带 group 和 dataId，read config_version 的 name 表示 dataId。Nacos public 命名空间显式传 `public` 或空字符串。SQL schema、Redis DB、Kafka 分区、Nacos namespace 不能混用。搜索保留来源语义，Redis 使用模式，SQL 使用目录搜索。专属工具沿用原参数名。

**限制参数组合。** 外部定义按宿主 `defineTool` 实际支持的类型表达，内部用按 kind 区分的类型与校验器。每种资源明确必填、可选、互斥和不支持的字段。缺项一次给齐。拒绝无关参数，禁止用无约束的 `options:any` 或把一整套帮助文本放进每个工具。条件参数先在本地校验，再登录和派发。

**SQL 预览。** `db_read(kind=table)` 仅开放 `columns`、单项 `orderBy:[{column,direction}]` 和 `limit`。用现有方言引用、排序与分页能力生成单条只读 SQL，列名按元数据精确匹配，方向限定 asc/desc。禁止原样拼接表达式。走现有 AI 查询链，保留控制权、权限、数据锁、脱敏、文件交付及执行记录。默认只回模型，不覆盖用户 SQL。复杂筛选和统计走 execute，不另造查询语言。Kafka 现有 AI 只有受控动作，本期不新增通用文本执行。

### 3.3 给模型看的调用例子

以下均为 v2 设计示例。工作集联调边界见第 6 节。

```json
[
  {"tool":"db_describe","args":{"target":"订单库","environment":"sit","schema":"order_db","kind":"table","name":"orders"}},
  {"tool":"db_read","args":{"target":"订单库","kind":"table","name":"orders","columns":["id","amount"],"orderBy":[{"column":"created_at","direction":"desc"}],"limit":10}},
  {"tool":"db_list","args":{"target":"订单缓存","kind":"key","search":"order:*"}},
  {"tool":"db_describe","args":{"target":"订单消息","kind":"group","name":"billing","detail":"lag","topic":"order-events"}},
  {"tool":"db_read","args":{"target":"订单配置","kind":"config","namespaceId":"public","group":"DEFAULT_GROUP","name":"orders.yaml"}},
  {"tool":"db_execute","args":{"target":"订单库","command":"SELECT COUNT(*) FROM orders"}}
]
```

## 4. 目标解析只做一次

在 `ai-tool-registration.ts` 和 `ai-connection-resolve.ts` 的现有职责上演进。连接型公共工具、专属工具和下一页建议共用相同的目标判定。导入、查历史、查本地编辑器等继续按各自的本地路径处理。

1. 读取可信会话、工作集方案及修订号（可用时），使用轻量连接引用取候选，先按已选范围、资源种类、环境和显式条件求交集。不要先登录各候选。工作集执行环境如 local 与连接业务环境 SIT/UAT/PVT 是两个维度。
2. `target` 为工作集内明确的唯一别名或完整连接名。兼容调用方显式传顶层 `connectionId`、`generation`。多个条件全部满足才接受。不得按模糊名称、转义后的展示名、列表顺序或 SQL 文本猜连接。明确目标不存在时不能退回默认连接。
3. 省略目标时，只读操作可复用本会话明确绑定的同一任务目标，或范围内唯一适用目标。多候选返回 `AMBIGUOUS_TARGET`，给短候选表，含 id、名称、方言、环境、默认范围、在线状态和只读标记。显式目标无匹配返回 `TARGET_NOT_FOUND`，说明搜索范围。候选被截断时保留总数和筛选办法。工作台最近活动项只作提示，不能决定跨连接执行。编辑器“当前”按对应工作台上下文读取。
4. 写操作须有明确目标或用户确认的唯一绑定。不能证明只读的命令按可能写入处理。沿用当前授权、审批、连接只读锁、表锁及未知结果处理，禁止通过工作集放宽。权限以执行时判定为准，环境标签不代表账户具备写权限。
5. SQL 显式 schema 优先，但须在允许范围内。已绑定唯一子库就使用该库。多选且无默认则返回候选。其余由现有 `executionTargetSchema` 解析，Oracle 不用服务名充当 schema。Redis 严格沿用当前实际 DB 和集群约束，不支持指定 DB 时明确报告，禁止悄悄切换 AI 文档或忽略选择。
6. 选中后固定 `connectionId + generation + 实际资源范围`。离线首次连接沿用已有按需登录，只允许同一连接获得新代次。来参代次过期、等待期间连接切换、控制权变化、方案换版或取消时重新检查。派发前失败不发请求，派发后按事实报告，不把结果改挂到新目标。
7. `taskId` 用于关联记录，不能当成身份凭证。若增加任务续接，按会话、方案修订和任务隔离，跨源任务分开保存目标。无唯一归属时要求明确指向，不复用全局最近连接。优先从已有记录取得上下文，不引入独立持久化格式。

## 5. 回执要能直接指导下一次调用

沿用 DSH JSON 字符串输出、`presentationMeta` 和结果卡投影。公共层统一状态及目标，各源保留特有内容。保留 SQL 的 columns/rows、file、verdict、steps，Kafka 分区与逐条回执，Nacos MD5 等，避免把同一份结果同时复制到 data 和顶层。

| 信息 | 要求 |
|---|---|
| 归属 | 已解析的回执携带实际 connectionId、generation、名称、dialect、environment 和适用范围。原有 executionId、taskId、callId、rootCallId 的记录关联不能断 |
| 结果 | 区分成功、空结果、部分成功、失败、取消、结果未知。缺数据不能写成 0 或空集合。未获取的详情标明 omitted/unavailable。成功完成本页不代表全集完整 |
| 分页 | `hasMore` 区分 true、false、未知。保留原始游标。区分分页、字节截断、字段省略和 stale。可续读时给一条完整可执行的 `next`，包含已解析目标、原筛选条件和正确的下一页参数 |
| 失败 | 提供稳定 code、简短原因、缺失字段、是否可重试和有依据的修正建议。无可执行建议时不填假参数。拒绝、未知写入及部分成功不得生成重放原写入的 next |
| 目录 | 默认保留 columnKey 或 key 的真实含义、primaryKeys、类型含精度、注释、默认值和表释义。仅在方言真实支持时提示 definition 等详情。保留 collectedAt、source、stale，按需提供显式 refresh，贯穿网关 |
| 成本 | 状态默认用 refs 和必要补充字段，不查整份工作台与历史。列表不复制全量用法。帮助用 topic 按需返回。保持受控行数、字节、单元格和大结果文件上限 |

分页由源适配器根据**真实返回**生成。SQL 目录使用 offset，Redis SCAN 即使空页也看 cursor，集合、列表和流各用自身续读参数，Kafka 名称页用 nextCursor，分区读取按真实位点推进，Nacos 根据 pageNo、pageSize 和 total 判断。没有可靠下一页的 SQL 只说明限制，不原样建议重跑。未显式传连接的首次查询，下一页也必须固定此次实际连接。

### 已有线索，开发时先建立回归

- **B1 目标丢失**。A、B 都有 app.records，B 活跃。明确查 A，直接执行返回的 definition 建议，检查两条执行记录的 connectionId。再覆盖翻页时切换活跃项、换代、缺列报错给出的目录建议。重点看 `sql-catalog-operation.ts` 和通用出口拿到的是原始参数还是解析后的参数。
- **B2 目录失真**。重连命中落盘快照时，网关给出的 stale 可能在 AI 投影丢失。SQLite 主键列用 key，默认摘要只读 columnKey。对比原始提供方和模型回执。MySQL 的 brief=false 与 definition 读取能力须分别验证，不能凭描述承诺完整 DDL。
- **B3 错误续页**。Redis 返回 cursor=23、keys 为空、complete=false，照抄 next 应请求 23。Nacos 第一页 1 条、总数 3 时仍应有下一页。不得给 Redis/Kafka 建议 WHERE 或 SQL 行数上限。保留 Kafka 正常分页作对照。
- **B4 错误引导**。现有 `catalogInsteadOfSql` 已处理部分 SHOW 和 information_schema。SHOW TABLES 应引导列表，缺列应引导具体表。不能扩大为无条件拦截所有系统目录 SQL。区分模型自行提交的 SQL 和插件内部生成的目录 SQL。
- **独立依赖**。[并行计划台账](architecture-optimization-progress.md)记录过 PostgreSQL 列目录的 42883。核对当前 `data-sources/postgresql/catalog-statement.mjs`，SQL Server 的 identity 别名也需独立归因。真实方言故障单独修复或登记阻塞，不能靠替换测试 SQL、假数据或重复改写模型提示消除失败。

## 6. 数据库侧的工作集接入

**只交付数据库侧能力和契约测试。** 工作集负责选目标、保存方案、提示词呈现和调用前核对。工作台负责界面。数据库插件负责目标解析、能力计算、准备和实际执行。外部插件未就绪时使用测试替身核对输入输出，外部联调单列 `EXTERNAL / NOT_RUN`，不阻塞独立开发。

### 6.1 数据库插件要实现

在现有 `worksetEntries` 可选接缝上提供下列能力。以下为拟议接口名，最终以双方约定为准。只做宿主内部接入，不额外注册 AI 工具或公共 HTTP 路由。

| 数据库侧能力 | 输入 | 输出及验收 |
|---|---|---|
| `targets()` | 本地连接引用与已缓存的子项 | id、label、kind、dialect、environment、在线状态、有效只读状态及有类型的子项。打开目标列表不登录、不加载全量工作台或执行记录 |
| `describeTarget(id)` | 已选连接 | 该目标支持的工具、资源种类、字段约束、默认值、可用详情与范围。复用实际操作声明，禁止单独维护另一张工具名清单 |
| `prepare(context, signal)` | 宿主传入 sessionId、revision、已选目标及其参数、预热选项 | 每目标返回 ready/offline/partial/failed、简短目标摘要、可用工具建议和准备失败原因。明确区分本地已解析与远端已验证。工作集确认时调用，AI 无需再调一次 prepare |
| `resolveTarget` | 当前会话的可信方案、工具和实参 | 第 4 节的统一解析结果。提供给工作集核对和数据库派发复用，派发时检查修订、连接及范围一致性 |

每个目标单独配置。通用项为别名、只读收紧、结果偏好。SQL 提供 schema、常用表、行数上限、publish、brief。Redis 提供逻辑库及常用匹配模式。Kafka 提供 Topic、消费组、单次读取条数。Nacos 提供命名空间、Group、常用 Data ID。**常用项仅作提示**，可执行的硬限制必须由目标适配器实际校验。现阶段无法落实的限制要明确标为不支持。

区分固定值、默认值、上限和允许集合。示例中方案上限 200，用户要 10 行应执行 10。超过上限时明确返回有效上限或按已声明的截断规则执行并标记。实际 SQL 硬上限使用 `src/shared/limits.mjs`，不要沿用工作集字段里的 10000 作为查询能力。不同数据源不共享分页上限。

### 6.2 准备速度和资源边界

- 默认只准备本地信息。确认后只给已选、在线、明确要求预热的资源做异步元数据准备。优先复用已有目录网关、缓存、并发队列、超时和取消。建议试点上限为每次方案 8 个对象、同时最多 2 个、同连接串行，服从现有更低上限。预算可调整，记录依据。
- 首期优先实现 SQL 常用表结构预热。Redis 只带 DB 与前缀，不扫描 Key。Kafka 和 Nacos 仅在已有无副作用的元数据通道可复用时预热，否则只返回本地范围。不得为预热发布 AI 文档、读取消息或配置正文、采样业务行、调用写工具。
- 相同修订重复确认不重复预热。新修订、连接换代、方案取消、会话删除或插件卸载后取消旧任务，迟到结果不能覆盖现状。前台调用复用已完成结果，遇到仍在准备的同一请求要合并或在既有队列复查缓存。后台失败不得阻塞其他目标。
- 提示摘要只包含必要别名、目标、环境、方言、范围、常用对象和能力。保持顺序稳定，限制长度，不含凭据、整库目录、实时波动数据或业务内容。运行期重新检查状态。工具建议只影响可见性，不改变执行授权。

### 6.3 标注给用户的外部依赖

| 编号 | 需要外部提供 | 数据库侧交接边界 |
|---|---|---|
| E1 工作集 | 支持按实例展示不同字段、不同二级资源和上限比较。现有 `childArg` 单值、字段按插件共享 | 输出分源描述及示例。无需把 Redis DB、Topic、Namespace 塞进 schema |
| E2 工作集 | 支持取当前会话生效的方案、确认回调、修订失效通知，调用前与数据库共用解析结果 | 当前 guard 在工具体之前核对顶层 connectionId，缺失会拒绝。旧环境联调可显式带 ID。省略 ID 的联调待外部支持，禁止绕开 guard |
| E3 工作集及工具检索 | 新工具名生效后更新旧方案的工具集合，按目标优先展示相关工具。现有 injectedTools 记录不等于实际工具过滤 | 给出推荐工具名及旧新映射，不在数据库宿主中修改全局工具可见性。旧方案换名后的核对要实际联调 |
| E4 工作台及宿主 | 若现有结果卡插槽、目标选择器或准备状态界面无法表达新能力，由用户协调优化 | 保留兼容回执与现有卡片。数据库仓库内可完成的工具键绑定正常迁移。需要界面重做时列出输入、期望效果、阻塞场景，无需自建替代页面 |

参考相邻仓库 `dsh-workset/src/workset/{entries,guard,prompt,routes,types}.ts` 和 `dsh-tool-search/src/index.ts`。这些文件仅用于对接。上表描述的增强能力尚不能当作已有 API。未安装工作集时正常走独立模式。已知处于有效约束内却无法确认目标时，报告状态，不自动切换到其他连接。

## 7. 分批实施清单

每批结束后都应能单独比较前后行为。以下批号用于开发和复核，不要求自动提交。切换正式注册前，候选定义可通过测试装配入口验证，不要同时向模型注册两套工具。

| 批次 | 具体开发任务 | 通过条件与回滚边界 |
|---|---|---|
| P0 基线 | 从现有注册入口采集 24 个定义、参数、路由类型、已有使用方、返回样本和能力列表。记录 7 个 SQL 方言及 Redis、Kafka、Nacos 的差异。做一个使用真实注册包装层和受控服务的调用助手，记录实际目标、派发参数和次数 | 核对旧名、条件必填、错误和历史形状。录下第 8 节代表场景改造前的数值。只增加基线和测试 |
| B1–B4 缺陷 | 按第 5 节逐项复现，先修目标归属，再修元数据与分页、错误引导。每个问题独立验证和回滚 | 每项保留旧失败、新通过、故障恢复后再失败的证据。当前 v1 名称与正常业务流程保持不变 |
| R1 分离处理函数 | 按现有模块拆出可复用业务动作和参数转换，保持窄端口。保留认证、登录、CAS、队列、取消、审计、审批、记录、受控输出等原链路 | 用 P0 基线比较 v1，单次调用只解析和执行一次。可逐源恢复原处理函数。不要把驱动引入 Host 或 Client |
| A1 目标与契约 | 新增 v2 操作定义、参数校验、目标判定、能力描述、分页出口。先接 status、SQL list/describe 和 editor/history，再接 SQL read/execute | 不触发正式切换。无连接、多候选、换代、显式冲突、编辑器混参均覆盖。7 个 SQL 源都能注册且走各自方言。回滚候选定义 |
| A2 跨源接入 | 依次接 Redis、Kafka、Nacos。每接一族都核对第 3 节旧能力映射，最后迁移 templates/import | 四个高频工具能跨源分派。保留专属操作边界。每族可独立撤回，测试中保留其 v1 对照 |
| A3 工作集 | 完成第 6 节数据库侧声明、目标摘要、方案解析和可取消预热。先做无工作集与模拟新协议，再做可用的实际对接 | 无工作集可独立调用。多目标字段互不覆盖，预热可关，取消和换代正确。缺失外部能力按 E1–E4 登记 |
| A4 切换 | 将生产注册切为单套 v2，明确列举本插件自有工具。同步工作集、指南、错误建议、审批显示名、结果卡、文档及仓库内真实调用方 | 候选注册与正式注册一致。无重复名称，旧会话能回看。回滚以恢复上一套注册和对应调用方为单位，不改历史文件 |
| V1 交接核验 | 提交第 9 节的开发证据给用户，由 Codex 独立复核 | 报告中区分代码完成、受控通过、真实联调、外部阻塞。未经核验不宣称整体提速或发布可用 |

### 切换时必须核对

- `src/index.ts` 的 `OWNS_TOOL/worksetTools/WORKSET_FIELDS`。使用插件实际注册清单，避免捕获其他插件的 `db_*`。按工具区分是否需要实例，不能把 status、全局历史和导入一律当成连接工具。检查工作集先加载、后加载、重载和卸载。
- `src/host/ai-tool-guides.ts`、`ai-tool-contract.ts`、`sql-catalog-operation.ts`、各家族的 help/next 和 `src/host/register.ts` 中的审批工具名。所有建议必须指向当下可用工具。保留用户拒绝、取消和未知结果的原语义。
- `src/client/index.tsx`、`src/client/ai-result-*`、`src/host/ai-presentation.ts`。新 SQL 结果可显示，非 SQL 返回不误渲染成表格。旧 `database_execute_sql` 的历史卡片可回放。内部 operation 仍可沿用 `src/shared/database-actions.ts` 和 `execution.ts` 的旧值。
- 检索 `test/`、`scripts/`、中英文 README、数据源文档、工作台文案和独立入口。区分当前工具引用、历史记录键、存档计划。不要改写历史记录或全局删除旧名。新增一份正式工具参考，列出参数、条件、下一步、迁移示例。
- 测试仅在明确契约改变时迁移。例如旧的六个 SQL 名称和混合 read+sql 都有断言。保留旧基线，新增能区分新旧的反例。不能只更改数量断言或把真实处理替换为恒成功的模拟。触碰连接弹窗时另遵循 AGENTS.md §0 的规范和验收。

## 8. 核验场景

准备隔离测试数据。A、B 两个同名 MySQL 连接，环境分别为 SIT 和 UAT，都有 app.orders，列或记录内容刻意不同。另备 Redis、Kafka、Nacos 模拟源和 SQLite 临时库。禁止在用户现有连接上做写入验证。

| 编号 | 场景 | 应观察的事实 |
|---|---|---|
| T01 | “SIT 订单库的 orders 有哪些字段和注释” | 1 次 describe，目标 A，无 status 和无关库枚举。列类型、主键、注释可核实 |
| T02 | 已知字段，“取最近十单，只给单号和金额” | 1 次 read，字段为两列，按创建时间倒序，取 10 行。未知字段时允许 describe → read。7 个 SQL 方言分别检查生成语句 |
| T03 | “查一下订单库”，A、B 同名，无绑定。另测指定不存在的环境 | 分别返回短候选和无匹配。业务 Worker 零派发，无跨源登录。精确指定时可一步调用 |
| T04 | 明确 A 查结构，B 活跃，照抄 next。其后切活动库、重连 A | 仍指 A，代次过期不派发。包括缺列建议、自动选中后分页、同任务跨连接和跨会话 |
| T05 | 同参数连续列两次表，重启后读取持久快照，再显式刷新 | 首次冷读后复用缓存，记录数与派发数分开，旧快照有 stale，刷新实际重读。搜索不能混入完整目录 |
| T06 | “只解释我当前 SQL”，另测 editor 混传 command、空文档、用户接管 | editor 零查询。混参拒绝，不覆盖文档，不触发重连。execute 不把文本读取当作执行意图 |
| T07 | Redis 首次 SCAN 返回空页和非零游标，下一页有值 | 直接使用 next 取得第二页，游标推进。另测 DB 归属、集群、二进制 Key、结构化读取、UAT 原生命令拒绝 |
| T08 | Kafka 查消费组积压、读单分区、批量发送部分成功 | 已知 group 和 topic 时 1 次 describe。保留 offset 字符串和不完整标记。部分成功逐条列出，未知操作零自动重放 |
| T09 | Nacos 已知配置、配置分页、历史、预览后发布 | 1 次 read 取指定版本信息。多页可续，正文保护不变。过期 MD5、预览令牌失效、只读目标均不能写入 |
| T10 | 多语句中断、超时、取消、断开、审批拒绝、只读锁、表锁、结果未知 | 记录关联正确。已提交部分不重放，未派发与结果未知可区分。普通人工入口不变，超大结果、文件降级、脱敏与判据正常 |
| T11 | 工作集单选、多选、同名跨环境、方案上限 200 请求 10、确认后修改方案 | 唯一目标可解析，歧义不猜，返回 10 条以内。方案改变前后的异步请求不能串用。没有旧工作集增强支持的场景标明实际验证层 |
| T12 | 预热和前台同时请求同一张表，取消、重复确认、断开、插件卸载 | 有界、无重复预热、无迟到覆盖。未选连接和业务数据零读取。准备失败可按需查已选的其他目标 |
| T13 | 新会话实际工具定义、旧会话回放、外部插件缺席 | 15 个唯一名称，无双注册，所有旧动作有去向。旧记录可读，结果卡可呈现。数据库独立使用正常 |
| T14 | “比对订单库和缓存里的订单 10086” | 两个目标都已知时各取一次，可并行。分别保留归属，任一来源失败时不得报告一致 |

### 验证方法

1. **定向受控测试**。在 Node.js 24 环境运行对应批次的新用例及下列现有组。新增测试通过真实注册包装层调用，至少一条路径走 ConnectionService 和受控 Worker，不能只测纯函数。
2. **完整回归**。运行 `npm run typecheck`、`npm run docs:check`、`npm test`、`npm run style:build:check`、`npm run build` 或等价的 `npm run check`。聚合命令短路时，独立执行其余可运行项。保留既有失败和新增失败的区别。
3. **真实环境**。SQLite 用隔离临时文件，其他源仅在已有授权的隔离环境里验证。每种方言和中间件分开记录。真实宿主、工作集、工具检索、安装版 Desktop、发布包独立记账。未运行写 `NOT_RUN`，缺外部能力写具体 E 编号。
4. **AI 决策效果**。受控测试能证明路由正确，模型是否首选正确工具需要另测。参考[快准狠测试集](../AI快准狠测试集.md)，固定模型版本、提示、数据、连接数量，比较 v1 与 v2、工作集开关和冷暖缓存。T01、T02、T08、T09、T14 各取至少三轮，记录首选命中、调用数、重复请求、错误恢复和端到端耗时。没有真实会话证据时只报告设计目标。若受控回执和实际行为冲突，按章程暂停对应发布结论。

```powershell
node --experimental-strip-types --test test/ai-tool-contract.test.mjs test/ai-tools-registration.test.mjs test/ai-schema-resolution.test.mjs test/database-ai.test.mjs
node --experimental-strip-types --test test/catalog-persist.test.mjs test/catalog-notes.test.mjs test/sql-catalog-lifecycle.test.mjs test/sql-provider-contract.test.mjs
node --experimental-strip-types --test test/redis-target.test.mjs test/kafka-ai.test.mjs test/nacos-ai.test.mjs
node --experimental-strip-types --test test/workset-registration.test.mjs test/workset-fields.test.mjs test/ai-presentation.test.mjs test/ai-result-parse.test.mjs
node --experimental-strip-types --test test/ai-write-audit.test.mjs test/write-approval.test.mjs test/write-approval-routing.test.mjs test/database-result-file-delivery.test.mjs
```

## 9. 交回 Codex 的核验清单

在开发台账中保留以下内容，便于独立复核。不要粘贴凭据、用户业务数据或整段会话。

- [ ] 实际分支、起止 HEAD、工作树差异、版本、运行环境、本次新增和修改的文件。若未提交，说明如何定位本批改动。
- [ ] 每批记录目标、旧行为、实现、测试、回滚范围与尚未完成项。B 类问题附复现和反向验证证据。
- [ ] 24 个旧工具到 15 个入口的实际映射，附正式注册导出的名称、必填参数、条件限制和定义字节数。标注所有与本方案的偏差。
- [ ] T01 至 T14 逐项列出输入、观察结果、目标与派发次数、证据位置。给出能直接重放的最小非敏感示例。模拟、真实数据库和模型会话分栏。
- [ ] 每条验证命令和结果，保留失败、跳过、取消、超时、未运行及其原因。已有计划里的旧失败不能直接算成本轮基线。
- [ ] E1 至 E4 各写明当前缺口、数据库侧已交付的字段/回调、对方最小改动、可复验步骤和影响。需要用户优化的工作台能力集中列在此处。
- [ ] 明确尚未验证的数据源、旧方案迁移、旧记录回放、实际性能和发布风险。外部接口尚未联通时可交数据库侧核验，不宣称端到端完成。

**核验重点**包括目标是否始终正确、旧能力是否遗漏、写入是否存在误触发或重放、分页与完整性是否可信、真实调用是否减少，以及未安装工作集时能否独立工作。优先使用开发者未提供的连接组合、空页、换代和失败样本独立复核。
