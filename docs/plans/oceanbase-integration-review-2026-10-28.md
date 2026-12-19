# OceanBase Oracle 集成复核（2026-10-28）

初次核查为只读代码审查。后续按批准方案实施修复；下文问题描述保留为修复前证据，当前交付状态见末尾。保留现有工作树其他改动。

## 结论与核查范围

OceanBase Oracle 已作为独立 Provider 接入公共工作台、ConnectionService、SQL Worker 和 SessionManager；底层使用 Connector/J 2.4.11 与每 Worker 一个 Java 进程。不是修改 Oracle 连接地址，也不是经 MySQL 模式接入。不同保存连接使用独立执行载体，但同一连接内的 JDBC 会话仍共享桥接故障域。

| 链路 | 本轮核查结果 |
| --- | --- |
| 配置、身份与注册 | 租户进入连接指纹；用户名和租户分开校验；客户端不能指定 Java 路径；独立 source ID 贯穿执行、历史和知识库 |
| 初始化与会话 | 普通入口经过公共 SQL Worker；目录、查询、维护会话执行初始化；OB 仍直接依赖 Oracle 会话设置，实库兼容待验证 |
| Java 桥接 | 私有管道传递配置、固定驱动、独立取消线程；有迟到回执处理及 EOF 退出保护；新会话超时、创建失败回滚仍有缺口 |
| 查询与返回值 | 分页、结果限制、NUMBER 字符串、RAW 编码存在；普通文本被日期格式化是已复现缺陷 |
| 维护与审批 | 保留主键、旧值比较、人工审批、提交不确定性处理；生成列后端校验和权限故障传播存在缺口 |
| 元数据与预算 | 已区分字段和其他详情，部分可选字典可 unavailable；共享会话超时参数污染已复现 |
| 恢复与隔离 | 已取消业务自动重放；已建会话可单独取消关闭；新增会话尚不能独立取消，超时扩大到共享桥接 |
| 界面与发布 | 独立 OB 表单、标准 SQL 工作台、结构维护关闭、Java 依赖说明；本轮未重新执行浏览器或安装版验收 |

## 确认的问题

### 1. P1：普通文本被无类型依据地改写

位置：`src/host/data-sources/oceanbase-oracle/driver.mjs:32`；Java `execute` 回执仅提供名称和二进制标志，未提供用于区分日期与文本的类型。

所有非二进制字符串均进入 `normalizeOracleFetchedString`。受控调用真实 JdbcSession 得到：

```text
输入 VARCHAR 文本：" 2026-10-28T12:00:00.1200Z "
输出：            "2026-10-28 12:00:00.12 +00:00"
```

这影响查询显示、复制、导出及旧值比较；文本主键也可能无法原样定位。测试注入只替换桥接回执，未替换转换实现。

建议：Java 返回 JDBC 类型及必要类型名；只对已确认的时间类型作转换，字符列逐字保留。补 VARCHAR/CHAR、时间文本主键、带空格文本和真实时间值回归。

### 2. P1：新建物理会话超时会关闭同连接的全部 JDBC 会话

位置：`src/host/data-sources/oceanbase-oracle/bridge.mjs:86`、`driver.mjs:65`。

`open` 请求尚无 session ID。超时分支对所有缺少 session 的请求直接执行 `#fail`，后者拒绝其他在途请求并杀掉 Java 进程。已有目录及健康查询会话因此同时丢失；正在执行的写入可能进入结果未知。

这是静态确认的错误路径，本轮没有对真实 OB 注入慢握手。不同保存连接的 Java 进程不会因此一起关闭。

建议：为创建中的会话增加创建操作 ID、取消标记及迟到资源回收；在 Java 侧按创建操作结算。只有无法确认清理或桥接确实失控，才扩大关闭范围。

### 3. P2：目录读取把剩余预算留在共享会话，误伤后续维护

位置：`src/host/data-sources/oceanbase-oracle/catalog.mjs:23`、`driver.mjs:19`；维护入口复用目录会话，见 `src/host/connection-worker.mjs:133`。

`read` 改写 `db.callTimeout`，没有恢复。下一次维护的对象确认、权限读取等直接调用 execute，发生在下一次目录 query 重设期限之前。专用维护会话在检查结构后执行 DML/commit，也继承最后一次字典请求的剩余预算。

受控时钟模拟字段读取耗时 9999 ms 后，可选字典留下 `callTimeout=1`：后续 JDBC Statement 期限为 1 秒，桥接期限为 1501 ms。正常维护因此可能被误判超时，触发会话隔离。

建议：将绝对期限作为请求参数传递到 execute/fetch/finish；至少用 finally 恢复原会话参数，避免通过共享可变字段传播上一请求的预算。补慢目录之后的维护与提交回归。

### 4. P2：Java 创建会话不是原子提交，版本读取失败可泄漏会话

位置：`jdbc/src/main/java/local/dsh/ObBridge.java:73-74`。

连接取得后先放入 sessions，再调用 `getMetaData().getDatabaseProductVersion()`。后一步异常时没有关闭或撤销登记；open 错误回执也没有 session ID，Node 无法关闭这个会话。公共池认为创建失败，Java 侧却保留物理连接及名额。

这是静态确认的异常路径，本轮未让真实 Connector/J 在版本读取阶段抛错。重复发生可能达到 Java 的会话限制，直至整个桥接关闭才回收。

建议：完整初始化和版本读取成功后再提交 sessions；任何失败关闭候选连接；关闭失败继续登记为隔离资源并上报，不能悄悄释放统计。增加 Java 故障注入回归。

### 5. P2：生成列的只读规则没有落实到后端计划构造

位置：`src/host/data-sources/oceanbase-oracle/sql.mjs:3`、`src/host/dml-plan.mjs`、`src/host/maintenance.mjs:122`。

OB 的 columnCapabilities 只检查数据类型，忽略 `extra=generated`。真实 createDmlPlan 对生成 NUMBER 列仍生成 `INSERT ... ("V") VALUES (?)`。界面能力检查虽把生成列设为不可编辑，维护预览允许列表却包含全部 sourceColumn，没有过滤 editable；最终构造器不能依赖界面来守住规则。

建议：在 OB 字段策略和公共计划校验中统一拒绝 generated/virtual/unverified 写入；插入与更新分别按能力校验。数据库一般会拒绝生成列赋值，但前端禁止、后端接受的差异仍需修复，不能将数据库报错当成产品校验。

### 6. P2：跨 Schema 权限读取吞掉真实网络故障

位置：`src/host/data-sources/oceanbase-oracle/maintenance.mjs:17`。

catch 不区分原因，统一返回无 INSERT/UPDATE/DELETE 权限。受控注入 `category=network, sqlState=08006` 后得到正常权限结果，全为 false。外层请求不再收到故障，可能缓存错误的能力结果，且失去本次按资源恢复的依据。

建议：只将明确的权限或兼容性问题转换为不可用；网络、认证、关闭和取消必须向上传播。同时修改公共 Maintenance 的权限 catch，避免它将传播的错误再转换成全权限。

## 实库兼容风险与既定限制

以下不是本轮已经复现的 OB 服务端缺陷：

- 目标写为 OB 3.2.3 系列，用户版本简称为 3.2.33，实际 BP/Hotfix 未核验。
- 共用 Oracle 初始化包含合并 NLS 设置、ERROR_ON_OVERLAP_TIME、UTC、AD/FF9/TZR/TZD 格式。需要在目标 OB 补丁验证每条设置及 Connector/J 实际取值，不能用测试驱动接受 SQL 代替验证。
- `SHOW VARIABLES`、Oracle 字典字段、服务端预编译、分页语法、只读事务、跨 Schema、时间与时区均需实库覆盖。
- 仅直连，不支持 OBProxy；LOB/复杂结果、PL/存储过程、结构维护不开放。这些是明确的候选范围，不计作新增缺陷。
- 需要单独验证 socket 中断、锁等待、Statement.cancel/Connection.close 阻塞、提交回执丢失及 Java 退出后的服务端资源释放。

## 验证记录

| 验证 | 状态 | 说明 |
| --- | --- | --- |
| 本轮 OB 专项受控测试 | PASS | `node --experimental-strip-types --test test/oceanbase-bridge.test.mjs test/oceanbase-workflow.test.mjs`，19/19；日志 `artifacts/ob-review-tests.log` |
| 字符串保真诊断 | FAIL | 普通字符串被改写 |
| 生成列后端写入诊断 | FAIL | 生成不可写字段的 INSERT 计划 |
| 目录预算隔离诊断 | FAIL | 共享会话残留 1 ms callTimeout |
| 权限读取故障传播诊断 | FAIL | 网络错误变成普通无权限结果 |
| 新建会话超时隔离、版本读取异常清理 | 静态确认 | 尚缺专用失败注入回归 |
| 全量 check / 打包 / 浏览器 | NOT_RUN | 本轮未改产品代码，仅重跑 OB 专项；不复用上轮结果当作本轮验证 |
| 真实 OB / 断网恢复 / 精确补丁 / 安装版 Desktop | NOT_RUN | 未连接真实 OB |

优先修复顺序：原值保真 → 新建会话隔离与失败清理 → 请求预算隔离 → 生成列与权限故障边界 → 同补丁真实 OB 验收。当前可以作为受控候选继续开发，尚不能标记生产兼容完成。

## 修复交付记录

已修复字符原值保真、目录预算污染、版本读取失败的候选清理、生成列后端赋值校验、权限故障吞没；创建协议升级 v2，新增 openId、确认和取消控制。取消等待 Java 创建结束和候选关闭，超时才升级桥接关闭。OB 池单次创建超时保留占位与健康会话，清理宽限后仍未结算才升级。维护请求通过异步请求上下文取得可信截止时间，插入与更新分别限制字段。

| 本次最终验证 | 状态 | 证据 |
| --- | --- | --- |
| 全量 check | PASS | 1229/1229，类型检查及构建通过；artifacts/ob-repair-check-final.log |
| OB 与维护、DML 专项 | PASS | 53/53；artifacts/ob-repair-regression.log |
| OB 专项入口 | PASS | 初次新增回归后 25/25；后续新增取消回归包含在最终全量检查 |
| 包闭包 | PASS | artifacts/ob-repair-package-final.log |
| OB 浏览器 | PASS | 表单、测试、连接、SQL、三档宽度、无 DDL 控件及无页面异常；artifacts/ob-repair-ui.log |
| 连接隔离与页签结果 | PASS | 连接隔离 11 项；MySQL/Oracle 页签结果与恢复检查；artifacts/ob-repair-isolation.log、artifacts/ob-repair-tabs.log |
| OB 候选安装 | PASS | 普通 npm 与 standalone、Java/驱动加载、缺 Java 不影响服务器；artifacts/ob-repair-candidate-diagnostic.log |
| 真实 OB、断网、准确补丁、安装版 Desktop | NOT_RUN | 无真实实例；受控结果不替代实库兼容验证 |

新增失败回归先确认了四个原始缺陷，再修复至通过。Java 故障注入覆盖慢创建超时、创建中显式取消、连续版本读取失败及健康会话继续查询。更复杂的驱动永久阻塞、取消与确认全部交错排列未逐一进行故障注入，不声称已获得真实故障环境证明。

候选包第一次仓库外启动验证失败；最终构建后重复候选验证通过，保留失败日志，不将其归因为已经证明的产品缺陷或环境问题。当前交付仍为受控验证通过的候选版本。
