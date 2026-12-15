# 人工 SQL 空库 1046 与错误口径修复（2026-11-27）

## 现象

MySQL 连接（未设默认库）里，SQL 页签执行 `SELECT * FROM config` 等带表名语句，稳定报：

```
No database selected            (MySQL ER_NO_DB_ERROR / 1046)
```

结果区同时在步骤回执里显示「数据库效果未知，请查看操作并在原目标核验，不要重复提交此写入」。实际该 SELECT 一条语句都没执行。

## 根因

1. 请求未带目标库：连接 `settings.database` 为空时，工作台 schema 恢复不到（`workspace-bindings.tsx` 的 `connection.workbench?.schema || ''`），人工执行把空 schema 原样下发；驱动 `prepareManual` 只在 schema 非空时 `USE`，会话没有默认库。
2. 人工通道不再兜底/校验库：11-26 那轮「人工 SQL 逐字执行」重构后，`sql-execution.ts` 的 `actor === 'user'` 分支不再经过 `authorizeStatement`，`guard()` 的「请选择数据库」拦截面消失，1046 直接透到界面。
3. 错误口径错位：`classifyInterruption` 对人工语句写死 `write:true`，`sql-operation.ts` 只要 `dispatched && write` 就判 `unknown`；MySQL 驱动的 catch 又无条件把驱动错误改成 `effect:'unknown'`。于是语法/库级拒绝也被当成「可能已提交的写入」。

## 修复

最小改动，保留既定设计（人工 SQL 不解析、不设执行超时、不重放）：

1. `sql-execution.ts` `authorize` 人工分支：目标库按「请求目标库 → 连接默认库 → 已读回的库列表」依次兜底，三者都缺失时仍按原样下发（`SHOW DATABASES`、`SELECT 1` 这类语句本来不依赖库）。不下发任何解析/长度/环境策略，保持逐字执行。
2. `sql-execution.ts` 新增 `manualSqlWrites`：只有明确只读形态（`SELECT/SHOW/DESC/EXPLAIN/VALUES/TABLE` 开头，且不含 `INTO OUTFILE|DUMPFILE`、`FOR UPDATE|SHARE`）才判可重试；`WITH`、DML、DDL 一律按写入（保守 `unknown`），前导 `--`/`#`/`/* */` 注释会被剥离后再判断。
3. `mysql/driver.mjs` 新增 `manualDriverError`：库级前置失败 `ER_NO_DB_ERROR` / `ER_BAD_DB_ERROR` 必然是任何语句执行前就失败，保留 `effect:'none'`；其余拒绝（含 `ER_PARSE_ERROR`）发生在批量中间时无法证明前缀未提交，仍按 `effect:'unknown'`（原有保守语义不变）。
4. `connection-service.ts`：`#validateDispatch` 删除 `action !== 'manual-query'` 豁免，兜底 `request()` 的库归属检查从仅 `query` 扩到 `query/manual-query`，人工 SQL 不能再访问连接不拥有的 schema（库列表为空时仍放行，由数据库判权限）。
5. `query.mjs`：池 `prepare` 改为「只有 `purpose === 'write'` 才 `prepareWrite`」；`executeExplain`/`executeShow` 的租约从 `'utility'` 改为 `'read'`，读类语句不再落到写会话准备。

## 明确不改

- 只读查询断连重试：`test/query-retry.test.mjs` 记录了本轮设计决议「actual SELECT never replays after lost/timeout/cancel/database-rejection」，一个业务请求只到达驱动一次，不恢复旧的重试循环。
- 人工 SQL 语句解析、16 KiB 上限、写环境限制：均为「人工按账号权限执行、AI 写 SIT-only」的既定边界，不回滚。

## 验证

- 新增 `test/manual-sql-schema.test.mjs` 6 项：库兜底/无库放行、原文保留、只读与写入中断口径、MySQL 库级拒绝 `none` / 语法拒绝 `unknown`、池准备只对 write。
- `tsc -p tsconfig.host.json`、`tsc -p tsconfig.client.json` 全通过。
- 全量 `node --test test/*.test.mjs`：1796 项全通过（含 manual-sql / sql-text-execution / host-boundary-repair / query-retry）。
- `npm run build` 通过。

## 第二轮（同一轮口头验收：MySQL、Oracle 都仍报错）

用本机真实实例复现（MySQL 8 / Oracle 19c，均在 Docker 里；宿主直连 MySQL 的 root 会被拒，改在容器内与靠驱动口径验证）：

- MySQL `SELECT * FROM config`，无默认库 → `ER_NO_DB_ERROR 1046`；被 USE 到列表第一个库（app）→ `ER_NO_SUCH_TABLE 1146 Table 'app.config' doesn't exist`（`config` 实际只在 `hippo4j_manager`）。
- Oracle `all_objects.owner` 里 `PUBLIC` 有 11520 条（全是公共同义词）；`ALTER SESSION SET CURRENT_SCHEMA = "PUBLIC"` → `ORA-01435`，用户选到 PUBLIC 后语句静默跑在登录 Schema。

对应修复：

1. `mysql/driver.mjs` `manualDriverError` 增加 `conservative` 参数：单条语句失败信任 `writeDriverError`（服务端 `ER_*` 拒绝 = 未执行 → `effect:'none'`），只有多语句串（去尾分号后仍含 `;`，`hasMultipleStatements`）才升级为 `unknown`。上一版把所有拒绝都改成 unknown，导致 1146/1046 都被提示「结果未知、勿重复提交」。
2. `oracle/driver.mjs`、`oceanbase-oracle/driver.mjs` `applyCurrentSchema` 拆出 `switchSchema`：第一次按原文切换，遇 `ORA-01435` 再按 Oracle 规则试大写（`system` → `SYSTEM`），两次都失败才保持登录默认 Schema。此前小写用户名被原文引用（`"system"`）后必然 1435，切换静默失效。
3. `oracle/catalog-statement.mjs`、`oceanbase-oracle/catalog-statement.mjs` 的 schemas 查询加 `EXISTS (SELECT 1 FROM all_users u WHERE u.username = owner)`：选择器不再出现 PUBLIC 这类不是用户、无法 `ALTER SESSION` 的 owner（真实实例验证：23 个 schema，无 PUBLIC）。前端 `loadTree` 的 `pickDefaultSchema` 会把已保存的无效 schema 换成目录里的默认，无需手工清理。
4. `sql-execution.ts` 删除「库列表里挑第一个」兜底：它把 1046 变成 1146（USE 到错误的库），Oracle 侧会把非 Schema 的 owner 当目标。人工 SQL 只补「请求给定的库 → 连接自身默认库」，空库仍按数据库语义报错。

`test/manual-sql-schema.test.mjs` 增至 8 项（新增 Oracle 大小写重试、两次 1435 保持登录默认、schemas 目录过滤）。全量 1798 项通过；`tsc` host/client 通过；`npm run build` 通过；已装 `0.1.0-alpha.12.383` 并核对 `verify:install` 的 version/sha256 与安装目录内的修复符号。

明确不改：`applyCurrentSchema` 对「传入 Service Name / 非用户 owner」保持容忍（`test/manual-sql.test.mjs` 有断言，这是历史设计），选择器从源头不再给出这类目标。
