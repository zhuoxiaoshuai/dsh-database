# 连接与工作区隔离修复交付

## 实施结果

稳定的工作台外壳持有左侧导航；按“对话 + 连接”保留的范围缩小到右侧内容。连接切换不替换导航节点，不重建其他连接的折叠状态；侧栏收起也保留树实例。

- 文件夹按 ID 保存折叠状态，普通快照更新不展开目录；选择隐藏的连接时只展开其所属文件夹及祖先。
- 导航层校验双击序列的连接 ID，跨行第二击不能选择或连接另一个目标。
- 增加内部 WorkspaceTarget/WorkspaceAction。Schema、对象、分类、焦点、选中和上下文菜单动作携带目标身份及动作 ID；目标内容消费后确认移除，旧代次和已删除目标的动作被清理。
- 各连接内容持有自己的目录控制器，导航与连接内容复用对话所属元数据缓存；控制器卸载时注销，避免回收后的旧控制器长期持有状态。
- RetainedWorkspaces 增加可选 render 回调，使隐藏内容接收最新生命周期；其他对话的私有设置、bridge 与回调仍使用原所有者。保留 32 MiB、20 个挂载内容的回收规则以及草稿/在途任务固定逻辑。
- 筛选弹窗由稳定导航管理，保存目标明确；打开 B 的筛选不必先选择 B。
- 新增可见 ConfirmationHost，连接私有确认通过 portal 显示。导航守卫支持连接/页范围及动作原因；切换连接、对话直接保留草稿，删除连接只检查目标连接。Redis/Nacos 守卫登记所属连接 ID。

内部接口调整：RetainedWorkspaces.render、useSqlCatalogController 的共享缓存参数、WorkspaceTarget/WorkspaceAction、NavigationScope/NavigationReason，以及确认框宿主。不更改 Host 网络协议、连接权限或磁盘格式。

## 验证证据

| 检查 | 结果与证据 |
|---|---|
| 类型检查 | PASS；artifacts/tree-collapse-diagnosis/implementation-typecheck.log |
| 全量单元测试 | 1238/1238 PASS；artifacts/tree-collapse-diagnosis/full-tests-final.log |
| 定向导航守卫 | 2/2 PASS；artifacts/tree-collapse-diagnosis/navigation-tests.log |
| 正式导航浏览器回归 | PASS；scripts/workspace-isolation-ui-acceptance.mjs，artifacts/ui/workspace-isolation/double-click-report.json |
| Nacos 实际编辑组件 | PASS；三连接往返草稿保留、取消关闭、确认放弃，以及既有编辑/发布/代次回归；artifacts/tree-collapse-diagnosis/nacos-ui.log |
| Redis 实际服务与工作台 | PASS；两条受控 Worker 服务连接的命令草稿独立保留、读取、DB 切换、迟到回执及取消；artifacts/tree-collapse-diagnosis/redis-ui.log |
| SQL 标准工作台 | MySQL/Oracle PASS；artifacts/tree-collapse-diagnosis/sql-workspace-ui.log |
| SQL 结果保留/回收 | MySQL/Oracle/OceanBase PASS；含隐藏完成、32 MiB 回收与 executionId 恢复；artifacts/tree-collapse-diagnosis/tab-results-ui.log |
| 构建 | PASS；artifacts/tree-collapse-diagnosis/implementation-build.log |

导航回归记录真实鼠标事件并断言：首次折叠后双击、默认展开时双击、已选中后双击均命中同一个 MySQL 节点，没有 Kafka 连接框；跨连接分类筛选立即显示且不改变当前连接；从 Oracle 首次打开 MySQL app.orders、返回 Oracle 后再次打开缓存对象均通过，未创建重复页签。原诊断中的失败断言保留为历史证据，正式脚本使用修复后的断言。

全量测试首次在沙箱内受本地 HTTP 回环限制而停滞/超时，未算通过；最终使用允许本地通信的环境、工作区临时目录、单文件 30 秒超时与 test-force-exit，1238 项均通过。原始 npm run check 的中断结果不能替代此记录。

## 外部验收和限制

- 安装版 DSH Desktop、真实 MySQL/Oracle/OceanBase/Redis/Kafka/Nacos 服务：NOT_RUN。上述是受控服务或浏览器组件证据。
- 跨连接 SQL 对象首次/缓存打开已有完整工作台回归；快速连续选择、删除与换代交叉组合尚无穷举的端到端记录。隐藏结果/代次和回收由既有实际 SQL 组件回归覆盖，不等于所有外部环境已验收。
- Redis 新增往返测试覆盖命令编辑草稿，未完成实际 Key 值未保存编辑的跨连接端到端验收。
- 未自动安装、发布或提交；保留工作树原有无关修改，未升级依赖。
