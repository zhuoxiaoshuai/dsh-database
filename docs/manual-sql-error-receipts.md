# 人工 SQL 多语句报错回执与原文展示

2026-12-21。适用于 SQL 工作台人工执行的 `manual-query` 链路；历史决策见 `docs/manual-sql-2026-11-27.md`，本文不重写该决策。

## 背景

多 SQL 中某条语句被数据库拒绝时，回执曾显示固定警告「数据库效果未知，请到原目标核验；不要重复提交。」，真实数据库报错被降级成旁边的小字。根因不在界面本身，而是链路中有三处把「数据库明确拒绝」改写成了「结果未知」：

1. MySQL 原生多语句通过 `multipleStatements` 整段下发，`ER_*` 拒绝被人工升级为 `effect: 'unknown'`；分号检测还会把字符串/注释里的分号当成多语句。
2. PostgreSQL 的错误分类只认 MySQL `ER_*` 和 Oracle `errorNum`，PG 的 SQLSTATE（如 `42P01`）被判为未知；OceanBase Oracle 漏认部分 `vendorCode`。
3. `SqlReceipts` 对 `unknown` 只渲染固定警告，数据库原始 message 没有成为主要展示内容。

## 展示口径

- **数据库明确拒绝**：标为失败（`failed`），直接显示数据库/驱动返回的原始错误文本，`databaseCode` 保留 SQLSTATE / `ER_*` / Oracle 错误码 / `vendorCode`；不再追加「结果未知 / 请核验 / 不要重复提交 / 不能重试」等推断性文案。
- **拆分执行**：普通多 SQL 逐条执行，每步标记 `scope: 'statement'`。前面成功的步骤保留成功，失败步骤显示原始报错，后续步骤为 `not-run`（界面显示「未执行」）；单条失败的「仅重试此条 / 从此条继续」保留。
- **复杂脚本整段回退**：无法安全拆分的脚本仍原样交给驱动原生批处理，步骤标记 `scope: 'script'`；报错同样只显示数据库原始错误，但失败后不显示「仅重试此条 / 从此条继续」，避免整段重放。
- **完全没拿到数据库响应**：连接中断、超时、取消等继续使用现有 `effect` / `phase` / `cancelled` 状态保护，但界面只展示驱动或请求返回的真实错误文本；没有文本时只用事实性兜底「未收到该步骤的执行结果。」
- **本地校验与安全策略不变**：空 SQL、请求体大小、只读锁、环境/方言策略、结果上限、取消提示、重放闸门保持原样。

## 错误分类规则

| 方言 | 数据库明确拒绝（`failed` / `effect: none`） | 仍按异常/未知保护 |
| --- | --- | --- |
| MySQL / OceanBase MySQL | 非 `fatal` 的 `ER_*`；`databaseCode` 为驱动错误码 | 连接断开、超时、取消等无服务端拒绝码的错误 |
| PostgreSQL | SQLSTATE 前缀 `22/23/42/0A/21/26/28/2B/2F/3D/3F` | `08` 连接、`53` 资源、`57` 取消/干预、`58` 系统、`XX` 内部、`40` 事务回滚等 |
| Oracle | `errorNum > 0`，排除 `1013/3113/3114/3135` | 取消、断连、无错误码的传输异常 |
| OceanBase Oracle | `OB_JDBC` 且 SQLState `22/23/42`，或 `vendorCode > 0`（排除 `1013/3113/3114/3135`） | 连接/SQLState `08`、取消、超时等 |
| SQL Server | 驱动返回的正数错误码（沿用既有判定） | 连接中断、超时、取消 |
| SQLite | 驱动错误沿用既有 `none` 判定 | 取消、中断 |

## 脚本拆分与回退边界

新增 `src/host/data-sources/manual-script.mjs`，统一由方言 `splitManualScript` 声明能力；返回 `{ statements, fallback }`。

| 方言 | 拆句 | 整段回退条件 |
| --- | --- | --- |
| MySQL | `sql-lex` MySQL 词法按分号拆，跳过字符串、反引号、`-- `、`#`、块注释与反斜杠转义中的分号 | `DELIMITER`、版本注释 `/*!...*/` / `/*M!...*/`、`DO`、复合 `BEGIN ... END`、`CREATE PROCEDURE/FUNCTION/TRIGGER/EVENT`、未闭合词法区域 |
| OceanBase MySQL | 与 MySQL 同一拆句规则，`lexProfileOf` 开启反斜杠转义；不再走 Oracle 拆句器 | 同上 |
| PostgreSQL | PG 词法按分号拆，支持 `$$` / `$tag$` dollar-quote 函数体、双引号、注释 | `BEGIN ATOMIC`、`COPY ... FROM STDIN`、未闭合 dollar-quote/字符串 |
| Oracle / OceanBase Oracle | 继续使用既有 `oracleManualStatements` | 沿用既有 PL/SQL 块规则 |
| SQLite | 包装既有 `splitSqliteScript`，触发器脚本保持整条 | 不新增回退 |
| SQL Server | 检测 `GO` 批次或多条未拆分语句 | 多语句/`GO` 批处理整段回退并标记 `scope: 'script'` |

所有方言始终在同一连接上顺序执行，不改变事务/自动提交、只读锁、结果预算和 `multipleStatements` 回退能力。多条普通语句由一次网络请求变为按条请求；单条 SQL 行为不变。

## 回执与界面

- `Result['steps']`、`SqlStep` 新增可选 `scope?: 'statement' | 'script'`，`sql-receipts.ts`、`sql-batch.ts`、`shared/execution.ts`、`client/execution-reply.ts`、worker/bridge 透传均保留该字段；旧回执缺失时按普通步骤处理。
- `sql-receipts.tsx` 删除 `UNKNOWN_STEP_NOTE` 与 `.db-sql-step-warnbar`；`failed` / `unknown` 统一以错误条展示真实文本，`skipped` 显示「未执行」。
- `sqlStepCanRetry()` 统一约束失败步骤动作：`scope === 'script'` 不显示「仅重试此条 / 从此条继续」。

## 自定义异常清理

| 位置 | 调整 |
| --- | --- |
| MySQL 驱动 | 1046/1049 不再拼「未选择数据库 / 数据库不存在 + 原始错误：」；`PROTOCOL_SEQUENCE_TIMEOUT` 保留驱动原文和 `code` |
| Oracle / OceanBase Oracle | ORA-01435 等 Schema 切换失败保留数据库原文与错误码；OceanBase Oracle `step()` 不再覆盖 JDBC 原文，只补 `stage` / `operation` |
| `connect-error.mjs` | 不再把 MySQL 超时改写成自定义中文文案，保留原始 message 与驱动字段 |
| `connection-bridge.ts` | 取消、断网、非法 JSON、缺回执、HTTP 错误等只报事实性请求错误；服务端返回的 `error` 原样透传；`effect` / `phase` / `trustedReceipt` / `databaseCode` 不变 |
| `sql-receipts.ts` / `worker-request.ts` | 缺回执/写超时兜底改为事实性文本（「未收到该步骤的执行结果。」「缺少有效执行回执。」「写入超过 N 秒，未收到执行回执。」），内部状态字段不变 |

不在本轮范围：网格写入、AI 执行、Kafka/Redis/Nacos、维护/表结构编辑器的同类文案，以及只读锁/策略拒绝/结果上限等本地提示。

## 测试迁移（old → new）

| 原测试 | 现测试 | 理由 |
| --- | --- | --- |
| `manual-sql-schema.test.mjs`：mysql rejections stay definitive for a single statement and conservative for batches | mysql rejections stay definitive for single statements and multi-query strings | 多语句拒绝不再升级 `unknown`，多语句失败提示由宿主的步骤事实承载 |
| `manual-sql.test.mjs`：manual SQL reaches a native MySQL session without policy, readonly setup or result caps | 同名，fixture 改为逐条接收 SQL 并支持流式 SELECT | 普通多 SQL 现在拆成逐条执行；仍断言无只读设置/结果上限、完整保留脚本原文 |
| `manual-sql.test.mjs`：MySQL native results retain all rows, fields, statements and database errors | 同名，错误断言改为 `none` + 原始 message | 数据库拒绝直接判失败并保留原文 |
| `manual-sql.test.mjs`：native MySQL rejection after an acknowledged prefix cannot prove no write | native MySQL rejection preserves the database error without upgrading to unknown | 驱动层不再因多语句前缀猜测；外层有成功前缀时仍保留 `effect: unknown` 保护 |
| `tidb-transient.test.mjs`：should translate mysql2 statement timeout instead of leaking the driver text | should keep the raw mysql2 statement timeout text and code | 超时不再改写为自定义中文文案，保留驱动原文与 code |
| `sql-document.test.mjs` 新增 bridge 回归 | bridge transport messages stay factual while receipt classification is preserved；trusted database error is surfaced verbatim with its receipt fields unchanged | 说明错误文案与状态字段分离；既有「不能重复提交」重放闸门断言保留 |
| `manual-sql.test.mjs` 新增多语句/回退集成 | MySQL split script stops at the failing statement…；MySQL compound script falls back… | 验证 `succeeded / failed / not-run`、`scope` 和整段回退原文错误 |
| `sql-receipts.test.mjs` 新增 UI 回归 | must show only real error text…；receipt projections preserve scopes | `tsx-harness` 验证真实错误、无固定警告、`scope` 透传与动作约束 |

覆盖台账同步登记在 `docs/test-coverage-map.md`。

## 验证记录（2026-12-21）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck`（host + client） | 通过 |
| `npm run style:build:check` | 通过 |
| `npm run test:fast`（unit + contract + guards） | 1958 项全部通过（0 失败） |
| `npm run test:integration` | 1457 项全部通过（0 失败） |
| `npm run build` | 通过 |
| `npm run docs:check` | 未通过：存量文档版本号与 `package.json` 不一致（`README.md` / `README.zh.md` 的「本次更新」为 1.0.101，`package.json` 为 1.0.102），本轮未改 README |

未执行真实数据库（MySQL/PostgreSQL/Oracle/OceanBase/SQL Server）UI 实库联调；本轮以受控驱动 fixture、桥接集成测试和 `tsx-harness` 渲染测试作为替代证据。桌面端最终效果需按既有流程重装 tgz 后在 SQL 页签验证。