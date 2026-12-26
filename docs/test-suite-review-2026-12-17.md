# 测试体系评审与重设计方案（2026-12-17）

本文按 `docs/code-review-charter.md` 做只读评审与设计：**不改变产品行为，不自动迁移任何测试文件**。后续迁移按 §4.10 批次逐批确认、逐批回滚。

## 1. 评审基线

| 项 | 值 |
| --- | --- |
| 仓库 / HEAD | dsh-database @ `13712de` |
| 工作树 | 111 modified / 26 untracked（含 `test/` 下 25 项）。结论对应 **2026-12-17 17:57–18:10 工作树快照**，不代表已提交版本；评审期间另有进程写入 `test/ai-v2-prompt-budget.test.mjs`，未计入基线 |
| 运行时 | Windows / Node v22.23.2（`package.json` engines >=24，CI 使用 Node 24） |
| 评审对象 | `test/*.test.mjs` 344 个、44,206 行；`test/helpers*` 10 文件；`test/fixtures/` 26 文件 |
| 旁证对象（未深审） | `scripts/` 中 74 个验收类脚本（16,388 行）；`scripts/verify-modules/` 16 文件（14,488 行） |
| 执行基线 | `node --experimental-strip-types --test --test-concurrency=1 test/*.test.mjs` → **3217 用例，3200 通过，17 失败，0 跳过，698.8 s（约 11 分 39 秒）** |

不在本轮范围：src 产品功能正确性、真实数据库与桌面端安装、README 与能力矩阵真值、验收脚本逐文件审计。本机测量期间存在另一个测试进程并发运行，耗时只作量级参考。

### 1.1 基线红灯归类（17 条，全部已复现）

| 文件 | 失败数 | 表现 | 归类 |
| --- | --- | --- | --- |
| `catalog-refresh-scope.test.mjs` | 1 | 读 `cell-detail-viewer.tsx` 正则不匹配（实现已改写） | 测试实现失败·源码文本断言 |
| `maintenance-ui.test.mjs` | 3 | 读 `object-workspace.tsx` / `style.css` 正则不匹配 | 测试实现失败·源码文本断言 |
| `overlay-menu.test.mjs` | 1 | 读 `style.css` 正则不匹配 | 测试实现失败·源码文本断言 |
| `query-detail-layout.test.mjs` | 1 | 读 `cell-detail-viewer.tsx` / `style.css` 正则不匹配 | 测试实现失败·源码文本断言 |
| `client-review-b56-b60.test.mjs` | 2 | 手写 hook runtime 桩图漂移，`TypeError: Cannot read properties of undefined (reading 'target')` | 测试实现失败·私有运行时 |
| `client-review-b56-b60.test.mjs` | 1 | 源码文本断言「统一外壳应提供刷新动作」 | 测试实现失败·源码文本断言 |
| `connection-worker-contract.test.mjs` | 8 | Redis worker 原生 fixture：`ENOTFOUND fixture` / 10 s `Worker contract deadline` | 环境待复核（当前 Node 22.23.2；CI 为 Node 24，标 `NOT_RUN(Node 24)`） |

**17 条中 0 条是行为断言失败**：7 条源码文本、2 条私有运行时、8 条环境待复核。这正是本方案要解决的失效模式（假红 + 掩盖真实回归信号）。

## 2. 结论摘要

**测试的问题不是数量不够，而是组织方式按“迭代批次”堆积**：文件按哪一轮评审/修复建立，而不是按被保护的行为契约建立。结果是定位难、重复覆盖、源码文本断言与手写运行时蔓延、全量反馈 11.6 分钟。

**值得保留、重设计不应丢掉的资产**：

- `test/helpers/ai-tool-harness.mjs`：真实注册层 + 受控服务、分离计量（modelCalls / dispatch / driver）；
- 真实 worker 子进程 fixture（`test/fixtures/*-worker.mjs`）与 SQLite 真实驱动用例；
- 表驱动雏形（`dialect × environment` 循环）、golden 契约快照意识（`ai-tool-baseline.v1.json`）；
- Windows 临时目录清理重试（`helpers.mjs`）；
- `docs/verification-matrix.md` 明确的 `NOT_RUN` 文化，与本方案一致。

**问题总表：**

| 编号 | 级别 | 问题 | 关键证据 |
| --- | --- | --- | --- |
| T-01 | P0 | 按迭代批次命名/归档，同一行为散落多处 | 19 个批次命名文件（161 用例）；31 文件含日期（119 处）；4 文件含 `B-xx`（36 处）；git 月新增：09 月 85、10 月 49、**12 月 211** |
| T-02 | P0 | 源码/样式文本正则断言替代行为验证 | 至少 24 个文件读 `src/`、`scripts/`、`style.css` 文本做 `assert.match`；12–14 个文件不 import 任何生产代码；基线 7 条红灯因此产生 |
| T-03 | P0 | 手写 hook 运行时/桩模块图与实现强耦合 | 3 个文件各自内嵌 esbuild + React hook runtime + 手写 `require` 映射；基线 2 条 `TypeError` |
| T-04 | P1 | 巨型复合用例、压缩写法、命名失序 | 单用例最高 48 断言；52 个用例体含 ≥3 处 `; assert`；`describe` 使用数 0；约 2725 英文标题 / 81 中文标题；4 组跨文件重名 |
| T-05 | P1 | 重复覆盖与契约多份实现 | 同一“计划变化→不派发”场景 26 用例 / 5 文件；`ai-v2-next-*` 4 文件围绕同一契约；47 文件跨 ≥3 个 src 域；215/344 文件不用任何共享 helper |
| T-06 | P1 | 分层缺失、反馈回路低效 | 单队列 `--test-concurrency=1` 全量 698.8 s；无 unit/contract/integration 入口；19 文件改 `process.env`；UI 验收 74 脚本与单测口径脱节 |
| T-07 | P1 | 历史记录固化为门禁 | `structure-gates` 永久锁定 22 个已删路径；断言 `src/approval-ledger.ts` 不存在；标题带 `B-57`/`F3-03`/`P0`/`review fixes:` |
| T-08 | P2 | 覆盖台账缺失、失败未分类 | 无 source→test 归属台账；直接 import 覆盖 326/657 src 文件（50%，非覆盖率）；17 条红灯未按产品/测试/环境分类 |

## 3. 问题详情

### T-01 迭代批次命名取代行为归属（静态确认）

- 19 个以评审/修复/批次命名的文件：`review-fix-2026-11-26`、`review-fix-data-sources`、`engineering-review-fixes`、`frontend-review-fixes`、`host-security-review-fixes`、`client-review-b56-b60`、`root-repair`、`three-functional-repair`、`connection-complete-repair`、`host-boundary-repair`、`kafka-repair`、`oceanbase-repair`、`sql-grid-boundary-repair`、`transport-boundary-repair`、`architecture-state-repair`、`tab-regressions`、`receipt-root-causes`、`acceptance-false-green-remaining`、`b28-browser-startup-cleanup`。
- 单文件横跨多个域，文件名无法预测内容：
  - `root-repair.test.mjs`（19 个用例定义）跨 document revision、workspace 迁移、存储加密、execution store、receipt、query pool、Oracle 统计、MySQL 锁 5 个 src 域；
  - `three-functional-repair.test.mjs` 跨 MySQL 连接池、目录会话、行值转换、流预算、Host 维护、worker revive；
  - `host-security-review-fixes.test.mjs` 跨脱敏、window handoff、执行释放、密钥缓存、知识整理、工作区迁移、DDL 对账、AI 导入；
  - `catalog-refresh-scope.test.mjs` 文件名是 schema 刷新，却含 cell-detail-viewer、schema-tree-node、workbench-shell 的文本断言。
- 影响：找回归落点靠记忆；拆分/退役无从判断；每轮迭代继续新开文件，规模只会增长（12 月单月新增 211 个文件）。

### T-02 源码文本正则断言替代行为验证（已复现）

- 至少 24 个文件用 `readFileSync` 读生产源码/样式/脚本文本后做 `assert.match`/`assert.doesNotMatch`；其中 12–14 个文件不 import 任何 `src/` 代码，只做文本检查。
- 典型：`catalog-refresh-scope.test.mjs:71-101`（对 `cell-detail-viewer.tsx` 等 4 个文件做 15 条正则断言）；`maintenance-ui.test.mjs`（54 条正则）；`connection-tree.test.mjs`（61 条正则）；`overlay-menu.test.mjs` 对生成后的 `style.css` 做 CSS 正则；`acceptance-false-green-remaining.test.mjs` 对 `scripts/region-ga08-09/*.mjs` 做正反匹配。
- 双向失效：
  - **假红**：基线 7 条红灯全部是“行为未必变，实现文本变了”；文案/类名/结构等价重构都会打红。
  - **假绿**：正则只匹配写法，不验证运行结果；例如“编辑态搜索回车跳转”只检查 `event.key === 'Enter' && canEdit` 后出现 `jumpToMatch()`，不证明查找真的跳转。
- 影响：维护成本高且不能作为证据。按章程 §3.2/§4.5，这类断言不能承担行为保持证明。

### T-03 私有测试运行时与手写桩图（已复现）

- `client-review-b56-b60.test.mjs`、`query-result-frame-keep-body.test.mjs`、`tab-regressions.test.mjs` 各自内嵌一套 esbuild `transform` + 手写 React hook runtime + `require` 映射；另 4 个文件也直接调用 esbuild `transform`。
- `client-review-b56-b60.test.mjs` 手写映射了 10 多个内部模块，产品组件新增一次读取即崩溃（基线 706/707：`undefined.target`）——失败不是断言而是桩图漂移。
- 影响：这类用例保护的是“实现恰好长这样”，重构必红；且每个文件各自维护一份假 React，修复成本高、真假难辨。

### T-04 用例粒度与可诊断性（静态确认 + 已复现）

- 单用例断言数最高 48（`database-ai.test.mjs`），6 个用例 >25 断言；`ai-v2-cross-source.test.mjs` 34 用例 207 断言。
- 52 个用例体把多条 `assert` 用分号串在一行（如 `root-repair`、`three-functional-repair`）；失败只给行号，无法定位子契约；前一条断言失败会遮住后面的契约。
- 全库 `describe` 使用数 0，344 个文件全扁平；约 2725 英文标题 vs 81 中文标题（14 个文件混用）；标题带迭代编号（`B-57`、`F3-03`、`P0`、`review fixes:`）；4 组同名用例分布在两个文件。
- 影响：失败信息可读性差；一个用例同时承诺多个契约，无法安全修改；风格不统一抬高 AI 与人工阅读成本。

### T-05 重复覆盖与契约多份实现（静态确认）

- “计划变化/取消时零派发、worker untouched” 出现 26 个用例、分布在 `ai-v2-gate-async`、`ai-v2-gate-business`、`ai-v2-gate-dispatch-guard`、`ai-v2-plan-guard`、`ai-v2-workset-dispatch` 5 个文件；“worker untouched/idle” 15 用例 / 4 文件。
- `ai-v2-next-contract`、`ai-v2-next-executable`、`ai-v2-next-gate`、`ai-v2-next-surface` 4 个文件从不同角度重复承诺“next 必须可执行且在作用域内”。
- 47 个文件 import ≥3 个 src 域；215/344 文件不使用任何共享 helper（`helpers.mjs` 仅 2 个函数）。
- 影响：一个契约有 N 份事实来源，改行为要同步改 N 处，漏一处就产生“补丁上的补丁”。

### T-06 分层缺失与反馈回路（静态确认）

- L1 纯函数、L2 契约、L3 受控集成、真实子进程 worker、源码守卫、TSX 假渲染全部混在扁平 `test/*.test.mjs`，没有 `test:unit` / `test:contract` / `test:integration` 入口与预算。
- `npm test` 强制 `--test-concurrency=1` 单队列全量 698.8 s；19 个文件直接改 `process.env`，跨文件共享可变状态使并发不可用（是否全部恢复未核实）。
- UI 验收另有 74 个脚本（16,388 行）与 `verify-modules`（14,488 行），与单测无共同契约定义；部分单测又用正则重复“验证”同一批 UI 文案。
- 影响：无法快慢车道；红灯无法归层；新增一个回归需要等待全量。

### T-07 历史记录固化为门禁（静态确认）

- `structure-gates.test.mjs` 的 `REMOVED` 名单永久锁定 22 个已删路径；`redis-target.test.mjs:293` 断言 `src/approval-ledger.ts` 不存在；`ai-tool-baseline.v1.json` 以 v1 命名。
- 影响：门禁文件变成只增不减的历史台账；后来者无法判断哪一条仍是有效契约；真正的架构不变量被淹没。

### T-08 可追溯性与失败分类（静态确认 + 已复现）

- 无 source→test 的 owner 台账。静态直接 import 覆盖 326/657 个 src 文件（client 97/308、host 162/257、shared 62/86）——这不等于覆盖率，但说明无法从台账回答“某模块的行为由谁锁定、哪里是缺口”。
- 基线 17 条红灯没有产品/测试/环境分类；其中 8 条 Redis worker fixture 在 Node 22.23.2 下超时，CI 用 Node 24，应在 Node 24 复核（`NOT_RUN(Node 24)`），不能混进“产品红”。
- 影响：质量不可定量；重构前无法证明“旧行为已被锁住”。

## 4. 重设计方案

### 4.1 目标与原则

1. **按被保护的行为契约组织**：文件名 = 受测模块/能力；迭代批次只存在于 commit message 与变更说明。
2. **行为优先**：断言可观察结果（返回值、状态、副作用、调用与不调用）；禁止用源码/样式文本正则代替行为（§4.8 登记的结构不变量除外）。
3. **五层分离**：单元 / 契约 / 受控集成 / 架构守卫 / 真实环境与 UI 验收，各有目录、入口、依赖边界与耗时预算。
4. **一测一契约、失败可定位**：标题写清条件与期望；AAA 结构；错误路径同时断言错误形态与副作用；表驱动生成独立用例。
5. **单一测试基础设施**：临时目录、受控服务、worker fixture、TSX 加载器统一放 `test/support/`，禁止用例内复制私有运行时。

### 4.2 五层模型

| 层 | 目录 | 职责 | 依赖 / 替身边界 | 入口 | 目标耗时（待校准） |
| --- | --- | --- | --- | --- | --- |
| L1 单元 | `test/unit/**` | 纯函数与领域规则：policy、plan/DML/DDL、parser、formatter、校验 | 无 IO、无子进程、无真实计时器；同步 | `npm run test:unit` | ≤ 15 s |
| L2 契约 | `test/contract/**` | 注册表、工具面、schema、协议、存储格式、golden 快照、依赖边界 | 真实注册/纯模块；无子进程 | `npm run test:contract` | ≤ 30 s |
| L3 受控集成 | `test/integration/**` | 真实 ConnectionService / ExecutionStore / SQLite / worker fixture / 受控服务下的生命周期、取消、重试、代次、回执、竞态 | 真实组件 + `test/support` 替身 + 临时目录 | `npm run test:integration` | 其余 |
| L4 架构守卫 | `test/guards/**` | 少数结构不变量（清单制，≤ 8 文件） | 只允许依赖图/清单/生成物校验 | `npm run test:guards` | ≤ 10 s |
| L5 真实环境 / UI | 暂留 `scripts/`（后续单独 A 类收口） | 浏览器 UI、真实数据库、宿主与安装验收 | Playwright / 真实实例 | `test:behavior`、`test:ui`、`test:live:*` | 分开报告 PASS/FAIL/NOT_RUN |

快车道 `npm run test:fast` = unit + contract + guards（PR 每轮）；`npm test` 全量（合并前 / nightly）。L5 不混入 `npm test`。

### 4.3 目标目录

```
test/
  unit/
    shared/            # expect, execution, limits, sql-lex ...
    host/              # dml-plan, ddl-plan, query-policy, redaction, parsers ...
      dialects/        # mysql / oracle / postgres / sqlite / sqlserver / oceanbase ...
      ai/              # plan 规则、next 规则、参数校验、结果投影 ...
      redis/ kafka/ nacos/
    client/            # grid-copy, grid-search, schema-cache(内存态), 表单校验 ...
  contract/
    ai-tools/          # 工具面、baseline 快照、注册契约
    data-sources/      # registry、provider contract、源模块契约
    host/              # worker 协议、存储格式、结果边界
    boundaries/        # client/host 依赖边界、facade 清单
  integration/
    host/              # 连接生命周期、执行存储、回执、恢复、迁移
    sql/               # sql 执行、manual sql、文本执行、补全目录
    dialects/          # sqlite / oracle / postgres / sqlserver / oceanbase / tidb
    redis/ kafka/ nacos/
    ai/                # ai-v2 gate / approval / workset / cross-source
    client/            # 仅限必须进程内的 TSX 行为（统一走 support/tsx-harness）
  guards/              # 架构与生成物守卫（清单登记）
  support/             # helpers.mjs + helpers/* 合并；唯一允许的测试基础设施
  fixtures/            # 受控 worker、快照、UI fixture（保持现有位置，减少搬迁风险）
```

其余约 300 个领域命名清晰的文件按“受测对象所属层/域”直接入位，文件名不变；只有批次命名文件与内容-文件名不符的文件需要改名或拆分（见 §5、§6）。

### 4.4 命名与书写规范

| 项 | 规范 | 禁止 |
| --- | --- | --- |
| 文件 | `kebab-case`，`<subject>.test.mjs`；subject 为模块或能力；镜像 `src/` 域 | 日期、`B-xx`、`F3-03`、`repair`、`review`、`regressions`、批次词 |
| 分组 | 同一 subject 多场景用 `describe('<subject>', ...)`；独立契约不强行合并 | 344 文件全扁平、无归属 |
| 标题 | 英文三段式：`<subject>: <condition> → <expected outcome>`；注释可中文 | `B-57 ...`、`review fixes:`、`P0 ...`；中英混写同一文件 |
| 粒度 | 一个 `test` 一个契约；断言 ≤ ~10 条；多组输入用 `for (const row of CASES) test(name, ...)` 生成独立用例 | 分号链式 `; assert`；单用例 20+ 断言混合多场景 |
| 结构 | AAA；失败路径同时断言错误形态 + 副作用/状态 | 只断言抛错、不查状态；捕获后放过 |
| 替身 | 来自 `test/support`；真实协议失败形态（错误 + 污染结果） | 用例内联 esbuild/React runtime；`readFileSync` 读 `src/` 断言 |
| 标题语言 | 英文标题 + 中文注释（与现有多数一致） | 新写中文标题（保持单一语言） |

### 4.5 改造样例

**（1）表驱动场景矩阵（替代 5 个文件里的 26 条重复场景）**

```js
const MUTATIONS = [
  ['revision-bump', { revision: 2 }, 'PLAN_STALE'],
  ['target-drop', { targets: [] }, 'TARGET_DROPPED'],
  ['cancel', { cancelled: true }, 'PLAN_CANCELLED'],
]
const WAIT_POINTS = ['login', 'catalog-read', 'approval', 'dispatch-queue']

for (const point of WAIT_POINTS) {
  for (const [name, mutate, code] of MUTATIONS) {
    test(`aiV2 plan guard: ${name} during ${point} → zero dispatch, ${code}`, async (t) => {
      const f = await harness.session(t, { holdAt: point })
      const pending = f.call('database_execute_sql', { sql: 'UPDATE records SET id = 2' })
      f.plan.mutate(mutate)
      f.release(point)
      const settled = await pending
      assert.deepEqual(f.worker.dispatched(), [])
      assert.equal(settled.error.code, code)
    })
  }
}
```

**（2）一测一契约 + 副作用断言**

```js
test('ai-v2 plan guard: revision bump during SQL write approval → zero dispatch', async (t) => {
  const f = await harness.session(t, { approvals: 'hold' })        // arrange
  const pending = f.call('database_execute_sql', { sql: 'UPDATE ...' })
  f.plan.revise({ revision: 2 })                                   // act
  f.approve()
  const settled = await pending
  assert.deepEqual(f.worker.dispatched(), [])                      // assert: 外部动作
  assert.equal(settled.error.code, 'PLAN_STALE')                   // assert: 可观察结果
})
```

**（3）替换源码文本断言（三选一，按性质）**

- 文案 / 类名 / 布局不是契约 → 删除；确需保护时在 `scripts/ui-behavior.mjs` / `ui-region-gate` 用真实 DOM 几何断言（已有 `overlapArea`、宽度断言设施）。
- 脚本判定逻辑（`regionVerdict`、`missingFixtureDom`、运行时诊断转失败项）→ 抽成导出纯函数，合成输入做红/绿双向测试——参照 `test/doc-truth-gate.test.mjs` 对 `evaluateReadmes` 的既有做法：

```js
test('region verdict: zero checks is N/A, never PASS', () => {
  assert.equal(regionVerdict([{ verdict: 'N/A' }]), 'N/A')
  assert.equal(regionVerdict([]), 'N/A')
  assert.equal(regionVerdict([{ verdict: 'PASS' }, { verdict: 'N/A' }]), 'PASS')
  assert.equal(regionVerdict([{ verdict: 'PASS' }, { verdict: 'FAIL' }]), 'FAIL')
})
```

- 传输字段透传（如 worker `errno`/`sqlState`）→ 让受控 worker 返回该错误，断言序列化结果字段，而不是读源码确认赋值语句存在。

**（4）私有 hook runtime 的处置**

- 首选移到 `scripts/ui-behavior.mjs`（真实浏览器，已有 30+ 行为项与报告产出）；
- 确需进程内验证的纯 hook/状态机，只用 `test/support/tsx-harness.mjs` 的唯一实现；
- 判据：如果一个用例必须靠替换十几个内部模块才能跑，它不属于单测层。

### 4.6 共享支撑层 `test/support/`

| 模块 | 来源 | 说明 |
| --- | --- | --- |
| `temp-dir.mjs` | `helpers.mjs` `temporaryDirectory` | 保留 Windows 重试清理 |
| `connection.mjs` | `helpers.mjs` `connectionInput` | 连接输入构造器 |
| `ai-harness.mjs` | `helpers/ai-tool-harness.mjs` | 真实注册层 + 受控服务 |
| `worker-harness.mjs` | `connection-worker-contract` 内联 spawn + `fixtures/*-loader.mjs` | worker 子进程启动、10 s deadline、消息等待 |
| `tsx-harness.mjs` | 3 个文件内嵌 runtime 收敛 | 唯一 esbuild transform + 模块映射入口 |
| `with-env.mjs` | 新增 | 包装 `process.env` 修改并在 `t.after` 恢复，为并发创造条件 |
| `fixtures/` | `test/fixtures/` 保持原位 | 受控 worker、golden 快照、UI fixture |

规则：新 helper 只能加在 `test/support/`；修改 `process.env` 必须走 `with-env`；临时目录必须 `t.after` 清理。

### 4.7 入口、CI 与速度预算

`package.json` 新增（保留现有全量 `test`）：

- `test:unit` / `test:contract` / `test:guards` / `test:integration` / `test:fast`（前三者）
- `test` = `pretest` + 全量 `test/{unit,contract,guards,integration}/**/*.test.mjs`
- L5 维持现有 `test:behavior`、`test:ui*`、`test:live:*` 脚本

CI（Windows / Node 24 保持现状）：

- `check` 作业保留 `npm run check`；拆层完成后把 `npm run test:fast` 作为 PR 快车道，`npm run test` 放合并前/夜间；
- 失败输出必须带层、文件、用例名；报告需保留 `NOT_RUN` 与失败分类，不用全量数字概括（章程 §3.3）。

### 4.8 守卫与结构不变量清单（L4）

只保留可由故障注入证明会红的少量不变量，登记在 `docs/testing-strategy.md`（实现时新增）：

1. `client-dependency-boundary`：`src/client` 不得静态依赖 `src/host`；
2. `facade-allowlist`：仅 `docs/cleanup-facades.md` 登记的 facade 允许单一 re-export；取消 `REMOVED` 历史黑名单；
3. `package-runtime-closure`：发布包闭包与 `files` 白名单一致；
4. `doc-truth`：文档真值（现有 `doc-truth-gate` 模式，合成输入双向验证）；
5. `execution-target`：SQL 目标必须经 `executionTargetSchema` 解析（现有 `execution-target` 收窄为依赖图/调用检查）；
6. `test-organization`（新增）：第 4.4 节的目录/命名/静态文本断言禁令由守卫自动检查，并用一个临时违规样本证明会红；
7. `style:build:check` 生成物无漂移（已有脚本，保留为 gate 不计入守卫文件数）。

### 4.9 覆盖台账

新增 `docs/test-coverage-map.md`（迁移时生成）：每个 `src/` 模块一行 → 所属层、owner 测试文件、未覆盖原因（若空）。模板：

| src 模块 | 层 | Owner 测试 | 状态 | 备注 |
| --- | --- | --- | --- | --- |
| `src/host/dml-plan.mjs` | L1 | `test/unit/host/dml-plan.test.mjs` | 已覆盖 | — |
| `src/client/cell-detail-viewer.tsx` | L5 | `scripts/ui-behavior.mjs` | 已覆盖（行为） | 删除原文本断言后确认 |
| `src/client/er/...` | — | — | 未覆盖 | 缺行为用例，登记不补造 |

台账用于回答“谁锁定了这条行为”，不以覆盖率百分比结案。

### 4.10 迁移路线（6 批，每批独立验证、独立回滚）

| 批次 | 内容 | 完成判据 |
| --- | --- | --- |
| 0 准备 | 新增 `docs/testing-strategy.md`；建 `test/support/` 与 `test:unit/contract/guards/integration` 脚本骨架；写 `test-organization` 守卫（先 RED） | 守卫对现有违规样本报红；现有全量结果不变 |
| 1 机械搬迁 | 344 文件按层/域 `git mv`，只改 import 与 fixture 相对路径；修批次 0 守卫误报 | 用例总数（3217）不变；失败集合与基线 17 条一致（逐条核对） |
| 2 拆批次文件 | 19 个批次文件按 §5 去向拆分合并，删除空壳文件 | 每拆一个文件前后：对应行为用例集合一一映射；总数只增不减；无行为断言被删 |
| 3 去掉文本断言 | 按 §6 处置：删除非契约文本断言 / 抽函数行为化 / 移 Playwright；处理基线 7 条文本红灯 | 文本断言文件清零（守卫 allowlist 归零或仅剩登记项）；基线 7 条红灯消除或转行为断言 |
| 4 去重与矩阵化 | ai-v2 plan 场景矩阵（26→1 矩阵）、`ai-v2-next-*` 合并、共享 harness 收敛 | 重复场景清零；每个矩阵行独立 pass/fail；用例数下降但覆盖行为集合不变（附映射） |
| 5 粒度与命名 | 拆 >25 断言用例；分号链改多行/多用例；统一标题（英文三段式 + describe）；改内容-文件名不符 | `test-organization` 守卫通过；不再有 `B-xx`/日期标题 |
| 6 台账与门禁收尾 | 生成 `docs/test-coverage-map.md`；CI 分层；8 条 Redis worker 用例在 Node 24 复核并记录结论 | 快车道 ≤ 60 s（实测校准）；台账覆盖全部 src 模块；复核结论 `PASS` 或 `NOT_RUN` 落表 |

### 4.11 目标状态验收标准

1. `npm test` 0 源码文本行为断言、0 批次命名文件、0 私有 hook runtime 副本；
2. `test/` 顶层仅 `unit/ contract/ guards/ integration/ support/ fixtures/`；
3. 每个文件可追溯到受测模块/能力；每个用例一个契约，失败信息能直接定位；
4. 基线 17 条红灯逐条有结论：行为化改写 / 删并说明 / Node 24 复核结论；无静默跳过；
5. 覆盖率台账覆盖全部 `src/` 模块，缺口显式登记；
6. 守卫 ≤ 8 个且各自有故障注入证明；`test:fast` 目标 ≤ 60 s（迁移后实测校准并写回）；
7. 迁移全程不改变产品行为，不引入新测试框架或依赖；
8. L5 结果继续按层分开报告 `PASS/FAIL/NOT_RUN`。

## 5. 批次文件去向（19 个文件）

| 现文件（用例数） | 主要覆盖 | 目标归属 | 动作 |
| --- | --- | --- | --- |
| `review-fix-2026-11-26`（4） | tarball 选择、`clipSql`、AI 截断引导 | `integration/host/launch-tarball`、`unit/shared/execution`、`unit/host/ai/tool-result` | 拆分退休 |
| `review-fix-data-sources`（11） | MySQL policy、Redis 字节解析、Kafka 只读/内部主题/环境/导出/分区/删除、manual 预算、Redis 原子命令 | `unit/host/dialects/mysql-policy`、`unit/host/redis/*`、`unit/host/kafka/*`、`integration/kafka/*`、`integration/sql/manual-sql` | 按源拆分 |
| `engineering-review-fixes`（7） | 包脚本、CI diff base、changed-files、CSS 检查只读 | `unit/scripts/changed-files`、`guards/package-scripts` | 行为化改写 |
| `frontend-review-fixes`（4） | TSV 引号、Redis 草稿数值、schema 刷新取消、补全十六进制转义 | `unit/shared/export-tsv`、`unit/client/redis/*`、`unit/client/schema/schema-cache`、`unit/client/completion` | 拆分合并 |
| `host-security-review-fixes`（10） | 脱敏、window handoff、执行释放、密钥缓存、tidy、迁移、DDL 对账、AI 导入、执行归属、tarball 排序 | `integration/host/{redaction,window-handoff,execution-release,saved-credentials,knowledge-tidy,workbench-migration,ddl-reconcile}`、`integration/ai/{import-boundary,execution-scope}`、`unit/host/launch-tarball` | 拆分 |
| `client-review-b56-b60`（8） | B-57 Oracle ref 释放、B-58 用量计数、B-59 分组部分失败/刷新、B-60 统计缓存代次 | `integration/client/workspace/*`（共享 `tsx-harness`）或 `scripts/ui-behavior.mjs`；文本断言按 §6 删除 | 重写 |
| `root-repair`（19） | 文档修订原子性、v1 迁移、存储加密、恢复、容量、回执、query pool、Oracle 统计、MySQL 锁 | `integration/workspace/{execution-document,migration}`、`integration/host/{storage,execution-store,receipts}`、`integration/sql/query-pool`、`integration/dialects/{oracle,mysql}`、`unit/client/grid` | 拆分合并 |
| `three-functional-repair`（11） | MySQL 连接/池/目录失联、行值转换、流预算、EXPLAIN/SHOW、Host 二进制写、worker revive | `integration/dialects/mysql-{connection,stream,worker-revive}`、`integration/host/maintenance-binary` | 拆分 |
| `receipt-root-causes`（1） | 原生部分回执恢复 | `integration/host/receipts` | 合并 |
| `tab-regressions`（11） | tab store/runtime/预算/TabHost/错误边界；1 条“旧架构删净”文本断言 | `unit/client/workspace/tab-{store,policy,budget}`、`integration/client/tab-host`（共享 harness）；文本断言见 §6 | 拆分重写 |
| `acceptance-gates`（10） | anchors、mutation ledger、standalone manifest、package files、NOT_RUN、pre-stage 报告 | `contract/scripts/*`（对导出判定函数做合成输入测试） | 重写归位 |
| `acceptance-false-green-remaining`（8） | B-31 区域三态、B-32 fixtureDom、B-34 运行时诊断退出码 | 抽纯函数后入 `unit/scripts/*`；`guards` 仅保留结构项 | 重写 |
| `architecture-state-repair`（4） | 文档控制权/超限拒绝、生命周期 unknown 保持 | `integration/workspace/execution-document`、`integration/host/lifecycle` | 拆分 |
| `connection-complete-repair`（16） | 密码保护期退出/移动、登录策略、资源恢复、取消结算、HTTP 拒绝、预算、回执许可 | `integration/host/connection-{lifecycle,resource-pool,folders,recovery,carrier,receipts}` | 拆分 |
| `host-boundary-repair`（11） | SQL 回执身份、HTTP 失败身份、manual 直通、恢复、进度回执 | `integration/host/{sql-receipt-identity,manual-sql-route,recovery}` | 拆分 |
| `kafka-repair`（12） | 二进制 key/value、批量停止点、tombstone、建主题、offset 变更竞态与取消 | `integration/kafka/{produce,offset-mutation,topic-create,document}` | 拆分 |
| `oceanbase-repair`（8） | OB 超时、字符/列元数据、保护列、权限字典 unknown | `integration/dialects/oceanbase-{deadline,metadata,privilege,unknown}` | 拆分 |
| `sql-grid-boundary-repair`（5） | 预览快照失效、票据释放、空串/NULL 区分 | `integration/sql/grid-maintenance-preview` | 拆分 |
| `transport-boundary-repair`（10） | HTTP 消费后丢响应 unknown、取消边界、可信失败、嵌套身份 | `integration/host/transport-receipt` | 拆分 |
| `b28-browser-startup-cleanup`（1） | 浏览器启动清理（执行脚本 + 读产物） | 若属真实进程行为 → `integration/host/browser-startup-cleanup`；若仅文本断言 → 删 | 归位或退休 |

## 6. 源码/文本断言处置（主要文件）

| 文件 | 读什么 | 处置 |
| --- | --- | --- |
| `catalog-refresh-scope`（71–101） | `cell-detail-viewer.tsx`、`schema-tree-node.tsx`、`connection-tree.tsx`、`workbench-shell.tsx` | 删除文本断言；`SchemaCache` 行为用例保留入 L1；编辑态/查找行为移 `scripts/ui-behavior.mjs` |
| `maintenance-ui` | `object-workspace.tsx`、`style.css` 等 54 条正则 | 删除；窄屏提示与按钮类名归 Playwright 几何/行为验收 |
| `connection-tree` | `style.css`、`workbench-shell.tsx` 等 61 条正则 | 删除；树交互行为归 UI 验收，纯逻辑（展开/过滤）入 L1 |
| `overlay-menu`、`query-detail-layout`、`db-table`、`redis-key-view` | `style.css` / tsx 文本 | 删除；必要的行为进 `ui-behavior` |
| `editor-comment-shortcut`、`editor-duplicate-shortcut` | `editor.tsx` | 改真实快捷键行为测试（Playwright 或共享 harness） |
| `client-review-b56-b60` | `sql-workspace-tab.tsx`、`use-tab-execution.ts` | 文本断言删除；行为按 §5 重写 |
| `tab-regressions`（末条） | 旧连接 pane 架构删净 | 移除历史黑名单断言；如需禁回潮，并入 facade/架构守卫的现行清单 |
| `ai-tool-contract` | `connection-worker.mjs`、`connection-service.ts`、`worker-request.ts` 的字段透传 | 改为受控 worker 返回错误并断言序列化结果（errno/sqlState 透传） |
| `redis-target`、`redis`、`request-timeouts`、`kafka-host-probe`、`nacos`、`connection-rules` | worker / 模块源码文本 | 改为 import 行为或 worker 行为断言；`approval-ledger` 存在性断言删除 |
| `source-registry-consistency` | 各 `data-sources/*/module.ts` 文本 | 改为 import 模块检查导出（runtime 引用、workerEntry 缺席） |
| `acceptance-false-green-remaining`、`acceptance-gates` | `scripts/region-*`、`_runner.mjs`、`ui-region-gate.mjs` 等 | 抽导出判定函数做合成输入测试（参照 `doc-truth-gate`） |
| `structure-gates` | 全 `src/` 文本：REMOVED 22 路径、re-export 垫片、重复函数扫描 | 保留为守卫；删除 REMOVED 黑名单与一次性历史清单，保留 facade allowlist 与重复扫描 |
| `execution-target`、`host-dialog-boundary`、`host-shortcut-boundary` | 全 `src/` 文本约束 | 保留为守卫或改行为；每条须登记在 §4.8 清单并证明故障注入会红 |
| `ai-tool-baseline`（wrapper 误报）、`sql-templates`（读临时文件）、`plugin-meta`（读 package.json/locale 数据） | 非源码文本断言 | 保持原样（不在整改范围） |

## 7. 风险、边界与待确认

1. **迁移与未提交改动冲突**：工作树有 111 个修改文件，且评审期间另有进程在 `test/` 写新文件。批次 1 开始前必须由用户确认先提交/切分支/暂停并行任务；本轮未做任何 `checkout`/`reset`/`stash`。
2. **不能静默删断言**：删除源码文本断言前须逐条确认对应行为是否已有真实验收覆盖；没有的先补行为用例（Playwright 或导出纯函数），再删。
3. **8 条 Redis worker fixture 失败**：本轮判为环境待复核（Node 22.23.2 vs CI 24），不判产品缺陷；批次 6 在 Node 24 下复跑并回填结论，未复跑前保持 `NOT_RUN`。
4. **L5 收口是 A 类改造**：`scripts/` 74 个验收脚本 + `verify-modules` 14k 行的统一 runner/报告不属于本次迁移，另立方案。
5. **不做的事**：不引入新测试框架或依赖；不重写 344 个文件；不改变产品行为；不以覆盖率百分比作为结案标准。
6. **待用户确认**：是否按 §4.10 批次 0→6 执行；每批完成后提交评审，确认后再进入下一批。