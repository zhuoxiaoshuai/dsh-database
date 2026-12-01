# 连接公共运行时与故障隔离：实施和验收记录

日期：2026-10-27。基于当前工作树实施，保留已有 Oracle 类型、OceanBase、工作台及连接文件夹等改动。DBeaver 仅作本地源码参考，没有修改或运行其应用。

## 已实现

- Host 继续唯一管理连接意图、生命周期、配额和恢复。SQL（MySQL / Oracle Thin、Thick / OceanBase Oracle）、Redis、Kafka、Nacos 接入公共 `source-runtime.mjs`，统一初始化入口、请求登记、期限、取消、资源身份及回执。
- 删除 SQL、Redis、Kafka、Nacos 周期探活。SQL 目录物理会话只在新建时初始化；健康恢复不会重复初始化。MySQL/Oracle 的只读业务自动重放路径停用，兼容策略接口固定返回不重放。
- 增加资源状态和 epoch。目录故障不再直接终止整个 Worker；健康查询可在目录恢复期间执行。同 Worker、同目标恢复保持 generation，旧资源和旧 Worker 的迟到回执不能提交到新身份。
- 取消或超时先结束等待，调度配额保留到原生清理回执；清理不能收敛时最多给予 10 秒宽限。查询池创建、准备、重置、关闭失败分别处理，保留尚未清理的物理资源占位。
- Redis 独立命令客户端、主客户端及额外 DB 浏览资源分别处理。Kafka 被 Promise race 丢弃的原生请求继续占用资源；取消与生产者清理不掩盖已确认回执。Nacos 保留可取消 HTTP 与服务器明确拒绝的 GET 令牌刷新。
- JDBC 超时先取消、关闭对应 session；清理操作合并等待实际关闭回执，迟到/已完成请求 ID 不污染其他会话。已不存在的会话被重复释放时不关闭整个桥接进程。
- Oracle 字段补全缓存与完整详情分开。3 张表的受控后台预热从 27 条字典 SQL 降至 3 条。完整详情有 12 秒内部总预算、15 秒 Host 兜底；预算不足的可选信息返回 unavailable。类型与配置按会话缓存，维护检查显式绕过缓存。
- 元数据刷新失败保留已显示快照；完整详情刷新同步更新补全字段。局部恢复不清空编辑内容或查询结果，切换页签不执行 SQL。维护取消保留已确认步骤并阻止后续步骤发送。
- Oracle Thick 传输选择归可信数据源描述；公共运行时加入构建复制和发布清单。更新中英文说明及 `docs/connection-runtime.md`。

## 验收证据

| 验收 | 结果 | 证据 |
|---|---|---|
| `npm run check`：类型检查、全量测试、构建 | PASS，1186 项测试 | `artifacts/connection-refactor-check.log` |
| 最后 JDBC 清理修正定向复核 | PASS，10 项 | `artifacts/connection-jdbc-final.log` |
| Oracle 预算、预热、Host 隔离、公共运行时与清理回执 | PASS，21 项定向复核 | `artifacts/connection-final-isolation.log` |
| 最后一次正式构建 | PASS | `artifacts/connection-final-build.log` |
| `npm run test:package-closure` | PASS，98 个模块文件，relativeImports PASS | `artifacts/connection-package-check.log` |
| 工作台 + HTTP + Host 浏览器验收 | PASS，11 项 | `artifacts/ui/connection-isolation/acceptance.json` |
| MySQL / Oracle 实际页签与结果组件 | PASS，各 9 项，包含局部恢复保留编辑器与结果 | `artifacts/ui/tab-results/acceptance.json` |
| MySQL / Oracle / Redis 编辑器补全浏览器验收 | PASS | `artifacts/completion-ui-check.log` |
| 差异空白检查 | PASS | `git diff --check` |

全量并行执行在本机 HTTP 回执测试中出现间歇等待，该文件单独 10 项通过，串行全量通过。默认测试命令改为串行；产品连接并发与单项并发/配额回归保持独立。受限环境阻止本机回环访问和临时目录文件替换，完整验收在允许本机通信的环境执行，临时目录位于工作区 artifacts/test-temp。

受控验证包含真实 Worker、真实 mysql2 协议、真实 Java 桥接进程和真实工作台组件；数据库服务端或 JDBC 数据内容使用受控实现。这些结果不代表真实外部数据库验收。

## 未执行的外部验收

| 项目 | 状态 |
|---|---|
| 真实 MySQL / Oracle Thin、Thick 的断网与网络恢复 | NOT_RUN |
| 真实 OceanBase Oracle 数据库及 Connector/J 网络故障 | NOT_RUN |
| 真实 Redis / Kafka / Nacos 服务网络恢复 | NOT_RUN |
| 安装版 Desktop、真实插件卸载及重新加载 | NOT_RUN |
| 用户现场 Oracle 的请求时序及错误日志复核 | NOT_RUN |

此前已受控复现的 Oracle 故障链已由新回归覆盖：后台完整表详情放大 → Host 15 秒期限 → 整 Worker 重建 → generation 改变 → 左侧目录重新加载。新实现通过缩小预热范围、总预算和资源隔离切断该链路；尚无现场日志证明用户只会遇到这一条触发路径。
