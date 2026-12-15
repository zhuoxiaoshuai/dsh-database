# 层叠断言清单

> 目的：把「toast 压住按钮行」「底部提示条与状态文字重叠」这类问题变成可机器判定、可复现的断言，而不是靠肉眼截图。
> 判定基准是**几何不相交 + 命中测试**，不是"看起来还行"。

## 1. 层清单（按当前实现取值）

| 编号 | 层 | 元素 / 选择器 | 定位与层级 | 证据 |
| --- | --- | --- | --- | --- |
| L01 | 工作区 toast | `.db-workspace-toast` | `absolute; bottom:57px; z-index:60` | `src/client/style.css` L133（基础 `.db-toast`）、L135（工作区覆盖 top:auto; bottom:80） |
| L02 | 宿主通知 | 宿主 DOM（不在插件内） | 未知 | 不可控，只能人工取证 |
| L03 | 模态遮罩 / 对话框 | `.db-overlay` | `absolute; inset:0; z-index:50` | `m14-10.css` L9 |
| L04 | 右键菜单 | `.db-context-menu` | `z-index:80` | `m14-17.css` L2 |
| L05 | 下拉 / 筛选菜单 | `.db-dropdown` | `position:absolute; right:0; top:var(--db-control-height); z-index:20` | `m04-01.css` L3 |
| L06 | 侧栏浮层 / 详情抽屉 | `.db-ai-executions ... is-drawer` / `.db-object-home-detail` | `z-index:41` | `style.css` L57、L237、L755 |
| L07 | 连接抽屉与遮罩 | `.db-object-sidebar` / `.db-connection-backdrop` | `z-index:42` / `z-index:40` | `style.css` L45、L38 |
| L08 | 拖拽悬浮卡片 | `.db-tree-drag-card` | `position:fixed; z-index:70` | `m02-11.css` L44 |
| L09 | 树行内操作按钮 | `.db-tree-conn-actions` / `.db-tree-folder-actions` | `z-index:1` | `style.css` L647、L666 |
| L10 | 吸顶表头 / 日期头 / AI 列表头 | `.db-grid th` / `.db-ai-day-head` / `.db-ai-list-head` | `sticky; z-index:1/2/3` | `style.css` L111、L250、L243 |
| L11 | 分栏分隔条 | `.db-pane-gutter` | `z-index:4` | `m09-09.css` L3 |
| L12 | 底部提示条 | `.db-command-hint` | 静态流（无定位） | `m14-33.css` L2 |
| L13 | 结果页脚 | `.db-query-result-foot` | 静态流，`min-height:24` | `m08-03.css` L3 |
| L14 | 状态栏 | `.db-shell-status` | 静态流，`flex-shrink:0`，`min-height:21` | `m09-10.css` L9（`.db-shell-status`） |
| L15 | 搜索命中提示条 | `.db-conn-search-notice` | 静态流，`flex-wrap:wrap` | `m01-07.css` L2 |
| L16 | tooltip | 原生 `title` / `Tooltip` 组件 | 无自定义层 | `src/client/workspace/parts/overlay/tooltip.tsx` |

> 注意：toast（z=60）目前高于模态遮罩（z=50），右键菜单（z=80）又高于 toast。这组相对顺序本身需要被断言固定下来，避免后续改样式时无意反转。

## 2. 不相交约束

| 编号 | 约束 | 涉及层 | 当前是否满足 | 判定式 |
| --- | --- | --- | --- | --- |
| LA-01 | toast 不与任务页签条相交 | L01 × 页签条 | **否**（top:16 落在 26px 页签条内） | `intersect(toast, taskstrip) == 0` |
| LA-02 | toast 只允许遮结果网格可视区；命令条 / 查找条 / 结果页脚 / 状态栏各自不相交，网格区允许相交但不得盖列头与滚动条且必须可关闭 | L01 × D8 判据 | **是**（夹具 1440×768：固定条全 0px²、列头 0px²、底边 80、可关闭；网格 10959px² 属允许项） | 固定条逐目标 `intersect <= 1px²`；网格区附加三条：不盖 `thead`/`.db-grid th` 并集、不盖横纵滚动条、toast 能自动消失或手动关闭；底边 = 80 ± 1 并记录实测值。实现见 `scripts/ui-region-gate.mjs#checkToastOverlap`，常量见 `scripts/lib/acceptance-shared.mjs#TOAST_FIXED_TARGETS`；裁决见 `deviations.md` D8 |
| LA-03 | toast 不与结果头动作相交 | L01 × R-M28 | 是（结果区在下方），随布局变化复核 | `intersect(toast, resActions) == 0` |
| LA-04 | toast 不与状态栏相交 | L01 × L14 | 是（顶对齐） | `intersect(toast, statusbar) == 0` |
| LA-05 | toast 不与结果页脚动作组相交 | L01 × 页脚按钮 | 是；矮视口需复核 | `intersect(toast, footActions) == 0` |
| LA-06 | 两条 toast 同屏时垂直堆叠，间距 ≥ 8px，总高 ≤ 视口 24% | L01 × L02 | 未知（插件只支持单条） | `overlap(t1,t2)==0 && gap>=8` |
| LA-07 | 搜索提示条不覆盖树首行 | L15 × 树 | 是（同在流内） | `intersect(notice, firstTreeRow) == 0` |
| LA-08 | 结果页脚动作组与文本不重叠（575 允许换行） | L13 内部 | 需实测（既有 wrap 规则） | 同行：`gap>=8`；换行：两行矩形不相交 |
| LA-09 | 命令提示条与结果页脚不重叠 | L12 × L13 | 需实测 | `hint.bottom <= foot.top + 1` |
| LA-10 | 状态栏与命令提示条 / 结果页脚不重叠 | L14 × L12/L13 | 需实测 | `status.top >= max(hint.bottom, foot.bottom) - 1` |
| LA-11 | 工作区内容不越出 `.db-workbench` 边界 | 全部 | 需实测 | 子元素 `right <= wb.right + 1 && bottom <= wb.bottom + 1` |
| LA-12 | 下拉菜单不被视口或滚动容器裁切 | L05 | 需实测 | 菜单矩形包含于最近 `overflow != visible` 祖先的内容盒 |
| LA-13 | 抽屉打开时主内容不可点击 | L06/L07 × 主内容 | 是（backdrop z=40） | 抽屉中心点 `elementFromPoint` 命中抽屉；主内容中心点命中 backdrop |
| LA-14 | 分隔条内不得有按钮；收起/展开入口位于结果头动作组或面板头部 | L11 | 是（设计 main-v2#L222 `.split` 仅 4px 线 + 26×2 握把，无按钮） | `.db-pane-gutter` 内 `button` 数 = 0；收起/展开按钮矩形 ⊆ 其所属面板头部；不与 gutter 命中区重叠。更正记录（2026-11-14）：原断言以「按钮就在 gutter 里」为前提，方向错误，已按设计改正 |
| LA-15 | 吸顶表头不被行内容覆盖 | L10 × 单元格 | 需实测 | 滚动到底后 `th` 可见且 `elementFromPoint(th 中心)`.closest('th') 成立 |
| LA-16 | 模态打开时 toast 不覆盖对话框主按钮 | L01 × L03 | 需实测（z 60 > 50） | `intersect(toast, dialogPrimaryButton) == 0` |

## 3. 机器判定方法

### 3.1 几何相交

```text
intersect(a, b) = max(0, min(a.right, b.right) - max(a.left, b.left))
                * max(0, min(a.bottom, b.bottom) - max(a.top, b.top))
```

- 先过可见性闸门：`el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })` 为真且 `rect.width > 0 && rect.height > 0`；零尺寸元素直接跳过，避免隐藏元素误报。
- 父子包含关系要先排除：若 A 是 B 的祖先或后代，则不计入相交（例如 toast 是 workbench 的子节点）。
- 容差：1px（亚像素取整）。

### 3.2 命中测试（遮挡的真实判定）

对每个待保护控件取中心点与四角内缩 2px 的点，调用 `document.elementFromPoint(x, y)`：

- 命中结果是该控件自身或其后代 → 未被遮挡；
- 命中结果是 toast / 菜单 / 抽屉 → 判定被遮挡，失败信息带上遮挡层编号；
- 控件被滚动容器裁切时先滚入视口再测，测完还原。

### 3.3 裁切检查

从元素向上找第一个 `overflow` 不为 `visible` 的祖先，断言元素矩形包含于该祖先 padding box 内；`position:fixed` 元素改用视口判定。

### 3.4 层级顺序

不解析 CSS 字符串，直接用 `elementFromPoint` 验证最终命中结果（z-index 会被 stacking context 影响，源码扫描不可靠）。对 L01/L03/L04 需要额外断言相对顺序：

- 模态打开时，对话框主按钮中心点命中按钮（而不是 toast）；
- 右键菜单打开时，菜单项中心点命中菜单项；
- toast 关闭按钮中心点命中关闭按钮。

### 3.5 矩阵与稳定性

- 视口：1440×900（主）、1024×768（窄）、575×800（真实右栏）；主题：light / dark。
- 状态：默认、滚动到底、toast 出现中、抽屉打开、右键菜单打开。
- 稳定性：`document.fonts.ready` + 连续两帧节点数与关键矩形一致后再测量；`prefers-reduced-motion: reduce`。
- 每次运行输出 `summary.json`，失败项必须包含：约束编号、涉及区域编号、两个矩形、命中元素描述。

## 4. 反向验证（防假绿）

每新增一条约束，必须构造一次**应当失败**的场景来证明断言有效：

| 约束 | 反向构造 | 期望 |
| --- | --- | --- |
| LA-01/LA-02 | 临时把 toast 改回 `top:16px`（当前就是） | 断言必须失败并输出 L01 与页签条/命令条矩形 |
| LA-02（多目标） | 逐个把 toast 移到与某一目标（页脚 / 状态栏 / 网格可视区 / 编辑器可视区 / 查找条）重叠的位置 | 该目标相交面积 >1px²，断言失败并在 detail 列出全部 6 个目标的面积 |
| LA-07 | 把搜索提示条改为 `position:absolute; top:0` | 断言失败 |
| LA-08 | 在 575 视口给页脚动作组去掉 `flex-wrap` | 断言失败（动作被裁切/越界） |
| LA-09/LA-10 | 给命令提示条加负 `margin-bottom` | 断言失败 |
| LA-12 | 把菜单宽度改为 `min-width: 900px` | 断言失败 |
| LA-14 | 把分隔条按钮 `pointer-events` 放开到 gutter 外 | 断言失败 |

反向构造只在临时副本上做，不改仓库文件；验证完必须还原并重跑全量。

## 5. 当前已知必然失败的项

- **LA-01 / LA-02**：`.db-workspace-toast` 原固定 `top:16px`（旧稿 L122 已删；现 `style.css` L135 `top:auto;bottom:80px`），页签条 26px、命令条紧随其后，toast 必然覆盖两者。命令条这一半已在实施侧修复（toast 移至底部）。**原判据（只测 toast × 命令条）存在遗漏**：夹具 1440×768 扩测后实测 ∩ 结果网格 = 8992px²、∩ 查找条 = 4215px²，命令条 0px² 不能作为通过证据（此留痕保留）。D8 裁决把口径改为「固定条 0px² / 网格可视区允许相交但不得盖列头与滚动条且必须可关闭 / 底边 80」；2026-11-15 夹具实测固定条全 0px²、列头 0px²、底边 80（Δ0）、可关闭，LA-02 转绿。真机 1024×775 档仍走通道 B。
- **LA-10**：状态栏 `min-height:21px`（`m09-10.css` L9）与命令提示条（`m13-05.css` L2 `padding:4px 12px`）在矮视口下先由 flex 压缩结果区，挤压顺序取决于外层容器，需整页基线确认是否真的重叠；本轮不做结论，列为必测。
