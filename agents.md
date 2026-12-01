# AGENTS.md — dsh-database 开发约定

本插件（dsh-database）运行在 DeepSeek Harness（dsh）宿主上。本文件沉淀与宿主对接的固定写法与升级约定，改宿主对接层（`src/host*`、`src/index.ts`、`package.json` 的 `dsh`/`engines` 字段）前先读这里。目标基线：**dsh >= 0.2.2-rc.2，只兼容 2.x**（2026-11-25 定）。

**任何代码评审、冗余审计、架构审查及评审后的修复，先读 [docs/code-review-charter.md](docs/code-review-charter.md)。** 评审默认只读，报告不自动授权重构、删除或提交；不得混淆缺陷修复、行为保持重构、冗余清理和架构改造。

## 1. 路由 handler 统一签名：认证身份收 peer，不自己查

- 所有 `ctx.webServer.register` 的 handler 一律 `(req, res, peer)`；`registerUpgrade` 一律 `(req, socket, head, peer)`。
- 认证由 webServer 统一准入（0.2.2-rc.2 起，路由默认 `auth: 'required'`），未认证请求进不了 handler，宿主直接回 401/503。
- **禁止**在 handler 里调用 `ctx.connection.requestRejection(req)`——该方法已在 0.2.2-rc.2 从宿主删除（连同 `authorizeIndex`、`authenticatedUrl`、`peer(id)`、`admitConnection`），调用即 TypeError，被 webServer dispatch catch 吞掉后表现为**统一 400 空 body**（现象：前端面板能开、所有数据接口死）。需要主动判断请求来源时用 `ctx.connection.admit(request)`，返回 `PeerAdmission = { peer } | { rejection: 401 | 403 | 503 }`。
- 依据：官方 `docs/upgrade-guide/v0.2.2-rc.2/connection-page-peer`（deepseek-harness 仓库）。
- **cordis 4.2 起嵌套服务属性访问也要求显式 inject**：只声明 `inject: ['connection']` 时访问 `ctx.connection.authentication` 会 throw `cannot get property "connection.authentication" without inject`（被 handler 的 try/catch 吞掉后表现为静默 401，极难排查）。需要访问嵌套服务时把路径写全（官方 authentication-token 插件同款：`['connection', 'connection.authentication', ...]`）。**实测（2026-11-25 diag2）：哪怕 handler 只调 `ctx.connection.admit(...)`（一层、不碰嵌套属性），inject 漏了 `connection.authentication` 也会连带 throw**——宿主的 internal/get resolver 解析 `ctx.connection` 时用发起方 ctx 连带要求子服务声明，缺了就 throw。所以凡声明 `'connection'` 的插件，一律连带声明 `'connection.authentication'`。
- **诊断方法**：401 响应的 `detail` 字段带 `admit-throw:<msg> @ <堆栈首行>`（见 `windowAuth` catch），堆栈首行指向 cordis getter 的 `Object.get` 即说明是宿主 resolver 连带解析 throw，而非 admit 本身的业务失败。（2026-11-25 实锤）

## 2. auth 策略按调用方声明

| 路由 | auth | 原因 |
| --- | --- | --- |
| 面板数据接口（`/plugins/database/connections` 等） | 不写（默认 required） | 只被已登录的宿主页面同源调用 |
| 宿主页面调用的动作接口（`window-open` 等） | 不写（默认 required） | 调用方带 DSH 会话 |
| 系统浏览器可达的路由（`window`、`window-return`） | `'anonymous'` | 系统浏览器没有 DSH 登录态；handler 内自行判断：`ctx.connection.admit(request)`（DSH 会话）优先，其次校验自签一次性 window token，两者皆无 → 按原语义回 401/403 |

匿名路由的 handler 必须自己完成准入判断，不得因声明 anonymous 而裸奔。

匿名路由内验 DSH 会话的固定写法（实测结论，2026-11-25）：

- 用 **`ctx.connection.admit(request)`**（官方对外推荐准入入口，来源 fence + 凭据验证），判定 `'rejection' in admission ? 拒 : 放行`。
- **不要**用 `ctx.connection.authentication.authenticate(facts)` 裸调——350/351 两版实测恒 401（不带来源信任上下文，token provider 不放行）。
- `request` 按 `ConnectionTrustRequest` 形状构造：`{ headers: req.headers, method: req.method, url: new URL(req.url ?? '/', 'http://x').href, socket: req.socket }`。url 的 origin 用占位符 `http://x` 即可（宿主 webServer dispatch 内部就是 `new URL(req.url, 'http://x')`），真实 authority 由 `headers.host` 承载，不要自己拼真实 origin。
- `admit` 失败形态判别：`{ rejection: 403 }` = 来源不信任（Host fence）；`{ rejection: 401 }` = 无有效凭据；`{ rejection: 503 }` = 认证服务不可用。

## 3. engines.dsh 兼容声明

`package.json` 的 `engines` 必须带 `dsh` 范围（当前 `">=0.2.2-rc.2 <0.3.0"`）。宿主规则：**engines.dsh 一旦声明就独自决定兼容性，peerDependencies 不再参与**；匹配用 semver `includePrerelease: true`。**engines.node 统一为 `">=24"`**，与当前 DSH 0.2.x 插件验收基线一致，不保留 0.1.x 或 Node 20 兼容分支。改动 engines 后用 `dsh --profile <名> --dump-config` 验证组合树无 skip。

## 4. 宿主对接层的验证方式

- 宿主契约以类型为准：`node_modules/@deepseek-ai/*` 的 `lib/types/**/*.d.ts`，跨版本排查用 `npm pack <pkg>@<ver>` 解包对比，不猜。
- 端到端复现走隔离 profile（`~/.dsh/profiles/probe`，web 模板 + 本插件 tgz），Playwright 打开页面断言数据接口状态码；**404 = 路由没注册（插件没启动），400 空 body = handler 内抛异常，401/503 = 认证层拒绝**——三个状态码是定位的第一判据。
- 桌面端（Electron）改完由用户重装 tgz 做最终确认。

## 5. 其他既有约定（沿用）

- 变更说明写 `docs/`，先方案后实施；测试代码先行于业务修改。
- 宿主包为 devDependencies（运行时由宿主提供），`lib/` 是构建产物（gitignore），交付用 `npm pack` 的 tgz。
- 删除冗余：改完宿主对接层后，检查旧 API 残留为零（全文搜被删方法名），临时探针/profile/下载物用完即删。
