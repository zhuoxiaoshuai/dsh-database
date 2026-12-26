# 对象列表页搜索统一为模糊查询（2026-12-17）

## 背景

对象列表页的搜索分散在 SQL 表/视图、SQL 查询、命令源查询（Kafka/Redis 对象页签）与 Kafka Topic/消费组四条链路，原先均为「整串不区分大小写包含匹配」，多关键词（空格）、跳字缩写与跨字段查询无法命中；SQL 查询的 `searchTemplates` 还存在 `usageCount` 加分让未命中条目进入结果的问题。

本轮统一为共享模糊匹配口径，客户端与宿主使用同一实现，保证本地即时过滤、服务端搜索与游标分页结果一致。

## 匹配口径

实现：`src/shared/search-match.mjs`（纯函数，客户端、Host `.mjs` 驱动共用）。

- 查询先 trim，按任意空白（含全角空格）拆词，所有词都需命中（AND）。
- 每个词可命中对象任一可搜索字段；字段带权重：名称/标题高于注释/摘要/标签/正文。
- 单词命中优先级与分值沿用 SQL 补全：完全相等（20000）> 前缀（约 15000）> 词边界包含（约 12000）> 普通包含（约 8000）> 按顺序跳字子序列（词长 ≥ 2，约 3000 起）；原有包含命中全部保留并排在子序列之前。
- 单字符只做包含匹配；空/全空白查询视为命中且得分为 0，调用方直接返回原列表。
- 不改变各列表的排序与分页：对象列表保持原顺序，SQL 查询列表仍按用户选择的排序字段展示；服务端既有输入上限保留（Kafka 256 字符）。
- 逐字符线性扫描，不引入正则或外部依赖。

示例：`usr` 命中 `user_account`；`t_order` 命中 `t_order_item`；`user order` 命中 `t_user_order_item`；`订单 usr` 分别命中表注释与表名。

## 覆盖范围

| 链路 | 改动 |
| --- | --- |
| SQL 表/视图对象列表 `src/client/object-home.tsx` | 名称（权重 1）+ 注释（0.45）改用 `matchSearchFields`，`useMemo` 缓存结果 |
| SQL 查询列表 `src/host/sql-template-similarity.ts` `searchTemplates` | 字段权重 title 1 / tables 0.8 / tags 0.7 / summary 0.5 / columns 0.4；保留表名/标签完全命中加分与 archived/connection/dialect 过滤；非空查询未命中条目不再凭 `usageCount` 进入前 30 |
| 命令源查询列表 `src/host/sql-template-store.ts` `searchKnowledge` | title/summary/text/tags 多词模糊匹配；空查询与过滤、返回顺序不变 |
| Kafka Topic/消费组 `src/host/data-sources/kafka/driver.mjs`、`src/client/kafka/catalog-list.tsx` | 服务端列表过滤与客户端即时过滤使用同一匹配器；保留 trim、256 字符截断与分页回执 `search` 字段 |
| SQL 补全 `src/client/sql/completion/engine.ts` | 抽取 `lowerText` / `scoreTextMatch` 到共享模块复用，补全打分与命中区间无变化 |

## 不适用范围（本轮保持）

- **左树 / 导航树搜索**（连接、库、表、查询树与下拉选择器）：属于跨连接导航搜索，含「即时缓存 + 搜索全部」、自动展开与命中计数，界面高亮只支持连续包含；不在对象列表页搜索范围内。
- **Redis Key 搜索**：查询词下推 Redis `SCAN MATCH`，已支持纯文本任意位置包含、多词 AND 与 glob（`* ? []`）；子序列无法用 glob 表达，改成全库 `MATCH *` 客户端过滤存在性能风险。
- **Nacos 配置 / 服务列表**：搜索与分页在 Nacos 服务端（`search=blur`，`*group*` / `*dataId*` 包含匹配，单页上限 100）；子序列需先翻完所有分页，破坏服务端分页。
- **AI / 目录搜索**（`db_list`、catalog kind=tables 等）：既有契约是「按表名包含匹配（不区分大小写）」，Oracle/SQL Server 等由 SQL 下推后再分页；各数据库没有统一子序列下推语法，改应用层过滤需拉全量目录。
- **结果网格查找**：针对查询结果单元格的文本查找（包含/区分大小写/正则），不是对象名搜索。
- **SQL 查询列表「前 30 条再按库过滤」**：`searchTemplates` 先按相关度取前 30，`QueriesPage` 再按当前库过滤；修复需给搜索契约补 `schema` 参数并同步其它调用方，属独立变更。

## 验证

- 新增 `test/search-match.test.mjs`：优先级排序、大小写/中英文/下划线、多词 AND 与跨字段、单字符、空查询、字段权重、Unicode 代理对与区间。
- 新增 `test/object-list-search.test.mjs`：`searchTemplates` 模糊匹配与未命中排除（含 `usageCount > 0`）、过滤条件、`searchKnowledge` 多词模糊、Kafka Topic/消费组模糊搜索与分页回执。
- `node --experimental-strip-types --test test/search-match.test.mjs test/object-list-search.test.mjs test/sql-completion.test.mjs test/knowledge-store.test.mjs test/knowledge-service.test.mjs test/sql-templates.test.mjs test/kafka-group.test.mjs test/kafka-explorer.test.mjs test/redis.test.mjs`：148 项全部通过。
- `npm run typecheck`、`npm run build`：通过。
- `npm test`（全量）：3254 项中 3237 通过、17 失败，失败均为本次改动之前既有问题：15 项来自既有客户端 UI / Redis Worker 基线（`catalog-refresh-scope`、`client-review-b56-b60`、`connection-worker-contract`、`maintenance-ui`、`overlay-menu`、`query-detail-layout`），另 2 项为既有 Kafka UI 改动相关的 `db-table.test.mjs:58`（`kafka/overview.tsx` 标题断言）与 `structure-gates.test.mjs:224`（`kafka/command-builder.tsx` / `quick-create.tsx` 重复常量 `needsGroup`），与本次对象列表搜索改动无关。