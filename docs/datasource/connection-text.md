# 快速填写数据库连接

选好数据源后，在弹窗最上方的「导入命令」粘贴内容并点「解析填入」，补齐提示字段再测试连接。连接右键的「复制导入命令」是同一个格式的导出侧：复制出来的文本可以直接粘回这里。SQLite 是文件型连接，没有可解析的命令形态，因此不提供入口。

| 来源 | 示例 |
| --- | --- |
| MySQL / OB MySQL | `mysql -h dbhost -u app -p orders`（可加 `-P3306` / `-D db`）、`mysql://app@dbhost/database`、`jdbc:mysql://dbhost:3306/database?useSSL=false` |
| Oracle | `sqlplus app@//dbhost:1521/service`、`//dbhost/service`、`jdbc:oracle:thin:@dbhost:1521:SID` |
| OB Oracle / OB MySQL | `obclient -h dbhost -P2883 -u app@tenant#cluster -p`、`mysql -h dbhost -P2883 -u app@tenant#cluster -p'pwd' -D app`（ODC 智能解析同款）、`jdbc:oceanbase://dbhost:2883/app?user=app@tenant#cluster&password=…` |
| PostgreSQL | `psql -h dbhost -p 5432 -U app -d appdb`、`postgresql://app@dbhost:5432/appdb`、`jdbc:postgresql://dbhost:5432/appdb?sslmode=require` |
| SQL Server | `sqlcmd -S dbhost,1433 -U sa -P -d master`、`Server=dbhost,1433;Database=master;User Id=sa;Password=…`、`jdbc:sqlserver://dbhost:1433;databaseName=master` |
| Redis | `redis-cli -h dbhost -p6379 -n0`、`rediss://app@dbhost/0` |
| Kafka | `kafka://app@broker1:9092,broker2:9092?tls=true&sasl=scram-sha-256` |
| Nacos | `nacos://app@nacos.example:8848/public?protocol=https&path=/nacos` |

MySQL/OB 裸 `-p` 表示待输入密码。URI 凭据使用百分号编码，解码一次。Redis 支持 `-a/--pass`、`--user`、`--tls` 和 `-u` URI；`-u` URI 不与其他连接参数混用。Oracle 支持简单登录串与单地址 Service/SID，不解析 TNS 别名、DESCRIPTION、Wallet、SYSDBA 或脚本。OceanBase 两种模式共用命令解析：可执行名接受 `obclient` 或 `mysql`，用户名必须是 `用户名@租户[#集群]`；`jdbc:oceanbase://` 从查询参数 `user`/`password` 取身份（`user` 必填），端口缺省 2881。

**JDBC / URI 查询参数白名单**（带参数的不再整段拒绝；未知参数、重复参数报错并点名）：

| 方言 | 映射到字段 | 明确忽略（不影响身份与加密语义） | 拒绝 |
| --- | --- | --- | --- |
| PostgreSQL | `sslmode=disable/require/verify-ca/verify-full` → `sslmode` | `connectTimeout`、`ApplicationName` | `sslmode=allow/prefer`（插件无法表达）及其他键 |
| MySQL | — | `serverTimezone`、`useUnicode`、`characterEncoding`、`allowPublicKeyRetrieval`、`connectTimeout`、`socketTimeout`、`useInformationSchema`、`tinyInt1isBit`、`nullCatalogMeansCurrent` | `useSSL=true`、`requireSSL=true`、`sslMode=REQUIRED/VERIFY_CA/VERIFY_IDENTITY/PREFERRED`（插件 MySQL 连接无 TLS 字段，避免静默降级）；`useSSL=false`/`sslMode=DISABLED` 放行 |
| OceanBase | 同 MySQL 的 `useSSL` 口径 | `useUnicode`、`characterEncoding`、`pool`（另接 `user`/`password`） | `useSSL=true` 及其他键 |

Kafka 与 Nacos 没有能表达完整连接的通用命令行，用的是本产品自签的单条 URI，只在本产品内互认：

- Kafka：`kafka://[user[:口令]@]broker[:port][,broker…][?tls=true&sasl=…]`；Broker 省略端口按 9092，`sasl` 取 `none / plain / scram-sha-256 / scram-sha-512`，无认证时不允许带账号。
- Nacos：`nacos://[user[:口令]@]host[:port][/命名空间][?protocol=https&path=/nacos]`；端口缺省 8848，协议缺省 `http`，路径缺省 `/nacos`，命名空间只占一段路径（不含斜杠）。

未知参数、重复参数（白名单见上表）、文件引用、管道及多命令会被拒绝。MySQL TLS/socket 参数尚未实现（导入只放行 `useSSL=false`/`sslMode=DISABLED`，导出仍不生成）；PostgreSQL 的 `sslmode`、SQL Server 的 NTLM 域身份无法写成单条命令；Redis 只生成单机配置，不解析哨兵、集群管理和证书文件。Kafka 自定义 CA 是多行 PEM，单条 URI 装不下。这些情况宁可不给命令，也不复制会静默丢参数的降级文本。未指定地址时提示补充，不猜测 localhost。

导出永远不含密码：右键复制只给出端点与身份机制，粘回后需要重填口令（或沿用已保存密码）。解析在本地完成，不调用 AI、不执行命令、不读取文件、不自动连接。原文解析成功后清空，不保存到历史。填表从来源默认配置重建，避免旧数据库、集群或 TLS 残留；连接名称、环境权限、保存密码偏好保留，Oracle 本机驱动设置保留。

解析未提供密码会清空明文密码；编辑连接只有身份与安全配置一致才允许使用旧密码，Host 也会检查。解析成功仅表示内容已转换，不能代替真实数据库连接验收。
