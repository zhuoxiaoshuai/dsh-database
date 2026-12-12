# 七类数据源接入计划

> 范围：PostgreSQL、SQL Server、MariaDB、OceanBase MySQL、Snowflake、MongoDB、HBase。
> 性质：调研结论 + 分波实施计划；不含代码改动。事实优先级：当前代码/本轮实测 > 官方文档 > 历史文档。
> 已确认决策：① 7 个全部纳入，分波落地；② 严格纯 JS + 自写薄客户端；③ MongoDB 只读浏览与查询、HBase 只读 REST 浏览。
> **执行状态（2026-12-11）**：Wave 0 前期工作已按 [prepare-datasource-onboarding](../../.trae/specs/prepare-datasource-onboarding/spec.md) 落地，实际改动与偏差见 `docs/staging/plans/2026-12-11-datasource-onboarding-prep-done.md`。下文 Wave 1–6 尚未开工。

---

## 一、结论先行

1. **两条扩展路径，不混用**：
   - SQL 方言（PostgreSQL / SQL Server / MariaDB / OceanBase MySQL / Snowflake）复用现有 `connection-worker.mjs` + Provider 契约，只加方言目录、目录查询、策略与维护钩子。
   - MongoDB / HBase 是**新 family**，需要独立 worker、独立树、结果渲染与只读操作面，不能伪装成 SQL 方言。
2. **依赖策略落地方式**：
   - PostgreSQL → `pg`（MIT，纯 JS，`pg-native` 可选不装）。
   - SQL Server → `mssql` + `tedious`（MIT，纯 JS）。
   - MariaDB / OceanBase MySQL → 复用已有 `mysql2`。
   - Snowflake → **自写 SQL REST v2 薄客户端**，不引入 `snowflake-sdk`。实测 npm 上 `snowflake-sdk@3.5.0` 直接依赖数十项（并连带 AWS/Azure/GCP SDK、axios、winston），且 2026 年 v4 已改为 Rust 原生 addon，均违背“纯 JS、可控依赖”前提。
   - MongoDB → 官方 `mongodb` 驱动（Apache-2.0，纯 JS，Kerberos/zstd/AWS 均为可选 peer）。
   - HBase → 不引入 `hbase@0.6.1`（2019 年后停更，可选 `krb5` 原生依赖），自写 REST（Stargate）只读客户端。
3. **命名空间模型**：PostgreSQL、Snowflake 采用“连接固定 database，schema 作 namespace”，与现有单层模型对齐；不做多库切换。SQL Server 同理（database 固定、schema 作 namespace）。
4. **独立 id 而非兼容提示**：MariaDB、OceanBase MySQL 各自独立 id（从 MySQL 派生），换取正确的格式化语言、连接字段（租户/集群）与能力声明；成本远低于新写方言，符合 `oceanbase-oracle` 的复用基线（514 行 / Oracle 1255 行）。
5. **首期能力收紧**：OceanBase MySQL 结构维护先关（同 `oceanbase-oracle`）；Snowflake 首期只读；MongoDB / HBase 只读。写入能力在对应真实库验收通过后单独开启。
6. **Navicat 评估**：连接与对象导航可对齐；数据传输/同步/备份/自动化/BI/可视化查询构建器不纳入本插件边界。Navicat 不支持 HBase，该项没有可参考的产品设计。
7. **硬门禁**：Snowflake、MongoDB、HBase 没有真实实例证据前不得合并 UI 入口；验收报告缺失即 `NOT_RUN`，不得折算为通过。

---

## 二、现状基线（代码事实）

### 2.1 现有数据源
`mysql`、`oracle`、`oceanbase-oracle`、`sqlite`（只读）、`redis`、`kafka`、`nacos`。

能力矩阵（`docs/能力矩阵.md`）：MySQL / Oracle 支持结构维护；OceanBase Oracle、SQLite 不支持；SQLite 为文件型只读。

### 2.2 SQL 方言扩展的既有机制
- 所有 SQL 方言共用一个 worker：`src/host/connection-worker.mjs:68` 按 `input.dialect` 取 `getSqlDataSource()`。
- Provider 注册校验：`src/host/data-sources/provider-registry.mjs`
  - 11 个 driver 方法（`openCatalog/openQuery/openMaintenance/destroy/cancel/probe/prepareReadonly/reset/runSelect/prepareWrite/executeWrite`）。
  - SQL 运行时钩子：`quote/bindPlaceholder/limitClause/filterBind`、`identifierCase`。
  - 数据维护钩子：`equality/bindValue/writableObjectStatement`。
  - 结构维护钩子：`maxIdentifierBytes/escapeLiteral/columnTypePattern/identityClause/inlineColumnComment/supportsColumnComment/createTableSuffix/renameTable/commentTable/columnDefinition/indexName/dropIndex/dropConstraint/analyzeTable`。
- 客户端 SQL 模块几乎零成本：`src/client/data-sources/mysql.tsx` 12 行，共享 `useSqlWorkspaceBindings`。
- 打包递归收集：`scripts/runtime-output-map.mjs:19`，新方言目录自动进包；`verifyHostBoundary` 阻止 driver/catalog/maintenance 泄漏进 Host 主包。

### 2.3 当前必须先清的公共硬编码
| 位置 | 现状 | 影响 |
|---|---|---|
| `src/host/ddl-plan.mjs:53` | `ALTER TABLE ... MODIFY` 写死 | PostgreSQL / SQL Server 没有 `MODIFY` |
| `src/host/ddl-plan.mjs:51` | `COMMENT ON COLUMN` 写死，报错文案写“MySQL 字段注释…” | SQL Server 用扩展属性，Snowflake 可用 COMMENT |
| `src/shared/sql-format.ts:18` | `language === 'mysql' ? mysql : plsql` 二元映射 | 新方言全部落到 plsql |
| `src/client/editor.tsx:25` | 方言映射字面量 | 新方言无法高亮 |
| `src/shared/connection-rules.mjs:10` | 认证名单硬编码 `['mysql','oracle','oceanbase-oracle']` | SQLite 已靠旁路绕开，新源会漏校验 |
| `src/host/ai-tools.ts:255/262/427` | 方言枚举字面量 | 新源无法被 AI 导入/提示 |
| `src/host/sql-catalog-operation.ts:7` | 方言 → 目录语句映射表 | 与 provider 的 `catalog.statement` 重复，且新增即漏 |
| `src/host/sql-template-normalizer.ts:11/112` | `DialectKind` 联合 + `mysql/sqlite` 特判 | 新方言无法进入知识分析 |
| `scripts/runtime-output-map.mjs:62` | 驱动泄漏正则仅列 `redis/mysql2/oracledb/kafkajs` | 新驱动可能被误打进 Host 主包 |
| `src/client/workspace/connection/connection-groups.ts:11` | 非 sql/redis 一律归“中间件” | MongoDB / HBase 会出现在错误分组 |
| `src/shared/workbench.ts:521` | `selectTable()` 用 `connection.database` 作 owner | PostgreSQL 应使用 schema |
| `src/shared/sql-lex.ts` | 未建模 PostgreSQL dollar-quote；`[]` 引号未在真实方言上验证 | 函数体里的 `--`/`;` 会被误切分 |

---

## 三、数据库特性与接入方式调研

### 3.1 连接方式矩阵

| 数据源 | 协议 / 端口 | Node 驱动（纯 JS） | 认证 | 加密 | 关键约束 |
|---|---|---|---|---|---|
| PostgreSQL | PG wire / 5432 | `pg@8.x`（MIT，纯 JS） | md5 / SCRAM-SHA-256；无 GSSAPI（纯 JS 限制） | sslmode + CA | database 固定、schema 多级；标识符折叠小写；`$n` 绑定；`LIMIT/OFFSET`；取消需第二连接 `pg_cancel_backend` |
| SQL Server | TDS / 1433（命名实例 1434/UDP） | `mssql@12` + `tedious@20`（MIT，纯 JS） | SQL 认证、NTLM（需 domain）；Windows 集成认证仅 `msnodesqlv8`（原生）→ 不支持 | 默认加密 + `trustServerCertificate` | `[]` 引号；`OFFSET/FETCH` 依赖 ORDER BY；`SHOWPLAN_XML` 必须单独批次；`GO` 是客户端分隔符；注释存扩展属性 |
| MariaDB | MySQL wire / 3306 | 复用 `mysql2@3` | mysql_native_password；`ed25519` 需实测插件支持 | TLS + CA | `JSON` 是 LONGTEXT 别名；`INSERT ... RETURNING`；sequence；格式化用 `mariadb` |
| OceanBase MySQL | MySQL wire / 2881 直连、2883 OBProxy | 复用 `mysql2@3` | 账号 `user@tenant` 或 `user@tenant#cluster` | TLS + CA | sys 租户；`oceanbase.*` 视图；部分 MySQL DDL 受限 → 结构维护先关 |
| Snowflake | HTTPS / 443（SQL REST v2） | 自写 `fetch` 薄客户端（无新依赖） | 密码换 token；key-pair JWT 后置 | TLS（平台默认） | account 端点；warehouse/role/database/schema 上下文；标识符折叠大写；无索引；DDL 自动提交；默认单语句 |
| MongoDB | MongoDB wire / 27017、SRV | `mongodb@6`（Apache-2.0，纯 JS） | SCRAM-SHA-256 / X.509 / LDAP（服务端） | TLS + CA | 无 SQL；库→集合→文档；读偏好；`mongodb+srv` 需 DNS |
| HBase | REST（Stargate）/ 8080、60080 | 自写 `fetch` 薄客户端 | Basic（Knox）；Kerberos SPNEGO 纯 JS 不可行 | HTTPS + CA | 表→行键→列族/限定符/版本；扫描器有状态；无 SQL（除非 Phoenix） |

> 事实来源：Navicat 官方支持清单与 Feature Matrix；npm registry（`pg@8.23.1`、`mssql@12.8.4`、`tedious@20.4.4`、`snowflake-sdk@3.5.0`、`hbase@0.6.1`、`mongodb@6.x`）；Snowflake 官方 2026 Node 驱动发布说明（v4 改为 Rust 原生 addon）；OceanBase 官方连接文档（2881/2883、tenant/cluster）；`hbase.js.org`（REST 客户端现状）；tedious 认证类型文档。

### 3.2 方言差异矩阵

| 维度 | PostgreSQL | SQL Server | MariaDB | OceanBase MySQL | Snowflake |
|---|---|---|---|---|---|
| namespace | database 固定，schema 为 namespace | database 固定，schema 为 namespace | database 为 namespace | database 为 namespace | database 固定，schema 为 namespace |
| 标识符折叠 | `lower` | `preserve`（默认排序规则不区分大小写） | `preserve` | `preserve` | `upper` |
| 引号 | `"` | `[]` | 反引号 | 反引号 | `"` |
| 绑定占位 | `$1…$n` | `@p1…@pn` | `?` | `?` | REST `bindings`（`?` 语义） |
| 分页 | `LIMIT n OFFSET m` | `OFFSET m ROWS FETCH NEXT n ROWS ONLY`（需 ORDER BY） | `LIMIT n OFFSET m` | `LIMIT n OFFSET m` | `LIMIT n OFFSET m` |
| 执行计划 | `EXPLAIN`（文本） | `SET SHOWPLAN_XML ON` 独立批次 | `EXPLAIN` | `EXPLAIN` | `EXPLAIN` |
| 改列 | `ALTER COLUMN ... TYPE` | `ALTER COLUMN ...` | `MODIFY` | `MODIFY` | `ALTER COLUMN ... SET DATA TYPE` |
| 列注释 | `COMMENT ON COLUMN` | 扩展属性 `sp_addextendedproperty` | 内联 `COMMENT` | 内联 `COMMENT` | `COMMENT ON COLUMN` |
| 索引 | 有 | 有 | 有 | 有 | **无** |
| 事务 | 完整 | 完整 | 完整 | 完整 | DML 可事务，DDL 自动提交 |
| 多语句 | 支持 `;`（函数体需 dollar-quote） | `GO` 分批 | 支持 | 支持 | 默认单条，需显式开启多语句 |
| 目录来源 | `information_schema` + `pg_catalog` | `sys.*` | `information_schema` | `information_schema` + `oceanbase.*` | `INFORMATION_SCHEMA` / `SHOW` |
| 主要类型风险 | `bytea`、`json/jsonb`、数组、`timestamptz`、`numeric` 字符串化 | `uniqueidentifier`、`datetimeoffset`、`money`、`varbinary`、`bit` | `JSON` 实为 LONGTEXT、`uuid`、sequence | MySQL 类型 + OB 扩展 | `VARIANT`、`ARRAY`、`NUMBER(38,x)`、`TIMESTAMP_NTZ/LTZ` |

### 3.3 Navicat 全面设计评估

Navicat 18 的能力清单（官方 Feature Matrix / 产品页）：Connections & Security、Object Designer、Data Editor、Query Editing、Code Insight & Refactoring、AI Assistant、Model（ER）、BI、Data Masking、Data Transfer、Data Dictionary、Data Synchronization、Data Generation、Structure Synchronization、Backup & Restore、Import & Export、Automation、Navicat Collaboration、NoSQL Support。

| Navicat 能力 | 本插件现状 | 决策 | 理由 |
|---|---|---|---|
| 多库统一连接、连接测试 | 已有（`ConnectionForm` + Worker 探针） | 保持 | 已对齐 |
| URI / DSN 粘贴解析 | 已有 MySQL/Oracle/OB 命令解析（`src/shared/connection-text.ts`） | **每波随源扩展** | 成本低、收益直接 |
| SSL/TLS + CA | 已有（密码/CA 保护流程） | 保持并扩展 | PG/MSSQL/Mongo/Snowflake 都需要 |
| SSH / HTTP 隧道 | 无 | **暂缓** | 需要 worker 侧隧道与凭据边界，独立立项 |
| 企业认证（PAM/LDAP/Kerberos/MFA/SSO） | 无 | **不纳入本批** | 纯 JS 无法覆盖 Kerberos；NTLM/SCRAM/X.509 随驱动支持 |
| 连接配置档案 / 颜色标签 / 批量管理 | 有文件夹分组，无配置档案 | 暂缓 | 非数据源接入阻塞项 |
| 对象树（库/schema → 表/视图/函数/查询） | 已有 schema → 表/视图 + 查询/历史/经验 | 保持；新源补分类 | Mongo/HBase 用新树 |
| 表设计器 / 结构维护 | 已有 DDL 计划、预览、确认 | 保持；按方言实现钩子 | 见 Wave 0 |
| 数据网格编辑 | 已有（主键定位、冲突回滚） | 保持；Snowflake 首期关 | 约束不强制，风险高 |
| 查询编辑器 / 补全 / 格式化 / 执行计划 | 已有 | 保持，补方言 | 见 Wave 0 |
| 可视化查询构建器 | 无 | **不采纳** | 与 AI-first 交互冲突，维护成本高 |
| AI 助手（NL2SQL / 调试 / 审查） | 已有（共编、经验库、风险说明） | 保持 | 已是差异化能力 |
| ER 模型 / BI / 数据字典 | 已有只读 ER、图表与离线报告 | 保持 | 不做完整建模器 |
| 数据传输 / 结构同步 / 备份恢复 / 数据生成 / 自动化 / 协作 | 无 | **不纳入** | 超出插件边界，且需要服务端工具链 |
| 数据脱敏 | 已有 AI 结果脱敏规则 | 保持 | 视图级脱敏后续再议 |
| MongoDB 结构分析 / 聚合管道 | 无 | 结构采样**首期采纳**；聚合管道后置 | 只读边界内可控 |
| Redis Pub/Sub | 无 | 不纳入 | 与本次 7 个目标无关 |

**逐库连接对话框的 Navicat 参考与我们的取舍**

- MySQL / MariaDB：General（主机、端口、用户名、密码、保存密码）+ Advanced + SSL + SSH。我们：沿用 `host/port/user/password` 卡片，MariaDB 独立类型，不复制 SSH。
- PostgreSQL：General（主机、端口、初始数据库、用户、密码）+ SSL + SSH；对象树按 database → schema。我们：database 固定为连接字段，schema 进树；SSL 采用 `sslmode` + CA。
- SQL Server：General（主机、端口/实例、数据库、认证方式 SQL Server/Windows）+ 加密选项。我们：SQL 认证 + NTLM（domain），明确“不支持 Windows 集成认证”；实例名后置。
- OceanBase：Navicat 分“MySQL 模式 / Oracle 模式”两个连接类型，支持 IP 直连与 OBProxy。我们：保持 `oceanbase-mysql` / `oceanbase-oracle` 两个 id；MySQL 模式补 tenant/cluster 字段与 2881/2883 提示。
- Snowflake：General（Account URL、Warehouse、Role、Database、Schema、认证方式）。我们：account/warehouse/role/database/schema 全量进表单；认证首期密码，key-pair 后置。
- MongoDB：连接串（`mongodb://` / `mongodb+srv://`）、认证、副本集。我们：URI 粘贴解析成字段后**不持久化原始 URI**（避免把密码写进 settings），落盘只存 host/port/user + 加密密码 + 选项。
- HBase：Navicat 不支持，无参考。我们按 REST 语义自建：REST 端点、命名空间/表、起始行/结束行/前缀、列族、版本。

### 3.4 关键结论（影响架构的 5 条）

1. **Snowflake 不能走官方 SDK**：v3 依赖面过大，v4 原生 addon 破坏 Electron 可移植性；REST v2 是唯一符合“纯 JS + 可控依赖”的路径。
2. **HBase 没有成熟 Node 驱动**：只能自写 REST 薄客户端；Kerberos 环境下必须有 Knox/Basic 网关，否则停止接入。
3. **PostgreSQL 的真正难点不是驱动而是语义**：两级命名空间、小写折叠、dollar-quote、`SELECT *` 重名列、numeric 字符串化、无查询级取消 API。
4. **SQL Server 的隐藏成本在“批次”**：`GO`、`SHOWPLAN_XML`、`OFFSET/FETCH` 的 ORDER BY、`[]` 引号、扩展属性注释，都会碰到公共层。
5. **MariaDB / OceanBase MySQL 是“派生方言”而不是“兼容提示”**：独立 id 才能承载租户字段、格式化语言与能力差异，且复用 MySQL 的 driver/catalog/policy，成本可控。

---

## 四、目标架构与公共契约（Wave 0）

> Wave 0 是全部波次的前置，必须先合入并通过回归；它只改公共层，不新增数据源。

### W0-1 类型与注册面扩宽
- `src/shared/data-sources/types.ts`
  - `SqlDataSourceId` 增加 `'postgresql' | 'sqlserver' | 'mariadb' | 'oceanbase-mysql' | 'snowflake'`。
  - `DataSourceId` 增加 `'mongodb' | 'hbase'`。
  - `identifierQuote` 扩为 `` '`' | '"' | '[]' ``。
  - `formatterLanguage` 扩为 `'mysql' | 'plsql' | 'postgresql' | 'transactsql' | 'mariadb' | 'snowflake'`。
  - 新增可选能力：`supportsDollarQuote?: boolean`（PG）、`pageClauseNeedsOrder?: boolean`（SQL Server）。
  - 新增只读描述类型：`MongoClientDescriptor`（db/collection/document 能力，`showsSchemaTree: false`）、`HBaseClientDescriptor`（namespace/table/scan 能力，`showsSchemaTree: false`），并加入 `clientWorkspaceDescriptor()` 的联合返回类型。
- `src/shared/workbench.ts` 的 `SourceConnectionSettings` / `ConnectionInput` 增加可选字段：`sslmode?`、`instanceName?`、`replicaSet?`、`authSource?`、`account?`、`warehouse?`、`role?`、`endpointUrl?`；key-pair 的 `privateKeyPem` 仅在 4b 阶段加入，并走受保护字段。
- `src/host/data-sources/module-types.ts`：`family` 增加 `'mongodb' | 'hbase'`。
- `src/client/data-sources/types.ts`：`descriptor` 联合加入新描述类型；`ClientSourceModule` 仍只保留 `workspace.mode: 'standard'`。

### W0-2 引号、词法与字面量
- `src/shared/workbench.ts` 的 `quoteIdentifier`：支持 `[]`，内部 `]` 转义为 `]]`。
- `src/shared/sql-lex.ts` 的 `skipRegion`：
  - `identifierQuote === '[]'` 时按 `[`…`]` 扫描，支持 `]]` 转义。
  - `supportsDollarQuote` 为真时识别 `$$...$$` 与 `$tag$...$tag$`，未闭合按区域到底处理。
- `src/host/query-policy.mjs` 的 `quoteIdentifier` 继续委托 `getSqlRules().quote`，不新增分支。
- `src/client/grid-copy/format.ts`：新增 PostgreSQL（标准 `'...'`，必要时 `E'...'`）、SQL Server（`N'...'`）、Snowflake（标准 `'...'`）字面量；MariaDB/OceanBase MySQL 复用 MySQL。

### W0-3 格式化与高亮
- `src/shared/sql-format.ts`：
  - 从 `sql-formatter` 引入 `postgresql`、`transactsql`、`mariadb`、`snowflake`。
  - 用 `FORMATTERS: Record<FormatterLanguage, DialectOptions>` 取代三元映射；`reservedWords()` 改走该映射。
- `src/client/editor.tsx` 的 `dialectSupport`：
  - `postgresql → PostgreSQL`、`sqlserver → MSSQL`、`mariadb/oceanbase-mysql → MySQL`、`snowflake → StandardSQL`、`oceanbase-oracle → PLSQL`、`sqlite → SQLite`。
  - 用 `satisfies Record<SqlDialect, …>` 保证新增方言编译期必须补映射。

### W0-4 DDL 语句骨架方言化
- `src/host/data-sources/provider-registry.mjs`：`SQL_STRUCTURE_HOOKS` 增加
  - `alterColumn(target, columnDefinition): string`
  - `commentColumn(target, columnIdentifier, literal): string`
- `src/host/ddl-plan.mjs`：
  - `modifyColumn` 改为 `sqlDialect.alterColumn(target, definition(operation.column))`。
  - `columnComment` 改为 `sqlDialect.commentColumn(target, identifier(operation.name), literal(operation.comment))`，删除“MySQL 字段注释…”文案。
- 四个已有 provider 补齐：
  - MySQL / OceanBase Oracle：`alterColumn` 输出 `ALTER TABLE … MODIFY …`；`commentColumn` 抛“请通过修改字段保存完整定义”（保持现有行为）。
  - Oracle：`alterColumn` 输出 `ALTER TABLE … MODIFY …`；`commentColumn` 输出 `COMMENT ON COLUMN …`。
  - SQLite：结构维护关闭，不要求实现。
- 回归：`test/sql-provider-contract.test.mjs`、`test/data-source-registry.test.mjs`、DDL/维护相关测试全绿；新增负向用例“删 `alterColumn` 必须注册即抛”。

### W0-5 分页 ORDER BY 兜底
- `src/shared/workbench.ts` 的 `composeTableSelect` / `draftSelects` / `selectTable`：当 descriptor `pageClauseNeedsOrder === true` 且没有显式 `ORDER BY` 时，在分页子句前补 `ORDER BY (SELECT NULL)`。
- `src/shared/data-sources/sqlserver.ts` 设置 `pageClauseNeedsOrder: true`，`pageClause` 输出 `OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`。
- 同时修正 `selectTable()` 的 owner：SQL 方言按 `schema || connection.database` 取 owner（PG/Snowflake/SQL Server 用 schema），MySQL/MariaDB/OB 保持 database。

### W0-6 认证规则去硬编码
- `src/shared/connection-rules.mjs` 的 `authenticationRequired`：改为读取 `clientWorkspaceDescriptor(dialect).connection.requiresUsername/requiresPassword`；Kafka 保持显式分支（由 SASL 机制决定）。
- `src/shared/connection-input.ts` 的错误文案改为“请选择已支持的数据源。”。

### W0-7 驱动边界与打包
- `scripts/runtime-output-map.mjs` 的 `verifyHostBoundary` 驱动泄漏正则扩展为
  `^(?:redis|mysql2|oracledb|kafkajs|pg|mssql|tedious|mongodb|snowflake-sdk)(?:\/|$)`。
- `scripts/package-closure.mjs` 的必需文件清单在对应波次加入 `lib/mongo-worker.mjs`、`lib/hbase-worker.mjs`。
- `package.json` `files` 同步加入新 worker；`dependencies` 精确锁版本（实施时先 `npm view <pkg> version` + `npm pack --dry-run` 验证真实存在与传递依赖）。
- 不引入 `snowflake-sdk`、`hbase`、`msnodesqlv8`。

### W0-8 目录、模板与 AI 注册收敛
- `src/host/sql-catalog-operation.ts`：删除方言 → 语句映射表，改为 `getSqlDataSource(dialect).catalog.statement(input)`；保留输入校验与错误文案。
- `src/host/sql-template-normalizer.ts`：`DialectKind` 扩为全部 SQL id；解析器选择表：
  - `mariadb / oceanbase-mysql / postgresql / sqlserver / snowflake → parseMysql`（通用 SELECT/JOIN/WHERE 特征）。
  - `oceanbase-oracle → collectOracleTemplateAst`。
  - 无法解析时保持 `parseOk: false`，知识分析显示“未分析”，不伪造相似度。
- `src/host/ai-tools.ts`：方言枚举由 `supportedAllDataSources` 派生；导入工具只接受声明了 `connection.importText` 的源（`kafka`/`redis` 保持现有语义）。
- `src/host/ai-tool-guides.ts`：补新方言的一句话说明（纯文案）。
- `src/host/knowledge-policy-registry.ts`：非 SQL 新源（mongodb/hbase）不注册经验策略，保持只读浏览；若注册表强制覆盖全部 ID，则新增“无分析策略”实现而不是伪造分析。

### W0-9 连接分组与表单骨架
- `src/client/workspace/connection/connection-groups.ts`：新增分组 `nosql`（标题“非关系型”，提示“文档 / 宽表”）；`mongodb`、`hbase` 归入；`redis` 保持 `unstructured`。
- `connection-form.tsx` 不改结构；每个新源提供 `connection-form-<id>.tsx`，复用现有卡片布局（基本信息 / 认证 / 环境与权限 / 敏感列 / 数据锁 / 表释义）。
- `src/client/data-sources/sql-history.tsx` 的 id 联合改为 `SqlDataSourceId`，避免每加一个源改一次。
- `src/client/data-sources/history-registry.ts` 同步加入新 SQL 源。

### Wave 0 验收
- `npm run typecheck`
- `npm run docs:check`（能力矩阵尚未变，应保持通过）
- `node --test test/sql-provider-contract.test.mjs test/data-source-registry.test.mjs test/dialect-registry.test.mjs test/connection-worker-contract.test.mjs`
- `npm run build`
- 负向：删 `alterColumn` / 改 `sql.id` / 在 `ddl-plan` 新增方言分支（评审禁止项）必须分别触发失败或评审拦截。

---

## 五、分波实施

> 每波独立可合并：完成实现 + 测试 + 验收证据后再进入下一波。复杂度 S/M/L 只表示触点面，不代表工期。

### Wave 1 · PostgreSQL（复杂度 M）

**目标**：首个新 SQL 方言，打通“两级命名空间 + 小写折叠 + dollar-quote + 第二连接取消”的完整链路。

**新增文件**
- `src/shared/data-sources/postgresql.ts`
- `src/host/data-sources/postgresql/`
  - `connection.mjs`：`validateTarget` 要求 database 非空；`sslmode` 枚举校验。
  - `driver.mjs`：`pg.Client`；`openCatalog/openQuery/openMaintenance`；`probe`（version/current_database/current_schema/search_path）；`runSelect` 用 `rowMode: 'array'`；`prepareReadonly`（`SET default_transaction_read_only = on`）；`executeExplain`；`cancel`（第二连接 `SELECT pg_cancel_backend($1)`，失败则丢弃会话）；`destroy`。
  - `catalog.mjs`：schemas / tables / columns / indexes / constraints / stats + 表详情（注释走 `obj_description`/`col_description`）。
  - `catalog-statement.mjs`：供 AI 目录读取展示的 SQL 文本。
  - `policy.mjs`：`splitStatements` 支持 dollar-quote；授权读取/写入/EXPLAIN；拒绝 `COPY`、`LISTEN`、`SET ROLE`、`DISCARD`。
  - `maintenance.mjs`：inspect/privileges/verifyIdentity/open/close/prepareDml/executeDml/commit/rollback/dependencies/sqlMode/prepareDdl/readDdl/executeDdl/peekDdl/isUncertainDdlError。
  - `sql-shared.mjs`：`pgQuote`（双引号，`"` 加倍）。
  - `runtime.mjs`：id `postgresql`、`workerEntry: 'connection-worker.mjs'`、`requiresPassword: true`、`usesCustomCa: true`、`documentKind: 'sql'`。
  - `index.mjs`：capabilities `{ showIndex: true, showStatement: true, columnComment: true, dataMaintenance: true, structureMaintenance: true }`；recovery（`57P01`、`ECONNRESET` 等致命判定）。
  - `module.ts`：`HostSourceModule`，`execution: createSqlTextExecution('postgresql')`。
- `src/client/data-sources/postgresql.tsx` + logo
- `src/client/workspace/connection/connection-form-postgresql.tsx`：host/port/database/user/password + `sslmode` 下拉 + 已有 CA 流程。
- `scripts/postgres-acceptance.mjs` + `test/postgres-*.test.mjs`

**修改文件（注册点）**
`shared/data-sources/registry.ts`、`client/data-sources/registry.ts`、`client/data-sources/history-registry.ts`、`client/editor.tsx`、`client/grid-copy/format.ts`、`host/data-sources/modules.ts`、`host/data-sources/sql-registry.mjs`、`host/data-sources/sql-rules.mjs`、`host/data-sources/ai-modules.ts`、`host/sql-catalog-operation.ts`、`host/sql-template-normalizer.ts`、`host/ai-tools.ts`、`package.json`（`pg` + `test:postgres`）、`scripts/gen-capability-matrix.mjs`、`docs/能力矩阵.md`。

**关键实现点**
- 命名空间：`namespaceLabel: 'Schema'`；`ownsSchema` 对当前 database 内所有 schema 返回 true；`pickDefaultSchema`：保存值 → `public` → 首个非 `pg_catalog/information_schema`。
- 标识符：`identifierCase: 'lower'`；引号 `"`；`bindPlaceholder(n) => '$' + n`；`limitClause` `LIMIT n OFFSET m`。
- 类型策略：`bytea` 只读；`json/jsonb` 可写但只接受字符串；数组类型按文本写入需显式 cast，首期标记为不可编辑。
- 结构维护：`identityClause = ' GENERATED BY DEFAULT AS IDENTITY'`；`createTableSuffix = ''`；`analyzeTable = 'ANALYZE …'`；索引 `CREATE INDEX`；约束 `ALTER TABLE … ADD CONSTRAINT`；`dropConstraint` 输出 `DROP CONSTRAINT`。
- 取消：会话记录 `pg_backend_pid()`；`cancel()` 用独立连接执行 `pg_cancel_backend`，超时或权限不足则 `discardOnCancel`。
- 探针：`SELECT version(), current_database(), current_schema()`；版本号进连接卡片。

**测试与验收**
- 单测：策略切分（dollar-quote/注释/字符串）、目录 SQL 形状、DDL 钩子、注册契约。
- 实连：`DSH_TEST_POSTGRES_HOST/PORT/USER/PASSWORD/DATABASE`，创建独立 schema + 唯一表名，覆盖查询/分页/网格改数/DDL/取消/断线，结束清理。
- 命令：`node --test test/postgres-*.test.mjs`、`npm run test:postgres`（无实例则 `NOT_RUN` 且退出非 0）、`npm run check`。

**风险与停止条件**
- `pg` 无法查询级取消：若第二连接取消在目标版本不可用，降级为“取消即丢弃会话”，并在验收记录中标注。
- 重名列：必须使用数组行模式，否则结果列被覆盖；实现前先用 fixture 验证 `rowMode: 'array'`。
- 两级命名空间：若 UI 出现“database 与 schema 双下拉”需求，停止并回到本计划改模型，不得临时在页面加分支。

---

### Wave 2 · SQL Server（复杂度 L）

**目标**：TDS + `[]` 引号 + 批次/执行计划差异的完整方言。

**新增文件**
- `src/shared/data-sources/sqlserver.ts`
- `src/host/data-sources/sqlserver/{connection,driver,catalog,catalog-statement,policy,maintenance,sql-shared,runtime,index,module}.{mjs,ts}`
- `src/client/data-sources/sqlserver.tsx`
- `src/client/workspace/connection/connection-form-sqlserver.tsx`：host/port/database/user/password + 认证方式（SQL 认证 / NTLM domain）+ `encrypt` / `trustServerCertificate`。
- `scripts/sqlserver-acceptance.mjs` + 单测

**关键实现点**
- 驱动：`mssql` 连接配置 `{ server, port, database, user, password, options: { encrypt, trustServerCertificate }, authentication: { type, options: { domain } } }`；`request.arrayRowMode = true` 保留重名列。
- 方言：`identifierQuote: '[]'`、`identifierCase: 'preserve'`、`bindPlaceholder(n) => '@p' + n`、`pageClauseNeedsOrder: true`。
- 词法：`GO` 行作为批分隔符，不进入语句；`--`、`/* */`、`N'...'`；拒绝 `USE`、`EXEC xp_cmdshell`、`OPENROWSET`、`BULK INSERT`、临时表（`#`）。
- 查询维护识别：`src/host/maintenance-capability.mjs:82` 的 `ident` 正则目前只认双引号/反引号/裸标识符，需补 `[A-Za-z_$#][\w$#]*|\[(?:[^\]]|\]\])*\]`，否则 `SELECT [name] FROM [dbo].[t]` 会被判为不可维护。
- 执行计划：`executeExplain` 依次执行 `SET SHOWPLAN_XML ON` → 查询 → `SET SHOWPLAN_XML OFF`（三个独立 request，必须 `finally` 关闭）。
- 目录：`sys.schemas/tables/columns/types/indexes/index_columns/foreign_keys/check_constraints/default_constraints/extended_properties`；注释取 `MS_Description`。
- 维护：`renameTable` 用 `EXEC sp_rename`；`commentTable/commentColumn` 用 `sp_addextendedproperty`（不存在则 `sp_add`，存在则 `sp_update`）；`analyzeTable` 用 `UPDATE STATISTICS`；`dropIndex` 用 `DROP INDEX … ON …`。
- 认证边界：表单明确“不支持 Windows 集成认证（需原生 msnodesqlv8）”；NTLM 必须提供 domain/user/password。
- 实例名：首期只支持 host/port；`instanceName` 字段保留但不启用（UDP 1434 发现后置）。

**测试与验收**：策略/DDL/目录/注册单测；`npm run test:sqlserver` 实连（独立测试库 + 唯一表）；`npm run check`。

**风险与停止条件**：`tedious@20` 传递依赖含 `@azure/identity`；实施时先 `npm view tedious@20 dependencies` 与 `npm pack --dry-run` 核对，若体积/漏洞面不可接受，回退到 `tedious@19` 并记录差异。`SHOWPLAN_XML` 若不能在连接池中稳定切换，改为“仅支持 EXPLAIN 查询文本”的降级方案并标注。

---

### Wave 3 · MariaDB + OceanBase MySQL（复杂度 S，两个派生方言）

**目标**：用 MySQL 的 driver/catalog/policy 派生两个独立 id，分别承载格式化语言与租户字段。

**MariaDB**
- 新增 `src/shared/data-sources/mariadb.ts`（从 `mysqlSource` 派生：`displayName`、`badge`、`formatterLanguage: 'mariadb'`、端口 3306、其余保持）。
- 新增 `src/host/data-sources/mariadb/{index,runtime,driver,module}.mjs/ts`：`driver` 复用 MySQL 方言，覆盖 `sql.id = 'mariadb'`；`catalog/policy/maintenance` 直接复用 MySQL。
- 新增 `src/client/data-sources/mariadb.tsx` + `connection-form-mariadb.tsx`（复用 MySQL 表单，补一句兼容说明）。
- 验证点：`information_schema` 差异、`JSON` 实为 LONGTEXT、`INSERT ... RETURNING` 不影响逐项回执、`ed25519` 认证实测。

**OceanBase MySQL**
- 新增 `src/shared/data-sources/oceanbase-mysql.ts`（端口 2881，`namespaceLabel: '数据库'`，`formatterLanguage: 'mysql'`）。
- 新增 `src/host/data-sources/oceanbase-mysql/`：驱动复用 MySQL；`probe` 返回 OB 版本 + 租户；连接账号在 `connection.mjs` 组合 `user@tenant[#cluster]`；`supportsStructureMaintenance: false`（首期）。
- 表单：host/port/user/password + tenant + cluster；提示 2881 直连 / 2883 OBProxy。
- 目录：MySQL 目录 + 可选 `oceanbase.DBA_OB_TENANTS` 概览（仅展示，不参与权限）。
- 验收：`npm run test:ob-live` 模式复用现有环境变量约定，新增 `test:ob-mysql`。

**测试与验收**：两个源共用 `test/mariadb-*.test.mjs` 与 `test/oceanbase-mysql-*.test.mjs`；实连脚本无实例则 `NOT_RUN`；`npm run check`。

**风险**：`mysql2` 对 MariaDB `ed25519` 支持需实测；OceanBase 的 `sys` 租户与系统库可能污染对象树，`ownsSchema` 需显式过滤 `oceanbase/mysql/information_schema/performance_schema/sys`。

---

### Wave 4 · Snowflake（复杂度 L，强门禁）

**目标**：在零新依赖前提下，用 SQL REST v2 提供查询、目录与只读浏览。

**新增文件**
- `src/shared/data-sources/snowflake.ts`
- `src/host/data-sources/snowflake/`
  - `rest.mjs`：登录、语句提交、轮询、分区拉取、取消、错误分类（`202` 进行中、`422` 失败、`429` 限流）。
  - `driver.mjs`：`openCatalog/openQuery/openMaintenance` 共用 REST 会话；`probe` 取 `CURRENT_VERSION()` 等；`runSelect` 逐分区读取并按行/字节预算截断；`cancel` 调 cancel 端点；`executeExplain` 用 `EXPLAIN`。
  - `catalog.mjs`：`INFORMATION_SCHEMA.SCHEMATA/TABLES/COLUMNS`；索引 `omitted`；约束只读展示。
  - `catalog-statement.mjs`、`policy.mjs`（标识符大写折叠、`?` 绑定、单语句、拒绝 `UNDROP`/`USE ROLE`）、`maintenance.mjs`（首期只读拒绝）、`sql-shared.mjs`、`runtime.mjs`、`index.mjs`、`module.ts`。
- `src/client/data-sources/snowflake.tsx` + `connection-form-snowflake.tsx`：account、user、password、warehouse、role、database、schema。
- `scripts/snowflake-acceptance.mjs` + `test/snowflake-rest.test.mjs`（本地 mock server）。

**关键实现点**
- 端点：`https://<account>.snowflakecomputing.com/api/v2/...`；account 允许 `org-account` 与 `account.region` 形式；host 字段复用 account，端口固定 443（不进表单）。
- 认证：首期 `POST /api/v2/login-request` 换 token，后续 `Authorization: Snowflake Token="<token>"`；token 过期自动重登。
- 语句：`POST /api/v2/statements` 带 `statement`、`timeout`、`database`、`schema`、`warehouse`、`role`、`bindings`；轮询 `GET /api/v2/statements/{handle}?partition=N`；取消 `POST /api/v2/statements/{handle}/cancel`。
- 首期能力：`dataMaintenance: false`、`structureMaintenance: false`、`showIndex: false`，只读查询 + 目录 + 格式化/补全。
- 标识符：`identifierCase: 'upper'`、引号 `"`、`LIMIT/OFFSET`。
- key-pair 认证（4b，后置）：需要把 `privateKeyPem` 纳入受保护字段与加密存储；未完成前不得在 UI 暴露该选项。

**测试与验收**
- Mock：登录、提交、202→200 轮询、分区拼接、取消、422 错误映射、token 过期重登。
- 实连：`DSH_TEST_SNOWFLAKE_ACCOUNT/USER/PASSWORD/WAREHOUSE/ROLE/DATABASE/SCHEMA`；无账号时 `NOT_RUN` 且不合并 UI 入口（从 registry 暂时不暴露，或 JSON 标记 experimental 在构建期排除——二选一，按实施时 CI 能表达的方式落地）。
- `npm run check`。

**风险与停止条件**：REST 语义（轮询、分区、取消）必须先在真实账号用 curl/脚本验证；若账号不可得，Wave 4 停在 mock 与文档，不得假装已接入。DDL/DML 不在首期，避免 Snowflake 自动提交语义与“失败即回滚”预期冲突。

---

### Wave 5 · MongoDB（复杂度 L，新 family，只读）

**目标**：库/集合树、文档浏览、JSON 过滤查询、索引与字段结构采样；不提供写入。

**新增文件**
- `src/shared/data-sources/mongodb.ts` + `MongoClientDescriptor`
- `src/host/data-sources/mongodb/{module,connection,explorer,policy}.ts`（无 SQL execution；不注册 `sql-registry`）
- `src/host/mongo-worker.mjs`：动作白名单 `probe / listDatabases / listCollections / find / indexes / sampleSchema / close`；驱动只在 worker 内加载。
- `src/client/data-sources/mongodb.tsx`、`src/client/mongodb/{catalog-tree,workspace,document-view,schema-view}.tsx`
- `src/client/workspace/connection/connection-form-mongodb.tsx`
- `scripts/mongodb-acceptance.mjs` + 单测

**关键实现点**
- 连接：UI 支持 URI 粘贴（`mongodb://` / `mongodb+srv://`）解析为 host/port/user/password/options；**原始 URI 不落盘**，密码走既有加密存储；`authSource`、`replicaSet`、`tls` 作为普通设置。
- 只读边界：驱动只执行 `find`、`listCollections`、`listIndexes`、`aggregate` 禁止写阶段（首期不开放 aggregate）；Worker 层拒绝任何 insert/update/delete/drop 动作。
- 查询：JSON 过滤 + 投影 + 排序 + limit/skip；分页用 `_id` 游标优先，`skip` 仅在小页使用；结果以文档卡片/JSON 树渲染，复用 `json-structure.ts`。
- 结构采样：对集合抽样 N 条（有上限与超时），统计字段路径、类型分布、出现频率；不写回数据库。
- 树：数据库 → 集合；连接分组进“非关系型”。
- 结果上限：复用 `RESULT_PREVIEW_*` 与 `QUERY_RESULT_BUDGET_BYTES`，超限截断并标注。

**测试与验收**：单元（URI 解析、过滤校验、只读动作拒绝、结构采样）；实连 `DSH_TEST_MONGO_URI`，无实例 `NOT_RUN`；`npm run check`；`npm run test:mongodb`。

**风险**：`mongodb+srv` 需要 DNS SRV，内网可能被禁；Kerberos 需可选原生 peer，明确不支持；文档结果体积大，必须分页与限流。

---

### Wave 6 · HBase（复杂度 M，条件门，只读）

**目标**：通过 HBase REST（Stargate）做命名空间/表浏览、单行 Get、范围 Scan 与列族元数据；不支持 SQL、不写入。

**新增文件**
- `src/shared/data-sources/hbase.ts` + `HBaseClientDescriptor`
- `src/host/data-sources/hbase/{module,connection,explorer}.ts`
- `src/host/hbase-worker.mjs`：`/version`、`/namespaces`、`/tables`、`/{table}/schema`、`/{table}/{rowkey}`、`/{table}/scanner`、`DELETE /{table}/scanner/{id}`。
- `src/client/data-sources/hbase.tsx`、`src/client/hbase/{catalog-tree,workspace,row-view}.tsx`
- `src/client/workspace/connection/connection-form-hbase.tsx`：REST 端点、可选 Basic 用户/密码、TLS/CA。
- `scripts/hbase-acceptance.mjs` + 单测

**关键实现点**
- 连接：只认 REST 端点（http/https），不接受 ZooKeeper/Thrift；Basic 认证走 Knox 网关；Kerberos SPNEGO 明确不支持。
- 浏览：表列表按 `namespace:table` 展示；元数据取 schema 的列族、版本数、TTL、压缩。
- 扫描：起始行、结束行、前缀、limit、列族/限定符过滤；扫描器分批拉取并在关闭时删除；结果单元格同时保留 base64 与 UTF-8 两种视图。
- 只读：Worker 动作白名单只含读取；任何 PUT/DELETE 表/行动作拒绝。

**测试与验收**：Mock REST 覆盖扫描器生命周期与错误；实连 `DSH_TEST_HBASE_REST_URL`（可选 Basic 凭据）；无实例 `NOT_RUN`；`npm run check`。

**停止条件**：现场只有 Kerberos 且没有 Knox/SPNEGO 网关时，停止接入并记录为不支持；不得用原生 `krb5` 破坏纯 JS 前提。

---

## 六、测试与验收策略（所有波次共用）

1. **TDD**：先写失败测试（注册契约/策略/目录/DDL/只读拒绝），再实现。
2. **注册契约**：每个新 SQL provider 必须通过 `test/sql-provider-contract.test.mjs`（正/负向）；每个新 family 必须通过注册器与 AI 模块完备性校验。
3. **真实库证据**：每波独立验收脚本，使用 `DSH_TEST_*` 环境变量；只创建本轮唯一命名的对象并清理；无实例必须输出 `status: "NOT_RUN"` 且退出非 0。
4. **负向用例**：未认证 401、只读拒绝、取消、超时、断线、超长标识符、二进制列、分页越界、结果超限。
5. **命令合集**（每波结束）：
   - `npm run typecheck`
   - `npm run docs:check`（改能力后先 `npm run docs:matrix`）
   - `node --test test/*.test.mjs`
   - 专项实连脚本
   - `npm run build`
   - 涉及 UI 时补 `npm run test:style-gate` / `npm run test:ui`
6. **验收记录**：写入 `artifacts/<source>/live-acceptance.json`；报告中 `NOT_RUN` 不得计为通过。

---

## 七、假设与决策

| 编号 | 决策 | 依据 |
|---|---|---|
| D1 | 7 个全部纳入，分 7 波 | 用户确认 |
| D2 | 严格纯 JS + 自写薄客户端 | 用户确认；Snowflake v4 原生、hbase 停更 |
| D3 | MongoDB / HBase 首期只读 | 用户确认 |
| D4 | PostgreSQL/Snowflake/SQL Server 采用 schema 单层 namespace | 与现有模型对齐，避免多级改造 |
| D5 | MariaDB、OceanBase MySQL 独立 id | 格式化语言与租户字段需要；复用 MySQL 实现 |
| D6 | OceanBase MySQL 结构维护先关 | 与 `oceanbase-oracle` 一致，避免未验证 DDL |
| D7 | Snowflake 首期只读 + 密码认证 | DDL 自动提交、PK 不强制；key-pair 需扩展受保护字段 |
| D8 | SQL Server 只支持 SQL 认证与 NTLM | `tedious` 不支持 Windows 集成认证，`msnodesqlv8` 为原生 |
| D9 | 不引入 SSH/HTTP 隧道、可视化查询构建器、传输/同步/备份/自动化 | 超出本次目标与插件边界 |
| D10 | 无真实实例不合并 UI 入口 | 防“已接入”假象；报告缺失即 NOT_RUN |

---

## 八、风险与回退

| 风险 | 影响 | 缓解 | 回退 |
|---|---|---|---|
| Snowflake REST 语义与预期不符 | 查询挂起/结果缺失 | 先写 mock + 真实账号 spike；轮询/分区/取消逐项验证 | 移除该源注册，保留调研文档 |
| SQL Server `tedious` 传递依赖过大 | 包体积、漏洞面 | 实施前核对依赖树；优先 19.x | 暂不合并 Wave 2 |
| PostgreSQL 取消不可用 | 长查询占用会话 | 第二连接 `pg_cancel_backend`；失败即丢弃会话 | 接受“取消=断会话”并记录 |
| MongoDB 文档结果过大 | 内存与 UI 卡顿 | 分页 + 字节预算 + 投影限制 | 只保留结构浏览 |
| HBase 现场仅 Kerberos | 无法连接 | 要求 Knox/Basic 网关 | 标记不支持并停止 |
| 公共层 DDL hook 改造引入回归 | 现有 MySQL/Oracle 维护失败 | Wave 0 先做，全量回归后再加方言 | 回滚 Wave 0 单独提交 |

---

## 九、验证步骤（供实施时逐项勾选）

- [ ] Wave 0：类型/引号/格式化/DDL hook/分页/认证/打包/目录注册全部落地；`npm run check` 通过。
- [ ] Wave 0 负向：删 `alterColumn`、改 `sql.id`、在 `ddl-plan` 加方言分支分别触发失败或评审拦截。
- [ ] Wave 1：PG 单测 + 实连（或 NOT_RUN 报告）+ `npm run check`。
- [ ] Wave 2：SQL Server 单测 + 实连 + `npm run check`。
- [ ] Wave 3：MariaDB / OceanBase MySQL 派生方言单测 + 实连 + `npm run check`。
- [ ] Wave 4：Snowflake mock + 真实账号（门禁）+ `npm run check`。
- [ ] Wave 5：MongoDB 只读单测 + 实连 + `npm run check`。
- [ ] Wave 6：HBase REST mock + 实连（门禁）+ `npm run check`。
- [ ] 每波更新 `docs/能力矩阵.md`、`README.zh.md` 功能概览、`package.json` 验收脚本。
- [ ] 全程不执行 `install:desktop`；安装与真机验收由用户安排。
