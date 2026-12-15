# 数据源接入前期工作完成记录（2026-12-11）

> 对应 spec：`.trae/specs/prepare-datasource-onboarding/`
> 范围：SQL 方言扩展点声明化 + 基线 + 依赖核验。未新增任何数据源 id、Provider、worker 或 UI 入口。
> 环境：Windows / Node v24.20.0 / npm 11.19.0。

## 一、完成项

| 项 | 改动位置 | 说明 |
| --- | --- | --- |
| 引号能力扩为三分支 | `src/shared/data-sources/types.ts`、`src/shared/workbench.ts` | `identifierQuote` 增加 `'[]'`；抽出纯函数 `quoteWith`，`[]` 只把 `]` 加倍，其余引号成对加倍 |
| 格式化语言扩为六档 | `src/shared/data-sources/types.ts`、`src/shared/sql-format.ts` | `FORMATTERS` 映射取代 `mysql ? mysql : plsql`；未登记语言直接抛错 |
| 分页排序约束 | `src/shared/workbench.ts` | 新增 `pageClauseNeedsOrder`；`pageOrderTail` 在无 `ORDER BY` 时补 `ORDER BY (SELECT NULL)` |
| owner 归属 | `src/shared/workbench.ts` | 新增 `ownerFromSchema`；`selectOwner` 决定 owner，`selectTable` 增加可选 `schema` 参数 |
| DDL 语句骨架 | `provider-registry.mjs`、`ddl-plan.mjs`、`mysql/driver.mjs`、`oracle/driver.mjs` | 新增并强制 `alterColumn` / `commentColumn`；`MODIFY` 与 `COMMENT ON COLUMN` 从公共文件移入 provider |
| 方括号标识符 | `src/shared/sql-lex.ts` | `scanRegion` 在 `identifierQuote === '[]'` 时识别 `[…]`，支持 `]]` 转义与未闭合 |
| dollar-quote | `src/shared/sql-lex.ts`、`types.ts` | 新增 `supportsDollarQuote`；`$$…$$` / `$tag$…$tag$` 视为字符串区域，`$1` 绑定不受影响 |
| 查询维护标识符 | `src/host/maintenance-capability.mjs` | `ident` 正则补方括号形式，`[dbo].[t]` 不再被判为不可维护 |
| 认证规则去硬编码 | `src/shared/connection-rules.mjs` | 改为读 descriptor 的 `requiresUsername/requiresPassword`；Kafka 保留 SASL 分支 |
| AI 导入名单派生 | `src/host/ai-tools.ts` | 方言枚举、提示串与工具描述由 `supportedAllDataSources` 派生 |
| 目录语句覆盖 | `src/host/sql-catalog-operation.ts` | 导出 `catalogStatementFor`；新增“每个已注册 provider 必须登记”的覆盖测试 |
| 词法可测性 | `src/shared/sql-lex.ts` | 抽出 `LexProfile` / `lexProfileOf` / `scanRegion`，`skipRegion` 签名不变 |
| 驱动边界 | `scripts/runtime-output-map.mjs` | 泄漏正则加入 `pg|mssql|tedious|mongodb` |
| 能力矩阵生成 | `scripts/gen-capability-matrix.mjs` | 标识符标签补 `[] → 方括号` |

新增测试：

- `test/sql-provider-contract.test.mjs`：`alterColumn` / `commentColumn` 必填、缺项负向用例、目录语句覆盖。
- `test/ddl-plan.test.mjs`：改列与列注释语句的逐字符快照（MySQL / Oracle）。
- `test/sql-statement-split.test.mjs`：`[]` 转义与未闭合、dollar-quote 与 `$1` 区分、现有方言行为不变。
- `test/workbench.test.mjs`：`quoteWith`、`pageOrderTail`、`selectOwner`。
- `test/connection-rules.test.mjs`：SQLite 免凭据、未知方言不强制凭据、源码中不得出现硬编码方言名单。

## 二、验证结果（2026-12-11 10:20–10:31）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | PASS |
| `node --test` 五个改动相关测试文件 | PASS（36/36） |
| `node --test test/sql-provider-contract …`（注册契约子集） | PASS（27/27，改造前基线同为 27/27） |
| `npm test`（全量） | **2431 tests / pass 2429 / fail 2**，失败全部来自外部改动，见 §四 |
| `node --experimental-strip-types scripts/gen-capability-matrix.mjs --check` | PASS |
| `npm run style:build:check` | PASS |
| `npm run build` | PASS |

日志：`artifacts/baseline-test-2026-12-11.log`（改造前）、`artifacts/after-prep-test-2026-12-11.log`（改造后）。

## 三、变异验证（四组，均已还原）

| 变异 | 期望 | 实测 |
| --- | --- | --- |
| M1 删除 MySQL `alterColumn` | 注册即抛 | `Error: SQL 驱动能力不完整：mysql（alterColumn）`，测试文件整体判红 |
| M2 把 MySQL `alterColumn` 改成 `ALTER COLUMN` | DDL 快照失败 | `column alteration statements come from dialect hooks…` 判红，diff 显示 `ALTER TABLE … ALTER COLUMN COLUMN …` 与期望不符 |
| M3 `pageOrderTail` 恒返回空串 | 分页用例失败 | `page order tail is only added for dialects that need ORDER BY` 判红 |
| M4 `authenticationRequired` 改回硬编码名单 | 结构断言失败 | `credential rules carry no hardcoded dialect list` 判红 |

还原后同批测试 36/36 复绿。

## 四、外部失败（不属于本轮改动）

`test/maintenance-ui.test.mjs` 有 2 个用例判红，根因是**并行会话**在同一工作区把对象页的删除按钮改成了 `ResultRowDeleteButton`：

- `maintenance action buttons share the compact button class`：期望源码里仍有 `className="db-maintenance-small" title={capability?.deleteReason} …>删除</button>`，实际已改为 `<ResultRowDeleteButton variant="text" … />`。
- `query result and object page rebind maintenance lazily before writing`：期望“三个写入口”都传结果快照，重构后为 2 处。

证据：

- `git diff src/client/object-workspace.tsx` 显示该改动为并行会话所为，本轮未触碰此文件。
- 该文件最后写入时间 `2026-12-11 10:19:58`，早于本轮结束（10:31）但晚于改造前基线（10:0x 全绿）。
- 本轮改动文件清单不含 `object-workspace.tsx`、`maintenance-ui.test.mjs`。

处置：按“不得回滚与本阶段无关的既有改动”的约束，本轮**不修改**该测试与组件，交由负责删除按钮重构的会话收口。

## 五、偏差

- **D1 目录语句未改为 provider 调用**：`sql-registry.mjs → provider → driver.mjs` 是静态导入链，进入 Host 主包会被 `verifyHostBoundary` 判为 `Native execution assembly leaked into Host`。改为“保留映射表 + 导出 `catalogStatementFor` + 覆盖测试”，用测试期失败替代运行期漏登记。
- **D2 editor.tsx 未改动**：现有映射已是 `satisfies Record<SqlDialect, typeof MySQL>` 的记录字面量，已满足“新增 id 编译期报错”。
- **D3 新能力用纯函数验证**：`pageClauseNeedsOrder`、`ownerFromSchema`、`[]`、dollar-quote 暂无真实方言声明，无法端到端验证；抽出纯函数并用合成能力对象覆盖，同时对“现有方言行为不变”单独断言。
- **D4 基线文档失败未修**：`docs:check` 的 README 版本号落后于 `package.json`，属另一会话发版收尾；本轮期间该版本又被并行会话从 1.0.2 提到 1.0.3，README 仍写 1.0.1。

## 六、每波开工条件

1. 工作区无并行会话正在编辑同一批文件；开工前重跑 `npm test` 确认基线为绿（当前有 2 个外部红项）。
2. 依赖核验报告存在且目标包已核验（`2026-12-11-datasource-onboarding-prep-deps.md`）。
3. 该波的真实实例环境变量已确认可提供，否则验收记 `NOT_RUN` 且不合并 UI 入口。
4. 新增 provider 必须一次补齐：`sql-registry`、`sql-rules`、`modules.ts`、`provider-registry` 的 hook、`sql-catalog-operation` 的目录语句、客户端 descriptor 与连接表单。
5. 每波结束运行 `npm run typecheck`、`npm test`、`npm run build`、`gen-capability-matrix --check`，并把结果写回 `docs/verification-matrix.md`。

## 七、未做

- Wave 1–6（PostgreSQL / SQL Server / MariaDB / OceanBase MySQL / Snowflake / MongoDB / HBase）尚未开工。
- 未安装任何新驱动，`package.json` 依赖未变。
- 未执行 `npm run install:desktop`、`verify:install`。
