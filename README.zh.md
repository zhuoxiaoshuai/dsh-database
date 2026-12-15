# DSH Database

[![MIT](https://img.shields.io/badge/license-MIT-0B7285?style=flat-square)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-Web-5B4CF0?style=flat-square)](cordis.patch.yml)
[![stars](https://img.shields.io/github/stars/zhuoxiaoshuai/dsh-database?style=flat-square)](https://github.com/zhuoxiaoshuai/dsh-database)

在 DeepSeek Harness 会话右侧打开数据库工作台，连 MySQL、Oracle、Redis 和 Kafka，浏览对象、执行查询，AI 可以在同一份查询里协作。四类数据源共用查询、AI Query、历史和经验库入口，各自的语法与权限规则保持不变。

[English](README.md) · [安装](#安装) · [首次使用](#首次使用) · [能力与边界](#能力与边界) · [排障](#排障) · [开发与文档](#开发与文档)

![工作台](docs/screenshots/workbench.png)

截图里的库名、表名是测试数据。

## 安装

前置条件：Node.js 24 或以上；可用的 `dsh` 命令和 DSH 宿主。

从 [Releases](https://github.com/zhuoxiaoshuai/dsh-database/releases/latest) 下载最新的 tgz。文件名自带版本号，安装时用下载到的文件名：

```sh
dsh plugin --profile web add ./dsh-database-<版本>.tgz
```

装完重启 `dsh web`。会话右侧栏出现「数据库」页签，点开左侧是「我的连接」，就装好了。

git 仓库里没有 `lib/`，不要用 `github:` 安装。已经克隆了仓库也可以在本地打包，`npm pack` 会自动构建：

```sh
npm ci --legacy-peer-deps
npm pack
dsh plugin --profile web add ./dsh-database-<版本>.tgz
```

桌面版的 PATH 里没有 `dsh`。从托盘打开 **DSH 终端**，把 profile 换成 `desktop`：

```sh
dsh plugin --profile desktop add ./dsh-database-<版本>.tgz
```

插件是同一份，只是 profile 不同。`--profile web` 不会装进桌面应用。

卸载：

```sh
dsh plugin --profile web remove dsh-database
```

不要把手写的 `cordis.patch.yml` 抄进 profile。

## 首次使用

1. 打开会话右侧的「数据库」页签。
2. 点「我的连接」旁的 **＋**（新建连接），选数据源，填地址、账号和目标库／Service Name／DB 或 Broker 列表，选 SIT、UAT 或 PVT（集成测试／用户验收／生产验证）。
3. 点「测试连接」检查配置，再点「连接」。测试成功本身不会把连接加入列表。
4. SQL 先选目标库／Schema，在查询页执行 MySQL 的 `SELECT 1;` 或 Oracle 的 `SELECT 1 FROM DUAL;`；Redis 执行 `PING`；Kafka 执行 `TOPICS`。
5. 需要 AI 协作时打开 **AI Query**，在对话里说明连接、目标和任务，例如“查看当前 SQL，解释它的作用”。执行前核对当前目标与权限。

SIT／UAT／PVT 是连接上的环境档位：SIT 是集成测试环境，UAT 是用户验收，PVT 是生产验证。AI 写操作只在 SIT 开放；人工 SQL 在三种环境都按账号权限执行。

## 能力与边界

| 能力 | 能做什么 | 不做什么 |
| --- | --- | --- |
| 连接与环境 | 四类数据源共用一套连接和对象浏览。导入连接时 `dev`／`test` 归 SIT、`staging` 归 UAT、`prod` 归 PVT，未知写法按 UAT 处理 | 不自动阻止人工写入。需要禁写请用只读数据库账号或 Redis ACL |
| 查询 | 多查询与对象页签、SQL 批量、执行计划、查询历史，筛选、排序和分页在库端完成 | 不把人工查询结果自动发给模型。只有 SIT 的 AI 查询按原值返回 |
| 经验库 | 保存、检索、复用、归档 SQL 与 Redis 经验；完全相同的文本会合并到已有经验 | 不执行保存的文本。执行仍走当前连接与权限策略 |
| AI Query | 人和模型共编同一份 SQL：接管后 AI 不能覆盖文本，归还后模型继续 | 不跨会话共享编辑器内容。重连会让旧请求与执行目标失效 |
| 网格维护与 DDL | 参数化改数、结构化 DDL，先预览、再人工确认 | 不静默重放「未知」写入；DDL 不是整段事务，某步失败就停 |
| Kafka | Topic／消费组、分区与 Lag、Topic 配置、有界消息检索；SIT 可发布、建测试 Topic、调整位点 | 不原地修改已有消息；不支持 Kerberos、OAuth、客户端证书 |
| 凭据 | 密码默认只在 Host 内存；Windows 可选「记住密码」，用当前用户 DPAPI 加密，细节见 [SECURITY.md](SECURITY.md) | 不在页面保存明文密码，也不把密码交给 AI 工具 |

### 权限与写操作

在 AI Query 中输入，或点击「接管」，会切换为用户控制，此时 AI 不能覆盖文本。编辑完成后点击「归还 AI」，让模型继续协作。普通查询页与 AI Query 是不同入口。

| 操作 | SIT | UAT／PVT |
| --- | --- | --- |
| 人工普通 SQL／接管后的共编 SQL | 读取及 DML，按账号权限自动提交 | 读取及 DML，按账号权限自动提交 |
| AI SQL | 读取及 DML | 只读 |
| 网格改数／结构化 DDL | 人工预览与确认后执行 | 禁用 |
| 人工 Redis 命令台 | 按 ACL 和命令校验执行 | 按 ACL 和命令校验执行 |
| AI Redis | 结构化读取及 `redis_execute` | 结构化读取；禁用 `redis_execute` |
| Kafka 读取 | 支持 | 支持 |
| Kafka 写操作 | 人工确认或 AI 工具执行，仍受 Broker 权限限制 | 禁用 |

**UAT／PVT 不会阻止人工 SQL 或人工 Redis 命令写入。** 需要禁止写入时，请使用只读数据库账号或 Redis ACL。SIT 的 AI SQL 查询结果按原值返回给模型；普通人工查询不会因此自动发送结果给模型。

写操作中断或丢失回执时，结果可能标为「未知」：数据可能已经写入。先核对实际状态，再决定下一步；系统不会自动重放未知写入。重连会使旧请求与执行目标失效。

### MySQL

![MySQL 结果](docs/screenshots/mysql-results.png)

驱动是 mysql2，默认端口 3306。对象树按库 → 表 → 列展开。标识符用反引号，分页用 `LIMIT` / `OFFSET`。`mysql`、`information_schema`、`performance_schema`、`sys` 会留在树上。

```sql
SELECT 9007199254740993 AS id;
```

账号有权限时，目录里能看到字段、索引、约束和 `SHOW CREATE`。没有权限时会写出原因，而不是空白失败。

查询的筛选、排序和分页在库端完成。默认返回 100 行，上限 500 行或 1 MiB。取消查询不会断开这次登录。SQL 驱动的查询时限是 25 秒，Host 的查询期限是 32 秒；维护和各数据源另有时限，见[超时配置](src/host/request-timeouts.mjs)。

网格改数走参数化语句：先预览，确认一次，并按主键核对原记录。发生冲突会回滚，草稿还留着。

DDL 最多 20 步，审批有效期 5 分钟。破坏性操作要在窗口里填写表名。某一步失败就停，不会把整段 DDL 当成一次事务回滚。

`database_execute_sql` 最多执行 8 条语句，每条最多 100 行；UAT／PVT 只读，SIT 可执行 DML。整批先做静态校验，再顺序执行，第一条出错后停止。已提交语句不会因后续失败自动回滚。

BIGINT 在驱动里就会以字符串返回。二进制单元格显示可读 UTF-8 文本或十六进制字节（BIT 显示二进制位），二进制列在网格中保持只读。

### Oracle

![Oracle 目录](docs/screenshots/oracle-catalog.png)

SQL 页面和 MySQL 相同。对象按 Schema 组织；未加双引号的 SQL 标识符按 Oracle 规则转为大写，加双引号时保留大小写。如果存在与用户名同名的 Schema，默认进入那个 Schema。标识符用双引号；分页用 `OFFSET … ROWS FETCH FIRST … ROWS ONLY`；执行计划用 `EXPLAIN PLAN FOR`。q-quote 可以使用，`#` 注释不行。

驱动是 oracledb Thin，默认端口 1521，连接表单支持 Service Name 和 SID；SID 实连验收仍为 `NOT_RUN`。NUMBER 和时间类型按 STRING 取出。视图和同义词只能看元数据。查询如果带 LOB 列会失败。

### Redis

![Redis Key](docs/screenshots/redis-keys.png)

对象树按 DB → Key 展开。SCAN 分页可能出现空页或重复，游标还没结束时界面会标明。

```text
PING
```

支持单机、一台哨兵，或一个集群种子节点。ACL、TLS、自定义 CA 都是可选的。哨兵只填一个地址，用户名和密码在哨兵与 Redis 之间共用。集群模式下，主机字段是种子节点，DB 只能是 0。

Key 浏览和命令台用的不是同一条连接。命令台执行一条 CLI 写法的命令后就会关闭。在命令台里执行 `SELECT` 或 `MULTI`，不会改左边的树。

人工命令台在 SIT／UAT／PVT 均可执行命令；AI 的 `redis_execute` 仅在 SIT 可用，其他环境使用结构化读取工具。`DSH_REDIS_COMMAND_BLACKLIST` 默认是空的，实际限制仍看 Redis ACL。

### Kafka

![Kafka Topic](docs/screenshots/kafka-topic.png)

支持 Topic／消费组搜索与分页、分区和 Lag 查看、Topic 配置、按时间定位和有界消息检索。PEEK 使用临时消费组且不提交业务消费位点。

```text
TOPICS SEARCH "orders"
GROUP "billing" TOPIC "orders"
PEEK "orders" PARTITION 0 FROM LATEST LIMIT 20
```

把示例中的 Topic 和消费组替换为实际名称。SIT 可发布单条／限量批量消息、重发完整消息、发布 compact 墓碑、创建 `dsh-test-` Topic，以及调整无运行成员消费组的位点；已有消息不能原地修改。

支持无认证、TLS＋CA、PLAIN、SCRAM-SHA-256／512；不支持 Kerberos、OAuth 或客户端证书。完整命令、字节与结果上限、确认及未知回执处理见 [Kafka 使用指南](docs/datasource/kafka.md)。

### AI 工具

`database_status` 不传 topic 时返回已登录连接，以及带 `connectionId`、`generation` 的下一步参数。传 topic 才加载某一节用法。缺连接或 generation 过期时，工具返回当前连接列表。该数据源只有一条已登录连接时，可以省略 `connectionId` 和 `generation`。

`kafka_scan` 与 `kafka_set_group_offsets` 的 `spec`、`kafka_produce` 的 `headers` 是对象，`kafka_produce_batch` 的 `messages` 是数组。`kafka_peek` 的 `from` 取 `BEGINNING`、`LATEST` 或 `OFFSET`。

<details>
<summary>展开工具参考</summary>

| 工具 | 说明 |
| --- | --- |
| `database_status` | 已登录连接，以及可直接套用的下一步参数。传 topic 只返回那一节用法 |
| `database_catalog` | `schemas` / `tables` / `table`。不要用 SQL 去查 `information_schema` |
| `database_execute_sql` | `action=read` 读取当前 AI Query 文本；带上 `sql` 则执行；UAT／PVT 只读，SIT 可写 |
| `database_templates` | 保存和搜索文本，不会执行 |
| `database_read_collab` | 当前打开的查询页签 |
| `database_import_connections` | 登记主机，不接收密码 |
| `redis_status` `redis_keys` `redis_value` | SCAN、类型、TTL、值 |
| `redis_execute` | 仅 SIT，一次一条命令 |
| `kafka_status` `kafka_topics` `kafka_describe` | Topic、分区、水位 |
| `kafka_peek` | peek 一个分区。`from` 为 `BEGINNING`、`LATEST` 或 `OFFSET`。接管编辑器后会拒绝 |
| `kafka_groups` `kafka_group` | 搜索／分页消费组，查看状态和成员 |
| `kafka_group_topics` `kafka_group_topic` | 分页关联 Topic，查看提交位置和 Lag |
| `kafka_topic_config` `kafka_time_offsets` `kafka_scan` | Topic 配置、按时间定位和有界跨分区检索。`kafka_scan` 的 `spec` 是对象 |
| `kafka_produce` `kafka_produce_batch` `kafka_tombstone` | SIT 单条／批量发布及 compact 墓碑。`headers` 是对象，`messages` 是数组 |
| `kafka_create_topic` `kafka_set_group_offsets` | SIT 创建测试 Topic、调整无运行成员消费组位点 |

</details>

## 排障

| 现象 | 处理 |
| --- | --- |
| 插件装了但右侧栏没有「数据库」 | 重启安装时选的那个 profile 再刷新页面，`--profile web` 和 `--profile desktop` 不能互相替代。检查旧版 remote-exec 是否还带数据库页面，两份插件会争 `/plugins/database/connections` |
| 桌面版提示找不到 `dsh` | 从托盘打开 DSH 终端再执行 |
| AI 改不动或执行不了当前 SQL | 看点的是「接管」还是「归还 AI」：接管时 AI 不能覆盖文本。重连后刷新连接状态 |
| 写入显示「未知」 | 数据可能已经写入。先回读目标确认实际变化，再决定是否重做；系统不会自动重试 |

## 开发与文档

需要 Node.js 24 或以上。在仓库目录安装依赖并检查：

```sh
npm ci --legacy-peer-deps
npm run check
npm run test:package-closure
```

`check` 包含 Host／Client 类型检查、单元测试及构建；包闭包检查另行验证运行时文件。数据库实连与浏览器验收单独运行：

| 命令 | 前提与范围 |
| --- | --- |
| `npm run test:sql-workspace` | Microsoft Edge；MySQL／Oracle 客户端受控桥接验收 |
| `npm run test:workspace-races` | Microsoft Edge；共编保存、控制与目标切换竞态 |
| `npm run test:execution-boundary` | Microsoft Edge；执行边界与网格值语义的受控验收 |
| `npm run test:mysql`／`test:oracle` | Docker Linux Engine；创建独占临时数据库并清理，不代表 Oracle 19c／SID 验收 |
| `npm run test:redis` | Docker、OpenSSL；临时 Redis 普通与 TLS 验收，OpenSSL 可通过 `DSH_OPENSSL` 指定 |
| `npm run test:kafka` | Docker、OpenSSL；隔离 Broker 验收 |
| `npm run test:host` | Harness 安装目录（`DSH_DESKTOP_APP`）和 Chrome（可用 `DSH_TEST_BROWSER` 指定其他支持的浏览器）；在临时 profile 中安装并启动 Web 宿主 |

Windows PowerShell 的宿主验收示例：

```powershell
$env:DSH_DESKTOP_APP = 'C:\path\to\DeepSeek Harness'
npm run test:host
# 按需启用实连检查；数据库测试需要 Docker
$env:DSH_TEST_DATABASES = '1'
$env:DSH_TEST_REDIS = '1'
$env:DSH_TEST_KAFKA = '1'
npm run test:host
```

POSIX Shell 使用 `DSH_DESKTOP_APP="/path/to/install" npm run test:host`。测试结果写入 `artifacts/`；受控桥接、隔离实连和安装宿主验收分别记录。`test:host` 不代表真实 Desktop 界面或模型调用已验收。

### 验收记录

驱动版本见 [package.json](package.json)。历史验证涉及多个 Harness 版本、MySQL 8.x、Oracle Free 23／19c Service、Redis 和 Kafka 测试实例；这些记录不自动覆盖后续源码或所有认证组合。

| 记录 | 验证范围与边界 |
| --- | --- |
| [执行边界修复（2026-10-05）](docs/plans/execution-boundary-implementation.md) | 记录类型检查、单测、受控浏览器、构建与包闭包通过；最终四源实连重跑、Oracle 19c／SID、安装版 Desktop、真实模型为 `NOT_RUN` |
| [Kafka 排障扩展（2026-10-04～05）](docs/plans/kafka-repair-implementation.md) | 记录受控回归与阶段隔离实连；最终代码实连重跑及安装／模型验收为 `NOT_RUN` |
| [历史安装与数据源验收](docs/data-source-foundation-progress.md) | 查看当时安装版本、环境与覆盖范围 |

记录只证明当时的版本与覆盖范围；当前源码的验证状态要结合对应构建和实际报告确认。

### 文档与反馈

- [文档索引](docs/README.md)、[架构说明](docs/data-source-architecture.md)、[数据源接入指南](docs/data-source-onboarding.md)
- [Kafka 使用指南](docs/datasource/kafka.md)、[实施记录索引](docs/plans/README.md)
- [Issues](https://github.com/zhuoxiaoshuai/dsh-database/issues)、[安全说明](SECURITY.md)

## 许可证

[MIT](LICENSE)
