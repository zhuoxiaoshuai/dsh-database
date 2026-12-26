# 弹窗系统重构方案（2026-12-21）

> 状态：**设计待确认，产品代码未改**。设计稿见 `design/mockup-2026-12-21/dialogs-unified-v2.html`（截图在 `design/mockup-2026-12-21/shots/`）。
> 范围：全项目模态弹窗（`DialogFrame` 及两个自建 modal）+ 锚定浮层（菜单 / 下拉 / 帮助气泡）；**连接弹窗（`.db-connection-dialog`）锁定在外，零改动**。

## 1. 结论

现在“丑、挤”不是某几个弹窗的问题，而是**每个弹窗都在重写自己那套头、宽、字号和底栏**：

- 标题栏 44 / 56 / 60 / 64 四种高度、14 / 15 / 16 三种标题字号；
- 宽度 9 档（400 / 500 / 600 / 680 / 860 / 880 / 900 / 980 / 1160），其中 1160 还是自建 portal 壳；
- 弹窗里混着 10 / 10.5 / 11 / 11.5 / 12 / 12.5 / 15 / 16px 字号，与全项目“12px + 400/700”口径冲突；
- 说明文字塞进标题栏 `context`（被截断、hover 才可见），合并弹窗把标题栏从 31 撑到 39～57；
- 正文“盒中盒再套 details”，页脚堆状态、下拉、提示和 4+ 个按钮，取消/主操作左右顺序不固定。

重构**不换品牌色与主题 token、不做视觉换皮**，只做四件事：

1. **一套壳**：44 头 / 42 脚 / 20 内距 / 唯一滚动区，所有通用弹窗同一尺寸；
2. **四档宽**：400 confirm / 600 form / 880 wide / 1040 xl（连接弹窗并入 600，不再有第 5 个宽度）；
3. **内容降密**：说明搬出 chrome（进正文身份行、正文首行或右上角 `?` 帮助），盒中盒改发丝分隔列表，字号统一 12px；
4. **页脚收口**：左侧最多一句状态，右侧 ≤ 3 个按钮，主操作永远在最右，分支动作收进 `更多 ▾`，统一走 `Button`。

之前已经裁过的问题（连接弹窗 §0 六条、通用 44/42、圆角 6/8/10、只用 400/700、可见字 ≥ 12px 等）全部列为不可回退项，见 §9。

## 2. 现状诊断（证据）

| # | 问题 | 证据 |
| --- | --- | --- |
| 1 | 弹窗头四种高度、三种标题字号 | `style.css:195` 通用 44/14px；`style.css:5102-5104` 变更对比 56/16px；`style.css:5242-5244` 删表 60/15px；`style.css:5274-5277` 表结构编辑器 64/15px 且无底线、带 32px 图标块 |
| 2 | `context` 挤在标题行里承担说明 | `dialog-frame.tsx:57` + `style.css:210-212`（`.db-dialog-heading > div{display:flex;align-items:baseline}`），长句被省略号截断，只剩 hover；`merge-panel.tsx:387` 把整句操作说明放 context，GA-12 审计记录了 640 宽下标题栏 31→57 |
| 3 | 宽度没有阶梯，还有第二个 modal 实现 | `style.css:199-203`、`1008`、`5241`、`5273`、`5100`（`save-review-panel.tsx` 自建 portal：1160 宽、56 头、34 高按钮、14 圆角、独立阴影） |
| 4 | 字号与密度漂移 | `style.css:5258` / `5266-5270` / `5283-5293` / `5352-5380`：10.5、11、11.5、12.5、15、16px；表头 28 高 11px、表名输入 30 高、`db-structure-row-tags` 11px、`db-structure-order` 10px |
| 5 | 盒中盒 + details 多层嵌套 | `table-structure-editor.tsx:597-618` 预览每项一张卡片再放 SQL 盒与 details；`merge-panel.tsx:459-526` 三栏里再套块、文本框、底部结构差异、多个 details |
| 6 | 页脚变成第二内容区，按钮三套并存 | `merge-panel.tsx:388-404` 页脚同时有计数、`details` 下拉“不合并”、等值提示、保存、取消、撤销；“已解决 x/y”在页脚、列头、工具条出现 3 处；按钮混用 `.db-btn` / `<Button>` / `.db-sql-toolbar-btn` / `.db-text-button`；`redis/overview.tsx:762-770`、`save-review-panel.tsx:491-500` 取消与主操作左右不固定 |
| 7 | 旧新两套表结构入口 | `structure-form.tsx` 仍由 `sql/workspace-bindings.tsx:307` 接入；`object-home.tsx` 用新的 `TableStructureEditor`。**这是行为分叉，不是样式问题**，单列待确认（§11） |
| 8 | 非模态浮层各自为政 | 菜单已统一（`style.css:5419-5485`：10 圆角 / 4 内距 / 28 行 / `shadow-menu`），但 `search-select` 行高 32（`style.css:466-495`）、schema/table picker 23、模板选择 22；`conn-preview` 252 宽 / 内距 9 10 8（`style.css:2944-2952`）、`knowledge-pop` 各自一套（`style.css:3503-3518`） |

## 3. 边界与原则

- **不改**：品牌色、主题 token 名称、连接弹窗（`docs/connection-form-spec.md` 与根 `AGENTS.md` §0）、`DialogFrame` 的 portal / 焦点陷阱 / `calc(100dvh - 24px)` 约束、组件行为契约。
- **只改**：通用弹窗壳的尺寸与间距、各弹窗自己的头/脚覆写与内联字号、说明与动作的摆放位置。
- **验收底线**：既有验收脚本能更新断言适配新数值，但“连接弹窗宽 600（§8.1 收敛）/ 44·46 / 12 列 span N / 物理隔离”和“通用 44/42、唯一滚动区、焦点不丢”的语义不许放宽。

## 4. 四组数值

### 4.1 壳

| 部位 | 数值 | 说明 |
| --- | --- | --- |
| 标题栏 | 44 高，padding 0 20，无底线 | 只放「标题 14/700 + 18 高中性灰徽章 + 26×26 关闭」；标题单行省略，`title` 补全 |
| 正文 | padding 20，唯一滚动区 | 正文 / 标签 / 说明 / 表格一律 12px（行高 1.5，代码 1.6） |
| 底栏 | 42 高，padding 0 20，`border-top` | 左一句状态，右 ≤ 3 键；按钮 26 高、圆角 6 |
| 圆角 | 弹窗 10 / 控件 6 / 容器 8 | 沿用既有口径 |
| 间距阶梯 | 4 · 8 · 12 · 16 · 20 · 24 | 不再出现 6 / 10 / 14 等散值 |
| 最大高度 | `calc(100dvh - 24px)` | 顶边固定，展开只向下延伸，正文内部滚 |

> 现网通用 `.db-dialog` 正文是 13px（`style.css:196`），本方案提案统一到 12px，落地时按提案改。

### 4.2 宽度四档

| 档位 | 宽 | 用途 | 归并自 |
| --- | --- | --- | --- |
| `confirm` | 400 | 确认框、单一高危输入 | 400 |
| `form`（默认） | 600 | 绝大多数表单与轻量确认 | 600、500（删表）、680（通用表单与连接弹窗都收回到 600，不再有第 5 个宽度） |
| `wide` | 880 | 宽表、Nacos 变更预览、CSV 导入 | 880、900、860（连接 picker 状态除外） |
| `xl` | 1040 | 编辑 / 多栏对照：表结构编辑器、合并经验、变更对比 | 980、900（合并）、1160（变更对比） |

### 4.3 字重与颜色角色

- 字重只用 400 / 700，`font-synthesis: none`。
- 标题 14/700/20；正文 12/400/18；区块标题 12/700/18；代码 12 mono/1.6。
- `accent`＝主按钮、当前页签、焦点环、选中项；`danger`＝不可逆动作、错误、删除标记；`warn`＝修改标记、风险提示；`ok`＝成功、新增（弱）；徽章默认中性灰，只有 PROD 用 warn 色。

## 5. 弹窗骨架

```
┌ dlg (radius 10, max-h calc(100dvh - 24px)) ─────────────────┐
│ head (44)   [标题 14/700] [徽章 18]                    [×] │  无底线、不放说明、不放图标块
├─────────────────────────────────────────────────────────────┤
│ body (padding 20, overflow-y auto)                          │
│   .db-dialog-meta   连接 · 库.表 · 方言（12 muted，一行省略） │  身份行：只写“是谁”，不写操作说明
│   .db-dialog-note   （可选）一句后果 / 风险提示               │
│   … 内容（列表 / 表格 / 表单 / 代码）                          │
├─────────────────────────────────────────────────────────────┤
│ foot (42)  [一句状态]                 [取消] [更多 ▾] [主操作] │
└─────────────────────────────────────────────────────────────┘
```

对 `DialogFrame`（`src/client/workspace/parts/overlay/dialog-frame.tsx`）的接口变更：

- 新增 `meta?: ReactNode` 渲染到正文第一行；原 `context` 不再进标题栏，由各调用方把必要信息迁到 `meta` 或正文首行。
- `size` 收为 `'confirm' | 'form' | 'wide' | 'xl'`（旧值在 STEP1 内做一次映射后删除，不留长期别名）。
- `lead` 保留为正文首行提示（样式同 `.db-dialog-note`）；`icon` / `iconTone` 仅服务确认框语义，不再渲染 32×32 图标块。
- 标题栏里的返回箭头只保留在连接弹窗类型选择页。

## 6. 内容积木（6 个新通用类）

| 类名 | 职责 | 规则 |
| --- | --- | --- |
| `.db-dialog-meta` | 身份行 | 正文第一行，12 muted，一行省略；`连接 · 库.表 · 方言` |
| `.db-dialog-note` | 一句提示 | 正文 muted；风险用 2px 左线 + 浅底，不再整块大色块 |
| `.db-dialog-code` | 代码 / SQL 盒 | caption + 12 mono，一层 1px 边框，底色 `--db-code-bg` |
| `.db-dialog-list` | 发丝分隔列表 | 一个容器 + 行间 1px 线，不再逐项卡片 |
| `.db-dialog-tabs` | 36 高下划线页签 | 挂在正文顶行，不是第二个标题栏；右侧可放行内动作（如「新增字段」） |
| `.db-dialog-form-grid` | 两列表单栅格 | 两列 / 16 gap / 标签 12 muted + 4 gap / 宽字段 span 2 |

> 通用样式**不碰 `.db-form-grid`**（连接弹窗 12 列模型），两组类名前缀保持隔离。

## 7. 页脚规则

1. 左侧最多一句状态 / 计数（如「2 项待变更」「Ctrl+Enter 保存」），状态不再在正文或列头重复。
2. 右侧 ≤ 3 个按钮；顺序固定：`[取消] [次动作 / 更多 ▾] [主操作]`，取消在左，主操作在最右。
3. 不可逆动作才用实心红（`danger`），确认框默认焦点仍落「取消」。
4. 第 4 条以上的分支动作收进 `更多 ▾` 菜单；**不允许把 `details` 当下拉用**。
5. 按钮统一走 `Button` 组件（`variant: secondary / primary / danger / ghost`），不再混用 `.db-btn`、`.db-sql-toolbar-btn`、`.db-text-button`。
6. 辅助操作（需下载 DDL 与其他选项）放到页脚上方（必填确认项）或 `更多 ▾`；辅助入口放脚部上方时以次要链接呈现，不占主栏。

## 8. 六个代表弹窗改法

| 代表稿 | 现状问题 | 改法 | 必须保留的行为 |
| --- | --- | --- | --- |
| ① 新建表（1040） | 64 头 + 32 图标块、无底线；表头 11px/28 高、输入 30 高、字号 10.5–11px 混排；tabs 下再挂一条工具条 | 表名作为行内字段（`表名 · 必填`）；页签挂正文顶行，右侧「新增字段」；表格回到 12px / 表头 30 / 行 34；页脚「3 项待新增」+ 取消 + 预览建表语句 | 字段/索引/约束/注释四页签、校验、SQL 预览语义 |
| ② 维护表结构·预览（1040） | 每项一张卡片再套 SQL 盒与 details；12.5px 警告、整块色底 | 单容器 + 发丝分隔列表，每项一行「徽章 + 对象名 + 一句变化摘要」+ 一行 SQL；必要提示只留一句 12 muted；下载 DDL、查看修改前字段进页脚上方次要链接 | 逐项展示、执行顺序、首个失败即停止语义 |
| ③ 删除表确认（600） | 60 头 / 15px 标题、32 图标块、风险/代码/输入三块堆叠、页脚再写一遍“危险操作·不可撤销” | 去图标块；风险一句加粗 + 2px 红左线；`将执行` 代码盒 + 输入表名确认；页脚仅取消 / 删除表（未满足条件时禁用，不重复警告） | 输入表名才能删除、默认焦点取消 |
| ④ 合并经验（1040） | xwide 900；context 撑高标题栏；三栏再套块与 details；页脚 6 项，“已解决 x/y”重复 3 处 | 说明进右上角 `?` 帮助气泡；工具条只出现一次「已解决 2/3」+ 上一处/下一处；三栏发丝分隔、左右来源浅一档底、相同行折叠为中句「相同 6 行」；页脚「Ctrl+Enter 保存」+ 其他保存方式 ▾ + 取消 + 保存合并结果 | 三栏对照、采用/排除、上下跳冲突、快捷键、保存前确认 |
| ⑤ 变更对比（1040） | 自建 1160 modal：56 头 / 16 标题 / 34 按钮 / 14 圆角 / 独立阴影 | 直接挂 `DialogFrame size="xl"`：44 头、14 标题、42 脚、26 按钮、10 圆角；筛选收进顶行页签，还原所选放同排右侧；底栏只留警告与两键 | 表格内编辑、图标化还原、点确认前提交编辑、缺主键不提交等 12-20 已定交互 |
| ⑥ 简单表单（600）/ 确认框（400）+ 深色 | 6 种 label 写法、30 高输入、32×32 图标块、三套按钮 | 表单只有一种写法：12 muted 标签 + 4 gap + 26 控件，必填标「· 必填」；确认框 400，标题即问题、正文一句话说清影响、danger 实心红；深色只换一组 CSS 变量 | 默认焦点取消、危险实心红、深色 token 随主题实时切换 |

### 8.1 多输入框表单：以「新建 MySQL 连接」为例（v4 收敛版：宽 600，并入 form 档）— 仅作基线，版式已被 §8.2 v5 取代

设计板 `07` 节五个稿件（默认 / 填完测试成功 / 编辑+展开高级设置 / 深色失败 / 窄屏 430）全部沿用连接弹窗的锁定结构：**宽 600、圆角 12、头 44、脚 46、12 列 span 唯一列模型、单卡语义、单折叠、导入命令置顶、必填优先、端点 6/2/4、认证 6/6、标签行 18px、`.db-connection-dialog` 物理隔离、§0 六条、控件边界对比度 ≥3:1**。弹窗宽度由 v3 的 680 收到 600，与全局 `form` 档统一，取消第 5 个宽度例外。

三轮反馈（v1 灰底卡中卡 → “不显得高级”；v2 去卡中卡 + 灰底命令条 → “还是混乱、不整齐”；v3 减层级 + 对齐后 → “是不是有点太宽了”，要求多视角专业碰撞）后，v4 = **v3 秩序版全部保留 + 宽 600**。

**v3 秩序版保留项（不动）**：去掉「连接信息」二级标题和灰底命令条；「导入命令」为卡内第一行无底色命令行；标签 ink2、只标「· 可选」；控件 32 / 圆角 8 / 内距 12；边线浅 #8493A5 / 深 #6E7B8A；正文左右 24（上 12 / 下 14）；列距行距 16；38px 扁平翻折行；安静底栏（1px 顶线，测试连接 / 取消文字按钮，主按钮 30 高，左右对齐 24）；权限短标签（文案口径待确认）。

**多视角碰撞（4 视角 × 3 轮：独立提案 → 实测反驳 → 收敛签核）**

| 轮次 | UX / 交互 | 视觉设计 | 前端 / 可访问性 | 数据库使用者 / 业务 | 结果 |
| --- | --- | --- | --- | --- | --- |
| R1 提案 | 560（540–600） | 580（560–600） | 600（580–620） | 600（580–620） | 4 视角一致：680 过宽 |
| R2 反驳 | 改票 600（580–600） | 守 580，接受 600 | 守 600 | 守 600 | 560/520/540 全票否决；600 得 3 票 |
| R3 签核 | 同意（条件：span6 文本 ≥220、端口文本 ≥46） | 有条件同意（控件内距 12 显式保留；复用全局 600，不写专属宽度） | 有条件同意（逐方言复测；同步 spec §10 与验收断言） | 有条件同意（断言 span6 文本 ≥240；长值 title 与报错 user@host 进 spec §4/§9） | **4/4 签核 600** |

**候选宽度实测（1440 视口；v3 间距不变：正文左右 24、列距 16、行距 16；余量 = 输入框可用文本宽 − canvas 量测文案宽）**

| 宽 W | 内容宽 | span6 外/文本 | 端口 span2 外/文本 | 库 span4 外/文本 | 高级 span3 文本 | 库占位（需 120） | 高级「留空匹配所有表」（需 84） | 底栏失败样例（需 516） | 弹窗高 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 520 | 470 | 227 / 201 | 65 / 39 | 146 / 120 | 72 | ±0 临界 | −12 截断 | −36 截断 | 448 |
| 540 | 490 | 237 / 211 | 68 / 42 | 153 / 127 | 77 | +7 | −7 截断 | −16 截断 | 448 |
| 560 | 510 | 247 / 221 | 72 / 46 | 159 / 133 | 82 | +13 | −2 截断 | +4 | 448 |
| 580 | 530 | 257 / 231 | 75 / 49 | 166 / 140 | 87 | +20 | +3 | +24 | 448 |
| **600** | **550** | **267 / 241** | **78 / 52** | **173 / 147** | **92** | **+27** | **+8** | **+44** | **448** |
| 620 | 570 | 277 / 251 | 82 / 56 | 179 / 153 | 97 | +33 | +13 | +64 | 448 |
| 680 | 630 | 307 / 281 | 92 / 66 | 199 / 173 | 112 | +53 | +28 | +124 | 448 |

- 高级 span3 已扣右侧移除按钮 30px；弹窗高不随宽度变化（默认 / 填完 / 深色 448，编辑展开 809，窄屏 430×580，全部无横向滚动、首屏不滚）。
- 其它文案余量（600）：主机占位需 159 → +82；导入命令占位需 271 → +160；端口 3306 需 26 → +26；密码「留空使用已保存密码」需 108 → +133。
- **为什么是 600**：① 520/540 直接截断；560 高级占位 −2 且失败样例仅 +4，580 高级占位仅 +3，都落在字体 / DPR 渲染波动内；600 是能留出干净正余量（+27 / +8 / +44）的最小档位。② 600 正是全局 form 档，取消第 5 个宽度例外，视觉与工程同时少一套分叉。③ 宽高比 680×448=1.52 → 600×448=1.34，760 视口占比 89% → 79%；680 的 span6 文本可用 281 对占位 159 闲置 122px，48 字符 FQDN 在 600（241）与 680（281）都要框内横滚，加宽买不到可见收益。④ 不收列距 / 内距：560/580 下把列距 16→12 或内距 24→20 仅回 +10~11px，且破坏 v3 已确认的呼吸感。

设计板实测（1440 视口，v4）：默认 / 填完 / 深色 600×448，编辑展开 600×809（仅正文滚），窄屏 430×580；端口列 78px（窄屏 90px）≤120；主机左缘 = 连接名称左缘（445/445）、数据库右缘 = 权限右缘（995/995，窄屏 1232/1232）；无横向滚动；默认态 448 高在 760×780 首屏内。

相对 `docs/connection-form-spec.md` §10 的微调（逐项列在设计板 `mysql-diff`，需确认后再同步 spec 与实现）：

| 项 | 现行 §10 | v4 提案 |
| --- | --- | --- |
| 弹窗宽度（新增） | `min(680px, 100%)` | `min(600px, 100%)`，复用全局 form 档 |
| 卡片标题 | 固定显示「连接信息」 | MySQL 不再显示（有 `source.help` 的方言保留标题行挂 `?`） |
| 正文内距 | 14 | 横向 24（上 12 / 下 14） |
| 栅格列距 / 行距 | 12 / 8 | 16 / 16 |
| 控件 / 底栏按钮 | 控件 26（≤1024 24）/ 圆角 6 | 控件 32 / 圆角 8 / 内距 12；底栏按钮 30 / 圆角 8 |
| 控件边线 | `--db-control-line` 浅 #7C8B9D / 深 #A6B1BE（3.48 / 7.34） | 浅 #8493A5 / 深 #6E7B8A（3.14 / 3.70） |
| 标签 | 统一带「· 必填 / · 可选」 | 只标可选「· 可选」，必填不标；色用 ink2 |
| 导入行 | 普通字段行（描边输入 + 描边按钮） | 无底色、无边框命令行（底部发丝线 + 聚焦底线 accent） |
| 高级设置 | 描边圆角盒，summary 32 | 无上线 38px 翻折行；展开区顶部发丝线、无外框 |
| 底栏 | 无顶线，padding 14，测试连接浅蓝块 | 1px 顶线；测试连接 / 取消文字按钮，主按钮 30 高；左右对齐 24 |
| 权限下拉 | 长句选项 | 短标签 + `?` 说明 |
| 长值核对（补充·待确认） | 无约定 | 输入框 `title` 补全完整值（长 FQDN / IPv6 框内横滚，悬停看全） |
| 失败文案保真（补充·待确认） | 单行省略 ≤120，不约定保留哪段 | 仍单行省略 + `title` 全文；600 下示例完整可见（余 +44），超长优先保留 `user@host` 段 |

**待确认 / 落地条件（签核附带）**

1. 宽 600 同步进 `connection-form-spec.md` §10 与验收断言：600 下 span6 文本可用 ≥240、端口文本可用 ≥46、四条列线 / 端口 ≤120 / 同行控件顶边差 ≤2px 全部实测；逐方言（Oracle / SQL Server 等）复测占位（本次按源码占位长度预检，最长仍是高级「留空匹配所有表」84 vs 92，未见超过 241 / 147 的方言占位）。
2. 视觉条件：控件内距 12、圆角 8 显式保留；600 复用全局 form 档 token，不再为连接弹窗写专属宽度。
3. 长值 `title` 全值提示、失败文案优先保留 `user@host` 段：进 spec §4 / §9 与对应验收，不随后续迭代丢失（600 下示例 `Access denied for user 'app_ro'@'10.20.3.18'` 已完整显示）。
4. 沿用 v3 待确认项（标题、导入行、边线 token 作用域、权限短标签）；v4 仅改宽度并加入上述补充项。

### 8.2 MySQL 连接弹窗 v5：构图重构（4 视角 × 3 轮碰撞 · 2026-12-21 · 取代 v4 版式）

用户复评否决 v4：「只是把 680→600 的微调，整体并不好看，不止微调、要重构」。在**锁定结构不动**的前提下重排空间与层级：宽 600 / 圆角 12 / 头 44 / 脚 46 / 12 列 `span N` 唯一列模型 / 单卡语义 / 单 details / 导入命令置顶 / 必填优先 / 端点 6·2·4 / 认证 6·6 / 标签行 18px / `.db-connection-dialog` 物理隔离 / §0 六条 / 既有验收断言语义全部保留。纯设计阶段：**未改 `src/`、`scripts/`、`test/`、`docs/connection-form-spec.md`**。

- 设计板：`design/mockup-2026-12-21/mysql-form-v5.html`（含 R1 诊断 / 三候选 / 终稿四态 / 760·430 视口 / v4 对比 / 碰撞记录 / 实测与 spec diff）
- 截图文具：`design/mockup-2026-12-21/shoot-mysql-v5.mjs`（`node design/mockup-2026-12-21/shoot-mysql-v5.mjs mysql-form-v5.html shots/v5`）；截图在 `design/mockup-2026-12-21/shots/v5/`
- 旧板 `dialogs-unified-v2.html` 07 节已加「已被 v5 取代」提示，v4 样张仅作基线对照。

**R1 诊断（4 视角各自独立读 v4，互不商量）**：共识 6 类——① 导入行混在字段流里，顶区不成层；② 七只等重灰框、三段心智（标识 / 端点 / 认证）被均匀栅格压平，模板感来源；③ 「记住密码」独占一整行、右侧约 400px 空洞；④ 底栏左 14 右 24 不对称、测试键浅蓝块与主按钮抢焦点、结果无远视野信号；⑤ `?` 14px 装饰 span 不可 Tab、命中仅 16px，焦点环 16% 偏弱；⑥ 失败截断可能吃掉 `user@host`（排查第一关键字）。

**R2 三候选实测反驳**（同一红线骨架；1440 视口、宽 600、默认态，量测见 `metrics-final.json` 同源码）：

| 候选 | 构图主张 | 实测 | 4 视角裁决 |
| --- | --- | --- | --- |
| **A · 留白分段** | 白底通栏命令带 44 + 底线；32 控件 / 内距 24；纯留白分段；文字测试键 | 600×444；首屏余量 324；库占位 +26.7；端口 78；四条列线全 true | **4/4 以其为主骨架**；纯留白分组信号不足 → 吸收发丝线 |
| B · 口令台 | 浅底命令台 46 + `$` + 底线；34 控件；发丝线段 6+18；tint 测试键 | 600×473；import 余 +184.3；端口 78 | 4/4 否决：浅底台是第二材质块、`$` 终端拟物、tint 测试键成底栏第二个着色面；只吸收发丝线 |
| C · 高留白大控件 | 白底带；36 控件 / 内距 28；圆角 10 / 弹窗圆角 14；发丝线 12+22 | 600×495；库文本可用 233 / 占位 +20 / 端口 77 | 4/4 否决：600 宽下比例笨重、余量最薄、圆角偏离全局；只吸收大呼吸意向 |

**R2 收敛结论 = 混合：A 为主体 + 发丝线分段**（4/4 同票）

| 项 | 终稿取值 |
| --- | --- |
| 命令带 | 头下通栏、白底、44 高、1px `--grid` 底线；标签「导入命令」左 24；mono 输入；`解析填入` 28 高描边次级按钮（`--line-strong` 边 + `--accent-hover` 字）；**补 `:focus-visible` 2px accent 外框 + `:focus-within` 底线 accent + 标签提亮**（三候选共同遗漏，FE 指出）；占位示例 `mysql -h dbhost -u app -p orders`（430 下余 +28.9） |
| 分段 | 「连接目标 / 身份凭据」之间：12（grid row-gap）+ 1px `--grid` + 11（padding-top）= **24**；段内行距 16；不加分组小标题、不拆卡 |
| 控件 | 32 高 / 圆角 8 / 内距 12；正文内距 24（卡上 16 / 下 14）；列距 16；标签行 18 + 标签-控件 6；边线浅 #8493A5（3.1:1）/ 深 #6E7B8A（3.7:1）；焦点环 3px 22% accent |
| 记住密码 | 仍 `.db-form-checks` 整行容器 + `.db-form-checks-pair`，落 `grid-column: 7 / span 6`，贴密码框下方 8px；≤479 保持 7/span6；**≤359 回落 `1 / -1`**；label 高 24（命中区 ≥24） |
| 底栏 | 46 高；1px `--grid` 顶线；左右对称 24；`测试连接` 改安静文字键 32 高（与主按钮 / 控件同高）；`取消` ghost；主按钮 32 高圆角 8 带 Database 图标，为全弹窗唯一实心强色；结果在测试键右侧同排，6px 状态点（`currentColor` 继承 ok/danger）+ 单行省略 + `title` 全文 |
| 高级设置 | 无上线 38 翻折行；展开区顶部 + block 间 1px `--grid` 发丝线；空态说明与「添加…」同行（提示左、按钮右）；顺序不变：敏感列 → 数据锁 → 表释义；收起态只报「敏感列 1」，**不显示 0 计数** |
| `?` 帮助 | 14px 图标按钮（lucide circle-help SVG），命中区 24×24（`::after{inset:-5px}`），可 Tab |
| 采纳 / 拒绝 | 采纳：状态点 6px、失败截断优先保 `user@host`；拒绝：数据锁 0 计数、开关行右侧弱化说明（冗余小字）、状态横幅、浅底口令台 / `$`、34–36 控件、内距 28、圆角 14 / 控件圆角 10、tint 测试键 |

**R3 签核：4 / 4「通过（附落地遗留条件）」**，无否决项（`shots/v5/v5-collision.png`、`v5-final-*.png`、`v5-760-*.png`、`v5-430.png` 为核对依据）：
- UX / 交互：通过。checks 左缘对齐已接受不回退；遗留——折叠区空态说明句落地时核对验收「卡内 p/small 计数」是否覆盖 details 内。
- 视觉设计：通过。遗留——≤359 全单列 checks 落 span12；状态点统一 6px，不再与 8px 并存。
- 前端 / 可访问性：通过。遗留——≤359 规则同步进真实媒体查询；checkbox 保持 label 包裹（命中 24）；band 焦点环挂真实选择器且不被命令带裁剪。
- 数据库使用者：通过。遗留——≤359 断点补验收断言；失败截断优先级落地改 `connectionFailureText()` 时补文本用例。

**终稿实测（Playwright 1440，真实 DOM / 12px canvas 文案量测）**

| 项 | 红线 / 阈值 | 实测 |
| --- | --- | --- |
| 默认 / 填完 / 深色 / 编辑展开 尺寸 | 600 / ≤450 | 600×444 / 600×444 / 600×444 / 600×751（body 615=615 无滚动） |
| 头 / 脚 | 44 / 46 | 44 / 46；控件高 32；弹窗圆角 12 |
| 四条列线（hostLeft=nameLeft、hostRight=nameRight、portLeft=permLeft、dbRight=permRight） | 差 ≤1px | 4/4 true，差 0 |
| 端点 6·2·4 / 端口外宽 | 同 y；≤120 | 同 y；78.3（深色 78.3） |
| 认证 6/6 · 顶边差 | ≤2px | 同排；顶边差 0；标签行 18 / 间距 6 |
| 记住密码落点 | 左缘=密码列左缘、距密码框 8 | x 400 = pass x 400；8px；宽 267；高 24 |
| 占位余量 | 均 ≥ +8 | 主机 +82.2 / 库 +26.7 / 端口 +26.4 / 导入 +200.9（430 窄屏 +28.9）/ 高级 span3 文本可用 92 |
| 填完成功 | 单行不截断 | need 130 / 余 210 / clipped false；成功色 5.3:1 |
| 深色失败 | 单行不截断；优先保 `user@host` | need 292 / inner 550 / **余 48** / clipped false；失败色 9.4:1；示例 `连接失败 · Access denied for user 'app_ro'@'10.20.3.18'` |
| 760×780 首屏 | 无滚动、top 固定 | 默认 top 12 / 444 / bottom 456 / body 308=308；展开 751 / top 差 0 / body 615=615；fitsHeight true |
| 430×780 窄屏 | 无横滚、端口+库同排、认证 6/6 | 克隆 406×567（帧内 404×567）；body 433=433；port 84 + db 274 同排（gap 12）；host/name/perm 整行；user 179 = pass 179；结果余 54 |
| 对比度 | 边界 ≥3:1；文字 ≥4.5:1 | 浅：边 3.1 / 标签 7.8 / 占位 4.9 / 成功 5.3 / 文字 15.7；深：边 3.7 / 标签 12.3 / 占位 5.3（token 计算）/ 失败 9.4 |
| 页面溢出 | 无横向 | docW 1440 = viewport；无横向溢出 |

**相对 `docs/connection-form-spec.md` §10 的变更（设计提案 · 需确认后再同步 spec 与实现；完整表见设计板 `#spec-diff` / `shots/v5/v5-diff.png`）**

| 项 | 现行 §10 | v5 提案 |
| --- | --- | --- |
| 弹窗宽度 | `min(680px, 100%)` | `min(600px, 100%)`（沿用 v4） |
| 正文内距 | 14 | 横向 24（卡上 16 / 下 14）；命令带内 0 24 |
| 导入命令行 | 卡内普通字段行（描边输入 + 描边按钮） | 头下通栏命令带：44 高、白底、底线 `--grid`、mono 输入、解析填入 28 高描边次级按钮、`:focus-visible` / `:focus-within` 焦点；位置仍是卡内第一块 |
| 正文节奏 | 卡内间距 8 · 栅格行距 8 | 段内行距 16；两段间 1px `--grid` 发丝线（12+1+11=24） |
| 控件 / 底栏按钮 | 26（≤1024 24）/ 圆角 6；底栏 30 | 控件 32 / 圆角 8 / 内距 12；底栏按钮统一 32 |
| 控件边线 | #7C8B9D / #A6B1BE | #8493A5（3.14:1）/ #6E7B8A（3.70:1） |
| 标签 | 统一带「· 必填 / · 可选」 | 只标「· 可选」，必填不标（先后顺序不变） |
| 记住密码落点 | 开关行整行 `span 12`、左起 | 整行容器内落 `grid-column: 7 / span 6`（密码列下方 8px）；≤359 回落 `1 / -1` |
| 高级设置 | 描边圆角盒 summary 32 | 无上线 38 翻折行；展开区 / 块间发丝线；空态说明与「添加…」同行 |
| 底栏 | 无顶线、padding 14、测试键浅蓝块 | 1px `--grid` 顶线；左右对称 24；测试键安静文字键 32；结果 6px 状态点 + 单行省略 + `title` |
| `?` 帮助 | 14px 带圈 span（不可达） | 14px 图标按钮，命中 24×24，可 Tab |
| 长值 / 失败截断（补充·待确认） | 无约定 / 不约定保留段 | 输入框 `title` 全值；失败单行 ≤120 + `title` 全文，超长优先保留 `user@host` 段 |

未采纳：浅底口令台 / `$`、34–36 控件、内距 28、弹窗圆角 14、控件圆角 10、tint 测试键、数据锁 0 计数、开关行右侧弱化说明、状态横幅。

**v5 截图（`design/mockup-2026-12-21/shots/v5/`）**：`v5-final-default.png`、`v5-final-filled.png`、`v5-final-edit.png`、`v5-final-dark.png`、`v5-760-default.png`、`v5-760-edit.png`、`v5-430.png`、`v5-compare-v4-v5.png`、`v5-collision.png`、`v5-diff.png`、`cand-a.png`、`cand-b.png`、`cand-c.png`、`v5-overview.png`（整页）、`baseline-v4-dialog.png`（v4 基线裁图）。

> 注：以上 R3 截图与尺寸实测（默认 444 高、单行命令带）为 R4 两行命令补充前的设计基准；当前实现的命令带默认两行并带常驻状态槽，默认高度比该基准多约 30px，展开态到可用高度上限后由正文滚动（见 §8.3）。

### 8.3 v5 落地与 R4 补充（2026-12-21 执行记录）

用户确认 v5 后追加要求：命令可能很长，**默认按两行显示、随输入向下自增**；同类内容尽量收口到一个组件避免多处改；改动不得让页面/弹窗跳动，不能影响宿主左侧会话正常操作；把之前弹框中遇到的宿主问题一并解决。

**落地内容**

- 单一组件源：新建 `src/client/workspace/connection/connection-form-ui.tsx`（`ConnectionField` 标签/可选后缀/`?`/计数外壳、`ConnectionGroup`、`ConnectionCheck`、`ConnectionChecks`、`ConnectionTestResult`、`ConnectionDialogFooter`、`useConnectionValueTitles`）；7 个方言 + OceanBase MySQL/Oracle + Kafka 字段全部迁到 `ConnectionField` / `ConnectionCheck`；`connection-text-input.tsx` 成为唯一命令带实现；`connection-form.tsx` 只保留状态与编排。共享文本补 `environmentOptionLabel` 短权限标签与 `connectionFailureText()` 优先保留 `user@host`（≤120）。
- 两行自增命令带：`DialogFrame` 新增 `band` 槽与 `titleExtra`（方言帮助移至标题徽章旁）；命令 `<textarea rows={2}>` 默认 36px、行高 18px，绘制前用 `useLayoutEffect` 测高，随输入向下自增、最多 6 行 108px，超出内部滚动；`overflow-wrap:anywhere` 防横向撑破；第二行常驻 18px 状态槽（`role=status aria-live=polite`），空/成功/提示/失败只换文案与颜色，不改变命令带与弹窗高度。`mysqlText.example` 收短为 `mysql -h dbhost -u app -p orders`（解析时提示 `请补充：密码`）。
- v5 样式单一分段：`style.css` 连接段整体重写，`.db-connection-dialog` 宽 `min(600px, 100%)`、圆角 `calc(var(--db-radius-overlay)+2px)`、头 44 / 脚 46、正文唯一滚动区（`overscroll-behavior:contain;scrollbar-gutter:stable`）、两段发丝线、32 控件/圆角 `calc(var(--db-radius-control)+2px)`/内距 12、标签行 18+6 且只标可选、记住密码落密码列（有 flags 整行）、38 翻折行、安静测试键 + 6px 状态点底栏；479/359 窄版改用 `@container db-connection-dialog`，视口宽而工作台窄时同样生效；新增连接弹窗专用边线与发丝线 token（亮 #8493A5/#E7EDF3，暗 #6E7B8A/#2C333C）。
- 宿主边界与防跳：`DialogFrame` 把真实 owner 显式传给 `useDialog`（portal 不再靠 `closest` 误判为无 owner），焦点在宿主区域不抢回、Esc/Tab 只在 owner 内处理、程序化 focus 全部 `preventScroll:true`；`.db-modal-stage` 与 `.db-modal-backdrop` 共用 owner 矩形（独立渲染无 owner 时回退全视口），弹窗宽随工作台收敛到约 396px，不覆盖左侧会话；`DatabaseWorkspace` 在 `visible=false` 时清空 `form / importOpen / deleteTargets / disconnectTarget`，恢复后旧弹框不复活；弹框内校验/展开/命令自增只向下延伸，顶边锁定。
- 文档与验收同步：`AGENTS.md` §0、`docs/connection-form-spec.md`、`design/mockup-2026-12-21/mysql-form-v5.html`（命令带两行/自增至 6 行/状态槽示意与 diff 表）、`docs/datasource/connection-text.md`；`scripts/connection-form-ui-acceptance.mjs` 增加两行/六行自增、状态槽、容器查询、宿主隔离、长值 `title`、失败 `user@host`、≤359 断言；`scripts/public-components-ui-acceptance.mjs` 把旧「420 工作台里 dialog ≥600」改为 owner 内收敛（420 → 396，768/1200 ≥600）、遮罩/舞台与 owner 同矩形、宿主按钮/输入框可操作与 Esc 隔离、工作台隐藏卸载；`docs/test-coverage-map.md` 登记新模块；`test/unit/host/connect-error.test.mjs` 补 `environmentOptionLabel` 与长失败保留 `user@host` 用例。
- R3 遗留全部关闭：≤359 容器查询 + 断言；checkbox label 包裹与 24 命中；band 焦点环选择器不被裁剪；状态点统一 6px；空态说明与添加按钮同行（验收按垂直中心对齐）；`connectionFailureText()` 文本用例补齐。折叠区空态说明保留为高级设置内唯一例外，验收统计 `.db-form-card small` 为 0。

**验证记录**

- `npm run typecheck`、`npm run style:build` 通过。
- `npm run test:connection-form` 通过（7 方言 + OceanBase + Kafka 全流程、两行/六行命令、430/360 容器、宿主隔离、编辑态复用密码、高级设置与失败文案）。
- `node --experimental-strip-types --test test/integration/host/connection-text.test.mjs test/unit/host/connect-error.test.mjs` 通过。
- `npm run test:public-ui` 通过（12 组断言：owner-bounded 弹窗、宿主隔离、隐藏卸载、浮层/菜单/确认/工具提示与测试调色板）；`npm run test:fast` 通过（2026 项，含宿主边界守卫与 shared 门面守卫）；`npm run build` 通过。
- v5 之前的 `mysql-form-v5.html` 属设计图，文件中 R3 表格数字仅作历史对照；实现以 `docs/connection-form-spec.md` §10 与验收脚本实测为准。

**交付后原型核对返工（用户附实际界面截图指出偏差）**

- 头部：内距改 `0 8px`（窄 `0 6px`），返回/关闭图标 14px（`ChevronLeft` / 14px 图标），返回键距左缘 9、新建标题距左缘 41、编辑态标题距左缘 25；方言/字段帮助图标统一 `CircleHelp`（`?`）。
- 右缘对齐：正文 `scrollbar-gutter:stable` 的 6px 槽用子块右内距补偿（卡片 24→18 / 窄 16→10，高级翻折行 `0 18 0 24` / 窄 `0 10 0 16`，展开区 18 / 10，选择页 10 / 8），正文内容右缘恢复与命令带「解析填入」、底栏主按钮齐平。
- 控件与级联：连接段控件规则补 `.db-workbench .db-connection-dialog` 前缀压过文末全局规则——输入框/下拉圆角 8、边线 `--db-connection-control-line`（亮 #8493A5 / 暗 #6E7B8A）、占位符 `opacity:1`（亮 #66727F）；连接弹窗复选框 16×16 / 圆角 5 / 1px 描边 / 9×5 1.7px 对勾。
- 下拉统一：`connection-form-ui.tsx` 新增 `ConnectionSelect`（原生 `<select>` + 14px `ChevronDown`，`appearance:none`、`padding-right:30px`、箭头 right 11 / top 9），迁移 7 方言 + OceanBase + Kafka 字段及敏感列/数据锁动作下拉；验收断言所有 `<select>` 都包在 `.db-form-select-wrap`。
- 底栏与细节：测试键去掉最小宽 76，改 `padding:0 4px;margin-left:-4px;justify-content:flex-start`（宽约 56–60px、文字左缘对齐内容 24），主区 gap 10；高级翻折行箭头与标题 gap 6；规则移除键圆角 6。
- 验收补充：`scripts/connection-form-ui-acceptance.mjs` 增加上述 600 宽原型几何/计算样式、深色边线、下拉包裹计数、编辑态标题、430 窄栏右缘与测试键断言。全量重跑通过：`typecheck`、`style:build`、`test:connection-form`、host 文本 68 项、`test:public-ui`、`test:fast`（2034 项）、`build`；验收截图复核默认/深色/编辑/6 行命令/长失败/430/359/高级设置均对齐原型。

**导入命令实机核对（真实 DSH 宿主）**

- 根因：fixture 没有宿主 `--dsw-alias-*`，而真实宿主把 `--db-placeholder` 映射到 `--dsw-alias-label-tertiary`（#81858C，冲淡原型 #66727F）、把 `--db-line-strong` 映射到 `--dsw-alias-border-l3`（`#0000001f` → 解析按钮边线约 #E0E0E0），同时 `--db-mono` 被文末全局改写成 `ui-monospace…`，导致导入命令与原型观感不一致。
- 修复：连接弹窗新增不参与宿主别名的专用 token `--db-connection-placeholder`（亮 #66727F / 暗 #8A96A3）与 `--db-connection-submit-line`（亮 #C9D4DF / 暗 #4A5460）；导入命令 textarea 固定原型 mono 栈 `"JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace`；连接弹窗所有 input/textarea/path 占位符统一走连接专用占位符 token。
- 验证：真实 DSH 隔离 profile 实测默认命令框 36（两行）/命令带 75/弹窗 475，长命令 5 行 90 → 108 封顶内部滚动，弹窗顶边始终 60 不动；占位符 `rgb(102,114,127)`、按钮边线 `rgb(201,212,223)`、字体栈与原型一致。验收脚本新增宿主别名覆盖断言。

**导入命令平铺改版（2026-12-22，用户确认设计图）**

- 背景：用户指出旧命令带有外置「导入命令」标签与选中时的蓝色方形焦点框，要求平铺开、不要方框，选中只留底部分割线高亮，并把「导入命令」改为输入框内占位提示且默认带示例。
- 设计基准：`design/mockup-2026-12-22/import-command-flat.html`（未选中 / 选中 / 输入 2 行 / 输入 5 行 / 细节放大）与同目录 PNG；在线设计页 `app_17mf7fvnyad`。
- 实现：`ConnectionTextInput` 删除可见 `<label class="db-form-import-label">`，textarea 保留 `aria-label="导入命令"`，placeholder 改为 `导入命令，例如 ${importer.example}`；`.db-form-import` 改两列网格 `minmax(0,1fr) auto`、两行 `auto 18px`、内距 `10px 24px 6px 16px`、列距 12 / 行距 4、顶对齐；输入区 476×36、起点距弹窗左缘 17，透明/无边框/无圆角/无 outline，`:focus-visible{outline:none;box-shadow:none}`，聚焦只通过 `.db-dialog-band:focus-within` 让 1px 底线变 accent 并叠 1px inset 阴影（视觉 2px）；解析按钮移入 col2 row1，状态槽 `1 / -1` 与输入左对齐、与按钮右对齐；所有带 `importText` 的连接共用该组件与样式。
- 设计图逐项比对：默认态几何/字体/颜色/placeholder/按钮/状态槽、聚焦态底线与无方框、2 行高度 36/弹窗 475、5 行高度 90/弹窗 529 均与 `import-command-flat.html` 计算样式零差异；6 行封顶 108、顶边不动与窄容器 430 行为保持。
- 验收与规格：`scripts/connection-form-ui-acceptance.mjs` 改为按 `aria-label`/placeholder 定位，并对全部方言断言无标签、占位 `导入命令，例如 <example>`、透明无框无 outline、起点 17/宽 476/状态槽对齐；MySQL 专项断言聚焦仅底线 2px、2 行/5 行高度与弹窗高度；`AGENTS.md` §0、`docs/connection-form-spec.md` §0/§1/§4/§10/§11/§12 同步。

## 9. 非模态浮层

- 只保留两种容器：**DialogFrame**（需要遮罩、承担任务）与**锚定卡片**（贴锚点、不打断操作：菜单 / 下拉 / 帮助 / 条目详情 / 列表预览 / 连接预览）。
- 锚定卡片统一规格：10 圆角 / 4 内距 / 28 行高 / `shadow-menu`；把 `search-select`（32→28）、schema/table picker（23→28）、模板选择（22→28）收到同一档。
- 帮助气泡（300 宽）是长说明的唯一去处；hover 卡片只做轻量补充。弹窗正文、标题栏、页脚都不再承担操作教程。

## 10. 不可回退清单

**连接弹窗（`AGENTS.md` §0 六条 + `docs/connection-form-spec.md`）**

1. 导入命令置顶：标题下平铺命令带（无外置标签/无输入框/无焦点方框、仅底部分割线聚焦高亮、占位 `导入命令，例如 …`、默认两行 36 最高 6 行 108 向下自增）＋「解析填入」，不进「高级设置」；
2. 必填优先：必填在可选前；端点行固定 6 / 2 / 4 三列，第三列定位字段必在；
3. 顶边固定：顶部对齐 + `max-height: calc(100dvh - 24px)`，展开高级只向下、正文内部滚、不跳；
4. 12 列 `span N` 唯一列模型：禁 `calc` / 像素列宽 / 选择器抢列；认证字段包在 `.db-form-row.db-form-credentials`；标签行 18px；
5. 只有改密码才重输：非密码字段编辑复用 `useSavedPassword`；
6. 文案只留信息：`连接成功 · <版本> · <ms> ms`（`shortVersion()` ≤ 24）、失败首行（`connectionFailureText()` ≤ 120），有歧义才加 `?`。

**通用弹窗与主题底线**

- 标题 14/700、标题栏 44、底栏 42 且唯一；正文是唯一滚动区；高度受 `calc(100dvh - 24px)` 约束，展开只向下，正文内部滚动，不跳；
- 焦点陷阱 + 关闭归还焦点 + Esc 只关最顶层 + 嵌套帮助/菜单只关自己；危险确认默认焦点落「取消」；
- 所有颜色 / 圆角 / 阴影 / 线宽走 `--db-*` token（完整临时配色改弹窗背景、圆角、边框必须即时生效）；
- 圆角只用 6 / 8 / 10；字重只用 400 / 700（`font-synthesis: none`）；可见文字 ≥ 12px（既有具名豁免保留）；
- 不改 portal 到视口级层、遮罩只覆盖所属工作台矩形、工作台不可见时不渲染弹窗的既有机制。

**这轮最容易踩回的坑**

- 标题栏不再放说明（防截断、防换行撑高、防内容切换时头部跳动）；
- 同一信息只说一次：合并弹窗的「已解决 x/y」只留工具条一处；
- 页脚不再铺第 4 个动作；分支进 `更多 ▾`，不用 `details` 当下拉；
- 宽弹窗在窄屏不再突然变全高（只有 xl 编辑器统一满高）；
- 不给单个弹窗重写头/脚高度、内距、标题字号；通用样式不碰 `.db-form-grid`，通用表单叫 `.db-dialog-form-grid`；
- 不新增 10 / 11 / 11.5 / 12.5 / 15 / 16 号字；不新增装饰性图标块与彩色徽章。

## 11. 分期落地（确认后开工）

**STEP 1 壳与令牌（不动业务弹窗）**

- `dialog-frame.tsx`：加 `meta`，`size` 收 4 档，`context` 退出标题栏；`confirm.tsx` 去 32 图标块；`controls/button.tsx` 统一 variant；`style.css` 重写通用 `.db-dialog` 段（44 / 42 / 20 / 12px / 6 档宽）。
- 连接弹窗结构零改动（物理隔离段与 `.db-connection-dialog` 不受通用样式覆盖）；**§8.2 的 v5 构图重构方案已于 2026-12-21 确认并落地（含 R4 两行自增命令带与 host owner 边界，见 §8.3）**：`style.css` 连接段、`connection-form-ui.tsx`、`connection-text-input.tsx`、`dialog-frame.tsx` / `dialog.ts`、`connection-form-*.tsx` 与 `connection-form-spec.md` 已同步，R3 遗留条件全部关闭。
- 验证：`npm run typecheck && npm run style:build && npm run test:connection-form`、`node --experimental-strip-types --test test/integration/host/connection-text.test.mjs test/unit/host/connect-error.test.mjs`、`npm run test:public-ui`（owner-bounded 新断言）。

**STEP 2 六个代表弹窗迁移**

- `table-structure-editor.tsx`、`table-drop-dialog.tsx`、`merge-panel.tsx`、`save-review-panel.tsx`、`redis/overview.tsx`、`nacos/workspace.tsx`、`kafka/overview.tsx`、`save-experience-dialog.tsx`、`command-query-save.tsx`、`csv-import-dialog.tsx` 等。
- 删 10.5–15px 混排、28/30 高控件特例；盒中盒改 `.db-dialog-list`；页脚收口到 ≤ 3 键。

**STEP 3 浮层统一 + 清理与守卫**

- `controls/search-select.tsx`、模板选择器、picker 行高统一 28；帮助气泡、条目详情、连接预览套同一张卡片；
- 清掉分叉样式（`db-drop-body`、自建 review 壳）；补一条守卫：弹窗不得覆写头/脚高度、不得出现非 12px 字号；
- 更新验收断言：`scripts/public-components-ui-acceptance.mjs`（弹窗 h2 14px、唯一 `.db-dialog-footer`、`scrollHeight<=clientHeight`、宽 ≥ 600 等）、`scripts/plugin-ui-acceptance.mjs:176-178`、`scripts/region-ga12-13/index.mjs:98-107`、`test/guards/host-dialog-boundary.guard.mjs`；
- 连接弹窗验收原样全绿。

## 12. 待确认事项

1. **设计方向是否认可**：四档宽、44/42 壳、正文 12px、6 个代表稿的改法。
2. **宽度收口**：通用 680 → 600、900 → 880/1040、1160 → 1040，连接弹窗 680 → 600（§8.1），是否有哪个弹窗业务上必须保留原宽。
3. **旧 `StructureForm` 是否并入 `TableStructureEditor`**：属于行为合并，不在纯样式稿内，默认不动，只统一外观；要做请单独确认。
4. **合并弹窗“结果与某一侧相同 / 等值”提示**：代表稿放进保存后的 400 确认框，需确认是否接受。
5. **落地节奏**：按 STEP1→2→3 分三次提交，还是一次性做完再统一验证。
6. **MySQL 连接表单的 v5 构图重构方案（§8.2，4/4 签核）**：已确认并落地（v5 + R4 两行自增命令带 + 常驻状态槽 + owner 宿主边界，见 §8.3）；规格已同步至 `connection-form-spec.md` §10 / `AGENTS.md` §0。
7. **权限下拉短标签**：已确认并落地（`environmentOptionLabel`：未设置 · 只读 / SIT · 可编辑 / UAT · 人工可写 / PVT · 只读，完整后果保留在 `?`；判定逻辑不变）。
8. **落地阶段遗留条件（R3 四视角）**：已全部关闭（见 §8.3）。

## 13. 对照材料

- 设计板：`design/mockup-2026-12-21/dialogs-unified-v2.html`（整页截图 `shots/dialogs-unified-v2.png`，分节 `shots/spec-*.png`；MySQL 连接表单：`spec-mysql-default / filled / edit / dark.png`、`mysql-width.png`、`mysql-rules.png`、`mysql-diff.png`）
- **v5 构图重构（§8.2，取代 07 节 v4 版式）**：`design/mockup-2026-12-21/mysql-form-v5.html` + 夹具 `shoot-mysql-v5.mjs` + `design/mockup-2026-12-21/shots/v5/`（`v5-final-default / filled / edit / dark.png`、`v5-760-default / edit.png`、`v5-430.png`、`v5-compare-v4-v5.png`、`v5-collision.png`、`v5-diff.png`、`cand-a / b / c.png`、`v5-overview.png`、`baseline-v4-dialog.png`）
- 约束：`AGENTS.md` §0、`docs/connection-form-spec.md`、`docs/frontend-ui-components.md`
- 前序设计与裁决：`design/mockup-2026-12-19/components-controls-unified-v1.2.html`、`design/mockup-2026-12-21/import-source-dialog.html`、`docs/component-optimization-plan.md`、`docs/grid-review-inline-edit-2026-12-20.md`