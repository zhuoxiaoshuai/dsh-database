# 交互验收层（行为断言）

> 目的：补上「几何量断言」抓不到的一类问题——**元素在、尺寸对、但用户按不动/删不掉/拖不了**。
> 本层与 01（区域清单）、04（层叠断言）同级，产物只做方法与断言定义，不改 `src/`。
> 实例来源：用户 2026-11-14 提供的 1024 真实截图（`attachments/.../206bebb6-...image.png`）与对应反馈。

## 0. 为什么现有闸门必然漏检

| 现有手段 | 能证明 | 不能证明 |
| --- | --- | --- |
| 组件级快照 / 类名断言（`scripts/style-gate-ui-acceptance.mjs`） | 某个组件挂载后 DOM 结构存在 | 真实键入、焦点、拖拽、快捷键是否生效 |
| 几何上限断言（`scripts/style-gate-metrics.mjs` L363 起） | 尺寸没有变大 | 控件是否被遮挡、是否可命中、是否可编辑 |
| 整页截图（02 通道 C） | 静态视觉是否接近设计稿 | 同一像素下的控件是否真的响应事件 |

用户截图里同时出现四类「静态看不出来、几何也判不出」的问题：

1. 结果网格 `Ctrl+F` 无效；
2. 查找输入框不能删除字符；
3. 「清除」不清空；
4. 工具栏的编辑/保存/清空/格式化入口疑似缺失或被折叠。

结论：**几何量断言不能代替行为断言**。行为断言必须由真实事件驱动，且必须落到具体区域编号。

## 1. 判定模型

每个区域按四元组登记，缺一不可：

| 维度 | 定义 | 判定方式 |
| --- | --- | --- |
| 存在性 | 控件在目标状态下进入 DOM 且可见 | `checkVisibility` + 尺寸 > 0 + 不被 `aria-hidden` 祖先隐藏 |
| 几何 | 位置、尺寸、层叠、裁切 | 04 的 LA 断言 + 01 的矩形取值 |
| 行为 | 键盘、指针、输入、拖拽、焦点 | Playwright 真实事件（见 §3） |
| 反馈 | 行为后可见状态变化 | DOM 值 / 焦点 / 文本 / 几何变化，四项至少一项变化 |

行为断言通过 = **动作前状态**、**动作**、**动作后状态** 三元组都可观察，且后状态符合规范。
只断言"点击没有报错"不算通过。

## 2. 区域 × 行为矩阵

状态列含义：`夹具通过` = 已在本轮整页夹具（真实 `DatabaseWorkspace` + 注入 bridge）中跑通；`真机失败` = 用户截图/反馈确认；`待复现` = 代码路径存在但未在真实宿主验证；`未实现` = 无对应入口。

### 2.1 结果网格与查找（本轮重点）

| 编号 | 区域 | 应有行为 | 真实触发 | 观察量 | 通过判据 | 代码证据 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| IA-01 | 结果网格 | `Ctrl+F` 打开查找并聚焦输入框 | 先点单元格 → `page.keyboard.press('Control+f')` | `document.activeElement` | 活动元素是 `aria-label="在当前结果中查找"` | `grid-search/bar.tsx` L68 | 夹具通过（BHV-01）；真机失败待复现 |
| IA-02 | 查找输入 | 逐字输入、退格可编辑 | `keyboard.type('1000')` → 4 次 `Backspace` | `input.value` | 输入后 `1000`，退格后 `''` | `bar.tsx` L24–30 | 夹具通过（BHV-02/03）；真机失败待复现 |
| IA-03 | 查找清除 | **拆两条**：B13a `Esc` = 清空 **且** 关闭查找条 **且** 焦点回网格 **且** `Ctrl+F` 可重开；B13b「清除」= 值清空 **且** 焦点留输入框 **且** 查找条**仍可见** | `keyboard.press('Escape')` / 点击 `.db-grid-search-hint` | 值 + 可见性 + 焦点三件套 | 四条件 AND / 三项 AND，任一不成立即红 | 判据 `scripts/lib/acceptance-shared.mjs` L141 `escClosePass`、L107 `clearKeepPass`；实现 `bar.tsx` 第 36–39 行 | 夹具通道待复跑（旧 OR 判据已废弃）；真机「清除」不清空待复现 |
| IA-04 | 查找命中 | 显示 `n/total`，上/下一条改变选中 | 输入命中词 → 点 `下一条` / `Shift+Enter` | `.db-grid-search-count` 文本 + 当前命中行 + `.is-cell-match` 元素数 | 计数变化，视口滚到命中行；**分母必须等于 `.is-cell-match` 元素数** | `bar.tsx` L16、L43–44；交叉校验 `countMatch` | 夹具通过（BHV-04，`1/42`）；真机 2017 出现 `1/210` vs 匹配格 221，修后两数必须相等，已加交叉校验 |
| IA-05 | 结果网格列宽 | 拖动表头右缘改变列宽 | `mouse.move/down/move/up` 于表头右缘 ±1px | 列宽像素 + 相邻列位移 | 列宽变化 ≥ 8px，表格总宽同步 | `data-grid.tsx` 第 199–201 行（7px 热区）；`style.css` L850 `.db-object-column-resizer{position:absolute;top:0;right:0;bottom:0;width:7px` | 已实现并验证（GA-07：列宽 88→128） |
| IA-06 | 对象网格列宽 | 拖动 7px 手柄改变列宽，双击恢复 | `pointerdown`→`pointermove`→`pointerup`；双击手柄 | `.db-object-column-resizer` 位置 + `colgroup` 宽度 | 拖拽后宽度变化；双击恢复自适应 | `data-grid.tsx` 第 202–205 行；`style.css` L850 `.db-object-column-resizer{position:absolute;top:0;right:0;bottom:0;width:7px` | 待复现（仅对象/草稿网格有） |
| IA-07 | 列宽手柄命中区 | 手柄 7px，中心命中自身，边界外不命中 | `elementFromPoint` 扫过手柄左/中/右 | 命中元素 | 中/右缘命中手柄，左缘命中表头 | 设计 Narrow L190–193；实现 `style.css` L850 `.db-object-column-resizer{position:absolute;top:0;right:0;bottom:0;width:7px`（7px） | 待复现 |
| IA-08 | 单元格编辑 | 双击进入编辑态 | `dblclick` 单元格 | `.db-cell-editor` 存在 + 聚焦 | 编辑框出现且带原值 | `style.css` L595 `td input.db-cell-editor`；`data-grid.tsx` 第 218–222、240–244 行 | 待复现（对象/草稿网格） |
| IA-09 | 单元格提交 | `Enter` 提交、`Esc` 取消 | 编辑态输入后按键 | 单元格值 + 脏标记 | Enter 后值更新；Esc 后回滚 | `data-grid.tsx` 第 222、244 行 | 待复现 |
| IA-10 | 工具栏编辑入口 | 进入维护/编辑模式的按钮可见可点 | 查找按钮 → `click` | 面板切换 / 按钮 `aria-pressed` | 进入编辑态且按钮态切换 | `sql-workspace-tab.tsx` 工具栏；`开启维护` 为当前实现文案 | 真机疑似折叠；夹具存在 |

### 2.2 其余交互区域

| 编号 | 区域 | 应有行为 | 真实触发 | 通过判据 | 代码证据 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| IA-11 | 左栏搜索 | 输入过滤、退格恢复、清空恢复全量 | `fill('x')` → `Backspace` → `fill('')` | 树行数按查询变化，提示条出现/消失 | `connection-search.tsx`；`style.css` L746 `.db-conn-search-notice{display:flex;flex-wrap:wrap` | 夹具通过（LA-07 依赖） |
| IA-12 | 对象树 | 单击展开/折叠，方向键移动焦点 | `click`、`ArrowDown/Up/Left/Right` | `aria-expanded` 与焦点行变化 | `connection-tree-branch.tsx`；`tree-focus.ts` | 待复现 |
| IA-13 | 查询页签 | 单击切换、×关闭、悬停显现、方向键切换 | `click` / `ArrowRight` | 激活页签、页签数 | `workspace/parts/layout/workspace-tabs.tsx`（`WorkspaceTabs`） | ✅ 夹具通过（GA-03）：SQL 1→SQL 2、页签数 3→2、悬停关闭位 visible、ArrowRight 到「客户复购率」；右键菜单与宿主 SQL 页签条属通道 B |
| IA-14 | 结果页脚动作 | 复制/导出/分页可点，禁用态不可点 | `click` 每个按钮 | 剪贴板/下载事件/页码变化；`disabled` 时无事件 | `query-result-frame.tsx` 页脚 | 待复现 |
| IA-15 | toast | 关闭按钮可点，5s 自动消失 | `click('关闭提示')` / 等待 | toast 从 DOM 移除 | `workspace/shell/database-workspace.tsx` L305 `aria-label="关闭提示"` | 夹具通过 |
| IA-16 | 对话框 | `Esc` 关闭、`Tab` 焦点陷阱、主按钮可点 | `press('Escape')` / 循环 `Tab` | 覆盖层卸载；焦点不逃出；主按钮触发 | `dialog-frame.tsx`；`use-drawer-focus.ts` | 夹具通过（Esc 路径） |
| IA-17 | 右栏 dock 轨 | 点图标展开 264、再点收起 40 | `click` 轨内图标 | 右栏宽度 40 ↔ 264，图标 `aria-pressed` | `workspace-detail-dock.tsx` L31 `<ObjectDetailResizer onPointerDown={detail.startResize}/>`；`style.css` L702–706 `.db-detail-rail` | 真机 40 轨右边缘被裁切 |
| IA-18 | 分隔条 | 拖动改变左右栏宽，双击复位 | `mouse.move/down/move/up`；`dblclick` | 栏宽变化；复位值等于初始 | `pane-gutter.tsx`；`style.css` L478 `.db-pane-gutter` | 待复现 |
| IA-19 | 网格选择 | 单击选中行，`Shift` 连选，`Ctrl` 多选 | 真实点击 + 修饰键 | 选中行类名/计数变化 | `query-result-grid.tsx` 选择逻辑 | 待复现 |
| IA-20 | 快捷键作用域 | 网格内 `Ctrl+F` 不被宿主抢走；编辑器内查找是 `Ctrl+Alt+F`（设计 main-v2 第 759 行已作废：该行是树行；实际出处第 1311 行，宿主可能占用 `Ctrl+F`） | 网格聚焦按 `Control+f`；编辑器聚焦按 `Control+Alt+f`，再按 `Control+f` 验越界 | 查找 UI 归属正确：网格查找框获得焦点；编辑器出现 `.cm-panel.cm-search`，且焦点不被 `.db-grid-search` 抢走 | `query-result-grid.tsx` 第 92–111 行（排除 `.cm-editor, .db-sql-editor`） | ✅ 夹具通过：GA-08 Ctrl+F 聚焦查找框；GA-05-I1 Ctrl+Alt+F 浮层=1、Ctrl+F 未被抢焦点（旧判据误用 Ctrl+F，已纠正） |

## 3. 真实事件约束（实现方式）

行为断言禁止以下写法：

- 禁止用 `page.evaluate(() => element.click())` 代替真实点击；
- 禁止 `dispatchEvent(new KeyboardEvent(...))` 伪造按键；
- 禁止直接调用 React props/handler 或改组件 state；
- 禁止用 `page.fill()` 代替逐字输入来验证「退格/受控值」问题（`fill` 是整体赋值，不经过按键路径）。

推荐写法（与 `scripts/ui-whole-page-acceptance.mjs` 中 BHV-01–05 一致）：

```js
await cell.click()
await page.keyboard.press('Control+f')
const focused = await findInput.evaluate(node => node === document.activeElement)
await page.keyboard.type('1000')
await page.keyboard.press('Backspace')
await page.keyboard.press('Escape')
```

列宽拖拽：

```js
const box = await handle.boundingBox()
await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2)
await page.mouse.down()
await page.mouse.move(box.x + box.width + 60, box.y + box.height / 2, { steps: 8 })
await page.mouse.up()
```

## 4. 本轮已落地的行为基线

`scripts/ui-whole-page-acceptance.mjs` 在 S1「有数据」整页场景执行 BHV-01–BHV-05，产物写入 `artifacts/ui/whole-page/summary.json`：

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| BHV-01 `Ctrl+F` 聚焦 | pass | 夹具内活动元素为查找框 |
| BHV-02 逐字输入 | pass | 值 `"1000"` |
| BHV-03 退格 4 次 | pass | 值 `""` |
| BHV-04 命中计数 | pass | `1/42` |
| BHV-05a `Esc` 清空并关闭 | 待复跑 | `visible === false` **且** 值 `""` **且** 焦点回 `.db-grid-scroll` **且** `Ctrl+F` 可重开（`escClosePass`） |
| BHV-05b 清除按钮 | 待复跑 | 值 `""` **且** 焦点留输入框 **且** 条仍可见（`clearKeepPass`） |

**假绿纠正（2026-11-14）**：旧 BHV-05 判据是 OR（`!visible || value===''`），「Esc 只清空不关闭」也能判绿，已废弃并拆成 BHV-05a / BHV-05b。反向验证脚本 `artifacts/ui/ui-gate/reverse-b13.mjs`：Esc 去掉关闭动作 → B13a 红；清除做成「清空并关闭」→ B13b 红；正常行为 → 绿，verdict `REVERSE-OK`。

**重要结论**：同一套代码在夹具里通过、在用户真实 1024 窗口失败，说明差异不在组件内部，而在**宿主集成层**（宿主全局 `Ctrl+F` 拦截、页脚插槽 portal 脱离网格 keydown 作用域、或宿主层输入法/只读属性）。因此 IA-01–IA-04 必须在「通道 B：宿主真机」复跑，不能以夹具通过结案。该结论同时否定了"有代码路径就等于可用"的验收口径。

## 5. 与区域清单的绑定

- 每个 IA 条目必须引用 01 的区域编号（如 IA-05 ↔ R-M50/R-M51，IA-17 ↔ R-M54）。
- 区域编号新增/改位时，对应 IA 条目必须同批复跑；只跑几何不跑行为视为未验收。
- 失败条目回写 01 的「行为」列，不允许只在 issue 里记录。

## 6. 场景矩阵回填（2026-11-14，第二阶段）

场景矩阵（S1–S6 × 1440/1024/575 × light/dark = 36 张）已产出，行为相关新增证据：

| 场景 | 断言 | 结果 | 与 IA 的关系 |
| --- | --- | --- | --- |
| S2 0 行 | 表头保留 + 空态块渲染 + 「重新执行」真实重跑 | pass（派发 2→3，仍 0 行） | IA-08 前置；重试派发已用真实点击验证 |
| S3 超长文本 | 显示截断 81 字符、`title` 完整 2001 字符 | pass | IA-15（详情预览）的取值前提 |
| S4 报错 | 回执卡「1 · 失败」+ SQL + 错误 + 「仅重试此条」真实重试 | pass（派发 5→6，仍 1 步失败） | 重试只重发该条，其余步骤不重跑 |
| S5 执行中 | 主按钮切「停止」，点击后回到「运行」 | pass（stopGone=true、runBack=true、无「执行中」） | IA-09 状态切换 + 回执终态已验；真实数据库取消信号属通道 B |
| S6 toast | 单条 toast 可见 | pass（单条） | 同屏两条需宿主通知，属 07 的回归缺口 |
| 575 窄屏 | 双页签按实现断点判定（分栏宽 <480） | skip（split=495） | 旧口径「575 必出双页签」作废，见 02 文档 |

**口径修正**：S2/S4/S5 已从「结构可见」升级为「真实点击 + 派发次数/终态变化」断言，明细见 07 §8。
