# Kafka 工作台改造 · v12 视觉修订与 v13 查询能力

对应设计 run：`ui-design-runs/一个是样式有点丑一个是交-20261217-164501-b808`（`console/v12.html`、`console/v13.html`，成图 `shots/final-v12/*`、`shots/final-v13/*`）。

## v12 视觉修订

- 目录页与详情页页头改为紧凑标题行：对象名 + 内联 `ResourceMetrics` 指标 chip，移除大卡片 KPI 与副说明；指标仍可点击筛选（目录页）。
- 目录/详情表格统一为单行紧凑表：表头 36px、行高 44px，单元格不换行并省略溢出，修复多行内容叠压；对象名与可点击操作使用强调蓝，行内图标按钮使用浅蓝底。
- 结果列表统一为公共 `DbTable`：`TOPICS` / `GROUPS` / `GROUP … TOPIC …` / `PEEK` 等结果按列渲染，行内操作使用蓝色文字按钮；`PEEK` 详情仍保留消息列表与详情视图。
- 批量命令结果按步骤生成页签（`结果 1 · TOPICS · 成功` 等），通过 `QueryResultFrame` 的 `hideMessageTab` 隐藏无意义的默认「消息」页签。

## v13 查询页签与保存

- Kafka 命令页切换为标准 `CommandQueryTab` / `DefaultManualQuery`，复用 SQL 命令页的执行、保存、绑定与快捷键能力；工具栏通过 `KafkaCommandToolbar` 提供「快速创建指令」（复用 `QuickCreateDialog`，支持填入与只读操作直接执行，`Ctrl/⌘+K`）。
- 查询页签支持新增、保存到知识库（`knowledge-publish`）、绑定保存（携带 `id` / `expectedVersion` 更新原条目、版本递增）、未保存蓝点、关闭保护，以及远端版本更新时的冲突/刷新提示。
- 左侧 Kafka 连接树在「Topic」「消费组」之后新增「查询」根分组：展开调用 `knowledge-search`，按知识库修订通知刷新；条目显示标题与 `vN · 首行命令`，双击调用 `openCommandQueryFor` 打开绑定页签（已存在的干净页签刷新正文，脏页签只激活不覆盖）。
- 查询结果复用 Topic / 消费组已有能力：Topic 结果的「分区 / 消费概览」直接打开既有对象页签并定位到对应子页；消费组结果的「成员 / Topic 汇总」同理；组 × Topic 结果的积压分区打开既有 `ConsumptionDrawer`（携带分区与 `lag` / `history` 初始页签）。实现只切换入参和打开方式，没有另起一套详情组件。

## v14 交互与读取修复

- **目录页收紧**：Kafka 对象页隐藏共享「对象 / 查询」条（`CommandObjectListTab hideScopeHead`），删除 `KafkaCatalogList` 的「Topic / 消费组」分类条；分类只由左树根节点与当前对象页状态驱动。筛选工具栏并入表格卡片顶部并紧贴表头，底栏压缩为单行 28px，「加载更多」并入底栏，不再单独占一行。
- **左树单行**：Kafka 左树对象与查询条目单行显示，次要统计隐藏并合并进 `title` 悬浮提示，整条 flex 链补 `min-width:0` 与省略号，窄栏不换行、不撑高。
- **左树/列表单击与双击**：
  - 统一口径：单击只选择/高亮，不切页签、不激活对象页、不跳转表格；双击才打开或复用页签/详情。
  - 左树连接行通过局部 `pickedConnectionId` 高亮，双击已连接行才切换连接并打开对象页；未连接行双击才发起连接；其他数据源（SQL/Redis/Nacos）保持原行为。
  - `KafkaCatalogTree` 对象行单击只更新树内高亮，双击调用 `onOpenObject`；查询行单击只高亮，双击打开查询页签；分类根节点单击只后台切换分类状态，不抢当前页签。
  - `KafkaCatalogList` 表格行单击只更新行高亮，双击才打开对象详情。
  - 同根因审计结论：`group-detail.tsx` 行单击只切页内分区选中、`results.tsx` 行单击只展开消息详情、`inspection-panels.tsx` 关联组行只在详情内定位，均不切换主视图或新建页签，保留单击；`overview.tsx` 目录宿主的打开由列表双击触发，不再在单击路径激活对象页。
- **详情页头部下方遮盖**：`KafkaOverview` 详情根容器统一为纵向 flex（`min-height:0; overflow:hidden`），页头/页签行/工具行 `flex:none`，页签行固定 38px，激活的 tab body 独立滚动；修正 `[hidden]` 与旧覆盖冲突，并清理已无引用的旧 KPI 卡片与分类 tabbar 样式。
- **快捷创建快捷选中**：`CommandToolbarContext` 增加 `bridge` 传递给快速创建弹层。Topic/消费组复用 `KafkaNameInput`（`SearchSelect` + explorer 搜索/分页/缓存 + `allowCustom`），分区在 `builder-candidates.tsx` 抽成共享 `KafkaPartitionInput`，由 `useKafkaPartitions` 按当前 Topic 加载候选；支持点击展开、输入模糊过滤与继续手输、选中直接回填、读取失败显示原因与重试。`create-topic` 的 Topic 名称保持自由输入；`QuickCreateDialog` 与 `CommandBuilder` 共用分区候选判断与输入组件。
  - 同根因修复 1（共享浮层）：`useFloatingSurface` 的 `maxHeight` 按内容高度夹取，但异步候选到达后外层尺寸不变，`ResizeObserver` 不触发，菜单会卡在「加载中」一行高度；已在浮层上追加 `MutationObserver`（子节点/文本变化重算定位），所有使用该浮层的 `SearchSelect` 同步受益。
  - 同根因修复 2（样式泄漏）：`QuickCreateDialog` 挂载在 `.db-sql-toolbar` 内，命令条的高优先级规则把弹层里的搜索框、字段输入框压成 24px/11px，并把 `.db-primary` 按钮固定成 96px；v14 覆盖块按 `.db-kfk-qc-panel` 作用域还原搜索框、字段输入、分区输入（`SearchSelect`）、返回条数输入 120px 与主按钮 34px 尺寸，避免工具栏样式串入弹层。
- **积压 / 已提交位点读取失败**：
  - Host：`describeKafkaGroupTopic` 定向 `OffsetFetch` 失败时回退全量拉取并保留已读位点；`groupTopicRows` / 汇总区分已提交位点不可读、末尾位点不可读与单分区错误，不再把两种情况合并成含糊的 `unreadable`。`describeKafkaTopicGroups` 一次读取末尾水位并在 `topic-groups` 结果里内联每个关联组的 `consumption` 与顶层 `partitionConsumption`（含消费者 host），避免 UI 按组 N+1 请求 `group-topic`。
  - UI：`topic-partitions.tsx` 直接消费聚合结果；`overview.tsx` / `group-detail.tsx` / `inspection-panels.tsx` 分别展示已提交、末尾与积压的未知态与失败原因，单分区失败保留已知值并提供刷新/重试，不伪造 0。
- **Leader 选举瞬态错误**：Kafka Worker 关闭了 KafkaJS 全局重试（`retry.retries: 0`），分区 Leader 选举期间 `fetchTopicMetadata` / `fetchTopicOffsets` 会立刻抛出 `LEADER_NOT_AVAILABLE`（英文原文直接进入详情错误区）。Host 新增只读瞬态重试 `readKafkaTransient`（100/250/500/1000 ms，最多 4 次重试，写操作不重试，取消后立即停止），统一封装 `fetchKafkaTopicMetadata` / `fetchKafkaTopicOffsets` / `fetchKafkaTopicOffsetsByTimestamp`，覆盖 Topic 详情、目录元数据、列表、分组扫描、消费组反查、水位与 PEEK 预读及 `validateOnly` 检查；重试耗尽后将 `LEADER_NOT_AVAILABLE` / `NOT_LEADER_FOR_PARTITION` / `REPLICA_NOT_AVAILABLE` / `KAFKA_STORAGE_ERROR` 转为中文提示并保留 `type` / `code`，Worker 层 `safeError` 同步兜底，详情错误块提供「重试」按钮。

## 测试与验收

- 新增集成测试：`test/integration/client/workspace/kafka-query-save.test.mjs`、`kafka-catalog-tree-query.test.mjs`、`kafka-result-actions.test.mjs`、`kafka-catalog-quick-select.test.mjs`（目录页结构、左树/列表单击与双击、快捷选中候选/手输/失败回退、快速创建字段接入）。
- Host 单测补充：`test/unit/host/kafka/kafka-inspection.test.mjs` 覆盖定向 OffsetFetch 失败回退、末尾读取失败保留已提交位点、`topic-groups` 聚合 `partitionConsumption` 与 hosts；`kafka-group.test.mjs` 同步未知位点标记。`kafka-policy.test.mjs` / `kafka-ai.test.mjs` 补充 Leader 选举瞬态错误的重试成功、重试上限中文提示、取消不追加 Admin 调用与末尾水位重试恢复。
- `test/fixtures/kafka-readonly-ui.tsx` 增加有状态知识库 mock（search/get/publish/archive、版本冲突、归档保护）与 `GROUPS` / `GROUP … TOPIC …` 夹具结果，供浏览器验证保存、绑定、查询树、结果操作与抽屉流程。
- `scripts/verify-modules/m12-kafka.mjs` 已按 v12 视觉契约更新：标题行选择器、单行表格（36/44、不溢出）、组详情内联总积压指标、`db-kfk-lag` 零值标记、快速创建弹层的只读锁定断言；v14 新增 V7–V12：目录页紧凑结构、列表单击/双击、连接行单击/双击、快速创建 Topic/分区快捷选中、详情页头部/页签/正文几何不重叠、快速创建浮层与输入/按钮尺寸，均带变异取证。

## 清理

- 删除已无引用的旧 `src/client/kafka/command-console.tsx`；`src/client/kafka/query-workspace.tsx` 仅保留给 `tools/kafka-preview/preview.tsx` 开发预览使用。
- 更新 `docs/test-coverage-map.md`，登记新增测试并移除已删除模块。