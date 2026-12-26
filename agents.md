# AGENTS.md — dsh-database 开发约定

本插件（dsh-database）运行在 DeepSeek Harness（dsh）宿主上。本文件沉淀与宿主对接的固定写法与升级约定，改宿主对接层（`src/host*`、`src/index.ts`、`package.json` 的 `dsh`/`engines` 字段）前先读这里。目标基线：**dsh 0.2.2-rc.2 起的 2.x 与 0.3.x**，当前已实测启动 **0.3.0-rc.1**（2026-12-15）；安装不做版本门禁，见 §3。

**任何代码评审、冗余审计、架构审查及评审后的修复，先读 [docs/code-review-charter.md](docs/code-review-charter.md)。** 评审默认只读，报告不自动授权重构、删除或提交；不得混淆缺陷修复、行为保持重构、冗余清理和架构改造。

**新增/修改测试或新增功能落地测试前，先读 [docs/testing-strategy.md](docs/testing-strategy.md)。** 五层目录、命名、禁止事项（源码文本断言 / 私有运行时 / 直接改 env）、共享辅助 `test/support/*` 与 `test-organization` 守卫都是强制项，违反视为该次改动未完成。

## 0. 连接弹窗硬规范（必读，改 UI 前先读）

「新建/编辑连接」弹窗 = `src/client/workspace/connection/*` + `src/client/kafka/connection-fields.tsx` + `src/client/data-sources/oceanbase-*.tsx`。完整口径见 **[docs/connection-form-spec.md](docs/connection-form-spec.md)**，以下六条是用户裁决、不可回退：

| # | 规范 | 落地 |
| --- | --- | --- |
| 1 | 导入命令置顶 | 标题下通栏命令带（`DialogFrame.band`）**平铺无标签、无输入框/方框，仅保留底部分割线（聚焦只亮底线 2px）**；占位提示固定 `导入命令，例如 <example>`，输入起点距弹窗左缘 17px；默认两行（36px）随输入向下自增、最多 6 行（108px），超出内部滚动 + `解析填入`；第二行常驻 18px 状态槽不撑高；不进「高级设置」；设计基准 `design/mockup-2026-12-22/import-command-flat.html` |
| 2 | 必填优先 | 字段区不再标 `· 必填`，只给可选字段标 `· 可选` 且排在必填之后；端点行第三列固定放定位字段（库/租户/命名空间等），**标可选也要和地址并排**，不许省掉这一列；权限下拉用短标签，完整后果放 `?` |
| 3 | 顶边固定 | 弹窗顶部对齐（桌面舞台上边距 22px）、`max-height: 100%` 相对所属工作台；展开高级设置、命令自增、解析状态切换只向下延伸，正文唯一滚动区内部滚动，**不许跳** |
| 4 | 12 列 span 唯一列模型 | 只用 `span N`；**禁止 `calc` / 像素列宽 / 靠选择器特异性抢列**；身份字段必须包在 `.db-form-credentials` 里；端点行永远是 `6 / 2 / 4` 三列，禁止「两栏变体」；标签行固定 18px，保证同一行两个字段的控件顶边对齐；弹窗宽 `min(600px, 100%)` 相对所属工作台舞台，不越出插件栏 |
| 5 | 只有改密码才重输 | 编辑态改任何非密码字段都复用已保存密码（`useSavedPassword`）；宿主不得因身份参数变化拒绝复用 |
| 6 | 文案只留信息 | 成功提示固定 `连接成功 · <版本> · <ms> ms`，版本必须经 `shortVersion()` 归一（≤ 24 字符），失败只留首行（`connectionFailureText()`，≤ 120 字符，超长优先保留 `user@host`，去堆栈）；长值输入/下拉同步 `title`（密码例外）；正文不写说明与实现过程，有歧义才加 `?` |

文件型方言（SQLite）的路径行必须是「输入框 + `选择` + `新建`」同一行：选择/新建走宿主系统文件框（`sqlite-pick` 动作），选完只校验扩展名；`DSH_SQLITE_ROOTS` 仅在配置后作为可选目录收紧（不配置不限制位置，选定即授权）。新建只建 0 字节空库、不覆盖已有数据；输入框始终支持粘贴。细节见 spec §3.1。

改完必须跑：`npm run typecheck && npm run style:build && npm run test:connection-form`（外加 `node --experimental-strip-types --test test/integration/host/connection-text.test.mjs test/unit/host/connect-error.test.mjs` 与 `npm run test:public-ui`）。验收脚本是硬门槛：失败就改实现，不许改断言。新增列模型或改 `style.css` 中 `.db-form-*` 规则时，同步更新 spec，否则按住 §0 视为未完成。

## 1. 路由 handler 签名与认证入口

- `ctx.webServer.register` 的 handler 接受 `(req, res, peer?)`；只有宿主主动传 peer 的旧版本才会填第三个参数。认证由 webServer 统一准入（路由默认 `auth: 'required'`），未认证请求进不了 handler，宿主直接回 401/503。
- **禁止**在 handler 里调用 `ctx.connection.requestRejection(req)`——该方法已在 0.2.2-rc.2 从宿主删除（连同 `authorizeIndex`、`authenticatedUrl`、`peer(id)`、`admitConnection`），调用即 TypeError，被 webServer dispatch catch 吞掉后表现为**统一 400 空 body**（现象：前端面板能开、所有数据接口死）。需要主动判断请求来源时用 `ctx.connection.admit(request)`，返回 `PeerAdmission = { peer } | { rejection: 401 | 403 | 503 }`。
- 依据：官方 `docs/upgrade-guide/v0.2.2-rc.2/connection-page-peer`（deepseek-harness 仓库）。
- **`src/index.ts` 的 `inject` 固定为 `['connection', 'webServer', 'sessions', 'tools', 'approval']`，不要把 `connection.authentication` 写进 inject**：dsh 0.2.2-rc.5 的 connection 服务已没有该嵌套服务，硬注入会让 cordis 判定依赖缺失、整个插件无法加载。匿名路由（窗口页）统一通过 `ctx.get('connection')?.admit(...)` 自验（`ctx.get` 不走 inject 校验），不要用 `ctx.connection.authentication.authenticate(facts)` 裸调。

## 2. auth 策略按调用方声明

| 路由 | auth | 原因 |
| --- | --- | --- |
| 面板数据接口（`/plugins/database/connections` 等） | 不写（默认 required） | 只被已登录的宿主页面同源调用 |
| 宿主页面调用的动作接口（`window-open` 等） | 不写（默认 required） | 调用方带 DSH 会话 |
| 系统浏览器可达的路由（`window`、`window-return`） | `'anonymous'` | 系统浏览器没有 DSH 登录态；handler 内自行判断：`ctx.get('connection')?.admit(request)`（DSH 会话）优先，其次校验自签一次性 window token，两者皆无 → 按原语义回 401/403 |

匿名路由的 handler 必须自己完成准入判断，不得因声明 anonymous 而裸奔。

匿名路由内验 DSH 会话的固定写法（实测结论，2026-11-25）：

- 用 **`ctx.get('connection')?.admit(request)`**（官方对外推荐准入入口，来源 fence + 凭据验证），判定 `'rejection' in admission ? 拒 : 放行`。
- **不要**用 `ctx.connection.authentication.authenticate(facts)` 裸调——connection 服务已无该嵌套属性，且 350/351 两版实测恒 401（不带来源信任上下文，token provider 不放行）。
- `request` 按 `ConnectionTrustRequest` 形状构造：`{ headers: req.headers, method: req.method, url: new URL(req.url ?? '/', 'http://x').href, socket: req.socket }`。url 的 origin 用占位符 `http://x` 即可（宿主 webServer dispatch 内部就是 `new URL(req.url, 'http://x')`），真实 authority 由 `headers.host` 承载，不要自己拼真实 origin。
- `admit` 失败形态判别：`{ rejection: 403 }` = 来源不信任（Host fence）；`{ rejection: 401 }` = 无有效凭据；`{ rejection: 503 }` = 认证服务不可用。

## 3. 安装不做 DSH 版本门禁

`package.json` **不声明 `engines.dsh`，也不对 `@deepseek-ai/dsh*` 声明 peer 版本范围**。宿主只在缺少这两类声明时不做兼容性判定，安装与启动因此不会被版本区间拦下；环境不匹配时允许部分能力不可用，由运行时自行降级或报错。`engines.node` 统一为 `">=24"`（仅提示，不参与 DSH 安装判定），不保留 0.1.x 或 Node 20 兼容分支。

兼容性结论只写进 `docs/compatibility.md`（跑过 `npm run test:host` 才可标 PASS），不得据此倒推安装门禁；发布说明标注「已验证 DSH 版本」即可。

## 4. 宿主对接层的验证方式

- 宿主契约以类型为准：`node_modules/@deepseek-ai/*` 的 `lib/types/**/*.d.ts`，跨版本排查用 `npm pack <pkg>@<ver>` 解包对比，不猜。devDependencies 里的 `@deepseek-ai/dsh-*` 整组同版本（当前 `0.3.0-rc.1`），升宿主时一次换齐；0.3.0 起审批类型拆到 `@deepseek-ai/dsh-user-approval`。
- 端到端复现走隔离 profile（`~/.dsh/profiles/probe`，web 模板 + 本插件 tgz），Playwright 打开页面断言数据接口状态码；**404 = 路由没注册（插件没启动），400 空 body = handler 内抛异常，401/503 = 认证层拒绝**——三个状态码是定位的第一判据。
- 桌面端（Electron）改完由用户重装 tgz 做最终确认。

## 5. 其他既有约定（沿用）

- 变更说明写 `docs/`，先方案后实施；测试代码先行于业务修改。
- 宿主包为 devDependencies（运行时由宿主提供），`lib/` 是构建产物（gitignore），交付用 `npm pack` 的 tgz。
- 删除冗余：改完宿主对接层后，检查旧 API 残留为零（全文搜被删方法名），临时探针/profile/下载物用完即删。

## 6. 插件 AI 集成规矩：不靠提示词做手脚，能力/帮助走插件工具

**禁止**通过修改、拼接系统提示词或预设文案来回答「插件能做什么 / 某项功能怎么操作」，包括：在 persona 里注入能力清单或操作说明、写话术引导、预置对话消息、把帮助内容塞进工具描述、或为补齐模型表现而改写宿主提示词。提示词只保留最小中性的助手身份（由 chat-kit 动态注册的 preset 默认 persona 不得回退为能力清单）；工具策略（`src/chat-kit/host/policy.ts`）只做工具白名单，不读写系统提示词。

能力与操作问题的唯一事实来源是**插件侧工具**：

- v2 公共入口 `db_help`：无参数返回能力概览 + 当前工具目录 + 主题列表；`topic` 精确查单主题（未知 topic 返回 `{ ok:false, category:'validation', code:'UNKNOWN_TOPIC', retryable:true, topics }`）；`query` 按关键词匹配主题。不访问数据库、不登录连接。
- v2 公共入口 `db_memory`：`action=remember|forget|list` 管理助手长期记忆（最多 30 条、单条 200 字、每轮注入 ≤1500 字，凭据类文本硬拦）。它属于用户记忆，不是能力/操作帮助；**记忆是助手自身的公共能力，每个插件助手各自独立一份，不属于偏离定位的功能**。通用实现已参数化进 `src/chat-kit/`（`shared/assistant-memory.ts`、`host/assistant-memory*.ts`、`host/memory-context.ts`、`client/assistant-memory-dialog.tsx`），按插件 `namespace` 隔离到 `<DSH_HOME>/<namespace>/assistant-memory.json`；数据库侧仅以 `id: 'database'` 薄适配（工具名 `db_memory`、路由 `/plugins/database/assistant-memory`、上下文名 `database-assistant-memory` 保持不变），由 `installPluginChat` 在会话 setup 自动挂载记忆上下文并与 `db_memory` 共享同一单例存储，第一版只在各插件助手内生效，不注入普通会话。
- 帮助内容集中在 `src/host/ai-help.ts`（`DB_HELP_TOPICS`、`DB_TOOL_SUMMARIES`），与客户手册 `docs/操作手册.md` 同步维护：新增 / 变更工具或功能时同步更新帮助主题与工具摘要（覆盖操作步骤、入口、限额与常见问题），并通过 `test/unit/host/ai/ai-help.test.mjs` 与 `test/integration/ai/ai-tool-surface.test.mjs` 的契约锁定；不要在其它插件文案或提示词里拷贝一份能力清单。
- 其它插件需要同类能力时，按同样形状在插件侧注册自己的帮助工具（只读、不触发登录 / 数据访问、结构化回执），内容由所属插件维护。

**聊天框组件归属**：`src/chat-kit/` 是与数据库业务无关的通用层（宿主统一装配 `host/install.ts`：按插件标识与工具白名单自动注册动态 preset、side 会话、记忆路由/工具/上下文与会话级工具策略；`host/preset.ts` 动态 preset 定义/注册；`host/policy.ts` 工具白名单；`host/register.ts` 会话路由；`host/http.ts` JSON 响应；参数化助手记忆的存储 / 路由 / 工具工厂 / 上下文工厂 / 通用弹层；客户端 `createPluginChatClient` 工厂，按 `id/title` 派生端点、slot 与默认文案，支持 `memory`、`texts`、`headerAction` 覆盖）。客户端不接管 `conversation.composer`：输入条、附件/指令、访问模式、模型选择、排队/插话、停止/重试全部由宿主原生 `conversation.composer.bar` 提供，chat-kit 只注册 `conversation.input.placeholder` 占位文案链与会话正文子 slot，并在 `.plugin-chat-panel` 作用域内隐藏其它插件注册到 `conversation.input.left` / `conversation.input.right` 的扩展入口（如终端、API），只保留宿主原生输入控件且不影响主会话，并负责 side 会话生命周期（含 `localStorage` 恢复上次会话）、面板壳与记忆弹层；不得重新自绘输入条/队列/模型控件。数据库侧只保留薄接入（`src/index.ts` 暴露白名单并调用 `installPluginChat`；`src/client/database-chat.tsx` 提供业务文案与推荐问题；`src/host/ai-tools-v2.ts` 直接经 chat-kit 的 `createPluginAssistantMemoryTool` 注册 `db_memory`）。业务规则不得回流到 chat-kit；迁移到其它插件时整目录复用 chat-kit，宿主侧只需插件标识与工具白名单，客户端最小只需 `id` 与 `title`，其余按需覆盖。
