# 各工作区页签行为差异调研（只读）

> 日期：2026-12-01
> 范围：SQL 查询页签、Kafka/Redis 命令型工作区、Nacos 页签、对象/表结构页、知识库（经验库）页签。
> 方式：只读代码与设计文档，不改产品源码。行号以当前工作区文件为准。

## 结论速览

- 运行时只有**一个**共享页签数组 `workbenchTabs`，但 SQL 由外层 shell 消费并持久化，其余工作区各自直接读写同一个数组；页签条实际分外层 SQL 条和内层连接条两层。
- **只有 SQL 页签落盘**（`workspace-workbench.json` v3）；对象、命令、Nacos、经验库页签全部只在内存，重启即丢。SQL 结果和 dirty 也不落盘。
- 关闭确认有**四套**：shell 的保存/不保存对话框、Nacos `beforeClose`、对象页 `navigation guard`、命令/经验库无确认。更麻烦的是 `beforeClose/fallback` 也只保留最后渲染的那份 `configure`（见 1.4）。
- 同一个 `active` 是全局的：切连接时 SQL 页签按 target 固定；对象页签按 owner 过滤但 active 可能指向不可见项；命令/Nacos 页签没有 owner，会在别的连接容器里复用甚至串页。
- **【静态推断，未实机复现】** Kafka/Redis 命令工作区首次挂载会 `initialize` 重置整个共享数组，可能把 SQL 页签一并清掉，并在 500ms 后把空数组回写布局文件（见 1.3、3.4）。
- 明显的“两套/多套做法”集中在：页签所有权、初始化、关闭确认、脏态、持久化、id 作用域、连接过滤、删除连接清理（见第 7、8 节）。

## 0. 证据口径

- 本文只做静态阅读，没有启动插件做混合工作区实机复现。凡是由代码调用链推出、但没有实机证据的结论，统一标 **【静态推断】**。
- “工作区页签”指 `WorkspaceTabs` 渲染的页签条项目；“对象页内子页”“Kafka 结果页签”“Nacos 配置内视图”不是工作区页签，但会在相关章节说明，避免混为一谈。
- 生产挂载链：`DatabaseWorkspace` → `WorkbenchShell` → `RetainedWorkspaces` → `ConnectionContent` → `SourceConnectionContent` / `SqlConnectionContent` → `workspaceSources.render(context)`。
  - `src/client/workspace/shell/database-workspace.tsx:572`
  - `src/client/workspace/shell/workbench-shell.tsx:457`
  - `src/client/workspace/shell/workbench-shell.tsx:497-512`
  - `src/client/workspace-sources.tsx:38-49`

## 1. 公共底座：一个导航数组，两种消费方式

### 1.1 页签状态只有一个运行时数组

`WorkbenchShell` 内部创建一个 `useWorkspaceNavigation()`，名为 `workbenchTabs`：

- `src/client/workspace/shell/workbench-shell.tsx:84`
- 状态定义：`src/client/workspace/source/workspace-navigation.ts:13-44`
  - `tabs` / `active` 是唯一的运行时页签集合与当前页签。
  - `open` 按 id 去重；`close` 检查 `fallback` 与 `beforeClose`；`initialize` 把页签集合整体重置为传入的 `initialItems`。

这个数组通过 `WorkspaceSourceContext.navigation` 下发给**所有**数据源连接，不区分 SQL / Redis / Kafka / Nacos：

- `src/client/workspace/shell/workbench-shell.tsx:335-343`（`navigation: workbenchTabs`）
- `src/client/workspace-sources.tsx:38-43`（`context.navigation ?? localNavigation`）

因此生产路径下，各数据源共享同一个 `workbenchTabs` 数组；只有脱离 `WorkbenchShell` 单独挂载时（验收脚本常见做法），`SourceWorkspace` 才会退回自己的 `LocalSourceWorkspace`：

- `src/client/workspace/source/source-workspace.tsx:83-91`
- 例：`scripts/nacos-ui-acceptance.mjs:15` 自己创建 `useWorkspaceNavigation()` 后传给 `SourceWorkspace`；这不等于生产路径。

### 1.2 页签条实际有两层

- 外层：`WorkbenchShell` 只渲染 `kind === 'sql'` 的页签，标题为“查询页签”。
  - `src/client/workspace/shell/workbench-shell.tsx:312-322`
  - `src/client/workspace/shell/workbench-shell.tsx:441-444`
- 内层：每个连接容器 `WorkspaceFrame` 再用同一个 `navigation.tabs` 画一条“本连接页签”，并用 `ownerConnectionId` 过滤：
  - `src/client/workspace/source/source-workspace.tsx:115-141`
  - 过滤逻辑：`ownedTabs` 保留 `owner` 为空或等于当前连接 id 的项（`source-workspace.tsx:128-131`）。

结果：

- SQL 连接：外层显示查询页签；内层显示 home/对象/AI/查询列表等 `kind !== 'sql'` 的页签（`stripFilter` 在 `src/client/sql/workspace-bindings.tsx:412-414`）。
- 命令型连接（Kafka/Redis）：外层仍显示 SQL 查询页签（如果有），内层显示命令工作区自己的页签。
- Nacos：同命令型，但它的页签项没有 `ownerConnectionId`，因此不会被任何连接过滤掉。

挂载策略也不一致：SQL 内层页签 `keepMounted: true`（`sql/workspace-bindings.tsx:411`），Nacos 也是 `true`（`nacos/workspace.tsx:351`），命令工作区是 `'visited'`（`source-workspace.tsx:190`）。这直接决定“切走后组件状态是否还在”：SQL 内层/Nacos 页签一旦渲染就常驻，命令页签访问过后常驻，没访问过的只在激活时渲染。

### 1.3 初始化/重置是三套不同写法

| 工作区 | 初始化方式 | 位置 |
| --- | --- | --- |
| SQL | 生产路径**不**调用 `initialize`，只 `configure(pages)`，页签由外层 shell 恢复 | `src/client/workspace/source/source-workspace.tsx:98-113` |
| Kafka/Redis 命令工作区 | **无条件**调用 `useNavigationConfiguration(...DEFAULT_COMMAND_TABS..., connection.id)`，每次连接首次挂载会把整个共享数组重置为 `overview/ai/knowledge` | `src/client/workspace/source/source-workspace.tsx:161-163`；`src/client/workspace/source/workspace-navigation.ts:48-51` |
| Nacos | 只 `configure(pages)`，不 `initialize`；`initialItems: ['home']` 实际不会生效 | `src/client/workspace/source/source-workspace.tsx:110-113`；`src/client/nacos/workspace.tsx:351` |

**【静态推断】** 第一次切到某个 Kafka/Redis 连接时，`CommandWorkspace` 首次挂载触发 `initialize`，会把当时共享数组里的 SQL 页签（以及别的命令页签）整体替换成 `overview/ai/knowledge`。随后 `WorkbenchShell` 的 500ms 保存只收集 `kind === 'sql'`，会把空数组回写布局文件。该链路可追，但未实机复现：
- 重置：`src/client/workspace/source/workspace-navigation.ts:36-42`、`:48-51`
- 保存过滤：`src/client/workspace/shell/workbench-shell.tsx:104-115`
- 回写：`src/client/workspace/shell/database-workspace.tsx:144-153`、`src/host/connection-service.ts:391-403`

### 1.4 导航配置也是全局单例

`useWorkspaceNavigation` 里 `tabs/active` 之外还有一个 `config` ref（`workspace-navigation.ts:16`），`configure` 会直接覆盖（`:35`），并不按连接分槽。所有连接容器共享同一个 `workbenchTabs`，因此：

- SQL：`ExternalComposedWorkspace` 渲染时 `configure(pages)`（`source-workspace.tsx:110-113`）。
- 命令工作区：`CommandWorkspace` 渲染时 `configure({initialItems,initialActive,fallback})`（`source-workspace.tsx:163`）。
- Nacos：走 `ExternalComposedWorkspace`，`configure` 的是带 `beforeClose` 的 Nacos pages（`nacos/workspace.tsx:351-356`）。

`RetainedWorkspaces` 会同时保活多个连接容器（`retained-workspace.tsx:29-45`），所以**最后渲染的那个容器决定全局的 `fallback/beforeClose/onClose`**。`navigation.close` 用的正是这一份配置（`workspace-navigation.ts:23-34`）。

**【静态推断】** 由此可能出现：

- Nacos 的 dirty 确认依赖全局 `beforeClose`；如果最后渲染的是 SQL/命令容器，关闭 Nacos 页签会跳过确认。
- 反过来，关闭 SQL 页签可能调用 Nacos 的 `beforeClose/onClose`（对 SQL tab id 查 dirty 表，通常返回 true，不一定报错，但语义错位）。
- `fallback` 可能是 `overview` 或 `home`，与当前关闭的页签来源不一致。

这条未实机验证，但它说明“一个共享数组”之外还有“一个共享关闭策略”。

## 2. SQL 查询页签

### 2.1 页签由谁创建

| 创建入口 | 实现 |
| --- | --- |
| 外层查询条“新建查询” | `openQuery()`：`src/client/workspace/shell/workbench-shell.tsx:219-226` |
| 连接内“新建查询”、查询列表页“新建”、表右键“SQL 查询”、AI 结果“写 SQL” | `openSql()` 优先走 `openQuery()`：`src/client/sql/workspace-bindings.tsx:250-257` |
| 从知识库条目打开 | `openKnowledgeTab()`：`src/client/sql/workspace-bindings.tsx:262-281` |
| 工作台恢复 | `WorkbenchShell` 从持久化数据 seed：`src/client/workspace/shell/workbench-shell.tsx:93-103` |

页签 id 为 `sql:<uuid>`，恢复时保留原 id。目标连接与库在创建时写入 `target`，之后只由页签自己改（`src/shared/workbench-tabs.ts:8-19`）。

### 2.2 状态存在哪里

| 状态 | 位置 |
| --- | --- |
| 页签列表、当前页签 | `useWorkspaceNavigation` 运行时状态：`workspace-navigation.ts:13-44`；shell 引用 `workbench-shell.tsx:84` |
| 正文、标题、目标、绑定、dirty | 页签对象本身：`src/client/sql/workspace-bindings.tsx:34-40`；正文同步 `:456` |
| 执行结果、步骤 | 组件状态 + `RetainedWorkspaces` 的 pane memory：`src/client/sql/use-tab-execution.ts:9-14` |
| 落盘 | `workspace-workbench.json` v3 顶层 `tabs/activeTabId`：`src/host/conversation-workbench-store.ts:8-15`、`:53-55`、`:160-190` |
| 桥接 | 客户端 `saveWorkbenchTabs`：`src/client/connection-bridge.ts:117`；宿主 action：`src/host/connection-api.ts:250-252`；服务：`src/host/connection-service.ts:391-403` |

注意：结果**不落盘**。人工执行不写执行记录，只把不含结果的步骤放进 pane memory（`use-tab-execution.ts:25-29`），而 pane memory 只在当前页面生命周期内存在。

### 2.3 和连接是什么关系

- 页签自带 `target: { connectionId, schema }`，是执行目标的权威来源：`src/shared/workbench-tabs.ts:38-44`。
- 页签头显示“连接名 · 库名”，目标不存在显示“目标已删除”：`workbench-shell.tsx:312-322`；正文复制入口：`:445-453`。
- 页签建立后，左侧树切换连接/库不影响已有页签目标（设计要求）：`docs/query-tab-target.md:13-18`、`:49-60`。
- 页签内可主动改目标：连接/库下拉走 `onConnectionChange/onSchemaChange`，写回 `tab.target`：`src/client/sql/workspace-bindings.tsx:456`、`src/client/sql-workspace-tab.tsx:796-804`。

### 2.4 切连接时页签怎么变

- 左树切连接只更新 `activeId`，不关闭页签：`src/client/workspace/shell/database-workspace.tsx:525-531`（注释“Switching retains drafts and running work”）。
- 内容区跟**当前活跃查询页签的目标连接**走，不跟左树：`visibleScope = activeSqlOwner || contextKey`（`workbench-shell.tsx:324-333`）。
- 因而：活跃页签属于 A、左树点 B 时，界面仍显示 A 的容器；页签目标和正文不变。
- 当前活跃页签若不是 SQL（对象/命令/Nacos），`activeSqlOwner` 为空，`visibleScope` 退回左树连接（`workbench-shell.tsx:333`）。

### 2.5 关闭时怎么确认

唯一关闭入口是 shell 的 `requestCloseTab`：`workbench-shell.tsx:191-207`。

| 页签状态 | 行为 |
| --- | --- |
| 对象页签且 dirty | `allowNavigation(..., 'close-page')`，由对象页注册的 guard 弹确认：`workbench-shell.tsx:197-200` |
| SQL 且 `binding && dirty` | 弹出“未保存的修改”，三个按钮：取消 / 不保存关闭 / 保存并关闭：`workbench-shell.tsx:201-205`、`:487-493` |
| SQL 但未绑定知识库 | **直接关闭，不提示**（条件要求 `tab.binding`）：`workbench-shell.tsx:201` |
| 普通对象/AI/查询列表页签 | 直接关闭 |

“保存并关闭”通过页签自己注册的保存句柄执行：`workbench-shell.tsx:209-218`、`:342`；SQL 页签在绑定时注册：`src/client/sql-workspace-tab.tsx:259-263`。

补充：未绑定 SQL 页签的 `dirty` 永远不会上报给页签对象（`sql-workspace-tab.tsx:192-198` 只在 `binding` 时上报），所以页签条上也不会出现未保存点。

### 2.6 重启后怎么恢复

1. 宿主读 `workspace-workbench.json` v3：`conversation-workbench-store.ts:105-132`。
2. 快照带回 `tabs/activeTabId`：`src/host/connection-service.ts:284-300`。
3. 前端 `applySnapshot` 接收：`database-workspace.tsx:195-202`。
4. `WorkbenchShell` 首次 seed：`workbench-shell.tsx:93-103`；`activeTabId` 若不在恢复列表则取第一个。

恢复范围：

- 恢复：页签 id、名称、SQL 正文、目标连接/库、知识库绑定。
- 不恢复：执行结果、步骤、dirty 标记、保存句柄、页签内部滚动/面板状态。
- 已删除连接：页签保留，目标标记 missing，可复制/另存：`workbench-shell.tsx:445-453`；宿主保存也不按连接清理：`conversation-workbench-store.ts:168-170`。

### 2.7 哪些页签会丢

| 场景 | 结果 |
| --- | --- |
| 重启 | SQL 页签应该恢复；结果丢失 |
| 超过 24 个 | 落盘被裁剪到 `WORKBENCH_TAB_MAX = 24`：`src/shared/workbench-tabs.ts:26-27`、`:78-89` |
| 输入后 500ms 内刷新 | 保存防抖未触发，最后一次正文可能来不及落盘：`workbench-shell.tsx:104-115` |
| 绑定的知识库页签 | 正文已落盘，但 dirty 状态不落盘；重启后“看起来已保存”，实际绑定版本未更新（`sql-workspace-tab.tsx:105`、`:116`、`:192-198`） |
| 删除目标连接 | 页签不丢，转 missing；这是设计行为 |
| 切到 Kafka/Redis 连接 | **【静态推断】** 首次挂载命令工作区可能重置共享导航并清空 SQL 页签的落盘（见 1.3） |

## 3. Kafka / Redis 命令型工作区

Kafka 与 Redis 在页签层面走同一个 `CommandWorkspace`（`source-workspace.tsx:161`）；差异只在查询台内部：Kafka 是多命令 + 每条命令一个结果页签（`kafka/query-workspace.tsx:90-91`），Redis 用默认单命令台并维护内存历史（`redis/workspace.tsx:50`）。

### 3.1 页签由谁创建

- 默认页签集合：`DEFAULT_COMMAND_TABS = ['overview', 'ai', 'knowledge']`，查询页签默认不打开：`src/client/workspace/source/default-tabs.ts:9-14`。
- 命中默认集合时由 `useNavigationConfiguration` 初始化：`source-workspace.tsx:161-163`。
- “新建任务”菜单：查询 / AI 查询 / 经验库：`source-workspace.tsx:192`。
- 从结果或经验库“用于查询”会 `navigation.open({id:'query'})`：`source-workspace.tsx:182`。
- 页签 id 是固定字符串 `overview/query/ai/knowledge`，**不带连接维度**。

### 3.2 状态存在哪里

| 状态 | 位置 |
| --- | --- |
| 页签列表 / 当前页签 | 共享的 `workbenchTabs`（生产路径），不落盘 |
| 命令台正文 | `CommandWorkspace` 的 `queryText` + pane memory `command:<executionContextKey>`：`source-workspace.tsx:164-167`、`:231-232` |
| Kafka 批量命令步骤 | `KafkaQueryWorkspace` 的 `steps/active` + pane memory `kafka-query`：`src/client/kafka/query-workspace.tsx:17-20`、`:71` |
| Kafka 每条命令的结果 | **页内结果页签**，不是工作区页签：`kafka/query-workspace.tsx:90-91` |
| Redis 命令历史 | 组件状态 `history`，不落盘：`src/client/redis/workspace.tsx:50`、`:99` |
| AI 查询正文 | 宿主执行文档，按连接持久化：`src/client/workspace/source/use-execution-document.ts:82-94`、`:95-121` |

`pane memory` 属于 `RetainedWorkspaces` 的 Pane 记录，连接容器被淘汰（`pane.node=undefined`）时不会被清空，清空的是 `usage`（`retained-workspace.tsx:43`）；所以命令正文/Kafka 步骤能在同一页面内“淘汰后重新激活”时读回，但整页重载后一定丢失。

### 3.3 和连接是什么关系

- 页签 id 固定，没有 `ownerConnectionId`，也没有 `target`。
- 页签内容由当前可见连接容器渲染，`connection` 来自 `WorkspaceFrame` 的 prop（`source-workspace.tsx:115-141`）。
- 因此“查询/AI/经验库”是每个连接容器各自一份内容，但工作区页签对象只有一个 id、一个 active id。
- 命令正文的 pane memory 也是按连接容器存的（`RetainedWorkspaces` 的 Pane memory），不是按页签全局存：`src/client/workspace/parts/retained-workspace.tsx:5`。

### 3.4 切连接时页签怎么变

- 表层：页签集合不变（如果不发生初始化重置），当前 active id 也不变。
- 内容层：切到另一个命令连接后，同一个 `query/ai/knowledge` 页签显示新连接容器自己的内容；正文是各自 pane 的状态。
- **【静态推断】** 第一次切到某个 Kafka/Redis 连接时，`CommandWorkspace` 首次挂载调用 `initialize`，会把共享数组重置为 `overview/ai/knowledge`，并清掉其他连接的页签（包括 SQL 页签）。
- 由于页签没有 owner，`WorkspaceFrame` 的 `ownedTabs` 过滤不会挡住它们；它们会出现在其他数据源容器的内层页签条里（见 4.4 与第 7 节）。

### 3.5 关闭时怎么确认

- 命令工作区的 `pages` 没有 `requestClose`，也没有 `beforeClose`：
  - 内容定义：`source-workspace.tsx:188-218`
  - 关闭逻辑：`source-workspace.tsx:136` → `navigation.close(id)`
  - `create` 时配置的是最小 `{initialItems, initialActive, fallback}`，没有 `beforeClose`：`source-workspace.tsx:163`
- 因此查询/AI/经验库页签**关闭无确认**。
- AI 文档有保存守卫，但它是 `useNavigationGuard('document:' + connection.id, ...)`：`use-execution-document.ts:259-268`。页签关闭走 `navigation.close`，不会调用该 guard；只有 `beforeunload` 或 `allowNavigation` 删除连接时才会触发。
- Redis Key 编辑守卫是 `useNavigationGuard(connection.id, ...)`：`src/client/redis/overview.tsx:250`，同样不覆盖页签关闭。

### 3.6 重启后怎么恢复

- 页签集合：**不恢复**。命令页签没有进入 `PersistedWorkbenchTab` 类型（`src/shared/workbench-tabs.ts:11-19`），保存时也被过滤掉（`workbench-shell.tsx:106-112`）。
- 命令台正文：**不恢复**。pane memory 只在当前页面生命周期内存在（能跨容器淘汰，但不能跨重载）；Redis 重新打开为 `PING`（`redis/workspace.tsx:81`）。
- Kafka 步骤：页面重载后 pane memory 为空，无法补取；只有 pane 还在、执行记录 id 存在时才尝试 `execution-get`（`kafka/query-workspace.tsx:72`）。
- AI 查询正文：**恢复**，因为走宿主执行文档（`use-execution-document.ts:82-94`）；但 AI 页签本身不恢复，需要重新打开。
- Redis 命令历史、Kafka 结果页签：不恢复。

### 3.7 哪些页签会丢

| 场景 | 结果 |
| --- | --- |
| 重启 | 全部命令工作区页签丢失；AI 文档正文另存所以不丢 |
| 关页签 | 查询正文/经验库草稿在连接容器还活着时仍留在上层组件或 pane memory，重新打开可见；重启后丢失 |
| 连接容器淘汰（32MB/20 个挂载上限） | 组件态丢失（Redis 历史、经验库草稿等）；命令正文与 Kafka 步骤在 pane memory 中保留但结果被释放，重新激活后读回：`retained-workspace.tsx:39-44`、`:5`、`:14` |
| 切到别的命令连接 | **【静态推断】** 首次挂载会重置共享导航，其他命令页签与 SQL 页签一起被清掉 |

## 4. Nacos 配置 / 服务页签

### 4.1 页签由谁创建

- 默认 `initialItems: [{id:'home'}]`：`src/client/nacos/workspace.tsx:351`。
- 任务菜单“配置管理/服务发现/操作记录”：`:352`。
- 列表双击“详情/服务详情”：`:110-115`。
- 编辑/历史/监听者入口复用同一配置页签：`:113-115`、`:343-349`。
- 页签 id：
  - `home`、`activity`
  - 配置：`JSON.stringify([namespaceId, group, dataId])`
  - 服务：`JSON.stringify([namespaceId, group, serviceName, 'service'])`
  - 位置：`workspace.tsx:113-115`、`:344`

注意：生产路径下 Nacos 走 `ExternalComposedWorkspace`，只 `configure` 不 `initialize`（`source-workspace.tsx:110-113`），所以 `initialItems: ['home']` 不会自动创建 `home` 页签。**【静态推断】** 新连接首次打开时 Nacos 主视图可能没有 home 页签可渲染，需实机确认。

### 4.2 状态存在哪里

| 状态 | 位置 |
| --- | --- |
| 页签列表、页签 kind | 共享的 `workbenchTabs`（生产路径） |
| 配置草稿、baseline、diff、编辑器状态 | `ConfigPage` 组件状态：`nacos/workspace.tsx:136-165` |
| dirty 表 | `useNacosBindings` 里的 `dirty` state/ref：`:339-341` |
| 读取结果补取信息 | `useRead` 的 pane memory `'nacos:'+...`：`:43-49` |
| 落盘 | 无；Nacos 页签和草稿均不进入 SQL 布局 |

### 4.3 和连接是什么关系

- `Page` 类型只含 `namespaceId/group/dataId/serviceName/kind`，**没有 connectionId**：`nacos/workspace.tsx:32`。
- 页签内容用渲染容器的 `connection` prop 发请求：`useNacosBindings({host, connection, ...})`（`:337`）。
- 所以页签本身不与连接绑定；同一个配置页签在哪个 Nacos 连接容器里渲染，就用哪个连接。
- 这与 `docs/datasource/nacos.md:19` 写的“打开页面绑定自己的连接”不一致，代码里没有记录页签归属连接。

### 4.4 切连接时页签怎么变

- 不关闭，不重置（Nacos 不调用 `initialize`）。
- 页签没有 `ownerConnectionId`，`WorkspaceFrame` 的 `ownedTabs` 会把它们保留在**所有**容器的内层页签条里：`source-workspace.tsx:128-131`。SQL 连接的内层条只按 `kind !== 'sql'` 过滤（`sql/workspace-bindings.tsx:413`），因此 Nacos 页签也会出现在 SQL 连接的内层条（**【静态推断】**，未实机验证）。
- 因而切换到另一个 Nacos 连接后，原连接的配置页签仍显示；双击/激活后内容会用新连接的 `bridge/connection` 去读同一个 namespace/group/dataId。
- 切换连接本身不弹确认：`allowNavigation` 对 `'switch-connection'` 直接返回 true（`src/client/workspace/parts/navigation-guard.ts:10-12`），且 `pick` 没有调用它（`database-workspace.tsx:525-531`）。`test/workspace-navigation-isolation.test.mjs:10-11` 也明确断言切换不触发守卫。
- `docs/datasource/nacos.md:19` 的“切换连接提示”在当前代码里追不到对应实现。

### 4.5 关闭时怎么确认

- 页签条关闭：`WorkspaceFrame` 没有 `requestClose`，走 `navigation.close(id)`（`source-workspace.tsx:136`）；`Nacos` 的 `pages.beforeClose` 会对 dirty 配置弹确认：`nacos/workspace.tsx:353`。
- **但 `beforeClose` 是否生效取决于全局 `config` 最后被谁 `configure`**（见 1.4）；多容器同时保活时，这条确认可能被 SQL/命令容器的配置覆盖，属于 **【静态推断】** 风险。
- 删除连接：`database-workspace` 调 `allowNavigation({connectionId}, 'delete-connection')`（`database-workspace.tsx:383-385`），Nacos 每个配置页注册的 guard 会参与：`nacos/workspace.tsx:165`。
- 浏览器刷新/关闭：`useNavigationGuard` 注册 `beforeunload`：`navigation-guard.ts:21-25`。
- 关闭整个工作台/侧边栏：仓库内没有 `allowNavigation(..., 'close-workspace')` 调用；`onCloseSelf` 在 `DatabaseWorkspace` 中未使用（`database-workspace.tsx:44-45`）。宿主是否卸载正文不在本仓库范围内，未追到。

### 4.6 重启后怎么恢复

- 页签：**不恢复**。不在 `PersistedWorkbenchTab` 中，保存时被过滤。
- 配置草稿：**不恢复**。只在 `ConfigPage` 组件状态与 `dirty` 表里；`useRead` 的 memory 也不落盘。
- 列表数据：重新请求远端。

### 4.7 哪些页签会丢

- 重启：全部 Nacos 页签与草稿。
- 删除连接：删除前会弹脏配置确认；确认删除后连接容器会被 `RetainedWorkspaces` 移除（`retained-workspace.tsx:35`），但 **navigation.tabs 没有按连接清理**（`workbench-shell.tsx:309-310` 只清 `contexts/scopedHosts`）。页签对象可能残留在内存，但失去可渲染容器；重启后消失。
- 切到另一个 Nacos 连接：不丢，但会串到新连接上使用。
- **【静态推断】** 同一个 page id 可能同时被两个 Nacos 连接容器渲染；从 B 的容器关闭页签会移除全局页签，A 容器里未关闭的 dirty 草稿仍在内存但无法再通过页签打开。当前代码没有“按连接保留多个同名 Nacos 页签”的机制。

## 5. 对象 / 表结构页签

### 5.1 页签由谁创建

- `openObject()`：`src/client/sql/workspace-bindings.tsx:240-246`。
- 入口：
  - 左树双击/打开对象：`workbench-shell.tsx:387-390` → `SqlConnectionContent` 消费 `open-object`：`:524`
  - 对象首页双击：`workspace-bindings.tsx:454`
  - 右键菜单“打开数据/查看表结构/查看字段/查看索引”：`:475-478`
- 页签 id：`object:<connectionId>:<schema>:<objectKind>:<name>`；同一对象重复打开只切 `sub`，不新建。
- 对象内子页（数据/结构/字段/索引）存于页签的 `sub` 字段：`workspace-bindings.tsx:455`、`:456`。
- “维护表结构”是对象页内的浮层 `StructureForm`，不是独立页签：`object-workspace.tsx:514`、`:540`、`:572`。

补充：SQL 的 `initialNavigation` 会定义 `home:<connectionId>` 页签（`src/client/sql/workspace-bindings.tsx:84-90`），但生产外部导航只 `configure` 不 `initialize`（`source-workspace.tsx:110-113`）；`showHomeFolder` 只是 `setActive(homeTabId)`（`workspace-bindings.tsx:226-229`、`:428-429`），不会补建页签。**【静态推断】** 生产环境里 SQL 的 home 页签可能并不存在，对象首页入口是否可用需实机确认。

### 5.2 状态存在哪里

| 状态 | 位置 |
| --- | --- |
| 页签 id、schema/name/kind/sub、dirty | 共享导航数组里的页签对象：`workspace-bindings.tsx:34-40`、`:455` |
| 数据结果、筛选、分页、编辑草稿、结构缓存 | `ObjectWorkspace` 组件状态：`object-workspace.tsx:56-90` |
| pane memory | 只存 `{identity}` 用于是否自动加载：`object-workspace.tsx:34`、`:56`、`:91` |
| 落盘 | 无 |

### 5.3 和连接是什么关系

- 页签带 `ownerConnectionId`（`workspace-bindings.tsx:244`），id 也包含连接 id。
- 内容渲染时用的是**当前连接容器的 `connection`** 和页签自己的 `schema`：
  - `workspace-bindings.tsx:455`
- 对象页签只在所属连接的内层页签条出现（`ownedTabs` 过滤），但当前 active id 是全局的。

### 5.4 切连接时页签怎么变

- 页签不关闭；`pick` 只改 active 连接（`database-workspace.tsx:525-531`）。
- 切到别的连接后：
  - 该对象页签不再出现在新连接的内层条（owner 不匹配，`source-workspace.tsx:128-131`）。
  - 但 `navigation.active` 仍可能是它；新连接容器可见，原对象页签不可见但未关闭。
  - 切回原连接后仍能恢复（容器未被淘汰时）。
- 若当时活跃的是对象页签，`visibleScope` 取左树连接（不是对象页签 owner），所以界面显示的是新连接的容器：`workbench-shell.tsx:333`。

### 5.5 关闭时怎么确认

- shell 的 `requestCloseTab`：对象页签且 `dirty` 才走 `allowNavigation(..., 'close-page')`，否则直接关（`workbench-shell.tsx:197-200`）。
- `ObjectWorkspace` 注册 guard，确认文案“放弃对象修改”：`object-workspace.tsx:113-118`。
- 关闭时清掉对象的 pane memory：`workspace-bindings.tsx:97-101`。
- 非 dirty 关闭无确认。

### 5.6 重启后怎么恢复

- **不恢复**。对象页签不在 `PersistedWorkbenchTab` 中，保存过滤只认 SQL。
- 重新打开会重新请求目录和表数据；未保存的单元格草稿/行草稿丢失。

### 5.7 哪些页签会丢

| 场景 | 结果 |
| --- | --- |
| 重启 | 对象页签全部丢失 |
| 关闭页签 | 丢失，dirty 时先确认 |
| 切连接 | 不丢，只是不在当前连接条上显示 |
| 删除连接 | 容器被移除；页签对象未被清理，之后不可达，重启消失 |
| 连接容器淘汰 | 组件状态与结果丢失，页签对象可能仍在数组里 |

## 6. 知识库（经验库）页签

> SQL 侧没有独立的“知识库页签”；知识库在 SQL 里是“查询列表页 + 知识弹窗 + 绑定到 SQL 页签”的组合（`workspace-bindings.tsx:262-281`、`:474-491`、`queries-page.tsx`）。真正以页签形式存在的是 Kafka/Redis 命令工作区里的“经验库”页签。

### 6.1 页签由谁创建

- `CommandWorkspace` 的 `taskActions`：“经验库”：`source-workspace.tsx:192`。
- 默认页签集合包含 `knowledge`：`default-tabs.ts:9-14`。
- 页签 id 固定为 `knowledge`。
- 内容由 `useKnowledgeLibrary` + `KnowledgeLibrary` 渲染：`source-workspace.tsx:183`、`:208-217`。

### 6.2 状态存在哪里

| 状态 | 位置 |
| --- | --- |
| 页签列表/active | 共享导航数组 |
| 列表、搜索、选中条目、草稿、执行状态 | `useKnowledgeLibrary` 组件状态：`src/client/workspace/knowledge/use-knowledge-library.ts:19-37` |
| 已保存条目 | 宿主知识库，按连接隔离：`use-knowledge-library.ts:56-67` |
| 草稿会话 | 内存 `DraftSessions`：`:23-25`、`:43-55` |
| 落盘 | 无草稿落盘；只有已保存条目在宿主 |

### 6.3 和连接是什么关系

- hook 直接接收 `connection`，列表与保存都带 `connectionId/generation`：`use-knowledge-library.ts:31-37`、`:62`、`:125-127`。
- 但页签 id 没有连接维度；每个连接容器有自己的 hook 实例。
- SQL 的知识库操作按当前连接/目标连接走 `templates`，条目按连接隔离（`docs/query-tab-target.md:239-241`）。

### 6.4 切连接时页签怎么变

- 页签集合不变（`knowledge` 固定 id）。
- 内容切到新连接容器的 hook 状态，即新连接的列表和草稿。
- 与命令工作区相同，没有 owner 过滤；如果共享数组里已有 `knowledge`，它在所有命令容器里都显示。
- **【静态推断】** 首次切到某命令连接时的 `initialize` 可能把 `knowledge` 及所有其他页签一起重置。

### 6.5 关闭时怎么确认

- 无 `beforeClose`、无 `requestClose`，直接关闭（见 3.5）。
- 关闭页签**不会立即丢草稿**：`useKnowledgeLibrary` 挂在 `CommandWorkspace` 上，不在页签内容里；页签关闭只是不再渲染 `KnowledgeLibrary`（`source-workspace.tsx:140-141` 的 `visited` 过滤），hook 仍在，重新打开可见当前草稿。
- 连接容器淘汰或重启后草稿丢失。

### 6.6 重启后怎么恢复

- 页签：不恢复。
- 已保存条目：重新从宿主知识库加载（按连接）。
- 草稿/选中/搜索结果/试运行结果：不恢复。

### 6.7 哪些页签会丢

- 重启：页签与草稿。
- 切连接：不丢，但显示新连接的知识库。
- 连接容器淘汰：草稿丢失；`useWorkspaceUsage` 会给草稿/pending 一定保护（`use-knowledge-library.ts:191`），但非 dirty 的空草稿可淘汰。
- 删除连接：容器移除；页签对象无清理逻辑，重启消失。

## 7. 对照表

### 7.1 七问横向对照

| 事项 | SQL 查询页签 | Kafka/Redis 命令页签 | Nacos 页签 | 对象/表结构页签 | 经验库页签 |
| --- | --- | --- | --- | --- | --- |
| 谁创建 | shell `openQuery`；bindings `openSql/openKnowledgeTab`；重启 seed | `CommandWorkspace` 默认集合 + 任务菜单 + `useForQuery` | `useNacosBindings` 的 `open/openConfig` + 任务菜单 | `openObject`（树/首页/右键） | `CommandWorkspace` 任务菜单/默认集合 |
| 状态在哪 | nav 数组 + layout 文件 v3；结果在 pane memory | nav 数组 + 组件/pane memory；无落盘 | nav 数组 + 组件状态 + dirty 表；无落盘 | nav 数组 + ObjectWorkspace 组件状态；无落盘 | nav 数组 + hook 状态；条目在宿主 |
| 和连接关系 | 页签自带 target，创建后独立 | 固定 id，无 owner/target；内容按容器连接 | 页签无 connectionId；内容按容器连接 | 带 ownerConnectionId，id 含连接 | hook 绑定连接，页签 id 不绑定 |
| 切连接 | 页签目标不变；内容跟活跃 SQL 页签 owner | 页签集合通常不变；内容换成新连接；**【静态推断】**首次挂载会重置整个数组 | 页签不变且不按 owner 过滤；会串到新连接使用 | 不关闭；按 owner 过滤，其他连接条不显示；active 仍可能指向它 | 页签不变；显示新连接的列表/草稿 |
| 关闭确认 | 绑定且 dirty：保存并关闭三选一；未绑定直接关 | 无确认（AI 文档只在 unload/删除连接时守） | dirty 配置弹“放弃并关闭”（受全局 config 影响）；删除连接另有 guard | dirty 弹“放弃对象修改”；否则直接关 | 无确认；草稿暂时保留在上层 hook |
| 重启恢复 | 恢复页签/正文/目标/绑定；不恢复结果/dirty | 不恢复页签/正文/步骤/历史；AI 文档正文恢复 | 不恢复页签/草稿 | 不恢复页签/草稿/结果 | 不恢复页签/草稿；列表从宿主重载 |
| 会丢什么 | 结果、dirty 标记、>24 的页签、防抖窗口内正文 | 所有命令页签；pane 淘汰后的组件态草稿；**【静态推断】**可能连带清空 SQL 页签 | 所有 Nacos 页签与草稿 | 所有对象页签与草稿 | 页签与草稿 |

### 7.2 “同一件事”实现归属

| 能力 | SQL | 命令工作区 | Nacos | 对象 | 知识库 |
| --- | --- | --- | --- | --- | --- |
| 页签集合所有者 | `WorkbenchShell.workbenchTabs` | 同一个 `workbenchTabs` | 同一个 `workbenchTabs` | 同一个 `workbenchTabs` | 同一个 `workbenchTabs` |
| 页签条渲染者 | 外层 shell（SQL）+ 内层 WorkspaceFrame（非 SQL） | 内层 WorkspaceFrame | 内层 WorkspaceFrame | 内层 WorkspaceFrame（按 owner） | 内层 WorkspaceFrame |
| 页签 id 规则 | `sql:<uuid>` / `home:<conn>` / `object:<conn>:...` / `ai:<conn>` / `queries:<conn>:schema` | 固定 `overview/query/ai/knowledge` | `home` / JSON(namespace,group,dataId/service) | `object:<conn>:schema:kind:name` | 固定 `knowledge` |
| 持久化 | layout 文件 v3 | pane memory | 无 | 无 | 无（条目另存宿主） |
| 脏态来源 | 绑定 SQL 的正文/标题/简介/标签；对象页的网格草稿 | 无页签级脏态；queryText 只用于内存占用 | hook 的 `dirty` 表 | 组件 `changed/draftRows` | `shouldRetainDraft` |
| 关闭确认 | shell Dialog + save handle | 无 | `beforeClose` + navigation guard | navigation guard | 无 |
| 切连接语义 | 目标快照 | 同一 id 换内容 | 同一 id 跨连接复用 | owner 过滤 | 同一 id 换内容 |
| 删除连接清理 | 页签保留（missing） | 不清理 nav | 不清理 nav | 不清理 nav | 不清理 nav |

### 7.3 额外的“页内页签层”（不是工作区页签）

| 工作区 | 页内页签/分段 | 位置 |
| --- | --- | --- |
| SQL | 多语句结果页签、归档结果页签 | `src/client/sql-workspace-tab.tsx:828-830`、`:651` |
| Kafka | 每条命令一个结果页签 | `src/client/kafka/query-workspace.tsx:90-91` |
| Nacos | 配置页内“详情/编辑/历史/监听者”视图切换 | `src/client/nacos/workspace.tsx:350`、`:357-361` |

这些层不进入 `workbenchTabs`，关闭/恢复语义由各自组件决定；统计“页签丢失”时不要把它们和上面五类工作区页签混计。

## 8. 是不是两套做法，以及明显的重复实现

### 8.1 明确是两套（实际更多）做法的地方

1. **页签状态所有权两套**：SQL 把页签提到 `WorkbenchShell`，但对象/AI/查询列表仍由各连接的 `useSqlWorkspaceBindings` 直接 `setTabs`；命令/Nacos 又由各自 bindings 直接操作同一个数组。
   - `workbench-shell.tsx:84`、`workbench-shell.tsx:312-322`
   - `sql/workspace-bindings.tsx:91-101`、`:240-246`、`:312-314`
   - `nacos/workspace.tsx:342-350`
2. **初始化三套**：SQL 生产路径不 `initialize`；命令工作区强制 `initialize` 并重置；Nacos 只 `configure`。
   - `source-workspace.tsx:98-113`、`:161-163`
   - `workspace-navigation.ts:48-51`
3. **关闭确认四套**：shell 的“保存/不保存/取消”对话框；Nacos 的 `beforeClose` 确认；对象页的 navigation guard；命令/知识库的无确认。
   - `workbench-shell.tsx:191-207`、`:487-493`
   - `nacos/workspace.tsx:353`
   - `object-workspace.tsx:113-118`
   - `source-workspace.tsx:188-218`
4. **持久化四种**：SQL 布局文件；命令正文/步骤的 pane memory；AI 执行文档的宿主存储；知识库条目的宿主存储。
   - `conversation-workbench-store.ts:160-190`
   - `use-tab-execution.ts:9-14`、`retained-workspace.tsx:5`
   - `use-execution-document.ts:82-121`
   - `use-knowledge-library.ts:56-67`
5. **页签 id 作用域四种**：SQL uuid + target；对象 composite + owner；命令固定 id；Nacos JSON 业务键。
   - 见 7.2。
6. **切连接语义两套**：SQL 以页签 target 为准；其余按当前容器连接重新解释内容；对象又额外做 owner 过滤。
   - `workbench-shell.tsx:324-333`
   - `source-workspace.tsx:128-131`
7. **删除连接后的清理不一致**：SQL 页签保留为 missing；非 SQL 页签既不删除也不迁移，容器的 contexts 却被清掉。
   - `conversation-workbench-store.ts:168-170`
   - `workbench-shell.tsx:309-310`
   - `retained-workspace.tsx:35`
8. **页签数组共享，导航配置也共享**：`configure` 只保留最后一份，`beforeClose/fallback/onClose` 不按页签来源区分。
   - `workspace-navigation.ts:16`、`:23-34`、`:35`
   - `source-workspace.tsx:110-113`、`:163`
   - `nacos/workspace.tsx:351-356`

### 8.2 明显重复实现

- `WorkspaceTabs` 组件本身是复用的（不是重复）；重复的是“谁来维护 tabs 数组、怎么描述、怎么关闭”这套逻辑：
  - SQL：`workspace-bindings.tsx:410-425` + shell `requestCloseTab`
  - 命令：`source-workspace.tsx:188-193`
  - Nacos：`nacos/workspace.tsx:351-356`
  - 三处都各自实现 `describe/label/closable/dirty`，没有统一页签模型。
- 关闭确认重复：shell 的 `DialogFrame`、Nacos 的 `useWorkbenchConfirm`、对象的 `useWorkbenchConfirm`、`navigation-guard` 的 `beforeunload`，共四种确认通道。
- 脏态重复：SQL 的 `dirty`、对象的 `dirty`、Nacos 的 `dirty` map、命令的 `useWorkspaceUsage(..., dirty)`、AI 文档的 `unsaved`，互不复用。
- 恢复逻辑重复：SQL 从 layout 恢复；Nacos/命令从 pane memory 恢复“是否已加载”；Kafka/Redis/Nacos 各自用 `execution-get` 补结果；知识库从宿主列表恢复。
- 页签归属判断重复：`ownerConnectionId` 只被 SQL/对象/AI/查询列表使用；命令/Nacos 没有，导致需要靠“没有 owner 就全部显示”的兜底规则（`source-workspace.tsx:129-130`）。

## 9. 追不到 / 未验证的部分

以下没有实机证据，或代码只到一半，不能当成确定行为：

1. **SQL 与命令工作区混合时的真实表现**：`CommandWorkspace` 首次挂载重置共享导航、随后清空 SQL 页签落盘，是静态调用链推断；没有启动完整 `DatabaseWorkspace` 实机复现。现有验收脚本大多单独挂载 `SourceWorkspace`（如 `scripts/nacos-ui-acceptance.mjs:15`），未覆盖混合场景。
2. **Nacos 页签跨连接串用**：代码上没有 connectionId 与 owner 过滤，但未实机验证激活后的 UI 与请求目标。
3. **SQL / Nacos 的 `home` 页签是否真的不可达**：`initialItems` 在生产外部导航下不执行，`taskActions`/`showHomeFolder` 只 `setActive('home')` 不 `open`，静态看 home 不会被创建（SQL：`workspace-bindings.tsx:84-90`、`:226-229`；Nacos：`nacos/workspace.tsx:351-352`）；未实机确认是否有其他入口补建。
4. **关闭侧边栏/整个工作台是否确认**：本仓库只看到 `beforeunload` 与删除连接的 `allowNavigation`；宿主 `keepMounted` 与侧边栏关闭时的卸载行为不在本仓库，未追到。
5. **`WORKBENCH_TAB_MAX` 超出后的即时表现**：保存回执会裁剪，但 `WorkbenchShell` 运行时数组是否立即回灌未实机确认；只有重启/下次读取能确定只剩 24 个。
6. **页签淘汰（32MB / 20 个挂载）后的内容恢复**：代码显示 pane memory 会保留步骤但丢弃结果，命令工作区可能用 `executionId` 补取；不同数据源是否都有 executionId 未逐一验证。
7. **SQL 侧“知识库页”**：当前代码没有独立知识库页签；如果需求指的是别的页面，本文只覆盖了“经验库页签 + 查询列表页 + 知识弹窗”这三条现有路径。
