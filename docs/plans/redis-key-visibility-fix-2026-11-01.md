# Redis db0 总览 Key 不可见修复

日期：2026-11-01。

## 已修复

- SearchTreeSplit 离线首次挂载自动收起后，连接首次可用会自动展开；用户主动展开/收起优先于后续健康状态变化。不通过展开事件派发查询。
- Redis 普通 SCAN 读取在空页且游标未结束时继续扫描，最多 10 批；取得匹配 Key 或游标结束即停止。达到上限保留游标，可继续加载。
- 游标未结束时显示“扫描未完成”，不再误报没有匹配 Key。“加载全部”保留原有 200 批上限。

## 回归

命令：`node scripts/redis-key-visibility-ui-acceptance.mjs`。

PASS：离线→上线列表可见、db0 参数、用户手动收起保留、状态变化不重扫、空页自动续扫、十批预算与续接游标、扫描结束才判空、500px 抽屉。

结果：`artifacts/ui/redis-key-visibility/result.json`。

类型检查 PASS。现有工作台回归与构建结果见 `artifacts/redis-key-workspace-regression.log` 和 `artifacts/redis-key-fix-build.log`。

真实 Redis 服务：NOT_RUN；上述为实际 React 组件配合受控读取接口的浏览器验收。
