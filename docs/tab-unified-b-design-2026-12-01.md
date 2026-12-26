# 统一页签方案（B 版）：工作台唯一管家 + 连接即属性

> 日期：2026-12-01
> 性质：设计文档，只描述目标结构与迁移策略，不含实现代码，不改产品源码。
> 现状依据：[tab-behavior-research-2026-12-01.md](tab-behavior-research-2026-12-01.md)（下称「盘点」）；代码行号以当前工作区为准。
> 用户取向：页签由工作台里唯一的管家统一管理；连接只是页签的一个属性，不是容器；六类工作区共用同一个列表、同一套增删改、同一套持久化；各数据源只负责「怎么渲染自己那一格」。

---

## 1. 结论摘要

| # | 设计决定 | 一句话 |
| --- | --- | --- |
| D1 | **唯一管家** | 每个工作台窗口只有一份页签运行时状态 `TabManager`，由 `WorkbenchShell` 持有并下发；任何数据源不得再持有、重置或落盘页签数组。 |
| D2 | **连接即属性** | 页签记录里带 `connectionId` / `target`；连接容器退化为无 UI 的 `ConnectionHost`（目录、缓存、宿主桥），不再承载页签条与页签集合。 |
| D3 | **一条页签条** | 删除外层 SQL 条 + 内层连接条的「两层」结构，只保留工作台级一条；取消 `ownerConnectionId` 过滤与 `stripFilter`。 |
| D4 | **一个页签模型** | 六类工作区 + 辅助页全部落到同一个 `UnifiedTab` 记录与同一套 `open/close/patch/activate/ensure` 操作上；差异只由 `kind` 描述符声明。 |
| D5 | **一个内容面** | 内容区按页签 id 保活，按页签目标解析连接；数据源只注册「渲染某一格」的渲染器，不再自带工作区框架。 |
| D6 | **一套关闭确认** | 关闭页签只有 `WorkbenchShell.requestClose(id)` 一个入口；确认策略由页签描述符声明（三选一 / 放弃确认 / 直接关），删除 `beforeClose` 与分散的页内确认。 |
| D7 | **一份持久化** | `workspace-workbench.json` 升到 v4，只保留顶层 `tabs`；删除 `workbenches[id].queryTabs` 的过渡投影，磁盘上不再存在第二份页签状态。 |
| D8 | **显式初始化** | 删除 `initialize()` 的整体重置语义；默认页签改为 `ensureTab` 的幂等补建，且只在「该连接没有任何页签」时发生。 |
| D9 | **首页有明确创建路径** | `home:<connectionId>` 为不可关闭页签，由选连接、恢复、任务入口三处 `ensureHome` 显式补建；不再依赖不生效的 `initialItems`。 |
| D10 | **失效目标是常态** | 目标连接不存在 / 未连接 / 从未打开都不是异常分支：统一走 `resolveTabTarget` 的 `missing / offline / ready` 三态渲染，不抛错。 |

---

## 2. 现状证据与问题归并

盘点已经给出事实，本节只把「为什么要这样设计」对齐到证据，避免重复调研。

| 编号 | 现状问题 | 证据 |
| --- | --- | --- |
| P1 | 运行时虽然只有一个数组，但 SQL 由外层 shell 消费，其余源直接读写同一个数组，形成两套消费方式、两层页签条。 | 盘点 §1.1（:28-45）、§1.2（:49-62）；`src/client/workspace/shell/workbench-shell.tsx:84`、`:312-322`、`:441-444`；`src/client/workspace/source/source-workspace.tsx:115-141` |
| P2 | 页签所有权多套：SQL 提到 shell，对象/AI/查询列表仍由连接侧 `setTabs`，命令/Nacos 又各自操作同一数组。 | 盘点 §8.1-1（:457-460）；`src/client/sql/workspace-bindings.tsx:91-101`、`:240-246`、`:312-314`；`src/client/nacos/workspace.tsx:342-350` |
| P3 | 初始化三套，其中命令工作区首次挂载无条件 `initialize`，会把共享数组整体重置。 | 盘点 §1.3（:64-72）、§3.4（:206-210）；`src/client/workspace/source/source-workspace.tsx:161-163`；`src/client/workspace/source/workspace-navigation.ts:36-42`、`:48-51` |
| P4 | 导航配置 `config` 是全局单例，最后渲染的容器决定全局 `fallback/beforeClose/onClose`。 | 盘点 §1.4（:77-93）；`workspace-navigation.ts:16`、`:23-34`、`:35` |
| P5 | 关闭确认四套：shell 三选一、Nacos `beforeClose`、对象页 guard、命令/知识库无确认。 | 盘点 §2.5（:134-147）、§3.5（:212-220）、§4.5（:280-286）、§5.5（:341-346）、§8.1-3（:464-467） |
| P6 | 持久化只有 SQL 页签落盘，且磁盘上还保留一份「过渡投影」`workbenches[id].queryTabs`，等于两份页签状态。 | 盘点 §2.2（:108-118）、§7.1（:427-428）；`src/host/conversation-workbench-store.ts:160-191`，投影在 `:171-180`；测试还显式断言了投影 `test/workbench-tabs.test.mjs:149-151` |
| P7 | 页签 id 作用域四套：SQL uuid+target、对象 composite+owner、命令固定 id、Nacos 业务键；命令/Nacos 无连接维度，会串页。 | 盘点 §3.1（:177-184）、§4.3（:265-270）、§4.4（:272-278）、§7.2（:430-441） |
| P8 | `ownedTabs` 按 owner 过滤，导致「页签还在、但在当前连接条里不可见」；删除连接不清理页签，各源处理不一致。 | 盘点 §5.4（:332-339）、§8.1-7（:479-482）；`source-workspace.tsx:128-131`；`workbench-shell.tsx:309-310` |
| P9 | SQL 首页页签在外部导航下不会被创建：`initialNavigation` 不执行，`showHomeFolder` 只 `setActive`。 | 盘点 §5.1（:303-314）、§9.3（:506）；`workspace-bindings.tsx:84-90`、`:226-229`；`source-workspace.tsx:110-113` |
| P10 | 内容区依赖「当前连接容器」存在：`contexts` 只为当前连接写入，渲染时用非空断言取上下文；切到从未打开过的连接会取到 `undefined`。 | `workbench-shell.tsx:335`（只为 `contextKey` 写上下文）、`:457-460`（`contexts.current.get(key)!`）；盘点 §2.4（:128-133） |
| P11 | 保活策略按数据源不同：SQL 内层/Nacos 常驻、命令 `'visited'`；页签条与内容是一体的，无法按页签统一。 | 盘点 §1.2（:62）；`src/client/sql/workspace-bindings.tsx:411`；`nacos/workspace.tsx:351`；`source-workspace.tsx:190` |
| P12 | 命令正文/Kafka 步骤/知识库草稿挂在连接容器的 pane memory 上，关页签不丢、重载必丢；恢复逻辑各源各写一套。 | 盘点 §3.2（:186-196）、§3.6（:222-228）、§6.5（:397-401）、§8.2（:497） |

**关键事实（决定迁移成本）**：v3 磁盘里只有 SQL 页签（盘点 §7.1 持久化列）。命令、Nacos、对象、知识库页签从未落盘，所以「旧数据迁移」实际只有一条链：v1/v2 连接内 `queryTabs` → v3 顶层 `tabs` → v4 统一 `tabs`。不存在需要从磁盘抢救的非 SQL 页签。

---

## 3. 目标模型

### 3.1 角色分层

```
WorkbenchShell（工作台窗口）
├── TabManager                  唯一页签管家：一份运行时列表 + 一套增删改 + 一次持久化
├── WorkspaceTabs               唯一页签条（只负责画，不懂数据源）
├── TabSurface                  内容区：按页签 id 保活，按 kind 找渲染器
├── ConnectionHost(connectionId)  无 UI 的连接宿主：目录控制器、SchemaCache、scoped bridge、会话缓存
└── LeftTree                    导航上下文：选中连接只是「新建页签的默认目标」
```

职责边界：

| 角色 | 拥有 | 不拥有 |
| --- | --- | --- |
| `TabManager` | 页签数组、active、脏态、保存句柄、打开/关闭/补建/改属性 | 任何数据源状态、任何 DOM |
| `ConnectionHost` | 目录树控制器、SchemaCache、按连接的宿主桥、**会话级草稿缓存** | 页签列表、页签条 |
| 数据源模块 | 某一 kind 的 `idOf / describe / render / closePolicy / persist` | 页签集合、导航初始化、关闭确认、落盘 |
| `WorkbenchShell` | 组合上述三者、唯一的关闭入口、唯一的保存触发 | 各数据源的正文与业务逻辑 |

### 3.2 统一页签记录

设计层数据形状（不是实现代码）：

```ts
type TabTarget = { connectionId: string; schema: string }   // 沿用现有语义
type TabKind =
  | 'home'       // 每连接首页：对象首页 / 命令总览 / Nacos 总览
  | 'sql'        // SQL 查询
  | 'object'     // 表/视图数据与结构（view: data | structure | columns | indexes）
  | 'command'    // Kafka / Redis 命令台
  | 'nacos'      // 配置 / 服务详情（view: detail | config | history | listeners）
  | 'knowledge'  // 知识库 / 经验库
  | 'queries'    // SQL 辅助：按库查询列表
  | 'ai'         // 辅助：AI 查询

type UnifiedTab = {
  id: string                 // 见 3.3，稳定且含连接维度
  kind: TabKind
  connectionId: string       // 连接只是属性；删除连接后仍保留
  target?: TabTarget         // SQL / 命令（Redis 的库）等「执行目标」类页签使用
  title: string
  dirty?: boolean            // 只由页签自己的渲染器上报
  state: Record<string, unknown>  // 各 kind 的轻量视图状态（object.view、nacos.view、sql 正文等）
}
```

**D2 依据**：SQL 页签已经证明「页签自带 target、创建后与左树无关」可行（盘点 §2.3 :120-126；`src/shared/workbench-tabs.ts:10-19`、`:38-44`；`docs/query-tab-target.md:13-18`）。本方案把这条从 SQL 推广到全部 kind，而不是再造一套。
**D4 依据**：现在三处各自实现 `describe/label/closable/dirty`（盘点 §8.2 :488-498；`workspace-bindings.tsx:415-424`、`source-workspace.tsx:191`、`nacos/workspace.tsx:356`），统一成描述符后只有一份。

### 3.3 页签 id 规则

| kind | id | 说明 / 依据 |
| --- | --- | --- |
| `home` | `home:<connectionId>` | SQL 已有该规则但生产不创建（盘点 §5.1 :312-314）；命令/Nacos 的 `home` 无连接维度（§4.1 :241-253），统一补上。 |
| `sql` | `sql:<uuid>` | 沿用（`workbench-shell.tsx:223`）。 |
| `object` | `object:<connectionId>:<schema>:<objectKind>:<name>` | 沿用（`workspace-bindings.tsx:241`），已带连接维度。 |
| `command` | `command:<connectionId>[:<contextKey>]` | 替换固定 id `query/ai/knowledge`（盘点 §3.1 :183）。Redis 的 `contextKey` 取命令库，Kafka 为空。依据：Redis 命令目标由容器当前库决定（`src/client/redis/workspace.tsx:48-49`、`:82`）。 |
| `nacos` | `nacos:<connectionId>:<base64url(namespace,group,dataId|service)>:<view>` | 替换无连接的 JSON 业务键（盘点 §4.3 :267、§4.4 :275-276）。命中同一业务键只切 `view`，不新建。 |
| `knowledge` | `knowledge:<connectionId>` | 命令侧固定 `knowledge`（§6.1 :369-372）补上连接维度；SQL 侧由本方案新增同一 kind。 |
| `queries` | `queries:<connectionId>:<schema>` | 沿用（`workspace-bindings.tsx:312-314`）。 |
| `ai` | `ai:<connectionId>` | 沿用 SQL 规则（`workspace-bindings.tsx:44`），命令侧从固定 `ai` 迁过来。 |

**D3 依据**：固定 id 的命令页签没有 owner，因此会出现在所有容器的内层条里（盘点 §3.4 :207-210）；Nacos 同理（§4.4 :275-276）。给 id 加连接维度是消除「串页」的最小充分条件。

### 3.4 管家 API（同一套增删改）

| 操作 | 语义 | 现在的对应实现（要被收敛的） |
| --- | --- | --- |
| `open(input)` | 按 id 幂等入列并激活；已存在则只激活 | `workspace-navigation.ts:19-22`，但各源还会直接 `setTabs`（P2） |
| `close(id, decision)` | 唯一关闭管线：检查 `dirty` → 按描述符弹确认 → `onClose` → 移除 | `workspace-navigation.ts:23-34` + 四套确认（P5） |
| `patch(id, patch)` | 更新标题/脏态/视图/目标；由渲染器上报 | `workspace-bindings.tsx:455-456`、`nacos/workspace.tsx:350` 的散落 `setTabs` |
| `activate(id)` | 只改 active | `workspace-navigation.ts:15` |
| `ensure(input)` | 缺失才建、存在则不动；专用于首页与默认页 | 不存在的 `initialize` 替代（P3） |
| `listByConnection(id)` | 供删除连接确认与状态行聚合 | 现在各源自己过滤（P8） |

`TabManager` 不再提供 `initialize`、`configure`、`setTabs` 这三个入口。**D8 依据**：`initialize` 会整体替换数组（`workspace-navigation.ts:36-42`），并通过 `useNavigationConfiguration` 在连接 id 变化时触发（`:48-51`），这是「命令工作区首次打开清空 SQL 页签」的根因（盘点 §1.3 :69-72）。

### 3.5 数据源描述符（只负责渲染那一格）

每个 kind 由数据源注册一份描述符，字段固定：

| 字段 | 作用 |
| --- | --- |
| `idOf(input)` | 生成/校验稳定 id（规则见 3.3） |
| `describe(tab, ctx)` | 页签头文案、连接徽标、脏点、是否可关 |
| `render(tab, ctx)` | 只渲染这一格；连接由 `ctx.connection` 给出，可能是 `undefined`（missing/offline） |
| `dirty(tab)` | 脏态来源，供统一关闭确认读 |
| `closePolicy` | `save-confirm` / `discard-confirm` / `none` |
| `persist(tab)` | 投影成 v4 持久化记录；返回 `null` 表示不落盘 |
| `retargetable` | 是否允许页签内改目标（当前只有 SQL/Redis 命令需要） |

**依据**：现在 `SourcePages` 同时承担「页签集合初始化 + 页签条 + 内容 + 状态行 + 右栏 + 浮层」，才导致每个源都要重复实现导航（盘点 §8.2）。本方案把描述符收窄到「一格」。
**注**：SQL 结果页签、Kafka 每条命令结果页签、Nacos 配置页内视图不是工作区页签（盘点 §7.3 :443-451），本方案保持它们为页内结构，不纳入 `TabManager`。

---

## 4. 六类工作区如何接入

| kind | 创建入口 | 渲染责任 | 脏态 / 关闭 | 持久化字段 |
| --- | --- | --- | --- | --- |
| **SQL 查询** | 工作台「新建查询」、连接内入口、表右键、知识条目（沿用 `openQuery`，`workbench-shell.tsx:219-226`） | `SqlWorkspaceTab`，连接取 `target.connectionId`，宿主取 `hostFor`（沿用盘点 §2.3） | 绑定条目且正文/标题/简介/标签变化才脏（`sql-workspace-tab.tsx:192-198`）；`save-confirm` | id / name / text / target / binding / bindingConnectionId / dirty |
| **Kafka** | 命令工作区任务菜单「查询」；结果「用于查询」（`source-workspace.tsx:182`、`:192`） | `KafkaQueryWorkspace`；批量步骤是页内结果页签，不升级为工作区页签 | 无页签级脏态；草稿在会话缓存，关闭不丢 → `none` | id / connectionId / kind（不落命令正文） |
| **Redis** | 同上，默认单命令台 `PING`（`redis/workspace.tsx:81`） | `DefaultManualQuery` + `RedisQueryEditor`；命令历史在会话缓存 | 同 Kafka，`none` | id / connectionId / target.database |
| **Nacos** | 任务菜单「配置管理/服务发现/操作记录」、列表双击详情（`nacos/workspace.tsx:352`、`:110-115`） | 配置/服务详情组件；页内「详情/编辑/历史/监听者」仍是页内视图 | 配置草稿与 baseline 不同 → 脏；`discard-confirm`（沿用 `nacos/workspace.tsx:353` 的文案语义） | id / connectionId / namespaceId / group / dataId/serviceName / view |
| **对象/表结构** | 左树双击、对象首页双击、右键菜单（`workspace-bindings.tsx:240-246`、`:475-478`） | `ObjectWorkspace`；`sub` 是页签状态不是新页签 | 网格 `changed/draftRows` → 脏；`discard-confirm`（`object-workspace.tsx:113-118`） | id / connectionId / schema / name / objectKind / view |
| **知识库** | 任务菜单「经验库」（命令）或新增的 SQL「知识库」任务项 | 命令连接渲染 `KnowledgeLibrary`；SQL 连接渲染现有查询条目视图（见本节末段） | 草稿在会话缓存，关闭页签不丢（盘点 §6.5 :399-401）→ `none` | id / connectionId / kind |
| *home（辅助）* | `ensureHome(connectionId)`：选连接、恢复、任务入口 | 按连接族分派：SQL→`ObjectHome`；命令→`Overview`；Nacos→总览 | 不可关闭 | id / connectionId（可由连接推导） |
| *queries（辅助）* | 左树「查询」、页内入口（`workspace-bindings.tsx:312-314`） | `QueriesPage` | `none` | id / connectionId / schema |
| *ai（辅助）* | 任务菜单「AI 查询」（`source-workspace.tsx:192`、`workspace-bindings.tsx:430`） | `AiExecutions` / `AiQueryFrame`；正文是宿主执行文档 | 未保存时是否确认 → **待定**（见 §14 Q3） | id / connectionId（正文不回写页签） |

**D-知识库**：现在知识库有两种形态：SQL 侧是「查询列表页 + 知识弹窗 + 绑定」，命令侧才是页签（盘点 §6 开头 :363-365、§7.2 :436）。本方案新增 `knowledge:<connectionId>` 这一核心 kind，两种连接用不同渲染器；SQL 侧现有 `queries` 页签保留为辅助页签，不强行合并，避免改变 SQL 现有工作流。依据：盘点 §9.7 :511 指出 SQL 侧没有独立知识库页签，需求若要求统一，只能新增 kind，不能假装它已存在。

---

## 5. 连接解绑后的行为矩阵

统一语义：**页签的 `connectionId/target` 是快照；左树选中连接只影响「新建页签的默认目标」和「首页补建」，绝不改写已存在页签。**（D2）

| 场景 | SQL | Kafka | Redis | Nacos | 对象/表结构 | 知识库 | 理由 / 依据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **切连接（左树选中）** | 不改写任何页签；激活该连接的 `home`（缺失则 `ensureHome` 补建） | 同左 | 同左 | 同左 | 同左 | 同左 | 现有 `pick` 只改 active 连接并注释「切换保留草稿与运行」（`database-workspace.tsx:525-531`）；SQL 已规定切连接不影响页签目标（盘点 §2.4 :128-133、`docs/query-tab-target.md:13-18`）。**本方案新增**：点连接后激活该连接 home，既避免「点了 B 还在看 A」的现状困惑，也让首页有稳定的创建/落地路径。 |
| **切到从未打开过的连接** | 页签若指向它，内容照常渲染；目录/缓存按需创建 | 同左 | 同左 | 同左 | 同左 | 同左 | `workspaceHostFor` 已支持按任意 connection id 建 scoped bridge（`workbench-shell.tsx:302-308`）；本方案去掉「必须先有连接容器」的依赖与 `contexts.current.get(key)!`（`:335`、`:457-460`），这是 P10 的修复点。 |
| **断开连接** | 页签保留，正文保留；执行禁用；内容区显示「目标未连接 + 连接」提示 | 同左 | 同左 | 编辑保留，读取显示离线占位；不发请求 | 数据区显示离线占位；本地未保存草稿保留 | 列表保留缓存；编辑禁用 | 复用 SQL 现有 offline 三态（`resolveTabTarget` `workbench-tabs.ts:38-44`；`workbench-shell.tsx:445-453`），其余源按同一状态机渲染。 |
| **重连（generation 变化）** | 页签 id 不变；执行身份含 generation，旧结果判陈旧；正文保留 | 同左 | 同左 | 重新拉当前视图；草稿保留（若页签未被淘汰） | 重新拉数据；草稿保留 | 重新拉列表；草稿保留 | `tabRunIdentity` 已把连接代次纳入身份（`workbench-tabs.ts:50-52`）；Kafka 已按 generation 标陈旧（`kafka/query-workspace.tsx:93`）。 |
| **重启恢复** | 恢复全部字段；结果不恢复 | 恢复页签身份；正文不恢复（会话缓存） | 同 Kafka；Redis 历史不恢复 | 恢复页签身份与当前视图；草稿不恢复 | 恢复页签身份与 `view`；数据重载、草稿不恢复 | 恢复页签身份；已保存条目从宿主重载，草稿不恢复 | 现状：只有 SQL 落盘（盘点 §2.7 :162-171、§3.6、§4.6、§5.6）。本方案把「身份」统一落盘，「正文」按敏感性分级（见 §7）。 |
| **删除连接** | 页签保留，目标标 missing，可复制/另存 | 页签保留，标 missing，只可关闭 | 同左 | 同左 | 同左 | 同左 | SQL 现状就是保留（盘点 §2.6 :160、`conversation-workbench-store.ts:168-170`）；其余源现在「不清理也不可达」（§8.1-7）。统一成「一律保留 + 统一 missing 渲染」，消除按源清理的不一致。 |

**D10 依据**：`resolveTabTarget` 已把 missing 定义为正常返回值而不是异常（`workbench-tabs.ts:38-44`），SQL 也已有 missing 文案与复制兜底（`workbench-shell.tsx:445-453`）。把它提升为全局契约，才能同时满足「切到没打开过的连接不报错崩」。

---

## 6. 关闭确认统一成一套

### 6.1 唯一入口

```
WorkspaceTabs.onClose(id)
  → WorkbenchShell.requestClose(id)
  → TabManager.close(id)
      → 读 tab.dirty + kind 描述符 closePolicy
      → save-confirm：取消 / 不保存关闭 / 保存并关闭（有保存句柄才出现第三键）
      → discard-confirm：取消 / 放弃并关闭
      → none：直接关闭
      → onClose(tab) 只清理该页签自己的临时态；连接级会话缓存（命令正文/知识库草稿）保留
```

### 6.2 策略矩阵

| kind | dirty 来源 | 策略 | 依据 |
| --- | --- | --- | --- |
| SQL（有绑定） | 正文/标题/简介/标签与已保存版本不同 | `save-confirm` 三选一 | 现状唯一完整实现（`workbench-shell.tsx:201-205`、`:487-493`；`sql-workspace-tab.tsx:259-263`） |
| SQL（无绑定） | 正文已 500ms 落盘，无未保存语义 | `none` | `sql-workspace-tab.tsx:192-198` 只在有 binding 时上报脏 |
| 对象 | `changed / draftRows` | `discard-confirm` | `object-workspace.tsx:113-118` |
| Nacos | 配置草稿 ≠ baseline | `discard-confirm` | `nacos/workspace.tsx:353` |
| 命令 / 知识库 / 首页 / 查询列表 | 关闭不销毁草稿（会话缓存） | `none` | 命令/知识库关闭不丢草稿（盘点 §3.5 :218-220、§6.5 :399-401） |
| AI | 宿主文档自动保存；失败态是否拦 → 待定 | `none`（暂定） | 现状只在 `beforeunload`/删连接时守（盘点 §3.5 :218-220） |

### 6.3 要删除的旧通道

| 旧通道 | 位置 | 处理 |
| --- | --- | --- |
| `NavigationConfig.beforeClose/onClose` | `workspace-navigation.ts:9-10` | 删除；关闭策略回到页签描述符 |
| `pages.requestClose` 的源内分支 | `source-workspace.tsx:48`、`workspace-bindings.tsx:414` | 只保留统一入口 |
| Nacos `beforeClose` | `nacos/workspace.tsx:353` | 改由描述符 `closePolicy` + `dirty` 上报 |
| 对象 `useNavigationGuard('close-page')` | `object-workspace.tsx:117`；`workbench-shell.tsx:197-200` | 页签关闭不再走 guard，走 tab dirty |
| 命令/知识库无确认 | `source-workspace.tsx:188-218` | 保持 `none`，但纳入同一矩阵，不再算「缺失」 |

**导航 guard 保留的职责**：删除连接时的编辑器级脏数据（AI 文档、Redis Key 编辑）与 `beforeunload`（`navigation-guard.ts:10-17`、`:19-25`；盘点 §4.5 :284-285）。页签级关闭不再使用它。**依据**：这两类状态不属于页签记录，无法由 `tab.dirty` 表达。

---

## 7. 持久化：只留一份真相

### 7.1 v4 布局

```json
{
  "version": 4,
  "workbenches": {
    "<connectionId>": { "schema": "shop", "aiDocument": {}, "visibleSchemas": [], "sharedQuery": {} }
  },
  "tabs": [
    { "id": "home:c1", "kind": "home", "connectionId": "c1", "title": "总览", "state": {} },
    { "id": "sql:uuid", "kind": "sql", "connectionId": "c1", "target": { "connectionId": "c1", "schema": "shop" }, "title": "SQL-1", "state": { "text": "SELECT 1" }, "dirty": true },
    { "id": "object:c1:shop:table:orders", "kind": "object", "connectionId": "c1", "title": "shop.orders", "state": { "schema": "shop", "name": "orders", "objectKind": "table", "view": "structure" } },
    { "id": "command:c1", "kind": "command", "connectionId": "c1", "title": "命令台", "state": {} },
    { "id": "nacos:c1:...", "kind": "nacos", "connectionId": "c1", "title": "app.yaml", "state": { "namespaceId": "", "group": "DEFAULT_GROUP", "dataId": "app.yaml", "view": "detail" } },
    { "id": "knowledge:c1", "kind": "knowledge", "connectionId": "c1", "title": "知识库", "state": {} }
  ],
  "activeTabId": "sql:uuid"
}
```

约束：

1. `workbenches` 里**不得**出现 `queryTabs` / `activeTabId`（`src/shared/workbench.ts:61-62` 的字段删除）。
2. `tabs` 是唯一页签集合；运行时、快照、磁盘三处同一形状。
3. 页签记录不存执行结果、不存保存句柄、不存组件引用。

SQL 页签额外持久化 `dirty`：现状重启后脏标记丢失，绑定条目的页签会「看起来已保存」（盘点 §2.7 :169）。持久化后恢复出的页签仍显示未保存点，关闭时继续走三选一；这是对现状缺口的修补，不改变保存语义。

**D7 依据**：当前 `save()` 在写顶层 `tabs` 的同时，又按连接反写 `workbenches[id].queryTabs`（`conversation-workbench-store.ts:171-180`），测试还固化了这一行为（`test/workbench-tabs.test.mjs:149-151`）。这与「磁盘上不能同时存在两份页签状态」直接冲突，必须在 v4 删除。

### 7.2 运行时也只有一份

现状有两层客户端副本：`DatabaseWorkspace.workbenchTabs`（服务端快照镜像）与 `WorkbenchShell.workbenchTabs`（seed 后自治），中间靠 1500ms 静默窗口做冲突判断（`database-workspace.tsx:144-153`、`:193-202`；`workbench-shell.tsx:93-115`）。

目标：

- `TabManager` 是**唯一**客户端状态；`DatabaseWorkspace` 降级为传输层：首次下发初始布局、接收保存回执、转发外部更新。
- 结构变更（open/close/activate/retarget）立即保存；只有正文编辑走 500ms 合并（消除「输入后 500ms 内刷新丢最后一笔」的现状，盘点 §2.7 :168）。
- 保存回执只用于裁剪/纠错（沿用整份替换语义，`connection-service.ts:390-403`），不再回灌成第二份状态。

### 7.3 多窗口

| 情况 | 行为 |
| --- | --- |
| 只有本窗口在改 | 正常保存，`tabsRevision` 递增 |
| 另一窗口改了、本窗口无未存改动 | 接受远端快照并整体替换 |
| 另一窗口改了、本窗口有未存改动 | 保留本地，继续保存（后写者胜），提示「页签已在另一窗口更新」 |
| 远端删除连接 | 页签保留为 missing，与 §5 一致 |

**依据**：现状用「最近本地保存时刻 > 1500ms」猜（`database-workspace.tsx:197`），无法区分「本地待存」与「远端更新」。具体提示文案与冲突 UI 标 **待定**（见 §14 Q2）。

### 7.4 迁移链

| 来源 | 处理 | 依据 |
| --- | --- | --- |
| v1 / v2（页签挂在 `workbench.queryTabs`） | 沿用现有 `migrateLegacyWorkbenchTabs`：目标取原连接 + 该连接保存时的库，转到顶层；再打 `kind: 'sql'` | `src/shared/workbench-tabs.ts:97-115`；`conversation-workbench-store.ts:119-128`；测试 T-4 `test/workbench-tabs.test.mjs:54-78` |
| v3（顶层只有 SQL 页签） | 逐条补 `kind: 'sql'`，`name/sql/target/binding/bindingConnectionId` 原样搬到 `title/state`；删除 `workbenches[*].queryTabs` | 盘点 §2.2：v3 顶层只有 SQL；当前类型 `PersistedWorkbenchTab`（`workbench-tabs.ts:10-19`） |
| 非 SQL 页签 | **无需迁移**：从未落盘（盘点 §7.1 持久化列），升级后按需创建 | 盘点 §3.6、§4.6、§5.6、§6.6 |
| 写回 | 首次写 v4 前复制 `.v3.bak`；读失败沿用 `.corrupt.bak` 自愈语义 | 现有 `#backupVersion`（`conversation-workbench-store.ts:193-201`）、16MB 上限（`:144`） |
| 幂等 | 连续读两次 v3 得到同一结果；保存一次后磁盘只有 v4 单份 | 迁移测试新增断言：`workbenches.*.queryTabs === undefined` |

**旧客户端兼容**：当前 v3 客户端本来就从快照顶层 `tabs` 读取（`database-workspace.tsx:195-202`），且只认 `kind === 'sql'`（`workbench-shell.tsx:106-112`）。删除过渡投影后，未刷新的旧窗口仍能读到 SQL 页签、忽略新 kind，不会白屏。**依据**：过渡投影的注释写明它是给「尚未切到新读取路径的客户端」的兼容层（`conversation-workbench-store.ts:171`），而 v3 读取路径已经在用顶层 tabs。

### 7.5 数量与体积上限

现状 `WORKBENCH_TAB_MAX = 24`，且保存时无差别裁剪（`workbench-tabs.ts:26-27`、`:78-89`）。统一后 24 会把对象/Nacos 页签静默裁掉。

设计：

- 总量上限与分 kind 配额分开；SQL 维持 24，其余 kind 按「每连接固定条数 + 全局余量」控制。
- 总量具体数值 **待定**：需要按 v4 文件大小与保活内存实测（现状只有 16MB 文件上限，`:144`）。
- 超限时的行为：拒绝新增并提示，不再静默裁剪已存在页签。**依据**：盘点 §9.5 :508 指出「保存回执会裁剪，运行时数组是否立即回灌未验证」，静默裁剪会让用户以为页签丢了。

---

## 8. 两种消费方式怎么并成一套

### 8.1 现状结构

```
WorkbenchShell
├── 外层 WorkspaceTabs（只画 kind==='sql'）            workbench-shell.tsx:441-444
└── RetainedWorkspaces（scope = 活跃 SQL 页签的 owner）
    └── ConnectionContent（每个连接一个完整工作区）
        └── SourceWorkspace / WorkspaceFrame
            ├── 内层 WorkspaceTabs（ownedTabs 过滤）    source-workspace.tsx:115-141
            ├── pages.content / keepMounted             sql:411 / nacos:351 / 命令:'visited'
            └── pages.status / side / taskActions
```

### 8.2 目标结构

```
WorkbenchShell
├── 左树（导航上下文：选中连接 = 新建默认目标）
├── WorkspaceTabs（唯一一条，全部 kind，无 owner 过滤）
├── TabSurface
│   └── 每个页签一个保活面板（key = tab.id）
│       └── 渲染器(tab) ← 数据源只提供这一格
├── 状态行（取活跃页签目标 + 该页签最近结果摘要）
├── 右栏 dock（取活跃页签目标；目标与当前连接无关时按目标取）
└── ConnectionHost（每连接一个，无 UI）
    ├── useSqlCatalogController / SchemaCache
    ├── scoped bridge（hostFor）
    └── 会话缓存（命令正文、Kafka 步骤、Redis 历史、知识库草稿）
```

### 8.3 关键合并点

| 合并点 | 做法 | 依据 |
| --- | --- | --- |
| 页签条 | 删外层/内层两层，只保留 shell 一条；`ownerConnectionId` 过滤、`stripFilter` 全部删除 | 盘点 §1.2 :49-62、§5.4 :332-339；`source-workspace.tsx:128-131`；`workspace-bindings.tsx:412-414` |
| 内容可见性 | 不再由「活跃 SQL 页签 owner」驱动整个连接容器（`visibleScope`），改为逐页签渲染；未激活页签按保活策略隐藏 | `workbench-shell.tsx:324-333`、`:457-460` |
| 保活 | `keepMounted` 从数据源级改为页签级；沿用 32MB/20 面板预算（`retained-workspace.tsx:29-45`），scope 从连接 id 改为 tab id | 盘点 §1.2 :62、§3.7 :236 |
| 状态行 | 取活跃页签的 target/标题/结果摘要；结果摘要按 tab id 存 | SQL 已有单页签状态表（`workspace-bindings.tsx:104-105`、`:466-473`） |
| 右栏 | `WorkspaceDetailDock` 的连接/库改为活跃页签目标；目标缺失时才隐藏 | `workspace-bindings.tsx:438`；盘点 §8.2 :233-234 |
| 会话缓存 | 命令正文、Kafka 步骤、Redis 历史、知识库草稿挂到 `ConnectionHost`，键为 `(connectionId, kind[, contextKey])`；关页签不丢、重载即丢 | 现状 pane memory 按连接容器存（盘点 §3.2 :190-196）、知识库 hook 挂在命令工作区（§6.5 :399-401） |
| AI 文档 | 继续按连接存宿主执行文档，不进 v4 页签记录 | 盘点 §3.6 :227；`use-execution-document.ts:82-132` |

**D5 依据**：现在内容渲染必须先在 `contexts` 里存在该连接的上下文（`workbench-shell.tsx:335`），而 `RetainedWorkspaces` 的 scope 来自活跃 SQL 页签 owner（`:333`）。这既是 P10 崩溃点的来源，也是「页签必须依附连接容器」的根源。改成逐页签渲染后，页签与容器彻底解耦。

---

## 9. 必须绕开的四个已知坑

### 9.1 磁盘上不能同时存在两份页签状态

- **根因**：v3 保存时既有顶层 `tabs`，又按目标连接反写 `workbenches[id].queryTabs`（`conversation-workbench-store.ts:171-180`）；读取时 `stripLegacyTabs` 再删一次（`:17-21`、`:120-121`）。测试把投影当成契约（`test/workbench-tabs.test.mjs:149-151`）。
- **对策**：
  1. v4 写盘只写顶层 `tabs`；`workbenches` 的 `queryTabs/activeTabId` 字段删除。
  2. 迁移函数只读旧字段，写完即不再保留。
  3. 客户端只保留一个 `TabManager`，删除 `DatabaseWorkspace` 的镜像状态与 1500ms 静默判断。
- **验证**：迁移测试断言磁盘 `workbenches.*.queryTabs === undefined`；连续保存两次后文件里只有一个 `tabs`；`grep -c '"queryTabs"' 落盘文件` 为 0（迁移前 `.bak` 除外）。

### 9.2 命令型工作区第一次打开不能重置共享页签

- **根因**：`CommandWorkspace` 挂载即 `useNavigationConfiguration(...DEFAULT_COMMAND_TABS..., connection.id)`（`source-workspace.tsx:161-163`），内部 `initialize()` 把整个数组替换成默认集合（`workspace-navigation.ts:36-42`、`:48-51`）。随后 shell 的 500ms 保存只收集 SQL 页签，会把空数组回写（`workbench-shell.tsx:104-115`；盘点 §1.3 :69-72）。
- **对策**：
  1. 删除 `initialize/configure`；命令源不再声明默认集合。
  2. 默认页签改由 shell 的 `ensureConnectionDefaults(connection)` 一次补建：**仅当该连接没有任何页签记录时**执行，使用 `ensure/open`，绝不全量替换。
  3. 命令/知识库页签关闭后不会被自动复活（home 不可关，因此「该连接有页签」即可判定不需要补建）。
- **验证**：回归用例——先开 SQL 页签，再首次打开 Kafka/Redis 连接，断言 SQL 页签仍在且落盘未变；关闭命令页签后重启，断言不被自动重建。

### 9.3 页签切到没打开过的连接不能报错崩

- **根因**：`contexts` 只为当前选中连接写入（`workbench-shell.tsx:335`），内容区用 `contexts.current.get(key)!` 取值（`:457-460`）。当活跃页签目标是从未选中过的连接时，`key` 无对应上下文，解引用直接抛错。
- **对策**：
  1. 内容渲染改为「按页签解析」：`resolveTabTarget(tab.target, connections)` 三态 + `hostFor(connectionId)` 惰性建宿主，不依赖连接容器是否存在。
  2. 所有取上下文的地方返回 `undefined` 时渲染占位（missing：目标已删除；offline：连接按钮；ready 但未挂载：正常渲染，目录懒加载）。
  3. 禁止非空断言取连接上下文，作为代码审查项。
- **验证**：新增用例——构造 `activeTabId` 指向连接 B 的 SQL 页签、左树停在 A、B 从未被选中，断言页面正常渲染且无异常；删除 B 后断言显示「目标已删除」并可复制正文。

### 9.4 首页页签必须有明确的创建路径

- **根因**：SQL 的 home 只存在于 `initialNavigation`（`workspace-bindings.tsx:84-90`），生产走 `ExternalComposedWorkspace` 只 `configure` 不 `initialize`（`source-workspace.tsx:110-113`）；`showHomeFolder` 只 `setActive(homeTabId)`，不补建（`workspace-bindings.tsx:226-229`）。Nacos `initialItems: [{id:'home'}]` 同样不生效（`nacos/workspace.tsx:351`；盘点 §4.1 :253、§9.3 :506）。
- **对策**：
  1. `ensureHome(connectionId)` 是唯一创建入口：左树选中连接时、恢复后发现该连接无页签时、任务栏「首页」动作时调用。
  2. `home:<connectionId>` 不可关闭（沿用现有 `closable: false`，`workspace-bindings.tsx:421`、`nacos/workspace.tsx:356`），因此每个已打开过的连接都有确定的落地页。
  3. `showHomeFolder` 等入口只允许「激活已存在页签」，不再假设页签存在；缺页签时先 `ensureHome`。
- **验证**：新建连接后首次进入、重启后恢复、关掉全部可关页签后，三种路径都能得到 home 页签并有内容。

---

## 10. 迁移与实施顺序（先模型后 UI，小步可回滚）

> 按用户规则：先测试后实现、每步可构建、每步可回滚；不引入长期 feature flag，按 kind 分批切换。

| 阶段 | 内容 | 完成判据（pass/fail） |
| --- | --- | --- |
| **0. 模型与迁移** | `UnifiedTab` 类型、id 规则纯函数、v4 sanitize、v3→v4 迁移、单份写盘 | 新增纯函数测试全绿；迁移测试断言无 `queryTabs`；宿主读写往返一致；构建通过 |
| **1. 管家与一条页签条** | `TabManager` 接管 shell；删除 `initialize/configure`；SQL + home 先迁入；单条页签条 | 既有 `workbench-tabs`、`database-workbench`、`sql-*`、`execution-target` 全绿；混合工作区（SQL + 命令）不重置（9.2 用例） |
| **2. 连接宿主化** | `ConnectionHost` 按需创建；内容逐页签渲染；去掉 `contexts.current.get(key)!` | 未打开连接用例（9.3）通过；SQL 页面结构与现状一致（截图比对） |
| **3. 对象 / queries / ai** | 对象页签改为 `patch` 上报 `view/dirty`；关闭走统一确认 | 对象关闭确认、`view` 恢复、删除连接 missing 用例通过 |
| **4. 命令（Kafka/Redis）** | id 加连接；删除默认集合初始化；草稿进 `ConnectionHost` 会话缓存 | 首次打开不重置、切连接不串页、关页签草稿仍在 |
| **5. Nacos** | id 加连接；dirty 上报；页内视图持久化 | 同一配置在两个连接各自独立页签；关闭确认生效；重启恢复身份 |
| **6. 知识库** | 新增 `knowledge` kind；SQL/命令两种渲染器；SQL 任务入口 | 两种连接都能打开、关闭不丢草稿、重启恢复页签 |
| **7. 收口** | 删旧字段/旧入口/过渡投影；文档与审计同步 | §12 的 grep 清单全部为 0；四闸门（构建/lint/测试/安全扫描）通过 |

每阶段结束必须产出可运行信号：测试套件退出码、构建退出码、必要时截图比对（页面结构变化阶段）。

---

## 11. 测试计划（设计层）

| 编号 | 用例 | 断言 | 类型 |
| --- | --- | --- | --- |
| U-1 | 管家增删改 | 同 id `open` 幂等；`close` 只移除一条；`activate` 不影响列表 | 纯函数 |
| U-2 | 六类 id 规则 | 同对象/同配置/同命令重复打开命中同一 id；不同连接不命中 | 纯函数 |
| U-3 | v3→v4 迁移 | SQL 页签补 `kind`；`activeTabId` 保留；磁盘无 `queryTabs`；重复读幂等 | 存储 |
| U-4 | 裁剪 | 非法 kind/超长字段丢弃或截断；不因某类页签多而裁掉其他类 | 存储 |
| R-1 | 命令首开不重置 | 先开 SQL 再首次进 Kafka/Redis，SQL 页签与落盘不变 | 运行时回归 |
| R-2 | 未打开连接 | 活跃页签指向从未选中的连接，正常渲染；删除连接显示 missing 且不抛错 | 运行时 |
| R-3 | 首页创建 | 新连接、恢复、关闭全部可关页签三条路径都有 home | 运行时 |
| R-4 | 关闭确认矩阵 | SQL 绑定脏→三选一；对象/Nacos→放弃确认；命令/知识库→直接关 | 运行时 |
| R-5 | 切连接 | 页签目标不被改写；点连接激活该连接 home（缺失则补建） | 运行时 |
| R-6 | 断开/重连 | 旧结果判陈旧；草稿保留；执行按钮禁用/恢复 | 运行时 |
| R-7 | 重启恢复 | 顺序与 active 恢复；结果/脏态按 §7 规则 | 运行时 |
| R-8 | 保活 | 页签切换后正文/草稿不丢；超预算淘汰只释放结果，不释放草稿 | 运行时 |

回归清单：`workbench-tabs`、`workspace-navigation-isolation`、`conversation-workbench-store`、`database-workbench`、`sql-query-tabs`、`manual-sql*`、`execution-target`、`kafka-*`、`redis-*`、`nacos*`、`knowledge-*`、`architecture-consistency`。

---

## 12. 删除与收口清单（grep 可验证）

| 符号 / 路径 | 位置 | 处理 |
| --- | --- | --- |
| `initialize` / `useNavigationConfiguration` | `workspace-navigation.ts:36-42`、`:48-51`；`source-workspace.tsx:161-163` | 删除 |
| `NavigationConfig.beforeClose/onClose`、全局 `config` | `workspace-navigation.ts:5-10`、`:16`、`:35` | 删除 |
| `ownerConnectionId` 过滤 | `source-workspace.tsx:128-131` | 删除 |
| `stripFilter` | `source-workspace.tsx:46`、`workspace-bindings.tsx:412-414` | 删除 |
| 源侧 `setTabs` 改页签集合 | `workspace-bindings.tsx:91-101`、`:240-246`、`:312-314`；`nacos/workspace.tsx:342-350` | 改为 `TabManager.patch/ensure` |
| `workbenches[*].queryTabs/activeTabId` 写入 | `conversation-workbench-store.ts:171-180` | 删除 |
| `ConnectionWorkbench.queryTabs/activeTabId` | `src/shared/workbench.ts:61-62` | 删除（迁移读取单独保留） |
| 非空断言取连接上下文 | `workbench-shell.tsx:457-460` | 删除 |
| 投影断言 | `test/workbench-tabs.test.mjs:149-151` | 改为「磁盘无第二份」断言 |
| `keepMounted`（数据源级） | `workspace-bindings.tsx:411`、`nacos/workspace.tsx:351`、`source-workspace.tsx:190` | 收敛为页签级策略 |

---

## 13. 风险与取舍

| 风险 | 影响 | 处置 |
| --- | --- | --- |
| 六类同时改造面过大 | 回归面广、难以定位 | 按 §10 分 kind 切换；每阶段四闸门 |
| 页签级保活导致内存上涨 | 挂载面板数增加 | 沿用 32MB/20 面板预算（`retained-workspace.tsx:39-44`），超限淘汰结果、保留草稿；上限数值压测后定 |
| v4 文件增大（对象/Nacos 身份入盘） | 读写变慢、16MB 上限 | 身份字段截断；正文仍按 §7.1 分级；实测后定总量上限 |
| 多窗口冲突 | 页签被后写者覆盖 | `tabsRevision` + 本地未存判定；冲突提示待定 |
| 旧窗口与新宿主混用 | 行为不一致 | v3 客户端本就只读顶层 `tabs` 且只认 SQL，删除投影不会白屏（§7.4） |
| 命令正文不落盘 | 重载后命令台为空 | 与现状一致（盘点 §3.6），Redis 历史/命令正文属于敏感输入，不在没有凭证判定前入盘 |

---

## 14. 待定项（缺什么，为什么不能拍板）

| # | 待定内容 | 缺什么 |
| --- | --- | --- |
| Q1 | 统一后页签总量上限与分 kind 配额的具体数值 | 缺 v4 文件大小与保活内存的实测数据；现状只有 SQL 的 24（`workbench-tabs.ts:26-27`）和 16MB 文件上限 |
| Q2 | 多窗口冲突的提示形态与优先级（本地优先 / 远端优先 / 手动合并） | 缺产品裁决；现状只有 1500ms 静默猜测（`database-workspace.tsx:197`），无冲突 UI |
| Q3 | AI 文档有未保存修改时，关闭页签是否确认 | 缺产品裁决；现状仅 `beforeunload`/删连接守卫（盘点 §3.5 :218-220），页签关闭不拦 |
| Q4 | 宿主关闭侧边栏/整个工作台时是否卸载正文、是否需要 `close-workspace` 确认 | 仓库内未追到调用方（盘点 §4.5 :285-286、§9.4 :507），超出本仓库可验证范围 |
| Q5 | Kafka「每条命令一个结果页签」是否要升级为工作区页签 | 现状明确是页内页签（盘点 §7.3 :443-451）；若升级会改变结果归属与持久化，缺产品裁决 |
| Q6 | 命令正文（Kafka/Redis）是否落盘 | 缺凭证判定覆盖范围；现有仅对 AI 文档做 Redis 凭证清洗（`conversation-workbench-store.ts:38-42`），不足以覆盖命令台全部输入 |
| Q7 | 页签被淘汰后各数据源用 `executionId` 补取结果是否全覆盖 | 盘点 §9.6 :509 明确未逐一验证；需逐源实测后再决定统一补取策略 |
| Q8 | SQL 连接是否默认创建知识库页签 | 缺产品裁决；当前 SQL 无知识库页签（盘点 §9.7 :511），本方案默认按需创建、不默认打开 |
| Q9 | 连接被删除后是否提供「批量关闭该连接全部页签」入口 | 现状无此入口（盘点 §4.7 :297）；本方案先统一保留 + missing，批量关闭属增量体验，缺交互裁决 |
| Q10 | `home` 是否需要允许用户关闭 | 本方案定为不可关闭（现状 SQL/Nacos 的 home 也不可关：`workspace-bindings.tsx:421`、`nacos/workspace.tsx:356`）；若产品要求可关，需要补充恢复路径 |

---

## 15. 不做什么

- 不把 SQL 多语句结果页签、Kafka 命令结果页签、Nacos 配置页内视图并入工作区页签（盘点 §7.3）。
- 不保留任何数据源自持的页签数组或页签条。
- 不引入第二个持久化文件，也不在 `workbenches` 里保留页签副本。
- 不为关闭确认保留多套对话框；确认文案可不同，通道只有一条。
- 不在本设计中处理「页签分组/拖拽排序/固定页签」等新交互；排序沿用列表顺序。
