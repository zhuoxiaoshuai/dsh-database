# 运行 SQL 文件、SQL 转储导出与 CSV 导入

本文记录四项导入 / 导出能力中与 SQL 执行、转储和批量写入相关的规则、上限及方言差异；连接导入命令与从其它数据源导入（Navicat / DBeaver）见 [connection-form-spec.md](connection-form-spec.md)。

适用范围：`mysql`、`oceanbase-mysql`、`oracle`、`oceanbase-oracle`、`postgresql`、`sqlserver`、`sqlite`。

## 1. 入口

| # | 位置 | 控件 |
| --- | --- | --- |
| ① | 连接树 SQL 连接行「…」菜单 | `运行 SQL 文件…` |
| ② | SQL 页签工具栏「运行」右侧「更多执行方式」展开菜单 | `运行 SQL 文件…`（同菜单含 `解释 SQL`；支持时含 `运行全部语句`） |
| ③ | 对象页勾选表后的批量栏 | `导出 SQL…`、`导入 CSV…`（导入 CSV 仅单选表可用） |
| ④ | 表详情 / 建表语句面板头部 | `导出 SQL…` |
| ⑤ | 新建 / 编辑连接表单首行 | `导入命令` + `解析填入` |
| ⑥ | 新建连接类型选择器左栏底部 | `从其它数据源导入` |
| ⑦ | 表数据页结果卡头 | `导入 CSV`（7 种 SQL 方言均显示） |

入口按方言能力驱动，Redis / Kafka / Nacos 不出现。

## 2. 运行 SQL 文件

### 2.1 上限与编码

- 单文件最大 **8 MiB**；超过时预检直接返回 413 `SQL 文件超过 8 MiB 上限。`。
- 编码：自动识别先看 BOM（UTF-8 / UTF-16LE / UTF-16BE），否则严格 UTF-8，再回退严格 GB18030；仍失败时以宽松 UTF-8 解码并提示替换字符。手动 `UTF-8 / GB18030 / UTF-16LE / UTF-16BE` 严格解码，失败报 `按 X 无法解码，请换一种编码。`。
- 目标库：SQLite 固定 `main`；只读连接包含写入或 DDL 时在预检阶段阻断（`预检未通过 · 只读连接`）。
- 执行沿用单次 `manual-query` 请求，不在宿主端分批。

### 2.2 预检规则（纯函数，不连库）

`src/host/data-sources/sql-script-plan.mjs` 的 `planSqlScript(dialect, { sql, schema, readOnly })` 输出 `SqlScriptPlan`：

| 方言 | 拆分 / 阻断规则 | 典型 lead |
| --- | --- | --- |
| MySQL | 规范化脚本内 `DELIMITER` 指令后按分隔符拆分；复合语句 / 存储过程可整段交给驱动执行（回退提示） | `预检完成 · N 处 DELIMITER 已规范化`（无 DELIMITER 时为 `N 个执行单元`） |
| OB MySQL | 同 MySQL 规则拆分（规范 DELIMITER、复合语句回退） | `预检完成 · 按 MySQL 规则拆分` |
| Oracle | 识别 PL/SQL 块（`BEGIN`、`DECLARE`、`CREATE PROCEDURE/FUNCTION/TRIGGER/PACKAGE/TYPE` 等）并整块计数；阻断 SQL*Plus 指令（`PROMPT`、`SPOOL`、`@` 文件、`CONNECT`、`SET SERVEROUTPUT` 等）与替换变量 `&var` / `&&var` | 有 PL/SQL 块时 `预检完成 · N 个 PL/SQL 块`，否则 `N 个执行单元` |
| OB Oracle | 同 Oracle 规则拆分与阻断 | `预检完成 · 按 Oracle 规则拆分` |
| PostgreSQL | 阻断行首 `\` 元命令与 `COPY … FROM STDIN` | `预检完成 · N 个执行单元` |
| SQL Server | 按独立 `GO` 行分批（`GO n` 重复批次） | `预检完成 · N 个 GO 批次` |
| SQLite | 按触发器整块（`TRIGGER … END`）与分号拆分 | `预检完成 · 目标 main（固定）` |
| 全部 | 未闭合字符串 / 引号标识符 / 块注释阻断；只读连接含写入或 DDL 时阻断 | `预检未通过 · 第 N 行 X` / `预检未通过 · 只读连接` |

### 2.3 提交方式

- 默认一整份脚本在既有事务语义下执行。
- Oracle / OB Oracle 可在弹窗选择「提交方式」：`每条成功后提交`（`commitEach: true`，`executeManualSql` 在每条成功后立即 commit）或整份提交。失败时不回滚已提交语句，回执逐条展示 `执行 / 结果 / 耗时`（SQL Server 以 `GO n` 标注）。
- 弹窗宽度 460，竖排单列：文件卡 → 目标库 → 编码 → 遇错即停（Oracle 族为提交方式）→ 统计 → 阻断 / 警示 → lead + `取消` / `开始执行`；完成后 `复制回执` + `完成`。

## 3. SQL 转储导出

### 3.1 范围与上限

- 仅导出**表**（不含视图、触发器、存储过程、序列）。
- 单表上限 **50,000 行**；单次导出总量上限 **100 MiB**；触顶时在文件末尾写入 `-- truncated: reached … limit`，界面给出警告，不静默截断。
- 分片拉取：worker 单次响应携带的 SQL 上限 **512 KiB**，按 **500 行 / 页**读取；宿主侧无状态，以 `offset` 翻页。
- 单值超过 **256 KiB**（字符串 UTF-8 字节数或二进制字节数）时，默认跳过**所在行**并累计 `skippedLarge` 警告；取消勾选后照常写成字面量。
- 文件名为 `<schema>-dump-YYYYMMDD-HHmmss.sql`（`sql-dump-runner.ts`），UTF-8 无 BOM、`\n` 换行。

### 3.2 结构（DDL）来源

- 优先取数据库建表原文（catalog `definition` 为 `actual` 时）；不可用或读取失败时按目录列元数据**生成** `CREATE TABLE`，弹窗以 `实际 DDL` / `生成 DDL` 徽标区分。
- PostgreSQL 类型名归一（`PG_TYPE_MAP`）；SQL Server 生成 DDL 按方括号引用。
- 生成 DDL 包含列名、类型、`NOT NULL`、`DEFAULT` 与主键；不生成外键、索引、注释。
- 勾选「DROP TABLE」时在结构前输出：SQL Server 为 `IF OBJECT_ID(N'…', N'U') IS NOT NULL DROP TABLE …;`，其余方言为 `DROP TABLE IF EXISTS …;`。

### 3.3 数据（INSERT）方言差异

| 方言 | 分页语句 | 多行 INSERT |
| --- | --- | --- |
| MySQL / OB MySQL | `LIMIT … OFFSET …` | 默认开启；每条最多 100 行 |
| PostgreSQL | `LIMIT … OFFSET …` | 默认开启；每条最多 100 行 |
| SQLite | `LIMIT … OFFSET …` | 默认开启；每条最多 100 行 |
| SQL Server | `OFFSET … ROWS FETCH NEXT … ROWS ONLY`（无主键时 `ORDER BY (SELECT NULL)`） | SQL Server 弹窗选项决定；每条行数按 `floor(2000 / 列数)` 收缩 |
| Oracle / OB Oracle | `OFFSET … ROWS FETCH NEXT … ROWS ONLY` | **不适用**（弹窗禁用并标注），固定单行 `INSERT` |

- 有主键时按主键排序后分页；无主键不保证稳定顺序（SQL Server 必须带 `ORDER BY`）。
- 字面量按方言转义：字符串单引号双写、二进制 / 日期 / 数值按各自规则输出；序列化规则集中在 `src/host/data-sources/dump-common.mjs`。
- 选项：`导出数据`（开）、`每条 INSERT 多行`（开，Oracle 族禁用）、`DROP TABLE …`（开）、`跳过 > 256 KiB 单值`（开）；结构始终包含。

### 3.4 弹窗与入口

- 弹窗宽 460，竖排单列：搜索 → 表列表（`全选当前`、`实际 DDL` / `生成 DDL` 徽标、行数 · 大小，超 50,000 行高亮）→ 四项纵向复选 → 超限警示 → 汇总（`已选 N 张表 · 预计 X 行 · Y`）→ `取消` + `导出 N 张表`。
- 运行时 `已导出 x / y 张表 · n 行`；完成自动下载并显示 `已生成 <file>，已保存到下载目录。` + `下载` + `完成`；可取消。

## 4. CSV 导入

### 4.1 上限与编码、分隔符

- 文件最大 **5 MiB**、最多 **5,000 行**（`src/shared/csv.ts`）；超限在读取后或解析时报错。
- 编码：`自动`（BOM → UTF-16；否则严格 UTF-8，再回退严格 GB18030；仍失败时宽松 UTF-8 并提示含替换字符）；手动 `UTF-8 / GB18030 / UTF-16LE / UTF-16BE` 严格解码，失败报 `按 X 无法解码，请换一种编码。`。解码文本出现替换符 `U+FFFD` 时给出编码警告（不阻断）。
- 分隔符：自动检测（`,` / `;` / Tab）或手动选择；切换后重新解析并重置列映射。
- 预览：前 **5** 行。

### 4.2 预检（`precheckCsvRows`）

有任一错误时禁用「开始导入」，底部 lead 显示 `修正源文件后重新选择`：

- 结构错误（行号显示 `—`）：无表头、列映射与表头列数不一致、空列名、表头重复、未决映射（表头未自动匹配且未手动选择）、映射重复、字段不存在或不可写、缺必填列、未映射任何字段。
- 行级错误（行号从 2 开始，按 CSV 物理行）：
  - 列数不一致：`有 X 个值，表头是 Y 列`；
  - 必填为空（`空单元格按 NULL` 时）：`必填值为空`；
  - 类型规则由 `csvColumnRule(type)` 从列类型原文推出，只拦明确非法值：
    - 整数族（tinyint/smallint/mediumint/int/integer/bigint/int2/int4/int8/serial…）：`不是有效整数（"…"）`；
    - 数值族（decimal/numeric/number/dec/fixed/float/double/real/money/smallmoney/float4/float8）：`不是有效数值（"…"）`；
    - 日期（`date`）：`不是有效日期（"…"）`；日期时间（datetime/datetime2/smalldatetime/datetimeoffset/timestamp/timestamptz）：`不是有效日期时间（"…"）`；按真实日历校验（如 `2026-02-30` 报错）；
    - 字符长度（char/character/varchar/nvarchar/nchar/varchar2/nvarchar2 括号首数字）：按码点计数，`长度超过 N（"…"）`。
  - 错误列表最多展示前 **100** 条，`totalErrors` 继续累计；值预览超过 16 字符截断加 `…`。
  - 保守原则：自由文本、方言特有写法（如 Oracle 专有日期函数）不报错，交给数据库。

### 4.3 列映射与空值

- `自动映射` 按表头去空白、忽略大小写匹配；存在同名歧义或不可写列时留为未决，必须手动选择或明确选择 `忽略此列`。
- 映射卡显示 `列映射 已映射 / 总列数`，右侧保留 `空单元格按 NULL` 复选（关闭时保留空字符串）。

### 4.4 执行、失败与续导

- 单批最多 **100 行**（`MAINTENANCE_BATCH_ROW_LIMIT`）；宽表按方言绑定参数上限自动缩小批次（`batchSizeFor`，绑定参数上限：MySQL/OB MySQL/Oracle/OB Oracle/PostgreSQL 65535，SQLite 32766，SQL Server 2000）。
- 每批一个独立事务，批间独立提交；运行态显示 `正在导入 · 第 b / N 批（第 x–y 行）` + 已提交行数，底部 lead `每批独立提交`；可点「取消导入」，在当前批次完成后停止（`已停止` 页）。
- 失败态显示 `第 b / N 批`、`已提交 X 批 · Y 行`、数据库错误原文与 `第 b 批已回滚，已提交的 X 批（Y 行）保留。`；重复键类错误给出 `修正第 x–y 行的重复键后可重试本批。`，其余给出 `修正第 x–y 行后可重试本批。`。
- 失败效果 `effect === 'none'` **且**列映射 / 空值选项 / 分隔符 / 编码均未变化时，才提供 `重试本批`（从失败批次继续，不重放已提交批次）；`effect === 'unknown'` 不提供重试并提示刷新核对。
- `另存剩余行（R 行）`：从失败 / 停止批次的首行开始，连同表头按当前编码写成 `<原名>-remaining.csv`。GB18030 使用内置双字节反查表（常用汉字与符号）；遇到无法表示的字符（如 emoji）会提示 `存在 GB18030 无法表示的字符“<字符>”，请改用 UTF-8 另存。`。
- 完成态显示 `✓ 导入完成`、文件名、耗时、`N / N 批已提交 · 共 M 行`（重试过则追加 `第 b 批重试后成功`）、四项统计（已写入行 / 提交批次 / 失败批次 / 每批行数）与 `完成于 HH:mm:ss`。

### 4.5 Oracle 族批量插入

- `sql-capabilities.ts`：`oracle` 与 `oceanbase-oracle` 均开启 `supportsBatchInsert: true`、`batchParameterLimit: 65535`。
- `dml-plan.mjs` 通过方言钩子 `sql.batchInsert(target, keys, rows, quote)` 生成批量 SQL（占位符与值转换沿用各方言 `bindPlaceholder` / `bindValue`，例如 Oracle `NUMBER` 列写成 `TO_NUMBER(:1)`）：
  - Oracle：
    ```sql
    INSERT ALL
      INTO "S"."T" ("ID", "NAME") VALUES (TO_NUMBER(:1), :2)
      INTO "S"."T" ("ID", "NAME") VALUES (TO_NUMBER(:3), :4)
    SELECT 1 FROM DUAL
    ```
  - OceanBase Oracle：同形 `INSERT ALL`，占位符为 `?`。
- OceanBase Oracle `sql.batchInsertFallback: true`：`dml-plan` 额外返回 `batchFallback { singleRowSql, rowWidth }`；`oceanbase-oracle/maintenance.mjs` 的 `executeDml` 在 `INSERT ALL` 失败后，于**同一事务**内按宽度切片逐行执行单行 `INSERT` 并累计 `rowsAffected`；任一行失败则由上层维护流程统一回滚本批并给出错误。Oracle 不走回退。
- 已知边界：OceanBase Oracle 的 `INSERT ALL` 与回退路径需真实租户验证（本机未实连）。

## 5. 从其它数据源导入（摘要）

- 入口「从其它数据源导入」先选来源（Navicat / DBeaver / 配置文件），再进明细；明细可返回来源选择，本次会话已扫描结果保留。
- 配置文件来源见 [connection-form-spec.md](connection-form-spec.md)：本地文件 / Nacos 配置两页签，识别结果预览后批量离线登记（不带密码）；批量导入环境默认未设置，单次 ≤50 条。
- Navicat 只读扫描 Windows 注册表中的连接配置（不读密码、不碰加密格式、不复制 Navicat 资产）；按 `groupPath` 分组展示连接与 SQL 查询，支持搜索、状态筛选（全部 / 可导入 / 冲突 / 未变化 / 有问题）、展开只读 SQL 预览。
- DBeaver 只读扫描 Windows `%APPDATA%\DBeaverData\workspace6` 下各项目的 `.dbeaver/data-sources.json`（不读凭据文件、不导入查询）；暂不支持 Oracle / SQLite 等类型与无效条目汇总为「已跳过 n 项连接：名称（原因）」。
- 弹窗宽 680（`DialogFrame size="form"`）：底部「新连接环境」可选 `SIT / UAT / PVT`（默认 `SIT`）；`应用所选（n）` 后进入结局页，显示 `✓ 已应用 n 项`、环境、新建 / 更新连接数、导入 / 更新查询数、逐项结果与 `完成于 HH:mm:ss`。
- Navicat 不在扫描范围的对象（PostgreSQL / SQLite / SQL Server / MongoDB / Redis 等）以一行跳过说明展示并附数量。

## 6. 验证边界

- 已通过：类型检查、样式构建、单元 / 契约 / 守卫测试（见 `docs/test-coverage-map.md` 与各测试文件）。
- 未在本机执行：`better-sqlite3` 未安装，SQLite 真实转储回放与 CSV 落库 / 回滚未跑（`NOT_RUN`）；MySQL / PostgreSQL / SQL Server / Oracle / OceanBase 实连的转储回放、`INSERT ALL` 与 SQL 文件执行均为 `NOT_RUN`；浏览器 UI 验收未跑。