# dsh-database｜从本地文件和 Nacos 配置导入连接

开发交接计划 · 2026-12-22 · 范围为第一至第三阶段 · 待实施

**交付目标**　用户打开「新建连接 → 从配置导入」，选择本地文件或已登录的 Nacos，预览识别结果，勾选后批量登记离线连接。相同配置从两种来源读取，除来源标识外结果应一致。重复导入不新建、不覆盖，不修改原文件和 Nacos 配置。

| 阶段 | 交付内容 | 完成标志 |
| --- | --- | --- |
| 1 | 统一本地文件和 Nacos 入口及解析逻辑 | 同一配置经两条路径得到相同的 MySQL、Oracle 候选 |
| 2 | 识别关系型数据库、Redis、Kafka 和 Nacos | 样例识别 5 条连接，支持的字段完整保留，不确定项明确提示 |
| 3 | 统一预览、去重、批量选择、保存及回执 | 首次新增 5 条，换来源再次导入新增 0 条，重启仍能看到离线连接 |

**接手基线**　按 `cleanup/d0-redundancy` 分支、HEAD `b74c3a1` 及当时未提交工作区静态核对。仅检出该提交可能缺少 `import-source-dialog.tsx` 和 `import-detail.tsx` 等文件。开工先核对实际工作区，保留其他开发者的改动。按仓库 `agents.md`、`docs/connection-form-spec.md`、`docs/testing-strategy.md` 执行，先写行为测试再改业务逻辑。

## 第一阶段　统一本地配置与 Nacos 配置来源

**责任方向**　连接界面、配置读取、解析模块。先复用现有 MySQL / Oracle 识别打通流程。

### 1.1 用户如何操作

将「新建连接」中的「从 Nacos 发现」调整为「从配置导入」，弹窗内提供两个页签。保留原有 Navicat、DBeaver 导入路径和单条预填能力。

| 来源 | 用户选择 | 读取范围 |
| --- | --- | --- |
| 本地配置 | 选择一个或多个 `.yml`、`.yaml`、`.properties`、`.json` 文件 | 仅用户选择的文件。支持 UTF-8 和 BOM，在浏览器侧读取，不依赖宿主机文件路径 |
| Nacos 配置 | 已登录连接 → Namespace → Group → 搜索并勾选 Data ID，或明确选择扫描当前组 | 使用已有会话，按精确 Group 过滤，默认 `DEFAULT_GROUP`。保留 public 空命名空间。未登录显示连接入口 |

从 Nacos 读取配置只访问用户指定的现有连接。若配置正文中还包含新的 Nacos 地址，仅把它列为候选，禁止递归访问。每次扫描独立处理，首版不混合本地文件与远端文档的变量，不模拟完整 Spring 启动过程。

### 1.2 代码接入点与任务

| 仓库相对路径 | 现状与改动 |
| --- | --- |
| `src/client/workspace/connection/connection-form.tsx`、同目录 `connection-form-nacos-discovery.tsx` | 现有弹窗点一行预填，可带密码。复用选择器、加载状态和取消机制，增加本地来源。预览、预填和批量登记分开处理 |
| `src/host/nacos-worker.mjs`、`src/host/nacos-service.ts` | 复用 `nacos-datasource-discovery` 现有会话、分页与读取能力。补选定 Data ID 和脱敏批量预览，不另建登录会话 |
| `src/host/data-sources/nacos/datasource-discovery.mjs` | 把 YAML、Properties、变量解析、JDBC 识别抽成可在本地和 Worker 复用的纯函数。保留原单条预填协议，补 JSON 输入 |
| `src/shared/connection-text.ts`、`src/shared/data-sources/` | 复用已有格式与字段校验。共享模块不得加载 Node 文件系统、`node:crypto` 或浏览器专属对象 |

- [ ] 两种读取器输出文档标识、来源、作用域、格式和正文。正文只在读取侧短期使用。解析结果返回候选、来源位置、跳过原因、扫描数、是否截断。
- [ ] 按文档独立解析，保留数组和 YAML 多文档序号，支持 Properties 续行。重复键和语法错误标明文件或 Data ID、行列及原因，其他合法文档继续处理。
- [ ] 保留 `${key}`、`${key:default}` 及 5 层解析限制。优先读当前文档，允许用户显式指定同一环境的共享文件或共享 Data ID，再使用默认值。冲突、循环、缺失分别提示。不能按文件读取顺序取值，不能让 dev 与 prod 相互补值。
- [ ] Nacos 沿用最多 200 个 Data ID、每页 100、单文档 1 MiB、扫描预算 60 秒。建议本地首版最多 100 个文件、单文件 1 MiB、总计 10 MiB。超限和部分完成必须明确显示。
- [ ] 切换来源、连接、Namespace、Group、文件或 Data ID 时取消旧请求、清空旧选择、忽略迟到结果。关闭后释放临时数据。

**阶段验收**　相同 YAML 分别从本地和受控 Nacos 读取，核对 MySQL / Oracle 地址、库名、账号及 Oracle 模式。改变同名变量文件的读取顺序，结果不变。仅选一个 Data ID 时不读取其它配置正文。取消后无新增连接，原单条预填仍能使用。

## 第二阶段　识别数据库、Redis、Kafka 和 Nacos

**责任方向**　配置解析和各数据源驱动。按已有连接模型输出候选，不为每种来源再写一遍字段映射。下表按实现难度从低到高排列。

| 难度 | 目标 | 识别依据 | 预期结果与限制 |
| --- | --- | --- | --- |
| 低 | MySQL | `spring.datasource.url`、`jdbc-url`、同级 `username` | 提取主机、端口、数据库、账号。沿用 JDBC 参数规则，不支持的 TLS 要求不得降级 |
| 低 | Oracle | `jdbc:oracle:thin:@//host:port/service`、`jdbc:oracle:thin:@host:port:SID` | 必须保留 `oracleMode=service/sid`。别名、DESCRIPTION、RAC 标明原因，禁止只取首个地址 |
| 低 | Redis 单机 | `spring.redis.*`、`spring.data.redis.*` 下的 `url/host/port/database/username/ssl`、`ssl.enabled` | 保留 TLS 和 DB 编号，缺省 DB 0。URL 与单独字段冲突时提示 |
| 低 | Kafka | `spring.kafka.bootstrap-servers`、原生 `bootstrap.servers` | 逗号分隔串或数组转 Broker 列表，按现有 1–16 个地址约束校验，保留全部有效节点 |
| 低 | Nacos | `spring.cloud.nacos` 及其 `config`、`discovery` 下的 `server-addr/namespace/username/context-path` | 解析协议、主机、端口和路径，Namespace 对应 `database`。配置中心与注册中心独立识别，等价才合并 |
| 中 | 动态多数据源 | `spring.datasource.dynamic.datasource.<别名>.url`、`jdbc-url`、同级用户名 | 每个别名单独生成候选，保留原有自定义 datasource 键识别。禁止主从共用错误账号 |
| 中 | PostgreSQL | `jdbc:postgresql://` | 保留目标库、账号、`sslmode`。缺库待补全，不支持的 SSL 模式禁止自动降级 |
| 中 | SQL Server | `jdbc:sqlserver://` | 解析库名、端口、实例名、加密及证书选项。认证方式不能保真时标明限制 |
| 中 | OceanBase MySQL / Oracle | `jdbc:oceanbase://`、驱动标识、用户名中的租户和集群 | 拆开账号、租户、集群。模式不明时由用户确认。OB Oracle 的 Schema 不等同于 Oracle 服务名，禁止只凭端口猜模式 |
| 较高 | Kafka 认证 | `security.protocol`、`sasl.mechanism` 等 | 支持现有 TLS、PLAIN、SCRAM-SHA-256/512。缺用户名待补全。禁止执行 JAAS、读取外部证书或静默切为无认证 |
| 较高 | Redis 哨兵 / 集群、Nacos 多端点 | `sentinel.master`、`sentinel.nodes`、`cluster.nodes`、多个 `server-addr` | 识别模式及节点。集群仅 DB 0。超出现有连接模型时标为不支持并展示原因，禁止自动只取第一个节点 |

**候选结构**　建议使用 `candidateId, dialect, name, fields, evidence[], issues[]`。`fields` 按方言白名单构造。`evidence` 仅保留文件名或 Namespace / Group / Data ID、文档序号、键路径，不含原始值。`issues` 区分缺失字段、变量冲突、格式无效和不支持的能力。候选 ID 不能包含密码或依赖显示名称。

### 2.1 双来源联调样例

以下为虚构配置，可保存成 `application-demo.yml` 或作为 Nacos 的同名 Data ID。测试来源连接使用与样例不同的 Nacos 地址。

```yaml
spring:
  datasource:
    dynamic:
      datasource:
        orders:
          url: "jdbc:mysql://mysql.example.test:3306/orders"
          username: orders_app
        reports:
          url: "jdbc:oracle:thin:@//oracle.example.test:1521/REPORTS"
          username: report_reader
  redis:
    host: redis.example.test
    port: 6379
    database: 2
  kafka:
    bootstrap-servers:
      - "broker-a.example.test:9092"
      - "broker-b.example.test:9092"
  cloud:
    nacos:
      config:
        server-addr: "config.example.test:8848"
        namespace: demo-ns
```

| 候选 | 核对值 |
| --- | --- |
| MySQL | `orders_app`，库 `orders`，端口 3306 |
| Oracle | `report_reader`，Service Name 为 `REPORTS`，端口 1521 |
| Redis | 单机模式，DB 2，端口 6379 |
| Kafka | 两个 Broker 归入一条连接，无 SASL |
| Nacos | `config.example.test:8848`，默认命名空间 `demo-ns`，不主动连接 |

**阶段验收**　每种来源各得 5 条候选。再以独立用例覆盖 Oracle SID、PostgreSQL、SQL Server、OB 双模式、Redis 新旧前缀、Kafka 认证和 Nacos 自定义路径。修改样例令 Kafka 超过节点限制或删掉 MySQL 用户名时，只有对应行被拦截，其他行仍可选择。

## 第三阶段　统一预览、去重与批量导入

**责任方向**　工作台界面、宿主连接服务、联调验收。批量操作只登记新连接，保留已存在的连接、文件夹、密码和权限设置。

### 3.1 界面与提交

1. **预览**展示状态、类型、名称、端点、库或命名空间、账号、来源及原因。可按名称、类型、主机、来源和状态筛选。状态分为可导入、已存在、待补全、冲突、不支持。仅可导入项可勾选。待补全项修正后重新校验。
2. **勾选**默认不选。支持「全选当前筛选内可导入项」，显示跨筛选的已选总数。允许明确指定环境，未指定时保持未设置。禁止根据文件名、Namespace 或配置中的环境名自动赋予 SIT 写权限。
3. **去重**预览与提交使用一致的宿主校验及 `sourceFingerprint` 规则。同目标、同账号、同关键参数合并所有来源。不同账号保留。名称相同但目标不同提示确认或改名。相同指纹但关键字段不同标为冲突，禁止自动覆盖。
4. **提交**仅发送已选候选的非敏感连接字段。沿用现有单次最多 50 条、工作台最多保存 100 条的限制。超限提示分批或剩余容量，不静默截断。提交防双击，Host 使用最新状态重新校验，成功项以离线状态创建。
5. **回执**展示新增、跳过及失败数量，逐行定位原因。成功后刷新连接树一次，失败项可重新选择。提交超时先重新读取工作台再对账。取消预览不写入，已经提交的结果以宿主回执和重新读取为准。

### 3.2 接口与兼容性检查

| 代码位置 | 必须完成的检查 |
| --- | --- |
| `src/client/workspace/connection/import-source-dialog.tsx`、同目录 `import-detail.tsx` | 复用弹窗、筛选和表格交互。配置候选独立建模，不强转成 Navicat 项，不触发查询迁移或增量覆盖 |
| `src/client/connection-bridge.ts`、`src/shared/workbench.ts`、`src/host/connection-api.ts` | 优先复用 `importConnections` / `import-connections` 和 `created[]`、`skipped[]`。必要时增加只读预览对账与稳定的行关联标识，补齐类型、动作清单及兼容测试 |
| `src/host/connection-import.ts`、`src/host/connection-import-service.ts` | 核对 `reconcileImportConnections` 白名单。当前会漏掉 Nacos 的 `protocol/contextPath` 等字段，须逐项核对 PG、SQL Server 的安全参数和 Oracle 模式，保存后重新加载验证。使用专用校验后转交白名单字段，禁止直接展开原始输入 |
| `src/host/data-sources/nacos/module.ts` | 当前 Nacos 指纹按端点和用户名计算，未含 Namespace。同端点、同账号、不同默认 Namespace 显示差异并阻止静默合并。此计划不改变全局连接身份规则 |
| `src/host/ai-help.ts`、`docs/操作手册.md` | 同步入口、识别范围、限额、凭据处理和常见失败。有表单规范变动时同步 `docs/connection-form-spec.md`。不修改系统提示词 |

**凭据边界**　现有单条 Nacos 预填允许把配置里的密码带回人工表单。批量接口拒绝密码和 CA，因此两条路径必须分开。批量候选在读取侧即剔除密码、令牌、JAAS 原文、CA、私钥及记住密码标记，禁止先返回明文再隐藏列。日志、错误、证据、执行记录与 AI 上下文不能包含原文或密钥。加密值不解密，首次登录自行补充。扫描期间不测试候选连接。

### 3.3 交付验收清单

| 编号 | 操作 | 通过条件 |
| --- | --- | --- |
| 01 | 清空隔离测试工作台中的目标连接，用第 2.1 节样例从本地导入 | 预览 5 条、新增 5 条、均离线。重启核对全部字段 |
| 02 | 在已有测试 Nacos 连接中选择相同样例 | 已存在 5 条、新增 0 条，旧连接、权限与凭据不变。来源连接不计入样例 |
| 03 | 空目标工作台先从 Nacos 导入，再从本地导入 | 首次新增 5 条，再次新增 0 条。只勾选两项时仅保存两项 |
| 04 | 同名键放入 dev、prod 与冲突的共享文件，交换读取顺序 | 无跨环境串值。缺失、默认值、冲突、循环和超深均有确定结果 |
| 05 | Nacos 同端点不同 Namespace、HTTPS 自定义路径，另测 Oracle SID 和双 Broker | 命名空间差异可见，协议、路径、SID 和节点数量保存前后一致 |
| 06 | 加入重复键、损坏文档、超大文件、无权限 Data ID，扫描中切换来源或关闭 | 有明确错误和部分完成标识。迟到结果不覆盖新列表，未提交不落盘 |
| 07 | 勾选 51 条、已有 99 条再选两条、重复点击、预览后另一窗口已创建 | 不越限、不重复创建、不覆盖，逐项回执与实际保存数一致 |
| 08 | 使用虚构的唯一敏感值测试 URL、密码字段、异常和认证串 | 批量预览响应、提交载荷、日志、存储与 AI 回执均不含测试值。原单条预填行为单独验证 |
| 09 | 回归 Navicat、DBeaver、手动建连和编辑连接 | 原入口、同步、查询导入及非密码编辑复用已保存密码等行为保持原样 |

### 3.4 开发验证与交付物

优先扩展 `test/unit/host/nacos/nacos.test.mjs`、`test/unit/host/connection-import-reconcile.test.mjs`，在 `test/integration/host/`、`test/integration/nacos/` 补双来源、落盘及取消测试。受控替身使用 `test/support/`，不直接改环境变量，不做源码文本断言。真实 UI 验收放 `scripts/`，不改断言绕过失败。

在项目根目录使用 Node.js 24 或更高版本，逐项执行并记录结果。

```powershell
npm run typecheck
npm run style:build
npm run test:connection-form
node --experimental-strip-types --test test/integration/host/connection-text.test.mjs test/unit/host/connect-error.test.mjs
npm run test:public-ui
npm run test:nacos-ui
node --experimental-strip-types --test test/unit/host/nacos/nacos.test.mjs test/unit/host/connection-import-reconcile.test.mjs
node --experimental-strip-types --test test/integration/host/navicat-import.test.mjs test/integration/host/dbeaver-import.test.mjs
node --experimental-strip-types --test test/unit/host/ai/ai-help.test.mjs test/integration/ai/ai-tool-surface.test.mjs
npm run test:fast
npm test
```

- [ ] 按仓库发布流程完成构建和 `npm pack`，交付安装包、改动清单、脱敏样例和逐项验收记录。真实 Nacos 使用隔离测试环境，宿主验证执行 `npm run test:host` 后才记录兼容结论。
- [ ] 区分单元、受控集成、真实 Nacos、浏览器 UI、安装包和 Desktop 验证。分别标记 PASS / FAIL / NOT_RUN，注明原因。Desktop 最终由用户重装 tgz 确认。
- [ ] 回退时恢复旧入口及旧发现流程，保留用户已导入的连接。若需移除本批新增项，依据实际创建 ID 逐条确认，不按名称批量删除。
