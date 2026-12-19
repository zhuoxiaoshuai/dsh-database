# 第三轮对抗之一：落地模拟（可行性）

> 日期：2026-12-01
> 性质：只读审查。未改代码、未改规范。
> 对象：`docs/tab-unified-spec-2026-12-01.md`（下称「规范」），逐条回代码核对，不采信其修订说明。
> 代码基线：分支 `cleanup/d0-redundancy`，HEAD `6489dd2`，工作树含未提交改动。
> 方法：假设现在按 §13.2 的阶段顺序开工，逐阶段回答四问；再专项核对三处高风险。

---

## 0. 结论摘要

**判定：不能按现规范直接开工。** 不是方向问题，是规范与代码之间有 5 处硬冲突、3 处信息缺失导致阶段目标自相矛盾、6 条删除判据不可执行。

| 级别 | 编号 | 结论 | 规范位置 | 代码依据 |
| --- | --- | --- | --- | --- |
| 阻塞 | F-1 | 阶段 0 一旦写 v4，同一构建的 UI 与回滚构建都看不到 SQL 正文；与「小步可回滚」冲突 | §13.2 阶段 0、§4.2、§4.5 | `conversation-workbench-store.ts:107`、`:185`；`workbench-shell.tsx:96-100` |
| 阻塞 | F-2 | 「不新建组件」做不到：目录控制器是 hook，普通 Map 装不下 | §1.3、§12.1 O-7 | `sql/catalog-controller.ts:7-12`；`workbench-shell.tsx:513-516` |
| 阻塞 | F-3 | `restore` 的调用者、`deleteConnectionPlan` 的构建者都在父组件，但 TabManager 规定在子组件，规范没给接口；父组件在无连接时根本不渲染子组件 | §1.1、§1.7、§3.6、§3.9 | `database-workspace.tsx:166-203`、`:378-407`、`:572` |
| 阻塞 | F-4 | §13.4 要求「保存回执改走 restore」，§1.7/§4.1 明令禁止；二者不能同时满足 | §13.4 vs §1.7、§4.1 约束 8 | `database-workspace.tsx:145-153` |
| 阻塞 | F-5 | 阶段 1 删 initialize 后，命令族要么没默认页签，要么补了也渲染空白；V-4/M-6 在阶段 1 不可能转绿 | §13.2 阶段 1/阶段 4、§6.2、M-6、V-4 | `source-workspace.tsx:163`、`:189-217` |
| 需拍板 | D-1 | `tabsRevision` 从哪来（新计数器/复用 `revision`/落盘），自己写入的回执如何不触发自我 restore | §4.4、§4.1 约束 5、D-10 | `connection-service.ts:189-190`、`:388`、`:401`、`:671`；`database-workspace.tsx:197` |
| 需拍板 | D-2 | 「一次原子写盘」跨两个文件，做不到；连接与页签不是一个 `save()` | §3.6、§3.9、§4.1 约束 7 | `saved-connections.ts:62` vs `conversation-workbench-store.ts:53-55` |
| 需拍板 | D-3 | 外壳六项中 toolbar 无生产者；taskActions/notice/extra 是组件态，`chrome(tab, ctx)` 的 `ctx` 未定义 | §1.8、V-17 | `source-workspace.tsx:37-56`、`:134-157`；`sql/workspace-bindings.tsx:426-492` |
| 需拍板 | D-4 | 页签条唯一化的时点与命令/Nacos id 迁移顺序冲突 | §13.2 阶段 1 vs 阶段 4/5 | `source-workspace.tsx:163`、`:191-192`；`nacos/workspace.tsx:344-350` |
| 需拍板 | D-5 | 字段表缺 `contentEpoch`/`savedExperience`，`patch` 白名单装不下，迁过去会丢功能 | §1.2、§1.6、§2 SQL 行 | `sql/workspace-bindings.tsx:37`、`:287`、`:299-301`；`sql-workspace-tab.tsx:105`、`:264-271`、`:788` |
| 需拍板 | D-6 | 非 SQL 脏项没有保存句柄，「保存可保存项并删除」按钮事实上永远不出现 | §3.6 第 2 步 | `sql-workspace-tab.tsx:261-262`；`workbench-shell.tsx:342` |
| 需拍板 | D-7 | 对象页签的 `beforeunload` 随 `useNavigationGuard` 一起被删，§5.3 却声称保留 | §5.3、D-7 | `object-workspace.tsx:117`；`navigation-guard.ts:19-25` |

第 14 章删除清单本身：**方向可执行，判据有 4 条跑不出真信号，漏删 7 类，1 处误删风险**，详见第 5 节。

---

## 1. 逐阶段走查

### 阶段 0　模型与迁移

规范目标：`UnifiedTab`、id 纯函数、`sanitizeTabs`（不裁量、不截断）、v3→v4 迁移、单份写盘、写前字节校验（§13.2 阶段 0）。

1. **会撞到哪套机制**
   - 读盘只认 1/2/3：`conversation-workbench-store.ts:107` 对 `version` 做白名单，4 会被抛错，随后 `load()` 走 catch：备份 `.corrupt.bak` 并返回空布局（`:151-156`）。
   - 写盘写死 v3：`:185`。
   - 客户端只有一条恢复路径，而且读的是旧字段：`workbench-shell.tsx:96-100` 读 `tab.name/tab.sql`，并无条件解引用 `tab.target.connectionId`。
   - 宿主侧同样读旧字段：`sanitizeConnectionWorkbench` 在每次读写都处理 `queryTabs`（`shared/workbench.ts:595-604`、`:614`），不是迁移代码。
2. **会不会让别处暂时坏掉**：会，而且是最坏的一种「看起来没坏」。
   - 阶段 0 一旦把 v4 写盘，同一构建里 UI 仍按 `name/sql` 复原：SQL 页签会显示成「未命名查询」+ 空正文（`tab.name` 为 `undefined`），正文还在磁盘上但用户看不到。
   - 回滚到上一版构建：`parseLayoutText` 抛错 → `.corrupt.bak` + 空布局，页签全部不可见。
   - 这与 §13.2 标题「小步可回滚」直接冲突（见第 6 节 C-3）。
3. **是否必须停下来拍板**：是。要拍：**阶段 0 是否允许同时改客户端恢复映射**。不允许 → 不能写 v4；允许 → 阶段 0 事实上包含阶段 1 的一部分，阶段划分要重写。
4. **验收能不能跑出红绿**：纯函数与迁移可以（`package.json:133` 的 `node --test` 就能跑）。但 §4.2 说「`version===4` 时调用 `migrateTabsToV4`」，§14.3 说「`version===4` 直接走 `sanitizeTabs`」，两处相反（第 6 节 C-2），迁移测试没有唯一基线，红绿无法判定。

### 阶段 1　管家与一条页签条

规范目标：`TabManager` 接管、`restore`、删 `initialize/configure`、`chrome(tab, ctx)` 接管外壳、先迁 SQL+home、`ensureConnectionDefaults`（§13.2 阶段 1）。

1. **会撞到哪套机制**
   - 命令工作区每次挂载都整表重置：`source-workspace.tsx:163` 调用 `useNavigationConfiguration(navigation, {initialItems: DEFAULT_COMMAND_TABS…}, connection.id)`，它先 `configure` 再 `initialize`（`workspace-navigation.ts:48-51`），`initialize` 直接 `setTabs(initial.initialItems)`（`:36-42`）。这就是 M-1 要修的「命令首开重置」。
   - 页签配置对象本身也在另一个通道被下发：`ExternalComposedWorkspace` 每次渲染 `navigation.configure(pages)`（`source-workspace.tsx:111`），删 `configure` 就要同时删这条下发路径，否则 `pages` 仍被写进 `config.current`。
2. **会不会让别处暂时坏掉**
   - 会。删 `initialize` 后，命令族默认页签（`DEFAULT_COMMAND_TABS`，`default-tabs.ts:9-14`）不再由源侧创建；若改由 §6.2 用新 id（`home:<c>`/`ai:<c>`/`knowledge:<c>`）补建，而 `CommandWorkspace` 的 `content` 仍按 `item.id === 'overview' | 'query' | 'ai' | 'knowledge'` 分支（`source-workspace.tsx:191-217`），**新 id 匹配不上任何分支 → 页签是空白的**。
   - 结论：阶段 1 的 V-4/M-6（命令族有 `ai/knowledge`）与阶段 4「命令工作区迁移」互相依赖，阶段 1 无法单独转绿（见第 6 节 C-5）。
3. **是否必须停下来拍板**：是。拍：**阶段 1 是否把命令族的渲染迁移一起做**（即合并阶段 4 的前半），或者明确 V-4 在阶段 4 之前只能红。
4. **验收能不能跑出红绿**
   - V-2（命令首开不重置）可以：按 `scripts/unified-workspace-ui-acceptance.mjs` 的 esbuild+Playwright 夹具模式能构造。
   - V-17（外壳六项）**不能照字面判定**：`toolbar` 在全仓没有任何生产者（见第 3 节），断言「toolbar 有来源」只能断言空。
   - V-16（`restore` 唯一整表替换）中「保存回执不得 restore」这一半与 §13.4 相反（第 6 节 C-1），测试要选边。

### 阶段 2　连接宿主化

规范目标：连接宿主层/页签面板层拆分、`RetainedWorkspaces` scope 改页签 id、去非空断言、孤儿自愈（§13.2 阶段 2）。

1. **会撞到哪套机制**
   - `RetainedWorkspaces` 的淘汰按 `pane.connectionId` 判断 `knownIds`（`retained-workspace.tsx:35`），`knownIds` 目前传的是连接 id（`workbench-shell.tsx:457`）。
   - `contexts` 是按连接 id 建/取/删的 Map（`workbench-shell.tsx:300`、`:309`、`:311`、`:335`、`:458`），而且**在渲染期间写入**（`:335`）。改成页签 id 后，页签一多，key 的生命周期与连接宿主脱钩。
   - 目录控制器是 React hook：`useSqlCatalogController` 用 `useState/useRef`（`sql/catalog-controller.ts:7-12`），目前在 `SqlConnectionContent` 里创建（`workbench-shell.tsx:513-516`）。它不是普通对象，**不能放进 `workspaceHostFor` 那种 `Map`**。规范 §1.3 说「沿用 `workspaceHostFor` + 独立宿主表，不新建组件」（O-7），这一条落不了地。
   - 还有一层：`useWorkspaceCatalogs` 在 Shell 级持有 `SchemaCache`（`:175`），这部分可以保活；但控制器、菜单、结构表单、知识库弹窗都挂在连接组件里。
2. **会不会让别处暂时坏掉**
   - 会。页签面板预算上限是 20 个面板（`retained-workspace.tsx:40`）。以前一个连接一个面板，现在一个页签一个面板；6 类 × 多连接很容易超过 20。超出的隐藏面板被淘汰，页签内组件态（滚动、选中、编辑器光标）丢失。规范 §1.2 明确「页签记录不存滚动位置/组件引用」，所以这些状态没有第二处可恢复。§7.2 的 U-1 只覆盖页签数量配额，**没有把「20 面板」纳入待实测**。
   - `tab-results-ui-acceptance.mjs:49` 直接按连接 id 使用 `RetainedWorkspaces`（`scope`/`knownIds`/`connectionId` 三个 prop 同值），语义一变该脚本即失效（`package.json:159`）。
3. **是否必须停下来拍板**：是。拍：**是否允许新增一个按连接挂载的 Provider/隐藏宿主组件**来承载 hook 级控制器（与 O-7 字面冲突），以及 **20 面板上限是否随页签化调整**。
4. **验收能不能跑出红绿**
   - V-3（切到未连接/已删除连接不抛错）可做，但需新建 WorkbenchShell 级夹具；现有脚本里没有直接覆盖 `WorkbenchShell` 的。
   - §13.2 阶段 2 的「SQL 页面结构截图一致」没有对应 baseline 脚本；`test/sql-pane-layout.test.mjs` 是分栏比例的纯函数测试（`clampSplitRatio` 等），既不覆盖页签结构，也不是截图基线。

### 阶段 3　对象 / queries / ai

1. **会撞到哪套机制**
   - 对象页签的脏态与关闭确认走 `useNavigationGuard(..., confirmLeave, connection.id)`（`object-workspace.tsx:117`），而 `requestCloseTab` 又对 object 调一次 `allowNavigation(..., 'close-page')`（`workbench-shell.tsx:197-200`）。同一件事现在有「页签级」和「编辑器级」两条确认来源，规范 §3.6 只统一了删连接，关闭页签这条没有逐条说明谁删。
   - `object` 的视图写的是 `sub`（`workspace-bindings.tsx:455` 的 `onSub`、`:36` 的类型），规范 §2 要求改成 `state.view`；`Patch` 白名单只有 `state`，形态可行。
2. **会不会让别处暂时坏掉**：会。
   - `beforeunload` 的注册在 `useNavigationGuard` 内部（`navigation-guard.ts:19-25`），调用点之一是对象工作区（`object-workspace.tsx:117`）。删掉对象 guard 就**同时删掉了对象页签的 beforeunload 提醒**。规范 §5.3 写「保留 `beforeunload`（`navigation-guard.ts:19-25`）」，但那几行是 hook 本体，不是调用点；调用点删了，保护就没了。需要在新 Shell 上补一个基于 `tab.dirty` 的 beforeunload。
   - `NavigationConfig.onClose` 现在还承担对象工作区内存清理：`forgetWorkspaceMemory(objectWorkspaceMemoryKey(schema,name))`（`workspace-bindings.tsx:97-101`）。D-7 删 `onClose`，没有写承接者 → 对象页签关闭后缓存不释放，重开可能读到上一次的内存态。
3. **是否必须停下来拍板**：拍「对象旧 guard 与 Shell 新确认谁留谁删」，以及「对象内存清理挂到哪」。
4. **验收能不能跑出红绿**：V-11 的「dirty 按正文重算」可拆成纯逻辑测试；V-19（删连接只一套确认）需要父组件（`DatabaseWorkspace`）+ 子组件联合夹具，成本高但不是不可能。

### 阶段 4　命令（Kafka / Redis）

1. **会撞到哪套机制**
   - 命令族页签 id 是写死的 `'overview'/'query'/'ai'/'knowledge'`，`fallback` 也是 `'overview'`（`source-workspace.tsx:163`、`:189-192`），关闭逻辑用 `removed.at(-1)` 再退回 `fallback`（`workspace-navigation.ts:23-34`）。两条连接同时打开就会串页，这是规范 M-3 指出的现状。
   - 草稿保活在 `pane.memory`（`retained-workspace.tsx:12-15`，`useWorkspaceMemory('command:'+executionContextKey)`，`source-workspace.tsx:164`）。规范 §10.1 要求挂到连接宿主层、键 `(connectionId, kind, contextKey)`；现状键里没有连接 id，且生命周期跟面板走。
2. **会不会让别处暂时坏掉**：会。阶段 1 一旦只保留「唯一一条页签条」，而命令/Nacos 还使用旧 id（本阶段/阶段 5 才改），会同时出现两条连接的 `'overview'`，页签条按 id 去重/命中 active 都会错。规范没有写阶段 1 是否允许暂时把未迁移的 kind 排除在统一条之外。
3. **是否必须停下来拍板**：拍「阶段 1 的统一条是否只收已迁移 kind」。
4. **验收能不能跑出红绿**：V-2 可跑；V-12（关页签草稿还在、淘汰不丢脏草稿）需要先确定新缓存键，现有 `useWorkspaceMemory` 语义不同，不能直接复用测试。

### 阶段 5　Nacos

1. **会撞到哪套机制**
   - Nacos 页签 id 是 `JSON.stringify([namespaceId, group, dataId])`（`nacos/workspace.tsx:344`、`:350`），不含连接。
   - 打开配置、切视图都是直接 `setTabs` 改写集合（`:345-350`），不是 `open/patch`。
   - 脏态是连接级 `Record<string,boolean>`（`:339-341`），关闭确认走 `beforeClose/onClose`（`:353-355`）。
2. **会不会让别处暂时坏掉**：会。如果只改 id 不改 `openConfig`，同一个「打开配置」会同时存在 `open()`（按 `idOf`）和 `setTabs` 直接 push 两条写入口，正好违反「唯一增删改入口」。规范 §14 D-7 删了 `beforeClose/onClose`，但没有点名 `openConfig/showConfigView`。
3. **是否必须停下来拍板**：拍「Nacos 的打开与切视图如何并进 `open/patch`」，尤其 `view` 变化是否走 `patch({state})`。
4. **验收能不能跑出红绿**：**「重启恢复身份」现在根本无从验证**——Nacos 页签从来没落过盘（规范 §4.2 也承认非 SQL 不迁移）。这条验收要连带新写持久化与迁移测试，工作量未列在阶段 5 里。

### 阶段 6　知识库

1. **会撞到哪套机制**：命令族的知识库是工作区内的一个内嵌页签（`source-workspace.tsx:183`、`:208`），SQL 侧目前是弹层 + 条目列表（`workspace-bindings.tsx:393-404`）。拆成独立 `knowledge` kind 后，SQL 侧没有现成渲染器。
2. **会不会让别处暂时坏掉**：不会立刻坏，但等于新增一个页面。
3. **是否必须停下来拍板**：U-8（SQL 是否默认创建知识库页签）不拍也能做——§6.2 已定「不默认」，不阻塞。
4. **验收能不能跑出红绿**：可跑，但无现成夹具；「SQL 侧按需入口」要新写入口，验收里没有对应断言编号。

### 阶段 7　收口

按 §14 执行。判据问题见第 5 节；其中 4 条按字面跑不出真信号，7 类该删的没进清单。

---

## 2. 专项 A：`restore` 与「唯一增删改入口」在实际调用点会不会打起来

**会，三处。**

### A-1 规范自己给出了相反指令（硬冲突）

- §13.4 表格：「保存回执直接 `setTabs` → 改为 `restore`」。
- §1.7 禁止项：「数据源、组件挂载、`useEffect`、**保存回执不得调用 `restore`**；远端快照或保存回执也不得直接 `setTabs`」。
- §4.1 约束 8：「保存回执不得直接 `setTabs`」。

代码现状：`database-workspace.tsx:145-153` 的 `saveWorkbenchTabs` 在回执里 `setWorkbenchTabs(reply.tabs)`，Shell 再用 `tabSeeded` 一次性 seed（`workbench-shell.tsx:86`、`:93-103`）。规范同时禁止两条路，等于让保存回执没有合法落点。**实施者必须选边，这是规范内部矛盾，不是实现细节。**

### A-2 自己写出去的回执会触发自己的 `restore`（未定义的自回显过滤）

- §4.4 要求快照 `tabsRevision` 变化就 `restore`；§4.1 约束 5 要求结构变更立即保存；D-10 又要求删掉现状唯一的 1500ms 静默窗口（`database-workspace.tsx:197`，依赖 `lastTabSaveAt` `:105`）。
- 现状用「我刚存过 → 1500ms 内不回灌」来避免自我覆盖；D-10 删掉它后，规范没有给替代：没有「本地最近一次写入的 revision」标记，也没有「回执更新本地 revision」的具体落点。保存 → 回执带新 revision → 快照轮询 → revision 变化 → `restore` 覆盖刚编辑的正文，形成抖动或丢编辑。
- 这是**必须拍板**的：自己写入的 revision 用什么识别并忽略。

### A-3 触发者与持有者分层相反，且父组件在关键时刻不渲染子组件

- 规范 §1.1 把 `TabManager` 钉在 `WorkbenchShell` 内唯一实例。
- 但 `restore` 的合法触发者（冷启动、多窗口 revision 变化、孤儿自愈）和 `deleteConnectionPlan` 的构建者都在父组件 `DatabaseWorkspace`：
  - 冷启动/多窗口采纳在 `applySnapshot`（`database-workspace.tsx:166-203`）；
  - 删连接确认与执行在 `remove()`（`:378-407`），确认框也渲染在父组件（`:616-626`）；
  - 孤儿自愈依赖父组件的连接集合与连续空快照保护（`:124`、`:170-184`，规范 §3.9 第 7 条自己也引用这两处）。
- 规范没有给父组件调用 `TabManager.restore` / 读取 `tabsOfConnection` 的接口（命令式句柄、context 或上提），只写了「只有三个调用者可用」。
- 更硬的一点：**没有连接时 Shell 根本不渲染**——`{connections.length ? <WorkbenchShell …/> : <EmptyState …/>}`（`:572`）。删掉最后一个连接后：
  - `TabManager` 随之卸载，规范要求保留为 `missing` 的 SQL 页签在运行时消失，「可复制 / 另存 / 改目标」无从操作；
  - `deleteConnectionPlan` 的 UI 也在 Shell 里的话，会在需要它之前就卸载；按现状它在父组件，又拿不到 TabManager。

**结论：这一项不是「实现时注意」，而是规范需要补的接口设计。**

### A-4 其他会在调用点打起来的细节

| 冲突 | 规范 | 代码 |
| --- | --- | --- |
| `close` 不看 `closable/closePolicy`；home 不可关只在正文用一句话约束 | §1.6 `close(id)` 只写「移除一条」；§6.2「关闭入口对它不生效」 | `workspace-navigation.ts:23-34` 现在有 `fallback` 兜底，删除后没有任何拦截点 |
| 批量删除时 active 回退规则未定义 | §3.6 第 3 步「按 §1.6 规则回退」——§1.6 是单条关闭的左邻/右邻 | `database-workspace.tsx:379-406` 支持一次删多个连接 |
| `open/ensure` 的入参类型没有定义 | §1.6 只写 `open(input)` | 各源现在直接传完整对象（`workspace-bindings.tsx:244/255/275/313`、`nacos/workspace.tsx:342`） |
| SQL 需要每次新 uuid，但 §13.5/M-3 要求 `idOf` 是纯函数 | §1.5、§13.5、M-3 | `workspace-bindings.tsx:255`、`workbench-shell.tsx:223` 都用 `sql:${crypto.randomUUID()}` |
| `patch` 白名单漏了运行时字段 | §1.6 白名单 | `contentEpoch`（`workspace-bindings.tsx:37`、`:287`、`:299-301`；`sql-workspace-tab.tsx:264-271`）；`savedExperience`（同一文件 `:37`；`sql-workspace-tab.tsx:105`、`:788`） |

`contentEpoch` 不是装饰：合并/改绑后靠它递增才刷新编辑器正文（`sql-workspace-tab.tsx:264-271`）。`patch` 白名单不收它，就只能保留 `setTabs` 旁路，等于「唯一入口」破功；直接丢掉，则合并后正文不刷新。`savedExperience` 影响首次挂载的初始脏态（`:105`）。

`setTabs` 的实际写点（都要改 `patch`）：`workspace-bindings.tsx:242`、`:255`、`:287`、`:299`、`:455`（object `sub`）、`:456`（SQL 多个回调）、`:457` 附近；`nacos/workspace.tsx:345`、`:350`；`source-workspace.tsx:136` 的 `onActivate`。

---

## 3. 专项 B：被删的全局下发通道，六个承接项能不能覆盖现有全部用法

规范 §1.8 声称六项分别接管 toolbar / taskActions / notice / extra / status / side。按代码逐项核：

| 片段 | 规范说法 | 代码里的真实生产者 | 能否由 `chrome(tab, ctx)` 覆盖 | 结论 |
| --- | --- | --- | --- | --- |
| `toolbar` | 「现状来源 `SourcePages.toolbar` → 全局 `config`」 | **没有生产者**。全仓没有任何 `pages.toolbar = …`，`source-workspace.tsx:134` 的 `{pages.toolbar && …}` 永远不执行 | 能，但空前 | **规范事实错误**：这不是「要从 config 迁走」，而是死字段；V-17 对 toolbar 的断言只能为空 |
| `taskActions` | 纯函数产物 | SQL 4 项（`workspace-bindings.tsx:426-431`）、命令 3 项（`source-workspace.tsx:192`）、Nacos 3 项（`nacos/workspace.tsx:352`） | 部分。SQL 的「表/视图」调 `showHomeFolder`（`:428-429`），改的是**连接级 home 目录状态**，不是页签状态 | 不是纯函数；`ctx` 必须携带连接级可变状态与回调，规范未定义 `ctx` 形状 |
| `notice` | `SourcePages.notice` | 仅 SQL：`hint` 与 `AiActivityBanner`（`:432-435`），来自连接 hook 的 `useState` 与 `queryBus` | 能，但依赖连接组件的状态 | 同上，状态所有权未定 |
| `extra` | 菜单/浮层/对话框 | SQL 右键菜单、结构表单、知识库相似/合并/归档弹窗（`:474-492`）；Nacos `confirmation`（`nacos/workspace.tsx:354`）；Kafka `extra:confirmation`（`data-sources/kafka.tsx:107` → `CommandWorkspaceProps.extra`） | 能，但全是组件态 | 规范约束 1「外壳片段全部从 registry 解析」与这些状态型产物冲突；必须明确它们挂在哪个组件上 |
| `status` | 只读活跃页签结果摘要 | SQL（`:466-473`）、Redis（`redis/workspace.tsx:81` 的 `status: redisStatus(connection)`） | 能 | 唯一真正符合「按活跃页签纯函数」的一项 |
| `side` | `side(containerWidth)` | 仅 SQL（`:436-438`），依赖连接目录缓存与 activeTab | 能，但依赖连接宿主 | 可行，前提是连接宿主已拆出来（阶段 2） |

**额外发现（漏删）**：§1.8 约束 3 与 §14 D-7 的删除清单里，**只删了 `initialItems/initialActive/fallback/beforeClose/onClose/keepMounted/hideTabs/hideStatus/stripFilter/requestClose` 这十个**，没有删 `toolbar/notice/extra/status/side` 这五个「被 chrome 取代」的字段。`SourcePages` 类型里它们还在（`source-workspace.tsx:49-55`），`WorkspaceFrame` 也还在渲染（`:134`、`:143`、`:147-156`、`:157`）。按字面执行会留下第二套外壳通道，正好违反「同一件事两套实现视为缺陷」。这是删除清单的**核心漏项**，比第 5 节列的其它漏删更严重。

另外两个死字段：`hideTabs`、`hideStatus` 全仓无生产者（只有类型定义与渲染判断），删掉不丢功能。

---

## 4. 专项 C：连接一套、页签一套的两层拆分，在现有调用链上能不能落地

**能落地，但不是 §1.3 说的那两句话，且与 O-7 冲突。**

1. **现有的「连接宿主」只有一半**
   - 可复用的：`scopedHosts` 是按 `connectionId` 的普通 `Map`，带 generation 失效（`workbench-shell.tsx:301-308`），`SchemaCache` 在 Shell 级共享（`:175`）。
   - 不能复用的：目录控制器 `useSqlCatalogController` 是 hook（`sql/catalog-controller.ts:7-12`），它的注释本身就写着「导航状态属于这个保活的连接面板」；现在靠 `SqlConnectionContent` 每连接挂载一次来持有（`workbench-shell.tsx:513-516`）。改成按页签拆面板后，这个组件不再按连接常驻，hook 无处安放。**必须有按连接的 Provider 或隐藏宿主组件**，这与 O-7「不新建组件」矛盾。
   - 同理，菜单/结构表单/知识库弹窗的状态都在 `useSqlWorkspaceBindings` 这个连接级 hook 里（`workspace-bindings.tsx:102-110`），要与单页签渲染共存，必须把这个约 500 行的 hook 拆成「连接级状态 + 页签级视图」。规范没有把这次拆分列为动作项，阶段 2 的工作量被严重低估。
2. **`contexts` 现在的用法不能平移**
   - 按连接 id 在渲染期写入（`:335`）、按连接 id 在渲染期删除（`:309`）、在 `render(key)` 里非空断言取出（`:458`）。规范只要求删非空断言，但这个 Map 的键要从「连接」改成「页签」，同时还要保留一份按连接的宿主 Map；两套键不能混在一张表里（规范自己 §1.3 也禁止）。
3. **保活层次叠加的问题**
   - 现在是两层：源侧 `keepMounted:true|'visited'` 控制 `WorkspaceFrame` 里哪些页签挂载（`source-workspace.tsx:140`），`RetainedWorkspaces` 控制连接面板（`retained-workspace.tsx:39-44`）。
   - 页签化后只剩「每页签一个面板」，20 面板上限（`:40`）会明显不够；被淘汰的面板丢失滚动/选中/未提交组件态，而页签记录按规范不存这些。规范把 32MB/20 当既定值沿用，只在 U-1 里待定「页签数量配额」，遗漏了面板数量这一维。
4. **会被打破的既有夹具**
   - `scripts/unified-workspace-ui-acceptance.mjs:57` 不传 `navigation`，走 `LocalSourceWorkspace` 的本地导航（会用到 `useNavigationConfiguration`）。
   - `scripts/nacos-ui-acceptance.mjs:15` 自己调用 `useWorkspaceNavigation()` 并手搭 `SourceWorkspace`。
   - `scripts/tab-results-ui-acceptance.mjs:49` 按连接 id 直接用 `RetainedWorkspaces` 的三个 prop。
   - 三者都是 `package.json` 注册的验收门（`:154`、`:170`、`:159`），D-3/D-7 删符号或 §1.3 改语义都会让它们先红，规范 §14 没有列这三个脚本。

---

## 5. 第 14 章删除清单：可执行性、漏删、误删

### 5.1 判据可执行性（逐项）

| 项 | 判据 | 能否执行 | 说明 |
| --- | --- | --- | --- |
| D-1 | `ownedTabs`/`stripFilter`/`sqlStrip` = 0 | 能 | 三者只在这里出现（`source-workspace.tsx:128-132`、`workbench-shell.tsx:313`），真信号 |
| D-2 | 保存路径无 `kind !== 'sql'` | 能 | 精确位置 `workbench-shell.tsx:108` |
| D-3 | 全仓 `initialize(`、`configure(` = 0 | **不能** | `reconfigure(` 会被 `configure(` 命中（`editor.tsx:158`、`nacos/config-editor.tsx:49`、`editor-host.ts:43`）；`initialize` 另有 worker/adapter/theme 用法（`source-runtime.mjs:166`、`kafka-worker.mjs:24`、`workbench-theme.ts:18`）。应改为 `useNavigationConfiguration|navigation\.initialize\(|navigation\.configure\(` 并限定 `src/client` |
| D-4 | 运行时与写盘 `queryTabs` = 0 | 能，但判据不足以覆盖真实调用点 | 详见 5.2 |
| D-5 | `WORKBENCH_TAB_MAX`、`slice(0, 24)` = 0 | 前半能，后半**空转** | 代码本来就是 `value.slice(0, WORKBENCH_TAB_MAX)`（`shared/workbench-tabs.ts:82`），仓库里不存在 `slice(0, 24)` 字面量；判据今天就已经「满足」，不能证明删除生效 |
| D-6 | 删除的断言不再引用已删符号 | **范围写错** | 只写了 `test/workspace-*.test.mjs`、`test/workbench-tabs.test.mjs`；真实受影响文件见 5.2 第 4 条 |
| D-7 | 符号全仓 = 0 | **不能** | `keepMounted` 还会命中宿主侧栏注册 `index.tsx:90`（这是宿主的保活注册，不是数据源字段），以及 `test/query-path-cleanup.test.mjs:33/44`。需限定 `SourcePages`/`pages.keepMounted` |
| D-8 | `'delete-connection'` = 0 | 能 | 只有 `navigation-guard.ts:3`、`:10` 与 `database-workspace.tsx:384`；但删完要改默认参数，`test/workspace-navigation-isolation.test.mjs:10-15` 依赖该默认值 |
| D-9 | 写盘 `"queryTabs"` = 0 | 能 | 与 D-4 重复指向 `conversation-workbench-store.ts:171-180`；不致命，但破坏「一项一判据」 |
| D-10 | `1500` 从保存/采纳路径移除 | 能 | `database-workspace.tsx:197`，精确 |

### 5.2 漏删（按代码逐处核）

1. **`sanitizeConnectionWorkbench` 的 `queryTabs` 分支没进清单**：`shared/workbench.ts:595-604`、`:614` 在每次读写时都会规范化并写回 `queryTabs`。这不是迁移代码，D-4 的位置只列了 store，删了 store 投影后这段还会把字段写回。
2. **客户端运行时读 `connection.workbench?.queryTabs` 没进清单**：`sql/workspace-bindings.tsx:85`（构造 `initialItems`）、`:103`（`sqlSeq` 初值）。删字段后这里是编译错误，不是静默问题，但仍属于「第二套读取路径」没有列。
3. **宿主 API 契约没进清单**：`ConnectionWorkbench.queryTabs/activeTabId` 字段本身（`shared/workbench.ts:61-62`）被宿主 `saveWorkbench` 接收（`connection-service.ts:404-416`，bridge 声明在 `workbench.ts:341`）；`publicConnection` 用 spread 原样带出（`saved-connections.ts:349-350`），另有一处旧字段探测 `workbench.queryTabs?.length`（同上 `:394-395`）。D-4 的标题写了字段，但「位置」与「测试改动」都没覆盖宿主侧这两处。
4. **测试面漏了一大片**：`test/database-lifecycle.test.mjs:122-133`、`test/database-saved-connections.test.mjs:19/64-68`、`test/database-workbench.test.mjs:39-44`、`test/architecture-consistency.test.mjs:179/188`、`test/refresh-coordinator.test.mjs:7/14`、`test/root-repair.test.mjs:82/89`、`test/manual-sql.test.mjs:88`、`test/query-path-cleanup.test.mjs:15/33/44`（`:15` 钉住源侧 `setTabs(old => [...old, { id, kind: 'sql', … }])` 的写法，`:33` 钉住 `keepMounted: true`，`:44` 钉住宿主侧栏注册）、`test/conversation-workbench-store.test.mjs`（v1/v2 输入）、`test/workspace-navigation-isolation.test.mjs`（D-8 的默认 reason）。D-6 的文件范围覆盖不到这些；其中 `:15` 在「源侧 setTabs 改为 patch」的那一刻就会红。
5. **`SourcePages.toolbar/notice/extra/status/side` 五个字段没进删除清单**（见第 3 节），这是最实质的漏删：不删就会保留第二套外壳通道。
6. **对象工作区内存清理没有承接者**：`workspace-bindings.tsx:97-101` 的 `forgetWorkspaceMemory(objectWorkspaceMemoryKey(...))` 挂在被删的 `onClose` 上。
7. **三个 UI 验收脚本依赖被删符号**（见 4.4），且都在 `package.json` 注册。

### 5.3 误删 / 功能风险

| 项 | 规范处理 | 风险 | 代码依据 |
| --- | --- | --- | --- |
| 对象/Nacos 的 `useNavigationGuard` | 删 guard 能力，改走 `tab.dirty` | **连 `beforeunload` 一起删**；§5.3 声称保留，但保留的是 hook 本体不是调用点。删后浏览器关闭不再提醒未保存网格/配置草稿 | `object-workspace.tsx:117`、`nacos/workspace.tsx:353-355`、`navigation-guard.ts:19-25` |
| 命令 `keepMounted:'visited'` | 说由页签面板策略承担 | 语义不等价：现在是「访问过就常驻」，面板层是「打开就常驻 + 超预算淘汰」。在 20 面板上限下会退化为「切走再切回可能重挂载」 | `source-workspace.tsx:190`；`retained-workspace.tsx:39-44` |
| `NavigationConfig.onClose` | 删 | 对象内存释放失效（见 5.2 第 6 条） | `workspace-bindings.tsx:97-101` |
| `fallback` / `beforeClose` / `hideStatus` / `stripFilter` | 删 | 风险低：分别由 close 回退、`closePolicy`、`chrome.status`、单条页签条承担 | `workspace-navigation.ts:23-34`、`nacos/workspace.tsx:353`、`source-workspace.tsx:147`、`:132` |

**没有发现「把唯一功能删掉」的项**：执行、目录、知识库存储、AI 文档都不在删除清单范围内。问题集中在「删了旧通道但新通道还没有真实落点」。

---

## 6. 规范内部矛盾（与能否开工直接相关）

| # | 矛盾 | 位置 | 后果 |
| --- | --- | --- | --- |
| C-1 | 保存回执「改为 restore」 vs 「回执不得 restore 也不得 setTabs」 | §13.4 vs §1.7 禁止项、§4.1 约束 8 | 回执无合法落点，实施者必须选边 |
| C-2 | v4 读入「调用 `migrateTabsToV4`」 vs 「直接走 `sanitizeTabs`」 | §4.2 末段 vs §14.3 第 2 行 | 迁移测试无唯一基线 |
| C-3 | 「小步可回滚」 vs 阶段 0 写 v4 | §13.2 标题 vs §4.2/§4.5 | 回滚构建读 v4 即降级为空布局（`conversation-workbench-store.ts:107`、`:151-156`） |
| C-4 | 「不新建组件」 vs 目录控制器是 hook | §1.3/O-7 vs `sql/catalog-controller.ts:7-12` | 连接宿主层不放组件就装不下控制器 |
| C-5 | 阶段 1 删 initialize + 阶段 1 要 V-4 命令默认页签 vs 命令渲染迁在阶段 4 | §13.2 阶段 1/4、§6.2、V-4 | 阶段 1 完成判据无法达成 |
| C-6 | 「结构包含 binding」 vs 保存成功同一次 patch 写 binding | §4.4 结构定义 vs §8.3、§2 第 7 条 | 一次正文保存会被记为结构变更，触发立即保存与结构冲突分支 |
| C-7 | 「删连接一次原子写盘」 vs 连接与页签分属两个文件 | §3.6、§3.9 首选修复、§4.1 约束 7 vs `saved-connections.ts:62`、`conversation-workbench-store.ts:53-55` | 跨文件无事务；「从根上消除窗口」不成立，只能靠 §3.9 自愈兜底 |
| C-8 | 「保存可保存项并删除」 vs 只有 SQL 注册保存句柄 | §3.6 第 2 步 vs `sql-workspace-tab.tsx:261`、`workbench-shell.tsx:342` | 被删的非 SQL 脏项没有句柄，第三键实际永不出现 |
| C-9 | 「挂载期不得调用 ensure」 vs 「恢复后（挂载期）检查一次」 | §6.2 禁止第 3 条 vs §3.5、§6.2 触发点 2 | 实施者按字面会拒绝唯一可行的调用点 |
| C-10 | `idOf` 纯函数 vs SQL 每次要新 uuid | §1.5、§13.5、M-3 vs `workspace-bindings.tsx:255`、`workbench-shell.tsx:223` | `open(input)` 的 sql 分支无法既纯又每次新开 |

---

## 7. 必须停下来等人拍板的清单

1. **阶段 0 是否连带改客户端恢复路径**（否则不能写 v4，或明确接受「回滚即空布局」）。
2. **是否允许新增按连接的 Provider/隐藏宿主组件**（承载目录控制器等 hook 状态），即 O-7 是否放宽。
3. **`tabsRevision` 的载体**：新内存计数器、复用 `#revision`（`connection-service.ts:189`、`:671`）、还是落盘；以及**自己写入的回执如何识别并忽略**（D-10 删了 1500ms 静默后没有替代）。
4. **删连接计划与 `restore` 的跨组件接口**：TabManager 在子组件，触发在父组件；是否把 TabManager 上提到 `DatabaseWorkspace`（与 §1.1 冲突），还是给 Shell 暴露命令式句柄；同时处理「无连接时 Shell 不渲染」下 SQL `missing` 页签与删除计划的可见性。
5. **阶段 1 的唯一页签条是否只收已迁移 kind**，以及命令族默认页签的迁移是否并入阶段 1。
6. **`contentEpoch` / `savedExperience` 是进 `UnifiedTab`（并进 `patch` 白名单）还是明确丢弃并接受行为变化**（丢弃前者会让合并/改绑后正文不刷新）。
7. **20 面板保活上限是否随页签化调整**（规范只把「页签数量配额」放进 U-1）。
8. **对象/Nacos 的 `beforeunload` 由谁补**：Shell 统一基于 `tab.dirty`，还是接受删掉提醒。

---

## 8. 判不了的部分（明说）

1. **多窗口是否同一 host 进程**：决定 `tabsRevision` 能否用内存计数器。仓库内看不到窗口生命周期（规范 U-4/U-11 也承认），判不了。
2. **`#revision` 跨宿主重启的语义**：现在是进程内自增（`connection-service.ts:189-190`），不清零策略与客户端 `revisionRef` 的比较关系（`database-workspace.tsx:168`）在重启场景下是否安全，缺少运行时证据，判不了。
3. **20 面板在真实页签规模下的内存表现**：缺实测（规范 U-1 同因），判不了「页签化后 32MB 是否必然频繁淘汰」。
4. **§13.3 的 14 条「运行时回归」如何逐条落成脚本**：现有 Playwright 夹具可复用（`scripts/unified-workspace-ui-acceptance.mjs`、`workspace-race-ui-acceptance.mjs`），但 V-4/V-10/V-11/V-19/V-20 需要的父组件级或双窗口夹具目前不存在；能否在合理成本内建起来，判不了。
5. **宿主侧栏关闭/整页卸载是否触发保存**（U-4）：决定「last-connection 删除后 SQL 页签是否还能保存住」，仓库内追不到调用方，判不了。
6. **Nacos/命令在旧数据里是否真的从未落盘**：规范盘点声称如此，但 `sanitizeConnectionWorkbench` 的 `queryTabs` 通道只在 SQL 时代存在，无法从代码证明历史文件里没有 Nacos 页签；判不了，按规范口径处理。
