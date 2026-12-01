# 2026-11-04 全量文件与模块评估台账

配套结论见 [设计评估](design-assessment-2026-11-04.md)。本台账用于证明覆盖范围，不把自动扫描标成逐行人工审计。

全部 721 个文件已读取并有 SHA-256 指纹；713 个 JS/TS 文件解析 AST 并进行额外 unused 语义诊断。生产调用链、状态边界和候选正文另行复核。AST 统计包含匿名回调；分支是 if/case/条件表达式/循环/catch 节点计数，不是标准圈复杂度或缺陷分数。

逐文件表中的“未新增发现”仅表示全量静态和所属功能域评估没有形成新增的可处置项，不证明所有运行路径正确。生产缺陷只有独立复现成功才写入 D1—D4；D5—D7 为结构和维护项。

## 功能域处置

| 功能域 | 文件 | 行数 | 评估 |
| --- | ---: | ---: | --- |
| src/client | 43 | 5,181 | 网格、普通 SQL、AI 外围、对象/结构视图：已有共享草稿/提交算法；页面差异保留。 |
| src/client/completion | 1 | 74 | 网格、普通 SQL、AI 外围、对象/结构视图：已有共享草稿/提交算法；页面差异保留。 |
| src/client/data-sources | 12 | 338 | 六源 Client 注册、连接表单/历史/工作区组合：真实扩展点；不合成万能接口。 |
| src/client/grid-copy | 5 | 525 | 网格、普通 SQL、AI 外围、对象/结构视图：已有共享草稿/提交算法；页面差异保留。 |
| src/client/grid-search | 2 | 83 | 网格、普通 SQL、AI 外围、对象/结构视图：已有共享草稿/提交算法；页面差异保留。 |
| src/client/kafka | 17 | 1,783 | 构造器、补全、总览/组/结果/批次：命令语法与 Host 共享；源特有分页与结果语义保留。 |
| src/client/nacos | 2 | 267 | 配置版本、预览/显式发布、服务页面：独立于文本命令工作区有业务依据。 |
| src/client/redis | 18 | 1,671 | 字节、Key 类型和 DB 作用域真实不同；不机械合并 String/Hash/Stream/Bitmap 编辑。 |
| src/client/schema | 2 | 568 | 目录分层、列预取和前台加载保留；D3 确认索引结算分叉。 |
| src/client/sql | 15 | 1,267 | 页签归属、结果/维护/知识入口：D5 阅读热点；不新增通用执行 Store。 |
| src/client/sql/completion | 2 | 859 | 编辑器局部/不完整语法与执行授权承诺不同；不强制同用权威完整 parser。 |
| src/client/workspace/connection | 9 | 286 | 六源表单复用 Host/Port 与提交入口；本地连接文本解析无脚本执行。 |
| src/client/workspace/knowledge | 10 | 745 | DraftSessions、acceptDraft、执行归属、整理 UI 已复用；保留 SQL 和命令特有能力。 |
| src/client/workspace/parts | 50 | 1,476 | 公共控制、布局、请求 scope、保留工作区、主题、overlay 有真实消费者；不按短文件删除。 |
| src/client/workspace/shell | 10 | 1,497 | 连接树/布局/对话与连接归属：保留状态确有需求；不把权威、草稿和只读投影视作同一状态。 |
| src/client/workspace/source | 8 | 775 | 文档 reducer、保存调度与操作排序职责不同；D1 的根因在 Host 规则/提交边界。 |
| src/client/workspace/tree | 3 | 215 | SQL 目录树与非 SQL 分类树形不同，公共节点和搜索已复用。 |
| src/client/workspace | 1 | 7 | 网格、普通 SQL、AI 外围、对象/结构视图：已有共享草稿/提交算法；页面差异保留。 |
| src | 6 | 331 | 插件、CLI、standalone、Host 契约/DPAPI：部署方式和认证不同，复用实际服务。 |
| src/host | 74 | 8,932 | 连接/执行/凭据/Store/API/文档/知识：D1/D2/D4/D5；生命周期保护不可按层数删除。 |
| src/host/data-sources | 17 | 477 | Registry/Provider/策略合同及 SQL 共用编排保留；D4/D5 为具体反向依赖与分派问题。 |
| src/host/data-sources/kafka | 15 | 1,314 | 消费组/分区/消息/写入回执各有职责，语法共用；不把读取和写入寿命合成通用驱动。 |
| src/host/data-sources/mysql | 9 | 632 | 原生多语句、catalog/query/维护与 recovery 有差异；D4 独立模块导入失败。 |
| src/host/data-sources/nacos | 8 | 436 | 认证、格式/敏感区、CAS/预览消费有实际约束；不套文本 SQL 执行策略。 |
| src/host/data-sources/oceanbase-oracle | 11 | 493 | 共用 Oracle 词法和部分 SQL；JDBC/兼容性边界真实；D4 独立模块导入失败。 |
| src/host/data-sources/oracle | 15 | 1,178 | Thin/Thick、时区/复杂值/资源寿命是必要复杂度；D4 独立模块导入失败。 |
| src/host/data-sources/redis | 9 | 995 | 物理连接槽、租约、任意字节与多 Key 类型不同于 SQL；保留独立驱动。 |
| src/host/dialects | 1 | 10 | 现有方言选择适配保留。 |
| src/host/shared | 2 | 13 | 为原样复制 Worker 保留运行时入口，不是第二份手写规则。 |
| src/shared | 49 | 3,752 | 纯规则/类型/回执/身份：D1/D2；同值不同政策不机械合并。 |
| src/shared/data-sources | 9 | 317 | 客户端可用的目标/方言描述与 Host 原生能力不同，保留两侧边界。 |
| preview | 3 | 84 | 实际 standalone 浏览器入口及预览夹具；不是可直接删除的开发副本。 |
| scripts | 92 | 9,683 | 92 文件全量扫描；构建/包/本机/浏览器/真实服务场景分开；D6/D7，基础助手已复用。 |
| test | 184 | 18,431 | 184 文件全量扫描、159 测试入口均运行；替身隔离 I/O，不按 repair/contract 名称删除测试。 |
| jdbc/src | 2 | 347 | 生产桥与测试驱动夹具边界明确；源码和许可证不作为重复业务实现。 |
| experiments | 3 | 54 | 3 个 54 行实验模块供测试/可行性验证；不是第二套生产授权流程。 |
| 根命令脚本 | 2 | 6 | 两个命令入口仅转交既有启动/打包能力。 |

## 全部文件

| 文件 | 行 | 静态检查 | 关联发现 | 指纹（前 12 位） |
| --- | ---: | --- | --- | --- |
| [src/client/ai-collab-pane.tsx](../../src/client/ai-collab-pane.tsx) | 193 | AST / unused | — | 9bac9cf1b7ea |
| [src/client/ai-executions.tsx](../../src/client/ai-executions.tsx) | 371 | AST / unused | — | 4f831bca56d6 |
| [src/client/ai-query-bus.ts](../../src/client/ai-query-bus.ts) | 134 | AST / unused | — | 83d39fa65665 |
| [src/client/ai-step-chain.tsx](../../src/client/ai-step-chain.tsx) | 34 | AST / unused | — | 15672e5a8370 |
| [src/client/catalog-indexes.ts](../../src/client/catalog-indexes.ts) | 13 | AST / unused | — | ad734ca21ae6 |
| [src/client/cell-detail-viewer.tsx](../../src/client/cell-detail-viewer.tsx) | 96 | AST / unused | — | 9614399570e4 |
| [src/client/completion/interaction.ts](../../src/client/completion/interaction.ts) | 74 | AST / unused | — | b8503dafcebc |
| [src/client/confirm-write-dialog.tsx](../../src/client/confirm-write-dialog.tsx) | 18 | AST / unused | — | 6ab1d6d2b809 |
| [src/client/connection-bridge.ts](../../src/client/connection-bridge.ts) | 104 | AST / unused | — | 6591aec0c6b5 |
| [src/client/current-resolver.ts](../../src/client/current-resolver.ts) | 31 | AST / unused | — | ed99ff66d359 |
| [src/client/data-grid.tsx](../../src/client/data-grid.tsx) | 171 | AST / unused | — | 8e87fdc003ed |
| [src/client/data-sources/history-registry.ts](../../src/client/data-sources/history-registry.ts) | 8 | AST / unused | — | 7a04988d2256 |
| [src/client/data-sources/kafka.tsx](../../src/client/data-sources/kafka.tsx) | 88 | AST / unused | — | 73b0025f9eef |
| [src/client/data-sources/mysql.tsx](../../src/client/data-sources/mysql.tsx) | 15 | AST / unused | — | 903344ed65e1 |
| [src/client/data-sources/nacos-history.tsx](../../src/client/data-sources/nacos-history.tsx) | 10 | AST / unused | — | 1d4bcf8de478 |
| [src/client/data-sources/nacos.tsx](../../src/client/data-sources/nacos.tsx) | 35 | AST / unused | — | 949b5a2b1821 |
| [src/client/data-sources/oceanbase-oracle.tsx](../../src/client/data-sources/oceanbase-oracle.tsx) | 29 | AST / unused | — | 8be732e60e0f |
| [src/client/data-sources/oracle.tsx](../../src/client/data-sources/oracle.tsx) | 15 | AST / unused | — | c67b506ee74c |
| [src/client/data-sources/redis.tsx](../../src/client/data-sources/redis.tsx) | 26 | AST / unused | — | 12bddcc2d51c |
| [src/client/data-sources/registry-core.ts](../../src/client/data-sources/registry-core.ts) | 29 | AST / unused | — | 5ca7d4860c15 |
| [src/client/data-sources/registry.ts](../../src/client/data-sources/registry.ts) | 11 | AST / unused | — | ee0315f2dbe5 |
| [src/client/data-sources/sql-history.tsx](../../src/client/data-sources/sql-history.tsx) | 31 | AST / unused | — | a556462fe36e |
| [src/client/data-sources/types.ts](../../src/client/data-sources/types.ts) | 41 | AST / unused | — | 14ffc645fa43 |
| [src/client/dock-split-context.ts](../../src/client/dock-split-context.ts) | 15 | AST / unused | — | 01710be225dd |
| [src/client/editable-grid-state.ts](../../src/client/editable-grid-state.ts) | 70 | AST / unused | — | 32c18f7c56da |
| [src/client/editor.tsx](../../src/client/editor.tsx) | 115 | AST / unused | — | 807eabb73967 |
| [src/client/execute-dml.ts](../../src/client/execute-dml.ts) | 49 | AST / unused | — | da1c3ec5b94c |
| [src/client/execution-reply.ts](../../src/client/execution-reply.ts) | 22 | AST / unused | — | 95ca1fe120dc |
| [src/client/field-detail-pane.tsx](../../src/client/field-detail-pane.tsx) | 103 | AST / unused | — | ffa47f5236c3 |
| [src/client/grid-copy/format.ts](../../src/client/grid-copy/format.ts) | 92 | AST / unused | — | 5f87b7603911 |
| [src/client/grid-copy/menu.tsx](../../src/client/grid-copy/menu.tsx) | 113 | AST / unused | — | e37b6fad9e19 |
| [src/client/grid-copy/placement.ts](../../src/client/grid-copy/placement.ts) | 20 | AST / unused | — | f6e4c3cfc5c5 |
| [src/client/grid-copy/selection.ts](../../src/client/grid-copy/selection.ts) | 58 | AST / unused | — | 46c051e53c6c |
| [src/client/grid-copy/shell.tsx](../../src/client/grid-copy/shell.tsx) | 242 | AST / unused | — | 8208618bb2c6 |
| [src/client/grid-search/bar.tsx](../../src/client/grid-search/bar.tsx) | 46 | AST / unused | — | 5898afdcbe1f |
| [src/client/grid-search/match.ts](../../src/client/grid-search/match.ts) | 37 | AST / unused | — | 1771831cdb84 |
| [src/client/index.tsx](../../src/client/index.tsx) | 91 | AST / unused | — | c148b17f86e2 |
| [src/client/kafka/builder-candidates.tsx](../../src/client/kafka/builder-candidates.tsx) | 74 | AST / unused | — | a571562280fa |
| [src/client/kafka/builder-model.ts](../../src/client/kafka/builder-model.ts) | 140 | AST / unused | — | e4f9804da0c1 |
| [src/client/kafka/command-builder.tsx](../../src/client/kafka/command-builder.tsx) | 191 | AST / unused | — | d806a058d0c8 |
| [src/client/kafka/completion.ts](../../src/client/kafka/completion.ts) | 99 | AST / unused | — | c2d4f1e21648 |
| [src/client/kafka/connection-fields.tsx](../../src/client/kafka/connection-fields.tsx) | 41 | AST / unused | — | 88a449a9bc00 |
| [src/client/kafka/describe-table.tsx](../../src/client/kafka/describe-table.tsx) | 52 | AST / unused | — | d585f004f3ff |
| [src/client/kafka/describe.ts](../../src/client/kafka/describe.ts) | 66 | AST / unused | — | e241b9d0be80 |
| [src/client/kafka/editor.tsx](../../src/client/kafka/editor.tsx) | 62 | AST / unused | — | 38fc1c2e83ce |
| [src/client/kafka/group-detail.tsx](../../src/client/kafka/group-detail.tsx) | 140 | AST / unused | — | da0bfb629e9e |
| [src/client/kafka/group-summary.ts](../../src/client/kafka/group-summary.ts) | 28 | AST / unused | — | 468913b098e9 |
| [src/client/kafka/history-view.tsx](../../src/client/kafka/history-view.tsx) | 15 | AST / unused | — | d306e989dbf4 |
| [src/client/kafka/inspection-panels.tsx](../../src/client/kafka/inspection-panels.tsx) | 153 | AST / unused | — | a1d2d8d3e3d2 |
| [src/client/kafka/message-view.ts](../../src/client/kafka/message-view.ts) | 14 | AST / unused | — | bf04b64b6192 |
| [src/client/kafka/name-cache.ts](../../src/client/kafka/name-cache.ts) | 29 | AST / unused | — | aac3c24c2a65 |
| [src/client/kafka/overview.tsx](../../src/client/kafka/overview.tsx) | 368 | AST / unused | — | 53a81fe5fcb1 |
| [src/client/kafka/query-workspace.tsx](../../src/client/kafka/query-workspace.tsx) | 101 | AST / unused | — | 6871fa0441d5 |
| [src/client/kafka/results.tsx](../../src/client/kafka/results.tsx) | 210 | AST / unused | — | 066aa6e02d4d |
| [src/client/knowledge-sql-request.ts](../../src/client/knowledge-sql-request.ts) | 126 | AST / unused | — | 04c1b39575f7 |
| [src/client/maintenance-toggle.tsx](../../src/client/maintenance-toggle.tsx) | 34 | AST / unused | — | aa8bdac87297 |
| [src/client/nacos/config-editor.tsx](../../src/client/nacos/config-editor.tsx) | 37 | AST / unused | — | 4cfc9bf19305 |
| [src/client/nacos/workspace.tsx](../../src/client/nacos/workspace.tsx) | 230 | AST / unused | — | 722f9b20b6b8 |
| [src/client/object-home.tsx](../../src/client/object-home.tsx) | 115 | AST / unused | — | 15fefd4cfc7e |
| [src/client/object-workspace.tsx](../../src/client/object-workspace.tsx) | 415 | AST / unused | — | 6897e6e45b40 |
| [src/client/oracle-value-panel.tsx](../../src/client/oracle-value-panel.tsx) | 84 | AST / unused | — | c96ae1ed2cd9 |
| [src/client/query-detail-layout.ts](../../src/client/query-detail-layout.ts) | 36 | AST / unused | — | ebfa3ec43dfe |
| [src/client/query-result-grid.tsx](../../src/client/query-result-grid.tsx) | 215 | AST / unused | — | 1a10c850d252 |
| [src/client/redis/command-editor.tsx](../../src/client/redis/command-editor.tsx) | 78 | AST / unused | — | 5a5cc4551d53 |
| [src/client/redis/completion.ts](../../src/client/redis/completion.ts) | 277 | AST / unused | — | f9cb5dc258f7 |
| [src/client/redis/help.ts](../../src/client/redis/help.ts) | 79 | AST / unused | — | 9f267b7366fc |
| [src/client/redis/history-view.tsx](../../src/client/redis/history-view.tsx) | 25 | AST / unused | — | b3427ce77564 |
| [src/client/redis/history.ts](../../src/client/redis/history.ts) | 7 | AST / unused | — | b975d6312c1f |
| [src/client/redis/key-bitmap.tsx](../../src/client/redis/key-bitmap.tsx) | 26 | AST / unused | — | a0a7f29213d7 |
| [src/client/redis/key-cache.ts](../../src/client/redis/key-cache.ts) | 25 | AST / unused | — | 1f293d4b2651 |
| [src/client/redis/key-card.tsx](../../src/client/redis/key-card.tsx) | 35 | AST / unused | — | abbb3d3cbb3f |
| [src/client/redis/key-model.ts](../../src/client/redis/key-model.ts) | 210 | AST / unused | — | c1483b7db37d |
| [src/client/redis/key-stream.tsx](../../src/client/redis/key-stream.tsx) | 21 | AST / unused | — | 858af44767d0 |
| [src/client/redis/key-string.tsx](../../src/client/redis/key-string.tsx) | 51 | AST / unused | — | c914b08e6e63 |
| [src/client/redis/key-table.tsx](../../src/client/redis/key-table.tsx) | 145 | AST / unused | — | 80808e28d548 |
| [src/client/redis/key-toolbar.tsx](../../src/client/redis/key-toolbar.tsx) | 62 | AST / unused | — | 00da1ceda01e |
| [src/client/redis/key-tree.ts](../../src/client/redis/key-tree.ts) | 32 | AST / unused | — | 497b6e6a71e7 |
| [src/client/redis/overview.tsx](../../src/client/redis/overview.tsx) | 472 | AST / unused | — | 474739e63319 |
| [src/client/redis/result.tsx](../../src/client/redis/result.tsx) | 16 | AST / unused | — | f0905438fd9b |
| [src/client/redis/value.tsx](../../src/client/redis/value.tsx) | 16 | AST / unused | — | c318591a7280 |
| [src/client/redis/workspace.tsx](../../src/client/redis/workspace.tsx) | 94 | AST / unused | — | 9459692c59b3 |
| [src/client/results.tsx](../../src/client/results.tsx) | 51 | AST / unused | — | 41347cb4da24 |
| [src/client/save-experience-dialog.tsx](../../src/client/save-experience-dialog.tsx) | 25 | AST / unused | — | 36639878c3d8 |
| [src/client/schema/refresh.ts](../../src/client/schema/refresh.ts) | 102 | AST / unused | — | 7446b3423db8 |
| [src/client/schema/schema-cache.ts](../../src/client/schema/schema-cache.ts) | 466 | AST / unused | D3 | 6cfcbc2ec1e1 |
| [src/client/schema-tree-node.tsx](../../src/client/schema-tree-node.tsx) | 128 | AST / unused | — | 8c34d6edba48 |
| [src/client/sql/archived-result-view.tsx](../../src/client/sql/archived-result-view.tsx) | 31 | AST / unused | — | 99f4cee791ac |
| [src/client/sql/catalog-controller.ts](../../src/client/sql/catalog-controller.ts) | 14 | AST / unused | — | b1db00f315d2 |
| [src/client/sql/catalog-owners.ts](../../src/client/sql/catalog-owners.ts) | 19 | AST / unused | — | fa5f8e086159 |
| [src/client/sql/completion/engine.ts](../../src/client/sql/completion/engine.ts) | 624 | AST / unused | — | a0ce4296bcdc |
| [src/client/sql/completion/source.ts](../../src/client/sql/completion/source.ts) | 235 | AST / unused | — | 67d742d84a97 |
| [src/client/sql/connection-tree.tsx](../../src/client/sql/connection-tree.tsx) | 43 | AST / unused | — | 80ef233da086 |
| [src/client/sql/conversation-catalogs.ts](../../src/client/sql/conversation-catalogs.ts) | 12 | AST / unused | — | b3e928ef6f19 |
| [src/client/sql/editor-format.ts](../../src/client/sql/editor-format.ts) | 41 | AST / unused | — | 9690a762cb63 |
| [src/client/sql/result-sets.ts](../../src/client/sql/result-sets.ts) | 17 | AST / unused | — | 038b566ff4e8 |
| [src/client/sql/run-snapshot.ts](../../src/client/sql/run-snapshot.ts) | 14 | AST / unused | — | f71a5fca0a83 |
| [src/client/sql/sql-receipts.tsx](../../src/client/sql/sql-receipts.tsx) | 21 | AST / unused | — | d3d6a6ea291d |
| [src/client/sql/unknown-grid-notice.tsx](../../src/client/sql/unknown-grid-notice.tsx) | 22 | AST / unused | — | 42e0e14798fa |
| [src/client/sql/use-grid-save.ts](../../src/client/sql/use-grid-save.ts) | 44 | AST / unused | — | d81fa16a58c7 |
| [src/client/sql/use-query-maintenance.ts](../../src/client/sql/use-query-maintenance.ts) | 28 | AST / unused | — | 2e82170d342b |
| [src/client/sql/use-sql-knowledge.tsx](../../src/client/sql/use-sql-knowledge.tsx) | 596 | AST / unused | D5 | 085d3bd669de |
| [src/client/sql/use-tab-execution.ts](../../src/client/sql/use-tab-execution.ts) | 44 | AST / unused | — | 6fc922b440f3 |
| [src/client/sql/workspace-bindings.tsx](../../src/client/sql/workspace-bindings.tsx) | 321 | AST / unused | — | 0005f9a79ba8 |
| [src/client/sql-pane-layout.ts](../../src/client/sql-pane-layout.ts) | 62 | AST / unused | — | 11c66f539188 |
| [src/client/sql-run-workspace.tsx](../../src/client/sql-run-workspace.tsx) | 188 | AST / unused | — | 47a2ef1c84bc |
| [src/client/sql-template-library.tsx](../../src/client/sql-template-library.tsx) | 10 | AST / unused | — | 10e6899d5c1b |
| [src/client/sql-toolbar-schema-table.tsx](../../src/client/sql-toolbar-schema-table.tsx) | 68 | AST / unused | — | 90d78f2aba2b |
| [src/client/sql-toolbar-template-picker.tsx](../../src/client/sql-toolbar-template-picker.tsx) | 98 | AST / unused | — | 99501f320b6d |
| [src/client/sql-workspace-tab.tsx](../../src/client/sql-workspace-tab.tsx) | 493 | AST / unused | — | 35d58a3d6e7d |
| [src/client/structure-form.tsx](../../src/client/structure-form.tsx) | 44 | AST / unused | — | 73e0df3ee04e |
| [src/client/style-css.ts](../../src/client/style-css.ts) | 3 | AST / unused | — | 53ae7d6455b4 |
| [src/client/style.css](../../src/client/style.css) | 1042 | 文本 / 所属功能域 | — | 0d08d96fe69c |
| [src/client/table-structure-pane.tsx](../../src/client/table-structure-pane.tsx) | 90 | AST / unused | — | 140113683d5e |
| [src/client/table-structure.tsx](../../src/client/table-structure.tsx) | 3 | AST / unused | — | 37613eb6b455 |
| [src/client/table-tree-node.tsx](../../src/client/table-tree-node.tsx) | 145 | AST / unused | — | 0cdb38d14d30 |
| [src/client/theme.css](../../src/client/theme.css) | 4 | 文本 / 所属功能域 | — | 1d4e96c8c815 |
| [src/client/tree-focus.ts](../../src/client/tree-focus.ts) | 22 | AST / unused | — | 4fb89cc47958 |
| [src/client/tree-pane-actions.ts](../../src/client/tree-pane-actions.ts) | 14 | AST / unused | — | 28c5b3ac1c9a |
| [src/client/workspace/connection/connection-form-host-port.tsx](../../src/client/workspace/connection/connection-form-host-port.tsx) | 41 | AST / unused | — | 4d4cbae3620c |
| [src/client/workspace/connection/connection-form-mysql.tsx](../../src/client/workspace/connection/connection-form-mysql.tsx) | 21 | AST / unused | — | dbf6e0f3e1a3 |
| [src/client/workspace/connection/connection-form-nacos.tsx](../../src/client/workspace/connection/connection-form-nacos.tsx) | 22 | AST / unused | — | 71ee49bbd53c |
| [src/client/workspace/connection/connection-form-oracle.tsx](../../src/client/workspace/connection/connection-form-oracle.tsx) | 24 | AST / unused | — | 4b1149228bdd |
| [src/client/workspace/connection/connection-form-redis.tsx](../../src/client/workspace/connection/connection-form-redis.tsx) | 44 | AST / unused | — | 8f98d6746644 |
| [src/client/workspace/connection/connection-form-types.ts](../../src/client/workspace/connection/connection-form-types.ts) | 15 | AST / unused | — | c3a2d2299c9b |
| [src/client/workspace/connection/connection-form.tsx](../../src/client/workspace/connection/connection-form.tsx) | 104 | AST / unused | — | 06e86b8cc95f |
| [src/client/workspace/connection/connection-text-input.tsx](../../src/client/workspace/connection/connection-text-input.tsx) | 7 | AST / unused | — | f2ba4e23c81f |
| [src/client/workspace/connection/submit-connection.ts](../../src/client/workspace/connection/submit-connection.ts) | 8 | AST / unused | — | 14582261ecb7 |
| [src/client/workspace/knowledge/draft-recovery.tsx](../../src/client/workspace/knowledge/draft-recovery.tsx) | 14 | AST / unused | — | bc840a1fd9df |
| [src/client/workspace/knowledge/draft-session.ts](../../src/client/workspace/knowledge/draft-session.ts) | 84 | AST / unused | — | 657fc832d25a |
| [src/client/workspace/knowledge/execution-owner.ts](../../src/client/workspace/knowledge/execution-owner.ts) | 72 | AST / unused | — | e338544d8af2 |
| [src/client/workspace/knowledge/execution-snapshot.tsx](../../src/client/workspace/knowledge/execution-snapshot.tsx) | 10 | AST / unused | — | e3d1be03aa3c |
| [src/client/workspace/knowledge/knowledge-layout.tsx](../../src/client/workspace/knowledge/knowledge-layout.tsx) | 45 | AST / unused | — | de920ad45741 |
| [src/client/workspace/knowledge/knowledge-library.tsx](../../src/client/workspace/knowledge/knowledge-library.tsx) | 103 | AST / unused | — | a1c32767a6af |
| [src/client/workspace/knowledge/knowledge-parts.tsx](../../src/client/workspace/knowledge/knowledge-parts.tsx) | 42 | AST / unused | — | f13bcadedc9e |
| [src/client/workspace/knowledge/knowledge-tidy.tsx](../../src/client/workspace/knowledge/knowledge-tidy.tsx) | 59 | AST / unused | — | a3be495fe01c |
| [src/client/workspace/knowledge/use-knowledge-library.ts](../../src/client/workspace/knowledge/use-knowledge-library.ts) | 204 | AST / unused | — | 6e0200053020 |
| [src/client/workspace/knowledge/use-knowledge-tidy.ts](../../src/client/workspace/knowledge/use-knowledge-tidy.ts) | 112 | AST / unused | — | bcd0f3b44cd9 |
| [src/client/workspace/parts/controls/button.tsx](../../src/client/workspace/parts/controls/button.tsx) | 9 | AST / unused | — | e610ec5683cc |
| [src/client/workspace/parts/controls/form-field.tsx](../../src/client/workspace/parts/controls/form-field.tsx) | 6 | AST / unused | — | 4fd33982f562 |
| [src/client/workspace/parts/controls/listbox.ts](../../src/client/workspace/parts/controls/listbox.ts) | 12 | AST / unused | — | 949181dbbe0d |
| [src/client/workspace/parts/controls/resource-actions.tsx](../../src/client/workspace/parts/controls/resource-actions.tsx) | 31 | AST / unused | — | 7c2dec2288d8 |
| [src/client/workspace/parts/controls/search-field.tsx](../../src/client/workspace/parts/controls/search-field.tsx) | 7 | AST / unused | — | 7d4628c3a374 |
| [src/client/workspace/parts/controls/search-select.tsx](../../src/client/workspace/parts/controls/search-select.tsx) | 116 | AST / unused | — | 3267f9218684 |
| [src/client/workspace/parts/controls/text-editor-extensions.ts](../../src/client/workspace/parts/controls/text-editor-extensions.ts) | 10 | AST / unused | — | 998595208f89 |
| [src/client/workspace/parts/feedback/clipboard.ts](../../src/client/workspace/parts/feedback/clipboard.ts) | 4 | AST / unused | — | 159e49073b41 |
| [src/client/workspace/parts/feedback/copy-button.tsx](../../src/client/workspace/parts/feedback/copy-button.tsx) | 8 | AST / unused | — | 871b14d8823d |
| [src/client/workspace/parts/feedback/download.ts](../../src/client/workspace/parts/feedback/download.ts) | 7 | AST / unused | — | 9a225173dd79 |
| [src/client/workspace/parts/feedback/empty-state.tsx](../../src/client/workspace/parts/feedback/empty-state.tsx) | 5 | AST / unused | — | be10c6dfa3af |
| [src/client/workspace/parts/feedback/resource-error.tsx](../../src/client/workspace/parts/feedback/resource-error.tsx) | 9 | AST / unused | — | d6b82da5da7c |
| [src/client/workspace/parts/feedback/resource-read-state.tsx](../../src/client/workspace/parts/feedback/resource-read-state.tsx) | 6 | AST / unused | — | 5a3d1214abb1 |
| [src/client/workspace/parts/feedback/resource-status.tsx](../../src/client/workspace/parts/feedback/resource-status.tsx) | 7 | AST / unused | — | 4f1ab45136cd |
| [src/client/workspace/parts/formatted-cell-value.ts](../../src/client/workspace/parts/formatted-cell-value.ts) | 27 | AST / unused | — | 16890b077843 |
| [src/client/workspace/parts/hooks/editor-host.ts](../../src/client/workspace/parts/hooks/editor-host.ts) | 49 | AST / unused | — | 5d61d1b6e49d |
| [src/client/workspace/parts/hooks/live-render.ts](../../src/client/workspace/parts/hooks/live-render.ts) | 28 | AST / unused | — | c6b0a57e6fb1 |
| [src/client/workspace/parts/hooks/use-drag-resize.ts](../../src/client/workspace/parts/hooks/use-drag-resize.ts) | 28 | AST / unused | — | 756f509a80aa |
| [src/client/workspace/parts/hooks/use-panel-size.ts](../../src/client/workspace/parts/hooks/use-panel-size.ts) | 19 | AST / unused | — | cc6ca769ff86 |
| [src/client/workspace/parts/layout/db-table.ts](../../src/client/workspace/parts/layout/db-table.ts) | 46 | AST / unused | — | 7da25d2ebad4 |
| [src/client/workspace/parts/layout/db-table.tsx](../../src/client/workspace/parts/layout/db-table.tsx) | 72 | AST / unused | — | 8ffa8e177b3f |
| [src/client/workspace/parts/layout/drawer-chrome.tsx](../../src/client/workspace/parts/layout/drawer-chrome.tsx) | 9 | AST / unused | — | 7e02bbdb5fb8 |
| [src/client/workspace/parts/layout/pagination.tsx](../../src/client/workspace/parts/layout/pagination.tsx) | 5 | AST / unused | — | 61003f6c97c6 |
| [src/client/workspace/parts/layout/query-result-frame.tsx](../../src/client/workspace/parts/layout/query-result-frame.tsx) | 67 | AST / unused | — | 44fd30de3c69 |
| [src/client/workspace/parts/layout/resource-filters.tsx](../../src/client/workspace/parts/layout/resource-filters.tsx) | 10 | AST / unused | — | ec8dbd58778c |
| [src/client/workspace/parts/layout/resource-list.tsx](../../src/client/workspace/parts/layout/resource-list.tsx) | 27 | AST / unused | — | 8378be7ca612 |
| [src/client/workspace/parts/layout/resource-metrics.tsx](../../src/client/workspace/parts/layout/resource-metrics.tsx) | 6 | AST / unused | — | e9588b4d84cc |
| [src/client/workspace/parts/layout/resource-toolbar.tsx](../../src/client/workspace/parts/layout/resource-toolbar.tsx) | 12 | AST / unused | — | b95ead6081a2 |
| [src/client/workspace/parts/layout/text-diff.tsx](../../src/client/workspace/parts/layout/text-diff.tsx) | 96 | AST / unused | — | 05afe09db1f4 |
| [src/client/workspace/parts/layout/workspace-tabs.tsx](../../src/client/workspace/parts/layout/workspace-tabs.tsx) | 38 | AST / unused | — | eae261ccfa5f |
| [src/client/workspace/parts/navigation-guard.ts](../../src/client/workspace/parts/navigation-guard.ts) | 28 | AST / unused | — | 6117b0f45191 |
| [src/client/workspace/parts/overlay/action-menu.tsx](../../src/client/workspace/parts/overlay/action-menu.tsx) | 19 | AST / unused | — | 006f71319d11 |
| [src/client/workspace/parts/overlay/confirm.tsx](../../src/client/workspace/parts/overlay/confirm.tsx) | 27 | AST / unused | — | ecb5decc259f |
| [src/client/workspace/parts/overlay/dialog-frame.tsx](../../src/client/workspace/parts/overlay/dialog-frame.tsx) | 21 | AST / unused | — | 4ed01a5dd4b6 |
| [src/client/workspace/parts/overlay/dialog.ts](../../src/client/workspace/parts/overlay/dialog.ts) | 63 | AST / unused | — | 2a9b825549da |
| [src/client/workspace/parts/overlay/floating-surface.tsx](../../src/client/workspace/parts/overlay/floating-surface.tsx) | 56 | AST / unused | — | 7b5d04c6e5a5 |
| [src/client/workspace/parts/overlay/menu.tsx](../../src/client/workspace/parts/overlay/menu.tsx) | 35 | AST / unused | — | 26300d6e336b |
| [src/client/workspace/parts/overlay/overlay-events.ts](../../src/client/workspace/parts/overlay/overlay-events.ts) | 22 | AST / unused | — | 4db15ef6fbff |
| [src/client/workspace/parts/overlay/tooltip.tsx](../../src/client/workspace/parts/overlay/tooltip.tsx) | 52 | AST / unused | — | 0a8121e9f0bf |
| [src/client/workspace/parts/overlay/use-drawer-focus.ts](../../src/client/workspace/parts/overlay/use-drawer-focus.ts) | 9 | AST / unused | — | f72e9c7994eb |
| [src/client/workspace/parts/overlay-menu.ts](../../src/client/workspace/parts/overlay-menu.ts) | 9 | AST / unused | — | 67707717809f |
| [src/client/workspace/parts/preview-json.tsx](../../src/client/workspace/parts/preview-json.tsx) | 7 | AST / unused | — | eb6b8dd4aa37 |
| [src/client/workspace/parts/request-scope.ts](../../src/client/workspace/parts/request-scope.ts) | 48 | AST / unused | — | f0cdbbdee350 |
| [src/client/workspace/parts/retained-workspace.tsx](../../src/client/workspace/parts/retained-workspace.tsx) | 47 | AST / unused | — | e42428a91f67 |
| [src/client/workspace/parts/theme/editor-theme.ts](../../src/client/workspace/parts/theme/editor-theme.ts) | 20 | AST / unused | — | e78fe8e4112c |
| [src/client/workspace/parts/theme/host-theme.ts](../../src/client/workspace/parts/theme/host-theme.ts) | 51 | AST / unused | — | 069add896343 |
| [src/client/workspace/parts/theme/theme-tokens.ts](../../src/client/workspace/parts/theme/theme-tokens.ts) | 54 | AST / unused | — | 0fa7902a8de6 |
| [src/client/workspace/parts/theme/use-workbench-theme.ts](../../src/client/workspace/parts/theme/use-workbench-theme.ts) | 13 | AST / unused | — | 555e6eb39bcc |
| [src/client/workspace/parts/theme/workbench-theme.ts](../../src/client/workspace/parts/theme/workbench-theme.ts) | 50 | AST / unused | — | b6259cb7827e |
| [src/client/workspace/parts/use-paged-list.ts](../../src/client/workspace/parts/use-paged-list.ts) | 69 | AST / unused | — | 199e93a34f1e |
| [src/client/workspace/shell/catalog-filter-copy.ts](../../src/client/workspace/shell/catalog-filter-copy.ts) | 42 | AST / unused | — | fc816ea341a0 |
| [src/client/workspace/shell/catalog-root-node.tsx](../../src/client/workspace/shell/catalog-root-node.tsx) | 26 | AST / unused | — | ab86e8598068 |
| [src/client/workspace/shell/connection-tree-branch.tsx](../../src/client/workspace/shell/connection-tree-branch.tsx) | 127 | AST / unused | — | d0bdc21a38b6 |
| [src/client/workspace/shell/connection-tree-list.tsx](../../src/client/workspace/shell/connection-tree-list.tsx) | 265 | AST / unused | — | 359d61687185 |
| [src/client/workspace/shell/connection-tree-model.ts](../../src/client/workspace/shell/connection-tree-model.ts) | 225 | AST / unused | — | 2521482b664d |
| [src/client/workspace/shell/database-workspace.tsx](../../src/client/workspace/shell/database-workspace.tsx) | 374 | AST / unused | — | 36060782c738 |
| [src/client/workspace/shell/dialect-logo.tsx](../../src/client/workspace/shell/dialect-logo.tsx) | 10 | AST / unused | — | f0fd6f26fceb |
| [src/client/workspace/shell/pane-gutter.tsx](../../src/client/workspace/shell/pane-gutter.tsx) | 65 | AST / unused | — | 52d72f030ffd |
| [src/client/workspace/shell/visible-catalog-dialog.tsx](../../src/client/workspace/shell/visible-catalog-dialog.tsx) | 55 | AST / unused | — | fb5aa07efae9 |
| [src/client/workspace/shell/workbench-shell.tsx](../../src/client/workspace/shell/workbench-shell.tsx) | 308 | AST / unused | — | f69bca60fe16 |
| [src/client/workspace/source/ai-control-bar.tsx](../../src/client/workspace/source/ai-control-bar.tsx) | 22 | AST / unused | — | 32f08f7c4ebb |
| [src/client/workspace/source/execution-details.tsx](../../src/client/workspace/source/execution-details.tsx) | 8 | AST / unused | — | 2e796f929794 |
| [src/client/workspace/source/execution-workbench.tsx](../../src/client/workspace/source/execution-workbench.tsx) | 89 | AST / unused | — | 33ec16efc51a |
| [src/client/workspace/source/latest-save.ts](../../src/client/workspace/source/latest-save.ts) | 44 | AST / unused | — | 97a0a3de594b |
| [src/client/workspace/source/source-workspace.tsx](../../src/client/workspace/source/source-workspace.tsx) | 237 | AST / unused | — | b65490347db4 |
| [src/client/workspace/source/storage-notice.tsx](../../src/client/workspace/source/storage-notice.tsx) | 37 | AST / unused | — | 281eb64e3b3a |
| [src/client/workspace/source/use-execution-document.ts](../../src/client/workspace/source/use-execution-document.ts) | 286 | AST / unused | — | a9aa07fbe915 |
| [src/client/workspace/source/workspace-navigation.ts](../../src/client/workspace/source/workspace-navigation.ts) | 52 | AST / unused | — | ac69bfb5f0e5 |
| [src/client/workspace/tree/search-tree.tsx](../../src/client/workspace/tree/search-tree.tsx) | 130 | AST / unused | — | 4308ad613660 |
| [src/client/workspace/tree/tree-branch.tsx](../../src/client/workspace/tree/tree-branch.tsx) | 55 | AST / unused | — | 85c013c033ad |
| [src/client/workspace/tree/tree-loading-icon.tsx](../../src/client/workspace/tree/tree-loading-icon.tsx) | 30 | AST / unused | — | 6d938530de12 |
| [src/client/workspace/workspace-action.ts](../../src/client/workspace/workspace-action.ts) | 7 | AST / unused | — | 23fd366f7ebf |
| [src/client/workspace-sources.tsx](../../src/client/workspace-sources.tsx) | 36 | AST / unused | — | 282fedb8f60e |
| [src/dsh-types.d.ts](../../src/dsh-types.d.ts) | 11 | AST / unused | — | 8f585b0519d6 |
| [src/host/ai-connection-resolve.ts](../../src/host/ai-connection-resolve.ts) | 129 | AST / unused | — | b2479363bfa9 |
| [src/host/ai-redaction.ts](../../src/host/ai-redaction.ts) | 73 | AST / unused | — | 2d2db2cac8e8 |
| [src/host/ai-service-ports.ts](../../src/host/ai-service-ports.ts) | 34 | AST / unused | — | 7dc23eefe7d0 |
| [src/host/ai-tool-context.ts](../../src/host/ai-tool-context.ts) | 8 | AST / unused | — | 44e03eba0eb5 |
| [src/host/ai-tool-display.ts](../../src/host/ai-tool-display.ts) | 10 | AST / unused | — | 047833bcfcb6 |
| [src/host/ai-tool-guides.ts](../../src/host/ai-tool-guides.ts) | 72 | AST / unused | — | 3906e5830641 |
| [src/host/ai-tool-registration.ts](../../src/host/ai-tool-registration.ts) | 56 | AST / unused | — | 179a3944dad3 |
| [src/host/ai-tools.ts](../../src/host/ai-tools.ts) | 567 | AST / unused | D4 | 0cc77b858afe |
| [src/host/browse.mjs](../../src/host/browse.mjs) | 37 | AST / unused | — | 7316ae159d47 |
| [src/host/catalog.mjs](../../src/host/catalog.mjs) | 11 | AST / unused | — | a0f80fbaf588 |
| [src/host/cell-value.mjs](../../src/host/cell-value.mjs) | 42 | AST / unused | — | ee59474cc2d8 |
| [src/host/connect-error.mjs](../../src/host/connect-error.mjs) | 42 | AST / unused | — | 7680f52ae2f7 |
| [src/host/connection-api.ts](../../src/host/connection-api.ts) | 283 | AST / unused | — | 9778e5930cbe |
| [src/host/connection-failure.mjs](../../src/host/connection-failure.mjs) | 22 | AST / unused | — | 2e8f38dad2e3 |
| [src/host/connection-runtime.ts](../../src/host/connection-runtime.ts) | 40 | AST / unused | — | b700926818d4 |
| [src/host/connection-scheduler.ts](../../src/host/connection-scheduler.ts) | 77 | AST / unused | — | ac1795e001de |
| [src/host/connection-service.ts](../../src/host/connection-service.ts) | 1327 | AST / unused | D5 | 19c54ae03b40 |
| [src/host/connection-worker.mjs](../../src/host/connection-worker.mjs) | 193 | AST / unused | — | 305a9eea1ed8 |
| [src/host/conversation-workbench-store.ts](../../src/host/conversation-workbench-store.ts) | 127 | AST / unused | D1 | 9ab34112e350 |
| [src/host/data-sources/catalog-common.mjs](../../src/host/data-sources/catalog-common.mjs) | 83 | AST / unused | — | 9c26501b026b |
| [src/host/data-sources/kafka/ai-tools.ts](../../src/host/data-sources/kafka/ai-tools.ts) | 161 | AST / unused | — | 8cbebb226405 |
| [src/host/data-sources/kafka/command.mjs](../../src/host/data-sources/kafka/command.mjs) | 9 | AST / unused | — | 43a8a7b38e76 |
| [src/host/data-sources/kafka/connection.mjs](../../src/host/data-sources/kafka/connection.mjs) | 62 | AST / unused | — | b91f61f74b91 |
| [src/host/data-sources/kafka/driver.mjs](../../src/host/data-sources/kafka/driver.mjs) | 486 | AST / unused | — | 7df8fccc71d9 |
| [src/host/data-sources/kafka/execution.ts](../../src/host/data-sources/kafka/execution.ts) | 83 | AST / unused | — | 0bac101fe43f |
| [src/host/data-sources/kafka/explorer.ts](../../src/host/data-sources/kafka/explorer.ts) | 68 | AST / unused | — | 6ddb05609a40 |
| [src/host/data-sources/kafka/group.mjs](../../src/host/data-sources/kafka/group.mjs) | 116 | AST / unused | — | 4055b62997dd |
| [src/host/data-sources/kafka/inspection.mjs](../../src/host/data-sources/kafka/inspection.mjs) | 144 | AST / unused | — | 80bbfc3d5443 |
| [src/host/data-sources/kafka/knowledge-policy.ts](../../src/host/data-sources/kafka/knowledge-policy.ts) | 16 | AST / unused | — | 932ecffe7178 |
| [src/host/data-sources/kafka/knowledge.ts](../../src/host/data-sources/kafka/knowledge.ts) | 3 | AST / unused | — | fb60711e564d |
| [src/host/data-sources/kafka/module.ts](../../src/host/data-sources/kafka/module.ts) | 32 | AST / unused | — | b25fc77413cf |
| [src/host/data-sources/kafka/operation-scope.mjs](../../src/host/data-sources/kafka/operation-scope.mjs) | 45 | AST / unused | — | 60cbf4f79a06 |
| [src/host/data-sources/kafka/read-policy.mjs](../../src/host/data-sources/kafka/read-policy.mjs) | 3 | AST / unused | — | 99feee7d2bcf |
| [src/host/data-sources/kafka/result.mjs](../../src/host/data-sources/kafka/result.mjs) | 80 | AST / unused | — | 8d40d2bfbff5 |
| [src/host/data-sources/kafka/runtime.mjs](../../src/host/data-sources/kafka/runtime.mjs) | 6 | AST / unused | — | a8f881f433b4 |
| [src/host/data-sources/maintenance-error.mjs](../../src/host/data-sources/maintenance-error.mjs) | 3 | AST / unused | — | 554df33aae09 |
| [src/host/data-sources/module-types.ts](../../src/host/data-sources/module-types.ts) | 56 | AST / unused | — | 68e95c5f95a4 |
| [src/host/data-sources/modules.ts](../../src/host/data-sources/modules.ts) | 41 | AST / unused | D4 | 2254bf2a5da4 |
| [src/host/data-sources/mysql/catalog.mjs](../../src/host/data-sources/mysql/catalog.mjs) | 97 | AST / unused | — | d5bbeade9304 |
| [src/host/data-sources/mysql/connection.mjs](../../src/host/data-sources/mysql/connection.mjs) | 14 | AST / unused | — | 46115838ce31 |
| [src/host/data-sources/mysql/driver.mjs](../../src/host/data-sources/mysql/driver.mjs) | 227 | AST / unused | — | 8e7b695b000b |
| [src/host/data-sources/mysql/index.mjs](../../src/host/data-sources/mysql/index.mjs) | 36 | AST / unused | — | 31b9bd112d3f |
| [src/host/data-sources/mysql/maintenance.mjs](../../src/host/data-sources/mysql/maintenance.mjs) | 86 | AST / unused | — | 98db5dd823ca |
| [src/host/data-sources/mysql/module.ts](../../src/host/data-sources/mysql/module.ts) | 16 | AST / unused | D4 | f30987d99683 |
| [src/host/data-sources/mysql/policy.mjs](../../src/host/data-sources/mysql/policy.mjs) | 92 | AST / unused | — | 99d6c7e810ff |
| [src/host/data-sources/mysql/runtime.mjs](../../src/host/data-sources/mysql/runtime.mjs) | 5 | AST / unused | — | cb9fb670d473 |
| [src/host/data-sources/mysql/template-parser.ts](../../src/host/data-sources/mysql/template-parser.ts) | 59 | AST / unused | — | dbbab3dba9fe |
| [src/host/data-sources/nacos/ai-tools.ts](../../src/host/data-sources/nacos/ai-tools.ts) | 61 | AST / unused | — | f3fc99dd7a72 |
| [src/host/data-sources/nacos/config-protection.mjs](../../src/host/data-sources/nacos/config-protection.mjs) | 95 | AST / unused | — | 93963e4f44d5 |
| [src/host/data-sources/nacos/configuration-service.mjs](../../src/host/data-sources/nacos/configuration-service.mjs) | 47 | AST / unused | — | a3a58214d20d |
| [src/host/data-sources/nacos/http-client.mjs](../../src/host/data-sources/nacos/http-client.mjs) | 96 | AST / unused | — | 60969dbc9382 |
| [src/host/data-sources/nacos/markup-protection.mjs](../../src/host/data-sources/nacos/markup-protection.mjs) | 86 | AST / unused | — | bde331e5a55a |
| [src/host/data-sources/nacos/module.ts](../../src/host/data-sources/nacos/module.ts) | 22 | AST / unused | — | 2e33aaf45c4a |
| [src/host/data-sources/nacos/naming-service.mjs](../../src/host/data-sources/nacos/naming-service.mjs) | 24 | AST / unused | — | ce405413cfe5 |
| [src/host/data-sources/nacos/runtime.mjs](../../src/host/data-sources/nacos/runtime.mjs) | 5 | AST / unused | — | 4fdb15769103 |
| [src/host/data-sources/oceanbase-oracle/bridge.mjs](../../src/host/data-sources/oceanbase-oracle/bridge.mjs) | 173 | AST / unused | — | 221ef2796d67 |
| [src/host/data-sources/oceanbase-oracle/catalog.mjs](../../src/host/data-sources/oceanbase-oracle/catalog.mjs) | 44 | AST / unused | — | e839d778628b |
| [src/host/data-sources/oceanbase-oracle/connection.mjs](../../src/host/data-sources/oceanbase-oracle/connection.mjs) | 12 | AST / unused | — | 40a5df0b3d4f |
| [src/host/data-sources/oceanbase-oracle/driver.mjs](../../src/host/data-sources/oceanbase-oracle/driver.mjs) | 139 | AST / unused | — | ea862ea88edf |
| [src/host/data-sources/oceanbase-oracle/index.mjs](../../src/host/data-sources/oceanbase-oracle/index.mjs) | 15 | AST / unused | — | 5b381a261544 |
| [src/host/data-sources/oceanbase-oracle/maintenance.mjs](../../src/host/data-sources/oceanbase-oracle/maintenance.mjs) | 26 | AST / unused | — | 22696a620606 |
| [src/host/data-sources/oceanbase-oracle/module.ts](../../src/host/data-sources/oceanbase-oracle/module.ts) | 16 | AST / unused | D4 | 807595bfc751 |
| [src/host/data-sources/oceanbase-oracle/policy.mjs](../../src/host/data-sources/oceanbase-oracle/policy.mjs) | 16 | AST / unused | — | 4766c1553637 |
| [src/host/data-sources/oceanbase-oracle/runtime.mjs](../../src/host/data-sources/oceanbase-oracle/runtime.mjs) | 6 | AST / unused | — | 1e2256c5ad15 |
| [src/host/data-sources/oceanbase-oracle/session.mjs](../../src/host/data-sources/oceanbase-oracle/session.mjs) | 21 | AST / unused | — | a69993e00114 |
| [src/host/data-sources/oceanbase-oracle/sql.mjs](../../src/host/data-sources/oceanbase-oracle/sql.mjs) | 25 | AST / unused | — | 153016fb42a0 |
| [src/host/data-sources/oracle/catalog.mjs](../../src/host/data-sources/oracle/catalog.mjs) | 146 | AST / unused | — | c27ba32e8ebe |
| [src/host/data-sources/oracle/connection.mjs](../../src/host/data-sources/oracle/connection.mjs) | 29 | AST / unused | — | 7f54d6ad5395 |
| [src/host/data-sources/oracle/driver.mjs](../../src/host/data-sources/oracle/driver.mjs) | 172 | AST / unused | — | 094c6e508776 |
| [src/host/data-sources/oracle/index.mjs](../../src/host/data-sources/oracle/index.mjs) | 35 | AST / unused | — | 3433d62e39e6 |
| [src/host/data-sources/oracle/maintenance.mjs](../../src/host/data-sources/oracle/maintenance.mjs) | 87 | AST / unused | — | 43556dcb8ccc |
| [src/host/data-sources/oracle/module.ts](../../src/host/data-sources/oracle/module.ts) | 16 | AST / unused | D4 | 525bc2393677 |
| [src/host/data-sources/oracle/parse-script.mjs](../../src/host/data-sources/oracle/parse-script.mjs) | 12 | AST / unused | — | 33f27e9c521b |
| [src/host/data-sources/oracle/policy.mjs](../../src/host/data-sources/oracle/policy.mjs) | 61 | AST / unused | — | b23131062e43 |
| [src/host/data-sources/oracle/resources.mjs](../../src/host/data-sources/oracle/resources.mjs) | 171 | AST / unused | — | cc8f3b939a56 |
| [src/host/data-sources/oracle/runtime-port.mjs](../../src/host/data-sources/oracle/runtime-port.mjs) | 10 | AST / unused | — | 6803145445d8 |
| [src/host/data-sources/oracle/runtime.mjs](../../src/host/data-sources/oracle/runtime.mjs) | 5 | AST / unused | — | d4cdbb6d72df |
| [src/host/data-sources/oracle/sql-shared.mjs](../../src/host/data-sources/oracle/sql-shared.mjs) | 22 | AST / unused | — | 1b15b6ef7508 |
| [src/host/data-sources/oracle/template-ast.ts](../../src/host/data-sources/oracle/template-ast.ts) | 156 | AST / unused | — | 3896135604df |
| [src/host/data-sources/oracle/temporal.mjs](../../src/host/data-sources/oracle/temporal.mjs) | 27 | AST / unused | — | 356d7f17df41 |
| [src/host/data-sources/oracle/values.mjs](../../src/host/data-sources/oracle/values.mjs) | 229 | AST / unused | — | b45cd1dbb553 |
| [src/host/data-sources/provider-registry.mjs](../../src/host/data-sources/provider-registry.mjs) | 44 | AST / unused | — | 4965940bb90d |
| [src/host/data-sources/redis/clients.mjs](../../src/host/data-sources/redis/clients.mjs) | 156 | AST / unused | — | 6d97d8360b2f |
| [src/host/data-sources/redis/execution.ts](../../src/host/data-sources/redis/execution.ts) | 38 | AST / unused | — | b4059a8dd5eb |
| [src/host/data-sources/redis/explorer.ts](../../src/host/data-sources/redis/explorer.ts) | 24 | AST / unused | — | 27b2b5dd1f4a |
| [src/host/data-sources/redis/index.mjs](../../src/host/data-sources/redis/index.mjs) | 698 | AST / unused | — | f30f63734a0d |
| [src/host/data-sources/redis/knowledge-policy.ts](../../src/host/data-sources/redis/knowledge-policy.ts) | 22 | AST / unused | — | 05f90d155093 |
| [src/host/data-sources/redis/knowledge.ts](../../src/host/data-sources/redis/knowledge.ts) | 3 | AST / unused | — | 99a60c6e8369 |
| [src/host/data-sources/redis/module.ts](../../src/host/data-sources/redis/module.ts) | 16 | AST / unused | — | 6ad2a3eb23bb |
| [src/host/data-sources/redis/read-operation.ts](../../src/host/data-sources/redis/read-operation.ts) | 33 | AST / unused | — | 985ca47a9ef9 |
| [src/host/data-sources/redis/runtime.mjs](../../src/host/data-sources/redis/runtime.mjs) | 5 | AST / unused | — | bd6a7872cbf3 |
| [src/host/data-sources/redis-registry.mjs](../../src/host/data-sources/redis-registry.mjs) | 9 | AST / unused | — | e6f4b33d98d3 |
| [src/host/data-sources/runtime-contract.mjs](../../src/host/data-sources/runtime-contract.mjs) | 18 | AST / unused | — | 8bdedde05890 |
| [src/host/data-sources/sql-ai.ts](../../src/host/data-sources/sql-ai.ts) | 5 | AST / unused | D4 | 806f8c9e9426 |
| [src/host/data-sources/sql-execution.ts](../../src/host/data-sources/sql-execution.ts) | 63 | AST / unused | — | c49eed9f539d |
| [src/host/data-sources/sql-explorer.ts](../../src/host/data-sources/sql-explorer.ts) | 44 | AST / unused | — | aa9038fb3b6a |
| [src/host/data-sources/sql-knowledge.ts](../../src/host/data-sources/sql-knowledge.ts) | 31 | AST / unused | D5 | defb2b5453e4 |
| [src/host/data-sources/sql-policy-common.mjs](../../src/host/data-sources/sql-policy-common.mjs) | 24 | AST / unused | — | ed2c3f5a6ebe |
| [src/host/data-sources/sql-registry.mjs](../../src/host/data-sources/sql-registry.mjs) | 15 | AST / unused | — | 122aeaa09b87 |
| [src/host/data-sources/sql-runtime-actions.mjs](../../src/host/data-sources/sql-runtime-actions.mjs) | 2 | AST / unused | — | 0d3870611293 |
| [src/host/data-sources/sql-write-error.mjs](../../src/host/data-sources/sql-write-error.mjs) | 10 | AST / unused | — | 70eb1c12347b |
| [src/host/data-sources/stored-config.ts](../../src/host/data-sources/stored-config.ts) | 10 | AST / unused | — | 60f71ed6b93b |
| [src/host/data-sources/template-common.ts](../../src/host/data-sources/template-common.ts) | 19 | AST / unused | — | aed5d120b377 |
| [src/host/ddl-plan.mjs](../../src/host/ddl-plan.mjs) | 90 | AST / unused | — | 407517c9f754 |
| [src/host/dialects/registry.mjs](../../src/host/dialects/registry.mjs) | 10 | AST / unused | — | 014da889689e |
| [src/host/dml-plan.mjs](../../src/host/dml-plan.mjs) | 94 | AST / unused | — | 7ff6f2be7b4f |
| [src/host/dsh-home.ts](../../src/host/dsh-home.ts) | 17 | AST / unused | — | e72b4846104b |
| [src/host/execution-document-service.ts](../../src/host/execution-document-service.ts) | 52 | AST / unused | D1 | 100023a2f2dc |
| [src/host/execution-store.ts](../../src/host/execution-store.ts) | 642 | AST / unused | — | 354bc0442c8e |
| [src/host/explorer-provider.ts](../../src/host/explorer-provider.ts) | 13 | AST / unused | — | 5d784701c538 |
| [src/host/explorer-service.ts](../../src/host/explorer-service.ts) | 27 | AST / unused | — | 43e2381c0d85 |
| [src/host/is-direct-run.ts](../../src/host/is-direct-run.ts) | 12 | AST / unused | — | 0a584d657244 |
| [src/host/json-file.ts](../../src/host/json-file.ts) | 13 | AST / unused | — | a0d6e2f2c7eb |
| [src/host/kafka-worker.mjs](../../src/host/kafka-worker.mjs) | 128 | AST / unused | — | 71a61578aaaf |
| [src/host/knowledge-archive-guard.ts](../../src/host/knowledge-archive-guard.ts) | 40 | AST / unused | — | 63be16520f6c |
| [src/host/knowledge-dispatch.ts](../../src/host/knowledge-dispatch.ts) | 44 | AST / unused | D5 | 2e3f508d83d4 |
| [src/host/knowledge-execution-api.ts](../../src/host/knowledge-execution-api.ts) | 42 | AST / unused | — | c570c54b86d8 |
| [src/host/knowledge-metadata.ts](../../src/host/knowledge-metadata.ts) | 10 | AST / unused | — | 36ae22a7f8b0 |
| [src/host/knowledge-policy-registry.ts](../../src/host/knowledge-policy-registry.ts) | 25 | AST / unused | — | 88780f114cc5 |
| [src/host/knowledge-provider.ts](../../src/host/knowledge-provider.ts) | 27 | AST / unused | — | 1126c6207b80 |
| [src/host/knowledge-service.ts](../../src/host/knowledge-service.ts) | 15 | AST / unused | D5 | da20fb47c736 |
| [src/host/knowledge-tidy.ts](../../src/host/knowledge-tidy.ts) | 105 | AST / unused | — | 5966bceb9f78 |
| [src/host/local-ai-operation.ts](../../src/host/local-ai-operation.ts) | 25 | AST / unused | — | 5da8ae91a15f |
| [src/host/local-workbench-http.ts](../../src/host/local-workbench-http.ts) | 35 | AST / unused | — | 6c56e895795b |
| [src/host/maintenance-capability.mjs](../../src/host/maintenance-capability.mjs) | 198 | AST / unused | — | 22e4c5110377 |
| [src/host/maintenance.mjs](../../src/host/maintenance.mjs) | 235 | AST / unused | — | 0fe3c5c7f5a3 |
| [src/host/manual-sql.mjs](../../src/host/manual-sql.mjs) | 36 | AST / unused | — | bbad077ca216 |
| [src/host/nacos-preview-consumption.ts](../../src/host/nacos-preview-consumption.ts) | 18 | AST / unused | — | 6743b31ef622 |
| [src/host/nacos-service.ts](../../src/host/nacos-service.ts) | 94 | AST / unused | — | 4b481f234e63 |
| [src/host/nacos-worker.mjs](../../src/host/nacos-worker.mjs) | 50 | AST / unused | — | 023b989500e5 |
| [src/host/operation-runtime.ts](../../src/host/operation-runtime.ts) | 175 | AST / unused | — | 2992cf89f56b |
| [src/host/oracle-process.ts](../../src/host/oracle-process.ts) | 21 | AST / unused | — | c21bedace395 |
| [src/host/oracle-resource-budget.ts](../../src/host/oracle-resource-budget.ts) | 44 | AST / unused | — | fe90917bc346 |
| [src/host/query-policy.d.ts](../../src/host/query-policy.d.ts) | 19 | AST / unused | — | a8a081aca925 |
| [src/host/query-policy.mjs](../../src/host/query-policy.mjs) | 73 | AST / unused | — | 68a52c219b19 |
| [src/host/query-pool.mjs](../../src/host/query-pool.mjs) | 208 | AST / unused | — | 3348ef9d405c |
| [src/host/query.mjs](../../src/host/query.mjs) | 332 | AST / unused | — | b07d6bb7edb0 |
| [src/host/redis-ai-tools.ts](../../src/host/redis-ai-tools.ts) | 105 | AST / unused | — | 3a7aec96366e |
| [src/host/redis-live-preview.ts](../../src/host/redis-live-preview.ts) | 6 | AST / unused | — | af1f54c04963 |
| [src/host/redis-policy.ts](../../src/host/redis-policy.ts) | 19 | AST / unused | — | 139c29b88f2e |
| [src/host/redis-request.ts](../../src/host/redis-request.ts) | 33 | AST / unused | — | 182c1218c03d |
| [src/host/redis-worker.mjs](../../src/host/redis-worker.mjs) | 134 | AST / unused | — | 65c9962c0551 |
| [src/host/register.ts](../../src/host/register.ts) | 93 | AST / unused | — | a8af63754f27 |
| [src/host/request-timeouts.mjs](../../src/host/request-timeouts.mjs) | 47 | AST / unused | — | 8c0368b7545e |
| [src/host/saved-connections.ts](../../src/host/saved-connections.ts) | 258 | AST / unused | D4 | a38e1166a51e |
| [src/host/session-manager.mjs](../../src/host/session-manager.mjs) | 221 | AST / unused | — | f652d1ebda4e |
| [src/host/shared/connection-permission.mjs](../../src/host/shared/connection-permission.mjs) | 2 | AST / unused | — | 317251f7d58c |
| [src/host/shared/limits.mjs](../../src/host/shared/limits.mjs) | 11 | AST / unused | — | 15d143f774dd |
| [src/host/source-runtime.mjs](../../src/host/source-runtime.mjs) | 166 | AST / unused | — | d404d752ea45 |
| [src/host/sql-browser-request.ts](../../src/host/sql-browser-request.ts) | 50 | AST / unused | — | 78d90e1a993b |
| [src/host/sql-catalog-operation.ts](../../src/host/sql-catalog-operation.ts) | 73 | AST / unused | — | 13cfbc873298 |
| [src/host/sql-operation.ts](../../src/host/sql-operation.ts) | 66 | AST / unused | — | d5f18dbea5ff |
| [src/host/sql-template-lineage.ts](../../src/host/sql-template-lineage.ts) | 57 | AST / unused | — | f8eb3275fc69 |
| [src/host/sql-template-normalizer.ts](../../src/host/sql-template-normalizer.ts) | 135 | AST / unused | — | 215aba11ba42 |
| [src/host/sql-template-similarity.ts](../../src/host/sql-template-similarity.ts) | 138 | AST / unused | — | d3f8f9b61d4c |
| [src/host/sql-template-store.ts](../../src/host/sql-template-store.ts) | 902 | AST / unused | D2 / D5 | 77dbc18e945d |
| [src/host/text-execution.ts](../../src/host/text-execution.ts) | 30 | AST / unused | — | 8d05f8eba8b3 |
| [src/host/text-operation-runner.ts](../../src/host/text-operation-runner.ts) | 125 | AST / unused | — | 39f4405fc741 |
| [src/host/workbench-editors.ts](../../src/host/workbench-editors.ts) | 40 | AST / unused | D4 | f8f1ac4b6dd4 |
| [src/host/worker-exchange.ts](../../src/host/worker-exchange.ts) | 25 | AST / unused | — | 98a1e90605fb |
| [src/host-contract.ts](../../src/host-contract.ts) | 40 | AST / unused | — | 0b604bba5224 |
| [src/index.ts](../../src/index.ts) | 15 | AST / unused | — | 4ddb3a8790c1 |
| [src/launch.ts](../../src/launch.ts) | 118 | AST / unused | — | d81986b429dd |
| [src/password-protector.ts](../../src/password-protector.ts) | 30 | AST / unused | — | e231341aca76 |
| [src/serve.ts](../../src/serve.ts) | 117 | AST / unused | — | f84c7890a2aa |
| [src/shared/cell-format.mjs](../../src/shared/cell-format.mjs) | 56 | AST / unused | — | b4086c4d11da |
| [src/shared/cell-value.ts](../../src/shared/cell-value.ts) | 9 | AST / unused | — | 9aee17b48cfe |
| [src/shared/connection-errors.ts](../../src/shared/connection-errors.ts) | 96 | AST / unused | — | 940f4fac7594 |
| [src/shared/connection-folders.ts](../../src/shared/connection-folders.ts) | 131 | AST / unused | — | 192e2aaf41b3 |
| [src/shared/connection-input.ts](../../src/shared/connection-input.ts) | 71 | AST / unused | — | a26662fe6f05 |
| [src/shared/connection-lifecycle.ts](../../src/shared/connection-lifecycle.ts) | 11 | AST / unused | — | 01cc5873b451 |
| [src/shared/connection-login.ts](../../src/shared/connection-login.ts) | 9 | AST / unused | — | 119d0ebb1d68 |
| [src/shared/connection-permission.mjs](../../src/shared/connection-permission.mjs) | 21 | AST / unused | — | b69210622f0e |
| [src/shared/connection-permission.ts](../../src/shared/connection-permission.ts) | 4 | AST / unused | — | 23baf9d21621 |
| [src/shared/connection-rules.mjs](../../src/shared/connection-rules.mjs) | 13 | AST / unused | — | e8264002d9c5 |
| [src/shared/connection-text.ts](../../src/shared/connection-text.ts) | 75 | AST / unused | — | 973b6983110b |
| [src/shared/data-sources/kafka.ts](../../src/shared/data-sources/kafka.ts) | 7 | AST / unused | — | 8b2bd18aec3d |
| [src/shared/data-sources/mysql.ts](../../src/shared/data-sources/mysql.ts) | 27 | AST / unused | — | f375c3862224 |
| [src/shared/data-sources/nacos-endpoints.mjs](../../src/shared/data-sources/nacos-endpoints.mjs) | 12 | AST / unused | — | 658031215bb3 |
| [src/shared/data-sources/nacos.ts](../../src/shared/data-sources/nacos.ts) | 16 | AST / unused | — | be4f1b482cae |
| [src/shared/data-sources/oceanbase-oracle.ts](../../src/shared/data-sources/oceanbase-oracle.ts) | 21 | AST / unused | — | 33258fecd1a1 |
| [src/shared/data-sources/oracle.ts](../../src/shared/data-sources/oracle.ts) | 45 | AST / unused | — | 5fe6df8db192 |
| [src/shared/data-sources/redis.ts](../../src/shared/data-sources/redis.ts) | 67 | AST / unused | — | c4a9dbacfa3f |
| [src/shared/data-sources/registry.ts](../../src/shared/data-sources/registry.ts) | 54 | AST / unused | — | 91e9ea5b3b39 |
| [src/shared/data-sources/types.ts](../../src/shared/data-sources/types.ts) | 68 | AST / unused | — | de655a092d05 |
| [src/shared/database-actions.ts](../../src/shared/database-actions.ts) | 89 | AST / unused | — | 796be1f04d8a |
| [src/shared/dialect-capabilities.ts](../../src/shared/dialect-capabilities.ts) | 11 | AST / unused | — | 646bc5e37813 |
| [src/shared/execution-document.ts](../../src/shared/execution-document.ts) | 82 | AST / unused | D1 | 9297d624bf77 |
| [src/shared/execution-result.ts](../../src/shared/execution-result.ts) | 14 | AST / unused | — | 3c654ff8c5a2 |
| [src/shared/execution.ts](../../src/shared/execution.ts) | 548 | AST / unused | — | 3564026df790 |
| [src/shared/explorer.ts](../../src/shared/explorer.ts) | 22 | AST / unused | — | 2999b19bbb56 |
| [src/shared/kafka-batch.ts](../../src/shared/kafka-batch.ts) | 99 | AST / unused | — | 5ac243f83fab |
| [src/shared/kafka-command.mjs](../../src/shared/kafka-command.mjs) | 309 | AST / unused | — | 86bfda86ca81 |
| [src/shared/kafka-inspection.ts](../../src/shared/kafka-inspection.ts) | 35 | AST / unused | — | 999adda47390 |
| [src/shared/knowledge.ts](../../src/shared/knowledge.ts) | 66 | AST / unused | — | 8acb0858e12e |
| [src/shared/limits.mjs](../../src/shared/limits.mjs) | 15 | AST / unused | — | 15646d8a8012 |
| [src/shared/limits.ts](../../src/shared/limits.ts) | 11 | AST / unused | — | 997368c884a2 |
| [src/shared/maintenance-capability.mjs](../../src/shared/maintenance-capability.mjs) | 6 | AST / unused | — | b5e29c2e04a7 |
| [src/shared/maintenance-capability.ts](../../src/shared/maintenance-capability.ts) | 31 | AST / unused | — | 3037bcf74178 |
| [src/shared/nacos-config-format.mjs](../../src/shared/nacos-config-format.mjs) | 101 | AST / unused | — | 39eabf634355 |
| [src/shared/nacos-config-types.mjs](../../src/shared/nacos-config-types.mjs) | 21 | AST / unused | — | d90ef0be8cd2 |
| [src/shared/nacos-markup.mjs](../../src/shared/nacos-markup.mjs) | 81 | AST / unused | — | a6a3d34a7fe3 |
| [src/shared/obclient-command.ts](../../src/shared/obclient-command.ts) | 33 | AST / unused | — | 982890f8ae7d |
| [src/shared/oracle-literal.ts](../../src/shared/oracle-literal.ts) | 29 | AST / unused | — | 5543a0ff8881 |
| [src/shared/oracle-temporal.mjs](../../src/shared/oracle-temporal.mjs) | 123 | AST / unused | — | f12392583124 |
| [src/shared/oracle-types.mjs](../../src/shared/oracle-types.mjs) | 68 | AST / unused | — | 9eba18358035 |
| [src/shared/primary-keys.mjs](../../src/shared/primary-keys.mjs) | 44 | AST / unused | — | 50bd9cd3e091 |
| [src/shared/primary-keys.ts](../../src/shared/primary-keys.ts) | 2 | AST / unused | — | 18cc64c67f1f |
| [src/shared/publish-experience.ts](../../src/shared/publish-experience.ts) | 18 | AST / unused | — | 11b08802c87b |
| [src/shared/query-sync.ts](../../src/shared/query-sync.ts) | 89 | AST / unused | — | c8d3822ae4c4 |
| [src/shared/redis-bytes.ts](../../src/shared/redis-bytes.ts) | 118 | AST / unused | — | 260c749b2b0c |
| [src/shared/redis-command.ts](../../src/shared/redis-command.ts) | 71 | AST / unused | — | 8b82a557315f |
| [src/shared/redis-result.ts](../../src/shared/redis-result.ts) | 21 | AST / unused | — | ad1495c71246 |
| [src/shared/redis-scan-match.ts](../../src/shared/redis-scan-match.ts) | 40 | AST / unused | — | 3b246ea2649b |
| [src/shared/sql-batch.ts](../../src/shared/sql-batch.ts) | 154 | AST / unused | — | c1a95f98c6ff |
| [src/shared/sql-experience.ts](../../src/shared/sql-experience.ts) | 53 | AST / unused | D2 | 440bdde1bc36 |
| [src/shared/sql-format.ts](../../src/shared/sql-format.ts) | 93 | AST / unused | — | 07fa9683ba83 |
| [src/shared/sql-lex.ts](../../src/shared/sql-lex.ts) | 126 | AST / unused | — | ebf96fe079c4 |
| [src/shared/sql-receipts.ts](../../src/shared/sql-receipts.ts) | 51 | AST / unused | — | eeedaa1d1875 |
| [src/shared/sql-text.ts](../../src/shared/sql-text.ts) | 51 | AST / unused | — | a2c9e04fb265 |
| [src/shared/structure-outcome.ts](../../src/shared/structure-outcome.ts) | 24 | AST / unused | — | d5e32e60129e |
| [src/shared/workbench.ts](../../src/shared/workbench.ts) | 470 | AST / unused | D1 | 20cf535f7d47 |
| [src/shared/worker-protocol.ts](../../src/shared/worker-protocol.ts) | 37 | AST / unused | — | 1a457e6da918 |
| [preview/fixture.ts](../../preview/fixture.ts) | 52 | AST / unused | — | 77c2c6cc0772 |
| [preview/index.html](../../preview/index.html) | 27 | 文本 / 所属功能域 | — | 8352a527a9da |
| [preview/index.tsx](../../preview/index.tsx) | 5 | AST / unused | — | 8307943ab888 |
| [scripts/architecture-profile.mjs](../../scripts/architecture-profile.mjs) | 91 | AST / unused | — | a4dc909603d7 |
| [scripts/build-ob-jdbc.mjs](../../scripts/build-ob-jdbc.mjs) | 36 | AST / unused | — | 220841d0cfeb |
| [scripts/build-win-exe.ps1](../../scripts/build-win-exe.ps1) | 6 | 文本 / 所属功能域 | — | c4b8e111f6dd |
| [scripts/build.mjs](../../scripts/build.mjs) | 131 | AST / unused | D6 | c4753b1d93ba |
| [scripts/completion-ui-acceptance.mjs](../../scripts/completion-ui-acceptance.mjs) | 192 | AST / unused | — | 802513d61a6e |
| [scripts/connection-flow.mjs](../../scripts/connection-flow.mjs) | 117 | AST / unused | — | 8fb603b773c6 |
| [scripts/connection-isolation-ui-acceptance.mjs](../../scripts/connection-isolation-ui-acceptance.mjs) | 152 | AST / unused | — | 7582875676d2 |
| [scripts/editor-performance-ui-acceptance.mjs](../../scripts/editor-performance-ui-acceptance.mjs) | 136 | AST / unused | — | 19e92fb4e8ac |
| [scripts/execution-boundary-ui-acceptance.mjs](../../scripts/execution-boundary-ui-acceptance.mjs) | 229 | AST / unused | D7 | 5f4ac4328107 |
| [scripts/existing-test-environment.mjs](../../scripts/existing-test-environment.mjs) | 32 | AST / unused | — | f14fdac92373 |
| [scripts/fact-adoption-source-acceptance.mjs](../../scripts/fact-adoption-source-acceptance.mjs) | 45 | AST / unused | — | 0da0f73eea95 |
| [scripts/fact-adoption-ui-acceptance.mjs](../../scripts/fact-adoption-ui-acceptance.mjs) | 166 | AST / unused | D7 | 5f487d7f317f |
| [scripts/gen-database-css.cjs](../../scripts/gen-database-css.cjs) | 15 | AST / unused | — | 9cfa48f89a2d |
| [scripts/grid-copy-ui-acceptance.mjs](../../scripts/grid-copy-ui-acceptance.mjs) | 221 | AST / unused | — | 07e6389bc9b8 |
| [scripts/grid-unknown-ui-acceptance.mjs](../../scripts/grid-unknown-ui-acceptance.mjs) | 91 | AST / unused | — | 84c9ee6cbf6c |
| [scripts/grid-values-ui-acceptance.mjs](../../scripts/grid-values-ui-acceptance.mjs) | 117 | AST / unused | — | b79ae091b152 |
| [scripts/harness-onboarding.mjs](../../scripts/harness-onboarding.mjs) | 26 | AST / unused | — | 330866678c93 |
| [scripts/host-acceptance.mjs](../../scripts/host-acceptance.mjs) | 184 | AST / unused | — | bc89c172e311 |
| [scripts/http-browser-receipt-fault-probe.mjs](../../scripts/http-browser-receipt-fault-probe.mjs) | 99 | AST / unused | — | 0c4194c424fc |
| [scripts/install-desktop.mjs](../../scripts/install-desktop.mjs) | 9 | AST / unused | — | 583f7997591e |
| [scripts/installed-ai.mjs](../../scripts/installed-ai.mjs) | 61 | AST / unused | — | 66e79631c80d |
| [scripts/installed-business.mjs](../../scripts/installed-business.mjs) | 208 | AST / unused | — | db962ab1ca06 |
| [scripts/installed-ddl.mjs](../../scripts/installed-ddl.mjs) | 57 | AST / unused | — | 11084261b0a0 |
| [scripts/installed-kafka.mjs](../../scripts/installed-kafka.mjs) | 98 | AST / unused | — | b0cb346d9740 |
| [scripts/installed-nacos.mjs](../../scripts/installed-nacos.mjs) | 43 | AST / unused | — | 2295208c5a8a |
| [scripts/installed-redis.mjs](../../scripts/installed-redis.mjs) | 129 | AST / unused | — | 53de24913310 |
| [scripts/installed-sql-text.mjs](../../scripts/installed-sql-text.mjs) | 48 | AST / unused | — | 09c162eabbb7 |
| [scripts/kafka-acceptance.mjs](../../scripts/kafka-acceptance.mjs) | 19 | AST / unused | — | ed313121dbf1 |
| [scripts/kafka-builder-broker-acceptance.mjs](../../scripts/kafka-builder-broker-acceptance.mjs) | 56 | AST / unused | — | 3da360f76130 |
| [scripts/kafka-builder-ui-acceptance.mjs](../../scripts/kafka-builder-ui-acceptance.mjs) | 232 | AST / unused | — | 8b49f48b4695 |
| [scripts/kafka-catalog-tree-acceptance.mjs](../../scripts/kafka-catalog-tree-acceptance.mjs) | 180 | AST / unused | — | 8e13c19c1177 |
| [scripts/kafka-client-probe.mjs](../../scripts/kafka-client-probe.mjs) | 55 | AST / unused | — | 75a1bba20bd6 |
| [scripts/kafka-fixture.mjs](../../scripts/kafka-fixture.mjs) | 69 | AST / unused | — | 0b3805d37871 |
| [scripts/kafka-host-probe.mjs](../../scripts/kafka-host-probe.mjs) | 88 | AST / unused | — | 4d8319404e74 |
| [scripts/kafka-inspection-probe.mjs](../../scripts/kafka-inspection-probe.mjs) | 56 | AST / unused | — | a51999d6da0e |
| [scripts/kafka-readonly-existing-acceptance.mjs](../../scripts/kafka-readonly-existing-acceptance.mjs) | 151 | AST / unused | — | 6ad1d0d37b0a |
| [scripts/kafka-readonly-ui-acceptance.mjs](../../scripts/kafka-readonly-ui-acceptance.mjs) | 201 | AST / unused | — | c3e6a4f7c27c |
| [scripts/kafka-tls-probe.mjs](../../scripts/kafka-tls-probe.mjs) | 162 | AST / unused | — | 2e7753554d06 |
| [scripts/knowledge-async-ui-acceptance.mjs](../../scripts/knowledge-async-ui-acceptance.mjs) | 349 | AST / unused | — | b6c9e7263990 |
| [scripts/knowledge-command-owner-ui-acceptance.mjs](../../scripts/knowledge-command-owner-ui-acceptance.mjs) | 93 | AST / unused | — | 098be21fcf98 |
| [scripts/knowledge-concurrency-ui-acceptance.mjs](../../scripts/knowledge-concurrency-ui-acceptance.mjs) | 130 | AST / unused | — | 540e3e18da6b |
| [scripts/knowledge-execution-adjacent-ui-acceptance.mjs](../../scripts/knowledge-execution-adjacent-ui-acceptance.mjs) | 70 | AST / unused | — | 2566ff53b479 |
| [scripts/knowledge-execution-owner-ui-acceptance.mjs](../../scripts/knowledge-execution-owner-ui-acceptance.mjs) | 104 | AST / unused | — | 9923ab9bf13b |
| [scripts/knowledge-execution-ui-acceptance.mjs](../../scripts/knowledge-execution-ui-acceptance.mjs) | 78 | AST / unused | — | 6d19917b50e4 |
| [scripts/knowledge-root-causes-acceptance.mjs](../../scripts/knowledge-root-causes-acceptance.mjs) | 14 | AST / unused | — | ae16300bf64e |
| [scripts/knowledge-terminal-retention-ui-acceptance.mjs](../../scripts/knowledge-terminal-retention-ui-acceptance.mjs) | 169 | AST / unused | — | c0db910c6a1b |
| [scripts/lib/browser.mjs](../../scripts/lib/browser.mjs) | 13 | AST / unused | — | 40961ed061a8 |
| [scripts/lib/fixture-server.mjs](../../scripts/lib/fixture-server.mjs) | 19 | AST / unused | — | 12dd888318c9 |
| [scripts/lib/free-port.mjs](../../scripts/lib/free-port.mjs) | 9 | AST / unused | — | 736e9d6f9273 |
| [scripts/lib/installed-api.mjs](../../scripts/lib/installed-api.mjs) | 8 | AST / unused | — | 3518ca9ddc26 |
| [scripts/lib/knowledge-ui-fixture.mjs](../../scripts/lib/knowledge-ui-fixture.mjs) | 267 | AST / unused | — | 7139d3ac3166 |
| [scripts/lib/start-and-wait.ts](../../scripts/lib/start-and-wait.ts) | 14 | AST / unused | — | 2623652fba28 |
| [scripts/lifecycle-acceptance.mjs](../../scripts/lifecycle-acceptance.mjs) | 71 | AST / unused | — | eab025b816c4 |
| [scripts/maintenance-ui-acceptance.mjs](../../scripts/maintenance-ui-acceptance.mjs) | 94 | AST / unused | — | bd10a35a2657 |
| [scripts/mysql-acceptance.mjs](../../scripts/mysql-acceptance.mjs) | 104 | AST / unused | — | 7901340bbe70 |
| [scripts/nacos-live-acceptance.mjs](../../scripts/nacos-live-acceptance.mjs) | 69 | AST / unused | — | c97154165634 |
| [scripts/nacos-ui-acceptance.mjs](../../scripts/nacos-ui-acceptance.mjs) | 120 | AST / unused | — | 20fe2a5e7c61 |
| [scripts/oceanbase-acceptance.mjs](../../scripts/oceanbase-acceptance.mjs) | 69 | AST / unused | — | 72624268b9c1 |
| [scripts/oceanbase-package-acceptance.mjs](../../scripts/oceanbase-package-acceptance.mjs) | 70 | AST / unused | — | 3126432b7c64 |
| [scripts/oceanbase-ui-acceptance.mjs](../../scripts/oceanbase-ui-acceptance.mjs) | 97 | AST / unused | — | 72376108ac83 |
| [scripts/oracle-acceptance.mjs](../../scripts/oracle-acceptance.mjs) | 99 | AST / unused | — | 69c4f4e06607 |
| [scripts/oracle-types-ui-acceptance.mjs](../../scripts/oracle-types-ui-acceptance.mjs) | 55 | AST / unused | — | 20b8130f3999 |
| [scripts/oracle19-types-acceptance.mjs](../../scripts/oracle19-types-acceptance.mjs) | 56 | AST / unused | — | 3172f1e3c95b |
| [scripts/pack-standalone-runtime.mjs](../../scripts/pack-standalone-runtime.mjs) | 139 | AST / unused | — | b99e7e413524 |
| [scripts/package-closure.mjs](../../scripts/package-closure.mjs) | 45 | AST / unused | D6 | 360dc14898f7 |
| [scripts/plugin-ui-acceptance.mjs](../../scripts/plugin-ui-acceptance.mjs) | 197 | AST / unused | — | 7a29a277b0fd |
| [scripts/preview.mjs](../../scripts/preview.mjs) | 30 | AST / unused | — | be7908a834f1 |
| [scripts/probe.mjs](../../scripts/probe.mjs) | 40 | AST / unused | — | b8f5fa831337 |
| [scripts/public-components-ui-acceptance.mjs](../../scripts/public-components-ui-acceptance.mjs) | 85 | AST / unused | — | 929ca836e98d |
| [scripts/public-ui-comparison.mjs](../../scripts/public-ui-comparison.mjs) | 50 | AST / unused | — | 6b704ac4d342 |
| [scripts/query-layout-acceptance.mjs](../../scripts/query-layout-acceptance.mjs) | 168 | AST / unused | — | 64175b3749f8 |
| [scripts/readme-screenshots.mjs](../../scripts/readme-screenshots.mjs) | 155 | AST / unused | — | 95e3b904ae76 |
| [scripts/redis-acceptance.mjs](../../scripts/redis-acceptance.mjs) | 272 | AST / unused | — | d5d3066640bf |
| [scripts/redis-fixture-acceptance.mjs](../../scripts/redis-fixture-acceptance.mjs) | 76 | AST / unused | — | 72418c5baf3b |
| [scripts/redis-key-visibility-ui-acceptance.mjs](../../scripts/redis-key-visibility-ui-acceptance.mjs) | 21 | AST / unused | — | 34c6fe0378f0 |
| [scripts/redis-read-ui-acceptance.mjs](../../scripts/redis-read-ui-acceptance.mjs) | 136 | AST / unused | — | b97a8f598384 |
| [scripts/root-repair-sql-probe.mjs](../../scripts/root-repair-sql-probe.mjs) | 82 | AST / unused | — | f5b51d78e955 |
| [scripts/source-fixture-registrations.mjs](../../scripts/source-fixture-registrations.mjs) | 36 | AST / unused | — | 21396e44664f |
| [scripts/source-module-ui-acceptance.mjs](../../scripts/source-module-ui-acceptance.mjs) | 138 | AST / unused | — | 071064bc8bfc |
| [scripts/sql-receipt-fault-probe.mjs](../../scripts/sql-receipt-fault-probe.mjs) | 87 | AST / unused | — | 4dd0ee907a54 |
| [scripts/sql-workspace-ui-acceptance.mjs](../../scripts/sql-workspace-ui-acceptance.mjs) | 522 | AST / unused | — | a6846b0d1ce4 |
| [scripts/standalone-package-acceptance.mjs](../../scripts/standalone-package-acceptance.mjs) | 93 | AST / unused | — | 0455b5c4666f |
| [scripts/standalone-runtime-acceptance.mjs](../../scripts/standalone-runtime-acceptance.mjs) | 110 | AST / unused | — | 2f6e652a6c56 |
| [scripts/storage-fault-acceptance.mjs](../../scripts/storage-fault-acceptance.mjs) | 67 | AST / unused | — | 07092c5850c4 |
| [scripts/storage-fault-child.mjs](../../scripts/storage-fault-child.mjs) | 10 | AST / unused | — | eb9e9864ddee |
| [scripts/tab-results-ui-acceptance.mjs](../../scripts/tab-results-ui-acceptance.mjs) | 152 | AST / unused | — | e9fc6f6b8ef4 |
| [scripts/unified-workspace-ui-acceptance.mjs](../../scripts/unified-workspace-ui-acceptance.mjs) | 113 | AST / unused | — | c86553df1c27 |
| [scripts/workbench-theme-ui-acceptance.mjs](../../scripts/workbench-theme-ui-acceptance.mjs) | 169 | AST / unused | — | c866979bed3c |
| [scripts/workbench-visual-comparison.mjs](../../scripts/workbench-visual-comparison.mjs) | 34 | AST / unused | — | aa2286ed225e |
| [scripts/workspace-isolation-ui-acceptance.mjs](../../scripts/workspace-isolation-ui-acceptance.mjs) | 108 | AST / unused | — | d38fcedab22f |
| [scripts/workspace-race-ui-acceptance.mjs](../../scripts/workspace-race-ui-acceptance.mjs) | 218 | AST / unused | — | 9b74c8837fed |
| [test/ai-executions-ui.test.mjs](../../test/ai-executions-ui.test.mjs) | 130 | AST / unused / 已运行 | — | 17284e85946d |
| [test/ai-query-sync.test.mjs](../../test/ai-query-sync.test.mjs) | 56 | AST / unused / 已运行 | — | 97c5de113b44 |
| [test/ai-redaction.test.mjs](../../test/ai-redaction.test.mjs) | 76 | AST / unused / 已运行 | — | 21bfb4d19da9 |
| [test/architecture-consistency.test.mjs](../../test/architecture-consistency.test.mjs) | 211 | AST / unused / 已运行 | — | 3600ff3214aa |
| [test/bounded-parser.test.mjs](../../test/bounded-parser.test.mjs) | 30 | AST / unused / 已运行 | — | baffcf64dc42 |
| [test/browse.test.mjs](../../test/browse.test.mjs) | 18 | AST / unused / 已运行 | — | 06842725d2d1 |
| [test/catalog-owners.test.mjs](../../test/catalog-owners.test.mjs) | 23 | AST / unused / 已运行 | — | b7664e0eb444 |
| [test/catalog-tables.test.mjs](../../test/catalog-tables.test.mjs) | 51 | AST / unused / 已运行 | — | 1bcf48d51310 |
| [test/cell-value.test.mjs](../../test/cell-value.test.mjs) | 41 | AST / unused / 已运行 | — | b7619f716b1e |
| [test/client-dependency-boundary.test.mjs](../../test/client-dependency-boundary.test.mjs) | 12 | AST / unused / 已运行 | — | 0308d51ea040 |
| [test/completion-interaction.test.mjs](../../test/completion-interaction.test.mjs) | 60 | AST / unused / 已运行 | — | daf423b8e1d6 |
| [test/connect-error.test.mjs](../../test/connect-error.test.mjs) | 80 | AST / unused / 已运行 | — | 8f0d96ee45ef |
| [test/connection-complete-repair.test.mjs](../../test/connection-complete-repair.test.mjs) | 200 | AST / unused / 已运行 | — | 01307da081e4 |
| [test/connection-folders.test.mjs](../../test/connection-folders.test.mjs) | 118 | AST / unused / 已运行 | — | 6f3be3aad729 |
| [test/connection-isolation.test.mjs](../../test/connection-isolation.test.mjs) | 332 | AST / unused / 已运行 | — | 8444cd82dabc |
| [test/connection-outline.test.mjs](../../test/connection-outline.test.mjs) | 151 | AST / unused / 已运行 | — | 55daffc85662 |
| [test/connection-permission.test.mjs](../../test/connection-permission.test.mjs) | 29 | AST / unused / 已运行 | — | 447415030485 |
| [test/connection-resource-isolation.test.mjs](../../test/connection-resource-isolation.test.mjs) | 56 | AST / unused / 已运行 | — | f2804a5631f9 |
| [test/connection-rules.test.mjs](../../test/connection-rules.test.mjs) | 25 | AST / unused / 已运行 | — | 34da4a0150c0 |
| [test/connection-scheduler.test.mjs](../../test/connection-scheduler.test.mjs) | 69 | AST / unused / 已运行 | — | f28a811a0cb9 |
| [test/connection-start-receipt.test.mjs](../../test/connection-start-receipt.test.mjs) | 29 | AST / unused / 已运行 | — | 03c98e26a5da |
| [test/connection-text.test.mjs](../../test/connection-text.test.mjs) | 52 | AST / unused / 已运行 | — | 6d5fdad4758e |
| [test/connection-tree.test.mjs](../../test/connection-tree.test.mjs) | 86 | AST / unused / 已运行 | — | fe68ffece1f8 |
| [test/connection-worker-contract.test.mjs](../../test/connection-worker-contract.test.mjs) | 114 | AST / unused / 已运行 | — | 6a4ab2671869 |
| [test/connection-worker-credentials.test.mjs](../../test/connection-worker-credentials.test.mjs) | 21 | AST / unused / 已运行 | — | 446ec760c73c |
| [test/connection.test.mjs](../../test/connection.test.mjs) | 36 | AST / unused / 已运行 | — | 15d8760acaa2 |
| [test/conversation-workbench-store.test.mjs](../../test/conversation-workbench-store.test.mjs) | 74 | AST / unused / 已运行 | — | 893031c2c4b1 |
| [test/current-resolver.test.mjs](../../test/current-resolver.test.mjs) | 23 | AST / unused / 已运行 | — | 7c562ee2db9b |
| [test/data-source-registry.test.mjs](../../test/data-source-registry.test.mjs) | 122 | AST / unused / 已运行 | — | 8d347c40b2ab |
| [test/database-ai.test.mjs](../../test/database-ai.test.mjs) | 636 | AST / unused / 已运行 | — | b04c3fc7d530 |
| [test/database-host.test.mjs](../../test/database-host.test.mjs) | 195 | AST / unused / 已运行 | — | 06e15bd8859b |
| [test/database-lifecycle.test.mjs](../../test/database-lifecycle.test.mjs) | 415 | AST / unused / 已运行 | — | 79a8d7f5ad64 |
| [test/database-saved-connections.test.mjs](../../test/database-saved-connections.test.mjs) | 378 | AST / unused / 已运行 | — | 2565b317a7ba |
| [test/database-workbench.test.mjs](../../test/database-workbench.test.mjs) | 211 | AST / unused / 已运行 | — | ea8a72013b1b |
| [test/db-table.test.mjs](../../test/db-table.test.mjs) | 72 | AST / unused / 已运行 | — | 5f2abd411528 |
| [test/ddl-execution.test.mjs](../../test/ddl-execution.test.mjs) | 41 | AST / unused / 已运行 | — | a3a31e934f60 |
| [test/ddl-plan.test.mjs](../../test/ddl-plan.test.mjs) | 16 | AST / unused / 已运行 | — | 896bde150a81 |
| [test/default-schema.test.mjs](../../test/default-schema.test.mjs) | 80 | AST / unused / 已运行 | — | d1dc854a1657 |
| [test/dialect-registry.test.mjs](../../test/dialect-registry.test.mjs) | 20 | AST / unused / 已运行 | — | f7eb6e46f02b |
| [test/dialog-backdrop.test.mjs](../../test/dialog-backdrop.test.mjs) | 13 | AST / unused / 已运行 | — | 1d731edc983d |
| [test/dml-plan.test.mjs](../../test/dml-plan.test.mjs) | 198 | AST / unused / 已运行 | — | 090c0caaeee2 |
| [test/document-result-boundary.test.mjs](../../test/document-result-boundary.test.mjs) | 40 | AST / unused / 已运行 | — | 5735b9c3b15b |
| [test/execute-dml.test.mjs](../../test/execute-dml.test.mjs) | 35 | AST / unused / 已运行 | — | 09ceae798e5e |
| [test/execution-document.test.mjs](../../test/execution-document.test.mjs) | 43 | AST / unused / 已运行 | — | ba3604209c34 |
| [test/execution-state-matrix.test.mjs](../../test/execution-state-matrix.test.mjs) | 144 | AST / unused / 已运行 | — | 126235d0e890 |
| [test/execution-store.test.mjs](../../test/execution-store.test.mjs) | 231 | AST / unused / 已运行 | — | e09bd79b7d52 |
| [test/explorer-service.test.mjs](../../test/explorer-service.test.mjs) | 57 | AST / unused / 已运行 | — | 3d0f486a3788 |
| [test/fact-adoption.test.mjs](../../test/fact-adoption.test.mjs) | 89 | AST / unused / 已运行 | — | 0519e5c8360c |
| [test/fixtures/connection-driver-runner.mjs](../../test/fixtures/connection-driver-runner.mjs) | 5 | AST / unused | — | 9e4cff701731 |
| [test/fixtures/connection-jdbc-native.mjs](../../test/fixtures/connection-jdbc-native.mjs) | 18 | AST / unused | — | 4c9d02878dce |
| [test/fixtures/connection-native-loader.mjs](../../test/fixtures/connection-native-loader.mjs) | 10 | AST / unused | — | c9ee114df776 |
| [test/fixtures/connection-native.mjs](../../test/fixtures/connection-native.mjs) | 51 | AST / unused | — | 1f69ac15bda8 |
| [test/fixtures/database-worker.mjs](../../test/fixtures/database-worker.mjs) | 158 | AST / unused | — | 0d27a5c28e48 |
| [test/fixtures/kafka-builder-ui.tsx](../../test/fixtures/kafka-builder-ui.tsx) | 69 | AST / unused | — | d216bfec46bb |
| [test/fixtures/kafka-queue-worker.mjs](../../test/fixtures/kafka-queue-worker.mjs) | 17 | AST / unused | — | 3d47028773a5 |
| [test/fixtures/kafka-readonly-ui.tsx](../../test/fixtures/kafka-readonly-ui.tsx) | 70 | AST / unused | — | e7f7a79b419f |
| [test/fixtures/oracle-process.mjs](../../test/fixtures/oracle-process.mjs) | 3 | AST / unused | — | f32dc7641dae |
| [test/fixtures/redis-queue-worker.mjs](../../test/fixtures/redis-queue-worker.mjs) | 37 | AST / unused | — | cac1a5c6bf69 |
| [test/fixtures/session-reconnect-fail-worker.mjs](../../test/fixtures/session-reconnect-fail-worker.mjs) | 24 | AST / unused | — | a513f48f293a |
| [test/fixtures/session-revive-worker.mjs](../../test/fixtures/session-revive-worker.mjs) | 50 | AST / unused | — | 97a5d12b852a |
| [test/fixtures/session-runtime-worker.mjs](../../test/fixtures/session-runtime-worker.mjs) | 72 | AST / unused | — | 1c69e01f4587 |
| [test/fixtures/source-module-client.tsx](../../test/fixtures/source-module-client.tsx) | 16 | AST / unused | — | 0b5835b370a6 |
| [test/fixtures/source-module-host.ts](../../test/fixtures/source-module-host.ts) | 39 | AST / unused | — | 859a7a28bad4 |
| [test/fixtures/source-module-worker.mjs](../../test/fixtures/source-module-worker.mjs) | 8 | AST / unused | — | 0aabb2e969a4 |
| [test/fixtures/sql-catalog-worker.mjs](../../test/fixtures/sql-catalog-worker.mjs) | 23 | AST / unused | — | 556077b48951 |
| [test/fixtures/sql-operation-worker.mjs](../../test/fixtures/sql-operation-worker.mjs) | 50 | AST / unused | — | ac04c6d791db |
| [test/grid-copy.test.mjs](../../test/grid-copy.test.mjs) | 114 | AST / unused / 已运行 | — | e91a2517c3c1 |
| [test/grid-draft.test.mjs](../../test/grid-draft.test.mjs) | 26 | AST / unused / 已运行 | — | 0d307e96b8f5 |
| [test/grid-search.test.mjs](../../test/grid-search.test.mjs) | 69 | AST / unused / 已运行 | — | 0de11e89669a |
| [test/helpers/memory-password-protector.ts](../../test/helpers/memory-password-protector.ts) | 9 | AST / unused | — | 3a01cae19dfa |
| [test/helpers/ob-jdbc-fixture.mjs](../../test/helpers/ob-jdbc-fixture.mjs) | 17 | AST / unused | — | 181af7abf40a |
| [test/helpers/oracle-type-matrix.mjs](../../test/helpers/oracle-type-matrix.mjs) | 9 | AST / unused | — | 8658b555652a |
| [test/helpers/runtime-providers.mjs](../../test/helpers/runtime-providers.mjs) | 6 | AST / unused | — | c241a53f7271 |
| [test/helpers/shared-query.mjs](../../test/helpers/shared-query.mjs) | 3 | AST / unused | — | d77a008f3260 |
| [test/helpers/wait-for.mjs](../../test/helpers/wait-for.mjs) | 9 | AST / unused | — | 1da256adb48b |
| [test/helpers.mjs](../../test/helpers.mjs) | 48 | AST / unused | — | 5da79b6b0026 |
| [test/host-boundary-repair.test.mjs](../../test/host-boundary-repair.test.mjs) | 198 | AST / unused / 已运行 | — | 812073df55fd |
| [test/host-contract.test.mjs](../../test/host-contract.test.mjs) | 24 | AST / unused / 已运行 | — | 721bfed95cde |
| [test/host-theme.test.mjs](../../test/host-theme.test.mjs) | 42 | AST / unused / 已运行 | — | 926e59184bcf |
| [test/kafka-ai.test.mjs](../../test/kafka-ai.test.mjs) | 150 | AST / unused / 已运行 | — | a4312a482212 |
| [test/kafka-builder.test.mjs](../../test/kafka-builder.test.mjs) | 147 | AST / unused / 已运行 | — | d56cbc07733a |
| [test/kafka-command.test.mjs](../../test/kafka-command.test.mjs) | 69 | AST / unused / 已运行 | — | c2e28b9b82b2 |
| [test/kafka-completion.test.mjs](../../test/kafka-completion.test.mjs) | 58 | AST / unused / 已运行 | — | 24a91007456a |
| [test/kafka-describe.test.mjs](../../test/kafka-describe.test.mjs) | 38 | AST / unused / 已运行 | — | a6cd56f9f0b2 |
| [test/kafka-explorer.test.mjs](../../test/kafka-explorer.test.mjs) | 39 | AST / unused / 已运行 | — | ab46f2dd5a81 |
| [test/kafka-group-summary.test.mjs](../../test/kafka-group-summary.test.mjs) | 10 | AST / unused / 已运行 | — | 3cbbf677e65d |
| [test/kafka-group.test.mjs](../../test/kafka-group.test.mjs) | 90 | AST / unused / 已运行 | — | 99dac50b8e5a |
| [test/kafka-inspection.test.mjs](../../test/kafka-inspection.test.mjs) | 197 | AST / unused / 已运行 | — | 2f5668b27ac0 |
| [test/kafka-lifecycle.test.mjs](../../test/kafka-lifecycle.test.mjs) | 118 | AST / unused / 已运行 | — | b007b00a822c |
| [test/kafka-partial-interruption.test.mjs](../../test/kafka-partial-interruption.test.mjs) | 65 | AST / unused / 已运行 | — | 07da84dca9e5 |
| [test/kafka-produce.test.mjs](../../test/kafka-produce.test.mjs) | 44 | AST / unused / 已运行 | — | cf84cccae0df |
| [test/kafka-repair.test.mjs](../../test/kafka-repair.test.mjs) | 91 | AST / unused / 已运行 | — | cf4eaa0af5be |
| [test/kafka-result.test.mjs](../../test/kafka-result.test.mjs) | 33 | AST / unused / 已运行 | — | 09693bcfad25 |
| [test/kafka-worker.test.mjs](../../test/kafka-worker.test.mjs) | 141 | AST / unused / 已运行 | — | cb8fa5ca77a5 |
| [test/knowledge-archive-guard.test.mjs](../../test/knowledge-archive-guard.test.mjs) | 53 | AST / unused / 已运行 | — | 83f425d477bf |
| [test/knowledge-archive-lineage.test.mjs](../../test/knowledge-archive-lineage.test.mjs) | 85 | AST / unused / 已运行 | — | ec5895e548b6 |
| [test/knowledge-concurrency.test.mjs](../../test/knowledge-concurrency.test.mjs) | 58 | AST / unused / 已运行 | — | f651ef5a4c2f |
| [test/knowledge-draft-session.test.mjs](../../test/knowledge-draft-session.test.mjs) | 64 | AST / unused / 已运行 | — | 050e56bc3746 |
| [test/knowledge-execution-owner.test.mjs](../../test/knowledge-execution-owner.test.mjs) | 60 | AST / unused / 已运行 | — | eec38a5fe037 |
| [test/knowledge-lineage.test.mjs](../../test/knowledge-lineage.test.mjs) | 184 | AST / unused / 已运行 | — | 2190b30b814e |
| [test/knowledge-service.test.mjs](../../test/knowledge-service.test.mjs) | 38 | AST / unused / 已运行 | — | 99cc074aaa65 |
| [test/knowledge-sql-transport.test.mjs](../../test/knowledge-sql-transport.test.mjs) | 130 | AST / unused / 已运行 | — | e7bc5d24209b |
| [test/knowledge-store.test.mjs](../../test/knowledge-store.test.mjs) | 46 | AST / unused / 已运行 | — | cc98c3ac5928 |
| [test/knowledge-tidy.test.mjs](../../test/knowledge-tidy.test.mjs) | 223 | AST / unused / 已运行 | — | ade2e1a197d1 |
| [test/latest-save.test.mjs](../../test/latest-save.test.mjs) | 64 | AST / unused / 已运行 | — | 61a9716f97b2 |
| [test/local-ai-operation.test.mjs](../../test/local-ai-operation.test.mjs) | 224 | AST / unused / 已运行 | — | 2417106b42b8 |
| [test/maintenance-capability.test.mjs](../../test/maintenance-capability.test.mjs) | 121 | AST / unused / 已运行 | — | ddbd6a903477 |
| [test/maintenance-transaction.test.mjs](../../test/maintenance-transaction.test.mjs) | 93 | AST / unused / 已运行 | — | e368e621cdc6 |
| [test/maintenance-ui.test.mjs](../../test/maintenance-ui.test.mjs) | 27 | AST / unused / 已运行 | — | 1e0c69bdc3d8 |
| [test/manual-sql.test.mjs](../../test/manual-sql.test.mjs) | 138 | AST / unused / 已运行 | — | d7c0aef4e2bd |
| [test/nacos-ai.test.mjs](../../test/nacos-ai.test.mjs) | 84 | AST / unused / 已运行 | — | 72981d4ccda1 |
| [test/nacos-config-format.test.mjs](../../test/nacos-config-format.test.mjs) | 85 | AST / unused / 已运行 | — | 46647f9e1d1f |
| [test/nacos-markup-protection.test.mjs](../../test/nacos-markup-protection.test.mjs) | 90 | AST / unused / 已运行 | — | 299efaeac112 |
| [test/nacos-service.test.mjs](../../test/nacos-service.test.mjs) | 195 | AST / unused / 已运行 | — | f2164b281175 |
| [test/nacos.test.mjs](../../test/nacos.test.mjs) | 170 | AST / unused / 已运行 | — | dd8f393b5e43 |
| [test/oceanbase-adaptation.test.mjs](../../test/oceanbase-adaptation.test.mjs) | 31 | AST / unused / 已运行 | — | df3892e6bc71 |
| [test/oceanbase-bridge.test.mjs](../../test/oceanbase-bridge.test.mjs) | 137 | AST / unused / 已运行 | — | fbd816a1aabe |
| [test/oceanbase-repair.test.mjs](../../test/oceanbase-repair.test.mjs) | 25 | AST / unused / 已运行 | — | 8cc1ce15e79b |
| [test/oceanbase-workflow.test.mjs](../../test/oceanbase-workflow.test.mjs) | 122 | AST / unused / 已运行 | — | 1a4d1454d3fe |
| [test/operation-runtime.test.mjs](../../test/operation-runtime.test.mjs) | 219 | AST / unused / 已运行 | — | 5ccc296f4cb7 |
| [test/oracle-catalog-columns.test.mjs](../../test/oracle-catalog-columns.test.mjs) | 93 | AST / unused / 已运行 | — | 1e6187f7c84f |
| [test/oracle-connection-isolation.test.mjs](../../test/oracle-connection-isolation.test.mjs) | 76 | AST / unused / 已运行 | — | a2603eb2c7f3 |
| [test/oracle-parser.test.mjs](../../test/oracle-parser.test.mjs) | 46 | AST / unused / 已运行 | — | c6fa6b4a2fac |
| [test/oracle-temporal.test.mjs](../../test/oracle-temporal.test.mjs) | 82 | AST / unused / 已运行 | — | 569d1e445f20 |
| [test/oracle-types.test.mjs](../../test/oracle-types.test.mjs) | 236 | AST / unused / 已运行 | — | c5e5665e57e2 |
| [test/overlay-menu.test.mjs](../../test/overlay-menu.test.mjs) | 27 | AST / unused / 已运行 | — | c89f55a211e6 |
| [test/package-runtime-closure.test.mjs](../../test/package-runtime-closure.test.mjs) | 72 | AST / unused / 已运行 | — | f275648aafc9 |
| [test/parser-probe.test.mjs](../../test/parser-probe.test.mjs) | 31 | AST / unused / 已运行 | — | f121ed0357d6 |
| [test/query-detail-layout.test.mjs](../../test/query-detail-layout.test.mjs) | 56 | AST / unused / 已运行 | — | bc04001d5c6f |
| [test/query-path-cleanup.test.mjs](../../test/query-path-cleanup.test.mjs) | 37 | AST / unused / 已运行 | — | 22321fc0edb9 |
| [test/query-policy.test.mjs](../../test/query-policy.test.mjs) | 181 | AST / unused / 已运行 | — | 66a6141302aa |
| [test/query-pool.test.mjs](../../test/query-pool.test.mjs) | 217 | AST / unused / 已运行 | — | 3bc8a0b3296c |
| [test/query-retry.test.mjs](../../test/query-retry.test.mjs) | 38 | AST / unused / 已运行 | — | 6d0ce79f2693 |
| [test/query-view-readonly.test.mjs](../../test/query-view-readonly.test.mjs) | 42 | AST / unused / 已运行 | — | 587b94ba36a7 |
| [test/receipt-root-causes.test.mjs](../../test/receipt-root-causes.test.mjs) | 145 | AST / unused / 已运行 | — | 50393da07eda |
| [test/redis-bytes.test.mjs](../../test/redis-bytes.test.mjs) | 59 | AST / unused / 已运行 | — | e1e637bfc809 |
| [test/redis-clients.test.mjs](../../test/redis-clients.test.mjs) | 194 | AST / unused / 已运行 | — | 90b70b5b1995 |
| [test/redis-completion.test.mjs](../../test/redis-completion.test.mjs) | 105 | AST / unused / 已运行 | — | bc2c689e42f5 |
| [test/redis-key-cache.test.mjs](../../test/redis-key-cache.test.mjs) | 20 | AST / unused / 已运行 | — | a18ef1fc9c40 |
| [test/redis-key-tree.test.mjs](../../test/redis-key-tree.test.mjs) | 15 | AST / unused / 已运行 | — | d7949eded8a6 |
| [test/redis-key-view.test.mjs](../../test/redis-key-view.test.mjs) | 62 | AST / unused / 已运行 | — | bb607c3df160 |
| [test/redis-target.test.mjs](../../test/redis-target.test.mjs) | 323 | AST / unused / 已运行 | — | 8c708aa5aa54 |
| [test/redis.test.mjs](../../test/redis.test.mjs) | 457 | AST / unused / 已运行 | — | ef5e2951a78a |
| [test/refresh-coordinator.test.mjs](../../test/refresh-coordinator.test.mjs) | 117 | AST / unused / 已运行 | — | 96efd930b84e |
| [test/request-scope.test.mjs](../../test/request-scope.test.mjs) | 20 | AST / unused / 已运行 | — | e1a865d9be3d |
| [test/request-timeouts.test.mjs](../../test/request-timeouts.test.mjs) | 52 | AST / unused / 已运行 | — | 917872299008 |
| [test/root-repair.test.mjs](../../test/root-repair.test.mjs) | 243 | AST / unused / 已运行 | — | 7fa839574828 |
| [test/save-experience.test.mjs](../../test/save-experience.test.mjs) | 36 | AST / unused / 已运行 | — | 78934cf9cbc1 |
| [test/schema-cache.test.mjs](../../test/schema-cache.test.mjs) | 352 | AST / unused / 已运行 | — | eed3ca91edc1 |
| [test/session-manager.test.mjs](../../test/session-manager.test.mjs) | 202 | AST / unused / 已运行 | — | 35da200d43f0 |
| [test/shared-query-document-source.test.mjs](../../test/shared-query-document-source.test.mjs) | 183 | AST / unused / 已运行 | — | 6af4324613dc |
| [test/source-connection-config.test.mjs](../../test/source-connection-config.test.mjs) | 28 | AST / unused / 已运行 | — | a00b998c3b2f |
| [test/source-module-contract.test.mjs](../../test/source-module-contract.test.mjs) | 71 | AST / unused / 已运行 | — | 15d9d8cba28d |
| [test/source-registry-consistency.test.mjs](../../test/source-registry-consistency.test.mjs) | 74 | AST / unused / 已运行 | — | e89c45852be3 |
| [test/source-request-bridge.test.mjs](../../test/source-request-bridge.test.mjs) | 24 | AST / unused / 已运行 | — | 81cec84f2d79 |
| [test/source-runtime.test.mjs](../../test/source-runtime.test.mjs) | 129 | AST / unused / 已运行 | — | 37c748fafca2 |
| [test/sql-batch.test.mjs](../../test/sql-batch.test.mjs) | 158 | AST / unused / 已运行 | — | 9512895e4d78 |
| [test/sql-browser-request.test.mjs](../../test/sql-browser-request.test.mjs) | 40 | AST / unused / 已运行 | — | 315bc82ed7b6 |
| [test/sql-catalog-lifecycle.test.mjs](../../test/sql-catalog-lifecycle.test.mjs) | 173 | AST / unused / 已运行 | — | 51794959ba5b |
| [test/sql-completion-source.test.mjs](../../test/sql-completion-source.test.mjs) | 260 | AST / unused / 已运行 | — | baf2f140837f |
| [test/sql-completion.test.mjs](../../test/sql-completion.test.mjs) | 669 | AST / unused / 已运行 | — | 66dbe6ec0eb0 |
| [test/sql-execution.test.mjs](../../test/sql-execution.test.mjs) | 65 | AST / unused / 已运行 | — | f832a400f879 |
| [test/sql-experience.test.mjs](../../test/sql-experience.test.mjs) | 18 | AST / unused / 已运行 | — | fbbeac71eca0 |
| [test/sql-explain-text.test.mjs](../../test/sql-explain-text.test.mjs) | 17 | AST / unused / 已运行 | — | e77083eae92a |
| [test/sql-format-host.test.mjs](../../test/sql-format-host.test.mjs) | 64 | AST / unused / 已运行 | — | 3b8804529b04 |
| [test/sql-format.test.mjs](../../test/sql-format.test.mjs) | 142 | AST / unused / 已运行 | — | 3102841a5e7f |
| [test/sql-grid-boundary-repair.test.mjs](../../test/sql-grid-boundary-repair.test.mjs) | 69 | AST / unused / 已运行 | — | 5824ea53e11f |
| [test/sql-operation-lifecycle.test.mjs](../../test/sql-operation-lifecycle.test.mjs) | 295 | AST / unused / 已运行 | — | b05573737578 |
| [test/sql-pane-layout.test.mjs](../../test/sql-pane-layout.test.mjs) | 22 | AST / unused / 已运行 | — | bbdc8516f8a9 |
| [test/sql-receipts.test.mjs](../../test/sql-receipts.test.mjs) | 88 | AST / unused / 已运行 | — | bcaf379b4e70 |
| [test/sql-result-sets.test.mjs](../../test/sql-result-sets.test.mjs) | 22 | AST / unused / 已运行 | — | c8fa996ac0a8 |
| [test/sql-statement-split.test.mjs](../../test/sql-statement-split.test.mjs) | 50 | AST / unused / 已运行 | — | 255ff57e00ed |
| [test/sql-templates.test.mjs](../../test/sql-templates.test.mjs) | 309 | AST / unused / 已运行 | — | fb8b45ed059b |
| [test/sql-text-execution.test.mjs](../../test/sql-text-execution.test.mjs) | 168 | AST / unused / 已运行 | — | 5711a047ae9e |
| [test/standalone.test.mjs](../../test/standalone.test.mjs) | 179 | AST / unused / 已运行 | — | d95b3329ff61 |
| [test/structure-gates.test.mjs](../../test/structure-gates.test.mjs) | 321 | AST / unused / 已运行 | — | 3cda8019ea8b |
| [test/structure-outcome.test.mjs](../../test/structure-outcome.test.mjs) | 21 | AST / unused / 已运行 | — | fbdbe42de15a |
| [test/three-functional-repair.test.mjs](../../test/three-functional-repair.test.mjs) | 136 | AST / unused / 已运行 | — | c9def5c68f11 |
| [test/transport-boundary-repair.test.mjs](../../test/transport-boundary-repair.test.mjs) | 113 | AST / unused / 已运行 | — | 636f85a17d04 |
| [test/workbench-theme.test.mjs](../../test/workbench-theme.test.mjs) | 86 | AST / unused / 已运行 | — | 68d3b233d284 |
| [test/workbench.test.mjs](../../test/workbench.test.mjs) | 30 | AST / unused / 已运行 | — | 4ea1b463c9cc |
| [test/worker-exchange.test.mjs](../../test/worker-exchange.test.mjs) | 40 | AST / unused / 已运行 | — | d99838632b74 |
| [test/workspace-navigation-isolation.test.mjs](../../test/workspace-navigation-isolation.test.mjs) | 30 | AST / unused / 已运行 | — | 39f5ec59fd77 |
| [jdbc/src/main/java/local/dsh/ObBridge.java](../../jdbc/src/main/java/local/dsh/ObBridge.java) | 233 | 文本 / 所属功能域 | — | 68f5caacb322 |
| [jdbc/src/test/java/local/dsh/FixtureMain.java](../../jdbc/src/test/java/local/dsh/FixtureMain.java) | 114 | 文本 / 所属功能域 | — | 9f07cd69d19b |
| [experiments/bounded-parser.mjs](../../experiments/bounded-parser.mjs) | 24 | AST / unused | — | 893c915c6a63 |
| [experiments/parse.mjs](../../experiments/parse.mjs) | 25 | AST / unused | — | 9b45b4c6778d |
| [experiments/parser-worker.mjs](../../experiments/parser-worker.mjs) | 5 | AST / unused | — | ea4f50fe05ea |
| [dsh-database.cmd](../../dsh-database.cmd) | 3 | 文本 / 所属功能域 | — | 1f3095a7d946 |
| [打包.cmd](../../打包.cmd) | 3 | 文本 / 所属功能域 | — | b7647165c12a |

## 机器证据和排除范围

- `artifacts/design-review-2026-11-04/inventory.json`：完整指纹、每个文件的导入/消费者、函数位置、参数/分支/Hook/转发候选、解析结果。
- `source-map.txt`：逐文件导出、命名函数和源码依赖概览。
- `probes.json`、`module-probes.json`：D1—D4 的独立证据。
- `unused.json`：713 文件的额外 unused 检查结果；该脚本只输出 unused 类诊断，不声称完整 checkJs 所有类型错误为零。
- `typecheck.log`、`tests.log`、`loopback-retest.log`、`bundle-check.json`：本轮验证。
- 配置额外检查：`package.json`、lock 的依赖/发布关系、3 份 tsconfig、`cordis.patch.yml`、`.github/workflows/ci.yml`、`jdbc/pom.xml`、样式生成。
- `node_modules`、`lib`、`artifacts`、缓存、截图、历史报告和 JAR 内第三方实现不重复计为当前产品源码；文档中的示例也不计为另一套实现。
