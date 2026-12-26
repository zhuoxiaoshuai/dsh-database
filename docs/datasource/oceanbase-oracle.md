# OceanBase Oracle（首版候选）

目标为 OB 3.2.3 系列 Oracle 模式单入口连接（OBServer、已有 OBProxy 或转发入口）。用户提供的版本简称为 `3.2.33`，实际 BP/Hotfix 尚未核验。**当前没有 OB 实例，真实兼容性验收为 NOT_RUN。**

## 安装与连接

安装包包含桥接与固定的 OceanBase Connector/J 2.4.11；Java 不随包分发，运行时不下载依赖，也不需要 Maven。

Java 查找顺序：Host 进程环境中的 `DSH_DATABASE_JAVA`（java.exe 绝对路径）、`JAVA_HOME/bin/java`、PATH。推荐使用已验证的 JDK/JRE 21；桥接字节码目标为 Java 8，其他 Java 版本的实际运行验收为 NOT_RUN。改变配置后重启承载插件的 Host。网页连接信息和 AI 导入不能指定可执行文件。

连接选择 **OceanBase Oracle**，填写地址和实际端口（默认 2881）、租户、用户名及密码。集群名可选，包含冒号后缀时完整保留。用户名不包含 `@tenant#cluster`；不填写 Oracle Service Name/SID。默认 Schema 位于高级设置，可以留空，登录后读取服务端 CURRENT_SCHEMA；显式配置时切换并核验。自动发现的 Schema 不写回保存配置。集群、租户和账号共同参与连接身份。

可粘贴 obclient 命令并点击“解析填入”。支持 -h/-P/-u/-p/-D、对应长参数和引号，以及 -A；命令仅在本地解析，不执行、不发送给 AI、不自动连接。裸 -p 不包含密码，需要手工输入。未知参数、重复参数和多命令被拒绝，防止遗漏连接要求。解析成功清空命令框；密码继续按既有加密保存偏好处理。

测试连接和正式连接均执行必要探测及独立 OB 会话初始化。900 错误现在包含失败阶段、固定操作名、数据库错误码和 SQLState；不泄露驱动原始 SQL/凭据。初始化逐项设置数字、日期、时间戳和时区格式，不复用原生 Oracle 的组合 NLS、NLS_CALENDAR 或 ERROR_ON_OVERLAP_TIME。此基线尚待内网目标补丁验收。

缺少 Java 或桥接启动失败只影响 OB 连接。密码通过私有管道交给 Java，不进入命令行、日志或历史。每个 OB Worker 拥有一个 Java 进程及多个独立 JDBC 会话；连接关闭或 Worker 退出后清理进程。

## 功能范围

- 查询、分页、过滤、只读 EXPLAIN、Schema/表/列/主键/索引、AI 共编、历史与经验库沿用现有工作台。
- 支持普通 INSERT/UPDATE/DELETE 以及维护预览、人工确认、主键和旧值比较的网格编辑。沿用现有环境权限，AI 不替用户审批写入。
- 网格编辑要求主键、索引、约束及生成/隐藏列信息完整可确认；权限或字典不完整时保持只读。跨 Schema 的角色权限推导尚未覆盖，不能证明的权限不开放网格编辑。
- NUMBER 使用十进制字符串传输，时间保留精度及偏移，RAW 使用二进制显示；RAW 文本写回、BLOB/LOB 编辑、PL/存储过程及结构变更暂不开放。CLOB/NCLOB 文本结果按字符串读取（单格上限 1 MiB），BLOB 等复杂结果仍明确提示不支持，应选择普通字段。
- 查询取消先取消 Statement，再关闭对应会话。桥接失去响应时可能关闭该 OB 连接的全部 JDBC 会话。已派发写入缺少可靠回执时为 unknown；请核验数据库，不直接重试。
- 目录与统计：目录读取接入公共元数据预算与可选详情降级；非 `userScope` 的生成列探测按连接/表缓存并在 `refresh` 时失效。表统计未实现（列表内联统计），`TABLE_STATS_DIALECTS` 保持关闭；`storage` / `types` 详情明确返回 `unavailable`；`definition` 通过 `DBMS_METADATA.GET_DDL` 读取（上限 200,000 字符）。
- 表 owner 等于当前会话用户时，列与列注释一次 `user_tab_cols` + `user_col_comments` 查询返回，并直接带出 `virtual_column` / `hidden_column` 计算 `extra`（`generated` 或空），不再二次探测，当前用户表不会残留 `unverified`；索引与约束分别走 `user_*` 视图。跨 Schema 仍走 `all_*`；`user_*` 视图不存在或无权限（ORA-00942 / ORA-00904 / ORA-01031）时自动回退 `all_*`。
- 只读 SQL 支持 OceanBase Oracle 原生 `DESC` / `DESCRIBE [schema.]table`（列信息）与 `SHOW CREATE TABLE [schema.]table`（建表语句）；`DBMS_METADATA.GET_DDL` 以普通 SELECT 形式返回 CLOB 文本。人工 SQL 通道原本就按原文下发，本次补齐的是 query/AI 通道的策略识别、`SHOW` 执行入口以及 CLOB 结果读取。
- 维护语句支持 `ALTER SESSION SET <参数> = <值>`（单赋值）与 `CALL [SYS.]DBMS_STATS.GATHER_TABLE_STATS(...)`，按写入通道执行并返回影响行数 0；其它 `ALTER`、`CALL`、DDL 与 PL 仍拒绝。

## 开发与验证

开发机需要 JDK（含 javac）和 Maven。`npm run build:ob-jdbc` 使用 `jdbc/pom.xml` 的固定依赖构建 Java 8 字节码，缓存位于 `artifacts/maven`。`npm run build` 会复制桥接、可替换的原始驱动 JAR、第三方许可证和对应驱动源码。终端用户只需 Java。

`npm run test:ob` 使用真实 Java 子进程和测试专用 JDBC 实现，覆盖桥接与实际 Host/Worker 链路，**不代表已连接 OceanBase**。`npm run check` 包含类型检查、受控测试和构建；`npm run test:package-closure` 核验包闭包。

实连前先执行 `npm run build`，再提供本次进程环境（`DSH_OB_LIVE=1` 是显式开关，缺了不会尝试连接）：

```powershell
$env:DSH_OB_LIVE = '1'
$env:DSH_OB_HOST = 'test-observer'
$env:DSH_OB_PORT = '2881'
$env:DSH_OB_TENANT = 'testtenant'
$env:DSH_OB_SCHEMA = 'TEST_APP'
$env:DSH_OB_USER = 'test_user'
# DSH_OB_PASSWORD 通过当前进程的安全凭据方式提供，不写入源码、脚本或报告。
npm run test:ob-live
```

没有 `DSH_OB_LIVE=1` 或连接配置不全时，脚本只写 NOT_RUN 报告并以非 0 退出——「未执行」不会被当成通过。允许在明确的非生产测试 Schema 创建/清理本轮随机命名对象时，额外设置 `DSH_OB_TEST_WRITES=1`。脚本不修改其他对象；产品 DDL 入口仍关闭。

报告位于 `artifacts/oceanbase/live-acceptance.json`。脚本覆盖普通查询与可选网格写入；锁等待、真正断网、提交回执丢失和完整版本核验需要独立故障注入验收，未运行项不会变成 PASS。完成这些实连门槛前候选包不得标为已验证生产兼容。

## 候选包与分层验收

`npm run test:ob-ui` 验证实际客户端、HTTP、Host、Worker 与测试 JDBC 链路，并生成 `artifacts/oceanbase/ui/report.json` 和截图。该测试不访问 OceanBase。

`npm run test:ob-package` 生成候选插件 TGZ，在仓库外的中文及空格路径分别验证普通 npm 安装、standalone 依赖闭包、真实驱动加载、服务启动，以及缺 Java 只阻止 OB 连接。普通 npm 安装默认使用 `--prefer-offline`，允许补齐 npm 缓存，不代表全新机器断网安装通过；standalone 测试使用本地 `standalone-modules.tgz`，运行期不下载 Java 或 JDBC 依赖。可设置 `DSH_OB_PACKAGE_OFFLINE=1` 单独检验本机已有缓存的 npm 离线安装。

候选包、独立运行依赖与报告均在 `artifacts/oceanbase`。安装验证使用 Java 21.0.11、Connector/J 2.4.11；不等同于已安装 DSH Desktop 验收，也不等同于 OB 兼容性验收。Windows EXE 安装器、其他 Java 版本、真实 OB 补丁、锁等待和网络故障测试保持 NOT_RUN。

## 2026-10-28 集成修复

字符结果不再按内容猜测日期；JDBC 列信息带类型、精度与小数位。桥接私有协议升级为 v2，Node 与 JAR 必须同时发布。创建中会话带独立操作身份，取消会等待迟到连接关闭；无法清理时终止本连接桥接。目录预算不再修改共享会话默认超时。生成、隐藏及未确认字段禁止后端赋值；权限查询的传输故障直接上报。真实 OB 验收保持 NOT_RUN。

## 2026-12-21 目录超时对齐

目录读取期间临时将 `JdbcSession.callTimeout` 对齐为 `DRIVER_TIMEOUTS.metadata`（15 秒，与 Oracle 目录实现一致），结束后恢复原值，解决此前目录连接沿用建连探测 5 秒、单条字典 SQL 超过 5 秒即报 `JDBC 操作超时` 的问题。可选字典（如 `all_tab_cols`）超时或桥接会话被隔离时按预算耗尽降级为 `unavailable`，不再中断整次表结构读取；会话标记退役后由 `isHealthy` 在下次目录请求前销毁重建。真实 OB 实连验收保持 NOT_RUN。

## 2026-12-21 SQL 支持补齐

- **策略**：`DESC` / `DESCRIBE [schema.]table [column|%|*]` 按只读查询（`select`）放行；`SHOW CREATE TABLE [schema.]table` 按 `show` 放行，并只允许这一种 SHOW 形态。其它 SHOW / DDL / PL 维持拒绝。
- **执行**：OB provider 声明 `showStatement: true` 并实现 `executeShow`；桥接允许 `CLOB` / `NCLOB` 文本结果（每格上限 1 MiB，BLOB/SQLXML/ARRAY/STRUCT 仍拒绝），因此 `SHOW CREATE TABLE` 与 `DBMS_METADATA.GET_DDL` 可直接读取。
- **目录**：`detailScope: 'definition'` 只执行 `SELECT DBMS_METADATA.GET_DDL('TABLE',:1,:2) FROM DUAL`，不再先查列字典；`detailScope: 'full'` 追加 definition；`kind: 'indexes'` 只查索引字典。表 owner 与会话用户一致时，列和列注释改用 `user_tab_columns` / `user_col_comments`，生成列探测改用 `user_tab_cols`；跨 Schema 继续使用 `ALL_*`。以上均为可选降级，字典不可读时返回 `unavailable`。
- **为何首版未做**：首版按“候选范围 + 无真实 OB 实例”收敛，明确排除了 DDL/PL、LOB 编辑与复杂结果（见 2026-10-28 评审）；`SHOW` 当时被限定为 MySQL 能力，且 OB 3.2 部分补丁级不支持 SHOW 走服务端 prepare 协议；`DESC` / `DESCRIBE` 不是 Oracle 语法，会落入 Oracle 解析器的“未确认语句”被拒；`DBMS_METADATA.GET_DDL` 返回 CLOB，被桥接的 LOB 拒收挡住。`USER_*` 视图本身一直是可执行 SELECT，只是目录实现沿用了 Oracle 的 `ALL_*` 语句。

## 2026-12-21 维护语句与剩余 USER_* 补齐

- **策略**：新增 `ALTER SESSION SET <param> = <value>`（仅单赋值）与 `CALL [SYS.]DBMS_STATS.GATHER_TABLE_STATS(...)`（校验括号与单引号平衡、禁止分号及尾随内容），两者按 `write` 放行；其它 `ALTER` / `CALL` 维持拒绝。写入通道对这两类语句没有 `rowsAffected` 时按 0 回执处理。
- **目录**：`userScope` 的索引 / 约束查询改用 `user_indexes` / `user_ind_columns` 与 `user_constraints` / `user_cons_columns`；列、注释、生成列探测、索引、约束各自在 `user_*` 字典缺失（ORA-00942 / ORA-00904 / ORA-01031）时回退到对应的 `all_*` 查询，跨 Schema 不尝试 `user_*`。
- **验证**：`oceanbase-rules.test.mjs`（22 项）覆盖策略、写入回执、`user_indexes` / `user_constraints` 与缺失字典回退；`oceanbase-workflow.test.mjs` 覆盖 query 通道的 `ALTER SESSION` / `CALL` 真实 Host/Worker/Java 链路。

## 2026-12-22 USER_TAB_COLS 单查询快速路径

真实 OB Oracle 3.2.33 实测 `DESC` 约 1 秒、`USER_TAB_COLS` 约 500 毫秒，因此列查询选用 `USER_TAB_COLS` 而不是 `DESC`：当前用户表直接执行 `user_tab_cols c LEFT JOIN user_col_comments m ... WHERE c.table_name=:1 AND c.hidden_column='NO'`，一次返回列、注释、精度和 `virtual_column` / `hidden_column`，由后者直接计算 `extra`（`generated` 或空）。不再追加生成列探测，也不依赖数据库侧统计信息或任何配置修改。`user_tab_cols` 缺失或无权限时回退原有 `all_tab_columns` + 可选 `all_tab_cols` 探测链路（此时仍保留 `unverified` 安全占位）。跨 Schema 维持 `ALL_*` 原路径。

## 2026-12-22 DESC 骨架与异步详情两段式

- **首载两段式**：OB Oracle 连接打开表结构且没有完整缓存时，客户端先发 `detailScope: 'preview'`，宿主执行 `DESC "SCHEMA"."TABLE"`（5 秒截止，独立于字典读取），把 `Field/Type/Null/Key/Default` 映射为字段骨架并立即发布；随后再发一次完整表详情请求，用 `USER_TAB_COLS` + `USER_COL_COMMENTS`（当前用户）或 `ALL_*`（跨 Schema）补全注释、默认值、生成列、索引、约束和主键。
- **降级与编辑安全**：DESC 预览失败、超时或返回空列时静默跳过，继续完整详情；完整详情失败时保留已展示的骨架并显示错误，重试只补详情不重复 DESC；已有完整缓存或显式刷新时不跑预览。预览结果 `detailScope: 'preview'`、`preview: true`、`extra: ''`，不含索引/约束，界面显示“正在补全字段详情…”，只作只读骨架，不作为网格编辑或结构维护依据；`detailScope: 'keys'` 等定向请求不触发预览。
- **缓存与显示**：完整详情返回后覆盖同一 `#details` 缓存项；`columnsSnapshot` 可在详情未完成时回退使用骨架列，供补全/树展开临时复用。`DESC`/`DESCRIBE` 的可见 SQL 与 `detailScope: 'preview'` 共用 `catalog-statement.mjs` 的 `previewStatement`。
- **验证**：`oceanbase-rules.test.mjs`（23 项）覆盖预览映射、SQL 与不产生 `unverified`；`schema-cache.test.mjs` 覆盖骨架先发布、完整详情覆盖、刷新跳过预览、预览失败回退和完整详情失败保留骨架；`oceanbase-workflow.test.mjs` 通过真实 Host/Worker/Java 边界验证 `detailScope: 'preview'`。
