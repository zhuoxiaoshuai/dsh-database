# PLAN · 终版交付总计划（stage-c）

> 定位：本文件是 **排期与门禁的唯一入口**，回答「先做什么、谁来做、做到什么程度算过、什么时候必须停」。
> 不重复已有文档的内容：模块切分与 seam 见 [A-模块切分与并行排期.md](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-verification/stage-c/A-模块切分与并行排期.md)，CSS 拆分与 F1–F5 见 [B-style-css拆分与所有权校验.md](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-verification/stage-c/B-style-css拆分与所有权校验.md)，完成定义与止损见 [DoD-模块完成定义.md](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-verification/stage-c/DoD-模块完成定义.md)，公共件见 [shared-components.md](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-verification/stage-c/shared-components.md)，Navicat 对照见 [D-navicat对照.md](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-verification/stage-c/D-navicat对照.md)，验收句见 [E-每模块验收句.md](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-verification/stage-c/E-每模块验收句.md)。
>
> 权威优先级：`modules.json` > 本计划 > A/B/E。本计划与 `modules.json` 冲突时，先改 `modules.json` 再回改本文，不许两份并行生效。

---

## 0. 一句话结论

**当前没有任何一个模块达到 DoD 的「完成」**：m01 只差独立评审与变异取证；m02 有 1 条红；m09 有 13 条红；m03 连验收脚本都没有；其余 10 个模块的验收脚本仍是草稿（`na: 未实现`），且全仓 249 条规划断言中 **0 条做过变异验证**、**0 份模块独立评审记录**。因此本计划的第一优先级不是继续开发，而是**把验证基础设施与参数来源补齐**，否则后面每加一个模块就多一处「假绿」。

---

**当前已批准的执行顺序**（Leader 定，后续会话照此开工）：

1. **DOC**：建 `params/params.json` + `params/frozen.json`，冻结三份设计稿与 `regions.json` 的哈希；
2. **DEV(m09) / DEV(m02)**：修 m09 的 13 条红与 m02 的 I2 双击红；
3. **构建槽**：改 m00 V1/V4 为一次性判据 + 批基线口径，补 lint/安全最小门禁；
4. **G0（na 闸门）与参数冻结同级**，先于一切取数；`na > 0` 的模块不得继续开发、不得计入 pass。

---

## 1. 现状快照（2026-11-15，以实测为准）

### 1.1 验证报告实况

数据源：`verify-report/*.json` 的 `summary` 与 `na[]`；脚本时间取 `scripts/verify-modules/*.mjs` 的 mtime。

| 模块 | 报告时间 | 脚本时间 | 断言（实测/规划） | pass | fail | gap | nq | na | 判定 |
|---|---|---|---|---|---|---|---|---|---|
| m00 | 02:00 | 01:59 | 4 / 7 | 2 | 0 | 0 | 2 | 0 | **判据口径有缺陷**：V1 的「分片拼接 == 冻结件」在模块开始改分片后必然为假；V4 的「迁移前后快照 0 差异」随基线漂移。两条应改为一次性判据并显式标记 |
| m01 | 02:36 | 02:34 | 16 / 14 | 15 | 0 | 1 | 0 | 0 | 最接近完成；**全部 pass 未做变异取证**，断言数比规划多 2 条（需对齐 `modules.json`） |
| m02 | 02:42 | 02:42 | 21 / 20 | 20 | **1** | 0 | 0 | 0 | 红：`I2 双击连接打开工作台`，实测页签 5→10（一次双击开了两份工作台） |
| m03 | 02:00 | 脚本不存在 | 0 / 17 | 0 | 0 | 0 | 0 | 1 | **未开始**：`scripts/verify-modules/m03-cmdbar.mjs` 不存在；产品侧 `sql-cmdbar.tsx` 已在 S4 落地，属「有实现无验收」 |
| m04 | 02:00 | 02:30 | 0 / 22 | 0 | 0 | 0 | 0 | 1 | 草稿未接 `fixture.build`，报告早于脚本，**结论作废** |
| m05 | 02:40 | 02:31 | 0 / 15 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具；`fixture.build` 覆盖 17 条断言（与规划 15 条不符） |
| m06 | 02:00 | 02:18 | 0 / 14 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具，报告过期 |
| m07 | 02:00 | 02:21 | 0 / 20 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具，报告过期 |
| m08 | 02:12 | 02:32 | 0 / 21 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具，报告过期 |
| m09 | 02:44 | 02:39 | 22 / 18 | 6 | **13** | 2 | 1 | 0 | **最大红点**：4 条 gutter 选择器取到 null（V3/V4/I1/I2）、8 条 20s 超时（V7/F1/F2/F4/F5/F6/F7/I3）、1 条几何差 4px（V6 实测 206，设计 210）；断言数比规划多 4 条 |
| m10 | 02:00 | 02:07 | 0 / 17 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具，报告过期 |
| m11 | 02:00 | 01:02 | 0 / 14 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具 |
| m12 | 02:00 | 02:07 | 0 / 16 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具，报告过期 |
| m13 | 02:00 | 01:02 | 0 / 14 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具 |
| m14 | 02:00 | 02:13 | 0 / 20 | 0 | 0 | 0 | 0 | 1 | 草稿未接夹具，报告过期 |

> **判定规则**：报告时间早于脚本时间即视为过期，不得引用其 pass/fail；`na > 0` 的模块一律记「未验证」，不得记绿。

### 1.2 基础设施实况

| 项 | 实测 | 影响 |
|---|---|---|
| CSS 生成链 | `src/client/styles/` 已存在 **267 个分片 + manifest.json**；`style.css` 首行 `@import './theme.css';` 且含 generated banner；`package.json` 已有 `style:build` / `style:freshness` / `style:owner` / `style:gate` / 15 条 `verify:*` | m00 的生成链已落地，可继续推进 |
| 分片等价性 | `verify-report/m00.json` V1：`byteEqual=false`（frozen sha `04d4dd2a…`，当前拼接 sha `49918d9c…`） | 属预期（模块已改分片），**判据本身需要改成一次性**，见 §4.3 |
| 路由与区域 | `modules.json.routeCount = 31`；`regions.json` 共 **83** 个区域 | style-gate 必须全量 31 路由；验收矩阵按 83 区域逐格 |
| 设计稿 | `ui-redesign-main-v2.html` / `ui-redesign-narrow-v2.html` mtime **2026-11-15 02:44**，晚于多数验证报告 | **设计漂移**：所有断言需按冻结哈希重新对表，见 §2 P0 |
| 参数中心 | `params/` 只有 3 份 `evidence/*.json`（probe-3tier / probe-large-scroll / probe-states），**没有参数表**；各 verify 脚本把期望值写在源码里（如 `m01` 的 `SCALE = { head: 26, … }`） | 不满足「断言取值同源」，见 §4.2 |
| 模块 seam | `m00-seam-check.md §6.2`：S1–S6 六条 `--compare` 差异条目全部 0 | m00 的拆分工作已完成，可冻结 |
| 每模块评审 | `stage-c/` 下只有计划评审 `review-stage1/2/3`，**无 m00–m14 的模块评审记录** | DoD 第 ③ 步全未完成 |
| lint | `package.json` 无 eslint/biome/prettier，无 `lint` 脚本 | 四道门禁中的 lint 缺位，需代偿并登记，见 §4.1 |
| 安全扫描 | 无 audit/secret-scan 脚本；仅 `test:package-closure` + `check:type-only-deps` | 需补最小安全门禁，见 §4.1 |
| 工作区 | 分支 `cleanup/d0-redundancy`，78 个提交，**831 项未提交变更** | 已授权建本地检查点 tag `checkpoint/stage-c-docs`，规则见 §3.5 |

### 1.3 结论

1. **m00 的机制已成立，判据未收口**；2. **m01/m02/m09 是唯一真正跑起来的三个模块**，其中两个带红；3. **m03 与其余 10 个模块的验收链路未接**；4. **变异验证与独立评审两项制度性工作为 0**；5. **参数没有单一来源**。这五点决定阶段顺序。

---

## 2. 阶段划分与顺序

六个阶段严格串行；每阶段结束必须过 §5 的评审门禁，阻断项清零才进下一阶段。**G0（`na` 不得算通过）与 P0 参数冻结同优先级，先于一切取数与开发**。

```
P0 设计参数齐备 → P1 结构对照取差集 → P2 模块文档 → P3 开发 → P4 验证 → P5 装包交付
```

### P0 设计参数齐备

| 项 | 内容 |
|---|---|
| 输入 | `ui-redesign-main-v2.html`、`ui-redesign-narrow-v2.html`、`ui-redesign-spec-v2.html`；`regions.json`；`modules.json.decisions`（DG-01–DG-05）；`deviations.md`（D14–D39）；`narrow-v2-vs-main-v2-diff.md`；`params/evidence/*.json` |
| 输出 | ① `params/params.json`（唯一参数表：每个参数含 `value` / `unit` / `source` / `tolerance` / `appliesTo` / **`designHash`**）；② `params/README.md`（取值规则与冻结哈希）；③ `params/frozen.json`（三份设计稿 + `regions.json` 的 sha256） |
| 出口判据 | ① 三份设计稿与 `regions.json` 的 sha256 已记录；② 每条参数有 `source`（`main-v2 L## <选择器/原文片段>` 或 `DG-xx`），**没有行号的数字不得入库**；③ `params.json` 覆盖 15 个模块的 `verify.checks` 全部期望值，覆盖率 100%；④ 设计稿若在 P0 期间再变，重新冻结并重跑本条；⑤ **所有取数必须基于冻结哈希版本**：`params/evidence/*`、P1 快照、verify 报告的每份取数文档都要写明所用设计稿哈希，哈希与 `frozen.json` 不一致的取数一律作废重取 |
| 编号 | `P0-REPORT-<timestamp>.md` |

**硬规则（来自 DoD §4.1，已有反例）**：引设计必须同时给「哪份稿 + 行号 + 该行内容」；引到段落标题、空行、表格闭合标签的行号视为无出处。`R-Mxx` 区域号不是出处；实现实测值不是出处。

### P1 结构对照取差集

| 项 | 内容 |
|---|---|
| 输入 | P0 参数表；设计稿 DOM/CSS；Navicat 三份 findings 与 [D-navicat对照.md](file:///g:/ai/DSH/dsh-database/.trae/documents/ui-verification/stage-c/D-navicat对照.md)；现有实现 DOM 快照 |
| 输出 | ① `diff/DIFF-结构.md`（设计/参考稿元素清单 ↔ 实现 DOM 的**双向差集**：缺失项 + 多出项）；② `diff/DIFF-功能.md`（Navicat 有/无 × 我们有/无 四象限）；③ `diff/DIFF-样式.md`（按 83 区域逐格：设计值 / 实现值 / 判定 / 证据） |
| 出口判据 | ① 缺失项与多出项**都**列（只查「存在的对不对」不算）；② 每项标注三类归属 T1/T2/T3（见 §8）；③ T3 候选必须附 `rg` 零引用证据；④ 差集条目与 `regions.json` 的 83 区域可对账，无「未登记」区域 |
| 反例防线 | 组件级 fixture 测不出重叠/遮挡/比例失衡；P1 必须用整页通道（多宽度 × 双主题）核对，不能只看单组件矩形 |

### P2 模块文档（任务卡）

| 项 | 内容 |
|---|---|
| 输入 | P0 参数表；P1 差集；`modules.json`（`files` / `writeSetCss` / `dependsOn` / `verify.checks`）；`shared-components.md` |
| 输出 | 每模块一份任务卡 `tasks/mNN-task.md`，字段严格按 DoD §4：模块 ID、写集、依赖、复用件（SC-xx）、预估（行/文件）、断言清单（ID + 维度 + `params.json` 参数键）、变异验证计划、已知偏差、止损联系人 |
| 出口判据 | ① 写集逐条抄自 `modules.json`，无自增文件；② 每条断言的期望值写成 `params.mNN.<checkId>` 键，**不写裸数字**；③ 变异计划逐条写「改坏什么 → 期望哪条变红」；④ 依赖模块全部已 `done`（或同批且无依赖） |
| 注意 | 任务卡不得出现「按实现当前值对齐」；出现即打回 |

### P3 开发（批次 0–7）

| 项 | 内容 |
|---|---|
| 输入 | P2 任务卡；冻结参数表；批入口基线快照 |
| 输出 | 代码改动（写集内）、CSS 分片修改、`npm run verify:<id>` 报告、`git diff --stat`、止损记录（如有） |
| 出口判据 | ① `npm run verify:<id>` 满足 §4.4（FAIL=0、na=0、断言数=任务卡、P0 断言变异已验证）；② `npm run style:freshness` / `style:owner` / `style:build:check` 通过；③ 四道门禁通过（§4.1）；④ 每批结束刷新一次批基线与计算样式快照（见 §4.3）；⑤ 独立评审通过（§5） |
| 关键路径 | m03 是 batch4 唯一模块且无验收脚本，必须先补脚本再开工；m09 是 batch2 唯一模块且当前 13 红，必须在 m09 收口前挡住 batch3 |

### P4 验证

| 项 | 内容 |
|---|---|
| 输入 | P3 全部模块交付物；`verify-report/*.json`；变异验证记录 |
| 输出 | ① `verify:modules` 汇总；② 变异验证矩阵 `reviews/P4/mutation-matrix.md`（每条断言：改坏方式 / 变红证据 / 还原复绿证据）；③ 每模块独立评审报告；④ `reviews/P4/P4-verdict.md` |
| 出口判据 | ① 15 个模块 `FAIL=0`、`na=0`、断言数 = 任务卡；② 每条 PASS 有 `mutationVerified: true`，未取的单独列示且不得记绿；③ `DESIGN-GAP-Dnn` 全部有 D 号且逐条列示，不计 pass；④ 每份评审报告阻断项为 0 |
| 关键 | P4 只跑验证与评审，**不改产品代码**；发现缺陷退回 P3 对应模块，不在 P4 顺手修 |

### P5 装包交付

| 项 | 内容 |
|---|---|
| 输入 | P4 全绿结论；版本号；交付清单 |
| 输出 | 安装包 + `DELIVERY-<version>.md`（版本、哈希、三道核对结果、冒烟清单、遗留项） |
| 出口判据 | §7 的「必须为零」全部成立；真机冒烟 P0 项 100% 通过；收尾还原完成 |
| 禁止 | 在 P5 修产品代码；改断言迁就实现；跳过任何一道门禁 |

---

## 3. 批次表与写集冲突检查

### 3.1 批次（依赖必须先于被依赖批次）

| 批 | 模块 | 并行度 | 写集范围 | 开工前置 |
|---|---|---|---|---|
| 0 | m00 | 串行 | `style.css` 生成链、`src/client/styles/*`（新建）、`scripts/verify-modules/_runner.mjs`、`scripts/lib/css-freshness.mjs`、`package.json` 的 `style:*`/`verify:*`、`ci.yml` | P0 参数冻结；本计划批准 |
| 1 | m14 | 串行 | `m14-*.css`、`theme-tokens.ts`、`workbench-theme.ts`、`host-theme.ts`、`use-workbench-theme.ts`、`button.tsx`、`feedback/*`、SC-01/02/04 | m00 done |
| 2 | m09 | 串行 | `m09-*.css`、`workbench-shell.tsx`、`workspace-tabs.tsx`、`pane-gutter.tsx`、`query-detail-layout.ts`、`sql-pane-layout.ts`、`use-drag-resize.ts`、`connection-search.ts`、`m09-frame.mjs` | m14 done；**先清 13 红** |
| 3 | m01 / m02 / m05 | 并行 | 各自 `files` + `mNN-*.css` | m09 done |
| 4 | m03 | 串行 | `sql-workspace-tab.tsx`、`sql-cmdbar.tsx`、`sql-run-workspace.tsx`、`maintenance-toggle.tsx`、`sql/use-tab-execution.ts`、`sql/run-snapshot.ts`、`sql/use-query-maintenance.ts`、`m03-cmdbar.mjs` | m05 done；**先补 m03 脚本** |
| 5 | m04 / m06 | 并行 | 各自 `files` + `mNN-*.css` | m03 done |
| 6 | m07 | 串行 | `m07-*.css`、`query-result-grid.tsx`、`data-grid.tsx`、`grid-search/use-find-shortcut.ts`、`db-table.ts` | m06 done |
| 7 | m08 / m10 / m11 / m12 / m13 | 并行 | 各自 `files` + `mNN-*.css` | m07 done（m11 另需 m04） |

**批基线规则（与批次表同属硬约束）**：

1. **每批入口冻结一份基线**：`baseline/batch-<N>/`（计算样式快照 + DOM 签名 + 设计稿哈希），批内比对，**批末重新采集**；不得沿用上一批基线做跨批断言。
2. **m00 的 V1（分片拼接 == 冻结件）与 V4（迁移前后 0 差异）改为一次性判据**：只在 batch 0 迁移窗口运行一次，`oneShot: true`，窗口过后输出「已完成/已过窗口」，**不再常驻跑**，也不得再计入 NQ 挂账。
3. 批次内的样式/结构断言一律用**当批基线**；跨批比较只允许做趋势记录，不得作为 pass/fail 判据。
4. 基线文件与 `params/frozen.json` 的哈希不一致时，按 RD-1 停机重取。

### 3.2 冲突检查方式（每次开工前、每次收口前各跑一次）

1. **写集求交**：读 `modules.json`，同批模块的 `files ∪ writeSetCss` 两两求交，必须为空；`seamFiles` 只允许出现在 m00。
2. **生成物归属**：`src/client/style.css`、`style-css.ts`、`theme.css` 出现在任何模块写集即红（F2）。
3. **文件级所有权**：`npm run style:owner -- --batch <N>`（m00 已提供 `--batch` 入口，A §2.1 判据 6）退出码 0。
4. **依赖顺序**：`dependsOn` 必须全部落在更早批次；违例数 0。
5. **动态租约**：任何跨写集改动走 `cross-module-request`，Leader 发临时租约并记入 `reviews/lease-log.md`；租约未登记即视为越界（SL-1）。
6. **同文件单写者**：静态写集已不相交；共享层（`use-drag-resize.ts`、`db-table.tsx|ts`、`floating-surface.tsx`、`search-select.tsx`、`schema-cache.ts`、`theme-tokens.ts`、`tree/search-tree.tsx`）签名冻结，只允许 owner 改实现。

### 3.3 生成物 `style.css` 单一写者

- 唯一写者是**构建槽**（m00 owner 会话），只有它执行 `npm run style:build` 与最终冻结。
- 其他会话改完分片后本地可生成一次以自测，但「刚生成又 stale」属正常（DoD §3.1 已定），不得反复覆盖生成物补差异，更不得手改生成物。
- 收口时由构建槽统一重建、`git diff --exit-code` 校验三件生成物、记录 sha256。

### 3.4 可并行旁路（不阻塞依赖链）

- 纯测量/取证（31 路由快照、Ctrl+F 三场景、picker 三态）；
- 纯文档（P0/P1/P2 产物）；
- 不在 seam 集、不在 m00 写集的 TS/TSX 收尾（如 m14 的 token 文件）；
- verify 脚本的用例草稿（但接夹具必须等 m00 的 runner 契约稳定）。

**不可提前**：`seamFiles` 内的文件、`styles/*.css` 的新建、`package.json` 的 `verify:*`、`ci.yml`。

### 3.5 检查点（本地 git，已授权）

| 项 | 规则 |
|---|---|
| 用途 | 为 831 项未提交变更建立可回退基线，供多会话开发与 RD-3/RD-5 回滚使用；**不代表验证通过** |
| 标签 | `checkpoint/stage-c-docs`（本地 tag） |
| 执行方式 | **分两步，不一次全提**：第一步只提交 `stage-c/**/*.md` 与两份设计稿 html（中间态快照，设计稿此刻仍在被改）；第二步等所有写者静默后，再提交脚本与样式分片并打 tag |
| 提交拆分 | commit 1：文档与设计稿；commit 2：`scripts/**`、`src/client/styles/**` 及对应源码改动。**tag 只打在 commit 2 上** |
| 锁 | `.git/index.lock` 存在时等待其消失再操作，不得强删；若发现他人已 staged 的越界文件，先 `git restore --staged` 撤回，不随本次提交 |
| 提交前剔除 | 临时探针（`probe-*.mjs`、`*-probe.*`、`tmp*.mjs`）、`artifacts/**`、缓存（`node_modules`、`.cache`、`.tmp`）、任何凭证类文件（`.env*`、`*.pem`、`*.key`、含 token 的本地配置）；**先 `git status` 筛一遍再 `git add` 指定路径**，不使用 `git add -A`。`verify-report/` 属可再生成的证据，若要纳入必须在提交信息里声明 |
| 提交信息 | 必须写明「半成品快照，未通过验证，非可交付状态」+ 本次包含/排除范围；禁止使用 `feat`/`fix` 等会让人误以为已验收的类型 |
| 允许 | 精确路径 `git add`、`git add -f`（仅用于 `.trae/**` 这类被 `.gitignore` 第 10 行忽略、但需纳入快照的文档）、`git commit`、`git tag checkpoint/stage-c-docs`、`git status` / `git diff` / `git log`、`git restore --staged`（仅撤回越界暂存） |
| 禁止 | `push`、`rebase`、`force`、`reset --hard`、`checkout -- .`、`clean -f`、修改任何 git 配置、改写已有提交 |
| 后续 | 每批收口可追加新 tag（`checkpoint/stage-c-batch-<N>`），规则同上；旧 tag 不移动 |

检查点只解决「能回退」，不解决「是否通过」；放行仍以 P4/P5 门禁为准。

---

## 4. 门禁

### 4.1 基础门禁（G0 + 四道）

| 门禁 | 命令 | 通过口径 | 现状 |
|---|---|---|---|
| **G0 na 闸门** | `npm run verify:modules` 摘要逐模块核对 | **`na` = 0**；`na > 0` 即该模块判「未验证」，不得进入 pass 统计、不得放行。优先级与参数冻结等同 | 另一条线在改 runner（na 仍退出 0）；修复前由门禁按报告 `na` 计数人工卡 |
| 构建 | `npm run check` | 退出码 0；含 `check:type-only-deps`、`typecheck`（host+client）、`test`、`style:build:check`、`build` | 已就位 |
| lint | `npm run typecheck` + `npm run style:gate` + 禁用项扫描（待建） | 0 error；禁用项命中 0 | **无独立 linter**（无 eslint/biome 配置）。代偿口径：类型检查 + F1–F5 + 禁用项扫描；不得因此跳过。新增 linter 属计划外，需 Leader 批准 |
| 测试 | `npm test` + `npm run test:ui` + `npm run test:style-gate` + `npm run verify:modules` + 交付关键套件（`test:sql-workspace`、`test:theme-ui`、`test:kafka-readonly-ui`、`test:oracle-types-ui`、`test:behavior`） | 全部退出码 0；`test:style-gate` 必须全量 31 路由（子集只允许 `PARTIAL` 且非零退出） | 已就位；**任何闸门同一时刻只允许一个实例**（D36：并发残留会互相污染） |
| 安全 | `npm audit --omit=dev --audit-level=high` + 凭证/内网 IP 扫描 + `npm run test:package-closure` + `check:type-only-deps` | high/critical = 0；凭证命中 0；依赖闭包通过；**本轮新增依赖 = 0** | 无现成脚本，需在 P3 前补齐最小扫描；网络不可用时以「锁文件人工核对 + 无新增依赖」代偿并记录 |

**禁用项扫描清单**（与项目规则一致）：`console.log` 调试残留、`eval(`、`new Function(`、`document.write(`、`innerHTML`、裸 `any`、硬编码 API Key/Password/Token/内网 IP、SQL 字符串拼接。

**门禁顺序**（顺序错了就是恒真）：
`na 闸门（G0） → params-check → style:freshness → style:owner → typecheck → verify:<id> → style:build:check → build → test:style-gate → 安全扫描`。
CI 现有顺序 `style:freshness → style:owner → style:build → git diff --exit-code → 各 UI 套件` 保持不变，本计划不改 CI 结构。

### 4.2 断言取值同源（硬门禁）

- **唯一来源**：`params/params.json`。verify 脚本只能 `import` 参数键，不得内联期望值；`expected` 字段必须带 `paramRef`。
- **禁止来源**：实现实测值、`getComputedStyle` 当前值、CSS 生成物、别的断言。
- **校验器**（归构建槽，P3 开工前就位）：`params-check` 检查四件事——① 每条 check 的 `paramRef` 存在；② 每个参数有 `source`；③ `expected` 无裸数字/裸颜色字面量（正则白名单只放 `paramRef`、`DECISION:`、`DESIGN-GAP`）；④ 每个参数的 `designHash` 与 `params/frozen.json` 对应设计稿哈希一致（不一致即取数作废）。
- **反例（已发生）**：m14 任务卡曾写「控件 26 / 表行 28 / 表头 24 / 页签 28」，四项在设计稿全部找不到，连续通过四次审查才暴露（DoD §4.1）。本门禁就是为堵这类。

### 4.3 基线快照口径（修 m00 的 NQ 根因）

- 计算样式快照与 DOM 签名基线**属于批次**，不属于整个 stage：每批入口冻结一份 `baseline/batch-<N>/`，批内比对，批末重新采集。
- m00 的 V1（分片拼接 == 冻结件）与 V4（迁移前后 0 差异）是**一次性判据**：只在 m00 迁移窗口运行一次，标 `oneShot: true`，窗口过后输出「已完成/已过窗口」并**停止常驻运行**，不再计入每轮桶计数，也不得再形成 NQ 挂账。
- 当前 `verify-report/m00.json` 的 V1/V4 NQ **不是实现红**，是判据窗口错位；P4 前必须改正口径，否则「NQ 2 条」会永久挂账。

### 4.4 每模块验证出口（`verify:<id>`）

| 判据 | 要求 |
|---|---|
| FAIL | = 0（含 `UNVERIFIED-mutation` 不计入 pass） |
| na | = 0。**这是门禁第一项（G0）**：`runner` 对未接夹具的模块输出 `na: 未实现` 且**退出码 0**，是当前最大的假绿入口；`na > 0` 的模块直接判「未验证」，不得计入 pass、不得放行。另一条线在改 runner 退出码，门禁在此之前按报告 `na` 计数硬卡 |
| 断言数 | = 任务卡 = `modules.json.verify.assertions`；不一致必须先改 `modules.json` 并在报告里写明原因 |
| 变异 | 每条 PASS 有 `mutationVerified: true`；P0 断言必须 100% |
| 设计缺口 | 只允许 `DESIGN-GAP-Dnn` 且 D 号已登记，逐条列示，不计 pass |
| 数值出处 | 每条 `expected` 可追到 `paramRef` → 设计行号或 `DG-xx` |

---

## 5. 每阶段评审门禁（Reviewer ≠ Coder）

### 5.1 总则

- 每阶段结束必须有**独立 reviewer 会话**出评审报告；评审者不得是写者，也不得是同一模块的实现者。跨模块互评允许（A 评 B、B 评 A）。
- 风险分级决定轮次：

| 风险 | 场景 | 轮次 |
|---|---|---|
| 低 | 纯文档补充、单模块纯 CSS、无逻辑分支 | 自验证 |
| 中 | 组件结构变化、跨模块契约消费、共享层消费、差集分类 | 自验证 + **一轮对抗式审查**（独立角色先尝试推翻结论） |
| 高 / 生产关键 | `style.css` 生成链、`package.json`、`ci.yml`、共享层签名、`editor.tsx` 快捷键、**断言本身的有效性**、装包交付 | **三轮全走**：① 自验证 ② 对抗式独立评审 ③ 人工终审 |

- 评审报告必须列**阻断项**（`B-<阶段>-<序号>`）；阻断项清零才允许进入下一阶段。非阻断观察项写 `O-` 前缀，指派 owner，不得静默丢掉。
- 每份报告都必须有**阻断项清单**与**放行结论**；无阻断时显式写「阻断项：无」，无结论视为未评审（模板见 §5.5）。
- 评审只写结论与证据，不改代码；要改由写者会话改。

### 5.2 分阶段评审内容

| 阶段 | 风险 | 评什么 | 必查项 |
|---|---|---|---|
| P0 参数 | 高 | 参数表 | 随机抽 ≥10 条，由 reviewer **独立回设计稿重新取值**；行号存在且内容相关；`DG-xx` 与 `deviations.md` 对得上；设计稿哈希与 `frozen.json` 一致 |
| P1 差集 | 中 | 差集文档 | 双向差集：设计/Navicat 元素清单 ↔ 实现 DOM，**缺项与多项都要有**；T1/T2/T3 分类无「没有=多余」的误判；整页通道证据 |
| P2 模块文档 | 中 | 任务卡 | 写集/依赖抄自 `modules.json`；断言全部改为 `paramRef`；变异计划可执行；预估可用于 SL-3 判定 |
| P3 开发 | 中（m00/m14/m09/m03 为高） | 代码 | 见 §5.3 AI 高敏感口径；越界文件 0；`!important` 不增；公共件复用声明已兑现 |
| P4 验证 | 高 | 断言有效性 | 见 §5.4；变异红绿双向取证；`na=0`；断言数对齐；无 OR 判据假绿 |
| P5 交付 | 高 | 交付单与真机 | 版本/哈希/进程时间三项核对；冒烟 P0 全过；失败项清零；收尾还原 |

### 5.3 代码段：AI 生成代码高敏感口径

评审必须逐条给结论，不能只写「看着没问题」：

1. **幻觉 API**：调用的库函数/参数是否真实存在（读源码或类型定义核实）；正则必须实测，不靠肉眼。
2. **重复造轮子**：新函数前 `rg` 既有 Utility；对照 `shared-components.md` 表 1/表 3；同类实现第二套即 RV-3 不通过。
3. **过度设计**：单点不建抽象层/工厂/策略类/运行时开关；简单 if-else 不上升为模式（RV-4）。
4. **注释与代码一致**：注释说的行为与实现是否一致；删改后旧注释是否同步（AI 常见失真）。
5. **安全合规**：无凭证硬编码、无内网 IP、无 PII 进日志；输入校验（Null/Empty/超长/非法格式）；SQL 参数化，禁止拼接。
6. **项目硬规则**：无 `any`、无 `console.log`、无魔法数字、嵌套 ≤3 层、函数 ≤80 行、组件 ≤300 行、异步有错误分支、`catch` 不吞错。
7. **越界与规模**：实际改动 ≤ 预估 ×1.5 且 ≤ +200 行；写集外文件 0。

### 5.4 验证段：审「断言会不会恒绿」

- **变异双向取证**：人为改坏实现 → 目标断言必须变红 → 还原 → 必须复绿。只报通过率不构成判据有效。
- **反假绿清单**：OR 判据（`!visible || value===''`）、`cond(..., true, ...)`、拿数据源和自己比（S4 的 rail 空断言曾如此）、`display:none` 元素上取值、`first()` 命中隐藏副本、在旧生成物上断言（改完 `style.css` 未跑 `style:build`）。
- **量具正确**：外框 vs 内容盒、行盒 vs 输入框、父盒 vs 子盒；「数值对但关系错」（如 `flex:none` 让 `margin-left:auto` 失效）必须覆盖父子盒关系。
- **覆盖存在性**：断言只能校验「存在的对不对」，缺按钮/缺空态要靠 P1 双向差集，不在 P4 补。
- **行为与几何分开**：纯几何全绿不代表能用；Ctrl+F、输入删除等必须有真按键/真打字用例。
- **单实例**：跑闸门前确认无残留 `ui-region-gate.mjs` / `probe-fixture.mjs` 进程（D36）。

### 5.5 评审报告存放路径与模板

```
.trae/documents/ui-verification/stage-c/reviews/
  <P0|P1|P2|P3|P4|P5>/
    <stage|module>-review-r<轮次>.md
    <stage|module>-review-r<轮次>.json     # 机器可读：{stage, reviewer, risk, round, blocking[], verdict}
  lease-log.md                              # 跨写集临时租约
  mutation-matrix.md                        # P4 变异验证矩阵
```

报告必填字段：阶段/模块、reviewer 会话 ID、风险级、轮次、评审范围（文件 + 行号）、逐项结论（通过/不通过 + 证据命令与输出摘要）、**阻断项清单 `B-xx`**（含证据与修复建议；没有也要显式写「阻断项：无」，不得省略）、观察项 `O-xx`（owner）、**放行结论 verdict**（`放行` / `有条件放行（列出条件）` / `不放行`，并对应到 `PASS` / `PASS-WITH-OBSERVATIONS` / `BLOCKED`）、日期。

两份文件缺一不可：`.md` 给人读，`.json` 给门禁读；`blocking` 数组为空也必须存在，`verdict` 不得缺省。**没有放行结论的报告视为未评审**。

---

## 6. 角色分工与会话模型

| 角色 | 会话职责 | 可写 | 不可写 |
|---|---|---|---|
| Leader（发起会话） | 发号（D 号）、裁决跨模块申请、批准计划外变更、最终收口 | `reviews/lease-log.md`、计划类决策 | 产品代码、评审报告（避免既是裁判又是球员） |
| DOC 会话 | P0/P1/P2 文档 | `.trae/documents/ui-verification/stage-c/**`（`reviews/` 除外） | 任何 `src/`、`scripts/` |
| DEV 会话（每模块一个） | P3 开发 | 本模块 `files` + `writeSetCss` + 本模块 verify 脚本 | 其他模块写集、生成物、`package.json`（除 m00 槽） |
| 构建槽（m00 owner） | 生成链、runner、`package.json`、`ci.yml`、新鲜度 | `style.css`/`style-css.ts`/`theme.css`（仅生成）、`scripts/lib/**`、`_runner.mjs` | 模块产品代码 |
| VERIFY 会话 | 跑 `verify:<id>`、采集证据、写变异矩阵 | `verify-report/`、`reviews/mutation-matrix.md` | 产品代码、断言实现（只能报缺陷） |
| REVIEW 会话 | 独立评审 | `reviews/**` | 产品代码、断言、文档正文 |

**单写者规则**：

1. 同一文件同一时刻只有一个写者；静态写集已互斥，动态改动靠 `lease-log.md` 登记（文件 → 会话 → 起止）。
2. 生成物三件（`style.css`、`style-css.ts`、`theme.css`）任何时候只有一个写者：构建槽。
3. 文档也遵守单写者：`params.json` 只有 DOC 会话写；评审报告只有 REVIEW 会话写；Leader 不改正文。
4. 一个会话不得同时担任同一模块的 DEV 与 REVIEW；也不得在同一批次里既写公共件又评用它的人。
5. 会话不确定时按 Leader 推荐执行，不自行扩大范围。

---

## 7. 交付定义：「可直接测试的终版」

### 7.1 版本号规则

- 版本由 `plugin-installer` 的打包任务**每任务递增一次**（`docs/packaging.md` 第 18 行），不手改、不跳号、不重复使用同一版本安装。
- 交付判据：仓库 `package.json` 的 `version` == 安装后宿主插件目录 `dsh-database/package.json` 的 `version` == 交付单记录版本。
- 当前仓库版本：`0.1.0-alpha.12.198`（2026-11-15 实测）。

### 7.2 装包步骤（顺序固定）

```text
0. G0：verify:modules 摘要逐模块 na=0（na>0 直接停，不进入后续）
1. 冻结：params/frozen.json + src/client/styles/manifest.json + style.css sha256（交付单记录所用哈希）
2. npm run check
3. npm run verify:modules        # 期望 FAIL=0、na=0、断言数=规划
4. npm run test:style-gate       # 全量 31 路由，单实例
5. npm run test:ui && npm run test:theme-ui && npm run test:sql-workspace
6. npm run test:kafka-readonly-ui && npm run test:oracle-types-ui && npm run test:behavior
7. npm run install:desktop       # 委托 plugin-installer：pack + --no-exe --install
8. 三项核对（见 7.3）
9. 真机冒烟（见 7.4）
10. 写 DELIVERY-<version>.md，收尾还原
```

### 7.3 安装后三项核对（缺一不算交付）

| # | 核对 | 命令/方法 | 通过 |
|---|---|---|---|
| 1 | 版本一致 | 读宿主安装目录 `dsh-database/package.json` 的 `version` | == 仓库版本 |
| 2 | 产物一致 | 比对宿主 `lib/client.js` 与仓库构建产物的 MD5 | 完全相同 |
| 3 | 真的是新进程 | 宿主进程启动时间 vs 安装完成时间 | 启动时间晚于安装时间 |

### 7.4 真机冒烟清单（必须逐项打勾）

| # | 场景 | 判定 |
|---|---|---|
| S1 | 冷启动工作台，左树渲染 | 无空白、无报错、树行 20 高 |
| S2 | 侧栏搜索：输入/清空/Esc | 行数过滤正确、清空复原、焦点不丢 |
| S3 | 左树深层文件夹（≥3 层） | 缩进逐级 14、连接线连续、末子截断 |
| S4 | SQL 编辑器 Ctrl+F / Ctrl+Alt+F | 面板打开、计数正确、Esc 关闭；Alt 组合不冲突 |
| S5 | 命令条三 picker | 定宽 117（≥1024）/ 82（<1024），选中不缩水；查询 picker 取自树同源 |
| S6 | 执行查询 | 结果返回；状态行连接名/行数/耗时正确 |
| S7 | 结果网格 Ctrl+F | 仅网格内生效，编辑器内不抢 |
| S8 | 列宽拖拽 | 1:1 跟手，越界松手稳定，其他列不动 |
| S9 | 结果底部条带 | 查找条/详情/页脚各就各位，页脚单行 25±1 |
| S10 | 对象页 + 详情抽屉 | 字段/对象/AI 三段可达，长值有 title，未知值显示「—」 |
| S11 | Kafka 总览/消费组/详情 | 徽章语义正确、长 Topic 两行夹取、长消息 220 限高可滚动 |
| S12 | Redis / Nacos / Oracle 各 1 条主路径 | 列表/详情/写入保护符合预期 |
| S13 | 主题浅/深切换 | 无低对比文本，警告块边界可辨 |
| S14 | 575px 窄栏 | 无横向溢出、按钮不被挤走、标题可读 |
| S15 | 维护模式开关 | 同连接全局生效，只读环境写入被拦 |

### 7.5 必须为零的失败项

- `FAIL` = 0、`na` = 0、未登记 `DESIGN-GAP` = 0；
- 无出处数值 = 0；手改生成物 = 0；越界文件 = 0；
- 安全扫描 high/critical = 0；硬编码凭证 = 0；新增依赖 = 0；
- 冒烟 S1–S15 全部通过（不允许「推测正常」）；
- 装包三项核对全部成立。

### 7.6 允许非零但必须列示

- 已登记 `DESIGN-GAP-Dnn`（附 D 号、保留值、替代护栏）；
- `NOT-QUANTIFIABLE`（附原因，且不计入 pass 率）；
- `O-xx` 观察项（附 owner 与计划阶段）。

---

## 8. 三类分档规则（Navicat 对照与「多出来的功能」）

任何差异先分档，再决定动作；**判定顺序必须是 T1 → T2 → T3**，禁止把 T1 当 T3 删。

| 档 | 定义 | 动作 | 证据要求 | 例子 |
|---|---|---|---|---|
| **T1 参考有、我方无** | Navicat 有该功能/形态，我们没有 | **只登记，不做**；写入 `diff/FEATURE-GAP.md` | Navicat 侧证据等级 A/A-/B；C 级（未取证）不得登记为「应该有」 | 结果区不设查找条（Navicat 无，设计有 → 不采纳 Navicat）；树底过滤栏（设计放顶部 → 不做）；菜单快捷键列 |
| **T2 我方有、参考无** | 我们多出来的功能/入口 | **不删**；保留功能，样式向 Navicat **最近语义**靠 | 说明「最近语义类比对象」+ 出处；改样式不改行为语义 | 第三个「查询」picker（DG-04 保留，按 picker 族定宽）；「保存修改」收进菜单（D39，单入口语义）；维护模式提示 |
| **T3 纯重复 / 死代码 / 无消费装饰** | 同一结果两套实现、零引用、无动态消费的装饰 | **可删**，但需三证齐 | ① `rg` 零引用（排除字符串/动态键消费）；② 无导出/无测试引用；③ 非 `shared-components.md` 登记件 | 网格查找条两套宽度（DUP-02 删 `11em` 一套）；`railRun`（D18 已判死代码，但**保留现状待 Leader 裁决**）；手写 `role="menu"` 容器（DUP-05 收敛到 `MenuSurface`） |
| 禁止 | — | 把「设计稿没画」当 T3；把「Navicat 没有」当删除理由；把行为差异伪装成样式差异 | — | — |

**T3 删除流程**：先登记 D 号 → 独立评审确认三证 → 删除 → 跑全量门禁 → 在 `deviations.md` 记录「删了什么、替代路径是什么」。删功能不是「对齐设计」。

**删除与新增同账（2026-11-15 增补，Leader 定）**：凡删除脚本/测试类文件，提交信息必须三问齐备——① 删什么（完整路径与数量）；② 为什么（审计依据或替代路径）；③ 还有谁引用（`package.json`、CI、`modules.json`、docs 的核查结果）。禁止把删除留在工作区等下一次检查点顺手带走；检查点若记录到未申报的删除，按 §9 停机规则暂停并回退。参考案例：10 个 `knowledge-*-acceptance.mjs` 与 `dsh-database-exe.cs` 被无 commit 删除，`git log --diff-filter=D` 只能追到检查点 `ddd5849`，后于 `df0bf5d` 恢复。

---

## 9. 风险与止损点（什么时候停下来重做）

| # | 触发信号 | 立即动作 | 谁决定继续 | 重做范围 |
|---|---|---|---|---|
| RD-1 | 设计稿哈希变化（`params/frozen.json` 不匹配） | 停受影响模块；重跑 P0 取值；受影响断言全部置 `UNVERIFIED` | Leader | P0 增量 + 受影响模块 P2 |
| RD-2 | 断言恒绿：删掉实现仍 PASS，或出现 OR 判据/自比 | 停；该断言作废；重写并做红绿双向取证 | REVIEW | 该模块断言集 |
| RD-3 | 同一模块连续两轮返工仍红，或 diff > 预估 ×1.5 | 停；回退到批入口快照；重新切分或缩小范围（SL-3） | Leader | 该模块 |
| RD-4 | 写集外文件出现（F1 `foreign-file`） | 撤出越界文件，报 Leader（SL-1） | Leader | 该改动重新归属 |
| RD-5 | 生成物被手改，或层叠顺序变化（F3①/F2 红） | 停；构建槽重建并冻结；追查手改来源 | 构建槽 + Leader | 生成链 |
| RD-6 | 夹具绿、真机红（快捷键拦截、页脚脱离 keydown 作用域等宿主集成层问题） | 停；先查宿主集成层，不得改夹具迁就 | Leader | 该模块 + 集成层用例 |
| RD-7 | 为过闸门改断言/放宽阈值/删用例 | 停；视为作弊；回滚断言与阈值 | Leader + REVIEW | 断言集 |
| RD-8 | 想新增依赖、接口、工厂、运行时开关 | 停（SL-2/SL-4）；走申请 | Leader | 方案 |
| RD-9 | 同时 ≥3 个模块红，且红的根因相同 | 停并行；回串行修基础设施 | Leader | 基础设施 |
| RD-10 | P5 开始后仍发现产品缺陷 | 停交付；退回 P3 对应模块；版本号不递增 | Leader | 该模块 |

**止损报告格式**（沿用 DoD §3）：`STOP-LOSS 触发：RD-x / 模块 / 预估 / 实际 / 越界文件 / 原因 / 建议`。

**重做而非叠加的判据**：同一处补丁 ≥2 次仍未清零、或修复引入新红 ≥1 条，即判定「方案不对」，回退重做，不许继续叠。

---

## 10. 当前进行中与待办清单（按实况，不猜）

### 10.1 已完成（有证据）

| 项 | 证据 |
|---|---|
| m00 六条 seam 拆分 | `m00-seam-check.md §6.2`：S1–S6 `--compare` 差异条目全 0 |
| CSS 生成链与分片 | `src/client/styles/` 267 分片 + `manifest.json`；`style.css` 含 generated banner；`style:gate` 三段脚本存在 |
| 15 个 verify 脚本文件 | `scripts/verify-modules/` 有 m00–m02、m04–m14（**缺 m03**） |
| 计划评审 | `review-stage1/2/3` 已出；rev5 已按 M1–M6 修（见 `G-返工落实对照.md`） |
| 部分模块产品改动 | D27–D39 记录了 m05/m07/m08/m09/m12/m13 的实际落地 |

### 10.2 进行中 / 阻塞（按优先级）

| # | 事项 | 现状证据 | 下一步 | 归属 |
|---|---|---|---|---|
| 1 | 设计参数冻结与参数表 | `params/` 无参数表；设计稿 02:44 才改过 | 建 `params.json` + `frozen.json`；重取受影响值 | DOC |
| 2 | m09 13 条红 | `verify-report/m09.json`：4 条 gutter 选择器 null（V3/V4/I1/I2）、8 条 20s 超时（V7/F1/F2/F4/F5/F6/F7/I3）、V6 左栏实测 206≠210 | 先修选择器与夹具时序，再判 V6 是设计差还是实现差 | DEV(m09) |
| 3 | m02 I2 双击开两份工作台 | 报告：`tabsBefore=5, tabs=10` | 查双击事件是否重复绑定；补回归 | DEV(m02) |
| 4 | m03 验收脚本缺失 | `scripts/verify-modules/m03-cmdbar.mjs` 不存在；报告 `na: 未实现` | 按 E §4 建 17 条断言并接夹具 | DEV(m03) |
| 5 | 10 个模块未接夹具 | m04–m08、m10–m14 报告 `fixture.build 未提供` | 逐模块接 `createWorkbenchFixture` | 各 DEV |
| 6 | 变异验证 0 条 | 所有报告 `passVerified=0`；E §16 仍写「尚无」 | 先 m01/m02/m09，再随模块推进 | VERIFY |
| 7 | 独立评审 0 份 | `stage-c/reviews/` 不存在 | 建目录与模板，m01 先跑 | REVIEW |
| 8 | 断言未同源 | verify 脚本内联 `SCALE` 等字面量 | 接 `params.json` + `params-check` | 构建槽 |
| 9 | 断言数漂移 | m01 16/14、m02 21/20、m05 17/15、m09 22/18、m10 18/17、m14 19/20 | 对齐 `modules.json` 或补原因 | Leader |
| 10 | m00 判据窗口错位 | V1 `byteEqual=false`、V4 基线漂移，均记 NQ | 改一次性标记 + 批基线口径 | 构建槽 |
| 11 | lint / 安全门禁缺位 | 无 eslint/biome；无 audit/secret-scan | 补最小扫描（不加依赖） | 构建槽 |
| 12 | 831 项未提交变更 | `git status` 831 条；分支 `cleanup/d0-redundancy` | 已授权：按 §3.5 筛除垃圾后分两个 commit，打本地 tag `checkpoint/stage-c-docs`；不 push/rebase/force | 构建槽 + Leader |

### 10.3 尚未开始

- P0 参数表、P1 差集三件套、P2 任务卡：**均未产出**（`tasks/`、`diff/` 目录不存在）。
- P4 变异矩阵、P5 交付单：未开始。
- T1 功能缺口登记：未建 `diff/FEATURE-GAP.md`。

---

## 11. 附：命令速查

```powershell
# 状态盘点
Get-ChildItem verify-report/*.json | ForEach-Object { $r = Get-Content $_ -Raw | ConvertFrom-Json; "$($r.summary.id) pass=$($r.summary.pass) fail=$($r.summary.fail) na=$($r.na.Count)" }

# 门禁
npm run check
npm run style:freshness
npm run style:owner
npm run style:build
npm run style:build:check
npm run test:style-gate
npm run verify:modules
npm run install:desktop

# 单模块
npm run verify:m01

# 并发残留清理（D36）
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'ui-region-gate\.mjs|probe-fixture\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

## 12. 本计划明确不做什么

1. 不修改三份设计稿，不改 `regions.json` 的既有区域定义。
2. 不新增依赖、不新增抽象层/工厂/策略类/运行时开关（RV-4、SL-4）。
3. 不为了让门禁变绿而放宽阈值、删用例、改断言（RD-7）。
4. 不在 P4/P5 修产品代码；发现缺陷退回 P3。
5. 不把 Navicat 的 C 级未取证项当依据（D 文档口径）。
6. 不删除 T2 类「我们多出来」的功能；T3 删除必须有 D 号与三证。
7. 不手改 `src/client/style.css`、`style-css.ts`、`theme.css`。
8. 不在同一文件上开两个写者；不绕过 `lease-log.md`。
