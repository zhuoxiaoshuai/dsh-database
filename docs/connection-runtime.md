# 连接运行架构与数据源接入

## 所有权

`ConnectionService` / `ConnectionRuntime` 是用户意图、保存配置、生命周期操作与自动恢复的唯一管理者。不同连接独立占位与排队；同连接的编辑通过候选 Worker 验证后替换。HTTP 回执丢失、表单关闭和切换对话不撤销已接受的连接。

`source-runtime.mjs` 统一管理请求登记、截止时间、取消信号、清理宽限和关联回执。适配器管理原生资源，SQL 继续使用 SessionManager 与查询池，Redis/Kafka/Nacos 保留原有命令语义。没有另一个自动恢复服务。

参考 DBeaver 的 DataSourceDescriptor → Provider → ExecutionContext 分工，以及 Oracle 分项元数据缓存；未复用其 Java 实现、自动重放或整数据源级恢复策略。

## 从哪里读连接流程

- 新建和编辑从 `ConnectionService.#beginConnection` 开始。受理时按连接 id 占位，排队后才握手。候选 Worker 成功前，原 entry 仍代表旧连接。每次异步返回后按原有校验点复核任务和代次。
- 自动恢复由 `ConnectionRecovery` 决定时机，和 AI 按需重连共用 `#recoverSaved`。已有载体时可局部恢复，缺失时走候选握手。主动断开与删除走 `#closeConnection`。
- `ConnectionRuntime.entry(id)` 只返回当前载体。工作区和执行文档用 `connectionForView` 读取逻辑身份，断开后可显示上一代次。布局和版本号直接取自 `ConnectionStateStore`。

## 适配器契约

每个运行适配器提供 `initialize(context)`、`execute(request, context)`、`cancel(requestId, context)`、`recover(resources, context)`、`close()`、`classifyFailure(error)`。`sourceAdapter` 为保留既有响应语义的处理器提供统一包装；`recover` 只处理资源标识，不接收原失败业务作为重放任务。

上下文包含 `signal`、`deadline`、`remaining()`、`resourceId`、`resourceEpoch`、`bindResource()` 和 `report()`。创建新物理目录会话后绑定其 epoch。对不能原生取消而采用 Promise race 的调用，用 `trackSourceOperation(signal, promise)` 登记尚未结束的底层工作；业务回执可先返回可信结果并标记 cleanupPending；独立 cleanup 帧在原生工作和所属资源清理结束后结算。released 归还名额，isolated/failed 保持占位，必要时升级退出执行载体。

资源事件为 `{resource:{id,epoch,state,category?}}`；状态为 connecting/ready/degraded/offline/retired；retired 是正常退役，不触发恢复。关联回执包含实际取得的 resources 引用、resourceId/resourceEpoch，正常退役保留 epoch 墓碑以拒绝迟到事件。连接快照增加可选 resources；保存文件不持久化这些物理资源状态。首次 ready 响应携带资源快照，避免改变旧消费者的首次握手行为。

公共层只理解结构化故障与影响范围。数据库错误码、Kafka/Redis 原生事件以及 HTTP 错误含义由对应实现识别。权限、对象不存在、语法错误不升级为连接故障。

## 故障与恢复边界

- 空闲不发送周期 ping；实际失败和驱动断线事件触发恢复。
- SQL 目录资源独立于查询池。单查询会话失败由池淘汰，不使目录离线；目录失败也不关闭查询池。
- Redis 命令使用独立客户端；额外 DB 浏览资源与主客户端分别报告状态、恢复。
- Kafka admin、consumer、producer 按用途隔离；被 race 丢弃的原生调用仍占资源。无法收敛的消费者清理或共享传输失败才扩大到 Worker。
- Nacos 使用可取消 HTTP 请求，保留服务器明确拒绝的只读 GET 令牌刷新；网络失败不重放业务。
- JDBC 请求超时取消并关闭对应 session；已过期请求的迟到回执不会污染其他会话。无法确认隔离、控制请求失败或协议损坏才关闭共享桥接进程。

每连接至多一个 Host 恢复操作，合并受损资源。健康通道继续执行，不等待全连接空闲。退避依次 0.5/1/2/5/15/30/60 秒，此后每 60 秒，±20% 抖动。认证、证书、配置错误停止对应自动恢复；主动断开、删除和卸载停止任务。首次失败不无限重试。

同 Worker、同目标局部恢复保留 generation；物理资源替换增加 resourceEpoch。旧 Worker、旧资源回执不可提交到新身份。未知写入一直保持未知，恢复不自动重放任何失败业务。

请求取消或超时后先返回用户状态，并保留调度配额，直到清理回执或 Worker 退出。清理最多给予 10 秒宽限；不能隔离才终止 Worker。不能通过释放计数掩盖仍在执行的底层操作。

## 元数据与界面

目录列表、补全字段和完整表详情有独立缓存。不自动扫描整个 Schema 的字段，展开时加载名称、引用具体对象时合并读取字段。DDL、索引、约束、存储和类型上下文在对应界面打开时按需读取；类型与配置按物理目录会话缓存 60 秒，显式刷新绕过缓存。所有目录子调用共享绝对截止时间，可选详情软预算 10 秒，Worker 硬期限 20 秒，Host 在 25 秒兜底；可选信息没有预算时返回 unavailable，不伪装为空。远端/高延迟 Oracle 的字典查询按此预算执行，单条驱动超时 15 秒。

`src/host/data-sources/catalog-runtime.mjs` 收敛各方言共用的目录运行时机制：元数据预算（耗尽统一 `METADATA_BUDGET`，不误判连接丢失）、失败分类（fatal / permission / unavailable）与连接级缓存 `createConnectionMemo`（WeakMap 绑定连接对象，支持 TTL、条数上限和显式 refresh 失效）。方言仍各自拥有 SQL、错误码集合与能力探测。

缓存请求失败保留已有快照并显示错误。局部恢复不改变 generation，所以不会清空整个目录或已有结果。generation 更换时旧目录任务取消，旧数据不能用于新连接操作。切换页签只改变显示状态，不执行 SQL。

后台目录并发总计 4、每连接 1，前台优先并轮转。查询每连接 3、AI 2，全局 16、AI 14；连接与测试并发 6，恢复最多 4；活动或待建立逻辑连接最多 20。

## 接入与交付验证

新增数据源先声明共享输入与 Host 模块，注册可信 workerEntry、transport 和动作能力，再实现原生适配器。普通 Worker/独立进程选择由可信 runtime 描述决定，客户端不能提供模块路径。SQL 来源复用 SQL 会话/执行层，非 SQL 来源实现自己的协议能力，不加入 SQL 方言。

全量测试默认串行运行，避免 Windows 下并行协议/HTTP 回执测试出现间歇等待；单项测试仍覆盖并发与配额场景，产品并发能力不变。

运行 `npm run check`、`npm run test:package-closure` 以及工作台连接隔离、页签结果浏览器验收。`source-runtime.mjs` 必须同时加入构建复制与 package.json 发布清单。

受控测试不代表真实服务断网验收。真实 MySQL/Oracle Thin/Thick、OceanBase JDBC、Redis/Kafka/Nacos 网络恢复及安装版 Desktop 必须分别记录；未执行项标记 NOT_RUN。

## 运行配置、共享所有权和显示缓存

普通连接与连接测试调用同一个源初始化实现；initialize 必须显式提供。正常入口提交前检查必需资源 ready、候选 Worker 存活、操作身份和用户意图；凭据保护等异步步骤之后再次检查。保存记录继承原记录的文件夹与可见对象属性。

展示名称和文件夹不改变登录目标。权限环境变更递增 configRevision；Host 派发可信 policy，Worker 按该请求执行，排队任务在派发前核对版本。已经派发的操作保留原身份和回执。后台恢复使用 Host 内部上下文，对话删除只释放对话文档、订阅和业务任务，不能删除共享连接操作 ID 或重新创建已删除的对话工作台文件。

SQL 物理会话按目录 1 / 执行 3 / 维护 1 登记；关闭失败仍占用名额。Redis 额外 DB 客户端记录使用数，两个 DB 并行读取时不能互相淘汰；独立命令最多 3 个。Kafka 实际使用的 admin、producer、consumer 均登记到请求，关闭回执单独结算；修复 admin 不关闭健康的独立业务客户端。Nacos 的 HTTP 5xx 仅使当前操作失败，协作关闭会中止在途 HTTP 和共享登录刷新。

工作台保留按对话与连接划分的现有视图所有权。显示缓存最多 32 MiB，回收非当前、非在途、无未保存草稿的完成结果；SQL/Kafka/命令结果优先从 executionId 恢复。记录不可用时提示手动执行，禁止以执行 SQL 恢复显示。普通页签、局部健康变化和切换连接不改变执行身份；generation 变化后保留历史结果但禁止直接修改。

本轮逐项回归和外部验收边界见 [2026-10-28 整改验收记录](plans/connection-complete-repair-2026-10-28.md)。

## AI 连接使用

AI 工具调用默认直接放行，不再要求首次授权或重连审批。连接目标仍由宿主统一解析；离线连接不再在入口按 `hasPassword` 预检，而是直接尝试用已保存的凭据自动重连，能否成功由连接层实际解析保存密码决定；`db_status` 会返回 `hasPassword` 供模型判断，确实未保存密码或解密失败时回执归类为 `no-password`，提示用户在工作台重新登录并勾选「记住密码」。旧工作区里的 `ai-access.json` 会被忽略（无论其中是允许还是拒绝记录），既不报错也不拦截调用。

此默认放行不扩展 AI 写入权限：**AI 在 SIT 可直接执行 DML/DDL，不弹审批、不拦截；UAT/PVT 及未设置环境对 AI 保持只读**。Nacos 变更预览、字段脱敏和未知结果防自动重放继续生效；人工连接和人工 SQL 与 AI 调用一致，不增加审批步骤。执行历史可按 `taskId` 回查，结果按存档原样返回，不二次脱敏、不封顶行数。
