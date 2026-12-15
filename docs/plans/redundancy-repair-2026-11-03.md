# 冗余修复实施结果（2026-11-03）

## 范围与执行

以当前工作区为基线，由主 Agent 与三个子 Agent 分两轮实施，再交叉审查。保留既有未提交改动；没有提交、安装到用户环境或发布。原审计证据见 `artifacts/redundancy-review/report.md`，本轮日志集中于 `artifacts/redundancy-implementation/`。

保留现有单包、三个公开导出、启动方式、六数据源、宿主审批与未知结果规则。根目录开发依赖统一使用 npm，宿主 profile 的 pnpm 配置仍保留。

## R1—R11 处置

| 项目 | 结果 |
| --- | --- |
| R1 公共夹具 | 四份知识库脚本接入已有公共环境；浏览器启动集中到公共助手，默认 Chromium，支持 channel/可执行文件覆盖；保留独立场景 |
| R2 Oracle 初始化 | 新增共享 `.mjs` 解析入口，无缓存；保留授权/经验提取异常策略和标识符处理差异 |
| R3 业务规则 | SQL 长度、知识标签、工具展示及 Kafka 默认读取截止单源化；保留 trim/fallback 和独立结果预算 |
| R4 旧表结构 | 删除无调用组件子树，保留两个活跃格式化导出 |
| R5 旧辅助入口 | 退役仅测试调用的生产辅助入口；造数和连接等待辅助移至测试/脚本目录；兼容迁移保留 |
| R6 retry 钩子 | 删除无运行时调用的契约；以真实连接池/驱动及 Worker 派发计数测试验证不重放 |
| R7 未使用声明 | Host/Client 诊断清零；类型检查正式启用 noUnusedLocals/noUnusedParameters；保留必要的类型再导出与兼容出口 |
| R8 样式 | 删除 60 个死类对应的 131 个选择器分支，减少 12,163 字节；保留动态类及混合有效分支，同步派生样式 |
| R9 打包重复 | Host/serve 单图 ESM splitting，chunk 位于 lib 根目录；插件注入真实 defineTool，standalone 无运行时 SDK 依赖；闭包覆盖裸 import、from、动态 import 的 .js/.mjs |
| R10 包装文件 | 删除四个仅调用工厂的文件，注册内联到各 source module |
| R11 锁文件 | 删除过时根 pnpm 锁定配置，README 使用 npm ci；未升级依赖，未重写已有 package-lock |

## 验证

- 完整 `npm run check`：类型检查、1319/1319 单测和构建通过。日志 `final-check.log`。
- 构建后包闭包通过；单测不依赖预先构建的 lib，实际 chunk 断言在构建后执行。
- `npm pack --dry-run --ignore-scripts --json --cache .npm-cache`：106 文件，压缩 3,962,166 字节，展开 8,121,092 字节。见 `pack-manifest.json`。
- 插件 UI 的 288 组六源/状态/宽度/主题矩阵通过，pageErrors 为空；公共组件、主题、布局和复制通过。
- 知识库异步 63 个场景、并发、AI 首次授权通过；source-module 模拟第七源在隔离构建中明确授权范围并验证一次审批复用，生产 gate 未改。
- SQL 工作台 MySQL/Oracle 场景通过。旧夹具按分句推断的回执改为原生整脚本回执，验证未知不自动重放、用户主动整脚本重跑、未派发失败显式重试；可信部分成功预览仍有检查。日志 `agent-b-sql-workspace.log`。
- Redis 读取、取消未知、派发次数、接管归还和双连接草稿隔离通过；详情状态的标签与发起者子文本分开断言。日志 `final-redis-read.log`。
- 当前 lib 与当前生产依赖归档在仓库外系统临时目录验收通过：依赖隔离、无 DSH SDK、页面/精确资源、cookie 鉴权、跨域拒绝、优雅关闭及监听端口关闭。见 `standalone-runtime/result.json`。未使用旧 EXE 作为本轮通过依据。
- 知识库执行、所有权、命令所有权、相邻执行与终态保留：两个最终 npm 入口 exit 0，196 个行为场景通过，pageErrors 均为空。日志 `final-knowledge-execution.log`、`final-knowledge-owner.log`；重复触发的 18 条既有 partial 展示限制单独记录，不计入通过案例。
- 共享夹具最终版本再次复跑异步保存 63 个场景通过，pageErrors 为空，见 `final-knowledge-async.log`。最新验证索引为 `final-results.json`；首次失败日志和旧索引保留，不能据旧失败索引推断当前结果。

## 产物体积

同一工作区构建前基线与最终构建的 index/serve 加共享 chunk 对比：

| 指标 | 原两个入口合计 | 最终两个入口及共享 chunk | 减少 |
| --- | ---: | ---: | ---: |
| 原始字节 | 1,456,084 | 735,165 | 720,919（约 49.5%） |
| 分文件 gzip 合计 | 349,110 | 177,293 | 171,817（约 49.2%） |

gzip 数字是上述服务文件分别压缩的合计，不是整个 npm tarball 节省比例。完整记录见 `final-size.json`。

## 审查修正与边界

- 交叉审查补齐四个验收脚本的 defineTool 注入，并将依赖实际 lib 的断言移到构建后，避免干净检出失败。
- 部分旧 UI 使用已退役样式类定位按钮；改为精确语义定位，未修改产品。
- 沙箱内系统临时目录/本机传输/浏览器环境导致过 EPERM、停滞或启动失败。完整检查与浏览器回归在沙箱外使用隔离临时目录运行；历史失败日志保留，最终通过日志单独标识。
- 真实 MySQL、Oracle Thin/Thick、OceanBase、Redis、Kafka、Nacos、安装版 DSH 原生审批及实际内网恢复均为 NOT_RUN。受控夹具通过不代表这些环境通过。
- 历史报告保留为历史证据；当前结果以本文及本轮日志为准，不沿用“66 个类全部可删除”等旧判断。

### 未关闭：知识库原生整脚本的部分回执展示

受控验收确认一个既有产品缺陷：客户端按一次整脚本建立一个请求步骤，但收到三条部分执行事实时，`sqlBatchReceiptSteps` 的单步投影只映射首条成功事实；`KnowledgeExecutionSnapshotView` 不展示 snapshot.status，页面可能显示“1/1 成功”，尽管内部 snapshot.status 为 unknown。

本轮冗余修复没有改动这两处产品逻辑，没有通过强行点击、伪造成功或删除原始回执来掩盖问题。验收保留原始三条回执、已确认 affectedRows=1、内部 unknown 和单次派发检查；这些通过不能证明上述页面展示已正确。该展示缺陷应单独修复，并补充“部分成功但整体 unknown 时页面绝不能显示整体成功”的产品回归。

当前证据位置：`src/shared/sql-receipts.ts:18-21` 的 selected.map、`src/client/sql/use-sql-knowledge.tsx:336,359` 的整体 unknown 与单步批次构造、`src/client/workspace/knowledge/execution-snapshot.tsx:6-7` 的内容投影。最终六份知识库脚本合计 259 个行为场景通过，18 条同一缺陷的重复触发明确标记 KNOWN_LIMITATION；详情与可见文本证据见 `agent-a-knowledge-final.md`。
