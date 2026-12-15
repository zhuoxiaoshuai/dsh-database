# 连接管理二次对比：DBeaver 与当前工作树

日期：2026-10-27。本轮将 dbserver 按上下文解释为 `G:/project/mysql/dbeaver`。只审查源码和运行受控诊断，没有修改产品源码、依赖或 DBeaver。

## 结论

Host → 公共请求运行时 → 数据源适配器的方向可以保留。下一步优先补齐初始化、资源占用和清理完成的契约，不增加周期探活，不建立另一套连接服务。

发现并复现四条缺陷路径，另有两项范围明确的优化。上一轮全量测试通过只能证明已覆盖场景，本轮反例说明六类数据源的初始化和故障隔离仍有缺口。

## 四项已复现缺陷

### 1. P1：Redis 普通连接绕过初始化

位置：`src/host/redis-worker.mjs:18` 定义 initialize，`:125` 构造 sourceAdapter 时只传 close，没有传 initialize。公共适配器为 initialize 提供空实现，所以 start 正常返回。testOnly 分支显式调用 initialize，普通连接没有。

真实 Redis Worker 普通建连回执为 `ok:true, ready:true`，但 result 是 `health:offline, resources:[]`，没有版本和数据库身份。该路径没有打开主客户端；Host 在 `connection-service.ts:901` 创建在线投影。

修复：必需初始化不允许空实现；初始化结果包含有效身份后才发 ready。只验证已有结果，不新增网络探测。增加所有真实 Worker 普通入口的冒烟测试，独立于 testOnly。

DBeaver：`DataSourceDescriptor.java:1382` 明确调用 Provider 创建并按条件 initialize；`JDBCExecutionContext.java:99` 取得非空物理连接后初始化会话。可借鉴初始化责任和上线边界。

### 2. P1：取消清理未完成就发送终结回执

位置：`src/host/source-runtime.mjs:37` 的 stop 异步调用 adapter.cancel，不保存其 Promise，也不加入 task.native，异常被吞掉。execute 结束后只等待已登记的 native 工作，然后发回执、删除 inflight、清掉清理宽限定时器。

分别阻塞 execute 和 cancel，先解除 execute，观测到 `cancelDone:false, registered:false, terminalReplies:1`。Host 的 quarantine 以终结回执释放占位，无法弥补 Worker 提前承诺完成。

修复：公共层持有唯一 cleanup Promise，等待 `released / isolated / failed` 结论。业务结果与资源释放可以分开发回执，已确认写入不能因关闭失败被抹掉。占位保持到安全释放或隔离；关闭失败不能忽略。

DBeaver：`JDBCStatementImpl.java:108` 取消指定 Statement；`:468` 在底层 close 后解开执行锁；`DataSourceDescriptor.java:1593` 有取消任务和限时等待阶段。借鉴“取消不等于释放”，不照搬线程等待实现。

### 3. P1：目录/维护关闭失败后物理占位失真

位置：`src/host/session-manager.mjs:58` 的 destroyOne 忽略所有 destroy 异常；destroyCatalog 先删 catalog 引用；releaseMaintenance 在 await destroy 前将 maintenanceLive 归零。watchConnection 也不等待清理。

让受控 destroy 抛错并保留物理资源，目录异常后 recoverCatalog：实际资源为 2，stats.catalog 为 1。旧资源未关，新资源已创建。

修复：把查询池的“关闭期间仍占位”原则覆盖到目录和维护。区分资源已不存在与真正关闭失败；保留 quarantined 记录，清理完成再允许替代资源；无法隔离才终止 Worker。

DBeaver：`JDBCExecutionContext.java:194` 同步关闭并记录超时，`:254` 区分逻辑 context 与物理 connection 重建。注意它也可能在阻塞前移除 context，不能据此声称 DBeaver 保证严格的物理配额。我们的资源上限仍需独立实现。

### 4. P2：Redis 打开 DB2 会关闭仍在读取的 DB1

位置：`src/host/redis-worker.mjs:56`。clientFor 打开所需 DB 后，直接删除并关闭 extras 中其他 DB 客户端，没有检查使用者。

执行当前 Worker 主体，仅替换消息端口和 Redis Provider：阻塞 DB1 scan，再开始 DB2 scan，观测到 `db1StillReading:true, db1ClosedByDb2:true`。这是同一保存连接内部不同 DB 相互干扰。

同处还有身份问题：正常重新打开 DB 只 report ready，没有递增 epoch；请求没有绑定实际 DB 资源 epoch。Redis 浏览取消也没有明确关闭其主/DB 客户端，只有独立命令客户端有 abort 关闭钩子；底层读取不收敛时可能升级整 Worker。后两个问题为静态证据，未做真实服务挂起验证。

修复：客户端引用计数/租约，有界缓存仅淘汰空闲资源；无空位时排队。每个新物理客户端统一递增 epoch，请求登记实际资源，取消按所有权处理。

DBeaver：`JDBCRemoteInstance.java:154` 按用途创建 isolated context，`:238`/`:248` 明确注册和移除。借鉴资源所有权，不是声称这里实现了 Redis 缓存。

## 两项进一步优化

### 对象级缓存失效

`connection-service.ts:1049` 对任意 catalog refresh 调用 dropCache(id, generation)，刷新一张表会淘汰同连接其他表和 Schema 缓存。不会直接重执行已有 SQL，但会增加后续目录请求。全局 64 条缓存也会被不同连接竞争。

DBeaver `OracleTableBase.java:271` 按表清理对象缓存；`OracleSchema.java:454` 才执行 Schema 范围刷新。建议明确表、Schema、连接三级失效及依赖关系，保留其他对象缓存；各连接分配基本缓存份额，同时保留总上限。维护前身份、权限和结构一致性检查继续绕过显示缓存。

### 实际资源所有权与队列拆分

`connection-worker.mjs:91` 的 catalogTail 仍串行目录、恢复、维护和部分 Oracle 上传。Host 维护入口还暂停本连接新读取并等待现有读取结束（`connection-service.ts:698`）。部分串行是维护安全所需，但独立物理资源不必在整个请求期间共用锁。

维护取消选择 `maintenanceConnection() || catalogConnection()`（`connection-worker.mjs:169`），没有按 requestId 查询实际租约。Host 已有限制，不能断言每次取消都会误伤；恢复/上传入口仍需一起检查。

DBeaver `JDBCRemoteInstance.java:111` 分离元数据 context，`JDBCExecutionContext.java:520` 将执行锁归 context/Statement。建议先登记实际资源租约：取消排队任务只移除队列，取消运行任务只处理其资源；再缩小共享目录锁持有范围，保留同一对象维护所需的冲突限制。

## 建议顺序与验证边界

1. 四个反例加入正式回归，先补 Redis 初始化接线和 ready 验证。
2. 在现有运行时/SessionManager 内统一 cleanup Promise、资源租约和关闭占位。
3. 修复 Redis DB 引用计数、epoch 与取消，再收窄 SQL 共享串行范围。
4. 最后做对象级缓存失效，减少无关目录读取。

保持按需判活、后台退避、不重放失败业务。DBeaver 的自动重放与较大的恢复范围仍不采用。

- REPRODUCED：四条反例，脚本 `artifacts/dbeaver-connection-review.mjs`，结果 `artifacts/dbeaver-connection-review.json`。
- 第一例使用真实 Redis Worker；其余使用实际公共运行时/SessionManager/Worker 主体与受控资源替身。没有访问真实外部数据库。
- DBeaver 为本地源码静态核查，未运行应用。
- 本轮未改产品源码，未重跑全量 check、包闭包或浏览器验收。上一轮通过记录不代表这些缺陷已修复。
- 真实数据库网络故障、Oracle Thin/Thick、安装版 Desktop：NOT_RUN。
