# 实施计划目录

本目录保存具体任务的实施计划。

正在推进的架构优化见[分阶段方案](architecture-optimization.md)和[进度台账](architecture-optimization-progress.md)。

Plan 和 Architecture 职责不同。

Architecture：

描述长期系统边界。

Plan：

描述某一次具体修改怎么完成。

Plan 可以包含：

- 文件
- 方法
- 调用链
- 迁移顺序
- 测试
- 验收
- 停止条件
- 临时兼容方案

## 执行原则

执行计划前：

1. 确认计划对应的代码版本和当前代码没有发生重大偏差。
2. 阅读计划涉及的实际代码。
3. 按阶段实施和验证。
4. 实际代码与计划明显不一致时停止硬套。
5. 记录计划偏差及原因。

## 完成后

计划完成后：

- 长期有效的架构结论进入 architecture 文档。
- 长期有效的工程原则进入 development-guidelines。
- 数据源特殊规则进入 datasource 文档。
- 临时文件名、方法名和阶段过程继续留在 plan 中，不复制到长期文档。

这样长期文档不会因为一次实施细节不断膨胀。

## 最近实施记录

最新在前。

- [工作集上送接口与 AI 干扰项修复（2026-12-17）](workset-interface-ai-friction-2026-12-17.md)：promptLabel 去噪、scope 口径文案、needsEnvironment、脱敏按源列映射、Oracle 表搜索只匹配表名、登录失败回执不提示重试。

- [桌面端插件独立窗口：方案分析与定稿（2026-11-20）](desktop-plugin-window-analysis-2026-11-20.md)：五方案对比与判定标准，定稿方案 A（保持系统浏览器出口，零改动）；方案 B（宿主受控原生窗口）已完成单测与真实 Electron 冒烟验证后回退，设计存档为演进路线。
- [冗余与过度设计整改记录（2026-11-03）](code-simplicity-repair-2026-11-03.md)：R1—R38 逐项处置、实施中修正的判断，以及集中构建、包闭包、受控回归和浏览器证据。
- [冗余与过度设计根因总结（2026-11-03）](code-simplicity-root-causes-2026-11-03.md)：原 R1—R38 合并为 9 组整改主题，补足回执保存/恢复和人工长文档的真实调用链证据；[完整细项清单](code-simplicity-full-inventory-2026-11-03.md)保留全部候选处置。
- [全量冗余与一致性审计（2026-11-02）](redundancy-audit-2026-11-02.md)：九维并行审查（代码/架构/文档/构建分发/测试/六数据源分模块/连接协议），含已执行清理、确认冗余、P0–P2 缺陷清单、分发体积账本与被推翻的旧判断。
- [Redis db0 Key 不可见修复（2026-11-01）](redis-key-visibility-fix-2026-11-01.md)：db0 的 Key 列表边界与导航可见性。
- [连接与工作区隔离修复（2026-11-01）](workspace-isolation-repair-2026-11-01.md)：按「对话 + 连接」的保留范围、导航目标身份与 32 MiB 回收规则。
- [连接导航清理（2026-11-01）](connection-navigation-cleanup-2026-11-01.md)：SQL 导航控制器归属与非 SQL 独立动作。
- [连接链路冗余清理（2026-11-01）](connection-chain-cleanup-2026-11-01.md)：删除二次注册工厂与共享描述旧方法，统一 `clientModules`／`hostModules`。
- [工作台公共视觉重构（2026-10-29）](workbench-common-visual-refactor-2026-10-29.md)：六源标题、操作、状态、指标、筛选与分栏统一，1229 项测试。
- [连接完整整改（2026-10-28）](connection-complete-repair-2026-10-28.md)：13 项问题映射、按需加载与 1222/1222 测试。
- [OceanBase Oracle 集成复核（2026-10-28）](oceanbase-integration-review-2026-10-28.md)：JDBC 桥接候选版的功能边界与分层验收。
- [DBeaver 连接管理对比（2026-10-27）](dbeaver-connection-followup-review-2026-10-27.md)：四项缺陷，均已由 10-28 整改修复。
- [Oracle 编辑时左侧自动加载根因（2026-10-27）](oracle-connection-refresh-review-2026-10-27.md)：刷新触发源与修复方向。
- [连接资源隔离验收（2026-10-27）](connection-resource-isolation-acceptance-2026-10-27.md)：次日被 10-28 整改记录取代，保留作过程证据。
- [执行边界修复（2026-10-05）](execution-boundary-implementation.md)：执行身份、回执丢失、unknown 冻结、共享结果接纳与网格值语义；记录受控通过及最终实连／安装环境的 NOT_RUN 边界。
- [Kafka 排障与修复（2026-10-04）](kafka-repair-implementation.md)：有界检索、二进制与批量发布、墓碑、测试 Topic 和消费组位点调整。
- [统一事实接纳与解释（2026-10-03）](fact-adoption-implementation.md)：文档 reducer、完整执行身份、普通 SQL 快照、兼容口与回执收敛，含受控与隔离实连边界。
- [Kafka 单条消息发布（2026-10-03）](kafka-produce-implementation.md)：SIT 发布入口、结果未知处理与本轮验收边界。
- [剩余闭环与适配层收敛（2026-10-03）](remaining-closure-implementation.md)：源码变更、接口约定、回归与真实故障验收矩阵。

以下为已完成且被后续记录取代的执行规格，保留作历史参考，不再作为实施依据：

- [Kafka 数据源地基计划](data-source-foundation-kafka-plan.md)：6 处路径已失效，且「Kafka 不支持发送消息/创建 Topic」的描述早被 `kafka_produce` 等推翻。
- [SQL 操作生命周期计划](sql-operation-lifecycle-plan.md)：其中 `withRecord` 已删除，改由 `local-ai-operation.ts` 承担。
- [SQL 标准文本计划](sql-standard-text-plan.md)：纯执行规格，结论已并入 `data-source-foundation-progress.md`。
- [根因修复实施](root-repair-implementation.md)：文中「MySQL 每 30 秒空闲探测」已移除，与 `docs/README.md` 的「不做周期探活」直接冲突。
- [Kafka 只读补全计划](kafka-readonly-completion-plan.md)：内容已完成。
