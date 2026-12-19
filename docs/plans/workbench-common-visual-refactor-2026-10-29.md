# 工作台公共组件统一与视觉重构

日期：2026-10-29。状态：实现已迁移，最终门禁与截图复核中。

## 范围

覆盖 MySQL、Oracle、OceanBase Oracle、Redis、Kafka、Nacos。沿用注册表、WorkspaceFrame、ExecutionWorkbench、ConnectionTree、SessionManager 的既有边界。本次客户端改动不新增连接服务，不改变公开 HTTP、Worker 协议或保存文档格式。工作树已有的连接/OB 等修改保留。

## 公共组件—调用点—删除项

| 公共组件 | 实际使用位置 | 删除的重复实现 |
| --- | --- | --- |
| ResourceActions | SqlRunWorkspace；SourceWorkspace 命令与 AI；KafkaQueryWorkspace；RedisKeyToolbar；Nacos 列表/配置/历史；ObjectWorkspace、SqlWorkspaceTab 维护；Kafka 详情/分区与消费汇总 | 原执行/停止按钮排列；Kafka 与 Redis 标题专用 ActionMenu；Nacos 配置重复刷新按钮；两处维护按钮排列 |
| ResourceHeading（object / section） | ObjectWorkspace、TableStructure（3 类 SQL 共用）；Redis Key；Nacos 所有标准资源页；Kafka 总览、分区、成员、消费汇总与命令详情 | db-object-head；Kafka panel-head、empty-head；Redis key-title、key-toolbar；ResourceHeading.actions 任意按钮插槽 |
| ResourceMetadata / ResourceStatus | Nacos 配置/历史/实例；Kafka 系统、健康、组状态 | db-kafka-state 及其独立字号/圆角/颜色规则；标题内手排状态样式 |
| ResourceMetrics | Kafka 分区、关联消费组、组汇总、组 Topic | 所有 db-kafka-metrics / db-kafka-metric JSX；统一重点 20px、辅助数值 16px、标签 11px |
| ResourceToolbar | Redis String、表格、Bitmap 结果工具区 | db-redis-key-tools / tools-main 布局；重复输入框尺寸覆盖；String Copy、Bitmap Text 按钮排列 |
| ResourceFilters / ResourceFilter | Nacos Namespace/功能/Group/名称；配置格式；SQL 对象 Filter | 标签与输入框分散换行；配置工具栏专属高度规则 |
| ResourceList / EmptyState / ResourceError / ResourceReadState | Nacos 列表/历史；Redis/Kafka 搜索树；Kafka 空白与刷新反馈 | Kafka 初始 Topic 总览标题；常驻 SIT 创建 details；成员专用空卡插图；KafkaInspectionStatus 重复反馈 |
| SearchTree / SearchTreeSplit | Redis Key、Kafka Topic/消费组 | 重复标题行；源内关闭列表、新增按钮布局；Source ID 分支；桌面和抽屉两套内容挂载 |
| WorkspaceTabs | 六源标准工作台 | 常驻任务列表入口；非当前页签常显关闭按钮；AI Query 页签文案 |
| ConnectionTreeList / ConnectionTreeBranch | 六源共享导航 | “我的连接”标题行；9px 类型小字；常显连接/刷新按钮；状态独占一列 |
| 公共 resource-form-columns | Kafka 草稿、消息读取和位点表单 | db-kafka-form 的重复两栏/控件样式；保留字段及草稿业务 |

标准标题的 actions JSX 兼容接口已删除，使用描述数组。SearchTree 的任意 action JSX 已替换为 createAction、onClose。ResourceList 默认标题使用 ResourceHeading，提供 actionItems 与 filters；搜索树的搜索头保留专用组合，仍由公共 SearchTree 实现。

## 视觉与交互规则

- 对象标题 16px/600，分区等区域标题 13px/600，正文/结果 13px，按钮和页签 12px，辅助信息 11px；代码字号设置保留。
- 每组最多一个主按钮；主操作优先，容器变窄时次级操作进入菜单，危险操作进入菜单。禁用原因通过 title / aria-description 表达；菜单禁用与忙项可键盘聚焦，但不能执行。
- 连接行 32px、名称单行截断；图标角标显示状态，状态同时有可读名称与提示。取消常驻；更多在选中、悬停、聚焦和触屏显示，固定预留空间。
- 连接栏、对象栏默认 200px，可拖动。工作台不足 640px 时连接导航使用抽屉；对象区域不足 640px 时对象列表使用抽屉。初次离线无数据时对象栏收起，已有对象内容不会因健康投影变化自动清空。
- 空白 Kafka 不再重复显示“总览 / Topics / Topic 总览”；SIT 创建改为次级入口和公共对话框，只填草稿。
- 普通恢复、折叠、缩放、主题变化不触发执行。Redis/Kafka 同代次 online/offline 投影保留已选对象与结果；Kafka 消费组元数据也保留，不因恢复状态变化重读。身份变更或显式刷新仍使相应内容失效。

## 保留的源差异及原因

| 差异 | 业务原因 |
| --- | --- |
| SQL 查询编辑、维护能力、未知写入与回执 | 方言、可写环境、字段权限和可信结果语义；公用外壳不决定是否写入 |
| Redis 编码、集合表格、TTL、扫描与数据库选择 | Key 类型和 Redis 游标语义；编码切换不是普通执行操作 |
| Kafka Lag 判定、分区/位点、消息体、命令草稿 | 大整数、消费进度和 SIT 写入边界；公用组件只接收已判定的状态和数值 |
| Nacos Namespace/Group、配置编辑、历史 Diff、发布确认 | HTTP 配置模型、版本冲突与格式检查；公用筛选和窗口不处理服务语义 |
| SQL 导航层级与 Redis/Kafka 可搜索对象列表 | SQL 树含 Schema/表/字段；不是可互换的扁平分页协议 |

遗留源样式仅描述上述消息体、值编辑器、分区内容、快照/危险语义等。已移除被替换的标题、指标、徽章、Redis 标题工具栏与 Kafka 专用表单规则。嵌入 CSS 已重新生成。

## 验证证据

验证均为本轮运行，受控服务不等于真实数据库验收。最终状态在所有门禁结束后更新。

| 验收 | 当前证据 |
| --- | --- |
| 完整类型、1229 项测试、构建 | artifacts/workbench-verified-check.log：PASS；最后键盘补丁后的最终日志 artifacts/workbench-complete-check.log 待结算 |
| 打包闭包 | artifacts/workbench-verified-package.log：PASS，98 个 Host 文件；最终 artifacts/workbench-complete-package.log 待结算 |
| 六源 420/768/944/1200 × 浅深色 | artifacts/ui/plugin-unification/after/result.json；真实注册源挂载，无外层水平溢出 |
| 六源 × 空白/加载/错误/恢复/离线/长名称多层目录 × 四尺寸 × 双主题 | state-matrix.json，共 288 项；每项有对应 PNG |
| 150% 内容缩放、主次/危险操作、禁用原因、键盘/焦点、抽屉、折叠无读取 | plugin-ui 公共契约与真实工作台断言；CSS zoom 在真实浏览器内验证，不替代安装版的系统缩放 |
| MySQL/Oracle/OB 页签与跨连接结果 | artifacts/workbench-final-tabs.log：PASS；保留结果/在途任务、32 MiB 淘汰与记录恢复、代次失效、无自动 SQL 重放 |
| Redis 标准工作台与注册测试源 | artifacts/workbench-final2-workspace.log：PASS；真实 Host/Worker、HTTP、文档、经验库与取消 |
| Nacos | artifacts/workbench-final2-nacos.log：16 组 PASS |
| Kafka | artifacts/workbench-final-kafka.log：7 组 PASS；新增组汇总同代次恢复保留断言在 complete-kafka.log 待结算 |
| 公共控件、连接隔离 | artifacts/workbench-final2-public.log、workbench-final2-isolation.log：PASS；最后键盘补丁后再复核 |
| SQL 文档与补全 | workbench-round5-sql.log、workbench-round3-completion.log：PASS |
| 未知网格写入 | workbench-final-grid.log：PASS；已确认与未知回执保留、无重放 |
| OB 真客户端→HTTP→Host→Worker→Java | workbench-final-ob.log：PASS，受控 JDBC 驱动；实库 NOT_RUN |

## 截图

用户原图和改后图均为 944 × 434，空白 Kafka/离线配置场景。改后使用隔离连接夹具复现展示状态，没有连接用户真实数据库；连接全名以夹具复现可见前缀，不应据此比较真实主机信息。

- 原图：[before-944.png](../../artifacts/ui/workbench-comparison/before-944.png)
- 改后：[after-944.png](../../artifacts/ui/workbench-comparison/after-944.png)
- 有数据与重点指标：[分区消费](../../artifacts/kafka-readonly-ui/consumption-1200-light.png)
- 完整状态矩阵：[state-matrix.json](../../artifacts/ui/plugin-unification/after/state-matrix.json)

真实 MySQL/Oracle/OB/Redis/Kafka/Nacos 服务、数据库断网、Oracle Thin/Thick 和安装版 Desktop：NOT_RUN。本轮为源码与受控真实组件浏览器交付，不声明生产环境兼容性完成。
