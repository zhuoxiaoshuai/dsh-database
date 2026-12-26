# 「新建任务」一屏两行：成因与修法（2026-12-02）

## 现象

SQL 连接只开着「对象」页签时，页签区出现两行「＋新建任务」：

```
＋新建任务 │ 对象
＋新建任务
────────────────
表 · information_schema
```

## 成因（三层，缺一不成）

1. **外层条变为常驻。** 「方案 A：对象页签上移到外层」把对象页签加进工作台级页签条
   （`workbench-shell.tsx` 的 `stripTabs = [objectListTab, ...sqlStrip]`），渲染条件从
   `sqlStrip.length > 0` 变成 `stripTabs.length > 0`。对 SQL/Kafka 连接 `objectListTab` 恒存在，
   这条条从此永远画。
2. **内层条关不掉。** `SourceWorkspace` 的渲染条件是 `!pages.hideTabs`，而 `hideTabs` 全仓无生产者，
   于是每条连接工作区都会再画一条自己的页签条。
3. **空条退化成「只有一个按钮」。** 内层 tabs 被 `stripTabs` 过滤成空（对象页签被硬性剔除，
   SQL 的 `stripTab` 只留 object/ai），但 `actions.length > 0` 与 tabs 无关，触发器照画。

两处触发器都写死文案「新建任务」（`workspace-tabs.tsx` 的 `ActionMenu label`），所以两行看起来一模一样。

## 修法

**入口唯一化**：工作台级页签条是「新建任务」的唯一出口，内层条只负责页签。

| 落点 | 改动 |
| --- | --- |
| `workspace/source/source-workspace.tsx` | 空条不画（`stripTabs.length > 0`）；`CommandWorkspace` 新增 `shellTaskActions`，为真时不向内层条传 taskActions |
| `sql/workspace-bindings.tsx` | 删除内层 `taskActions`（入口归外层） |
| `data-sources/kafka.tsx` | 传 `shellTaskActions: true` |
| `workspace/shell/workbench-shell.tsx` | 外层菜单按方言补齐：SQL = 新建查询/AI 查询；Kafka = 查询/AI 查询/经验库 |
| `workspace/source/object-list.ts` | 新增 `aiTabId()`，外层与 SQL 源共用同一份页签 id 口径 |

内层条在打开对象详情/AI/经验库页签时仍会出现（它承载这些连接的页签），但**不再带按钮**，
所以任何状态下「新建任务」只有一行。彻底合并成一条页签条属于 `docs/tab-unified-spec-2026-12-01.md`
的终态（§M-4），不在本次范围。

## 实测

临时探针（已删）在真实夹具上读数：

| 场景 | 可见页签条 | 可见「新建任务」按钮 |
| --- | --- | --- |
| SQL，只开「对象」 | 1 | 1 |
| SQL，+ AI 查询页签 | 2（内层仅页签） | 1 |
| SQL，+ 对象详情页签 | 2（内层仅页签） | 1 |
| Kafka | 2（内层仅页签） | 1（菜单：查询/AI 查询/经验库） |

m09（页签条/页签/状态行/抽屉）与 m12/m13 复跑：`failed=0`，无页面报错。
