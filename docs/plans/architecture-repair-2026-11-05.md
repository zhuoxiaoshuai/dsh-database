# 七组架构根因修复实施记录

依据 [根因评估](architecture-root-review-2026-11-04.md) 和用户批准的七组计划实施。保留原工作区差异，未提交、安装到DSH或发布，未新增项目依赖。第一波由三个agent并行实施并交叉审阅；第二波agent因额度中断后，由主agent接续半成品、集成并验收。

## 完成内容

| 根因 | 最终行为 |
| --- | --- |
| G1 提交边界 | 长正文经过control/context/保存/重载保留；AI超限整段拒绝；canonical响应/事件一致；共享过滤窄命令、旧纯请求兼容、混合请求零写入拒绝；服务端权威及迟到回执版本接纳。 |
| G2 回执及保留 | status/pending/展示独立；finally才解除pending；pending记录固定；serializer无live Map驱逐；成功预览缺失显示成功释放，不显示0行、空网格或导出。未知不重放、不补造缺失子步骤。 |
| G3 异步资格 | 六类缓存同一加载所有权，所有等待者独立取消及显式background；失效/取代后迟到结果不复活；Kafka重入新读，Nacos恢复绑定身份及ticket。 |
| G4 依赖方向 | 纯SQL规则、quote、目录语句生成及lastRun投影与原生装配分离；三叶模块独立导入；Oracle资源单例显式start、reset保timer、close幂等。 |
| G5 契约 | Prepared/Authorized阶段和record策略显式；授权返回新计划；SQL/命令具体编排复用runOperation；AI可信注册元数据取代名称猜测；Provider一次解码并调用类型化Store方法，保留事务检查及本次enrichment回执。 |
| G6 身份与等价 | JSON主键元组单源，编辑/显示/复制/搜索一致；保留SQL字面量、引用标识符与执行性注释，formatter只规范允许的布局/关键字，不可靠比较拒绝。 |
| G7 构建及门禁 | 唯一源码→产物映射，映射内相对依赖外部化，保持公开Worker/JAR/许可入口，shared TS输出js并保留词法mjs兼容入口；metafile覆盖动态导入，包门禁验证真实输出和清单。 |

Host闭包门禁另检出目录展示经catalog总注册带入驱动，因此将三源目录statement提为纯函数并供Host/Worker共用。Host/shared兼容转发与真实shared源原本同名，输出映射为兼容转发保留独立host-shared目录，实际shared模块仍单源；该目录明确入包。

## 验收证据

证据目录：`artifacts/architecture-repair-2026-11-05/`。

- 第一波联合：121/121通过，`wave1-joint.log`。
- 最终全量：**1361/1361通过**，`full-tests-verified.log`，一份单次全绿日志；此前失败日志保留，不合并拼接冒充通过。
- 最终Host/Client类型检查：`typecheck-final.log`通过。
- 完整构建、包闭包和OceanBase包最终结果：`build-final.log`、`package-closure-final.log`、`ob-package-final.log`，以最终日志/verification为准。
- 真实React/Edge验收：网格编辑/复制/搜索、工作区竞态、Nacos、Kafka、知识执行（含成功但预览释放）、第七源注册/授权、异步目标/21-pane回收，日志为各`*-ui*.log`及`*-ui-acceptance.log`；页面无脚本错误。
- 存储故障：`storage-faults.log`，隔离子进程崩溃、未知/取消恢复、不重放、持久化失败与重试通过。
- OceanBase包使用已有离线npm缓存和standalone依赖归档，验证隔离npm安装、standalone、JDBC夹具及缺Java只阻断OB。不是用户环境安装或真实OB连通。

## 兼容与边界

HTTP仅增加共享过滤命令，旧纯过滤请求兼容；旧混合请求在写入前明确拒绝。工具名、公开包入口、Worker路径保持。AI新文本超限从静默裁剪改为整段拒绝，人工不限长。历史执行文件不升级格式；已丢失的正文或步骤不会凭空恢复。旧Store.dispatch是内部原始协议，已迁移到Provider；测试通过业务入口验证。

新回归先验证正文截断、行碰撞、纯导入边界和异步问题，再实施修复。结构检查同步明确纯投影的新位置；不以源码字符串断言代替新行为测试。

## 未验证项

真实数据库/Redis/Kafka/Nacos、真实Oracle Thin/Thick、真实OB JDBC服务、安装版DSH、干净重装与正式发布未运行。受控验证和隔离安装不能替代这些环境。性能未证实项和已否决的机械合并未扩展实施。

原工作区差异和721文件基线保存在`baseline-*`。最终变更指纹及日志核对见同目录`final-verification.json`。
