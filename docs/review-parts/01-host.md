# 01 · Host 宿主对接层评审

> 范围：src/index/launch/serve/host-contract/standalone、src/host/*（connection-service、register、worker 体系、执行层）。只读评审。
> 总体判断：宿主对接层工程质量**高**。timer 普遍 `.unref()`、监听有 `off/removeEventListener`、dispose 路径完整、认证遵循 AGENTS.md 的 `admit` 约定、错误拆码与回滚语义考虑细致。下列多为可维护性/架构级，严重功能缺陷少见。

## 功能实现问题

- [🟡] 长密码被静默丢弃为空串 — 证据: src/shared/connection-input.ts:20（被 connection-service 调用） → `password = typeof v.password === 'string' && v.password.length <= 4096 ? v.password : ''`。当用户密码 >4096 字符时不是报错而是置空，随后 `passwordRequired` 仍可能因 `useSavedPassword` 放行，导致用空密码尝试连接、报“认证失败”而非“密码非法”，误导排查。
- [🟡] 错误码靠中文文案正则反推，跨层脆弱耦合 — 证据: src/shared/connection-errors.ts:52-65 `inferConnectionErrorCode` → host/worker 抛出的 `message` 文本是错误分类的唯一依据；任何一处文案改写（如“连接已关闭”→“连接断开”）都会静默改变离线/重试判定（`shouldMarkConnectionOffline`/`keepResultOnFailure`）。应改用结构化 `code` 贯穿，文案仅展示。
- [🟡] `reusableLogin` 对 Kafka 用 `JSON.stringify` 比较对象 — 证据: src/shared/connection-login.ts:6 → 依赖 `kafkaTarget()` 返回对象的键顺序一致，否则同配置判为“需重登”。键序由上游决定，属隐性契约。
- [🟢] `#releaseWorker` 每次按 worker 线性扫描 `#sharedWorkers` 找 sharedKey — 证据: src/host/connection-service.ts:2052 → 释放热路径 O(n) 查找；连接/桶数小时无碍，规模上去后有冗余遍历。
- [🟢] `ConnectionScheduler.acquire` 排队上限校验每次 `#waiting.filter(...).length` 线性扫描 — 证据: src/host/connection-scheduler.ts:33 → 512 上限下可接受，但每请求 O(n)，可改计数 Map。
- [🟢] `pendingReturn` 单槽全局，多窗口互相覆盖 — 证据: src/host/register.ts:82,258 → 同时开多个浏览器工作台时，“收回 DSH”待办后写覆盖先写；属已知简化，建议按 conversationId 分槽或注释声明限制。

## 架构设计问题

- [🔴] connection-service.ts 2108 行“上帝类” — 证据: src/host/connection-service.ts（整文件，1–2108） → 单类同时承担：连接生命周期、worker 载体池/引用计数、RPC 派发、资源状态机(applyResource/applyHealth)、revive/退避、三类并发槽(connect/read/catalog)、布局(layout)、隔离(quarantine)、dispose。职责高度耦合，单测困难、改动面大。建议按“载体管理 / 资源状态机 / 调度 / 生命周期编排”拆分（部分已有 connection-runtime.ts / connection-scheduler.ts，可继续外移）。
- [🟡] 极端密集单行使核心可读性/可审性下降 — 证据: src/host/connection-service.ts:1880, 1912, 2010, 2069 → 一行内串起 structuredClone+defineProperty、退避写入+clearRevive、整段 send() 闭包内多次 `this.#record(...)` 重复取、协作关闭内联 workerExchange。逻辑正确但极难 review，易引入回归。
- [🟡] worker 派发逻辑分散在 host 与 worker 两侧、缺乏单一契约点 — 证据: src/host/register.ts（HTTP 路由）+ connection-service.#rpc:1973 + 各 *-worker.mjs → “哪些 action 合法/读写属性/通道”散落在 worker-lane.ts、kafka-worker.writeActions、host connection-api、前端多处；新增动作需在多处同步（见冗余项的清单漂移）。建议在 shared 层定义 action 元数据表，三端消费同一份。
- [🟢] 宿主对接对 `source-runtime.mjs` 的 `runtimeProtocol:2` 等隐式版本约定 — 证据: src/host/nacos-worker.mjs:47, kafka-worker.mjs:133 → host 侧与 worker 侧靠硬编码协议号对齐，无集中定义，升级易漏。

## 冗余(代码/设计/校验)

- [🟡] Kafka 写动作清单两处定义且已漂移 — 证据: src/host/worker-lane.ts:10-22 `HEAVY_ACTIONS` 缺 `kafka-create-partitions / kafka-delete-topic / kafka-create-acls`，而 src/host/kafka-worker.mjs:11-12 `writeActions` 含全部 8 个。lane 把这三类写操作按默认判成 `light`（仅影响观测 p50/p95 通道归因，不影响隔离，因注释称 P0 不改调度），属“同一语义两处维护已不一致”的设计冗余，应合并为单一来源。
- [🟡] kafka-worker 内 70 行 action if/else 链，`parseKafkaCommand + kind 校验 + throw` 模板重复 8 次 — 证据: src/host/kafka-worker.mjs:41-111 → 每个读/写动作重复“解析→校验 kind 与 action 匹配→调用”。可改 action→{kind,handler} 表驱动，消除重复校验样板。
- [🟢] 四个 worker 入口的 ready/错误回包尾部结构重复 — 证据: src/host/connection-worker.mjs / redis-worker.mjs / kafka-worker.mjs:133-137 / nacos-worker.mjs:47-49 → `postMessage({ok:true,ready:true,result:{...runtimeProtocol:2,health:'ready',resources:[...]}})` 与 catch 里 `input.password=''; postMessage({ok:false,...})` 在四个文件各写一遍（公共 IPC 已较好下沉到 source-runtime.mjs，此处仅收尾样板可再抽 wrapper）。
- [🟢] 三套并发槽(connect/read/catalog)各自 `setTimeout+unref` 等待逻辑相近 — 证据: src/host/connection-service.ts:1222-1223 等 → 槽位等待/超时模式与 ConnectionScheduler 内的实现概念重叠，存在“两个排队/限流抽象并存”的设计冗余，值得统一口径。
