# 测试体系迁移记录（2026-12-17 方案实施）

依据：`docs/test-suite-review-2026-12-17.md`、`docs/testing-strategy.md`、`docs/code-review-charter.md`。
约束：不 commit/不推送；不改 `src/`；不引入新依赖；工作树冻结在 `3072d1a`（git status 干净）开工。

## 0. 基线（开工实测，2026-12-18）

| 项 | 值 |
| --- | --- |
| HEAD | `3072d1a`（worktree clean） |
| 运行时 | Windows / Node v22.23.2 / npm 10.9.8（CI 为 Node 24） |
| 评审对象 | `test/*.test.mjs` **353** 文件（评审快照为 344，之后新增 9 个）、`test/helpers/` 9 文件 + `test/helpers.mjs`、`test/fixtures/` 26 文件 |
| 全量命令 | `npm test` → `npm run pretest` + `node --experimental-strip-types --test --test-concurrency=1 test/*.test.mjs` |
| 全量结果 | **3283 用例，3268 通过，15 失败，0 跳过，589.6 s** |

### 0.1 基线失败清单与分类（15 条）

| 文件 | 失败数 | 表现 | 分类 |
| --- | --- | --- | --- |
| `connection-worker-contract.test.mjs` | 8 | Redis worker 原生 fixture：`ENOTFOUND fixture` / 10 s `Worker contract deadline` | environment · `NOT_RUN(Node 24)`（CI 用 Node 24 复核；不改断言） |
| `client-review-b56-b60.test.mjs` | 1 | 文本断言「统一外壳应提供刷新动作」（`sql-workspace-tab.tsx`） | test · 源码文本断言（Wave 2 重写/删除） |
| `db-table.test.mjs` | 1 | 读 `workbench-shell.tsx` 等源码文本正则不匹配 | test · 源码文本断言（Wave 2 处置） |
| `maintenance-ui.test.mjs` | 2 | 读 `object-workspace.tsx` / `style.css` 正则不匹配 | test · 源码文本断言（Wave 2 删除） |
| `overlay-menu.test.mjs` | 1 | 读 `style.css` 正则不匹配 | test · 源码文本断言（Wave 2 删除） |
| `query-detail-layout.test.mjs` | 1 | 读 `cell-detail-viewer.tsx` / `style.css` 正则不匹配 | test · 源码文本断言（Wave 2 删除） |
| `structure-gates.test.mjs` | 1 | `src/client/kafka/command-builder.tsx` 与 `quick-create.tsx` 常量字面量 `needsGroup` 重复 | product/src · 存量守卫红（需改 `src/`，本次约束不改 src，登记待办） |

说明：与评审基线（17 失败）相比，`catalog-refresh-scope` / `maintenance-ui` 1 条 / `client-review` 2 条已消失（产品实现或既有修复变化），新增 `structure-gates` 重复常量 1 条。

## 1. Wave 0 — 规范与基建（已完成）

### 1.1 新增/修改文件

- `docs/testing-strategy.md`：强制测试规范（12 节）。
- `docs/README.md`、`AGENTS.md`、`.cursor/rules/dsh-core.mdc`（第 17 条）、`docs/development-guidelines.md` §27：规范入口与指针。
- `test/support/`：从 `test/helpers*` 迁移的唯一实现：
  - `temp-dir.mjs`、`connection.mjs`（原 `helpers.mjs`）
  - `ai-harness.mjs`（原 `ai-tool-harness.mjs`）
  - `worker-harness.mjs`（新：真实 worker 子线程启动 + 10 s deadline + 消息等待）
  - `tsx-harness.mjs`（新：唯一 esbuild + 受控 hook runtime + 模块映射）
  - `with-env.mjs`（新：`withEnv(t, patch)` 并在 `t.after` 恢复）
  - `dependency-boundaries.mjs`、`memory-password-protector.ts`、`ob-jdbc-fixture.mjs`、`oracle-type-matrix.mjs`、`runtime-providers.mjs`、`shared-query.mjs`、`template-dispatch.mjs`、`wait-for.mjs`
  - `organization-rules.mjs`（新：R1–R7 纯函数规则）
- `test/helpers.mjs` 与 `test/helpers/*`：迁移期薄垫片（仅 re-export `test/support/*`，Wave 1 更新引用后删除）。
- `test/guards/test-organization.test.mjs`：R1–R7 守卫（含合成样本红/绿自检）。
- `test/guards/organization-baseline.json`：Wave 0 冻结存量 546 条键（R1 355 / R2 20 / R3 109 / R4 35 / R5 8 / R6 19）；Wave 1 搬迁后重新冻结为 **187 条**（R2 20 / R3 109 / R4 32 / R5 7 / R6 19；R1 355 清零）。迁移期只减不增。
- `package.json`：新增 `test:unit` / `test:contract` / `test:guards` / `test:integration` / `test:fast`。
- `.github/workflows/ci.yml`：新增 `fast` job（`npm run test:fast`，保留 `check` 全量）。
- `scripts/*.mjs`（13 个）：`test/helpers/<x>` → `test/support/<x>` 机械路径修正（`execution-boundary-ui-acceptance.mjs` 的 `helpers.mjs` 拆为 `temp-dir.mjs` + `connection.mjs` 两行 import）。超出原“只动 test/docs/package/ci”边界，仅为让 L5 验收脚本在 helpers 垫片删除后仍可加载，无语义改动。

### 1.2 守卫验证

- 合成样本 7 组（红/绿）通过；当前树（存量豁免后）通过：`node --experimental-strip-types --test test/guards/test-organization.test.mjs` → 8/8 pass。
- Wave 0 存量违规分布：R1=355（353 扁平文件 + `test/helpers.mjs` + `test/helpers/`）、R2=20、R3=109、R4=35、R5=8、R6=19。

## 2. Wave 1 — 机械搬迁（已完成）

### 2.1 搬迁与映射

- 353 个 `test/*.test.mjs` 全部 `git mv` 到 `test/{unit,contract,guards,integration}/<域>/` 五层目录；`test/helpers.mjs`、`test/helpers/` 垫片已 `git rm`（引用全部改指 `test/support/`）。
- 完整 old→new 映射见 **[test-suite-migration-mapping-2026-12-17.md](test-suite-migration-mapping-2026-12-17.md)**（353 行，含域/层/批次源标记）。
- 映射摘要：D1 host-platform 82、D2 ai 75、D3 sql-dialects 86、D4 nosql 33、D5 client-ui 47、D6 shared-guards 30。
- 20 个批次源文件随域归位（Wave 2 只读，Wave 3 由 Organizer 统一拆除），未留在 `test/` 根：保持 `test/**/*.test.mjs` 单一 glob、搬迁前后用例数不变；批次内容在 Wave 2 按评审 §5 拆分去向表迁出。

### 2.2 codemod 与修复记录

- 相对路径 codemod 一次改写后出现两处重复前缀（同一文件被两条规则先后命中）：
  1. `new URL('..')` 路径叠加（11 个文件）→ 按文件层级归一化（`fix-newurl.mjs`）。
  2. 多行 `import { … } from` 的起始行被单行 import 规则跨行匹配、随后闭行 `} from` 规则又叠加一次（24 个文件，多出 `d` 级 `../`）→ 按文件层级统一归一化（`fix-prefix.mjs`，138 处）。
- 另修 3 处 codemod 漏网：`workbench-theme.test.mjs` 的模板动态 import、`data-source-registry.test.mjs` 的 `resolve(dirname(fileURLToPath(...)), '../src')`、`engineering-review-fixes.test.mjs` 的 `ROOT = resolve(import.meta.dirname, '..')`。
- 仅改相对路径，不改任何用例、断言与标题。

### 2.3 退出判据核对（本机 Node 22.23.2，2026-12-18）

| 层 | 命令 | 用例 | 通过 | 失败 | 失败集合 |
| --- | --- | --- | --- | --- | --- |
| unit | `npm run test:unit` | 1649 | 1644 | 5 | `db-table`、`maintenance-ui`×2、`overlay-menu`、`query-detail-layout`（基线文本断言红） |
| contract | `npm run test:contract` | 148 | 148 | 0 | — |
| guards | `npm run test:guards` | 66 | 65 | 1 | `structure-gates` 重复常量（基线 product/src 红） |
| integration | `npm run test:integration` | 1428 | 1419 | 9 | `connection-worker-contract` ×8（environment NOT_RUN(Node 24)）、`client-review-b56-b60` ×1（基线文本断言红） |
| 合计 | 分层之和 | **3291** | 3276 | **15** | 与基线 15 条逐条一致；总数 = 基线 3283 + 新增 `test-organization` 8 条 |

说明：`npm run test:fast` 因 unit 存在基线红，在 `&&` 处停止（unit 本身 1649/1644/5）；contract/guards 单独运行如上。

## 3. Wave 2 — 域并行改造（已完成）

6 个域按 `test/**` 所属目录并行改造（D1 host-platform / D2 ai / D3 sql-dialects / D4 nosql / D5 client-ui / D6 shared-guards，最多 4 并发），产出与逐条映射见各域报告（执行期临时材料，不随仓库交付）。仓库内落地摘要：

- **测试组织规范清零**：R2 文件名（批次词改名，如 D3 `dml-batch→dml-insert-rows`、`maintenance-batch→maintenance-preview-rows`、`sql-batch→sql-statement-run`）、R3 标题（去 B-xx/Fx/P0/日期编号，D2 65 条、D3 6 条、D6 7 条等）、R4 源码/样式文本断言（删除非契约断言并以行为断言/守卫承接；D1/D3/D4/D5/D6 均有改写记录）、R5 esbuild 直导（收口到 `test/support/tsx-harness.mjs`，新增 `bundleWithMetafile`）、R6 `process.env` 直写（统一 `withEnv(t, …)`）。
- **批次源拆分**：20 个批次源文件（353 搬迁时的历史批次壳）全部按行为域拆到五层永久命名文件后删除；每个文件的行为断言、old→new 落点与删除理由在 Wave 2/3 报告中逐条登记。
- **矩阵/去重**：D2 `ai-v2-plan-guard` 审批等待 5 条同构用例收敛为 `APPROVAL_CASES` 表驱动（逐行独立 pass/fail）；删除重复文本断言文件；D3/D4 重复 helper 合并。
- **删除的纯文本/失效测试**：D2 `ai-result-card-tokens`（token 不变量改由 L4 守卫重建，见 §4）、D5 `current-resolver` / `maintenance-ui` / `object-unify` / `query-path-cleanup`（旧会话/布局文本断言在现行 src 已无对应，行为覆盖归 L5 脚本与新增 hook 行为用例）。

## 4. Wave 3 — 整合与独立复核（已完成）

### 4.1 独立复核

两名只读复核者按域交叉审计（host/sql/nosql 与 ai/client/shared-guards），逐条比对批次源断言与永久文件，输出「真缺口 / 风险删除 / 冗余 / 通过清单」。复核发现并已闭环：

- 真缺口全部迁入永久文件：host 9 项（identity 正文不落盘、sql-document、restart recovery、密码保护挂起生命周期、OceanBase 目录透传、MySQL 写锁预算、Oracle `analyzeTable`、executeWrite 分类、manual 槽并发）、client 4 项（B-56 忙闲机、B-59 refreshToken 装配、持久化 restore/writer、执行 hook usage 计数）、shared/scripts（`clipSql` 字节截断、acceptance 入口装配守卫、standalone/lifecycle 子进程用例、CSS token 守卫、ai-redaction 单元格凭据 floor）。
- 显式保留未覆盖/待补（已写入 `docs/test-coverage-map.md` 与最终报告）：`root-repair` 分阶段取消清理/零写（原为 R4 源码切片且 `executeDml` 无方言注入接缝，不改 src 无法行为化）；`[steps, archived]` 稳定身份属组件 useMemo 接线（归 L5）；`object-unify`/`query-path-cleanup` 结构/路径视觉断言归 L5 脚本；P10③/⑤ 池销毁失败与 Oracle 目录预算子断言留在覆盖台账待人工确认。

### 4.2 守卫与基线

- `test/guards/` 折叠为 8 个入口 `.test.mjs`（内部拆 `*.guard.mjs` 模块由入口 import）：`client-dependency-boundary`（含 CSS token 守卫）、`package-runtime-closure`（含 source-provider-boundary）、`package-scripts`（含 acceptance-entry-invariants）、`doc-truth-gate`、`execution-target`、`host-ui-boundaries`（dialog+shortcut）、`structure-gates`（含 host-shared-facades、worker-security-invariants）、`test-organization`。
- `organization-rules.mjs` 的 `extractTestTitles` 跳过字符串字面量内的 `test(...)`（守卫自检合成样本不再误报 R3）。
- `test/guards/organization-baseline.json` 最终清空为 `[]`（严格模式，0 存量违规；R7 棘轮已从头运行）。

## 5. Wave 4 — 台账与收尾（已完成）

- 覆盖台账 `docs/test-coverage-map.md`：`src/` 664 个模块逐行登记 owner 测试/层/状态（covered / indirect / script / uncovered），由静态导入 + `src/` 依赖闭包生成；3 个 uncovered 模块在文末「显式未覆盖」列原因。
- 规范文档 `docs/testing-strategy.md` §8 已同步守卫 8 入口清单与 `tsx-harness` metafile 能力；`docs/README.md` 已登记覆盖台账。
- 全量收尾测试结果见 §6。

## 6. 收尾验证与已知项（2026-12-18，Node 22.23.2）

### 6.1 全量结果

`node --experimental-strip-types --test --test-concurrency=1 "test/unit/**/*.test.mjs" "test/contract/**/*.test.mjs" "test/guards/*.test.mjs" "test/integration/**/*.test.mjs"`：

| 项 | 数 |
| --- | --- |
| 用例总数 | 3225 |
| 通过 | 3216 |
| 失败 | 9 |
| 耗时 | 487.7 s |

分层单独计数：unit 1607/1607 全绿；contract 129/129 全绿；guards 85 例 84 过 / 1 败；integration 1404 例 1395 过 / 9 败。

失败分类（均为已知、非本次迁移引入）：
- 8 条 `connection-worker-contract.test.mjs` Redis worker fixture：`environment` / `NOT_RUN(Node 24)`，本机 Node 22 不复现，CI Node 24 复核；未改断言。
- 1 条 `structure-gates.test.mjs:224` 重复常量 `needsGroup`（`src/client/kafka/command-builder.tsx` 与 `quick-create.tsx`）：`product/src` 存量红，本轮约束不改 `src/`，登记待办。

用例数由基线 3283 变为 3225：因退役仅做源码/样式文本断言的测试文件与重复文本断言（D2 `ai-result-card-tokens`；D5 `current-resolver`/`maintenance-ui`/`object-unify`/`query-path-cleanup` 及若干非契约文案断言）、去重合并与批次壳拆除；行为断言缺口已由 Wave 3 复核逐条补回永久文件（见 §4），无静默覆盖丢失。

### 6.2 已知未决（不阻塞本次迁移）

- `npm run docs:check` 预存失败：README「本次更新」版本号（1.0.57）与 `package.json`（1.0.76）不一致，属既有文档漂移，未在本任务范围修改。
- `structure-gates` 重复常量需改 `src/client/kafka/command-builder.tsx` / `quick-create.tsx`，超出本次「不改 src」约束。
- 显式保留未覆盖项见 `docs/test-coverage-map.md` 文末与 §4.1：`root-repair` 分阶段取消清理/零写（需 src 接缝或受控 worker）、`[steps, archived]` 稳定身份（组件 useMemo 接线，L5）、`object-unify`/`query-path-cleanup` 视觉/路径断言（L5）、P10③/⑤ 子断言待确认；3 个静态未命中 src 模块（`query-workspace.tsx`、`kafka-worker.mjs`、`redis-worker.mjs`）。