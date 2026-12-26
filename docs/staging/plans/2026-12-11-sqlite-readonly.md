# SQLite 接入（只读 + 写入）与进程隔离取消

spec: docs/staging/specs/2026-12-11-sql-multi-database-skeleton.md
review: .trae/specs/review-sql-source-skeleton/spec.md
milestone: M1

> 范围：SQLite 查询 + 目录 + 表结构/索引 + SQL 页写入（DML/DDL）；网格数据维护与结构维护显式关闭。
> 取消/超时必须真正中断执行：`node:sqlite` 的 `DatabaseSync` 是同步 API，无法从 worker 线程内打断，
> 因此 SQLite 连接走独立执行进程，取消/超时由宿主终止进程，并按「只读、无副作用」语义上报。

## 决策

- 载体：`runtime.transport = () => 'process'`，`workerEntry = 'sqlite-worker.mjs'`；复用 `createOracleProcess` 的进程通道。
- 取消：新增 `runtime.terminateOnCancel = true`，宿主在 cancel/timeout 时终止载体并摘除连接；其他方言保持现有协作取消（postMessage cancel）。
- 写入：文件打开模式由连接级只读锁（`credentials.readOnly`）决定；默认新建连接为只读，取消「只读连接」后才以可写方式打开。写入仍受环境分级（AI 仅 SIT）与人工只读锁约束。
- 维护：`capabilities.dataMaintenance = false`、`structureMaintenance = false`；写入只经 SQL 页（人工 manual 通道 / AI query 通道）。
- 路径：连接输入新增 `filePath`；建连前必须调用 `assertFileTargetAllowed`。白名单**只认** `DSH_SQLITE_ROOTS`（`path.delimiter` 分隔）；未配置时返回空数组并明确拒绝，不猜默认目录。可写打开只接受已存在文件，避免路径写错时静默创建空库。
- 结果语义：取消/超时为 `effect: 'none'`（进程终止而语句未提交时不会留下部分写入）。

## S1 进程隔离取消

- [x] T1: 写失败测试，固定「取消终止载体」的行为
  goal: 声明 `terminateOnCancel` 的连接在 abort 后终止载体并摘除连接；未声明的方言只发协作取消，不终止载体
  files: test/carrier-termination.test.mjs
  acceptance: 实现前失败，失败原因必须是行为缺失（terminate 未调用 / dropEntry 未调用），不是语法或模块缺失
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T2: 实现 runtime 与 entry 的终止声明
  goal: `runtime.terminateOnCancel` 参与形状校验；`ConnectionEntry` 记录该声明；gateway 的 cancel/timeout 共用同一判定
  files: src/host/data-sources/runtime-contract.mjs, src/host/connection-runtime.ts, src/host/connection-service.ts, src/host/connection-catalog-gateway.ts, src/host/data-sources/module-types.ts
  acceptance: cancel 与 timeout 走同一 `shouldTerminateCarrier` 分支；非 SQLite 行为不变
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T3: 回归验证 S1
  goal: 确认取消语义改动不影响既有查询/目录/维护路径
  files: test/carrier-termination.test.mjs
  acceptance: `npm run typecheck`、`node --test test/carrier-termination.test.mjs test/worker-exchange.test.mjs test/connection-worker-contract.test.mjs test/data-source-registry.test.mjs test/sql-provider-contract.test.mjs` 全绿
  spec: 2026-12-11-sql-multi-database-skeleton.md

## S2 SQLite provider（读链路）

- [x] T4: 写失败测试，固定只读驱动行为
  goal: 临时库文件上完成目录读取（表/列/索引）、SELECT 查询、写语句拒绝、白名单外文件拒绝
  files: test/sqlite-driver.test.mjs
  acceptance: 实现前失败；实现后全绿且不依赖网络
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T4b: 写失败测试，固定策略分类
  goal: SELECT/WITH/PRAGMA 读放行；DML 归为 write 并给出目标表；DDL/ATTACH/VACUUM 归为 write；多语句拒绝；EXPLAIN 只解释查询
  files: test/sqlite-policy.test.mjs
  acceptance: 实现前失败；实现后全绿
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T5: 实现 SQLite provider 七件套
  goal: `connection/driver/catalog/policy/maintenance/runtime/index` 七件套；`sql` hook 满足 P0-1 契约
  files: src/host/data-sources/sqlite/{connection,driver,catalog,catalog-statement,policy,maintenance,runtime,index,sql-shared}.mjs
  acceptance: `getSqlDataSource('sqlite')` 可注册；写策略归为 write 并带目标表；`capabilities.dataMaintenance/structureMaintenance === false`；复用 `connection-worker.mjs` 以 `transport: 'process'` 运行
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T6: 注册到 host 注册层
  goal: `sql-registry.mjs`、`sql-rules.mjs`、`modules.ts`、`supportedAllDataSources` 同源注册
  files: src/host/data-sources/sql-registry.mjs, src/host/data-sources/sql-rules.mjs, src/host/data-sources/modules.ts, src/host/sql-catalog-operation.ts, src/host/sql-template-normalizer.ts
  acceptance: 注册契约测试覆盖 sqlite；`sql-rules` 与 provider quote 一致
  spec: 2026-12-11-sql-multi-database-skeleton.md

## S3 连接输入与客户端

- [x] T7: 连接输入支持 `filePath`
  goal: 校验、指纹、去重都基于真实文件路径；`host/port/username` 对文件型连接不再必填
  files: src/shared/data-sources/types.ts, src/shared/data-sources/sqlite.ts, src/shared/connection-input.ts, src/shared/workbench.ts
  acceptance: 同一文件不同大小写/相对路径得到同一指纹；未配置白名单时明确拒绝
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T8: 客户端 descriptor 与表单
  goal: 数据源选择出现 SQLite；表单只显示文件路径与只读开关；不出现主机/端口/密码
  files: src/client/data-sources/sqlite.tsx, src/client/workspace/connection/connection-form-sqlite.tsx, src/client/data-sources/registry.ts, src/shared/data-sources/registry.ts, src/client/editor.tsx
  acceptance: `npm run typecheck`、`npm run build` 通过；表单不提交假 host/port
  spec: 2026-12-11-sql-multi-database-skeleton.md

## S4 SQL 页写入

- [x] T9: 写失败测试，固定写入行为
  goal: 可写打开下 INSERT/UPDATE/DELETE 返回影响行数；只读打开拒绝写入；人工 DDL 与 `RETURNING` 结果集可用；事务提交/回滚生效；写入目标校验拒绝视图
  files: test/sqlite-write.test.mjs
  acceptance: 实现前失败（默认只读、无写方法、策略拒绝），实现后全绿
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T10: 实现驱动写入与事务收口
  goal: `openSqlite` 按 `credentials.readOnly` 决定文件模式；`executeWrite` 返回 changes；`executeManual` 用 `columns()` 区分结果集与写入；`commit/rollback` 映射 SQLite 事务控制
  files: src/host/data-sources/sqlite/driver.mjs, src/host/data-sources/sqlite/policy.mjs
  acceptance: DML 影响行数正确；DDL 不冒领上次 DML 的 changes；空事务下 commit/rollback 不报错
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T11: 连接表单与提示对齐
  goal: 新建 SQLite 连接默认只读；回填只认显式 `readOnly === true`；提示说明取消只读锁后可写入
  files: src/client/workspace/connection/connection-form-sqlite.tsx, src/shared/data-sources/sqlite.ts
  acceptance: 取消勾选并保存后再次编辑仍为非只读；typecheck 通过
  spec: 2026-12-11-sql-multi-database-skeleton.md

- [x] T12: 脚本拆分按方言声明
  goal: `sql.splitScript` 让人工多语句脚本按 SQLite 规则切分：触发器体整条保留，事务控制单独成条
  files: src/host/data-sources/sqlite/sql-shared.mjs, src/host/data-sources/sqlite/policy.mjs, src/host/data-sources/sqlite/driver.mjs, src/host/query.mjs
  acceptance: `BEGIN; …; COMMIT;` 拆成三条；`CREATE TRIGGER … BEGIN …; END; …` 触发器整条；authorize 不因触发器体内分号误判多语句
  spec: 2026-12-11-sql-multi-database-skeleton.md

## 不在范围

- 附加数据库（ATTACH）、加密库（SQLCipher）、`:memory:`。
- 网格改数与结构维护（对象级建表/改列）；这两项能力位保持 `false`。
- 版本矩阵与真实远程库验收（本地临时文件即证据）。

## 验证记录

- S1：`test/carrier-termination.test.mjs` 3/3（取消终止载体 + 摘除连接；未声明方言只发协作取消；`terminateOnCancel` 形状校验）
- S2 驱动：`test/sqlite-driver.test.mjs` 8/8（真实临时库：只读打开、探针、表/列/索引、SELECT 截断、PRAGMA 读、超大整数、错误透传、白名单与扩展名拒绝）
- S2 策略：`test/sqlite-policy.test.mjs` 8/8（读放行；DML 归 write 并带目标；DDL/ATTACH/VACUUM 归 write；PRAGMA 读=select、写=write；多语句拒绝；EXPLAIN 只解释查询；触发器 DDL 单语句；脚本拆分保留触发器体）
- S3 provider：`test/sqlite-provider.test.mjs` 5/5（注册契约、`authorizeStatement('sqlite', …)` 读写分类、临时库上目录+查询+写入、维护拒绝、filePath 校验与指纹）
- S4 写入：`test/sqlite-write.test.mjs` 6/6（可写打开写入与影响行数、只读打开拒绝、人工 DDL/RETURNING、事务提交回滚、目标校验拒绝视图、失败不冒充成功）
- 注册层：`test/data-source-registry.test.mjs`、`test/source-registry-consistency.test.mjs`、`test/sql-provider-contract.test.mjs`、`test/dialect-registry.test.mjs`、`test/redis.test.mjs`、`test/source-module-contract.test.mjs` 67/67
- `npm run test:sqlite` 27/27；`npm run typecheck` 通过
- 全量：`npm test` 2420 项全部通过（含此前负载敏感的 `test/oracle-types.test.mjs`）
- `npm run docs:check`（能力矩阵已含 sqlite）、`npm run build`、`npm run check:type-only-deps` 通过
- 构建产物核对：`lib/data-sources/sqlite/*.mjs` 9 个文件、`catalog-statement.mjs` 仍只依赖 `sql-shared.mjs`、`lib/file-target.mjs`、`lib/data-sources/sql-registry.mjs` 已注册 sqlite
- 边界：未做真实 UI 端到端（浏览器内建连）验收；ATTACH/加密库/网格维护不在范围
- 已知限制：写入请求被宿主终止（cancel/timeout）时沿用 `effect: 'none'`；SQLite 的语句级原子性与 journal 保证不留下半写，但若提交恰好已完成，回执会偏保守（与只读取消共用同一通道）
- 未提交 git
