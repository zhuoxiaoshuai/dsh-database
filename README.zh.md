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
- **写入按环境分级。** 新建连接默认「未设置」，与 UAT／PVT 一样 AI 只读；要让 AI 写入必须显式选 SIT。人工写入始终走数据库账号权限，真正的刹车是只读账号或 Redis ACL。
- **连接互不阻塞。** 一条在连接、失败或恢复，不影响另一条。恢复从 0.5 秒退到 60 秒；未知写入绝不重放。
- **改数和 DDL 要确认两次。** 先预览，再确认，然后按原主键行核对。冲突会回滚并留下草稿；DDL 第一步出错就停。
- **由 AI 编写，也由 AI 自检。** 整个仓库是 AI 写的；`npm run check` 可复跑类型检查、单元测试、文档真实性、样式和构建。

## 本次更新

`1.0.57`：当前版本。以下是相对 `0.1.0-alpha` 的近期变更。

- **只读判定补齐 fail-closed（2026-12-15）**：PostgreSQL 的 `SELECT ... INTO <表>` 与数据修改 CTE 现在一律按写入处理，AI 在 UAT／PVT／未设置和连接只读锁下都会被拒绝；只读 CTE 里的基表也会进入表锁判定。
- **表锁收表补齐（2026-12-15）**：PostgreSQL 的 `FROM` 子查询、SQLite 的读写语句、Oracle 的多目标写入都参与表锁判定；配置了数据锁却定位不到表时直接拒绝，不再当成「未命中」放行。
- **新连接默认「未设置」**：与 UAT／PVT 一样 AI 只读，AI 写入必须显式选 SIT；导入时 `prod` 与未知标签同样归为未设置。
- **主题跟随宿主**：语义色改为优先取宿主 `--dsw-alias-*`，宿主自定义主题能生效，独立预览页仍回落到内置色板。

- **AI 工具默认切到 v2 工具面**：15 个工具（`db_*` 公共入口加六个专属写入入口）。在插件配置里设 `aiToolSurface: 'v1'` 可回退到 24 个旧名称；`v2-preview` 仍作为 v2 的旧别名接受。
- `GET /plugins/database/status` 返回实际注册的工具面：`aiToolSurface: 'v1' | 'v2'`。
- 对话结果卡同时接管 `db_execute`（v2）与 `database_execute_sql`（v1），旧会话里的卡片照常显示。
- 表级维护补上新建、重命名、清空和删除入口；破坏性操作需要输入目标表名。
- CSV 导入按表头映射可写字段，每批最多 100 行、单批单事务提交。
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

Nacos 2.4.3 支持配置编辑、历史/Diff、监听者、服务和实例查询。人工在所有环境预览确认后可写；AI 仅 SIT 可写，局部修改保留敏感值。服务实例可在服务详情里直接下线/上线（只切 enabled，不删实例；临时实例仍受客户端心跳影响）。发布支持 YAML/JSON/Properties/XML/HTML 校验，在主题一致的对比框中显示错误并阻止提交；Text 明确不校验。XML/HTML 支持 SIT AI 安全局部修改。详见 [Nacos 指南](docs/datasource/nacos.md)。

### 发现、结果与关系视图

- **从 Nacos 发现数据源**：新建连接时选择已有 Nacos 连接，扫描配置里的 `spring.datasource` JDBC URL，解析占位符后列出候选；只预填表单，密码留空，不自动保存或连接。
- **结果全量导出**：分页结果可逐页拉取后导出 CSV/JSON，上限 50,000 行，可取消；达到上限时在文件名与界面标注截断。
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

| 操作 | SIT | UAT／PVT／未设置 |
| --- | --- | --- |
| 人工普通 SQL／接管后的共编 SQL | SQL 原文，按数据库账号权限执行 | SQL 原文，按数据库账号权限执行 |
| AI SQL | 读取与写入直接执行，回执带结果与 verdict | 只读 |
| 网格改数／结构化 DDL | 人工预览与确认后执行 | 禁用 |
| 人工 Redis 命令台 | 按 ACL 和命令校验执行 | 按 ACL 和命令校验执行 |
| AI Redis | 结构化读取及 `redis_execute` | 结构化读取；禁用 `redis_execute` |
| Kafka 读取 | 支持 | 支持 |
| Kafka 写操作 | 人工确认或 AI 工具执行，仍受 Broker 权限限制 | 禁用 |

**UAT／PVT／未设置不会阻止人工 SQL 或人工 Redis 命令写入。** 需要禁止写入时，请使用只读数据库账号或 Redis ACL。SIT 的 AI SQL 查询结果按原值返回给模型；普通人工查询不会因此自动发送结果给模型。SIT 同时也会跳过下面的敏感列脱敏（含结果文件），这是唯一会绕过脱敏的环境，判断依据是连接的环境标签。

每条连接可在表单的「敏感列」区配置有序脱敏规则：按列名匹配，可选限定表与 Schema，动作为 `allow`（原样返回）、`mask`（单元格替换为掩码对象）或 `omit`（整列删除）。优先级为 `Schema + 表 + 列` > `表 + 列` > `列`，同优先级取靠前的一条。规则保存后下一次 AI 读取结果立即生效，无需重启或重连。`password`、`token`、`secret` 等内置凭证列，以及命中凭证格式的单元格，在 SIT 之外的 AI 结果里始终按掩码处理，显式配置 `allow` 也无法绕过（SIT 例外见上）。

每条连接还可配置表级**数据锁**：`只读` 让 AI 只能读该表，`禁止访问` 让 AI 读写都被拒绝；可选限定 Schema，表名大小写不敏感，同一张表同时命中时「禁止访问」优先。数据锁只约束 AI，人工 SQL、网格改数和结构维护仍按数据库账号权限执行。多语句执行逐句判定，任一句命中即整批拒绝。配置了数据锁时，无法解析出表名的 AI 语句直接拒绝（不再当成「未命中」放行）；读语句同样要能定位表，否则按拒绝处理。

「表释义」可为表补一句话业务含义（可选限定 Schema）。AI 调用 `database_catalog` 时，表详情回执带 `note`，表列表回执带 `notes`（仅命中的表）。释义只作为上下文，不参与权限、锁与脱敏判定。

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

`database_execute_sql` 最多执行 8 条语句，每条最多 500 行；UAT／PVT 只读，SIT 可执行 DML。整批先做静态校验，再顺序执行，第一条出错后停止。已提交语句不会因后续失败自动回滚。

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

人工命令台在 SIT／UAT／PVT 均可执行命令；AI 的 `redis_execute` 仅在 SIT 可用，其他环境使用结构化读取工具。`DSH_REDIS_COMMAND_BLACKLIST` 默认是空的，实际限制仍看 Redis ACL。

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

**工具面。** 默认是 v2：`db_status`、`db_list`、`db_describe`、`db_read`、`db_execute`、`db_editor`、`db_history`、`db_templates`、`db_import`，外加专属的 `kafka_scan`、`kafka_produce`、`kafka_tombstone`、`kafka_create_topic`、`kafka_set_group_offsets` 和 `nacos_config_write`。在插件配置里设 `aiToolSurface: 'v1'` 改为注册 24 个旧名称；`v2-preview` 是 v2 的旧别名。`GET /plugins/database/status` 返回实际注册的工具面。下面的正文和参考表仍按 v1 名称书写，本节末尾的迁移表逐条对应。

`database_status` 不传 topic 时返回已登录的 SQL 连接，以及带 `connectionId`、`generation` 的下一步参数。Redis、Kafka、Nacos 用各自的 `*_status`。传 topic 才加载某一节用法。缺连接或 generation 过期时，工具返回当前连接列表。该数据源只有一条已登录连接时，可以省略 `connectionId` 和 `generation`。`database_execute_sql` 传入 `sql` 就会执行，即使同时带了 `action=read`。`action=read` 且没有 `sql` 时读取最近活动的 SQL 连接的当前语句；工作台没有语句时返回 `empty`，不回空 `sql`。列表和结构用 `database_catalog`，不要 `SHOW TABLES`。

`kafka_scan` 的 `offsets`/`timestamp`、`kafka_produce` 的 `headers` 是对象，`kafka_produce_batch` 的 `messages` 是数组；`kafka_produce` 的 `value`/`key` 可传文本或 `{base64}`。`kafka_peek` 的 `from` 取 `BEGINNING`、`LATEST` 或 `OFFSET`。

AI 单条 SQL 结果达到 500 行或超过 64 KiB 时，完整结果会写入当前会话工作区的 `.dsh/database-results/` 目录（CSV），回执只保留摘要、行数与相对路径，模型可继续用读取工具查看该文件；该目录最多保留最近 20 个结果文件，写入新文件时清理最旧。未达阈值时仍内联返回。写入失败（如宿主未提供文件系统或写入被沙箱拒绝）时查询照常成功，退回内联截断结果并附警告。可用插件配置 `resultFileMaxRows` 调整行数阈值，`resultFilesEnabled=false` 关闭文件交付。

<details>
<summary>展开工具参考</summary>

| 工具 | 说明 |
| --- | --- |
| `database_status` | 已登录 SQL 连接，以及可直接套用的下一步参数。传 topic 只返回那一节用法 |
| `database_catalog` | `schemas` / `tables` / `table`。不要用 SQL 去查 `information_schema` |
| `database_execute_sql` | `action=read` 读取当前 AI Query 文本；加 `scope=tabs` 读查询页页签；带上 `sql` 则执行；UAT／PVT 只读，SIT 可写 |
| `database_templates` | 经验库只读：列出、检索、读取、分组。不执行，也不保存 |
| `database_import_connections` | 登记主机，不接收密码 |
| `redis_status` `redis_key` | 已登录 Redis 连接；`redis_key action=scan` 游标列 Key，`action=read` 读类型、TTL、值 |
| `redis_execute` | 仅 SIT，一次一条命令 |
| `kafka_status` `kafka_topics` | 连接；Topic 操作：`action=list` 搜索分页、`describe` 分区水位、`config` 配置、`time_offsets` 时间定位、`groups` 反查消费组 |
| `kafka_groups` | 消费组操作：`action=list` 搜索分页、`status` 单组详情、`topics` 关联 Topic、`lag` 分区积压 |
| `kafka_peek` | peek 一个分区。`from` 为 `BEGINNING`、`LATEST` 或 `OFFSET`。接管编辑器后会拒绝 |
| `kafka_scan` | 有界跨分区扫描，按 `key`/`header` 精确匹配；`offsets` 与 `timestamp` 二选一 |
| `kafka_produce` `kafka_produce_batch` `kafka_tombstone` | SIT 单条／批量发布及 compact 墓碑。`value`/`key` 传文本或 `{base64}`；`messages` 是数组 |
| `kafka_create_topic` `kafka_set_group_offsets` | SIT 创建测试 Topic、调整无运行成员消费组位点 |
| `nacos_status` `nacos_namespaces` | 已登录 Nacos 连接；Namespace 列表 |
| `nacos_config` `nacos_config_write` `nacos_services` | 配置读（search/get/history/listeners）、配置写（仅 SIT 的 preview/publish/delete）、服务读（search/detail） |

</details>

### v1 → v2 名称迁移

24 个旧名称全部列出。原来用一个工具切换多个动作的，v2 里改成同一个工具上的 `kind`。

| 旧名称 | v2 调用 |
| --- | --- |
| `database_status` | `db_status` |
| `database_catalog` | `db_list` / `db_describe` |
| `database_execute_sql` | `db_execute` / `db_read` |
| `database_history` | `db_history` |
| `database_templates` | `db_templates` |
| `database_import_connections` | `db_import` |
| `redis_status` | `db_status` |
| `redis_key` | `db_list kind=key` / `db_read kind=key` |
| `redis_execute` | `db_execute kind=redis` |
| `kafka_status` | `db_status` |
| `kafka_topics` | `db_list kind=topic` / `db_describe kind=topic` |
| `kafka_groups` | `db_list kind=group` / `db_describe kind=group` |
| `kafka_peek` | `db_read kind=topic` |
| `kafka_scan` | `kafka_scan` |
| `kafka_produce` | `kafka_produce` |
| `kafka_produce_batch` | `kafka_produce`（`messages` 批量） |
| `kafka_tombstone` | `kafka_tombstone` |
| `kafka_create_topic` | `kafka_create_topic` |
| `kafka_set_group_offsets` | `kafka_set_group_offsets` |
| `nacos_status` | `db_status` |
| `nacos_namespaces` | `db_list kind=namespace` |
| `nacos_config` | `db_list` / `db_read kind=config` |
| `nacos_services` | `db_list` / `db_describe kind=service` |
| `nacos_config_write` | `nacos_config_write` |

`db_editor`（读当前 SQL 或查询页页签）在 v1 没有对应名称。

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
