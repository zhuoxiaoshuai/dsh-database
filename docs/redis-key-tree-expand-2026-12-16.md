# Redis Key 树默认展开到 Key 层（2026-12-16）

## 结论

Redis Key 树原先所有目录默认收起，扫描/搜索后根层只看到文件夹（如 `text10`），要逐级点开才能看到 Key。现在**默认直接展开到 Key 所在层**：预算内整棵树全部展开，Key 行直接可见；用户手动折叠的目录保持折叠；搜索或选中 Key 时自动展开对应路径。

## 行为设计

| 场景 | 行为 |
| --- | --- |
| 扫描 / 搜索 / 加载更多后 | 整棵树可见行数 ≤ `KEY_TREE_AUTO_EXPAND_BUDGET`（500）时全部目录展开，直接露出 Key 行及类型图标/类型名 |
| 超过预算（如「加载全部」上万 Key） | 只展开顶层目录，避免一次挂载上千行；其余目录点击展开 |
| 用户点箭头 / 双击折叠目录 | 记录到 `folderToggles`（`path -> open`），后续刷新、加载更多、扫描都保持该选择 |
| 输入/修改搜索词 | 清空 `folderToggles`，新一轮结果重新默认展开；命中 Key 少，基本都会全展开 |
| 选中 Key（新建、重命名、点击） | 该 Key 的祖先目录链自动展开，哪怕之前被手动折叠 |
| 切换连接 / 数据库 | 清空 `folderToggles`，重新按默认策略展开 |

## 实现

- `src/client/redis/key-tree.ts`
  - `KEY_TREE_AUTO_EXPAND_BUDGET = 500`：自动展开的可见行预算（目录行 + Key 行；仅含 Key 本身的末端目录按 1 行计）。
  - `defaultExpandedFolders(folders, budget)`：纯函数，预算内返回全部非末端目录路径；超预算只返回顶层目录路径。
  - `keyFolderPaths(folders, key)`：返回指定 Key 的祖先目录链（顶层到直接父目录）；末端 Key 目录直接渲染为 Key 行，不计入；顶层平铺 Key 返回空数组。
- `src/client/workspace/tree/search-tree.tsx`
  - `SearchTreeNode` 新增可选受控属性 `open` 与 `onToggle(open)`；不传 `open` 时维持原内部 state 行为，其它调用方零影响。
- `src/client/redis/overview.tsx`
  - `folderToggles: Map<path, boolean>` 记录用户手动展开/折叠；`isExpanded(path) = folderToggles.get(path) ?? autoExpanded.has(path)`。
  - `RedisKeyBranch` 改为受控展开：`open={isExpanded(folder.path)}`、`onToggle` 写入 `folderToggles`。
  - `names` / `tree` / `autoExpanded` 加 `useMemo`，避免选中 Key、输入等无关渲染重复建树。
  - 搜索词变化时清空 `folderToggles`；`selected` 或树变化时展开所选 Key 的祖先链；连接/库切换时清空 `folderToggles`。
- `test/redis-key-tree.test.mjs`：新增 2 项（预算内/超预算展开集合、`keyFolderPaths` 链与空值）。

## 验证

- `node --experimental-strip-types --test test/redis-key-tree.test.mjs test/redis-key-type-icons.test.mjs test/redis-target.test.mjs`：47/47 通过。
- `node --experimental-strip-types --test test/redis.test.mjs`：48/48 通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。

## 2026-12-17 补充

- **切换 Key 防闪**：切换时不再先清空为“正在读取 Key…”空白态。详情头立即显示新 Key（类型优先取扫描结果，TTL 显示“读取中…”），正文保留上一个 Key 的内容并置灰不可交互（`.db-redis-key-body.is-stale`），新详情返回后一次性替换；读取失败时清掉旧内容，避免张冠李戴。
- **TTL 直接可改**：详情头里的 TTL 文本改为可点击按钮（虚线提示，点开即内联 TTL 编辑面板，预填当前剩余秒数，可设为永久）；「更多 Key 操作」里的「修改 TTL」保留。`onExpire`/`onPersist` 改为 await 结果，成功后关闭编辑面板。
- `test/redis.test.mjs` 新增 `expire` / `persist` 到 `EXPIRE` / `PERSIST` 的映射与非法秒数校验测试。