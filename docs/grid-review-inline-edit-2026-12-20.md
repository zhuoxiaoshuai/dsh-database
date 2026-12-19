# 结果网格 · 变更对比弹窗与底栏编辑修复（2026-12-20）

## 背景

用户在保存前「变更对比」弹窗与 SQL 结果底栏提出三类问题：

1. 对比弹窗只有行级「还原」文字按钮，需要同时支持单元格级还原，且还原操作只用图标，不显示「还原」二字。
2. 弹窗内修改新值时行高/列宽抖动，要求直接沿用结果表格的单元格编辑器样式。
3. 编辑中直接点底栏「确认修改」时，必须先让输入框失焦才能进入对比；希望点击即带上正在输入的内容。并排查对象数据页等同类入口。
4. 删除底栏「N 项未保存」提示及其关联代码/样式/测试。

## 改动

- `src/client/sql/save-review-panel.tsx`
  - 行级还原改为纯 `Undo2` 图标按钮（`aria-label="还原该行"`）；已修改 / 已赋值单元格增加单元格级还原图标（`aria-label="还原 <列名>"`）；批量还原改为图标 + 数量徽标，不显示「还原」文字。
  - 编辑框使用 `db-cell-editor is-caret-editor db-review-editor`，视觉与结果表格光标编辑器一致（1.5px accent 框、2px 圆角、轻外晕）；原值/新值以不可见占位保留在文档流中，输入框绝对定位覆盖槽位，进入/退出编辑不改变行高与列宽。
  - 点击「确认保存」时先同步提交正在编辑的单元格再继续确认；若提交后弹窗自动关闭则不触发确认。
- `src/client/sql-workspace-tab.tsx`
  - 新增 `revertReviewCell`（修改行按列改回原值，新增行该列清回默认值）；`editReviewCell` 返回弹窗是否仍打开。
  - 新增 `gridRef` 指向结果网格；`save()` 先调用 `commitPending()`，再从 `draftStoreRef.current` 读取最新草稿；运行前陈旧结果保护同样改读 ref。
- `src/client/data-grid.tsx`
  - `DataGridHandle` 新增 `commitPending()`：同步提交当前单格/批量编辑草稿。
- `src/client/object-workspace.tsx`
  - 同类入口修复：`changed` / `draftRows` 改为 ref + 同步 wrapper，`save()` 先 `commitPending()` 再读 ref，编辑中直接点「保存」不会丢草稿。
- `src/client/sql/sql-tab-result-actions.tsx`、`src/client/style.css`
  - 删除 `editCount` 与底栏 `.db-foot-edit-status`（`N 项未保存`）及响应式/测试引用。
- `scripts/grid-values-ui-acceptance.mjs`
  - 增加对比弹窗编辑不抖动、编辑器样式与网格一致、图标化行/单元格/批量还原、无「还原」文字、编辑中直接确认修改、弹窗编辑中直接确认保存、底栏计数已移除等断言。

## 验证

- `npm run style:build:check` 通过；`npm run typecheck` 通过。
- `node scripts/grid-values-ui-acceptance.mjs` 通过（0 pageErrors）。
- `npm run test:fast`：1892 tests，0 fail。
- `npm run test:connection-tree`、`npm run test:queries-tree`、`npm run build` 通过。