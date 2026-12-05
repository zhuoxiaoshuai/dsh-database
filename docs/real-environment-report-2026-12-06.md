# 真实环境验证结果（2026-12-06）

Docker 可用（29.7.2），本机可离线复用镜像：`mysql:8`（实为 8.4.11）、`redis:7.4-alpine`（`sha256:7f7d30b7…`）、`apache/kafka:latest`（与脚本 pin 摘要一致）、`nacos/nacos-server:v2.5.1`、`pgcalixto/oracle-19c`。**Docker Hub 不可达**（`registry-1.docker.io` 连接超时），因此 `gvenzl/oracle-free:23.26.2-slim` 无法拉取，Oracle 无法启动。

结论以 `docs/verification-matrix.md` 为准；本文件只记录过程与证据。

## MySQL

`npm run test:mysql`（`DSH_TEST_MYSQL_IMAGE=mysql:8`）：12 项真实库检查全通过——身份/版本、绑定参数与 BIGINT/DECIMAL/DATETIME/NULL、只读账号拒写、只读事务拒写、101 行回滚、单行提交、affectedRows 语义、`multipleStatements` 拒绝、低权限元数据、流式限流、客户端超时、同主体取消并校验 PROCESSLIST。

随后浏览器端 `checkConnectionFlow`（`scripts/connection-flow.mjs`）失败：

```
AssertionError: sit: open: 目录请求无效。
```

证据 `artifacts/p2-mysql.log`（`status: FAIL`、`cleanup: PASS`、`serverVersion: 8.4.11`）。该错误文本带环境/操作前缀，疑似把临时存储目录按文件打开（Windows `ERROR_DIRECTORY`），未定位到具体调用行；属 B 类候选缺陷（Windows 本地路径 + 浏览器流程）。

## Redis

脚本原本强制 `docker pull`，无外网必失败。已改为“先 pull，失败则校验本地同摘要镜像”，新增 `report.imageSource`，仍断言 `RepoDigests` 形状（`scripts/redis-fixture-acceptance.mjs`）。

首次运行在 `service.redisRequest` 抛“请选择有效的 Redis 连接”。经最小探针（`artifacts/probe-redis.mjs`）确认：`open` 返回 `live: true`，但 `redisRequest` 首参仍按旧的 owner-first 签名传入，实际查到的是 `probe-owner` 而非连接 id。**产品无缺陷，是验收脚本与当前接口脱节**（`redisRequest/explorerList/explorerRead/getExecutionDocument/controlExecutionDocument/disconnect` 全部为旧签名）。

脚本对齐后重跑：命令/键/扫描/路由阶段通过，最后在打开后续连接时抛“连接尚未完成必要资源初始化”（`src/host/connection-service.ts:1087`），证据 `artifacts/p2-redis.log`（`status: FAIL`）。该断言要求 `requiredResources` 全部 ready，待确认是 TLS 证书资源未就绪还是断言口径需按真实 fixture 调整。

## Kafka

首次失败在清理阶段：`admin.deleteGroups({ groupIds: [groupId] })`。KafkaJS 当前 `deleteGroups` 入参是数组，不是对象——探针自身 bug，已修。

随后依次暴露 `kafka-host-probe.mjs`、`kafka-inspection-probe.mjs`、`kafka-readonly-existing-acceptance.mjs` 的 owner-first 旧签名（`explorerList/explorerRead/getExecutionDocument/updateExecutionDocument/runExecutionDocument/handleKnowledge`），已全部对齐。

当前失败点：`scripts/kafka-tls-probe.mjs:142`，断言“Group ACL negative requires an explicit group authorization error”未满足（`AssertionError`，实际 `false`）。主体探针、inspection、readonly 已通过；这一条是**产品侧授权错误映射**或容器 ACL 配置差异，属 B 类候选，需要看 `kafka-tls-probe.mjs` 的 ACL 夹具才能定性。证据 `artifacts/p2-kafka.log`。

## 未执行

- Oracle：镜像缺失 + 无外网，`NOT_RUN`。
- OceanBase 实连：本机无实例，`NOT_RUN`。
- Nacos live：需要外部实例与凭据，`NOT_RUN`。
- `npm pack` / 安装版桌面 / AI 链路：本轮 `NOT_RUN`（见矩阵）。

## 复用方式

```
# MySQL
$env:DSH_TEST_MYSQL_IMAGE='mysql:8'; npm run test:mysql
# Redis（离线镜像自动回退）
npm run test:redis
# Kafka
npm run test:kafka
```

日志均在 `artifacts/p2-*.log`（已 ignore，不入库）。
