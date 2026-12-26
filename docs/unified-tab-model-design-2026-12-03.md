# 统一页签模型设计（2026-12-03）

> 性质：方案稿。只写设计与落点，不动代码；实施按 §6 分批。
> 相关前序：`docs/tab-unified-spec-2026-12-01.md`（终态目标：一条页签条 + 唯一管家）、
> `docs/fix-duplicate-new-task-strip-2026-12-02.md`（上一轮：入口唯一化）。

## 1. 现状：四套页签模型并存

| 源 | 实现入口 | 条数 | 常驻页签 | 按需页签 | 经验库形态 |
| --- | --- | --- | --- | --- | --- |
| SQL | `sql/workspace-bindings.tsx`（SourcePages） | 2（外层 + 内层） | 外层「对象」；内层「AI 查询」 | `sql:uuid` 查询（外层） | 「对象」页签里的 `queries` 分类（`QueriesPage`） |
| Kafka | `data-sources/kafka.tsx`（CommandWorkspace） | 2（外层 + 内层） | 外层「对象」；内层「AI 查询」「经验库」 | `query` 查询、`object` Topic 详情 | 独立页签 `knowledge` |
| Redis | `redis/workspace.tsx`（CommandWorkspace） | 1（内层） | 「总览」「AI 查询」「经验库」 | `query` 命令台 | 独立页签 `knowledge` |
| Nacos | `nacos/workspace.tsx`（SourcePages） | 1（内层） | `home:${id}`「总览」 | `activity`、配置 / 服务详情 | 无（操作记录里混着） |

外层条只收两类：全局「对象」页签 + `kind === 'sql'` 的查询页签（`workbench-shell.tsx:381-392`）。
其余全部掉进连接工作区的内层条（`source-workspace.tsx:180-183`）。

## 2. 根因（每条对应一个诉求）

### R1 AI / 经验库只能待在内层条

外层条的 tab 集是白名单：对象 + `kind==='sql'`（`workbench-shell.tsx:381-392`、`:408-413`）。
AI 是连接级页签（SQL 的 `ai:${id}`、命令源的裸 `ai`），永远进不了外层，只能被内层条画在第二行。
→ 诉求「AI 和对象同一行」= 外层条必须收 `kind==='ai'`，并且 AI 页签 id 要按连接唯一。

### R2 经验库占页签，与 SQL 的「查询」是两套模型

命令源把经验库做成常驻页签 `knowledge`（`workspace/source/default-tabs.ts:9-14`），内容走
`KnowledgeLibrary`＋`useKnowledgeLibrary`；SQL 把它做成「对象」页签里的 `queries` 分类，
内容走 `QueriesPage`（列表 + 新建 / 相似 / 归档 / 插入）。同一件事两套 UI、两套入口。
→ 诉求「经验库和数据库的一样」= 统一按 SQL 的模型：经验库是「对象」页签里的一个分类。

### R3 点左侧连接后主区不换内容（用户说的「点击没有显示」）

`pickConnection` 对 SQL/Kafka 只做 `ensureHomeTab`，**不切 active**（`workbench-shell.tsx:353-359`，
注释写的是「点连接行只确保它存在，不激活、不跟随」）。而外层条又把**所有连接**的 SQL 页签混排在一起
（`sqlStrip` 不按 owner 过滤），于是 active 一直钉在上一个连接的页签上。

实测（双 MySQL + Redis 夹具，点击左侧连接行）：

| 操作 | 外层条 | active | 主区内容 |
| --- | --- | --- | --- |
| 初始 | 对象 / 查询1·mysql-a / 查询1·mysql-b | 查询1·mysql-a | mysql-a 编辑器 |
| 点 mysql-b | 同上 | **仍是查询1·mysql-a** | **仍是 mysql-a 编辑器** |
| 点 redis-a | 外层仍是两个 MySQL 查询；内层出现 总览/AI 查询/经验库 | 总览 | Redis 总览 |

→ 左侧选中与右侧显示脱钩：这是"点了没反应"的直接原因。

### R4 Redis / Nacos 没有「对象」页签

「对象」页签只对 `usesObjectList` 生成（`workbench-shell.tsx:343-346`，仅 sql|kafka）。
Redis/Nacos 的家是 `overview`（无主共享 id）/`home:${id}`「总览」，内容是各自概览页。
→ 诉求「Redis、Nacos 也放到对象里面」= 对象页签对所有 family 生成，内容按 family 分派，
做不到一页就整块替换内容（用户已明确接受这个降级）。

## 3. 目标模型：一条页签条

```
┌──────────────────────────────────────────────────────────────────────┐
│ ＋新建任务 │ 对象 │ AI │ 查询 1 · mysql-a │ 订单表 · orders │ …      │  ← 唯一一条
├──────────────────────────────────────────────────────────────────────┤
│  对象页签内容：                                                       │
│  [表] [视图] [查询]        ← 分类条，随数据源不同                      │
│  ……列表 / Key 浏览 / 配置列表 / Topic 列表……                          │
└──────────────────────────────────────────────────────────────────────┘
```

### 3.1 页签归属规则（唯一一条的判据）

| 页签 | id | owner | 常驻 | 说明 |
| --- | --- | --- | --- | --- |
| 对象 | `object-list` | 无（全局唯一） | 是，不可关 | 内容跟随当前浏览连接 |
| AI | `ai:${connectionId}` | 是 | 是，不可关 | 显示「AI」二字 |
| 服务页签 | `sql:uuid` / `object:…` / `config:…` / `activity:…` | 是 | 否 | 各源现状 id 保留 |
| ~~经验库~~ | — | — | — | 不再是页签，见 §3.3 |

外层条渲染集合 = `对象` ∪ `{tabs where owner === 当前浏览连接}`。
内层条删除，各源只渲染内容（`SourcePages.hideTabs` 变默认行为，最终删字段）。

### 3.2 对象页签的内容分派

| 源 | 对象页签内容 | 分类条 |
| --- | --- | --- |
| SQL | `ObjectHome`（表 / 视图） | 表 · 视图 · 查询 |
| Kafka | `KafkaObjectList`（Topic / 消费组） | Topic · 消费组 · 查询 |
| Redis | `RedisOverview`（Key 浏览 / 类型 / TTL） | Key · 查询 |
| Nacos | `Overview`（配置 / 服务列表） | 配置 · 服务 · 查询 |

统一外壳用现成的 `ObjectListShell`（`workspace/parts/layout/object-list-shell.tsx`）：
标题 + 计数 + 分类条 + 工具栏 + 列表体，四个源只提供列表体与分类定义。

### 3.3 经验库 → 对象页签里的「查询」分类

- 所有源统一用 `QueriesPage`（`sql/queries-page.tsx`）：列表列、新建、相似、归档、插入。
- 数据通道不变：`bridge.templates('template-…')`。连接级 bridge 已经支持（`connection-workspace-bridge.ts:50-53`），
  Redis/Kafka/Nacos 不需要新接口。
- `knowledge` 常驻页签删除；`useKnowledgeLibrary`/`KnowledgeLibrary` 的编辑器形态并入
  `QueriesPage` 的「插入 / 打开」动作（点击条目打开对应服务的查询页签并回填）。

### 3.4 点连接的行为（修 R3）

点左侧连接行 = **切换「当前浏览连接」并激活该连接上次活跃的服务页签；没有服务页签就落到「对象」**。
不再出现「选中 A、右侧显示 B」。切到别的 family 时，对象页签整体换成该 family 的对象内容。

## 4. 落点（文件级）

| 文件 | 改动 |
| --- | --- |
| `workspace/shell/workbench-shell.tsx` | ① `sqlStrip` → `ownedStrip`：收当前连接全部页签（对象/AI/服务页签），按 owner 过滤 ② `usesObjectList` 扩到所有 family（对象页签全源化）③ `pickConnection` 切 active ④ `newTaskActions` 菜单按 family 提供「查询 / 命令台 / 配置 / AI / 经验库(→对象·查询分类)」 |
| `workspace/source/source-workspace.tsx` | 内层条下线（`hideTabs` 默认 true，随后删字段）；`CommandWorkspace` 去掉 `ai`/`knowledge` 常驻页签，只保留服务页签 |
| `workspace/source/default-tabs.ts` | `DEFAULT_COMMAND_TABS` 收缩为 `['overview']`（或整删，改由 shell 生成对象/AI） |
| `workspace/source/object-list.ts` | 已具备 `OBJECT_LIST_TAB_ID` / `aiTabId`；补 `objectCategory` 状态（现有一份，扩到全源） |
| `sql/workspace-bindings.tsx` | `keepTab/stripTab` 白名单按新模型收敛；经验库分类改由统一外壳提供 |
| `data-sources/kafka.tsx` | `homeTab`/`shellTaskActions` 移除；改为提供对象页签的分类与列表体 |
| `redis/workspace.tsx` | 从 CommandWorkspace 的 `overview` 迁到对象页签内容；命令台 id 加连接维度 |
| `nacos/workspace.tsx` | `home:${id}` → 对象页签内容；`activity` 保留为服务页签；配置/服务详情不动 |

## 5. 迁移与兼容

- **持久化页签**：`shared/workbench-tabs.ts` 的 `sanitizeWorkbenchTabs` 会在下次保存时写回。
  旧的无主 id（`ai`、`knowledge`、`overview`、`home:${id}`）需要一次性迁移：
  `ai`/`knowledge` 丢弃（常驻页签由 shell 重建），`home:${id}`/`overview` 丢弃（对象页签接管）。
- **对象页签列表状态**：`state.lists[connectionId]` 已有，Redis/Nacos 需要补写 `category`。
- **不变量**：单连接页签数上限 `WORKBENCH_TAB_MAX = 24` 不变；对象/AI 不占配额（不可关）。

## 6. 分批与验收

| 批次 | 内容 | 验收 |
| --- | --- | --- |
| P0 | 修 R3：点连接切 active；外层条按 owner 过滤 | 探针：点 mysql-b 后 active=对象(mysql-b)，主区内容随连接变 |
| P1 | AI 上移：外层条收 `ai:${id}`，文案「AI」；内层条下线 | 一条条；点连接后 AI 页签跟着换 owner |
| P2 | 对象页签全源：Redis/Nacos 的概览进对象页签 | 四个源都有「对象」，内容整块替换 |
| P3 | 经验库并入「查询」分类，删 `knowledge` 页签；旧 tabs 迁移 | 命令源无「经验库」页签；对象·查询分类能列条目并打开 |

验收脚本需同步：`verify-modules/m09-frame.mjs`（外层条断言）、`m12-kafka.mjs`（当前已红，
选择器仍指向重构前的详情结构，需一并修）、`m13-nosql.mjs`、`scripts/kafka-readonly-ui-acceptance.mjs`。

## 7. 待你拍板的三点

1. **点连接**：落到「对象」（统一、可预测）还是「该连接上次的服务页签」（回到上次工作现场）？建议后者，都没有时才落对象。
2. **AI 页签**：每连接一个（切连接就换内容，页签上只有一条「AI」）还是全工作台一个？你说"就显示一个 ai 就行"，我按每连接一个、同一条标题实现，视觉上永远只有一条。
3. **经验库**：并入对象页签的「查询」分类（推荐，与 SQL 完全一致），还是保留在「＋新建任务」菜单里点开一个列表页？

## 8. 实施进度（2026-12-03）

已拍板：点连接回上次页签、AI 每连接一个、经验库并入对象「查询」分类。

| 批次 | 状态 | 落点 |
| --- | --- | --- |
| P0 点连接跟随 | ✅ 完成 | `pickConnection` 统一走 `followConnection`；落点优先「该连接上次的服务页签」→ 对象页签，AI 不作为落点 |
| P1 AI 上移 + 内层条下线 | ✅ 完成 | 外层条收 `ai:${id}`（文案「AI」）；`WorkspaceFrame` 不再渲染内层条；`CommandWorkspace` 的页签按 kind 分派 |
| P1.5 页签按连接隔离 | ✅ 完成（超出原计划） | 外层条只列当前浏览连接的页签，不再跨连接混排（这是「点连接切不过去」的另一半原因） |
| P2 对象页签全源 | ✅ 完成 | 对象页签对所有 family 生成；Redis = Key 概览，Nacos = 配置/服务总览，Kafka = Topic/消费组，SQL = 表/视图 |
| P3 经验库并入「查询」分类 | ⏳ 未做 | 经验库已从常驻页签降为「＋新建任务」菜单里的按需页签，但尚未并进对象页签的分类条 |

实测（真实夹具，四类连接切换）：一条页签条；SQL `[对象｜查询 1｜AI]`、Redis `[对象｜AI]`、Kafka `[对象｜AI]`；
点连接后 active 跟随、对象内容按 family 整块替换，无页面报错。`m09` 复跑 `failed=0`。

P3 落地时还要一并处理：`default-tabs.ts` 与 `SourcePages.hideTabs/taskActions/stripTab` 的死字段清理、
旧持久化页签（`ai`/`knowledge`/`overview`/`home:${id}`）迁移，以及 `m12/m13` 验收脚本对齐。

