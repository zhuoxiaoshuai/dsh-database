# 架构优化进度

[分阶段方案](architecture-optimization.md)

## 阶段 0 · 建立基线

2026-12-12 在 Windows PowerShell 和 Node.js v24.20.0 上实施。实现阶段使用 GPT-6.2 Sol Medium，由主代理独立复核。

- 分支 `cleanup/d0-redundancy`，HEAD `c3fcbb7de970eeb5bd145e91df10aae61e80ae52`，与上游基线一致。
- 开始时跟踪文件无未提交改动。`tools/uu-channel-release/` 有四个既有未跟踪文件，已保留。
- 本阶段新增方案和进度文档，并在 `docs/plans/README.md` 登记入口。测试改动限于 `test/client-dependency-boundary.test.mjs`、`test/package-runtime-closure.test.mjs`、`test/pure-sql-boundary.test.mjs` 及共用的 `test/helpers/dependency-boundaries.mjs`。

### 依赖基线与校验

| 边界 | 执行的检查 |
| --- | --- |
| Shared | 80 个运行时源文件全部作为浏览器构建入口。检查本仓传递依赖与可见包导入，拒绝 Shared 之外的本仓模块、React、Cordis、Host / Client 平台包、Node 内置模块和已知原生驱动 |
| Client | 复用 DSH 浏览器入口的 esbuild 依赖闭包、Oracle 时间规则的正向断言及初始化 SQL 的排除断言，扩展对 Host 入口和已知驱动的检查。保留扫描全部 Client TS / TSX 文件的现有结构检查 |
| Host 和 SQL 规则 | Host 使用 `src/index.ts`、`src/serve.ts`，SQL 规则使用 `src/host/query-policy.mjs`。复用 `verifyHostBoundary` 对常规原生模块及驱动的断言，补充 Worker 入口、SQL / Redis 执行注册、各来源组装入口、Nacos HTTP、Redis 客户端组装和 `node:sqlite` |
| 故障注入 | esbuild 从内存编译十种导入或重导出。包括 Shared 指向 Client / Host、React、Cordis、Node 和数据库驱动的引用，Client 的 Host / 驱动引用，以及 Host / SQL 共用门禁的 Nacos HTTP 和 SQLite 内置驱动引用。断言检查应失败的门禁及对应模块名 |

本阶段检查 esbuild 可解析的运行时引用，覆盖静态 import、re-export 和可解析的动态 import。运行时计算出来的路径以及编译会剥离的类型引用需由调用链和既有类型检查复核。旧规则使用模拟 esbuild 元数据验证外部动态驱动导入，该断言继续保留。

保留 `src/host/shared` 下的兼容 facade 及 Shared TS / MJS 镜像。SQL Host 模块可使用方言 `policy.mjs`、`sql-shared.mjs`、`catalog-statement.mjs` 和来源的 `runtime.mjs`。PostgreSQL、Kafka 的连接配置模块在目前 Host 图中可达。Nacos 的标记处理和配置保护也在图中，Nacos 的实际 HTTP 访问由 Worker 执行。这些依赖通过真实入口的闭包验证，无需测试白名单。

### 验证记录

| 环境或范围 | 本阶段结果 |
| --- | --- |
| 依赖与结构定向测试 | 36 / 36 通过，含十种内存故障注入 |
| 受控运行映射 | 定向测试验证构建映射中每个运行源文件唯一、相对依赖闭合，并验证四个 Worker 文件和 `lib/shared/sql-lex.mjs` 的兼容入口 |
| 首轮 `npm run check` | 与阶段 0 实施并行启动。类型依赖、类型检查、文档检查和 JDBC 前置通过。全量测试 2592 项中 2590 通过、1 跳过、1 失败。失败为系统 Bash 无法运行 `bash -n`，同一测试文件改用沙箱外的 Git Bash 后 9 项均通过。另行运行的样式一致性检查通过 |
| 完成后的 `npm run check` | 沙箱外使用 Git Bash。类型依赖、类型、文档、测试、样式及构建均通过。2604 项测试全部通过，0 失败、0 跳过、0 取消 |
| `npm run test:package-closure` | 6 项通过。`npm pack --dry-run` 列出 192 个文件，包内相对依赖、Client loader 和发布清单均通过 |
| 发布包及安装 | 实际 tgz 发布、安装版 Desktop、真实 DSH 宿主均为 `NOT_RUN` |
| 数据库和 UI | 全量测试含本地 SQLite 的既有用例。外部数据库实连及专项 UI 验收为 `NOT_RUN`。阶段 1 单独核对 SQLite、PostgreSQL 和 CSV 表格入口的行为 |

定向命令

```powershell
node --experimental-strip-types --test test/client-dependency-boundary.test.mjs test/pure-sql-boundary.test.mjs test/package-runtime-closure.test.mjs test/structure-gates.test.mjs
```

本地 `1.0.27` Windows 构建产物 SHA-256

| 产物 | SHA-256 |
| --- | --- |
| `lib/index.js` | `82ceb568a6bee5496821c01cb42c27939e88dd3f45ba3f2c5097f6ccafa9de3f` |
| `lib/client.js` | `aa9bf39ff2f0aaa07a6a946cb73e2ed00446d44634d023ad3a5098511b07015d` |
| `lib/connection-worker.mjs` | `3859e2a59d8db2233014d51e8c67f593acb0004b8b0a0598b3bb07fab4870219` |

### 交接

如需回滚，撤回本阶段新增的文档和测试改动即可。下一步是阶段 1，由 GPT-6.2 Sol High 逐项建立 CSV 和缓存缺陷的旧实现失败证据。等待用户明确继续后再开始实现。

## 阶段 1 · CSV 与维护能力缺陷

从分支 `cleanup/d0-redundancy` 的工作树继续，HEAD 为 `c3fcbb7de970eeb5bd145e91df10aae61e80ae52`。保留阶段 0 的文档及门禁改动，以及原有的四个未跟踪发行工具文件。实施范围是以下四个缺陷。每项先加回归并记录原实现结果，再单独核对修复和回滚边界。

| 缺陷 | 回归与实施方案 |
| --- | --- |
| B01 · 文件读取归属 | 在真实 CSV 弹窗内控制两个 `File.text()` 的完成顺序，断言读取中的旧预览退出且无法导入，后选文件先完成时能正常使用，先选文件迟到成功或失败均不影响后选文件。同步标记当前读取，切换文件时立即清除其前一份派生状态，仅当前读取可更新预览和报错 |
| B02 · 字段精确匹配 | 用 PostgreSQL 的 `"Name"` / `name` 元数据验证字段类型、写入列、结果别名和主键归属。完整原名优先，大小写折叠只有唯一候选才可回退。CSV 对多个候选要求用户指定字段或明确忽略，并验证两个原名同时映射到两个目标 |
| B03 · 维护能力缓存 | 用真实 SQLite 文件建立至少 17 张表，检查第 17 个可开启能力仅淘汰最早条目，命中的缓存 ID 能直接开启，旧 ID 再检查后获得新值。补充关闭、配置版本变更和迟到探测验证。保留 16 个可开启能力、32 个检查和 60 秒检查缓存上限。普通刷新仍在连接范围内清检查且保留客户端现有能力 ID 的重绑语义 |
| B04 · 导入重复提交 | 在真实弹窗内延迟开启维护回执并连续触发开始，断言只有一条写入链。导入在首次等待前锁定，结束或开启失败后释放。检查已完成批次计数、失败即停，以及执行回执缺失时的未知提示 |

浏览器通过既有表级 CSV 验收脚本验证弹窗、文件输入和写入桥接请求。SQLite 使用本地真实文件，PostgreSQL 实连单独记账。发布、安装版 Desktop 和真实 DSH 宿主各自记录验证状态。

### 逐项证据与回滚

| 缺陷 | 原实现失败 | 修复验证与回滚范围 |
| --- | --- | --- |
| B01 | Playwright 看到读取新文件时仍能导入旧预览。后选文件显示 `latest.csv` 时，桥接实际拿到 `Stale person`。过期及当前的读取失败均成为未处理的拒绝 | 四项浏览器回归通过，涵盖读取中、迟到成功、迟到失败及当前失败后重新选择。移除内存构建中的读取归属检查后重现旧行。回滚只涉及 `csv-import-dialog.tsx` 的选文件状态和对应浏览器回归 |
| B02 | CSV 将 `Name`、`name` 和 ` NAME ` 都导向 `name`。Host 将两个结果字段导向末个同名列，并混用第一个同名列的类型。三项定向断言失败 | 三项 Node 回归及浏览器的歧义选择后写入验证通过。内存中绕过精确匹配后，三项 Node 断言再次失败。回滚涉及 `maintenance-capability.mjs`、`csv-import.ts`、弹窗目标映射及对应回归 |
| B03 | 真实 SQLite 中第 17 张表探测后，缓存仍返回第 2 张表原 ID，但开启失败。关闭维护也使下一次检查返回已失效的 ID。关闭前发起的读取仍可迟到发布 | 四项真实 SQLite 回归通过。恢复清空整批的淘汰动作后，第 17 张表回归再次失败。缓存命中以仍可开启的 ID 为条件，淘汰顺序按登记先后。关闭和配置版本变化同时废弃检查及 ID，迟到检查失去发布权。回滚涉及 `maintenance.mjs` 和其缓存测试 |
| B04 | 两次点击共用一次等待，放开维护回执后得到三次预览，批量分别为 `[100, 100, 1]` | 浏览器只发出 `[100, 1]` 两批。丢失第二批执行回执时显示首批已提交 100 行及第二批结果未知。开启失败后同一文件可重试。内存构建移除同步锁判断后再次发出三次预览。回滚只涉及弹窗的提交保护、维护开启状态和对应浏览器回归 |

### 定向验证记录

Windows PowerShell、Node.js v24.20.0。

| 命令 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test test/csv-import.test.mjs test/maintenance-capability.test.mjs test/maintenance-capability-cache.test.mjs test/maintenance-ui.test.mjs test/maintenance-batch.test.mjs` | 39 / 39 通过 |
| `npm run typecheck` | Host 与 Client 类型检查通过 |
| `npm run test:sqlite` | 34 / 34 通过，真实本地文件覆盖 CSV 批次提交和失败回滚。本阶段另用 17 张真实 SQLite 表验证缓存 |
| `npm run test:table-entry-csv` | Chromium 10 项通过。使用实际表页与 CSV 弹窗，维护桥接及回执由测试控制 |
| 反向变异 | Node 加载钩子和 esbuild 内存构建共触发六项预期失败。工作树源文件未切换 |
| PostgreSQL 17.12 字段写入 | 临时回环容器，测试进程内将目录主键查询的子查询展开为标量行。复现旧实现写入 `name`，修复后只写入 `"Name"`，行回读为 `{Name: 'Ada', name: null}`，歧义表头被阻止。临时容器均已随测试退出移除 |
| PostgreSQL 原样端到端 | `BLOCKED`。目录语句 `src/host/data-sources/postgresql/catalog-statement.mjs:14` 在维护能力检查时报 `42883`，无法比较 `smallint` 与 `smallint[]`。独立既有 B 类缺陷，本批保留原目录查询。可用 PostgreSQL 真实表的列元数据与主键标记作为单独修复的回归入口 |
| `npm run check` | 主会话使用 Git Bash 在沙箱外复核。类型依赖、类型、文档、样式、构建均通过。2611 项测试全通过，无失败、跳过或取消 |
| `npm run test:package-closure` | 6 项通过。干跑清单 192 个文件，包内相对依赖、Client loader 与清单通过 |
| 安装版 Desktop、真实 DSH 宿主及发布 | `NOT_RUN` |

本地 `1.0.27` Windows 构建产物 SHA-256

| 产物 | SHA-256 |
| --- | --- |
| `lib/client.js` | `3b2efcdf928497a5add6473102a0dc4e6a591cbdd0e8a5577c637c95366e29b6` |
| `lib/maintenance.mjs` | `8557789a7f107e7adcf6c57e7fef8984145c14833a98df0341cf256f9662a4ac` |
| `lib/maintenance-capability.mjs` | `4905036cc2ed884c91c255f399a10239e746f8c776e281fed2e4529566e60825` |

### 交接

阶段 1 由 GPT-6.2 Sol High 实施并经主会话复核，变更留在工作树中。下一阶段由 GPT-6.2 Sol High 收敛维护协议类型、静态能力声明和标识符解析。用户回复继续后再分派。PostgreSQL 的原样目录验证仍受前述已复现缺陷阻塞。

## 阶段 2 · 维护契约与方言静态资料

从 `cleanup/d0-redundancy` 的工作树继续，HEAD 为 `c3fcbb7de970eeb5bd145e91df10aae61e80ae52`。保留前两阶段、另有的测试集文档和发行工具。主会话已在改动前运行方言注册、标识符、CSV、维护能力、缓存和事务定向测试，70 项全部通过。

| 子项 | 实施与验证方案 |
| --- | --- |
| 维护消息 | 按请求 `kind` 建立参数与回执类型，接入 Client bridge、Host service 和 SQL Worker 边界。复用旧分派及检查，验证旧请求与回包、可缺省字段、失败和未知结果。回滚类型和边界接线即可 |
| 静态能力 | 用 Shared 资料统一七个 SQL 方言的批量插入、大小写、维护及同义目录和注释能力。按各消费者原有字段投影，保留省略与显式 `false` 的区别。用现有入口断言各方言值，以故障注入检验上限及不一致的注册。回滚资料和投影接线即可 |
| 字段解析 | 将精确匹配优先、唯一折叠候选和歧义判定提取到 Shared。CSV 和维护结果继续各自定义折叠规则，保留引用标识符的大小写、真实列及主键归属，以及 CSV 中忽略与待选择的区别。使用已有行为回归并补缺失的边界覆盖。回滚解析器和这两处接线即可 |

数据库身份、元数据、实际权限与能力探测继续由 Worker 管理。已复现的 PostgreSQL 目录缺陷单独记录。依赖图、构建产物和安装环境按实际运行范围分别记账。

### 实施记录

- GPT-6.2 Sol High 子代理完成方言能力、字段解析和回归后触及用量上限，主会话接续维护请求与回执接线。阶段 2 的测试和实现都保留前两阶段的变更。
- `maintenance-contract.ts` 按 `kind` 关联六种请求与回执，接入 Client bridge、结构与 Oracle 维护、Host HTTP 入口及 Worker 维护入口的类型。HTTP action、错误回执、调度及单次预览消费沿用原路径。真实 SQLite Worker 的协议回归覆盖六种请求、默认值、错误和结果字段。
- 七个方言的共享数据投影到 Client、Provider 和驱动。主会话对比实施前后的 Provider 能力与 Client、驱动选定字段，含属性省略，结果无差异。注册回归注入零、负数、非整数及声明不一致的上限，均被拒绝。
- 共享字段解析器提供精确匹配、唯一折叠、歧义和缺失结果。CSV 与维护网格各自传入现有归一化规则，保留别名、主键归属及 CSV 的忽略选择。
- 复核发现既有 Client bridge 未把 DDL 的 `partial` 纳入维护回执专用判断，包含原生 `state` 步骤的这类回执可能被归为结果未知。本阶段沿用既有解析逻辑，后续可单独复现并修复。PostgreSQL 的既有目录阻塞同样沿阶段 1 台账处理。

### 验证记录

| 命令或范围 | 实际结果 |
| --- | --- |
| 维护消息、结构回执、方言和字段定向测试 | 78 / 78 通过，包含真实 SQLite Worker 的 Bridge → HTTP → Host → Worker 路径 |
| `npm run test:table-entry-csv` | Chromium 10 项通过，页面错误 0。桥接回执由测试控制 |
| `npm run check` | 在 Windows 和 Node.js 24.20.0 上以 Git Bash 执行。类型依赖和类型检查通过，随后被工作树版本 `1.0.28` 与中英文 README `1.0.27` 的差异阻塞 |
| `npm test` 单独运行 | 2630 项中 2627 通过、3 失败、0 跳过及取消。`catalog-refresh-scope.test.mjs:71` 的详情编辑 Enter 搜索、`maintenance-ui.test.mjs:28` 的更多导出入口及 `query-detail-layout.test.mjs:48` 的详情搜索布局断言均可单独复现。失败断言检查的是工作树中本阶段未修改的 `cell-detail-viewer.tsx` 和 `results.tsx` |
| 样式、构建及发布依赖闭包 | 样式一致性、构建通过。包闭包 6 项通过，干跑清单含 194 个文件 |
| 外部数据库、真实 DSH 宿主及 Desktop 安装 | `NOT_RUN` |

`1.0.28` Windows 工作树构建产物 SHA-256

| 产物 | SHA-256 |
| --- | --- |
| `lib/index.js` | `21d6d1316cc551361410942b0a0f6bd0468def2dd53702771718dc99844afa56` |
| `lib/client.js` | `66342ca62fc2f754d61751e579cf3643750fbc8dcf3cab7833a0b5d6c1159ebc` |
| `lib/maintenance.mjs` | `171975331dfbbbb84fdefff8dc91fe3bf70ae917b0085280fa27beb379be1a0b` |

### 交接

阶段 2 的范围内实现及验收完成，工作树的全量检查仍含上述失败。现有版本与界面改动保留在原处。下一阶段是数据维护与写入架构，由 GPT-6.3 Astra High 实施，待用户继续后依据实际工作树重新核对基线。

## 阶段 3 · Worker 维护与客户端写入

2026-12-12，`cleanup/d0-redundancy`，HEAD `c3fcbb7de970eeb5bd145e91df10aae61e80ae52`，Windows，工作树版本 `1.0.28`。保留阶段 0–2 的改动、既有界面与版本变更、AI 工具和测试集文档、脚本及发行工具。主会话实施前已跑维护事务、缓存、批量、SQLite 维护、网格边界、桥接、网格执行、DDL 计划和批量 DML，共 52 项通过。阶段 2 台账中的目录查询、DDL 回执解析及文档与 UI 差异独立跟踪。

### 分批方案与回滚单元

两批均在产品代码改动前运行原入口的特征测试。保持 Worker 协议、数据库方言、连接策略和客户端交互契约。

| 子项 | 做法与验证 | 回滚单元 |
| --- | --- | --- |
| 3.1 能力 | 按 Maintenance 实例持有检查和可开启 ID。保留检查键、60 秒有效期、32 项检查、16 个 ID、迟到发布保护、刷新与关闭的区别 | 缓存模块、门面委派和包内路径 |
| 3.1 计划 | 单独持有连接级待审批表与元数据摘要。先校验确认及目标名，再一次性取走票据，取走在开会话前。用两条连接、多张表、16 票、5 分钟、拒绝、配置变化与结构变动验证 | 计划模块、门面委派和包内路径 |
| 3.1 执行 | Worker 保留串行化与会话所有权。Maintenance 内独立 DML 事务方法保持身份校验失败也尝试回滚，影响行数校验在提交前。拆出 DDL 步骤并保留原导出，先复核依赖再清空同连接所有票据。以真实 SQLite、受控失败和取消验证回滚、提交未知、逐步回执和资源释放 | DML 方法与会话调用、DDL 步骤与包路径可分开撤回 |
| 3.2 客户端 | 网格和 CSV 复用互斥提交、预览与执行回执处理，按入口保留原有目标判断、失败后票据处理和消息。网格仍消费已确认的草稿并冻结未知项。CSV 保留开启维护、文件映射、独立批次、累计已提交行数和首错即停。通过桥接故障注入、旧代次快照和 Chromium 弹窗验证 | 公共执行函数、网格和 CSV 接线及对应回归 |
| 3.2 过期目标 | 按用户授权单独验证 CSV 失去原结果后不能继续派发。先在浏览器延迟预览和已派发的首批回执，再切换目标并记录失败。复用表页结果代次，拒绝过期预览，保留已派发回执的原判断且阻止下一批，避免旧回调重置新页面 | 表页传入的目标检查、CSV 使用点和浏览器回归 |

3.1 修改前，新增 `test/maintenance-lifecycle.test.mjs` 的 11 项原入口断言通过。与维护事务、能力缓存、批量、SQLite 维护、来源桥接、DDL 计划与执行、DML 批量、连接资源隔离合跑 64 / 64 通过。新增场景使用内存 SQLite 原生事务，在执行返回值、取消信号、回滚与提交回执处注入故障。提交已落库而驱动报错时保留未知结果。

3.1 拆分后同组 64 / 64 通过。3.2 提取前，`execute-dml`、`csv-import`、`sql-grid-boundary-repair` 和 `root-repair` 合跑 49 / 49 通过，`npm run test:table-entry-csv` 的 13 项 Chromium 场景通过，页面错误 0。原行为包含明确失败与未知的分流。执行失败时网格补发拒绝并为未知项保存核验信息，CSV 停止当前导入且不补发拒绝。CSV 规格 §2.3 概括所有非成功状态为未知，与实现对显式 `failed` 的处理有差异。本次提取按已验证行为保持。

3.2 提取后同组 Node 49 / 49、Chromium 13 / 13 通过。另加三个目标切换用例，在修复前均失败。预览期间切表或切连接后，旧链仍执行第一批并继续预览第二批。第一批派发后切换连接代次，再交付成功回执，旧链执行了两批且额外发起一次旧代次读取。此项单独修复。

### 实施及定向验证

- `maintenance-cache.mjs` 管理检查和可开启 ID，`maintenance-plans.mjs` 管理审批和结构摘要，`maintenance-ddl.mjs` 按步骤执行和核对 DDL。三项相对路径加入 `package.json` 的 `files`。保留 `maintenance.mjs` 的原导出、驱动选择、身份检查、会话申请和释放。DML 事务留在独立私有方法，影响行数与提交的既有源码顺序门禁继续生效。Worker 的 `inCatalog` 串行化和请求调度未变。
- 网格与 CSV 在 `execute-dml.ts` 共用 `runDmlSubmission` 与 `executeDmlOp`。互斥范围仍各自属于一次网格保存或弹窗导入。`sql/use-grid-save.ts` 保留确认、未知冻结和草稿消费，`csv-import-dialog.tsx` 保留维护开启、分批进度和失败汇总。补测发现提取后给冻结的驱动异常直接写属性会丢失未知分类，已改为 CSV 用原消息创建异常，保留结果未知提示。
- `object-workspace.tsx` 以原有 `ownsResult` 校验提交时的结果代次。等待预览时过期会在原连接拒绝票据。已派发的成功回执仍计入原导入，过期后后续批次不再预览。仍按原连接和代次失效表缓存，旧结果不能清空新页面草稿或发起旧读取。

| 验证 | 结果 |
| --- | --- |
| Worker 定向前后 | `node --experimental-strip-types --test` 运行 `test/` 下的 `maintenance-lifecycle`、`maintenance-transaction`、`maintenance-capability-cache`、`maintenance-batch`、`sqlite-maintenance`、`source-request-bridge`、`ddl-plan`、`ddl-execution`、`dml-batch`、`connection-resource-isolation`，文件后缀为 `.test.mjs`。两次均 64 项通过，无跳过或取消 |
| `npm run test:sqlite` | 34 / 34 通过，含本地真实文件及原生提交回滚 |
| `npm run test:table-entry-csv` | 最终 17 项通过，页面错误 0。实际表页与弹窗，桥接受控。包含三个切换场景、异常对象冻结、显式失败、预览失败、丢失回执、重复点击和字段映射 |
| `npm run test:grid-unknown` | 表页和 SQL 页两个场景均通过，页面错误 0。第一项成功、第二项未知、核验失败后仍冻结、刷新成功后可新建修改，未重放 |
| 故障注入与反向变异 | 在内存中移除影响行数核对及 DDL 清票，触发 3 项预期失败。另在 esbuild 内存构建中移除 CSV 目标核对，三个切换场景重新失败，恢复原构建后 17 项通过 |
| 外部原生服务、独立版、安装版 Desktop 和真实 DSH 宿主 | 本批定向验证 `NOT_RUN`。其他方言的计划与受控权限用例不能证明外部驱动实连通过 |

### 主会话独立复核

| 验证 | 结果 |
| --- | --- |
| Worker 运行映射和生命周期 | 17 / 17 通过。最终再跑维护事务、能力缓存、写入协调与 SQLite Worker 桥接等 43 项，全部通过 |
| 浏览器和真实 SQLite | 独立复跑 CSV 17 / 17、SQLite 34 / 34 通过 |
| `npm run check` | Git Bash 环境的类型依赖及类型检查通过。中英文 README 的 `1.0.27` 与执行时的 `1.0.28` 不一致，文档检查提前退出。工作树在验证期间另行升至 `1.0.29`，复跑类型检查仍通过，README 差异仍在 |
| `npm test` 单独运行 | 2658 项中 2652 通过、6 失败、0 跳过及取消。三项是阶段开始前复现的 UI 断言。另三项来自验证期间出现的 `test/ai-target-fidelity.test.mjs`，单独复跑时缺列和 SHOW TABLES 引导仍失败，正常查询引导通过。保持这些并行改动原样 |
| 样式、构建、包依赖闭包 | 样式检查和 `1.0.29` 工作树构建通过。包闭包 6 项通过，干跑清单 197 个文件，Worker 依赖与模块加载通过 |

`1.0.29` Windows 工作树产物 SHA-256

| 产物 | SHA-256 |
| --- | --- |
| `lib/index.js` | `814ac2d9f4e2ae2e7d88b91f7afba173335b9db4d150afbf7402aca36b7b65db` |
| `lib/client.js` | `554ae9fa6ffc65a9477a703be7b16a88141552e511b77a8ecf30e077dea2d451` |
| `lib/maintenance.mjs` | `4d1984725b27fc246008c7cdb3420b9c71d5197ce72b08551b345fde564fe54e` |

### 交接

阶段 3 由 GPT-6.3 Astra High 实施，阶段范围内验收通过，工作树的全量失败如上。下一阶段由 GPT-6.3 Astra High 处理 Host 调度和 Worker 通信。用户回复继续后重新确认工作树及受控验收基线，再分批处理目录缓存与请求生命周期。

## 阶段 4 · Host 目录与 Worker 通信

2026-12-13，Windows PowerShell，Node.js 24.20.0，工作树版本 `1.0.29`，分支 `cleanup/d0-redundancy`，HEAD `c3fcbb7de970eeb5bd145e91df10aae61e80ae52`。开始时 `git status --porcelain` 共 119 行，保留阶段 0–3、界面、版本、AI 工具、文档及脚本等既有改动。主会话先跑 82 项，81 项通过，`catalog-refresh-scope.test.mjs:71` 的详情编辑 Enter 搜索断言仍失败，未动该界面或断言。

### 分批方案与回滚单元

先在原网关和原服务运行特征测试，再逐项提取并复跑。每批可按其模块与原调用处单独回退。Host 只引入可在主线程运行的 TS 模块，保留 Worker 入口、载体与驱动、请求和回包字段、缓存文件格式、连接身份和权限契约。Redis 端口和注册整理归阶段 5。

| 子项 | 实施与验证范围 |
| --- | --- |
| 4.1 目录快照 | 提取内存与落盘键、队列前后两次命中、显式刷新、按连接占用淘汰、目录分页归属并集、维护失效及克隆。保留服务持有的缓存实例、按代次与表失效和持久化读写实现。核对后台标记、登录目标、stale、搜索、不可用及无派发命中 |
| 4.2 请求协调 | 提取各业务动作共用的发送与回执处理。复用 workerExchange 关联消息和清监听器，保留按连接登记、调度和清理归还点。核对发送前后钩子、超时、乱序、取消、退出、错误字段、代次、会话、资源 epoch、车道指标、Oracle 预算和清理承诺。原 errno / sqlState 源码断言随实际处理位置迁移，补行为断言 |
| 4.3 来源语义 | SQL 已完成步骤与维护异常退出、Kafka 批次进度、Redis 共享读取及写入中断由来源专属规则解释。保留 SQLite 摘除后终止、其他来源协作取消、Oracle 预留和回收。注入故障核对未知、部分回执、失败优先级及未重放 |
| 4.4 接线复核 | 验证原 ConnectionService 的网关调用、公有签名、连接重连与失效、维护和目录入口、消息闭包与启动。分开记录真实 SQLite、受控 Worker、构建产物、外部服务和安装环境。复核完成后由用户决定是否继续 |

### 实施与验证

GPT-6.3 Astra High 子代理完成 4.1 和 4.2，达到用量上限后由主会话完成来源规则提取及最终验收。目录命中、持久化和淘汰规则集中到 `catalog-cache.ts`。网关保留路由、配额、身份和结果接纳，`worker-request.ts` 接管实际发送、回执关联、监听器结算和清理。SQL、Redis、Kafka 的进度与未知规则留在各自模块。段内改动保留在工作树。

| 验证 | 实际结果 |
| --- | --- |
| 受控 Worker | 请求协调提取前后各 157 项通过。最终主会话复跑 93 项通过，包括错代、资源 epoch、实际发送、取消清理、驱动错误字段、DDL 与 Kafka 部分回执、Redis 共享读、SQLite 硬终止和 Oracle 预算 |
| `npm run test:sqlite` | 34 项通过，覆盖真实 SQLite 文件及原生事务 |
| MySQL 实连 | Windows 本机隔离 MySQL 9.7.0 实例通过 Host 与真实 Worker 的目录读取、缓存命中零额外派发、实际查询和旧代次拒绝。第一轮探针的 Node 启动参数与 Worker 不兼容，清理后调整参数复跑通过。两轮临时实例和数据均已清理 |
| Redis、Kafka、Oracle 实连 | `NOT_RUN`。Redis 容器方案在启动前遇到本机 Docker 引擎不可达，未创建容器。Redis、Kafka、Oracle 的回执与资源边界已有受控验证 |
| `npm run test:connection-isolation-ui` | 在连接窗体选 Redis 时命中两个同名按钮，未到调度场景。连接表单与该验收脚本保持原样 |
| `npm run check` | 类型依赖和类型检查通过。README 仍写 `1.0.27`，工作树包版本为 `1.0.29`，文档检查提前退出 |
| Git Bash 单独运行 `npm test` | 2720 项中 2715 通过、5 失败、0 跳过及取消。三项为阶段开始前已记录的 UI 断言。另两项来自并行新增的 `ai-v2-cross-source.test.mjs`，使用 stub 服务验证 Redis AI 审批，单独复跑该文件 25 项全通过 |
| 样式、构建及包依赖 | 均通过。包闭包 6 项通过，干跑清单 197 个文件。`git diff --check` 通过 |
| 实际 DSH 安装、安装版 Desktop 与发布 | `NOT_RUN` |

`1.0.29` Windows 构建产物 SHA-256

| 产物 | SHA-256 |
| --- | --- |
| `lib/index.js` | `529eff285212ab5723b1659178ea1e1ff13a3abb4f859e5b4a7d474ae30af233` |
| `lib/client.js` | `554ae9fa6ffc65a9477a703be7b16a88141552e511b77a8ecf30e077dea2d451` |
| `lib/connection-worker.mjs` | `3859e2a59d8db2233014d51e8c67f593acb0004b8b0a0598b3bb07fab4870219` |

### 交接

阶段 4 范围内验收通过，整仓验证差异见上表。下一阶段由 GPT-6.2 Sol High 实施数据源接入机制，核对静态注册、SQL AI 工具派生与 Redis 结构化入口。用户回复继续后另行分派。

## 阶段 5 · 数据源接入机制

2026-12-13，Windows，Node.js 24.20.0，分支 `cleanup/d0-redundancy`，HEAD `c3fcbb7`，工作树版本 `1.0.29`。沿用已有阶段、UI 与 AI v2 并行改动。主会话实施前运行注册、请求桥接、Redis 目标、Worker 中断和 AI 注册定向测试，80 / 80 通过。`test:source-module` 的原验收在启动前失败，隔离构建仍使用旧静态注册文本。

### 分批方案与回滚单元

| 子项 | 做法与验收 | 回滚单元 |
| --- | --- | --- |
| 5.1 注册 | 以 Shared 的来源 ID 和方言家族核对 Host、Client、AI 与 SQL/Redis Provider。Worker 保留自己的相对路径及装配。登记 runtime 对象、动作、文档及静态能力，注入缺项、错族及动作漂移。恢复隔离模拟源的静态注册替换并运行真实挂载 | 一致性门禁和隔离注册夹具 |
| 5.2 SQL AI | 由 Shared 中已有 SQL 来源集合生成源码绑定。保留工具组首次登记顺序、相同实现去重及工具 schema。复用现有 AI 工具实现 | SQL AI 条目和 Shared SQL ID 导出 |
| 5.3 Redis | 浏览、扫描、补全、元数据和 Key 编辑的 HTTP 动作接入模块 native 端口。Redis 模块处理 DB、二进制、结构化参数和 AI 只读记录，现有 Redis 命令 HTTP 适配转交标准文本执行。保留 AI 只读工具调用端口及排队后版本复查。普通读写经原 Worker 规约区分共享读、写入未知、取消和载体恢复 | Redis 模块、兼容入口及接线可一批撤回，沿用 Worker 协议、调度和记录 |

先在未迁移版本补 HTTP 动作特征测试，已有 Redis 工具测试覆盖配额、接管、换库、改文、取消、系统中断、脱敏和单条记录。运行依赖图、构建、包闭包与模拟源浏览器验收。真实服务与安装环境单独记账。

### 实施及定向验证

- SQL AI 绑定从 Shared 已登记的 SQL 来源序列派生，注册仍按首次出现的组键调用。Shared、Host 和 AI 的来源 ID 及顺序由一致性测试核对，SQL／Redis 的 Provider 检查家族、runtime 对象及动作，实际 Client 构建验证 Shared 描述引用。Provider、驱动和 Worker 装配各自保留。
- Redis native 端口收到已绑定的连接与可信身份，接受四个原结构化动作和两个内部只读工具名。HTTP 和 Explorer 保留手工车道，Key 修改仍由 Worker 判定写入未知。AI 只读工具沿用原调用契约、AI 配额、修订复核、单一记录和安全摘要。原 Redis 命令 HTTP 动作用窄文本适配转入 `executeText`，浏览参数仍先于派发层的代次检查处理。
- 旧路径探针从 HEAD 在内存加载 Redis 网关方法，验证旧原始 `redisRequest(..., 'ai')` 的结构化分支仍占人工车道，并且排队中发生接管后继续派发。受支持的 AI 只读工具使用另一条有审计记录的入口，走 AI 车道并拦截同一失效操作。原始 AI 参数方式没有生产调用，迁移只保留受支持的 AI 只读入口并延续其修订检查。
- 模拟源隔离注册补齐 AI 模块绑定。夹具使用现有工作区页签组件，更新保存和打开查询的旧交互定位。模拟源仅通过静态绑定和自身模块实现，覆盖真实 Host、Worker、Explorer、AI 与工作区框架。

| 验证 | 子代理实测结果 |
| --- | --- |
| 新增 Redis HTTP 特征用例 | 改动前后 `test/source-request-bridge.test.mjs` 4 / 4。二进制 Key、输入投影、原动作、过期代次、参数错误优先级、离线和执行记录归属一致。迁移后还验证 Nacos HTTP 动作不能转发 Redis 结构化请求 |
| 注册、能力和依赖图 | 38 / 38。注入缺 SQL Provider、缺 AI 绑定、错 Host 家族和少 Worker action，均触发预期门禁，未覆盖工作树源文件 |
| Redis、HTTP、AI 与 Worker | 132 / 132。包含 AI v1 快照及去重、七方言目录登记、AI v2 跨源、审计、Nacos、受控 Worker、共享读与 Key 写入中断、配额保留、乱序／代次、成功／未知／取消及不重放 |
| 独立模块兼容及 Chromium | `npm run test:source-module` 通过，420／768／1200，页面错误 0。用真实 Host 服务与受控 Worker，覆盖 AI 接管／归还、Explorer native、标准挂载、保存查询及再次执行 |
| 类型与 diff | `npm run typecheck`，`git diff --check` 通过 |
| 真实 Redis 普通与 TLS | `npm run test:redis` 在创建实例前失败，Docker Desktop Linux 引擎管道不存在。两项均 `NOT_RUN`，WSL 备选入口返回 `E_ACCESSDENIED` |

### 主会话独立复核

| 验证 | 实际结果 |
| --- | --- |
| 基线同组扩展回归 | 83 项通过，覆盖注册、桥接、Redis 目标、Worker 中断及 AI 工具绑定 |
| `npm run test:source-module` | 独立复跑通过，页面错误 0。隔离模拟源通过真实 Host 与受控 Worker 完成读取、AI 接管及归还、保存和再次执行 |
| `npm run check` | 类型依赖和类型检查通过，文档检查因中英文 README `1.0.27` 与包版本 `1.0.29` 不一致退出 |
| Git Bash 单独运行 `npm test` | 2736 项中 2733 通过、3 失败、0 跳过及取消。失败仍是阶段 2 已记录的详情编辑 Enter 搜索、更多导出、详情搜索布局。阶段 4 全量运行时出现的 Redis AI 审批失败未再出现 |
| 样式、构建及包依赖 | 样式、构建通过。包闭包 6 项通过，干跑清单 197 个文件。现有模拟来源未进入生产包。`git diff --check` 通过 |
| 实际 DSH 安装、Desktop 与发布 | `NOT_RUN` |

`1.0.29` Windows 构建产物 SHA-256

| 产物 | SHA-256 |
| --- | --- |
| `lib/index.js` | `c5652cbf4b31ddb0dc9cf3141e2cf96771ff2dc481801184d26cd8723946b3b9` |
| `lib/client.js` | `cf4324c591dd707635345f91c5d8abf03c29f2cc4a081d5a311e2f8fd4447963` |
| `lib/redis-worker.mjs` | `6222887392a20c16cc986999d670dd4d08cf6788a005b12473c96eb45cfd191d` |

### 交接

阶段 5 由 GPT-6.2 Sol High 实施，主会话独立复核，变更留在工作树。下一阶段由 GPT-6.2 Sol High 提取工作台状态合并，整理 SQL 工作区、网格及导航职责。用户回复继续后重核 UI 基线并按阶段分派。

## 2026-12-16 · 新版工作树复核与计划调整

本次以 `cleanup/d0-redundancy` 的 `13712de` 和包版本 `1.0.61` 工作树为依据。复核开始时有 68 项修改、4 项删除和 49 项未跟踪文件。本轮覆盖页签、连接共享资源、工作台快照、知识库存储的职责边界，以及阶段 0–5 的直接交接项。全量单测、性能长跑、安装包、真实 Desktop、DSH 和外部数据库均未重验。只更新计划和台账。

| 复核项 | 结论与计划处置 |
| --- | --- |
| 页签与连接资源 | 静态确认 `workbench-shell.tsx` 使用唯一 `TabHost`，后者管理挂载预算和单页签错误边界。`workspace-navigation.ts` 持有页签运行态，`connection-resources.ts` 按 scoped host 共享 Redis/Kafka 资源。阶段 6 改为验收这套实现。页签状态、连接代次、迟到回执、隐藏／卸载／恢复和关闭顺序是下一批行为覆盖重点 |
| 工作台快照 | `database-workspace.tsx` 仍直接合并全量／增量快照、启动、普通及移动回执。入口使用 mutation 与 revision 门槛、本地未落盘工作台、空快照计数及页签保存静默期。6B 先锁定这些行为，再决定提取范围 |
| Browser 夹具漂移 | 已复现五个命令在构建期退出。`test:workspace-races` 引用已移除的 `use-knowledge-library.ts`，`test:sql-workspace` 与 `test:source-module` 引用已删除的 `workspace-sources.tsx`，`test:tab-results-ui` 引用已删除的 `retained-workspace.tsx`，`test:workspace-ui` 仍导入现已无导出的 `useRedisBindings` 和 `SourceWorkspace`。这些命令尚未执行到浏览器断言。阶段 5 模拟来源的历史通过保留，当前版本在 6A 恢复 |
| 旧断言与版本 | 已复现 `docs:check` 被双语 README `1.0.57` 与包版本 `1.0.61` 的差异阻塞。相关定向组 43 项中 38 通过、5 失败，命中 `catalog-refresh-scope.test.mjs:71`、`maintenance-ui.test.mjs:11/28/46`、`query-detail-layout.test.mjs:48`。断言涉及详情搜索、更多导出、窄屏维护提示和按钮样式。产品是否回归待按现行规格用浏览器确认 |
| 早期缺陷与宿主 | PostgreSQL 主键目录语句已改为 `EXISTS` 加 `ANY(p.conkey)`，[目录实连记录](../dialect-catalog-fixes-2026-12-13.md)已记 PostgreSQL 17 通过。撤下原目录阻塞项，当前工作树未重跑原样全链路。`connection-bridge.ts:59` 的 DDL `partial` 判定仍是独立待验证项。`0.3.0-rc.1` 启动证据属于 `1.0.57`，适用范围继续查[兼容性证据](../compatibility.md) |
| 知识库及清理 | 现有链头和归档校验已有独立模块，`SqlTemplateStore` 仍持有文件提交与索引更新。先保留其唯一所有权，阶段 7 以实际回归和维护成本决定是否提取。`rg` 还发现编辑器性能、Nacos、OceanBase、公共组件、Redis 和知识库验收有旧入口引用，分别核对有效场景后迁移或退役 |

本次 `npm run typecheck` 通过。页签、查询路径、来源契约、SQL 表引用及 AI 跨源定向组 63 / 63 通过。PostgreSQL SQL hooks、Client 依赖边界及包运行时闭包定向组 30 / 30 通过。运行时闭包检查仅覆盖测试中的构建图，实际发布包未复验。

下一批为 6A，由 GPT-6.2 Sol High 承接，恢复新版工作台与模拟来源的五项浏览器验收。本次计划调整替代原阶段 5 交接中的工作台开发顺序。

## `1.0.96` 工作树复核

本次基线为 `cleanup/d0-redundancy` 的 `b74c3a1`。开始时 11 项已跟踪文件有修改，另有 5 项未跟踪。核对了阶段 6–9 的直接交接项，更新计划和台账。当前工作树包含正在推进的对象 DDL 页和表定义。

| 范围 | 本次证据 |
| --- | --- |
| 五层测试体系与版本 | `typecheck` 通过。`test:guards` 85 / 85，包含组织门禁。前次 UI 源码断言结果保留为历史，今后按五层规则验证可观察行为。`docs:check` 仍因双语 README `1.0.57` 与工作树版本 `1.0.96` 不一致退出 |
| 页签、对象 DDL 与知识库 | 页签宿主、对象 DDL 和表定义单元、知识库并发、链头与整理的定向组 48 / 48。`scripts/object-ddl-ui-acceptance.mjs` 通过 7 项，页面错误 0，使用实际对象页及受控目录和维护桥接。`DatabaseWorkspace` 仍持有快照和回执合并，6B 保持待验证收益的条件项 |
| 构建期退出 | `workspace-races` 仍引用已移除的知识库 Hook，`tab-results-ui` 仍引用旧保留页签模块，`workspace-ui` 仍使用已移除的 Redis 绑定与 `SourceWorkspace` 导出。三项均未执行到浏览器断言 |
| 页面验收超时 | `sql-workspace` 与 `source-module` 已能构建并打开页面，分别等待「原查询」页签和「查询对象 item」按钮超时。`grid-unknown` 到达「变更对比」且尚未派发写入，脚本等待旧「确认提交」对话框超时。后续按当前交互和实际副作用验证归因 |
| 其余范围 | 全量 `npm test`、真实数据库、性能长跑、发布包、真实 DSH 与 Desktop 未重验。DDL `partial` 仍未作回执行为复现。当前宿主证据沿用 `docs/compatibility.md` 的版本范围 |

下一批仍为 6A。先迁移无法构建的三项夹具，再确认三项页面超时的当前行为，覆盖 1.0.96 新增页签返回和新版保存审阅。遵循 `docs/testing-strategy.md`，在覆盖台账保留场景映射，测试与产品改动各自验收。

## 2026-12-21 · `1.0.97` 工作树再核对

分支 `cleanup/d0-redundancy`，HEAD `b74c3a1` 的包版本为 `1.0.94`，工作树包与锁文件为 `1.0.97`。开始时 13 项已跟踪修改（含两份计划）及 5 项未跟踪。全量测试后出现 AI v2 两个 Host 文件及三份集成测试的并行修改，另做定向复核。Windows，Node v24.20.0。本次只调整方案与台账，探针在进程内运行，以下两项 B 类缺陷均待实施。

### 已复现的产品问题

| 批次 | 触发、影响与证据 | 修复边界与验收 |
| --- | --- | --- |
| 6A.1 · B · DDL 回执 | `src/host/maintenance-ddl.mjs:58` 经受控执行器返回 `partial` 和 `success / failed / not-run`。按 `src/host/connection-api.ts:151` 的 HTTP 200 形状送入实际 `src/client/connection-bridge.ts:59`，抛出“成功响应缺少有效执行回执，请求结果未知”。成功和未知对照组均保留原状态。静态追踪 `src/client/structure-form.tsx:30,48`，异常路径只能取到未知状态和预览步骤，用户看不到已完成的步骤。对象页七项成功路径验收绕过该 HTTP 桥 | 从公开桥接接口先建失败回归，按维护步骤的 `state` 契约校验并保留真实明细。覆盖无效回执、首步失败、后续未执行和真正未知。`src/client/execute-dml.ts:51` 会把非成功且非未知的状态归到无效果，须单独验证异常 DML 回执。回滚限于本项回执处理和测试 |
| 6A.2 · B · SQL 网格显示 | 用 `scripts/grid-unknown-ui-acceptance.mjs` 的 SQL 页在受控桥接注入第二行确定失败（`effect=none`）。第一行已保存为 `changed-0`，页面回显 `one`。点击「确认保存 1 项」后写入行号为 1、2、2，受控存储为 `changed-0 / changed-1`，页面为 `one / changed-1`。首次成功行只派发一次。`src/client/execute-dml.ts:25` 逐项消费，`src/client/sql-workspace-tab.tsx:539,556,571` 逐项移除草稿，整批成功时才合并本次提交的值 | 锁定首行已成功、第二行失败后取消及重试两条路径。按已确认成功的操作同步原结果，保留剩余草稿，检查目标归属、未知、撤销及禁止重放。回滚限于 SQL 结果与草稿同步和测试。对象页成功后走重新读取，部分失败要独立验证 |

### 验收入口复核

| 入口 | 观察与处置 |
| --- | --- |
| L3 SQL 忙态 | `test/integration/client/workspace/sql-execution-busy.test.mjs:30,81` 的两例在首次渲染失败。缺少 `./editable-grid-state.ts` 替身，`src/client/sql-workspace-tab.tsx:61–64` 读到空草稿。进程内仅接入真实模块，原关闭、清空断言 2/2 通过。仓库原用例仍失败 |
| L5 构建 | 原命令 `test:workspace-races`、`test:tab-results-ui`、`test:workspace-ui` 重跑均在 esbuild 退出。旧引用分别见 `scripts/workspace-race-ui-acceptance.mjs:16`、`scripts/tab-results-ui-acceptance.mjs:13,17`、`scripts/unified-workspace-ui-acceptance.mjs:14–15` |
| L5 SQL 恢复 | `scripts/sql-workspace-ui-acceptance.mjs:228` 等待「原查询」。取样时实际页签显示序号 1 与 `mysql · app`，编辑器有 `SELECT 1`。首屏恢复已有证据。第 1028 行仍查旧 `patch.queryTabs`，`test/fixtures/workspace-sources.tsx` 未传 `onSaveTabs`，须复核保存和重挂全流程。Oracle 分支待跑 |
| L5 模拟来源 | `test/fixtures/source-module-client.tsx:7` 提供旧 `workspace`，`test/fixtures/workspace-sources.tsx:49` 因此只渲染 `data-legacy-source="mock-source"` 空节点，浏览器取样确认。`scripts/source-module-ui-acceptance.mjs:88` 所等按钮无法出现。核对 `src/client/data-sources/types.ts:30` 的现行契约及后续执行、接管与归还场景 |
| L5 未知写入 | 原 `test:grid-unknown` 对象页通过，SQL 分支在 `scripts/grid-unknown-ui-acceptance.mjs:90` 等待旧弹窗超时。进程内按入口选择确认框，SQL 第二项未知后审阅层仍在，重按确认写入次数仍为 2。退出审阅后两条路径的原断言通过，包括核验失败继续冻结、新读取成功恢复、零重放。正式脚本待迁移 |

### 分层结果与交接

- 直接按 `package.json` 的四组 glob 运行 Node 测试，未执行 npm 的 JDBC 预构建。首次 3335 项，3328 通过、6 失败、1 跳过、0 取消。3 项浏览器启动清理用例超时，按文件串行复跑该文件 8/8 通过。连接文本 `bash -n` 默认环境失败，沙箱外用 Git Bash 复跑该文件 11/11 通过。余下 2 项为上表 SQL 忙态。符号链接越界用例因本机无法创建链接跳过。各次结果独立记账。
- `typecheck`、`check:type-only-deps`、`style:build:check` 通过。组织及架构守卫 85/85。AI v2 定向组在并行变更后重跑 421/421，阶段 9 复核登录前参数解析、登录后方案版本复验及实际派发。全量结果对应较早工作树。
- `test:connection-tree` 通过，含 27 项拖拽测试、19 项交互及外观对照。`scripts/object-ddl-ui-acceptance.mjs` 受控桥接 7 项通过。对象页返回导航、真实 DDL 执行及跨代次回执仍待验收。
- `docs:check` 因两份 README 仍为 `1.0.57` 失败。独立运行能力矩阵比对通过。完整构建与发布包、外部数据库实连、性能长跑、真实 DSH、Desktop 和真实模型本轮均为 `NOT_RUN`。

下一批为 **6A.1 · GPT-6.2 Sol High**。其后分别处理 6A.2 和 6A.3，每批独立验收和回滚。6B 在验收恢复后评估。快照和回执合并仍由 `src/client/workspace/shell/database-workspace.tsx:192,241` 持有，阶段 7 的持久化提交仍由 `src/host/sql-template-store.ts:1399` 负责。

## 2026-12-21 · 6A.1 DDL 部分失败回执

在 `cleanup/d0-redundancy`、HEAD `b74c3a1`、包版本 `1.0.97` 的工作树上由 GPT-6.2 Sol 实施。开始时有 19 项已跟踪修改与 5 项未跟踪文件。对象页、连接树和 AI v2 的并行改动留在原工作树。

- HTTP 桥识别维护执行的 `partial`，校验步骤状态、SQL、操作类型和错误明细。现有结构结果展示收到原回执，可以显示「部分失败」和已成功、失败、未执行的步骤。缺少可信步骤的部分回执仍按未知处理。
- HTTP 的维护执行入口共用 DDL 和 DML 请求形状。DML 调用方收到 `partial` 时标记为未知，保留核验目标并阻止旧操作重放。
- 旧实现上三种合法部分回执均复现失败。修复后传输回执套件 24/24，连同 DDL、DML 与真实 SQLite 嵌入式维护用例共 71/71。进程内关闭部分回执分支后原三例再次失败，撤销 DML 的保守归类也能触发禁止重放回归。
- 类型检查、类型依赖、架构守卫 85/85、样式检查及构建通过。对象 DDL 浏览器验收 7/7，通过的是受控桥接场景。真实外部数据库、发布包和安装版宿主为 `NOT_RUN`。
- 全量 `npm test` 共 3361 项，3357 通过，3 失败，1 跳过。失败为已登记的两项 SQL 忙态夹具和 Windows 默认 `bash -n` 环境。跳过项为当前平台无法创建符号链接的目录边界用例。`npm run check` 到达双语 README 版本门禁后退出，README 为 `1.0.57`，包为 `1.0.97`。

本批可独立回退客户端回执处理及其传输回归。下一批为 **6A.2 · GPT-6.2 Sol High**，处理 SQL 网格已提交行的显示。

## 2026-12-21 · 6A.2 SQL 网格部分提交

在 `cleanup/d0-redundancy`、HEAD `b74c3a1`、包版本 `1.0.97` 的工作树上由 GPT-6.2 Sol 实施。基线含 6A.1 和对象页、连接树及 AI v2 的在途改动。

- 保存结束时把收到成功回执的操作一次并回原结果，只移除对应草稿，并清理可能复活已保存修改的撤销历史。保留失败和未执行操作。删除改变结果行号时同步移动剩余草稿的位置。重新连接或结果归属改变时，迟到回执不再更新网格。
- `test:grid-unknown` 保留对象页的「确认提交」流程。SQL 页由旧确认窗口改走实际「变更对比」和取消入口。原两项未知场景保留失败核验、成功核验和零重放断言，并核对 SQL 重按确认的零派发。
- 浏览器验收 8/8，覆盖全成功，确定失败后的重试与丢弃，部分插入、部分删除、重连时迟到回执，以及对象与 SQL 的未知写入。更新重试的派发序列为 1、2、2，丢弃路径为 1、2。旧实现和仅禁用结果合并的反向变异均因首行显示旧值失败。
- 类型检查、样式、构建、架构守卫 85/85 通过。全量 `npm test` 共 3369 项，3365 通过、3 失败、1 跳过。失败仍为两个 SQL 忙态夹具及 Windows 默认 `bash -n`，跳过为符号链接边界。双语 README 版本差异仍阻塞文档检查。外部数据库、发布包和安装版宿主为 `NOT_RUN`。

本批可独立回退 SQL 结果与草稿同步及浏览器回归。下一批为 **6A.3 · GPT-6.2 Sol High**，处理两条 SQL 忙态用例和其余五项浏览器验收。

## 6A.3 · `1.0.103` 工作树验收

本批在 `cleanup/d0-redundancy`、HEAD `b74c3a1` 上实施。过程中工作树由 `1.0.97` 更新到 `1.0.103`，用户确认采用最新版。以下结论以 `1.0.103` 工作树为准。实施和复核范围为验收脚本、夹具及台账。

| 入口 | 旧、新场景映射及结果 |
| --- | --- |
| SQL 忙态 | 原关闭和清空用例随并行测试迁移合并至 `test/integration/client/workspace/tab-usage-count.test.mjs`，接入真实草稿模块。两例均通过，该文件 9/9。 |
| `test:workspace-races` | 保留 AI 文档接管、延迟保存、归还、代次、目标和卸载的断言。旧知识库 Hook 场景由实际命令页签承接，验证旧保存或试跑回执只归原页签，失败可见。通过。 |
| `test:tab-results-ui` | 旧保留工作区迁到真实 `TabHost` 及导航。MySQL、Oracle、OceanBase Oracle 三份受控夹具通过缓存保留、32 MiB 淘汰、关闭取消、重开隔离、重连和 DDL 子页签返回。 |
| `test:source-module` | 旧来源挂载入口改由测试注册和实际命令组件组成，保留 Host、Worker、Explorer、AI 控制权、保存和重开执行断言。通过。 |
| `test:workspace-ui` | Redis 使用实际工作台，SQL 选择器走现行知识 API。受控工作台、模拟来源和 Redis 读取三段均通过。 |
| `test:grid-unknown` | 新版删除审阅仅列主键，按主键及重试派发记录继续核对目标行。八个受控浏览器场景通过。 |
| `test:sql-workspace` | 已接入工作台级页签持久化、连接树、右栏、现行知识协议和紧凑工具条。默认 MySQL 路径复现执行详情缺少「重试历史保存」，随后场景未完成。Oracle 默认路径未到达。独立 `b56` 的 MySQL 和 Oracle 均通过。 |

### 待确认的产品契约

- **历史存储提示与重试。** HTTP 仍有 `execution-persistence-retry`。历史提示组件在 `0f807a1` 被移除，当前文档仍描述重试入口。默认浏览器验收保留该断言。单次进程内绕过阻塞用于诊断，只确认后续 AI 部分回执仍有逐步状态，原成功步骤的行数据预览未出现。
- **结构与知识界面。** `structure-ref` 定向验收到达字段表，结构右栏未显示原表注释。 `b44` 到达延迟保存和改标题步骤，1200 px 下右侧工具条挡住「条目详情」，摘要和标签断言尚未到达。保留两处验收。
- **验证。** 类型检查、构建和架构守卫 85/85 通过。首次全量 `npm test` 为 3454 通过、7 失败、1 跳过。非 Bash 的六项失败所在文件串行复跑 53/53 通过。Windows `bash -n` 仍失败。双语 README `1.0.101` 与包 `1.0.103` 差异仍阻塞文档检查。补跑存储故障脚本时，通过断电恢复场景，落盘失败场景的布尔断言失败，原因待核对。

6A.3 保持进行中。剩余工作是确认历史重试、行结果预览和表注释的现行产品契约，处理详情按钮的遮挡并完成 SQL 默认验收。外部数据库、发布包和安装版宿主本批为 `NOT_RUN`。

### 6A.3 续作 · 查询条目详情

- 在同一 `1.0.103` 工作树用 1200 px 浏览窗口复现。查询工具栏实测宽 867 px，右侧工具栏与「条目详情」重叠。现行紧凑判定增加实际工具栏宽度，内宽低于 900 px 时沿用已有的「更多条目操作」入口。
- MySQL 和 Oracle 的 `knowledge-header` 与 `b44` 定向浏览器验收通过。只按视口判断的反向变异能稳定重现点击失败。延迟保存的原断言迁移为分别检查草稿输入、页签已保存标题和下一次保存后的新标题，正文、简介、标签及脏态断言保留。
- 类型检查、构建和架构守卫 85/85 通过。6A.3 默认 SQL 验收仍待收口，历史存储重试涉及工作台级操作，现行连接级桥明确排除该动作。若恢复入口，应沿工作台级桥接入，并验证重试只重新落盘。部分回执行预览和表注释仍保留原验收，等待相应产品范围确认。

## 2026-12-21 · 暂缓工作台，先验证与清理阶段 7–9

基线为 `cleanup/d0-redundancy`、HEAD `b74c3a1`、包 `1.0.103` 的并行工作树，Windows 与 Node 24.20.0。按用户指定顺序暂停 6A.3 的剩余 SQL 浏览器验收与 6B。阶段 7–9 由主会话执行本轮非工作台核验，清理候选经只读子代理复核。

### 阶段 7 · 知识库及存储

- 知识库定向测试 117/117，覆盖格式、归档链、整理保护和异步解析后的并发写入。`SqlTemplateStore.#commit` 先保留旧格式备份，再写 v3，成功后更新内存和索引。现有链头及归档校验已有独立模块，本轮保留该职责划分。
- `test:storage-faults` 通过。实际结束自有子进程后，已派发记录恢复为未知，未派发记录恢复为取消。临时文件系统故障验证重试上限、并发手动重试合并及恢复最新快照。本项属于执行历史存储。工作台知识库界面随 6A.3 暂缓。

### 阶段 8 · 清理

- 更新 [数据源接入指南](../data-source-onboarding.md) 中测试迁移后的路径和注册示例，核对其中 13 处测试路径。核查包入口、动态驱动和四类 Worker，现有入口均有使用证据，保留生产模块。
- 修正 MySQL 受控取消用例。新版人工查询会自动分页，导致夹具收不到原来用于保持查询运行的完整语句。改用显式 `LIMIT` 的夹具 SQL，保留取消结果、连接恢复和代次断言。修正前复跑失败，修正后通过。PostgreSQL 实连脚本为原 `$1` 用例传入绑定值，并在清理 schema 后释放服务，复跑退出码 0。文档、MySQL 测试夹具和 PostgreSQL 验收脚本可各自撤回。

### 阶段 9 · 非工作台验证

| 范围 | 结果 |
| --- | --- |
| 静态与构建 | 类型及类型依赖、文档、样式、构建、守卫 85/85 和发布闭包均通过。 |
| 全量测试 | 清理前默认并发 3498 项，3492 通过、5 失败、1 跳过。Git Bash 环境下清理后以默认并发复跑，3495 通过，OceanBase Java 启动和 Oracle、OceanBase Oracle Worker 三项超时。使用相同四组测试目录、文件并发设为 4 后，3498/3498 通过，零跳过。默认并发的超时仍待定位。 |
| SQLite 与 PostgreSQL | SQLite 47/47。独占 PostgreSQL 17.12 容器通过 8 项实连检查及清理，覆盖参数绑定、DDL、目录、浏览、维护写入和取消。 |
| Redis | 镜像包装脚本因镜像仓库摘要带镜像源前缀而退出。使用缓存镜像的普通连接直跑到真实共享读取竞争，用例以 `queue_drained` 退出，根因待确认。TLS `NOT_RUN`。 |
| 发布包 | `artifacts/architecture-2d0f7b73/dsh-db-suite-1.0.103.tgz` 有 220 个文件，校验 Host、Client、独立启动及四类 Worker 的内容。SHA-256 `647F00660C0A5D6EADBF0553D246843E7882FA18BF6500F842D8275083207866`，与本轮宿主安装使用的包完全一致。 |
| 隔离 DSH 宿主 | `0.3.0-rc.4` 安装与未认证请求拒绝通过，宿主引导遮罩挡住「新会话」，`test:host` 停于侧栏挂载阶段。详见 [兼容性记录](../compatibility.md)。 |
| 其余环境 | 已安装 Desktop GUI、真实模型、MySQL／Oracle／Kafka／Nacos 实连以及本轮工作台剩余专项验收为 `NOT_RUN`。受控协议和 JDBC 夹具另记。 |

阶段 9 保留 Redis 实连、完整宿主冒烟、尚未执行的环境验证及独立最终评审。下一阶段模型按计划为 **GPT-6.3 Astra High**，工作台待用户恢复。

## 2026-12-21 · 阶段 9 独立复核 `1.0.104`

基线为 `cleanup/d0-redundancy`、HEAD `b74c3a1`、Windows／Node 24.20.0，开始时工作树状态有 493 条。本轮由 GPT-6.3 Astra High 独立只读复核，主会话执行验证和 Redis 夹具修正。工作台专项继续暂缓。

| 分类及证据 | 触发与影响 | 后续验证 |
| --- | --- | --- |
| B／高 · SQLite 写入中断后的回执，受控复现 | `src/host/worker-request.ts` 只靠 `authorized.kind` 识别写入。通过真实 `ConnectionCatalogGateway` 和受控载体，维护执行超时、取消及人工 UPDATE 取消均已派发，终止载体后却返回 `none/check`。正常带授权的写入对照返回 `unknown/receipt`，目录读取对照维持 `none/check`。CSV 可能据此提示回滚并允许重试，真实重复写入未测。 | 分别锁定维护写入、人工写入、目录读取和未派发路径。已派发且无法确认落库的写入保留未知，并核验客户端禁止重放。 |
| B／高 · MySQL 整段脚本回退，真实 MySQL 8.4.13 复现 | `src/host/data-sources/manual-script.mjs` 在 `DO` 等复杂语句出现时整段交给驱动。独占库中一次执行先插入、再 `DO`、再插入重复主键，另一连接确认首行已提交，`src/host/query.mjs` 却返回 `ER_DUP_ENTRY`、`effect=none`、`phase=execute`、步骤 `failed`。 | 复现后单独修正整段结果的副作用分类，保留原数据库错误和整段禁止快捷重试的约束。 |
| B／低 · 批量维护文案，静态确认 | `src/host/maintenance.mjs:198` 的成功回执实际携带 `affectedRows`，文案固定为 1 行。 | 用多行批量操作对照成功文案与实际影响行数。 |
| Q · 并行新增的包入口，静态确认 | 当前工作树新增 `./chat-policy` 和 Cordis 绑定。安装冒烟对应变更前的同版本产物。闭包测试尚未明确要求此入口存在。 | 用当前源码重建包，锁定导出、入口和 Cordis 引用，另记重建产物与实装冒烟的证据。 |

| 验证 | 结果 |
| --- | --- |
| Redis 7.4 | 普通和 TLS 容器实连均通过，覆盖共享读取、队列取消和掉线。验收脚本按两个 AI 读取槽位构造阻塞，并按执行 ID 读取回执，保留取消及零派发断言。包装脚本可识别镜像仓库的不可变 Redis 摘要。 |
| 隔离 DSH | `0.3.0-rc.4` 首轮八项冒烟通过，报告 `artifacts/host/run-OUXiBl/report.json`。安装包 SHA-256 `C434F11A562685D8E6391129011669AEE6F29B28BFBE2CE4D3971B890A3DC356`，220 个文件。宿主数据库执行、Desktop GUI 和真实模型仍为 `NOT_RUN`。 |
| MySQL 8.4.13 | 常用驱动、权限隔离、事务回滚及服务端查询取消共 12 项检查通过。完整 `test:mysql` 在普通批量 SQL 的逐语句回执断言失败，夹具期待一个 `unknown`，实际为 `succeeded / failed / not-run`。该用例和整段回退复现使用不同执行路径，需分别核对契约。容器清理通过。 |
| 静态与文档 | 首轮类型、类型依赖、样式和闭包通过。`docs:check` 失败，双语 README 的当前版本仍为 `1.0.103`。 |
| 并行改动后的源码与产物 | 当前源码重新类型检查和构建通过。新包共 224 个文件，SHA-256 `02227C571115584454B92F474EB35C4C8BFDA7185DD2382D2B4468C40A7A1CD8`。直接核对新包清单、`chat-policy` 文件及发布配置引用，重新运行包闭包通过。 |
| 全量与复跑 | 四文件并发 3498 项，3492 通过、6 失败、零跳过。五项的替身缺少并行新增的 `ctx.provide`，串行复跑仍失败。另一项 Oracle 解析超时，串行通过。SQLite 专项 47/47 通过，未覆盖本轮发现的载体强制终止回执。 |

独立复核已完成。阶段 9 写入安全验收保持未通过，待按两个高风险问题分别建立失败回归、修复和重新验收。推荐继续使用 **GPT-6.3 Astra High**。
