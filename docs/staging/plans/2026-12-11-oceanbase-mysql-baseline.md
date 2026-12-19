# OceanBase MySQL 接入基线（2026-12-11）

> Task 1 产物。事实以命令输出为准；既有工作区改动与本次无关，未回滚。

## 工作区

- `git rev-parse --short HEAD` = `e0c76bc`
- `git status --short` 显示大量改动（UI 重构、README、docs、style-gate 脚本、`src/client/*` 等），均为并行会话产物。本波**只新增** `src/host/data-sources/oceanbase-mysql/`、`src/shared/data-sources/oceanbase-mysql.ts`、`src/client/data-sources/oceanbase-mysql.tsx`、`scripts/oceanbase-mysql-acceptance.mjs`、`test/oceanbase-mysql-*.test.mjs`、`docs/datasource/oceanbase-mysql.md`，并**追加**注册面内容；不改 `src/client/style.css`、`src/client/theme.css`、`src/host/connection-worker.mjs`、`src/host/data-sources/mysql/*`。

## 基线命令

| 命令 | 退出码 | 结论 | 时间 |
| --- | --- | --- | --- |
| `npm run typecheck` | 0 | `tsc -p tsconfig.host.json && tsc -p tsconfig.client.json` 无输出即通过 | 2026-12-11 |
| `npm test` | 0 | tests 2482 / pass 2482 / fail 0 / duration 322738 ms | 2026-12-11 |
| `npm run build` | 0 | `Built host ESM, DSH client factory, isolated preview and standalone server.`；内嵌 CSS 266591 bytes | 2026-12-11 |

## 既有失败

无。基线全绿，后续任何红都归因于本波改动。
