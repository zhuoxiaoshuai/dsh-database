# 归档文档登记

这里的文件**保留在原路径**，避免已有链接和历史评审断链；但在文档生命周期里属于 archive：只证明当时版本的事实，不是当前实现依据。

| 家族 | 文件 | 取代者 / 归档原因 |
| --- | --- | --- |
| 页签模型 | `docs/tab-*.md`（12 篇，约 514KB） | 已由 [unified-tab-model-design-2026-12-03.md](unified-tab-model-design-2026-12-03.md) 收敛；旧文保留用于追溯迁移过程 |
| 代码评审 | `code-review-2026-09-23.md`、`code-review-2026-10-09.md`、`code-review-2026-11-26.md`、`code-review-2026-11-28.md`、`review-fix-2026-11-26.md`；明细见 `review-parts/` | 当前评审边界以 [code-review-charter.md](code-review-charter.md) 为准；历史结论需按当前 HEAD 复核 |
| 页签与提交评审 | `review-fix-tabs-adversarial-2026-12-02.md`、`review-commits-9-batches-2026-12-02.md`、`fix-duplicate-new-task-strip-2026-12-02.md` | 页签模型已由 [unified-tab-model-design-2026-12-03.md](unified-tab-model-design-2026-12-03.md) 收敛；对应修复已落地并有测试锁，记录只作过程取证 |
| 已落地修复记录 | `manual-sql-2026-11-27.md` | 空库错误口径已由当前错误映射与回归测试覆盖，记录不再作为待办 |
| 冗余审计 | `plans/redundancy-audit-2026-11-02.md`、`plans/design-assessment-file-inventory-2026-11-04.md` | 已由 [architecture-audit-2026-12-06.md](architecture-audit-2026-12-06.md) 与当前结构门禁取代 |
| 已完成整改 | `plans/connection-*-2026-10-*.md`、`plans/workspace-isolation-repair-2026-11-01.md`、`plans/redis-key-visibility-fix-2026-11-01.md`、`plans/workbench-common-visual-refactor-2026-10-29.md` | 对应代码已落地并有测试锁；计划不再作为待办清单 |

## 使用规则

1. 新增/修改代码时，先读 `docs/README.md` 第 0 节的 active 清单；archive 只在需要解释“为什么当年这样做”时读。
2. 任何 archive 文档里的路径、方法名、行号都视为当时快照，引用前必须用当前源码复核。
3. 新文档默认写进 active 或 `plans/`；只有被明确取代后才登记到本表，不移动文件。
