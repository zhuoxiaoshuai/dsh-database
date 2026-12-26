# 页签条：钉住、单入口、平均压缩

日期：2026-12-03
范围：`src/client/workspace/parts/layout/workspace-tabs.tsx`、`src/client/workspace/shell/workbench-shell.tsx`、`src/client/workspace/source/source-workspace.tsx`、`src/client/styles/m06-01.css`、`m09-16.css`

## 一、需求

1. **对象、AI 钉在最左**：查询页签多到要横向滚动时，这两个常驻页签留在原地，不跟着滚走（Navicat 式）。
2. **新建入口只留一个动作**：点页签条左侧的「＋」直接新建，不再弹菜单；经验库、AI、命令台、配置管理、服务发现、操作记录从菜单里移除。
3. **右键新建与「＋」同源**：同一份实现、同一套命名、同样带上目标库；顺手修掉右键建完右侧内容区空白。
4. **溢出先压缩**：查询页签放不下时按比例平均缩小，压到「一屏放得下 10 个」为止；超过 10 个才出现左右箭头翻动。

## 二、改动前的三处结构性问题

| 现象 | 根因 |
| --- | --- |
| AI 不固定第二 | AI 混在 `ownedStrip` 里按 `workbenchTabs.tabs` 的插入顺序出条；先建的查询会排在它前面 |
| 对象/AI 会被滚走 | 二者与查询同处一个 `overflow-x:auto` 的 `.db-query-tabs`，滚动发生在整条上 |
| 页签压不动 | `.db-query-tab{flex-shrink:0}`，宽度只增不减，放不下只能滚 |
| 右键建完内容区空白 | `openQueryFor` 取 `target.workbench?.schema`；该连接从未点开过时为空，`SqlWorkspaceTab` 拿不到库，编辑器不出 |

## 三、实现

### 3.1 页签条分两区（钉住 + 滚动）

```
.db-task-strip
├── .db-task-actions.is-new        ← ＋（单动作时直接执行）
├── .db-query-tabs  [role=tablist] ← 键盘导航与语义留在这里
│   ├── .db-tab-pinned   [presentation]  对象、AI：flex:none，不滚动
│   └── .db-tab-scroller [presentation]  查询/详情：overflow-x:auto
├── .db-task-actions.is-scroll     ← 溢出时出现 ‹ ›
└── .db-task-actions               ← 溢出时出现的任务列表下拉（保留）
```

- `WorkspaceTab` 增加 `pinned?: boolean`，由 `workbench-shell` 标记对象与 AI。
- 溢出测量挂在 `.db-tab-scroller` 上，不再量整条；键盘循环与方向键仍从 `.db-query-tabs` 取全部 `[role=tab]`，DOM 顺序即「对象、AI、查询」。
- 激活页签换到视口外时，只调整滚动区自己的 `scrollLeft`（不用 `scrollIntoView`，它会连带滚动祖先容器）。

### 3.2 平均压缩的像素依据

```css
.db-tab-scroller{flex:1 1 0;min-width:0;overflow-x:auto}
.db-tab-scroller>.db-query-tab{flex:0 1 auto;min-width:calc((100% - 18px) / 10)}
```

- `flex-basis:0` 让滚动区宽度完全由剩余空间决定，子项的百分比 `min-width` 才有确定基准（否则会与内容宽度互相依赖）。
- `18px` = 9 个 gap × 2px。`min-width` 在规范上优先于 `max-width`，`m09-02` 的 240px 上限不会挡住压缩。
- 数量 ≤ 10 且总宽超容器 → 按 flex-shrink 比例均匀收缩，不低于该下限，**不出现滚动**；第 11 个开始总宽超过容器 → 出滚动 → 出箭头。
- 同步给 `button[role=tab]` 补 `min-width:0`、给关闭按钮补 `flex:none`，否则内容宽度会把页签撑住，压不下去。

### 3.3 新建入口单一实现

`workbench-shell` 里把「建查询页签」收敛成一个函数：

```
createQueryTab(target, targetSchema, sqlText)   ← 唯一实现，命名走 nextQueryTabName
├── openQuery()       → 「＋」：库取当前连接控制器
└── openQueryFor(id)  → 右键：先 pickConnection，再解析该连接的库
```

右键的库解析顺序：`controllers[id].schema` → `target.workbench.schema` → 目录缓存里的默认库（`pickDefaultSchema`，按方言规则选）。目录还没加载过时先拉一级库列表再决定，从根上消掉「建完是空白」。

命令源（Kafka / Redis）走 `openCommandTab`：右键与「＋」都开同一个命令页，不再错误地建出 SQL 页签。

`newTaskActions` 收敛为 0~1 项：SQL → 新建查询、Kafka → 新建查询、Redis → 新建命令台、Nacos → 无（配置管理/服务发现走左树分类根，操作记录在对象页签内已有入口）。

### 3.4 清掉的冗余

- `SourcePages.hideTabs`、`stripTab`、`taskActions` 与 `CommandWorkspaceProps.stripTab`、`shellTaskActions`：内层页签条删除后已无生产者与消费者。
- `describeOwnedTab` 里的 AI 分支与 `closable !== 'objects'` 判断：AI 已由 `stripTabs` 单独拼装，走到该函数的只剩可关闭的服务页签。
- `openTab('knowledge')`、`switchNacos`：随菜单项一起移除。
- 验收脚本里 14 处「点＋ → 点菜单项」的第二步，以及相应的过时注释。

## 四、实测证据

夹具：两个 live 连接（app-mysql 有 1 个持久化查询，other-mysql 无），视口 1100×860，滚动区 741px。

| 场景 | 页签顺序 | 每签宽度 | 溢出 | 箭头 |
| --- | --- | --- | --- | --- |
| 初始 | `objects, ai, sql, sql` | 174.4 / 182.5 | 否 | 无 |
| 查到 10 个 | 对象、AI + 10 查询 | 72.3（= `(741-18)/10`） | 否 | 无 |
| 查到 13 个 | 对象、AI + 13 查询 | 64.1（= `(659-18)/10`） | 是 | ‹ 可用 / › 禁用（已在末尾） |
| 点 ‹ 之后 | 同上 | 64.1 | 是 | ‹ 禁用 / › 可用 |

- 钉住区 left 全程保持 `[254, 254, 309]`，滚动前后不变。
- 右键 other-mysql → 新建查询：页签头 `other 12 · other-mysql · app`，`hasEditor: true`，`pageerror` 为空。
- `npm run verify:m09`：`failed=0`（34 条），其中 F1/F12/F14 已改为「点＋直达、断言不出现菜单」。

## 五、遗留

- 出现箭头的瞬间滚动区变窄约 82px（两个箭头 + 任务列表按钮），每签宽度会有一次跳动（72.3 → 64.1）。若要做成无跳动，需要把箭头改为叠加在滚动区边缘。
- `hidden` 状态下（保留挂载的其它连接工作区）不重复测量，切回可见时重测，属预期。
- `style:owner` 的 `foreign-file` 仍会报工作区其它未提交文件，与本轮改动无关；本轮触及的文件均在校验白名单内。

## 六、查询页签统一成一个壳（同日追加）

### 需求

SQL 的查询页签形态是对的，Kafka / Redis 各有一套，要合并成同一个壳：同样的新建、命名、关闭、跨连接常驻，只有内容组件不同。

### 改法

| 维度 | 改前 | 改后 |
| --- | --- | --- |
| id | SQL `sql:${uuid}`；命令源 `query:${connectionId}`（单例） | 全部 `query:${uuid}`，一次新建一个 |
| kind | `sql` / `query` 两套描述分支 | 描述、归属、跨连接常驻合并成一条判断，kind 只决定内容渲染 |
| 命名 | SQL `连接名 N`；命令源固定「查询」/「命令台」 | 全部 `nextQueryTabName(连接名, 序号)` |
| 描述 | SQL `名字 · 连接名 · 库`；命令源只有固定文案 | 全部 `名字 · 连接名(· 库)` |
| 新建入口 | `createQueryTab` + 独立的 `openCommandTab` | 只有 `createQueryTab`，命令源传空库 |
| 页签文本 | 命令源用组件级 `queryText`，一个连接只能一份 | 存在页签自己的 `text` 上，同一连接可开多个，各自独立 |
| 结果缓存 | `command:${executionContextKey}`，多页签会串 | `command:${tabId}` |

- `object-list.ts`：`queryTabId(connectionId)` → `newQueryTabId()`（每次随机）。
- `workbench-shell.tsx`：`createQueryTab` 按 family 决定 `kind`（`sql` / `query`），命令源传空库；`describeOwnedTab`、`ownedStrip`、`activeSqlTab` 都把两种 kind 当同一种「查询页签」；`newTaskActions` 只剩「新建查询」（Nacos 除外）。
- `source-workspace.tsx`：`CommandWorkspace` 删掉单例 `queryId`/`queryText`/`queryReset`，改为 `openCommandQuery` 新建页签 + `patchQueryText` 把文本写回页签；`DefaultManualQuery` 增加 `memoryKey`，按页签隔离结果缓存。
- `correctActiveTab` 放行条件从 `kind === 'sql'` 扩到 `sql | query`，避免切连接把命令台抢走。

### 宽度（同批修正）

- `.db-task-label` 的 `max-width` 180 → 360，`.db-task-strip .db-query-tab` 240 → 420。
- 改前：页签名和连接名挤在 180px 里，页签只有一两个时也在截断。改后 1~5 个页签完整显示，总宽超出容器才开始压缩，压到十等分下限再出箭头。

### 实测

夹具：mysql（1 个持久化查询）+ redis + kafka，视口 1100×860。

| 场景 | 页签 | 宽度 | 截断 |
| --- | --- | --- | --- |
| 初始 | 对象 53 / AI 40 / 查询 1 | 174.4 | 否 |
| SQL 建到 3 个 | app 1、app 2 | 170.6 | 否 |
| Redis 建 2 个 | `redis 3 · redis-live`、`redis 4 · redis-live`（kind=query） | 128.2 | 否（8 个时是） |
| Kafka 建 1 个 | `kafka 5 · kafka-live` | 112.1 | 否（8 个时是） |

Redis / Kafka 的编辑器均正常渲染，`pageerror` 为空；`verify:m09` 仍 `failed=0`（34 条）。

### 这批的遗留

- 序号是全局递增（`redis 3` 是 redis 连接上第一个查询），与 SQL 原有口径一致，不按连接从 1 重排。
- 「经验库」页签的入口在上一轮随菜单一起移除，`installed-redis.mjs` 里还有一步点「经验库」页签，需要等「经验库并入对象页签『查询』分类」做完后一起改。
- `queryTabLabel` 只作为页签没有 `name` 时的兜底文案保留。

## 七、宽度分配改为水填法（2026-12-25）

原「平均压缩」会把短名称页签一起压窄；现改为只压缩长页签、短页签保持完整，10 个以内不出现滚动，超过 10 个才回退滚动。详见 `docs/tab-strip-width-allocation-2026-12-25.md`。

