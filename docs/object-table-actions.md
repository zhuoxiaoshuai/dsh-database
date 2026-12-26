# 对象列表新建表、重命名表、修改表注释与删除表

对象列表与右栏表详情新增四个表级操作：**新建表**复用现有「维护表结构」弹窗（`TableStructureEditor`），**重命名表**走轻量确认弹窗并预览服务端 `RENAME` 语句，**修改表注释**在表详情「注释」行直接打开轻量编辑弹窗并预览 `COMMENT` 语句，**删除表**走独立危险入口并强制确认。树右键菜单与旧 `StructureForm` 的编辑/截断/重命名流程保持不变。

## 权限与入口

| 操作 | 入口 | 显示条件 |
| --- | --- | --- |
| 新建表 | 对象列表页头「新建表」、空列表「新建表」 | `folder === 'table'`、有 schema、非历史连接、`connection.live`、`canManualWrite(environment)`、宿主提供 `bridge.maintenance`、方言 `supportsStructureMaintenance !== false` |
| 修改表注释 | 对象页页签栏末尾「修改注释」页签（数据/字段/索引/建表语句/修改语句之后）；右栏表详情「基本信息 → 注释」行尾「修改」按钮（铅笔图标） | 同一组权限；额外要求 `kind === 'table'` 且方言 `supportsTableComment !== false` |
| 重命名表 | 右栏表详情底栏刷新按钮后的铅笔按钮（删除表之前） | 同一组权限；额外要求 `kind === 'table'` |
| 删除表 | 右栏表详情底栏刷新按钮后的垃圾桶按钮 | 同一组权限；额外要求 `kind === 'table'` |

视图、只读环境、断开连接、历史连接与不支持结构维护的方言不显示上述入口。创建后目录刷新失败不阻塞成功态，仅提示「已创建表 schema.name，但目录刷新失败，请手动刷新」；删除后刷新失败会清空选中项，不选中已删除的表。

## 新建表

- `createTableDraft({ table?, capabilities })` 生成 `mode: 'create'` 草稿：默认字段 `id`（主键、非空、自增，类型取方言 `defaultPrimaryKeyType`）与 `created_at`（非空，按方言选择 `timestamp`/`TIMESTAMP`/`datetime2`/`TEXT`/`datetime`），默认约束 `PRIMARY (id)`。
- 沿用同一弹窗的首次「开启维护」门禁、字段/索引/约束/表注释页签、行内编辑、预览与返回编辑。create 模式下表名输入位于页签上方；字段行显示「主键」「自增」属性，主键字段的「允许空值」锁定为否；新增字段可删除，只剩一个字段时禁止继续删除。
- 新建表取消编辑只丢弃本次输入，不删除草稿中的已有字段；`addIndex`/`addConstraint` 尚未完成的临时行取消时才撤销该行。
- 校验：表名不能为空/含控制字符/与当前 schema 已有表重名（大小写不敏感）；字段 1–100 个；只允许一个主键；`PRIMARY` 名称保留给主键约束；索引与约束最多 16 个字段；结构步骤上限 20 步。
- 编译：第一步 `createTable`（内联主键、列注释与非空属性），随后按序追加 `addConstraint`、`addIndex`、`columnComment`（非内联注释方言）与 `comment`（表注释）。create 模式不生成旧式 `changes` 差异列表，预览页显示「表名 / 字段数 / 主键」概览与 `CREATE TABLE` SQL，隐藏页签与表名输入。
- 确认创建：调用 `execute`；成功且提供 `onCreated` 时清空草稿并交给调用方。对象列表随后关闭弹窗、清空搜索词、`cache.loadTables(..., { refresh: true })`、选中新表并打开右栏「表详情」，提示「已创建表 schema.name」。

## 重命名表

- 点击右栏底栏铅笔打开 `RenameTableDialog`：打开时先 `enable` 维护模式，输入新表名后点击「预览重命名」再请求 `ddl-preview`（`operations: [{ kind: 'renameTable', name }]`），不直接执行。
- 表名校验（`renameTableNameError`）：不能为空/仅空格、不能含控制字符、不能与当前表名相同（忽略首尾空格）、不能与 schema 内其它表重名（大小写不敏感；排除当前表，因此支持仅大小写变更）。校验不通过时禁用预览并在输入框下方提示原因。
- 预览阶段展示「当前表 → 重命名为」摘要、服务端返回的 `RENAME` 语句与底栏摘要「将重命名 old → new」；支持「返回编辑」保留已输入名称，或「确认重命名」提交 `execute`。
- 返回编辑、关闭、点遮罩或组件卸载都会 `reject` 尚未执行的预览计划；执行成功后不再 reject。
- 执行失败、部分完成或结果未知时保留弹窗显示对应状态，禁用同一预览再次提交，不自动重试、不改列表选中项；关闭后需重新生成预览。
- 重命名成功：失效旧表名与新表名缓存、清空搜索词、`cache.loadTables(..., { refresh: true })`，随后选中新表名并保持右栏「表详情」，提示「已重命名表 schema.old → schema.new」。目录刷新失败时提示「已重命名表 schema.old → schema.new，但目录刷新失败，请手动刷新」。

## 修改表注释

- 入口有两处：对象页页签栏末尾的「修改注释」页签（`ObjectWorkspace` 的 `.db-result-tabs`，位于「修改语句」之后，点击打开弹窗）与右栏表详情「基本信息 → 注释」行尾「修改」按钮；SQLite 等不支持表注释的方言、视图、只读/历史连接与无维护权限时隐藏入口。
- 对象页打开弹窗前先读取当前表注释：MySQL / OceanBase MySQL 走表统计通道（`SHOW FULL TABLES` 不带注释），其余方言读目录表项；刷不出当前值时阻止打开并提示「未能读取当前表注释，请刷新后重试。」，避免把空串当成原注释覆盖已有内容。
- 保存成功后对象页失效表缓存、清空建表语句缓存并在建表语句页签重新加载，同时刷新表目录与统计（更新列表注释）；底栏/摘要区提示「已修改/已清空表注释 schema.table」。
- 弹窗打开时先 `enable` 维护模式，文本域预填当前表注释；「预览修改」请求 `ddl-preview`（`operations: [{ kind: 'comment', comment }]`），不直接执行。留空允许清空注释（各 SQL 方言由宿主 `commentTable` 生成对应语句）。
- 校验（`tableCommentValueError`）：不能包含空字符、长度不超过 4000 个字符；内容未变化时不启用预览，失焦后提示「注释内容未修改。」。
- 预览阶段展示「原注释 → 新注释」摘要（无注释显示「无注释」，清空显示「清空注释」）、服务端返回的 `COMMENT` SQL 与底栏摘要「将修改/清空 table 的注释」；支持「返回编辑」保留已输入内容，或「确认修改」提交 `execute`。
- 返回编辑、关闭、点遮罩或组件卸载都会 `reject` 尚未执行的预览计划；执行成功后不再 reject。执行失败、部分完成或结果未知时保留弹窗显示状态并禁用同一预览再次提交，不自动重试。
- 修改成功：关闭弹窗、失效表缓存并重载结构/建表语句，失效目录并清空搜索词、`cache.loadTables(..., { refresh: true })`，随后提示「已修改表注释 schema.table」；目录刷新失败时提示「已修改表注释 schema.table，但目录刷新失败，请手动刷新」。列表注释列、表详情与建表语句随之同步。

## 删除表

- 点击右栏底栏垃圾桶打开 `DropTableDialog`：先 `enable`，再请求 `ddl-preview`（`operations: [{ kind: 'dropTable' }]`），只预览不执行。
- 弹窗展示不可撤销提示、影响行数（已知行数显示「全部 N 行数据」，已知为 0 显示「空表」，未知不宣称空表）与服务端返回的 `DROP TABLE` 语句。
- 输入框必须与表名完全一致才启用红色「删除表」；等待预览期间仍可输入但按钮禁用。
- 取消/关闭/卸载会 `reject` 未执行的预览计划；执行成功后不再 reject。
- 执行失败、部分完成或结果未知时保留弹窗显示状态，禁用同一预览再次提交，不自动重试、不删除列表项。
- 删除成功：`cache.invalidateTable` + `cache.loadTables(..., { refresh: true })`，按删除前可见表顺序优先选下一条、再上一条；删空后清空选中并回到「选择一张表查看详情」空状态；提示「已删除表 schema.name」。

## 涉及文件

- `src/client/table-structure-draft.ts`：create 草稿、表名校验（`createTableNameError` / `renameTableNameError`）、表注释内容校验（`tableCommentValueError`）、主键/重名规则、字段联动清理与 `createTable` 编译。
- `src/client/table-structure-editor.tsx`：create 模式复用与预览/确认流程。
- `src/client/table-maintenance-dialog.ts`：重命名 / 修改注释 / 删除三个弹窗共用的维护模式开启、DDL 预览、执行与 reject 状态机 hook（不含 UI，差异通过选项参数化）。
- `src/client/table-rename-dialog.tsx`：重命名表输入、服务端 `RENAME` 预览与确认弹窗。
- `src/client/table-comment-dialog.tsx`：修改表注释输入、服务端 `COMMENT` 预览与确认弹窗。
- `src/client/table-drop-dialog.tsx`：删除表确认弹窗。
- `src/client/object-home.tsx`：新建表入口、创建/重命名/修改注释/删除后的目录与右栏联动。
- `src/client/object-workspace.tsx`：对象页页签栏末尾「修改注释」页签、当前注释读取、弹窗挂载与保存后缓存/建表语句刷新。
- `src/client/object-selection-detail.tsx`：表详情注释行修改入口、右栏底栏重命名入口、删除入口与弹窗挂载。
- `src/client/sql/workspace-bindings.tsx`：对象列表接入 `onNotice`，空选时清空树焦点。
- `src/client/style.css`：create 表名/概览/预览样式、重命名与表注释确认弹窗样式、删除确认弹窗样式。

## 测试

- L1：`test/unit/client/table-structure-create.test.mjs`（create 草稿/编译/校验/字段联动），`test/unit/client/table-rename.test.mjs`（重命名表名校验），`test/unit/client/table-comment.test.mjs`（表注释内容校验），`test/unit/client/table-maintenance-dialog.test.mjs`（三个表操作弹窗共用状态机：维护模式开启、预览、执行成功/失败/未知、关闭与卸载 reject），`test/unit/client/redis.test.mjs`（既有维护模式回归）。
- L5：`scripts/object-detail-tabs-ui-acceptance.mjs`（右栏新建/重命名/修改注释/删除主流程、返回编辑与取消 reject、失败与未知状态、只读/视图门禁、窄屏暗色），`scripts/table-structure-editor-ui-acceptance.mjs`（create 模式完整编辑与预览；对象页「修改注释」页签修改/清空表注释并刷新建表语句），`scripts/table-entry-csv-ui-acceptance.mjs`（对象列表入口接入）。