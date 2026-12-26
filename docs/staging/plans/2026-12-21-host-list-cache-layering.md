# Host 原始列表缓存分层评估（2026-12-21）

> 性质：方案评估，不实施代码改动。对应计划 Phase 5 / 审计项 A-1。
> 现状依据：`src/host/catalog-cache.ts`、`src/host/connection-catalog-gateway.ts`、各方言 `catalog.mjs`。

## 一、现状问题

- Host `CatalogCache.catalogCacheKey` 由 `[connectionId, generation, input]` 组成，`input` 包含 `offset`、`search` 等分页/搜索字段，因此翻页或搜索会形成不同 key。
- 方言侧只有 MySQL / OceanBase MySQL、Oracle、OceanBase Oracle 有连接级原始列表缓存；PostgreSQL / SQL Server / SQLite 每次翻页或搜索都会重新打库。
- Host 磁盘持久缓存 `persistKey` 已排除 `search`，但仍保留 `offset` 等输入差异；同一列表不同页会各占一条缓存。
- Host 缓存 TTL 60 秒；MySQL 表列表已在本轮改为 60 秒 TTL，并支持显式 `refresh` 立即失效。

## 二、候选方案比较

| 维度 | 方案 A：Host 增加原始列表缓存 | 方案 B：方言级缓存统一用 `createConnectionMemo` | 方案 C：只优化 Host key，去掉分页/搜索字段 |
| --- | --- | --- | --- |
| 做法 | Host 按 `(connection, schema, kind)` 缓存完整原始列表，方言声明是否返回完整列表；Oracle / OB Oracle 维持服务端分页不接入 | 各方言在 `read()` 内缓存原始列表/探测结果；Host 继续只缓存最终分页结果 | Host key 忽略 `offset` / `search`，直接复用已有结果 |
| 翻页/搜索打库 | 支持的方言可避免重复打库；不含方言实现差异 | PG / SQL Server / SQLite 接入后可避免重复打库；Oracle / OB Oracle 维持服务端分页 | 表面减少 key，实际会返回错误页或把服务端分页结果错当全量 |
| 服务端分页方言 | 需要按方言能力声明分流，Host 需要理解“是否完整列表”与分页语义 | 方言自行决定缓存粒度，Host 不感知分页方式 | 会破坏 Oracle / OB Oracle 服务端分页，返回错误数据 |
| 失效边界 | Host 需维护进程级弱引用/连接生命周期与 DDL 维护失效，跨 Worker 一致性复杂 | WeakMap 绑定连接对象，重连自然失效；显式 `refresh`、DDL 维护后可即时失效 | 失效路径与现有 Host 缓存相同，但语义错误 |
| 改造范围 | 大：Host 接口、方言能力声明、缓存持久化均需变更 | 中：方言接入公共 `createConnectionMemo`；本轮已为 MySQL / Oracle / OB Oracle 落地 | 小但不正确 |
| 风险 | 高：缓存层级上移后，外部 DDL 与长连接陈旧窗口变大；持久化格式需重新约定 | 低：本轮验证过的工具与 TTL/refresh 语义，按方言逐个接入 | 高：数据错页、对象树显示不完整 |
| 结论 | 后续可评估，不推荐作为第一步 | **推荐优先落地** | 不推荐 |

## 三、建议路线

1. **优先采用方案 B**：PostgreSQL / SQL Server / SQLite 的列表与能力探测接入公共 `createConnectionMemo`（TTL 与 Host 60 秒对齐，显式 `refresh` 立即失效），逐步消除翻页/搜索重复打库。
2. **暂缓方案 A**：只有在方言级缓存仍不足、且需要跨方言统一原始列表现存时，再评估 Host 原始列表缓存；届时必须先定义方言“完整列表”声明、服务端分页排除规则、DDL 维护失效回执与持久化格式升级。
3. **不采用方案 C**：忽略 `offset` / `search` 会让 Host 命中错误页；Host 的 60 秒结果缓存继续保留在最终请求结果层。

## 四、后续落地检查项

- 方言缓存 key 必须包含 schema / 对象标识，连接对象作为 WeakMap key，不得使用 connectionId 全局字符串。
- 显式 `refresh` 与结构维护完成后必须立即失效；失败结果不得写入缓存。
- 接入后用假连接单测覆盖 TTL、refresh、连接隔离，并跑 `test:package-closure`。
- 真实库验收按方言脚本执行；无实例时记录 `NOT_RUN`，不得把单测通过当作实连通过。