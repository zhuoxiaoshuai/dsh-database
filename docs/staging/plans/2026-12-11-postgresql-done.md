# PostgreSQL 接入完成记录（2026-12-11）

> 对应 spec：`.trae/specs/onboard-postgresql/`
> 范围：Wave 1 全部内容——共享描述符、Host 方言、客户端模块、注册面、单测与实连脚本。
> 环境：Windows / Node v24.20.0 / npm 11.19.0。

## 一、落地内容

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 共享描述符 | `src/shared/data-sources/postgresql.ts` | `identifierCase: lower`、`identifierQuote: "`、`ownerFromSchema`、`supportsDollarQuote`、sslmode 归一 |
| 连接 | `src/host/data-sources/postgresql/connection.mjs` | sslmode → `ssl` 映射（require 不校验证书；verify-* 必须 CA）、数据库必填校验 |
| 驱动 | `postgresql/driver.mjs` | pg 动态加载、`$n` 绑定、只读事务、`statement_timeout`、`pg_cancel_backend` 取消、时间戳按原文返回 |
| 目录 | `postgresql/catalog-statement.mjs` + `catalog.mjs` | schemas/tables/columns/indexes/constraints/storage/definition + 表统计，全部 `$n` 参数 |
| 策略 | `postgresql/policy.mjs` | dollar-quote 切分、CTE 跳过、写目标、COPY/pg_read_file/扩展安装等拒绝清单 |
| 维护 | `postgresql/maintenance.mjs` | `has_table_privilege` 三态、事务化 DML、DDL 不确定判定、视图/外部表拒绝 |
| Provider | `postgresql/index.mjs` + `runtime.mjs` + `module.ts` | capabilities、recovery（57014 丢弃会话）、explorer/knowledge/execution 接线 |
| 客户端 | `postgresql.tsx`、`connection-form-postgresql.tsx` | 表单含 sslmode 与 verify-* 的 CA 输入、连接串粘贴（URI / psql） |
| 注册面 | 共享与两侧注册表、`sql-rules`、`ai-modules`、目录语句映射、能力矩阵、`test:postgres` | 12 处一次补齐 |

## 二、验证结果（2026-12-11 13:47–14:15）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | PASS |
| `npm test`（全量） | PASS：2476 / 2476（含 SQL Server 会话的用例） |
| `test/postgres-sql-hooks.test.mjs` | PASS：12 / 12 |
| `test/postgres-policy.test.mjs` | PASS：6 / 6 |
| 注册契约子集（provider/registry/dialect/ddl/connection-rules/redis/source-module） | PASS：93 / 93 |
| `npm run build` | PASS；`pg` 只以 `await import("pg")` 出现在 `lib/data-sources/postgresql/driver.mjs`，Host 主包 0 处引用 |
| `npm run test:package-closure` | PASS：184 文件、6 907 321 字节 |
| `npm run style:build:check` | PASS |
| `npm run docs:check` | PASS（README 版本已由发版会话补齐） |
| `npm run test:postgres` | `NOT_RUN` + exit 1（无实例） |

变异验证（三组，均已还原并复绿）：

| 变异 | 期望 | 实测 |
| --- | --- | --- |
| 删除 `alterColumn` | 注册即抛 | `SQL 驱动能力不完整：postgresql（alterColumn）` |
| `bindPlaceholder` 改成 `?` | 占位符断言失败 | 12 项中 1 项判红 |
| `identifierCase` 改成 `upper` | 大小写断言失败 | 12 项中 1 项判红 |

## 三、偏差

- **D1 共享注册面分两段完成**：开工时另一个会话正在实现 SQL Server，`supportedAllDataSources`、`sql-registry`、`modules.ts`、`ai-modules`、客户端注册、能力矩阵生成器、`package.json` 与本波完全重叠。经确认先写 PG 独占文件，注册面在对方停手后一次合并。
- **D2 `alterColumn` 第三参由并行会话先行落地**：`ddl-plan.mjs` 的 `modifyColumn` 已经传入 `operation.column`，本波只补 PG 侧实现，没有重复改调用点。同一批改动还给 `commentColumn` 增加了 `schema`/`current` 两个参数，PG 实现忽略多余参数。
- **D3 AI 导入工具描述改写**：原描述把方言显示名全部拼进去，加入第 6 个方言后超出「常驻描述 < 400 字符」的既有断言。改为固定短句，方言取值仍由 `parameters.connections[].dialect` 的枚举表达——这是收敛描述长度，不是放宽断言。
- **D4 不引入 `pg-cursor`**：依赖核验清单里没有该包，规则是未核验不得进 `package.json`。人工大结果先在 Worker 内存落地再按 8 MB 截断，已写入 `docs/datasource/postgresql.md` 的已知限制。
- **D5 README 未加 PostgreSQL 行**：README 的「本次更新」由发版会话维护，避免与其发版内容交叉修改；功能表补充留给发版时一并处理。

## 四、未验证项（不折算为通过）

- PostgreSQL 真实实例：连接、目录、分页、网格改数、DDL、取消、断线重连全部 `NOT_RUN`，需要 `DSH_TEST_POSTGRES_*` 环境变量。
- 安装版 Desktop 冒烟：`NOT_RUN`，本轮不执行 `install:desktop`。
- Kerberos/GSSAPI、key-pair 认证：明确不支持，见 `docs/datasource/postgresql.md`。
