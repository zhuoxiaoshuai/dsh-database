# 统一页签方案 A：页签即工单

> 日期：2026-12-01
> 范围：SQL 查询、Kafka、Redis、Nacos、对象/表结构、知识库（经验库）六类工作区页签。
> 性质：只写设计，不改产品源码、不写实现代码。
> 输入：`docs/tab-behavior-research-2026-12-01.md`（下称「盘点」，引用格式 `盘点:行号`）。
> 取向：页签是一张工单，只记「去哪儿、看什么」；内容、草稿、结果、脏态全部外置，由工作台按工单统一派发。

---

## 0. 结论摘要

1. 引入唯一的 **工单模型 `TabTicket`**：`surface + target + view + link`，不含正文、脏态、结果、保存句柄。
2. 引入唯一的 **`TabStore`**（页签集合与当前页签）和唯一的 **`TabHost`**（页签条 + 内容派发）。各数据源从「自己画页签、自己管导航」降级为「注册渲染器」。
3. 取消 `useWorkspaceNavigation` 的全局单例配置与 `initialize` 重置，从根上消除「命令工作区首开清空共享页签」（盘点:64-75、:502-504）。
4. 关闭确认收敛为 **一条 `requestClose(ticket)` 管线 + 一份脏态登记表 + 一套对话框**，按「是否可保存」分按钮，而不是按数据源写四套。
5. 持久化只保留 **一个顶层 `tickets` 数组**，删除宿主对 `workbench.queryTabs` 的过渡反写（盘点:469-470；`conversation-workbench-store.ts:171-180`），磁盘上不再有两份页签状态。
6. 六个已知问题逐条给出规避点，见 §10。

---

## 1. 设计前提与不变量

### 1.1 一句话模型

> 页签 = 工单（去哪儿、看什么）；内容 = 文档（正文、草稿、结果）；渲染 = 派发（谁接单谁渲染）。

### 1.2 三条不变量

| 编号 | 不变量 | 说明 |
| --- | --- | --- |
| I-1 | 页签不持有内容与状态 | `TabTicket` 字段只描述路由，出现 `sql`/`dirty`/`text`/`result` 即为违规 |
| I-2 | 路由只由工单决定，不由当前连接容器决定 | 内容渲染必须读 `ticket.target`，不得读「当前左树连接」或「当前容器 prop」 |
| I-3 | 页签集合只有一个所有者、一个写入者 | 运行时只有 `TabStore`；落盘只有 `TabStore` 的保存管线 |

**依据**：现状恰好三条都不成立——页签对象内嵌正文与脏态（`sql/workspace-bindings.tsx:34-40`；盘点:112-118）；命令/Nacos 内容按渲染容器的 `connection` 解释（盘点:198-203、:265-270）；页签所有权分裂为「shell 持有 SQL、其余各源直写同一数组」（盘点:457-460）。**这是本方案要收口的根因。**

---

## 2. 现状中驱动设计的事实（仅列与决策相关者）

| 事实 | 依据 |
| --- | --- |
| 运行时只有一个共享数组，但有两层页签条 | 盘点:26-62；`workbench-shell.tsx:84`、`source-workspace.tsx:115-141` |
| 只有 SQL 页签落盘，其余全在内存 | 盘点:10-11、:222-228、:288-292、:348-351、:403-407 |
| 导航配置与关闭策略是全局单例，后渲染者覆盖前者 | 盘点:77-93；`workspace-navigation.ts:16-35` |
| 关闭确认有四套 | 盘点:464-467；`workbench-shell.tsx:191-207`、`nacos/workspace.tsx:353`、`object-workspace.tsx:113-118`、`source-workspace.tsx:188-218` |
| 命令工作区首挂会 `initialize` 重置整个共享数组 | 盘点:64-75、:207-210、:502-504；`source-workspace.tsx:161-163` |
| 内容可见范围只认「活跃 SQL 页签的连接」，其余回落左树 | 盘点:127-132；`workbench-shell.tsx:324-333` |
| 删除连接后清理不一致 | 盘点:441、:479-482 |

---

## 3. 统一工单模型

### 3.1 `TabTicket` 字段（设计级模式，不是实现代码）

| 字段 | 必填 | 含义 | 取值 |
| --- | --- | --- | --- |
| `id` | 是 | 工单身份 | 见 §3.3 的 id 策略 |
| `surface` | 是 | 由哪类渲染器接单 | `sql` / `kafka` / `redis` / `nacos` / `object` / `knowledge` |
| `target` | 是 | 去哪儿 | `{ connectionId }` + 可选路由字段（见 §3.2） |
| `view` | 是 | 看什么 | 渲染器内视图名（查询/总览/数据/结构/详情/编辑…） |
| `link` | 否 | 关联业务键 | 例：知识库条目 `entryId` |
| `titleHint` | 否 | 恢复期的兜底标题 | 仅用于首帧显示，权威标题由渲染器/文档回填 |

**明确不在这里的字段**：正文、草稿、滚动位置、执行结果、`dirty`、`savedExperience`、`contentEpoch`、保存句柄、版本号、缓存标题。

**依据（D-01）**：现状把上述字段放在页签对象里——`sql`/`dirty`/`savedExperience`/`contentEpoch`/`binding` 见 `sql/workspace-bindings.tsx:34-40`，Nacos 用 `kind` 兼作视图（`nacos/workspace.tsx:32`、:356）。把它们拆到 `view`/文档层后才能满足 I-1。
**后果**：需要一个文档存储层（§3.4）。这是本方案最大的结构性成本，换来六类页签共用一套生命周期。

### 3.2 六类工单的落表

| 类别 | `surface` | `target` 路由字段 | `view` 取值 | 内容归属（文档层） | 依据 |
| --- | --- | --- | --- | --- | --- |
| SQL 查询 | `sql` | `connectionId`, `schema` | `query` | SQL 文档：正文、绑定版本、保存句柄 | `shared/workbench-tabs.ts:8`、`:38-44`；盘点:120-125 |
| 对象/表结构 | `object` | `connectionId`, `schema`, `objectKind`, `name` | `data`/`structure`/`columns`/`indexes` | 对象页组件态：网格草稿、筛选、分页 | `workspace-bindings.tsx:240-246`、:455；盘点:308-311 |
| Kafka | `kafka` | `connectionId` | `overview`/`query`/`ai`/`knowledge` | 命令文档：正文、步骤、结果引用 | 盘点:177-196 |
| Redis | `redis` | `connectionId` | 同上 | 命令文档：正文、历史 | 盘点:175、:191-193 |
| Nacos | `nacos` | `connectionId`, `namespaceId`, `group`, `dataId`/`serviceName` | `detail`/`edit`/`history`/`listeners`/`home`/`activity` | Nacos 草稿：编辑内容、baseline、diff | `nacos/workspace.tsx:32`、:344-350；盘点:247-263 |
| 知识库（经验库） | `knowledge` | `connectionId` | `library` | 条目在宿主知识库，草稿在文档层 | 盘点:365-382 |

三个显式说明：

- **Kafka 与 Redis 分开成两个 `surface`**，而不是一个 `command`。理由：它们共享 `CommandWorkspace` 外壳，但渲染器、执行通道、页内结果形态不同（盘点:175）。用 `surface` 区分后，派发器按模块取渲染器，不需要在渲染器内部再判一次方言。
- **`object` 作为独立 `surface`**，不复用 `sql`。理由：对象页签带 `ownerConnectionId` 与复合 id（`workspace-bindings.tsx:241-244`），且其正文由 `ObjectWorkspace` 渲染，与 SQL 查询不是同一渲染单元。但它的渲染器可以注册在 SQL 模块下，派发时走同一连接的目录上下文。
- **`knowledge` 的 `connectionId` 必填**。依据：经验库的列表、保存、草稿都按连接隔离（盘点:384-388；`use-knowledge-library.ts:31-37`）。SQL 侧是否另立知识库页签见 §13 待定 T-1。

### 3.3 id 策略（决定去重语义）

| 工单类型 | id 形态 | 语义 | 依据 |
| --- | --- | --- | --- |
| `sql` | `sql:<uuid>` | 同一连接/库可有多个查询 | `workbench-shell.tsx:223`；盘点:106 |
| `object` | `object:<conn>:<schema>:<kind>:<name>` | 同一对象只开一个 | `workspace-bindings.tsx:241` |
| `nacos` 配置 | `nacos:<conn>:<namespace>:<group>:<dataId>` | 同一配置只开一个 | 现状 `JSON.stringify` 无连接（`nacos/workspace.tsx:344`），本方案**补连接前缀** |
| `nacos` 服务 | `nacos:<conn>:<namespace>:<group>:<serviceName>:service` | 同上 | 盘点:249-251 |
| `home` | `home:<conn>` | 每连接一个首页 | `workspace-bindings.tsx:43` |
| `kafka`/`redis` 内视图 | `<surface>:<conn>:<view>` | 每连接每视图一个 | 现状固定 id 无连接（盘点:183），本方案**补连接前缀** |
| `knowledge` | `knowledge:<conn>` | 每连接一个经验库 | 盘点:371，补连接前缀 |

**决定（D-02）**：所有 id 必须包含 `connectionId` 维度，包括现在没有的 Nacos、命令工作区、经验库。
**依据**：现状这三类用固定/业务键 id，导致页签在别的连接容器里复用甚至串页（盘点:210、:274-277、:298-299、:394-395、:427）。`workspace-bindings.tsx:42` 已写明「页签 id 必须带连接维度」，本方案把它推广到全部六类。
**后果**：Nacos 页签在切换连接后会各留一份，不再「同一 id 跨连接复用」；这是刻意的行为变更。

### 3.4 文档层与脏态登记表

| 组件 | 职责 | 键 | 生命周期 |
| --- | --- | --- | --- |
| `TabDocument` | 每张工单的正文/草稿/草稿版本 | `ticket.id` | 随工单存在；关页签即释放 |
| `DirtyRegistry` | 每张工单是否脏、是否可保存 | `ticket.id` | 渲染器写入，关闭管线读取 |
| `ResultStore` | 结果/执行记录引用；不进入工单 | `ticket.id` + 执行代次 | 沿现有淘汰预算，作用域从连接改为工单 |

**决定（D-03）**：脏态由渲染器通过统一登记表上报，页签对象不再有 `dirty`。
**依据**：现状五套脏态互不复用——SQL `dirty`、对象 `dirty`、Nacos `dirty` map、命令 `useWorkspaceUsage`、AI 文档 `unsaved`（盘点:496；`workbench-shell.tsx:201`、`workspace-bindings.tsx:455`、`nacos/workspace.tsx:339-341`）。

---

## 4. 单一消费：一个 Store、一个 Host、一个派发器

### 4.1 现状是「两种消费方式」

| 消费方 | 消费什么 | 位置 |
| --- | --- | --- |
| 外层 shell | 只认 `kind === 'sql'`，画外层查询条，内容跟活跃 SQL 页签的连接 | `workbench-shell.tsx:312-333`、:441-444 |
| 内层连接容器 | 用同一个 `navigation.tabs` 画第二条页签，按 `ownerConnectionId` 过滤，非 SQL 内容在容器里渲染 | `source-workspace.tsx:115-141`，`stripFilter` 见 `workspace-bindings.tsx:412-414` |

**决定（D-04）**：合并为 **一个 `TabHost`**。
- 页签条：全工作台只有一条，`describe(ticket)` 由派发器按 `surface` 产出（纯函数），不再由每个源各写一份。
- 内容区：`dispatch(ticket)` 解析出渲染器，按工单渲染；**连接容器不再画页签条**。
- 数据源模块不再接收 `navigation`，只注册「渲染某个 `surface` 的某张工单」。

**依据**：现状三处各自实现 `describe/label/closable/dirty`（盘点:490-494；`workspace-bindings.tsx:415-425`、`source-workspace.tsx:188-193`、`nacos/workspace.tsx:351-356`），且 `stripFilter`/`ownedTabs` 两套过滤规则并存（`source-workspace.tsx:128-132`、`workspace-bindings.tsx:413`）。
**后果**：`SourcePages` 里的 `describe/content/keepMounted/hideTabs/hideStatus/stripFilter/requestClose/initialItems/initialActive/fallback/beforeClose/onClose` 全部退出；数据源只保留 `renderTicket(ticket, ctx)` 与工具栏/浮层。

### 4.2 派发规则

```
dispatch(ticket):
  1. resolveTarget(ticket) → ready | offline | missing       // 复用现有 resolveTabTarget
  2. 取 surface 对应的模块（sql / kafka / redis / nacos / object / knowledge）
  3. 取该模块注册的 view 渲染器；未注册 → Placeholder（不崩、不挂载连接）
  4. 渲染器入参：ticket + 已解析的连接上下文 + 文档句柄 + 脏态上报 + 保存句柄
```

**决定（D-05）**：派发只依赖 `ticket` 与已解析的目标，不依赖「当前活跃连接」。
**依据**：现状 `visibleScope = activeSqlOwner || contextKey`（`workbench-shell.tsx:333`），非 SQL 页签永远回落到左树连接，导致 Nacos 页签跨连接串用（盘点:272-277）与对象页签 active 指向不可见项（盘点:332-339）。

### 4.3 必须删除的共享机制

| 机制 | 现状位置 | 删除理由 |
| --- | --- | --- |
| `NavigationConfig` 全局单例 `config` ref / `configure` | `workspace-navigation.ts:16`、:35；盘点:77-93 | 后渲染容器覆盖前者的 `beforeClose/fallback/onClose`，是「关 Nacos 页签却走 SQL 配置」的根因 |
| `initialize` / `useNavigationConfiguration` | `workspace-navigation.ts:36-42`、:48-51；`source-workspace.tsx:161-163` | 首挂重置共享数组，直接造成「命令工作区清空 SQL 页签」 |
| `ownerConnectionId` 过滤 `ownedTabs` | `source-workspace.tsx:128-132` | 由 `ticket.target.connectionId` 显式表达归属，不再靠「没有 owner 就全显示」兜底 |
| `stripFilter` | `workspace-bindings.tsx:413` | 外层/内层两条条合并后不存在「本层不显示 SQL」的需求 |
| `navigation` 注入 `WorkspaceSourceContext` | `workspace-sources.tsx:11`、:41-43 | 数据源不再是页签所有者 |

**决定（D-06）**：新增页签只有 `TabStore.open(ticket)` 一个入口；任何组件挂载都不得批量重置页签集合。
**依据**：`initialize` 的语义就是「整体替换」（`workspace-navigation.ts:36-42`），只要还有挂载期调用，坑就还在（盘点:64-75、:502-504）。

---

## 5. 生命周期：页签与连接解绑之后

### 5.1 切连接（左树点另一个连接）

**决定（D-07）**：只更新「当前浏览连接」，不动 `tickets` 与 `activeTicketId`；内容继续按活跃工单的 `target` 渲染。
**依据**：SQL 侧现状已经如此——`pick` 只 `rememberActive`，注释「Switching retains drafts and running work」（`database-workspace.tsx:525-531`），内容跟活跃 SQL 页签的 owner（`workbench-shell.tsx:324-333`）。本方案把它推广到六类。
**行为差异**：命令/Nacos 页签不再「同一个 id 换连接内容」（盘点:207、:272-277、:390-395），而是各自有连接维度 id，切连接后各显示各的。

### 5.2 断开连接

**决定（D-08）**：页签保留，标记为 `offline`（连接存在但未连接）；渲染器显示「未连接 + 连接按钮」，禁用执行，允许查看/复制正文。
**依据**：`resolveTabTarget` 已区分 `offline` 与 `missing`（`shared/workbench-tabs.ts:21-24`、:42-43）；shell 已有「目标未连接 → 连接」提示（`workbench-shell.tsx:445-453`）。
**禁止**：断开时自动关闭页签或清空正文。理由：违反 I-1/I-2，且现状关闭确认要求用户对草稿做决定，静默丢弃会丢数据。

### 5.3 重连

**决定（D-09）**：工单不变；渲染器在 `connection.generation` 变化后重新绑定，旧结果按代次判定为陈旧。
**依据**：`tabRunIdentity` 已把 `connection.id + generation + schema + tabId` 纳入执行身份（`shared/workbench-tabs.ts:46-52`），现有结果陈旧判定可直接复用。重连不需要迁移页签，因为 `target.connectionId` 不变。

### 5.4 重启恢复

**决定（D-10）**：六类工单全部进入持久化集合，恢复「路由」；内容与脏态按文档层的持久化能力决定（§7.4）。
**依据**：现状只有 SQL 页签能恢复（盘点:149-160、:222-228、:288-292、:348-351、:403-407、:420-428），而「命令/Nacos/对象页签不恢复」并非产品决策，只是类型没覆盖（`shared/workbench-tabs.ts:11-19` 仅 `PersistedWorkbenchTab`）。统一后，恢复列表不再按 surface 特判。
**恢复时的活动页签**：按 `activeTicketId`；若不在恢复列表，取第一张；若列表为空，触发 §9 的首页创建路径。

### 5.5 删除连接

**决定（D-11）**：按「工单是否有独立可复用正文」分两类，规则全工作台统一：

| 工单 | 处理 | 依据 |
| --- | --- | --- |
| `sql` | 保留，`target` 标记 `missing`，正文可复制/另存 | 现状即如此：`conversation-workbench-store.ts:168-170`、`workbench-shell.tsx:445-453`；盘点:160 |
| `object` / `home` / `nacos` / `kafka` / `redis` / `knowledge` | 随连接删除 | 这些页签没有脱离连接仍可用的正文；现状虽不清理，但已不可达（盘点:297、:360、:414） |

**依据**：现状删除连接只清 `contexts/scopedHosts`（`workbench-shell.tsx:309-310`）、保留 SQL（`conversation-workbench-store.ts:168-170`），非 SQL 页签残留在数组里但失去容器（盘点:479-482）。统一成「能独立存活的留、纯路由的删」可消除残留。
**待定**：知识库绑定在 SQL 页签上的 `link.entryId` 在目标连接删除后是否保留——见 §13 待定 T-2。

### 5.6 新建与关闭

- 新建：各入口统一调 `TabStore.open(ticket)`；不存在「先 setActive 再入列」的临时 id 写法。
- 关闭：唯一入口 `requestClose(ticket)`（§6）；关闭后活动页签取相邻项（左优先），没有相邻则取空，不依赖 per-surface `fallback`。
  **依据**：现状 `close` 用全局 `config.fallback`（`workspace-navigation.ts:24`、:33），而 `fallback` 随最后渲染者变化（盘点:91）。

---

## 6. 关闭确认：一套管线、一份登记表、一个对话框

### 6.1 流程

```
requestClose(ticket):
  plan = closePlan(ticket)
  plan = { kind: 'clean' }                        → 直接关
       | { kind: 'discardOnly', reason }          → 对话框：取消 / 放弃并关闭
       | { kind: 'saveable', save() }             → 对话框：取消 / 不保存关闭 / 保存并关闭
  用户确认后 TabStore.close(ticket.id)
```

- `closePlan` 由渲染器/文档层提供的 `closeGuard(ticket)` 产出，shell 不按 `surface` 写分支。
- 「保存并关闭」只调文档层注册的 `save()`；没有保存能力就只有两个按钮。

**决定（D-12）**：关闭确认由「四套」收敛为「一个管线」。
**依据**：现状四套——shell 三键对话框（`workbench-shell.tsx:191-207`、:487-493）、Nacos `beforeClose`（`nacos/workspace.tsx:353`）、对象 navigation guard（`object-workspace.tsx:113-118`）、命令/经验库无确认（`source-workspace.tsx:188-218`）；盘点:464-467。
**附带修复**：现状关闭 SQL 绑定页签才提示（`tab.binding && tab.dirty`，`workbench-shell.tsx:201`），未绑定页签从不提示。统一后以 `DirtyRegistry` 为准，未绑定但已修改的查询也会提示。

### 6.2 脏态登记表

- 渲染器用 `useTabDirty(ticket.id, boolean)` 上报；文档层用 `useTabSave(ticket.id, handler)` 注册保存句柄。
- 页签条的未保存点读登记表，不读 `ticket.dirty`。
- 关闭、切页签、删连接、卸载工作台共用同一份登记表。

**依据**：现状 SQL 未绑定页签的 dirty 从不上报（盘点:147），Nacos 的 dirty 与共享 `beforeClose` 错位（盘点:87-92）。登记表统一后，这三处口径一致。

---

## 7. 持久化：只留一份真相

### 7.1 磁盘布局（v4）

| 内容 | 存哪里 | 说明 |
| --- | --- | --- |
| 工单集合 `tickets` | 工作区布局文件顶层，唯一一份 | 六类统一 |
| `activeTicketId` | 同上 | 恢复时定位 |
| 连接 workbench（schema/aiDocument/等） | 同上，`workbenches[*]` | **不得再含 `queryTabs` / `activeTabId`** |
| SQL 正文/绑定版本 | 文档层（沿用现有执行文档/查询文档存储） | 不是页签状态 |
| 知识库条目 | 宿主知识库，按连接隔离 | 已有（盘点:380） |

**决定（D-13）**：删除宿主侧的「过渡投影」反写。
**依据**：`conversation-workbench-store.ts:171-180` 在保存时把顶层 `tabs` 按目标连接反写回 `workbenches[id].queryTabs`，导致磁盘同时存在顶层页签与连接内页签两份表述——这正是「磁盘上不能同时存在两份页签状态」的坑；读取又只认顶层（同文件:120-128）。删除反写后，`queryTabs` 字段与旧读取分支零残留。
**约束**：`grep queryTabs` 在宿主保存路径必须为零；`saveWorkbench` 收到该字段应拒绝或剥离，而不是静默写回。

### 7.2 单一写入者

- 只有 `TabStore` 的保存管线调 `bridge.saveWorkbenchTabs` 等价入口；数据源、连接容器、文档层都不得各自写页签。
- 保存采用「整份替换 + 服务端裁剪回执」，并用一次写入的修订号避免旧快照回灌。
  **依据**：现状保存防抖 500ms、合并快照另有 1.5s 静默期判断（`workbench-shell.tsx:104-115`、`database-workspace.tsx:195-202`），属于「单写者」下的同步问题，不是第二份真相；保留其防抖，但只允许一个入口。

### 7.3 旧数据迁移

| 来源版本 | 迁移动作 | 依据 |
| --- | --- | --- |
| v1/v2（页签挂在连接下） | 走现有 `migrateLegacyWorkbenchTabs`：每连接 `queryTabs` → 顶层工单，`target = { connectionId, schema }`，`surface='sql'`、`view='query'` | `shared/workbench-tabs.ts:97-115`；`conversation-workbench-store.ts:119-122` |
| v3（顶层 `tabs` + 过渡反写） | 顶层 `tabs` 原样升为 `tickets`；**忽略** `workbenches[*].queryTabs`；`tabs→tickets`、`activeTabId→activeTicketId` | 顶层是读取真相（`conversation-workbench-store.ts:123-128`） |
| 命令/Nacos/对象/知识库页签 | 无历史磁盘数据，不迁移；升级后由用户显式打开 | 盘点:222-228、:288-292、:348-351、:403-407 |

**决定（D-14）**：迁移幂等、先备份再写。
**依据**：现有自愈与备份约定——`resolveReadPath` 幂等复制（`conversation-workbench-store.ts:61-75`）、`.v1.bak/.v2.bak`（同文件:181-201、:145-147）。v4 迁移前留 `.v3.bak`，解析失败按现有 `storageDegraded` 回退，不覆盖原文件。
**约束**：迁移必须一次性删除连接级页签字段，不能「先保留再逐步清理」，否则又回到两份状态。

### 7.4 内容持久化归属（哪些重启后还在）

| 内容 | 现状 | 本方案 |
| --- | --- | --- |
| SQL 正文/绑定 | 落盘（盘点:115、:158） | 保留，归文档层 |
| 执行结果 | 不落盘（盘点:118） | 保持不落盘；只存执行记录引用 |
| 命令正文/Kafka 步骤/Redis 历史 | 仅内存（盘点:224-228） | **待定 T-3**：是否落盘取决于体积与凭据风险 |
| Nacos 草稿 | 不落盘（盘点:291） | **待定 T-3**：同上，且涉及配置敏感内容 |
| 对象网格草稿 | 不落盘（盘点:323、:351） | 维持不落盘；工单恢复后重新拉取 |

**决定（D-15）**：页签恢复 ≠ 内容恢复。工单恢复只保证「回到同一个路由」，内容按上表各自能力决定，UI 必须显式区分「已恢复路由、正文未恢复」。

---

## 8. 必须从页签里拿掉的东西

| 来源 | 拿掉 | 迁往 | 依据 |
| --- | --- | --- | --- |
| SQL | `sql`、`dirty`、`savedExperience`、`contentEpoch`、`binding.title/version`、保存句柄 | 文档层 + 脏态登记表；`link.entryId` 保留 | `workspace-bindings.tsx:34-40`、:455-456 |
| SQL | `ownerConnectionId` | `target.connectionId` | `workbench-shell.tsx:99`、`workspace-bindings.tsx:255` |
| 对象 | `dirty`、网格草稿、筛选、分页、结果 | 渲染器状态 + 脏态登记表；`view` 取代 `sub` 的视图部分 | 盘点:316-323；`workspace-bindings.tsx:455` |
| Kafka/Redis | `queryText`、`steps`、`history`、每条命令的结果 | 文档层 + 结果存储 | 盘点:185-196；`source-workspace.tsx:164-167` |
| Nacos | `kind`（兼作视图）、`dirty` map、`ConfigPage` 草稿/baseline | `view` + 文档层 + 脏态登记表 | `nacos/workspace.tsx:32`、:339-341、:356 |
| 知识库 | 列表状态、选中、搜索、草稿、试运行结果 | 渲染器状态 + 文档层；条目留在宿主 | 盘点:374-382 |
| 全部 | `NavigationConfig`（initialItems/initialActive/fallback/beforeClose/onClose）、`configure`/`initialize`、`ownedTabs`/`stripFilter`、注入的 `navigation` | 删除 | 盘点:457-498；`workspace-navigation.ts:13-51` |

**决定（D-16）**：`view` 取代各源「自定义 kind/sub」承载视图。
**依据**：现状对象用 `sub`（`workspace-bindings.tsx:455`）、Nacos 用 `kind` 兼作 `details/edit/history/listeners`（`nacos/workspace.tsx:329-334`）、命令用固定 id 区分 `overview/query/ai/knowledge`（`source-workspace.tsx:191`）——三套视图表达方式。

---

## 9. 首页页签：必须有明确创建路径

**现状问题**：SQL 的 `initialItems` 定义 `home:<conn>`（`workspace-bindings.tsx:84-90`），但生产外部导航只 `configure` 不 `initialize`（`source-workspace.tsx:110-113`），`showHomeFolder` 只 `setActive(homeTabId)`（`workspace-bindings.tsx:226-229`）；Nacos `initialItems: [{id:'home'}]` 同样不生效（`nacos/workspace.tsx:351`）。盘点:253、:314、:506 均标「静态推断不可达」。

**决定（D-17）**：首页由 **显式创建** 保证，而不是靠默认项。
- 当某连接首次成为「当前浏览连接」时，`TabStore.ensureRoute({ surface:'sql', target:{connectionId}, view:'home' })`；同一规则适用于 `nacos` 的 `view:'home'`。
- 首页 id 固定为 `home:<conn>`（Nacos 为 `nacos:<conn>:home`），重复调用只聚焦不新建。
- 首页不可关闭（`closable:false`），关闭后若集合为空，重新 `ensureRoute` 兜底。

**依据**：对象/id 稳定与去重已有先例（`workspace-bindings.tsx:43`、:241）；Nacos 首页当前用全局 `home`（`nacos/workspace.tsx:351-352`），需补连接维度。
**待定 T-4**：是否存在「工作台唯一首页」（跨连接的总览）——见 §13。

---

## 10. 已知坑逐条规避

| # | 坑 | 规避设计 | 落点 |
| --- | --- | --- | --- |
| P-1 | 磁盘同时存在两份页签状态 | 删除 `workbenches[*].queryTabs/activeTabId` 与保存反写，只留顶层 `tickets`；单写者 | §7.1、§7.2（D-13） |
| P-2 | 命令型工作区首开重置共享页签 | 删除 `initialize`/`useNavigationConfiguration`，首挂只注册渲染器，不碰 `tickets` | §4.3（D-06）；依据 盘点:64-75 |
| P-3 | 切到没打开过的连接导致界面崩 | 派发先 `resolveTarget`；`missing`/`offline` 渲染 `Placeholder`，不挂载连接、不解引用不存在的上下文；禁止 `contexts.get(key)!` 式非空断言 | §4.2（D-05）、§5.2（D-08）；依据 `workbench-shell.tsx:458`、`shared/workbench-tabs.ts:38-44` |
| P-4 | 首页页签没有创建路径 | `ensureRoute` 显式创建 + 不可关闭 + 空集合兜底 | §9（D-17） |

---

## 11. 页内子页签的边界（不要误合并）

以下**不是**工作区页签，仍由各自渲染器内部管理，不进入 `TabStore`：

| 层 | 内容 | 依据 |
| --- | --- | --- |
| SQL | 多语句结果页签、归档结果页签 | 盘点:445-447 |
| Kafka | 每条命令一个结果页签 | 盘点:448 |
| Nacos | 配置页内「详情/编辑/历史/监听者」 | 盘点:449（本方案把它的**选中视图**提升为工单 `view`，但页内分段仍由渲染器管） |

**决定（D-18）**：`view` 只表达「工单要看哪个视图」，不表达页内临时分段；结果页签永远不是工单。

---

## 12. 验收口径（设计级，不写实现）

| 编号 | 断言 | 对应不变量/坑 |
| --- | --- | --- |
| V-1 | 序列化任何 `TabTicket` 都不出现正文/`dirty`/结果字段 | I-1 |
| V-2 | 命令工作区首次挂载前后，`tickets` 内容与长度不变 | P-2 |
| V-3 | 切到未连接/已删除连接：不抛错，显示占位与「连接/复制」 | P-3 |
| V-4 | 工作台冷启动后，当前连接存在 `home:<conn>` 工单 | P-4 |
| V-5 | 关闭任一脏工单，只出现一套对话框；未绑定的脏查询也提示 | §6 |
| V-6 | 落盘文件顶层只有一个 `tickets`，`workbenches[*]` 不含页签字段 | P-1 |
| V-7 | v3 文件迁移后，顶层页签数量与顺序不变，`activeTicketId` 命中 | §7.3 |
| V-8 | 断开→重连后，工单 id/target 不变，旧结果被判陈旧 | §5.2、§5.3 |
| V-9 | 删除连接后，SQL 工单保留为 `missing`，其余工单消失 | §5.5 |

**依据（D-19）**：现状测试只覆盖单源挂载（盘点:504），混合场景无实机证据；上述断言必须补混合工作区用例。

---

## 13. 待定项（缺依据，不拍板）

| 编号 | 待定问题 | 缺什么 | 影响 |
| --- | --- | --- | --- |
| T-1 | SQL 侧知识库是否要独立成一张 `knowledge` 工单 | 产品口径：现有 SQL 只有「查询列表 + 知识弹窗 + 绑定」，无独立知识库页（盘点:363-365、:510） | 决定 `knowledge` 工单是「六类之一」还是「仅命令工作区」 |
| T-2 | 目标连接删除后，SQL 工单的 `link.entryId` 是否保留 | 产品口径：条目按连接隔离（盘点:384-388），跨连接绑定保存会新建条目（`workbench-shell.tsx:329-332`） | 影响 §5.5 的 `missing` 工单能否继续「保存回原条目」 |
| T-3 | Kafka 正文/步骤、Redis 历史、Nacos 草稿是否落盘 | 体积上限与凭据敏感性评估；现状全在内存（盘点:224-228、:291、:323） | 影响 §7.4「重启后内容恢复」范围 |
| T-4 | 是否存在跨连接的工作台唯一首页 | 产品口径；现状 SQL/Nacos 的 home 都是连接级（盘点:253、:314） | 影响 §9 的 id 与创建时机 |
| T-5 | 多窗口/独立窗口的页签同步语义 | 宿主 `keepMounted` 与窗口生命周期不在本仓库（盘点:286、:507） | 影响 §7.2 的修订号与快照回灌策略 |
| T-6 | 六类是否共用同一个页签上限 | 现状仅 SQL 有 `WORKBENCH_TAB_MAX=24`（`shared/workbench-tabs.ts:26-27`），其余未定义 | 影响 §7.1 的裁剪规则 |
| T-7 | 关闭整个侧边栏/工作台是否需要确认 | 仓库内无 `allowNavigation(...,'close-workspace')` 调用（盘点:286） | 影响 §6 管线的触发入口 |

> 以上未定项均**不影响**本方案主干：主干只依赖工单模型与单写者，不依赖内容是否落盘或首页归属。

---

## 14. 决策记录汇总

| 编号 | 决定 | 依据 | 风险 |
| --- | --- | --- | --- |
| D-01 | 页签只存路由，不存内容/状态 | 盘点:112-118；`workspace-bindings.tsx:34-40` | 需文档层 |
| D-02 | 所有 id 带 `connectionId` | 盘点:210、:274-277、:394-395；`workspace-bindings.tsx:42` | Nacos/命令页签数量上升 |
| D-03 | 脏态进统一登记表 | 盘点:496 | 渲染器需接入 |
| D-04 | 一个 `TabHost` 合并两条页签条 | 盘点:47-62、:490-494 | 数据源接口收窄 |
| D-05 | 派发只看工单，不看当前容器 | `workbench-shell.tsx:324-333`；盘点:332-339 | 需补占位态 |
| D-06 | 删除 `initialize`，只允许 `open` | 盘点:64-75、:502-504 | 默认页签要显式创建 |
| D-07 | 切连接不动页签 | `database-workspace.tsx:525-531` | 命令页签行为变更 |
| D-08 | 断开保留工单、显示离线 | `shared/workbench-tabs.ts:21-24`、`:42-43` | 离线占位 UI |
| D-09 | 重连靠 generation 失效旧结果 | `shared/workbench-tabs.ts:46-52` | 无 |
| D-10 | 六类工单统一持久化 | 盘点:222-228、:288-292、:348-351、:403-407 | 恢复量变大 |
| D-11 | 删连接：可复用正文的留、纯路由的删 | 盘点:441、:479-482 | 需产品确认 T-2 |
| D-12 | 关闭确认收敛为一条管线 | 盘点:464-467 | 需统一保存能力接口 |
| D-13 | 删除过渡反写，磁盘只有顶层页签 | `conversation-workbench-store.ts:171-180` | 旧客户端不兼容（同版本内无影响） |
| D-14 | 迁移幂等 + 先备份 | `conversation-workbench-store.ts:61-75`、:145-147、:181-201 | 无 |
| D-15 | 页签恢复不等于内容恢复 | 盘点:118、:224-228、:291 | UI 需明示 |
| D-16 | `view` 统一视图表达 | `workspace-bindings.tsx:455`、`nacos/workspace.tsx:329-334` | 无 |
| D-17 | 首页显式 `ensureRoute` 创建 | `workspace-bindings.tsx:84-90`、:226-229；盘点:253、:314 | 需补 Nacos 连接维度 |
| D-18 | 页内子页签不并入工单 | 盘点:445-451 | 无 |
| D-19 | 补混合工作区验收 | 盘点:504 | 需实机用例 |
