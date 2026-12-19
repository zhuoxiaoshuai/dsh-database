# 真实环境验证矩阵

> 规则：每格写「最近验证日期 + 结论 + 证据」。没跑就是 `NOT_RUN`，不留空，也不拿受控测试冒充真实环境。
> 本轮（2026-12-06）在 Docker 可用、无外网（Docker Hub 不可达）的本机上跑真实容器：MySQL/Redis/Kafka 三项受控验收均为 FAIL，已按真实失败记录，不改断言；Oracle 因镜像缺失无法启动，记 NOT_RUN。

| 数据源 | 单元/契约测试 | 受控集成（fixture/模拟器） | 真实库 | 发布包（npm pack） | 安装版 Desktop | AI 链路 |
| --- | --- | --- | --- | --- | --- | --- |
| MySQL | 子集通过（2026-12-05，`test/sql-execution`、`query-policy`） | **FAIL（2026-12-06）** 12/14 项通过；探针旧签名、`EXPLAIN` 拒绝、手工预检均已修，`sit: batch receipts` 已按 unknown 契约对齐并通过；现失败于 `committed receipt faults`（探针异步阻断与整批派发不匹配，非产品缺陷），证据 `artifacts/p2-mysql.log`、`docs/p2-1-findings.md` | 同上（容器 `mysql:8`，实为 8.4.11） | NOT_RUN | NOT_RUN | NOT_RUN |
| Oracle | 子集通过（2026-12-05，策略/执行相关） | NOT_RUN（`gvenzl/oracle-free:23.26.2-slim` 本机无镜像且 Docker Hub 不可达） | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| OceanBase Oracle | 未纳入本轮子集 | NOT_RUN（本机无 OB 实例） | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| Redis | 未纳入本轮子集 | **FAIL（2026-12-06）** 脚本已对齐接口；共享 worker 握手资源收集已修，`plain/relay open` 等前序阶段通过，现失败于 relay 取消后的 `disconnect`（清空排队请求抛 `queue_drained`），证据 `docs/p2-1-findings.md` | 同上（容器 `redis:7.4-alpine`，摘要 `sha256:7f7d30b7…`） | NOT_RUN | NOT_RUN | NOT_RUN |
| Kafka | 未纳入本轮子集 | **FAIL / BLOCKED（2026-12-06）** 主体探针与 inspection/readonly 通过；TLS 组 ACL 用例已确认真正进入 join，broker 返回 `Group authorization failed`，但 KafkaJS 3.x 把它折叠成 `KafkaJSGroupCoordinatorNotFound` 且不保留 cause，产品无法显式映射（上游限制），证据 `docs/p2-1-findings.md` | 同上（容器 `apache/kafka:latest`，摘要与脚本 pin 一致） | NOT_RUN | NOT_RUN | NOT_RUN |
| Nacos | 未纳入本轮子集 | NOT_RUN（本地有 `nacos/nacos-server:v2.5.1` 镜像，但 `test:nacos-live` 需要外部实例与凭据） | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| PostgreSQL | 子集通过（2026-12-11，`test/postgres-sql-hooks` 11 项 + 注册契约 93 项） | NOT_RUN（无实例；`npm run test:postgres` 已验证缺环境变量时输出 `NOT_RUN` 并退出非 0） | NOT_RUN（需 `DSH_TEST_POSTGRES_HOST/PORT/USER/PASSWORD/DATABASE`，可选 `DSH_TEST_POSTGRES_SSLMODE`） | NOT_RUN | NOT_RUN | NOT_RUN |
| SQL Server | 子集通过（2026-12-11，provider/policy/DDL/目录契约） | NOT_RUN（本机无 SQL Server 实例） | NOT_RUN（需 `DSH_TEST_SQLSERVER_LIVE=1` 与 `DSH_TEST_SQLSERVER_HOST/PORT/USER/PASSWORD/DATABASE`） | NOT_RUN | NOT_RUN | NOT_RUN |
| MariaDB | NOT_RUN（待 Wave 3） | NOT_RUN | NOT_RUN（需 `DSH_TEST_MARIADB_HOST/PORT/USER/PASSWORD/DATABASE`） | NOT_RUN | NOT_RUN | NOT_RUN |
| OceanBase MySQL | 通过（2026-12-11，`test/oceanbase-mysql-*` 4 个文件 27 项 + 注册/契约回归 11 项） | NOT_RUN（本机无 OceanBase 实例；`npm run test:ob-mysql` 已验证缺 `DSH_TEST_OB_MYSQL_LIVE=1` 时输出 `NOT_RUN` 并退出非 0） | NOT_RUN（需 `DSH_TEST_OB_MYSQL_LIVE=1` 与 `DSH_TEST_OB_MYSQL_HOST/PORT/TENANT/USER/PASSWORD`，可选 `_CLUSTER/_SCHEMA/_TEST_WRITES`） | NOT_RUN | NOT_RUN | NOT_RUN |
| Snowflake | NOT_RUN（待 Wave 4，API 契约需先 mock） | NOT_RUN | NOT_RUN（需 `DSH_TEST_SNOWFLAKE_ACCOUNT/USER/PASSWORD/WAREHOUSE/ROLE/DATABASE/SCHEMA`） | NOT_RUN | NOT_RUN | NOT_RUN |
| MongoDB | NOT_RUN（待 Wave 5） | NOT_RUN | NOT_RUN（需 `DSH_TEST_MONGO_URI`） | NOT_RUN | NOT_RUN | NOT_RUN |
| HBase | NOT_RUN（待 Wave 6） | NOT_RUN | NOT_RUN（需 `DSH_TEST_HBASE_REST_URL` 与可选 Basic 凭据） | NOT_RUN | NOT_RUN | NOT_RUN |

## 发布前门槛（建议写进 README 开发段）

1. 至少 1 个 SQL 真实源 + 1 个非 SQL 真实源冒烟，并把日期写回本表。
2. `npm pack` 产物装进隔离 profile，起页面并打开一个连接（证据：截图或命令输出路径）。
3. 桌面端重装 tgz 冒烟（`verify:install`）。

## 已知未覆盖（沿用 docs 内既有 `NOT_RUN` 记录）

- OB 3.2 实连（`docs/datasource/oceanbase-oracle.md`）。
- Nacos 真实 2.4.3 实例的写操作与监听者。
- Kafka SIT 发布/修复的真实 broker 行为。
- AI 模型链路的端到端（工具调用 → 回执 → 结果归属）。
- PostgreSQL / SQL Server / MariaDB / Snowflake / MongoDB / HBase：全部未开工，行内为 `NOT_RUN`，所需环境变量已列出；无实例的验收脚本必须非零退出，不得折算为通过。
