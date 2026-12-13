# 快速填写数据库连接

选好数据源后，在弹窗最上方的「导入命令」粘贴内容并点「解析填入」，补齐提示字段再测试连接。连接右键的「复制导入命令」是同一个格式的导出侧：复制出来的文本可以直接粘回这里。SQLite 是文件型连接，没有可解析的命令形态，因此不提供入口。

| 来源 | 示例 |
| --- | --- |
| MySQL / OB MySQL | `mysql -h dbhost -P3306 -u app -p database`、`mysql://app@dbhost/database`、`jdbc:mysql://dbhost:3306/database` |
| Oracle | `sqlplus app@//dbhost:1521/service`、`//dbhost/service`、`jdbc:oracle:thin:@dbhost:1521:SID` |
| OB Oracle | `obclient -h dbhost -P2883 -u app@tenant#cluster:123 -p` |
| PostgreSQL | `psql -h dbhost -p 5432 -U app -d appdb`、`postgresql://app@dbhost:5432/appdb` |
| SQL Server | `sqlcmd -S dbhost,1433 -U sa -P -d master`、`Server=dbhost,1433;Database=master;User Id=sa;Password=…`、`jdbc:sqlserver://dbhost:1433;databaseName=master` |
| Redis | `redis-cli -h dbhost -p6379 -n0`、`rediss://app@dbhost/0` |
| Kafka | `kafka://app@broker1:9092,broker2:9092?tls=true&sasl=scram-sha-256` |
| Nacos | `nacos://app@nacos.example:8848/public?protocol=https&path=/nacos` |

MySQL/OB 裸 `-p` 表示待输入密码。URI 凭据使用百分号编码，解码一次。Redis 支持 `-a/--pass`、`--user`、`--tls` 和 `-u` URI；`-u` URI 不与其他连接参数混用。Oracle 支持简单登录串与单地址 Service/SID，不解析 TNS 别名、DESCRIPTION、Wallet、SYSDBA 或脚本。

Kafka 与 Nacos 没有能表达完整连接的通用命令行，用的是本产品自签的单条 URI，只在本产品内互认：

- Kafka：`kafka://[user[:口令]@]broker[:port][,broker…][?tls=true&sasl=…]`；Broker 省略端口按 9092，`sasl` 取 `none / plain / scram-sha-256 / scram-sha-512`，无认证时不允许带账号。
- Nacos：`nacos://[user[:口令]@]host[:port][/命名空间][?protocol=https&path=/nacos]`；端口缺省 8848，协议缺省 `http`，路径缺省 `/nacos`，命名空间只占一段路径（不含斜杠）。

未知参数、重复参数、URI 查询参数、文件引用、管道及多命令会被拒绝。MySQL TLS/socket 参数尚未实现；PostgreSQL 的 `sslmode`、SQL Server 的 NTLM 域身份无法写成单条命令；Redis 只生成单机配置，不解析哨兵、集群管理和证书文件。Kafka 自定义 CA 是多行 PEM，单条 URI 装不下。这些情况宁可不给命令，也不复制会静默丢参数的降级文本。未指定地址时提示补充，不猜测 localhost。

导出永远不含密码：右键复制只给出端点与身份机制，粘回后需要重填口令（或沿用已保存密码）。解析在本地完成，不调用 AI、不执行命令、不读取文件、不自动连接。原文解析成功后清空，不保存到历史。填表从来源默认配置重建，避免旧数据库、集群或 TLS 残留；连接名称、环境权限、保存密码偏好保留，Oracle 本机驱动设置保留。

解析未提供密码会清空明文密码；编辑连接只有身份与安全配置一致才允许使用旧密码，Host 也会检查。解析成功仅表示内容已转换，不能代替真实数据库连接验收。
