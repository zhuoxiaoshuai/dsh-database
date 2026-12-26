# 数据源驱动层评审（src/host/data-sources + src/shared/data-sources + 相关 shared）

> 评审对象：MySQL / Oracle / OceanBase-Oracle / Redis / Kafka / Nacos 六个驱动，以及 host/shared 两层注册与抽象。结论基于逐文件 Read（真实 file:line）。

## 功能实现问题

- [🔴] Kafka 三个写动作未登记进 runtime.actions，运行期被网关拒绝 — 证据: `src/host/data-sources/kafka/execution.ts:32-34` + `src/host/data-sources/kafka/runtime.mjs:3-4` + `src/host/connection-service.ts:1667` → `execution.prepareText` 会产出 `kafka-create-partitions` / `kafka-delete-topic` / `kafka-create-acls` 三个 action，且 `kafka-worker.mjs:91-93` 明确实现了它们，但 `kafkaRuntime.actions` 数组只列到 `kafka-create-topic`/`kafka-set-group-offsets`，缺这三项。文本执行经 `#dispatch → #validateDispatch` 的 `getSourceRuntime(...).actions.includes(action)` 校验，命中即抛「请求与数据源类型不匹配」。影响：分区扩容、删除 Topic、创建 ACL 三条命令在 Host 层就永久失败（worker 根本收不到），是可达性死功能而非降级。

- [🔴] Nacos 连接指纹忽略 protocol / contextPath，导致不同端点被判为同一身份 — 证据: `src/shared/data-sources/nacos.ts:9-13` → `connectionExtras` 把 `protocol`(http/https)、`contextPath` 写入 settings，但 `connectionFingerprintSuffix: () => []` 返回空。`connectionFingerprint`(`src/shared/connection-input.ts:64-68`) 仅拼 dialect/host/port/username/database。影响：同一 host:port 上 `http` 与 `https`、或 `/nacos` 与 `/nacos-prod` 两个连接指纹完全相同，导入去重、`sameLogin`、目录持久缓存键相互串台，可能复用错误端点的会话/缓存。

- [🟡] Oracle / OceanBase 人工查询无字节级结果封顶，存在 worker OOM 风险 — 证据: `src/host/data-sources/oracle/driver.mjs:93-98,118-138`、`src/host/data-sources/oceanbase-oracle/driver.mjs:107-115` 对比 `src/host/data-sources/mysql/driver.mjs:13-21,169-184` → MySQL 人工读有 `MANUAL_READ_MAX_BYTES=8MiB` 流式截断与 `wireLimit`；Oracle `executeManual` 用 `Infinity` 行预算且 `appendRow` 永不 truncated、OceanBase `while(true) getRows(50)` 直接 `rows.push(...)` 无上限。影响：`select *` 大表 / 宽表在 Oracle/OB 人工通道会把整个结果集堆进内存，正是 MySQL 侧注释里专门规避的 `ERR_WORKER_OUT_OF_MEMORY`，方言间防护不对称。

- [🟡] Redis 集群 SCAN 游标以「主节点下标」编码，拓扑变化即丢进度并报错 — 证据: `src/host/data-sources/redis/index.mjs:175-181,187,191` → 集群游标形如 `index:cursor`，`clusterCursor` 在 `index >= masters.length` 时抛「SCAN 游标无效」。影响：翻页期间发生扩缩容/主从切换导致 masters 重排或数量下降时，已扫描进度作废并直接报错，而非安全回退；浏览器端连续 SCAN 的稳定性依赖集群拓扑不变。

- [🟡] Oracle 人工查询关闭服务端超时，仅靠 break() 中断 — 证据: `src/host/data-sources/oracle/driver.mjs:62` → `open(credentials, options.manual ? 0 : DRIVER_TIMEOUTS.query)`，manual 时 `callTimeout=0`（永不超时）；而 MySQL `openQuery` 主动设 `SET SESSION MAX_EXECUTION_TIME`(`driver.mjs:142-143`)。影响：Oracle 侧卡住的长查询没有兜底超时，必须显式取消；与 MySQL 行为不一致，弱网/锁等待下人工查询可能悬挂。

- [🟡] Nacos HTTPS 不支持自定义 CA，内网自签证书无法连接 — 证据: `src/host/data-sources/nacos/runtime.mjs:2`（`usesCustomCa: () => false`）+ `src/host/data-sources/nacos/http-client.mjs:9-12,27`（仅用 `getCACertificates('default'|'system')`）+ `src/shared/data-sources/nacos.ts:9-12`（connectionExtras 无 caPem）→ Redis 有 `tls/caPem` 链路，Nacos 完全没有。影响：私有化部署常见的自签/内部 CA 的 Nacos https 端点只能失败，且没有用户可操作路径，能力矩阵不一致。

- [🟡] Nacos YAML 自动格式化是按行启发式重排，块标量/锚点/多文档边界易改语义 — 证据: `src/shared/nacos-config-text.mjs:58-102` → `formatYamlText` 用 `indentWidth`+`depths` 手工重算缩进，靠 `yamlProtectedLines` 规避块标量/流式集合；但缩进推断仍基于文本前导空格，遇到混合制表符、复杂注释对齐、`?`/`-` 复合键、多文档 `---` 与锚点复用时会错排。影响：点“格式化”可能产出与原意不同（虽仍合法）的 YAML，写回 Nacos 即生效配置漂移；属于格式化路径的静默语义风险。

- [🟡] Oracle 资源/LOB 暂存目录与上传暂存共享 512MiB 全局配额、仅按 idle 回收 — 证据: `src/host/data-sources/oracle/resources.mjs:9,110-154,169` → `ORACLE_VALUE_LIMITS.file=256MiB`、`uploads=1GiB`，`beginUpload` 预留 `#reserved`、`sweep` 每 10s 按 `idle:300000` 清理；`close/reset` 仅在显式调用时清临时目录。影响：上传中途连接异常而未被 `close()` 触发 `reset()` 时，`dsh-oracle-*` 临时文件依赖 5 分钟 idle 扫描回收，多连接并发写大字段存在磁盘峰值与延迟释放。

- [🟢] Redis 命令参数长度校验的错误文案与实际阈值不符 — 证据: `src/host/data-sources/redis/index.mjs:126,131` → `value.length > 256` 抛「单次命令参数无效或超过 64 KiB」，256 指的是参数个数、65536 才是字节上限。影响：参数条数越界时提示误导，用户误以为内容过大。

- [🟢] Kafka 每次 peek 新建一次性消费组，长期堆积空组 — 证据: `src/host/data-sources/kafka/driver.mjs:360`（`dsh-peek-${randomUUID()}`）+ `group.mjs:5-9`（UI 仅过滤前缀隐藏）→ 读消息不删组，仅在前端列表隐藏。影响：Broker 端会累积大量空 `dsh-peek-*` 组元数据（尤其 Kafka 2.4+ 保留组），属运维侧污染，非功能错误。

## 架构设计问题

- [🔴] 驱动不存在统一抽象，三套并行的注册体系 — 证据: `src/host/data-sources/provider-registry.mjs:11,13-20,22` + `src/host/data-sources/sql-registry.mjs:6` + `src/host/data-sources/redis-registry.mjs:4` + `src/host/data-sources/modules.ts:12-36` → SQL/Redis 走 `createDataSourceRegistry`（内部按 `family` 硬分支 `if (family==='redis')... else`），Kafka/Nacos 完全不进该注册表，只有 `createHostModuleRegistry`（校验 runtime/connection/execution/explorer/knowledge）。新增数据源需同时改：shared descriptor(`types.ts`)+registry 白名单、host module、provider-registry 分支、worker-lane、connection-service 动作表。影响：扩展成本高、契约不一致（Redis 用 `driver.execute/scan/key`，SQL 用 `driver.runSelect/executeWrite`，Kafka 用自由 action），任何“通用驱动能力”都要写成 family 分支。

- [🟡] 方言能力被声明在两套并行结构，存在漂移风险 — 证据: shared `src/shared/data-sources/types.ts:49-64`（`supportsShowIndex/supportsColumnComment/inlineColumnComment/supportsQQuote/...`）vs host `src/host/data-sources/mysql/index.mjs:23` 与 `oracle/index.mjs:22`（`capabilities.showIndex/columnComment/showStatement`）。同一事实（是否支持 SHOW INDEX、列注释）在两处各写一遍。影响：改一处忘另一处会导致前端能力与 worker 实际不符；`provider-registry.mjs:23` 还要求 `showStatement=true` 时 `driver.executeShow` 必须存在，但 shared 侧无对应约束，校验与展示口径割裂。

- [🟡] 分页子句重复定义且文本不一致（FIRST vs NEXT） — 证据: `src/shared/data-sources/oracle.ts:30`（`FETCH FIRST ${limit} ROWS ONLY`）vs `src/host/data-sources/oracle/sql-shared.mjs:2`（`FETCH NEXT ${limit} ROWS ONLY`）；MySQL `mysql.ts:15` 与 `mysql/driver.mjs:71` 同样各写一遍 `LIMIT ... OFFSET`。影响：浏览器侧生成的分页 SQL 与驱动侧不同源，虽语义等价但属重复定义，后续改一处极易造成展示 SQL 与实际执行 SQL 不一致。

- [🟡] 方言能力探测无统一契约，各家各自实现 — 证据: MySQL 运行期探测缓存 `src/host/data-sources/mysql/catalog.mjs:9-10,69-98`（SHOW FULL TABLES / SHOW TABLE STATUS 懒探测）；Oracle 靠错误码判定虚拟列 `src/host/data-sources/oracle/catalog.mjs:86-97`；OceanBase 直接硬编码 `'unverified' AS extra` `src/host/data-sources/oceanbase-oracle/catalog-statement.mjs:13` 并放弃存储/定义详情 `catalog.mjs:36`。影响：同为“字典能力探测”，三种实现路径/降级语义不同，新增方言无法复用探测框架，能力位判断分散且不一致。

- [🟡] 连接身份/校验逻辑分散在 shared 描述符与 host 模块两处 — 证据: Oracle 目标校验同时存在于 `src/shared/data-sources/oracle.ts:15-17`（`validateConnectionTarget`）与 `src/host/data-sources/oracle/connection.mjs:16-20`（`validateTarget`），逻辑几乎逐字重复；指纹生成 shared 侧 `oracle.ts:25` 与 host 侧 `oracle/module.ts:11` 分走 `connectionFingerprint` 与 module 覆盖两条路。影响：host/shared 职责边界不清，浏览器校验与 Host 校验可能各自演进，安全规则（如 service/sid 正则）出现两份真值。

- [🟢] Redis 多库连接的客户端池生命周期与驱动解耦不彻底 — 证据: `src/host/data-sources/redis/clients.mjs:4-154` 自行实现槽位/租约/epoch 回收，但 `provider.driver.open/close`(`index.mjs:691`) 只是裸 open/close，池策略硬编码在 host 侧 maxExtras 逻辑里。影响：池的容量与回收策略无法随驱动族变化复用，属驱动相关但写在通用池中的耦合逻辑。

## 冗余(代码/设计/校验)

- [🔴] OceanBase-Oracle 目录字典 SQL 与 Oracle 近乎复制 — 证据: `src/host/data-sources/oracle/catalog-statement.mjs:8-13` vs `src/host/data-sources/oceanbase-oracle/catalog-statement.mjs:10,13` → 两处都手写 `all_objects` 列表查询、`all_tab_columns` 列查询、`all_col_comments` 连接、`OFFSET/FETCH NEXT 101/501` 结构，仅 OceanBase 少了 `all_tables.num_rows/tablespace/created` 等统计列并把 extra 固定为 `'unverified'`。影响：Oracle 字典列名/上限一旦调整需两处同步改，极易漏改造成 OB 目录字段缺失或 SQL 漂移。

- [🔴] OceanBase-Oracle `catalog.read` 重复实现 Oracle 已抽象的预算/可选详情/归一化骨架 — 证据: `src/host/data-sources/oracle/catalog.mjs:20-67`（`remaining/optional/reusable/query` + `normalizeIndexes/Constraints/resolvePrimaryKeys`）vs `src/host/data-sources/oceanbase-oracle/catalog.mjs:8-46`（又写一遍 `optional`、`query` 行→对象映射、`normalizeIndexes/Constraints`、索引/约束同构 SQL）。影响：同一“字典读取+预算+归一化”模式两份实现，OB 版缺缓存/缺虚拟列探测但逻辑形状一致，属复制粘贴式方言差异，维护面翻倍。

- [🟡] 值编码/对象树遍历在 Oracle 侧存在三份近似实现 — 证据: `src/host/data-sources/oracle/values.mjs:96-110`（`encodeOracleScalar` 的嵌套 `encode`）、`values.mjs:215-237`（`oracleObjectParts` 生成器）、`src/host/data-sources/oracle/resources.mjs:26-40`（`encode` 内 `visit`）→ 都各自处理 `Uint8Array→hex`、`isCollection→$collection`、`getData→$lob`、Date 抛错、深度>12 限制。影响：对象/LOB 的展示编码规则三处各写，改一处（如新增 `$bfile` 表达）易造成预览、对象详情、大字段读取三条路径输出不一致。

- [🟡] systemSchemas 常量在 MySQL 与 Oracle 描述符中逐字重复且语义错位 — 证据: `src/shared/data-sources/mysql.ts:4` 与 `src/shared/data-sources/oracle.ts:4` 是同一行 `'mysql','information_schema','performance_schema','sys','sysaux','system','xdb','outln'` → Oracle 的“系统 schema”却包含 `mysql`/`information_schema` 等 MySQL 专有名。影响：既重复又用错集合（Oracle 真实系统用户是 SYS/SYSTEM/OUTLN/XDB 但 `SYSTEM` 大写、无 mysql 系），`pickDefaultSchema` 的系统库排除判定在 Oracle 上不可靠。

- [🟡] 注释/语句切分存在多份并行实现 — 证据: `src/shared/sql-lex.ts:21-58,114-120`（方言感知 `skipRegion/splitStatements`）、`src/shared/sql-text.ts:32-39`（`stripLeadingComments` 正则）、`src/host/data-sources/mysql/policy.mjs:18`（又一套 `regions` 正则识别 `/*!` 版本注释）、`src/host/data-sources/oceanbase-oracle/session.mjs`/`policy.mjs` 复用 oracle policy 但仍叠加 `stripLeadingComments`。影响：至少三种“跳注释/字符串”的实现，注释边界判定不统一，存在 `/*!...*/`、q-quote、`#` 处理在某一处遗漏导致授权判定/语句定位偏差的隐患。

- [🟡] MySQL 维护“SHOW 降级”判定与 catalog 降级判定分文件重复 — 证据: `src/host/data-sources/mysql/transient.mjs:81-89`（`canFallbackToShow`）被 `catalog.mjs:207` 与 `maintenance.mjs:31` 分别调用，但 catalog 内另有自己的 `PERMISSION/cancelled` 早退分支 `catalog.mjs:131,143,167` 与 `maintenance.mjs:51-53`。影响：降级/熔断判定逻辑分散在 transient 与两处调用点，错误码分类改动需在多处对齐。

- [🟢] `.ts`/`.mjs` 同名成对（构建边界）但存在可漂移的类型镜像 — 证据: `src/shared/primary-keys.ts:1`、`limits.ts`、`connection-permission.ts` 是纯 re-export facade（合理）；但 `src/shared/maintenance-capability.ts:10-30` 手抄了一份与 `maintenance-capability.mjs:1-5` 运行时对象结构对应的类型，`unavailableMaintenanceCapability` 的字段在 .ts 类型与 .mjs 工厂各写一遍。影响：facade 本身没问题，但 maintenance 这类“类型与运行时对象双写”若字段增删不同步会出现类型宣称与实际返回不一致（无编译期约束 .mjs）。

- [🟢] OceanBase 与 Oracle 的 recovery 判定各自维护一份错误码正则 — 证据: `src/host/data-sources/oracle/index.mjs:8-17`（`NJS-/DPI-/ORA-03113` 等）vs `src/host/data-sources/oceanbase-oracle/index.mjs:7,12-13`（`OB_BRIDGE_CLOSED`/`/^08/` sqlState）vs `src/host/connection-failure.mjs:10-17`（第三套同类网络/认证分类）。影响：连接中断/超时分类在 3 处重复且用不同信号（driver error code vs SQLState vs 文本正则），同一故障在三层的 fatal/降级判定可能不一致。
