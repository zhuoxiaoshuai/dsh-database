# 兼容性证据

> 本表只记录实际执行过的验证。`NOT_RUN` 表示未验证，历史提交号缺失时记为「未记录」。最近一次通过的隔离宿主验收为 2026-12-24 的 `0.3.0-rc.4`，对应插件 `1.0.134`（含原生 composer 复用、助手会话恢复、预设/入口隔离与外部插件输入条入口隐藏断言）。安装规则见 AGENTS.md §3，兼容结论以本表为准。`typecheck` 使用 devDependencies 中的 DSH 类型。

| DSH 版本 | Node 版本 | 界面 | 启动结果 | 验证日期 | 提交号 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| `0.1.2-rc.1`（Desktop 0.8.2） | 24.20.0 / Windows x64 | 隔离 Web profile 页面通过；真实 Desktop `NOT_RUN` | PASS（`artifacts/host/run-8C0PG9/report.json`） | 2026-09-16 | 未记录 | 正常 CLI 安装到全新隔离 profile 后，Host、Client Loader、认证路由、对话身份、打开/收起通过，无页面错误；不代表现用 Desktop 业务。 |
| `0.1.7-rc.2` | 未记录 | `NOT_RUN` | `NOT_RUN` | 未记录 | 未记录 | 仅 README 的「兼容与验收记录」汇总提到该版本，仓库内没有独立记录，按未验证处理。 |
| `0.2.0-rc.2` | 24（小版本未记录） | 一次性 Web profile 页面通过；真实 Desktop `NOT_RUN` | PASS（如 `artifacts/host/run-DSun4R/report.json`） | 2026-10-02 | 未记录 | 已安装 ASAR CLI 与一次性 Web profile 的四源安装回归通过，浏览器无 pageerror；真实 Desktop GUI 与真实模型调用仍为 `NOT_RUN`。 |
| `0.2.2-rc.2` | 未记录 | `NOT_RUN` | `NOT_RUN` | 2026-11-25 | 未记录 | 只记录宿主契约实测（`connection.admit`、cordis 4.2 显式 inject），属于对接结论，不是启动或界面验收。 |
| `0.2.2-rc.5` | 未记录 | `NOT_RUN` | `NOT_RUN` | 未记录 | 未记录 | README「本次更新」声明已适配，但仓库内没有对应的启动、界面或日期证据。 |
| `0.3.0-rc.1`（Desktop） | 22.23.2（验收脚本）／Electron ASAR runtime（宿主） | 隔离 Web profile 页面通过；真实 Desktop GUI `NOT_RUN` | PASS（`artifacts/host/run-A3TEsS/report.json`，包 `1.0.57`，devDependencies `0.3.0-rc.1`） | 2026-12-15 | `097f8fb` + 本次修复工作树 | 一次性 profile 安装后 Host、Loader、认证准入、侧栏挂载、状态与连接接口、执行列表、打开/收起全部通过，无 pageerror；真实数据库、真实模型调用与 Desktop 重启仍为 `NOT_RUN`。 |
| `0.3.0-rc.4`（Desktop ASAR） | 24.20.0（验收脚本）／Electron ASAR runtime（宿主） | 隔离 Web profile，真实 Desktop GUI `NOT_RUN` | FAIL（运行 `run-tvY0Hl`，包 `1.0.103`） | 2026-12-21 | `b74c3a1` + `1.0.103` 工作树 | CLI 安装与未认证请求拒绝通过。「新会话」被宿主遮罩拦住，侧栏及登录后接口未完成。真实模型与 Desktop 重启为 `NOT_RUN`。 |
| `0.3.0-rc.4`（Desktop ASAR） | 24.20.0（验收脚本）／Electron ASAR runtime（宿主） | 隔离 Web profile，真实 Desktop GUI `NOT_RUN` | PASS（`artifacts/host/run-OUXiBl/report.json`，包 `1.0.104`） | 2026-12-21 | `b74c3a1` + `1.0.104` 工作树 | CLI 安装、Host 与 Client 加载、未认证及无效请求拒绝、真实会话的状态／连接／执行记录接口和面板挂载通过，无页面错误。安装环境数据库、真实模型及 Desktop 重启为 `NOT_RUN`。 |
| `0.3.0-rc.4`（Desktop ASAR） | 24.20.0（验收脚本）／Electron ASAR runtime（宿主） | 隔离 Web profile，真实 Desktop GUI `NOT_RUN` | PASS（`artifacts/host/run-VeUBPE/report.json`，包 `1.0.132`） | 2026-12-23 | 未提交工作树 | CLI 安装、Host/Client 加载、未认证与无效请求拒绝、状态／连接／执行记录接口通过；新增真实浏览器创建数据库助手 side 会话（动态注册 `database-chat` preset + 会话级工具白名单/记忆上下文）与助手记忆接口通过，无页面错误。真实模型、真实数据库与 Desktop 重启为 `NOT_RUN`。 |
| `0.3.0-rc.4`（Desktop ASAR） | 24.20.0（验收脚本）／Electron ASAR runtime（宿主） | 隔离 Web profile，真实 Desktop GUI `NOT_RUN` | PASS（`artifacts/host/run-RHeXoY/report.json`，包 `1.0.133`） | 2026-12-24 | 未提交工作树 | CLI 安装、Host/Client 加载、未认证与无效请求拒绝、状态／连接／执行记录接口通过；新增助手面板原生 composer 验收：宿主原生 `contenteditable` 输入条（附件/指令、访问模式、模型、发送按钮齐全，插件占位文案生效），无自绘输入条/队列/模型控件、无 preset 切换控件、无「数据库」入口按钮；回车后焦点留在原生编辑器；刷新后从 `localStorage` 恢复上次 side 会话；无页面错误。真实模型、真实数据库与 Desktop 重启为 `NOT_RUN`。 |
| `0.3.0-rc.4`（Desktop ASAR） | 24.20.0（验收脚本）／Electron ASAR runtime（宿主） | 隔离 Web profile，真实 Desktop GUI `NOT_RUN` | PASS（`artifacts/host/run-jzoIK7/report.json`，包 `1.0.134`） | 2026-12-24 | 未提交工作树 | 在 `1.0.133` 验收项基础上新增助手面板输入条外来入口隔离断言：向 `conversation.input.left/right` 注入模拟外部插件的 `[data-slot-item]` 时，助手面板内计算样式为 `display: none`，面板外主会话不受影响；宿主原生 composer、焦点保持、会话恢复、工具白名单与记忆隔离全部通过，无页面错误。真实模型、真实数据库与 Desktop 重启为 `NOT_RUN`。 |

## 证据来源

- `docs/M0实施记录.md`：`0.1.2-rc.1`、Desktop 0.8.2、Node 24.20.0 与隔离 profile 安装记录。
- `docs/data-source-foundation-progress.md`：`0.2.0-rc.2` 的安装回归与 `artifacts/host/run-DSun4R` 等报告。
- `AGENTS.md`：`0.2.2-rc.2` 的宿主契约基线与 2026-11-25 实测结论。
- `README.zh.md`、`README.md`：「兼容与验收记录」与「本次更新」中的版本叙述。

## 未验证项

- 真实 Desktop GUI 启动（`0.3.0-rc.1` 已用一次性 Web profile 验证 Host 与侧栏，Desktop 窗口本身 `NOT_RUN`）。
- 真实模型端到端调用（工具调用、回执、结果归属）：`NOT_RUN`。
- 各数据源的真实实例覆盖边界见 [真实环境验证矩阵](verification-matrix.md)，不与本表的 DSH 兼容性混用。

新增记录时请补全日期与实际提交号；没有执行过的项保持 `NOT_RUN`，不要留空。
