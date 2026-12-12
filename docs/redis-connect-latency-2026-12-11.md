# Redis 连接耗时：测量与 P0 修复（2026-12-11）

## 现象

插件里新建 / 重连 Redis 连接要等 1 秒以上；跨机房、VPN 场景更久。MySQL 等同宿主连接没有这个问题。

## 测量方法

1. 假 RESP 服务器，对每条命令加固定延迟，量握手期的串行往返次数与总耗时。
2. worker 线程内 `import('redis')` 计时，量线程冷启动固定成本。
3. 真实 `redis:7.4-alpine` 容器 + 真实 `redis-worker.mjs`，量端到端 `elapsedMs`。
4. 基线对照：`git worktree` 检出 HEAD，同一脚本分别跑基线与本轮改动。

## 测量结果（改动前）

| 项目 | 数值 |
| --- | --- |
| worker 线程启动 + `import('redis')` | 1179 ms（其中 import 1111 ms） |
| 只导 `@redis/client` | 729 ms |
| 连接期命令数 | 9 条（HELLO、CLIENT×3、PING、INFO server、INFO keyspace、CONFIG GET databases、INFO keyspace） |
| 串行网络等待 | 7 次（TCP 1 + 握手 1 + probe 3 + databases 2） |
| 40 ms RTT 链路总耗时 | 313 ms |
| 本地真实 Redis，第一次连接（含线程启动） | 887 ms |

两个固定成本来源：

- **线程末位销毁**：`ConnectionRecovery.releaseWorker` 在 `sharedWorkers` 引用归零时直接 terminate；Redis 属 shareable，`connection-service.ts` 的预热分支对 shareable 关闭，所以每次断开后重连都要重付线程启动与驱动加载。
- **握手夹带元数据**：`redis-worker.mjs` 的 `prepareHome` 串行调用 `probe` + `databases`，其中 `INFO keyspace` 查了两次，5 条可选命令被拆成 5 次往返；链路 RTT 越高，放大越明显。

## 改动

1. `connection-recovery.ts`：共享载体末位释放只发桶级 `shutdown`（凭据与物理连接照旧释放），线程进入空闲保活（默认 5 分钟，`sharedIdleMs` 可注入），保活期间 `unref`、退出或超时才整体回收；`connection-service.ts` 在接手空闲载体时撤销保活，并对 `threadId === -1` 的死载体做防护。
2. `data-sources/redis/index.mjs`：新增 `handshake`，一次写出 PING / INFO server / INFO keyspace / CONFIG GET databases，去掉重复的 `INFO keyspace`；`probe`、`databases` 保留原契约，内部改为同批写出。`redis-worker.mjs` 的连接初始化改用 `handshake`。

## 改动后

| 项目 | 改动前 | 改动后 |
| --- | --- | --- |
| 连接期命令数 | 9 | 8 |
| 串行网络等待 | 7 | 3 |
| 40 ms RTT 总耗时 | 313 ms | 134 ms |
| 同线程二次连接（真实 Redis） | 新线程 ≈ 887 ms | 复用线程 4 ms |
| 真实 Redis 首次连接 worker 内耗时 | 32 ms | 26 ms |

## 验证记录

- `npm run typecheck`：通过。
- `node --experimental-strip-types --test --test-concurrency=1 test/*.test.mjs`：2469 项通过，0 失败。
- 新增 `test/shared-worker-idle.test.mjs`（4 项）与 `test/redis.test.mjs` 的 3 项握手测试。
- 真实实例：`redis:7.4-alpine` + 真实 `redis-worker.mjs`，`health=ready`、`version=Redis 7.4.12`、`databases=16`。
- `scripts/redis-fixture-acceptance.mjs`：**未通过，但属既有问题**——`verifyReadTools` 的 disconnect 上报 `排队请求已中断，请重试。`（`connection-scheduler.ts` 取消排队 claim 时存在未被处理的 rejection）。同一脚本在 HEAD 基线工作树上以相同堆栈失败，与本轮改动无关，单独登记待修。

## 未做（后续）

- 直连 `@redis/client`（省约 380 ms 加载）与 `disableClientInfo`；需要先把 `@redis/client` 提成显式依赖。
- `recoveryDelay` 首档 500 ms、稳定窗口 60 秒的可调性。

## P1：连接失败路径（同日续）

- `socketOptions.connectTimeout` 8000 → 5000 ms：不可达节点最多等 5 秒，不再贴近宿主 15 秒 deadline。默认 `reconnectStrategy: false` 不变。
- 集群加 `minimizeConnections: true`：原先对全部 master 并行建连、整体耗时取最慢节点；现在只连实际用到的分片，首次访问未连分片时按单节点 RTT 补连。
- 连接期命令加 5 秒截止时间（`withDeadline`）：服务端接了 TCP 却不回包时按 `redis_handshake_timeout` 快速失败，而不是挂到宿主兜底。PING 失败仍然直接抛出，元数据超时则抛 `redis_handshake_timeout`。

## 排队 claim 崩溃：根因记录（本轮未修）

`scripts/redis-acceptance.mjs` 的 `verifyReadTools` 在 disconnect 时以 `排队请求已中断，请重试。` 退出。追查结论：

1. 崩溃不是 disconnect 本身抛错，而是被取消的排队 claim 的 Promise 无人接收（Node 未处理拒绝 → 进程退出），错误对象在 `cancel` 里创建，所以堆栈指向 disconnect。
2. 探针确认：代理连接上先后有 3 个后台读（blocker scans），**只有 2 个拿到 permit**，第 3 个一直排队；`until(running === 3)` 超时后 `finally` 执行 disconnect，取消这条排队 claim，而 3 个 blocker 的 Promise 因为在 `Promise.all` 之前抛错而没人接，于是崩溃掩盖了真正的超时错误。
3. 在 HEAD 基线工作树上以完全相同堆栈复现，与本轮改动无关。

待查方向：断开/取消后读 lane 的 permit 释放是否被隔离流程拖住，导致 `MAX_READONLY` 名额长期占满。修复需要单独一轮，先把验收跑穿再谈绿灯。

## P1 验证记录

- `npm run typecheck`：通过。
- `node --experimental-strip-types --test test/redis.test.mjs test/shared-worker-idle.test.mjs`：51 项通过。
- 40 ms RTT 假 Redis：3 次往返、8 条命令、134 ms（P0 后同口径）。
- 真实 `redis:7.4-alpine` + 真实 worker：`health=ready`，首次 1204 ms（含线程启动），同线程二次 5 ms。
- 全量单测：见当次运行结果。
