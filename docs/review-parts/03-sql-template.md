# SQL 模板子系统 深度评审

> 范围：`sql-template-store.ts`(1546行)、`sql-template-normalizer.ts`、`sql-template-similarity.ts`、`sql-template-lineage.ts`；shared 端 `sql-lex/sql-parse-issue/sql-text/sql-format/sql-batch/sql-experience/sql-receipts`；`knowledge.ts`、`knowledge-sql-request.ts`、客户端 `sql-toolbar-template-picker.tsx`、`sql/completion/*`，以及已删除的 `sql-template-library.tsx`、`sql/use-sql-knowledge.tsx`（按 HEAD 版本评审）。只读评审，未改动任何代码。

## 功能实现问题

- [🔴] `ingestUnpublished` 写入无容量上限校验，可能把库写到 `> MAX_TEMPLATES` 导致整库下次启动判为损坏 — 证据: `src/host/sql-template-store.ts:765-779` 与 `src/host/sql-template-store.ts:1297` → `ingestUnpublished` 仅 `slice(0,20)` 后逐条 `file.templates.push(item)` 即 `#commit`，全程不检查 `templates.length`；而 `ensure()` 在加载时对 `parsed.templates.length > MAX_TEMPLATES` 直接 `throw`。当库已接近 500 条时，一次后台补录即可写出超限文件，下一次任何读写触发 `ensure()` 抛「SQL 经验库无法读取，原文件已保留」，**整个知识库里所有模板/命令/整理批次全部不可用**。影响：可复现的库自锁/不可用。

- [🔴] `merge()` 非 `keepTarget` 分支在 `await` 后用陈旧快照提交，丢失并发更新 — 证据: `src/host/sql-template-store.ts:928`(clone) → `:966`(await normalizeSqlExperience) → `:1004`(`#commit(file)`) → `merge` 在 `structuredClone(this.ensure())` 与最终 `#commit` 之间 `await` 了异步解析，但提交用的是 `await` 前克隆的 `file`，期间若后台 `#enrich`（`src/host/sql-template-store.ts:1439-1471`）或其它 publish 完成 `#commit`，本次会把它们的 `normalizedSql/fingerprint/features/title` 回写覆盖（last-writer-wins）。`publish` 在 `:815` 有「await 后重新克隆」防护，`merge` 缺失。影响：合并落盘可能悄悄覆盖刚补解析成功的特征，且被覆盖条目不会再被补解析。

- [🟡] 单条脏记录使整库 `ensure()` 失败，无逐条降级恢复 — 证据: `src/host/sql-template-store.ts:1295-1312`、`sanitizeStoredTemplate:1500-1501`、`sanitizeStoredKnowledgeItem:1534-1535` → `try/catch` 把 `map(sanitizeStoredTemplate)` 中任一条 `throw`（如 `id`/`familyId` 非法）整体吞成「无法读取」。一条被外部工具改坏 / 旧版本残留的记录会拖垮全部条目。影响：鲁棒性差，单点损坏放大为全库不可用。

- [🟡] 标识符是否加引号会改变规范化文本，导致同义 SQL 不精确合并 — 证据: `src/host/sql-template-normalizer.ts:105`（quotedIdent 原样 push 含反引号/双引号）、对照 `:107-114` 裸标识符路径 → `` SELECT * FROM `users` `` 归一为 `SELECT * FROM \`users\`` 而 `SELECT * FROM users` 归一为 `SELECT * FROM USERS`（Oracle）或 `... users`（MySQL），二者 `normalizedSql` 不同，`similarTemplates` 的 `exact`（`src/host/sql-template-similarity.ts:102`）与 `#findExactPublished`（`src/host/sql-template-store.ts:1410`）都判为不同，不会自动合并，仅给 0.99/相似。影响：同义查询在库里裂成两条，削弱「相同判定」语义；与注释中「同样的语义必须得到同样的字符串」(`sql-template-normalizer.ts:80`) 自相矛盾。

- [🟡] MySQL 表名大小写处理不一致：fingerprint 区分大小写、相似度不区分 — 证据: `src/host/sql-template-normalizer.ts:112`（mysql 分支保留原样）、`fingerprintOf` 直接 `features.tables.join`(`:156-164`) 未小写，对照 `jaccard` 先 `toLowerCase`(`src/host/sql-template-similarity.ts:44-45`) → 仅大小写不同的两张同名表，指纹不同（不合并）但 jaccard=1（判相似）。影响：自动合并与相似提示对大小写的判断口径不一致，跨 Linux 区分大小写的库尤其容易误判。

- [🟡] 多进程无文件锁，`#commit` 原子替换为 last-writer-wins，静默丢弃并发进程写入 — 证据: `src/host/sql-template-store.ts:1342-1357`、`src/host/json-file.ts:31-32`（`atomicWriteFileSync` 先 temp 再 rename） → 写盘原子，但 `#file` 仅进程内缓存，`#commit` 直接覆盖磁盘文件，没有任何 `O_EXCL`/advisory lock 或 mtime 比对。两个插件实例同时持有同一 `knowledge.json` 时后写者覆盖前者全部条目。影响：多实例/多窗口场景数据丢失。

- [🟡] 每次加载对每条命令经验重算 `analyze` 并覆盖持久化 `fingerprint`，解析规则升级会改变历史去重结果 — 证据: `src/host/sql-template-store.ts:1534-1543` → `sanitizeStoredKnowledgeItem` 忽略存档 `fingerprint/analysis`，对 `value.text` 调 `knowledgePolicies.get(sourceId).analyze(text)` 重算。一旦某 source 的 `analyze` 实现变化，库里既有条目指纹漂移，原「相同」分组随之改变；且每条都重算属加载期重复计算。影响：可重现性差 + 加载开销。

- [🟡] `locateUnparsed` 与归一化用两条不同 import 路径获取 `splitStatements`，当前同实现但存在漂移隐患 — 证据: 存储侧 `src/host/sql-template-store.ts:17`(`../shared/sql-lex.ts`) 用于 `:220,715`；归一化侧 `src/host/sql-template-normalizer.ts:8`(`./query-policy.mjs`) 用于 `:231`，而 `query-policy.mjs:4-5` 又按 dialect 转发到 `mysql/oracle policy.mjs`(`src/host/data-sources/mysql/policy.mjs:8`、`oracle/policy.mjs:5`)，二者目前都 re-export `sql-lex` 的同一实现 → 若将来某方言覆写 `splitStatements`（解析语句边界），则 `draft.unparsed` 是按方言切分产生、`locateUnparsed` 却按 lex 通用切分定位，行/语句序号会对不上。影响：边界告警定位可能错位，且缺乏单一事实源。

- [🟡] 数字归一吞掉前导点等边角，可能与点号列引用混淆 — 证据: `src/host/sql-template-normalizer.ts:123-128`（`.` 后接数字即进入数字分支，`[\d.]+` 贪婪消费）→ `t.1`（少见但合法/动态列）被消费为 `T:n` 而非 `T . :n`，`.` 不再作为独立 token，`NO_SPACE_AFTER`(`:60`) 的 `.` 规则在此路径失效。影响：极个别 SQL 的归一文本不直观；对去重一致性影响有限（同输入同输出）。

- [🟡] 相似度阈值「魔法数」分散且语义不一致 — 证据: `src/host/sql-template-similarity.ts:121`(`>=0.35` 入榜)、`:107`(指纹相同=0.99)、`:117`(未解析封顶 0.49)，但客户端过滤用 `<0.97`(`src/client/sql/use-sql-knowledge.tsx:546`) 隐藏「已够高」的命中，而 create 落盘又仅按 `exact` 自动合并(`src/host/sql-template-store.ts:745-746`) → 三处阈值（0.35/0.49/0.97/0.99/1.0）语义各自定义、无集中常量。影响：列表展示与「会不会被自动合并」的用户预期易脱节；调参需改多处。

- [🟢] MyBatis `${}` 原值替换未识别为占位（按字符拆词）— 证据: `src/host/sql-template-normalizer.ts:92-97` 仅对 `#{}` 特判，`${col}` 落到通用路径拆为 `$ { COL }` → 行为可接受（不同 `${}` 不并），且模板子系统只存储/归一不执行，不构成注入面。仅作记录。

- [🟢] 注入面收敛良好（正面）— 证据: `src/shared/knowledge.ts:5`(打开不执行、执行再走源策略)、`src/client/knowledge-sql-request.ts:20`(16 MiB 上限)、`src/shared/sql-batch.ts:130-133`(未知写不静默重放) → 模板/经验保存全程不调用数据库，执行路径独立复用宿主 policy，归一化本身对 SQL 无副作用。

## 架构设计问题

- [🔴] `sql-template-store.ts` 1546 行单文件承担过多职责 — 证据: `src/host/sql-template-store.ts` 单类 `SqlTemplateStore`(`:346`) 同时包含：SQL 模板 CRUD、**非 SQL 命令经验** CRUD(`publishKnowledge:377`/`archiveKnowledge:401`/`clusterKnowledge:411`)、整理工作流(`proposeTidy:570`/`applyTidy:593`/`rejectTidy:611`)、合并(`merge:911`/`unmerge:1028`)、标题迁移(`planTitleMigration:1070`/`applyTitleMigration:1109`)、文件 IO/升级备份(`#commit:1342`)、反序列化清洗(`sanitizeStoredTemplate:1500`/`sanitizeTidies:1474`)、以及血缘 re-export。影响：难测试、难定位回归、任何改动都需触碰巨型文件；命令经验与 SQL 模板耦合在同一容量池 `MAX_TEMPLATES`(`:96,385,816`)。

- [🟡] `#applyTidyChange` 把「SQL 模板整理」与「命令经验整理」两套语义纠缠进一个方法，且变量命名误导 — 证据: `src/host/sql-template-store.ts:1156-1225`，`const sql = isSqlDataSourceId(sourceId)`(`:1157`) 实为布尔却命名为 `sql`，后续 `sql && after`、`sql ? file.templates : file.commands`、`item as SqlTemplate`/`as KnowledgeItem` 反复分支(`:1177,1185-1208,1215-1219`) → 一个 ~70 行方法靠布尔 `sql` 在两种实体类型间切换。影响：可读性/可维护性差，分支遗漏即静默错配。

- [🟡] 归一化产物 `NormalizedTemplate` 同时携带「特征」与「建议标题/标签/摘要」，但 store 又自建一套标题生成 — 证据: normalizer 输出 `suggestedTitle/suggestedTags/suggestedSummary`(`src/host/sql-template-normalizer.ts:32-44,192-196`)，而 store 另实现 `generatedTemplateTitle`(`src/host/sql-template-store.ts:121-127`) 与 normalizer 里 `suggestedTitle` 逻辑(`:192`) 重叠但措辞不同（normalizer 用英文 `SELECT xxx`，store 用中文 `查询 xxx`），并在 `#enrich:1460` 同时比对两者以判定标题是否「系统起的名」。影响：标题语义双源、需靠比对旧值兼容，易漂移。

- [🟡] 客户端入口 `sql-template-library.tsx` / `use-sql-knowledge.tsx` 已在工作区删除（迁移进行中），但 store/dispatch 仍按旧动作面暴露 — 证据: `git status` 标记两文件为 `D`，`src/client/sql-template-library.tsx`(HEAD 仅 `:1-8` 转调) 与 `src/client/sql/use-sql-knowledge.tsx`(HEAD 612 行) 已从磁盘移除；而 `src/host/data-sources/sql-knowledge.ts:37-146` 仍完整暴露 `template-*` 动作，`src/host/knowledge-provider.ts:5` 的 `SqlKnowledgePort` 仍 pick 全部方法。影响：评审窗口内前后端处于重构中间态，存在「无消费方的 action」与重复 UI 逻辑残留风险，需确认新 `workspace/knowledge/*` 已接管。

- [🟡] 可测性集中在 store 层，normalizer/similarity/lineage 缺独立单测 — 证据: 仅 `test/sql-templates.test.mjs`(28 个用例) 覆盖；`latestPublishedByFamily`/`isWritableLineageHead`(`src/host/sql-template-lineage.ts:13-15`) 与 `markAmbiguousLineages`(`:18-27`) 的 O(n²)、版本歧义恢复等关键逻辑无直接断言。影响：纯函数被埋在大 store 用例里，回归定位慢。

- [🟢] 传输层与存储层解耦良好（正面）— 证据: `src/host/data-sources/sql-knowledge.ts` 只做 dispatch/校验，业务全部委托 store；`src/client/knowledge-sql-request.ts` 用 ndjson 流 + 回执恢复，与模板归一逻辑完全分离。结构清晰，仅校验重复见冗余节。

## 冗余(代码/设计/校验)

- [🟡] `splitStatements` 存在多个定义/转出口，事实源不唯一 — 证据: 真正实现 `src/shared/sql-lex.ts:114-121`；经 `src/host/data-sources/sql-policy-common.mjs:1-3` re-export；`src/host/data-sources/mysql/policy.mjs:8`、`oracle/policy.mjs:5` 再 re-export；`src/host/query-policy.mjs:4-5` 按方言转发；客户端另有 `src/client/sql/completion/engine.ts:412-455` `splitSubStatements`（按顶层关键字再切）。影响：四处出口同一函数 + 一处并行实现，改名/改语义易漏改，且执行切分与补全切分是两套规则。

- [🟡] 注释/字符串扫描重复实现：normalizer、sql-experience、completion 各写一遍 region 遍历 — 证据: `canonicalSqlExperience` 自带 `joinTokens`+分词(`src/host/sql-template-normalizer.ts:67-145`)；`sql-experience.ts` 的 `protectedRegions`/`stripSqlComments`/`sqlExecutableCore`(`src/shared/sql-experience.ts:9-48`) 又各自 while+`skipRegion` 遍历；`completion/engine.ts:60-80` `tokenize`+`skip` 再实现一份。三者都基于 `skipRegion`，但脱敏/折叠/保留规则各写各的。影响：可执行注释保留规则(`/*!`,`/*+`,`/*M!`)在 `sql-template-normalizer.ts:64` 与 `sql-experience.ts:7` 重复定义，需同步维护。

- [🟡] 精确匹配逻辑在相似度模块与 store 各写一遍 — 证据: `src/host/sql-template-similarity.ts:102-106`(`exact = normalized === item.normalizedSql` / `fingerprint === draft.fingerprint`) 与 `src/host/sql-template-store.ts:1407-1411`(`item.fingerprint === draft.fingerprint || item.normalizedSql === draft.normalizedSql`) 表达同一「相同」判据，分别用于「提示相似」和「自动合并落盘」。影响：判据分叉时「界面说不合并、落盘却合并」之类不一致。

- [🟡] `#enrich` 对同一 SQL 同时跑 `draftSqlExperience`(同步归一) 与 `normalizeSqlExperience`(异步解析+归一)，双重归一 — 证据: `src/host/sql-template-store.ts:1443-1444` → `cheap = draftSqlExperience(...)` 仅用于 `:1460,1465` 比对旧标题/摘要，`draft = await normalizeSqlExperience(...)` 又重算一遍 `normalizedSql`(`normalizeSqlExperience:189`→`finishDraft:189`)。影响：每条补解析都做两遍 canonical，浪费 CPU（热路径）。

- [🟢] `sql-knowledge.ts` 的连接/方言归属校验与 store `#assertTarget` 重复 — 证据: `src/host/data-sources/sql-knowledge.ts:12-34` 对 publish/get/archive/merge/unmerge 反复 `store.get(...).connectionId !== connectionId`/`item.dialect !== id` 校验；store 内部 `#assertTarget`(`src/host/sql-template-store.ts:1241-1244`)、`#assertVersion`(`:1246-1254`) 再做一次。影响：双重校验本身是 defense-in-depth，但 get 两次 `ensure()`/`find` 属重复查找开销。

- [🟢] `preview` 对同一草稿跑两次 `similarTemplates` 全量扫描 — 证据: `src/host/sql-template-store.ts:664` 与 `:666` 分别 `similarTemplates(draft, published)` 取 exact 与取列表；可缓存一次结果。影响：预览高频路径多一轮 O(templates)。

- [🟢] normalizer 死分支 / 重复常量 — 证据: `src/host/sql-template-normalizer.ts:58` `TWO_CHAR_OPERATORS` 含 `'::'`，但 `:130` 已先于 `:138` 命中 `::`，使该集合里的 `'::'` 永不可达；`KEYWORDS` 集合 `'desc'` 在 `:52` 与 `:56` 重复定义（Set 去重，无功能影响但属冗余）。影响：可读性，误导后续维护者以为 cast/`::` 走 pair 路径。

- [🟢] `O(n²)` 血缘/可见集计算在多处对全表重复遍历 — 证据: `src/host/sql-template-lineage.ts:26`（`ambiguous.some(...)` 嵌套全表）、`isWritableLineageHead`→`lineageHead`(`:8-14`) 每次线性扫描，被 `latestPublishedByFamily`(`src/host/sql-template-similarity.ts:141-143`) 包裹，后者又被 `visibleTitles`(`src/host/sql-template-store.ts:154`)、`#rebuildIndex`(`:1388`)、`search`(`:447`)、`archive`/`merge` 高频调用。影响：库接近 500 条时每次落盘/查询做平方级扫描，叠加可感知（容量小尚可接受）。
