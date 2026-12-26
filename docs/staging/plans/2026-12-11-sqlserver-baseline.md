# SQL Server 接入基线（2026-12-11）

> 本文件只记录开工前的可复现基线，不代表 SQL Server 已接入。
> 工作区包含前序会话的未提交改动（prepare-datasource-onboarding、SQLite、UI），本波不回滚、不清理。

## 一、工作区状态

`git status --short` 摘要：

- 已修改：`src/shared/data-sources/types.ts`、`src/shared/workbench.ts`、`src/shared/sql-format.ts`、`src/host/ddl-plan.mjs`、`src/host/data-sources/provider-registry.mjs`、`src/host/sql-catalog-operation.ts`、`src/client/editor.tsx`、`scripts/runtime-output-map.mjs`、`package.json`、`package-lock.json` 等（前序 prepare 工作）。
- 未跟踪：`src/host/data-sources/sqlite/`、`src/shared/data-sources/sqlite.ts`、`src/client/data-sources/sqlite.tsx`、`test/sql-provider-contract.test.mjs`、`test/sqlite-*.test.mjs`、`docs/staging/` 等。
- 最近提交：`e0c76bc docs: 补充数据源选型更新与 UI 重构记录`。
- 并行会话占用提醒：`src/client/style.css`、`src/client/theme.css` 与本波无关，未纳入改动范围。

## 二、命令与结果

时间：2026-12-11（Asia/Shanghai）

| 命令 | 退出码 | 结果摘要 |
| --- | --- | --- |
| `npm run typecheck` | 0 | `tsc -p tsconfig.host.json && tsc -p tsconfig.client.json` 通过 |
| `npm test` | 0 | `tests 2431 / pass 2431 / fail 0`，耗时约 372s |
| `npm run build` | 0 | `gen-database-css` 内嵌 265056 bytes；Host ESM、DSH client factory、preview、standalone server 构建通过 |

## 三、既有失败

无。基线三项全绿。

## 四、SQL Server 开工前复核项

- `mssql@12.8.4`：MIT、纯 JS；直接依赖 5 项（`tarn`/`debug`/`tedious`/`commander`/`@tediousjs/connection-string`）。
- `tedious@20.4.4`：MIT、纯 JS；直接依赖 9 项，其中 `@azure/identity`、`@azure/core-auth`、`@azure/keyvault-keys` 是固定成本，不随配置裁剪。
- 不引入：`snowflake-sdk`、`hbase`、`msnodesqlv8`。
- 驱动泄漏正则已含 `mssql|tedious`，本波无需改 `scripts/runtime-output-map.mjs`。
- SQL 方言共用 `connection-worker.mjs`，本波不新增 worker、不改 `scripts/package-closure.mjs`。

## 五、开工范围

按 `.trae/specs/onboard-sqlserver/spec.md` 与 `tasks.md` 执行 Task 2–13；Task 1（本文件）完成。
