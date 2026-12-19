# m11 / m14 夹具接通与颜色量具唯一化 · 规格

> 目标：让 m11（14 条）+ m14（20 条）共 34 条断言第一次真正执行，并交出真实计数与逐条归因。
> 约束：只改 `scripts/verify-modules/m11-*.mjs`、`m14-*.mjs`（颜色公共层 `scripts/lib/color.mjs` 为已授权新增/引用）；
> 不改产品代码、不改样式分片、不跑 `style:build`、不提交 git。

## 1 现状证据（本轮已核实）

### 1.1 执行状态
| 模块 | fixture.build | 断言 | 当前结果 |
|---|---|---|---|
| m14 | 已接最小挂载（真实组件 + 真实 style.css） | 20 + 2 DESIGN-GAP | executed=20，failed=1（V4 真红），其余通过 |
| m11 | 缺失 | 14 | na=14，一条未执行 |

### 1.2 产品实现事实（决定夹具形态，已读源码）
1. `.db-knowledge-library` 只由 source workspace（redis/kafka/nacos）的「经验库」页签渲染
   （`source-workspace.tsx` L181）；SQL workspace 没有该页签，`QueriesPage` 也没有。
2. SQL 侧合并入口：查询列表行右键「查看相似…」→ `template-get` + `template-preview`
   → `SimilarPanel`（`aria-label="相似条目"`）→ 点「合并《…》」→ `KnowledgeMergeDialog`
   （`aria-label="合并经验"`）→ `TemplateMergePanel`（`.db-merge-panel`）。
3. `.db-merge-block` **存在**（`merge-panel.tsx` L235、`style.css` L1902 `.db-merge-block{display:flex;flex-direction:column;gap:1px`）。此前「不存在」结论作废。
   单侧按钮 aria-label 为「采用冲突 1 左侧」/「关闭冲突 1 左侧」，不是「采用冲突 1」。
4. 归档：普通行直接 `template-archive`，**无确认框**；仅 `mergedFrom.length > 0` 弹
   `KnowledgeArchiveDialog`，标题「删除合并结果」，正文无「不可撤销」。
5. `.db-queries-version` 现为 9.5px 行内徽标（`style.css` L2122 `font-size:9.5px`，1px 边框 + 2px 内边距）；原「12px 行内文本、不是 9px 徽标」判断随重建更新，已作废。
6. 查询页搜索框真实 DOM 为 `.db-queries-head > .db-catalog-search input`（`min-width:120px`）。
7. tidy 横幅 `.db-template-tidy-banner` 同时存在于 `QueriesPage` 与 `KnowledgeLibrary`。
8. 知识条目 `KnowledgeItem` 必须含 `analysis.operation`、`version`（数字）、`tags[]`、`text/title/summary`。

## 2 决策（本轮执行口径，不再讨论）

### D1 m11 夹具形态：单页挂真实 `WorkbenchShell`，两条连接
- `m11-sql`（dialect=mysql）：提供查询列表、SQL 页签、相似/合并/归档。
- `m11-know`（dialect=redis）：提供 `.db-knowledge-library`（V2 元信息、V5 库溢出、F3 条目计数）。
- 理由：14 条断言的选择器分属两侧，且必须走真实交互（双击、右键、拖拽、Esc）；
  只挂组件会绕过 `workspace-bindings` 的保存/归档/相似链路，等于自造 DOM。
- fixture 对外能力：`build()` 返回 `{ url, ready, attach, setTheme, reset, focusConnection(id), delay(action,ms), fail(action), recover(action), cleanup }`；
  `delay/fail/recover` 作用于页面内 mock bridge 的 action 级开关，供 V4 / F1 失败路径使用。
- mock bridge 必须实现的有状态 action：
  `template-search`、`template-get`、`template-preview`、`template-merge-preview`、
  `template-merge`、`template-unmerge`、`template-archive`、`template-save`/`template-publish`、
  `template-tidy-get`、`template-tidy-reject`、`template-tidy-approve`、
  `knowledge-search`、`knowledge-get`、`knowledge-publish`、`knowledge-archive`。
  其余 action 返回 `{ items: [] }`，不抛错。

### D2 断言只改「事实性选择器/入口」，不放宽任何判据
允许的改动：把 `openLibrary`/`openMergePanel`/`openSaveDialog` 的**入口路径**改成产品真实路径；
把 `采用冲突 1` 改成产品真实 aria-label。
不允许：改期望值、加容差、删断言、把 FAIL 记成 na/DESIGN-GAP。
真红逐条给「实测值 vs 期望值 vs 归属（产品缺陷 / 断言写错 / 夹具前置不足）」。

### D3 颜色解析唯一实现
- 唯一实现：`scripts/lib/color.mjs`（已交付并自检 3 项 PASS）。
- m11 删除 `rgbaOf` / `tokenRgba` 两处 canvas 私有实现，改用
  `colorEvaluator()`（元素属性）与同一 evaluator 读 `--db-*` token。
- m14 已引用 `contrastEvaluator()`，不再改动。
- 归属边界：`scripts/style-gate-metrics.mjs`、`scripts/region-ga04-05/index.mjs`、
  `scripts/region-ga08-09/shared.mjs` 三处仍有私有解析，但它们不是「模块脚本」，
  本轮改动会超出「只改 m11/m14」的授权且各有独立回归；
  在交付报告中登记为 `DUPLICATE-REMAINING`（附文件与函数名），建议单独立项迁移。

### D4 V4（m14）设计稿覆盖审计与 m06 影响面
- 本轮**不改实现**，只交付审计结论：在设计稿把 `.db-primary`（`.btn` / `.btn.primary` / 内联）、
  输入框、空态、徽标四处**全部声明**列齐，确认 `4/8` 是否最终生效值。
- 若确认被覆盖 → V4 断言写错，改断言并重跑；若确认真红 → 先算 m06（动作组总宽 129、命中区 24）
  等连带影响面，再一次性改到位；本轮不擅自改。

## 3 交付物
1. `scripts/verify-modules/m11-knowledge.mjs`：接通 `fixture.build`、真实入口、颜色引用统一。
2. `scripts/verify-modules/m14-base.mjs`：仅 V4 审计结论落地（断言或设计缺口登记），不夹带其他改动。
3. 真实数字（终端 + `verify-report/m11.json` / `m14.json`）：
   `executed / failed / na / unverifiedMutation` 四项，失败逐条归因。
4. 本目录 `tasks.md` 与执行记录。

## 4 验收判据
| # | 判据 | 命令 |
|---|---|---|
| A1 | 颜色量具自检 3 项 PASS | `node scripts/lib/color.mjs` |
| A2 | m14 真跑：executed=20、na=0 | `node scripts/verify-modules/m14-base.mjs` |
| A3 | m11 真跑：executed=14、na=0 | `node scripts/verify-modules/m11-knowledge.mjs` |
| A4 | 改动范围受控：仅 m11/m14 脚本、`scripts/lib/color.mjs`、m14 写集分片（m14-05/36/57）、本目录文档 | `git status --short` |
| A5 | 报告含 4 个计数与逐条失败归因 | `verify-report/m11.json`、终端摘要 |
| A6 | 特异性证据：改前/改后数值 + `.db-tree-twist` 实测 `outline-offset:1px` + 同类规则清单 | 诊断输出 |

## 5 风险与前置
- **stale-css**：分片与 `style.css` 不同步时 runner 默认 FAIL（另一会话正在改分片）。
  诊断轮允许 `VERIFY_ALLOW_STALE_CSS=1`，该轮结果带 `staleCss=true`，**不作验收结论**。
- m11 部分断言按「想象 DOM」写成（版本徽标、归档确认文案），预计真红；
  不修断言求绿，逐条给归因，交 Leader 裁决。

## 6 追加任务：m14 focus-visible 特异性修复（父会话裁决）

### 6.1 事实
`src/client/styles/m14-05.css:9`：
`:where(.db-workbench) :where(button):focus-visible` … `outline:2px solid var(--db-accent);outline-offset:2px`（input/select 同款，同一行）
- 计算特异性 = (0,1,0)：`:where()` 把祖先与元素选择器降到 0，只剩 `:focus-visible`(0,1,0)（原稿用非 `:where()` 写法为 (0,2,1)，已在重建中降级）。
- 组件规则 `.db-tree-twist:focus-visible` = (0,2,0)，输给全局，`outline-offset:2px` 覆盖设计值 1px。

### 6.2 改法（只降全局，不抬局部）
改为 `:where(.db-workbench) :where(button):focus-visible`（input/select 同改），
计算特异性降到 (0,1,0)：仅保留 `:focus-visible` 的 (0,1,0)，祖先与元素都进 `:where()`。
结果：任何具名组件规则（≥0,1,1）都能覆盖全局默认；不再需要 `!important` 或加码。

### 6.3 同类问题一次性处理（不只修一条）
扫描 `src/client/styles/*.css` 里「`.db-workbench` + 全局元素」的默认层规则，统一把祖先
（以及必要时的元素）包进 `:where()`：
- `m14-05.css` L7（`button/input/select` font）、L6（button 默认外观）、L7（focus）、L8（input/select 底样式）、L9（placeholder）；
- `m14-36.css` L7（transition）、L14（input/select 圆角/边色）、L15（placeholder）、L16（disabled）、L17（textarea/summary/[tabindex] focus）、L20（button:disabled）；
- `m14-57.css` L6-9（transition）、L15（button:active）。
判定标准：默认层只允许 (0,1,0) 及以下；组件具名规则必须能无 `!important` 覆盖。
**不动** `m14-19.css`（checkbox/radio 的 `!important` 是另一类硬约束，不在本次范围）。

### 6.4 验证（不生成 `style.css`）
1. 报改前/改后计算特异性（脚本按 `:where()`=0、类=10、元素=1 计算并打印）。
2. 诊断页测量 `.db-tree-twist:focus-visible` 的生效 `outline-offset`（期望 1px）：
   把分片按 `gen-database-css` 的同一顺序拼到 `.tmp/` 临时 CSS（**不写 `src/client/style.css`**），
   夹具注入后聚焦节点读取 computed style。诊断产物用后删除。
3. 复跑 `verify:m14`：确认 I1（outline ≥2px）未被带红；若红，先检查是否全局默认值本身需要调整，
   不许改 I1 判据。stale-css 下该轮标 `staleCss=true`，只作诊断证据。
4. 输出「改前/改后特异性 + 实际 outline-offset + 全仓同类规则清单」三项证据。

### 6.5 本轮实测记录（2026-11-15）

**状态：分片已还原，改动转入待应用补丁 `.tmp/m14-focus-visible-where.patch.md`。**
原因：父会话按 `style.css` sha256 `4e171ef5…` 放行了 m07 与 m10/m12 两条变异线，
改分片会让 `style:freshness` 转 stale，与重建同后果。故本轮只留证据、不动分片；
正式落地与 `m14-36.css:20` 同族焦点环一起进下一次统一重建窗口（同批降级 + 一次重建 + 一轮全模块复跑）。

**（1）计算后特异性**

| 选择器 | 改前 | 改后 |
|---|---|---|
| `.db-workbench button:focus-visible`（全局默认层） | (0,2,1) | — |
| `:where(.db-workbench) :where(button):focus-visible` | — | (0,1,0) |
| `.db-tree-twist:focus-visible`（m02-12.css:2） | (0,2,0) | (0,2,0) |

改前全局层赢（(0,2,1) > (0,2,0)），改后组件层赢。同类条目（`input`/`select` 三族同规则）一并降级。

**（2）注入诊断结果 —— 标注：注入诊断，非运行时证据**

方法：用 `scripts/lib/css-freshness.mjs` 的 `concatSlices` 在内存中拼当前分片，静态页 + 键盘 Tab 聚焦，读 computed style。
**该结果不能作为验收证据**；`m02 A25` 仍需下一步真重建后复跑。

| 场景 | `.db-tree-twist` outline | `.db-tree-twist` outline-offset | 普通 `button` outline-offset |
|---|---|---|---|
| 改前 | solid 2px | **2px** | 2px |
| 改后 | solid 2px | **1px** | **2px** |

即组件规则拿回 1px，全局默认层对其它按钮仍是 2px（m14 I1 的 2px 语义不变）。
测量备注：首轮 outline-style 读到 `none`，原因是静态页未挂主题 token（`var(--db-accent)` 无效导致 shorthand 失效）；
补 `--db-accent` 后复测为 `solid 2px`，已排除量具问题。

**（3）同族候选批次处置**

可入批（已有「组件规则被压」实证）：
- `m14-05.css:5` `.db-workbench button`（display/gap/white-space，(0,1,1)）——实证见 `m14-57.css` L21-22 注释。
- `m14-36.css:20` `.db-workbench textarea/summary/[tabindex="0"]:focus-visible`（(0,2,1)/(0,2,0)）——与本次同族缺陷。

暂不入批（先攒证据）：`m14-05:5`（font）、`m14-05:8`（input/select 尺寸）、`m14-36:17`（输入框边框）、`m14-57:15`（button:active transform）。
保留不动：`m14-36:23`（禁用态默认层）、`m14-19:2`（checkbox/radio 16px，含 `!important`）。

**（4）还原后的仓库状态**

- `src/client/style.css` sha256 = `4e171ef51ed2fd77b301f760127ad3b78885e3aac8cb752707cd2b71c11bf6be`（与放行指纹一致）
- `npm run style:freshness` → `style.css 与分片一致`
- `npm run style:build:check` → `check ok：style.css / theme.css / style-css.ts 与分片一致`
