# stage-c 切分方案 · 对抗式审查（第 1 轮）

审查对象：`stage-c/modules.json`、`A-模块切分与并行排期.md`、`B-style-css拆分与所有权校验.md`
审查方式：只读仓库源码 + 机械扫描（脚本见文末「复核命令」），不采信文档自我声明。
本轮立场：**推翻**。凡文档未给出可复现证据的结论，一律按「不成立」处理。

---

## 0. 总体结论

**不能按现状开工。** 有五项阻塞级缺陷，其中两项是逻辑自相矛盾（方案内部就通不过自己的规则），三项是事实错误（声明的行号/路由数与源码不符）。

| 编号 | 阻塞项 | 严重度 |
|---|---|---|
| B1 | 15 个 `verify.script` 全部不存在且不属于任何模块写集，而 R7 禁止模块改自己写集以外的文件 | 阻塞 |
| B2 | `base.css` 同时是 m00 与 m14 的写集，R1「有且仅有一个 owner」起步即失败；CSS 文件名 A/B 两文档与 modules.json 三处不一致 | 阻塞 |
| B3 | 5 条 seam 中有 4 条的声明行号与源码不符，S4 声明的区间根本不是命令条 | 阻塞 |
| B4 | 批次内存在 16 组显性依赖（含 2 组环），其中 `m10.dependsOn=["m06"]` 与两者同批 2 直接冲突 | 阻塞 |
| B5 | m00 的 5 条验收判据里有 2 条在当前仓库不可执行（无像素差工具、无基线），且路由数口径 29/30 全错（实为 31） | 阻塞 |

另有 8 项「成立但有保留」、6 项「存疑」，见 §6。

---

## 1. 写集是否真的两两不重叠

**结论：字面成立；「因此模块互不影响」不成立。**

### 1.1 机械比对结果（成立部分）

按 `modules.json` 的 `files + writeSetCss` 逐批求交：

```
批次 0 模块数 1 文件级冲突: 无
批次 1 模块数 7 文件级冲突: 无
批次 2 模块数 5 文件级冲突: 无
批次 3 模块数 2 文件级冲突: 无
```

跨模块同名文件 9 个，全部是 m00 与后置模块之间的「先建后交」，串行可接受：

```
src/client/sql-workspace-tab.tsx              <= m00, m03
src/client/sql-cmdbar.tsx                     <= m00, m03
src/client/sql-pickers-slot.tsx               <= m00, m04
src/client/sql-result-section.tsx             <= m00, m06
src/client/sql-result-foot.tsx                <= m00, m08
src/client/workspace/shell/connection-tree-list.tsx <= m00, m02
src/client/workspace/shell/connection-tree-toolbar.tsx <= m00, m01
src/client/grid-search/use-find-shortcut.ts   <= m00, m08
src/client/styles/base.css                    <= m00, m14      ← 见 B2，R1 会判红
```

所以 A 文档 §4「同批冲突矩阵 = 空」这一条**成立**。但它只证明「没人会同时编辑同一个文件」，不证明「改动互不相干」。

### 1.2 真正的争用来自依赖图，不是写集（不成立部分）

对 14 个模块的 `files` 做相对 import 解析（含 `.ts/.tsx` 补全），得到 **171 条跨模块 import 边**，其中**只有 1 条**在 `dependsOn` 中声明（`m08 → m07`，经 `cell-detail-viewer.tsx → formatted-cell-value.ts`）。

高扇入的「别人家的文件」清单（被谁 import）：

| 文件 | owner | 被哪些模块 import |
|---|---|---|
| `workspace/parts/hooks/use-drag-resize.ts` | m09 | m07 m08 m10 m11 m12 m13 |
| `workspace/parts/feedback/{empty-state,resource-error,resource-status}.tsx` | m14 | m06 m10 m11 m12 m13 |
| `workspace/parts/theme/*` | m14 | m04 m05 m12 m13 |
| `schema/schema-cache.ts` | m10 | m02 m03 m04 m05 m07 m09 m11 |
| `workspace/parts/layout/db-table.tsx` / `.ts` | m07 | m11 m12 m13 |
| `workspace/parts/overlay/floating-surface.tsx` | m04 | m02 m04 m09 m10 m11 |
| `workspace/parts/controls/search-select.tsx` | m04 | m12 |

最严重的一条：**`src/client/workspace/tree/search-tree.tsx` 不属于任何模块的写集**，却被 m12/m13 直接渲染：

```
kafka/overview.tsx:13   import { SearchTree, SearchTreeNode, SearchTreeSplit } from '../workspace/tree/search-tree.tsx'
redis/overview.tsx:19   同上
nacos/workspace.tsx:14  import {SearchTreeNode} from '../workspace/tree/search-tree.tsx'
```

它渲染的正是 `.db-tree-row` / `.db-sidebar-toolbar` / `.db-search-tree` 三个类。于是：m02 的 prefix 域 `.db-tree-`、m01 的 `.db-sidebar-toolbar` 天然覆盖 Kafka/Redis/Nacos 的树；而 m12/m13 想改自己的树结构，文件却不在写集里。

### 1.3 建议

1. 新增「共享层」显式清单（上表 7 组），标注 `frozen API`：改签名必须先发 `cross-module-request`，由 Leader 排进单独的串行批次。
2. 把 `search-tree.tsx` 明确分给一个 owner（建议 m02），m12/m13 改为只消费。
3. A 文档 §0 的「同批模块写集两两不相交」改为「写集不相交 + 依赖图已冻结」，否则该结论会被当成安全性证明误用。

---

## 2. m00 的 seam 是否真能「行为零变化」

**结论：不成立。** 6 条 seam 中 5 条声明位置与源码不符，且 m00 的 5 条判据覆盖不到 hook 顺序与事件路径两类风险。

### 2.1 声明行号 vs 源码实测

| seam | 文档声明 | 源码实际 | 判定 |
|---|---|---|---|
| S1 | `sql-workspace-tab.tsx` L581-620 = 结果集页签 + 删除/清空 | L581-584 是 `resultSetTabs`，L586-605 是 `deleteResult`，但 L606-609 已是 `return` 与 `staleResult` 提示，**L610 起是知识库页签头**（`db-knowledge-tab-head`） | 区间越界 |
| S2 | L669-692 = 三个 picker | 实为 `toolbarExtra`：`SqlToolbarSchemaTable`（含库/表两个 picker）+ `SqlToolbarTemplatePicker` + 一个 `Pin` 保留结果按钮 | 基本对，但含非 picker 项 |
| S3 | L694-712 = QueryResultFrame 的 foot / summary / status | `footClassName` 在 L696，`status` 在 L701，**`summary` 在 L719（区间外）** | 区间缺项 |
| S4 | L120-213 = 命令条按钮组「运行/解释/格式化/保存/清空」 | L120-213 全是脏标记、远端版本检查、相似命中、template-preview 的 `ref/useEffect`，**没有任何命令条 JSX**；真实按钮在 `sql-run-workspace.tsx:164-189` | **完全错位** |
| S5 | `connection-tree-list.tsx` L186-215 = searchControl + 三个工具按钮 | 工具条是 L190-197；**L199-211 是树根容器**，带 `onMouseDown`、`onClickCapture`（`drag.consumeClick()`）与 `data-drop-*` 属性，属 m02 拖拽语义 | 区间切穿了别人的逻辑 |
| S6 | `query-result-grid.tsx` 的 Ctrl+F 监听 → `grid-search/use-find-shortcut.ts` | L100-121 `window.addEventListener('keydown', onKey, true)`，靠 `event.stopPropagation()` 抢宿主 | 定位正确，但风险未被判据覆盖 |

S4 这条尤其致命：m00 若照文档区间操作，会把 `dirtyRef` / `remoteSeq` / `lastSavedSql` 一组 ref 的所有权切到新组件，而 `setSql`、`applyRemote`、`saveBound` 仍在原组件，`useEffect` 依赖数组（L204-223）会跟着搬家，**effect 重跑时机改变**。

### 2.2 判据能否覆盖 seam 风险

m00 声明的 5 条判据：哈希一致、DOM 签名一致、`npm run check`、`test:style-gate`、`style-ownership --batch 0`。

覆盖不到的三类：

1. **CSS 级联顺序**：判据 1 只比「拆分前后拼接结果哈希」，而拼接顺序由 `manifest.order` 保证，属自证；真要防顺序错，靠判据 5 的像素差，而像素差工具不存在（见 2.3）。
2. **事件捕获/冒泡路径**：S6 是 `capture: true` 的 window 监听，且依赖 `document.activeElement.closest('.cm-editor, .db-sql-editor')` 分流（L104-105）。DOM 签名与像素哈希**不产生任何键盘事件**，无法发现「注册顺序变了导致宿主抢先 preventDefault」「编辑器内 Ctrl+F 被网格抢走」这类回归。
3. **组件重挂载导致 effect 重跑**：S1 抽出的 `useWorkbenchConfirm()`（L586）会产生一个确认弹层 portal。若新组件按「有结果才渲染」条件挂载，`confirmation` 会在确认过程中被卸载。基线截图里确认弹层根本不出现，判据 2/5 恒绿。

### 2.3 判据本身的可行性

- 路由口径三处不一致：A 文档 §2 写「29 路由」「30 路由」，B 文档 §5 写「29 路由」；`scripts/style-gate-ui-acceptance.mjs` 的 `setups` 实际是 **31 条**（L243-385），`ci.yml` 注释也写「31 条路由」。→ 29/30 是陈旧数字。
- 「逐路由像素差为 0」不可执行：`package.json` 无 `pixelmatch`/`pngjs`/`sharp`/`resemble` 任一依赖；`.trae/documents/ui-verification/evidence` 下 **0 张 PNG**，无基线快照；`artifacts/` 按既有约束不得写入。

### 2.4 建议

1. seam 边界改为**符号定位**（函数名 + JSX 片段首尾标识），删掉行号；行号在 852 行文件里已经在漂。
2. S4 重新定义为「把 `sql-run-workspace.tsx:164-189`（`<SqlCmdBar`）的按钮组抽成 `sql-cmdbar.tsx`，由 `SqlRunWorkspace` 内部渲染」，不动 `sql-workspace-tab.tsx` 的 hook。
3. S6 单独作为「高风险 seam」：先落 hook + 三条行为断言（焦点在网格 / 焦点在编辑器 / 无焦点按 Ctrl+F），断言必须是真键盘事件，且要求「双跑稳定」而非「一次通过」。
4. 像素差判据要么删，要么先补工具与基线快照，并把路由数改为 31。

---

## 3. `style-ownership.mjs` 的 8 条规则能否拦住真实越界

**结论：不成立。** 存在 4 类可实测的绕过/自相矛盾，其中两类是你点名的 (a)(b)，另两类是规则与现状直接冲突。

### 3.1 R3 绕过：同名选择器只比文本，特异性升级即失效（漏洞 a）

R3 判定为「同一规范化选择器出现在两个不同 owner 的文件中」。反例：

```css
/* m07 · result-grid.css */
.db-grid td{padding:0 8px;color:var(--db-text)}

/* m08 · result-foot.css —— 文本不同，R3 静默通过 */
.db-workbench .db-grid td{color:var(--db-muted)}
```

两条规则命中同一批 `td`，后者靠特异性胜出，R3 完全看不见。**这个绕过不是假设，仓库里己经在用**：`style.css` L1361-1362 注释写「压过下方 .db-workbench .db-grid td 的正文色」，下一行就是 `.db-workbench .db-grid .db-row-number{color:var(--db-placeholder)}`——现有代码就是靠跨段特异性对决工作的。

同型反例（跨批次越界）：

```css
/* m14 · base.css */
.db-workbench .db-btn{height:26px}
/* m03 · cmdbar.css */
.db-workbench .db-cmdbar .db-btn{height:30px}   /* R3 静默，m03 改了 m14 的基础件 */
```

### 3.2 R2 绕过：前缀域命中他人 DOM（漏洞 b）

先看 R2 自身能否运行：B 文档 §2 的 `owners.prefixes` 只给了 m01 / m02 / m04 / m14 四组，`modules.json` 里 **`prefixes` 字段出现 0 次**。→ 另外 11 个模块的 R2 无法执行。

再看已给的四组，本身就是跨域前缀：

| prefix | 声明 owner | 实际还会命中 |
|---|---|---|
| `.db-sidebar-toolbar` | m01 | `redis/overview.tsx`、`workspace/tree/search-tree.tsx`（Kafka/Redis/Nacos 导航条）；`style.css` L586、L891、L1857-1859 |
| `\.db-tree-` | m02 | m12/m13 的 search-tree 行；`style.css` L1235 `.db-workbench small.db-kafka-members{font-size:12px`、L1458、L597 |
| `\.db-muted` | m14 | 全站所有模块的次要文字 |
| `:root` | m14 | `style.css` 中 **0 次**（token 在 `theme.css`，由 `theme-tokens.ts` 生成）——这条 prefix 是空转 |

**更硬的证据**：1318 条顶层规则中，**162 条（12.3%）** 逗号选择器组跨 ≥2 个模块前缀域。典型：

```css
/* style.css L1334-1342 —— 一条规则同时命中四个模块的 DOM */
.db-workbench button,
.db-workbench input,
.db-workbench select,
.db-workbench textarea,
.db-workbench .db-tree-row,          /* m02 / m12 / m13 */
.db-workbench .db-grid tbody tr,     /* m07 */
.db-workbench .db-result-tabs>button,
.db-workbench summary,
.db-search-select-menu>button        /* m04 / m12 */
```

R2 的判定是「命中本 owner 任意一个 prefix 即通过」，所以这条规则无论分给 m14 还是 m02，都能合法改动另外三个模块的交互反馈（140ms 过渡 + `transform:translateY(1px)`）。

其余样例：

```
L47  [m04+m14] .db-workbench .is-knowledge-compact .db-template-list-pane
L205 [m14+m07] .db-workbench .db-grid tbody tr.is-active
L237 [m14+m09] .db-workbench .db-ai-list .db-pane-gutter-x
```

### 3.3 R5 与「零视觉变化」直接冲突

`style.css` 现有 **43 处 `!important`**。R5 规定「出现即失败，除非在 `allowImportant` 白名单（初始为空）」。于是 m00 只有两条路：

- 跑 R5 → 43 处全红 → 必须删；删 `!important` 会改变层叠 → 违反「m00 无视觉改动」；
- 不跑 R5 → 与 B 文档 §4「四条一起生效」矛盾。

### 3.4 R1 / R7 与 modules.json 自相矛盾

- **R1**：`base.css` 同时在 `m00.writeSetCss`（modules.json L37）与 `m14.writeSetCss`（L533）。R1 要求「有且仅有一个 owner，且 owner 的 writeSetCss 包含它」→ `--batch 0` 必然报 `owner-mismatch`。§5 第 6 步「跑 `--batch 0` 通过」不可达。
- **CSS 文件名三处不一致**：B 文档 §2 目录树写 `cmdbar-a.css` / `cmdbar-b.css` / `picker-a.css` / `picker-b.css`；`manifest.json` 示例只有 3 条 order；`modules.json` 给 m03 的是单个 `cmdbar.css`、m04 单个 `picker.css`。生成脚本按哪个拼？无解。
- **R7**：`git diff --name-only ⊆ files + writeSetCss`。15 个模块的 `verify.script` 路径**没有一个在自己写集内**（机械核查结果，15/15 全 false），且 15 个脚本**全部不存在**。于是：模块写自己的验证脚本 → R7 判 `file-out-of-scope`；不写 → R8 判 `missing-verify-script`。**死锁。**

### 3.5 建议

1. R3 升级为「选择器指纹」：至少要求 (i) 规则首段落在本 owner 域，(ii) 新出现的复合选择器若能在同文件外找到「同末段 + 更高特异性」的既有规则，判 `potential-override` 并要求人工登记。
2. R2 增加「首段归属」规则：`owner` 由规则**第一个复合选择器**决定，跨域规则进 `manifest.crossDomain` 显式清单（162 条，需人工裁决，不可自动分配）。
3. R5 改为「冻结现状」：`allowImportant` 按 `文件:行号` 白名单登记 43 处，m00 不得删；新增 `!important` 才失败。
4. R1 修正 base.css 双 owner；三处 CSS 文件名统一；R7 把 `scripts/verify-modules/mXX-*.mjs` 补进各模块写集。

---

## 4. 每模块验证是否真独立

**结论：不成立。**

### 4.1 命令层面：脚本不存在、且不属于自己

见 §3.4。`npm run verify:m01` 之类在 `package.json` 里也不存在（现有 scripts 无 `verify:*` / `style:build` / `style:owner`），需 m00 补——但 `package.json` 只有 m00 能写，此后任何模块新增验证入口都要回头求 m00，而 m00 已「冻结」。

### 4.2 断言层面：跨 owner 取证

| 模块 | 断言 | 实际由谁决定 | 问题 |
|---|---|---|---|
| m01 | 「输入 'app' 后可见连接行数下降」 | `workbench-shell.tsx:194` 装配 `searchControl={<SearchField .../>}`，搜索状态在 m09 | m01 只拿到 `ReactNode` 渲染，过滤逻辑在 m09 的文件里 |
| m07 | 「Ctrl+F 焦点在网格内时查找条挂载」 | 判定实现在 `use-find-shortcut.ts`（m08 写集，m00 也写） | m07 断言测的是 m08 的文件 |
| m08 | 结果条带纵向顺序 | 插槽由 `query-result-frame.tsx`（m06）排布 | m08 只声明依赖 m07，未声明 m06 |
| m10 | 复用 m06/m07/m08 组件「只读不改」 | 但 m10 的 `object.css` 必然作用于这些组件 | 只读的是 TSX，样式仍在改 |

### 4.3 断言取值是否来自设计稿

- **行号级引用抽样全部正确**（这是本方案质量最高的部分）：`main-v2` L114 `.side-head{height:26px`、L119 `.side-search{margin:0 7px 5px;display:flex;align-items:center;gap:5px;height:24px`、L26 图标 12×12、L26 `--h-rsub:25px` / `--h-ctl:25px`、L27 `--row-grid:23px` / `--row-tree:20px`、L143 `.tree-gap{height:6px}`、L223 `.res-head{height:var(--h-rsub)}`、L231 动作按钮 23×23、L382 浮层 186、L341 行高 23、L341 激活 600、L341 键位页脚 20、L341 输入 172×20、L341 `9.5px` 提示。19/19 对得上。
- **区域 ID 层面 21/63 查无实据**：`regions.json` 共 83 条，最大编号 `R-M58`、`R-B10`。modules.json 声明的 63 个区域中，以下 21 个在 `regions.json` 中不存在，且除 GA 系列外只在本次 stage-c 文档里出现过（自引用）：

```
GA-02 GA-03 GA-04 GA-05 GA-06 GA-07 GA-08 GA-09 GA-10 GA-11 GA-13
R-M60 R-B11 R-B12 R-B13 R-B14 R-B15 R-B16 R-B17 R-B18 R-B19
```

  这直接违反 `globalRules.designFirst`「断言取值只能来自 ui-redesign-main-v2.html / ui-redesign-spec-v2.html / regions.json」——21 个区域连取值源都指不出来。
- **m01 混入实现实测值**：`"搜索框宽 = 侧栏内容宽 − 14（210 → 196±2；设计 R-M12 w=195）"`。`210` 是实现当前值，`196±2` 是实现目标值，设计值是 `195`。三条数并列，判据取哪条不明。

### 4.4 建议

1. 验证脚本目录纳入 owner 体系（每模块 `scripts/verify-modules/mXX-*.mjs` 写进各自 `files`）。
2. 跨 owner 的断言拆两段：m01 只断言「工具条几何 + SearchField 的 DOM/事件接口」，过滤结果改由 m09 断言。
3. 补齐 21 个区域 ID，或全部改映射到 `regions.json` 现有 ID。
4. 断言里的实现实测值一律删除，只留设计值与容差。

---

## 5. 并行批次 7+5+2 是否存在隐藏依赖

**结论：不成立。** 不是「隐藏」，是**显性且成环**。

### 5.1 同批次跨模块 import 对（16 组）

```
batch 1：m01>m14  m02>m14  m03>m14  m03>m09  m03>m07  m03>m05
         m05>m09  m05>m14  m07>m09  m09>m01  m09>m02
batch 2：m04>m10  m10>m04  m10>m06  m12>m06  m12>m04
```

- **环 1（batch 1）**：`m03 → m09 → m01/m02`，同时 `m03 → m05`、`m05 → m09`。具体边：
  - `sql-workspace-tab.tsx → workspace/parts/retained-workspace.tsx`（m09）
  - `sql-run-workspace.tsx → editor.tsx`（m05）、`→ sql/editor-format.ts`（m05）
  - `workbench-shell.tsx → workspace/shell/connection-tree-list.tsx`（m02）、`→ controls/search-field.tsx`（m01）
- **环 2（batch 2）**：`m04 → m10` 与 `m10 → m04` 双向（`sql-toolbar-schema-table.tsx → schema/schema-cache.ts`；`object-workspace.tsx → overlay/floating-surface.tsx`）。
- **依赖声明直接冲突**：`m10.dependsOn = ["m06"]`（modules.json L370），而 m06 与 m10 同在 batch 2（L555）。同理 `m12` 在 batch 2 却 import m06 的 `query-result-frame.tsx`。
- **m14 自身声明矛盾**：`m14.parallelWith = []`（L536），但 `batches[1].modules` 含 m14（L554）；且 m01/m02/m03/m05 全部 `→ m14`。m14 是 token 与基础件唯一写者，被 6 个并行模块同时依赖。

### 5.2 共享生成物与共享脚本

| 对象 | 归属 | 争用 |
|---|---|---|
| `src/client/style.css`（生成物） | m00 | 12 个文件直读它：`build.mjs:14`、`gen-database-css.cjs:11`、`scripts/lib/index.mjs:56/67/33`、`completion-ui-acceptance.mjs:54`、`editor-performance-ui-acceptance.mjs:83`，另有 6 处直接 readFile('src/client/style.css')（旧稿写成 import，仓库内 0 命中，已勘误） |
| `src/client/style-css.ts` | m00 | 断言读生成物；改 styles/*.css 后忘记跑生成 → 全员在旧值上判绿 |
| `package.json` scripts 段 | m00 | 每个模块的 `verify:<id>` 都要加在这里 |
| `.github/workflows/ci.yml` | **无 owner** | B 文档 §4 承诺在 `ui` job 加 `style:build` + `style-ownership --check`，但该文件不在任何写集，m00 也改不了 → 承诺无法落地 |
| `scripts/lib/{acceptance-shared,browser,fixture-server}.mjs` | **无 owner** | m00 的 `_runner.mjs`「启动一次宿主、注入夹具」若做成共享 fixture，14 个模块争用同一文件 |
| `scripts/verify-modules/mXX-*.mjs` | **无 owner** | 见 §3.4 死锁 |

### 5.3 最危险的一条：本地验证会跑在旧 CSS 上

流程现状：`gen-database-css.cjs` **只读** `style.css` 写 `style-css.ts`/`theme.css`；`build.mjs:14` 也直接读 `style.css`。B 文档计划让 `style.css` 变成由 styles/*.css 生成的产物，但**生成步骤只出现在文档假设的 CI `ui` job 里**（且该文件不可改），`npm run check`（= type-only-deps + typecheck + test + build）与 `npm run build` 都不会先跑 `style:build`。

后果：模块改完 `styles/sidebar-head.css` 直接 `npm run check` → 构建与全部 30+ 验收脚本都用**旧的 `style.css`**，必然假绿。CI 现有兜底是 `node scripts/gen-database-css.cjs` + `git diff --exit-code -- src/client/style-css.ts src/client/theme.css`，但在新结构下它比对的是「旧 style.css → style-css.ts」，同样发现不了 `styles/*.css` 未同步。

### 5.4 建议

1. 批次重排为「框架批 → 业务批」：
   - 批次 0：m00（拆分 + 生成链）
   - 批次 1（串行，仅 1 个 owner）：m14（token/基础件冻结）
   - 批次 2（串行）：m09（框架 + 共享 hook + search-tree 归属）
   - 批次 3+（并行）：m01/m02/m07/m03/m05 等，按 §5.1 的环拆开
   - m06 → 批次后移，m10 依赖 m06 后再进；m04 与 m12 拆批。
2. `ci.yml`、`scripts/lib/*`、`scripts/verify-modules/*` 纳入写集，或新设一个「基础设施 owner」模块（建议仍由 m00 承担，但必须在 m00 的 `files` 里显式列出）。
3. 把 `style:build` 接进 `build`（`"build": "npm run style:build && node scripts/build.mjs"`）与 `pretest`，否则本地一律不可信。
4. 生成链加 `--check` 并在 `npm run check` 里跑一次。

---

## 6. 成立 / 不成立 / 存疑 清单

| # | 命题 | 结论 |
|---|---|---|
| 1 | 同批写集两两不相交（文件级） | **成立**（机械验证 0 冲突） |
| 2 | 因此模块可以安全并行 | **不成立**（171 条 import 边、16 组同批依赖、2 个环） |
| 3 | m00 的 seam 行号可用 | **不成立**（4/6 不符，S4 完全错位） |
| 4 | m00「行为零变化」由 5 条判据保证 | **不成立**（事件路径/effect 重跑无覆盖；像素差无工具无基线） |
| 5 | 29/30 路由 | **不成立**（实为 31，`setups` L243-385） |
| 6 | R2/R3 能拦住同名跨模块与越界命中 | **不成立**（4 类反例，见 §3） |
| 7 | 8 条规则在 m00 自身就能通过 | **不成立**（R1 base.css 双 owner、R5 43 处 !important、R7/R8 死锁） |
| 8 | 每模块验证独立 | **不成立**（脚本无归属；m01/m07/m08/m10 断言跨 owner） |
| 9 | 断言取值来自设计稿 | **部分成立**（行号引用 19/19 正确；21/63 区域 ID 查无实据） |
| 10 | 「按注释分区边界切连续行段，一段属一个模块」 | **不成立**：L1660-1692 一个注释块内混了 m09(1661-1665)、m02(1666-1677)、m02 图标(1678-1683)、m01(1684-1692)；L1483-1532 一个块内混了 picker(m04, L1484)、结果头(m06, L1497)、页脚(m08, L1509)、恢复条(m08, L1517)。切分粒度必须细到规则级，与「不跨段合并」的表述冲突 |
| 11 | B 文档 §2 示例「base.css = style.css L1-99 = tokens、全局刻度」 | **不成立**：L1 是 `@import './theme.css'`，L2-11 是 `.db-task-strip`（m09），L12 起是 `.db-knowledge-tab-head`；token 在 `theme.css`（由 `theme-tokens.ts` 生成），`style.css` 里 `:root` 出现 0 次 |
| 12 | 「路径不变、测试不用改」 | **部分成立**：路径确实不变；但生成时机未接入 `build`/`check`，测试会读到旧产物（§5.3） |
| 13 | 42 组重复选择器可由 m00 机械归并 | **存疑**：42 组重复里多组是「后置覆盖段」，而 162 条跨域规则无可自动归属，需要人工裁决，工作量不在 A 文档 §6 的预算内 |
| 14 | m02「当前实现只写到 5 级缩进」 | **成立**：`style.css` L1668-1677 padding 22/36/50/64/78 = depth 1-5，与设计 `8 + depth×14` 一致 |
| 15 | m09 引用的 `narrow-v2` 设计稿存在 | **成立**：`.trae/documents/ui-redesign-narrow-v2.html` |
| 16 | `style.css` 现有 43 处 `!important` 不影响拆分 | **存疑→按 R5 必失败**，见 §3.3 |

---

## 7. 必须修改项（按修复顺序）

1. **重算 5 条 seam 边界**，改用符号定位；S4 改为操作 `sql-run-workspace.tsx:164-189`；S5 不得切穿 `connection-tree-list.tsx:199-211` 的树根容器（拖拽语义归 m02）。
2. **S6 单独升级为行为型 seam**：先落 hook + 三条真键盘断言（网格/编辑器/无焦点），双跑一致才算通过。
3. **修 R1/R5/R7/R8 自相矛盾**：base.css 单一 owner；`!important` 冻结白名单；`scripts/verify-modules/*` 进各模块写集。
4. **补全 15 个模块的 `prefixes`**（当前 0 个），并把 162 条跨域规则列入 `manifest.crossDomain` 人工裁决清单。
5. **实现 R3 的强判据**（首段归属 + 潜在覆盖登记），否则同名跨模块越界仍静默。
6. **重排批次**：m14、m09 先串行冻结；m10 等 m06；m04 与 m12 拆批；消除 §5.1 的 16 组同批依赖。
7. **把 `ci.yml`、`scripts/lib/*`、`package.json scripts`、`scripts/verify-modules/*` 显式纳入写集**，并把 `style:build` 接进 `build` / `pretest`。
8. **修正路由口径为 31**，并为「像素差为 0」补工具与基线；补不出就删掉该判据，不要留一条跑不了的门。
9. **补齐 21 个区域 ID**，或全部改映射到 `regions.json` 现有 ID；删除断言里的实现实测值（如 m01 的 `210 → 196`）。

---

## 附录 A · 复核命令

以下命令均只读，可原样复跑（PowerShell 7 / Node 24）。

```powershell
# 1) 声明文件是否存在
node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(".trae/documents/ui-verification/stage-c/modules.json","utf8"));for(const x of m.modules)for(const f of x.files)if(!fs.existsSync(f))console.log("MISSING",x.id,f)'

# 2) 批次内写集求交
node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(".trae/documents/ui-verification/stage-c/modules.json","utf8"));const b={};for(const x of m.batches)for(const id of x.modules)b[id]=x.id;const g={};for(const x of m.modules){(g[b[x.id]]??=[]).push({id:x.id,f:[...x.files,...x.writeSetCss]})}for(const k in g){const seen=new Map(),d=[];for(const e of g[k])for(const f of e.f)if(seen.has(f)&&seen.get(f)!==e.id)d.push(f);else seen.set(f,e.id);console.log("batch",k,"conflicts",d.length)}'

# 3) 跨模块 import 边（图见 §1.2）
#    见本轮脚本；核心是解析每个 files 内的相对 import 并按 owner 反查

# 4) 顶层规则统计（重复选择器 / 跨域规则）
node -e 'const fs=require("fs");const css=fs.readFileSync("src/client/style.css","utf8").replace(/\/\*[\s\S]*?\*\//g,"");let d=0,s=0,r=[];for(let i=0;i<css.length;i++){const c=css[i];if(c==="{"){const sel=css.slice(s,i).trim();if(d===0&&sel&&!sel.startsWith("@"))r.push({sel,line:css.slice(0,i).split("\n").length});d++;s=i+1}else if(c==="}"){d--;if(d===0)s=i+1}else if(c===";"&&d===0)s=i+1}const n=x=>x.replace(/\s+/g," ").replace(/\s*([>+~,])\s*/g,(a,b)=>b).trim();const mm=new Map();for(const x of r){const k=n(x.sel);(mm.get(k)??mm.set(k,[]).get(k)).push(x.line)}console.log("顶层",r.length,"重复种类",[...mm.values()].filter(v=>v.length>1).length)'

# 5) 区域 ID 对账
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(".trae/documents/ui-verification/regions.json","utf8"));const ids=new Set(j.regions.map(r=>r.id));const m=JSON.parse(fs.readFileSync(".trae/documents/ui-verification/stage-c/modules.json","utf8"));const w=new Set();m.modules.forEach(x=>x.regions.forEach(r=>w.add(r)));console.log("缺失",[...w].filter(r=>!ids.has(r)).join(", "))'

# 6) style-gate 路由数
node -e 'const fs=require("fs");const l=fs.readFileSync("scripts/style-gate-ui-acceptance.mjs","utf8").split(/\r?\n/);const s=l.findIndex(x=>x.startsWith("const setups = {"));let e=-1;for(let i=s+1;i<l.length;i++)if(l[i]==="}"){e=i;break}const k=[];for(let i=s+1;i<e;i++){const m=l[i].match(/^\s{2}[^{]*?(?:async|\{)/);if(m)k.push(m[0].trim())}console.log("routes",k.length)'
```

## 附录 B · 本轮未做的事

- 未运行 `npm run check` / `test:style-gate`（耗时且会写 `artifacts/`，与既有约束冲突）。所以「当前 31 路由是否全绿」不在本轮结论内。
- 未验证 `designFirst` 中 `spec-v2` 的行号引用（本轮抽样集中在 `main-v2` 与 `narrow-v2`）。
- 未修改任何产品代码、测试、脚本；未提交 git；未执行 `install:desktop`。
