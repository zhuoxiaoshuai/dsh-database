# PostgreSQL 接入开工基线（2026-12-11）

> 性质：只读测量，未修改产品代码与测试。
> 环境：Windows / Node v24.20.0 / npm 11.19.0 / 工作目录 `g:\ai\DSH\dsh-database`。
> 工作区：HEAD `e0c76bc`（2026-12-10 23:53:14 +0800），含前序会话未提交改动。
> 对应任务：`.trae/specs/onboard-postgresql/tasks.md` Task 1。

## 一、工作区状态

`git status --short`：79 个已修改文件、17 个未跟踪项。未跟踪项集中在 SQLite 接入（`src/host/data-sources/sqlite/`、`src/shared/data-sources/sqlite.ts`、`test/sqlite-*.test.mjs`）、标识符大小写（`src/shared/identifier-case.mjs`）、文件路径白名单（`src/host/file-target.mjs`）与 `docs/staging/`。

结论：本轮不基于"干净工作区"假设。后续所有对比都以本文件记录的测量值为参照点，而不是与 HEAD 比较。

## 二、并行会话占用情况

测量窗口内（10:46–10:54）工作区仍在被其他会话写入：

| 时间 | 文件 | 判断 |
| --- | --- | --- |
| 10:38:39 | `src/client/object-workspace.tsx` | UI 重构会话 |
| 10:38:27 | `src/client/sql-workspace-tab.tsx` | UI 重构会话 |
| 10:45:46 | `test/maintenance-ui.test.mjs` | UI 会话同步测试 |
| 10:46:01 → 10:46:14 | `src/client/style-css.ts` → `src/client/style.css` | 样式会话：生成物比手写源早 13 秒，构成"陈旧生成物"窗口 |
| 10:51:01 → 10:51:05 | `src/client/style.css` → `src/client/style-css.ts` | 同一会话重新生成，窗口关闭 |
| 10:52:48 | `package.json` | 发版会话：版本在测量期间从 1.0.4 变为 1.0.6 |

本波（PostgreSQL）要改的文件最近写入时间：

| 文件 | 最后写入 |
| --- | --- |
| `src/host/ddl-plan.mjs` | 12-11 10:16:26 |
| `src/host/data-sources/provider-registry.mjs` | 12-11 10:16:24 |
| `src/host/ai-tools.ts` | 12-11 10:17:50 |
| `src/host/sql-catalog-operation.ts` | 12-11 10:19:37 |
| `src/shared/workbench.ts` | 12-11 10:20:55 |
| `src/shared/data-sources/types.ts` | 12-11 10:15:55 |
| `src/host/data-sources/sql-execution.ts` | 12-11 01:54:13 |
| `src/client/editor.tsx` | 12-11 01:54:34 |
| `src/client/data-sources/sql-history.tsx` | 12-11 01:54:37 |
| `src/shared/connection-text.ts` | 11-30 11:59:37 |

冲突结论：本波目标文件在本轮开工前 10 分钟内无人写入，可控；`src/client/style.css` 与 `src/client/style-css.ts` 由其他会话独占，本波不修改这两个文件，也不执行会产生它们的写操作以外的改动（`npm run build` 会重新生成 `style-css.ts`，属既有构建行为）。

## 三、逐命令结果

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `npm run typecheck` | PASS（exit 0） | `tsc -p tsconfig.host.json && tsc -p tsconfig.client.json`，日志 `artifacts/postgres-baseline-typecheck.log` |
| `npm test` | **FAIL 1（exit 1）→ 重跑全绿** | 首跑 `tests 2431 / pass 2430 / fail 1 / duration_ms 343184`，日志 `artifacts/postgres-baseline-test.log`；重跑 `pass 2431 / fail 0`，见 §五 |
| `npm run build` | PASS（exit 0） | `dsh-db-suite@1.0.6`，`[gen-database-css] embedded 263251 bytes … （重建 0 个文件）`，`Built host ESM, DSH client factory, isolated preview and standalone server.`，日志 `artifacts/postgres-baseline-build.log` |
| `npm run docs:check` | **FAIL（exit 1）** | 见 §四-1；本命令不在 Task 1 要求内，额外测一次用于区分既有失败 |

## 四、既有失败与归属

### 1. 文档版本真值（稳定复现，非本轮）

```
文档真值检查失败：
- README.zh.md 的「本次更新」写的是 1.0.1，package.json 是 1.0.6
- README.md 的「本次更新」写的是 1.0.1，package.json 是 1.0.6
```

- 成因：发版会话把 `package.json` 从 1.0.4 提升到 1.0.6，README 的「本次更新」仍停在 1.0.1。前期准备记录（`2026-12-11-datasource-onboarding-prep-done.md` D4）已记为同一问题，当时版本差是 1.0.1 vs 1.0.2。
- 归属：发版收尾，不属本波范围。
- 处置：本波不修改 README 的发布说明；Task 13 验收时按"既有失败"单列，不折算为本波通过。

### 2. 全量测试唯一失败（瞬时，已确认恢复）

```
test at test\engineering-review-fixes.test.mjs:83:1
✖ CSS check is read-only and works without native TypeScript stripping
  AssertionError: stale-style-css-ts: src/client/style-css.ts
  1 !== 0
```

- 成因：该用例断言 `src/client/style-css.ts` 与 `src/client/style.css` 一致。测量开始时样式会话刚写入 `style.css`（10:46:14），而 `style-css.ts` 还是 10:46:01 的旧版本，13 秒的写入窗口被判为陈旧。
- 归属：并行会话的在途改动，不属本波；本波未触碰这两个文件。
- 复核：该会话于 10:51:05 重新生成后，单独复跑 `node --experimental-strip-types --test test/engineering-review-fixes.test.mjs` 得 `tests 7 / pass 7 / fail 0`，exit 0。
- 处置：不改该测试、不改产品代码。全量重跑结果见 §五。

## 五、全量重跑

在样式会话重新生成 `style-css.ts`（10:51:05）之后重跑 `npm test`：

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `npm test`（重跑） | PASS（exit 0） | `tests 2431 / pass 2431 / fail 0 / duration_ms 404240`，日志 `artifacts/postgres-baseline-test-rerun.log` |

结论：首跑的 1 项失败可在并行会话收口后完全消失，判定为写入窗口造成的瞬时失败，不是产品缺陷。**本波基线取重跑结果：`npm test` 2431/2431 全绿。**

首跑与重跑的差异只有这一项；两次运行的用例总数一致（2431），说明测量期间没有新增或删除测试文件。

## 六、本波后续验收口径

1. 每个任务的回归 = 相关测试子集 + `npm test` 全量 + `npm run build`；任何新失败必须能证明是本轮引入的。
2. `docs:check` 按两段判定：`check-doc-truth` 保留 §四-1 的既有失败，`gen-capability-matrix --check` 必须通过。
3. 真实库验收没有实例时记 `NOT_RUN` 并非零退出，不折算为通过。
4. 不修改 `src/client/style.css`、`src/client/style-css.ts`；不执行 `npm run install:desktop`；不提交 git。
5. 不因并行会话的在途改动回滚任何文件，也不把其失败计入本波。

## 七、未执行项

- `npm run install:desktop`、`verify:install`：与方言接入无关。
- `npm run test:*` 系列 UI / 实连验收：需要宿主或真实实例，保持既有 `NOT_RUN` 记录。
- `npm run test:package-closure`：留到 Task 13 与新驱动一并验证。
- `pg` 及任何新依赖尚未安装（`package.json` 无 `pg`，`node_modules/pg` 不存在），`test:postgres` 脚本与 `scripts/postgres-acceptance.mjs` 均不存在，符合开工前状态。