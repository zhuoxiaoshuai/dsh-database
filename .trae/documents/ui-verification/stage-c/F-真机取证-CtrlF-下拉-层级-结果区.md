# 阶段 C · 真机取证（Ctrl+F / 三个下拉 / 左树层级 / 结果区）

- 取证时间：2026-11-15 00:07 起
- 宿主：DSH Desktop `D:\install\deepseek herness`，`--remote-debugging-port=9222`
- 安装版本：**0.1.0-alpha.12.196**（宿主 `lib/client.js` MD5 `688685AA15BEEF3A4ADE562D8FFB8A30`，与仓库完全一致；mtime 23:57:36；宿主进程 00:07:41 启动 → 已加载 196）
  - 任务书写的是 195，实际宿主已被用户升级到 196；本报告结论基于 196。
- 手法：Playwright `connectOverCDP` + `page.keyboard`（CDP `Input.dispatchKeyEvent`）真实按键；运行时只做 `page.evaluate` 注入监听/测量，**未改任何产品代码**；未提交 git、未执行 `install:desktop`
- 视口：真实窗口 1280×822；另用 CDP `Emulation.setDeviceMetricsOverride(1024×815, dpr 1.5)` 复测 1024 档（与用户截图同宽，测量后已清除）
- 证据目录：`2026-11-13/ui-baseline/real-device/evidence/`（本轮文件名前缀 `c-`）

场景还原：重启后 SQL 页签绑定的 SIT 连接未连接，三个下拉不渲染；改用已连接的 MySQL（连接名 111，库 `hippo4j_manager`）打开 SQL-1 页签，执行
`select * from app.ui_baseline_flights`（60 行、6 ms），得到与用户截图同构的结果区。

---

## 1. Ctrl+F / Ctrl+Alt+F（SQL 编辑器）

### 1.1 实测

在 `.cm-content` 聚焦后真实按键，事件层在 window/document 的捕获与冒泡阶段全部埋点，并劫持 `Event.prototype.preventDefault` 记录调用栈。

| 项 | Ctrl+F | Ctrl+Alt+F |
| --- | --- | --- |
| 查找浮层是否出现 | **否**（`.cm-search` 节点数 0，`.cm-panels` 0） | **是**（`.cm-search` 1 个、`.cm-panels` 1 个） |
| 浮层 geom | — | (904.7, 140.3) **324.7 × 70**；相对编辑器右缘内缩 10.6px |
| 浮层内节点 | — | 2 个文本输入（查找 / 替换）+ 3 个 checkbox + 按钮「下一个 / 上一个 / 全部 / 替换 / 全部替换 / ×」+ 计数 + 提示行；共 5 个 input |
| 能否输入 | — | 能：键入 `select` 后 input.value = `select` |
| 计数是否变化 | — | 会：`0 / 0` → **`1 / 1`**；`.cm-searchMatch` 高亮 1 个 |
| Enter | — | 计数保持 1/1，焦点留在查找框 |
| Esc 后行为 | — | **关闭浮层**（`.cm-search` 1 → 0），焦点回到 `.cm-content` |
| 关闭后再按 Ctrl+F | 仍无任何反应 | — |

### 1.2 事件层

| 阶段 | Ctrl+F（key=`f`, ctrl=true） | Ctrl+Alt+F |
| --- | --- | --- |
| window capture | `defaultPrevented = false` | `false` |
| document capture | `false` | `false` |
| document bubble | `false` | **`true`**（被 CodeMirror keymap 消费） |
| window bubble | `false` | `true` |
| `preventDefault()` 调用 | **0 次** | 1 次，栈顶 `YI.runHandlers`（CodeMirror keymap，`dsh-app://app/plugins/.../client.js`） |

结论：
- **宿主没有在 window 捕获阶段拦截**，也没有 Electron 全局加速键抢先消费；事件原样到达 `.cm-content`。
- **产品侧根本没有给 Ctrl+F 绑任何处理**：`defaultPrevented` 全程 false，无一处理函数执行，CodeMirror 默认 `searchKeymap` 也未启用（编辑器只注册了 `Mod-Alt-f` / `Mod-Alt-r`）。
- 代码定位：[editor.tsx L143-L146](file:///g:/ai/DSH/dsh-database/src/client/editor.tsx#L143-L146) 只注册 `Mod-Alt-f`、`Mod-Alt-r`（Esc 仅在 `search-panel` 作用域关闭）；[editor.tsx L149](file:///g:/ai/DSH/dsh-database/src/client/editor.tsx#L149) 用的是 `search()` 而非带 keymap 的 `searchKeymap`。
- 所以「ctrl+f 还是不能用」= **快捷键缺失**，不是宿主拦截、也不是面板拿不到焦点。用户看到的可用查找面板是 Ctrl+Alt+F。

### 1.3 夹具与真机的差异

夹具（jsdom/Vitest）直接调用组件内查找逻辑或 `openSearchPanel()`，不经过「按键 → CodeMirror keymap → 扩展」这条链路，因此夹具全绿；真机按键没有匹配的 keymap 绑定，链路第一步就断了。

证据：`c-ctrlf.json`、`c-ctrlf2.json`、`c-ctrlf-1.png`（Ctrl+F 后无浮层）、`c-ctrlf-typed.png`（Ctrl+Alt+F + `select`，计数 1/1）

---

## 2. 查询工具栏三个下拉（数据库 / 表结构 / 查询）

### 2.1 选择框宽度随内容变化（实测，1280 视口）

| 状态 | 数据库选择器 | 表结构选择器 | 查询选择器 |
| --- | --- | --- | --- |
| 值 = `hippo4j_manager` | **117 × 25**（input 96，已截断） | 67.33 × 25（空） | 45.33 × 25（空） |
| 打开下拉、输入框进入搜索态 | **67.33 × 25**（value 被清空，显示 placeholder「数据库」） | — | — |
| 选中 `sys` | **52.48 × 25**（input 31.48） | 67.33（x 由 926.33 → 861.81，整体左移 64.5） | 45.33（x 998.67 → 934.15） |
| 选中 `information_schema` | **117 × 25**（input 96） | 67.33 | 45.33 |

1024 视口复测：数据库选择器 = **82**（`information_schema`）、表结构 = **46.3**、查询 = **35.3**（同一值在不同视口宽度不同 → 宽度不是固定值）。

结论：
- 用户所说「选一选上面的选择框就缩小了」**成立且可复现**：`117 → 67.33（打开时）→ 52.48（选 sys）`。
- 根因：[style.css](file:///g:/ai/DSH/dsh-database/src/client/style.css#L1486-L1496) 对 `.db-search-select-input` 写了 `width:auto; field-sizing:content; min-width:0; max-width:96px`，注释明确写「宽度随内容收缩」。打开下拉时输入框 value 被清空进入搜索态，宽度立刻塌到 placeholder 宽度（46.3/55.3），选中短库名后保持窄。
- 期望：用户要求「固定长度，不要缩小」；设计稿 `.picker` 只约束 `.val { max-width:96px }`（[main-v2 L162](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-redesign-main-v2.html#L162)），外层按钮未定义固定宽度。**设计与实现都按内容定宽 → 都需要改成固定宽度（建议 117/96 档）**。

### 2.2 下拉弹层

| 维度 | 实测（1280） | 实测（1024） | 期望（设计出处） | 判定 |
| --- | --- | --- | --- | --- |
| 宽度 | **280**（数据库/表结构）、**320**（查询） | 280 / 280 / 320 | **186**（main-v2 L382 `.picker-menu{width:186px}`） | 过宽：+94 / +134 |
| 左缘 / 锚点 | 804.33 vs 锚点 804.33（左对齐） | 736 vs 锚点 756 → **左偏 20px**（280 放不下，向右溢出被推回） | 186 宽、与锚点左对齐 | 1024 档不对齐 |
| 顶边 | 135.67（锚点底 131 + 4.67） | 133.7 | 设计未定 offset | 记录 |
| 高度 | 200（6 项）；表结构空态 26 | 200 | 设计未定（`.pm-key` 20 + 6 项） | 记录 |
| 行高 | **32px** | 32px | **23px**（L383 `.pm-item{height:23px}`） | +9 |
| 行内边距 | `6px 8px` | 同 | `0 8px`（L383） | 上下多 6 |
| 空态行 | 高 **18**、padding 0（「没有匹配项。」） | 同 | 未定义 | 与 32px 行不一致 |
| 圆角 | **3px** | 3px | `--db-radius-*`（设计控件半径 2） | 记录 |
| 边框色 | `0.667px rgb(220,228,223)` = `#DCE4DF` | 同 | L382 `--db-line` = #DCE4DF | 一致 |
| 底色 | `#FFFFFF` | 同 | `--db-panel` #FBFCFB | 白 1 级 |
| 字体 | UI 字体 12px | 同 | **等宽 12px**（L383 `--f-mono`） | 字族不符 |

代码定位：[search-select.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/parts/controls/search-select.tsx#L78) 固定传 `width:280`；查询（模板）选择器传 320。CSS [m04-04.css L5](file:///g:/ai/DSH/dsh-database/src/client/styles/m04-04.css#L5) `.db-search-select-menu>button` 行高 `min-height:32px` / padding 6 8。

### 2.3 「数据库框是空的 / 表结构是占位符」

- 用户截图 1：数据库选择器显示 placeholder「数据库」、弹层展开 → 与「聚焦即清空 value 进入搜索态」完全一致（实测宽度 117 → 67.33）。
- 用户截图 2：数据库显示 `hippo4j_mana...`（96px 截断），表结构仍是 placeholder「表结构」→ 实测该状态下表结构下拉只有 1 项「没有匹配项。」（高 26），即当前 schema 没有可选项；选择器因此永远显示占位符。
- 代码定位：[sql-toolbar-schema-table.tsx](file:///g:/ai/DSH/dsh-database/src/client/sql-toolbar-schema-table.tsx#L65-L88)（`placeholder=数据库/表结构`）；表结构选项随当前 schema 的表列表为空而变空。

证据：`c-selects.json`、`c-sel-schema-open.png`、`c-sel-picked-sys.png`、`c-sel-table-open.png`、`c-1024-popup.json/.png`

---

## 3. 左树层级（文件夹 vs 下一级 vs 同级）

### 3.1 实测

| 层级 | 行 | padding-left | twist 列 x / 宽 | label x | 行高 |
| --- | --- | --- | --- | --- | --- |
| depth 0（文件夹 kafka / 连接 111 / MySQL） | kafka、111 | **8px** | 288.7 / 14 | 330.7 | 20 |
| depth 1（文件夹内连接） | 127.0.0.1:1521、Kafka · 127.0.0.1:9092、nacos | **22px** | 302.7 / 14 | 344.7 | 20 |
| depth 2（schema） | app、hippo4j_manager、sys | **36px** | 316.7 / 14 | 358.7 | 20 |

- 缩进步长 14px，与设计一致（[main-v2 L128](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-redesign-main-v2.html#L128)：`padding-left = 8 + depth*14`，箭头列 14）。
- **连接线数量 = 0**：所有 `.db-tree-row`、`.db-tree-folder-row` 的 `::before` / `::after` 计算值均为 `content:none`、`background-image:none`、`border-left:0`；CSS 里也没有任何阶层线规则。
- 结构：`.db-tree-folder-row`(position:relative) > `.db-tree-branch.is-open` > `.db-tree-row` + `.db-tree-kids{margin-left:var(--db-tree-indent)`（原 14px，已改为变量）（[m02-07.css L6](file:///g:/ai/DSH/dsh-database/src/client/styles/m02-07.css#L6)）。文件夹行本身是**块级容器**，rect 高度包含全部子行（kafka 80、redis 60、aaa 160）。
- 行宽全部 186.7（同宽），背景/悬浮区按行铺满整宽。

### 3.2 为什么「文件夹下一级」与「文件夹同级」看起来一样

1. 两者唯一的视觉差异是 **14px 缩进**；没有 Navicat 那种「垂直导轨 + L 形拐角」连接线来锚定父子关系。
2. 文件夹行是 80px 高的块容器，鼠标悬浮/拖拽高亮覆盖整个子树（`connection-tree-list.tsx` 里 folder-row 包住 branch 与 kids），子行没有独立于父块的视觉边界。
3. 兄弟连接（depth 0 的 kafka → redis）与子连接（depth 1 的 127.0.0.1:1521）行宽、行高、箭头列完全一致，只有 x 差 14px；在 20px 行高 + 13px 图标下，14px 很难被读成「更深一级」。

### 3.3 与 Navicat 对照 / 设计依据

- Navicat：每一级左侧有贯穿的竖线，父行到最后一个子行有 └ 拐角，同级兄弟共用一条竖线；一级与二级的差异是「线」而不是「缩进」。
- 设计稿：只定义了缩进（L124-125），**没有**连接线规格 → 当前实现与设计稿一致，但与用户期望（Navicat 式）不一致。
- 结论：这不是「画错线」，而是**从未画线**。若要对齐 Navicat，需要新增连接线（建议在 `.db-tree-kids` 上用 ::before 画 1px 竖线，父行 twist 中心为 x，最后一个子行用 ::after 画 7px 横臂），并给文件夹行与子行不同背景权重。

证据：`c-tree-lines.json`、`c-tree-lines.png`

---

## 4. 结果区（消息 / 摘要 / 结果 页签 + 表格 + 页脚）

### 4.1 实测（1024 视口，与用户截图同宽）

| 元素 | 实测值 | 期望值（设计出处） | 差值 / 结论 |
| --- | --- | --- | --- |
| 结果框 | (486.7, 386.7) **497.3 × 407.7** | 设计未定宽（随中栏） | — |
| 结果头 | 497.3 × **25**，bg `#FBFCFB`，border-bottom `0.667px #DCE4DF` | L223 `--h-rsub:25`、1px `--db-line`、`--db-panel` | 一致 |
| 页签容器 | 132 × 24.3 | 25 高（`align-items:stretch`） | **−0.7px** |
| 页签「消息/摘要/结果」 | 各 **44 × 24**，padding `0 10px`，12px | L225 `padding:0 10px`、12px | 宽/内距一致；高 −1 |
| 激活页签「结果」 | 字重 **600**、色 `rgb(38,53,47)`、bg `#FFF`、`::after` 2px `rgb(73,108,93)` | L227-228 600 / `--db-text` / `--db-surface` / 2px `--db-accent` | 一致 |
| 成功 chip | (618.7, 389.8) 51 × 18，紧跟页签容器（间距 0） | 设计 12px chip | 记录（间距 0） |
| 结果头右侧动作 | 132 × 23，4 个 23×23 按钮：复制 / 导出组(50) / 收起 / 删除；lucide 12×12 | L231 `.res-actions .icon-btn{23px}` | 一致（用户截图里的「土田曰三」就是这 4 个 12px lucide 图标，非乱码） |
| 表格 | **1510 宽**（视口 497.3），60 行，表头 27、行 23 | L235 th 27、L238 td 23 | 高一致；**横向溢出 1017px** |
| 滚动容器 | 497.3 × 331.7；clientW 493 / scrollW 1510；clientH 327 / scrollH 1407；横条 5px、竖条 4px | 设计未定义滚动条 | 双向滚动，横向溢出显著 |
| 页签与表格对齐 | 页签 x=486.7 = th x=486.7 = table x=486.7 | — | **左缘对齐** |
| 查找条 | (494.7, 743.7) **481.3 × 26**，位于表格下方、页脚上方 | L409 高 26 | 一致；与页脚顶边重叠 0.4px |
| 页脚 | 497.3 × **25**；摘要 77.9×18 @494.7；右侧动作组 395.5×24 @580.5；`scrollWidth 497 = clientWidth 497` | L251 `.res-foot{height:24px}`；m08-10.css L2 `.db-sql-result-foot{height:25px` | 高 +1（已记录的有意偏差）；无溢出 |
| 页脚文案 | `共 60 行 · 6 ms` + `人工 SQL · 按数据库账号权限执行` + 开启维护/保存修改（1024 档「新增」隐藏） | L859 `共 <b>17</b> 行 · 0.5141s` + 维护开关 + 已选/共 N 条 | 多出「人工 SQL · 按数据库账号权限执行」非设计项；缺「已选/共 N 条」 |
| 状态行 | `.db-shell-status` 497.3×28，`SIT · 未连接` | L322 21 高 | 本页签连接未连接（数据来自另一连接），状态文案与结果不一致 |

### 4.2 结论

- 页签与表格左缘是对齐的；「乱」主要来自：① 表格 1510px 宽在 497px 框里横向滚动（1017px 溢出）；② 查找条（26）+ 页脚（25）堆在 331.7px 网格下方，且页签容器比结果头矮 0.7px、激活页签下划线贴着边框；③ 页脚塞了设计里没有的「人工 SQL · 按数据库账号权限执行」与保存修改按钮，导致右侧动作组 395.5px 挤在 497px 内；④ 状态行仍显示「SIT · 未连接」，与已返回 60 行的结果矛盾。
- 结果头没有多余容器；4 个右侧图标是 lucide 12px，不是乱码。

证据：`c-result.json`、`c-1024-result.json`、`c-1024-head-foot.json`、`c-result-after-run.png`、`c-1024-result.png`、`c-1024-head-clip.png`

---

## 5. 代码定位汇总

| 问题 | 位置 |
| --- | --- |
| Ctrl+F 未绑定（仅 Ctrl+Alt+F） | [editor.tsx L26-L35](file:///g:/ai/DSH/dsh-database/src/client/editor.tsx#L26-L35) `searchPhrases` |
| 选择框随内容收缩 | [m04-07.css L23](file:///g:/ai/DSH/dsh-database/src/client/styles/m04-07.css#L23)（`field-sizing:fixed; width:117px`） |
| 下拉弹层 280/320 宽、32px 行 | [search-select.tsx L78](file:///g:/ai/DSH/dsh-database/src/client/workspace/parts/controls/search-select.tsx#L78) `const close = (restore = false)`、[m04-04.css L5](file:///g:/ai/DSH/dsh-database/src/client/styles/m04-04.css#L5) `.db-search-select-menu>button` |
| 表结构占位符 | [sql-toolbar-schema-table.tsx L65-L88](file:///g:/ai/DSH/dsh-database/src/client/sql-toolbar-schema-table.tsx#L65-L88) `<SearchSelect` |
| 左树无连接线、folder-row 块容器 | [m02-11.css L2](file:///g:/ai/DSH/dsh-database/src/client/styles/m02-11.css#L2) `.db-tree-folder-row{position:relative;display:block`、[connection-tree-list.tsx L146](file:///g:/ai/DSH/dsh-database/src/client/workspace/shell/connection-tree-list.tsx#L146) `folder:${folder.id}` |
| 结果头/页签/页脚 | [m06-03.css L8](file:///g:/ai/DSH/dsh-database/src/client/styles/m06-03.css#L8) `.db-query-result-tabs{align-self:stretch;display:flex`、[m08-03.css L2](file:///g:/ai/DSH/dsh-database/src/client/styles/m08-03.css#L2) `.db-query-result-foot{grid-row:4;min-height:24px`、[m08-10.css L2](file:///g:/ai/DSH/dsh-database/src/client/styles/m08-10.css#L2) `.db-sql-result-foot{height:25px` |

## 6. 本轮未覆盖

- 未在 1440 档复测（当前窗口 1280；1440 需用户改窗口或允许再次重启）。
- 表结构下拉的「有表」状态未构造（当前 schema `information_schema` 无可选项；切到 `hippo4j_manager` 后未重新载入表列表）。
- Ctrl+F 在结果网格内的表现沿用上一轮结论（IA-01 通过），本轮未重复。

## 7. 证据文件索引

基址：`g:\ai\DSH\dsh-database\2026-11-13\ui-baseline\real-device\evidence\`

| 文件 | 内容 |
| --- | --- |
| `c-ctrlf.json` | Ctrl+F / Ctrl+Alt+F 事件序列 + preventDefault 栈 + 浮层节点（主证据） |
| `c-ctrlf2.json` | Ctrl+Alt+F 打开→输入 `select`→Enter→Esc 五步状态 |
| `c-ctrlf-1.png` | Ctrl+F 后无浮层 |
| `c-ctrlf-typed.png` | Ctrl+Alt+F + `select`，计数 1/1 |
| `c-selects.json` | 三个下拉宽度变化（117→67.33→52.48）+ 弹层 280/200/32px |
| `c-sel-schema-open.png` / `c-sel-picked-sys.png` / `c-sel-picked-long.png` / `c-sel-table-open.png` | 下拉各状态截图 |
| `c-1024-popup.json` / `c-1024-popup.png` | 1024 档弹层 280×200、左偏 20px |
| `c-tree-lines.json` / `c-tree-lines.png` | 左树 padding 8/22/36、伪元素 content:none、folder-row 块高 80/60/160 |
| `c-result.json` / `c-result-after-run.png` | 1280 档结果区 753.3×410.3、表格 1510 宽 |
| `c-1024-result.json` / `c-1024-result.png` | 1024 档结果区 497.3×407.7、溢出 1017px |
| `c-1024-head-foot.json` / `c-1024-head-clip.png` | 结果头 4 个 23×23 图标、页脚 497/497、页签与表格左缘对齐 |

