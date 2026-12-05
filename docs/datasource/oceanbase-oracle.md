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
- NUMBER 使用十进制字符串传输，时间保留精度及偏移，RAW 使用二进制显示；RAW 文本写回、LOB 编辑、PL/存储过程及结构变更暂不开放。LOB/复杂结果明确提示不支持，应选择普通字段。
- 查询取消先取消 Statement，再关闭对应会话。桥接失去响应时可能关闭该 OB 连接的全部 JDBC 会话。已派发写入缺少可靠回执时为 unknown；请核验数据库，不直接重试。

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
