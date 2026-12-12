# 表级入口与 CSV 批量导入

spec: docs/staging/specs/2026-12-12-table-entry-and-csv-import.md

> 范围：只做表级「新建 / 重命名 / 清空 / 删除」与 CSV 导入、批量删行 100 行上限。库/模式级、视图 DDL、Excel/GBK 导入不在本轮。

## 决策

- 表级入口复用现有 `StructureForm` 与 `ddl-plan`，不新造第二套 DDL 生成器；`structureDraft` 从摆设改成真正可达。
- 破坏性操作（清空、删除）沿用结构表单已有的「输入目标表名」确认，重命名只要求新名非空且不同于原名。
- CSV 导入按「每批 ≤100 行、单批单事务、批间不原子」执行；首错停止，已提交批次保留。未知执行结果只提示刷新核对，不提供重试按钮。
- 批量插入走 `dml-plan` 的 `rows`，只允许 `insert`，生成一条多行 `VALUES`；批量参数预算 256 KiB，单行仍 16 KiB。
- Oracle / OceanBase Oracle 不开放 CSV 导入（19c 无多行 `VALUES`），用能力位关闭入口，不做运行时试错。

## 改动

- Host：`dml-plan.mjs` 支持 `operation.rows` 与批量预算；`maintenance.mjs` 校验行数组形状、1–100 行和列白名单并集；`provider-registry.mjs` 增加 `supportsBatchInsert`；5 个方言 provider 打开批量插入，Oracle 两族关闭。
- Shared/Client：新增 `src/shared/csv.ts`（RFC4180 解析、分隔符识别、BOM/CRLF/引号/字段内换行、5 MiB/5000 行上限）、`src/client/csv-import.ts`（自动映射与逐行校验）、`src/client/csv-import-dialog.tsx`（文件选择、映射、前 10 行预览、分批进度与结果）。
- 表级入口：`structure-form.tsx` 增加 `intent` 直连模式；`object-home.tsx` 增加「新建表」；`workspace-bindings.tsx` 启用 `structureDraft` 并补表右键「重命名表… / 清空表… / 删除表…」。
- 网格：`object-workspace.tsx` 增加「导入 CSV」入口和 `removeRows` 的 100 行选区上限。
- 测试：新增 `test/csv.test.mjs`、`test/csv-import.test.mjs`、`test/dml-batch.test.mjs`、`test/maintenance-batch.test.mjs`，并在 `test/sqlite-maintenance.test.mjs` 补真实 SQLite 批量插入与整批回滚；新增 `scripts/table-entry-csv-ui-acceptance.mjs` 验证入口可见性与 CSV 主链路。
- 文档：README 两种语言的「本次更新」更新到 1.0.27 并补本轮能力，`npm run docs:check` 恢复通过。

## 验收

- `npm run typecheck && npm run style:build && npm run style:build:check && npm run build`
- `npm test`（全量）
- `npm run test:sqlite`
- `npm run test:table-entry-csv`
- `npm run docs:check && npm run test:package-closure`
- 手工（待做）：真实 Desktop 中 SIT 连接走一遍新建表 → CSV 导入 → 重命名 → 清空 → 删除；再用 Oracle 连接确认导入入口不可见。

## 结果

- 2026-12-12：Host 批量插入、CSV 解析/映射/对话框、表级四个入口、批量删行 100 行上限全部落地；`style-css.ts` 已重新生成。
- 自动化：`npm test` 2591/2591；新增单测 20/20；`test:sqlite` 34/34；`test:table-entry-csv` PASS（新建表入口可点、CSV 自动映射并单批提交 2 行、删除表必须输入表名且执行后保留结果、无页面异常）；`typecheck`、`style:build:check`、`build`、`docs:check`、`test:package-closure`、`check:type-only-deps` 全部通过。
- 宽表保护：单批除了 100 行上限，还按方言绑定参数上限自动缩行（SQL Server 2,000、SQLite 32,766、MySQL/PostgreSQL 65,535）；Host 端同样拒绝超限批次。
- 文档真值：README 版本从 1.0.8 更新为 1.0.27，并补本轮变更；此前 `docs:check` 的既有版本失败已消除。
- 产物：`dsh-db-suite-1.0.27.tgz`（192 个文件，7.0 MB）。
- 限制：批间不原子，首批成功、后续批次失败时已提交数据保留；UI 验收使用 fixture 桥接层，真实 Desktop 手测仍待执行。
