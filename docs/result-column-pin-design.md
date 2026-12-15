# 结果列置顶 · 设计方案与实施记录（2026-12-11 · v2 简化版）

状态：**已实施（未提交）**。按“只在本页签、按结果列清单记住、不判断条件、不持久化”实现，v1 的跨会话记忆与表身份方案已作废。

> 2026-12-12 修正：最初用 `step.sql` 全文做键，用户实测 `select * from domo` 置顶后执行 `select * from domo where 1=1` 顺序丢失。改为按**结果列清单**做键——条件、排序、分页怎么改都不影响，只有列清单本身变了才算另一份视图。

## 1. 需求（v2）

1. 列头右键「置顶列」→ 该列移到最前，其余列保持原顺序。
2. **同一页签内记住**：换条件（`where 1=1`）、加排序、翻页、切结果页签再回来，列顺序都保持。
3. 取消置顶两条入口：右键「取消置顶」；列头置顶图标点击取消。
4. 只在本页签内存中生效：不落盘、不跨页签、不按表识别、不解析 SQL、不做任何“是否单表”判断。

## 2. 结论

比 v1 少一半工作量，**约 150 行产品代码，1 人日以内**（含一条 UI 验收脚本）。砍掉的部分：localStorage 模块、表身份键、原始列名 token、容量淘汰、`singleTable` 条件。保留的部分只有一个必须改对的地方——列重排后的框选与复制顺序。

## 3. 存储与键

- 状态放在 SQL 页签组件里：`useRef(new Map<string, string[]>())`。
- `key` = **结果列清单**（`result.columns.join('\u0000')`，原始列顺序，与显示顺序无关）。
  - 好处：不解析 SQL，`select * from domo` 与 `select * from domo where 1=1`、`order by`、分页、`limit` 变体自动视为同一份视图。
  - 边界：换字段（列清单不同）或换表且列清单不同 → 另一份视图，回到原顺序；换表但列名完全相同 → 视为同一份（页签内可接受）。
- `value` = **置顶列名数组**（置顶顺序）；显示顺序 = 置顶列（按数组顺序）+ 其余列（按 `result.columns` 原顺序）。取消置顶只需从数组移除，该列自动回到原位，不需要额外保存全排列。
- 页签关闭即丢；应用重启即丢；列清单变化即换条目，切回原列清单可恢复。
- 跨连接/换库不做判断：列清单相同就沿用（符合“不加条件”）。

## 4. 改动

### 4.1 DataGrid：只换渲染顺序

```ts
columnOrder?: readonly number[]   // 显示位 → 原始列下标；缺省恒等
pinnedColumns?: readonly number[] // 原始下标，用于列头图标
onColumnUnpin?(col: number): void
```

- `colgroup` / `thead` / `tbody` 遍历 `columnOrder`；`th`/`td` 的 `data-col` 仍写原始下标 → 选中、编辑、查找高亮、字段详情、草稿行、主键归位**全部不用改**。
- `colRefs` 按原始下标落位，列宽拖拽与双击恢复不动。
- `measureGridWidths` 只给置顶列的表头宽度预留 18px（图标位），其他列尺寸不变。
- 置顶列渲染一个 16×16 图标键（12px 图标），`title/aria-label`=「取消置顶 列名」，点击 `stopPropagation`。

### 4.2 选区与复制（唯一必须改对的点）

列重排后“视觉相邻 ≠ 下标相邻”，现有 `range{c1,c2}` 区间会框错列、复制错列：

- `GridSelection.range` 增加可选 `columns?: number[]`（按显示顺序）。
- `selectionContains` / `selectionColumns` 优先用显式列集；恒等排列时**不产生**该字段，旧路径逐字不变。
- `grid-copy/shell.tsx` 的拖选、Shift 点选按显示位置取区间再映射成列集；复制输出经 `cellsInSelection` 的 `order` 参数按显示顺序落列。
- 既有契约保留：`kind:'columns'` 的列选区仍按**下标升序**复制（`test/grid-copy.test.mjs` 锁定），显示顺序只经由显式列集与 `order` 生效。

可选简化（若想再省 20 行）：本轮只允许单列置顶，跨列拖选落在置顶列上时按“该列 + 相邻未置顶列”的原区间处理。不建议——边界行为会变得不可解释，且 20 行的收益不值得留一个“复制串列”的坑。

### 4.3 菜单

`grid-copy/menu.tsx` 列头分支（`header: true`）新增一组：

- 「置顶列」/「取消置顶」（选中多列时：「置顶选中 N 列」）
- 「恢复默认列顺序」（存在置顶时出现）

列名为空或**重名**（`select a.id, b.id`）时置顶项禁用，`title` 写「列名重复，无法置顶」——这是唯一保留的守卫，因为按名解析会取错列。

### 4.4 接线

`sql-workspace-tab.tsx` 持 Map，只传 `columnViews={map}`；`query-result-grid.tsx` 自己按 `result.columns` 算键、算 `pinned → columnOrder`，再下发 `DataGrid` / `GridCopyShell` / 菜单。对象页签、归档结果不传 → 完全维持现状。

新增一个纯函数模块 `src/client/grid-column-order.ts`：`canPinColumns / pinnedIndices / orderByPinned / pinColumnNames / unpinColumnNames / columnsBetween`，便于单测。

## 5. 文件与规模（实际）

| 文件 | 改动 |
| --- | --- |
| `src/client/grid-column-order.ts` | 新建：`canPinColumns`、`pinnedIndices`、`orderByPinned`、`pinColumnNames`、`unpinColumnNames`、`columnsBetween` |
| `src/client/data-grid.tsx` | `columnOrder` / `pinnedColumns` / `onColumnUnpin` 渲染、colRefs 按原下标落位、置顶列表头宽预留、置顶图标 |
| `src/client/grid-copy/selection.ts` | `range.columns` 扩展、列选区按显示位取列 |
| `src/client/grid-copy/shell.tsx` | 拖选/Shift 选按显示位映射、`columnActions` 菜单数据 |
| `src/client/grid-copy/format.ts` | `cellsInSelection` 增加 `order` 参数（复制列序） |
| `src/client/grid-copy/menu.tsx` | 列操作分组（置顶/取消置顶/恢复默认） |
| `src/client/query-result-grid.tsx` | `columnViewKey` / `columnViews`、算序下发 |
| `src/client/sql-workspace-tab.tsx` | 页签内 `useRef(new Map())`（键为结果列清单，网格内计算） |
| `src/client/style.css` | `.db-grid-column-pin`、置顶列左侧 2px 主色条 |
| `test/grid-column-order.test.mjs` | 新建：10 条纯函数与复制列序断言 |
| `scripts/grid-column-pin-ui-acceptance.mjs` | 新建：8 组真实浏览器断言（`npm run test:column-pin`） |

## 6. 边界

- 同一条语句在一次批量里出现两次 → 共用同一份置顶（可接受）。
- 结果列变少（`select *` 后表结构变）→ 已存列名找不到就忽略，其余照常。
- 结果列变多 → 新列排在“非置顶段”的自然位置。
- 无置顶时全部走原路径，`columnOrder` 为 `undefined`，DOM 与改动前一致。
- 列头图标的 `pointerdown` 不冒泡，避免按下就去起一个列选区拖拽；`click` 只取消置顶，不改变列选区。

## 7. 验收记录

| 项 | 结果 |
| --- | --- |
| `npm run typecheck`（host + client） | 通过 |
| `npm test`（2528 条） | 全部通过 |
| `npm run style:build` / `style:build:check` | 通过（style-css.ts 已重建） |
| `npm run test:grid-copy`（既有复制 UI 验收） | PASS（11 组检查，无 pageerror） |
| `npm run test:column-pin`（新增） | PASS：基线顺序、右键置顶、**同列清单重跑（条件变化不影响）保持**、换列清单重置/切回恢复、跨置顶边界拖选与复制列序、图标取消、右键取消/恢复默认、重名列禁用 |
| `npm run verify:m06`（结果头） | **10 条红，均为既有未提交改动导致，与本改动无关**：工作树已把 `.db-query-result-tabs>button` 改成 `padding:0 10px` / `font-size:var(--db-font-ui)`，并新增「图表」页签、去掉结果页签关闭钮（A03/A04/A20/A25/A31/A35 直接对应这些差异；A10/A14/A15/A16 为查找条与二级头）。本次未触碰结果头文件，红项需要在结果头那轮改动里单独收口。 |
| 安装版 Desktop | `NOT_RUN`（未打包安装） |

## 8. 已确认的口径

1. 「只对这个页签」= 只在 SQL 查询页签生效，对象/表数据页签不生效。
2. 列名重复时禁用置顶，并给出可见原因。
3. 列头图标用 `Pin`（与工具栏「保留上次结果」同图标、不同位置）。
