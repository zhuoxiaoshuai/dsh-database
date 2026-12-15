# AI 执行效率优化方案（阶段一～三）

依据：2026-12-14 第一轮 11 条只读用例的会话记录（`ai-能力测试/插件调用过程-第一轮.md`）与 30 条失败回执。
定位：**不是模型能力问题**。模型在每一步都做了合理推断，问题是插件把本可自行完成的信息补全、状态判断和恢复动作留给了模型。

## 1. 基线（口径已核对）

| 指标 | 基线 | 说明 |
| --- | --- | --- |
| 全部调用 | 133 | 11 条用例；六条失败用例合计 130 |
| `ok:false` | 30（22.6%） | 六条用例内 |
| `SCHEMA_REQUIRED` | 7 | 不是 6：含 `db_execute` 一次 |
| `no-password`（离线目标） | 6 | 涉及 3 个目标、4 个会话 |
| `INVALID_ARGUMENTS` | 1 | 仅 `db_list.limit`；`db_status.detail` 的两次在 S4-01 铺垫轮（496a06f8） |
| `AMBIGUOUS_TARGET` | 1 | `db_editor(scope=current)` |
| `USE_CATALOG_TOOL` | 3 | 拦截正确，但未给可执行下一步 |
| 外部 API 失败 | 5 | `AUTH_NOT_FOUND` 2、`SEND_FAILED` 3（非插件问题） |
| 连接层失败 | 5 | `Connection lost` 3、`NJS-518` 2 |
| 完全同参重复 | 0 | 但实质重复 2 处：同连接密码墙 ×2、同 `api_run` 请求 sit 重试 ×2 |
| 步数比 | 12.09 | 目标 ≤ 1.3 |

注：`133 → 15` 是预测值，不是验收结论；验收以同一批用例复测为准。

## 2. 职责划分

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| Agent 执行层（DSH 宿主） | 重复调用抑制、重试预算、最大步数、超时、停止条件 | 数据库语义、schema 推导 |
| 插件工具层 | 连接元数据、默认 schema、在线检查、跨连接批量搜索、参数默认值、确定性恢复 | 用户意图理解、跨工具策略 |
| 业务能力层 | 数据库/API/Kafka/Redis 实际执行 | — |

一条硬规则：**任何“插件已经知道的事实”不得要求模型再问一次**。连接状态、默认库、schema 清单、方言、对象名，全部由插件在入口补齐。

## 3. 契约设计

### 3.1 `db_list` 三种搜索模式

| 参数 | 语义 |
| --- | --- |
| 显式 `target`/`connectionId` | 单连接搜索（现状不变） |
| 省略 target，范围内唯一在线目标 | 自动选中（现状不变） |
| `target: "auto"` 且带 `search` | 全部在线 SQL 目标批量搜索 |

批量返回：

```json
{
  "ok": true,
  "mode": "fanout",
  "searchedTargets": 7,
  "searchedSchemas": 16,
  "skipped": [{ "target": "192.168.1.19", "reason": "offline" }],
  "results": [{ "connectionId": "...", "target": "MySQL · 127.0.0.1:3306", "schema": "text", "name": "orders", "kind": "table" }],
  "truncated": false,
  "complete": true
}
```

约束：

- 并发上限 4，同一连接内串行（catalog 服务本就按连接串行）。
- 每条结果必须带 `connectionId` + `schema`，禁止合并同名对象。
- 结果上限 50，超出置 `truncated: true`；不返回全部匹配。
- 全部目标无命中时仍返回 `complete: true` 与 `searched*` 统计——这是“查过了，没有”，不是错误。
- 离线目标只进 `skipped`，**绝不触发登录**。

### 3.2 统一连接元数据 `ConnectionMetadata`

```
connectionId / dialect / online / defaultDatabase / defaultSchema
availableSchemas[] / schemaSource('connection'|'dialect'|'single'|'none') / capabilities
```

解析优先级：连接设置 → 方言默认（MySQL 当前库、Oracle 登录用户、SQLite main）→ 唯一 schema → 无。

- 多 schema 且无默认：批量搜索遍历全部；单对象读取仍要求显式 schema（避免猜错库）。
- 0 个可访问 schema：回 `NO_SCHEMA`，附“连接可用但无可见库”。
- 缓存：进程内 TTL 60s，连接 generation 变化即失效；`refresh: true` 绕过。

所有 SQL 工具（`db_list`/`db_describe`/`db_read`/`db_execute`）共用这一份解析，不再各自判空。

### 3.3 错误协议：扩展而非另造

现有回执已是 `{ok, category, code, retryable, error, message, next}`，直接补两个字段：

```json
{
  "ok": false,
  "code": "USE_CATALOG_TOOL",
  "retryable": false,
  "message": "不允许通过 db_execute 查询系统目录",
  "recovery": {
    "action": "CALL_TOOL",
    "tool": "db_list",
    "arguments": { "kind": "table", "search": "order", "target": "auto" },
    "note": "跨在线目标搜索同名表"
  }
}
```

- 不引入 `success`/`errorCode` 平行结构：宿主渲染与模型解析都按 `ok/code` 走，双协议会造成二义。
- `recovery` 与 `next` 并存：`next` 保留给“照抄即可”的调用，`recovery` 表示“插件建议的恢复动作”。
- 只对确定性错误给 `recovery`；权限、写保护、审计拒绝一律 `retryable: false` 且不给替代动作。

### 3.4 确定性恢复的边界

允许插件内部自动完成的：schema 列举、表清单搜索、`db_describe` 元数据读取。
**不允许**自动完成：任何业务数据查询、跨连接写操作、登录。

自动恢复必须在回执里留痕：`recoveredFrom: "SCHEMA_REQUIRED"`、内部子调用计入 `events`，且沿用原 `callId` 作为 `rootCallId`。否则审计里会出现用户没批准的数据读取——`historyVisible:false` 已经是既有口径问题，不能再扩大。

### 3.5 工具描述即契约

`db_list.schema` 当前写“可省略，按方言默认推导”，实现却在无默认库时报错——描述与行为不一致，是模型反复试的直接诱因。阶段一必须同步改 `description`/参数说明，否则模型仍按旧描述猜。

## 4. Agent 执行层（DSH 侧）

插件内可先做的：同会话同参失败 → 回 `DUPLICATE_SUPPRESSED` + 上次回执摘要（仅限 catalog 类只读调用）。

需要宿主配合的：跨工具“同参失败即拦”必须有 dispatch 前钩子；当前插件只能拿到 `callId/rootCallId`，在工具内部拦截，覆盖不到 `api_run` 这类外部工具。这条不作为阶段一承诺。

## 5. 阶段与验收

| 阶段 | 内容 | 预期 |
| --- | --- | --- |
| 一 | `ConnectionMetadata` + 自动 schema + `target:"auto"` 批量搜索 + 离线跳过 + 描述对齐 | 六条用例 130 → 40 以内；`SCHEMA_REQUIRED`、`no-password` 归零 |
| 二 | 错误协议扩展（`recovery`）+ 参数默认值（`limit`/`detail`/`db_history` 空参） | 错误后往返 ≤ 1 次；`INVALID_ARGUMENTS` 归零 |
| 三 | 插件内重复调用抑制；宿主侧重试策略另立项 | 无意义重复 0 |
| 四 | `db_editor` 当前页签（取有文本页签，唯一才自动选中） | S8-01 11 → 1 |
| 五 | 超时、ACL、外部工具阻塞 | 单列，不计入插件收益 |

验收基准：固定这 11 条用例，比较总调用、`ok:false`、各错误码计数、任务完成率（不低于 11/11）。

## 6. 不做的事

- 不靠加长系统提示教模型规避插件缺陷。
- 不把“第一个 schema”当默认 schema。
- 不为降低调用数而隐藏失败（例如把离线目标静默丢弃且不记 `skipped`）。
- 不把外部 API / UI 等待算进插件优化收益。