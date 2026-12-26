# AI 工具清单

> 工具面固定为 v2，共 **17 个工具**（11 个 `db_*` 公共入口 + 6 个专属入口）。`GET /plugins/database/status` 返回已注册工具全集（`aiToolNames`）。

环境边界统一：SIT 可写（DDL/DML 直接执行）；UAT / PVT / 未设置对 AI 一律只读。连接级只读锁拦截所有写入。Kafka 与 Nacos 写工具仅 SIT。除写操作必须显式指定目标外，只有一个候选时可省略连接 id 与 generation（离线但已保存密码会自动重连）；多候选返回 `AMBIGUOUS_TARGET` 或 `TARGET_REQUIRED`。

## 工具面（17）

### 公共入口（11）

| 工具 | 功能 | 关键参数 | 备注 |
| --- | --- | --- | --- |
| `db_status` | 列出可选目标与 v2 能力，可按 target/query/folder/environment/family 过滤；`topic` 取单项用法；不查业务数据 | `target`、`query`、`folder`、`includeFolders`、`environment`、`family`、`topic` | 只筛连接，不列对象，不登录离线连接；返回 `live` 与 `hasPassword`（离线且有保存密码时 AI 会自动重连） |
| `db_list` | 列对象：SQL=`schema`/`table`；Redis=`key`；Kafka=`topic`/`group`；Nacos=`namespace`/`config`/`config_version`/`service`；表搜索支持 `target:"auto"` 跨在线 SQL 目标一次查完 | `kind`必填、`target`、`connectionId`、`generation`、`environment`、`schema`、`search`、`offset`、`refresh`、`cursor`、`database`、`namespaceId`、`group`、`dataId`、`serviceName`、`topic`、`groupId`、`pageNo`、`pageSize` | 看结构用 `db_describe` |
| `db_describe` | 看对象属性：SQL=`table`；Kafka=`topic`/`group`；Nacos=`config`/`service` | `kind`必填、`name`必填、`schema`、`detail`、`timestamp`、`topic`、`namespaceId`、`group`、`clusterName`、`pageNo`、`pageSize`、`refresh` | SQL 的 `detail` 取 `full`/`keys`/`indexes`/`definition`/`storage`/`types` |
| `db_read` | 读内容：SQL=`table` 读前 N 行；Redis=`key`；Kafka=`topic` 读单分区；Nacos=`config`/`config_version` | `kind`必填、`name`必填、`schema`、`columns`、`orderBy`、`limit`、`cursor`、`database`、`offset`、`partition`、`from`、`historyId`、`namespaceId`、`group` | SQL `limit` 默认 500、上限 500；跨分区找 Kafka 消息用 `kafka_scan` |
| `db_execute` | 执行命令：`kind=command`（默认）执行 SQL；`kind=redis` 执行明确 Redis 命令（仅 SIT） | `command`必填、`kind`、`schema`、`publish`、`limit`、`taskId`、`expect` | SQL 可多语句（首错停止）；`publish=model` 只回模型、`workbench` 发布到工作台；参数名固定为 `command`，不接受 `sql`/`action`/`scope` |
| `db_editor` | 读当前 SQL（`scope=current`，默认）或查询页页签（`scope=tabs`） | `scope`、`target`、`connectionId`、`generation`、`environment` | 只读文本：不执行、不登录、不覆盖文档；不接受 `sql`/`command` |
| `db_history` | 按 `taskId` 或 `executionId` 回看执行记录（含 verdict），不重跑 | `taskId`、`executionId`、`limit`、`includeResult` | `limit` 默认 20、最多 50 |
| `db_templates` | 经验库只读：`libraries` / `search` / `get` / `cluster` | `action`必填、`target`、`connectionId`、`generation`、`environment`、`query`、`id`、`dialect` | 保存与整理只在经验页做；Nacos 没有经验库 |
| `db_import` | 按 dialect 枚举登记连接主机，不校验连通性、不登录、不收密码（支持 MySQL/Oracle/PostgreSQL/SQL Server/OceanBase/Redis/Kafka/Nacos） | `connections[]`（`dialect`、`host`、`port`、`database`、`tenant`、`cluster`、`oracleMode`、`redisMode`、`brokers`、`tls`、`saslMechanism`、`sentinelMaster`、`username`、`protocol`、`contextPath`、`sslmode`、`instanceName`、`authentication`、`domain`、`encrypt`、`trustServerCertificate` 等） | 只登记主机；登记的连接固定为未设置，不接受调用方环境标签 |
| `db_help` | 回答「插件能做什么 / 某项功能怎么操作」：省略参数返回能力概览 + 当前工具目录 + 主题列表；`topic` 取单主题（23 个主题覆盖快速上手、连接、导入、文件夹、数据源、对象、网格、SQL、结构维护、历史与经验库、导入导出、图表与 ER、Redis / Kafka / Nacos、环境权限、安全、聊天面板、AI 工具、工作集、限额、FAQ）；`query` 按关键词匹配 | `topic`、`query`（均可省略） | 不访问数据库、不登录连接；未知 topic 返回 `UNKNOWN_TOPIC`（带 `topics`）；不靠提示词注入能力清单；与客户手册 `docs/操作手册.md` 同步维护 |
| `db_memory` | 管理数据库助手长期记忆：`remember` 记住长期偏好 / 口径 / 环境约束，`forget` 删除单条，`list` 查看现状；每条新对话自动注入（最多 30 条、单条 200 字、注入上限 1500 字） | `action`必填（`remember` \| `forget` \| `list`）；`remember` / `forget` 必填 `key`（`[A-Za-z0-9_.-]{1,40}`）；`remember` 必填 `text`（1–200 字） | 不访问数据库、不登录连接；密码 / Token / 连接串等凭据硬拦不入库；同 key 覆盖更新，超过 30 条淘汰最久未更新的一条 |

### 专属入口（6）

| 工具 | 功能 | 关键参数 | 边界 |
| --- | --- | --- | --- |
| `kafka_scan` | 跨最多 8 个分区有界扫描，按 key/header 精确匹配；返回续读位置与完整性 | `topic`必填、`partitions[]`必填、`offsets`\|`timestamp` 二选一、`key`、`header` | 只读 |
| `kafka_produce` | 发布消息：`value` 单条，或 `messages` 批量 1～10 条（严格二选一） | `topic`必填、`value`\|`messages`、`key`、`headers`、`partition` | 仅 SIT；结果未知时先核对，不重试 |
| `kafka_tombstone` | 向 compact Topic 发布非空 Key 的 null Value 墓碑 | `topic`必填、`key`必填、`partition` | 仅 SIT |
| `kafka_create_topic` | 创建 `dsh-test-` 前缀的测试 Topic | `topic`必填、`partitions`必填、`replicationFactor`必填、`cleanupPolicy`必填 | 仅 SIT |
| `kafka_set_group_offsets` | 调整无运行成员消费组的位点，校验旧值并回读 | `groupId`必填、`topic`必填、`expected`必填、`offsets`\|`timestamp` 二选一、`partitions` | 仅 SIT |
| `nacos_config_write` | 配置写：`preview` 出差异与 token；敏感字段或 `text` 需带 `unmask:true`；`publish`/`delete` | `action`必填、`namespaceId`必填、`group`必填、`dataId`必填、`kind`、`type`、`content`、`edits`、`expectedMd5`、`previewToken`、`unmask` | SIT 直接执行（可选 confirmSitWrites）；UAT 逐次人工授权；PVT / 未设置拒绝写；预览令牌 + MD5 双门 |

专属入口同样接受 `target`/`connectionId`/`generation`/`environment`；写操作必须显式指定目标。

## 不属于 AI 工具的部分

`/plugins/database/*`（connections、window、window-open、window-return）是给页面用的路由，模型看不到；`sqlite-pick` 是宿主文件框动作，也不是工具。SQLite 走 `db_*` 工具，没有独立工具。