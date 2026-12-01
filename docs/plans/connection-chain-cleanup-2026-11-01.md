# 全连接链路冗余清理交付记录

## 已实施

- 删除共享 SQL 描述的旧顶层目标校验/指纹方法、Provider 无调用指纹方法及相应类型；Worker 目标校验保留。契约测试改为实际共享输入与原生校验。
- 删除 ConnectionRuntime 空 releaseOwner 及调用；服务层真实对话清理不变。
- 表单直接读取 clientModules，工作区只保留无缓存的访问适配；表单方法校验并入客户端模块注册。Host runtime 直接读取 hostModules，删除二次注册工厂，运行时契约校验并入 Host 模块注册。
- 删除废弃表单注册工厂并迁移测试。共享数据源描述仍使用的通用 workspace registry 保留。
- 新增纯 connection-rules，表单认证必填声明从共享规则派生。Kafka 前端与 Host 共用规范化目标，Host 独立保留地址、证书及 CA 摘要检查；新 CA/重置 CA 禁止前端复用保存密码。
- 保留 connect/update/listConnections HTTP 与 bridge 薄兼容入口；同步表单 fallback 移到 submitConnection。Redis/模拟数据源浏览器脚本改用 startConnection 并按 operationId 等待；OB 脚本按目标 operationId 查快照。
- 只有 SQL 内容组件创建注册 SQL 导航控制器；非 SQL 内容独立消费分类动作。open-object 替代宽泛 SQL 动作，删除旧 helper/folder 分支。
- 分类与刷新版本从完整作用域状态读取，保留上下文不再存动态副本。连接删除关闭所属筛选；展开、控制器重复更新保留原引用。CatalogOwners 惰性创建，移除无效参数/导入/解构。
- Kafka connection.mjs 构建时打包共享规则，防止输出相对路径逃出发布目录；没有额外发布一份无人读取的规则文件。

## 验证证据

日志位于 artifacts/tree-collapse-diagnosis/，均为受控验证。

| 项目 | 结果/日志 |
|---|---|
| 类型检查 | PASS，full-cleanup-types.log |
| 全量单元测试 | PASS，1253/1253；full-cleanup-final-tests.log |
| 工作台导航与表/列/索引/分类焦点 | PASS，full-cleanup-workspace-ui.log |
| Redis 命令草稿、DB 切换与迟到回执 | PASS，full-cleanup-redis-ui.log |
| Nacos 草稿保留与所属关闭确认 | PASS，full-cleanup-nacos-ui.log |
| MySQL/Oracle SQL 工作台 | PASS，full-cleanup-sql-ui.log |
| MySQL/Oracle/OB 结果归属、换代与回收恢复 | PASS，full-cleanup-results-ui.log |
| 模拟新增数据源完整接入 | PASS，full-cleanup-source-ui.log |
| 构建 | PASS，full-cleanup-build.log |
| 包闭包 | PASS，full-cleanup-package.log；101 文件，相对导入 PASS |

新增 connection-rules.test.mjs 覆盖 Kafka 规范化与原指纹、认证要求、CA 复用边界、旧提交适配创建/更新/失败。注册负向测试迁移至真实模块注册入口。

## 限制和未执行

- 修改前未单独运行全部特征基线；依赖已有隔离/指纹测试以及新增固定指纹断言，不能声称已有独立红灯记录。
- 快速导航拒绝、延迟注册及删除/重连交叉场景没有全部独立端到端记录；保留原有身份校验与动作清理，未以其他通过结果替代这些用例。
- 六类真实服务的新建/编辑/凭据流程和安装版 Desktop：NOT_RUN；OB 独立服务浏览器脚本本轮未执行。
- Redis 命令草稿通过不代表 Key 值未保存编辑跨连接现场验收。
- 未安装、发布、提交、升级依赖；保留无关工作区改动。
