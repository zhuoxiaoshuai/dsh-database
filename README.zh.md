# DSH Database

[![License](https://img.shields.io/badge/license-Apache--2.0-0B7285?style=flat-square)](LICENSE)
[![release](https://img.shields.io/github/v/release/zhuoxiaoshuai/dsh-database?style=flat-square&label=release)](https://github.com/zhuoxiaoshuai/dsh-database/releases)
[![MySQL](https://img.shields.io/badge/MySQL-4479A1?style=flat-square&logo=mysql&logoColor=white)](#mysql)
[![Oracle](https://img.shields.io/badge/Oracle-F80000?style=flat-square&logo=oracle&logoColor=white)](#oracle)
[![SQL Server](https://img.shields.io/badge/SQL%20Server-CC2927?style=flat-square&logo=microsoftsqlserver&logoColor=white)](#功能概览)
[![Redis](https://img.shields.io/badge/Redis-DC382D?style=flat-square&logo=redis&logoColor=white)](#redis)
[![Kafka](https://img.shields.io/badge/Kafka-231F20?style=flat-square&logo=apachekafka&logoColor=white)](#kafka)
[![Nacos](https://img.shields.io/badge/Nacos-2E7D32?style=flat-square)](#功能概览)
[![OceanBase Oracle](https://img.shields.io/badge/OceanBase%20Oracle-1B6FB5?style=flat-square)](#功能概览)
[![OceanBase MySQL](https://img.shields.io/badge/OceanBase%20MySQL-1B6FB5?style=flat-square)](#功能概览)
[![AI co-edit](https://img.shields.io/badge/AI%20co--edit-5B4CF0?style=flat-square)](#ai-协作与权限)
[![Graded writes](https://img.shields.io/badge/graded%20writes-0B7285?style=flat-square)](#ai-协作与权限)

十类数据源装在一个插件里，落在 DeepSeek Harness 会话右侧：MySQL、OceanBase MySQL、OceanBase Oracle（候选）、Oracle、PostgreSQL、SQL Server、SQLite、Redis、Kafka 和 Nacos。你和 AI 编辑同一份查询文档；能不能写，取决于你给连接标的环境。

这份仓库全程由 AI 编写。

[English](README.md) · [亮点](#为什么用它) · [安装](#安装) · [首次使用](#首次使用) · [权限](#ai-协作与权限) · [文档](docs/README.md)

![工作台](docs/screenshots/workbench.png)

截图里的库名、表名是测试数据。

## 目录

- [为什么用它](#为什么用它)
- [本次更新](#本次更新)
- [功能概览](#功能概览)
- [安装](#安装)
- [最快 3 步](#最快-3-步)
- [首次使用](#首次使用)
- [连接生命周期与隔离](#连接生命周期与隔离)
- [AI 协作与权限](#ai-协作与权限)
- [MySQL](#mysql) · [Oracle](#oracle) · [Redis](#redis) · [Kafka](#kafka) · [AI 工具](#ai-工具)
- [常见问题](#常见问题)
- [开发](#开发)
- [贡献](#贡献)
- [能力矩阵](#能力矩阵) · [验收记录](#兼容与验收记录)
- [许可证](#许可证)

## 为什么用它

- **十类数据源，一套工作台。** MySQL、OceanBase MySQL、OceanBase Oracle（候选）、Oracle、PostgreSQL、SQL Server、SQLite、Redis、Kafka 和 Nacos 共用侧栏、页签、编辑器、列表和历史。
- **AI 和你在同一份文档上。** 在 AI Query 里输入，或点「接管」，文本归你，AI 不能覆盖；点「归还 AI」再交回去。每个查询页签各存各的文本。
- **写入按环境分级。** 新建连接默认「未设置」，与 UAT／PVT 一样 AI 只读；SQL／Redis／Kafka 要让 AI 写入必须显式选 SIT，Nacos 在 SIT 直接写、UAT 逐次人工授权、PVT 与未设置拒绝。人工写入始终走数据库账号权限，真正的刹车是只读账号或 Redis ACL。
- **连接互不阻塞。** 一条在连接、失败或恢复，不影响另一条。恢复从 0.5 秒退到 60 秒；未知写入绝不重放。
- **改数和 DDL 要确认两次。** 先预览，再确认，然后按原主键行核对。冲突会回滚并留下草稿；DDL 第一步出错就停。
- **由 AI 编写，也由 AI 自检。** 整个仓库是 AI 写的；`npm run check` 可复跑类型检查、单元测试、文档真实性、样式和构建。

## 本次更新

`1.0.163`：当前版本。以下是相对 `0.1.0-alpha` 的近期变更。

- **Nacos AI 修改限制简化（2026-12-25）**：去掉重复授权与无效拦截。UAT 下受保护编辑预览不再单独弹明文授权（保持脱敏，发布时按完整明文差异授权一次）；SIT 仅在预览确实会公开敏感字段或无法解析内容时授权一次明文，普通配置或校验失败的预览不弹授权，授权后直接发布、不再二次授权；只读 `preview` 在各环境均可生成差异（PVT／未设置仍不能写入）；加密配置直接提示人工编辑，不再先弹授权；新增含敏感凭据的配置可在 `preview(unmask:true)` 授权后创建，不再永久硬拒；预览记录改为 `allowProtectedEdits`，去掉无用的 `encrypted` 字段。复核时再收敛内部冗余：去掉交给服务层重复执行的 `validateExtra` 前置调用、不可达的审计条件与未使用的预览记录字段，并归并普通/授权编辑共用的替换逻辑。

- **Nacos AI 修改不再被内容保护直接阻断（2026-12-25）**：配置含敏感字段或为 `text` 等无法按格式安全解析的内容时，AI 不再只返回「请使用人工编辑」，而是提示按 SIT/UAT 明文授权流程处理：先用 `db_read(kind=config, unmask:true)` 获取明文，再在 `nacos_config_write` preview 同时传 `unmask:true` 与唯一 `edits` 或整份 `content`，publish 重复同一份 `edits` / `content` 与 `previewToken`；授权后的整份 `content` 仍校验配置格式并禁止回写 `[REDACTED]`，发布前由人核对完整 diff 并逐次授权。

- **Nacos 服务详情页重设计（2026-12-25）**：服务发现实例页改为顶部服务概览（服务实例、健康率与保护阈值刻度、当前集群已停用数）、集群分段切换与合并实例表（实例地址、集群、健康、启用、权重、元数据键值标签）；「上线 / 下线」改为 32px 大号按钮，点击后不再弹出确认框，直接执行一次写请求并沿用立即生效与静默对账。

- **Nacos 配置页签名称统一（2026-12-25）**：配置的详情、编辑、历史、监听者共用同一个页签，标签统一显示配置文件 Data ID；在视图间切换时页签不再改名，悬停标题与无障碍名称随之统一。

- **Nacos 人工即时授权（2026-12-25）**：Nacos 的 AI 写入改为按环境分级——SIT 直接执行（可选 `confirmSitWrites`），UAT 在真正下发前弹一次人工授权，PVT／未设置／只读连接硬拒。数据库工作台打开时，授权以明文差异对比框（配置新增／修改／删除）或确认框（实例上下线、查看明文）呈现，点「允许一次」后继续，拒绝、取消或 5 分钟超时都不写入；页面 2 秒内未认领时自动回落到宿主审批面板。授权严格一次一授权，不提供“会话内一直允许”或关闭开关，也不依赖宿主源码改动。Nacos 配置明文查看在 SIT／UAT 可逐次授权（先列出将公开的字段名，并提示明文会进入模型上下文与会话记录），PVT／未设置与加密配置保持脱敏。详见 [Nacos 指南](docs/datasource/nacos.md) 与 [操作手册](docs/操作手册.md)。

- **放弃修改与关闭页签确认（2026-12-24）**：表结构内联编辑态在「完成编辑」旁新增「放弃修改」按钮：无未提交修改时直接退出编辑，有修改时弹出简单确认框确认后退出。表结构有未提交修改时关闭页签，在确认框中点击「放弃修改」会真正关闭页签（此前确认弹窗打开后 guard 重注册可能被当成重复请求，导致弹窗关闭但页签不关）。
- **表详情信息增强（2026-12-24）**：对象列表右侧详情与表详情页右侧浮层统一展示更完整的表信息：概览新增「占用空间」「索引大小」（共 6 项，数据/索引明细放入占用空间提示），新增「结构」区（主键、索引及唯一数、约束及外键数），基本信息补充字符集、排序规则、创建时间与修改时间；表空间与统计时间仅在数据源提供时显示，视图保持精简展示；另修复 MySQL 空目录注释覆盖右侧浮层实际表注释的问题。
- **表结构变更确认与可执行 SQL（2026-12-24）**：内联结构编辑点击「完成编辑」只弹简单确认框，可在弹窗内按需查看「变更预览」，提交不再要求输入表名或显示红色破坏性警告。生成语句一律以分号结尾；同一张 MySQL 表的多条 `ALTER TABLE` 在安全时默认合并为一条（子句用逗号分隔），「合并一句 / 拆分多条」切换位于变更预览页签的 SQL 工具条，复制按当前模式输出；提交确认弹窗仅按默认合并形态查看与复制。字段选择器顶部默认预留两行已选字段区域（空态也占位），选择字段时选项列表不下移。移除页签下方与结果区临时提示及 toast。
- **chat-kit 一键装配（2026-12-23）**：宿主侧新增 `installPluginChat(ctx, { id, title? })`，按插件标识与工具白名单自动动态注册专用 preset、注册会话与记忆管理路由、在会话 setup 中绑定工具白名单与记忆上下文、按需自动注册 `<id>_memory` 记忆工具；插件不再需要单独写 preset 声明、`chat-policy.ts`、`memory-context.ts` 或对应导出/构建入口。客户端 `createPluginChatClient({ id, title? })` 自动派生 preset、端点、slotKey、默认文案与记忆入口，业务文案/推荐问题可局部覆盖。数据库已切到该路径并保持原有界面、路由、`db_memory` 与记忆文件位置不变。
- **chat-kit 助手记忆参数化（2026-12-23）**：数据库助手的长期记忆整体收进 `src/chat-kit/`，按插件命名空间隔离存储到 `<DSH_HOME>/<plugin>/assistant-memory.json`；管理路由前缀、记忆工具名（数据库仍为 `db_memory`）、记忆上下文名与「记忆」弹层文案均可配置，弹层通过 `createPluginChatClient({ memory })` 直接启用。数据库的存储路径、路由、工具名与弹层外观保持不变。
- **chat-kit 彻底独立成干净模块（2026-12-23）**：`src/chat-kit/` 不再包含任何数据库插件标识或 `--db-*` 变量，新增宿主统一入口 `host/index.ts`，客户端统一入口 `client/index.tsx`；样式只消费 `--plugin-chat-*`（缺省继承宿主 `--dsw-alias-*` 与内置亮/暗默认值），数据库工作台在 `style.css` 内通过 `.db-workbench .plugin-chat-panel` 桥接自有主题令牌。模块内只剩 React、`lucide-react` 与宿主包依赖，整目录复制即可迁移。
- **chat-kit 样式自包含（2026-12-23）**：聊天面板样式从数据库样式表抽到 `src/chat-kit/client/chat-style.ts`，首次注册或挂载时自动注入一份 `<style data-plugin-chat>`；颜色优先继承宿主主题与数据库调色板，迁移到其它插件时自动回落到宿主 `--dsw-alias-*` 或内置亮/暗默认值。新增 [src/chat-kit/README.md](src/chat-kit/README.md) 迁移清单，整目录复制即可复用，不再需要带数据库样式表。
- **数据库助手改用宿主原生输入条（2026-12-24）**：插件不再接管 `conversation.composer`，移除自绘输入条、待发送队列与模型选择器，聊天面板直接渲染宿主原生 `conversation.composer.bar`；输入、附件与指令、访问模式、模型选择、排队/插话、停止/重试与焦点保持都和普通会话同步。插件只通过 `conversation.input.placeholder` 注入「问数据库相关的问题…」占位文案，在助手会话内隐藏「数据库」入口按钮，side 会话不显示预设切换控件；其它插件注入输入条左右工具栏的扩展入口（如终端、API）也会在助手面板内隐藏，只保留宿主原生输入控件，普通会话不受影响；刷新或重新打开面板时从 `localStorage` 恢复上次助手会话（宿主仍持有该会话时）。AI 自动连接去掉入口处 `hasPassword` 预检，离线连接直接尝试用已保存密码重连；`db_status` 返回 `hasPassword`，只有连接层确认密码缺失时才归类为 `no-password` 并提示在工作台登录并勾选「记住密码」。详见 [docs/database-chat.md](docs/database-chat.md)。

- **从配置文件导入连接（2026-12-22）**：新建连接「从其它数据源导入」新增第三来源「配置文件」，弹窗分「本地文件」与「Nacos 配置」两页签：本地可多选 `.yml` / `.yaml` / `.properties` / `.json`，Nacos 从已连接实例读取 Namespace 与配置列表并用分组树勾选 Data ID（支持手动 Group 整组扫描）；支持解析 MySQL / Oracle / Redis 单机 / Kafka / Nacos 与文档内 `${key}` / `${key:default}` 变量，识别后预览「可导入 / 已存在 / 待补全 / 冲突 / 不支持」，批量离线登记不携带密码；Nacos 的 MySQL / Oracle 候选可「填入新建连接」预填表单。原「从 Nacos 发现」入口已合并到此弹窗。详见 [docs/connection-form-spec.md](docs/connection-form-spec.md)。
- **从其它数据源导入与导入命令补齐（2026-12-22）**：新建连接类型选择器入口改为「从其它数据源导入」，点开后先选来源（Navicat / DBeaver）再进明细，明细可返回且保留本次扫描结果；新增 DBeaver 本机连接导入（只读 `data-sources.json`，不读凭据、不导入查询）。导入命令补齐 PostgreSQL / MySQL JDBC 查询参数白名单、OceanBase `mysql` 命令形态与 `jdbc:oceanbase://`。详见 [docs/connection-form-spec.md](docs/connection-form-spec.md) 与 [docs/datasource/connection-text.md](docs/datasource/connection-text.md)。
- **数据库助手记忆与单活会话（2026-12-22）**：助手新增长期记忆（`db_memory` 工具，最多 30 条、单条 200 字、每轮注入上限 1500 字；凭据类内容硬拦不入库），新对话先取消旧生成并不再回退普通会话；面板头部新增「记忆」弹层可查看、单条删除或清空全部。输入条拆出草稿订阅与模型下拉，解决打字卡顿。详见 [docs/database-chat.md](docs/database-chat.md)。

- **帮助中心与操作手册（2026-12-22）**：`db_help` 帮助主题由 11 个扩充到 23 个，覆盖快速上手、连接管理、导入连接（命令 / Navicat）、连接文件夹、数据源差异、对象浏览、表详情、数据网格、SQL 工作台、表结构维护、执行历史与经验库、导入导出、图表 / 离线报告 / ER 图、Redis、Kafka、Nacos、环境与权限、安全与脱敏、数据库助手聊天面板、AI 工具、工作集、限额与常见问题；新增客户版 [docs/操作手册.md](docs/操作手册.md)，与帮助内容同步维护。
- **插件 AI 集成不靠提示词做手脚（2026-12-22）**：新增 v2 公共入口 `db_help`：省略参数返回能力概览、当前工具目录与主题列表，`topic` 查单个主题，`query` 按关键词匹配，未知主题返回 `UNKNOWN_TOPIC` 校验回执；不访问数据库、不登录连接。`database-chat` preset 的 persona 缩为最小中性句，移除 persona 里注入的能力清单，工具策略只保留白名单。规矩写入 `AGENTS.md` §6，帮助内容集中在 `src/host/ai-help.ts`。
- **聊天框组件抽取为 `chat-kit`（2026-12-22）**：宿主工具策略、side 会话与 preset 隐藏、聊天路由，以及客户端 `createPluginChatClient` 面板组件与会话状态统一放到 `src/chat-kit/`；数据库插件只保留薄适配，其它插件可按 [docs/database-chat.md](docs/database-chat.md) 迁移复用。
- **数据库助手识别连接文件夹（2026-12-22）**：`db_status` 与 `TARGET_NOT_FOUND` 指引补充文件夹语义；`db_status` 的 `query` 同时匹配文件夹路径（结果带 `folderPath`），用户说「a 库里面的表」但 a 实际是文件夹时，助手可先定位该文件夹下的连接，再查看其中的库和表。
- **数据库插件单入口（2026-12-21）**：工作台可从普通会话输入框左侧的「数据库」按钮与宿主右栏引导页的「数据库」卡片打开；工作台右栏图标轨的 **AI** 按钮是聊天面板入口，面板内使用宿主原生输入条（含模型选择与附件/指令），不显示「数据库」入口按钮。
- **右栏数据库助手（2026-12-21）**：工作台右栏图标轨的 **AI** 按钮现在展开「数据库助手」聊天面板，会话使用专用 `database-chat` preset，模型侧只暴露数据库工具（无其它插件工具与工作目录上下文），并规避 `dsh-tool-search` 等插件按 agent 折叠工具导致的工具缺失；聊天会话以 side 会话创建，不进入左侧会话列表，preset 也不出现在普通会话预设选择器；支持模型选择、空态推荐问题、新对话与会话保留。详见 [docs/database-chat.md](docs/database-chat.md)。
- **导入 / 导出工具（2026-12-21）**：7 种 SQL 连接新增「运行 SQL 文件」与「导出 SQL」，并增强「导入 CSV」（编码 / 分隔符识别、预检、失败续导，Oracle 族接通批量插入）；连接表单「导入命令」与「从其它数据源导入」同步改版。详见 [docs/sql-script-dump.md](docs/sql-script-dump.md)。
- **只读判定补齐 fail-closed（2026-12-15）**：PostgreSQL 的 `SELECT ... INTO <表>` 与数据修改 CTE 现在一律按写入处理，AI 在 UAT／PVT／未设置和连接只读锁下都会被拒绝；只读 CTE 里的基表也会进入表锁判定。
- **表锁收表补齐（2026-12-15）**：PostgreSQL 的 `FROM` 子查询、SQLite 的读写语句、Oracle 的多目标写入都参与表锁判定；配置了数据锁却定位不到表时直接拒绝，不再当成「未命中」放行。
- **新连接默认「未设置」**：与 PVT 一样 AI 只读，SQL／Redis／Kafka 的 AI 写入必须显式选 SIT，Nacos 的 AI 写入在 UAT 逐次人工授权；导入时 `prod` 与未知标签同样归为未设置。
- **主题跟随宿主**：语义色改为优先取宿主 `--dsw-alias-*`，宿主自定义主题能生效，独立预览页仍回落到内置色板。

- **AI 工具面固定为 v2**：17 个工具（11 个 `db_*` 公共入口，含帮助工具 `db_help` 与记忆工具 `db_memory`，外加六个专属写入入口）。
- `GET /plugins/database/status` 返回已注册的工具名。
- 对话结果卡接管 `db_execute`，同时兼容历史名称 `database_execute_sql`，旧会话里的卡片照常显示。
- 表级维护补上新建、重命名、清空和删除入口；破坏性操作需要输入目标表名。
- CSV 导入按表头映射可写字段，支持编码 / 分隔符识别与导入前预检；每批最多 100 行、单批单事务提交，失败可重试本批或按原编码另存剩余行。
- 网格多行删除每次最多选择 100 行。
- 插件注册为工作集数据源，对话里可以固定连接和 Schema。
- MySQL 的 `SYSTEM VIEW` 归到表列表；真正的视图仍在视图里。
- Redis 和 Kafka 的查询列表和 SQL 查询页一致，两个命令台都能只保存、不执行。
- Kafka 消费组有自己的详情页签，和 Topic 一样。
- 连接默认折叠；连上后不再自动展开目录树。
- 适配 dsh `0.2.2-rc.5`；包不再声明 DSH 版本门禁。

## 功能概览

| 数据源 | 常用功能 |
| --- | --- |
| MySQL／Oracle | 库／Schema、表、列和结构；多查询与对象页签、SQL 批量、执行计划、网格维护、SQL 经验分析 |
| OceanBase MySQL | MySQL 模式直连：目录、查询、分页、只读 EXPLAIN、普通 DML 和受控网格编辑；结构维护未开放；实连验收 NOT_RUN，参见[接入说明](docs/datasource/oceanbase-mysql.md) |
| SQL Server | 库／Schema、表、列和结构；SQL 批量、执行计划、网格维护、结构维护；SQL 认证与 NTLM；实连验收 NOT_RUN，参见[接入说明](docs/datasource/sqlserver.md) |
| OceanBase Oracle（候选） | OB 3.2.3 系列 Oracle 模式直连、目录、查询、EXPLAIN、普通 DML 和受控网格编辑；需要已有 Java；实连验收 NOT_RUN，参见[接入说明](docs/datasource/oceanbase-oracle.md) |
| Redis | DB／Key 浏览、类型、TTL、值和单条命令台 |
| Kafka | Topic／消费组、分区、水位与 Lag、消息预览、有界检索，以及 SIT 发布与修复 |
| Nacos 2.4.3 | Namespace、Group/Data ID 搜索、配置发布/删除、历史/Diff、监听者、服务实例读取与上下线 |

SQL、Redis、Kafka 共享查询、AI Query、历史和经验入口。Nacos 通过资源页面复用连接外壳、页签、编辑器、列表和操作记录，不创建 SQL/命令文档或经验库。

Nacos 2.4.3 支持配置编辑、历史/Diff、监听者、服务和实例查询。人工在所有环境预览确认后可写；AI 写入在 SIT 直接执行、UAT 逐次人工授权、PVT／未设置拒绝，普通预览保留敏感值，SIT 授权明文预览后可修改敏感字段并直接发布，UAT 预览保持脱敏、发布时按完整明文差异授权一次。服务实例可在服务详情里直接下线/上线（只切 enabled，不删实例；临时实例仍受客户端心跳影响）。发布支持 YAML/JSON/Properties/XML/HTML 校验，在主题一致的对比框中显示错误并阻止提交；Text 明确不校验。XML/HTML 支持 SIT AI 安全局部修改。详见 [Nacos 指南](docs/datasource/nacos.md)。

### 发现、结果与关系视图

- **从其它数据源导入（Navicat / DBeaver / 配置文件）**：新建连接时从「从其它数据源导入」选择来源；配置文件来源支持读取本机 YAML / Properties / JSON 或从 Nacos 分组树勾选 Data ID，解析 MySQL / Oracle / Redis 单机 / Kafka / Nacos 候选并预览后可批量离线登记（不带密码）；Nacos MySQL / Oracle 候选还可单条填入新建连接表单，密码仅来自所读配置、不自动保存或连接。
- **结果全量导出**：分页结果可逐页拉取后导出 CSV/JSON，上限 50,000 行，可取消；达到上限时在文件名与界面标注截断。
- **运行 SQL 文件**：SQL 页签工具栏与连接行菜单可执行 `.sql` 文件（≤ 8 MiB）；按方言预检 DELIMITER、PL/SQL 块、psql 元命令、`GO` 批次与触发器，只读连接含写入与未闭合语句直接阻断。
- **导出 SQL**：单表或批量勾选表导出结构与数据（仅表，不含视图 / 触发器 / 存储过程 / 序列），上限 50,000 行与 100 MiB，触顶在文件与界面标注；Oracle 族固定单行 `INSERT`。
- **导入 CSV**：可写表支持编码 / 分隔符自动识别、导入前预检（必填 / 数值 / 日期 / 长度）、列映射与前 5 行预览；100 行一批独立提交，失败保留已提交批次并可重试本批或按原编码另存剩余行；Oracle 与 OceanBase Oracle 使用 `INSERT ALL`（OB 不支持时同事务逐行降级）。
- **只读 ER 图**：MySQL / Oracle 对象页可查看外键关系图；无外键时按命名约定保守推断并以虚线标注，单次最多 120 张表。
- **图表与离线报告**：结果区新增图表页签（折线/柱状/饼图，纯 SVG），可导出单文件离线 HTML 报告；报告不含脚本与外链，最多展示 5,000 行。

## 安装

```sh
dsh plugin --profile web add https://github.com/zhuoxiaoshuai/dsh-database/releases/latest/download/dsh-db-suite.tgz
```

装完后重启 `dsh web`。需要 Node.js 24 或以上。git 仓库里没有 `lib/`，不要用 `github:` 安装。

如果已经克隆了仓库，也可以在本地打包：

```sh
npm ci
npm pack
dsh plugin --profile web add ./dsh-db-suite-<版本>.tgz
```

`<版本>` 替换成 `npm pack` 输出的文件名，与 `package.json` 一致。

卸载：

```sh
dsh plugin --profile web remove dsh-db-suite
```

不要把 `cordis.patch.yml` 再抄进 profile。

桌面版的 PATH 里没有 `dsh`。从托盘打开 **DSH 终端**，然后执行：

```sh
dsh plugin --profile desktop add https://github.com/zhuoxiaoshuai/dsh-database/releases/latest/download/dsh-db-suite.tgz
```

插件是同一份，只是 profile 不同。`--profile web` 不会装进桌面应用。

上述下载链接始终指向最近一次正式发布。本地打包的文件名以 `npm pack` 输出为准，与 `package.json` 一致。发布包与本地源码的验收记录应分别核对。

## 最快 3 步

1. **打开页签。** 重启安装时选择的 profile，打开会话右侧的「数据库」页签。
2. **添加并测试连接。** 点击「我的连接」旁的 **＋**，填写连接信息，点「测试连接」，确认可用后点「连接」（编辑已有连接时为「保存并重连」）。
3. **执行或交给 AI。** 选择目标后执行一条语句；也可以打开 **AI Query**，让模型处理当前文档。

「测试连接」只校验表单，不会保存连接；保存后连接立即出现在列表。完整流程见[首次使用](#首次使用)。

## 首次使用

需要一个能登录的数据库账号。每一步做完都能看到结果。

1. **打开页签。** 重启你安装时选择的 profile，然后打开会话右侧的「数据库」页签。
2. **添加连接。** 点击「我的连接」旁的 **＋**，选择数据源，填写地址、账号及目标库／Service Name／DB 或 Broker 列表，并显式选择权限：SIT、UAT、PVT。不选则为「未设置」，AI 只读。
   > 提示：「测试连接」只校验表单，不会保存连接。
3. **建立连接。** 点击「连接」。窗口关闭后，连接行显示进度，可取消，失败后可直接改配置。
4. **跑一条语句。** SQL 先选目标库／Schema，再执行 MySQL 的 `SELECT 1;`、Oracle 的 `SELECT 1 FROM DUAL;`；Redis 执行 `PING`；Kafka 执行 `TOPICS`。

   **结果：** 出现结果网格；失败会留在连接行上，页签不关。
5. **交给 AI。** 打开 **AI Query**，说明连接、目标和任务，例如“查看当前 SQL，解释它的作用”。执行前核对当前目标与权限。

**结果：** 模型操作的是你眼前这份文档；用「接管」「归还 AI」决定谁来编辑。

SQL 查询和 AI Query 的格式化：选中文本后，「格式化全文」变为「格式化选中」，只替换选区，支持一次撤销／重做。

选中 `A001 A002`、多行编号或 `(001 002)` 再格式化，会得到 `'A001', 'A002'` 或 `('001', '002')`，方便构造 IN 条件。空格、换行、Tab 和英文逗号可混用；原有括号、顺序、重复项及前导零保留。

自动转换要求至少两个由字母、数字、中文或下划线组成的非关键字裸值，且至少一对值之间缺少逗号。已有完整逗号列表（如 `1, 2`）、引号、表达式及复杂符号按 SQL 排版；无选区时只排版全文。独立选区 `a b` 按两个值转换；UUID、日期、邮箱不自动转换。空白选区不处理，截断词元、字符串或注释的选区会提示重新选择。AI Query 中纯排版保持控制权，自动构造字符串列表及撤销／重做按人工编辑接管。格式化不会执行 SQL。

## 连接生命周期与隔离

连接的建立、目录加载、失败和恢复按连接独立管理。A 正在连接时仍可连接、查询或断开 B；后台完成不会切换当前工作区。每个连接同时只接受一个生命周期操作，重复操作 ID 不会重复派发；编辑使用候选 Worker，失败或取消保留原配置与在线登录。关闭表单、切换对话或 HTTP 回执丢失不会撤销已接受的后台连接，显式取消、断开、删除或卸载会终止它。

成功登录后的网络故障按 0.5、1、2、5、15、30、60 秒退避，随后每 60 秒恢复一次，加入 ±20% 抖动。认证、证书或配置错误停止自动恢复；首次登录失败保留离线条目，需修正配置后再连接。主动断开持久保存离线意图。停止自动恢复仅在当前 Host 运行期间暂停恢复，健康通道保持可用。AI 工具默认直接放行；需要重连主动离线或暂停恢复的连接时，会用已保存凭据自动连接并保持在线，没有可复用凭据则提示先在工作台登录。AI 状态查询只返回当前状态并触发符合该意图的后台恢复。Worker 丢失且无可复用凭据时需重新登录；密码和自定义 CA 仍只按既有加密保存选项保存。

最多 20 个活动或待连接的逻辑连接；建连及测试总并发 6，后台恢复最多占 4 个。查询每连接最多 3 个、AI 最多 2 个，全局最多 16 个、AI 最多 14 个。按需目录读取每连接最多 1 个，总数受 20 个连接上限约束；后台目录并发另限总计 4 个。前台优先并按连接轮转。空闲时不运行周期探活，实际请求和驱动断线事件才触发后台恢复。取消或超时先结束或隔离对应资源，最多等待 10 秒清理；无法隔离时才回收对应 Worker。清理完成前保留配额，健康通道仍可使用；旧连接代次的目录任务与结果会失效。恢复只修复资源，不重放失败的查询或写入。导入或复制的配置默认离线；旧文件缺少离线意图时按原有可复用登录规则兼容。

不再扫描整个 Schema 预热字段。展开目录时读取表名，SQL 引用具体对象时合并读取字段；索引、约束、DDL、存储和类型上下文在对应界面按需加载。类型目录按会话/Schema 缓存。目录读取共享一个绝对期限：可选详情软预算 10 秒、Worker 硬期限 20 秒、Host 兜底 25 秒，分项不可用不会伪装为空数据。局部恢复保留连接代次、左侧目录和现有结果，页签、连接及对话切换不会重新执行已有 SQL。显示结果缓存上限 32 MiB，优先回收非当前完成结果；草稿和在途操作保留，回收的结果优先从执行记录读取，无法读取时需手动执行。旧代次结果只供历史查看。

SQL 的目录、执行和维护会话总上限为 5；执行池 3 个名额由 SELECT、DML、EXPLAIN、SHOW 和保留的大字段会话共同使用。Redis 保留主客户端 1 个、额外 DB 最多 2 个、独立命令客户端最多 3 个，只淘汰空闲客户端。业务回执与清理回执独立结算，关闭失败不会虚增空闲名额。删除创建连接的对话不会终止共享连接的后台恢复。实现与接入方式见 [连接运行架构](docs/connection-runtime.md)，本轮证据见 [整改验收记录](docs/plans/connection-complete-repair-2026-10-28.md)。

受控生命周期回归和真实工作台组件验收使用模拟数据库 Worker。真实数据库断网与恢复、安装版 Desktop 验收仍需单独执行，未执行项为 `NOT_RUN`。

## AI 协作与权限

在 AI Query 中输入，或点击「接管」，会切换为用户控制；此时 AI 不能覆盖文本。编辑完成后点击「归还 AI」，让模型继续协作。普通查询页与 AI Query 是不同入口。

| 操作 | SIT | UAT | PVT／未设置 |
| --- | --- | --- | --- |
| 人工普通 SQL／接管后的共编 SQL | SQL 原文，按数据库账号权限执行 | SQL 原文，按数据库账号权限执行 | SQL 原文，按数据库账号权限执行 |
| AI SQL | 读取与写入直接执行，回执带结果与 verdict | 只读 | 只读 |
| 网格改数／结构化 DDL | 人工预览与确认后执行 | 人工预览与确认后执行 | 禁用 |
| 人工 Redis 命令台 | 按 ACL 和命令校验执行 | 按 ACL 和命令校验执行 | 按 ACL 和命令校验执行 |
| AI Redis | 结构化读取及 `db_execute kind=redis` | 结构化读取；禁用 `db_execute kind=redis` | 结构化读取；禁用 `db_execute kind=redis` |
| Kafka 读取 | 支持 | 支持 | 支持 |
| Kafka 写操作 | 人工确认或 AI 工具执行，仍受 Broker 权限限制 | 禁用 | 禁用 |

UAT 的网格改数与结构化 DDL 可用，仍需人工预览确认，并受数据库账号权限与连接只读锁约束；PVT／未设置仅禁用这两项。

**UAT／PVT／未设置不会阻止人工 SQL 或人工 Redis 命令写入。** 需要禁止写入时，请使用只读数据库账号或 Redis ACL。SIT 的 AI SQL 查询结果按原值返回给模型；普通人工查询不会因此自动发送结果给模型。SIT 同时也会跳过下面的敏感列脱敏（含结果文件），这是唯一会绕过脱敏的环境，判断依据是连接的环境标签。连接级只读锁只拦截写入通道，不改变脱敏判定：SIT 连接开启只读锁后，AI 查询结果（含结果文件）仍按原值返回。

每条连接可在表单的「敏感列」区配置有序脱敏规则：按列名匹配，可选限定表与 Schema，动作为 `allow`（原样返回）、`mask`（单元格替换为掩码对象）或 `omit`（整列删除）。优先级为 `Schema + 表 + 列` > `表 + 列` > `列`，同优先级取靠前的一条。规则保存后下一次 AI 读取结果立即生效，无需重启或重连。`password`、`token`、`secret` 等内置凭证列，以及命中凭证格式的单元格，在 SIT 之外的 AI 结果里始终按掩码处理，显式配置 `allow` 也无法绕过（SIT 例外见上）。

每条连接还可配置表级**数据锁**：`只读` 让 AI 只能读该表，`禁止访问` 让 AI 读写都被拒绝；可选限定 Schema，表名大小写不敏感，同一张表同时命中时「禁止访问」优先。数据锁只约束 AI，人工 SQL、网格改数和结构维护仍按数据库账号权限执行。多语句执行逐句判定，任一句命中即整批拒绝。配置了数据锁时，无法解析出表名的 AI 语句直接拒绝（不再当成「未命中」放行）；读语句同样要能定位表，否则按拒绝处理。

「表释义」可为表补一句话业务含义（可选限定 Schema）。AI 查看表结构（`db_describe` / `db_list`）时，表详情回执带 `note`，表列表回执带 `notes`（仅命中的表）。释义只作为上下文，不参与权限、锁与脱敏判定。

导入连接时，`dev`／`test` 归为 SIT，`staging` 归为 UAT，`prod` 与其他未知写法一律归为**未设置**（AI 只读，人工 SQL 仍按账号权限）。新建连接同样默认未设置，需要 AI 写入时请显式选 SIT；AI 工具批量登记的连接固定为未设置，且不接受调用方自带的环境标签。把 SIT 的 AI 写入改成逐次人工确认，可在插件配置里打开 `confirmSitWrites`（默认关闭）。密码默认只在当前登录期间保留于内存；Windows 可选「记住密码」，使用当前用户 DPAPI 加密保存。密码只在 Host 内存或 Windows DPAPI 密文中，不作为 AI 工具参数；CA 私钥材料同理。详见 [SECURITY.md](SECURITY.md)。

AI 写操作的审批与结果（待确认、批准、拒绝、结果未知、异常）会追加到 `<DSH home>/database/audit/audit.jsonl`，该目录跨 profile 共享。每条记录只含结构化摘要：动作、连接、环境、目标、语句类型、涉及表、语句 SHA-256 和执行 ID；不写入 SQL 原文、绑定参数、密码、CA 材料或连接串。文件达到 5MB 时轮转，保留 3 份历史。审计只覆盖 AI 通道，人工写入不在本轮范围；审计写入失败不影响审批与执行结果。另外，AI 交付的大结果 CSV 现在带 UTF-8 BOM，用 Excel 直接打开中文不再乱码。

写操作中断或丢失回执时，结果可能标为「未知」：数据可能已经写入。先核对实际状态，再决定下一步；系统不会自动重放未知写入。重连会使旧请求与执行目标失效。

## MySQL

![MySQL 结果](docs/screenshots/mysql-results.png)

驱动是 mysql2，默认端口 3306。对象树按库 → 表 → 列展开。标识符用反引号，分页用 `LIMIT` / `OFFSET`。`mysql`、`information_schema`、`performance_schema`、`sys` 会留在树上。

```sql
SELECT 9007199254740993 AS id;
```

账号有权限时，目录里能看到字段、索引、约束和 `SHOW CREATE`。没有权限时会写出原因，而不是空白失败。

对象浏览的筛选、排序和分页在库端完成，默认返回 500 行，上限是 500 行或 1 MiB。人工 SQL 直接交给驱动执行，不注入只读事务、结果上限或插件执行超时，详见[人工 SQL 执行](docs/datasource/manual-sql.md)。取消查询不会断开这次登录。

网格改数走参数化语句：先预览，确认一次，并按主键核对原记录。发生冲突会回滚，草稿还留着。

DDL 最多 20 步，审批有效期 5 分钟。破坏性操作要在窗口里填写表名。某一步失败就停，不会把整段 DDL 当成一次事务回滚。

`db_execute` 最多执行 8 条语句，每条最多 500 行；UAT／PVT 只读，SIT 可执行 DML。整批先做静态校验，再顺序执行，第一条出错后停止。已提交语句不会因后续失败自动回滚。

BIGINT 在驱动里就会以字符串返回。二进制单元格显示可读 UTF-8 文本或十六进制字节（BIT 显示二进制位），二进制列在网格中保持只读。

## Oracle

![Oracle 目录](docs/screenshots/oracle-catalog.png)

SQL 页面和 MySQL 相同。对象按 Schema 组织；未加双引号的 SQL 标识符按 Oracle 规则转为大写，加双引号时保留大小写。如果存在与用户名同名的 Schema，默认进入那个 Schema。标识符用双引号；分页用 `OFFSET … ROWS FETCH FIRST … ROWS ONLY`；执行计划用 `EXPLAIN PLAN FOR`。q-quote 可以使用，`#` 注释不行。

驱动是 oracledb Thin，默认端口 1521，连接表单支持 Service Name 和 SID；SID 实连验收仍为 `NOT_RUN`。NUMBER 和时间类型按 STRING 取出。视图和同义词只能看元数据。查询如果带 LOB 列会失败。

## Redis

![Redis Key](docs/screenshots/redis-keys.png)

需要 Redis 7.2 或以上；Hash 字段级 TTL 编辑使用 `HEXPIRE`，需要 Redis 7.4。对象树按 DB → Key 展开。SCAN 分页可能出现空页或重复，游标还没结束时界面会标明。

```text
PING
```

支持单机、一台哨兵，或一个集群种子节点。ACL、TLS、自定义 CA 都是可选的。哨兵只填一个地址，用户名和密码在哨兵与 Redis 之间共用。集群模式下，主机字段是种子节点，DB 只能是 0。

Key 浏览和命令台用的不是同一条连接。命令台执行一条 CLI 写法的命令后就会关闭。在命令台里执行 `SELECT` 或 `MULTI`，不会改左边的树。

人工命令台在 SIT／UAT／PVT 均可执行命令；AI 的 `db_execute kind=redis` 仅在 SIT 可用，其他环境使用结构化读取工具。`DSH_REDIS_COMMAND_BLACKLIST` 默认是空的，实际限制仍看 Redis ACL。

## Kafka

![Kafka Topic](docs/screenshots/kafka-topic.png)

支持 Topic／消费组搜索与分页、分区和 Lag 查看、Topic 配置、按时间定位和有界消息检索。PEEK 使用临时消费组且不提交业务消费位点。

```text
TOPICS SEARCH "orders"
GROUP "billing" TOPIC "orders"
PEEK "orders" PARTITION 0 FROM LATEST LIMIT 20
```

把示例中的 Topic 和消费组替换为实际名称。SIT 可发布单条／限量批量消息、重发完整消息、发布 compact 墓碑、创建 `dsh-test-` Topic，以及调整无运行成员消费组的位点；已有消息不能原地修改。

支持无认证、TLS＋CA、PLAIN、SCRAM-SHA-256／512；不支持 Kerberos、OAuth 或客户端证书。完整命令、字节与结果上限、确认及未知回执处理见 [Kafka 使用指南](docs/datasource/kafka.md)。

## AI 工具

**工具面。** 固定 17 个工具：`db_status`、`db_list`、`db_describe`、`db_read`、`db_execute`、`db_editor`、`db_history`、`db_templates`、`db_import`、`db_help`、`db_memory`，外加专属的 `kafka_scan`、`kafka_produce`、`kafka_tombstone`、`kafka_create_topic`、`kafka_set_group_offsets` 和 `nacos_config_write`。`GET /plugins/database/status` 返回已注册工具名。

`db_status` 返回带 `connectionId`、`generation` 的可用目标，支持 target/query/folder/environment/family 过滤；`topic` 加载单项用法。某类数据源只有一条在线连接时可省略目标，写操作和多候选必须显式指定。列表用 `db_list`（schema/table/key/topic/group/namespace/config/service），结构用 `db_describe`，内容用 `db_read`，SQL（参数名固定为 `command`）和仅 SIT 的 Redis 命令用 `db_execute`，读当前 SQL 或查询页页签用 `db_editor`，经验库只读用 `db_templates`，登记连接主机用 `db_import`。列表和结构不要用 SQL 查 `information_schema` 或 `SHOW TABLES`。

Kafka 的 `kafka_scan` 接收 `offsets`/`timestamp`，`kafka_produce` 支持单条 `value` 或 `messages` 批量（1–10 条），`kafka_create_topic` / `kafka_set_group_offsets` 仅 SIT。Nacos 读取走 `db_list` / `db_describe` / `db_read`（`kind=namespace|config|config_version|service`，`db_read` 可传 `unmask:true` 在 SIT/UAT 申请查看明文）；`nacos_config_write` 负责 SIT 直接、UAT 经人工逐次授权的 preview/publish/delete 与实例上下线，要求预览令牌与 MD5。完整命令、上限与确认规则见 [Kafka 使用指南](docs/datasource/kafka.md) 与 [Nacos 指南](docs/datasource/nacos.md)。

AI 单条 SQL 结果达到 500 行或超过 64 KiB 时，完整结果会写入当前会话工作区的 `.dsh/database-results/` 目录（CSV），回执只保留摘要、行数与相对路径，模型可继续用读取工具查看该文件；该目录最多保留最近 20 个结果文件，写入新文件时清理最旧。未达阈值时仍内联返回。写入失败（如宿主未提供文件系统或写入被沙箱拒绝）时查询照常成功，退回内联截断结果并附警告。可用插件配置 `resultFileMaxRows` 调整行数阈值，`resultFilesEnabled=false` 关闭文件交付。

<details>
<summary>展开工具参考</summary>

| 工具 | 说明 |
| --- | --- |
| `db_status` | 列目标和能力；可选 `topic` 返回单项用法 |
| `db_list` | 列 schema/table/key/topic/group/namespace/config/service；支持 `search`、`offset`/`cursor`、`refresh`、`target:"auto"` |
| `db_describe` | 对象结构/详情；SQL `detail` 取 `full`/`keys`/`indexes`/`definition`/`storage`/`types` |
| `db_read` | 读内容：表行、Redis Key、Kafka 消息、Nacos 配置 |
| `db_execute` | 用 `command` 执行 SQL（多语句首错停止）或仅 SIT 的 Redis 命令（`kind=redis`）；UAT／PVT 只读 |
| `db_editor` | 读当前 SQL（`scope=current`）或查询页页签（`scope=tabs`），不执行 |
| `db_history` | 按 `taskId` 或 `executionId` 回看执行记录与 verdict |
| `db_templates` | 经验库只读：`libraries`/`search`/`get`/`cluster` |
| `db_import` | 登记连接主机，不校验也不保存密码 |
| `db_help` `db_memory` | 内置能力帮助与每个助手独立的长期记忆，不访问数据库 |
| `kafka_scan` `kafka_produce` `kafka_tombstone` | 跨分区有界扫描；仅 SIT 的单条／批量发布与 compact 墓碑 |
| `kafka_create_topic` `kafka_set_group_offsets` | 仅 SIT 创建测试 Topic、调整无运行成员消费组位点 |
| `nacos_config_write` | SIT 直接执行、UAT 经人工逐次授权的配置 preview/publish/delete、实例上下线与明文预览；要求预览令牌与 MD5 |

</details>
## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 插件安装后没有页签 | 重启安装时选择的 profile，刷新页面；不要重复手写 `cordis.patch.yml` |
| 桌面版找不到 `dsh` | 从托盘打开 DSH 终端 |
| 测试连接成功，但连接列表里没有这条连接 | 「测试连接」只校验表单，不会保存；点「连接」或「保存并重连」后才会加入列表 |
| `/plugins/database/connections` 冲突 | 检查旧版 remote-exec 是否仍带数据库页面 |
| AI 无法更新或执行当前内容 | 检查是否已接管，保存完成后归还 AI；重连后刷新连接状态 |
| AI 无法修改当前文本 | 文本可能已被你接管；点「归还 AI」交回控制，保存后再让 AI 修改 |
| Oracle 查询包含 LOB | 选择普通字段；按需 LOB 查看尚未接入 |
| Redis 命令台 `SELECT` 后左侧 DB 没变 | 在对象树里选择 DB；命令台每次使用独立连接 |
| 写入显示「未知」 | 回读目标确认实际变化，避免直接重复提交 |
| 查询超时 | SQL 驱动查询时限为 25 秒，Host 查询期限为 32 秒；维护与各数据源另有时限，见[超时配置](src/host/request-timeouts.mjs) |

## 开发

需要 Node.js 24 或以上。先在仓库目录装依赖，再跑检查：

```sh
npm ci
npm run check
npm run test:package-closure
```

`check` 包含 Host／Client 类型检查、单元测试及构建；包闭包检查另行验证运行时文件。

构建 OceanBase 桥接另需 JDK（CI 用 21）和 Maven。`npm run build` 在 `jdbc/target/` 比 `jdbc/pom.xml`、`jdbc/src` 新时直接复用，Maven 产物从 `artifacts/maven/` 解析；干净克隆没有 `jdbc/target/`，首次构建会跑 Maven。`npm test` 的前置构建是可选的：缺 JDK/Maven 时跳过 OceanBase 桥接用例并打印原因，其余测试照常；需要覆盖 OB 时显式运行 `npm run build:ob-jdbc` 与 `npm run test:ob`。

数据库实连与浏览器验收单独运行：

| 命令 | 前提与范围 |
| --- | --- |
| `npm run test:sql-workspace` | Microsoft Edge；MySQL／Oracle 客户端受控桥接验收 |
| `npm run test:workspace-races` | Microsoft Edge；共编保存、控制与目标切换竞态 |
| `npm run test:execution-boundary` | Microsoft Edge；执行边界与网格值语义的受控验收 |
| `npm run test:mysql`／`test:oracle` | Docker Linux Engine；创建独占临时数据库并清理，不代表 Oracle 19c／SID 验收 |
| `npm run test:redis` | Docker、OpenSSL；临时 Redis 普通与 TLS 验收，OpenSSL 可通过 `DSH_OPENSSL` 指定 |
| `npm run test:kafka` | Docker、OpenSSL；隔离 Broker 验收 |
| `npm run test:host` | Harness 安装目录（`DSH_DESKTOP_APP`）和 Chrome（可用 `DSH_TEST_BROWSER` 指定其他支持的浏览器）；在临时 profile 中安装并启动 Web 宿主 |

Windows PowerShell 的宿主验收示例：

```powershell
$env:DSH_DESKTOP_APP = 'C:\path\to\DeepSeek Harness'
npm run test:host
# 按需启用实连检查；数据库测试需要 Docker
$env:DSH_TEST_DATABASES = '1'
$env:DSH_TEST_REDIS = '1'
$env:DSH_TEST_KAFKA = '1'
npm run test:host
```

POSIX Shell 使用 `DSH_DESKTOP_APP="/path/to/install" npm run test:host`。测试结果写入 `artifacts/`；受控桥接、隔离实连和安装宿主验收分别记录。`test:host` 不代表真实 Desktop 界面或模型调用已验收。

## 能力矩阵

数据源能力、共享限额、环境权限和验收入口以[能力矩阵](docs/能力矩阵.md)为准。该文件由代码生成；本文件的叙述与它冲突时，以矩阵和代码为准。

## 兼容与验收记录

当前依赖：mysql2 3.24.4、oracledb 7.0.1、redis 6.2.1、kafkajs 2.2.4。历史验证涉及 Harness `0.1.2-rc.1`、`0.1.7-rc.2`、`0.2.0-rc.2`，当前已验证到 `0.3.0-rc.1`（2026-12-15，一次性 Web profile 启动与侧栏冒烟 PASS）；MySQL 8.4／8.0.32、Oracle Free 23／19c Service、Redis 8.10.2 及 Kafka 测试实例；这些记录不自动覆盖后续源码或所有认证组合。

| 记录 | 验证范围与边界 |
| --- | --- |
| [DSH 0.3.0-rc.1 冒烟（2026-12-15）](docs/compatibility.md) | 一次性 profile 安装后 Host、Loader、认证准入、侧栏挂载、状态与连接接口、执行列表通过；真实数据库、真实模型与 Desktop 窗口 `NOT_RUN` |
| [执行边界修复（2026-10-05）](docs/plans/execution-boundary-implementation.md) | 记录当时通过类型检查、768 项单测、受控浏览器、构建与包闭包；最终四源实连重跑、Oracle 19c／SID、安装版 Desktop、真实模型为 `NOT_RUN` |
| [Kafka 排障扩展（2026-10-04～05）](docs/plans/kafka-repair-implementation.md) | 记录受控回归与阶段隔离实连；最终代码实连重跑及安装／模型验收为 `NOT_RUN` |
| [历史安装与数据源验收](docs/data-source-foundation-progress.md) | 查看当时安装版本、环境与覆盖范围 |

以上是按日期保存的证据。按 DSH 版本、Node、界面与启动结果整理的证据见[兼容性证据](docs/compatibility.md)，本表不重复。安装不做版本门禁：宿主版本不在已验证范围内时，以 `docs/compatibility.md` 的最新记录为准，升级前先跑 `npm run test:host`。

## 文档与反馈

- [文档索引](docs/README.md)、[架构说明](docs/data-source-architecture.md)、[数据源接入指南](docs/data-source-onboarding.md)
- [Kafka 使用指南](docs/datasource/kafka.md)、[实施记录索引](docs/plans/README.md)
- [Issues](https://github.com/zhuoxiaoshuai/dsh-database/issues)、[安全说明](SECURITY.md)

## 打包与源码说明

打包统一使用公共安装器流程，默认只打包；安装需显式指定 `-Install`。参见[打包与独立运行验收](docs/packaging.md)。

插件包与独立网页包共用同一份产物：`lib/preview`、`lib/serve.js`、`lib/launch.js` 只服务 standalone 路径，`dsh plugin add` 会安装但永不加载它们。把两种分发形态拆开可为插件包减掉约 5 MB。

OceanBase Oracle 候选修复：字符结果保持原值；创建中的 JDBC 会话可按操作取消，迟到资源清理后归还名额；目录预算按请求传递；生成列写入与权限故障由后端校验。真实 OB 补丁及断网恢复仍需独立验收。

工作台公共视觉重构：六类数据源统一使用标题、操作、状态、指标、筛选和分栏组件；次级操作自动收进菜单，离线与失败区分，折叠与恢复保留已有内容。见[迁移与本轮验收记录](docs/plans/workbench-common-visual-refactor-2026-10-29.md)与[冗余审计](docs/plans/redundancy-audit-2026-11-02.md)。

## 贡献

- 提 issue 时带上完整命令、连接环境标签和实际现象。网格或失败行的截图比一段描述省时间。
- 提 PR 前跑 `npm run check`。`docs:check` 会把能力矩阵和代码对上，改能力后先跑 `npm run docs:matrix`。
- `README.md` 和 `README.zh.md` 同步改，每个 `##` 章节两边都要有。
- 没跑过的验收不要写成通过；`NOT_RUN`、范围和日期都保留。

## 许可证

[Apache-2.0](LICENSE) © 2026 刘帅卓
