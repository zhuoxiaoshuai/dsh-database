# D53 修复单：裸 `.db-grid` 行内文字按钮 24px 把 23px 行撑到 25

> 来源：M12-V5 静态诊断（2026-11-15，m12）。本文件只落文字，未改 `src/**`；修复需重立冻结基线。
> 关联：`deviations.md` D53（本单）、D52（对象列表同一根因，但处置口径不同，见 §4 顺序依赖）。

## 1. 事实与证据

- 设计：`ui-redesign-main-v2.html` L254 `.grid td{height:calc(var(--row-grid) - 1px);…border-bottom:1px solid …}`（`--row-grid:23px`，L27）。
- 实现行高：`src/client/styles/m07-01.css:9`

  ```css
  .db-grid td{height:calc(var(--db-row-height) - 1px);line-height:calc(var(--db-row-height) - 1px);border-bottom:var(--db-border-width) solid var(--db-line);padding:0 8px;…}
  ```

  token 23 → 22 + 1px 下边线 = 23（`--db-row-height:23px` 见 `m14-05.css:2`，`--db-border-width:1px` 见 `theme.css`）。
- 实现行内按钮：`src/client/styles/m07-10.css:6`

  ```css
  .db-workbench .db-grid .db-text-button{min-height:24px;height:24px;line-height:18px;padding:0 4px}
  ```

  基座 `m14-36.css:12` 另有 `min-height:24px`。24 + 1px 下边线 = **25**，与 M12-V5 实测 `head=27 / row=25` 严丝合缝。
- Kafka 侧渲染点：`src/client/kafka/inspection-panels.tsx:117`（消费组「Topic 汇总」表首列即 `.db-text-button`）。
- 已有例外只覆盖数据网格：`src/client/styles/m14-36.css:13-16`

  ```css
  /* 仅数据网格（.db-data-grid）：设计 `.grid td` 以 height/line-height = 22 定义 23px 行（--row-grid 23 - 1），
     行内文字按钮不得用工具栏 24px 最小高度把行撑高。
     查询表不是 .db-data-grid：它的 26px 行高由 25px 图标按钮撑开，文字按钮保持默认 24，本规则不作用过去。 */
  .db-workbench .db-grid.db-data-grid td .db-text-button{min-height:0;height:calc(var(--db-row-height) - 1px);padding-top:0;padding-bottom:0;line-height:inherit}
  ```

结论：判据（token 取期望、head↔head / row↔row）没错，设计也没缺口；缺口在**共享层例外的匹配范围**——裸 `.db-grid` 不在里面。

## 2. 修复单（逐行）

| # | 文件 | 行 | 改前 | 改后 |
|---|---|---|---|---|
| P1 | `src/client/styles/m14-36.css` | 16 | `.db-workbench .db-grid.db-data-grid td .db-text-button{min-height:0;height:calc(var(--db-row-height) - 1px);padding-top:0;padding-bottom:0;line-height:inherit}` | `.db-workbench .db-grid td .db-text-button{min-height:0;height:calc(var(--db-row-height) - 1px);padding-top:0;padding-bottom:0;line-height:inherit}` |
| P2 | `src/client/styles/m14-36.css` | 13-15 | 现有注释（「仅数据网格…本规则不作用过去」） | 改为：`/* 所有 .db-grid：设计 .grid td 以 height/line-height=22 定义 23 行（--row-grid 23 - 1），行内文字按钮不得用工具栏 24px 命中区把行撑高。数据网格 td 另有 height/min/max=23 固定（m07-05.css:6），裸网格 td 为 calc(23-1)+1 边框（m07-01.css:9），两者都需要按钮 22 才落在 23；行刻度不同的网格（如 D52 若把常规档改回 28）由 token 跟随，不写死数值。 */` |

- 只改选择器与注释，不改数值；22 来自 `calc(var(--db-row-height) - 1px)`，不引入新常量。
- 修复后预期：M12-V5 row 25→23 转绿；`m10` 对象列表行同样 25→23。
- 生成链：改分片后须由 m00 重跑 `gen-database-css`，再复跑全量。

### 为什么不能“简单去掉限定”就完事

1. **行高不会因此改坏，但命中区会变**：`m14-36.css:14-15` 的注释已经说明查询表 26px 行由 25px 图标按钮主导，文字按钮 24→22 不改它的行高；变的是按钮可点面积与基线观感，需回跑 m07 的行高/无溢出断言确认，不能只凭算术放行。
2. **裸 `.db-grid` 的行模型不止一种**：`m07-01.css:9` 是 `calc(23-1)+1 边框`；`m03-07.css:4`（`.db-sql-tab .db-structure-pane .db-grid td`）直接 `height:var(--db-row-height)`；`m07-05.css:6`（`.db-data-grid`）是 `height/min/max=23` 固定。删掉限定等于用一套“行=23”的假设套三种盒模型，值虽同、语义不同，必须逐处核。
3. **与 D52 有顺序依赖**：D52 主张根级 `--db-row-height:23` 下移、常规表档回 28/24。若先落 D52，裸 `.db-grid` 行变 28，本单的 22 会随之变成 `calc(28-1)=27`（token 跟随，不会写错值），但 M12-V5 的期望也会跟着变；两条必须由 Leader 定序，不能各改一半。

**结论**：放宽到裸 `.db-grid` 是正确方向（P1），但「简单删掉限定」不能直接放行——必须同批核完上面三条（查询表命中区 24→22 的视觉复核、三种行模型逐处核、与 D52 的定序），否则等于用一套「行=23」假设套三种盒模型。另注：任务口径里的 `:is(.db-data-grid)` 是口语写法，代码实际是复合类 `.db-grid.db-data-grid`（`m14-36.css:16`），改选择器时按实际文本替换。

## 3. 影响面复核清单（改后需回跑/复核，不在此刻执行）

| 归属 | 判据 / 文件 | 会不会变 | 原因 |
|---|---|---|---|
| m12 | `M12-V5`（`m12-kafka.mjs`，row ↔ `--db-row-height`） | **由红转绿** | 目标项；期望值取 token，不随修复改动 |
| m10 | `L1`（只报值，`DESIGN-GAP-D52`）、`L2`（head<row 硬关系，`m10-object.mjs:262-266`） | L1 实测值 25→23；L2 **仍红** | L2 判的是 `27 < row`，行变 23 后仍不成立；其注释里“现状 head=27 / row=25”会变成过时证据，修复落地时同步改注释 |
| m10 | 元数据表行内 `.db-text-button` 点击（`m10-object.mjs:614`） | 命中区 24→22，行为不变 | 仅尺寸变化，选择器/文本不变 |
| m14 | `V2`（`tableRow`=23、`ghost`/`selectedRow` 按钮） | **理论上不变**，但需补夹具 | `ghost` 是独立 `.db-text-button`（非 td）；`selectedRow` 所在 fixture 表是裸 `<table className="db-object-list">`（`m14-base.mjs:704`），**没有 `.db-grid`**，本规则压根匹配不到 → 现行 fixture 无法回归保护这条修复，建议修复同批给该表补 `.db-grid` |
| m07 | 结果表行高 / 列宽预算（`m07-result-grid.mjs`） | 不变 | `.db-data-grid` 早已命中原规则，值仍 22；m07 未断言 `td .db-text-button` 高度 |
| m07 | 查询表（26px 行，25px 图标按钮主导） | 行高不变，按钮 24→22 | 见 `m14-36.css:14-15` 注释；需人工看一眼按钮垂直居中 |
| m11 | `V1`（`NOT-QUANTIFIABLE`，`designRef` 写「23/27 只作用于 `.db-data-grid`」） | 状态不变，措辞需更正 | 该表述与 `m14-05.css:2` 的根级 token 冲突；修复后更明显，建议同批更正 `designRef` 文案 |
| m13 | Nacos 概览行（含「编辑」按钮，`m13-nosql.mjs:202`） | 行 25→23，判据无高度断言 | 截图/像素基线会变，需重拍 |
| m03 | 结构页 `.db-grid`（`m03-07.css:4` 用整 token） | 行内文字按钮 24→22 | m03 的 GRID 断言是行数/选择，不判高度；需确认选中行高亮与行高仍对齐 |
| 全部 | 像素/几何基线（冻结快照、m00 基准指纹） | **必变** | 表行高度 25→23 属产品几何变化，修复后必须重立基线并整体复跑 |

## 4. 落地顺序建议

1. Leader 先定 D52 / D53 顺序（D52 会改变行刻度，D53 依赖“行=23”的前提）。
2. 同批改：`m14-36.css:16` 选择器 + `:13-15` 注释；若采纳 D52，再改 `m14-05.css:2` 的 token 作用域。
3. m00 重跑生成链 → 重立冻结基线。
4. 回跑：`m12`（V5）、`m10`（L1/L2）、`m14`（V2）、`m07`（结果表）、`m11`（列表）、`m13`（概览），并更新 `deviations.md` D52/D53 状态。
