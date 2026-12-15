# 数据源接入前基线（2026-12-11）

> 性质：只读测量，未修改产品代码。环境：Windows / Node v24.20.0 / npm 11.19.0。
> 工作区状态：含前序会话未提交改动（`package.json` 版本 1.0.1 → 1.0.2、SQLite 接入、样式与 UI 重构等）。

## 一、全量入口 `npm run check`

命令链：`check:type-only-deps && typecheck && docs:check && test && style:build:check && build`

| 阶段 | 结果 | 证据 |
| --- | --- | --- |
| `check:type-only-deps` | PASS | 3 个 type-only 依赖已声明、可解析、类型入口可编译（0.6s） |
| `typecheck` | PASS | `tsc -p tsconfig.host.json && tsc -p tsconfig.client.json` |
| `docs:check` | **FAIL** | `README.zh.md` 与 `README.md` 的「本次更新」写 1.0.1，`package.json` 是 1.0.2 |
| `test` | 未执行（被 `&&` 短路） | 单独执行见下表 |
| `style:build:check` | 未执行（被 `&&` 短路） | 单独执行见下表 |
| `build` | 未执行（被 `&&` 短路） | 单独执行见下表 |

## 二、逐阶段单独执行

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `npm test` | PASS | `tests 2420 / pass 2420 / fail 0 / cancelled 0 / skipped 0`，`duration_ms 312730.33`；日志 `artifacts/baseline-test-2026-12-11.log` |
| `npm run style:build:check` | PASS | `[gen-database-css] check ok：theme.css / style-css.ts 与手写源一致` |
| `node --experimental-strip-types scripts/gen-capability-matrix.mjs --check` | PASS | `docs/能力矩阵.md 与代码一致。` |
| `npm run build` | PASS | `[gen-database-css] embedded 262119 bytes…` / `Built host ESM, DSH client factory, isolated preview and standalone server.` |
| 注册契约子集 | PASS | `node --test test/sql-provider-contract test/data-source-registry test/dialect-registry test/source-registry-consistency test/ddl-plan test/connection-rules`：`tests 27 / pass 27 / fail 0` |

注册契约子集包含：provider 与 hostModules runtime 元数据一致、两套注册层 id 集合一致、runtime 形状单源、SQL hook 能力声明校验（7 项负向/正向）、`sql-rules` 覆盖与 quote 一致、DDL 计划回归、认证必填六族。

## 三、既有失败与归属

**唯一既有失败**：`README.md` / `README.zh.md` 的「本次更新」版本号（1.0.1）落后于 `package.json`（1.0.2）。

- 成因：`package.json` 的版本提升来自前序会话的未提交改动（`git diff` 显示 `- "version": "1.0.1"` / `+ "version": "1.0.2"`，同批还加了 `lib/file-target.mjs` 与 `test:sqlite` 脚本），README 的发布说明未同步。
- 归属：不属于本 spec 的改动范围。本 spec 不修改 README 的发布说明，也不把该失败计入“本轮通过”。
- 影响：`npm run check` 无法一键全绿，但除该文档真值项外其余阶段全部通过。
- 处置建议：由负责 1.0.2 发版的会话补齐 README「本次更新」内容后，`docs:check` 即可恢复。

## 四、本轮后续验收口径

1. 每个任务的回归以“相关测试子集 + `npm test` 全量 + `build`”为准。
2. `docs:check` 按两段分别判定：`check-doc-truth`（保留既有失败）与 `gen-capability-matrix --check`（必须通过）。
3. 任何新出现的失败都必须是本轮引入的，且修复前进度不得推进。
4. 真实库验收无实例时记 `NOT_RUN` 并以非零退出，不折算为通过。

## 五、未执行项

- `npm run install:desktop`、`verify:install`：本阶段与宿主安装无关，不执行。
- `npm run test:*` 系列 UI/实连验收：需要宿主或真实实例，本阶段不执行，保持既有 `NOT_RUN` 记录。
