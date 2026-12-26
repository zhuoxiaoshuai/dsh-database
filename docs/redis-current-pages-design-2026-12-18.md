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

- 命令文本来源与一致性：`CommandQueryTab` 已有 `run(text)` 与 `queryText`，给 `CommandResultProps` 增加可选 `command?: string`；`DefaultManualQuery` 增加 `resultCommand`，只在某次结果被接受时与结果一起更新。`useTabMemory` 当前只保存 `{ executionId, generation }`，需要一并保存本次命令文本；从执行记录恢复结果时只使用保存的命令，不能拿当前编辑器里的草稿去猜（用户可能已经改了命令）。命令缺失或不一致时回退通用渲染。
- 只解析“确实是该命令且结果完整”的返回：命令取首个非空 token（大小写不敏感，`SLOWLOG GET` / `CLIENT LIST` / `CLUSTER NODES` / `CLUSTER SLOTS` 同时看子命令）；遇到 `truncated === true`、二进制或错误结果不结构化，继续走原样展示并保留“已截断”提示，避免从半截文本里解析出错误表格。
- `RedisResultView` 按 command 选择解析器，解析失败或返回结构不符时无条件回退到现有 `RedisValueView`：
  - `INFO [section]`：按 `# Section` 分组，输出键值表；内存命中率只基于返回中的 `keyspace_hits/(keyspace_hits+keyspace_misses)` 计算，分母为 0 或字段缺失时不显示。
  - `SLOWLOG GET [n]`：把慢日志数组渲染成表格（ID、时间、耗时、命令）；兼容有/无客户端地址等附加字段的条目，只有数组结构不符则回退。
  - `CLIENT LIST`：按行解析 `key=value` 为表格，缺字段的行保留原文。
  - `CLUSTER NODES` / `CLUSTER SLOTS`：仅按 Redis 返回文本/数组转表格或原始块展示；连接模式不是集群时不做特殊文案。
- AI 页签调用 `config.Result` 时不传 `command`，保持通用渲染；本次不改变 AI 结果链路。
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
- 若页面状态下残留了已被移除的筛选值（例如旧选项），统一回退到「全部」，不显示空列表。

**已加载 Key 统计（放在对象首页内，不新增路由/面板页）：**

- 在 Key 树标题/底栏附近提供可展开的紧凑统计区（默认折叠）；数据只来自当前已加载且经过搜索过滤、未删除的 `names` 与 `keyTypes`，不发起新请求：
  - 已加载数量、当前是否 `未扫完`；
  - 按 `TYPE` 族的数量分布（认不出类型的计入「其他」）；
  - 按第一段前缀（第一个 `:` 之前，按原始字节截取后用 `displayBytes` 展示）的数量前 5 名，超长前缀截断并在 `title` 中给全文。
- 统计只遍历 `names`，不使用可能残留已删除 Key 的 `keyTypes` 缓存；文案明确标注「基于当前已加载 N 个 Key」，有搜索词时同时注明「含搜索过滤」；`paged.nextCursor` 存在时同时显示「未扫完」，避免被误读成全库统计。
- 不显示全库内存排行：当前列表只有每个 Key 的类型，没有全量 `MEMORY USAGE` 数据。

### 4.3 Key 详情与批量操作收尾（客户端，无宿主改动）

- **TTL 到期后的刷新入口**：按 4.5 删除独立编辑行，点击标题中的 TTL 文本就地编辑；倒计时到 0 后在该位置显示 `已过期` 和紧随其后的 `刷新` 小按钮，点击调用现有 `read` 重新读取真实 TTL 和 `meta`，并刷新 `detailAt` 让倒计时基于新读取时间重新计算；不自动请求。
- **Hash 字段 TTL 清除提示**：行内编辑表单中把 TTL 输入提示写清「留空或 -1 = 设为永久（需 Redis 7.4+）」；提交仍走现有 `hashFieldTtlChange` → `hset` 的 `persistTtl` / `hpersist`，错误文案沿用现有翻译。仅在字段当前已知 TTL > 0 时提示可清除；提交失败保留原 TTL 展示，不提前清空界面。
- **批量操作进度与“停止后续”**：当前批量顺序调用 `redisKey`，没有进度提示。增加「正在处理 x/N、成功/失败数」状态；提供「停止后续」仅阻止尚未开始的 Key，**不中断正在进行的单 Key 写请求**，点击后当前请求完成或失败后再停止，并汇总已完成/失败/未执行数量（宿主对中断的写操作会判定结果未知，不能冒险假装取消成功）。切换连接/数据库或组件卸载时同样只停止后续调度，不中止在途写请求。失败项继续保留勾选和现有汇总提示。

### 4.4 可选阶段 2：对象首页「服务器概览条」（需宿主只读扩展）

如果希望打开对象首页就能看到服务器概况，而不是手动在命令台执行 `INFO ALL`，可在现有对象首页顶部加一条可折叠的概览条；这是对当前页面的优化，不是新页面，但需要先补一个只读 action：

- 宿主新增 `redis-info`（或等价的只读结构化读取）：
  - 走共享读客户端（与 `redis-scan` / `redis-key read` 同一读路径，不新开每命令连接）；
  - 在 `redis-request.ts` 的白名单、`redis-worker.mjs` 分支、`redis.runtime.mjs` 的 `readOnly` 列表和 `connection-api.ts` 的 `redisNative` 路由同步登记；
  - 服务端优先执行 `INFO ALL` 一次，遇到权限/不支持错误时降级为 `INFO` 一次；只解析并返回确定存在的字段子集：`redis_version`、`used_memory`、`used_memory_peak`、`mem_fragmentation_ratio`（缺失时尝试 `allocator_frag_ratio`）、`connected_clients`、`instantaneous_ops_per_sec`、`keyspace_hits`/`keyspace_misses`、`role`、`connected_slaves`、`rdb_last_bgsave_status`、`aof_enabled`。
  - 任何字段缺失就省略，不填 0 或猜测值；命中率分母为 0 或字段不足时不显示命中率；`role` 原样展示，不据此推断主从拓扑。
  - 集群/哨兵模式下这条读请求只到达当前连接节点，明确标注「当前连接节点」，不合并所有节点；`INFO` 被 ACL 拒绝或连接不可用时概览条显示简短“不可用/无权限”与重试按钮，不阻塞 Key 树和详情加载。
- 前端：现有对象首页顶部（`RedisOverview` 上方/内部）展示版本、内存、连接数、命中率、角色/从节点等只读字段；提供手动「刷新」按钮，不自动轮询；跨连接/库切换时清空上一连接的值，避免串数据。
- 这一阶段不做曲线图、不做历史趋势、不做自动告警。

### 4.5 对象首页头部与查询入口（截图确认的界面要求）

针对截图中的实际布局，补充以下明确要求（仍不新增页面）：

**TTL 就地编辑（去掉下面的独立编辑行）**

- 现状：`key-toolbar.tsx` 的 TTL 文本（`永久` / `剩余 Ns`）可点击，但打开后是在标题下方另起一行 `.db-redis-key-edit-panel`：`TTL 秒数` + 输入框 + `设为永久` + `应用` + `取消`，会多占一行且带分割线。
- 目标：点击标题当前位置的 TTL 文本后，**就在原位置**切换为紧凑输入框，按钮紧跟在输入框后面：
  - 数字输入框（预填当前剩余秒数，已有剩余时间时；永久/已过期时为空，占位 `秒`），后面依次是 `应用`（主按钮/确认图标）、`设为永久`（仅当前不是永久时显示）、`取消`；
  - Enter 应用、Esc 取消；`应用` 校验失败时保持编辑状态并提示，不丢失输入；不因失焦自动提交；
  - 编辑状态不再渲染独立的 `.db-redis-key-edit-panel` 行，也不新增分割线，标题行高度/位置不跳动；
  - 已过期时在原 TTL 位置显示 `已过期`，紧邻一个 `刷新` 小按钮（调用现有 `read` 并更新 `ttlAt`/`meta`）；点 TTL 文本本身仍进入编辑；
  - 重命名继续走原有编辑逻辑，不与 TTL 输入混用；溢出菜单里的「修改 TTL」保留为备用入口。

**Key 元信息改为小卡片（紧跟 Key 名下方、无分割线）**

- 现状：`.db-redis-key-meta` 是一行空格分隔的文本 `内存 4.63 KB 编码 stream 空闲 1 小时`，上下与 Key 标题/正文之间存在分隔线视觉。
- 目标：在 Key 标题行正下方用一排紧凑小卡片展示元信息：每张卡片 = 小号 muted 标签 + 值，例如 `内存` / `4.63 KB`、`编码` / `stream`、`空闲` / `1 小时`。
  - 卡片使用轻背景/细边框/圆角、紧凑高度（约 24–26px），一行排列、窄宽度自动换行；数值 `tabular-nums`，标签与值不分成两行；
  - **去掉 Key 头部区域与元信息/正文之间的横向分割线**（包括 `.db-resource-heading` 的底部边线和编辑面板的边线）；标题、卡片、内容直接衔接；
  - 只显示 `redis-key` 实际返回的 `meta` 项，缺失项不渲染占位卡片或“未知”；详情读取中不显示假数据卡片；
  - 保留 `aria-label="Key 元信息"`，卡片结构不改变现有复制/刷新/删除等操作。

**删除对象页上的「对象 / 查询」整行，收敛查询入口**

- 现状：`CommandObjectListTab` 在对象页顶部渲染 `db-object-scope-tabs`（`对象` / `查询` 两个页内切换），其中 `查询` 渲染 `CommandQueriesPage` 保存查询列表；其上是 `db-context-line`（`Redis · DB 0`）。截图红框即为该整行。
- 目标：Redis 对象页**删除整个 `对象 / 查询` 切换行**（包括 `scope` 状态与该行样式依赖），进入对象页直接就是 Key 总览，不保留空壳行；`CommandQueriesPage` 不再挂在 Redis 对象页内。
- 查询入口按「只在连接跳转」处理：从连接入口/命令台页签跳转（连接右键新建/打开查询，及连接页已有入口），不再在对象页顶部占用一行；实现时若发现当前唯一入口是这行里的 `查询`，则把入口移到连接上下文菜单/连接节点，而不是保留这一行。
- **修复连接不可点**：去掉分类行后核查 `db-context-line` 与容器层叠/`pointer-events`，确保连接上下文行可点击跳转（当前代码里它只是普通 `<p>`，没有点击行为；如页面本来依赖其他连接跳转控件，则不改其职责，只移除遮挡它的分类行并回归点击）。
- 该组件与 Kafka 共用：删除通过配置/插槽限定在 Redis 入口，避免误删其他数据源已有的查询入口；若确认 Kafka 也要同样处理再一并收敛。

### 4.6 类似问题排查与防回归约束

对照现有 CSS/组件实现，补充以下同类风险，实施时必须逐条满足：

1. **标题分割线是全局规则，不能全局删除**：`.db-workbench .db-resource-heading` 在 `style.css` 中带 `border-bottom`，截图里的分隔线即来自这里；只对 Redis Key 详情头（如 `.db-redis-key-detail>.db-resource-heading`）加 scoped 取消边框，不能改全局样式影响对象列表、Kafka 等标题。`.db-redis-key-meta` 的上下留白一并收紧，不再出现第二条线。
2. **窄屏摘要有两行截断规则**：`@media (max-width:480px)` 当前把 `.db-resource-summary` 设为 `display:-webkit-box; -webkit-line-clamp:2; overflow:hidden`，会把内联 TTL 输入框/按钮裁掉或变得不可点。必须给 Redis Key 头部的摘要（含编辑态）加 scoped 豁免（`display:flex; overflow:visible; -webkit-line-clamp:unset`），并在 ~360–480px 宽度实测输入框和按钮完整可点、不换行挤压标题操作。
3. **不要把 `<form>` 塞进 `<span>`**：`ResourceHeading` 把 `summary` 包在 `<span class="db-resource-summary">` 内，内联 TTL 编辑器应使用 `<span>` + `<input>` + `type="button"` 按钮，通过 `onKeyDown` 处理 Enter/Escape，不另套 `<form>`，避免非法嵌套 HTML 影响点击/样式。
4. **TTL 错误不要撑动头部**：当前 `onTtlError` 走 `setDetailError`，错误会渲染在 Key 头部上方把标题往下挤。TTL 就地编辑的校验错误改为编辑器旁的小字/`aria-live` 提示（输入框校验失败不关闭编辑态、不移动按钮位置）；服务端失败也保留输入并可重试。
5. **删除分类行不能删掉高度链**：`db-object-scope-body` 承担 `flex:1; min-height:0; overflow:hidden`；去掉 `.db-object-scope`/`.db-object-scope-tabs` 后要保留等价的高度容器，否则 Key 树和详情区会失去高度或底部批量栏被裁切；同时保留 `active` 对 overview 的透传，隐藏页签不触发 SCAN。
6. **旧页签 memory 兼容**：`useTabMemory('command-scope')` 可能历史保存了 `queries`；Redis 入口切换为不渲染该行后应直接忽略旧值（不再把 `active` 传成 `false`），避免老页签恢复成空白；共用该组件的 Kafka 默认仍保留「对象 / 查询」，Redis 通过显式配置关闭。
7. **连接跳转复用现有回调**：若把 `db-context-line` 改为可点击，复用 `workbench-shell.tsx` 现有的 `pickConnection`/打开查询链路，不新造第二套连接选择逻辑；保持键盘可聚焦，并确认容器没有覆盖层或 `pointer-events` 阻断点击。
8. **元信息卡片不撑破布局**：卡片允许换行并将过长值省略（`title` 给全文），不改变 `ResourceHeading` 原有 `overflow:hidden` 行为；只渲染真实 `meta` 项，读取中不显示占位卡片。
9. **已加载统计入口不要挤底栏**：树底栏已被批量操作条占满并在选中时换行，统计入口放在筛选行的紧凑按钮/弹出层，默认折叠且不常驻增加底栏高度。

### 4.7 多选底栏与统计浮层重排（2026-12-18 截图反馈）

截图暴露两个问题：窄树下多选按钮按流式折成多行、底栏数量与分页按钮被挤乱，「收起列表」按钮在 <640px 容器里仍显示并压住底栏；统计面板采用内联卡片并把变宽不一的类型徽章横向折行，像调试信息且把树体整体下推。调整如下：

- **多选底栏**：`.db-search-tree-foot` 改为两列 grid（数量 + 分页按钮固定一行，不再靠 `flex-wrap`）；多选卡片 `.db-redis-batch-bar` 占满一行，内部固定两段——头部「已选 N 个 + 清空」、底部三等分按钮「设 TTL / 复制 / 删除（danger）」。批量运行中头部右侧切换为「停止后续」，下方只保留进度文字与 3px 进度条，完成后失败摘要以两行截断的提示块展示（`title` 保留全文）。多选态隐藏底栏数量文本，分页按钮右对齐单行，避免挤成省略号。
- **统计浮层**：`.db-redis-stats-panel` 改为相对筛选行绝对定位的悬浮卡片（带边框、阴影、最大高度滚动），不再影响 Key 树高度；头部只留「已加载 N 个 Key」，过滤/未扫完收进一行 11px 注释；类型统计改为两列对齐的扁平列表（无徽章边框），前缀列表沿用相同的左右对齐行。支持点击外部、Esc 关闭并恢复焦点；`<640px` 容器隐藏「收起列表」按钮，与 ≥640px 才预留底部 28px 的条件保持一致。
- **不改能力**：批量上限、失败项/未执行项保留勾选、停止后续只停调度不中断在途请求、统计只基于当前已加载集合等既有语义保持不变。

## 5. 改动面

| 项目 | 文件 | 是否改宿主 |
| --- | --- | --- |
| 命令台结果结构化 | `src/client/redis/result.tsx`、`src/client/workspace/source/source-workspace.tsx`（可选 `command` 透传）、新增解析纯函数模块及测试 | 否 |
| 类型筛选校准 | `src/client/redis/overview.tsx`、`src/client/redis/type-model.ts`、相关测试 | 否 |
| 已加载统计 | `src/client/redis/overview.tsx`、`style.css`、统计纯函数测试 | 否 |
| TTL 到期刷新、Hash TTL 提示、批量进度/停止后续 | `src/client/redis/key-toolbar.tsx`、`overview.tsx`、`key-table.tsx`（如需要）、`style.css` | 否 |
| TTL 就地编辑、元信息小卡片去分割线 | `src/client/redis/key-toolbar.tsx`、`style.css` | 否 |
| 删除 Redis 对象页「对象/查询」行、收敛查询入口、修复连接跳转点击 | `src/client/workspace/source/source-workspace.tsx`（`CommandObjectListTab` 配置化）、`src/client/redis/workspace.tsx`、`style.css`；如连接上下文行需要可点击，沿用外层已有连接跳转回调 | 否（只改客户端入口与交互） |
| 服务器概览条（阶段 2） | `src/host/data-sources/redis/index.mjs`、`src/host/redis-request.ts`、`src/host/redis-worker.mjs`、`src/host/data-sources/redis/runtime.mjs`、`src/host/connection-api.ts`、`RedisOverview` | 是，仅只读 action |

## 6. 分期建议

- **阶段 A（建议先做）**：4.5 对象首页头部/TTL 就地编辑/元信息小卡片/删除「对象·查询」行与连接跳转修复 + 4.1 命令台结果结构化 + 4.2 类型筛选校准/已加载统计 + 4.3 Key 详情/批量收尾。全部可在客户端完成，无宿主协议变更，不新增页面。
- **阶段 B（可选）**：4.4 对象首页服务器概览条，需要新增只读 `redis-info` action 并补宿主测试。
- **明确后置**：Pub/Sub、持续监控曲线、全库大 Key 扫描、集群拓扑页、Stream 消费组监控。它们要么需要长连接/后台任务，要么需要独立页面承载，不塞进现有页面冒充已支持。

## 7. 风险与回退

| 风险 | 处理 |
| --- | --- |
| Redis 版本/配置导致 `INFO`、`SLOWLOG`、`CLIENT LIST` 字段或结构不同 | 解析器只接受明确结构；任何异常、截断、缺失字段都回退原 `RedisValueView`，不抛错、不显示空表 |
| 结果恢复后命令文本与结果不匹配（用户已改草稿） | 命令文本随结果一起保存/恢复；缺失或不一致时走通用渲染 |
| “已加载统计”被理解为全库统计 | 常驻文案标注已加载数量与搜索过滤；有下一页游标时显示「未扫完」；不提供全库内存结论 |
| 批量任务停止造成写操作结果未知 | “停止后续”不取消在途请求，只停止调度下一项；汇总中明确未执行数量 |
| TTL 就地编辑在窄宽度下被 `@media(max-width:480px)` 的两行截断裁掉 | 对 Redis Key 摘要加 scoped 豁免，不修改全局摘要规则；360/480px 宽度实测输入框与按钮完整可点 |
| 内联编辑器误用 `<form>` 塞进 `ResourceHeading` 的 `<span>` | 使用 `span` + `input` + `button` 与键盘事件实现，不引入非法嵌套 |
| 删除对象页分类行时连带删掉 `.db-object-scope-body` 高度链或读取历史 `queries` 状态 | 保留等价 flex 高度容器、忽略旧 `command-scope` 值；Redis 显式关闭分类行，Kafka 默认保留 |
| 删除对象页分类行后查询页入口消失/连接行仍不可点 | `CommandQueriesPage` 入口移到连接上下文入口；连接跳转复用外层 `pickConnection`，回归测试覆盖可点击与键盘触发 |
| 去掉分割线时改到全局 `.db-resource-heading` | 只对 Redis Key 详情头 scoped 覆盖；补充其他页面标题线未被影响的回归检查 |
| 阶段 2 的 `redis-info` 被 ACL 拒绝或增加读负载 | 单次只读、手动刷新、失败降级且不阻塞现有 Redis 对象页；仅在连接/库切换时清空旧值 |
| 范围膨胀回页面级功能 | Pub/Sub、定时监控、全库扫描、拓扑图一律不进入本轮，需要时另立方案 |

## 8. 验证计划

- 纯函数单测：INFO/SLOWLOG/CLIENT LIST 解析与各种回退（截断、错误、结构不符、分母为 0）、已加载统计与搜索过滤、类型筛选匹配与旧值回退、批量停止后续逻辑。
- 界面回归（可由现有样式/Tab 测试或最小 Playwright/组件断言覆盖）：TTL 点击就地出现输入框与紧随按钮、不渲染独立编辑行；TTL 错误就地显示不挤动标题；元信息为小卡片且 Redis Key 头部无分割线（全局其他标题线不变）；Redis 对象页不存在 `db-object-scope-tabs` 行、Key 树高度正常且连接上下文可点击/键盘触发；重命名流程未受影响。
- 响应式回归：在 360px、480px、宽屏三档检查内联 TTL 输入框/按钮不被 `-webkit-line-clamp` 裁切，卡片可换行且不撑破标题区。
- 现有 Redis 定向测试：`test/redis.test.mjs`、`test/redis-key-tree.test.mjs`、`test/redis-key-view.test.mjs`、`test/redis-key-type-icons.test.mjs`、`test/redis-danger.test.mjs`。
- 构建：`npm run typecheck`、`npm run style:build`、`npm run style:build:check`、`npm run build`。
- 实机：临时 Redis 7.4 容器执行 `INFO ALL`、`SLOWLOG GET 10`、`CLIENT LIST` 验证结构化展示与截断回退；Key 详情验证 TTL 到期刷新与 Hash TTL 清除；阶段 2 另验证 `redis-info` 权限拒绝与降级；测试后清理临时容器与脚本。