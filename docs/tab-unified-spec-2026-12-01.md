# 统一页签规范（最终版 / 终审修订版）

> 日期：2026-12-01
> 性质：实现级规范。只写文档，不改代码。
> 主干：`docs/tab-unified-b-design-2026-12-01.md`（下称 B）。
> 补丁来源：`docs/tab-unified-a-2026-12-01.md`（下称 A）的 P-1~P-5。
> 裁决：`docs/tab-unified-review-2026-12-01.md`（下称「互评」）。
> 现状事实：`docs/tab-behavior-research-2026-12-01.md`（下称「盘点」）。行号以当前工作树为准。
> 终审修订：2026-12-01。本版按终审五项阻塞与九条裁决修订；第 13.6 节逐条给出闭环自检。
> 行号基线：当前工作树（分支 `cleanup/d0-redundancy`，HEAD `6489dd2`，工作树含未提交改动）。
> 第三轮对抗合入：2026-12-01。已合入 `tab-adversary-feasibility-2026-12-01.md`（下称「落地」）、`tab-adversary-user-2026-12-01.md`（下称「用户」）、`tab-adversary-data-2026-12-01.md`（下称「数据」）。逐条来源、裁决与闭环自检见 §15；三份报告与本文冲突时以本文为准。
> 最终修订：2026-12-01。已吸收 `tab-final-check-2026-12-01.md`（下称「收口」）的 6 项文档级小修与 2 条新增矛盾，以及 `tab-slim-check-2026-12-01.md`（下称「精简」）的 13 条应删项、6 处第二套容错通道、8 组同名概念、3 处待实测数值。逐条来源、处理与闭环自检见 §16；§16 与正文冲突时以 §16 为准。
> 对象页签收敛修订：2026-12-02。按用户新要求：每连接一个固定「对象」页签，只承载**已有列表**（SQL 表/视图列表、查询列表、Kafka Topic/消费组列表）；详情另开独立 `object` 页签，复用并激活；点连接行/库名/分组/查询列表只更新对象列表选中与筛选，不切页签、不新建；点表/视图/Topic 打开详情页签。没有对象列表的数据源保持原页签。逐条条款见 §17；§17 与 §1/§2/§3/§4/§5/§6/§7/§8/§9/§10/§12/§13/§14/§16 的冲突按 §17.6 处置。

## 0. 怎么用这份文档

1. 本规范是唯一实现口径。B/A 原文与本文冲突时，以本文为准；本文未覆盖处回查 B。
2. 每条规则都写成「约束 + 落点」。落点指实施时要改的模块、函数或数据字段；第 13 章给出逐条动作表与自检。
3. 优先读第 1、2 章建立模型；实施按第 13 章的阶段顺序推进。
4. 第 11 章是未决项。未决项不得以「先随便定一个」的方式进入实现；写死行为的部分已在正文给出，只有数值/交互形态/仓库外行为留待定。

### 0.1 裁决落地对照

| 互评条目 | 本文落点 | 处理 |
| --- | --- | --- |
| 主干 B：唯一管家、连接即属性、一条页签条、一套关闭、一份持久化 | 第 1、2、4、5 章 | 采纳 |
| P-1 切连接不改 active、home 补建不抢焦点 | §3.1、§6.2 | 采纳，改写 B §5 矩阵 |
| P-2 删连接先 closePlan 确认，再删非 SQL；SQL 留 missing | §3.6、§5.4 | 采纳 |
| P-3 未绑定 SQL 也走放弃确认 | §5.2 | 采纳 |
| P-4 按 kind 判别的联合类型 | §1.2、§2 | 采纳 |
| P-5 A 的验收断言并入测试 | §13.3 | 采纳 |
| M-1~M-15 硬项 | 第 1~10 章 + §17 全覆盖 | 采纳，逐条见 §13.1 |
| O-1 ResultStore | §12.1 | 砍掉 |
| O-2 SQL 正文外置文档层 | §12.1 | 首版不做，正文留在页签记录 |
| O-3 多窗口冲突提示 UI | §4.4、§11 U-2 | 降级为后续项 |
| O-4 描述符 `retargetable/listByConnection/persist` | §1.4 | 砍掉，按 kind 推导 |
| O-5 Kafka/Redis 拆两个 surface | §1.2、§2 | 合并为 `command`，按连接方言分派 |
| O-6 分 kind 配额数值 | §7.2、§11 U-1 | 只定行为，数值待实测 |
| O-7 新增 ConnectionHost 组件 | §1.3、§10.1 | 修订：允许一个不渲染 DOM 的按连接宿主组件承载 hook 级控制器；不新建可见组件 |

### 0.2 终审修订入口

本版相对上一稿的关键变化（括号内为终审条目）：

| 终审阻塞项 | 本版落点 | 结论 |
| --- | --- | --- |
| 1. 恢复/再 seed 无合法入口 | §1.6、§1.7、§4.4 | 新增唯一整份替换入口 `restore(layout)`；其余仍只走 `open/close/patch/activate/ensure` |
| 2. 删 `configure` 后工作区外壳无承接 | §1.4、§1.8、§6.1 | 新增按活跃页签的描述符 `chrome(tab, ctx)` 通道，接管任务菜单/提示/附加区/状态行/右栏；`toolbar` 无生产者，直接删除 |
| 3. `patch` 白名单缺绑定关系 | §1.6、§2、§8.3 | 白名单加入 `binding`（归属连接嵌在 `binding.connectionId`），并规定回写时机；`bindingState` 改为解析时派生，不写回页签（最终修订） |
| 4. 删连接新旧两条确认通道 | §3.6、§5.3、§5.4 | 统一为「聚合一次 → 一次确认 → 先删连接再删页签」；保存失败整体中止；旧 `delete-connection` guard 退役 |
| 5. 同一容器「按连接一份」与「按页签一份」冲突 | §1.3、§10.1 | 拆为连接宿主层（按连接）与页签面板层（按页签）；草稿缓存挂连接宿主 |

后续九条裁决与两个补充场景分别落在 §3.1/§3.5/§6.2/§6.3、§4.4、§7.1/§7.2、§8.1、§3.8、§3.9；逐条自检见 §13.6。**同一件事的第二套实现如何删除，见 §14 删除清单**（含取代关系、测试改动与 grep 判据）。

### 0.3 第三轮合入原则

1. **冲突只留一个解法**：优先「旧版读到不会清空、不会整份覆盖」，其次「留得住回滚」；两条都满足才作为定案。
2. **不加过度设计**：每新增一个层/组件/入口/接口/字段，必须在 §15 写明「现有机制为什么做不掉、差在哪」；为将来预留的钩子一律不加，能用一个字段或一个函数解决的不开新层。
3. **用户可见性必须写死**：凡是「页签还在但内容没恢复」「看起来保存了其实没保存」的地方，必须写明用户看到什么、能做什么。
4. **不做与替代成对出现**：本轮砍掉的候选方案及替代写法集中在 §15.2～§15.6。

## 1. 页签模型

### 1.1 角色

| 角色 | 拥有 | 不拥有 |
| --- | --- | --- |
| `TabManager`（`WorkbenchShell` 内唯一实例） | 页签数组、active、脏态上报、保存触发、open/close/patch/activate/ensure/restore | 数据源业务状态、DOM、连接宿主 |
| `WorkspaceTabs` | 唯一一条页签条的绘制 | 页签集合 |
| 页签面板层（`TabSurface`） | 按 `tab.id` 保活的内容面，按 `kind` 找渲染器 | 页签增删、目录缓存 |
| 连接宿主层（`workspaceHostFor` + 独立宿主表 + 一个不渲染 DOM 的按连接宿主组件） | 目录控制器、`SchemaCache`、scoped bridge、会话草稿缓存；按 `connectionId` 一份 | 页签列表、页签条、页签面板保活预算 |
| 数据源模块 | 某一 `kind` 的 `idOf / describe / render / chrome / closePolicy / defaults` | 页签集合、导航初始化、关闭确认、落盘 |

**约束**：任何数据源不得持有、重置或落盘页签数组；`open/close/patch/activate/ensure/restore` 只有 `TabManager` 一处实现。**连接宿主层与页签面板层是两层不同粒度的容器**：目录/缓存/草稿按连接一份，内容面板按页签一份；不得把两者混成一个 `scope`。

- **TabManager 位置与父组件接口（落地 F-3）**：`TabManager` 仍在 `WorkbenchShell` 内唯一实例；父组件 `DatabaseWorkspace` 通过一个 ref 句柄调用 `restore(layout)` 与 `tabsOfConnection(connectionId)`。`WorkbenchShell` **无条件渲染**（连接集合为空也渲染），空态放在 Shell 内部，避免删掉最后一个连接时页签与删除计划一起被卸载。除这两个方法外，句柄不暴露任何写接口（`tabsOfConnection` 只读，保留理由见 §16.3 S-4）。
- **零连接时的 Shell 形态（收口 §3.2 / F-3 落点）**：`WorkbenchShell` 的 `connection` 改为可选（`Connection | undefined`）。`connection === undefined` 时只渲染空态与页签条，**跳过**连接树、目录控制器、`catalogChildren` 与状态行的连接段，禁止解引用 `connection.id` / `connection.workbench`。父组件不得沿用「`connection={active || connections[0]}` 且无条件渲染」的现码写法（`database-workspace.tsx:572`，零连接时该值为 `undefined`，会直接崩）。
- **连接宿主组件的最小形态（落地 F-2）**：React hook 不能存在于 `Map` 或普通函数中，必须有组件挂载；因此允许**一个**按连接、返回 `null` 的宿主组件，只负责调用 `useSqlCatalogController` 等 hook 并把结果登记进宿主表。它不渲染 DOM、不持有页签、不参与面板淘汰；禁止再包一层 Provider 或第二个包装组件。现有 `SqlConnectionContent` 的 UI 就是页签内容本身，按 §1.3 必须由页签面板层按 `tab.id` 保活，不能再兼任连接级保活容器，所以这个不渲染 DOM 的宿主组件无法用现有连接组件顶替（保留理由见 §16.3 S-10）。

### 1.2 页签记录（按 kind 判别的联合类型）

```ts
type TabKind = 'home' | 'sql' | 'object' | 'command' | 'nacos' | 'knowledge' | 'ai'

// 页签归属连接只有一个名字：connectionId，所有 kind 一致（保存理由见 §16.5）。
type TabCommon = { id: string; kind: TabKind; connectionId: string; title: string; dirty?: boolean }

// 对象列表（每连接唯一的 home）内部的选中/筛选；不是详情页签，不单独开 tab（§17）。
type ObjectListCategory = 'tables' | 'views' | 'queries' | 'topics' | 'groups'
type ObjectListState = {
  category: ObjectListCategory
  schema?: string   // SQL schema；Kafka 用 'topics' / 'groups'
  group?: string    // Kafka 消费组筛选
  name?: string     // 列表内当前选中项
  filter?: string   // 列内筛选
}

type HomeTab = TabCommon & {
  kind: 'home'
  // 每连接唯一的对象列表页签；缺省由连接族决定：SQL 为 tables，Kafka 为 topics。见 §17。
  state?: { list?: ObjectListState }
}
type SqlTab = TabCommon & {
  kind: 'sql'
  // 执行目标只存 schema；执行连接就是 tab.connectionId，不重复存。
  target: { schema: string }
  state: { text: string }
  // 绑定条目的归属连接可能不同于页签归属（改目标后），所以嵌在 binding 内部单独命名。
  binding?: { connectionId: string; entryId: string; version: number; title: string }
  /** 摘要合并/改目标后递增，用于强制编辑器刷新正文；运行时字段，不落盘。 */
  contentEpoch?: number
  /** 首次挂载的初始脏态参考；运行时字段，不落盘，恢复后按正文重算。 */
  savedExperience?: boolean
}
type ObjectTab = TabCommon & {
  kind: 'object'
  // 表/视图/Topic 详情；schema 对 Kafka 用 'topics'（Kafka 消费组不单独开详情页签）。
  state: { schema: string; name: string; objectKind: string; view: 'data' | 'structure' | 'columns' | 'indexes' }
}
type CommandTab = TabCommon & {
  kind: 'command'
  state: { database?: string }        // Redis 命令库；Kafka 不用
}
type NacosTab = TabCommon & {
  kind: 'nacos'
  // 与现状 ConfigView 对齐：编辑视图的枚举值是 config，不是 edit。
  state: { namespaceId: string; group: string; subject: 'config' | 'service'; key: string; view: 'detail' | 'config' | 'history' | 'listeners' }
  // subject=config 时 key=dataId；subject=service 时 key=serviceName
}
type KnowledgeTab = TabCommon & { kind: 'knowledge' }
type AiTab = TabCommon & { kind: 'ai' }

type UnifiedTab = HomeTab | SqlTab | ObjectTab | CommandTab | NacosTab | KnowledgeTab | AiTab
```

**约束**：
- **`home` 只放对象列表**：表、视图、查询列表、Kafka Topic 与消费组都按分类列在每连接唯一的 `home` 页签内；`home` 不放详情。
- **对象详情仍是独立 `object` 页签**：表/视图/Topic 的详情页签沿用 `ObjectTab`，同一对象重复打开只复用并激活，不重复开（§17.1、§17.2）。
- **`queries` 不再是页签 kind**：查询列表是 `home.state.list.category='queries'`；旧类型 `QueriesTab` 作废。
- 禁止 `state: Record<string, unknown>` 通配（M-10）。每种 kind 的字段在类型层闭合，新增字段必须落到对应分支。
- 页签记录不存：执行结果、步骤、滚动位置、保存句柄、组件引用、连接对象、宿主文档对象。
- `contentEpoch` / `savedExperience` 是现状已有能力的载体（`workspace-bindings.tsx:37`）：前者在摘要合并/改目标后强制刷新编辑器，后者决定首帧脏态。二者**进类型与 `patch` 白名单，但不落盘**；恢复后按 §3.5 重算，因此不新增持久化字段。
- **不设逐页签正文修订号 `contentRevision`**（精简 S-2）：多窗口只做整份 `revision` 冲突拒绝（§4.4），不按页签比对、不做合并。
- **`configRevision` 不进入页签记录**（精简 S-1）：它在代码里是连接配置编辑计数器（改名字/环境即 +1，`connection-service.ts:964`），不是实例身份；用它判「连接被重建」会在改连接名时把 SQL 页签批量打成 `missing`。
- `dirty` 只由该页签渲染器通过 `TabManager.patch` 上报；页签条读它，不各自计算。恢复期读到的落盘 `dirty` 只作首帧参考，渲染器初始化后必须重算并覆盖（§8.1）。
- **绑定是否失效不写回页签**：由 `resolveTabTarget` / 保存回执按 `binding` 现场校验并派生局部布尔（`bindingValid`），不设 `bindingState` 字段、不进 `patch` 白名单（精简 S-6，§3.8、§8.3）。
- `SqlTab.connectionId` 是页签归属的唯一字段；执行目标连接恒等于它，`target` 只放 `schema`。改目标只 `patch({ connectionId, target: { schema } })` 一次同步，禁止 `target` 再存一份连接（精简 S-7，与 §16.5 的 N-3 合并）。
- `HomeTab.state.list` 是对象列表选中/筛选的唯一真相，随页签记录落盘；不得在 shell、树组件或对象列表组件里再存第二份选中态（§17.2、§17.4）。对象详情状态在各自 `ObjectTab.state` 内，不放 `home`。


### 1.3 连接宿主层与页签面板层（终审阻塞 5）

允许**一个不渲染 DOM 的按连接宿主组件**（O-7 修订，理由见 §15.2 F-2），必须把现有 `RetainedWorkspaces` 的一个 `scope` 拆成两层，避免「按连接一份」和「按页签一份」互相打架。

| 层 | 粒度 / 键 | 承载 | 生命周期 | 保活/淘汰 |
| --- | --- | --- | --- | --- |
| 连接宿主层（Connection Host） | 每个 `connectionId` 一份，惰性创建 | `workspaceHostFor(connection)` 产出的 scoped bridge、目录控制器、`SchemaCache`、**会话草稿缓存**、编辑器级守卫贡献 | 首次使用后保活到连接删除/页面重载；即使该连接的页签全部关闭也保留（否则草稿会随最后一个页签丢失） | 不参与页签面板的 32MB 字节预算与面板数量上限；目录缓存按现有缓存策略 |
| 页签面板层（Tab Panel） | 每个 `tab.id` 一份 | 该页签的渲染器、正文组件态、滚动/浮层/选中 | 页签打开时挂载；关闭即释放面板 | 32MB 字节上限沿用现状（`retained-workspace.tsx:3`）；**面板数量上限 `@pending-measurement`**（现状 20 是按连接计数的旧值，页签化后必须实测，§11 U-13）；`pending/dirty` 面板钉住不淘汰（`retained-workspace.tsx:41`） |

- **改动 1**：`RetainedWorkspaces` 的 `scope` 从「连接 id」改为「页签 id」，`knownIds` 改为「当前打开的页签 id 集合」；它只负责页签面板层。连接宿主层另用一张按 `connectionId` 的普通 `Map` 持有，不再借用 `RetainedWorkspaces`。
- **改动 1 的必改点（数据 8.2）**：`retained-workspace.tsx:35` 现在用 `pane.connectionId` 判断存活。`knownIds` 改成页签 id 后，必须同步改为按**页签 id** 判断（`knownIds.includes(key)`），否则每个面板每帧都被删除，Nacos/对象组件态草稿立即丢失。只改 `scope/knownIds` 不改这一行视为未完成。
- **改动 2**：会话草稿缓存挂在**连接宿主层**（键 `(connectionId, kind, contextKey?)`），存命令正文、Kafka 步骤、Redis 历史、知识库草稿。关页签不清；连接删除清该连接全部键；页面重载清空。它不随页签面板淘汰而丢。
- **改动 3**：淘汰预算只作用于页签面板层；字节上限沿用现状 32MB，**面板数量上限不写成定值**：现状 20 是「按连接」计数的旧值，页签化后语义变成「按页签」，实测前只作临时占位并标 `@pending-measurement`（§11 U-13），实测后只改一处。连接宿主层不受面板数量影响。被 `pending` 或 `dirty` 钉住的是页签面板，不是宿主。被淘汰面板的组件态（滚动、选中、浮层）会重置，但正文（SQL 在页签记录）与草稿（在连接宿主）不受影响。
- **不做什么**：不把连接宿主塞进 `RetainedWorkspaces`（会让一张表混两种键，§1.3 禁止）；不为宿主单独设计淘汰策略（宿主不参与预算）。
- **禁止**：同一份 `Map` 同时以连接 id 和页签 id 为键；禁止把草稿缓存挂到页签面板上（关页签会丢草稿）。

### 1.4 数据源描述符

每个 kind 注册一份，字段固定为：`idOf(input)`、`describe(tab)`、`render(tab, ctx)`、`chrome(tab, ctx)`、`closePolicy`、`defaults(connection)`。脏态只由 `tab.dirty` 承载，描述符**不再提供 `dirty(tab)`**（精简 S-11：同一概念只留一个来源）。

- 删除 `retargetable`、`listByConnection`、`persist(tab)`（O-4）。是否允许改目标按 `kind === 'sql' | 'command'` 推导；按连接过滤用本地 `filter`；持久化投影由第 4 章的集中映射函数完成。
- **不可关闭只用一个判据**：`closePolicy === 'none'`；`closable` 由它派生，不再单设 `closable: false` 字段（精简 S-12）。
- 新增 `chrome(tab, ctx)`：返回当前页签应贡献的外壳片段 `{ taskActions?, notice?, extra?, status?, side? }`。这是删除全局 `configure` 后任务菜单、提示、附加区、状态行、右栏的唯一承接通道（§1.8）。**不提供 `toolbar`**：现状 `SourcePages.toolbar` 全仓无生产者（落地 §3），是死字段，不迁移、不新增替代。
- `describe(tab)` 不新增字段：沿用现有 `label`/`title`，但两者都必须包含连接消歧信息。SQL 为「连接名 · 库名」，对象列表页签固定为「连接名 · 对象」，对象详情为「连接名 · schema.name」（Kafka Topic 为「连接名 · Topic 名」），Nacos 为「连接名 · dataId/serviceName」。查询列表不是独立页签，只体现在对象列表的分类标题上。否则统一页签条下无法区分同名页签（用户 UJ-06）。
- `defaults(connection)`：声明该连接族的默认页签集合，供 §6.2 使用（补 B 未声明默认集合的缺口）。

### 1.5 页签 id 规则

| kind | id | 说明 |
| --- | --- | --- |
| `home` | `home:<connectionId>` | 每连接一个；唯一对象列表页签（§17） |
| `sql` | `sql:<uuid>` | 同连接可多开；连接维度在 `connectionId`，不在 id |
| `object` | `object:<connectionId>:<schema>:<objectKind>:<name>` | 表/视图/Topic 详情；同对象只开一个，重复打开复用并激活；Kafka 的 `schema` 用 `topics` |
| `command` | `command:<connectionId>` | 每连接一个；Redis 的当前库写 `state.database`，不换 id |
| `nacos` | `nacos:<connectionId>:<base64url(namespaceId, group, subject, key)>` | **view 不进 id**，换视图只改 `state.view` |
| `knowledge` | `knowledge:<connectionId>` | 每连接一个 |
| `ai` | `ai:<connectionId>` | 每连接一个 |

**修正说明**：B §3.3 把 Nacos 的 `view` 写进 id，与同文「命中同一业务键只切 `view`，不新建」自相矛盾。本规范取「id 不含 view」，以行为描述为准。**`sql` 的连接由 `connectionId` 表达（不在 id 内），其余 kind 的 id 必须含 `connectionId`**（M-3；覆盖 A 漏写、命令页签现状固定 id、Nacos 现状 id 不含连接）；SQL 的 `sql:<uuid>` 负责同连接多开与跨连接不复用，不违反本规则。

**查询列表没有独立 id**（§17.1）：它是 `home` 页签 `state.list` 的分类 `category='queries'`，不得再拼 `queries:<connectionId>:<schema>`。表/视图/Topic 详情仍用 `object:<connectionId>:...`；Kafka 消费组只在对象列表里筛选，不单独开详情页签，因此没有消费组 id。历史 `queries:*` 记录由 §17.4 的 `foldQueriesIntoTab` 折叠进 `home.state.list`。

**SQL 的 id 由调用方生成（落地 C-10）**：`sql:<uuid>` 的 uuid 在调用 `open` 之前生成，作为 `input.id` 传入；`idOf` 只校验前缀与格式、不生成随机数。这样 `idOf` 保持纯函数，`ensure` 与默认页签仍按业务键纯派生；`open` 的 SQL 入参缺少 `id` 时直接报错，不隐式生成第二套 id。

**id 长度（终审裁决 9，精简 S-8 / D-2）**：单条 id 用完整可读业务键（`prefix:identity...`），**不截断、不做哈希派生**（删除上一稿的 `deriveTabId` 与 sha256 截 32 位）。`TAB_ID_MAX` 沿用现状 160，但标 `@pending-measurement`（待统计真实最大 id）。拼装结果超过上限时：`open` 拒绝新建并提示「标识过长」，不 `slice`、不哈希、不产生第二个身份；实测后只调大这一个常量。完整业务键（Nacos 的 namespace/group/subject/key、对象的 schema/name）本来就在 id 与 `state` 中，恢复时按完整键校验，不得从字符串反推。

### 1.6 管家 API（日常唯一增删改入口 + 恢复入口）

| 操作 | 语义 | 约束 |
| --- | --- | --- |
| `open(input)` | 按 `idOf` 得到 id；已存在时：入参携带 `state` 差异则**先 `patch(state)` 再 `activate`**，否则只 `activate`；不存在则入列并激活 | 超限返回失败并提示，不建半条记录（§7）；SQL 入参必须带调用方生成的 `id`（§1.5）；**对象详情（表/视图/Topic）用 `open`，重复打开复用并激活；对象列表/查询列表不得用 `open`**（§17.2） |
| `ensure(input)` | 已存在则**完全不动**（不改 active、不改字段）；不存在则入列**但不激活** | 专用于默认页签、恢复补建与对象列表页签补建；更新对象列表选中/筛选先 `ensure(home)` 再 `patch`（§17.2） |
| `close(id)` | 移除一条；关闭的是 active 时，active 取左邻，无左邻取右邻，都没有则空；关闭非 active 不改 active；`closePolicy:'none'`（home）直接忽略 | 不读任何 per-kind `fallback` |
| `patch(id, patch)` | 只改 `title/dirty/state/target/binding/contentEpoch/savedExperience`，以及**改目标时与 `target` 同一次**的 `connectionId`；不改变顺序与 active | 由渲染器上报；同 id 合并；绑定回写时机见 §2 与 §8.3；**对象列表选中/筛选走 `patch(home, { state: { list } })`，不得激活**；对象详情状态走自己的 `ObjectTab.state`（§17.2） |
| `activate(id)` | 只改 active；id 不存在则忽略 | 不创建页签；**用户点「对象」列表页签时调用 `activate(home)`；对象详情由 `open(object)` 激活**（§17.2） |
| `tabsOfConnection(connectionId)` | 本地过滤当前集合，**只读** | 供删连接确认与默认页签判断；父组件本地镜像按 D-9 删除后，这是父组件取页签的唯一入口（保留理由见 §16.3 S-4）；不是描述符方法（O-4） |
| `selectConnection(id)` | 只改「当前浏览连接」 | 不改页签、不改 active（P-1） |
| `restore(layout)` | 用已校验的 `tabs + activeTabId` 整份替换运行时集合 | 唯一整份替换入口；只有 §1.7 的三个调用者可用 |

`TabManager` 不提供 `setTabs / initialize / configure`；日常增删改只走 `open/close/patch/activate/ensure`。唯一允许整份替换的是 `restore`，它不是数据源 API，调用边界见 §1.7。

**对象列表与对象详情是两条路径（§17.2）**：
- **对象详情**（左树点表/视图/Topic）：`open(object:<connectionId>:...)`，命中同一对象只复用并激活；打开详情页签会切到它。
- **对象列表**（点连接行/库名/分组/查询列表）：只执行 `ensure(home:<connectionId>)`（不存在才补）与 `patch(homeId, { state: { list } })`。两者都不改 active、不改顺序、不新建页签；只有用户点「对象」页签才显示列表。
- 禁止为查询列表新增 `openQueries` 激活型入口；查询列表不是页签。

**批量移除的 active 回退（落地 A-4 / 数据 A-1）**：删连接时一次移除多条，若 active 在被移除集合内，取被移除集合**左侧最近**的存活页签；没有则取右侧最近；都没有则空。批量不新增 `closeMany` API，`TabManager` 内部循环同一套单条规则。

### 1.7 恢复 / 再 seed 的合法入口：`restore(layout)`（终审阻塞 1）

`restore` 专门解决「恢复与再 seed 没有合法入口」与「不许整表替换」的冲突：**整份替换只允许发生在恢复语义下，其余场景一律逐条操作**。

| 项 | 规定 |
| --- | --- |
| 调用者（仅三处） | 1) 冷启动首次收到宿主布局快照；2) 多窗口远端 `revision` 变化且本地无未保存改动（§4.4）；3) 孤儿页签自愈/布局修复后的一次重建（§3.9）。三处都在父组件 `DatabaseWorkspace` 触发，经 §1.1 的 ref 句柄调用 |
| 入参 | `{ tabs: UnifiedTab[]; activeTabId?: string }`，调用前必须已过 `sanitizeTabs`。非法记录丢弃并记日志，不得让整次恢复失败 |
| 顺序与 active | 顺序等于入参数组顺序；`activeTabId` 命中则用它，否则取第一条；空集合时 active 置空 |
| 不做的事 | 不调用 `ensure/defaults`、不激活 home、不建连接宿主、不触发保存、不补建默认页签 |
| 与保存的关系（收口 R-1） | `restore` **本身永不触发保存**；保存只由 `open/close/patch/activate` 与调用方的显式 `save()` 触发。需要落盘的调用方（仅 §3.9 孤儿自愈）在 `restore` 完成后自行显式保存一次；现存「tabs 变化即保存」的 effect 必须改为按上述变更事件触发，`restore` 不在触发源内 |
| 后续动作 | `restore` 完成后由工作台单独执行一次 `ensureConnectionDefaults`；脏态由各页签渲染器初始化后重算（§3.5、§6.2） |
| 禁止 | 数据源、组件挂载、`useEffect`、**保存回执**不得调用 `restore`；远端快照或保存回执也不得直接 `setTabs`。保存回执只更新本地 revision 基线，见 §4.4 |
| 快照更旧 | 快照 `revision` ≤ 本地已知 revision，或快照内容不比本地新时，忽略其页签部分，不得覆盖本地未落盘正文（数据 8.3） |

**与「唯一增删改入口」的边界**：§1.6 的「唯一入口」指**日常操作**（用户打开/关闭/编辑页签），必须逐条走 `open/close/patch/activate/ensure`；`restore` 只处理「整份布局初始化/采纳」这一类事件。两者职责不重叠，不存在第二条日常写入路径。

### 1.8 工作区外壳贡献通道（终审阻塞 2）

删除全局 `configure` 后，任务菜单、提示、附加区、状态行、右栏必须有承接，否则不得删除。本规范用**按活跃页签的描述符 `chrome(tab, ctx)`** 接管：

| 外壳片段 | 现状来源 | 删除 `configure` 后 |
| --- | --- | --- |
| 工具栏 `toolbar` | `SourcePages.toolbar`，全仓无生产者（落地 §3） | **不承接**：直接删除死字段，不设 `chrome.toolbar` |
| 任务菜单 `taskActions` | `SourcePages.taskActions` | `chrome.taskActions`；按活跃页签 + 连接计算，不缓存为全局单例；**不设第二来源**，连接级菜单由该族每个 kind 的 `chrome` 统一产出 |
| 提示 `notice` / 行内 `hint` | `SourcePages.notice`、渲染器局部 state | `chrome.notice(tab, ctx)`；行内 hint 仍可由渲染器局部状态发起，但出口统一为 chrome |
| 附加区 `extra` | `SourcePages.extra`（菜单、浮层、对话框） | `chrome.extra(tab, ctx)` |
| 状态行 `status` | `SourcePages.status`，且只由当前可见工作区渲染；连接名/在线点由框架渲染 | `chrome.status(tab, ctx)` 只出结果摘要；连接名、环境、在线点是 Shell 的固定组成，不由描述符产出 |
| 右栏 `side` | `SourcePages.side(containerWidth)` | `chrome.side(tab, ctx, containerWidth)` |

**`ctx` 的最小形状**（落地 D-3）：`{ connection: Connection | undefined; host: ConnectionHostView; actions: ConnectionActions }`。`connection` 取活跃页签所属连接；`host` 是连接宿主层视图（目录/缓存只读访问）；`actions` 是连接级动作表（如 `openHomeFolder`、`connect`），由连接宿主提供。不得把连接级可变状态塞进描述符单例。

**约束**：
1. `WorkspaceFrame` 不再读任何全局 `config`；外壳片段全部从 `registry.get(tab.kind).chrome(...)` 解析；**只有活跃页签的 `chrome` 一个来源**，不再回退到「连接数据源描述符」的同名字段（精简 S-5）；缺省为空。
2. 连接级常驻菜单（如 Nacos 的「配置管理/服务发现/操作记录」、命令的「查询/AI 查询/经验库」、SQL 的「新建查询/表/视图/AI 查询」）必须由该连接族**每个 kind（含 `home`）的 `chrome` 统一产出**（同一族共用一个产出函数，不是第二条通道），保证「打开对象页后新建查询入口不消失」（用户 UJ-07）。
3. 删除 `SourcePages` 的 `initialItems / initialActive / fallback / beforeClose / onClose / keepMounted / hideTabs / hideStatus / stripFilter / requestClose` **以及 `toolbar / notice / extra / status / side`**；其能力分别由 §6.2、§5、§1.3、§1.1、§1.8 承担。
4. 页签条仍只有一条，由 `WorkspaceTabs` 渲染；`taskActions` 不再按页签归属连接过滤（旧 `ownerConnectionId` 过滤删除）。
5. 状态行固定显示「连接名 · 在线/未连接 · 环境」+ 活跃页签摘要；三个连接混排时用户必须能看出断的是哪一个（用户 UJ-10）。

## 2. 七类页签的字段落表

「落字段」指该 kind 在 `UnifiedTab` 中必须携带、且渲染器只读这些字段就能定位内容。所有 kind 共用 `id / kind / connectionId / title / dirty`，下表只列差异化字段。

| 工作区 | 创建入口（沿用） | 差异化字段 | dirty 来源 | closePolicy | 恢复范围 |
| --- | --- | --- | --- | --- | --- |
| SQL 查询 | `openQuery`、连接内新建、表右键、AI 结果写 SQL | `target{schema}`、`state.text`、`binding?{connectionId,entryId,version,title}` | 有绑定：正文/标题/简介/标签与条目版本不同；无绑定：正文与页签初始文本不同 | 有绑定 `save-confirm`；无绑定 `discard-confirm`（P-3） | 身份 + 正文 + binding；`dirty` 落盘仅参考，恢复后重算（§8.1） |
| 对象列表（`home`，仅 SQL/Kafka 承载；Redis/Nacos 的 `home` 仍是总览，见 §6.2） | 左树连接/库/分组、左树「查询」入口、对象列表分类切换；只更新 `home.state.list`（§17） | `state.list{category,schema,group,name,filter}`（见 §1.2） | 无页签级 dirty（列表只读） | `none`（不可关闭） | 身份 + `state.list`；列表数据重载 |
| 对象详情（`object`，表/视图/Topic） | 左树双击表/视图/Topic、对象列表双击、右键 | `state{schema,name,objectKind,view}` | 网格 `changed/draftRows` | `discard-confirm` | 身份 + `view`；数据重载、草稿不恢复 |
| 命令（Kafka / Redis） | 任务菜单「查询」；结果「用于查询」 | `state.database?`（Redis） | 无页签级脏态（正文在会话草稿缓存） | `none` | 身份；正文历史不恢复 |
| Nacos | 任务菜单、列表双击详情 | `state{namespaceId,group,subject,key,view}` | 配置草稿 ≠ baseline | `discard-confirm` | 身份 + `view`；草稿不恢复 |
| 知识库/经验库 | 任务菜单「经验库」（命令侧）；SQL 侧按需新增入口 | 无（`connectionId` 即定位） | 无（草稿在会话缓存） | `none` | 身份；已保存条目从宿主重载，草稿不恢复 |
| `ai`（辅助） | 任务菜单「AI 查询」 | 无（正文是宿主执行文档，按连接） | 宿主文档有未保存修改（暂不拦） | `none`（暂定，见 §11 U-3） | 身份；正文由宿主文档单独恢复 |

**逐类约束**：

1. **SQL**：正文只存 `state.text`，不再外置文档层（O-2 砍掉）。同一连接的多个 SQL 页签因此互不争用（现状 `use-execution-document` 每连接一份，不能承载多页签，见互评 §2.3）。另有两个**不落盘**的运行时字段：`contentEpoch`（合并/改目标后刷新编辑器）与 `savedExperience`（首帧脏态参考）；两者进 `patch` 白名单，恢复后重置/重算。
2. **对象列表（`home`）**：只承载现在**已经存在**的列表——SQL 表列表、SQL 视图列表、SQL 查询列表、Kafka Topic 列表、Kafka 消费组列表；不为原本没有列表的数据源硬造列表。列表按分类放在每连接唯一的 `home` 页签内，`home` 不放详情。`home.state.list` 记录分类、库/分组、列表选中项与筛选；点击连接行/库名/分组/查询列表只更新它，不新建/不激活页签。Nacos、Redis 没有本次口径内的对象列表，保持各自原 `home` 总览与页签（§17.1）。
3. **对象详情（`object`）**：表/视图/Topic 详情仍是独立页签，行为与现状打开表一致：同一对象重复打开复用同一 id 并激活，不重复开；`view` 取代现有 `sub`。关闭按 §5.2 走 `discard-confirm`；页内「维护表结构」仍是浮层，不建页签。Kafka 消费组不单独开详情页签，只在对象列表里作为筛选/选中项（§17.1）。
4. **命令**：Kafka 与 Redis 共用一个 `command` kind（O-5），由连接的 `dialect` 选渲染器；不拆成两个 surface。Kafka 每条命令的结果页签、Redis 命令历史都留在渲染器内部，不进 `UnifiedTab`。
5. **Nacos**：`subject` 区分配置与服务；配置的 `key` 是 `dataId`，服务的是 `serviceName`。页内「详情/编辑/历史/监听者」写入 `state.view`（编辑值是 `config`），不新建页签；进入编辑视图不因 draft 变化而换 id。Nacos 配置/服务详情仍是独立 `nacos` 页签；Nacos 总览不并入对象页签（§17.1）。
6. **知识库**：SQL 侧不默认打开（§11 U-8），只补一个按需入口；命令侧沿用现有工作流。已保存条目仍在宿主知识库，页签只存身份。
7. **`queries` / `ai`**：`queries` 不再是页签 kind，查询列表是对象列表 `home.state.list.category='queries'`（§17）；`ai` 仍是独立 kind，纳入统一模型与删除/恢复规则（M-11）。`ai` 正文继续走宿主执行文档（按连接），不回写页签，避免正文进入布局文件。
8. **绑定回写（终审阻塞 3）**：`binding`（含 `binding.connectionId`）必须在 `patch` 白名单内。回写时机只有三处：① 保存成功回执到达时，与 `dirty=false`、`state.text` 同一次 `patch`；② 条目被合并/归档导致版本变化时，`patch` 新版本；③ 目标连接重建/绑定校验失败时，**不写页签**，由解析期派生的 `bindingValid=false` 控制「另存」而非「更新原条目」（§3.8）。不允许渲染器直接改页签对象，也不允许把绑定回写推迟到下一次开页签。

### 2.1 恢复后用户看到的「内容未恢复」状态

页签恢复 ≠ 内容恢复。**只维护一条通用提示模板**：「页签已恢复；<内容项>不会恢复」，按 kind 只替换 `<内容项>`；不写六条独立文案（精简 S-13）。提示由渲染器在「身份已恢复、内容为空/为基线」时显示，**不得让界面看起来与崩溃前一样**（用户 UJ-15）。

| kind | `<内容项>` 替换为 | 附加约束 |
| --- | --- | --- |
| 对象列表（`home`） | 「列表选中与筛选」 | 列表数据重载后显示；不冒充已还原滚动位置 |
| 对象详情（表/视图/Topic） | 「筛选、分页和未保存修改」 | 数据重载后显示 |
| Nacos | 「配置草稿（当前为远端基线）」 | 保存按钮可用，但保存的是基线的新编辑 |
| 命令 | 「本次会话的草稿」 | 输入区占位同义 |
| 知识库 | 「草稿（条目已从宿主重新读取）」 | — |
| SQL | 「执行结果」 | 结果区显示「结果未恢复」，不用空结果冒充未执行 |
| `ai` | 「AI 正文」 | 文档为空时显示 |

提示是一次性、可关闭的，不写入页签记录，也不阻塞操作。

## 3. 行为矩阵

### 3.1 切连接（左树选中另一个连接）

**规则**：只更新「当前浏览连接」，不改写任何页签、不改 `activeTabId`、不抢焦点（P-1）。随后对选中连接执行一次 `ensureConnectionDefaults(connection)`：**只要 `home:<connectionId>` 缺失就补**，与「该连接是否已有其他页签」无关；命令族的 `ai/knowledge` 仍只在集合为空时随默认集合补建（§6.2）。补建不改变 `activeTabId`。

| kind | 行为 | 具体动作 |
| --- | --- | --- |
| 全部 | 页签集合、顺序、active 不变 | `TabManager` 不收事件；只有 `selectConnection(id)` 改浏览上下文 |
| 左树点连接行/库名/分组/查询列表（SQL/Kafka） | 只更新该连接 `home.state.list` 的分类、选中与筛选；`home` 不存在先 `ensure`；**不改 active、不新建页签、不激活** | `ensure(homeId)` + `patch(homeId, { state: { list } })`；见 §17.2 |
| 左树点表/视图/Topic | 打开或复用对应 `object` 详情页签，并激活 | `open({ id: objectId, ... })`；同一对象命中已存在 id 只 `activate`；见 §17.2 |
| 缺 home 的连接 | 补建 home（不激活） | `ensureConnectionDefaults` → `ensure` 只补缺失的 home |
| 完全没有页签的连接 | 补建该连接族默认集合（不激活） | 命令族补 `home/ai/knowledge`；其余补 `home` |
| 已有页签但缺 home | 只补 home，不复活 ai/knowledge | 默认集合中已关闭的可关页签不重开 |
| 已有页签且 home 存在 | 不补建、不激活 | 用户要点「对象」列表页签时显式 `activate(home)` |

**对象列表与对象详情的区别（§17.2）**：切连接只改浏览上下文；点连接行/库名/分组/查询列表只改对象列表的选中/筛选，两者都不改 `activeTabId`，只有用户点「对象」页签才显示列表。点表/视图/Topic 是打开详情页签，会新建（或复用）并激活，行为与现状打开表一致。

**与现状差异**：现状 SQL 已符合（`pick` 只 `rememberActive`）；命令页签使用固定 id、Nacos 页签 id 不含 `connectionId`，都会串页。统一后每类 id 带连接，切连接看到的是「浏览上下文变化」，页签内容不变。

**可见反馈（用户 UJ-04 / UJ-05）**：

1. 左树高亮 = 当前浏览连接；页签条每条的 `label/title` 始终带连接名（§1.4）。
2. `activate(id)` **同时**把当前浏览连接切到 `tab.connectionId`（单向联动）；`selectConnection` 仍不改 active。这样点 C 的页签后，左树、目录、右栏与主区都跟到 C，不再出现三者不一致。
3. 切连接后若 active 页签属于另一个连接，主区顶部显示一条常驻弱提示「正在查看 X 的页签；当前浏览连接为 Y」。不做分段页签条，不做第二种页签条。

### 3.2 切到从未打开过的连接

**规则**：目标解析不依赖「连接容器是否存在」。用 `resolveTabTarget` 返回 `ready / offline / missing`；`ready` 直接惰性建宿主与目录缓存。

| 条件 | 渲染 |
| --- | --- |
| 连接存在且 `live` | 正常渲染；目录/缓存按需加载 |
| 连接存在且 `!live` | `offline` 占位（§6.3） |
| 连接不存在 | `missing` 占位（§6.3） |

**`live` 的唯一来源（用户 UJ-09）**：`live` 由连接运行时状态提供，渲染器只读。单次请求失败**不**把连接改成 offline，只在该页签显示「本次请求失败」；连接运行时判定断开后，下一次连接状态推送即渲染为 `offline`。不承诺固定秒级延迟，验收以「收到连接状态更新后切 offline」为准。不新增「网络探测」机制。

**必须删除**：`contexts.current.get(key)!`（`workbench-shell.tsx:458`，当前工作树仅此一处；上一稿误记为 `:335` 与 `:457-460` 两处）；所有取上下文处允许 `undefined` 并落到占位（M-7）。

### 3.3 断开连接

**规则**：页签、正文、dirty 全保留；只是目标从 `ready` 变 `offline`。禁止断开时自动关闭页签或清空正文。

| kind | 断开后的行为 |
| --- | --- |
| SQL | 正文/绑定保留；执行按钮禁用；显示「目标未连接 + 连接」提示；允许复制 |
| 对象详情（表/视图/Topic） | 数据区显示离线占位，不发请求；本地未保存草稿保留在组件态 |
| 对象列表（`home`） | 列表保留缓存/显示离线占位；选中与筛选不变 |
| 命令 | 命令台可编辑，执行禁用；会话草稿缓存保留 |
| Nacos | 读取显示离线占位、不发请求；编辑草稿保留；保存禁用 |
| 知识库 | 列表保留缓存；编辑/保存禁用 |
| `ai` | 按同一状态机：正文可读、执行禁用；对象列表随连接一起离线 |

**落点**：渲染器统一从 `resolveTabTarget` 取三态；禁止各源自行判断 `connection.live`。状态行由 Shell 固定渲染活跃页签所属连接的「连接名 · 在线/未连接 · 环境」，再拼接该页签摘要（§1.8 约束 5）。

### 3.4 重连（`connection.generation` 变化）

**规则**：页签 id/target 不变。执行身份含 `connection.id + generation + schema + tabId`（沿用 `tabRunIdentity`，`shared/workbench-tabs.ts:50-52`），generation 变化即旧结果为陈旧。

| kind | 重连后 |
| --- | --- |
| SQL | 正文保留；旧结果标陈旧；不自动重跑 |
| 对象详情（表/视图/Topic） | 重新拉数据；草稿保留（若面板未被淘汰） |
| 对象列表（`home`） | 重新拉列表；选中与筛选保留 |
| 命令 | 重新启用执行；会话草稿与历史保留 |
| Nacos | 重新拉当前视图；草稿保留 |
| 知识库 | 重新拉列表；草稿保留 |
| `ai` | 重新绑定宿主文档；未保存修改按宿主规则处理 |

**约束**：重连不触发页签迁移，不重建页签，不清 active。

### 3.5 重启恢复

**规则**：恢复「身份」；正文按 §4.3 分级；结果不恢复。整份恢复只允许走 `TabManager.restore(layout)`（§1.7）。

| kind | 恢复内容 | 不恢复 |
| --- | --- | --- |
| SQL | id、title、`connectionId`、`target.schema`、binding、`state.text`；`dirty` 仅作首帧参考 | 执行结果、步骤、保存句柄；`dirty` 的落盘值不作为最终真相 |
| 对象详情（`object`） | id、title、`state{schema,name,objectKind,view}` | 网格数据、筛选、分页、草稿 |
| 对象列表（`home`） | id、title、`state.list{category,schema,group,name,filter}` | 列表数据、滚动位置 |
| 命令 | id、title、`state.database?` | 命令正文、Kafka 步骤、Redis 历史 |
| Nacos | id、title、`state{...view}` | 配置草稿、baseline、diff |
| 知识库 | id、title | 草稿、选中、搜索结果、试运行结果 |
| `ai` | id、title | 列表缓存、AI 临时态 |

**对象列表/详情恢复（§17.4）**：对象详情页签恢复 `state{schema,name,objectKind,view}`，不恢复网格数据、筛选、分页、草稿；对象列表页签恢复 `state.list{category,schema,group,name,filter}`，不恢复列表数据与滚动位置。列表选中项在重启后已不存在时，只清空该选中项并保留列表页签，不自动打开详情、不新建页签、不回落到其他连接。

**活动页签恢复**：`restore` 内 `activeTabId` 在集合中则用它，否则取第一条；空集合时 active 置空。**当前浏览连接**单独用落盘的 `lastActiveId`（沿用现有字段名，v4 布局保留，§4.1）；该 id 不在连接集合内时置空。恢复流程结束后对 `lastActiveId` 指向的连接执行一次 `ensureConnectionDefaults`（§6.2），不存在「空集合就跳过、等首次选连接」的第二套分支。历史布局中的 `queries` 页签在同一恢复入口内按 §17.4 折叠为 `home.state.list`，`object` 详情页签原样参与恢复。

**恢复与连接快照的时序（用户 UJ-17）**：页签恢复不等连接快照，先按磁盘布局恢复（目标解析不到即 `missing`，页签仍可见可操作）；`ensureConnectionDefaults` 必须等拿到**确定的连接集合**后执行，空快照期间顺延，不设超时兜底、不补到猜测的连接上。这与 §3.9 的「连续空快照不自愈」共用同一判据。

**挂载期调用边界（落地 C-9）**：禁止以连接 id 为依赖的 `useEffect` 做整表重置；**允许且只允许**恢复完成后的一次 `ensureConnectionDefaults`。除此之外挂载期不得调用 `ensure/open`。

**脏态重算（终审裁决）**：恢复时以正文重算为准，落盘的 `dirty` 只作参考。渲染器初始化后必须重新判断并用 `patch({ dirty })` 覆盖：有绑定 SQL 按「正文/标题/简介/标签 vs 条目当前版本」重算；无绑定 SQL 以恢复的 `state.text` 为初始文本，重算为未脏；对象/Nacos 按组件初始状态重算。不得把磁盘 `dirty` 直接当最终状态展示。**重算为未脏不等于关闭无需确认**：无绑定 SQL 只要正文非空，仍走 `discard-confirm`（§5.2，用户 UJ-16）。

**恢复后必须区分**：UI 对「已恢复路由、正文未恢复」的页签给出可识别状态（如命令台空正文），不得让用户误以为正文已还原。

### 3.6 删除连接（终审阻塞 4）

**规则（P-2 / M-9）**：只有一条通道——**先聚合、再一次确认、再一次删除**。禁止「页签级 closePlan」与「删除连接既有 guard」各弹一次。

1. **聚合**：由父组件经 §1.1 的 ref 句柄调用 `tabsOfConnection(id)`，一次性收集**将被删除**的页签（`object / home / command / nacos / knowledge / ai`）**全部条目**（不只脏项），以及连接宿主层登记的编辑器级脏项（AI 文档未保存、Redis Key 编辑中、Nacos 配置草稿等）；按「页签 id / 编辑器 key」去重后合并为一个 `deleteConnectionPlan`。对象详情每个 `object` 页签各计一条；对象列表只有 `home` 一条（列表本身无 dirty）。每个条目带 `kind / title / dirty / saveHandle?`；`sql` 页签不删除，不进入删除列表，只标为「保留为 missing」。确认框显示「将删除 N 条页签」并可展开清单，不能只列脏项（用户 UJ-20 / UJ-21）。
2. **确认**：只弹一个对话框，按钮固定为「取消 / 放弃并删除 / 保存可保存项并删除」。第三键**仅当至少有一条脏项、且所有脏项都登记了可执行 `saveHandle`、且目标连接 `live` 时出现**；否则隐藏，并在清单里把缺少句柄的项标为「需先手动保存」。各 kind 的可保存草稿自行登记句柄，未登记就没有第三键，不假装能保存（落地 C-8）。
3. **保存失败分支（用户 UJ-22 / 数据 F-4）**：第三键执行时逐项保存；**任一失败即整体中止删除**，列出失败项。**已保存成功的项保留保存结果，不回滚**；连接、页签、未保存草稿都不删除。用户可再显式选择「放弃这些项并删除」，此时对话框二次确认失败项会丢失。
4. **删除顺序（数据 A-1 / 落地 C-7）**：跨文件没有事务，唯一允许的顺序是**先提交连接删除，再提交页签删除**。反向顺序（先删页签后删连接）禁止：中途崩溃会永久丢掉页签与草稿。页签侧一次 `save()` 写完该连接**计划内**页签的移除（SQL 不在其内）；中间崩溃只会留下孤儿页签，由 §3.9 自愈。**不新增墓碑/删除日志**。
5. **计划外页签**：计划生成时记录将删除的页签 id 快照；删除只针对快照内 id。确认后、删除前另一窗口新增的页签不在快照内，保留为孤儿，按 §3.9 处理，完成后提示「另有 N 条计划外页签已按孤儿规则处理」。
6. **缓存与知识库**：会话草稿缓存是内存操作，不参与写盘；删除连接清空该连接的草稿键。宿主知识库条目**不删除**：它们按 `connectionId` 隔离，删除后新连接（新 id）读不到旧条目；确认框必须写明「该连接的经验库条目将保留，但新连接不可访问」（用户 UJ-23）。不做条目迁移/导出。
7. **浏览上下文**：若被删连接是当前浏览连接，选列表中的左邻连接，没有则右邻，没有则空；`activeTabId` 若命中被删页签，按 §1.6 的批量规则回退（用户 UJ-19）。

| kind | 删除连接后 | 用户看到 |
| --- | --- | --- |
| SQL | 保留，`missing` | 页签仍在，显示「目标连接已删除」，可复制/另存/改目标 |
| 对象详情（`object`）/ 对象列表（`home`）/ 命令 / Nacos / 知识库 / ai | 删除 | 对象详情按每个对象各列一条；对象列表只列一条「对象」；页签消失，确认框事先列出条数与标题 |

**旧守卫去留（终审阻塞 4）**：

| 旧通道 | 位置 | 处理 |
| --- | --- | --- |
| `allowNavigation({ connectionId }, 'delete-connection')` | `database-workspace.tsx:383-385` | 删除；不再有第二道删除连接确认 |
| `NavigationReason 'delete-connection'` | `navigation-guard.ts:3`、`:10` | 删除该 reason；`allowNavigation` 只保留 `close-page / close-workspace / beforeunload` 相关语义 |
| Nacos `beforeClose`、对象 `close-page` guard | `nacos/workspace.tsx:353`、`object-workspace.tsx:113-118` | 已由 M-5 退役；对象详情页签仍可关闭，但关闭确认统一走 `tab.dirty` + `buildClosePlan`，不再有对象自己的 `close-page` guard；对象列表 `home` 不可关闭（§5.2/§17.3） |
| 编辑器级 guard（AI 文档、Redis Key 编辑） | `use-execution-document.ts:259-268`、`redis/overview.tsx:250` | **保留守卫能力，但不再单独弹窗**；作为 `deleteConnectionPlan` 的编辑器条目参与同一次确认 |
| `beforeunload` | `navigation-guard.ts:19-25` | 保留；它不属于页签级/删连接确认 |

**补充 1（终审裁决）**：SQL 页签的 `binding`（含 `binding.connectionId`）原样保留；页签处于 `missing` 时不可保存，但允许①复制正文、②另存、③**改目标到现存连接**。改目标成功后重新走绑定校验（§3.8），不得沿用旧条目版本直接保存。

**补充 2**：删除连接的编辑器级脏项已并入上面的聚合 plan，不再有独立的「删除连接 guard」通道；没有任何情况下会先弹页签确认再弹编辑器确认。

### 3.7 行为矩阵总表

| 场景 | SQL | 对象列表（`home`，SQL/Kafka） | 对象详情（`object`） | 命令 | Nacos | 知识库 | ai |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 切连接 | 不变，不抢焦点 | 选中/筛选不变、不激活 | 同左 | 同左 | 同左 | 同左 | 同左 |
| 左树点连接行/库名/分组/查询列表 | 不变 | 只 `patch` 列表选中/筛选；不新建、不激活、不跳转 | 不变 | 不适用 | 不适用 | 不适用 | 不适用 |
| 左树点表/视图/Topic | 不变 | 不变 | `open` 复用/新建并激活 | 不变 | 不变 | 不变 | 不变 |
| 从未打开过的连接 | 正常渲染/占位 | 同左 | 同左 | 同左 | 同左 | 同左 | 同左 |
| 断开 | 保留禁执行 | 离线占位/缓存 | 离线占位、草稿留 | 可编辑禁执行 | 离线占位、草稿留 | 列表缓存、禁编辑 | 正文可读禁执行 |
| 重连 | 旧结果陈旧 | 重拉列表 | 重拉数据 | 恢复执行 | 重拉视图 | 重拉列表 | 重新绑定文档 |
| 重启 | 身份+正文（dirty 按正文重算） | 身份+`state.list` | 身份+`state{...view}` | 身份 | 身份+view | 身份 | 身份 |
| 删除连接 | 保留 missing，可复制/另存/改目标 | 删除（只一条） | 删除（每个对象一条） | 删除 | 删除 | 删除 | 删除 |

### 3.8 补充场景：连接删除后重新加回同名 / 复用 id（终审新增）

**场景**：删除连接 C 后，用户新建一个同名连接，或导入/恢复出一个复用原 id 的连接。旧 SQL 页签的 `connectionId` 可能指向「同名但不同连接」或「同 id 但不同实例」。

| 子场景 | 判定 | 处理 |
| --- | --- | --- |
| 同名、新 id | `connectionId` 不存在 | 保持 `missing`；允许复制/另存/手动改目标 |
| 同 id、连接被重建 | **不用 `configRevision` 判定**（它是配置编辑计数器，改名字就 +1）；连接存在即按 `ready/offline` 渲染，绑定条目校验失败时降级为「另存」 | 不判 `missing`；正文保留，保存改为「另存为新条目」 |
| 同 id、同一实例重连 | `connectionId` 存在且 `live` | 正常 `ready`；旧结果按 generation 判陈旧（§3.4） |
| 绑定条目校验 | 目标连接下按 `binding.connectionId + binding.entryId` 取条目；条目不存在、`version !== binding.version`、或条目所属连接不是当前页签归属 | 派生 `bindingValid=false`（不写页签）；正文保留，禁止静默回写版本；保存改为「另存为新条目」或用户显式重新绑定 |

**规则**：
1. 页签记录**不持久化 `configRevision`**（精简 S-1）：它不是实例身份。跨重启只校验「连接 id 是否存在 + 绑定条目的存在性/版本/归属」；运行期陈旧用现有 `generation`（§3.4）。若将来确需不可变实例身份，另立 `instanceId` 并单独立项论证，不得用 `configRevision` 冒充。
2. 旧绑定不得因为「id 相同」就当作同一实体；必须经过条目存在性 + 版本 + 归属连接三重校验。
3. `bindingValid=false` 时页签条的未保存点与关闭确认照常工作；保存按钮改为「另存」而非「更新原条目」，避免把正文写到别人的条目上。该状态由解析期派生，**不写入页签、不进 `patch` 白名单**（精简 S-6）。
4. 改目标（§6.3）成功后必须立即重新校验绑定，校验通过才恢复正常保存。
5. **不做同名连接主动提示（精简 S-9）**：缺失页签只提供「复制 SQL / 另存 / 手动改目标」（复用现有改目标能力），不新增同名匹配与「改到此连接」按钮。
6. **不做批量改目标/批量迁移（用户 UJ-26）**：当前只支持逐条改目标；新增批量入口需要新的产品交互，不在本轮范围。

### 3.9 补充场景：删连接与删页签两次写盘之间崩溃的孤儿页签（终审新增）

**场景**：删除连接要写两个文件（连接文件与布局文件），跨文件没有事务；中间崩溃会留下指向已删除连接的非 SQL 页签（孤儿）。

**唯一写入顺序（数据 A-1 / 落地 C-7）**：先提交连接删除，再提交页签删除。这样崩溃只会落在「连接已删、页签未删」这一可恢复方向；反向顺序禁止。**不新增墓碑或删除日志**，靠下面的自愈规则兜底。

**远端删除到达另一个窗口（数据 B-3）**：不得静默自愈删除。收到连接集合变化且某连接消失时，先把该连接的本地页签转 `missing` / 标记「连接已删除」；有脏项或宿主草稿的，复用 §3.6 的计划在本窗口确认后才删，确认前不写盘删除；无脏项才直接清理。冷启动自愈仍按连接集合直接清理（§3.9 下文）。

**自愈规则（必须实现，覆盖仍可能残留的孤儿）**：
1. 读盘后、首次可用的连接集合确定时，计算 `orphan = tabs.filter(t => t.connectionId 不在连接集合)`。
2. `kind === 'sql'` 的孤儿**保留**为 `missing`（可能还有正文）。
3. 其余 kind 的孤儿**删除**：它们本应在删连接时消失，保留只会制造打不开的死页签；删除时记一条降级日志/提示「已清理 N 个失效页签」。
4. `activeTabId` 指向被清理项时，按 §1.6 回退到左邻/右邻/空。
5. 自愈只跑一次，结果通过 `restore` 写回运行时；`restore` 本身不保存，**需要落盘时由父组件在 `restore` 完成后显式调用一次 `save()`**（收口 R-1）；不得在每次渲染时反复过滤。
6. 若无法区分「连接暂时缺失」与「连接已删除」，以宿主连接集合为唯一真相：不在集合内即视为删除；不得用本地缓存的旧连接列表反向保留孤儿。
7. **连接快照为空或尚未加载完成时不得自愈**：沿用现有的连续空快照保护（`database-workspace.tsx:124`、`:170-184`）；只有在拿到确定的连接集合后才执行一次，避免把一次异常轮询误判成「全部连接已删除」。

## 4. 持久化：只留一份真相

### 4.1 磁盘布局（v4）

**文件名带格式版本（落地 F-1 / 数据 D-1）**：v4 写入 `workspace-workbench.v4.json`；旧版使用的 `workspace-workbench.json` 在迁移成功后**冻结为只读的回滚点**，新版本永不再写它。旧客户端只读旧文件、只写旧文件，因此「旧版读到 v4 清空/整份覆盖」在文件层面不可能发生；回滚时旧文件就是升级时刻的完整数据。这是唯一能同时满足「旧版不清空」与「留得住回滚」的做法，理由见 §15.2 F-1。

```json
{
  "version": 4,
  "revision": 12,
  "lastActiveId": "c1",
  "workbenches": {
    "<connectionId>": { "schema": "shop", "visibleSchemas": [], "aiDocument": {} }
  },
  "tabs": [
    { "id": "home:c1", "kind": "home", "connectionId": "c1", "title": "对象",
      "state": { "list": { "category": "tables", "schema": "shop", "name": "orders", "filter": "" } } },
    { "id": "object:c1:shop:table:orders", "kind": "object", "connectionId": "c1", "title": "shop.orders",
      "state": { "schema": "shop", "name": "orders", "objectKind": "table", "view": "structure" } },
    { "id": "sql:u1", "kind": "sql", "connectionId": "c1", "title": "SQL-1",
      "target": { "schema": "shop" },
      "state": { "text": "SELECT 1" }, "dirty": true },
    { "id": "command:c1", "kind": "command", "connectionId": "c1", "title": "命令台", "state": {} },
    { "id": "nacos:c1:eyJ...", "kind": "nacos", "connectionId": "c1", "title": "app.yaml",
      "state": { "namespaceId": "", "group": "DEFAULT_GROUP", "subject": "config", "key": "app.yaml", "view": "detail" } },
    { "id": "knowledge:c1", "kind": "knowledge", "connectionId": "c1", "title": "知识库" },
    { "id": "ai:c1", "kind": "ai", "connectionId": "c1", "title": "AI 查询" }
  ],
  "activeTabId": "sql:u1"
}
```

**约束（M-2 / M-10 + 数据组）**：
1. `workbenches[*]` 不得出现 `queryTabs` / `activeTabId`；`ConnectionWorkbench` 类型删除这两个字段（迁移读取单独保留在迁移函数内）。
2. 磁盘、快照、运行时三处同一形状；`tabs` 是唯一页签集合。
3. SQL 额外持久化 `dirty`；`dirty` **只是恢复首帧的参考值**，恢复后以正文重算为准（§3.5、§8.1）。不持久化逐页签 `contentRevision`（精简 S-2）。其余 kind 不写 `dirty`（写入时剥离，恢复后由渲染器重算）。`home` 只持久化 `state.list`（列表选中/筛选）；`object` 持久化 `state{schema,name,objectKind,view}`；不得再写 `kind:'queries'` 记录（§17.4）。
4. 任何记录不得含结果、步骤、保存句柄、组件引用、连接对象、AI 文档正文（AI 正文仍在 `workbenches[*].aiDocument`）。
5. 保存去抖：结构变更（open/close/activate/patch 目标）**立即保存**；正文编辑（`state.text`）、绑定回写与对象列表选中/筛选 `state.list` 沿用 500ms 合并。结构不含 `binding`（落地 C-6）；**对象列表选中/筛选不进入结构定义**（§17.4）。
6. **原子替换只针对进程崩溃**：写盘必须走 `atomicWriteFileSync`（temp + rename），禁止直接 `writeFileSync` 覆盖。**不承诺掉电零丢失，不新增 fsync**。文档与注释不得把 rename 说成掉电安全。崩溃残留的 temp 文件无害，下次写覆盖即可，不新增清理任务。
7. **写前校验**：`save()` 序列化后校验字节数（沿用 16MB，具名常量 `LAYOUT_MAX_BYTES`）与单字段上限（§7.2）；超限**拒绝写入并保留原文件**，返回明确错误；不得截断 `tabs`、不得截断单条正文、不得写出半份/坏文件。
8. **降级熔断（数据 A-2 / A-5）**：`load()` 解析失败或读超限时，先把原文件按**时间戳**备份（沿用 `saved-connections.ts` 的 `.corrupt-<ts>` 轮转写法，不再使用单槽 `.corrupt.bak`），置 `storageDegraded=true` 并停止提供正常布局；`save()` **直接拒绝写入**，直到用户人工修复/移走原文件后重启（精简 S-3：删除「从 v3 文件重新导入」这条第二读取通道）。降级状态不得被下一次成功写盘清除。读取失败不得静默返回空布局后照常保存。
9. **删除连接跨文件**：先提交连接删除，再提交页签删除（§3.6、§3.9）；不得声称两个文件有一次原子写。
10. **恢复入口**：读盘/快照恢复一律经 `TabManager.restore`（§1.7）；**保存回执不得调用 `restore`，也不得 `setTabs`**，只更新本地 revision 基线（§4.4、落地 F-4）。
11. **连接文件的第二份页签字段（收口 F-1 第 3 落点）**：`database-workspace.json` 里的 `connection.workbench.queryTabs/activeTabId` 是历史落点。新版读取时由 `sanitizeStoredConnection` 直接剥掉、不进入运行时；写回连接时不再产出这两个字段；`publicConnection` 不再展开它们。旧版回滚后按 `workspace-bindings.tsx:85` 读不到这两个字段，但主页签列表来自被冻结的 layout 文件，所以不会「清空」；**「两侧一致」只在 layout 文件层面成立，不是全局一致**。
12. **读路径 bootstrap 不得回写老文件（收口 F-1 第 2 落点）**：新读路径不得沿用 `resolveReadPath()` 把 `conversation-workbenches/` 下最新会话文件复制到 `workspace-workbench.json`（`conversation-workbench-store.ts:61-75`，写入在 `:69`）。旧文件一旦冻结，新代码永不再写它；首次建 v4 只从旧 layout 文件（只读）迁移，不向旧路径复制任何内容。

**必须删除的写盘逻辑**：`conversation-workbench-store.ts:171-180` 的过渡投影整段删除；`save()` 只写顶层 `tabs`。同步修改 `test/workbench-tabs.test.mjs:149-151` 的投影断言为「磁盘无第二份」。

### 4.2 迁移链

| 来源 | 动作 | 完成判据 |
| --- | --- | --- |
| v1 / v2（`workbench.queryTabs`） | 沿用 `migrateLegacyWorkbenchTabs`：每连接 `queryTabs` → 顶层，`connectionId=该连接 id`、`target={schema: 该连接保存时的 schema}`，再统一打 `kind:'sql'`、`title=name`、`state.text=sql` | 迁移结果与现状 v2→v3 测试一致 |
| v3（顶层 SQL `tabs`） | 逐条转换：`name→title`、`sql→state.text`、`kind:'sql'`、`target{connectionId,schema}` 折成 `connectionId + target.schema`、`binding` 原样（`bindingConnectionId` 折入 `binding.connectionId`）；`activeTabId` 原样；**`lastActiveId` 原样保留**（用户 UJ-14）；删除 `workbenches[*].queryTabs/activeTabId` | 迁移后页签数量、顺序、active、`lastActiveId` 不变 |
| 历史查询列表页签（`queries:*`） | 调用唯一纯函数 `foldQueriesIntoTab(tabs)`：把 `queries:<connectionId>:<schema>` 折叠为对应连接 `home:<connectionId>` 的 `state.list={category:'queries',schema}`；删除该 `queries` 页签记录。**`object:*` 详情页签不折叠，原样保留**（§17.4） | 折叠后每连接只剩一条 `home` 对象列表页签；`activeTabId` 命中 `queries` 时改指 `home`；对象详情页签不被误折叠 |
| 历史中间版本的其他非 SQL 页签 | 除 `queries` 外，若曾落盘非 SQL 页签（含 `object` 详情），迁移按 `kind` 原样保留，**不得套用 SQL 的 `connectionId` 必填规则**（数据 D-4） | 其他非 SQL 记录不被误丢 |
| 写回 | 迁移成功后只写 `workspace-workbench.v4.json`；旧 `workspace-workbench.json` 保留为回滚点，不再写入；**不复制 `.v3.bak`**，旧文件本身就是回滚点 | 旧文件内容与升级前一致；v4 文件存在 |
| 迁移失败 | 保留旧文件、置降级熔断、提示「无法升级，原文件未改动」；**禁止降级为空布局继续保存** | 旧文件可读；不产生空 v4 |
| 丢弃记录 | `sanitizeTabs` 丢弃非法记录前先把原文件按时间戳备份一次；丢弃数 >0 时提示「N 条页签无法恢复，原文件已备份到 X」 | 备份存在；提示可见 |
| 幂等 | 连续读两次 v3 得到同一结果；保存只写 v4，v3 保留但不再更新（不再是「唯一文件」） | `workbenches.*.queryTabs === undefined`；v4 写盘无 `"queryTabs"`；v3 mtime 不再变化 |

**迁移函数落点（落地 C-2，§17 修订）**：在 `shared/workbench-tabs.ts` 新增 `migrateTabsToV4(layout)` 纯函数，并在其内部调用 `foldQueriesIntoTab(tabs)`。`parseLayoutText` **只在 `version < 4` 时调用迁移**；`version === 4` 只走 `sanitizeTabs`，不调用迁移。`foldQueriesIntoTab` 同时作为 `sanitizeTabs` 的前置规范化函数（同一纯函数、幂等），只处理 `queries` 记录；`object` 详情页签原样保留。不新增第二个版本分支。只存在这一条版本分支（删除上一稿 §4.2 末段「`version===4` 时调用 `migrateTabsToV4`」的相反表述）。

### 4.3 内容持久化分级

| 内容 | 落盘 | 说明 |
| --- | --- | --- |
| SQL 正文 / binding / dirty | 是（页签记录） | 正文与绑定是真相；`dirty` 仅作恢复参考，最终以正文重算（§8.1） |
| 执行结果 | 否 | 沿用 pane 内存 + `executionId` 补取 |
| 对象详情状态（`object.state{schema,name,objectKind,view}`） | 是 | 对象身份 + 对象子视图；数据/筛选/分页/草稿不落盘 |
| 对象列表状态（`home.state.list`） | 是 | 分类、库/分组、列表选中项与筛选；列表数据/滚动位置不落盘 |
| 命令正文 / Kafka 步骤 / Redis 历史 | 否 | 会话草稿缓存；是否落盘见 §11 U-6 |
| Nacos `view` | 是 | 草稿 / baseline 不落盘 |
| 知识库草稿 | 否 | 会话草稿缓存；已保存条目在宿主 |
| AI 正文 | 是（`workbenches[*].aiDocument`） | 不进页签记录 |

**约束**：页签恢复 ≠ 内容恢复。凡「未恢复正文」的页签，其渲染器必须能识别空态并给出可理解提示（如命令台空输入框），不得报错（逐 kind 文案见 §2.1）。

**写失败与退出（数据 C-3 / F-1）**：
- 保存失败（超限、磁盘错误、冲突）时，本地保持脏态并在主区常驻一条「本次改动未保存」提示，直到保存成功或用户关闭；不得静默继续或静默退出。
- 关闭窗口/刷新时，Shell 统一在 `beforeunload`/`pagehide` 触发一次尽力而为的立即保存；浏览器不保证异步请求完成，因此有未保存正文时仍要弹确认。500ms 去抖窗口内的最近输入可能丢，这是已知取舍，验收不得声称零丢失。
- 结果不落盘：恢复后结果区显示「结果未恢复」（§2.1），不用空结果冒充未执行。

### 4.4 运行时只有一份 + 多窗口安全规则

- `TabManager` 是唯一客户端页签状态；`DatabaseWorkspace` 降级为传输层：首次下发初始布局、接收保存回执、转发远端更新。删除其本地镜像与 1500ms 静默猜测（`database-workspace.tsx:144-153`、`:193-202`）。
- **修复 `tabSeeded` 一次性**：种子不能只在首次快照执行。改为「快照 `revision` 比本地基线新且本地无待存结构/正文变更」时调用 `restore` 再次采纳（`workbench-shell.tsx:86`、`:93-103`）。
- **`revision` 落盘（落地 D-1 / 数据 B-2）**：布局顶层 `revision` 是**整份文件**修订号，任何落盘变更（结构或正文）都 +1。`DatabaseWorkspaceSnapshot` 携带它，`saveWorkbenchTabs` 入参带 `baseRevision`，回执返回最新值。写前重新读盘比对 revision：不一致即拒绝写入并提示刷新，不拿内存缓存整份覆盖。这样不依赖「两个窗口是否同一进程」。
- **结构定义（落地 C-6）**：结构 = 页签 id 集合 / 顺序 / `kind` / `target`。`active` 不进结构；`binding` 属内容元数据，随正文保存。该定义只用于 §4.1 约束 5 的保存去抖，不再用于冲突分类。**对象列表状态 `home.state.list` 属内容元数据，不进入结构定义**；两个窗口同时改列表选中/筛选按整份 `revision` 冲突处理，不新增对象级修订号、不合并（§17.4）。
- **不做逐页签正文修订（精简 S-2）**：删除上一稿的 `contentRevision` 与「结构/正文冲突类型 + 合并 + 二选一 UI」。多窗口只做**整份 revision 拒绝**这一种保护：不同页签同时编辑也按整份冲突处理，提示刷新，不自动合并。
- **自我回执（数据 8.3）**：保存回执只把本地基线更新为回执 `revision`，**不触发 `restore`、不写页签数组**；快照 `revision` ≤ 本地基线时忽略其页签部分。这是删掉 1500ms 静默窗口后的唯一替代。

| 情况 | 行为 |
| --- | --- |
| 远端 revision 变化，本地无未保存改动 | 整份采纳远端，经 `restore` 重建运行时页签 |
| 本地有未保存改动（结构或正文），磁盘 revision 已更新 | **拒绝写入并提示**「页签已在另一窗口更新，请刷新」；本地内存保持不变（可先复制正文），不自动合并、不二选一 |
| 远端删除连接 | 按 §3.9 的「远端删除到达另一个窗口」处理：先转 missing，有脏项先确认，无脏项才清理；SQL 最终留 missing |
| 快照 revision 未变或更旧 | 忽略页签部分；正常保存本地改动，回执更新基线 |

**约束**：
1. 只有一种冲突类型：整份 `revision` 不一致。统一提示「已在另一窗口更新，请刷新」，不再分 `structure` / `content`。
2. 不做自动合并算法、不做逐页签正文比对、不做二选一 UI（精简 S-2）。多窗口并发编辑不是当前产品场景；先做整份拒绝保护。
3. 拒绝写入后本地内存不得被远端覆盖；用户可先复制正文，再刷新采纳远端。刷新后经 `restore` 以磁盘为准。
4. `workbenches`（AI 文档、schema、可见库）写入前同样重读文件、只改目标连接自己的条目，沿用同一 `revision` CAS；不得用整份内存缓存覆盖其他连接的 workbench。
5. **只有 SQL 正文与 AI 文档落盘**。对象网格草稿、Nacos 配置草稿、命令/知识库草稿都是内存态，按窗口独立，不参与多窗口判定（数据 E-2）；不要为它们设计持久化或版本号。

### 4.5 旧客户端与回滚（由文件名隔离，不写兼容层）

旧客户端 seed 把所有持久化项当 SQL 并解引用 `tab.target.connectionId`（`workbench-shell.tsx:96-100`），无法读 v4。本版不写兼容层，改用**文件名隔离**（§4.1）：

1. 旧客户端只认 `workspace-workbench.json`（v3），新客户端只写 `workspace-workbench.v4.json`；两者互不读取对方文件，因此旧客户端不会把 v4 判坏、清空或整份覆盖。
2. **回滚**：装回旧版即可，它继续使用升级时刻冻结的 v3 文件；升级后到回滚前的编辑只在 v4 里，回滚期间看不到，重新升级后仍以 v4 为准。
3. **不提供从 v3 重新导入（精简 S-3）**：回滚期间在旧版产生的编辑不会自动回到新版；如确有需要，由用户人工处理文件。不设 mtime 比较、不设导入按钮、不做常驻双文件合并或版本协商。
4. 混合版本多窗口不再需要门控：各写各的文件；`workspace-workbench.json` 只由旧版写，v4 只由新版写。

## 5. 关闭确认：唯一入口

### 5.1 流程

```
WorkspaceTabs.onClose(id)
  → WorkbenchShell.requestClose(id)          // 唯一入口
  → buildClosePlan(tab)
       读 tab.dirty + kind 的 closePolicy
  → save-confirm     : 取消 / 不保存关闭 / 保存并关闭（有保存句柄才出现第三键）
  → discard-confirm  : 取消 / 放弃并关闭
  → none             : 直接关闭
  → TabManager.close(id)
       · 移除页签记录（下一次保存即生效）
       · 只清该页签自己的临时态（滚动、浮层、选中）
       · 不清会话草稿缓存（§10）
```

**约束**：确认策略与文案可不同，通道只有一条；`buildClosePlan` 由 kind 推导，`WorkbenchShell` 不写 `surface` 分支。**保存并关闭失败时不得关闭页签**：留在原页签、显示失败原因；用户可改为「不保存关闭」或取消（数据 E-3）。

### 5.2 策略矩阵

| kind | dirty 条件 | 策略 | 按钮 |
| --- | --- | --- | --- |
| SQL（有 binding） | 正文/标题/简介/标签与条目版本不同 | `save-confirm` | 取消 / 不保存关闭 / 保存并关闭 |
| SQL（无 binding） | **正文非空**（不是「与初始文本不同」） | `discard-confirm`（P-3） | 取消 / 放弃并关闭 |
| 对象详情（`object`，表/视图/Topic） | `changed / draftRows` 为真 | `discard-confirm` | 取消 / 放弃并关闭 |
| Nacos | 配置草稿 ≠ baseline | `discard-confirm` | 取消 / 放弃并关闭 |
| 命令 / 知识库 | 无页签级脏态 | `none` | 直接关 |
| 对象列表（`home`） | 无页签级脏态（列表只读） | `none`（不可关闭） | — |
| AI | 宿主文档自动保存；失败态暂不拦 | `none`（暂定，§11 U-3） | 直接关 |

**对象列表与对象详情的关闭语义（§17.3）**：对象列表页签就是每连接的 `home`，`closePolicy='none'`，§5.1 的 `requestClose` 对它不生效；对象详情是独立 `object` 页签，可按上表 `discard-confirm` 关闭。打开另一个对象详情只复用/激活自己的页签，不影响对象列表页签；对象列表本身没有草稿，不需要切换确认。

**未绑定 SQL 的语义澄清（用户 UJ-16）**：正文虽然随页签落盘，但关闭会移除页签，下一次保存正文即从磁盘消失。重启后正文还在，用户最容易以为「已经保存」；因此只要正文非空就必须确认，不因「重算为未脏」而直接关。完全空白的页签直接关，避免无意义弹窗。

### 5.3 必须删除的旧通道

| 旧通道 | 位置 | 处理 |
| --- | --- | --- |
| `NavigationConfig.beforeClose/onClose`、全局 `config` | `workspace-navigation.ts:5-11`、`:16`、`:35` | 删除 |
| `useWorkspaceNavigation` / `useNavigationConfiguration` / `initialize` / `configure` | `workspace-navigation.ts:13-44`、`:46`、`:48-51`；`source-workspace.tsx:8`、`:89`、`:106`、`:163`；`workspace-sources.tsx:8`、`:40`；`workbench-shell.tsx:84` | 删除（M-1）。`useWorkspaceNavigation` 整体删（页签状态由 `TabManager` 接管），`navigation` 改为必填注入，删除 `LocalSourceWorkspace` 本地回退分支（收口 D-3） |
| 源内 `requestClose` 分支 | `source-workspace.tsx:48`、`workspace-bindings.tsx:414` | 只保留统一入口 |
| Nacos `beforeClose` | `nacos/workspace.tsx:353` | 改为描述符 `closePolicy` + `dirty` 上报 |
| 对象 `close-page` guard | `object-workspace.tsx:113-118`；`workbench-shell.tsx:197-200` | 对象详情页签仍可关闭，但关闭确认统一走 `tab.dirty` + `buildClosePlan`；删除对象自己的 close-page guard |
| 删除连接 `allowNavigation(..., 'delete-connection')` | `database-workspace.tsx:383-385`；`navigation-guard.ts:3` | 删除；统一并入 §3.6 的 `deleteConnectionPlan`（终审阻塞 4） |

**保留的 guard**：`beforeunload`（`navigation-guard.ts:19-25`）保留，但**注册点收敛为 `WorkbenchShell` 一处**：读取所有 `tab.dirty` + 编辑器级脏项，统一决定是否提示（用户 F-3）。对象/Nacos 不再各自注册导航拦截。**删除顺序约束**：必须先落地这个统一注册，再删对象/Nacos 的 `useNavigationGuard` 调用；先删后补会丢失关程序时的草稿提醒。两类编辑器脏数据（AI 文档、Redis Key 编辑）仍作为 `deleteConnectionPlan` 的条目参与同一次确认，不单独弹窗（§3.6）。

### 5.4 删除连接时的批量确认

按 §3.6 只有一条通道：先构建一次 `deleteConnectionPlan`（含将被删除的**全部页签**与编辑器级脏条目），再弹一次确认，再一次性删除。不得逐页签弹多个对话框，也不得在 plan 之前再调一次旧的 `delete-connection` guard。

## 6. 默认页签与三态占位

### 6.1 删除 initialize（M-1）

- 删除 `useNavigationConfiguration`、`initialize`、`configure` 及全局 `config`。
- 任何组件挂载不得批量重置页签集合。删除后 `TabManager` 只暴露 `open / close / patch / activate / ensure / restore`，不提供 `setTabs / initialize`（`workspace-navigation.ts:13-44` 整体替换语义退出）；`restore` 的调用边界见 §1.7。
- 数据源不再声明 `initialItems / initialActive / fallback`；默认集合改由描述符 `defaults` + §6.2 创建。
- 删除 `configure` 后，工作区外壳（任务菜单/提示/附加区/状态行/右栏）统一走 §1.8 的 `chrome(tab, ctx)`，不得保留第二份全局配置；`toolbar` 无生产者，直接删除。

### 6.2 `ensureConnectionDefaults(connection)`

**职责**：
1. **home 缺失即补**：只要 `home:<connectionId>` 不在集合中就 `ensure` 一条，与「该连接是否还有其他页签」无关。
2. **默认集合只补一次**：当且仅当 `tabsOfConnection(connection.id)` 为空时，按连接族补建完整默认集合；已有页签的连接不会复活 `ai/knowledge` 等可关页签。
逐条 `ensure`，绝不全量替换。

| 连接族 | 集合为空时的默认集合 | 已有页签时 | 说明 |
| --- | --- | --- | --- |
| SQL | `home` | 只补缺失的 `home` | `home` 是对象列表页签（表/视图/查询列表）；对象详情 `object` 不默认建 |
| Kafka | `home`、`ai`、`knowledge` | 只补缺失的 `home` | `home` 是对象列表页签（Topic/消费组）；对应现状 `DEFAULT_COMMAND_TABS` 的 `overview/ai/knowledge`（`default-tabs.ts:9-14`）；Topic 详情是独立 `object` 页签，不默认建 |
| Redis | `home`、`ai`、`knowledge` | 只补缺失的 `home` | `home` 保持现有总览（Key 列表/详情内嵌）；本次不新增对象列表，也不改造成对象页签 |
| Nacos | `home` | 只补缺失的 `home` | `home` 保持 Nacos 总览；配置/服务详情仍是独立 `nacos` 页签 |

**home 的渲染分派**：`home` 是统一 kind，渲染器按连接族选择——SQL → 对象列表（表/视图/查询列表）；Kafka → 对象列表（Topic/消费组）；Redis → 现有 Key 总览；Nacos → Nacos 总览。只有 SQL/Kafka 的 `home` 是「对象」列表页签，标题固定「对象」；Redis/Nacos 的 `home` 保持原总览标题。对象详情不塞进 `home`：SQL 表/视图与 Kafka Topic 的详情走独立 `object` 页签。不得为每族再造一个 home kind，也不得在默认集合里补 `object`/`queries`；`queries` 已不是页签。

**触发点（全部幂等）**：
1. 左树选中连接（`pick`）后。
2. 新建连接成功、重新连接成功、远端新增连接落地后（现状走 `rememberActive`，不经 `pick`；用户 UJ-02）。
3. 重启恢复完成后，对 `lastActiveId` 指向的连接检查一次；**恢复集合为空也必须执行这一次检查**，不得跳过（但连接快照为空时顺延，§3.5）。
4. 「对象」任务动作被点击时，若 home 不存在先 `ensure` 再 `activate`；左树点连接行/库名/分组/查询列表只 `patch` 列表选中/筛选，不激活；左树点表/视图/Topic 走 `open(object)` 打开详情并激活（§17.2）。

**禁止**：
- 补建不得改变 `activeTabId`（P-1）；只有用户显式点「对象」页签才激活列表。对象列表选中/筛选只 `patch` `home.state.list`，不得补建 `queries` 页签；表/视图/Topic 详情必须走 `open(object)`，不得塞进 `home`。
- 不得因为关闭可关页签而复活 `ai/knowledge`：它们只在集合为空时随默认集合创建；home 不可关闭，正常情况下不会缺失，缺失只可能来自迁移/自愈，补回不算复活。
- 不得以连接 id 为依赖的 `useEffect` 做整表重置；**只允许** §3.5 的恢复完成后一次检查，其余挂载期调用一律禁止。
- home 补建同样受 §7 上限准入约束：超限时提示并不插入，**不得为补 home 驱逐或关闭其他页签**。

**home 不可关闭**：`closePolicy=none`（`closable` 由它派生，不单独设字段）；关闭入口对它不生效。

**不做跨连接全局首页**：`home` 一律连接级（id 含 `connectionId`），对应 A 的 T-4 取「不存在工作台唯一首页」。

### 6.3 三态占位（M-7 / D10）

所有渲染器统一先解析目标，再决定渲染：

| 状态 | 判定 | 占位内容 | 允许动作 |
| --- | --- | --- | --- |
| `ready` | 连接存在且 `live` | 正常内容 | 全部 |
| `offline` | 连接存在且 `!live` | 「目标未连接」+「连接」按钮；页签正文/草稿只读展示 | 连接、复制（SQL）；禁止执行 |
| `missing` | 连接不存在（**不再用 `configRevision` 判定重建**） | 「目标连接已删除」；SQL 显示「复制 SQL / 改目标」；非 SQL 显示「关闭此页签」 | SQL 复制/另存/**改目标**；其余仅关闭 |

**约束**：
- 禁止 `contexts.current.get(key)!` 形式的非空断言；取不到上下文即 `missing/offline` 占位。
- 占位不得挂载连接宿主，不得发起远端请求。
- 占位状态由 `resolveTabTarget` 统一产出，各源不得自行判断。
- 无连接的 `missing` SQL 允许改目标：选择现存连接后重新走 `resolveTabTarget` 与绑定校验（§3.8）；绑定失效时只派生 `bindingValid=false`，不写页签字段。
- `missing` 时 SQL 页签必须继续显示正文（只读），并提示「目标连接已删除」；非 SQL 只提供关闭。用户可复制/另存/改目标，不得让页签变成空白。**对象列表（`home`）不可关闭**：连接存在但 `state.list` 选中的表/视图/查询列表项已不存在时，只清空该选中项并保留列表，不自动打开详情、不新建页签（§17.4）。对象详情页签随连接删除，不制造 `missing` 对象详情。
- **不做同名连接主动提示（精简 S-9）**：缺失页签只提供复制/另存/手动改目标，不追加「发现同名连接 / 改到此连接」。

## 7. 数量上限与裁剪（M-8）

### 7.1 两个函数，两种职责

| 函数 | 触发时机 | 做什么 | 不做什么 |
| --- | --- | --- | --- |
| `sanitizeTabs(value)` | 读盘 / 保存 / 快照 | 按 kind 校验结构、丢弃非法项、去重 id；**不重算哈希、不截断 id** | **不按数量裁剪**；不 `slice` 截断 id；不套用 SQL 的 `target` 必填规则校验非 SQL |
| `TabManager.open/ensure` 的准入检查 | 新建页签时 | 超限拒绝新增并提示 | 不删已有页签 |

**按 kind 的校验规则（数据 D-3，§17 修订）**：`sql` 必须有 `connectionId`、`target.schema` 与 `state.text`；`object` 必须有 `state.schema/name/objectKind/view`（`objectKind` 仍为 `string`，常见取 `table|view|topic`，不因新增取值丢弃页签）；`nacos` 必须有 `state.namespaceId/group/subject/key/view`；`command`/`knowledge`/`home`/`ai` 只要求 `id/kind/connectionId`。`home.state.list` 若存在，必须校验 `category` 取 `tables|views|queries|topics|groups`，`schema/group/name/filter` 若存在必须是字符串；非法列表状态丢弃并回落到该连接族默认分类（SQL `tables`、Kafka `topics`），不得因此丢弃整个 `home` 页签。`queries` 不再是合法 tab kind，历史记录由 §4.2/§17.4 的 `foldQueriesIntoTab` 折叠；`object` 详情页签仍合法且原样保留。非 SQL 缺少 `target` 是正常形态，不得因此丢弃。

**必须删除**：现有 `sanitizeWorkbenchTabs` 的 `value.slice(0, WORKBENCH_TAB_MAX)`（`shared/workbench-tabs.ts:82`）与 `WORKBENCH_TAB_MAX = 24` 对统一集合的直接作用。24 是 SQL 时代的单类上限，统一后会静默裁掉对象/Nacos/命令页签；`sanitizeTab` 的 `id.slice(0, TAB_ID_MAX)`（`shared/workbench-tabs.ts:58`）同样删除，改为保留完整 id（§1.5，不引入哈希）。

### 7.2 上限行为

- 总量与分 kind 配额分开计量：`total <= UNIFIED_TAB_LIMIT`，且 `count(kind) <= QUOTA[kind]`。**查询列表不单独计 kind 配额**：它是 `home.state.list` 的一个分类，不增加页签数；**对象详情 `object` 仍按 `QUOTA.object` 计量**，每个表/视图/Topic 详情各占一条（§17）。
- 超限时：拒绝本次 `open/ensure`，保留现有页签不变，向用户提示「页签数量已达上限」，并在提示里提供「关闭此连接的全部页签」批量入口（一次确认，复用 `close` 循环，不新增 API）。不允许只给一句提示让用户逐条关（用户 UJ-03 / UJ-18）。
- **数值只准占位（终审裁决 + 精简 D-3）**：`UNIFIED_TAB_LIMIT`、各 `QUOTA[kind]` 定义为集中具名常量，值标注 `@pending-measurement`（待 v4 文件体积与保活内存实测），文档与注释不得把占位值写成定值；实测后只改一处（§11 U-1）。**删掉「`>= 24`」这个写法**：24 是 SQL 单类旧上限，不是统一总量下限；临时下限改为「不低于现状各 kind 可开数之和」，由实施者按连接族统计后填入占位常量。
- **单条字段上限（数据 C-2）**：沿用现状具名常量——SQL/AI 文档正文 `SQL_FIELD_MAX_LENGTH = 32768`、标题 `TAB_NAME_MAX = 80`、schema `SCHEMA_MAX = 128`、id `TAB_ID_MAX`（现状 160，标 `@pending-measurement`，待统计真实最大 id）。超限时**拒绝保存并指出字段**，保留原文件；不得 `slice` 静默截断。AI 文档不设独立字符上限，但写入前按整份 `LAYOUT_MAX_BYTES` 预检，加入该条会超整份时拒绝该条并提示。
- **整份写前校验**：`save()` 序列化后校验字节数（沿用 16MB，具名常量 `LAYOUT_MAX_BYTES`）；超限时拒绝写入、保留原文件并返回错误，不得截断 `tabs`、不得写出半份/坏文件。提示必须给出可操作出路（「关闭部分页签」/「缩短超长正文」/「先导出」，按已有入口择一呈现），不能只说「保存失败」。
- **读盘超限/损坏**：进入 §4.1 约束 8 的降级熔断，不再「备份后返回空布局继续保存」。UI 显示「页签数据读取失败，已停止写入；原文件已备份到 X」，提示人工修复/移走后重启（不再提供「从 v3 文件重新导入」，精简 S-3）；恢复前任何自动保存路径（`activate`、`#layout` 补齐、AI 文档保存）都必须被拒绝。
- 读盘遇到历史**页签数量**超量（文件仍在字节上限内）：照常读入（`sanitizeTabs` 不按量裁剪），显示「当前 N 条，超过上限，请自行关闭」并提供批量关闭；新建页签仍按上限拒绝。整份**字节**超限是另一回事，按 §4.1 约束 8 熔断，不读入空布局。

### 7.3 裁剪的合法情形

只允许以下四种「减少」：
1. 非法/损坏记录被 `sanitizeTabs` 丢弃（丢弃前先按时间戳备份原文件，`N > 0` 时提示用户）。
2. 用户显式删除连接（§3.6）或关闭页签。
3. §3.9 的孤儿页签自愈。
4. 用户在人工修复/移走损坏文件后重启，由正常读路径重新加载（不提供「从 v3 文件重新导入」入口）。

其余任何「因为超量、截断或降级而丢页签」都视为缺陷。

## 8. 脏状态与正文一起存

### 8.1 SQL：正文 + dirty 同一条记录

- 持久化字段：`state.text` 与 `dirty` 同属一条 `SqlTab`，写入同一份 `tabs` 数组。
- **恢复时以正文重算为准**：落盘 `dirty` 只用于恢复首帧（避免闪烁），渲染器初始化后必须按正文/绑定重新判断并 `patch({ dirty })` 覆盖。有绑定 SQL 比较「正文/标题/简介/标签 vs 条目当前版本」；无绑定 SQL 以恢复的 `state.text` 为初始文本，重算为未脏；对象/Nacos 按组件初始状态重算。
- 保存语义不变：`dirty` 只表示「与已保存条目版本不同」，不改变知识库保存流程；`save-confirm` 的第三键仍调用页签注册的保存句柄。
- 未绑定页签的「初始文本」：创建时为空串；恢复时为磁盘上的 `state.text`。只有偏离初始文本才算 dirty；但**关闭确认按「正文非空」判定**（§5.2），两者不是同一判据，不得互相替代。

### 8.2 其余 kind：dirty 不落盘

- 对象详情（`object`）、Nacos 的 dirty 由渲染器实时上报，关闭或重启后重新计算（草稿本就不恢复，不能宣称「已保存」也无需标脏）。
- 命令、知识库、ai 不产生页签级 dirty（§2 表）；对象列表（`home`）也不产生页签级 dirty，列表只读。
- 写盘时集中剥离非 SQL 的 `dirty` 字段，避免脏标记随身份一起被误恢复。

### 8.3 上报接口

- 渲染器调用 `TabManager.patch(id, { dirty })`；页签条只读 `tab.dirty`。
- **绑定回写也走同一个 `patch`**：`patch(id, { binding, dirty })`（`binding` 内含 `connectionId`），白名单见 §1.6；不得直接改页签对象。回写时机见 §2 第 8 条。绑定是否失效由解析期派生，不写回页签。
- 禁止各源自建 dirty Map / registry 与页签条并行（现状 Nacos `dirty` map、SQL 页签内字段两套）。
- 关闭、删除连接、批量确认都读同一个 `tab.dirty`。

## 9. AI 页签与查询列表（对象列表页签内）

### 9.1 `ai:<connectionId>`

- 建模为独立 `kind:'ai'`，每连接一个（M-11）。
- 正文是宿主执行文档（`use-execution-document`，按连接），**不写入页签记录**，避免正文进入布局文件。
- 创建入口：命令任务菜单「AI 查询」；SQL 侧沿用现有入口。
- 关闭策略 `none`（暂定）；删除连接时作为纯路由页签删除，宿主文档未保存作为 `deleteConnectionPlan` 的编辑器条目参与同一次确认（§3.6），不再单独弹 guard。
- 恢复：只恢复页签身份；正文由宿主文档自行恢复。

### 9.2 查询列表（对象列表页签内的分类）

- 查询列表不再是独立页签，不再有 `kind:'queries'` / `queries:<connectionId>:<schema>` id；它是对象列表页签 `home` 的 `state.list = { category:'queries', schema }`（§17）。
- 左树「查询」入口只更新对象列表的分类/选中，不新建页签、不激活「对象」页签；用户点「对象」页签才显示。
- 字段：`state.list.category='queries'` 与 `state.list.schema`；页面只读查询列表，不持有草稿。
- 关闭策略：对象列表页签不可关闭；删除连接时随 `home` 删除。
- 恢复：随对象列表页签恢复 `state.list`；同一连接同一时刻只有一个查询列表分类（不再按 schema 多开页签）。

### 9.3 与 `knowledge` 的边界

- `queries` 是对象列表页签内的「查询列表」分类，`knowledge` 是经验库；两者不合并（B §4 D-知识库）。
- SQL 侧是否默认打开 `knowledge` 见 §11 U-8；本规范只保证 kind 存在、可按需打开。

## 10. 关页签保留草稿（M-12）

### 10.1 会话草稿缓存

| 项 | 规定 |
| --- | --- |
| 存放位置 | **连接宿主层**持有的普通 `Map`（不是新组件，O-7）；每个连接宿主一份，随宿主释放而释放 |
| 键 | `(connectionId, kind, contextKey?)`；`contextKey` 用 Redis 库 / Kafka 执行上下文等现有维度 |
| 内容 | 命令正文、Kafka 步骤、Redis 历史、知识库草稿、知识库编辑中的标题/摘要/标签 |
| 生命周期 | 关页签**不清**；删除连接清该连接全部键；页面重载清空 |
| 淘汰 | 草稿缓存挂在连接宿主，**不参与页签面板的 32MB 字节预算与面板数量淘汰**（数量上限待实测）；页签面板被淘汰不影响草稿。面板淘汰仍用 `retained-workspace.tsx:41` 的 `pending/dirty` 钉住规则 |

### 10.2 与页签的关系

- 关闭页签 = 移除页签记录 + 释放该页签的面板；不等于清草稿。
- 重新打开同 id 页签时，渲染器先读连接宿主的会话缓存作为初始值；因此「关页签再打开，正文还在」。**对象列表页签（`home`）不可关闭，不适用本条重开语义**；对象详情页签（`object`）可关闭，重开语义仍适用；列表选中/筛选切换不等于重开页签，也不走草稿缓存（§17.3）。
- 重启后不恢复：这是既有行为（盘点 §3.6），UI 不得暗示草稿已持久化。命令/知识库页签在关闭程序或重载前必须可见地标注「仅本次会话」——放进该页签**已有的**副标题或状态行，不新增标注组件或第二套 UI（精简 S-13）。
- 命令/知识库没有页签级 dirty，因此关闭页签不确认；但删除连接时它们的宿主草稿仍要作为编辑器条目进入 `deleteConnectionPlan`（§3.6），不能漏确认（数据 F-4 表格）。

### 10.3 必须保留的现状能力

现状命令/知识库草稿挂在连接容器之上，关页签不丢；`RetainedWorkspaces` 已按 `pending/dirty` 钉住面板（`retained-workspace.tsx:41`）。重写时：草稿缓存必须上移到**连接宿主层**，页签面板仍按 `pending/dirty` 钉住；两层都不得退化成「关闭即丢」或「淘汰即丢脏草稿」。

## 11. 未决项

未决项的共同要求：正文中已写死的行为先按规范实现；下表只留「数值、交互形态、仓库外契约」。任何一项不得用临时猜测值写进代码而不登记。

| # | 未决内容 | 缺什么依据 | 由谁定 | 实施时的兜底 |
| --- | --- | --- | --- | --- |
| U-1 | 页签总量上限与分 kind 配额的具体数值 | 缺 v4 文件大小与保活内存实测；现状只有 SQL 的 24 和 16MB 文件上限 | 性能实测 + 产品 | 集中具名常量占位并标 `@pending-measurement`；临时下限为「不低于现状各 kind 可开数之和」（不写 24） |
| U-2 | 多窗口冲突的提示文案 | 缺产品裁决 | 产品 | 行为按 §4.4 已定为「整份拒绝 + 提示刷新」；只留文案细节 |
| U-3 | AI 文档有未保存修改时，关闭页签是否确认 | 缺产品裁决；现状只在 `beforeunload` / 删连接守 | 产品 | 暂定 `none`；宿主文档自动保存为准 |
| U-4 | 宿主关闭侧边栏 / 整个工作台是否卸载正文、是否需要确认 | 仓库内追不到调用方（盘点 §9.4） | 宿主平台 | 不在本规范设计；保留 `beforeunload` guard |
| U-5 | Kafka「每条命令一个结果页签」是否升级为工作区页签 | 缺产品裁决；现状是页内页签 | 产品 | 保持页内，不进 `UnifiedTab` |
| U-6 | 命令正文（Kafka / Redis）是否落盘 | 缺产品裁决与体积评估 | 产品 | 不落盘（现状行为）；会话缓存保留；不新增凭证扫描/脱敏/审计设计 |
| U-7 | 面板淘汰后用 `executionId` 补取结果是否全源覆盖 | 盘点 §9.6 未逐源验证 | 实施者（逐源实测） | 先保留现有补取，不承诺「全覆盖」 |
| U-8 | SQL 连接是否默认创建知识库页签 | 缺产品裁决；现状 SQL 无独立知识库页签 | 产品 | 不默认创建；kind 已备好按需入口 |
| U-10 | `home` 是否允许用户关闭 | 缺产品裁决；现状 SQL/Nacos 的 home 不可关 | 产品 | 规范定为不可关闭；若改，必须补恢复路径 |
| U-12 | 页签拖拽排序 / 分组 / 固定 | 缺产品需求 | 产品 | 不做；顺序沿用列表顺序 |
| U-13 | 页签面板保活预算（字节上限沿用 32MB；面板数量上限待定） | 缺页签规模下的内存实测；现状 20 是按连接计数的旧值，页签化后语义已变 | 性能实测 + 产品 | 32MB 字节上限沿用；面板数量上限标 `@pending-measurement`（不写成定值），`dirty/pending` 钉住不淘汰；被淘汰面板只丢组件态，不丢正文/草稿 |

**已从本表移出的两项**：U-9（批量关闭）改为直接实现，复用 `close` 循环，见 §7.2；U-11（混合版本读 v4）由文件名隔离解决，见 §4.5。二者不再算未决。

## 12. 被砍掉的过度设计与边界

### 12.1 按互评裁决不做

| # | 砍掉项 | 本规范的处理 | 替代 |
| --- | --- | --- | --- |
| O-1 | 独立 `ResultStore` | 不新建 | 沿用 pane 内存 + `executionId` 补取；结果不落盘 |
| O-2 | SQL 正文外置到 per-ticket 文档库 | 首版不做 | 正文存 `SqlTab.state.text`；不为它新建文档库与两阶段写 |
| O-3 | 多窗口冲突提示 UI / 优先级 | 只做最小提示 | 整份 `revision` 不一致即拒绝写入并提示刷新；不做合并、不做正文二选一（精简 S-2） |
| O-4 | 描述符 `retargetable` / `listByConnection` / `persist` | 不设为方法 | 按 `kind` 推导；本地 filter；集中映射函数 |
| O-5 | Kafka / Redis 拆成两个 surface | 不拆 | 一个 `command` kind，按连接 `dialect` 选渲染器 |
| O-6 | 分 kind 配额数值 | 不拍板 | 只定「超限拒绝新增、不静默裁」；数值见 §11 U-1 |
| O-7 | 新增 `ConnectionHost` 组件 | 修订：允许一个不渲染 DOM 的按连接宿主组件 | hook 无法放入 `Map`；该组件只调 hook、不渲染、不占淘汰预算（§1.3）；不新建可见组件 |

### 12.2 明确不并入页签的东西

- **对象列表**：表列表、视图列表、查询列表、Kafka Topic/消费组列表都是对象列表页签 `home.state.list`，不是独立页签；不得为它们再开 tab（§17）。
- **对象详情不是列表**：表/视图/Topic 详情仍是独立 `object` 页签，不得塞进 `home`（§17.1）。
- Nacos 配置/服务详情仍走独立 `nacos` 页签，不并入对象列表（§17.1 第 3 条）。
- Redis Key 详情保持现状，内嵌在 Redis 总览/命令页内，不新开页签（§17.1 第 3 条）。
- SQL 多语句结果页签、归档结果页签。
- Kafka 每条命令的结果页签。
- Nacos 配置页内「详情/编辑/历史/监听者」分段（只把**当前选中视图**提升为 `state.view`）。
- 对象详情页内「维护表结构」浮层。
- 知识库弹窗内的相似列表/合并/归档（页内浮层）。

这些仍由各自渲染器内部管理，不进入 `TabManager`，不落盘。

### 12.3 本轮明确不做（新增项的反面）

| 不做什么 | 用什么替代 | 理由 |
| --- | --- | --- |
| 不做墓碑 / 删除日志字段 | 固定「先删连接、后删页签」顺序 + §3.9 自愈 | 顺序正确后孤儿方向可恢复；墓碑要多一个字段、多一次写盘 |
| 不做 `version > 支持上限` 门控 | 文件名带格式版本（`.v4.json`），旧版只写旧文件 | 旧版根本读不到 v4；门控是为未来预留 |
| 不复制 `.v3.bak` | 旧 `workspace-workbench.json` 冻结为回滚点 | 已有现成文件，无需再复制一份 |
| 不做 fsync / 掉电零丢失承诺 | 沿用 temp+rename，明确只保证进程崩溃不写坏 | 掉电行为需实机验证，不提前加代码 |
| 不新增 `subtitle` 字段 | `describe` 的 `label/title` 带连接名（§1.4） | 现状就是用 label 副文本渲染连接名 |
| 不做批量改目标 / 知识库条目迁移导出 | 逐条改目标（不设同名连接主动提示）；条目保留并告知 | 新入口需要产品交互，当前核心功能未完成 |
| 不做凭证脱敏 / 审计 / 权限 / 多租户等预防性设计 | 现状已有的 Redis 凭证置空逻辑保持原样 | 产品当前没有这些能力，不为将来预留 |
| 不新增按页签保存接口 | 沿用整份 `saveWorkbenchTabs`，用整份 `revision` 做乐观锁 | 改判定不改接口，少一条写入通道 |

## 13. 实施映射、阶段与自检

### 13.1 硬项 M-1~M-15 落点（无缺项）

| # | 硬项 | 规范章节 | 实施动作 | 完成信号 |
| --- | --- | --- | --- | --- |
| M-1 | 删除 `initialize/configure`，挂载不得重置页签 | §5.3、§6.1、§1.8 | 删除 `workspace-navigation.ts` 的 `useWorkspaceNavigation/initialize/configure/config`；删除 `LocalSourceWorkspace` 本地回退与 `workspace-sources.tsx:40`；任务菜单等改走 `chrome(tab, ctx)` | `src/client` 内 `useWorkspaceNavigation\|useNavigationConfiguration\|navigation\.initialize\(\|navigation\.configure\(` 为 0；命令首开用例通过；外壳五项均有来源（`toolbar` 已删） |
| M-2 | 单一所有者/写入者，删除 `queryTabs` 反写 | §4.1、§4.4 | 删除 store `:171-180` 投影；`ConnectionWorkbench` 删两字段；同步宿主 `sanitizeConnectionWorkbench`、客户端读取、`saved-connections` 探测（§14 D-11～D-13）；改测试 | 运行时不读、落盘不写 `queryTabs`；测试断言改为「无第二份」 |
| M-3 | Nacos/命令/知识库/对象详情 id 补 `connectionId`，按 target 渲染 | §1.5、§2、§17 | `idOf` 纯函数按 §1.5；SQL 的 uuid 由调用方生成；渲染只读 `tab.connectionId/target`；**查询列表不再有独立 id，折叠进 `home.state.list`；对象详情仍保留 `object` id** | 两连接同配置/同命令/同对象各自独立；只有一条 `home` 对象列表页签；对象详情可复用 |
| M-4 | 只留一条页签条，删 owner 过滤 / stripFilter / 双层条 | §1.1、§1.3 | 删除 `ownedTabs`、`stripFilter`、外层 SQL 条与内层条二选一 | 页面只有一条页签条；grep 无 `ownerConnectionId` 过滤 |
| M-5 | 统一关闭入口 + 每类策略 + 一个对话框 | §5、§3.6 | `requestClose` → `buildClosePlan`；删四套通道；删连接只走 `deleteConnectionPlan` | 关闭/删连接用例都只出现一套对话框 |
| M-6 | 默认页签显式补建 `ensureConnectionDefaults` | §6.2 | 描述符加 `defaults`；四个触发点接入；home 缺失即补 | 新建/重连/恢复/空集合/缺 home 后都有 `home:<conn>`；命令族空集合有 `ai/knowledge` |
| M-7 | 三态解析 + 占位；禁非空断言 | §6.3 | 所有渲染先 `resolveTabTarget`；删除 `contexts.current.get(key)!`（`:458`） | 指向未选中/已删除连接不抛错 |
| M-8 | 24 改「超限拒绝 + 分 kind 配额」，不静默裁剪 | §7 | 删 `WORKBENCH_TAB_MAX` 与 `id.slice`；`open/ensure` 加准入检查；字段上限与整份字节校验 | 超限提示且已有页签不减；不静默截断单条正文 |
| M-9 | 删连接先聚合确认再删纯路由页签，SQL 留 missing | §3.6、§5.4 | 删旧 `delete-connection` guard；聚合全部页签 + 编辑器脏项一次确认；固定写入顺序 | 用例：脏 Nacos 只确认一次；保存失败整体中止；SQL 保留可复制/改目标 |
| M-10 | SQL 正文 + dirty 落盘；按 kind 联合类型 | §1.2、§4.1、§8.1 | 定义 `UnifiedTab` 联合；`SqlTab` 写 `state.text`/`dirty`（不写 `contentRevision`）；恢复后按正文重算 dirty | 重启后以正文重算脏态；类型无 `Record<string,unknown>` |
| M-11 | `ai` 纳入模型与删除/恢复；`queries` 改为对象列表分类 | §9、§17 | `ai` kind + 描述符 + id + 删除/恢复规则；`queries` 删除 kind，改 `home.state.list.category='queries'` | `ai` 页签可创建、重启恢复身份、删连接被清理；查询列表不再生成独立页签 |
| M-12 | 关页签保留命令/知识库草稿，淘汰延续钉住 | §10、§1.3 | 草稿缓存挂连接宿主；页签面板按 `pending/dirty` 钉住 | 关页签再打开正文仍在；淘汰不丢脏草稿 |
| M-13 | 存储降级熔断与 v4 独立文件 | §4.1、§4.2、§4.5 | `load()` 失败置 `storageDegraded`、按时间戳备份、`save()` 拒写；v4 写 `workspace-workbench.v4.json`，旧文件冻结；不提供 v3 重新导入 | 坏文件/超限文件不产生空布局覆盖；旧版读不到 v4；回滚可用旧文件 |
| M-14 | 多窗口整份 revision 乐观锁 | §4.4 | 落盘 `revision`；保存带 `baseRevision`；写前 CAS，不一致即拒绝并提示刷新；不合并、不逐页签 | 两窗口并发保存只成功一个，另一个提示刷新；快照更旧不覆盖 |
| M-15 | 对象列表收敛：每连接唯一 `home` 承载已有列表；详情独立 `object` 页签复用并激活 | §17 | 删除 `queries` kind 与 per-schema 查询列表页签；新增 `home.state.list`；SQL 表/视图列表、查询列表、Kafka Topic/消费组列表并入；表/视图/Topic 详情继续用 `object`；迁移 `foldQueriesIntoTab` | 点连接行/库名/分组/查询列表不新增/不激活页签；点「对象」页签显示列表；点表/视图/Topic 打开/复用详情并激活；恢复无重复查询列表页签 |

### 13.2 实施阶段（先模型后 UI，小步可回滚）

| 阶段 | 内容 | 完成判据（pass/fail） |
| --- | --- | --- |
| 0 模型、迁移与存储安全 | `UnifiedTab` 联合、id 纯函数（不哈希、不截断）、`sanitizeTabs`（按 kind 校验、不裁量）、v3→v4 迁移、**v4 独立文件名 + 旧文件冻结**、客户端恢复映射同步上线、落盘 `revision`/`lastActiveId`、降级熔断、字段上限与整份写前校验 | 纯函数与迁移测试全绿；旧文件内容不变；只生成 v4；坏文件/超限文件不覆盖、不产生空布局；`grep queryTabs` 运行时与写盘为 0；构建退出码 0 |
| 1 管家、一条页签条与命令族 | `TabManager` 接管；`restore` 句柄；删 `initialize/configure`；`chrome(tab, ctx)` 接管外壳；**命令族 id 迁移 + `home/ai/knowledge` 渲染分派一并完成**；`ensureConnectionDefaults` | 混合工作区「先开 SQL 再首开 Kafka」不重置；V-4 在阶段 1 即绿；只有一条页签条；外壳五项有来源 |
| 2 连接宿主化 | 连接宿主层（`Map` + 不渲染 DOM 的宿主组件）与页签面板层拆分；逐页签渲染；`RetainedWorkspaces` scope 改页签 id **并同步 `retained-workspace.tsx:35` 判据**；去非空断言；孤儿页签自愈 | 切页签后 Nacos/对象草稿仍在；未选中/删除连接/孤儿自愈用例通过；SQL 页面结构截图一致 |
| 3 对象列表 / 对象详情 / ai | 每连接唯一 `home` 承载已有列表（SQL 表/视图/查询列表、Kafka Topic/消费组）；`queries` 页签折叠进 `home.state.list`；表/视图/Topic 详情继续独立 `object` 页签，复用并激活；连接行/库/分组/查询列表只 `patch` 列表，不激活；改 `patch` 上报 `dirty`；绑定 `patch` 白名单；对象列表不可关闭 | 点连接行/库/分组/查询列表不新增页签/不改 active；点「对象」页签显示列表；点表/视图/Topic 打开/复用详情并激活；view 恢复、对象详情关闭确认、删除 missing 可改目标用例通过 |
| 4 命令草稿 | 仅剩「草稿缓存上移到连接宿主」与键 `(connectionId, kind, contextKey)`（id 与渲染已在阶段 1） | 关页签草稿仍在；切连接不串草稿 |
| 5 Nacos | id 加连接；dirty 上报；`view`（含 `config`）持久化 | 同一配置两连接独立；关闭确认生效；重启恢复身份 |
| 6 知识库 | `knowledge` kind；SQL/命令两种渲染器；SQL 侧按需入口 | 两种连接可打开；关页签不丢草稿；重启恢复页签 |
| 7 收口 | 按 §14 删除清单逐项清理第二套实现；删旧字段/旧入口/投影；文档同步 | §13.4 与 §14.2 判据全部满足；四闸门（构建/lint/测试/安全扫描）通过 |

### 13.3 验收断言（含 P-5 合并）

| 编号 | 断言 | 类型 |
| --- | --- | --- |
| V-1 | 序列化任何 `UnifiedTab` 不出现结果/步骤/保存句柄/连接对象 | 纯函数 |
| V-2 | 命令工作区首次挂载前后，页签集合内容与长度不变 | 运行时回归 |
| V-3 | 切到未连接/已删除连接不抛错，显示占位与连接/复制入口 | 运行时回归 |
| V-4 | 冷启动后存在 `home:<conn>`；命令族另有 `ai/knowledge`（阶段 1 即须通过） | 运行时回归 |
| V-5 | 关闭任一脏页签只出现一套对话框；未绑定且正文非空的 SQL 也提示 | 运行时回归 |
| V-6 | 落盘顶层只有一个 `tabs`，`workbenches[*]` 不含页签字段 | 存储 |
| V-7 | v3 迁移后页签数量/顺序不变，`activeTabId` 与 `lastActiveId` 命中 | 存储 |
| V-8 | 断开→重连后 id/target 不变，旧结果判陈旧 | 运行时 |
| V-9 | 删除连接后 SQL 保留 missing，其余页签消失 | 运行时 |
| V-10 | 切连接只改浏览上下文；home 补建不改变 `activeTabId` | 运行时（P-1） |
| V-11 | 重启后 SQL 的正文恢复，`dirty` 按正文/绑定重算，落盘值只作首帧参考 | 运行时（M-10 / 终审裁决） |
| V-12 | 关闭命令/知识库页签后再打开，草稿仍在；淘汰面板不丢脏草稿 | 运行时（M-12） |
| V-13 | 同 id `open` 幂等；`close` 只移除一条；`activate` 不改列表 | 纯函数 |
| V-14 | 同对象重复打开复用同一 `object` 详情页签并激活；不同连接不命中；查询列表不再产生 `queries` 页签 | 纯函数 |
| V-15 | 超限拒绝新增，已有页签不被裁剪 | 纯函数 + 运行时 |
| V-16 | `restore` 是唯一整份替换入口：挂载/数据源/**保存回执**均不能整表替换 | 纯函数 + grep |
| V-17 | 删除 `configure` 后，任务菜单/提示/附加区/状态行/右栏**五项**均能由 `chrome` 产出；`toolbar` 已删 | 运行时回归 |
| V-18 | 绑定保存成功后，`binding`（含 `binding.connectionId`）与 `dirty=false` 同一次 `patch` 生效并落盘 | 运行时 + 存储 |
| V-19 | 删除脏连接只出现一套确认；旧 `delete-connection` guard 不再触发 | 运行时回归 |
| V-20 | 磁盘 `revision` 比本地基线新时，保存被拒绝并提示刷新；不静默覆盖、不合并 | 运行时（可脚本模拟快照） |
| V-21 | 存储超限时拒绝写盘且原文件不变；孤儿页签自愈只删非 SQL 孤儿，SQL 保留 missing | 存储 + 运行时 |
| V-22 | 超长 id 不被截断、不被哈希改写成第二个身份；同前缀不同业务键得到不同 id（超限时拒绝新建） | 纯函数 |
| V-23 | v4 只写 `workspace-workbench.v4.json`，旧 `workspace-workbench.json` 内容不变；按旧版读取路径读旧文件可得升级前数据 | 存储 |
| V-24 | v4 损坏/超限时：按时间戳备份、`storageDegraded` 置位、后续 `save()` 全部拒绝；不产生空布局覆盖；提示可见 | 存储 |
| V-25 | 单条正文 32769 字符：保存被拒绝并指出字段；重启后原内容不缩短（不得静默截断） | 存储 |
| V-26 | 两窗口并发保存：只有一个成功，另一个收到「已在另一窗口更新，请刷新」；不静默覆盖 | 运行时（双窗口夹具） |
| V-27 | 删连接时任一保存失败：删除整体中止，连接/页签/草稿不变，失败项可见 | 运行时 |
| V-28 | 未绑定 SQL 正文非空时关闭出现 `discard-confirm`；正文为空直接关闭 | 运行时 |
| V-29 | 对象/Nacos/命令/知识库/`ai` 恢复后出现 §2.1 的「内容未恢复」提示，不得静默显示为空 | 运行时 |
| V-30 | 同名 SQL/Nacos/对象详情页签的 `label/title` 带连接名（缺失页签只提供复制/另存/手动改目标，不做同名提示） | 运行时 |
| V-31 | 切连接后 active 不变；点另一连接页签时浏览连接跟随；三者不一致时出现提示条 | 运行时（P-1） |
| V-32 | 回滚后 v3 文件完好、旧版可读；新版不回写旧文件、不自动导入 | 存储 |
| V-33 | 对象列表页签未激活时，点击左树连接行/库名/分组/查询列表：页签数量、顺序、active 均不变；`home.state.list` 已更新；主区不跳转 | 运行时回归 |
| V-34 | 点击页签条上的「对象」页签后，才显示最新 `state.list`；不点不显示 | 运行时回归 |
| V-35 | 点击左树表/视图/Topic：打开或复用 `object` 详情页签并激活；同一对象不重复开；对象列表页签不被替换 | 运行时回归 |
| V-36 | 历史布局含多个 `object:*` 与 `queries:*` 时，`object` 详情页签保留，`queries` 折叠为对应连接 `home.state.list`；active 命中 `queries` 时改指 `home`；SQL 页签不受影响 | 存储 + 运行时 |
| V-37 | 对象详情页签 dirty 时关闭出现 `discard-confirm`；对象列表页签不可关闭；两者互不混淆 | 运行时 |

**通过信号**：测试套件退出码 0；构建退出码 0；lint 0；安全扫描 0 高危；涉及页面结构的阶段附截图比对。

### 13.4 删除与收口清单（grep 可验证）

> 本节是快速 grep 清单；每项「为什么可以删、被谁取代、测试怎么改」见 §14 删除清单。两者冲突时以 §14 为准。

| 符号 / 路径 | 处理 | 验收 |
| --- | --- | --- |
| `src/client` 内 `useWorkspaceNavigation`、`useNavigationConfiguration`、`navigation.(configure\|initialize)(` | 删除 | 上述模式在 `src/client` 为 0；不命中主题的 `configure(` 与 `reconfigure(` |
| `NavigationConfig.beforeClose/onClose`、全局 `config` | 删除 | grep 为 0 |
| `ownerConnectionId` 过滤、`stripFilter`、`sqlStrip` | 删除 | grep 为 0 |
| 源侧 `setTabs` 改页签集合 | 改为 `patch/ensure` | grep 仅剩只读 |
| `workbenches[*].queryTabs/activeTabId` 写入 | 删除 | 落盘 grep 为 0（`.bak` 除外） |
| `workbench.ts` 中 `ConnectionWorkbench` 的 `queryTabs/activeTabId` 字段、`sanitizeConnectionWorkbench` 分支、`saved-connections` 旧字段探测 | 删除（迁移读取单独保留）；**顶层布局与 `saveWorkbenchTabs` 的 `activeTabId` 保留** | 类型编译通过；`rg -n "queryTabs" src/host src/shared src/client` 仅迁移/剥离函数命中 |
| `WORKBENCH_TAB_MAX` 直接裁剪 | 替换为 `UNIFIED_TAB_LIMIT` + 准入检查 | `rg -n "WORKBENCH_TAB_MAX" src` 为 0；存储不按量丢 |
| `SANITIZE`：`sanitizeTab` 的 `id.slice(0, TAB_ID_MAX)` | 删除截断，保留完整 id（不哈希） | 超长 id 不被截断成第二身份；超限走准入拒绝 |
| `contexts.current.get(key)!` | 删除（当前仅 `:458` 一处） | grep 无非空断言 |
| `allowNavigation(...,'delete-connection')` / `NavigationReason 'delete-connection'` | 删除；并入 `deleteConnectionPlan` | grep 为 0；删除只弹一次 |
| 保存回执直接 `setTabs` | **回执只更新 revision 基线**，不 `restore`、不 `setTabs` | grep 无第二写入路径；用例 V-16 |
| 恢复时直接信任落盘 `dirty` | 改为渲染器按正文重算并 `patch` | 用例 V-11 |
| `SourcePages` 的 `toolbar/notice/extra/status/side` 字段与渲染分支 | 删除；由 `chrome` 五项承接（`toolbar` 不承接） | 上述五字段 grep 为 0；`WorkspaceFrame` 不再读 `pages.*` |
| 对象工作区 `NavigationConfig.onClose` 中的 `forgetWorkspaceMemory` | **保留**；对象详情页签仍可关闭，关闭后释放该对象内存键 | `onClose` 仍存在；关闭对象详情后内存键被释放 |
| 查询列表页签创建：`openQueriesTab`、`queries:${connection.id}` | 删除；改为 `home.state.list={category:'queries',schema}`（§17） | `rg -n "openQueriesTab|queries:\\$\\{connection\\.id\\}" src/client` 为 0；查询列表不再占用页签 |
| Shell 第二份对象列表选中态：`catalogSelections`、`selectCatalogObject` | 删除；连接行/库/分组/查询列表的选择只存 `home.state.list`；表/视图/Topic 仍走 `open(object)` | `rg -n "catalogSelections|selectCatalogObject" src/client/workspace/shell/workbench-shell.tsx` 为 0；对象详情仍可复用打开 |
| 旧测试的投影断言 | 改为「磁盘无第二份」 | 测试通过 |
| 数据源级 `keepMounted` | 收敛为页签级策略（搜索 `src/client`，排除 `src/client/index.tsx:90` 宿主播栏注册） | `rg -n "keepMounted" src/client -g "!index.tsx"` 为 0；`nacos/workspace.tsx:351`、`workspace-bindings.tsx:411`、`source-workspace.tsx:140/190` 均无残留 |
| 连接文件的 `workbench.queryTabs/activeTabId` | 读取时剥离、写回不再产出、`publicConnection` 不展开（§4.1 约束 11） | `rg -n "workbench\?\.queryTabs\|workbench\.queryTabs" src` 仅迁移/剥离函数命中；连接文件重写后无该字段 |
| 读路径 bootstrap 复制旧文件 | 删除「把会话文件复制进 `workspace-workbench.json`」的分支（§4.1 约束 12） | `rg -n "copyFileSync\(target\|atomicWriteFileSync\(target" src/host/conversation-workbench-store.ts` 无命中；升级后旧文件 mtime 不变 |

### 13.5 逐章自检：每条规范 → 一个具体动作

| 规范条目 | 实现时的具体动作 | 可执行判据 |
| --- | --- | --- |
| §1.1 唯一管家 | 在 `WorkbenchShell` 建 `TabManager`，其余源删除页签写入 | 只有 `TabManager` 内部能写页签数组；外部无 `setTabs` |
| §1.2 联合类型 | 新建 `UnifiedTab` 类型并替换现有 `Tab` 宽松类型 | `tsc` 通过；无 `Record<string, unknown>` 存页签状态 |
| §1.3 保活/草稿 | 连接宿主层按 `connectionId`；`RetainedWorkspaces` scope 改 `tab.id`；草稿挂宿主 | 关页签面板卸载、草稿仍在；宿主不按页签数量淘汰 |
| §1.4 描述符 | 每 kind 注册 `idOf/describe/render/chrome/closePolicy/defaults`（无 `dirty(tab)`） | 七类 kind 均可解析；外壳五项有来源；`label/title` 带连接名 |
| §1.5 id | 实现 7 条 id 纯函数；`TAB_ID_MAX` 占位待实测；不哈希、不截断 | 重复打开幂等；超长键不产生第二身份；SQL uuid 由调用方传入 |
| §1.6 管家 API | 实现 7 个日常操作 + `restore`；删除 `setTabs/initialize/configure` | 单测 V-13/V-16；日常写入无整表替换 |
| §1.7 restore | 冷启动/多窗口/自愈三处经父组件句柄调用；保存回执明确不调用 | 用例 V-16 |
| §1.8 chrome | 删除 `SourcePages` 五个外壳字段，改由描述符提供；`toolbar` 不承接 | 用例 V-17 |
| §2 字段落表 | 按 kind 填 `target/state`，删除 `sub/kind 兼作视图`；绑定走 `patch` | 序列化字段与表一致；绑定回写可观测 |
| §3.1 切连接 | `selectConnection` 只改浏览上下文 + 缺 home 补建；`activate` 反向跟随连接 | 用例 V-10/V-31 |
| §3.2 未打开连接 | 渲染路径先 `resolveTabTarget`；`live` 只读运行时状态 | 用例 V-3 |
| §3.3 断开 | 渲染器按 `offline` 分支禁执行、留草稿；状态行显示连接在线点 | 断连用例 |
| §3.4 重连 | 复用 `tabRunIdentity` 判陈旧 | 用例 V-8 |
| §3.5 重启 | `restore` + 按正文重算 dirty + `lastActiveId` + 快照空时顺延 | 用例 V-7/V-11 |
| §3.6 删连接 | 聚合全部页签与编辑器脏项、一次确认、保存失败中止、固定写入顺序 | 用例 V-9/V-19/V-27 |
| §3.8 重连同名/id | 连接 id 存在性 + 绑定三重校验（不用 `configRevision`）；失效只派生 `bindingValid` | 旧绑定失效不静默回写；用例 V-30 |
| §3.9 孤儿自愈 | 读盘后按连接集合清理非 SQL 孤儿 | 用例 V-21 |
| §4.1 v4 | 只写 `workspace-workbench.v4.json`；删投影；写前校验；降级熔断 | 用例 V-6/V-21/V-23/V-24 |
| §4.2 迁移 | 新增 `migrateTabsToV4`，`version<4` 才调用；`lastActiveId` 保留 | 迁移测试 + 幂等；用例 V-7 |
| §4.4 多窗口 | 落盘单个 `revision`；保存带 `baseRevision`；不一致拒绝并提示刷新；不合并、不逐页签 | 双窗口用例 V-20/V-26 |
| §4.5 回滚 | 文件名隔离；旧文件冻结；不提供 v3 重新导入 | 用例 V-23/V-32 |
| §5 关闭 | `requestClose` → `buildClosePlan` → `close` | 用例 V-5 |
| §5.2 策略矩阵 | `buildClosePlan` 按 kind 产出三/二/零按钮 | 用例 V-5 |
| §6.2 默认页签 | `ensureConnectionDefaults` 四个触发点；home 缺失即补 | 用例 V-4/V-10 |
| §6.3 占位 | 三态占位组件；missing SQL 可改目标；不做同名连接提示 | 用例 V-3/V-30 |
| §7 上限 | 删 `WORKBENCH_TAB_MAX` 与 id 截断；`open/ensure` 准入；字段/整份校验 | 用例 V-15/V-21/V-22/V-25 |
| §8 dirty | `SqlTab` 写 `state.text + dirty`；恢复后按正文重算；未绑定关闭按正文非空 | 用例 V-11/V-28 |
| §9 ai/queries | `ai` 仍是独立 kind；`queries` 改为对象列表 `home.state.list.category='queries'` | 用例 V-14/V-9/V-33 |
| §10 草稿 | 草稿挂连接宿主；页签面板淘汰钉住；标注「仅本次会话」 | 用例 V-12 |
| §11 未决 | 未定数值集中为常量并标 `@pending-measurement`，注释引用对应 U-N | 评审确认无散落魔法数字/无写死数值 |
| §12 砍项 | 无 `ResultStore`、无 per-ticket 文档库、无自动合并 UI、无预防性安全/权限设计 | grep + 评审 |
| §17 对象列表/详情收敛 | 每连接唯一 `home` 承载已有列表；`queries` 折叠进 `home.state.list`；表/视图/Topic 详情仍 `object` 并复用激活；`foldQueriesIntoTab` | 用例 V-33/V-34/V-35/V-36/V-37 |

**结论**：本规范正文全部章节均可落到上表的具体动作；M-1~M-15 全部覆盖，无遗漏。未决项仅限 §11 的数值、交互形态与仓库外契约，不阻塞主干实现；第三轮新增项与删减项见 §15；2026-12-02 对象列表收敛与详情页签见 §17。

### 13.6 终审条目闭环自检

| 终审条目 | 本版改动 | 章节 | 闭环判据 | 结论 |
| --- | --- | --- | --- | --- |
| 阻塞 1：恢复/再 seed 无合法入口 | 新增 `restore(layout)`，限定冷启动/多窗口/自愈三个调用者；明确它只管整份替换，日常增删改仍走五个操作 | §1.6、§1.7、§4.1 约束 10、§4.4 | `restore` 之外无整表替换；数据源/挂载/回执不得调用 | 闭环 |
| 阻塞 2：删 `configure` 后外壳无承接 | 新增描述符 `chrome(tab, ctx)`，接管任务菜单/提示/附加区/状态行/右栏；`toolbar` 无生产者直接删除 | §1.1、§1.4、§1.8、§6.1、§13.1 M-1 | 五项外壳均有唯一来源；V-17 | 闭环 |
| 阻塞 3：`patch` 白名单缺绑定 | 白名单加入 `binding`（含 `binding.connectionId`）；`bindingState` 改为解析期派生、不写页签 | §1.6、§2 第 8 条、§8.3、V-18 | 绑定版本可随保存即时回写，不再等下次开页签 | 闭环 |
| 阻塞 4：删连接两条确认通道 | 统一为「聚合全部页签 + 编辑器脏项 → 一次确认 → 先删连接再删页签」；保存失败整体中止；旧 guard 删除 | §3.6、§5.3、§5.4、§13.1 M-9 | 删除脏连接只出现一套对话框；V-19/V-27 | 闭环（跨文件非原子，已按顺序+自愈处理） |
| 阻塞 5：「按连接」与「按页签」冲突 | 拆连接宿主层（`connectionId`，目录/缓存/草稿）与页签面板层（`tab.id`，渲染/保活/淘汰）；O-7 修订为允许一个不渲染 DOM 的宿主组件 | §1.1、§1.3、§10.1、§10.3 | 宿主不被页签预算淘汰；关页签不丢草稿；V-12 | 闭环 |
| 裁决：脏状态恢复重算 | 落盘 `dirty` 降为参考；恢复后按正文/绑定重算并 `patch` | §3.5、§8.1、V-11 | 不直接信任磁盘脏态 | 闭环 |
| 裁决：缺首页就补 | `ensureConnectionDefaults` 改为 `home` 缺失即补，与是否有其他页签无关；`ai/knowledge` 只在集合为空时补 | §3.1、§6.2、M-6 | 缺 home 的连接切回后可补，不抢焦点 | 闭环 |
| 裁决：空集合恢复统一检查一次 | 删除「空集合跳过、等首次选连接」分支；改为按落盘 `lastActiveId` 检查一次；连接快照为空时顺延 | §3.5、§6.2 触发点 3 | 只有一条恢复后检查路径；不补到猜测的连接 | 闭环 |
| 裁决：未决数值常量占位 | 上限/配额只允许集中常量 + `@pending-measurement`，文档不写定值 | §7.2、§11 U-1 | 无数值被写成规范定值 | 行为闭环；数值待实测（U-1） |
| 裁决：无连接缺失页签可改目标 | `missing` SQL 增加「改目标」，成功与否取决于 §3.8 绑定校验 | §6.3、§3.6 补充 1 | 改目标后重新解析与校验 | 闭环 |
| 裁决：多窗口安全 | `revision` 落盘 + 写前 CAS；只有整份拒绝一种冲突；不做逐页签 `contentRevision`、不合并、不二选一 | §4.4、U-2、V-20/V-26 | 两个并发保存只成功一个；不因进程拓扑失效 | 行为闭环；文案待产品（U-2） |
| 裁决：存储上限写前校验 | `save()` 校验整份字节与字段上限，超限拒绝且保留原文件；读取失败进入降级熔断、拒写并保留时间戳备份 | §4.1 约束 7/8、§7.2、V-21/V-24 | 超限不产生坏文件，也不产生空布局覆盖 | 闭环 |
| 裁决：页签数量上限 | 超限拒绝新建并提示；不静默裁已有页签 | §7.1、§7.2、V-15 | 已有页签不因超量减少 | 闭环 |
| 裁决：页签编号超长 | 删除 `id.slice`；不截断、不哈希，超限走准入拒绝；`TAB_ID_MAX` 占位待实测 | §1.5、§7.1、V-22 | 同前缀不同键不产生第二身份 | 闭环（数值待实测） |
| 补充场景 1：删后重连同名/复用 id | 用「连接 id 存在性 + 条目存在性 + 版本 + 归属连接」校验；失效只派生 `bindingValid=false`，不写页签 | §3.8、§1.2、§6.3 | 旧绑定不被静默回写 | 闭环 |
| 补充场景 2：两次写盘间崩溃的孤儿页签 | 跨文件承认不原子，固定「先删连接、后删页签」；读盘后按连接集合自愈：SQL 保留 missing，其余孤儿删除 | §3.9、§7.3、V-21 | 崩溃只落到可恢复的孤儿方向 | 闭环（放弃「一次原子写」表述） |
| 事实修正：非空断言位置 | 改为当前工作树仅 `workbench-shell.tsx:458` 一处，删除误记的 `:335`/`:457-460` | §3.2、§13.1 M-7 | grep 结果与文档一致 | 闭环 |
| 事实修正：Nacos 视图枚举 | `edit` 改为现状真实值 `config` | §1.2、§2 第 5 条 | 与 `ConfigView` 一致 | 闭环 |
| 事实修正：16MB 读取行为 | 改为「按时间戳备份 + 降级熔断 + 拒写」，不再返回空布局继续保存；写前校验独立保留 | §4.1 约束 8、§7.2、V-24 | 与 `conversation-workbench-store.ts:144-157` 的现状差异有明确处置 | 闭环 |
| 事实修正：命令/Nacos 串页原因 | 改为「命令固定 id、Nacos id 不含 connectionId」 | §3.1 | 不再错误概括为「固定 id」 | 闭环 |
| 事实修正：行号偏差 | `navigation-guard.ts` 的 `beforeunload` 定位改为 `:19-25`；`NavigationConfig` 改为 `:5-11` | §5.3 | 引用行号与工作树一致 | 闭环 |
| 补充硬要求：不得保留第二套实现 | §14 删除清单重写为 D-1~D-18：补 7 类漏删，4 条判据改为可执行，写明误删防护；迁移代码只活在迁移函数 | §14、§13.4、§13.2 阶段 7、§16.4 | 每项判据在真实搜索里可从非 0 变 0 | 闭环 |

**总体结论**：五项阻塞、八项待拍板、§6 的 C-1~C-10 内部矛盾均已给出唯一口径；第三轮用户/数据报告的高危项已落入 §2.1、§3、§4、§7。仍未闭环的只有 §11 的数值类（U-1、U-13）与产品交互类（U-2、U-3、U-5、U-6、U-8、U-10、U-12），以及 §15.8 单列的「需要宿主机/实测」项；它们只影响数值与外观，不改变本版行为约束。**最终修订（§16）另把 6 项收口小修、13 条精简应删项、6 处第二套通道、8 组双名、3 处待实测数值逐条处理，结论见 §16.7。**

## 14. 删除清单（同一件事的第二套实现）

> 本章是清理的**授权边界**：只删「同一件事的第二套实现」，不删功能。任何删除项必须写明「被谁取代」；指不出取代者就不许删。

### 14.1 清理边界

1. **只删第二套**：同一行为已有新实现（本规范指定）时，旧实现必须删除，不得以「兼容/怕出问题」保留。一个功能两套实现视为缺陷。
2. **不删功能**：若旧代码是某产品行为的唯一实现，且本规范没有指定替代，禁止以「清理」为名删除；该功能若尚未实现，只登记在 §11，不在本次清理中顺手做。
3. **取代关系必须可指认**：每条删除项都要写出「旧实现 → 被谁取代」。写不出取代者的，保持原样并登记为未决项。
4. **迁移代码例外但受限**：v1/v2/v3 的读取与字段转换只允许存在于迁移函数（`migrateLegacyWorkbenchTabs` / `migrateTabsToV4`）及其直接调用点；运行时 `TabManager`、描述符、渲染器不得出现按 `version` 或旧字段分叉的常驻分支。
5. **删除必须留证据**：每项都要有「全仓搜索关键符号 = 0」或「只剩迁移函数一处」的可执行判据；只改注释、只加 deprecated 标记不算删除。
6. **测试同步**：只钉旧实现的测试必须改写或删除；仍在验证产品行为的测试保留。不得为了让旧实现继续通过而保留死契约。
7. **判据必须真实可跑**：判据里的符号/模式在删除前必须能搜出**非 0**（证明信号真实），删除后为 0。搜索范围固定为 `src/ test/ scripts/`，排除 `node_modules/`、`lib/`、`docs/`、`*.bak`、`.trae/`；跨行或多义写法必须限定文件/前缀，不得用会命中同名别的写法。
8. **禁止空转判据**：删除前就已经是 0 的模式不能当判据（例如 `slice(0, 24)` 当前全仓就不存在，真信号是 `WORKBENCH_TAB_MAX`）；「本来就是空转的删除」应在清单里注明并改用真实符号。
9. **误伤防护**：不得删除宿主自有注册与无关提示条——`src/client/index.tsx:90` 的宿主播栏 `keepMounted`；`workbench-shell.tsx:445-456` 的两条提示条（不是页签条）；`reconfigure(`（宿主重配）与 worker/adapter 的 `initialize(`（非导航初始化）。
10. **删除顺序前置**：删 `SourcePages` 外壳/守卫前，必须先落地对应承接——`chrome` 五项、统一 `beforeunload`、`describe` 带连接名、`taskActions` 连接族回退；任一未落地不得先删，否则会出现「删了没人接」的空窗。

### 14.2 删除项清单

| # | 旧实现（位置） | 被谁取代 | 一并修改的断言/测试 | 删除判据 |
| --- | --- | --- | --- | --- |
| D-1 | 第二套页签条：外层 SQL 条与内层连接条、`ownedTabs` 过滤、`stripFilter`（`workbench-shell.tsx:312-322`、`source-workspace.tsx:128-132`、`workspace-bindings.tsx:412-414`） | 唯一 `WorkspaceTabs` + 单一页签集合 + §1.8 `chrome(taskActions)` | 删除「外层只列 SQL/内层按 owner 过滤」断言；保留「只有一条条」新断言 | `rg -n "ownedTabs\|stripFilter\|sqlStrip" src test scripts` 为 0（删除前非 0）；**不删** `workbench-shell.tsx:445-456` 提示条 |
| D-2 | 只收 SQL 的保存过滤（`workbench-shell.tsx:104-115`） | §4 集中映射，全 kind 统一落盘 | 原「保存只映射 SQL」断言改为「七类 kind 均按 §4.1 映射，非 SQL 剥离 dirty」 | `rg -n -F "tab.kind !== 'sql' || !tab.target" src/client/workspace/shell/workbench-shell.tsx` 为 0（删除前非 0）；七类往返测试通过 |
| D-3 | 全局下发开关与初始化：`useWorkspaceNavigation` / `useNavigationConfiguration` / `initialize` / `configure` / 全局 `config`（`workspace-navigation.ts:13-44`、`:46`、`:48-51`；`source-workspace.tsx:8`、`:89`、`:106`、`:163`；`workspace-sources.tsx:8`、`:40`；`workbench-shell.tsx:84`） | `TabManager` + `restore` + `ensureConnectionDefaults` + §1.8 `chrome` | 保留「命令首开不重置」；删依赖 `initialize` 的夹具；删除 `LocalSourceWorkspace` 本地回退并令 `navigation` 必填；新增 V-16/V-17 | `rg -n "useWorkspaceNavigation\|useNavigationConfiguration\|navigation\.(configure\|initialize)\(" src/client` 为 0（删除前 11 行非 0）。该模式不命中 `reconfigure(`/worker `initialize(`；`workspace-sources.tsx:40`、`source-workspace.tsx:89` 必须在删除范围内 |
| D-4 | 连接级第二份页签字段：`ConnectionWorkbench.queryTabs/activeTabId`、`stripLegacyTabs`、保存投影（`conversation-workbench-store.ts:171-180`、`:18-21`） | 顶层 `tabs` 单一真相（§4.1） | `test/workbench-tabs.test.mjs` 改为「磁盘无第二份」；新增 V-6 | 运行时与写盘 `rg -n "queryTabs" src/host/conversation-workbench-store.ts` 为 0；全仓只允许迁移函数命中 |
| D-5 | 清洗裁剪逻辑：`WORKBENCH_TAB_MAX` 直接裁剪、`sanitizeTab` 的 `id.slice(0, TAB_ID_MAX)`（`shared/workbench-tabs.ts:26-27`、`:58`、`:78-89`） | §7 的 `sanitizeTabs`（不按量、不截断、不哈希）+ 准入检查 | 删除「超过 24 被裁」测试；新增 V-15/V-21/V-22 | `rg -n "WORKBENCH_TAB_MAX" src` 为 0（删除前非 0）；`id.slice` 不再用于页签身份。**不采用** `slice(0, 24)` 作判据（当前就是 0，空转） |
| D-6 | 只钉旧行为的测试：投影断言、24 条裁剪断言、双层条/owner 过滤断言、`initialize` 重置夹具 | 对应新断言 V-6/V-7/V-15/V-16/V-19 | 逐条审查 D-15 列出的文件，只保留仍成立的行为断言 | 删除的测试名称/断言不再引用已删符号；测试全绿且新增用例覆盖旧行为 |
| D-7 | 只被测试或旧类型引用的死契约：`NavigationConfig.beforeClose/onClose`、`SourcePages.keepMounted/hideTabs/hideStatus/stripFilter/requestClose`、数据源级 `keepMounted`（生产者：`source-workspace.tsx:40/140/190`、`nacos/workspace.tsx:351`、`workspace-bindings.tsx:411`） | 描述符 `closePolicy`、`chrome`、页签面板策略（§1.3、§5、§1.8） | 删除只验证字段存在的测试；改用描述符断言 | `rg -n "keepMounted" src/client -g "!index.tsx"` 为 0（删除前 5 行非 0）；搜索范围必须覆盖 `src/client`（只搜 `src/client/workspace/source` 会给假 0）；**不删** `src/client/index.tsx:90` 宿主侧栏 `keepMounted` |
| D-8 | 删除连接重复确认：`allowNavigation(...,'delete-connection')`、`NavigationReason 'delete-connection'`（`database-workspace.tsx:383-385`、`navigation-guard.ts:3`） | §3.6 `deleteConnectionPlan`（聚合一次 → 确认一次 → 固定顺序删除） | 新增 V-19/V-27；保留 `beforeunload` 测试 | `'delete-connection'` 全仓为 0（删除前非 0）；删除连接只出现一套对话框 |
| D-9 | 保存回执直接写页签集合：`DatabaseWorkspace.saveWorkbenchTabs` 回执里 `setWorkbenchTabs(reply.tabs)`（`database-workspace.tsx:145-152`），以及快照分支 `:195-202` | §4.4「回执只更新 revision 基线」；页签集合只由 `restore` 改 | 新增 V-16/V-26；删除「回执即真相」断言 | `rg -n "setWorkbenchTabs" src/client/workspace/shell/database-workspace.tsx` 为 0（删除前非 0）；回执不回写页签数组 |
| D-10 | 一次性 seed 与 1500ms 静默猜测：`tabSeeded`、`lastTabSaveAt` 静默窗口、本地镜像（`workbench-shell.tsx:86`、`:93-103`；`database-workspace.tsx:144-153`、`:193-202`） | `restore` + 落盘 `revision` 乐观锁 + §4.4 冲突分支 | 删除「首次 seed 后永不更新」断言；新增 V-20/V-26 | `rg -n "lastTabSaveAt" src/client` 为 0（删除前非 0）；`rg -n "1500" src/client/workspace/shell/database-workspace.tsx` 为 0。不用全仓 `1500` 作判据（其他定时器会用） |
| D-11 | 宿主侧仍写/仍认第二份页签：`sanitizeConnectionWorkbench` 的 `queryTabs` 分支（`shared/workbench.ts:595-604`、`:614`） | 宿主只透传顶层 `tabs`；旧字段只在迁移函数读取 | `test/database-workbench.test.mjs`、`test/shared-query-migration.test.mjs` 去掉旧字段断言 | `rg -n "queryTabs" src/shared/workbench.ts` 仅剩迁移函数；其余为 0 |
| D-12 | 客户端运行时仍读 `connection.workbench.queryTabs`（`workspace-bindings.tsx:85`、`:87`、`:103`；`workbench-editors.ts:20`、`:21`；`connection-service.ts:603`；`saved-connections.ts:395`） | 只读顶层页签集合；workbench 只取 schema/可见库/AI 文档 | 相关客户端测试改为「不读旧字段」 | `rg -n "workbench\?\.queryTabs\|workbench\.queryTabs\|workbench\?\.activeTabId" src` 为 0；`connection-service.ts:603` 的 `#legacyDrafts` 探测与 `saved-connections.ts:395` 的 `legacy` 分支一并删除 |
| D-13 | 宿主 API 契约仍带旧字段：**仅 `ConnectionWorkbench` 内的** `queryTabs/activeTabId` 类型、`saveWorkbench` 接收、`publicConnection` 展开、`saved-connections` 旧字段探测（`shared/workbench.ts:61-62`、`:341`；`connection-service.ts:404-416`；`saved-connections.ts:349-350`、`:394-395`） | `ConnectionWorkbench` 只保留 schema/visibleSchemas/aiDocument；页签走 `saveWorkbenchTabs` | `test/host-contract.test.mjs`、`test/database-saved-connections.test.mjs` 删除旧字段用例 | **收窄后判据**：`rg -n "queryTabs" src/host src/shared -g "!workbench-tabs.ts"` 为 0（迁移/剥离函数除外）；`ConnectionWorkbench` 类型不再含 `activeTabId`。**顶层布局的 `activeTabId` 与 `saveWorkbenchTabs` 入参/回执的 `activeTabId` 是合法字段，不在本判据内**（收口 R-2） |
| D-14 | `SourcePages` 五个外壳字段与渲染分支：`toolbar/notice/extra/status/side`（`source-workspace.tsx:49-55`、`:134`、`:143`、`:147-157`） | `chrome` 的 `notice/extra/status/side`；`toolbar` 无生产者，**不承接** | 删除五字段断言；新增 V-17「五项各有来源」 | `rg -n "pages\.(toolbar\|notice\|extra\|status\|side)" src` 为 0（删除前非 0） |
| D-15 | 测试面遗漏（收口：以真实 grep 命中为准）：`architecture-consistency`、`database-saved-connections`、`database-lifecycle`、`database-workbench`、`manual-sql`、`query-path-cleanup`、`refresh-coordinator`、`root-repair`、`workbench-tabs` 里仍钉旧投影/旧 seed/旧 guard/旧字段的断言 | 新断言 V-6/V-7/V-16/V-19/V-20/V-23/V-24 | 逐文件改断言，不整体删测试；失败路径（坏文件、超限、保存失败）必须有覆盖 | 上述 9 个文件旧符号引用为 0；测试全绿；失败路径用例存在且可红。原清单误列的 `execution-document`、`connection-isolation`、`package-runtime-closure`、`storage-fault-acceptance` 不命中旧符号，已移出 |
| D-16 | 对象工作区内存清理挂在关闭路径：`src/client/sql/workspace-bindings.tsx:97-101` 的 `onClose` 调 `forgetWorkspaceMemory` | 对象详情页签仍可关闭，保留该清理路径（§17.3） | 对象关闭测试保留；新增「关闭对象详情后内存键释放」断言 | `rg -n "forgetWorkspaceMemory" src/client/sql/workspace-bindings.tsx` 非 0（对象详情可关闭）；关闭对象详情后旧对象内存键不存在 |
| D-17 | 三个 UI 验收脚本仍按旧结构断言：`scripts/unified-workspace-ui-acceptance.mjs`、`scripts/nacos-ui-acceptance.mjs`、`scripts/tab-results-ui-acceptance.mjs` | 新选择器/新断言（一条页签条、`chrome` 五项、单套删除确认）；`nacos` 改掉 `useWorkspaceNavigation`，`tab-results` 改掉 `RetainedWorkspaces` 的 `connectionId` prop | 改脚本，不删验收项；保留截图比对 | `rg -n "useWorkspaceNavigation" scripts/nacos-ui-acceptance.mjs` 为 0（删除前非 0）；`rg -n "RetainedWorkspaces[^>]*connectionId=" scripts/tab-results-ui-acceptance.mjs` 为 0（删除前非 0）；三脚本退出码 0（`unified` 无对应符号，以通过为准） |
| D-18 | 读路径 bootstrap 把会话文件复制进旧布局文件：`resolveReadPath()` 的 `atomicWriteFileSync(target, text)`（`conversation-workbench-store.ts:61-75`，写入在 `:69`） | §4.1 约束 12：旧文件冻结后永不再写；首次建 v4 只从旧 layout 只读迁移 | `test/query-path-cleanup.test.mjs` / `test/root-repair.test.mjs` 中断言「复制到 workspace 路径」的用例改为「不写旧文件」 | `rg -n "atomicWriteFileSync\(target\|copyFileSync\(.*workspaceWorkPath" src/host/conversation-workbench-store.ts` 为 0（删除前非 0）；升级后旧文件 mtime 不变（V-23/V-32） |
| D-19 | 查询列表页签创建：`workspace-bindings.tsx:316-318` 的 `openQueriesTab`、`:317` 的 `queries:${connection.id}` | §17：折叠为 `home.state.list={category:'queries',schema}`；`object` 详情页签保留，`openObject` 不删除 | 删除「每库一查询列表页签」断言；新增 V-33/V-34/V-36 | `rg -n "openQueriesTab|queries:\\$\\{connection\\.id\\}" src/client` 为 0（删除前非 0）；`openObject` 仍创建/复用 `object` 详情 |
| D-20 | Shell 第二份对象列表选中态：`workbench-shell.tsx:147` 的 `catalogSelections`、`:150-153` 的 `selectCatalogObject`、`:381-392` 的 `catalogSelection/onCatalogObject`、`:436`、`:564` | 列表选中/筛选只存 `home.state.list`；表/视图/Topic 详情仍走 `open(object)`（§17.2） | Kafka/SQL 左树点击测试改为断言 `home.state.list`；详情测试断言 `object` 页签复用/激活；新增 V-33/V-35 | `rg -n "catalogSelections|selectCatalogObject" src/client/workspace/shell/workbench-shell.tsx` 为 0（删除前非 0）；无第二份列表选中状态 |

### 14.3 迁移代码的常驻边界

| 规则 | 说明 | 判据 |
| --- | --- | --- |
| 只活在迁移函数 | v1/v2/v3 的读法、`queryTabs`/`activeTabId` 字段、`name/sql` → `title/state.text` 转换只允许在 `migrateLegacyWorkbenchTabs` / `migrateTabsToV4` 内 | 运行时模块 grep 旧字段为 0 |
| 只允许一个升级入口 | `parseLayoutText` 在 `version < 4` 时调用迁移；`version === 4` 直接走 `sanitizeTabs` | 只存在一条版本分支 |
| 迁移后不再回写旧字段 | 保存只写 `workspace-workbench.v4.json`；不得为了旧客户端再投影 `queryTabs`，也不得回写 `workspace-workbench.json`；读路径 bootstrap 不得把会话文件复制进旧路径（§4.1 约束 12） | 写盘无旧字段；旧文件 mtime 在升级后不变 |
| 迁移函数自身的退出 | 只有在确认无旧版本数据可读后，才允许另立任务删除迁移函数；本次改造不得顺手删迁移，也不得把它常驻成运行时分支 | 迁移函数是唯一旧字段持有者 |

### 14.4 清理验收

1. 第 14.2 每项的「删除判据」全部满足，并在 PR 描述中贴出搜索结果/测试结果。
2. 第 13.4 的 grep 清单与本章不冲突：§13.4 是快速清单，本章补充「被谁取代」的授权依据；两者不一致时以本章为准。
3. 四闸门（构建 / lint / 测试 / 安全扫描）全过；涉及行为的删除必须附带 V-1~V-37 中对应断言。
4. 清理完成后复核：每类页签只有一个创建入口、一套关闭确认、一份持久化、一条页签条；对象列表只有一个容器（`home`），不得再有每查询列表页签；对象详情仍按每个表/视图/Topic 一条 `object` 页签，不得把所有详情合并成一个。发现第二套即视为未完成。
5. **判据证据**：每项判据在 PR 里贴出「删除前搜索结果（非 0）」与「删除后搜索结果（0）」两次输出；只贴删除后结果的视为未验证。

---

## 15. 第三轮对抗报告的合入与自检

### 15.1 来源与计数

| 报告 | 简称 | 条目 | 本规范处理 |
| --- | --- | --- | --- |
| `tab-adversary-feasibility-2026-12-01.md` | 落地 | 硬冲突 F-1~F-5；待拍板 §7 共 8 项；内部矛盾 §6 共 10 条（C-1~C-10，任务点名的 6 处为前 6 条）；删除清单 4 条判据不可执行、漏删 7 类 | §15.2~§15.5，正文对应章节 |
| `tab-adversary-user-2026-12-01.md` | 用户 | UJ-01~UJ-29 | §15.6，正文 §1/§3/§5/§7/§10 |
| `tab-adversary-data-2026-12-01.md` | 数据 | A-1~A-5、B-1~B-3、C-1~C-3、D-1~D-4、E-1~E-3、F-1~F-4 | §15.7，正文 §3/§4/§7 |

### 15.2 五处硬冲突：唯一解法

| # | 冲突 | 唯一解法（不并列） | 原则校验 | 落点 | 闭环 |
| --- | --- | --- | --- | --- | --- |
| F-1 | 阶段 0 写 v4 后，回滚构建把 v4 判坏、清空并覆盖 | v4 写**独立文件名** `workspace-workbench.v4.json`；旧 `workspace-workbench.json` 冻结为只读回滚点；旧版只碰旧文件 | 旧版读到 v4 清空：**不会**（读不到）；整份覆盖：**不会**（写不同文件）；回滚：**留得住**（旧文件完整） | §4.1、§4.2、§4.5、§13.2 阶段 0；三个落点：①layout 文件唯一写者；②连接文件 `workbench.queryTabs` 剥离（§4.1 约束 11）；③读路径 bootstrap 不回写旧文件（§4.1 约束 12） | 是 |
| F-2 | 「不新建组件」与目录控制器是 hook 矛盾 | 允许**一个**返回 `null` 的按连接宿主组件，只调 hook、不渲染、不占淘汰预算；不建可见组件、不包第二层 Provider | 现有 `Map`/函数无法承载 hook；这是满足「按连接一份控制器」的最小形态 | §1.1、§1.3、§12.1 O-7 | 是 |
| F-3 | 父组件要触发 restore/删连接计划，但 TabManager 在子组件；无连接时 Shell 不渲染 | TabManager 仍留在 Shell；父组件经一个 ref 句柄调用 `restore` / `tabsOfConnection`；**Shell 无条件渲染**，空态在内部；`connection` 改为可选，零连接时跳过连接树/控制器/目录 | 上提 TabManager 会搬动整套状态与保存副作用；回调 prop 需要每个触发点单独接线。句柄只有两个方法，是最小接口 | §1.1、§1.7、§3.6（零连接形态见 §1.1 新增段） | 是 |
| F-4 | §13.4 要求回执改走 restore，§1.7/§4.1 禁止 | **回执不改 restore、不 setTabs**，只把本地 revision 基线更新为回执值；服务端裁剪/未落盘项只提示，不自动关页签 | 回执若整表替换会覆盖本地未落盘正文；只更新基线保得住本地内容 | §1.7、§4.4、§13.4 | 是 |
| F-5 | 阶段 1 删 initialize 后命令族无默认页签/渲染空白，V-4 不可能绿 | **命令族 id 迁移 + `home/ai/knowledge` 渲染分派并入阶段 1**；阶段 4 只保留草稿缓存上移 | 阶段 1 若只收已迁移 kind，会出现第二条页签条或固定 id 串页；合并是唯一能保持「一条条 + V-4 绿」的做法 | §6.2、§13.2 阶段 1/4 | 是 |

### 15.3 八项待拍板：裁决

| # | 待拍板项 | 裁决 | 类型 | 落点 |
| --- | --- | --- | --- | --- |
| 1 | 阶段 0 是否连带改客户端恢复路径 | **是**。旧文件→v4 的迁移、客户端读取映射、revision/`lastActiveId` 同阶段交付；不做「先写 v4 后补读取」 | 定案 | §13.2 阶段 0 |
| 2 | 是否允许按连接的隐藏宿主组件 | **是**，限一个、返回 `null`、不渲染、不占淘汰 | 定案 | §1.1、§1.3、§12.1 |
| 3 | `tabsRevision` 载体与自我回执 | **落盘**为布局顶层 `revision`（整份文件修订号）；写前 CAS；回执更新本地基线；快照 revision 不更新或更旧则忽略页签部分；不做逐页签修订（精简 S-2） | 定案 | §4.1、§4.4 |
| 4 | 删连接计划与 restore 的跨组件接口 | **ref 句柄**（`restore` + `tabsOfConnection`）+ Shell 无条件渲染；不把 TabManager 上提 | 定案 | §1.1、§1.7 |
| 5 | 阶段 1 唯一页签条是否只收已迁移 kind | **否**。阶段 1 同时完成命令族 id 与渲染迁移；不保留第二条条 | 定案 | §13.2 阶段 1 |
| 6 | `contentEpoch`/`savedExperience` 进模型还是丢弃 | **进类型与 `patch` 白名单，不落盘**，恢复后重算；不新增持久化字段 | 定案 | §1.2、§2 |
| 7 | 面板保活上限是否调整 | **转待定 U-13**：缺页签规模下的内存实测。32MB 字节上限沿用；面板数量上限标 `@pending-measurement`（不写成 20），`dirty/pending` 钉住；被淘汰面板只重置组件态，正文/草稿不丢 | 待定 | §1.3、§11 U-13 |
| 8 | `beforeunload` 由谁补 | **Shell 统一注册一处**，读取所有 `tab.dirty` 与编辑器脏项；对象/Nacos 的 guard 必须先有新注册再删 | 定案 | §5.3 |

### 15.4 内部矛盾：逐条删掉一边

> 落地 §6 共 10 条；任务点名的 6 处是 C-1~C-6，其余 C-7~C-10 同表且同样属于规范内部冲突，一并处理，避免留下「两种都可以」。

| # | 删掉的一边 | 保留的一边 / 替代 | 落点 |
| --- | --- | --- | --- |
| C-1 | §13.4「保存回执改走 restore」 | 回执只更新 revision 基线，不 restore、不 setTabs | §13.4、§4.4 |
| C-2 | §4.2 末段「`version===4` 调用 `migrateTabsToV4`」 | `version<4` 才迁移；`version===4` 只 `sanitizeTabs` | §4.2、§14.3 |
| C-3 | 「同一文件升 v4 + 小步可回滚」 | 文件名隔离；旧文件即回滚点，回滚不再空布局 | §4.1、§4.5 |
| C-4 | 「不新建组件」 | 允许一个不渲染 DOM 的宿主组件 | §1.3、§12.1 |
| C-5 | 「命令渲染迁在阶段 4」 | 命令 id + 渲染并入阶段 1 | §13.2 |
| C-6 | 「结构包含 binding」 | 结构 = id 集合/顺序/kind/target；binding 属内容元数据 | §4.4、§4.1 约束 5 |
| C-7 | 「删连接一次原子写盘」 | 先删连接、后删页签 + 启动自愈；承认跨文件不原子 | §3.6、§3.9 |
| C-8 | 「第三键默认存在 / 总能保存」 | 仅当所有脏项都有句柄且连接 live 才出现；保存失败整体中止 | §3.6、§5.2 |
| C-9 | 「挂载期一律不得 ensure」 | 允许恢复完成后的一次检查；禁止连接 id 依赖的整表重置 | §3.5、§6.2 |
| C-10 | 「`idOf` 生成 SQL uuid」 | uuid 由调用方生成并作为 `input.id`；`idOf` 纯函数 | §1.5、§1.6 |

### 15.5 删除清单重写

- **4 条不可执行判据已改**：D-3 改为限定 `src/client` 的三段模式（不再命中 `reconfigure(`/worker `initialize(`）；D-5 弃用空转的 `slice(0, 24)`，改用当前非 0 的 `WORKBENCH_TAB_MAX`；D-6 改为 D-15 的具体文件清单；D-7 限定 `SourcePages`/`pages.keepMounted`，不误伤 `src/client/index.tsx:90`。
- **漏删 7 类已补**：D-11 宿主 `sanitizeConnectionWorkbench`、D-12 客户端运行时旧字段读取、D-13 宿主 API 契约字段、D-14 `SourcePages` 五字段、D-15 测试面遗漏、D-16 对象内存清理承接、D-17 三个 UI 验收脚本。
- **误删防护**：提示条（`workbench-shell.tsx:445-456`）、宿主侧栏 `keepMounted`、`reconfigure(`、worker `initialize(` 均明确不删；删除顺序前置写在 §14.1 第 10 条。
- **判据执行规则**：删除前必须非 0、删除后为 0；范围固定、排除 `lib/docs/*.bak`；每项仍保留「旧实现 → 取代者 → 测试改动 → 判据」。

### 15.6 用户视角 29 条：落点与闭环

| ID | 处理 | 落点 | 闭环 |
| --- | --- | --- | --- |
| UJ-01 | 明确，无需改 | §2、§6.2、§7.2 | 是 |
| UJ-02 | 新建/重连成功也触发默认页签 | §6.2 触发点 2 | 是 |
| UJ-03 | 超限必须给出路：批量关闭该连接页签 | §7.2 | 是 |
| UJ-04 | 左树高亮 + 连接名 + 跨连接提示条 | §3.1 可见反馈 | 是 |
| UJ-05 | `activate` 反向联动浏览连接；不再三处不一致 | §3.1 第 2 条 | 是 |
| UJ-06 | `describe` 的 `label/title` 必带连接名 | §1.4 | 是 |
| UJ-07 | `taskActions` 回退到连接数据源描述符 | §1.8 约束 1/2 | 是 |
| UJ-08 | 明确，无需改 | §3.1 | 是 |
| UJ-09 | `live` 只由连接运行时提供；请求失败不等于 offline | §3.2 | 是 |
| UJ-10 | 状态行固定显示连接名/在线点/环境 + 摘要 | §1.8 约束 5、§3.3 | 是 |
| UJ-11 | 明确，无需改 | §3.3、§6.3 | 是 |
| UJ-12 | 写盘必须走 temp+rename，禁止直接覆盖 | §4.1 约束 6 | 是 |
| UJ-13 | 标注「仅本次会话」；不新增崩溃检测 | §10.2 | 部分（见 §15.8） |
| UJ-14 | 落盘 `lastActiveId`，迁移保留 | §4.1、§4.2、§3.5 | 是 |
| UJ-15 | 逐 kind「内容未恢复」提示 | §2.1 | 是 |
| UJ-16 | 未绑定 SQL 正文非空即确认关闭 | §5.2、§8.1 | 是 |
| UJ-17 | 恢复不等连接快照；ensure 顺延到确定集合 | §3.5 | 是 |
| UJ-18 | 超限提示 + 批量关闭入口 | §7.2 | 是 |
| UJ-19 | 删后浏览连接选左邻/右邻/空 | §3.6 第 7 条 | 是 |
| UJ-20 | 确认框列出全部将删页签与总数 | §3.6 第 1 条 | 是 |
| UJ-21 | 按「页签 id / 编辑器 key」去重 | §3.6 第 1 条 | 是 |
| UJ-22 | 任一保存失败即中止删除，失败项可见 | §3.6 第 3 条 | 是 |
| UJ-23 | 知识库条目保留不删；确认框告知新连接不可访问 | §3.6 第 6 条 | 部分（可访问性未解决，§15.8） |
| UJ-24 | 删除跨文件承认非原子，固定顺序 + 自愈 | §3.6、§3.9 | 是 |
| UJ-25 | 明确；补「改目标」动作 | §6.3 | 是 |
| UJ-26 | 只做逐条改目标，不做批量 | §3.8 第 6 条 | 部分（代价已写明，§15.8） |
| UJ-27 | **不做**同名连接主动提示；缺失页签只提供复制/另存/手动改目标（精简 S-9，本条由「是」改为「不做」） | §3.8 第 5 条、§6.3 | 是（按精简报告裁决） |
| UJ-28 | 结果区显示「结果未恢复」 | §2.1、§4.3 | 是 |
| UJ-29 | 明确，无需改 | §3.4 | 是 |

### 15.7 数据保全报告：落点与闭环

| # | 风险 | 处理 | 落点 | 闭环 |
| --- | --- | --- | --- | --- |
| A-1 | 删连接跨文件 | 先删连接后删页签；崩溃留孤儿方向；不自称原子 | §3.6、§3.9 | 是 |
| A-2 | 读坏→空布局→写回覆盖 | 降级熔断：备份 + 置位 + 拒写；不返回空布局继续保存 | §4.1 约束 8 | 是 |
| A-3 | `.corrupt.bak` 单槽 | 改时间戳轮转（复用现有写法） | §4.1 约束 8、§4.2 | 是 |
| A-4 | 崩溃残留 | temp 残留无害、下次覆盖；不新增清理任务 | §4.1 约束 6 | 是（不承诺掉电） |
| A-5 | 两个存储降级不对等 | 布局存储对齐连接存储的「坏文件拒写」语义 | §4.1 约束 8 | 是 |
| B-1 | 同进程双窗口结构/正文冲突 | 只做整份 `revision` 拒绝 + 提示刷新；不做逐页签正文 revision、不合并（精简 S-2） | §4.4 | 是（降级为整份拒绝） |
| B-2 | 跨进程整份覆盖 | revision 落盘 + 写前 CAS；不依赖进程拓扑 | §4.1、§4.4 | 是 |
| B-3 | 远端删连接时其他窗口脏数据 | 不静默删；转 missing + 复用计划确认 | §3.9 | 是 |
| C-1 | 超 24 连带丢页签 | 不按量裁剪；超限拒绝新建 | §7.1、§7.2 | 是 |
| C-2 | 32K 静默截断 | 单字段上限，超限拒绝并指出字段 | §7.2 | 是 |
| C-3 | 整份 16MB 拒绝/已坏 | 写前拒绝 + 可操作提示；读坏熔断 + 人工处理（不提供 v3 导入） | §4.1、§7.2 | 是 |
| D-1 | 旧版读 v4 覆盖 | 文件名隔离，旧版读不到 v4 | §4.5 | 是 |
| D-2 | `.v3.bak` 过期 | 不复制 `.v3.bak`；旧文件即回滚点 | §4.2 | 是 |
| D-3 | 迁移丢弃后继续保存 | 丢弃前备份并提示；迁移失败熔断 | §4.2 | 是 |
| D-4 | 非 SQL「不迁移」暗损 | 按 kind 原样保留，不套 SQL 规则 | §4.2、§7.1 | 是 |
| E-1 | `open` 与同一对象视图补丁矛盾 | 命中且带 `state` 差异时先 patch 再 activate | §1.6 | 是 |
| E-2 | 双窗口同对象草稿 | 草稿不落盘、按窗口独立，不设计合并 | §4.4 约束 6 | 是 |
| E-3 | 双连接同知识条目 | 沿用服务端版本校验 | §8.3（现状） | 是 |
| F-1 | 去抖窗口无退出冲刷 | beforeunload 尽力保存 + 明确可能丢最后 500ms | §4.3 | 部分（不承诺零丢，§15.8） |
| F-2 | 命令/知识库草稿静默消失 | 「仅本次会话」可见标注 | §10.2 | 是 |
| F-3 | 对象/Nacos guard 随删除消失 | Shell 统一 beforeunload；删除顺序前置 | §5.3、§14.1 | 是 |
| F-4 | 保存并删除部分失败 | 任一失败整体中止 | §3.6 第 3 条 | 是 |

### 15.8 未闭环项（单列）

| # | 未闭环内容 | 缺什么 | 由谁定 | 期间兜底 |
| --- | --- | --- | --- | --- |
| N-1 | 页签总量/分 kind 配额数值（U-1） | 缺 v4 文件体积与保活内存实测 | 性能实测 + 产品 | 常量占位 `@pending-measurement`；临时下限为「不低于现状各 kind 可开数之和」（不写 24） |
| N-2 | 面板保活预算（U-13） | 缺页签规模下的内存实测 | 性能实测 + 产品 | 32MB 字节上限沿用；面板数量上限标 `@pending-measurement`（不写 20）；dirty/pending 钉住；只丢组件态 |
| N-3 | 冲突提示文案（U-2） | 缺产品裁决 | 产品 | 行为已定：整份 `revision` 不一致即拒绝写入并提示刷新 |
| N-4 | AI 文档关闭确认（U-3）、Kafka 结果页签（U-5）、命令正文落盘（U-6）、SQL 知识库默认页签（U-8）、home 可关闭（U-10）、拖拽排序（U-12） | 缺产品需求 | 产品 | 按 §11 现有默认执行；不新增实现 |
| N-5 | 删连接后知识库条目「找不回来」（UJ-23） | 缺产品裁决与宿主条目归属能力 | 产品 + 宿主平台 | 保留不删；确认框明确告知；不做迁移/导出 |
| N-6 | 多条页签改目标只能逐条（UJ-26） | 缺批量交互产品需求 | 产品 | 逐条改目标（不做同名连接提示） |
| N-7 | 崩溃与「本来没写」无法区分（UJ-13） | 需要新增运行标记/崩溃检测 | 产品（本轮不做） | 事前标注「仅本次会话」，不新增检测字段 |
| N-8 | 掉电零丢失（A-4/F-1） | 缺实机掉电实验 | 实施者 | 只承诺进程崩溃不写坏；最后 500ms 输入可能丢 |
| N-9 | V-4/V-10/V-11/V-19/V-20/V-26 的运行时夹具 | 缺父组件级/双窗口夹具（落地 §8.4） | 实施者 | 复用现有 Playwright 脚本，新增夹具后再算验收通过 |
| N-10 | 宿主侧栏关闭/整页卸载、历史文件中是否真有非 SQL 页签 | 仓库外行为，无法证明 | 宿主平台 / 数据实测 | 保留 `beforeunload`；迁移按 kind 保留，不丢 |

### 15.9 新增项的必要性与本轮砍项

**保留的主干（没有推翻的理由）**：切连接、断连重连、重启恢复、删连接、多窗口、崩溃中断六个硬场景里，「草稿跨页签关闭存活」「按连接一份目录/缓存」「一条页签条」三者无法用单层容器同时满足——单层会让草稿随页签卸载，或让连接级状态被页签淘汰。因此保留「连接宿主层 + 页签面板层」的拆分，不为了简化再引入第三层。

| 新增项 | 现有机制为什么做不掉 | 是否最小 |
| --- | --- | --- |
| v4 独立文件 | 同一文件无论怎么升版本，旧客户端都会判坏并覆盖；只有换文件才能同时保旧版与回滚 | 是（一个文件名 + 一次迁移） |
| 一个不渲染 DOM 的宿主组件 | hook 不能放进 `Map`；必须有组件挂载；且页签内容须按 `tab.id` 保活，现有连接组件无法兼任（§16.3 S-10） | 是（一个组件，不包 Provider） |
| ref 句柄两个方法 | 父组件要触发 restore/取页签，子组件持有管家；父组件本地镜像按 D-9 删除后无其他读取入口（§16.3 S-4） | 是（两个方法，不暴露写接口） |
| 落盘 `revision` | 内存计数器跨进程不可用，无法防整份覆盖；只保留这一种冲突保护 | 是（一个数字，不做逐页签） |
| 批量关闭入口 | 超限拒绝后无出路会卡死；复用现有 `close` 循环 | 是（无新 API） |
| 降级熔断 | 现有 `save()` 会在读坏后照常写回；复用连接存储的 `broken` 语义 | 是（一个布尔 + 一个判断） |

| 本轮砍掉 | 替代 |
| --- | --- |
| 墓碑/删除日志 | 固定写入顺序 + 启动自愈 |
| 版本号门控 | 文件名带格式版本 |
| `.v3.bak` 复制 | 旧文件冻结即回滚点 |
| fsync / 掉电承诺 | temp+rename，明确不承诺 |
| `subtitle` 字段 | `label/title` 带连接名 |
| 逐页签 `contentRevision` + 结构/正文冲突分类 + 二选一 UI | 整份 `revision` CAS，拒绝并提示刷新（精简 S-2） |
| 从 v3 文件重新导入 / mtime 比较 / 导入按钮 | 文件名隔离 + 人工处理（精简 S-3） |
| 同名连接主动提示 / 「改到此连接」 | 复制 / 另存 / 手动改目标（精简 S-9） |
| 批量改目标、知识库迁移/导出 | 逐条改目标；条目保留并告知 |
| 凭证脱敏/审计/权限/多租户等预防性设计 | 现状已有行为保持；不新增 |
| 按页签保存接口 | 整份保存 + 整份 `revision` 乐观锁 |

### 15.10 自检结论

- 五处硬冲突全部给出唯一解法，且两条原则（旧版不清空/不整份覆盖、留得住回滚）均满足。
- 八项待拍板全部裁决；仅面板预算一项转 N-2 待定，并写明缺什么、由谁定、兜底。
- 内部矛盾 C-1~C-10 每条只保留一边，没有「两种都可以」的表述。
- 删除清单 D-1~D-18：4 条判据改为可在真实搜索跑出「非 0 → 0」，7 类漏删已补，误删防护已写入前置条件；最终修订补齐 D-3/D-7/D-12/D-13/D-15 的范围并按 §16.3 处理 13 条精简项。
- 用户视角 29 条与数据保全 22 条均映射到正文；不闭环的 10 项集中在 §15.8，只影响数值、产品交互或仓库外行为，不改变本版行为约束。
- 最终修订（§16）逐条处理收口 6 项、精简 13 条、6 处第二套通道、8 组双名、3 处待实测数值；结论见 §16.7。

---

## 16. 最终修订：来源、处理与自检（2026-12-01）

### 16.1 来源与范围

| 报告 | 简称 | 条目 | 本规范处理 |
| --- | --- | --- | --- |
| `tab-final-check-2026-12-01.md` | 收口 | 6 项文档级小修；新增矛盾 R-1（restore 是否保存）、R-2（D-13 与 v4 磁盘格式） | §16.2 逐项改掉 |
| `tab-slim-check-2026-12-01.md` | 精简 | 13 条应删项 S-1~S-13；6 处第二套容错通道 C-1~C-6；8 组同名 N-1~N-8；3 处待实测数值 | §16.3~§16.6 逐条处理 |

本轮**只改文档**：未改代码、未新增功能、未新增抽象层；新增内容全部是删除、收窄、改名与占位标注。

### 16.2 收口 6 项 + 2 条矛盾（逐项：来源 / 改动 / 闭环）

| # | 项 | 来源 | 改动落点 | 闭环 |
| --- | --- | --- | --- | --- |
| 1 | 零连接时空壳的形态 | 收口 §3.2 | §1.1 新增「零连接时的 Shell 形态」：`connection` 改可选，`undefined` 时跳过连接树/控制器/目录，空态在内部 | 闭环（文档已写死跳过规则；实现按此改） |
| 2 | 恢复与保存的统一口径 | 收口 R-1 | §1.7 新增「与保存的关系」：`restore` 永不触发保存，保存只由 `open/close/patch/activate` 与显式 `save()` 触发；§3.9 第 5 条改为「restore 后由父组件显式保存一次」 | 闭环（唯一口径，不再自相矛盾） |
| 3 | 收窄 D-13 | 收口 R-2 | §14.2 D-13 改为「仅 `ConnectionWorkbench` 内的 `queryTabs/activeTabId`」；显式排除顶层布局与 `saveWorkbenchTabs` 的 `activeTabId` | 闭环（与 §4.1 的 v4 磁盘字段不再冲突） |
| 4 | 补齐 D-15 | 收口 §4.1-2 | §14.2 D-15 改为真实命中的 9 个测试文件；移出 4 个不命中文件 | 闭环（判据改成真实 grep 结果） |
| 5 | 修 D-3 / D-7 / D-12 范围 | 收口 §4.1-3 | D-3 明确 `useWorkspaceNavigation` 一并删并补 `workspace-sources.tsx:40`；D-7 搜索扩到 `src/client`（排除 `index.tsx:90`）；D-12 补 `connection-service.ts:603`、`saved-connections.ts:395`、`workbench-editors.ts:21` | 闭环（三个判据不再给假 0） |
| 6 | 补 F-1 的第二、第三落点 | 收口 §1.2、§4.1-6 | §4.1 约束 11（连接文件 `queryTabs` 剥离、回滚读到什么）、约束 12（bootstrap 不回写老文件）；§14.2 新增 D-18；§15.2 F-1 行补三个落点 | 闭环（「老文件永不再写」从口头保证变成两条可执行判据） |
| R-1 | restore 与保存冲突 | 收口新增矛盾 | 同第 2 项 | 闭环 |
| R-2 | D-13 与 v4 磁盘格式冲突 | 收口新增矛盾 | 同第 3 项 | 闭环 |

### 16.3 13 条应删项处理（删就删干净；要留必须给证据）

| # | 删什么 | 处理 | 依据 / 证据 | 落点 |
| --- | --- | --- | --- | --- |
| S-1 | 把 `target.configRevision` 当连接实例身份 | **删** | `configRevision` 是配置编辑计数器（`connection-service.ts:964`、`:1079`），改名字即 +1，会误伤 SQL 页签 | §1.2、§3.8、§6.3 |
| S-2 | 多窗口「结构 revision + 逐页签 contentRevision + 冲突分类 + 二选一 UI」整组 | **删，降级** | 布局 v3 无 revision，多窗口并发无产品证据；保留一个整份 `revision` CAS 即可 | §1.2、§4.1、§4.4、§13.3 |
| S-3 | 「从 v3 文件重新导入」第二读取通道 | **删** | 与 v4 正常读取重复；熔断 + 备份已够 | §4.1 约束 8、§4.5、§7.2、§7.3 |
| S-4 | `TabManager.tabsOfConnection` + ref 句柄暴露 | **留（只读）** | D-9 删除父组件本地镜像 `workbenchTabs` 后，父组件没有其他渠道拿到页签去构建删除计划；上提 TabManager 改动更大。证据：§14.2 D-9、`database-workspace.tsx:102-103`（本地镜像）、`:149-150`（保存回执写镜像） | §1.6（已标只读） |
| S-5 | `chrome` 五字段 + 连接描述符回退 | **删回退，留通道** | `configure`/`SourcePages` 已删（M-1/D-14），外壳五项必须有承接；回退是与活跃页签 chrome 重复的第二来源 | §1.8 约束 1/2、§1.8 表 |
| S-6 | `bindingState` 作为页签字段并进 `patch` | **删** | 它只由校验得出、不落盘，是派生状态；现场派生 `bindingValid` 即可 | §1.2、§2 第 8 条、§3.8、§8.3 |
| S-7 | `SqlTab.connectionId` 与 `target.connectionId` 双存 | **删重复** | 二者强制相等就是重复；并入 N-3，只留 `connectionId` | §1.2、§2、§4.1 |
| S-8 | `deriveTabId` + sha256 截 32 位 | **删** | 160 与 32 位都无实测样本；超长样本出现前不引入哈希 | §1.5、§7.1 |
| S-9 | 同名连接主动提示 + 「改到此连接」 | **删** | 现有 `onConnectionChange` 已能改目标；同名匹配是新增交互 | §3.8 第 5 条、§6.3 |
| S-10 | 不渲染 DOM 的按连接宿主组件 | **留** | hook 必须在组件中挂载；且现有 `SqlConnectionContent` 的 UI 就是页签内容，按 §1.3 须由页签面板按 `tab.id` 保活，不能兼任连接级保活容器。证据：`catalog-controller.ts:7-12`（纯 hook）、`workbench-shell.tsx:513-516`、§1.3 | §1.1、§1.3、§15.9 |
| S-11 | 描述符 `dirty(tab)` | **删** | 与 `tab.dirty` 重复，渲染器已通过 `patch({ dirty })` 上报 | §1.4、§8.3 |
| S-12 | `closePolicy='none'` 与 `closable:false` 双字段 | **删双字段** | 同一判据两个字段；`closable` 由 `closePolicy` 派生 | §1.4、§6.2 |
| S-13 | 逐 kind 六条「内容未恢复」文案 + 新「仅本次会话」标注 | **删，合并** | 一条通用模板 + 按 kind 换名词即可；「仅本次会话」放进已有副标题/状态行 | §2.1、§10.2 |

### 16.4 六处第二套容错通道：合并 / 删除 / 差在哪

| # | 第二套通道 | 与谁重复 | 处理 | 差在哪（为什么不能合并） |
| --- | --- | --- | --- | --- |
| C-1 | 从 v3 文件重新导入 | v4 正常读取 | **删除**（同 S-3） | 它是另一条读取来源（旧文件），无法并入单一读路径；保留就会出现两套读入口，所以删而不是合 |
| C-2 | `bindingState` 快照 | 解析时校验 `binding` | **删除**（同 S-6） | 一个是持久化快照、一个是现场校验，无法合成一个字段；正确做法是只留现场校验并派生布尔 |
| C-3 | `revision` + 逐页签 `contentRevision` 双检测 | 两套冲突检测 | **合并为一种**：只留整份 `revision` CAS（同 S-2） | 逐页签版本只是整份 CAS 的更细粒度，无产品证据；合并后冲突一律整份拒绝 |
| C-4 | `chrome` 页签级 + 连接描述符回退 | 同一 `taskActions` 两个来源 | **删回退**（同 S-5） | 两个产出源无法合并成「一个是另一个的回退」而不留分支；只留活跃页签 chrome 一个来源 |
| C-5 | 描述符 `dirty(tab)` 与 `tab.dirty` | 两个脏态来源 | **删除**（同 S-11） | 同一状态不能有两个权威；只留 `tab.dirty` |
| C-6 | 编辑器级脏项 + `tab.dirty` 并入 `deleteConnectionPlan` | 看似两套 | **保留（已是同一通道）** | 这不是第二套通道：两类输入在同一次确认里聚合，§3.6 已合并为一次 |

**结论**：C-1、C-2、C-4、C-5 直接删；C-3 合并为整份 `revision` 一种；C-6 本就是同一通道的两次输入，已在 §3.6 合并为一次确认。全规范不再存在并列保留的容错第二通道。

### 16.5 八组同概念双名：每个概念只留一个名字

| # | 概念 | 旧名 | 保留名 | 处理 |
| --- | --- | --- | --- | --- |
| N-1 | 整表替换 | `initialize` / `setTabs` | `restore` | 旧两入口删除，只留 `restore`（§1.6、§1.7） |
| N-2 | 外壳贡献 | `configure` / `SourcePages` | `chrome` | 删前两者，五项统一走 `chrome`（§1.4、§1.8） |
| N-3 | 页签归属连接 | `ownerConnectionId` / `connectionId` / `target.connectionId` / `bindingConnectionId` | `connectionId`（绑定条目归属为 `binding.connectionId`） | 见下方四名收敛表 |
| N-4 | 修订号 | `revision` / `contentRevision` / `configRevision` | `revision`（布局整份） | `contentRevision` 删除；`configRevision` 留在连接配置、不进页签（§1.2、§4.4） |
| N-5 | 对象详情子视图 | `sub` | `view` | 用于独立 `ObjectTab.state.view`（表/视图/Topic 详情）；对象列表用 `home.state.list`，两者不混（§1.2、§2、§17） |
| N-6 | 不可关闭 | `closePolicy='none'` / `closable:false` | `closePolicy` | `closable` 派生，不设字段（§1.4、§6.2） |
| N-7 | 脏态 | `tab.dirty` / `dirty(tab)` | `tab.dirty` | 删描述符方法（§1.4、§8.3） |
| N-8 | 存储降级 | `storageDegraded` / `broken` | `storageDegraded` | 布局存储统一用 `storageDegraded`；与连接存储 `broken` 同义，注释写明，不再引入别名 |

**「页签属于哪个连接」四名收敛（N-3 的核心）**：

| 旧名 | 原语义 | 收敛后 |
| --- | --- | --- |
| `ownerConnectionId`（代码） | 页签归属 | `connectionId` |
| `connectionId`（TabCommon） | 页签归属 | `connectionId` |
| `target.connectionId`（SQL） | 执行目标连接（恒等于归属） | 删除重复，并入 `connectionId`；`target` 只留 `schema` |
| `bindingConnectionId`（绑定条目） | 绑定条目归属连接（可与页签归属不同） | `binding.connectionId`（不同概念，嵌在 `binding` 内避免与页签归属同名歧义） |

结果：页签归属只有一个名字 `connectionId`；执行目标不再重复存连接；绑定条目归属只有一个名字 `binding.connectionId`。

### 16.6 三处待实测数值改回占位

| # | 位置 | 原写法 | 改回 |
| --- | --- | --- | --- |
| D-1 | §1.3、§11 U-13、§15.3 第 7 项、§15.8 N-2 | 「32MB / 20 面板」当作页签面板定值 | 32MB 字节上限沿用；**面板数量上限标 `@pending-measurement`**，不写 20（20 是按连接计数的旧值） |
| D-2 | §1.5、§7.2 | `TAB_ID_MAX = 160` 定值 + 哈希截 32 位 | 160 标 `@pending-measurement`；**删除哈希与 32 位常量**，超限走准入拒绝 |
| D-3 | §7.2、§11 U-1、§15.8 N-1 | `UNIFIED_TAB_LIMIT >= 24` | 改为「不低于现状各 kind 可开数之和」，值标 `@pending-measurement`；不再写 24 |

### 16.7 一句话结论

**可以按它开工**：收口 6 项与 R-1/R-2 已在文档层闭环，13 条精简项已逐条删或给出保留证据，六处第二套通道已收敛，八组双名已各留一个，三处数值已改回占位；剩余只有 §11/§15.8 的待实测数值与产品文案，不阻塞阶段 0/1 启动。

---

## 17. 对象列表收敛与详情页签（2026-12-02 追加，最终条款）

> **来源**：用户 2026-12-02 新要求。原文：「试图，表，查询列表，kafka详情这种和连接绑定关系的显示，都统一显示到一个固定的对象的页签下面，不需要每个一个显示，然后点击连接相关内容也不用自动跳转到对象的显示，只有点对象页签，才去显示，不点不跳转」。
> **后续口径（覆盖原文中含糊处）**：
> 1. 「每个连接一个固定『对象』页签，页签里只放列表：表、视图、查询列表、Kafka Topic 与消费组，按分类列在这一个页签内。查询列表不再单独占页签；Kafka 总览列表也并入这里。详情另开独立页签，行为与现在打开表一致：同一对象再次打开复用、不重复开；打开详情页签会切到它。点左树表/视图/Topic 属于打开详情页签。点连接行、库名、分组不切页签、不起新页签，只更新对象列表里的选中与筛选；只有用户主动点『对象』页签才显示它。Kafka 列表与详情不同页签。」
> 2. 「之前没有做列表的不用硬做，就把之前已经做了列表的集成到对象中，没有的还是新页签。」因此本节只集成 §17.1 列出的五处已有列表；Nacos/Redis 不硬造对象列表，保持原页签。
> **优先级**：本节是最终条款。与 §17.6 列出的旧条款冲突时以本节为准；未列入 §17.6 的旧条款继续有效。本节只改规范，不改代码。

### 17.1 每连接一个对象列表页签（只放已有列表）

1. **SQL / Kafka 每连接只有一个固定「对象」页签**：`home:<connectionId>`，标题「连接名 · 对象」，`closePolicy='none'`。它只放列表，不放详情。
2. **已有列表的准确范围**（只集成这些，不为没有列表的数据源硬造）：
   - SQL 表列表：现有 `ObjectHome`（folder=`table`）。
   - SQL 视图列表：现有 `ObjectHome`（folder=`view`）。
   - SQL 查询列表：现有 `QueriesPage`（原 `queries` 页签）。
   - Kafka Topic 列表：现有 Kafka `Overview`（root=`topics`）。
   - Kafka 消费组列表：现有 Kafka `Overview`（root=`groups`）；消费组下的 Topic 仍在该列表内，不新增第六个分类。
3. **没有本次对象列表的数据源保持原样**，不硬做对象列表：
   - Nacos：配置/服务列表与详情继续走现有 `home` 总览与 `nacos` 页签（detail/config/history/listeners）。
   - Redis：Key 列表与 Key 详情继续走现有 `home` 总览内嵌，不新增对象页签、不改造成 `home.state.list`。
   - SQL 查询（`sql`）、命令台（`command`）、AI（`ai`）、知识库（`knowledge`）仍是独立页签。

**清单（逐项，不用概括词）**：

| 分类 | 具体位置 | 处置 |
| --- | --- | --- |
| 已有列表 | SQL 表列表（`ObjectHome` folder=`table`） | 并入 `home.state.list.category='tables'` |
| 已有列表 | SQL 视图列表（`ObjectHome` folder=`view`） | 并入 `home.state.list.category='views'` |
| 已有列表 | SQL 查询列表（`QueriesPage`，原 `queries` 页签） | 并入 `home.state.list.category='queries'`，删除 `queries` 页签 |
| 已有列表 | Kafka Topic 列表（`Overview` root=`topics`） | 并入 `home.state.list.category='topics'` |
| 已有列表 | Kafka 消费组列表（`Overview` root=`groups`） | 并入 `home.state.list.category='groups'`；组内 Topic 复用该列表 |
| 没有本次对象列表、保持原页签 | Nacos 配置/服务详情 | 保持 `nacos` 页签；Nacos 总览保持原 `home` |
| 没有本次对象列表、保持原页签 | Redis Key 详情 | 保持现有总览内嵌；不新增对象页签 |
| 没有本次对象列表、保持原页签 | SQL 查询 / 命令台 / AI / 知识库 | 各自 `sql` / `command` / `ai` / `knowledge` 页签不变 |

4. **对象列表状态**：`home.state.list = { category, schema?, group?, name?, filter? }`，`category` 取 `tables | views | queries | topics | groups`；缺省由连接族决定（SQL `tables`，Kafka `topics`）。它只记录列表分类、库/分组、列表选中项与筛选，不记录详情。
5. **详情仍是独立页签**：表/视图/Topic 详情沿用 `object:<connectionId>:<schema>:<objectKind>:<name>`（Kafka 的 `schema` 用 `topics`，`objectKind='topic'`）；同一对象重复打开复用同一 id 并激活，不重复开。Kafka 消费组不单独开详情页签，点组只更新列表选中/筛选。
6. **`queries` 不再是页签 kind**：不写 `queries:<connectionId>:<schema>` id；查询列表是 `home.state.list.category='queries'`。历史 `queries:*` 记录按 §17.4 折叠，不保留第二套 id。
7. 对象列表页签是页签面板层的一个面板（键 `home:<connectionId>`）；对象详情各有自己的 `object` 面板。不得按列表分类再建面板。

### 17.2 点击规则：列表不跳转，详情复用并激活

1. **SQL/Kafka 连接上，点连接行、库名、分组、查询列表入口**：只更新对应连接 `home:<connectionId>` 的 `state.list`（分类/选中/筛选）。执行 `ensure(homeId)`（不存在才创建，不激活）+ `patch(homeId, { state: { list } })`；**不改 active、不改顺序、不新建页签**。对象列表不是当前 active 时，主区不跳转；只有用户点「对象」页签才显示最新列表。
2. **点左树表/视图/Topic，或在对象列表内双击表/视图/Topic**：打开或复用对应 `object` 详情页签，并激活。执行 `open({ id: objectId, ... })`；命中同一对象 id 时只 `patch` 状态并 `activate`，不重复开。行为与现状打开表一致。
3. **点页签条上的「对象」页签**：`activate(homeId)`，显示当前 `state.list`；沿用 §3.1 的单向联动（浏览连接跟随 `tab.connectionId`）。
4. 对象列表页签已是 active 时，点连接行/库名/分组/查询列表就在列表内更新选中/筛选；不新建页签、不改 active。对象详情页签是否 active 不受影响。
5. `selectConnection` 只改浏览连接，不改 `home.state.list`、不改 active（§3.1 保持）。列表选择与切连接是两条独立路径。
6. 查询列表是列表分类，不是详情：点它不打开 `object` 页签；不得新增 `openQueries` 激活型入口。
7. 不新增对象列表写入 API；列表只走 `ensure(home)+patch(home,{state:{list}})`，详情只走 `open(object)`。

### 17.3 未保存草稿与关闭确认

1. `object` 详情页签的 `tab.dirty` 表示该对象网格有未保存修改（`changed/draftRows`）；关闭按 §5.2 走 `discard-confirm`。
2. `home` 对象列表页签没有页签级 dirty（列表只读），且不可关闭；§5.1 的 `requestClose` 对它不生效。
3. 列表选中/筛选切换不会丢失对象草稿：草稿属于各自 `object` 详情页签，不属于 `home`。只有关闭 `object` 页签才可能丢草稿。
4. 删除连接时，每个 `object` 详情页签各计一条，`home` 列表计一条；当前对象 dirty 通过对应 `object.dirty` 进入 §3.6 的 `deleteConnectionPlan`，仍只弹一次确认。
5. 不新增「每个对象一份草稿缓存」；对象草稿不落盘，关闭即丢，确认是唯一保全手段。

### 17.4 持久化、恢复与迁移

1. 磁盘保留 `home:<connectionId>` 与各 `object:<connectionId>:...` 详情页签；`home` 只写 `state.list`，不写 `kind:'queries'` 记录（§4.1）。
2. 恢复：`restore` 恢复 `home.state.list` 与各 `object` 的 `state{schema,name,objectKind,view}`；不恢复列表数据、滚动位置、网格数据、筛选、分页、草稿（§4.3）。列表选中项已不存在时只清空 `state.list.name`，保留列表页签；不自动打开详情、不新建页签。
3. **折叠函数**：新增唯一纯函数 `foldQueriesIntoTab(tabs)`（名称可等价，但只能有一处），只把 `queries:<connectionId>:<schema>` 折叠为对应连接 `home:<connectionId>` 的 `state.list={category:'queries',schema}`：
   - 若 `activeTabId` 命中被折叠的 `queries` 页签，改为 `home:<connectionId>`；否则 active 不变。
   - 该连接已有 `home`：保留原位置并写入 `state.list`；没有：在第一个被折叠 `queries` 页签的位置插入 `home`。其余页签相对顺序不变。
   - **`object:*` 详情页签不折叠、不删除、不改变 id**。
   - 折叠幂等；只此一个入口，不新增第二个版本分支。`version < 4` 的 `migrateTabsToV4` 与 `sanitizeTabs` 的前置规范化都调用它。
4. 多窗口仍只做整份 `revision` 拒绝（§4.4）。`home.state.list` 变化按 `patch` 走 500ms 合并，不进入「结构」定义；两个窗口同时改列表选中/筛选按整份冲突处理，不合并。对象详情的 `state.view` 仍按现有规则处理。
5. `home.state.list` 不是结构：不参与 §4.1 约束 5 的「结构变更立即保存」；也不改变页签顺序/集合。
6. 保存时仍按 §8.2 剥离非 SQL 的 `dirty`；`home` 不写 `dirty`，`object` 的 `dirty` 只作恢复首帧参考，恢复后重算。

### 17.5 默认页签与删除连接

1. §6.2 的默认集合不变（SQL `home`；Kafka/Redis `home/ai/knowledge`；Nacos `home`）。只有 SQL/Kafka 的 `home` 是对象列表页签；Redis/Nacos 的 `home` 保持原总览。默认集合不得补 `object`/`queries`。
2. `home` 缺失即补的规则不变；补建只 `ensure`，不激活。列表更新触发的 `ensure(home)` 同样不激活。
3. 删除连接时，`tabsOfConnection` 返回的每个 `object` 详情各一条、`home` 一条；确认框按这些条目列出，仍只弹一次。列表状态随 `home` 删除，详情状态随各自 `object` 删除。
4. 孤儿自愈：`home` 与 `object` 都属于非 SQL kind，连接不存在时按 §3.9 删除；SQL 页签仍保留 `missing`。
5. 本次不把 Nacos/Redis 改造成对象列表；没有列表的数据源继续按原页签行为，不得为了「统一」新建列表或新增页签。

### 17.6 受影响既有条款：改 / 作废

| 既有条款 | 处置 | 具体 |
| --- | --- | --- |
| §1.2 `TabKind` / `ObjectTab` / `QueriesTab` | 改 | 保留 `object` 详情 kind；删除 `queries` kind；`HomeTab` 增 `state.list`；新增 `ObjectListState`（§17.1） |
| §1.4 `describe` 对象标题 | 改 | `home` 对象列表固定「连接名 · 对象」；`object` 详情用「连接名 · schema.name」；查询列表不是页签 |
| §1.5 id 规则 object/queries 行 | 改/作废 | 保留 `object:<conn>:<schema>:<kind>:<name>` 详情 id；作废 `queries:<conn>:<schema>`；查询列表无 id |
| §1.6 open/ensure/patch/activate | 改 | 表/视图/Topic 详情走 `open(object)` 复用并激活；连接行/库/分组/查询列表走 `ensure(home)+patch(state.list)`，不改 active；`activate(home)` 只由用户点「对象」触发 |
| §2 对象/queries 行与 §2 第 2/7 条 | 改 | 拆成「对象列表（home）」与「对象详情（object）」两行；`queries` 并入 `home.state.list`；不再每库一查询列表页签 |
| §2.1 对象行 | 改 | 拆成「对象列表」与「对象详情」两行，分别写占位语义 |
| §3.1 切连接/可见反馈 | 改 | 连接行/库/分组/查询列表只 patch 列表，不改 active；表/视图/Topic 打开详情并激活；`activate(home)` 只显示列表 |
| §3.3/§3.4/§3.5 对象/queries 行 | 改 | 对象详情与对象列表各一行；`queries` 并入列表；恢复 `home.state.list` 与 `object.state.view`；列表选中项失效只清空选中 |
| §3.6 删除连接清单 | 改 | 删除清单为 `object / home / ...`；每个详情各一条、列表一条；无 `queries`；SQL 仍 missing |
| §3.7 矩阵 queries 列 | 作废 | `queries` 不再单列；新增「对象列表（home）」列，保留「对象详情（object）」列 |
| §4.1 磁盘示例 object/queries 条目 | 改 | 保留 `home:c1`（带 `state.list`）与 `object:c1:...` 详情；删除 `queries:c1:...` |
| §4.2 迁移 | 改 | 新增 `foldQueriesIntoTab`；只折叠 `queries:*`，`object:*` 原样保留；active 命中 queries 改指 home |
| §4.3 对象 view 行 | 改 | `object.state{...view}` 与 `home.state.list` 落盘；数据/筛选/分页/草稿不落盘 |
| §4.4 多窗口 | 改 | `home.state.list` 按内容元数据 500ms 合并；对象详情沿用现有规则；不新增对象级修订；整份 revision 拒绝 |
| §5.2 对象行 / queries 行 | 改/作废 | 对象详情可关闭走 `discard-confirm`；对象列表 `home` 不可关闭；`queries` 不再有行 |
| §5.3 对象 close-page guard 行 | 改 | 对象详情仍可关闭，但关闭确认统一走 `tab.dirty` + `buildClosePlan`；删对象自己的 close-page guard |
| §6.2 home 渲染分派 | 改 | SQL/Kafka 的 `home` 是对象列表页签「对象」；Redis/Nacos 的 `home` 保持原总览；详情不塞进 home；不得补 `queries` |
| §6.3 三态占位 | 改 | 列表选中项失效只清空选中；对象详情随连接删除，不制造 missing 对象详情 |
| §7.1 按 kind 校验 | 改 | 恢复 `object` 校验；删除 `queries`；增加 `home.state.list` 校验 |
| §7.2 配额 | 改 | 查询列表不占 kind 配额；`object` 详情仍按 `QUOTA.object` 计量；`home` 每连接一条 |
| §8.2 非 SQL dirty | 改 | 对象详情 dirty 上报；对象列表 home 无 dirty；queries 无 dirty |
| §9 标题/§9.2 | 改/作废 | 查询列表不再是页签；改为对象列表 `home.state.list.category='queries'` |
| §10.2 重开页签 | 改 | 对象详情适用重开语义；对象列表不可关闭，不适用 |
| §12.2 不并入页签 | 改 | 对象列表分类不是页签；对象详情是独立页签；Nacos/Redis 保持原状 |
| §13.1 M-3/M-11/M-15 | 改/新增 | id 规则恢复 object、queries 归属 home 列表；新增 M-15 |
| §13.2 阶段 3 | 改 | 改为对象列表 + 对象详情收敛 |
| §13.3 V-14/V-33~V-37 | 改/新增 | 同对象详情复用；连接行/库/分组/查询列表不改 active；表/视图/Topic 打开详情并激活；queries 折叠 |
| §13.4 删除清单 | 改 | 增补删除 `openQueriesTab`/`catalogSelections`；保留 `openObject` 详情创建 |
| §14.2 D-16 | 改 | 对象详情关闭路径保留，不清空 |
| §14.2 D-19/D-20 | 新增 | 查询列表页签折叠；shell 第二份列表选中态 |
| §16.5 N-5 | 改 | `sub`→`object.state.view` 详情子视图；对象列表用 `home.state.list` |
| 其他未列条款 | 保留 | 与本节不冲突 |

### 17.7 实现改动代码位置清单（文件 + 大致位置 + 改什么）

> 行号以当前工作树为准；落地时以符号搜索为准。**本节只列位置，不写代码。**

| # | 文件 | 大致位置 | 改什么 |
| --- | --- | --- | --- |
| 1 | `src/client/sql/workspace-bindings.tsx` | `homeTabId` :44；`initialTabs` :89；`openObject` :243-249；`objectTabLabel` :250；`openQueriesTab` :316-318；`actionsRef` :384-396；`keepTab` :418；`describe` :422-432；`content` :461-469；`status` :473-480；右键菜单 :482-485 | **保留** `openObject` 作为表/视图详情页签（复用+激活）；**删除** `openQueriesTab` 的页签创建，改为 `ensure(homeTabId)+patch({state:{list:{category:'queries',schema}}})`，不激活；`home` 内容渲染对象列表（表/视图/查询列表分类），不再渲染详情；`home` 标签固定「对象」，`object` 标签仍 `schema.name`；删除 `queries` 的 describe/status 分支 |
| 2 | `src/client/sql/workspace-bindings.tsx` | `ObjectHome onOpen` :461；右键 `openObject` 调用 :482-485 | 双击/打开数据/结构/字段/索引仍打开/复用 `object` 详情页签并激活；不要改成只 patch 列表。连接行/库/查询列表入口改为只更新 `home.state.list` |
| 3 | `src/client/workspace/shell/workbench-shell.tsx` | `catalogSelections` :147；`selectCatalogObject` :150-153；`buildContext` :380-392；`SourceTree` :436；`SourceConnectionContent` action :564；`SqlConnectionContent` action :582 | 删除 shell 级 `catalogSelections` 第二份列表选中态；连接行/库/分组/查询列表改为写对应连接 `home.state.list`（`ensure+patch`，不激活）；表/视图/Topic 仍走 `open(object)`（SQL 可经 `controller.openObject`）打开详情并激活；SQL 的 `open-object` action 不改语义 |
| 4 | `src/client/kafka/overview.tsx` | `selected`/`detail` :50-59；`open()` :91-121；列表 `onOpen` :262-269；`selection` prop :34-48 | 列表页只读 `home.state.list`；`open(node)` 不再本地切换详情，改为：Topic 节点上报 `onOpenObject` 打开 `object` 详情页签；消费组节点只上报 `onSelectList` 更新 `home.state.list`；`detail` 数据缓存移到 Topic 详情渲染器，不再留在列表页 |
| 5 | `src/client/kafka/catalog-tree.tsx` | props :23-28；节点点击 :173 | 回调拆分：Topic 节点 → 打开详情页签；消费组/连接/分组 → 只更新对象列表选中/筛选；不把 Topic 点击改成只 patch 列表 |
| 6 | `src/client/data-sources/kafka.tsx` | `useKafkaBindings` :38-50；`overview` :93-106 | 删除 `catalogSelection` 第二份入参；列表读 `home.state.list`；Topic 详情改由 `object` 页签渲染器接管；`jump/onReturn` 保留为列表内临时导航，但最终写 `home.state.list` |
| 7 | `src/client/workspace-sources.tsx` | `catalogSelection` / `onCatalogObject` :29-31 | 上下文拆成「对象列表选中/筛选」与「打开对象详情」两个语义；不得再用一个 `catalogSelection` 同时充当列表选中和详情身份 |
| 8 | `src/client/sql/catalog-controller.ts` | `openObject` / `openQueries` 暴露处 | **保留** `openObject`（详情页签复用+激活）；**删除** `openQueries` 的页签语义，改为上层写 `home.state.list`；控制器只负责树高亮/展开/焦点 |
| 9 | `src/client/object-workspace.tsx` | `objectWorkspaceMemoryKey` :34；`ObjectWorkspace` :39-55；`navigationId` :117 | 组件本身保留，用于 `object` 详情页签；`navigationId` 仍按对象身份；关闭详情页签时保留现有 `forgetWorkspaceMemory` 清理 |
| 10 | `src/shared/workbench-tabs.ts` | `TAB_ID_MAX` :28；`sanitizeTab` :86-100；`sanitizeWorkbenchTabs` :114-140；`migrateTabsToV4` 落点 | 保留 `object` kind/id 与校验；删除 `queries` kind/id；新增 `ObjectListState`/`HomeTab.state.list` 校验；新增 `foldQueriesIntoTab` 并接入迁移与 `sanitizeTabs`；不得截断 id |
| 11 | `src/client/workspace/source/default-tabs.ts` | `DEFAULT_COMMAND_TABS` :9-14 | 保留 `home/ai/knowledge`；不得加入 `queries`；`home` 是对象列表页签，`object` 详情不默认建 |
| 12 | `src/client/workspace/parts/retained-workspace.tsx` | `RetainedWorkspaces` :29-45；`:35` 存活判据 | `home` 对象列表占一个面板；每个 `object` 详情按各自页签 id 占一个面板（现状不变）；不要把所有对象合并成一个面板 |
| 13 | 测试 | `test/workbench-tabs.test.mjs`、对象/Kafka 相关测试、`scripts/*ui-acceptance*` | 断言：连接行/库/分组/查询列表不新增页签、不改 active；点「对象」显示列表；表/视图/Topic 打开/复用详情并激活；`queries` 折叠进 `home.state.list`；对象详情关闭确认仍在 |

**明确不改的文件/范围**：`src/client/data-sources/redis.tsx` 与 Nacos 工作区不新增对象列表、不改造总览；Redis Key 详情继续内嵌，Nacos 配置/服务详情继续走 `nacos` 页签。不要借本次改动给它们硬做对象列表。

### 17.8 自查：与既有章节不矛盾

| 检查点 | 结论 |
| --- | --- |
| 页签恢复 | 恢复 `home.state.list` 与各 `object` 详情；不恢复草稿/数据；历史 `queries` 由 `foldQueriesIntoTab` 折叠进对应 `home`，`object` 详情原样保留；`activeTabId` 命中 `queries` 时改指 `home`，不会指向已删除 id（§17.4、§3.5） |
| 默认页签 | SQL/Kafka/Redis/Nacos 的默认集合仍只有 `home`（及命令族 `ai/knowledge`）；不补 `object`/`queries`；补建只 `ensure`，不激活（§17.5、§6.2） |
| 多窗口 | `home.state.list` 是内容元数据，500ms 合并，不进入结构；对象详情沿用现有规则；不新增对象级 revision；冲突仍按整份 `revision` 拒绝，不合并（§17.4、§4.4） |
| 删除连接 | 每个 `object` 详情各一条、`home` 一条；对象详情 dirty 计入各自 `object.dirty`，仍一次确认；SQL 仍保留 `missing`；孤儿自愈删除非 SQL 的 `home/object`（§17.5、§3.6、§3.9） |
| 关闭确认 | `home` 对象列表不可关闭，`requestClose` 不生效；`object` 详情可关闭，dirty 走 `discard-confirm`；两者不混用（§17.3、§5.2、§5.3） |
| 页签条/数量 | SQL/Kafka 每连接一条「对象」列表页签；每个表/视图/Topic 详情各一条 `object` 页签；查询列表不占页签、不占 kind 配额；对象详情仍按 `QUOTA.object` 计量（§17.1、§7.2、§1.4） |
| 点击行为 | 连接行/库名/分组/查询列表只 `ensure+patch` 列表，不改 active/顺序；未激活时不渲染新列表；只有 `activate(home)` 才显示；表/视图/Topic 打开/复用详情并激活（§17.2、§3.1） |
| 列表选中项失效 | 只清空 `home.state.list.name`，保留列表页签；不自动打开详情/新建页签（§17.4、§6.3） |
| `queries` 残留 | `queries` 不再是 kind/id；全部改为 `home.state.list.category='queries'`；旧记录迁移折叠（§17.1、§17.4、§9.2） |
| Nacos/Redis 范围 | Nacos 配置/服务详情仍是独立 `nacos` 页签；Redis Key 列表/详情仍在现有总览内嵌；两者都不新增对象列表、不改造（§17.1 第 3 条、§12.2） |
| `home` 非关闭 vs 对象 dirty | `home` 只读列表，`closePolicy='none'`；`tab.dirty` 只属于 `object` 详情。两者不矛盾：列表不可关、详情可关并按 draft 确认（§17.3、§8.2） |
| API 最小化 | 列表只用 `ensure(home)+patch(state.list)`；详情只用现有 `open(object)`；不新增 `openQueries`/`selectObject` 写接口（§17.2、§1.6） |
| 已有列表范围 | 只列 SQL 表/视图/查询列表、Kafka Topic/消费组列表五处；Nacos/Redis 没有本次对象列表、保持原页签；没有列表的数据源不硬做（§17.1 第 2、3 条） |

