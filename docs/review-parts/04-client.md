# Client 前端评审 (src/client)

范围：TypeScript + React 面板（约 460 文件），运行在 dsh 宿主，经同源 `/plugins/database/*` 交互。聚焦 sql-workspace-tab、schema-cache、completion/engine、object-workspace、database-workspace、redis/kafka/nacos 视图、data-grid、grid-copy/grid-search、editable-grid-state、use-execution-document、cell-detail-viewer、structure-form、style.css。所有结论基于实际 file:line。

## 功能实现问题

- [🔴] god-component 状态机过载，闭包/依赖面极易失配 — 证据: src/client/sql-workspace-tab.tsx:79-165（同一组件内 ~40 个 useState/useRef/useEffect）→ 组件维护 ~50 条互相耦合的状态轨道（sql/binding/dirty/remote/unavailable/capability/changed/draftRows/archived/steps/snapshot…），`dirtyRef.current`(:115) 在渲染期直接重算、`runBatch`(:356) 在 `setCell`(:471) 声明之前被定义并调用。任何一个 effect 依赖数组写漏就会读到过期闭包；代码里已有多处以注释警告“这里拿到的是过期闭包”(:328-330)。影响：行为正确性高度依赖人为纪律，回归风险大。

- [🟡] 编辑态高频全表 DOM 布局测量 — 证据: src/client/data-grid.tsx:275-299 `useLayoutEffect` 每次 `changed/draftRows/editing/visibleRange` 变化都 `querySelectorAll('tbody td')` 并对每个 `.db-cell-text` 读取 `scrollWidth/clientWidth`（强制同步布局）→ 大结果 + 单元格内打字时，每帧对成百上千格触发 reflow。影响：编辑/滚动卡顿，正是该文件想通过窗口化(:37,:356)规避的那类整表样式重算。

- [🟡] 字段详情多处自动续读可叠成加载循环 — 证据: src/client/cell-detail-viewer.tsx:122-125、159-163 两个 `useLayoutEffect` 都无条件调用 `scrollLoad.onReachEnd()`，触发条件分别是“搜索未命中且可加载”与“首屏不足一屏且可加载”，且都依赖 `bodyText`；:68-73 又在渲染期 `setDraft/setSearch/setStructure`。影响：父组件 `done/canLoad` 翻转稍有延迟即可能连续触发 `onReachEnd`，预览大值时产生请求风暴；渲染期 setState 也额外增加一次提交。

- [🟡] AI 详情随整个 items 数组重新拉取 — 证据: src/client/ai-executions.tsx:167-174 `useEffect(..., [bridge, selected, items])` 在 `items`（每个轮询周期都可能新引用）变化时对同一 `selected` 再次 `execution-get`。影响：选中记录不变时仍反复请求详情，列表轮询越频越明显；应只依赖 `selected`。

- [🟡] Redis 防抖 effect 闭包过期风险 — 证据: src/client/redis/overview.tsx:213-219 模式搜索防抖 `useEffect(..., [pattern])`，回调里调用 `fresh()→refreshKeys()→paged.replace()`，但依赖只有 `pattern`；`refreshKeys`(:147) 随 `paged.replace` 变化。影响：极端情况下 300ms 后触发的是上一次渲染捕获的 `paged`/`refreshKeys`，扫描结果与当前连接/游标不同步（与同文件其余按 `[connection.id,generation,database]` 重挂的 effect(:195-211) 口径不一致）。

- [🟡] 空依赖 effect 与内存恢复后状态不一致 — 证据: src/client/sql-workspace-tab.tsx:157 `useEffect(()=>{if(steps.length)setPane('result')},[])`；src/client/object-workspace.tsx:239-244 `useEffect(()=>{...显示“结果已释放，请点刷新重新查询”},[])`。两者只在挂载首帧执行一次，但 `steps`/`memory`(:156 useTabExecution 从 memory 恢复) 可能在挂载后才填充。影响：被留存工作区驱逐再恢复的页签，面板停留错误视图或漏出/错出“已释放”提示。

- [🟡] 渲染期直接改 Map/ref 作为副作用 — 证据: src/client/workspace/shell/workbench-shell.tsx:228-234 在组件函数体内 `for(...) contexts.current.delete(key)`、`contexts.current.set(contextKey, {...})`；src/client/schema/../sql-workspace-tab.tsx:115、object-workspace.tsx:96 在渲染期改 `viewRef/viewEpoch/running.current?.abort()`。影响：依赖 StrictMode 双调用幂等；`abort()` 这类非幂等副作用放在渲染期，未来若渲染被并发/中断打断会取消正在进行的读，难以定位。

- [🟡] 复杂 reducer 文档同步逻辑缺少可读不变式守护 — 证据: src/client/workspace/source/use-execution-document.ts:32-59 的 `snapshot`/`edit`/`settled` 分支与 :95-132 `saveDraft` 捕获 `version` 后异步用 `acknowledged: version`，配合 :101 `blocked()` 早退。版本/acknowledged/pending 三计数互相裁决，`flush`(:156) 靠 `version !== current.current.version` 判定“内容已变”。影响：并发编辑/格式化(:240)/控制权切换(:165) 交织时极易出现“已保存却仍判脏”或“覆盖远端”的边界 bug，缺少测试外的内聚保护。

- [🟢] 连接快照轮询与定时器清理正确 — 证据: src/client/workspace/shell/database-workspace.tsx:260-279（`setInterval`+`visibilitychange` 均在 effect 卸载清理、`pollInflight` 防重叠、`alive.current` 守卫）；schema-cache.ts:324-330/72-74（unref 计时器）。未发现订阅/AbortController 泄漏：cache.subscribe 的清理均作为 effect 返回（field-detail-pane.tsx:54、sql-toolbar-schema-table.tsx:44、workspace-bindings.tsx:123、result-columns.ts:21），catalog-owner.ts:18/34 配对 dispose→cancelPending。此为正向确认。

- [🟢] 网格脏数据/冻结/回滚判定较严密 — 证据: src/client/editable-grid-state.ts:63-94（改回原值即清除该格脏标记）、sql-workspace-tab.tsx:556-595（保存成功后 `mergeSavedEdits` 原地并回、未知写入 `verificationRead` 留证）。未发现明显脏数据丢失或越权回滚缺陷；列此条说明该维度整体实现稳健，主要风险集中在上述生命周期/闭包问题。

## 架构设计问题

- [🔴] 数据网格编辑逻辑未抽象成单一能力源 — 证据: src/client/object-workspace.tsx:282-319（自带 `ensureMaintenance`）、:167-186（自带 `checkCapability`）vs src/client/sql/use-query-maintenance.ts:42-61（同一语义的第二实现）vs sql-workspace-tab.tsx:158（消费第三套）。三个入口各自持有 capability/ensuring/maintenanceReason/sequence ref 并各自裁决“写入前重绑宿主槽位”。影响：维护语义分叉，一处修 bug 另一处漏改（如未知写入核验路径），是 client 端最大的结构性债务。

- [🔴] schema-cache 是 791 行的多职责巨型类 — 证据: src/client/schema/schema-cache.ts:92-791 单类同时承担：代次/退役(:164-188)、列与详情权威链路(:674-717)、统计泵与自适应分批(:332-404)、视口优先 lane(:317-331)、prefetch 队列并发(:489-507)、stale 刷新(:559-575)。私有状态 20+ 个 Map/Set 计数器（#statsPumpSeq、#statsEpoch、#generationRank…）。影响：缓存失效/竞态的修复必须同时理解所有泵；测试与演进成本高，应至少拆出“统计调度层”和“目录加载层”。

- [🟡] SqlWorkspaceTab props 接口 30+ 字段穿透 — 证据: src/client/sql-workspace-tab.tsx:40-78 单一组件签名声明 `bridge/connection/schema/schemas/cache/initialSql/tabId/tabName/savedExperience/binding/contentEpoch/... onStatus/onSql/onSavedExperience/onBound/onTitle/onDirty/onSaveHandle/onCloseTab/onCompareMerge/onOpenSimilar/onSimilar/onSchemaChange`，靠 `useLiveCallbacks`(memo 包装 :947-950) 缓解重渲染。影响：父级需手工装配全部回调，新增一个交互就扩一次 props 面，组件边界事实上不存在。

- [🟡] workbench-shell 用可变 ref-Map 模拟“工作区注册表” — 证据: src/client/workspace/shell/workbench-shell.tsx:219-234 `contexts.current`/`scopedHosts.current` 两个 useRef Map 充当 registry，并在 :332-336 RetainedWorkspaces.render 内按 key 取回；`host`(:110-129) 每次 bridge 变化重新包装 catalog/browse/execute/maintenance/redis 全套闭包。影响：注册表语义（裁剪失效项、代次替换、scopedHost 复用）散落在渲染体与多处 effect(:99/:218/:229)，缺乏显式生命周期模型，难以推理。

- [🟡] 视图组件用 cloneElement 注入网格交互 props — 证据: src/client/grid-copy/shell.tsx:296 `cloneElement(children, {selection, onContext, onColumnSelect, onColumnContext})`。复制/选区能力通过克隆子元素强行加 prop 传递，而非显式 props 契约。影响：子元素必须是单一 ReactElement 且能接受这些 prop，类型不受编译保护（强转 `as React.ReactElement<...>`），重构 DataGrid props 时这里静默断链。

- [🟢] completion 引擎职责边界清晰 — 证据: src/client/sql/completion/engine.ts 为纯函数（scope/analyzeContext/buildCompletion/score，不触 DOM/网络），数据取用集中在 src/client/sql/completion/source.ts:40-58（warmSchema/prefetchColumns）与 :89-110（columnsSnapshot/columnsOf）。解析与目录访问分层良好，是 client 端少见的干净架构样板，仅 :214-225 显式等待列元数据属合理耦合。

- [🟡] 样式系统的“所有权清单”使 CSS 顺序脆弱 — 证据: src/client/styles/manifest.json（1611 行 ranges，owner m01–m14）+ src/client/style.css 2320 行，按“首个可识别类名”把规则切成大量区间归属（出现多条 1 行 range，如 m14-XX start=end）。`frozen` 锚定 `.trae/.../style-frozen.css` 且“owner 只影响写集归属，不影响层叠顺序”。影响：实际层叠仍由物理顺序决定，任何按 owner 重排/合并片段的工具改动都可能改变级联结果；单行碎片化 range 使维护定位困难。

- [🟢] workspace 源/注册抽象基本一致 — 证据: src/client/workspace/shell/workbench-shell.tsx:33 `clientModules.get(dialect).tree`、:379 workspaceSources.get(dialect).render(context)、ConnectionContent(:365-369) 按 `clientWorkspaceDescriptor(dialect).showsSchemaTree` 分派 SQL/Source 两类内容。dialect→渲染的分流收敛在一个分派点，与 shared 的 descriptor 契合良好；nacos/kafka/redis 各自 workspace 复用同一 context 形状（WorkspaceSourceContext）。

## 冗余(代码/设计/校验)

- [🔴] 网格右键“编辑菜单/设为NULL/空串/默认值”整块近乎逐字复制 — 证据: src/client/object-workspace.tsx:472-481 与 src/client/sql-workspace-tab.tsx:850-860 两段 `extraMenu` 逻辑（`pos.row<0 ? setDraftRows(...) : commitCell(...)`、“设置为 NULL/空字符串”、draft 下标 `-(index+1)`）结构完全同构，仅变量名不同。影响：双击编辑的格级操作语义两处独立演化，必改两遍。应抽成共享 `GridEditMenu`/`buildCellExtraMenu(result, changed, draftRows, ...)`。

- [🟡] ensureMaintenance / capability 校验三处重复实现 — 证据: 同“架构”第一条——object-workspace.tsx:282-319 的内联 ensureMaintenance 与 use-query-maintenance.ts:42-61 是同一“写入前重绑 + 原因透传”逻辑的两份拷贝；object-workspace.tsx:167-186 checkCapability 与 use-query-maintenance.ts:21-37 detectEditable 亦为重复（都 `++sequence`、`ownsResult/ownsSnapshot`、失败回落 unavailableMaintenanceCapability）。属校验逻辑冗余，合并可消除分叉风险。

- [🟡] “N 路并发 worker 队列”模式在三处手写 — 证据: src/client/nacos/workspace.tsx:248-261（HISTORY_MD5 补取，4 路 `Array.from({length:Math.min(4,...)},take)`）、src/client/kafka/inspection-panels.tsx:88-98（关联组 lag，4 路）、:322-331（组内 Topic 位点，4 路）。三处都是“复制队列 + while 取头 + AbortController + 失败静默降级”，并发度 4、中止语义、失败占位一致。影响：应抽 `runBounded(queue, limit, signal, task)` 共享工具，否则超时/重试/取消策略要改三遍。

- [🟡] Memo + 包装导出样板重复 — 证据: src/client/data-grid.tsx:85-88、redis/overview.tsx:481-484、kafka/overview.tsx:348-351、sql-workspace-tab.tsx:947-950、nacos/workspace.tsx:363-366 五处同形 `const MemoX = memo(X, sameDisplayProps); export function X(props){ return <MemoX {...useLiveCallbacks(props)} /> }`。影响：每个需 live-callback 的视图都手抄一遍 4 行胶水，应由 `withLiveMemo(X)` HOC 统一生成。

- [🟡] ai-executions 历史过滤逻辑在两处重复调用 — 证据: src/client/ai-executions.tsx:176 与 :315 各自 `visibleHistory(items, connection, subject)` 再 `sameSubject(...).find(...)` 求 current（:186、:316）。同一过滤+回退在 `AiExecutionChrome` 与 `AiExecutions` 两层各算一遍。影响：连接/dialect 过滤口径改一处易漏另一处，详情与列表可能不一致。

- [🟢] 本地小工具与 shared 已有能力重叠 — 证据: src/client/redis/overview.tsx:57-59 本地 `bytes(text)` 与 shared/redis-bytes 的 `encodeTextBytes`(:23 已导入)语义重复；src/client/data-grid.tsx:9 `export { isBinaryCell }` 仅是把 shared/cell-value.ts 的符号在网格模块再导出（object-workspace.tsx:11、sql-workspace-tab.tsx:13 从 data-grid 取它，而非直接从 shared 取）。影响：轻量但增加了“该从哪导入”的歧义与一层无价值 re-export。

- [🟢] rowKey/selectedCellValue 在两大网格页各包一层同名 wrapper — 证据: src/client/object-workspace.tsx:105-108 `rowKey` 与 sql-workspace-tab.tsx:507-510 `rowKey` 都仅转发 `gridRowKey(result, keys, row, index)`，仅 `keys` 来源不同。影响：可合并为接收 keys 的单一 helper，减少两处易漂移的同名本地函数。

- [🟢] 未发现与 host/shared 重复的“越权校验”或 redis/kafka/nacos overview 之间的成段复制粘贴 — 证据：redis/overview.tsx、kafka/overview.tsx、nacos/workspace.tsx 三者的数据形状（Key vs Topic/Group vs Config/Service）与写路径差异显著，未发现互相拷贝的视图主体；客户端校验均下沉到 shared（maintenance-capability、nacos-config-format、execution-document 等）。此条用于说明“设计级重复”不在跨数据源 overview 之间，而集中在网格编辑/并发读两块（见上）。
