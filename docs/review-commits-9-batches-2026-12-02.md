# 九批提交完整性评审（2026-12-02）

## 评审范围与方法

- 仓库：`g:\ai\DSH\dsh-database`
- 分支：`cleanup/d0-redundancy`，HEAD 为 `bace136e`，无子提交。
- 对象：`7ad717c7`、`558f5931`、`5348b9a7`、`93e5037a`、`b9a9555f`、`f4784921`、`36c58234`、`b680e836`、`bace136e`。
- 方式：未在当前工作区 checkout/reset/stash/切分支；用 `git worktree add --detach` 逐个检出到系统临时目录，临时目录内用目录联接指向当前 `node_modules`（只读使用），验证后已删除 worktree 与临时目录。
- 类型检查命令（与 `package.json` 的 `typecheck` 一致）：
  - `node node_modules/typescript/bin/tsc -p tsconfig.host.json`
  - `node node_modules/typescript/bin/tsc -p tsconfig.client.json`
- 环境：Node 24.20.0，TypeScript 7.0.2。九批的 `package.json` 与 `package-lock.json` 完全一致，`npm ci` 闭包比对通过，因此同一套 `node_modules` 对各批有效。
- 本轮只做类型检查与静态核对，未运行完整测试套件；仅对第 1 批的 `pretest` 做了失败复现。

## 总结论

**九批没有一批能在独立检出后通过类型检查。** 第 9 批的干净检出仍有 138 个 host 错误、222 个 client 错误。当前工作区能通过（host/client 均为 0 错误），但依赖的是九批之外的未提交改动（79 个已跟踪文件修改、29 项未跟踪），其中 `src/shared/workbench.ts` 未提交修改约 290 行，并新增未跟踪的 `src/shared/workbench-tabs.ts` 等文件。九批自身不自洽，干净克隆/CI 不能通过。

九批提交时间集中在 2026-12-01 23:54:33–23:58:13（约 3 分 40 秒），提交内容呈现“同一工作树事后切分”的形态；这是观察，不是结论。

## 逐批结论

| # | 提交 | 主题 | host 错误 | client 错误 | 其中未使用符号 | 其他类型错误 | 结论 |
|---|---|---|---|---|---|---|---|
| 1 | `7ad717c7` | build/依赖锁/闸门 | 11 | 69 | 72 | 8 | 有问题 |
| 2 | `558f5931` | shared 契约 | 60 | 88 | 72 | 76 | 有问题 |
| 3 | `5348b9a7` | host 运行时/OceanBase | 138 | 88 | 70 | 156 | 有问题 |
| 4 | `93e5037a` | client workspace | 138 | 190 | 54 | 274 | 有问题 |
| 5 | `b9a9555f` | 数据源视图 | 138 | 194 | 34 | 298 | 有问题 |
| 6 | `f4784921` | SQL 工作台/网格 | 138 | 222 | 11 | 349 | 有问题 |
| 7 | `36c58234` | 测试补齐 | 138 | 222 | 11 | 349 | 有问题 |
| 8 | `b680e836` | 验收脚本/CI | 138 | 222 | 11 | 349 | 有问题 |
| 9 | `bace136e` | 文档归档 | 138 | 222 | 11 | 349 | 有问题 |

参照：干净检出第 9 批，host 退出码 1、138 个错误；client 退出码 1、222 个错误。当前工作区（含未提交改动）host 退出码 0、client 退出码 0。

### 第 1 批 `7ad717c7` — 有问题

- 类型检查：host 11 个、client 69 个错误。该批把 `noUnusedLocals`/`noUnusedParameters` 打开，其中 72 个是刚被新规则暴露的未使用符号；即使不计这 72 个，仍有 8 个真实类型错误。
- 真实错误包括：`preview/index.tsx` 引用了该批尚不存在的 `../src/client/runtime-compat.ts`（第 6 批才加入）、`workspace/parts/feedback/workspace-boundary.tsx` 与 `workspace/shell/browser-window.ts`（第 4 批才加入）；`preview/fixture.ts` 缺少 `WorkspaceBridge.connections`；`src/host-contract.ts` 使用 `HostConnectionHandle.requestRejection` 但类型上不存在；`src/client/index.tsx` 使用 `SessionListState.current` 但类型上不存在。影响：第 1 批依赖后续批次甚至未提交内容，不能独立编译。
- 混入内容：未发现截图、临时文件、压缩包、`lib/`、`artifacts/`、`verify-report/`、`tsbuildinfo` 等生成物；`package-lock.json` 属正常锁文件。`pnpm-workspace.yaml` 被改成占位符：
  `allowBuilds: { esbuild: set this to true or false, oracledb: set this to true or false }`，不是合法布尔配置；当前项目已改用 npm，影响面限于仍使用 pnpm 的人。
- 提交信息：大体相符（锁文件、构建配置、三类审计脚本、安装校验、preview 更新），但未说明版本号从 `0.1.0-alpha.12.87` 直接跳到 `.399`，也未说明删除了 `src/standalone/dsh-tools-stub.ts`。
- 悬空引用：该批在 `package.json` 中新增了 3 个指向不存在文件的脚本：`scripts/lib/css-freshness.mjs`（第 8 批才加入）、`scripts/object-structure-acceptance.mjs`（第 8 批才加入）、`scripts/style-gate-exemptions.mjs`（九批均未加入，仅存在于当前未提交工作区）。影响：`npm run style:freshness`、`test:object-structure`、`test:style-gate:exemptions` 在第 1–7 批直接失败；`test:style-gate:exemptions` 在 HEAD 仍是悬空。
- 测试/文档：该批没有 `test/`、`docs/` 变更。新增审计脚本的测试到第 7 批才出现（`test/acceptance-gates.test.mjs`、`test/execution-target.test.mjs`），文档到第 9 批才出现。
- 额外事实：该批把 `"pretest": "npm run build:ob-jdbc"` 加入 `package.json`，但 `jdbc/pom.xml` 第 3 批才加入。在第 1 批实测 `node scripts/build-ob-jdbc.mjs` 退出码 1，报 `POM file "jdbc/pom.xml" ... does not exist`。影响：第 1–2 批的 `npm test` / `npm run check` 在 pretest 阶段即失败。

### 第 2 批 `558f5931` — 有问题

- 类型检查：host 60 个、client 88 个错误（其中 72 个未使用符号，76 个其他错误）。该批收窄/改写了共享契约，但宿主侧调用方到第 3 批才更新：`src/host/connection-api.ts` 的 `duplicate`、`connection-move` 处理与共享动作类型不匹配，`ConnectionService` 的 `Dialect`/`DataSourceId` 参数不兼容，`src/host/execution-store.ts` 出现 `string | undefined` 传参错误。影响：第 2 批自身不可编译，属“契约先改、调用方后补”的跨批依赖。
- 混入内容：未发现生成物、截图、验证报告、凭据或内网地址。新增的 `src/shared/*.mjs` 与同名 `.ts` 是并存的运行时/类型分层实现（`limits.ts` 只是 `limits.mjs` 的再导出），不是 esbuild 产物（无 sourceMappingURL/生成头）。
- 提交信息：与改动相符，均为 `src/shared` 与 `src/host-contract.ts` 的共享契约收敛。
- 悬空引用：本批无删除。但它引用了虽在第 2 批新增、却未被后续批次完整提交的契约（见“横向问题”中的 `workbench.ts`）。
- 测试/文档：本批没有 `test/`、`docs/` 变更；共享契约测试集中在第 7 批，连接文本文档在第 9 批。

### 第 3 批 `5348b9a7` — 有问题

- 类型检查：host 138 个、client 88 个错误（70 个未使用、156 个其他）。第 3 批新增的宿主文件直接依赖九批中从未提交的 `src/shared/workbench.ts` 成员：`isRecord`、`defaultExecutionSchema`、`ConnectionFolder`、`ConnectionFault`、`executionTargetSchema`、`Result.columnMeta/cellStates` 等；同时 `ConnectionService` 缺少 `ensureAiConnection`。HEAD 的干净检出仍保留这些错误。
- 混入内容：唯一二进制是 `jdbc/licenses/oceanbase-client-2.4.11-sources.jar`（1,043,829 字节）。它不是本仓库构建产物，`THIRD-PARTY-NOTICES.md` 说明它是 OceanBase Connector/J 的对应源码包，用于 LGPL 合规；`jdbc/.gitignore` 已排除 `/target/`。是否可以入库属团队政策，**判断不了**；未发现截图/报告/临时文件。
- 提交信息：主体相符（宿主连接/执行/运行时、OceanBase、JDBC 源码与许可），但夹带了消息未提的 Navicat 宿主侧实现：`src/host/navicat-scan.ts`、`src/host/navicat-sources.ts`、`src/host/connection-import.ts`。Navicat 导入的客户端部分在第 4 批，功能被拆在两批。
- 悬空引用：删除 `src/host/primary-keys.mjs`，但 `test/dml-plan.test.mjs` 仍 `import '../src/host/primary-keys.mjs'`；直到第 7 批才改为 `../src/shared/primary-keys.mjs`。影响：第 3–6 批运行 `npm test` 会在该测试文件加载时失败。
- 测试/文档：本批没有 `test/`、`docs/` 变更；OceanBase/连接运行时文档在第 9 批。

### 第 4 批 `93e5037a` — 有问题

- 类型检查：host 138 个、client 190 个错误（54 个未使用、274 个其他）。本批自身删除 `src/client/workspace/parts/workspace-registry.ts` 和 `connection-form-registry.ts`，但同一批未更新 `src/client/workspace-sources.tsx`，干净检出直接报：
  `src/client/workspace-sources.tsx(5,69): error TS2307: Cannot find module './workspace/parts/workspace-registry.ts'`。
  影响：第 4 批生产代码自身悬空，类型检查新增硬错误；到第 5 批才修复 `workspace-sources.tsx`。
- 混入内容：未发现生成物、截图、验证报告、凭据或内网地址。
- 提交信息：与改动相符（workspace 通用组件、连接表单、Navicat 导入、知识库合并、目录树）。
- 悬空引用：除上述生产文件外，`test/source-module-contract.test.mjs` 仍引用两个已删除的 registry，`test/workspace-registry.test.mjs` 仍引用 `workspace-registry.ts`；两者到第 7 批才处理（前者改导入，后者删除）。
- 测试/文档：本批没有 `test/`、`docs/` 变更。

### 第 5 批 `b9a9555f` — 有问题

- 类型检查：host 138 个、client 194 个错误（34 个未使用、298 个其他）。本批修复了第 4 批的 `workspace-sources.tsx` 悬空导入（干净检出不再出现该 TS2307），但整体仍红，且 client 错误比上一批多 4 个。
- 混入内容：未发现生成物、截图、验证报告、凭据或内网地址。
- 提交信息：与改动相符（Kafka/Redis/Nacos/OceanBase 数据源视图、registry 拆分、Kafka 目录/分区/巡检、Redis 多视图、Nacos 配置）。
- 悬空引用：本批无删除；第 3 批的 `test/dml-plan.test.mjs` 悬空仍在。
- 测试/文档：本批没有 `test/`、`docs/` 变更；数据源测试在第 7 批，文档更新在第 9 批。

### 第 6 批 `f4784921` — 有问题

- 类型检查：host 138 个、client 222 个错误（11 个未使用、349 个其他）。错误数量达到 360，之后三批完全不变。
- 混入内容：未发现生成物、截图、验证报告、凭据或内网地址。
- 提交信息：主体相符（SQL 工作台、编辑器、结果区、网格、对象/结构视图、AI 协作、维护入口、运行兼容层）。删除维护与模板组件在“维护入口”范围内有提及。
- 悬空引用（本批最严重）：
  - 删除 `src/client/maintenance-toggle.tsx`，但 `scripts/style-gate-ui-acceptance.mjs` 仍 `import { MaintenanceToggle } from './src/client/maintenance-toggle.tsx'`。该脚本被 `package.json` 的 `test:style-gate` 引用，也被 `.github/workflows/ci.yml` 的 ui job 执行；九批均未修复，HEAD 仍悬空（当前未提交工作区删掉了这行 import）。影响：干净检出运行 `npm run test:style-gate` 会在打包夹具时失败，CI 的 ui job 不能通过。
  - 同一批删除 `src/client/sql/use-sql-knowledge.tsx`，但 7 个 `scripts/knowledge-*-ui-acceptance.mjs` 仍导入它（`knowledge-async`、`knowledge-concurrency`、`knowledge-execution-owner`、`knowledge-execution-ui`、`knowledge-order`、`knowledge-stop-transport`、`knowledge-tidy-order`）。这些脚本已不在 `package.json` 的 npm 脚本中，属孤立脚本；是否仍应保留，**判断不了**，但文件层面是悬空引用。
  - `scripts/ui-behavior.mjs`、`ui-region-acceptance.mjs`、`ui-region-gate.mjs`、`installed-business.mjs`、`region-ga08-09/*` 仍以 `.db-maintenance-toggle` 选择器断言；HEAD 的 `src` 中只有 CSS 生成物/分片保留该 class，没有 TSX 再渲染它。影响：这些 UI 验收在选择器等待阶段会超时；本轮未运行 UI 验收，实际失败点未逐条取证。
- 测试/文档：本批没有 `test/`、`docs/` 变更；对应测试在第 7 批，文档在第 9 批。

### 第 7 批 `36c58234` — 有问题

- 类型检查：host 138 个、client 222 个错误，与第 6 批完全相同。本批只改 `test/`，不修 `src`，所以不能改变红灯。
- 混入内容：`test/` 内只有测试、fixture、helper；未发现截图、验证报告、生成物、凭据。删除了 `test/helpers/source-registries.ts` 与 `test/workspace-registry.test.mjs`，本批内无其他引用（已核对），删除本身不悬空。
- 提交信息：与“补齐回归测试”相符。
- 悬空引用：本批把第 3 批的 `test/dml-plan.test.mjs` 改为引用 `src/shared/primary-keys.mjs`，把第 4 批的 `test/source-module-contract.test.mjs` 改为不再引用已删除的 registry；但修复发生在删除后第 3–4 批，不是同一批。
- 测试/文档：本批是唯一新增测试的批次（205 个 `test/` 文件变更），但没有 `docs/` 变更；它也无法覆盖第 8 批之后才出现的 `scripts/lib` 新模块。

### 第 8 批 `b680e836` — 有问题

- 类型检查：host 138 个、client 222 个错误，仍与第 6 批相同。该批的 CI 工作流在 `check` job 中执行 `npm run check`，其第一步链包含 `typecheck`；干净检出必然失败。
- 混入内容：除 `scripts/lib/css-freshness.mjs` 等脚本模块外，修改了生产构建脚本 `scripts/build.mjs`：加入 `sourcemap: true`、浏览器 `target: ['chrome80']`、扩展 `platformModules`、改写 ModuleLoader banner/footer，并让 `build.mjs` 依赖 `scripts/lib/css-freshness.mjs` 的 `embeddedDatabaseCss`。这些是构建/产物变更，不属于提交信息所称的“验收脚本与 CI 执行入口”。
- 提交信息：与改动不完全相符。“CI 工作流同步为已验证的验收子集”无法由干净检出复现：`npm run check` 因 typecheck 失败，ui job 的 `npm run test:style-gate` 因第 6 批留下的 `maintenance-toggle.tsx` 悬空导入而失败。影响：CI 两个 job 都不能通过。
- 悬空引用：删除 `scripts/kafka-message-read-layout.mjs`，本批内无引用（已核对），不悬空。新增 13 个 `scripts/lib` 模块，其中 `browser.mjs`、`fixture-server.mjs`、`css-freshness.mjs`、`free-port.mjs`、`color.mjs`、`probe-sabotage.mjs`、`installed-api.mjs`、`knowledge-ui-fixture.mjs`、`start-and-wait.ts` 在 `test/` 中无直接引用；`acceptance-shared.mjs`、`changed-files.mjs`、`visible-overflow.mjs`、`package-policy.mjs` 有 1–2 处测试引用。
- 测试/文档：本批 `test/` 变更 0 个、`docs/` 变更 0 个；它本身是验收基础设施，但没有为本批新增的 `scripts/lib` 模块补单测。

### 第 9 批 `bace136e` — 有问题

- 类型检查：host 138 个、client 222 个错误，终态仍不可编译。作为九批的收尾，没有把前八批的 `src` 修到可编译。
- 混入内容：新增/修改 `docs/`、`.trae/documents/`、`.cursor/rules/dsh-core.mdc`、`agents.md`。其中 `.trae/documents/ui-verification/stage-c/*` 是验收记录，`.trae/documents/ui-redesign-*.html` 是设计稿；该批提交信息明确写了“同步 stage-c 验收记录与 Cursor 规则”，按“文档提交”看是相符的。未发现二进制截图、压缩包、`lib/`、`artifacts/`、`verify-report/`。`.trae/` 在 `.gitignore` 中但仍被跟踪，属历史状态，不影响类型检查。
- 提交信息：与改动相符（架构评审结论、数据源文档、README/SECURITY、打包与工作台文档、评审分册）。
- 悬空引用：本批无删除/改名；但前批留下的 `scripts/style-gate-ui-acceptance.mjs` 与 7 个 knowledge 脚本悬空仍在。
- 测试/文档：本批只有文档，无测试；它补了前几批的文档，但补不回编译状态。

## 横向问题

### 1. 九批共同缺一份共享契约，是全部红灯的根因

九批中没有任何一批修改 `src/shared/workbench.ts`，但第 3–6 批的宿主/客户端代码大量依赖其中未提交的成员：

- `isRecord`、`defaultExecutionSchema`、`executionTargetSchema`
- `ConnectionFolder`、`ConnectionFault`
- `Result.columnMeta` / `Result.cellStates`
- `ConnectionInput.tenant` / `ConnectionInput.cluster`
- `SqlDialect` 包含 `oceanbase-oracle`
- `WorkspaceBridge.connections`
- `ConnectionService.ensureAiConnection`

当前工作区未提交的 `src/shared/workbench.ts` 增加了其中大部分定义（约 +290 行），并新增未跟踪的 `src/shared/workbench-tabs.ts`；另有 `src/client/connection-bridge.ts` 等桥接改动，以及未跟踪的 `src/client/sql-pickers-slot.tsx` 等。把工作区改动纳入后，typecheck 从 360 个错误变为 0。影响：九批不能形成可编译的独立交付物；`npm ci && npm run typecheck` 在干净克隆上必失败。

### 2. 删除/改名与引用更新不同批

| 删除/改名 | 所在批 | 仍引用者 | 修复批 |
|---|---|---|---|
| `src/host/primary-keys.mjs` | 3 | `test/dml-plan.test.mjs` | 7（改为 `src/shared/primary-keys.mjs`） |
| `src/client/workspace/parts/workspace-registry.ts`、`connection-form-registry.ts` | 4 | `src/client/workspace-sources.tsx`（生产代码）；两个测试文件 | 5（生产代码）；7（测试） |
| `src/client/maintenance-toggle.tsx` | 6 | `scripts/style-gate-ui-acceptance.mjs`（CI 使用） | 九批未修；仅当前未提交工作区修复 |
| `src/client/sql/use-sql-knowledge.tsx` | 6 | 7 个 `scripts/knowledge-*-ui-acceptance.mjs` | 九批未修 |
| `.db-maintenance-toggle` DOM/选择器 | 6（组件删除） | 多个 ui/region/installed 验收脚本 | 九批未修；HEAD 的 `src` 无 TSX 渲染该 class |

未发现悬空的删除：`src/client/png.d.ts`、`src/standalone/dsh-tools-stub.ts`（第 1 批）、`src/host/data-sources/{mysql,oracle}/{explorer,knowledge}.ts`、`oracle/template-parser.ts`（第 3 批）、`maintenance-review.tsx`、`sql-template-library.tsx`（第 6 批）、`test/helpers/source-registries.ts`（第 7 批）、`scripts/kafka-message-read-layout.mjs`（第 8 批）。

### 3. `package.json` 脚本目标缺失

| 提交范围 | 缺失的脚本目标 | 影响 |
|---|---|---|
| 第 1–7 批 | `scripts/lib/css-freshness.mjs` | `npm run style:freshness`、`npm run style:gate` 失败 |
| 第 1–7 批 | `scripts/object-structure-acceptance.mjs` | `npm run test:object-structure` 失败 |
| 第 1–9 批 | `scripts/style-gate-exemptions.mjs` | `npm run test:style-gate:exemptions` 失败；HEAD 仍缺失，仅当前未提交工作区存在该文件 |
| 第 1–2 批 | `jdbc/pom.xml`（`pretest` 需要） | `npm test` / `npm run check` 在 pretest 失败，已实测退出码 1 |
| 第 1–6 批 | `test/oceanbase-*.test.mjs` | `test:ob` 无匹配测试文件（第 7 批才加入） |

### 4. 生成物、临时文件、截图、验证报告、凭据

- 九批中未发现 `lib/`、`artifacts/`、`verify-report/`、`.screenshots/`、`*.tgz`、`*.log`、`tsconfig.tsbuildinfo`、图片等生成物或临时文件。
- 唯一二进制：`jdbc/licenses/oceanbase-client-2.4.11-sources.jar`（1.0 MB，第 3 批），第三方源码包，非本仓库生成物；是否符合“二进制不入库”的团队政策，**判断不了**。
- 第 9 批的 `.trae/documents/ui-verification/stage-c/*` 属验收/验证记录，但该批就是文档归档批，提交信息已声明；不视为夹带。
- 未发现真实凭据。扫描命中的 22 处“password/secret”均为字段名或测试夹具值（如 `fixture`、`old`、`p@ss`、`A26C4BB8258A` 用于断言不外泄）；40 处私有 IP 均为测试/验收夹具中的合成地址（`10.0.0.x`、`10.10.1.11`、`192.168.1.19` 等），`src` 与配置中没有内网资产地址。这些合成地址是否违反团队“不得出现内网地址”的字面规则，**判断不了**。

### 5. 提交信息与实际改动

- 基本相符：第 2、4、5、6、7、9 批。
- 相符度不足/夹带：
  - 第 1 批：版本 `.87 → .399`、删除 `dsh-tools-stub.ts`、留下 `pnpm-workspace.yaml` 占位符均未在消息中体现；新增的 3 个脚本目标在第 1 批不存在。
  - 第 3 批：夹带 Navicat 宿主侧实现（`navicat-scan.ts`、`navicat-sources.ts`、`connection-import.ts`），消息未提；客户端部分在第 4 批，属一个功能跨两批。
  - 第 8 批：修改生产 `scripts/build.mjs`（sourcemap、chrome80 target、ModuleLoader 包装、依赖 css-freshness），消息只写“验收脚本与 CI”；“已验证”与实际干净检出失败不符。

### 6. 测试与文档批次分布

- 第 1–6 批：`test/` 变更 0 个、`docs/` 变更 0 个。测试全部集中在第 7 批（205 个 `test/` 文件），文档集中在第 9 批。
- 第 7 批：只有测试，没有文档；覆盖前 6 批，但不能覆盖第 8 批之后新增的 `scripts/lib` 模块。
- 第 8 批：`test/` 变更 0 个、`docs/` 变更 0 个；新增 13 个 `scripts/lib` 模块，其中 9 个在 `test/` 中无直接引用（见上）。
- 第 9 批：只有文档，没有测试。

## 判断不了的事项

1. `jdbc/licenses/oceanbase-client-2.4.11-sources.jar` 是否应入库（第三方源码包，许可归档用途）——取决于团队二进制入库政策。
2. 测试夹具中的合成私有 IP 是否违反“不得出现内网地址”的字面规则——它们从上下文看是虚构数据，不是真实资产。
3. 7 个 `scripts/knowledge-*-ui-acceptance.mjs` 是否计划删除——已不在 npm 脚本中，但文件仍保留并导入已删除模块。
4. 第 8 批“CI 已验证”的结论是否来自带未提交改动的工作区——无法从提交内容确认。
5. 当前未提交改动是否计划作为下一批提交——分支上 `bace136e` 无子提交，无法确认。

## 复现要点

```powershell
# 临时检出（不触碰当前工作区）
git worktree add --detach $env:TEMP\dsh-review\<sha> <sha>
# 在临时 worktree 内联接当前 node_modules 后执行
node node_modules/typescript/bin/tsc -p tsconfig.host.json
node node_modules/typescript/bin/tsc -p tsconfig.client.json
```

关键对照结果：

- 干净检出 `bace136e`：host 退出码 1（138 错误），client 退出码 1（222 错误）。
- 当前工作区：host 退出码 0，client 退出码 0；`git diff --stat` 为 79 个文件、+4610/−2012，另有 29 项未跟踪。
- 第 1 批 `node scripts/build-ob-jdbc.mjs`：退出码 1，`POM file "jdbc/pom.xml" ... does not exist`。
- 临时 worktree 与目录链接已删除，主仓库 `node_modules` 与当前工作区未被修改。
