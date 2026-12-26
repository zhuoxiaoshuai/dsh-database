# 基础组件统一优化 · 实施记录

2026-12-19｜对应计划：`docs/component-optimization-plan.md`（v1）；依据：`design/mockup-2026-12-19/README-components.md`、`components-unified-v1.2.css`、`unified-v1.2.css`、`REVIEW-components-v1.md`。

## 已完成

- **批次 0 · 夹具恢复**：新建 `test/fixtures/workspace-sources.tsx`（`StandardSourceMount` 包装真实 `WorkbenchShell`，映射旧 `connection.workbench.queryTabs` 为持久页签），替换 8 个验收脚本的损坏 import；修复 `style-gate-metrics` 浏览器端 `process.env` 引用与 Kafka/知识库/宽视口夹具。
- **批次 1 · 按钮族与令牌**：统一 `.db-primary` / `.db-btn` / `.db-redis-btn` / `.db-danger-button` / `.db-sql-toolbar-btn` / `.db-stop` / `.db-text-button` / `.db-icon-button` 几何（26 / 紧凑 24、圆角 6、12px、400/700）；次按钮与输入框描边改 `--db-control-line`；焦点环在溢出容器内改内描边；「测试连接」改为 `--db-tint` 自检槽位；输入框 / 按钮禁用态改 `--db-disabled-bg/text/line` 纯色令牌并移除 `opacity`。
- **批次 2 · 表格对齐**：行高 28 / 表头 30，Kafka 表格、查询页、模板/知识页、对象列表头统一；徽章 18/12；选中 / 激活计数改 `--db-tint` + `--db-accent-hover`；结果栏页签按 v1.3 改为 `--db-rtab-height:31px`（+1px 底线 = 结果栏 32px）。
- **批次 3a · 页签**：工作区页签 28px，激活白底 + 1px `--db-line` + 2px accent 底线 + 700 字重；未保存 6px 蓝点 + `title="未保存"` + `aria-description`；关闭按钮视觉 20×20、`::before inset:-2px` 命中 24×24 且常显；`WorkspaceTabs` 补 `role=presentation` 包装与 Delete 关闭，保留方向键 / Home / End / Ctrl+Tab；内容详情页签与 Nacos 页签 28px。
- **批次 3b · 弹窗**：`DialogFrame` 增加可选 `icon` / `iconTone`（`warn` / `danger`）；`useWorkbenchConfirm` 使用 32×32 告警图标槽，默认焦点仍落取消；普通弹窗标题 44 / 底栏 42 / 内容内距 14 16 16 / 圆角 10；连接弹窗（`.db-connection-dialog`）保留 680 宽、44/46、12 列与 §0 全部硬规范。修复弹层关闭后打开者已卸载时焦点落回 `body` 导致父弹窗 Esc 失权的问题。
- **批次 3c · 标题、卡片与语义**：页面 16/700/22、区块 14/700/20、卡片 13/700/18；指标数字 20/700/24；全局半像素字号清理（12.5→12、13.5→13）；卡片 / 面板圆角 12→8（仅连接弹窗保留 12）；静态卡片与面板去阴影；Kafka 告警条改用 warn 令牌；`--db-info` 仅保留环境 / 中性信息用途。
- **批次 3d · 小配件与兜底**：键帽 20/12（`.db-kbd`、查找入口、主按钮 kbd），状态点 6px，未保存点 6px；补充 `forced-colors` 对激活页签、主 / 危险按钮及控件的 Highlight / CanvasText 兜底；`prefers-reduced-motion` 沿用全局停动画并保留文字；`hover:none` 下页签关闭按钮常显。
- **文档**：更新 `docs/frontend-ui-components.md` 共享视觉基准与接入约定。

## 实际验证

| 命令 | 结果 |
| --- | --- |
| `npm run style:build && npm run style:build:check` | EXIT 0，`style-css.ts` 与手写源一致 |
| `npm run typecheck` | EXIT 0 |
| `npm run test:style-gate` | EXIT 0，32 路由 / 720·560·400 宽 / 宽视口 sql·redis，**0 项违规** |
| `npm run test:style-gate:exemptions` | EXIT 0，2 项豁免（连接树第二行类型 8px、环境 8px）全部通过；修正反证脚本同路由连续测量不重载导致的 Kafka 夹具假失败 |
| `npm run test:connection-form` | PASS（10 个数据源、430 窄栏、编辑复用密码、测试连接槽位） |
| `npm run test:public-ui` | PASS（含禁用三态同色且 `opacity=1`、嵌套弹窗 Esc / 焦点归还、弹窗 14px 标题与唯一滚动区） |
| `npm run test:theme-ui` | PASS（三数据源 420/768/1200 浅深色、自定义配色、Redis / Nacos 弹窗与编辑器） |
| 工作区页签 smoke | 实测 28px、圆角 6、1px 边框、2px accent 底线、关闭 20×20 可见、未保存点 6×6 蓝、`aria-description=未保存`、Delete 关闭与方向键激活生效 |

## 未完成 / 已知偏差

- **结果栏页签 31px**：表格重设计 v1.3 落地为结果栏 32px（页签 31 + 1px 底线）；`--db-rtab-height` 与闸门断言已同步为 31，旧 35px 口径作废。
- **旧验收脚本存量失效**：`scripts/unified-workspace-ui-acceptance.mjs`、`scripts/tab-results-ui-acceptance.mjs` 仍 import 已删除导出（`useRedisBindings` / `SourceWorkspace` / `retained-workspace`），`scripts/sql-workspace-ui-acceptance.mjs` 仍按旧页签展示名（`原查询`、`SQL-*`）定位，当前产品已改为「连接 · 库」展示名，未在本次样式改造中复活这些旧套件；页签键盘与视觉已用真实 `WorkspaceTabs` smoke 验证。
- **连接树 v2 parity**：2026-12-20 复跑 `connection-tree-v2-parity.mjs` EXIT 0（canonical / dark / narrow / responsive / interaction / theme / hint 全 PASS）；连接块 M6 26px 两行、第二行 8/9 与「唯一」10/14 既有设计保持不变，`connection-tree-acceptance.mjs` 亦 PASS。
- **未做项**：资源卡（产品无宿主页面，计划默认不实现）；指标 `+12%` 趋势 chip（产品无该组件，仅展板示例）；`--db-kafka-tabs` 分段控件与结果栏页签未并入页签改造；禁用态盘点中 `db-kfk-qc-item.locked` 等少量非 `:disabled` 锁定态仍用透明度表达，待后续按需收口。

## 2026-12-20 截图复核

截图（1449×441，150% 缩放）暴露两处左侧树问题，已定点修正：

1. **活动连接与当前库同时出现两层满饱和蓝框**：实际运行态下活动连接行与选中库行同时带 `is-selected`，树 v2 的 1px 100% accent 内描边使两层框叠加。现通过 `.db-tree-conn-row:has(.db-tree-kids .is-selected)` 判断子级已有选中项：连接行去掉内描边、名称回到默认 500 字重，只保留 `row-sel` 底色与强调图标；子级选中项仍保留单一 accent 描边。
2. **窄侧栏标题被挤成「我…」**：`sidebarContent ≤ 220px` 时 6 个 24px 工具按钮占满标题行。WorkbenchShell 给侧栏加 `is-sidebar-narrow`，该宽度下隐藏标题文字（保留 `aria-label="我的连接"`）、工具按钮右对齐。

3. **其余小字清点**：全表扫描后只剩连接树 3 条既有豁免（`conn-type 8`、`env 8`、`uchip 10`）；新出现的 `.db-review-badge`（11.5px）与 `.db-review-blocked`（11px/600）已抬到 12px / 700。
4. **查询卡头「表结构」空占位被整块高亮成主色**：旧规则 `.db-scope-capsule > .db-table-picker` 无条件给 accent 14% 淡蓝底 + 主色 700 字，未选表时也像被激活的主操作，与「运行」抢主色。现改为仅 `.has-clear`（已选表）才强调；空占位回归中性底与常规文字色。
5. **无历史时返回按钮被禁用态通用规则刷成灰底方块**：`.db-tab-back:disabled` 的透明底被更高优先级的 `.db-workbench button:disabled` 覆盖，导致没有可返回历史时标题左侧出现一个比可用图标更重的填充块。现补 `.db-workbench .db-tab-back:disabled` 覆盖，恢复透明底与禁用文字色。
6. **钉住页签「对象 / AI」缺少设计稿图标**：按组件稿补 `Table2` / `Sparkles` 14px 图标与 4px 间距，激活时图标随主色；文字仍为 12px，保持 28px 页签高度。
7. **标题「MySQL」贴住返回键**：标题槽的 `margin-left:-4px` 原为无返回键时对齐卡片左缘，存在返回键时使标题输入框反向压进返回键 4px，文字与按钮几乎连在一起且侵占返回键点击区。现给卡头 `.db-tab-back` 加 `margin-right:8px`，标题槽 -4px 抵消后净距 4px；窄档隐藏标题时返回键与「运行」仍有 8px 间隔，无返回键场景保持原左对齐。
8. **查询卡片上下圆角不一致**：卡头已是 8px 上圆角，编辑器仍残留旧值 `0 0 12px 12px`，上下拼不出一张 8px 卡片；统一为 `0 0 8px 8px`。
9. **页签条左侧「＋」只有图标，指向不明**：单动作入口改为「＋ 查询」可见文案（`shortLabel: '查询'`），按钮宽自适应、12px 弱化文字色、悬停出 `--db-hover`；`aria-label` / `title` 仍保留「新建任务 / 新建查询」，Nacos 占位隐藏逻辑不变。
10. **切换页签时宽度跳动**：激活态 400→700 字重会改变拉丁文字自然宽度，页签按内容自适应时整排随之位移。现给页签文本统一加 `.db-task-fit`：用隐藏的 700 字重 `::after` 副本预留激活态宽度，序号固定 400，所有页签（查询、钉住、普通文本）切换时宽度与位置保持稳定；`labelText` 同步提供 `aria-label`，避免读屏重复朗读测量副本。

复查结果：`style:build` / `style:build:check`、`typecheck`、`test:style-gate`（0 违规）、`test:style-gate:exemptions`（2 通过 / 0 失败）、`public-components-ui-acceptance`、`connection-tree-acceptance`、`connection-tree-v2-parity` 全部通过。连接块 M6 26px 两行与 8/9px 第二行、10/14px「唯一」徽章为既有验收锁定值，本次未改动（曾试抬到 12px 会破坏 `connection-tree-acceptance` 断言，已回退）。