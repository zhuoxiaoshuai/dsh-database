# 数据库助手聊天框：单活会话 + 助手记忆实施计划

- 日期：2026-12-22
- 状态：已实施（2026-12-22，版本 1.0.120；输入条卡顿优化一并完成）
- 适用：`dsh-db-suite`（`docs/database-chat.md` 所述 `src/chat-kit` 实现之后）
- 实施前必读：`AGENTS.md`（§1 路由签名与认证、§5 约定、§6 插件 AI 集成规矩）、`docs/database-chat.md`、`docs/testing-strategy.md`（新增/修改测试前）

## 0. 目标与范围

定位：插件内嵌的辅助型小助手，随用随开，生成/辅助数据库操作，不做历史会话回看。

本计划三块内容：

| 块 | 内容 | 性质 |
| --- | --- | --- |
| A | 单活会话 + 去掉会进左侧列表的静默回退 | 现有实现收尾（小改） |
| B | 插件助手记忆：结构化存储 + `db_memory` 工具 + 每请求上下文注入 | 核心新增 |
| C | 客户端：新对话前取消旧生成 + 面板头部“记忆”入口 | 小改 + 极简弹层 |

明确不做（防扩范围）：

- 不做历史会话列表、不恢复上次会话（`isChatSession` 的内存识别与 `conversation.composer` 接管不动）。
- 不删除 `~/.dsh` 下的宿主会话文件，不碰 `session-controller`（DSH 没有公开的会话删除 API，只做“替换活会话”）。
- 不做向量检索/语义召回/按连接分作用域（v1 全局记忆，按 `key` 归一即可）。
- 不做记忆写入审批弹窗（工具回执可见 + 面板可查看/删除即可）。
- 不改 preset 隐藏的 monkey-patch，不改 `chat-kit` 工具白名单机制，不改 persona 文案。

## 1. 方案总览

```
打开 AI 面板 → 新建一条 side 会话（空白上下文）
对话中：AI（或用户要求）调用 db_memory(remember, key, text) → 写入 ~/.dsh/database/assistant-memory.json
点「新对话」：先取消当前会话正在进行的生成 → 创建新的 side 会话（旧会话日志留盘，不删）
任意新会话的每轮请求：preset 里的 memory-context 插件把「≤30 条、≤1500 字」记忆作为必选运行时上下文注入
用户在面板头部「记忆」弹层：查看 / 删除单条 / 清空全部
```

设计要点：

- 上下文可控：每次会话都是新的，长期知识压缩成少量带 key 的结构化记忆，注入有硬上限；preset 已有 compaction + 工具结果裁剪。
- 记忆归插件所有：存插件数据根，可读可改可删；不依赖会话历史。
- 复用 DSH 公开接缝：工具进现有白名单三道防线；记忆注入用 `ctx.systemPrompt.context`（与 `working-directory-context` 同一接缝）；HTTP 路由走 `webServer.register` 默认 `required` 认证。

## 2. A. 单活会话 + 回退修正

### A1. 去掉 `sessionController` 普通会话回退

改动文件：`src/chat-kit/host/session.ts`、`src/chat-kit/host/register.ts`、`src/host/chat-session.ts`

- `createPluginChatSession` 只走 side 会话路径：`agents.create({ sessionId, agentOptions(默认模型 getter), meta: { cwd, origin: 'side', agentPreset }, setup: installModelSelection + agentPresets.mount })`。
- side 所需服务（`agents` / `agentPresets` / `agentDefaultModel`）缺失，或创建失败时：返回 `503` + 明确中文文案，并写服务端日志。**不再回退 `sessionController.create`**（那会创建 origin 为空的普通会话，出现在左侧列表）。
  - 缺服务文案示例：`当前宿主版本不支持插件内嵌会话。`
  - 创建失败文案示例：`创建数据库助手会话失败，请稍后重试。`
- 删掉路由 handler 对 `sessionController` 的读取与 `controller === undefined` 前置判断。
- 同步 `src/host/chat-session.ts` 的导出（去掉 `ChatSessionControllerLike` 相关参数）与 `test/unit/host/chat-session.test.mjs`：原“side 失败回退 controller”用例改为“缺 side 服务返回 503，且不创建普通会话”。

### A2. 新对话前取消旧生成

改动文件：`src/chat-kit/client/index.tsx`

- `HostProvider.newChat`：若当前 `stateRef.current.sessionId` 存在，先 best-effort 调 `cancelChatSession(runtime.sessions, sessionId)`（复用 `chat-state.ts` 现成函数，失败静默），再 `createSession()`。
- 旧 `Session` 随 `key={sessionId}` 切换卸载并释放 retain。
- 新会话创建失败时保持现有行为：保留旧会话 + 顶部错误条，可重试。

## 3. B. 助手记忆（核心）

### B1. 数据、上限与路径

新增 `src/shared/assistant-memory.ts`（host / client / 测试共用，纯函数与常量，无 IO）：

- 存储路径：`join(sharedDatabaseRoot(), 'assistant-memory.json')`（`src/host/dsh-home.ts` 的 `sharedDatabaseRoot`，与 `audit` 同根；**不要混进 `knowledge.json`**，那是按连接归属的 SQL 知识库）。
- 文件格式：

```json
{
  "version": 1,
  "entries": [
    { "key": "report-style", "text": "报表先给结论再给 SQL", "createdAt": 1766380000000, "updatedAt": 1766380000000 }
  ]
}
```

- 常量：

| 常量 | 值 | 说明 |
| --- | --- | --- |
| `MEMORY_MAX_ENTRIES` | 30 | 超过后淘汰 `updatedAt` 最旧的一条 |
| `MEMORY_MAX_KEY_LENGTH` | 40 | key 仅允许 `[A-Za-z0-9_.-]` |
| `MEMORY_MAX_TEXT_LENGTH` | 200 | 单条正文上限（trim 后计） |
| `MEMORY_MAX_INJECT_CHARS` | 1500 | 注入上下文的硬上限 |

- 语义：按 `key` upsert（同 key 覆盖 `text`、刷新 `updatedAt`，保留 `createdAt`）；新增导致超过 30 条时淘汰最旧一条；空 key/非法 key/空 text/超长 text 拒绝。
- `renderAssistantMemoryContext(entries)`：空数组返回 `''`（空文本不产生段落）；否则输出固定引导行（明确是“用户此前要求长期记住的助手记忆，仅作参考”）+ `- [key] text` 列表，按条目整条截断至 `MEMORY_MAX_INJECT_CHARS`，不切半条。

### B2. 存储模块

新增 `src/host/assistant-memory.ts`：

- 导出进程内单例 `getAssistantMemoryStore(env?)`：按文件路径缓存同一实例，内部持内存快照 + 串行写队列；写文件复用 `src/host/json-file.ts` 的 `writeJsonFile`。
- 首次读取懒加载；文件不存在 → 空记忆；JSON 损坏 → 打日志、按空记忆启动（不阻塞插件）。
- 方法：`list()`、`remember(key, text)`（返回 `{ entry, updated, evicted? }`）、`forget(key)`（返回 `{ removed }`）、`clear()`、`snapshot()`。
- **约束**：`db_memory` 工具与 `memory-context` 注入必须 import 同一个 `getAssistantMemoryStore()`，不得各建实例，否则注入会读到旧快照。用单测锁住：`remember` 后 `snapshot()` 与注入文本立即可见。

### B3. 工具 `db_memory`

改动文件：`src/host/ai-tools-v2.ts`；新增纯逻辑模块 `src/host/assistant-memory-tool.ts`（校验与回执构造，便于单测）。

- 在 v2 工具面注册（与 `db_help` 同一位置、同一套 `defineTool` / `rejectV2Args` 回执风格），加入 `V2_TOOL_NAMES`；local 路由，不访问数据库、不登录连接。v1 旧工具面不扩展。
- 注册走现有 `gatedContext.tools.register`，自动进入 `aiToolNames`；`chat-policy` 的 `setRoot` / `restrict` / `guard` 自动覆盖，无需改白名单代码。
- 参数（全部可选，按 `action` 校验）：

| 参数 | 说明 |
| --- | --- |
| `action` | `'remember' \| 'forget' \| 'list'` |
| `key` | `remember` / `forget` 必填；`[A-Za-z0-9_.-]{1,40}` |
| `text` | `remember` 必填；trim 后 1–200 字 |

- 回执：

| action | 成功回执 |
| --- | --- |
| `remember` | `{ ok:true, action:'remember', key, updated:boolean, count, evicted? }` |
| `forget` | `{ ok:true, action:'forget', key, removed:boolean, count }` |
| `list` | `{ ok:true, action:'list', entries, count, limits:{ maxEntries, maxTextLength } }` |

  校验失败沿用 `{ ok:false, category:'validation', code, error, message }`；落盘失败返回明确错误回执并写服务端日志。
- 工具描述写清取舍标准：**记**长期有效的用户偏好、口径/指标定义、命名习惯、环境约束（如“生产库禁止写入”“报表先结论后 SQL”）；**不记**一次性查询结果、临时任务上下文、密码/Token/连接串等凭据。同 key 优先更新，不要堆重复条目。
- 同步 `src/host/ai-help.ts`：`DB_TOOL_SUMMARIES` 加 `db_memory`；能力概览工具数 `16 → 17`（以实际注册名为准）；相关主题补记忆用法说明。帮助与操作手册同步（见 §7）。

### B4. 记忆注入 `memory-context`

新增 `src/memory-context.ts`（cordis 模块，薄适配；记忆注入属“用户记忆”运行时上下文，不是能力/操作帮助，不违反 AGENTS §6）：

```ts
export const name = 'database-memory-context'
export const inject = ['systemPrompt']

export function apply(ctx: Context): void {
  ctx.systemPrompt.context({
    name: 'database-assistant-memory',
    order: 150,        // 数值即可；100 是 WORKING_DIRECTORY，200 是 HARNESS_SOURCE；不要调 getContextOrder（只认内置名）
    required: true,    // 必须 true：persona 有 includeRuntimeContext:false，可选上下文会被压掉
    interpolate: false,
    text: () => renderAssistantMemoryContext(getAssistantMemoryStore().snapshot()),
  })
}
```

接线：

- `package.json` 的 `exports` 增加 `"./memory-context": "./lib/memory-context.js"`。
- `scripts/build.mjs` 的 `entryPoints` 增加 `'memory-context': 'src/memory-context.ts'`。
- `cordis.patch.yml` 的 `preset-database-chat.config.plugins` 在 `database-chat-policy` 之后增加：

```yaml
          - id: database-chat-memory
            name: dsh-db-suite/memory-context
```

- `text` 每次请求动态求值（assembly 及 admission refresh 时调用），空记忆返回 `''`。

### B5. 记忆管理接口（供客户端弹层）

在宿主路由注册处新增两条路由（与 `/plugins/database/status` 同风格；handler 签名 `(req, res, _peer)`，不写 auth 字段——默认 `required` 认证；`Cache-Control: no-store`；`Content-Type: application/json; charset=utf-8`；错误只回通用中文文案，详情写日志）：

| 路由 | 方法 | 入参 | 回执 |
| --- | --- | --- | --- |
| `/plugins/database/assistant-memory` | GET | 无 | `{ entries: [{key,text,createdAt,updatedAt}], limits: {maxEntries,maxKeyLength,maxTextLength,maxInjectChars} }` |
| `/plugins/database/assistant-memory/forget` | POST | `{ "key": "..." }` 或 `{ "all": true }` | `{ ok: true, entries }` |

非允许方法回 `405`。

## 4. C. 客户端

改动文件：`src/chat-kit/client/index.tsx`、`src/client/database-chat.tsx`、`src/client/style.css`；新增 `src/client/assistant-memory-dialog.tsx`。

1. `createPluginChatClient(config)` 增加可选配置 `headerAction?: React.ComponentType`，由 `Panel` 渲染在“新对话”按钮之前（chat-kit 其余不动）。
2. 数据库侧传 `headerAction`：一个“记忆”小按钮，点开极简弹层：
   - 列表：每条显示 `[key] text` 与更新时间（本地化时间），每条一个删除按钮；右上“清空全部”二次确认；空态提示“还没有记住任何内容”。
   - 数据走 B5 两个接口（`fetch` 同源 `credentials: 'same-origin'`，`cache: 'no-store'`）。
   - 文案集中在 `src/client/database-chat.tsx` 的 `DATABASE_CHAT_TEXTS` 或独立字典；不新增宿主依赖，不引入其它插件控件。
3. 样式用现有 `--db-*` 变量写在 `src/client/style.css`，改完跑 `npm run style:build` 生成 `src/client/style-css.ts`（不手改生成文件）。

## 5. 文件改动清单

| 文件 | 动作 | 说明 |
| --- | --- | --- |
| `src/shared/assistant-memory.ts` | 新增 | 常量、类型、key/text 校验、`renderAssistantMemoryContext` |
| `src/host/assistant-memory.ts` | 新增 | 单例存储：加载/快照/upsert/淘汰/forget/clear/落盘 |
| `src/host/assistant-memory-tool.ts` | 新增 | `db_memory` 参数校验与回执纯函数 |
| `src/host/ai-tools-v2.ts` | 修改 | `V2_TOOL_NAMES`、工具描述、`db_memory` 注册 |
| `src/host/ai-help.ts` | 修改 | 工具摘要、能力概览计数与主题说明 |
| `src/host/register.ts` / `src/index.ts` | 修改 | B5 两条路由；`registerPluginChatHost` 参数同步 |
| `src/memory-context.ts` | 新增 | preset 运行时上下文注入模块 |
| `package.json` / `scripts/build.mjs` / `cordis.patch.yml` | 修改 | `./memory-context` 导出与构建入口、preset 加行 |
| `src/chat-kit/host/session.ts` | 修改 | 去掉 `sessionController` 回退，统一 503 |
| `src/host/chat-session.ts` | 修改 | 适配导出 |
| `src/chat-kit/client/index.tsx` | 修改 | `newChat` 先取消旧生成；`headerAction` 配置 |
| `src/client/assistant-memory-dialog.tsx` | 新增 | 记忆查看/删除/清空弹层 |
| `src/client/database-chat.tsx` | 修改 | 传 `headerAction` 与文案 |
| `src/client/style.css` | 修改 | 弹层/按钮样式（随后 `npm run style:build`） |

## 6. 测试与门禁

遵循 `docs/testing-strategy.md`（五层目录/命名/禁止项）；新增 `src/` 模块在 `docs/test-coverage-map.md` 登记。

新增单测：

- `test/unit/host/assistant-memory.test.mjs`：upsert/覆盖保留 `createdAt`、淘汰最旧、30 条上限、key/text 校验与空值拒绝、落盘后重载、坏 JSON 降级、`renderAssistantMemoryContext` 空串/整条截断。
- `test/unit/host/assistant-memory-tool.test.mjs`：三种 action 回执、校验失败回执、写后 store 快照与注入文本一致（单例共享）。
- `test/unit/host/memory-context.test.mjs`：假 `ctx.systemPrompt.context` 断言 `name`/`order`/`required: true`/`interpolate: false`，`text()` 随记忆变化、空记忆返回 `''`。

修改既有：

- `test/unit/host/chat-session.test.mjs`：删除“回退 controller”用例，改“缺 side 服务返回 503 且不创建普通会话”。
- `test/unit/host/chat-policy.test.mjs` / `test/unit/host/chat-kit.test.mjs`：如接口签名变化同步更新。
- `test/unit/host/ai/ai-help.test.mjs`、`test/unit/host/ai/chat-tool-allowlist.test.mjs`、`test/integration/ai/ai-tool-surface.test.mjs`：工具数 16→17（含 `db_memory`）、`db_help` 摘要与主题契约。

门禁：

```sh
npm run typecheck
npm run test:unit
npm run style:build:check
npm run build
```

打包后在隔离 profile 做端到端手工验证（见 §8）。

## 7. 文档同步

| 文档 | 同步内容 |
| --- | --- |
| `docs/database-chat.md` | 会话创建（无回退、单活替换、新对话先取消）；新增“助手记忆”章节（路径、上限、`db_memory`、注入、弹层）；已知边界与验证清单 |
| `docs/AI工具清单.md` | 头部 `16 个工具（10 个 db_* 公共入口 + 6 个专属入口）` → 17 个（11 个公共入口 + 6 个专属）；工具表增加 `db_memory` 行 |
| `docs/操作手册.md` | §能力边界“最多 16 个”→ 17；默认工具面列表加 `db_memory`；补记忆使用说明与上限 |
| `docs/能力矩阵.md` | 确认工具数/能力描述与 §AI 工具清单一致 |
| `docs/test-coverage-map.md` | 登记新增 `src/` 模块 |

## 8. 验收清单（手工端到端）

1. 打开 AI 面板 → 正常对话；生成中点“新对话” → 旧回合停止（无后台继续生成的回合、无报错残留）、出现空白新会话；左侧会话列表始终无 `database-chat` 会话。
2. 说“记住：报表先给结论再给 SQL” → AI 调用 `db_memory` 并展示回执；`~/.dsh/database/assistant-memory.json` 出现条目；点“新对话”后问“我让你记住什么了” → 回答正确（证明新会话自动注入）。
3. 记忆弹层：能看到条目、单条删除、清空全部生效，刷新后一致。
4. 上限：写入第 31 个不同 key 时回执带 `evicted`，最旧一条消失；超 200 字/非法 key 返回校验失败回执。
5. 会话日志确认：请求工具列表仍只有数据库插件工具（17 个，含 `db_memory`），无其它插件工具；persona 仍为最小中性句；记忆段落作为运行时上下文出现在请求中（`includeRuntimeContext:false` 下仍存在）。
6. 模拟 side 服务缺失：`POST /plugins/database/chat/session` 返回 503 文案，且左侧不出现普通会话。
7. §6 门禁命令全绿；构建产物 `lib/memory-context.js` 存在。

## 9. 实施顺序与预估

| 阶段 | 内容 | 预估 |
| --- | --- | --- |
| P0 | Part A（去回退 + 新对话取消）+ 更新 `chat-session` 测试 | 0.25 人日 |
| P1 | B1–B4（shared/store/tool/context/接线）+ 单测 + `ai-help` | 1 人日 |
| P2 | B5 路由 + Part C 弹层 + 样式 + 文档同步 + 端到端验收 | 0.5 人日 |

合计约 1.5～2 人日。

## 10. 实施约定与风险提示

- 路由 handler 统一 `(req, res, peer)` 签名，不写 `auth`（默认 `required`），不调用已删除的 `ctx.connection.requestRejection`（AGENTS §1）。
- 记忆注入是运行时用户记忆，不是能力/操作帮助；能力与操作说明继续只由 `db_help` 回答，persona 不回退（AGENTS §6）。
- 不引入新宿主包依赖；`memory-context` 只 `inject: ['systemPrompt']`。
- 不手改 `src/client/style-css.ts`（由 `npm run style:build` 生成）。
- 测试先于业务实现；不写源码文本断言；临时探针/profile 产物用完即删（AGENTS §5）。
- 旧宿主（无 side 会话能力）行为变化：聊天框由“回退成普通会话”变为“明确报错不可用”，属预期修正，在 `docs/database-chat.md` 已知边界中写明。
