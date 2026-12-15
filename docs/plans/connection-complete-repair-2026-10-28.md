# 连接管理完整整改与按需加载验收记录

日期：2026-10-28。范围：当前工作树的连接生命周期、资源清理、按需元数据和结果显示；保留原有 Oracle 类型、OceanBase 和其他工作树改动。没有修改 DBeaver、升级依赖或提交代码。

## 已实施的边界

继续使用 ConnectionService、ConnectionRuntime、SessionManager、执行记录和现有工作台。普通入口与连接测试复用源初始化；initialize 必须显式实现。候选上线在凭据加密之后重新检查存活和操作有效性，失败保留原 Worker、配置及文件夹。Host 按请求派发 environment/configRevision 策略，排队任务派发前核对版本。

业务结果和物理释放分开结算。Worker 回执包含实际资源及 epoch、cleanupPending，独立 cleanup 帧结算 released/isolated/failed。关闭失败不减少实际占位，Host 在清理确认或执行载体退出后才归还调度名额。正常退役不触发健康恢复；旧 epoch 不能污染新资源。协作关闭先停止派发和取消实际取得的资源，10 秒宽限后强制终止本连接载体。

每个连接协调一个恢复操作，按资源记录退避；批量恢复分别结算。删除创建连接的对话不删除已接受操作 ID，也不终止共享后台恢复。业务请求仍验证对话权限；后台恢复不创建已删除对话的工作台文件。

SQL 目录 1 / 执行 3 / 维护 1；SELECT、DML、EXPLAIN、SHOW 和保留的 LOB 使用执行名额。MySQL 不额外 SELECT 1，同 Schema 不重复 USE，保留只读事务准备与回滚。Oracle 每个新物理会话初始化一次，包含维护用途；NLS 合并设置，UTC 和重叠保护独立设置。OceanBase 可选字典不吞网络/认证故障，关闭运行时释放 JDBC bridge。Redis 主客户端 1、额外 DB 2、命令客户端 3，额外 DB 按使用计数只淘汰空闲资源。Kafka 登记实际 admin、consumer、producer 和清理 Promise，admin 修复不关闭健康业务客户端。Nacos 5xx 不触发登录恢复，关闭中止在途请求与共享登录刷新。

不自动扫描 Schema 字段。保留名称缓存与具体 SQL 引用表的字段合并；后台目录总并发 4、每连接 1、前台优先。字段、索引/约束、DDL、存储和类型按用途加载，所有子调用受同一绝对期限约束；Oracle 可选详情软预算 10 秒，Worker 硬期限 12 秒，Host 15 秒兜底。可选部分返回 unavailable，必要写入校验继续使用完整可信结构。Host 缓存上限 64，从占用最多的连接优先淘汰，连接内 LRU；维护能力按对象、查询形状、结构和配置版本缓存。

现有工作台按对话和连接保留视图所有权。32 MiB 显示预算优先回收非当前完成结果，草稿和在途工作不随结果淘汰。回收后优先按 executionId 获取已保存结果，无法恢复时提示手动执行；不通过重放 SQL 恢复显示。局部恢复不清空目录和编辑器；generation 变化保留历史结果并禁止直接修改或污染新代次 Kafka 补全缓存。

## 13 项问题与正式回归

| 问题 | 修复边界 | 主要回归证据 |
|---|---|---|
| Redis 普通入口没有初始化 | 显式初始化与 ready 资源契约 | connection-worker-contract：Redis normal/test 实际 Worker 入口 |
| Oracle 维护会话缺少参数初始化 | 所有会话工厂统一初始化一次 | connection-worker-contract：维护工厂全部设置各一次 |
| 加密保存期间候选 Worker 退出仍上线 | 提交前再次检查候选存活与操作身份 | connection-complete-repair：candidate exit during password protection |
| 权限环境更新后 Worker 使用旧环境 | configRevision 与可信请求 policy | connection-complete-repair：same login policy stamp；sql-operation-lifecycle 排队/执行身份 |
| 取消过早结算 | 原生取消与业务/清理回执分离 | connection-complete-repair：native cancellation、confirmed receipts keep Host permits、cleanup grace waits for carrier exit |
| 查询池/目录关闭失败释放虚假名额 | 失败占位保持、阻断新创建、升级载体关闭 | connection-complete-repair 的 pool/catalog 两个独立失败用例（原 14 项检查中分别计数） |
| Redis DB 切换关闭正在使用的客户端 | 使用计数、空闲淘汰、并发创建占位 | connection-worker-contract：真实 Redis Worker DB1 blocked / DB2 completes |
| 原对话删除后恢复失效 | Host 内部恢复所有权 | connection-complete-repair：resource recovery survives owner removal |
| 公共快照缺少资源投影 | 克隆资源与配置版本投影 | connection-complete-repair：independent cloned resource snapshots |
| OB 可选字典吞真实网络故障 | 原生故障分类优先于可选 unavailable | connection-complete-repair：OceanBase optional transport propagation |
| Nacos 5xx 被误判断线 | remote HTTP 错误属于当前操作 | connection-complete-repair、connection-scheduler 的 HTTP 500/503 用例 |
| 重新登录丢失文件夹等属性 | 在原保存记录上更新登录字段 | connection-complete-repair：preserve folder ownership |
| Oracle 成功但慢的可选读取被硬取消 | 剩余预算、部分详情与不可用状态 | connection-complete-repair：真实公共运行时 + Oracle provider + 可控时钟软预算；oracle-connection-isolation |

补充回归覆盖：正常退役与旧 epoch、独立资源恢复后只重试剩余故障、六类普通/测试入口、六类协作关闭、候选取消/回执丢失/并发更新、队列配额、空闲无探活、失败业务不重放、未知写入回执保留。

## 测试注入与发布隔离

`test/fixtures/connection-native-loader.mjs` 仅通过测试 Worker 的 --import 注册加载器，替换 mysql2、oracledb、Redis、Kafka、JDBC bridge 和 Nacos fetch，执行 src/host 的真实发布入口与公共运行时。测试文件不进入 lib 或发布清单。该证据验证接线与协议，不代表真实数据库及原生驱动断网表现。

测试数据源通过测试构建的静态注册注入，生产 Host/公共 Worker 循环不增加 mock 分支；浏览器验收包含真实 ConnectionService、HTTP、Worker 和标准工作台挂载。

## 执行结果

| 检查 | 结果 | 证据 |
|---|---|---|
| npm run check | PASS，1222 / 1222 | artifacts/connection-complete-check.log；包括类型检查、串行测试及构建 |
| 最终类型检查 | PASS | artifacts/connection-complete-typecheck.log |
| 最终构建及 npm run test:package-closure | PASS，2 / 2 闭包测试；98 个发布文件，相对导入 PASS | artifacts/connection-complete-build.log、connection-complete-package.log |
| 连接隔离真实组件浏览器 | PASS，11 项 | artifacts/connection-complete-test-connection-isolation-ui.log、artifacts/ui/connection-isolation/acceptance.json |
| MySQL / Oracle 页签及跨连接结果 | PASS，各 11 项，含 32 MiB 实际回收及 executionId 恢复 | artifacts/connection-complete-test-tab-results-ui.log、artifacts/ui/tab-results/acceptance.json |
| 补全浏览器 | PASS，MySQL / Oracle / Redis | artifacts/connection-complete-test-completion-ui.log |
| Redis / 标准数据源工作台 | PASS，含注册式测试源与真实 Host/Worker | artifacts/connection-complete-test-workspace-ui.log |
| Nacos 工作台 | PASS | artifacts/connection-complete-test-nacos-ui.log |
| Kafka 工作台 | PASS，7 个浏览器场景 | artifacts/connection-complete-test-kafka-readonly-ui.log |

首轮全量回归发现旧 Schema 预热断言、Nacos 503 分类、维护队列测试占位及 MySQL 测试依赖预建查询会话；已按批准的按需加载与资源隔离行为迁移并完成全量通过。浏览器暴露保留视图布局和 Kafka 历史结果写入补全缓存的问题，均已修复；最终脚本结果以上表为准。

## 外部验收边界

| 外部环境 | 结果 |
|---|---|
| 真实 MySQL / Redis / Kafka / Nacos 断网及网络恢复 | NOT_RUN |
| Oracle 真实 19c Thin / Thick、OCI / Instant Client | NOT_RUN |
| 真实 OceanBase Oracle JDBC 断网/桥接故障 | NOT_RUN；受控 Java bridge 回归不替代此项 |
| 安装版 DSH Desktop、多对话操作与卸载后原生进程核验 | NOT_RUN |
| 长期、多对话大结果压力测试 | NOT_RUN；32 MiB 边界回收及执行记录恢复的真实组件受控浏览器验收已 PASS |

以上 NOT_RUN 项不能用受控 Worker、协议服务或浏览器组件成功代替。当前没有对真实外部服务或安装版进行兼容性、性能和断网验收声明。
