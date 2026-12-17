# Redis Key 按类型显示图标（2026-12-12）

## 结论

Redis 的 Key 列表原先对每个 Key 都用同一个索引图标（`SolidIndex`），看不出 string / hash / zset 的区别。现在按 `TYPE` 结果换成 12 个类型字形 + 1 个中性 Key 兜底，**形状区分，颜色不动**（仍是 `currentColor` + `var(--db-muted)`），行尾的类型文字保留。

设计板：`docs/redis-key-type-icons.png`（深/浅两套 + 17px 树内实拍）。

## 关键前提：类型早就有，不用改宿主协议

`src/client/redis/overview.tsx` 的 `loadKeys` 本来就带 `withTypes: true` 调 `explorer(..., 'list', ...)`，每页回来时把 `node.metadata.type` 收进 `keyTypes: Record<string, string>`。也就是说**每个已加载的 Key 都有 TYPE，只是之前只用来渲染行尾文字**。所以这次是纯客户端改动，没有新增命令、没有额外往返。

## 设计决策

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| 编码维度 | 只改形状，不改颜色 | 树里文件夹（`--db-warn`）、选中态、连接状态已经在用颜色；再叠 12 种类型色会变成调色板，且状态色语义被稀释。类型名仍由行尾文字给出，图标只做预注意（扫一眼分层） |
| 绘制语言 | 沿用 `solid-icons.tsx`：24 网格、`fill=currentColor`、`evenodd` 镂空、无描边 | 和 `SolidFolder` / `SolidTable` / `SolidPrimaryKey` 同一套，17px 下笔画粗细一致 |
| 尺寸 | 树内 17px（`--db-tree-icon`），Key 详情头 18px | 树内跟文件夹图标同一列宽；详情头用 18px 是因为实心字形比 24px 的 lucide 描边图标视觉更重，24px 会压住 14px 的标题 |
| 未知类型 | 回退中性 Key 图标（`SolidPrimaryKey`） | TYPE 为空（加载中、ACL 拒绝、模块类型认不出）时不猜类型，避免给出错误信息 |
| 行尾类型文字 | 树内不显示（2026-12-17 调整：只留图标，类型名会和 Key 名粘连混淆）；详情头继续显示 | 图标表达大类，模块类型的精确名字在详情头给出 |

## 字形分配

| 类型 | 轮廓 | 说明 |
| --- | --- | --- |
| string | 两段齐左、末行收短 | 单值文本；只有两行，和 list 的三行条目在 17px 下能分开 |
| hash | 左方块 + 右横条 × 2 | 字段 → 值成对 |
| list | 圆点 + 横条 × 3 | 有序成员 |
| set | 三个实心圆 | 无序不重复 |
| zset | 三根递增立柱 | 带分值排序 |
| stream | 双箭头 | 追加式日志 |
| bitmap | 实位/空位交错的两行八格 | 位矩阵 |
| hyperloglog | 三个交叠细环 | 基数估算（唯一会交叠的形状） |
| geo | 定位针（镂空圆孔） | 坐标点 |
| json | 方括号 + 三个成员点 | 结构文档 |
| timeseries | 折线 | 全套唯一的描边字形：细线在 17px 下不会被误读成实心块 |
| bloom | 三格蜂窝 | 位阵列 |
| 未知 / 加载中 | 钥匙 | 中性兜底，和上面 12 个都不撞 |

`TYPE` 原始值到字形的收敛放在 `src/client/redis/type-model.ts` 的 `redisTypeLabel` / `redisTypeFamily`：`ReJSON-RL`/`json` → json，`TSDB-TYPE`/`timeseries` → timeseries，含 `bloom` → bloom（`MBbloom--`），`geospatial`/`geohash` → geo，其余小写原样；认不出的返回 `undefined`。

## 代码落点

| 文件 | 改动 |
| --- | --- |
| `src/client/redis/type-model.ts` | 新增：`RedisTypeFamily`、`redisTypeLabel`、`redisTypeFamily`（纯函数，可单测） |
| `src/client/redis/type-icons.tsx` | 新增：12 个类型字形 + `RedisTypeIcon`（按 family 分发，未知回退 Key） |
| `src/client/workspace/tree/solid-icons.tsx` | `Glyph` 与 `SolidIconProps` 改为 export，供类型字形复用同一套 SVG 包装 |
| `src/client/redis/overview.tsx` | 删除本地 `keyTypeText`（并入 `type-model.ts`）；`keyIcon` 常量改为 `redisKeyIcon(keyTypes, name)`，树内文件夹下的单 Key 节点与顶层叶子都按类型取图标 |
| `src/client/redis/key-toolbar.tsx` | `ResourceHeading` 接 `icon={<RedisTypeIcon type={keyType} size={18}/>}`，详情头也带类型字形 |
| `test/redis-key-type-icons.test.mjs` | 新增 3 项：标签收敛、原生类型原样小写、未知类型不给 family |

新建 Key 弹窗里的类型下拉没有动：那是选择控件，形状图标对选项辨识没有增益，反而要额外维护一份映射。

## 2026-12-13 修正：图标此前根本没生效

实机截图里整棵树全是中性 Key 图标，**不是字形问题，是类型数据在宿主边界被丢掉了**：

- 客户端 `explorer(connection, 'list', { ..., withTypes: true })` 发得没错，`explorer.ts` 也把它转成了 `redis-scan` 的 `withTypes`。
- 但 `src/host/redis-request.ts` 的 `redisPreparedInput` 对 `redis-scan` 只保留 `{ cursor, match, database }`，**`withTypes` 被过滤掉**，worker 的 `pageTypes()` 因此永远拿到 `undefined`，`keyTypes` 全空：图标全落回中性 Key，行尾类型文字也一起消失。
- 修复：只透传布尔 `true`（其余值不带，避免把任意对象透传给 worker）：

```ts
if (action === 'redis-scan') return { cursor: input.cursor, match: input.match, ...(input.withTypes === true ? { withTypes: true } : {}), ...scope }
```

回归用例加在 `test/redis-target.test.mjs`（`withTypes: true` 透传、`withTypes: 'yes'` 不透传）。

## 2026-12-13 同时做的两处提速

| 改动 | 数据 | 说明 |
| --- | --- | --- |
| SCAN 每页 `COUNT 100 → 500`（新增 `SCAN_COUNT`，成员分页仍用 `PAGE = 100`） | 20 ms RTT、1 万 Key「加载全部」：**6270 ms → 1409 ms**（100 页 → 20 页）；本地 205 ms → 194 ms | `TYPE` 补全上限 256 → 512，覆盖整页；成员 HSCAN/SSCAN/ZSCAN 不动，避免超过 `MEMBER_PAGE` 被截断后白取带宽 |
| 驱动改为直接 `@redis/client`（`package.json` 增同名 6.2.1 依赖） | 冷进程 `import` 1076 → 766 ms；worker 启动中位数 1319 → 989 ms | `redis` 伞包会额外加载 bloom/json/search/timeseries 四个模块；`RESP_TYPES`/`ErrorReply`/`createClient` 都从 `@redis/client` 导出 |

改完实测（`lib/redis-worker.mjs`，1 万 Key、5 类混合）：本地建连 1005 ms（其中 worker 启动 964 ms、worker 内握手 41 ms），首屏 500 条含类型 1034 ms，`redis-key` 读取 3 ms；20 ms RTT 下建连 950 ms、每页扫描 70 ms。

冷启动剩下的 ~0.9 s 全是 worker 线程启动（V8 加载驱动 + 线程初始化），与网络无关；要再降只能让共享载体常驻或启动预热，属于内存换时间的产品取舍，本次未做。

## 验证

- `npm run typecheck`、`npm run build`、`npm run docs:check`、`style:build:check` 全通过。
- `node --experimental-strip-types --test test/redis.test.mjs test/redis-target.test.mjs test/redis-key-type-icons.test.mjs`：92/92。
- 全量 `npm test`：2855 项 2849 通过；6 项失败集中在 `maintenance-ui` / `query-detail-layout` / `catalog-refresh-scope` / `ai-v2-login-attribution`，均为工作区里未提交的 UI 改动（`src/client/style.css`、`query-result-frame.tsx`）导致，与本轮 Redis 改动无交集；其中 `ai-v2-login-attribution` 单跑复现不出，属并行跑时的偶发。


## 已知边界

- 图标依赖 `keyTypes`，而 `keyTypes` 只覆盖已经扫出来的 Key；`加载更多` 之前没扫到的 Key 不在树上，自然也没有图标问题。
- 自定义模块类型（例如 RediSearch 的 `search`）会被归到中性 Key 图标；要给它单独字形，往 `redisTypeFamily` 加一条映射 + 一个字形即可。
- 本次未做：按类型过滤、按类型着色、新建 Key 时选类型带动图标。前两项要产品决策，第三项收益低。
