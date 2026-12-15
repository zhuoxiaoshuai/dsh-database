# SQL 执行目标不变量（2026-12-01）

> 目的：把「连接的库标识 ≠ SQL 执行目标」这条规则变成可执行、可复查的约束，
> 让同类缺陷在下一次改动时立刻暴露，而不是等界面报错。
>
> 本文只描述要做什么与如何验证；具体修复动作另行授权。

## 1. 背景

2026-12-01 的故障：Oracle 连接执行任何 SQL 报 `ORA-01435`，MySQL 连接执行任何 SQL 报
`ER_NO_DB_ERROR(1046)`。两者是同一个根因的两个表现——**把连接的 `database` 当成了执行目标**。

- Oracle 的 `database` 是 Service Name（`ORCLPDB1`），不是 Schema；实测
  `ALTER SESSION SET CURRENT_SCHEMA = "orclpdb1"` 必然 `ORA-01435`，会话停在 `SYSTEM`。
- MySQL 的 `database` 可以为空，空库不 `USE` 任何库，未限定对象名的语句必然 1046。

同一个错值有多个出口（见 §4），所以「改一处」永远挡不住；历史两次改动也印证了这一点：

| 时间 | 改动 | 结果 |
| --- | --- | --- |
| 11-26 | 人工 SQL 改为逐字执行，删掉「请选择数据库」拦截面 | 1046 直接透到界面，至今未在 UI 层补回 |
| 11-28 | 评审 B-01：`applyCurrentSchema` 遇 `ORA-01435` 由「静默回退登录 Schema」改为硬失败 | 判断正确，但上游仍会喂服务名，于是从「静默跑错库」变成「100% 报错」 |

两次都属于「只改了一侧」：改了消费者，没验证生产者。

## 2. 目标

同一类错值，在改动当场 10 秒内可见，且不依赖人记得住：

1. 一条可执行规则，能枚举**所有**下发出口，不漏、不误报。
2. 一条口径写死，方言语义不靠注释和记忆。
3. 下游收紧必须配上游断言，避免「改对一处、留错五处」。

## 3. 不变量

以下三条是判定基准，任何违反都按缺陷处理。

**I-1 取值封闭**
执行目标只允许取三种值：
- 当前工作区选中的 Schema；
- `defaultExecutionSchema(connection)` 的返回值；
- 空（表示「未指定」）。

空只能由数据库按自身语义报错，或回落到登录默认 Schema；**不得被任何一层替换成连接的 `database`**。

**I-2 方言语义分离**
`connection.database` 的语义随方言变化，不能通用：

| 方言 | `connection.database` 是什么 | 能否作执行目标 | 目标为空时 |
| --- | --- | --- | --- |
| `oracle` | Service Name / SID | 否 | 回落到登录用户（`settings.username`） |
| `oceanbase-oracle` | 默认 Schema（租户下的 Schema） | 是 | 回落到登录用户 |
| `mysql` | 可空的默认库 | 是（非空时） | 提示「请先选择数据库」，不透传 1046 |
| `redis` | 逻辑库序号 | 不适用（走 `database` 参数，非 schema） | 按 `0` 处理 |
| `kafka` / `nacos` | 无 schema 概念 | 不适用 | 不适用 |

**I-3 生产者与消费者成对**
任何「收紧校验一侧」的改动（例如驱动层从容忍改为硬失败），必须同时给出一条**生产者断言**，
证明所有上游入口都不会再喂非法值。只有消费者测试、没有生产者测试，视为未完成。

**I-4 同一连接上目标同源**
`defaultExecutionSchema`（供 AI / 执行文档 / 执行兜底）与 `pickDefaultSchema`（供工作区选树）
对同一连接必须给出同一个目标（Oracle 未加引号标识符按大写存储，大小写差异不算分叉）。
两者不一致时，人工页与 AI 页会跑在不同 Schema 上——不报错，但结果静默错位。

### 3.1 取值与校验的分工

三层各管一件事，不互相替代：

| 层 | 职责 | 不做 |
| --- | --- | --- |
| 入口（bridge / 执行文档 / 知识库） | 只把「工作区选中的目标」交给解析器；不再读 `connection.database` 当目标 | 不自行拼默认值 |
| 解析器 `executionTargetSchema` | 统一取值来源：显式目标 → 方言默认目标 | **不做值猜测**（某个名字是 Service Name 还是同名 Schema，字面上无法区分，猜错会静默打错库） |
| 驱动 | 目标切换失败时报可操作的错误（说清该改哪个字段） | 不静默回落（B-01 的结论保持） |

错值只能由「上游不产生」来消除，不能靠下游猜回来。

## 4. 下发出口清单（2026-12-01 事故快照）

> 下表是修复前的现场记录。前 5 处与第 6 处现已改为 `executionTargetSchema`（见 §9），
> 审计器（§6）可随时复查是否有人改回旧写法。

`node --experimental-strip-types scripts/audit-execution-target.mjs` 输出：

| 文件:行 | 表达式 | 影响 |
| --- | --- | --- |
| `src/client/connection-bridge.ts:75` | `schema: connection.database`（`execute`） | Oracle→1425、MySQL→1046 |
| `src/client/connection-bridge.ts:77` | `schema: connection.database`（`executeManual`） | 同上 |
| `src/client/knowledge-sql-request.ts:17` | `schema: connection.database`（`sql-knowledge-run`） | 同上 |
| `src/client/knowledge-sql-request.ts:61` | `schema: connection.database`（`execution-get`） | 同上 |
| `src/client/sql-workspace-tab.tsx:381` | `database: target`（UI 目标透传） | 目标为空串时 1046，需前置校验 |
| `src/shared/workbench.ts:547` | `schema: old.schema \|\| database`（旧数据迁移） | 待确认：`database` 是参数，调用方传 `defaultExecutionSchema`；但 `old.schema` 来自旧持久化，可能是历史服务名 |

## 4.1 OceanBase Oracle 为什么是另一类问题

OB 的 `database` 语义与 Oracle 不同：`oceanbase-oracle` 的 `defaultSchema` **就是** `connection.database`
（`src/shared/data-sources/oceanbase-oracle.ts:10-12`），所以前端裸下发 `connection.database` 对 OB 反而是对的。
风险落在更靠前的一层：

| 维度 | Oracle | OceanBase Oracle |
| --- | --- | --- |
| 默认目标来源 | 登录用户 `settings.username` | 连接配置里的「默认 Schema」（`database`） |
| 有没有第二来源兜底 | 有（username） | **没有**，填错就没有回落 |
| 目标为空时 | 落到登录用户 | 落到登录用户（安全） |
| 目标填错时 | 前端裸下发服务名 → 必失败 | 配置值是服务名/租户名 → 必失败 |
| 目标格式校验 | 用户名由登录决定，无需校验 | 只校验长度 ≤128 与控制字符，**不校验是否存在** |
| 报错文案 | 「目标用户不存在」语义正确 | 同样文案，但用户填的是 Schema，文案误导 |

实测（`node --experimental-strip-types scripts/audit-execution-target.mjs` F 节）：
OB 连接把 `database` 填成 `ORCLPDB1`（照抄 Oracle 连接、或误填租户名）时，
`defaultExecutionSchema` 返回 `ORCLPDB1`，`applyCurrentSchema` 两次失败即抛 ORA-01435——
**与 Oracle 现在的现象完全一致，所有 SQL 100% 失败**。

OB 的 schema 列表本身是按 `all_users` 过滤的（`catalog-statement.mjs:5`），
所以从树上选出来的值是可信的；不可信的只有连接配置里那个手填字段。

## 4.2 两条默认口径的分叉（跨方言）

`defaultExecutionSchema` 与 `pickDefaultSchema` 是两套独立实现，同一连接可以得出不同目标。实测：

| 连接 | defaultExecutionSchema | pickDefaultSchema |
| --- | --- | --- |
| oracle + 已保存 AUDSYS | `system` | `AUDSYS` |
| oceanbase-oracle db=APP + 已保存 HR | `APP` | `HR` |
| oceanbase-oracle db="" | 空 | `APP` |
| mysql db="" | 空（→1046） | `app` |

后果不是报错，而是**人工页在 A 库、AI 页在 B 库**，两边结果对不上且无人察觉。
Oracle 与 OB 都有这个分叉，MySQL 只要连接没默认库也一样。

## 5. 改动检查单

改以下任一处时，逐条回答，答案写进当次变更说明：

- [ ] **值从哪来**：这个 schema 的最终来源是 UI 选择、连接配置、还是旧持久化数据？
- [ ] **谁可能喂错**：有没有入口会把 `connection.database`、服务名、空串直接送进来？
- [ ] **收紧后谁红**：改的是消费者时，列出所有生产者入口并逐一验证（对应 I-3）。
- [ ] **口径同源**：这次改动碰到的连接，`defaultExecutionSchema` 与 `pickDefaultSchema` 是否给出同一目标（对应 I-4）。
- [ ] **跑过审计器**：`npm run target:check`，致命项与口径分叉都为 0 才算改完。
- [ ] **反向验证**：把任一处改回旧写法，审计器/测试必须变红；不变红说明验证是假的。

涉及位置：

| 层 | 位置 |
| --- | --- |
| 客户端下发 | `src/client/connection-bridge.ts`、`src/client/knowledge-sql-request.ts`、`src/client/sql-workspace-tab.tsx` |
| 执行入口归一 | `src/host/data-sources/sql-execution.ts`（`normalizeContext` / `authorize`） |
| 驱动层落地 | `src/host/data-sources/oracle/driver.mjs`、`.../oceanbase-oracle/driver.mjs`、`.../mysql/driver.mjs` |
| 默认值来源 | `src/shared/workbench.ts`（`defaultExecutionSchema` / `pickDefaultSchema` / `legacySharedQueryDocument`） |

## 6. 工具与接入

| 工具 | 状态 | 用途 |
| --- | --- | --- |
| `scripts/audit-execution-target.mjs` | 已可用 | 静态枚举下发出口 + 用真实函数算方言矩阵；默认只报告，`--strict` 有致命项时退出码 1 |
| `npm run target:check` | 待加（一行 scripts） | 上面脚本的固定入口，便于口头约定与 CI 引用 |
| `scripts/installed-sql-text.mjs` | 已存在 | 真实链路：装好的插件 + 真实 MySQL，覆盖 `query` / `manual-query` / `source-execute`。建议抽最小子集固化为 `npm run verify:live-sql`（连接→选库→`SELECT 1`），本地与发布前必跑 |

接入顺序：先修到致命 0 → 加 `target:check` → 再把 `--strict` 放进 CI 阻断链。
在致命项未清零前就接入 CI，只会让门禁长期红着被忽略。

## 7. 验收口径

修复完成的判定：

1. `npm run target:check` 致命 0 项、待确认 0 项、口径分叉 0 项。
2. Oracle 真实库：显式 `schema=SYSTEM`、显式 `schema=AUDSYS`、不传 schema 三条路径均返回结果；
   传 `ORCLPDB1` 在**前端就被拒绝**，不再进驱动。
3. MySQL 真实库：空库连接执行时提示「请先选择数据库」；指定 `app` 后 `SELECT count(*)` 正常。
4. OceanBase Oracle：连接配置里填非 Schema 值（如 `ORCLPDB1`）时，**连接表单或首次执行就给出明确拒绝**，
   而不是每条 SQL 都报「目标用户不存在」；配置为空时正常落到登录用户。
5. 同一连接上，人工页（`pickDefaultSchema`）与 AI 页（`defaultExecutionSchema`）的目标一致（I-4）。
6. 反向验证：把任一处改回 `schema: connection.database`，`target:check --strict` 必须变红；
   把 `defaultExecutionSchema` 改回用 `connection.database` 作 Oracle 目标，矩阵必须变红。

## 9. 实施记录（2026-12-01）

### 9.1 改动

| 文件 | 改动 | 目的 |
| --- | --- | --- |
| `src/shared/workbench.ts` | 新增 `executionTargetSchema`；`executeManual` 的 options 增加 `schema` | 目标只从一个入口解析 |
| `src/client/connection-bridge.ts` | `execute` / `executeManual` 改走解析器 | 关掉 2 个错值出口 |
| `src/client/knowledge-sql-request.ts` | 目标只解析一次，下发 / 回执身份 / 恢复读共用同一个值 | 关掉 2 个出口，且避免身份校验自相矛盾 |
| `src/client/sql-workspace-tab.tsx` | 显式把选中目标传给 bridge，不再塞进 `connection.database` | 选中目标不被方言默认值覆盖 |
| `src/host/data-sources/sql-execution.ts` | `authorize` 统一走解析器；`normalizeContext` 保留「显式空值原样」 | 服务端与客户端同一口径 |
| `src/host/data-sources/mysql/driver.mjs` | 1046 / 1049 转成可操作提示 | 从“英文报错”变成“下一步做什么” |
| `src/host/data-sources/oracle/driver.mjs` | 1425 文案补充「不要用 Service Name」 | 排查路径明确 |
| `src/host/data-sources/oceanbase-oracle/driver.mjs` | 1425 文案指向连接设置里的「默认 Schema」 | OB 填错时能自查 |
| `scripts/audit-execution-target.mjs` | 新增审计器（T-1 / T-1b / T-2 / 矩阵 / T-3 / OB 无兜底） | 出口穷举，10 秒可见 |
| `test/execution-target.test.mjs` | 新增 7 条（5 条语义 + 2 条结构断言） | 改坏就红 |
| `package.json` | 新增 `target:check` / `target:check:strict` | 固定入口 |

### 9.2 验证

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 新增测试 | `node --experimental-strip-types --test test/execution-target.test.mjs` | 7 pass / 0 fail |
| 相关回归 | 10 个测试文件（execution-target / default-schema / manual-sql / manual-sql-schema / sql-execution / sql-text-execution / knowledge-sql-transport / transport-boundary-repair / architecture-state-repair / receipt-root-causes） | 98 pass / 0 fail |
| 类型检查 | `tsc -p tsconfig.host.json` + `tsconfig.client.json` | 0 error |
| 审计器 | `npm run target:check` | 致命 0、待确认 0、退出码 0 |
| 反向验证 | 把 `connection-bridge.ts` 改回 `schema: connection.database` | 2 条测试红 + 审计致命 1 + `--strict` 退出 1 |

### 9.3 一个被否掉的方案

最初在解析器里做「名字等于 Service Name 就丢弃」。实测发现：Oracle 连接的 Schema 与服务名同名时
（测试夹具就是 `database: 'APP'`），会被误判并把目标静默换成登录用户——正是要消除的那类静默错位。
因此改为「解析器不猜值」：服务名不进目标由**入口不再读 `connection.database`** 保证，
值错了由驱动给出可操作文案。取舍记录在此，避免以后又有人想“顺手加个纠错”。

## 10. 待决事项

1. 是否把 I-3（生产者/消费者成对）与 I-4（口径同源）写进 `AGENTS.md` 的评审约定，作为硬门禁。
2. `target:check:strict` 何时接入 CI 阻断链（当前致命 0，已具备接入条件）。
3. `legacySharedQueryDocument` 迁移路径是否要加一次「旧 schema 合法性校验」——旧数据里可能存着服务名。
4. OceanBase Oracle 的「默认 Schema」字段是否在连接时做一次存在性校验，把错误提前到连接阶段。
5. 两条默认口径是否收敛为一个函数，还是保留两套但加同源断言。