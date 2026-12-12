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
| 行尾类型文字 | 保留 | 图标只表达"大类"，模块类型（`ReJSON-RL`→`json`）的精确名字还得靠文字 |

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

## 验证

- `npm run typecheck`：通过（host + client 两个 tsconfig）。
- `npm run build`：通过，CSS 内联字节数未变（本次没有改 `style.css`）。
- `node --experimental-strip-types --test test/redis-key-type-icons.test.mjs`：3/3 通过。
- `npm test`：2589 项全绿（0 失败）。

## 已知边界

- 图标依赖 `keyTypes`，而 `keyTypes` 只覆盖已经扫出来的 Key；`加载更多` 之前没扫到的 Key 不在树上，自然也没有图标问题。
- 自定义模块类型（例如 RediSearch 的 `search`）会被归到中性 Key 图标；要给它单独字形，往 `redisTypeFamily` 加一条映射 + 一个字形即可。
- 本次未做：按类型过滤、按类型着色、新建 Key 时选类型带动图标。前两项要产品决策，第三项收益低。
