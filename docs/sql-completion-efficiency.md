# SQL 补全写作提效（2026-12-21）

## 结论

在现有 SQL 补全链路上增加 5 项日常写 SQL 的提效行为，不引入新设置项，不改 Redis/Kafka 的候选内容：

1. **候选接受后按边界补一个尾随空格**：表、列、关键字、值候选统一由 `source.ts` 在最终 `apply` 中追加。
2. **JOIN 表槽位自动补别名和 `ON ` 脚手架**：`JOIN orders` 接受后得到 `orders o ON `，后续可直接输入 `o.` 补列。
3. **补全列表激活时 Tab 接受候选**：未激活时返回 `false`，继续透传给各编辑器原有 Tab 行为。
4. **补齐关键上下文关键字**：补全列表提供 `AS`、`ASC`、`DESC`，`ORDER BY` 后给出方向关键字。
5. **ORDER BY / GROUP BY / HAVING 支持补全 SELECT 列别名**：`WHERE`、`ON`、`SET` 不提供。

## 具体边界

### 尾随空格与引号

- 引擎候选的 `insert` 保持纯语义文本（如 `FROM`、`orders`），不再硬编码空格。
- 光标位于标识符中间（右侧紧邻字母、数字、下划线、`$`、`#`）时不加空格，保留原有后缀，也不追加别名或 `ON`。
- 光标在已闭合引号内部时不加空格、不追加别名或 `ON`。
- 引号只包标识符本身：`JOIN \`ord` 接受后为 `` `orders` o ON ``；别名和 `ON` 在引号外。
- 右侧紧邻水平空白（空格、制表符）或 `,` `;` `)` `]` `}` `.` 时不加空格；行尾、换行前、操作符、`(` 等 token 前追加一个空格（即使光标后紧跟下一行内容，也保证在本行继续输入时不会与已接受 token 黏连）。
- `apply` 最终值同时进入候选项指纹与对象复用，保持既有选中项稳定逻辑。

### JOIN 自动别名与右侧保护

- 仅 `JOIN` / `STRAIGHT_JOIN` 表槽位生成别名：`FROM`、`INSERT INTO`、`UPDATE` 不自动加别名。
- 普通 JOIN 与 `STRAIGHT_JOIN` 标记 `joinOn`；`CROSS JOIN`、`NATURAL [LEFT/OUTER] JOIN` 只补别名，不补 `ON`。
- 别名规则：`snake_case` 和驼峰分词取各段首字母小写（`order_info` → `oi`），单词取首字母（`users` → `u`）；避开关键字、别名停止词、当前作用域已有表名和别名（自连接 `users` 得到 `u2`）；非 ASCII 表名或无合法首字母回退 `t1`、`t2`…。
- 右侧已有 `ON` / `USING` 时只补别名、不重复 `ON`；右侧已有别名或其他 token（如 `JOIN ord| o ON ...`）时只替换表名，不重复插入别名和 `ON`。
- 右侧已有水平空白（空格/制表符）时保留原有空白，不在空白前再补空格；换行按行尾处理，仍补一个尾随空格。

### Tab 与关键字

- 共享补全交互在最高优先级 keymap 注册 `Tab`，激活时等价 Enter 接受，未激活时透传；保留 `view.composing` 守卫，输入法组合期间不拦截。
- `AS` 在 SELECT 列上下文提供；`ASC`、`DESC` 加入关键字词表，避免被当作隐式表别名，并在 `ORDER BY` 后作为排序方向候选提供。
- `ORDER BY id DESC, i` 这类带方向词后的下一排序项继续按表达式上下文补列。

### SELECT 列别名

- 仅从光标所在语句当前层级的最后一个 SELECT 列表提取（遇到同层 UNION/INTERSECT/EXCEPT/MINUS 重置到后一个 SELECT），括号表达式折叠后识别显式 `AS alias` 与隐式 `expr alias`。
- `SELECT *`、无别名表达式、`COUNT(*)` 不产生伪别名；`COUNT(*) cnt` / `COUNT(*) AS cnt` 提取 `cnt`。
- 仅在 `ORDER BY`、`GROUP BY`、`HAVING` 的表达式候选中加入，`detail` 为 `SELECT 别名`；与真实列同名时真实列优先。插入别名本身，继续应用尾随空格规则。

## 验证结果

以下均在当前工作树执行并通过：

- 测试先行：新增/修改断言在旧实现上运行 `node --experimental-strip-types --test test/unit/host/sql/sql-completion.test.mjs test/unit/host/sql/sql-completion-source.test.mjs test/unit/client/editor-interactions.test.mjs`，11 项失败确认 RED。
- 实现后同一命令：81 项全部通过。
- `npm run test:completion-ui`：MySQL、Oracle、Redis 浏览器验收通过，覆盖 Tab 接受、JOIN 别名 + `ON `、`o.id` 列补全、尾随空格、ORDER BY 别名与 `DESC`、原有方向键/刷新/IME/暗色/右键菜单场景。
- `npm run test:guards`：85 项全部通过。
- `npm run typecheck`：Host 与 Client 类型检查通过。

未运行真实数据库端到端连接；本轮改动只涉及客户端补全候选与共享按键交互，不改变数据库执行链路。

## 补全刷新与方向键选中不变量（2026-12-22 修复）

方向键选中的候选项在元数据刷新时被重置，根因是 CodeMirror 依赖 `Completion` 对象身份恢复选中项，而此前两处把会变化的展示字段当成了身份：

1. **候选项身份含展示字段**：对象复用 key 包含 `detail` / `info` / `boost`。表注释或列详情异步补齐后，同一个候选项被当成新对象，`CompletionDialog.build` 找不到旧选中对象，选中项从当前项回落到第 1 项。
   - 修复：`src/client/completion/option-reuse.ts` 统一按语义身份（`label` / 字符串 `apply` / `type` / `displayLabel` / `section`）复用对象，`detail` / `info` / `boost` 原地更新。SQL source 与 Redis 本地/远端补全共用同一规则，详情变化只更新显示，不再重置选中。
2. **显式与隐式候选指纹口径不一致**：刷新指纹按隐式补全口径计算；用户显式打开一个隐式不提供候选的空槽位（如 `WHERE ` 末尾空格）后，任何缓存事件都会算出空指纹并判定列表变化，触发 `startCompletion` 后 source 又以隐式口径返回空，把列表关掉。
   - 修复：`listedOptions` 的指纹按显式补全口径计算，与用户已打开的候选集合一致，缓存事件不再把列表重启或关闭。

回归覆盖：
- `test/unit/client/export.test.mjs`：展示字段变化时保持对象身份，同时签名更新。
- `test/unit/host/sql/query-pool.test.mjs`：表注释刷新后选中候选对象身份不变且 `detail` 更新；`WHERE ` 显式补全的刷新指纹稳定。
- `scripts/completion-ui-acceptance.mjs`：打开候选列表后异步补齐表注释，方向键当前选中项保持不变且注释显示；`WHERE ` 显式打开列表后触发缓存事件，列表保持打开。

后续修改补全候选字段时，不要把 `detail` / `info` / `boost` 等展示字段重新加入对象复用身份；新增展示字段应同步到 `adoptCompletionOption`。

## 表注释按需加载（2026-12-22 修复）

MySQL / OceanBase MySQL 的表目录走 `SHOW FULL TABLES`，该语句不返回表注释；注释由表统计通道（`SHOW TABLE STATUS` / `information_schema.TABLES.TABLE_COMMENT`）异步合并。之前统计只由对象页/树触发，且首屏只排少量可见表，导致「有的表有注释、有的表补全不显示」。

- `src/client/sql/completion/source.ts` 在表候选上下文（`analyzed.type === 'table'`，或未带限定符的 `keyword`）调用 `ensureTableComments`：对当前 schema 中 `statsStatus` 为空（尚未加载统计）的表请求 `loadTableStats(..., { priority: true })`。
- 统计到达后经现有缓存 emit 与刷新指纹触发补全重算；候选项复用保证选中项不跳，注释写入 `detail`。已 ready/loading/error 的表不重复触发。
- 回归：`test/unit/host/sql/query-pool.test.mjs` 校验表补全触发缺失注释加载并在统计到达后显示注释。

## 补全弹层平滑更新（2026-12-22 修复）

输入字符、左右移动光标或元数据刷新时补全框闪烁，根因是刷新过程中弹层先隐藏或卸载再重建：

1. **缺少同步 `CompletionResult.update`**：每次输入字符 CodeMirror 都把补全结果置为 pending；样式 `.cm-tooltip-autocomplete-disabled` 用 `visibility:hidden` 隐藏整个弹层，50ms 后查询返回才重绘。修复：结果携带 `update` 回调，在当前事务内同步重算候选与 `from/to`，无候选时返回空结果直接关闭，不再进入 pending。
2. **光标移动触发结果重置**：`selection` 事务会被 CodeMirror 视为 Reset，弹层被卸载，随后 `source.requery` 通过 `startCompletion` 50ms 后再打开。修复：补全打开时 `ArrowLeft` / `ArrowRight` 以 `input.type` 语义移动光标并同步重算；向右移动前临时把本轮结果右界扩到文末绕过 `pos > to` 的 pending 判定，紧接着按光标重算回左界（不影响接受候选时只替换光标左侧标识符）。
3. **缓存刷新仍走 `startCompletion`**：列表已 active 时 `source.requery` 改为派发空 `input.type` 事务同步重算，不再先隐藏再显示。
4. 候选项身份忽略 `apply` 尾随空白的差异：光标在词尾/词中切换导致尾随空格有无变化时仍复用同一候选对象，保持方向键选中项。

回归覆盖：
- `test/unit/host/sql/query-pool.test.mjs`：`CompletionResult.update` 同步重算、无候选返回空结果、候选项对象身份保持。
- `scripts/completion-ui-acceptance.mjs`：输入字符、左右移动光标、表注释异步刷新时持续观察补全弹层，断言 DOM 节点未卸载且未出现 disabled/hidden 状态。
## 2026-12-23 优化方案

1. 先锁定跨库同名表、投影别名、限定星号、连续 JOIN 和统计失败的行为，再分别修正。统计队列放弃的余项必须可重试。
2. 补全只优先加载排名靠前的表注释，保留已有注释匹配和冷目录注释搜索。树和对象页继续按原策略后台加载。用模拟目录验证请求数。
3. 合并初查和同步更新的准备路径。已打开列表刷新时复用同一轮候选，保留显式补全、选中项、输入法和取消语义。不更改 SQL 执行、宿主协议及快捷键。

### 落地与边界

本节取代前文“表注释按需加载”的全量优先入队策略。优先窗口固定取排序后的前 24 项，再排除已有注释或统计状态的表。表名输入无匹配或中文关键字无匹配时，利用目录空闲队列分批查找注释。下一次查询、关闭、切换连接、隐藏及销毁时停止后续批次。已入队请求由共享缓存管理。已有匹配时，尚未加载的其他表注释等目录补齐后才参与匹配。

MySQL 模拟驱动、5000 表、目录已就绪且无统计缓存，输入 SELECT * FROM xyz 只匹配 xyz_orders。原先 50 批 SHOW TABLE STATUS，优化后 1 批。空前缀仍返回全部 5000 个候选，初始仅 24 个统计占位。宿主单次 SHOW 依然读取全库统计，无匹配的后台搜索可能继续遍历目录。该结果不代表真实数据库耗时。

SQL 解析共享投影别名判断，JOIN 按本次修饰词决定是否插入 ON，同名表按别名定位所属库。刷新快照仅在一次同步编辑器事务内使用。测试覆盖见 test/unit/host/sql/sql-completion.test.mjs 与 test/integration/client/sql-completion.test.mjs。

## 补全会话修复方案（取代上一节的无匹配兜底）

- 普通前缀只匹配已知表名和现有注释，不发起全目录统计。输入表名时只预热表目录，不把当前前缀当作真实表查列。
- 含汉字的注释搜索由目录缓存按空闲批次补齐，保留首屏候选，命中首批后仍接受后续回包。以当前编辑内容和光标位置为一次搜索的边界，编辑器同步更新和缓存通知共享这次搜索。移动、关闭、失焦、换库及卸载时停止排新批次，保留共享缓存已发出的请求。
- 光标作用域按最近一层解析同名别名，保留未被遮蔽的外层引用。整句预热不裁剪作用域。
- 验证包括代码级读请求计数、跨库及关联子查询、浏览器逐字输入、首末批注释以及光标离开后的请求数。

### 修复结果与验证范围

补全源和编辑器监听器共享同一个位置记录。同一位置收到同步更新和缓存通知时只记录一次进入，换位置即取消后续排批。Esc 后显式打开可以继续搜索。表名和关键字槽位都不发列预取，含汉字且未带库名前缀时才请求目录缓存分批补注释。已发出的统计请求仍会完成，下一次输入可以继续等待同一批数据。

- 5000 张表的模拟 MySQL 目录中，xyznotfound 未命中时统计和列请求均为 0。xyz 命中一张表时统计 1 批，未对 xyz 发出列请求。含汉字的注释搜索仍可能遍历整个目录。
- 浏览器受控场景覆盖 Home 取消、逐字输入、粘贴、Esc 后原地重开、继续输入时复用在途统计。300 张表的首末批候选均可见。后续右键菜单高度断言仍失败，实测 28px，期望 30px。
- 相关测试 295 项通过，类型检查通过。未运行真实数据库与安装版桌面验收。

## 按选择频率排序（2026-12-24）

用户真正接受 SQL 补全候选时记录一次使用：键盘 Enter / Tab、鼠标点击以及编辑器本体接受候选都经 CodeMirror 的 `pickedCompletion` 注解进入同一回调；仅移动选中项、关闭补全或输入关键字不计数。

排序只在原有优先级内部生效，顺序固定为：匹配等级（精确、前缀、词边界、包含、子序列、注释、中性）→ 上下文 `boost` → 选择次数 → 最近使用时间 → 原匹配分 → 名称。因此高频注释命中不会越过前缀命中，高频关键字不会越过 `WHERE ` 空槽位里优先级更高的列；不改变候选集合、插入文本、尾随空格、表别名和 JOIN ON 行为。

使用记录保存在浏览器 `localStorage` 的 `dsh.database.sql-completion-usage`（版本 1，最多 1000 条），超出后按次数、最近使用时间、key 升序清理。表按连接、方言、schema、表名区分；列按连接、方言、真实来源库表、列名区分，表别名变化仍归到同一列；无目录来源的投影/CTE/子查询列不记录；关键字按大写文本全局共享。存储损坏、未知版本或读写失败只降级为内存记录，不影响补全；多个编辑器标签页通过 `storage` 事件同步。不新增设置项或候选徽标。

回归覆盖：
- `test/unit/client/sql-completion-usage.test.mjs`：计数持久化、身份隔离、损坏降级、容量清理与跨标签页同步。
- `test/unit/host/sql/sql-completion.test.mjs`、`test/unit/host/sql/query-pool.test.mjs`：匹配等级、列来源、同等级计数排序、最近使用次序、优先级不可被次数跨越、别名共享与候选项对象复用。
- `test/unit/client/export.test.mjs`：共享补全交互仅对带 `pickedCompletion` 注解的事务回调。
- `scripts/completion-ui-acceptance.mjs`：点击靠后的同前缀表后它排到第一，同时边界命中即使被选也不能越过前缀命中；鼠标点击、Enter、Tab 各只增加一次计数，方向键与 Esc 不计数。
