# 统一页签 A/B 两版对抗式互评

> 日期：2026-12-01
> 评审对象：`docs/tab-unified-a-2026-12-01.md`（下称 A）、`docs/tab-unified-b-design-2026-12-01.md`（下称 B）
> 现状基线：`docs/tab-behavior-research-2026-12-01.md`（下称「盘点」），并回到当前工作树核对代码。
> 性质：只评审、不改产品源码。本文只回答用户的五个问题并给裁决。

## 0. 评审基线与证据口径

| 项 | 记录 |
| --- | --- |
| 分支 / HEAD | `cleanup/d0-redundancy` / `6489dd2` |
| 工作树 | 有大量与本任务无关的未提交改动（`.trae/documents`、`src/client` 多数文件、`src/host` 等）；三份被评审文档为未跟踪文件。**本文结论对应工作树，不冒充 HEAD。** |
| 评审范围 | 两版设计的模型、场景行为、持久化、关闭确认、实施顺序；以六类场景为验证轴 |
| 不在范围 | 产品视觉、具体交互文案、宿主窗口生命周期（仓库外）、真实数据库/桌面端实机 |
| 方法 | 只读代码 + 调用链推演。**未启动插件、未实机复现。** |
| 证据等级 | 按 `docs/code-review-charter.md` §4.2：`静态确认`（调用链完整）、`合理怀疑`（有线索）、`NOT_RUN`（未运行） |

一个必须先说的前提：**两版有约八成是同一件事**（见 §3）。真正的分歧只有六条，集中在「正文/脏态放哪」「删除连接怎么处理」「切连接要不要抢焦点」「关页签是否保留草稿」「多窗口」「上限裁剪」。裁决只在这六条上做。

---

## 1. 六个场景逐条推演

### 1.1 切连接（左树点另一个连接）

**现状触发路径**：`ConnectionTreeBranch.onPick` → `WorkbenchShell.dispatch/onPick` → `database-workspace.pick` 只 `rememberActive`（[database-workspace.tsx:525-531](../src/client/workspace/shell/database-workspace.tsx#L525-L531)）；内容可见范围 `visibleScope = activeSqlOwner || contextKey`（[workbench-shell.tsx:324-333](../src/client/workspace/shell/workbench-shell.tsx#L324-L333)）。也就是「SQL 活跃页签属于谁就显示谁的容器；非 SQL 活跃页签回落左树连接」。

- **A**：D-07 明确「只更新当前浏览连接，不动 `tickets` 与 `activeTicketId`」（A §5.1，文档 :167-169）。切连接后你正在看的页签、正文、目标全不变。与现状 SQL 行为一致，也符合 `docs/query-tab-target.md` R-3（文档 :13-18）。**A 不会在这里出事。**
- **B**：同样不改写页签，但额外规定「点连接后**激活该连接的 home**（缺失则 `ensureHome`）」（B §5 矩阵，文档 :173）。这会改 `activeTabId`：
  - 触发路径：在 A 连接编辑某个查询/Nacos 配置 → 点左树 B → B 激活 `home:B` → 再点回 A → 激活 `home:A`，**不会回到刚才那个页签**。
  - 不丢数据（脏态和正文都在），但丢「我刚刚在哪」的上下文；对「点连接只是为了连上/看树」的用户是纯干扰。
  - 还会把 `activeTabId` 一起改掉并落盘，重启后落在 home 而非上次页签。
- **裁决**：采用 A。B 的 home 补建可以保留，但**补建 ≠ 抢焦点**；只在「该连接没有任何页签」时建 home，不改变当前 active。**B 这条必须改掉。**

### 1.2 断开连接 / 重连

**现状触发路径**：连接 `live=false` → `resolveTabTarget` 返回 `offline`（[shared/workbench-tabs.ts:38-44](../src/shared/workbench-tabs.ts#L38-L44)）；shell 只对「活跃 SQL 页签」显示未连接提示（[workbench-shell.tsx:445-453](../src/client/workspace/shell/workbench-shell.tsx#L445-L453)）；命令台用 `!connection.live` 禁用执行（[source-workspace.tsx:282](../src/client/workspace/source/source-workspace.tsx#L282)）。重连靠 `connection.generation` 判旧结果陈旧（`tabRunIdentity`，[shared/workbench-tabs.ts:46-52](../src/shared/workbench-tabs.ts#L46-L52)）。

- **A**：D-08/D-09 保留工单、标 offline、禁执行、允许复制；重连按 generation 判陈旧（A §5.2-5.3，文档 :171-180）。**成立。**
- **B**：§5 矩阵同样处理，且明确 Nacos「读取显示离线占位、不发请求」、对象「数据区离线占位、本地草稿保留」（B 文档 :175-176）。**成立，且比 A 细。**

这一项**两版等价**，没有分歧。唯一共同风险在两条之外：断连时 `contexts` 里可能没有该连接上下文，`contexts.current.get(key)!` 会抛错（[workbench-shell.tsx:335](../src/client/workspace/shell/workbench-shell.tsx#L335)、[:457-460](../src/client/workspace/shell/workbench-shell.tsx#L457-L460)）。两版都识别并都要求去掉非空断言（A P-3、B P10），属必合并项（见 §4）。

### 1.3 多窗口

**现状触发路径**：
1. `WorkbenchShell` 只在首次接收快照时 seed，`tabSeeded` 一旦置真**永不重置**（[workbench-shell.tsx:86](../src/client/workspace/shell/workbench-shell.tsx#L86)、[:93-103](../src/client/workspace/shell/workbench-shell.tsx#L93-L103)）。
2. 保存是「当前运行时页签整份替换」（[workbench-shell.tsx:104-115](../src/client/workspace/shell/workbench-shell.tsx#L104-L115) → [database-workspace.tsx:144-153](../src/client/workspace/shell/database-workspace.tsx#L144-L153)）。
3. 轮询合并快照只有「本地 1.5s 静默且远端不同」才接受（[database-workspace.tsx:195-202](../src/client/workspace/shell/database-workspace.tsx#L195-L202)）。

后果（**静态确认**）：窗口 2 新增/关闭的页签，即使父组件 `workbenchTabs` 已更新，Shell 也不会重新 seed，UI 不跟；两个窗口各自整份写盘 → 后写者覆盖前者的页签结构。这是现状缺陷，不是两版引入的。

- **A**：只在 §13 T-5 把「多窗口/独立窗口同步语义」列为待定（A 文档 :368），**没有任何设计**。按 A 实施后仍继承上述缺陷。**A 在多窗口场景会出事（静默覆盖），且文档自己承认未决。**
- **B**：§7.2/§7.3 给出「单客户端 TabManager + 结构变更即时保存 + `tabsRevision` + 后写者胜 + 冲突提示」（B 文档 :256-275）。比 A 强，但「后写者胜」仍是整份替换，**仍会静默丢掉另一窗口的结构变更**；且冲突提示 UI 在 Q2 待定（B 文档 :464）。
- **判断不了**：宿主的窗口生命周期、是否真的多窗口并发写同一文件，不在本仓库（B 自己在 Q4 也承认）。**未运行。**
- **裁决**：采用 B 的「单一客户端状态 + 结构变更即时保存 + revision」作为方向，但把「冲突提示」降级为后续项；同时补一条最低安全规则：**远端 revision 变化且本地没有待存结构变更时整份采纳远端；本地有则保留本地、明确提示，不静默覆盖**。两版都还差「`tabSeeded` 一次性」的修复，必须写进实施项。

### 1.4 重启恢复

**现状**：读 v3 顶层 `tabs` 并 seed（[conversation-workbench-store.ts:105-132](../src/host/conversation-workbench-store.ts#L105-L132)、[workbench-shell.tsx:93-103](../src/client/workspace/shell/workbench-shell.tsx#L93-L103)）；只恢复 SQL 页签，结果不恢复，dirty 不恢复（盘点 §2.6-2.7）。v3 写入时还会把顶层页签按目标连接反写一份 `queryTabs`（[conversation-workbench-store.ts:171-180](../src/host/conversation-workbench-store.ts#L171-L180)），测试固化了这个投影（[test/workbench-tabs.test.mjs:149-151](../test/workbench-tabs.test.mjs#L149-L151)）。

- **A**：D-10 要把六类工单都纳入恢复，但**明确把 `dirty` 从页签里拿掉**（A I-1、§8 文档 :286-299），脏态放 `DirtyRegistry`，而 A **没有设计脏态落盘**。于是：正文恢复了、dirty 没恢复 → 仍是盘点 §2.7 的「看起来已保存」缺陷（[sql-workspace-tab.tsx:192-198](../src/client/sql-workspace-tab.tsx#L192-L198) 只在有 binding 时上报脏）。**A 在这个场景没有闭合。**
- **A 的另一处论证失实**：A §7.1 写「SQL 正文/绑定版本沿用现有执行文档/查询文档存储」（A 文档 :247），但现有 `use-execution-document` 是**每连接一份**（`execution-document-get` 传 `id: connection.id`，[use-execution-document.ts:86](../src/client/workspace/source/use-execution-document.ts#L86)）。一个连接多个 SQL 页签会争用同一份文档。所以 A 的「沿用」不成立，实际要**新建 per-ticket 文档库**——这正是 A 自己承认的「最大结构性成本」（A §3.1，文档 :70），但 §7.1 又写成「沿用」，前后不一致。
- **B**：v4 只保留顶层 `tabs`，删除投影，且**把 SQL 的 `dirty` 一起持久化**（B §7.1，文档 :252），修复「看起来已保存」。B 的 SQL 正文放在页签记录的 `state` 里，不新建文档库。**B 在这个场景更完整。**
- **裁决**：采用 B 的「身份 + 正文 + dirty 同一条记录」；但把 B 的 `state: Record<string, unknown>` 换成**按 kind 判别的联合类型**（A 的类型化字段更好，见 §4 M-10）。

### 1.5 删除连接

**现状触发路径**：`remove` 先 `allowNavigation({connectionId}, 'delete-connection')`（[database-workspace.tsx:383-385](../src/client/workspace/shell/database-workspace.tsx#L383-L385)），Nacos 每页注册的 guard 参与（[nacos/workspace.tsx:165](../src/client/nacos/workspace.tsx#L165)）；删除后清 `contexts/scopedHosts`（[workbench-shell.tsx:309-310](../src/client/workspace/shell/workbench-shell.tsx#L309-L310)）、`RetainedWorkspaces` 按 `knownIds` 删面板（[retained-workspace.tsx:35](../src/client/workspace/parts/retained-workspace.tsx#L35)）；**页签不清理**（store `save` 只按 `knownIds` 清 workbench，不清 tabs，[conversation-workbench-store.ts:160-191](../src/host/conversation-workbench-store.ts#L160-L191)）。结果：SQL 页签保留为 missing；对象页签因 `ownerConnectionId` 失配而不可见；命令/Nacos 页签因无 owner 仍留在共享数组里，会在别的连接容器里复活（盘点 §4.7、§8.1-7）。

- **A**：D-11 规定「SQL 保留 missing；object/home/nacos/kafka/redis/knowledge 随连接删除」（A 文档 :190-198）。规则干净，符合「纯路由页签没有独立正文」的事实。**但有两个缺口**：
  1. A 没写「删除前先对这些页签跑统一 closePlan」。Nacos 配置草稿是唯一还有价值的非 SQL 草稿，不确认就删会丢内容。A §6.2 说「删连接共用登记表」（A 文档 :232），算有伏笔，但不是明确步骤。
  2. A 的六类里**没有 AI 页签和查询列表页签**（见 §2 D-9），这两类删除时无规则，会残留在数组里。
- **B**：一律保留 + missing（B 文档 :178）。看似更安全，实际上**没有保住内容**：容器被移除后，Nacos 草稿/对象网格草稿本来就随组件销毁（B 自己 §5 重启恢复写「草稿不恢复」），保留的只是一个打不开的空壳页签，还得手动关。B 的 Q9「批量关闭」也承认需要额外入口（B 文档 :471）。
- **裁决**：采用 A 的删除规则，但必须补两步：**先按统一 closePlan 确认脏页签，再删；并把 ai/queries 纳入规则**。B 的「一律保留」是过度保守，制造死页签。

### 1.6 命令类工作区首次打开

**现状触发路径（静态确认，未实机）**：`CommandWorkspace` 每次挂载都调 `useNavigationConfiguration(..., DEFAULT_COMMAND_TABS, connection.id)`（[source-workspace.tsx:161-163](../src/client/workspace/source/source-workspace.tsx#L161-L163)）；该 hook 在 identity 变化时执行 `initialize()`（[workspace-navigation.ts:36-42](../src/client/workspace/source/workspace-navigation.ts#L36-L42)、[:48-51](../src/client/workspace/source/workspace-navigation.ts#L48-L51)），把**共享数组整体替换**成 `overview/ai/knowledge`。随后 shell 的 500ms 保存只收 `kind==='sql'`（[workbench-shell.tsx:104-115](../src/client/workspace/shell/workbench-shell.tsx#L104-L115)），把空数组写回；store 在 tabs 为空时不写 `tabs` 字段（[conversation-workbench-store.ts:185](../src/host/conversation-workbench-store.ts#L185)）。→ SQL 页签运行时被清、落盘被清。容器被淘汰后再访问会再次触发。

- **A**：删除 `initialize`/`useNavigationConfiguration`（A §4.3，文档 :148-156），坑的根因被拔掉。**但 A 没有定义「删掉 initialize 后，谁来创建默认页签」**：
  - A §9 只给 SQL/Nacos 的 `home` 建 `ensureRoute`（A 文档 :305-313），**没有覆盖 Kafka/Redis 的 `overview`**。
  - 现状 `overview` 只存在于 `DEFAULT_COMMAND_TABS`，任务菜单只有「查询/AI/经验库」（[source-workspace.tsx:191-192](../src/client/workspace/source/source-workspace.tsx#L191-L192)）。删掉 initialize 后，**命令工作区的「总览」页签彻底没有创建入口**，首开连接是一片空白，直到用户点某个任务按钮。
  - A §13 T-6 还把页签上限列为待定，但现有 `sanitizeWorkbenchTabs` 的 24 条裁剪会直接作用到统一后的 `tickets` 上（[shared/workbench-tabs.ts:26-27](../src/shared/workbench-tabs.ts#L26-L27)、[:78-89](../src/shared/workbench-tabs.ts#L78-L89)）——**这不是「待定」，是默认会静默裁掉对象/Nacos/命令页签的潜在数据丢失**。
- **B**：删除 `initialize` 的同时，用 `ensureConnectionDefaults(connection)`「仅当该连接没有任何页签」时幂等补建（B §9.2，文档 :363-367）；home 不可关，所以「有 home 就不再补建」，关闭可关页签也不会被自动复活。**这条是 B 明显优于 A 的地方。**
- **B 的待补**：删掉源侧 `DEFAULT_COMMAND_TABS` 后，默认集合由谁声明没有写（B §3.5 描述符字段里没有 `defaults`）。属设计未闭环，但一处小补即可。
- **裁决**：在「删 initialize」上两版一致；**默认页签创建必须采用 B 的 `ensureConnectionDefaults`**，A 缺这条会直接丢「总览」入口。

---

## 2. 重叠、真分歧、以及「同物异名」

### 2.1 看似不同、其实是同一件事

| A 的说法 | B 的说法 | 为什么是同一件事 |
| --- | --- | --- |
| `TabStore`（唯一集合与写入者） | `TabManager`（唯一管家） | 同一个「唯一页签所有者」；连 API 都几乎一一对应（open/close/activate/ensure）。 |
| `TabHost` + `dispatch(ticket)` | `TabSurface` + 描述符 `render` | 同一条页签条 + 按 `tab.id` 保活的内容面。 |
| `surface` 六类 | `kind` 八类 | 同一个「页签类型描述符」。差异只在 A 少了 `ai`/`queries`（见 D-9），不是模型不同。 |
| `DirtyRegistry` + `closePlan` | `tab.dirty` + `closePolicy` | 同一套「统一关闭入口 + 每类策略 + 一个对话框」。差异只在脏态存哪、是否落盘。 |
| D-05「派发只看工单，不看当前容器」 | D2/D10「连接即属性、失效目标是常态」 | 同一条不变量：内容按 `target` 渲染，不按容器连接重新解释。 |
| D-06 删除 `initialize` | D8 删除 `initialize` | 同一根因修复；B 多了补建路径。 |
| D-13 删除 `queryTabs` 反写 | D7 删除过渡投影 | **完全相同**，连依据都是 `conversation-workbench-store.ts:171-180` 与测试 `:149-151`。 |
| D-17 `ensureRoute` 首页 | D9 `ensureHome` | 同一个显式首页创建；B 把命令总览也纳入。 |
| D-08/D-09 断连重连 | §5 断开/重连矩阵 | 同一个 offline 三态 + generation 判陈旧。 |
| D-10 六类统一恢复 | §5 重启恢复 | 同一个「身份统一落盘、正文分级」。 |

**结论**：两版的骨架不是竞争关系，而是同一骨架的两种表述。

### 2.2 真正的分歧（只有六条）

| # | 分歧 | A | B | 影响场景 |
| --- | --- | --- | --- | --- |
| D-1 | 页签是否可持有正文/脏态 | 严禁（I-1），正文进独立文档层，dirty 进登记表 | 允许，SQL 正文与 dirty 放页签记录并落盘 | 重启恢复、实现成本 |
| D-2 | 删除连接后的非 SQL 页签 | 随连接删除 | 一律保留为 missing | 删除连接 |
| D-3 | 切连接是否激活该连接 home | 否，不动 active | 是，`ensureHome` + 激活 | 切连接 |
| D-4 | 关闭页签是否保留命令/知识库草稿 | 文档随工单释放（倾向丢失/强确认） | 挂 ConnectionHost 会话缓存，关页签不丢 | 命令/知识库日常使用 |
| D-5 | 多窗口 | 待定（T-5） | revision + 后写者胜 + 提示 | 多窗口 |
| D-6 | 页签上限与裁剪 | 待定（T-6），默认仍受 24 条静默裁剪 | 明确「超限拒绝新增，不静默裁」 | 多连接多页签 |
| D-7 | 默认页签创建路径 | 只覆盖 home，不覆盖命令 overview | `ensureConnectionDefaults` | 命令首开 |
| D-8 | 页签模型轴 | 数据源方言（kafka/redis 分开） | 能力（command/ai/knowledge） | 维护性 |
| D-9 | AI / 查询列表页签 | **未建模** | 建模为 `ai`/`queries` kind | 现状回归 |
| D-10 | 类型表达 | 显式字段（`surface`+`view`+`target`） | `kind` + `state: Record<string, unknown>` | 类型安全 |

D-8/D-10 本质上是同一组取舍的两面，可合并讨论；真正的行为分歧是 D-1 ~ D-7、D-9。

### 2.3 两版各自的论证失实（回到代码核对）

| 结论 | 出处 | 核对结果 |
| --- | --- | --- |
| A：「SQL 正文沿用现有执行文档/查询文档存储」 | A §7.1（:247） | **不成立**。现有 `use-execution-document` 以 `connection.id` 取文档，每连接一份（`use-execution-document.ts:86`）；多 SQL 页签会争用同一文档。A 实际需要新建 per-ticket 文档库。 |
| A：「所有 id 必须包含 connectionId」 | A D-02（:101） | **自相矛盾**。同文 §3.3 的 `sql:<uuid>` 不含连接（:93）。语义上没问题（目标在 `target`），但规则写法前后不一致。 |
| A：AI / 查询列表页签 | A §3.2/§8/§11 | **漏项，静态确认**。现状确有 `ai:<conn>` 与 `queries:<conn>:schema` 工作区页签（`sql/workspace-bindings.tsx:43-44`、`:312-314`、`:430`）；A 的六类没有它们。按 A 实施要么渲染成未知 surface 占位，要么直接丢失。 |
| B：「v3 客户端删投影后不会白屏」 | B §7.4（:287） | **不成立（静态确认代码路径）**。当前 seed 把所有持久化项无条件当 SQL，并解引用 `tab.target.connectionId`（`workbench-shell.tsx:96-100`）；v4 的 home/command/knowledge 记录没有 `target`，会直接抛 TypeError。「旧客户端只认 `kind==='sql'`」说的是保存过滤（`:106-112`），不是 seed。是否真遇到旧 bundle 取决于宿主，**判断不了**，但兼容性论证不成立。 |
| B：「SQL 无绑定 → 关闭不需要确认，因为正文已 500ms 落盘」 | B §6.2（:204） | **不成立，且是数据丢失路径**。关闭把页签从运行时移除，下一次保存只映射当前页签（`workbench-shell.tsx:104-115`），store 也只写当前 `tabs`（`conversation-workbench-store.ts:169`、`:185`）；正文随之从磁盘消失。「已落盘」只在「页签还开着」时成立。 |
| B：「删除连接保留页签就保住了内容」 | B §5（:178） | **只保住空壳**。容器移除后 Nacos/对象草稿随组件销毁，B 自己 §5 也写「草稿不恢复」。保留的页签不可再取内容。 |
| B：「旧数据迁移只有 v1/v2→v3」 | B §2（:46） | **成立**。v3 顶层只有 SQL（`PersistedWorkbenchTab`，`shared/workbench-tabs.ts:11-19`；保存过滤 `workbench-shell.tsx:106-112`）。 |

---

## 3. 必须合并进来的条目（不论以哪版做主干）

| # | 条目 | 依据 / 场景 |
| --- | --- | --- |
| M-1 | 删除 `initialize` 与全局 `configure`，任何挂载不得批量重置页签集合 | 命令首开清空共享数组（`workspace-navigation.ts:36-42`、`:48-51`；`source-workspace.tsx:161-163`）。两版都写了。 |
| M-2 | 页签集合单一所有者、单一写入者；删除 `workbenches[*].queryTabs/activeTabId` 反写 | 磁盘两份真相（`conversation-workbench-store.ts:171-180`；`test/workbench-tabs.test.mjs:149-151`）。两版都写了。 |
| M-3 | Nacos/命令/知识库页签 id 补 `connectionId`；内容按 `target` 渲染而非容器连接 | 现状 Nacos 页签无连接（`nacos/workspace.tsx:32`）、命令固定 id（`source-workspace.tsx:183`）会串页。两版都写了。 |
| M-4 | 只保留一条页签条，删除 `ownerConnectionId` 过滤、`stripFilter`、双层条 | `source-workspace.tsx:128-132`、`workbench-shell.tsx:312-322`、`sql/workspace-bindings.tsx:412-414`。两版都写了。 |
| M-5 | 统一关闭入口 + 每类策略 + 一个对话框 | 四套确认（`workbench-shell.tsx:191-207`、`nacos/workspace.tsx:353`、`object-workspace.tsx:113-118`、`source-workspace.tsx:188-218`）。两版都写了。 |
| M-6 | **默认页签显式补建**：`ensureConnectionDefaults` 只在「该连接无任何页签」时创建 `overview/ai/knowledge`；home 不可关 | A 缺这条会丢「总览」入口（A §9 只覆盖 home）。取 B §9.2。 |
| M-7 | `resolveTabTarget` 三态 + 占位渲染；**禁止 `contexts.current.get(key)!`** | 切到从未选中的连接会解引用 undefined（`workbench-shell.tsx:335`、`:457-460`）。两版都识别。 |
| M-8 | 24 条上限改为「超限拒绝新增 + 分 kind 配额」，不再静默裁剪 | 统一后 24 会裁掉非 SQL 页签（`shared/workbench-tabs.ts:26-27`、`:78-89`）。取 B §7.5。 |
| M-9 | 删除连接：先对目标连接下的脏页签走统一 `closePlan`，再删除纯路由页签；SQL 保留 missing | 现状删连接不清页签（store `:160-191`），且 Nacos 草稿会随容器销毁。取 A D-11 + 补确认步骤。 |
| M-10 | SQL 正文与 **dirty 一起落盘**；页签记录用按 kind 判别的联合类型，不用 `Record<string, unknown>` | 现状 dirty 不落盘导致「看起来已保存」（盘点 §2.7 :169；`sql-workspace-tab.tsx:192-198`）。取 B 的 dirty 落盘 + A 的类型化。 |
| M-11 | 把 `ai`、`queries` 纳入统一模型与删除/恢复规则 | 现状确有这两类工作区页签（`sql/workspace-bindings.tsx:43-44`、`:312-314`）；A 漏项。 |
| M-12 | 关页签保留命令正文/知识库草稿（会话级缓存），且缓存淘汰必须延续「脏草稿钉住」规则 | 现状草稿挂在内容层之上，关页签不丢（盘点 §6.5 :399-401；`source-workspace.tsx:183`、`:208`）；淘汰已按 `pending/dirty` 钉住（`retained-workspace.tsx:41`）。任何人重写都要保留。 |

---

## 4. 过度设计（可以砍）

| # | 条目 | 为什么可以砍 |
| --- | --- | --- |
| O-1 | A 的独立 `ResultStore`（结果/执行记录引用按工单存，A §3.4） | 现状结果本就不落盘，已有 pane memory + `executionId` 补取（盘点 §3.2/§9.6）。再引入一个按工单的 store 没有场景收益，只增加一致性负担。 |
| O-2 | A 的「SQL 正文外置到文档层」并声称沿用现有存储 | 现有执行文档是每连接一份（`use-execution-document.ts:86`），不能承载多页签；必须新建 per-ticket 库 + 迁移 + 两阶段写一致性。用户可见收益为零（重启仍需正文）。**首版不做，保留为后续演进目标。** |
| O-3 | B 的多窗口「冲突提示 UI/优先级」设计 | 宿主窗口语义不在仓库（B Q4），当前也无冲突 UI。先做「结构即时保存 + revision + 远端无冲突时整份采纳」，提示留到有实测再定。 |
| O-4 | B 描述符里的 `retargetable`、`listByConnection`、`persist(tab)` | 都可由 `kind`/本地 filter 推导，不需要成为描述符方法；属提前抽象。 |
| O-5 | A 把「kafka / redis」拆成两个 surface（每类再复制 ai/knowledge 视图） | 同一个 AI 页签在 Kafka/Redis 下变成两个类型，渲染器与关闭策略要重复。用 B 的「能力 kind + 方言分派」更省。**但保留按方言选渲染器**。 |
| O-6 | 两版都提到的「分 kind 配额具体数值」 | 数值需实测文件体积与保活内存，现在拍板就是猜。先定「拒绝新增、不静默裁」，数值留待压测。 |
| O-7 | B 新增 `ConnectionHost` 作为独立抽象 | 方向对（承载目录与草稿），但不必首版就做成新组件；可先把现有 `RetainedWorkspaces` 的 scope 从连接改为页签、把草稿缓存上移即可，避免一次性新框架。 |

---

## 5. 裁决

### 5.1 结论

**以 B 为主干（唯一管家 + 连接即属性 + 一条页签条 + 一套关闭 + 一份持久化），用 A 补三处行为、两处类型化与验收。**

理由全部来自场景，不来自偏好：

| 场景 | A | B | 谁更对 |
| --- | --- | --- | --- |
| 切连接 | 不动 active，符合现状 R-3 | 抢焦点到 home，丢上下文 | **A** |
| 断连重连 | 成立 | 成立且更细 | 平 |
| 多窗口 | 待定，继承静默覆盖 | 有策略（仍不完整） | **B** |
| 重启恢复 | dirty 不落盘，缺陷未闭合；文档层论证失实 | dirty 落盘，闭合 | **B** |
| 删除连接 | 规则干净，但缺确认与 ai/queries | 一律保留，制造死页签 | **A（补确认）** |
| 命令首次打开 | 删 initialize 后「总览」无入口 | `ensureConnectionDefaults` 闭合 | **B** |

再加两条不计入场景但会直接影响交付的：
- **覆盖完整度**：B 建了 `ai`/`queries`，A 漏了 → 按 A 做会回归现状功能（静态确认）。
- **实施可落地性**：B 有分阶段计划与每阶段 pass/fail（B §10-§11）；A 只有目标态与验收断言，没有迁移顺序。

B 赢 4 个场景 + 2 个交付维度，A 赢 2 个场景。**主干选 B。**

### 5.2 从 A 必须补进 B 的五条

| # | 补丁 | 覆盖 B 的哪条 |
| --- | --- | --- |
| P-1 | 切连接只改「当前浏览连接」，**不激活 home、不改 `activeTabId`**；home 只在该连接没有任何页签时补建 | 改掉 B §5 矩阵「激活该连接 home」（B :173） |
| P-2 | 删除连接：**先统一 closePlan 确认脏页签，再删除 object/home/nacos/kafka/redis/knowledge 及 ai/queries**；SQL 保留 missing | 改掉 B §5「一律保留」（B :178） |
| P-3 | **未绑定 SQL 页签也走放弃确认**（B 的 `none` 是数据丢失路径） | 改掉 B §6.2（B :204） |
| P-4 | 页签记录用**按 kind 判别的联合类型**（`sql` 带正文与 target，`object` 带 view，`nacos` 带 namespace/group/dataId/view…），不用 `Record<string, unknown>` | 改掉 B §3.2 的 `state` |
| P-5 | 把 A 的 **V-1~V-9 验收断言**并入 B 的测试计划（尤其 V-2 命令首开不重置、V-6 磁盘只有一份、V-9 删连接规则） | 补 B §11 |

### 5.3 实施顺序（B 的阶段 + A 的补丁）

1. **模型与迁移**：v4 单份 `tabs`、按 kind 判别类型、`ensure`/`open`/`close`/`patch` 纯函数；删除投影并改测试断言。完成判据：迁移测试 + `workbenches.*.queryTabs === undefined` + 构建退出码 0。
2. **管家与一条页签条**：`TabManager` 接管；删除 `initialize/configure`；先迁 SQL + home；补 `ensureConnectionDefaults`。完成判据：混合工作区「先开 SQL 再首开 Kafka」用例（对应 A V-2 / B R-1）。
3. **连接宿主化**：逐页签渲染，去掉 `contexts.current.get(key)!`；删除连接按 P-2 处理。完成判据：从未选中连接/删除连接两条用例（A V-3 / B R-2 / V-9）。
4. **对象 / queries / ai**：view/dirty 上报，统一确认。
5. **命令（Kafka/Redis）**：id 加连接、默认集合走 ensure、会话缓存保留草稿并按 `pending/dirty` 钉住。
6. **Nacos**：id 加连接、dirty 上报、视图持久化。
7. **知识库**：两种连接两种渲染器；不默认打开。
8. **收口**：grep 清单、四闸门（构建/lint/测试/安全扫描）。

---

## 6. 判断不了 / 未覆盖

| # | 项 | 原因 |
| --- | --- | --- |
| U-1 | 命令首开真的把 SQL 页签落盘清空 | 调用链 **静态确认**，但无实机复现（盘点 §9.1 同样标注）。 |
| U-2 | `home` 在生产外部导航下从不被创建，界面表现为空白 | 创建路径缺失 **静态确认**（`source-workspace.tsx:110-113` 只 configure；`workspace-bindings.tsx:224-231` 只 setActive）。空白的具体表现 **未实机**。 |
| U-3 | 多窗口的实际并发与宿主行为 | 窗口生命周期不在本仓库；B Q4、A T-5 都承认。`NOT_RUN`。 |
| U-4 | 24 条裁剪在运行时是否立即回灌 | 只读代码无法确认；A T-6/B §7.5 都留待实测。 |
| U-5 | 淘汰后各数据源用 `executionId` 补取结果的覆盖率 | 盘点 §9.6 明确未逐一验证。 |
| U-6 | 旧客户端是否仍可能加载 | 代码路径已静态证伪 B 的兼容性结论；是否真触发取决于宿主发布方式，**判断不了**。 |
| U-7 | 产品口径：SQL 侧是否需要独立知识库页签；home 是否允许关闭；页签上限数值 | 缺产品裁决（A T-1/T-4/T-6，B Q1/Q8/Q10）。 |

## 7. 附：两版与现状的一页对照

| 事项 | 现状（代码） | A | B |
| --- | --- | --- | --- |
| 页签集合 | 一个共享数组，两种消费 | 一个 `TabStore` | 一个 `TabManager` |
| 页签条 | 外层 SQL + 内层连接两层 | 一条 | 一条 |
| 内容定位 | 活跃 SQL 页签 owner，其余回落左树；容器上下文 | 按 `ticket.target` | 按 `tab.target` |
| 初始化 | SQL 不 init；命令无条件 init；Nacos 不 init | 删除 init，缺默认创建 | 删除 init + `ensureConnectionDefaults` |
| 关闭确认 | 四套，且受全局 config 覆盖 | 一条管线 + 登记表 | 一条管线 + 描述符策略 |
| 持久化 | 只有 SQL 落盘；另有 `queryTabs` 反写 | 六类工单，正文外置（未落地） | 八类记录，正文按 kind 存 |
| 脏态 | 各源各自维护，不落盘 | 登记表，不落盘 | 页签字段，SQL 落盘 |
| 删除连接 | SQL 留 missing，其余残留不可达 | 只留 SQL | 全部留 missing |
| 命令首开 | 重置共享数组（静态确认） | 不重置，但无「总览」入口 | 不重置 + 幂等补建 |
| 多窗口 | `tabSeeded` 一次 + 整份覆盖 | 待定 | revision + 后写者胜 |
| AI / queries | 独立工作区页签 | **未建模** | 建模 |
