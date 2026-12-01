# 桌面端插件独立窗口：方案分析与定稿（2026-11-20）

## 1. 需求与结论

需求：DSH 桌面端把整个数据库工作台以「类似新窗口」的形式打开。

**定稿结论：采用方案 A——保持现有系统浏览器出口，零代码改动。**

理由：

1. **能力已上线**：现有出口（`openWorkbenchWindow` → 系统浏览器兜底）已完整覆盖需求——Desktop 点击后在系统浏览器打开完整工作台，连接与登录态与侧边栏完全共享，关闭页签无需清理。
2. **宿主同步成本是决定因素**：方案 B 必须修改 deepseek-harness 桌面壳（他人维护的仓库）。即使改动控制在约 15 行 + 新增文件，后续每次同步上游都要维护这份差异；本机打包链还要求 VS C++ 工具链等前置，验证成本不成比例。
3. **方案 A 无任何回归风险**：不触碰任何一行代码，测试、构建、发布全部维持现状。

方案 B 已完成完整可行性验证（设计、单测、真实 Electron 冒烟全部通过），作为**已验证的演进路线**存档于本文第 7 节；未来若宿主官方采纳该能力，可按存档内容直接实施。

## 2. 现状链路（方案 A 的实现）

| 层 | 事实 | 位置 |
| --- | --- | --- |
| 插件出口 | 先 `window.open`，未拿到窗口或未收到就绪回执则退回宿主路由 | `src/client/workspace/shell/browser-window.ts:21-26` |
| 就绪回执 | 窗口页加载后经 BroadcastChannel 广播 `ready` | `browser-window.ts:19,36-49`、`preview/index.tsx:12` |
| 兜底 | 宿主签发一次性 token（8 小时有效期），`rundll32`/`open`/`xdg-open` 拉起系统浏览器 | `src/host/register.ts:51-59,163-172` |
| 页面 | `/plugins/database/window` 渲染完整 `DatabaseWorkspace`，共享 Host 单例连接服务 | `src/host/connection-service.ts:224-250` |
| 桌面壳 | 主窗口 `setWindowOpenHandler` 全局 deny，http(s) 交给系统浏览器 | 宿主 `apps/desktop/src/main.ts:298-301` |

浏览器版 DSH：同源 `window.open` 新页签，带会话 cookie，出口相同。

## 3. 承载方案对比

| 方案 | 隔离性 | 性能 | 通信开销 | 生命周期 | 用户体验 | 跨平台 |
| --- | --- | --- | --- | --- | --- | --- |
| **A. 系统浏览器（定稿）** | 最高（完全脱离） | 无壳内开销 | 同源 HTTP，零改造 | 不可管理，不随应用退出 | 割裂：无主题联动、任务栏不分组 | 一致 |
| B. 主进程受控 BrowserWindow | 高：sandbox、contextIsolation、无 preload、同源白名单 | 受 Chromium 站点进程模型管理；同源可能复用进程，关闭即回收 | 复用同源 HTTP bridge，零新增协议 | 主进程统一管理，随应用退出回收 | 真窗口，可最小化/分屏/拖出 | Electron 44 全平台一致 |
| C. WebContentsView 内嵌 | 高（宿主 `DesktopPlatformView` 先例） | 复用主窗口，开销最低 | 同源 HTTP | 随主窗口 | 不是窗口，无法拖出 | 一致 |
| D. webview 租约 | 高（宿主 `DesktopBrowserGuests` 先例） | 一般 | 租约 IPC 额外复杂度 | 租约制，面向外部站点 | 设计目标不符 | 一致 |
| E. 多进程渲染 | Host 已是独立 Node 进程 | — | — | 已具备 | 非承载形态 | — |

方案 A 的「隔离性最高」与「生命周期不可管理」是同一枚硬币的两面：完全脱离应用进程意味着没有崩溃联动，也没有主题、退出与焦点管理。

## 4. 判定标准与 A/B 权衡

1. **窗口管理**：A 无法管理（浏览器进程独立）；B 壳统一创建回收。B 胜。
2. **资源加载**：两者均复用宿主 HTTP 与现有页面路由，零新增产物。平。
3. **通信**：两者均复用同源 HTTP bridge，零新增协议。平。
4. **状态保持**：状态在 Host 单例，承载方式只影响渲染层，关窗零迁移。平。
5. **安全隔离**：A 最高（完全脱离）；B 高（沙箱 + 白名单）。A 略胜。
6. **跨平台一致**：两者均一致。平。
7. **改动与维护成本**：A 零改动；B 需改宿主并长期跟上游同步。**A 完胜，此项为定稿的决定因素。**

技术维度 B 只在窗口管理上占优；集成与维护维度 A 占绝对优势。需求本身（把工作台搬出侧边栏）A 已满足，B 的增益属于体验增强而非功能缺失。

## 5. 方案 A 的边界（现状已知限制）

- 系统浏览器窗口不随 DSH 退出而关闭，无任务栏分组、无主题联动。
- 一次性 token 8 小时过期（`WINDOW_TOKEN_TTL_MS`，`src/host/register.ts:36`），过期后需回 DSH 重新点「在浏览器打开」。
- 浏览器无 DSH 会话 cookie，靠 token 委托工作台权限；写操作仍受环境（SIT/UAT/PVT）与账号权限约束，安全语义不变。

## 6. 本轮实施与回退记录

按方案 B 完整实施并验证后回退：

| 项 | 结果 |
| --- | --- |
| 宿主壳机制（`plugin-window.ts` + `main.ts` 约 13 行接线） | 已实现并回退 |
| 宿主单测 | 7/7 通过 |
| 通用客户端包 `@deepseek-ai/dsh-client-plugin-window` | 已实现并回退；单测 6/6 通过 |
| 三方类型检查 + 插件构建 | 通过 |
| 真实 Electron 44 冒烟（开窗/登记/BroadcastChannel 回执/退出回收） | 4/4 通过 |
| 安装包 | 未出：本机缺 VS C++ 工具链，打包预检 `vswhere ENOENT` 未通过 |

回退原因：宿主仓库为他人维护，方案 B 的长期同步与发布成本（含本机打包工具链前置）超过体验增益；按用户决策回到方案 A。

## 7. 方案 B 存档（已验证的演进路线）

未来宿主官方支持插件原生窗口时，按以下设计实施（全部已验证）：

- **机制**：主进程 `setWindowOpenHandler` 对「`dsh-app:` 协议 + 与发起页同 origin + 路径以 `/plugins/` 开头」的 URL 返回 `allow` + 安全模板 `overrideBrowserWindowOptions`（sandbox/contextIsolation/无 preload/webviewTag:false），并在 `did-create-window` 登记；同源 `/plugins/` 导航白名单，子弹窗 deny + http(s) 走 `shell.openExternal`；`will-quit` 统一回收。纯 URL 契约、零插件知识，任意插件自动受益。
- **关键坑**：不能用 `deny` + 主进程手动建窗——`window.open` 返回 `null` 会触发插件现有兜底逻辑，弹出第二份系统浏览器。必须 `allow` 让渲染层拿到有效 WindowProxy，BroadcastChannel 握手才能成立（Electron 文档确认子窗口默认不继承 preload，`about:blank` 已被路径白名单排除）。
- **集成包**：`openPluginWindow` / `announcePluginWindowReady` / `pluginWindowChannel`，新插件依赖即可接入。
- **验证基线**：13 项单测 + Electron 44 实机冒烟 4/4（开窗、登记、跨窗口握手、退出回收）。

## 8. 边界与 NOT_RUN

- 方案 A 现状为已上线能力，本轮回退后无代码变更，无新增验收项。
- 第 7 节方案 B 的验证证据产生于回退前的实施快照；宿主仓库已恢复原状（`git status` 干净）。
- Desktop 实机完整验收（系统浏览器出口的端到端行为）沿用既有验收记录口径，本轮未重复执行（NOT_RUN）。
