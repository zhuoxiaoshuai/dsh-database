# SQLite 选择文件去掉目录白名单前置条件

spec: docs/connection-form-spec.md §3.1

> 范围：只改 SQLite 文件选择与建连的准入条件，不动驱动能力、写入策略、环境分级和连接级只读锁。

## 决策

- 删除「必须先配置 `DSH_SQLITE_ROOTS` 才能选择文件」这一前置条件。点 `选择`／`新建` 直接弹宿主系统文件框，用户选定即授权。
- `DSH_SQLITE_ROOTS` 降级为可选收紧项：配置了才把结果限制在白名单目录内；未配置时只校验路径合法性与扩展名（`.db / .sqlite / .sqlite3`）。
- 不增加「是否信任」二次确认。决定打开哪个文件的是人，`sqlite-pick` 只经页面动作暴露、AI 通道不可达；AI 也不能新建 SQLite 连接或改写 `filePath`（`ai-tools.ts` 的 `AI_IMPORT_DIALECTS` 排除文件型方言，导入字段白名单也没有 `filePath`）。因此「人保存的连接记录」本身就是信任边界。

## 改动

- `src/host/file-target.mjs`：`assertFileTargetAllowed` 在 roots 为空时不限制目录；`sqliteRoots` 注释改为可选收紧。
- `src/host/sqlite-picker.ts`：删除 `!roots.length → unsupported` 分支；白名单只在配置后参与结果校验。
- `src/host/data-sources/sqlite/driver.mjs`、`connection.mjs`：注释同步实际语义。
- `src/client/workspace/connection/connection-form-sqlite.tsx`：`help` 文案改为直接选择或粘贴。
- `docs/connection-form-spec.md` §3.1、`agents.md` §0：同步口径，删掉「未配置不弹框」。
- 测试：`test/sqlite-picker.test.mjs`、`test/file-target-policy.test.mjs`、`test/sqlite-driver.test.mjs` 改为「未配置不拦截、扩展名仍校验」。

## 验收

- `npm run typecheck && npm run style:build && npm run test:connection-form`
- `node --experimental-strip-types --test test/sqlite-picker.test.mjs test/file-target-policy.test.mjs test/sqlite-driver.test.mjs`
- 手工：不设 `DSH_SQLITE_ROOTS` 时点 `选择` 能直接弹框并建连；配了该变量时白名单外的文件仍被拒绝。

## 结果

- 2026-12-12：picker 不再前置拦截，`assertFileTargetAllowed` 空 roots 只校验扩展名。typecheck、style:build、`test:connection-form` PASS；`test:sqlite` 28/28，三个定向测试文件 22/22。
- `docs:check` 仍因 README「本次更新」写 1.0.8、package.json 是 1.0.25 而失败，属既有问题，本轮未改。
