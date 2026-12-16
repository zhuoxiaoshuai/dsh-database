# 工作台级查询页签（混排）— 方案 2026-12-01

> 目标：一条页签条横跨所有 SQL 连接。每个查询页签自带 `{连接, 库}`，建立之后与左侧树、
> 与任何连接工作区都无关；执行、补全、保存查询、维护、右栏、状态行全部以页签目标为准。
>
> 上一版（页签仍挂在连接工作区下）已废弃，本文为定稿方案。代码改动按 §8 顺序进行。

## 1. 需求

| # | 需求 | 验收表现 |
| --- | --- | --- |
| R-1 | 新建查询时以左侧当前连接与库作为页签初始目标 | 在 `订单库/shop` 下新建，页签头 `订单库 · shop` |
| R-2 | 页签头显示并可切换连接与库 | 两个下拉都能改，改完立即生效 |
| R-3 | 页签建立后与左侧树、与其他连接工作区无关 | 左侧切库/切连接，页签头与执行目标都不变 |
| R-4 | 一条页签条混排多个连接的查询 | `A·shop`、`B·report`、`A·report` 并排 |
| R-5 | 页签内所有操作以页签目标为准 | 执行/分页/核验/补全/选择器/表结构/保存查询/相似/合并/归档/单元格编辑/维护/右栏/状态行 |
| R-6 | 目标连接未就绪时可在页签内建立 | 页签头给「连接 <名称>」，连上后原 SQL 直接可执行 |
| R-7 | 页签随工作台恢复，不随连接删除而消失 | 删掉连接后页签保留，标记「目标已删除」，正文可复制/另存 |

## 2. 当前结构（要拆掉的东西）

```
WorkbenchShell
└── RetainedWorkspaces（按连接保活）
    └── ConnectionContent(connection)            ← 每个连接一个完整工作区
        └── SourceWorkspace / WorkspaceFrame
            ├── WorkspaceTabs（本连接的页签条）
            ├── pages.content(tab)                ← 页签内容
            ├── pages.status（状态行）
            └── pages.side（右栏 dock）
```

页签状态、当前库、执行目标全在这一层里面，所以连接一换整套都换。三处硬约束：

| # | 约束 | 位置 |
| --- | --- | --- |
| C-1 | 库是工作区级共享 `useState`，所有页签共用 | `src/client/sql/catalog-controller.ts:8`；`src/client/sql/workspace-bindings.tsx:453` |
| C-2 | 执行宿主被钉死为工作区 owner，忽略传入的 connection | `src/client/workspace/connection-workspace-bridge.ts:40` |
| C-3 | 页签持久化挂在连接下（`connection.workbench.queryTabs`），连接删了页签就没了 | `src/shared/workbench.ts:60`、`src/host/saved-connections.ts:395` |

已有可复用的底子：

- 工作区级布局文件已经存在：`workspace-workbench.json`（`ConversationLayout`，`src/host/conversation-workbench-store.ts:7`），页签就该放这里。
- `SchemaCache` 按 `connection.id + generation` 分 key，多连接并存（`src/client/schema/schema-cache.ts:103`）。
- shell 已有 `workspaceHostFor(connection)` 按连接取 scoped bridge（`workbench-shell.tsx:221`）。
- `SqlWorkspaceTab` 全部对外调用都以 `connection`/`schema` 两个 prop 为输入，执行身份 `viewIdentity` 已含连接与库（`sql-workspace-tab.tsx:157`）。

## 3. 目标结构

```
WorkbenchShell
├── 侧栏（全局连接树，导航上下文）
└── Pane
    ├── WorkbenchTabs            ← 工作台级页签条（SQL 混排）
    ├── 页签内容区               ← shell 直接渲染，按页签保活
    ├── 状态行                   ← 取活跃页签的目标
    └── RightDock                ← 取活跃页签的目标
ConnectionHost(connection)       ← 每连接保活，不出 UI
└── useSqlCatalogController      ← 只服务左树 / home / 对象页签
```

连接退化为三件事：左树的目录状态、home/对象/查询列表页签的内容、页签目标的连接对象来源。
页签条与页签内容不再属于任何连接。

## 4. 数据模型

### 4.1 运行时

```ts
type TabTarget = { connectionId: string; schema: string }

type WorkbenchTab =
  | { id: string; kind: 'sql'; name: string; sql: string; target: TabTarget; binding?: KnowledgeTabBinding; savedExperience?: boolean; contentEpoch?: number; dirty?: boolean }
  | { id: string; kind: 'home'; connectionId: string }
  | { id: string; kind: 'object'; connectionId: string; schema: string; name: string; objectKind: ObjectKind; sub: ObjectSub; dirty?: boolean }
  | { id: string; kind: 'ai'; connectionId: string }
  | { id: string; kind: 'queries'; connectionId: string; schema: string }
```

`target` 是 SQL 页签的唯一执行依据；`connectionId` 是其余页签的归属。

### 4.2 持久化

`ConversationLayout` 升到 version 3，页签提到顶层：

```ts
type ConversationLayout = {
  workbenches: Record<string, ConnectionWorkbench>   // 只留 schema / aiDocument / sharedQuery / history
  tabs?: Array<{ id, name, sql, target: TabTarget, binding? }>   // 工作台级，仅 SQL 页签
  activeTabId?: string | null
  lastActiveId?: string | null
}
```

`ConnectionWorkbench` 删除 `queryTabs` 与 `activeTabId` 两个字段。

### 4.3 迁移（v2 → v3）

`ConversationWorkbenchStore.parseLayoutText` 读 v2 时执行一次：

1. 遍历 `workbenches[id].queryTabs`，生成顶层 `tabs`，`target = { connectionId: id, schema: workbenches[id].schema || '' }`；
2. `tabs` 顺序按 `workbenches` 的 key 顺序拼接，`activeTabId` 取原 `lastActiveId` 对应连接的那个；
3. 从各 `workbench` 里删除 `queryTabs` / `activeTabId` 后写回 version 3，原文件先复制 `.v2.bak`。

迁移只读一次，回滚只需把 `.v2.bak` 放回。

## 5. 关键实现

### 5.1 目标解析（纯函数，先写测试）

`src/client/sql/tab-target.ts`：

```ts
resolveTabTarget(tab, connections) =>
  | { status: 'ready'; connection: Connection; schema: string }
  | { status: 'offline'; connection: Connection; schema: string }
  | { status: 'missing'; connectionId: string }
```

- `schema` 为空时交给 `executionTargetSchema(connection, '')` 兜底，与驱动层口径一致。
- `missing` 不抛错，页签保留正文并给「目标已删除」。

### 5.2 宿主

页签的目标连接要能取到"针对该连接的 scoped bridge"：

```ts
hostFor(connectionId): ConnectionWorkspaceBridge   // 复用 workspaceHostFor
```

页签内所有调用（执行、目录、统计、维护、模板、执行记录）都通过 `hostFor(tab.target.connectionId)`，
`C-2` 的 owner 钉死因此变成"按页签目标钉死"，语义正确且不需要放宽越权边界。

目标连接未连接时，页签给「连接」按钮，调 `bridge.startConnection`（shell 已有 onConnect 链路）。

### 5.3 页签状态

新增 `src/client/workspace/workbench-tabs.ts`（hook + 纯函数）：

- `useWorkbenchTabs(layout, save)`：`tabs` / `activeTabId` / `open` / `close` / `retarget` / `markDirty` / `bindEntry`。
- 保存：500ms 合并后调 `bridge.saveWorkbenchLayout({ tabs: sqlTabs, activeTabId })`。
- 关闭确认与脏态拦截在 shell 层统一处理（`beforeClose` 上移），不再分散在连接工作区。

### 5.4 页签条与内容

- `WorkbenchTabs` 直接吃 `WorkbenchTab[]`，`describe` 改为纯函数 `tabLabel(tab, connection)`。
- 内容区：`tabs.filter(t => keepMounted || t.id === active).map(t => <div hidden={...}>{renderTab(t)}</div>)`。
- `renderTab` 按 `kind` 分派：`sql` → `SqlWorkspaceTab`（connection/schema 来自 `resolveTabTarget`），
  `home` → `ObjectHome`，`object` → `ObjectWorkspace`，`ai` → `AiExecutions`，`queries` → `QueriesPage`。
- 保活与淘汰沿用 `useWorkspaceUsage` 的字节预算，作用域从「连接」改成「页签」。

### 5.5 状态行与右栏

两者都由 shell 直接算，不再由每个连接各自提供：

- 状态行：`target.schema · 页签名 · 最近结果摘要`（结果摘要仍取 shell 的 `status` 表，key 为页签 id）。
- 右栏：`WorkspaceDetailDock` 的入参 `connection/cache/schema` 换成目标值，`objects` 从
  `cache.tablesSnapshot(targetConnection, targetSchema)` 取。

### 5.6 新建查询

统一入口 `openQuery(connectionId?, schema?)`：

- 缺省取左侧当前选中连接 + 该连接当前库；
- 左树「新建查询」、右键表「SQL查询」、查询列表页「新建查询」都走它；
- 不再需要"先切到目标连接再生效"的 `onPick` 前置逻辑。

### 5.7 不变量与审计

`docs/execution-target-invariant.md` 的 I-1 取值集合增加「页签目标」；审计器新增一条出口检查：
下发 schema 只允许来自 `tab.target.schema` 或 `executionTargetSchema`，不得回读 `connection.database`。

## 6. 删除清单

改动完成后这些必须为零，`grep` 可验证：

| 符号 / 字段 | 位置 | 处理 |
| --- | --- | --- |
| `ConnectionWorkbench.queryTabs`、`activeTabId` | `src/shared/workbench.ts:60-61` | 删除，迁到 layout 顶层 |
| `persistedQueryTabs` | `src/client/sql/query-tabs.ts` | 改为 `persistedWorkbenchTabs`（顶层页签） |
| `sanitizeConnectionWorkbench` 里的页签裁剪 | `src/shared/workbench.ts:589-598` | 移到 layout 的页签裁剪 |
| `workbench.queryTabs` 的 legacy 判定 | `src/host/saved-connections.ts:395` | 删除该分支 |
| `workbenchPatch()` 的 `queryTabs`/`activeTabId` | `src/client/sql/workspace-bindings.tsx:127-131` | 删除，改存 layout |
| 每连接的 `useWorkspaceNavigation`（SQL 系） | `source-workspace.tsx:89-91` | SQL 系不再使用，仅 `CommandWorkspace` 保留 |
| `useNavigationConfiguration` 的 identity 重置 | `workspace-navigation.ts:48-51` | 随上一项收敛 |
| `pages.describe` / `pages.status` / `pages.side`（SQL 系） | `workspace-bindings.tsx:426-468` | 上移到 shell，纯函数化 |
| `dispatch` 的 `onPick` 前置（新建查询/打开对象） | `workbench-shell.tsx:214` | 改为按目标直接动作 |
| `RetainedWorkspaces` 对 SQL 连接的整块保活 | `workbench-shell.tsx:332` | 收敛为 `ConnectionHost`（无 UI，仅目录状态） |

删除顺序：先接上新链路并跑绿测试，再逐项删旧字段与旧渲染路径，最后用 `grep` 收口。

## 7. 测试

新增 `test/workbench-tabs.test.mjs`（纯函数层，先行）：

| # | 用例 | 断言 |
| --- | --- | --- |
| T-1 | `resolveTabTarget` 命中连接 | ready，schema 为空时由方言兜底 |
| T-2 | 连接存在但未连接 | offline，页签保留 SQL |
| T-3 | 连接已删除 | missing，不抛错 |
| T-4 | v2 布局迁移 | 各连接 queryTabs 合成顶层 tabs，target 带原连接与原库 |
| T-5 | v3 布局读写往返 | 页签与 activeTabId 原样恢复 |
| T-6 | 页签裁剪 | 超长 id/schema、非法 kind 被丢弃，SQL 截断上限保留 |
| T-7 | 切换目标 | 生成的执行身份不同，旧结果判陈旧 |
| T-8 | 删除连接 | 该连接的非 SQL 页签移除，指向它的 SQL 页签保留为 missing |

回归：`sql-query-tabs`、`manual-sql*`、`query-path-cleanup`、`execution-target`、
`database-workbench`、`architecture-consistency`、`workspace-navigation-isolation`、`structure-gates`。

## 8. 实施顺序

| 步 | 内容 | 状态 |
| --- | --- | --- |
| 1 | `TabTarget` / `WorkbenchTab` 类型 + `resolveTabTarget` + 迁移纯函数 + T-1~T-6 | 完成（`src/shared/workbench-tabs.ts`，11 条测试） |
| 2 | `ConversationLayout` v3 + host `saveWorkbenchTabs` + 迁移与 `.v2.bak` | 完成（含过渡投影，旧读取路径仍可用） |
| 3 | shell 持有 tabs，页签条与内容区上移，`hostFor` 下发 | 完成（查询条由 shell 渲染，内容跟随活跃页签所属连接） |
| 4 | 选择器/右栏/状态行/补全跟随页签目标 | 部分：执行/保存/补全/表结构已跟随；连接下拉已加；状态行与右栏仍按当前连接 |
| 5 | 新建查询入口、未就绪连接、删除连接后的页签保留 | 部分：新建入口已统一；未就绪入口待补 |
| 6 | 删旧字段与旧渲染路径，审计器与不变量文档同步 | 部分：`query-tabs.ts` 已删；`workbench.queryTabs` 字段与 legacy 分支待收口 |

### 8.1 本轮落地要点

- 页签 id 全部带连接维度（`home:<conn>`、`ai:<conn>`、`object:<conn>:…`、`queries:<conn>:…`），否则多连接混排会串页签。
- 查询页签由 `WorkbenchShell` 统一渲染，连接内只留对象/查询列表/AI 页签条（`stripFilter`），内容是同一套 `pages.content`。
- 内容区可见性由「活跃查询页签的 owner」决定（`RetainedWorkspaces` 的 scope），切页签即切到目标连接的容器。
- 页签内所有下发都走 `hostFor(target.connectionId)`，执行、模板、维护、补全因此自动落到目标连接。
- 库下拉写回 `tab.target.schema`，不再改工作区 `setSchema`；左树与右侧允许不同步。

### 8.2 隐患收口

| 隐患 | 处理 |
| --- | --- |
| 状态行显示的库是左树库 | 改取活动页签的 `target.schema`，空值显示「默认库」 |
| 右栏明细跨连接会显示同名表结构 | 目标连接 ≠ 容器连接时隐藏，宁可不显示也不显示错对象 |
| 关闭确认归属 | 上移到工作台统一处理，`connectionId` 按页签目标记录 |
| 每个连接的 `beforeClose` 互相覆盖 | 连接侧不再提供 `beforeClose`；工作台的 `requestCloseTab` 是唯一关闭入口，脏态与「保存并关闭」都在那里 |
| 合并快照覆盖本地待存页签 | 只有本地静默期（1.5s）已过且服务端确实不同时才接受，兼顾不闪回与多窗口同步 |
| `RetainedWorkspaces` 归属标记 | 传实际可见 scope，不再用左侧连接 |
| 知识库条目跨目标 | 页签记录 `bindingConnectionId`；目标变了显示「条目属 <原连接>，保存会新建条目」 |
| 目标连接的可见库 | 用目标连接自己的 `visibleSchemas` 过滤，不套当前连接的 |
| 写后刷新归属 | `refreshAfterWrite(targetId)` 刷目标连接的知识库版本 |

仍按设计绑定连接的部分：对象/AI/查询列表页签、左侧树、AI 协同文档、知识库条目作用域。

### 8.3 页签头

页签显示「查询名 + 连接名 · 库名」（`target.schema` 为空显示「默认库」，连接已删除显示「目标已删除」），这是目标的权威来源；左侧树允许与之一致或不一致。

## 9. 风险

| 风险 | 处置 |
| --- | --- |
| v2→v3 迁移写坏工作区布局 | 迁移前复制 `.v2.bak`；迁移解析失败按现有自愈逻辑回退，不覆盖原文件 |
| 页签保活导致内存上涨 | 沿用现有 32MB 字节预算与 20 个挂载上限，作用域改为页签 |
| 目标连接被删后误执行 | `missing` 状态禁用执行按钮，只保留复制/另存 |
| 关闭确认遗漏 | `beforeClose` 统一在 shell，脏页签集合来自 `tabs[].dirty` |
| 与 AI 页签/对象页签的连接归属混淆 | 非 SQL 页签一律带 `connectionId`，页签头显示所属连接名 |

## 10. 2026-12-16 页签隔离修复补充

- **Nacos 无 AI 页签**：`ensureConnectionTabs` 跳过 `family === 'nacos'` 的连接；已存在的 `ai:<nacosId>` 浏览到该连接时清掉，页签条也不展示。`closeFallbackId` 不再落到 AI：同源只剩 AI 时回退 `object-list`。
- **缺失连接只读正文**：`RetainedWorkspaces` 的 `knownIds` 清理跳过当前 `scope`；目标连接不存在时，SQL/query 页签显示只读 SQL 正文 + 复制 SQL + 另存为 `.sql` + 关闭页签，非 SQL 页签显示提示 + 关闭页签；所属连接已删除的非查询页签仍列入页签条（标题「目标已删除」）。
- **关闭配置按连接隔离**：`useWorkspaceNavigation().configure(ownerConnectionId, config)` 按 owner 存配置；`close()` 按关闭页签的 `ownerConnectionId` 取 `beforeClose/onClose/fallback`，不再被最后渲染的隐藏 pane 覆盖。Nacos 配置脏态记录在页签 `dirty` 字段，由 `WorkbenchShell.requestCloseTab` 的顶层确认框处理（即使 Nacos pane 隐藏也可见），不再依赖 Nacos pane 内部 `confirmation`。
- **单 pane 错误边界**：`RetainedWorkspaces` 的每个 `RetainedPane` 包一层 `PaneErrorBoundary`，单个页签渲染异常只影响该 pane，提供「重新加载此页签」。
- **页签条补 active**：`pickConnection` 仍不改 active；`stripTabs` 会把尚未出现在条上的 active 页签补进来并高亮（含跨连接的对象/配置/AI 页签），不重复。
- **pane 内新建查询绑定自身连接**：`buildContext(item).openQuery` 按 `item.id` 取最新连接并创建页签，不再落到当前浏览连接；工作台顶层「＋新建查询」仍用浏览连接。
- **命令台页签命名**：`openCommandQuery` 写入 `sequence`；无 `target` 的 `query` 页签显示 `tab.name`（title 保留连接名）。
