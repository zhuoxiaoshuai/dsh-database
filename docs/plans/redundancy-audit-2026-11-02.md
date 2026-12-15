# 全量冗余与一致性审计（2026-11-02）

本轮把项目按「代码 / 架构 / 文档 / 构建分发 / 测试 / 六个数据源模块 / 连接协议」拆成 9 个只读审查面并行审计，逐条给出行号证据。本文只记录可由 `文件:行号` 复核的结论，并区分「已执行」「待人工处理」「仅建议」。

## 一、已执行的清理

| 目标 | 释放 | 依据 |
| --- | --- | --- |
| 根目录 `.tmp-*.log` × 27、`debug-626202.log`、`dsh-database.tgz`（alpha.12.15 旧包） | 942 KB | `.gitignore` 已排除；均为 10-08/10-09 一次性验收重定向 |
| `.tmp/`（329 文件） | 2.2 MB | 本地临时产物 |
| `jdbc/target/`（16 文件，含 3 份同尺寸 jar） | 1.0 MB | `jdbc/.gitignore` 已排除，`build-ob-jdbc.mjs` 会重建 |
| `.npm-cache/`（474 文件） | 297.0 MB | 项目内 npm 缓存，应在用户目录 |
| `.trae-html-share-packages/`（5 个近重复 HTML zip） | 6.9 MB | 同一批设计稿的多次导出 |

**未执行**：`artifacts/`（4,313 个测试报告目录，22.6 GiB）。环境的安全删除策略要求单轮删除不超过 50 个对象且必须进回收站，23 GB 无法满足，需要人工执行：

```powershell
# 保留 artifacts/maven（OB 构建的本地 Maven 仓库，build-ob-jdbc.mjs:15 依赖它）
Get-ChildItem G:\ai\DSH\dsh-database\artifacts -Directory |
  Where-Object Name -ne 'maven' | Remove-Item -Recurse -Force
```

## 二、确认的冗余（按层）

| 层 | 位置 | 判定 | 量 |
| --- | --- | --- | --- |
| 样式 | `src/client/style.css` 66 个死类 | 确认 | 131 行选择器 / 13.9 KB；其中 73 行整行死。删除后必须重跑 `node scripts/gen-database-css.cjs` 同步 `style-css.ts` |
| 源码 | `src/client/table-structure.tsx` | 确认 | 64 行中只有 `catalogLabels`/`catalogValue`（`:7-8`）被 `field-detail-pane.tsx:5` 使用，`TableStructure`(`:18`)/`CatalogRows`(`:9`)/`CatalogSection`(`:13`)/`LazyCatalogSection`(`:58`) 全死 |
| 源码 | `src/shared/workbench.ts:373-375` `newTab` | 确认 | 3 行，零引用（`QueryTab` 类型仍被 `:229` 使用，不要连带删） |
| 源码 | `src/client/png.d.ts` | 确认 | 4 行；`src` 下已无任何图片文件 |
| 常量 | `32768` 重复定义 | 确认 | 单一来源 `src/shared/limits.mjs:9`；重复于 `sql-template-normalizer.ts:34`、`sql-template-store.ts:602,880,881` |
| 常量 | Kafka 读超时 `30000` | 确认 | 5 处（`kafka/driver.mjs:172,301`、`inspection.mjs:57,103`、`operation-scope.mjs:27`），其中 `inspection.mjs` 两处形参从不被调用方传入 |
| 常量 | 文本截断上限 `240` | 确认 | `knowledge-tidy.ts:28`、`sql-template-store.ts:34` |
| 函数 | `clipName` / `clipTags` / `clip` / `clipPreview` | 确认 | `ai-tools.ts:77` 与 `sql-catalog-operation.ts:10`；`knowledge-tidy.ts:30-37` 与 `sql-template-store.ts:39-46` |
| 函数 | `assertKafkaTopic`/`assertKafkaGroupId`、`parseTopic`/`parseGroupId` | 确认 | `src/shared/kafka-command.mjs:81-105`，逐行同构 |
| 函数 | `writeError`(OB) vs `writeDriverError` | 确认 | `oceanbase-oracle/driver.mjs:82-85` vs `sql-write-error.mjs:2-9` |
| 字典 SQL | OB 复制 Oracle | 确认 | `oceanbase-oracle/catalog.mjs:37,40` ≡ `oracle/catalog.mjs:86,88`；`ob/maintenance.mjs:7` ≡ `oracle/sql-shared.mjs:3` |
| 解析器 | Oracle ANTLR 引导代码 | 确认 | `oracle/policy.mjs:10-19` 与 `template-ast.ts:152-172` 逐字重复；标识符规范化另有一份 `policy.mjs:35` |
| 包装文件 | `mysql/oracle` 的 `explorer.ts`/`knowledge.ts` | 确认 | 4 个文件各 2 行，只做 `sqlXxxProvider(id)` 转发；OB 已在 `module.ts:13` 内联同样的事 |
| 脚本 | 5 个 knowledge 验收脚本 | 确认 | `knowledge-{archive,order-ui,stop-transport-ui,tidy-order-ui,tidy-ui}-acceptance.mjs`，796 行，`package.json` 未登记、无任何文件 import、CI 不跑 |
| 脚本 | `scripts/dsh-database-exe.cs` | 确认 | 3.3 KB，零引用；`plugin-installer` 无任何 `.cs` 加载逻辑 |
| 测试 | `test/query-retry.test.mjs` | 确认 | 14 个断言全部恒真：`query-pool.mjs:13` 的 `shouldRetryReadonlySelect()` 无参数判断、永远返回 `false` |
| 测试 | 8 个 `*-repair.test.mjs` | 确认 | 按提交批次而非模块命名，与模块测试 100% 语义重叠；23 个失败用例中 9 个落在这批文件里，说明已无人维护 |
| 验收 | 7 份 knowledge UI 验收脚本 | 确认 | `knowledge-order:1-120` 与 `knowledge-terminal-retention:1-120` 逐行比对只差 2 行；7 份相同的 `partial` fixture 字面量 |
| 验收 | UI 启动器 | 确认 | 28 个脚本各自复制 `chromium.launch({channel:'msedge'})`，无共享 launcher |
| 根目录 | `screenshots.json` | 待确认 | 195 B，`git` 已跟踪，全仓零引用；可能被仓库外的发布工具读取 |
| 锁文件 | `pnpm-lock.yaml` + `pnpm-workspace.yaml` | 确认已死 | `pnpm-lock` 缺 11 个现有依赖（kafkajs、yaml、parse5 等），`node_modules` 无 `.pnpm`，CI 用 `npm ci`；删除前需把 `oracledb:false`/`esbuild:true`/`minimumReleaseAge:0` 的意图迁到 `.npmrc` 或文档 |

## 三、分发形态：插件包与 standalone 包共用一份产物

这是本轮唯一的结构性问题，不是散落废文件。

`package.json` 的 `files` 覆盖 `lib/` 全部 92 个文件，其中：

| 类别 | 内容 | 原始 |
| --- | --- | --- |
| 插件模式真正执行 | `index.js` 718 KB、`client.js` 3.46 MB、worker 与 `data-sources/*.mjs` 547 KB | **4.50 MiB** |
| standalone 专用 | `preview/preview.js` 4.50 MB、`preview.css` 127 KB、`serve.js` 717 KB、`launch.js` 5 KB | **5.10 MiB** |
| 纯冗余 | `licenses/oceanbase-client-2.4.11-sources.jar`（源码包，从不上 classpath） | **1.00 MiB** |
| 合规文本 | `LGPL-2.1.txt`、`Apache-2.0.txt`、`THIRD-PARTY-NOTICES.md` | 0.04 MiB |

即插件用户下载 12 MiB，其中 **6.10 MiB（50.8%）永远不会执行**。

关键澄清（推翻上一轮判断）：`lib/preview` 不是开发夹具，而是 standalone 网页版的 UI —— `preview/index.tsx` 只有 5 行，复用 `DatabaseWorkspace` 并传 `preview` 属性，`src/launch.ts:98` 在未检测到 DSH profile 时启动它。React 内联是独立网页的必需，无法 external。

另外两个可独立处理的体积项：

- `lib/index.js`(718 KB) 与 `lib/serve.js`(717 KB) 有 **97.7% 的模块重合**（159/162 模块交集），因为 `serve.ts:9-11` 与 `host/register.ts:3-5` 各自 bundle 了同一批服务。esbuild 双 entry + `splitting` 可省约 684 KB 原始 / 170 KB 压缩。
- `sources.jar` 由 `build-ob-jdbc.mjs:16` 的 `cp('jdbc/licenses', ...)` 整目录搬运带入；`package-closure.mjs:21` 硬断言其存在，删文件需同步改断言。LGPL §6 允许以「书面要约 + 源码地址」替代随包提供源码。

## 四、审查中发现的缺陷（不是冗余，但优先级更高）

| 级别 | 位置 | 问题 |
| --- | --- | --- |
| P0 | `src/host/data-sources/redis/index.mjs:377-392`（同 `:352-357`、`:365-369`） | 内容槽以 JS 字符串下发、标识槽以 latin1 字节下发，非 ASCII 值被二次编码：编辑中文 Hash/List/Stream 值会静默写坏。删除路径用 `member()` 能匹配，编辑路径不能，是同一槽位两套语义的直接证据 |
| P0 | `src/host/nacos-worker.mjs:8-10` | `new NacosHttpClient(...)` 在 `try`（`:11`）之外，非法 host/port/protocol 会以「数据库驱动初始化失败，请检查插件依赖」误报，并被归类为 `operation` 而非 `configuration`，坏配置会被反复重连 |
| P0 | `src/host/request-timeouts.mjs:25` → `source-runtime.mjs:96,111` | 人工 SQL 全链路无超时（`Infinity` 不建 timer），实际含 MySQL（文档只提 Oracle/OB）。一条 `SELECT SLEEP(9999)` 会永久占用读配额与 Worker |
| P0 | `src/host/connection-service.ts:1114` | 回执结算只比对 `this.#entry(id) !== entry`，不比对 generation；`#retireGeneration`（`:682-687`）原地保留 entry 身份，因此退休后 30 秒等待窗口内的迟到回执会被当作有效结果写入执行记录 |
| P0 | `src/host/kafka-worker.mjs:13` + `data-sources/kafka/execution.ts:16` | SIT 写入门只在 host 单点；worker 解构时丢弃 `policy`，纵深防线空转 |
| P1 | `src/client/data-sources/kafka.tsx:23-34` | `confirmPublish` 用 `JSON.parse` 失败时静默降级为「目标待校验」仍返回确认框，确认内容可能不含真实目标 |
| P1 | `src/host/data-sources/mysql/maintenance.mjs:54` + `mysql/driver.mjs:118` | MySQL 的 `verifyIdentity()` 是空实现，identity 为 `['plugin', username]` 不含服务端标识，审批到执行之间的换实例检测对 MySQL 完全失效 |
| P1 | `src/host/data-sources/oceanbase-oracle/sql.mjs:5` | NUMBER/DATE/TIMESTAMP 列声明支持 `contains`，`browse.mjs:19-22` 会生成 `"AMOUNT" LIKE '%3%'` |
| P1 | `src/host/data-sources/oceanbase-oracle/index.mjs:12` | `discardOnTimeout` 不认 `ETIMEDOUT`（`driver.mjs:30` 实际抛的码），超时会话带着未结束的 Statement 回池 |
| P1 | `src/shared/worker-protocol.ts:7,14-36` | `failure` 字段被生产（`source-runtime.mjs:117`）但校验器不检查、host 不消费；`retryable`(2 处)、`reason`(4 处) 未声明也无消费方 |
| P1 | `src/host/connection-service.ts:776,820,1236` | 恢复被 `busy`/`MAX_LIVE` 拒绝后 `recoveryBlocked` 永久置位，20 连接满载时离线连接不再自动恢复 |
| P1 | `test/structure-gates.test.mjs:297` | client→host 门禁只扫 `src/client`，`src/shared/cell-value.ts`、`primary-keys.ts`、`oracle-literal.ts` 反向依赖 host 且被浏览器端消费，门禁全绿。`host/data-sources/oracle/temporal.mjs`（含 `ALTER SESSION`）已被打进 `lib/client.js` |
| P2 | `src/host/connection-service.ts:149` | 目录并发是 `(1, 20, 1, 4)`，前台可达 20，与文档「总并发 4」不符（本轮已改文档，未改代码） |
| P2 | `src/password-protector.ts:27` | DPAPI `maxBuffer` 128 KiB 与 `protectedCa` 上限 128 KiB 冲突，base64 膨胀后大 CA 保存必然 ENOBUFS |
| P2 | `src/host/data-sources/redis/index.mjs:575` vs `:26` | 库列表上限 128，但 DB 号允许到 65535：129 号库只能在命令台切换，树上永远看不到 |
| P2 | `jdbc/` 整目录未入库 | `git ls-files jdbc` = 0，而 `build.mjs:47` 无条件调用 `build-ob-jdbc.mjs`（无 mvn 即 throw）→ 干净 clone 上 `npm run build` 必然失败 |
| P2 | `npm test` 当前为红 | 实测 1,268 例：1,234 pass / 23 fail / 11 cancelled，耗时 154.9 s。9 个失败在 `*-repair` 文件 |

## 五、被推翻的既有判断

| 原判断 | 实际 |
| --- | --- |
| `maintenance-review.tsx` 存在但零引用 | 工作区已删除（未提交），`git status` 显示 `D` |
| `workspace-registry.ts` 只被测试使用 | HEAD 中 `workspace-sources.tsx:5` 是生产引用；该文件已随重构删除 |
| `data-grid.tsx` 是 300+ 行 God File | 只有 165 行，且是薄壳组件 |
| `src/host/shared/{limits,connection-permission}.mjs` 是冗余 | 是 `build.mjs:57,59` raw-copy 的路径镜像，被 `structure-gates.test.mjs:46-52` 强制保留（`docs/cleanup-facades.md` 已记录） |
| `lib/preview` 是开发夹具浪费体积 | 是 standalone 网页版 UI，React 内联必需；问题是「两种分发形态共用一包」，不是打包方式 |
| `index.js` 与 `serve.js` 重复 68% | 实测 97.7% 模块重合（按行多重集），比原判断更严重 |
| 六个数据源是样板复制 | 同名文件最高相似度 43%（`index.mjs` mysql↔oracle），`driver`/`policy`/`catalog` 均 <15%，多源扩展是真抽象 |
| `src` 有 428 个源文件只测 171 个 | 按 import 闭包可达 399/426；真实缺口是「加载但无断言」与「断言写在会漂移的 repair 文件里」 |

## 六、后续顺序建议

1. **先修 P0 的四条**（Redis 编码、Nacos 构造位置、人工 SQL 超时、回执 generation 校验）。这些会造成数据损坏或连接泄漏，优先级高于任何冗余清理。
2. **把 `jdbc/` 提交入库**，并给 `build.mjs:47` 加「jar 已存在则跳过」判断，否则干净 clone 无法构建。
3. **修红**：解散 8 个 `*-repair.test.mjs`（顺带消掉 9 个失败），删除 `test/query-retry.test.mjs`。
4. **拆分发**：`lib/preview` + `serve.js` + `launch.js` 移出插件包（-5.10 MiB），`sources.jar` 改为书面要约（-1.00 MiB），双 entry 合并（-684 KB）。
5. **清代码冗余**：`style.css` 66 个死类（重跑 CSS 生成）、`table-structure.tsx`、`newTab`、`png.d.ts`、常量收敛、4 个包装文件。
6. **收敛测试组织**：15 个 repair/isolation/contract 并入模块测试；7 份 knowledge UI 验收合并为参数化 runner（约 -1,130 行）。

## 附：环境限制说明

本轮的批量删除被安全策略限制为「单轮 ≤50 个对象且必须进回收站」，因此 `artifacts/` 的 22.6 GiB 未被清理，需要人工执行第 1 节的命令。清理 `artifacts` 时务必保留其下的 `maven/`（452 文件 / 21.7 MB），那是 OB 构建的本地 Maven 仓库。
