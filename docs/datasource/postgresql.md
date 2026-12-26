# PostgreSQL 接入说明

> 状态：方言实现与注册已完成，单元/契约测试通过；真实库验收仍为 `NOT_RUN`（无实例）。

## 连接字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| 主机地址 | 是 | 域名或 IP；IPv6 直接填裸地址 |
| 端口 | 是 | 默认 5432 |
| 数据库 | 是 | 连接即绑定一个数据库，没有「先连服务器再选库」的等价路径 |
| 用户名 | 是 | 缺省 Schema 走 `public`，不是登录用户名 |
| 密码 | 是 | 支持「记住密码」的既有加密存储 |
| SSL 模式 | 否 | `disable` / `require` / `verify-ca` / `verify-full`，缺省 `disable` |

## SSL 语义（对齐 libpq）

| 模式 | 行为 | 是否需要 CA |
| --- | --- | --- |
| `disable` | 不加密 | 否 |
| `require` | 加密，但不校验证书 | 否 |
| `verify-ca` | 用 CA 校验证书链 | 是 |
| `verify-full` | 校验证书链与主机名 | 是 |

`verify-ca` / `verify-full` 会走连接表单里的「自定义 CA 证书」输入，并与既有 CA 保护流程一致：保存后再次编辑可留空继续使用已保存的 CA。

## 命名空间模型

- 连接固定一个 database，schema 作为对象树的单层 namespace，标签显示为「Schema」。
- 默认 Schema 顺序：已保存值 → `public` → 首个非系统 Schema → 目录首个。
- 系统 Schema（`pg_catalog`、`information_schema`、`pg_toast`）不参与默认值推导，但仍可显式浏览。
- 对象选择语句的 owner 取 schema，例如 `SELECT … FROM "app"."orders" LIMIT 500 OFFSET 0`。

## 方言要点

- 未加引号的标识符折叠为小写；双引号内保留原样；绑定占位符为 `$1…$n`。
- `$$…$$` 与 `$tag$…$tag$` 函数体视为字符串区域，函数体内的分号不会切分语句。
- 执行计划使用 `EXPLAIN`；没有索引字典展示（`showIndex: false`）。
- 列注释使用独立语句 `COMMENT ON COLUMN`。

## 取消与超时

- PostgreSQL 没有查询级取消 API。取消时用第二条连接执行 `SELECT pg_cancel_backend($1)`。
- 拿不到 backend pid，或取消通道本身失败，会直接断开当前连接：宁可让会话退役，也不把语句留在后台继续执行。
- 普通查询会话设置服务端 `statement_timeout`（20 秒）；人工自由查询不设服务端预算，由用户取消。
- `57014`（query_canceled）按超时处理并丢弃会话，不判为连接丢失。

## 已知限制

1. **大结果内存**：未引入 `pg-cursor`（依赖核验清单外；2026-12-21 已补核验记录 `docs/staging/plans/2026-12-21-pg-cursor-dependency-review.md`，待批准后再实施流式读取），人工查询结果先在 Worker 内存里落地再按 8 MB 预算截断。超大结果请自带 `LIMIT`。
2. **视图与外部表不开放维护**：网格写入与结构维护只对普通表/分区表开放；视图的写入规则无法在本地完整证明。
3. **不跨库切换**：切换数据库需要新建连接，界面不提供 database 下拉。
4. **Kerberos / GSSAPI 不支持**：`pg` 是纯 JS 实现，企业 GSSAPI 认证需要原生 `pg-native`，与当前「纯 JS」前提冲突。
5. **仅密码认证**：key-pair / 证书登录尚未接入。
6. **表统计未开放**：`tableStats` 已实现并通过错误契约单测，但缺少真实 PostgreSQL 实例验收（`NOT_RUN`），`TABLE_STATS_DIALECTS` 暂不登记。目录读取已接入公共元数据预算；`keys` / `indexes` / `definition` / `storage` 等可选详情失败时返回 `unavailable`，断连/认证/取消仍上抛。

## 验收

```sh
# 无实例时输出 NOT_RUN 并以非零退出
npm run test:postgres
```

需要的环境变量：

```
DSH_TEST_POSTGRES_HOST
DSH_TEST_POSTGRES_PORT      # 可选，默认 5432
DSH_TEST_POSTGRES_USER
DSH_TEST_POSTGRES_PASSWORD
DSH_TEST_POSTGRES_DATABASE
DSH_TEST_POSTGRES_SSLMODE   # 可选，默认 disable
```

脚本只创建带随机后缀的 Schema 与表，结束时 `DROP SCHEMA … CASCADE` 仅限本轮创建的 Schema。

## 相关文件

- 方言实现：`src/host/data-sources/postgresql/`
- 共享描述符：`src/shared/data-sources/postgresql.ts`
- 客户端：`src/client/data-sources/postgresql.tsx`、`src/client/workspace/connection/connection-form-postgresql.tsx`
- 验收：`scripts/postgres-acceptance.mjs`
