# DSH 架构与开发文档

本目录保存 DSH 数据源平台的长期架构约束、开发准则、AI 上下文规则、数据源特殊说明以及阶段性实施计划。

## 0. 文档生命周期（三层）

| 层 | 位置 | 用途 | 是否必读 |
| --- | --- | --- | --- |
| active | 本文件第 1、2 节列出的长期文档 + `datasource/` | 当前仍生效的架构边界、开发准则、数据源差异 | 按任务查，新增源只读两份（见下） |
| plans | `plans/` | 某一次重构/验收的施工记录与证据 | 只在对应施工或追溯时读 |
| archive | 见 [archive.md](archive.md) 登记；文件保留原位避免断链 | 已被后续实现取代的历史评审、页签模型、旧计划 | 不作为当前事实，仅取证 |

**新增数据源当前必读（正文合计约 33KB，≤35KB 预算）**：

1. [data-source-onboarding.md](data-source-onboarding.md)（24.3KB）：可执行接入步骤；
2. [development-guidelines.md](development-guidelines.md)（9.0KB）：§2 真实重复才抽象、§5 单一事实来源、§8/§9 拆分、§14 sourceType 分支、§26 AI 阅读成本。

[data-source-architecture.md](data-source-architecture.md)（31.8KB）改为**按需参考**：只有在改公共底座、执行主流程、Workspace 或判断能力归属时才读，不再与 onboarding 同时强制加载。`tab-*` 系列（12 篇、约 514KB）已被 [unified-tab-model-design-2026-12-03.md](unified-tab-model-design-2026-12-03.md) 取代，列入 archive，禁止再作为实现依据。

使用插件先读[中文首页](../README.zh.md)或[English README](../README.md)。Kafka 的完整命令、认证、结果上限和写入约束见[中文使用指南](datasource/kafka.md)／[English guide](datasource/kafka.en.md)。

Nacos 的范围、操作与敏感内容保护见[中文指南](datasource/nacos.md)／[English guide](datasource/nacos.en.md)。公共模块变更与验收证据见[实施记录](nacos-p0-implementation.md)。

OceanBase Oracle 直连候选版本的 Java 配置、功能边界与分层验收见[接入指南](datasource/oceanbase-oracle.md)。真实 OB 验收尚未运行。

本轮连接完整整改的实施范围、13 项问题映射、测试结果和外部 NOT_RUN 边界见[2026-10-28 验收记录](plans/connection-complete-repair-2026-10-28.md)。

## 1. 长期稳定文档

### data-source-onboarding.md

新增数据源的可执行接入指南：当前类型、静态注册、模块接口、调用链、模拟源验收和发布隔离。新增源时先读此文，再按需读架构及专属文档。

### data-source-architecture.md

定义系统是什么、公共底座负责什么、数据源负责什么，以及长期不可破坏的架构边界。

涉及以下任务时必须阅读：

- 新增数据源
- 修改公共底座
- 修改 Workspace
- 修改执行主流程
- 修改 AI/人工协作
- 修改 History / Knowledge
- 大规模跨模块重构
- 判断某能力应该公共还是数据源专属

### code-review-charter.md

定义代码评审的背景、问题分类、证据标准、界限底线和评审后实施流程。任何代码评审、冗余审计、架构审查及评审后的修复均先读此文。

### testing-strategy.md

强制级测试规范：五层模型（unit / contract / guards / integration / L5 真实环境）、目录与命名、标题规范、用例设计、禁止事项、`test/support` 共享基础设施、架构守卫清单、分层入口与 CI、覆盖台账与评审清单。新增/修改测试前必读；可执行门禁为 `test/guards/test-organization.test.mjs`。

### test-coverage-map.md

`src/` 模块 → owner 测试 / 层 / 状态 / 备注的覆盖台账（含显式未覆盖项）。新增 `src/` 模块必须登记。

### development-guidelines.md

定义代码质量和长期维护规则。

重点约束：

- 重复代码
- 重复流程
- 重复 UI / 样式 / 交互
- 重复状态
- 第二套系统
- 过度设计
- God File / God Service
- sourceType 分支泛滥
- 调用链复杂化
- 死代码
- 兼容代码堆积
- AI 阅读成本

### ai-context-guide.md

定义 Cursor / AI 在不同任务下应该读取哪些资料，避免所有任务都加载全部架构文档。

目标是：

“需要多少上下文，就读取多少上下文。”

### connection-runtime.md

连接意图、生命周期、恢复调度、Worker 请求期限与代次（generation）的运行时架构。修改连接层、Worker 协议或超时链路前必读。

### connection-form-spec.md

新建/编辑连接弹窗的表单规范：单卡 + 两列成对、说明只进问号、低频项收进「高级设置」、测试结果贴按钮。改任何连接表单或 `style.css` 的连接区块前必读，验收用 `npm run test:connection-form`。

### architecture-convergence.md

记录「公共底座收敛」的边界：哪些能力必须公共、哪些允许数据源专属、哪些旧结构已删除。

### cleanup-facades.md

登记所有「保留但不合并」的兼容层（如 `src/host/shared/*.mjs` 的路径镜像、`src/shared/primary-keys.ts` 的转发）。新增 facade 必须先写进这里，否则视为漏删。

### frontend-ui-components.md

工作台公共 UI 组件清单与使用约束（`ResourceHeading`、`DbTable`、`SearchTreeSplit`、`ExecutionWorkbench`、`usePagedList` 等），避免各源重复实现。

### workbench-theme.md

主题令牌、暗色模式与 CodeMirror 编辑器配色的唯一来源。

### knowledge-versioning.md

知识库条目的版本、归属与草稿恢复语义。

### AI工具清单.md

AI 工具面清单：17 个工具（11 个 `db_*` 公共入口 + 6 个专属入口），以及各自参数与边界。

### database-chat.md

右栏「数据库助手」聊天面板：入口、专用 `database-chat` preset 与工具白名单、单活会话、助手记忆（`db_memory` / 注入 / 头部记忆弹层）、`chat-kit` 迁移方式、已知宿主边界与验证方式。

### 操作手册.md

面向客户与日常排障的完整功能与操作手册（快速上手、连接、数据源、对象 / 网格 / SQL / 结构维护、历史与经验库、导入导出、图表与 ER 图、Redis / Kafka / Nacos、权限与脱敏、聊天面板、AI 工具、工作集、限额、FAQ）。与 `src/host/ai-help.ts` 的 `db_help` 帮助内容同步维护。

## 2. 数据源文档

目录：

docs/datasource/

只记录某一种数据源真正特殊的行为和约束。

不要在这里重复公共 Workspace、AI、History、Knowledge 等公共体系。

| 文件 | 内容 |
| --- | --- |
| [kafka.md](datasource/kafka.md) / [kafka.en.md](datasource/kafka.en.md) | Kafka 命令、字节与结果上限、写入与未知回执 |
| [nacos.md](datasource/nacos.md) / [nacos.en.md](datasource/nacos.en.md) | Nacos 范围、写入、脱敏保护、AI 工具 |
| [manual-sql.md](datasource/manual-sql.md) | 人工 SQL 的 `manual-query` 通道与超时边界 |
| [connection-text.md](datasource/connection-text.md) | 导入命令快速填表 |
| [oceanbase-oracle.md](datasource/oceanbase-oracle.md) | OceanBase Oracle 候选版接入 |
| [oracle19-types.md](datasource/oracle19-types.md) | Oracle 19c 类型适配 |
| [README.md](datasource/README.md) | 数据源文档编写规范 |

## 3. 实施计划

目录：

docs/plans/

计划文档用于某一次具体重构或开发。

计划可以很详细，包括：

- 文件
- 方法
- 调用链
- 阶段
- 测试
- 验收
- 停止条件

但计划不是永久架构真理。

如果真实代码与旧计划发生明显变化，应重新验证，而不是机械执行旧计划。

长期边界优先参考 architecture 和 guidelines，具体施工参考当前 plan，最终事实以当前代码和实际验证结果为准。

阶段验收按日期记录：[执行边界修复（2026-10-05）](plans/execution-boundary-implementation.md)、[Kafka 排障扩展（2026-10-04～05）](plans/kafka-repair-implementation.md)、[剩余闭环与适配层收敛（2026-10-03）](plans/remaining-closure-implementation.md)、[连接资源隔离验收（2026-10-27）](plans/connection-resource-isolation-acceptance-2026-10-27.md)、[连接完整整改（2026-10-28）](plans/connection-complete-repair-2026-10-28.md)、[OceanBase 集成复核（2026-10-28）](plans/oceanbase-integration-review-2026-10-28.md)、[工作台公共视觉重构（2026-10-29）](plans/workbench-common-visual-refactor-2026-10-29.md)、[连接链路冗余清理（2026-11-01）](plans/connection-chain-cleanup-2026-11-01.md)、[连接导航清理（2026-11-01）](plans/connection-navigation-cleanup-2026-11-01.md)、[连接与工作区隔离修复（2026-11-01）](plans/workspace-isolation-repair-2026-11-01.md)、[Redis db0 Key 可见性修复（2026-11-01）](plans/redis-key-visibility-fix-2026-11-01.md)、[全量冗余与一致性审计（2026-11-02）](plans/redundancy-audit-2026-11-02.md)。各记录只证明当时的版本与覆盖范围；后续源码、安装环境和真实模型须核对对应报告。完整清单见[实施记录索引](plans/README.md)。

## 当前代码评审

- [代码评审章程（2026-11-28 起生效）](code-review-charter.md)：后续评审与评审后修复的强制边界，历史评审记录不能替代当前事实。
- [测试体系评审与重设计方案（2026-12-17）](test-suite-review-2026-12-17.md)：344 文件 / 3217 用例基线、问题清单与五层重设计；只读评审，未授权自动迁移。
- [全面代码评审（2026-11-26）](code-review-2026-11-26.md)：功能、架构与冗余审查，附 Host／驱动／模板／前端／shared 分块证据。
- [代码评审修复（2026-11-26～27）](review-fix-2026-11-26.md)：安全边界、Worker 生命周期、持久化、前端竞态、工程门禁与 1790 项测试验证。
- [全量冗余与一致性审计（2026-11-02）](plans/redundancy-audit-2026-11-02.md)：九维并行审查，含已执行清理、确认冗余、P0/P1 缺陷与分发体积账本。
- [提交前代码评审与验证（2026-10-09）](code-review-2026-10-09.md)：本轮发现、修复、801 项测试及浏览器／打包验证边界。
- [历史代码评审（2026-09-23）](code-review-2026-09-23.md)：评审对象为 alpha.12.13，其中「实际生效的锁文件是 pnpm」的结论已被 `npm ci` 取代，阅读时注意版本差异。

### Connection recovery and source integration

The Host owns connection intent, lifecycle operations and recovery scheduling. Workers use the common source runtime for request deadlines, cancellation, receipts and resource identities; source adapters retain native command, authorization and result semantics. Idle connections are not periodically probed. Actual requests and driver loss events trigger background resource repair, with no replay of failed queries or writes.

Metadata timeouts cancel or isolate their session instead of resetting the whole Worker. Cancellation holds capacity until native cleanup settles; cleanup that cannot be contained escalates after a 10-second grace period. Healthy channels remain usable. A replacement physical resource has a new resource epoch; a replacement Worker or target has a new connection generation.

Oracle editor prewarming fetches columns only. Full details are loaded on demand, with a 12-second aggregate metadata budget inside the 15-second Host deadline. Optional unavailable sections remain explicit. Local recovery preserves the tree, editor and results; tab visibility does not execute queries. See [Connection runtime architecture](connection-runtime.md) for adapter registration and validation boundaries.

数据库快速填表支持格式与边界见[导入命令](datasource/connection-text.md)。
