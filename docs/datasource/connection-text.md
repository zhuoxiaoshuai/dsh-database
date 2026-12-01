# 快速填写数据库连接

选择 MySQL、Oracle、OceanBase Oracle 或 Redis 后，在“连接命令或连接串”粘贴内容并点击“解析填入”。检查结果并补齐提示字段后，再测试连接。Kafka、Nacos 本轮不提供此入口。

| 来源 | 示例 |
| --- | --- |
| MySQL | `mysql -h dbhost -P3306 -u app -p database`、`mysql://app@dbhost/database`、`jdbc:mysql://dbhost:3306/database` |
| Oracle | `sqlplus app@//dbhost:1521/service`、`//dbhost/service`、`jdbc:oracle:thin:@dbhost:1521:SID` |
| OB Oracle | `obclient -h dbhost -P2883 -u app@tenant#cluster:123 -p` |
| Redis | `redis-cli -h dbhost -p6379 -n0`、`rediss://app@dbhost/0` |

MySQL/OB 裸 -p 表示待输入密码。URI 凭据使用百分号编码，解码一次。Redis 支持 -a/--pass、--user、--tls 和 -u URI；-u URI 不与其他连接参数混用。Oracle 支持简单登录串与单地址 Service/SID，不解析 TNS 别名、DESCRIPTION、Wallet、SYSDBA 或脚本。

未知参数、重复参数、URI 查询参数、文件引用、管道及多命令会被拒绝。MySQL TLS/socket 参数尚未实现；Redis 只生成单机配置，不解析哨兵、集群管理和证书文件。未指定地址时提示补充，不猜测 localhost。

解析在本地完成，不调用 AI、不执行命令、不读取文件、不自动连接。原文解析成功后清空，不保存到历史。填表从来源默认配置重建，避免旧数据库、集群或 TLS 残留；连接名称、环境权限、保存密码偏好保留，Oracle 本机驱动设置保留。

解析未提供密码会清空明文密码；编辑连接只有身份与安全配置一致才允许使用旧密码，Host 也会检查。解析成功仅表示内容已转换，不能代替真实数据库连接验收。
