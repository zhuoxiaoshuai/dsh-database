# 页签两处缺陷修复的对抗评审

评审日期：2026-12-02
评审性质：只读评审。未修改当前工作区源码；所有会改文件的验证都在系统临时目录副本中完成并已清理。

## 1. 评审对象与基线

- 分支 / HEAD：`cleanup/d0-redundancy` / `bace136`（工作树含大量未提交改动）。
- 评审对象（均对应工作树未提交内容，不代表已提交版本）：
  - [source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L83-L113)：外部持有时不再 `initialize`，命令型工作区只补缺失默认项。
  - [source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L161-L173)：命令工作区的 `useLayoutEffect` 分支。
  - [workbench-shell.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/shell/workbench-shell.tsx#L333-L351)：按活跃页签目标按需 `buildContext`。
  - [workbench-shell.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/shell/workbench-shell.tsx#L465-L474)：目标连接不存在时的渲染分支。
  - [tab-regressions.test.mjs](file:///g:/ai/DSH/dsh-database/test/tab-regressions.test.mjs)：四条新增用例。
- 不在本轮范围：同批共享页签重构的其余部分（左侧树、目录桥、持久化）、真实浏览器 / 真实数据库 / 安装版宿主。

## 2. 逐问回答（先给结论）

| 问题 | 结论 |
| --- | --- |
| 1. 根因是否修对 | 路径 A（命令工作区）改掉了“整表替换”的根因，但补建与工作台的 seed 存在先后竞争，且组合型数据源被一并取消初始化却没有替代通道。路径 B（工作台上下文）对“存在但从未选中”的连接是根因修复；对“连接已删除”只是避免了崩溃，声称的占位在真实容器里不可达。 |
| 2a. 补建会不会重复创建 | 当前实现不会（函数式 `setTabs` + 按 id 去重，effect 依赖稳定，StrictMode 双跑也安全）；但测试没有任何用例能发现去重被删掉。 |
| 2b. 会不会改页签顺序 / 抢活动页签 | 实现只尾部追加、不改既有顺序；`setActive(current => current || 'overview')` 不会抢走已有活动页签。两项都未被测试锁住（改坏仍绿）。 |
| 2c. 外部导航与自持页签边界 | 名义边界是 `props.navigation` 是否存在；实际上 `StandardSourceMount` 永远传入 navigation（`context.navigation ?? localNavigation`），所以生产里 `externalNavigation` 恒为真，自持分支与 `initialize` 路径不可达。测试 2 测的是生产不可达的配置。 |
| 2d. 命令工作区自增页签是否覆盖共享页签 | `open()` 只追加并激活，不替换共享集合，不覆盖。但它写入的是无归属的全局 id（`overview/ai/knowledge/query`），会泄漏到 SQL 工作区的页签条（见 F-4）。 |
| 2e. 连接删除后的占位能否随连接恢复 | 上下文和保留面板都按连接 id 重建，SQL 正文在页签记录里，能恢复；命令台草稿存在面板内存里，面板被裁剪后丢失。无测试覆盖。 |
| 3. 四条测试能否守住 | 7 个变异中 5 个能变红；「允许重复追加」「前插改变顺序」两个变异仍然全绿，属于“改坏不红”的用例。第 4 条测试断言的分支在真实容器里根本不会被调用。 |
| 4. 漏测的失败路径 | 见第 5 节：seed 覆盖、缺失→恢复、去重/顺序、真实 `RetainedWorkspaces` 集成、非 SQL 孤儿页签、多个命令连接的全局 id 冲突、组合型数据源初始页签。 |

## 3. 发现

### F-1（B / 严重程度 2 / 静态确认）命令默认页签的补建会被工作台的 seed 覆盖

位置与调用链：
- [workbench-shell.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/shell/workbench-shell.tsx#L93-L103) 的 `useEffect` 在首次拿到 `persistedTabs` 时执行 `workbenchTabs.setTabs(restored)`，是整表替换。
- [source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L165-L173) 的 `useLayoutEffect` 在挂载时只补 `overview/ai/knowledge`，依赖数组不含页签集合。

触发条件：首次挂载时 `tabs` prop 已定义（加载快照会同时写入 `connections` 与页签），且初始可见范围是命令型连接（无活动 SQL 页签，或活动页签属该连接）。此时子组件的 layout effect 先跑并追加默认项，父组件的 passive effect 后跑并把集合整体换回持久化页签；补建 effect 依赖不变，不会重跑。

实际影响：如果持久化集合里没有该命令连接的页签，`总览/AI 查询/经验库` 会被抹掉，命令工作区可能没有可显示页签。该路径与本轮“只补缺失项”的目标直接相关，测试的假 navigation 没有 seed 行为，所以测不到。

证据等级：静态确认（React 子先父后、layout 先于 passive 的提交语义 + 代码依赖数组）；真机未运行。

最小修复方向：把“首次恢复”和“补建”统一到唯一入口，例如恢复完成后由 TabManager 对每个连接执行一次 `ensure(defaults)`，或让补建 effect 订阅页签集合变化并做幂等补齐。验证方式：构造 `persistedTabs` + 初始活动为命令连接的挂载用例，断言 seed 后默认项仍存在。

回滚边界：只涉及恢复与补建的先后顺序，不改变页签持久化格式。

### F-2（B / 严重程度 4 / 已复现）缺失连接的“内容区占位”分支在真实容器里不可达

位置与调用链：
- [retained-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/parts/retained-workspace.tsx#L29-L45)：`scope` 记录建立后，先按 `knownIds` 删除不存在连接的记录（第 35 行），再遍历 `records` 调 `render`（第 45 行）。
- [workbench-shell.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/shell/workbench-shell.tsx#L465-L474)：`knownIds` 只来自 `connections`，缺失的 `scope` 必然不在其中；`render` 里的占位分支因此不会被调用。

触发条件：活跃 SQL 页签指向已删除连接，`visibleScope` 等于该已删除 id。

实际影响：不会崩溃（这点成立），但内容区不会有 `render` 返回的占位。用户能看到的兜底是页签条上方的 `targetIssue` 提示（[workbench-shell.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/shell/workbench-shell.tsx#L453-L461)），且只对 `kind === 'sql'` 计算。若活跃页签是对象 / AI 等非 SQL 页签且归属连接被删，既无 `targetIssue` 也无内容区占位。

证据等级：已复现（临时副本探针：`scope='gone'`、`knownIds=['A']` 时 `render` 调用 0 次；`knownIds` 含 `'gone'` 时才调用 1 次）。

最小修复方向：二选一——删除不可达的 `render` 占位分支，仅保留外层 `targetIssue`；或让 `RetainedWorkspaces` 对“当前 scope 即使不在 knownIds 也保留一帧”并有集成测试。不要继续用 stub 掉容器的用例证明该分支。

验证方式：用真实 `RetainedWorkspaces` 渲染缺失 scope，断言可见文案；同时覆盖非 SQL 孤儿页签。

回滚边界：`retained-workspace.tsx` 是已提交文件，改动它属于行为修改，应与本修复分开批准。

### F-3（B / 严重程度 2 / 已复现）组合型工作区在外部模式不再初始化，初始页签丢失

位置与调用链：
- [source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L98-L113)：`ComposedWorkspace` 在外部模式下走 `ExternalComposedWorkspace`，只 `configure(pages)`，不再调用 `useNavigationConfiguration` / `initialize`。
- [workspace-sources.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace-sources.tsx#L38-L43)：`StandardSourceMount` 永远传 `navigation`，所以组合型工作区生产环境恒走外部模式。
- [workspace-bindings.tsx](file:///g:/ai/DSH/dsh-database/src/client/sql/workspace-bindings.tsx#L84-L90) 的 SQL `home:<connectionId>`、[nacos/workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/nacos/workspace.tsx#L351-L352) 的 `home` 都只存在于 `initialItems`。
- Nacos 的任务按钮还会 `navigation.setActive('home')`（[nacos/workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/nacos/workspace.tsx#L352)），但导航里没有 `home` 页签。

实际影响：`initialItems` 不会进入共享导航，SQL 的 `home` / Nacos 的 `home` 页签缺失；Nacos 的“配置管理 / 服务发现”按钮会把 active 设成一个不存在的页签。命令型数据源因为单独写了“补缺失项”，反而没有这个问题，说明两条路径的边界处理不一致。

证据等级：已复现（临时副本探针，同一份 `pages`：`External` 路径 `initializeCalls=0, tabs=[]`；`Local` 路径 `initializeCalls=1, tabs=['home:mysql-1'], active='home:mysql-1'`）。

最小修复方向：外部模式也需要一个幂等的 `ensure(initialItems)`，与命令工作区共用同一套按连接补建逻辑，并对页签 id 做连接级命名空间；或者明确产品不再需要 home 页签并删掉相关入口。需要产品确认后二选一。

验证方式：分别为 SQL、Nacos 构造外部导航挂载用例，断言初始页签存在且 active 可落到该页签。

回滚边界：只影响初始页签补齐，不改动 SQL 页签的持久化。

### F-4（B / 严重程度 3 / 静态确认）命令默认页签没有归属，会泄漏到 SQL 工作区的页签条

位置与调用链：
- 命令默认项由 [default-tabs.ts](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/default-tabs.ts#L9-L13) 生成，补建时是裸 `{ id }`，没有 `ownerConnectionId`（[source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L168-L171)）。
- [source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L128-L136) 的 `ownedTabs` 把“无归属”页签视为所有连接共有。
- SQL 的 `stripFilter` 只排除 `kind === 'sql'`（[workspace-bindings.tsx](file:///g:/ai/DSH/dsh-database/src/client/sql/workspace-bindings.tsx#L413)），无 `kind` 的命令页签会被保留；`describe` 对未知 kind 落到 `查询 · ${tab.schema}`（[workspace-bindings.tsx](file:///g:/ai/DSH/dsh-database/src/client/sql/workspace-bindings.tsx#L415-L425)）。

触发条件：任一命令型连接的工作区先挂载并补入默认项，随后查看 SQL 连接的工作区。

实际影响：SQL 工作区的页签条会出现 `查询 · undefined` 之类的幻影页签，点击后内容区为空；多个命令连接还共用同一组 id。此问题不是“补缺失项”这一步新造出来的（旧的整体初始化同样写入无归属 id），但共享导航模型下仍然存在，且没有测试。

证据等级：静态确认（过滤与描述分支完整可读，未在浏览器复现）。

最小修复方向：给命令页签加显式 `kind` 与 `ownerConnectionId`（或按连接命名空间化 id），SQL 的 `stripFilter` 只保留本连接的对象 / 查询列表 / AI 页签。

验证方式：两个不同方言连接同时挂载，断言 SQL 条里不出现命令页签；命令连接之间互不串页签。

回滚边界：只影响页签条过滤，不影响 SQL 页签存储。

### F-5（Q / 严重程度 5 / 静态确认）自持页签分支已成为不可达代码，测试 2 测的是假路径

位置与调用链：
- [workspace-sources.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace-sources.tsx#L38-L43) 的 `navigation = context.navigation ?? localNavigation` 保证永远有值。
- [source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L83-L91)：只要有 `navigation` 就走 `externalNavigation`，`LocalSourceWorkspace` 与 `LocalComposedWorkspace` 不再被执行。
- [tab-regressions.test.mjs](file:///g:/ai/DSH/dsh-database/test/tab-regressions.test.mjs#L163-L172) 直接以 `externalNavigation=false` 调 `CommandWorkspace`，生产中不存在这种挂载。

实际影响：`useNavigationConfiguration` 与 `initialize` 成为死路径；如果以后有人在真实挂载里删掉 `navigation`，行为会从“初始化”变为“追加”，但现有测试不会红。也说明“自持 vs 外部”的边界不是由页签所有权决定的，而是由“是否传了 prop”决定。

证据等级：静态确认（`StandardSourceMount` 是 `SourceWorkspace` 的唯一调用点）。

最小修复方向：把边界改成显式的 `ownsNavigation`（或删除自持回退），并让测试从 `StandardSourceMount` 这一层进入，而不是直接调内部组件。属于 R/Q 类，建议单独处理，不与缺陷混批。

### F-6（B / 严重程度 4 / 静态确认）缺失连接恢复时命令台草稿会丢

位置与调用链：`contexts` 在连接消失时删除（[workbench-shell.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/shell/workbench-shell.tsx#L334)），`RetainedWorkspaces` 也删除该连接的面板记录（[retained-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/parts/retained-workspace.tsx#L35)）。SQL 正文在 `tab.sql` 里，可恢复；命令台输入存在面板 `memory`（[source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L174-L177)）。

触发条件：命令连接被删除后又以同 id 恢复（或连接 id 短暂不在 `connections` 里）。

实际影响：结构能恢复（上下文重建、面板重建），但命令台未提交的输入丢失；没有测试覆盖“删除 → 恢复”。

证据等级：静态确认（恢复路径可读，但未真机运行）。

最小修复方向：如果产品要求命令台草稿跨连接删除保留，应把草稿移到按连接保留的存储；否则在文档中明确“删除连接即丢弃命令草稿”。

## 4. 测试有效性：变异矩阵

环境：系统临时目录副本 `D:\dev-cache\temp\review-tabs-20261202-014003`（`src`、`test`、`package.json` 复制，`node_modules` 用 junction 指向原仓库）。基线：`node --test test/tab-regressions.test.mjs test/workbench-tabs.test.mjs` → 15/15 通过。

| 变异 | 改动 | 结果 | 判定 |
| --- | --- | --- | --- |
| M1 | 外部模式改回 `navigation.initialize()` | 测试 1 红 | 守住“不得整表重置” |
| M2 | 去掉缺失过滤，默认项一律追加 | 全绿 | **改坏不红**：没有用例从“已含默认项”的状态开始，重复创建无法被发现 |
| M3 | 缺失项改为前插 | 全绿 | **改坏不红**：外部场景没有顺序断言 |
| M4 | 补建后强制 `setActive('overview')` | 测试 1 红 | 守住“不抢活动页签” |
| M5 | 自持模式 `initialActive` 改成 `ai` | 测试 2 红 | 能守住，但守的是不可达路径（F-5） |
| M6 | 只为当前选中连接建上下文 | 测试 3 红 | 守住“按需建上下文” |
| M7 | 缺失连接返回 `null` | 测试 4 红 | 表面上守住占位，但真实容器不会调用该分支（F-2） |

另外两个探针（均只读源码、临时副本内执行）：
- `RetainedWorkspaces`：`scope='gone'`、`knownIds=['A']` → `render` 调用 `[]`；`knownIds=['A','gone']` → `['gone']`。
- 组合型工作区：`External` → `initializeCalls=0, tabs=[]`；`Local` → `initializeCalls=1, tabs=['home:mysql-1']`。

结论：四条测试能守住“不整表重置、不抢活动页签、按需建上下文、缺失不抛错”，但守不住“去重、顺序、seed 覆盖、恢复、真实容器接线、组合型初始页签”。

## 5. 该测未测的失败路径

1. 首次挂载 seed 覆盖补建（F-1）。
2. 缺失去重：导航已含 `ai` 时再次挂载，不应重复追加；当前无用例。
3. 顺序：外部补建后既有页签的相对顺序；当前无用例。
4. 缺失连接恢复：删除 → 同 id 恢复后内容 / 草稿行为（F-6）。
5. 真实 `RetainedWorkspaces` 集成：测试用 `function RetainedWorkspaces() {}` 替换了容器，导致 F-2 的不可达分支无法暴露。
6. 非 SQL 孤儿页签（对象 / AI）归属连接删除：无 `targetIssue` 也无内容占位。
7. 多个命令连接共享全局 id：互不串页签、SQL 条不出现幻影页签（F-4）。
8. 组合型数据源外部模式的 `initialItems`（SQL `home`、Nacos `home`）与任务按钮 active（F-3）。

## 6. 覆盖台账

| 模块 / 状态 | 覆盖情况 |
| --- | --- |
| 命令工作区：已有共享页签时挂载 | 已审：实现 + 测试 1 + M1/M4 变异 |
| 命令工作区：已含默认项时重复挂载 | 未覆盖：无测试，实现经阅读确认幂等 |
| 命令工作区：自持模式 | 已审：生产不可达（F-5），测试 2 仅覆盖测试路径 |
| 命令工作区：与工作台 seed 并发 | 未运行：静态确认存在覆盖（F-1） |
| 工作台：活跃页签指向存在但未选中的连接 | 已审：测试 3 + M6 |
| 工作台：活跃页签指向已删除连接 | 已审：测试 4 表面通过，真实容器分支不可达（F-2） |
| 工作台：连接删除后恢复 | 未覆盖：无测试（F-6） |
| 组合型工作区（SQL / Nacos）外部导航 | 已审：探针确认初始页签不补（F-3） |
| 页签归属与跨连接可见性 | 已审：静态确认泄漏（F-4），未运行 UI |
| 真实浏览器 / 真实数据库 / 安装版宿主 | NOT_RUN |

## 7. 建议顺序

1. 先确认 F-3 的产品口径：外部模式到底要不要补 `initialItems`。这是会直接影响 SQL / Nacos 可用性的行为变化，优先于测试修补。
2. 修 F-1：消除 seed 与补建的竞争；补一条从 `persistedTabs` 进入的挂载用例。
3. 处理 F-2：删掉不可达占位或补真实容器集成用例；两者选一，不要保留“测试绿但代码不执行”的分支。
4. 补 M2/M3 对应的去重与顺序用例，再做一次反向变异确认会红。
5. F-4、F-5、F-6 归入后续小步：F-4 先补归属/命名空间，F-5 单独收敛边界，F-6 先明确产品口径。
