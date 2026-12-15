# stage-c 模块验收接法（fixture 基座）

> 只有一个公共基座：`scripts/lib/acceptance-shared.mjs`。**不要**再为单个模块另写一套夹具——
> 那等于把「一处问题多处实现」再造一遍。基座挂的是真实组件 `WorkbenchShell`（左树 + 右侧 SQL 工作台），
> 被 mock 的只有宿主 bridge（IPC 那一层）。

## 三步接上

### 1. 声明夹具

```js
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

fixture: {
  build: () => createWorkbenchFixture({
    folders: [{ id: 'folder-prod', name: '生产环境' }],
    connections: [
      fixtureConnection({ id: 'c1', name: '订单库', folderId: 'folder-prod', sql: 'SELECT 1' }),
      fixtureConnection({ id: 'c2', name: 'Kafka', dialect: 'kafka' }),
    ],
    tables: { app: ['users', 'orders'] },       // 库 → 表名数组（或扁平 [{schema,name}]）
    queries: ['月度销售汇总'],                    // 左树「查询」分组
    result: { columns: ['id', 'name'], rows: [[1, 'a']] },  // 或 rows: 60 自动造 60 行
    autoRun: true,                // 挂载后自动点「运行」，并等结果区出现（m06 用）
    activateResult: '结果2',       // autoRun 后要激活的结果页签标题（m06 用）
    ready: '.db-query-result-head', // 覆盖默认就绪选择器 [data-instance=main]
  }),
}
```

`fixture.build()` 返回值除声明字段外，基座固定提供：

| 字段 | 用途 |
| --- | --- |
| `url` | 静态夹具地址（runner 负责 `goto`） |
| `ready` | runner 等这个选择器可见后才开跑 |
| `attach(page)` | runner 挂页后调用，基座需要持有 page |
| `setTheme(page, mode)` | 切主题并**等到过渡结束**（颜色断言不会采到中间色） |
| `reset()` | **整页复位**：每条断言结束后强制调用，回到同一份初始 DOM |
| `afterEach()` | 轻量复位钩子（页面内 `__fixture.reset()`） |
| `emptyState()` / `failTemplatesOnce()` | 场景钩子，页面内实现 |
| `cleanup()` | 关服务、删临时目录 |

### 2. 声明视口与区域

```js
regions: ['R-M25', 'R-M56'],
viewports: [{ width: 1440, height: 900 }, { width: 1024, height: 800 }, { width: 575, height: 800 }],
theme: ['light', 'dark'],   // 也可写 themes
```

runner 会按 viewport × theme 跑每条 check，并聚合成一条结论：
**有任一失败即 FAIL；有一处跑通且无失败即 PASS；某视口不适用返回 `NOT-QUANTIFIABLE` 不当失败。**

### 3. 写 check

```js
{ id: 'V1', dim: 'V', designRef: 'main-v2 L223', expected: '…',
  mutation: '改坏点（计划）',
  async run({ page, viewport, theme, fixture }) {
    const actual = await page.evaluate(/* … */)
    return { actual, pass: … }            // 或 { actual, status: 'NOT-QUANTIFIABLE', reason }
  } }
```

状态口径：

- `pass: true/false` → PASS / FAIL
- `status: 'NOT-QUANTIFIABLE'` → 不进 pass 也不进 fail，摘要单列（必须写 `reason`）
- `output.designGaps`（或返回 `status: 'DESIGN-GAP-Dnn'`）→ 独立桶，不计 pass/fail，摘要逐条列示
- `mutation` 只是**计划**；真正做没做变异取证看 `mutationVerified`（由 check 显式置 true）。
  摘要把 pass 拆成「变异已验证 / 未取证」两栏，未取证的逐条列出来，不混进已验证。

## 两条框架级护栏（不靠用例自觉）

1. **整页复位**：每条断言结束都 `reset()`，折叠状态、临时空态、被删掉的结果集全部清掉。
   这解决的正是「跑完忘了切回」导致的假绿——它比写错断言更难查。
2. **关掉过渡与动画**：夹具页注入 `transition/animation-duration: 0s !important`。
   验收测的是最终态，不是过渡帧；否则点击/悬停后采到中间色，会把同一颜色判成不同。

## 已知约束

- `execution-wait` 在真实宿主是长轮询（阻塞到 revision 变化）。夹具必须同样「挂住」，
  否则 `useExecutionItems` 的等待循环退化成零延迟微任务死循环，主线程被饿死 → 页面假死。
  基座已按「挂 2s 回同一 revision」实现，新模块不要自己再写一个立即 resolve 的 `executions`。
- 窄视口（<640）左栏是抽屉且默认关闭，基座会自动打开，用例不必自己点开。
