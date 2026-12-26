# 数据库助手（右栏 AI 聊天面板）

插件把工作台右栏图标轨上的 **AI** 按钮改为入口：点开后右栏显示「数据库助手」聊天面板，替换原先的「AI 执行记录在 AI 查询工作台查看。」占位。中栏钉住的 **AI** 页签（AI 查询记录）保持不变。

## 功能与入口

- 工作台入口：普通会话输入框左侧的「数据库」插件按钮（`conversation.input.left`，`aria-label="打开数据库工作台"`），以及宿主右栏引导页的「数据库」卡片。
- 助手入口：数据库工作台最右图标轨的 **AI** 按钮（对象页右栏同一按钮同样生效）。
- 面板头部：图标、标题「数据库助手」、「记忆」按钮与「新对话」按钮；「记忆」弹层由 chat-kit 的 `memory` 配置直接启用，插件仍可通过 `headerAction` 在「新对话」前扩展其它入口。
- 面板主体用 `SessionProvider` + `conversation.content`（仅作为消息区宿主，插件只调用已授权的 `conversation.session`，`view: 'chat'`）展示流式消息、工具卡片、审批与重试；输入区不再接管 `conversation.composer`，直接由宿主 fallback 的原生输入条渲染（`conversation.composer.bar`）：自动高度、Enter/Shift+Enter、中文输入法、附件与指令、访问模式、模型选择、排队/插话、停止与重试、发送后保持焦点全部复用宿主原生能力。插件只通过 `conversation.input.placeholder` chain 为本插件会话替换占位文案（「问数据库相关的问题…」），并在助手会话内隐藏普通会话输入框左侧的「数据库」入口按钮。原生输入条的 preset 切换控件不会出现在助手会话中（side 会话没有 `mainView` retain）；其它插件注入输入条左右工具栏的扩展入口（如终端、API）由 chat-kit 样式限定在 `.plugin-chat-panel` 内隐藏，只保留宿主原生输入控件，主会话不受影响。
- 空态由面板自己展示 4 条推荐问题（查看连接、检查表结构与索引、写近 7 天订单汇总 SQL、分析慢查询）；点击后直接发送。
- 收起面板、切到「表结构」再切回来，当前会话保留；刷新页面或重新打开面板时，`HostProvider` 会从 `localStorage`（`plugin-chat:database:session`）恢复上次的助手会话（仅当宿主仍持有该会话且预设仍是 `database-chat` 时）；点「新对话」会先取消当前会话正在进行的生成，再新建并替换为空白会话（旧会话日志仍留在磁盘，不删除）；新会话创建失败时保留旧会话并显示可重试的错误条。

## 专用 preset：`database-chat`

面板新建的会话使用 `installPluginChat` 在插件启动时通过宿主 `agentPresets.register` **动态注册**的 `database-chat` preset（不再在 `cordis.patch.yml` 中静态声明）：

- persona 只保留最小中性句「你是数据库插件内置的数据库助手。」，不注入能力清单、操作说明或话术引导（规矩见 `AGENTS.md` §6）；`working-directory-context` 设为 `required: false`，不注入 `Current working directory`。用户问「能干什么 / 某项功能怎么操作」时由插件工具 `db_help` 回答，内容见下节。
- 工具白名单由插件通过 `ctx.provide('database', { aiToolNames })` 提供，共 17 个（含 `db_help`、`db_memory`）。会话创建后在 `setup` 中由 `installPluginChat` 生成的 `configureAgent` 调用 `applyPluginChatToolPolicy` 绑定本次白名单：它只做工具白名单（`setRoot` 过滤、`restrict({ allow })`、`guard` 兜底），不读取也不写入系统提示词；`setRoot` 用真实 `NativeToolRegistry('<presetId>')` 包装 `ctx.tools.setRoot(...)`，读取全局注册源时**不传 agent scope**，避免 `dsh-tool-search` 等插件在 `agent/created` 阶段对当前 agent 做的 `restrict({ deny })` 折叠把数据库工具从模型可见列表里隐藏（否则只剩 schema 较小的 `db_editor` / `db_history`，而 `tool_search` 又不在白名单内，模型无法再激活其余工具）。白名单为空时会话创建失败并返回 503，不放开全部工具。
- `installPluginChat` 在同一 `setup` 中调用 `applyPluginAssistantMemoryContext`，通过 `ctx.systemPrompt.context` 注册 `database-assistant-memory` 运行时上下文（`order: 150`、`required: true`、`interpolate: false`），在每轮请求里注入用户此前明确要求长期记住的助手记忆（≤1500 字，整条截断，空记忆返回空文本）。它属于「用户记忆」运行时上下文，不是能力/操作帮助，不违反 AGENTS §6；因为 persona 配了 `includeRuntimeContext: false`，必须 `required: true` 才能保住该段。
- 压缩与工具结果裁剪沿用宿主标准插件，并隔离在 preset 内部。
- `installPluginChat` 在 `ctx.inject(['agentPresets'])` 内包装 `agentPresets.list()`，从普通会话预设 roster 中过滤 `database-chat`（`resolve` / `mount` 不受影响）；`effect` 释放时恢复原方法并注销动态 preset。
- 数据库入口不再为聊天框单独增加 preset 配置、策略入口或记忆上下文入口，`src/index.ts` 只需在暴露工具白名单后调用一次 `installPluginChat`。

## 插件侧帮助工具：`db_help`

能力说明与操作帮助是插件侧的一个正式工具（v2 公共入口），不写进任何提示词：

- 无参数：返回能力概览（`topic: 'capabilities'`）、当前工具目录（`tools`，按实际注册面过滤）与全部主题列表（`topics`）。
- `topic`：精确查单个主题（`capabilities` / `getting-started` / `connections` / `connection-import` / `folders` / `datasources` / `object-browse` / `data-grid` / `sql` / `sql-maintenance` / `history-knowledge` / `import-export` / `charts-er` / `redis` / `kafka` / `nacos` / `environment` / `security` / `ai-chat` / `ai-tools` / `workset` / `limits` / `faq`），也接受中文标题；未知 topic 返回校验失败回执 `{ ok:false, category:'validation', code:'UNKNOWN_TOPIC', retryable:true, error, message, topics }`。
- `query`：按空白分词、全部命中关键词匹配主题（中英文关键词）；无命中时返回 `matched:false` 与工具目录兜底。
- 该工具是 local 路由：校验调用者身份与参数白名单，不访问数据库、不登录连接。
- 帮助内容集中在 `src/host/ai-help.ts`（`DB_HELP_TOPICS` / `DB_TOOL_SUMMARIES`），覆盖全部功能与常见问题，与客户手册 [操作手册.md](操作手册.md) 同步维护；新增或调整工具能力时同步更新，由 `test/unit/host/ai/ai-help.test.mjs` 与 `test/integration/ai/ai-tool-surface.test.mjs` 锁定。

## `src/chat-kit` 组件与迁移到其它插件

聊天框的宿主与客户端实现都在 `src/chat-kit/`，与数据库业务无关；宿主侧统一由 `installPluginChat` 按插件标识与工具白名单自动装配：

| 位置 | 职责 |
| --- | --- |
| `src/chat-kit/host/install.ts` | `installPluginChat(ctx, config)`：统一装配入口——动态注册 preset、注册会话路由与记忆管理路由、自动注册记忆工具（可关）、在会话 setup 绑定工具白名单与记忆上下文；返回句柄供诊断/测试 |
| `src/chat-kit/host/preset.ts` | `createPluginChatPresetDefinition` / `registerPluginChatPreset`：构造最小中性 persona 的 preset 定义并通过 `agentPresets.register` 挂到插件生命周期 |
| `src/chat-kit/host/policy.ts` | `applyPluginChatToolPolicy`（会话 setup 直接绑定）与兼容工厂 `createPluginChatToolPolicy`：只做工具白名单；宿主侧统一从 `src/chat-kit/host/index.ts` 导入 |
| `src/chat-kit/host/session.ts`、`register.ts` | `createPluginChatSession`（支持 `beforeCreate` 等待 preset 就绪、`configureAgent` 绑定会话级策略/记忆）、`hidePluginChatPresetFromRoster`、`registerPluginChatHost`：side 会话创建（无普通会话回退）、preset roster 隐藏与 POST 会话路由 |
| `src/chat-kit/host/dsh-home.ts`、`http.ts` | `resolvePluginChatDshHome` / `pluginChatDirectory`（默认 `<DSH_HOME>/<id>-chat`）与 `sendJson` |
| `src/chat-kit/client/index.tsx`、`config.ts` | `createPluginChatClient({ id, title?, texts?, memory?, headerAction? })`：按插件标识派生 preset/端点/slotKey/默认文案与记忆入口；HostProvider（side 会话创建、新对话取消旧生成、localStorage 恢复上次会话）、PanelHost、Conversation、会话保留与槽位注册；只注册 `conversation.input.placeholder` 链与会话正文 slot，不接管 `conversation.composer` |
| `src/chat-kit/client/chat-style.ts` | 自包含 `.plugin-chat-*` 样式（面板壳、记忆弹层、通用入口按钮）与 `ensurePluginChatStyle()` 幂等注入；在 `.plugin-chat-panel` 内隐藏其它插件注入输入条左右工具栏的扩展入口；只消费 `--plugin-chat-*`，不引用任何插件私有变量；不包含输入条/队列/模型选择样式 |
| `src/chat-kit/client/assistant-memory-dialog.tsx` | 通用记忆按钮与弹层：`listEndpoint` / `forgetEndpoint?` / `texts?` 可配，支持查看、单条删除、清空全部、空态/加载/错误重试、Esc 与遮罩关闭 |
| `src/chat-kit/client/chat-state.ts`、`types.ts` | 会话内存识别/取消与配置/类型（含 `memory`、`headerAction` 扩展点） |
| `src/chat-kit/shared/assistant-memory.ts` | 记忆纯规则：上限常量、key/text 校验、凭据硬拦、上下文渲染（无 IO，host / client 共用） |
| `src/chat-kit/host/assistant-memory.ts`、`assistant-memory-routes.ts`、`assistant-memory-tool.ts`、`memory-context.ts` | 参数化存储（`<DSH_HOME>/<namespace>/assistant-memory.json`）、管理路由、记忆工具工厂与上下文注入 helper；`installPluginChat` 自动按插件命名空间装配 |

数据库侧只保留薄接入：`src/index.ts` 暴露 `ctx.provide('database', { aiToolNames })` 并调用 `installPluginChat(ctx, { id: 'database', title: '数据库助手', personaPrefix, labels, memory: { toolName: 'db_memory', registerTool: false } })`；`src/client/database-chat.tsx` 只传 `id/title` 与业务文案。`src/chat-policy.ts`、`src/memory-context.ts` 以及早期按数据库硬编码的 `src/host/chat-session.ts`、`src/host/assistant-memory*.ts`、`src/shared/database-chat-preset.ts` 薄垫片均已删除。

迁移到其它插件时（完整说明与片段见 [`src/chat-kit/README.md`](../src/chat-kit/README.md)）：

1. 整目录复制 `src/chat-kit/`（或作为共享包引用），不把目标插件业务写回 chat-kit。
2. 宿主侧：注册完本插件 AI 工具后暴露 `ctx.provide('<id>', { aiToolNames })` 或直接传 `allowedTools`，再调用一次 `installPluginChat(ctx, { id: '<id>', title: '<助手名>' })`。动态 preset、普通会话隐藏、`POST /plugins/<id>/chat/session`、记忆存储/路由/工具/上下文与工具白名单策略全部自动完成；不需要新增插件专属 preset、策略模块或记忆上下文模块，也无需扩展 `package.json` 的 `exports`/构建入口。若插件已自行注册记忆工具，传 `memory: { toolName: '<工具名>', registerTool: false }`。
3. 客户端侧：`createPluginChatClient({ id: '<id>', title: '<助手名>' })` 即可派生 `presetId`、`sessionEndpoint`、`slotKey`、记忆端点与全套通用中文文案/推荐问题；需要产品化文案时只传 `texts` 局部覆盖，需要关闭记忆传 `memory: false`。在客户端 `SlotMap` 声明 `<id>.chat.conversation`，用返回的 `HostProvider` / `registerSlots` / `conversationChild` / `PanelHost` 接入插件自己的工作台，运行时从页签 props 传入 `sessions` / `SessionProvider` / `renderSlot`；`Conversation` 只接收 `renderFactorySlot`。输入区、模型选择、附件、队列/插话/停止全部复用宿主原生会话组件，不再传模型目录解析器，也不自绘输入条；其它头部操作才需要 `headerAction`。
4. 样式无需迁移：聊天面板、记忆弹层与通用入口按钮样式都在 `src/chat-kit/client/chat-style.ts` 内自包含；目标插件如需换肤，在自己的容器作用域内覆盖 `--plugin-chat-*` 即可。
5. 帮助工具、业务能力说明与操作手册仍由目标插件自行维护（不写进提示词）；记忆是公共能力，按 `id` 自动隔离，无需各插件重写。

## 会话创建接口

`POST /plugins/database/chat/session`（与其它面板数据接口一样走宿主登录认证）：

- 仅接受 `POST`，其它方法返回 `405` JSON。
- 只通过宿主 side 会话创建：`side.agents.create`，`meta: { cwd: <DSH_HOME>/database-chat, origin: 'side', agentPreset: 'database-chat' }`；创建前等待动态 preset 注册完成，`setup` 挂载模型选择与 preset，再在该会话作用域绑定数据库工具白名单与 `database-assistant-memory` 上下文；`sessionId` 取 `handle.agent.id`。`origin: 'side'` 会话不显示在左侧工作区会话列表中。
- 任何情况下都不回退 `sessionController.create`（普通会话会出现在左侧列表）。宿主缺少 side 所需服务（`agents` / `agentPresets` / `agentDefaultModel`）时返回 `503` 与文案「当前宿主版本不支持插件内嵌会话。」；side 创建失败时返回 `503` 与文案「创建数据库助手会话失败，请稍后重试。」，原因只写服务端日志、不回传堆栈。
- 目录固定为 DSH Home 下的 `database-chat`，不传 `workspaceId`，不落 `process.cwd()`。

## 助手记忆

第一版只在各自插件的助手内生效（不自动注入普通会话）；每个插件助手有各自独立的一份，按插件命名空间隔离（数据库绑定 `namespace: 'database'`，路径、路由、工具名与弹层外观保持不变）。通用实现已收进 `src/chat-kit/` 并按命名空间/前缀/工具名/文案参数化：

- **存储**：`<DSH_HOME>/<namespace>/assistant-memory.json`（通用 `src/chat-kit/host/assistant-memory.ts`，`installPluginChat` 以 `namespace: 'database'` 绑定），格式 `{ version: 1, entries: [{ key, text, createdAt, updatedAt }] }`；明文落盘，首次读取懒加载，损坏 JSON 降级为空并写日志；写入走同步原子写，写盘成功后才更新内存快照；进程内单例按文件路径隔离。
- **上限与语义**：最多 30 条、`key` 仅允许 `[A-Za-z0-9_.-]` 且 ≤40 字、正文 trim 后 1–200 字；同 key 覆盖 `text`、刷新 `updatedAt` 并保留 `createdAt`；超过 30 条淘汰 `updatedAt` 最旧的一条并回执 `evicted`。
- **凭据硬拦**：校验层拒绝密码 / Token / Secret / API Key 赋值、数据库或中间件连接串 URI、私钥与 `Bearer` 凭据，避免模型把敏感值写进明文记忆；这类内容只提示用户不要写入，不落盘。
- **工具**：v2 公共入口第 17 个工具 `db_memory`（`src/host/ai-tools-v2.ts` 通过 `src/chat-kit/host/assistant-memory-tool.ts` 的 `createPluginAssistantMemoryTool({ name: 'db_memory', namespace: 'database', authorize })` 注册）：`action=remember|forget|list`，local 路由不访问数据库、不登录连接；成功回执带 `key` / `updated` / `removed` / `count` 等字段，校验失败沿用 `{ ok:false, category:'validation', code, error, message }`，落盘失败返回 `MEMORY_WRITE_FAILED` 类错误并写日志。工具描述写清「记长期偏好、口径、命名、环境约束；不记一次性结果、临时上下文与凭据」。
- **注入**：`installPluginChat` 在会话 `setup` 中调用 `applyPluginAssistantMemoryContext({ namespace: 'database' })`（默认上下文名 `database-assistant-memory`），每轮读取同一单例 `getPluginAssistantMemoryStore({ namespace: 'database' }).snapshot()`，用 `renderAssistantMemoryContext` 生成固定引导行 + `- [key] text` 列表（整条截断至 1500 字）；`text` 动态求值，空记忆返回空串。`src/chat-kit/host/memory-context.ts` 同时保留 `createPluginAssistantMemoryContext` 工厂供兼容场景使用。
- **管理接口**（供「记忆」弹层，走宿主默认 `required` 登录认证，不写 `auth` 字段，`Cache-Control: no-store`，错误只回通用中文文案、详情写日志；通用实现 `src/chat-kit/host/assistant-memory-routes.ts`，`installPluginChat` 绑定 `/plugins/database/assistant-memory`）：
  - `GET /plugins/database/assistant-memory` → `{ entries, limits }`（`limits` 含 `maxEntries` / `maxKeyLength` / `maxTextLength` / `maxInjectChars`）。
  - `POST /plugins/database/assistant-memory/forget`，请求体 `{ key }` 或 `{ all: true }` → `{ ok: true, entries }`；请求体 4 KiB 上限，非 `GET` / `POST` 回 `405`，非 JSON 回 `415`，过大回 `413`，格式错误回 `400`。
- **面板弹层**：由 `src/chat-kit/client/assistant-memory-dialog.tsx` 提供，`database-chat.tsx` 通过 `createPluginChatClient({ id: 'database', title: '数据库助手', texts, memory: {} })` 自动派生记忆端点并直接启用；头部「记忆」按钮打开弹层，列出 `[key] text` 与本地化更新时间，支持单条删除、清空全部（二次确认），含空态 / 加载 / 错误重试，支持 `Esc` 与遮罩关闭；每轮对话中的工具回执与写入结果都可由用户在这里查看和清理。弹层样式与聊天面板一起自包含注入，只消费 `--plugin-chat-*`。

## 已知边界

- 会话 id 同时保存在组件状态、内存识别与 `localStorage`：切页签、收起右栏、切到对象页再切回来都不丢；刷新页面后右栏恢复收起，重新展开 AI 时会恢复上次的 `database-chat` side 会话（若宿主仍持有该会话）；旧会话仍在磁盘上但不显示在左侧会话列表。
- 宿主 `conversation.session` 是 `conversation.content` factory 的 child，脱离 `conversation.content` 直接调用会被 scoped-slot 授权校验拒绝（`SlotOwnershipError`），因此消息区仍以 `conversation.content` 为宿主；输入区不接管 `conversation.composer`，直接使用宿主原生 `conversation.composer.bar`，只通过 `conversation.input.placeholder` chain 替换占位文案。
- 对象页右栏默认较窄（264px），可通过拖拽加宽获得更好的对话体验；原生输入条会随宽度自适应，模型选择、访问模式等控件直接使用宿主自身实现。
- 输入区依赖宿主原生 composer 与会话组件：`conversation.content` Factory、`conversation.input.placeholder` chain、`SessionProvider`、`sessions.retain`、`agentPresets`、`agentDefaultModel`、`agents.create` 与 `systemPrompt.context`；旧宿主缺少 side 会话能力时聊天框返回 503 提示不可用，不再创建普通会话；缺少 `systemPrompt` 时记忆上下文模块不生效，不影响其它功能。
- 记忆不做写入审批弹窗，也不做按连接分作用域、向量检索或历史会话列表/重命名/删除；明文 JSON 可由本机用户直接查看，敏感凭据被工具校验硬拦但仍建议不要在记忆里写任何秘密。
- 输入、排队/插话、停止/重试与焦点保持全部由宿主原生会话组件处理，插件不再维护草稿订阅、队列或输入组件，避免与普通会话行为分叉；面板安装与渲染开销只保留面板壳、记忆弹层与空态推荐。
- 聊天面板与通用入口按钮的样式都由 `src/chat-kit/client/chat-style.ts` 自包含注入，`src/client/style.css` 仅保留 `.db-workbench .plugin-chat-panel` 的 `--db-* → --plugin-chat-*` 令牌桥接；独立迁移到其它插件时无需任何数据库样式或变量。
- 宿主 `conversation.input.left` / `conversation.input.right` 是全局 list 槽位，没有按会话过滤的公开能力；chat-kit 通过 `.plugin-chat-panel [data-slot="conversation.input.left/right"] > [data-slot-item]` 在助手面板内隐藏其它插件注入的入口（如 `dsh-remote-exec` 的「终端」、`dsh-api-workbench` 的「API」），只影响助手面板，普通会话输入条保持原样。

## 验证

- 单元 / 契约：`test/unit/client/chat-kit-config.test.mjs`、`test/unit/client/chat-kit-input.test.mjs`、`test/unit/client/chat-kit-style.test.mjs`、`test/unit/host/chat-kit.test.mjs`、`test/unit/host/chat-session.test.mjs`、`test/unit/host/chat-policy.test.mjs`、`test/unit/host/ai/ai-help.test.mjs`、`test/unit/host/ai/chat-tool-allowlist.test.mjs`、`test/unit/shared/assistant-memory.test.mjs`、`test/unit/host/assistant-memory-tool.test.mjs`、`test/unit/host/memory-context.test.mjs`、`test/unit/host/assistant-memory-kit.test.mjs`（命名空间隔离 / 工具工厂 / 上下文工厂）、`test/integration/host/chat-kit-install.test.mjs`（白名单一键装配、动态 preset、会话级策略/记忆、多插件隔离）、`test/integration/host/assistant-memory.test.mjs`、`test/integration/host/assistant-memory-routes.test.mjs`（含自定义前缀通用路由）、`test/integration/ai/ai-tool-surface.test.mjs`（`db_help` / `db_memory` 集成用例）。
- 样式与界面门禁：`npm run typecheck`、`npm run style:build:check`、`npm run test:connection-form`。
- 打包后用真实宿主隔离 profile 验证（`scripts/host-acceptance.mjs` 与 `run-jzoIK7` 探测）：普通会话「数据库」入口可见；普通会话 preset 菜单（标准模式下拉）无「数据库助手」；打开 AI 面板后输入区为宿主原生 `[contenteditable="true"]` 输入条（可见附件/指令、访问模式、模型选择与发送按钮，显示「问数据库相关的问题…」占位文案），不存在自绘 `.plugin-chat-composer` / textarea / 队列 / 模型控件；向 `conversation.input.left/right` 注入模拟外部插件的 `[data-slot-item]` 时在助手面板内计算样式为 `display: none`；面板内无 preset 切换控件、无「数据库」入口按钮；回车后焦点仍在原生编辑器；发送后 side 会话不出现在左侧列表，刷新后恢复上次会话；同时安装 `dsh-tool-search` 时会话日志 `request/header.tools` 仍为 17 个数据库工具（含 `db_execute` / `db_help` / `db_memory`），`system/message` 为最小中性 persona（不含能力清单）且无工作目录上下文 / `cua_run_code`；记忆写入后新会话请求带运行时的助手记忆段，`~/.dsh/database/assistant-memory.json` 与面板「记忆」弹层一致。