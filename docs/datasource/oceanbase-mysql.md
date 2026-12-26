# OceanBase MySQL（MySQL 模式直连）

目标为 OceanBase MySQL 兼容模式租户（直连 OBServer，或经 OBProxy 转发）。方言、目录、策略、格式化与网格维护直接复用 MySQL 实现，只替换连接身份和兼容模式门禁。**当前没有 OceanBase 实例，真实兼容性验收为 NOT_RUN。**

## 连接方式

数据源选择 **OceanBase MySQL**，默认端口 2881（直连 OBServer）。经 OBProxy 连接时端口改为 2883，并在「集群名」填写集群；直连不需要集群名，留空。集群名只用于经 OBProxy 的连接，和租户、账号一起参与连接身份，改动会得到一条独立连接。

账号分成两个字段：表单里分别填写「租户」和「用户名」，实际登录组合为 `用户名@租户`；填了集群名则是 `用户名@租户#集群`。用户名里不能带 `@` 或 `#`；租户限 `A-Za-z0-9_-`（最长 128）；集群名限 `A-Za-z0-9_.:-`（最长 256）。密码单独输入，按既有加密保存偏好处理。

「默认数据库」在高级设置里，可以留空：留空时登录后从租户可见的库里挑默认值，`mysql`、`information_schema`、`performance_schema`、`sys`、`oceanbase`、`__recyclebin` 会被识别为系统库、不参与默认值推导，但仍可显式浏览。显式填写时按填写值打开；数据库名最长 128 且不含控制字符。

## 可粘贴的 obclient 命令

选择本数据源后，可以在「导入命令」粘贴 `obclient -h dbhost -P2883 -u app@tenant#cluster -p` 并点击「解析填入」。支持 `-h/-P/-u/-p/-D` 及对应长参数、单双引号、反斜杠转义，以及 `-A/--no-auto-rehash`；裸 `-p` 表示密码待手工输入。未知参数、重复参数、多命令、变量替换与重定向一律拒绝。命令只在本地解析，不执行、不发给 AI、不读取文件、也不自动连接。

表单生成的命令使用同一行格式；复制出去的文本必须能被同一解析器读回相同的主机、端口与「用户@租户[#集群]」，否则不生成命令（例如缺租户，或连接带了命令行无法表达的 TLS 配置）。

## 兼容模式

建立连接与测试连接都会读取一次 `ob_compatibility_mode`：值不是 `MYSQL`（例如 Oracle 模式租户）时连接被拒绝，并提示改用「OceanBase Oracle」连接；该变量读不到（老版本、权限不足或代理屏蔽）时视为未知，不阻断连接。探针同时返回实例版本；探针带回的身份串在后续按需会话中用于判断实例或账号是否被换掉，不一致时要求重新连接。

## 功能范围

- 查询与分页：标识符用反引号，分页用 `LIMIT` / `OFFSET`，对象浏览默认单次 500 行；`--` 需后接空格，`#` 注释可用，格式化语言与 MySQL 相同。
- 目录：库 → 表 → 列，按需读取索引、约束与 `SHOW CREATE`；系统库保留在树上。目录读取复用 MySQL 的公共元数据预算，可选详情（`keys`/`indexes`/`definition`/`storage`）超出 10 秒软预算时返回 `unavailable`，连接级错误仍上抛。
- 表统计：复用 MySQL 的 `SHOW TABLE STATUS` / `information_schema` 双路径与连接级缓存，已登记到 `TABLE_STATS_DIALECTS`；错误契约与 MySQL 一致（权限/超时降级、断连/取消上抛）。真实 OB 实例验收仍为 `NOT_RUN`。
- 只读 EXPLAIN：执行计划前缀 `EXPLAIN`，不执行原语句。
- 网格增删改：先预览、再确认，并按主键／原值核对记录；权限或字段信息不足时保持只读。
- 结构维护关闭：不提供建表、改列等入口，访问结构维护时明确提示「此数据源不支持结构维护」。

## 策略边界

在 MySQL 策略之上额外拒绝 8 条集群级语句：`ALTER SYSTEM`、`CREATE/DROP/ALTER TENANT`、`CREATE/DROP RESOURCE UNIT|POOL`、`BOOTSTRAP`、`FLASHBACK TABLE|DATABASE|TENANT`。判定只看语句首（允许前置注释），普通语句里提到租户或资源池不受影响。其余权限、语句分类与表级拦截沿用 MySQL。人工 SQL 仍按数据库账号权限执行，插件不替账号收窄权限。

## 超时与取消

执行会话建立后 best-effort 设置 `SET SESSION ob_query_timeout = DRIVER_TIMEOUTS.queryServer × 1000`（把毫秒预算换算成服务端要求的微秒），让慢查询以服务端错误明确收尾；该变量不被支持时忽略，只有致命传输错误才让会话建立失败。人工自由查询不设置这个服务端预算，与 MySQL 一致，由用户取消。

取消与超时沿用 MySQL 的会话退役规则：取消先销毁对应会话连接，再把该会话移出执行池；已派发但回执不可靠的写入标记为「未知」，不自动重放。

## 开发与验证

单元/契约测试：`npm test` 中的 `test/oceanbase-mysql-connection`、`-policy`、`-catalog`、`-sql-hooks` 四个文件覆盖连接身份、兼容模式探针、集群语句拒绝、目录语句与 SQL 钩子，全部为契约比对，不访问真实实例。

实连验收：

```powershell
$env:DSH_TEST_OB_MYSQL_LIVE = '1'
$env:DSH_TEST_OB_MYSQL_HOST = 'test-observer'
$env:DSH_TEST_OB_MYSQL_PORT = '2881'
$env:DSH_TEST_OB_MYSQL_TENANT = 'testtenant'
$env:DSH_TEST_OB_MYSQL_USER = 'test_user'
# DSH_TEST_OB_MYSQL_PASSWORD 通过当前进程的安全凭据方式提供，不写入源码、脚本或报告。
npm run test:ob-mysql
```

可选变量：`DSH_TEST_OB_MYSQL_CLUSTER`（经 OBProxy 时填集群）、`DSH_TEST_OB_MYSQL_SCHEMA`（默认库）、`DSH_TEST_OB_MYSQL_TEST_WRITES=1`（仅在非生产测试库执行建表/插入/更新/删除，结束后删除本轮随机表）。

没设 `DSH_TEST_OB_MYSQL_LIVE=1` 或连接配置不全时，脚本只写 `artifacts/oceanbase-mysql/live-acceptance.json` 的 `NOT_RUN` 报告并以非 0 退出——未执行不会被当成通过。检查项里有 `NOT_RUN`（例如实例没有可读业务表、取消未在生效前触发）时报告状态为 `PARTIAL`，默认同样非 0 退出；确需在 CI 里接受部分结果时显式设置 `DSH_OB_MYSQL_ALLOW_PARTIAL=1`。

**本轮实连结论为 `NOT_RUN`（本机没有 OceanBase 实例）。在真实实例上完成连接、目录、分页、EXPLAIN、网格改数、取消与断线恢复验收之前，不得标为已验证生产兼容。**
