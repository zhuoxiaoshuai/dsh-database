# 深色模式提亮 Tasks

依赖：`spec.md` 第 2 节令牌表为唯一事实源；按顺序执行，每步可独立回滚。

## T1 调色板落地（源码）

- [x] 修改 `src/client/workspace/parts/theme/theme-tokens.ts` 的 dark 块，逐项替换为 spec 第 2 节新值。
- [x] 执行 `npm run style:build`，确认 `theme.css` / `style.css` / `style-css.ts` 由生成器更新。
- 验证：`npm run style:build:check` 退出码 0。

## T2 深色验收期望同步

- [x] `scripts/region-ga01-03/ga02-tree.mjs`、`ga03.mjs`、`index.mjs`（BG.dark）。
- [x] `scripts/region-ga04-05/index.mjs`。
- [x] `scripts/region-ga06-07/index.mjs`。
- [x] `scripts/region-ga08-09/shared.mjs`、`measure-ga08.mjs`。
- [x] `scripts/region-ga10-11/lib.mjs`、`ga10.mjs`、`ga11.mjs`。
- [x] `scripts/region-ga12-13/index.mjs`（TOKENS.dark 与说明文本）。
- [x] `scripts/verify-modules/m05-editor.mjs` 注释值。
- [x] `scripts/verify-modules/m14-base.mjs` mutation 深色专属值 → `#F1F4F8`。
- [x] `test/workbench-theme.test.mjs` placeholder 示例注释。
- 验证：`rg '#1E1E1E|#E8E8E8|#9A9A9A|#232B36|#3C3C3C|#555555|#11151D|#333333|#2D2D2D' scripts test` 仅剩设计来源说明等有意保留项。

## T3 单测与构建闸门

- [x] `npm run check`。
- 验证：退出码 0；`workbench-theme.test.mjs` 对比度断言全过。

## T4 视觉与区域验收

- [x] `node scripts/ui-region-acceptance.mjs --region GA-02`。
- [x] `npm run test:theme-ui`。
- [x] `npm run test:plugin-ui`。
- [ ] `npm run test:style-gate`：仍为 68 项既有 `button.db-text-button` 22px 命中区不达标（与本次配色无关，改动未触及按钮高度）。
- 验证：GA-02 布局/颜色/功能 PASS；theme-ui、plugin-ui 退出码 0；深色截图 `artifacts/ui/style-gate/workbench-720-dark.png` 可读性明显提升。

## T5 模块判据

- [x] `npm run verify:m01`。
- [x] `npm run verify:m02`。
- [x] `npm run verify:m05`。
- [x] `npm run verify:m14`。
- 验证：m01 PASS（16 条）、m02 PASS（50 条）、m05 PASS（19 条，补 SUPERSEDED 深色/浅色覆盖）、m14 PASS（23 条）；变异台账已恢复。

## T6 收尾

- [x] 更新 `.trae/documents/ui-verification/stage-c/modules/m02-连接树与搜索树.md` 追加 2026-11-18 深色提亮替代记录（仅记录 token 值与理由）。
- [x] 向用户汇报改动文件、验证命令与截图路径。
- 不做：git commit、`install:desktop`。
