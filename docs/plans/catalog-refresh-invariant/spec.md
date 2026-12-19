# Spec：消除“自动刷新/异常导致的目录重置”

## 0. 交付物与验收（先看这里）

本轮只做两件事：**改代码 + 补测试**，不打包、不 commit，不动 `object-workspace.tsx` / `sql-workspace-tab.tsx` 的表编辑区。

| 验收项 | 判定方式 | 合格线 |
|---|---|---|
| A. 失败不清空 | `test/catalog-refresh-invariant.test.mjs` T4.1/T4.2 | 改前失败、改后通过；快照逐字节不变 |
| B. 无自激刷新 | T4.3（静置 60s 虚拟时钟） | 新增目录请求 = 0 |
| C. 旧代次不越权 | T4.4 | 新代次条目数不变、后续调用可继续成功 |
| D. 空快照不卸载工作台 | T4.5 | 单次空快照保留连接；连续两次才清空 |
| E. 全量回归 | `npm test`、`npm run typecheck` | 均退出码 0，报告通过数 |
| F. 改前/改后证据 | T5 证据脚本输出 | 重置次数 4→0；目录请求 7→1 |

改前基线（本轮先复现再修，脚本落在仓库外临时目录）：同一时钟推进 60s + 5 次重挂载 = 重置（内容消失）**4 次**、目录请求 **7 次**；改后目标：重置 **0 次**、请求 **1 次**（首载）→ 0（静置）。

## 1. 规则（代码必须保证的不变量）

1. 任何自动刷新/重试/补全失败，只允许写 `status='error'` + `error` 文案，**已有 `value` 原样保留**。
2. 有值且非显式 `refresh` 的 `load*` 调用：**直接返回已加载值，不发请求**（不管 `status` 是 ready 还是 error）。
3. 完整列表不允许被分页中间态替换（刷新期间 UI 保持旧完整列表，直到整批成功）。
4. 旧代次调用（过期闭包）只能被拒绝，**不得反向换代、不得删除/拉黑新代次任何条目**。
5. 一次快照异常（空列表）不得导致 `WorkbenchShell` 卸载；连续两次为空才采纳。
6. 允许丢弃缓存仅三种：显式刷新（目标层）、连接从列表移除、DDL/DML 成功后的单表失效。

## 2. 自动刷新入口全量清单（逐条是否重置）

| # | 入口 | 位置 | 现状 | 本轮处置 |
|---|---|---|---|---|
| 1 | 连接树挂载读目录 | `src/client/sql/connection-tree.tsx:147` | 读快照，不重置；失败后重挂载会重发 | 规则 2 兜底 |
| 2 | 库节点展开 | `src/client/schema-tree-node.tsx:64-69` | 不重置 | 同上 |
| 3 | 表统计补全 | `src/client/schema-tree-node.tsx:71-74` | 不重置；≤3 次重试 | 保持 |
| 4 | 表字段/索引展开 | `src/client/table-tree-node.tsx:45-56` | 不重置 | 规则 2 |
| 5 | SQL 页签激活预热 | `src/client/sql-workspace-tab.tsx:576-578` | 不重置 | 规则 2（不改编辑区） |
| 6 | AI 面板预热 | `src/client/ai-collab-pane.tsx:77` | 不重置 | 规则 2 |
| 7 | 补全预热/列预取 | `src/client/sql/completion/source.ts:42,57` | 不重置 | 规则 2/3 |
| 8 | 绑定面板重载 | `src/client/sql/workspace-bindings.tsx:214-225` | 不重置 | 规则 2 |
| 9 | 结果列 schema | `src/client/sql/result-columns.ts:33` | 不重置 | 规则 2 |
| 10 | 表选择器打开 | `src/client/sql-toolbar-schema-table.tsx:34,41` | 不重置 | 规则 2 |
| 11 | 连接搜索补目录 | `src/client/workspace/shell/connection-search.tsx:161,164` | 不重置（quiet） | 规则 2 |
| 12 | 落盘快照 stale 后台刷新 | `src/client/schema/schema-cache.ts:432-447,510,537` | **重置**：失败后每次自动调用重新武装；分页中间态覆盖完整列表 | 规则 2/3 + `refreshFailed` |
| 13 | 载体代次变更 | `src/client/sql/catalog-owner.ts:28` → `schema-cache.ts:598-627` | 不重置（搬值+stale），刷新一次 | 保持 |
| 14 | 轮询 / 窗口聚焦 | `database-workspace.tsx:100-109,134-152,300` | **重置**：空/缺项快照使 `WorkbenchShell` 卸载，`SchemaCache` 整体销毁 | 规则 5 |
| 15 | revision 变更（`#bump`） | `connection-service.ts:649` + 上条 | 触发 14 | 规则 5 |
| 16 | 用户显式刷新 | `workbench-shell.tsx:238-241`、`schema-tree-node.tsx:97,142`、`object-home.tsx:134`、`workspace-bindings.tsx:395,471` | 允许 | 保持（只刷目标层） |
| 17 | DDL/DML 成功失效 | `object-workspace.tsx:313,479` | 允许 | 保持（单表） |
| 18 | 统计/列补全重试 | `schema-cache.ts:243-249,328-338` | 不重置 | 保持 ≤3 次 |
| 19 | 知识库 revision | `connection-tree.tsx:157-175` | 只重载查询列表 | 保持 |
| 20 | 断线重连 | `connection-service.ts:669-687,1374-1450` | 不删目录 | 保持 + 规则 4 |

## 3. 根因（文件 + 行号）

**A. 空/缺项快照卸载整棵工作台 → 缓存销毁**
`database-workspace.tsx:100-109` merge 返回 `[]`；`:300` 依据 `connections.length` 卸载 `WorkbenchShell`；`workbench-shell.tsx:109` 的 `useWorkspaceCatalogs` 生命周期即缓存生命周期。一次异常轮询 = 全量重拉。

**B. 失败后的自动重试永不停止**
`schema-cache.ts:471` 仅 `ready` 才返回缓存 → error+有值仍走网络；`:472` 8s 退避到期即重发；`:510/:537` stale 每次自动调用都重新武装 `#refreshStale`。表现：切页签/展开又转圈又请求。

**C. 分页中间态覆盖完整列表**
`schema-cache.ts:419-424` 无条件写 `value`；`:530-532` 刷新从 offset 0 重新收集 → 250 表先缩到 100 再长回 250。

**D. 旧代次把当前代次当被淘汰**
`schema-cache.ts:127-142` 代次不同即 `#retireGeneration(previous)` 并删除新代次条目；`:384-394` `#retired` 无清除路径 → 新代次被永久拉黑，之后所有加载抛“连接已变化”。

**“连接关闭”文案**来自 `schema-cache.ts:40` 与宿主 `connection-service.ts:932,1253,1405`；宿主 `#dropEntry`（`:669-687`）已保留 `lastConnection`。修复后它只作为错误标记，不再伴随清空。

## 4. 代码改动（精确到函数）

1. `src/client/schema/schema-cache.ts`
   - `#load`：`!options.refresh && previous?.value !== undefined && accepts(previous.value)` → 直接返回。
   - `#publishPartial`：`entry.value !== undefined && entry.partial !== true` → 跳过写值。
   - `LoadState.refreshFailed?`；`#refreshStale` 失败置位并在后续自动调用中跳过；显式刷新成功后由新状态对象自然清除。
   - 新增 `#generationSeq`/`#adoptRank`：`#prune` 对“已知旧序”代次抛 `AbortError` 且零副作用；`adoptGeneration` 拒绝反向换代。
2. `src/client/workspace/shell/database-workspace.tsx`
   - `applySnapshot` merge 分支：空列表第一次忽略、第二次采纳（用 `emptyStreakRef`）。
3. `src/client/sql/catalog-owner.ts`
   - 不改：连接被移除（含空列表）仍是合法失效入口；空快照的风险已在 `mergeSnapshotConnections` 的“两次确认”处拦截，避免重复策略与既有契约冲突。
4. `test/catalog-refresh-invariant.test.mjs`：T4.1–T4.5。

## 5. 稳定态判据（每连接）

- 静置 60s：新增目录请求 0。
- 切页签往返 5 次：新增 0。
- 断线重连：`schemas` 1、每个已展开库 `tables` ⌈行数/100⌉、统计 ⌈表数/100⌉ 批、列 ≤1/表；之后 0。
- 任一失败后：请求 0（直到用户点刷新）。

## 6. 线索复盘：「统计加载中图标消失 → 整棵连接刷新」

统计通道自身**不触碰目录**：`#pumpStats` 失败只写 `#stats` 状态并 `#emit()`（`schema-cache.ts:243-249,328-338`），不调用任何 `invalidate*/load*`；`workspace-bindings.tsx:183` 的缓存命中条件只看 tables 状态，统计失败不会被当作目录失败。

真正的链路是：统计请求往往是载体（worker/连接）异常后**第一个失败**的请求 → 宿主 `#dropEntry` + revive 产生新 generation → 轮询带回新快照 → `catalog-owner.ts:28` → `adoptGeneration` 搬值并标 stale → `SqlConnectionTree` 与 `SchemaTreeNode` 的 effect 依赖 `connection.generation`（`connection-tree.tsx:147`、`schema-tree-node.tsx:64-74`）重新执行 → `#refreshStale` 触发各层刷新。因此该时序由入口 13（载体代次变更）覆盖，属根因 D 的触发面。

本轮在该链路上补了三条约束并加了回归断言：
- 统计批次失败/落定零目录请求（`test/catalog-refresh-invariant.test.mjs` 第 6 例）；
- 代次搬迁后每层只自动刷新一次，失败后不再武装；
- 迟到旧快照不得反向换代。

## 7. 第二项（查询归属）复核

`connection-tree.tsx:189-218` 已无连接级查询节点；`QueriesGroupNode` 只按 `schema` 挂载，未归属历史条目仅计数。回归断言：树中不存在 connection 级查询分支。

## 8. 统计延后（连接性能第 3 项）

### 8.1 改动

1. `src/client/schema/schema-cache.ts`
   - 新增 `STATS_FIRST_SCREEN=24`、`STATS_CHUNK_SIZE=96`、`STATS_CHUNK_POLL_MS=200`、`idleWindow()`（`requestIdleCallback`，退回 200ms 定时）。
   - 新增 `deferTableStats(connection, schema, tables, { first, chunk, idle })`：首屏只排 24 个可见表；上一批全部落定后（200ms 轮询）再排下一批 96 个；返回取消函数，取消只停后续分批，已入队批次继续完成，不留永久 loading。
   - `loadTableStats` 新增 `force`：点错误图标重试时绕过 8s 退避，已成功/在飞的行不动。
2. `src/client/schema-tree-node.tsx`、`src/client/object-home.tsx`：统计 effect 由 `loadTableStats(全量)` 改为 `deferTableStats`。
3. `src/client/table-tree-node.tsx`：统计失败渲染 `!` 错误图标（`role=button`、键盘可达、title 带错误文案），点击仅对该表 `loadTableStats(..., {priority:true, force:true})`，不触目录。
4. 行为约束不变：统计失败只写 `#stats` 错误态；最多 3 次尝试后停止；任何失败不得清空已渲染目录。

### 8.2 改前/改后实测（500 表，桩桥 50ms 往返 ≈ 真机 p50）

| 指标 | 改前（列表一到即全量统计） | 改后（统计延后） |
| --- | --- | --- |
| 首帧（表名可见）语句 | 2（SHOW DATABASES + 首页） | 2 |
| 首屏窗口内统计语句 | 5（100 表/批，500 表全量排队） | 0 |
| 首屏首帧 + 统计合计 | 7 ≈ 目标 6 | 2 |
| 表列表齐全时累计语句 | 11（6 目录 + 5 统计） | 6（6 目录 + 0 统计） |
| 列表齐全时处于 loading 的表 | 400（其余已完成/在飞） | 24 |
| 统计语句序列 | 100×5 | 24, 96, 96, 96, 96, 92 |
| 首屏耗时（到 500 行齐全） | 361.9 ms | 371.5 ms |
| 统计全部落定 | 1367.6 ms | 1627.7 ms |

结论：首屏统计语句 5 → 0，首屏合计 7 → 2；统计总量不变但整体后移并分批，首屏耗时无回退。

> **统计口径（2026-11 校准）**：本节所有「目录语句」指**客户端发起的 catalog 请求次数**，500 表场景为 6 次；不是宿主真实执行的 SQL 条数。宿主侧约 3 条 SQL：`SHOW DATABASES`、能力探测、表清单。`table-stats` 请求单独计数。两组数字口径不同，不可互换或相加当作 SQL 总数。

### 8.3 图标语义

成功才停（显示行数）；失败保留 `!` 错误态直到用户点击重试或连接换代；不再出现「图标突然消失 → 整棵刷新」的联动（统计通道零目录请求，见 §6）。

### 8.4 视口优先（统计补全）

- `SchemaCache.prioritizeTableStats(connection, schema, tables)`：可见行上报后 60ms 合并窗口聚成一条统计语句，以 `priority` 插到空闲批次前面；同一窗口内逐行回调不会一行一条。
- `table-tree-node.tsx`：表名 span 挂共享 `IntersectionObserver`（整棵树一个观察者、`rootMargin: 64px`），行进入视口即上报；卸载时注销。
- 未进入视口的表仍由 `deferTableStats` 按列表序空闲批次补；已就绪的行会被批次跳过，不重复统计。
- 失败语义不变：单表最多 3 次 → `error` 可重试图标；统计通道零目录请求；静置 60s 新增目录请求 0。

改前（列表序前 24）与改后（视口优先）实测，500 表、50ms 往返、初始视口 0–29、`tablesReady+100ms` 滚动到 200–229：

| 指标 | 改前（列表序） | 改后（视口优先） |
| --- | --- | --- |
| 首批命中率（首条统计覆盖的可见行） | 24/30（80%） | 30/30（100%） |
| 顶部可见行出现行数时延 | 840 ms | 577 ms |
| 滚动进入视口行出现行数时延 | 296 ms | 124 ms |
| 统计语句数 | 6 | 7 |
| 批次分布 | 24,96,96,96,96,92 | 30,30,90,80,82,96,92 |
| 目录语句 | 6 | 6 |
| 全部统计落定 | 1650 ms | 1651 ms |

语句数 +1 的来源：滚动后新增一条 30 表视口语句；原空闲首批 24 表已全部就绪被跳过（不产生语句），其余批次因去重变短。

### 8.5 语句超时不再归类为连接丢失（验收修复）

口径：**丢弃协议状态不确定的会话**保留；**判定连接丢失 / 降级 / 归类 network** 改为超时语义。

| 层 | 改前 | 改后 |
| --- | --- | --- |
| MySQL `LOST_CODES` | 含 `PROTOCOL_SEQUENCE_TIMEOUT`，`isFatalQuery` / `isFatalCatalog` / `discardOnTimeout` 全为 true | 移除该 code；`discardOnTimeout` 仍为 true（会话丢弃保留），`isFatalQuery` / `isFatalCatalog` 为 false |
| catalog（`session-manager.mjs`） | 超时 `destroyCatalog()` 后 `setHealth('degraded')` → 降级并触发恢复 | `destroyCatalog()` 后只发资源 `retired`，health 保持 ready，不降级 |
| 人工查询（`query.mjs`） | `isFatalQuery` 为 true → `discard`，`connectionFailure` 归类 network | `isFatalQuery` 为 false，但 `discardOnTimeout` 为 true → 仍 `discard`；失败归类为 operation，不触发连接恢复 |
| `connectionFailure` | 文案含「超时」→ network | `PROTOCOL_SEQUENCE_TIMEOUT` / `ER_QUERY_TIMEOUT` → operation（可重试的操作失败） |

判据：`test/connection-stability.test.mjs` 断言超时下 `isFatalCatalog` / `isFatalQuery` 为 false 且 `discardOnTimeout` 为 true；`test/session-manager.test.mjs` 断言超时只产生 `retired` 事件且 health 为 ready；`test/connection-isolation.test.mjs` 断言 service 边界的错误对象带上 `category` 与 `connectionCategory`（超时 `operation`、真断连 `network`）；全量测试与 typecheck 退出码 0。透传只新增字段，不改变 `message` 文案，UI 无 category 分支，AI 仍按 `/超时/` 文案判为 timeout。

## 9. 不做

不改表编辑区两文件；不打包；不 commit；不改宿主目录协议；不新增重试策略。
