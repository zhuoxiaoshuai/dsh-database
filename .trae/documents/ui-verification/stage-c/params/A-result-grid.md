# A · 结果网格参数表（第一批）

> **行号基线（2026-11-15 v4.3）**：本文全部设计行号按 `v4.3` 复核 —— main `D32A7D21` / narrow `33D55F94` / spec `FA8BC31E`，与 `final-lines.md` 一致，`final-lines-audit.cjs` 实测 `OK=88 BAD=0`。v4.3 只做同行替换 + 文末追加，既有行号未移动，本文 **0 处命中 8 个变更行、0 条行号被改写**；命中 `final-lines` 的 51 处已确认，未覆盖的 31 处（去重 22）列入 `coverage/line-backfill-log.md` §3「待回填」，不按相邻行猜。

> 定位：本表是后续 UI 断言的**唯一取值来源**。每行给出「值 + 单位 + 出处 + 状态」，状态只有三种：`实测` / `设计值` / `UNMEASURED`。
> 冲突不在一行里二选一，统一登记到 §11，由 Leader 裁决后再回收进表。

## 0 状态口径与出处缩略语

| 状态 | 含义 | 可信度 |
| --- | --- | --- |
| 实测 | 本机 Chromium（Playwright，1440×900 / 1024×800 / 575×800，DPR=1，浅色+深色）对真实渲染结果读 `getComputedStyle` / `getBoundingClientRect` | 最高，可直接写断言 |
| 设计值 | 只存在于设计稿 / 规范，当前实现未落地或未测 | 中，写断言前必须先落实现或补测 |
| UNMEASURED | 现有手段测不出，附「怎么测」 | 不可写断言 |

出处缩略语：

| 缩写 | 实际路径 |
| --- | --- |
| M#L | `.trae/documents/ui-redesign-main-v2.html` 行号 |
| S#L | `.trae/documents/ui-redesign-spec-v2.html` 行号 |
| C#L | `src/client/style.css` 行号 |
| T#L | `src/client/workspace/parts/theme/theme-tokens.ts` 行号 |
| D#L | `src/client/data-grid.tsx` 行号 |
| F#L | `src/shared/cell-format.mjs` 行号 |
| P1 | `evidence/probe-3tier.json`（三档布局 + 表头/单元格样式） |
| P2 | `evidence/probe-large-scroll.json`（5000 行滚动 + 挂载件） |
| P3 | `evidence/probe-states.json`（浅/深两态 + 选中三态 + 焦点） |
| P4 | `evidence/probe-split-ledger.json`（分栏高度总账 + navicat 截图像素扫描） |
| GA7 | `.trae/documents/ui-verification/regions/GA-07.md` |
| N-shot | navicat 真机截图 `..._7bc6a361-...image.png`（**原始 1661×574，缩放比未知**，故只用于定性判断，不用于取 px 值） |

### 0.1 证据与复现

本轮测量脚本为一次性脚本，按「只写文档、不改仓库」的要求**未入库**（不是遗漏）。证据以 JSON 快照形式随交付冻结在 `evidence/`，重建步骤见 §13。

---

## 1 表头（thead th）

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 表头.高度 | 27 | px | P1 `contexts[*].headCellStyle.height`=27；C#L109 `height:var(--db-row-head)`；C#L65 `--db-row-head:27px`；M#L24 `--h-rhead:27px` | 实测 |
| 表头.底色（浅） | `#FBFCFB`（`--db-panel`） | hex | P3 `light.th.backgroundColor`=rgb(251,252,251)；C#L109 `background:var(--db-panel)`；T#L15 | 实测（**当前实现值；C-01 已裁决改用设计值，断言不得再取本行**） |
| 表头.底色（深） | `#202823`（`--db-panel`） | hex | P3 `dark.th.backgroundColor`=rgb(32,40,35)；T#L32 | 实测（同上，C-01 后作废） |
| 表头.设计底色 | 浅 `#EEF2F0` / 深 `#242E28`（`--db-nav`） | hex | M#L238 `background:var(--db-nav)`；S#L171「导航/悬停 … 左栏、页签条、表头」；T#L16/T#L33 | 设计值（**C-01 已裁决采用本行作为断言值**） |
| 表头.文字色（浅） | `#596A61`（`--db-muted`） | hex | P3 `light.th.color`=rgb(89,106,97)；C#L109 | 实测 |
| 表头.文字色（深） | `#A7B6AC` | hex | P3 `dark.th.color`=rgb(167,182,172) | 实测 |
| 表头.字号 | 12 | px | P1/P3 `fontSize`=12px；C#L109；M#L237 | 实测 |
| 表头.字重 | 600 | — | P1/P3 `fontWeight`=600；C#L109；M#L237 | 实测 |
| 表头.字距 | 0.3 | px | P3 `letterSpacing`=0.3px；C#L109；M#L237 | 实测 |
| 表头.行高 | 18 | px | P1 `headCellStyle.lineHeight`=18px（sticky 表头不参与行高计算，仅文字盒） | 实测 |
| 表头.内边距 | 0 8 | px | P1 `padding:"0px 8px"`；C#L109；M#L237 | 实测 |
| 表头.与数据区分隔线 | 1px solid `--db-line-strong`（浅 `#C3CFC8` / 深 `#47594D`） | px/hex | P3 `th.borderBottomColor`=rgb(195,207,200)/rgb(71,89,77)；C#L109；M#L238 | 实测 |
| 表头.右侧竖线 | 0（无） | px | P1/P3 `th.borderRightWidth`=0px；设计 M#L238 为 `1px solid var(--db-line-strong)` | 实测（缺设计线，见 C-02） |
| 表头.吸顶 | `position:sticky; top:0; z-index:1` | — | C#L109 | 实测（CSS 生效，滚动时表头不动） |
| 表头.最小列宽 | 80 | px | C#L109 `min-width:80px`（th 自身）；列宽实际由 colgroup 决定，见 §6 | 实测 |
| 表头.排序/菜单入口 | 无内置（列头不加按钮） | — | C#L109 无交互子节点；GA7-L10 | 实测 |
| 表头.行号列宽 | 36 | px | P1 `columns[0]`=36；D#L18 `GRID_ROW_NUMBER_WIDTH=36` | 实测 |
| 表头.行号列对齐 | 右对齐 + mono 12px | — | P3 `rowSel.rnBox.textAlign`="right"、`fontFamily`=Consolas；M#L244 | 实测 |
| 表头.列选中态 | 底 `--db-tint` + 字 `--db-accent` + 底边 2px accent | hex/px | C#L804 `th.is-column-selected`；M#L240-241 两级（col-in-sel=tint / col-current=tree-sel） | 实测（实现只做一级，见 C-03） |

## 2 数据行（tbody td）

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 数据行.行高 | 23 | px | P1 `cellStyle.height`=23、`rowHeights`=[23,23,23]；C#L112 `height:calc(var(--db-row-height) - 1px)`+1px 边框；C#L65 `--db-row-height:23px`；M#L24 `--row-grid:23px` | 实测 |
| 数据行.行文字行高 | 22 | px | P1 `cellStyle.lineHeight`=22px；C#L112 `line-height:calc(23 - 1px)` | 实测 |
| 数据行.斑马线 | 无 | — | C#L112-113 只有 `:hover`；全表仅 C#L916 `.db-redis-key-grid` 有 `nth-child(even)` | 实测 |
| 数据行.悬停底色 | `--db-hover`（浅 `#E8EEEB` / 深 `#2E3A32`） | hex | C#L113 `tbody tr:hover`；T#L16/T#L33 | 实测 |
| 数据行.文字色（浅） | `#26352F`（`--db-text`） | hex | P3 `light.td.color`=rgb(38,53,47)；C#L112 | 实测 |
| 数据行.文字色（深） | `#E0E8E2` | hex | P3 `dark.td.color`=rgb(224,232,226) | 实测 |
| 数据行.字号 | 12 | px | P1 `fontSize`=12px；C#L107 `font-size:var(--db-font-size)`、C#L188 | 实测 |
| 数据行.等宽数字 | `font-variant-numeric:tabular-nums` | — | P3 `td.fontVariantNumeric`="tabular-nums"；C#L112 | 实测 |
| 数据行.数字对齐 | 左对齐（默认） | — | P3 `td.textAlign`="start"；设计 M#L242 `.grid td.num{text-align:right}` | 实测（**C-04 已裁决：维持左对齐**，设计值不采用，等 D32 元数据） |
| 数据行.NULL 显示 | 文本 `NULL`，`<em class="db-null">` 斜体 + mono 12px + `--db-muted` | — | D#L191；C#L117 | 实测 |
| 数据行.空串显示 | 文本 `""`，同 `.db-null` 样式 | — | D#L192；C#L117 | 实测 |
| 数据行.长文本截断 | 显示上限 80 字符，超出以 `…` 收尾 | 字符 | F#L2 `GRID_CELL_LIMIT=80`；F#L51-65 | 实测（源码常量） |
| 数据行.截断提示 | 仅真被截断时挂 `title`，且 title 自身限 2000 字符加 `…` | 字符 | D#L15 `CELL_TITLE_LIMIT=2000`；D#L196-199 | 实测（源码常量） |
| 数据行.单元格内边距 | 0 8 | px | P1 `cellStyle.padding`="0px 8px"；C#L112；M#L243 | 实测 |
| 数据行.文本溢出 | `overflow:hidden; text-overflow:ellipsis; white-space:nowrap` | — | P1 `cellStyle`；C#L107/C#L112 | 实测 |
| 数据行.垂直对齐 | middle | — | P1 `verticalAlign`="middle"；C#L112 | 实测 |
| 数据行.最大可见行数 | 由容器高度决定（5000 行实测 scrollHeight 115027） | px | P2 `scroll.scrollH`=115027、`clientH`=505；`23×5000+27=115027` 对得上 | 实测 |

## 3 单元格边界

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 边界.横向线 | 1px solid `--db-line`（浅 `#DCE4DF` / 深 `#354239`），**落在每格下侧** `border-bottom` | px/hex | P1 `td.borderBottom`="1px solid rgb(220,228,223)"；C#L112；设计 M#L254 为 `border-bottom:1px solid var(--db-grid-line)` | 实测（**色值不符设计**：随 C-02 同批改为 `--db-grid-line` 浅 `#D2DCD6` / 深 `#3E4C43`） |
| 边界.竖向线（数据列之间） | 0（无） | px | P1/P3 `td.borderRightWidth`=0px；设计 M#L254 为 `border-right:1px solid var(--db-grid-line)` | 实测（**数据列之间没有竖线 ⇒ 只有横线、没有列边界**，见 C-02） |
| 边界.竖向线（行号列右侧） | 1px solid `--db-line` | px | 实测 `td.db-row-number` 有右边线；C#L114、C#L972 | 实测（**段位与色值不符合设计，见 C-13**） |
| 边界.竖向线（行号列右侧）· 设计值 | 数据段 1px `--db-grid-line`（浅 `#D2DCD6` / 深 `#3E4C43`）；表头段 1px `--db-line-strong`（浅 `#C3CFC8` / 深 `#47594D`） | px/hex | M#L255 `td.rownum{border-right:1px solid var(--db-grid-line)}`、M#L256 `th.rownum{border-right-color:var(--db-line-strong)}`；m07 §3.4 E09.border-right、§7.2 V-05 | 设计值（开发项，见 C-13） |
| 边界.相邻单元格是否合并 | 不合并：`border-collapse:separate; border-spacing:0` | — | P1 `tableLayout`；P3 `grid.borderCollapse`="separate"；C#L107；M#L235 | 实测 |
| 边界.1px 归属 | 横向归单元格自身 `border-bottom`（非共享边）；设计另给每格 `border-right`，最右列 `border-right:0`，由表格外沿补 1px | — | M#L243、M#L245-246 | 设计值 |
| 边界.表格右外沿 | `box-shadow:1px 0 0 var(--db-line-strong)`（浅 `#C3CFC8` / 深 `#47594D`） | px/hex | P3 `grid.boxShadow`="rgb(195,207,200) 1px 0px 0px 0px"；C#L107；M#L235/M#L245 | 实测 |
| 边界.左外沿 | 0（行号列贴容器左缘） | px | P1 `gridRowNumber.x`=0；C#L107 无左侧阴影 | 实测 |
| 边界.表头下沿强度 | 强线 `--db-line-strong`，比行线 `--db-line` 深一档 | hex | P3 `th.borderBottomColor`=rgb(195,207,200) vs `td`=rgb(220,228,223)；S#L205「强调线（表头下沿）用 line-strong」 | 实测 |

## 4 选中三态

> 设计口径（M#L251-258）：三态互斥，优先级 = 焦点框 > 区域 > 整行 > 命中 > 悬停。实现口径见下，二者不一致处已单列。

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 整行选中.底色（浅） | `#CCDED4`（`--db-row-sel`） | hex | P3 `rowSel.tdBg`=rgb(204,222,212)；C#L722（tr）/C#L725（td，底色实际画在单元格上） | 实测 |
| 整行选中.底色（深） | `#405D4C` | hex | P3 `dark.rowSel.tdBg`=rgb(64,93,76)；T#L33 | 实测 |
| 整行选中.文字色 | 继承 `--db-text`（浅 `#26352F` / 深 `#E0E8E2`），不反白 | hex | P3 `rowSel.tdColor`；C#L725 | 实测 |
| 整行选中.行号列指示条 | `inset 2px 0 0 --db-accent`（浅 `#496C5D` / 深 `#94B6A2`）+ 行号文字转 `--db-text` | px/hex | P3 `rowSel.rnBox.boxShadow`="rgb(73,108,93) 2px 0px 0px 0px inset"；C#L726（选择器为 `.db-data-grid`，结果表同时带 `db-grid db-data-grid`）；M#L250 | 实测 |
| 整行选中.边框 | 无额外边框 | — | C#L722 `box-shadow:none` | 实测 |
| 整行选中.悬停保持 | 悬停不改变选中底色 | — | C#L723 | 实测 |
| 当前单元格.边框（浅） | `outline:1px solid #496C5D; outline-offset:-1px`（内嵌） | px/hex | P3 `cellSel.outline`="1px solid rgb(73,108,93)"、`outlineOffset`="-1px"；C#L511 | 实测 |
| 当前单元格.边框（深） | `1px solid #94B6A2`，offset -1 | px/hex | P3 `dark.cellSel.outline`="1px solid rgb(148,182,162)" | 实测 |
| 当前单元格.底色 | 不单独设色，随整行选中底（点击单元格同时置 `tr.is-active`） | — | P3 `cellSel.trClass`="is-active"、`bg`=rgb(204,222,212) | 实测 |
| 当前单元格.设计口径 | 2px 内描边；落在区域选中内改反白描边 | px | M#L254、M#L258 | 设计值（实现 1px，见 C-05） |
| 区域矩形.底色 | 无填充（仅描边） | — | C#L778 `td.is-cell-range{outline:1px solid accent 55%}` | 实测（**当前实现；C-06 已裁决改用设计值，断言不得取本行**） |
| 区域矩形.描边 | `1px solid color-mix(accent 55%)`，offset -1 | px | C#L778 | 实测（同上，C-06 后作废） |
| 区域矩形.设计口径 | 实底 `--db-accent`（浅 `#496C5D` / 深 `#94B6A2`）+ 反白 `--db-on-accent`（浅 `#FFFFFF` / 深 `#18251D`）+ 块内保留浅线；当前格改 2px 反白描边 | hex/px | M#L252、M#L255-258；T#L20/T#L36 | 设计值（**C-06 已裁决采用本行作为断言值**） |
| 区域矩形.可触发性 | Shift+点击后 `td.is-cell-range` 命中数 = 0 | 个 | P3 `states.rangeSel.count`=0 | UNMEASURED（触发方式未知；测法：确认是否走拖拽/Shift+方向键，用 CDP 录制 pointerdown→pointermove 序列，或在 `query-result-grid.tsx` 找 `is-cell-range` 写入点） |
| 列选中.底色 | `--db-tint`（浅 `#E8EFEB` / 深 `#2C3B31`） | hex | C#L804；M#L240 | 实测（CSS 层） |
| 列选中.下划线 | `inset 0 -2px --db-accent` | px | C#L804 | 实测（CSS 层） |
| 命中态.底色 | `--db-warn-tint`（浅 `#F4EDDD` / 深 `#3A3323`） | hex | C#L513；D#L187-188 | 实测（CSS 层） |
| 命中态.当前命中 | 底色同上 + `inset 0 0 0 2px --db-warn` | px | C#L514；D#L187 | 实测（CSS 层） |
| 改动态.底色 | `color-mix(in srgb, --db-warn 22%, --db-panel)` | hex | C#L512 | 实测（CSS 层） |
| 三态互斥 | 未实现优先级仲裁（实现靠类名叠加，无「焦点 > 区域 > 整行」判定） | — | C#L511-514 与 C#L722-726 并存，无互斥规则 | 设计值（M#L251-254） |

## 5 焦点框

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 焦点.网格容器 | `outline:2px solid --db-accent; outline-offset:2px`，且 `tabIndex=0` 可聚焦 | px | P3 `gridFocus`="2px solid rgb(73,108,93)" offset 2px、tabIndex 0；C#L70；D#L200 | 实测 |
| 焦点.线宽 | 2 | px | P3 `gridFocus.outline` | 实测 |
| 焦点.是否内嵌 | 否，`outline-offset:2px` 外扩（父级 `overflow:hidden`，外扩部分可能被裁） | px | P3；C#L70；C#L516 父级 `overflow:hidden` | 实测（裁切实测见 §12 U-03） |
| 焦点.按钮/输入/下拉 | `2px solid --db-accent; outline-offset:2px` | px | C#L70 | 实测 |
| 焦点.单元格内联编辑框 | 不用 outline，改 1px `--db-accent` 边框，`inset:0` 铺满单元格 | px | C#L515（`input.db-cell-editor`） | 实测（CSS 层） |
| 焦点.查找输入框 | 仅改边框色为 accent，`outline:none` | — | C#L1665-1666；M#L429 `.fb-field:focus-within` | 实测 |
| 焦点.单元格自身 | 无独立焦点环（焦点环只挂在滚动容器上） | — | 对比 C#L511 与 C#L70 | 实测 |

## 6 列宽与溢出

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 列宽.行号列 | 36 | px | P1 `columns[0]`=36；D#L18 | 实测 |
| 列宽.最小列宽 | 88 | px | D#L19 `GRID_COL_MIN_WIDTH=88`；P1 575 档 `columns`=36,88,92,91,88,88,92 | 实测 |
| 列宽.单列上限 | 320 | px | D#L24 `GRID_COL_MAX_WIDTH=320`；P1 1440 档最宽列=320 | 实测 |
| 列宽.未测到内容时的兜底 | 160 | px | D#L28 `GRID_COL_DEFAULT_WIDTH=160` | 实测（源码常量） |
| 列宽.采样行数 | 50 | 行 | D#L26 `GRID_COL_SAMPLE_ROWS=50` | 实测（源码常量） |
| 列宽.测量方式 | canvas 实测文本像素宽，夹在 [88,320]，再加 `GRID_CELL_PADDING_X=16` 与 `GRID_COL_WIDTH_SLACK=2` | px | D#L29、D#L32、D#L298-309 | 实测（源码） |
| 列宽.表格宽度 | 内联 `width = 36 + Σ列宽`（覆盖 C#L107 的 `width:100%`），`min-width:0`，`table-layout:fixed` | px | D#L129、D#L201；P1 `tableLayout`={tableLayout:fixed, width:"852px"}；C#L107 | 实测 |
| 列宽.余量处理 | 列宽总和 < 容器 → 表格不拉伸，**右侧留白**（1440 留白 588；1024 留白 172） | px | P1 1440 `grid.w`=852 vs `gridScroll.w`=1440；1024 `grid.w`=852 vs 1024 | 实测 |
| 列宽.右侧是否留白 | 是（空白区可点选、不画竖线，仅外沿 1px 阴影贴着表格右边） | — | P1；C#L107 | 实测 |
| 列宽.溢出策略 | 列宽总和 > 容器 → `fitColumnWidths` 压到 ≥88；575 档压成 92/91/88/88/92 后总宽恰为 575，**无横向滚动** | px | D#L124；P1 575 `grid.w`=575、P2 `scroll.scrollWidth`=575 | 实测 |
| 列宽.横向滚动出现条件 | 容器宽度 < 36 + 88×列数 时出现 | px | D#L19/D#L124 推算（未实测到该临界宽度） | UNMEASURED（测法：把视口按 8px 递减到 320，记录 `.db-grid-scroll.scrollWidth > clientWidth` 的最小宽度） |
| 列宽.拖拽 | th 可 `resize:horizontal`；拖拽上限 `COLUMN_RESIZE_MAX_WIDTH`，下限取 `min(88, 默认宽)` | px | C#L109；D#L135-136；S#L289（1:1 拖拽） | 实测（CSS/源码） |
| 列宽.拖拽上限具体值 | 见 `use-column-resize.ts` 常量 | px | `src/client/workspace/parts/hooks/use-column-resize.ts` | UNMEASURED（本批未读该文件；测法：读常量后按 S#L289 用 pointer 序列验证 1:1） |

## 7 滚动条

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 滚动条.滚动容器 | `.db-grid-scroll`：`flex:1; overflow:auto; min-height:0; overscroll-behavior:contain` | — | C#L105 | 实测 |
| 滚动条.容器嵌套 | 外层 `.db-grid-copy`（`flex:1`，复制/选中承载）→ 内层 `.db-grid-scroll`（实际滚动体）→ `table.db-grid` | — | 本轮补测 1440 `kids[0].html` = `db-grid-copy > db-grid-scroll > table`；C#L517、C#L775 | 实测 |
| 滚动条.大结果容器 | 5000 行场景容器类名为 `.db-grid-copy`（`flex:1`，同样是滚动容器） | — | P2 `afterClick.kids[0].cls`="db-grid-copy"；C#L517、C#L775 | 实测 |
| 滚动条.占宽 | 0（overlay，`offsetWidth - clientWidth = 0`） | px | P2 `scroll.vScrollbar`=0；`scrollbarWidth`="auto" | 实测 |
| 滚动条.自定义样式 | 无 `::-webkit-scrollbar` 规则（仅 `.db-query-tabs` 有 `scrollbar-width:thin`） | — | C#L6；全表无 scrollbar 伪元素规则 | 实测 |
| 滚动条.槽位预留变量 | `--db-scrollbar-gutter:15px` | px | C#L65 | 实测（声明存在，结果网格未引用，用途待确认） |
| 滚动条.滚动到底的可见性 | `scrollHeight 115027 / clientHeight 505`，虚拟滚动未见 | 行 | P2 | 实测（无虚拟化；5000 行全量 DOM） |

## 8 结果页脚状态栏

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 页脚.高度 | 25（固定，min=max=25） | px | P1 `foot.h`=25；C#L1606 `height/min-height/max-height:25px` | 实测 |
| 页脚.单行约束 | `flex-wrap:nowrap; overflow:hidden` | — | C#L1606 | 实测 |
| 页脚.底色 | `--db-panel`（浅 `#FBFCFB` / 深 `#202823`） | hex | P3 `foot.backgroundColor`；C#L369 | 实测 |
| 页脚.上边框 | 1px solid `--db-line` | px/hex | P3 `foot.borderTopColor`=rgb(220,228,223)/rgb(53,66,57)；C#L369 | 实测 |
| 页脚.内边距 | 0 8 | px | C#L369；P1 `footSummary.x`=8 | 实测 |
| 页脚.摘要区 | `flex:0 0 auto; max-width:none; white-space:nowrap`，实测盒 69.1×18 | px | P1 `footSummary`；C#L1607 | 实测 |
| 页脚.动作组 | `flex:1 1 auto; min-width:0; nowrap; overflow:hidden`，实测 x=85.1 起 | px | P1 `footActions`；C#L1608-1609 | 实测 |
| 页脚.提示文案 | `flex:0 1 auto; max-width:180px; 省略号` | px | C#L1610 | 实测（CSS 层） |
| 页脚.设计高度 | 24 | px | M#L266 `.res-foot{height:24px}` | 设计值（实现 25，见 C-07） |
| 页脚.状态栏行数 | 1 | 行 | P1 三档 `foot.h` 均为 25 | 实测 |
| 页脚.窄栏动作组右缘 | 575：x=85.1 w=481.9 → right=567（=575-8） | px | P1 575 `footActions` | 实测 |

## 9 结果区查找条

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 查找条.高度 | 26 | px | P1 `footOpen[*].search.h`=26；C#L384；M#L425；S#L317 | 实测 |
| 查找条.旧「弹层」口径 | **作废**：曾按「Ctrl+F 才挂载的弹层」记录，实际为常驻槽位（见下一行） | — | 本轮补测推翻；C#L383 注释 | 作废（原因：把页脚内的条件槽误当成唯一槽位，漏看网格内常驻槽） |
| 查找条.挂载方式 | **常驻**：`.db-query-result-grid` 内槽位固定 26 高、`display:flex`，内部含 `.db-grid-search`；`Ctrl+F` 只负责聚焦，不负责挂载 | — | 本轮补测（1440 基础态子节点 = `db-grid-copy` 537 + `search-slot` 26）；C#L384 | 实测 |
| 查找条.双槽结构 | 网格内槽常驻；页脚内同名槽 `.db-query-result-foot .db-query-result-search-slot` 在无查找时 `display:none` | — | P1 `footChildren[0].display`="none"；C#L381-382 | 实测（两处同名槽位，产品保留哪一处待确认：U-09） |
| 查找条.位置 | 网格可视区之下、单元格预览条之上（基础态 1440: y=849；选中后 1440: y=825.5；1024/575: y=725.5） | px | 本轮补测 `search-slot` box y=849/1440；P1 `footOpen`；P2 `afterClick.kids` 顺序 = grid-copy → search-slot → preview-bar | 实测 |
| 查找条.设计位置 | 网格下方（M#L424/871），但 S#L317 文字写「结果头之下、表头之上」 | — | M#L424；S#L317 | 设计值冲突（见 C-08） |
| 查找条.槽位样式 | 26 高、`padding:0 8px`、上边框 1px `--db-line`、底色 `--db-bg` | px/hex | C#L519 | 实测（CSS 层） |
| 查找条.输入框 | 外框 172×20（含 1px 边框），字号 11，`padding:0 5px`，边框 `--db-line-strong`，底 `--db-surface` | px | C#L527（覆盖 C#L386 的 11em/12px 基规则）；与设计 M#L427/L430 一致 | 实测（CSS 层） |
| 查找条.命中计数 | `min-width:34px; 10px; tabular-nums` | px | C#L528；M#L431 | 实测 |
| 查找条.上/下一个按钮 | 高 19，`padding:0 5px`，10px 字号 | px | C#L529；M#L432 | 实测 |
| 查找条.Esc 提示 | 纯文本 10px `--db-placeholder`，`margin-left:auto` 贴右，高 13，含 `.db-kbd` 键帽 | px | C#L1671、C#L1675；M#L436 | 实测 |
| 查找条.关闭行为 | Esc 后槽位 `:empty` → `display:none`，整行卸载（不是隐藏输入框） | — | C#L382、C#L522；C#L383 注释「默认常驻，不是弹层」 | 实测（CSS 层） |
| 查找条.对网格可视高的影响 | 查找条占 26 后网格可视高减少 26（挤压网格，不覆盖内容） | px | P2 `grid-copy` 481 + 26 + 24 = 531（575 档） | 实测 |

## 10 单元格编辑器

> 术语对齐：本项目的「单元格编辑器」= 选中后的 24px 预览条 + 展开的字段详情面板（CellDetailViewer）；双击直接进内联编辑。设计稿另给了一个浮层承载形态。

| 要素.属性 | 值 | 单位 | 出处 | 状态 |
| --- | --- | --- | --- | --- |
| 编辑器.入口 | 单击单元格 → 底部 24px 预览条；双击 → 内联编辑 | — | P2 `afterClick.bar`（单击后出现）；C#L530；S#L267/S#L296 | 实测 |
| 编辑器.预览条高度 | 24（min=max=24） | px | P2 `afterClick.barStyle.height`="24px"；C#L530；M#L525 | 实测 |
| 编辑器.预览条位置 | 网格下方，紧贴页脚之上（1440: y=851；1024/575: y=751） | px | P2 `afterClick.bar.y`=751（575）；P1 推算 1440=851 | 实测 |
| 编辑器.预览条内容排版 | mono 12px/24、`gap:8`、`padding:0 8px`，值区 `flex:1` 单行省略 | — | C#L530-535 | 实测 |
| 编辑器.预览条上边框 | 1px `--db-line`；深色改用 `--db-control-line`（深色下 line 对 panel 仅 1.43:1） | px/hex | C#L530、C#L532 | 实测 |
| 编辑器.面板默认高度 | 150（头 25 + 视图条 25 + 正文 76 + 脚 24） | px | M#L179-180；S#L296 | 设计值 |
| 编辑器.面板头部高度 | 25 | px | C#L540 `height/min-height:25px`；M#L466 | 实测（CSS 层） |
| 编辑器.面板拖高缝 | 4 | px | C#L538 `height:4px`；S#L537「网格 → 查找条 26 → 分隔条 4 → 字段详情 150」 | 实测（CSS 层） |
| 编辑器.浮层形态 | `absolute; top:28px; right:6px; 420×300` | px | M#L463 | 设计值（实现未采用浮层，见 C-10） |
| 编辑器.浮层头部 | 25 | px | M#L466 | 设计值 |
| 编辑器.按钮布局 | 头右动作组（gap 4）+ 底部「应用到单元格」主按钮；只写当前单元格，无取消/关闭，Esc 收起为预览条 | — | M#L543-545、M#L557；S#L296-297 | 设计值 |
| 编辑器.内联输入框尺寸 | 铺满单元格（`inset:0; width/height:100%`），无独立测量值 | px | C#L515 | UNMEASURED（渲染时未出现：`input.db-cell-editor` 在 fixture 双击后为 null，需可写列 + allowInsert 才有；测法：用可编辑结果集或真机在 `data-editable="true"` 单元格双击，读 `getBoundingClientRect`） |
| 编辑器.不可编辑原因条 | 常驻输入上方，先说明再禁用「应用到单元格」 | — | M#L1020；S#L274 | 设计值 |

---

## 11 冲突与差异登记（别名表：每条只有一个最终口径，作废条目保留编号但标「作废（原因）」，不得再被引用）

| 编号 | 项 | 设计值 | 实测值 | 影响 | 裁决 |
| --- | --- | --- | --- | --- | --- |
| C-01 | 表头底色 | `--db-nav` `#EEF2F0`（M#L238、S#L171） | `--db-panel` `#FBFCFB` | 表头与数据区同色，只靠 1px 强线分隔；navicat 表头是明显灰底带 | **已裁决 → 开发项**：改 `--db-nav`。GA-07-C01 原口径判错，验收改为从本表取值 |
| C-02 | 竖线缺失 | 每格 `border-right:1px --db-grid-line`（浅 `#D2DCD6` / 深 `#3E4C43`），最右列由外沿收口（M#L246/L254/L258）；token 由复审 REQ-09 / B-04 统一改判，原 `--db-line` 读数作废 | `border-right:0` | 网格没有列边界，直接决定「看起来是不是表格」 | **已裁决 → 开发项**：每格 1px 统一画在**单元格右边界**，表头画**下边界**，避免相邻两格各画 1px 变粗 |
| C-03 | 列选中层级 | 两级：col-in-sel(tint) / col-current(tree-sel + text) | 一级 tint + 2px 下划线 | 当前列不可辨 | 有出处（M#L240-241）→ 开发项（低优先） |
| C-04 | 数字右对齐 | `.grid td.num{text-align:right}`（M#L242） | 全部左对齐（仅 tabular-nums） | 数值列读数效率低 | **已裁决 → 维持左对齐**；挂 D32，等 MySQL 补齐列元数据后统一做，不做按类型的半套实现 |
| C-05 | 当前单元格形态 | 实底 `--db-accent` + `--db-on-accent` 反白，另加 `inset 0 0 0 1px color-mix(on-accent 42%)` 作高 DPI 兜底（M#L270-275；原记「2px 内描边」系旧稿注释行误读，作废） | 仅 `outline:1px --db-accent; offset:-1` 无填充（C#L511 附近） | 23px 行里选中格偏弱 | 有出处 → 开发项（低优先，与 C-06 同批） |
| C-06 | 区域选中形态 | 实底 accent + 反白 + 内留浅线（M#L252/255-258） | 空心 1px 描边、无填充（C#L778） | 与 navicat 差异最大的一项 | **已裁决 → 开发项**：改实底 accent + 反白。Shift+点击命中 0 个属**功能缺口 → 待办**，不进样式批 |
| C-07 | 页脚高度 | 24（M#L266） | 25（已裁决单行 25，C#L1606） | 已裁决项 | 维持 25，设计稿记为已知偏差 |
| C-08 | 查找条位置 | M#L424/871：网格下方；S#L317：结果头之下、表头之上 | 网格下方（常驻 26，实测） | 两处设计文档自相矛盾 | 有出处且实测支持 → 按「网格下方」定稿；S#L317 文字列为文档修正项 |
| C-09 | 查找输入框尺寸/字号 | 172×20 / 11px（M#L427/L430） | 172×20 / 11px（C#L527 覆盖了 C#L386 的 11em/12px 基规则） | 无 | **作废（无差异）**：复核源码后发现已按设计对齐，此条最初按基规则误判 |
| C-10 | 单元格编辑器承载形态 | 底部 150 面板 + 可选 420×300 浮层（M#L463） | 只有底部 24px 预览条 + 可展开面板 | 浮层入口未实现 | 无出处（S#L296 明确不新增按钮）→ M#L463 标注弃用，**浮层形态作废**，不列开发项 |
| C-11 | 结果子页签刻度 | 设计内部矛盾：`--h-tab:26`（通用页签）vs `--h-rsub:25`（结果条） | 头 25（=24+1）、页签 24 | 与标准页签差 2px | **已裁决 → 维持 24，断言锁 24**（取值见 B 表 §1 页签条 `h=24`），断言注释标「设计定稿后复核」。理由：① navicat 侧证据不可换算——截图为 1661×574，缩放比未知（1.5x/2x 均不自洽），页签条像素无法折成 CSS px，按规则「navicat 有证据」不成立；② 设计稿自身 26 与 25 冲突（26 的页签放进 25 的条会溢出）；③ 若取 26，结果头会从 25 顶到 27，连带 `--db-rtab-height` 6 处调用。**矛盾处登记为设计缺陷，交设计线统一；实现侧不动，6 处连带改动不启动** |
| C-12 | 表行/表头 28/24 的历史口径 | — | 实测 23/27（表头 27、行 23） | 记忆库条目与结果网格测量相反 | **已裁决 → 按组件分档，记忆条目不作废**：结果网格 = 表头 27 / 表行 23（设计 M#L24/L25 + 三档实测 + navicat 表头 26 旁证）；对象页与其他普通表格沿用 表头 24 / 表行 28（9.8.2 节记忆口径）。两档各自成立，禁止用一档去否定另一档 |
| C-13 | 行号列右竖线（缺行 + 未分档） | 数据段 1px `--db-grid-line`（浅 `#D2DCD6` / 深 `#3E4C43`）；表头段 1px `--db-line-strong`（浅 `#C3CFC8` / 深 `#47594D`）（M#L255、M#L256） | 1px `--db-line`（`#DCE4DF`），表头段与数据段同色同档 | 行号列是固定列，缺稳定边界后滚动态行号与数据列视觉粘连；本表原无此行，导致 m07 文档已定的 token 在参数源里无对应值 | **已裁决 → 开发项（与 C-02 同批）**：两段分别画、不叠加。数据段刻意与数据格线**同档** `--db-grid-line`——23px 行内出现两条强度不同的竖线会显得脏；**表头段单独用 `--db-line-strong` 强一档**——这条线同时承担「固定列边界」和「表头竖分隔」两个角色，必须与 table 外框、表头底线（同为 line-strong）同档；若表头段也降到 grid-line，27px 表头里会出现「底线强、竖线弱」的错档。**这条比列间线强一档是设计意图，不是漏改** |
| C-14 | 列宽下限 D3：`max(88, 列名实测宽+16)` | spec-v2 §21.3 L884（已裁决）；破下限口径 L891「预算连 88×列数 都放不下 → `floor=0`」 | 固定 88 标量下限（D#L884 `GRID_COL_MIN_WIDTH=88`） | 长列名在压缩与拖拽后仍被截断；但 1024（8 列）与 575 早已进 `floor=0` 分支，单改 D3 在这两档立不起来 | **已裁决 → 本轮不做，登记为偏差（非否决）**。理由：① 1024/575 已 floor=0，单改无效；② 1440 预算充足，做了看不见变化；③ 签名 + 四处算术是高风险低收益，本轮目标是把真实数字与红线收敛。**最小版（只改 `data-grid.tsx` L135 的 `minWidth`）同样不做**——只覆盖拖拽、压缩仍按 88 判，实现一半比不做更危险。**开工条件四条，缺一不启动**：① 降级策略先定义（`Σ floor_i` 不够时归零还是按比例压）；② `floor_i = min(320, max(88, 列名实测宽+16))`；③ 测量源统一到 `th` 文本 `scrollWidth` 并补 600 字重 / .3px 字距；④ 拖拽侧 `data-grid.tsx` L135 的 `minWidth` 同步。评估细节见 m07 §9.6 |

## 12 UNMEASURED 清单（附测量手段）

| 编号 | 项 | 为什么测不出 | 怎么测 |
| --- | --- | --- | --- |
| U-01 | 区域矩形选中（`td.is-cell-range`） | Shift+点击命中 0 个，触发方式未知 | 读 `query-result-grid.tsx` / `data-grid.tsx` 中写入 `is-cell-range` 的分支；用 CDP `Input.dispatchMouseEvent` 造 pointerdown→pointermove→pointerup 拖选序列 |
| U-02 | 横向滚动临界宽度 | 575 档恰好压满、无横滚；未扫临界点 | 视口 575→320 每 8px 采样 `.db-grid-scroll.scrollWidth > clientWidth` 的最小宽度 |
| U-03 | 网格焦点环是否被父级裁切 | `outline-offset:2px` 外扩，父级 `overflow:hidden` | 聚焦 `.db-grid-scroll` 后截取四边 4px 区域做像素比对，或用 `elementFromPoint` 判断外扩像素是否可见 |
| U-04 | 内联编辑器（`input.db-cell-editor`）盒尺寸 | fixture 结果集只读，双击后无该节点 | 用可写结果集（`allowInsert`/`primaryKeys` + `data-editable="true"`）双击单元格后读 rect |
| U-05 | 列拖拽上限值 | 未读 `use-column-resize.ts` 常量 | 读常量 + pointer 序列验证拖拽 1:1 与越界停住（S#L289） |
| U-06 | 结果区在真机 575 的紧凑视图形态 | fixture 无 `is-compact-view` 类，编辑器与结果同屏 | 在宿主 575 窗口打开 SQL 工作台，确认 `show-editor/show-result` 切换是否生效（C#L43-44 有对应规则） |
| U-07 | 深色下表头/行线的可辨识度阈值 | 只测到色值，未做对比度 | 对 `#202823` 上的 `#354239` 行线算对比度（当前 1.2:1 量级），据 S#L205 判定是否需换 `--db-control-line` |
| U-08 | 虚拟滚动策略 | 5000 行全量 DOM，未测更大数据集 | 10 万行结果观察首屏耗时与 DOM 节点数 |
| U-09 | 查找条双槽位保留哪一处 | 网格内槽（常驻 26）与页脚内槽（无查找时 `display:none`）同名同源，产品最终形态只有一处生效 | 查 `query-result-grid.tsx` 中两处 `.db-query-result-search-slot` 的渲染条件；在真机按 Ctrl+F/Esc 观察是哪个槽位的高度变化 |

## 13 复现方式（脚本已删除，按此重建）

本次测量用一次性脚本，未入库。复现要点：

1. 用 `esbuild` 打包 `scripts/region-ga06-07/fixture.tsx` 到临时目录，配套 `index.html` 引入 `fixture.css` / `fixture.js`；
2. `startFixtureServer`（`scripts/lib/fixture-server.mjs`）+ `launchBrowser`（`scripts/lib/browser.mjs`）；
3. 页面 `?scenario=normal|large|empty&theme=light|dark`，等 `document.fonts.ready` + 双帧；
4. `getComputedStyle` 取颜色/线宽/字号，`getBoundingClientRect` 取坐标，`colgroup col` 取列宽；
5. 交互项：单击格、Shift+点击、`Control+f`、`dblclick`，每次交互后等 120–250ms 再读。

> 结论：**结果网格的参数缺口集中在「列边界」「区域选中」「数字对齐」「表头底色」四处**；前两处是「看起来有没有网格」的根因，后两处是读数效率问题。其余刻度（行 23 / 表头 27 / 头 25 / 页脚 25 / 查找条 26 / 控件 24–25）三档一致，可直接作为断言基线。

## 14 开发项与待办汇总（按 Leader 裁决归类）

| 类型 | 项 | 断言取值（来自本表） | 依赖 |
| --- | --- | --- | --- |
| 开发项 | 表头底色改 `--db-nav`（C-01） | 浅 `#EEF2F0` / 深 `#242E28` | 无 |
| 开发项 | 单元格竖线（C-02） | 每个数据格与表头格只画**右边界** 1px `--db-grid-line`（浅 `#D2DCD6` / 深 `#3E4C43`），相邻两格不重复画以免变 2px；表头下边界保持 1px `--db-line-strong`（浅 `#C3CFC8` / 深 `#47594D`）。**硬约束**：边框走 `border-box` 计入列宽，列宽算法先扣边框宽度再分配，不额外增宽；不允许出现「差 1px 才滚动」的临界抖动；扣完仍溢出则按「保内容完整、允许横滚」处理 | 表格为 `border-collapse:separate`，575 档 `36+88+92+91+88+88+92=575` 已压满，补线后必须复测横滚 |
| 开发项 | 行号列右竖线分档（C-13） | 数据段 1px `--db-grid-line`（浅 `#D2DCD6` / 深 `#3E4C43`）；表头段 1px `--db-line-strong`（浅 `#C3CFC8` / 深 `#47594D`）。表头段强一档是设计意图（与表头底线、表格外框同档），不是漏改 | 与 C-02 同批落地；两处都改，否则会留「列间线改了、行号列没改」的半套状态 |
| 开发项 | 区域选中改实底 accent + 反白（C-06） | 底 `--db-accent` 浅 `#496C5D` / 深 `#94B6A2`；字 `--db-on-accent` 浅 `#FFFFFF` / 深 `#18251D` | 需先确认区域选择已有写入点，否则与待办合并 |
| 开发项 | 当前单元格改实底 accent + 反白 + 1px 兜底（C-05） | 底 `--db-accent` 浅 `#496C5D` / 深 `#94B6A2`；字 `--db-on-accent` 浅 `#FFFFFF` / 深 `#18251D`；另加 `inset 0 0 0 1px color-mix(in srgb, var(--db-on-accent) 42%, transparent)` | 与 C-06 同批 |
| 开发项 | 列选中两级（C-03） | 一级 `--db-tint`；二级 `--db-tree-sel` + `--db-text` | 低优先 |
| 待办 | Shift+点击区域选不生效 | — | 功能缺口，不进样式批 |
| 待办 | 数字列右对齐 | — | 挂 D32，等 MySQL 列元数据 |
| 待办 | 列拖拽上限常量（U-05） | 待读 `use-column-resize.ts` | — |
| 偏差（本轮不做） | 列宽下限 D3（C-14） | 目标 `max(88, 列名实测宽+16)`；**本轮断言仍锁 88**，不做半套 | 四条开工条件齐备后按完整版一次落地，见 m07 §9.6 |
| 设计缺陷（设计线） | 设计稿 `--h-tab:26` 与 `--h-rsub:25` 自相矛盾（C-11） | 断言锁 24（B 表 §1 页签条 `h=24`），断言注释标「设计定稿后复核」 | 交设计线统一；实现侧不动，6 处 `--db-rtab-height` 连带改动不启动 |
| 文档修正 | S#L317 查找条位置改写为「网格下方」 | — | — |
| 文档修正 | M#L463 单元格编辑器浮层标注弃用 | — | — |
