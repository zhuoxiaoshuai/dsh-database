# 我方界面结构树（源码枚举）

> 用途：与 Navicat 结构树做逐节点差集，定位「没有归属模块」与「无断言覆盖」的界面区域。
> 归属结论已由 [ownership-patch-rev1.md](ownership-patch-rev1.md) 给出，本文件只负责「有什么」。
> 性质：只读枚举。本轮不改源码、不改设计稿、不改 `modules.json`。
> 生成时间：2026-11-15。

## 0. 口径与判定规则

| 项 | 取值来源 | 判定规则 |
| --- | --- | --- |
| 层级 | 与 Navicat 结构树对齐 | L0 窗口 / L1 左栏 / L2 中栏 / L3 结果区 / L4 右栏 / L5 状态栏 / L6 弹层；另设 `DS` 分支承载 Kafka/Redis/Nacos/Oracle 数据源变体 |
| 代码锚点 | 源码首处渲染该 DOM 的 `文件:行` | 行号取该节点所在 JSX 行，非组件定义行 |
| 样式分片 | `src/client/style.css` 按 `src/client/styles/manifest.json` 切分为 267 片 | 写 `mXX-NN` 表示 `src/client/styles/mXX-NN.css`；多片时列主片 + `等` |
| 所属模块 | `modules.json` 的 `files` 写集 | **节点的代码锚点文件属于哪个模块的写集，就记哪个模块**；不在任何写集内记「无归属」。该规则会与「视觉区域归属」不一致，这类不一致本身就是本报告的产出之一 |
| 断言 | `E-每模块验收句.md` 的 V/C/F/I 断言 id | `—` = 无任何语义断言；`部:xxx` = 仅被某条断言间接覆盖（如只测了几何尺寸）；`mXX-Vn` = 有直接断言 |

规模基线（本轮实测）：

- 模块 15 个（m00–m14），`modules.json` 内 `verify.checks` 共 91 条；`E-每模块验收句.md` 列出断言条目 217 条（V/C/F/I 四类）。
- 样式分片 267 片，归属 15 个模块。
- `src/client` 下非测试 TS/TSX 文件 229 个，其中 **87 个不在任何模块写集内**。
- 源码中使用的 `db-*` class 572 个（排除 CSS 变量名）。

灰色地带说明：

1. `m00-V2/V3` 是对全部路由做 DOM 指纹/哈希比对，属于「整页级」断言，不视作任何单个节点的语义断言；本表凡写 `—` 的节点仍受指纹约束。
2. `src/client/style-css.ts` 是构建产物，样式分片以 `style.css` 行区间为准。
3. 数据源变体（Kafka/Redis/Nacos）复用同一套 `ResourceList/SearchTree` 外壳，结构树只展开到「列表—行—详情—结果」四层，未逐字段展开。

## 1. 结构树（缩进总览）

图例：`[mXX]` 代码归属模块；`(无)` 无归属；`✓` 有直接断言；`△` 仅间接断言；`✗` 无断言。

```text
L0 窗口
├─ 工作台根 .db-shell                          [m09] ✗
├─ 主体两栏 .db-shell-body                     [m09] ✗
│  ├─ 左栏 .db-object-sidebar                  [m09] △ m09-V6
│  │  └─ …（见 L1）
│  ├─ 左栏折叠轨/拖拽缝 .db-pane-gutter        [m09] ✓ m09-V3/V4/I1/I2
│  ├─ 窄屏连接抽屉遮罩 .db-connection-backdrop (无) ✗
│  ├─ 窄屏抽屉关闭   .db-connection-drawer-close [m09] ✗
│  ├─ 窄屏抽屉触发   .db-connection-trigger    [m09] ✗
│  └─ 中栏 .db-shell-pane                      [m09] ✗
├─ 全局 Tooltip 层 .db-tooltip-layer           (无) ✗
└─ 全局 Toast      .db-toast                   (无) ✗

L1 左栏
├─ 工具条 .db-sidebar-toolbar                  [m01] ✓ m01-V1…
│  ├─ 标题行 .db-sidebar-head                  [m01] ✓ m01-V1
│  ├─ 标题 .db-sidebar-title                   [m01] ✓ m01-V6
│  ├─ 工具组 .db-sidebar-tools                 [m01] ✓ m01-V5
│  ├─ 新建连接                                 [m01] ✓ m01-I3
│  ├─ 新建文件夹 / 刷新目录                     [m01] ✗
│  └─ 搜索行 .db-catalog-search                [m01] ✓ m01-V2/V3/V4/C1/F1/I1/I2
│     ├─ 清除按钮                              [m01] ✓ m01-I1
│     ├─ 搜索提示条 .db-conn-search-notice     (无) ✗
│     ├─ 搜索进度 / 搜索全部                    (无) ✗
├─ 树根 .db-conn-tree                          [m02] △ m02-F3
│  ├─ 文件夹行 .db-tree-folder-row             [m02] ✓ m02-V9/C1…/F1…/I3
│  ├─ 文件夹更多按钮 .db-tree-folder-actions   [m02] ✓ m02-F2
│  ├─ 文件夹右键菜单（L6）                      [m02] ✓ m02-F2
│  ├─ 连接行 .db-tree-conn-row                 [m02] △ m02-I2
│  │  ├─ 方言标记 .db-tree-dialect-mark        [m02] ✗
│  │  ├─ 状态点 .db-tree-status                [m02] ✗
│  │  ├─ 连接名 .db-tree-label                 [m02] ✓ m02-V8
│  │  └─ hover 动作 / 溢出菜单                  [m02] ✗
│  ├─ 新建连接草稿行 .db-tree-draft-row        [m02] ✗
│  ├─ 拖拽插入线 .db-tree-insert               [m02] ✗
│  ├─ 根投放区 .db-tree-root-drop              [m02] ✗
│  ├─ 拖拽悬浮卡 .db-tree-drag-card            [m02] ✗
│  ├─ 文件夹选择弹层 .db-folder-choice-list     [m02] ✗
│  ├─ schema 节点 .db-schema-node              [m02] ✗
│  ├─ 表/视图分组 .db-object-group             [m02] ✗
│  ├─ 表节点 .db-table-node                    [m10] ✓ m10-F1/F2
│  ├─ 字段/索引夹 .db-meta-folder              [m10] ✗
│  ├─ 叶子行 .db-tree-leaf / .db-tree-stat     [m10] ✗
│  ├─ 查询分组 .db-queries-node                [m04] ✓ m04-F4/F5
│  ├─ 查询项 .db-query-node                    [m04] ✓ m04-F4/F5
│  ├─ 空态/提示 .db-tree-hint                  [m02] ✗
│  └─ 层级连接线 .db-tree-row::before          [m02] ✓ m02-I4

L2 中栏
├─ 源工作区根 .db-source-workspace             (无) ✗
├─ 页级工具条槽 .db-shell-top                  (无) ✗
├─ 工作台主体 .db-shell-main                   (无) ✗
├─ 任务页签条 .db-task-strip                   [m09] ✓ m09-V1/V2/F1
│  ├─ 新建任务入口                             [m09] ✓ m09-F1
│  ├─ 页签列表 .db-query-tabs                  [m09] ✓ m09-V1
│  ├─ 页签 .db-query-tab                       [m09] ✓ m09-V1/V2/I3
│  ├─ 页签标题 .db-task-label                  [m09] ✓ m09-V2
│  ├─ 脏点 .db-unsaved-dot                     [m09] ✓ m09-V1/F2
│  ├─ 关闭按钮                                 [m09] ✓ m09-V1/F2
│  └─ 任务列表溢出                             [m09] ✗
├─ 页签内容 .db-tab-body                       (无) ✗
├─ 分栏行 .db-shell-row / .db-shell-panes      (无) ✗
├─ SQL 页根 .db-sql-tab                        [m03] ✗
│  ├─ 命令条 .db-sql-toolbar                   [m03] ✓ m03-V1…V6/C1…C3
│  │  ├─ 运行/执行选中/停止 .db-primary        [m03] ✓ m03-V1/V2/F1
│  │  ├─ 解释                                 [m03] ✓ m03-F3
│  │  ├─ 格式化                               [m03] ✓ m03-F2
│  │  ├─ 保存 / 清空                          [m03] ✓ m03-F4
│  │  ├─ 分组分隔 .db-cmd-sep                  [m03] ✗
│  │  ├─ 保留上次结果 .db-sql-keep-result      [m03] ✗
│  │  ├─ 库选择器 .db-schema-picker            [m04] ✓ m04-V1…V9
│  │  ├─ 表选择器 .db-table-picker             [m04] ✓ m04-V1…V9/F1…
│  │  ├─ 模板选择器 .db-template-toolbar-picker [m04] ✓ m04-F5
│  │  └─ 选择器插入符 .db-picker-caret          [m04] ✗
│  ├─ 视图切换 .db-execution-view-switch       (无) ✗
│  ├─ 编辑器/结果分栏 .db-sql-split            (无) ✗
│  ├─ 编辑器行 .db-sql-editor-row              (无) ✗
│  ├─ 编辑器容器 .db-sql-editor                [m03] ✗
│  ├─ CodeMirror .db-editor                    [m05] ✓ m05-V1…V5
│  │  ├─ 行号栏                                [m05] ✓ m05-V1/V2
│  │  ├─ 语法高亮 token                        [m05] ✗
│  │  ├─ 补全浮层                              [m05] ✓ m05-I3
│  │  └─ 查找面板 / 编辑器右键菜单              [m05] ✓ m05-F3/I1/I2（菜单✗）
│  ├─ 表结构浮层 .db-structure-pane            [m10] ✗
│  └─ 编辑器-结果分隔 gutter                   [m09] ✓ m09-I1/I2

L3 结果区
├─ 结果框 .db-query-result-frame               [m06] ✓ m06-V1/V3/V6
│  ├─ 结果头 .db-query-result-head             [m06] ✓ m06-V1/V3/C3
│  │  ├─ 头动作组 .db-query-result-head-actions [m06] ✓ m06-V5/V6
│  │  ├─ 收起结果 / 复制结果                    [m06] △ m06-V5
│  │  ├─ 导出 CSV/JSON .db-result-export-actions (无) ✗
│  │  ├─ 更多导出菜单                          (无) ✗
│  │  └─ 删除结果                              [m06] ✓ m06-F3
│  ├─ 结果页签条 .db-query-result-tabs         [m06] ✓ m06-V2/V3/C2/F1/F2/F3/I1/I2
│  │  └─ 消息/摘要/结果 页签                    [m06] ✓ 同上
│  ├─ 结果集子页签 .db-query-result-secondary  [m06] ✓ m06-V4/F2/F3
│  ├─ 结果体 .db-query-result-body             [m06] ✗
│  ├─ 结果网格 .db-query-result-grid           [m07] ✓ m07-V7/V8
│  │  ├─ 滚动容器 .db-grid-scroll              [m07] ✓ m07-V7/V8
│  │  ├─ 表格 .db-grid                         [m07] ✓ m07-V1…V8
│  │  ├─ 行号列 .db-row-number                 [m07] ✓ m07-V1/V2
│  │  ├─ 表头 .db-grid-column-head             [m07] ✓ m07-V1/V3
│  │  ├─ 列选择 .db-grid-column-select         [m07] ✓ m07-F3
│  │  ├─ 列注释 .db-grid-column-comment        [m07] ✗
│  │  ├─ 排序 .db-grid-column-sort             [m07] ✓ m07-F2
│  │  ├─ 列宽拖拽 .db-object-column-resizer    [m07] ✓ m07-V5/V6
│  │  ├─ 单元格 .db-cell-text / .db-null       [m07] ✓ m07-F1/F3/V4
│  │  ├─ 单元格编辑器 .db-cell-editor          [m07] ✓ m07-F4
│  │  ├─ 草稿行 .db-draft-row                  [m07] ✗
│  │  ├─ 空态 .db-grid-empty                   [m07] △ m14-F3
│  │  └─ 重试 .db-grid-empty-retry             [m07] ✗
│  ├─ 查找条 .db-grid-search                   [m08] ✓ m08-V1/V2/V3
│  │  ├─ 输入框 / 计数 / 上下列 / Esc 提示      [m08] ✓ m08-V3/V4/F1/F2/F4
│  ├─ 单元格详情 .db-cell-detail-viewer        [m08] ✓ m08-V1/V6
│  │  ├─ 详情头 / 详情搜索                     [m08] △ m08-V1（搜索✗）
│  │  ├─ 详情编辑器 / 拖拽 / 预览条            [m08] ✓ m08-F3/I2/V6
│  ├─ 页脚 .db-query-result-foot               [m06] ✓ m08-V5/V7
│  │  ├─ 查找槽 .db-query-result-search-slot   [m08] ✓ m08-V2
│  │  ├─ 状态 .db-query-result-status          [m08] ✓ m08-V5/C1/C2
│  │  ├─ 摘要 .db-query-result-summary         [m06] ✓ m08-V5/F5
│  │  └─ 动作 .db-query-result-actions         [m06] ✓ m08-V7/V8/I3
│  ├─ 结果摘要页 .db-result-summary-pane       [m03] ✗
│  └─ 步骤 receipts / 重试动作                  [m03] ✗
└─ 结果恢复条 .db-result-restore               [m09] ✗

L4 右栏 / 对象页
├─ 详情容器 .db-object-home-detail             [m10] ✓ m09-V5/V6
│  ├─ 图标轨 .db-detail-rail                   [m10] ✓ m09-V5/F6
│  │  ├─ 轨道分隔 .db-detail-rail-sep          [m10] ✗
│  │  └─ 轨按钮 .db-detail-rail-btn            [m10] ✓ m09-F6
│  ├─ 详情页签条 .db-detail-tabs               [m10] ✗
│  │  └─ 页签 对象/字段/AI .db-detail-tab      [m10] △ m10-V2
│  ├─ 折叠按钮 .db-detail-tab-collapse         [m10] ✗
│  ├─ 对象段 .db-detail-object                 [m10] ✓ m10-V2/V3/V4/V6
│  ├─ 字段段 .db-detail-section                [m08] ✓ m10-V2/V5
│  ├─ 未知值 .db-detail-unknown                [m08] ✓ m10-V4
│  ├─ 注释盒 .db-detail-scroll                 [m08] ✓ m10-V5
│  ├─ AI 段                                   [m10] ✗
│  └─ 抽屉拖拽 .db-object-home-resizer         [m10] ✓ m10-I2
├─ 对象页 .db-object-home                      [m10] ✓
│  ├─ 标题 .db-resource-heading                (无) ✗
│  ├─ 工具条 .db-resource-toolbar              (无) ✗
│  ├─ 搜索框 .db-catalog-search                (无) ✗
│  ├─ 对象表 .db-object-list                   [m10] ✓ m10-V1
│  ├─ 过滤/分页 .db-result-pager               [m10] ✗
│  ├─ 工具组 .db-result-tools                  [m10] △ m03-F5
│  ├─ 子页签 .db-object-tab / .db-object-subnav [m10] ✗
│  └─ 编辑提示 .db-grid-edit-tip               [m10] ✗

L5 状态栏
├─ 状态栏 .db-shell-status                     (无) ✓ m09-V7/F5/F7
│  ├─ 连接段 / 状态点 / 状态文字               (无) ✓ m09-F5
│  ├─ 分隔 / 连接名 / 环境                     (无) △ m09-V7
│  └─ 结果信息 .db-shell-status-detail         (无) ✓ m09-F7

L6 弹层
├─ 对话框 .db-overlay / .db-dialog             (无) △ m14-F2（Esc）
│  ├─ 标题 / 主体 / 页脚                        (无) ✗
│  ├─ 连接弹窗 类型选择/字段组/记住密码          (无) ✗
│  ├─ 可见目录弹窗 .db-schema-filter-list      (无) ✗
│  ├─ 保存经验弹窗                             [m11] ✓ m11-F1
│  └─ 表结构维护弹窗                           [m10] ✗
├─ 右键菜单 .db-operation-menu                 (无) △ m02-F2（仅文件夹菜单）
│  └─ 菜单头 .db-menu-head                     (无) ✗
├─ 子菜单/帮助浮层 .db-popover-layer           (无) ✗
├─ 网格复制菜单 .db-grid-copy-menu             (无) ✗
├─ Tooltip 层 .db-tooltip-layer                (无) ✗
└─ Toast .db-toast                             (无) ✗

DS 数据源变体（L2/L3 的并列内容）
├─ Kafka：总览列表 [m12] ✓ m12-V1/V2；组详情卡 [m12] ✓ m12-V3；指标/页签 [m12] △
├─ Kafka：命令条 [m12] △ m03 几何；消息卡 .db-kafka-message [m12] ✓ m12-I3
├─ Redis：键树 .db-search-tree [m13] ✓ m13-V1；键表格 .db-redis-key-grid [m13] ✓ m13-V2/I1
├─ Redis：键详情 .db-redis-key-detail [m13] ✓ m13-V5；键卡片 [m13] ✗；底栏 [m13] ✓ m13-V1/V2
└─ Nacos：配置工作区 [m13] ✓ m13-V3/I2；配置资源 [m13] ✗；Oracle 值面板 [m13] △ m13-F3
```

## 2. 节点表

> `断言` 列：`—` 无；`部:` 间接覆盖；其余为直接断言 id。`模块` 列为 `无` 时，括号内注明其所在视觉区域，便于区分「区域有主、节点无主」。

### L0 窗口

| ID | 父 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 模块 | 断言 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L0-01 | — | 工作台根 | `.db-shell` | `workspace/shell/workbench-shell.tsx:178` | m09-02 | m09 | — |
| L0-02 | L0-01 | 主体两栏容器 | `.db-shell-body` | `workbench-shell.tsx:180` | m09-10 | m09 | — |
| L0-03 | L0-02 | 左栏容器 | `.db-object-sidebar` | `workbench-shell.tsx:185` | m10-01 | m09 | 部:m09-V6 |
| L0-04 | L0-02 | 左栏折叠轨/拖拽缝 | `.db-pane-gutter` | `workbench-shell.tsx:264` | m07-05 | m09 | m09-V3/V4/I1/I2 |
| L0-05 | L0-02 | 窄屏抽屉遮罩 | `.db-connection-backdrop` | `workbench-shell.tsx:181` | m03-01 | 无 | — |
| L0-06 | L0-05 | 抽屉关闭按钮 | `.db-connection-drawer-close` | `workbench-shell.tsx:186` | m01-02 | m09 | — |
| L0-07 | L0-02 | 抽屉触发按钮 | `.db-connection-trigger` | `workbench-shell.tsx:273` | m09-03 | m09 | — |
| L0-08 | L0-02 | 中栏容器 | `.db-shell-pane` | `workbench-shell.tsx:272` | m01-01 | m09 | — |
| L0-09 | L0-01 | 全局 Tooltip 层 | `.db-tooltip-layer` | `parts/overlay/tooltip.tsx:46` | m12-07 | 无 | — |
| L0-10 | L0-01 | 全局 Toast | `.db-toast` | `workspace/shell/database-workspace.tsx:300` | m14-10 | 无 | — |

### L1 左栏

| ID | 父 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 模块 | 断言 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L1-01 | L0-03 | 侧栏工具条 | `.db-sidebar-toolbar` | `shell/connection-tree-toolbar.tsx:19` | m03-01 等 | m01 | m01-V1/V2/V7/C2 |
| L1-02 | L1-01 | 标题行 | `.db-sidebar-head` | `connection-tree-toolbar.tsx:20` | 无独立规则 | m01 | m01-V1 |
| L1-03 | L1-02 | 标题「我的连接」 | `.db-sidebar-title` | `connection-tree-toolbar.tsx:21` | 无独立规则 | m01 | m01-V6 |
| L1-04 | L1-01 | 工具组 | `.db-sidebar-tools` | `connection-tree-toolbar.tsx:22` | 无独立规则 | m01 | m01-V5 |
| L1-05 | L1-04 | 新建连接 | `button.db-icon-button` | `connection-tree-toolbar.tsx:23` | m09-02 等 | m01 | m01-I3 |
| L1-06 | L1-04 | 新建文件夹 | `button.db-icon-button` | `connection-tree-toolbar.tsx:24` | m09-02 等 | m01 | — |
| L1-07 | L1-04 | 刷新目录 | `button.db-icon-button` | `connection-tree-toolbar.tsx:25` | m09-02 等 | m01 | — |
| L1-08 | L1-01 | 搜索行 | `.db-sidebar-search` | `connection-tree-toolbar.tsx:28` | 无独立规则 | m01 | m01-V2 |
| L1-09 | L1-08 | 搜索输入框 | `.db-catalog-search` | `controls/search-field.tsx:7` | m02-04 等 | m01 | m01-V3/V4/C1/F1/I1/I2 |
| L1-10 | L1-09 | 搜索清除按钮 | `.db-catalog-search button` | `search-field.tsx:12` | m02-04 | m01 | m01-I1 |
| L1-11 | L1-01 | 搜索提示条 | `.db-conn-search-notice` | `shell/connection-search.tsx:285` | m09-12 | 无 | — |
| L1-12 | L1-11 | 搜索进度段 | `.db-conn-search-text.is-progress` | `connection-search.tsx:285` | m09-12 | 无 | — |
| L1-13 | L1-11 | 「搜索全部」动作 | `.db-text-button` | `connection-search.tsx:299` | m09-12 | 无 | — |
| L1-14 | L0-03 | 树根 | `.db-conn-tree` | `shell/connection-tree-list.tsx:202` | m02-11 | m02 | 部:m02-F3 |
| L1-15 | L1-14 | 文件夹行 | `.db-tree-folder-row` | `connection-tree-list.tsx:145` | m09-12 等 | m02 | m02-V9/C1/C2/C3/F1/F2/F3/F4/I3 |
| L1-16 | L1-15 | 折叠箭头 | `.db-tree-twist` | `tree/tree-branch.tsx:51` | m02-10 | m02 | m02-V6/I1 |
| L1-17 | L1-15 | 文件夹更多按钮 | `.db-tree-folder-actions` | `connection-tree-list.tsx:170` | m09-13 | m02 | m02-F2 |
| L1-18 | L1-15 | 文件夹右键菜单（L6） | `.db-operation-menu` | `tree/tree-menu.tsx:18` | m14-12 | m02 | m02-F2 |
| L1-19 | L1-14 | 连接行 | `.db-tree-conn-row` | `shell/connection-tree-branch.tsx:86` | m02-11 | m02 | 部:m02-I2 |
| L1-20 | L1-19 | 方言标记 | `.db-tree-dialect-mark` | `connection-tree-branch.tsx:112` | m01-07 | m02 | — |
| L1-21 | L1-19 | 连接状态点 | `.db-tree-status` | `connection-tree-branch.tsx:116` | m02-22 | m02 | — |
| L1-22 | L1-19 | 连接名 | `.db-tree-label` | `connection-tree-branch.tsx:118` | m02-10 | m02 | m02-V8 |
| L1-23 | L1-19 | hover 动作组 | `.db-tree-conn-actions` | `connection-tree-branch.tsx:125` | m10-12 | m02 | — |
| L1-24 | L1-23 | 连接溢出菜单项 | `.db-operation-menu` | `connection-tree-branch.tsx:129-140` | m14-12 | m02 | — |
| L1-25 | L1-14 | 拖拽插入线 | `.db-tree-insert` | `connection-tree-list.tsx:216` | m10-13 | m02 | — |
| L1-26 | L1-14 | 根投放区 | `.db-tree-root-drop` | `connection-tree-list.tsx:220` | m02-11 | m02 | — |
| L1-27 | L0-03 | 拖拽悬浮卡 | `.db-tree-drag-card` | `connection-tree-list.tsx:223` | m10-13 | m02 | — |
| L1-28 | L1-14 | 文件夹选择弹层 | `.db-folder-choice-list` | `connection-tree-list.tsx:293` | m10-13 | m02 | — |
| L1-29 | L1-14 | 新建连接草稿行 | `.db-tree-draft-row` | `shell/connection-tree-draft.tsx:36` | m02-10 | m02 | — |
| L1-30 | L1-19 | schema 节点 | `.db-schema-node` | `schema-tree-node.tsx:100` | 无独立规则 | m02 | — |
| L1-31 | L1-30 | 表/视图分组 | `.db-object-group` | `schema-tree-node.tsx:121` | 无独立规则 | m02 | — |
| L1-32 | L1-31 | 表节点 | `.db-table-node` | `table-tree-node.tsx:110` | 无独立规则 | m10 | m10-F1/F2 |
| L1-33 | L1-32 | 字段/索引夹 | `.db-meta-folder` | `table-tree-node.tsx:131` | 无独立规则 | m10 | — |
| L1-34 | L1-33 | 叶子行 / 统计 | `.db-tree-leaf` / `.db-tree-stat` | `table-tree-node.tsx:148` / `:90` | m02-10 / 无 | m10 | — |
| L1-35 | L1-14 | 查询分组 | `.db-queries-node` | `sql/connection-tree.tsx:79` | 无独立规则 | m04 | m04-F4/F5 |
| L1-36 | L1-35 | 查询项 | `.db-query-node` | `sql/connection-tree.tsx:94` | 无独立规则 | m04 | m04-F4/F5 |
| L1-37 | L1-14 | 树空态/提示 | `.db-tree-hint` | `schema-tree-node.tsx:141` | m10-12 | m02 | — |
| L1-38 | L1-14 | 层级连接线 | `.db-tree-row::before` | `tree/tree-branch.tsx:35` | m02-10 | m02 | m02-I4 |

### L2 中栏

| ID | 父 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 模块 | 断言 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L2-01 | L0-08 | 源工作区根 | `.db-source-workspace` | `source/source-workspace.tsx:106` | m11-08 | 无 | — |
| L2-02 | L2-01 | 页级工具条槽 | `.db-shell-top` | `source-workspace.tsx:107` | m10-06 | 无 | — |
| L2-03 | L2-01 | 工作台主体 | `.db-shell-main` | `source-workspace.tsx:108` | m06-08 | 无 | — |
| L2-04 | L2-03 | 任务页签条 | `.db-task-strip` | `parts/layout/workspace-tabs.tsx:35` | m09-01 等 | m09 | m09-V1/V2/F1 |
| L2-05 | L2-04 | 新建任务入口 | `.db-task-actions.is-new` | `workspace-tabs.tsx:35` | m14-02 | m09 | m09-F1 |
| L2-06 | L2-04 | 页签列表 | `.db-query-tabs` | `workspace-tabs.tsx:37` | m14-02 等 | m09 | m09-V1 |
| L2-07 | L2-06 | 页签 | `.db-query-tab` | `workspace-tabs.tsx:47` | m09-02 | m09 | m09-V1/V2/I3 |
| L2-08 | L2-07 | 页签标题 | `.db-task-label` | `workspace-tabs.tsx:48` | m14-02 | m09 | m09-V2 |
| L2-09 | L2-07 | 未保存脏点 | `.db-unsaved-dot` | `workspace-tabs.tsx:48` | m14-06 | m09 | m09-V1/F2 |
| L2-10 | L2-07 | 关闭按钮 | `.db-query-tab button` | `workspace-tabs.tsx:49` | m09-02 | m09 | m09-V1/F2 |
| L2-11 | L2-04 | 任务列表溢出 | `.db-task-actions` | `workspace-tabs.tsx:51` | m14-02 | m09 | — |
| L2-12 | L2-03 | 页签内容 | `.db-tab-body` | `source-workspace.tsx:114` | m06-08 | 无 | — |
| L2-13 | L2-12 | 分栏行 | `.db-shell-row` | `source-workspace.tsx:111` | m08-06 | 无 | — |
| L2-14 | L2-13 | 分栏容器 | `.db-shell-panes` | `source-workspace.tsx:112` | m08-06 | 无 | — |
| L2-15 | L2-14 | SQL 页根 | `.db-sql-tab` | `sql-workspace-tab.tsx:605` | m09-09 | m03 | — |
| L2-16 | L2-15 | 命令条 | `.db-sql-toolbar` | `sql-run-workspace.tsx:161` | m03-06 等 | m03 | m03-V1/V2/V3/C1 |
| L2-17 | L2-16 | 运行/执行选中/停止 | `button.db-primary` | `sql-cmdbar.tsx:50-52` | m03-06 | m03 | m03-V1/V2/F1 |
| L2-18 | L2-16 | 解释 | `button.db-text-button` | `sql-cmdbar.tsx:54` | m03-16 | m03 | m03-F3 |
| L2-19 | L2-16 | 格式化 | `button.db-text-button` | `sql-cmdbar.tsx:55` | m03-16 | m03 | m03-F2 |
| L2-20 | L2-16 | 保存 | `button.db-text-button` | `sql-cmdbar.tsx:57` | m03-16 | m03 | m03-F4 |
| L2-21 | L2-16 | 清空 | `button.db-text-button` | `sql-cmdbar.tsx:58` | m03-16 | m03 | m03-F4 |
| L2-22 | L2-16 | 分组分隔 | `.db-cmd-sep` | `sql-cmdbar.tsx:53` | 无独立规则 | m03 | — |
| L2-23 | L2-16 | 保留上次结果 | `.db-sql-keep-result` | `sql-workspace-tab.tsx:670` | 无独立规则 | m03 | — |
| L2-24 | L2-16 | 库选择器 | `.db-schema-picker` | `sql-toolbar-schema-table.tsx:71` | m10-05 等 | m04 | m04-V1/V2/V3/V7 |
| L2-25 | L2-16 | 表选择器 | `.db-table-picker` | `sql-toolbar-schema-table.tsx:83` | m10-05 等 | m04 | m04-V4/V5/V6/V8/V9/F1/F2 |
| L2-26 | L2-16 | 模板选择器 | `.db-template-toolbar-picker` | `sql-toolbar-template-picker.tsx:100` | m14-46 | m04 | m04-F5 |
| L2-27 | L2-24 | 选择器插入符 | `.db-picker-caret` | `sql-toolbar-schema-table.tsx:63` | 无独立规则 | m04 | — |
| L2-28 | L2-15 | 视图切换 | `.db-execution-view-switch` | `source/execution-workbench.tsx:99` | m03-01 | 无 | — |
| L2-29 | L2-15 | 编辑器/结果分栏 | `.db-sql-split` | `execution-workbench.tsx:101` | m03-01 等 | 无 | — |
| L2-30 | L2-29 | 编辑器行 | `.db-sql-editor-row` | `execution-workbench.tsx:102` | m02-01 等 | 无 | — |
| L2-31 | L2-30 | 编辑器容器 | `.db-sql-editor` | `sql-run-workspace.tsx:191` | m08-06 | m03 | — |
| L2-32 | L2-31 | CodeMirror 根 | `.db-editor.cm-editor` | `editor.tsx:251` | m05-01 | m05 | m05-V1/V2/V3/V4/V5 |
| L2-33 | L2-32 | 行号栏 | `.cm-gutters` | `editor.tsx:181` | m05-03 | m05 | m05-V1/V2 |
| L2-34 | L2-32 | 语法高亮 token | `.db-editor .cm-content span` | `parts/theme/editor-theme.ts` | m05-01 | m05 | — |
| L2-35 | L2-32 | 补全浮层 | `.cm-tooltip-autocomplete` | `completion/interaction.ts:41` | m12-05 | m05 | m05-I3 |
| L2-36 | L2-32 | 查找面板 | `.cm-search` / `.db-cm-search-count` | `editor.tsx:36` / `:189` | 内联（editor.tsx） | m05 | m05-F3/I1/I2 |
| L2-37 | L2-32 | 编辑器右键菜单 | `.db-popover-layer` | `editor.tsx:252-257` | m12-05 | m05 | — |
| L2-38 | L2-15 | 表结构浮层 | `.db-structure-pane` | `table-structure-pane.tsx:72` | m14-29 | m10 | — |
| L2-39 | L2-29 | 编辑器-结果分隔条 | `.db-pane-gutter.is-horizontal` | `execution-workbench.tsx:104` | m07-05 | 无 | m09-I1/I2 |

### L3 结果区

| ID | 父 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 模块 | 断言 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L3-01 | L2-29 | 结果框 | `.db-query-result-frame` | `parts/layout/query-result-frame.tsx:81` | m06-03 | m06 | m06-V1/V3/V6 |
| L3-02 | L3-01 | 结果头 | `.db-query-result-head` | `query-result-frame.tsx:82` | m06-03 | m06 | m06-V1/V3/C3 |
| L3-03 | L3-02 | 头动作组 | `.db-query-result-head-actions` | `query-result-frame.tsx:84` | m03-03 | m06 | m06-V5/V6 |
| L3-04 | L3-03 | 收起结果 | `button[aria-label=收起结果]` | `query-result-frame.tsx:85` | m14-20 | m06 | 部:m06-V5 |
| L3-05 | L3-03 | 复制结果 | `button[aria-label=复制结果]` | `query-result-frame.tsx:89` | m06-04 | m06 | — |
| L3-06 | L3-03 | 导出 CSV/JSON | `.db-result-export-actions` | `results.tsx:44` | m14-20 | 无 | — |
| L3-07 | L3-06 | 更多导出菜单 | `.db-popover-layer` | `results.tsx:46` | m12-05 | 无 | — |
| L3-08 | L3-03 | 删除结果 | `button[aria-label=删除结果]` | `query-result-frame.tsx:93` | m06-04 | m06 | m06-F3 |
| L3-09 | L3-01 | 结果页签条 | `.db-query-result-tabs` | `query-result-frame.tsx:97` | m06-03 | m06 | m06-V2/V3/C2/F1/F2/F3/I1/I2 |
| L3-10 | L3-09 | 消息/摘要/结果 页签 | `[role=tab]` | `query-result-frame.tsx:99-109` | m06-03 | m06 | 同上 |
| L3-11 | L3-01 | 结果集子页签 | `.db-query-result-secondary` | `sql-result-section.tsx:9` | m06-05 | m06 | m06-V4/F2/F3 |
| L3-12 | L3-01 | 结果体 | `.db-query-result-body` | `query-result-frame.tsx:114` | m06-06 | m06 | — |
| L3-14 | L3-12 | 结果网格 | `.db-query-result-grid` | `query-result-grid.tsx:197` | m14-24 | m07 | m07-V7/V8 |
| L3-15 | L3-14 | 滚动容器 | `.db-grid-scroll` | `data-grid.tsx:200` | m07-01 | m07 | m07-V7/V8 |
| L3-16 | L3-15 | 表格 | `table.db-grid` | `data-grid.tsx:201` | m07-01 | m07 | m07-V1/V2/V3/V4/V5/V6/V7/V8 |
| L3-17 | L3-16 | 行号列 | `.db-row-number` | `data-grid.tsx:207` | m14-08 | m07 | m07-V1/V2 |
| L3-18 | L3-16 | 表头 | `.db-grid-column-head` | `data-grid.tsx:213` | m11-08 | m07 | m07-V1/V3 |
| L3-19 | L3-18 | 列选择按钮 | `.db-grid-column-select` | `data-grid.tsx:214` | m11-08 | m07 | m07-F3 |
| L3-20 | L3-18 | 列注释 | `.db-grid-column-comment` | `data-grid.tsx:215` | m11-08 | m07 | — |
| L3-21 | L3-18 | 排序按钮 | `.db-grid-column-sort` | `data-grid.tsx:217` | m11-08 | m07 | m07-F2 |
| L3-22 | L3-18 | 列宽拖拽 | `.db-object-column-resizer` | `data-grid.tsx:220` | m14-29 | m07 | m07-V5/V6 |
| L3-23 | L3-16 | 单元格文本 | `.db-cell-text` | `data-grid.tsx:193` | m08-06 | m07 | m07-F1/F3 |
| L3-24 | L3-23 | 空值标记 | `.db-null` | `data-grid.tsx:195` | m14-08 | m07 | 部:m08-C1 |
| L3-25 | L3-16 | 单元格编辑器 | `.db-cell-editor` | `data-grid.tsx:238` | m08-07 | m07 | m07-F4 |
| L3-26 | L3-16 | 新增草稿行 | `.db-draft-row` | `data-grid.tsx:229` | 无独立规则 | m07 | — |
| L3-27 | L3-15 | 网格空态 | `.db-grid-empty` | `data-grid.tsx:270` | m11-12 | m07 | 部:m14-F3 |
| L3-28 | L3-27 | 重试按钮 | `.db-grid-empty-retry` | `data-grid.tsx:272` | m11-12 | m07 | — |
| L3-29 | L3-14 | 查找条 | `.db-grid-search` | `grid-search/bar.tsx:46` | m03-05 等 | m08 | m08-V1/V2/V3 |
| L3-30 | L3-29 | 查找输入框 | `.db-grid-search-input` | `grid-search/bar.tsx:66` | m02-07 | m08 | m08-V3/F1 |
| L3-31 | L3-29 | 命中计数 | `.db-grid-search-count` | `grid-search/bar.tsx:92` | m10-10 | m08 | m08-V3/F1 |
| L3-32 | L3-29 | 上一个/下一个/关闭 | `.db-grid-search-btn` | `grid-search/bar.tsx:94` | m02-07 | m08 | m08-F2/F4 |
| L3-33 | L3-29 | Esc 提示 | `.db-grid-search-hint` | `grid-search/bar.tsx:97` | m10-22 | m08 | m08-V4 |
| L3-34 | L3-14 | 单元格详情 | `.db-cell-detail-viewer` | `cell-detail-viewer.tsx:165` | m02-07 | m08 | m08-V1/V6 |
| L3-35 | L3-34 | 详情头 | `.db-cell-detail-head` | `cell-detail-viewer.tsx:168` | m02-07 | m08 | 部:m08-V1 |
| L3-36 | L3-35 | 详情搜索 | `.db-cell-detail-search` | `cell-detail-viewer.tsx:171` | m14-25 | m08 | — |
| L3-37 | L3-34 | 详情编辑器 | `.db-cell-detail-editor` | `cell-detail-viewer.tsx:196` | m02-07 | m08 | m08-F3 |
| L3-38 | L3-34 | 详情拖拽 | `.db-cell-detail-resizer` | `cell-detail-viewer.tsx:166` | m02-07 | m08 | m08-I2 |
| L3-39 | L3-34 | 预览条 | `.db-cell-preview-bar` | `cell-detail-viewer.tsx:157` | m02-07 | m08 | m08-V6 |
| L3-40 | L3-01 | 结果页脚 | `.db-query-result-foot` | `query-result-frame.tsx:118` | m08-05 | m06 | m08-V5/V7 |
| L3-41 | L3-40 | 页脚查找槽 | `.db-query-result-search-slot` | `query-result-frame.tsx:121` | m14-21 | m06 | m08-V2 |
| L3-42 | L3-40 | 页脚状态 | `.db-query-result-status` | `sql-result-foot.tsx:25` | m03-04 | m08 | m08-V5/C1/C2 |
| L3-43 | L3-40 | 页脚摘要 | `.db-query-result-summary` | `query-result-frame.tsx:122` | m03-04 | m06 | m08-V5/F5 |
| L3-44 | L3-40 | 页脚动作 | `.db-query-result-actions` | `query-result-frame.tsx:123` | m06-04 | m06 | m08-V7/V8/I3 |
| L3-45 | L3-01 | 结果摘要页 | `.db-result-summary-pane` | `sql-workspace-tab.tsx:697` | m13-19 | m03 | — |
| L3-46 | L3-45 | 步骤 receipts / 重试 | `.db-sql-step-actions` | `sql-workspace-tab.tsx:729` | m09-09 | m03 | — |
| L3-47 | L2-29 | 结果恢复条 | `.db-result-restore` | `shell/pane-gutter.tsx:32` | m11-11 | m09 | — |

注：L3-13 为空号。原计划记录「结果头状态 chip」，核实 `query-result-frame.tsx:82-111` 与全仓均无 `.db-chip`，该节点并不存在，故删除且不复用编号（与 Navicat 差集时不应把它算作我方缺失项，它属于我方从未有的视觉元素）。

### L4 右栏 / 对象页

| ID | 父 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 模块 | 断言 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L4-01 | L0-02 | 详情容器（40 轨 / 264 面板） | `.db-object-home-detail` | `object-detail-pane.tsx:140` | m10-14 | m10 | m09-V5/V6 |
| L4-02 | L4-01 | 图标轨 | `.db-detail-rail` | `object-detail-pane.tsx:97` | m07-07 | m10 | m09-V5/F6 |
| L4-03 | L4-02 | 轨道分隔 | `.db-detail-rail-sep` | `object-detail-pane.tsx:99` | 无独立规则 | m10 | — |
| L4-04 | L4-02 | 轨按钮 | `.db-detail-rail-btn` | `object-detail-pane.tsx:98` | m07-07 | m10 | m09-F6 |
| L4-05 | L4-01 | 详情页签条 | `.db-detail-tabs` | `object-detail-pane.tsx:141` | m03-07 | m10 | — |
| L4-06 | L4-05 | 页签 对象/字段/AI | `.db-detail-tab` | `object-detail-pane.tsx:142` | m03-07 | m10 | 部:m10-V2 |
| L4-07 | L4-05 | 折叠按钮 | `.db-detail-tab-collapse` | `object-detail-pane.tsx:143` | m10-15 | m10 | — |
| L4-08 | L4-01 | 详情体 | `.db-detail-body` | `object-detail-pane.tsx:145` | m10-15 | m10 | — |
| L4-09 | L4-08 | 对象信息段 | `.db-detail-object` | `object-detail-pane.tsx:163` | m10-15 | m10 | m10-V2/V3/V4/V6 |
| L4-10 | L4-08 | 字段信息段 | `.db-detail-section` | `field-detail-pane.tsx:25` | m03-12 | m08 | m10-V2/V5 |
| L4-11 | L4-10 | 未知值 | `.db-detail-unknown` | `field-detail-pane.tsx:19` | m06-13 | m08 | m10-V4 |
| L4-12 | L4-10 | 注释盒（可滚动） | `.db-detail-scroll` | `field-detail-pane.tsx:21` | m06-13 | m08 | m10-V5 |
| L4-13 | L4-08 | AI 段空态 | `.db-detail-body .db-empty-state` | `object-detail-pane.tsx:151` | m12-07 等 | m10 | — |
| L4-14 | L4-01 | 抽屉拖拽 | `.db-object-home-resizer` | `object-detail-pane.tsx:93` | m10-14 | m10 | m10-I2 |
| L4-15 | L2-12 | 对象页根 | `.db-object-home` | `object-home.tsx:106` | m10-14 | m10 | 部:m10-V1 |
| L4-16 | L4-15 | 对象页标题 | `.db-resource-heading` | `layout/resource-list.tsx:12` | m13-11 等 | 无 | — |
| L4-17 | L4-15 | 对象页工具条 | `.db-resource-toolbar` | `layout/resource-toolbar.tsx:6` | m13-18 | 无 | — |
| L4-18 | L4-17 | 对象页搜索框 | `.db-catalog-search` | `controls/search-field.tsx:7` | m02-04 | m01 | — |
| L4-19 | L4-15 | 对象表 | `table.db-object-list` | `object-home.tsx:122` | m14-29 | m10 | m10-V1 |
| L4-20 | L4-15 | 过滤/分页 | `.db-result-pager` | `object-workspace.tsx:393` | m11-04 | m10 | — |
| L4-21 | L4-15 | 对象工具组 | `.db-result-tools` | `object-workspace.tsx:399` | m11-04 | m10 | 部:m03-F5 |
| L4-22 | L4-15 | 对象子页签 | `.db-object-tab` / `.db-object-subnav` | `object-workspace.tsx:359/362` | m08-06 | m10 | — |
| L4-23 | L4-15 | 编辑提示行 | `.db-grid-edit-tip` | `object-workspace.tsx:369` | m11-12 | m10 | — |

### L5 状态栏

| ID | 父 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 模块 | 断言 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L5-01 | L2-03 | 状态栏 | `.db-shell-status` | `source-workspace.tsx:120` | m08-06 | 无 | m09-V7/F5/F7 |
| L5-02 | L5-01 | 连接段 | `.db-shell-status-conn` | `source-workspace.tsx:121` | m13-18 | 无 | m09-F5 |
| L5-03 | L5-02 | 状态点 | `.db-shell-status-dot` | `source-workspace.tsx:122` | m13-18 | 无 | m09-F5 |
| L5-04 | L5-02 | 状态文字 | `.db-shell-status-state` | `source-workspace.tsx:123` | m13-18 | 无 | m09-V7/F5 |
| L5-05 | L5-01 | 分隔符 | `.db-shell-status-sep` | `source-workspace.tsx:124` | m13-18 | 无 | — |
| L5-06 | L5-01 | 连接名 | `.db-shell-status-name` | `source-workspace.tsx:125` | m13-18 | 无 | m09-F5 |
| L5-07 | L5-01 | 环境标记 | `.db-shell-status-env` | `source-workspace.tsx:126` | m13-18 | 无 | 部:m09-V7 |
| L5-08 | L5-01 | 结果信息尾注 | `.db-shell-status-detail` | `source-workspace.tsx:128` | m13-18 | 无 | m09-F7 |

### L6 弹层

| ID | 父 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 模块 | 断言 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L6-01 | L0-01 | 对话框容器 | `.db-overlay` / `.db-dialog` | `parts/overlay/dialog-frame.tsx:18-19` | m14-10 | 无 | 部:m14-F2 |
| L6-02 | L6-01 | 对话框标题 | `.db-dialog-heading` | `dialog-frame.tsx:16` | m14-10 | 无 | — |
| L6-03 | L6-01 | 对话框主体/页脚 | `.db-dialog-body` / `.db-dialog-footer` | `dialog-frame.tsx:17` | m14-12 | 无 | — |
| L6-04 | L6-01 | 连接弹窗类型选择 | `.db-connection-pick-grid` | `connection/connection-form.tsx:80` | m02-13 | 无 | — |
| L6-05 | L6-04 | 连接类型卡片 | `.db-connection-pick-card` | `connection-form.tsx:81` | m02-13 | 无 | — |
| L6-06 | L6-01 | 连接字段组 | `.db-connection-fields` | `connection-form.tsx:89` | m14-16 | 无 | — |
| L6-07 | L6-06 | 表单段标题 | `.db-form-section-title` | `connection-form.tsx:90` | m14-04 | 无 | — |
| L6-08 | L6-06 | 记住密码 | `.db-remember-row` | `connection-form.tsx:97` | m14-05 | 无 | — |
| L6-09 | L6-01 | 测试连接/保存 | `.db-dialog-footer button` | `connection-form.tsx:78` | m14-06 | 无 | — |
| L6-10 | L6-01 | 可见目录弹窗 | `.db-schema-filter-list` | `shell/visible-catalog-dialog.tsx:36` | m01-05 | 无 | — |
| L6-11 | L6-10 | 可见目录条目 | `.db-schema-filter-item` | `visible-catalog-dialog.tsx:39` | m01-05 | 无 | — |
| L6-12 | L6-01 | 保存经验弹窗 | `.db-dialog` | `save-experience-dialog.tsx:33` | m11-11 | m11 | m11-F1 |
| L6-13 | L6-01 | 表结构维护弹窗 | `.db-dialog` | `structure-form.tsx:39` | m14-12 | m10 | — |
| L6-14 | L0-01 | 右键菜单 | `.db-operation-menu` | `parts/overlay/menu.tsx:21` | m14-12 | 无 | 部:m02-F2 |
| L6-15 | L6-14 | 菜单标题 | `.db-menu-head` | `tree/tree-menu.tsx:18` | m14-12 | m02 | — |
| L6-16 | L0-01 | 子菜单/帮助浮层 | `.db-popover-layer` | `parts/overlay/action-menu.tsx:13` | m12-05 | 无 | — |
| L6-17 | L6-16 | 网格复制菜单 | `.db-grid-copy-menu` | `grid-copy/menu.tsx:94` | m11-08 | 无 | — |
| L6-18 | L0-01 | Tooltip 层 | `.db-tooltip-layer` | `parts/overlay/tooltip.tsx:46` | m12-07 | 无 | — |
| L6-19 | L0-01 | Toast | `.db-toast` | `shell/database-workspace.tsx:300` | m14-10 | 无 | — |

### DS 数据源变体（L2/L3 并列分支）

| ID | 父 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 模块 | 断言 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DS-01 | L2-01 | Kafka 总览根 | `.db-source-workspace` | `kafka/command-builder.tsx:188` | m11-08 | m12 | — |
| DS-02 | DS-01 | Kafka 组列表 / 行 | `.db-search-tree` / `.db-tree-row` | `kafka/overview.tsx:274` | m13-08 | m12 | m12-V1/V2 |
| DS-03 | DS-02 | 组详情卡 | `.db-kafka-overview-detail` | `kafka/overview.tsx:300` | m13-18 | m12 | m12-V3 |
| DS-04 | DS-03 | 内部 Topic 提示 | `.db-kafka-system-note` | `kafka/overview.tsx:304` | m06-11 | m12 | 部:m12-V2 |
| DS-05 | DS-03 | 指标卡条 / 页签 | `.db-kafka-tabs` | `kafka/overview.tsx:333` | m13-18 | m12 | 部:m12-V3 |
| DS-06 | DS-03 | 操作选择器 | `.db-kafka-operation-picker` | `kafka/overview.tsx:341` | m14-44 | m12 | — |
| DS-07 | DS-01 | Kafka 命令条 | `.db-sql-toolbar` | `kafka/query-workspace.tsx:79` | m03-06 | m12 | 部:m03-V1 |
| DS-08 | DS-01 | Kafka 命令输入 | `.db-command-editor` | `kafka/editor.tsx:60` | m13-07 | m12 | m12-V4 |
| DS-09 | DS-01 | Kafka 消息卡 | `.db-kafka-message` | `kafka/results.tsx:115` | m13-05 | m12 | m12-I3 |
| DS-10 | L1-14 | Redis 键树 | `.db-search-tree` | `tree/search-tree.tsx:36` | m13-08 | m02（实例归 m13） | m13-V1 |
| DS-11 | DS-10 | Redis 键表格 | `.db-redis-key-grid` | `redis/key-table.tsx:98` | m14-36 | m13 | m13-V2/I1 |
| DS-12 | DS-11 | Redis 键详情 | `.db-redis-key-detail` | `redis/overview.tsx:415` | m13-04 | m13 | m13-V5 |
| DS-13 | DS-12 | Redis 值编辑器 | `.db-redis-value` | `redis/key-string.tsx:40` | m14-35 | m13 | — |
| DS-14 | DS-12 | Redis 保存条 | `.db-redis-savebar` | `redis/key-string.tsx:48` | m10-16 | m13 | — |
| DS-15 | DS-12 | Redis 键卡片 | `.db-redis-key-card` | `redis/key-card.tsx:25` | m07-10 | m13 | — |
| DS-16 | L1-14 | Redis 底栏 | `.db-tree-foot-note` | `redis/overview.tsx:402` | m13-08 | m13 | m13-V1/V2 |
| DS-17 | DS-01 | Nacos 配置工作区 | `.db-nacos-config` | `nacos/workspace.tsx:192` | m12-07 | m13 | m13-V3/I2 |
| DS-18 | DS-17 | Nacos 配置资源项 | `.db-nacos-config-resource` | `nacos/workspace.tsx:288` | m12-02 | m13 | — |
| DS-19 | DS-17 | Nacos 配置编辑器 | `.db-nacos-editor` | `nacos/config-editor.tsx:41` | m14-37 | m13 | — |
| DS-20 | DS-01 | Oracle 值面板 | `.db-oracle-value-panel` | `oracle-value-panel.tsx:190` | m14-53 | m13 | 部:m13-F3 |
| DS-21 | DS-20 | Oracle 属性文本 | `.db-oracle-attr-text` | `oracle-value-panel.tsx:196` | 无独立规则 | m13 | — |

## 2A. 模块 × 层级 覆盖矩阵（按 mXX 反查「有没有拉下」）

> 与 §2 是同一份数据的另一种切法：§2 按界面层级读，本节按模块读。节点数只统计 §2 表里「模块」列等于该 mXX 的节点；「直断」= 有直接断言 id（`部:` 与 `—` 都不算）。全表 204 个节点：模块持有 159，无归属 45。

| 模块 | 名称 | 节点数 | 覆盖层级 | 直断/节点 | 该模块视区内但不属它（需确认是否漏项） |
| --- | --- | --- | --- | --- | --- |
| m00 | 基线边界重构与 CSS 拆分 | 0 | — | — | 无独占节点：只产出样式基线，界面节点全部由他模块持有。分片被引用 ≠ 节点有主 |
| m01 | 侧栏头部与搜索条 | 10 | L1 | 8/10 | L1-11~13 搜索提示条/进度/搜索全部落在 `connection-search.tsx`，该文件无写集 |
| m02 | 左树层级与文件夹 | 20 | L1 | 6/20 | L1-32~36 表节点/字段夹/叶子/查询项已分给 m10、m04；L1-11~13 搜索提示条同 m01 缺口 |
| m03 | 命令条主区与执行编排 | 12 | L2、L3 | 6/12 | L2-28~30 视图切换/分栏/编辑器行在 `execution-workbench.tsx`，无写集；L2-23、L3-45/46 有主但零断言 |
| m04 | 命令条选择器与下拉浮层 | 6 | L1、L2 | 5/6 | L2-27 选择器插入符：无独立样式、无断言 |
| m05 | SQL 编辑器与查找 | 6 | L2 | 4/6 | L2-31 编辑器容器归 m03；L2-34 语法高亮 token、L2-37 右键菜单零断言 |
| m06 | 结果区头部与子页签 | 13 | L3 | 10/13 | L3-06/07 导出动作在 `results.tsx`，无写集；L3-05 复制结果零断言 |
| m07 | 结果网格与网格 Ctrl+F 作用域 | 15 | L3 | 10/15 | L3-20 列注释、L3-26 新增草稿行、L3-28 重试按钮零断言 |
| m08 | 结果底部条带（查找条/单元格详情/页脚） | 16 | L3、L4 | 14/16 | L3-36 详情搜索零断言；L4-10~12 在右栏但仍归 m08（字段信息段），跨栏归属需在设计稿标注 |
| m09 | 工作区框架（页签条/分栏/右栏 dock/状态行） | 17 | L0、L2、L3 | 9/17 | **L5 状态栏 8 个节点全部无写集**，却是 m09-V7/F5/F7 的断言落点；L3-47 结果恢复条零断言 |
| m10 | 对象页与对象详情抽屉 | 22 | L1、L2、L4、L6 | 7/22 | L4-16~18 对象页标题/工具条/搜索框无写集；L4-05/07/08 页签条/折叠/详情体、L6-13 结构维护弹窗零断言 |
| m11 | 查询页与经验库 | 1 | L6 | 1/1 | 查询页主体 `sql/queries-page.tsx` **本就在 m11 写集**（此处早前判断有误）；树里只枚举了保存经验弹窗，属**枚举漏项**而非无主，见 `ownership-patch-rev1.md` §4 |
| m12 | Kafka 工作区 | 9 | DS | 4/9 | DS-01 根节点、DS-06 操作选择器零断言 |
| m13 | Redis / Nacos / Oracle 工作区 | 12 | DS | 5/12 | DS-13~15 Redis 写值链路、DS-18/19 Nacos、DS-21 Oracle 属性文本全部零断言 |
| m14 | 全局主题与基础件 | 0 | — | — | 无独占节点：`m14-*` 分片以共享基础件形式散落在 40+ 节点，按写集规则不构成归属；其 7 条断言实际落在无主文件（见 §5） |
| 无 | 无归属 | 43 | L0–L6 | 8 直断 + 2 部 | 明细见 §3；45 为初稿口径，复核后为 43，见 `ownership-patch-rev1.md` §0 |

三条结论：

1. **m00 / m14 零节点是体系设计的结果，不是遗漏**：它们是基线分片与基础件层。代价是「视觉上有主、结构上无主」——改这两个模块的分片不会触发任何界面节点的评审。
2. **最严重的模块级缺口是 m09 状态栏**：8 个节点在跑断言（m09-V7/F5/F7），但写集里没有 `source-workspace.tsx`，改坏了没人拦。这类「反向缺口」比纯无归属更危险，见 §5。（m11 查询页经复核本就在写集，已从反向缺口剔除。）
3. **L2 中栏骨架存在结构性空洞**：`.db-source-workspace`/`.db-shell-top`/`.db-shell-main`/`.db-tab-body`/`.db-shell-row`/`.db-shell-panes`/`.db-execution-view-switch`/`.db-sql-split`/`.db-sql-editor-row` 共 9 个节点无任何模块持有，等于整个中栏的容器层没有 owner。

## 3. 缺口清单 A：完全没有模块归属的节点

判定：节点代码锚点所在文件不在任何模块的 `files` 写集内。共 87 个无主文件，下表只列有 UI 结构的节点。

> 复核更正：本表初稿 45 条，比对 `modules.json` 后剔除 3 条误报（L0 窄屏抽屉遮罩 → m09、L4 对象页搜索框 → m01、L6 菜单标题 → m02），补入 1 条漏报（`.db-pane-gutter.is-horizontal`，锚点 `execution-workbench.tsx:104`），实际 **43** 条。逐条目标模块见 `ownership-patch-rev1.md` §1。

| 区域 | 节点 | DOM 选择器 | 代码锚点 | 样式有无 | 备注 |
| --- | --- | --- | --- | --- | --- |
| L0 | 窄屏抽屉遮罩 | `.db-connection-backdrop` | `workbench-shell.tsx:181` | m03-01 有 | 复核后归 m09（锚点文件在 m09 写集） |
| L0 | 全局 Tooltip 层 | `.db-tooltip-layer` | `overlay/tooltip.tsx:46` | m12-07 有 | 全站 title 委托都落在这里 |
| L0 | 全局 Toast | `.db-toast` | `database-workspace.tsx:300` | m14-10 有 | 所有操作反馈出口 |
| L1 | 搜索提示条（进行中/无结果/搜索全部） | `.db-conn-search-notice` | `connection-search.tsx:285` | m09-12 有 | 搜索状态机的可见部分 |
| L1 | 搜索进度 / 搜索全部动作 | `.db-conn-search-text.is-progress` / `.db-text-button` | `connection-search.tsx:285/299` | m09-12 有 | |
| L2 | 源工作区根 | `.db-source-workspace` | `source-workspace.tsx:106` | m11-08 有 | 承载全部页签内容 |
| L2 | 页级工具条槽 | `.db-shell-top` | `source-workspace.tsx:107` | m10-06 有 | |
| L2 | 工作台主体 | `.db-shell-main` | `source-workspace.tsx:108` | m06-08 有 | |
| L2 | 页签内容 / 分栏行 / 分栏容器 | `.db-tab-body` / `.db-shell-row` / `.db-shell-panes` | `source-workspace.tsx:111-114` | m08-06 有 | |
| L2 | 视图切换 / 编辑器-结果分栏 / 编辑器行 | `.db-execution-view-switch` / `.db-sql-split` / `.db-sql-editor-row` | `execution-workbench.tsx:99-102` | m03-01 有 | 中栏骨架整体无主 |
| L3 | 导出 CSV/JSON + 更多导出菜单 | `.db-result-export-actions` / `.db-popover-layer` | `results.tsx:44-46` | m14-20 有 | |
| L4 | 对象页标题 | `.db-resource-heading` | `layout/resource-list.tsx:12` | m13-11 有 | 对象页、Kafka、Redis 共用 |
| L4 | 对象页工具条 | `.db-resource-toolbar` | `layout/resource-toolbar.tsx:6` | m13-18 有 | 搜索/操作组/工具组都在这 |
| L4 | 对象页搜索框 | `.db-catalog-search` | `controls/search-field.tsx:7` | m02-04 有 | 文件属 m01，节点在 L4 复用 |
| L5 | 整条状态栏（8 个节点） | `.db-shell-status*` | `source-workspace.tsx:120-128` | m13-18 有 | m09 有断言但无写集，见 §5 |
| L6 | 对话框骨架（容器/标题/主体/页脚） | `.db-overlay` / `.db-dialog` / `.db-dialog-heading` | `dialog-frame.tsx:16-19` | m14-10 有 | 所有弹窗的公共底座 |
| L6 | 连接弹窗全部字段 | `.db-connection-pick-grid` / `.db-connection-fields` / `.db-remember-row` | `connection-form.tsx:79-97` | m02-13 有 | |
| L6 | 可见目录弹窗 | `.db-schema-filter-list` / `.db-schema-filter-item` | `visible-catalog-dialog.tsx:36-39` | m01-05 有 | |
| L6 | 右键菜单骨架 | `.db-operation-menu` / `.db-menu-head` | `overlay/menu.tsx:21` / `tree-menu.tsx:18` | m14-12 有 | 仅 folder 菜单有 m02 断言 |
| L6 | 子菜单/帮助浮层 | `.db-popover-layer` | `overlay/action-menu.tsx:13` | m12-05 有 | |
| L6 | 网格复制菜单 | `.db-grid-copy-menu` | `grid-copy/menu.tsx:94` | m11-08 有 | |
| L6 | Tooltip / Toast 见 L0 | — | — | — | 同一出口，重复列出便于按层排查 |

补充：`maintenance-toggle.tsx` 之外的查询页文件、`ai-control-bar.tsx`、`mysql.tsx`、`workspace-sources.tsx` 也在无主集合内；`queries-page.tsx` 本身在 m11 写集（早前判断有误，已更正）。

## 4. 缺口清单 B：有 DOM、有样式，但没有任何断言覆盖

判定：有 class 且有独立 CSS 规则，`E-每模块验收句.md` 中找不到该元素的语义断言（几何继承类断言不计）。

| 区域 | 节点 | DOM 选择器 | 代码锚点 | 样式分片 | 风险说明 |
| --- | --- | --- | --- | --- | --- |
| L1 | 新建文件夹 / 刷新目录 | `.db-sidebar-tools button` | `connection-tree-toolbar.tsx:24-25` | m02-10 | 核心入口，零断言 |
| L1 | 搜索提示条与进度 | `.db-conn-search-notice` | `connection-search.tsx:285` | m09-12 | 搜索失败/远端搜索无可见结果时无验收 |
| L1 | 连接行方言标记 / 状态点 | `.db-tree-dialect-mark` / `.db-tree-status` | `connection-tree-branch.tsx:112/116` | m01-07 / m02-22 | 连接状态可读性无断言 |
| L1 | 连接 hover 动作 / 溢出菜单项 | `.db-tree-conn-actions` | `connection-tree-branch.tsx:125` | m10-12 | 菜单项集合从未被核对 |
| L1 | 拖拽插入线 / 投放区 / 悬浮卡 | `.db-tree-insert` / `.db-tree-root-drop` / `.db-tree-drag-card` | `connection-tree-list.tsx:216-223` | m10-13 | 只测了「拖进文件夹」结果，未测可视反馈 |
| L1 | 文件夹选择弹层 | `.db-folder-choice-list` | `connection-tree-list.tsx:293` | m10-13 | |
| L1 | 新建连接草稿行 | `.db-tree-draft-row` | `connection-tree-draft.tsx:36` | m02-10 | |
| L1 | schema 节点 / 表视图分组 | `.db-schema-node` / `.db-object-group` | `schema-tree-node.tsx:100/121` | 无独立规则 | 结构骨架无断言 |
| L1 | 字段/索引夹 / 叶子行 / 统计 | `.db-meta-folder` / `.db-tree-leaf` / `.db-tree-stat` | `table-tree-node.tsx:131/148/90` | 无独立规则 | |
| L1 | 树空态/加载/错误提示 | `.db-tree-hint` | `schema-tree-node.tsx:141` | m10-12 | 四态只覆盖了网格，未覆盖树 |
| L2 | 任务列表溢出菜单 | `.db-task-actions` | `workspace-tabs.tsx:51` | m14-02 | 多页签时才出现 |
| L2 | 分组分隔 `.db-cmd-sep` | `.db-cmd-sep` | `sql-cmdbar.tsx:53` | 无独立规则 | 无样式即无断言，低风险 |
| L2 | 保留上次结果开关 | `.db-sql-keep-result` | `sql-workspace-tab.tsx:670` | 无独立规则 | 有行为、无样式、无断言 |
| L2 | 选择器插入符 | `.db-picker-caret` | `sql-toolbar-schema-table.tsx:63` | 无独立规则 | |
| L2 | 视图切换 / 结果-编辑器切换 | `.db-execution-view-switch` | `execution-workbench.tsx:99` | m03-01 | 布局开关零断言 |
| L2 | 语法高亮 token 配色 | `.db-editor .cm-content span` | `editor-theme.ts` | m05-01 | 只断言了正文/行号色 |
| L2 | 编辑器右键菜单 | `.cm-search button`（编辑器内） | `editor.tsx:253-260` | 内联 | 查找/替换入口 |
| L2 | 表结构浮层 | `.db-structure-pane` | `table-structure-pane.tsx:72` | m14-29 | 中栏内嵌结构编辑，零断言 |
| L2 | 编辑器-结果分隔条 | `.db-pane-gutter.is-horizontal` | `execution-workbench.tsx:110` | m07-05 | 只在 m09 断言了左右分栏，未覆盖上下 |
| L3 | 复制结果 / 导出 CSV/JSON / 更多导出 | `.db-query-result-head-actions` | `query-result-frame.tsx:85-93` | m06-04 / m14-20 | 导出链路零断言 |
| L3 | 列注释 | `.db-grid-column-comment` | `data-grid.tsx:215` | m11-08 | |
| L3 | 新增草稿行 | `.db-draft-row` | `data-grid.tsx:229` | 无独立规则 | 新增行链路无断言 |
| L3 | 网格空态重试 | `.db-grid-empty-retry` | `data-grid.tsx:272` | m11-12 | |
| L3 | 单元格详情搜索 | `.db-cell-detail-search` | `cell-detail-viewer.tsx:171` | m14-25 | 只断言了详情框开合与编辑 |
| L3 | 结果摘要页 | `.db-result-summary-pane` | `sql-workspace-tab.tsx:697` | m13-19 | |
| L3 | 步骤 receipts / 重试此条 / 从此条继续 | `.db-sql-step-actions` | `sql-workspace-tab.tsx:729` | m09-09 | 多语句执行的主交互 |
| L3 | 结果恢复条 | `.db-result-restore` | `pane-gutter.tsx:32` | m11-11 | 收起结果后的唯一入口 |
| L4 | 详情页签条 / 折叠按钮 | `.db-detail-tabs` / `.db-detail-tab-collapse` | `object-detail-pane.tsx:126-128` | m03-07 / m10-15 | 只断言了 40/264 宽度 |
| L4 | 轨道分隔 / 详情体 | `.db-detail-rail-sep` / `.db-detail-body` | `object-detail-pane.tsx:99/130` | m11-07 / m10-15 | |
| L4 | AI 段空态 | `.db-detail-body .db-muted` | `object-detail-pane.tsx:145` | m03-16 | |
| L4 | 对象页标题 / 工具条 / 搜索框 | `.db-resource-heading` / `.db-resource-toolbar` / `.db-catalog-search` | `resource-list.tsx:12` / `resource-toolbar.tsx:6` | m13-11 / m13-18 | 对象页头部整体无断言，且文件无主 |
| L4 | 对象页过滤 / 分页 | `.db-result-pager` | `object-workspace.tsx:393` | m11-04 | |
| L4 | 对象子页签 / 编辑提示 | `.db-object-tab` / `.db-grid-edit-tip` | `object-workspace.tsx:359/369` | m08-06 / m11-12 | |
| L5 | 状态栏分隔符 | `.db-shell-status-sep` | `source-workspace.tsx:124` | m13-18 | 其余状态栏节点有断言 |
| L6 | 对话框标题/主体/页脚 | `.db-dialog-heading` 等 | `dialog-frame.tsx:16-19` | m14-10 | 仅断言 Esc |
| L6 | 连接弹窗全部字段 | `.db-connection-fields` 等 | `connection-form.tsx:79-97` | m02-13 | 新建连接的全流程零断言 |
| L6 | 可见目录弹窗 | `.db-schema-filter-list` | `visible-catalog-dialog.tsx:36` | m01-05 | |
| L6 | 表结构维护弹窗 | `.db-dialog`（structure-form） | `structure-form.tsx:39` | m14-12 | 破坏性操作无断言 |
| L6 | 右键菜单项集合 | `.db-operation-menu` | `overlay/menu.tsx:21` | m14-12 | 只断言了文件夹菜单 |
| L6 | 网格复制菜单 | `.db-grid-copy-menu` | `grid-copy/menu.tsx:94` | m11-08 | |
| L6 | Tooltip / Toast | `.db-tooltip-layer` / `.db-toast` | `tooltip.tsx:46` / `database-workspace.tsx:300` | m12-07 / m14-10 | 所有反馈的最终出口，零断言 |
| DS | Kafka 指标条 / 操作选择器 | `.db-kafka-tabs` / `.db-kafka-operation-picker` | `kafka/overview.tsx:333/341` | m13-18 / m14-44 | |
| DS | Redis 值编辑器 / 保存条 / 键卡片 | `.db-redis-value` / `.db-redis-savebar` / `.db-redis-key-card` | `redis/key-string.tsx:40/48` / `key-card.tsx:25` | m14-35 / m10-16 / m07-10 | 写值链路零断言 |
| DS | Nacos 配置资源项 / 编辑器 | `.db-nacos-config-resource` / `.db-nacos-editor` | `nacos/workspace.tsx:288` / `config-editor.tsx:41` | m12-02 / m14-37 | |
| DS | Oracle 属性文本 | `.db-oracle-attr-text` | `oracle-value-panel.tsx:196` | 无独立规则 | |

## 5. 交叉发现：有断言但无模块归属（反向缺口）

这类节点比「无归属」更危险：断言在跑，但写集里没有对应文件，任何人改这些区域都不会被模块 owner 的评审流程拦住。

| 断言 | 覆盖的界面 | 代码锚点 | 写集归属 |
| --- | --- | --- | --- |
| m09-V7 / F5 / F7 | 状态栏连接段、状态文字、结果尾注 | `source-workspace.tsx:120-128` | 无 |
| m09-V1 / V2 | 任务页签条与页签（文件 m09，但页签根 `.db-tab-body` 在无主文件） | `workspace-tabs.tsx:35` / `source-workspace.tsx:114` | 部分无 |
| m06-V1 / V3 / V6 | 结果框与结果头 | `query-result-frame.tsx:81-82` | m06（正常） |
| m08-V5 / V7 | 页脚状态/动作（页脚容器由 m06 渲染） | `query-result-frame.tsx:118-123` | m06 渲染、m08 断言 |
| m11-F1 | 查询页保存经验 | `queries-page.tsx`（**在 m11 写集**，早前判断有误，本条作废） | m11 |
| m12-V2 | Kafka 内部 Topic 提示 | `kafka/overview.tsx:304` | m12（正常） |
| m13-V1 / V2 | Redis 底栏 | `redis/overview.tsx:402` | m13（正常） |
| m14-F2 | 对话框 Esc | `overlay/dialog-frame.tsx:17` | 无 |

## 6. 附 A：有 DOM 但无独立样式规则的节点

这些节点只有语义 class，没有自己的 CSS 选择器，样式完全由父行/父容器继承。它们不应被当成「样式分片缺失」处理，但会导致按分片反查节点时漏掉。

`.db-sidebar-head`、`.db-sidebar-title`、`.db-sidebar-tools`、`.db-sidebar-search`、`.db-schema-node`、`.db-object-group`、`.db-table-node`、`.db-meta-folder`、`.db-tree-stat`、`.db-queries-node`、`.db-query-node`、`.db-cmd-sep`、`.db-sql-keep-result`、`.db-picker-caret`、`.db-draft-row`、`.db-oracle-attr-text`、`.db-cm-search-count`、`.db-cm-search-foot`（编辑器查找面板为内联样式）。

## 7. 附 B：Navicat 有、我方实现中不存在的结构（供差集直接引用）

| Navicat 结构 | 我方现状 | 证据 |
| --- | --- | --- |
| 编辑器代码折叠 | 未实现 | `editor.tsx` 仅注册行号、语法高亮、补全、搜索，无 `foldGutter/codeFolding` |
| 结果集列级筛选（按值筛选/筛选面板） | 未实现，仅有全局查找与列排序 | `data-grid.tsx:217` 只有 `onSort`；`grid-search/bar.tsx` 是全文查找 |
| 结果分页 / 每页行数 | 未实现，结果一次性渲染 | 结果页脚只有状态/摘要/动作，无页码控件；`.db-result-pager` 仅对象页使用 |
| 树节点计数徽章 | 已按设计移除 | 历史决策：对象树操作收敛至右键菜单并移除计数徽章 |
| 查询结果「导出向导」多步流程 | 仅 CSV/JSON 直接导出 | `results.tsx:44-46` |
| 编辑器结果区上下拖拽 | 有 gutter，但断言只覆盖左右 | `execution-workbench.tsx:110` + m09-I1/I2 |
| 连接树节点内联操作按钮 | 已移除，收进 hover/右键菜单 | `connection-tree-branch.tsx:125` |

## 8. 复核方式

1. 任取一个节点，按「DOM 选择器」在 `src/client` 内 grep，应命中表中唯一锚点文件；多命中时以表中行号为准。
2. 样式分片按 `src/client/styles/manifest.json` 的 `start/end` 回到 `style.css` 行区间复核；`mXX-NN` 与行区间一一对应。
3. 模块归属按 `modules.json` 的 `files` 数组复核；无主文件清单可用「§3 的 87 个文件」口径重算。
4. 断言语义以 `E-每模块验收句.md` 为准，不以 `modules.json` 的 checks 文本为准（后者是运行检查项，不含 id）。
