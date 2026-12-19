# 连接记录损坏自愈

## 背景

`~/.dsh/database/database-workspace.json` 是工作台保存连接的唯一权威文件。它一旦读不出来，`ConnectionService.snapshot()` 就会抛错，面板所有数据接口统一返回 400，用户看到的是"面板能打开、连接列表永远为空"。而目录里往往就躺着可以用的 `.bak`。

2026-11-25 发生过一次实例：该文件被外部进程（安全软件占位最可能）整段替换成 **16777217 字节的 0x20（空格）**，没有任何 JSON 内容。插件自身的写盘全部走 `atomicWriteFileSync`（temp + rename，内容必为 `JSON.stringify` 结果），不存在产生这种文件的路径。

## 目标

1. 主文件损坏时，用同目录最近一份可用的 `.bak` 自动回填，而不是整块功能不可用。
2. 任何情况下都不删除、不覆盖用户数据：坏文件留证，备份原样保留。
3. 没有可用备份时，维持原有的"拒绝写盘"语义，避免把损坏文件覆盖掉。

## 实现

`SavedDatabaseConnections.parseExisting()` 读文件失败后先调 `recoverFromBackup()`：

| 步骤 | 行为 |
| --- | --- |
| 收集候选 | 同目录下文件名以 `database-workspace.json.` 开头、含 `.bak` 的文件；`.corrupt-*` 与 `.tmp` 不入选 |
| 过滤 | 单个文件超过 `WORKSPACE_MAX_BYTES`（16 MiB）直接跳过，与主文件同一个安全上限 |
| 排序 | 按 `mtime` 从新到旧，优先用最近一次写入的备份 |
| 校验 | 用与主文件完全相同的 `parseFile()` 校验（version ∈ 1..4、connections 为数组且 ≤ 100、逐行 sanitize） |
| 回填 | 坏文件 `rename` 成 `database-workspace.json.corrupt-<时间戳>`，再把备份原文原子写回主路径 |
| 回滚 | 写回失败则把坏文件 `rename` 回原位并放弃自愈，保持"原文件已保留"的语义 |
| 失败 | 全部候选不可用时 `broken = true`，抛 `数据库连接记录无法读取，也没有可用的备份可以恢复；原文件已保留。` |

自愈成功后 `broken` 保持 `false`，本次进程内照常可以写盘；同时打一条 `console.warn` 记录恢复来源与坏文件去处。

## 边界

- 只处理"主文件不可读"这一种情况。文件可读但个别行非法时，`parseFile()` 本来就会丢弃那一行、保留其余，不算损坏。
- 不做定期快照。备份仍然只来自既有的两处产生点：`mergeLocalRoots()` 合并前备份，以及历史上的手工/版本备份。
- `.corrupt-*` 文件不会自动清理——那是用户数据，留给人工判断。

## 验证

`test/database-saved-connections.test.mjs` 新增三例：

1. 有可用备份 → 自愈成功、坏文件留证、回填后可写盘；
2. 最新备份本身损坏 → 跳过它改用更早的可读备份，坏备份保持原样；
3. 所有备份都不可用 → 维持原行为（抛错 + 不覆盖 + 不产生 `.corrupt-*`）。

既有的 `a damaged file is retained and cannot be overwritten` 用例继续成立。
