# 深色模式提亮专项 Spec

日期：2026-11-18
状态：待批准
范围：仅深色（dark）配色令牌与随之同步的验收口径；浅色、布局、交互不变。

## 1. 问题与目标

用户反馈深色模式下大部分元素太暗看不清（左树 schema/表名、网格表头与表名、元信息、选区），要求整体提亮。

根因：`theme-tokens.ts` 的 dark 调色板沿用 exec 的 `#1E1E1E` 面板 + `#9A9A9A` 次级文字 + `#3C3C3C` 分隔线，12px 小字号在截图缩放后对比度观感偏低；选中底 `#232B36` 与面板几乎融为一体。

目标：
1. 正文/次级文字/占位符在 `--db-panel` 上对比度 ≥ 7:1（正文 ≥ 12:1）。
2. 选中行、悬停行与面板有明确层次差（选中底可辨认）。
3. 保留中性蓝灰调性与 accent `#6BAAFF`，不回到绿色。
4. 不改浅色、不改布局与交互，不破坏既有对比度闸门（正文≥4.5、控件边界≥3）。

## 2. 令牌新值（唯一改动源）

文件：`src/client/workspace/parts/theme/theme-tokens.ts` → `workbenchThemes['mist-green'].dark`

| 令牌 | 旧值 | 新值 | 说明 |
| --- | --- | --- | --- |
| --db-bg | #11151D | #171C24 | 主背景提亮 |
| --db-panel | #1E1E1E | #22272F | 面板提亮 |
| --db-editor | #151515 | #1B2028 | 编辑器提亮 |
| --db-overlay-panel | #1E1E1E | #272D36 | 浮层提亮 |
| --db-surface | #1E1E1E | #272D36 | 表面提亮 |
| --db-nav | #2D2D2D | #2C323B | 导航底 |
| --db-hover | #333333 | #343B46 | 悬停更可辨 |
| --db-tree-sel | #232B36 | #2F3E56 | 树选中提亮 |
| --db-row-sel | #232B36 | #2F3E56 | 行选中提亮 |
| --db-selection | #232B36 | #2F3E56 | 选区提亮 |
| --db-text | #E8E8E8 | #F1F4F8 | 正文提亮 |
| --db-muted | #9A9A9A | #BCC5D1 | 次级文字提亮 |
| --db-muted-strong | #C4C4C4 | #DDE3EB | 选中行次级文字 |
| --db-placeholder | #9A9A9A | #AFB8C4 | 占位/行号 |
| --db-line | #3C3C3C | #414954 | 分隔线提亮 |
| --db-line-strong | #555555 | #616B79 | 强分隔线 |
| --db-grid-line | #454545 | #4B545F | 网格线 |
| --db-control-line | #8A8A8A | #98A3B1 | 控件边界（保持≥3） |
| --db-on-accent | #11151D | #131820 | 与提亮后的 bg 对齐 |
| --db-tint | #22303F | #2A3A50 | 浅强调底 |
| --db-ok | #65C466 | #7BDD8A | 状态绿提亮 |
| --db-warn | #E5A84B | #F0B75E | 状态橙提亮 |
| --db-info | #5FA8E6 | #79BCF2 | 状态蓝提亮 |
| --db-ok-tint | #1E3324 | #1F3A28 | 状态底 |
| --db-warn-tint | #3A2F1C | #453821 | 状态底 |
| --db-error-tint | #3A2222 | #452828 | 状态底 |
| --db-info-tint | #1C2C3A | #20344A | 状态底 |
| --db-on-danger | #281B1B | #2A1B1B | 危险按钮文字 |
| --db-state-mix | 12% | 14% | 状态底混合略强 |
| --db-disabled-text | #858585 | #A2ABB7 | 禁用文字提亮 |
| --db-disabled-bg | #282828 | #2C323B | 禁用底 |
| --db-disabled-line | #444444 | #4C5461 | 禁用边界 |
| --db-shadow | 0 6px 22px #00000024 | 0 6px 24px #00000040 | 提亮后需更强投影分层 |
| --db-shadow-soft | 0 1px 3px #00000018 | 0 1px 3px #0000002E | 同上 |
| --db-backdrop | #03060B4D | #03060B80 | 弹窗遮罩加深以保证前景可读 |
| --db-sql-keyword | #6BAAFF | #7BB6FF | 语法提亮 |
| --db-sql-string | #65C466 | #7BDD8A | 语法提亮 |
| --db-sql-number | #E5A84B | #F0B75E | 语法提亮 |
| --db-code-property | #5FA8E6 | #79BCF2 | 语法提亮 |
| --db-code-comment | #9A9A9A | #AEB7C3 | 注释提亮 |
| --db-search-match | #665B37 | #7A6A3C | 搜索命中底提亮 |
| --db-diff-add | #1E3324 | #1F3A28 | 差异底 |
| --db-diff-remove | #3A2222 | #452828 | 差异底 |
| --db-diff-add-text | #7EE08A | #8CEB98 | 差异文字 |
| --db-diff-remove-text | #FFB4A9 | #FFC0B6 | 差异文字 |

保持不变的深色令牌：`--db-accent` (#6BAAFF)、`--db-accent-hover` (#8CBEFF)、`--db-accent-active` (#A9D0FF)、`--db-error`/`--db-danger` (#FFB4A9)、`--db-danger-hover` (#FFC9C0)。

## 3. 生成链与禁止项

- 只改 `theme-tokens.ts`，随后执行 `npm run style:build`，由脚本生成 `src/client/theme.css`、`src/client/style.css`、`src/client/style-css.ts`。
- 禁止手改上述生成文件；`npm run style:build:check` 必须通过。
- 不新增组件、不改布局/尺寸/交互。

## 4. 验收口径同步（深色期望值）

按新值更新以下脚本中的 dark 期望（只改期望值/说明文本，不改断言逻辑）：

1. `scripts/region-ga01-03/ga02-tree.mjs`（nav/panel/hover/rowSel/selLine/text/muted/ok/warn/info）
2. `scripts/region-ga01-03/ga03.mjs`
3. `scripts/region-ga01-03/index.mjs`（BG.dark）
4. `scripts/region-ga04-05/index.mjs`
5. `scripts/region-ga06-07/index.mjs`
6. `scripts/region-ga08-09/shared.mjs` 与 `measure-ga08.mjs`
7. `scripts/region-ga10-11/lib.mjs`、`ga10.mjs`、`ga11.mjs`（含说明文本）
8. `scripts/region-ga12-13/index.mjs`（TOKENS.dark + 证据说明文本）
9. `scripts/verify-modules/m05-editor.mjs`（注释中的 rowSel 值）
10. `scripts/verify-modules/m14-base.mjs`（跨主题残留 mutation 的深色专属值改为 #F1F4F8）
11. `test/workbench-theme.test.mjs`（仅更新 placeholder 注释中的示例值）

`selLine`（选中描边）按 `--db-accent 28% + --db-panel` 现算：新值为近似 `#43536B`，以渲染实测为准，容差沿用脚本既有 `colorDiff`。

## 5. 验证步骤（全部必须给出 pass/fail）

1. `npm run style:build` → `npm run style:build:check`：生成链一致。
2. `npm run check`：typecheck + 单测 + 生成检查 + build 全绿（含 `workbench-theme.test.mjs` 对比度断言）。
3. `node scripts/ui-region-acceptance.mjs --region GA-02`：浅/深树颜色与几何全绿，产物 `artifacts/ui/region-matrix/GA-02.png`。
4. `npm run test:theme-ui`、`npm run test:plugin-ui`、`npm run test:style-gate`：主题、插件、样式闸门全绿。
5. `npm run verify:m01`、`npm run verify:m02`、`npm run verify:m05`、`npm run verify:m14`：模块判据与变异台账全绿。
6. 深色截图人工核对：左树表名、网格表头/表名、元信息、选中行、弹窗前景可读。

## 6. 风险与回滚

- 风险：深色期望值分散在 13 个脚本，漏改会导致 region 报告 FAIL；通过第 4 节清单逐一同步，并以 `verify:*` 复跑兜底。
- 风险：`--db-line` 提亮可能削弱分隔线观感；已限制在 `#414954`，不改变 1px 宽度。
- 回滚：单文件回退 `theme-tokens.ts` 并重跑 `npm run style:build`；脚本期望按同一映射反向恢复。

## 7. 批准点

批准后按 `tasks.md` 顺序执行；未批准前不改任何源码。不执行 git commit，不执行 `install:desktop`。
