# P0-2 文件路径安全内核

spec: docs/staging/specs/2026-12-11-sql-multi-database-skeleton.md
review: .trae/specs/review-sql-source-skeleton/spec.md
milestone: M1

> 范围说明：P0-2 的完整落地需要 SQLite provider 与文件选择表单；本轮先做可独立验证的路径安全内核，避免在 `ConnectionInput` 里塞假 host/port。SQLite 接线时直接消费本模块。

- [x] T1: 写失败测试，固定路径规范化与白名单规则
  goal: 覆盖相对路径、`..`、大小写、扩展名、目录白名单与指纹稳定性
  files: test/file-target-policy.test.mjs
  acceptance: `node --test test/file-target-policy.test.mjs` 在实现前失败，失败原因必须是模块/能力缺失
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T2: 实现 host 侧文件路径安全模块
  goal: `normalizeFilePath`、`assertFileTargetAllowed`、`fileFingerprint` 统一处理真实路径与 Windows 大小写
  files: src/host/file-target.mjs
  acceptance: 白名单只接受根目录内文件；扩展名只接受 `.db`/`.sqlite`/`.sqlite3`；同一文件不同大小写/相对路径指纹一致
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T3: 回归验证
  goal: 确认纯 host 模块不依赖浏览器、不影响现有连接与 Worker
  files: src/host/file-target.mjs
  acceptance: `node --test test/file-target-policy.test.mjs test/data-source-registry.test.mjs test/connection-worker-contract.test.mjs` 全绿；`npm run typecheck`、`npm run build` 通过
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T4: 文档同步
  goal: 记录内核边界与 SQLite 接线前置
  files: docs/staging/plans/2026-12-11-file-target-policy.md
  acceptance: 勾选本计划；记录验证命令与结果；不宣称 SQLite 已可用
  spec: 2026-12-11-sql-multi-database-skeleton.md

## 验证记录（2026-12-11）

- 路径安全测试 6/6：`test/file-target-policy.test.mjs`，包含 `..`、大小写、扩展名、空白名单、目录外文件与 junction 逃逸
- 回归 41/41：`test/file-target-policy.test.mjs test/data-source-registry.test.mjs test/connection-worker-contract.test.mjs`
- `npm run typecheck`、`npm run build` 通过
- 边界：`src/host/file-target.mjs` 尚未被 SQLite provider 消费；P0-2 只完成安全内核，不宣称 SQLite 已可用
- 未提交 git
