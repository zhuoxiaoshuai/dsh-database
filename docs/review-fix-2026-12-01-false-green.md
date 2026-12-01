# 验收假绿修复：B-31 ～ B-35 剩余入口补齐（2026-12-01）

> 依据：[全仓代码评审（2026-11-28）](code-review-2026-11-28.md) 的 B-31 / B-32 / B-34。
> 分类：B（行为缺陷）修复。**未混入重构、架构改造或冗余清理。**
> 范围：只改 `scripts/` 下的验收与门禁脚本 + 新增回归测试。**产品代码 `src/` 零改动。**

## 0. 背景与实际起点

2026-11-30 的方案基于当时的工作树立项。实施当天（2026-12-01）复核发现，
**并行改动已先行实现了五项缺陷的主体部分**，落点如下：

| 项 | 并行改动已实现 | 位置 |
| --- | --- | --- |
| B-31 | 区域判定三态化 + `regionExitCode()` | `scripts/region-ga01-03/report.mjs` |
| B-32 | V5 缺件判红 + `summarizeVisibleOverflow()` | `scripts/lib/visible-overflow.mjs`、`scripts/verify-modules/m14-base.mjs` |
| B-33 | 消息正文改量 `.db-query-result-body` + `resultTabsVerdict()` | `scripts/lib/acceptance-shared.mjs`、`scripts/ui-region-acceptance.mjs` |
| B-34 | `ui-behavior.mjs` / `ui-whole-page-acceptance.mjs` 接入 `runtimeFailureItems()` | `scripts/lib/acceptance-shared.mjs` |
| B-35 | 锚点严格门禁 `anchorsBlockingRows()` + 台账 `specSha`/`assertionSha`/`sourceTreeSha` 三重指纹 | `scripts/lib/acceptance-gates.mjs` |

共享判据层已正确，但**入口层仍有四处假绿未被覆盖**。本次只补这些缺口，
不重复实现已有能力，也不改动已正确的部分。

---

## 1. B-31 · 区域判定的 N/A 漏判（入口层）

### 根因

`scripts/region-ga08-09/measure-ga08.mjs` 与 `measure-ga09.mjs` 的区域汇总是：

```js
regionVerdict: Object.values(dimensions).some(section => section.verdict === 'FAIL') ? 'FAIL' : 'PASS'
```

**只要没有 FAIL 就一律 PASS**——零检查项与全 N/A 都会得到 PASS。
同族的 `scripts/region-ga01-03/report.mjs` 已由并行改动修正为三态判定，
本处未跟上。

### 修复

- 两处区域汇总改为三态：`FAIL` → 失败；存在 `PASS` → 通过；其余（全 N/A）→ `N/A`。
- `scripts/region-ga08-09/index.mjs` 的退出码由
  `summary.some(row => row.verdict === 'FAIL') ? 1 : 0`
  改为 `summary.some(row => row.verdict !== 'PASS')` —— **N/A 必须阻断**。
- 同族入口 `scripts/region-ga04-05/index.mjs` 原有
  `if (report.regionVerdict === 'FAIL') process.exitCode = 1`，
  同样会让 N/A 退出 0，一并收紧。

### 口径对齐

「全 N/A → N/A」与「N/A 退出码非 0」在本仓库是既有约定
（`region-ga01-03/report.mjs` 的 `regionExitCode`），
本次是**把其余入口对齐到该约定**，不是发明新规则。

---

## 2. B-32 · runner 仍未消费 `spec.fixtureDom`

### 根因

`scripts/verify-modules/m14-base.mjs` 向 runner 传了 `fixtureDom: FIXTURE_DOM`，
其文件头注释也承诺「runner 注入后自检，缺节点直接判红，不静默跳过」——
但 `_runner.mjs` **从未读取过这个字段**。它是一个死参数。

后果：夹具缺节点时，依赖该节点的断言因前提不成立而**空跑通过**。
这正是 V5 能「四件全缺失仍判绿」的机制性根因；
并行改动已在断言层（`summarizeVisibleOverflow`）堵住，但装置层仍未自检，
同类缺口会在其他模块复发。

### 修复

- `_runner.mjs` 新增导出函数 `missingFixtureDom(page, selectors)`：
  校验每个声明的选择器在页面上**存在且可见**（有绘制盒，且未被
  `display:none` / `visibility:hidden` / `opacity:0` 隐藏）。
- 在夹具就绪后、**任何断言执行之前**调用；缺件即判红并终止本模块，
  不执行其余断言（避免产出误导性的 PASS）。
- 页面不可用时（`evaluate` 不可用或抛错）返回**全部**选择器，
  交由调用方判红——**装置故障绝不放行**。

### 一处实现修正

首版把 `.catch()` 挂在 `page.evaluate(...)` 上，但 `page.evaluate is not a function`
是**同步抛出**，不会被 promise 的 `.catch()` 捕获，会把装置故障变成崩溃。
已改为先判 `typeof page?.evaluate !== 'function'` 再兜底。

---

## 3. B-34 · 页面运行时异常未决定退出码

### 根因

`scripts/ui-region-gate.mjs`（对应 npm `test:ui-gate`，**在 CI 阻断链上**）
收集了 `pageErrors`，但只用在异常分支拼进诊断文本：

```js
geometryDetail: ... + ' | ERR:' + pageErrors.slice(0, 3).join(' / ') + ...
```

退出码只看断言失败：`if (failed.length) process.exitCode = 1`。
**页面抛异常或 console.error，而 DOM 断言仍通过时，报告里有错误、退出码却是 0。**

同族 region 入口（`ga04-05` / `ga06-07` / `ga08-09`）同样只记录不阻断。

### 修复

- `ui-region-gate.mjs`：
  - 收集时**区分来源**——`kind: 'pageerror'` 与 `kind: 'console.error'` 分开记录；
  - `console.error` 需命中显式白名单才豁免，**pageerror 永不豁免**；
  - 用共享的 `runtimeFailureItems()` 把每条诊断转成**失败项**，
    推入 `results`，从而进入 `failed` 集合并决定退出码；
  - 报告新增 `pageErrorCount` 字段。
- `region-ga04-05/index.mjs`、`region-ga06-07/index.mjs`、`region-ga08-09/index.mjs`：
  页面运行时错误计入退出码表达式。

### 设计要点

**异常计退出码 = 断言化，而非旁路检查。**
不写成 `if (pageErrors.length) process.exitCode = 1`，
而是转成与普通断言同构的失败项——这样报告、退出码、CI 阻断三者同源，
避免「报告里有红但退出 0」这一类假绿再次出现。

---

## 4. B-35 · 本次未改动（并行改动已覆盖）

- 锚点侧：`anchorsBlockingRows()` 已把 MISMATCH / DRIFT / NO-FRAGMENT / FILE-MISSING 全部纳入阻断，
  严格口径与 baseline 迁移口径双入口已具备。
- 台账侧：`mutationEvidenceMatches()` 已比对 `replace`，
  并绑定 `specSha` / `assertionSha` / `sourceTreeSha` 三重指纹；
  缺指纹的存量条目按既定口径保守作废。

本次**未新增**相关实现，也未改 `verify-report/` 下的台账与基线文件
（更新基线是写操作，交由用户显式执行 `npm run anchors:check -- --update-baseline`）。

---

## 5. 回归测试

新增 `test/acceptance-false-green-remaining.test.mjs`（8 条）：

| 用例 | 覆盖 |
| --- | --- |
| B-31 ga08-09 region verdict keeps N/A distinct from PASS | 两处 measure 的三态判定 |
| B-31 ga08-09 exit code blocks N/A and runtime errors | N/A 与异常都进退出码 |
| B-31 other region entries keep N/A out of PASS | ga04-05 / ga10-11 / ga12-13 |
| B-32 runner consumes spec.fixtureDom instead of ignoring it | 死参数已被消费 |
| B-32 fixtureDom self-check treats missing and invisible nodes as failures | 自检语义 |
| B-34 ui-region-gate turns runtime diagnostics into failing rows | 来源区分 + 白名单 + 失败项 |
| B-34 ui-region-gate exits non-zero when runtime diagnostics exist | 失败项真的进 results |
| B-34 region entries count runtime errors into the exit code | 三个 region 入口 |

### 反向验证（改坏就红）

逐项把实现改回旧写法，确认对应测试变红，随后还原：

| 改坏项 | 结果 |
| --- | --- |
| ga08-09 区域判定还原为 `some FAIL ? FAIL : PASS` | RED ✔ |
| ga08-09 退出码还原为只看 FAIL | RED ✔ |
| runner 去掉 `missingFixtureDom` 自检 | RED ✔ |
| ui-region-gate 去掉 `runtimeFailureItems` | RED ✔ |
| ga04-05 去掉异常退出码 | RED ✔ |
| ga06-07 去掉异常退出码 | RED ✔ |

还原后 8 条全绿。

### 审计中发现的测试自身缺陷

首轮反向验证时，B-34 两条用例在改坏后**仍然绿**——说明断言只检查了
「出现了 runtimeFailureItems 这个词」，没有检查失败项是否真的进入退出码路径。
已补强为：失败项必须被 `results.push(` 推入、必须带可定位 id、
三处 region 入口的退出码表达式必须含异常计数。

---

## 6. 遗留项（本次未做，需另行决策）

1. **`scripts/region-ga10-11/` 与 `scripts/region-ga12-13/` 从未收集页面异常**。
   两者的 N/A 判定已正确（`!== 'PASS'`），但页面运行时错误完全不进退出码。
   补齐需要在多处 `browser.newPage()` 上挂监听——超出 B-34 评审明列范围
   （评审只列 `ui-behavior.mjs` 与 `ui-whole-page-acceptance.mjs`），且这两个入口
   无 npm 入口、不在 CI 阻断链上。**建议单开一项处理。**
2. **`anchors:check` 严格口径当前立即报红**（存量 FILE-MISSING / NO-FRAGMENT 未迁移）。
   这是门禁生效的预期表现。按已确认决策，**CI 保持不接入**；
   存量迁移完成后，再把 `anchors:check:migration` 纳入 `ci.yml` 阻断链。
3. **变异台账全量作废**（按已确认决策执行）。存量取证需用
   `npm run verify:audit-mutate` 重取；重取完成前，
   `verify:modules` 相关断言会处于 UNVERIFIED 桶（**不计入 pass**）。

---

## 7. 验证记录

全部命令在 `G:\ai\DSH\dsh-database` 下实测执行。

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 新增回归测试 | `node --experimental-strip-types --test test/acceptance-false-green-remaining.test.mjs` | **8 pass / 0 fail** |
| 类型检查 | `npm run typecheck` | 通过 |
| 样式一致性 | `npm run style:build:check` | 通过（style.css / theme.css / style-css.ts 与分片一致） |
| 构建 | `npm run build` | 通过（254081 bytes from 268 slices） |
| 打包 | `npm pack --dry-run` | 通过（146 files, 6.5 MB, exit 0） |
| 包闭合 | `npm run test:package-closure` | 3 pass / 0 fail |
| 全量单测 | `node --experimental-strip-types --test --test-concurrency=1 test/*.test.mjs` | **tests 1937 / pass 1936 / fail 1**（见 §7.1） |
| 产品代码零改动 | `git diff --stat src/` | 空 |
| 行尾 | — | `scripts/`、`test/` 改动文件全部 CRLF，与 HEAD 一致；`docs/` 沿用同目录 LF 规范 |

### 7.1 唯一失败项的归因（与本次改动无关）

```
test/connection-text.test.mjs:43
✖ saved settings shell-quote arguments without changing connection meaning
  Error: Command failed: bash -n -c mysql -h db.test -P3306 -u 'a b"$;&|<>`\c' -p -D 'd'\''rop;$(x)'
  /bin/bash: -c: line 1: unexpected EOF while looking for matching ``'
```

**这不是产品转义缺陷，而是 Windows → WSL 的 `bash.exe` 参数互操作问题。** 最小对照实验：

| 传递路径 | 结果 |
| --- | --- |
| `bash -n -c <text>`（经 Win32 argv，测试同路径） | exit 2，`unexpected EOF while looking for matching \`` |
| `bash -n`（同一文本经 stdin） | **exit 0，语法合法** |
| `bash -n -c "mysql -h db.test -u 'plain'"`（无特殊字符） | exit 0 |

同一段文本经 stdin 时 bash 判定合法，说明 `formatConnectionText` 产出的引号转义是**正确的**；
失败只发生在「文本作为 argv 穿过 Win32→WSL 边界」时——反引号在该边界被改写。

归因依据：该用例只依赖 `src/shared/connection-text.ts`、`src/shared/connection-login.ts`、
`src/host/saved-connections.ts`、`src/host/connection-service.ts`，
四者最后修改时间分别为 2026-11-30 11:59 / 2026-11-03 / 2026-11-27 / 2026-11-28，
**全部早于本次会话窗口**；且 `src/` 在本次会话窗口内零改动。

处理方式：属既存环境/测试装置问题，**本次未修改**（超出 B-31 ～ B-35 范围，且涉及产品代码），
建议单列一项：在 Linux/WSL 侧跑该用例，或把 `bash -n` 改为经 stdin 传入以规避 argv 互操作。

---

## 8. 改动文件清单

**新增**
- `test/acceptance-false-green-remaining.test.mjs`

**修改**
- `scripts/region-ga08-09/measure-ga08.mjs` — 区域判定三态化
- `scripts/region-ga08-09/measure-ga09.mjs` — 区域判定三态化
- `scripts/region-ga08-09/index.mjs` — 退出码纳入 N/A 与页面异常
- `scripts/region-ga04-05/index.mjs` — 退出码纳入页面异常
- `scripts/region-ga06-07/index.mjs` — 退出码纳入页面异常
- `scripts/ui-region-gate.mjs` — 运行时诊断转失败项并决定退出码
- `scripts/verify-modules/_runner.mjs` — 落实 `fixtureDom` 自检

**不修改**：`src/**`、`package.json`、`.github/workflows/ci.yml`、`verify-report/**`。
