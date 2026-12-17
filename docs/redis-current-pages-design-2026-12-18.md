# Redis 当前页面增强设计方案（不新增页面）

日期：2026-12-18
状态：方案待确认（先方案后实施）

## 1. 目标与边界

只优化现有页面和现有数据通道，不新增顶层页签、独立路由或新页面：

- Redis 对象首页（现有「对象 / 查询」内部切换，`src/client/redis/workspace.tsx` 的 `RedisObjectListTab`）
- Key 总览（左侧 Key 树 + 右侧 Key 详情，`src/client/redis/overview.tsx`）
- 命令台页签（复用的 `CommandQueryTab`，Redis 配置在 `src/client/redis/workspace.tsx`）
- 连接级 AI 页签（本次不改，不接入前端确认弹窗之外的逻辑）

约束：

- 所有字段和功能必须能对应到真实 Redis 命令或当前代码已有数据；拿不到的数据不显示、不推算成“实时指标”。
- 优先客户端展示/交互优化；确实要新增宿主只读能力时，在方案中单独标明，不默认已有。
- 不把当前命令台当成能维持长连接的终端：`redis-worker.mjs` 的 `redis-command` 每次执行都会新开并关闭独立连接；`completion.ts` 的 `SESSION_COMMANDS` 已明确提示事务、`WATCH`、订阅类命令的会话状态不会跨命令保留。

## 2. 现状基线（已核实）

| 入口 | 当前已有能力 | 现有边界 |
| --- | --- | --- |
| Key 树 | `redis-scan` 分页（COUNT=500）、加载更多/全部、Key 搜索、按冒号分组、目录自动展开、类型图标、类型筛选、多选批量操作（删除/设 TTL/设为永久/复制名称，上限 200） | Key 类型来自 SCAN `withTypes` 的 `TYPE` 结果；`TYPE` 本身无法区分 Bitmap/HyperLogLog/Geo（Redis 返回 `string`/`zset` 或模块类型） |
| Key 详情 | `redis-key` 的 `read` 返回 `keyType`、`ttl`、`meta`（内存、编码、空闲时间）；String/JSON/Hex/Binary/Bit、Hash/List/Set/ZSet/Geo/TimeSeries 表格、Stream、Bitmap、HyperLogLog/Bloom 卡片视图；TTL 本地倒计时；Hash 字段 TTL 修改/清除 | 元信息只在读取时取一次；TTL 到期不自动刷新；Hash 字段 TTL 清除依赖把 TTL 改为空或 `-1`，界面上没有显式说明 |
| 命令台 | Redis 命令编辑器；`redis-metadata` 提供 COMMAND DOCS/INFO 并用于补全提示；执行经 `redis-command` 返回 `RedisValue`；本页历史上限 30 条；保存查询复用「查询」列表页 | 结果统一按通用 `RedisValueView` 展示，`INFO` / `SLOWLOG` / `CLIENT LIST` 是一整块文本或嵌套数组；无法按命令做结构化展示 |
| 查询页 | Redis 对象首页内部已有「对象 / 查询」切换，查询列表打开后进入命令台页签 | 不存在服务器观测、Pub/Sub、拓扑等页面 |
| 宿主接口 | 仅 `redis-command`、`redis-scan`、`redis-key-suggest`、`redis-key`、`redis-metadata`；连接握手提供版本与各库 Key 数 | 没有 `redis-info` 等常驻观测读取 action；未实现长连接订阅或后台采样任务 |

## 3. 明确不能放进当前页面的能力

以下能力不在本轮“优化现有页面”范围内，避免用假 UI 或误导性文案冒充：

1. **Pub/Sub 订阅**：需要长期保持一条订阅连接并持续推送消息；当前命令台每条命令独立连接，`SUBSCRIBE` 无法维持。要做必须新增宿主长连接能力与消息流视图（未来独立页面/面板）。
2. **持续监控与趋势曲线**：QPS、内存、命中率随时间变化需要定时采样和时间序列存储；本轮最多做手动刷新的命令快照，不做后台轮询。
3. **全库大 Key 排行/前缀全量统计**：需要对全部 Key 逐个执行 `MEMORY USAGE` 或全量 SCAN，代价高且可能长时间占用连接；本轮不把“已加载 Key 统计”伪装成全库结果。
4. **集群拓扑图、自动故障转移操作**：需要聚合多节点数据与持续刷新；本轮只允许在命令台查看 `CLUSTER NODES` / `CLUSTER SLOTS` 的真实返回，不生成“实时拓扑页”。

## 4. 方案设计

### 4.1 命令台：结果结构化渲染（客户端，无宿主改动）

目标：让 `INFO`、`SLOWLOG GET`、`CLIENT LIST`、`CLUSTER NODES` 这类高频诊断命令在现有命令台结果区直接可读，替代挤在一行里的原始文本。

- 命令文本来源：`CommandQueryTab` 已有 `run(text)` 与 `queryText`，给 `CommandResultProps` 增加可选 `command?: string` 并把本次执行的命令传下去；AI 页签不依赖它，保持原样。
- `RedisResultView` 按 command 选择解析器，解析失败或返回结构不符时无条件回退到现有 `RedisValueView`：
  - `INFO [section]`：按 `# Section` 分组，输出键值表；内存命中率只基于返回中的 `keyspace_hits/(keyspace_hits+keyspace_misses)` 计算，缺失时不显示。
  - `SLOWLOG GET [n]`：把 `[id, timestamp, duration, args...]` 数组渲染成表格（ID、时间、耗时、命令），数组结构不符则回退。
  - `CLIENT LIST`：按行解析 `key=value` 为表格，缺字段的行保留原文。
  - `CLUSTER NODES` / `CLUSTER SLOTS`：仅按 Redis 返回文本/数组转表格或原始块展示；连接模式不是集群时不做特殊文案。
- 这是“手动执行一次得到的快照”，不新增轮询、不注入自动刷新、不改变 `redis-command` 独立连接语义。
- 现有 `redis-metadata` 已含命令 summary/usage/arguments，编辑区下方 hint 已有用法提示；本次不复制一套帮助系统，避免与现有提示重复。

### 4.2 对象首页：类型筛选校准 + 已加载统计（客户端）

**类型筛选校准（修正现有不准确选项）：**

- 当前筛选选项包含 Bitmap、HyperLogLog、Geo，但列表 `keyTypes` 来自 `TYPE`：
  - Bitmap / HyperLogLog 在 Redis 中是 `string`；
  - Geo 在 Redis 中是 `zset`；
  - 仅模块类型（如 `ReJSON-RL`、`TSDB-TYPE`、`Mbbloom--`）能通过 `TYPE` 识别。
- 因此筛选选项只保留 `TYPE` 可稳定识别的族：String、Hash、List、Set、ZSet、Stream、JSON、TimeSeries、Bloom、其他；不再提供 Bitmap/HyperLogLog/Geo 三个必然误导的筛选项，也不通过额外命令猜类型。
- 类型图标逻辑保持不变：图标仍只由已拿到的 `TYPE` 决定；详情页点击「Bit」后才按值识别 Bitmap/HyperLogLog，这是现有真实行为，不在列表里伪造。

**已加载 Key 统计（放在对象首页内，不新增路由/面板页）：**

- 在 Key 树标题/底栏附近提供可展开的紧凑统计区；数据只来自当前已加载的 `names` 与 `keyTypes`，不发起新请求：
  - 已加载数量、当前是否 `未扫完`；
  - 按 `TYPE` 族的数量分布；
  - 按第一段前缀（`:` 之前）的 Top N 数量。
- 文案明确标注「基于已加载 N 个 Key」；`paged.nextCursor` 存在时同时显示「未扫完」，避免被误读成全库统计。
- 不显示全库内存排行：当前列表只有每个 Key 的类型，没有全量 `MEMORY USAGE` 数据。

### 4.3 Key 详情与批量操作收尾（客户端，无宿主改动）

- **TTL 到期后的刷新入口**：现有倒计时到 0 后显示「已过期」但按钮仍只是打开 TTL 编辑；改为按钮/紧邻操作提供「已过期 · 刷新」语义，点击调用现有 `read` 重新读取真实 TTL，不自动请求。
- **Hash 字段 TTL 清除提示**：行内编辑表单中把 TTL 输入提示写清「留空或 -1 = 设为永久（需 Redis 7.4+）」；提交仍走现有 `hashFieldTtlChange` → `hset` 的 `persistTtl` / `hpersist`，错误文案沿用现有翻译。仅在字段当前有 TTL 时提示可清除，避免误导无 TTL 字段。
- **批量操作进度与“停止后续”**：当前批量顺序调用 `redisKey`，没有进度提示。增加「正在处理 x/N」状态；提供「停止后续」仅阻止尚未开始的 Key，**不中断正在进行的单 Key 写请求**（宿主对中断的写操作会判定结果未知，不能冒险假装取消成功）。失败项继续保留勾选和现有汇总提示。

### 4.4 可选阶段 2：对象首页「服务器概览条」（需宿主只读扩展）

如果希望打开对象首页就能看到服务器概况，而不是手动在命令台执行 `INFO ALL`，可在现有对象首页顶部加一条可折叠的概览条；这是对当前页面的优化，不是新页面，但需要先补一个只读 action：

- 宿主新增 `redis-info`（或等价的只读结构化读取）：
  - 走共享读客户端（与 `redis-scan` / `redis-key read` 同一读路径，不新开每命令连接）；
  - 在 `redis-request.ts` 的白名单、`redis-worker.mjs` 分支、`redis.runtime.mjs` 的 `readOnly` 列表和 `connection-api.ts` 的 `redisNative` 路由同步登记；
  - 服务端执行 `INFO ALL`（失败时按可用的 `INFO server/keyspace` 降级），只解析并返回确定存在的字段子集：`redis_version`、`used_memory`、`used_memory_peak`、`mem_fragmentation_ratio`、`connected_clients`、`instantaneous_ops_per_sec`、`keyspace_hits`/`keyspace_misses`、`role`、`connected_slaves`、`rdb_last_bgsave_status`、`aof_enabled`。
  - 任何字段缺失就省略，不填 0 或猜测值；集群模式下明确标注「当前连接节点」，不合并所有节点。
- 前端：现有对象首页顶部（`RedisOverview` 上方/内部）展示版本、内存、连接数、命中率、角色/从节点等只读字段；提供手动「刷新」按钮，不自动轮询。
- 这一阶段不做曲线图、不做历史趋势、不做自动告警。

## 5. 改动面

| 项目 | 文件 | 是否改宿主 |
| --- | --- | --- |
| 命令台结果结构化 | `src/client/redis/result.tsx`、`src/client/workspace/source/source-workspace.tsx`（可选 `command` 透传）、新增解析纯函数模块及测试 | 否 |
| 类型筛选校准 | `src/client/redis/overview.tsx`、`src/client/redis/type-model.ts`、相关测试 | 否 |
| 已加载统计 | `src/client/redis/overview.tsx`、`style.css`、统计纯函数测试 | 否 |
| TTL 到期刷新、Hash TTL 提示、批量进度/停止后续 | `src/client/redis/key-toolbar.tsx`、`overview.tsx`、`key-table.tsx`（如需要）、`style.css` | 否 |
| 服务器概览条（阶段 2） | `src/host/data-sources/redis/index.mjs`、`src/host/redis-request.ts`、`src/host/redis-worker.mjs`、`src/host/data-sources/redis/runtime.mjs`、`src/host/connection-api.ts`、`RedisOverview` | 是，仅只读 action |

## 6. 分期建议

- **阶段 A（建议先做）**：4.1 命令台结果结构化 + 4.2 类型筛选校准/已加载统计 + 4.3 Key 详情/批量收尾。全部可在客户端完成，无宿主协议变更，不新增页面。
- **阶段 B（可选）**：4.4 对象首页服务器概览条，需要新增只读 `redis-info` action 并补宿主测试。
- **明确后置**：Pub/Sub、持续监控曲线、全库大 Key 扫描、集群拓扑页、Stream 消费组监控。它们要么需要长连接/后台任务，要么需要独立页面承载，不塞进现有页面冒充已支持。

## 7. 验证计划

- 纯函数单测：INFO/SLOWLOG/CLIENT LIST 解析与回退、已加载统计、类型筛选匹配、批量停止后续逻辑。
- 现有 Redis 定向测试：`test/redis.test.mjs`、`test/redis-key-tree.test.mjs`、`test/redis-key-view.test.mjs`、`test/redis-key-type-icons.test.mjs`、`test/redis-danger.test.mjs`。
- 构建：`npm run typecheck`、`npm run style:build`、`npm run style:build:check`、`npm run build`。
- 实机：临时 Redis 7.4 容器执行 `INFO ALL`、`SLOWLOG GET 10`、`CLIENT LIST` 验证结构化展示；Key 详情验证 TTL 到期刷新与 Hash TTL 清除；测试后清理临时容器与脚本。