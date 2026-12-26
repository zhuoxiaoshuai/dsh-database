# P0-3 标识符大小写策略

spec: docs/staging/specs/2026-12-11-sql-multi-database-skeleton.md
review: .trae/specs/review-sql-source-skeleton/spec.md
milestone: M1

- [x] T1: 写失败测试，固定大小写策略
  goal: 用契约测试与纯函数测试复现“非 MySQL 一律按 Oracle 大写折叠”的错误
  files: test/sql-provider-contract.test.mjs、test/identifier-case.test.mjs、test/data-source-registry.test.mjs
  acceptance: `node --test test/sql-provider-contract.test.mjs test/identifier-case.test.mjs test/data-source-registry.test.mjs` 在实现前失败，失败原因必须是缺 `identifierCase` 或折叠行为不符
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T2: 实现 `identifierCase` 与纯折叠函数
  goal: host/client descriptor 声明 `upper | lower | preserve`；`foldIdentifier` 支持 `"`、反引号、`[]` 三种引号
  files: src/shared/identifier-case.mjs、src/shared/data-sources/types.ts、src/shared/data-sources/mysql.ts、src/shared/data-sources/oracle.ts、src/host/data-sources/mysql/driver.mjs、src/host/data-sources/oracle/driver.mjs、src/host/data-sources/oceanbase-oracle/sql.mjs、src/host/data-sources/provider-registry.mjs
  acceptance: 三个现有 provider 通过合同校验；`identifierCase` 缺项启动即抛
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T3: 替换 `maintenance-capability` 的二元推断
  goal: 删除 `dialect !== 'mysql'`，改由 `identifierCase` 决定；Oracle/OceanBase 大写、MySQL 保留
  files: src/host/maintenance-capability.mjs
  acceptance: `node --test test/maintenance-capability.test.mjs test/sql-provider-contract.test.mjs test/data-source-registry.test.mjs` 全绿；现有 Oracle/MySQL 行为不变
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T4: 回归与文档同步
  goal: 确认没有破坏编辑、DDL 引用与注册契约
  files: docs/staging/plans/2026-12-11-identifier-case.md、docs/staging/specs/2026-12-11-sql-multi-database-skeleton.md
  acceptance: `npm run typecheck`、`npm run docs:check`、`npm run build` 通过；记录命令结果并勾选本计划
  spec: 2026-12-11-sql-multi-database-skeleton.md

## 验证记录（2026-12-11）

- 定向测试 37/37 通过：`test/identifier-case.test.mjs`、`test/maintenance-capability.test.mjs`、`test/sql-provider-contract.test.mjs`、`test/data-source-registry.test.mjs`、`test/dialect-registry.test.mjs`
- Worker 契约 29/29 通过：`test/connection-worker-contract.test.mjs`
- `npm run typecheck`、`npm run docs:check`、`npm run build` 均通过
- 未修改 UI、`formatterLanguage`、连接端点、DDL 逻辑；未提交 git
