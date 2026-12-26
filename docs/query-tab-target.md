# 工作台页签生命周期与目标绑定

> 现行实现（2026-12-16）：一条页签条横跨所有连接；每个页签是独立个体，只保存目标 `connectionId` 与业务参数，
> 不保存连接对象、bridge 或缓存快照。连接修改、断开不改变页签显示与草稿；执行时按 id 解析当前连接与 generation 通道。

## 1. 需求

| # | 需求 | 验收表现 |
| --- | --- | --- |
| R-1 | 新建查询时以左侧当前连接与库作为初始目标 | 在 `订单库/shop` 下新建，页签头显示目标连接与库 |
| R-2 | 页签头显示并可切换连接与库 | 两个下拉修改后立即生效 |
| R-3 | 页签建立后与左侧树、与其它连接无关 | 左侧切库/切连接，页签头、草稿与执行目标不变 |
| R-4 | 一条页签条混排多个连接的查询 | 不同连接的查询并排显示，序号按同名连接分组编号 |
| R-5 | 页签内操作以页签目标为准 | 执行/分页/核验/补全/表结构/保存/维护/右栏/状态行 |
| R-6 | 目标连接未连接或重连时保留页签 | 页签显示草稿与上次结果，执行入口提示未连接；重连后走新 generation |
| R-7 | 页签随工作台恢复，不随连接删除而消失 | 删连接后 SQL/命令页签保留只读正文，可复制/另存/关闭；其它页签提示目标已删除 |

## 2. 目标结构

```
WorkbenchShell
├── 侧栏连接树（全局导航上下文）
├── WorkspaceTabs                 ← 工作台唯一页签条
├── TabHost
│   └── <TabSlot key={tab.id}>    ← 每个页签独立挂载槽（可见性、错误边界、用量上报）
│       └── TabRenderer           ← 按 kind + 数据源 family 分派
├── 状态行 ← 跟随浏览连接；WorkspaceDetailDock ← 跟随 active 页签归属连接（对象页由 ObjectHome 自带右栏）
└── 连接共享资源                  ← 按 connectionId (+ generation) 取最新
    ├── scoped workspace bridge（id + generation 缓存）
    ├── 唯一 SchemaCache 与每连接 SQL catalog controller
    ├── AI ExecutionDocument（连接 id + generation 唯一）
    └── Kafka names / Redis keys+metadata+history 资源桶
```

对象列表是唯一全局页签（id `object-list`），输入为当前浏览连接 `browsingConnectionId`；它仍由独立 `TabSlot` 渲染，
切换连接只改变输入，不销毁页签实例，也不影响其它页签。Nacos 不生成 AI 页签；其它数据源每个连接一个 AI 页签。

## 3. 数据模型

### 3.1 结构与运行态分离

- `useWorkspaceNavigation`（`src/client/workspace/source/workspace-navigation.ts`）是页签唯一结构 store：
  `tabs: NavigationItem[]` 只存轻量元数据（`id/kind/name/sequence/ownerConnectionId/target/binding/dirty/contentEpoch/state.lists` 等）。
- 重型状态放页签 runtime（`Map<tabId, TabRuntime>`）：`draft` 文本、`saveHandle`、`memory`、`usage`、`touched`。
- `writeDraft` 只通知草稿订阅者，不触发 `WorkbenchShell` 或页签条重渲染；`setStatus` 只通知状态行组件。
- 关闭页签即删除结构记录与 runtime；不保留关闭历史或恢复副本。

### 3.2 持久化

`ConversationLayout` version 3 的顶层 `tabs` 只保存仍打开的 SQL 查询页签（`id/name/sql/target/sequence/binding`），
`activeTabId` 保存当前页签。草稿从 runtime 读取，500ms 防抖写入；关闭的页签立即从待写集合消失。
启动或 F5 只恢复持久化列表中的 SQL 页签，默认对象/AI 页签按数据源规则补齐，已关闭的查询页签不会复活。
v2→v3 迁移与 `.v2.bak` 备份保持原有行为。

### 3.3 目标解析与通道

- 页签只保存 `connectionId`；`resolveTabTarget` 按 `connections` 实时解析 `ready` / `offline` / `missing`。
- 查询页签的 `sequence` 按同名连接独立编号：取该组现有最大序号 + 1，删掉组内最大号后再新建仍回到该号；不同类型/名称连接的序号互不影响。
- `WorkspaceShell` 的 `workspaceHostFor` 按 `connection.id + generation` 缓存 scoped bridge；重连/编辑导致 generation
  变化后自动取新通道，迟到的旧 generation 回执经请求身份校验被丢弃，不写入页签或共享缓存。
- 执行、目录、维护、模板、补全都走目标连接 scoped bridge，不读取浏览连接对象冒充目标。

## 4. 生命周期与保留策略

| 状态 | 条件 | 行为 |
| --- | --- | --- |
| active | `tab.id === activeTabId` | 始终挂载可见，不被预算淘汰 |
| warm | 隐藏但 dirty / pending / 有保存句柄 | 保持挂载，不淘汰 |
| cold | 隐藏、空闲且超过挂载或内存预算 | 按最久未访问（LRU）卸载 React 子树/DOM，保留 tab record 与 runtime 草稿/结果引用；切回立即重挂恢复，不自动重跑、不重复拉目录 |
| error | 单页签渲染异常 | 该页签显示错误与「重新加载此页签」，其它页签不受影响 |
| closed | 关闭完成 | 卸载组件、abort 异步任务、释放 runtime，并永久删除页签记录与持久化项 |

预算沿用全工作台 **20 个挂载项 / 32MB 展示数据**，按页签计：挂载与用量变化后在后台执行淘汰检查，
不在页签切换事件里同步做重活。active/warm 永不淘汰；预算内的隐藏页签保持挂载，来回切换零重建、零请求风暴。
连接级 SchemaCache/controller/补全缓存不因隐藏或 cold 卸载清空。

## 5. 页签类型与渲染

- SQL 查询（`sql`）：`SqlQueryTab`，草稿写 runtime，保存句柄注册 runtime，绑定知识库与执行结果按页签隔离。
- 命令台（`query`）：Kafka/Redis `CommandQueryTab`，按 `connection.id` 解析目标；`createCommandQueryTab` 每次新建页签，
  草稿写 runtime；命令台多页签共享连接级 Kafka names / Redis keys+metadata+history。
- 对象详情（`object`）：SQL 表/视图 `SqlObjectTab` 与 Kafka Topic/消费组 `KafkaObjectTab`，按自身 owner 连接读取。
- Nacos 资源页（`config`/`detail`/`history`/`listeners`/`service`/`activity`）：`NacosPageTab`，各页签本地编辑态；
  脏态关闭确认由 `WorkbenchShell` 顶层对话框处理。
- AI（`ai`）：SQL `SqlAiTab`、Kafka/Redis `CommandAiTab`，连接 id + generation 唯一一份 ExecutionDocument。
- 对象列表（`object-list`）：SQL `SqlObjectListTab`、Kafka/Redis/Nacos 对应对象列表页，按浏览连接渲染。

## 6. 连接操作与关闭

| 操作 | 对页签的影响 |
| --- | --- |
| 点连接 | 只切换左侧浏览连接、对象列表输入与页签条可见集合；不改 active、不改草稿与状态 |
| 重命名/编辑连接 | 按 id 实时解析新名称与通道；不重建页签、不清草稿 |
| 连接/断开/重连 | 仅目标 connectionId 匹配的页签受影响：旧结果标记陈旧，运行中请求按身份校验失效；其它页签不变 |
| 删除连接 | SQL/查询页签保留只读正文并可复制/另存/关闭；对象/AI/Nacos 页签显示缺失提示与关闭入口；释放该连接的目录控制器 |
| 刷新/过滤库 | 更新该连接共享缓存与订阅它的页签，其它连接页签不变 |

关闭统一走 `requestCloseTab(tabId)`：从 store 取最新记录；按类型做脏态确认（SQL 绑定页签、Nacos 配置等、脏对象页签），
查询/命令台文本沿用既有策略；确认后调用该页签 runtime 保存句柄或直接关闭；`close` 用纯选择器计算回退落点
（不落 AI），删除记录与 runtime，并通知持久化写入器移除该页签。仅关闭 active 页签时回退 active；批量关闭串行执行。

## 7. 性能约束

1. 结构 store 不含编辑器文本、结果数据、选区/滚动；打字与结果到达不触发 `WorkbenchShell`/页签条/其它页签重渲染。
2. `TabSlot` 以 `memo` 按 `tab`、`visible`、`runtime`、`notifyBudget`、`revision` 比较；隐藏页签不因 active 切换重渲染。
   共享修订按页签区分：浏览连接/catalogRoots 变化只影响对象列表页签，连接列表/缓存/template 变化才更新其它页签。
3. 连接共享缓存按连接 id 唯一：`SchemaCache` 全工作台一份，SQL catalog controller 每连接 id 一份，
   Kafka names / Redis 资源桶按 scoped bridge（id + generation）一份，避免 N 个页签复制大数组或重复请求。
4. 隐藏不释放组件（预算内），仅超预算淘汰最久 cold；冷淘汰释放 DOM/CodeMirror/监听器，切回从 runtime 同步恢复草稿。
5. 不引入新状态库、虚拟化框架或轮询机制；性能保障依赖结构分离、按需订阅与挂载/内存上限。

## 8. 验证

- `test/tab-regressions.test.mjs`：页签 runtime 清理、草稿不触发结构重渲染、持久化只写 SQL、关闭回退、P2 插入目标（同连接 active SQL → 同连接最近 SQL → 新建）、
  LRU 淘汰（active/warm 钉住）、`TabHost` 20 项预算与 cold 重挂、错误边界、旧连接面板资产零引用、关闭不补回、对象列表按连接隔离。
- `test/workbench-tabs.test.mjs`、`test/workspace-navigation-isolation.test.mjs`、`test/database-workbench.test.mjs`、
  `test/client-review-b56-b60.test.mjs`、`test/query-path-cleanup.test.mjs`、`test/source-module-contract.test.mjs`。
- `npm run typecheck && npm run style:build && npm run test:connection-form`，以及 `node --experimental-strip-types --test test/connection-text.test.mjs`。