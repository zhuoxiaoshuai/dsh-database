# 连接导航冗余清理与动作归属修复

## 实现

- 树选择只发出一次完整 focus 意图，Schema、分类、表、字段、索引不再串联激活与高亮回调；打开对象和右键菜单在目标页面同步定位。
- WorkspaceAction/WorkspaceTarget 移到独立模块；目标控制器尚未就绪时保留动作，就绪执行后确认消费。新意图替换旧待办，普通连接选择清理旧动作。
- 移除 pendingRef、旧待办类型/消费函数、初始化对象分支及对应过时测试。
- 外壳不再创建 fallbackSql。CatalogOwners 按对话持有稳定 SchemaCache 和原 bridge；统一订阅、比较 generation、清理连接，销毁工作台时取消缓存请求。页面控制器只保存自己的导航状态。
- 分类和刷新版本按对话/连接完整键保存，隐藏页面读取所属作用域最新状态；分类动作只有消费入口更新状态，取消了导航回调直接写入。相同状态和普通轮询保留原状态引用。
- 页面回收继续注销控制器，沿用 32 MiB/20 个挂载视图及草稿/在途任务固定规则。

## 验证

证据目录：artifacts/tree-collapse-diagnosis/。

| 项目 | 结果与证据 |
| --- | --- |
| 类型检查 | PASS；cleanup-types.log |
| 构建 | PASS；cleanup-build.log |
| 缓存对话与生命周期单元测试 | PASS；cleanup-owner-tests.log；稳定实例、固定原 bridge、两个同 ID 连接不同对话、轮询不失效、换代与删除只失效一次 |
| 完整测试 | PASS，1250/1250；cleanup-full-final.log |
| 实际 DatabaseWorkspace 树导航 | PASS；cleanup-workspace-ui.log；首次双击、连接行身份、筛选归属、表/字段/索引/分类焦点、首次及缓存对象打开 |
| MySQL/Oracle SQL 工作台 | PASS；cleanup-sql-ui.log |
| MySQL/Oracle/OceanBase 结果归属、换代、回收恢复 | PASS；cleanup-results-ui.log |
| Nacos 草稿往返与所属关闭确认 | PASS；cleanup-nacos-ui.log |
| Redis 独立命令草稿及迟到回执 | PASS；cleanup-redis-ui.log |

完整测试结束前最后调整了动作执行后的确认顺序；该调整再次通过类型检查、实际工作台浏览器回归和构建，未再次重复整套单元测试。

## 限制与未执行项

- 初始修复前浏览器启动受环境限制，未获得本轮新增焦点测试的自动红灯记录；旧组合回调的覆盖路径由代码核对确认。新增浏览器断言已在修复后通过。
- 快速选择、导航拒绝、控制器延迟注册及删除/重连交叉组合没有逐项独立浏览器记录，不以其他场景通过代替。
- 安装版 Desktop 和真实外部服务验收：NOT_RUN。浏览器使用真实前端组件和受控服务响应，不能代替安装版/现场验收。
- Redis 新增草稿用例覆盖命令编辑器；Key 值未保存编辑的跨连接现场验收：NOT_RUN。
- 未安装、发布或提交，未升级依赖；保留其他工作区改动。
