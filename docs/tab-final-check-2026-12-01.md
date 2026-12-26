# 收口验证：规范现在能不能开工

> 日期：2026-12-01
> 性质：**只读**收口验证。未改代码、未改规范。
> 对象：`docs/tab-unified-spec-2026-12-01.md`（下称「规范」），对照 `docs/tab-adversary-feasibility-2026-12-01.md`（下称「落地」）逐条复核。
> 代码基线：当前工作树（分支 `cleanup/d0-redundancy`，HEAD `6489dd2`，含未提交改动）。
> 方法：只看真实读写路径与真实 grep 结果，不采信规范自述的「闭环」自检。

---

## 0. 结论

**判定：小修后可开工。**

方向已经立住：文件名隔离、null 宿主组件、ref 句柄、`restore` 唯一整表替换，这四件在真实代码里都能落地。拦住开工的不是架构，是**两处会直接崩的实现空白**和**四条跑不出真信号的删除判据**。逐条如下，先给结论再给依据。

| 重点 | 结论 | 一句话 |
| --- | --- | --- |
| 1 新文件 + 老文件冻结 | **基本成立，有未覆盖的第二落盘点** | layout 文件确实只有一个写者；但 `database-workspace.json` 也存 `queryTabs`，没被冻结；新读路径还会回写老文件。 |
| 2 只挂逻辑的宿主组件 | **能跑起来** | `useSqlCatalogController` 是无副作用的纯 hook，返回 `null` 的组件合法；规范没写挂载位置与惰性机制，属实现细节缺口。 |
| 3 管家留最外层 + 句柄调用 | **接口成立，但「Shell 无条件渲染」按现码会崩** | 零连接时 `connection` 为 `undefined` 被直接解引用；且 `restore` 会触发保存，与「restore 不触发保存」冲突。 |
| 4 删除清单十七条 | **12 条可达，D-13/D-15 坏、D-3/D-7/D-12 范围有洞** | D-13 的 `activeTabId` 判据不可达且误伤；D-15 清单漏 5 个真实命中文件。 |

五处硬冲突：F-2 / F-4 / F-5 真解；F-1 / F-3 部分解（换了说法但没写清落点）。八项待拍板：6 项真定案，2 项被 F-1 / F-3 的空白拖住。内部矛盾 C-1~C-10 逐条只留一边成立，但**新引入了一条矛盾**（`restore` 是否保存）和**一条判据与 v4 磁盘格式的自相矛盾**（D-13）。

---

## 1. 重点一：新格式独立文件 + 老文件冻结，在真实读写路径上成不成立

**结论：layout 文件这一层成立；但「冻结一个文件就能回滚」不成立，因为页签还有第二个落盘点。**

### 1.1 成立的部分：layout 文件只有一个写者

- 布局文件路径是硬编码的：`join(root, 'workspace-workbench.json')`，全仓仅此一处写入（`src/host/conversation-workbench-store.ts:53-55`，另有一处只是注释 `src/shared/workbench-tabs.ts:10`）。
  [conversation-workbench-store.ts](file:///g:/ai/DSH/dsh-database/src/host/conversation-workbench-store.ts#L53-L55)
- `save()` 写死了 `version: 3` 并落到该路径（`conversation-workbench-store.ts:184-188`）。改成写 `workspace-workbench.v4.json` 后，新版不碰老文件，这一点可做到。
- 旧客户端只认 1/2/3，读到 4 会抛错并降级为空布局（`conversation-workbench-store.ts:107`、`:151-157`）。文件名隔离后旧的读不到 v4，F-1 的「旧版判坏清空」确实被绕开。

### 1.2 不成立的部分（三处，规范都没写）

1. **新读路径仍在回写老文件。** `resolveReadPath()` 在老文件不存在时，会把 `conversation-workbenches/` 下最新的会话文件复制到 `workspaceWorkPath`——也就是 `workspace-workbench.json` 本身（`conversation-workbench-store.ts:61-75`，写入在 `:69`）。规范 §4.1 只承诺「`save()` 只写 v4、旧文件冻结」，没有处理这段 bootstrap 写入。只要新代码沿用这套读路径语义，「老文件永不再写」就不是代码保证，而是口头保证。
   [resolveReadPath](file:///g:/ai/DSH/dsh-database/src/host/conversation-workbench-store.ts#L61-L75)
2. **页签还有第二个磁盘落点：`database-workspace.json`。** 连接存储把 `ConnectionWorkbench` 原样保留，且每个连接的 `workbench.queryTabs` 在满足 `legacy` 条件时会被写进连接文件（`src/host/saved-connections.ts:62`、`:394-404`；`publicConnection` 还会把它展开出去 `:349-350`）。规范说「磁盘、快照、运行时三处同一形状，`tabs` 是唯一页签集合」（§4.1 约束 2），但磁盘上实际有两份：布局文件顶层 `tabs`，以及连接文件的 `workbench.queryTabs`。冻结回滚点时只冻结了前者。
   [sanitizeStoredConnection](file:///g:/ai/DSH/dsh-database/src/host/saved-connections.ts#L394-L404)
3. **旧版本回滚时会改共享的连接文件。** 文件名隔离只隔离 layout 文件；`database-workspace.json` 是旧版和新版共写的。新版按 D-13 会从连接记录里剥掉 `queryTabs`，回滚后的旧版在 `workspace-bindings.tsx:85` 仍会读 `connection.workbench.queryTabs` 构造 `initialItems`——此处会读不到。主页签列表仍能从被冻结的 layout 文件来，所以不会「清空」，但**「两边一致」只在 layout 文件层面成立，不是全局一致**。

**判据**：`conversation-workbench-store.ts:53-55`（唯一 layout 写点）、`:69`（bootstrap 回写老文件）、`:107`（版本白名单）；`saved-connections.ts:62`（连接文件路径）、`:394-404`（`queryTabs` 二次落盘）、`:349-350`（展开读取）。

---

## 2. 重点二：只挂逻辑不画界面的宿主组件，能不能真跑起来

**结论：能跑起来，React 层没有阻塞。规范缺的是挂载位置与惰性机制的写法，不是可行性。**

- `useSqlCatalogController` 只由 `useState` / `useRef` 组成，**没有任何挂载副作用**（`src/client/sql/catalog-controller.ts:7-12`）。它被放进一个返回 `null` 的按连接组件里，完全符合 hooks 规则，不会因为「藏起来」而停摆。
  [catalog-controller.ts](file:///g:/ai/DSH/dsh-database/src/client/sql/catalog-controller.ts#L7-L12)
- 现状控制器是在 `SqlConnectionContent` 里创建并靠 effect 登记进 Shell 的 `controllers`（`workbench-shell.tsx:513-516`、`:182-184`）。改成「宿主组件建、登记、渲染器读宿主表」是纯搬运，不改变 hook 语义。
- 宿主组件放在 `RetainedWorkspaces` 之外，天然不占 20 面板预算，符合 §1.3。

**真正的缺口（要在规范里补，不是实现时随缘）**：

1. **挂在哪儿、什么时候挂没有写。** 「惰性创建、首次使用后保活到连接删除」需要 Shell 维护一个 `hostedIds` 集合，并在 `connections.map` 之外单独渲染 `ConnectionHost`；规范只给了形态，没给这个机制。
2. **依赖项没写。** 宿主组件需要 `connection` 和 `cache`（`useWorkspaceCatalogs` 在 Shell 级，`workbench-shell.tsx:175`）。不写明就会有人把 `cache` 也搬进宿主，和「Cache 在 Shell 级共享」冲突。
3. **消费侧要改。** 现在 `SqlConnectionContent` 用的是自己 hook 返回的 `sql`（`:514`、`:538`），不是 `controllers` 里的。搬到宿主后，渲染器必须改成读宿主表，否则等于开了两套控制器——正好撞 §14「同一件事两套实现」。

**判据**：`catalog-controller.ts:7-12`（无副作用）；`workbench-shell.tsx:175`、`:182-184`、`:513-516`、`:538`（现状创建/登记/消费）；`retained-workspace.tsx:29-45`（宿主如在内部会被 20 面板预算波及）。

---

## 3. 重点三：管家留最外层、父层经句柄调用，有没有死循环 / 空值风险

**结论：句柄调用时机可行，没有结构性死循环；但「Shell 无条件渲染」按现码会崩，且 `restore` 与保存的关系自相矛盾。**

### 3.1 调用时机：可行

`restore` / `tabsOfConnection` 的全部合法触发点都在父组件、且都在挂载之后执行：`load()` 在 `useEffect` 里（`database-workspace.tsx:272-294`），轮询在 `setInterval` 里（`:295-314`），`remove()` / `arrange()` 是异步回调（`:378-407`、`:481-524`）。这些都在提交之后，`ref` 已可用，不存在「父组件渲染期调用子组件句柄」的空值问题。

### 3.2 会让现码直接崩的空白：零连接时的 Shell

规范 §1.1/§1.7 写「Shell 无条件渲染，空态放在内部」，但 `WorkbenchShell` 的 `connection` 是必填 prop（`workbench-shell.tsx:52`），内部有大量直接解引用：`connection.id`（`:138`、`:184`、`:311`、`:334`）、`catalogChildren(connection)`（`:247`）、`connection.workbench`（`:138`、`:190`）等。父组件当前传的是 `connection={active || connections[0]}`（`database-workspace.tsx:572`），零连接时它是 `undefined`，无条件渲染会立刻 `Cannot read properties of undefined`。

规范没有写「`connection` 改成可选、零连接时跳过连接树/控制器/目录渲染」。这不是实现者能随手决定的细节，它决定拆组件的工作量。**这是 F-3 里「换了说法但没落地」的部分。**

### 3.3 死循环与自我触发

现状唯一的防抖是 `tabSeeded` 一次性种子（`workbench-shell.tsx:86`、`:93-103`）加父层的 1500ms 静默（`database-workspace.tsx:105`、`:146`、`:197`）。保存回执会 `setWorkbenchTabs(reply.tabs)` 再流回子组件的 `tabs` prop（`:149-151`）。规范 D-9/D-10 删掉这两处后，必须同时保证：

- 父层不再把 `reply.tabs` 灌回 `tabs` prop（D-9 已要求 `setWorkbenchTabs` 归零，成立）；
- 回执只更新本地 revision 基线（§4.4 已写）；
- `restore` 本身不触发保存（§1.7 已写）。

三条都写对了就不会死循环。**但规范内部有一处打架**：§1.7 说 `restore`「不触发保存」，§3.9 第 5 条又说孤儿自愈「结果通过 `restore` 写回运行时并立即保存」。现存的保存 effect 只要 `tabs` 变化就会排一次保存（`workbench-shell.tsx:104-115`），`restore` 改 `tabs` 必然命中它。到底由谁抑制、在哪抑制，规范没写死，实施者会二选一。

**判据**：`workbench-shell.tsx:52`（必填 connection）、`:138`/`:190`/`:247`/`:311`/`:334`（解引用）、`:86`/`:93-103`（一次性种子）、`:104-115`（任何 tabs 变化即保存）；`database-workspace.tsx:572`（条件渲染）、`:149-151`（回执回灌）、`:105`/`:146`/`:197`（静默窗口）；规范 §1.7 vs §3.9 第 5 条。

---

## 4. 重点四：删除清单十七条，逐条实跑「删前非 0 / 删后为 0」

**说明**：本项只读，不能真删。「删前」是实跑 grep 的真实计数；「删后为 0」是**判据可达性评估**——即检查删除清单点名的代码后，该模式在搜索范围内是否还残留非目标命中。搜索范围按 §14.1 第 7 条：`src/ test/ scripts/`，排除 `lib/ docs/ *.bak/ .trae/`。

| 项 | 删前实测 | 能否从非 0 到 0 | 风险 |
| --- | --- | --- | --- |
| D-1 `ownedTabs\|stripFilter\|sqlStrip`（src） | 7 行 / 3 文件（`source-workspace.tsx:46,128,132,140`；`workbench-shell.tsx:313,441`；`workspace-bindings.tsx:413`）；test/scripts 0 | **能** | 无；`sqlStrip` 是待替换的旧单条，删后由统一 `WorkspaceTabs` 接管 |
| D-2 `tab.kind !== 'sql' \|\| !tab.target` | 1 行（`workbench-shell.tsx:108`） | **能** | 无 |
| D-3 `useWorkspaceNavigation\|useNavigationConfiguration\|navigation.(configure\|initialize)(`（src/client） | 14 行 / 4 文件 | **不能按现状到 0** | 判据**过宽**：含 `useWorkspaceNavigation`，但正文 §6.1 只删 `useNavigationConfiguration/initialize/configure`；且**漏列** `workspace-sources.tsx:8,40`（`LocalSourceWorkspace` 仍在用） |
| D-4 `queryTabs`（store） | 2 行（`conversation-workbench-store.ts:19`、`:177`） | **能** | `:19` 是 `stripLegacyTabs`、`:177` 是保存投影，均在 D-4 点名的 `:18-21`/`:171-180` 内 |
| D-5 `WORKBENCH_TAB_MAX`（src） | 2 行（`shared/workbench-tabs.ts:27,82`） | **能** | 常量与唯一使用都在 scope 内；但 `test/workbench-tabs.test.mjs:10` 导入它，须由 D-15 同步（已列 workbench-tabs） |
| D-7 `keepMounted`（src/client/workspace/source） | 4 行（`source-workspace.tsx:40,140,190` + 类型） | 该 scope 内**能**，但**判据漏生产者** | `keepMounted` 还产出于 `nacos/workspace.tsx:351`、`sql/workspace-bindings.tsx:411`，不在该 scope，搜索会给「假 0」；`src/client/index.tsx:90` 宿主侧栏正确地留在范围外 |
| D-8 `'delete-connection'`（全仓） | 3 行（`navigation-guard.ts:3,10`；`database-workspace.tsx:384`）；test 0 | **能** | 须同时改 `navigation-guard.ts:10` 的默认参数，否则残留 |
| D-9 `setWorkbenchTabs`（database-workspace） | 3 行（`:102` 声明、`:150`、`:200`） | **能** | 要连同 `workbenchTabs` 状态一起删；删干净即 0 |
| D-10 `lastTabSaveAt`（src/client） / `1500`（该文件） | `lastTabSaveAt` 3 行（`:105,146,197`）；`1500` 1 行（`:197`） | **能** | 无 |
| D-11 `queryTabs`（shared/workbench.ts） | 4 行（`:61,595,604,614`） | **能** | 迁移函数在 `workbench-tabs.ts`，不在此文件，允许保留 |
| D-12 `workbench\?\.queryTabs\|workbench\.queryTabs`（src） | 5 行（`connection-service.ts:603`；`workspace-bindings.tsx:85,103`；`workbench-editors.ts:20`；`saved-connections.ts:395`） | 靠 D-13 一起删才**能** | D-12 位置清单只写了 `workspace-bindings` 与 `workbench-editors`，**漏** `connection-service:603`、`saved-connections:395`（虽属 D-13 域，但清单没交代） |
| D-13 `queryTabs\|activeTabId`（src/host、src/shared，排除 workbench-tabs） | 7+ 行 | **不能，且会误伤** | `activeTabId` 是**合法顶层字段**：`shared/workbench.ts:238`（Snapshot）、`:343`（`saveWorkbenchTabs` 入/出参）、`connection-service.ts:295,397,399,402`。判据要求它们为 0，等于删掉 v4 布局的 active 恢复能力，与 §4.1 的 `"activeTabId"` 磁盘字段直接矛盾 |
| D-14 `pages\.(toolbar\|notice\|extra\|status\|side)`（src） | 5 行（`source-workspace.tsx:134,137,143,155,157`） | **能** | 无；字段定义在 `:49-55`，一并删 |
| D-15 测试面清单 | 真实命中 9 文件：`architecture-consistency`、`database-saved-connections`、`database-lifecycle`、`database-workbench`、`manual-sql`、`query-path-cleanup`、`refresh-coordinator`、`root-repair`、`workbench-tabs` | **不能按现清单达「上述文件旧符号=0」** | 清单**漏 5 个真实命中文件**（`database-saved-connections`、`database-lifecycle`、`manual-sql`、`refresh-coordinator`、`root-repair`），反而列了 4 个不命中的（`execution-document`、`connection-isolation`、`package-runtime-closure`、`storage-fault-acceptance`）。漏的这 5 个在旧字段删掉后会直接红 |
| D-16 `forgetWorkspaceMemory`（workspace-bindings） | 2 行（`:96`、`:99`） | **能** | 须把内存释放挂到统一 `close`；`useForgetWorkspaceMemory` 本体可留 |
| D-17 nacos `useWorkspaceNavigation` / tab-results `RetainedWorkspaces…connectionId=` | nacos 2 行（`:10,15`）；tab-results 命中（`:49` 同一行内） | **能** | `unified-workspace-ui-acceptance.mjs` 无对应符号，只能靠「退出码 0」，判据偏弱 |

### 4.1 「删后为 0」里真正的硬伤（三条）

1. **D-13 判据与 v4 磁盘格式自相矛盾。** 规范 §4.1 的 v4 布局明文有 `"activeTabId": "sql:u1"`，而 D-13 要求 `activeTabId` 在 `src/shared`、`src/host` 里清零。二者不可能同时成立。必须把 D-13 收窄到 `ConnectionWorkbench` 的 `queryTabs/activeTabId`（即排除顶层 `tabs` 布局的 `activeTabId`）。
2. **D-15 清单不完整。** 漏列的 5 个测试文件都真实引用旧字段（如 `database-saved-connections.test.mjs:19,64-68`、`database-lifecycle.test.mjs:122-133`、`refresh-coordinator.test.mjs:7,14`、`root-repair.test.mjs:82,89`、`manual-sql.test.mjs:88`），删代码后必红，D-15 却声称「上述文件中旧符号引用为 0」。
3. **D-7 判据范围给假信号。** 只搜 `src/client/workspace/source` 会显示 0，但 `nacos/workspace.tsx:351` 与 `workspace-bindings.tsx:411` 仍是 `keepMounted` 的生产者。判据看起来通过，第二套实现还在。

---

## 5. 五处硬冲突 / 八项待拍板 / 内部矛盾：逐条状态

| 条目 | 状态 | 依据 |
| --- | --- | --- |
| F-1 v4 独立文件 | **部分解** | layout 隔离成立（§1.1）；漏「连接文件二次落盘」「bootstrap 回写老文件」两处（§1.2） |
| F-2 宿主组件 | **真解** | hook 无副作用，`null` 组件合法（§2） |
| F-3 ref 句柄 + Shell 无条件渲染 | **部分解** | 句柄可行；「无条件渲染」没写零连接守卫，现码会崩（§3.2） |
| F-4 回执 vs restore | **真解** | 只更新基线，口径统一（§4.4、D-9） |
| F-5 阶段 1 命令族 | **真解** | id + 渲染并入阶段 1，口径不再自相矛盾（§13.2） |
| D-1 阶段 0 连带改读路径 | 定案 | 但受 F-1 第 2/3 点拖累 |
| D-2 隐藏宿主组件 | 定案 | 与 F-2 一致 |
| D-3 revision 落盘 + 自回执 | 定案 | 载体写死为顶层 revision，成立 |
| D-4 ref 句柄接口 | 定案 | 但受 F-3 空白拖累 |
| D-5 阶段 1 只收已迁移 kind | 定案（否） | 与 F-5 一致 |
| D-6 contentEpoch/savedExperience | 定案 | 进类型与 patch、不落盘，成立 |
| D-7 20 面板预算 | 转 U-13 | 诚实，不阻塞 |
| D-8 beforeunload | 定案 | Shell 统一注册、先补后删，成立 |
| C-1~C-10 | 逐条只留一边 | 与正文一致；唯 C-2（v4 只走 sanitize）已统一 |
| **新增矛盾 R-1** | **未处理** | §1.7「restore 不触发保存」 vs §3.9「restore 后立即保存」；现保存 effect 对任何 tabs 变化都会写（§3.3） |
| **新增矛盾 R-2** | **未处理** | D-13 要求 `activeTabId`=0 vs v4 布局必含 `activeTabId`（§4.1） |

---

## 6. 判不了的部分（明说）

1. **多窗口是否同一 host 进程**：`#revision` 是进程内自增（`connection-service.ts:189`、`:671`），跨重启语义看不到运行时证据，与规范 U-4 同因，判不了；不影响「落盘 revision」这个选择本身。
2. **20 面板在真实页签规模下的内存表现**：无实测，判不了页签化后 32MB/20 是否频繁淘汰。
3. **`database-workspace.json` 历史文件里是否真的存过 `queryTabs`**：只能从 `sanitizeStoredConnection` 的 `legacy` 分支证明「会写」，无法证明历史数据里实际有多少，判不了。
4. **V-4/V-10/V-11/V-19/V-20/V-26 的父组件级/双窗口夹具能否在合理成本内建成**：现有 Playwright 夹具可复用，但没有对应现成脚本，判不了工时。

---

## 7. 开工前必须做的小修（改规范，不改代码）

1. **补零连接下的 Shell 形态**：`connection` 改可选，写明空态在 Shell 内、连接树/控制器/目录在 `connection === undefined` 时的跳过规则（对应 §3.2）。
2. **统一 `restore` 与保存的关系**：明确「`restore` 不直接保存，由调用方决定是否立即保存」，并给出现保存 effect 的抑制落点（对应 R-1）。
3. **收窄 D-13 判据**：改为 `ConnectionWorkbench` 的 `queryTabs/activeTabId`，显式排除顶层布局与 `saveWorkbenchTabs` 的 `activeTabId`（对应 R-2）。
4. **补齐 D-15 文件清单**：加入 `database-saved-connections`、`database-lifecycle`、`manual-sql`、`refresh-coordinator`、`root-repair`；删除误列的 4 个不命中文件或说明其为何仍需改。
5. **修 D-3 / D-7 / D-12 范围**：D-3 明确 `useWorkspaceNavigation` 是否随 TabManager 一起删、并补 `workspace-sources.tsx:40`；D-7 搜索扩到 `src/client` 或补 `nacos/workspace.tsx:351`、`workspace-bindings.tsx:411`；D-12 补 `connection-service.ts:603`、`saved-connections.ts:395`。
6. **补 F-1 的第 2/3 落点**：写明 `database-workspace.json` 的 `queryTabs` 何时剥离、旧版回滚读到什么，以及 `resolveReadPath` 的 bootstrap 不再回写老文件。

以上六项都是文档级修改，改完即可按 §13.2 阶段开工；在此之前，重点三（零连接渲染）与重点四（D-13/D-15）不能照字面执行。
