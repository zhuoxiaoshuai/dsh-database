# SQL Server 接入完成记录（2026-12-11）

> 范围：`.trae/specs/onboard-sqlserver/` Task 1–13。真实实例未提供，实连验收按 `NOT_RUN` 记录，不计为通过。

## 一、交付

### 新增

- `src/shared/data-sources/sqlserver.ts`
- `src/host/data-sources/sqlserver/`：`connection.mjs`、`driver.mjs`、`catalog.mjs`、`catalog-statement.mjs`、`policy.mjs`、`maintenance.mjs`、`sql-shared.mjs`、`runtime.mjs`、`index.mjs`、`module.ts`
- `src/client/data-sources/sqlserver.tsx`
- `src/client/workspace/connection/connection-form-sqlserver.tsx`
- `scripts/sqlserver-acceptance.mjs`
- `test/sqlserver-policy.test.mjs`、`test/sqlserver-sql-hooks.test.mjs`、`test/sqlserver-catalog.test.mjs`、`test/sqlserver-connection.test.mjs`
- `docs/datasource/sqlserver.md`

### 修改

- 共享契约：`src/shared/data-sources/types.ts`、`registry.ts`、`workbench.ts`、`connection-input.ts`
- 方言与注册：`src/host/data-sources/{sql-registry,sql-rules,modules,ai-modules}.mjs/ts`、`src/host/sql-catalog-operation.ts`、`src/host/sql-template-normalizer.ts`、`src/host/data-sources/sql-execution.ts`、`src/host/data-sources/{mysql,oracle}/driver.mjs`（`alterColumn` 第三参兼容）
- 客户端：`src/client/data-sources/{registry,history-registry,sql-history}.tsx`、`src/client/editor.tsx`、`src/client/grid-copy/format.ts`
- DDL：`src/host/ddl-plan.mjs`（`alterColumn` 三参、`commentTable/commentColumn` 传入 schema/table）
- 文档与门禁：`docs/能力矩阵.md`、`docs/verification-matrix.md`、`README.zh.md`、`README.md`、`scripts/gen-capability-matrix.mjs`、`package.json`
- 测试期望：`test/{data-source-registry,dialect-registry,redis,source-module-contract,source-registry-consistency}.test.mjs`

## 二、验证结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | PASS |
| `npm test` | PASS（2476/2476） |
| `npm run check:type-only-deps` | PASS |
| `npm run docs:check` | PASS（12 条等同断言、2 个 README） |
| `npm run build` | PASS（`verifyHostBoundary` 通过，`mssql`/`tedious` 未进 Host 主包） |
| `npm run test:package-closure` | PASS（183 files / 6,893,419 bytes / relativeImports PASS） |
| `npm run style:build:check` | PASS |
| `npm run test:ui` | PASS |
| `npm run test:sqlserver` | `NOT_RUN`（退出码 1，符合门禁） |

## 三、偏差与外部修复

1. **并行 PostgreSQL 会话**在本波期间新增 `src/host/data-sources/postgresql/` 与 `src/shared/data-sources/postgresql.ts`。
   - 其 `policy.mjs` 曾出现 `../../shared/sql-lex.ts` 路径错误导致构建失败；该错误由并行会话自行修正，构建已通过。
   - `structure-gates.test.mjs` 曾因 `SSL_MODES` 在 `postgresql/connection.mjs` 与 `postgresql.ts` 重复而失败；本波做了一处最小去重：`connection.mjs` 改为从 shared descriptor 导入并 re-export `postgresSslMode`，不改 PG 功能。
2. **README 版本真值**：`docs:check` 既有失败（README 写 1.0.1、package.json 为 1.0.8），已把两份 README 的「本次更新」版本改为 1.0.8；英文 README 同步补上 SQL Server 徽章、八类数据源说明与功能行。
3. **并行 PostgreSQL 会话仍在收尾**：本波结束时 PG 侧仍有 identifierCase / 连接测试的在途改动，聚合 `npm run check` 会随其红/绿波动；SQL Server 定向测试 23/23 始终通过，全量 `npm test` 曾在其稳定窗口跑出 2476/2476。不得把并行会话的在途失败记到 SQL Server。
4. **未做**：`npm run install:desktop`、git commit、真实 SQL Server 连接。

## 四、未验证（NOT_RUN）

- 真实 SQL Server 连接、目录、分页、网格改数、DDL、`SHOWPLAN_XML`、取消、断线重连。
- NTLM 实连（需 `DSH_TEST_SQLSERVER_DOMAIN`）。
- 真实实例上的 `uniqueidentifier/datetimeoffset/money/bit/varbinary` 取值与受影响行数。
- `decimal/numeric` 超出 JS 安全整数范围的精度（已知 `tedious` 以 number 读出，文档已标注）。

## 五、复跑

```powershell
npm run typecheck
npm test
npm run docs:check
npm run build
npm run test:package-closure
npm run style:build:check
# 有实例时：
$env:DSH_TEST_SQLSERVER_LIVE='1'; npm run test:sqlserver
```
