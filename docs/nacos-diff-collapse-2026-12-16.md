# Nacos 差异视图：折叠未修改内容 + 缩进对齐线（2026-12-16）

## 现状

- Nacos 预览发布、远端冲突与历史对比共用 `ConfigDiff → TextDiff`（`src/client/workspace/parts/layout/text-diff.tsx`），底层是 CodeMirror `MergeView` 左右双栏。
- 只开了 `highlightChanges`，未修改行全部展开；修改在第 55 行时首屏仍是前 50 行未修改内容，需要按 ↑/↓ 或工具栏按钮才定位到变更。
- 编辑器和差异区都没有层级参考线，YAML / JSON 嵌套层级只能靠空格目测。

## 设计

| 点 | 方案 |
| --- | --- |
| 折叠未修改 | `MergeView` 启用 `collapseUnchanged: { margin: 2, minSize: 3 }`：每处变更前后各留 2 行上下文，连续未修改 ≥ 3 行折叠成一条折叠栏；左右两栏同步折叠 |
| 折叠栏展开 | 点击折叠栏展开该段未修改内容，内置 `uncollapseUnchanged` 会同步映射到另一栏；折叠栏文案本地化为「`N 行未修改 · 点击展开`」 |
| 直接定位变更 | 初始化完成后在下一帧滚动到第一处变更（只滚动，不占用导航序号）；首处变更前的未修改段已折叠，变更直接出现在视野顶部；↑/↓ 导航逻辑与计数不变 |
| 层级对齐线 | 新增共享 `indentGuides()` 扩展（`src/client/workspace/parts/controls/indent-guides.ts`），按文档缩进公约数确定每级宽度、按行缩进层级生成行装饰；CSS 用行内 `::after` 画 1px 竖向参考线，`ConfigEditor` 与 `TextDiff` 同时生效 |
| 空行连续性 | 空行沿用相邻非空行较小缩进层级，参考线跨空行不断裂 |

## 实现文件

- `src/client/workspace/parts/controls/indent-guides.ts`：缩进引导线 StateField + 装饰计算。
- `src/client/workspace/parts/layout/text-diff.tsx`：`collapseUnchanged`、本地化短语、首处变更初始定位、接入 `indentGuides()`。
- `src/client/nacos/config-editor.tsx`：`ConfigEditor` 接入 `indentGuides()`。
- `src/client/style.css`：折叠栏样式、缩进参考线 `::after` 样式。
- `scripts/nacos-ui-acceptance.mjs`：补充折叠/展开/初始定位/缩进对齐线断言。

## 验证

- `npm run style:build:check && npm run style:gate && npm run typecheck && npm run build`：通过。
- `node --experimental-strip-types --test test/nacos-config-format.test.mjs test/nacos-config-text-format.test.mjs test/nacos.test.mjs`：28/28 通过。
- `node scripts/nacos-diff-acceptance.mjs`：PASS（编辑器/差异区缩进对齐线层级与渐变渲染、长配置未修改段折叠、首处变更首屏可见、点击折叠栏左右同步展开、↑/↓ 与按钮导航滚动、深色主题）。
- 说明：`scripts/nacos-ui-acceptance.mjs` 的旧夹具停在 12-13 工作台页签迁移前（依赖已移入 `WorkbenchShell` 的关闭页签/页签条与旧「总览」文案），在基线上已在关闭页签步骤超时，本次未重建该夹具；新增断言已按新行为写入，由 `scripts/nacos-diff-acceptance.mjs` 独立覆盖本次功能。