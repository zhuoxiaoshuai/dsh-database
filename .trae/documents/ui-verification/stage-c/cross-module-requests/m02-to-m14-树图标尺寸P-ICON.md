# 跨模块申请单 · m02 → m14 / m10 → m11：树行图标尺寸 `P-ICON` 13 → 16

- **申请方**：m02（连接树与搜索树）
- **接收方**：m14（设计 token / 共有样式区，主受理方）、m10（对象树与 schema 树）、m11（表 / 字段 / 索引节点）
- **提出日期**：2026-11-15
- **状态**：待受理（申请方未改动任何 `m10-*` / `m11-*` / `m14-*` 分片）
- **依据**：m02 文档 `modules/m02-连接树与搜索树.md` §3.2 `P-ICON` / `P-ICON-NOW`、§7.2 `C-05`、§9.4 申请-01；设计稿 `main-v2` 行号**待回填**（设计线正在改稿，`final-lines.md` 出来后统一回填）
- **裁决**：C-05 判定「图标 16 是 token 级尺寸，不在 m02 单改」，故以本单走跨模块变更，m02 只负责登记与复核断言

---

## 1. 为什么不能在 m02 单改

`.db-conn-tree .db-tree-icon` 不是「连接树叶图标」的私有选择器，而是**整棵连接树内所有树形图标**的尺寸入口：

| 使用方 | 文件 · 行 | 图标 |
|---|---|---|
| 连接树文件夹 | `connection-tree-list.tsx` · L164 | `<Folder size={14} className="db-tree-icon">` |
| 连接树草稿行 | `connection-tree-draft.tsx` · L39 | `<Folder size={14} className="db-tree-icon">` |
| schema 根节点 | `catalog-root-node.tsx` · L20 | `<Cylinder size={14} className="db-tree-icon db-tree-icon-schema">` |
| schema / 表 / 字段树 | `schema-tree-node.tsx` · L113/L134/L157、`table-tree-node.tsx` · L122/139/155/172/183 | 表、视图、字段、主键、索引图标 |
| SQL 侧连接树 | `sql/connection-tree.tsx` · L86/L104、`queries-page.tsx` · L153 | 查询 / 编辑图标 |
| 加载态 | `tree-loading-icon.tsx` · L5 | `<LoaderCircle size={14} className="db-tree-icon db-spin">`（由 REQ-04 单独约束，**不随本单放大**） |

只改 m02 分片会让「连接行图标 16 / schema-表-字段图标仍 13」，同树内两种尺寸并存，比统一偏小更难解释。故本单把 13 → 16 作为**树图标基准尺寸**一次性收敛。

---

## 2. 需变更项（6 条选择器）

| # | 文件 · 行 | 选择器 | 属性 | 当前值（生效） | 目标值 | 动作 |
|---|---|---|---|---|---|---|
| REQ-01 | `m02-29.css` · L1 | `.db-conn-tree .db-tree-icon` | `width` / `height` | `13px` | `16px` | 改值 |
| REQ-02 | `m02-29.css` · L2 | `.db-workbench .db-tree-dialect` | `width` / `height` | `13px`（`color:var(--db-accent)` 保留） | `16px` | 改值 |
| REQ-03 | `m02-08.css` · L4 | `.db-workbench .db-tree-dialect` | `width` / `height` | `16px`，但被 REQ-02 的 `m02-29` 覆盖 → **实际渲染 13px** | `16px` | 保留；REQ-02 改完后本条自动一致（无需再动） |
| REQ-04 | `m02-07.css` · L20 | `.db-conn-tree .db-tree-icon.db-spin` | `width` / `height` | `14px` | **不变 14px** | 不动（加载环刻意小一号；特异性 0,3,0 > REQ-01 的 0,2,0，改 REQ-01 不影响它） |
| REQ-05 | `m02-25.css` · L2 | `.db-tree-dialect-mark > .db-tree-icon.db-spin` | `width` / `height` / `right` / `bottom` | `10px` / `-3px` | **不变 10px / -3px** | 不动（方言角标是角标，不是基准图标） |
| REQ-06 | `m10-11.css` · L2 | `.db-object-tree.db-conn-tree .db-tree-mark` | `width` | `20px` | **不变 20px** | 不动（列宽 20 必须 ≥ 图标 16，留 4px 余量） |

> 说明：`.db-tree-mark` 与本单的 `.db-tree-icon` 是两个元素——外部 20px 列 + 内部图标。REQ-01 只放大内部图标，**列宽与名称起点不变**。
> TSX 里散落的 `size={14}` 不参与最终渲染（被 CSS 覆盖），本单不要求改 TSX；若后续清理，另开小单。

---

## 3. 几何与视觉影响

| 项目 | 现况 | 改后 | 是否位移 |
|---|---|---|---|
| 图标列宽 `.db-tree-mark` | 20 | 20 | 否 |
| 图标外框 | 13 | 16 | 否（仍在 20 列内居中） |
| 名称 x（depth 0） | 50 | 50 | 否（padding 8 + 三角 14 + gap 4 + 列 20 + gap 4 = 50） |
| 名称 x（depth d） | 50 + 14d | 50 + 14d | 否 |
| 行高 | 20 | 20 | 否（16 + 上下各 2px 仍 ≤ 20） |
| 缩进 / 导轨 / 横臂 | 14 / 1 / 7 | 不变 | 否 |
| 加载环 | 14 | 14 | 否 |
| 方言角标 | 10 | 10 | 否 |

唯一的可见变化是**图标墨迹从 13 放大到 16**；几何断言（A02/A03/A04/A06/A07）的期望值全部不变。

对比度：图标统一用 `currentColor`（文件夹 `--db-muted`、schema/表 `--db-muted`、方言 `--db-accent`），尺寸变化不引入新色值，不需要新增对比度判据。

---

## 4. 受影响模块

- **m02**：REQ-01/02 的所属分片；连接树与搜索树共用，改完后两棵树的图标同步生效。
- **m10**：schema 根节点、schema / 表 / 视图节点（`.db-tree-icon-schema` / `-table` / `-view`）。
- **m11**：字段 / 主键 / 索引节点（`.db-tree-icon-fields` / `-pk` / `-col` / `-indexes` / `-index`）。
- **m12 / m13**：Kafka / Redis / Nacos 工作区复用同一棵树，图标随之变化（搜索树 A36 的图标列同为 20，不受列宽影响）。
- **m14**：如需把 `16` 提为 token（例如 `--db-tree-icon`），由 m14 决定；本单只要求尺寸值一致，不强制新增 token。

---

## 5. 改完必须复核的断言（m02）

| 断言 | 期望变化 | 判据 |
|---|---|---|
| `A11 连接行图标列 20 / 图标 16` | 红 → 绿 | `mark=20`、`icon=16` |
| `A44 根节点行` | 图标项转绿（其余项独立判） | `.db-schema-node` 内图标 = 16 |
| `A02` / `A03` | **必须保持绿** | depth 0–3 的 padding-left 与名称 x 不因放大位移 |
| `A04` / `A06` / `A07` | **必须保持绿** | 导轨 / 横臂 / 拐角几何不受影响 |
| `A23 加载图标 14 / 角标 10` | **必须保持绿** | `14` 与 `10` 不得被 REQ-01 带走 |
| `A37 无子级占位` | **必须保持绿** | 占位仍是 14×16，名称 x 与同结构层级三角行一致 |
| `A14` / `A32` / `A36` / `A47` | 保持红 | 搜索树夹具缺口未解决前仍报 `fixture-gap`，不得为绿改判据 |

运行口径：

```bash
node scripts/gen-database-css.cjs
node scripts/verify-modules/m02-tree-hierarchy.mjs
```

验收要求：`A11`、`A44` 的图标项由红转绿，且上表「必须保持绿」的条目不得新增失败；`failed` 数应从 **18 → 16**（仅 A11、A44 两条转绿，若 A44 的其他子项仍红则只减 1）。

> 注意：`A14/A32/A36/A47/A48/A49` 等 7 条搜索树断言依赖 Kafka/Redis/Nacos 宿主，SQL 工作台夹具无法渲染，属夹具缺口；**不要**为让它们变绿而放宽断言。夹具补宿主的事另立待办。

---

## 6. 生成物与回滚

- **生成物**：改分片后必须由 m00 跑 `npm run style:build`（`src/client/style.css`、`style-css.ts` 字节变化）；`theme.css` 不涉及。
- **回滚**：按 REQ 编号逐条还原 `13px`；REQ-03 本就是 16，无需回滚；REQ-04/05/06 未动。
- **风险等级**：低（仅尺寸，不动布局列宽与颜色）。变异取证建议：把 REQ-01 改回 13 → `A11` 必红 → 还原 → 复绿。

---

## 7. 受理确认（待填）

| 角色 | 结论 | 日期 |
|---|---|---|
| m14 受理方 | 待确认 | — |
| m10 复核方 | 待确认 | — |
| m11 复核方 | 待确认 | — |
| m02 申请方 | 已提交 | 2026-11-15 |
