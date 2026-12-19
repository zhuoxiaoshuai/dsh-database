# 结果网格：500 行卡顿 / 滚动条 / 字段候选触发 —— 现状诊断与技术方案（2026-12-17）

用户反馈三件事（同一块 SQL 结果网格）：

1. 结果到 500 行后，**滚动、搜索、框选拖拽都很卡**；
2. **下边和右边的滚动条太窄**，希望「平时细、悬停/拖拽时变粗」——问有没有更好的技术方案；
3. 「查找字段」的**候选字段下拉只触发一次**：选完字段或关掉之后，再输入、按 ↑↓ 都不再弹出，触发条件很迷。

本文只做诊断与方案，不改代码。实测数据来自 Node 微基准（500 行 × 12 列、含 2500 条 `cellStates`），浏览器侧结论是从代码路径推断，落地时以 Performance 面板与既有门禁为准。

---

## 0. 结论一页

| 问题 | 根因（位置） | 方案 | 预期效果 |
| --- | --- | --- | --- |
| 滚动卡 | ① 滚动每换一窗都会跑 `useLayoutEffect` 的 title 扫描（`data-grid.tsx:309-333`）：循环里「读 `scrollWidth/clientWidth` → 写 `td.title`」交替，约 420 个格子 → 约 420 次强制同步布局；② 每格每轮重算 `lockedCell`（`cellStates.some` + `indexOf`，实测 6.3 µs/格）与 `display → rowKey`（`JSON.stringify`） | title 扫描改**两段式批量读写**（先全读、再全写，1 次布局）；`lockedCell` / `rowKey` 预计算成 O(1) 索引；`GridRow` 行级 `memo` | 滚动换窗只渲染新进视口的 ~15 行；title 扫描从 ~420 次布局降到 1 次 |
| 搜索卡 | 每键入：`searchCells` 全表扫（每次对每格重新 `toLowerCase`，500×12 实测 0.56 ms）→ `matches` 新数组 → 整表可见格重渲染；命中变化触发 `reveal` 滚动 → 再撞上 title 扫描 | 按结果预建小写文本缓存；命中**按行聚合**（`Map<row, cols>`），只有命中集合变化的行重渲染；高亮用 `useDeferredValue(query)` | 键入主线程每键 < 5 ms（目标） |
| 框选拖拽卡 | `shell.tsx:186-222` 每个 `pointermove` 直接 `setSelection(新对象)` → 整表可见格重渲染；同时每 move 调 `elementFromPoint` + `getSelection().removeAllRanges()`；无 rAF 合帧、无「选区没变跳过」；`report()` 在行数变化时还会刷新整块结果框 | pointermove 存最新事件、**rAF 合帧**；`sameSelection` 相同则跳过 setState；`removeAllRanges` 只在起拖时调一次；行级 memo 后每次只有边界/进出选区的行重渲染 | 每帧 ≤ 1 次提交、只重渲染受影响行 |
| 滚动条太窄 | 插件 CSS 没给 `.db-grid-scroll` 定义滚动条样式，完全吃宿主/系统默认（占 15px 槽，拇指细、灰、不能悬停加粗） | **推荐：overlay 自绘双轴滚动条**（隐藏原生 + 绝对定位 thumb）：常态 6px 淡色，指针进入 14px 边缘热区 / 按住拖动 / 刚滚动 → 10px 深色（120ms 过渡，不占布局、不推内容）。备选原生 CSS 静态加粗 | 细而不丢存在感，拖拽时好抓；零内容跳动 |
| 字段候选只弹一次 | `bar.tsx` 的 `fieldOpen` 只在 input `onFocus` 且 `scope==='field'` 时置 true；`confirmField` / Esc / 外点把它置 false 后，**输入、↑↓ 键、重新 focus 都不会再置 true**（↑↓ 分支还要求 `fieldOpen===true`）；条件下拉切到「查找字段」时焦点在 radio 上也不弹 | 候选可见性改成「scope=field 且焦点在输入框、未主动关闭」的派生模型：focus / 输入 / 点击输入框 / ↑↓ / 切换 scope 全部重开，只有选字段 / Esc / 外点 / 切回 data 关闭；高亮项 `scrollIntoView({block:'nearest'})` | 触发条件可预期、可背：只要在「查找字段」下输入或按 ↑↓，候选就在 |

---

## 1. 卡顿：现状调用链与证据

### 1.1 渲染主链

```
scroll（rAF）→ measureWindow → setVirtualWindow（每跨 1 行 ≈ 27px 触发一次）
  或 pointermove（拖选，每次）→ setSelection
  或 键入（搜索，每次）→ setQuery → hits 重算 → matches 新数组
        └→ <DataGrid>（memo: sameDisplayProps）重渲染 visibleRange 内全部行 × 全部列
             每格：display() → rowKey(JSON.stringify)  ·  lockedCell()  ·  formatGridCellDetail()  ·  selectionContains()  ·  matchClass()
        └→ useLayoutEffect（title 扫描，仅 visibleRange 变化时；此时窗口已换）
        └→ 浏览器 commit / layout / paint
```

窗口化本身是有的（`VIRTUAL_ROW_THRESHOLD=120`、overscan 10、rAF 节流、`setVirtualWindow` 只在 start/end 变化时换新对象），500 行时实际渲染的是可见 ~15 行 + 上下各 10 行 ≈ 35 行。

### 1.2 Node 微基准（500 行 × 12 列 = 6000 格，`cellStates` 2500 条）

| 每格/每轮做的事 | 6000 次耗时 | 单次 | 说明 |
| --- | --- | --- | --- |
| `lockedCell`：`columns.indexOf` + `cellStates.some` | **37.7 ms** | 6.28 µs | 大头。每次渲染 × 每格都扫一遍 `cellStates`（O(行×列×cellStates)） |
| `formatGridCellDetail`：`replace(/\s+/g,' ').trim()` | 3.8 ms | 0.63 µs | 每格每轮重算 |
| `display → rowKey`：`keys.map(indexOf)` + `JSON.stringify` | 2.0 ms | 0.33 µs | 每格每轮都造数组+序列化 |
| `selectionContains` | 1.3 ms | 0.21 µs | 便宜 |
| `searchCells` 整表扫描（500×12） | 0.56 ms/次 | — | 含每格 `toLowerCase()`，列数/长文本线性上升 |
| `new Set(hits.map(...))`（1332 命中） | 0.10 ms/次 | — | 便宜 |
| `searchColumns`（12 列） | 0.0008 ms/次 | — | 可忽略 |

（浏览器里还要乘上 React 协调 420~700 个 `<td>`+`<span>` 与提交、样式的成本。）

### 1.3 滚动卡的真凶：title 扫描 effect（`data-grid.tsx:309-333`）

```js
useLayoutEffect(() => {
  for (const td of table.querySelectorAll('tbody td[data-row][data-col]')) {
    const text = td.querySelector('.db-cell-text')
    const clipped = text !== null && text.scrollWidth > text.clientWidth + 1   // 读：强制同步布局
    ...
    if (title) td.title = title                                                 // 写：令样式/布局失效
    else td.removeAttribute('title')
  }
}, [result, effectiveWidths, changed, draftRows, editing, visibleRange.start, visibleRange.end])
```

- 读写交替 → **每格一次强制同步布局**（约 420 格 = 420 次 layout pass），且每次重新 `querySelectorAll` / `querySelector`。
- 依赖包含 `visibleRange.start/end`：滚动每跨一行、搜索每定位一跳（`reveal` 改 scrollTop）、拖拽探到窗口外……都会同步触发。
- 这是 `useLayoutEffect`：全部在浏览器绘制之前做完 → 直接表现为**掉帧、滚动发涩**。

### 1.4 框选拖拽（`grid-copy/shell.tsx:172-241`）

- 每个 `pointermove`：`document.elementFromPoint` → 构造新 selection 对象 → `setSelection` → `GridCopyShell` + `DataGrid` 全量重渲染所有可见格（60~120 Hz 的 pointermove，每次都走上面 420 格的一整轮）。
- 每 move 还调用一次 `window.getSelection()?.removeAllRanges()` 和 `ev.preventDefault()`。
- 没有 rAF 合帧，没有「同选区跳过」。
- `targetRows = selectionRows(span())` 每次渲染 `Array.from` 生成选区行号数组（≤ 500 项，小）；`report()` 只在行数变化时 setState，但会连带 `QueryResultFrame` 重渲染（children 身份不变，实际重渲染的是 frame 自己）。

### 1.5 搜索（`query-result-grid.tsx:161-169` + `match.ts`）

- 每次键入 `searchCells` 全表扫（未缓存小写文本）；IME 组合输入每个字母都会触发一轮（无防抖/延迟策略）。
- `hits` 新数组 → `matches` 身份变化 → `DataGrid` memo 失效 → 整表可见格重渲染。
- 若当前命中变化：`reveal` effect 滚动 → 窗口换 → 再触发 title 扫描。

### 1.6 验收口径（实施后量）

- 500 × 20 列、单值 ~200 字符：滚动一屏（约 15 次换窗）无 Long Task > 50 ms；单次换窗主线程 < 8 ms。
- 框选拖拽：每帧提交 < 4 ms；只重渲染边界行与进出选区的行（用 React DevTools Profiler / Performance 确认）。
- 搜索键入：500×20 每键主线程 < 5 ms。
- 既有回归：`test:ui`、`test:grid-copy`、`test:column-pin`、`test:sql-workspace`、`test:style-gate` 全过；窗口化语义、查找定位、列宽记忆、复制选区契约不变。

---

## 2. 性能技术方案

### 2.1 预计算索引（`data-grid.tsx`，必做，低风险）

随 `[result, primaryKeys, changed, editing, draftRows]` 用 `useMemo` 建一次：

| 索引 | 替代 | 复杂度 |
| --- | --- | --- |
| `rowKeys: string[]`（每行一次 `rowKey`） | 每格 `display()` 里 `rowKey(JSON.stringify)` | 500 次 → 1 次 |
| `colIndex: Map<string, number>` | 每格 `columns.indexOf(column)` | O(1) |
| `incompleteCells: Set<string>`（`row:col`，只收 `status !== 'complete'`） | 每格 `cellStates.some(...)` | O(1)（实测 6.3 µs → 亚 µs） |
| `writableByCol: boolean[]`、`binaryCols: Set<number>` | 每格重复取 `columnMeta` / `binaryColumns.includes` | O(1) |

`lockedCell` 改成读这些索引；`display()` 改成 `changed[rowKeys[r]]?.[column] ?? value`（`changed` 为空对象时直接短路）。
`formatGridCellDetail` 的结果缓存进 `WeakMap<row, {text, truncated}[]>` 不便（row 是数组，可做 `WeakMap<rowObj, ...>`，但值本身可能被 `changed` 覆盖）；简单做法：每格文本按「原始值」串缓存到有界 `Map`（LRU 1000），或直接接受 0.63 µs（优化后占比已很小）。第一版可不做缓存。

### 2.2 行级组件 + `React.memo`（推荐，中等改动）

把单行 `<tr>` 抽成 `GridRow`（`memo`），每行只传「与这一行有关的」窄 props，全部是原始值或稳定引用：

- `row`、`r`、`rowKey`、`changedRow`（`changed[rowKey]`）
- `selRange: string | undefined`（该行命中的列区间签名，如 `"0:6"`；不在选区为 `undefined`）
- `selectedCol` / `editingCol`（只有聚焦行才有值，其余 `-1`）
- `matchCols: string | undefined`（该行命中列签名，如 `"3,7"`）+ `currentCol`
- `editableCols: boolean[]`（每列能否编辑，Memo 一次）+ `incomplete` 那格的标记
- 一组稳定回调（`onSelect` / `onEditStart` / `onContext` / `onDraftChange` 走 `useLiveCallbacks` 的稳定引用；行号与列号由 `data-row/data-col` 读，不往回调里塞闭包新引用）

效果：
- **拖选**：一次移动只改变最多「原边界行、新边界行、新选中/取消选中的行」的 `selRange` → 重渲染 2~N 行（通常 2~4 行），其余行 props 全等直接跳过。
- **滚动**：窗口滑动 1 行 = 卸载 1 行 + 挂载 1 行；没出窗口的行 props 不变 → 不动。
- **搜索**：只有 `matchCols` 变化的行重渲染（键入时旧命中与新命中涉及的行）。
- 若时间紧：先做 2.1 + 2.3 + 2.4，不做 2.2 也能拿到大部分收益（见 §6 分期）。

### 2.3 title 扫描：两段式批量 + 只扫本窗

```js
// 第一遍：只读，不碰 DOM 属性（此时还没有写操作 → 只算一次布局）
const pending = []
for (const td of ...) {
  const text = td.querySelector('.db-cell-text')
  const clipped = text !== null && text.scrollWidth > text.clientWidth + 1
  pending.push([td, /* 与现在相同的 title 计算 */])
}
// 第二遍：统一写属性（不再读任何几何）
for (const [td, title] of pending) { title ? td.title = title : td.removeAttribute('title') }
```

- 关键点：**读阶段之间不夹写**，420 次强制布局 → 1 次。
- 再进一步：`data-truncated === 'true'`（数据层已截断）的格子无需量宽，直接挂 title；只对未截断格做 `scrollWidth` 测量。
- 可选：title 文本用 `value.slice(0, 2000)` 维持现状（`CELL_TITLE_LIMIT`）。

### 2.4 框选拖拽（`grid-copy/shell.tsx`）

1. `pointermove` 回调只做 `latest = ev` + `if (!raf) raf = requestAnimationFrame(flush)`；在 `flush` 里算目标格并 `setSelection`。一帧最多一次。
2. `sameSelection(a, b)`：`kind`、`r1/c1/r2/c2`、`columns` 内容全等 → 不 setState。
3. `window.getSelection()?.removeAllRanges()` 从每 move 挪到「起拖第一次 moved」调一次。
4. `ev.preventDefault()` 只在与上次相同的 target 上用；保留在 flush 中（需要 cancelable 判断）。
5. `anchor`、`suppressClick` 逻辑不变；`up` 时 `cancelAnimationFrame` 并清空 `latest`。

### 2.5 搜索（`match.ts` + `query-result-grid.tsx`）

1. **小写缓存**：`searchCells` 增加可选入参 `lowerIndex?: (string | null)[][]`，由 `QueryResultGrid` 用 `useMemo([result, draftRows, changed, primaryKeys])` 预生成（含 `changed` 覆盖值）。每次键入只做 `includes`，不再每格 `toLowerCase()` 建新串。500×12 预计从 0.56 ms → ~0.1 ms 量级（需复测）。
2. **按行聚合命中**：`hits`（数组）保留给计数与上/下一条用；另生成 `hitsByRow: Map<number, number[]>`（`useMemo` 于 hits）传给 `DataGrid` → `GridRow` 拿 `matchCols` 签名。
3. **延迟高亮**：输入框 `query` 即时更新（计数与当前定位用即时值），「全部高亮」的 `matches` 用 `useDeferredValue(query)` 生成 —— 键入不因整表高亮重算而阻塞输入（React 18 已可用）。
4. 保留 `matchSet` 方案作为回退（若不做 GridRow memo）。

### 2.6 其它小项

- `VIRTUAL_INITIAL_ROWS = 60` 偏大：首帧根节点未挂载时 `rootRef.current` 为空，只能按固定值；可降到 24（首帧只画一屏）再由 layout 测量修正。首屏可感知变快。
- `.db-grid-scroll` 不动 `contain`（sticky 表头 + contain:layout 需实测，不在第一版）。
- `formatGridCellDetail` 若仍偏热：按值串做有界 LRU 缓存（上限 2000 条）。

---

## 3. 滚动条

### 3.1 现状

- `style.css` 里 `.db-grid-scroll`（127 行）只有 `flex:1; overflow:auto; min-height:0; overscroll-behavior:contain`，结果区再加 `scrollbar-gutter:stable`（592 行）；**没有任何 `::-webkit-scrollbar` / `scrollbar-color` 规则** → 走宿主/系统默认滚动条。
- 现状观感：15px 槽里画一根细拇指，低对比灰，静止时存在感弱，想抓的时候不好抓；且 Chromium 原生滚动条**不支持**在悬停/拖拽时改宽度（`::-webkit-scrollbar-thumb:hover` 只能变色）。
- 相关既有约束：`--db-scrollbar-gutter:15px`（`style.css:62`）被查找入口/查找框的右锚点（`right: calc(8px + var(--db-scrollbar-gutter))`，见 `design/mockup-2026-12-16/README-find-entry.md`）引用；`scripts/ui-region-gate.mjs:401-408` 用 `offsetWidth - clientWidth` 推算原生滚动条矩形做遮挡断言（没有滚动条时跳过断言，不会误报）。

### 3.2 方案对比

| 方案 | 做法 | 优点 | 缺点 / 风险 |
| --- | --- | --- | --- |
| **A. overlay 自绘双轴滚动条（推荐）** | 对 `.db-grid-scroll` 隐藏原生（`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`），在网格外层叠一个 `pointer-events:none` 的 overlay；只画两根绝对定位 thumb（纵向/横向）和边缘热区。常态 6px 淡色；指针进入右/下缘 14px 热区、或按住 thumb、或最近 600ms 滚动过 → 10px 深色（`width / background-color` 120ms 过渡）。thumb 拖动用 `setPointerCapture` 换算 `scrollTop/scrollLeft`；点轨道翻页 | ① 完全可控：细 → 粗、淡 → 深、热区 14px 好抓；② 绝对定位叠加，**不占布局、不推内容**、不产生重排；③ 直接改 `scroller.scrollTop/Left`，现有滚动 rAF 窗口化、查找 `revealInScroller`、`getScroll/setScroll` 全部照常工作；④ 只面向 Chromium/Electron，无跨内核负担 | 需新增 ~150 行组件 + CSS；要处理：最小 thumb 24px、双轴同时出现、`scrollHeight` 变化（ResizeObserver / result 变更）、隐藏后内容宽多 15px（查找入口右锚 `23px` 仍留出 15px 空带，不压 thumb） |
| B. 原生 CSS 静态加粗 | `.db-grid-scroll::-webkit-scrollbar{width:12px;height:12px}` + track 透明 + thumb `border:3px solid transparent; background-clip:padding-box`（视觉 6px） ；hover 只加深颜色 | 15 行 CSS，零 JS，零同步问题；`scrollbar-gutter` 仍占 15px 与现有偏移完全对齐 | 做不到「悬停变粗」；若用 `:hover` 改 width 会改槽宽 → 内容宽度跳动、表格列被重排（明确不可取） |
| C. 原生 + 父级 hover 换宽 | `.db-grid-scroll:hover::-webkit-scrollbar{width:14px}`（8 → 14） | CSS-only | 同上重排跳动；且鼠标在网格任意位置 hover 就展开，不是「指到滚动条才展开」，误触多 |

**推荐 A**，覆盖范围先只给 `.db-grid-scroll`（SQL 结果网格；对象列表 / 其它表格后续复用同一组件）。

### 3.3 方案 A 规格

| 项 | 常态 | 激活（右/下缘 14px 热区 hover、拖拽中、滚动后 600ms 内） |
| --- | --- | --- |
| 纵向 thumb 宽 | 6px（`right:2px`） | 10px（`right:2px`），transition `width 120ms ease, background-color 140ms` |
| 横向 thumb 高 | 6px（`bottom:2px`） | 10px |
| thumb 颜色 | `color-mix(in srgb, var(--db-muted) 34%, transparent)`，圆角 999 | `color-mix(in srgb, var(--db-muted) 58%, transparent)` |
| thumb 最小长 | 24px | 同 |
| 轨道（track） | 不画轨（透明） | hover 时在热区上叠 `color-mix(--db-muted 10%, transparent)` 细轨（可选） |
| 出现条件 | 有 `scrollHeight > clientHeight` 才画纵条；`scrollWidth > clientWidth` 才画横条 | 同 |
| 拖动 | `pointerdown` → `setPointerCapture`；`dy * (scrollHeight - clientHeight) / (trackLen - thumbLen)`；`body.is-scrollbar-dragging{user-select:none}` | — |
| 轨道点击 | `pointerdown` 轨道 → 翻页 `±clientHeight * 0.9`（缓动可省） | — |
| 同步 | 原生 `scroll`（passive）→ rAF 更新 `translateY/translateX`；`ResizeObserver` 守内容/视口尺寸变化；结果替换时重算 | — |
| 隐藏原生 | `.db-grid-scroll{scrollbar-width:none}` + `::-webkit-scrollbar{width:0;height:0}`；`.db-query-result-grid .db-grid-scroll{scrollbar-gutter:auto}`（隐藏后无需槽位） | — |

放置位置：沿用 12-16 设计稿的 `.db-grid-copy` overlay 槽（GridCopyShell 新增可选 `overlay` 插槽），或放在 `QueryResultGrid` 的 `.db-query-result-grid` 内绝对定位覆盖 `.db-grid-copy` 区域（推荐前者，和查找条同层）。

与现有约定的关系：
- 查找入口 / 查找框右锚点 `right: calc(8px + 15px) = 23px` **不改**——正好给 6~10px 的 overlay thumb 留出空带，不叠压。
- `scripts/ui-region-gate.mjs` 的滚动条遮挡检查在原生隐藏后会得到 `0` → 视为「无滚动条」，不报错；`ga02.mjs` GA-02-L13 量的是侧栏树（`.db-object-tree`），不受影响。
- style-gate 截图 `.db-grid-scroll` 区域会多出 overlay thumb：`STYLE_GATE_ROUTES=sql npm run test:style-gate` 需要复看。

---

## 4. 「查找字段」候选只触发一次

### 4.1 现状（`grid-search/bar.tsx`）

| 位置 | 现状行为 |
| --- | --- |
| 46 行 | `const [fieldOpen, setFieldOpen] = useState(false)` |
| 54-62 | 打开时监听 document `pointerdown`，点到 `fieldRef` 外 → `setFieldOpen(false)` |
| 65-73 | 同上，条件菜单 |
| 74-78 | `confirmField(name)`：`onQuery(name)` → `setFieldOpen(false)` → `inputRef.current?.focus()`（输入框**本来就有焦点**，不会再触发 `onFocus`） |
| 124 行 `<span ref={fieldRef}>` | 锚在 `.db-grid-search-field`（图标 + 输入框 + 计数） |
| 134 行 | `onFocus={() => { if (scope === 'field') setFieldOpen(true) }}` —— **唯一**的打开入口 |
| 133 行 | `onChange={event => onQuery(event.target.value)}` —— 只更新 query，**不打开** |
| 139-147 行 | `if (fieldOpen && scope === 'field' && (ArrowDown || ArrowUp)) { ... }` —— `fieldOpen` 为 false 时↑↓什么都不做 |
| 182 行 | `{fieldOpen && scope === 'field' && <div className="db-grid-search-fields">…}` |
| `query-result-grid.tsx:328` | `onQuery={value => { locateArmed.current = progressive; setQuery(value); setIndex(0) }}` |
| `query-result-grid.tsx:332` | `onScopeChange={value => { locateArmed.current = progressive; setScope(value); setIndex(0) }}`（切到 field 不聚焦输入框） |

**根因**：候选浮层的开关只有「focus 事件」一个入口，而「选完字段」「Esc 收起」「点外面收起」「切 scope」都把它关了，之后输入内容变化 / ↑↓ / 输入框重新获得焦点（它一直有焦点）都不满足重开条件：
- 选完字段：`confirmField` 关 → 继续输入 → `onChange` 只 `onQuery` → 列表再也不出现；按 ↑↓ 因 `fieldOpen=false` 无反应；
- Esc 关：同上；
- 通过条件下拉切「查找字段」：点击 radio 焦点在 radio 上 → 不弹；必须再点一下输入框才弹一次，之后重复第 1 条；
- 列表 >10 项时按 ↑↓ 高亮项移出可视区 → 没有 `scrollIntoView`，看不到高亮。

### 4.2 目标行为（行为合同）

「查找字段」范围内：**只要焦点在输入框，且用户没有主动关（选字段 / Esc / 点外部 / 切回查找数据），候选就一直随输入过滤显示**。

| 事件（scope = field） | 现状 | 目标 |
| --- | --- | --- |
| 输入框 focus（含打开查找条自动聚焦） | 打开 | 打开 |
| onChange（任何输入 / 退格 / 粘贴） | 不打开（若已关） | `setFieldOpen(true)` |
| 点击输入框（已聚焦状态） | 不打开 | `setFieldOpen(true)` |
| ArrowDown / ArrowUp | 仅当已开才移动 | 未开 → 打开（不动高亮）；已开 → 移动高亮并按需滚动到可见 |
| Enter | 已开：确认高亮项；空态：关闭 | 保持（已开/空态同现状）；未开时 Enter 维持默认行为 |
| Esc | 关闭候选（不关查找条） | 保持 |
| 选字段（confirmField，鼠标/Enter） | 关闭 | 关闭；之后再输入 / 再按 ↑↓ 会重新打开 |
| 点候选外（pointerdown） | 关闭 | 保持；重新点击/聚焦输入框 → 再打开 |
| 条件下拉切到「查找字段」 | 不弹（焦点在 radio） | `onScopeChange('field')` 时打开候选并把焦点还给输入框（`queueMicrotask(() => inputRef.current?.focus())`） |
| 条件下拉切回「查找数据」 | 关闭 | 关闭 |
| 高亮项滚动 | 不动 | `useEffect(…, [fieldIndex])`：当前 `aria-selected=true` 项 `scrollIntoView({ block: 'nearest' })` |

### 4.3 改动点

- `grid-search/bar.tsx`：`onChange` 里 `if (scope === 'field') setFieldOpen(true)`；`onClick` 输入框同样；`onKeyDown` 的 ↑↓ 分支在 `scope==='field'` 时：`if (!fieldOpen) { setFieldOpen(true); return }`；条件菜单 radio `查找字段` 的 `onChange` 追加 `queueMicrotask(() => inputRef.current?.focus())`（或 `setTimeout(0)`）；候选列表容器加 `ref`，`fieldIndex` 变化时 `querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'})`。
- 退出条件不变：`confirmField`、Esc、外点、scope→data。
- 回归用例（新增到 `test/grid-copy-ui-acceptance.mjs` 或新 `test/grid-search-fields-ui-acceptance.mjs`）：
  1. 开查找条 → 切「查找字段」→ 候选立即出现且列出全部字段；
  2. 输入过滤 → 回车选中 → 再输入一个字符 → 候选重新出现且按新关键词过滤；
  3. ↑↓ 在候选关闭状态按下 → 候选打开、首项高亮；继续 ↓ 高亮下移；高亮到第 12 项时该行在候选浮层可视区内；
  4. Esc 关候选（查找条不关）→ 再按 ↓ 重开；点外部关 → 点输入框重开；
  5. 切回「查找数据」→ 候选不再出现。

---

## 5. 改动文件清单（实施时）

| 文件 | 改动 |
| --- | --- |
| `src/client/data-grid.tsx` | 2.1 索引预计算（rowKeys / colIndex / incompleteCells / writableByCol / binaryCols）；2.2 `GridRow` memo（若走 Step 2）；2.3 title 两段式；`VIRTUAL_INITIAL_ROWS` 60→24 |
| `src/client/grid-copy/shell.tsx` | 2.4 rAF 合帧、`sameSelection`、`removeAllRanges` 起拖一次 |
| `src/client/grid-search/match.ts` | 2.5 可选 `lowerIndex` 入参（不改默认行为，现有调用/测试不破） |
| `src/client/query-result-grid.tsx` | 2.5 `lowerIndex` 预建、`hitsByRow`、`useDeferredValue`；接入滚动条 overlay |
| `src/client/grid-scrollbars.tsx`（新） + `style.css` | 3.3 方案 A 的 overlay 滚动条组件与样式（`--db-scrollbar-*` 若新增 token 走 `theme-tokens.ts` + `style:build`） |
| `src/client/grid-search/bar.tsx` | 4.3 候选触发模型 + scrollIntoView |
| `test/*` / `scripts/*` | 新增字段候选触发用例；性能不做硬门禁（用 Playwright 采样 Long Task 输出报告即可），避免 CI 抖动 |

## 6. 分期与取舍

| 期 | 内容 | 收益 | 风险 |
| --- | --- | --- | --- |
| P1（先做） | 2.1 索引、2.3 title 两段式、2.4 拖拽合帧、2.5 搜索缓存 + 按行聚合（不拆 GridRow 时用 `matches`→按行签名传 props 仍可做） | 解决 80% 卡顿：滚动不再 420 次 layout；拖拽每帧一次；搜索小写缓存 | 低；只需回归现有 UI 测试 |
| P2 | 2.2 `GridRow` 行级 memo | 选区/搜索只重渲染变化行，50 列级结果也稳 | 中：改动集中在一个文件，注意回调稳定引用与 `data-row/col` 事件委托 |
| P3 | 3.3 overlay 滚动条组件 | 细→粗、淡→深、14px 热区 | 中：新增组件 + 隐藏原生后的 15px 宽度变化，复看 style-gate 的 sql 截图与 region gate |
| P4 | 4.3 字段候选触发 + 测试 | 行为可预期 | 低 |

三块彼此独立，可分别提交、分别验收。

---

## 7. 要不要重构整个网格逻辑？收益评估与多窗口影响（2026-12-17 追加）

### 7.1 判断：瓶颈不在「表格 DOM」，全量换地基不划算

500 行时窗口化只把约 35 行（≈15 可见 + overscan 20）放进 DOM，DOM 规模不是问题；卡顿来自两件事：

1. **交互频率 × 重渲染范围**：滚动每换一窗、拖选每个 pointermove、搜索每次键入，都会让 `visibleRange` 内整表 35 行 × 全部列重新执行 React 渲染 + 每格 `lockedCell/display/formatGridCellDetail`；
2. **同步强制布局**：title 扫描每格「读宽→写 title」交替，约 420 次 layout pass（见 §1.3）。

所以真正值钱的是「**少重渲染 + 去掉强制布局**」，而不是把 `<table>` 换掉。三种做法的投入/收益对比：

| 方案 | 做法 | 预期交互耗时 | 改动量 | 风险 | 结论 |
| --- | --- | --- | --- | --- | --- |
| A 增量修复（§2.1 / 2.3 / 2.4 / 2.5） | 索引预计算、title 两段式、拖拽 rAF 合帧、搜索小写缓存 + 命中按行聚合；不重构渲染结构 | 滚动换窗 ~2–4 ms；拖选每帧 ~4–8 ms（一帧一次 420 格渲染）；搜索每键 ~1–2 ms | `data-grid.tsx` / `shell.tsx` / `match.ts` / `query-result-grid.tsx` 局部改，~150 行 | 低（DOM 结构、样式、事件契约全不变） | **必做**，一天内能拿到绝大部分体感改善 |
| B 渲染层重构（行为保持） | 在 A 之上：① 行组 `GridRow` memo；② 选区状态从 React state 外置为每网格实例的轻量 store（拖选时只给「变化行」加/减类名，不重渲染 React，或只经行级订阅）；③ 行内事件委托（`data-row/col` 读坐标，不建闭包） | 滚动换窗只挂载新进视口 ~15 行 → ~1 ms；**拖选每帧 0 次 React 渲染、< 1 ms**；搜索只重渲染命中变化的行 | 重写 `data-grid.tsx` 内部 + `GridCopyShell` 选区协同，~400–600 行；props/对外行为不变 | 中：复制选区/右键/键盘/编辑/列宽/列置顶/查找定位/窗口化都要回归 | **推荐目标态**：A 之后如果 40–50 列或拖选还想更顺，再做 B；两步合计约等于一次全量重构收益的 90%，成本约 1/4 |
| C 换渲染地基（div 绝对定位虚拟网格 / canvas） | 抛弃 `<table>`：div + transform 定位或 canvas 绘制 | canvas 可撑 10 万行；div 网格 ~1–2 ms | 重写 DataGrid + GridCopyShell + 编辑/双击选词/查找高亮/列宽拖拽/列置顶/复制选区全部适配，~1–2 周 | **高**：文字选择复制、单元格内联编辑、`th` 吸顶、列宽拖拽、32 路由 style-gate、可访问性全部重来；canvas 另需处理 DPR、隐藏暂停、文本选区 | **不做**：500 行（乃至 2–5 千行）用窗口化 DOM 表完全够，收益递减而风险不成比例 |

**建议**：不推倒重来。先做 A（修掉 420 次强制布局这个病态热点 + 拖拽合帧 + 搜索缓存），落地后用 Performance 面板量一帧；若 500×20 下滚动/拖选已达标就停在 A；若列数多（≥30 列）拖选仍掉帧，再做 B 的「选区外置 + 行 memo」，这就是收益最高的收敛点。

### 7.2 多窗口 / 多页签同时打开时的影响（必须一起设计）

宿主事实：每个桌面窗口是独立渲染进程（各自一份 JS 堆、各自插件实例）；同一窗口内 `TabHost` 最多挂载 20 个页签、展示载荷预算 32MB，隐藏页签用 `hidden`（`display:none`）保持挂载；结果区切「消息/摘要」时结果面板也是 `hidden` 不卸载（`query-result-frame.tsx:170`）。据此对三个方案追加约束：

| 维度 | 现状风险 | 方案 A/B 的约束与做法 |
| --- | --- | --- |
| **内存（多窗口 × 多页签）** | 每窗口最多 20 个挂载页签，结果各自 2–4MB 起；若新增「每格小写缓存」并在结果到达时就建，单个 500×20×200 字符网格多 ~2MB，20 页签 × 多窗口会放大到几十 MB | ① 小写缓存**只在查找条打开且 query 非空时惰性构建**，关查找条即释放；② 值本身已是小写（数字、`id`、已小写的文本）直接复用原串引用，不复制；③ 其余索引（`rowKeys` 500 串 ≈ 几十 KB、`incomplete:Set`、`hitsByRow`）随 `result` 用 `useMemo` 派生，结果释放即 GC；④ **不做模块级全局缓存**（否则同窗口多页签共享且永不释放） |
| **隐藏页签 / 隐藏面板的空闲开销** | `hidden` 节点 `clientHeight=0`；现有 `measureWindow` 有 `height<=0` 早退，`useResultColumns` 已用 `useTabVisible` 停后台请求 | 新代码同样遵守：overlay 滚动条、`ResizeObserver` 回调遇 0 尺寸直接 return；**不引入任何 `setInterval` / 常驻 rAF 循环**；滚动同步 rAF 只由 scroll 事件触发，滚动停止即无任务 |
| **后台窗口 CPU** | Chromium 对不可见/被遮挡窗口自动节流 rAF 与渲染 | 所有同步用 rAF（自然被节流）；事件监听只挂在自己的滚动容器/滚动条元素上，不挂 `document` 常驻监听（现有查找条/右键菜单只在打开期间挂，保持不变）；后台窗口静止时 CPU 为 0 |
| **隐藏页签切回** | 保持挂载的隐藏页签切回时不重建 | 窗口化状态 `virtualWindow` 与滚动位置仍留在实例内；overlay 滚动条在 `ResizeObserver` 重新收到非零高度时重算尺寸即可，不依赖全局状态 |
| **多窗口之间的隔离** | 若把选区/查找状态做成模块级单例或共享 store 会串窗口/串页签 | 方案 B 的选区 store 必须是**每个网格实例一份**（`useRef`/闭包内建），随组件卸载销毁；不碰 `window` 级全局变量 |
| **GPU / 合成层** | 每窗口多张宽表格，若随意加 `will-change`、`transform: translateZ(0)` 会为每张表多开合成层、多吃显存 | overlay thumb 仅在自身用 `transform/width` 过渡；**不给 `.db-grid`/`tr`/`td` 加 `will-change` 或 `contain: strict`**；不改 `scrollbar-gutter` 的 15px 常量（查找入口右锚 23px 不动） |

### 7.3 多窗口下的取舍结论

- **A（增量）**：多窗口/多页签下几乎零新增成本（无新常驻资源，缓存随查找会话生灭）。
- **B（行 memo + 选区外置）**：每网格只多一份小 memo 与实例内 store，空闲 0 开销；隐藏页签零重渲染、切回零重建——对多窗口是中性偏好。
- **C（canvas/div 全量重写）**：多窗口反而更差——每个窗口多一块 canvas/合成层显存，隐藏时不自动停渲染需手动暂停，改造成本最高。不推荐。

## 8. 实施记录（2026-12-17 落地）

按批准计划分期执行：阶段 0 基线 → 阶段 1 P1（方案 A 增量）→ 阶段 2 P2 行级 memo **按阶段门跳过**（P1 实测已达标）→ 阶段 3 overlay 滚动条 → 阶段 4 字段候选触发修复 → 阶段 5 回归与收尾。不改渲染地基（方案 C 不做）。

### 8.1 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/client/grid-search/match.ts` | 新增 `SearchIndex` 与 `buildSearchIndex()`（小写复用、行对齐、changed 覆盖、null）；`searchCells` 可接 `index` 走 `includes`，大小写敏感不使用索引；不传 `index` 行为不变 |
| `src/client/query-result-grid.tsx` | 查找索引惰性 `useMemo`（仅查找条打开 + 查询非空 + 查找数据 + 大小写不敏感时构建，清空/关闭即释放）；接入 `GridScrollbars` overlay；查找浮层外点关闭改用事件派发时固定的 `composedPath()`（见 8.4） |
| `src/client/data-grid.tsx` | `VIRTUAL_INITIAL_ROWS` 60→24；`gridIndex` 一次 `useMemo` 预计算 `colIndexOf / rowKeys / incomplete / notWritable / complexKind / identityColumn / binaryIndices`；`lockedCell / lockedReason / display` 改 O(1) 查表（文案与判定顺序逐字保留）；title 扫描两段式（先全读量尺寸、再统一写 `title`，非截断可编辑格仍保留 `双击编辑` title） |
| `src/client/grid-copy/selection.ts` | 新增导出 `sameSelection(a, b)`（含 columns 数组逐项比较） |
| `src/client/grid-copy/shell.tsx` | 框选拖拽合帧：阈值与 `preventDefault` 仍同步，首次移动 `beginDrag()` 一次性处理（`removeAllRanges`/focus 只做一次），移动与松手在 rAF/pointerup 用 `sameSelection` 去重 setState；新增 `overlay` prop（渲染在 `.db-grid-copy` 内、不拦截网格事件） |
| `src/client/grid-scrollbars.tsx`（新） | `GridScrollbars`：右侧/底部双轴 overlay thumb（常态 6px / 激活 10px，2px 内缩，比例长度最小 24px）；`ResizeObserver` + 滚动 rAF 同步；pointermove/pointerleave 监听挂宿主（`.db-grid-copy` 父级），thumb `pointerdown` 截住选区并 `setPointerCapture` 拖拽滚动；滚动后 600ms 自动回落；0 尺寸直接 return；卸载移除全部监听/observer/rAF/timer，无常驻 rAF 或定时器 |
| `src/client/style.css` + `style-css.ts`（重建） | 结果网格原生滚动条隐藏（`scrollbar-width:none` + `::-webkit-scrollbar{width:0;height:0}`，`scrollbar-gutter:auto`）；新增 `.db-grid-scrollbars` / `.db-grid-sb-thumb` 规则；`.db-grid-copy` 加 `position:relative`；`.db-grid-search-fields-item` 加 `flex:none`（见 8.4） |
| `src/client/grid-search/bar.tsx` | 字段候选触发模型：`scope=field` 下聚焦、输入、点击输入框、↑↓（未开先开不动高亮）、从条件下拉切到「查找字段」都打开候选并聚焦输入框；仅选字段 / Esc / 点候选外 / 切回「查找数据」关闭；高亮项在候选列表内滚动到可视区（只滚列表自身）；悬停改 `onMouseMove` 避免滚动后指针悬停覆盖键盘高亮 |
| 测试/验收 | `test/grid-search.test.mjs`（索引等价）、`test/grid-copy.test.mjs`（`sameSelection`）；新增 `scripts/grid-scrollbar-ui-acceptance.mjs`（`npm run test:grid-scrollbar`，6 项）、`scripts/grid-search-fields-ui-acceptance.mjs`（`npm run test:grid-fields`，5 项） |

### 8.2 性能实测（500 行 × 20 列，生产构建 fixture，CDP `Performance.getMetrics`）

| 场景 | 指标 | 基线（HEAD） | P1 后 | 变化 |
| --- | --- | --- | --- | --- |
| 滚动 60 次换窗 | ScriptDuration | 1838 ms（30.6 ms/换窗） | 191 ms（3.2 ms/换窗） | ≈ −90% |
| 滚动 60 次换窗 | TaskDuration | 1991 ms | 365 ms | ≈ −82% |
| 框选拖拽 30 步 | ScriptDuration | 300 ms（10 ms/步） | 24 ms（0.8 ms/步） | ≈ −92% |
| 框选拖拽 30 步 | TaskDuration | 351 ms | 99 ms | ≈ −72% |
| 查找键入 10 键 | ScriptDuration | 174 ms（17.4 ms/键） | 31 ms（3.1 ms/键） | ≈ −82% |
| 查找键入 10 键 | TaskDuration | 199 ms | 62 ms | ≈ −69% |
| 滚动 60 次换窗 | Layout 次数 | 1238 | 60 | ≈ −95% |

行为不变量一致：`rowsRendered=38`、拖拽后选区范围 36 格、`errors=[]`。P1 后滚动/拖拽/键入均已进入个位数毫秒 → 阶段 2（行级 memo）按计划不做。

### 8.3 验收结果

- 通过：`npm run typecheck`、`npm run style:build`、`npm run style:build:check`、`npm run test:grid-scrollbar`（6/6）、`npm run test:grid-fields`（5/5）、`npm run test:grid-copy`、`npm run test:column-pin`、`npm run test:grid-unknown`、`npm run test:ui`、`npm run test:execution-boundary`、单测 `test/grid-search.test.mjs` + `test/grid-copy.test.mjs`（21/21）。
- 多页签/多窗口探针（临时脚本，已删）：2 个 500×20 网格挂载于同窗口不同页签 + 第二个浏览器窗口——隐藏页签不显示 overlay thumb、切换 46 ms 且滚动位置与查找输入保留、互不串扰、卸载后 overlay/监听清理无报错、第二窗口拖 thumb 不影响第一窗口；`pageErrors=[]`。
- 既有环境阻塞（与本次改动无关，均为工作区他人在途改动）：`scripts/style-gate-ui-acceptance.mjs`、`scripts/sql-workspace-ui-acceptance.mjs` 仍 import 已被他人删除的 `src/client/workspace-sources.tsx`，构建失败（`docs/query-redesign-2026-12-17.md:46` 已记载）；`test:behavior` 在 `.db-sql-toolbar` 等待超时（HEAD 版本同样失败）；`test:ui-gate` 在开跑前的 SQL 编辑器等待即超时（`workspace-shell.tsx` 正被他人改到一半，快照停在对象页）；`test:theme-ui` 等待 Kafka 列头超时。以上未改无关脚本。

### 8.4 实施中发现并顺手修掉的 3 处关联缺陷

1. **点选字段候选把整个查找浮层关掉**：`pointerdown` 里 `confirmField` 同步收起候选后节点脱离 DOM，事件冒泡到 document 时 `target.closest('.db-grid-search-popover')` 为 null，被误判为「点了外面」。改为用事件派发时固定的 `composedPath()` 判断内外。
2. **字段候选被 flex 压扁不可滚**：`.db-grid-search-fields` 是 `max-height:240px` 的纵向 flex，20 个字段时子项默认 `flex-shrink:1` 被压到 ~10.5px，列表无滚动条且高亮无法滚动到可视区。子项加 `flex:none` 后恢复 24px 行高、超长可滚。
3. **指针停在候选上时滚动会覆盖键盘高亮**：悬停从 `onMouseEnter` 改 `onMouseMove`，避免列表在静止指针下滚动触发进入事件重置高亮。