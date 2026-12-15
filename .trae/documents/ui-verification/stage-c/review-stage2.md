# stage-c 切分方案 · 对抗式审查（第 2 轮）

**结论：不能开工。**

第一轮 9 条阻塞项修好了 5 条（R1 双 owner、prefixes、verify 脚本归属、批次串行、路由口径），但仍有 6 项硬阻塞，其中 3 项是**本轮新引入的**（数字不可复现、E 文档未同步、R6/`--check` 自毁）。返工的整体方向正确，但**没有到可实施状态**。

下面只覆盖 9 条阻塞项 + 4 项裁决，不重做全量审查。所有数字均为本轮实测，脚本见附录。

---

## 0. 阻塞项总览

| # | 阻塞项 | 状态 | 性质 |
|---|---|---|---|
| K1 | S2 锚点 `const toolbarExtra =` 在源码中不存在；S4 锚点对应三套并行实现 | **仍阻塞** | 事实错误 |
| K2 | `162 条跨域规则` 不可复现（实测 131 或 334），且 `manifest.json` 未生成，「冻结」只是承诺 | **仍阻塞** | 数字错误 |
| K3 | `43 处 !important` 实为 82 次声明 / 43 行（其中 1 行是注释），且分布跨 5 个未来 chunk，不止 base+misc | **仍阻塞** | 数字错误 |
| K4 | E 文档仍是 BLOCKED-*，且与 modules.json 数值直接冲突（7px vs 8px、117/82 vs 140/112） | **新引入** | 文档冲突 |
| K5 | R6 / `style:build:check` 在 `check` 与 CI 里都排在 `style:build` 之后 → 恒等，规则自毁 | **新引入** | 逻辑自毁 |
| K6 | `npm run test:*` / `verify:<id>` 无 pre-hook，本地仍读旧 `style.css`；A §7 给出的检测手段正是 K5 那条失效规则 | **新引入** | 假绿通道 |

修好这 6 项即可开工；其余 8 项为「已成立但有保留」或「存疑」。

---

## 1. 九条阻塞项逐条复核

### 1.1 seam 改成「符号 + 唯一锚点」——**部分成立**

A §2 已无依赖行号的 seam 描述（残留的两处 `L1660-1692`、`L1483-1532` 是「为何不能按行切」的历史证据，不是锚点），方向对了。但锚点本身有问题：

| seam | 声明锚点 | 实测 | 判定 |
|---|---|---|---|
| S1 | `const resultSetTabs =` 起，到 `staleResult` 块止 | 两处字符串各命中 1 次 | **唯一，合格** |
| S2 | **`const toolbarExtra =` 的 JSX 表达式** | 全文件 **0 次**；实际只存在于 `sql-workspace-tab.tsx:669` 的 JSX **prop** `toolbarExtra={<>…</>}` | **锚点不存在** |
| S3 | `footClassName` / `status` / `summary` 三个 prop 表达式 | `footClassName` 1 次（唯一）；`status=` 1 次；`summary=` 在 L719 单独一段 | 可行，但非「单锚点」 |
| S4 | 「运行/解释/格式化/保存/清空 的按钮块」 | `sql-run-workspace.tsx` 有**三套并行按钮定义**：`railRun`(L163-167)、`iconToolbar`(L169-181)、`ResourceActions items`(L184-192)，标签与 `disabled` 表达式三处重复 | **锚点不唯一** |
| S5 | 工具条行 JSX（searchControl + 三按钮） | 唯一定位可行，且已明确「不得碰树根容器」 | 合格 |
| S6 | `window.addEventListener('keydown', …, true)` | 唯一 | 合格 |

S4 的风险不是「找不到」，而是**抽走一套留下两套**：`iconActions` 为真走 L169-181，为假走 L184-192 的 descriptors 数组。抽一处必然让另一处成为影子实现（`停止/执行选中` 的标签分支在两边各写一遍）。

> 建议：S2 锚点改为 `toolbarExtra={`；S4 改为「`railRun` / `iconToolbar` / `ResourceActions items` 三处共同抽取为 `sql-cmdbar.tsx` 的同一数据源」，并把「三处标签一致性」写成 m00 的附加断言。

### 1.2 `prefixes` 是否 14 个模块都有值且与实际域一致——**值齐了，域仍跨**

- 15 个模块（含 m00）`cssPrefixes` **全部有值**，无空值 —— 这一项通过。
- 但前缀本身仍跨域：`.db-tree-`（m02）命中 m12/m13 的 search-tree 行；`.db-sidebar-toolbar`（m01）命中 m12/m13 导航条；`.db-workbench`/`.db-panel`（m14）几乎命中所有规则。
- 直接用声明前缀重算：**1318 条顶层规则中 334 条命中 ≥2 个 owner**（见 K2）。

> 建议：把 `.db-workbench`/`.db-shell` 从 `cssPrefixes` 里移除，只作「结构前缀」参与剥离；否则 m14 的域等于全站，R2 的首段归属对它失效。

### 1.3 R1 / `!important` 冻结——**R1 修好了；`!important` 修错了**

**R1 成立**：`base.css` 现在只在 m14 的 `writeSetCss`，m00 降为 `createsCss`（18 个文件）。机械求交：4 个批次 CSS 冲突均为 0，无重复 owner。`--batch 0` 不再因 R1 必红。

**R5 不成立**，三处错：

1. **数量错**：文档与 modules.json 均写「43 处」。实测 `!important` 字符串 **82 次**，分布在 **43 行**，其中 `style.css:86` 是**注释**（「不得再用 !import…」），真正的声明行是 42 行。43 这个数字既不是声明数也不是正确的行数。
2. **分布错**：modules.json L714 写「base.css + misc.css 中现存的 43 处」。实测分布（节选）：

```
L223 x7  input[type=checkbox],[type=radio]      → base/m14
L487 x6  .db-cell-preview-bar                    → 结果区 m08
L695-715 x40 .cm-tooltip.cm-tooltip-autocomplete → 编辑器 m05
L980-1001 x9 .db-nacos-diff/.db-config-diff      → m13
L1040/1069-1071 .db-kafka-tools/.db-search-tree  → m12
```

   即 **m05 / m12 / m13 / m08 的 chunk 里都有存量 `!important`**，而基线只登记 base+misc → R5 会在这些文件上把「继承来的存量」判成 `important-not-allowed`，四个模块起步即红。

3. **「删也红」不可计算**：`allowImportant` 的键是 `{file,line,selector}`。同一行有 7 处（L223）、8 处（L697）`!important`，按行键只能登记 1 条；删掉同行的 1–6 处，基线仍匹配 → **删除检测失效**。

> 建议：基线改为 `{file, selector, prop, important:true}` 的**声明级指纹**（同一行多声明可区分为 7 条），并且基线必须覆盖拆分后**所有** chunk，不能只写 base+misc。

### 1.4 R7/R8 死锁——**结构解了，首日红没交代**

- 15 个 `verify.script` **现在都在各自 `files` 里**（机械核查 15/15 owned）——死锁解除。
- 但 **15 个脚本 0 个存在**。m00 只创建 `m00-baseline.mjs`。若 batch0 收口就跑 `--check`（A §4 要求），R8「每个 verify.script 存在」会立刻报 14 条 `missing-verify-script`。
- A/ B 都**没有写**「R8 在 batch0 只校验 m00」。这种红在实施现场几乎一定被当成「环境未就绪」糊过去——这正是这类门最容易失效的方式。

> 建议：R8 显式分档——`--batch N` 只校验 `batch ≤ N` 的模块；batch0 只校验 m00。并且首日红必须写进 runbook，禁止用 `|| true` 抹平。

### 1.5 R3 选择器指纹——**仍可绕过，四类都实测成立**

R3 的判据是「末段文本相同 **且** 特异性更高」。我构造了四个绕过：

**(a) 等特异性 + 后置顺序（最实用）**

```css
/* m07 · result-grid.css（先） */
.db-grid td{color:var(--db-text)}            /* 0,1,1 */
/* m08 · result-foot.css（后，order 更靠后） */
:where(.db-result-foot) .db-grid td{color:var(--db-muted)}  /* :where 贡献 0 → 仍是 0,1,1 */
```
末段同为 `td`，特异性**相等**不满足「更高」→ R3 静默；拼接顺序让 m08 胜出。R2 也放过：剥离结构前缀后首段 `:where(.db-result-foot)` 含 m08 的 `.db-result-foot`。

**(b) 属性选择器改写末段文本**

```css
.db-result-foot td[data-r="1"]{color:var(--db-muted)}   /* 末段 td[data-r="1"] ≠ td → 不比对 */
```
特异性其实从 (0,1,1) 升到 (0,2,1)，但末段文本不等 → 不进入比对分支。

**(c) `>` 与空格混用**：`.db-result-foot>tbody>tr>td` 末段仍是 `td`、特异性更高 → **会被抓**。这一条 R3 合格。

**(d) 嵌套在 at-rule 里（结构性漏洞）**

R2/R3 只取**顶层**（depth 0）选择器。任何 `@layer` / `@scope` / `@container` 内的规则在扫描时被整体跳过，而 R4 只校验 at-rule 的 prelude，不校验内部的 selector。于是：

```css
@layer m08-extra { :where(.db-result-foot) .db-grid td{color:var(--db-muted)} }
```
R2/R3/R4 全绿。`@layer` 本身降低优先级，但配合后置 order 与 `:where()` 的 0 特异性，已经足够覆盖。

**(e) `!important` 叠加**：如果 R5 按 1.3 的声明级基线修好，这条被堵住；按现在的行键基线则不成立。

> 建议：R3 改为「末段规范化（含属性选择器、`:is()/:where()` 解包、`:not()` 归零）+ 特异性 ≥ 即判」；R2/R3 必须递归进入所有 at-rule block（`@layer`/`@scope`/`@container`/`@media`），而不是只看顶层。

### 1.6 162 条跨域规则覆盖全 / 冻结会不会挡死——**两个问题都是「是」**

1. **数字不可复现**。用 modules.json 里声明的 `cssPrefixes` 重算 1318 条顶层规则：

   - 不剥结构前缀（`.db-workbench`）→ **334 条**跨 owner
   - 剥掉 `.db-workbench`/`.db-shell` 后再取首段 → **131 条**

   文档写 **162**。三种口径没有一种能对上，说明「12.3% = 162/1318」不是按最终规则算出来的。

2. **`manifest.json` 还没生成**，`frozenRules` 只是 modules.json 里的一句声明。所以「162 条全部进 frozenRules」当前**无法验收**。

3. **会挡死正常改动**。L1334-1342 那条 transition 实测命中 **m14 + m02 + m07 + m06 + m04 五个 owner**——把它整条冻结给 m14 是对的。但如果 162 是按「不剥 `.db-workbench`」算的，那么 `.db-workbench .db-result-tabs>button`（L93）这类规则也会被计入（因为 `.db-workbench` 是 m14 前缀），结果是 **m06 连自己区域的主选择器都不能改**。这正好落在你问的「冻结是否会把正常改动一起挡死」上——按不剥口径，答案是会。

> 建议：给出 `162` 的**确定算法**（剥离哪些结构前缀、逗号组按 part 还是整体计），产出 `manifest.frozenRules` 逐条落盘，再重算一次；对「命中 owner 自己的主选择器」的规则做例外（归属该 owner，不冻结）。同时把 L1334-1342 这类真跨域组单独列出来（它们才需要 m14 统一持有）。

### 1.7 数字复算：15 模块 / 248 断言 / 冲突 0 / 违例 0

| 指标 | 文档 | 实测 | 判定 |
|---|---|---|---|
| 模块数 | 15 | 15（m00+m01–m14） | **成立** |
| 断言总数 | 248 | 248（15 个模块 6+19+18+14+20+17+15+22+14+14+20+18+14+21+16，且每模块 dims 之和与 `assertions` 全等） | **成立** |
| 逐批写集冲突 | 0 | 4 个批次全部 0 | **成立** |
| 依赖顺序违例 | 0 | 按 `dependsOn` 全 0 | **成立（仅限声明图）** |
| 批次结构 | 8 段 | 8 段：0 串 m00 / 1 串 m14 / 2 串 m09 / 3 并 m01,m02,m03,m05 / 4 并 m04,m06,m11 / 5 串 m07 / 6 并 m08,m10,m13 / 7 串 m12 | **成立** |

但「违例 0」有三处**未声明**的真实依赖（声明图之外）：

- `m03 → m05`（同批 3）：`sql-run-workspace.tsx:202` 渲染 `<SqlEditor>`（m05 的 `editor.tsx`），且 m03 的 `dependsOn` 只有 `[m14,m09]`。m05 改 `SqlEditor` props → 同批即断。
- `m11 → m04`（同批 4）：`m11` 的 `sharedConsumed` 里有 `floating-surface.tsx`（m04），但两者同批。
- `m11 → m07`（**逆序**）：`sharedConsumed` 里含 `db-table.tsx`，而 m11 在 batch4、m07 在 batch5。

> 按 sharedLayer「签名冻结」的设计，后两条可辩护；但**前提是 db-table 真的不改签名**——这与下一条 m07 串行的理由直接冲突。

### 1.8 m07 串行是否成立——**理由自相矛盾**

A §3.1 的理由是「`db-table.tsx` 被 4 个模块消费」。实测：

- 受管模块消费方是 **m11 / m12 / m13 三个**；第四个是 `src/client/sql/knowledge-dialogs.tsx`，而**它没有 owner**。
- 同时 `db-table.tsx` 被写进 `sharedLayer` 并「签名冻结」。若签名冻结成立，则 m07 **不能**改动 m11/m12/m13 依赖的接口 → 串行保护不了任何人，串行无必要。
- 若 m07 要改的是**行高/几何**（非签名），那 m11 在 batch4 **早于** m07 的 batch5，串行并没有保护到它——它已经在旧契约上验收完。

结论：m07 单开串行批，**当前理由不成立**；真正需要的是「m11/m12/m13 排在 m07 之后」或「db-table 的行高契约提前到 batch0 冻结」。二选一，现在的写法两头都不占。

### 1.9 路由口径与计算样式快照——**31 成立；快照判据对 3 个模块空转**

- `routeCount: 31` 与 `scripts/style-gate-ui-acceptance.mjs` 的 `setups`（31 项）一致，`ci.yml` 注释亦写 31 → **口径修好，成立**。
- 但「12 属性 × 每区域锚点」依赖区域锚点，而 m11/m12/m13 的 `regions` 已被清空（见 §4.5）→ 这 3 个模块的快照锚点为 0，判据 2 对它们**不做任何比较**。

---

## 2. 数字复算（第 2 问）

除 §1.7 外，另复算了三项：

| 项 | 文档 | 实测 | 判定 |
|---|---|---|---|
| 顶层规则数 | 1318 | 1318 | 成立 |
| 跨域逗号组 | 162 | 334（不剥）/ 131（剥） | **不成立** |
| `!important` | 43 处 | 82 次声明 / 43 行（含 1 行注释）/ 15 行含 ≥2 | **不成立** |
| 读 `style.css` 的文件 | 未统计 | 53 个（47 脚本 + 2 lib + 2 TSX + build/gen） | 需登记 |
| 被 import 但无 owner 的文件 | 未统计 | 109 个；`sharedLayer` 只登记 8 组 | **覆盖不足** |

109 个里绝大多数是 `src/shared/*` 的纯工具（如 `workbench.ts` 被 11 个模块引用），不该由某个 UI 模块拥有；但「谁都不能改」与「谁都能改」同样危险。至少要像 db-table 一样给出「改签名走 cross-module-request」的清单，而不是只登记 8 组。

---

## 3. `style.css` 转角色链路（第 3 问)

### 3.1 有没有漏纳入的读取方——**没有，但时机仍然是裸的**

53 个读取点已全部列出。m00 写集覆盖了 4 个**入口**（`build.mjs`、`gen-database-css.cjs`、`scripts/lib/*`、`ci.yml`、`package.json`）。其余 47 个验收脚本只是 `import './src/client/style.css'` 或读其 MD5，**路径不变、无需修改**，所以「漏纳入」不成立。

真正的问题是**生成时机**：

- `pretest` 只覆盖 `npm test`。
- `npm run test:ui`、`test:style-gate`、`test:theme-ui`（`ci.yml` L37-49 全部用这种形式）**不会**触发 `pretest`，需要 `pretest:ui` 之类的同名 pre-hook。
- `npm run verify:<id>`（A §4 规定开发者每次提交只跑它）同样没有 pre-hook。

即：**开发者的日常循环读的仍是仓库里那份 `style.css`**。CI 因为第一步就是 `style:build`（B §3.1）而安全，本地不安全。

### 3.2 `pretest` 挂 `style:build` 会不会仍假绿——**会，且 A §7 的兜底正是失效的那条**

`check` 的组成是 `check:type-only-deps && typecheck && test && build`，`--check` 被追加在**末尾**。而 `npm test` 会先触发 `pretest` → `style:build` **重写 `style.css`**。于是紧随其后的 `style:build:check` 拿「刚生成的文件」和「同一份拼接结果」比对 → **恒等，永不报错**。

CI 同理：`style:build` → `style:owner --check`（R6 也是比 `style.css` 与拼接结果）→ 同样恒等。

后果：

1. R6「检测有人直接改 `style.css`」这条规则**在两条门里都死了**；
2. A §7 风险表把「本地验证跑旧 CSS」的检测手段写成 `style:build:check`，而它恰好失效 → 风险表给了一个假安慰；
3. 唯一还活着的是 CI 里既有的 `git diff --exit-code -- src/client/style-css.ts src/client/theme.css`（`ci.yml:46`），但 B §3.1 改后的 CI 步骤没提它——**别把它删掉**；同时应把 `src/client/style.css` 加进 diff 范围。

> 建议：顺序改为 `style:owner --check`（先验库内产物）→ `style:build`（再重建）→ `git diff --exit-code`（验提交物与源一致）。R6 必须在 build **之前**跑，且比对对象是 git 里的版本，不是刚生成的文件。`test:*` 与 `verify:*` 各加 pre-hook，或让 `_runner.mjs` 启动前强制调一次 `style:build:check`。

---

## 4. 4 项裁决的落地（第 4 问）

### 4.1 DG-01 picker 定宽——**modules.json 落地，E 未落地且数值冲突**

- modules.json：`140px`（≥1024）/ `112px`（<1024），推导 `2+12+8+11+11+96=140` 写进 `derivation`；m04 断言改为「空值/短值/最长值三态 width 差 ≤1px；打开下拉前后差 ≤1px」——**可判定，不再是 BLOCKED**。
- **但 E 文档 m04 V1 仍是**：`三态宽度差 = 0`、基线 `117/82`、状态 `BLOCKED-design`；V3/I4 同样是 BLOCKED。（E:134、E:155）

同一件事在三份文档里三个口径：`117/82`（E + F 实测）/ `140/112`（modules.json）/ `0 差 vs ≤1px 差`。实施者按 A §6 只加载 C 与 E，会直接照着 BLOCKED 与 117/82 做。

另外一条轻微问题：定宽 140 之后「三态宽度差 ≤1px」是**同义反复**（固定宽度必然为 0）。它能验证「宽度不随内容变化」，但验证不了「140 是否合适」。这可以接受，但不要把它当成 DG-01 的主要证据。

### 4.2 DG-02 左树竖导轨 + L 拐角——**modules.json 落地，E 冲突，且一条子判据不可测**

- modules.json：导轨 1px、`--db-line`、拐角半径 8px、末子行截断；偏差 `D16` 已记。
- **E 文档 m02 I4 仍是**：`末子行有 7px 横臂` + `BLOCKED-design(DG-02)`。（E:93）

`7px` 与 `8px` 不是同一个东西（横臂长度 vs 拐角半径），而两者现在都自称是规范值。实施者按 E 做会做出 7px 横臂。

**可测性问题**：`::before` 没有 `getBoundingClientRect()`，「末子项竖线高度 < 父级高度」无法用 rect 判定；只能读 `getComputedStyle(el,'::before').height`，而该值通常是 `auto`/继承值，不等于渲染高度。

> 建议：改为断言「末子项 `::before` 的 `height` computed 值 ∈ {calc(...), Npx} 且 ≤ 父级 clientHeight − 1」，或要求实现改用一个真实子元素承载导轨（可测）。

### 4.3 DEV-N2 保留第三个「查询」picker——**modules.json 落地，E 未落地**

modules.json `DG-04` 明确保留，m04 断言「三个 picker 取值集合正确，查询项带版本 tag」。E 的 m04 F5 仍为 `BLOCKED-decision (DEV-N2)`。（E:150）

### 4.4 DEV-N3 Ctrl+F 归编辑器——**落地了，但口径没有闭合**

- modules.json `DG-03`：「编辑器内 Ctrl+F 永远由编辑器接管」「网格与宿主都不得抢占」「仅焦点在编辑器内受理」。
- m05 计入一条断言；m07 的 I3 仍是「记录实际行为与裁决比对」，I4 写了「焦点在网格内时网格开查找条」。

问题：**m07 I4 与 DG-03 直接冲突**。DG-03 说「网格与宿主都不得抢占」，I4 说「焦点在网格内时网格开查找条」。而 E 的 m05 段写「Ctrl+F **不计入 15 条**」（E:180）、m07 段写「**待裁决**」（E:234）——三处三种状态。

这也解释了数字上的 1 条差：modules.json 的 m05=15 里**含** Ctrl+F，E 的 15 条**不含** Ctrl+F 却在别处扣掉了它。

> 建议：给出一句唯一规则，例如「Ctrl+F 仅在 `document.activeElement.closest('.cm-editor')` 非空时由编辑器受理；否则不拦截、交给宿主」，然后 m07 删除 I4 的「网格开查找条」，m05 的断言数从 15 改为 16 或删掉其他一条，E 同步。

### 4.5 顺带发现：区域 ID 的处理引入三处互相矛盾

- modules.json：m11/m12/m13 的 `regions` 已清空为 `[]`，`regionUnregisteredNotice` 写「**不设阻塞标记**」。
- A §3 表格：仍然写「**待登记** R-B12–R-B14」「待登记 R-B15 R-B16」「待登记 R-B17–R-B19」。
- E 文档：这 13 条仍是 `BLOCKED-region`（E:328/350/373）。

三种说法不能同时成立。且 `regions=[]` 带来一个实质后果：这 3 个模块共 44 条断言**不再锚定任何设计区域**，计算样式快照也找不到锚点（§1.9）。「不设阻塞」和「BLOCKED」都不是好答案——缺的是登记动作本身。

> 建议：要么在 `regions.json` 正式登记 R-B11–R-B19（这是 15 分钟的事），要么把 m11/m12/m13 的断言改锚到现有 `R-Mxx`/`R-Bx`。不要用「清空 regions + 不设阻塞」来换一张绿灯。

---

## 5. 必修项（按修复顺序，全部完成后才可开工）

1. **修 S2/S4 锚点**：`const toolbarExtra =` → `toolbarExtra={`；S4 改为「三处按钮定义共同抽取」，并加「三处标签/disabled 一致性」断言。
2. **重算 162**：给出确定算法（剥哪些结构前缀、按 part 还是整体），产出 `manifest.frozenRules` 逐条落盘；对命中 owner 自身主选择器的规则例外处理，避免冻结挡死 m06/m07。
3. **重做 `!important` 基线**：改为声明级 `{file,selector,prop}`，覆盖所有 chunk（不止 base+misc）；数字改为「82 次声明 / 42 行」，删掉注释行的误计。
4. **补 R8 分档**：`--batch N` 只校验 `batch ≤ N`；batch0 只校验 m00，并把「首日 14 条 missing 是预期」写进 runbook。
5. **同步 E 文档**：DG-01/02、DEV-N2/N3 四处全部改为已裁决的数值（140/112、8px、保留第三 picker、Ctrl+F 口径），删掉 `7px 横臂`、`117/82`、`不计入 15 条`、`待裁决`。
6. **重排生成链顺序**：`style:owner --check` → `style:build` → `git diff --exit-code -- src/client/style.css src/client/style-css.ts src/client/theme.css`；给 `test:*` / `verify:*` 加 pre-hook。
7. **R3/R2 加严**：递归所有 at-rule block；末段规范化含属性选择器与 `:is()/:where()` 解包；特异性 ≥ 即判。
8. **m07 串行理由二选一**：db-table 行高契约提前到 batch0 冻结，或 m11 移到 batch5 之后。
9. **区域 ID 二选一**：登记 R-B11–R-B19，或把 m11/m12/m13 改锚既有 ID；删掉 A/E/modules.json 三者中不一致的两种说法。
10. **补 `m03→m05` 同批依赖**（editor.tsx props 契约）与 `m11→m04` 同批声明；把 `knowledge-dialogs.tsx` 指定 owner。

---

## 附录 A · 本轮复现命令

```powershell
# 模块/断言/批次/冲突/顺序
node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(".trae/documents/ui-verification/stage-c/modules.json","utf8"));let s=0;for(const x of m.modules){const d=x.verify.dimensions;const t=d.layout+d.color+d.function+d.interaction;s+=x.verify.assertions;if(t!==x.verify.assertions)console.log("DIM MISMATCH",x.id)}console.log("modules",m.modules.length,"assertions",s,"batches",m.batches.length)'

# 跨域规则（两种口径）
node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(".trae/documents/ui-verification/stage-c/modules.json","utf8"));const o=[];for(const x of m.modules)for(const p of (x.cssPrefixes||[]))o.push({id:x.id,re:new RegExp(p)});const css=fs.readFileSync("src/client/style.css","utf8").replace(/\/\*[\s\S]*?\*\//g,"");let d=0,s=0,r=[];for(let i=0;i<css.length;i++){const c=css[i];if(c==="{"){const sel=css.slice(s,i).trim();if(d===0&&sel&&!sel.startsWith("@"))r.push(sel);d++;s=i+1}else if(c==="}"){d--;if(d===0)s=i+1}else if(c===";"&&d===0)s=i+1}const f=(strip)=>{let n=0;for(const sel of r){const h=new Set();for(let p of sel.split(",")){p=p.trim();if(strip)p=p.replace(/^(\.db-workbench|\.db-shell)+/,"").trim();for(const q of o)if(q.re.test(p))h.add(q.id)}if(h.size>=2)n++}return n};console.log("顶层",r.length,"不剥",f(false),"剥",f(true))'

# !important 分布
node -e 'const fs=require("fs");const raw=fs.readFileSync("src/client/style.css","utf8");console.log("次数",(raw.match(/!important/g)||[]).length,"行数",raw.split(/\r?\n/).filter(l=>/!important/.test(l)).length)'

# 锚点存在性
node -e 'const fs=require("fs");for(const [f,s] of [["src/client/sql-workspace-tab.tsx","const toolbarExtra"],["src/client/sql-workspace-tab.tsx","toolbarExtra"],["src/client/sql-workspace-tab.tsx","const resultSetTabs"]])console.log(f,JSON.stringify(s),fs.readFileSync(f,"utf8").split(s).length-1)'

# 读 style.css 的文件
node -e 'const fs=require("fs"),p=require("path");let n=0;const w=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const q=p.join(d,e.name);if(e.isDirectory()){if(e.name!=="node_modules")w(q)}else if(/\.(mjs|cjs|ts|tsx)$/.test(e.name)&&/style\.css/.test(fs.readFileSync(q,"utf8")))n++}};w("scripts");w("src/client");console.log("readers",n)'
```

## 附录 B · 本轮未做

- 未运行任何验收脚本（会写 `artifacts/`，与既有约束冲突），所以「31 路由当前是否全绿」不在结论内。
- 未验证 `spec-v2` 的行号引用（本轮只核了 seam 锚点与 4 项裁决的数值来源）。
- 未修改产品代码、测试、脚本；未提交 git；未执行 `install:desktop`。
