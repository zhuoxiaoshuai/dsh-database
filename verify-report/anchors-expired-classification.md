# 失效锚点分类表（137 条：设计稿 57 / 代码 80）

> 只读盘点，未改任何锚点。快照 `tmp/anchors-after-task3.json`；探针 `tmp/task4-probe3~6.mjs`。
> 「命中」= 该片段/其关键 token 在目标文件的全文出现次数（由探针实测，非估计）。

## 设计稿（57 条）

| # | 文档:行 | 目标文件:行 | 片段 | 失效原因 | 建议动作 |
|---|---|---|---|---|---|
| 1 | 02-whole-page-comparison.md:13 | ui-redesign-spec-v2.html:884-885 | `controlMaxHeight:28` | 挂错目标 | 删锚点：谱图源码参数名，spec-v2 无此串 |
| 2 | 02-whole-page-comparison.md:13 | ui-redesign-spec-v2.html:359 | `tableRowMaxHeight:28` | 挂错目标 | 删锚点：谱图源码参数名，spec-v2 无此串 |
| 3 | 06-interaction-acceptance.md:70 | ui-redesign-main-v2.html:759 | `.cm-panel.cm-search` | 类名删了 | 判作废：main-v2 无 .cm-panel.cm-search |
| 4 | 07-completeness-and-regression.md:36 | ui-redesign-main-v2.html:566-584 | `rect.top < 57` | 挂错目标 | 删锚点：JS 表达式，稿中无 getBoundingClientRect |
| 5 | stage-b/spec.md:27 | ui-redesign-spec-v2.html:795 | `collapseResult` | 挂错目标 | 删锚点：collapseResult 是代码参数名 |
| 6 | stage-b/spec.md:68 | ui-redesign-spec-v2.html:666 | `spec-v2#L666` | 行号彻底错 | 删锚点：把锚点自身写成片段 |
| 7 | stage-b/spec.md:69 | ui-redesign-spec-v2.html:992 | `spec-v2#L992` | 行号彻底错 | 删锚点：把锚点自身写成片段 |
| 8 | stage-b/spec.md:145 | ui-redesign-spec-v2.html:795 | `spec-v2#L795` | 行号彻底错 | 删锚点：把锚点自身写成片段 |
| 9 | stage-b/spec.md:147 | ui-redesign-spec-v2.html:511 | `spec-v2#L511` | 行号彻底错 | 删锚点：把锚点自身写成片段 |
| 10 | stage-b/spec.md:187 | ui-redesign-spec-v2.html:114 | `.split` | 挂错目标 | 删锚点：.split 只在 main-v2 L222-223，spec-v2 无 |
| 11 | stage-b/spec.md:220 | ui-redesign-main-v2.html:421 | `.fb-hint{margin-left:auto}` | 行号彻底错 | 更片段：真实 L452 .fb-hint{margin-left:auto;font-size:9.5px...} |
| 12 | stage-c/A-模块切分与并行排期.md:48 | ui-redesign-main-v2.html:726 | `iconToolbar` | 挂错目标 | 删锚点：iconToolbar 是代码参数名 |
| 13 | stage-c/A-模块切分与并行排期.md:48 | ui-redesign-spec-v2.html:315 | `iconToolbar` | 挂错目标 | 删锚点：iconToolbar 是代码参数名 |
| 14 | stage-c/A-模块切分与并行排期.md:48 | ui-redesign-spec-v2.html:510 | `iconToolbar` | 挂错目标 | 删锚点：iconToolbar 是代码参数名 |
| 15 | stage-c/A-模块切分与并行排期.md:48 | ui-redesign-spec-v2.html:994 | `iconToolbar` | 挂错目标 | 删锚点：iconToolbar 是代码参数名 |
| 16 | stage-c/A-模块切分与并行排期.md:48 | ui-redesign-spec-v2.html:496 | `iconToolbar` | 挂错目标 | 删锚点：iconToolbar 是代码参数名 |
| 17 | stage-c/C-逐条问题定位.md:27 | ui-redesign-main-v2.html:162 | `.picker .val{max-width:96px}` | 行号彻底错 | 更片段：真实 L166 .picker .val{...max-width:96px...} |
| 18 | stage-c/C-逐条问题定位.md:38 | ui-redesign-main-v2.html:383 | `.pm-item{height:23px}` | 行号彻底错 | 更片段：真实 L414 .pm-item{...height:23px...} |
| 19 | stage-c/C-逐条问题定位.md:114 | ui-redesign-main-v2.html:820 | `placeholder=数据库/表结构` | 挂错目标 | 删锚点：placeholder 文案不在稿中 |
| 20 | stage-c/C-逐条问题定位.md:114 | ui-redesign-main-v2.html:823 | `placeholder=数据库/表结构` | 挂错目标 | 删锚点：placeholder 文案不在稿中 |
| 21 | stage-c/C-逐条问题定位.md:206 | ui-redesign-main-v2.html:414 | `.pm-item{height:23px;…}` | 非逐字原文 | 更片段：去 … 后按唯一选择器重写 |
| 22 | stage-c/C-逐条问题定位.md:208 | ui-redesign-main-v2.html:414 | `.pm-item{…font-family:var(--f-mono);font-size:12px}` | 非逐字原文 | 更片段：去 … 后按唯一选择器重写 |
| 23 | stage-c/C-逐条问题定位.md:209 | ui-redesign-main-v2.html:413 | `.picker-menu{…background:var(--db-panel)}` | 非逐字原文 | 更片段：去 … 后按唯一选择器重写 |
| 24 | stage-c/C-逐条问题定位.md:210 | ui-redesign-main-v2.html:417 | `.pm-key{height:20px;…}` | 非逐字原文 | 更片段：去 … 后按唯一选择器重写 |
| 25 | stage-c/C-逐条问题定位.md:211 | ui-redesign-main-v2.html:413 | `.pm-key{height:20px;…}` | 非逐字原文 | 更片段：去 … 后按唯一选择器重写 |
| 26 | stage-c/D-navicat对照.md:99 | ui-redesign-spec-v2.html:338 | `:861` | 行号彻底错 | 删锚点：自引用串 :861 |
| 27 | stage-c/D-navicat对照.md:99 | ui-redesign-spec-v2.html:395 | `.db-query-result-foot .db-query-result-search-slot` | 类名删了 | 判作废：spec-v2 无 search-slot |
| 28 | stage-c/D-navicat对照.md:99 | ui-redesign-spec-v2.html:538 | `.db-query-result-grid>.db-query-result-search-slot` | 类名删了 | 判作废：spec-v2 无 search-slot |
| 29 | stage-c/F-真机取证-CtrlF-下拉-层级-结果区.md:79 | ui-redesign-main-v2.html:382 | `.picker-menu{width:186px}` | 行号彻底错 | 更片段：真实 L413 .picker-menu{width:186px...} |
| 30 | stage-c/H-差距归属审计.md:58 | ui-redesign-main-v2.html:207 | `.grid td.is-cell{box-shadow:inset 0 0 0 2px var(--db-accent)}` | 值被改 | 更片段：真实 L275 box-shadow:inset 0 0 0 1px color-mix(...) |
| 31 | stage-c/H-差距归属审计.md:58 | ui-redesign-main-v2.html:258 | `.grid td.is-cell{box-shadow:inset 0 0 0 2px var(--db-accent)}` | 值被改 | 更片段：真实 L275 |
| 32 | stage-c/H-差距归属审计.md:64 | ui-redesign-main-v2.html:839 | `<span class="rtab-close" aria-label="关闭结果页签" title="关闭结果页签（Ctrl+W）">` | 行号彻底错 | 更片段：真实 L869 <button class="rtab-close" aria-label="关闭结果页签 1" |
| 33 | stage-c/H-差距归属审计.md:64 | ui-redesign-main-v2.html:457-461 | `<span class="rtab-close" aria-label="关闭结果页签" title="关闭结果页签（Ctrl+W）">` | 行号彻底错 | 更片段：真实 L869 |
| 34 | stage-c/H-差距归属审计.md:151 | ui-redesign-main-v2.html:24 | `getBoundingClientRect().height <= lineHeight * 1.2` | 挂错目标 | 删锚点：JS 表达式，稿中无 |
| 35 | stage-c/H-差距归属审计.md:151 | ui-redesign-main-v2.html:25 | `getBoundingClientRect().height <= lineHeight * 1.2` | 挂错目标 | 删锚点：JS 表达式，稿中无 |
| 36 | stage-c/cross-module-requests/m06-to-m08-结果页脚几何.md:16 | ui-redesign-main-v2.html:295 | `src/client/styles/m08-11.css#L2` | 挂错目标 | 删锚点：代码文件引用挂到设计稿 |
| 37 | stage-c/cross-module-requests/m06-to-m08-页脚与字段条断言.md:20 | ui-redesign-main-v2.html:957 | `.db-query-result-summary b` | 类名删了 | 判作废：main-v2 无 .db-query-result-summary |
| 38 | stage-c/cross-module-requests/m06-to-m08-页脚与字段条断言.md:20 | ui-redesign-main-v2.html:286 | `.db-query-result-summary b` | 类名删了 | 判作废：main-v2 无 .db-query-result-summary |
| 39 | stage-c/cross-module-requests/m14-to-m07-网格线token.md:17 | ui-redesign-main-v2.html:250 | `var(--db-border-width) solid var(--db-grid-line)` | 值被改 | 更片段：真实 L254 1px solid var(--db-grid-line) |
| 40 | stage-c/cross-module-requests/m14-to-m07-网格线token.md:19 | ui-redesign-main-v2.html:245 | `var(--db-border-width) solid var(--db-line-strong)` | 值被改 | 更片段：真实 L246 1px solid var(--db-line-strong) |
| 41 | stage-c/cross-module-requests/m14-to-m07-网格线token.md:20 | ui-redesign-main-v2.html:241-242 | `border:var(--db-border-width) solid var(--db-line-strong)` | 值被改 | 更片段：真实 L246 |
| 42 | stage-c/final-lines.md:124 | ui-redesign-main-v2.html:585-612 | `<b>D7 · 断点表（main-v2 已落地，样式见 main L585–612）</b>` | 稿子换版 | 判作废：D7 断点表章节已不在稿中 |
| 43 | stage-c/final-lines.md:162 | ui-redesign-main-v2.html:596 | `.cm-findbar .fb-field.rep,.cm-findbar .fb-act{display:none}` | 稿子换版 | 判作废：display:none 规则已删 |
| 44 | stage-c/modules/m02-连接树与搜索树.md:218 | ui-redesign-main-v2.html:129 | `.tree-row{display:flex;align-items:center;gap:4px;…}` | 非逐字原文 | 更片段（m02 暂缓）：去 … 后按唯一选择器重写 |
| 45 | stage-c/modules/m02-连接树与搜索树.md:218 | ui-redesign-narrow-v2.html:119 | `.tree-row{display:flex;align-items:center;gap:4px;…}` | 非逐字原文 | 更片段（m02 暂缓）：去 … 后按唯一选择器重写 |
| 46 | stage-c/modules/m02-连接树与搜索树.md:218 | ui-redesign-spec-v2.html:57 | `.tree-row{display:flex;align-items:center;gap:4px;…}` | 非逐字原文 | 更片段（m02 暂缓）：去 … 后按唯一选择器重写 |
| 47 | stage-c/params/A-result-grid.md:241 | ui-redesign-spec-v2.html:135 | `minWidth` | 挂错目标 | 删锚点：minWidth 是代码参数名 |
| 48 | stage-c/review-stage1.md:237 | ui-redesign-main-v2.html:223 | `.res-head{height:var(--h-rsub)}` | 行号彻底错 | 更片段：真实 L227 .res-head{height:var(--h-rsub)...} |
| 49 | stage-c/review-stage1.md:237 | ui-redesign-main-v2.html:231 | `.res-head{height:var(--h-rsub)}` | 行号彻底错 | 更片段：真实 L227 |
| 50 | stage-c/review-stage1.md:237 | ui-redesign-main-v2.html:382 | `.res-head{height:var(--h-rsub)}` | 行号彻底错 | 更片段：真实 L227 |
| 51 | stage-c/reviews/review-batch1.md:38 | ui-redesign-main-v2.html:237 | `color:var(--db-muted);background:var(--db-nav);border-bottom:1px solid var(--db-line-stron` | 行号彻底错 | 更片段：真实 L229 .rtab{...} |
| 52 | stage-c/reviews/review-batch1.md:55 | ui-redesign-spec-v2.html:171 | `<tr><td>编辑器</td><td>…252（12 行）…` | 非逐字原文 | 判作废：含 … 的表格摘录 |
| 53 | stage-c/reviews/review-batch1.md:56 | ui-redesign-spec-v2.html:317 | `<tr><td>编辑器</td><td>…252（12 行）…` | 非逐字原文 | 判作废：含 … 的表格摘录 |
| 54 | stage-c/reviews/review-batch1.md:57 | ui-redesign-spec-v2.html:513 | `<tr><td>结果头查找条</td>…` | 非逐字原文 | 判作废：含 … 的表格摘录 |
| 55 | stage-c/reviews/review-batch1.md:76 | ui-redesign-main-v2.html:231 | `.rtab-close{width:16px;height:16px}` | 行号彻底错 | 更片段：真实 L235 .rtab-close{width:16px;height:16px;flex:none...} |
| 56 | stage-c/reviews/review-batch1.md:77 | ui-redesign-main-v2.html:225 | `.rtab{…padding:0 6px 0 10px;gap:3px}` | 非逐字原文 | 更片段：去 … 后按唯一选择器重写 |
| 57 | stage-c/shared-components.md:66 | ui-redesign-main-v2.html:51-53 | `size={11..15}` | 非逐字原文 | 判作废：size={11..15} 是区间写法 |

- 删锚点｜挂错目标：16
- 更片段｜行号彻底错：11
- 更片段｜非逐字原文：6
- 判作废｜类名删了：5
- 删锚点｜行号彻底错：5
- 更片段｜值被改：5
- 判作废｜非逐字原文：4
- 更片段（m02 暂缓）｜非逐字原文：3
- 判作废｜稿子换版：2

## 代码（80 条）

| # | 文档:行 | 目标文件:行 | 片段 | 失效原因 | 建议动作 |
|---|---|---|---|---|---|
| 1 | 02-whole-page-comparison.md:104 | package.json:96 | `http://127.0.0.1:<port>/` | 值被改 | 判作废：package.json 全文无 127.0.0.1 |
| 2 | 02-whole-page-comparison.md:128 | database-workspace.tsx:94 | `:hover` | 挂错目标 | 删锚点：:hover 是 CSS 伪类 |
| 3 | 03-state-matrix.md:22 | sql-workspace-tab.tsx:681 | `<pre class="db-cell-detail">` | 挂错目标 | 删锚点：非目标文件原文 |
| 4 | 04-layer-assertions.md:23 | m10-07.css:2 | `min-height:21` | 挂错目标 | 删锚点：m10-07 该行是 .db-object-tab，状态行在 m09-10 |
| 5 | 04-layer-assertions.md:23 | source-workspace.tsx:113 | `min-height:21` | 挂错目标 | 删锚点：tsx 无 CSS 声明 |
| 6 | 04-layer-assertions.md:109 | m10-07.css:2 | `min-height:21px` | 挂错目标 | 删锚点：状态行不在 m10-07 |
| 7 | 04-layer-assertions.md:109 | m13-05.css:2 | `padding:4px 12px` | 值被改 | 更片段：真实 L2 padding:8px 12px |
| 8 | 06-interaction-acceptance.md:46 | query-result-grid.tsx:92-105 | `input[aria-label="在当前结果中查找"]` | 挂错目标 | 删锚点：该 aria-label 实际在 grid-search/bar.tsx:68 |
| 9 | 06-interaction-acceptance.md:46 | bar.tsx:17-23 | `input[aria-label="在当前结果中查找"]` | 挂错目标 | 删锚点：非目标文件原文 |
| 10 | 06-interaction-acceptance.md:47 | bar.tsx:24-30 | `input.value` | 值被改 | 删锚点：input.value 已改为 selectionRange 写法 |
| 11 | 06-interaction-acceptance.md:48 | bar.tsx:36-39 | `acceptance-shared.mjs#escClosePass / clearKeepPass` | 挂错目标 | 删锚点：代码/脚本引用挂到组件 |
| 12 | 06-interaction-acceptance.md:49 | bar.tsx:16 | `countMatch` | 类名删了 | 删锚点：countMatch 已不存在 |
| 13 | 06-interaction-acceptance.md:50 | data-grid.tsx:199-201 | `.db-object-column-resizer` | 挂错目标 | 删锚点：CSS 类不在 tsx（在 style.css 分片） |
| 14 | 06-interaction-acceptance.md:51 | data-grid.tsx:202-205 | `.db-object-column-resizer{position:absolute;top:0;right:0;bottom:0;width:7px` | 挂错目标 | 删锚点：CSS 声明不在 tsx |
| 15 | 06-interaction-acceptance.md:53 | data-grid.tsx:218-222 | `.db-cell-editor` | 挂错目标 | 删锚点：CSS 类不在 tsx |
| 16 | 06-interaction-acceptance.md:54 | data-grid.tsx:222 | `.db-cell-editor` | 挂错目标 | 删锚点：CSS 类不在 tsx |
| 17 | 06-interaction-acceptance.md:65 | database-workspace.tsx:74 | `click('关闭提示')` | 挂错目标 | 删锚点：关闭提示 实际在 ai-executions.tsx:376 |
| 18 | 06-interaction-acceptance.md:70 | query-result-grid.tsx:92-111 | `.db-grid-search` | 挂错目标 | 删锚点：.db-grid-search 是 CSS 类 |
| 19 | stage-b/tasks.md:13 | sql-workspace-tab.tsx:82 | `useState(true)` | 挂错目标 | 删锚点：非目标文件原文 |
| 20 | stage-c/A-模块切分与并行排期.md:27 | connection-tree-list.tsx:192-197 | `<div className="db-sidebar-toolbar db-connection-search-toolbar">` | 类名删了 | 判作废：已改为 <ConnectionTreeToolbar> 组件 |
| 21 | stage-c/C-逐条问题定位.md:101 | ui-region-acceptance.mjs:650-685 | `...searchKeymap` | 类名删了 | 删锚点：searchKeymap 已不存在 |
| 22 | stage-c/C-逐条问题定位.md:114 | sql-toolbar-schema-table.tsx:65-88 | `placeholder=数据库/表结构` | 值被改 | 更片段：真实 L69 placeholder="数据库" |
| 23 | stage-c/H-差距归属审计.md:57 | m07-01.css:9 | `#DCE4DF` | 值被改 | 更片段：真实 L9 已 token 化为 var(--db-line) |
| 24 | stage-c/H-差距归属审计.md:58 | m07-05.css:12 | `outline:1px solid var(--db-accent);outline-offset:-1px` | 值被改 | 更片段：真实 L13 outline:1px solid color-mix(...) |
| 25 | stage-c/H-差距归属审计.md:61 | query-result-frame.tsx:86-96 | `GRID_COL_MIN_WIDTH=88` | 类名删了 | 删锚点：GRID_COL_MIN_WIDTH 已不存在 |
| 26 | stage-c/H-差距归属审计.md:64 | query-result-frame.tsx:97-110 | `role=tab` | 行号彻底错 | 更片段：真实 L120 role="tab" |
| 27 | stage-c/H-差距归属审计.md:66 | bar.tsx:46-97 | `.fb-scope` | 挂错目标 | 删锚点：.fb-scope 是设计稿类，组件用其它类名 |
| 28 | stage-c/H-差距归属审计.md:68 | m06-03.css:7-13 | `--db-rtab-height:24px` | 值被改 | 删锚点：24px 字面量已 token 化，定义不在本分片 |
| 29 | stage-c/H-差距归属审计.md:70 | m03-07.css:4 | `.db-structure-pane .db-grid th/td{min-width:0}` | 值被改 | 更片段：真实 L4 选择器带 .db-sql-tab 前缀 |
| 30 | stage-c/H-差距归属审计.md:92 | data-grid.tsx:173 | `max(88, 列名实测宽 + 16)` | 非逐字原文 | 删锚点：散文表达式，非代码原文 |
| 31 | stage-c/H2-模块变更单.md:70 | db-table.ts:62-71 | `? fitColumnWidths(measuredWidths, availableWidth` | 值被改 | 删锚点：函数签名在 L54，片段是 JSX 三元式 |
| 32 | stage-c/H2-模块变更单.md:79 | m07-10.css:3 | `border-right: var(--db-border-width) solid var(--db-grid-line)` | 行号彻底错 | 更片段：真实 L5 .db-row-number{border-right:...} |
| 33 | stage-c/H2-模块变更单.md:79 | m07-01.css:9 | `border-right: var(--db-border-width) solid var(--db-grid-line)` | 行号彻底错 | 更片段：真实 L11 .db-row-number{border-right:...} |
| 34 | stage-c/H2-模块变更单.md:86 | m07-05.css:12 | `outline:1px solid accent;outline-offset:-1px` | 值被改 | 更片段：真实 L13，accent 为简写 |
| 35 | stage-c/H2-模块变更单.md:94 | query-result-frame.tsx:85-93 | `aria-label="单元格编辑器"` | 类名删了 | 删锚点：无 aria-label="单元格编辑器" |
| 36 | stage-c/H2-模块变更单.md:96 | query-result-frame.tsx:85-93 | `aria-label="单元格编辑器"` | 类名删了 | 删锚点：无 aria-label="单元格编辑器" |
| 37 | stage-c/H2-模块变更单.md:103 | data-grid.tsx:173 | `.ce-foot` | 挂错目标 | 删锚点：.ce-foot 是 CSS 类 |
| 38 | stage-c/H2-模块变更单.md:159 | m07-result-grid.mjs:89 | `na: 未实现` | 行号彻底错 | 判作废：L89 是 cellColor，na: 未实现 已改写 |
| 39 | stage-c/H2-模块变更单.md:177 | m07-result-grid.mjs:116 | `:141` | 行号彻底错 | 删锚点：自引用串 :141 |
| 40 | stage-c/H2-模块变更单.md:184 | m06-result-head.mjs:311 | `:435` | 行号彻底错 | 删锚点：自引用串 :435 |
| 41 | stage-c/H2-模块变更单.md:186 | m05-editor.mjs:235 | `:489` | 行号彻底错 | 删锚点：自引用串 :489 |
| 42 | stage-c/H2-模块变更单.md:188 | m09-frame.mjs:200 | `:265` | 行号彻底错 | 删锚点：自引用串 :265 |
| 43 | stage-c/cross-module-requests/m06-to-m08-页脚与字段条断言.md:21 | m08-11.css:2 | `m06-to-m08-结果页脚几何.md` | 挂错目标 | 删锚点：把文档名挂到 CSS 分片 |
| 44 | stage-c/m00-seam-check.md:43 | sql-workspace-tab.tsx:658 | `handleClear` | 类名删了 | 删锚点：handleClear 已不存在 |
| 45 | stage-c/m00-seam-check.md:112 | connection-tree-list.tsx:192-197 | `<div className="db-sidebar-toolbar db-connection-search-toolbar">` | 类名删了 | 判作废：已改为 <ConnectionTreeToolbar> |
| 46 | stage-c/m11-m14-fixture/spec.md:17 | source-workspace.tsx:181 | `QueriesPage` | 类名删了 | 删锚点：QueriesPage 已不存在 |
| 47 | stage-c/m11-m14-fixture/spec.md:21 | merge-panel.tsx:235 | `.db-merge-block` | 行号彻底错 | 更片段：真实 L244 className="db-merge-block" |
| 48 | stage-c/m11-m14-fixture/spec.md:157 | m14-36.css:20 | `.db-workbench textarea/summary/[tabindex="0"]:focus-visible` | 值被改 | 更片段：真实 L21 :where(.db-workbench) :where(textarea):focus-visible |
| 49 | stage-c/modules/m02-连接树与搜索树.md:208 | m02-29.css:2 | `.db-conn-tree .db-tree-icon{width:13px;height:13px}` | 挂错目标 | 删锚点（m02 暂缓）：CSS 类/声明不在该文件 |
| 50 | stage-c/modules/m02-连接树与搜索树.md:208 | m02-08.css:4 | `width:16px;height:16px` | 值被改 | 更片段（m02 暂缓）：已 token 化为 var(--db-tree-icon) |
| 51 | stage-c/modules/m02-连接树与搜索树.md:214 | m02-07.css:14 | `width:6px;height:6px` | 值被改 | 更片段（m02 暂缓）：分片内声明顺序变化 |
| 52 | stage-c/modules/m02-连接树与搜索树.md:308 | m02-15.css:6 | `.db-workbench .db-conn-tree button.db-tree-label{…min-height:24px…}` | 非逐字原文 | 更片段（m02 暂缓）：含 … 摘录，L6 有对应规则 |
| 53 | stage-c/modules/m02-连接树与搜索树.md:430 | connection-tree-branch.tsx:123 | `.db-tree-hint` | 挂错目标 | 删锚点（m02 暂缓）：.db-tree-hint 是 CSS 类 |
| 54 | stage-c/modules/m02-连接树与搜索树.md:554 | m02-07.css:20 | `bottom === P-SPIN-MARK-OFF` | 挂错目标 | 删锚点（m02 暂缓）：CSS 分片里挂 JS 表达式 |
| 55 | stage-c/modules/m02-连接树与搜索树.md:611 | m02-15.css:5 | `font-size:13px` | 值被改 | 更片段（m02 暂缓）：L5 无 13px 字面量 |
| 56 | stage-c/modules/m02-连接树与搜索树.md:612 | m02-15.css:6 | `min-height:24px` | 值被改 | 更片段（m02 暂缓）：L6 无 24px 字面量 |
| 57 | stage-c/modules/m02-连接树与搜索树.md:803 | m02-15.css:8 | `<small className="db-search-tree-count">` | 挂错目标 | 删锚点（m02 暂缓）：CSS 分片里挂 JSX |
| 58 | stage-c/modules/m02-连接树与搜索树.md:803 | m02-22.css:2 | `<small className="db-search-tree-count">` | 挂错目标 | 删锚点（m02 暂缓）：CSS 分片里挂 JSX |
| 59 | stage-c/modules/m02-连接树与搜索树.md:875 | m02-08.css:4 | `width:16px;height:16px` | 值被改 | 更片段（m02 暂缓）：已 token 化 |
| 60 | stage-c/modules/m02-连接树与搜索树.md:875 | m02-29.css:2 | `width:13px;height:13px` | 值被改 | 更片段（m02 暂缓）：无 13px 字面量 |
| 61 | stage-c/modules/m02-连接树与搜索树.md:875 | m02-15.css:8 | `font:500 12px/1 var(--db-font)` | 值被改 | 更片段（m02 暂缓）：无 font:500 12px 字面量 |
| 62 | stage-c/modules/m02-连接树与搜索树.md:875 | m02-22.css:2 | `font-weight:400` | 值被改 | 更片段（m02 暂缓）：无 font-weight:400 字面量 |
| 63 | stage-c/modules/m02-连接树与搜索树.md:875 | m02-07.css:14 | `width:6px;height:6px` | 值被改 | 更片段（m02 暂缓）：声明顺序变化 |
| 64 | stage-c/modules/m09-工作台外壳与状态栏.md:217 | m09-17.css:2 | `background:var(--db-warn)` | 值被改 | 更片段：L2 实为 background:var(--db-line-strong) |
| 65 | stage-c/modules/m09-工作台外壳与状态栏.md:259 | m10-07.css:2 | `gap:10px` | 挂错目标 | 删锚点：状态行声明不在 m10-07 |
| 66 | stage-c/modules/m09-工作台外壳与状态栏.md:260 | m10-07.css:2 | `padding:0 9px` | 挂错目标 | 删锚点：状态行声明不在 m10-07 |
| 67 | stage-c/modules/m09-工作台外壳与状态栏.md:261 | m10-07.css:2 | `border-top:var(--db-border-width) solid var(--db-line)` | 挂错目标 | 删锚点：状态行声明不在 m10-07 |
| 68 | stage-c/modules/m09-工作台外壳与状态栏.md:262 | m10-07.css:2 | `background:var(--db-nav)` | 挂错目标 | 删锚点：状态行声明不在 m10-07 |
| 69 | stage-c/modules/m09-工作台外壳与状态栏.md:263 | m10-07.css:2 | `color:var(--db-muted)` | 挂错目标 | 删锚点：状态行声明不在 m10-07 |
| 70 | stage-c/modules/m09-工作台外壳与状态栏.md:368 | m14-65.css:2 | `background:var(--db-hover)` | 值被改 | 更片段：L2 实为 background:var(--db-warn) |
| 71 | stage-c/modules/m09-工作台外壳与状态栏.md:388 | m06-18.css:2 | `border-left:var(--db-border-width) solid var(--db-line)` | 值被改 | 删锚点：L2 实为 :hover 背景，无 border-left |
| 72 | stage-c/review-stage1.md:101 | sql-run-workspace.tsx:164-189 | `footClassName` | 类名删了 | 删锚点：footClassName 已不存在 |
| 73 | stage-c/review-stage2.md:35 | sql-workspace-tab.tsx:669 | `toolbarExtra={<>…</>}` | 非逐字原文 | 判作废：toolbarExtra={<>…</>} 摘录 |
| 74 | stage-c/review-stage2.md:147 | sql-run-workspace.tsx:202 | `<SqlEditor>` | 行号彻底错 | 更片段：真实 L203 <SqlEditor formatRef= |
| 75 | stage-c/review-stage3.md:192 | sql-workspace-tab.tsx:655 | `railRun` | 类名删了 | 删锚点：railRun 已不存在 |
| 76 | stage-c/reviews/review-batch1-rulings.md:63 | data-grid.tsx:201 | `.db-grid` | 行号彻底错 | 更片段：真实 L222/223 db-grid-scroll / db-grid db-data-grid |
| 77 | stage-c/shared-components.md:60 | search-field.tsx:5 | `Search size={11}` | 值被改 | 更片段：真实 L7 <Search size={15}/> |
| 78 | stage-c/shared-components.md:60 | queries-page.tsx:194 | `Search size={11}` | 挂错目标 | 删锚点：该页用 <SearchField>，无 <Search size= |
| 79 | stage-c/shared-components.md:62 | key-table.tsx:132 | `ConfirmWriteDialog` | 类名删了 | 删锚点：ConfirmWriteDialog 已不存在 |
| 80 | stage-c/shared-components.md:63 | ai-executions.tsx:376 | `.db-workspace-toast` | 挂错目标 | 删锚点：.db-workspace-toast 是 CSS 类 |

- 删锚点｜挂错目标：25
- 更片段｜值被改：10
- 删锚点｜类名删了：10
- 更片段（m02 暂缓）｜值被改：9
- 更片段｜行号彻底错：6
- 删锚点（m02 暂缓）｜挂错目标：5
- 删锚点｜值被改：4
- 删锚点｜行号彻底错：4
- 判作废｜类名删了：2
- 判作废｜值被改：1
- 删锚点｜非逐字原文：1
- 判作废｜行号彻底错：1
- 更片段（m02 暂缓）｜非逐字原文：1
- 判作废｜非逐字原文：1

