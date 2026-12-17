# 工作集上送接口与 AI 干扰项修复（2026-12-17）

对应问题清单：工作集（dsh-workset）联调后交回 6 条发现。本轮按「核心语义以 dsh-database 为准、对 workset 只改上送接口、避免过度设计、减少模型干扰项」处理。

## 边界（明确不做）

- 不改方案语义：方案不限定连接；不实现 `scope` 硬过滤 / 越界拒绝；不改 `resolveV2Target` 离线按需登录；不改 `planFieldDefaults`；不改 `db_status` 全量返回行为。
- 不新增工具参数、配置项、持久状态或登录失败冷却缓存；不引入 SQL 解析依赖。
- workset 侧提示词模板的措辞由对方按其插件声明口径修正。

## 改动

| # | 项 | 改动 |
| --- | --- | --- |
| 1 | 提示词路径去噪 | `src/host/register.ts` 的 `WorksetTreeNode`、`src/index.ts` 的 `WorksetFieldOption` 增加 `promptLabel`；文件夹用纯名（未分组用「未分组」），连接用连接名，`toWorksetFieldOption` 透传；UI `label` 保持不变（含计数与状态） |
| 2 | scope 口径对齐 | `src/index.ts`：字段 `label` 改「建议连接（仅提示）」，`description` 写明只作优先提示、方案不限定连接；`key/type/options/expose` 不变 |
| 3 | 脱敏按列定位源列 | `src/host/ai-redaction.ts`：移除 `queryColumnsReliable` 整包判定，新增 `selectListSources`（顶层 SELECT 列表词法扫描 + 子查询/CTE 选中项并集 + 全星号按结果列名）；按列取「结果列名 + 源列 token」规则命中与 credential floor 的最强动作 `omit > mask > allow`；UNION、混合星号、列数不一致继续 fail-closed 全列 omit |
| 4 | db_list search 统一 | `src/host/data-sources/oracle/catalog-statement.mjs`：tables + search 删除列名 `all_tab_columns` EXISTS 分支，只按 `object_name` 包含匹配，params `[schema, search]`；`ai-tools-v2.ts` 与 `sql-catalog-operation.ts` 文案统一为「SQL 按表名包含匹配（不区分大小写）」 |
| 5 | needsEnvironment | `src/index.ts`：`WorksetEntriesLike.register` 增加 `needsEnvironment?: boolean`，注册时传 `true` |
| 6 | 登录失败回执 | `ai-v2-target.ts` 的 `markLoginFailure` 与 `ai-tool-registration.ts` 路由登录失败统一附 `loginFailed: true`；`ai-tool-contract.ts`：不明文案的登录失败归类 `connection-missing`，`phase=check` 的 `connection-missing` 回执 `retryable:false`，`next` 指 `db_status` 并明确「不要立即重试同一目标」；缺密码文案识别补上「未保存密码」 |

## 测试

- `test/ai-redaction.test.mjs`：翻转旧「别名/COUNT 全列 omit」断言为按源列脱敏；新增 COUNT(*)、别名、JOIN、WHERE 子查询、派生表别名、SELECT *、UNION/混合星号（仍 omit）、`password AS x` floor 用例。
- `test/workset-scope-field.test.mjs`、`test/workset-registration.test.mjs`：断言 `promptLabel`、新 label/description、`needsEnvironment === true`。
- `test/oracle-table-search.test.mjs`（新增）：Oracle 表搜索 SQL 不含 `all_tab_columns`、仅按 `object_name` 匹配。
- `test/ai-v2-login-attribution.test.mjs`：新增「Connection lost」登录失败 → `connection-missing` / `retryable:false` / `db_status` + 不复用原调用提示；「登录后仍未就绪」回执同样 `retryable:false`。

## 验证命令与结果

- `npm run typecheck`：通过。
- 定向测试（`ai-redaction`、`workset-scope-field`、`workset-registration`、`ai-tools-registration`、`ai-v2-login-attribution`、`ai-v2-next-surface`、`ai-v2-target-attribution`、`oracle-table-search`、`host-security-review-fixes`）：全部通过（62 + 10 项）。
- `npm test`（全量，2026-12-17）：3196 通过 / 16 失败；其中 1 项（`host-security-review-fixes` 的 `ordinary` 用例 SQL 列数 2 与 columns 1 不匹配，属既有夹具失配）已改为匹配的 `SELECT note FROM users` 并复验通过；其余 15 项均为未触碰的客户端 UI / published Worker 既有失败（`catalog-refresh-scope`、`client-review-b56-b60`、`maintenance-ui`、`connection-worker-contract`、`overlay-menu`、`query-detail-layout`），与本次改动文件无交集。
- `npm run docs:check`：既有版本文案不一致（README 写 1.0.57、package.json 为 1.0.67）导致失败，与本次改动无关。