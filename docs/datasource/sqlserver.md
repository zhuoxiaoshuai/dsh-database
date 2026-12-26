# SQL Server 接入说明

> 状态：代码已接入（2026-12-11），真实实例验收 `NOT_RUN`。没有实例证据前不得宣称“已支持生产使用”。

## 连接字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| 主机 | 是 | IP 或域名，不带实例名 |
| 端口 | 是 | 默认 1433 |
| 数据库 | 是 | 当前连接固定库；schema 作为单层 namespace |
| 用户名 / 密码 | 是 | SQL 认证或 NTLM 都需要 |
| 认证方式 | 是 | `SQL Server 认证` 或 `NTLM` |
| Domain | NTLM 必填 | 例如 `CORP` |
| 实例名 | 否 | 命名实例，例如 `SQLEXPRESS`；留空走端口直连 |
| 加密连接 | 否 | 默认开启，对应 `options.encrypt` |
| 信任服务器证书 | 否 | 默认开启，对应 `options.trustServerCertificate`；关闭后需要服务器证书链可信 |

不支持 Windows 集成认证：`tedious` 不提供该能力，`msnodesqlv8` 是原生依赖，未引入。

## 命名空间与标识符

- 连接固定 database，schema 作为对象树的单层 namespace，默认 `dbo`。
- `sys`、`INFORMATION_SCHEMA`、`guest` 不出现在对象树，也不作为默认目标。
- 未加引号的标识符保留原样（`identifierCase: preserve`）；引用统一用 `[name]`，内部 `]` 写成 `]]`。
- 绑定占位符是 `@p1…@pn`；对象数据分页使用 `OFFSET n ROWS FETCH NEXT m ROWS ONLY`，无显式排序时公共层补 `ORDER BY (SELECT NULL)`。
- `GO` 是客户端批分隔符：切分与执行前按行剥离，字符串、注释、方括号标识符里的 `GO` 不受影响。

## 查询与执行计划

- 查询走流式读取，按现有行数与字节预算截断。
- 取消调用 `request.cancel()`；超时未结束时关闭连接并标记会话退役。
- 执行计划：编辑器显示 `EXPLAIN <sql>`，执行时驱动在专用连接上依次执行 `SET SHOWPLAN_XML ON`、查询、`SET SHOWPLAN_XML OFF`，返回 XML 计划文本。
- 只读边界：SQL Server 没有 `SET TRANSACTION READ ONLY`。只读由三层共同保证：
  1. 连接级只读锁；
  2. Host/Worker 策略拒绝写入；
  3. 数据库账号自身权限。
  不要把“只读锁”误解为数据库层强制只读。

## 数据维护

- 基于主键的插入、更新、删除，SQL 由公共 `dml-plan` 生成，参数按位置注册为 `@p1…`。
- 二进制与复杂类型只读：`binary`、`varbinary`、`image`、`rowversion/timestamp`、`xml`、`geography`、`geometry`、`hierarchyid`、`sql_variant`。
- 更新/删除影响行数不是 1 时回滚并提示，不提交。

## 结构维护

支持建表、改名、表注释、列注释、加列、改列、删列、加/删索引、加/删约束、删表、清空表、统计维护。

- 改列只支持类型与 `NULL/NOT NULL`；同时携带默认值、注释或 IDENTITY 时预览阶段明确拒绝。
- 表/列注释写 `MS_Description` 扩展属性（存在则 `sp_updateextendedproperty`，否则 `sp_addextendedproperty`）。
- 表改名用 `EXEC sp_rename`；删除索引用 `DROP INDEX … ON …`；统计维护用 `UPDATE STATISTICS`。
- DDL 中断/超时按未知处理，不自动重试。

## 目录、统计与详情

- 目录读取接入公共元数据总预算（20 秒）与可选详情软预算（10 秒）；`indexes` / `definition` / `storage` 等可选详情超时、权限不足或视图不可读时返回 `unavailable`，网络、认证、配置错误与取消仍原样上抛。
- 表统计实现保留（`sys.dm_db_partition_stats`），但 `TABLE_STATS_DIALECTS` 尚未登记 SQL Server：缺少真实实例验收（`NOT_RUN`），当前对象树不会主动请求表统计。
- 表统计错误契约：权限不足、DMV 不可读、语句超时返回 `统计不可用` 与空项；取消、网络、认证、配置错误原样抛出，不伪造 0 统计。

## 已知限制

- 不支持 Windows 集成认证与 Kerberos。
- 目录只覆盖当前连接库；跨库三段名查询可以手写，但对象树不跨库。
- `decimal/numeric` 由 `tedious` 以 JS number 读出，超过安全整数范围可能丢精度；关键金额请用字符串/`CAST` 显式控制。
- 命名实例依赖 SQL Browser（UDP 1434）；网络策略不放行时请改用端口直连。
- 未做真实实例验收前，`npm run test:sqlserver` 会输出 `NOT_RUN` 并非零退出；表统计能力保持关闭直到实连验收通过。

## 验收

```powershell
$env:DSH_TEST_SQLSERVER_LIVE = '1'
$env:DSH_TEST_SQLSERVER_HOST = '...'
$env:DSH_TEST_SQLSERVER_PORT = '1433'
$env:DSH_TEST_SQLSERVER_USER = '...'
$env:DSH_TEST_SQLSERVER_PASSWORD = '...'
$env:DSH_TEST_SQLSERVER_DATABASE = '...'
# 可选：DSH_TEST_SQLSERVER_SCHEMA / INSTANCE / DOMAIN / ENCRYPT=0 / TRUST_CERT=0
npm run test:sqlserver
```

报告写入 `artifacts/sqlserver/live-acceptance.json`；只创建本轮唯一命名的表并在结束时删除。
