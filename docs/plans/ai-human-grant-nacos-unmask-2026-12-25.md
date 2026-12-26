# AI 人工即时授权：Nacos 写入与脱敏授权方案（2026-12-25）

状态：已实施（2026-12-25，版本 1.0.154）。源码、自动化测试、帮助/操作手册/README/数据源文档、打包与桌面 profile 安装校验、真实宿主 0.3.0-rc.5 启动与助手面板验收均已完成；等待 DSH 完全重启后的真实宿主人工授权点验（审批应答者抢占、2 秒回落宿主审批面板、停止生成取消、弹窗明暗样式）。

## 1. 现状：为什么「直接拒绝」

当前 Nacos 的 AI 修改被四处独立闸门拦住，任何一处命中都是直接 fail-closed，人没有授予权限的入口：

| # | 闸门 | 位置 | 表现 |
| --- | --- | --- | --- |
| 1 | 环境硬门槛：AI 只允许写 SIT | `src/host/nacos-service.ts:65,76,84,127`；`src/host/ai-tools-v2-dedicated.ts:219`；`src/shared/connection-permission.mjs:55` | 连接是 UAT / 未设置 / PVT → `ENVIRONMENT_READ_ONLY`（「Nacos AI 写入仅在 SIT 开放。」）；`nacos-instance-write` 同理 |
| 2 | 内容保护一刀切 | `src/host/data-sources/nacos/config-protection.mjs` | 只有 json/yaml/properties/xml/html 能解析；`text`（或未设类型）直接 `safe:false`：AI 读返回「此配置格式不向 AI 返回正文」，改/删调 `applyPublicEdits` 抛「无法安全解析配置或修改敏感字段，请使用人工编辑。」，新增报「AI 新增配置不能包含敏感凭据。」；敏感字段区间（password/secret/token…）不可被 AI 修改；超 512 KiB 或凭据出现在非保护位置也是 `safe:false` |
| 3 | 加密配置只许人工 | `src/host/nacos-service.ts:97` | `encrypted` 配置 AI 修改直接拒（Nacos 服务端密文，插件拿不到明文，合理） |
| 4 | 读取永远脱敏 | `src/host/nacos-service.ts:61,110`；`src/host/ai-tool-shared.ts:579,617` | AI 读到的 Nacos 正文经 `aiProjection` / `protectedConfig` 打成 `[REDACTED]` 或整段不返回；SQL 非 SIT 结果经 `redactQueryResult` 脱敏。AI 看不到原文 → 既看不到差异，也编辑不了敏感字段 |

补一刀：现有的写审批（`src/host/write-approval.ts`）只有在插件配置 `confirmSitWrites=true` 时才启用（默认关闭，`src/index.ts:29`），而且 Nacos 的审批意图只有目标一行（`src/host/data-sources/nacos/ai-actions.ts:45`，`args.namespace` 还是笔误，实际字段是 `namespaceId`），**没有 before/after 差异**；宿主审批 UI 也只接受纯文本 `reason`。

宿主 0.3.0-rc.1 现有的相关能力（`@deepseek-ai/dsh-user-approval`）：

- `ctx.approval.request({ agent, toolName, callId?, reason, signal })` → `'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'`，**一次性授权**，没有 allow-always；
- 会话策略 `ask` / `never`（`never` 在分发前直接 `rejected`）；
- `approval/asked` + `approval/decided` 成对写入会话审计日志；必须在未结束的回合内调用；
- 应答者是 `approval/request` waterfall 监听器（`ctx.on`），没有应答方时 `unavailable`（fail-closed）；
- 客户端类型里有会话等待输入分类 `SessionPendingInput = 'approval' | 'question' | 'other'`；宿主聊天 UI 在等待审批时会用审批面板接管输入区（`_dsh-src` 中 `ApprovalPanel` 注释），且提供 `conversation.approval.detail` 链式 slot 供展示细节（0.3.0-rc.1 需实测确认）。

## 2. 目标与硬边界

目标：

1. 测试环境（SIT / UAT）里 AI 改 Nacos 不再直接拒绝：**人可逐次授权**；授权前自动打开现有「对比」界面（before/after 完整差异），人确认没问题后 AI 继续完成写入。
2. **脱敏**也可由人逐次授权：AI 默认仍看不到明文，批准一次后本次可看（以及改）被脱敏的 Nacos 配置正文 / 敏感字段；SQL 非 SIT 结果同机制（下一阶段）。

保持硬拒、不可授权的边界：

- PVT / 未设置环境；连接只读锁（`readOnly`，存量遗留）；表级数据锁；数据库账号权限；
- Nacos 加密配置（cipher）；
- 会话策略 `never`、没有可用审批方、审批发生在回合外（宿主会直接抛错 / `unavailable`）——继续 fail-closed；
- 授权只对**当次请求**生效，不改连接设置、不改脱敏规则、不留「永久允许」。

工程约束：不改宿主源码（只动 dsh-database）；不新增持久化授权存储；复用宿主 `approval` seam 与插件现有 `CompareDialog` / `text-diff`；按现有约定先出交互设计稿再改业务代码。

## 3. 总体方案：人工即时授权（Just-In-Time Grant）

一句话：**把「硬拒」改成「策略判定 → 构造精确变更 → 宿主一次性授权（展示对比）→ 按原绑定校验后下发」**。

权限矩阵（建议默认值）：

| 环境 | AI 写入（Nacos 配置/实例；后续 SQL/Redis/Kafka） | AI 查看/编辑脱敏内容 |
| --- | --- | --- |
| SIT | 直接写；`confirmSitWrites=true` 时逐次审批（现状不变） | SQL 明文不变；Nacos 正文仍脱敏 → 可申请脱敏授权（逐次） |
| UAT | **改为逐次审批**：批准一次，只执行已预览的那一份变更 | 可申请脱敏授权（逐次） |
| PVT / 未设置 | 保持拒绝（不可授权） | 保持脱敏（不可授权） |
| 任意环境 + 只读锁 | 拒绝（不可授权） | 不影响脱敏判定（现状） |

一次性授权的绑定（防「批 A 执行 B」）：沿用现有 `nacos-preview` 的 HMAC `previewToken`——绑定 owner / connectionId / generation / actor / target / kind / 基线 md5 / 内容 hash，5 分钟过期，单次消费（`NacosPreviewConsumption`）；下发前再由 `validate()`（generation + 工作集方案）并重读基线做 md5 CAS。审批界面展示的差异直接取服务端保存的这次预览（同一 hash），批准后内容/远端/目标任一变化都会拒写并提示重新预览。

## 4. 关键流程

### 4.1 Nacos 配置写入（UAT / 开启 confirmSitWrites 的 SIT）

1. AI 调 `nacos_config_write action=preview`：不变（返回脱敏差异 + `previewToken`）。服务端顺手把**人类视图**（明文 before/after、type、目标、过期时间、changeDigest）存入内存 pending-review 表（有界、TTL 与 token 一致 5 分钟、按 owner 归属）。
2. AI 调 `publish` / `delete`（带 `previewToken` + `expectedMd5`）。
3. 策略判定（`aiWritePolicy`）：`direct` → 走原逻辑；`approval` → 进入第 4 步；`deny` → 原样拒绝。
4. 调 `ctx.approval.request({ agent: target.agent, toolName: 'nacos_config_write', callId: execution.callId, reason, signal })`。`reason` 写清：连接/环境、目标（namespace/group/dataId）、变更类型、增减行数、风险点，并附一段精简 diff（超长截断）。宿主负责策略（`never` → rejected）、回合约束和 `approval/asked` 审计。
5. 插件注册的 `approval/request` 应答者只认领自己登记的请求（按 owner/callId/previewId 匹配）：把待审条目交给当前插件页客户端 → 自动弹出 `CompareDialog`（复用现有组件：只读、人类视角明文完整对比，底部「拒绝」「允许一次并发布」）→ 决策 POST 回插件宿主 → 应答者返回 `allowed-once` / `rejected`。
   - 2 秒内没有插件客户端认领（不在插件页、面板关闭）→ 调用 `next()` 交给宿主自带审批面板兜底（`reason` 里的 diff 仍然可看），不阻塞。
   - 停止生成 / signal abort → `cancelled`，清理 pending-review 条目。
6. `allowed-once` → 进原 `nacos-service` 写入链：HMAC/过期/digest 复核、重读基线 md5、generation/方案校验、预览单次消费 → 下发；任一项不满足则 `effect:'none'`，提示重新 preview。
7. 落账：宿主 `approval/asked` + `approval/decided`，插件 `appendAudit`（write-allowed / write-denied），执行记录 `runOperation`。AI 收到成功回执继续；被拒/取消/过期收到明确回执（未写入；要重来就重新 preview 拿新 token）。

`nacos-instance-write`（实例上下线）没有 diff，同样按 UAT→审批、SIT 直写走（审批文案写清实例与上线/下线）。

### 4.2 脱敏授权

- 入口：AI 显式申请，不改默认行为。Nacos 读取工具（`db_read` kind=config、`nacos_config_write preview`）加 `unmask: true`；敏感字段编辑 = 先 `unmask` 读明文 → 基于明文给 edits / 完整内容 → 再走 4.1 的写审批（两步各一次授权、各一条审计）。
- 流程：AI 带 `unmask: true` 调用 → 服务端先只读取基线并算出保护信息（哪些字段被脱敏、是否 `text` 类型 / 无法解析 / 超大小）→ 调 `ctx.approval.request`，`reason` 列明：连接/环境/目标、将公开的字段（如 `password, token…`）或整段正文、**「明文会进入模型上下文和会话记录，仅本次生效」** → 客户端弹授权确认框（同壳，列公开范围）→ 允许一次 → 本次响应返回明文（带 `unmasked: true` 标记）并记审计；拒绝/取消/不可用 → 保持脱敏文本 + 明确回执。
- 敏感字段编辑：拿到明文后，写审批的对比弹窗给人看完整 before/after；`applyPublicEdits` 在**已授权**上下文下允许触碰保护区间、`text` 类型和不可安全解析的内容（改为整段替换 + 人审 diff）；未授权路径完全维持现状。
- 加密配置（`encrypted`）：维持只许人工；数据锁 / 只读锁 / 账号权限不受授权影响。
- Phase 2 —— SQL 查询结果：`db_read` / `db_execute` 读查询加 `unmask: true`；审批 `reason` 列出被 mask/omit 的列、行数与凭据底限字段；批准后本次结果（含结果文件）明文返回，默认行为不变。

### 4.3 待审状态与客户端联动

- 插件宿主内存 pending-review 表：`{ id, owner(sessionId), callId, toolName, kind, target, before/after 或 disclosures, expiresAt, decision }`，有界（约 20 条），随 abort / `api-session/removed` 清理；不落盘。
- 客户端触发：优先用宿主客户端会话的 pending 状态（`SessionPendingInput='approval'`）在等待审批时拉取并打开弹窗；若拿不到该状态，退化为「插件页可见且嵌入会话运行中」时低频轮询一个轻量路由。由阶段 0 POC 决定，避免无谓轮询。
- 决策路由：`POST /plugins/database/ai-grant/decision`（默认 required 鉴权；校验会话 owner 与待审条目一致；一次性消费）。
- 弹窗复用现有 `CompareDialog` / `DialogFrame` / `text-diff`：只读、人类明文、完整对比；脱敏授权用同壳换内容（公开范围清单）。需先出明暗两套设计稿确认。

## 5. 改动清单（最小集）

宿主侧（dsh-database host）：

| 文件 | 改动 |
| --- | --- |
| `src/shared/connection-permission.mjs`（及 `.ts` 转出） | 新增 `aiWritePolicy(env, readOnly)` → `'direct'/'approval'/'deny'`、`aiUnmaskPolicy(env, readOnly)`；`canAiWrite` 保留原义（SIT + 结果不脱敏判据）防漂移；环境文案微调 |
| `src/host/write-approval.ts` | 现有「仅 `confirmSitWrites` 才返回 approver」泛化为始终可用的 `requestHumanGrant(ctx, execution, intent)`；`WriteIntent` 增加 `kind`（write/unmask/edit-protected）、`environment`、`reviewId`、`summary`；保留 `writeDenied` / `approvalStageFailure` / 子代理上溯；新增 `approval/request` 应答者注册 |
| 新 `src/host/ai-grant-store.ts` | pending-review 表 + 决策路由 + 客户端拉取路由（内存、有界、一次性、owner 校验） |
| `src/host/data-sources/nacos/ai-actions.ts` | `runNacosAiOperation` 接入新授权流程；补 `nacos-instance-write` 审批；修 `args.namespace` → `namespaceId`；传 review 上下文 |
| `src/host/nacos-service.ts` | 4 处 `environment !== 'sit'` 硬判改由 `aiWritePolicy` 驱动（`approval` 档要求携带与 proof 绑定的授权，否则拒）；`nacos-preview` 存人类视图；`unmask` 授权下返回原文 |
| `src/host/data-sources/nacos/config-protection.mjs` | 增加「已授权」模式（允许保护区间 / `text` / 不可解析内容的明文读取与整段替换）；未授权分支不动 |
| `src/host/ai-tools-v2-dedicated.ts` | `nacos_config_write` 加 `unmask` 参数；`nacosPrecheck` 的 UAT 分支不再直接 `ENVIRONMENT_READ_ONLY`（PVT/未设置/只读锁仍拒）；描述与 help 更新 |
| `src/host/ai-tools-v2-sources.ts`、`ai-tools-v2.ts` | `db_read`（Nacos config）等接受 `unmask`；`db_status` / 能力里补 `aiWriteApproval`（`aiWritable` 字段保持兼容）；`rejectV2Args` 白名单同步 |
| `src/host/ai-help.ts`、`docs/操作手册.md`、`docs/datasource/nacos.md` | environment / security / nacos 主题与工具摘要同步（契约测试锁定） |
| `src/host/audit-log.ts` | 补授权/脱敏类审计 kind（或复用 + action 区分） |

Phase 2（复用同一 seam）：`src/host/ai-tool-shared.ts`、`src/host/ai-redaction.ts`（SQL 结果脱敏授权）、`sql-execution.ts` / `query.mjs` / `redis/execution.ts` / `kafka/execution.ts`（UAT 写审批）。

客户端：

- `src/client/nacos/*`（新审批对比弹窗，复用 `CompareDialog`，只读 + 决策按钮）、脱敏授权确认框、待审拉取与决策调用；`src/client/index.tsx` 注册；样式按既有主题 token；环境权限说明文案同步。

测试（按 `docs/testing-strategy.md` 五层）：

- 单测：`aiWritePolicy` 矩阵；`requestHumanGrant`（allowed/rejected/cancelled/unavailable/never/no-approver）；应答者认领与 `next()` 兜底；proof 绑定与过期；pending store 一次性 / owner 校验 / TTL。
- 集成：Nacos UAT publish 走审批（批→写、拒→`effect:none`、远端变化→冲突、过期→重预览）；unmask 读取（批→明文、拒→脱敏）；`text` / 敏感字段 / 加密边界；v1/v2 工具面与帮助文案契约；调整 `test/unit/host/write-approval.test.mjs` 等既有用例。
- 真机：桌面端真实宿主 + Nacos 2.4.3 测试连接——嵌入助手对话 → AI 修改 → 对比弹窗 → 允许 → 控制台核对；拒绝 / 超时 / 停止 / 切面板 / 多窗口；脱敏授权范围与明文回执；审计与执行记录。**真实宿主点验前不写「已验收」。**

## 6. 备选方案与取舍

| 方案 | 做法 | 取舍 |
| --- | --- | --- |
| **B（推荐）** | 插件注册 `approval/request` 应答者，用自己的对比弹窗完成决策（无客户端认领时 `next()` 回落宿主审批面板） | 体验最好、全部在插件内、复用宿主一次性授权与审计；代价是应答者顺序/多端认领需 POC 确认 |
| A（最小） | 不注册应答者：宿主审批面板显示摘要，插件客户端自动弹出只读 `CompareDialog` 核对，人回审批面板点「允许一次」 | 最稳、改动最少；但要在两个界面之间切换一次 |
| C（不推荐） | 只把 UAT 加进 `canAiWrite` 白名单，或提示把连接改标成 SIT | 不满足「看对比再批」，且把 AI 无审直接写放大到 UAT |
| 脱敏替代 | 敏感字段不让 AI 看明文：AI 出非敏感部分修改，人在对比弹窗里自己改敏感字段 | 更保守、可作补充；但多一步人工操作，解决不了读取明文排查问题的诉求 |

## 7. 分阶段推进与停止条件

- **阶段 0（POC，不改业务代码）**：在真实宿主 0.3.0-rc.1 上验证——
  1. 插件注册 `ctx.on('approval/request', ...)` 后能否**先于**宿主自带应答者收到请求（含 `prepend` 行为）；
  2. 返回 `next()` 能否真正回落到宿主审批面板并拿到 `allowed-once`；
  3. `req.callId` 是否等于工具执行的 `callId`，停止生成是否得到 `cancelled`，策略 `never` 时不应进入应答者；
  4. 客户端能否从宿主会话的 pending 状态直接得知「等待审批」，还是要轮询。
  判定：1–3 全部满足 → 走方案 B；应答者拦截不了 → 退方案 A，不停工。
- **阶段 1**：后端 policy + 授权协调 + Nacos 写入审批 + 脱敏读取 / 敏感字段编辑授权（先用最小 UI 跑通真实链路）。
- **阶段 2**：客户端对比 / 授权弹窗（**先出明暗两套设计稿，确认后再写代码**）、待审联动、环境说明文案。
- **阶段 3（可选）**：SQL 结果脱敏授权 + SQL / Redis / Kafka 的 UAT 写审批（复用同一 seam）。
- 帮助主题、操作手册、数据源文档同步；全量测试；真机点验清单。

## 8. 需要拍板的点

1. UAT 写入默认改为「逐次审批」，还是加开关默认关？（建议默认开审批：测试环境可改、每次可见；PVT / 未设置不变。）
2. 脱敏授权范围：建议只在 SIT / UAT 开放，含凭据类字段但强提示；PVT / 未设置不可授权。
3. 授权粒度：严格一次一授权（宿主仅支持此档）；后续是否要做「本会话对该配置有效」（不建议 v1）。
4. 本期是否顺带覆盖 SQL 结果脱敏 / SQL 写审批（建议 Nacos 先行，SQL 下一阶段）。