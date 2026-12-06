# P2.1 真实环境失败项定性（2026-12-06）

## 结论速览

| 项 | 定性 | 证据 | 处置 |
| --- | --- | --- | --- |
| MySQL | 探针脚本旧签名（C，已修）→ 暴露 `EXPLAIN` DML 策略口径分歧（B，待定） | `artifacts/p2-mysql.log`（stage `sit: fail-closed syntax`） | 脚本已修；策略需产品口径确认 |
| Redis | 探针脚本旧签名（C，已修）→ 资源初始化断言未满足（B 或 C，待查） | `artifacts/p2-redis.log` | 需确认 TLS 资源就绪口径 |
| Kafka | 探针脚本旧签名 + `deleteGroups` 入参（C，已修）→ ACL 拒绝未被识别为显式授权错误（B） | `artifacts/p2-kafka.log` | 建议修产品错误映射 |

## MySQL

根因链：`root-repair-sql-probe.mjs` 的 `catalog/request/getExecutionDocument/updateExecutionDocument/runExecutionDocument/controlExecutionDocument/runSharedQuery` 全部按 owner-first 旧签名调用，当前接口已改为 `(id, generation, ...)`。第一次报错 `sit: open: 目录请求无效。` 实为 `catalog('probe', ...)` 把 generation 传成 input，触发 `request` 的 `目录请求无效` 断言——**不是产品缺陷**。

签名对齐后，验收推进到 `sit: fail-closed syntax`，失败于 `assert.rejects(EXPLAIN UPDATE ...)`。最小复现（`artifacts/probe-mysql-one.mjs`）确认：

- `EXPLAIN UPDATE app.row_limit SET value=88 WHERE id=1` 被接受，返回 EXPLAIN 计划列，数据未被修改（value 仍为 5，与 MySQL CLI 语义一致）。
- 但 `src/host/query-policy.mjs` 注释写明“EXPLAIN preserves its intent; only a fully authorized SELECT may run”，`EXPLAIN` + DML 走了 `unverifiedStatement` 却仍被派发。

这是**策略口径**问题：要么产品应在 `EXPLAIN` 内层非 SELECT 时拒绝并给明确提示，要么更新策略与验收断言。当前不改断言、不改产品，留作决策项。

决策（2026-12-06）：选择“拒绝”。`authorizeStatement` 已改为 `EXPLAIN 仅支持查询语句。`（`f9beed0`，query-policy 与 OB workflow 单测通过）。但实测（`artifacts/probe-mysql-one.mjs`，容器 6068）手工 `manual-query` 仍返回 `ACCEPTED` 且数据未变：**手工 SQL 路径不经过 `authorizeStatement`**，EXPLAIN 直接由服务器执行（MySQL 只出计划不写），批量 `UPDATE; EXPLAIN UPDATE` 则先执行第一条 UPDATE 再报错。

决策 2（2026-12-06）：手工 SQL 也做 fail-closed 预检。已实现（`d1b484e`）：`connection-service.request` 的 `manual-query/query` 分支在派发前整批走 `authorizeStatement`，并额外拦截 `FOR UPDATE/FOR SHARE` 行锁。策略层仍保持“行锁交给数据库”的既有单测契约，拦截只发生在手工派发口。

复跑后验收又前进一步：`sit: fail-closed syntax` 通过，卡在 `sit: batch receipts`——`error.effect` 期望 `none`、实际 `unknown`。即“批次里第一条 UPDATE 已提交、第二条因列不存在失败”被如实标记为未知副作用；验收要求派发前连列存在性也校验（effect none）。这是第三个待决策点：是否给手工批次引入列级预检，还是接受 `unknown` 并修改验收契约。

## Redis

脚本旧签名已对齐（`redisRequest/explorerList/explorerRead/getExecutionDocument/controlExecutionDocument/disconnect`）。重跑后卡在 `src/host/connection-service.ts:1087`：

```
连接尚未完成必要资源初始化。
```

即 `requiredResources` 未全部 ready。阶段已定位：`REDIS_STAGE relay open`（TCP 中继连接，`runtime.requiredResources=["transport"]`）。中继本身透明转发，但打开阶段仍判定 `transport` 未 ready，疑为资源上报与打开完成之间的时序竞争是 TLS 证书资源准备时序问题（C）还是资源就绪判定过严（B）。下一步：在 `scripts/redis-acceptance.mjs` 每次 `open` 前打印 stage，并 dump `result.resources`。

## Kafka

已修：`admin.deleteGroups` 入参应为数组；`kafka-host-probe/kafka-inspection-probe/kafka-readonly-existing-acceptance` 的 owner-first 旧签名。

剩余失败 `kafka-tls-probe.mjs:142`：给 `User:reader` 加 group `dsh-peek-` 前缀 DENY 后，`PEEK` 未返回可识别的授权错误。诊断输出（KafkaJS）：

```
KafkaJSGroupCoordinatorNotFound: Failed to find group coordinator
```

Kafka 对 group READ 拒绝的标准表现就是 coordinator 查找失败，而不是 `GROUP_AUTHORIZATION_FAILED`。产品把消费组错误吞成普通结果/空结果，`kafkaAuthorizationDenial` 收集不到 `authorization/groupauthorization` 类错误码（`acceptance-gates.mjs` 已补 `databaseCode` 字段，仍未命中）。

建议产品侧在 Kafka PEEK/消费组路径把 `KafkaJSGroupCoordinatorNotFound`（在已知存在 group ACL DENY 时）映射为显式的 group authorization 错误码；这是 B 类，影响用户在 UI 上看到“被授权拒绝”而不是空结果。

## 已提交/未提交

- 已提交（`66c12be`）：redis/kafka 脚本签名、deleteGroups、镜像离线回退、矩阵结果。
- 本轮未提交：`mysql-acceptance` 增加错误堆栈、`root-repair/sql-receipt/http-browser/oceanbase/kafka-readonly` 签名对齐、`runSharedQuery` owner 修复、`acceptance-gates` 增加 `databaseCode` 候选。

## 下一步建议

1. MySQL：确认 `EXPLAIN` + DML 是“拒绝”还是“允许执行计划”；按结论改产品或验收。
2. Redis：加 stage 日志定位资源初始化断言。
3. Kafka：修授权错误映射（低风险、可补定向单测）。
