# 跨模块申请单 · m14 → m07：网格数据格线 token 的消费点

- **申请方**：m14（设计 token / 基础件 / 共有样式区）
- **接收方**：m07（结果网格）
- **提出日期**：2026-11-15
- **状态**：待 m07 认领（申请方未改动任何 m07-* 分片、未改 `style.css`）
- **依据**：`main-v2` L241-255（表格外框 / 表头 / 数据格，`table.grid{width:auto;border-collapse:separate`）、main-v2 L1558（token 立意与 DESIGN-GAP，该行实为 `</div>`，行号待勘误）；`deviations.md` D40
- **背景**：m14 已在 `src/client/workspace/parts/theme/theme-tokens.ts` 落 `--db-grid-line`（浅 `#D2DCD6` / 深 `#3E4C43`，键序紧跟 `--db-line-strong`，注释标注取自主稿 token 表 L13 / L35）。当前全仓**零消费**，需 m07 同批接入，否则会留下一个零引用 token（此前误删过）。

---

## 1. 需变更项（6 条）

| # | 选择器 | 属性 | 当前值 | 目标值 | 依据 |
|---|---|---|---|---|---|
| REQ-01 | `.db-grid td` | `border-bottom` 颜色 | `var(--db-line)` | `var(--db-grid-line)` | `m07-01.css:L9`；`main-v2` L254 `.grid td{height:calc(var(--row-grid) - 1px)` |
| REQ-02 | `.db-grid td` | 新增 `border-right` | 无 | `var(--db-border-width) solid var(--db-grid-line)` | `main-v2` L250（四向闭合） |
| REQ-03 | `.db-grid .db-row-number` | `border-right` 颜色 | `var(--db-line)` | `var(--db-grid-line)` | `m07-01.css:L11`；`main-v2` L255 `.grid td.rownum,.grid th.rownum{text-align:right` |
| REQ-04 | `.db-grid th` | 新增 `border-right` | 无 | `var(--db-border-width) solid var(--db-line-strong)` | `m07-01.css:L6`；`main-v2` L245 |
| REQ-05 | `.db-grid` | 外框 | `box-shadow:1px 0 0 var(--db-line-strong)`（仅右缘） | `border:var(--db-border-width) solid var(--db-line-strong)` | `m07-01.css:L4`；`main-v2` L241-242 |
| REQ-06 | `.db-grid th:last-child,.db-grid td:last-child` / `.db-grid tbody tr:last-child td` | 新增末列/末行例外 | 无 | `border-right:0` / `border-bottom:0` | `main-v2` L259（避免与外框叠成 2px 双线） |

> REQ-05 会改变列宽基数（真边框吃 2px），m07 若仍用 auto 布局 + `min-width` 列宽，需自行复核 `m07-V1/V5/V6` 的期望值；**不得为绿灯删断言或放宽阈值**。若判定同批风险过大，可拆两步：先 REQ-01/03（纯色值替换，零几何影响），再 REQ-02/04/05/06（几何改动）并同步改 `m07-V2`。

---

## 2. 断言变更（m07 侧）

| 断言 | 现状 | 目标 |
|---|---|---|
| `m07-V2`（`m07-result-grid.mjs` L189-211） | 期望「无竖网格线」：`borderRight === '0px none'` | **判据反转**：数据格右缘 = 1px 且颜色 = `--db-grid-line`；同时补一条「`.db-grid td:last-child` 右缘 = 0」防双线 |
| `m07-V3`（同文件 L197-199） | `rowColor === tokenColor('--db-line')` | `rowColor === tokenColor('--db-grid-line')`；`headColor` 仍为 `--db-line-strong`（不变） |

> `m07-V2` 的 `expected` 文案「无竖网格线」需同步改写，避免断言与描述自相矛盾。

---

## 3. 对比度判据（已裁决，D40）

不按 3:1 判。实测浅 `#D2DCD6` on `--db-panel` `#FBFCFB` = **1.37:1**、深 `#3E4C43` on `#202823` = **1.67:1**；设计 `main-v2` L1802 自己登记了该 DESIGN-GAP（navicat 实测约 1.1:1），判据是「**网格线比 `--db-line` 深一档** + 四向闭合 + 同构」。

落地判据建议写成一条可算的三级关系，而不是绝对对比度：

- 浅色：`line-strong` `#C3CFC8` < `grid-line` `#D2DCD6` < `line` `#DCE4DF`（亮度递增）
- 深色：`line` `#354239` < `grid-line` `#3E4C43` < `line-strong` `#47594D`（亮度递增）
- 即「表头线最深、数据线居中、分隔线最浅」，两套主题同构。

---

## 4. 验收与回滚

- **验收**：`npm run verify:m07` + `npm run test:style-gate`（全量路由）通过；`m07-V2` / `m07-V3` 的新判据需做「改坏 → 红 → 还原 → 复绿」变异取证。
- **生成物**：改完分片必须由 m00 跑 `style:build`（`style.css`、`style-css.ts` 字节都会变；`theme.css` 已在 token 落地后需要重建）。
- **回滚**：token 侧单键删除即可；分片侧按 REQ 编号逐条回退。
