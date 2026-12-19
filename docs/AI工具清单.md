# AI 工具清单

版本一律以 `package.json` 的 `version` 为准，本文不写具体版本号，避免文档与包再次漂移。

注册面一共 **33 个工具名**：SQL 第一代 6、SQL 第二代 9、Redis 3、Kafka 10、Nacos 5。

**其中 24 个在运行时真的注册了**：`src/host/register.ts:534` 遍历 `src/host/data-sources/ai-modules.ts` 的模块清单，SQL 组走 `registerAiTools`，Redis / Kafka / Nacos 各走自己的 `register*AiTools`，全部经 `aiToolRegistration`（`src/host/register.ts:515`）收口，模型看到的就是这 24 个名字。

另外 9 个 `db_*` 只有定义和测试，**生产装配没有接上**：它们的入口是 `registerV2CandidateTools`（`src/host/ai-tools-v2.ts:448`），在 `src/` 里没有任何调用点，只有 `test/ai-v2-*.test.mjs` 直接调用它。这与 `db_status` 的 `capabilities.pending` 自述一致——工作集接入（A3）与正式切换（A4）尚未接通。

环境边界统一：SIT 可写（DML/DDL 直接执行）；UAT / PVT 对 AI 一律只读。Redis 任意命令、Kafka 发布与位点、Nacos 写配置，都限 SIT。唯一的在线连接可以省略 `connectionId` / `generation`。

## 1. 两代 SQL 工具的关系

`database_*` 与 `db_*` 是同一批能力的两个接口形态，不是两套功能：

| | 第一代 `database_*` | 第二代 `db_*` |
| --- | --- | --- |
| 注册位置 | `src/host/ai-tools.ts` | `src/host/ai-tools-v2.ts`（`registerV2CandidateTools`） |
| 运行时是否注册 | 是，经 `sql-ai.ts` → `registerAiTools` | **否**：`src/` 内无调用点，仅测试调用 |
| 参数风格 | 一个工具承担多个语义（`database_execute_sql` 既是执行也是读编辑器） | 按动作拆开，用 `kind` 区分对象类型，读写分开（`db_editor` / `db_read` / `db_execute`） |
| 覆盖来源 | 只有 SQL | 设计上覆盖 SQL、Redis、Kafka、Nacos（`db_list` / `db_describe` / `db_read` 的 `kind` 跨源） |
| 状态 | 已发布、在用 | 候选面：代码与测试齐备，未装配到宿主 |

所以「两代都已发布」这个说法不成立：第一代在跑，第二代是**已写好但没接线**的候选实现。它不能删，因为删了会带走 9 个已写测试与工作集能力声明（`src/host/workset-capabilities.ts:4` 直接从 v2 清单派生工具名与种类）；但它现在也不该被当成可用能力对外宣称。

两代的失败信封与审计设计上是同一条链路：`db_execute` 的 SQL 路径复用 `runSqlCommand`，审批、审计、脱敏、大结果文件交付都不分代。

## 2. 公共约定

- **返回形状**：所有工具的 `output` 都是 JSON 字符串，模型侧唯一可见通道。成功回执是各工具自己的 JSON（多数带 `ok: true`，`database_status` / `redis_status` 这类列举工具直接回 `connections` + `next`）；失败回执由 `failureRecord`（`src/host/ai-tool-contract.ts:401`）统一补齐成 `ok: false`、`category`、`code`、`error`、`retryable`、`next`，必要时加 `cause`、`attempt`、`target`、`executionId`、`effect`、`phase`。
- **SQL 回执行程**：`columns`、`rowCount`、`elapsedMs`、`executionId`、`rows`，多语句时另有 `statements[]` / `steps[]`，写入时带 `affectedRows`，被截断时 `truncated: true`。上限来自 `src/shared/limits.mjs`：单次 500 行（`DEFAULT_QUERY_ROW_LIMIT`）、总字节 64 KiB（`AI_RESULT_MAX_BYTES`）、最多 8 条语句（`AI_EXECUTE_MAX_STATEMENTS`）。
- **大结果外置**：达到 500 行或 64 KiB 时完整结果写入会话工作区的 `.dsh/database-results/`（CSV），回执只留摘要、行数与相对路径，目录保留最近 20 个文件。`resultFileMaxRows` 调阈值，`resultFilesEnabled=false` 关闭。
- **目标解析**：v1 用 `connectionId` + `generation`，v2 额外接受 `target`（连接名或 id）。显式目标优先；省略时只有「范围内唯一在线连接」会自动选中，v2 多候选返回 `AMBIGUOUS_TARGET`，v2 写操作则在解析阶段就要求明确目标（`TARGET_REQUIRED`），不按候选顺序猜。
- **未知结果**：写操作中断或回执丢失时标 `unknown`，系统不重放；先读目标核对再决定。

## 3. SQL 第一代（6）

| 工具 | 用途 | 关键参数 | 返回摘要 |
| --- | --- | --- | --- |
| `database_status` | 列已登录 SQL 连接与实时状态；顺带给出下一步可直接套用的参数 | `topic?`（工具名或 `workflow`） | `connections[]`（含 `connectionId` / `generation` / 环境 / 健康）、`next[]`；传 `topic` 时只回那一节用法 |
| `database_import_connections` | 按 `dialect` 批量登记连接主机；不校验、不登录、不收密码，Nacos 不在范围 | `connections[]`（`name`、`dialect`、`host`、`port`、`database`、`oracleMode`、`redisMode`、`sentinelMaster`、`brokers`、`username`、`environment`） | 逐条 `created` / `skipped` 与原因；单次最多 50 条；未给 `environment` 的条目保持 unset（只读）并回 `environmentNote` |
| `database_catalog` | 库 / 表 / 列结构；不要用它查 `information_schema` | `kind` 必填（`schemas` / `tables` / `table`）、`schema`、`table`、`search`、`offset`、`detailScope`（DDL/容量/索引）、`brief` | 目录回执：`columns`、`rows` / `tables`、分项状态；读不到的段落标 `unavailable`，不当空 |
| `database_execute_sql` | 执行 SQL；`action=read` 读工作台当前语句（加 `scope=tabs` 读查询页签）；传 `sql` 就执行 | `sql`、`action=read`、`scope`（`sql` / `tabs`）、`schema`、`publish`（`workbench` / `model`）、`limit`、`taskId`、`expect` | 执行投影（见 §2）、`verdict`（`pass`/`fail`/`unknown`）；读编辑器时回 `text`，空工作台回 `empty` |
| `database_history` | 按 `taskId` 或 `executionId` 回看执行记录与 `verdict`，不重跑 | `taskId`、`executionId`、`limit`（默认 20、最多 50）、`includeResult` | 记录列表或单条记录（含状态、耗时、判定）；`includeResult` 时带结果预览 |
| `database_templates` | 经验库只读：`libraries` / `search` / `get` / `cluster` | `action` 必填、`query`、`connectionId`、`dialect`、`id` | 条目元数据（标题、说明、标签、操作类型、风险）；`get` 回原文。保存与整理只在界面做 |

## 4. SQL 第二代（9，未装配）

下面 9 个只有定义与测试，宿主里调不到（见 §1）。写在这里是为了让「代码里有 33 个名字」这个事实可核对，不被误读成 33 个可用能力。

| 工具 | 用途 | 关键参数 | 返回摘要 |
| --- | --- | --- | --- |
| `db_status` | 列可用目标与 v2 支持的 `kind`，可按来源 / 环境过滤；`topic` 取单项用法 | `target`、`environment`（`sit`/`uat`/`pvt`）、`family`（`sql`/`redis`/`kafka`/`nacos`）、`topic` | `pluginVersion`、`capabilities`（含 `pending`）、`targets[]`（含 `aiWritable`）、`omitted` |
| `db_list` | 按 `kind` 列对象，跨 SQL / Redis / Kafka / Nacos | `kind` 必填、`schema`、`search`、`offset`、`refresh`、`cursor`、`database`、`namespaceId`、`group`、`dataId`、`topic`、`groupId`、`pageNo`、`pageSize` | 与 `database_catalog` 同源的回执；Redis 回 SCAN 游标，Kafka / Nacos 回分页游标 |
| `db_describe` | 看对象属性：表结构、Kafka Topic/Group、Nacos 配置监听者 / 服务实例 | `kind` 必填、`name` 必填、`schema`、`detail`（`full`/`keys`/`indexes`/`definition`/`storage`/`types`/`config`/`time_offsets`/`lag`/`listeners`）、`timestamp`、`topic`、`namespaceId`、`group`、`clusterName`、`pageNo`、`pageSize` | 表结构或对象详情；`kind=table` 不接受跨源参数（`INVALID_ARGUMENTS`） |
| `db_read` | 读内容：表前 N 行、Redis Key、Kafka 单分区、Nacos 配置或历史版本 | `kind` 必填、`name` 必填、`columns`、`orderBy`（只一项）、`limit`（默认 500、上限 500）、`cursor`、`database`、`offset`、`partition`、`from`、`historyId`、`namespaceId`、`group` | 行数据或值；截断时给 `next`（提高 `limit` 或收窄条件），已到上限时 `next` 为空并给 `guidance` |
| `db_execute` | 执行命令：SQL（默认 `kind=command`）或明确 Redis 命令（`kind=redis`，仅 SIT）；不读编辑器、不预演 | `command` 必填、`kind`、`schema`、`publish`、`limit`、`taskId`、`expect` | 同 `database_execute_sql` 的执行投影 + `attempt`；混入 `sql` / `action` / `scope` 直接 `MIXED_PARAMS` |
| `db_editor` | 读当前 SQL 或查询页页签；只读文本，不执行、不登录、不覆盖 | `scope`（`current` / `tabs`）、`target`、`connectionId` | 文本 + `target`；目标离线返回 `TARGET_OFFLINE`，不触发登录 |
| `db_history` | 与 `database_history` 同一份执行记录 | `taskId`、`executionId`、`limit`、`includeResult` | 同上 |
| `db_templates` | 与 `database_templates` 同一个只读经验库 | `action` 必填（`libraries`/`search`/`get`/`cluster`）、`query`、`id`、`dialect` | 条目元数据、原文、`origin`（`connection` / `global`） |
| `db_import` | 与 `database_import_connections` 同一条登记链路 | `connections[]`（按 `dialect` 枚举收窄，含 `tenant`、`cluster`、`tls`、`saslMechanism` 等） | 逐条创建 / 跳过 |

> 注：`db_status` 的 `family` 取值是 `sql` / `redis` / `kafka` / `nacos`，`environment` 取值是 `sit` / `uat` / `pvt`，两者不要混写。

## 5. Redis（3）

| 工具 | 用途 | 关键参数 | 返回摘要 |
| --- | --- | --- | --- |
| `redis_status` | 列 Redis 连接，给 `connectionId` / `generation` | 无 | `connections[]`、`next[]` |
| `redis_key` | `action=scan` 用 SCAN 游标列 Key（可能空页或重复）；`action=read` 读单键类型、TTL、分页值 | `action` 必填、`key`、`cursor`（scan 从 0 开始）、`match`（默认 `*`）、`offset` | Key 列表 + 游标，或类型 / TTL / 值 |
| `redis_execute` | 任意单条命令，含 `FLUSHALL`/`EVAL`/`CONFIG` | `command` 必填 | 命令回执；仅 SIT，UAT/PVT 走结构化读取工具。`DSH_REDIS_COMMAND_BLACKLIST` 默认空，账号权限另由 Redis ACL 决定 |

## 6. Kafka（10）

| 工具 | 用途 | 关键参数 | 返回摘要 |
| --- | --- | --- | --- |
| `kafka_status` | 列 Kafka 连接 | 无 | `connections[]` |
| `kafka_topics` | `list` 搜索分页；`describe` 分区 / Leader / 水位 / 副本；`config` 保留与压缩配置；`time_offsets` 按时间戳定位 offset；`groups` 反查消费组 | `action` 必填、`topic`、`search`、`cursor`、`timestamp` | 名称页 / 分区表 / 配置项 / 时间对应位点 / 消费组列表 |
| `kafka_peek` | 限量读单 Topic 单分区，用临时组，不提交业务位点 | `topic`、`partition`、`from`（`BEGINNING`/`LATEST`/`OFFSET`）、`offset`（字符串）、`limit` | 消息列表与位点；接管编辑器后会拒绝 |
| `kafka_groups` | `list` 搜索；`status` 单组状态与成员；`topics` 关联 Topic；`lag` 分区积压 | `action` 必填、`groupId`、`topic` | 组列表 / 成员 / 关联 Topic / 逐分区 lag |
| `kafka_scan` | 跨最多 8 个分区有界扫描，按 `key` / `header` 精确匹配 | `topic`、`partitions[]`、`offsets` 或 `timestamp`、`key`、`header` | 命中消息、续读位置、是否扫完 |
| `kafka_produce` | 发单条消息 | `topic`、`value`、`key`、`headers`、`partition` | 位点回执；仅 SIT；`value`/`key` 可传文本或 `{base64}`；结果未知时先核对，不重试 |
| `kafka_produce_batch` | 顺序发最多 10 条 | `topic`、`messages[]` | 逐条回执，部分成功如实列出 |
| `kafka_tombstone` | 向 compact Topic 发非空 Key 的 null Value 墓碑 | `topic`、`key`、`partition` | 位点回执；仅 SIT；压缩异步发生 |
| `kafka_create_topic` | 建 `dsh-test-` 前缀测试 Topic | `topic`、`partitions`、`replicationFactor`、`cleanupPolicy` | 创建结果；仅 SIT |
| `kafka_set_group_offsets` | 调整无运行成员消费组的位点，校验旧值并回读 | `groupId`、`topic`、`expected`、`offsets` 或 `timestamp` | 调整前后的位点对照；仅 SIT |

## 7. Nacos（5）

| 工具 | 用途 | 关键参数 | 返回摘要 |
| --- | --- | --- | --- |
| `nacos_status` | 列 Nacos 连接 | 无 | `connections[]` |
| `nacos_namespaces` | 列 Namespace | `namespaceId` 等 | Namespace 列表 |
| `nacos_config` | `search` 分页搜；`get` 读配置与 MD5（正文脱敏）；`history` 历史列表或详情；`listeners` 监听者 | `action` 必填、`namespaceId`、`group`、`dataId`、`historyId`、`pageNo`、`pageSize` | 配置列表 / 配置正文与 MD5 / 历史条目 / 监听者 |
| `nacos_config_write` | `preview` 生成脱敏差异并签发 `previewToken`；`publish` 发布已预览的新增或修改；`delete` 删除已预览配置 | `action` 必填、`namespaceId`、`group`、`dataId`、`kind`、`type`、`content`、`edits`、`expectedMd5`、`previewToken` | 差异与令牌 / 发布结果；仅 SIT，预览令牌 + MD5 双门 |
| `nacos_services` | `search` 分页搜服务；`detail` 读服务详情与单集群实例 | `action` 必填、`namespaceId`、`group`、`serviceName`、`clusterName` | 服务列表 / 服务详情与实例页 |

## 8. 不是工具的 9 个名字

下面 9 个名字出现在旧文档、旧提示词或口语里，但它们**不是工具**，模型工具列表里没有：

`database_list_connections`、`database_list_schemas`、`database_search_tables`、`database_describe_table`、`database_query_readonly`、`database_explain_plan`、`database_search_templates`、`database_get_template`、`database_read_collab`。

它们是 `database_status` 的 `topic` 取值（`ALIASES` 表在 `src/host/ai-tool-guides.ts:42`），传进去只会拿回某节用法文本，分别映射到 `database_status` / `database_catalog` / `database_execute_sql` / `database_templates`。`DATABASE_GUIDE_TOPICS` 本身只有 6 项：`workflow` 与 5 个工具名。

## 9. 也不属于 AI 工具

- `/plugins/database/*`（`connections`、`window`、`window-open`、`window-return`）是给页面用的 HTTP 路由，模型看不到。
- `sqlite-pick` 是宿主文件框动作，不是工具。SQLite 走 `database_*` / `db_*`，没有独立工具。

## 10. 自己核对数量

```sh
grep -rn "name: '" src/host/ai-tools.ts src/host/ai-tools-v2.ts src/host/redis-ai-tools.ts \
  src/host/data-sources/kafka/ai-tools.ts src/host/data-sources/nacos/ai-tools.ts \
  src/host/ai-tools-v2-dedicated.ts
```

33 行的构成：`ai-tools.ts` 6（第一代）、`ai-tools-v2.ts` 9（第二代）、`redis-ai-tools.ts` 3、`kafka/ai-tools.ts` 10、`nacos/ai-tools.ts` 5。`ai-tools-v2-dedicated.ts` 里的 6 个（`kafka_scan`、`kafka_produce`、`kafka_tombstone`、`kafka_create_topic`、`kafka_set_group_offsets`、`nacos_config_write`）与 `kafka/ai-tools.ts`、`nacos/ai-tools.ts` 重名，已经计入后两组，不要重复计数；这 6 个名字的**实际注册发生在 v1 模块里**，不在 `ai-tools-v2-dedicated.ts`。

运行时实际注册 24 个：`ai-tools.ts` 6 + `redis-ai-tools.ts` 3 + `kafka/ai-tools.ts` 10 + `nacos/ai-tools.ts` 5。`ai-tools-v2.ts` 的 9 个不在其中，判断依据是「`registerV2CandidateTools` 有没有被 `src/` 调用」，只数 `name:` 字符串会得到 33。

## 11. 已知问题

- **9 个 `db_*` 有实现、有测试、没接线**。`registerV2CandidateTools`（`src/host/ai-tools-v2.ts:448`）在 `src/` 内零调用，只有 `test/ai-v2-*.test.mjs` 调它，所以宿主里调不到这 9 个名字。文档若按 33 个对外描述，就是承诺了并不存在的能力。
- 第一代的 `database_execute_sql` 一具三义（执行 / 读工作台 / 读页签），且「带 `sql` 就执行」——解释语句时误传 `sql` 会真的跑一遍。第二代的 `db_execute` 用 `MIXED_PARAMS` 把这条歧义挡住，但那套实现尚未对外生效。
- `database_status` 与 `database_catalog kind=schemas` 都在回答「有哪些库」，回执字段不同。
- Kafka 一族 10 个里 5 个是写，全部 SIT 限定；UAT/PVT 会话里它们只是库存，调了也会被拒。
