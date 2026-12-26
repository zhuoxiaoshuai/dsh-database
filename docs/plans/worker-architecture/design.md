# 轻活常驻 / 重活隔离的 worker 架构设计

> 状态：设计稿，未实施。范围：SQL 数据源（MySQL / PostgreSQL 等走 `connection-worker.mjs` 的连接）。Oracle thin、Kafka / Redis / Nacos 有各自 worker 或进程，本文不改变其运行时。
> 本文不改代码、不打包、不 commit。
>
> 数字来源：**实测**＝已有基准或本仓库既有测试输出；**推断**＝由实测拼接或简单模型推算；**未验证**＝当前拿不到。
> 既有实测：worker spawn 147.79 ms、驱动 import 44.16 ms、revive 0.54 ms、21.5 MB/worker、快照命中 0.25 ms、500 表目录 6 次客户端 catalog 请求（宿主真实 SQL 约 3 条：SHOW DATABASES + 能力探测 + 表清单；口径见 `../catalog-refresh-invariant/spec.md` §8.2）、表列表 141.86 ms、SHOW DATABASES 60.21 ms、新建连接 93.39 ms、spawn→ready 304.06 ms（RTT 50 ms）、SELECT 1 往返 p50 61.06 ms（RTT 50 ms）／154.47 ms（RTT 150 ms）、SHOW INDEX 61.19 ms、列补全 3 表串行 185.22 ms。

## 1. 轻活 / 重活的划分与逐项清单

### 1.1 划分判据（四条硬判据，满足任一即为重活）

| 判据 | 轻活 | 重活 |
| --- | --- | --- |
| 预计耗时 | 有界且 p95 ≤ 1 s（目录、探测、统计） | 无界或可能 > 1 s（用户 SQL、DDL/DML、维护提交） |
| 结果量级 | ≤ 500 行且 ≤ 1 MiB（现有硬上限） | 需要突破 500 行 / 1 MiB，或未来流式导出 |
| 事件循环阻塞 | 单次往返 + 本地小处理，可被 5–15 s deadline 截断 | 长事务、锁等待、大排序，可能占满一个 worker 事件循环 |
| 副作用与不确定性 | 只读、幂等、失败可安全重试 | 有写入、提交阶段可能「结果未知」、禁止自动重试 |

补充：**按语句类别而不是按调用方判活**。同样是 `query` 动作，用户手写 SQL 一律重活；`browse` 生成的带 LIMIT 分页只读查询为轻活。

### 1.2 逐项清单（按现有真实调用面）

| 调用面 | 现有动作 / 入口 | 语句量级 | 现有阈值 | 归类 |
| --- | --- | --- | --- | --- |
| 目录：库列表 | `catalog` kind=schemas | 1 条（实测 60.21 ms） | 15 s / 12 s，结果 1 MiB | 轻 |
| 目录：表/视图列表 | `catalog` kind=tables | 500 表（实测 141.86 ms；宿主 1 条表清单 SQL） | 同上 | 轻 |
| 目录：列 / 表属性 | `catalog` kind=schema | 1 条/表（实测 61.87 ms） | 同上 | 轻 |
| 目录：索引 | `catalog` kind=indexes | 1 条/表（实测 61.19 ms） | 同上 | 轻 |
| 表统计 | `table-stats` | SHOW TABLE STATUS，≤100 表/批（单表 61 ms 量级） | 5 s | 轻 |
| 连接探测 / 连接测试 | 首消息 `testOnly`、`probe`（P0 已由 `#probe` 覆盖埋点） | 1–2 条 | connect 10–15 s | 轻 |
| 重连 / 恢复 | `revive`（宿主只派发 revive；`reconnect` 是 worker 协议保留动作，无运行时覆盖） | 1 条（实测 revive 0.54 ms） | connect 15 s | 轻 |
| 表数据浏览 | `browse`（生成带 LIMIT 的 SELECT） | 1 条，≤500 行 / ≤1 MiB | query 32 s（驱动 25 s、服务端 20 s） | 轻（只读分页） |
| Redis Key 补全 | `redis-key-suggest` / `redis-scan` / `redis-metadata` / `redis-key` read | 1 条 | 5 s | 轻（Redis worker，不在本方案） |
| Redis 写操作 | `redis-command`、`redis-key` 的 rename / delete / persist / expire / xadd 等 | 1 条，可能写入 | 同查询 | **重** |
| Nacos 发布 | `nacos-write`（create / update / delete） | 1 条，提交阶段结果可能未知 | 同维护 | **重** |
| Kafka 写入 | `kafka-produce` / `kafka-produce-batch` / `kafka-tombstone` / `kafka-create-topic` / `kafka-set-group-offsets` | 1 批，提交阶段结果可能未知 | 同维护 | **重** |
| 用户 SQL 执行 | `query` / `manual-query` | 多语句（AI ≤8 条），可能写 | 32 s，手动查询不设宿主 deadline | **重** |
| 维护模式预览 | `maintenance` kind=preview / ddl-preview / capability / enable / reject | 元数据 + 计划生成 | 45 s | 轻（只读计划） |
| 维护模式提交 | `maintenance` kind=execute + confirmed | 事务提交 / 逐步 DDL | 45 s（单步 10 s） | **重** |
| DDL | `maintenance` 的 `#executeDdl` 逐步执行 | 多步，可能部分成功 | 同上 | **重**（结果可能 unknown） |
| DML（含事务提交） | `maintenance` kind=execute | 1 个事务 | 同上 | **重** |
| 导出 | 现状：客户端 `results.tsx` 对已返回结果生成 CSV/JSON；Navicat 导入/导出为提示文案，**没有服务端导出通道** | ≤500 行（已返回结果） | 无 | 现状不产生调用；未来服务端导出 → **重** |
| 大字段 / Oracle 值 | `oracle-value` | 按需 | query 超时 | 重（Oracle 单列） |

### 1.3 结论

- 轻活的公共特征：**只读 + 有界 + 幂等**，失败重试无副作用，结果受 1 MiB / 500 行双重上限保护。
- 重活的公共特征：**可能写 + 无界 + 有不确定性**，失败只能标记，不能重试或清缓存。
- 重活的绝对下限不设「单 worker 统一跑」：一条 25 s 的锁等待就能堵住同 worker 内所有轻活。

## 2. worker 生命周期

### 2.1 常驻轻活 worker

| 项 | 设计值 | 说明 |
| --- | --- | --- |
| 数量上限 | 常驻 1 个；溢出最多再 1 个（总 2） | 常驻实例承担全部连接的目录/探测/统计；当轻活排队等待 > 300 ms（推断阈值）时临时扩 1 个，空闲 60 s 回收 |
| 空闲回收 | 常驻实例不回收；溢出实例空闲 60 s 回收 | 常驻成本固定 21.5 MB（实测/worker） |
| 预热时机 | 工作台启动（首个连接建立）时创建，与现有 `WarmWorkerPool` 并行保留：warm 池上限 2、60 s 空闲（现状实测配置） | 预热只省 spawn + import：147.79 + 44.16 ms（实测） |
| 连接内复用 | 跨连接复用同一个 worker，但**每个连接独立会话与凭据槽位**，按 `connectionId` 路由 | 避免串会话；代价见 §7 |
| 内部并发 | 沿用现有 catalog 调度：每连接 1 个 catalog 独占、全局 20 个 catalog 槽、全局 4 个 AI 目录槽 | 现有 `ConnectionScheduler` 语义迁到宿主侧按 connectionId 排队 |

### 2.2 重活 worker

| 项 | 设计值 | 说明 |
| --- | --- | --- |
| 创建时机 | 连接上第一次重活（用户 SQL / 维护提交 / DDL）时创建；可选在打开 SQL 页签的空闲窗口预热 1 个 | 首次重活固定成本 ≈ 147.79 + 44.16 + 新建连接 93.39 ≈ 285 ms（推断，含 RTT 50 ms 场景） |
| 归属 | 每连接最多 1 个重活 worker，持有该连接的重活会话；不同连接不共享 | 重活会话有事务状态，不能跨连接复用 |
| 并发上限 | 全局 2 个活跃重活 worker（可配置）；超出排队，队列超时 30 s（沿用现有 queue deadline） | 保护宿主内存：2 × 21.5 MB + 宿主 |
| 空闲回收 | 空闲 60 s 终止；连接断开立即终止 | 与 warm 池 60 s 对齐 |
| 超时 | 查询 32 s（驱动 25 s、服务端 20 s）、维护 45 s（单步 10 s）、目录不进重活 | 沿用 `HOST_TIMEOUTS` / `DRIVER_TIMEOUTS`，不新造阈值 |
| 取消 | 请求级 `AbortSignal` → 消息 `{cancel:true, requestId}`；终止后结果标记 `request_cancelled` | 现有协议已支持 |
| 预热上限 | 预热点 1 个（空闲），不按连接预热点 | 重活是低频路径，预热过多等于回到「每连接 worker」 |

### 2.3 状态机衔接

- 连接的 `live` / `health` 由**轻活通道**决定；重活 worker 的生死只影响重活通道的 `busy` 与错误标记，不翻转连接 `live`。
- 沿用 `#bump()` revision 与客户端代次；worker 换代只在**轻活通道整体重建**时发生一次。

## 3. 崩溃与恢复

### 3.1 常驻轻活 worker 死

| 项 | 行为 |
| --- | --- |
| 宿主侧表现 | `exit` / `error` 事件 → 所有绑定连接的轻活会话标记失效；连接 `health='degraded'`，已排队轻活请求以可重试错误落定；只 bump 一次 revision |
| 自动恢复 | 后台重建常驻 worker（147.79 + 44.16 + 连接 ≈ 285 ms，推断），逐连接 `revive`（实测 0.54 ms/连接），恢复 catalog/查询池；沿用现有 `recoveryPaused` 与退避，不无限重试 |
| 已渲染目录 | **不得清空**。客户端 `SchemaCache` 代次不主动失效，落盘快照（命中 0.25 ms）照常可用；空快照仍走「两次确认」拦截；失败只加 `refreshFailed`/`stale` 标记 |
| 目录请求 | 恢复窗口内的目录请求只允许各层后台刷新 1 次；失败后不重新武装 |
| 用户可见 | 连接图标显示降级 + 重试入口；表/库/列保持原样，统计图标保留错误态 |

### 3.2 重活 worker 死

| 项 | 行为 |
| --- | --- |
| 宿主侧表现 | 仅该连接的重活通道标记 `heavyLane=down`；当前重活请求以 `unknown`/`failed` 落定（写操作必须提示「结果未知，请核验」，禁止自动重试）；释放重活槽位 |
| 自动恢复 | 下一次重活请求按需新建 worker；不触发目录刷新，不 bump 目录代次 |
| 已渲染目录 | **不得清空**；重活 worker 不持有目录缓存 |
| 其他连接 | 完全不受影响（重活 worker 不共享） |
| 用户可见 | 查询页签显示错误与重试；树、表列表、统计保持原样 |

### 3.3 常驻 worker 内的单连接失败

- 单连接断线（网络/认证）：只标记该连接 `health`，不重建 worker；`revive` 只修复该连接的会话。
- 会话清理失败（`onUnsafe`）：现有语义是整 worker 关闭；新架构下只关闭轻活通道中该连接资源，必要时把该连接重活通道一并重建，不影响其他连接。

## 4. 宿主侧接口变化

### 4.1 消息契约

```text
{ requestId, connectionId, lane: 'light' | 'heavy', action, input, authorized?, retainValues? }
```

- `action` 取值不变：`catalog | table-stats | query | manual-query | browse | maintenance | oracle-value | reconnect | revive`。
- `lane` 由宿主按 §1.2 判定，客户端不需要知道 lane；`connectionId` 用于轻活 worker 内路由会话。
- 重活 worker 与 `connectionId` 绑定，路由到错误连接直接拒绝（`connection_stale`）。
- 回包沿用现有结构：`{ ok, ready, result }` 或 `{ error, code, stage, retryable, effect, phase, steps, batch, cancelled }`；新增 `lane` 仅用于诊断，不改变客户端契约。

### 4.2 序列化边界

- `structuredClone`（`postMessage`）边界不变；不引入 Transferable / SharedArrayBuffer。
- 现有上限继续生效：请求体 512 KiB、目录与维护结果 1 MiB、查询结果 500 行且 ≤1 MiB（`appendSelectRow` 提前截断）、预览 100 行 / 64 KiB / 64 列。
- 二进制列只传标记 + 受 `retainValues` 控制；凭据不跨 worker 传递（轻活 worker 内保留各连接凭据，见 §7 风险）。

### 4.3 结果集传回方式

- 现状与本期：**一次性回包**，长任务只发进度事件（`sqlProgress`、维护 `steps` 回执）。不做行级流式。
- 未来服务端导出（重活）：按页拉取（每页 ≤500 行 / ≤1 MiB），由客户端或宿主逐页写入文件；真正的流式通道**未验证**，不在本期范围。

### 4.4 与现有状态机 / 缓存的衔接

| 衔接点 | 变化 |
| --- | --- |
| `ConnectionEntry` | 从 `{ worker, busy, touched }` 拆为 `{ light: {worker, busy}, heavy?: {worker, busy, idleAt} }`；`busy` 按通道计数 |
| `#bump` / `revision` | 轻活通道重建才 bump；重活通道生死不 bump |
| 目录调度 | `ConnectionScheduler`（每连接 1 catalog、全局 20、AI 4）由 worker 内移到宿主侧按 `connectionId` 执行 |
| `SchemaCache` | 不改：代次、`adoptGeneration`、`refreshFailed`、统计延后与视口优先全部沿用 |
| 持久快照 | 不改：快照命中 0.25 ms；恢复期间照常读快照 |
| 维护 / DDL | preview 走轻活、execute 走重活；`pending` 计划表存宿主（现在存 worker），重活 worker 死不会丢计划 → 但也不自动重放 |

## 5. 账：四种方案的进程数与内存/时延对照

N = 活跃连接数（现有上限 20）；H = 活跃重活 worker 数（本方案上限 2，空闲典型 0）。

| 方案 | 进程/线程数 | 内存 | 新建连接时延 | 首个重活时延 | 崩溃影响面 |
| --- | --- | --- | --- | --- | --- |
| A 现状：每连接 worker | 1 + N（+ warm ≤2） | (N + 2) × 21.5 MB ≈ 473 MB（N=20，实测单 worker 21.5 MB；驱动额外堆**未验证**） | warm 池命中：新建连接 93.39 ms（实测）；未命中：spawn→ready 304.06 ms（实测，RTT 50） | 0（会话已在） | 单连接 |
| B 单 sidecar | 1 + 1 | 21.5 MB + N 份会话（推断 2–4 MB/连接 → 62–102 MB，**推断**） | ~93 ms（实测） | 0 | **全部连接**；一条慢查询可堵 25 s（推断） |
| C 本方案：轻活常驻 + 重活按需 | 1 + 1 + H（典型 2） | 21.5 + H × 21.5 ≈ 21.5–64.5 MB（实测单价，另加每连接双会话，**推断**） | ~93 ms（轻活常驻，推断为实测 93.39 ms + 排队） | 285 ms（147.79 + 44.16 + 93.39，**推断**）；预热后可降到 ~93 ms | 轻活 worker 死 → 全部降级但可自动恢复（~285 ms，推断）；重活死 → 单连接 |
| D 进程内直连 | 1 | 驱动加载进宿主：import 44.16 ms（实测）；RSS 增量**未验证**；省掉 N × 21.5 MB | 无 spawn：~93 ms（实测） | 0 | 插件宿主进程；重活阻塞事件循环，最长 25 s（驱动超时，推断 UI 冻结） |

补充：IPC 本身不贵——500 行/页的重复请求 0.37–0.40 ms（实测），目录 6 条语句 141.86 ms（实测）。方案 C 的代价主要在**单 worker 事件循环共享**与**首活冷启动**，不在序列化。

## 6. 分阶段迁移、回滚点与验证判据

每阶段的通用硬闸门：`npm test --ignore-scripts` 退出码 0、`npm run typecheck` 退出码 0，且不得改动表编辑区两文件。

### P0 通道标记与埋点（无行为变化）

- 内容：消息加 `channel: 'light' | 'heavy'` 字段（不复用既有查询语义字段 `lane`）；宿主按 §1.2 判定通道，但仍路由到每连接 worker；记录每类 action 的 count / failed / p50 / p95 / max、宿主排队与 worker 执行耗时拆分、失败 code、连接与 worker 归属、在飞请求数、同连接排队深度、同 worker 空闲间隔与样本截断标记。覆盖 `#dispatchRequest`、`#rpc`、`#probe`（连接探测首消息）三条路径。
- 回滚点：关闭 lane 判定开关，行为回到现状；协议新增字段可忽略（worker 侧只读 `requestId`/`action`/`input`，未知字段无影响）。
- 通过判据：全量测试与 typecheck 退出码 0；500 表目录仍为 6 次客户端 catalog 请求（宿主真实 SQL 约 3 条，口径见 `../catalog-refresh-invariant/spec.md` §8.2）；判定矩阵与 §1.2 逐项一致（单测覆盖 23 个只读判定与 15 个写判定）。

### P1 轻活常驻 worker（开关）

- 内容：目录 / 探测 / 统计 / reconnect / revive 路由到常驻 worker；重活仍在每连接 worker。
- 回滚点：开关置回 P0（所有 lane 走每连接 worker），常驻 worker 直接终止。
- 通过判据：
  1. 20 连接空闲时 worker 总数 ≤ 3、宿主 RSS 增量 < 150 MB（**推断目标**，以 P0 实测基线为准）；
  2. 目录 p50 不劣于基线 1.2 倍（基线：500 表 141.86 ms，**实测**）；p95 < 15 s 且超时按可重试错误落定；
  3. 杀常驻 worker 演练：树/表/列不消失，目录重置次数 0，自动恢复 ≤ 1 s（**推断**），恢复期间目录请求每层 ≤ 1 次；
  4. 统计通道目录请求 0、静置 60 s 新增目录请求 0（既有用例保持）。

### P2 重活按需 worker（开关）

- 内容：用户 SQL / 维护提交 / DDL 路由到按需重活 worker；全局并发 2、空闲 60 s 回收；可选预热点 1。
- 回滚点：开关置回 P1（重活回落每连接 worker）。
- 通过判据：
  1. 首次重活额外时延 ≤ 350 ms（**推断目标**：285 ms + 余量），第二次起 ≤ 50 ms；
  2. 重活 worker 死亡演练：仅该连接重活报错，其他连接目录请求 0 变化，树内容不变；
  3. 并发 2 的上限生效（第 3 个请求排队或按 queue deadline 失败，不创建第 3 个 worker）；
  4. 维护提交失败语义不变：`effect`/`phase`/`unknown` 字段逐项保持。

### P3 默认开启并移除常驻每连接 worker

- 内容：默认走新架构；删除每连接常驻 worker 与 warm 池的常驻部分（保留重活预热）。
- 回滚点：发版级回滚（回退上一版本）；保留 P1/P2 开关作为灰度手段。
- 通过判据：
  1. 全量测试 + typecheck 退出码 0；
  2. 现有稳定态判据全部保持：静置 60 s 目录请求 0、统计失败不清空、单表 3 次后停止；
  3. 20 连接 + 2 重活的 30 分钟压测：worker 数 ≤ 4、内存无单调增长（**未验证**，需压测确认）；
  4. 冷启动首个连接 p50 ≤ 500 ms（实测 spawn→ready 304.06 ms + 目录 60.21 ms ≈ 364 ms，留余量）。

## 7. 已知代价与不适用场景

### 7.1 代价（必须接受，而不是「顺手优化」）

1. **共享轻活 worker 是全局单点**：它死则所有连接降级；恢复期间全部目录/统计一起失败（可重试，不清缓存）。
2. **事件循环共享**：一条慢目录/统计会延迟其他连接（虽然被 15 s / 5 s deadline 截断，尾部时延变差）；溢出 worker 只能缓解、不能消除，且溢出本身有 147.79 + 44.16 ms 成本（实测）。
3. **凭据集中**：20 个连接的凭据集中在一个 worker 内存空间，泄漏/被利用的影响面比现状大。
4. **双会话**：轻活 + 重活各一条数据库会话 → 服务端连接数最坏 2N（推断），需评估 `max_connections`。
5. **首个重活有冷启动**：285 ms（推断）；不预热就要用户等，预热就回到「常驻多 worker」的路线。
6. **事务不能跨通道**：所有写操作必须在重活通道；轻活通道必须强制只读校验，否则会破坏事务边界。
7. **迁移期双路径**：P1/P2 开关并存期间，两套路由都要测试与值守，复杂度上升。

### 7.2 不适用场景

- 单用户单连接为主的使用方式：省不下多少内存，反而引入共享故障面 → 维持每连接 worker 更简单。
- 需要跨连接强隔离（一个连接被慢查询拖住不影响其他连接）：应走方案 A 或单连接单进程。
- Oracle thick 模式：必须在独立进程初始化（现有 `createOracleProcess`），不能塞进共享 worker。
- Kafka / Redis / Nacos：已有独立 worker 与不同生命周期，不纳入本方案。
- 真正的大结果导出 / 流式消费：现有一次性回包 + 1 MiB 截断是硬边界；流式通道未验证，需单独立项。
- 依赖共享事务上下文（跨库/跨连接事务）的工作负载：本方案明确不支持。

### 7.3 未验证项（实施前需补测）

| 项 | 现状 |
| --- | --- |
| 每连接会话在共享 worker 内的实际内存 | 未验证（仅知道 worker 空载 21.5 MB） |
| 20 连接并发目录时共享 worker 的 p95 时延 | 未验证 |
| 重活 worker 冷启动 285 ms 的端到端实测 | 推断（由 spawn + import + 新建连接拼接） |
| 大结果（1 MiB 上限）在轻/重通道的 IPC 开销 | 部分实测（500 行分页 0.37–0.40 ms），大对象未验证 |
| 30 分钟压测下的内存曲线 | 未验证 |

## 8. P0 实施记录（已完成，P1 未开启）

### 8.1 交付内容

| 文件 | 改动 |
| --- | --- |
| `src/host/worker-lane.ts`（新增） | `workerChannel(action, input)` 按 §1.2 判定 light/heavy，写类动作显式 heavy（`redis-command`、`nacos-write`、Kafka 写入、`redis-key` 的 rename / delete / persist / expire / xadd 等）；`resultBytes` 仅在 trace 开启时计算；`LaneMetrics` 按 `channel + action` 聚合 count / failed / p50 / p95 / max、排队与执行拆分、失败 code、连接与 worker 归属、最大在飞数与排队深度、空闲间隔、样本截断标记 |
| `src/host/connection-service.ts` | `#dispatchRequest`、`#rpc`、`#probe`（连接探测首消息）三条路径计时并记录；`#dispatchRequest` / `#rpc` 的 `postMessage` 附加 `channel` 字段；`#workerIdleSince` 记录同 worker 空闲间隔；`#inflight` 记录宿主在飞数；新增只读快照 `laneMetrics()` |
| `test/worker-lane.test.mjs`（新增） | 7 例，与 7 个 `test()` 块一一对应：①只读判定 23 项；②写判定 15 项；③聚合与排队/并发字段；④样本截断标记；⑤trace 行格式/归属与静默模式（两者同在一个用例）；⑥空闲间隔与归属；⑦字节统计开关 |

不改动：worker 侧代码（`channel` 是纯附加字段，worker 仍只读 `requestId` / `action` / `input` / `lane`）、调度器、超时、缓存、warm 池、消息处理分支。

注意：并非所有 `postMessage` 都带 `channel`。`#dispatchRequest` / `#rpc` 会附加该字段；`#probe` 的连接探测首消息仍是 `{ input, testOnly }`，不携带 `channel`，其通道值只在宿主侧埋点里落 `connect` / `connectTest`。worker 侧不读取 `channel`，因此该差异不影响协议与行为。

### 8.2 开关与回滚

- 开关：`DSH_WORKER_LANE_TRACE=1` 时每个请求向 stderr 输出一行；未设置时零输出，仅内存聚合。
- 回滚：去掉该环境变量即回到 P0 前的日志形态；`channel` 字段可被旧 worker 忽略，无需同步改动协议。

### 8.3 埋点输出（真实测试输出，非构造）

```
[worker-lane] at=2026-11-14T07:51:50.950Z action=connect channel=light connection=b7988eaa-0294-4381-9bbf-0ec8801cc936 worker=1 ms=20.9 queue=0.2 exec=20.7 outcome=ok code=- bytes=55 idle=- inflight=1 depth=0 count=1
[worker-lane] at=2026-11-14T07:51:50.957Z action=manual-query channel=heavy connection=b7988eaa-0294-4381-9bbf-0ec8801cc936 worker=1 ms=1.2 queue=0.4 exec=0.8 outcome=ok code=- bytes=65 idle=- inflight=1 depth=1 count=1
[worker-lane] at=2026-11-14T07:51:50.963Z action=manual-query channel=heavy connection=b7988eaa-0294-4381-9bbf-0ec8801cc936 worker=1 ms=0.7 queue=0 exec=0.6 outcome=ok code=- bytes=65 idle=5 inflight=1 depth=1 count=2
[worker-lane] at=2026-11-14T07:51:51.001Z action=connect channel=light connection=2be17a54-9769-4f73-bb86-24a5b6df899a worker=2 ms=19.5 queue=0 exec=19.4 outcome=ok code=- bytes=55 idle=- inflight=1 depth=0 count=1
```

连接探测（`connectTest`）样本，来源为验收侧真机运行产物 `D:\dev-cache\temp\dsh-accept-2f0b1344f0\results\stderr-on-1.log` 第 1 行（`harness.mjs` 直接 import 本工作区 `src/host/connection-service.ts`，走 `open(input, true)` 的 testOnly 路径）：

```
[worker-lane] at=2026-11-14T07:58:00.510Z action=connectTest channel=light connection=new worker=1 ms=146.8 queue=0.2 exec=146.5 outcome=ok code=- bytes=80 idle=- inflight=1 depth=0 count=1
```

字段含义：`at` 为记录时刻；`connection` / `worker` 为连接与 worker（threadId）归属；`ms` 为端到端耗时；`queue` 为进入派发到 postMessage 的宿主排队耗时；`exec` ＝ `ms - queue`（worker 执行 + 回执传输）；`code` 为失败错误码；`bytes` 为结果 JSON 字节（仅 trace 时计算，失败为 `-`）；`idle` 为同 worker 上次请求结束到本次开始的毫秒数（首个为 `-`）；`inflight` 为记录时刻宿主在飞请求数；`depth` 为同连接排队深度；`count` 为同通道同 action 的累计请求数。

### 8.4 判据结果

| 判据 | 结果 |
| --- | --- |
| `npm run typecheck` | 退出码 0 |
| `npm test --ignore-scripts` | 1555 pass / 0 fail / 0 cancelled / 0 skipped，退出码 0（本次实测；总数会随其他并行新增用例漂移） |
| 判定矩阵与 §1.2 一致 | 单测覆盖 23 个只读判定（catalog×6 kind、table-stats、browse、redis×5 只读、nacos-preview、revive、connect/connectTest、maintenance×5 只读 kind、未知动作兜底）与 15 个写判定（query、manual-query、oracle-value、maintenance execute、redis-command、redis-key×4 写操作、nacos-write、Kafka×5） |
| 连接探测有样本 | `#probe` 路径已埋点，trace 可见 `action=connect`（§8.3 首段）与 `action=connectTest`（§8.3 第二段，来自验收侧真机运行产物 `stderr-on-1.log` 第 1 行） |
| 500 表目录成本 | 6 次客户端 catalog 请求；宿主真实 SQL 约 3 条（SHOW DATABASES + 能力探测 + 表清单）。P0 未触碰目录语句生成与执行路径 |

### 8.5 已知限制

- `laneMetrics()` 目前只暴露在宿主进程内，不落盘、无 UI；P1 对照时再加读取入口。
- trace 模式会对每个回执做一次 `JSON.stringify`，只应在诊断时开启，默认关闭。
- p50/p95 只保留最近 128 个样本，快照用 `truncated` 标记是否丢过更早样本，避免把采样值读成全量。
- 连接探测的 `depth` 固定为 0（尚无连接级请求表）；空闲间隔是「同 worker 相邻请求」的间隔，不是 worker 空载时长。
- `reconnect` 没有宿主派发路径（宿主只派发 `revive`），判定矩阵不把它算作运行时入口；若未来协议启用，需要补真实覆盖测试。
