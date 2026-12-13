# AI 工具清单（dsh-db-suite 1.0.28）

按注册面统计：**24 个工具**，分四族——SQL 6、Redis 3、Kafka 10、Nacos 5。全部由 `ctx.tools.register` 注册，模型看到的就是这 24 个名字。

环境边界统一：SIT 可写（DDL/DML 直接执行）；UAT / PVT 对 AI 一律只读。Redis 任意命令、Kafka 发布与位点、Nacos 写配置，都限 SIT。连接 id 与 generation 在唯一已登录连接时可省略。

## SQL（6）

| 工具 | 功能 | 关键参数 | 备注 |
|---|---|---|---|
| `database_status` | 列已登录 SQL 连接与实时状态；`topic` 可取工具/workflow 指引 | `topic?` | 每轮被优先调用，10 次/10 轮 |
| `database_import_connections` | 按 dialect 批量登记连接主机；不校验、不登录、不收密码，Nacos 不在范围 | `connections[]` | 冷门，本轮零调用 |
| `database_catalog` | 库/表/列结构；`kind=schemas\|tables\|table`，`search` 模糊，`detailScope` 选 DDL/容量/索引，`brief` 控制详略 | `kind`必填、`schema`、`table`、`search`、`offset`、`detailScope`、`brief` | 本轮 46 次调用，绝对主力 |
| `database_execute_sql` | 执行 SQL；`action=read` 读工作台当前语句，`scope=tabs` 读查询页签；`publish` 决定结果发工作台还是只回模型；`expect` 给最小判据 | `sql`、`action`、`scope`、`schema`、`publish`、`limit`、`taskId`、`expect` | 一具三义；"带 sql 就执行"是事故点 |
| `database_history` | 按 taskId 或 executionId 回看执行记录与 verdict，不重跑 | `taskId`、`executionId`、`limit`、`includeResult` | 本轮 2 次 |
| `database_templates` | 经验库只读：`libraries`/`search`/`get`/`cluster` | `action`必填、`query`、`connectionId`、`dialect`、`id` | 保存与整理只在界面做 |

## Redis（3）

| 工具 | 功能 | 关键参数 | 边界 |
|---|---|---|---|
| `redis_status` | 列 Redis 连接，给 connectionId/generation | — | 读 |
| `redis_key` | `scan` 用 SCAN 游标列 Key（可能空页/重复）；`read` 读单键类型、TTL、分页值 | `action`必填、`key`、`cursor`、`match`、`offset` | 读 |
| `redis_execute` | 任意单条命令，含 FLUSHALL/EVAL/CONFIG | `command`必填 | 仅 SIT；黑名单只在管理员配置 `DSH_REDIS_COMMAND_BLACKLIST` 时生效 |

## Kafka（10）

| 工具 | 功能 | 关键参数 | 边界 |
|---|---|---|---|
| `kafka_status` | 列 Kafka 连接 | — | 读 |
| `kafka_topics` | `list` 搜索分页；`describe` 分区/Leader/水位/副本；`config` 保留与压缩配置；`time_offsets` 按时间戳定位 offset；`groups` 反查消费组 | `action`必填、`topic`、`search`、`cursor`、`timestamp` | 读 |
| `kafka_peek` | 限量读单 Topic 单分区，不提交业务位点 | `topic`、`partition`、`from`、`offset`、`limit` | 读 |
| `kafka_groups` | `list` 搜索；`status` 单组状态与成员；`topics` 关联 Topic；`lag` 分区积压 | `action`必填、`groupId`、`topic` | 读 |
| `kafka_scan` | 跨最多 8 个分区有界扫描，按 key/header 精确匹配，返回续读位置与完整性 | `topic`、`partitions[]`、`offsets`\|`timestamp`、`key`、`header` | 读 |
| `kafka_produce` | 发单条消息，结果未知时先核对，不重试 | `topic`、`value`、`key`、`headers`、`partition` | 仅 SIT |
| `kafka_produce_batch` | 顺序发最多 10 条，部分成功逐条回执 | `topic`、`messages[]` | 仅 SIT |
| `kafka_tombstone` | 向 compact Topic 发非空 Key 的 null Value 墓碑 | `topic`、`key`、`partition` | 仅 SIT |
| `kafka_create_topic` | 建 `dsh-test-` 前缀测试 Topic | `topic`、`partitions`、`replicationFactor`、`cleanupPolicy` | 仅 SIT |
| `kafka_set_group_offsets` | 调整无运行成员消费组的位点，校验旧值并回读 | `groupId`、`topic`、`expected`、`offsets`\|`timestamp` | 仅 SIT |

## Nacos（5）

| 工具 | 功能 | 关键参数 | 边界 |
|---|---|---|---|
| `nacos_status` | 列 Nacos 连接 | — | 读 |
| `nacos_namespaces` | 列 Namespace | `namespaceId` 等 | 读 |
| `nacos_config` | `search` 分页搜；`get` 读配置与 MD5（正文脱敏）；`history` 历史列表或详情；`listeners` 监听者 | `action`必填、`namespaceId`、`group`、`dataId`、`historyId`、`pageNo/pageSize` | 读 |
| `nacos_config_write` | `preview` 生成脱敏差异并签发 previewToken；`publish` 发布已预览的新增/修改；`delete` 删除已预览配置 | `action`必填、`kind`、`type`、`content`、`edits`、`expectedMd5`、`previewToken` | 仅 SIT；预览令牌 + MD5 双门 |
| `nacos_services` | `search` 分页搜服务；`detail` 读服务详情与单集群实例 | `action`必填、`namespaceId`、`group`、`serviceName`、`clusterName` | 读 |

## 不属于 AI 工具的部分

`/plugins/database/*`（connections、window、window-open、window-return）是给页面用的路由，模型看不到；`sqlite-pick` 是宿主文件框动作，也不是工具。SQLite 走 `database_*`，没有独立工具。

## 观察

- 本轮 81 次调用只覆盖 4 个：`status`、`catalog`、`execute_sql`、`history`。其余 20 个零调用。
- `database_execute_sql` 承担三种语义（执行 / 读工作台 / 读页签），且传 `sql` 即执行——解释语句时误触发就出在这。
- `status` 与 `catalog kind=schemas` 都在回答"有哪些库"。
- Kafka 一族 10 个里 5 个是写，全部 SIT 限定；在 UAT 会话里属于只增口述风险的库存。
