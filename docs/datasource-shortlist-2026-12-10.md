# 可接入数据源调研（2026-12-10）

> 性质：只读调研，不含任何代码改动。事实优先级＝当前代码／本次实测 > 历史文档。
> 标注：**实测**＝本轮命令或源码核对；**推断**＝由实测基线与代码结构推算，未跑实连。

## 一、结论

能再加，且**低成本能加 3 个**：

1. **SQLite** —— 零新依赖（Node 内置 `node:sqlite`，已在真实桌面运行时实测可用），离线、可 AI 演示，性价比最高。
2. **PostgreSQL** —— 唯一需新增依赖（`pg`，纯 JS），常用度最高，方言差异中等。
3. **MariaDB** —— 零新依赖，复用 MySQL provider，半天级；但建议先**不立独立类型**，只在 MySQL 表单做兼容提示（见 §6.3）。

第二梯队：**SQL Server**（纯 JS 驱动，但三处方言硬改造）、**openGauss / GaussDB / 人大金仓**（直接复用 PostgreSQL provider 派生，银行内网场景性价比最高）。

暂不建议：**MongoDB、Elasticsearch**（新 family，等于重写一个 Redis 级模块）、**ClickHouse**（OLAP 语义与现有网格编辑／结构维护错配）、**DuckDB**（原生 addon，破坏当前全纯 JS 依赖前提）。

## 二、成本模型（实测基线）

| 样本 | 文件／行数 | 说明 |
|---|---|---|
| `host/data-sources/mysql` | 12 文件 / 1110 行 | 完整方言：driver 301、catalog 290、maintenance 184、policy 83 |
| `host/data-sources/oracle` | 16 文件 / 1255 行 | 完整方言 + thin/thick 双模式 |
| `host/data-sources/oceanbase-oracle` | 12 文件 / 514 行 | **复用已有方言**的样本（≈ Oracle 的 40%） |
| `client/data-sources/mysql.tsx` | 12 行 | SQL 客户端是共享绑定，几乎零成本 |
| `client/sql/*` | 25 文件 / 132 KB | 全方言共用，入口按 descriptor 取值 |
| `host/connection-worker.mjs` | 15 KB，**所有 SQL 方言共用一个 worker** | 按 `input.dialect` 取 provider（`:68`） |

两条可复用的量化结论：

- **复用已有方言**（MariaDB / openGauss 模式）：约 500 行、0.5 人日；注册面 27 个文件（OceanBase-Oracle 实测）。
- **新增独立方言**：约 700–1100 行、3–4 人日（含实连验收），其中 catalog 与 driver 占 60% 以上。

## 三、单方言接入的固定改造点（已核到文件与行）

| # | 位置 | 现状 | 影响 |
|---|---|---|---|
| 1 | `shared/data-sources/types.ts:1` | `SqlDataSourceId` 封闭联合 | 加 ID 一处，`Dialect` 自动跟随（`workbench.ts:19`） |
| 2 | `types.ts:59` + `shared/sql-format.ts:18` | `formatterLanguage: 'mysql' \| 'plsql'`，且用三元 `mysql ? mysql : plsql` | 需改联合 + 换映射表；`sql-formatter` 实测已支持 postgresql / mariadb / sqlite / transactsql / clickhouse，无需换库 |
| 3 | `types.ts:57` | `identifierQuote: '\`' \| '"'` | 仅 SQL Server 需扩 `[]` |
| 4 | `shared/connection-rules.mjs:10` | 硬编码 `['mysql','oracle','oceanbase-oracle']` 需账号口令 | 加 ID；SQLite 必须走 false |
| 5 | `host/maintenance-capability.mjs:98/119/148` | `dialect !== 'mysql'` 当作 Oracle（标识符大写折叠） | **最大隐藏成本**：二元假设错杀 PostgreSQL（折叠为小写），网格编辑会把可维护结果误判为不可维护 |
| 6 | 静态注册 5 处 | `shared/.../registry.ts`、`host/.../modules.ts`、`sql-registry.mjs`、`client/.../registry.ts`、`knowledge-policy-registry.ts` | 每处一行 |
| 7 | 打包／构建 | `runtime-output-map.mjs:19` 递归收集、`:61` 边界校验；`package.json` `files` 已含 `lib/data-sources` | **零改动**（SQL 方言共用 worker，无需新增 worker 文件） |

补全、格式化、分页、标识符引用均已 descriptor 驱动（`paginationKeywords`／`formatterLanguage`／`identifierQuote`），客户端无按方言硬编码；`client/sql/completion/engine.ts` 里的 `'mysql'` 只是缺省参数，不是分支。

## 四、逐个判断

**SQLite（建议 P0）**
零依赖、零服务端、可离线。`node:sqlite` 在真实运行时实测通过（Electron 44.7.0 / Node 24.21.0）。成本主要在连接形态：现有表单是 host/port/user/password，SQLite 需要文件路径字段与新 catalog（`sqlite_master` + `pragma table_info`，比 MySQL 简单）。风险：API 仍标 experimental，需用 30 行薄适配层包住，便于将来换 `better-sqlite3`；单写者锁，并发写要串行。

**PostgreSQL（建议 P0）**
`pg` 纯 JS，保持零原生依赖。真正难点不是驱动而是层级语义：PG 是 database > schema > table，现有模型是单层 namespace（MySQL 用 database、Oracle 用 schema）。再加 §3-5 的大小写折叠假设，必须把"标识符大小写策略"提升为 descriptor 字段。分页 `LIMIT/OFFSET` 与 MySQL 一致，`RETURNING` 不影响逐项回执。

**MariaDB（建议 P0，或降级为提示）**
`mysql2` 直接兼容。catalog 与 SQL 基本可原样复用（参照 OceanBase-Oracle 的 40% 复用率）。但独立类型的收益主要在外观；建议先只在 MySQL 连接表单提示"兼容 MariaDB"，确有 DDL/JSON 差异需求再立 ID。

**SQL Server（P1）**
`mssql/tedious` 纯 JS。需扩 `identifierQuote`、分页改 `OFFSET…FETCH`、catalog 走 `sys.*`，并同样受 §3-5 影响。传统企业与银行存量真实，但不在"简单"区间。

**openGauss / GaussDB / 人大金仓（P1，搭 PG 顺风车）**
走 PostgreSQL 协议，可用同一 provider 派生多个 descriptor（OceanBase-Oracle 模式）。银行内网场景下这是投入产出比最高的一项；未验证点是 openGauss 的 `sha256` 认证是否需改连接参数。

**MongoDB / Elasticsearch（暂不做）**
新 family，需要新编辑器、新结果渲染、新补全与专属 worker。参照 Redis（worker 12.6 KB）与 Kafka（11.3 KB + 137 行客户端模块），实际是 8–12 人日量级，不是"简单接入"。

## 五、分期建议

| 期 | 内容 | 估时 |
|---|---|---|
| P0 | SQLite + PostgreSQL（+ 可选 MariaDB 提示） | 4–6 人日 |
| P1 | openGauss 派生、SQL Server | 4 人日 |
| P2 | ClickHouse（收缩为只读查询 + 目录） | 3–5 人日 |
| 暂不做 | MongoDB、Elasticsearch、DuckDB | — |

每项按 `docs/data-source-onboarding.md` 的 8 步顺序施工，验收口径：`npm run check` → `verify:m*` → 专属实连 → `test:package-closure` → `docs:matrix`。

## 六、开工前需确认的三件事

1. **SQLite 的路径授权边界**：AI 若能连接任意本机路径，等于把插件变成任意文件读取通道。建议目录白名单 + 默认只读。
2. **PostgreSQL 的层级模型**：database 固定、schema 作 namespace（推荐，贴合现有单层模型），还是保留多库切换。
3. **MariaDB 是否值得独立类型**：建议先不做。

## 七、证据与未验证

- 实测：`node -v`（v22.23.2）；Electron run-as-node（24.21.0 / electron 44.7.0，`node:sqlite` 可用）；`sql-formatter@15.8.2` 导出方言清单；各目录文件与行数；`oceanbase-oracle` 注册点 27 文件 44 处。
- 未验证：SQLite / PostgreSQL 真实实例实连（无实例）、桌面端 SQLite worker 全链路、openGauss 认证兼容性。均需在实施阶段显式标 NOT_RUN，不得折算为通过。
