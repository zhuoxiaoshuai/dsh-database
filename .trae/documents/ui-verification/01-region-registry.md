> ⚠️ 历史归档（2026-11-15）：本文件不再作为判据来源，锚点未经校验，请勿引用其行号。

# 区域清单（Region Registry）

> 基准：`.trae/documents/ui-redesign-main-v2.html`（1440 板，外壳 1398×858）与 `ui-redesign-narrow-v2.html`（1024 板）。
> 取值来源：Playwright 以设计稿自身尺寸加载 HTML 后读取 `getBoundingClientRect` 与 `getComputedStyle`，原始数据见 `evidence/design-measure.json`。
> 判定原则：**设计稿没画的东西不算设计取值**；设计稿未定义的场景在表中明确标注，不得用实现值倒推。
> 当前实现状态基于源码证据（文件与行号）；标注「未证实」的条目必须在首轮整页基线中实测确认。

## 0. 统计

| 分类 | 条目数 |
| --- | --- |
| 主稿（1440） | 49 |
| 窄稿（1024） | 14 |
| 状态对照板（A–J） | 10 |
| **合计** | **78**（原 73 + 本轮补充 5：R-M50–R-M54，其中 R-M51 拆出 R-M51a） |

其中：

- 非本插件交付范围（宿主域）：3 项（R-M01 应用顶栏、R-M02 品牌区、R-M05 顶栏主题/头像）
- 明确缺失：6 项（不含宿主域，也不含设计稿未定义的 0 行空态）
- 存在但位置/形态不同：11 项
- 设计稿未定义、实现已有或缺失：4 项（R-M46 toast、R-M47 0 行空态、R-M48 报错态、R-M49 加载态）
- 本轮补充区域（网格内部与易漏控件）：5 项（R-M50–R-M54）

## 1. 明确缺失项（本次核心缺口，不含宿主域与设计稿未定义项）

1. R-M27 结果状态 chip
1. R-M33 单元格状态徽章
1. R-M44 右栏索引 chips
1. R-B08 结果页签右键菜单
1. R-B10 摘要页签
1. R-B02 不可编辑原因（未证实）

> 应用顶栏、品牌区、顶栏主题与头像**不是缺失**，是不由本插件渲染的宿主域（R-M01/M02/M05）。后续验收不得把它们计为欠账。
> R-M47（0 行空态）**不计入缺失**：设计稿从未定义该状态，判定准则见 §8.2。

## 2. 存在但位置/形态不同

1. R-M03 连接芯片 → 左树/状态栏
1. R-M04 目标库 → 命令条选择器
1. R-M09 收起左/右栏 → 左栏 gutter、右栏头部
1. R-M13 搜索提示 → 独立提示条
1. R-M28 结果动作 → 页脚
1. R-M35 网格查找条 → 页脚搜索槽
1. R-M36 字段详情 → 24px 预览条 + 抽屉
1. R-M39 右栏 → 默认 40 图标轨
1. R-N12 窄稿查找条 → 页脚槽
1. R-N13 窄稿字段详情 → 预览条 + 抽屉
1. R-B07 AI 记录 → 查询页/AI 抽屉

## 3. 主稿区域（1440）

| 编号 | 区域 | 设计稿取值 | 设计稿证据 | 当前实现状态 | 实现证据 | 判定方式 |
| --- | --- | --- | --- | --- | --- | --- |
| R-M01 | 应用顶栏（品牌 / 连接芯片 / 目标库 / 主题 / 头像） | 1398×36（x=21, y=21）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px 10px；间距 8px | main-v2 L566–584；CSS L62，--h-app=36 (L23) | **非本插件交付范围（宿主域）** | database-workspace.tsx L56–59 直接进入 shell；workbench-shell.tsx L178 | 不在本插件断言范围；宿主验收单列 |
| R-M02 | 品牌标记与名称 | 103.2×20（x=31, y=28.5）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px；间距 7px | main-v2 L567–570 | **非本插件交付范围（宿主域）** | 同 R-M01 | 同 R-M01 |
| R-M03 | 连接芯片（方言 / 名称 / 环境 / 状态点） | 178.52×23（x=142.2, y=27）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px 6px；间距 5px | main-v2 L571–577 | 位置不同（连接身份在左树根节点与状态栏） | connection-tree-branch.tsx；source-workspace.tsx L113 | 检查连接名/环境在视口内是否唯一且不与目标库重复 |
| R-M04 | 目标库提示 | 100.28×15（x=337.72, y=31）；字号 11px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px；间距 4px | main-v2 L579 | 位置不同（出现在命令条库选择器与工具栏尾部） | sql-workspace-tab.tsx L650–658 | 目标库文本可见性 + 截断检测 |
| R-M05 | 顶栏动作（主题切换 / 头像） | 25×25（x=1359, y=26）；字号 13.3333px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px；间距 normal | main-v2 L580–583 | **非本插件交付范围（宿主域）** | src/client 中无 .app-actions；主题走 use-workbench-theme.ts | 不在本插件断言范围；宿主验收单列 |
| R-M06 | 任务页签条（新建任务 + 文件页签 + 收起左右栏） | 1398×26（x=21, y=57）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px；间距 normal | main-v2 L587–599；CSS L86，--h-strip=26 (L23) | 存在（.db-task-strip 26px + 页签条，含新建任务/任务列表菜单） | workspace-tabs.tsx L22–25；style.css L77 | 页签条高度、页签可关闭性、按钮集合三项断言 |
| R-M07 | 新建任务按钮 | 83×25（x=21, y=57）；字号 12px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px 9px；间距 4px | main-v2 L588 | 存在（下拉菜单「新建任务」；动作由 workspace-bindings.tsx L438 提供） | workspace-tabs.tsx L23 | DOM 查询可访问名「新建任务」+ 菜单项 |
| R-M08 | 任务页签（图标 / 标题 / 关闭 / 版本 / 脏标记 / 执行中） | 91.75×26（x=104, y=57）；字号 12px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px 8px；间距 5px | main-v2 L590–593 | 存在（脏点、关闭按钮、溢出「任务列表」；无版本号） | workspace-tabs.tsx L32–34；style.css L78（min-width:100px） | 页签数量、可关闭按钮、宽度、选中态下划线像素比对 |
| R-M09 | 收起左栏 / 收起右栏按钮 | 23×23（x=1367, y=58）；字号 13.3333px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px；间距 normal | main-v2 L595–598 | 位置不同（页签条只放新建/任务列表；左栏折叠在 gutter，右栏收起在右栏头部） | workspace-tabs.tsx L22–24；pane-gutter.tsx L7（PANE_RAIL=40）；object-detail-pane.tsx L129 | 点击后左右栏宽度变化断言 + 按钮命中区不重叠 |
| R-M10 | 左栏容器 | 210×775（x=21, y=83）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px；间距 normal | main-v2 L603；--h 系列 L23–24 | 存在（默认 210px；≤1024px 降为 176px） | workbench-shell.tsx L75–76，L185 | getBoundingClientRect 宽度 ∈ {210±2, 176±2} |
| R-M11 | 左栏标题与工具（新建连接 / 刷新） | 209×26（x=21, y=83）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px 6px 0px 9px；间距 normal | main-v2 L604–610 | 存在 | workbench-shell.tsx L76（宽度）；style.css L497（树头） | DOM 可访问名 + 高度断言 |
| R-M12 | 左栏搜索框 | 195×24（x=28, y=109）；字号 16px/normal 400；前景 rgb(110, 127, 117)；底色 rgb(251, 252, 251)；内距 0px 6px；间距 5px | main-v2 L611–615 | 存在 | style.css L495–560；connection-tree.tsx L105（HighlightText） | 输入后过滤结果数变化 |
| R-M13 | 搜索命中提示（命中 N 项 / 搜索全部） | 195×21.59（x=28, y=138）；字号 12px/15.6px 400；前景 rgb(89, 106, 97)；底色 rgb(232, 239, 235)；内距 3px 5px；间距 5px | main-v2 L616 | 位置不同（独立 28px 提示条，位于树上方） | connection-search.tsx L273–299；style.css L560（min-height:28px） | 提示条高度、可见文本、是否挤压树首行 |
| R-M14 | 对象树行（缩进 / 图标 / 标签 / 环境标签 / 状态点） | 209×20（x=21, y=164.59）；字号 12px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px 8px；间距 4px | main-v2 L618–717 | 存在 | connection-tree-branch.tsx；tree-branch.tsx L45 | 行高一致性 + 缩进阶梯 + 选中态 |
| R-M15 | 命令条容器 | 924×30（x=231, y=83）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px 8px；间距 5px | main-v2 L722；CSS L144（.btn 用 --h-ctl=25） | 存在（25+2×2+1=30px） | style.css L344（padding:2px 8px + border） | 高度 30±1、控件不换行 |
| R-M16 | 运行主按钮 | 57×25（x=239, y=85）；字号 12px/normal 600；前景 rgb(255, 255, 255)；底色 rgb(73, 108, 93)；内距 0px 8px；间距 4px | main-v2 L723 | 存在 | sql-run-workspace.tsx L180（run/停止） | 可访问名、25px 高度、主色对比 |
| R-M17 | 次级命令（解释 / 格式化 / 保存 / 清空） | 42×25（x=311, y=85）；字号 12px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px 8px；间距 4px | main-v2 L725–728 | 存在（另有「运行全部」在溢出菜单；「保存」= 保存到经验库） | sql-run-workspace.tsx L181–186 | 按钮集合比对 + 禁用条件断言 |
| R-M18 | 保留上次结果开关 | 25×25（x=521, y=85）；字号 13.3333px/normal 400；前景 rgb(73, 108, 93)；底色 rgb(232, 239, 235)；内距 0px；间距 normal | main-v2 L730–732；CSS L166 | 存在 | sql-workspace-tab.tsx L644–649 | aria-pressed 切换 + 25px 方形命中区 |
| R-M19 | 库切换选择器 | 102.02×25（x=551, y=85）；字号 11px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(255, 255, 255)；内距 0px 6px；间距 4px | main-v2 L733–735；CSS L158 | 存在 | sql-workspace-tab.tsx L650–658；style.css L353 | 打开菜单、选项可见、宽度 120–180 |
| R-M20 | 表切换选择器 | 102.02×25（x=551, y=85）；字号 11px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(255, 255, 255)；内距 0px 6px；间距 4px（第二实例同规格） | main-v2 L736–738 | 存在 | sql-workspace-tab.tsx L650–658；style.css L354 | 同上，宽度 120–160 |
| R-M21 | 执行耗时 + 停止按钮 | 76.13×25（x=1070.88, y=85）；字号 11px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px；间距 6px | main-v2 L739–742 | 位置不同（停止=运行按钮切换文案 L180，无独立停止图标；耗时随工具栏尾部） | sql-run-workspace.tsx L162，L180 | 执行中按钮文案为「停止」且可点击；耗时只在有结果时出现 |
| R-M22 | SQL 编辑器（行号 + 代码） | 924×252（x=231, y=113）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(255, 255, 255)；内距 0px；间距 normal | main-v2 L745–758 | 存在 | editor.tsx；sql-run-workspace.tsx | 行号列宽度、编辑区高度占比 |
| R-M23 | 编辑器查找 / 替换浮层 | 326×76（x=819, y=119）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | main-v2 L760–774 | 存在但形态不同（CodeMirror 内置 search panel，非稿内自绘浮层） | editor.tsx L5，L37（openSearchPanel） | Ctrl+Alt+F 打开面板、命中计数可见 |
| R-M24 | 编辑器 / 结果分隔条 | 924×4（x=231, y=365）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px；间距 normal | main-v2 L777 | 存在 | pane-gutter.tsx PaneGutter；sql-run-workspace.tsx onRatioChange | 拖动 1:1 高度变化 + 松手稳定 |
| R-M25 | 结果头部（页签 + 状态 + 动作） | 924×25（x=231, y=369）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | main-v2 L780–793；CSS L223，--h-rsub=25 | 存在（25px） | query-result-frame.tsx L52；style.css L306 | 头部高度 25±1；页签高度 24 |
| R-M26 | 结果页签（消息 / 摘要 / 结果） | 44×24（x=231, y=369）；字号 12px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px 10px；间距 4px | main-v2 L782–784 | 存在但缺「摘要」页签 | query-result-frame.tsx L53（pane 切换） | 页签文本集合断言 |
| R-M27 | 结果状态 chip（成功 / 失败） | 51×24（x=363, y=369）；字号 12px/normal 400；前景 rgb(62, 112, 86)；底色 rgba(0, 0, 0, 0)；内距 0px 6px；间距 4px | main-v2 L786 | 缺失（只有文本摘要，无状态 chip） | query-result-frame.tsx L75（summary 文本） | DOM 查询 .stat-chip + 截图比对 |
| R-M28 | 结果头部动作（收起 / 复制 / CSV / JSON） | 23×23（x=1055, y=369.5）；字号 13.3333px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px；间距 normal | main-v2 L787–792 | 位置不同（复制/导出在页脚；无「收起结果区」） | sql-workspace-tab.tsx L681 附近 footer actions | 动作按钮所在的 DOM 祖先（head vs foot）断言 |
| R-M29 | 结果网格容器 | 904×257（x=231, y=394）；字号 12px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px；间距 normal | main-v2 L796–822 | 存在 | data-grid.tsx L199–201 表头与列宽把手 | 网格可见区域 + 横向滚动条存在性 |
| R-M30 | 表头单元格 | 36×27（x=231, y=394）；字号 12px/normal 600；前景 rgb(110, 127, 117)；底色 rgb(251, 252, 251)；内距 0px 6px 0px 0px；间距 normal | main-v2 L801–807；CSS L235，--h-rhead=27 | 存在（27px） | style.css 表头 27；data-grid.tsx L199 | th 高度 27 且不因同行按钮折行 |
| R-M31 | 数据单元格 | 36×23（x=231, y=421）；字号 12px/22px 400；前景 rgb(110, 127, 117)；底色 rgb(251, 252, 251)；内距 0px 6px 0px 0px；间距 normal | main-v2 L810–819 | 存在（23px） | style.css 行高 23；data-grid.tsx | td 高度 23±1、长文本截断 |
| R-M32 | 行号列 | 36×27（x=231, y=394）；字号 12px/normal 600；前景 rgb(110, 127, 117)；底色 rgb(251, 252, 251)；内距 0px 6px 0px 0px；间距 normal | main-v2 L803 | 存在 | data-grid.tsx | 行号列宽 36±2、文本右对齐 |
| R-M33 | 单元格状态徽章（已支付 / 待支付 / 已退款） | 38.5×15（x=601, y=426.25）；字号 9.5px/9.5px 600；前景 rgb(62, 112, 86)；底色 rgb(228, 239, 232)；内距 0px 4px；间距 normal | main-v2 L810–819 | 缺失（值按纯文本渲染，无状态→徽章映射） | query-result-grid.tsx 无 badge 分支 | 截图像素比对 + DOM 查询 .db-badge |
| R-M34 | 列宽拖拽把手 | 7×26（x=496, y=394）；字号 12px/normal 600；前景 rgb(89, 106, 97)；底色 color(srgb 0.286275 0.423529 0.364706 / 0.14)；内距 0px；间距 normal | main-v2 L804 | 存在（7px 热区，不是 11px 视觉块） | data-grid.tsx L199–201（列宽把手） | 拖拽 1:1 + 越界停住 + 双击恢复 |
| R-M35 | 网格内查找条 | 924×26（x=231, y=654）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(244, 246, 245)；内距 0px 8px；间距 5px | main-v2 L825–830 | 位置不同（在页脚搜索槽内：输入 150×20、字号 11） | grid-search/bar.tsx L16；style.css L452 | 查找条所在祖先为 foot；输入宽高断言 |
| R-M36 | 字段详情 / 单元格编辑面板 | 924×150（x=231, y=684）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | main-v2 L834–856 | 形态不同（24px 预览条 + 详情抽屉，非 150px 内嵌面板） | cell-detail-viewer.tsx L144；style.css L455（24px） | 预览条高度 24；双击后详情面板可见 |
| R-M37 | 结果页脚（行数 / 维护模式 / 已选列 / 总条数） | 924×24（x=231, y=834）；字号 12px/normal 400；前景 rgb(89, 106, 97)；底色 rgb(251, 252, 251)；内距 0px 8px；间距 8px | main-v2 L858–865 | 存在但缺「已选 N 列 / 共 N 条」 | query-result-frame.tsx L71–75；style.css L327（min-height:24） | 页脚高度 24；文本片段断言 |
| R-M38 | 维护模式开关 | 74×18（x=908.91, y=837.5）；字号 10px/16px 400；前景 rgb(89, 106, 97)；底色 rgb(255, 255, 255)；内距 0px 6px；间距 normal | main-v2 L861 | 存在（对象页）；SQL 页需运行时复核 | sql-workspace-tab.tsx L544 maintenance；object 页脚 | 开关可访问名 + 状态切换后写入禁用 |
| R-M39 | 右栏容器 | 264×775（x=1155, y=83）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | main-v2 L870；CSS L280 | 存在但默认 40px 图标轨（设计为 264px 常驻） | workspace-detail-dock.tsx L9，L23；object-home 对象页为 264 | 右栏宽度 ∈ {40,264}；展开按钮可点 |
| R-M40 | 右栏头部（名称 / 类型 / 收起 / 更多） | 263×28（x=1156, y=83）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px 6px 0px 9px；间距 5px | main-v2 L871–876；CSS L280（height:28） | 存在（展开态）；收起态无头部 | object-detail-pane.tsx L129（收起）、L141 起（事实区） | 头部高度 28、按钮 22px 命中区 |
| R-M41 | 右栏分段（对象 / 字段 / AI） | 263×24（x=1156, y=111）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px；间距 normal | main-v2 L877–881 | 存在（展开态） | object-detail-pane.tsx L16 tabs | 页签文本集合 + 选中态 |
| R-M42 | 右栏概况（kv 行） | 263×21（x=1156, y=159）；字号 11px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px 9px；间距 6px | main-v2 L883–889 | 存在但形态不同（dl/dt/dd 定义列表，64px 标签列） | object-detail-pane.tsx L148–155；style.css L615–619 | 标签列宽 64±2、dd 不换行溢出 |
| R-M43 | 右栏字段列表 | 263×20（x=1156, y=305）；字号 11px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px 9px；间距 5px | main-v2 L891–899 | 存在 | field-detail-pane.tsx | 字段行高、名称/类型对齐 |
| R-M44 | 右栏索引 chips | 60.97×17（x=1165, y=487）；字号 9.5px/normal 400；前景 rgb(89, 106, 97)；底色 rgb(255, 255, 255)；内距 0px 4px；间距 3px | main-v2 L901–906 | 缺失（索引未以 chips 呈现） | object-detail-pane.tsx 仅对象事实与字段 | DOM 查询索引区域 |
| R-M45 | 状态栏 | 1398×21（x=21, y=858）；字号 12px/normal 400；前景 rgb(89, 106, 97)；底色 rgb(238, 242, 240)；内距 0px 9px；间距 10px | main-v2 L912–919；CSS L324，--h-status=21 | 存在但仅 2 段、高度 28px（设计 21px、4 段） | source-workspace.tsx L113；style.css L424 | 状态栏高度 21±1；分组数 4；right 段存在 |
| R-M46 | 工作区 toast | 设计稿未定义（见证据列） | 设计稿未定义（A–J 对照板无 toast） | 存在，但为单条 absolute top:16px、z-index:60，覆盖内容上层 | database-workspace.tsx L74–83；style.css L121–122 | toast 矩形与工具栏/页签/按钮矩形求交 |
| R-M47 | 结果 0 行空态 | 设计稿未定义（见证据列） | 设计稿未定义 | 缺失（0 行仍渲染表头，页脚显示「0 行 · N ms」） | query-result-frame.tsx L68；sql-workspace-tab.tsx L681，L703 | 返回 0 行后网格 body 内可见元素数与文案 |
| R-M48 | 查询报错态 | 设计稿未定义（见证据列） | 设计稿未定义 | 存在但为裸 `<pre>` 文本，无错误色/标题/重试 | sql-workspace-tab.tsx L698，L739（.db-cell-detail） | 错误场景截图像素 + 容器 class 断言 |
| R-M49 | 执行中 / 加载态 | 设计稿未定义（见证据列） | 设计稿未定义 | 存在（状态文本「正在执行…」，无骨架/进度条） | sql-workspace-tab.tsx L681 | 执行中截图 + role=status 文本 |

## 4. 窄稿区域（1024）

| 编号 | 区域 | 设计稿取值 | 设计稿证据 | 当前实现状态 | 实现证据 | 判定方式 |
| --- | --- | --- | --- | --- | --- | --- |
| R-N01 | 窄稿应用顶栏 | 1024×34（x=0, y=0）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px 8px；间距 7px | narrow-v2 L55；--h-app=34 (L21) | 缺失（宿主域） | 同 R-M01 | 截图顶部 0–34px 比对 |
| R-N02 | 窄稿页签条 | 1024×26（x=0, y=34）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px；间距 normal | narrow-v2 L75；--h-strip=26 (L21) | 存在（26px） | style.css L77 | 高度 + 页签可滚动 |
| R-N03 | 窄稿左栏（抽屉） | 176×687（x=0, y=60）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px；间距 normal | narrow-v2 L92（width:176） | 存在（≤1024 为 176，<640 转 280 抽屉） | workbench-shell.tsx L67–76，L185 | 宽度 176/280；抽屉开合后焦点回归 |
| R-N04 | 窄稿命令条与控件 | 808×28（x=176, y=60）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgba(0, 0, 0, 0)；内距 0px 6px；间距 4px | narrow-v2 L119–132；--h-ctl=24 (L21) | 存在（控件 24px；≤1441 媒体查询 24px） | style.css L1441（--db-control-height:24px） | 控件高度 24、命令条单行 |
| R-N05 | 窄稿结果头 | 808×25（x=176, y=278）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | narrow-v2 L158（height:25） | 存在（25px） | style.css L306 | 头部高度 + 页签 24 |
| R-N06 | 窄稿结果页签 | 38×24（x=176, y=278）；字号 11px/normal 400；前景 rgb(89, 106, 97)；底色 rgba(0, 0, 0, 0)；内距 0px 8px；间距 3px | narrow-v2 L158 起；字号 11 | 存在（字号 12，未随窄稿降到 11） | style.css L308（font-size:12px） | 字号与高度断言 |
| R-N07 | 窄稿表头 | 26×27（x=176, y=303）；字号 10px/normal 600；前景 rgb(110, 127, 117)；底色 rgb(251, 252, 251)；内距 0px 5px 0px 0px；间距 normal | narrow-v2 L169（27 / 字号 10） | 存在（27 / 12px） | style.css 表头 27，字号 12 | 高度 + 字号比对 |
| R-N08 | 窄稿数据行 | 26×23（x=176, y=330）；字号 10px/22px 400；前景 rgb(110, 127, 117)；底色 rgb(251, 252, 251)；内距 0px 5px 0px 0px；间距 normal | narrow-v2 L174 附近（23 / 字号 10） | 存在（23 / 12px） | style.css 行高 23 | 高度 + 字号比对 |
| R-N09 | 窄稿结果页脚 | 808×24（x=176, y=723）；字号 10px/normal 400；前景 rgb(89, 106, 97)；底色 rgb(251, 252, 251)；内距 0px 6px；间距 6px | narrow-v2 L183（24，nowrap） | 存在（min-height:24，允许 wrap） | style.css L327 | 高度 24±2、不出现孤儿按钮 |
| R-N10 | 窄稿右栏图标轨 | 40×687（x=984, y=60）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 5px 0px；间距 3px | narrow-v2 L210（width:40） | 存在（默认 40；对象页无 dock） | workspace-detail-dock.tsx L23 | 宽度 40；图标 27px 命中区 |
| R-N11 | 窄稿状态栏 | 1024×21（x=0, y=747）；字号 10px/normal 400；前景 rgb(89, 106, 97)；底色 rgb(238, 242, 240)；内距 0px 8px；间距 8px | narrow-v2 L216（21 / 字号 10） | 存在但 28 / 字号 12 | style.css L424，L1344–1346 | 高度与字号断言 |
| R-N12 | 窄稿网格内查找条 | 808×26（x=176, y=547）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(244, 246, 245)；内距 0px 6px；间距 4px | narrow-v2 L237（26px 独立行） | 位置不同（页脚槽内 20px 输入） | style.css L452 | 查找元素祖先 + 高度 |
| R-N13 | 窄稿字段详情面板 | 808×150（x=176, y=573）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | narrow-v2 L257（150px 高） | 存在但为 24px 预览条 + 抽屉 | style.css L455 | 高度 + 抽屉遮挡检查 |
| R-N14 | 窄稿库/表选项浮层 | 设计稿未定义/未放置该元素 | narrow-v2 L200（width:238；页面未放置实例） | 存在（db-search-select 菜单，宽度随内容） | search-select 组件 | 菜单宽度、是否越出右边界 |

## 5. 状态对照板（A–J）

| 编号 | 区域 | 设计稿取值 | 设计稿证据 | 当前实现状态 | 实现证据 | 判定方式 |
| --- | --- | --- | --- | --- | --- | --- |
| R-B01 | A 板 · 详情收起态（24px 预览条） | 674×24（x=30, y=1078）；字号 12px/normal 400；前景 rgb(89, 106, 97)；底色 rgb(251, 252, 251)；内距 0px 8px；间距 6px | main-v2 L928–955（预览条 L941–945） | 存在（.db-cell-preview-bar 24px） | style.css L455；cell-detail-viewer.tsx L144 | 预览条高度 24 + 双击打开详情 |
| R-B02 | B 板 · 不可编辑（先给原因后禁用） | 674×22（x=736, y=984）；字号 12px/normal 400；前景 rgb(134, 99, 41)；底色 rgb(244, 237, 221)；内距 0px 8px；间距 5px | main-v2 L956–976 | 未证实（cell-detail-viewer.tsx 内未检索到只读原因文案） | cell-detail-viewer.tsx 全文检索无「只读/不可编辑」 | 构造只读结果，断言存在原因文本且输入禁用 |
| R-B03 | C 板 · 库 / 表结构选项菜单 | 186×91（x=31, y=1255）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | main-v2 L977–1006 | 存在（db-search-select 下拉） | search-select 组件；style.css L353–354 | 菜单可见、选项不截断、宽度不越界 |
| R-B04 | D 板 · 表结构面板（340 / 最小 180） | 340×218.5（x=735, y=1222）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | main-v2 L1007–1030 | 存在（PANE_DEFAULT=340，PANE_MIN=180） | table-structure-pane.tsx L8–9，L38–40 | 宽度 340、拖拽下限 180、关闭即收起 |
| R-B05 | E 板 · 数据源类型与连接文件夹 | 692×26（x=21, y=924）；字号 11px/normal 700；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px 8px；间距 7px | main-v2 L1031–1047（卡片为示意，未标注尺寸） | 存在（连接文件夹与 6 类数据源） | connection-form.tsx；connection-tree-branch.tsx | 六类数据源图标与文件夹节点可见 |
| R-B06 | F 板 · 面板收起 / 保留上次结果图标语义 | 692×26（x=21, y=924）；字号 11px/normal 700；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px 8px；间距 7px | main-v2 L1048–1060 | 存在（UI 折叠与「保留上次结果」为两个独立图标） | workbench-shell.tsx L73；sql-workspace-tab.tsx L644 | 两个按钮可访问名不同、图标不复用 |
| R-B07 | G 板 · AI 记录（新增需求） | 692×26（x=21, y=924）；字号 11px/normal 700；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px 8px；间距 7px | main-v2 L1061–1139 | 存在但位置不同（AI 执行记录在查询页/AI 抽屉，不在左树同级） | ai-executions.tsx L232；queries-page.tsx | 左树同级节点存在性断言 |
| R-B08 | H 板 · 结果页签右键关闭（新增需求） | 152×72（x=403.77, y=2178.89）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 2px 0px；间距 normal | main-v2 L1140–1174 | 缺失（结果页签无右键菜单） | workspace-tabs.tsx 仅关闭按钮；结果页签无 onContextMenu | 右键结果页签后菜单可见性 |
| R-B09 | I 板 · 编辑器查找浮层 + 网格查找条 | 326×76（x=819, y=119）；字号 16px/normal 400；前景 rgb(38, 53, 47)；底色 rgb(251, 252, 251)；内距 0px；间距 normal | main-v2 L1175–1230 | 存在但形态不同（见 R-M23 / R-M35） | editor.tsx L5；grid-search/bar.tsx L16 | 打开浮层/查找条后命中计数只在查找条出现 |
| R-B10 | J 板 · 摘要页签（新增需求） | 692×26（x=21, y=924）；字号 11px/normal 700；前景 rgb(38, 53, 47)；底色 rgb(238, 242, 240)；内距 0px 8px；间距 7px | main-v2 L1231 起 | 缺失（无摘要页签） | query-result-frame.tsx L53 仅结果/消息 | 页签文本集合断言 |

## 6. 使用方式

1. 每个区域编号是后续整页基线与层叠断言的唯一主键，报告、断言失败信息都必须带编号。
2. 设计稿取值列若为「设计稿未定义」，不得在验收中设阈值；只能记录实现现状并单独提出设计补稿需求。
3. 「当前实现状态」只描述**是否存在/是否在同一位置**，不下好坏判断；好坏由 `05-baseline-source-rules.md` 的取值规则约束。
4. 新增区域必须先在此登记编号，再写入断言脚本，避免出现无编号的隐式验收。

## 7. 本轮补充区域（网格内部与常被漏检的控件）

> 来源：用户 2026-11-14 的真实 1024 截图与反馈。此前清单只登记"块级区域"，漏掉了网格内部线、拖拽手柄这类**小尺寸但有交互语义**的控件。
> 每项按「存在性 + 几何 + 行为」三项分别判定，任一项未过即整体未验收。行为编号引用 `06-interaction-acceptance.md`。

| 编号 | 区域 | 设计稿取值 | 设计稿证据 | 存在性 | 几何 | 行为 | 实现证据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R-M50 | 结果网格内部横/竖线 | 横线：`td` `border-bottom:1px solid --db-line`，`th` `border-bottom:1px solid --db-line-strong`；竖线仅行号列 `border-right:1px`；列间竖线由 grips 提供 | main-v2 L234–239；narrow-v2 L169–172 | 存在（横线） | 横线 1px，色 `--db-line:#DCE4DF`；表头下缘 `--db-line-strong:#C3CFC8` | 不适用（纯视觉） | style.css L100–104；**L882 显式 `border-right:0` 取消单元格竖线**（与设计一致，设计本身也无单元格竖线） |
| R-M51 | 结果网格列宽拖拽手柄 | `.col-grip`：7px 热区、`cursor:col-resize`、`::after` 1px 指示线、拖拽态 2px accent；`role="separator"`、`aria-label="调整 X 列宽"`、双击恢复自适应 | main-v2 L259–262、L804；narrow-v2 L190–193 | **缺失**（结果网格无独立手柄） | — | IA-05/IA-07 未通过 | style.css L100 仅用原生 `resize:horizontal`（无 7px 热区、无指示线、无 aria） |
| R-M51a | 对象/草稿网格列宽手柄 | 同上 | 同上 | 存在 | 7px 宽，左手柄 `border-left` 1px | IA-06/IA-07 待复现 | data-grid.tsx L202–205；style.css L598 |
| R-M52 | 结果「成功」chip | `.stat-chip`：`font-size:12px`、色 `--db-ok`、`padding:0 6px`、✓ 图标 | main-v2 L232、L786 | 存在 | 文字 + 12px 图标，位于结果页签右侧 | 不适用（状态展示） | sql-workspace-tab.tsx L674（`.db-query-result-status`）；style.css L1457 |
| R-M53 | 0 行空态操作 | **设计稿未定义** | 无（main/narrow 均未放置 0 行态） | 存在（实测 S2：表头保留 + "没有返回行。" + "重新执行" 按钮） | 垂直居中于网格 body，不占表头高度；页脚 "0 行 · 12 ms" | S2-EMPTY：点击重试需真实重跑（待补 IA） | data-grid.tsx L251–254（`.db-grid-empty` / `.db-grid-empty-retry`）；实测见 `artifacts/ui/whole-page/s2-empty/` |
| R-M54 | 右侧 dock 40 轨 | `.rail`：40px 宽、`border-left:1px`、图标 27×27、`rail-sep` 20×1 | narrow-v2 L210–214 | 存在 | **异常**：1024 真机右边缘被裁切，`rail.right > viewport.right` | IA-17：点图标展开 264 / 再点收起 40 | workspace-detail-dock.tsx L29；style.css L603–608；用户截图 2026-11-14 |

补充判定说明：

- R-M50 的"竖线"此前被误认为缺失。核对设计稿后确认：设计本身只给行号列竖线，列间视觉分隔由 `.col-grip` 的 1px 指示线承担；实现把 `border-right` 关掉是**正确**的，真正缺的是 R-M51 的手柄。
- R-M54 属几何异常，不是"缺失"；断言用 `rail.right <= viewport.right` + `rail.width === 40`。

## 8. 待我们定标准的空白区（设计稿未定义）

> 以下 4 项在设计稿里根本没有画。**不得拿设计稿当依据审判实现**，也不得因为"设计稿没有"就默认实现正确。
> 这里写建议准则，供后续写入规范；在准则定稿前，验收只记录现状，不设通过/失败阈值。

### 8.1 toast（R-M46）

- 位置：从顶部居中改为**底部居中**或**右下角**，避开命令条、页签条、结果页签与工具栏；与这些区域矩形相交面积必须为 0（即 LA-02 的目标）。
- 尺寸：单行高 32–36px，最大宽 520px；多条同时出现时纵向堆叠、间距 8px，最多 3 条。
- 层级：高于正文与浮层，低于模态遮罩之上的对话框主体；不得遮挡对话框主按钮。
- 时限：成功 3s、信息 4s、错误 8s 或手动关闭；错误 toast 常驻到用户处理。
- 内容：首行结论 + 次行可展开详情；禁止直接打印连接串、密码、PII。
- 行为：`Esc` 关闭最上层；`role="status"` / `role="alert"` 区分信息与错误。

### 8.2 0 行空态（R-M47）

- 结构：结论（"没有返回行"）+ 原因（可选）+ 主操作（重新执行 / 修改查询）+ 次操作（复制 SQL）。
- 位置：垂直居中于**网格 body**，表头保留；不改变结果页脚高度。
- 样式：`--db-muted` 文案、主操作按钮用次级按钮样式（不是裸文本链接）；图标 20–24px。
- 禁止：把空态画成一行普通文本；禁止在空态里显示"0 行 · 23 ms"之外的误导性统计。

### 8.3 报错态（R-M48）

- 结构：错误标题（一句话）+ 错误码/阶段 + 可滚动详情 + 重试/复制错误。
- 颜色：标题用 `--db-error`，详情用等宽字体 `--db-muted`；禁止整块红底。
- 安全：错误详情需过滤连接串、令牌、内网 IP；展示前走脱敏。
- 行为：重试按钮必须真实重跑同一请求；失败路径必须有独立用例（不能只测 Happy Path）。

### 8.4 加载态（R-M49）

- 首屏：骨架屏优先于转圈；骨架数量与目标表列数一致。
- 增量：执行中显示"正在执行…"+ 可取消入口；超过 300ms 才显示，避免闪烁。
- 分页/查找：局部 loading 不得遮挡表头与查找框。
- 无障碍：`role="status"` + `aria-live="polite"`；禁止只靠动画表达状态。

### 8.5 定稿前的最小验收口径

| 项目 | 现在怎么验 | 定稿后怎么验 |
| --- | --- | --- |
| toast | 只测几何不相交 + 可关闭 | 位置/时长/堆叠/脱敏四类断言 |
| 0 行 | 只截图 | 结构 + 主操作可点 + 表头保留 |
| 报错 | 只截图 | 结构 + 脱敏 + 重试真实生效 |
| 加载 | 只截图 | 骨架数量 + 300ms 延迟 + 可取消 |

### 8.6 实测现状（S1–S6 场景矩阵，2026-11-14）

以下只记录"实现当前长什么样"，供写规范时对齐事实；**不据此判通过/失败**。

| 空白区 | 实测现状 | 截图证据 |
| --- | --- | --- |
| toast（R-M46） | 顶部居中；1024 档实测 toast 与命令条矩形相交 7840px²、1440 档按区实测 8430px²（LA-02 fail，判据 `≤1px²`；两档各自成立，不跨视口比大小） | `artifacts/ui/whole-page/s6-toast/` |
| 0 行（R-M47） | **已有结构**：表头保留 + 居中"没有返回行。"+ "重新执行"按钮 + 页脚 `0 行 · 12 ms`；仅 1 个主操作、无次操作 | `artifacts/ui/whole-page/s2-empty/` |
| 报错（R-M48） | **已有结构**：结果区回执卡"1 · 失败" + SQL 原文 + 错误文案 + "仅重试此条"；无错误码分栏、无脱敏展示 | `artifacts/ui/whole-page/s4-error/` |
| 加载（R-M49） | 执行中：主按钮切换为红色"停止"，结果区 spinner + "执行中…"，页脚"正在执行 1/1"；未使用骨架屏 | `artifacts/ui/whole-page/s5-running/` |

## 9. 按区验收补登记（GA-13 查询页签与知识库）

> 78 条清单里没有查询/知识库的独立区域编号，按 §6 第 4 条「新增区域先登记编号」，本轮补 4 条。
> 设计稿未定义这些区域（属 R-B07 之后的扩展需求），**不设设计阈值**；夹具无法注入工作区会话，四维均记 N/A，须通道 B。

| 编号 | 区域 | 设计稿依据 | 实现入口 | 判定方式 |
| --- | --- | --- | --- | --- |
| R-Q01 | 查询归属分组（当前库 / 未归属） | 设计稿未定义（新增需求） | `sql/connection-tree.tsx` 查询分组；`queries-page.tsx` | 分组标题文本 + 分组内条目数 |
| R-Q02 | 查询列表行（标题 / 版本 / 类型图标 / 双击打开） | 设计稿未定义 | `connection-tree.tsx` L103–107 | 行数、双击后打开对应页签 |
| R-Q03 | 审批横幅（待审 / 已审 / 被驳回） | 设计稿未定义 | 知识库审批链路；`scripts/queries-approval-ui-acceptance.mjs` | 横幅可见性 + 审批状态文案 |
| R-Q04 | 审阅弹窗（差异对比 / 通过 / 驳回） | 设计稿未定义 | 知识库审阅弹窗 | 弹窗打开、差异区可滚动、主按钮可点 |

对应分区：GA-13；对应 IA：IA-13。状态：**N/A（须通道 B）**，见 `08-region-matrix.md` §2、§5。

## 10. 页签条的两份渲染点（GA-03 口径修正）

R-M06–M09（任务页签条）此前被整体记为「宿主渲染 → 四维 N/A」。该结论只对其中一份成立，须拆开：

| 渲染点 | 组件与入口 | DOM | 能否夹具测 | 结论归属 |
| --- | --- | --- | --- | --- |
| 插件侧（source 工作区） | `workspace/parts/layout/workspace-tabs.tsx` 的 `WorkspaceTabs`，由 `source-workspace.tsx` L105 使用 | `.db-task-strip` → `.db-query-tabs[role=tablist]` → `.db-query-tab` / `.db-task-label` / 关闭 `aria-label="关闭页签"` / 脏点 `.db-unsaved-dot` | **能**：夹具 `#tab-probe` 直接挂载该组件 | 计入 GA-03 四维（已 PASS） |
| 宿主侧（SQL 页） | `DatabaseWorkspace → WorkbenchShell` 内**没有** `.db-task-strip`；SQL 页签条由宿主 shell 渲染 | 不在 `DatabaseWorkspace` DOM（LA-01 证实） | 不能 | 通道 B，不计入 GA-03 四维 |

- 两份关系是**同一组件、两个渲染点**，不是两套实现：尺寸/配色/行为都以 `WorkspaceTabs` 的同一份 CSS 与同一份事件处理为准。
- 因此 GA-03 的判定口径改为：插件侧可测项按夹具结论；宿主侧仅登记「是否与插件侧一致」，不一致时记通道 B 缺口，不得反过来把插件侧判成 N/A。
- 实测（1440×900 档，`style.css` MD5 `d3d96ad…`）：页签条 26 满高、页签 26、关闭位视觉 20、脏点 5、激活点击、关闭 −1、悬停显现、ArrowRight 切换，四维 PASS。

