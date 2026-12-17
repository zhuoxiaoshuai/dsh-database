# AI 工具面「上下文封顶」优化（2026-12-17）

目标：压低 v2 常驻提示词与工具回执体积，修正失败路径的下一步歧义，让低上下文模型也能一次走通；不新增系统级提示词段落。

## 硬约束

- v2 工具 description + schema 总量不得高于实施前基线（15 工具 2199 + 18297 bytes）；顶层描述 ≤120 字符、参数描述 ≤80 字符、指南 ≤200 字符，写入 `test/fixtures/ai-tool-baseline.v2.json` 与 `test/ai-v2-prompt-budget.test.mjs` 锁死。
- 单条回执上限：失败 ≤1.5KB、`db_status` ≤4KB、`db_list` / `db_describe` / fanout ≤12KB、help/note ≤120 字符（`test/ai-v2-receipt-budget.test.mjs`）。

## 改动

### A 常驻提示词瘦身

- `src/host/ai-tools-v2.ts`：顶层描述、参数描述去重并压缩，公共目标参数共用工厂；`V2_GUIDES` 全部压到 ≤200 字符；workflow 指南改为「目标明确直接调工具，仅多候选、缺连接清单或排障才调 db_status」；`db_editor` 描述改为当前页签语义。
- `src/host/ai-tool-guides.ts`：v1 指南冻结（不再演进），仅修正写入/审批口径漂移。
- 实测：v2 工具面 descBytes 2199→1867、schemaBytes 18297→17752。

### B 回执止损与自描述

- validation 失败：`next` 置空，只留 help「按提示修正参数后重试；本次未派发任何请求。」（`src/host/ai-tool-contract.ts`）。
- fanout：区分 `complete` / `results` / `uncovered`，空命中给出「已覆盖全部在线 SQL 目标 … 不要逐连接重查」的终止语。
- `db_status`：无命中返回 `availableEnvironments` + 直接答复指令，不再让模型换条件反复过滤。
- `db_editor(scope=current)`：省略目标时一次读取范围内全部连接页签；唯一非空自动选中、多条带 `preview` 候选、全空返回候选清单；零登录零派发。
- AMBIGUOUS 增加 `suggested` 与 `help`（含 `target:"auto"+search` 提示）；成功回执统一附 `reuse`（`connectionId`/`generation`/`schema`）。
- `db_status` 条目去掉 `family`/`health`，`pending` 文案缩短。

### C 低上下文兜底

- 新增 `src/host/ai-v2-session-target.ts`：会话级最近解析目标缓存（内存 LRU 256、TTL 30 分钟，仅影响 `suggested` 的排序，不静默选中）。
- `test/ai-v2-low-context.test.mjs`：覆盖 validation、fanout 终止语、status 可用环境、编辑器 current 三态、recent 排序与 TTL/LRU、回执自足性。

## 接口契约变更

- validation 失败回执：`next: []`（原为带 `next` 建议）。
- 成功回执新增可选字段 `reuse`；`db_status` 新增 `availableEnvironments`、`zeroMatchHelp`；`db_editor` current 空态返回 `{ action:'read', empty:true, targetCount, candidates, candidatesOmitted?, help }`。

## 验证

- `npm run typecheck`：通过。
- 目标单测：`ai-v2-prompt-budget`、`ai-v2-receipt-budget`、`ai-v2-low-context`、`ai-tools-v2`、`database-ai` 共 52/52 通过。
- 全量 `npm test`：3235 项，3220 通过、15 失败；15 项全部落在既有客户端 UI / Worker 模块（`catalog-refresh-scope`、`client-review-b56-b60`、`connection-worker-contract`、`maintenance-ui`、`overlay-menu`、`query-detail-layout`），单独复跑这 6 个文件同为 15 失败，与本次改动无交集。
- 说明：`test/database-ai.test.mjs:488` 的旧断言依赖已被本次修复的 `validation.next` 契约，按新契约改为 `next` 为空且 `help` 含「修正参数」。

## 未验证（NOT_RUN）

- 端到端 11 条只读用例与新指标「工具回执字节总和」：需构建打包并安装到隔离 profile，且复用 `ai-能力测试/run-second-round.mjs` 会覆盖现有 `第二轮结果.md` 与 probe profile，本轮未执行。
- 低上下文历史裁剪重放（S8-01 / S2-03）：同上，需可用 DSH 实例与模型会话；单测已覆盖回执自足性，但不替代端到端证据。

## 回滚

- A / B / C 三批文件互不依赖新增数据，按批回滚对应文件即可；新增的 `ai-v2-session-target.ts` 与三个测试文件、基线 fixture 删除后即回到改前状态。