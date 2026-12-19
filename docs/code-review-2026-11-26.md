# dsh-database 代码评审报告 — 2026-11-26

> 评审范围：功能实现正确性、架构设计、代码/设计/校验冗余。只读评审，未改动任何代码。
> 方法：5 路并行深查（Host 核心 / 数据源驱动 / SQL 模板子系统 / Client 前端 / shared 与跨层冗余），逐文件 Read，结论均带真实 `file:line`。
> 分块明细：`docs/review-parts/01-host.md`、`02-drivers.md`、`03-sql-template.md`、`04-client.md`、`05-shared.md`。

## 总体判断

这是一个**工程质量相当高**的库：worker 线程模型、连接生命周期、退避/复活、并发槽位、dispose/回滚、认证准入（遵循 AGENTS.md 的 `admit` 约定）、可编辑网格脏数据回滚等都处理得相当细致，未发现成片的低级缺陷。问题集中在三类：

1. **少数真实功能 bug**（最重的是 Kafka 三条写动作可达性死功能、SQL 模板库自锁、并发丢更新）。
2. **架构债以“上帝文件/上帝组件”为主**——connection-service(2108)、sql-template-store(1546)、schema-cache(791)、sql-workspace-tab(908) 单点承载过多职责。
3. **“同一事实多处独立维护”的冗余**——驱动抽象三套并行、动作清单三处漂移、`.ts/.mjs` 桥接约定只覆盖 4/12、网格编辑/并发读/归一化各有复制粘贴。

体量（实测）：src 638 文件 / 45,557 行；client 460、host 140、shared 46。

## 零、必须优先修复（🔴 汇总）

| # | 类型 | 问题 | 证据 |
| --- | --- | --- | --- |
| 1 | 功能 | Kafka `kafka-create-partitions / kafka-delete-topic / kafka-create-acls` 三条写命令被 Host 网关永久拒绝（死功能） | `kafka/runtime.mjs:3-4` 的 `actions` 缺这三项，而 `kafka/execution.ts:32-34` 会产出、`kafka-worker.mjs:91-93` 已实现 |
| 2 | 功能 | `sql-template-store` `ingestUnpublished` 无容量上限校验，可把库写超 `MAX_TEMPLATES`，下次 `ensure()` 抛“无法读取”→ 整个知识库里所有模板/命令不可用（库自锁） | `sql-template-store.ts:765-779` + `:1297` vs 加载期 `:1295-1312` |
| 3 | 功能 | `merge()` 在 `await` 后用陈旧快照 `#commit`，丢并发 `#enrich`/publish 更新（`publish` 有此防护、`merge` 漏） | `sql-template-store.ts:928 → 966 → 1004`，对照 `publish:815` |
| 4 | 功能 | Nacos 连接指纹忽略 `protocol/contextPath`，同 host:port 的 http/https、不同 contextPath 被判同一身份 → 去重/缓存/复用端点串台 | `shared/data-sources/nacos.ts:9-13`（`connectionFingerprintSuffix:()=>[]`）+ `shared/connection-input.ts:64-68` |
| 5 | 架构 | 无统一驱动抽象，三套并行注册体系，新增数据源需改 5+ 处且契约不一致 | `provider-registry.mjs:11-22` + `sql-registry.mjs:6` + `redis-registry.mjs:4` + `modules.ts:12-36` |
| 6 | 架构 | 四个“上帝文件/组件”：`connection-service.ts:1-2108`、`sql-template-store.ts:346`、`schema-cache.ts:92-791`、`sql-workspace-tab.tsx:79-165` | 见对应分块 |
| 7 | 冗余 | Kafka“写动作”语义三处独立清单且已漂移（worker-lane 漏 3 个写动作判为 light） | `worker-lane.ts:10-22` vs `kafka-worker.mjs:11-12` vs `shared/kafka-command.mjs isKafkaWrite` |
| 8 | 冗余 | OceanBase-Oracle 目录字典 SQL / catalog.read 与 Oracle 近乎复制 | `oracle/catalog-statement.mjs:8-13` vs `oceanbase-oracle/catalog-statement.mjs:10-13`；`oracle/catalog.mjs:20-67` vs `oceanbase-oracle/catalog.mjs:8-46` |
| 9 | 冗余 | 网格右键“编辑/设 NULL/空串”整块在两页逐字复制；维护/capability 校验三处重复 | `object-workspace.tsx:472-481` vs `sql-workspace-tab.tsx:850-860`；`use-query-maintenance.ts:42-61` vs `object-workspace.tsx:282-319` |
| 10 | 架构 | `.mjs 实现 + .ts 类型化 re-export` 桥接约定只覆盖 4/约12 个跨端模块，其余 client 直接 `import '...mjs'`（类型边界/打包清单不一致） | 有 shim 的仅 `limits/primary-keys/connection-permission/maintenance-capability`；裸 `.mjs` 导入见 `client/kafka/builder-model.ts:1` 等 |

## 一、功能实现问题

### 高危
- 见上表 #1–#4（Kafka 死功能、SQL 模板库自锁、merge 丢更新、Nacos 指纹串台）。

### 中危（🟡）
- 长密码(>4096)被静默置空而非报错，连接失败信息误导 — `connection-input.ts:20`。
- 错误分类靠中文 `message` 正则反推，文案一改即改变离线/重试判定 — `connection-errors.ts:52-65`（应与 host `connection-failure.mjs` 统一为结构化 code 贯穿）。
- Oracle/OceanBase 人工查询无字节封顶（MySQL 有 8MiB 流式截断），`select *` 大表可致 worker OOM — `oracle/driver.mjs:93-98,118-138`、`oceanbase-oracle/driver.mjs:107-115` vs `mysql/driver.mjs:13-21,169-184`。
- Oracle 人工查询关闭服务端超时(`callTimeout=0`)，仅靠 break() — `oracle/driver.mjs:62`。
- Redis 集群 SCAN 游标以“主节点下标”编码，扩缩容/主从切换即作废报错，无安全回退 — `redis/index.mjs:175-191`。
- Nacos https 不支持自定义 CA，内网自签端点无法连接（Redis 有 tls/caPem，能力矩阵不一致）— `nacos/runtime.mjs:2` + `http-client.mjs:9-27`。
- Nacos YAML 自动格式化按行启发式重排，块标量/锚点/多文档可能改语义 — `nacos-config-text.mjs:58-102`。
- SQL 模板：单条脏记录拖垮整库 `ensure()`，无逐条降级 — `sql-template-store.ts:1295-1312`；多进程无文件锁 last-writer-wins — `:1342-1357`+`json-file.ts:31-32`；每次加载重算 fingerprint，解析规则升级使历史分组漂移 — `:1534-1543`。
- 客户端：god-component 闭包/空依赖 effect 多处（见分块 04）——数据网格全表 DOM 测量卡顿 `data-grid.tsx:275-299`、cell-detail 自动续读可能请求风暴 `cell-detail-viewer.tsx:122-163`、`ai-executions` 详情随整个 items 重拉 `ai-executions.tsx:167-174`、渲染期改 ref/Map 副作用 `workbench-shell.tsx:228-234`。

### 低危/运维（🟢）
- Redis 参数条数越界错误文案写“超过 64KiB”误导 — `redis/index.mjs:126,131`。
- Kafka 每次 peek 建一次性消费组长期堆积空组 — `kafka/driver.mjs:360`。
- Oracle LOB/上传暂存共享配额、异常路径靠 5 分钟 idle 回收，磁盘峰值/延迟释放 — `oracle/resources.mjs:9,110-154`。

## 二、架构设计问题

- **上帝文件/组件（核心债务）**：`connection-service.ts`(2108，连接生命周期+载体池+RPC+资源状态机+退避+三槽+dispose 一类全包)、`sql-template-store.ts`(1546，模板 CRUD+命令经验 CRUD+整理+合并+IO+清洗 混池 `MAX_TEMPLATES`)、`schema-cache.ts`(791，多泵多 Map)、`sql-workspace-tab.tsx`(908，~40 state/ref/effect)。
- **驱动层无单一抽象**：SQL 与 Redis 走 `createDataSourceRegistry`（内部按 family 硬分支），Kafka/Nacos 完全独立，任何通用能力都要写成 family 分支（#5）。
- **方言能力位双写**：shared `types.ts:49-64` vs host `mysql/index.mjs:23`/`oracle/index.mjs:22`，同一事实两份、校验口径割裂。
- **连接身份/校验分散**：Oracle 目标校验 `shared/data-sources/oracle.ts:15-17` 与 `host/.../oracle/connection.mjs:16-20` 逐字重复。
- **客户端结构**：网格编辑能力三套实现（#9）；`SqlWorkspaceTab` props 30+ 字段穿透 `sql-workspace-tab.tsx:40-78`；`workbench-shell` 用可变 ref-Map 模拟注册表 `:219-234`；`grid-copy` 用 `cloneElement` 注入网格 props（类型不受保护）`:296`；样式 `manifest.json` 区间所有权使 CSS 层叠顺序脆弱。
- **密集单行损可审性**：`connection-service.ts:1880,1912,2010,2069` 等核心路径一行串多步。
- 正面：`shared` 平台中立良好、`completion/engine.ts` 纯函数分层清晰、`sql-knowledge` 传输与存储解耦、worker IPC 已较好下沉 `source-runtime.mjs`、register.ts 的 timer/监听清理与 dispose 严谨。

## 三、冗余（代码 / 设计 / 校验）

- **同名 `.ts/.mjs` 对结论**：`limits`、`primary-keys`、`connection-permission`、`maintenance-capability` 4 对均为“真实现只在 `.mjs`、`.ts` 做类型 re-export 的有意桥接”，**不是代码重复**；问题在覆盖率不一致（#10）+ `maintenance-capability` 类型与运行时工厂字段双写无编译约束。
- **Kafka 写动作清单三处独立、已漂移**（#7）。
- **分页子句/`LIMIT`/`FETCH` 文本两侧各写**且措辞不同（FIRST vs NEXT）— `shared/data-sources/oracle.ts:30` vs `oracle/sql-shared.mjs:2`。
- **`systemSchemas` 在 mysql.ts 与 oracle.ts 逐字重复且 Oracle 用错集合**（含 `mysql/information_schema`）— `shared/data-sources/mysql.ts:4`、`oracle.ts:4`。
- **`splitStatements`/注释字符串扫描多源并行**：真实现 `sql-lex.ts` + 多处 re-export + 方言 `policy.mjs` + 客户端 `completion/engine.ts:412-455` 另写一套；normalizer/sql-experience/completion 三处各扫注释 region。
- **精确匹配/相似度阈值分散**：0.35/0.49/0.97/0.99/1.0 各处定义无集中常量；exact 判据在 `sql-template-similarity.ts:102-106` 与 store `:1407-1411` 各写一遍。
- **重复归一/重复扫描**：`#enrich` 对同 SQL 跑两遍 canonical（`:1443-1444`）；`preview` 跑两遍 `similarTemplates`（`:664,666`）；血缘/可见集多处 O(n²) 全表扫描（库近 500 条叠加可感）。
- **客户端样板重复**：N 路并发 worker 队列三处手写（nacos:248-261、kafka:88-98/322-331）；`memo+useLiveCallbacks` 包装五处同形；`rowKey` 两页各包同名 wrapper；`ai-executions` 过滤逻辑两层各算。
- **值编码三份近似实现**（Oracle）：`values.mjs:96-110/215-237` + `resources.mjs:26-40`。
- **连接中断分类三套**：`oracle/index.mjs:8-17`、`oceanbase-oracle/index.mjs:7-13`、`connection-failure.mjs:10-17` 用不同信号，fatal/降级判定可能不一致。
- 正面：四 worker 公共 IPC 已下沉 `source-runtime.mjs`；redis/kafka/nacos overview 视图之间未发现成段复制粘贴。

## 四、建议处理顺序

1. 立即修 #1 Kafka 动作白名单（补 `kafka-create-partitions/delete-topic/create-acls` 进 `runtime.mjs`），顺带把写动作语义收敛到 `isKafkaWrite` 单一来源（解 #7）。
2. 修 SQL 模板库 #2/#3（`ingestUnpublished` 加容量校验 + `merge` await 后重克隆/提交前比对）。
3. 修 #4 Nacos 指纹 + 统一连接指纹字段来源。
4. 中期还架构债：先拆最大的 `connection-service` 与 `sql-template-store`，驱动层引入统一 descriptor/registry。
5. 冗余治理：`.ts/.mjs` 桥接约定统一；`systemSchemas`/分页子句/能力位去重；抽 `GridEditMenu`/`runBounded`/`withLiveMemo` 共享件。
