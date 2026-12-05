# 任务拆解（按顺序执行；每步给出可核对的 pass/fail 信号）

## T1 m11 夹具骨架（`scripts/verify-modules/m11-knowledge.mjs`）
1. 内联 `M11_FIXTURE_TSX`：`createRoot` → `<WorkbenchShell>`，两条连接
   `m11-sql`(mysql, 含 workbench.queryTabs + templates) / `m11-know`)redis(`templates.knowledge` 列表)。
2. 内联有状态 mock bridge（`window.__m11`），实现 spec §D1 的 action 列表；
   `template-get/preview/merge-preview/merge/unmerge/archive/save/tidy-*` 必须在内存里维护
   `templates[] / archived[] / mergedFrom[]`，保证「条目 ±1」「关闭冲突」「撤销合并」可测。
3. `buildBasePartsFixture` 同款流程：esbuild stdin → `startFixtureServer` → 返回
   `{ url, ready, attach, setTheme, reset, focusConnection, delay, fail, recover, cleanup }`。
4. 自检：`fixture.build` 存在；页面出现 `.db-queries-page`（默认 mysql 连接）与
   `focusConnection('m11-know')` 后 `.db-knowledge-library`。
- **信号**：`node scripts/verify-modules/m11-knowledge.mjs --list` 或首轮运行 `na` 计数 = 0。

## T2 m11 入口与断言对接（同文件）
1. 修正真实入口：`openMergePanel` 改为「查询页行右键 → 查看相似… → 相似面板 → 合并《…》」
   （spec §1.2-2）；按钮 aria-label 由 `采用冲突 1` 改为 `采用冲突 1 左侧`。
2. `openLibrary` 改为 `focusConnection('m11-know')` + 点「经验库」页签 + 等 `.db-knowledge-library`。
3. `openSaveDialog` 走真实 SQL 页签保存入口；若 aria-label 与实现不符，**保留断言判 FAIL** 并在
   报告里写「断言写错/产品缺陷」而非改判据。
4. 14 条全部执行；`unverifiedMutation` 按 `MUTATION_PLAN` 逐条登记（未做变异 → 计入该数，不计绿）。
- **信号**：executed=14、na=0；输出 `{executed, failed, na, unverifiedMutation}` 四计数。

## T3 m11 颜色引用统一（同文件）
1. 删除本地 `rgbaOf` / `tokenRgba`，改 `import { colorEvaluator } from '../lib/color.mjs'`。
2. C1 底色差 ≥8、C2 字色/边色 = token、C3 三态底色两两不同，全部用同一 evaluator 取色。
- **信号**：`node scripts/lib/color.mjs` 3 项 PASS；m11 C 组输出含实测 rgb 值。

## T4 m14 V4 设计稿覆盖审计（只读，不改实现）
1. 在设计稿抓 `.btn` / `.btn.primary` / 内联 style / `.side-search` / `.rs-body` / `.badge`/`.badge.ok`
   的**全部**声明，列出最终生效值。
2. 若 4/8 被更高优先级覆盖 → V4 断言写错，改断言后重跑；若确认真红 → 列 m06 影响面
   （动作组总宽 129、命中区 24 等），本轮不改实现，交 Leader。
- **信号**：审计表（选择器 / 声明 / 特异性 / 最终值 / 结论）+ m14 复跑数字。

## T5 m14 focus-visible 特异性修复（`src/client/styles/m14-05.css`）
1. L7 改 `:where(.db-workbench) :where(button):focus-visible`（input/select 同改）。
2. 按 spec §6.3 把 L5/L6/L8/L9 与 `m14-36.css`、`m14-57.css` 的同类默认层一并降到 (0,1,0) 及以下。
3. 写一次性诊断脚本（`.tmp/`，用后删）：打印每条规则改前/改后特异性。
- **信号**：脚本输出 `before (0,2,1) → after (0,1,0)`；不出现 `!important` 新增。

## T6 特异性实测与回归
1. 诊断页：按 `gen-database-css` 顺序把分片拼到 `.tmp/m14-slices.css`（**不写 `src/client/style.css`**），
   注入后聚焦 `.db-tree-twist`，读 computed `outline-offset`。
2. 复跑 `verify:m14`（stale-css 下用 `VERIFY_ALLOW_STALE_CSS=1` 仅作诊断），确认 I1 未红。
3. 全仓同类规则清单（button/input/a/td/textarea/select）输出并逐条处理或登记例外。
- **信号**：`outline-offset: 1px`；I1 PASS；`git status` 无 `src/client/style.css` 变更。

## T7 交付
1. 分别输出 m11 / m14 的 executed / failed / na / unverifiedMutation 四计数。
2. 失败项逐条「实测值 vs 期望值 vs 归属」。
3. 颜色重复实现剩余清单（`style-gate-metrics.mjs`、`region-ga04-05/index.mjs`、`region-ga08-09/shared.mjs`）
   标注 `DUPLICATE-REMAINING` 与建议。
