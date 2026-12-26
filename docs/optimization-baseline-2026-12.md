# 优化基线（2026-12-06）

> **已退役门禁说明（2026-12-24）**：文中 `params:check`、`anchors:check*` 已在 `.trae` 取消跟踪（`b74c3a1`）后于 2026-12-24 退役，相关 CI 步骤、npm 脚本与门禁脚本/基线已移除；本文数字仅作当时基线记录。
>
> 用途：把本轮优化开始前的工作树固化成可复现基线，后续所有门禁与验证结论都绑定本文件的 commit。
> 依据：[代码评审章程](code-review-charter.md)。评审与优化分离，本文只记录事实与命令结果。

## 1. 基线标识

- 分支：`cleanup/d0-redundancy`
- 基线 commit：`97d1ae6`（`97d1ae6abf976d7c2c5e49b8288a1fbaf513667a`）
- 起算点：`789cfc1`（上一提交，版本 `0.1.0-alpha.12.399`）
- 版本：`0.1.0-alpha.12.432`
- 工作树：干净（本地材料与生成型验收产物已由 `.gitignore` 排除）

## 2. 工作树处置

优化前工作树：214 个已跟踪文件改动（+5860/−2131）、65 项未跟踪。处置顺序：

| # | commit | 内容 | 文件数 |
|---|---|---|---|
| 1 | `db97555` | 仓库卫生：`.gitignore` 本地材料与验收输出；纳入锚点门禁输入 | 6 |
| 2 | `13cbe51` | 宿主与共享层：AI 呈现、写入审批、共享限额、执行契约 | 52 |
| 3 | `fbf95c4` | 客户端：工作台壳层、数据源页面、样式分片、AI 结果卡片 | 111 |
| 4 | `4ca6df5` | 测试与验证基座（见下方说明） | 75 |
| 5 | `18b68f2` | 文档与站点：能力矩阵、验证矩阵、边界方案、页签设计、主稿色板同步 | 32 |
| 6 | `97d1ae6` | 构建：版本 `.432`，`check` 链纳入 `docs:check` | 2 |

合计 278 个文件（+19576/−2131）。

**批次偏差记录**：第 4 提交本应只含 `test/`，但脚本批次已在前一步暂存，导致 `test/`（34）与 `scripts/`（41）同批提交。已在最终工作树验证全绿，未回写历史；后续批次按“先写后暂存再提交”执行。

**快照**（优化前状态，用于复核归因）：

- `artifacts/pre-opt-20261206.diff`（`git diff --binary` 全量）
- `artifacts/pre-opt-status-20261206.txt`（`git status --porcelain` 全量）

## 3. 忽略清单（本地材料与生成型产物）

`.codebuddy/`、`.superdesign/`、`.screenshots/`、`design/`、`2026-11-*/`、`site/shots/`、`.probe-obj.json`、`tsconfig.tsbuildinfo`、`scripts/.probe-*`。

`verify-report/` 只提交门禁输入与处置依据：`anchors-baseline.json`、`anchors-archive.json`、`anchors-remediation-lists.md`、`anchors-expired-classification.md`、`mutation-attempts-schema.md`；其余 `*.json`、`mutation-attempts/`、`*.txt` 视为生成物。

## 4. 基线门禁实测

| 命令 | 结果 | 证据等级 |
|---|---|---|
| `npm run typecheck` | PASS | 已复现 |
| 全量单测（225 文件） | 2104 pass / 0 fail / 0 skip，约 6.3 min | 已复现 |
| `npm run style:gate`（干净树） | PASS（freshness / owner F1–F5 / build check） | 已复现 |
| `npm run docs:check` | PASS（8 条等同断言、2 个 README、能力矩阵一致） | 已复现 |
| `npm run target:check:strict` | 致命 0 / 待确认 2 / 口径差异 5 | 已复现 |
| `npm run params:check` | FAIL（2/3 设计稿与冻结台账不一致） | 已复现，见 §5 |
| `npm run anchors:check` | FAIL（live 阻断 616 = MISMATCH 272 / DRIFT 178 / NO-FRAGMENT 159 / FILE-MISSING 7） | 已复现 |

**`style:owner` 归因（已复现）**：`scripts/lib/changed-files.mjs` 在无 `DIFF_BASE`/`CHANGED_FILES` 时用 `git status` 全量收集改动，脏工作树会把 214 个非样式文件判为 foreign-file。提交后复测 PASS，属于假性失败而非样式归属违规。

## 5. `params:check` 归因（已复现）

| 稿 | 冻结哈希 | 当前哈希 | 差异 | 判定 |
|---|---|---|---|---|
| `main-v2` | `D32A…B556` | `2823…4FAA` | 1859 → 1878 行，+6900 字节 | 真实设计更新：稿内 W 卡记录“2026-12-01 用户要求改配色，程序 `theme-tokens.ts` 已在 `93e5037` 落地中性蓝灰，本次设计稿向程序对齐” |
| `narrow-v2` | `33D5…01FD` | `F1FE…89F1` | 59327 → 60082 字节，+755 | 纯 CRLF：755 个 `\r\n`，LF 归一后哈希与冻结值完全一致 |
| `spec-v2` | `FA8B…8A2F` | `FA8B…8A2F` | 无 | 一致 |

程序侧已核对：`src/client/workspace/parts/theme/theme-tokens.ts` 含 `#2563EB` / `#6BAAFF`，与主稿新色板一致，不存在“设计稿改了程序没跟上”。

处置（P1-1）：

1. `narrow-v2` 按 LF 归一（内容不变，仅行尾），恢复与冻结值一致的字节。
2. `main-v2` 冻结台账按实测更新：sha256、bytes、lines、writeback `markerLine`（1818 → 1837）与 `block`（1814-1857 → 1833-1876）。
3. `frozen.json` 不提供自动回填开关的约定不变：本次是人工比对稿内变更记录与程序色板后回填，回填依据写入本文件。

## 6. 后续入口

- 门禁收敛：P1（params、anchors 棘轮、CI `gates` job）。
- 真实验证：P2（Docker 三源 + 发布包闭包）。
- 架构收尾：P3（Redis 端口化、只读判定下沉）。
- 前端与覆盖：P4/P5。
