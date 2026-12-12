# OceanBase MySQL 接入完成记录（2026-12-11）

> 范围：`.trae/specs/onboard-oceanbase-mysql/` 的 Task 1–12。本机没有 OceanBase 实例，实连验收为 `NOT_RUN`，不计为通过；其余代码、测试、文档、构建全部落地。

## 一、交付清单

### 新增

- `src/shared/data-sources/oceanbase-mysql.ts`：descriptor（端口 2881、反引号、`preserve` 折叠、结构维护关闭、租户/集群校验与指纹）。
- `src/host/data-sources/oceanbase-mysql/`：
  - `connection.mjs`（`validateTarget` + `obIdentity`）
  - `sql.mjs`（继承 MySQL 钩子，只改 id）
  - `driver.mjs`（覆写 open 系列委托 MySQL、`ob_query_timeout`、兼容模式探针）
  - `policy.mjs`（8 条集群级语句拒绝 + 委托 MySQL）
  - `maintenance.mjs`（再导出 MySQL 实现，覆盖 `open/close` 走本方言）
  - `runtime.mjs`、`index.mjs`、`module.ts`
- `src/client/data-sources/oceanbase-mysql.tsx`：内联表单（主机/端口、集群名、租户、默认库）、`obMysqlText` 导入、`sqlHistory`、logo。
- `test/oceanbase-mysql-{connection,sql-hooks,policy,catalog}.test.mjs`
- `scripts/oceanbase-mysql-acceptance.mjs`
- `docs/datasource/oceanbase-mysql.md`
- `docs/staging/plans/2026-12-11-oceanbase-mysql-baseline.md`

### 修改

- 共享层：`src/shared/data-sources/types.ts`（`SqlDataSourceId` 增 `oceanbase-mysql`）、`src/shared/data-sources/registry.ts`、`src/shared/connection-text.ts`（`obMysqlText` / `obMysqlCommand` / 往返比对分支）、`src/client/editor.tsx`（高亮映射）。
- Host 注册：`sql-registry.mjs`、`sql-rules.mjs`、`modules.ts`、`ai-modules.ts`、`sql-catalog-operation.ts`、`sql-template-normalizer.ts`。
- 客户端注册：`client/data-sources/registry.ts`、`history-registry.ts`。
- 测试期望：`test/data-source-registry.test.mjs`（含跨方言引用规则改为派生白名单）、`test/dialect-registry.test.mjs`、`test/source-registry-consistency.test.mjs`、`test/redis.test.mjs`、`test/source-module-contract.test.mjs`。
- 文档与脚本：`scripts/gen-capability-matrix.mjs`、`package.json`（`test:ob-mysql`）、`docs/能力矩阵.md`、`docs/verification-matrix.md`、`README.md`、`README.zh.md`。

## 二、关键决策与偏差

1. **目录复用不建垫片**：`oceanbase-mysql` 不再保留 `catalog.mjs` / `catalog-statement.mjs` 两个纯再导出文件。`index.mjs` 直接 `import * as catalog from '../mysql/catalog.mjs'`，`sql-catalog-operation.ts` 把 `'oceanbase-mysql'` 指向 `mysqlStatement`。原因：`test/structure-gates.test.mjs` 禁止 Host 侧存在兼容性 re-export 垫片，而「再导出」本身不产生价值。
2. **跨方言引用测试改为派生白名单**：原规则「非 MySQL 源不得引用 MySQL 实现」与派生方言设计冲突（`oceanbase-oracle → oracle` 恰好绕过）。改为 `DERIVED_FROM = {oceanbase-oracle: oracle, oceanbase-mysql: mysql}`，其余两两组合仍禁止；正则同时覆盖 `from '…'`、`import('…')`、`import '…'` 三种写法。已用 6 项变异验证门禁仍可红。
3. **`PARTIAL` 按非零退出**：实连脚本有检查项为 `NOT_RUN` 时状态为 `PARTIAL`，默认退出码 1；只有显式 `DSH_OB_MYSQL_ALLOW_PARTIAL=1` 才放行。理由：没跑完的检查不能折算为通过。
4. **结构维护保持关闭**：`supportsStructureMaintenance: false`、provider `capabilities.structureMaintenance: false`；能力矩阵「结构维护」列写「否」，对象页不出现建表/改列入口。真实实例验证前不开放。
5. **不新增依赖、不新增 worker**：沿用 `mysql2@3.24.4` 与 `connection-worker.mjs`；`verifyHostBoundary` 通过，`mysql2` 未进入 Host 主包。
6. **README 只改清单直接相关句**：徽章、功能概览行、数据源计数与清单句（中英文各一处）。计数统一为「十类 / Ten」并补齐原先漏掉的 PostgreSQL 与 OceanBase Oracle 顺序，两处清单句保持同一份完整列表；README 里「本次更新」版本号与视觉重构历史段（仍写六类）未动。

## 三、验证结果

| 命令 | 退出码 | 关键数字 |
| --- | --- | --- |
| `npm run typecheck` | 0 | host + client 两个 tsc 无输出 |
| `npm test` | 0 | tests 2510 / pass 2510 / fail 0 / 306672 ms |
| `npm run docs:check` | 0 | 12 条等同断言、2 个 README；能力矩阵与代码一致 |
| `npm run style:build:check` | 0 | `theme.css` / `style-css.ts` 与手写源一致 |
| `npm run build` | 0 | `Built host ESM, DSH client factory, isolated preview and standalone server.`；内嵌 CSS 266591 bytes |
| `npm run test:package-closure` | 0 | `{"files":192,"bytes":6913348,"kafkaWorker":true,"relativeImports":"PASS","moduleLoader":"PASS","manifest":"PASS"}` |
| `npm run test:ob-mysql` | 1（设计如此） | `NOT_RUN`：`DSH_TEST_OB_MYSQL_LIVE` 未设为 1；报告 `artifacts/oceanbase-mysql/live-acceptance.json` |

能力矩阵中的 `oceanbase-mysql` 行：显示名 `OceanBase MySQL`、族 `sql`、默认端口 `2881`、对象树「是」、结构维护「否」、单次页大小 500；方言反引号、`LIMIT 500 OFFSET 0`、`EXPLAIN`、字段注释「是」、展示索引「是」、格式化语言 `mysql`；验收入口 `npm run test:ob-mysql`。

### 变异验证（改坏→红→还原→绿）

| 变异 | 红的表现 |
| --- | --- |
| `sql.mjs` 的 `id` 改成 `mysql` | 注册即抛「SQL 驱动标识不一致：oceanbase-mysql」 |
| `obIdentity` 只返回用户名 | 连接测试 `'app' !== 'app@t1'` |
| descriptor `defaultPort` 改 3306 | `3306 !== 2881` |
| `sql-catalog-operation` 删 `oceanbase-mysql` | 目录展示语句用例 `not a function`，tsc 同时报 TS7053 |
| 策略删 `ALTER SYSTEM` 一条 | `Missing expected rejection` |
| `catalog.mjs` 临时 `import '../oracle/policy.mjs'` | 跨方言引用规则变红（派生白名单仍只放行父方言） |

## 四、未验证（NOT_RUN）

- 真实 OceanBase MySQL 实例的连接、兼容模式探针、目录、分页、`EXPLAIN`、网格改数、取消与断线恢复：本机无实例，`npm run test:ob-mysql` 输出 `NOT_RUN` 并退出 1。
- 经 OBProxy（2883）带集群名的连接：需要 OBProxy 入口，未验证。
- Oracle 模式租户的拒绝路径：需要真实 Oracle 模式租户，未验证（代码路径与单测覆盖，实连缺证据）。
- `ob_query_timeout` 在不支持该变量的版本上的降级：只有代码路径，无实例证据。
- 发布包安装、安装版 Desktop、AI 模型链路：均未运行。

## 五、后续待办

1. 在非生产 OceanBase 实例上执行 `npm run test:ob-mysql` 全量验收，把日期与结论写回 `docs/verification-matrix.md`。
2. 结构维护是否开放：需要真实实例上的 DDL 能力、账号权限与 `information_schema` 行为证据后再决定。
3. 若后续确认 OB 的目录查询需要 Ob 专有视图（如 `oceanbase.*`），再考虑从 MySQL 目录派生独立实现，并同步移除派生白名单里对应的一行。
