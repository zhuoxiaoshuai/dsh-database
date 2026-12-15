# 类型安全台账

> 记录 `src/**/*.mjs` 逐文件启用 `// @ts-check` 的进展与暂缓理由。
> 规则：不在实现里静默 `@ts-expect-error`；每条暂缓都要有触发条件与下一次动作。

## 已纳入

### `src/host/query-policy.mjs`（2026-12-05）

- 状态：`// @ts-check` 已启用，`tsc -p tsconfig.host.json` 通过。
- 改动：
  - 参数类型走 `Dialect`（`import('../shared/workbench.ts').Dialect`），不再接受任意字符串；
  - `authorizeStatement` / `authorizeSelect` 返回 `AuthorizedStatement`，不再依赖手写声明；
  - `quoteIdentifier` 在无约束分支也会拒绝非字符串（原来会落到方言 `quote()`）。
- 删除：`src/host/query-policy.d.ts`。原因：它把 `dialect` 放宽成 `string`，且导出面缺 `quoteIdentifier`，已经与实现分叉；实现类型化后删掉它，`tsc` 仍全绿（实测）。
- 新增守护：`test/query-policy-surface.test.mjs`（导出面 + 未知方言必须报错）。

## 暂缓（本轮不做，已量化）

| 文件 | 行数 | 探针错误数 | 错误类别 | 暂缓理由 | 下次动作 |
| --- | --- | --- | --- | --- | --- |
| `src/host/connection-worker.mjs` | 239 | 74 | 绝大多数是 `TS7006` 隐式 any 参数（`input` / `dialect` / `signal` / `pool` / 回调参数） | 超过方案止损线（单文件 >50 条） | 先补 `source-runtime.mjs` / `session-manager.mjs` 的边界类型，再回头一次性启用；顺序反过来会反复返工 |
| `src/host/data-sources/mysql/driver.mjs` | 301 | 未探针 | — | 属于驱动内部协议，需先定消息形状 | 与 `redis/index.mjs` 同批 |
| `src/host/data-sources/redis/index.mjs` | 796 | 未探针 | — | 体积大，单独批次 | 最后一批 |

> 探针方法：在文件首行插入 `// @ts-check` 后跑 `npx tsc -p tsconfig.host.json` 统计 `error TS` 数量，探完立即还原（`connection-worker.mjs` 已还原为工作树原状，未留探针）。

## 顺带发现（2026-12-05，已修）

`src/host/shared/limits.mjs` 是 raw copy 解析路径下的门面，工作树新增 `QUERY_RESULT_BUDGET_BYTES` 时只改了 `src/shared/limits.mjs`，门面漏项 → `src/host/query.mjs` 运行期 `SyntaxError: does not provide an export named 'QUERY_RESULT_BUDGET_BYTES'`。本轮全量测试在修复前有 59 个用例失败，其中直接 import `query.mjs` 的文件（如 `test/sql-execution.test.mjs`）已确认由此引起；其余未逐一归因，修复后以全量复跑结果为准。

修复：门面补齐 `QUERY_RESULT_BUDGET_BYTES`、`AI_EXECUTE_MAX_STATEMENTS`；新增 `test/host-shared-facades.test.mjs`，对 `src/host/shared/*.mjs` 与 `src/shared/*.mjs` 做导出集合双向相等断言。这类漏项从「某个 worker 起不来」提前成「测试期失败」。
