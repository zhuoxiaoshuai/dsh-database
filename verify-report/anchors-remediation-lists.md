# 失效锚点处置三清单（按 2026-11-15 裁决执行）

> 口径：保留证据、不许静默清零。`anchors-baseline.json` 未动。
> 探针：`tmp/designref-map.json`、`tmp/wrong-target-candidates.json`、`tmp/nonoriginal-assertion-map.json`、`tmp/nofragment-split.json`。
> 量具口径不变：`MISMATCH=0` 为闸门；`DRIFT` / `NO-FRAGMENT` 只报数。

---

## ① 设计稿 7 条「换版真删」：全部 voided 留痕

结论先说：**7 条里只有 2 条是「v4.3 换版后确实不存在」；另外 5 条不是设计稿删除，而是挂错目标/自引用解析错位。**
按「保留证据」原则，7 条都保留原引用并标 `voided`；其中 5 条同时补了可命中的替代锚点，不让依据随坐标一起丢。

| # | 文档:行 | 原引用（文件:行） | 原片段 | voided 依据（实测） | 替代依据（若存在） |
|---|---|---|---|---|---|
| 1 | 06-interaction-acceptance.md:70 | main-v2:759 | `.cm-panel.cm-search` | L759 是树行「查询」，全文无 `.cm-panel.cm-search`；该串是 CodeMirror 运行时类 | main-v2 L1311 `② 结果网格：Ctrl+F` |
| 2 | stage-c/D-navicat对照.md:99 | spec-v2:395 | `.db-query-result-foot .db-query-result-search-slot` | 解析错位：裸 `L395` 被前一个 `spec-v2` 认领；设计稿无此串 | style.css L396（同名规则） |
| 3 | 同上:99 | spec-v2:538 | `.db-query-result-grid>.db-query-result-search-slot` | 同上；设计稿无此串 | style.css L539（同名规则） |
| 4 | cross-module-requests/m06-to-m08-页脚与字段条断言.md:20 | main-v2:957 | `.db-query-result-summary b` | L957 是 `.ce-body`；main-v2 与 style.css 均无 `summary b` | 无 |
| 5 | 同上:20 | main-v2:286 | `.db-query-result-summary b` | L286 是 `.pager b`；main-v2 与 style.css 均无 `summary b` | 无 |
| 6 | stage-c/final-lines.md:124 | main-v2:585-612 | `<b>D7 · 断点表（main-v2 已落地，样式见 main L585–612）</b>` | 段落自述里的 `main L585–612` 被解析成 main-v2 锚点；原文实际在 spec-v2 L348 | spec-v2 L348 `D7 · 断点表` |
| 7 | stage-c/final-lines.md:162 | main-v2:596 | `.cm-findbar .fb-field.rep,.cm-findbar .fb-act{display:none}` | L596 是历史行号；现行规则在 L1839-1842 且 `.fb-act` 带 `:not([aria-pressed])` | main-v2 L1839-1842 `.cm-findbar .fb-field.rep,` |

### 「待重写 designRef」断言 id 清单（针对这 7 条）

**空。** 全量比对 `scripts/verify-modules/*.mjs` 的 216 条 `designRef`，没有任何一条引用
`main-v2 L759 / L957 / L286 / L585–612 / L596` 或 `spec-v2 L395 / L538`（见 `tmp/designref-map.json`）。
这 7 条是文档内锚点，不是断言的设计出处；因此不需要模块侧重写 designRef。

> 真正需要模块侧重写的 designRef 在 ③：`spec-v2#L861`（5 条）与 `spec-v2#L666`（2 条）。

---

## ② 代码类 30 条「挂错目标」：先按能否逐字命中二分

处置口径：能命中 → 改挂到真实文件+行；命不中 → voided 留痕；m02 文件暂缓，只列不改。

| # | 文档:行 | 原目标:行 | 片段 | 判定 | 真实落点 | 依据 |
|---|---|---|---|---|---|---|
| 02 | 02-whole-page-comparison.md:128 | database-workspace.tsx:94 | `:hover` | voided | — | 伪类不是该文件原文（散文写法） |
| 03 | 03-state-matrix.md:22 | sql-workspace-tab.tsx:681 | `<pre class="db-cell-detail">` | 改挂 | sql-workspace-tab.tsx:756 | 实为 `<pre className="db-cell-detail">` |
| 04 | 04-layer-assertions.md:23 | m10-07.css:2 | `min-height:21` | 改挂 | m09-10.css:9 | `.db-shell-status{...min-height:21px}` |
| 05 | 04-layer-assertions.md:23 | source-workspace.tsx:113 | `min-height:21` | 改挂 | m09-10.css:9 | tsx 无该声明；状态行在 m09-10 |
| 06 | 04-layer-assertions.md:109 | m10-07.css:2 | `min-height:21px` | 改挂 | m09-10.css:9 | 同上 |
| 08 | 06-interaction-acceptance.md:46 | query-result-grid.tsx:92-105 | `input[aria-label="在当前结果中查找"]` | 改挂 | grid-search/bar.tsx:68 | 唯一命中 |
| 09 | 06-interaction-acceptance.md:46 | bar.tsx:17-23 | 同上 | 改挂 | grid-search/bar.tsx:68 | 同文件行号偏了 |
| 11 | 06-interaction-acceptance.md:48 | bar.tsx:36-39 | `acceptance-shared.mjs#escClosePass / clearKeepPass` | 改挂 | scripts/lib/acceptance-shared.mjs:102 / :107 | 两个导出真实存在 |
| 13 | 06-interaction-acceptance.md:50 | data-grid.tsx:199 | `.db-object-column-resizer` | 改挂 | style.css:740 | 选择器唯一命中 |
| 14 | 06-interaction-acceptance.md:51 | data-grid.tsx:202 | 同上 | 改挂 | style.css:740 | 同上 |
| 15 | 06-interaction-acceptance.md:53 | data-grid.tsx:218 | `.db-cell-editor` | 改挂 | style.css:535 | `td input.db-cell-editor` 唯一命中 |
| 16 | 06-interaction-acceptance.md:54 | data-grid.tsx:222 | 同上 | 改挂 | style.css:535 | 同上 |
| 17 | 06-interaction-acceptance.md:65 | database-workspace.tsx:74 | `click('关闭提示')` | 改挂 | workspace/shell/database-workspace.tsx:305 | `aria-label="关闭提示"` |
| 18 | 06-interaction-acceptance.md:70 | query-result-grid.tsx:92 | `.db-grid-search` | 改挂 | style.css:399 | CSS 类唯一命中 |
| 19 | stage-b/tasks.md:13 | sql-workspace-tab.tsx:82 | `useState(true)` | 改挂 | sql-workspace-tab.tsx:85 | 已执行，现为 `useState(false)` |
| 27 | stage-c/H-差距归属审计.md:66 | bar.tsx:46-97 | `.fb-scope` | voided | — | 设计类，代码未实现（全仓 0 命中） |
| 37 | stage-c/H2-模块变更单.md:103 | data-grid.tsx:173 | `.ce-foot` | voided | — | 全仓 0 命中（变更单原文即写「cell-editor 0 命中」） |
| 43 | cross-module-requests/m06-to-m08-页脚与字段条断言.md:21 | m08-11.css:2 | `m06-to-m08-结果页脚几何.md` | 删自引用 | — | 文档名不是代码片段 |
| 49 | modules/m02-连接树与搜索树.md:208 | m02-29.css:2 | `.db-conn-tree .db-tree-icon{width:13px;height:13px}` | 暂缓（m02） | 待核：m02-29 无 13px，实为 14px | 不碰 m02 文件 |
| 53 | modules/m02-连接树与搜索树.md:430 | connection-tree-branch.tsx:123 | `.db-tree-hint` | 暂缓（m02） | 待核：全仓 0 命中 | 不碰 m02 文件 |
| 54 | modules/m02-连接树与搜索树.md:554 | m02-07.css:20 | `bottom === P-SPIN-MARK-OFF` | 暂缓（m02） | — | JS 表达式挂 CSS，判 voided |
| 57 | modules/m02-连接树与搜索树.md:803 | m02-15.css:8 | `<small className="db-search-tree-count">` | 暂缓（m02） | 全仓 0 命中 | 判 voided |
| 58 | modules/m02-连接树与搜索树.md:803 | m02-22.css:2 | 同上 | 暂缓（m02） | 全仓 0 命中 | 判 voided |
| 65 | modules/m09-工作台外壳与状态栏.md:259 | m10-07.css:2 | `gap:10px` | 改挂 | m09-10.css:9 | 状态行唯一落点 |
| 66 | modules/m09-工作台外壳与状态栏.md:260 | m10-07.css:2 | `padding:0 9px` | 改挂 | m09-10.css:9 | 同上 |
| 67 | modules/m09-工作台外壳与状态栏.md:261 | m10-07.css:2 | `border-top:var(--db-border-width) solid var(--db-line)` | 改挂 | m09-10.css:9 | 同上 |
| 68 | modules/m09-工作台外壳与状态栏.md:262 | m10-07.css:2 | `background:var(--db-nav)` | 改挂 | m09-10.css:9 | 同上 |
| 69 | modules/m09-工作台外壳与状态栏.md:263 | m10-07.css:2 | `color:var(--db-muted)` | 改挂 | m09-10.css:9 | 同上 |
| 78 | stage-c/shared-components.md:60 | queries-page.tsx:194 | `Search size={11}` | 改挂 | grid-search/bar.tsx:63 | 该页用 SearchField；真实命中在 grid-search |
| 80 | stage-c/shared-components.md:63 | ai-executions.tsx:376 | `.db-workspace-toast` | 改挂 | style.css:135 | CSS 类唯一命中 |

小计：改挂 21 / voided 3 / 删自引用 1 / m02 暂缓 5。

收尾补充两条（改挂后复跑发现的残留）：
- #80 原目标 `ai-executions.tsx:376` 仍留在证据列会继续报 MISMATCH；已改为纯文本并注明「原记 `db-toast-close` 已作废：该串全仓 0 命中；该行现为对等查询横幅关闭按钮」，对应改挂目标 `style.css:135` 保留。
- `03-state-matrix.md:23` 的 `sql-workspace-tab.tsx L756、L761` 因源码并发改动整体下移 1 行，已改为 `L757、L762`。

### 断言 designRef 例外核对

- 21 条改挂目标里，**没有一条**与某条断言的 `designRef` 指向同一 `文件:行`（比对 `tmp/designref-map.json` 的 `codeRefs`）。
- 名称级重叠只有 `.db-object-column-resizer` / `.db-cell-editor` / `.db-grid-search`：断言 `m07-*` 的 mutation 里也用了这些类名，但都是同一个 CSS 类，不涉及「组件常量 vs CSS 同名片段」的身份错位。
- 因此本轮例外清单为空；无需挂起等待模块侧确认。

---

## ③ 「从来不是设计稿原文」21 条：分两类

### A. 纯自引用（5 条，可直接去锚点）

| 文档:行 | 原写法 | 建议 |
|---|---|---|
| stage-b/spec.md:68 | `spec-v2#L666` | 去反引号，改纯文本 `spec-v2 第 666 行`（已勘误：实为 §16.5 技术落位标题；Esc 语义见第 698 行） |
| stage-b/spec.md:69 | `spec-v2#L992` | 去反引号，改纯文本 `spec-v2 第 992 行`（已勘误：实为右栏图标轨证据条目） |
| stage-b/spec.md:145 | `spec-v2#L795` | 去反引号，改纯文本 `spec-v2 第 795 行`（已勘误：实为字段详情能力行） |
| stage-b/spec.md:147 | `spec-v2#L511` | 去反引号，改纯文本 `spec-v2 第 511 行`（已勘误：实为「搜索」页签删除行） |
| stage-c/D-navicat对照.md:99 | `:861` | 去反引号，改纯文本 `第 861 行`（原文已标「已勘误」） |

### B. 被断言当作出处引用的参数名/表达式（16 条）

| 文档:行 | 失效引用 | 断言 id | 建议改成什么 |
|---|---|---|---|
| 02-whole-page-comparison.md:13 | `controlMaxHeight:28` | 无 | 去反引号；真实出处 `scripts/style-gate-metrics.mjs` L194/L452 |
| 02-whole-page-comparison.md:13 | `tableRowMaxHeight:28` | 无 | 去反引号；真实出处同文件 L344/L457 |
| 07-completeness-and-regression.md:36 | `rect.top < 57` | 无 | 去反引号，改纯文本判据；设计参照保留 main-v2 L566-584 |
| stage-b/spec.md:27 | `collapseResult` | 无 | 去反引号（代码参数名）；恢复条设计出处改用 spec-v2 L823 |
| stage-b/spec.md:187 | `.split` | 无 | 改挂 main-v2 L222 `.split{height:4px`；spec-v2 114 改纯文本 |
| stage-c/A-模块切分与并行排期.md:48 | `iconToolbar` ×5（main-v2 L726、spec-v2 L315/L496/L510/L994） | 无 | 去反引号；5 个设计行号改纯文本（当前片段不是设计原文） |
| stage-c/C-逐条问题定位.md:114 | `placeholder=数据库/表结构` ×2（main-v2 L820/L823） | 无 | 改挂 `sql-toolbar-schema-table.tsx:69` `placeholder="数据库"` |
| stage-c/H-差距归属审计.md:151 | `getBoundingClientRect().height <= lineHeight * 1.2` ×2（main-v2 L24/L25） | m09-V8（文档口径；verify-modules 未见同 id） | 去反引号；判据本身保留，设计出处另记 main-v2 L24/L25 |
| cross-module-requests/m06-to-m08-结果页脚几何.md:16 | `src/client/styles/m08-11.css#L2` | 无 | 改挂 `src/client/styles/m08-11.css:2`；main-v2 L295 改纯文本 |
| stage-c/params/A-result-grid.md:241 | `minWidth` | 无 | 去反引号（代码参数名）；设计行 spec-v2 L135 改纯文本 |

### 顺带查出的「断言 designRef 失效」清单（本次真正需要模块侧重写的）

| 断言 id | 现 designRef | 失效原因 | 建议 |
|---|---|---|---|
| M08-V1 | `spec-v2#L861` | L861 是「单元格编辑器」行；条带顺序在 L898 | 改 `spec-v2#L898` |
| M08-V2 | `spec-v2#L861` | 同上 | 改 `spec-v2#L898` |
| M08-V6 | `spec-v2#L861` | 同上 | 改 `spec-v2#L898` |
| M08-I1 | `spec-v2#L861` | 同上 | 改 `spec-v2#L898` |
| M08-I2 | `spec-v2#L861` | 同上 | 改 `spec-v2#L898` |
| M08-F4 | `spec-v2#L666` | L666 是 §16.5 标题；Esc 语义在 L698 | 改 `spec-v2#L698` |
| M08-I4 | `spec-v2#L666` | 同上 | 改 `spec-v2#L698` |

> 这 7 条是「断言 designRef 为空/失效」的真实来源，需模块侧决定重写或作废。

---

## ④ NO-FRAGMENT=154 二分类

| 分类 | 条数 | 说明 |
|---|---|---|
| 行内有反引号片段、但没分给这条锚点 | **90** | 多为同一引用簇里片段被前一个锚点领走；属「本来有原文但没抄」 |
| 整行只有文件行号/散文 | **64** | 无任何反引号片段；按新规矩应补片段或作废（本轮不动） |

按量具 `sub` 细分：`design/UNBOUND 77`、`code/CODE-NO-FRAGMENT 48`、`design/PROSE 27`、`design/SHARED-PARENTHESIS 2`。

---

## ⑤ 量具结果（改前 / 改后，`anchors-baseline.json` 未动）

| 快照 | OK | DRIFT | MISMATCH | NO-FRAGMENT | FILE-MISSING | ARCHIVED |
|---|---|---|---|---|---|---|
| 改前 `tmp/anchors-after-task3.json` | 922 | 52 | **147** | 154 | 7 | 775 |
| 本轮改后 `tmp/anchors-after-task5c.json` | 942 | 52 | **100** | 158 | 7 | 775 |
| 再复跑 `tmp/anchors-final.json`（含并发会话改动） | 945 | 52 | **104** | 159 | 7 | 775 |

- 本轮净减少 MISMATCH 47 条；新增锚点 29 条中 19 条直接 OK。
- **OK→非 OK 回归**：仅 1 条 `03-state-matrix.md:24 query-result-frame.tsx:66`，原因是源码文件被并发会话于 08:53 改动、该行整体下移 4 行（`empty = <EmptyState>` 现于 L70），量具判 DRIFT（行号位移，不计错），非本轮文档改动引入。
- **NO-FRAGMENT 154→158/159 全部来自 `stage-b/spec.md`**（4→8→9 条）。该文件被并发会话改写、新增锚点无片段；不是本轮改动造成的增加。
- **task5d 比 task5c 多的 4 条 MISMATCH** 来自并发会话改的 `deviations.md`（+5）与 `m06-结果头与结果页脚.md`（+1），本轮未触碰这两个文件的对应行。
- 剩余 MISMATCH 主要仍是 80 条「值被改 / 非逐字原文」类与 `search-field.tsx:5`、`04-layer-assertions.md:109 m13-05.css` 等超出本轮三分裁范围的项。

### 复跑命令

```powershell
node scripts/anchors-check.mjs --json > tmp/anchors-final.json
node tmp/compare-anchors-b.mjs tmp/anchors-final.json
```
