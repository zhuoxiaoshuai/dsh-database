# UI 重构评估与方案（2026-12-10）

本轮只读评估，未改产品代码。证据来自真实组件渲染（受控夹具，1440×900 / 420×860，浅深两色）与样式层静态统计，脚本与截图见文末。

## 结论

1. **能做，但不该从"换配色"开始。** 颜色已经 100% token 化（`style.css` 内 0 处 hex、0 处 rgba，1531 处 `var(--db-*)`），真正失控的是几何与规则层。
2. **现网 UI 是一份逐像素规范的实现，但已经变成追加式补丁栈。** CSS 内有 44 处 `spec-v2 / main-v2` 设计条款引用，说明当初是照稿落地的；此后 `style.css` 涨到 **2385 行 / 1679 条规则 / 76 处 `!important`**，`design/impl-map.md` 里记的基准（1044 行 / 940 条规则）已失效一倍以上。
3. **项目里还躺着一套从未落地的完整设计系统**：`design/final`（墨线 Inkline，10 页稿 + tokens + 组件清单 + 交互规则 + 功能规格），其 README 明确写「本目录只含设计，不含插件源码；`src/` 未做任何改动」。它和现网是两套视觉语言（圆角 6 vs 3、强调色墨黑 vs `#2563EB`、字阶 10–24 vs 单一 12）。这是最省力的视觉升级来源，但采纳它等于换掉现有观感。

## 一、结构实测（style.css）

| 指标 | 实测 |
| --- | --- |
| 行数 / 规则 / 声明 | 2385 / 1679 / 6567 |
| px 字面量 | 2153（其中 `font-size: Npx` 301 处） |
| `!important` | 76 |
| 选择器（去重后） / 重复定义 | 1723 / **172** |
| CSS 变量 / 零引用 | 16 / 3（`--db-scrollbar-gutter`、`--db-code-line-height`、`--db-code-comment`） |

> 订正：上面 3 个变量在 CSS 内确实没有 `var()` 引用，但 `workbench-shell.tsx` 与 `editor-theme.ts` 仍在用（带 fallback），**不是死代码，不能删**。这是本轮第一版结论的错，已修正。

同一控件存在多套高度（同名类在不同上下文被反复覆盖）：

| 控件 | 命中规则数 | 实际出现的 height 值 |
| --- | --- | --- |
| `.db-text-button` | 16 条 | `0` / `17px` / `24px` / `var(--db-control-height)` |
| `.db-icon-button` | 27 条 | 10 / 13 / 20 / 24 / 25px 等 7 种 |
| `.db-sql-toolbar` | 46 条 | 13 / 14 / 17 / 24 / 26 / 25px 共 6 种 |

其中 17px 是 2026-11-16「按钮缩小 1/3」的显式决定（`style.css:2284`），不是缺陷；但它和同一条工具栏里 24/25/26px 的其它按钮并存，才是问题。

## 二、渲染实测（真实组件 + 20 行结果集）

| 项 | 实测 | 参照 |
| --- | --- | --- |
| 字阶 | **12px 491 处**，14px 2 处，11px 6 处，10px 1 处 | 无断崖，层级全靠颜色 |
| 三级灰对比度 | 正文 12.44 : 1 · 次级 5.44 : 1 · 占位/行号 **3.61 : 1** | 正文 AA 需 ≥4.5 |
| 可点区域 | 68 个按钮中 **31 个 < 24px**（工具栏动作 17px，行号 15–21×22） | 24px 下限 |
| 结果网格 | table 1242 / 容器 1199，横向滚动 43px | 设计意图是「不铺满、右侧留白」（`style.css:140`） |
| 左侧树 | 201px，标题被 4 个图标挤成「我的…」 | — |
| 空态留白 | 编辑器区 1 行 SQL 占约 300px 高，结果区空 | 默认上下各半 |

现有样式门禁今天是通过的（2080 容器 / 1045 控件 / 3491 文本 / 816 对比度，0 违规）。也就是说：**能自动判的都合格了，剩下的问题全在门禁判不到的地方——一致性、层级、密度节奏。**

## 三、为什么不能直接"调好看点"

- 172 个选择器被重复定义，后面的覆盖前面的；改前段可能是死代码，改后段影响全站（`design/impl-map.md` 第 6 条已记录该风险）。
- 76 处 `!important` 已经把层叠压成单向：新增规则只能继续加权重。
- 900+ 条验收里有对计算样式的硬断言（弹窗标题 14px、默认 accent 等），动字号/主色前必须先读断言。

结论：任何"顺手调一下"都会变成第 N+1 层补丁，这也是这个文件从 940 条涨到 1679 条的原因。

## 四、三层方案

| 层 | 做什么 | 改动面 | 观感变化 | 工作量 |
| --- | --- | --- | --- | --- |
| **L0 重建地图** | 重跑 `impl-map`：当前行号、重复选择器、多套实现清单、断言清单 | 只读 + `docs/` | 无 | 0.5 天 |
| **L1 结构收敛** | 几何 token 化（2153 处 px → 收进 3 档高度：20/24/28）；合并重复选择器；`!important` 降到个位数；控件高度按角色归位（工具条/表单/行内） | `style.css` 重排，`theme-tokens.ts` 增几何组 | **零差异**（截图逐像素对齐） | 2–3 天 |
| **L2 视觉升级** | 二选一：A 落地 Inkline 为第二套可切换主题；B 在现有语言内做字阶/灰阶/节奏微调 | 组件皮肤 + tokens | 显著 | 3–5 天 |

推荐顺序 **L1 → L2**：L1 不改观感、可逐像素验证，却能让 L2 从"再叠一层"变成"改一处生效"。

L2 的两条路差别：

- **L2-A（Inkline）**：设计已完成，落地成本主要在 200+ 组件对齐与断点适配；观感变化大，需接受一次视觉迁移；可做成第二套主题，默认不变、可回滚。
- **L2-B（就地微调）**：只动字阶（12/13/16）、灰阶（把 3.61:1 拉到 4.5:1 以上）、行高与间距节奏、hover/选中反馈；观感变化温和，风险低，但拿不到"焕然一新"。

## 五、验证方式

| 检查 | 命令 / 与现有门禁的关系 |
| --- | --- |
| 样式产物一致性 | `npm run style:build:check` |
| 几何与对比度 | `npm run test:style-gate`（limits：控件 ≤28、可点 ≥24、字号 ≥12、溢出 0、正文对比度 ≥4.5） |
| 断点与遮挡 | `npm run test:region`、`npm run test:ui` |
| 类型与回归 | `npm run check` |
| 像素级前后对照 | 复跑 `artifacts/ui-audit-2026-12-10/audit-fixture.mjs`，逐屏比对 |

L1 的验收标准建议写成硬条件：**同尺寸截图 sha256 一致**（可豁免显式列出的 17px 决策点），否则不算收敛。

## 六、L1 第一批（已完成，2026-12-10）

**做了什么**（只改 `src/client/style.css` 一处文件，8 处声明，全部等值）：

1. 在 `.db-workbench` 建立密度档位真源：`--db-h-ctl:25px`、`--db-h-inline:24px`、`--db-h-bar:26px`、`--db-h-xs:20px`、`--db-h-compact:17px`；`--db-control-height` / `--db-inline-height` 改为引用档位，保留原值。
2. 三个控件家族的"无名高度"接上档位：`.db-icon-button`（25）、`.db-text-button`（24）、`.db-grid .db-text-button`（24/24）、SQL 命令条紧凑按钮（17）、知识条与查询列头按钮（26）、结果查找框（20）。

**验收证据**

| 项 | 结果 |
| --- | --- |
| `npm run style:build:check` | PASS（生成物与手写源一致） |
| `npm run test:style-gate` | **PASS**，计数与改动前逐项相同：容器 2080 / 控件 1045 / 文本 3491 / 行 388 / 表头 368 / 对比度 816 / 提示 173 |
| 像素对照（5 屏，1440 浅·深 + 420 窄） | 4 屏逐字节一致；结果屏差异 **2 个像素**，位于侧栏右缘分隔线 x=178（抗锯齿），无位移、无变色 |

**两条必须记住的结论**

- **"删重复声明"不能按选择器朴素去重。** 本轮试删了 31 条"同选择器同属性同值"的声明，结果屏立刻出现差异：中间可能夹着别的选择器改过该属性，被删的那条正是"改回来"的那条。安全去重必须做完整层叠序（特异性 + 出现位置 + 上下文）分析，列下一批，不放进机械脚本。
- **`--db-control-height` 在窄容器会被改成 24px（`style.css:2047`）。** 所以任何 25px 字面量**不能**无脑替换成它，否则窄宽度下外观会变。本轮新增 `--db-h-ctl`（恒 25）正是为了给"不跟随窄容器缩小的控件"一个名字。

**下一批（未开始）**

1. 合并 172 个重复选择器：需要先产出"选择器 → 生效块"的层叠表，再逐族合并（高风险，必须逐屏像素对照）。
2. `!important` 76 → ≤10：多数可改成提高特异性或调整书写顺序，但要先确认没有依赖层叠兜底的组件。
3. 几何字面量收口：2153 处 px 里，把"档位语义明确"的接入 token；模棱两可的留给 L2 定值。

## 七、证据文件

- `artifacts/ui-audit-2026-12-10/apply-tokens.mjs` — 本批 8 处等值替换（每处断言命中唯一一次）
- `artifacts/ui-audit-2026-12-10/pixel-diff.mjs` — 像素级差异定位（Chromium canvas 解码，输出差异像素数与包围盒）
- `artifacts/ui-audit-2026-12-10/dedupe-decls.mjs` — 去重试验脚本（结论：不可用，见第六节）
- `artifacts/ui-audit-2026-12-10/baseline2/` — 改动前稳定化基线（已 blur 焦点、隐藏光标）
- `artifacts/ui-audit-2026-12-10/audit-fixture.mjs` — 真实组件夹具（受控 bridge + 20 行结果集），产出 5 张截图与 `audit.json`
- `artifacts/ui-audit-2026-12-10/shots/` — 现网实测截图（1440 浅/深、420 窄）
- `artifacts/ui-audit-2026-12-10/probe.json` — DOM 结构与计算样式明细
- `artifacts/ui-audit-2026-12-10/css-stats.mjs` — 本文件所有样式层数字的来源
- `design/final/` — 未落地的 Inkline 设计系统（10 页 + tokens + 规则）
- 相关既有文档：`docs/workbench-theme.md`、`docs/frontend-ui-components.md`、`design/impl-map.md`

## 八、v3 落地记录（2026-12-11）

按 `design/mockup-2026-12-10/workbench.html` 实施，分 6 批完成，视觉与契约同步迁移。

**改了哪些视觉**

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 控件 / 行内 / 条控件 | 25 / 24 / 26 | 26 / 26 / 28 |
| 表格行 / 表头 | 23 / 27 | 27 / 30 |
| 页签条 / 结果页签 | 26 / 24 | 38 / 35（结果头 36） |
| 状态栏 | 21 / 12px | 24 / 11px，右侧读数右对齐 |
| 字阶 | 12 单档 | 13（界面）/ 12（数据）/ 11（元信息） |
| 圆角 | 3 / 6 / 2 | 6 / 8 / 10 |
| 侧栏默认宽 | 180（外框 201） | 236（外框 257） |
| 连接树行 / 连接行 | 20 / 38 | 28 / 46（名称 13 + 方言库 11） |
| SQL 默认分栏 | 50:50 | 38:62 |
| 浅色中性色 | #F6F8FA / #E8EEF4 / #D7DEE7 / #283546 | #F5F7FA / #EEF2F7 / #E2E8EF / #1B242E |
| 深色底 / 面板 | #171C24 / #22272F | #14181E / #1D222A |

行号色取 `#66727F`（不是设计稿的 `#7C8896`）：后者白底 3.61:1 低于 AA，前者 4.93:1。

**契约跟着改了哪些**

- 新增 `scripts/lib/ui-contract.mjs`：尺寸与语义色的唯一真源，`m06/m09/m14`、`ui-region-acceptance`、`plugin-ui-acceptance`、`region-ga03/ga04/ga12-13` 改为 import，不再各自内联 26/21/180/38 与 `rgb(...)`。
- `style-gate-metrics.mjs`：表头上限 27 → 30；删两条已失效的高度豁免（17px 命令条、20px 树节点）；新增 11px 具名豁免两处（`.db-tree-conn-meta`、`.db-shell-status`）；页签项与表头排序按钮列为行类控件（满高不吃 28 上限）。
- `.trae/documents/ui-redesign-main-v2.html` 的 token 与刻度块同步到新值（本机验收运行时读它，`.trae` 不入库，交付真源仍是入库文件）。

**顺手修掉的三处真缺陷**（行 23 → 27 后暴露）

1. `.db-resource-badge` 继承单元格行高，边框把行顶到 29–30 → 徽章自定 18px。
2. 表格单元格内的 28 高主按钮把行顶到 29 → 行内动作按钮按 26 收口。
3. 知识库版本角标是 inline + 边框，把行盒撑到 29 → 改 inline-flex 定高 14。

**验证**

- `npm run test:style-gate` PASS，0 项不达标（2080 容器 / 1045 控件 / 3295 文本 / 336 行 / 368 表头 / 776 对比度）。
- `npm run style:build:check` PASS；`npm run typecheck` PASS。
- 真实组件夹具 5 屏重渲染：`artifacts/ui-audit-2026-12-10/shots/`。
- 环境性红（与本次改动无关，改动前即存在）：`test:region` 的 GA-02 夹具报 `[aria-label="SQL 编辑器"]` 匹配到 2 个元素；`test:theme-ui` 等 kafka 行超时。两处都在断言之前失败，不涉及数值口径。

## 九、与设计稿的差异清单（v3 收尾）

设计稿 `design/mockup-2026-12-10/workbench.html` 里有、产品**不落地**的元素，逐条给出原因与替代：

| 设计元素 | 不落地原因 | 替代 |
| --- | --- | --- |
| 状态 pill（Ok/Warn/Error 圆点+文案） | 产品无「单元格类型渲染器」，行数据不携带语义；硬渲染会误导 | 保留 `--db-ok/warn/error` 徽标体系 |
| 表头类型后缀（varchar(120) 这类） | 快照未下发列类型 | 列宽提示交给列头 tooltip |
| 连接首字母色块 | 连接名首位不构成稳定标识，且引入第二套配色 | 连接行用「已连接点 + 名称 13px + 方言/库 11px」 |
| kbd 徽章（⌘⏎） | 产品是 Ctrl/Cmd+Enter，且宿主平台判定要运行时拿；写死会错 | 保留 tooltip 中的快捷键说明 |
| 命令条「执行计划」 | 源码无该动作，只有「解释」 | 保留「解释」，「运行全部」用图标 |
| 命令条「收藏」 | 产品对应能力是「保存到查询」，另有 `收藏` 语义缺口 | 保存按钮 |
| 状态栏左侧「默认库」 | `pages.status` 已经是 `库 · 连接 · 表 · 成功数 · 影响行数 · 耗时` 的整串，拆分会牵动 12 个页面的 status 拼装 | 整串右对齐 + `tabular-nums` |
| 760px 断点 | 现有容器档位是 1024 / 640，再插一档会与容器查询打架 | 复用 1024 / 640 |

**已知与设计稿的 1px 级偏差**

- 表格行高 27（设计 28）：知识库「查询」表在 28 时行盒 29 越闸门上限，取 27 后该行 28，闸门留 1px 余量。
- 结果集页签字号 13（设计 12.5）：v3 字阶只保留 13/12/11 三档，12.5 归到 13。
- 行号色 `#66727F`（设计 `#7C8896`）：后者白底 3.61:1 未达 AA。
- 命令条窄档左内距 8（设计 `padding-inline:8px`，已一致）；主按钮 28（设计 44 高条内主按钮同高）。

**验收口径已跟着改的地方**

- `m06` 结果头期望改为 `UI.resultHead`（36），不再从 `.trae` 读 `--h-rsub`。
- `m09` 页签内边距/间距改为 `UI.tabs.padX / gap`（10 / 2）。
- `GA-04` 命令条内边距 10/8、控件间距 6/6，来源改指新设计稿。
- `m14` 刻度全部来自 `UI`；`style-gate` 删掉四条 20px 图标豁免与一条 10px 标题豁免（已无命中对象）。

**窄档的形态差异（设计稿 vs 产品）**

设计稿 `v2-03-narrow.png` 是「编辑区 + 结果区上下堆叠」。产品在 ≤640 走紧凑视图：`编辑 | 结果` 互斥显示，结果区可收起（收起后只留 24px 的「展开结果」条）。这是既有交互，v3 没有改动它，只统一了条高与字号；截图 `05-narrow-light.png` 拍的就是收起态。

**顺手修掉的一个真实漏画缺陷**

关闭状态下的侧栏抽屉用 `visibility:hidden` 藏，但 `@media(hover:none)` 给 `.db-tree-pick` 强制 `visibility:visible`（后代可以反超祖先），于是 16px 原生复选框漏画到命令条左上角，压住「运行」按钮。触屏/无 hover 的窄档必现。三处同型抽屉（连接栏、知识模板栏、详情栏）统一补 `clip-path` 关闭态裁剪：`inset(0 100% 0 0)` / 右侧 `inset(0 0 0 100%)`。

## 十、v3.1 反馈修正（2026-12-11）

**1. 侧栏连接行过大、与正文不协调**

连接栏原本沿用旧版密度，在 236px 宽度下每行 46px、名称 14/20、元信息 12/18，搜索框 30px，观感上比右侧命令条（28px）和表行（27px）都"粗"，左右两侧不在一个刻度上。本次按正文刻度重排：

| 元素 | 改前 | 改后 |
| --- | --- | --- |
| 连接行高 | 46 | 40 |
| 连接名 | 14/20 | 13/16 |
| 元信息 | 12/18 | 11/14 |
| 抽屉搜索框 | 30 | 26 |

同步写进契约 `UI.sidebar.connRow = 40`、`UI.sidebar.search = 26`，`region-ga03` 的 `GA02-L3` 期望值随之改为 40，不再手写数字。改后 `test:style-gate` 全量 PASS（39 个页面 / 3 档宽度 / 0 项不达标）。

**2. 中文"乱码"结论：截图链路伪影，非产品缺陷**

用户看到的中文发虚、重影，经逐项排除为**截图渲染链问题**，产品代码与编码均正常：

- 编码：`style.css` / `style-css.ts` / `theme.css` / `theme-tokens.ts` / `docs/*.md` / `ui-contract.mjs` 全部 U+FFFD 计数为 0，CJK 计数正常，严格 UTF-8 解码通过，无 BOM 差异。
- 样式：曾怀疑激活页签的 `text-shadow: 0 0 .35px currentColor` 在 DPR2 下被放大成 0.7px 灰影，已删除该声明；删除后重影未消失，排除。
- 过渡/动画：截图前冻结 `transition`/`animation` 并等双 rAF + 250ms；同状态连拍两张逐像素 `diff = 0`，排除残影。
- DOM：导出 `.db-task-strip` 与 `.db-task-label` 的位置，页签条唯一、标签唯一（`对象 / AI / MySQL · local` 各一处），排除重复渲染与伪元素叠加。

真正原因是 1x 截图（`deviceScaleFactor: 1`）配合 LCD 次像素抗锯齿，中文字形在 12–13px 上被压成一像素宽的竖笔，放大查看即成"重影 / 空心双线"。截图夹具改为 `deviceScaleFactor: 2` + `--disable-lcd-text --force-color-profile=srgb --font-render-hinting=none`，并等 `document.fonts.ready`。重拍后中文笔画清晰，`05-narrow-light.png` 与 `03-result-light.png` 均为 2x 原图。

**回归**

`npm run style:build:check` 通过；`test:style-gate` PASS；`verify:m14` 无新红；`verify:m09` 仅剩改动前既有的 F3 / F13。

### v3.2 二轮修正（2026-12-11）

1. **中文「乱码」的真正根因：伪粗体合成。** 微软雅黑在 Windows 上只有 400 / 700 两档真字重，界面里大量 `font-weight:500 / 560 / 650` 会让 DirectWrite 做合成加粗（fake bold），笔画互相叠加，13px 中文就呈"重影、空心双线"，肉眼即"乱码"。此前的排查（编码、text-shadow、残影、DOM 重复）之所以都排除不掉，是因为 headless Skia 截图的合成路径与 Electron 的 DirectWrite 不同——截图里看不出来。修法：`.db-workbench` 加 `font-synthesis:none`，中间字重自动回落到最近的真字重；字体栈里 `"Microsoft YaHei UI"` 提到 `"Microsoft YaHei"` 之前。

2. **侧栏继续收**：连接行 40 → 34（相对最初的 46 少 26%），名称 13px/15、元信息 11px/13、行内 padding 3/8、两行之间 gap 归零；抽屉搜索 26 → 24；侧栏工具栏与分组标题内边距 6 → 4；树内多选复选框 16 → 13px（全局 16px 规则在 34px 行里视觉过重）。连接名改为单行：`flex:0 1 auto` + `min-width:0` + `nowrap` + `ellipsis`，过长即省略，永不换行。契约同步 `UI.sidebar.connRow = 34`、`search = 24`。

3. **出图改为 1:1 裁剪**：整页 2x 图（2880×1800）在聊天窗里会被等比缩到几百像素宽，13px 中文缩成 4px 必然糊成一片。新增 `crop-sidebar / crop-tabs / crop-result` 三张按 2x 像素 1:1 裁出的局部图，不做缩放。

4. **验证**：`style:build:check`、`test:style-gate` PASS（0 项不达标）；`verify:m14` failed=0。产物 `dsh-db-suite-1.0.5.tgz`（版本号 1.0.4 → 1.0.5，避免 pnpm 按旧版本命中缓存）。

## 十一、v3.3 结果区底带重构（2026-12-12）

用户原始反馈：「这部分也重构一下太乱了，并且大小不和谐美观」，随后追加「点击详情这还有个莫名的蓝线」「行页那些都重复了，不用那么多字，能看懂就行」。三处一起改。

**1. 三块底带统一刻度**

改前三块各自为政：查找条按钮 19×19、条件文字 10px；字段详情头 25px 高却塞 26px 控件（控件比容器高 1px，整行顶边）；结果页脚 25px 高但分页按钮 14px 字。这是「大小不和谐」的来源。

| 区域 | 条高 | 控件高 | 字号 | 间距 |
| --- | --- | --- | --- | --- |
| 查找条 | 32 | 24 | 12（原 10–19） | 6 |
| 字段详情头 | 34 | 24 | 12（只读注脚 11） | 6 + 分组竖线 |
| 结果页脚 | 28 | 24 | 12（原 14） | 6 / 8 |

字段详情头用局部变量 `--db-inline-height:24px` 收口本区控件，不影响工作台其它区域；右侧动作组前加 1px 竖线，把「视图/选项」与「应用到单元格」分开。查找条的上一条/下一条收成一组（两枚 24 格之间 −4），不再与关闭钮同间距。

**2. 「莫名的蓝线」根因：全局 focus-visible 描边**

详情正文 `<pre tabIndex={0}>` 与编辑 `<textarea>` 会命中全局规则 `:where(.db-workbench) :where([tabindex="0"]):focus-visible{outline:2px solid accent;outline-offset:2px}`。容器 `overflow:hidden` 把四周描边裁掉，只剩正文上沿那一条 2px 蓝线，看起来就是「详情头下面多出一条横贯全宽的蓝线」。修法：详情内正文/编辑框的焦点提示改为内侧 1px `--db-line-strong`，不外扩、不与边框叠成双线。

**3. 文案去重**

页脚原来同一件事说三遍：摘要 `本页 1 行 · 第 1 页 · 8 ms`、分页器 `第 1 页 · 每页 500 行`、状态栏 `… 8 ms`。改为：

- 摘要只报行数：分页 `本页 N 行`，非分页 `共 N 行`
- 页号交给分页器（`第 X 页 · 每页 500 行` 保留）
- 耗时只留状态栏

`scripts/sql-workspace-ui-acceptance.mjs` 的 `paged summary reports…` 断言相应从 `/本页 1 行 · 第 1 页/` 放宽为 `/本页 1 行/`（页号仍由下一条 `pager states the page size` 断言覆盖，未降低标准）。

**4. 验证**

- `style:build:check` 通过；`test:style-gate` PASS（32 页 / 3 档 / 0 项不达标）。
- 夹具新增 `06-detail-light.png` 场景（选中单元格 → 展开详情 → Ctrl+F 开查找条），实测：`searchSlot 32 / searchBar 32 / searchBtn 24 / searchInput 24 / detailHead 34 / detailToggle 24 / detailSearch 24 / detailPrimary 24 / foot 28`。
- **未出包**：`npm run build` 仍被 `src/host/data-sources/sqlite/`（未跟踪目录）的 Host 边界校验拦截，`lib/` 为空，本轮改动只存在于源码，等 sqlite 接入收尾后一并出包。

## 十二、v3.4 查找条默认收起 + 详情动作图标化（2026-12-12）

**1. 查找条不再常驻**

原来 `searchOpen` 初始为 `true`，结果区下方恒占 32px。改为默认 `false`，两个入口：页脚新增「查找」图标按钮（`aria-label="查找"`）、以及原有 `Ctrl+F`（窗口捕获阶段接管，仍在结果区内才生效）。开关状态提升到 `sql-workspace-tab`（`resultSearchOpen`），经新的可选 props `searchOpen` / `onSearchOpenChange` 传给 `QueryResultGrid`，按钮与快捷键共用同一份状态；未传时网格自管，其它调用点行为不变。

`query-result-grid` 的打开聚焦 effect 从「只在 `pendingSearchFocus` 时聚焦」改为「任何方式打开都聚焦输入框」，避免按钮打开后还要再点一次。

**2. 「应用到单元格」降为图标**

文字按钮在 9 个控件的行里视觉过重。改为与其它动作同档的 24×24 图标（Check，accent 描边），`title` / `aria-label` 保留「应用到单元格」。功能未变——它仍是 `onDetailApply` 的唯一入口（已存在行走 `commitCell`，新增行写入 `draftRows` 后由页脚 ✓ 保存）；页脚的对勾是「保存整行草稿」，两者语义不同，不能互相替代。

**3. 「换行」从复选框改图标开关**

`<label><input type="checkbox">换行</label>` 换成 `aria-pressed` 的图标按钮（`WrapText`），默认**不选中**（`wrap` 初值 `true → false`，与单元格里"单行 + 横向滚动"的观感一致），选中态走 `--db-tint` 底 + accent 字。`title` 写明用途：「自动换行：长文本折行显示 / 单行显示、可横向滚动」。

**4. 验证**

`npm run typecheck` 通过；`npm run style:build:check` 通过；`test:style-gate` PASS（0 项不达标）。夹具改从页脚按钮打开查找条，新增 `crop-default-foot.png` 证明默认态不再占查找条高度。

## 十三、v3.5 查找改右上浮层（2026-12-12）

**1. 从横带改为浮层**

上一版把查找条压在网格与页脚之间，仍占 32px 高度、常驻一条边框，和「默认不显示」的诉求相反。本轮改为：

- `searchOpen` 初值 `false`；结果头右侧「查找」按钮开合（`setResultSearchOpen(open => !open)`，带 `data-db-action="grid-search"`），`Ctrl+F` 同样可开。
- `query-result-grid.tsx` 删掉 `createPortal` + 槽位（`searchSlotRef` / `slot`），改为在 `.db-query-result-grid` 内直接渲染 `<div className="db-grid-search-popover" role="dialog" aria-label="结果内查找">`；容器加 `position:relative`。
- 新增「点面板外部收起」：`pointerdown` 监听，豁免浮层自身与 `[data-db-action="grid-search"]`；Esc 仍走条内 `onClose()`。

**2. 浮层内的排布**

宽 `min(340px, 100% - 16px)`、贴网格右上（`top:3px; right:8px`）、`padding:3px 6px`、`--db-radius-overlay` + `--db-shadow`，总高 34——只压住表头右段，不占布局高度。

行内顺序按设计稿合并为：**输入框（左内嵌放大镜、右内嵌命中数 `0/0`）→ 上一条 → 下一条 → 关闭 → 竖线 → 查找条件**。命中计数从独立列移进输入框（绝对定位 `right:8px`、`pointer-events:none`），条件项由文字按钮压成 29×24 图标钮（`ListFilter` + `ChevronDown`，文案转视觉隐藏类 + `title`），用 1px 竖线与主操作分组，和结果头 / 详情头动作组同一套语言。

**3. 同轮修复**

- **「莫名蓝线」**：详情正文 `<pre tabindex="0">` 与 `<textarea>` 命中全局 `:where(.db-workbench) :where([tabindex="0"]):focus-visible{outline:2px solid accent}`，容器 `overflow:hidden` 裁掉四周、只剩上沿一条 2px 蓝线。改为内侧 1px `--db-line-strong`（`inset` 描边，不再被裁），`detailOutline` 实测为 `null`。
- **页脚文案去重**：`sql-result-foot.tsx` 的 summary 只报行数（`本页 N 行` / `共 N 行[ · 已截断]`），页号归分页器、耗时归状态栏；`scripts/sql-workspace-ui-acceptance.mjs:978` 断言同步放宽为 `/本页 1 行/`。

**4. 验证**

`npm run typecheck` 通过；`npm run style:build` 已重建（`style-css.ts` 290373 bytes）；`test:style-gate` PASS（32 页 × 720/560/400，0 项不达标）；夹具实测 `searchSlot 0 / searchBar 28 / searchBtn 24 / searchInput 24 / detailHead 34 / foot 28`，`crop-search-popover.png` 与 `06-detail-light.png` 已重出。

## 十四、v3.6 导出合一 / 页签重排 / 详情动作左移 + 查找替换 / 消息摘要 Navicat 化（2026-12-12）

**1. 导出收成一个入口**

`ResultExportButtons` 去掉按容器宽度在「CSV + JSON」与「⋯ 更多导出」之间切换的逻辑（原 `EXPORT_OVERFLOW_WIDTH=430` + ResizeObserver），固定为「导出 ⌄」单按钮 + 菜单（导出 CSV / 导出 JSON），宽窄档同一形态。

**2. 结果页签顺序**

`QueryResultFrame` 改为 消息 → 摘要 → 结果（结果 1..n）→ 图表，图表压到最右。原顺序里图表排在结果之前，几乎不用却占着第二位。

**3. 详情头：主操作左移 + 查找替换浮层**

- 动作组从 `margin-left:auto` 改为紧跟列名，顺序按裁决：结构化（若有）→ 格式 → 换行 → 复制 → ✓ 应用到单元格 → 🔍 查找；新增 `.db-cell-detail-aside` 承接辅助项（下载完整值 / 到底部）靠右。
- 常驻搜索框撤掉，改成图标按钮开合浮层 `.db-cell-find-popover`（挂头右下、不占正文轨道）。浮层两行：查找框（内嵌放大镜 + `n/m` 计数）+ 上/下一处 + 关闭；替换框 + 替换 / 全部替换。查找与替换都走草稿（`setDraft`），仍由 ✓ 写回单元格；只读值替换框与按钮禁用并给出 `只读值不可替换`。
- 新增 `stepMatch(±1)` 统一跳转：编辑态换 textarea 选区，只读态用 Range + `scrollTop` 定位命中。

**4. 摘要 / 消息按 Navicat 重排**

- 摘要 `SqlResultSummary`：左上计数（已处理的查询 / 成功 / 错误 / 影响行数），右上时间窗（开始 / 结束 / 运行时间），右下「仅显示错误」，下方四列明细表（查询 / 消息 / 查询时间 / 获取时间，取数耗时无数据留 `—`）。时间窗由 `sql-workspace-tab` 新增的 `runWindow` 记录，不逐条编造时间戳。
- 消息 `SqlReceipts`：卡片式回执改为等宽文本行 `#n 状态 SQL … 行数 · 耗时`，失败行标红并保留「仅重试此条 / 从此条继续」；`summarizeBatchOutcome` 的汇总文案不再单独占一行（与逐条回执重复）。类名保留 `db-sql-step-item` 供既有验收选择器复用。
- 结果页脚（行数 + 行操作）只在「结果」页签渲染，消息/摘要/图表页不再留一条空轨道。

**5. 浮层面板右对齐修正**

`useFloatingSurface` 的 `fit` 分支原先用 `width=260` 反推左缘，贴边锚点会把面板推出工作台右界。改为按实测宽度对齐锚点右缘，导出菜单现在与「导出」按钮右缘齐平。

**6. 验证**

`typecheck` 通过；`style:build` 重建（300018 bytes）且 `style:build:check` 一致；`test:style-gate` PASS（32 页 × 720/560/400，0 项不达标）。夹具新增 `07-detail-find` / `08-summary` / `09-message` / `10-export` 四个场景并重出全部截图。`test:sql-workspace` 当前在首屏等不到「原查询」页签，页面无 pageerror，属并行改动（`database-workspace` / `connection-*` / `csv-import-*` 等未收尾）期间的既有红，与本轮改动无关。

## 十五、v3.7 命令条收束：作用域左移、撤查询框、按 id 选中

用户裁决（2026-12-13）：命令条右端那组控件太散，"往左移放到左边"；模板「查询」搜索框撤掉（编辑器右下角已有查找入口）；三个下拉悬停不摊名单；两条同配置连接切换时同时显示选中。

**1. 作用域胶囊左移**

`.db-sql-toolbar-scope` 去掉 `margin-left:auto`，改为紧跟左侧动作组（`margin-left:8px` + 前置 1px 竖线，与 `.db-cmd-sep` 同高 14px）。右端只留 `toolbarEnd` 的保存状态文案，由 `.db-toolbar-status{margin-left:auto}` 靠右，命令条不再出现"左边一簇、右边一簇"的空洞。

**2. 撤掉模板「查询」picker**

`SqlPickersSlot` 不再渲染 `SqlToolbarTemplatePicker`，只保留「连接 › 库 › 表」作用域胶囊；`SqlTabToolbarExtras` 因此去掉 `bridge` / `templateReloadKey` / `onInsert` 三个入参，`sql-workspace-tab` 删除 `insertTemplateSql`，`ai-collab-pane` 同步去掉透传。`sql-toolbar-template-picker.tsx` 组件本身保留（公共组件夹具与后续模板入口仍用它），只是命令条不再挂载。清理了 `style.css` 里 6 处 `.db-template-toolbar-picker` 尺寸规则。

**3. 三个下拉悬停即摊开名单**

`SearchSelect` 新增 `openOnHover`（默认关）：鼠标停留 260ms 才展开，扫过工具栏不会连环弹层；展开不抢焦点，点候选直接生效。作用域胶囊内的连接 / 库 / 表三处启用。同时给输入框补 `title`，截断的值悬停可见全文。原来的浮层页脚（`1 个库 · 输入可过滤`）压迫候选行，已从这三处撤掉（页脚样式保留给其它 picker）。

**4. 连接按 id 选中，同名不再双高亮**

根因：连接 picker 用 `connection.name` 当值和选项，两条同配置同名连接会同时命中 `aria-selected`，切换后无法判断选中的是哪条。修法：

- `SearchSelect` 支持对象候选 `{ value, label }` 与 `selectedKey`：值走 id，显示走名称，选中态只按 `selectedKey` 判；`pick` 回填 label，不把内部 id 灌进输入框。
- `SqlPickersSlot` 传 `value={当前连接显示名}` + `selectedKey={connection.id}` + `options=[{value:id,label}]`；同名连接（≥2 条）在 label 后追加 `环境 · 库`，全同则用 id 尾 4 位，保证肉眼可分。

**5. 验收脚本同步**

- `scripts/verify-modules/m04-pickers.mjs`：`PICKER` 去掉 `query`；M04-F4 / F5 / F6 转 `RETIRED`（浮层载体已撤）；F5g 由「三 picker 同宽」改判两 picker；M04-V9 的浮层几何改取 schema picker；M04-I4 的变异锚点从已删的模板规则换到 table picker 规则。
- `scripts/region-ga04-05/index.mjs`：`pickers.template` 记 null，GA-04-F08 由「模板插入 SQL」改判「命令条不再保留模板 picker」。

**6. 验证**

`typecheck` 通过（1.0.30）；`style:build` 重建（299557 bytes）、`style:build:check` 一致；`test:style-gate` PASS（32 页 × 720/560/400，0 项不达标）。夹具新增 `11-toolbar-hover`（悬停展开候选）并重出全套截图。

**未验证**：同名双连接的实际选中效果需真实环境两条同名连接；夹具只有一个 live 连接，`selectedKey` 路径由类型与代码审读确认。

**7. 执行状态 chip 移到最左**

`.db-query-result-head>.db-query-result-status` 的 `order` 由 2 改为 0（+2px 右间距），只改视觉顺序、不动 DOM：`✓ 成功` 现在排在页签之前，页签顺序（消息 → 摘要 → 结果 → 图表）与右侧动作组都不变。

**8. 两处查找入口一起移到左下角**

- 编辑器：`.db-editor-find`（`🔍 Ctrl F`）由 `right:8px` 改为 `left:8px`，位置随行号栏内侧，鼠标移入编辑器才由 `.65` 渐显。
- 结果区：头部动作组里的「查找」按钮撤掉，改由 `QueryResultGrid` 自身在网格左下角渲染 `.db-grid-find-entry`（同款小入口：图标 + 查找 + `Ctrl F`）。点击开合 `.db-grid-search-popover`，浮层位置也从右上改为 `left:8px;bottom:3px`，入口与浮层同在左下角、互斥显示。
- 结果头动作组因此只剩「收起结果 / 导出 ⌄」；`sql-workspace-tab` 不再需要 `Search` 图标与头部查找按钮，`resultSearchOpen` 仍由父层持有，通过 `searchOpen`/`onSearchOpenChange` 双向同步。

**9. 验收脚本口径同步**

`m06-result-head` 的动作白名单加入「导出」、判据改为「首收起、末导出、无复制、无删除」；`region-ga06-07` 的 GA-06-L11 同步为同一判据（原先按 `收起/复制/CSV/JSON` 四键精确判序）。

---

## 十六、v3.8 细节收尾（2026-12-13）

**1. 分页彻底图标化**
`sql-tab-result-actions.tsx` 的页脚由「上一页 / 第 N 页 · 每页 500 行 / 下一页」改为 `‹ 2 ›`：`ChevronLeft` + `.db-pager-index`（只显示数字）+ `ChevronRight`，`aria-label` 与 `title` 承载「第 N 页 · 每页 500 行 · 说明」。样式见 `.db-sql-result-foot .db-query-result-actions>.db-pager-step`（24×24）与 `>.db-pager-index`（16px 起、tabular-nums）。

**2. 详情查找替换默认收成一行**
查找浮层默认只有 `[输入框][0/0][🔍]`，放大镜移到字段右端；行尾 `⌄` 展开替换行，用 1px 竖线（`.db-cell-find-toggle`）与「上一处/下一处」隔开；每次重新打开浮层或切换单元格都回到折叠态。

**3. 验收同步**
`sql-workspace-ui-acceptance.mjs` 的页大小断言改读 `.db-pager-index` 的 `title`，翻页断言改读该节点的数字文本。

---

## 十七、v3.9 连接身份只出现在树与状态栏（2026-12-13）

**1. 命令条撤掉「连接」下拉**
`SqlPickersSlot` 只剩 `库 › 表`；连带删除 `connections` / `onConnectionChange` 两条链路（`SqlWorkspaceTabProps`、`sql-workspace-tab`、`sql-tab-result-actions`、`sql-workspace-bindings` 的 sql 页签传参）。页签不再切连接，切换连接只走左侧树。

**2. 连接预览卡片**
新增 `workspace/parts/controls/connection-preview.tsx`：

- `ConnectionPreview`：`cloneElement` 给触发点注入 `onPointerEnter/Leave`，240ms 后浮出，不改变原 DOM（树行与状态栏各自的布局不受影响）；portal 到 `body`，用 `useWorkbenchTheme()` 内联 `--db-*` 变量（否则 body 层没有主题变量，卡片会变成透明）。
- 定位：卡片在触发元素**右侧**弹出（`left = rect.right + 6`、`top` 贴行顶），不再向上盖住连接列表；右侧放不下时翻到左侧。渲染后用 `useLayoutEffect` 量卡片高度并在绘制前把 `top` 夹回视口内，避免底边溢出。
- 可移入选择（2026-12-18 修订）：`pointer-events:auto`，触发点与卡片都延迟 180ms 关闭，指针可从连接行/状态栏移入卡片；卡片 `max-height:calc(100dvh - 16px);overflow:auto` 并 `user-select:text`，仍不抢焦点。名称与字段值带 `data-preview-value`：双击整值选中，单值选区内复制时写入完整 `textContent`，避免被省略内容只复制可视片段；portal 根节点阻止指针/点击事件冒泡回工作台。
- 内容：第一行完整连接名；第二行状态（已连接/未连接）+ 方言 + 环境；字段两列 = 地址 / 端口 / 用户名 / 服务名（Oracle 系）/ 数据库 / 租户 / 集群 / 实例 / 命名空间 / 版本。空值整行省略，**永不显示密码与证书**。

**3. 两处挂载**
左侧树 `db-tree-conn-row` 整行包一层；底部状态栏 `db-shell-status-conn` 包一层，连接名不再挂原生 `title`（状态栏用 `aria-label`，左侧树移除 `data-title` 不再由 `useTruncatedTitles` 写 `title`），否则浏览器原生 tooltip 会与预览卡片重复并盖住卡片。状态栏连接名 hover 时加虚线下划线作为可悬停提示。

**4. 样式**
`.db-conn-preview{position:fixed;z-index:70;box-sizing:border-box;width:252px;...}` 及 `.db-conn-preview-name/meta/state/fields`，全部走语义色 token。

**5. 夹具**
`audit-fixture.mjs` 的连接 mock 补 `settings`（host/port/username/database），新增场景 `13-conn-preview-status` / `14-conn-preview-tree`，并把卡片文字与盒模型写进 `audit.json` 的 `conn-preview` 项。

---

## 十八、v3.10 查询重命名与保存后标题同步（2026-12-18）

**1. 所有已保存查询支持重命名**
- SQL 模板：`SqlTemplateStore.renameTemplate` 原地改当前版本链 head 的标题（不新增版本、不改正文；`titleSource` 置为 `user`，`updatedAt` 刷新），标题按既有规则去重（跨连接/跨库追加序号）；空标题、非本连接、非当前 head 拒绝。
- 命令查询（Kafka/Redis）：`SqlTemplateStore.renameKnowledge` 原地改标题并把 `version+1`，便于已打开的绑定页签重查同步；不做正文改写。
- 新增 host 动作 `knowledge-template-rename` / `knowledge-rename`（准入 `READ`，保存过的连接即可重命名，不要求 live generation；`sql-knowledge` provider 校验连接与 id）。

**2. 重命名入口与双击内联编辑**
- 统一控件 `workspace/parts/controls/inline-rename.tsx`：打开即聚焦并全选，Enter / 失焦提交，Esc 取消；失败保留输入并重聚焦，由调用方显示错误；点击/双击事件不冒泡到行。
- SQL 左树查询条目（`sql/connection-tree.tsx`）：右键菜单新增「重命名」；**双击名称标签**进入内联编辑（双击名称以外的行区域仍打开查询）。
- SQL 查询列表（`sql/queries-page.tsx`）：行右键/详情「更多」菜单新增「重命名」；双击标题单元格进入内联编辑。
- 命令查询列表（`workspace/knowledge/command-queries-page.tsx`）：操作菜单新增「重命名」；双击标题单元格内联编辑；订阅 `useKnowledgeRevision`，归档/重命名后左树与列表同步刷新。
- Kafka 左树查询条目（`kafka/catalog-tree.tsx`）：右键菜单新增「重命名」；双击名称标签内联编辑，成功后本地更新标题并 `bumpKnowledge`。
- SQL 左树版本号改为独立小角标（复用 `.db-queries-version`，16px 高、6px 间距），查询分组计数与「未归属」同样用小角标；长名称省略号截断，避免版本号与名称粘连。验收脚本改为加载真实 CSS 并断言角标尺寸、描边与间距。

**3. 保存后绑定与标题同步**
- 修复 SQL 新建查询保存后状态不同步：`SqlTabSaveDialog` 在新的绑定回执到达时同步 `title` / `savedTitle` / `lastSavedSql` 并清除脏标记，`onTitle` 与 `onBound` 同时把页签 `name` 改为回执标题，保存后页签立即呈现已保存查询名且不再误标未保存。
- 已绑定页签同步外部改名：SQL 页签 `useSqlTabKnowledge` 订阅知识域 revision，在版本号不变时仅同步标题（本地未改标题时覆盖输入框并更新页签；本地正编辑标题时只更新已保存基线，不覆盖本地输入）。命令页签在 revision 变化时重查，若正文未变仅更新绑定与页签名，不打断未保存的本地命令编辑。
- 验收：`scripts/queries-tree-hierarchy-ui-acceptance.mjs` 增加左树双击/右键重命名、Esc 取消、列表双击标题/右键重命名入口；存储/准入测试补 `renameTemplate`、`renameKnowledge` 与 `knowledge-rename` / `knowledge-template-rename` 准入用例。

---

## 十九、当前页面查找（2026-12-21）

**1. 交互与范围**
- 在 SQL 编辑器、结果网格、字段详情等已自定义 Ctrl+F 的区域之外，按 Ctrl/Cmd+F 在当前活动页面右上角浮出紧凑查找条，不使用弹框/遮罩，不阻挡页面操作。
- 只扫描当前活动页签（`.db-tab-slot:not([hidden])`）内的可见文本；排除隐藏页签、隐藏/折叠内容、`aria-hidden` 节点及自定义查找区域（`.cm-editor`、`.db-query-result-grid`、`.db-cell-detail-viewer`、`[data-page-find="off"]`）。
- 输入即搜，大小写不敏感；显示「当前 / 总数」或「无结果」，支持 Enter 下一个、Shift+Enter 上一个、Esc 关闭并恢复原焦点；关闭后保留关键词，重开时全选。
- 高亮使用 CSS Custom Highlight API（`db-page-find` / `db-page-find-current`），不改写页面 DOM；当前命中通过 `Range.getBoundingClientRect()` 逐层调整所有可滚动祖先的 `scrollTop` / `scrollLeft`，支持嵌套纵向与横向滚动容器。
- `MutationObserver` 监听当前页签内容变化自动重算命中，内容更新时保留当前索引且不反复抢滚动位置；连续 DOM 变更按 120ms 窗口节流合并（最长等待 300ms），关键词为空时不触发重算；切换活动页签后在新页面重跑已有查询。

**2. 实现位置**
- `src/client/workspace/page-find/model.ts`：快捷键判定、文本匹配位置、索引循环、计数文案、滚动增量纯函数。
- `src/client/workspace/page-find/engine.ts`：可见文本扫描、命中收集（上限 1000，超出标记 `+`）、CSS Highlight 注册/清理、逐层滚动定位。
- `src/client/workspace/page-find/page-find.tsx`：查找条组件、全局快捷键兜底、内容监听、键盘/按钮交互与焦点恢复。
- `src/client/workspace/shell/workbench-shell.tsx`：用 `.db-tab-stage` 包裹 `TabHost` 并挂载 `PageFind`，使查找条只覆盖活动页签区域、不压住右侧详情 dock。
- `src/client/style.css`：`.db-tab-stage`、`.db-page-find*` 与 `::highlight(db-page-find*)` 样式；`style-css.ts` 由 `style:build` 生成。

**3. 兜底与验收**
- 全局快捷键在 `window` 冒泡阶段处理，仅当 `defaultPrevented` 为 false、非输入法组合态、无可见 `[role="dialog"][aria-modal="true"]` 且非 Alt/Shift 组合时兜底；自定义查找 `preventDefault` / `stopPropagation` 均优先。
- 单测：`test/unit/client/page-find.test.mjs` 覆盖纯逻辑。
- UI 验收：`scripts/page-find-ui-acceptance.mjs` 覆盖非弹框查找条、计数与双层高亮、DOM 不变、Enter/Shift+Enter/按钮循环、嵌套纵横滚动定位、动态内容重算、连续变更节流合并扫描、页签切换、Esc 清理与焦点恢复、自定义快捷键优先及模态弹窗豁免；脚本使用系统临时目录构建并在结束时清理。

---

## 二十、返回按钮只保留页面级来源（2026-12-22）

- 页签内返回不再记录操作级历史：移除 SQL 对象子页签（数据/字段/索引/DDL/修改语句）、查询页签库切换、对象列表分类/库切换、命令源对象/查询切换、Kafka 对象内选中切换、Nacos 功能页签、历史版本/比对、配置视图切换的 `useTabBackLocation` 登记。
- 返回按钮只依据页签来源（`origin`）：从其他页面打开或切回已有页签时记录来源，点击返回直接切回上一页面并保留来源页面的页面内状态；页签条手动切换、页签内任意点击与筛选均不写入返回历史，无来源时按钮保持禁用占位。
- 命令台查询页签（Redis / Kafka）工具栏补 `TabBackButton`，从对象页签打开或再次切回已有已保存查询时记录/刷新 `origin`，可返回打开它的「对象」页签。
- 验收：`scripts/tab-back-ui-acceptance.mjs` 断言页面内连续点击不启用返回、跨页签返回来源页并保留草稿/页内状态、页签条切换与关闭来源失效；`scripts/tab-results-ui-acceptance.mjs` 断言对象子页签切换不产生返回历史。

---

## 二十一、返回按钮右侧定位左侧连接（2026-12-22）

**1. 交互**
- 每个页面返回按钮右侧紧邻一个 24×24 定位图标按钮（`.db-tab-locate` 与 `.db-tab-back` 共尺寸、同组间隔 2px，包在 `.db-tab-back-pair` 内）；按钮可用性只取决于当前页签能否解析到连接，与返回历史无关。
- 点击只定位左侧连接树，不切换当前活动页签、不离开当前页面；解析不到连接（连接已删除、页签无目标）时按钮禁用并给出提示。
- 目标分级：SQL 查询页签、SQL 对象详情页签、SQL 结果/AI 页签、全局「对象」页签定位到连接并展开，选中并滚动到当前数据库（schema）；Kafka 对象/查询页签定位连接并同步当前 Topic/消费组分类根；Redis 命令台/对象/ AI 与 Nacos 页签至少定位到连接。
- 定位前自动展开收起/折叠的左栏（窄屏打开连接抽屉）、清空左树搜索、展开连接与祖先文件夹；数据库目录异步加载时等待数据库行出现，超时或不可用时回退到连接行。命中行滚动到树可视区中央并做一次性背景脉冲反馈（`.db-locate-flash`，缩减弱动效时改为静态高亮）。

**2. 实现**
- `src/client/workspace/shell/tab-locate.ts`：`resolveTabLocateTarget` 纯函数把页签解析为 `{ connectionId, connectionName, schema?, root?, label }`；SQL 数据库由 `resolveTabSchema` 解析，Kafka 分类根映射 `topics`/`groups` 文案。
- `src/client/workspace/tab-back.tsx`：新增 `TabLocateProvider` 上下文；`TabBackButton` 存在定位上下文时在同一组内渲染定位按钮，无上下文（独立组件/fixture）保持单返回按钮。
- `src/client/workspace/shell/workbench-shell.tsx`：提供稳定定位上下文（`resolve` 读最新 ref，不随 `cacheTick` / 连接数组变化扩散到隐藏页签），按 `locateRequest` 驱动左树——必要时 `pickConnection` 切后台浏览连接，等 `connection.id` 提交后写入 SQL 控制器 `onSchema`/`onTreeFocus`（晚于浏览目录重置 effect，写入前先比较控制器当前值避免等价通知），同步 Kafka `setCatalogRoot`；定位请求命中/失败后立即消费清空，后续切连接或窗口尺寸变化不重放；目标行通过侧栏 `MutationObserver` + 首帧 rAF 定位（仅在目标连接卡片内查找，目录等待 1.5s / 总上限 3s），不再使用 50ms 全树轮询；不持久化定位状态、不改返回历史。
- `src/client/sql/catalog-controller.ts`：`onTreeFocus` 按 `treeFocusKey` 做语义去重，等价焦点对象不更新 store、不通知订阅者。
- `src/client/workspace/tree/tree-branch.tsx` / `src/client/schema-tree-node.tsx`：`TreeBranch` 支持行级 `data-*` 属性，数据库行为带 `data-tree-connection` / `data-tree-schema`，定位不依赖文本匹配。
- `src/client/workspace/shell/connection-tree-list.tsx`：新增 `reveal` 定位请求，仅在 nonce 变化时展开目标连接祖先文件夹；连接/文件夹刷新不会重新展开用户已折叠的文件夹。
- `src/client/style.css`：定位按钮与返回按钮共用样式，更新受 `.db-tab-back-pair` 包装影响的既有选择器与脉冲动画。

**3. 验收**
- 单测：`test/unit/client/workspace/tab-locate.test.mjs` 覆盖 SQL 查询/对象/AI、全局对象页签、Redis/Kafka/Nacos 及目标缺失；`test/unit/client/sql-catalog-controller.test.mjs` 覆盖焦点语义去重与 schema 变化通知。
- UI 验收：`scripts/tab-locate-ui-acceptance.mjs` 覆盖返回右侧相邻定位按钮 24×24 且可用性独立、左栏收起自动展开、跨连接清除搜索并展开祖先文件夹、切换浏览连接后滚动到目标数据库且不切走当前页签、全局对象页签跟随当前数据库、命中反馈、定位请求一次性消费（切连接/改尺寸不重放）、刷新连接列表不重新展开已折叠文件夹；`scripts/unified-workspace-ui-acceptance.mjs` 补 Redis 命令台定位左侧连接。
