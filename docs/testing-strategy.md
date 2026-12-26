# 测试体系规范（强制）

生效日期：2026-12-18。依据：[测试体系评审与重设计方案（2026-12-17）](test-suite-review-2026-12-17.md) 与 [代码评审章程](code-review-charter.md)。

**适用范围**：`test/` 下全部测试、测试辅助与测试评审。新增或修改测试、新增功能落地测试前先读本文；违反本文视为该次改动未完成。可执行门禁是 `test/guards/test-organization.test.mjs`（规则实现 `test/support/organization-rules.mjs`）。

## 1. 目的与原则

1. 测试按**被保护的行为契约**组织，不按迭代批次/日期/评审轮次组织。
2. 断言可观察结果（返回值、状态、副作用、调用与不调用），不用源码/样式文本正则代替行为（§8 登记的结构不变量除外）。
3. 五层分离：单元 / 契约 / 受控集成 / 架构守卫 / 真实环境与 UI 验收，各有目录、入口、依赖边界与耗时预算。
4. 一测一契约、失败可定位：标题写清条件与期望；AAA 结构；错误路径同时断言错误形态与副作用。
5. 单一测试基础设施：临时目录、受控服务、worker fixture、TSX 加载器统一放 `test/support/`，禁止用例内复制私有运行时。

## 2. 五层模型

| 层 | 目录 | 职责 | 依赖 / 替身边界 | 入口 | 目标耗时 |
| --- | --- | --- | --- | --- | --- |
| L1 单元 | `test/unit/**` | 纯函数与领域规则：policy、plan/DML/DDL、parser、formatter、校验 | 无 IO、无子进程、无真实计时器；同步 | `npm run test:unit` | ≤ 15 s |
| L2 契约 | `test/contract/**` | 注册表、工具面、schema、协议、存储格式、golden 快照、依赖边界 | 真实注册/纯模块；无子进程 | `npm run test:contract` | ≤ 30 s |
| L3 受控集成 | `test/integration/**` | 真实 ConnectionService / ExecutionStore / SQLite / worker fixture / 受控服务下的生命周期、取消、重试、代次、回执、竞态 | 真实组件 + `test/support` 替身 + 临时目录 | `npm run test:integration` | 其余 |
| L4 架构守卫 | `test/guards/**` | 少数结构不变量（清单制，≤ 8 文件） | 只允许依赖图/清单/生成物校验 | `npm run test:guards` | ≤ 10 s |
| L5 真实环境 / UI | `scripts/`（不改动） | 浏览器 UI、真实数据库、宿主与安装验收 | Playwright / 真实实例 | `test:behavior`、`test:ui`、`test:live:*` | 分开报告 PASS/FAIL/NOT_RUN |

快车道 `npm run test:fast` = unit + contract + guards（PR 每轮）；`npm test` 全量（合并前 / nightly）。L5 不混入 `npm test`。

**某用例应该放哪层：**

- 只 import 纯模块、无 `fs` 写/子进程/worker：L1。
- 检查注册表/工具清单/schema 快照/依赖边界/协议形状，不启真实服务：L2。
- 启真实 `ConnectionService`/`ExecutionStore`/SQLite/worker 子进程，或用临时目录写盘：L3。
- 检查依赖方向、facade 清单、包闭包、文档真值、测试组织：L4。
- 需要浏览器 DOM、真实数据库或桌面宿主：L5（留 `scripts/`）。

## 3. 目录与命名

1. 目录镜像 `src/` 域：`unit/{shared,host,client}/`（host 下可有 `dialects/`、`ai/`、`redis/`、`kafka/`、`nacos/`、`sql/`）、`contract/{ai-tools,data-sources,host,boundaries}/`、`integration/{host,sql,dialects,redis,kafka,nacos,ai,client}/`、`guards/`、`support/`、`fixtures/`。
2. `test/` 顶层只允许：`unit/`、`contract/`、`guards/`、`integration/`、`support/`、`fixtures/`（守卫 R1）。
3. 文件名 `kebab-case <subject>.test.mjs`；subject 为模块或能力。禁止日期、`B-xx`、`F3-03`、`repair`、`review`、`regressions`、`fix`/`fixes`、`batch`、`cleanup` 等批次词（守卫 R2）。
4. 同一 subject 多场景用 `describe('<subject>', ...)`；独立契约不强行合并。为减少 Node 子进程启动与模块冷启动开销，同目录小文件可按性能收口物理合并为单个 `.test.mjs`：源文件内容用 `// ---- <basename> ----` 标记并以 `{ ... }` 块隔离，静态 `import` 提升去重，测试标题、断言与超时保持不变；语义上的独立契约不因物理合并而合并，old→new 映射记录在性能文档。
5. `test/fixtures/` 保持原位：受控 worker、快照、UI fixture。

## 4. 标题规范

1. 标题用行为描述：英文三段式（`<subject>: <condition> → <expected outcome>`）或中文行为标题均可，同一文件只用一种语言；失败时能直接读出自哪个条件。
2. 禁止迭代编号、`B-xx`、`F3-03`、`P01` 等计划编号前缀、`review fixes:`、日期（守卫 R3）。
3. 注释可用中文；同一文件不混中英标题，中英混写由评审清单把关。
4. 表驱动生成用例时，模板标题里的插值变量应表达条件/期望（如 `${point}`, `${code}`），不要塞入编号。

## 5. 用例设计

1. **一测一契约**：一个 `test` 只承诺一件事；断言 ≤ ~10 条。
2. **AAA**：Arrange / Act / Assert 清晰分段，不在断言之间插入实际动作。
3. **表驱动**：多组输入用 `for (const row of CASES) test(name, ...)` 生成独立用例，失败按行定位。
4. **错误路径**：同时断言错误形态（错误码/消息/类型）与副作用/状态（零派发、无落盘、回滚）。
5. **缺陷回归**：先证明旧实现 RED，再修到 GREEN；修复后做反向变异确认断言不是恒真。
6. **禁止自证与同义反复**：不能只断言被测函数返回了刚塞进去的值而不验证规则；布尔断言需能区分正反输入。

## 6. 禁止事项（守卫可自动检查的标注对应规则）

| 禁止 | 规则 | 替代 |
| --- | --- | --- |
| 非守卫用例 `readFileSync` 读 `src/`、`scripts/`、`style.css`、`theme.css`、`style-css.ts` 做正则/文本断言 | R4 | 真实行为断言 / 导出纯函数合成输入 / 移 L5 Playwright；结构不变量归 `test/guards/` |
| 用例内嵌 esbuild | R5 | `test/support/tsx-harness.mjs`（仅另一个例外：既有 `test/support/ob-jdbc-fixture.mjs`） |
| 用例内嵌 React hook runtime / 私有模块映射副本 | 评审约束 | `test/support/tsx-harness.mjs` |
| 直接改 `process.env` 不恢复 | R6 | `test/support/with-env.mjs` 的 `withEnv(t, patch)` |
| 跨测试共享可变状态 | 评审约束 | 每个用例自行构造 + 临时目录 + `t.after` 清理 |
| 无登记的 `skip`/`todo` | 评审约束 | 删除或登记为 `NOT_RUN` 并写原因 |
| 靠 `sleep` 依赖顺序 | 评审约束 | `waitForCondition`（`test/support/wait-for.mjs`）有界等待 |
| 分号链式 `; assert` 压缩写法 | 评审约束 | 多行 / 拆分契约 |

## 7. 测试基础设施 `test/support/`

唯一允许的测试辅助目录；新 helper 只能加在这里（`test/fixtures/` 只放受控 fixture 数据/worker）。

| 模块 | 用途 |
| --- | --- |
| `temp-dir.mjs` | `temporaryDirectory(t, prefix)`：创建临时目录并注册 `t.after` 清理（含 Windows EPERM/EBUSY 重试） |
| `connection.mjs` | `connectionInput(overrides)`：连接输入构造器 |
| `ai-harness.mjs` | 原 `ai-tool-harness`：真实注册层 + 受控 ConnectionService、分开计量 modelCalls/dispatch/driver |
| `worker-harness.mjs` | `spawnHostWorker(t, {entry,input,testOnly,workerData,connectionId,deadlineMs})`：启动真实 Host worker 子线程，等待消息，默认 10 s deadline |
| `tsx-harness.mjs` | 唯一 esbuild 入口：转译 + 受控 hook runtime + `require` 映射 + `bundleWithMetafile` 闭包分析（`createHookRuntime` / `loadTsxModule` / `walkNodes` / `findNodes`） |
| `with-env.mjs` | `withEnv(t, patch)`：修改 `process.env` 并在 `t.after` 恢复；`undefined` 表示删除 |
| `wait-for.mjs` | `waitForCondition(check, {timeoutMs, message})` 有界轮询 |
| `dependency-boundaries.mjs` | 包边界分析辅助（esbuild metafile 判定） |
| `runtime-providers.mjs`、`shared-query.mjs`、`template-dispatch.mjs`、`oracle-type-matrix.mjs` | 数据源注册与模板派发的小型受控入口 |
| `memory-password-protector.ts` | 测试用可逆密码保护器 |
| `ob-jdbc-fixture.mjs` | OceanBase Oracle 测试用 worker 打包（现有 esbuild 例外项） |
| `oceanbase-bridge.mjs` | OceanBase JDBC 桥接共享 setup：jar/classpath/跳过判定、`fixture(t)` 桥接夹具与桥接/方言符号再导出 |
| `ob-workflow-fixture.mjs` | OB 工作流夹具：`input(extra)` 连接输入与 `fixture(t)` 真实 ConnectionService + 打包 worker 夹具 |
| `database-lifecycle.mjs` | 连接生命周期共享 setup：`setup(t, ownerExists)` / `openService(t, url, protector)`、连接输入与可逆密码保护器再导出 |
| `execution-store-fixture.mjs` | 执行历史夹具：`store(t)` 在临时目录创建 `ExecutionStore` 并注册 `t.after` 清理 |
| `kafka-lifecycle-fixture.mjs` | Kafka 生命周期夹具：真实 ConnectionService + 队列 worker，`createKafkaLifecycleFixture(t, environment)` / `KAFKA_LIFECYCLE_CASES` |
| `redis-target-fixture.mjs` | Redis 目标夹具：marker 读写/有界等待与受控 Worker 生命周期辅助 |
| `sql-operation-fixture.mjs` | SQL 操作生命周期夹具：`createSqlOperationFixture(t, dialect, environment)`、`waitForSqlOperation`、`occupySqlOperation` |
| `organization-rules.mjs` | 测试组织规范的纯函数实现（守卫使用） |
| `browser-startup-cleanup.mjs` | 浏览器启动失败清理用例共享的 `registerStartupCleanupCases(cases)`：启动脚本 + B28 preload、断言退出码/错误文本/资源关闭顺序/端口可重绑 |

**规则：**
- 临时目录必须通过 `temporaryDirectory(t, ...)` 或 `t.after` 清理。
- worker 子进程使用 `spawnHostWorker`；必须给 deadline（默认 10 s），`t.after` 终止 worker。
- 修改环境变量必须走 `withEnv`。
- 新增 support 模块必须在本文表格登记。

## 8. 架构守卫（L4）

守卫入口为清单制，总数 8 个 `.test.mjs` 文件；复杂守卫可拆为同目录 `*.guard.mjs` 模块，由入口文件 import 注册。每个入口都必须能用合成样本/故障注入证明会红：

| 守卫入口（测试文件） | 包含的守卫模块 | 保护的不变量 |
| --- | --- | --- |
| `test-organization.test.mjs`（重命名守卫入口） | `organization-rules.mjs` | R1–R7：测试目录/命名/标题/文本断言/esbuild/env 写入/基线棘轮（当前基线为空 = 严格模式） |
| `client-dependency-boundary.test.mjs` | `client-css-token-invariants.guard.mjs` | `src/client` 不得静态依赖 `src/host`；`src/shared` 仅依赖 shared/browser 包；客户端 `--db-*` CSS token 定义-引用一致 |
| `package-runtime-closure.test.mjs` | `source-provider-boundary.guard.mjs` | 发布包闭包与 `files` 白名单一致；Host `src/` 依赖边界（不得跨 provider 私有导入） |
| `package-scripts.test.mjs` | `acceptance-entry-invariants.guard.mjs` | package 运行时策略/CI diff-base/verify:modules 清单；acceptance 入口脚本装配不变量 |
| `doc-truth-gate.test.mjs` | — | 文档真值（`evaluateReadmes` 纯函数双向验证） |
| `execution-target.test.mjs` | — | SQL 执行目标必须经 `executionTargetSchema` 解析 |
| `host-ui-boundaries.test.mjs` | `host-dialog-boundary.guard.mjs`、`host-shortcut-boundary.guard.mjs` | 宿主对话框/快捷键边界约束 |
| `structure-gates.test.mjs` | `host-shared-facades.guard.mjs`、`worker-security-invariants.guard.mjs` | re-export 垫片/重复函数/facade allowlist；connection-worker 凭据装配与结果路由结构不变量 |

`npm run style:build:check` 作为生成物无漂移 gate 保留，不计入守卫文件数。

**新增守卫**：必须在此表登记，并在守卫文件内含合成输入红/绿用例或故障注入说明。

## 9. 分层入口与 CI

| 命令 | 内容 |
| --- | --- |
| `npm run test:unit` | `test/unit/**/*.test.mjs` |
| `npm run test:contract` | `test/contract/**/*.test.mjs` |
| `npm run test:guards` | `test/guards/**/*.test.mjs` |
| `npm run test:integration` | `test/integration/**/*.test.mjs` |
| `npm run test:fast` | 单次 `node --test` 传入 unit + contract + guards 三个 glob |
| `npm test` | 全量 `test/{unit,contract,guards,integration}/**/*.test.mjs`（不写 `--test-concurrency`，按文件默认并行） |

- 并行口径：Node test runner 每个测试文件独立子进程，并发只跨文件；文件内用例保持串行。`test` / `test:integration` / `test:fast` 不传 `--test-concurrency`，直接走 Node 默认文件级并行（`os.availableParallelism()-1`；本机 20 逻辑核为 19，CI 4 核为 3），不依赖自建 runner 或额外环境变量。本机（2026-12-21，Node v22.23.2，Load ~16–28%）实测：全量 `npm test` 36.12s / 34.99s（连续 2 次，3386 用例 / 0 失败）；`test:integration` 32.96s（1455 用例 / 0 失败）；`test:unit` 11.16s（1717 用例）；`test:fast` 13.06s（1931 用例）；`test:contract` 2.83s（129 用例）；`test:guards` 1.96s（85 用例）；`typecheck` 1.9s。测试文件数 345 → 152（同目录碎片文件物理合并 65 组、−214 文件，新增/拆分后净 −193；unit 52 / contract 12 / guards 8 / integration 80）。作为对照，2026-12-18 在 Load ~72% 下全量为 95.8–99.9s / 345 文件，绝对耗时含负载差异。详细记录与 old→new 映射见 `docs/plans/test-suite-performance-2026-12-18.md` §8。

- CI 保留全量 `check` 作业（`npm run check`），新增 `fast` 作业在 PR 上运行 `npm run test:fast`。
- 失败必须分类：`product`（产品行为错）/ `test`（测试自身问题）/ `environment`（环境缺失，登记 `NOT_RUN`）。不得用“总数通过”掩盖部分跳过或环境未运行。
- 当前已知环境项：`connection-native-loader.mjs` 已补 `@redis/client` 映射，`connection-worker-redis.test.mjs` 的 8 条 Redis worker 用例在 Node 22.23.2 实测通过；唯一剩余失败为 `structure-gates.test.mjs` 的 `needsGroup` 重复常量存量红（不改 `src/`）。Node 24 CI 仍保留复核。

## 10. 覆盖台账与变更流程

1. `docs/test-coverage-map.md` 为 `src/` 模块 → owner 测试/层/状态的唯一台账；新增 `src/` 模块必须登记 owner 测试或显式“未覆盖 + 原因”。
2. 批次/迭代信息只进 commit message、PR 描述与 `docs/plans/`，不进测试文件名/标题。
3. 删除、合并或改写既有测试必须附 old→new 用例映射与理由（非契约文案/布局由 L5 Playwright 覆盖需给出脚本项；否则保留为待批准项）。
4. 不得在评审/迁移中静默减少行为覆盖；不得用修改断言掩盖产品回归。
5. 源文件迁移/重命名后同步更新 `organization-baseline.json` 中已消除的条目（只减不增）。

## 11. 评审清单（PR 评审与 AI 自查 10 条）

1. 用例放在正确的层，且镜像受测模块域。
2. 文件名与标题合规：无日期/批次编号/`review fixes:`/中英混写。
3. 无源码/样式文本正则断言（守卫与登记例外除外）。
4. 无私有运行时：TSX 走 `tsx-harness`，worker 走 `worker-harness`。
5. 一个 `test` 只承诺一个契约，断言 ≤ ~10 条。
6. 错误路径同时覆盖错误形态与副作用/状态。
7. 使用 `test/support/` 共享 helper；临时目录有清理；env 走 `with-env`。
8. 无未登记 `skip/todo`，无依赖顺序的 `sleep`。
9. 缺陷回归有 RED→GREEN 证据。
10. `docs/test-coverage-map.md` 台账已更新；聚焦测试通过并给出命令与结果。

## 12. 迁移期规则

- `test/guards/organization-baseline.json` 冻结迁移开始时的存量违规（R1–R7 键集合）；守卫对任何新增违规报红，基线只能收缩。
- 每一波迁移结束更新基线为当前库存；清零后删除该文件，守卫进入严格模式（仅接受违规集合为空）。
- 迁移记录与每波 old→new 映射见 `docs/plans/test-suite-migration-2026-12-17.md`。