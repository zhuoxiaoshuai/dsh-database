# 结果编辑批量保存性能优化（精简版）

## 问题

批量保存已经做到一次预览、一个事务、一次提交，但真正下发的 DML 仍按行逐条执行：

- MySQL / OceanBase MySQL：`batch` 中每条 UPDATE / DELETE / INSERT 都走一次 `db.execute` 预处理往返，100 项就是约 100 次网络往返。
- 连续新增记录在批量保存中被编译成 N 条单行 INSERT，服务端也要重复解析 N 次。

Navicat 17.0.4 实测是“每改一个单元格执行一次 UPDATE，再按主键回查一行”，没有合并批量写，也没有旧值并发校验。因此本插件保留现有事务、旧值 WHERE 与回执语义，只减少提交 SQL 的往返与语句数，不照搬 Navicat 的逐行回查方式。

## 方案（只做两件事）

1. **MySQL / OceanBase MySQL 批量 DML 单次往返**
   - 维护会话启用 `multipleStatements`（只用于结构维护连接，手动 SQL 连接不变）。
   - `Maintenance` 在批量执行阶段调用方言可选的 `executeDmlBatch`，把本批 `statements` 用 `;\n` 拼成与预览一致的多条语句，一次 `query(sql, flatParams)` 提交。
   - 连接启用 `NO_BACKSLASH_ESCAPES` 时，客户端转义存在风险，自动回退为原有逐条预处理 `execute`，不改变安全性。
   - 仍按语句校验 `affectedRows`、总影响行数，失败整批回滚，提交阶段断连仍返回未知结果。

2. **连续同字段集合的 INSERT 合并为多行 INSERT**
   - 仅在 MySQL / OceanBase MySQL 启用；Oracle / PostgreSQL / SQL Server 存在语句级触发器，SQLite 本地同步收益很小，均保持原语句形状。
   - 只合并相邻、`insert`、字段集合完全一致的操作；直接复用现有 `createSingleDmlPlan({ kind: 'insert', rows })` 的多行 INSERT、参数上限与方言实现，不新建执行单元抽象。
   - 单批仍受 100 项、256 KiB 参数预算与方言参数个数上限约束。

3. **回执按逻辑操作计数**
   - 计划记录 `operationCount`（原始操作数），成功消息不再用合并后的语句数冒充变更项数。

## 不做的事

- 不改前端、审批流程、事务边界、乐观并发 WHERE、未知结果处理与错误文案。
- 不新增全局设置项，不重写集合化 UPDATE / DELETE，不做 Oracle `executeMany`、SQL Server `request.batch`。
- 不把多个批次合并进同一事务，不变更现有 100 项 / 200 KiB 客户端拆批规则。

## 验证

- 单测：连续同形 INSERT 合并且其它方言不合并；批量计划保留操作数与总预期行数。
- 驱动测试：批量多条语句一次发送、逐条影响行数返回、`NO_BACKSLASH_ESCAPES` 回退仍逐条预处理。
- 真实 MySQL：临时表验证批量 UPDATE / DELETE / INSERT 一次提交、结果正确、失败整批回滚。
- 运行类型检查、Unit / Integration 相关测试与全量测试；临时库表与连接用完清理。