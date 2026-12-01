# dsh-database 全仓代码评审（2026-11-28）

## 评审对象

- 分支：`cleanup/d0-redundancy`
- HEAD：`6489dd250f26a2172337f73252cfad1d9c8ad45a`
- 评审对象：当前工作树，而不是干净的 HEAD。工作树已有大量跨 Host、Client、Shared、脚本、测试、样式和文档的未提交改动，本报告不把这些既有改动整体归因于本轮评审。
- 评审范围：Host 入口与连接生命周期、执行链、Worker、各数据源驱动、共享协议、Client 核心与各数据源工作区、预览、构建、测试、验收脚本、样式门禁、包闭包和分发。
- 不在范围：真实数据库写入、真实 Kafka/Redis/Nacos 服务、安装版 Desktop、真实 DSH 宿主、发布和推送。初次评审阶段没有安装依赖、修改真实数据库或改动门禁规则；后续经用户授权实施的修复与门禁修正单列在报告末尾。
- 评审依据：[代码评审章程](code-review-charter.md)。B/R/C/A/Q/D 分类不混用；报告不自动授权缺陷修复。

## 结论摘要

- 确认的行为缺陷按 ID 列在 B-01—B-60（B-20 已撤销，不重编号）。第二轮新增 B-36—B-40，第三轮新增 B-41，第四轮新增 B-42—B-45，第五轮新增 B-46—B-49，第六轮新增 B-50，修复后重点复审新增 B-51—B-60；B-16、B-17、B-19、B-21、B-23、B-24、B-28 的触发条件或影响已按证据收窄。其中数据静默写坏、连接归属错标、结果链拒绝、导入错连接和错误原文泄露优先处理。
- 已执行 C 类冗余清理：删除 6 个仅有声明的导出、整条未渲染的 `rail`/`runProgress` 传参链，以及 `releaseOwner` 中永久不成立的测试载体分支。
- 未实施 R 类重构或 A 类架构改造。相似代码、平台差异和测试夹具不因“看起来重复”而合并。
- Q/D 与合理怀疑单列，不冒充确定缺陷。
- 最终全量单测、类型检查、依赖边界、构建、CSS 生成一致性和包闭包通过；定向浏览器用例通过；整页验收保留既有 LA-02 失败，样式与冻结参数门禁仍失败。真实环境和完整发布验收见报告末尾的分层记录。

## 两轮追加复核

- 第一轮按数据/持久化、执行/Client、验收/分发三个分区独立复查，并要求对初报结论反证；主评审再读取关键调用链并复现 Kafka Lag、位点调整和 OB 跳过行为。
- 第二轮交叉验证新候选的真实触发条件、父级身份隔离、验收脚本与生成器契约，否决无证据扩大化；没有把相似代码、平台差异或测试夹具当作冗余。
- 结果：撤销 B-20；新增 B-36—B-40；新增 Q-08；收窄 B-16、B-17、B-19、B-21、B-23、B-24、B-28。新增缺陷均未实施修复，报告不构成实施授权。
- 两轮追加复核没有改动产品代码或测试；是否发现可删除冗余以 C-06 的核查结论为准。

## 五轮追加复核

- 第三轮复核 Host/Worker、数据源并发、持久化和取消链，新增 B-41；否决 Redis 编辑/测试会关闭共享 bucket 的无证据候选，也不把共享写取消后的隔离保守策略直接判错。
- 第四轮复核 Client 身份、异步写入、取消和草稿链，新增 B-42—B-45；否决能力检查 catch 缺少 owner 校验的候选，因为目标变化已递增 capabilityEpoch 并在 catch 校验。
- 第五轮复核验收脚本、退出码、外部产物与 fixture 约束，新增 B-46—B-49 和 Q-09。Nacos 文档已明确要求人工指向专用 2.4.3 fixture，因此不把“依赖人工前置约束”本身升级为确定缺陷；但报告硬编码版本且固定账号/角色未清理仍单列。
- 五轮均未改动产品代码或测试，也未执行真实 Kafka/Nacos/独立 EXE/存储崩溃验收；新增行为缺陷的修复仍需单独授权。
- 第六、七轮结论与最终分层验证在本报告末尾追加。

### 第六轮：构建、包闭包与生成物

- 独立复核确认 146 个发布文件、4 个 Worker、preview 三件套与 OceanBase JAR 均在包内，相对 JS/MJS 依赖缺失为 0，外部依赖声明和 Host 边界通过；内存重建的 128 个输出与 `lib` 一致。
- 新增 B-50：生命周期验收把 `package.json.files` 的 glob 当字面路径复制，主流程开始前即 ENOENT。新增 D-02：打包文档“包里没有 CSS”的表述遗漏 `lib/preview/preview.css`。
- 本轮没有可证明安全的新增删除；发布清单保护的别名入口、Node 20/禁用 TS stripping 回退均有测试，不能按静态零引用删除。

### 第七轮：交叉验证与收口

- 对 B-38—B-49、Q-08—Q-09 逐条反证：B-38—B-47、B-49 确认；B-48 收窄为误配 fixture 时的版本证据失真；Q-08、Q-09 保留文档前置约束。B-47 验证外部 EXE，B-38 验证 OB 嵌入运行时，二者不合并。
- 主评审独立读取第六轮候选并复现字面 glob 的 `fs.cp` ENOENT；未运行真实 Desktop/Host 生命周期，也未把该复现冒充完整升级验收。

## 发现总表

| ID | 类别 | 严重程度 | 证据等级 | 结论 |
| --- | --- | --- | --- | --- |
| B-01 | B | 高 | 已复现 | Oracle/OceanBase 切换 Schema 失败后静默沿用登录默认 Schema，写操作可能落错库 |
| B-02 | B | 高 | 静态确认 | Redis“新建 Key”直接写普通命令，已存在 Key 会被覆盖或追加 |
| B-03 | B | 高 | 已复现 | Redis 共享 Worker 接管后仍用候选 ID 标记回程，Host 丢弃正式连接的生命周期消息 |
| B-04 | B | 高 | 已复现 | Navicat 查询导入忽略稳定来源映射，同主机同账号的不同库可能导入错连接 |
| B-05 | B | 高 | 已复现 | 用户执行信封被 `documentResult` 拒绝，文档结果总线无法接收人工接管后的执行结果 |
| B-06 | B | 中 | 已复现 | Redis `\xNN` 与非 BMP 字符混用时，UTF-16 代理项被拆成两个替换字符 |
| B-07 | B | 中 | 静态确认 | Redis Cluster 路由键错误使用 `XREAD`/`XREADGROUP`/`XGROUP` 的选项或子命令 |
| B-08 | B | 中 | 已复现 | GEO/ZSET 混合 Key 只看首个成员，整页被误判为 GEO，普通成员分数丢失 |
| B-09 | B | 中 | 已复现 | Kafka 位点调整检查消费组后经过多次异步调用，运行成员可在写入前出现 |
| B-10 | B | 中 | 静态确认 | Kafka PEEK 临时消费组停止后不删除，Broker 留下空组 |
| B-11 | B | 中 | 已复现 | MySQL/Oracle 维护权限忽略角色授予，权限按钮被错误开放或禁用 |
| B-12 | B | 中 | 已复现 | Nacos Properties 格式化删除值尾随空白，改变配置语义 |
| B-13 | B | 中 | 已复现 | Kafka 二进制消息导出仍生成 `[object Object]` 生产脚本，且不标记为不支持 |
| B-14 | B | 中 | 已复现 | Navicat 查询总量按 UTF-16 字符计数，实际 UTF-8 请求体可超预算三倍 |
| B-15 | B | 中 | 已复现 | MySQL 连接命令在 POSIX 单引号内用反斜号转义单引号，生成语法错误命令 |
| B-16 | B | 中 | 静态确认 | 文件夹新建草稿提交前即锁定，校验或保存失败后无法再次提交或取消 |
| B-17 | B | 中 | 静态确认 | SQL 维护开启等待期间结果可被替换，迟到回调仍编辑旧坐标 |
| B-18 | B | 中 | 静态确认 | Redis 写请求跨同连接代次或 DB 切换后仍更新列表和草稿 |
| B-19 | B | 中 | 静态确认 | Kafka 分类列表失败或隐藏后保留已加载标记，回到同一视图不重试 |
| B-20 | 已撤销 | — | 静态复核 | 父级按 Topic 设置 key，连接 identity 变化清空 selected；未成立稳定旧页展示路径 |
| B-21 | B | 中 | 静态确认 | Kafka 分区消费明细把失败组算作已结算，但部分消费者/Lag 没有不完整标记 |
| B-22 | B | 中 | 静态确认 | Redis HLL/Bloom 卡片跨 Key 复用本地状态，迟到存在性回执覆盖新 Key 答案 |
| B-23 | B | 中 | 已复现 | Oracle 目录查询命中 501 行上限仍标为 `actual`，调用方无法识别截断 |
| B-24 | B | 中 | 已复现 | MySQL `SHOW FULL TABLES` 能力探测无超时且任何失败都永久缓存为不支持 |
| B-25 | B | 低 | 已复现 | Redis `COMMAND DOCS` 遇 ACL `NOPERM` 不按注释承诺回退 `COMMAND INFO` |
| B-26 | B | 高 | 已复现 | Redis 读取失败原文可把私有 Key/载荷明文写入执行历史 |
| B-27 | B | 中 | 静态确认 | JDBC Bridge 会话配额检查与注册不同步，并发 open 可超过 8 个会话 |
| B-28 | B | 中 | 静态确认 | 浏览器验收在 `try/finally` 前启动资源，启动失败会遗留 Server/Browser |
| B-29 | B | 中 | 静态确认 | Kafka Host 探针不删除临时消费组，失败路径还可能漏关 consumer |
| B-30 | B | 中 | 静态确认 | Redis Worker 回归测试无期限轮询 marker，Worker 不写文件时测试可永久挂起 |
| B-31 | B | 中 | 已复现 | 区域记录零检查或全 N/A 仍得 region PASS |
| B-32 | B | 中 | 已复现 | M14 V5 四个基础件全部缺失时只查空溢出集合，仍判通过 |
| B-33 | B | 中 | 已复现 | 消息结果页只验页签选中，正文为空或未渲染仍判通过 |
| B-34 | B | 中 | 静态确认 | behavior/整页验收把 pageerror 只写进报告，不计入退出码；behavior 在 CI |
| B-35 | B | 中 | 静态确认 | 锚点缺失不阻断，模块台账只验原文存在，旧证据可冒充当前实现证据 |
| B-36 | B | 中 | 已复现 | Kafka 分区 Lag 未知时仍可汇总为 `complete:true`，把下限显示成精确值 |
| B-37 | B | 中 | 静态确认 | Kafka 成员积压队列卸载后不取消，继续读取剩余全部 Topic |
| B-38 | B | 中 | 静态确认 | OB standalone 验收直接复用旧运行时归档，可与当前插件不匹配仍报 PASS |
| B-39 | B | 中 | 静态确认 | JDBC 畸形协议测试无界等待 Java 退出，可挂住测试并遗留 JVM |
| B-40 | B | 中 | 已复现 | Kafka 同组位点调整可同时通过旧值检查，后写覆盖先写且两者均确认成功 |
| B-41 | B | 中 | 已复现 | Oracle 人工 SQL 取消后迟到 batch 不被接收，已提交前缀可能从执行记录丢失 |
| B-42 | B | 高 | 静态确认 | 相同原值不同行的单元格详情草稿不清空，应用时可静默写错行 |
| B-43 | B | 中 | 静态确认 | 旧表结构加载在 await 后使用新 epoch，可把旧表索引合并进新表 |
| B-44 | B | 中 | 静态确认 | 绑定页签旧保存回执无条件清 dirty，保存期间的新修改可能被误判为已保存 |
| B-45 | B | 低 | 静态确认 | Kafka 多连接树用全局选择器定位，同名对象可能滚错目录树 |
| B-46 | B | 中 | 静态确认 | Kafka ACL 负例把连接失败、超时和空成功响应都当作拒绝通过 |
| B-47 | B | 中 | 静态确认 | 独立 EXE 验收只读外部 latest receipt，可拿旧构建冒充当前工作树 |
| B-48 | B | 中 | 静态确认 | Nacos 实连报告硬编码 2.4.3，未校验实际服务版本 |
| B-49 | B | 中 | 静态确认 | 存储故障验收无界等待子进程 ready，子进程挂起时脚本永不收尾 |
| B-50 | B | 中 | 已复现 | 生命周期验收把 files glob 当字面路径复制，主流程前 ENOENT 且不写报告 |
| Q-01 | Q | 低 | 静态确认 | Redis 命令控制台对写命令没有二次确认；需先确认产品安全策略 |
| Q-02 | Q | 低 | 静态确认 | Kafka 游标分页在目录变化时可能重复或遗漏；当前已有警告，属残留风险 |
| Q-03 | Q | 低 | 静态确认 | Nacos 草稿跨同连接代次保留已有冲突提示，是否允许需产品确认 |
| Q-04 | Q | 低 | 静态确认 | `execution-latest` 的 queryRevision 断言左右同源，无法发现水合回归 |
| Q-05 | Q | 低 | 静态确认 | “并发连接配额”测试实际串行 open，不能证明并发原子性 |
| Q-06 | Q | 低 | 静态确认 | DML 取消测试抽取生产函数重建，有函数级证据但不是入口集成证据 |
| Q-07 | Q | 低 | 静态确认 | 独立归档/安装验收的可复现性与完整哈希覆盖不足，且依赖仓库外安装器 |
| Q-08 | Q | 低 | 已复现 | OB 实连验收无配置时以退出码 0 跳过；文档允许，调用方策略待明确 |
| Q-09 | Q | 低 | 静态确认 | Nacos 实连 fixture 使用固定全局账号/角色且 finally 不清理，复用 fixture 会累积权限和覆盖身份 |
| D-01 | D | 低 | 静态确认 | Host 就绪常量与运行状态对 `maintenanceEnabled` 的口径不一致 |
| D-02 | D | 低 | 静态确认 | 打包文档称“包里没有 CSS”，遗漏随 preview 目录发布的 preview.css |
| S-01 | 合理怀疑 | 低 | 合理怀疑 | Nacos 历史 MD5 缓存只按历史 ID 集合分键；跨配置 ID 唯一性未验证 |

所有 B 项的回滚边界相同：先补能在旧实现上失败的回归测试，再逐项修复；每项独立提交、独立回滚，不混入重构、架构改造或冗余清理。以下“最小修复方向”不是实施授权。

## B 类发现详情

### B-01 · Oracle/OceanBase 无效 Schema 静默回退到登录用户

- 位置与调用链：`src/host/data-sources/oracle/driver.mjs:12-33,109-115,181-183`；`src/host/data-sources/oceanbase-oracle/driver.mjs:11-31,124-129,141`。`applyCurrentSchema` 两次捕获 ORA-01435 后不返回失败，随后 `prepareReadonly`/`prepareManual`/`prepareWrite` 继续。
- 触发条件：界面或请求传入无效、不可切换或已撤销的 Schema。
- 实际影响：SQL 没有在目标 Schema 执行；人工写入可能静默落到登录用户默认 Schema。
- 证据：受控驱动桩复现。Oracle 继续调用 `SET TRANSACTION READ ONLY`；OceanBase 继续 `autoCommit:true`。见 `artifacts/review-2026-11-28-sql-repro.log:1-5`。
- 最小修复方向：Schema 切换失败必须中止准备流程并返回明确错误；若产品坚持保留默认 Schema 语义，则只能作为显式选择的另一路径，不能静默回退。
- 验证方式：无效 Schema 下断言不发出任何业务 SQL/写准备；有效 Schema 保持现有行为。

### B-02 · Redis 新建 Key 可覆盖已有数据

- 位置与调用链：`src/client/redis/overview.tsx:302-327` 的 `createKey` 直接调用 `redisKey`；`src/host/data-sources/redis/index.mjs:405-429` 将 `set/hset/lpush/sadd/zadd` 映射为普通写命令，没有存在性保护。
- 触发条件：用户输入已存在的 Key，再选择任一新建类型。
- 实际影响：String 被覆盖，Hash/List/Set/ZSet 被追加成员；UI 没有覆盖确认。
- 证据：静态完整调用链确认，未对真实 Redis 执行破坏性验证。
- 最小修复方向：新建走原子“仅不存在”语义，或先读取类型并让用户明确确认覆盖；不能只靠前端 `EXISTS` 预检。
- 验证方式：受控 Redis 断言已存在 Key 的新建失败且内容不变；不存在 Key 正常创建。

### B-03 · Redis 共享 Worker 接管后回程归属 ID 不更新

- 位置与调用链：`src/host/redis-worker.mjs:153-167,174-187` 将桶迁到 `targetConnectionId`，但 `activeConnectionId` 仍为候选 ID；`src/host/connection-service.ts:1067-1074,1089-1094` 接管后只接受 `message.connectionId === id`。
- 触发条件：候选连接被保存为正式连接，共享 Worker 执行 `adopt`。
- 实际影响：接管回执成功，但后续资源、健康和关闭消息仍带候选 ID，被 Host 全部忽略；连接生命周期与故障恢复失真。
- 证据：受控 Worker 协议复现，`adopt` 回执为 `final`，后续资源事件仍为 `candidate`。现有测试夹具更新了桶 ID，反而掩盖了生产 Worker 的问题。
- 最小修复方向：接管时原子更新 `activeConnectionId`，并增加生产 Worker 协议回归，不能只修测试夹具。
- 验证方式：断言接管后所有异步回程均带正式 ID，候选 ID 不再出现。

### B-04 · Navicat 查询可导入错误连接

- 位置与调用链：`src/host/navicat-scan.ts:193-207` 生成含连接稳定身份的 `sourceKey`；`src/host/connection-import.ts:404-410` 不用 `mapping.connections`，只按 dialect/host/port/username 或名称取第一行。
- 触发条件：同主机、同端口、同用户名存在两个不同数据库连接，来源查询映射到第二个。
- 实际影响：查询被保存到第一个连接的查询列表，跨环境/跨库语义错置。
- 证据：受控导入复现，`sourceKey` 指向 b，发布目标为 a。
- 最小修复方向：优先从查询 `sourceKey` 解析连接来源并查稳定映射；坐标匹配仅作无稳定身份时的回退，且必须包含数据库/环境等区分字段。
- 验证方式：同坐标不同库、改名、改地址和映射冲突的导入用例。

### B-05 · 用户执行信封被文档结果总线拒绝

- 位置与调用链：`src/host/text-operation-runner.ts:53-56` 故意只给 AI 执行加 `conversationId`；`src/shared/execution.ts` 将该字段声明为可选；`src/shared/query-sync.ts:20-38` 却要求所有信封必须有字符串 `conversationId`；`src/client/ai-query-bus.ts:72-79` 在接收前调用 `documentResult`。
- 触发条件：文档控制器为 user 时产生合法用户执行信封，或执行历史回读该记录。
- 实际影响：结果在进入所有权比较前被丢弃，AI/文档工作区不能接收或恢复对应结果。
- 证据：纯函数复现 `user_result_without_conversation_accepted=false`，见 `artifacts/review-2026-11-28-shared-repro.log:1`。
- 最小修复方向：按 initiator 校验信封；用户执行不要求会话 ID，所有权匹配也不能因 AI 会话所有者而拒绝用户执行，其余完整目标身份校验保持不变。
- 验证方式：AI/用户两种信封的正反例，以及跨会话、跨代次、跨文档的拒绝用例。

### B-06 · Redis 混合十六进制转义与非 BMP 字符损坏

- 位置与调用链：`src/shared/redis-command.ts:14-27,31-55` 按 UTF-16 code unit 遍历；出现 `\xNN` 后，字符串片段仍逐 code unit 进入 `TextEncoder`。
- 触发条件：同一参数中先有 `\xNN`，后有 emoji 或其他非 BMP 字符。
- 实际影响：代理项被分别编码为 U+FFFD，写入值与用户输入不同。
- 证据：`SET k \x41😀` 期望 `41f09f9880`，实际 `41efbfbdefbfbd`，见 `artifacts/review-2026-11-28-shared-repro.log:2`。
- 最小修复方向：先按完整 Unicode code point 切分文本片段，或统一先解析为字节序列再生成 latin1 载体。
- 验证方式：代理项在 `\xNN` 前后、引号内、连续转义和纯中文参数的字节级断言。

### B-07 · Redis Cluster 路由键选择错误

- 位置与调用链：`src/host/data-sources/redis/index.mjs:43-55,114-125` 除少数命令外统一取 `args[1]` 作为 `sendCommand` 的 routing key。
- 触发条件：Cluster 执行 `XREAD`/`XREADGROUP`（`args[1]` 是 BLOCK/COUNT/GROUP 等选项）或 `XGROUP`（`args[1]` 是子命令）。
- 实际影响：客户端按选项文本的 slot 选节点，流命令可能反复 MOVED、发往错误节点或不可用。
- 证据：对照 node-redis `Cluster.sendCommand` 参数语义静态确认；未连接真实集群。
- 最小修复方向：为流命令按语法解析真正的 Key 位置；无 Key 命令使用集群支持的无路由语义，不能猜 `args[1]`。
- 验证方式：真实或受控多节点 Cluster 的 XREAD/XREADGROUP/XGROUP 路由与 MOVED 用例。

### B-08 · GEO/ZSET 混合页误判

- 位置与调用链：`src/host/data-sources/redis/index.mjs:519-531,545-561` 的 `geoRows` 只探测 `pairs[0]`，首个成员有效即把整页标为 `geo`。
- 触发条件：同一 ZSET 同时含 GEO 编码成员和普通成员，且普通成员不在当前首页。
- 实际影响：普通成员被填入 GEO 行，真实分数不展示，编辑/复制口径错误。
- 证据：受控复现 `keyType=geo`，见 `artifacts/review-2026-11-28-nosql-repro.log:8-17`。
- 最小修复方向：逐成员探测并保留普通 ZSET 行，或明确拒绝混合类型的 GEO 专用视图。
- 验证方式：GEO 成员在前/后、普通分数恰好落在 GEO 范围、空页和跨页用例。

### B-09 · Kafka 位点调整存在运行成员竞态

- 位置与调用链：`src/host/data-sources/kafka/driver.mjs:288-311` 只在开始检查一次组状态和成员，随后等待 offsets、范围、时间戳和多分区计算。
- 触发条件：首次检查后消费组启动并出现成员，`setOffsets` 前没有二次检查。
- 实际影响：本应阻止的运行组位点仍可能被改写。当前 Kafka API 无法把检查与写入完全原子化，但现有实现连二次防护都没有。
- 证据：受控 Admin 桩在 `setOffsets` 前把组改为 Stable，仍发生一次写入，见 `artifacts/review-2026-11-28-nosql-repro.log:7`。
- 最小修复方向：写入前再次检查并明确记录残余竞态；结合 Broker 端约束或锁定流程进一步收紧。
- 验证方式：检查后启动成员、检查后取消、写入后回读失败三类用例。

### B-10 · Kafka PEEK 临时组泄漏

- 位置与调用链：`src/host/data-sources/kafka/driver.mjs:365-373,408-430` 创建 `dsh-peek-<uuid>`，清理仅 stop/disconnect。
- 触发条件：每次非空分区 PEEK 正常完成、失败或取消。
- 实际影响：Broker 持续积累空消费组，污染组列表并增加元数据压力。
- 证据：静态完整生命周期确认，未连接真实 Broker。
- 最小修复方向：在确认消费者已停止后尽力删除临时组；删除失败需可观测，不能假装资源已清理。
- 验证方式：正常/异常/取消路径断言 `deleteGroups`，并验证 ACL 不足时的降级策略。

### B-11 · 维护权限遗漏角色授予

- 位置与调用链：`src/host/data-sources/mysql/maintenance.mjs:69-90` 只解析直接 GRANT，忽略 `GRANT role TO`；`src/host/data-sources/oracle/maintenance.mjs:48-59` 只查 `ALL_TAB_PRIVS` 的直接授予。
- 触发条件：当前用户通过角色获得权限，同时存在直接 INSERT 等部分权限。
- 实际影响：维护能力被错误标为可写或不可写；数据库仍会做最终权限校验，但 UI 授权判断失真。
- 证据：MySQL 与 Oracle 受控复现均为 `{insert:true,update:false,delete:false}`，见 `artifacts/review-2026-11-28-sql-repro.log:8-9`。
- 最小修复方向：纳入当前用户的有效角色权限；无法可靠解析时返回未知而不是默认全允许或全拒绝。
- 验证方式：直接授予、角色授予、PUBLIC、角色继承与无权限的权限矩阵。

### B-12 · Nacos Properties 格式化改变值

- 位置与调用链：`src/shared/nacos-config-text.mjs:104-120` 在找分隔符前对整行执行尾部空白裁剪。
- 触发条件：Properties 值以未转义空格/tab/form feed 结尾，或以转义空白结尾。
- 实际影响：Java Properties 中属于值的尾随空白被删除；反斜线续行也可能被破坏。格式化声称只改空白，但这里改的是语义。
- 证据：`key=value   \n` 被格式化为 `key=value\n`，见 `artifacts/review-2026-11-28-shared-repro.log:3`。
- 最小修复方向：按 Properties 词法规则只处理键侧和分隔符两侧可忽略空白，保留值尾随空白及转义序列。
- 验证方式：与 Java Properties 解析结果逐值比较，覆盖转义空格、续行、注释和冒号分隔。

### B-13 · Kafka 二进制消息导出伪脚本

- 位置与调用链：`src/shared/kafka-shell.mjs:57-90,160-162,185-188` 只把二进制问题放进 notes，仍将对象 `String()` 后 shell quote；`src/client/kafka/shell-export.tsx:21-27,51-62` 仍允许复制/下载。
- 触发条件：导出含 `{base64}` 形式二进制 Key/Value 的生产命令。
- 实际影响：生成 `printf '%s' '[object Object]'`，执行后写入错误字符串而不是原始字节。
- 证据：受控复现 `unsupported=undefined`，脚本包含 `[object Object]`，见 `artifacts/review-2026-11-28-shared-repro.log:4`。
- 最小修复方向：二进制生产消息必须标记 unsupported 并移除对应命令体；notes 不能代替禁用。
- 验证方式：二进制 Key/Value、批量中一条二进制、Headers 和指定分区的导出矩阵。

### B-14 · Navicat 查询预算按字符而非字节

- 位置与调用链：`src/shared/navicat.ts:130-134,328-338` 用 `sql.length` 同时执行单条 32 KB 与总量 256 KiB 限制。
- 触发条件：查询包含中文、emoji 等 UTF-8 多字节字符。
- 实际影响：请求体可远超预算；单条限制也与实际存储/请求限制不一致。
- 证据：8 条各 32768 个中文字符被接受，实际 UTF-8 为 786432 字节，配置总量 262144，见 `artifacts/review-2026-11-28-shared-repro.log:5`。
- 最小修复方向：统一按 UTF-8 字节计算机条与批量预算，并同步 Host 侧校验口径。
- 验证方式：中文、emoji、组合字符和接近边界的多条批量导入。

### B-15 · MySQL 连接命令引号生成错误

- 位置与调用链：`src/shared/connection-text.ts:71-76,96-113` 的 `arg` 在 POSIX 单引号中用 `\'` 转义；本文件 `tokens` 接受这种写法，因此自有 round-trip 检查发现不了 shell 语法错误。
- 触发条件：用户名、库名等需要引号且包含单引号。
- 实际影响：复制出的命令无法被 bash 解析。
- 证据：生成 `mysql -h localhost -P3306 -u 'u\'ser' -p -D db`，`bash -n` 返回 2，见 `artifacts/review-2026-11-28-shared-repro.log:6`。
- 最小修复方向：使用 POSIX 的 `'` → `'\''` 规则，并让验收同时经过本文件解析器和真实 shell 语法检查。
- 验证方式：单引号、双引号、空白、反斜线和脚本字符的 round-trip 与 `bash -n`。

### B-16 · 文件夹草稿失败后锁死

- 位置与调用链：`src/client/workspace/shell/connection-tree-draft.tsx:21-35,50-63` 在提交前设置 `finished.current=true`；`src/client/workspace/shell/connection-tree-list.tsx:237-242` 失败时复用同一草稿 key 并回填 error。
- 触发条件：名称为空会由 `connection-tree-list.tsx:220-221` 直接清除草稿，不触发该锁死；确认的触发条件是提交校验抛错或保存 API 失败。
- 实际影响：错误提示出现后，Enter、Escape、blur 都在 `finish` 提前返回，用户只能离开页面或刷新。
- 证据：静态状态链确认，未运行浏览器。
- 最小修复方向：仅在成功取消/父组件移除草稿后锁定；失败时重置提交锁，或由错误状态明确开启新提交轮次。
- 验证方式：受控组件测试覆盖失败后重试、Escape、blur 和 IME。

### B-17 · SQL 维护开启回调编辑旧结果

- 位置与调用链：`src/client/sql-workspace-tab.tsx:842-850` 捕获旧 `pos`，等待 `ensureMaintenance`；`src/client/sql/use-query-maintenance.ts:42-60` 等待 Host enable 后不验证结果快照。
- 触发条件：用户开始编辑后，在维护开启请求返回前重新执行查询或切换结果。
- 实际影响：新结果收到旧行列的编辑状态/选中态，造成编辑器坐标与结果错位。`object-workspace.tsx:469` 有同一入口；`sql-workspace-tab.tsx:329-334` 及保存前的 owner 复核会阻止旧结果直接提交，因此不宣称已证实写错数据库对象。
- 证据：静态异步闭包与快照链确认。
- 最小修复方向：回调前重新验证 snapshot/view/connection/capability 身份，失效则丢弃。
- 验证方式：延迟 enable 回执期间重跑、切 Schema、取消和卸载组件。

### B-18 · Redis 写回跨代次/DB 污染本地状态

- 位置与调用链：`src/client/redis/overview.tsx:179-201` 切换时重置状态；`264-327` 的 `edit/createKey` 等待写请求后没有比较 `keyOwner`，直接更新 created/removed/selected/draft 并读取。
- 触发条件：同一连接 ID 在请求未完成时变更 generation 或切换数据库。
- 实际影响：旧目标的写回执把旧 Key 重新塞进新目标视图。不同连接 ID 由独立 RetainedWorkspace 隔离，不构成跨连接泄漏。
- 证据：静态确认同连接复用路径。
- 最小修复方向：捕获请求 owner，回写前比较连接 ID/generation/database/Key；失效只保留真实错误信息。
- 验证方式：可控延迟写回执，覆盖 rename/delete/create 和 DB 切换。

### B-19 · Kafka 分类列表失败后不重试

- 位置与调用链：`src/client/kafka/catalog-list.tsx:43-77` 在请求前写 `loadedKey`，失败或 abort 没有清除；`active` 再次变 true 时直接返回。
- 触发条件：首次加载失败，或页面在请求中隐藏后再显示。详情页的 `hidden` 只改变显隐，不会中止请求；问题限于 `active` 变为 false 的取消路径及失败路径。
- 实际影响：回到同一视图仍显示错误/空列表，只能手点刷新。
- 证据：静态确认。
- 最小修复方向：仅在成功响应后提交 loadedKey；失败和取消恢复可重试状态。
- 验证方式：首次失败、隐藏中断、live 恢复和显式刷新。

### B-20 · Kafka 关联组页跨目标展示旧数据（已撤销）

- 位置与调用链：初报认为 `src/client/kafka/inspection-panels.tsx:45-73` 的自定义 `pages` 不按 Topic/generation 分键。第二轮复核发现 `src/client/kafka/overview.tsx:301` 已用 `key={topicName}` 强制切 Topic 重挂载；`overview.tsx:77-99` 在连接 identity 变化时失效请求 scope，并在 effect 中 `resetDetails()` 清空 `selected`，卸载详情子树。
- 结论：跨 Topic 的稳定旧页展示路径不成立；代次变化最多存在 effect 执行前的瞬帧，未证明可基于旧组完成有效钻取。撤销该 B 项，保留 ID 避免既有引用错位；不作为缺陷修复依据。
- 验证方式：上述父级 key、identity/scope 与 selected 卸载链的静态交叉核验；未运行浏览器。

### B-21 · Kafka 分区消费部分数据被当作已结算

- 位置与调用链：`src/client/kafka/topic-partitions.tsx:35-76,77-115` 失败组进入 `failed` 并移出 pending，`consumptionReady=true`；`consumption` 只由成功 details 构建，note 只提示关联组读取失败和数量截断。
- 触发条件：至少一个组的 `gtopic` 请求失败，其他组成功。
- 实际影响：分区的消费者 IP/Lag 展示不完整，但没有对应的不完整标记。总数 `lagSummary.complete` 已因成功 detail 数少于组数而变为 false；本项不宣称总数也显示为精确值。
- 证据：静态确认。
- 最小修复方向：把失败组纳入消费 completeness 和提示，分区字段在部分失败时显示未知/下限。
- 验证方式：单组失败、多组失败、组截断与正常全量三组对照。

### B-22 · Redis HLL/Bloom 卡片状态串 Key

- 位置与调用链：`src/client/redis/key-card.tsx:15-22,32-35` 的 value/probe/answer 为组件本地状态；`src/client/redis/overview.tsx` 在同一位置复用组件，未按 Key 重置。
- 触发条件：切换 HLL/Bloom Key，或旧 Key 的 `BF.EXISTS` 请求迟到。
- 实际影响：输入和答案被带到新 Key；旧回执覆盖新答案。
- 证据：静态确认。
- 最小修复方向：以 Key owner 重置本地状态，并对异步答案校验请求 owner。
- 验证方式：快速切换 Key、同类型/跨类型、迟到存在性回执。

### B-23 · Oracle 501 行目录结果误标完整

- 位置与调用链：`src/host/data-sources/oracle/catalog-statement.mjs:2,14-15` 使用 `FETCH FIRST 501 ROWS ONLY`；`src/host/data-sources/oracle/catalog.mjs:88-106` 对 indexes/constraints 保留 `status:'actual'`，没有截断标记。列结果另有独立截断标记，不混入本项。
- 触发条件：索引或约束结果达到或超过 501 行探测上限。
- 实际影响：前端无法区分完整目录与截断目录，可能据此做不完整结构判断。
- 证据：受控复现 `status=actual rows=501`，见 `artifacts/review-2026-11-28-sql-repro.log:6`。
- 最小修复方向：达到探测上限时返回 truncated/partial 状态，并让所有目录消费者遵循统一契约。
- 验证方式：500/501/502 行边界与下游渲染断言。

### B-24 · MySQL SHOW 能力探测无超时且永久熔断

- 位置与调用链：`src/host/data-sources/mysql/catalog.mjs:69-79` 用无 timeout 的原始字符串查询；任何异常都设置 `showTablesProbed=true`，随后 `220-239` 长期走字典回退。
- 触发条件：首次探测超时、瞬时网络错误、权限错误或方言差异。
- 实际影响：首屏可能被慢查询拖住；短暂故障在该连接对象存续期内被当成不支持。重新连接会重置该状态，不是账号或进程级永久熔断。
- 证据：受控复现两次读取只探测一次，见 `artifacts/review-2026-11-28-sql-repro.log:7`。
- 最小修复方向：探测使用统一 metadata timeout，并区分“确定不支持”“瞬时失败”“取消/断连”；瞬时失败不应永久缓存。
- 验证方式：超时、断连、权限拒绝、真不支持及恢复后重探。

### B-25 · Redis COMMAND DOCS 的 ACL 回退失效

- 位置与调用链：`src/host/data-sources/redis/index.mjs:696-718` 注释承诺 ACL 拒绝 DOCS 时回退，但 catch 只接受 unknown/syntax/unsupported。
- 触发条件：ACL 禁止 `COMMAND DOCS`。
- 实际影响：命令元数据整体失败，补全/帮助不可用。
- 证据：受控复现 `command_docs_noperm_fell_back=false`，见 `artifacts/review-2026-11-28-nosql-repro.log:6`。
- 最小修复方向：把明确权限拒绝纳入回退条件，同时保留真正的认证/网络错误。
- 验证方式：NOPERM、unknown command、syntax error、网络中断和 ACL 恢复。

### B-26 · Redis 读取失败原文泄露私有 Key 与载荷

- 位置与调用链：`src/host/data-sources/redis/read-operation.ts:29-30` 将 `nativeErrorText(error)` 原样作为失败摘要；`src/host/operation-runtime.ts:153-164` 把它写入执行记录；`src/host/connect-error.mjs:12-27` 明确不脱敏。
- 触发条件：Redis 返回含 Key、命令参数、凭证或业务载荷的错误；读取失败和发送失败都会进入该链。
- 实际影响：`ai-executions.json` 明文保存敏感内容；列表/历史读取会再次暴露。成功结果已有脱敏要求，失败摘要却绕过了它。
- 证据：现有测试 `test/redis-target.test.mjs:114-120,145` 明确断言 `fixture:error-private SECRET_PAYLOAD` 和 `send-failure private-key` 落盘，已完整复现该行为；专项日志见 `artifacts/review-2026-11-28-redis-history-repro.log`。
- 最小修复方向：失败持久化摘要只保留错误类别和安全码，不保存驱动原文；面向用户的即时错误与历史摘要分开处理，并反转现有泄露断言。
- 验证方式：错误原文含 Key、密码、令牌和长载荷时，落盘与事件均不含敏感值；取消/unknown 仍保留可操作文案。

### B-27 · JDBC Bridge 并发 open 可突破会话配额

- 位置与调用链：`jdbc/src/main/java/local/dsh/ObBridge.java:85-112` 在 `DriverManager.getConnection` 前检查 `sessions.size() >= 8`，建连完成后才在各自 `Opening` 对象的锁内注册；不同 Opening 使用不同锁。
- 触发条件：同一 Bridge 已有 7 个会话时，至少两个 open 同时通过检查。
- 实际影响：Bridge 可注册超过 8 个数据库会话，突破协议明确上限；当前 Host 每连接独立 Bridge 且常规配额较低，所以不是每条产品路径必现。
- 证据：静态完整 open 流程确认；未启动真实 OceanBase。
- 最小修复方向：用全局锁或原子预留计数先占名额，建连失败/取消时释放；不要在慢建连期间长期持有全局锁。
- 验证方式：7 个既有会话下并发 burst open，断言最终不超过 8，并覆盖建连失败和 open-cancel。

### B-28 · 浏览器验收启动失败遗留外部资源

- 位置与调用链：`scripts/workbench-theme-ui-acceptance.mjs:53-71,178` 在 `try` 前 listen、launchBrowser、newPage；`scripts/region-ga01-03/index.mjs:80-107,134-137` 在 `try` 前 serve、launch、newContext、newPage。
- 触发条件：Browser、Context 或 Page 创建阶段抛错会遗留已创建资源。theme 入口的 `listen` 失败实际表现为 Promise 未结算/挂住，而不是进入 catch 后继续清理。
- 实际影响：已创建的 Server/Browser 不进入 finally；region 入口 catch 只设退出码，Server 还可能保活挂住进程。
- 证据：静态资源获取与清理边界确认。
- 最小修复方向：资源创建后立即纳入统一 `try/finally`，每个可选资源独立判空清理，启动失败也要关闭先前资源。
- 验证方式：在 listen/launch/newContext/newPage 注入失败，断言端口可复用、无遗留浏览器且进程退出。

### B-29 · Kafka Host 探针遗留消费组

- 位置与调用链：`scripts/kafka-host-probe.mjs:50-57` 创建并运行唯一临时组，只 disconnect；`80-87` 的 finally 仅删除 Topic，不删除组，也不兜底关闭 consumer。
- 触发条件：每次探针运行；consumer.connect/subscribe/run 失败时泄漏更明显。
- 实际影响：Broker 持续积累 `dsh-host-probe-group-*` 空组，污染组列表与元数据。
- 证据：静态完整创建/清理链确认，未连接真实 Broker。
- 最小修复方向：把 groupId/consumer 提升到 finally 可见范围，停止并删除临时组；所有失败路径关闭 consumer，删除失败可观测。
- 验证方式：正常、offset 回读失败、consumer 启动失败后检查组已删除且无残留连接。

### B-30 · Redis 回归测试可无限等待 Worker marker

- 位置与调用链：`test/redis-target.test.mjs:161,272` 两处 `while` 轮询 marker 文件均无 deadline，测试也未设置 timeout。
- 触发条件：Worker 因回归未创建/写入 marker。
- 实际影响：测试可永久挂住；`272` 的请求超时不会解开外围轮询，CI 只能依赖外部总超时。
- 证据：静态确认无界循环与请求超时作用域。
- 最小修复方向：统一有界条件等待，超时抛错并保留 marker/Worker 诊断；测试自身设置合理 deadline。
- 验证方式：Worker 不写 marker、写一半、延迟写三种受控路径。

### B-31 · 空区域记录被汇总为 PASS

- 位置与调用链：`scripts/region-ga01-03/report.mjs:30-39` 对空维度保留 N/A，但区域只在任一 FAIL 时失败；`scripts/region-ga01-03/index.mjs:139-151` 据此设置退出码。
- 触发条件：没有记录任何检查项，或所有维度均为 N/A。
- 实际影响：零检查被写成 region PASS，独立区域入口退出 0。npm/CI 当前不调用该区域入口，但人工运行会得到假绿。
- 证据：函数级复现，空记录与全 N/A 均为 PASS。
- 最小修复方向：零项/全 N/A 返回 N/A 或 FAIL，验收门禁不得把未执行转成 PASS。
- 验证方式：空记录、全 N/A、部分 N/A、至少一个 PASS、含 FAIL 五组用例。

### B-32 · M14 V5 缺节点仍通过

- 位置与调用链：`scripts/verify-modules/m14-base.mjs:585-598` 将四个读取结果先 `filter(Boolean)`，再只检查溢出；V4 在 `545-559` 有显式缺项统计，V5 没有。
- 触发条件：primary/input/badgeOk/empty 四个基础件全部缺失或不可见。
- 实际影响：空数组没有 offender，返回 `pass:true`。`verify:m14`/`verify:modules` 会调用，但 CI 不跑；无有效台账时 runner 会降为 UNVERIFIED，不能据此宣称整个模块门禁失效。
- 证据：受控空数组复现 `pass:true`。
- 最小修复方向：校验四个 key 齐全且样本非空，缺失直接失败并报告 selector。
- 验证方式：逐项缺失、全部缺失、正常无溢出、真实溢出。

### B-33 · 消息正文未验证却通过

- 位置与调用链：`scripts/ui-region-acceptance.mjs:695-704` 只断言消息页签 `aria-selected=true`；`body.trim().length >= 0` 恒真，正文为空、未渲染或定位错误都得到空串。
- 触发条件：点击“消息”后正文未渲染，或结果网格定位错误。
- 实际影响：`test:region` 可对该项判 PASS；CI 当前不跑 region。
- 证据：条件恒真，受控空正文仍 PASS。
- 最小修复方向：定位真实消息视图，断言可见、正文非空及契约内容；空正文必须失败。
- 验证方式：正常消息、空消息、错误视图、未渲染、定位缺失。

### B-34 · 页面运行异常不决定验收退出码

- 位置与调用链：`scripts/ui-behavior.mjs:161-163,1224-1240` 和 `scripts/ui-whole-page-acceptance.mjs:162-175,694-707` 收集 pageerror/console.error，但退出码只看断言失败。
- 触发条件：页面抛异常或 console.error，而现有 DOM 断言仍通过。
- 实际影响：报告有错误但流程仍绿。`test:behavior` 在 CI，因此这是实际阻断链上的假绿；整页脚本当前无 npm/CI 调用。
- 证据：静态完整汇总与退出码确认。
- 最小修复方向：未批准页面异常进入失败项和退出码；console 噪声使用明确白名单。
- 验证方式：注入 pageerror/console.error，断言报告和退出码都失败；白名单噪声仍可通过。

### B-35 · 锚点与模块证据可假绿

- 位置与调用链：`scripts/anchors-check.mjs:533-556,708-784` 的 FILE-MISSING、NO-FRAGMENT、DRIFT 不决定退出码；`scripts/verify-modules/_runner.mjs:692-707` 复用台账时只比较 file/find 并检查原文仍存在。CI 在 `.github/workflows/ci.yml:28-32` 明确排除 params/anchors。
- 触发条件：目标文件/片段缺失，或 find 未变但 replace、断言语义和依赖已改变。
- 实际影响：缺失证据不阻断，旧变异取证可被误认为当前实现证据。当前 anchors 扫描退出 1 是 MISMATCH 导致，并非这些状态被阻断；runner 的 `--mutate` 仍会执行改坏→红→还原→绿，不能把整套变异机制说成无效。
- 证据：只读扫描确认当前失败来源；静态确认常规台账校验范围。
- 最小修复方向：严格门禁纳入缺失/未覆盖并在迁移后启用 CI；台账绑定 replace/断言指纹，或对关键项重跑变异。
- 验证方式：删除锚点目标、替换实现但保留 find、改断言、改依赖、真实变异五组对照。

### B-36 · Kafka 未知分区 Lag 被合计成精确总量

- 位置与调用链：`src/host/data-sources/kafka/group.mjs:84-103` 对 `uncommitted`、`before-earliest`、`beyond-end` 分区返回 `lag:null`；`src/host/data-sources/kafka/driver.mjs:515-524` 在这些状态下仍可返回 `complete:true`。`src/client/kafka/topic-partitions.tsx:92-106` 汇总时跳过空 Lag，却没有因此取消 `complete`。
- 触发条件：关联组 `gtopic` 请求成功，至少一个分区 Lag 未知，其他分区存在已知 Lag。
- 实际影响：页面把已知部分显示为精确积压，而不是下限；与 B-21 的“整组请求失败”路径不同。
- 证据：函数级复现得到 `uncommitted` 分区 `lag:null`、另一分区 Lag 为 3，当前汇总口径输出 `knownLag:"3", complete:true`，见 `artifacts/review-round2-kafka-null-lag.log`。
- 最小修复方向：任一参与汇总的分区 Lag 未知时令 `complete=false`，保留已知值。
- 验证方式：正常、未提交、早于起点、晚于末尾、非法数值及整组失败对照。

### B-37 · Kafka 成员积压队列取消后仍继续读取

- 位置与调用链：`src/client/kafka/inspection-panels.tsx:311-344` 的 effect 清理只设置 `cancelled`；Worker 的 `while(queue.length)` 不检查取消，`bridge.explorer` 也未传 `AbortSignal`。
- 触发条件：成员面板卸载、切换消费组、同连接 generation 改变或刷新令牌使 effect 重跑，而队列仍有未读 Topic。
- 实际影响：旧结果不会回写，但旧队列继续派发全部剩余 Topic 读取，浪费 Host/Broker 资源；在慢响应或多 Topic 场景尤其明显。
- 证据：静态确认请求参数、队列循环与清理函数完整调用链。
- 最小修复方向：创建 effect 级 `AbortController`，向 explorer 传 signal，并在循环条件检查取消。
- 验证方式：前几个 Topic 延迟返回时切组/卸载，断言旧队列不再新增请求且进行中的请求被取消。

### B-38 · OB standalone 验收可混用旧运行时

- 位置与调用链：`scripts/oceanbase-package-acceptance.mjs:16-18,31,61-64` 打包当前插件后直接解压既存 `artifacts/oceanbase/standalone-modules.tgz`，未重新生成或核对其锁文件 fingerprint，却将 standalone 项标为 PASS。`package.json:184,190` 未把运行时生成器串接为该验收前置。
- 触发条件：依赖或锁文件已变化，但 `artifacts/oceanbase/standalone-modules.tgz` 仍是旧版本。
- 实际影响：当前插件可与不匹配的依赖一起通过 standalone 启动检查，形成假绿；普通 npm 安装分支不能证明 standalone 闭包正确。
- 证据：静态确认；生成器 `scripts/pack-standalone-runtime.mjs:19-25,53-57,113` 本就有 fingerprint/receipt 机制，但验收未使用。
- 最小修复方向：验收前调用既有生成器，或校验归档 manifest fingerprint 与当前锁文件一致。
- 验证方式：锁文件变化后故意保留旧归档，验收必须失败；使用当前归档时通过。

### B-39 · JDBC 协议测试可无限等待 Java 退出

- 位置与调用链：`test/oceanbase-bridge.test.mjs:97-102` 等待子进程 `exit`，没有 deadline、测试 timeout 或 `t.after` 强制清理；`package.json:131,186` 的测试命令未设置全局 `--test-timeout`。
- 触发条件：Java 子进程未按预期退出且管道仍被引用。
- 实际影响：`npm test`/`npm run test:ob` 可永久挂住并遗留 JVM，只能依赖外部 CI 总超时。
- 证据：静态确认无界等待与缺失清理；Node 测试默认不提供该用例超时。
- 最小修复方向：增加有界退出等待，并在 `t.after` 中强制终止仍存活的子进程。
- 验证方式：注入不退出子进程，断言测试有界失败且无遗留进程。

### B-40 · Kafka 位点调整并发请求可丢失更新

- 位置与调用链：`src/host/data-sources/kafka/driver.mjs:288-320` 先读取并比较 `expected`，随后调用无期望值的 `admin.setOffsets`；`src/host/connection-scheduler.ts:51-78` 允许同连接最多 3 个请求并发，不保证该动作串行。
- 触发条件：同一 group/topic 的两个调整请求在任一写入前读到相同旧位点，并先后通过 `expected` 校验。
- 实际影响：两次请求都可能返回 `acknowledged:true`，后写覆盖先写，可能造成重复消费或跳过。B-09 讨论运行成员检查竞态，本项是已提交旧值检查与写入之间的丢失更新，修复不能互相替代。
- 证据：无副作用 Admin 桩受控复现，目标 100、200 均成功，最终位点 200，见 `artifacts/review-round2-kafka-offset-race.log`；未连接真实 Kafka。
- 最小修复方向：至少按 group 串行化调整并在写入前复核 expected；跨进程仍需明确 Broker Admin 非 CAS 的限制。
- 验证方式：双请求并发、取消、写入成功但回读失败；真实 Broker 单独验收。

### B-41 · 人工 SQL 取消后已提交前缀回执可能丢失

- 位置与调用链：`src/host/query.mjs:326-360` 顺序执行 Oracle 人工语句并把已完成前缀放入错误对象的 `batch`；`src/host/connection-service.ts:1391-1397` 在取消时立即结束 Host 请求；`src/host/worker-exchange.ts:8-23` 结算后移除 message 监听，Worker 迟到的 batch 无法进入当次结果。`src/host/execution-store.ts:278-294` 对已终态 unknown 只补充带 unknown step 的 steps、知识 SQL steps 或 native envelope，不补充普通人工 SQL 的 batch。
- 触发条件：Oracle 人工脚本已成功执行并提交若干语句，下一条仍在执行时取消或连接中断；这些语句没有先行发送 sqlProgress。
- 实际影响：执行记录保留 unknown，却可能丢失已提交前缀；用户重新运行脚本时无法可靠避免重复提交。普通失败路径会在终态前写入 batch，本项专指取消/中断抢先终态的路径。
- 证据：函数级复现确认终态 unknown 不接受普通 batch，`resultPersisted:false`，见 `artifacts/review-round3-late-batch.log`；完整 Worker 监听链为静态确认。
- 最小修复方向：每条语句完成主动发送可持久化 progress，或取消后允许接收并补充迟到 batch，同时保持 unknown 终态不变。
- 验证方式：首条写入后取消、第二条失败、连接中断三种路径，断言前缀在内存和重载记录中可追踪。

### B-42 · 相同原值行的单元格详情草稿可串行写入

- 位置与调用链：`src/client/cell-detail-viewer.tsx:54-73` 的草稿 owner 只比较 `value` 和 `column`；`src/client/query-result-grid.tsx:237-286` 复用同一详情组件，切换行时只更新属性。应用回调最终到达 `src/client/object-workspace.tsx:492-502` 或 `src/client/sql-workspace-tab.tsx:870-878` 的当前选中坐标。
- 触发条件：在行 A 编辑长文本但未应用，切换到同列且原值完全相同的行 B，再点击“应用到单元格”。
- 实际影响：行 A 的草稿被写入行 B，属于静默覆盖错误单元格。
- 证据：静态确认组件复用、重置条件与当前坐标回调；未运行浏览器。
- 最小修复方向：草稿 owner 增加结果快照/行身份；切换选中单元格时无条件重置，或应用时校验 draft owner 与当前坐标一致。
- 验证方式：同值不同行、同值同列、结果重跑、切 Schema 与主键重复场景。

### B-43 · 旧表结构请求可把索引合并进新表

- 位置与调用链：`src/client/object-workspace.tsx:88-102` 在 identity 变化时递增 `viewEpoch`；`137-173` 的 `loadStructure` 等待旧 `loadMeta` 后无条件调用旧闭包 `loadIndexes`，而 `loadIndexes` 在 await 返回后才读取当前 `viewEpoch`。旧请求因此使用旧 schema/table，却拿到新 epoch 并通过归属检查。
- 触发条件：表 A 的结构加载等待期间切到表 B，A 的后续索引请求晚于 B 返回。
- 实际影响：A 的索引被合并进 B 的 `detail.indexes`，结构展示和维护能力判断可能使用错误元数据。
- 证据：静态确认闭包参数与 epoch 读取时序；未运行浏览器。
- 最小修复方向：`loadStructure` 在 await 后复验原 epoch，失效则不再启动索引；`loadIndexes` 同时捕获并校验目标 identity。
- 验证方式：延迟 A 的 meta/index，切 B 后分别让 A 先返回、A 后返回和失败。

### B-44 · 绑定页签旧保存回执清除新修改的 dirty

- 位置与调用链：`src/client/sql-workspace-tab.tsx:258-300` 保存请求期间仍可编辑 SQL/标题/简介/标签；成功后把请求快照写回 `lastSavedSql`、标题、元数据并无条件 `setDirty(false)`。`174-180` 的 dirty effect 不依赖 `lastSavedSql` ref，不会因保存回执自动重算。
- 触发条件：保存 B 后，在回执前继续改成 C 或修改标题/元数据。
- 实际影响：C 可能被标为干净，关闭保护失效；新标题和元数据也可能被旧快照覆盖。
- 证据：静态确认保存快照、渲染期可变状态与 effect 依赖；未运行浏览器。
- 最小修复方向：保存回执只更新仍等于请求快照的字段，并按当前内容重新计算 dirty；发生新编辑时保留新值。
- 验证方式：延迟保存期间改 SQL、标题、简介、标签、撤销修改和连续保存。

### B-45 · Kafka 多连接树滚动定位可能命中同名对象

- 位置与调用链：`src/client/kafka/catalog-tree.tsx:108-121` 使用全局 `document.querySelector` 查找 `.db-object-sidebar` 内首个同名标签；`src/client/workspace/shell/workbench-shell.tsx:244-274` 可同时挂载多个展开连接的 SourceTree。
- 触发条件：两个 Kafka 连接均展开并有同名 Topic/消费组，在第二个连接选择该对象。
- 实际影响：滚动发生在第一个连接的同名节点，当前连接的目标可能仍不可见；实际选择本身不变。
- 证据：静态确认全局选择器与多树挂载结构；未运行浏览器。
- 最小修复方向：用组件根 ref 限定查询范围，并匹配当前连接的节点身份。
- 验证方式：两个连接同名对象、不同分类同名、快速切换连接。

### B-46 · Kafka ACL 负例接受无关失败

- 位置与调用链：`scripts/kafka-tls-probe.mjs:135-149` 分别添加 Group/Topic deny ACL，随后把 `executeText` 的 `reason === 'error'`、空 `messages` 或任意 reject 都判为 `denied === true`；`scripts/kafka-acceptance.mjs:15-18` 消费该探针输出。
- 触发条件：ACL 已添加，但消费者仍因认证失败、Broker 不可达、超时、运行时错误而拒绝；或者服务正常返回空消息。
- 实际影响：ACL 未生效、测试目标错误或基础设施故障都可能输出 `groupAclDenied/topicAclDenied: PASS`，无法证明拒绝来自预期 ACL。
- 证据：静态确认两条负例的同一谓词吞掉 reject 且不检查错误类别；未运行真实 Kafka。
- 最小修复方向：拒绝路径只接受明确的 authorization/topic authorization/group authorization 类别，并保留成功连接和可读取控制组作为对照。
- 验证方式：预期 ACL 拒绝、无 ACL 正常读取、错误密码、Broker 断开和超时分别运行，断言只有第一类得到 ACL PASS。

### B-47 · 独立 EXE 验收可复用旧构建

- 位置与调用链：`scripts/standalone-package-acceptance.mjs:10-24` 只读取仓库外 `plugin-installer/.pack/state/latest.json` 中 database 包的 `exe.path`，复制后启动；`84-91` 检查运行时清单和进程调用，最终 PASS 不包含当前源码、package 版本、TGZ 或 EXE 哈希绑定。文档 `docs/packaging.md:83-97` 将该命令列为最终独立运行复核。
- 触发条件：修改本仓库后没有重建安装器产物，直接运行该脚本，而 latest receipt 仍指向旧 EXE。
- 实际影响：旧构建可以通过当前 UI/资源/运行时检查并代表当前工作树输出 PASS，形成发布证据断层。
- 证据：静态确认脚本未读取本仓库 package 版本、未执行打包、未比较 EXE/receipt 与当前产物；未运行外部安装器或 EXE。
- 最小修复方向：验收入口先构建或接收明确的当前 TGZ/EXE，校验版本与 SHA-256，并把源码提交/工作树指纹写入 receipt 和结果。
- 验证方式：修改版本或产物后分别运行旧 EXE、新 EXE、哈希不匹配三种情况，只有绑定当前产物时 PASS。

### B-48 · Nacos 实连报告硬编码目标版本

- 位置与调用链：`scripts/nacos-live-acceptance.mjs:10` 仅在错误文案中要求 2.4.3；`16-20` 登录后直接创建 Namespace/权限；`67` 无条件写 `version:'2.4.3'` 并输出 PASS。`docs/nacos-p0-implementation.md:84-86` 把版本、专用容器和所有权作为运行前置约束，但脚本没有查询服务端状态。
- 触发条件：`NACOS_TEST_PORT` 指向其他版本或非预期 fixture，且接口兼容得以让后续断言通过。
- 实际影响：报告把未验证目标记成 2.4.3，历史证据无法证明实际兼容版本。
- 证据：静态确认无版本查询、断言或 receipt 绑定；未连接 Nacos。
- 最小修复方向：登录后读取服务端版本并与预期精确比较，失败即 NOT_RUN/FAIL；结果记录实际版本和 fixture 标识。
- 验证方式：2.4.3、2.4.2、版本接口不可用三种受控回包。

### B-49 · 存储故障验收无界等待 ready

- 位置与调用链：`scripts/storage-fault-acceptance.mjs:17-22` 同时等待子进程 `message` 与 `exit`，没有 deadline；`scripts/storage-fault-child.mjs:8-9` 发送 ready 后靠 interval 保活。`package.json:146` 的 `test:storage-faults` 未设置超时。
- 触发条件：子进程启动后既未发送 ready 也未退出，例如启动导入或持久化路径挂起。
- 实际影响：验收永不进入 catch/finally，无法输出失败报告或清理子进程，只能依赖外部 CI 总超时。
- 证据：静态确认 `Promise.race` 两个事件均可能永不发生，且 finally 不可达；未注入真实挂起子进程。
- 最小修复方向：为 ready 设置有界等待，超时主动终止子进程并抛出明确错误；清理阶段也设置有界退出等待。
- 验证方式：注入不发送 ready 且不退出的子进程，断言脚本有界 FAIL 并无遗留进程。

### Q-09 · Nacos fixture 身份与清理仅靠人工约束

- 位置与调用链：`scripts/nacos-live-acceptance.mjs:12,18-20` 使用固定的 `dsh-reader`/`dsh-writer` 用户、`dsh-p0-read`/`dsh-p0-write` 角色和固定密码；用户创建失败被忽略，角色与权限直接追加。`68` 的 finally 只删除 Namespace 和实例，不删除用户、角色或权限。
- 现有约束：`docs/nacos-p0-implementation.md:84-86` 明确要求指向专用、可写、由本轮所有的 2.4.3 fixture，因此不宣称脚本在遵守该约束时必然损坏生产。
- 残留风险：重复使用 fixture 会累积旧 Namespace 权限；若误指已存在同名主体的实例，创建失败被忽略后仍可继续重置密码/追加权限。程序没有独立的所有权预检。
- 建议：随机化主体名并记录本次创建结果，finally 只清理确认由本轮创建或修改的身份；或要求显式 fixture 标识并在写入前校验。
- 验证方式：空 fixture、重复运行、同名主体已存在三种受控目标，核对权限清单与清理结果。

### B-50 · 生命周期验收无法展开 files glob

- 位置与调用链：`scripts/lifecycle-acceptance.mjs:28-35` 从已安装包读取 `packageJson.files`，逐项传给 `mkdir`/`cp`，没有 glob 展开；`package.json:39-46` 当前包含 `lib/**/*.js.map`、`lib/**/*.mjs.map` 和目录项 `lib/preview`。这些循环位于主 `try`（`54` 行）之前，失败不会进入 `finally`（`70` 行）的 lifecycle-report 写入。
- 触发条件：host 验收已产生 PASS 的隔离 profile，且已安装包的 files 清单含 glob；直接运行 lifecycle 验收。
- 实际影响：在第一次字面 glob 路径处 ENOENT，升级、卸载、回退均不执行，也不产生新的失败报告；旧 PASS 证据容易被误认为生命周期仍通过。
- 证据：主评审用同一 `fs.cp` API 复制 `lib/**/*.js.map` 字面路径，实际得到 ENOENT，见 `artifacts/review-round6-lifecycle-glob.log`；未运行 Desktop/Host 完整生命周期。
- 最小修复方向：用 npm-packlist 或等价 glob 展开实际发布闭包，保留相对路径复制；把构建 stage 与主流程都纳入统一 try/finally 报告。
- 验证方式：至少含一层 map、无 map、目录项和深层文件的受控 files 清单；修复后完整跑升级→卸载→回退。

## Q、D 与合理怀疑

### Q-01 · Redis 写命令确认策略待产品确认

- 位置：`src/client/redis/workspace.tsx:96-100`。
- `runText` 直接调用 `bridge.executeText`，DEL/FLUSHALL/MSET/SET 没有确认框。命令控制台可能有意提供直接执行体验，因此不把“缺少确认”直接定为缺陷；但高风险命令至少应有清晰预览、危险提示或可配置确认。

### Q-02 · Kafka 目录变化下的游跳页残留风险

- 位置：`src/host/data-sources/kafka/inspection.mjs`。
- 候选页部分失败时，下一页可能重复已返回对象；列表在游标分页期间变化也可能遗漏。当前响应已有警告，因此保留为 Q，不冒充无提示缺陷。若要降低风险，应改为稳定快照或按稳定键去重并明确一致性窗口。

### Q-03 · Nacos 草稿跨代次保留需要明确产品语义

- 位置：`src/client/nacos/workspace.tsx:136-177,337-361`。
- 同一连接 ID 重连后，本地草稿和新建状态会保留；脏草稿会显示“已保留草稿”和远端差异，旧预览也会因 scope 变化被清除。当前代码不是无提示的静默发布，因此不定为 B。
- 待确认：产品是否允许把同一逻辑连接的旧草稿带到新 generation。若允许，应在 UI 明示草稿归属；若不允许，则按完整 owner 隔离并在代次变化时要求确认丢弃。
- 验证方式：有/无脏草稿、新建中、重连、切换详情/编辑的浏览器用例。

### Q-04 · execution-latest 的 revision 断言无效

- 位置：`test/database-ai.test.mjs:700-704`。
- `queried.executionId` 为真时，右侧再次读取 `latest.execution.queryRevision` 并自比较；为假时还可能 `undefined === undefined`。执行 ID 和结果行仍有断言，因此不是整条测试无效。
- 建议：与执行前文档 revision 或执行结果携带的已知 `identity.queryRevision` 比较。

### Q-05 · 并发配额测试实际串行

- 位置：`test/database-lifecycle.test.mjs:223-229`。
- 标题声称 atomic across concurrent opens，但循环逐次 `await service.open`，19 次调用完全串行。生产当前在首个 await 前同步预留，测试仍无法证明这一点。
- 建议：改为 `Promise.allSettled` burst，并分别断言成功数、失败原因和最终 live 数。

### Q-06 · DML 取消测试是函数级而非入口级证据

- 位置：`test/root-repair.test.mjs:216-227`。
- 测试执行的是从生产 `query.mjs` 截取的 `executeDml` 源码，不是复制实现，因此能捕获取消后未 destroy、误写等函数级回归；但 `new Function` 注入依赖、绕过 import 和真实调用链，源码边界变化也会影响测试。
- 建议：保留函数级用例，同时直接 import 生产入口并注入端口，补一条入口集成回归。

### Q-07 · 独立归档与安装验收证据不完整

- 位置：`scripts/pack-standalone-runtime.mjs:53-61,77-90,112`；`scripts/verify-install.mjs:78-130`；`scripts/install-desktop.mjs:4-8`。
- 缓存命中会复制同一归档，但缓存 miss 未规范化文件顺序、mtime、uid/gid、mode，不能保证冷构建字节一致；未实跑两次独立冷构建。
- 安装校验只对 `lib/client.js` 做内容哈希，另验版本和 mtime；CI 的 package-closure 补查必需文件与相对导入闭包，但不等于逐文件安装哈希。
- Desktop 安装依赖仓库外 `../../plugin-installer`，缺失即失败。三者均非 CI 门禁，因此列为 Q，不冒充当前 CI 已坏。
- 建议：确定性 tar 加双冷构建 SHA；按发布闭包逐文件校验；将安装器纳入仓库或明确版本化外部依赖并预检。

### Q-08 · OB 实连验收缺配置时跳过退出码待明确

- 位置与调用链：`scripts/oceanbase-acceptance.mjs:10-15` 缺少 OB 环境变量时写 `NOT_RUN` 报告并 `process.exit(0)`；`package.json:187` 直接执行该脚本。
- 触发条件：运行 `npm run test:ob-live` 但未提供连接配置。
- 实际影响：调用方若把退出码当作“实连已执行”，会得到假绿；当前文档 `docs/datasource/oceanbase-oracle.md:45` 明确允许无配置只写 NOT_RUN，因此不认定为当前缺陷。
- 证据：实际复现退出码 0，报告见 `artifacts/review-round2-ob-live-skip.log`。
- 最小修复方向：明确跳过策略；若要求强制实连，可增加显式 allow-skip 参数，否则保留现状并让 CI 显式检查报告状态。
- 验证方式：无配置、显式允许跳过、强制实连三种模式分别核对报告与退出码。

### D-01 · Host 就绪口径漂移

- 位置：`src/host-contract.ts:9-13,33-37`。
- 静态 readiness 为 `maintenanceEnabled:false`，运行状态只要 runtime available 就设为 true。当前 src 未找到消费者，不能宣称权限绕过；应统一常量、运行状态与文档口径，或明确前者是发布基线而非运行能力。

### D-02 · 打包文档遗漏 preview CSS 文件

- 位置：`docs/packaging.md:165-169`。
- “`package.json` 的 `files` 不含任何 `.css`”只对直接字面项成立；`package.json:46` 包含 `lib/preview`，构建会生成 `lib/preview/preview.css`，它随目录进入发布包，并由 `src/serve.ts:21` 和 standalone 路由实际提供。
- 影响：排障时可能误判 preview.css 缺失或删除必要产物；当前 build、pack closure 与 standalone HTTP 资源检查均通过，不是资源缺失缺陷。
- 建议：分别说明客户端 `style.css` 内嵌于 `lib/client.js`，standalone `preview.css` 是 `lib/preview` 下的独立发布文件。

### S-01 · Nacos 历史 MD5 缓存键可能不足

- 位置：`src/client/nacos/workspace.tsx:229-265`。
- `pageKey` 仅由历史 ID 列表组成。如果不同 namespace/group/dataId 可返回相同历史 ID，旧 MD5 会复用；但 Nacos 历史 ID 可能全局唯一，缺少证据。重新评估条件：确认服务端历史 ID 唯一性，或构造跨配置同 ID 的受控回包。

## 明确保留项与否决项

- **保留按连接 ID 隔离的 RetainedWorkspaces。** Kafka/Redis 的“跨连接结果泄漏”不成立；各 pane 的内存 Map 不共享。B-18/B-21/B-22 只讨论同连接代次、DB、Topic 或 Key 复用。
- **撤销 B-20 的稳定旧页展示结论。** `KafkaTopicGroups` 在 `overview.tsx:301` 按 Topic 设置 `key`；连接 identity 变化会通过 `resetDetails()` 清空 `selected`，不将该瞬态路径列为确定缺陷。
- **保留 Kafka channel 的 Map 引用移交。** `fresh.channels = runtime.channels` 与清理闭包引用同一 Map，不存在旧 Map 残留缺陷。
- **否决连接搜索“3/2”计数缺陷。** total 单调增长且 finally 强制 `total >= done`，当前代码不会产生该计数。
- **不把 Redis Key 补全 30 条上限直接判为缺陷。** `complete` 表示 SCAN 是否结束；单页 cursor=0 时即使丢弃多余候选，也不存在尚未扫描的页。集群剩余节点和非零 cursor 已走 partial。
- **保留 Host/shared 门面、类型文件、实验与测试夹具。** 静态生产不可达不等于死代码；esbuild 入口与 TypeScript 文件闭包交叉核对后，没有仅凭零引用可删的 src 文件。
- **保留有意重复与平台差异。** 全仓 1178 个代码/CSS/JSON 文件的 SHA-256 精确重复扫描为 0；相似片段不据此合并。
- **不手改生成站点包。** `site/demo/app.js` 仍含旧 `runProgress`/rail 代码，但它是生成物且当前 package scripts 没有明确再生命令；不以手改生成包冒充源码清理。
- **否决“GA-11 必然类型错误”。** `scripts/region-ga10-11/ga11.mjs:426-430,455-456` 调用的是本文件接收数组的 `verdictOf`，不是 `lib.mjs` 接收 dimensions 对象的同名函数。当前四组硬编码非空；仅空数组会 PASS，属于 B-31 同类防御问题，不是当前可触发类型错误。

## 已执行的 C 类冗余清理

### C-01 · 删除 6 个仅有声明的导出

以下符号在删除前对全仓（排除 node_modules）精确搜索，均只出现在声明处：

1. `scripts/region-ga01-03/measure.mjs`：`getBoxes`
2. `scripts/lib/acceptance-shared.mjs`：`unionRect`
3. `scripts/lib/css-freshness.mjs`：`writeStyleCss`
4. `src/host/data-sources/oracle/template-ast.ts`：`OracleTemplateAst`
5. `src/client/kafka/catalog-stats.ts`：`kafkaLagLabel`
6. `src/client/kafka/group-summary.ts`：`kafkaLagStateTone`

### C-02 · 删除未渲染的 rail/runProgress 传参链

- 删除 `ExecutionWorkbench` 从未解构/渲染的 `rail` 属性。
- 删除四个调用方的 `rail={...}`：SQL Run、Kafka Query、Source Workspace、Knowledge Library。
- 删除 `sqlRunRail` 实现，以及 `SqlRunWorkspace`/`SqlWorkspaceTab` 的 `runProgress` 属性和仅服务于该属性的 import。
- `formatSqlBatchStatus` 仍有结果页脚和执行 Hook 使用，因此保留。

### C-03 · 删除 releaseOwner 的永久假分支

- `src/host/connection-service.ts` 的 `#tests` 不再记录 owner。
- 删除 `releaseOwner` 中遍历 `test.owner === session` 的不可达取消分支。
- 保留请求 owner 取消、执行文档释放，以及 dispose/正常 Worker 生命周期所需的 `#tests`。

### C-04 · 删除验收脚本中的恒真分支与重复断言

- `scripts/installed-sql-text.mjs` 的 `allowed=true` 使所有状态和值断言都只检查允许分支，并引用未定义的 `before`；改为直接断言已授权的预期行为。
- `test/database-host.test.mjs` 删除紧邻重复的 `database_execute_sql` 存在性断言。
- 这两处是死分支/重复代码清理，不改变既有通过路径，也不用于掩盖失败。

### C-05 · 清理验证

- 删除后重新搜索：源码无 `sqlRunRail`、无 `rail={` 调用；被删导出无残留引用。
- TypeScript Host/Client `--noUnusedLocals --noUnusedParameters` 均为 0。
- 未修改任何测试来掩盖回归。

### C-06 · 第二轮冗余复核无可安全删除项

- 对 `src/` 与 `scripts/` 的 TS/TSX/JS/MJS 导出做全仓标识符计数，仅在声明处出现的导出候选为 0。
- 第一轮已执行的 Host/Client `--noUnusedLocals --noUnusedParameters` 均为 0；未把静态零引用、相似实现、平台差异、测试夹具或动态入口当作删除依据。
- 独立冗余审计子任务因模型服务额度中断，未产生结论；以上为主评审亲自补做的扫描与人工边界核查。
- 本轮因此没有新增产品代码删除，也没有为凑清理数量修改测试或生成物。

### C-07 · 第六轮冗余复核无可安全删除项

- 发布清单与测试保护的入口不能按源码 import 计数删除；`sql-lex.mjs` 别名与 Node 20/禁用 TS stripping 回退均有独立契约。
- 第六轮没有发现可通过动态入口、包清单、测试、文档和仓库外使用全量核查后删除的冗余，因此不新增产品代码删除。

## 验证记录

### 已执行命令与结果

| 命令 | 结果 | 说明 |
| --- | --- | --- |
| `npm run check:type-only-deps` | PASS | 3 个 type-only 依赖边界通过 |
| `npm run typecheck` | PASS | Host + Client |
| `npm test` | PASS | 1798 tests，1798 pass，0 fail/cancelled/skipped/todo |
| `npm run build` | PASS | Host ESM、DSH client factory、preview、standalone server |
| `npm run style:freshness` | PASS | style.css 与分片一致 |
| `npm run style:build:check` | PASS | 三份 CSS 生成物与分片一致 |
| `npm run test:package-closure` | PASS | 3/3；146 files；relative imports/module loader/manifest PASS |
| `npm run style:gate` | FAIL | 既有 `style:owner` 失败，链未进入 build check；已单独执行 build check |
| `npm run test:sql-workspace` | NOT_RUN | Playwright Chromium 可执行文件缺失，未安装浏览器 |

最终验证日志位于 `artifacts/review-2026-11-28-final-{test,typecheck,deps,build,package,style,freshness,style-build}.log`；基线日志位于 `artifacts/review-2026-11-28-baseline-*.log`。

两轮追加复核后重跑：`npm test` 为 1798/1798 PASS、0 fail/cancelled/skipped/todo；`npm run typecheck` PASS。日志为 `artifacts/review-round2-final-test.log` 与 `review-round2-final-typecheck.log`。该阶段未改产品代码，首次清理后的 build/deps/package closure 结果仍对应同一产品工作树。

五轮追加复核结束后再次实跑：`npm test` 为 1798/1798 PASS、0 fail/cancelled/skipped/todo（233.9 秒）；`npm run typecheck`、`npm run check:type-only-deps`、`npm run build`、`npm run test:package-closure`（3/3，146 files）、`npm run style:freshness`、`npm run style:build:check` 均 PASS。日志为 `artifacts/review-round5-final-test.log` 与 `artifacts/review-round5-final-validation.log`。这些结果不替代真实数据库、Broker、Nacos、独立 EXE、Desktop 或 Host 验收。

### 样式门禁差异

- 基线：50 个 `foreign-file`；清理后：50 个。
- 数量相同但集合不完全相同：本轮删除旧脚本导出使 `scripts/region-ga01-03/measure.mjs` 进入变更集，新增一条 foreign-file；基线内的 `src/client/workspace/shell/browser-window.ts` 不再出现在当前变更集。
- 没有修改模块归属、changed-files 基线或豁免规则来掩盖失败。不能把“数量相同”表述为“门禁全绿”或“零增量”。

### 受控测试

- 单测与包闭包为当前工作树实跑。
- SQL/Shared/NoSQL 复现使用驱动、Admin、Client 和纯函数桩，不是真实服务。
- 工程分区通读 401 个项目文件：scripts 159、test/fixtures/helpers 229、JDBC 源码/pom/.gitignore 4、workflow 1、根配置与构建安装文件 8；该计数不含第三方 license 文本和 sources jar。
- 复现摘要：`artifacts/review-2026-11-28-sql-repro.log`、`shared-repro.log`、`nosql-repro.log`。

### 真实数据库

- **NOT_RUN。** 没有连接或修改真实 MySQL、Oracle、OceanBase、Redis、Kafka、Nacos。

### 发布包

- 已运行包闭包检查；未执行 `npm pack` 发布、未上传、未安装。

### 安装版 Desktop / 宿主

- **NOT_RUN。** 未安装 tgz，未在真实 DSH Host 或 Desktop 中验收。

### 失败、跳过、取消与 NOT_RUN

- 单测：0 fail、0 skipped、0 cancelled。
- 样式门禁：FAIL，见上。
- SQL Workspace 浏览器验收：NOT_RUN，缺少 `chromium_headless_shell-1243`。
- 真实数据库、真实 Broker/注册中心、Desktop、真实 Host：NOT_RUN。

## 建议顺序

1. **先修数据/归属正确性：** B-01、B-02、B-03、B-04、B-26、B-42。它们可能静默写错目标、让生命周期失真或把敏感错误原文落盘；B-42 必须先补相同原值不同行的浏览器回归。
2. **再修执行与结果链：** B-05、B-06、B-07、B-08、B-17、B-18、B-22、B-41、B-43、B-44。先补身份和字节级回归，再改实现。
3. **再修资源与并发：** B-09、B-10、B-24、B-27—B-29、B-37、B-40，以及 B-19—B-21、B-36 的可见性/完整性问题。B-09 与 B-40 分别处理运行成员竞态和旧值检查后的丢失更新。
4. **随后修目录与格式：** B-11—B-16、B-23、B-25、B-45。
5. **补齐验证可信度：** B-30—B-35、B-38、B-39、B-46—B-50；Q-04—Q-06 先修断言、并发和入口证据，Q-07 再补独立归档/安装验收。B-46—B-50 均应在真实环境单独验收，不能仅凭静态复核声称已修复。
6. **暂缓项：** Q-01 先确认产品策略；Q-02 保持现有警告；Q-03 先确认 Nacos 跨代次草稿语义；Q-08 先明确 OB 实连跳过策略；Q-09 先固定 fixture 身份与清理策略；S-01 先验证历史 ID 唯一性；D-01 单独核对契约，D-02 修正文档表述即可。
7. **不启动大规模重构。** 本轮没有证明需要 R/A 类改造；先让缺陷可复现、可独立回滚，再讨论职责边界。

## B 类修复结果（2026-11-30）

本节记录“修复”请求的实施与验证边界。B-20 已撤销，不纳入修复数量；Q/S 产品策略与证据不足项未改动。修复没有提交、推送、发布或安装。

### 已实施并通过受控回归

| 项目 | 修复内容 | 主要证据 |
| --- | --- | --- |
| B-01—B-08 | Oracle/OB Schema 切换失败即中止；Redis 原子新建与正确路由；稳定 Navicat 来源；发起方约束；Unicode/字节与 GEO 判定 | `artifacts/review-fix-b01-*`、`b02-*`、`b03-*`、`b04-*`、`b05-b06-*`、`b07-b08-*` |
| B-09、B-40 | Kafka 位点调整按连接/组/Topic 串行化；写入前二次检查运行成员和 expected；排队取消可移除，已派发写等待原生结算且不重试 | `artifacts/review-fix-b09-b10-b11-b23-b29-b35-b36-b38-b40-b46-b47-b48-b50-after.log` |
| B-10、B-29 | PEEK 临时组在停止/断开后尽力删除；启动失败、取消、删除超时均有边界；Host 探针清理临时消费者、组、Topic 和生产者 | 同上；`test/kafka-worker.test.mjs`、`test/kafka-host-probe.test.mjs` |
| B-11 | MySQL 纳入当前角色及角色继承；Oracle 纳入 `session_roles`、`role_tab_privs` 与角色继承；不可读时返回 unknown | 同上；`test/maintenance-transaction.test.mjs`；`artifacts/review-fix-b11-b36-supplement.log`（36/36） |
| B-12、B-15 | Properties 保留语义尾随/转义空白；连接命令使用 POSIX 单引号转义并经真实 `bash -n` 与 round-trip 验证 | `artifacts/review-fix-b12-*`、`b15-*` |
| B-13、B-14、B-25 | 二进制 Kafka 导出禁用命令体；Navicat 查询预算改 UTF-8 字节；Redis DOCS 仅接受明确 ACL 拒绝 | `artifacts/review-fix-b13-b14-b25-after.log` |
| B-16、B-19、B-21、B-45 | 草稿失败解锁；目录失败可重试；部分消费数据不伪装完整并禁用筛选；多连接滚动限定组件根与对象身份 | `artifacts/review-fix-b16-b19-b21-b45-after.log`，四项浏览器用例均 PASS |
| B-17、B-18、B-22、B-42 | 维护、Redis 写回、HLL/Bloom 与单元格草稿绑定结果快照、代次、Key 或行列身份；迟到回执复核归属 | `artifacts/review-fix-b17-*`、`b18-b22-*`、`b42-*` |
| B-23 | Oracle 501 行索引/约束探测标记 partial，不再作为完整字典缓存或展示 | `artifacts/review-fix-b09-b10-b11-b23-b29-b35-b36-b38-b40-b46-b47-b48-b50-after.log` |
| B-24、B-27 | MySQL SHOW 探测使用元数据超时并仅缓存明确不支持；JDBC 原子预留进行中与活跃会话配额，失败/取消/重复关闭正确释放 | `artifacts/review-fix-b24-after.log`、`b27-after.log` |
| B-26 | Redis 读取失败历史只保存固定安全文案，不落原生 Key/载荷原文 | `artifacts/review-fix-b26-*` |
| B-28 | 浏览器启动失败进入统一清理，按 page→browser→server 关闭并返回非零；端口可立即重用 | `artifacts/review-fix-b28-after.log`；整页夹具导航失败清理回归 `artifacts/review-fix-b28-whole-page-cleanup-final.log`（8/8） |
| B-30、B-39、B-49 | Redis marker、Java 子进程和存储故障子进程的等待/清理均有界；挂起夹具会有界失败且无遗留进程 | `artifacts/review-fix-b27-b39-ob-after.log`、`b49-storage-after.log` |
| B-31—B-34 | 区域汇总不再把空/N/A 记 PASS；V5 必需部件必须可见；消息页签必须验证真实结果正文；page error 与未批准 console error 阻断验收 | `artifacts/review-fix-b31-b34-after.log`（7/7）；GA-06 region 与 behavior 复跑；整页最终 `artifacts/review-fix-b34-whole-page-last.log`（19 PASS / 1 FAIL / 7 SKIP，pageErrors 为空） |
| B-35 | anchors 的 DRIFT/MISMATCH/NO-FRAGMENT/FILE-MISSING 均决定退出码；变异台账绑定 replace、断言与源码树指纹 | `artifacts/review-b35-engineering-tests.log`、`review-b35-anchors-strict.log` |
| B-36 | 任一参与汇总的分区 Lag 未知即 `complete=false`，已知值只作为下限展示 | `test/kafka-inspection.test.mjs`；`artifacts/review-fix-b11-b36-supplement.log`（36/36） |
| B-37 | 成员积压队列使用 effect 级 AbortController；切组后停止取下一 Topic，迟到结果不回写 | `artifacts/review-fix-b37-after.log`：`started=4, aborted=4` |
| B-38 | OB 包验收核对 standalone 归档 manifest 与当前锁文件、平台、架构、Node 主版本和依赖集合 | `test/acceptance-gates.test.mjs`；完整包验收 NOT_RUN |
| B-41 | 人工 SQL 每条语句主动发布可持久化 progress；取消/失败保留已提交前缀 | `artifacts/review-fix-b41-*` |
| B-43、B-44 | 表结构加载复核 epoch/identity；保存回执只更新仍等于请求快照的字段并重算 dirty | `artifacts/review-fix-b43-*`、`b44-*`；定向 SQL Workspace 浏览器用例 PASS |
| B-46 | Kafka ACL 负例只接受明确 authorization/group/topic authorization 类别，不再接受任意 reject 或空结果 | `test/acceptance-gates.test.mjs`；真实 Kafka NOT_RUN |
| B-47 | 独立 EXE 验收拒绝 `latest.json`，要求显式当前 TGZ/EXE 与 manifest，并绑定版本、SHA-256、源码/工作树指纹 | `artifacts/review-b47-standalone-not-run.log`：无当前产物时 NOT_RUN |
| B-48 | Nacos 登录后读取服务端版本，必须精确为 2.4.3，报告记录实际版本与 fixture | `test/acceptance-gates.test.mjs`；真实 Nacos NOT_RUN |
| B-50 | 生命周期验收展开 `files` glob/目录并保留相对路径；预阶段失败也写入报告 | `test/acceptance-gates.test.mjs`；完整 Desktop/Host 生命周期 NOT_RUN |

### 明确残余边界

- **Kafka Admin 非 CAS。** B-09/B-40 的串行化和二次检查只覆盖同一 Worker 运行时；跨进程仍不能把 Admin API 当作原子 CAS。B-37 已阻止后续 Topic 派发并丢弃迟到结果，但已发出的 KafkaJS Admin 请求不能保证被 Broker 强制中断。
- **anchors 存量债务未迁移。** 严格门禁现会正确失败；当前 live 扫描仍有 573 个阻断项（DRIFT 151、MISMATCH 256、NO-FRAGMENT 159、FILE-MISSING 7）。未修改归属、基线或豁免规则掩盖，也未在未获授权时启用 CI 阻断。
- **浏览器既有失败未伪装通过。** 完整 SQL Workspace 验收仍在等待 `SQL-2` 时超时；whole-page 的 LA-02 toast/结果网格重叠断言仍失败。新增定向用例独立通过不等于整套验收全绿。
- **样式门禁仍失败。** `style:owner` 仍为 50 个 foreign-file；数量与基线相同但集合有变化，不能声称零增量。
- **冻结设计参数门禁仍失败。** `params:check` 发现 `ui-redesign-main-v2.html` 与 `ui-redesign-narrow-v2.html` 和 `frozen.json` 的 SHA-256 不一致；两份设计稿在本轮开始前已有工作树修改，本轮未改文件或台账。证据：`artifacts/review-fix-final-params.log`。
- **真实环境未验收。** MySQL、Oracle、OceanBase、Redis、Kafka、Nacos 实连，OB/独立 EXE 完整包验收，Desktop 与真实 Host 均为 NOT_RUN。B-38/B-46/B-48/B-50 当前证据是受控门禁测试，不替代真实环境结果。

## 漏检复盘与规范补充（2026-11-30）

复审基线：分支 `cleanup/d0-redundancy`，HEAD `6489dd250f26a2172337f73252cfad1d9c8ad45a`；工作树已有大量用户修改和未跟踪文件，本轮结论对应工作树，不代表 HEAD。此前“全量评审”证明了文件覆盖面，但没有证明状态、时序和失败路径的深度；B-01—B-50 中多项是在修复阶段才被确认的。

### 仍然漏检的根因

| 根因 | 典型漏检 | 已落地的避免规则 |
| --- | --- | --- |
| 只审正常路径，没有状态转换矩阵 | B-21 部分消费数据仍可筛选；B-36 未知 Lag 被汇总成健康状态 | 章程 4.4：success/failure/cancel/timeout/retry/partial/empty/stale/reconnect/concurrent 逐项回答 |
| 只读当前函数，没有沿异步调用链核对归属 | B-18、B-22、B-42、B-43、B-44 的迟到回执覆盖新数据 | 每次 `await`、回调和订阅后复核 connection/generation/Key/快照/sequence/行列身份 |
| 把第三方 API 当成原子或可中断 | B-09、B-40 的 Kafka Admin 竞态；B-37 已派发请求无法强制停止 | 明确外部能力边界；本地串行化不得宣称跨进程 CAS |
| 把 unknown/partial/truncated 当成确定值 | B-23 的 501 行字典截断；B-36 的 Lag 完整性 | 完整性是一等状态；不完整数据不得启用完整态筛选或结论 |
| 忽略平台与协议语义 | B-12 Properties 空白、B-15 POSIX 引号、B-24 MySQL 元数据超时 | 对字节、空白、转义、超时和平台命令增加真实 round-trip/边界测试 |
| 资源清理只覆盖成功路径，等待无上界 | B-28、B-30、B-39、B-49 的启动失败、取消和挂起清理 | 获取资源后立即进入 `try/finally`；关闭顺序、超时和失败退出码必须可验证 |
| 验收脚本可以自证或接受陈旧证据 | B-31—B-35、B-38、B-47、B-48、B-50 | 门禁反向变异、故障注入、源码/产物/版本/哈希绑定；`latest` 不能当构建证据 |
| 交互评审只检查元素存在，未检查对象边界 | B-45 多连接同名 Topic 滚动串根；B-16/B-19 失败后无法再次操作 | 检查 disabled/retry/focus/scroll 与当前对象身份，不只看可见性 |
| 用测试数量代替行为证明 | 多处修复最初只有新实现测试，缺少旧实现失败证据 | 缺陷回归先旧失败、修复后新通过；关键门禁必须证明会失败 |

### 本轮评审范围调整

- 重点：功能正确性、性能与资源、冗余减少、可扩展性、交互友好。
- 隐私安全类只登记，不深入、不修改；既往报告中的相关条目保留原状态，本轮不重新认定或修复。
- 评审本身只读；发现不自动授权修复、删除、提交或发布。具体规则已写入 `docs/code-review-charter.md` 的 2.1、4.4、4.5、5 和 7 节。

### 最终分层验证（2026-11-30）

| 层级 | 最终结果 | 证据 |
| --- | --- | --- |
| 全量单元/受控集成 | **1903/1903 PASS，0 FAIL** | `artifacts/review-fix-final-unit-last.log` |
| 补充定向回归 | Kafka 修复批次 **113/113**；角色权限与 Lag 完整性 **36/36**；最终共享权限实现、结构门禁与运行时守卫 **34/34**；浏览器清理 **8/8** | `artifacts/review-fix-b09-b10-b11-b23-b29-b35-b36-b38-b40-b46-b47-b48-b50-after.log`、`artifacts/review-fix-b11-b36-supplement.log`、`artifacts/review-fix-final-targeted.log`、`artifacts/review-fix-b28-whole-page-cleanup-final.log` |
| 类型与依赖边界 | Host/Client typecheck PASS；3 个 type-only 依赖声明、解析和类型入口编译 PASS | `artifacts/review-fix-final-typecheck-rerun.log`、`artifacts/review-fix-final-type-only-deps-rerun.log` |
| 构建 | Host ESM、DSH Client、隔离预览与 standalone server 构建 PASS | `artifacts/review-fix-final-build.log` |
| 包闭包 | 运行时映射、相对导入、模块加载、manifest 均 PASS；146 个文件，6,507,743 字节 | `artifacts/review-fix-final-package-closure.log` |
| CSS 与差异 | freshness PASS；生成物一致性 PASS；`git diff --check` PASS | `artifacts/review-fix-final-freshness-rerun.log`、`artifacts/review-fix-final-style-build-rerun.log`、`artifacts/review-fix-final-diff-check-last.log` |
| 定向浏览器 | B-16/B-19/B-21/B-45 四项 PASS；B-37 切组取消 `started=4, aborted=4` PASS；GA-06 region 与 behavior PASS；B-44 定向保存回执 PASS | `artifacts/review-fix-b16-b19-b21-b45-after.log`、`artifacts/review-fix-b37-after.log`、`artifacts/review-fix-b33-region-ga06.log`、`artifacts/review-fix-b34-behavior-ga06.log`、`artifacts/ui/sql-workspace/run-sa9kSg/report.json` |
| 整页浏览器 | **19 PASS / 1 FAIL / 7 SKIP**；唯一失败为既有 LA-02，`pageErrors=[]`，进程正常退出 | `artifacts/review-fix-b34-whole-page-last.log` |
| 静态/存量门禁 | `style:owner` **50 个 foreign-file**；严格 anchors **573 个阻断项**；`params:check` **2/3 份设计稿哈希不一致** | `artifacts/review-fix-final-style-owner-rerun.log`、`review-b35-anchors-strict.log`、`artifacts/review-fix-final-params.log` |

以上是受控环境结果，不代表真实服务、Desktop、真实 Host 或完整发布验收通过。本轮未提交、推送、发布、安装依赖/浏览器，也未启用 CI 阻断。

## 修复后重点复审（2026-11-30）

本轮按用户最新范围执行一次只读复审，不再追加轮次。四个互不重叠分区为 Host 执行、数据源运行时、打包与扩展性、Client 状态链；主评审独立读取关键调用链，并用内存夹具复现 OceanBase、Redis、Kafka 三条候选。结论仍对应当前工作树，不代表干净 HEAD。**本轮未修改产品代码、测试、配置或门禁，未删除文件，也未实施新发现修复。**

### 新发现总表

| ID | 类别 | 严重程度 | 证据等级 | 结论 |
| --- | --- | --- | --- | --- |
| B-51 | B | 中 | 已复现 | OceanBase Oracle 维护权限不读取角色及角色继承，角色授权被误报为无权限 |
| B-52 | B | 中 | 已复现 | Kafka 合法名称 `__proto__` 写入普通对象时丢失 own metadata，目录序列化缺少该对象元数据 |
| B-53 | B | 中 | 已复现 | Redis COUNT 只是提示值，集合单页可无界构造；嵌套截断未传到外层，超过 256 字段时 HTTL/GEOPOS 被跳过 |
| B-54 | B | 中 | 静态确认 | MySQL 流式读取因传输/字段上限提前结束时查询仍存活，普通错误路径却把不确定会话 release 回池 |
| B-55 | B | 低 | 静态确认 | MySQL 首次表目录和 Schema 概览各重复执行一次全库 `SHOW FULL TABLES` |
| B-56 | B | 高 | 静态确认 | SQL 多结果运行中关闭结果或清空工作区会递增 runSeq，finally 不再清 busy，执行永久禁用 |
| B-57 | B | 中 | 静态确认 | Oracle 结果切换/卸载即释放 LOB 引用，其他结果及归档仍保留该结果，切回后续读和下载失败 |
| B-58 | B | 中 | 静态确认 | 归档结果保留完整结果数据但不计入 32 MiB 工作区预算，最多十套结果可绕过驱逐策略 |
| B-59 | B | 中 | 静态确认 | Kafka 单组统计失败不计 partial，全量失败仍 ready 且缓存，Topic Lag 可被显示成精确值且无法重试 |
| B-60 | B | 中 | 静态确认 | Kafka 统计状态未绑定连接 key，新代次请求 pending 时可继续展示上一代连接统计 |
| Q-10 | Q | 低 | 静态确认 | standalone 验收只要求 `lib/serve.js` 存在，不验证 lib 对应当前源码；手动运行可接受陈旧产物 |
| Q-11 | Q | 低 | 静态确认 | Host 验收收集 console error 但未设置批准白名单或阻断断言，诊断字段可能记录错误仍判 PASS |

### 关键证据与影响

#### B-51：OceanBase 角色权限语义不完整

- 位置：`src/host/data-sources/oceanbase-oracle/maintenance.mjs:12-17`。
- 该实现只查询 `all_tab_privs`，没有 Oracle 模块已有的 `session_roles`、`role_tab_privs`、`role_role_privs` 和 unknown 收口；查询失败也直接返回三个 false。
- 内存夹具给普通用户授予 `APP_ROLE`，角色拥有目标表 INSERT/UPDATE/DELETE；实际返回三个 false。同形夹具在共享 Oracle 实现应返回三个 true。
- 影响：维护按钮被错误禁用；catch 路径还把“无法确认”伪装成“确定无权限”。
- 最小修复方向：复用已验证的角色权限汇总语义，不复制第三份驱动实现。
- 验证：普通用户直接授权、单层角色、多层继承、PUBLIC、不可读、空结果分别断言 true/false/unknown。

#### B-52：Kafka `__proto__` 元数据丢失

- 位置：`src/host/data-sources/kafka/inspection.mjs:30-48`。
- Topic/Group 名称允许 `__proto__`，但 `metadata = {}` 后用名称作键赋值；该键命中原型 setter，不产生 own property。
- 内存夹具返回合法 `__proto__` Topic，`Object.hasOwn(metadata, '__proto__') === false`，序列化结果为 `{}`。
- 影响：目录详情和依赖 metadata 的调用方丢失该对象信息；同类问题也存在于 group metadata 聚合。
- 最小修复方向：使用无原型对象或 `Map`，在边界转普通记录。
- 验证：`__proto__`、`constructor`、`toString` 及普通名称的 own property、序列化和读取回归。

#### B-53：Redis 单页无界与完整性状态丢失

- 位置：`src/host/data-sources/redis/index.mjs:157-195,528-575`。
- HSCAN/SSCAN/ZSCAN 的 COUNT 100 不是返回上限。探针一次返回 1200 个 Hash 字段，实际构造 1200 行；`encodeReply` 把嵌套值截断并标记 `truncated=true`，但外层 `page.truncated` 仍为 false。
- `argumentsFor` 最多接受 256 个参数。1200 字段不会真的发出 1200 字段 HTTL：命令构造被拒绝并由 `hashTtls` 吞掉，1200 行 TTL 全部变成未知 `-1`。120—256 字段的小页则会为该页所有字段补发 HTTL/GEOPOS。
- 影响：单页内存与后续 I/O 缺少严格上限；行视图与外层截断信号不一致；合法大页静默失去 TTL/地理位置增强信息。
- 最小修复方向：明确单页硬上限并分页/续扫；向调用方传播嵌套截断；后续增强命令也按同一上限分块并保留 unknown 语义。
- 验证：119/120/256/257/1200 项、游标续扫、TTL 未知、混合 GEO/ZSET、取消和迟到回执。

#### B-54：MySQL 不确定会话被释放

- 位置：`src/host/data-sources/mysql/driver.mjs:220-264`；`src/host/query.mjs:186-190`。
- 传输字节超限或字段数/长度超限时，`finish(error)` 只移除 data/abort 监听，不销毁查询或连接；查询仍可能在服务器和 socket 上继续。
- 上层只有 fatal query 或 `discardOnTimeout` 才 discard；这两个本地预算错误两者都不满足，于是 lease 被 release，后续 reset/复用与尚未结束的查询重叠。
- EXPLAIN/SHOW 的普通错误路径同样只 release，没有表达执行状态不确定性。
- 影响：池会话资源被提前复用，旧查询继续消耗连接资源；后续结果归属和资源上限存在风险。
- 最小修复方向：给本地提前终止错误增加明确不可复用标记，或在驱动无法证明查询已结束时 discard。
- 验证：字段超限、wireLimit、查询超时、服务端错误、正常截断分别断言查询终止、discard/release 选择和池容量恢复。

#### B-55：MySQL 首次目录重复全库 SHOW

- 位置：`src/host/data-sources/mysql/catalog.mjs:77-96,237-265`。
- capability 为探测执行一次 `SHOW FULL TABLES`，随后 tables/schema 主路径再次执行同一全库语句；schema 概览路径没有 tables 快照复用。
- `test/catalog-tables.test.mjs:39-52` 明确把两次调用固化为预期，因此现有测试通过不能证明没有重复 I/O。
- 影响：大库首次目录和概览首屏多一次全库扫描与网络传输。严重度低于功能缺陷，但属于此前 B-24 修复后未被副作用复核发现的性能回退。
- 最小修复方向：首次探测结果直接作为本次快照；仅在确认不支持后回退字典查询。
- 验证：首次/后续/refresh/schema/tables 的调用次数、返回一致性和不支持回退。

#### B-56：SQL 执行可永久锁死

- 位置：`src/client/sql-workspace-tab.tsx:436-439,641-660,667-690,809-819`。
- 多结果运行中关闭结果会 `++runSeq.current`，但不 abort；finally 只有 `seq === runSeq.current` 才 `setBusy(false)`。清空虽 abort，也因同一序号失配跳过 busy 清理。
- `canCloseResultTab` 只看结果数量，不看 busy；关闭位在执行期间仍可点击。
- 影响：执行结束或 abort 后执行/翻页/重试仍被 busy 禁用，用户只能重开工作区。
- 最小修复方向：运行中禁用破坏性关闭，或关闭/清空时统一 abort 并重置 busy/running，同时保留迟到回执防护。
- 验证：延迟多语句运行中关结果、关到剩一个、清空、取消、切连接、正常完成，逐项检查按钮和 executionLock。

#### B-57：Oracle 引用生命周期短于结果生命周期

- 位置：`src/client/query-result-grid.tsx:54-57`；`src/client/sql-workspace-tab.tsx:864-870`；`src/client/oracle-value-panel.tsx:72-114`。
- 网格 result 变化或卸载时立即 release 全部 Oracle ref，但其他 step 和 archived 仍保留原 result 对象。
- 归档视图还未传 `valueContext`；当前结果切走再切回时，旧 ref 已被释放，续读/下载/类型写入继续使用它。
- 影响：Oracle LOB/XML 等大字段在结果切换后不可恢复地失效，归档往返也不能恢复。
- 最小修复方向：释放归属提升到结果集真正删除或连接代次变化；归档视图补齐可用 context 或明确只读能力边界。
- 验证：多结果切换、归档往返、组件卸载、同代次重连和跨代次重连，检查 release 次数与续读/下载。

#### B-58：归档结果绕过内存预算

- 位置：`src/client/sql/result-sets.ts:5-16`；`src/client/sql/use-tab-execution.ts:25`；`src/client/workspace/parts/retained-workspace.tsx:37-43`。
- `useWorkspaceUsage(steps, busy)` 只统计当前 steps；archived 最多保存十套完整 steps，却未加入 usage。
- 驱逐只依据 usage 字节，因而归档可让工作区实际占用长期超过 32 MiB 策略上限；归档状态也未在切目标/重连时统一失效。
- 影响：多轮大结果查询后内存增长，预算驱逐无法约束实际占用。
- 最小修复方向：将 archived 纳入同一 usage，或设置覆盖当前与归档的总字节预算。
- 验证：多套大结果、归档十套上限、跨 pane 驱逐、pending/dirty 保护和清空后的字节回落。

#### B-59：Kafka 统计不完整与不可重试

- 位置：`src/client/kafka/catalog-stats.ts:46-82,88-106`；`src/client/kafka/catalog-list.tsx:140`。
- 单组 summary 失败被空 catch 吞掉，既不记录失败组也不设置 partial；Topic 的组数和 Lag 是成功组子集，却仍可显示为精确值。
- 全量 list 失败返回 `{...EMPTY, ready:true}` 并缓存；后续 key 命中直接返回，列表“刷新”只重载 nodes，不触发统计重试。
- 影响：把统计失败误读为“没有积压/没有关联组”，与 B-36 已确立的“未知不得伪装完整”规则冲突；失败后当前会话无法恢复统计。
- 最小修复方向：失败计入 partial/error；失败结果不作为成功缓存；刷新联动统计键或提供独立重试。
- 验证：零组、部分组失败、全量失败、40 组上限、分页、失败后重试、Topic/Group/tree/list 一致性。

#### B-60：Kafka 统计跨连接代次展示旧值

- 位置：`src/client/kafka/catalog-stats.ts:86-109`。
- state 保存完整 stats，但 key 变化时只把 busy 置 true；没有按 key 清空 groups/topics。若 previous.busy 已为 true，连 busy 更新也跳过。
- 树和列表都优先消费这份 state；同 id 新 generation 且组件保持挂载时，新目录行可短暂带上一代连接指标，旧 alive 守卫只防迟到写入，不防切换瞬间的旧 state。
- 影响：重连后把旧 Broker/旧配置的组数和 Lag 显示在新连接上，用户可能据此判断新环境。
- 最小修复方向：state 绑定 key，key 变化同步返回该 key 的缓存或 empty/busy，不复用上一 key 的指标。
- 验证：同 id 换 generation、不同 id 同名对象、pending 中切换、旧请求后到、缓存命中。

### 去重、排除与暂缓

| 候选 | 结论 |
| --- | --- |
| OB 验收缺环境变量 `NOT_RUN` 后 exit 0 | 与既有 Q-08 重复，不新增编号；仍不构成真实 OB 验收通过 |
| `test/root-repair.test.mjs` 截取源码并 `new Function` | 与既有 Q-06 同类，更新其覆盖范围即可，不重复报缺陷 |
| standalone 陈旧 lib | 新 Q-10；CI 当前先构建，所以不是既有 CI 假绿；问题在脚本手动运行契约与证据新鲜度 |
| Host consoleErrors 未阻断 | 新 Q-11；没有批准白皮书，不能把任意 console error 都升级为阻断，但至少需要明确契约 |
| OB Schema 大小写比较 | 排除：目标 Schema 以双引号设置，保留大小写；没有驱动返回规范化大写导致误拒的证据 |
| query-pool 建连超时后 native create 未结算的预留 | 暂缓：代码刻意保留孤儿连接预留，尚无真实驱动路径证明泄漏，不凭猜测改生命周期 |
| Kafka 15 秒缓存、统计 N+1、owners 裁剪、删除传播延迟 | 暂缓产品/性能策略；当前上限和语义未证明违反契约，不按缺陷处理 |
| Redis metadata Promise 缓存无容量清理 | 暂缓：需长期重连采样证明实际增长与影响，不凭 Map 形式判定泄漏 |
| Nacos MD5 缓存仅按 ID 集合、await 后 owner 复核 | 暂缓：ID 唯一性和切换竞态影响未证实；不升级为确定缺陷 |
| DataGrid 每个可见单元格线性扫描 cellStates | 暂缓：算法候选成立，但缺少大列数/状态量性能采样，不声称已卡顿 |
| 新隐私安全线索 | 本轮未新增需单列的明确线索；未开展攻击面、认证或数据外泄专项评审 |

### 覆盖台账与验证边界

| 分区 | 已覆盖 | 未覆盖 |
| --- | --- | --- |
| Host 执行 | MySQL/Oracle/OB 执行与维护、池租约、取消/超时、目录能力探测、结果预算与错误收口 | 真实数据库与驱动版本矩阵、真实连接池压力 |
| 数据源运行时 | Redis Key/集合分页、Kafka 目录与统计、OB 初始化与权限、Nacos 会话主链的 success/failure/cancel/partial/stale | 真实 Redis/Kafka/Nacos/OB、Broker 版本差异、长时间资源采样 |
| 打包与扩展性 | standalone/OB/Host 验收契约、包与源码证据、数据源能力边界、测试真实性 | 完整安装包、EXE、Desktop、真实 Host、外部平台验收 |
| Client | SQL 执行/关闭/清空/归档、Oracle 引用、网格与目录、Redis/Kafka/Nacos 的归属、缓存、partial/retry/disabled | 本轮未运行浏览器和真实服务；性能候选未采样；未做全组件穷举 |

- 内存探针：`artifacts/review-2026-11-30-probes.log`，三条均实际执行并符合上述缺陷预期；其中 Redis 证据是 1200 行、TTL 全未知、外层未截断、内层已截断，不声称发送了 1200 字段 HTTL。
- Client 五条为完整调用链静态确认，本轮没有浏览器复现，因此不写成“已复现”或“浏览器验收通过”。
- 本轮未重新运行全量单测、整页浏览器或发布验收；上一节结果仍是上一修复批次的证据，不能覆盖 B-51—B-60。
- 真实数据库、Redis、Kafka、Nacos、Desktop、真实 Host、完整独立包均为 **NOT_RUN**。既有 LA-02、SQL-2、style:owner、anchors、params 失败状态不变。
- 本轮没有发现可在不改变行为前提下安全删除的新增冗余；不以“零删除”伪造成果，也不把共享实现、平台差异或测试夹具当冗余。
- 隐私安全类仅按登记处理，未深入、未修改。后续如实施 B-51—B-60，仍需单独授权，并按章程先建能失败的回归、再修复、最后分层验收。

### B-51—B-60 修复实施与分层验收（2026-11-30）

用户随后明确授权“修复”。本批只实施 B-51—B-60，不混入 Q-10/Q-11，不改变隐私安全类范围，不提交、推送、发布、安装依赖/浏览器、修改 CI 或访问真实服务。修复保持最小改动；主评审在两组实现完成后重新读取实际代码，并补修了验收中发现的同类边界。

#### 落地内容

| ID | 实际修复 | 回归覆盖 |
| --- | --- | --- |
| B-51 | OceanBase Oracle 维护权限直接复用 Oracle 的角色、PUBLIC、继承与 unknown 收口实现，不再维护第三份简化查询 | 直接授权、单/多层角色、PUBLIC、不可读、空结果 |
| B-52 | Kafka Topic/Group metadata 改用无原型对象，序列化保留 `__proto__`、`constructor`、`toString` 等合法名称 | own property、序列化与读取 |
| B-53 | Redis 集合单页增加硬上限；嵌套截断传到外层；HTTL/GEOPOS 按参数数和 64 KiB 分块；单个超大成员跳过增强并保留 unknown/ZSET 语义 | 120/256/257/1200 项、续扫、终止游标、TTL、GEO、嵌套截断、超大成员 |
| B-54 | MySQL 本地提前终止错误显式标记 `sessionUncertain`；普通 SELECT、EXPLAIN、SHOW 的租约清理据此 discard，正常完成与普通 native error 仍 release | wireLimit、字段上限、EXPLAIN/SHOW 预算、正常截断、native error |
| B-55 | MySQL 首次 `SHOW FULL TABLES` 探测快照供同次 tables/schema 复用；一次性消费且校验 schema/5 秒有效期；refresh 仍强制新探测 | 首次、后续、refresh、schema、不支持回退、瞬态失败 |
| B-56 | 运行中禁用当前与归档结果关闭；清空同步 abort 并释放 busy/executionLock；execute/explain 的 finally 增加 runSeq 归属守卫 | 关闭、清空、替换运行、旧 finally 不解锁、第三次运行不派发、正常完成恢复 |
| B-57 | Oracle ref 释放权提升到 SQL 页签 owner，按连接代次和当前/归档结果集合释放；网格切换不再误释放；归档视图补齐同代次 context | 多结果切换、删除、代次变化、owner 卸载、归档 context |
| B-58 | 当前与归档结果合并为一个稳定 usage payload，由页签统计一次；执行 hook 不再重复统计 | 归档字节计入、pending/dirty 保护、清空回落 |
| B-59 | Kafka 单组失败计入 partial；全量失败不 ready、不缓存；刷新联动统计 retryToken；客户端统计表也使用无原型对象 | 零组、部分/全量失败、重试、Topic 下限、原型式名称 |
| B-60 | Kafka 统计 state 绑定连接 id/generation/refresh/retry key；切换时同步隐藏旧指标，迟到请求不能跨 key 写入 | 同 id 换代次、pending 切换、旧请求后到、缓存命中 |

实施中补修三项直接关联边界：

- B-56 的归档结果关闭位也必须受 busy 约束，且旧运行的 finally 不得清掉替换运行的 executionLock。
- B-52 的同类原型键风险也存在于 B-59 的 Client 统计聚合，改为无原型记录，避免合法 Kafka 名称在 Client 再次丢失。
- B-53 的单成员本身超过命令预算时，不再构造必然超限的 HTTL/GEOPOS；Hash TTL 保持未知，ZSET 不误判为 GEO。

#### 验证结果

| 层级 | 命令/证据 | 结果 |
| --- | --- | --- |
| 数据源定向 | `test/oceanbase-repair`、`test/kafka-inspection`、`test/redis`、`test/catalog-tables`、`test/three-functional-repair` 与 Client 回归合并运行，`artifacts/review-fix-b51-b60-targeted.log` | 当时 100/100 PASS；最终边界补修后 Redis+Client 49/49 PASS，见 `artifacts/review-fix-b53-b60-targeted.log` |
| Client 定向 | `test/client-review-b56-b60.test.mjs` | 9/9 PASS，见 `artifacts/review-fix-b56-b60-targeted.log` |
| 全量受控测试 | `npm test`，`artifacts/review-fix-b51-b60-unit.log` | 1929/1929 PASS |
| 类型 | `npm run typecheck`，`artifacts/review-fix-b51-b60-typecheck.log` | PASS |
| 依赖边界 | `npm run check:type-only-deps`，`artifacts/review-fix-b51-b60-deps.log` | PASS |
| 构建 | `npm run build`，`artifacts/review-fix-b51-b60-build.log` | PASS；host ESM、DSH client factory、preview、standalone 均生成 |
| SQL 浏览器 | 本机已安装 Chrome，经 `DSH_TEST_BROWSER` 指定；`DSH_UI_FOCUS=b56`，`artifacts/review-fix-b56-browser.log` | PASS；MySQL/Oracle 运行中归档结果关闭禁用，完成恢复关闭与执行锁，pageErrors 为空 |
| Oracle 相邻浏览器 | `scripts/oracle-types-ui-acceptance.mjs`，`artifacts/review-fix-oracle-ui.log` | PASS；5 项受控检查通过；Oracle 19c 仍 NOT_RUN |
| Kafka 相邻浏览器 | `scripts/kafka-readonly-ui-acceptance.mjs`，`artifacts/review-fix-kafka-ui.log` | **FAIL**；420px 用例等待旧文案“积压合计”，实际详情渲染“关联组 Lag”。未修改 selector 掩盖失败，也不把该项计作 B-59/B-60 浏览器通过 |
| 差异卫生 | `git diff --check` 与未跟踪修复文件尾随空白检查，`artifacts/review-fix-b51-b60-diffcheck.log` | PASS；Git 仅报告既有 LF/CRLF 提示 |

回归断言按旧行为的失败路径编写并执行当前实现验证；没有为了做红测而回滚或覆盖当前工作树。首次浏览器尝试还暴露了验收脚本自身两个错误：把不存在的运行中首结果关闭位当作目标，以及使用旧的清空按钮可访问名/入口；最终浏览器用例只验证用户真实可操作的关闭与完成路径，清空和迟到回执竞态由受控 hook 回归覆盖。

#### 保留边界

- Redis 单页被硬上限截断且服务端同时返回终止游标 0 时，被丢弃成员无法从该游标找回；结果必须保持 `truncated:true`、`more:false`，不能伪称可续扫。
- B-57 的完整结果生命周期与 B-59/B-60 的统计交互没有新增专项浏览器用例；本批只有受控回归及相邻 Oracle 浏览器 smoke，不能冒充专项浏览器验收。
- 真实 MySQL/Oracle/OceanBase、Redis、Kafka、Nacos、Broker/驱动版本矩阵、长时资源采样、完整安装包/EXE、Desktop、真实 Host 均为 **NOT_RUN**。
- 既有 LA-02、SQL-2、style:owner、anchors、params 状态不变，本批未重新宣称其通过。
- Q-10/Q-11 未实施；隐私安全类仍只登记、不修改。本批没有新增安全评审，也没有删除文件、提交或推送。
