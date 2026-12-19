# 第三轮审查（rev4 · 范围收窄）

> 审查对象：`.trae/documents/ui-verification/stage-c/` 下 `modules.json`、`B-style-css拆分与所有权校验.md`、`A-模块切分与并行排期.md`、`E-每模块验收句.md`、`DoD-模块完成定义.md`、`shared-components.md`。
> 审查方式：只读仓库源码；机械解析 `src/client/style.css`（1317 条普通顶层规则 + 1 条 `@import` + 43 个 at-rule 容器，容器内含 86 条规则，`!important` 82 次声明）。未改产品代码、未提交 git、未执行 `install:desktop`。
> 本轮只验三件事：① 层叠顺序；② F1–F5 是否真拦得住；③ S4 三套按钮归一。

## 结论

**不可开工。**

不是「方案方向错」，而是三处会直接把第一批（m00）判红或把设计值悄悄改掉的问题没闭合：

| 档 | # | 项 | 证据 |
|---|---|---|---|
| 必须改 | M1 | F1 写集定义漏了 `createsCss`，m00 批次 0 亲手建 17 个 partial 会被自己判成 `foreign-file` | §2.1 |
| 必须改 | M2 | 18 个固定分片无法复现原文件顺序，m00 判据 1「规范化哈希一致」不可达；且「规范化」未定义，等价性目前不可机械验证 | §1.1–§1.4 |
| 必须改 | M3 | 一个 `@media` 块里混着 m03 与 m04 的规则，按 B §1.3 整块搬就必然翻转其中一条；已点名 2 条设计值（picker 82、命令条 6px） | §1.5 |
| 必须改 | M4 | F5 有两份基线（`manifest.importantCounts` 与 `scripts/style-ownership.important-counts.json`），且同文件内搬 `!important`、`! important` 两种写法都能绕过 | §2.4 |
| 必须改 | M5 | `@import './theme.css'` 必须在生成物第 1 行，F1–F5 与生成脚本都不守这一位；放错会让全部 token 失效 | §1.6 |
| 必须改 | M6 | S4 判据对 `railRun` 的断言是空断言——`ExecutionWorkbench` 根本没渲染 `rail`，`railRun` 是死代码 | §3.1 |
| 可开工后再改 | N1 | F4 只比「选择器+声明」原文，且不覆盖 `base.css`，复制基类规则到模块文件可绕过 | §2.3 |
| 可开工后再改 | N2 | CI 先 `style:build` 再跑测试，导致 `css-freshness` 在 CI 里恒真；且 `git diff --exit-code` 不含 `style.css` | §2.5 |
| 可开工后再改 | N3 | `gen-database-css.cjs` 改向后必须继续产出 `style-css.ts` 与 `theme.css`，B §3 只写了 `style.css` | §1.7 |
| 可开工后再改 | N4 | `iconToolbar` 与 `ResourceActions` 的 label 文本不一致（格式化/运行全部），归一会改掉其中一处的可见文案，需登记偏差 | §3.3 |

---

## 1. 第一优先：拆进分片后层叠顺序会不会变

### 1.1 先对齐口径：`1318` 是什么

机械解析结果：

| 口径 | 数量 |
|---|---|
| 普通顶层规则 | 1317 |
| `@import './theme.css'`（L1） | 1 |
| **合计（= 文档的 1318）** | **1318** |
| `@media` / `@container` / `@keyframes` 容器 | 43（内含 86 条规则，不计入 1318） |
| `!important` 声明 | 82（43 行，其中 1 行是注释） |

所以 B 的 1318 可复现，但**定义没写出来**：它等于「普通规则 + `@import`」，不含 at-rule 容器及其内部 86 条规则。后果是判据 1「1318 条一条不多一条不少」**无法发现容器被放错位置或内部规则丢失**（86 条不在计数里）。这一条必须写进 B。

### 1.2 「相同特异性 + 后置覆盖」有多少组

全文件按「选择器文本完全相同」分组共 42 组、88 条规则；其中**后一条确实改写了前一条同名属性**的有 **20 组**。逐组看归属，20 组全部落在同一个 owner 内（典型：m02 树、m03 命令条、m07 网格、m09 页签、m11 知识库、m12 Kafka），只有 `.db-danger-button`（L189/L920）与 `.db-resource-pager`（L907/L960）落在 m14 的 `base.css` / `misc.css` 两个文件上，而 B 没规定这两个文件装哪些规则 → **归属未定，顺序不可判**。

这意味着：**同名选择器的后置覆盖基本安全**（同文件内保持原顺序即可）；真正危险的是下面两类——跨模块的 `@media` 覆盖，以及整体拼接导致的全局顺序改变。

### 1.3 至少 5 组实例（原行号 → 拆后文件 → 拼接后位置 → 判定）

拼接顺序按 `modules.json` 的 `createsCss` 声明序：`base → misc → sidebar-head → sidebar-tree → cmdbar-a → cmdbar-b → picker-a → picker-b → editor → result-head → result-grid → result-foot → split → object → knowledge → kafka → nosql`（`manifest.json` 未生成，这是目前唯一可推的顺序）。

| # | 规则（原行号） | 拆后所属文件 | 拼接后位置 | 判定 |
|---|---|---|---|---|
| G1 | `.db-catalog-tools.db-sql-toolbar{padding:2px 8px}` L375（m03）<br>`.db-workbench .db-catalog-tools.db-sql-toolbar{padding:1.5px 8px}` L1587，在 `@media (max-width:1024px)` 内（m09）<br>`…{padding:1.5px 6px}` L1706，同一 `@media`（m03） | cmdbar-a / split / cmdbar-b | a(#5) → b(#6) → split(#14)：**6px 被 8px 覆盖** | **翻转**。原文件 L1587 < L1706，≤1024px 下应生效 6px（GA-04-L02/L10 设计值）；拆后 split.css 排在 cmdbar-b.css 之后，8px 胜出 |
| G2 | `.db-sql-toolbar .db-schema-picker input.db-search-select-input{max-width:96px}` L1492-1495（m04）<br>同名 `{max-width:82px}` L1709，在 `@media (max-width:1024px)` 内（m03） | picker-a / cmdbar-b（若整块搬） | b(#6) → a(#7)：**82px 被 96px 覆盖** | **翻转**。DG-01 的窄档 82 失效，三态宽度差不再是 14px 而是 0（96/96） |
| G3 | `.db-workbench .db-danger-button{color:var(--db-on-accent)}` L189<br>同名 `{color:var(--db-on-danger)}` L920 | m14 的 base.css 或 misc.css，**未定** | 取决于 B 未给出的分文件规则 | **不可判定**。同 owner 但两个文件，只要 L189 落到 misc、L920 落到 base 就翻转（L920 是后置覆盖） |
| G4 | `.db-grid .db-row-number{color:var(--db-placeholder)}` L106<br>`.db-workbench .db-grid .db-row-number{color:var(--db-placeholder)}` L1253 | 都是 result-grid.css | 同文件，行序不变 | **不翻转**（L1253 特异性更高且值相同，本来就不是平局） |
| G5 | `.db-conn-tree .db-tree-row{font-weight:500}` L534（0,2,0）<br>`.db-tree-conn>.db-tree-row{font-weight:400}` L1205（0,2,0）<br>`.db-tree-conn>.db-tree-row{padding-left:8px;font-weight:500;…}` L576（0,2,0） | 都是 sidebar-tree.css | 同文件，L534 < L576 < L1205 保持 | **不翻转**。这是「同 owner 1 分片即安全」的正面样本 |
| G6 | `.db-result-tabs{gap:19px}` L92（m06）<br>`.db-result-tabs{gap:10px}` L177，在 `@container(max-width:650px)` 内（m06） | 都是 result-head.css | 同文件，L92 < L177 | **不翻转**（注意：L92 与 L177 相隔的是别的模块的规则，但两者同文件，相对序保住） |
| G7 | `.db-workbench .db-remember{…margin:0…}` L224<br>`.db-workbench .db-remember{margin:4px 0 12px}` L225 | 两行相邻，按「原行序」若分片边界正好落在 L224/L225 之间 | 边界两侧 | **边界风险**。这是唯一一组**依赖相邻关系**的覆盖对（L225 只补 margin），分片切点必须避开 L224–L225 |

> G1、G2 是「必须改」里的 M3；G3 是 B 的文档缺口；G4–G6 证明「同 owner 内不会翻」这个假设成立——所以问题不在分片数，而在**跨 owner 的平局**和**整文件拼接改变全局顺序**。

### 1.4 多分片机制覆盖不了什么

`mNN-a.css` / `mNN-b.css` 只能保住**同 owner 内部**的顺序（把该 owner 的规则按原行序切成 1..n 段，段间顺序由 manifest 定）。它覆盖不了两类：

1. **跨 owner 平局**（G1/G2）：一条 m03 规则必须排在 m09 规则之后、同时另一条 m03 规则必须排在 m04 规则之前。只要它们同处一个 `@media` 块（B §1.3 要求整块搬），块只能有一个文件归属，另一个约束必然失守。**点名规则**：L1706（命令条 6px）与 L1709（picker 82）——这两条对顺序的要求方向相反，单一 `manifest.order` 无解。
2. **全局顺序被压平**：按选择器 token 粗分（近似归属，仅用于量级），m07 的 132 条规则在原文件里分布在 **28 个不连续段**，m02 的 122 条在 **17 段**，m03 的 52 条在 **23 段**，m09 的 35 条在 **15 段**。而 `modules.json` 只给 m03/m04 各 2 个文件、其余各 1 个。拼接后每个 owner 只能有 1–2 个连续块 → 与原文件的交错结构必然不同。

补一句口径：B §1.4 说「分片数量由原文件行序决定」，这与 `modules.json` 的 18 个固定文件名**互相矛盾**——按 B 的说法分片数应远大于 18（或至少按段数生成），按 `modules.json` 则顺序保不住。两份权威文件必须选一个，并写进 manifest 生成规则。

### 1.5 依赖 `@media` / `@layer` / `@container` 相对位置的规则

- 文件里**没有 `@layer`**（at-rule 只有 `@import`/`@container`/`@media`/`@keyframes`）。B 提到的 `@layer` 是空靶子，不影响结论。
- `@container` 不依赖源码顺序，只依赖容器 `container-name` 已声明（如 L1535 `.db-query-result-frame{container-name:db-result}`）。搬动不影响。
- `@media` **依赖**：G1、G2 已证。另有 L1718 `@media (max-width:640px)` 再次覆盖同一批选择器（L1719 `gap:3px`、L1726 `width:44px;max-width:82px`），与 L1705 块形成「1024 → 640」两级覆盖；若两个 media 块被分到不同文件，640 档会被 1024 档反压。
- 跨模块的 `@media` 块共 2 个（L1705-1727 混 m03+m04；L1584-1588 混 m09+m03），它们就是 M3。

### 1.6 `@import` 的位置约束（方案没覆盖）

`style.css` 第 1 行是 `@import './theme.css';`。CSS 规定 `@import` 必须位于所有规则之前，否则被浏览器直接忽略。拼接产物里这一行只有在**第一个 partial 内**才有效。

F1–F5、`gen-database-css.cjs --check`、`css-freshness.mjs` **都不检查这个位置**。一旦 `manifest.order` 把含 `@import` 的文件排到第二，全部设计 token 失效，而所有机械闸门仍绿。

附带：`gen-database-css.cjs` 现在是用 `replace("@import './theme.css';", '')` 把它剥掉再嵌 `style-css.ts`（[gen-database-css.cjs](file:///g:/ai/DSH/dsh-database/scripts/gen-database-css.cjs#L11)）。若 `@import` 不在拼接结果首行，这个字符串替换仍会命中（替换不校验位置），生成的 `databaseCss` 里就会留下一条位于中段的 `@import` ——同样被忽略。**建议加一条断言：拼接结果第 1 行必须严格等于该 `@import`。**

### 1.7 「拼接产物 = 拆分前 style.css」的等价性判据

**现在不能机械验证**，原因有三个，且互相独立：

1. **没有冻结样本**。`m00-baseline.json` 只存了 `inputs.styleCssSha256`（整文件 sha256），不是规则序列。迁移第 3 步要「比对规范化哈希」，但拆分前的文件在 m00 提交后就不存在了，没有可 diff 的对象。A §2.1 判据 1 也没给基线路径（对比 V2 明确给了 `baseline/computed-style.json`）。
2. **「规范化」未定义**。若规范化=按原文顺序的文本 diff，那么由 §1.4 可知**不可达**（拼接必然重排）；若规范化=排序后的规则多重集 diff，那么**恰好丢掉了本节要查的层叠顺序**。两种解释一个不可达、一个无效。
3. **判据对象自指**。B §4 第 3 步是「跑 `gen-database-css.cjs`，比对规范化哈希」——用生成器的输出去验证生成器，只要生成器本身有 bug（比如丢一条规则）就一起绿。

**可执行的替代判据**（建议写进 B）：

```text
基线：.trae/documents/ui-verification/stage-c/baseline/style-frozen.css（拆分前原文件，只读冻结）
判定：normalize(concat(partials, manifest.order)) == normalize(style-frozen.css)
normalize = 删掉所有「归属注释 / 分片边界注释」与行尾空白，保留规则顺序与声明顺序
```

这条能落地，但由 §1.4 可知它**只有在「每个 owner 的规则是原文件中一段连续区间」时才可能通过**。要么接受「顺序必须逐字节一致 → 分片必须按连续区间切、一个区间一个文件、owner 是该区间的主导模块」，要么放弃这条判据、改用「计算样式快照 + 31 路由」当等价性证明（那就是 A §2.1 判据 2/3，而不是判据 1）。**两者不能都要。**

---

## 2. 第二：F1–F5 是否真能机械拦住越界

> 前置事实：`scripts/style-ownership.mjs`、`scripts/lib/css-freshness.mjs`、`src/client/styles/`、`manifest.json`、`scripts/verify-modules/_runner.mjs` **均不存在**，`package.json` 也没有任何 `style:*` / `verify:*` 脚本。所以「跑一遍反例」无法真跑，以下是按 B 的判据逐条推演 + 对可机械验证的部分用现有文件验证。

### 2.1 F1 文件级所有权 —— **会把 m00 自己判红（恒假）**

判据：`diff 文件 ∈ files ∪ writeSetCss`。逐条对 `modules.json` 求值：

| 反例 | 预期 | 实际（按判据推导） | 结论 |
|---|---|---|---|
| 改别人文件（m02 改 `src/client/workspace/shell/database-workspace.tsx`） | 红 | `foreign-file` 红 | ✅ 拦得住 |
| 两模块改同一文件 | 红 | 两边各自都不在对方写集 → 至少一边红 | ✅ 拦得住 |
| 改 partial 不更新 manifest | 不归 F1 | F1 不看内容，放过 | ➖ 由 F3 管 |
| **m00 批次 0 建 `src/client/styles/base.css` 等 17 个文件** | 绿 | m00 的 `files` 是 `[style.css, gen-database-css.cjs, style-ownership.mjs, style-ownership.important-counts.json, build.mjs, lib/css-freshness.mjs]`，`writeSetCss` 只有 `[manifest.json]`；**17 个 partial 只在 `createsCss` 里，不在并集内** → `foreign-file:src/client/styles/base.css (owner=m14)` | ❌ **恒假**。A §2.1 判据 6 要求 `--batch 0` 退出 0，与 F1 直接冲突 |
| 新增一个没人认领的文件 | 红 | 不在任何写集 → 红 | ✅ |

**必须改**：F1 的并集写成 `files ∪ writeSetCss ∪ createsCss`（或把 `createsCss` 直接并进 `writeSetCss`）。否则第一批就过不了自己的闸门。

另有一个 F1 逻辑上拦不住的：**已入库的越界**。F1 判的是「本模块 diff」，若越界改动被并进上一个提交（`--amend` 或上一批遗留），本模块 diff 里看不到。这属于流程风险，不是判据 bug，但应在 DoD 里写明「F1 以每模块起始 commit 为基准」。

### 2.2 F2 CSS 单一写者

| 反例 | 预期 | 实际 | 结论 |
|---|---|---|---|
| 两模块都改 `result-grid.css` | 红 | 该文件出现在两个 `writeSetCss` → `duplicate-css-owner` | ✅ |
| 手改 `style.css` | 红 | 点名禁止 | ✅ |
| **手改 `src/client/theme.css` 或 `style-css.ts`** | 应红 | F2 只点名 `style.css`，这两个不在禁止列表；它们也不在任何 `writeSetCss` → F1 会以 `foreign-file` 兜住 | ⚠️ 能兜住，但兜错了层（报 F1 不报 F2）。建议 F2 的禁用列表直接写生成物三件套 |
| 模块把别人的 partial 加进自己的 `writeSetCss` | 应红 | `modules.json` 由谁维护没写；若模块能改 `modules.json`，F1/F2 同时被合法化 | ❌ **数据源无主**。`modules.json` 不在 m00 的 `files` 里，也不在任何 `writeSetCss`，谁都不能改（F1 会红）——这点反而是对的，但必须显式写出来 |

### 2.3 F4 共用规则唯一

| 反例 | 预期 | 实际 | 结论 |
|---|---|---|---|
| 同一条规则同时出现在 `m07` 与 `m08` 文件 | 红 | 选择器+声明原文相同 → 红 | ✅ |
| 改个格式后复制（`.a{color:var(--db-hover)}` → `.a{ color : var(--db-hover) }`） | 应红 | 原文不同 → 绿 | ❌ 可绕过（低成本） |
| 把 `background:var(--db-hover)` 复制成 `background:var(--db-hover,var(--db-hover))` | 应红 | 原文不同 → 绿 | ❌ 可绕过 |
| 把 `base.css` 里的 `.db-info-note` 复制进 `result-foot.css` | 应红 | F4 只比较「两个模块文件」，`base.css` 不算模块文件 | ❌ 可绕过（N1） |
| `.a,.b{…}` 与 `.b,.a{…}` | 应红 | 原文不同 → 绿 | ❌ 可绕过 |
| `@keyframes db-spin` 在 L170 与 L517 各定义一次 | — | 不是「选择器+声明」，F4 不看 | ❌ 漏（两份定义内容相同，当前无影响） |

F4 只能当「明显复制」的粗筛，不能当唯一防线。B 已经删掉选择器级分析，这类问题只能靠 RV-2/RV-3 人工评审——**这一点必须在 B 里明说**，不能让读者以为 F4 等价于「同一条规则一个家」。

### 2.4 F5 `!important` 只减不增

| 反例 | 预期 | 实际 | 结论 |
|---|---|---|---|
| 某个文件 `!important` +1 | 红 | `old→new` 变大 → 红 | ✅ |
| 删除一个 `!important`（按「只减不增」） | 放行 | new < old → 绿 | ✅ 符合设计 |
| 同文件内把 `!important` 从 A 规则挪到 B 规则 | 应红（层叠变了） | 计数不变 → 绿 | ❌ **假绿**。rev4 删掉行级基线后，这是必然缺口 |
| 写成 `color:red ! important`（`!` 与 `important` 之间有空格，CSS 合法） | 应红 | 若实现用字面量 `!important` 匹配 → 漏计 → 绿 | ❌ **可绕过**。正则必须 `/!\s*important/i` |
| 大小写 `!IMPORTANT` | 应红 | 同上，必须带 `i` | ❌ 同上 |
| 基线在哪儿 | — | B §1.1 把计数放 `manifest.importantCounts`；`modules.json.globalRules.importantCount` 说计数存 `scripts/style-ownership.important-counts.json`；`m00.files` 也只登记了后者 | ❌ **两份基线**。任选一份都会让另一份漂移；若检查时从当前文件重算基线，则恒真 |

补充「恒等自毁」排查：F3 的 `--check` 只比 partials 哈希 + order，不比输出文本；`css-freshness.mjs` 比「磁盘 style.css == 拼接结果」。这两条**本身不恒真**（改 partial 不 build 会红），但见 N2：CI 里 `style:build` 先跑，freshness 在 CI 中恒真。

### 2.5 F3 与 CI 的排序（恒真点）

现状 [ci.yml](file:///g:/ai/DSH/dsh-database/.github/workflows/ci.yml#L44-L52)：L45 `node scripts/gen-database-css.cjs` 在 L49 `test:style-gate`、L52 `test:behavior` **之前**。B 计划把 CI 改成 `style:build → style:owner → test:style-gate`，顺序不变。

后果：`css-freshness.mjs` 挂在测试入口第一行，但 CI 在测试前刚重建过 `style.css`，**它永远新鲜**。CI 里真正能发现「提交的 `style.css` 是旧的」的只有 `git diff --exit-code`，而它当前只覆盖 `src/client/style-css.ts` 与 `src/client/theme.css`，**不含 `style.css`**。

**可机械验证的两条修补**（N2）：
1. `git diff --exit-code` 增加 `src/client/style.css`；
2. CI 里把 `style:build:check`（只校验提交物，不写入）放在 `style:build` **之前**。否则「先构建再断言新鲜」= 恒真。

### 2.6 F1–F5 的能力边界（结论）

- 能拦：文件归属、双写、生成物手改、明显复制、计数上升。
- 拦不住（且 rev4 明确放弃了这些机制）：**改自己文件里的选择器、影响别人区域**。这条只能靠「31 路由计算样式快照」和人工评审。如果各模块的 verify 只在开工时跑一次，受害者模块可能早已 `done`，不会重跑 → 跨模块 CSS 回归没有闸门。建议在 DoD 里加一条：任何 `styles/*.css` 的改动，提交前必须跑 `test:style-gate` 全量（31 路由），不接受只跑本模块 verify。

---

## 3. 第三：S4 三套按钮归一

### 3.1 关键事实：`rail` 从来没被渲染，`railRun` 是死代码

[execution-workbench.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/execution-workbench.tsx#L23-L24) 里 `rail?: React.ReactNode` 的注释就写着「编辑器收起已无入口（见下方渲染处），因此当前不参与渲染」；L95-101 的渲染体里只有 `toolbar`，没有 `{rail}`。L98 也写明「不再渲染带按钮的 14px 收起条」。

因此：

- `railRun`（[sql-run-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/sql-run-workspace.tsx#L163-L167)）计算了但**从未挂载**。
- 另外三个调用点传的 `rail` 同样是死 prop：[kafka/query-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/kafka/query-workspace.tsx#L87)、[knowledge-library.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/knowledge/knowledge-library.tsx#L52)、[source-workspace.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/source/source-workspace.tsx#L245)。
- `runProgress` 只在 `railRun` 里渲染（L166），所以 [sql-workspace-tab.tsx:655](file:///g:/ai/DSH/dsh-database/src/client/sql-workspace-tab.tsx#L655) 传入的 `formatSqlBatchStatus(steps, true)` **今天就不会显示**——这是既存缺陷，不是拆分引入的。

**对 S4 的影响**：A §2.1 判据 7 / E 的 F3 要求「rail 只比对 `run`/`cancel`/`progress` 三项」——这三项在当前 DOM 里根本不存在，断言只能比到 `undefined` vs `undefined`，**是空断言（恒真）**。这正是要找的「恒等自毁」类判据。

### 3.2 逐项核对（7 个动作 id，源码真实基数）

| 动作 | `railRun` L163-167 | `iconToolbar` L169-181 | `ResourceActions items` L184-192 | 是否一致 |
|---|---|---|---|---|
| `run` | `<button class="db-text-button">`，label `执行选中`/`运行`，`disabled=runDisabled` | `Button variant="primary"`，同 label，`disabled=runDisabled`，`style={minWidth}` | `priority:'primary'`，同 label，同 disabled，同 minWidth | ✅ label/disabled/visible 一致；**样式不同**（原生 button vs Button primary） |
| `cancel`（停止） | 独立节点，**只受 `actions.cancel && onCancel && busy` 控制，不受 `actions.run` 约束** | 折叠进 `run`，**整体被 `actions.run &&` 包住** | 折叠进 `run`，`visible: actions.run` | ⚠️ **语义分歧**：`actions.run=false, cancel=true, busy` 时 rail 有「停止」，另两处没有。当前无调用点触发（`sql-workspace-tab` 与 `ai-collab-pane` 都是 `run:true`），但归一必须显式定死 |
| `progress` | `<span class="db-muted" role="status">` | ❌ 无 | ❌ 无 | ❌ **rail 独有**，且 rail 未渲染 → 进度文案全链路不可见 |
| `explain` | ❌ | `actions.explain && onExplain`，`disabled=explainDisabled` | `visible: actions.explain && !!onExplain`，同 disabled | ✅ |
| `format` | ❌ | 可见文本 `格式化`，`aria-label` 为 `格式化选中`/`格式化全文`，`disabled=busy` | 可见文本 `格式化选中`/`格式化全文`，无 `aria-label`，同 disabled | ⚠️ **可见文案不同**（N4） |
| `all` | ❌ | `IconButton label="运行全部语句"`，`disabled=runDisabled` | 文本 `运行全部`，`priority:'overflow'`，同 disabled | ⚠️ **label 不同**（N4） |
| `save` | ❌ | 文本 `保存`，`aria-label=保存到查询`，`disabled=saveDisabled` | 文本 `保存`，同 disabled | ✅（aria 差异无害） |
| `clear` | ❌ | 文本 `清空`，`disabled=busy || !sql` | 同 | ✅ |
| `apply` | ❌ | `IconButton label="复制到当前查询"`，无 disabled | 文本 `复制到当前查询`，无 disabled | ✅ |

### 3.3 `iconToolbar` 覆盖不到 `railRun` / `ResourceActions` 的东西

1. **`rail` 独有**：`runProgress` 状态文本（`role="status"`）。既然 rail 未渲染，这条覆盖问题目前是「都不显示」；若计划补回进度展示，那是**新需求**，不属于「归一」。
2. **`ResourceActions` 独有**（`iconToolbar` 没有，保留 `iconToolbar` 就丢）：
   - 宽度自适应折叠：`limit = width<400 ? 1 : width<640 ? 2 : 3`，其余收进「更多」菜单（[resource-actions.tsx](file:///g:/ai/DSH/dsh-database/src/client/workspace/parts/controls/resource-actions.tsx#L24-L32)）。**这是行为，不是样式**：窄命令条下 `explain/format/save/clear` 会隐藏。
   - `title` / `disabledReason` / `aria-description`、`busy` 转圈、`danger` 变体。
   - 也就是说：**`iconToolbar` 不是 `ResourceActions` 的超集**。A 的措辞是「`iconToolbar` 改为对该数组的投影」并保留 `ResourceActions` 渲染非 icon 布局，这个方向可以；但如果理解成「用 `iconToolbar` 替换 `ResourceActions`」，就会丢掉溢折叠、`disabledReason` 与 `busy` 态。
3. **判据 7 的可判定性问题**：`ResourceActions` 在窄宽度下把 item 放进「更多」菜单，DOM 里直接找不到这些按钮。若断言「逐 7 个动作比对 `{label,disabled,visible}`」按 DOM 取，会大面积失败；若按数据源取，则是拿数组和它自己比，**恒真**。必须定义：`visible` 取自 descriptor，`label`/`disabled` 取自「直接渲染或展开『更多』后」的 DOM，且在固定宽度夹具（如 ≥640px）下跑。

### 3.4 S4 的落地建议（不改方案方向，只补判据）

- 删除 `railRun` 并把 `rail` prop 一起删掉（它是死代码），或明确保留 `rail` 但**不把它写进断言**。空断言比没有断言更糟。
- 归一后保留：`run`（含停止分支）、`explain`、`format`、`all`、`save`、`clear`、`apply` 共 7 个 id；`progress` 不是动作，单独处理（要么移除 `runProgress` prop，要么在 `iconToolbar` 里补一个 `role="status"` 节点——后者是行为变更，需登记）。
- 文案二选一，并登记偏差：`格式化` vs `格式化选中/全文`；`运行全部语句` vs `运行全部`。
- `cancel` 的 `visible` 条件统一成 `actions.run && actions.cancel && onCancel && busy`（与 icon 布局一致），并在 E 里写明「`run:false` 时不提供停止」是已裁决行为。

---

## 4. 必须改 / 可开工后再改

### 必须改（不改则第一批就过不了，或设计值会静默变化）

1. **M1** F1 的写集并集补 `createsCss`；同时补「批次 0 的 B 基线如何 bootstrap」——F5 在基线文件不存在时会对每个新文件判红（0→N），B §4 第 4 步「生成初值并提交」与 A §2.1 判据 6「`--batch 0` 退出 0」互相矛盾。
2. **M2** 定死等价性判据：
   - 冻结 `baseline/style-frozen.css`；
   - 明确定义 `normalize`（只允许差异：归属注释、分片边界、行尾空白）；
   - 明确「顺序敏感」还是「规则多重集」。若选顺序敏感，则分片必须按连续区间切，`modules.json` 的 18 个固定文件名与 B §1.4 的「分片数由行序决定」二者留一个。
3. **M3** 处理 L1705-1727 这个混 owner 的 `@media` 块：
   - 要么允许按 owner 拆开容器（改 B §1.3），并给出 `picker-a < … < cmdbar-b` 的顺序约束；
   - 要么整块归属一个 owner，并承认 m04 失去对 picker 82 的所有权（写进 `modules.json`）。
   同时把 L1584-1588 与 L1705 的顺序约束写进 `manifest.order` 的生成规则。
4. **M4** F5 单一基线（删掉 `manifest.importantCounts` 或删掉独立 json，二选一）；正则用 `/!\s*important/gi`；补一条「同文件内规则间搬移」的检测（至少按选择器分组计数，而不是只按文件总数）。
5. **M5** 生成链加 `@import` 首位断言；`style.css` 进 `git diff --exit-code`。
6. **M6** 删掉 S4 对 `railRun` 的空断言；`rail`/`railRun` 要么删、要么不进断言。

### 可开工后再改（不阻塞 m00，但要在对应模块开工前定）

1. **N1** F4 扩到 `base.css`，或明确写「复制基类规则不算越界」（二选一，别留模糊）。
2. **N2** CI 顺序：`style:build:check` 放在 `style:build` 之前。
3. **N3** B §3 补 `gen-database-css.cjs` 的完整产出：`style.css` + `style-css.ts` + `theme.css`，三者新鲜度各自怎么验证。
4. **N4** S4 文案归一与偏差登记（`格式化`、`运行全部`），以及 `cancel` 在 `run:false` 下的行为裁决。
5. **N5** `progress`（`runProgress`）现状不可见——要么删 prop，要么在 `iconToolbar` 补展示，作为独立条目登记。
6. **N6** DoD 增加「改 `styles/*.css` 必须跑 `test:style-gate` 全量」，堵住跨模块 CSS 回归没有闸门的口子。

---

## 附录：本轮复核命令（可直接重跑）

```powershell
# 1) 顶层规则与 at-rule 计数（1317 普通 + 1 @import = 1318；43 容器/86 内层规则）
node -e "const fs=require('fs');const t=fs.readFileSync('src/client/style.css','utf8');console.log('!important',(t.match(/!important/g)||[]).length)"

# 2) 同名选择器后置覆盖对（20 组，脚本见 review 记录）
# 3) m02/m07 交替段数（28 / 17 段）
# 4) 死代码核对
#    execution-workbench.tsx 内 grep '{rail' → 0 命中
# 5) 媒体块混 owner
#    style.css L1705-1727 同时含 .db-catalog-tools.db-sql-toolbar 与 .db-schema-picker input
```

> 只读复核，未执行 `install:desktop`，未提交 git。本文件是本轮唯一写出的产物。
