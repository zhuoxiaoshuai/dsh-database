# P0-1 SQL 方言契约校验

> 范围：仅 P0-1 注册契约单点，不代表多数据库架子完成。11 维复盘与 backlog 见 `.trae/specs/review-sql-source-skeleton/spec.md`；下一批 P0-3 见 `docs/staging/plans/2026-12-11-identifier-case.md`。

spec: docs/staging/specs/2026-12-11-sql-multi-database-skeleton.md#p0-1-契约
milestone: M1

- [x] T1: 写失败测试，复现“缺 hook 不在注册时报错”
  goal: 用表驱动与负向用例固定 SQL provider 契约
  files: test/sql-provider-contract.test.mjs
  acceptance: `node --test test/sql-provider-contract.test.mjs` 在实现前失败，失败原因必须是缺 hook 未被捕获
  spec: 2026-12-11-sql-multi-database-skeleton.md#p0-1-契约

- [x] T2: 在注册层实现 SQL hook 校验
  goal: 缺 `driver.sql`、id 不一致、能力声明的 hook 缺失或类型错误时启动即抛
  files: src/host/data-sources/provider-registry.mjs
  acceptance: `node --test test/sql-provider-contract.test.mjs test/data-source-registry.test.mjs test/dialect-registry.test.mjs` 全绿；既有“维护能力不完整”错误优先级不变
  spec: 2026-12-11-sql-multi-database-skeleton.md#p0-1-契约

- [x] T3: 加纯规则注册覆盖
  goal: 每个已注册 SQL provider 都有 `getSqlRules`，且 quote 行为一致
  files: test/sql-provider-contract.test.mjs
  acceptance: 覆盖测试在缺失 `sql-rules` 映射时失败；现有三个 provider 通过
  spec: 2026-12-11-sql-multi-database-skeleton.md#p0-1-契约

- [x] T4: 相关回归与文档同步
  goal: 确认没有破坏现有注册与方言契约
  files: docs/staging/plans/2026-12-11-sql-multi-database-skeleton.md
  acceptance: `node --test test/sql-provider-contract.test.mjs test/data-source-registry.test.mjs test/dialect-registry.test.mjs test/connection-worker-contract.test.mjs` 全绿；勾选本计划
  spec: 2026-12-11-sql-multi-database-skeleton.md
