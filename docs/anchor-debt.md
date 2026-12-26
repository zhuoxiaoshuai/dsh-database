# 文档锚点债务台账（2026-12-06）

> **已退役（2026-12-24）**：`.trae` 设计稿与验收文档已在 `b74c3a1` 取消跟踪，`params:check` 与 `anchors:check` 门禁已从 CI 与 `package.json` 移除，门禁脚本与基线已删除。本文仅作历史记录，不再作为当前门禁依据；本地 `verify-modules` / region 验收脚本仍需本机自备 `.trae`。
>
> 原依据 `scripts/anchors-check.mjs` 与下表数字均为 2026-12-06 快照。本文只记录事实、处置方法与当时数字；锚点未清零前，严格闸门保持红，不用基线冒充通过。

## 1. 当前状态

| 指标 | 2026-12-06 优化前 | 本轮处理后 | 变化 |
|---|---|---|---|
| live 阻断项 | 616 | **534** | −82 |
| OK | 745 | 816 | +71 |
| DRIFT | 178 | 98 | −80 |
| MISMATCH | 272 | 274 | +2 |
| NO-FRAGMENT | 159 | 160 | +1 |
| FILE-MISSING | 7 | 2 | −5 |
| ARCHIVED | 766 | 766 | 0 |

MISMATCH/NO-FRAGMENT 的小幅上升不是新增锚点：`stage-c/modules.json` 的 5 条锚点原先解析不到文件（FILE-MISSING），补上文档树解析后按真实内容重新判定，其中 3 条落为 MISMATCH/NO-FRAGMENT。总量因此净减 82。

## 2. 本轮做了什么

1. **文档树内引用可解析**：`resolveCode` 增加 `DOC_ROOT` 相对路径与 basename 唯一命中。`modules.json` 位于 `.trae/documents/ui-verification/stage-c/`，原本被 `SKIP_DIRS` 排除，5 条锚点恒判 FILE-MISSING。
2. **DRIFT 行号回填**：只改「同一文档行里唯一出现」的 `path:123` 与 `` `path` L123 `` 两种写法，共 31 + 51 = 82 条；每份文档先备份到 `artifacts/anchor-*-backup-*/`，工具内置 4 条自测（含反引号/冒号/区间写法，断言输出不得出现 NaN）。
3. **棘轮**：新增 `--ratchet` / `--update-ratchet`。键 = 状态 + 文档 + 去掉行号的目标 + 片段，四类阻断全部参与，只拦新增；与 MISMATCH 专用基线（`--baseline`，不允许容纳 DRIFT/NO-FRAGMENT/FILE-MISSING）是两套东西。
4. **文档入库**：78 份验收 `.md` 纳入版本控制（`git add -f`），否则锚点输入不在仓库里，CI 无法复现、修复也无法回滚。

## 3. 中止过的做法（保留证据）

第一版批量改写用了过宽的正则，把 `data-grid.tsx:283–284` 之类区间写法改成了 `283NaN`，共污染 14 份文档。已全部从备份恢复（恢复后严格闸门回到 616/272/178/159/7，与优化前一致），随后改为「自测 + 唯一命中 + 备份」的保守版本。**行号改写工具不进仓库**，只作为一次性处置留在 `artifacts/`。

## 4. 剩余 534 的构成与下一步

| 类别 | 数量 | 处置口径 |
|---|---|---|
| MISMATCH | 274 | 每个锚点要人工判断：片段已不存在（改挂真实行或 `作废` 留痕），或片段在别的行（指回真实位置） |
| DRIFT | 98 | 继续按本文 §2.2 的方法回填；本轮已证明可安全批量处理 |
| NO-FRAGMENT | 160 | 括号里是散文、或多个锚点共用一个括号（`SHARED-PARENTHESIS`）；需补可命中片段，不能猜 |
| FILE-MISSING | 2 | `fixture.js`（43 个同名）、`scripts/lib/index.mjs`（14 个同名），需在文档里写全相对路径 |

## 5. 门禁口径

| 命令 | 判定 | 现状 |
|---|---|---|
| `npm run anchors:check` | 严格：四类全为 0 才过 | 红（534） |
| `npm run anchors:check:ratchet` | 棘轮：不允许新增，存量必须减少 | 绿（新增 0） |
| `npm run anchors:check:migration` | MISMATCH 基线 + 硬阻断 DRIFT/NO-FRAGMENT/FILE-MISSING | 红（260 硬阻断），在锚点清零前不作为 CI 阻断项 |

CI 用棘轮，不用 `migration`；`anchors:check:ratchet:update` 只能在「确认新增项都是状态迁移」后手动执行，且必须在台账里写明原因。

## 6. 复现

```text
node scripts/anchors-check.mjs                      # 严格明细
node scripts/anchors-check.mjs --json               # 结构化明细（blocking/detail）
node scripts/anchors-check.mjs --ratchet            # 棘轮
node scripts/anchors-check.mjs --update-ratchet     # 重冻（手动）
```
