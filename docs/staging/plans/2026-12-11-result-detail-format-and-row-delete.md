# 结果详情格式化与行删除（2026-12-11）

用户反馈两处结果区缺陷：详情面板切换 JSON/XML 不格式化；缺少右键删除与底部编辑区删除入口，且只支持单行。

## 一、详情面板切换类型不格式化

现状：`cell-detail-viewer.tsx` 的正文取 `text ?? displayed`。

- `text`（Oracle 续读全文）存在时直接显示原文，`kind` 切换被完全忽略。
- 可编辑单元格正文是 `textarea`，`kind` 切换只改 `displayed`，编辑态永远看不到格式化结果。

改法：

1. 格式化输入统一为 `text ?? raw`，切换 JSON/XML 一律对当前正文生效；超过 256 KiB 仍由 `formatValue` 的既有上限回退原文。
2. 编辑态且 `kind !== 'raw'` 时显示只读格式化视图（内容取当前草稿），标题栏提示"格式化视图只读，切回原文可编辑"；切回原文恢复 `textarea`。
3. 结构化视图、二进制、NULL 的既有边界不变。

## 二、行删除：右键 + 单一按钮，支持多行

现状：

- SQL 结果底栏已有 `row-delete`，但只删 `cell` 指向的单行；右键菜单没有删除项。
- 对象数据页底部有"删除"文字按钮，同样只删单行。

改法（不新增按钮，只升级既有入口）：

1. **选区通道**：`QueryResultFrame` 提供 `ResultRowDeleteContext`，`GridCopyShell` 注册"删除当前选区行"并把可删行数上报给底栏；底栏按钮只调用 `run()`。与既有 `ResultCopyContext` 同构。
2. **右键菜单**：`GridCopyMenu` 增加"删除行 / 删除选中 N 行"。仅在 range 选区（单元格或行号区）可用；列头右键、`#` 表头右键（整表全选）不出现删除，避免误删全表。
3. **批量语义**：
   - 草稿行（`row < 0`）只在本地移除，不产生 SQL。
   - 数据行逐行生成既有 `delete` DML（原值定位、主键/整行回退、二次确认窗口不变）。
   - 删除后按 `rowKey` 清理该行未保存的单元格修改（`committed` 既有逻辑）。
4. **对象数据页**：`removeRow` 升级为 `removeRows`，底部"删除"按钮走同一 context；保存后仍按既有刷新策略重查。
5. 只读/无 `canDelete`/批量结果/保存中：按钮可见但禁用，与四个维护动作的既有口径一致（M08-V8 断言不变）。

## 三、编辑中也要能直接点保存/撤销

现象：在单元格里改了内容但不点出去时，页脚「保存修改 / 撤销修改」仍是禁用态，第一次点击只完成「点出单元格 → 提交改值」，必须再点一次才生效。

原因：按钮的 `hasEdits` 只统计已提交的 `changed/draftRows`；编辑框里的值在 `blur/Enter` 时才进 `changed`，而按钮在 mousedown 时若是 disabled，浏览器不会派发这次 click。

改法：

1. `DataGrid` 新增 `onEditDirty(dirty)`：编辑框首次输入时上报 true，提交/取消/结束编辑时上报 false（`dirtyRef` 本来就是输入脏标记，直接复用）。
2. 查询页与对象页新增 `editingDirty`，并入 `hasEdits`（对象页同时并入 `dirty/hasUnsaved`，导航守卫口径一致）；`editing` 为空时兜底清零。
3. 点击顺序不变：mousedown → blur 提交改值 → click 执行保存/撤销。按钮在 mousedown 前已启用，单次点击即可生效。
4. 初始态（未进编辑）仍禁用，M08-V8 的「初始禁用 / 改动后启用」口径不变。

## 四、页脚高度对齐控件刻度（M08-V7）

页脚 `.db-sql-result-foot` 固定 25px，而 2026-12-11 在途刻度把 `--db-control-height` 调到 26px，四个按钮各越出 `overflow:hidden` 的页脚 1px（M08-V7 红）。

- 页脚改为 `height/min-height/max-height: var(--db-control-height)`，与按钮同高。
- M08-V1/V5 的高度判据由「钉死 25」改为「等于页脚按钮高（±1）」，跟随刻度，不再因 token 调整误报。
- toast 的 `bottom:80px` 判定只看遮挡，数值维持不变，只更新过时注释。

## 五、验证

- `npm run typecheck`、`npm run style:build`、`npm run build`。
- 相关验收：`npm run verify:m08`、`npm run test:grid-copy`、`npm run test:sql-workspace`（真实数据库缺省时至少跑前两项与类型检查）。
- 手工断言：合法 JSON 切换后有缩进；编辑态切 JSON 显示只读格式化；框选 3 行右键删除弹出 3 条 DELETE 预览；草稿行删除不产生预览。
