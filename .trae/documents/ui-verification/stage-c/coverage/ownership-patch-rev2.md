# 归属补丁落地记录 rev2

> 本轮已改 `modules.json`（rev6-ownership），代码与设计稿未动。
> 依据：`ownership-patch-rev1.md` + 用户四点确认。
> 生成时间：2026-11-15。

## 0. 落地结果

**写集体检（脚本实测）**：`modules 15 / files 193 / dup 0 / missing 0`，JSON 解析通过，56241 字节。

| 模块 | 变更 | 文件数（前→后） |
| --- | --- | --- |
| m01 | + `workspace/shell/connection-search.tsx`（搜索提示条/进度/搜索全部 3 节点） | 3 → 4 |
| m02 | + `connection/` 9 文件（form/types/text-input/host-port/mysql/nacos/oracle/redis/submit）+ `visible-catalog-dialog.tsx` | 14 → 24 |
| m03 | − `scripts/verify-modules/m03-cmdbar.mjs`（从未落地） | 8 → 7 |
| m06 | + `src/client/results.tsx`（导出链路 2 节点） | 4 → 5 |
| m07 | + `grid-copy/menu.tsx`（网格复制菜单） | 11 → 12 |
| m09 | − `connection-search.ts`（错写成 .ts）＋ 7 文件：`source-workspace.tsx`、`execution-workbench.tsx`、`overlay/{dialog-frame,menu,action-menu,tooltip}.tsx`、`database-workspace.tsx` | 11 → 17 |
| m10 | + `layout/resource-list.tsx`、`layout/resource-toolbar.tsx` | 11 → 13 |
| m00/m04/m05/m08/m11/m12/m13/m14 | 无变更 | — |

合计：新增 22 条、删除 2 条，173 → 193；43 个无主节点全部挂牌，**无归属节点归零**。

同时改了 m09 的元数据（用户第 1 点确认）：

- `name`：工作区框架 → **工作区框架与全局层（页签条/分栏/右栏 dock/状态行/弹层壳）**
- `area`：补「中栏骨架（源工作区、分栏、编辑器行）」「全局弹层壳（对话框/菜单/Tooltip/Toast）」
- `exclusive`：新增「DialogFrame 组件契约按 shared-components SC-04 冻结，改签名需跨模块申请」，把「节点归 m09、契约仍归 m14」写死，避免两边各自解释

**一处口径更正**：rev1 写的「163 条文件路径」有误，实际改前为 173 条（漏计 10 条）。本文与 `modules.json.changesInRev6` 均按 173 记录。

## 1. 失效路径修复 + 全量扫描

修复两条：

| 位置 | 原值 | 现值 | 说明 |
| --- | --- | --- | --- |
| m09 `files` | `src/client/workspace/shell/connection-search.ts` | `...connection-search.tsx` | 真实文件是 `.tsx`；且该文件已按节点归属改挂 m01，m09 不再保留 |
| m03 `files` + `verify.script` | `scripts/verify-modules/m03-cmdbar.mjs` | 从 `files` 删除；`verify.script` 改指 `scripts/ui-region-acceptance.mjs`，`command` 改为 `node scripts/ui-region-acceptance.mjs --region GA04` | 该脚本从未落地。m03 的 17 条断言中有 11 条由 GA04 区域脚本承载，差 6 条，已加 `scriptNote` 标注 |

15 个模块的 `verify.script` 逐一存在性检查：

| 模块 | 脚本 | 存在 | 备注 |
| --- | --- | --- | --- |
| m00 | `verify-modules/m00-baseline.mjs` | 是 | |
| m01 | `verify-modules/m01-sidebar-head.mjs` | 是 | |
| m02 | `verify-modules/m02-tree-hierarchy.mjs` | 是 | |
| m03 | `ui-region-acceptance.mjs` | 是 | **改指**；仅 GA04 区域，覆盖 11/17 |
| m04 | `verify-modules/m04-pickers.mjs` | 是 | |
| m05 | `verify-modules/m05-editor.mjs` | 是 | |
| m06 | `verify-modules/m06-result-head.mjs` | 是 | |
| m07 | `verify-modules/m07-result-grid.mjs` | 是 | |
| m08 | `verify-modules/m08-result-strips.mjs` | 是 | |
| m09 | `verify-modules/m09-frame.mjs` | 是 | |
| m10 | `verify-modules/m10-object.mjs` | 是 | |
| m11 | `verify-modules/m11-knowledge.mjs` | 是 | |
| m12 | `verify-modules/m12-kafka.mjs` | 是 | |
| m13 | `verify-modules/m13-nosql.mjs` | 是 | |
| m14 | `verify-modules/m14-base.mjs` | 是 | |

`files` 内的非脚本路径同样全量扫过：**0 缺失**。注意 `writeSetCss` / `createsCss` 是 `mNN-*.css` 通配，不能按字面判存在，扫描时已排除。

结论：`npm run verify:m03` 仍是 NA 红灯（runner 按 `mNN-*.mjs` 文件名发现脚本，m03 没有模块脚本）。这不是「修好了」，而是「从假路径变成真实但覆盖不足的入口」。补 `m03-cmdbar.mjs` 列入批次 0，优先级高于任何断言补写。

## 2. 结构页 28/24 的三行声明

口径已在 `reviews/review-batch1-rulings.md` 落定，本轮**不新增结构页条目**，只确认三行：

1. `.db-grid`（单类）声明 `--db-row-height:28px` / `--db-row-head:24px`，对象页与**结构页**共用；`.db-grid.db-data-grid` 双类声明 23/27，只给 SQL 结果网格（r:63 已核对 `data-grid.tsx:201` 的类名）。
2. 结构页**不写第二份声明**，但它的 28 必须由 `.db-grid` 规则块显式供给（r:64）。
3. 判法用变异：删掉 `.db-grid{--db-row-height:28px}` 后结构页行高必须变红；仍是 28 则判红——说明它吃的是 `:root` 继承（r:65/r:70）。

对应到模块：`.db-structure-pane` 的 TSX（`table-structure-pane.tsx`）与 `.db-grid` 所在 `data-grid.tsx` 分属 m10 / m07，所以这条断言必须落在 **m10 的 checks 里、引用 m07 的 `.db-grid` 声明**，跨模块引用不复制判据。

## 3. m09 断言预算：算到 32 条

先更正节点数：**42 个，不是 44**。43 个无主里 `L6-18/19` 与 `L0-09/10` 是同一节点的重复登记，去重后 m09 从 17 涨到 42。

### 3.1 两类节点分开算

| 口径 | 算法 | m09 结果 | 是否采纳 |
| --- | --- | --- | --- |
| 按节点数 1:1 | 42 节点 × 1 | 42 | 否：12 个容器 + 8 条状态行只能写「存在性」，退化成 `expect(true)` 式断言 |
| 按可交互节点 | (13 交互 + 4 写/状态机) × 1 | 17 | 否：漏掉 L5 状态行这类纯属性区 |
| **混合（采纳）** | 层基线 + 属性 2:1 + 交互 1:1 + 写 2:1 | **32** | 是 |

混合明细：

| 类别 | 节点数 | 系数 | 条数 | 覆盖对象 |
| --- | --- | --- | --- | --- |
| 层基线 | 5 层（L0/L2/L3/L5/L6） | 1 | 5 | 每层一条「结构存在且不越界」，容器 12 个由它兜住 |
| 属性 | 11 | 1/2 | 6 | 页签标题、脏点、对话框标题、L5 状态行 8 项 |
| 交互 | 13 | 1 | 13 | gutter、遮罩、抽屉开关、tooltip、toast、页签、溢出、视图切换、分栏、竖向分隔、菜单、浮层 |
| 写/状态机 | 4 | 2 | 8 | 新建任务、关闭带草稿确认、对话框焦点+Esc、结果恢复 |
| 合计 | 42 | — | **32** | — |

旁证：32 与「节点数 × 0.75 = 31.5」几乎重合，说明这个系数不是拍出来的。

### 3.2 落地数字

- 现状：`verify.assertions = 18`，密度 18/42 = **0.43**，确实是 15 个模块里最低的（m02 0.67、m10 0.71、m06 0.88、m01 1.0）。
- 目标：**32 条**，密度 0.76，落在 m10/m02 那一档。
- 缺口：**补 14 条**，分配为 L5 状态行 4、L2 页签与分栏 5、L0/L6 全局层 4、L3 恢复条 1。

注意这 14 条与 §4 的 41 项有交集但不相等：41 项里属于 m09 的有 7 项，其余 7 条是「同一交互的反向/absence 判据」，与正向断言成对写，不单独占节点。

## 4. 41 项待补断言排期

批次原则：先补「改坏了会丢数据或静默失败」的，再补「浮层与键盘」，最后补纯属性。每项都带允许的断言类型。

### 批次 0（阻塞，先于一切）

| 项 | 动作 |
| --- | --- |
| m03 模块脚本 | 补 `scripts/verify-modules/m03-cmdbar.mjs`，把 GA04 的 11 条 + 缺的 6 条收进模块入口，`verify:m03` 转绿后再动其他批次 |

### B1 写操作与破坏性链路（10 项）

| 模块 | 项 | 类型 |
| --- | --- | --- |
| m01 | 新建文件夹 / 刷新目录 | 行为 |
| m02 | 文件夹选择弹层 | 行为 |
| m02 | 连接弹窗全部字段（校验/测试/密码复用） | 行为 |
| m02 | 可见目录弹窗（勾选改变树） | 行为 |
| m03 | 保留上次结果 | 行为 |
| m03 | 单条重试 / 从此条继续 | 行为 |
| m06 | 导出 CSV/JSON / 更多导出 | 行为 |
| m07 | 网格复制菜单 | 行为 |
| m09 | 结果恢复条 | 行为 |
| m10 | 表结构维护弹窗（二次确认） | 行为 |

### B2 浮层与键盘（8 项）

| 模块 | 项 | 类型 |
| --- | --- | --- |
| m05 | 编辑器右键菜单 | 行为（Esc 关闭、焦点回归） |
| m09 | 对话框标题/主体/页脚 | 属性 + 行为（焦点陷阱） |
| m09 | 右键菜单骨架 | 行为（定位不越界） |
| m09 | Tooltip / Toast | 行为 + 属性（超时消失） |
| m09 | 任务列表溢出菜单 | 行为 |
| m09 | 视图切换（compact） | 行为 |
| m09 | 编辑器-结果上下分隔条 | 行为（上下拖拽、双击复位） |
| m10 | 详情页签条 / 折叠 | 行为 |

### B3 属性与状态文案（16 项）

| 模块 | 项 | 类型 |
| --- | --- | --- |
| m01 | 搜索提示条与进度 | 属性 + absence |
| m02 | 方言标记 / 状态点 | 属性 |
| m02 | 连接 hover 动作 / 溢出菜单项 | 属性 |
| m02 | 拖拽插入线 / 投放区 / 悬浮卡 | 属性 |
| m02 | 新建连接草稿行 | 属性 |
| m02 | schema 节点 / 表视图分组 | 属性 |
| m02 | 树空态 / 加载 / 错误提示 | 属性 + absence |
| m05 | 语法高亮 token 配色 | 属性 |
| m07 | 列注释 | 属性 |
| m10 | 字段/索引夹 / 叶子行 / 统计未知 | 属性（未知写 —，不写 0） |
| m10 | 详情体 | 属性（264 宽不横向溢出） |
| m10 | AI 段空态 | 属性 |
| m10 | 对象页标题 / 工具条 / 搜索框 | 属性 |
| m10 | 对象子页签 / 编辑提示 | 属性 |
| m12 | Kafka 指标条 | 属性 |
| m13 | Oracle 属性文本 | 属性 |

### B4 数据面交互（7 项）

| 模块 | 项 | 类型 |
| --- | --- | --- |
| m07 | 新增草稿行 | 行为 |
| m07 | 网格空态重试 | 行为 |
| m08 | 单元格详情搜索 | 行为（命中高亮与计数） |
| m10 | 对象页过滤 / 分页 | 行为 |
| m12 | Kafka 操作选择器 | 行为（写入命令模板） |
| m13 | Redis 值编辑器 / 保存条 | 行为（保存后回读一致） |
| m13 | Nacos 配置编辑器 | 行为 |

### 只登记、不排期（4 项）

`.db-cmd-sep`（m03）、`.db-picker-caret`（m04）、`.db-shell-status-sep`（m09）、`.db-detail-rail-sep`（m10）。纯装饰，无可断言的独立行为，只在结构树留档。

## 5. 收尾与未同步项

| 项 | 状态 | 建议 |
| --- | --- | --- |
| `shared-components.md` SC-04 仍写 DialogFrame owner=m14 | 与本次落地不一致 | 改为「契约 owner m14 / 节点 owner m09」，与 `exclusive` 同口径 |
| m03 无模块脚本 | 已标注，未修复 | 批次 0；在补完前 `verify:m03` 一直红灯，属已知红灯而非假绿 |
| CSS 分片归属错位（状态栏在 m13-18、源工作区在 m11-08 等） | **已留路标，未切片** | 见本文 §6：11 组选择器逐个给出 style.css 行号 + 分片 + 分片 owner；全表落在模块文档 `modules/m09-工作台外壳与状态栏.md` §1.2.1 |
| 查询页/知识库/AI 执行记录未枚举 | 未处理 | 补进结构树后再核 m11 的实际节点数（现记 ≥4） |
| `our-structure.md` 的 45 条 | 已标注勘误 | 计数改 43，逐条明细以 rev1 §1 为准 |

## 6. 分片归属错位：11 组路标（不切片）

口径不变：**结构归 m09、取色归原片**。路标的目的只有一个——让下一个改 m09 样式的人不用在 `m09-*.css` 里白找，也不会因为找不到就在 m09 里另起一份同名规则（那会撞 F4）。

实测方式：读 `src/client/style.css` 行号 → `src/client/styles/manifest.json.ranges` 反查分片，2026-11-15 现网。

| # | 选择器（style.css 行） | 分片 | 分片 owner | 改它要动谁 |
| --- | --- | --- | --- | --- |
| 1 | `.db-shell-status`（L491） | `m08-06` | m08 | m08 写集 |
| 2 | `.db-shell-status-conn/dot/state/sep/vsep/name/env/detail`（L1469–1476） | `m13-18` | m13 | m13 写集 |
| 3 | `.db-source-workspace`（L805–807） | `m11-08` | m11 | m11 写集 |
| 4 | `.db-shell-top`（L447 高 48） | `m10-06` | m10 | 高度 → m10；`label`（L448）→ `m09-10`；`[aria-pressed]`（L727）→ `m01-08`，同组规则切成三片 |
| 5 | `.db-shell-main` / `.db-tab-body`（L484–486） | `m06-08` | m06 | m06 写集 |
| 6 | `.db-shell-row` / `.db-shell-panes`（L488–489） | `m08-06` | m08 | m08 写集（m09/m10 撑高边界） |
| 7 | `.db-result-restore`（L1617–1622） | `m11-11` | m11 | m11 写集（rev1 未登记，本轮新查） |
| 8 | `.db-connection-backdrop`（L38） | `m03-01` | m03 | m03 写集（rev1 未登记，本轮新查） |
| 9 | `.db-operation-menu`（L163–166；定位 L1110） | `m14-12` / `m12-05` | m14 / m12 | 行高禁用 → m14；定位宽 → m12 |
| 10 | `.db-tooltip-layer`（L1172） | `m12-08` | m12 | m12 写集 |
| 11 | `.db-toast`（L131）、`.db-dialog` / `-heading`（L144–152） | `m14-10` | m14 | m14 写集（SC-04 契约层） |

与 rev1 §3 的差异：rev1 列的 6 行（1/2/3/4/5/6）全部复核成立；另新查出 5 组（7–11）。**rev1 有一处需更正**：`.db-shell-top` 不是整组在 m10，它的 `label` 与按下态分别在 m09/m01，跨三片。

完整指引（含「改了会撞哪条 globalRules」与评审判红口径）落在 `modules/m09-工作台外壳与状态栏.md` §1.2.1，这是 m09 实现者的第一入口。
