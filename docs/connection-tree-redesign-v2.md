# 左侧连接树 v2 · 推荐版落地记录（2026-12-19；2026-12-20 连接行单行名称）

按 `design/mockup-2026-12-18/tree-redesign.html` / `tree-redesign.css` 的 2026-12-19 推荐版落地左侧「我的连接」树，并用同一套 DOM 取样与像素对照脚本验证。只改前端 UI 与样式/测试，不删减既有交互，也不新增功能或主题切换入口；主题沿用现有 `useWorkbenchTheme` 链路，随 light / dark / 宿主主题 / 调色板动态切换。

## 1. 设计口径与实现映射

| 设计点 | 实现位置 |
| --- | --- |
| 全树统一行高 24px；连接行单行名称（logo 13、名称 12px/500 行高 14、箭头 8、状态点 4，去掉第二行类型/环境）；缩进 12px 阶梯；导轨/横臂中线 12 | `src/client/style.css`（v2 块），`npm run style:build` 生成 `src/client/style-css.ts` 与 `theme.css` |
| 层级缩进：所有行名称起点统一 **52 + 12×层**（文件夹 52 / 连接 64 / 库 76 / 表 100 / 字段分组 112 / 字段叶 124）；连接子树整体补偿 14px 多选槽，叶子行与元文件夹内提示行补 12px 台阶，叶子横臂/拐角加宽到 18/19px 贴图标左缘 | `src/client/style.css`（`.db-tree-conn > .db-tree-kids{margin-left:14px}`、`--tree-leaf-extra`/`--tree-hint-extra`、叶子 `::after/::before`）；`design/mockup-2026-12-18/tree-redesign.css` 同步 |
| 连接行单行 DOM：`.db-tree-conn-main` → `.db-tree-conn-head`（名称 + 只读资源徽章）；类型短码与环境徽章移出树内（连接卡片 / 详情已有）；保留操作区、状态点/加载角标、拖拽、菜单与预览 | `src/client/workspace/shell/connection-tree-branch.tsx` |
| 连接树主题语义变量：`--db-tree-guide`（亮 `#E2E8EF` / 暗 `#333B45`）、`--db-tree-rail`（亮 `#86909B` / 暗 `#6A737E`）、`--db-tree-folder`（文件夹容器色：亮 `#2F8F88` / 暗 `#76C7BF`）；guide/rail 接入宿主主题别名 `--dsw-alias-border-l2/l3`，folder 保持独立容器语义色、可被调色板/运行时覆盖；均由现有 `useWorkbenchTheme` 驱动 | `src/client/workspace/parts/theme/theme-tokens.ts`、`useWorkbenchTheme` 既有链路、`src/client/style.css` |
| 库行不再行内常显「n 表 · m 视图 / 0 表」；已加载计数保留在 `title` tooltip 与详情，搜索高亮/截断监测与折叠计数保留 | `src/client/schema-tree-node.tsx` |
| 表估算行数、字段类型、索引列名、查询版本默认 `opacity:0`，悬停 / 选中 / 焦点所在行时显示；估算错误态常显；折叠计数与「唯一」徽章常显 | `src/client/style.css`，`src/client/table-tree-node.tsx`、`src/client/sql/connection-tree.tsx` |
| 「唯一」徽章 10px / 高 14px / padding 0 3px / 圆角 3px；连接第二行 8px 豁免已随单行改造删除 | `src/client/style.css`；`scripts/style-gate-metrics.mjs` 仅保留 `.db-tree-uchip` 10px 定向豁免 |
| 三档容器：≥220 与 200–219 使用同一套单行结构；<200 只隐藏 meta / warn-note（连接行仍 24px 单行、名称完整保留） | `src/client/style.css` `@container` 规则 |
| 既有交互与无障碍：展开/多选/键盘/拖拽/右键/双击/搜索/浮层/触屏/forced-colors | 组件逻辑与回调未改；验收脚本覆盖 |

## 2. 与设计稿的逐项验证

验证脚本：`scripts/connection-tree-v2-parity.mjs`（`npm run test:connection-tree`）。Golden 直接由脚本打开设计稿 HTML 从 DOM 抽取；产品侧用真实组件、真实 `style.css` 与假 bridge 渲染同一组连接/库/表/字段/索引/查询数据。像素阈值未降低。

### 2.1 几何 / 像素对照

| 场景 | 几何 / 结构 | 像素结果 | 说明 |
| --- | --- | --- | --- |
| canonical 全树 472×1420（2x） | 27/27 行，逐行几何与计算样式一致；行高集合 `[24]` | `structural=0`，`>8=2`，`antialias=8`，`bigΔ=0`，`maxΔ=26` | 严格结构阈值内通过；残差仅在抗锯齿边缘（最大连通块 2px） |
| canonical 首屏 472×1010（2x） | 27/27 行，裁至 505px | `structural=0`，`>8=2`，`antialias=3`，`bigΔ=0`，`maxΔ=26` | 通过 |
| 暗色帧 472×504 | 标签序列来自设计稿暗色示意帧（前 10 行） | 示意帧不做整帧像素等同 | 校验 `--tree-rail=#6A737E`、`--tree-guide=#333B45`、徽章描边、选中底色 `rgb(47,65,96)` 与 accent |
| 176 窄栏 352×408 | 标签序列匹配（前 8 行）；pseudo 仅示意帧差异允许项 | 示意帧不做整帧像素等同 | client 176 / offset 191 / 行高 `[24]` / 隐藏 meta / 连接行仍 24px 单行且名称完整保留 |

说明：暗色帧与窄栏帧是设计稿示意节选（省略固定分组兄弟或示意计数），与真实组件强制渲染完整分类不同，因此只校验令牌、显隐规则与几何，不要求整帧像素等同；canonical 两帧为整帧硬断言。

### 2.2 响应式 / 交互 / 主题 / 提示行探针

- **responsive probe（19 项全过）**：236 容器宽度与无横向溢出、全树行高 `[24]`、连接行 24 + 行高 14 + 无第二行 DOM + logo 13 + 名称 12/500 + 箭头 8 + 状态点 4、schema 计数 0、辅助信息默认隐藏且选中显示、唯一徽章 10px/14 常显；210 保持同一套单行结构与辅助信息；176 只隐藏 meta，连接行仍 24px 单行。
- **interaction probe（16 项全过）**：连接行单行 24px + 名称 12/500 + hover pick/actions 几何不变；schema 行无行内计数且 tooltip 保留计数；表估算 / 字段类型 / 索引列 / 查询版本默认 `opacity:0`，focus/hover 显示；选中表行估算直接显示；勾选框 2px accent 条、Space 切换、focus-visible 2px、选中 hover 保底、forced-colors 描边、`hover:none` 操作常显、搜索高亮并隐藏分组计数。
- **theme probe（3 项全过）**：light 下 guide `rgb(226, 232, 239)`、rail 描边 `rgb(134, 144, 155)`、文件夹图标 `rgb(47, 143, 136)`；动态切到 `db-dark` + `data-db-scheme=dark` 后 guide/rail/folder/选中底色/文字色实时变化（`rgb(51, 59, 69)`、`rgb(106, 115, 126)`、`rgb(118, 199, 191)`）；页面 inline 覆盖 `--db-tree-guide:#123456` / `--db-tree-rail:#654321` / `--db-tree-folder:#336699` 后实时生效。
- **hint probe（2 项全过）**：空态提示行按 `26px + N × 12px` 层级缩进；元文件夹（字段 / 索引）内提示行随叶子行再 +12px（110px），视图 / 查询提示行保持 74px。

验证图：`design/mockup-2026-12-18/shots/tree-redesign-v2-parity.png`（设计 / 实装 / 差异与暗色、窄栏对照）。

## 3. 数据与交互口径

- 库行计数只从行内删除，`schemaMeta` 计算、`title` 提示、搜索态与加载缓存全部保留；未新增请求。
- 表估算仍走既有 `estimated-rows` 纯函数，估算/加载中/失败/过期各自保留既有状态语义；错误态估算常显。
- 唯一索引显示唯一徽章；单列索引展示列名（按需显示），多列索引摘要进 tooltip；空类型省略。
- 查询版本 chip 数据与渲染不变，仅默认通过透明度收起并在行交互时显示。
- 未改连接、目录、查询的读写、请求逻辑、拖拽/多选/菜单/预览回调与键盘语义；未新增主题切换 UI 或状态。

## 4. 回归与闸门

| 命令 | 结果 |
| --- | --- |
| `npm run style:build:check` | 通过（`theme.css` / `style-css.ts` 与手写源一致） |
| `npm run typecheck` | 通过（host + client） |
| `npm run test:fast` | 通过：1892 tests，0 fail |
| `npm run test:connection-tree` | 通过：`connection-tree-drag` 单测 + `connection-tree-acceptance.mjs`（19 checks，0 pageErrors，含单行 24px/logo 13/名称 12·500/无类型·环境 DOM 断言）+ v2 parity（canonical 两帧几何/像素通过；responsive 19 项、interaction 16 项、theme 3 项、hint 2 项全过） |
| `npm run test:queries-tree` | 通过（含库行无计数断言、查询版本默认隐藏/hover 显示/移出收起） |
| `npm run build` | 通过（`[gen-database-css] embedded 588388 bytes`，重建 0 个文件；host/client/standalone 均构建成功） |
| `npm run test:style-gate` / `test:style-gate:exemptions` | **既有阻塞未消除**：`style-gate-fixture.tsx:10` 仍 import 已删除的 `src/client/workspace-sources.tsx`，esbuild 构建失败（见 `docs/query-redesign-2026-12-17.md`）。本次已删除连接第二行 8px 豁免、仅保留唯一徽章 10px 定向豁免，但无法通过闸门反证脚本验证，不能宣称通过；实际 10px 数值由 parity 探针直接测量通过 |

## 5. 已知取舍与边界

- **小字定向放宽**：树内基准仍 12px；仅唯一索引徽章 10px 按用户裁决与设计稿放宽，作用域限定在 `.db-tree-uchip`，不扩散到其他控件；连接第二行 8px 豁免已随 2026-12-20 单行改造删除。
- **辅助信息按需出现**：表估算 / 字段类型 / 索引列 / 查询版本默认 `opacity:0`（仍占布局与可访问名称，不隐藏 DOM），悬停 / 选中 / 焦点时显示；错误态常显。折叠计数与「唯一」徽章不属于按需隐藏项。
- **连线对比度**：连线沿用设计稿最轻的 `--tree-guide`（亮 `#E2E8EF` / 暗 `#333B45`），不主张 3:1 非文本对比；层级由 12px 缩进、箭头、图标与连线共同表达；徽章描边 `--tree-rail` 保持可辨识。
- **文件夹图标语义（青岚容器色）**：实心文件夹图标原用 `--db-warn` 会与 PK/索引橙色混淆，改用中性 `--db-muted` 后又过于暗淡、与 schema/fields 元信息拉不开层次。现新增独立容器语义令牌 `--db-tree-folder`（亮 `#2F8F88` / 暗 `#76C7BF`）：低饱和青岚色，与表/视图 info 蓝、索引/键 warn 暖橙、当前库 ok 绿和中性元信息区分，只在连接树 v2 文件夹图标上生效；不新增主题切换入口，沿用现有 light/dark/宿主主题/调色板链路并允许运行时覆盖。
- **层级缩进修复（2026-12-19 用户反馈「这一级没有区分开层级」）**：根因是连接/文件夹行带 14px 多选槽，而子级 schema 与叶子行没有（叶子还少了 12px 箭头槽），导致子级标签反而比父连接行左 2px、字段叶与父分组同 x。修复为统一契约 **名称起点 = 52 + 12×层**：连接子树 `.db-tree-conn > .db-tree-kids` 整体 `margin-left:14px`（导轨随子树右移并自然对齐连接行箭头中心）；叶子行与元文件夹提示行补 12px 台阶，横臂 `18px` / 末行拐角 `19px` 仍贴到图标左缘。代价是第 6 层字段名可用宽从 132→106px（236 宽）/ 72→46px（176 窄栏），字段类型本来默认收起，名称仍优先省略显示。
- **连接行单行名称（2026-12-20 用户反馈「环境的标识不要了，就保持一行名称吧，卡片里面都有了」）**：在 M6 内部尺寸基础上删除第二行类型短码与环境徽章（`.db-tree-conn-sub` / `.db-tree-conn-type` / `.db-tree-env` 不渲染），连接行高度从 26 回归全树统一 24px，横臂/拐角中线回归 12；保留 logo 13（右距 7、名称起点仍 64）、名称 12/500 行高 14、箭头 8、状态点 4、加载角标 8。类型与环境只在连接卡片 / 详情展示，状态原因走 title / aria-label。整棵树 27 行合计 648px（原 M6 为 656px）；中档 200–219 与标准档同构，窄栏 <200 只隐藏 meta / warn-note，连接行名称完整保留。golden 的 `.conn-sub/.ctype/.env`、parity 探针、验收断言、字号豁免与文档同步更新。
- **M6 内部尺寸（2026-12-19，2026-12-20 起仅保留内部尺寸、高度回归 24）**：六版对比板 `design/mockup-2026-12-18/shots/tree-redesign-conn-six-sizes.png` 选定 M6——连接块 logo 16→13（右边距 4→7，名称起点仍 64）、名称 13/600→12/500（行高 14）、箭头 9→8、状态点 6→4、加载角标 10→8（svg 8→6）。文件夹、库、表、字段、工具栏、缩进关系、操作区 24×24 均保持不变；golden `#l-pg` 嵌套 symbol viewBox 同步改为与产品 compact 同构的 `<g transform="translate(-25.5 -14.5)">`，使 13px logo 逐像素一致。
- **窄栏 200–219 与 <200**：≥200 保持全量单行结构；<200 只隐藏 meta / warn-note，隐藏信息由 `title` / `aria-label` 兜底；连接行名称不隐藏。
- **示意帧范围**：暗色/窄栏帧仅做令牌与显隐规则对照，不拿整帧像素等同；canonical 两帧为硬断言。
- **暗色/窄栏下设计稿示意省略固定分组**：parity 对示意帧按实际 DOM 标签序列允许既有尾部差异，不修改产品渲染完整分类的行为。
## 6. 2026-12-21 交互与图标追加

- **连接右键菜单**：「新建查询」常驻菜单第一项并置顶，未连接连接同样可见；Redis 文案改为「新建命令台」，Nacos 不提供（保持原有不传 `onNewQuery`）。
- **根目录新增入口**：原顶部工具栏的「新增连接 / 新增文件夹」移除，改为树底部固定栏 `.db-tree-footer`：左「＋ 文件夹」、右「＋ 连接」，只作用于根目录，新连接追加到根目录连接末尾，新文件夹落在根目录文件夹组末尾（仍保持同层文件夹在连接之前的数据模型约定）。
- **连接图标 A 方案（用户拍板 A，并要求深色 MySQL 再强化）**：连接 logo 保持 13px，状态点 4→5px；描边类 logo（PostgreSQL / SQLite / SQL Server 等 `g` 描边）8→13、OceanBase 字重 800、Kafka 连线 3.4；浅色离线不再 `grayscale(1)`，改为 `saturate(.58) brightness(1.12);opacity:.96`；暗色 live 通用 `brightness(1.42) saturate(1.35) contrast(1.06)`，离线 `saturate(.58) brightness(1.22) contrast(1.04);opacity:.96`；暗色 Oracle `#FF8C77`。深色 MySQL 单独强化：路径 `fill/stroke:#45C8FF`、`stroke-width:4`、`paint-order:stroke fill`，live 叠加 `brightness(1.08) saturate(1.25) contrast(1.05)` 与微光，离线降饱和但保留青蓝识别；亮色 MySQL 同步加深：路径改 `#00507A`、叠加 4 单位同色描边，live 叠加 `brightness(.94) saturate(1.16) contrast(1.08)`。
- **设计稿与 parity 同步**：`design/mockup-2026-12-18/tree-redesign.css` 状态点 5px、离线/暗色滤镜与 PG 描边更新，`tree-redesign.html` 的 `#l-pg` 描边同步 13；`scripts/connection-tree-v2-parity.mjs` 响应式宽栏断言更新为状态点 5。
- **本次验证**：`npm run typecheck` 通过；`npm run style:build` + `style:build:check` 通过（`theme.css` / `style-css.ts` 610022 bytes）；`node scripts/connection-tree-acceptance.mjs` 通过（22 checks，0 pageErrors）；`node scripts/connection-tree-v2-parity.mjs` 输出 `PARITY OK`（canonical 严格像素 / 几何、responsive、interaction、theme、hint 全过）；`npm run test:queries-tree` 通过；`npm run test:fast` 1924 tests 全过；`npm run build` 通过。`npm run test:style-gate` 仍受既有 `style-gate-fixture.tsx:10` 引用已删除 `src/client/workspace-sources.tsx` 阻塞，本次未改该阻塞。
- **侧栏收起轨（2026-12-21 追加）**：收起轨宽 `PANE_RAIL` 40→25px（24px 命中 + 1px 边框），只保留顶部一颗 24×24 展开按钮；收起态与展开态标题栏按钮同为 26px 高度内顶对齐（y=13），去掉原先中部居中的白色小方块伪元素与底色；`style.css` 的 `.db-pane-gutter-btn` 改为透明底、hover `--db-hover`、focus-visible 2px accent，相关 drag 计算与注释同步为 25。
- **空文件夹不显示展开箭头（2026-12-21 追加）**：`connection-tree-list.tsx` 以 `node.children.length > 0` 判定可展开，空文件夹给 `TreeBranch` 传 `showTwist={false}`，沿用 `.db-tree-twist-empty` 保留 12×24 占位并以 `visibility:hidden` 隐藏箭头；空文件夹点击/一键盘展开不进入展开态，名称起点与有内容文件夹对齐。验收 fixture 增加 `空文件夹 f4`，新增断言并同步全选/拖拽期望，验收 23 checks 通过。
- **底栏重设计第一版（2026-12-21 用户选定 B 案落地，已被下方 A 案取代）**：`design/mockup-2026-12-21/tree-footer-redesign.html` / `.css` / `shots/tree-footer-redesign.png` 给出三案；用户先拍板 **B 等分双区**并落地为底栏高 32、左右各 50%、中央 1px 竖线、无按钮描边。该版已由 2026-12-21 整框浮卡 + A 案立体双卡替换。
- **底栏设计稿取舍（第一版）**：A 幽灵行与 C 软胶囊仅留存设计稿备选；后续用户追加「整个左侧连接框也要改成卡片那种感觉」，新设计板见 `design/mockup-2026-12-21/tree-footer-cards.html` / `.css` / `shots/tree-footer-cards.png`。
- **整框浮卡 + 底栏 A 案立体双卡（2026-12-21 用户确认「优化吧」后落地，取代 B 案）**：
  - 整框：`.db-object-sidebar` 四角 `border-radius:14px`，外边距 `8px 8px 10px 8px`（离底 10px），描边改为 `box-shadow:0 0 0 1px` 不占布局宽、内顶高光 + 双层外阴影（亮 `#CFD8E3 / #FFFFFF / #0F172A1F / #0F172A14`；暗 `#3B4552 / #FFFFFF12 / #00000078 / #0000006B`）；`.db-shell-body` 改用 `--db-bg` 做浮卡投影底、`.db-shell-pane` 显式保持 `--db-panel`；内容左侧保留 1px 预留（`padding-left: var(--db-border-width)`），树内容宽仍为 236/176，`sidebarChromeWidth()` 仍按 1px 固定开销换算，不改变拖拽数学。展开态 5px 拖拽条和顶栏搜索条透明融进卡面，拖拽命中区 `::before` 外扩不被裁切；收起态复用 25px 极窄浮卡（圆角 12px、同套描边/阴影），展开图标顶部对齐；窄屏 `.is-connection-compact` 抽屉覆写 `margin:0;border-radius:0;box-shadow:var(--db-shadow)` 贴边全高。
  - 底栏：`.db-tree-footer` 改为 A 案双独立立体按钮卡：`grid 1fr 1fr / gap 6px / padding 9px 8px 10px / 高 52px`，负外边距拉满整张浮卡并对齐底部圆角；按钮高 32px、圆角 10px、1px 边框、渐变底 + 内顶高光 + 内底暗边 + 双层投影，左侧「＋ 文件夹」加 `.is-primary` 亮一档作主操作；hover 上浮 1px + 提亮/阴影加深、active 回落 0 + 内凹、focus-visible 2px accent 内描边；亮/暗两套质感完整覆盖；保留原 `aria-label` / `title`（根目录）/ `role=toolbar` / 图标 13px 描边 2。
  - 配套调整：`workbench-shell.tsx` 中树/底栏容器 `overflow:"visible"` 以让底栏横跨 5px 拖拽列并覆盖整卡宽度；设计板 HTML 标注「已选 A 案 · 已落地」；验收脚本 fixture 改为真实 `.db-shell-body` + `.db-object-sidebar` + 网格包装结构，新增整框浮卡几何/层次/深色档断言与底栏 A 案几何、hover/active/focus-visible、根目录语义断言（`connection-tree-acceptance.mjs` 24 checks）；parity fixture 显式重置浮卡 margin/radius/shadow，树内容与 golden 保持逐像素对照。
  - 本次验证：`npm run style:build` + `style:build:check` 通过（`theme.css` / `style-css.ts` 615847 bytes）；`npm run typecheck` 通过；`node scripts/connection-tree-acceptance.mjs` 通过（24 checks，0 pageErrors）；`node scripts/connection-tree-v2-parity.mjs` 输出 `PARITY OK`；`npm run test:queries-tree`、`npm run test:theme-ui` 通过；`npm run test:fast` 1931 tests 全过；`npm run build` 通过。`npm run test:plugin-ui` 因既有缺失 `src/client/workspace/knowledge/knowledge-layout.tsx` 构建失败（非本次改动，未处理）；`npm run test:style-gate` 仍受既有 `style-gate-fixture.tsx` 引用已删文件阻塞。
- **多选开关（2026-12-21 追加）**：底栏最左新增 32×32 方形开关（`ListChecks`，`aria-label="多选"`、`aria-pressed`、动态 `title`），默认 `pickMode=false`，行首复选框在任意 hover/focus/选中/已选状态下都完全隐藏（`visibility:hidden` 保留槽位，触屏 `hover:none` 也不再强制显示）；只有点击开关进入多选后才统一露出（`.db-conn-tree.is-picking .db-tree-pick`），开关开启态切 accent 蓝（亮/暗两套 + active 按压）。底栏排布为 `32px minmax(0,1fr) minmax(0,1fr)`、`gap 6px`，文件夹/连接等宽；批量条「取消」与批量删除后自动退出多选并清空选择；非多选模式下 Ctrl/Cmd/Shift 点选不再触发追加选择。验收脚本新增默认隐藏/开启显示/关闭清空断言（25 checks），parity 交互探针同步为「悬停仍隐藏 / 开关后露出且几何不变 / 触屏隐藏」。本次验证：`npm run style:build` + `style:build:check` 通过（`theme.css` / `style-css.ts` 633362 bytes）；`npm run typecheck`、`node scripts/connection-tree-acceptance.mjs`（25 checks，0 pageErrors）、`node scripts/connection-tree-v2-parity.mjs`（`PARITY OK`）、`npm run test:queries-tree`、`npm run test:theme-ui`、`npm run test:fast`（1958 tests 全过）与 `npm run build` 均通过。
- **未连接连接不显示展开箭头（2026-12-21 追加）**：`connection-tree-branch.tsx` 的 `showTwist` 改为 `canExpand || open`，不再给未连接连接显示常驻箭头，沿用 `.db-tree-twist-empty` 保留 12×24 占位；golden canonical 中 Redis/Oracle 离线行同步为 `tw blank`。验收 fixture 增加未连接连接断言，共 24 checks 通过；`PARITY OK`。
- **过期目录静默刷新（2026-12-21 追加）**：`sql/connection-tree.tsx` 在线连接展开后若 `schemasStale` 为真，按 `id + generation` 去重自动调用一次 `refreshCatalogLayer(connection)`；`schema-tree-node.tsx` 展开库后若表目录 `tablesStale` 为真，同样按代次自动刷新一次 `database` 层。刷新开始即进入既有 loading/refreshing 态，在线时不再展示「显示上次读取的数据库列表，可能已经过期」常驻提示；失败进入既有错误重试提示，离线仍复用上次目录时才保留过期待刷新入口。定向 UI 夹具验证 `schemas` 调用序列 `[false, true]`、`tables` 含 `true` 且页面无过期提示。

## 7. 2026-12-22 底栏 v2 + 小工具「格式校验」

按已确认设计稿 `design/mockup-2026-12-22/shots/tree-footer-tools.png` 落地：

- **底栏 v2**：`.db-tree-footer` 改为 `32px 12px 32px minmax(0,1fr)` 四列（`gap:0 4px; padding:9px 8px 10px`）：多选独立小卡 → 12px 标准列内的 1px × 22px 上下渐隐竖线（`.db-tree-footer-sep`）→ 小工具独立小卡（`.is-tools-toggle`）→ `文件夹｜连接` 双格合并卡（`.db-tree-footer-dock`，共用外描边/渐变/高光/投影，内部 `::after` 1px 分隔，左半 `.is-primary` 略亮）。底栏自身设 `container-type:inline-size; container-name:db-tree-footer`，`@container db-tree-footer (max-width:199px)` 下隐藏合并卡两半前置图标、保留文字，四操作不折叠、不横向溢出。仍保留根目录新建语义、`pickMode` 默认关闭与批量操作条行为，未改新建连接落位链路。
- **小工具弹层**：复用 `MenuSurface` / `useFloatingSurface`，后者新增可选 `gap`（默认 4）、`placement`（`auto|top|bottom`，默认 `auto`）与 `offsetX`（默认 0），既有调用不传即保持原行为；工具弹层显式 `placement="top"`、`gap=18`、`offsetX=-30`，按实际渲染高定位，面板底边距底栏顶 8px、宽约 207px，尖角回指工具按钮；键盘 `↑/↓/Home/End/Enter`、`Esc`/点外/Tab/再点按钮关闭，焦点归还工具按钮。
- **格式校验弹窗**：新增 `src/client/workspace/shell/format-check-dialog.tsx`，复用 `DialogFrame`、`ConfigEditor` 与 `.db-config-issues` 风格；6 个 tab 固定顺序 `JSON / YAML / Properties / XML / HTML / Text`，默认 JSON；输入或切换即时在纯前端调用 `diagnoseNacosConfigFormat`，空内容中性、Text 显示 `nacosConfigValidationNote('text')`，错误显示问题条/编辑器行标/范围波浪线/行尾内联原因，点击问题定位编辑器；通过绿色状态，底部「清空」只清正文不切格式，「关闭」卸载弹窗丢弃输入，不发请求、不落盘、不依赖连接。
- **共享诊断复用链**：新增 `src/client/workspace/parts/controls/editor-diagnostics.ts`，从 `text-diff.tsx` 抽出 `setDiagnostics` / `buildDiagnostics` / `TextDiffIssue` / 行尾 widget；`text-diff.tsx` 改为复用并保持原类名与行为。`ConfigEditor` 增加可选 `issues`、`label` 与命令式 `revealIssue(issue)`，诊断随 `issues/type` 变化即时更新；Nacos 错误样式选择器作用域扩到 `:is(.db-config-diff-panel .db-nacos-diff,.db-format-check-dialog .db-nacos-editor)`，不复制第二套视觉。
- **样式构建物**：所有改动经 `npm run style:build` 生成 `src/client/style-css.ts` / `theme.css`，未手改生成物；工具弹层 portal 根同时带 `.db-workbench` 与 `.db-connection-tools-menu`，菜单项选择器使用复合形式（`.db-workbench.db-connection-tools-menu ...`）避免被基础菜单规则压过。
- **同步测试与文档**：`scripts/connection-tree-acceptance.mjs` 更新为 28 项检查（底栏 v2 / 窄档 208px / 弹层定位与键盘与三种关闭与深浅主题 / 格式校验全流程与无 fetch 无网络不改树状态 / 关闭还焦点 / 重开丢弃输入等，0 pageErrors）；`scripts/connection-tree-v2-parity.mjs` 在勾选后先把指针移出树行再读取 picked 底色，避免把悬停底色误判为选中填充，`PARITY OK`；新增 `test/unit/client/editor-diagnostics.test.mjs`（3 项，验证 JSON/YAML 行/范围/内联装饰与同行合并）；`docs/test-coverage-map.md` 登记 `editor-diagnostics.ts` / `format-check-dialog.tsx` 并同步 `config-editor.tsx` / `connection-tree-list.tsx`；`docs/操作手册.md` 同步底栏新建、多选与小工具说明。
- **本次验证**：`npm run style:build` + `npm run style:build:check` 通过（embedded 717391 bytes）；`npm run typecheck` 通过；`node scripts/connection-tree-acceptance.mjs` 通过（28 checks，0 pageErrors）；`node scripts/connection-tree-v2-parity.mjs` 输出 `PARITY OK`；`node --experimental-strip-types --test test/unit/client/editor-diagnostics.test.mjs` 3/3 通过；`npm run test:fast` 2138 tests 全过；`npm run test:queries-tree`、`npm run test:theme-ui`、`npm run docs:check` 通过；`npm run build` 通过。既有环境阻塞（`test:plugin-ui` / `test:style-gate` 缺失 `src/client/workspace-sources.tsx`、`test:connection-tree` 缺旧测试文件）未顺手扩大范围修复。临时视觉截图与验收夹具产物已清理。
