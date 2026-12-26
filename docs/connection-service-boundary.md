# ConnectionService 边界方案（P2-1，只出方案）

> 目标：把「源专属的结构化入口」从公共连接服务里挪进数据源模块端口，公共层只保留连接、generation、队列、只读闸门与记录生命周期。
> 本文只做设计与度量，不含实现；实施按 P2-2（Nacos 试点）单独提交。

## 1. 现状（实测，2026-12-05）

- `src/host/connection-service.ts`：1720 行，单类。
- 构造函数两个重载，第二个是 8 个位置参数（`:214-216`）。
- 公共方法已覆盖五类职责（行号见括号）：

| 职责 | 代表方法 |
| --- | --- |
| 连接生命周期 | `open(:940)`、`startConnection(:793)`、`startConnectionWait(:802)`、`cancelConnection(:817)`、`update(:937)`、`stopRecovery(:826)`、`resumeRecovery(:835)` |
| 持久化/工作台 | `snapshot(:284)`、`saveWorkbenchTabs(:391)`、`saveWorkbench(:404)`、`saveVisibleSchemas(:417)`、`organizeWorkspace(:368)`、`importConnections(:308)`、`navicatScan(:319)` |
| 执行文档 | `getExecutionDocument(:445)`、`updateExecutionDocument(:448)`、`controlExecutionDocument(:485)`、`runExecutionDocument(:488)` |
| SQL 专属 | `runSharedQuery(:504)`、`explainPlan(:520)`、`executeCatalogTool(:1194)`、`request(:1233)` |
| 其他源专属 | `redisRequest(:1181)`、`executeRedisReadTool(:1209)`、`nacosRequest(:558)` |
| 通用委派 | `explorerList(:582)`、`explorerRead(:586)`、`handleTemplate(:537)`、`handleKnowledge(:548)` |

- 直接依赖源专属实现：`data-sources/redis/read-operation.ts`（`:51`）、`data-sources/modules.ts`（`:54`）；`redis/nacos/oracle/sql` 的提供者在 `hostModules` 内解析。

## 2. 「新增一个数据源」改动清单（改造前基线）

当前接一个新源，典型要触碰 10–12 个文件：

1. `src/shared/data-sources/registry.ts`（id 清单，单源）
2. `src/shared/data-sources/types.ts`（若新增 family）
3. `src/shared/database-actions.ts`（若需要新的 HTTP action）
4. `src/client/data-sources/<id>.tsx`（客户端模块 + bindings）
5. `src/client/data-sources/registry.ts`
6. `src/client/styles/`（样式分片 + manifest）
7. `src/host/data-sources/<id>/module.ts`
8. `src/host/data-sources/modules.ts`
9. `src/host/data-sources/ai-modules.ts`（若暴露 AI 工具）
10. `src/host/connection-service.ts`（若需要结构化专属入口，当前必然要加方法）
11. `docs/datasource/<id>.md` + `docs/README.md`
12. `test/`（注册一致性 + 连接校验）

**验收指标：P2-2 之后，第 10 项应消失（结构化入口走端口，不再改公共类）。**

## 3. 端口草案

```ts
/** 结构化专属请求：action 的语义由源自己定义，公共层只做准入与记录。 */
export interface SourceNativePort {
  request(input: {
    action: string
    payload: unknown
    generation: unknown
    initiator: 'user' | 'ai'
    owner?: string
    signal?: AbortSignal
  }): Promise<Record<string, unknown>>
}

export interface HostSourceModule {
  // …现有字段
  /** 可选：迁移一个源不等于迁移全部，未迁移的源继续走旧方法。 */
  native?: SourceNativePort
}
```

公共层职责（不迁走）：
- 按 `id` 解析连接、校验 `generation` 是否仍有效、拒绝已关闭连接；
- 只读/写审批闸门（`canAiWrite`、`confirmSitWrites`）；
- 执行记录与回执（`runLifecycle` / `ExecutionStore`）；
- 队列、并发、取消（`ConnectionScheduler` / `AbortSignal`）。

## 4. 迁移顺序与验收

| 步 | 内容 | 验收 | 止损 |
| --- | --- | --- | --- |
| 1 | Nacos：`nacosRequest` 迁入 `native` | `test/nacos-*.test.mjs`、`architecture-consistency` 全绿；新增结构门禁：公共类方法名不得含 `redis\|nacos\|kafka` 前缀 | 出现行为差异立即回滚试点 |
| 2 | 复测改动清单，确认第 10 项消失 | 清单数字前后对比 | 未下降则停止，不继续迁 Redis |
| 3 | Redis：`redisRequest` / `executeRedisReadTool` 迁入端口 | 同上 + `test/redis-*.test.mjs` | 同上 |
| 4 | SQL catalog：另立方案 | — | 不在本方案内 |

## 5. 风险

- **契约变宽**：`HostSourceModule` 多一个可选端口，`modules.ts` 的形状校验要同步，否则新源漏实现不会被发现。→ 在 `test/source-module-contract.test.mjs` 加「声明了 native 就必须有 request」断言。
- **记录字段漂移**：迁移时若把 `owner` / `callId` 传丢，AI 结果归属会错。→ 用现有 `test/ai-result-*.test.mjs` 与 `execution-*` 覆盖，迁移前先确认这些用例能拦住。
- **不做的事**：不按职责把 1720 行拆成 4–5 个类。拆类会同时改持久化格式与执行语义，风险高于收益，需独立方案与独立验收。

## 6. 试点结果（2026-12-05，已完成）

- `ConnectionService.nacosRequest` 已删除，替换为通用 `sourceNative(request)`：按连接方言取模块 `native` 端口，公共层只做 generation 复核、只读闸门、队列与记录包装。
- `HostSourceModule` 新增可选 `native: (deps) => SourceNativePort`；Nacos 的 `NacosService`、预览消费、敏感值保护全部留在 `data-sources/nacos/module.ts`，公共类不再 import `NacosService`。
- 调用方改为通用入口：`connection-api` 的 `nacos-request` 与 `nacos/ai-tools.ts` 都走 `service.sourceNative(...)`；`AiServicePorts` 的 `NacosAiPort` 同步改名。
- 新增结构门禁（`test/structure-gates.test.mjs`）：
  - 公共类不得出现 `redis|nacos|kafka` 前缀的新方法（迁移白名单目前只剩 `redisRequest`，只减不增）；
  - Nacos 结构化入口必须在模块端口上，公共类不得再有 `nacosRequest(`。
- 验收：`npm run check` 全绿；`nacos*.test.mjs` + `ai-*.test.mjs` 共 122 个用例通过。
- 剩余：`redisRequest` / `executeRedisReadTool` 仍在公共类；SQL 的 `explainPlan` / `executeCatalogTool` 属另一形态，按第 4 节第 3–4 步另案处理。门禁只按方法名前缀拦「新增」，拦不住 SQL 语义型入口。
- **第二处残留（未迁，已登记）**：`#readOnlyAction`（`:1335-1342`）硬编码了 `redis-key` / `nacos-*` / `kafka-*` 与 `catalog/browse/table-stats` 的只读名单，属于「公共层理解源语义」的同类问题。迁法应是把只读判定下沉到模块元数据（如 `runtime.readOnly(action, input)`），而不是继续在这张表里追加；本轮不做，避免半迁移。

## 7. 只读判定下沉（2026-12-06，已完成）

- `HostSourceModule.runtime` 新增可选 `readOnly(action, input)`；`runtime-contract.mjs` 校验其为函数（缺省合法）。
- Redis / Kafka / Nacos 各自在 `runtime.mjs` 声明只读集合：
  - Redis：`redis-scan`、`redis-key-suggest`、`redis-metadata` 只读；`redis-key` 在 `operation` 缺省或 `read` 时只读。
  - Kafka：`kafka-topics/describe/peek/groups/group/topic-groups/topic-owners/topic-config/time-offsets/scan` 只读，生产、建删主题、ACL、位点提交均非只读。
  - Nacos：`nacos-*` 中除 `nacos-write`、`nacos-instance-write` 外只读。
- `ConnectionService#readOnlyAction` 改为先取连接方言的 `runtime.readOnly`，未声明时才回落公共兜底（`authorized select`、`maintenance`、`catalog/table-stats/browse`）。公共层不再硬编码 Redis/Kafka/Nacos 动作名。
- 验证：`npm run typecheck` PASS；`redis-*`/`queue*` 119 项、`kafka-*`/`nacos-*`/`connection-permission`/`structure-gates` 210 项全绿。提交 `6ce57d9`。
- 附带修正：`test/kafka-host-probe.test.mjs` 的假 admin 仍按对象解构 `deleteGroups`，与已提交的数组实参不符，按 KafkaJS 真实签名修正（`ddacf3b`）。

**剩余边界债务**：`redisRequest` / `executeRedisReadTool` 仍未迁入 `data-sources/redis` 的 `native` 端口（结构门禁白名单仍只剩 `redisRequest`）；SQL 语义型入口（`explainPlan`、`executeCatalogTool`、`runSharedQuery`）按原计划另案。
