# 兼容性证据

> 本表只记录实际执行过的验证；`NOT_RUN` 表示未验证。历史记录未写明提交号时一律写「未记录」，不做推断。最新一次为 2026-12-15 的 `0.3.0-rc.1` 冒烟；安装不做版本门禁（AGENTS.md §3），兼容结论只以本表为准。devDependencies 里的 `@deepseek-ai/dsh-*` 已整组对齐 `0.3.0-rc.1`（含 0.3.0 拆出的 `dsh-user-approval`），`typecheck` 以这套类型为准。

| DSH 版本 | Node 版本 | 界面 | 启动结果 | 验证日期 | 提交号 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| `0.1.2-rc.1`（Desktop 0.8.2） | 24.20.0 / Windows x64 | 隔离 Web profile 页面通过；真实 Desktop `NOT_RUN` | PASS（`artifacts/host/run-8C0PG9/report.json`） | 2026-09-16 | 未记录 | 正常 CLI 安装到全新隔离 profile 后，Host、Client Loader、认证路由、对话身份、打开/收起通过，无页面错误；不代表现用 Desktop 业务。 |
| `0.1.7-rc.2` | 未记录 | `NOT_RUN` | `NOT_RUN` | 未记录 | 未记录 | 仅 README 的「兼容与验收记录」汇总提到该版本，仓库内没有独立记录，按未验证处理。 |
| `0.2.0-rc.2` | 24（小版本未记录） | 一次性 Web profile 页面通过；真实 Desktop `NOT_RUN` | PASS（如 `artifacts/host/run-DSun4R/report.json`） | 2026-10-02 | 未记录 | 已安装 ASAR CLI 与一次性 Web profile 的四源安装回归通过，浏览器无 pageerror；真实 Desktop GUI 与真实模型调用仍为 `NOT_RUN`。 |
| `0.2.2-rc.2` | 未记录 | `NOT_RUN` | `NOT_RUN` | 2026-11-25 | 未记录 | 只记录宿主契约实测（`connection.admit`、cordis 4.2 显式 inject），属于对接结论，不是启动或界面验收。 |
| `0.2.2-rc.5` | 未记录 | `NOT_RUN` | `NOT_RUN` | 未记录 | 未记录 | README「本次更新」声明已适配，但仓库内没有对应的启动、界面或日期证据。 |
| `0.3.0-rc.1`（Desktop） | 22.23.2（验收脚本）／Electron ASAR runtime（宿主） | 隔离 Web profile 页面通过；真实 Desktop GUI `NOT_RUN` | PASS（`artifacts/host/run-A3TEsS/report.json`，包 `1.0.57`，devDependencies `0.3.0-rc.1`） | 2026-12-15 | `097f8fb` + 本次修复工作树 | 一次性 profile 安装后 Host、Loader、认证准入、侧栏挂载、状态与连接接口、执行列表、打开/收起全部通过，无 pageerror；真实数据库、真实模型调用与 Desktop 重启仍为 `NOT_RUN`。 |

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
