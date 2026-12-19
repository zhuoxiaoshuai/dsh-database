# 任务清单：目录自动刷新不变量

> 对应 spec：`docs/plans/catalog-refresh-invariant/spec.md`

## T1 缓存层不变量（src/client/schema/schema-cache.ts）
- [x] T1.1 `#load`：有值且非 `refresh`、非半截列表时直接返回，不再发请求（含 `status==='error'` 保留值）。
- [x] T1.2 `#publishPartial`：完整列表不被分页中间态替换（仅 `partial` 或空值可写）。
- [x] T1.3 `LoadState.refreshFailed`：stale 自动刷新失败后不再自动武装；显式刷新成功清除。
- [x] T1.4 代次单调序：`#generationRank`；`#prune` 对已知旧代次抛 `AbortError` 且零副作用；`adoptGeneration` 拒绝反向换代。
- 验证：`test/schema-cache.test.mjs` 原有用例保持绿；新增用例见 T4。

## T2 快照合并保护（src/client/workspace/shell/database-workspace.tsx）
- [x] T2.1 merge 模式空快照不立即清空连接，连续两次为空才采纳（`mergeSnapshotConnections`）。
- [x] T2.2 保持 revision 单调守卫不变。
- 验证：新增纯函数级用例（T4.5）。

## T3 目录归属保护（src/client/sql/catalog-owner.ts）
- [x] T3.1 不改：连接移除（含空列表）仍是合法失效入口，空快照由 T2 的两次确认拦截，避免与既有 `catalog-owners` 契约冲突。
- [x] T3.2 新增：`adoptGeneration` 拒绝反向换代（迟到旧快照不得把新代次搬回旧键）。

## T4 测试（test/catalog-refresh-invariant.test.mjs）
- [x] T4.1 失败不清空：首载成功后令目录桩全部失败，反复自动调用 `loadSchemas/loadTables`，断言快照不变、请求数 0。
- [x] T4.2 分页不缩短：250 表刷新，断言中途任何 emit 的 `tablesSnapshot().length` 不下降。
- [x] T4.3 旧代次无副作用：adopt 到 g2 后以旧快照反向换代，断言 g2 数据仍在、g2 未被拉黑。
- [x] T4.4 静置无自激：一次成功后推进虚拟时间 60s，断言 0 次新增请求；stale 刷新失败后不再武装。
- [x] T4.5 空快照保护：merge 空列表不丢连接，连续两次才清空。
- [x] T4.6 统计隔离：统计批次 3 次失败后仅 stats 标错，tables 保持 ready，目录请求 0。

## T5 证据与回归
- [x] T5.1 改前/改后对照：临时副本回滚护栏后 7 例中 4 例失败（自动调用抛错/重发、250→100 缩短、反向换代清空、stale 失败后继续请求）；改后 7 例全绿。
- [x] T5.2 稳定态判据：静置 60s 0 请求；失败后 5 轮自动调用 0 请求；换代后每层 1 次刷新后归零。
- [x] T5.3 `npm test` 退出码 0（1541 pass / 0 fail）。
- [x] T5.4 `npm run typecheck` 退出码 0。

## T6 统计延后（连接性能第 3 项）
- [x] T6.1 `deferTableStats`：首屏 24 表、其后 96/批，上一批落定再排下一批；返回取消函数，取消不留永久 loading。
- [x] T6.2 `schema-tree-node.tsx` / `object-home.tsx` 改用延后调度，表名/类型立即渲染。
- [x] T6.3 失败可重试：`table-tree-node.tsx` 渲染 `!` 错误图标，点击以 `force` 重试单表，绕过 8s 退避且不触目录。
- [x] T6.4 回归用例：`should defer stats to an idle window and keep the first screen at two statements`（首帧 2 条、列表到达统计 0、批次 [24,96,96,96,96,92]、最终 ready）；`should keep a retryable stats error marker and retry only that table`（3 次失败 → error、目录请求 0；force 重试 → ready）。
- [x] T6.5 改前/改后实测：首屏统计语句 5 → 0、首屏合计 7 → 2；首屏耗时 361.9ms → 371.5ms；统计全落定 1367.6ms → 1627.7ms（见 spec §8.2）。

## T7 统计补全视口优先
- [x] T7.1 `SchemaCache.prioritizeTableStats`：60ms 合并窗口，可见行聚成一条语句并以 `priority` 插入空闲批次之前。
- [x] T7.2 `table-tree-node.tsx`：共享 `IntersectionObserver`（整树一个观察者）观察表名 span，进入视口即上报，卸载注销。
- [x] T7.3 回归用例 `should prioritize viewport-visible tables ahead of the deferred queue`：首条统计只含 30 行视口表、空闲首批仍为列表前 24、500 表各只统计一次、目录请求 0。
- [x] T7.4 改前/改后实测：首批命中率 24/30 → 30/30；顶部可见行时延 840ms → 577ms；滚动可见行时延 296ms → 124ms；语句 6 → 7、批次 [24,96,96,96,96,92] → [30,30,90,80,82,96,92]（spec §8.4）。

## 验收标准
- T4 全部新增用例在改前失败、改后通过（对 T4.1/T4.2/T4.3 至少各一条可复现失败）。
- 全量测试 0 fail，typecheck 0。
- 未触碰表编辑区两文件、未打包、未 commit。
