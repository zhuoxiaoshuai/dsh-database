# 基础组件统一优化计划（v1.2 落地）

2026-12-19｜依据：`design/mockup-2026-12-19/README-components.md`、`components-board.*`、`table-unified-v1.2.css`、`REVIEW-components-v1.md`、`AGENTS.md §0`、`docs/frontend-ui-components.md`、`docs/connection-form-spec.md`。

## 1. 目标与边界

把最终设计稿 v1.2 落成可复用的共享样式与公共组件：按钮、页签、非连接弹窗、标题层级、卡片、小配件，以及暗色、焦点、命中区、强制颜色与减少动效兜底。目标是视觉与交互统一，不改业务逻辑、数据流、权限与执行身份。

范围内的硬约束：

- 所有可见文字 ≥ 12px，字重只用 400 / 700；不新开小字豁免。
- 控件圆角 6、面板 8、浮层 10；选中 `--db-row-sel`，淡底 `--db-tint`；不新增主题令牌。
- 连接弹窗维持 `AGENTS.md §0` 与 `docs/connection-form-spec.md` 的硬规范，本轮不改造其布局，只回归验证。
- 结果栏页签归表格统一稿；`.db-kafka-tabs` 是分段控件，不并入页签改造。
- 禁用态纯色令牌（`--disabled-bg/text/line`）牵涉 20+ 页面，单列批次，不混入基础批次。
- 资源卡是新增建议组件，产品当前无现成宿主；宿主页面确定前不写空壳组件。

不做：业务重构、表格交互重做、连接弹窗列模型调整、编辑器改造、全仓字重/小字的大范围批量替换。

## 2. 现状与风险

| 事项 | 事实 | 对计划的影响 |
| --- | --- | --- |
| 设计基线 | 组件 v1.2 已定稿；同日新增 `table-*-unified-v1.2.*` 与 `unified-v1.2.css`（并行产物） | 实施前必须冻结「组件 v1.2 + 表格统一 v1.2」共同基准，避免两稿漂移回 `12` 圆角、`#EFF4FD` 选中、`10.5` 字号等旧值 |
| 验收夹具 | `src/client/workspace-sources.tsx` 在 `57da74b` 删除，8 个脚本 9 处 import 仍引用它，`test:style-gate` 在 esbuild 阶段即失败 | 批次 0 先修；从 `57da74b^` 找回 `StandardSourceMount`，迁入 `scripts/support/` 并统一改 import，不把测试夹具放回生产目录 |
| 工作树 | 约 618 项既有改动，含并行会话在制文件 | 实施必须在独立分支/worktree 或严格文件白名单内进行；禁止整树 reset、禁止覆盖他人在制改动 |
| 闸门冲突 | `scripts/style-gate-metrics.mjs`：`controlMaxHeight: 28`、`fontMin: 12`、`tableRowMaxHeight: 28`、`accentMaxRatio: 1.5%`、`boundaryContrastMin: 3`；结果页签要求等于 `--db-rtab-height`（现状 31px），表格统一稿结果栏 32px（31 + 1px 底线） | 已按表格重设计 v1.3 裁决：`--db-rtab-height:31px` 与闸门断言同步，禁止绕过 |
| 样式产物 | 改 `src/client/style.css` 后由 `npm run style:build` 同步 `src/client/style-css.ts`；`style:build:check` 校验一致性 | 每个批次都先改 `style.css` 再重建产物，不能只改一处 |
| 公共落点 | `controls/button.tsx`、`overlay/dialog-frame.tsx`、`layout/workspace-tabs.tsx`、`layout/resource-list.tsx`（`ResourceHeading`）、`layout/resource-metrics.tsx`、`layout/query-result-frame.tsx`；样式主要在 `src/client/style.css` | 优先改共享入口与共享规则，业务页只做必要结构补齐，不逐页堆覆写 |
| 主题与对比 | 控件描边必须用 `--db-control-line`（现状 light 3.48:1 / dark 7.34:1），不得退回 `--line-strong`（1.50 / 2.08） | 新增按钮/输入规则时一并检查边界对比；浅色模式补测 |

## 3. 分阶段计划

### 批次 0 · 基线冻结与恢复夹具（P0，约 0.5–1 天）

1. 冻结实施基准：并排核对 `README-components.md`、`components-board.css`、`unified-v1.2.css`、`table-unified-v1.2.css`；把共享令牌、圆角、按钮高度、页签高度、字号、字重的最终值写成一张《落地对照表》放进 `docs/`，冲突项当场裁决。
2. 恢复验收夹具：从 `57da74b^` 取回 `StandardSourceMount` 实现，按当前组件签名适配后放到 `scripts/support/workspace-sources.tsx`；统一替换 8 个脚本的 9 处 import（`style-gate-ui-acceptance`、`public-components-ui-acceptance`、`sql-workspace-ui-acceptance`、`plugin-ui-acceptance`、`oceanbase-ui-acceptance`、`redis-read-ui-acceptance`、`source-module-ui-acceptance`、`editor-performance-ui-acceptance`）。
3. 跑一次基线：`npm run style:build:check`、`npm run typecheck`、`npm run test:style-gate`、`npm run test:connection-form`，记录当前失败清单，区分「夹具导致」与「存量问题」。
4. 建立文件白名单与批次提交策略；确认不触碰并行会话的 `table-*` / `shoot-v1.2.mjs` 在制文件。

退出条件：`test:style-gate` 能跑到业务断言阶段；基线失败有清单；结果栏页签高度冲突有结论。

### 批次 1 · 共享令牌与按钮族（P0，约 2–3 天）

1. 对齐 `theme.css` / `theme-tokens.ts` 既有令牌，不改令牌值、不新增令牌；统一使用 `--db-control-line`、`--db-hover`、`--db-tint`、`--db-row-sel`、`--db-danger-hover`。
2. 按钮族按设计稿收敛：主按钮 `.db-primary`、次按钮 `.db-btn`、轻按钮 `.db-text-button`、图标按钮 `.db-icon-button`、危险按钮 `.db-danger-button`、Redis 按钮 `.db-redis-btn`、停止按钮 `.db-stop`、工具栏按钮 `.db-sql-toolbar-btn`、连接弹窗「测试连接」`.db-dialog-test`。
3. 统一高度（常规 26 / 紧凑 24）、圆角 6、图标 14、内距与 gap、400/700 字重、hover / active / disabled 状态；次按钮与输入框描边用 `--db-control-line`；焦点统一 `:focus-visible` 2px accent + offset 2，在 `overflow:hidden` 容器内改内描边。
4. 「测试连接」保留 tint 实心自检槽位（`--tint` 底 + `--accent-hover` 字）；其余弹窗不放自检槽位。ghost 方案不采用。
5. 逐族清理被新规则覆盖的旧覆写，仅删除确认失效的规则；局部特殊布局（工具栏、对象列表头、Kafka 面板、详情底栏等）保留例外并列入清单，禁止 `!important` 堆叠。
6. 验收：`npm run style:build && npm run typecheck && npm run test:style-gate && npm run test:connection-form && npm run test:public-ui`；浅/深色截图抽查按钮态；`accent-area ≤ 1.5%`。

退出条件：按钮族规则只剩一组共享入口；连接弹窗几何与文案验收不变；无小字与中间字重新增。

### 批次 2 · 表格统一稿对齐（P0，与表格稿并行协同，约 2–3 天）

1. 先完成批次 0 的高度裁决，再改表格相关规则；不与批次 1 混在一个提交。
2. 对齐表格统一稿的基准值：卡片圆角 8、选中 `--db-row-sel`、徽章 18/12、字号 ≥ 12、单元格行高 28 与表头 30；结果栏页签按裁决值落地（35 或经批准的 32）。
3. 涉及 `STYLE_GATE_LIMITS` 或 `--db-rtab-height` 的改动必须与实现同提交，并写明原因；未获确认不放宽闸门。并行会话的 `table-unified-v1.2.*` 不被直接覆盖，由表格稿维护方收口。
4. 验收：`npm run test:grid-copy`、`npm run test:grid-fields`、`npm run test:grid-scrollbar`、`npm run test:tab-results-ui`、`npm run test:style-gate`。

退出条件：表格稿与组件稿共用同一令牌与几何基准；结果栏高度无冲突。

### 批次 3 · 组件族落地（P0，约 4–6 天）

按 3a → 3b → 3c → 3d 小步提交，每一步跑对应验收与 `test:style-gate`。

**3a 页签（约 1–1.5 天）**

- 范围：工作区文档页签（`.db-query-tabs/.db-query-tab`，28px）与内容详情页签（`.db-detail-tabs`、`.db-nacos-feature-tabs`，28px）；不动 `.db-kafka-tabs` 与结果栏页签。
- 落地：激活 2px 底线 + 700 字重；序号只保留 SQL / Query 场景；去除尾部重复「AI 对话」与钉住竖线；未保存态 6px 蓝点 + `title="未保存"` + `aria-description`；关闭按钮视觉 20×20、`::before inset:-2px` 命中 24×24、`hover:none` 常驻。
- 结构：`WorkspaceTabs` 等共享组件补 WAI-ARIA APG Tabs 角色、左右方向键、Home / End、Delete 关闭；激活计数用 `--tint` 底 + `--accent-hover` 字，非激活计数用 `--hover` 底 + `--muted` 字，不改业务关闭/钉住/切换语义。
- 验收：`npm run test:workspace-ui`（或覆盖页签的现有脚本）、`npm run test:sql-workspace`、键盘与焦点手测；`test:style-gate`。

**3b 非连接弹窗（约 1–1.5 天）**

- 范围：`DialogFrame` 及 `useWorkbenchConfirm` 复用路径；连接弹窗单独列例外。
- 落地：标题区 44 → 内容区（唯一滚动区）→ 底栏保持 42（`--overlay-panel` 白底 + 顶线）；宽度档 400 / 600 / 680 / 880 / 900；标题 14/700；32×32 图标块只对确认 / 危险 / 警告类可选提供，`DialogFrame` 增可选插槽；说明放正文首行。
- 文案：确认弹窗按真实归档语义，例如「删除后将不再出现在查询列表」；X 等价取消，默认焦点不落危险按钮，Esc / 遮罩 / 焦点归还沿用现状。
- 连接弹窗：只验证不改动，保留其 680 宽、标题 44 / 底栏 46 与全部 `§0` 规范；每批次后跑 `npm run test:connection-form`。
- 验收：`npm run test:public-ui`、`npm run test:connection-form`、`npm run test:workspace-ui` 的嵌套弹窗/焦点用例。

**3c 标题、卡片与提示（约 1–1.5 天）**

- 标题层级：页面标题 16/700、区块标题 14/700、卡片标题 13/700、正文 13/400、辅助/标签 12/400、指标数字 20/700；先改共享 `ResourceHeading` 与公共标题选择器，再清理页面内旧覆盖。
- 卡片：基础卡圆角 8、标题 13/700、静态卡片无阴影；选中用主色描边 + `--db-tint` 纯色底 + 右上勾，不用 `color-mix`；指标 `+12%` 改中性 chip，不占 info 蓝。
- 语义色：info 只给环境/中性信息；已连接用 ok/warn/error 状态点 + 文字；危险悬停用 `--db-danger-hover`。
- 资源卡：作为新增组件先不实现；若确定宿主页面，单开增量，不阻塞本批次。
- 验收：`npm run test:style-gate`、`npm run test:theme-ui`、`npm run test:public-ui`，浅/深色对照图。

**3d 小配件与韧性兜底（约 1 天）**

- 徽章 18 高 / 12 字号（树内沿用 16/12）、键帽 20 高 / 12 字号、状态点 6px；主按钮 `kbd` 同步为 20/12，不新增第三套尺寸。
- 统一 tooltip 触发说明与可访问名称；补齐 `forced-colors`（Highlight 描边）、`prefers-reduced-motion`（spinner 静止保留文字）、`hover:none`。
- 验收：浅/深色、高对比模式 smoke、窄宽 420 / 768 / 1200 检查；`npm run test:style-gate`。

退出条件：上述组件在共享入口与样式表中各只有一套实现；未改连接弹窗布局；全部批次相关脚本通过。

### 批次 4 · 禁用态专项（P1，约 1–2 天）

1. 先盘点使用 `opacity` 或混合色表达禁用的页面，列出「共享按钮 / 表单控件 / 页面级按钮」三类清单。
2. 改用 `--disabled-bg/text/line` 纯色令牌；浅色禁用文字现状 3.18:1，实施前先复核是否需提深令牌值（涉及令牌变更，须确认后再改）。
3. 禁用在按钮、输入框、下拉、菜单项中的一致性由 `test:public-ui` + 页面抽查覆盖；不把该批次并入批次 1–3。

退出条件：清单内页面全部改用纯色令牌，令牌值变更记录在案。

### 批次 5 · 全量回归与交付（P1，约 1–2 天）

1. 自动门禁：
   - `npm run typecheck`
   - `npm run style:build && npm run style:build:check`
   - `npm run test:style-gate && npm run test:style-gate:exemptions`
   - `npm run test:connection-form`
   - `npm run test:public-ui && npm run test:theme-ui && npm run test:sql-workspace`
   - `npm run test:grid-copy && npm run test:grid-fields && npm run test:tab-results-ui`
   - `npm run test:workspace-ui && npm run test:plugin-ui`
   - 如版本发布：`npm run test` / `npm run verify:all`（按当轮实际耗时决定）
2. 视觉验收：浅/深色、420 / 768 / 1200px、弹窗与页签关键路径、暗色窄栏；关键截图存档，临时脚本与截图用完即清。
3. 文档与交付：更新 `docs/frontend-ui-components.md`（可选图标插槽、页签 ARIA 约定、新共享令牌用法）；在 `docs/` 记录完成情况与未验证项；按仓库流程 `npm pack` 出 tgz，桌面端由用户重装做最终确认。
4. 清理：只保留最终产物，删除临时探针/profile/诊断文件；不提交设计目录中无关在制文件。

退出条件：门禁通过，或有明确记录的未执行项与原因；交付目录干净。

## 4. 里程碑与工作量

| 里程碑 | 内容 | 预估 | 依赖 |
| --- | --- | --- | --- |
| M0 | 批次 0 完成：基准冻结、夹具恢复、基线可跑 | 0.5–1 天 | 无 |
| M1 | 批次 1 完成：令牌与按钮族统一 | 2–3 天 | M0 |
| M2 | 批次 2 完成：表格统一稿对齐 | 2–3 天 | M0；与表格维护方协同，可与 M1 并行 |
| M3 | 批次 3 完成：页签 / 弹窗 / 标题卡片 / 小配件 | 4–6 天 | M1；3b 依赖 M1 的共享按钮态 |
| M4 | 批次 4–5 完成：禁用态专项、全量回归与交付 | 2–4 天 | M3 |

合计约 10–15 人日（单人串行估算；M1/M2 并行可压缩关键路径）。关键路径：M0 → M1 → M3 → M4。

## 5. 风险与回滚

- **存量改动混杂**：工作树已有大量变更，先冻结本任务文件白名单，按批次提交；任何批次可单独回退，不整树 reset。
- **样式覆写反噬**：按钮/页签历史局部规则多，按族清点并逐条确认失效后再删；保留特殊布局例外，必要时先加具名例外再收敛，不用 `!important`。
- **闸门与设计冲突**：结果栏 32 vs 35、禁用态对比 3.18:1 等必须先决策后改代码；不允许先改实现再放宽断言。
- **连接弹窗误改**：批次 3b 的任何共享规则变更都必须跑 `test:connection-form`；连接弹窗的列模型、导入命令置顶、必填顺序、顶边固定与 `max-height` 不碰。
- **回归范围大**：按 3a–3d 小步提交，每步跑对应 UI 脚本 + `test:style-gate`；如某步失败，回退该步提交而非带病进入下一步。

## 6. 待确认（默认建议）

1. **结果栏页签高度**：v1.3 已裁决为 `--db-rtab-height: 31px`（结果栏 32 = 页签 31 + 1px 底线），尚未合并的旧 35px 建议作废。
2. **禁用态 token**：同意单列批次；浅色 `--disabled-text` 是否提深，先做对比复核再定，默认不在基础批次改令牌值。
3. **资源卡**：默认不做，等明确宿主页面后单列需求。
4. **测试连接**：保留 tint 实心自检槽位，仅连接弹窗使用；其他弹窗不放。
5. **普通弹窗底栏**：保持 42px 白底 + 顶线，不升 48 / 浅底；连接弹窗 46px 例外不变。

确认以上默认项后，即可按批次 0 开始实施；每批次交付时附实际验证结果与截图。