# 统一页签规范：过度设计与提前堆功能专项审计（tab-slim-check）

> 性质：只读审计。**不改代码、不改规范**。本文只给删除清单与依据。
> 审计对象：`docs/tab-unified-spec-2026-12-01.md`（1215 行 / 136 KB，终稿终审修订版）。
> 代码基线：分支 `cleanup/d0-redundancy`，HEAD `6489dd2`，工作树含未提交改动；行号以当前工作树为准。
> 审查口径（任务给定）：
> 1. 每新增一个层、组件、入口、接口、字段，规范必须写清「用现有机制为什么做不掉」。没写理由、只写「以后可能用得上」、能用现有字段/函数顶掉的，列为应删。
> 2. 隐私、安全、合规、审计、权限、多租户类内容，只要不是「产品现在本来就有」或用户明确要求，列为应删。判断「现在本来就有」以代码为准，不看规范自述。
> 附加三查：容错的第二套通道；同一概念两个名字；待实测数值写成定值。

## 0. 结论摘要

- **应删 13 条**：高优先 3、中优先 6、低优先 4。最硬的一条是 `target.configRevision` 被当成「连接实例身份」，代码里它是**配置编辑计数器**，会导致改连接名就把 SQL 页签全打成 missing。
- **容错第二套通道 6 处**：其中 1 处（编辑器脏项并入 `deleteConnectionPlan`）是合并、合理；其余 5 处是真正多出来的通道。
- **同一概念两个名字 8 组**：最影响实现的是 `ownerConnectionId` / `connectionId` / `target.connectionId` / `bindingConnectionId` 四名并存，以及 `revision` / `contentRevision` / `configRevision` 三个「修订」。
- **待实测数值写成定值 3 处**：`32MB / 20 面板`（语义已从「按连接」变成「按页签」却直接沿用）、`TAB_ID_MAX=160` 与哈希长度 32、`UNIFIED_TAB_LIMIT >= 24`。
- **隐私/安全/合规/审计/权限/多租户：0 条应删**。规范 §12.3 与 U-6 已明确不做；唯一涉及隔离的「知识库按 connectionId 隔离」是现状已有，非新增。

---

## 1. 应删清单

> 每条按「删什么 / 依据 / 不删会怎样 / 删了用什么替代」写。依据优先给代码事实，其次给规范自身矛盾。

### 1.1 高优先（会误伤现网行为或明显超前）

| # | 删什么 | 依据 | 不删会怎样 | 删了用什么替代 |
| --- | --- | --- | --- | --- |
| S-1 | 把 `target.configRevision` 当作「连接实例身份」（§1.2 `target`、§3.8 判定表、§6.3 `missing` 判定） | `configRevision` 在代码里是配置编辑计数器：改名字/环境/settings 就 +1（`src/host/connection-service.ts:964`），连接重建也 +1（`:1079`）。它不是实例标识。 | 用户只改连接名或环境，所有 SQL 页签的 `configRevision` 与当前连接不一致 → 被判「目标连接已被重新创建」→ 变 `missing`，要求逐条改目标/另存。可稳定复现的误伤。 | 跨重启只校验「连接 id 是否存在 + 绑定条目的存在性/版本/归属」；运行期陈旧用现有 `generation`。若确需不可变实例身份，另立 `instanceId` 并单独立项论证——不能用 `configRevision` 冒充。 |
| S-2 | 多窗口「结构 revision + 逐页签 contentRevision + 结构/正文冲突分类 + 二选一 UI」整组（§4.4、§7.2、V-20/V-26） | 现状布局 v3 **没有** `revision` 字段（`src/host/conversation-workbench-store.ts:106-130`），保存是整份写（`:145-150`）。规范未给出「多窗口并发编辑同一布局是现有产品场景或用户明确要求」的证据；§15.9 的理由只是「内存计数器跨进程不可用」，属于为未来跨进程预留。 | 新增两个版本字段、写前 CAS、冲突类型、合成策略、双窗口夹具与二选一 UI；实现与测试面远大于当前单窗口事实。 | 先做最小保护：保存前重读文件，若比本地基线新则整份拒绝并提示刷新（一个 `revision` 或 mtime 比较即可）。不做逐页签 `contentRevision`、不做自动合成与冲突 UI；等真有多窗口并发证据再升级。**前提**：若产品确有多窗口同时编辑，保留 `revision`，删逐页签 `contentRevision` 与二选一 UI，改为整份冲突提示。 |
| S-3 | 「从 v3 文件重新导入」作为第二条读取通道（§4.1 约束 8、§4.5 第 2/3 条、§7.2 读坏兜底、V-32） | 现状读坏是 `.corrupt.bak` 单槽备份 + **返回空布局继续保存**（`conversation-workbench-store.ts:153-154`）。修法只需「坏文件拒写 + 时间戳备份 + 提示」，这是修 bug；规范额外加了 mtime 比较、导入按钮、导入前备份 v4。 | 两个文件、两条读取路径、导入交互、备份时序，长期维护面翻倍；只有「回滚装旧版后又升级」这一低频路径会用到。 | 保留「坏文件熔断 + 拒写 + 时间戳备份 + 提示」；回滚只靠「装回旧版读旧文件」（文件名隔离已满足）。v3 导入等真有回滚后数据需求再做，不在本轮堆。 |

### 1.2 中优先（可用现有机制顶掉，或新增通道没有必要性）

| # | 删什么 | 依据 | 不删会怎样 | 删了用什么替代 |
| --- | --- | --- | --- | --- |
| S-4 | `TabManager.tabsOfConnection(connectionId)` 及 ref 句柄暴露（§1.1、§1.6、F-3） | 规范 §1.6 自己写「本地过滤当前集合」，O-4 也写「按连接过滤用本地 `filter`」；父组件现在本就持有 `workbenchTabs`（`database-workspace.tsx:102`、`:572`）。 | 「唯一入口」实际变成「5 个增量操作 + `restore` + 2 个 ref 方法」；父组件与 Shell 之间又多了条读取路径。 | 父组件保留只读 tabs（受控传入）或通过现有 `onSaveTabs` 拿快照；删除计划用 `tabs.filter(t => t.connectionId === id)`。ref 只保留 `restore`（若确需）。 |
| S-5 | `chrome(tab, ctx)` 五字段新通道 + 「活跃页签未提供时回退到连接描述符」（§1.4、§1.8 约束 1/2、V-17） | 现状 `SourcePages` 已有同五项：`taskActions/notice/extra/status/side`（`src/client/sql/workspace-bindings.tsx:426-491`），`WorkspaceFrame` 直接渲染（`src/client/workspace/source/source-workspace.tsx:136-157`）。规范删掉后又新建同名五项，还让 `taskActions` 有两个产出源。 | 同一条 `taskActions` 可能由页签和连接两处产出，重复/优先级问题难查；5 个可选字段要逐 kind 实现。 | 收敛为一个「源级 chrome」：沿用 `SourcePages` 的五个字段（去掉导航字段即可），由活跃页签所属源提供；删除「连接描述符回退」这第二来源。 |
| S-6 | `bindingState: 'valid' \| 'stale'` 作为页签字段并进 `patch` 白名单（§1.2、§2 第 7 条、§8.3、V-18） | 规范自己写它「只由绑定校验得出，不从磁盘直接信任」，且不落盘——即可派生状态。现有 `binding` + `bindingConnectionId` + `version` 已足够。 | 字段可能与真实校验不同步（残留 `stale`），且成为第三处写绑定状态；`patch` 白名单再多三个键。 | 在 `resolveTabTarget` / 保存回执时派生局部 `bindingValid`，渲染与禁用按钮直接用；不写回页签、不 `patch`。 |
| S-7 | `SqlTab.connectionId` 与 `target.connectionId` 双存且强制相等（§1.2 line 129） | 规范明说它是「派生只读字段」；代码现状是 `ownerConnectionId` + `target.connectionId`（`workspace-bindings.tsx:37`、`:255`、`:456`）。 | 改目标要同步两个字段，规范自己就把这当串页来源；不一致时要写分支。 | SQL 只存 `target.connectionId`；`connectionId` 用选择器派生。其余 kind 保留独立 `connectionId`。 |
| S-8 | `deriveTabId` + 同步 `sha256Hex` 哈希派生（§1.5、§7.1、V-22） | 现状已有 160 与 `slice`（`src/shared/workbench-tabs.ts:28`、`:58`），说明生产数据未出现必须靠哈希才能保住的 id；规范为「可能超长」新增哈希，但 160 与 digest 32 都无实测样本。 | 新增哈希实现与碰撞规则、迁移与测试面；id 变哈希后排障可读性下降；在真实超长样本出现前属于空转。 | 先实测最大 id 长度；超限时把完整业务键保留在 `state`、id 用现有短前缀（或调大上限），不引入哈希，直到确有超长样本。 |
| S-9 | 「同名连接主动提示 + 改到此连接」新交互（§3.8 第 5 条、§6.3、V-30） | 现状 SQL 编辑器已有改目标能力 `onConnectionChange`（`workspace-bindings.tsx:456`）；规范又为 `missing` 场景加一套「发现同名连接 / 一键改到此连接」的匹配与提示。 | 多一套同名匹配状态、按钮与文案；同名判断在 id/名称/实例上的歧义还要额外定义。 | `missing` 占位只给「复制 SQL / 另存 / 手动改目标」（复用现有改目标能力）；同名提示等有产品需求再加。 |

### 1.3 低优先 / 可简化（不阻塞主流程，但属于重复定义）

| # | 删什么 | 依据 | 不删会怎样 | 删了用什么替代 |
| --- | --- | --- | --- | --- |
| S-10 | 「不渲染 DOM 的按连接宿主组件」（F-2、§1.1、§1.3、§12.1 O-7） | 它只在「把 `RetainedWorkspaces` 从连接键改成页签键」后才必要；现状 `WorkbenchShell` 已按连接渲染源（`workbench-shell.tsx:457`），hook 已有挂载点。保留现有按连接挂载用于目录/草稿，另立页签面板层，则不需要新组件。 | 多出「返回 `null` 的组件」这一非常规形态，后来者容易再包一层 Provider；与「不新建组件」的原约束冲突。 | 保留 `RetainedWorkspaces` 按连接承载 hook/草稿（现状），新增一个只负责页签面板保活的 Map；不新增空宿主组件。**前提**：若坚持把保活预算也按页签计，则需保留；请产品/性能先确认预算粒度。 |
| S-11 | 描述符 `dirty(tab)` 方法（§1.4） | §5.1/§8.3 的关闭确认读的是 `tab.dirty`；渲染器已通过 `patch({ dirty })` 上报。描述符再算一次就是第二个脏态来源。 | 脏态出现两个权威，恢复后重算与描述符计算不一致时难判断以谁为准。 | 删除 `dirty(tab)`；只保留 `tab.dirty` + `closePolicy`。 |
| S-12 | `closePolicy = 'none'` 与 `closable: false` 双字段表达「不可关闭」（§6.2 末条） | 现有 `describe` 已返回 `closable`（`workspace-bindings.tsx:421`）；规范又为 home 同时要求两个字段。 | 同一概念两套判据，审计「哪些页签不可关」要查两处。 | 只留 `closable`（沿用现状），或只留 `closePolicy`；home 用其一。 |
| S-13 | 逐 kind 六条「内容未恢复」一次性提示 + 「仅本次会话」新标注（§2.1、§10.2） | 六条一次性文案是新 UI；三态/恢复状态已能表达「内容未恢复」。 | 文案维护面变大，且与「恢复后重算 dirty」的既有提示容易重复。 | 一条通用「内容未恢复」提示（按 kind 只换名词）；「仅本次会话」放到命令/知识库页签既有副标题或状态行。 |

---

## 2. 三项专项检查

### 2.1 为容错加的第二套通道

| # | 第二套通道 | 规范位置 | 与谁重复 | 判定 / 建议 |
| --- | --- | --- | --- | --- |
| C-1 | 「从 v3 文件重新导入」 | §4.1 约束 8、§4.5 | 与 v4 正常读取重复，形成两条读取路径 | 应删（同 S-3）；保留熔断 + 备份即可 |
| C-2 | `bindingState` 作为绑定有效性快照 | §1.2、§8.3 | 与「每次解析目标时校验 `binding`」重复 | 应删（同 S-6）；改为派生布尔 |
| C-3 | `revision` + 逐页签 `contentRevision` 双检测 | §4.4 | 两套冲突检测（结构整份 + 正文逐页签） | 条件应删（同 S-2）；先只保留整份 CAS |
| C-4 | `chrome` 页签级 + 连接描述符回退 | §1.8 约束 1/2 | 同一 `taskActions` 两个来源 | 应删回退（同 S-5）；只留一个源级 chrome |
| C-5 | 描述符 `dirty(tab)` 与 `tab.dirty` | §1.4 / §8.3 | 两个脏态来源 | 应删（同 S-11） |
| C-6 | 编辑器级脏项 + `tab.dirty` 合并进 `deleteConnectionPlan` | §3.6 第 1 条 | 看起来像两套，实则**合并为一次确认** | **不算第二套通道，保留**（这正是删旧 `delete-connection` guard 的正确做法） |

补充：`restore(layout)` 不是「容错第二通道」，它是 `initialize/setTabs` 的改名（见 2.2），并且规范已把调用者限制为三处；这一点可接受，但不应再额外暴露 `tabsOfConnection`（S-4）。

### 2.2 同一概念在规范里出现两个名字

| # | 概念 | 名字 A | 名字 B | 说明 / 建议 |
| --- | --- | --- | --- | --- |
| N-1 | 整表替换 | `initialize` / `setTabs`（拟删） | `restore`（新增） | 本质是改名 + 限制调用者，不是新能力；实现时不要同时保留两个入口 |
| N-2 | 外壳贡献 | `configure` / `SourcePages` | `chrome` | 同一批五项 UI 换了名字；建议只留一个（同 S-5） |
| N-3 | SQL 页签的连接 | `ownerConnectionId`（代码，`workspace-bindings.tsx:37`） | `connectionId` / `target.connectionId` / `bindingConnectionId`（规范） | 四个名字指三种关系：页签归属、执行目标、绑定条目归属；其中 `connectionId` 与 `target.connectionId` 被规范要求相等，属重复（S-7） |
| N-4 | 修订号 | `revision`（结构） | `contentRevision`（正文）/ `configRevision`（连接配置） | 三个不同事物共用「revision」；文档、字段名、注释必须始终带限定词，否则多窗口逻辑极易读错 |
| N-5 | 对象页签视图 | `sub`（代码，`object-workspace.tsx:40/47`） | `view`（规范） | 同一枚举改名；迁移要一一对应，不要在两处各留一套 |
| N-6 | 不可关闭 | `closePolicy = 'none'` | `closable: false` | 同一判据两个字段（S-12） |
| N-7 | 脏态 | `tab.dirty` | `dirty(tab)` 描述符 | 同一概念两个来源（S-11） |
| N-8 | 存储降级 | `storageDegraded`（规范新名） | `broken`（§15.9 自述「对齐连接存储的 broken 语义」） | 两个名字指同一状态；实现时统一成一个，注释写明对应关系 |

另有一处措辞不一致：§1.3「改动 1 的必改点」先说 `knownIds` 改成「页签 id 集合」，紧接着写「按页面 key 判断（`knownIds.includes(key)`）」——「页面 key」与「页签 id」应统一为 `tab.id`。

### 2.3 把「待实测的数值」写成定值

| # | 数值 | 规范位置 | 当前代码证据 | 问题 | 建议 |
| --- | --- | --- | --- | --- | --- |
| D-1 | 32MB / 20 面板 | §1.3、§11 U-13、N-2 | `retained-workspace.tsx:3`（32MB）、`:40`（`mounted<=20`），且 `scope/knownIds` 现在按连接（`:29`、`:35`、`workbench-shell.tsx:457`） | 规范自己说「20 是按连接计数的旧值，页签化后需实测」，却直接在页签面板层沿用。语义已从「20 个连接」变成「20 个页签」，这不是沿用，是把待测值当定值用 | 页签化后先按「每连接页签数 × 连接数」估一个临时上限并标 `@pending-measurement`；或暂不设页签面板数量上限，只保留 32MB 字节上限。必须实测后再定 |
| D-2 | `TAB_ID_MAX = 160`、哈希截断 32 位 | §1.5 | `workbench-tabs.ts:28`（160）、`:58`（`id.slice`） | 160 是现状值但没有实测最大 id；规范据此新增哈希派生，并把 hash 截 32 位，也是任意常量 | 先统计真实 id 最大长度；160 若够用就不加哈希。哈希若保留，长度必须给依据或标 `@pending-measurement` |
| D-3 | `UNIFIED_TAB_LIMIT >= 24` | §7.2、§11 U-1 | `workbench-tabs.ts:27`（`WORKBENCH_TAB_MAX = 24`，SQL 单类上限） | 已标 `@pending-measurement`，这点合规；但「>=24」仍把旧 SQL 单类上限写成统一总量下限。统一后总量应大于等于「各类现状可开数之和」，不是 24 | 下限改为「不低于现状各 kind 可开数之和」，由实施者按连接族统计后填；不要写死 24 |

合规项（不是问题，避免误删）：

- `500ms`：现状确有（`workbench-shell.tsx:113`），不是待测值。
- `LAYOUT_MAX_BYTES = 16MB`、`SQL_FIELD_MAX_LENGTH = 32768`、`TAB_NAME_MAX = 80`、`SCHEMA_MAX = 128`：现状具名常量（`conversation-workbench-store.ts:97/144`、`src/shared/limits.mjs:10`、`workbench-tabs.ts:28-30`），「沿用现状」属实。
- `32MB` 的字节上限本身是现状值；问题只在「20」的计数口径（D-1）。

---

## 3. 隐私 / 安全 / 合规 / 审计 / 权限 / 多租户核查

结论：**0 条应删**。逐项核对如下（按代码核实「现在本来就有」）：

| 项 | 规范内容 | 代码核实 | 判定 |
| --- | --- | --- | --- |
| 凭证脱敏 / 审计 | U-6 明确「不新增凭证扫描/脱敏/审计设计」；§12.3 明确不做 | 未发现规范新增相关字段/入口 | 合规，无需删 |
| 权限 / 多租户 | 规范未出现权限模型、租户字段、角色控制 | 无 | 合规，无需删 |
| 知识库按连接隔离 | §3.6 第 6 条「知识库条目按 `connectionId` 隔离」 | 现状已有：`connection-service.ts:362`、`:542` 以 `connectionId` 分发模板；模板接口均带 `connectionId` | **现状已有**，不算新增，不要删 |
| 「多窗口安全规则」 | §4.4 标题带「安全」 | 内容是数据一致性/覆盖保护，不是访问控制 | 属数据可靠性，已在 S-2 处理 |
| `beforeunload` / 降级熔断 | §4.3、§4.1 约束 8 | 现有 `navigation-guard.ts:19-25`；读坏现状见 `conversation-workbench-store.ts:153-154` | 属可靠性，不是隐私/权限，不按本条删 |

---

## 4. 事实核对（规范说法 vs 代码）

| 规范说法 | 代码核实 | 结论 |
| --- | --- | --- |
| `SourcePages.toolbar` 全仓无生产者 | `rg "toolbar:" src/client` 无 SourcePages 生产者（其余是 `toolbar={...}` 组件参数） | 属实，死字段可删 |
| `SourcePages` 已有 notice/extra/status/side/taskActions | `workspace-bindings.tsx:426-491`；`source-workspace.tsx:136-157` 渲染 | 属实；所以 `chrome` 是改名（S-5） |
| `RetainedWorkspaces` 现按连接、32MB/20 | `retained-workspace.tsx:3/29/35/40`；`workbench-shell.tsx:457` | 属实；20 的语义变化见 D-1 |
| `tabSeeded` 一次性、1500ms 静默窗口、`:458` 非空断言 | `workbench-shell.tsx:86/94-102`、`database-workspace.tsx:105/145-150/197-200`、`workbench-shell.tsx:458` | 属实 |
| `contentEpoch` / `savedExperience` 是现状能力 | `workspace-bindings.tsx:37`、`sql-workspace-tab.tsx:42/55/59/105/162/264-271` | 属实，不是新字段 |
| Nacos 编辑视图枚举是 `config` | `nacos/workspace.tsx:31`、`:331` | 属实 |
| 500ms 合并 | `workbench-shell.tsx:113`；另有 `workspace-bindings.tsx:134` 的 400ms 工作台补丁 | 500ms 属实，注意还有 400ms |
| 布局 v3 无 `revision` | `conversation-workbench-store.ts:106-130` 只解析 version/queryTabs/tabs/activeTabId/lastActiveId | 属实，`revision` 是新字段 |
| `configRevision` 可作连接实例身份 | `connection-service.ts:964`（编辑 +1）、`:1079`（重建 +1） | **不成立**，见 S-1 |
| `ai` / `queries` 是「新增 kind」 | `workspace-bindings.tsx:34-39` 已有 home/object/sql/ai/queries 联合 | 不是从零新增，是跨源统一；§13.1 M-11 / §9 的「新增 kind」措辞偏重 |
| `toolbar` 无生产者、`keepMounted` 有生产者 | `source-workspace.tsx:190`、`workspace-bindings.tsx:411`、`nacos/workspace.tsx:351` | 属实 |

---

## 5. 复核命令（只读）

```powershell
# S-1：configRevision 是配置编辑计数器
rg -n "configRevision" src/host/connection-service.ts

# S-2 / S-3：布局 v3 无 revision；读坏返回空布局
rg -n "version|revision|corrupt|return.*empty|return \{ workbenches" src/host/conversation-workbench-store.ts

# S-4：父组件已持有 tabs
rg -n "workbenchTabs|setWorkbenchTabs|tabs=\{workbenchTabs\}" src/client/workspace/shell/database-workspace.tsx

# S-5：SourcePages 五项与渲染点
rg -n "taskActions|notice:|extra:|status:|side:" src/client/sql/workspace-bindings.tsx
rg -n "pages\.(toolbar|notice|extra|status|side)" src/client/workspace/source/source-workspace.tsx

# S-6 / S-7：绑定与连接字段现状
rg -n "bindingConnectionId|ownerConnectionId|target\.connectionId" src/client/sql/workspace-bindings.tsx

# S-8：160 与截断
rg -n "TAB_ID_MAX|slice\(0, TAB_ID_MAX\)|WORKBENCH_TAB_MAX" src/shared/workbench-tabs.ts

# D-1：32MB/20 与按连接键
rg -n "RESULT_BYTES|mounted<=20|knownIds\.includes|scope=\{visibleScope\}" src/client/workspace/parts/retained-workspace.tsx src/client/workspace/shell/workbench-shell.tsx

# 死字段 toolbar
rg -n "toolbar:" src/client

# 现状值（用于确认不是待测）
rg -n "SQL_FIELD_MAX_LENGTH|TAB_NAME_MAX|SCHEMA_MAX" src/shared/limits.mjs src/shared/workbench-tabs.ts
```

---

## 6. 边界声明

1. 本文是审计报告，**没有修改** `docs/tab-unified-spec-2026-12-01.md`，也没有改任何代码。
2. S-2、S-10 带「前提」，取决于产品是否确认「多窗口并发编辑」与「保活预算按页签计」；未确认前按「最小实现」处理。
3. 判据以「现有机制能否顶掉」为准；如果产品明确要求多窗口或页签级预算，S-2/S-10 降级为「保留机制、删多余分支」，而不是整条保留。
4. 隐私/安全类 0 条，不代表规范完美；只表示这一条判据下没有发现「产品没有却提前设计」的内容。
