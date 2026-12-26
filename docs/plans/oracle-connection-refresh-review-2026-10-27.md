# Oracle 编辑 SQL 时左侧自动加载：连接链路与根因定位

日期：2026-10-27。依据当前工作树，保留已有改动；本轮未修改业务实现。

## 现象与结论

用户确认：编辑 SQL 时，左侧目录自行进入加载中，而不是主动切换页签或执行查询。

已受控复现一条能够导致此现象的完整故障链：后台读取 Oracle 全量表详情 → 累计执行超过目录请求的 15 秒期限 → Host 销毁该连接整个 Worker → 自动恢复创建新 Worker 与 generation → 目录缓存失效 → 左侧重新加载 → 编辑器再次启动预加载。

这是后台元数据工作与连接存活的故障边界混在一起。无需真实网络故障即可触发。尚无用户现场的请求时序/错误日志，因此不能断言本次现场只由这一条路径触发。

上次页签修复仍在：`SqlWorkspaceTab` / `ObjectWorkspace` 的结果身份不含 `active`，表页用 `autoLoadIdentity` 控制每个目标代次的首次加载。单纯编辑、切换显示不会主动重连；generation 变化会按安全边界使旧结果失效。

## 目前连接方式

| 维度 | 方式 | 当前实现与用途 |
| --- | --- | --- |
| Oracle 网络目标 | Service Name | 使用 `(CONNECT_DATA=(SERVICE_NAME=...))`，连接指定服务/PDB；默认方式 |
| Oracle 网络目标 | SID | 使用 `(CONNECT_DATA=(SID=...))`，连接指定实例；应以 DBA 提供的地址为准 |
| 驱动运行方式 | Thin | 默认 `oracledb` 模式，免 Oracle Client，在每连接 Worker 中运行 |
| 驱动运行方式 | Thick | 需要配置本机 64 位 Oracle Client 目录；Host 派生独立子进程并初始化 OCI，避免在 Host 初始化 |

网络目标方式与驱动运行方式是两个独立维度，可以组合。两种驱动共用目录、探测、超时及恢复逻辑，因此切换 Thin/Thick 不能从架构上消除本问题。当前表单是 TCP 地址、端口、账号密码、Service/SID 与可选 Oracle Client 路径；不是单独的 JDBC 或 TNS 别名连接入口。

公共入口：表单 → `connection-start` → `ConnectionService` 按 ID 管理生命周期 → Worker/独立进程 → `SessionManager` → `oracledb.getConnection()`。

一个保存连接不是单个物理会话：目录会话、最多 3 个查询池会话和维护会话分开；普通写入及执行计划等还有独立创建/关闭路径。不同保存连接有独立 Worker；但同一连接内目录、探测、维护和恢复使用 `catalogTail/exclusive` 串行执行。

## 已确认的问题

### 1. 补全预热实际获取完整表详情，工作量远超字段补全需要

- `src/client/sql-workspace-tab.tsx:326`：活动 SQL 页启动 `cache.prewarmSchema()`，无需点击刷新。
- `src/client/schema/schema-cache.ts:28`：默认最多预热 300 张表。
- `src/client/schema/schema-cache.ts:182`：预热调用完整 `loadTable()`。
- `src/host/data-sources/oracle/catalog.mjs:47` 起：单张表串行读取字段、索引、约束、存储、DDL、对象类型、集合类型、字符串配置、类型版本。类型与配置查询还会按表重复执行。

受控验证：3 张表、用户刷新 0 次，实际执行 27 条字典 SQL。300 张表可放大到约 2700 条，另加目录列表、DDL LOB 读取等开销；这是工作量推算，不是真实数据库压测。

### 2. 单条调用期限与整个请求期限不匹配，并将目录超时扩大为整连接重建

- `src/host/data-sources/oracle/catalog.mjs:28`：每条 Oracle 调用使用 `metadata=10s`。
- `src/host/request-timeouts.mjs:5`：Host 整个目录 RPC 只有 15s。
- `src/host/connection-service.ts:1048`：目录超时直接 `#dropEntry()` 并 `terminate()`，查询池与同 Worker 的其他请求同时受到影响。
- `src/host/connection-service.ts:602`：连接移除后安排自动恢复。
- `src/host/connection-service.ts:850`：替换 Worker 分配新 generation。
- `src/client/sql/catalog-controller.ts:28`：generation 变化清理旧目录缓存。
- `src/client/sql/connection-tree.tsx:19`：generation 变化重新请求 Schema。

使用真实 Oracle catalog 实现 + 真实 ConnectionService + 受控传输/时钟：每条 SQL 成功耗时 1.8s，9 条合计 16.2s；Host 在 15s 触发目录超时，旧 Worker 被终止，后台恢复成功，新 generation 不同。全程没有模拟网络故障。

恢复重置预热标记，因此同样的慢请求可再次触发相同链路。旧结果不能跨 Worker 偷换身份；解决方式应是避免无必要地销毁 Worker，而不是取消 generation 校验。

### 3. 空闲健康检查重复执行初始化，不是轻量探活

- `src/host/session-manager.mjs:22`：空闲每 30s 触发目录探测。
- `src/host/session-manager.mjs:179`：调用与初始化相同的 `probe()`。
- `src/host/data-sources/oracle/driver.mjs:70` 起：默认探测包含服务查询、8 条 `ALTER SESSION` 与身份查询，共 10 条 SQL。
- `src/host/connection-worker.mjs:93` 起：探测与目录/维护共用串行队列。

受控验证确认一次探测执行 10 条 SQL，其中 8 条会话初始化。探测本身没有整个操作的统一期限，只有每条调用的超时；慢探测可阻塞其后目录请求，消耗 Host 15s 期限。

`startIdleCatalogProbe()` 的 catch 还会把任意探测异常标记为 degraded，而不仅是可确认的传输故障；这是恢复触发过宽的设计缺口，尚未用现场 Oracle 错误码证明用户正在命中此分支。

### 4. 测试连接与正式连接的验证负担不同

Worker 的 `testOnly` 调用 `probe({identity:false, temporal:false})`，只执行服务查询；正式连接默认执行完整探测与会话初始化，并异步预热查询池。因此“测试连接成功”不能排除正式初始化、目录预热或空闲探测的问题。测试也不应为成功而承诺所有后台目录工作均可在现有期限内完成。

## 修复顺序

1. 将字段补全预热与全量表详情拆开：后台只加载字段最小信息；DDL、存储、完整索引/约束按显式操作读取。类型列表、配置与类型版本按连接/schema 缓存，避免每表重复。
2. 区分 `initializeSession`、轻量 `ping`、身份校验；会话参数仅在新物理会话创建时设置。探测整体有期限，非传输类操作错误不直接驱动重连。
3. 为元数据提供整个请求的预算，余量不足时停止可选步骤并返回分项 unavailable；不能将多个 10s 调用串在一个无预算控制的 15s 请求里。前台请求优先于尚未派发的后台预热。
4. 目录任务超时先取消/隔离目录会话；只有驱动取消无法收敛或 Worker 失控时才终止整个 Worker。此时保留现有“未知写入不重放”和旧 generation 结果隔离。
5. 目录数据的失效应与 UI 显示分开：恢复时可保留上次目录快照和明确的恢复状态，后台更新不应清空整棵树制造持续加载感。
6. 增加有界诊断记录：连接 ID、operationId、generation、目录 kind、排队/执行耗时、最后失败分类、Worker 终止原因。不得记录密码、完整绑定值等秘密。

不建议单独加大 15s、关闭恢复或将旧结果绑定到新 generation；这些做法无法消除任务放大与故障扩散。

## 本轮验证

命令：`node --experimental-strip-types --test artifacts/oracle-refresh-diagnosis.test.mjs`

结果：3/3 PASS，日志 `artifacts/oracle-refresh-diagnosis.log`。

范围：真实 catalog/driver probe/SchemaCache/ConnectionService，受控传输、数据库回执和时钟。只新增诊断脚本、日志及本报告，未修改业务实现。

真实 Oracle Thin/Thick、用户现场的左树时序、安装版 Desktop：`NOT_RUN`。本轮没有业务改动，未重新执行完整 check/打包验收。
