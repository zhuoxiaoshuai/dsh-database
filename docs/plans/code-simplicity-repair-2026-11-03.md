# 冗余与过度设计整改记录（2026-11-03）

## 结果与范围

按[根因总结](code-simplicity-root-causes-2026-11-03.md)的先后顺序实施，用户随后授权多 agent，按 Host 合同、客户端/缓存/依赖边界、验收基础设施拆分工作，主 agent 处理执行事实、共享规则及资源结算，最后集中复核和验收。

R1—R38 全部有实施处置。部分短重复和确有消费方的观察接口经复核保留，具体边界列在下表；这不表示机械地为 38 项各新建一个抽象。未提交、未发布，保留原工作区已有修改。

## 逐项闭环

| 原编号 | 处置 | 最终行为或保留依据 |
| --- | --- | --- |
| R1 | 修复 | 普通 HTTP、执行记录和恢复路径独立保留 batch/steps；一次派发的完整事实不再受单个请求项数量限制；只有成功前缀的异常保留未知尾部，不自动重放 |
| R2 | 退役 | 去掉 executeDml 内的旧 manual 分支；人工权限测试走真实 executeSql 分流入口，AI 写入限制保留 |
| R3 | 退役 | Explorer 仅使用 request 合同，旧 catalog/redis/source 适配退出 |
| R4 | 迁移测试 | 删除测试中的旧注册器实现；扩展合同测试调用真实 createHostModuleRegistry，模拟源 read 实际走 request |
| R5 | 合并 | editable-grid-state 共享草稿组装与空新增校验；页面保留 SQL alias 映射、归属校验及刷新；两行页面状态回调保留在原拥有者，不增加 setter 抽象 |
| R6 | 合并合同 | Host executeText 和 Runner 共用 TextExecutionRequest，Nacos 请求也使用具体对象；WorkspaceBridge 客户端合同保留，可信策略继续由 Host 构造 |
| R7 | 退役 | 删除无消费者的结构化 failure 副本和其额外分类字段；实际 category/effect/phase/resource/cleanup 合同保留 |
| R8 | 收窄门禁承诺 | 旧克隆检查明确仅覆盖具名函数和字面量；另外增加实际 esbuild 浏览器传递依赖门禁，不宣称手写扫描器覆盖所有语法 |
| R9 | 合并 | unavailable 工厂单源化，仍逐次创建新数组，不使用可变默认单例 |
| R10 | 调整拥有者 | 默认手工查询的结果、请求和恢复 effects 移到按需挂载的 DefaultManualQuery；公共 queryText、导航和知识库带入草稿留在外壳 |
| R11 | 退役并修订判断 | 删除无入口预热岛、旧参数、优先级分支和 invalidateSchema，调用方统一 warmSchema；readiness 的 tables/columnsReady 作为真实按需加载的观察接口保留，退役的预热完成字段删除 |
| R12 | 合并局部协议 | 五类缓存读取共用失败/取消/epoch/通知结算与 loading 字段写入；分页、detailScope 和各自 payload 合并保留 |
| R13 | 清理 | 清除生产未使用导入、只写变量和解构；必要参数位置保留，未消费占位改名 |
| R14 | 退役 | 删除从不读取的 pool isFatal 选项及通用助手；真实各源 recovery 决策保留 |
| R15 | 退役 | 12 个旧便利出口删除，测试改用真实生产算法和注册器；最终全仓复查无旧出口引用 |
| R16 | 移动职责 | memoryPasswordProtector 和 Oracle 验收矩阵归公共 test/helpers，生产源文件不再导出它们，验收脚本继续共用 |
| R17 | 退役 | 旧 SharedQuery 控制包装、restoreRemembered 及 SessionManager 假入口退出；测试改为实际控制、显式登录和真实网络失败路径 |
| R18 | 清理 | 删除未读取的 TreePaneActions、listConnections、requiresServiceOrSid 和 Nacos loaded 槽；本地动作和对象存在标记语义保留 |
| R19 | 缩窄能力要求 | Registry 按已有 capability 校验 DML/DDL 方法；删除无消费者 config 别名和 OB DDL 抛错桩；OB JDBC 驱动实际调用的 config 保留 |
| R20 | 合并局部结算 | ConnectionService 的 permit 结果/异常清理共用结算点；Worker 原生清理等待共用窄助手；两层资源寿命仍独立 |
| R21 | 修正依赖归属 | 纯值、主键、Oracle 类型/时间规则归 shared；Host 保留 Buffer/会话/fetch；构建单份复制并映射 shared 运行时；浏览器实际闭包无 Host 模块 |
| R22 | 清理 | 删除 4 组相同 CSS 规则的较早副本，同步生成样式；动态生成类保留 |
| R23 | 清理依赖 | 删除两个无消费者 devDependency，精确维护 lock；SDK peer 和隐式类型保留；干净重装未执行 |
| R24 | 合并并限定范围 | 8 个纯静态验收服务共享；涉及实际 Host 注入、不同 fallback 或视觉矩阵的另外 3 个场景保留独立 handler，避免助手参数膨胀 |
| R25 | 合并 | 5 个安装验收入口共用带 page/sessionId 的实际认证 HTTP 包装 |
| R26 | 合并 | 5 个生命周期验收共用带期限和失败说明的条件等待，保持实际条件断言 |
| R27 | 合并 | 两处 freePort 使用同一个 TCP 助手，容器/TLS 生命周期独立 |
| R28 | 合并 | 两个知识库验收脚本的编辑/执行/保存动作归已有知识夹具，场景分别保留 |
| R29 | 清理 | 清理脚本/测试未使用导入及绑定，回调前置占位不移位；冻结后额外语义扫描未使用候选为 0 |
| R30 | 合并 | Oracle 可见 WITH 遍历单源化，授权与模板解析分别传入自己的标识符规范化函数 |
| R31 | 合并同一政策 | 外层请求字节预算、SQL 目录最大偏移、Kafka 页游标上限和同一次知识回执恢复期限单源定义；各层校验仍保留 |
| R32 | 合并 | preview/standalone 共用窄 HTTP handler；认证、临时/持久化目录和关闭仍由入口负责；preview 执行记录与连接共用临时目录并释放 |
| R33 | 修复验证缺口 | 模拟源 read 改用 request，注册/调用回归实际执行该实现 |
| R34 | 修复 | 维护能力分析复用方言区域扫描；MySQL # 注释不再被当成 JOIN；后续权威 parser 和维护限制保留 |
| R35 | 修复 | 执行记录全文由身份全文派生，最近运行优先匹配权威身份；人工长文档执行选区及重载后的最近运行均有回归 |
| R36 | 修复测试等待 | 受理 Gate 同时观察请求失败出口，绑定用例 deadline，失败不再无限阻塞串行套件 |
| R37 | 修正类型 | fingerprint/AI 授权按实际输入结构声明，移除内部 never 强转；未知 HTTP 输入继续独立校验 |
| R38 | 清理 | 删除 5 个全仓无引用类型，不删除真实 queryTabs 持久化数据 |

## 实施中的修正与反思

1. **回执不能只修一层。** 第一批同时修改普通 HTTP 输出、执行记录保存和客户端投影；真实 Runner/Store/传输回归验证每条路径只派发一次，前缀成功和总体 unknown 可以同时存在。
2. **结果截断与执行事实缺失要分开。** 初步实现曾考虑用 truncated 推断未知尾部，复核后撤回；成功查询的结果行截断不改变执行成功。异常只带成功前缀时才补未知部分，并新增两种情况的独立回归。
3. **先找消费者再删。** readiness 中实际观察按需字段的部分、OB JDBC 真正消费的 config、公共 queryText 继续保留；不按“只用于测试”或名称一概删除。
4. **同数值不等于同政策。** Kafka 编辑器文档、AI 文档和单命令的 512×1024 上限保留不同语义；字符/字节、不同操作 deadline 同理。R31 只合并已确认同一政策的定义。
5. **状态清理不能提前解除执行互斥。** 带入新草稿只清展示，不提前清 busy，避免同一目标第二次派发；页面拥有者、资源 epoch、未知写冻结继续保留。
6. **源码成功不等于可交付。** 共享纯模块迁移后同步修构建映射和 package 清单，避免 Worker 原样复制后找不到 shared，也避免内联出多份 Provider/资源单例。
7. **全量回归验证迁移闭环。** 首轮合并全量发现若干 JS 测试仍调用旧合同及一个旧 Redis 导出；已迁移，并额外用全仓 AST/符号搜索复查遗漏，再冻结重跑。知识库旧 KNOWN_LIMITATION 断言也已改为完整三事实的实际验收。

## 验证证据

受控验证不替代真实服务及安装验收。所有证据位于 `artifacts/code-simplicity-review-2026-11-03/`，新增浏览器结果位于 `artifacts/ui/`。

| 检查 | 状态 | 证据 |
| --- | --- | --- |
| 冻结后 Host/Client typecheck | PASS | repair-frozen-typecheck.log |
| 完整构建 | PASS | repair-final-build.log |
| 发布包相对导入闭包 | PASS，116 文件 | repair-final-package.log；3 个打包契约测试通过 |
| 全量受控回归 | PASS，1,327/1,327，0 fail/cancel/skip，约 172.4 秒 | repair-final-tests-confirmed.log；沙箱外本机受控测试 |
| 浏览器传递依赖 | PASS | test/client-dependency-boundary.test.mjs：0 个 Host 模块，无 NLS 初始化文本 |
| 知识库相邻操作 UI | PASS | knowledge-execution-adjacent/result.json，18 条证据，pageErrors=[] |
| 知识库终态保留 UI | PASS | knowledge-terminal-retention/result.json，72 条证据，pageErrors=[] |
| SQL 工作区 UI | PASS | repair-sql-workspace-ui.log，实际模块/挂载＋受控 Worker/bridge，MySQL/Oracle |
| 网格未知写 UI | PASS | repair-grid-unknown-ui.log，两种实际网格页均无重放、未知草稿冻结 |
| JS 额外 noUnused 语义扫描 | PASS，0 项 | artifacts/support-unused-final-frozen.json |
| 干净依赖重装、真实六源、安装版 DSH、真实网络故障矩阵 | NOT_RUN | 本轮未执行，不由上述受控结果推断 |

完整清理没有把六源实现合成通用驱动，也没有新建执行管理器、通用缓存框架或资源生命周期框架。各源权限与驱动语义继续由原拥有者负责。
